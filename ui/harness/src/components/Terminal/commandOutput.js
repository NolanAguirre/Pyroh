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
  let prompt = ''

  const buffer = () => term.buffer.active
  const row = () => buffer().baseY + buffer().cursorY
  const normal = () => buffer().type === 'normal'

  const begin = () => {
    start?.dispose()
    start = term.registerMarker()
    column = buffer().cursorX
    saved = ''
    awaitLineFeed = false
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

  const finish = (endColumn = buffer().cursorX) => {
    awaitLineFeed = false
    if (!start) return
    let text = ''
    if (!start.isDisposed && start.line <= row()) {
      const last = buffer().getLine(row())
      const from = start.line === row() ? column : 0
      text = saved + readRowsBefore(row()) + last.translateToString(true, from, endColumn)
    }
    start.dispose()
    start = null
    saved = ''
    prompt = ''
    onOutput(text.replace(/\n$/, ''))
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
    bracketedPaste = true
    if (enabled) finish(0)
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
    if (shellMarkers || bracketedPaste || !normal() || !start || !prompt) return
    if (buffer().getLine(row()).translateToString(true).startsWith(prompt)) finish(0)
  })

  return {
    write: (data) => term.write(data),
    resize: ({ cols, rows }) => term.resize(cols, rows),
    input: (data) => {
      if (shellMarkers || bracketedPaste || !normal() || start) return
      // Plain shells expose their prompt as text. Remember it before the first keystroke.
      if (!prompt) prompt = buffer().getLine(row()).translateToString(false, 0, buffer().cursorX)
      if (/[\r\n]/.test(data)) awaitLineFeed = true
    },
    dispose: () => term.dispose(),
  }
}
