const createSpeechSessionApi = () => {
  const request = async (path, { machine, body, signal } = {}) => {
    const prefix = `/harness${machine ? `/m/${encodeURIComponent(machine)}` : ''}`
    const response = await fetch(`${prefix}${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw Object.assign(new Error(result.error || 'Could not reach Harness.'), { status: response.status })
    return result
  }

  const listWorkspaces = async ({ signal } = {}) => {
    const config = await request('/machines.json', { signal }).catch(error => {
      if (signal?.aborted) throw error
      return {}
    })
    const machines = Array.isArray(config.machines) ? config.machines : []
    const targets = config.self && machines.includes(config.self) ? machines : [null, ...machines]
    // Require the complete catalog so an unavailable machine cannot hide an ambiguous name.
    const lists = await Promise.all(targets.map(async machine => {
      const { workspaces } = await request('/api/workspaces', { machine, signal })
      return workspaces.map(workspace => ({ ...workspace, machine,
        displayName: `${workspace.name}${machine ? `@${machine}` : ''}`,
      }))
    }))
    return lists.flat().map(workspace => ({ ...workspace, name: workspace.displayName }))
  }

  const getModes = async (workspace, { signal } = {}) => {
    const { harness } = await request('/api/session-defaults', { machine: workspace.machine, signal })
    // Speech commands start ordinary sessions, so only composer modes apply.
    const query = new URLSearchParams({ provider: harness.provider, surface: 'session' })
    const { modes } = await request(`/api/workspaces/${encodeURIComponent(workspace.id)}/modes?${query}`, { machine: workspace.machine, signal })
    return modes
  }

  const createSession = async workspace => {
    const { session } = await request(`/api/workspaces/${encodeURIComponent(workspace.id)}/sessions`, {
      machine: workspace.machine,
      body: { defaultsContext: 'harness' },
    })
    return session
  }

  const submit = (workspace, session, body) => request(`/api/sessions/${encodeURIComponent(session.id)}/submissions`, { machine: workspace.machine, body })
  const taggedId = (id, machine) => machine ? `${id}@${machine}` : id
  const sessionUrl = (workspace, session) => {
    const query = new URLSearchParams({ workspace: taggedId(workspace.id, workspace.machine) })
    if (session) query.set('session', taggedId(session.id, workspace.machine))
    return `/harness/?${query}`
  }

  return { listWorkspaces, getModes, createSession, submit, sessionUrl, taggedId }
}

export default createSpeechSessionApi
