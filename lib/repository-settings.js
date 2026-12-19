// Seuls les champs de projet explicitement reconnus participent au suivi.
// Les compteurs, dates du dernier envoi, droits du lecteur et données de
// configuration privées ne doivent pas entrer dans les empreintes.
import { createHash } from 'node:crypto'
import { memberLogin } from './repository-members.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const flag = v => typeof v === 'boolean'
const optional = v => v === null || typeof v === 'string'
const choices = (...values) => value => values.includes(value)
const topics = v => Array.isArray(v) && v.every(topic => typeof topic === 'string')
const access = choices('disabled', 'private', 'enabled', 'public')
const common = {
  description: ['Description du dépôt', optional],
  default_branch: ['Branche par défaut', optional],
  visibility: ['Visibilité du dépôt', choices('public', 'private', 'internal')],
  archived: ['Archivage du dépôt', flag],
  topics: ['Thèmes du dépôt', topics],
}
const github = {
  ...common,
  homepage: ['Site du dépôt', optional],
  has_issues: ['Activation des tickets', flag],
  has_wiki: ['Activation du wiki', flag],
  has_projects: ['Activation des projets', flag],
  has_discussions: ['Activation des discussions', flag],
  is_template: ['Utilisation comme modèle', flag],
  allow_forking: ['Autorisation des copies du dépôt', flag],
  allow_merge_commit: ['Fusion avec commit de fusion', flag],
  allow_rebase_merge: ['Fusion par rebasage', flag],
  allow_squash_merge: ['Fusion par regroupement des commits', flag],
  allow_auto_merge: ['Fusion automatique', flag],
  delete_branch_on_merge: ['Suppression de la branche après fusion', flag],
  web_commit_signoff_required: ['Attestation des commits sur le Web', flag],
}
const gitlab = {
  ...common,
  issues_access_level: ['Accès aux tickets', access],
  wiki_access_level: ['Accès au wiki', access],
  builds_access_level: ['Accès aux pipelines', access],
  repository_access_level: ['Accès au code', access],
  merge_requests_access_level: ['Accès aux demandes de fusion', access],
  forking_access_level: ['Autorisation des copies du dépôt', access],
  container_registry_access_level: ['Accès au registre de conteneurs', access],
  packages_enabled: ['Activation des paquets', flag],
  merge_method: ['Méthode de fusion', choices('merge', 'rebase_merge', 'ff')],
  squash_option: ['Regroupement des commits', choices('never', 'always', 'default_on', 'default_off')],
  only_allow_merge_if_pipeline_succeeds: ['Réussite du pipeline exigée avant fusion', flag],
  only_allow_merge_if_all_discussions_are_resolved: ['Résolution des discussions exigée avant fusion', flag],
  remove_source_branch_after_merge: ['Suppression de la branche après fusion', flag],
  shared_runners_enabled: ['Exécuteurs partagés', flag],
  auto_devops_enabled: ['Automatisation des déploiements', flag],
}

function fingerprint(target, field, value) {
  const normalized = field === 'topics' ? [...new Set(value)].sort() : value
  return digest([target.provider, target.host, target.projectId, 'settings', field, normalized])
}

function event(target, field, title, correlationKey, source, occurrence, at, sender) {
  const { provider, host, projectId, repo } = target
  return {
    provider, host, projectId, repo, family: 'activity', type: 'settings', resourceId: field,
    title, action: 'updated', url: 'https://' + host + '/' + repo, source, correlationKey,
    id: digest([correlationKey, source, occurrence]), at, receivedAt: at,
    actor: sender?.login == null ? '' : memberLogin(sender.login), bot: sender?.type === 'Bot',
  }
}

// L’identité a déjà été vérifiée. Une omission ne signifie jamais « désactivé ».
// Garder la dernière observation valide de chaque champ, y compris si le compte
// n'a temporairement plus accès à une partie de la réponse.
export function observeSettings(data, { state, gl, now, events }) {
  const fields = Object.entries(gl ? gitlab : github)
  const settings = state.settings ||= {}
  let visible = 0
  for (const [field, [title, valid]] of fields) {
    if (!Object.hasOwn(data, field) || !valid(data[field])) continue
    visible++
    const revision = fingerprint(state, field, data[field])
    const previous = settings[field]
    const changed = previous && previous.revision !== revision
    const change = (previous?.change || 0) + (changed ? 1 : 0)
    if (changed) {
      events.push({ ...event(state, field, title, revision, 'snapshot', change, now),
        observedAfter: previous.at })
    }
    settings[field] = { revision, change, at: now }
  }
  return visible
}

// Une livraison peut contenir plusieurs réglages. Ne jamais recopier l’objet
// changes, le dépôt brut, la description, le site ou l’adresse de l’auteur.
export function githubSettings(target, kind, data, delivery, at, source = 'webhook') {
  const { action, changes, repository, sender } = data
  const fields = new Map()
  if (kind === 'public' || action === 'publicized') fields.set('visibility', 'public')
  else if (action === 'privatized') fields.set('visibility', 'private')
  else if (action === 'archived' || action === 'unarchived') fields.set('archived', action === 'archived')
  else if (action === 'edited' && changes && typeof changes === 'object') {
    for (const [field, [, valid]] of Object.entries(github)) {
      if (!Object.hasOwn(changes, field) || !Object.hasOwn(repository, field)) continue
      const value = repository[field]
      const before = changes[field]?.from
      if (!valid(value) || !valid(before) || fingerprint(target, field, before) === fingerprint(target, field, value)) continue
      fields.set(field, value)
    }
  }
  const updated = Date.parse(repository?.updated_at)
  return Array.from(fields, ([field, value]) => {
    const item = event(target, field, github[field][0], fingerprint(target, field, value), source, delivery, at, sender)
    if (Number.isFinite(updated) && updated <= Date.parse(at)) item.settingAt = new Date(updated).toISOString()
    return item
  })
}

// Une ancienne transition de même destination ne prouve pas un doublon.
// Sans date native probante, ne comparer qu’à la dernière occurrence du champ.
// Un relevé stable plus récent que la livraison ferme aussi la fenêtre.
export function pairSetting(pairs, event, series) {
  const snapshot = event.source === 'snapshot'
  const channel = snapshot ? 4 : event.source === 'webhook' ? 1 : 2
  const key = event.correlationKey
  const dated = event.source === 'event' ? event.at : event.settingAt
  const instant = Date.parse(dated)
  let index = pairs.findLastIndex(row => row.series === series)
  if (Number.isFinite(instant)) {
    const earlier = pairs.findLastIndex(row => row.series === series && row.key === key &&
      Date.parse(row.observedAfter) <= instant && instant <= Date.parse(row.observedAt))
    if (earlier >= 0) index = earlier
  }
  const last = pairs[index]
  const timing = snapshot ? { observedAt: event.at, observedAfter: event.observedAfter }
    : { signalAt: dated || event.receivedAt }
  if (last?.key === key && !(snapshot && Date.parse(last.signalAt) < Date.parse(event.observedAfter)) &&
      !(Number.isFinite(instant) && (instant < Date.parse(last.observedAfter) || instant > Date.parse(last.observedAt)))) {
    if (!(last.channels & channel)) {
      const referenceToSave = { ...last, ...timing, channels: last.channels | channel }
      pairs[index] = referenceToSave
      return { duplicate: true, opposite: last, referenceToSave }
    }
    // GitHub peut annoncer la même mise en visibilité par public et repository.
    if (channel === 1) return { duplicate: true }
  }
  const referenceToSave = { key, series, channels: channel, ...timing }
  pairs.push(referenceToSave)
  if (pairs.length > 2000) pairs.shift()
  return { duplicate: false, referenceToSave }
}
