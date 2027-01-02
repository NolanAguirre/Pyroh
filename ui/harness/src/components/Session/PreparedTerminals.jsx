import { Icon } from './icons'

const PreparedTerminals = ({ terminals, hrefFor, onJump }) => {
  if (!terminals.length) return null
  const pending = terminals.filter(item => !item.ran)
  const ran = terminals.filter(item => item.ran)
  return (
    <nav className="session-view__pinned prepared-terminals" aria-label="Prepared terminals">
      <div className="prepared-terminals__bar row">
        <strong className="prepared-terminals__title">Prepared terminals ({pending.length} pending)</strong>
        {pending.map(({ id, label }) => (
          <a
            key={id}
            className="prepared-terminals__link"
            href={hrefFor(id)}
            title={`Jump to ${label}`}
            onClick={event => onJump(event, id)}
          >
            {label}
          </a>
        ))}
        {ran.map(({ id, label }) => (
          <span key={id} className="prepared-terminals__ran" title={`Already run · ${label}`}>
            <span className="prepared-terminals__label">{label}</span>
            <span className="prepared-terminals__check" role="img" aria-label="Already run">
              <Icon d="M2.5 8.5 6 12l7.5-8" />
            </span>
          </span>
        ))}
      </div>
    </nav>
  )
}

export default PreparedTerminals
