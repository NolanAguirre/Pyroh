const config = require('../config')
const notifications = require('../store/pushNotifications')

module.exports = (_req, res) => {
  res.set('Cache-Control', 'no-store').json(notifications.getConfig(config.writeDir))
}
