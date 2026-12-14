const express = require('express')

const mount = app => {
  app.use('/api/peer', express.Router())
  app.use('/api/distributed', express.Router())
}

module.exports = { mount }
