const plainKey = (key) => ({ key, ctrl: false, alt: false, shift: false, meta: false })

export const DEFAULT_HOTKEYS = {
  newChat: { ...plainKey(' '), ctrl: true },
  chatDictation: { ...plainKey(' '), ctrl: true, shift: true },
  workspace: plainKey('a'),
  editor: plainKey('c'),
  terminal: plainKey('t'),
  kanban: plainKey('k'),
  notes: plainKey('n'),
  git: plainKey('g'),
  analytics: plainKey('y'),
}

export const HOTKEY_ACTIONS = [
  { id: 'newChat', label: 'New chat in current workspace', scope: 'global' },
  { id: 'chatDictation', label: 'Start or stop main chat dictation', scope: 'global' },
  { id: 'workspace', label: 'Workspace picker', scope: 'nonInput' },
  { id: 'editor', label: 'Editor', scope: 'nonInput' },
  { id: 'terminal', label: 'Terminal', scope: 'nonInput' },
  { id: 'kanban', label: 'Kanban', scope: 'nonInput' },
  { id: 'notes', label: 'Notes', scope: 'nonInput' },
  { id: 'git', label: 'Git', scope: 'nonInput' },
  { id: 'analytics', label: 'Analytics', scope: 'nonInput' },
]

export const DEFAULT_NEW_SESSION_HOTKEYS = {
  q: 'codex',
  w: 'claude',
  e: 'cursor',
  r: 'grok',
  t: 'google',
}

export const isGlobalHotkey = (action) => HOTKEY_ACTIONS.some(({ id, scope }) => id === action && scope === 'global')

export const conflictsWithSubmit = (event, action) => action === 'chatDictation' && event.key === 'Enter' && (event.ctrlKey || event.metaKey)

export const hotkeyFromEvent = (event, action = 'newChat') => {
  if (event.isComposing || event.keyCode === 229 || event.repeat || event.getModifierState?.('AltGraph')) return null
  if (conflictsWithSubmit(event, action)) return null
  if (['Control', 'Alt', 'Shift', 'Meta', 'Dead', 'Unidentified', 'Process', 'Tab', 'Escape'].includes(event.key)) return null
  if (isGlobalHotkey(action) && !event.ctrlKey && !event.altKey && !event.metaKey && !/^F([1-9]|1[0-2])$/.test(event.key)) return null
  return { key: event.key.toLowerCase(), ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey }
}

export const matchesHotkey = (event, hotkey) => Boolean(hotkey
  && event.key.toLowerCase() === hotkey.key
  && event.ctrlKey === hotkey.ctrl && event.altKey === hotkey.alt
  && event.shiftKey === hotkey.shift && event.metaKey === hotkey.meta)

export const sameHotkey = (a, b) => Boolean(a && b
  && a.key === b.key && a.ctrl === b.ctrl && a.alt === b.alt
  && a.shift === b.shift && a.meta === b.meta)

// Explicit stored bindings win over defaults. Older duplicate bindings keep the first action.
export const resolveHotkeys = (stored = {}) => {
  const hotkeys = { ...DEFAULT_HOTKEYS, ...stored }
  const disabled = []
  const claimed = []
  const actions = [...HOTKEY_ACTIONS].sort((a, b) => Number(Object.hasOwn(stored, b.id)) - Number(Object.hasOwn(stored, a.id)))
  actions.forEach(({ id }) => {
    if (!hotkeys[id]) return
    if (claimed.some((binding) => sameHotkey(binding, hotkeys[id]))) {
      hotkeys[id] = null
      disabled.push(id)
    } else {
      claimed.push(hotkeys[id])
    }
  })
  return { hotkeys, disabled }
}

export const formatHotkey = (hotkey) => {
  if (!hotkey) return 'Disabled'
  const key = hotkey.key === ' ' ? 'Space' : hotkey.key.length === 1 ? hotkey.key.toUpperCase() : hotkey.key[0].toUpperCase() + hotkey.key.slice(1)
  return [hotkey.ctrl && 'Ctrl', hotkey.alt && 'Alt', hotkey.shift && 'Shift', hotkey.meta && 'Meta', key].filter(Boolean).join(' + ')
}

const INPUT_OWNER = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"], [role="combobox"], [role="spinbutton"], [role="slider"], [role="checkbox"], [role="radio"], [role="switch"], .monaco-editor, .cm-editor, .CodeMirror, .ace_editor, .xterm, [data-hotkeys-ignore]'
const POPUP_OWNER = '.popup__backdrop, .drawer__backdrop, dialog[open], [role="dialog"], [aria-modal="true"], [role="menu"], [role="listbox"], .form-dropdown__menu'

export const hasInputFocus = (event) => [event.target, document.activeElement, ...(event.composedPath?.() || [])]
  .some((element) => element?.isContentEditable || element?.closest?.(INPUT_OWNER)
    || (['Enter', ' '].includes(event.key) && element?.closest?.('button, a[href], summary, [role="button"], [role="link"]')))

export const allowsChatDictation = event => !hasInputFocus(event) || Boolean(event.target.closest?.('.composer'))

export const hotkeyBlocked = (event, { allowedMenu, keypad = false } = {}) => {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return true
  const blocked = keypad ? '[data-hotkey-recorder], [data-hotkeys-ignore]' : '[data-hotkey-recorder], [data-hotkeys-ignore], .xterm'
  if ([event.target, document.activeElement, ...(event.composedPath?.() || [])].some(element => element?.closest?.(blocked))) return true
  return [...document.querySelectorAll(POPUP_OWNER)].some((element) =>
    !allowedMenu?.contains(element) && element.getClientRects().length > 0 && !element.closest('[hidden], [aria-hidden="true"]'))
}
