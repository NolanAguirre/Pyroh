// Existing vision-mode records store the manifest without its SDK version.
const savedMode = (run) => ({
  id: run.mode || 'vision', base: 'agent', kind: 'plugin',
  ...(run.plugin ? { manifest: { ...run.plugin, sdkVersion: 1 } } : {}),
})

module.exports = { savedMode }
