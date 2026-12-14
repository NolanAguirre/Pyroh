const MAX_AGE = 24 * 60 * 60 * 1000

// Preserve daemon completion metadata, but never emit device-wide idle alerts.
// Explicit requests are settled by the completion notification worker.
const capture = (previous, next) => ({
  ...next,
  pushCompletionRunId: ['idle', 'subagent'].includes(next.status) ? next.pushCompletionRunId || null : null,
  pushIdleRunId: previous?.pushIdleRunId || null,
  pushIdleEvents: [],
})

module.exports = { capture, MAX_AGE }
