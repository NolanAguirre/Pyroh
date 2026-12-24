module.exports = {
  // Set enabled: false to explicitly opt out of the built-in Linear adapter.
  // Credentials may come from the adapter's environment fallback.
  linear: { enabled: true },
  // Supply TRELLO_API_KEY, TRELLO_TOKEN and TRELLO_BOARDS in Setup or set
  // apiKey, token and boards here. Example boards for two-way moves:
  // boards: {
  //   '<kanban board UUID>': { boardId: '<Trello board ID>', listMap: { 'To do': 'Backlog', Done: 'Done' } },
  //   '<another kanban board UUID>': '<another Trello board ID>',
  // }
  // Omit listMap to match columns and lists by name. Explicit maps select only those lists.
  trello: { enabled: true },
  plugins: [
    // { id: 'audit', handle: async (event, { log }) => { log.info(event.event_id, event.operation) } },
    // Async factory arrows returning { id, version: 1, handle } are also accepted.
  ],
}
