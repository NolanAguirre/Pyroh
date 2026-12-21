import { definePlugin, type PluginDefinition } from 'harness/sdk'
import type { CycleContext, CycleMember, CycleUserInput } from './types'

const createVisionRuntime = require('./runtime')

// The Vision runtime owns cycles, recovery, agreement and document gates.
// These prompts and handoff rules are private helpers for that runtime.
// The full vision and current-status documents never go into a prompt: agents
// read them through the Vision MCP and the council only sees per-member briefs.

const USER_INPUT_BUDGET = 24000

const documentRules = 'Read documents only through the Vision MCP (server "vision"). Call discover first. read returns one page at a time: keep calling read with the returned next cursor until next is null, and restart that document if a cursor is reported stale. Never work from a partial read.'

const cycleLabel = ({ cycle, cycleCount, completeVision }: CycleContext): string =>
  completeVision ? `cycle ${cycle} (Complete vision)` : `cycle ${cycle} of ${cycleCount}`

const summarize = (context: CycleContext & { member: CycleMember }): string => `You are the document summarizer paired with council member "${context.member.id}" in Harness Vision mode, ${cycleLabel(context)}. You run on the same provider and model as that member (${context.member.provider} / ${context.member.model}) and your only output is a compact brief for that member alone. Keep all work read-only and independent of other council members.

${documentRules}
Read the complete vision document and the complete current-status document. If current-status does not exist, say so and treat progress as unrecorded.
Use subagents for independent read-only exploration of substantial questions about the workspace, dependencies and implementation gaps. Give each a distinct question and request concise evidence. Incorporate their findings in your final brief, distinguishing workspace evidence from recorded status. If delegation is unavailable, explore directly.

The member will use your brief to propose related ideas for the next implementation cycle.
- Focus on what remains: unmet requirements, dependencies and ordering, blockers, uncertainty, and anything recorded as unverified.
- Include completed work only as far as needed to avoid redoing it or to build on it, one line per item.
- Suggest the work supported by the vision, including related ideas that could ship together. Give each idea's intended outcome, rationale, prerequisites and any conflicts. Do not limit scope by idea count, effort or session size.
- ${context.completeVision ? 'Account for every vision requirement. Identify evidence for completion, any remaining work, or missing user decisions. Distinguish a fulfilled vision needing new direction from one that is empty, unclear or blocked.' : 'Say plainly if the vision looks substantially fulfilled, ambiguous, or in need of a user decision, and list the concrete questions that would unblock it.'}
- Reference sources so details can be looked up: the document name plus a heading or a short quoted phrase.
- Do not copy the documents. Mark your own inferences as inferences.
- Use at most 6000 characters of plain text or simple markdown.

Use these headings in this order:
REMAINING REQUIREMENTS
DEPENDENCIES AND BLOCKERS
UNCERTAINTY AND UNVERIFIED
COMPLETED CONTEXT
CANDIDATE NEXT STEPS
QUESTIONS FOR THE USER

End with one final line in exactly this form, using the revisions you actually read:
SOURCES vision@<revision> current-status@<revision or missing>

If the Vision MCP tools are unavailable to you, or the vision document does not exist, reply with only this line: VISION UNAVAILABLE: <reason>`

// Each turn has its own response format. Only ratification approves the handoff.
const guidance = `Follow the current Council phase and its required output format. Keep each member's brief private. Evaluate ideas individually, including their dependencies, conflicts and compatibility. Related ideas can ship together regardless of size. Only ratify a complete, exact implementation handoff covering the selected ideas, beginning with "NEXT STEP:" and containing "## Scope" and "## Acceptance criteria". Never ratify a request for user input. Direct questions about proposals to the council. Escalate only concrete questions requiring the user's decision, with the reason and progress already made. Disagreement, deferred work and operational failures are not requests for user input. Do not invent work to continue.`

const priorInput = (userInput: CycleUserInput[]): string => {
  const kept: string[] = []
  let used = 0
  for (const entry of [...userInput].reverse()) {
    const text = JSON.stringify({ cycle: entry.cycle, questions: entry.questions, answer: entry.answer })
    if (used + text.length > USER_INPUT_BUDGET) break
    kept.unshift(text)
    used += text.length
  }
  if (!kept.length) return userInput.length ? `\n\nThe user gave direction earlier in this run, but the ${userInput.length} entries are too long to repeat here.` : ''
  const omitted = userInput.length - kept.length
  return `\n\nDirection and answers the user gave in this run, oldest first${omitted ? ` (${omitted} older omitted)` : ''}. Treat them as decisions already made, and do not ask them again:\n${kept.join('\n')}`
}

const deliberate = (context: CycleContext): { prompt: string, guidance: string } => ({
  guidance,
  prompt: `Vision mode, ${cycleLabel(context)}. Choose the next coherent set of work toward this workspace's vision.

Each member has a private brief written from the complete vision and current-status documents by a summarizer running on that member's own provider and model. Share conclusions and references only. Keep briefs and document text out of the discussion. Investigate specific details read-only in the workspace or through the Vision MCP. ${documentRules}

Use the Vision MCP as the authoritative vision. Never substitute a local vision file. ${context.completeVision
    ? 'Continue while any useful work remains within the vision. Only vote for completion when every requirement is fulfilled and further work needs new user direction. Explain the evidence and ask for that direction through USER INPUT NEEDED. An empty vision or a blocker needs clarification and cannot count as completion.'
    : 'If the vision is empty or substantially fulfilled, explain the current progress and ask what outcome the user wants next.'} Escalate other blocking decisions only when council clarification and investigation cannot resolve them.

- In your independent answer give one complete handoff proposal and its rationale. Include related ideas that advance the same outcome, without a size or count limit. Do not split work to fit one agent or session.
- If there is no useful implementable step, start the answer text with "USER INPUT NEEDED" on its own line, followed by progress and concrete questions for peer clarification. This concern cannot be ratified.
- Review the proposals, clarify questions with other members and investigate uncertainty. Vote to approve, defer or deny each idea on its merits. Explain dependencies, conflicts and compatible combinations. Apply the same criteria to ideas resurfaced from history.
- Build on recorded progress. Do not redo completed work. Treat work recorded as unverified as unverified.
- Respect dependencies. Include necessary prerequisites in scope.
- Leave both documents unchanged during deliberation.

When drafting the final proposal, combine the compatible ideas you select and their prerequisites into one actionable handoff. Cover every selected idea in scope and acceptance criteria. The implementation agent receives the unanimously ratified text verbatim. Use this format inside the text field for both independent and final handoffs:
NEXT STEP: <one line title>
## Scope
<what to change, and where>
## Acceptance criteria
<checkable outcomes>
## Relevant context
<completed work to build on, constraints, references to the source documents>
## Out of scope
<nearby work to leave alone>${context.earlier.length ? `\n\nRecent steps already taken in this run: ${JSON.stringify(context.earlier)}` : ''}${priorInput(context.userInput)}`,
})

const actionable = (text: string): boolean => /^[#*\s]*NEXT STEP:[*\s]*\S/i.test(text) &&
  /^[#*\s]*Scope\b/im.test(text) && /^[#*\s]*Acceptance criteria\b/im.test(text)

const title = (handoff: string): string => (/NEXT STEP:[*\s]*(.*)/i.exec(handoff)?.[1] || '').replace(/[*\s]+$/, '').slice(0, 200)

const implement = (context: CycleContext & { handoff: string }): string => `You are the implementation agent in Harness Vision mode, ${cycleLabel(context)}. The council unanimously ratified the handoff below. Implement its entire scope exactly in the existing working directory of workspace "${context.workspace.name || context.workspace.id}" (${context.workspace.cwd}).

Agreed handoff, verbatim:
${context.handoff}

Rules:
- Use subagents to explore and implement independent parts of the agreed scope in parallel, then integrate their work.
- Stay inside the agreed scope and stop at its acceptance criteria. Leave the out-of-scope items alone.
- Follow the workspace's own instructions and conventions. Inspect existing code before changing it.
- The Vision MCP (server "vision") is available for more context. ${documentRules}
- Do not edit the vision document. You will be asked to refresh the current-status document in the next turn, so leave it for now.
- If you are blocked or the handoff cannot be done as written, stop and say so instead of doing different work.

Finish with a factual report: what you changed and where, each acceptance criterion with whether it is implemented and whether you actually checked it and how, what remains, and anything uncertain. Do not claim verification you did not perform.${priorInput(context.userInput)}`

const refresh = ({ cycle, userInput }: CycleContext & { handoff: string }): string => `Vision mode, cycle ${cycle}: now refresh the current-status document so the next cycle decides from the real state.

${documentRules}
Then replace current-status with edit, using the revision you read, or use create if it does not exist yet. On a revision conflict, read again and retry.

The document describes the whole workspace against the vision, not just this cycle. Update it in place and keep it compact:
- What is implemented, including what you just changed, with file references.
- What remains toward the vision, and known dependencies or blockers.
- Unresolved uncertainty.
- What is unverified. Finishing a task is not proof that it works: record a behaviour as verified only if it was actually checked, and say how.${userInput.length ? '\n- Decisions the user gave during this run, under a "User decisions" heading, if they are not recorded yet.' : ''}

Do not edit the vision document. Reply with a short summary of what you recorded.`

export default definePlugin({
  manifest: { id: 'vision', version: '1.0.0', sdkVersion: 1 },
  getModes: () => [{
    id: 'vision',
    label: 'Vision',
    hint: 'Each cycle the council reviews related ideas and agrees on a handoff. The implementer delivers it and refreshes current status.',
    base: 'agent',
    promptOptional: true,
    steerable: false,
    snapshot: false,
    sendLabel: 'Start Vision mode',
    placeholder: 'Optional direction for this run…',
    // Started from the Vision mode panel, which also shows cycles and questions.
    surfaces: ['panel'],
    analytics: { version: 1, report: context => require('./report')(context) },
    createRuntime: (host) => createVisionRuntime(host, { summarize, deliberate, actionable, title, implement, refresh }),
  }],
} satisfies PluginDefinition)
