import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

const windows = process.platform === 'win32'

export const claudeError = (message, code = 'claude_runtime_error', status = 502) => {
  return Object.assign(new Error(message), { code, status, safe: true })
}

export const runClaudeProcess = async ({ command, args, env, cwd, input = '', signal, onMessage, timeout = 600000, keepInputOpen = false, outputLimit = onMessage ? 33554432 : 65536 }) => {
  if (signal?.aborted) throw claudeError('Claude request cancelled', 'aborted', 499)
  if (Buffer.byteLength(input) > 8388608) throw claudeError('Claude input exceeds 8 MiB', 'input_too_large', 413)

  const child = spawn(command, args, { env, cwd, detached: !windows, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: false })
  let failure
  let complete = false
  let killTimer
  let stdout = ''
  let outputBytes = 0
  let errorBytes = 0
  const kill = (kind) => {
    if (!child.pid) return
    try {
      if (windows) child.kill(kind)
      else process.kill(-child.pid, kind)
    } catch {
      // The process group may already have exited
    }
  }
  const stop = (error) => {
    failure ||= error
    kill('SIGTERM')
    if (!killTimer) killTimer = setTimeout(() => kill('SIGKILL'), 1500)
  }
  const abort = () => stop(claudeError('Claude request cancelled', 'aborted', 499))
  const timer = setTimeout(() => stop(claudeError('Claude request timed out', 'claude_timeout', 504)), timeout)
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const completion = new Promise(resolve => {
    child.once('error', error => {
      stop(claudeError(error.code === 'ENOENT' ? 'Claude CLI is not installed' : 'Unable to start Claude CLI', error.code === 'ENOENT' ? 'claude_not_installed' : 'claude_start_failed'))
    })
    child.once('close', (code, exitSignal) => resolve({ code, exitSignal }))
  })
  child.stdin.on('error', () => {
    if (!complete) stop(claudeError('Claude CLI closed its input', 'claude_input_closed'))
  })
  if (keepInputOpen) child.stdin.write(input)
  else child.stdin.end(input)

  const readOutput = async () => {
    const decoder = new StringDecoder('utf8')
    let pending = ''
    const consume = async (line) => {
      if (!line.trim() || failure || complete) return
      let message
      try {
        message = JSON.parse(line)
      } catch {
        throw claudeError('Claude CLI returned invalid stream data', 'claude_protocol_error')
      }
      if (!message || typeof message !== 'object' || Array.isArray(message)) throw claudeError('Claude CLI returned invalid stream data', 'claude_protocol_error')
      // A control-only request can finish without waiting for the CLI to exit.
      if (await onMessage(message) === true) {
        complete = true
        stop()
      }
    }
    try {
      for await (const chunk of child.stdout) {
        outputBytes += chunk.length
        if (outputBytes > outputLimit) {
          stop(claudeError('Claude CLI output limit reached', 'claude_output_limit'))
          continue
        }
        if (failure) continue
        pending += decoder.write(chunk)
        if (!onMessage) continue
        let newline = pending.indexOf('\n')
        while (newline !== -1) {
          if (newline > 8 * 1024 * 1024) throw claudeError('Claude stream message is too large', 'claude_output_limit')
          await consume(pending.slice(0, newline))
          pending = pending.slice(newline + 1)
          newline = pending.indexOf('\n')
        }
        if (pending.length > 8 * 1024 * 1024) throw claudeError('Claude stream message is too large', 'claude_output_limit')
      }
      pending += decoder.end()
      if (onMessage) await consume(pending)
      else stdout = pending
    } catch (error) {
      stop(error?.code ? error : claudeError('Claude stream could not be processed', 'claude_protocol_error'))
    }
  }
  const readErrors = async () => {
    try {
      for await (const chunk of child.stderr) {
        errorBytes += chunk.length
        if (errorBytes > 1048576) stop(claudeError('Claude diagnostic output limit reached', 'claude_output_limit'))
      }
    } catch {
      stop(claudeError('Claude CLI diagnostic stream failed', 'claude_protocol_error'))
    }
  }

  try {
    const [result] = await Promise.all([completion, readOutput(), readErrors()])
    if (failure) throw failure
    return { ...result, stdout }
  } finally {
    clearTimeout(timer)
    clearTimeout(killTimer)
    signal?.removeEventListener('abort', abort)
    kill('SIGKILL')
    child.stdin.destroy()
    child.stdout.destroy()
    child.stderr.destroy()
  }
}
