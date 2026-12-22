const { Readable } = require("node:stream")
const { pipeline } = require("node:stream/promises")

const VENICE_API_KEY = process.env.VENICE_API_KEY?.trim()

const requireApiKey = (req, res, next) => {
    if (!VENICE_API_KEY) {
        return res.status(503).json({ error: "VENICE_API_KEY is required in the Venice service environment" })
    }
    next()
}

const relay = async (res, body) => {
    const controller = new AbortController()
    res.once("close", () => {
        if (!res.writableFinished) controller.abort()
    })

    const response = await fetch("https://api.venice.ai/api/v1/responses", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${VENICE_API_KEY}`,
            "Content-Type": "application/json"
        },
        redirect: "error",
        body: JSON.stringify(body),
        signal: controller.signal
    })
    if (!response.ok) {
        await response.body?.cancel()
        return res.status(response.status).json({ error: "Venice request failed" })
    }

    res.status(response.status)
    if (!response.body) return res.end()
    const contentType = response.headers.get("content-type") || "application/json"
    res.set("Content-Type", contentType)
    if (contentType.startsWith("text/event-stream")) {
        res.set("Cache-Control", "no-cache, no-transform")
        res.set("X-Accel-Buffering", "no")
        res.flushHeaders()
    }
    await pipeline(Readable.fromWeb(response.body), res)
}

module.exports = { requireApiKey, relay }
