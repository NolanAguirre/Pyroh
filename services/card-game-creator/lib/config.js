const HOST = process.env.HOST || '127.0.0.1'
const PORT = Number(process.env.PORT || 6021)
const DATABASE_URL = process.env.DATABASE_URL

if (!DATABASE_URL) throw new Error('DATABASE_URL is required')
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('PORT must be an integer from 1 to 65535')

export const config = {
  host: HOST,
  port: PORT,
  databaseUrl: DATABASE_URL
}
