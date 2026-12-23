const { parsePitch, parsePronunciationDictionary, dictionaryError } = require('../../../wavenet/pronunciation')
const paths = require('./paths')
const { readJson } = require('./jsonFile')
const { readSection, updateSection } = require('./metadata')

const MIN_TRANSCRIPT_FONT_SIZE = 12
const MAX_TRANSCRIPT_FONT_SIZE = 24
const DEFAULT_TRANSCRIPT_FONT_SIZE = 13
const DEFAULT_CHATGPT_TRANSCRIPT_FONT_SIZE = 15
const DEFAULT_MAX_SUBAGENT_DEPTH = 2
const MAX_SUBAGENT_DEPTH = 10
const DEFAULT_JOB_LIST_LIMIT = 20
const MAX_JOB_LIST_LIMIT = 100
const MIN_TTS_SPEED = 0.5
const MAX_TTS_SPEED = 2
const MIN_CHATGPT_TTS_SPEED = 0.25
const MAX_CHATGPT_TTS_SPEED = 4
const DEFAULT_TTS_SPEED = 1
const DEFAULT_SPELLCHECK_DICTIONARY = ['agent', 'agents', 'sub-agent', 'sub-agents']
const DEFAULT_NEW_CHAT_HOTKEY = { key: ' ', ctrl: true, alt: false, shift: false, meta: false }
const GLOBAL_HOTKEY_ACTIONS = ['newChat', 'chatDictation']
const HOTKEY_ACTIONS = [...GLOBAL_HOTKEY_ACTIONS, 'workspace', 'editor', 'terminal', 'kanban', 'notes', 'git', 'analytics']
// Q0 Max positions from ui/harness/src/keypad.js stay fixed when a key is remapped.
const KEYPAD_KEYS = new Set([
  'knob', 'Escape', 'Delete', 'Tab', 'Backspace',
  'M1', 'NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract',
  'M2', 'Numpad7', 'Numpad8', 'Numpad9', 'NumpadAdd',
  'M3', 'Numpad4', 'Numpad5', 'Numpad6',
  'M4', 'Numpad1', 'Numpad2', 'Numpad3', 'NumpadEnter',
  'Fn', 'Numpad0', 'NumpadDecimal', 'dialLeft', 'dialRight',
])
const KEYPAD_ACTIONS = new Set([...HOTKEY_ACTIONS, '', 'keypad', 'nextWorkspace', 'previousWorkspace', 'briefing', 'dictate'])

const parseKeypadBindings = (value, current = {}) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const bindings = { ...current }
  for (const [id, binding] of Object.entries(value)) {
    if (!KEYPAD_KEYS.has(id)) return null
    if (binding === null) {
      delete bindings[id]
      continue
    }
    if (typeof binding !== 'object' || Array.isArray(binding) || Object.keys(binding).length !== 2) return null
    const { code, action } = binding
    if (typeof code !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(code)) return null
    if (code === 'Unidentified' || /^(Alt|Control|Shift|Meta)(Left|Right)$/.test(code)) return null
    // Provider and panel availability varies by workspace.
    if (typeof action !== 'string' || (!KEYPAD_ACTIONS.has(action) && !/^(chat|panel)-[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(action))) return null
    bindings[id] = { code, action }
  }
  const assigned = new Set()
  for (const { code, action } of Object.values(bindings)) {
    if (!action) continue
    if (assigned.has(code)) return null
    assigned.add(code)
  }
  return bindings
}

const parseHotkeys = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const parsed = {}
  for (const action of HOTKEY_ACTIONS) {
    if (!Object.prototype.hasOwnProperty.call(value, action)) continue
    const binding = value[action]
    if (binding === null) {
      parsed[action] = null
      continue
    }
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return null
    if (typeof binding.key !== 'string' || !binding.key.length || binding.key.length > 32) return null
    if (!['ctrl', 'alt', 'shift', 'meta'].every((key) => typeof binding[key] === 'boolean')) return null
    const key = binding.key.toLowerCase()
    if (['control', 'alt', 'shift', 'meta', 'dead', 'unidentified', 'process', 'escape', 'tab'].includes(key)) return null
    if (GLOBAL_HOTKEY_ACTIONS.includes(action) && !binding.ctrl && !binding.alt && !binding.meta && !/^f([1-9]|1[0-2])$/.test(key)) return null
    if (action === 'chatDictation' && key === 'enter' && (binding.ctrl || binding.meta)) return null
    parsed[action] = { key, ctrl: binding.ctrl, alt: binding.alt, shift: binding.shift, meta: binding.meta }
  }
  return Object.keys(parsed).length ? parsed : null
}

const findHotkeyConflict = (bindings) => {
  const assigned = new Map()
  for (const action of HOTKEY_ACTIONS) {
    const binding = bindings[action]
    if (!binding) continue
    const chord = JSON.stringify([binding.key, binding.ctrl, binding.alt, binding.shift, binding.meta])
    if (assigned.has(chord)) return [assigned.get(chord), action]
    assigned.set(chord, action)
  }
  return null
}

const parseMaxSubagentDepth = (value) =>
  Number.isInteger(value) && value >= 0 && value <= MAX_SUBAGENT_DEPTH ? value : null

const parseJobListLimit = value =>
  Number.isInteger(value) && value >= 1 && value <= MAX_JOB_LIST_LIMIT ? value : null

const parseBoolean = (value) => (typeof value === 'boolean' ? value : null)

const parseSpellcheckDictionary = value => {
  if (!Array.isArray(value)) return null
  const entries = new Map()
  for (const item of value) {
    if (typeof item !== 'string') return null
    const entry = item.trim().replace(/\s+/g, ' ')
    if (!entry || entry.length > 120) return null
    const key = entry.toLowerCase().replace(/’/g, "'")
    if (!entries.has(key)) entries.set(key, entry)
  }
  return [...entries.values()]
}

const parseSidebarLayout = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { header, more } = value
  if (!Array.isArray(header) || !Array.isArray(more) || more.includes('more')) return null
  const ids = new Set()
  for (const id of [...header, ...more]) {
    if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id) || ids.has(id)) return null
    ids.add(id)
  }
  return { header: [...header], more: [...more] }
}

const parseModelFavorites = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value)
  if (!entries.every(([provider, models]) =>
    /^[a-z0-9][a-z0-9_-]*$/.test(provider)
    && !['__proto__', 'constructor', 'prototype'].includes(provider)
    && Array.isArray(models)
    && models.every(model => typeof model === 'string' && model.trim().length > 0)
  )) return null
  return Object.fromEntries(entries.map(([provider, models]) => [provider, [...new Set(models)]]))
}

const parseTtsSpeed = (value) =>
  Number.isFinite(value) && value >= MIN_TTS_SPEED && value <= MAX_TTS_SPEED ? value : null

const parseChatgptTtsSpeed = value =>
  Number.isFinite(value) && value >= MIN_CHATGPT_TTS_SPEED && value <= MAX_CHATGPT_TTS_SPEED ? value : null

const parseTtsMode = value => value === 'local' || value === 'cloud' ? value : null

const parseTtsVoice = value =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{0,128}$/.test(value) ? value : null

const parseTtsSpeakerId = value =>
  value === '' || (Number.isSafeInteger(value) && value >= 0) ? value : null

const parseTranscriptFontSize = (value) => {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < MIN_TRANSCRIPT_FONT_SIZE || value > MAX_TRANSCRIPT_FONT_SIZE) return null
  return value
}

const storageOptions = (writeDir) => ({ writeDir, legacy: () => readJson(paths.uiSettingsFile(writeDir), {}) })

const normalize = (stored) => {
  const size = parseTranscriptFontSize(stored && stored.transcriptFontSize)
  const chatgptSize = parseTranscriptFontSize(stored && stored.chatgptTranscriptFontSize)
  const depth = parseMaxSubagentDepth(stored && stored.maxSubagentDepth)
  const naming = parseBoolean(stored && stored.sessionNaming)
  const audioAutoSubmit = parseBoolean(stored && stored.audioAutoSubmit)
  const ttsSpeed = parseTtsSpeed(stored && stored.ttsSpeed)
  const chatgptTtsSpeed = parseChatgptTtsSpeed(stored && stored.chatgptTtsSpeed)
  const ttsMode = parseTtsMode(stored && stored.ttsMode)
  return {
    transcriptFontSize: size == null ? DEFAULT_TRANSCRIPT_FONT_SIZE : size,
    chatgptTranscriptFontSize: chatgptSize == null ? DEFAULT_CHATGPT_TRANSCRIPT_FONT_SIZE : chatgptSize,
    maxSubagentDepth: depth == null ? DEFAULT_MAX_SUBAGENT_DEPTH : depth,
    jobListLimit: parseJobListLimit(stored?.jobListLimit) ?? DEFAULT_JOB_LIST_LIMIT,
    sessionNaming: naming == null ? true : naming,
    showAiArchiveButton: parseBoolean(stored?.showAiArchiveButton) ?? true,
    inPageTools: parseBoolean(stored?.inPageTools) ?? true,
    spellcheckEnabled: parseBoolean(stored?.spellcheckEnabled) ?? true,
    spellcheckDictionary: parseSpellcheckDictionary(stored?.spellcheckDictionary) ?? [...DEFAULT_SPELLCHECK_DICTIONARY],
    briefingAgentsEnabled: parseBoolean(stored?.briefingAgentsEnabled) ?? true,
    briefingSystemPrompts: parseBoolean(stored && stored.briefingSystemPrompts) ?? true,
    groupIncludedPrompts: parseBoolean(stored?.groupIncludedPrompts) ?? false,
    showPluginDisabledPrompts: parseBoolean(stored?.showPluginDisabledPrompts) ?? false,
    audioAutoSubmit: audioAutoSubmit == null ? false : audioAutoSubmit,
    chatgptAudioAutoSubmit: parseBoolean(stored && stored.chatgptAudioAutoSubmit) ?? false,
    ttsSpeed: ttsSpeed == null ? DEFAULT_TTS_SPEED : ttsSpeed,
    chatgptTtsSpeed: chatgptTtsSpeed == null ? DEFAULT_TTS_SPEED : chatgptTtsSpeed,
    ttsMode: ttsMode ?? 'cloud',
    ttsPitch: parsePitch(stored?.ttsPitch) ?? 0,
    ttsPronunciationDictionary: parsePronunciationDictionary(stored?.ttsPronunciationDictionary) ?? [],
    // Legacy selections without a mode belong to the old local default.
    ttsVoice: ttsMode ? parseTtsVoice(stored && stored.ttsVoice) ?? '' : '',
    ttsSpeakerId: ttsMode ? parseTtsSpeakerId(stored && stored.ttsSpeakerId) ?? '' : '',
    hotkeys: parseHotkeys(stored && stored.hotkeys) || { newChat: { ...DEFAULT_NEW_CHAT_HOTKEY } },
    keypadBindings: parseKeypadBindings(stored?.keypadBindings),
    sidebarLayout: parseSidebarLayout(stored?.sidebarLayout) ?? { header: [], more: [] },
    modelFavorites: parseModelFavorites(stored?.modelFavorites) || {},
  }
}

const getUiSettings = (writeDir) => normalize(readSection('ui', storageOptions(writeDir)))

const saveUiSettings = (patch, writeDir) => normalize(updateSection('ui', (stored) => {
  const next = { ...stored }
  if (Object.hasOwn(patch || {}, 'importKeypadBindings') &&
    (typeof patch.importKeypadBindings !== 'boolean' || !Object.hasOwn(patch, 'keypadBindings'))) {
    const err = new Error('importKeypadBindings must be a boolean supplied with keypadBindings')
    err.status = 400
    throw err
  }
  const fields = [
    ['transcriptFontSize', parseTranscriptFontSize, MIN_TRANSCRIPT_FONT_SIZE, MAX_TRANSCRIPT_FONT_SIZE],
    ['chatgptTranscriptFontSize', parseTranscriptFontSize, MIN_TRANSCRIPT_FONT_SIZE, MAX_TRANSCRIPT_FONT_SIZE],
    ['maxSubagentDepth', parseMaxSubagentDepth, 0, MAX_SUBAGENT_DEPTH],
    ['jobListLimit', parseJobListLimit, 1, MAX_JOB_LIST_LIMIT],
    ['sessionNaming', parseBoolean],
    ['showAiArchiveButton', parseBoolean],
    ['spellcheckEnabled', parseBoolean],
    ['spellcheckDictionary', parseSpellcheckDictionary],
    ['inPageTools', parseBoolean],
    ['briefingAgentsEnabled', parseBoolean],
    ['briefingSystemPrompts', parseBoolean],
    ['groupIncludedPrompts', parseBoolean],
    ['showPluginDisabledPrompts', parseBoolean],
    ['audioAutoSubmit', parseBoolean],
    ['chatgptAudioAutoSubmit', parseBoolean],
    ['ttsSpeed', parseTtsSpeed, MIN_TTS_SPEED, MAX_TTS_SPEED],
    ['chatgptTtsSpeed', parseChatgptTtsSpeed, MIN_CHATGPT_TTS_SPEED, MAX_CHATGPT_TTS_SPEED],
    ['ttsPitch', parsePitch, -20, 20],
    ['ttsPronunciationDictionary', parsePronunciationDictionary],
    ['ttsMode', parseTtsMode],
    ['ttsVoice', parseTtsVoice],
    ['ttsSpeakerId', parseTtsSpeakerId],
    ['hotkeys', parseHotkeys],
    ['keypadBindings', value => parseKeypadBindings(value, parseKeypadBindings(stored.keypadBindings) ?? {})],
    ['sidebarLayout', parseSidebarLayout],
    ['modelFavorites', parseModelFavorites],
  ]
  if (!fields.some(([key]) => Object.prototype.hasOwnProperty.call(patch || {}, key))) {
    const err = new Error(`${fields.map(([key]) => key).join(', ')} is required`)
    err.status = 400
    throw err
  }
  for (const [key, parse, min, max] of fields) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    // Check under the metadata lock. An empty map also counts as initialized.
    if (key === 'keypadBindings' && patch.importKeypadBindings && stored.keypadBindings != null) continue
    const value = parse(patch[key])
    if (value == null) {
      const message = key === 'ttsPronunciationDictionary'
        ? dictionaryError.replace('pronunciationDictionary', 'ttsPronunciationDictionary')
        : key === 'spellcheckDictionary'
        ? 'Each dictionary entry must be a word or phrase of up to 120 characters'
        : key === 'ttsMode'
        ? 'ttsMode must be local or cloud'
        : key === 'ttsVoice'
        ? 'ttsVoice must be an installed voice ID or an empty string'
        : key === 'ttsSpeakerId'
        ? 'ttsSpeakerId must be a nonnegative integer or an empty string'
        : key === 'sidebarLayout'
        ? 'sidebarLayout must have header and more arrays with unique IDs using lowercase letters, digits and hyphens. The "more" ID is allowed only in header.'
        : key === 'modelFavorites'
        ? 'modelFavorites must map provider IDs to arrays of nonempty model IDs'
        : key === 'keypadBindings'
        ? 'keypadBindings must map Q0 Max key IDs to null or a browser code and supported action. Each code can have only one assigned action.'
        : key === 'hotkeys'
        ? `hotkeys must include a supported action (${HOTKEY_ACTIONS.join(', ')}), set to null or a key with boolean ctrl, alt, shift, and meta modifiers. Global shortcuts require Ctrl, Alt, Meta, or F1–F12`
        : min == null ? `${key} must be a boolean` : `${key} must be ${parse === parseTtsSpeed || parse === parseChatgptTtsSpeed || parse === parsePitch ? 'a number' : 'an integer'} from ${min} to ${max}`
      const err = new Error(message)
      err.status = 400
      throw err
    }
    if (key === 'hotkeys') {
      const bindings = { ...normalize(next).hotkeys, ...value }
      const conflict = findHotkeyConflict(bindings)
      if (conflict) {
        const err = new Error(`Key binding conflict: ${conflict[0]} and ${conflict[1]} use the same shortcut`)
        err.status = 400
        throw err
      }
      next.hotkeys = bindings
    } else if (key === 'modelFavorites') {
      next.modelFavorites = { ...normalize(next).modelFavorites, ...value }
    } else {
      if (key === 'ttsMode' && parseTtsMode(next.ttsMode) !== value) {
        next.ttsVoice = ''
        next.ttsSpeakerId = ''
      }
      if (key === 'ttsVoice' && next.ttsVoice !== value) next.ttsSpeakerId = ''
      next[key] = value
    }
  }
  return next
}, storageOptions(writeDir)))

const updateUiSettings = (patch, writeDir) => {
  const result = saveUiSettings(patch, writeDir)
  if (patch?.briefingAgentsEnabled) {
    const { notifyWork } = require('../harness/agentEvents')
    notifyWork('summaries', writeDir)
    notifyWork('briefing', writeDir)
  }
  return result
}

module.exports = {
  MIN_TRANSCRIPT_FONT_SIZE,
  MAX_TRANSCRIPT_FONT_SIZE,
  DEFAULT_TRANSCRIPT_FONT_SIZE,
  DEFAULT_CHATGPT_TRANSCRIPT_FONT_SIZE,
  DEFAULT_MAX_SUBAGENT_DEPTH,
  MAX_SUBAGENT_DEPTH,
  getUiSettings,
  updateUiSettings,
}
