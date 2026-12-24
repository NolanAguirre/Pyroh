module.exports = {
  // Set enabled: false to explicitly opt out of the built-in Linear adapter.
  // Credentials may come from the adapter's environment fallback.
  linear: { enabled: true },
  // Supply TRELLO_API_KEY and TRELLO_TOKEN in Setup or set apiKey and token here.
  // TRELLO_BOARDS or boards can override automatic matches on open boards.
  // boards: {
  //   '<kanban board UUID>': { boardId: '<Trello board ID>', listMap: { 'To do': 'Backlog', Done: 'Done' } },
  //   '<another kanban board UUID>': '<another Trello board ID>',
  // }
  // Use IDs in listMap to disambiguate duplicate names.
  trello: { enabled: true },
  plugins: [
    // { id: 'audit', handle: async (event, { log }) => { log.info(event.event_id, event.operation) } },
    // Async factory arrows returning { id, version: 1, handle } are also accepted.
  ],
}
