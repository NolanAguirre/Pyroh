const config = require('../../config')
const artifacts = require('../../store/planStore')
const { genId } = require('../../store/sessionRecord')
const { resolveModelSetting } = require('../../store/modelSettings')
const { supplied } = require('../../prompt/provenance')
const { failureStatus } = require('../../store/networkError')
const { errorMessage } = require('../../store/formatError')
const { parseStepOutput, nextProgress, shouldSkip } = require('./pipeline')

// Artifacts retain their original paths and run-index records for existing sessions.
// The shared workflow daemon owns the controller run, cancellation and final status.
const createWorkflow = (pipeline, { modelSetting: defaultModelSetting } = {}) => {
  const prepare = (ctx, api) => {
    const { session, resume } = ctx
    const prompt = resume
      ? ctx.prompt || artifacts.readSourcePlan(session.id, config.writeDir) || ''
      : ctx.prompt
    if (!prompt.trim()) throw Object.assign(new Error(resume ? 'source-plan.md is missing' : 'prompt is required'), { status: 400 })
    const promptProvenance = supplied(prompt, ctx.promptProvenance || (resume ? session.sourcePlanProvenance : null))
    artifacts.writeSourcePlan(session.id, prompt, config.writeDir)
    api.storage.updateSession(session.id, {
      workflowInput: { prompt, promptProvenance, options: ctx.options },
      sourcePlanProvenance: promptProvenance,
      ...(!resume ? { currentPhase: null, currentStep: null, totalPhases: null } : {}),
    })
    const saved = api.workflows.state.read(session.id)
    api.workflows.state.update(session.id, {
      currentPhase: resume ? saved.currentPhase ?? session.currentPhase ?? null : null,
      currentStep: resume ? saved.currentStep ?? session.currentStep ?? null : null,
      totalPhases: resume ? saved.totalPhases ?? session.totalPhases ?? null : null,
    })
  }

  const execute = async (ctx, api) => {
    const { session, mode, resume, runId: parentRunId, signal } = ctx
    const sessionId = session.id
    const writeDir = config.writeDir
    const sourcePlan = ctx.prompt || artifacts.readSourcePlan(sessionId, writeDir)
    const sourcePlanProvenance = supplied(sourcePlan, ctx.promptProvenance || session.sourcePlanProvenance)
    if (!sourcePlan) throw new Error('source-plan.md is missing')
    if (!pipeline || !Array.isArray(pipeline.once) || !Array.isArray(pipeline.eachPhase)
      || !pipeline.once.length && !pipeline.eachPhase.length) {
      throw new Error(`mode ${mode} does not provide a compatible phase pipeline`)
    }
    const progress = () => {
      const saved = api.workflows.state.read(sessionId)
      const live = api.sessions.inspect(sessionId)
      return {
        currentPhase: saved.currentPhase ?? live.currentPhase ?? null,
        currentStep: saved.currentStep ?? live.currentStep ?? null,
        totalPhases: saved.totalPhases ?? live.totalPhases ?? null,
      }
    }
    const checkpoint = (patch) => {
      api.workflows.state.update(sessionId, patch)
      api.storage.updateSession(sessionId, patch)
    }
    api.storage.updateRun(sessionId, parentRunId, { sourcePlan, sourcePlanProvenance })

    const runStep = async (step, phase, totalPhases) => {
      if (signal.aborted) return null
      const runId = genId('r')
      checkpoint({ currentPhase: phase, currentStep: step.id, totalPhases: totalPhases || null })
      let record = artifacts.writeStepRun(sessionId, { phase, stepId: step.id }, {
        id: runId, sessionId, mode: step.agentMode, step: step.id, phase,
        status: 'running', pid: process.pid, startedAt: Date.now(), endedAt: null,
        durationMs: 0, usage: null, result: null, error: null,
      }, writeDir)
      const save = (patch) => {
        record = artifacts.writeStepRun(sessionId, { phase, stepId: step.id }, { ...record, ...patch }, writeDir)
      }
      try {
        const parent = api.sessions.inspect(sessionId)
        const modelSetting = step.modelSetting || defaultModelSetting
        const target = resolveModelSetting(modelSetting, {
          workspace: ctx.workspace, parent, explicit: parent.workflowTarget || {}, mode: step.agentMode,
        })
        const planBody = phase ? artifacts.readPhasePlan(sessionId, phase, writeDir) || '' : ''
        if (step.requiresPlan && !planBody.trim()) {
          throw new Error(`phase ${phase} plan.md is empty; a prior step must write the required plan`)
        }
        const assembled = api.prompts.render(step.promptKey, {
          sourcePlan: sourcePlanProvenance,
          currentPhase: phase,
          totalPhases: totalPhases || '',
          planBody,
        }, { ...parent, ...target, messageType: 'agent' }, step.agentMode, { ...sourcePlanProvenance, messageType: 'agent' })
        save({ prompt: assembled.text })
        const prompt = artifacts.readStepRunPrompt(sessionId, { phase, stepId: step.id }, writeDir)
        if (prompt == null) throw new Error(`prompt file missing for step ${step.id}`)
        api.storage.appendEvent(sessionId, {
          type: 'status', status: phase ? `phase ${phase} ${step.id}` : step.id,
          runId, phase, step: step.id,
        })
        api.log(`step ${step.id} phase ${phase} mode=${step.agentMode}`)
        const result = await api.workflows.runTurn({
          parentSessionId: sessionId, parentRunId, mode: step.agentMode,
          modelSetting, target, prompt, promptProvenance: assembled,
          name: phase ? `Phase ${phase}: ${step.label || step.id}` : step.label || step.id,
          workflow: { kind: mode, phase, step: step.id },
          outputSchema: step.outputSchema, signal,
          onPrepared: (child, run) => save({ childSessionId: child.id, childRunId: run.id }),
        })
        save({
          childSessionId: result.childSessionId || record.childSessionId,
          childRunId: result.childRunId || record.childRunId,
          transcriptStatus: result.transcriptStatus,
          transcriptError: result.transcriptError,
          endedAt: Date.now(), durationMs: 0, usage: null,
          result: result.result ?? null, error: result.error ?? null,
        })
        if (signal.aborted) {
          save({ status: 'cancelled' })
          return null
        }
        if (!['completed', 'finished'].includes(result.status)) {
          throw new Error(result.error || (result.status === 'cancelled' ? 'workflow child was cancelled' : 'run failed'))
        }
        const parsed = parseStepOutput(step, result.result)
        if (parsed != null && Object.hasOwn(parsed, 'count')) {
          if (!Number.isInteger(parsed.count) || parsed.count < 1) {
            throw new Error(`pipeline step ${step.id}: count must be a positive integer`)
          }
          artifacts.writePhases(sessionId, parsed, writeDir)
        }
        if (step.write) {
          const text = step.write.endsWith('.json') && parsed != null
            ? `${JSON.stringify(parsed, null, 2)}\n` : result.plan || result.result
          if (text != null) artifacts.writeStepArtifact(sessionId, { phase, filename: step.write }, String(text), writeDir)
        }
        save({ status: 'completed' })
        const total = parsed?.count || totalPhases || 0
        checkpoint({ ...nextProgress(pipeline, phase, step.id, total), totalPhases: total || null })
        return { parsed, totalPhases: total }
      } catch (error) {
        save({ status: signal.aborted ? 'cancelled' : failureStatus(error), error: errorMessage(error), endedAt: Date.now() })
        if (signal.aborted) return null
        api.storage.appendEvent(sessionId, { type: 'error', message: errorMessage(error), runId, phase, step: step.id })
        throw error
      }
    }

    if (signal.aborted) return
    const initial = progress()
    if (resume && initial.currentStep === 'done') return
    let phasesDoc = artifacts.readPhases(sessionId, writeDir)
    let totalPhases = (resume ? initial.totalPhases : null) || phasesDoc?.count || 0
    for (const step of pipeline.once) {
      if (shouldSkip(resume, initial.currentPhase, initial.currentStep, 0, step.id, pipeline.once)) continue
      const outcome = await runStep(step, 0, totalPhases)
      if (!outcome) return
      if (outcome.parsed?.count) phasesDoc = outcome.parsed
      totalPhases = outcome.totalPhases
    }
    totalPhases = phasesDoc?.count || totalPhases
    if (pipeline.eachPhase.length && (!Number.isInteger(totalPhases) || totalPhases < 1)) {
      throw new Error('pipeline has no valid phase count')
    }
    checkpoint({ totalPhases })
    const afterOnce = progress()
    for (let phase = 1; phase <= totalPhases; phase += 1) {
      for (const step of pipeline.eachPhase) {
        if (shouldSkip(resume, afterOnce.currentPhase, afterOnce.currentStep, phase, step.id, pipeline.eachPhase)) continue
        const outcome = await runStep(step, phase, totalPhases)
        if (!outcome) return
        totalPhases = outcome.totalPhases
      }
    }
    if (!signal.aborted) checkpoint({ currentPhase: totalPhases, currentStep: 'done', totalPhases })
  }

  return { prepare, execute }
}

module.exports = { createWorkflow }
