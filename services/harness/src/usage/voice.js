const fs = require('fs')
const path = require('path')
const readline = require('readline')
const config = require('./config')
const { nonnegative, unavailable } = require('./common')

const getVoice = async range => {
  const base = { id: 'voice-local', label: 'Local dictation activity',
    source: { label: 'Harness voice service · successful OpenAI transcription responses' },
    scope: 'Recorded on this machine since usage recording was added', totals: [], history: [] }
  let files
  try { files = await fs.promises.readdir(config.voiceDir) }
  catch (err) {
    return { ...base, ...unavailable('unavailable', err.code === 'ENOENT'
      ? 'No local dictation records yet. Earlier requests cannot be reconstructed. OpenAI admin usage can provide earlier organization history.'
      : 'Local dictation records could not be read. Check VOICE_USAGE_DIR access.'), configuration: ['VOICE_USAGE_DIR (same directory in services/voice and services/harness)'] }
  }
  const selected = files.filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name.slice(0, 10) >= range.start && name.slice(0, 10) <= range.end).sort()
  let requests = 0
  let seconds = 0
  let timedRequests = 0
  let tokens = 0
  let tokenRequests = 0
  let malformed = false
  const daily = []
  for (const file of selected) {
    const seen = new Set()
    let count = 0
    const input = fs.createReadStream(path.join(config.voiceDir, file))
    const lines = readline.createInterface({ input, crlfDelay: Infinity })
    input.on('error', err => lines.emit('error', err))
    try {
      for await (const line of lines) {
        let event
        try { event = JSON.parse(line) } catch {
          malformed = true
          continue
        }
        if (typeof event.id !== 'string' || typeof event.recordedAt !== 'string') {
          malformed = true
          continue
        }
        if (seen.has(event.id)) continue
        seen.add(event.id)
        const at = Date.parse(event.recordedAt)
        if (!Number.isFinite(at)) {
          malformed = true
          continue
        }
        if (at < range.startMs || at >= range.endMs) continue
        requests += 1
        count += 1
        if (nonnegative(event.seconds) !== null) {
          seconds += event.seconds
          timedRequests += 1
        }
        if (nonnegative(event.totalTokens) !== null) {
          tokens += event.totalTokens
          tokenRequests += 1
        }
      }
    } catch { malformed = true }
    finally {
      lines.close()
      input.destroy()
    }
    if (count) daily.push({ label: `${file.slice(0, 10)} · recorded requests`, value: count, unit: 'requests' })
  }
  return { ...base, status: malformed ? 'partial' : requests ? 'available' : 'unavailable',
    fetchedAt: new Date().toISOString(), staleAfterMs: 60000,
    message: `${requests ? 'Successful local requests only. Recording began with this feature. Organization usage may also include these requests, so they are not added to it.' : 'No recorded requests in this range. Earlier or unrecorded usage is unknown.'} Money is unavailable locally. See OpenAI reported costs for charges.${malformed ? ' Some records were unreadable, so activity is incomplete.' : ''}`,
    metrics: [
      { label: 'Recorded transcriptions', value: requests || null, unit: 'requests' },
      { label: `Reported audio duration (${timedRequests} of ${requests} requests)`, value: timedRequests ? seconds : null, unit: 'seconds' },
      { label: `Reported tokens (${tokenRequests} of ${requests} requests)`, value: tokenRequests ? tokens : null, unit: 'tokens' },
      ...daily,
    ] }
}

module.exports = { getVoice }
