import { test, expect } from './fixture.js'

const user = {
  __typename: 'User',
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Smoke User',
}
const columnId = '00000000-0000-4000-8000-000000000002'
const card = {
  __typename: 'Card',
  id: '00000000-0000-4000-8000-000000000003',
  referenceNumber: 1,
  title: 'Review workspace changes',
  description: '',
  columnId,
  parentId: null,
  epic: false,
  position: 1,
  archivedAt: null,
  userByAuthorId: user,
}
const column = {
  __typename: 'BoardColumn',
  id: columnId,
  title: 'In progress',
  cardsByColumnId: { nodes: [card] },
}
const board = {
  __typename: 'Board',
  id: '00000000-0000-4000-8000-000000000004',
  externalId: 'w_smoke',
  title: 'Smoke project',
  epicRowsByBoardId: { nodes: [] },
  boardColumnsByBoardId: { nodes: [column] },
}

const mockKanban = async page => {
  await page.route('**/kanban-api/graphql', route => {
    const request = route.request()
    if (request.method() !== 'POST') return route.fallback()
    const { query, variables } = request.postDataJSON() || {}
    if (typeof query !== 'string') return route.fallback()
    if (/\bsignIn\s*\(/.test(query) && variables?.input?.userName === user.name) {
      return route.fulfill({ json: { data: { signIn: { user } } } })
    }
    if (/\bgetOrCreateBoard\s*\(/.test(query) && variables?.input?.externalKey === board.externalId) {
      return route.fulfill({ json: { data: { getOrCreateBoard: { board } } } })
    }
    if (/\bquery\s+Boards\b/.test(query)) {
      return route.fulfill({
        json: { data: { allBoards: { nodes: [board] }, openBlockers: { nodes: [] } } },
      })
    }
    return route.fallback()
  })
}

const signIn = async kanban => {
  await kanban.getByRole('textbox', { name: 'Your name' }).fill(user.name)
  await kanban.getByRole('button', { name: 'Continue', exact: true }).click()
}

const openKanban = async (page, openScreen, params = {}) => {
  await mockKanban(page)
  await openScreen('kanban', params)
  await signIn(page.getByRole('region', { name: 'Kanban', exact: true }))
}

test('sidebar Kanban opens the workspace board in a dialog', async ({ page, openScreen }) => {
  await mockKanban(page)
  await openScreen()
  await page.getByRole('button', { name: 'Kanban', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Workspace Kanban', exact: true })
  await signIn(dialog)

  await expect(dialog.getByRole('heading', { name: 'Smoke Workspace', exact: true })).toBeVisible()
  await expect(dialog.getByRole('link', { name: `Open ${board.title} full page` })).toBeVisible()
  const table = dialog.getByRole('table', { name: `${board.title}: epics and tasks by status` })
  await expect(table.getByText(card.title, { exact: true })).toBeVisible()
})

test('full-page Kanban shows the selected board and its task', async ({ page, openScreen }) => {
  await openKanban(page, openScreen)

  const table = page.getByRole('table', { name: `${board.title}: epics and tasks by status` })
  await expect(table.getByRole('heading', { name: column.title })).toBeVisible()
  await expect(table.getByText(card.title, { exact: true })).toBeVisible()
})

test('Kanban matrix shows the project and its task by status', async ({ page, openScreen }) => {
  await openKanban(page, openScreen, { 'kanban-mode': 'matrix' })

  const matrix = page.getByRole('table', { name: 'Projects by board column' })
  await expect(matrix.getByRole('columnheader', { name: column.title })).toBeVisible()
  await expect(matrix.getByRole('rowheader', { name: board.title })).toBeVisible()
  await expect(matrix.getByText(card.title, { exact: true })).toBeVisible()
})
