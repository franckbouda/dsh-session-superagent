// Analyse et présentation des réponses de la forge, sans I/O ni changement d’état.
import { createHash } from 'node:crypto'
import { serverCopy } from './server-copy.js'
import { extractImageUrls } from './images.js'
import { WAKE_FR } from './wake-text.js'

// En cas de réponse vide, vérifier les droits du compte avant de diagnostiquer une panne réseau.
// https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#missing-results
// Sortie de gh auth status partagée entre les diagnostics.
export function isAuthBroken(authStatusText) {
  return /token in keyring is invalid|Failed to log in|Bad credentials|requires authentication/i.test(String(authStatusText || ''))
}
export function diagnoseBadBody({ bodyText, authStatusText, say = serverCopy() } = {}) {
  const body = String(bodyText ?? '').trim()
  // Distinguer une mauvaise découpe locale d’une réponse HTTP invalide.
  if (body.length > 0) {
    // Une ligne de statut en tête du corps indique que la séparation a échoué.
    // Windows peut mélanger LF et CRLF dans la sortie de gh --include (#2).
    if (/^HTTP\/[0-9.]+\s+[0-9]{3}\b/i.test(body)) {
      return {
        kind: 'local-parse',
        hint: say('fr.reponse_commence_par_une_ligne_etat'),
      }
    }
    if (/^<(!doctype|html)|<body|Bad Gateway|Service Unavailable|Gateway Time-?out/i.test(body)) {
      return { kind: 'gateway', hint: say('fr.reponse_contient_une_page_web_place') }
    }
    return null
  }
  return diagnoseEmptyBody({ bodyText, authStatusText, say })
}

export function diagnoseEmptyBody({ bodyText, authStatusText, say = serverCopy() } = {}) {
  const body = String(bodyText ?? '').trim()
  if (body.length > 0) return null
  const auth = String(authStatusText ?? '')
  if (isAuthBroken(auth)) {
    return { kind: 'auth', hint: say('fr.renvoye_aucune_donnee_ses_identifiants_ont') }
  }
  return { kind: 'empty', hint: say('fr.renvoye_aucune_donnee_verifiez_connexion_les') }
}
// La ligne de version et l’en-tête OAuth proviennent d’un processus externe.
// Ne retenir que les éléments prévus par les deux formats, jamais le corps.
export function githubVersionText(stdout) {
  return String(stdout || '').match(/^gh version [0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(?=[\s+-]|$)/)?.[0] || ''
}

const githubScopes = new Set((
  'repo repo:status repo_deployment public_repo repo:invite security_events workflow ' +
  'write:packages read:packages delete:packages admin:org write:org read:org manage_runners:org ' +
  'admin:public_key write:public_key read:public_key admin:repo_hook write:repo_hook read:repo_hook ' +
  'admin:org_hook gist notifications user read:user user:email user:follow project read:project ' +
  'delete_repo write:discussion read:discussion admin:enterprise manage_runners:enterprise ' +
  'manage_billing:enterprise read:enterprise scim:enterprise audit_log read:audit_log codespace ' +
  'codespace:secrets copilot manage_billing:copilot write:network_configurations read:network_configurations ' +
  'admin:gpg_key write:gpg_key read:gpg_key admin:ssh_signing_key write:ssh_signing_key read:ssh_signing_key'
).split(' '))

export function githubScopeNames(stdout) {
  const headers = String(stdout || '').split(/\r?\n\r?\n/, 1)[0]
  const line = headers.match(/^x-oauth-scopes:[ \t]*([^\r\n]*)/im)
  const names = (line?.[1] || '').split(',').map(value => value.trim())
  return [...new Set(names.filter(value => githubScopes.has(value)))]
}

// Les sorties de gh peuvent contenir un en-tête, une adresse privée ou un
// extrait de ticket. Seuls une indication locale et un statut explicite sortent.
const githubHints = {
  auth: 'fr.authentification_expiree_executez_auth_login_renseignez',
  ratelimit: 'fr.limite_requetes_github_atteinte_attendez_quelques',
  permission: 'fr.acces_refuse_verifiez_les_autorisations_jeton',
  gateway: 'fr.defaillance_temporaire_github_proxy_une_nouvelle',
  permfile: 'fr.execution_refusee_verifiez_ses_permissions_reinstallez',
  network: 'fr.connexion_interrompue_verifiez_reseau_proxy_les',
  nogh: 'fr.commande_introuvable_verifiez_son_installation_presence',
  notmodified: 'fr.aucun_changement_dans_depot_lors_sondage',
  moved: 'fr.depot_renomme_transfere_modifiez_veille_avec',
  notfound: 'fr.depot_inaccessible_http_404_verifiez_owner',
  other: 'fr.erreur_non_classee_une_nouvelle_tentative',
}

const needsLogin = /please run:\s*gh auth login|populate the GH_TOKEN environment variable/i
const noAccount = 'fr.est_connecte_aucun_compte_connectez_vous'
const plainHint = hint => hint.replace(/^\((.*)\)$/, '$1')

function githubMessage(detail, { kind, hint }, say) {
  const codes = new Set()
  for (const match of detail.matchAll(/(?:^|[\s(])HTTP(?:\/\d(?:\.\d)?)?[ \t]+([345]\d{2})(?=$|[\s):,.])/gi)) {
    codes.add(match[1])
  }
  const status = codes.size === 1 ? ' (HTTP ' + [...codes][0] + ')' : ''
  const key = kind === 'auth' && hint === say(noAccount) ? noAccount : githubHints[kind] || githubHints.other
  return 'GitHub' + status + ' · ' + plainHint(say(key))
}

export function githubFailureText(detail, say = serverCopy()) {
  const text = String(detail || '')
  return githubMessage(text, classifyGhError(text, say), say)
}

// Les succès restent exploitables par le modèle, y compris les en-têtes
// demandés explicitement. Les erreurs gardent les marqueurs historiques.
export function formatGhCall({ code, text, classify = classifyGhError }) {
  const say = serverCopy()
  const body = String(text || '').trim()
  const suffix = '\n[exit code: ' + code + ']'
  if (Number(code) === 0) return (body || say('fr.reponse_gh_vide')) + suffix
  const diagnosis = classify(body)
  return githubMessage(body, diagnosis, say) + suffix + '[kind: ' + diagnosis.kind + ']'
}

export function classifyGhError(detail, say = serverCopy()) {
  const text = String(detail || '').replace(/^HTTP\/\d(?:\.\d)?[ \t]+(?=[345]\d{2}\b)/gim, 'HTTP ')
  // watch_status et watch_ack reclassent le diagnostic déjà enregistré.
  const local = /^GitHub(?: \(HTTP [345]\d{2}\))? · (.+)$/.exec(text)
  if (local) {
    if (local[1] === plainHint(say(noAccount))) return { kind: 'auth', short: text, hint: say(noAccount) }
    for (const [kind, key] of Object.entries(githubHints)) {
      const hint = say(key)
      if (local[1] === plainHint(hint)) return { kind, short: text, hint }
    }
  }
  // Les longues URL masqueraient le message utile dans le panneau.
  const short = text
    .replace(/Get "https?:\/\/[^"]{16,}"/g, say('fr.requete_api_github'))
    .replace(/Post "https?:\/\/[^"]{16,}"/g, say('fr.requete_api_github'))
    .slice(0, 200)

  // Gitee renvoie parfois son code REST 40001 sans statut HTTP ou une ancienne
  // réponse en texte brut. Reconnaître cette dernière sans diffuser son texte.
  const legacyAuth = /\p{Script=Han}/u.test(text) && [
    '2a4973a587aee27ef1068b5a17b0f98ee0351c199534b99708431fdad0007ff8',
    '7dacb0861c7f85378bc4dbf0bfc1887131283667c3fd8db87a9154c2da95e16f',
  ].includes(createHash('sha256').update(text.trim()).digest('hex'))
  if (/Access token does not exist|"code"\s*:\s*"?40001\b/i.test(text) || legacyAuth) {
    return {
      kind: 'auth',
      short: /\p{Script=Han}/u.test(short) ? 'Échec de l’authentification Gitee' : short,
      hint: say('fr.jeton_personnel_gitee_absent_invalide_generez'),
    }
  }
  if (/HTTP\s+429/i.test(text)) {
    return {
      kind: 'ratelimit',
      short,
      hint: say('fr.limite_requetes_atteinte_http_429_attendez'),
    }
  }
  // Une réponse 429 sans préfixe HTTP concerne les deux forges.
  if (/429\s+Too\s+Many\s+Requests/i.test(text)) {
    return { kind: 'ratelimit', short, hint: say('fr.limite_requetes_atteinte_http_429_attendez_2') }
  }
  // Les erreurs Gitee contiennent parfois une page HTML entière. Un simple 404
  // ou un message Not Found peut aussi provenir de GitHub.
  const gitee404 = /Not\s+Found\s+Project|"message"\s*:\s*"404\b/i.test(text)
    || (/gitee/i.test(text) && /404|not\s+found/i.test(text))
    || (/<!doctype\s+html|<html[\s>]|<\/html>/i.test(text) && /404|not\s+found/i.test(text))
  if (gitee404) {
    return {
      kind: 'notfound',
      short,
      hint: say('fr.etiquette_depot_numero_gitee_introuvable_verifiez'),
    }
  }

  // #148 : l'invitation standard de gh quand le profil n'a aucun compte (premier poll sur
  // un profil de test sans connexion gh). Reproduction réelle 2026-12-11, gh 2.106.1 avec
  // GH_CONFIG_DIR vide — la formulation varie légèrement selon les versions, donc on ne
  // matche que les sous-chaînes stables. Avant correctif ce message tombait dans « other ».
  if (needsLogin.test(text)) {
    return { kind: 'auth', short, hint: say(noAccount) }
  }
  if (/HTTP 401|Bad credentials|requires authentication/i.test(text)) {
    return { kind: 'auth', short, hint: say('fr.authentification_expiree_executez_auth_login_renseignez') }
  }
  // En cas de 403, tester la limite de requêtes avant de conseiller un changement de jeton.
  // https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#resource-not-accessible
  if (/rate limit|secondary rate limit|abuse detection|API rate limit exceeded/i.test(text)) {
    return { kind: 'ratelimit', short, hint: say('fr.limite_requetes_github_atteinte_attendez_quelques') }
  }
  if (/HTTP 403|Resource not accessible|Must have admin rights|not have permission|forbidden/i.test(text)) {
    return { kind: 'permission', short, hint: say('fr.acces_refuse_verifiez_les_autorisations_jeton') }
  }
  if (/HTTP 50[0234]|Bad Gateway|Service Unavailable|Gateway Time-?out/i.test(text)) {
    return { kind: 'gateway', short, hint: say('fr.defaillance_temporaire_github_proxy_une_nouvelle') }
  }
  // Les erreurs système distinguent les permissions d’exécution, les délais et le transport.
  // https://nodejs.org/api/errors.html#common-system-errors
  if (/EACCES|EPERM/i.test(text)) {
    return { kind: 'permfile', short, hint: say('fr.execution_refusee_verifiez_ses_permissions_reinstallez') }
  }
  if (/EPIPE|ETIMEDOUT|ECONNRESET|socket hang up|^offline$/i.test(text)) {
    return { kind: 'network', short, hint: say('fr.connexion_interrompue_verifiez_reseau_proxy_les') }
  }
  // Windows signale les commandes inconnues dans la langue du système.
  // https://nodejs.org/api/errors.html#common-system-errors
  if (/ENOENT|gh: command not found|not recognized as an internal or external command/i.test(text)) {
    return { kind: 'nogh', short, hint: say('fr.commande_introuvable_verifiez_son_installation_presence') }
  }
  // gh peut terminer avec le code 1 pour un 304 sans changement.
  if (/HTTP 304|304 Not Modified|not modified/i.test(text)) {
    return { kind: 'notmodified', short, hint: say('fr.aucun_changement_depuis_requete_precedente_http') }
  }
  // Une redirection permanente indique un déplacement du dépôt.
  if (/moved permanently|has moved|HTTP 301|Repository has been moved/i.test(text)) {
    return { kind: 'moved', short, hint: say('fr.depot_renomme_transfere_modifiez_veille_avec') }
  }
  if (/HTTP 404|Not Found|not found/i.test(text) && !/command not found/i.test(text)) {
    return { kind: 'notfound', short, hint: say('fr.depot_inaccessible_http_404_verifiez_owner') }
  }
  if (/EOF|i\/o timeout|connection reset|dial tcp|TLS handshake|no such host|proxyconnect|timeout|context deadline exceeded|certificate|x509|self.signed|unable to get local issuer/i.test(text)) {
    return { kind: 'network', short, hint: say('fr.connexion_github_interrompue_une_nouvelle_tentative') }
  }
  // Même une erreur inconnue doit fournir une prochaine étape.
  return { kind: 'other', short, hint: say('fr.erreur_non_classee_une_nouvelle_tentative') }
}

// Analyser la ligne d’état, les en-têtes et le corps de gh api --include.
// Une seule requête donne ainsi les données, l’ETag et le quota de la forge.
// https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
export function parseGhInclude(stdout) {
  const text = String(stdout || '')
  const LF = String.fromCharCode(10)
  const CR = String.fromCharCode(13)
  // Les versions Windows de gh peuvent mélanger les deux conventions de fin de ligne.
  // Repérer la première ligne vide pour ne pas couper une seconde fois dans le corps.
  let idx = -1
  let sepLen = 0
  for (const sep of [CR + LF + CR + LF, LF + LF]) {
    const at = text.indexOf(sep)
    if (at >= 0 && (idx < 0 || at < idx)) { idx = at; sepLen = sep.length }
  }
  const head = idx < 0 ? text : text.slice(0, idx)
  const body = idx < 0 ? text.trim() : text.slice(idx + sepLen)
  const lines = head.split(LF)
  const statusParts = String(lines[0] || '').split(' ')
  const status = Number(statusParts[1]) || 0
  const header = (name) => {
    const needle = name.toLowerCase() + ':'
    for (const line of lines) {
      if (line.toLowerCase().startsWith(needle)) return line.slice(needle.length).trim()
    }
    return null
  }
  // Issue #60 : un en-tête absent (raw null) ne doit PAS devenir 0 — Number(null) === 0
  // ferait passer une réponse 200 sans X-RateLimit-Remaining pour « quota épuisé ».
  // Absent/invalide → valeur inconnue (null) ; cadence ordinaire côté consommateur.
  const numeric = (name) => {
    const raw = header(name)
    if (raw === null || String(raw).trim() === '') return null
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  }
  const resetSeconds = numeric('x-ratelimit-reset')
  // La restriction secondaire utilise Retry-After, indépendamment du quota principal.
  const retryAfterRaw = header('retry-after')
  const retrySeconds = retryAfterRaw && !/^\d+$/.test(retryAfterRaw)
    ? Math.ceil((Date.parse(retryAfterRaw) - Date.now()) / 1000)
    : Number(retryAfterRaw)
  // #27 : l'en-tête Link porte rel="next" quand il reste des pages — sans lui la
  // boucle de pagination des issues GitHub ne saurait pas qu'il faut continuer.
  const link = header('link')
  const nextPage = !!link && /<[^>]*>;\s*rel="next"/i.test(link)
  return {
    status,
    etag: header('etag'),
    nextPage,
    remaining: numeric('x-ratelimit-remaining'),
    limit: numeric('x-ratelimit-limit'),
    resetAt: resetSeconds ? new Date(resetSeconds * 1000).toISOString() : null,
    retryAfter: Number.isSafeInteger(retrySeconds) && retrySeconds >= 0 ? retrySeconds : null,
    // L’intervalle de sondage minimal dépend de la ressource interrogée.
    pollInterval: (() => { const raw = header('x-poll-interval'); return raw && Number.isFinite(Number(raw)) ? Number(raw) : null })(),
    body,
  }
}

/**
 * #27 : boucle de pagination des issues GitHub — l'endpoint renvoie au plus
 * `perPage` éléments par page ; sans parcourir les pages, ceux au-delà de la
 * page 1 restent invisibles (rafale > per_page, PR intercalées qui consomment
 * les emplacements). Bornée par `maxPages` : au-delà, lot incomplet.
 *
 * `runPage(n)` donne la sortie brute de `gh api --include` pour la page n.
 * La première page de la tranche, déjà analysée, n'est pas relue.
 *
 * Une limite atteinte donne `nextPage` pour reprendre la tranche suivante.
 * Une erreur ou une limite de quota donne `failure` et impose de relire la
 * tranche courante. Dans les deux cas, le parcours reste incomplet.
 */
export async function paginateGhIssues({ firstParsed, runPage, firstPage = 1, maxPages = 3 } = {}) {
  const start = Number.isSafeInteger(firstPage) && firstPage > 0 ? firstPage : 1
  const cap = Math.max(1, Number(maxPages) || 3)
  const items = []
  let pages = 0
  const result = (extra = {}) => ({ items, pages, body: JSON.stringify(items), truncated: true, ...extra })
  while (pages < cap) {
    let response
    try {
      response = pages === 0 ? firstParsed : parseGhInclude(await runPage(start + pages))
      const { status, remaining, resetAt, retryAfter } = response
      if (status !== 200 || throttleDelayMs({ remaining, resetAt }) > 0) {
        return result({ failure: { status, remaining, resetAt, retryAfter } })
      }
      const batch = JSON.parse(response.body)
      if (!Array.isArray(batch) || (!batch.length && response.nextPage) || batch.some(item => !item?.number)) {
        return result({ failure: { status } })
      }
      items.push(...batch)
    } catch {
      return result({ failure: { status: response?.status || 0 } })
    }
    pages += 1
    if (!response.nextPage) return result({ truncated: false })
  }
  return result({ nextPage: start + pages })
}

// Lorsque le quota devient faible, espacer les requêtes jusqu’à son renouvellement.
// Retry-After est exprimé en secondes. Convertir en millisecondes et respecter le plafond du demandeur.
/**
 * Issue #76 : on respecte AU MINIMUM le délai valide communiqué par GitHub — un
 * Retry-After de deux heures doit attendre deux heures, pas être écrasé à 3600 s.
 * Le plafond par défaut est donc infini ; `capMs` reste disponible pour un appelant
 * qui veut plafonner explicitement. En-tête absent/invalide -> 0 (le repli de l'appelant).
 */
export function retryAfterMs(retryAfter, { capMs = Infinity } = {}) {
  const seconds = Number(retryAfter)
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  return Math.min(capMs, Math.round(seconds * 1000))
}

/**
 * Issue #76 : échéance du prochain sondage calculée depuis une horloge CONTRÔLÉE
 * (nowMs injecté) — la même échéance que celle reflétée dans le panneau (entry.nextAt).
 */
export function scheduleNextPollIso(nowMs, waitMs) {
  return new Date(Number(nowMs) + Number(waitMs)).toISOString()
}

export function throttleDelayMs({ remaining, resetAt, now = Date.now(), threshold = 500, capMs = 3600 * 1000 } = {}) {
  if (remaining === null || remaining === undefined) return 0
  if (Number(remaining) >= Number(threshold)) return 0
  const reset = Date.parse(resetAt || '')
  if (!Number.isFinite(reset)) return Math.min(capMs, 5 * 60 * 1000)
  const wait = reset - now + 1000
  if (wait <= 0) return 0
  return Math.min(capMs, wait)
}

// Décaler le premier sondage de manière déterministe par veille afin de répartir les requêtes
// et de conserver le même départ après rechargement.
// https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/
export function jitterMs(key, windowMs) {
  const width = Math.max(0, Math.floor(Number(windowMs) || 0))
  if (width === 0) return 0
  const text = String(key || '')
  let hash = 0
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) % 1000003
  return hash % width
}

// Le journal des derniers filtrages est court. Conserver en plus un décompte borné des motifs
// pour rendre compte des événements plus anciens sans faire grossir l’état indéfiniment.
export function countReasons(counts, reason, { maxKinds = 12 } = {}) {
  const map = { ...(counts || {}) }
  if (!reason) return map
  const key = String(reason).slice(0, 60)
  map[key] = (Number(map[key]) || 0) + 1
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, maxKinds)
  return Object.fromEntries(entries)
}

// Le droit push renseigne sur les possibilités d’écriture. L’absence de ce champ reste indéterminée.
// https://docs.github.com/en/rest/repos/repos#get-a-repository
export function accessNote(repoAccess) {
  if (repoAccess?.push !== false) return ''
  return (repoAccess.repo || 'Ce dépôt') + ' est accessible en lecture seule. Utilise un compte autorisé pour commenter et appliquer des étiquettes, ou consigne le résultat localement.'
}

// Les champs has_issues, fork et parent.full_name expliquent pourquoi la veille peut rester silencieuse.
// https://docs.github.com/en/rest/repos/repos#get-a-repository
export function repoStructureNote(repoAccess, say = serverCopy()) {
  if (!repoAccess || typeof repoAccess !== 'object') return ''
  const repo = String(repoAccess.repo || say('fr.depot'))
  if (repoAccess.archived === true) {
    return say('fr.est_archive_accessible_lecture_seule_veille', repo)
  }
  if (repoAccess.disabled === true) {
    return say('fr.est_desactive_veille_recevra_aucun_element', repo)
  }
  // Une forge peut accepter des contributions et exécuter des pipelines sans
  // gérer les tickets. La couverture d'une veille de dépôt est détaillée par flux.
  if (['pr', 'repository'].includes(repoAccess.watchKind)) return ''
  if (repoAccess.hasIssues === false) {
    return say('fr.les_issues_sont_desactivees_dans_cette', repo)
  }
  if (repoAccess.fork === true && repoAccess.parent && repoAccess.hasIssues !== true) {
    return say('fr.est_fork_verifiez_sont_deposees_les', repo, String(repoAccess.parent), String(repoAccess.parent))
  }
  return ''
}

// Les badges résument les restrictions de chaque dépôt dans le panneau.
// https://docs.github.com/en/rest/repos/repos#get-a-repository
export function repoBadges(repoAccess) {
  if (!repoAccess || typeof repoAccess !== 'object') return []
  const badges = []
  if (repoAccess.archived === true) badges.push({ text: 'Archivé', tone: 'warning' })
  if (repoAccess.disabled === true) badges.push({ text: 'Désactivé', tone: 'danger' })
  if (repoAccess.hasIssues === false) badges.push({ text: 'Issues désactivées', tone: 'warning' })
  if (repoAccess.fork === true && repoAccess.parent && repoAccess.hasIssues !== true) {
    badges.push({ text: 'fork · dépôt amont ' + String(repoAccess.parent), tone: 'outline' })
  }
  if (repoAccess.push === false) badges.push({ text: 'Lecture seule', tone: 'warning' })
  if (repoAccess.private === true) badges.push({ text: 'Privé', tone: 'outline' })
  return badges
}

// Suggérer un dépôt proche après une erreur 404. La recherche possède son propre quota,
// le sondage ordinaire ne doit donc pas la déclencher.
// https://docs.github.com/en/rest/search/search#search-repositories
export function pickSuggestion(query, candidates) {
  const wanted = String(query || '').trim().toLowerCase()
  if (!wanted) return null
  const list = Array.isArray(candidates) ? candidates.filter((name) => typeof name === 'string') : []
  const exactName = wanted.includes('/') ? wanted.split('/')[1] : wanted
  // Préférer le même nom, puis les noms voisins. Un propriétaire commun ne suffit pas.
  const sameName = list.find((name) => name.toLowerCase().endsWith('/' + exactName))
  if (sameName) return sameName
  const contains = list.find((name) => name.toLowerCase().includes(exactName) && exactName.length >= 4)
  return contains || null
}

// L’auteur du dernier commentaire et sa date aident à décider s’il faut intervenir.
// https://docs.github.com/en/rest/issues/comments#list-issue-comments
export function commentSummaryLine(lastComment, viewer) {
  if (!lastComment || typeof lastComment !== 'object') return ''
  const login = lastComment.login ? String(lastComment.login) : ''
  // Un commentaire du compte connecté est une trace du cycle précédent.
  // https://docs.github.com/en/rest/users/users#get-the-authenticated-user
  const isSelf = Boolean(login && viewer && login.toLowerCase() === String(viewer).toLowerCase())
  const who = login ? (isSelf ? WAKE_FR.selfCommentInline : '@' + login) : ''
  const when = lastComment.at ? String(lastComment.at) : ''
  if (!who && !when) return ''
  return [who, when].filter(Boolean).join(' ')
}

// Les alias GraphQL permettent de récupérer les derniers commentaires en une requête.
// https://docs.github.com/en/graphql
export function buildCommentBatchQuery(count) {
  const n = Math.max(0, Math.min(10, Number(count) || 0))
  const parts = []
  for (let i = 0; i < n; i += 1) {
    parts.push('  i' + i + ': issue(number: $n' + i + ') { number'
      + ' comments(last: 1) { totalCount nodes { author { login __typename } createdAt databaseId body } }'
      + ' timelineItems(last: 5, itemTypes: [CROSS_REFERENCED_EVENT]) { nodes { ... on CrossReferencedEvent {'
      + ' source { __typename ... on PullRequest { number state url isDraft reviewDecision mergeable statusCheckRollup { state } } } } } }')
  }
  const vars = Array.from({ length: n }, (_, i) => '$n' + i + ': Int!').join(', ')
  return 'query($owner: String!, $name: String!' + (n > 0 ? ', ' + vars : '') + ') {'
    + ' repository(owner: $owner, name: $name) {'
    + String.fromCharCode(10) + parts.join(String.fromCharCode(10)) + String.fromCharCode(10)
    + '} }'
}

// Ranger les réponses GraphQL valides par numéro, y compris si certains alias sont absents.
export function parseCommentBatch(payload) {
  const out = {}
  const repo = payload && payload.data && payload.data.repository
  if (!repo || typeof repo !== 'object') return out
  for (const value of Object.values(repo)) {
    if (!value || typeof value !== 'object') continue
    const nodes = value.comments && value.comments.nodes
    const node = Array.isArray(nodes) && nodes.length > 0 ? nodes[nodes.length - 1] : null
    if (!node) continue
    const login = node.author && node.author.login ? String(node.author.login) : ''
    const linked = pickLinkedPullRequests(value.timelineItems && value.timelineItems.nodes)
    if (!login && linked.length === 0) continue
    out[String(value.number)] = {
      login,
      at: node.createdAt ? String(node.createdAt) : '',
      ...(node.author?.__typename === 'Bot' ? { bot: true } : {}),
      // Les chemins GraphQL et REST fournissent tous deux les URL d’images destinées au réveil.
      images: extractImageUrls(node.body),
      linked,
    }
  }
  return out
}

// L’API issue comments ne prend pas en charge le tri demandé par sort et direction.
// Parcourir toutes les pages et extraire le dernier commentaire valide (#39).
// https://docs.github.com/en/rest/issues/comments#list-issue-comments
export function lastCommentArgs(repo, number) {
  return [
    'api',
    'repos/' + String(repo) + '/issues/' + String(number) + '/comments?per_page=100',
    '--paginate',
    '--jq',
    '.[-1] | {login: .user.login, type: .user.type, at: .created_at, body: .body}',
  ]
}

// gh --paginate --jq produit une ligne par page. Utiliser le dernier identifiant valide,
// y compris si la page suivante est vide.
export function latestIdFromJqLines(text) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const id = Number(lines[i])
    if (Number.isFinite(id) && id > 0) return id
  }
  return null
}

// Retenir la dernière ligne exploitable. Les lignes vides ou marqueurs de page sont ignorés.
export function parseLastComment(stdout) {
  const lines = String(stdout ?? '').split(/\r\n|\n|\r/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim()
    if (!line || line === 'null') continue
    let parsed = null
    try { parsed = JSON.parse(line) } catch { return null }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const login = parsed.login ? String(parsed.login).trim() : ''
    if (!login) return null
    // Conserver les URL utiles aux pièces jointes sans persister le corps de chaque commentaire.
    return { login, at: parsed.at ? String(parsed.at) : '', images: extractImageUrls(parsed.body),
      ...(parsed.type === 'Bot' ? { bot: true } : {}) }
  }
  return null
}

// Le champ state_reason distingue les éléments terminés, abandonnés et rouverts.
// https://docs.github.com/en/rest/issues/issues
// Seule une réouverture augmente automatiquement la priorité.
// KB: state-reason.md
export function stateReasonNote(item) {
  if (!item || typeof item !== 'object') return ''
  const reason = item.state_reason || item.stateReason
  if (reason === 'reopened') return WAKE_FR.noteReopened
  if (item.state === 'closed' && reason === 'not_planned') return WAKE_FR.noteNotPlanned
  if (item.state === 'closed' && reason === 'completed') return WAKE_FR.noteCompleted
  return ''
}

// Afficher les affectations connues. L’importance à leur accorder dépend de l’équipe.
// https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/filtering-and-searching-issues-and-pull-requests
// La priorité des éléments sans responsable reste facultative.
// KB: assignment-signal.md
export function assignmentNote(item) {
  if (!item || typeof item !== 'object') return ''
  const list = Array.isArray(item.assignees) ? item.assignees.filter(Boolean) : []
  if (list.length > 0) return ''
  return WAKE_FR.noteUnassigned
}

// La même table décrit les critères du serveur et les explications du panneau.
// Les faits viennent de la forge. Les règles propres à l’équipe sont facultatives.
// KB: triage-signal-table.md
export const TRIAGE_SIGNALS = [
  { key: 'reopened', label: 'Réouverture', kind: 'fact', weight: 100, default: true, why: 'Une personne a rouvert cet élément après sa clôture.' },
  { key: 'comments', label: 'Commentaires', kind: 'fact', weight: 10, default: true, why: 'La discussion peut nécessiter une réponse.' },
  { key: 'labels', label: 'Étiquettes', kind: 'fact', weight: 5, default: true, why: 'Cet élément porte au moins une étiquette.' },
  { key: 'unassigned', label: 'Non assigné', kind: 'judgment', weight: 3, default: false, why: 'Donnez la priorité aux éléments sans responsable si votre équipe le souhaite.' },
  { key: 'stale', label: 'Inactif', kind: 'fact', weight: 2, default: false, why: 'Cet élément est ouvert et n’a pas changé depuis au moins 30 jours.' },
]

// Signaler la durée d’inactivité des éléments ouverts. La valeur de référence du plugin
// est de 30 jours et n’ajoute aucun point par défaut.
// https://github.com/actions/stale#readme
// KB: stale-threshold.md
export function stalenessNote(item, options = {}) {
  if (!item || typeof item !== 'object') return ''
  const state = String(item.state || '')
  if (state && state !== 'open') return ''
  const stamp = item.updated_at || item.updatedAt
  const at = Date.parse(stamp || '')
  if (!Number.isFinite(at)) return ''
  // Soustraire la date du changement à l’horodatage choisi, y compris lorsque now est fourni.
  const days = Math.floor(((Number(options.now) || Date.now()) - at) / (24 * 3600 * 1000))
  if (!Number.isFinite(days) || days < 0) return ''
  const threshold = Number(options.thresholdDays) || 30
  if (days < threshold) return ''
  return WAKE_FR.noteStale(days)
}

// Extraire les demandes de fusion liées depuis les événements de référence croisée.
// https://docs.github.com/en/graphql/reference/objects#crossreferencedevent
export function pickLinkedPullRequests(nodes) {
  const list = Array.isArray(nodes) ? nodes : []
  const seen = new Set()
  const out = []
  for (const node of list) {
    const source = node && node.source
    if (!source || source.__typename !== 'PullRequest' || !source.number) continue
    if (seen.has(source.number)) continue
    seen.add(source.number)
    out.push({
      number: source.number,
      state: String(source.state || ''),
      url: String(source.url || ''),
      draft: source.isDraft === true,
      review: String(source.reviewDecision || ''),
      mergeable: String(source.mergeable || ''),
      ci: String((source.statusCheckRollup && source.statusCheckRollup.state) || ''),
    })
  }
  // Présenter les PR ouvertes avant les PR fusionnées, puis les PR fermées.
  const rank = { OPEN: 0, MERGED: 1, CLOSED: 2 }
  return out.sort((a, b) => (rank[a.state] ?? 9) - (rank[b.state] ?? 9))
}

// La présence d’une PR liée évite de refaire un travail déjà commencé.
// KB: linked-pull-requests.md
// KB: draft-pr-signal.md
// KB: pr-blocked-state.md
// KB: ci-status-on-linked-pr.md
export function linkedPrNote(linked) {
  const list = Array.isArray(linked) ? linked.filter((item) => item && item.number) : []
  if (list.length === 0) return ''
  const first = list[0]
  const stateText = { OPEN: WAKE_FR.prOpen, MERGED: WAKE_FR.prMerged, CLOSED: WAKE_FR.prClosed }[first.state] || String(first.state || '')
  const draft = first.state === 'OPEN' && first.draft === true ? WAKE_FR.prDraft : ''
  // Ne plus afficher de blocage après fermeture ou fusion de la PR.
  const blocked = first.state === 'OPEN'
    ? (first.mergeable === 'CONFLICTING' ? WAKE_FR.prConflict : '')
      + (first.review === 'REVIEW_REQUIRED' ? WAKE_FR.prReview : '')
      + (first.review === 'CHANGES_REQUESTED' ? WAKE_FR.prChanges : '')
      + (first.ci === 'FAILURE' || first.ci === 'ERROR' ? WAKE_FR.prCiFailure : '')
      + (first.ci === 'PENDING' || first.ci === 'EXPECTED' ? WAKE_FR.prCiPending : '')
    : ''
  const details = stateText + draft + blocked
  return WAKE_FR.prHas(first.number) + (details ? ' (' + details + ')' : '')
    + (list.length > 1 ? WAKE_FR.prEtAl(list.length) : '')
}

// Un report pour quota comporte un motif stable et une heure de reprise lisible.
export const DEFER_REASONS = ['ratelimit', 'quota', 'truncated', 'busy', 'window', 'observe', 'backoff']

export function quotaDeferText(remaining, resumeInMs, now = Date.now(), say = serverCopy()) {
  const at = new Date(now + Math.max(0, Number(resumeInMs) || 0))
  const hhmm = at.toISOString().slice(11, 16)
  return {
    reason: 'quota',
    text: say('fr.quota_faible_requetes_restantes_reprise_utc', String(remaining), hhmm),
  }
}

// Interpréter la variable DSH_SUPERAGENT_OFFLINE de la même façon dans tous les parcours.
export function isOfflineMode(env = process.env) {
  const raw = String((env && env.DSH_SUPERAGENT_OFFLINE) || '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on'
}

// Chercher les PR ouvertes du compte, les commentaires récents, les revues et le dernier commit.
export function buildPrSearchQuery({ base, first = 20, paged = false, after = '', direct = false } = {}) {
  // Un dépôt incorporé dans un littéral GraphQL doit conserver ses guillemets et ses barres obliques.
  const repo = String(base ?? '').trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  // Limiter la taille de page à la plage admise par la forge.
  const raw = Number(first)
  const limit = Number.isFinite(raw) ? Math.max(1, Math.min(100, Math.trunc(raw))) : 20
  const page = 'first:' + limit + (after ? ',after:' + JSON.stringify(after) : '')
  const fields = 'nodes{... on PullRequest{number title isDraft headRefName headRepository{nameWithOwner}'
    + (direct ? ' viewerDidAuthor' : '')
    // Les 100 derniers commentaires ne couvrent pas forcément les premiers échanges.
    + ' baseRepository{nameWithOwner}'
    // Le SHA signale les nouveaux commits, même sans commentaire.
    + ' headRefOid'
    // L’auteur du commit permet d’ignorer les modifications du compte de la session.
    + ' commits(last:1){nodes{commit{oid author{user{login}}}}}'
    + ' comments(last:100){pageInfo{hasPreviousPage} nodes{databaseId author{login}'
    + ' createdAt body}}'
    // Une approbation ou une demande de modification peut arriver sans commentaire.
    + ' reviews(last:5){pageInfo{hasPreviousPage} nodes{databaseId state submittedAt'
    + ' author{login} comments{totalCount}}}}}'
  // Au-delà du plafond de Search, lire la connexion du seul dépôt surveillé.
  if (direct) {
    const [owner, name] = String(base).split('/')
    return 'query{repository(owner:' + JSON.stringify(owner) + ',name:' + JSON.stringify(name)
      + '){pullRequests(states:[OPEN],orderBy:{field:CREATED_AT,direction:ASC},' + page
      + '){totalCount pageInfo{hasNextPage endCursor}' + fields + '}}}'
  }
  return 'query{search(query:"repo:' + repo + ' is:pr is:open author:@me'
    + (paged ? ' sort:created-asc' : '') + '",type:ISSUE,' + page + '){'
    + (paged ? 'issueCount pageInfo{hasNextPage endCursor}' : 'pageInfo{hasNextPage}') + fields + '}}'
}

// Prendre le premier message d’erreur GraphQL exploitable.
function graphqlErrorMessage(errors) {
  const list = Array.isArray(errors) ? errors : []
  for (const error of list) {
    const message = error && typeof error === 'object' ? String(error.message ?? '').trim() : ''
    if (message) return message
  }
  return ''
}

// Normaliser les objets partiels renvoyés par gh api graphql et qualifier les erreurs de la forge.
export function parsePrSearch(stdout, say = serverCopy(), { direct = false } = {}) {
  const text = String(stdout ?? '').trim()
  if (!text) {
    return { ok: false, error: say('fr.renvoye_une_reponse_vide_verifiez_proxy') }
  }
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    return { ok: false, error: say('fr.reponse_contient_json_invalide_verifiez_proxy') }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: say('fr.reponse_doit_etre_objet_json') }
  }
  const search = direct ? payload.data?.repository?.pullRequests : payload.data?.search
  if (!search || typeof search !== 'object') {
    // Classer le refus sans enregistrer le contenu distant dans la veille.
    const why = graphqlErrorMessage(payload.errors)
    return { ok: false, error: why ? githubFailureText(why, say) : say('fr.champ_data_search_est_absent_reponse') }
  }
  const nodes = Array.isArray(search.nodes) ? search.nodes : []
  // Les curseurs absents d’une liste tronquée doivent être conservés.
  const hasNextPage = Boolean(search.pageInfo && search.pageInfo.hasNextPage === true)
  const total = direct ? search.totalCount : search.issueCount
  // Une erreur GraphQL peut masquer des nœuds. Préserver les curseurs même si une partie
  // seulement de la réponse a échoué (#58).
  const partial = (Array.isArray(payload.errors) && payload.errors.length > 0)
    || !Array.isArray(search.nodes)
    || ((search.pageInfo !== undefined || total !== undefined || nodes.length >= 100)
      && typeof search.pageInfo?.hasNextPage !== 'boolean')
    || (total !== undefined && (!Number.isSafeInteger(total) || total < nodes.length))
    || nodes.some(node => !Number.isSafeInteger(node?.number) || node.number < 1
      || (direct && typeof node.viewerDidAuthor !== 'boolean'))
  const prs = []
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    if (direct && node.viewerDidAuthor !== true) continue
    // Une issue présente dans l’union GraphQL ne fournit aucun numéro dans le fragment PullRequest.
    if (!Number.isFinite(node.number)) continue
    const number = node.number
    // Le dernier commit est imbriqué dans un nœud PullRequestCommit.
    const latestCommit = node.commits && Array.isArray(node.commits.nodes) && node.commits.nodes[0]
      ? node.commits.nodes[0].commit
      : null
    prs.push({
      number,
      title: String(node.title ?? ''),
      isDraft: node.isDraft === true,
      // La notification identifie également la branche source.
      headRef: node.headRefName ? String(node.headRefName) : null,
      // Le dépôt source peut avoir été supprimé.
      headRepo: node.headRepository && node.headRepository.nameWithOwner
        ? String(node.headRepository.nameWithOwner)
        : null,
      baseRepo: node.baseRepository && node.baseRepository.nameWithOwner
        ? String(node.baseRepository.nameWithOwner)
        : null,
      comments: normalizePrComments(node.comments),
      // Le signal de pagination des commentaires empêche de valider des échanges non lus (#35).
      commentsTruncated: Boolean(
        node.comments && node.comments.pageInfo && node.comments.pageInfo.hasPreviousPage === true,
      ),
      // Un SHA absent indique que ce canal est indisponible.
      headOid: latestCommit && latestCommit.oid ? String(latestCommit.oid) : (node.headRefOid ? String(node.headRefOid) : ''),
      // Un auteur inconnu ne justifie pas un réveil pour un nouveau commit.
      headAuthor: latestCommit
        && latestCommit.author && latestCommit.author.user && latestCommit.author.user.login
        ? String(latestCommit.author.user.login)
        : '',
      reviews: normalizePrReviews(node.reviews),
      // Les revues ont leur propre pagination, distincte de celle des commentaires (#35).
      reviewsTruncated: Boolean(
        node.reviews && node.reviews.pageInfo && node.reviews.pageInfo.hasPreviousPage === true,
      ),
    })
  }
  return {
    ok: true, prs, hasNextPage: hasNextPage || partial, partial,
    endCursor: search.pageInfo?.endCursor, total,
    count: nodes.length,
  }
}

// Normaliser les avis, leur état et les commentaires dans le code sans mélanger les curseurs.
function normalizePrReviews(reviews) {
  const nodes = reviews && Array.isArray(reviews.nodes) ? reviews.nodes : []
  const out = []
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    const inline = Number(node.comments && node.comments.totalCount)
    out.push({
      // Les identifiants de revue et de commentaire appartiennent à deux suites indépendantes.
      id: Number(node.databaseId),
      author: node.author && node.author.login ? String(node.author.login) : '',
      state: node.state ? String(node.state) : '',
      submittedAt: node.submittedAt ? String(node.submittedAt) : '',
      inlineCount: Number.isFinite(inline) && inline > 0 ? Math.trunc(inline) : 0,
    })
  }
  return out
}

// Les commentaires sans auteur restent lisibles après la suppression d’un compte.
function normalizePrComments(comments) {
  const nodes = comments && Array.isArray(comments.nodes) ? comments.nodes : []
  const out = []
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    out.push({
      // Seul databaseId est un identifiant numérique ordonnable.
      id: Number(node.databaseId),
      author: node.author && node.author.login ? String(node.author.login) : '',
      createdAt: node.createdAt ? String(node.createdAt) : '',
      body: node.body === undefined || node.body === null ? '' : String(node.body),
    })
  }
  return out
}

// Résumer chaque commentaire sur une seule ligne. Conserver la fin du texte, souvent décisive.
// Le panneau adapte la longueur à l’espace disponible.
export function formatPrCommentLine(comment) {
  if (!comment || typeof comment !== 'object') return ''
  // Un seul préfixe @ par identifiant.
  const author = String(comment.author ?? '').trim().replace(/^@+/, '')
  const at = String(comment.createdAt ?? '').trim()
  // Réduire les sauts de ligne et les suites d’espaces à un espace.
  const body = String(comment.body ?? '').replace(/\s+/g, ' ').trim()
  const head = [author ? '@' + author : '', at].filter(Boolean).join(' ')
  if (!head) return body
  return body ? head + ': ' + body : head
}
