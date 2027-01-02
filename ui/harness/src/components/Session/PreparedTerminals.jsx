import { Icon } from './icons'

const statusLabels = {
  loading: 'Loading…',
  uncertain: 'Submission unconfirmed',
  error: 'Could not load',
}

const PreparedTerminals = ({ terminals, hrefFor, onJump }) => {
  if (!terminals.length) return null
  const named = terminals.map((item, index) => ({
    ...item,
    label: item.label === 'Terminal' ? `Terminal ${index + 1}` : item.label,
  }))
  const pending = named.filter(item => item.state === 'pending')
  const other = named.filter(item => statusLabels[item.state])
  const inactive = named.filter(item => item.state === 'submitted' || item.state === 'unavailable')
  return (
    <nav className="session-view__pinned prepared-terminals" aria-label="Prepared terminals">
      <div className="prepared-terminals__bar row">
        <strong className="prepared-terminals__title">Prepared terminals ({pending.length} pending)</strong>
        {[...pending, ...other].map(({ id, label, state }) => (
          <a
            key={id}
            className="prepared-terminals__link"
            href={hrefFor(id)}
            title={`Jump to ${label}`}
            onClick={event => onJump(event, id)}
          >
            {label}{statusLabels[state] && ` · ${statusLabels[state]}`}
          </a>
        ))}
        {inactive.map(({ id, label, state }) => (
          <span key={id} className="prepared-terminals__inactive" title={label}>
            <span className="prepared-terminals__label">{label}</span>
            {state === 'submitted' ? (
              <span className="prepared-terminals__check" role="img" aria-label="Already run" title="Already run">
                <Icon d="M2.5 8.5 6 12l7.5-8" />
              </span>
            ) : ' · Unavailable'}
          </span>
        ))}
      </div>
    </nav>
  )
}

export default PreparedTerminals
