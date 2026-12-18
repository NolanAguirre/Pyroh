import { HOTKEY_ACTIONS } from './hotkeys'

// Positions stay fixed when the Q0 Max sends a different code after a VIA remap.
const key = (id, label = id, code = id) => ({ id, label, code })
const digit = number => key(`Numpad${number}`, String(number))

export const KEYPAD_KEYS = [
  key('knob', 'Press', 'AudioVolumeMute'), key('Escape', 'Esc'), key('Delete', 'Del'), key('Tab'), key('Backspace', 'Bksp'),
  key('M1', 'M1', ''), key('NumLock', 'Num'), key('NumpadDivide', '/'), key('NumpadMultiply', '*'), key('NumpadSubtract', '−'),
  key('M2', 'M2', ''), digit(7), digit(8), digit(9), key('NumpadAdd', '+'),
  key('M3', 'M3', ''), digit(4), digit(5), digit(6),
  key('M4', 'M4', ''), digit(1), digit(2), digit(3), key('NumpadEnter', 'Enter'),
  key('Fn', 'Fn', ''), digit(0), key('NumpadDecimal', '.'),
  key('dialLeft', 'Turn left', 'AudioVolumeDown'), key('dialRight', 'Turn right', 'AudioVolumeUp'),
]

export const sharedCode = code => Boolean(code && !/^(Numpad|NumLock$|F(1[3-9]|2[0-4])$)/.test(code))

export const keypadCode = (event, allowRepeat = false) => {
  if (event.isComposing || event.keyCode === 229 || (event.repeat && !allowRepeat)
    || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey || event.getModifierState?.('AltGraph')) return ''
  const code = event.code
  if (!code || code === 'Unidentified' || /^(Alt|Control|Shift|Meta)(Left|Right)$/.test(code)) return ''
  return code
}

export const keyForCode = (bindings, code) => {
  if (!code) return undefined
  // Prefer assigned keys, then learned codes, then the factory layout.
  return KEYPAD_KEYS.find(({ id }) => bindings[id]?.action && bindings[id].code === code)
    || KEYPAD_KEYS.find(({ id }) => bindings[id]?.code === code)
    || KEYPAD_KEYS.find(key => !bindings[key.id] && key.code === code)
}

// Ordinary hotkeys use event.key, which can change with Num Lock.
const logicalKeys = {
  NumpadAdd: ['+'], NumpadSubtract: ['-'], NumpadMultiply: ['*'], NumpadDivide: ['/'],
  NumpadDecimal: ['.', ',', 'delete'], NumpadEnter: ['enter'], Space: [' '],
  Minus: ['-'], Equal: ['='], Period: ['.'], Comma: [','], Slash: ['/'], Backquote: ['`'],
  Semicolon: [';'], Quote: ["'"], BracketLeft: ['['], BracketRight: [']'], Backslash: ['\\'],
}
const navigationKeys = ['insert', 'end', 'arrowdown', 'pagedown', 'arrowleft', 'clear', 'arrowright', 'home', 'arrowup', 'pageup']

export const conflictingHotkey = (hotkeys, code) => {
  if (!code) return ''
  const keys = /^Numpad\d$/.test(code)
    ? [code.at(-1), navigationKeys[Number(code.at(-1))]]
    : logicalKeys[code] || [code.replace(/^(Key|Digit)/, '').toLowerCase()]
  return HOTKEY_ACTIONS.find(({ id }) => {
    const binding = hotkeys[id]
    return binding && !binding.ctrl && !binding.alt && !binding.meta && !binding.shift && keys.includes(binding.key)
  })?.label || ''
}
