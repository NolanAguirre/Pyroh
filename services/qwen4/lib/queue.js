const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const config = require('./config')

const RESPONSE_ID = /^resp_[0-9a-f]{32}$/
const TERMINAL = ['completed', 'failed', 'incomplete']

const syncDirectory = async (directory) => {
  const handle = await fs.open(directory, 'r')
  try { await handle.sync() } finally { await handle.close() }
}

const durableWrite = async (file, value) => {
  const handle = await fs.open(file, 'wx', 0o660)
  try {
    await handle.writeFile(JSON.stringify(value))
    await handle.sync()
  } finally { await handle.close() }
}

const createQueue = () => {
  const jobsDir = path.join(config.queueDir, 'jobs')
  const temporaryDir = path.join(config.queueDir, 'tmp')
  const initialize = async () => {
    await fs.mkdir(jobsDir, { recursive: true, mode: 0o2770 })
    await fs.mkdir(temporaryDir, { recursive: true, mode: 0o2770 })
    await syncDirectory(config.queueDir)
  }
  const enqueue = async (request) => {
    const id = `resp_${randomUUID().replaceAll('-', '')}`
    const now = Math.floor(Date.now() / 1000)
    const deadline = now + config.timeoutSeconds
    const response = {
      id, object: 'response', created_at: now, completed_at: null, status: 'queued', background: true,
      model: config.model, output: [], usage: null, error: null, incomplete_details: null,
      instructions: request.instructions, max_output_tokens: request.maxOutputTokens,
      temperature: request.temperature, top_p: request.topP, metadata: request.metadata,
      tools: [], tool_choice: 'auto', parallel_tool_calls: true, previous_response_id: null,
      store: true, truncation: 'disabled', text: { format: { type: 'text' } },
    }
    const directory = path.join(temporaryDir, id)
    await fs.mkdir(directory, { mode: 0o2770 })
    try {
      await durableWrite(path.join(directory, 'request.json'), {
        id, model: config.model, messages: request.messages, deadline,
        retain_until: deadline + config.retentionSeconds,
        max_output_tokens: request.maxOutputTokens, temperature: request.temperature, top_p: request.topP,
      })
      await durableWrite(path.join(directory, 'response.json'), response)
      await durableWrite(path.join(directory, 'pending'), {})
      await syncDirectory(directory)
      // One directory rename publishes the response and claim marker together.
      await fs.rename(directory, path.join(jobsDir, id))
      await syncDirectory(jobsDir)
      await syncDirectory(temporaryDir)
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
    return response
  }
  const retrieve = async (id) => {
    if (!RESPONSE_ID.test(id)) return null
    const directory = path.join(jobsDir, id)
    try {
      const request = JSON.parse(await fs.readFile(path.join(directory, 'request.json'), 'utf8'))
      const response = JSON.parse(await fs.readFile(path.join(directory, 'response.json'), 'utf8'))
      const now = Date.now() / 1000
      if (now >= request.retain_until) return null
      // Also expire reads when the consumer is stopped. It uses the same deadline.
      if (!TERMINAL.includes(response.status) && now >= request.deadline) {
        return { ...response, status: 'failed', error: { code: 'server_error', message: 'Response deadline exceeded' } }
      }
      return response
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }
  return { initialize, enqueue, retrieve }
}

module.exports = { createQueue }
