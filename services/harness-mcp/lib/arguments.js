const validateValue = (property, value, key) => {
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
  if (property.type === 'array') {
    if ((property.minItems !== undefined && value.length < property.minItems)
      || (property.maxItems !== undefined && value.length > property.maxItems)
      || (property.uniqueItems && new Set(value).size !== value.length)) throw new Error(`Invalid ${key}`)
    for (const [index, item] of value.entries()) validateValue(property.items, item, `${key}[${index}]`)
  }
  if (property.type === 'object') validateArguments(property, value, key)
}

const validateArguments = (schema, args, path = '') => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error(`${path || 'Arguments'} must be an object`)
  const prefix = path ? `${path}.` : ''
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown argument: ${prefix}${key}`)
  }
  for (const key of schema.required || []) {
    if (!Object.hasOwn(args, key)) throw new Error(`${prefix}${key} is required`)
  }
  for (const [key, value] of Object.entries(args)) validateValue(schema.properties[key], value, prefix + key)
}

module.exports = { validateArguments }
