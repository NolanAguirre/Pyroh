const integrations = require("../integrations")
const { relay } = require("../venice")

const responses = async (req, res) => {
    const {
        model, input, instructions, stream, reasoning, tools, tool_choice,
        parallel_tool_calls, include, max_output_tokens
    } = req.body || {}
    if (!integrations.some(item => item.id === model)) {
        return res.status(400).json({ error: "Unsupported Venice model ID" })
    }
    if (typeof input !== "string" && !Array.isArray(input)) {
        return res.status(400).json({ error: "input must be a string or an array of input items" })
    }

    return relay(res, {
        model, input, instructions, stream, reasoning, tools, tool_choice,
        parallel_tool_calls, include, max_output_tokens,
        store: false,
        venice_parameters: { include_venice_system_prompt: false }
    })
}

module.exports = responses
