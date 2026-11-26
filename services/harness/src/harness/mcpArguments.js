const validateArguments = (schema, args) => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments must be an object')
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown argument: ${key}`)
  }
  for (const key of schema.required || []) {
    if (!Object.hasOwn(args, key)) throw new Error(`${key} is required`)
  }
  for (const [key, value] of Object.entries(args)) {
    const property = schema.properties[key]
    const types = Array.isArray(property.type) ? property.type : [property.type]
    const validType = types.some(type => type === 'null' ? value === null
      : type === 'integer' ? Number.isSafeInteger(value)
        : type === 'number' ? typeof value === 'number' && Number.isFinite(value)
          : type === 'array' ? Array.isArray(value)
            : typeof value === type)
    if (!validType || (property.enum && !property.enum.includes(value))) throw new Error(`Invalid ${key}`)
    if (typeof value === 'string' && ((property.minLength !== undefined && value.length < property.minLength)
      || (property.maxLength !== undefined && value.length > property.maxLength)
      || (property.pattern && !new RegExp(property.pattern).test(value)))) throw new Error(`Invalid ${key}`)
    if (typeof value === 'number' && ((property.minimum !== undefined && value < property.minimum)
      || (property.maximum !== undefined && value > property.maximum))) throw new Error(`Invalid ${key}`)
  }
}

module.exports = { validateArguments }
