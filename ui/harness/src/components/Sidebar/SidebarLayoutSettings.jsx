import { useState } from 'react'
import { Button, DevScope, FormSearch } from 'component-library'

const locations = { header: 'Header', more: 'More' }
const newSession = 'new-session'

const orderHeader = ids => {
  if (!ids.includes(newSession)) return ids
  return [...ids.filter(id => id !== newSession), newSession]
}

// Keep positions for unavailable panels so changing workspaces doesn't lose them.
export const resolveLayout = (defaults, saved) => {
  const savedHeader = saved?.header ?? []
  const plusIndex = savedHeader.indexOf(newSession)
  // Older layouts could append Deployments after the plus. Restore it to More.
  const header = savedHeader.filter((id, index) =>
    id !== 'panel-deployments' || plusIndex === -1 || index < plusIndex
  )
  const more = (saved?.more ?? []).filter(id => id !== 'more')
  const placed = new Set([...header, ...more])
  return {
    header: orderHeader([...header, ...defaults.header.filter(id => !placed.has(id))]),
    more: [...more, ...defaults.more.filter(id => !placed.has(id))],
  }
}

const SidebarLayoutSettings = ({ popup, actions, defaults, toolSettings, settingsError }) => {
  const [draft, setDraft] = useState(null)
  const [filters, setFilters] = useState({ header: '', more: '' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const layout = resolveLayout(defaults, draft ?? toolSettings.sidebarLayout)

  const move = (id, from, to) => {
    const destination = [...layout[to], id]
    setDraft({
      [from]: layout[from].filter(item => item !== id),
      [to]: to === 'header' ? orderHeader(destination) : destination,
    })
  }

  const reorder = (location, ids, index, position) => {
    const ordered = [...ids]
    const [id] = ordered.splice(index, 1)
    ordered.splice(position, 0, id)
    let next = 0
    setDraft({
      ...layout,
      [location]: layout[location].map(item => actions.has(item) ? ordered[next++] : item),
    })
  }

  const save = async () => {
    if (!draft || saving) return
    setSaving(true)
    setError('')
    try {
      await toolSettings.saveSidebarLayout(draft)
      popup.close()
    } catch (err) {
      setError(err.message || 'Could not save the sidebar layout.')
      setSaving(false)
    }
  }

  return (
    <div className="ui-settings">
      <div className="ui-settings__header">
        <h2>Sidebar layout</h2>
        <p className="hint">More stays in the header. New session always appears last when shown in the header.</p>
      </div>
      <div className="ui-settings__body">
        {toolSettings.sidebarLayout ? (
          <div className="ui-settings__general">
            {Object.entries(locations).map(([location, title]) => {
              const destination = location === 'header' ? 'more' : 'header'
              const ids = layout[location].filter(id => actions.has(id))
              const query = filters[location]
              const needle = query.trim().toLowerCase()
              const visible = ids.filter(id => actions.get(id).label.toLowerCase().includes(needle))
              const pinnedLast = location === 'header' && ids.at(-1) === newSession
              const positions = pinnedLast ? ids.slice(0, -1) : ids
              return (
                <DevScope key={location} id="czit0r3" state={{ location, filtering: Boolean(needle) }}>
                  <section className="ui-settings__card sidebar-layout">
                    <h3 className="sidebar-layout__heading">{title}</h3>
                    <DevScope id="du3g724" state={{ location }}>
                      <div className="sidebar-layout__filter">
                        <FormSearch aria-label={`Filter ${title} actions`} placeholder={`Filter ${title} actions…`}
                          field={{ value: query, onChange: event => setFilters({ ...filters, [location]: event.target.value }) }} />
                      </div>
                    </DevScope>
                    {!visible.length && <p className="hint" role="status">{ids.length ? 'No matches.' : 'No actions here.'}</p>}
                    {visible.map(id => {
                      const { label } = actions.get(id)
                      const index = ids.indexOf(id)
                      return (
                        <DevScope key={id} id="bw9uorq" state={{ id, location }}>
                          <div className="sidebar-layout__row">
                            <DevScope id="94k2dn0" state={{ id, location }}>
                              <select
                                className="text-input sidebar-layout__position"
                                aria-label={`${label} position in ${title}`}
                                value={index}
                                disabled={saving || (pinnedLast && id === newSession)}
                                onChange={event => reorder(location, ids, index, Number(event.target.value))}
                              >
                                {(id === newSession ? ids : positions).map((_, position) => <option key={position} value={position}>{position + 1}</option>)}
                              </select>
                            </DevScope>
                            <span className="sidebar-layout__label">{label}</span>
                            {id !== 'more' && (
                              <Button devId="jk54cbu" type="button" variant="secondary" size="sm" disabled={saving}
                                aria-label={`Move ${label} to ${locations[destination]}`}
                                onClick={() => move(id, location, destination)}>
                                To {locations[destination]}
                              </Button>
                            )}
                          </div>
                        </DevScope>
                      )
                    })}
                  </section>
                </DevScope>
              )
            })}
          </div>
        ) : (
          <DevScope id="yi2p2qx" state={{ error: Boolean(settingsError) }}>
            <p className="hint" role="status">{settingsError || 'Loading layout…'}</p>
          </DevScope>
        )}
      </div>
      {error && <DevScope id="1tetd5m"><p className="hint hint--error" role="alert">{error}</p></DevScope>}
      <div className="sidebar-layout__footer">
        <Button devId="e5xay87" type="button" variant="ghost" disabled={saving || !toolSettings.sidebarLayout}
          onClick={() => setDraft({ header: [], more: [] })}>Restore defaults</Button>
        <Button devId="y0k7cb4" type="button" disabled={!draft || saving} onClick={save}>{saving ? 'Saving…' : 'Save layout'}</Button>
      </div>
    </div>
  )
}

export default SidebarLayoutSettings
