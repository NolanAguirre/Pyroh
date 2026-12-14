const notifications = require('../store/completionNotifications')
const { requireBrowserRequest } = require('../store/pushSubscriptions')

module.exports = (req, res) => {
  requireBrowserRequest(req)
  res.set('Cache-Control', 'no-store').json(notifications.claimSpeech(req.body))
}
