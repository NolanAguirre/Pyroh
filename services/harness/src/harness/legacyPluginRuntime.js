// Compatibility adapter until cycle-based modes provide their own runtime.
const startLifecycle = () => {
  const entry = require('../registry').builtinMode('vision')
  return entry?.cycle && !entry.createRuntime ? require('../visionMode').startLifecycle() : () => {}
}

module.exports = { startLifecycle }
