const integrations = require("../integrations")

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY

const isText = value => typeof value === "string" && value.trim().length > 0
const isMessage = message => ["system", "user", "assistant"].includes(message?.role) && isText(message.content)

const deepseekV4 = async (req, res) => {
    if (!OPENROUTER_API_KEY) {
        return res.status(503).json({ error: "OPENROUTER_API_KEY is required in the OpenRouter service environment" })
    }

    const { prompt, messages, temperature, max_tokens, stream } = req.body || {}
    if (prompt !== undefined && messages !== undefined) {
        return res.status(400).json({ error: "Supply either prompt or messages" })
    }
    if (messages === undefined && !isText(prompt)) {
        return res.status(400).json({ error: "A non-empty prompt or messages array is required" })
    }
    if (messages !== undefined && (!Array.isArray(messages) || !messages.length || !messages.every(isMessage))) {
        return res.status(400).json({ error: "messages must contain system, user or assistant messages with text content" })
    }
    if (temperature !== undefined && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
        return res.status(400).json({ error: "temperature must be between 0 and 2" })
    }
    if (max_tokens !== undefined && (!Number.isSafeInteger(max_tokens) || max_tokens < 1)) {
        return res.status(400).json({ error: "max_tokens must be a positive integer" })
    }
    if (stream) {
        return res.status(400).json({ error: "Streaming is not supported" })
    }

    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${OPENROUTER_API_KEY}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            model: integrations.deepseekV4,
            messages: messages || [{ role: "user", content: prompt }],
            temperature,
            max_tokens
        }),
        signal: AbortSignal.timeout(300000)
    })

    const data = await response.json()
    const choice = data?.choices?.[0]
    const error = data?.error || choice?.error
    if (!response.ok || error || !isText(choice?.message?.content)) {
        return res.status(response.ok ? 502 : response.status).json({
            error: error?.message || "OpenRouter returned no completion"
        })
    }
    res.json({ data, requestId: data.id })
}

module.exports = deepseekV4
