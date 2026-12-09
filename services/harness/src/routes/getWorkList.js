const workList = require('../harness/workList')

const getWorkList = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(await workList.list())
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message })
  }
}

module.exports = getWorkList
