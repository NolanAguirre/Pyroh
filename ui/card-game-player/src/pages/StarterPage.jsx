import ServiceStatus from '../components/ServiceStatus.jsx'
import { EmptyState, Panel } from '../common/Primitives.jsx'

const StarterPage = () => {
  return (
    <main className="app-shell column">
      <nav className="app-nav row" aria-label="Card game apps">
        <span className="app-nav__brand">Card game</span>
        <a className="app-nav__link" href="/card-game-creator/">Open Creator</a>
      </nav>
      <header className="app-header column">
        <p className="app-header__eyebrow">Player workspace</p>
        <h1 className="app-header__title">Card game Player</h1>
        <p className="app-header__description">A starting space for playing card games.</p>
      </header>
      <div className="workspace">
        <Panel title="Play">
          <EmptyState title="Your play space starts here">Card game play will be available here as the player takes shape.</EmptyState>
        </Panel>
        <ServiceStatus service="card-game-player" />
      </div>
    </main>
  )
}

export default StarterPage
