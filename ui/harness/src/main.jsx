import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary'
import { refreshPushSubscription } from './common/pushNotifications'

refreshPushSubscription().catch(() => {})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary
      title="Harness hit an error"
      actions={() => <button type="button" onClick={() => window.location.reload()}>Reload</button>}
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
