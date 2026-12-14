const fs = require('node:fs/promises')
const path = require('node:path')
const { TextDecoder } = require('node:util')
const config = require('../../config')
const paths = require('../../store/paths')
const { enabled } = require('../flag')
const { fail, hash, open, stable, readBytes, byteSource, scan, digest, expectCheckpoint } = require('./io')
const { ensureIndex, anchorFor } = require('./sidecar')

const requireEnabled = () => {
  if (!enabled()) fail('distributed_disabled', 'Distributed transcripts are disabled')
}
const localId = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    fail('transcript_invalid', 'Expected a local session or run ID')
  }
  return value
}
const positive = (value, name) => {
  if (!Number.isSafeInteger(value) || value < 1) fail('transcript_invalid', `${name} must be a positive safe integer`)
}
const recordFrom = (seq, bytes) => {
  const body = bytes.subarray(0, bytes.length - 1)
  const raw = body.toString('utf8')
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(body)
    return { seq, record: JSON.parse(text), raw, parseError: null }
  } catch (error) {
    return { seq, record: null, raw, parseError: error.message }
  }
}

const createTranscriptStore = ({ writeDir = config.writeDir } = {}) => {
  requireEnabled()
  const withTranscript = async (sessionId, action) => {
    requireEnabled()
    const snapshot = await open(paths.eventsFile(localId(sessionId), writeDir))
    try { return await action(snapshot) }
    finally { await snapshot.handle.close() }
  }

  // maxBytes counts source bytes including LF. An oversized first record is an
  // explicit error so callers cannot loop forever on an empty page with more=true.
  const readFromSeq = async (sessionId, afterSeq = 0, { limit = 1000, maxBytes = 1024 * 1024, expectedCheckpoint } = {}) => {
    requireEnabled()
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) fail('transcript_invalid', 'afterSeq must be a nonnegative safe integer')
    positive(limit, 'limit')
    positive(maxBytes, 'maxBytes')
    return withTranscript(sessionId, async snapshot => {
      const index = await ensureIndex(snapshot, path.join(writeDir, 'distributed', 'transcripts', `${sessionId}.index.json`))
      if (expectedCheckpoint !== undefined) expectCheckpoint(await digest(snapshot), expectedCheckpoint)
      if (afterSeq > index.completeSeq) {
        fail('transcript_gap', 'Requested cursor is beyond the last complete transcript line', { afterSeq, lastSeq: index.completeSeq })
      }
      const records = []
      let lastSeq = afterSeq
      let bytes = 0
      const anchor = anchorFor(index, afterSeq + 1)
      await scan(snapshot.handle, { start: anchor.offset, end: snapshot.stat.size, seq: anchor.seq - 1 }, async line => {
        if (line.seq <= afterSeq) return
        if (!line.complete) fail('transcript_incomplete', 'Transcript has an unterminated trailing line', { seq: line.seq })
        if (line.seq !== lastSeq + 1) fail('transcript_gap', 'Transcript sequence is not consecutive')
        const length = line.end - line.start
        if (length > maxBytes - bytes) {
          if (!records.length) fail('transcript_record_too_large', 'Next transcript line exceeds maxBytes', { seq: line.seq, bytes: length })
          return false
        }
        records.push(recordFrom(line.seq, await readBytes(snapshot.handle, line.start, line.end)))
        lastSeq = line.seq
        bytes += length
        if (records.length === limit || bytes === maxBytes) return false
      })
      await stable(snapshot)
      return { records, lastSeq, more: lastSeq < index.seq }
    })
  }

  const checkpoint = (sessionId, { expectedCheckpoint } = {}) => withTranscript(sessionId, async snapshot => {
    const current = await digest(snapshot)
    expectCheckpoint(current, expectedCheckpoint)
    return current
  })

  // Read the native run JSON directly: loadRun also recovers/publishes lifecycle
  // events, which a read-only transcript export must never do.
  const resultBytes = async (sessionId, runId) => {
    let run
    try { run = JSON.parse(await fs.readFile(paths.runFile(sessionId, runId, writeDir), 'utf8')) }
    catch (error) {
      if (error.code === 'ENOENT') fail('transcript_gap', 'Run record is missing')
      if (error instanceof SyntaxError) fail('transcript_invalid', 'Run record is not valid JSON')
      throw error
    }
    if (!run || run.id !== runId || run.sessionId !== sessionId) fail('transcript_invalid', 'Run identity does not match the export')
    if (!['completed', 'cancelled', 'error', 'disconnected', 'interrupted', 'failed'].includes(run.status) ||
      !Number.isSafeInteger(run.endedAt) || run.endedAt <= 0) {
      fail('transcript_run_unfinished', 'Only a finished run can be exported')
    }
    return Buffer.from(JSON.stringify({
      sessionId, runId, status: run.status, endedAt: run.endedAt, result: run.result ?? null, error: run.error ?? null,
    }))
  }

  // events.jsonl is the complete session transcript at this checkpoint, retaining
  // the session's logical seq values across runs. result.json belongs to runId.
  const buildExport = async ({ sessionId, runId, blobs, expectedCheckpoint }) => {
    requireEnabled()
    localId(sessionId)
    localId(runId)
    if (!blobs || typeof blobs.put !== 'function') fail('transcript_invalid', 'Export requires blobs.put(sha256, content)')
    const result = await resultBytes(sessionId, runId)
    return withTranscript(sessionId, async snapshot => {
      const current = await digest(snapshot)
      expectCheckpoint(current, expectedCheckpoint)
      if (current.bytes && (await readBytes(snapshot.handle, current.bytes - 1, current.bytes))[0] !== 10) {
        fail('transcript_incomplete', 'Cannot export an unterminated transcript line')
      }
      try { await blobs.put(current.sha256, byteSource(snapshot)) }
      catch (error) {
        if (error.code === 'hash_mismatch') fail('transcript_checkpoint_mismatch', 'Transcript changed while storing the export')
        throw error
      }
      await stable(snapshot)
      // A later append is outside the pinned checkpoint. A changed final result
      // is a mismatch, even if lifecycle metadata changed independently.
      if (!(await resultBytes(sessionId, runId)).equals(result)) {
        fail('transcript_checkpoint_mismatch', 'Run result changed while exporting')
      }
      const resultHash = hash(result)
      await blobs.put(resultHash, result)
      return {
        sessionId, runId, checkpoint: current,
        entries: [
          { name: 'events.jsonl', sha256: current.sha256, bytes: current.bytes },
          { name: 'result.json', sha256: resultHash, bytes: result.length },
        ],
      }
    })
  }

  return { readFromSeq, checkpoint, buildExport }
}

module.exports = { createTranscriptStore }
