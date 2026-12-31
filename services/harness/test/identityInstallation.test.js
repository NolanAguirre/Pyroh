const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const fileLock = require('../src/store/fileLock')
const { createIdentityState } = require('../src/distributed/identity/state')

const fixture = context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-identity-'))
  context.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const writeDir = path.join(root, 'data')
  const anchorDir = path.join(root, 'anchors')
  const identity = createIdentityState({ writeDir, anchorDir })
  const installation = identity.installation()
  return { root, writeDir, anchorDir, identity, installation }
}

test('an enrolled installation can be read under contention but still requires its anchor', context => {
  const { identity, installation, anchorDir } = fixture(context)
  context.mock.method(fileLock, 'acquire', () => assert.fail('Unexpected identity lock'))
  assert.deepEqual(identity.installation(), installation)
  fs.rmSync(anchorDir, { recursive: true })
  assert.throws(() => identity.installation(), { code: 'reenrollment_required' })
})

test('a copied installation cannot claim its source identity, but a move updates the anchor under lock', context => {
  const { root, writeDir, anchorDir, installation } = fixture(context)
  const destination = path.join(root, 'destination')
  fs.cpSync(writeDir, destination, { recursive: true })
  const copy = createIdentityState({ writeDir: destination, anchorDir })
  assert.throws(() => copy.installation(), { code: 'reenrollment_required' })
  fs.rmSync(writeDir, { recursive: true })
  const acquire = context.mock.method(fileLock, 'acquire')
  assert.deepEqual(copy.installation(), installation)
  assert.equal(acquire.mock.callCount(), 2)
  assert.deepEqual(copy.installation(), installation)
  assert.equal(acquire.mock.callCount(), 2)
})
