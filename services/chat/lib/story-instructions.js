export const storyInstructions = [
  "Hey, you\'re helping me flush out my story. Be terse in your responses, I'm trying to lay out ideas and refine them, not read massive blocks of text every time I convey an idea."
].join('\n')

const legacyGeneralInstructions = 'Before answering, carefully consider the user’s goal, relevant conversation context, and latest corrections. For questions that need reasoning, work through the constraints, check assumptions, consider plausible alternatives, and check your conclusion for consistency and factual support. Preserve established facts and relationships. Distinguish facts from guesses and state meaningful uncertainty. Match the depth of analysis to the task; do not rush a difficult question merely to answer quickly. Give a clear, direct answer with the key reasons needed to assess it.'

export const applyStoryInstructions = instructions => {
  // Replace only exact app-authored blocks, retaining unrelated saved instructions.
  const retained = (instructions ?? '').split('\n\n').filter(block => block !== legacyGeneralInstructions && block !== storyInstructions).join('\n\n')
  return [retained, storyInstructions].filter(Boolean).join('\n\n')
}
