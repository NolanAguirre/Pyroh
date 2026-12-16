import { useEffect, useState } from 'react'
import { Button } from 'component-library'
import api from '../api'

const LanSearch = ({ machines, discovered, onAdd, busy }) => {
  const [round, setRound] = useState(0)
  const [matches, setMatches] = useState([])
  const [searching, setSearching] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    setMatches([])
    setError('')
    setSearching(true)
    const source = new EventSource(api.lanSearchUrl())
    const finish = message => {
      source.close()
      setSearching(false)
      setError(message)
    }
    source.onmessage = event => {
      const { match, done, available, error } = JSON.parse(event.data)
      if (match) setMatches(previous => [...previous, match])
      if (error) finish(error)
      if (done) finish(available ? '' : 'No private IPv4 network found.')
    }
    source.onerror = () => finish('LAN search interrupted. Try again or enter an address below.')
    return () => source.close()
  }, [round])

  return (
    <section className="ui-settings__remote">
      <strong>Find on LAN</strong>
      {searching && <p className="hint" role="status">Looking for Pyroh on port 6060…</p>}
      {error && <p className="hint hint--error" role="alert">{error}</p>}
      {!searching && !error && !matches.length && <p className="hint" role="status">No other Pyroh machines found.</p>}
      {matches.map(peer => {
        const { host, name, verified } = peer
        const listed = machines.some(machine => machine.host.trim() === host)
        const automatic = discovered.some(machine => machine.host === host)
        return (
          <div className="ui-settings__lan-match" key={host}>
            <div className="column">
              <strong>{name}</strong>
              <span className="hint">{host} · {verified ? 'Shared key verified' : 'Unverified'}</span>
            </div>
            {listed || automatic
              ? <span className="hint">{listed ? 'In manual remotes' : 'Connected automatically'}</span>
              : <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => onAdd(peer)}>Add</Button>}
          </div>
        )
      })}
      {!searching && <Button type="button" variant="secondary" size="sm" onClick={() => setRound(value => value + 1)}>Scan again</Button>}
    </section>
  )
}

export default LanSearch
