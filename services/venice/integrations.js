module.exports = [
    {
        id: "deepseek-v4-1-flash-1214-unrestricted",
        name: "DeepSeek V4.1 Flash 1214 Unrestricted",
        context_length: 1000000,
        architecture: {
            input_modalities: ["text", "image"],
            output_modalities: ["text"]
        },
        supported_parameters: ["tools", "reasoning"],
        reasoning_efforts: ["none", "low", "high", "max"]
    }
]
