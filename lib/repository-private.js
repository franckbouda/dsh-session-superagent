// Seules les listes privées du projet prouvent que le compte courant peut
// lire ces événements. Le relais commun et /events n'ont pas ces droits.
export const privateSources = {
  codeAlert: ['code-scanning/alerts', 'Analyse du code'],
  dependencyAlert: ['dependabot/alerts?sort=updated&direction=desc', 'Sécurité des dépendances'],
  secretAlert: ['secret-scanning/alerts?hide_secret=true', 'Détection de secret'],
  vulnerability: ['vulnerabilities', 'Vulnérabilité du projet'],
  audit: ['audit_events?pagination=keyset', 'Journal d’audit du projet'],
}

export const privateSource = key => Object.hasOwn(privateSources, key)
export const privateTypes = gl => gl ? ['vulnerability', 'audit'] : ['codeAlert', 'dependencyAlert', 'secretAlert']

const priorTitles = new Set([
  'Alerte d’analyse du code', 'Alerte sur les dépendances', 'Alerte de vulnérabilité',
  'Alerte de détection de secret', 'Emplacement d’un secret signalé',
])

export function privateKind(kind) {
  return typeof kind === 'string' &&
    /audit|security|vulnerabilit|scanning.?alert|dependabot.?alert|repository.?advisory/i.test(kind)
}

export function restrictedActivity(row) {
  return row?.confidential === true || row?.internal === true || row?.private === true ||
    row?.visibility === 'private' || [row?.type, row?.target_type, row?.action_name, row?.object_kind].some(privateKind)
}

export function legacyAlert(row) {
  return row?.type === 'activity' && (priorTitles.has(row.title) || privateKind(row.action))
}

// Les anciens relais perdaient la visibilité du ticket en normalisant
// le corps GitLab. Une lecture du projet ne suffit pas à la reconstituer.
export const unverifiedGitlabTicket = row => row.provider === 'gitlab' && row.type === 'issue' &&
  (row.projectVisible !== true || restrictedActivity(row))

export const unsafeRelayEvent = row => privateSource(row.type) || legacyAlert(row) || unverifiedGitlabTicket(row) ||
  row.family === 'activity' && (privateKind(row.type) || row.type === 'redacted')

const numeric = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,19}$/.test(String(value))
const instant = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : ''
const labels = {
  open: 'Ouverte', fixed: 'Corrigée', resolved: 'Résolue', confirmed: 'Confirmée',
  dismissed: 'Écartée', detected: 'Détectée', auto_dismissed: 'Écartée automatiquement',
}
const states = {
  codeAlert: ['open', 'dismissed', 'fixed'],
  dependencyAlert: ['open', 'dismissed', 'fixed', 'auto_dismissed'],
  secretAlert: ['open', 'resolved'],
  vulnerability: ['detected', 'confirmed', 'resolved', 'dismissed'],
}

// Aucune interpolation d'un titre, chemin de code, commentaire, nom de
// dépendance, secret, adresse IP, identité ou détail d’audit fourni par l’API.
export function privateRecord(type, row, { state, gl, accountId }) {
  const { host, repo, projectId, permissions } = state
  const id = gl ? row.id : row.number
  if (!numeric(id)) throw new Error('Numéro de signal absent.')
  for (const project of [row.project_id, row.project?.id, row.finding?.project_id, row.repository?.id]) {
    if (project != null && (!numeric(project) || String(project) !== projectId)) throw new Error('Autre projet.')
  }
  if (row.repository?.full_name != null && row.repository.full_name !== repo ||
      row.project?.path_with_namespace != null && row.project.path_with_namespace !== repo) throw new Error('Adresse inattendue.')
  const base = { family: 'activity', type, resourceId: String(id), url: 'https://' + host + '/' + repo,
    title: privateSources[type][1], actor: '', labels: [], mentions: [] }
  if (type === 'audit') {
    if (row.entity_type !== 'Project' || !numeric(row.entity_id) || String(row.entity_id) !== projectId ||
        row.details?.entity_path != null && row.details.entity_path !== repo) throw new Error('Événement d’audit hors projet.')
    const own = numeric(accountId) && numeric(row.author_id) && String(row.author_id) === String(accountId)
    if (!own && !(permissions.accessLevel >= 40)) throw new Error('Périmètre du journal non vérifié.')
    const at = instant(row.created_at)
    if (!at) throw new Error('Date d’audit manquante.')
    return { ...base, at, ownAudit: own, action: 'created' }
  }
  const status = row.state
  if (!states[type].includes(status)) throw new Error('État de sécurité inconnu.')
  const at = instant(row.updated_at) || instant(row.created_at)
  return { ...base, at, status, title: base.title + ' · ' + labels[status] }
}

export function privateAction(event, previous) {
  if (!previous) return 'created'
  if (event.status === previous.status) return 'updated'
  if (event.status === 'fixed' || event.status === 'resolved') return 'resolved'
  if (event.status === 'dismissed' || event.status === 'auto_dismissed') return 'dismissed'
  if (event.status === 'confirmed') return 'confirmed'
  return 'reopened'
}

// Le droit de lecture ne vaut que pour la collecte qui l’a établi. Un
// changement de compte, un quota ou une écriture concurrente peut empêcher
// la confirmation. Préserver les files mais masquer les anciens résultats.
export function suspendPrivateReads(state) {
  if (!state?.streams) return state
  const restricted = Object.keys(privateSources).filter(key => state.streams[key]?.readable)
  if (!restricted.length) return state
  const streams = { ...state.streams }
  for (const key of restricted) streams[key] = { ...streams[key], readable: false }
  return { ...state, streams }
}

// Avant la première association à un compte, aucune liste privée ne peut
// servir de référence. Isoler les anciennes décisions dès le chargement du
// profil, y compris depuis la sauvegarde, sans toucher aux autres sources.
// Cette opération ne reçoit que l'entrée locale fraîchement désérialisée.
export function isolateUnboundAlerts(entry) {
  const account = entry?.forgeAccount
  const journal = entry?.repositoryJournal
  if (!journal || (account?.status === 'verified' && numeric(account.id))) return
  const streams = journal.state?.streams
  if (streams) for (const key of Object.keys(privateSources)) delete streams[key]
  let isolated = false
  for (const key of ['pending', 'decisions', 'inbox']) {
    const rows = journal[key]
    if (!Array.isArray(rows)) continue
    const restricted = row => privateSource(row?.type) || legacyAlert(row)
    const hidden = rows.filter(restricted)
    if (!hidden.length) continue
    isolated = true
    journal[key] = rows.filter(row => !restricted(row))
    // Les alertes sans identité restent sur disque, hors des remises et
    // du panneau. Un changement de compte ne permet pas de les attribuer.
    const archive = journal.unboundAlerts
    if (!archive || typeof archive !== 'object' || Array.isArray(archive)) journal.unboundAlerts = {}
    const previous = journal.unboundAlerts[key]
    journal.unboundAlerts[key] = [...(Array.isArray(previous) ? previous : []), ...hidden].slice(-2000)
  }
  if (isolated) {
    journal.duplicates = 0
    journal.lastReceivedAt = journal.lastNotifiedAt = journal.lastDeliveredAt = null
    journal.pendingSince = journal.pending?.[0]?.at || null
  }
}

export function privateAllowed(row, state) {
  if (legacyAlert(row)) return false
  if (!privateSource(row.type)) return true
  if (state?.streams?.[row.type]?.readable !== true) return false
  return row.type !== 'audit' || row.ownAudit === true || state.permissions?.accessLevel >= 40
}

export const cursorSource = key => key === 'audit' || key === 'dependencyAlert'
const safeCursor = (name, value) => (name === 'cursor' || name === 'after'
  ? /^[a-zA-Z0-9._~+\/=-]{1,1024}$/.test(value) : numeric(value))

// Les paramètres de chaque lien peuvent arriver dans n'importe quel ordre.
// Les virgules d'une adresse ou d'un titre entre guillemets ne séparent
// pas les liens. Seul l'attribut rel désigne la page suivante.
export function paginationLink(link) {
  if (!link) return null
  let address, next
  const tokens = /<([^>]+)>|"(?:[^"\\]|\\.)*"|,|;\s*rel\s*=\s*(?:"([^"]*)"|([^;,\s]+))/gi
  for (const [part, url, quoted, value] of link.matchAll(tokens)) {
    if (url) address = url
    else if (part === ',') address = null
    else if ((quoted || value || '').toLowerCase().split(/\s+/).includes('next')) {
      if (!address || next) throw new Error('Lien de pagination ambigu.')
      next = address
    }
  }
  if (!next && /\bnext\b/i.test(link.replace(/<[^>]*>|"(?:[^"\\]|\\.)*"/g, ''))) {
    throw new Error('Lien de pagination invalide.')
  }
  return next || null
}

// Ne jamais exécuter un lien fourni par la forge. Seul le curseur attendu
// revient dans une requête locale de la même source avec le même projet.
export function privateCursor(key, link, state, current) {
  const next = paginationLink(link)
  if (!next) return null
  const url = new URL(next)
  const { repo, projectId, host } = state
  const audit = key === 'audit'
  const bases = audit ? ['/api/v4/projects/' + repo, '/api/v4/projects/' + projectId]
    : ['/repos/' + repo, '/repositories/' + projectId]
  const suffix = '/' + privateSources[key][0].split('?')[0]
  if (url.protocol !== 'https:' || url.host !== (audit ? host : 'api.github.com') ||
      url.username || url.password || url.hash || !bases.some(base => decodeURIComponent(url.pathname) === base + suffix)) {
    throw new Error('Page hors du projet.')
  }
  const fields = audit ? ['cursor', 'id_before', 'id_after'] : ['after']
  const params = [...url.searchParams].filter(([name]) => fields.includes(name))
  if (params.length !== 1 || !safeCursor(...params[0])) throw new Error('Curseur manquant ou invalide.')
  const value = new URLSearchParams(params).toString()
  if (value === current) throw new Error('Page répétée.')
  return value
}

export function privateQuery(key, cursor) {
  if (!cursor) return ''
  const entries = [...new URLSearchParams(cursor)]
  if (entries.length !== 1) throw new Error('Curseur enregistré invalide.')
  const [name, value] = entries[0]
  if (!(key === 'audit' ? ['cursor', 'id_before', 'id_after'].includes(name) : name === 'after') ||
      !safeCursor(name, value)) throw new Error('Curseur enregistré invalide.')
  return '&' + new URLSearchParams(entries)
}
