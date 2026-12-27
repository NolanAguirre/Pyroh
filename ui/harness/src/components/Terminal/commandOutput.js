import { Terminal } from '@xterm/xterm'
import { DEFAULT_SIZE } from './terminalUtils'

const MAX_CAPTURE_LENGTH = 16 * 1024 * 1024

// Read rendered cells so colors, cursor movement and soft wraps copy as plain text.
export const createCommandOutput = (size, onOutput) => {
  const term = new Terminal({ ...DEFAULT_SIZE, ...size, allowProposedApi: true, scrollback: 1024 })
  let start = null
  let column = 0
  let saved = ''
  let awaitLineFeed = false
  let shellMarkers = false
  let bracketedPaste = false
  let pasteBeforePrompt = false
  let prompt = ''
  let promptColumns = 0
  let live = false

  const buffer = () => term.buffer.active
  const row = () => buffer().baseY + buffer().cursorY
  const normal = () => buffer().type === 'normal'

  const begin = () => {
    start?.dispose()
    start = term.registerMarker()
    column = buffer().cursorX
    saved = ''
    awaitLineFeed = false
    live = false
    onOutput(null)
  }

  const readRowsBefore = (end) => {
    let text = ''
    for (let y = start.line; y < end; y += 1) {
      const wrapped = buffer().getLine(y + 1)?.isWrapped
      text += buffer().getLine(y).translateToString(!wrapped, y === start.line ? column : 0)
      if (!wrapped) text += '\n'
    }
    return text
  }

  const readOutput = (endColumn = buffer().cursorX) => {
    if (!normal() || !start || start.isDisposed || start.line > row()) return ''
    const last = buffer().getLine(row())
    const from = start.line === row() ? column : 0
    const text = saved + readRowsBefore(row()) + last.translateToString(true, from, endColumn)
    return text.replace(/\n$/, '')
  }

  const finish = (endColumn) => {
    awaitLineFeed = false
    if (!start) return
    const text = readOutput(endColumn)
    start.dispose()
    start = null
    saved = ''
    prompt = ''
    onOutput(text ? () => text : null)
  }

  term.onScroll(() => {
    // Keep completed rows before they fall out of scrollback during a long command.
    if (!normal() || !start || start.isDisposed || buffer().baseY - start.line < 512) return
    const end = buffer().baseY
    saved += readRowsBefore(end)
    start.dispose()
    // An open-ended command such as tail -f must not retain unlimited output.
    if (saved.length > MAX_CAPTURE_LENGTH) {
      saved = ''
      return
    }
    start = term.registerMarker(end - row())
    column = 0
  })

  const shellBoundary = (value) => {
    if (!normal()) return false
    const [kind] = value.split(';')
    if (kind === 'C') {
      shellMarkers = true
      begin()
    } else if (kind === 'D' || kind === 'A') {
      finish()
    }
    return false
  }
  term.parser.registerOscHandler(133, shellBoundary)
  term.parser.registerOscHandler(633, shellBoundary)

  // Existing readline and ZLE sessions toggle bracketed paste around command entry.
  const pasteMode = (enabled) => (params) => {
    if (shellMarkers || !normal() || !params.includes(2004)) return false
    // Readline can enable paste before printing the prompt. In that case the
    // current row still belongs to a command that printed no final newline.
    if (enabled && !start) pasteBeforePrompt = buffer().cursorX === 0
    bracketedPaste = true
    if (enabled) finish(pasteBeforePrompt ? buffer().cursorX : 0)
    else if (buffer().cursorX === 0) begin()
    else awaitLineFeed = true
    return false
  }
  term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, pasteMode(true))
  term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, pasteMode(false))

  term.onLineFeed(() => {
    if (awaitLineFeed && normal()) begin()
  })
  term.onWriteParsed(() => {
    if (!start) return
    if (!normal() || start.isDisposed) {
      if (live) onOutput(null)
      live = false
      return
    }
    if (!shellMarkers && !bracketedPaste && prompt) {
      const line = buffer().getLine(row()).translateToString(false, 0, buffer().cursorX)
      if (line.endsWith(prompt)) {
        finish(buffer().cursorX - promptColumns)
        return
      }
    }
    // Read live output only on click so streaming does not rebuild the text per chunk.
    if (!live && readOutput()) {
      live = true
      onOutput(readOutput)
    }
  })

  return {
    write: (data) => term.write(data),
    resize: ({ cols, rows }) => term.resize(cols, rows),
    input: (data) => {
      if (shellMarkers || bracketedPaste || !normal() || start) return
      // Plain shells expose their prompt as text. Remember it before the first keystroke.
      if (!prompt) {
        promptColumns = buffer().cursorX
        prompt = buffer().getLine(row()).translateToString(false, 0, promptColumns)
      }
      if (/[\r\n]/.test(data)) awaitLineFeed = true
    },
    dispose: () => term.dispose(),
  }
}
