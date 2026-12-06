import { useLayoutEffect, useRef } from 'react'

// Move the portal host without remounting the tool when its placement changes.
const PanelSlot = ({ host, fullPage = false }) => {
  const slot = useRef(null)

  useLayoutEffect(() => {
    slot.current.appendChild(host)
    return () => host.remove()
  }, [host])

  return <div ref={slot} className={`app__tool-slot${fullPage ? ' app__tool-slot--page' : ''}`} />
}

export default PanelSlot
