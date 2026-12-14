const HOST = process.env.HOST || 'localhost'
const PORT = Number(process.env.PORT || 6022)
const FAL_API_KEY = process.env.FAL_API_KEY?.trim()
const FAL_KEY = process.env.FAL_KEY?.trim()

if (!Number.isSafeInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('PORT must be between 1 and 65535')

export const config = {
  host: HOST,
  port: PORT,
  apiKey: FAL_API_KEY || FAL_KEY || ''
}
