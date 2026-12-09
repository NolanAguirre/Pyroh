import ServiceStatus from '../components/ServiceStatus.jsx'
import { EmptyState, Panel } from '../common/Primitives.jsx'

const StarterPage = () => {
  return (
    <main className="app-shell column">
      <nav className="app-nav row" aria-label="Card game apps">
        <span className="app-nav__brand">Card game</span>
        <a className="app-nav__link" href="/card-game-player/">Open Player</a>
      </nav>
      <header className="app-header column">
        <p className="app-header__eyebrow">Creator workspace</p>
        <h1 className="app-header__title">Card game Creator</h1>
        <p className="app-header__description">A starting space for card game authoring.</p>
      </header>
      <div className="workspace">
        <Panel title="Authoring">
          <EmptyState title="Your authoring space starts here">Card game authoring will be available here as the creator takes shape.</EmptyState>
        </Panel>
        <ServiceStatus service="card-game-creator" />
      </div>
    </main>
  )
}

export default StarterPage
