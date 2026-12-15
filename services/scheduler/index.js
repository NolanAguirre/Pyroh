import express from 'express'
import { listJobs } from './routes/listJobs.js'

const HOST = process.env.HOST || '127.0.0.1'
const PORT = Number(process.env.PORT || 6023)

const app = express()
app.disable('x-powered-by')
app.get('/api/scheduler/jobs', listJobs)
app.use((error, req, res, next) => {
  console.error(error)
  res.status(500).json({ error: 'Could not load scheduler state' })
})
app.listen(PORT, HOST, () => console.log(`Scheduler listening on ${HOST}:${PORT}`))
