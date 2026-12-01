import { fuzzyScore } from 'component-library'

const createSpeechCommands = () => {
  const commands = [
    { id: 'new-session', label: 'New session', pattern: /^\s*((?:create\s+)?new\s+session)(?![\p{L}\p{N}_])/iu },
  ]
  const quotes = { '"': '"', "'": "'", '“': '”', '‘': '’' }
  const normalize = value => value.toLowerCase()
  const skipSpace = (text, start) => start + /^\s*/.exec(text.slice(start))[0].length
  const highlight = (start, end, effect) => ({ start, end, effect, id: `speech-${effect}` })
  const fail = (result, error) => ({ ...result, error })
  const boundary = (text, end) => end === text.length || /[\s:]/.test(text[end])

  const readQuoted = (text, start) => {
    const closing = quotes[text[start]]
    if (!closing) return null
    const end = text.indexOf(closing, start + 1)
    if (end === -1) return { error: 'Close the quoted name.' }
    if (!boundary(text, end + 1)) return { error: 'Add whitespace or a colon after the quoted name.' }
    return { query: text.slice(start + 1, end).trim(), end: end + 1 }
  }

  const matchSpeechCommand = text => {
    if (typeof text !== 'string') return null
    const command = commands.find(entry => entry.pattern.test(text))
    if (!command) return null
    const match = command.pattern.exec(text)
    return {
      id: command.id,
      label: command.label,
      start: match[0].length - match[1].length,
      end: match[0].length,
    }
  }

  const workspaceMatches = (query, workspaces) => {
    if (!query) return []
    const exact = workspaces.filter(workspace => normalize(workspace.name) === normalize(query))
    if (exact.length) return exact.map(workspace => ({ workspace, exact: true }))
    return workspaces
      .filter(workspace => fuzzyScore(workspace.name, query) !== null)
      .map(workspace => ({ workspace, exact: false }))
  }

  const resolveSpeechWorkspace = (text, workspaces = []) => {
    const command = matchSpeechCommand(text)
    if (!command) return null
    const result = {
      commandId: command.id,
      workspace: null,
      workspaceEnd: null,
      highlights: [highlight(command.start, command.end, 'command')],
    }
    const available = Array.isArray(workspaces)
      ? workspaces.filter(workspace => typeof workspace?.name === 'string' && workspace.name.trim())
      : []
    const afterCommand = skipSpace(text, command.end)
    const prefix = /^(?:in\s+the\s+workspace|in\s+workspace|workspace|in)(?=\s|$)\s*/i.exec(text.slice(afterCommand))
    const start = afterCommand + (prefix?.[0].length || 0)
    if (start === text.length || text[start] === ':') return fail(result, 'A workspace name is required.')
    if (!available.length) return fail(result, 'No workspaces are available.')

    const quoted = readQuoted(text, start)
    if (quoted?.error) return fail(result, quoted.error)
    if (quoted && !quoted.query) return fail(result, 'A workspace name is required.')

    const colon = text.indexOf(':', start)
    const workspaceText = text.slice(start, colon === -1 ? text.length : colon)
    const candidates = quoted
      ? workspaceMatches(quoted.query, available).map(match => ({ ...match, end: quoted.end }))
      : Array.from(workspaceText.matchAll(/\S+/g)).flatMap(token => {
        const end = start + token.index + token[0].length
        const query = text.slice(start, end)
        return workspaceMatches(query, available).map(match => ({ ...match, end }))
      })

    // A matching colon-delimited name fixes the boundary. Otherwise, prefer
    // exact names, but never choose between multiple possible prefix lengths.
    const delimited = quoted ? candidates : candidates.filter(candidate => skipSpace(text, candidate.end) === colon)
    const explicit = delimited.length ? delimited : candidates
    const exact = explicit.filter(candidate => candidate.exact)
    const matches = exact.length ? exact : explicit
    if (!matches.length) return fail(result, 'Unknown workspace. Use a workspace name, optionally quoted or followed by a colon.')
    if (new Set(matches.map(match => match.end)).size > 1) {
      return fail(result, 'Ambiguous workspace boundary. Quote the workspace name or put a colon directly after it.')
    }
    if (matches.length > 1) return fail(result, 'Ambiguous workspace. Use its full, unique name.')
    const match = matches[0]
    return {
      ...result,
      workspace: match.workspace,
      workspaceEnd: match.end,
      highlights: [...result.highlights, highlight(start, match.end, 'workspace')],
    }
  }

  const modeAliases = modes => modes.flatMap(mode => {
    const aliases = new Set([mode.id, mode.label].filter(value => typeof value === 'string' && value.trim()).map(normalize))
    return Array.from(aliases, alias => ({ mode, alias }))
  })

  const resolveMode = (text, start, modes) => {
    if (start === text.length || text[start] === ':') return { error: 'A mode name is required after mode.' }
    const quoted = readQuoted(text, start)
    if (quoted?.error) return quoted
    if (quoted && !quoted.query) return { error: 'A mode name is required after mode.' }
    const aliases = modeAliases(modes)
    const matches = aliases.flatMap(({ mode, alias }) => {
      if (quoted) return normalize(quoted.query) === alias ? [{ mode, end: quoted.end }] : []
      const end = start + alias.length
      return normalize(text.slice(start, end)) === alias && boundary(text, end) ? [{ mode, end }] : []
    })
    const delimited = matches.filter(match => text[skipSpace(text, match.end)] === ':')
    const candidates = delimited.length ? delimited : matches
    // An id and label may both match the same mode at the same boundary.
    const unique = Array.from(new Map(candidates.map(match => [JSON.stringify([match.mode.id, match.end]), match])).values())
    if (!unique.length) return { error: 'Unknown mode. Use an exact mode id or label from the target registry.' }
    if (new Set(unique.map(match => match.end)).size > 1) {
      return { error: 'Ambiguous mode boundary. Quote the mode name or put a colon directly after it.' }
    }
    if (unique.length > 1) return { error: 'Ambiguous mode. Use a unique mode id or label.' }
    return unique[0]
  }

  const parseSpeechCommand = (text, { workspaces = [], modes = [] } = {}) => {
    const resolved = resolveSpeechWorkspace(text, workspaces)
    if (!resolved) return null
    const result = { ...resolved, mode: null, prompt: '' }
    if (result.error) return result
    const available = Array.isArray(modes)
      ? modes.filter(mode => typeof mode?.id === 'string' && mode.id.trim())
      : []
    if (!available.length) return fail(result, 'No modes are available in the target registry.')

    const tailStart = skipSpace(text, resolved.workspaceEnd)
    const separated = text[tailStart] === ':'
    const clause = separated ? null : /^(?:(?:with|in)\s+)?mode(?=\s|:|$)\s*/i.exec(text.slice(tailStart))
    const selected = clause
      ? resolveMode(text, tailStart + clause[0].length, available)
      : null
    if (selected?.error) return fail(result, selected.error)

    const defaults = available.filter(mode => normalize(mode.id) === 'agent')
    if (!selected && defaults.length !== 1) {
      return fail(result, defaults.length ? 'The default agent mode is ambiguous.' : 'The default agent mode is missing from the target registry.')
    }
    const mode = selected ? selected.mode.id : defaults[0].id
    const end = selected ? selected.end : resolved.workspaceEnd
    const separator = skipSpace(text, end)
    const promptStart = text[separator] === ':' ? separator + 1 : end
    // Preserve the original suffix, including leading, internal and trailing
    // whitespace. A colon ends metadata, even when the prompt starts with mode.
    const prompt = text.slice(promptStart)
    const highlights = selected
      ? [...result.highlights, highlight(tailStart, selected.end, 'mode')]
      : result.highlights
    const parsed = { ...result, mode, prompt, highlights }
    if (!/\S/.test(prompt)) return fail(parsed, 'A trailing prompt is required.')
    return { ...parsed, highlights: [...highlights, highlight(promptStart, text.length, 'prompt')] }
  }

  return { matchSpeechCommand, resolveSpeechWorkspace, parseSpeechCommand }
}

export const { matchSpeechCommand, resolveSpeechWorkspace, parseSpeechCommand } = createSpeechCommands()
