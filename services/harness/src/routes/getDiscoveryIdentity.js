const { identity, lanEnabled, sign } = require('../discovery/identity')

module.exports = (req, res) => {
  const challenge = req.get('x-harness-discovery-challenge')
  if (!/^[a-f0-9]{64}$/.test(challenge)) return res.sendStatus(400)
  const peer = identity()
  const proof = lanEnabled ? sign('identity', challenge, peer.id, peer.name) : undefined
  res.set('Cache-Control', 'no-store').json({ ...peer, challenge, proof })
}
