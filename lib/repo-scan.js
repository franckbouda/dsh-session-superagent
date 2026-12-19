import { serverCopy } from './server-copy.js'

// Diagnostic en lecture seule de watch_doctor. Repérer les dépôts accessibles en écriture et les éléments ouverts
// sans veille adaptée. Distinguer les demandes d’autres personnes des travaux ouverts par le compte courant.
// La liste des dépôts vient de REST. Les lectures GraphQL regroupées évitent une requête par dépôt.
// GraphQL sépare les collections issues et pullRequests, chacune doit donc être interrogée.

// Limiter la taille de chaque requête à 50 dépôts. Un diagnostic de 58 dépôts demande ainsi deux lots GraphQL.
export const REPO_SCAN_BATCH = 50

// Traiter plusieurs lots en parallèle pour limiter les temps d’attente tout en respectant les limites
// de concurrence de GitHub, particulièrement sensibles sur les grands comptes.
export const REPO_SCAN_CONCURRENCY = 4
// Au-delà du nombre de dépôts affichés individuellement, présenter un total.
export const REPO_SCAN_MAX_LIST = 10
// Borner chaque appel à gh pour préserver la disponibilité de watch_doctor.
export const REPO_SCAN_TIMEOUT_MS = 20000
// Maximum de détails d’éléments ouverts par page GitHub.
export const REPO_SCAN_PAGE = 100

const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

// Valider owner/name avant la construction de la requête GraphQL et exclure les segments . et ..
export function isValidRepoName(name) {
  if (typeof name !== 'string') return false
  const text = name.trim()
  if (!REPO_NAME.test(text)) return false
  const [owner, repo] = text.split('/')
  return owner !== '.' && owner !== '..' && repo !== '.' && repo !== '..'
}

// La combinaison gh api --paginate --jq produit un objet JSON par ligne pour user/repos.
// Accepter aussi un tableau JSON complet pour les sources qui n’utilisent pas cette projection.
export function parseRepoList(stdout) {
  const text = String(stdout ?? '')
  const rows = []
  const bad = []
  const push = (row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return
    const full = typeof row.full_name === 'string' ? row.full_name.trim() : ''
    if (!isValidRepoName(full)) return
    rows.push({
      repo: full,
      // Accepter la projection --jq et le format REST natif avec permissions.push.
      push: row.push === true || (row.permissions && row.permissions.push === true),
      fork: row.fork === true,
      archived: row.archived === true,
      disabled: row.disabled === true,
    })
  }
  const trimmed = text.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) { for (const row of parsed) push(row); return { repos: rows, bad } }
    } catch { /* Essayer ensuite la lecture ligne par ligne. */ }
  }
  for (const line of text.split(String.fromCharCode(10))) {
    const one = line.trim()
    if (!one) continue
    try {
      push(JSON.parse(one))
    } catch {
      bad.push(one.slice(0, 80))
    }
  }
  return { repos: rows, bad }
}

// Retenir les dépôts accessibles en écriture en excluant les forks et les dépôts archivés ou désactivés.
export function permissionedRepos(repos) {
  const out = []
  const seen = new Set()
  for (const row of repos || []) {
    if (!row || row.push !== true) continue
    if (row.fork === true || row.archived === true || row.disabled === true) continue
    const key = row.repo.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(row.repo)
  }
  return out
}

// Distinguer les veilles de tickets des veilles de demandes de fusion. Suivre uniquement les revues
// d’un dépôt ne protège pas contre un nouveau ticket passé inaperçu.
export function summarizeWatched(watchers) {
  const map = new Map()
  for (const entry of watchers || []) {
    if (!entry || typeof entry !== 'object') continue
    // Un même chemin peut exister sur GitHub, Gitee et GitLab. Limiter le diagnostic aux veilles GitHub (#102).
    if (entry.provider === 'gitee' || entry.provider === 'gitlab') continue
    const repo = String(entry.repo || '').trim()
    if (!repo) continue
    const key = repo.toLowerCase()
    const row = map.get(key) || { repo, hasIssue: false, hasPr: false }
    const isPr = entry.kind === 'pr' || String(entry.id || '').startsWith('pr:')
    if (isPr) row.hasPr = true
    else row.hasIssue = true
    map.set(key, row)
  }
  return map
}

// Retenir les dépôts dépourvus de veille ou dont seules les demandes de fusion sont suivies.
export function planRepoScan({ permissioned = [], watched } = {}) {
  const watchedMap = watched instanceof Map ? watched : summarizeWatched([])
  const uncovered = []
  const partial = []
  for (const repo of permissioned) {
    const key = String(repo).toLowerCase()
    const row = watchedMap.get(key)
    if (!row) { uncovered.push(repo); continue }
    if (row.hasPr && !row.hasIssue) partial.push(repo)
  }
  return { uncovered, partial }
}

// Interroger en une passe les décomptes et les auteurs de plusieurs dépôts via les alias GraphQL.
// Les seuls totaux imposeraient un second appel pour identifier les demandes externes.
export function buildRepoScanQuery(repos) {
  const parts = ['query {', '  viewer { login }']
  repos.forEach((repo, index) => {
    const [owner, name] = String(repo).split('/')
    parts.push('  r' + index + ': repository(owner: ' + JSON.stringify(owner) + ', name: ' + JSON.stringify(name) + ') {'
      + ' nameWithOwner'
      // Le numéro et l’auteur suffisent à la classification. Éviter de transférer les titres.
      + ' issues(states: OPEN, first: ' + REPO_SCAN_PAGE + ') { totalCount nodes { number author { login } } }'
      + ' pullRequests(states: OPEN, first: ' + REPO_SCAN_PAGE + ') { totalCount nodes { number author { login } } }'
      + ' }')
  })
  parts.push('}')
  return parts.join(String.fromCharCode(10))
}

function normalizeConnection(connection) {
  const totalRaw = connection && connection.totalCount !== undefined ? Number(connection.totalCount) : 0
  const total = Number.isFinite(totalRaw) ? Math.max(0, Math.trunc(totalRaw)) : 0
  const nodes = Array.isArray(connection && connection.nodes) ? connection.nodes : []
  const items = []
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    const number = Number(node.number)
    if (!Number.isFinite(number)) continue
    items.push({
      number,
      title: typeof node.title === 'string' ? node.title : '',
      // Un compte supprimé peut laisser author à null. Le ranger parmi les auteurs inconnus.
      author: node.author && typeof node.author.login === 'string' ? node.author.login : '',
    })
  }
  return { total, items }
}

// Extraire le premier message exploitable de la liste d’erreurs GraphQL.
function firstError(errors) {
  if (!Array.isArray(errors)) return ''
  for (const error of errors) {
    const text = error && typeof error === 'object' ? String(error.message || '').trim() : ''
    if (text) return text
  }
  return ''
}

// Un projet supprimé ou devenu inaccessible peut échouer indépendamment des autres dans un même lot.
// Préserver les réponses valides et consigner les dépôts manquants dans missing.
export function parseRepoScan(stdout, say = serverCopy()) {
  const text = String(stdout ?? '').trim()
  if (!text) return { ok: false, viewer: '', repos: {}, missing: [], errors: [say('fr.renvoye_une_reponse_vide')] }
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    return { ok: false, viewer: '', repos: {}, missing: [], errors: [say('fr.reponse_contient_json_invalide')] }
  }
  const data = payload && payload.data
  if (!data || typeof data !== 'object') {
    return { ok: false, viewer: '', repos: {}, missing: [], errors: [firstError(payload && payload.errors) || say('fr.champ_data_est_absent_reponse')] }
  }
  const viewer = data.viewer && typeof data.viewer.login === 'string' ? data.viewer.login : ''
  const repos = {}
  const missing = []
  for (const [key, value] of Object.entries(data)) {
    if (key === 'viewer') continue
    if (!value || typeof value !== 'object' || typeof value.nameWithOwner !== 'string') {
      missing.push(key)
      continue
    }
    repos[value.nameWithOwner] = {
      issues: normalizeConnection(value.issues),
      prs: normalizeConnection(value.pullRequests),
    }
  }
  return { ok: true, viewer, repos, missing, errors: [] }
}

// Classer les éléments par auteur externe, compte courant, auteur inconnu ou dépôt inaccessible.
// La comparaison avec viewer.login respecte l’identité effectivement utilisée par gh.
export function classifyRepoScan({ permissioned = [], watched, scan = {}, viewer = '', scanned = null } = {}) {
  const plan = planRepoScan({ permissioned, watched })
  const me = String(viewer || '').trim().toLowerCase()
  const data = (scan && scan.repos) || {}
  // #103 : `scanned` = les repos effectivement interrogés (le lot `target`). Un repo
  // laissé HORS quota (jamais interrogé) ne doit pas finir dans `failed` (réservé aux
  // erreurs d'API réelles) — il est déjà compté par `truncated`. `null` = comportement
  // antérieur (tout repo sans données compté failed), pour la compatibilité ascendante.
  const scannedSet = Array.isArray(scanned) ? new Set(scanned.map((r) => String(r).toLowerCase())) : null
  const isScanned = (repo) => !scannedSet || scannedSet.has(String(repo).toLowerCase())
  let selfRepos = 0
  const mk = (repo, issues, prs) => {
    const externalItems = []
    const selfItems = []
    const unknownItems = []
    const take = (connection, kind) => {
      for (const item of connection.items) {
        const author = String(item.author || '').trim()
        const row = { kind, number: item.number, title: item.title, author }
        if (!author) unknownItems.push(row)
        else if (author.toLowerCase() === me) selfItems.push(row)
        else externalItems.push(row)
      }
      // Quand totalCount dépasse le nombre de détails lus, ranger l’excédent parmi les auteurs inconnus.
      const extra = Math.max(0, connection.total - connection.items.length)
      return extra
    }
    const extraIssues = take(issues, 'issue')
    const extraPrs = take(prs, 'pr')
    return {
      repo,
      issueCount: issues.total,
      prCount: prs.total,
      total: issues.total + prs.total,
      external: externalItems,
      self: selfItems,
      unknown: unknownItems,
      unclassified: extraIssues + extraPrs,
    }
  }

  const external = []
  const selfOnly = []
  const unknownOnly = []
  const failed = []
  let selfTotal = 0
  const consider = (repo) => {
    const entry = Object.entries(data).find(([key]) => String(key).toLowerCase() === repo.toLowerCase())
    // #103 : hors quota (jamais interrogé) → pas une erreur d'API ; déjà compté par truncated.
    if (!entry) { if (isScanned(repo)) failed.push(repo); return }
    const [, value] = entry
    const row = mk(repo, value.issues, value.prs)
    if (row.total === 0) return
    selfTotal += row.self.length
    if (row.external.length > 0) {
      external.push(row)
      // Le même dépôt peut cumuler des demandes externes et des éléments ouverts par le compte courant.
      if (row.self.length > 0) selfRepos += 1
      return
    }
    if (row.unknown.length > 0 || row.unclassified > 0) {
      unknownOnly.push(row)
      return
    }
    if (row.self.length > 0) { selfOnly.push(row); selfRepos += 1 }
  }
  for (const repo of plan.uncovered) consider(repo)
  // Signaler une absence de suivi des tickets uniquement si au moins un ticket est ouvert.
  const partial = []
  for (const repo of plan.partial) {
    const entry = Object.entries(data).find(([key]) => String(key).toLowerCase() === repo.toLowerCase())
    if (!entry) { if (isScanned(repo)) failed.push(repo); continue } // #103 : hors quota → skip
    const value = entry[1]
    if (value.issues.total === 0) continue
    const row = mk(repo, value.issues, value.prs)
    partial.push(row)
    selfTotal += row.self.length
  }

  return {
    covered: permissioned.length,
    watchedCount: watched instanceof Map ? watched.size : 0,
    unwatched: plan.uncovered.length,
    withOpen: external.length + selfOnly.length + unknownOnly.length,
    external,
    selfOnly,
    unknownOnly,
    partial,
    failed,
    selfTotal,
    selfRepos,
    viewer: String(viewer || ''),
    missing: Array.isArray(scan.missing) ? scan.missing : [],
  }
}

// Partager le même format de décompte entre les demandes externes et les travaux du compte courant.
function countLine(repo, issueCount, prCount, say) {
  const parts = []
  if (issueCount > 0) parts.push('issue ' + issueCount)
  if (prCount > 0) parts.push('PR ' + prCount)
  return say('fr.total', repo, issueCount + prCount, parts.join(' / '))
}

// Garder les préfixes OK, WARN, FAIL et INFO de watch_doctor. Chaque ligne devient une entrée autonome
// de checks dans la sortie JSON et doit rester compréhensible hors contexte.
export function formatRepoScanLines(result, options = {}) {
  const say = options.say || serverCopy()
  const max = Number.isFinite(Number(options.max)) ? Math.max(1, Math.trunc(Number(options.max))) : REPO_SCAN_MAX_LIST
  const lines = []
  if (!result || result === null) return lines
  // Indiquer le motif si le mode hors ligne, l’authentification ou la lecture empêchent l’analyse.
  if (result.reason) {
    lines.push(say('fr.info_recherche_des_depots_sans_veille', result.reason))
    return lines
  }
  const external = Array.isArray(result.external) ? result.external : []
  const selfOnly = Array.isArray(result.selfOnly) ? result.selfOnly : []
  const unknownOnly = Array.isArray(result.unknownOnly) ? result.unknownOnly : []
  const partial = Array.isArray(result.partial) ? result.partial : []
  const failed = Array.isArray(result.failed) ? result.failed : []

  const shown = external.slice(0, max)
  if (external.length > 0) {
    lines.push(say('fr.warn_depots_sans_veille_contenant_des', external.length, external.reduce((sum, row) => sum + row.external.length, 0)))
    for (const row of shown) {
      lines.push(countLine(row.repo, row.external.filter((item) => item.kind === 'issue').length,
        row.external.filter((item) => item.kind === 'pr').length, say))
      lines.push('    watch_start repo=' + row.repo)
    }
    if (external.length > shown.length) {
      lines.push(say('fr.info_autres_depots_contenant_des_contributions', external.length - shown.length, shown.length))
    }
  } else if (result.unwatched > 0 && !result.reason) {
    lines.push(say('fr.aucun_element_ouvert_par_utilisateur_externe', result.unwatched))
  }

  if (unknownOnly.length > 0) {
    const items = unknownOnly.reduce((sum, row) => sum + row.unknown.length + row.unclassified, 0)
    lines.push(say('fr.warn_elements_ouverts_dont_auteur_est', items, unknownOnly.length))
  }

  // Résumer en nombre les éléments ouverts par le compte courant. Les demandes externes conservent le détail.
  if (Number(result.selfTotal) > 0) {
    const pure = selfOnly.reduce((sum, row) => sum + row.self.length, 0)
    lines.push(say('fr.info_contributions_votre_compte_encore_ouvertes', result.selfRepos || selfOnly.length, result.selfTotal))
    const mixed = (result.selfRepos || selfOnly.length) - selfOnly.length
    // Préciser le chevauchement seulement si les deux catégories coexistent sur un même dépôt.
    if (pure > 0 && mixed > 0) {
      lines.push(say('fr.info_depots_contiennent_uniquement_vos_propres', selfOnly.length, pure, mixed))
    }
  }

  for (const row of partial) {
    lines.push(say('fr.warn_seules_les_sont_suivies_dans', row.repo, row.issueCount))
  }

  if (failed.length > 0) {
    lines.push(say('fr.info_echec_recherche_dans_depots_les', failed.length, failed.slice(0, 3).join(', ')))
  }

  // Signaler la borne appliquée pour ne pas présenter une analyse partielle comme exhaustive.
  if (Number(result.truncated) > 0) {
    lines.push(say('fr.info_recherche_limitee_aux_depots_dont', result.scanned, result.truncated))
  }

  if (result.covered !== undefined) {
    lines.push(say('fr.info_depots_accessibles_suivis_sans_veille', result.covered, result.watchedCount, result.unwatched, result.withOpen, result.apiCalls || 0, result.viewer || say('fr.inconnu')))
  }
  return lines
}

// Structure repoScan ajoutée à la racine du résultat JSON de watch_doctor.
export function repoScanPayload(result) {
  if (!result) return { scanned: false, reason: 'Non exécuté' }
  if (result.reason) return { scanned: false, reason: String(result.reason) }
  return {
    scanned: true,
    viewer: String(result.viewer || ''),
    covered: Number(result.covered) || 0,
    watched: Number(result.watchedCount) || 0,
    unwatched: Number(result.unwatched) || 0,
    withOpen: Number(result.withOpen) || 0,
    apiCalls: Number(result.apiCalls) || 0,
    scannedRepos: Number(result.scanned) || 0,
    truncated: Number(result.truncated) || 0,
    selfTotal: Number(result.selfTotal) || 0,
    selfRepos: Number(result.selfRepos) || 0,
    failed: (result.failed || []).map(String),
    external: (result.external || []).map((row) => ({
      repo: row.repo,
      issues: row.external.filter((item) => item.kind === 'issue').length,
      prs: row.external.filter((item) => item.kind === 'pr').length,
      items: row.external.slice(0, 10).map((item) => ({ kind: item.kind, number: item.number, author: item.author })),
    })),
    selfOnly: (result.selfOnly || []).map((row) => ({
      repo: row.repo, issues: row.issueCount, prs: row.prCount,
    })),
    partial: (result.partial || []).map((row) => ({ repo: row.repo, issues: row.issueCount })),
  }
}

// Projeter les champs nécessaires au filtrage et au diagnostic, à raison d’un objet JSON par ligne.
export const REPO_LIST_JQ = '.[] | {full_name: .full_name, push: (.permissions.push == true), fork: .fork, archived: .archived, disabled: .disabled}'

// Examiner les dépôts par date de dernière mise à jour de branche décroissante. Signaler ceux exclus par la limite.
export const REPO_SCAN_MAX_REPOS = 200

// Injecter exec(args, { input }) pour tester le diagnostic hors ligne avec les mêmes champs code, stdout et stderr
// que l’exécution réelle de gh dans index.js. Seuls une lecture REST et des requêtes GraphQL sont autorisés.
export async function runRepoScan({ exec, watchers, limit = REPO_SCAN_MAX_REPOS, batch = REPO_SCAN_BATCH, say = serverCopy() } = {}) {
  if (typeof exec !== 'function') return { reason: say('fr.erreur_interne_service_execution_absent') }
  const watched = watchers instanceof Map ? watchers : summarizeWatched(watchers)
  let apiCalls = 0

  // Conserver user/repos comme source de la liste. Une comparaison historique a relevé 90 entrées REST
  // contre 82 via viewer.repositories. Les huit dépôts manquants relevaient de permissions d’équipe héritées
  // d’une organisation et incluaient une demande externe ouverte.
  const list = await exec(['api', '--paginate', '--jq', REPO_LIST_JQ,
    'user/repos?sort=pushed&direction=desc&per_page=100'])
  if (!list || Number(list.code) !== 0) {
    const detail = String((list && (list.stderr || list.stdout)) || '').trim().slice(0, 100)
    return { reason: say('fr.echec_lecture_des_depots_accessibles') + (detail ? '. ' + detail : ''), apiCalls }
  }
  const parsedList = parseRepoList(list.stdout)
  // Compter les appels REST de pagination par lots de 100 dépôts.
  apiCalls += Math.max(1, Math.ceil(parsedList.repos.length / REPO_SCAN_PAGE))
  const permissioned = permissionedRepos(parsedList.repos)
  const plan = planRepoScan({ permissioned, watched })
  const queue = []
  const seenKey = new Set()
  for (const repo of [...plan.uncovered, ...plan.partial]) {
    const key = repo.toLowerCase()
    if (seenKey.has(key)) continue
    seenKey.add(key)
    queue.push(repo)
  }
  const truncated = Math.max(0, queue.length - Math.max(0, Math.trunc(Number(limit) || REPO_SCAN_MAX_REPOS)))
  const target = queue.slice(0, Math.max(0, Math.trunc(Number(limit) || REPO_SCAN_MAX_REPOS)))

  const size = Math.max(1, Math.trunc(Number(batch) || REPO_SCAN_BATCH))
  const chunks = []
  for (let i = 0; i < target.length; i += size) chunks.push(target.slice(i, i + size))

  // Chaque lot s’exécute dans un processus gh indépendant. La fusion des résultats et le compte
  // des entrées manquantes ne dépendent pas de l’ordre d’arrivée.
  const outcomes = new Array(chunks.length)
  apiCalls += chunks.length
  let next = 0
  const worker = async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= chunks.length) return
      const query = buildRepoScanQuery(chunks[index])
      let res = null
      try {
        res = await exec(['api', 'graphql', '--input', '-'], { input: JSON.stringify({ query }) })
      } catch (error) {
        outcomes[index] = { ok: false, error: String((error && error.message) || error).slice(0, 100) }
        continue
      }
      if (!res || Number(res.code) !== 0) {
        outcomes[index] = { ok: false, error: String((res && (res.stderr || res.stdout)) || '').trim().slice(0, 100) }
        continue
      }
      outcomes[index] = parseRepoScan(res.stdout, say)
    }
  }
  const lanes = Math.min(REPO_SCAN_CONCURRENCY, Math.max(1, chunks.length))
  await Promise.all(Array.from({ length: lanes }, () => worker()))

  const repos = {}
  const unionMissing = []
  let viewer = ''
  let lastError = ''
  let okBatches = 0
  for (const one of outcomes) {
    if (!one) continue
    if (!one.ok) { lastError = one.error || (one.errors && one.errors[0]) || lastError; continue }
    okBatches += 1
    if (!viewer && one.viewer) viewer = one.viewer
    Object.assign(repos, one.repos)
    unionMissing.push(...one.missing)
  }

  // Si au moins un lot a réussi, classifier les autres dépôts comme indisponibles.
  if (target.length > 0 && okBatches === 0) {
    return { reason: say('fr.echec_requete_graphql_sur_les_elements') + (lastError ? '. ' + lastError : ''), apiCalls }
  }

  const result = classifyRepoScan({ permissioned, watched, scan: { repos, missing: unionMissing }, viewer, scanned: target })
  result.apiCalls = apiCalls
  // Rappeler au lecteur la limite de couverture appliquée à cette analyse.
  result.truncated = truncated
  result.scanned = target.length
  return result
}
