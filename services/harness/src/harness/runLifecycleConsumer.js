const { createLifecycleConsumer } = require('./lifecycleConsumer')

const TYPES = new Set(['started', 'completed', 'failed', 'cancelled'])

const createRunLifecycleConsumer = options => {
  return createLifecycleConsumer({
    ...options,
    kind: 'run',
    subject: options.transport.lifecycleSubject,
    valid: event => event?.version === 1 && TYPES.has(event.type) && typeof event.runId === 'string',
  })
}

module.exports = { createRunLifecycleConsumer }
