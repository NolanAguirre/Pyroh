import { useState } from 'react'
import { Button, FormInput, FormTextarea } from 'component-library'

const WatchForm = ({ watch, save, busy, cancel, error }) => {
  const [config, setConfig] = useState(() => ({
    name: watch?.name ?? '',
    path: watch?.path ?? '',
    program: watch?.program ?? '',
    args: watch?.args ?? [],
    cwd: watch?.cwdDefault ? '' : watch?.cwd ?? '',
    debounceMs: watch?.debounceMs ?? 500,
    enabled: watch?.enabled ?? true,
  }))
  const parent = config.path.startsWith('/') ? config.path.slice(0, config.path.lastIndexOf('/')) || '/' : 'Parent directory of watched file'
  const change = patch => setConfig(current => ({ ...current, ...patch }))
  const field = name => ({
    value: config[name],
    onChange: event => change({ [name]: event.target.value }),
    spellCheck: false,
  })
  const submit = event => {
    event.preventDefault()
    const next = { ...config, debounceMs: Number(config.debounceMs) }
    if (!watch && !next.cwd) delete next.cwd
    if (!watch && !next.name) delete next.name
    save(next)
  }

  return (
    <form className="file-watcher__form column" onSubmit={submit}>
      <label className="field">
        <span className="field__label">Name (optional)</span>
        <FormInput {...field('name')} placeholder="Use the filename" autoFocus />
      </label>
      <label className="field">
        <span className="field__label">File path</span>
        <FormInput {...field('path')} required pattern="/.+" title="Enter an absolute file path" placeholder="/var/log/app.log" />
      </label>
      <label className="field">
        <span className="field__label">Program</span>
        <FormInput {...field('program')} required pattern="/.+|[^\/\s]+" title="Enter an executable name or absolute path" placeholder="python3 or /usr/local/bin/process" />
      </label>
      <div className="file-watcher__arguments column">
        <div className="file-watcher__heading row">
          <span className="field__label">Arguments</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => change({ args: [...config.args, ''] })}>Add argument</Button>
        </div>
        <p className="hint">One value per box, passed directly without a shell. Spaces and empty arguments are preserved. Use <code>{'{file}'}</code> or read <code>FILE_WATCHER_PATH</code> from the environment.</p>
        {config.args.map((arg, index) => (
          <div className="file-watcher__argument row" key={index}>
            <FormTextarea rows={1} aria-label={`Argument ${index + 1}`} spellCheck={false} value={arg}
              onChange={event => change({ args: config.args.map((value, i) => i === index ? event.target.value : value) })} />
            <Button type="button" size="sm" variant="ghost" aria-label={`Remove argument ${index + 1}`}
              onClick={() => change({ args: config.args.filter((_, i) => i !== index) })}>Remove</Button>
          </div>
        ))}
      </div>
      <label className="field">
        <span className="field__label">Working directory (optional)</span>
        <FormInput {...field('cwd')} pattern="/.*" title="Enter an absolute directory" placeholder={parent} />
      </label>
      <div className="file-watcher__options row">
        <label className="field">
          <span className="field__label">Debounce (ms)</span>
          <FormInput {...field('debounceMs')} type="number" min="0" max="3600000" step="1" required />
        </label>
        <label className="row">
          <input type="checkbox" checked={config.enabled} onChange={event => change({ enabled: event.target.checked })} />
          Enabled
        </label>
      </div>
      {error && <p className="file-watcher__error" role="alert">{error}</p>}
      <div className="file-watcher__actions row">
        <Button type="button" variant="secondary" disabled={busy} onClick={cancel}>Cancel</Button>
        <Button type="submit" loading={busy}>{watch ? 'Save changes' : 'Create watch'}</Button>
      </div>
    </form>
  )
}

export default WatchForm
