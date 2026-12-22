import { serverCopy } from './server-copy.js'

// Adaptateur REST v5 de Gitee. Les réponses sont converties ici pour partager les filtres,
// le suivi et les réveils avec GitHub. Les erreurs réseau restent structurées et le jeton
// d’accès doit rester hors des journaux.

export const GITEE_API = 'https://gitee.com/api/v5'

// Convertir les états Gitee vers les états communs aux forges.
export function normalizeGiteeState(raw) {
  const s = String(raw || '').toLowerCase()
  // Une demande fusionnée ou rejetée est close. Les tickets résolus ou rejetés le sont aussi.
  // Sans ces cas, chaque cycle pourrait annoncer à nouveau un élément déjà traité.
  if (s === 'closed' || s === 'rejected' || s === 'merged' || s === 'resolved') return 'closed'
  return 'open'
}

// Donner aux tickets et demandes de fusion la structure consommée par les filtres et le suivi.
export function normalizeGiteeItem(raw, { kind = 'issue' } = {}) {
  const item = raw || {}
  const isPr = kind === 'pull' || Boolean(item.pull_request) || Array.isArray(item.head)
  // Gitee expose aussi issue_state. Tenir compte de la clôture indiquée par l’un ou l’autre champ.
  const state = normalizeGiteeState(item.state === 'closed' || item.state === 'merged' ? item.state : (item.issue_state || item.state))
  const labels = Array.isArray(item.labels)
    ? item.labels.map((l) => (typeof l === 'string' ? { name: l } : { name: l && l.name })).filter((l) => l.name)
    : []
  const out = {
    // Un ticket peut porter le numéro IKSQJH et une demande de fusion le numéro 14.
    // Garder la valeur d’origine pour dédupliquer et acquitter le bon élément.
    number: item.number === 0 || item.number ? String(item.number) : String(item.id || ''),
    title: String(item.title || ''),
    body: String(item.body || ''),
    state,
    // Signaler le rejet comme une clôture sans suite et conserver l’indication de réouverture.
    state_reason: String(item.state_reason || (String(item.state || '').toLowerCase() === 'reopened' ? 'reopened' : '')) || null,
    user: { login: (item.user && item.user.login) || (item.assignee && item.assignee.login) || '?' },
    assignees: item.assignee ? [{ login: item.assignee.login }] : [],
    labels,
    html_url: String(item.html_url || ''),
    created_at: item.created_at || null,
    updated_at: item.updated_at || null,
  }
  // Le compteur de commentaires alimente la priorité des éléments en attente.
  if (item.comments !== undefined && item.comments !== null) out.comments = Number(item.comments) || 0
  if (isPr) {
    out.pull_request = { url: out.html_url }
    out.draft = String(item.state || '').toLowerCase() === 'draft'
  }
  return out
}

export function normalizeGiteeList(issues, pulls) {
  const list = []
  // Un corps de réponse 200 mal formé ne doit pas provoquer d’exception dans cette conversion.
  for (const raw of (Array.isArray(issues) ? issues : [])) list.push(normalizeGiteeItem(raw, { kind: 'issue' }))
  for (const raw of (Array.isArray(pulls) ? pulls : [])) list.push(normalizeGiteeItem(raw, { kind: 'pull' }))
  return list.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
}

// Résultat de requête uniforme. Conserver les erreurs dans les champs status et error.
async function request(path, { token, method = 'GET', body = null, fetchImpl = globalThis.fetch, timeoutMs = 20000, say = serverCopy() } = {}) {
  const url = GITEE_API + path + (token && method === 'GET' ? '' : '')
  const init = {
    method,
    headers: {
      accept: 'application/json',
      ...(token ? { authorization: 'token ' + token } : {}),
      ...(body ? { 'content-type': 'application/json; charset=utf-8' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  if (controller) init.signal = controller.signal
  try {
    const res = await fetchImpl(url, init)
    const text = await res.text()
    if (!res.ok) {
      // Gitee distingue le quota dépassé (429) des refus d’authentification ou de droits (401 et 403).
      return { ok: false, status: res.status, error: String(text || '').slice(0, 240) }
    }
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { return { ok: false, status: res.status, error: say`non-json body` } }
    return { ok: true, status: res.status, data }
  } catch (error) {
    return { ok: false, status: 0, error: String((error && error.message) || error).slice(0, 200) }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// Les tickets et demandes de fusion sont deux listes paginées, accessibles sans jeton sur certains dépôts publics.
// Lire chaque liste jusqu’à la fin ou à maxPages. En cas d’échec intermédiaire, truncated signale au suivi
// de conserver son curseur et de reprendre la lecture au cycle suivant (#101).
export async function listGiteeItems({ repo, token = '', perPage = 20, since = '', fetchImpl, say = serverCopy(), maxPages = 5 } = {}) {
  // Les deux listes acceptent since. Cette borne réduit les transferts en l’absence de requête conditionnelle ETag.
  const sinceQ = since ? '&since=' + encodeURIComponent(String(since)) : ''
  const size = Math.max(1, Math.min(100, Number(perPage) || 20))
  const baseQ = 'state=all&sort=updated&direction=desc&per_page=' + size + sinceQ
  const cap = Math.max(1, Math.min(20, Number(maxPages) || 5))

  // #101 : parcourt UNE liste (issues ou pulls) page après page jusqu'à une page non
  // pleine (dernière) ou la borne `cap`. Échec d'une page → `failed` + `truncated`.
  const loadList = async (endpoint) => {
    const items = []
    let truncated = false
    let failed = null
    for (let page = 1; page <= cap; page += 1) {
      const res = await request(`/repos/${repo}/${endpoint}?${baseQ}&page=${page}`, { token, fetchImpl, say })
      if (!res.ok) {
        failed = res
        truncated = true
        break
      }
      const data = Array.isArray(res.data) ? res.data : []
      items.push(...data)
      if (data.length < size) break // dernière page atteinte : plus rien au-delà
      if (page === cap) truncated = true // borne atteinte avec page pleine : il y a peut-être plus
    }
    return { items, truncated, failed }
  }

  const [issues, pulls] = await Promise.all([loadList('issues'), loadList('pulls')])
  if (issues.failed && pulls.failed) {
    return { ok: false, status: issues.failed.status || pulls.failed.status, error: issues.failed.error || pulls.failed.error }
  }
  return {
    ok: true,
    items: normalizeGiteeList(issues.items, pulls.items),
    // Si une seule liste répond, signaler la lecture partielle pour éviter de présenter l’autre comme vide.
    partial: issues.failed ? 'issues' : pulls.failed ? 'pulls' : null,
    truncated: issues.truncated || pulls.truncated,
  }
}

// Retrouver l’auteur et la date du dernier commentaire pour le réveil.
export async function fetchGiteeLastComment({ repo, token = '', item, selfLogin = '', fetchImpl, withStatus = false, say = serverCopy() } = {}) {
  // Conserver le numéro alphanumérique du ticket ou numérique de la demande dans l’URL.
  const number = item && item.number != null ? String(item.number) : ''
  if (!number) return withStatus ? { ok: false, status: 0, error: say`number is required` } : null
  const kind = item && item.pull_request ? 'pulls' : 'issues'
  // Gitee renvoie ici les commentaires par ordre de création croissant et ignore les paramètres de tri GitHub.
  // Lire le dernier élément de la dernière page. Avec per_page=1, on ne verrait que le plus ancien.
  let last = null
  let truncated = false
  for (let page = 1; page <= 5; page += 1) {
    const res = await request(`/repos/${repo}/${kind}/${number}/comments?per_page=100&page=${page}`, { token, fetchImpl, say })
    // L’affichage peut omettre un commentaire indisponible. Le mode onlyNewComments demande withStatus
    // pour distinguer une erreur d’une liste vide et ne pas avancer le curseur à tort.
    if (!res.ok || !Array.isArray(res.data)) {
      if (withStatus) return { ok: false, status: res.status, error: res.error || say('fr.liste_des_commentaires_doit_etre_tableau') }
      break
    }
    if (res.data.length === 0) break
    last = res.data[res.data.length - 1]
    if (res.data.length < 100) break
    // En mode strict, demander une sixième page si la cinquième est pleine. Une réponse vide confirme
    // exactement 500 commentaires. Pour un simple affichage, s’arrêter à cinq pages.
    if (page === 5) {
      truncated = true
      if (withStatus) {
        const next = await request(`/repos/${repo}/${kind}/${number}/comments?per_page=100&page=6`, { token, fetchImpl, say })
        if (!next.ok || !Array.isArray(next.data)) return { ok: false, status: next.status, error: next.error || say('fr.liste_des_commentaires_doit_etre_tableau') }
        truncated = next.data.length > 0
      }
    }
  }
  if (!last) return withStatus ? { ok: true, comment: null } : null
  const login = (last.user && last.user.login) || ''
  const comment = {
    login,
    at: last.created_at || null,
    // Éviter de réveiller l’auteur pour sa propre réponse, comme sur GitHub.
    self: Boolean(selfLogin) && login === selfLogin,
  }
  return withStatus ? { ok: true, comment, truncated } : comment
}

// L’acquittement pose une étiquette à partir du numéro. Gitee attend un tableau de chaînes JSON à la racine.
// L’enveloppe { labels: [...] } provoque une erreur HTTP 400.
export async function addGiteeLabel({ repo, token = '', number, label, fetchImpl, say = serverCopy() } = {}) {
  return request(`/repos/${repo}/issues/${number}/labels`, { token, method: 'POST', body: [label], fetchImpl, say })
}

// Publier la conclusion lors de l’acquittement. Le type détermine le point d’accès des commentaires.
export async function fetchGiteeItemComments({ repo, token = '', number, kind = 'issue', perPage = 100, fetchImpl, say = serverCopy() } = {}) {
  if (kind === 'pull') return fetchGiteePrComments({ repo, token, number, perPage, fetchImpl, say })
  const comments = []
  let truncated = false
  for (let page = 1; page <= 5; page += 1) {
    const res = await request(`/repos/${repo}/issues/${number}/comments?per_page=${perPage}&page=${page}`, { token, fetchImpl, say })
    if (!res.ok) return { ok: false, status: res.status, error: res.error }
    if (!Array.isArray(res.data)) return { ok: false, status: res.status, error: say('fr.liste_des_commentaires_doit_etre_tableau') }
    comments.push(...res.data.map((comment) => ({ id: comment.id, body: comment.body || '', user: comment.user, created_at: comment.created_at })))
    if (res.data.length < perPage) return { ok: true, comments, truncated: false }
    if (page === 5) {
      const next = await request(`/repos/${repo}/issues/${number}/comments?per_page=${perPage}&page=6`, { token, fetchImpl, say })
      if (!next.ok || !Array.isArray(next.data)) return { ok: false, status: next.status, error: next.error || say('fr.liste_des_commentaires_doit_etre_tableau') }
      truncated = next.data.length > 0
    }
  }
  return { ok: true, comments, truncated }
}

export async function addGiteeComment({ repo, token = '', number, body, kind = 'issue', fetchImpl, say = serverCopy() } = {}) {
  const segment = kind === 'pull' ? 'pulls' : 'issues'
  return request(`/repos/${repo}/${segment}/${number}/comments`, { token, method: 'POST', body: { body: String(body || '') }, fetchImpl, say })
}

// Identifier le compte du jeton pour le diagnostic.
export async function giteeWhoami({ token = '', fetchImpl, say = serverCopy() } = {}) {
  return request('/user', { token, fetchImpl, say })
}

// Vérifier l’accès en lecture au dépôt pour le diagnostic.
export async function giteeRepo({ repo, token = '', fetchImpl, say = serverCopy() } = {}) {
  return request(`/repos/${repo}`, { token, fetchImpl, say })
}

// Adapter les permissions Gitee à repoAccess. Sans indication d’archivage ou de désactivation,
// ne pas afficher de diagnostic affirmant que le dépôt est inaccessible.
export function mapGiteeRepoAccess(repo, info = {}) {
  const perms = info.permissions || {}
  // Les réponses de certains dépôts omettent permissions. Dans ce cas, push vaut null (droit inconnu).
  // Seul false justifie l’avertissement de lecture seule.
  const known = info.permissions && typeof info.permissions === 'object'
  return {
    repo,
    push: known ? (perms.push === true || perms.admin === true) : null,
    private: info.private === true,
    fork: Boolean(info.parent) || info.fork === true,
    hasIssues: info.has_issues !== false,
    archived: info.archived === true,
    disabled: info.disabled === true,
    parent: (info.parent && info.parent.full_name) || null,
    checkedAt: new Date().toISOString(),
  }
}

// Relire l’élément après l’écriture pour enregistrer son curseur réel dans l’acquittement.
export async function getGiteeItem({ repo, number, token = '', kind = 'issue', fetchImpl, say = serverCopy() } = {}) {
  const segment = kind === 'pull' ? 'pulls' : 'issues'
  const res = await request(`/repos/${repo}/${segment}/${number}`, { token, fetchImpl, say })
  if (!res.ok) return { ok: false, status: res.status, error: res.error }
  return { ok: true, item: normalizeGiteeItem(res.data, { kind }) }
}

// Vérifier l’existence de l’étiquette avant de l’associer au ticket. Sur Gitee, l’association à une
// étiquette absente peut renvoyer une page HTML 404. Vérifier avant toute création pour limiter les écritures
// et transmettre à watch_ack le résultat exact de l’opération.
export async function ensureGiteeLabel({ repo, token = '', label, color = 'ededed', fetchImpl, say = serverCopy() } = {}) {
  const name = String(label || '').trim()
  if (!name) return { ok: false, error: say`label is required` }
  // Valider le nom localement pour expliquer à l’utilisateur comment le corriger.
  if (!isValidGiteeLabel(name)) {
    return {
      ok: false,
      reason: 'invalid-name',
      error: say('fr.utilisez_nom_etiquette_gitee_caracteres_parmi'),
      suggestion: suggestGiteeLabel(name),
    }
  }
  // #104 : recherche paginée Fiable — même discipline que GitLab #37, recherche
  // PARTAGÉE avec le diagnostic giteeLabels (listGiteeAllLabels). Plafond relevé
  // (GITEE_LABEL_MAX_PAGES) + détection d'incomplétude : si le plafond est atteint
  // sans épuisement confirmé (page partielle), la recherche est incomplète →
  // AUCUNE création (un label au-delà du plafond existerait → POST refusé / doublon).
  const listing = await listGiteeAllLabels({ repo, token, fetchImpl, say })
  if (listing.lastError) {
    // Une erreur de lecture ne prouve aucune absence. Renoncer à la création dans ce cas.
    return {
      ok: false,
      reason: 'list-failed',
      status: listing.lastError.status,
      error: say('fr.lecture_des_etiquettes_existantes_impossible_http', listing.lastError.status || '?', String(listing.lastError.error || '').slice(0, 120)),
    }
  }
  if (!listing.complete) {
    // Le plafond de pagination laisse une incertitude sur les étiquettes restantes (#104).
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
  const created = await request(`/repos/${repo}/labels`, { token, method: 'POST', body: { name, color }, fetchImpl, say })
  if (created.ok) return { ok: true, created: true, reason: 'created' }
  // #104 : 409 = label déjà existant (course entre le GET et le POST) → succès idempotent
  // (même discipline que GitLab #37), plus un « create-failed » trompeur.
  if (created.status === 409) return { ok: true, created: false, reason: 'already-exists' }
  return { ok: false, status: created.status, error: created.error, reason: 'create-failed' }
}

// Gitee accepte entre 2 et 20 caractères et refuse le deux-points ASCII. L’étiquette par défaut
// emploie donc un trait d’union. Les noms fournis par les utilisateurs conservent leur alphabet d’origine.
export const DEFAULT_ACK_LABEL_GITEE = 'SuperAgent-traite'

// Conserver les lettres, chiffres et signes autorisés par Gitee, y compris les formes pleine largeur.
const GITEE_LABEL_RE = /^[\p{Script=Han}A-Za-z0-9._/\u3000-\u303f\uff00-\uffef-]{2,20}$/u

// #104 : plafond de pagination des labels Gitee (même valeur que GitLab #37 — 5000 labels).
const GITEE_LABEL_MAX_PAGES = 50

/**
 * #104 : listing fiable de TOUS les labels d'un dépôt Gitee — recherche PARTAGÉE entre
 * le diagnostic `giteeLabels` (doctor) et la création `ensureGiteeLabel` (ack).
 *
 * Gitee n'expose pas d'en-tête `x-next-page` (contrairement à GitLab) : la dernière page
 * se reconnaît à sa taille partielle (< per_page). On pagine donc jusqu'à une page
 * partielle (épuisement confirmé) OU jusqu'au plafond GITEE_LABEL_MAX_PAGES ; sinon
 * `complete:false` → l'appelant aval (ensureGiteeLabel) ne poste PAS aveuglément.
 *
 * Shape identique à listGitlabAllLabels : { items, complete, pages, lastError }.
 */
async function listGiteeAllLabels({ repo, token, fetchImpl, say }) {
  const items = []
  let lastError = null
  let complete = false
  let pages = 0
  for (let page = 1; page <= GITEE_LABEL_MAX_PAGES; page += 1) {
    pages = page
    const res = await request(`/repos/${repo}/labels?per_page=100&page=${page}`, { token, fetchImpl, say })
    if (!res.ok) { lastError = res; break }
    const pageItems = Array.isArray(res.data) ? res.data : []
    items.push(...pageItems)
    if (pageItems.length < 100) { complete = true; break }
  }
  return { items, complete, pages, lastError }
}

export function isValidGiteeLabel(name) {
  return GITEE_LABEL_RE.test(String(name || '').trim())
}

// Adapter les noms GitHub en remplaçant le deux-points ASCII rejeté par Gitee.
export function suggestGiteeLabel(name) {
  const fixed = String(name || '').trim().split(':').join('-').slice(0, 20)
  return isValidGiteeLabel(fixed) ? fixed : DEFAULT_ACK_LABEL_GITEE
}

// Le diagnostic et la création partagent la lecture paginée de toutes les étiquettes (#104).
// Au plafond de pages, truncated indique qu’une absence reste à confirmer.
export async function giteeLabels({ repo, token = '', fetchImpl, say = serverCopy() } = {}) {
  const listing = await listGiteeAllLabels({ repo, token, fetchImpl, say })
  if (listing.lastError) return listing.lastError
  return { ok: true, data: listing.items, truncated: !listing.complete, pages: listing.pages }
}

// Respecter la casse lors de la comparaison des noms sur Gitee.
export function giteeHasLabel(list, name) {
  const target = String(name || '')
  if (!target) return false
  return (Array.isArray(list) ? list : []).some((item) => String(item && item.name) === target)
}

// Les identifiants absents ou vides deviennent NaN pour que l’appelant les ignore.
// Number(null) et Number('') valent zéro, ce qui fausserait le suivi des forks et des commentaires.
function toNumberId(value) {
  if (value === null || value === undefined) return NaN
  if (typeof value === 'string' && value.trim() === '') return NaN
  return Number(value)
}

// Chercher par dépôt les demandes de fusion ouvertes par le compte suivi. Gitee ne propose pas de recherche
// globale équivalente à celle de GitHub. Ces numéros peuvent arriver sous forme de chaînes numériques.
// Ignorer les entrées sans numéro fini pour garder des clés stables dans le registre de suivi.
export async function listGiteePrs({ repo, token = '', author = '', perPage = 100, fetchImpl, say = serverCopy() } = {}) {
  // Gitee refuse per_page au-delà de 100. Une valeur invalide reprend ce plafond.
  const size = Math.max(1, Math.min(100, Number(perPage) || 100))
  const authorQ = String(author || '').trim() ? '&author=' + encodeURIComponent(String(author).trim()) : ''
  const res = await request(
    `/repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=${size}${authorQ}`,
    { token, fetchImpl, say },
  )
  if (!res.ok) return { ok: false, status: res.status, error: res.error }
  // Un objet d’erreur peut arriver avec HTTP 200. Le traiter comme une liste vide masquerait des changements.
  if (!Array.isArray(res.data)) return { ok: false, status: res.status, error: say('fr.liste_des_pull_requests_recue_doit') }
  const prs = []
  for (const raw of res.data) {
    const item = raw && typeof raw === 'object' ? raw : {}
    const number = toNumberId(item.number)
    if (!Number.isFinite(number)) continue
    const head = item.head && typeof item.head === 'object' ? item.head : {}
    const base = item.base && typeof item.base === 'object' ? item.base : {}
    prs.push({
      number,
      title: String(item.title || ''),
      // Reconnaître le brouillon indiqué par le booléen draft ou par state.
      draft: item.draft === true || String(item.state || '').toLowerCase() === 'draft',
      headRepo: (head.repo && head.repo.full_name) ? String(head.repo.full_name) : null,
      baseRepo: (base.repo && base.repo.full_name) ? String(base.repo.full_name) : null,
      headLogin: (head.user && head.user.login) ? String(head.user.login) : null,
      headRef: head.ref ? String(head.ref) : null,
      // Conserver head.sha lorsqu’il est disponible. La liste donne l’auteur de la demande dans head.user.login,
      // sans identifier l’auteur du dernier commit. foreignCommit ignore donc ces modifications de branche
      // pour éviter de signaler à l’utilisateur ses propres changements.
      headOid: head.sha ? String(head.sha) : '',
    })
  }
  // Une page pleine laisse la suite indéterminée. Préserver les curseurs des demandes hors de la page
  // pour éviter de leur réannoncer d’anciens commentaires à leur retour.
  return { ok: true, prs, truncated: prs.length >= size }
}

// Les discussions de demande de fusion passent par /pulls/{n}/comments?comment_type=pr_comment.
// Le point d’accès des tickets renvoie ici 404. Le tri descendant place le commentaire récent en tête.
// Convertir les identifiants en nombres avant de les comparer au curseur de pickNewComments.
export async function fetchGiteePrComments({ repo, token = '', number, perPage = 100, fetchImpl, say = serverCopy() } = {}) {
  // Refuser avant la requête les numéros absents, nuls ou négatifs pour éviter une erreur 404 ambiguë.
  const id = toNumberId(number)
  if (!Number.isFinite(id) || id <= 0) return { ok: false, status: 0, error: say`number is required` }
  const size = Math.max(1, Math.min(100, Number(perPage) || 100))
  const comments = []
  // Lire les pages de 100 commentaires. Un premier lot partiel ferait passer le curseur au-delà
  // des commentaires plus anciens encore absents de la réponse.
  const maxPages = 10 // Limiter à 1 000 commentaires pour préserver la durée du cycle.
  let truncated = false
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await request(
      `/repos/${repo}/pulls/${id}/comments?comment_type=pr_comment&direction=desc&per_page=${size}&page=${page}`,
      { token, fetchImpl, say },
    )
    if (!res.ok) return { ok: false, status: res.status, error: res.error }
    // Une réponse HTTP 200 dont le corps n’est pas un tableau reste une erreur.
    if (!Array.isArray(res.data)) return { ok: false, status: res.status, error: say('fr.liste_des_commentaires_doit_etre_tableau') }
    if (res.data.length === 0) break
    for (const raw of res.data) {
      const item = raw && typeof raw === 'object' ? raw : {}
      const commentId = toNumberId(item.id)
      // Sans identifiant numérique, la comparaison au curseur est impossible.
      if (!Number.isFinite(commentId)) continue
      comments.push({
        id: commentId,
        // Un compte supprimé laisse user à null. Une chaîne vide reste distincte de tout compte connecté.
        author: (item.user && item.user.login) ? String(item.user.login) : '',
        body: String(item.body || ''),
        createdAt: item.created_at ? String(item.created_at) : '',
      })
    }
    // Seule une page pleine demande une lecture supplémentaire.
    if (res.data.length < size) break
    if (page === maxPages) truncated = true
  }
  return { ok: true, comments, truncated }
}
