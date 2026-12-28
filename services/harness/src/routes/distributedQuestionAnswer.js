const { load } = require('../distributed/flag')

const errors = new Map([
  ['invalid_contract', 400], ['invalid_answer', 400], ['unknown_child', 400],
  ['secret_question', 403], ['workspace_denied', 403], ['untrusted_peer', 403],
  ['question_closed', 409], ['answer_pending', 409], ['answer_too_large', 413],
])

module.exports = async (req, res) => {
  const controls = load('controls')
  if (!controls) return res.status(503).json({ error: 'distributed_disabled' })
  res.set('Cache-Control', 'no-store')
  if (!req.body || !Object.hasOwn(req.body, 'answer') || Object.keys(req.body).length !== 1) {
    return res.status(400).json({ error: 'invalid_answer' })
  }
  try {
    const { sessionId, questionId } = req.params
    const { commandId, outcome, reason } = await controls.answer(sessionId, questionId, req.body.answer)
    return res.status(202).json({ commandId, outcome, reason })
  } catch (error) {
    if (errors.has(error.code)) return res.status(errors.get(error.code)).json({ error: error.code })
    throw error
  }
}
