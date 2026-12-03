module.exports = {
  // Set enabled: false to explicitly opt out of the built-in Linear adapter.
  // Credentials may come from the adapter's environment fallback.
  linear: { enabled: true },
  plugins: [
    // { id: 'audit', handle: async (event, { log }) => { log.info(event.event_id, event.operation) } },
    // Async factory arrows returning { id, version: 1, handle } are also accepted.
  ],
}
