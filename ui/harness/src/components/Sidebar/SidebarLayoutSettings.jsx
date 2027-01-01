import { useState } from 'react'
import { Button } from 'component-library'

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
              const pinnedLast = location === 'header' && ids.at(-1) === newSession
              const positions = pinnedLast ? ids.slice(0, -1) : ids
              return (
                <section className="ui-settings__card sidebar-layout" key={location}>
                  <h3 className="sidebar-layout__heading">{title}</h3>
                  {!ids.length && <p className="hint">No actions here.</p>}
                  {ids.map((id, index) => {
                    const { label } = actions.get(id)
                    return (
                      <div className="sidebar-layout__row" key={id}>
                        <select
                          className="text-input sidebar-layout__position"
                          aria-label={`${label} position in ${title}`}
                          value={index}
                          disabled={saving || (pinnedLast && id === newSession)}
                          onChange={event => reorder(location, ids, index, Number(event.target.value))}
                        >
                          {(id === newSession ? ids : positions).map((_, position) => <option key={position} value={position}>{position + 1}</option>)}
                        </select>
                        <span className="sidebar-layout__label">{label}</span>
                        {id !== 'more' && (
                          <Button type="button" variant="secondary" size="sm" disabled={saving}
                            aria-label={`Move ${label} to ${locations[destination]}`}
                            onClick={() => move(id, location, destination)}>
                            To {locations[destination]}
                          </Button>
                        )}
                      </div>
                    )
                  })}
                </section>
              )
            })}
          </div>
        ) : <p className="hint" role="status">{settingsError || 'Loading layout…'}</p>}
      </div>
      {error && <p className="hint hint--error" role="alert">{error}</p>}
      <div className="sidebar-layout__footer">
        <Button type="button" variant="ghost" disabled={saving || !toolSettings.sidebarLayout}
          onClick={() => setDraft({ header: [], more: [] })}>Restore defaults</Button>
        <Button type="button" disabled={!draft || saving} onClick={save}>{saving ? 'Saving…' : 'Save layout'}</Button>
      </div>
    </div>
  )
}

export default SidebarLayoutSettings
