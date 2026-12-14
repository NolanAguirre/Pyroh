const notifications = require('../store/completionNotifications')

module.exports = (req, res) => {
  res.set('Cache-Control', 'no-store').json(notifications.get(req.params.id))
}
