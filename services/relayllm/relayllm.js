const { Readable } = require("node:stream")
const { pipeline } = require("node:stream/promises")

const RELAYLLM_API_KEY = process.env.RELAYLLM_API_KEY?.trim()

const requireApiKey = (req, res, next) => {
    if (!RELAYLLM_API_KEY) {
        return res.status(503).json({ error: "RELAYLLM_API_KEY is required in the RelayLLM service environment" })
    }
    next()
}

const relay = async (res, body) => {
    const controller = new AbortController()
    res.once("close", () => {
        if (!res.writableFinished) controller.abort()
    })

    const response = await fetch("https://api.relayllm.ai/v1/responses", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${RELAYLLM_API_KEY}`,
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
            401: "Check RELAYLLM_API_KEY on the RelayLLM service",
            402: "Insufficient RelayLLM balance",
            404: "RelayLLM could not find the requested model or endpoint",
            429: "RelayLLM rate limit reached"
        }
        return res.status(response.status).json({ error: errors[response.status] || "RelayLLM request failed" })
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
