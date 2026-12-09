const kanban = require('./kanban')
const assistant = require('./kanbanAssistant')
const workspaces = require('../store/workspaceStore')

const createWorkList = () => {
  const fail = message => { throw Object.assign(new Error(message), { status: 400 }) }
  const list = async () => {
    const board = await kanban.getSystemBoard()
    if (!board) return { board: null, columns: [], items: [] }
    const columns = []
    const items = []
    let columnPage = { offset: 0 }
    while (columnPage) {
      const page = await kanban.listColumns({ boardId: board.id, limit: 100, ...columnPage })
      columns.push(...page.items)
      columnPage = page.next
    }
    let itemPage = { columnOffset: 0, itemOffset: 0 }
    while (itemPage) {
      const page = await kanban.listItems({ boardId: board.id, parentId: null, limit: 100, ...itemPage })
      items.push(...page.items)
      itemPage = page.next
    }
    return { board, columns, items }
  }
  const request = async ({ requestId, prompt, workspaceId, sourceUrl, previousRequestId } = {}) => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 20000) fail('Enter a request of up to 20,000 characters')
    if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) fail('Invalid request ID')
    if (workspaceId != null && (typeof workspaceId !== 'string' || workspaceId.length > 300)) fail('Invalid workspace')
    if (sourceUrl != null && (typeof sourceUrl !== 'string' || sourceUrl.length > 2000 || !sourceUrl.startsWith('/harness/?'))) fail('Invalid source link')
    const previous = previousRequestId ? assistant.get(previousRequestId) : null
    if (previous && (!previous.target?.workList || previous.status === 'running')) fail('Finish the previous work-list request first')
    const board = await kanban.getSystemBoard({ create: true })
    return assistant.request({ requestId, prompt, boardId: board.id, workspaceId: workspaces.SYSTEM_WORKSPACE_ID }, {
      workListContext: { workspaceId: workspaceId || null, sourceUrl: sourceUrl || null,
        previousResult: previous?.result || null },
    })
  }
  return { list, request }
}

module.exports = createWorkList()
