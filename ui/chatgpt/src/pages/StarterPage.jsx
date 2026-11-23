import { DevScope } from 'component-library'
import ServiceStatus from '../components/ServiceStatus.jsx'

const StarterPage = () => {
  return (
    <DevScope id="6xgn2zs">
      <main className="chatgpt column">
        <header className="chatgpt__header column">
          <p className="chatgpt__eyebrow">Starter workspace</p>
          <h1 className="chatgpt__title">ChatGPT</h1>
          <p className="chatgpt__description">Service and database readiness.</p>
        </header>
        <ServiceStatus />
      </main>
    </DevScope>
  )
}

export default StarterPage
