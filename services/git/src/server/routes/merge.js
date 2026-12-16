const gitRepo = require('../../store/gitRepo')

const merge = async (req, res) => {
  const { workspace, branch } = req.body || {}
  res.json(await gitRepo.merge({ workspace, branch }))
}

module.exports = merge
