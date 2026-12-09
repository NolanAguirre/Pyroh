export const Badge = ({ tone = 'neutral', children }) => {
  return <span className={`badge badge--${tone}`}>{children}</span>
}

export const Panel = ({ title, children }) => {
  return (
    <section className="card-section column" aria-label={title}>
      <h2 className="card-section__title">{title}</h2>
      {children}
    </section>
  )
}

export const EmptyState = ({ title, children }) => {
  return (
    <div className="empty-state column">
      <div className="empty-state__cards" aria-hidden="true" />
      <h3 className="empty-state__title">{title}</h3>
      <p className="empty-state__description">{children}</p>
    </div>
  )
}
