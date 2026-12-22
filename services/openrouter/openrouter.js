const { Readable } = require("node:stream")
const { pipeline } = require("node:stream/promises")

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY?.trim()

const requireApiKey = (req, res, next) => {
    if (!OPENROUTER_API_KEY) {
        return res.status(503).json({ error: "OPENROUTER_API_KEY is required in the OpenRouter service environment" })
    }
    next()
}

const request = (res, path, body) => {
    const controller = new AbortController()
    res.once("close", () => {
        if (!res.writableFinished) controller.abort()
    })

    const headers = { Authorization: `Bearer ${OPENROUTER_API_KEY}` }
    if (body) headers["Content-Type"] = "application/json"
    return fetch(`https://openrouter.ai/api/v1/${path}`, {
        method: body ? "POST" : "GET",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
    })
}

const relay = async (response, res) => {
    const contentType = response.headers.get("content-type") || "application/json"
    res.status(response.status)
    res.set("Content-Type", contentType)
    if (!response.body) return res.end()
    if (contentType.startsWith("text/event-stream")) {
        res.set("Cache-Control", "no-cache, no-transform")
        res.set("X-Accel-Buffering", "no")
        res.flushHeaders()
    }
    await pipeline(Readable.fromWeb(response.body), res)
}

module.exports = { requireApiKey, request, relay }
