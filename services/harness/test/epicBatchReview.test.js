const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const Harness = require('../src/harness/Harness')
const sessions = require('../src/store/sessionStore')
const turns = require('../src/harness/sessionTurn')
const { reviewBatches } = require('../src/harness/epicBatchReview')

const tasks = Array.from({ length: 7 }, (_, index) => ({
  id: randomUUID(), columnId: randomUUID(), title: `Task ${index + 1}`, description: 'Original',
}))

const review = (context, respond) => {
  const prompts = new Map()
  context.mock.method(Harness, 'resolveNewChatTarget', () => ({ provider: 'codex' }))
  context.mock.method(Harness, 'createSession', () => ({ id: randomUUID() }))
  context.mock.method(Harness, 'spawnRun', (sessionId, action, options) => {
    prompts.set(sessionId, JSON.parse(options.promptProvenance.sections.at(-1).text).tasks)
    return { id: randomUUID(), startedAt: Date.now() }
  })
  context.mock.method(sessions, 'updateSession', () => {})
  context.mock.method(sessions, 'loadRun', () => ({ status: 'completed' }))
  context.mock.method(sessions, 'listRuns', () => [])
  context.mock.method(turns, 'awaitTurn', async ({ sessionId }) => {
    const tickets = prompts.get(sessionId).map(({ ref }, index) => ({
      ref, disposition: 'included', description: 'Addition', reason: 'Required',
      dependencies: index ? ['T1'] : [], ownedPaths: [], excludedPaths: [], exclusive: true,
      acceptanceCriteria: ['Observable result'], requiresVerification: false, constraints: [],
    }))
    respond(tickets)
    return JSON.stringify({ tickets })
  })
  return reviewBatches({
    session: { id: 's_prepare', workspaceId: 'w_test' }, epic: { id: randomUUID(), boardId: randomUUID(), title: 'Epic' },
    tasks, signal: new AbortController().signal,
  })
}

test('preparation resolves short references only within the assigned batch', async context => {
  const prepared = await review(context, tickets => {
    assert.deepEqual(tickets.map(ticket => ticket.ref), ['T1', 'T2', 'T3', 'T4', 'T5'].slice(0, tickets.length))
  })
  assert.deepEqual(prepared.map(ticket => ticket.id), tasks.map(task => task.id))
  assert.deepEqual(prepared[2].dependencies, [tasks[0].id])
  assert.deepEqual(prepared[6].dependencies, [tasks[5].id])
  assert.equal(prepared[2].description, 'Original\n\nAddition')
  assert.equal('ref' in prepared[2], false)
})

test('preparation rejects swapped references', async context => {
  await assert.rejects(review(context, tickets => tickets.reverse()), /Expected T1/)
})

test('preparation rejects an injected card ID', async context => {
  await assert.rejects(review(context, tickets => { tickets[0].id = tasks[0].columnId }), /Invalid preparation/)
})

test('preparation rejects dependencies outside the current batch', async context => {
  await assert.rejects(review(context, tickets => {
    if (tickets.length === 2) tickets[1].dependencies = ['T3']
  }), /Invalid dependency reference/)
})
