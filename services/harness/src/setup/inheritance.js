// Capture presence before the Harness launcher overlays its own env files.
// Other services inherit the original shell, not Harness's private overrides.
function summarize(environment) {
  const presence = Object.create(null)
  for (const [name, value] of Object.entries(environment)) {
    if (!value.trim()) presence[name] = ''
    else if (/^(?:true|false|0|1|on|off|yes|no)$/i.test(value)) presence[name] = value
    else presence[name] = 'present'
  }
  return presence
}

function readInherited() {
  const snapshot = process.env.HARNESS_SETUP_INHERITED_ENV
  const presence = snapshot ? JSON.parse(snapshot) : summarize(process.env)
  delete process.env.HARNESS_SETUP_INHERITED_ENV
  return new Map(Object.entries(presence))
}

module.exports = { summarize, readInherited }
