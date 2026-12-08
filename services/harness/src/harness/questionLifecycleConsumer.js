const { createLifecycleConsumer } = require('./lifecycleConsumer')

const TYPES = new Set(['requested', 'answered', 'cancelled', 'expired'])

const createQuestionLifecycleConsumer = options => {
  return createLifecycleConsumer({
    ...options,
    kind: 'question',
    subject: options.transport.questionLifecycleSubject,
    valid: event => event?.version === 1 && TYPES.has(event.type) && typeof event.questionId === 'string' &&
      (event.runId === null || typeof event.runId === 'string'),
  })
}

module.exports = { createQuestionLifecycleConsumer }
