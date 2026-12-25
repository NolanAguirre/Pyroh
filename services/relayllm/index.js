const { readFileSync } = require("node:fs")
const express = require("express")
const { requireApiKey } = require("./relayllm")
const health = require("./routes/health")
const integratedModels = require("./routes/integrated-models")
const responses = require("./routes/responses")

const PORT = process.env.PORT || readFileSync(`${__dirname}/env-dir/default/PORT`, "utf8").trim()
const HOST = process.env.HOST || "localhost"
const app = express()

app.get("/api/health", health)
app.get("/v1/models/integrated", requireApiKey, integratedModels)
app.post("/v1/responses", requireApiKey, express.json({ limit: "40mb" }), responses)

app.use((error, req, res, next) => {
    if (res.destroyed) return
    if (res.headersSent) return res.destroy()
    if (error.status >= 400 && error.status < 500) {
        return res.status(error.status).json({ error: "Invalid request body" })
    }
    res.status(502).json({ error: "RelayLLM request failed" })
})

const server = app.listen(PORT, HOST, () => {
    console.log(`RelayLLM server running at http://${HOST}:${PORT}`)
})

let stopping = false
const shutdown = () => {
    if (stopping) return
    stopping = true
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(1), 8000).unref()
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
