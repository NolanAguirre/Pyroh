import { spawn } from 'node:child_process'
import { failure } from './errors.js'

export const searchLimits = Object.freeze({
  entries: 1000,
  directories: 128,
  path_segments: 16,
  files: 128,
  file_bytes: 1024 * 1024,
  input_bytes: 8 * 1024 * 1024,
  query_bytes: 1024,
  matches: 100,
  snippet_characters: 320,
  output_bytes: 2 * 1024 * 1024,
  result_bytes: 64 * 1024,
  stderr_bytes: 8 * 1024,
  milliseconds: 5000
})

const invalid = message => failure(400, message, 'file_error')

export const searchFiles = async (args, signal, produce) => {
  const { query, path, match_case: matchCase } = args
  if (typeof query !== 'string' || !query.length || query.length > searchLimits.query_bytes || Buffer.byteLength(query) > searchLimits.query_bytes || /[\u0000-\u0008\u000a-\u001f\u007f]/.test(query) || Buffer.from(query).toString('utf8') !== query) throw invalid('Search query must be 1–1024 UTF-8 bytes without line breaks or control characters other than tabs')
  if (matchCase !== null && typeof matchCase !== 'boolean') throw invalid('match_case must be true, false, or null')
  signal.throwIfAborted()
  const report = {
    ok: true, path, query, match_case: matchCase === true, matches: [], truncated: false,
    scanned: { entries: 0, directories: 0, files: 0, read_budget_bytes: 0 },
    submitted_files: 0,
    submitted_bytes: 0,
    skipped: {},
    limit_reached: [],
    limits: searchLimits
  }
  const controller = new AbortController()
  const segments = []
  let nextLine = 1
  let outputBytes = 0
  let resultBytes = 0
  let stderrBytes = 0
  let pending = Buffer.alloc(0)
  let processError
  let closed = false
  let killTimer
  // Only stdin is searched. No account path, inherited configuration, or shell reaches rg.
  const child = spawn('rg', ['--no-config', '--fixed-strings', '--text', '--json', '--line-buffered', '--color=never', '--max-count=101', matchCase ? '--case-sensitive' : '--ignore-case', '--', query, '-'], {
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const stop = () => {
    if (!controller.signal.aborted) controller.abort()
    child.stdin.destroy()
    if (closed) return
    child.kill('SIGTERM')
    if (!killTimer) killTimer = setTimeout(() => child.kill('SIGKILL'), 100)
  }
  const limit = reason => {
    if (!report.limit_reached.includes(reason)) report.limit_reached.push(reason)
    stop()
  }
  const fail = message => {
    processError ||= invalid(message)
    stop()
  }
  const completion = new Promise(resolve => {
    child.on('error', error => {
      processError = invalid(error.code === 'ENOENT' ? 'File search requires ripgrep (rg), which is not installed or available' : 'File search could not start ripgrep')
      stop()
    })
    child.on('close', (code, exitSignal) => {
      closed = true
      clearTimeout(killTimer)
      if (!controller.signal.aborted && code !== 0 && code !== 1) processError ||= invalid('Ripgrep could not complete the file search')
      if (!controller.signal.aborted && exitSignal) processError ||= invalid('Ripgrep was interrupted')
      resolve()
    })
  })
  child.stdin.on('error', error => {
    if (!controller.signal.aborted && error.code !== 'EPIPE') fail('File search could not send input to ripgrep')
  })
  child.stdout.on('error', () => fail('File search could not read ripgrep output'))
  child.stderr.on('error', () => fail('File search could not read ripgrep diagnostics'))
  child.stderr.on('data', chunk => {
    stderrBytes += chunk.length
    if (stderrBytes > searchLimits.stderr_bytes) limit('stderr_bytes')
  })
  child.stdout.on('data', chunk => {
    if (controller.signal.aborted) return
    outputBytes += chunk.length
    if (outputBytes > searchLimits.output_bytes) return limit('output_bytes')
    pending = Buffer.concat([pending, chunk])
    let end = pending.indexOf(10)
    while (end !== -1) {
      const line = pending.subarray(0, end)
      pending = pending.subarray(end + 1)
      try {
        const event = JSON.parse(line.toString('utf8'))
        if (event.type === 'match') {
          const data = event.data
          const segment = segments.find(item => data.line_number >= item.start && data.line_number < item.end)
          if (!segment || typeof data.lines?.text !== 'string' || !Number.isSafeInteger(data.submatches?.[0]?.start)) throw invalid('Invalid search output')
          if (report.matches.length >= searchLimits.matches) return limit('matches')
          const text = data.lines.text.replace(/\r?\n$/, '')
          const before = Buffer.from(text).subarray(0, data.submatches[0].start).toString('utf8')
          const characters = Array.from(text)
          const offset = Array.from(before).length
          const start = Math.max(0, offset - Math.floor(searchLimits.snippet_characters / 3))
          const snippet = characters.slice(start, start + searchLimits.snippet_characters).join('')
          const match = { path: segment.path, line: data.line_number - segment.start + 1, snippet, snippet_truncated: start > 0 || start + searchLimits.snippet_characters < characters.length }
          const size = Buffer.byteLength(JSON.stringify(match))
          if (resultBytes + size > searchLimits.result_bytes - 8192) return limit('result_bytes')
          resultBytes += size
          report.matches.push(match)
        }
      } catch {
        return fail('Ripgrep returned invalid search output')
      }
      end = pending.indexOf(10)
    }
  })
  const onAbort = () => stop()
  signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => limit('milliseconds'), searchLimits.milliseconds)
  const submit = async (relative, bytes) => {
    controller.signal.throwIfAborted()
    let lines = 0
    for (const byte of bytes) if (byte === 10) lines += 1
    const needsNewline = bytes.length > 0 && bytes[bytes.length - 1] !== 10
    if (needsNewline) lines += 1
    segments.push({ path: relative, start: nextLine, end: nextLine + lines })
    nextLine += lines
    const input = needsNewline ? Buffer.concat([bytes, Buffer.from('\n')]) : bytes
    await new Promise((resolve, reject) => {
      child.stdin.write(input, error => error ? reject(error) : resolve())
    })
    report.submitted_files += 1
    report.submitted_bytes += bytes.length
  }
  try {
    if (signal.aborted) stop()
    try {
      await produce(submit, controller.signal, report)
      if (!controller.signal.aborted) child.stdin.end()
    } catch (error) {
      // A max-count exit may close stdin before its final match events are delivered.
      if (error.code !== 'EPIPE' && !controller.signal.aborted) {
        processError ||= error
        stop()
      }
    }
    await completion
    signal.throwIfAborted()
    if (processError) throw processError
    if (pending.length && !controller.signal.aborted) throw invalid('Ripgrep returned incomplete search output')
    report.truncated = report.limit_reached.length > 0 || Object.keys(report.skipped).length > 0
    return report
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
    stop()
    await completion
    clearTimeout(killTimer)
    child.stdout.destroy()
    child.stderr.destroy()
  }
}
