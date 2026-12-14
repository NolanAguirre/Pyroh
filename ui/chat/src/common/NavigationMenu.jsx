import { useEffect, useRef } from 'react'
import { DevScope } from 'component-library'

const NavigationMenu = ({ devId, open, onOpen, onClose, children }) => {
  const dialog = useRef(null)
  const trigger = useRef(null)
  const dismiss = useRef(null)

  useEffect(() => {
    if (!open) return
    const panel = dialog.current
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    panel.showModal()
    dismiss.current.focus()
    return () => {
      panel.close()
      document.body.style.overflow = overflow
      trigger.current?.focus({ preventScroll: true })
    }
  }, [open])

  return (
    <DevScope id={devId} state={{ open }}>
      <DevScope id="5bel2cm">
        <button ref={trigger} type="button" className="navigation-menu__button" aria-label="Open chats and navigation" aria-haspopup="dialog" aria-expanded={open} aria-controls="chatgpt-navigation" onClick={onOpen}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
      </DevScope>
      <dialog ref={dialog} id="chatgpt-navigation" className="navigation-menu" aria-labelledby="chatgpt-navigation-title" onCancel={event => {
        event.preventDefault()
        onClose()
      }} onClick={event => {
        if (event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose()
      }}>
        <DevScope id="voj7wq2" state={{ open }}>
          <div className="navigation-menu__layout column">
            <header className="navigation-menu__header row">
              <h2 id="chatgpt-navigation-title">Chats and navigation</h2>
              <DevScope id="wgt90j7">
                <button ref={dismiss} type="button" className="navigation-menu__button" aria-label="Close navigation" onClick={onClose}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
                </button>
              </DevScope>
            </header>
            <div className="navigation-menu__body column">{children}</div>
          </div>
        </DevScope>
      </dialog>
    </DevScope>
  )
}

export default NavigationMenu
