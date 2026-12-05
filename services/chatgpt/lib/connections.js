import { publicError } from './errors.js'

export const createConnections = claude => {
  const status = async account => {
    if (!account) return { claude: null }
    try {
      const connection = await claude.status(account.id)
      return {
        claude: {
          installed: connection.installed,
          connected: connection.connected,
          login_command: account.is_owner ? connection.login?.shellCommand ?? null : null,
          error: connection.error ? connection.reason || 'Could not read the Claude connection.' : null
        }
      }
    } catch (error) {
      return { claude: { installed: false, connected: false, login_command: null, error: publicError(error) } }
    }
  }
  return { status }
}
