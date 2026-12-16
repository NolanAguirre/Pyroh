const remote = require('../lib/remote')

const QUEUE_DIR = process.env.QUEUE_DIR

const health = (_req, res) => {
  res.json({ status: 'ok', queue_dir: remote.enabled ? null : QUEUE_DIR || null })
}

module.exports = health
