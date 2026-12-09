import pg from 'pg'

const createDatabase = databaseUrl => {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    query_timeout: 5000,
    statement_timeout: 5000
  })

  pool.on('error', () => {
    console.error('card-game-creator database connection error')
  })

  const ready = async () => {
    await pool.query('SELECT 1')
  }

  const close = () => pool.end()

  return { ready, close }
}

export default createDatabase
