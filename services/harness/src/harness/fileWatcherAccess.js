const access = require('./visionAccess')
const internalReadOnly = require('./internalReadOnly')

// Remote sessions have their own provider defaults. A delegation can only
// narrow the parent's watcher rights, including on a subsequent local hop.
const fileWatcherAccess = (session, baseMode) => {
  const inherited = session.fileWatcherAccess ?? (session.remoteParent ? 'none' : 'write')
  const source = { ...session, baseMode }
  if (!['read', 'write'].includes(inherited) || session.epicBlockerCouncil || session.councilMember ||
      session.childKind === 'workflow' || internalReadOnly.isReadOnly(session) || session.stopRequestedAt ||
      !access.availableFor(source)) return 'none'
  if (inherited === 'read' || !access.writableFor(source) || session.fork?.sourceConfiguration?.tools?.restrictedChild ||
      require('./delegation').providerRestriction(session)) return 'read'
  return 'write'
}

module.exports = { fileWatcherAccess }
