const notifications = require('../store/completionNotifications')
const { requireBrowserRequest } = require('../store/pushSubscriptions')

module.exports = (req, res) => {
  requireBrowserRequest(req)
  res.json(notifications.configure(req.params.id, req.body))
}
