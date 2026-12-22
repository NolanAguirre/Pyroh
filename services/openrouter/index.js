const { readFileSync } = require("node:fs")
const express = require("express")
const health = require("./routes/health")
const deepseekV4 = require("./routes/deepseek-v4")
const { requireApiKey } = require("./openrouter")
const models = require("./routes/models")
const integratedModels = require("./routes/integrated-models")
const responses = require("./routes/responses")

const PORT = process.env.PORT || readFileSync(`${__dirname}/env-dir/default/PORT`, "utf8").trim()
const HOST = process.env.HOST || "localhost"
const app = express()

app.get("/api/health", health)
app.post("/api/deepseek/v4", express.json({ limit: "4mb" }), deepseekV4)
app.get("/v1/models", requireApiKey, models)
app.get("/v1/models/integrated", requireApiKey, integratedModels)
app.post("/v1/responses", requireApiKey, express.json({ limit: "40mb" }), responses)

app.use((error, req, res, next) => {
    if (res.destroyed) return
    if (res.headersSent) return next(error)
    if (error.type === "entity.parse.failed") {
        return res.status(400).json({ error: "Invalid JSON" })
    }
    if (error.status >= 400 && error.status < 500) {
        return res.status(error.status).json({ error: error.message })
    }
    if (error.name === "TimeoutError") {
        return res.status(504).json({ error: "OpenRouter request timed out" })
    }
    res.status(502).json({ error: "OpenRouter request failed" })
})

const server = app.listen(PORT, HOST, () => {
    console.log(`OpenRouter server running at http://${HOST}:${PORT}`)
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
