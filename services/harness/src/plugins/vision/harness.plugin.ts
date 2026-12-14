import { definePlugin, type CycleContext, type CycleMember, type CycleUserInput, type PluginDefinition } from 'harness/sdk'

// Recursive Vision mode. The host runs the cycles and enforces the gates:
// one summarizer per council member, unanimous agreement on one exact
// proposal, and a real change to current-status after each implementation.
// This plugin owns what the agents are told and what counts as a handoff.
// The full vision and current-status documents never go into a prompt: agents
// read them through the Vision MCP and the council only sees per-member briefs.

const USER_INPUT_BUDGET = 24000

const documentRules = 'Read documents only through the Vision MCP (server "vision"). Call discover first. read returns one page at a time: keep calling read with the returned next cursor until next is null, and restart that document if a cursor is reported stale. Never work from a partial read.'

const summarize = ({ member, cycle, cycleCount }: CycleContext & { member: CycleMember }): string => `You are the document summarizer paired with council member "${member.id}" in Harness Vision mode, cycle ${cycle} of ${cycleCount}. You run on the same provider and model as that member (${member.provider} / ${member.model}) and your only output is a compact brief for that member alone. Do not modify files, run mutations, delegate, or contact other agents.

${documentRules}
Read the complete vision document and the complete current-status document. If current-status does not exist, say so and treat progress as unrecorded.

The member will use your brief to decide the single next implementation step, without the full documents. Write for that decision:
- Focus on what remains: unmet requirements, dependencies and ordering, blockers, uncertainty, and anything recorded as unverified.
- Include completed work only as far as needed to avoid redoing it or to build on it, one line per item.
- Offer two to four bounded candidate next steps, each with its reason and prerequisites.
- Say plainly if the vision looks substantially fulfilled, ambiguous, or in need of a user decision, and list the concrete questions that would unblock it.
- Reference sources so details can be looked up: the document name plus a heading or a short quoted phrase.
- Do not copy the documents. State only what they say and mark your own inferences as inferences.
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

// Repeated on every council turn, so the ballot rules are present when voting.
const guidance = 'Vision mode rules. Asking the user for input is a valid outcome. A proposal may be approved only if it is a complete implementation handoff that starts with "NEXT STEP:" and has "## Scope" and "## Acceptance criteria" sections. Never approve text that asks the user questions. If the vision is already substantially fulfilled, needs refinement, or leaves questions that prevent a useful decision, cast humanRequired true with approve false, put your concrete questions in questions, and explain in reason what is already accomplished. Do not invent work merely to continue.'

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

const deliberate = ({ cycle, cycleCount, earlier, userInput }: CycleContext): { prompt: string; guidance: string } => ({
  guidance,
  prompt: `Vision mode, cycle ${cycle} of ${cycleCount}. Decide the single next implementation step toward this workspace's vision.

Each member has a private brief written from the complete vision and current-status documents by a summarizer running on that member's own provider and model. The full documents are deliberately not part of this discussion. If one specific detail matters, you may look it up read-only in the workspace or through the Vision MCP (discover and read), but do not paste document text into your answer.

Identify the most useful bounded next step toward this vision. If the current vision is already substantially fulfilled, needs refinement, or leaves questions that prevent a useful decision, use the existing humanRequired decision with concrete questions and explain what is already accomplished. Do not invent work merely to continue.

Rules for the step:
- Exactly one step, small enough for one implementation agent to finish in one session.
- Build on recorded progress. Do not redo completed work. Treat work recorded as unverified as unverified.
- Respect dependencies: pick a step whose prerequisites are met.
- The vision document is not to be changed by this step.

Write your independent answer, and any later proposal, as the handoff the implementation agent will receive verbatim:
NEXT STEP: <one line title>
## Scope
<what to change, and where>
## Acceptance criteria
<checkable outcomes>
## Relevant context
<completed work to build on, constraints, references to the source documents>
## Out of scope
<nearby work to leave alone>

If you conclude that user input is needed instead, answer with a first line "USER INPUT NEEDED", then what is already accomplished and your concrete questions. Such an answer is not a handoff and must not be approved in a ballot.${earlier.length ? `\n\nSteps already taken in this run: ${JSON.stringify(earlier)}` : ''}${priorInput(userInput)}`,
})

const actionable = (text: string): boolean => /^[#*\s]*NEXT STEP:[*\s]*\S/i.test(text) &&
  /^[#*\s]*Scope\b/im.test(text) && /^[#*\s]*Acceptance criteria\b/im.test(text)

const title = (handoff: string): string => (/NEXT STEP:[*\s]*(.*)/i.exec(handoff)?.[1] || '').replace(/[*\s]+$/, '').slice(0, 200)

const implement = ({ cycle, cycleCount, handoff, workspace, userInput }: CycleContext & { handoff: string }): string => `You are the implementation agent in Harness Vision mode, cycle ${cycle} of ${cycleCount}. A council unanimously agreed on the one step below. Implement exactly that step in the existing working directory of workspace "${workspace.name || workspace.id}" (${workspace.cwd}).

Agreed handoff, verbatim:
${handoff}

Rules:
- Stay inside the agreed scope and stop at its acceptance criteria. Leave the out-of-scope items alone.
- Follow the workspace's own instructions and conventions. Inspect existing code before changing it.
- The Vision MCP (server "vision") is available for more context. ${documentRules}
- Do not edit the vision document. You will be asked to refresh the current-status document in the next turn, so leave it for now.
- If you are blocked or the handoff cannot be done as written, stop and say so instead of doing different work.

Finish with a factual report: what you changed and where, each acceptance criterion with whether it is implemented and whether you actually checked it and how, what remains, and anything uncertain. Do not claim verification you did not perform.${priorInput(userInput)}`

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
    hint: 'Repeatedly turns the workspace vision into one council-agreed implementation step, implements it, and refreshes current status.',
    base: 'agent',
    promptOptional: true,
    steerable: false,
    snapshot: false,
    sendLabel: 'Start Vision mode',
    placeholder: 'Optional direction for this run…',
    // Started from the Vision mode panel, which also shows cycles and questions.
    surfaces: ['panel'],
    cycle: { summarize, deliberate, actionable, title, implement, refresh },
  }],
} satisfies PluginDefinition)
