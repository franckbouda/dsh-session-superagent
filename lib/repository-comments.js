// Un commentaire peut aussi devenir invisible à la suite d’un changement
// de droits. Seule une notification explicite de la forge établit sa suppression.
export const commentList = key => ['issueNote', 'pullNote', 'commitNote'].includes(key)

export function visibleNote(key, row, parent, projectId) {
  const valid = (field, expected) => field == null || String(field) === String(expected)
  return valid(row.project_id, projectId) && valid(row.noteable_iid, parent.id) &&
    valid(row.noteable_id, parent.globalId) &&
    valid(row.noteable_type, key === 'issueNote' ? 'Issue' : 'MergeRequest')
}

function belongs(entry, parent) {
  return entry.noteId && (entry.noteParent || '') === (parent?.id || '')
}

export function resetAbsences(stream, parent) {
  if (!stream?.seen) return
  for (const entry of Object.values(stream.seen)) {
    if (parent && !belongs(entry, parent)) continue
    delete entry.missingSince
    delete entry.present
  }
  // Lors d’une reprise au milieu de la liste, la fin de la pagination
  // courante ne permet plus d’établir une absence.
  const cursor = parent || stream
  if (cursor.page > 1) cursor.incompleteNotes = true
}

export function invalidateCommentScans(state) {
  for (const [key, stream] of Object.entries(state?.streams || {})) {
    if (!commentList(key)) continue
    resetAbsences(stream)
    for (const parent of state.queues?.[key] || []) parent.incompleteNotes = true
  }
}

export function restartComments(stream, parent) {
  resetAbsences(stream, parent)
  // Repartir de la tête après une page refusée pour comparer deux listes
  // complètes, y compris si la panne a déplacé les éléments.
  const cursor = parent || stream
  cursor.page = 1
  delete cursor.advance
  delete cursor.lastPageKey
}

export function markPresent(entry, event, parent) {
  entry.noteId = event.resourceId
  entry.present = true
  if (parent) entry.noteParent = parent.id
  if (event.number) entry.noteNumber = event.number
  delete entry.missingSince
}

export function finishComments(stream, parent, channel, context, identify, correlate) {
  const cursor = parent || stream
  if (cursor.incompleteNotes || !cursor.readingNotes || stream.overflow || parent?.reload) {
    resetAbsences(stream, parent)
    delete cursor.incompleteNotes
    delete cursor.readingNotes
    return
  }
  delete cursor.readingNotes
  const { state, events, now } = context
  let count = 0
  for (const [key, entry] of Object.entries(stream.seen)) {
    if (!belongs(entry, parent)) continue
    if (entry.present) {
      delete entry.present
      continue
    }
    if (entry.unavailable) continue
    if (!entry.missingSince) {
      entry.missingSince = now
      continue
    }
    if (++count > 300) continue
    const event = {
      provider: state.provider, host: state.host, repo: state.repo, projectId: state.projectId,
      family: 'comments', type: 'comment', source: channel, channel, action: 'unavailable',
      resourceId: entry.noteId, number: entry.noteNumber || null, at: now, receivedAt: now,
      observedAfter: entry.missingSince, actor: '', url: '', title: 'Commentaire ' + entry.noteId +
        (entry.noteNumber ? ' sur la demande nº ' + entry.noteNumber : '') + ' devenu inaccessible',
      id: identify([state.provider, state.host, state.projectId, key, 'unavailable', ++entry.change]),
    }
    event.correlationKey = correlate(event)
    events.push(event)
    entry.unavailable = true
    delete entry.missingSince
  }
}
