import { useEffect, useId, useRef, useState } from 'react'
import { DevScope } from 'component-library'
import './StoryTranscript.css'

const SceneDirection = ({ number, direction }) => {
  const id = useId()
  const [preview, setPreview] = useState('')
  const [pinned, setPinned] = useState(false)
  const expanded = Boolean(preview) || pinned
  const panel = useRef(null)

  useEffect(() => {
    if (pinned) panel.current?.scrollIntoView({ block: 'nearest' })
  }, [pinned])

  return (
    <div
      className="story-transcript__break"
      onPointerEnter={event => {
        if (event.pointerType !== 'mouse') return
        const rule = event.currentTarget
        const viewport = rule.closest('.transcript').getBoundingClientRect()
        const above = rule.getBoundingClientRect().top - Math.max(0, viewport.top)
        setPreview(above < window.innerHeight / 4 ? 'below' : 'above')
      }}
      onPointerLeave={() => setPreview('')}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          setPinned(false)
          setPreview('')
        }
      }}
    >
      <button
        className="story-transcript__rule"
        type="button"
        aria-label={`Direction for scene ${number}`}
        aria-controls={id}
        aria-expanded={expanded}
        onClick={() => {
          setPreview('')
          setPinned(!pinned)
        }}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      <div
        className="story-transcript__direction"
        data-preview={pinned || !preview ? undefined : preview}
        id={id}
        ref={panel}
        hidden={!expanded}
      >
        <strong>Direction for scene {number}</strong>
        <p>{direction == null ? 'The direction for this scene was not saved.' : direction.trim() ? direction : 'No additional direction for this scene.'}</p>
      </div>
    </div>
  )
}

const StoryTranscript = ({ scenes, writing }) => {
  const end = useRef(null)
  const follow = useRef(true)
  const trackScroll = event => {
    const element = event.currentTarget
    follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100
  }

  useEffect(() => {
    if (scenes.length && follow.current) end.current?.scrollIntoView({ block: 'nearest' })
  }, [scenes.length])

  return (
    <DevScope id="1dtb4m6" state={{ sceneCount: scenes.length }}>
      <div className="story-panel__transcript transcript column" role="log" aria-label="Story transcript" aria-busy={writing} onScroll={trackScroll}>
        <div className="story-transcript transcript__inner column">
          {!scenes.length && (
            <div className="transcript__empty column">
              <div className="transcript__hero column">
                <span className="transcript__eyebrow">New story</span>
                <h2>{writing ? 'Writing the first scene…' : 'Where does the story begin?'}</h2>
                {!writing && <p>Set the voice and outline in Story settings, or start with a direction below.</p>}
              </div>
            </div>
          )}
          {scenes.map((scene, index) => (
            <DevScope id="z4y05sd" key={scene.id} state={{ sceneId: scene.id }}>
              <article className="story-transcript__scene" aria-label={`Scene ${index + 1}`}>
                <div className="story-transcript__prose">{scene.prose}</div>
                <SceneDirection number={index + 1} direction={scene.direction} />
              </article>
            </DevScope>
          ))}
          <div className="story-transcript__end" ref={end} />
        </div>
      </div>
    </DevScope>
  )
}

export default StoryTranscript
