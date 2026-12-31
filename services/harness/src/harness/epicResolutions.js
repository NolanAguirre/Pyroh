const validateResolutions = (entries, plan) => {
  if (entries === undefined) return
  if (!Array.isArray(entries) || entries.length > (plan ? 500 : 10)) throw new Error('Invalid epic blocker resolutions')
  const fields = plan ? ['id', 'blocker', 'decision', 'evidence'] : ['blocker', 'decision', 'evidence']
  const seen = new Set()
  for (const entry of entries) {
    if (!entry || Object.keys(entry).length !== fields.length || fields.some(field =>
      typeof entry[field] !== 'string' || !entry[field].trim() || entry[field].length > 1000 || entry[field].includes('\0'))) {
      throw new Error('Each blocker resolution needs a concise blocker, decision and evidence')
    }
    if (plan && entry.id !== plan.epicId && !plan.tickets.some(ticket =>
      ticket.id === entry.id && ticket.disposition === 'included' && !ticket.blockedReason && !ticket.external && !ticket.archived)) {
      throw new Error('Blocker resolution must name the epic or an included, cleared ticket')
    }
    const key = JSON.stringify([entry.id, entry.blocker.trim().toLowerCase()])
    if (seen.has(key)) throw new Error('Duplicate epic blocker resolution')
    seen.add(key)
  }
}

module.exports = { validateResolutions }
