const { createHash, randomUUID } = require('node:crypto')

const digest = text => createHash('sha256').update(text).digest('hex')
const hashes = ({ title, description }) => ({
  titleHash: digest(title),
  descriptionHash: digest(description)
})

const suffix = token => `\n\n[Harness sync ${token}]`
const creationToken = card => /\[Harness sync ([a-f0-9-]{36})\]/.exec(card.desc)?.[1]
const sameSnapshot = (left, right) => right && !right.closed &&
  ['id', 'idList', 'idBoard', 'name', 'desc', 'dateLastActivity'].every(key => left[key] === right[key])
const cleanDescription = (card, token) => {
  const desc = card.desc || ''
  return token ? desc.replace(suffix(token), '').replace(suffix(token).trim(), '') : desc
}

const cardFields = (card, token) => {
  const name = card.name.trim()
  if (!name) throw new Error('Missing Trello card name')
  const description = cleanDescription(card, token)
  const chars = Array.from(name)
  const title = chars.length > 200 ? chars.slice(0, 199).join('') + '…' : name
  const body = title === name ? description : `${name}\n\n${description}`
  return { title, description: Array.from(body).slice(0, 20000).join('') }
}

const placement = target => ({ columnId: target.columnId, idBoard: target.idBoard, idList: target.idList })
const changed = (task, link) => !link || task.column_id !== link.columnId ||
  digest(task.title) !== link.titleHash || digest(task.description) !== link.descriptionHash

const createCards = (trello, store, signal) => {
  // Reserve a random token before POST. Until both directions of the mapping
  // commit, the temporary suffix allows a later poll to recover a lost response.
  const create = async (task, target) => {
    if (!await store.unchanged(task)) return
    const pending = randomUUID()
    const intent = { pending, ...placement(target), ...hashes(task) }
    await store.record(task.id, intent)
    let card
    try {
      card = await trello.createCard({ idList: target.idList, name: task.title, desc: task.description + suffix(pending) })
    } catch (error) {
      // Transport failures may have created a card. Only repeat a rejected POST.
      if ([400, 401, 403, 404, 413, 422, 429].includes(error.status)) await store.record(task.id, { retry: true })
      throw error
    }
    return { intent, card }
  }

  const recover = async (id, intent, card) => {
    const { pending, ...base } = intent
    const link = { ...base, cardId: card.id, cleanup: pending }
    await store.record(id, link)
    return link
  }

  const markerFor = async (card, previous) => {
    if (card.badges?.comments === 0) return null
    if (card.dateLastActivity && previous?.activity === card.dateLastActivity &&
      previous.comments === card.badges?.comments) return previous.marker
    return trello.getEpicId(card.id, store.isEpic)
  }

  const reconcile = async (task, previous, snapshot, byList, byColumn) => {
    signal.throwIfAborted()
    const destination = task && byColumn.get(task.column_id)
    if (task && !destination) return
    if (previous && !previous.cleanup && !changed(task, previous) &&
      previous.activity && previous.activity === snapshot.dateLastActivity &&
      previous.comments === snapshot.badges?.comments && previous.idList === snapshot.idList &&
      previous.idBoard === snapshot.idBoard && byList.get(snapshot.idList)?.columnId === previous.columnId &&
      !changed({ ...cardFields(snapshot), column_id: previous.columnId }, previous)) return

    // A board scan may have been taken before a move or an edit on either side.
    const remote = task ? await trello.getCard(snapshot.id) : snapshot
    if (!remote || remote.closed || remote.id !== snapshot.id) return
    if (task && !previous && !sameSnapshot(snapshot, remote)) return
    const source = byList.get(remote.idList)
    if (!source || source.idBoard !== remote.idBoard) return
    const activity = Date.parse(remote.dateLastActivity)
    if (previous?.activity && (!Number.isFinite(activity) || activity < Date.parse(previous.activity))) return

    const fields = cardFields(remote, previous?.cleanup)
    const marker = await markerFor(remote, previous)
    const next = {
      cardId: remote.id, ...placement(source), ...hashes(fields),
      activity: remote.dateLastActivity, comments: remote.badges?.comments, marker
    }
    const patch = {}
    let fetchedActions = remote.badges?.comments !== 0 && previous?.activity !== remote.dateLastActivity
    let sent
    if (previous) {
      const local = hashes(task)
      const conflicts = []
      const choose = (field, differs, localChange, remoteChange, clock, apply) => {
        if (!differs || !localChange) return
        if (!remoteChange) apply()
        else conflicts.push({ field, clock, apply })
      }
      choose('name', task.title !== fields.title, local.titleHash !== previous.titleHash,
        next.titleHash !== previous.titleHash, task.title_at, () => {
          patch.name = fields.title = task.title
          next.titleHash = local.titleHash
        })
      choose('desc', task.description !== fields.description, local.descriptionHash !== previous.descriptionHash,
        next.descriptionHash !== previous.descriptionHash, task.description_at, () => {
          patch.desc = fields.description = task.description
          next.descriptionHash = local.descriptionHash
        })
      choose('idList', destination.idList !== remote.idList, task.column_id !== previous.columnId,
        remote.idList !== previous.idList || remote.idBoard !== previous.idBoard, task.column_at, () => {
          patch.idList = destination.idList
          if (destination.idBoard !== remote.idBoard) patch.idBoard = destination.idBoard
          Object.assign(next, placement(destination))
        })
      if (conflicts.length) {
        fetchedActions = true
        const times = await trello.changeTimes(remote.id, conflicts.map(item => item.field), previous.activity)
        for (const { field, clock, apply } of conflicts) {
          const time = times[field] || activity
          if (!Number.isFinite(time)) throw new Error('Missing Trello change timestamp')
          if (Number(clock) > time) apply()
        }
      }
      if (previous.cleanup && remote.desc?.includes(suffix(previous.cleanup).trim())) {
        patch.desc ??= cleanDescription(remote, previous.cleanup)
      }
    }

    if (fetchedActions && !sameSnapshot(remote, await trello.getCard(remote.id))) return
    if (Object.keys(patch).length) {
      if (!await store.unchanged(task)) return
      const result = await trello.updateCard(remote.id, patch)
      if (result.id !== remote.id || result.closed || result.idBoard !== next.idBoard || result.idList !== next.idList ||
        Object.entries(patch).some(([key, value]) => result[key] !== value)) {
        throw new Error('Trello card update did not reach its target')
      }
      next.activity = result.dateLastActivity
      sent = { ...previous }
      if ('name' in patch) sent.titleHash = next.titleHash
      if ('desc' in patch) sent.descriptionHash = next.descriptionHash
      if ('idList' in patch) Object.assign(sent, placement(next))
      delete sent.cleanup
    }
    await store.save(task, fields, next, previous, sent)
  }

  return { create, recover, reconcile }
}

module.exports = { createCards, creationToken, changed }
