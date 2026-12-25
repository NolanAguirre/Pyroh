const { Readable } = require("node:stream")
const { pipeline } = require("node:stream/promises")

const HEX_API_KEY = process.env.HEX_API_KEY?.trim()

const requireApiKey = (req, res, next) => {
    if (!HEX_API_KEY) {
        return res.status(503).json({ error: "HEX_API_KEY is required in the HEX service environment" })
    }
    next()
}

const relay = async (res, body) => {
    const controller = new AbortController()
    res.once("close", () => {
        if (!res.writableFinished) controller.abort()
    })

    const response = await fetch("https://api.hexapi.io/v1/responses", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${HEX_API_KEY}`,
            "Content-Type": "application/json",
            Accept: body.stream ? "text/event-stream" : "application/json"
        },
        redirect: "error",
        body: JSON.stringify(body),
        signal: controller.signal
    })
    if (!response.ok) {
        await response.body?.cancel()
        const errors = {
            401: "Check HEX_API_KEY on the HEX service",
            402: "Insufficient HEX balance",
            404: "HEX could not find the requested model or endpoint",
            429: "HEX rate limit reached"
        }
        return res.status(response.status).json({ error: errors[response.status] || "HEX request failed" })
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
