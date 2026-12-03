import { Component } from 'react'

// Without a boundary, one render or effect error unmounts the whole app and
// leaves only the page background.
class ErrorBoundary extends Component {
  state = { error: null, componentStack: '' }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    this.setState({ componentStack: info?.componentStack || '' })
    console.error(error, info?.componentStack)
  }

  reset = () => this.setState({ error: null, componentStack: '' })

  render() {
    const { error, componentStack } = this.state
    if (!error) return this.props.children
    const { title = 'Something went wrong', actions } = this.props
    return (
      <section className="session-view session-view--empty">
        <div className="session-view__empty-wrap">
          <p className="hint hint--error" role="alert">
            <strong>{title}:</strong> {error?.message || String(error)}
          </p>
          {actions ? <div className="error-boundary__actions">{actions(this.reset)}</div> : null}
          <details className="error-boundary__details">
            <summary className="hint">Error details</summary>
            <pre className="error-boundary__stack">{`${error?.stack || ''}\n${componentStack}`}</pre>
          </details>
        </div>
      </section>
    )
  }
}

export default ErrorBoundary
