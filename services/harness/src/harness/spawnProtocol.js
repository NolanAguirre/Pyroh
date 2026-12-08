const { validateContract, canonicalJson } = require('../distributed/contracts/protocol')

const VERSION = 1
const ID = /^[a-zA-Z0-9_-]{1,128}$/

const failure = (message, code = 'SPAWN_PROTOCOL', status = 503) => Object.assign(new Error(message), { code, status })
const validId = (value) => typeof value === 'string' && ID.test(value)

const validateRequest = (request) => {
  if (!request || request.version !== VERSION || !validId(request.requestId) || !validId(request.sessionId)) {
    throw failure('Invalid agent spawn request', 'SPAWN_PROTOCOL', 400)
  }
  return request
}

const validateArgs = (args) => {
  if (!Array.isArray(args) || !args.every(value => typeof value === 'string') || !validId(args[1])) {
    throw failure('Invalid agent spawn arguments', 'SPAWN_PROTOCOL', 400)
  }
  const turn = ['run', 'plan', 'resume'].includes(args[0]) && args.length === 4 &&
    args[2] === '--run-id' && validId(args[3])
  const workflow = args[0] === 'workflow' && [4, 5].includes(args.length) &&
    args[2] === '--mode' && args[3].length > 0 && args[3].length <= 256 &&
    (args.length === 4 || args[4] === '--resume')
  if (!turn && !workflow) throw failure('Invalid agent spawn command', 'SPAWN_PROTOCOL', 400)
  return args
}

const serializeError = (error) => ({
  message: error?.message || String(error),
  ...(typeof error?.code === 'string' ? { code: error.code } : {}),
  ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
})

const deserializeError = (error) => {
  if (!error || typeof error.message !== 'string' ||
      (error.code !== undefined && typeof error.code !== 'string') ||
      (error.status !== undefined && (!Number.isInteger(error.status) || error.status < 400 || error.status > 599))) {
    return failure('Invalid agent spawn error reply')
  }
  return Object.assign(new Error(error.message), {
    ...(error.code === undefined ? {} : { code: error.code }),
    ...(error.status === undefined ? {} : { status: error.status }),
  })
}

const validateReply = (reply, request) => {
  if (!reply || reply.version !== VERSION || reply.requestId !== request.requestId ||
      reply.sessionId !== request.sessionId || typeof reply.ok !== 'boolean') {
    throw failure('Invalid agent spawn reply')
  }
  if (!reply.ok) throw deserializeError(reply.error)
  if (!Number.isSafeInteger(reply.pid) || reply.pid <= 0) throw failure('Invalid agent spawn PID')
  return reply.pid
}

// Opt-in shape adapters only. Callers must persist the identity binding and
// distributed receipt before using the existing local launch path. No local
// lock, pipe, cwd or PID becomes remote execution authority.
// After handoff, rebuild this shape adapter from the committed identity
// projection. The runtime must use storage.withOwnershipFence at reservation
// and dispatch. Neither an adapter binding nor toNative's return value proves
// current ownership, quiescence, checkpoint import or permission to launch.
const createDistributedSpawnAdapter = binding => {
  validateContract('runRef', {
    peerId: binding.peerId, workspaceId: binding.workspaceId,
    sessionId: binding.sessionId, runId: binding.runId,
  })
  if (!/^w_[a-zA-Z0-9_]+$/.test(binding.localWorkspaceId) ||
      !validId(binding.localSessionId) || !validId(binding.localRunId)) {
    throw failure('Invalid native identity binding', 'SPAWN_PROTOCOL', 400)
  }
  const identity = { ...binding }
  const check = command => {
    validateContract('command', command)
    if (!['spawn', 'follow_up', 'resume', 'rekickoff'].includes(command.type) ||
        command.target.peerId !== identity.peerId || command.target.workspaceId !== identity.workspaceId ||
        command.target.sessionId !== identity.sessionId || command.payload.runId !== identity.runId) {
      throw failure('Distributed spawn identity mismatch', 'SPAWN_PROTOCOL', 400)
    }
    return command
  }
  const argsFor = command => {
    const execution = command.payload.execution
    return execution.kind === 'workflow'
      ? ['workflow', identity.localSessionId, '--mode', execution.mode, ...(execution.resume ? ['--resume'] : [])]
      : [execution.mode, identity.localSessionId, '--run-id', identity.localRunId]
  }
  const fromNative = (request, args, command) => {
    validateRequest(request)
    validateArgs(args)
    check(command)
    if (request.sessionId !== identity.localSessionId || canonicalJson(args) !== canonicalJson(argsFor(command))) {
      throw failure('Native spawn does not match distributed command', 'SPAWN_PROTOCOL', 400)
    }
    const native = {
      protocol: 'native_spawn_v1', requestId: request.requestId,
      sessionId: request.sessionId, runId: args[0] === 'workflow' ? null : identity.localRunId,
    }
    if (command.native && canonicalJson(command.native) !== canonicalJson(native)) {
      throw failure('Native spawn identity is immutable', 'SPAWN_PROTOCOL', 409)
    }
    return validateContract('command', { ...command, native })
  }
  const toNative = command => {
    check(command)
    const nativeRunId = command.payload.execution.kind === 'workflow' ? null : identity.localRunId
    if (command.native && (command.native.sessionId !== identity.localSessionId || command.native.runId !== nativeRunId)) {
      throw failure('Native spawn identity mismatch', 'SPAWN_PROTOCOL', 400)
    }
    return {
      request: { version: VERSION, requestId: command.native?.requestId || command.id, sessionId: identity.localSessionId },
      args: validateArgs(argsFor(command)), localWorkspaceId: identity.localWorkspaceId,
    }
  }
  const fromReceipt = (command, record, at) => {
    const { request } = toNative(command)
    validateRequest(record)
    if (record.requestId !== request.requestId || record.sessionId !== request.sessionId) {
      throw failure('Native spawn receipt mismatch', 'SPAWN_PROTOCOL', 409)
    }
    const states = {
      pending: ['accepted', 'none'], launching: ['executing', 'execution_uncertain'],
      launched: ['applied', 'none'], failed: ['rejected', 'native_failure'],
      cancelled: ['cancelled', 'cancel_intent'],
    }
    let state = states[record.state]
    if (!state) throw failure('Unknown native spawn receipt state', 'SPAWN_PROTOCOL', 400)
    if (record.reply) {
      if (record.reply.version !== VERSION || record.reply.requestId !== request.requestId ||
          record.reply.sessionId !== request.sessionId || typeof record.reply.ok !== 'boolean') {
        throw failure('Invalid native spawn receipt reply', 'SPAWN_PROTOCOL', 400)
      }
      if (record.reply.ok) {
        validateReply(record.reply, request)
        state = ['applied', 'none']
      } else {
        const error = deserializeError(record.reply.error)
        if (error.code === 'SPAWN_UNCERTAIN') state = ['pending', 'execution_uncertain']
        else if (error.code === 'SPAWN_EXPIRED') state = ['expired', 'deadline_elapsed']
        else if (error.code === 'stopped') state = ['cancelled', 'cancel_intent']
        else if (record.state !== 'cancelled') state = ['rejected', 'native_failure']
      }
    } else if (record.state === 'launched') {
      throw failure('Launched native receipt requires its reply', 'SPAWN_PROTOCOL', 400)
    }
    return validateContract('outcome', {
      commandId: command.id, outcome: state[0], reason: state[1], at,
      effectRunId: ['executing', 'applied'].includes(state[0]) ? identity.runId : null,
      resultId: null,
    })
  }
  return { fromNative, toNative, fromReceipt }
}

// A downstream importer supplies the committed aggregate envelope, identity
// mapping and sequence. Preserve the native event UUID, never reinterpret its
// per-run/question sequence as the new aggregate sequence or copy raw bodies.
const adaptNativeLifecycleEvent = (native, envelope) => {
  if (native?.version !== 1 || envelope.id !== native.eventId) {
    throw failure('Native lifecycle event identity mismatch', 'SPAWN_PROTOCOL', 400)
  }
  const question = typeof native.questionId === 'string'
  const types = question ? ['requested', 'answered', 'cancelled', 'expired'] : ['started', 'completed', 'failed', 'cancelled']
  if (!types.includes(native.type)) throw failure('Unknown native lifecycle event', 'SPAWN_PROTOCOL', 400)
  return validateContract('event', {
    ...envelope,
    native: {
      protocol: question ? 'native_question_lifecycle_v1' : 'native_run_lifecycle_v1',
      eventId: native.eventId, sessionId: native.sessionId,
      runId: native.runId || null, questionId: native.questionId || null,
      sequence: native.sequence, type: native.type,
    },
  })
}

module.exports = {
  VERSION, failure, validateRequest, validateArgs, serializeError, validateReply,
  createDistributedSpawnAdapter, adaptNativeLifecycleEvent,
}
