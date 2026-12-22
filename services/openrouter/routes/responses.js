const { request, relay } = require("../openrouter")

const responses = async (req, res) => {
    const {
        model, input, instructions, stream, reasoning, tools, tool_choice,
        parallel_tool_calls, include, max_output_tokens
    } = req.body || {}
    if (typeof model !== "string" || !model.trim()) {
        return res.status(400).json({ error: "An OpenRouter model ID is required" })
    }
    if (typeof input !== "string" && !Array.isArray(input)) {
        return res.status(400).json({ error: "input must be a string or an array of input items" })
    }

    const response = await request(res, "responses", {
        model, input, instructions, stream, store: false, reasoning, tools, tool_choice,
        parallel_tool_calls, include, max_output_tokens
    })
    return relay(response, res)
}

module.exports = responses
