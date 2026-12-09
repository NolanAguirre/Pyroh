import './ContextSpend.css'

const known = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const format = value => known(value) ? value.toLocaleString() : 'Unknown'

const ContextSpend = ({ metrics }) => {
  const context = metrics?.context
  const percent = known(context?.percent) ? context.percent : null
  const fillWidth = percent !== null ? `${Math.min(100, Math.max(0, percent))}%` : '0%'
  const tone = percent === null ? 'neutral' : percent >= 85 ? 'danger' : percent >= 65 ? 'warning' : 'accent'
  return (
    <span className={`context-spend column context-spend--${tone}`}>
      <span className="context-spend__bar" aria-hidden="true">
        <span className="context-spend__bar-fill" style={{ width: fillWidth }} />
      </span>
      <span className="context-spend__grid">
        <span className="context-spend__context">
          Context: {format(context?.used)} / {format(context?.limit)} tokens
          {percent !== null && <span className="context-spend__percent"> ({percent.toLocaleString(undefined, { maximumFractionDigits: 1 })}%)</span>}
        </span>
        {known(context?.remaining) && <span className="context-spend__remaining">{format(context.remaining)} tokens remaining</span>}
        <span className="context-spend__total">Spent on this branch: {format(metrics?.usage?.total)} tokens</span>
      </span>
      {context?.status === 'estimate' && <span className="context-spend__note">{context.basedOnPreviousRequest ? 'Context from an earlier provider request' : 'Context estimated from the last provider request'}</span>}
      {context?.status === 'unknown' && <span className="context-spend__note">No reliable per-request context measurement is available.</span>}
    </span>
  )
}

export default ContextSpend
