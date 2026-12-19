import { useLayoutEffect } from 'react'

export const COMPACT_QUERY = '(max-width: 48rem), (pointer: coarse) and (max-width: 75rem)'

// The software keyboard can resize and pan the visual viewport independently
// of the layout viewport. Keep the shell and portaled popups in the same space.
const useAppViewport = () => {
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return

    const root = document.documentElement
    let frame
    const clear = () => {
      window.cancelAnimationFrame(frame)
      root.style.removeProperty('--app-height')
      root.style.removeProperty('--app-top')
      root.removeAttribute('data-keyboard-open')
    }
    const update = () => {
      // Preserve the page layout during pinch zoom.
      if (viewport.scale !== 1 || !viewport.height) return
      const inset = window.innerHeight - viewport.height
      if (inset < 1 && !viewport.offsetTop) return clear()

      root.style.setProperty('--app-height', `${viewport.height}px`)
      root.style.setProperty('--app-top', `${viewport.offsetTop}px`)
      root.toggleAttribute('data-keyboard-open', inset > 96)
    }

    const resize = () => {
      update()
      window.cancelAnimationFrame(frame)
      if (!root.hasAttribute('data-keyboard-open') || viewport.scale !== 1) return

      // Let nested scroll containers settle before revealing the field.
      frame = window.requestAnimationFrame(() => {
        const field = document.activeElement
        if (field?.matches('input:not([type="hidden"]), textarea:not(.xterm-helper-textarea)')) {
          field.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
      })
    }

    update()
    viewport.addEventListener('resize', resize)
    viewport.addEventListener('scroll', update)
    window.addEventListener('resize', resize)
    return () => {
      viewport.removeEventListener('resize', resize)
      viewport.removeEventListener('scroll', update)
      window.removeEventListener('resize', resize)
      clear()
    }
  }, [])
}

export default useAppViewport
