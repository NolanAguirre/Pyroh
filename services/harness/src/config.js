require('tsx/cjs')
const path = require('node:path')
const os = require('node:os')
const config = require('./config.ts')

const HARNESS_IDENTITY_ANCHOR_DIR = process.env.HARNESS_IDENTITY_ANCHOR_DIR

const anchorPath = HARNESS_IDENTITY_ANCHOR_DIR || path.join(os.homedir(), '.config', 'harness', 'identity-anchors')
config.distributedIdentityAnchorDir = path.resolve(anchorPath === '~' ? os.homedir()
  : anchorPath.startsWith('~/') ? path.join(os.homedir(), anchorPath.slice(2)) : anchorPath)

module.exports = config
