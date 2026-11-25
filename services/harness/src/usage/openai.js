const config = require('./config')
const { cached, digest } = require('./cache')
const { number, nonnegative, unavailable, failure, requestJson, sumMoney } = require('./common')

const source = { label: 'OpenAI organization Costs API', url: 'https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs' }
const audioSource = { label: 'OpenAI audio transcription Usage API', url: 'https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/audio_transcriptions' }

const buckets = async (endpoint, range, group) => {
  const result = []
  const seen = new Set()
  let page = null
  const signal = AbortSignal.timeout(45000)
  do {
    const url = new URL(`https://api.openai.com/v1/organization/${endpoint}`)
    for (const [key, value] of Object.entries({ start_time: range.startTime, end_time: range.endTime, bucket_width: '1d', limit: 31 })) url.searchParams.set(key, value)
    for (const name of group) url.searchParams.append('group_by', name)
    if (page) url.searchParams.set('page', page)
    const data = await requestJson(url, { signal, headers: {
      Authorization: `Bearer ${config.openaiKey}`,
      ...(config.openaiOrg ? { 'OpenAI-Organization': config.openaiOrg } : {}),
    } })
    if (!Array.isArray(data.data) || typeof data.has_more !== 'boolean'
      || data.data.some(bucket => !Array.isArray(bucket.results) || !Number.isFinite(bucket.start_time))) {
      throw failure('unavailable', 'OpenAI returned an unsupported usage response.')
    }
    result.push(...data.data)
    page = data.has_more ? data.next_page : null
    if (data.has_more && (typeof page !== 'string' || !page || seen.has(page))) throw failure('unavailable', 'OpenAI usage pagination was incomplete.')
    if (page) seen.add(page)
  } while (page)
  return result
}

const costs = async range => {
  const data = await buckets('costs', range, ['line_item'])
  const history = []
  let invalid = false
  for (const bucket of data) {
    for (const row of bucket.results) {
      if (number(row.amount?.value) === null || !/^[a-zA-Z]{3}$/.test(row.amount?.currency || '')) {
        invalid = true
        continue
      }
      history.push({ date: new Date(bucket.start_time * 1000).toISOString().slice(0, 10),
        amount: row.amount.value, currency: row.amount.currency.toUpperCase(), label: row.line_item || 'Unattributed' })
    }
  }
  if (invalid) throw failure('unavailable', 'OpenAI omitted cost amounts. A complete total is unavailable.')
  const details = [...new Set(history.map(row => row.label))].flatMap(label => sumMoney(history.filter(row => row.label === label)).map(total => ({ label, ...total })))
  return { status: history.length ? 'available' : 'unavailable', totals: sumMoney(history), history, details,
    scope: 'Entire configured OpenAI organization, including API use outside Harness',
    message: history.length
      ? 'Provider-reported accrued API costs, including speech-to-text when billed to this organization. Line items are parts of this total. Recent costs may lag. Credit balance is not provided.'
      : 'OpenAI returned no cost rows for this range. No zero balance or spend is assumed.' }
}

const audio = async range => {
  const data = await buckets('usage/audio_transcriptions', range, ['model'])
  const rows = data.flatMap(bucket => bucket.results.map(row => ({ ...row, date: new Date(bucket.start_time * 1000).toISOString().slice(0, 10) })))
  const validSeconds = rows.length && rows.every(row => nonnegative(row.seconds) !== null)
  const validRequests = rows.length && rows.every(row => nonnegative(row.num_model_requests) !== null)
  return { status: validSeconds || validRequests ? 'available' : 'unavailable', totals: [], history: [],
    metrics: [
      { label: 'Transcribed audio', value: validSeconds ? rows.reduce((sum, row) => sum + row.seconds, 0) : null, unit: 'seconds' },
      { label: 'Transcription requests', value: validRequests ? rows.reduce((sum, row) => sum + row.num_model_requests, 0) : null, unit: 'requests' },
      ...rows.map(row => ({ label: `${row.date} · ${row.model || 'All models'}`, value: nonnegative(row.seconds), unit: 'seconds' })),
    ],
    audioHistory: rows.map(row => ({ date: row.date, model: row.model, seconds: nonnegative(row.seconds), requests: nonnegative(row.num_model_requests) })),
    scope: 'Entire configured OpenAI organization, not only local dictation',
    message: 'Speech-to-text activity is provider-reported. Its charges are already included in the OpenAI API total. Transcription cost is shown only for explicitly identified transcription line items.' }
}

const getOpenai = async (range, refresh) => {
  const base = { id: 'openai', label: 'OpenAI API', source }
  const audioBase = { id: 'openai-audio', label: 'OpenAI speech-to-text API', source: audioSource, includedIn: 'openai' }
  if (!config.openaiKey) {
    const missing = unavailable('missing_credentials', 'Organization usage needs an OpenAI admin key. The transcription API key and ChatGPT login do not grant billing access.', ['OPENAI_ADMIN_KEY', 'OPENAI_ORG_ID (optional)'])
    return [{ ...base, ...missing }, { ...audioBase, ...missing }]
  }
  const scope = digest([config.openaiKey, config.openaiOrg])
  const [billing, transcription] = await Promise.all([
    cached({ id: 'openai-costs', scope, range, refresh, load: () => costs(range) }),
    cached({ id: 'openai-audio', scope, range, refresh, load: () => audio(range) }),
  ])
  // Only explicit transcription line items qualify. Never infer dollars from audio duration.
  const speechHistory = (billing.history || []).filter(row => /transcrib|transcription|whisper/i.test(row.label))
  const speechTotals = sumMoney(speechHistory)
  return [{ ...base, ...billing }, { ...audioBase, ...transcription,
    details: speechTotals.map(total => ({ label: 'Identified transcription charges (included in OpenAI API)', ...total })),
    message: `${transcription.message || ''}${speechTotals.length ? ` Cost source fetched ${billing.fetchedAt}${billing.status === 'stale' ? ' (stale)' : ''}.` : ' Separate speech-to-text cost is unavailable until OpenAI reports identifiable transcription line items.'}`,
  }]
}

module.exports = { getOpenai }
