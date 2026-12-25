const textModel = (id, name, contextLength = null) => ({
    id,
    name,
    context_length: contextLength,
    architecture: {
        input_modalities: ["text"],
        output_modalities: ["text"]
    },
    supported_parameters: ["tools"]
})

module.exports = [
    textModel("deepseek-v4-pro-uncensored", "DeepSeek V4 Pro Uncensored (legacy)"),
    textModel("deepseek-v4.1-flash-abliterated", "DeepSeek V4.1 Flash 1214 Abliterated", 1000000)
]
