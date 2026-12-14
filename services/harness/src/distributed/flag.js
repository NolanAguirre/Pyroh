const HARNESS_DISTRIBUTED = process.env.HARNESS_DISTRIBUTED

const failures = new Set()

const enabled = () => HARNESS_DISTRIBUTED === '1'

const load = name => {
  if (!enabled()) return null
  try {
    return require(`./${name}`)
  } catch (err) {
    if (!failures.has(name)) {
      failures.add(name)
      process.stderr.write(`distributed load ${name}: ${err?.message || String(err)}\n`)
    }
    return null
  }
}

module.exports = { enabled, load }
