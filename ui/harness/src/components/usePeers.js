import { useCallback, useEffect, useState } from 'react'

const usePeers = client => {
  const [snapshot, setSnapshot] = useState(null)
  const [contacts, setContacts] = useState(null)
  const config = client && snapshot?.client === client ? snapshot.config : null

  useEffect(() => {
    setSnapshot(null)
    setContacts(null)
    if (!client) return
    let active = true
    client.getPeers().then(result => {
      if (active && result?.peerId) setSnapshot({ client, config: result })
    }).catch(() => {})
    return () => { active = false }
  }, [client])

  useEffect(() => {
    if (!config) return
    let active = true
    let timer
    const refresh = async () => {
      try {
        const result = await client.getPeerStatus()
        if (!active) return
        if (!result) return setSnapshot(null)
        setContacts(result.peers)
      } catch {
        if (active) setContacts(null)
      }
      if (active) timer = setTimeout(refresh, 10000)
    }
    refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [client, config])

  const setConfig = next => setSnapshot({ client, config: next })
  const disable = useCallback(() => setSnapshot(null), [])
  return { config, contacts, setConfig, disable }
}

export default usePeers
