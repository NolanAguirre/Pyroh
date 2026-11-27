import './ContextSpend.css'

const known = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const format = value => known(value) ? value.toLocaleString() : 'Unknown'

const ContextSpend = ({ metrics }) => {
  const context = metrics?.context
  const percent = known(context?.percent) ? context.percent : null
  return (
    <span className="context-spend column">
      <span className="context-spend__context">
        Context: {format(context?.used)} / {format(context?.limit)} tokens
        {percent !== null && <span> ({percent.toLocaleString(undefined, { maximumFractionDigits: 1 })}%)</span>}
      </span>
      {known(context?.remaining) && <span className="context-spend__remaining">{format(context.remaining)} tokens remaining</span>}
      <span className="context-spend__total">Spent on this branch: {format(metrics?.usage?.total)} tokens</span>
      {context?.status === 'estimate' && <span className="context-spend__note">{context.basedOnPreviousRequest ? 'Context from an earlier provider request' : 'Context estimated from the last provider request'}</span>}
    </span>
  )
}

export default ContextSpend
