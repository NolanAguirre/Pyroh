const { request, relay } = require("./openrouter")

const modelCatalog = (include = () => true) => async (req, res) => {
    const response = await request(res, "models")
    if (!response.ok) return relay(response, res)

    const { data } = await response.json()
    if (!Array.isArray(data)) {
        return res.status(502).json({ error: "OpenRouter returned an invalid model list" })
    }
    const textModels = data
        .filter(model => include(model.id) && model.architecture?.output_modalities?.includes("text"))
        .map(({ id, name, context_length, architecture, supported_parameters }) => ({
            id, name, context_length, architecture, supported_parameters
        }))
    res.json({ data: textModels })
}

module.exports = modelCatalog
