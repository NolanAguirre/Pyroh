const config = require('../config')
const notifications = require('../store/pushNotifications')
const { requireBrowserRequest } = require('../store/pushSubscriptions')

module.exports = (req, res) => {
  requireBrowserRequest(req)
  res.set('Cache-Control', 'no-store').json(notifications.deleteSubscription(req.body?.endpoint, config.writeDir))
}
