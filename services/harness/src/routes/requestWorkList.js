const workList = require('../harness/workList')

const requestWorkList = async (req, res) => {
  try {
    const state = await workList.request(req.body)
    res.set('Cache-Control', 'no-store').status(state.status === 'running' ? 202 : 200).json(state)
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message })
  }
}

module.exports = requestWorkList
