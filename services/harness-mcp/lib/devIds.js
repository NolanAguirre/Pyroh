const config = require('./config')

const createDevIds = () => {
  const issueIds = async (count, { workspaceId, sessionId }) => {
    const route = [workspaceId, ...(sessionId ? [sessionId] : [])].map(encodeURIComponent).join('/')
    const response = await fetch(`${config.devIdUrl}/issue/${route}?count=${count}`, {
      method: 'POST', signal: AbortSignal.timeout(30000),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || `Development ID service returned ${response.status}`)
    if (!Array.isArray(result) || result.length !== count
      || result.some(id => typeof id !== 'string' || !/^[a-z0-9]{7}$/.test(id))) {
      throw new Error('Invalid development ID service response')
    }
    return result
  }
  return { issueIds }
}

module.exports = { createDevIds }
