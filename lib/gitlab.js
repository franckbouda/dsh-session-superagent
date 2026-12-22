import { createHash } from 'node:crypto'

import { hasSecret } from './redact.js'
import { serverCopy } from './server-copy.js'
import { normalizeSelf } from './pr-watch.js'

// Adaptateur REST v4 de GitLab pour les tickets (#7) et demandes de fusion (#9).
// Le suivi reçoit une forme commune aux forges. Les requêtes gardent le jeton dans PRIVATE-TOKEN,
// sans l’écrire dans les journaux, et signalent les erreurs par des résultats structurés.
// Une liste de tickets publics peut être lisible sans authentification alors que les notes et les étiquettes
// du même projet exigent un jeton. L’accès à la liste seule ne valide donc pas une veille complète.

export const GITLAB_API = 'https://gitlab.com/api/v4'

/**
 * #30 : instances GitLab auto-hébergées.
 *
 * gitlab.com reste l'instance PAR DÉFAUT (aucune régression pour les veilles
 * existantes). Une instance personnalisée est déclarée par l'opérateur dans la
 * configuration du plugin (`gitlabHosts`) ; son jeton vit dans les secrets
 * (`gitlabHostTokens`), jamais dans le dépôt ni dans les journaux.
 *
 * L'identité d'une instance est son AUTHORITY (hôte minuscule, port optionnel) :
 * le chemin n'est pas une identité (limite documentée : l'API doit être servie
 * sous `/api/v4` à la racine de l'origine — GitLab en « relative URL root »
 * n'est pas pris en charge).
 */
export const DEFAULT_GITLAB_HOST = 'gitlab.com'

const GITLAB_HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/

/**
 * Hôte saisi (nom nu, URL, URL avec chemin, port) → identité normalisée, ou ''
 * si la valeur est vide/invalide. Le schéma, le chemin et le userinfo sont
 * écartés ; la casse est normalisée. `git@host:o/r` (scp) est refusé ici —
 * c'est parseGitRemoteUrl (lib/watch.js) qui décompose cette forme.
 */
export function normalizeGitlabHost(input) {
  let s = String(input ?? '').trim().toLowerCase()
  if (!s) return ''
  s = s.replace(/^https?:\/\//, '')
  const slash = s.indexOf('/')
  if (slash >= 0) s = s.slice(0, slash)
  s = s.replace(/\.+$/, '')
  if (!s || !GITLAB_HOST_RE.test(s)) return ''
  return s
}

/** Liste d'hôtes déclarés → identités normalisées, uniques, dans l'ordre (entrées invalides écartées). */
export function normalizeGitlabHostList(input) {
  const list = Array.isArray(input) ? input : (input ? [input] : [])
  const out = []
  const seen = new Set()
  for (const entry of list) {
    const host = normalizeGitlabHost(entry)
    if (host && !seen.has(host)) {
      seen.add(host)
      out.push(host)
    }
  }
  return out
}

/** Host absent ou gitlab.com = forge publique (comportement historique inchangé). */
export function isGitlabDefaultHost(host) {
  const h = normalizeGitlabHost(host)
  return !h || h === DEFAULT_GITLAB_HOST
}

/** Base d'API REST v4 : gitlab.com par défaut, `https://<hôte>/api/v4` sinon. */
export function gitlabApiBase(host = '') {
  const h = normalizeGitlabHost(host)
  if (!h || h === DEFAULT_GITLAB_HOST) return GITLAB_API
  return 'https://' + h + '/api/v4'
}

// Les diagnostics décrivent la cible configurée et le statut du transport.
// Le serveur peut reproduire des données privées dans sa réponse ou son erreur.
export function classifyGitlabFailure({ host = '', repo = '', status = 0, retryAfter = 0, hasToken = false, say = serverCopy() } = {}) {
  const instance = normalizeGitlabHost(host) || DEFAULT_GITLAB_HOST
  const http = Number(status)
  if (!Number.isInteger(http) || http < 100 || http > 599) {
    return { code: 'unreachable', message: say('fr.instance_gitlab_injoignable', instance) }
  }
  if (http === 401) {
    return hasToken
      ? { code: 'auth-rejected', message: say('fr.rejete_jeton_gitlab_http_401_verifiez', instance) }
      : { code: 'auth-missing', message: say('fr.refuse_acces_http_401_aucun_jeton', instance) }
  }
  if (http === 429 || (http === 403 && retryAfter > 0)) {
    return { code: 'ratelimit', message: say('fr.quota_gitlab_instance', instance, http) }
  }
  if (http === 403) return { code: 'auth-forbidden', message: say('fr.jeton_gitlab_pas_les_droits_sur', instance) }
  if (http === 404) {
    const message = /^[\w.-]+(?:\/[\w.-]+)+$/.test(repo)
      ? say('fr.projet_introuvable_sur_verifiez_chemin_groupe', instance, repo)
      : say('fr.ressource_gitlab_introuvable', instance)
    return { code: 'not-found', message }
  }
  const message = http >= 500 ? say('fr.erreur_serveur_gitlab', instance, http) : say('fr.erreur_requete_gitlab', instance, http)
  return { code: 'http', message }
}

// Les réponses fetch utilisent Headers, certains transports fournissent un objet.
function retryDelay(headers) {
  function read(name) {
    if (typeof headers?.get === 'function') return headers.get(name)
    const key = Object.keys(headers || {}).find(k => k.toLowerCase() === name)
    return key ? headers[key] : undefined
  }
  const retry = read('retry-after')
  const delay = /^\d+$/.test(retry) ? Number(retry) : Math.ceil((Date.parse(retry) - Date.now()) / 1000)
  if (Number.isSafeInteger(delay) && delay > 0) return delay
  const remaining = read('ratelimit-remaining') ?? read('x-ratelimit-remaining')
  if (String(remaining) !== '0') return 0
  const reset = read('ratelimit-reset') ?? read('x-ratelimit-reset')
  const seconds = Math.ceil(Number(reset) - Date.now() / 1000)
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 60
}

// Encoder tout le chemin du projet comme un seul segment d’URL, sous-groupes compris.
export function gitlabProjectId(repo) {
  return encodeURIComponent(String(repo || '').trim())
}

// Convertir les états des tickets et des demandes dans le format commun des veilles.
export function normalizeGitlabState(raw) {
  const s = String(raw || '').toLowerCase()
  if (s === 'closed' || s === 'merged' || s === 'locked') return 'closed'
  return 'open'
}

// Adapter un ticket GitLab aux filtres communs. Utiliser le numéro iid visible dans le projet et garder
// l’identifiant global id comme solution de repli. Conserver les étiquettes de portée scope::value,
// les responsables et le compteur de notes. Le suivi déduit la réouverture de l’état précédent.
export function normalizeGitlabItem(raw) {
  const item = raw || {}
  const state = normalizeGitlabState(item.state)
  const labels = Array.isArray(item.labels)
    ? item.labels.map((l) => (typeof l === 'string' ? { name: l } : { name: l && l.name })).filter((l) => l.name)
    : []
  const assignees = (Array.isArray(item.assignees) ? item.assignees : [])
    .map((a) => ({ login: (a && a.username) || '' }))
    .filter((a) => a.login)
  const out = {
    number: String(item.iid ?? item.id ?? ''),
    title: String(item.title || ''),
    body: String(item.description || ''),
    state,
    state_reason: null,
    user: { login: (item.author && item.author.username) || (item.user && item.user.login) || '?' },
    assignees,
    labels,
    html_url: String(item.web_url || ''),
    created_at: item.created_at || null,
    updated_at: item.updated_at || null,
  }
  if (item.user_notes_count !== undefined && item.user_notes_count !== null) out.comments = Number(item.user_notes_count) || 0
  return out
}

// Présenter les tickets les plus récemment modifiés en premier.
export function normalizeGitlabList(issues) {
  const list = []
  // Tolérer les réponses HTTP 200 mal formées dans cette fonction de conversion.
  for (const raw of (Array.isArray(issues) ? issues : [])) list.push(normalizeGitlabItem(raw))
  return list.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
}

// Retourner les données et les en-têtes de pagination uniquement en cas de succès.
// Authentifier avec PRIVATE-TOKEN et limiter les identifiants à l’instance configurée.
export async function request(path, { token, method = 'GET', body = null, fetchImpl = globalThis.fetch, timeoutMs = 20000, say = serverCopy(), host = '', repo = '' } = {}) {
  // #30 : base d'API par instance — gitlab.com par défaut (inchangé), hôte déclaré sinon.
  const url = gitlabApiBase(host) + path
  const init = {
    method,
    redirect: 'error',
    headers: {
      accept: 'application/json',
      ...(token ? { 'private-token': token } : {}),
      ...(body ? { 'content-type': 'application/json; charset=utf-8' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  if (controller) init.signal = controller.signal
  function failure(status, retryAfter = 0) {
    const { code, message } = classifyGitlabFailure({ host, repo, status, retryAfter, hasToken: Boolean(token), say })
    return { ok: false, status, error: message, code, host: normalizeGitlabHost(host) || undefined,
      ...(retryAfter > 0 ? { retryAfter } : {}) }
  }
  try {
    const res = await fetchImpl(url, init)
    if (!res.ok) {
      // Ne pas télécharger le corps pour construire le diagnostic. Un échec
      // d’annulation ne doit pas masquer le statut déjà reçu.
      try { await res.body?.cancel?.() } catch { /* Flux déjà fermé ou verrouillé. */ }
      return failure(res.status, retryDelay(res.headers))
    }
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { return { ok: false, status: res.status, error: say`non-json body` } }
    const headers = {}
    try {
      if (res.headers && typeof res.headers.forEach === 'function') {
        res.headers.forEach((value, key) => { headers[String(key).toLowerCase()] = value })
      } else if (res.headers && typeof res.headers === 'object') {
        for (const [key, value] of Object.entries(res.headers)) headers[String(key).toLowerCase()] = value
      }
    } catch { /* Un double de test peut omettre les en-têtes de pagination. */ }
    return { ok: true, status: res.status, data, headers }
  } catch {
    return failure(0)
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// Lire les tickets ouverts et fermés par mise à jour décroissante. updated_after limite les transferts.
// Suivre x-next-page sur dix pages au plus à partir de firstPage. En cas de suite ou d’erreur
// intermédiaire, truncated prévient l’appelant que le lot ne permet pas de finaliser le curseur.
export async function listGitlabItems({ repo, token = '', host = '', perPage = 20, since = '', firstPage = 1, fetchImpl, say = serverCopy() } = {}) {
  const size = Math.max(1, Math.min(100, Number(perPage) || 20))
  const sinceQ = since ? '&updated_after=' + encodeURIComponent(String(since)) : ''
  const items = []
  const start = Number.isSafeInteger(firstPage) && firstPage > 0 ? firstPage : 1
  const limit = start + 10
  for (let page = start; page < limit; page += 1) {
    const q = 'state=all&order_by=updated_at&sort=desc&per_page=' + size + '&page=' + page + sinceQ
    const res = await request(`/projects/${gitlabProjectId(repo)}/issues?${q}`, { token, host, repo, fetchImpl, say })
    // Une page invalide ne doit jamais être interprétée comme une fin de liste.
    const current = res.headers?.['x-page']
    const pages = res.headers?.['x-total-pages']
    const next = res.headers?.['x-next-page']
    const link = res.headers?.link
    const hasNext = next != null ? Boolean(next)
      : pages ? Number(pages) > page
      : link ? /<[^>]+>;\s*rel="?next"?/i.test(link) : res.data?.length === size
    if (!res.ok || !Array.isArray(res.data) || res.data.length > size || res.data.some(item => !item?.iid && !item?.id)
        || (current && Number(current) !== page)
        || (pages && (!Number.isSafeInteger(Number(pages)) || Number(pages) < 0 ||
          Number(pages) < page && res.data.length || (Number(pages) > page) !== hasNext))
        || (next && Number(next) !== page + 1) || (hasNext && !res.data.length)) {
      const failure = res.ok ? { ok: false, status: res.status, error: 'Page de tickets GitLab invalide.' } : res
      if (page === start) return failure
      return { ok: true, items, truncated: true, failure }
    }
    items.push(...res.data.map((raw) => normalizeGitlabItem(raw)))
    if (!hasNext) return { ok: true, items, truncated: false, lastPage: page }
  }
  return { ok: true, items, truncated: true, nextPage: limit }
}

// Rechercher le commentaire humain le plus récent sur un ticket. Combiner activity_filter=only_comments
// et le contrôle local de system pour les versions qui ignorent le filtre. Les notes d’activité de GitLab
// peuvent décrire une modification du titre ou des responsables sans nouveau commentaire.
export async function fetchGitlabLastComment({ repo, token = '', host = '', item, selfLogin = '', fetchImpl, withStatus = false, say = serverCopy() } = {}) {
  const number = item && item.number != null ? String(item.number) : ''
  if (!number) return withStatus ? { ok: false, status: 0, error: say`number is required` } : null
  const notesPath = `/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(number)}/notes`
  const q = (page) => `?per_page=100&page=${page}&sort=desc&order_by=created_at&activity_filter=only_comments`
  let last = null
  let truncated = false
  for (let page = 1; page <= 5; page += 1) {
    const res = await request(notesPath + q(page), { token, host, repo, fetchImpl, say })
    if (!res.ok || !Array.isArray(res.data)) {
      if (withStatus) return { ok: false, status: res.status, error: res.error || say('fr.liste_des_notes_recue_doit_etre'), code: res.code, host: res.host }
      break
    }
    if (res.data.length === 0) break
    // Avec le tri descendant, la première note non système est le commentaire recherché.
    const human = res.data.find((n) => n && n.system !== true)
    if (human) { last = human; truncated = false; break }
    // Si une page contient uniquement des notes système, continuer sur la page suivante.
    if (res.data.length < 100) break
    const next = res.headers && res.headers['x-next-page']
    if (!next) break // Fin de liste confirmée, sans commentaire humain.
    if (page === 5) truncated = true // La page suivante peut encore contenir une réponse humaine.
  }
  if (!last) return withStatus ? { ok: true, comment: null, truncated } : null
  const login = (last.author && last.author.username) || ''
  const comment = {
    login,
    at: last.created_at || null,
    ...(last.author?.bot === true ? { bot: true } : {}),
    // Ne pas traiter la réponse du compte courant comme une nouvelle demande d’intervention.
    self: Boolean(selfLogin) && login === String(selfLogin),
  }
  return withStatus ? { ok: true, comment, truncated } : comment
}

// Relire les commentaires humains du ticket pour vérifier la livraison d’une réponse.
// Les champs id, body, user.login, user.id et created_at reprennent le contrat de lecture des autres forges.
export async function fetchGitlabItemComments({ repo, token = '', host = '', number, perPage = 100, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, status: 0, error: say`number is required` }
  const notesPath = `/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(id)}/notes`
  const q = (page) => `?per_page=${perPage}&page=${page}&sort=asc&order_by=created_at&activity_filter=only_comments`
  const comments = []
  let truncated = false
  for (let page = 1; page <= 5; page += 1) {
    const res = await request(notesPath + q(page), { token, host, repo, fetchImpl, say })
    if (!res.ok) return { ok: false, status: res.status, error: res.error, code: res.code, host: res.host }
    if (!Array.isArray(res.data)) return { ok: false, status: res.status, error: say('fr.liste_des_notes_recue_doit_etre') }
    for (const n of res.data) {
      if (!n || n.system === true) continue
      comments.push({
        id: n.id,
        body: String(n.body || ''),
        user: { login: n.author?.username || '', ...(n.author?.id != null ? { id: n.author.id } : {}) },
        created_at: n.created_at || null,
      })
    }
    if (res.data.length < perPage) return { ok: true, comments, truncated: false }
    if (page === 5) {
      truncated = true
      const next = await request(notesPath + q(6), { token, host, repo, fetchImpl, say })
      if (!next.ok || !Array.isArray(next.data)) return { ok: false, status: next.status, error: next.error || say('fr.liste_des_notes_recue_doit_etre') }
      truncated = next.data.length > 0
    }
  }
  return { ok: true, comments, truncated }
}

// Une note publiée ne doit pas déclencher une autre opération sur le ticket.
// La longueur de la note de suivi est indépendante de la limite de l’outil gitlab.
export const GITLAB_COMMENT_REFUSED = 'Utilisez un commentaire GitLab sans secret ni ligne commençant par une barre oblique.'
export function isSafeGitlabComment(body) {
  return typeof body === 'string' && body.trim().length > 0 && !hasSecret(body) && !/^[^\S\r\n\u2028\u2029]*\//m.test(body)
}

export async function addGitlabComment({ repo, token = '', host = '', number, body, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, error: say`number is required` }
  if (!isSafeGitlabComment(body)) return { ok: false, error: GITLAB_COMMENT_REFUSED }
  return request(`/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(id)}/notes`, {
    token, host, repo, method: 'POST', body: { body: String(body || '') }, fetchImpl, say,
  })
}

export function gitlabLabelWriteError(label) {
  // GitLab interprète add_labels comme une liste. Ne pas modifier le nom
  // enregistré pour les veilles existantes, même si l’envoi est bloqué.
  if (String(label).includes(',') || hasSecret(label)) {
    return 'Choisissez une seule étiquette GitLab, sans virgule ni secret.'
  }
  return null
}

// Ajouter l’étiquette à l’aide de PUT et add_labels (#26). Le champ labels remplacerait la liste entière.
// La route POST .../issues/:iid/labels renvoie 404. Les tests de contrat contrôlent la méthode,
// le chemin du projet encodé et le corps de la requête.
export async function addGitlabLabel({ repo, token = '', host = '', number, label, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  const name = String(label || '').trim()
  if (!id) return { ok: false, error: say`number is required` }
  if (!name) return { ok: false, error: say`label is required` }
  const error = gitlabLabelWriteError(name)
  if (error) return { ok: false, error }
  return request(`/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(id)}`, {
    token, host, repo, method: 'PUT', body: { add_labels: name }, fetchImpl, say,
  })
}

// Identifier le compte du jeton pour le diagnostic.
export async function gitlabWhoami({ token = '', host = '', fetchImpl, say = serverCopy() } = {}) {
  return request('/user', { token, host, fetchImpl, say })
}

// Vérifier l’accès en lecture au projet.
export async function gitlabRepo({ repo, token = '', host = '', fetchImpl, say = serverCopy() } = {}) {
  return request(`/projects/${gitlabProjectId(repo)}`, { token, host, repo, fetchImpl, say })
}

// Adapter les attributs du projet à repoAccess. Distinguer sa visibilité, son projet d’origine,
// l’archivage, le suivi des tickets et les permissions héritées du groupe ou accordées sur le projet.
// Si les permissions sont absentes, préserver l’état inconnu pour ne pas affirmer un accès en lecture seule.
export function mapGitlabRepoAccess(repo, info = {}) {
  const perms = info.permissions && typeof info.permissions === 'object' ? info.permissions : null
  const levelOf = (p) => {
    const al = p && Number(p.access_level)
    return Number.isFinite(al) ? al : null
  }
  let push = null
  if (perms) {
    const levels = [levelOf(perms.project_access), levelOf(perms.group_access)].filter((x) => x !== null)
    if (levels.length > 0) push = Math.max(...levels) >= 30
  }
  return {
    repo,
    push,
    private: info.visibility === 'private',
    fork: Boolean(info.forked_from_project),
    hasIssues: info.issues_enabled !== false,
    archived: info.archived === true,
    disabled: false,
    parent: (info.forked_from_project && info.forked_from_project.path_with_namespace) || null,
    checkedAt: new Date().toISOString(),
  }
}

// Relire le ticket après l’écriture afin de renvoyer le curseur effectif.
export async function getGitlabItem({ repo, projectId, number, token = '', host = '', fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, error: say`number is required` }
  const res = await request(`/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(id)}`, { token, host, repo, fetchImpl, say })
  if (!res.ok) return { ok: false, status: res.status, error: res.error }
  const item = res.data
  if (!Number.isSafeInteger(item?.iid) || item.iid < 1 || String(item.iid) !== id ||
      (projectId != null && (!Number.isSafeInteger(item.project_id) || String(item.project_id) !== String(projectId)))) {
    return { ok: false, error: 'Le ticket relu sur GitLab ne confirme pas le numéro et le projet attendus.' }
  }
  return { ok: true, item: normalizeGitlabItem(item) }
}

// Le deux-points simple est autorisé par GitLab. L’étiquette du fork est donc commune avec GitHub.
export const DEFAULT_ACK_LABEL_GITLAB = 'SuperAgent:traité'

// Accepter les espaces internes et les étiquettes de portée de la forme scope::valeur.
// Rejeter les noms vides et les caractères de contrôle.
export function isValidGitlabLabel(name) {
  const s = String(name || '').trim()
  if (!s) return false
  return !/[\u0000-\u001f\u007f]/.test(s)
}

// Élaguer les espaces aux extrémités. Proposer le nom par défaut en cas de saisie invalide.
export function suggestGitlabLabel(name) {
  const fixed = String(name || '').trim()
  return isValidGitlabLabel(fixed) ? fixed : DEFAULT_ACK_LABEL_GITLAB
}

// Limiter à 5 000 étiquettes par lecture. Une page qui annonce une suite au plafond ne permet pas
// à l’acquittement de conclure à l’absence d’une étiquette (#37).
const GITLAB_LABEL_MAX_PAGES = 50

// Suivre x-next-page jusqu’à la fin de la liste. Une erreur de requête est conservée dans lastError.
// Si complete vaut false sans erreur, la lecture a atteint son plafond.
async function listGitlabAllLabels({ repo, token, host, fetchImpl, say }) {
  const items = []
  let lastError = null
  let complete = false
  let pages = 0
  for (let page = 1; page <= GITLAB_LABEL_MAX_PAGES; page += 1) {
    pages = page
    const res = await request(`/projects/${gitlabProjectId(repo)}/labels?per_page=100&page=${page}`, { token, host, repo, fetchImpl, say })
    if (!res.ok) { lastError = res; break }
    const pageItems = Array.isArray(res.data) ? res.data : []
    items.push(...pageItems)
    const next = res.headers && res.headers['x-next-page']
    if (!next || pageItems.length === 0) { complete = true; break }
  }
  return { items, complete, pages, lastError }
}

// Créer une étiquette uniquement après avoir confirmé son absence sur toutes les pages (#37).
// Distinguer une liste inaccessible (list-failed) d’une lecture incomplète (list-incomplete).
// Une création concurrente se traduit par 409 et vaut succès. La couleur par défaut est #ededed.
export async function ensureGitlabLabel({ repo, token = '', host = '', label, color = '#ededed', fetchImpl, say = serverCopy() } = {}) {
  const name = String(label || '').trim()
  if (!name) return { ok: false, error: say`label is required` }
  const error = gitlabLabelWriteError(name)
  if (error) return { ok: false, error }
  if (!isValidGitlabLabel(name)) {
    return {
      ok: false,
      reason: 'invalid-name',
      error: say('fr.nom_etiquette_gitlab_doit_contenir_moins'),
      suggestion: suggestGitlabLabel(name),
    }
  }
  const listing = await listGitlabAllLabels({ repo, token, host, fetchImpl, say })
  if (listing.lastError) {
    // Les erreurs classées indiquent déjà le statut HTTP et l’instance.
    return {
      ok: false,
      reason: 'list-failed',
      status: listing.lastError.status,
      ...(listing.lastError.code ? { code: listing.lastError.code } : {}),
      error: listing.lastError.code
        ? String(listing.lastError.error)
        : say('fr.lecture_des_etiquettes_existantes_impossible_http', listing.lastError.status || '?', String(listing.lastError.error || '').slice(0, 120)),
    }
  }
  if (!listing.complete) {
    return {
      ok: false,
      reason: 'list-incomplete',
      pages: listing.pages,
      labels: listing.items.length,
      error: `Liste des étiquettes incomplète après ${listing.pages} pages. Aucune étiquette créée. Réessayez plus tard.`,
    }
  }
  const names = listing.items.map((item) => String(item && item.name || ''))
  if (names.includes(name)) return { ok: true, created: false, reason: 'already-exists' }
  const created = await request(`/projects/${gitlabProjectId(repo)}/labels`, { token, host, repo, method: 'POST', body: { name, color }, fetchImpl, say })
  if (created.ok) return { ok: true, created: true, reason: 'created' }
  // Un autre client a créé l’étiquette entre la lecture et l’écriture.
  if (created.status === 409) return { ok: true, created: false, reason: 'already-exists' }
  return { ok: false, status: created.status, error: created.error, reason: 'create-failed' }
}

// Le diagnostic lit toutes les pages accessibles avec le jeton de l’instance.
// Signaler une liste incomplète avec truncated pour éviter un faux diagnostic d’étiquette absente.
export async function gitlabLabels({ repo, token = '', host = '', fetchImpl, say = serverCopy() } = {}) {
  const listing = await listGitlabAllLabels({ repo, token, host, fetchImpl, say })
  if (listing.lastError) return listing.lastError
  return { ok: true, data: listing.items, truncated: !listing.complete, pages: listing.pages }
}

// Comparer les noms en respectant la casse.
export function gitlabHasLabel(list, name) {
  const target = String(name || '')
  if (!target) return false
  return (Array.isArray(list) ? list : []).some((item) => String(item && item.name) === target)
}

// Le modèle des demandes de fusion est partagé avec pollPrOnce et listGiteePrs.

// Charger les demandes ouvertes, éventuellement filtrées par auteur. Résoudre le projet source pour
// identifier les forks (#25). Conserver le SHA sans attribuer le dernier commit à l’auteur de la demande.
// Sans auteur de commit fiable, foreignCommit s’abstient de signaler un changement externe.
// Le réveil peut ajouter les statuts de fusion et de pipeline fournis par GitLab.
export async function listGitlabMrPs({ repo, token = '', host = '', author = '', perPage = 100, firstPage = 1, maxPages = 10, fetchImpl, say = serverCopy() } = {}) {
  const size = Math.max(1, Math.min(100, Number(perPage) || 100))
  const authorQ = String(author || '').trim() ? '&author_username=' + encodeURIComponent(String(author || '').trim()) : ''
  const prs = []
  let truncated = false
  const start = Number.isSafeInteger(firstPage) && firstPage > 0 ? firstPage : 1
  const limit = start + Math.max(1, Math.min(10, Math.trunc(maxPages) || 10))
  const identifiers = new Set()
  let total
  let pages = 0
  let sourceQuota
  // Le dépôt surveillé est la destination. Résoudre chaque source_project_id au plus une fois par cycle.
  const baseRepoFromArg = String(repo || '').trim() || null
  const sourcePathCache = new Map()
  const resolveSourcePath = async (projectId) => {
    if (sourcePathCache.has(projectId)) return sourcePathCache.get(projectId)
    const res = await request('/projects/' + encodeURIComponent(String(projectId)), { token, host, fetchImpl, say })
    if (res.code === 'ratelimit') sourceQuota = res
    const path = res.ok && typeof res.data?.path_with_namespace === 'string'
      ? res.data.path_with_namespace.trim() || null
      : null
    // #100 : l'impossibilité temporaire de classer un fork rend le cycle incomplet.
    if (!path && (res.ok || res.status < 300 || res.status === 408 || res.status === 429 || res.status >= 500)) {
      truncated = true
    }
    sourcePathCache.set(projectId, path)
    return path
  }
  // Classer par création pour éviter de déplacer la MR à chaque nouveau commentaire.
  for (let page = start; page < limit; page += 1) {
    const q = 'state=opened&order_by=created_at&sort=asc&per_page=' + size + '&page=' + page + authorQ
    const res = await request('/projects/' + gitlabProjectId(repo) + '/merge_requests?' + q, { token, host, repo, fetchImpl, say })
    if (!res.ok) return res
    const wait = retryDelay(res.headers)
    if (wait) return { ok: false, code: 'ratelimit', retryAfter: wait, status: res.status }
    if (!Array.isArray(res.data) || res.data.length > size) {
      if (page === start) return { ok: false, status: res.status, error: say('fr.liste_des_pull_requests_recue_doit') }
      return { ok: true, prs: [], truncated: true }
    }
    pages++
    const next = res.headers['x-next-page']
    const count = res.headers['x-total']
    const pageCount = res.headers['x-total-pages']
    const link = res.headers.link
    // Utiliser les indications de suite, jamais l'URL distante elle-même.
    const hasNext = next != null ? Boolean(next)
      : pageCount ? Number(pageCount) > page
      : link ? /<[^>]+>;\s*rel="?next"?/i.test(link) : res.data.length === size
    if (count) {
      if (!Number.isSafeInteger(Number(count)) || (total !== undefined && total !== Number(count))) truncated = true
      total = Number(count)
    }
    if ((next && Number(next) !== page + 1) || (hasNext && !res.data.length)
      || (res.headers['x-page'] && Number(res.headers['x-page']) !== page)
      || (pageCount && (!Number.isSafeInteger(Number(pageCount)) || Number(pageCount) < 0
        || (Number(pageCount) < page && res.data.length) || (Number(pageCount) > page) !== hasNext))) truncated = true
    if (truncated) break
    for (const item of res.data) {
      const iid = item?.iid
      const number = typeof iid === 'number' || typeof iid === 'string' ? Number(iid) : NaN
      if (!Number.isSafeInteger(number) || number <= 0 || identifiers.has(number)) {
        truncated = true
        continue
      }
      identifiers.add(number)
      const source = item.source_project && typeof item.source_project === 'object' ? item.source_project : {}
      const target = item.target_project && typeof item.target_project === 'object' ? item.target_project : {}
      const pipeline = item.head_pipeline && typeof item.head_pipeline === 'object' ? item.head_pipeline
        : item.pipeline && typeof item.pipeline === 'object' ? item.pipeline : null
      // Accepter les projets intégrés à la réponse historique, puis les identifiants de source et de destination.
      let headRepo = source.path_with_namespace ? String(source.path_with_namespace) : null
      let baseRepo = target.path_with_namespace ? String(target.path_with_namespace) : null
      if (!item.source_project && !item.target_project) {
        const sourceId = Number(item.source_project_id)
        const targetId = Number(item.target_project_id)
        if (Number.isFinite(sourceId) && Number.isFinite(targetId) && sourceId !== targetId) {
          const resolved = await resolveSourcePath(sourceId)
          if (sourceQuota) return sourceQuota
          if (resolved) {
            headRepo = resolved
            baseRepo = baseRepoFromArg
          }
          // Source illisible : ne pas traiter le MR comme un fork résolu.
        }
        // Des identifiants identiques ou manquants ne justifient aucune requête supplémentaire.
      }
      prs.push({
        number,
        title: String(item.title || ''),
        // Les anciennes versions utilisent work_in_progress pour signaler un brouillon.
        draft: item.draft === true || item.work_in_progress === true,
        headRepo,
        baseRepo,
        headLogin: item.author && item.author.username ? String(item.author.username) : null,
        headRef: item.source_branch ? String(item.source_branch) : null,
        headAuthor: '', // L’auteur du dernier commit reste inconnu.
        headOid: item.sha ? String(item.sha) : '',
        mergeStatus: item.detailed_merge_status || item.merge_status ? String(item.detailed_merge_status || item.merge_status) : null,
        pipelineStatus: pipeline && pipeline.status ? String(pipeline.status) : null,
      })
    }
    if (truncated) break
    if (!hasNext) {
      if (total !== undefined && total !== (start - 1) * size + prs.length) truncated = true
      break
    }
    if (page + 1 === limit) return { ok: true, prs, truncated: true, pages, nextPage: limit }
  }
  return { ok: true, prs, truncated, pages }
}

/**
 * #40 : pipeline d'UNE MR via son détail (GET /projects/:id/merge_requests/:iid).
 *
 * La liste GitLab omet parfois `pipeline`/`head_pipeline` (constat échantillon
 * public GitLab.com) — le détail les porte toujours. Les trois états sont rendus
 * distincts par le texte de réveil :
 *   - `{ ok: true, pipelineStatus: 'success', noPipeline: false }` — état connu ;
 *   - `{ ok: true, pipelineStatus: null, noPipeline: true }` — détail obtenu,
 *     aucun pipeline (GitLab rend head_pipeline/pipeline à null) ;
 *   - `{ ok: false, pipelineStatus: null, noPipeline: false }` — détail illisible
 *     (404/403/réseau/réponse invalide) → « inconnu ».
 *
 * Appelés uniquement pour les MR qui vont produire un réveil (flux de réveil,
 * budget limité) — jamais pour toute la liste : « contrôler le nombre d'appels ».
 */
export async function fetchGitlabMrPipeline({ repo, token = '', host = '', number, fetchImpl, say = serverCopy() } = {}) {
  const iid = Number(number)
  if (!Number.isFinite(iid) || iid <= 0) return { ok: false, pipelineStatus: null, noPipeline: false }
  const res = await request('/projects/' + gitlabProjectId(repo) + '/merge_requests/' + iid, { token, host, repo, fetchImpl, say })
  if (!res.ok || !res.data || typeof res.data !== 'object') return { ok: false, pipelineStatus: null, noPipeline: false }
  const pipeline = res.data.head_pipeline && typeof res.data.head_pipeline === 'object' ? res.data.head_pipeline
    : res.data.pipeline && typeof res.data.pipeline === 'object' ? res.data.pipeline : null
  if (pipeline && pipeline.status) return { ok: true, pipelineStatus: String(pipeline.status), noPipeline: false }
  // Détail obtenu sans objet pipeline : un détail MR valide porte head_pipeline/pipeline
  // à null — « sans pipeline » est confirmé. Réponse sans identité de MR → inconnu.
  const validMr = res.data.iid != null || res.data.id != null
  return { ok: validMr, pipelineStatus: null, noPipeline: validMr }
}

// Convertir les notes de merge_requests en commentaires de revue, après exclusion des notes système.
// Lire les notes les plus récentes dès la première page (#117). Avec un tri ascendant, une discussion
// de plus de 1 000 notes pouvait masquer indéfiniment le dernier commentaire. pickNewComments filtre
// par identifiant et le curseur retient le maximum, indépendamment de l’ordre.
export async function fetchGitlabMrComments({ repo, token = '', host = '', number, perPage = 100, pageNumber, oldestFirst = false, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, status: 0, error: say`number is required` }
  const size = Math.max(1, Math.min(100, Number(perPage) || 100))
  const notesPath = '/projects/' + gitlabProjectId(repo) + '/merge_requests/' + encodeURIComponent(id) + '/notes'
  const comments = []
  let truncated = false
  let endId = 0
  // Le sondage lit une page précise pour remonter au premier commentaire non livré.
  // Les autres appels gardent les dix pages récentes, en particulier pour un acquittement.
  const single = Number.isSafeInteger(pageNumber) && pageNumber > 0
  const first = single ? pageNumber : 1
  for (let page = first; page <= (single ? first : 10); page += 1) {
    const q = '?per_page=' + size + '&page=' + page + '&sort=' + (oldestFirst ? 'asc' : 'desc') + '&order_by=created_at&activity_filter=only_comments'
    const res = await request(notesPath + q, { token, host, repo, fetchImpl, say })
    if (!res.ok) return res
    const wait = retryDelay(res.headers)
    if (wait) return { ok: false, code: 'ratelimit', retryAfter: wait, status: res.status }
    if (!Array.isArray(res.data)) return { ok: false, status: res.status, error: say('fr.liste_des_commentaires_doit_etre_tableau') }
    for (const n of res.data) {
      if (oldestFirst && (!Number.isSafeInteger(Number(n?.id)) || Number(n.id) <= 0)) {
        return { ok: false, status: res.status, error: say('fr.impossible_lire_les_commentaires_demande_fusion') }
      }
      // Les notes système ne sont pas livrées, mais elles occupent une place sur la page.
      if (oldestFirst) endId = Number(n.id)
      if (!n || n.system === true) continue
      const commentId = n.id != null ? Number(n.id) : NaN
      if (!Number.isFinite(commentId)) continue
      comments.push({
        id: commentId,
        // Un compte supprimé laisse author à null. Conserver une chaîne pour respecter le contrat commun.
        author: n.author && n.author.username ? String(n.author.username) : '',
        body: String(n.body || ''),
        createdAt: n.created_at ? String(n.created_at) : '',
      })
    }
    if (res.data.length < size) break
    if (single || page === 10) truncated = true
  }
  return { ok: true, comments, truncated, ...(oldestFirst ? { endId } : {}) }
}

/**
 * #33 : identités AUTEUR des approbateurs courants (pseudos normalisés, triés, dédupliqués).
 *
 * Le endpoint approvals ne renvoie ni id de revue ni horodatage — seulement la liste
 * actuelle des approbateurs (`approved_by[].user`). L'ancien watermark synthétisait un
 * `id` égal au NOMBRE d'approbations : deux approbateurs distincts à nombre constant
 * (alice → bob) étaient invisibles, et l'arrivée d'un nouvel approbateur ré-annonçait
 * les anciens (toutes les entrées partageaient le même id synthétique). La détection
 * se fait désormais par identité : ces clés comparées à l'ensemble vu (ligne obs)
 * produisent le delta. `id: count` reste uniquement pour la compatibilité du champ
 * reviewId du curseur existant (aucune migration de curseur).
 */
export function gitlabApproverKeys(approvals) {
  const keys = new Set()
  for (const entry of Array.isArray(approvals) ? approvals : []) {
    const who = normalizeSelf(entry && entry.author)
    if (who) keys.add(who)
  }
  return [...keys].sort()
}

/**
 * #33 : delta — approvals courantes dont l'auteur n'est pas dans l'ensemble vu.
 *
 * Un auteur jamais vu présent deux fois dans la liste (second enregistrement pour le
 * même auteur) ne produit qu'une entrée : pas de doublon dans le réveil. Les entrées
 * sans auteur identifiable sont ignorées (le filtre aval « author !== me » les excluait
 * de toute façon — jamais « nouvelles »).
 */
export function pickNewApprovals(approvals, seenKeys) {
  const seen = new Set((Array.isArray(seenKeys) ? seenKeys : []).map(normalizeSelf).filter(Boolean))
  const emitted = new Set()
  const out = []
  for (const entry of Array.isArray(approvals) ? approvals : []) {
    const who = normalizeSelf(entry && entry.author)
    if (!who || seen.has(who) || emitted.has(who)) continue
    emitted.add(who)
    out.push(entry)
  }
  return out
}

/**
 * #33 : empreinte courte (12 hex) de l'ensemble d'auteurs — 4e segment optionnel du
 * curseur PR GitLab (`p1:<commentaire>:<revue>:<sha>:<empreinte>`).
 *
 * Une rotation d'approbateurs à nombre constant doit changer le curseur : sinon la
 * salle de décision voit « même cursor » et tombe dans retry/exhausted/handled — le
 * même piège que celui déjà corrigé pour les chaînes review/commit dans le curseur
 * (voir l'en-tête de pr-watch.js). Ensemble vide → chaîne vide (pas de segment :
 * format 3 segments historique).
 */
export function gitlabApproverFp(keys) {
  const list = [...new Set((Array.isArray(keys) ? keys : []).map(normalizeSelf).filter(Boolean))].sort()
  if (list.length === 0) return ''
  return createHash('sha256').update(JSON.stringify(list)).digest('hex').slice(0, 12)
}

// La réponse approvals expose approved_by sans identifiant de revue ni date. Conserver le nombre
// d’approbateurs dans reviewId pour les curseurs historiques. Depuis #33, la détection compare les identités
// des approbateurs et n’enregistre les nouveaux auteurs qu’après livraison réussie. Le retrait d’une approbation
// ou sa répétition par le même compte ne crée pas d’événement. Ce point d’accès demande un jeton.
export async function fetchGitlabMrApprovals({ repo, token = '', host = '', number, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, status: 0, error: say`number is required` }
  const res = await request('/projects/' + gitlabProjectId(repo) + '/merge_requests/' + encodeURIComponent(id) + '/approvals', { token, host, repo, fetchImpl, say })
  if (!res.ok) return { ok: false, status: res.status, error: res.error }
  const data = res.data && typeof res.data === 'object' ? res.data : {}
  const approvedBy = Array.isArray(data.approved_by) ? data.approved_by : []
  const count = approvedBy.length
  const approvals = approvedBy.map((entry) => {
    const user = entry && entry.user && typeof entry.user === 'object' ? entry.user : {}
    return {
      id: count,
      author: user.username ? String(user.username) : '',
      state: 'APPROVED',
      // Sans date d’approbation fournie par GitLab, omettre la ligne d’horodatage du réveil.
      submittedAt: '',
      inlineCount: 0,
    }
  })
  return { ok: true, approvals }
}
