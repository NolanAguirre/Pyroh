import { useEffect, useRef, useState } from 'react'
import { Button, DevScope, TextArea } from 'component-library'
import StoryTranscript from '../common/StoryTranscript.jsx'
import './StoryPanel.css'

const emptyStory = {
  skeleton: [],
  standing_directions: '',
  scenes: [],
  completed_beat_ids: [],
  active_id: null,
}

const storyPath = id => `/conversations/${encodeURIComponent(id)}/story`
const standingDraftKey = key => `chatgpt-story-standing-draft:${key}`

const readStandingDraft = key => {
  try {
    const saved = JSON.parse(localStorage.getItem(standingDraftKey(key)))
    if (typeof saved?.standing_directions === 'string') {
      return { direction: '', edits: { standing_directions: saved.standing_directions }, base: saved.base }
    }
  } catch {
    // Storage may be unavailable or contain an invalid draft.
  }
  return { direction: '' }
}

const writeStandingDraft = (key, standing, base) => {
  try {
    if (standing === undefined) localStorage.removeItem(standingDraftKey(key))
    else localStorage.setItem(standingDraftKey(key), JSON.stringify({ standing_directions: standing, base }))
  } catch {
    // Keep the in-memory draft when storage is unavailable.
  }
}

const sameSettings = (left, right) => left.standing_directions === right.standing_directions
  && left.skeleton.length === right.skeleton.length
  && left.skeleton.every(({ id, text }, index) => id === right.skeleton[index].id && text === right.skeleton[index].text)

const StoryPanel = ({ devId, visible, api, accountId, conversationId, scope, drafts, model, effort, modelReady, disabled, runAction }) => {
  const key = `${scope}:${conversationId || 'new'}`
  const [draft, setDraft] = useState(() => drafts.get(key) || readStandingDraft(key))
  const [story, setStory] = useState(conversationId ? null : emptyStory)
  const [pending, setPending] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [readError, setReadError] = useState('')
  const reading = useRef(null)
  const active = story?.active_id
  const pollInBackground = !visible && Boolean(active)

  useEffect(() => {
    if (!conversationId || pending || (!visible && !pollInBackground)) return
    const controller = new AbortController()
    reading.current = controller
    const { signal } = controller
    let retry = Boolean(active)
    let timer
    const load = async () => {
      try {
        const result = await api.get(storyPath(conversationId), { signal })
        if (signal.aborted) return
        setStory(result)
        setReadError('')
        retry = Boolean(result.active_id)
      } catch (failure) {
        if (!signal.aborted) setReadError(failure.message)
      } finally {
        if (retry && !signal.aborted) timer = setTimeout(load, 1500)
      }
    }
    load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [api, conversationId, visible, pending, refresh, pollInBackground])

  if (!visible) return null
  if (!story) {
    return (
      <DevScope id={devId} state={{ conversationId, loading: !readError }}>
        <DevScope id="lt7c5le" state={{ failed: Boolean(readError) }}>
          <div className="story-panel__loading row" role="status">
            {readError || 'Loading story…'}
            {readError && (
              <DevScope id="l6hkf8c">
                <Button type="button" variant="secondary" onClick={() => setRefresh(value => value + 1)}>Retry</Button>
              </DevScope>
            )}
          </div>
        </DevScope>
      </DevScope>
    )
  }

  const remember = (next, target = key) => {
    const directions = next.edits?.standing_directions
    writeStandingDraft(target, directions === story.standing_directions ? undefined : directions, next.base)
    if (target !== key) {
      drafts.delete(key)
      writeStandingDraft(key)
    }
    if (next.edits || next.direction || next.error) drafts.set(target, next)
    else drafts.delete(target)
    setDraft(next)
  }
  const started = story.scenes.length > 0
  const { skeleton, standing_directions: standing } = started ? story : { ...story, ...draft.edits }
  const settings = { skeleton, standing_directions: standing }
  const dirty = !sameSettings(settings, story)
  const conflict = dirty && draft.base !== story.revision
  const total = skeleton.reduce((sum, beat) => sum + beat.text.length, 0)
  const completed = new Set(story.completed_beat_ids)
  const invalid = total > 32000 || skeleton.length > 200 || skeleton.some(beat => !beat.text.trim() || beat.text.length > 2000) || standing.length > 16000
  const locked = disabled || Boolean(active || pending)
  const canContinue = !locked && !conflict && !invalid && modelReady && draft.direction.length <= 16000
  const continueStory = event => {
    event.preventDefault()
    if (canContinue) submit('continue')
  }

  const edit = patch => {
    const next = { ...settings, ...patch }
    remember({
      direction: draft.direction,
      edits: sameSettings(next, story) ? null : next,
      base: dirty ? draft.base : story.revision,
    })
  }

  const move = (index, offset) => {
    const beats = [...skeleton]
    const [beat] = beats.splice(index, 1)
    beats.splice(index + offset, 0, beat)
    edit({ skeleton: beats })
  }

  const submit = async action => {
    reading.current?.abort()
    setPending(action)
    let next = { ...draft, error: '' }
    let target = key
    const onFailure = failure => {
      next.error = failure.status === 409 || failure.status === 412
        ? 'The story changed. Review the latest version before trying again.'
        : failure.message
    }
    try {
      await runAction(async (id, signal) => {
        target = `${scope}:${id}`
        try {
          const path = storyPath(id)
          const post = (suffix, body) => api.post(path + suffix, { account_id: accountId, ...body }, { signal })
          let current = story
          if (!conversationId) {
            current = await api.get(path, { signal })
            next.base = current.revision
          }
          if (action === 'cancel') {
            current = await post('/cancel', { active_id: active })
          } else if (!current.active_id) {
            current = await post('/continue', {
              revision: current.revision,
              ...(dirty ? settings : {}),
              model,
              reasoning_effort: effort,
              direction: draft.direction,
            })
            next.edits = null
            next.direction = ''
          }
          setStory(current)
        } catch (failure) {
          onFailure(failure)
        } finally {
          remember(next, target)
        }
      })
    } catch (failure) {
      onFailure(failure)
      remember(next)
    } finally {
      setPending('')
      setRefresh(value => value + 1)
    }
  }

  return (
    <DevScope id={devId} state={{ conversationId: conversationId || null, started, dirty, locked }}>
      <section className="story-panel" aria-label="Story">
        <aside className="story-panel__sidebar column" aria-label="Story configuration">
          {(draft.error || readError || story.error) && (
            <DevScope id="o0404ab" state={{ readFailed: Boolean(readError) }}>
              <div className="chatgpt__alert chatgpt__alert--error row" role="alert">
                {readError || draft.error || story.error}
                {readError && (
                  <DevScope id="c0p93k3">
                    <Button type="button" size="sm" variant="secondary" onClick={() => setRefresh(value => value + 1)}>Retry</Button>
                  </DevScope>
                )}
              </div>
            </DevScope>
          )}
          {conflict && (
            <DevScope id="ysjos4z" state={{ locked }}>
              <div className="chatgpt__alert row" role="alert">
                Story settings changed. Discard your edits or keep them for the first scene.
                <DevScope id="j9ksb5k">
                  <Button type="button" size="sm" variant="secondary" disabled={locked} onClick={() => remember({ ...draft, base: story.revision, error: '' })}>Keep edits</Button>
                </DevScope>
              </div>
            </DevScope>
          )}
          <DevScope id="xop9xdr" state={{ dirty, invalid, beatCount: skeleton.length }}>
            <details className="story-panel__settings" open>
              <summary>Story settings</summary>
              <div className="story-panel__fields column">
                <div className="story-panel__bar row">
                  <span className="chatgpt__hint">{started ? 'Standing directions and the skeleton are locked. Use the composer to guide the next scene.' : 'Standing directions and the skeleton lock after the first scene.'}</span>
                  {dirty && (
                    <DevScope id="zv2a868">
                      <Button type="button" size="sm" variant="ghost" disabled={Boolean(pending)} onClick={() => remember({ direction: draft.direction })}>Discard edits</Button>
                    </DevScope>
                  )}
                </div>
                <DevScope id="uir1yst" state={{ locked: locked || started }}>
                  <label className="column">
                    Standing directions
                    <textarea
                      rows={3}
                      maxLength={16000}
                      readOnly={started}
                      disabled={locked && !started}
                      value={standing}
                      placeholder={started ? 'No standing directions' : 'Voice, point of view, and guidance for every scene'}
                      onChange={event => edit({ standing_directions: event.target.value })}
                    />
                  </label>
                </DevScope>
                <div className="story-panel__bar row">
                  <strong>Story skeleton</strong>
                  <span className="chatgpt__hint">{skeleton.filter(beat => completed.has(beat.id)).length} of {skeleton.length} beats complete</span>
                </div>
                {skeleton.map((beat, index) => (
                  <DevScope id="0pqa7v9" key={beat.id} state={{ beatId: beat.id, index, complete: completed.has(beat.id) }}>
                    <div className="story-panel__beat column">
                      <div className="story-panel__bar row">
                        <label htmlFor={beat.id}>Beat {index + 1}{completed.has(beat.id) && ' · Complete'}</label>
                        {!started && (
                          <>
                            <DevScope id="j26jlrr" state={{ beatId: beat.id }}>
                              <Button type="button" variant="ghost" size="sm" disabled={locked || !index} onClick={() => move(index, -1)}>Up</Button>
                            </DevScope>
                            <DevScope id="xx5stqi" state={{ beatId: beat.id }}>
                              <Button type="button" variant="ghost" size="sm" disabled={locked || index === skeleton.length - 1} onClick={() => move(index, 1)}>Down</Button>
                            </DevScope>
                            <DevScope id="waxk1c4" state={{ beatId: beat.id }}>
                              <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={() => edit({ skeleton: skeleton.filter(item => item.id !== beat.id) })}>Remove</Button>
                            </DevScope>
                          </>
                        )}
                      </div>
                      <DevScope id="b4ey9c3" state={{ beatId: beat.id, locked: locked || started }}>
                        <textarea id={beat.id} rows={2} maxLength={2000} readOnly={started} disabled={locked && !started} value={beat.text} onChange={event => edit({ skeleton: skeleton.map(item => item.id === beat.id ? { ...item, text: event.target.value } : item) })} />
                      </DevScope>
                    </div>
                  </DevScope>
                ))}
                {invalid && (
                  <DevScope id="xb1gmnc">
                    <p role="alert">Fill in each beat and keep the skeleton within 32,000 characters.</p>
                  </DevScope>
                )}
                {!started && (
                  <div className="story-panel__bar row">
                    <DevScope id="5l26oaw">
                      <Button type="button" variant="secondary" size="sm" disabled={locked || skeleton.length >= 200 || total >= 32000} onClick={() => edit({ skeleton: [...skeleton, { id: crypto.randomUUID(), text: '' }] })}>Add beat</Button>
                    </DevScope>
                    <span className="chatgpt__hint">{skeleton.length} / 200 beats · {total} / 32000 characters</span>
                  </div>
                )}
              </div>
            </details>
          </DevScope>
        </aside>
        <StoryTranscript scenes={story.scenes} writing={Boolean(active)} />
        <DevScope id="aadrc2j" state={{ activeId: active || null, pending }}>
          <div className="story-panel__composer chatgpt__composer-shell">
            <form className="composer column card-section" onSubmit={continueStory}>
              <DevScope id="rtl5fsd" state={{ pending }}>
                <div className="row composer__top">
                  <label htmlFor="story-direction" className="composer__label">Direction for the next scene</label>
                  <span className="composer__shortcut">Ctrl/⌘ + Enter to continue</span>
                </div>
              </DevScope>
              <TextArea
                id="story-direction"
                className="composer__input"
                rows={3}
                maxLength={16000}
                disabled={Boolean(pending)}
                value={draft.direction}
                placeholder="Optional guidance for this scene only…"
                onChange={event => remember({ ...draft, direction: event.target.value })}
                onSubmit={continueStory}
              />
              <DevScope id="t4kagng" state={{ writing: Boolean(active), pending }}>
                <div className="composer__footer row">
                  {active ? (
                    <>
                      <span role="status">Writing scene…</span>
                      <DevScope id="vcamayd" state={{ activeId: active }}>
                        <Button type="button" variant="danger" disabled={Boolean(pending)} onClick={() => submit('cancel')}>Cancel continuation</Button>
                      </DevScope>
                    </>
                  ) : (
                    <>
                      <span className="composer__details">{!modelReady ? 'Choose an available model to continue.' : 'Leave blank to continue without a new direction.'}</span>
                      <DevScope id="bb6jcxf" state={{ started, canContinue, modelReady }}>
                        <Button type="submit" variant="primary" disabled={!canContinue}>{started ? 'Continue story' : 'Start story'}</Button>
                      </DevScope>
                    </>
                  )}
                </div>
              </DevScope>
            </form>
          </div>
        </DevScope>
      </section>
    </DevScope>
  )
}

export default StoryPanel
