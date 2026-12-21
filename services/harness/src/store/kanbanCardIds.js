const { UUID, matches } = require('./groups/layout')

const kanbanCardIds = (...ids) => [...new Set(ids.flat()
  .filter(id => matches(id, UUID))
  .map(id => id.toLowerCase()))]

module.exports = kanbanCardIds
