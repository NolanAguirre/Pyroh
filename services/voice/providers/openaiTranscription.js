const { Blob } = require('node:buffer')

const transcribe = async ({ audio, format, model, apiKey, signal }) => {
  const form = new FormData()
  form.append('file', new Blob([audio], { type: format.type }), `recording.${format.extension}`)
  form.append('model', model)
  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal,
    redirect: 'error',
  })
  const payload = await response.json().catch(() => null)
  const error = payload?.error
  return {
    ok: response.ok,
    status: response.status,
    transcript: response.ok && typeof payload?.text === 'string' ? payload : null,
    quotaExceeded: error?.code === 'insufficient_quota' || error?.type === 'insufficient_quota',
    modelNotFound: error?.code === 'model_not_found',
  }
}

module.exports = { transcribe }
