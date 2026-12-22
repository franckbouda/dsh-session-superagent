// Un fork a son propre numéro de dépôt. Pour une étoile, le même compte
// peut enchaîner plusieurs ajouts et retraits sur le même projet.
const identifier = id => (typeof id === 'string' || Number.isSafeInteger(id)) && /^[1-9]\d{0,19}$/.test(String(id))
const WINDOW_MS = 15 * 60 * 1000
const JOURNAL = 4
const WATCH = 2
const STAR = 1

export function socialFields(target, kind, payload, actor, createdAt) {
  const fork = kind === 'ForkEvent' || kind === 'fork'
  const watch = kind === 'WatchEvent' || kind === 'watch'
  const id = fork ? payload?.forkee?.id : actor?.id
  // Garder le signal général si la forge ne fournit pas d’identité fiable.
  if (!identifier(id) || (watch && payload?.action !== 'started') ||
      (!fork && !watch && !(kind === 'star' && ['created', 'deleted'].includes(payload?.action)))) return
  const root = 'https://' + target.host + '/' + target.repo
  if (fork) return { social: 'fork', resourceId: String(id), action: 'fork',
    title: 'Copie du dépôt', url: root + '/forks' }
  const deleted = payload.action === 'deleted'
  const instant = createdAt || (!deleted && payload.starred_at)
  const dated = typeof instant === 'string' && Number.isFinite(Date.parse(instant))
  return { social: 'star', channel: kind, resourceId: String(id), action: deleted ? 'deleted' : 'created',
    title: deleted ? 'Étoile retirée du dépôt' : 'Étoile ajoutée au dépôt', url: root + '/stargazers',
    ...(dated ? { at: new Date(instant).toISOString(), socialDated: true } : {}) }
}

export function socialActions(event) {
  if (event.social === 'fork') return ['fork', 'ForkEvent']
  return event.action === 'created' ? ['created', 'started', 'WatchEvent'] : [event.action]
}

// Au plus un message de chaque canal pour un même ajout. La notification
// watch ne date pas l’ajout. La rapprocher du signal compatible le plus
// proche, sans franchir un retrait intervenu entre les deux observations.
export function pairSocial(pairs, event, series) {
  const fork = event.social === 'fork'
  const channel = event.source === 'event' ? JOURNAL : event.channel === 'watch' ? WATCH : STAR
  const time = Date.parse(event.at)
  const dated = event.socialDated === true
  let nearest = Infinity
  let index = -1
  let removed = -Infinity
  let afterRemoval = false
  for (let i = pairs.length - 1; i >= 0; i--) {
    const row = pairs[i]
    if (row.social !== series) continue
    if (fork) { index = i; break }
    if (event.action === 'deleted') break
    if (row.change === 'deleted') {
      afterRemoval = true
      if (row.time <= time) removed = Math.max(removed, row.time)
      continue
    }
    const age = Math.abs(time - row.time)
    // Pour deux signaux du relais, l’ordre des livraisons départage les
    // dates égales. Les lignes du journal peuvent arriver dans les deux sens.
    if (afterRemoval && channel !== JOURNAL && row.channels !== JOURNAL) continue
    if (row.channels & channel || row.time < removed || !Number.isFinite(age) || age > WINDOW_MS || age > nearest) continue
    // Une opération datée après la réception de watch ne peut pas l’expliquer.
    const delta = Math.floor(time / 1000) - Math.floor(row.time / 1000)
    if ((dated && delta > 0) || (row.dated && delta < 0)) continue
    // À distance égale, compléter le signal du relais déjà attribué à un
    // ajout pour laisser une autre ligne du journal à l’ajout suivant.
    if (age === nearest && (row.channels === JOURNAL || pairs[index].channels !== JOURNAL)) continue
    nearest = age
    index = i
  }
  if (index >= 0) {
    const opposite = pairs[index]
    const referenceToSave = { ...opposite, channels: opposite.channels | channel,
      ...(dated ? { time, dated } : {}) }
    if (opposite.channels === JOURNAL) {
      // La première livraison fixe la position de cet ajout dans le relais.
      pairs.splice(index, 1)
      pairs.push(referenceToSave)
    } else pairs[index] = referenceToSave
    return { duplicate: true, opposite, referenceToSave }
  }
  const referenceToSave = { social: series, change: event.action, channels: channel, time, dated }
  pairs.push(referenceToSave)
  if (pairs.length > 2000) pairs.shift()
  return { duplicate: false, referenceToSave }
}
