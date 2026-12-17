#!/usr/bin/env node
// Préserver l’attribution des contributions externes en ignorant les commits de fusion.
// Pour un commit repris sur une autre demande de fusion, identifier la demande de l’auteur original avec
// --against ou dans la liste des demandes ouvertes. Exiger une référence à cette demande.
// Lorsqu’un commit cite un ticket avec du code proposé par un compte externe, vérifier la mention Co-authored-by
// du contributeur. L’exception Attribution-Skip: @login #N ne vaut que pour la personne et la référence
// indiquées.
// Exemple de contrôle avec une référence précise
// node scripts/check-pr-attribution.mjs --pr 49 --against 41 --repo owner/name
// Le code de sortie vaut 0 en cas de réussite ou sans contexte de PR, 1 pour une attribution manquante et 2 pour
// une erreur d’appel ou de service.
// Les jetons GH_TOKEN et GITHUB_TOKEN passent par l’environnement de gh ou l’en-tête du transport injecté. Les
// tests emploient des services simulés.
import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const API = 'https://api.github.com'
const PRIVILEGED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER'])
const CODE_FENCE_OPEN = /^[ \t]*```[ \t]*(diff|js|javascript|ts)\b.*$/i
const CODE_FENCE_CLOSE = /^[ \t]*```[ \t]*$/
const SOURCE_LOCATION = /^[`'\"([{\uff08\u3010\s]*[A-Za-z0-9_@./\\-]+\.(?:js|mjs|ts)(?::\d+(?:-\d+)?|#L\d+(?:-L\d+)?)?/i
const CONTRIBUTION_CONTEXT = /proposition|propos[eé]|suggestion|correctif|corriger|remplacer|modification|implémentation|\p{Script=Han}{2,8}(?=[ : :]?\s*`{3}(?:diff|js|ts))|\b(?:solution|patch|fix|replace|replacement|recommend(?:ation)?|proposed\s+(?:change|fix)|implementation\s+plan)\b/iu
const ATTRIBUTION_SKIP = /^[ \t]*Attribution-Skip:[ \t]*@?([A-Za-z0-9][A-Za-z0-9-]*)[ \t]+#(\d+)[ \t]*$/gim
const CO_AUTHOR = /^[ \t]*Co-authored-by:[ \t]*(.+?)[ \t]*$/gim
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export const USAGE = [
  'node scripts/check-pr-attribution.mjs --pr <numéro> [--against <origine>] --repo <owner/name>',
  'Renvoyer les commits du contributeur vers sa demande initiale.',
  'Créditer les auteurs de code cité avec Co-authored-by.',
  'Une dérogation motivée se déclare avec Attribution-Skip: @login #N.',
  'Codes de sortie 0 si le contrôle réussit ou est inapplicable, 1 si une attribution manque, 2 si une option ou la requête échoue.',
  'GH_TOKEN et GITHUB_TOKEN restent dans l’environnement. Aucun jeton dans les arguments.',
].join('\n')

// Distinguer une mauvaise utilisation de la commande d’un refus de la forge.
export class UsageError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UsageError'
  }
}

// Le message de l’erreur GitHub est expurgé avant affichage.
export class ApiError extends Error {
  constructor(message, { status = 0, path = '', cause } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.path = path
    if (cause) this.cause = cause
  }
}

// Masquer les jetons connus et les identifiants courants avant toute sortie dans un journal.
export function redactSecret(text, token = '') {
  let value = String(text ?? '')
  if (token) value = value.split(token).join('***')
  return value.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '***')
}

// Interpréter --pr N --against M --repo owner/name et rejeter les options inconnues.
export function parseArgs(argv = []) {
  const parsed = { pr: null, against: null, repo: null, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      parsed.help = true
      continue
    }
    if (arg === '--pr' || arg === '--against' || arg === '--repo') {
      const value = argv[index + 1]
      if (value == null || value === '') throw new UsageError(`${arg} sans valeur`)
      index += 1
      if (arg === '--repo') {
        if (!REPO_PATTERN.test(value)) throw new UsageError(`--repo attend owner/name, reçu ${value}`)
        parsed.repo = value
      } else {
        const number = Number(value)
        if (!Number.isInteger(number) || number <= 0) throw new UsageError(`${arg} doit être un entier positif, reçu ${value}`)
        parsed[arg.slice(2)] = number
      }
      continue
    }
    throw new UsageError(`Option inconnue, ${arg}`)
  }
  return parsed
}

// Extraire les mentions #N sans doublon. Le langage C#11 doit rester distinct d’une référence comme (#39).
export function referencedNumbers(message) {
  const numbers = new Set()
  const pattern = /(^|[^\w#&])#(\d+)(?!\d)/g
  for (const match of String(message || '').matchAll(pattern)) numbers.add(Number(match[2]))
  return [...numbers]
}

// L’exception Attribution-Skip: @login #N s’applique uniquement à la paire compte et référence.
export function parseAttributionSkips(message) {
  const skips = []
  for (const match of String(message || '').matchAll(ATTRIBUTION_SKIP)) {
    skips.push({ login: match[1], ref: Number(match[2]) })
  }
  return skips
}

// Retrouver le compte dans le nom ou la partie locale de l’adresse du Co-authored-by, y compris au format
// 123+login.
export function coAuthorLogins(message) {
  const logins = new Set()
  for (const match of String(message || '').matchAll(CO_AUTHOR)) {
    const value = match[1].trim()
    const email = value.match(/<([^>]*)>/)?.[1]?.trim() || ''
    const name = value.replace(/<[^>]*>/, '').trim()
    for (const candidate of [name, email.split('@')[0]]) {
      const login = candidate.replace(/^\d+\+/, '').trim()
      if (login) logins.add(login.toLowerCase())
    }
  }
  return logins
}

// Exiger un contexte de contribution à l’ouverture du bloc, sur l’une des deux lignes non vides précédentes ou
// dans le dernier titre Markdown.
function hasContributionContext(lines, index) {
  const context = [lines[index]]
  let nearby = 0
  for (let cursor = index - 1; cursor >= 0 && nearby < 2; cursor -= 1) {
    const line = lines[cursor].trim()
    if (CODE_FENCE_CLOSE.test(line) || CODE_FENCE_OPEN.test(line)) break
    if (line) {
      context.push(line)
      nearby += 1
    }
  }
  for (let cursor = index - 1, scanned = 0; cursor >= 0 && scanned < 20; cursor -= 1, scanned += 1) {
    const line = lines[cursor].trim()
    if (CODE_FENCE_CLOSE.test(line) || CODE_FENCE_OPEN.test(line)) break
    if (/^#{1,6}\s+/.test(line)) {
      context.push(line)
      break
    }
  }
  return CONTRIBUTION_CONTEXT.test(context.join('\n'))
}

// Une différence au format diff constitue un candidat. Pour les extraits JS et TS, distinguer la description du
// code existant d’un changement proposé. Une référence à l’emplacement source peut précéder une simple citation.
export function hasCodeBlock(text) {
  const lines = String(text || '').split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const opening = lines[index].match(CODE_FENCE_OPEN)
    if (!opening) continue
    const language = opening[1].toLowerCase()
    let previousIndex = index - 1
    while (previousIndex >= 0 && !lines[previousIndex].trim()) previousIndex -= 1
    const previousLine = (lines[previousIndex] || '').trim()
    const sourceQuote = SOURCE_LOCATION.test(previousLine)
    if (language === 'diff' || (!sourceQuote && hasContributionContext(lines, index))) return true
    // Passer le bloc entier pour éviter de prendre son contenu pour une nouvelle ouverture de code.
    while (index + 1 < lines.length && !CODE_FENCE_CLOSE.test(lines[index + 1])) index += 1
    index += 1
  }
  return false
}

// Les rôles OWNER et MEMBER relèvent de l’équipe du dépôt.
export function isPrivilegedAssociation(association) {
  return PRIVILEGED_ASSOCIATIONS.has(String(association || '').toUpperCase())
}

// Les commits à plusieurs parents représentent des fusions et sont exclus du contrôle.
export function isMergeCommit(commit) {
  return Array.isArray(commit?.parents) && commit.parents.length > 1
}

function sameLogin(left, right) {
  const first = String(left || '').trim().toLowerCase()
  const second = String(right || '').trim().toLowerCase()
  return Boolean(first) && first === second
}

function commitLogin(commit) {
  return commit?.author?.login || null
}

function shortSha(sha) {
  return String(sha || '').slice(0, 7)
}

async function readResponseBody(response) {
  if (typeof response?.text === 'function') {
    const text = await response.text()
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
  if (typeof response?.json === 'function') return response.json()
  return null
}

// Chercher le statut HTTP dans la sortie d’erreur de gh. Un incident local sans réponse donne zéro.
export function ghErrorStatus(text) {
  const value = String(text || '')
  const match = value.match(/\bHTTP\s*(\d{3})\b/i)
    || value.match(/\bstatus(?:\s+code)?\s*[:=]?\s*(\d{3})\b/i)
  return match ? Number(match[1]) : 0
}

// Utiliser la connexion locale de gh et présenter une réponse compatible avec fetch. Fournir le jeton uniquement
// via l’environnement du processus et retirer les identifiants des erreurs.
export async function ghApiResponse(path, options = {}) {
  const execFileImpl = options.execFileImpl || execFile
  const env = options.env || process.env
  const token = options.token || ''
  const timeout = options.timeout || 30_000
  try {
    const { stdout } = await new Promise((resolve, reject) => {
      execFileImpl('gh', ['api', path], {
        encoding: 'utf8',
        env: { ...env, ...(token ? { GH_TOKEN: token } : {}) },
        windowsHide: true,
        timeout,
        maxBuffer: 16 * 1024 * 1024,
      }, (error, stdout, stderr) => {
        if (error) reject({ error, stderr })
        else resolve({ stdout, stderr })
      })
    })
    return { ok: true, status: 200, text: async () => String(stdout || '') }
  } catch (failure) {
    const error = failure?.error || failure
    const stderr = failure?.stderr || error?.stderr || ''
    const reason = error?.message || String(error)
    const detail = redactSecret(String(stderr || reason), token).trim().replace(/\s*\n\s*/g, ' ')
    const status = ghErrorStatus(`${stderr}\n${reason}`)
    return {
      ok: false,
      status,
      text: async () => JSON.stringify({ message: detail || 'Échec de la commande gh api.' }),
    }
  }
}

async function apiJson(path, context) {
  const { token = '', fetchImpl, api } = context
  if (api) {
    try {
      return await api(path)
    } catch (error) {
      if (error instanceof ApiError) throw error
      const reason = redactSecret(error?.message || String(error), token)
      throw new ApiError(`Requête ${path} en échec, ${reason}`, { path, cause: error })
    }
  }
  let response
  try {
    response = fetchImpl
      ? await fetchImpl(API + path, {
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'dsh-pr-attribution-gate',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      })
      : await ghApiResponse(path, context)
  } catch (error) {
    const reason = redactSecret(error?.message || String(error), token)
    throw new ApiError(`Requête ${path} en échec, ${reason}`, { path, cause: error })
  }
  const body = await readResponseBody(response)
  if (!response?.ok) {
    const status = Number(response?.status) || 0
    const detail = body && typeof body === 'object' && body.message
      ? ` : ${redactSecret(body.message, token)}`
      : ''
    throw new ApiError(`HTTP ${status} ${path}${detail}`, { status, path })
  }
  return body
}

async function getPullRequest(repo, number, context) {
  const path = `/repos/${repo}/pulls/${number}`
  const pull = await apiJson(path, context)
  if (!pull || typeof pull !== 'object' || Array.isArray(pull)) {
    throw new ApiError(`Lecture de PR #${number} a échoué, objet attendu`, { path })
  }
  return pull
}

// Lire les listes de commits et de commentaires par pages de 100 éléments jusqu’à épuisement.
async function getPaged(repo, path, context) {
  const items = []
  for (let page = 1; page <= 10; page += 1) {
    const separator = path.includes('?') ? '&' : '?'
    const batch = await apiJson(`${path}${separator}per_page=100&page=${page}`, context)
    if (!Array.isArray(batch)) {
      throw new ApiError(`Lecture de ${path} a échoué, liste attendue`, { path })
    }
    items.push(...batch)
    if (batch.length < 100) break
  }
  return items
}

function getPullRequestCommits(repo, number, context) {
  return getPaged(repo, `/repos/${repo}/pulls/${number}/commits`, context)
}

function getIssue(repo, number, context) {
  return apiJson(`/repos/${repo}/issues/${number}`, context)
}

function getIssueComments(repo, number, context) {
  return getPaged(repo, `/repos/${repo}/issues/${number}/comments`, context)
}

// Relever les comptes externes qui ont fourni du code dans le corps du ticket ou ses commentaires.
function requiredLogins(issue, comments) {
  const required = new Map()
  const sources = [
    { login: issue?.user?.login, association: issue?.author_association, body: issue?.body },
    ...comments.map((comment) => ({
      login: comment?.user?.login,
      association: comment?.author_association,
      body: comment?.body,
    })),
  ]
  for (const source of sources) {
    if (!source.login || isPrivilegedAssociation(source.association)) continue
    if (!hasCodeBlock(source.body)) continue
    required.set(source.login.toLowerCase(), source.login)
  }
  return [...required.values()]
}

function normalizeContext(options) {
  const api = options.api || null
  const fetchImpl = options.fetchImpl || null
  const execFileImpl = options.execFileImpl || execFile
  const env = options.env || process.env
  if (api && typeof api !== 'function') throw new UsageError('api doit être une fonction')
  if (!api && fetchImpl && typeof fetchImpl !== 'function') throw new UsageError('fetchImpl doit être une fonction')
  if (!api && !fetchImpl && typeof execFileImpl !== 'function') throw new UsageError('execFileImpl doit être une fonction')
  const token = options.token || env.GH_TOKEN || env.GITHUB_TOKEN || ''
  return { token, fetchImpl, api, execFileImpl, env }
}

// Conserver le format de résultat utilisé par les tests et la CI, avec le statut, le code de sortie et le détail
// des vérifications réussies, ignorées ou en échec.
export async function checkAttribution(options = {}) {
  const { repo, pr, against = null } = options
  if (pr == null) {
    return {
      status: 'SKIP',
      exitCode: 0,
      reason: 'no-pr-context',
      repo: repo || null,
      pr: null,
      against: against ?? null,
      commitCount: 0,
      failures: [],
      passed: [],
      skipped: [],
    }
  }
  if (!repo) throw new UsageError('Indiquer --repo owner/name')
  const context = normalizeContext(options)
  const failures = []
  const passed = []
  const skipped = []

  const current = await getPullRequest(repo, pr, context)
  const currentAuthor = current?.user?.login || ''
  const commits = await getPullRequestCommits(repo, pr, context)
  for (const commit of commits) {
    if (isMergeCommit(commit)) skipped.push({ type: 'merge', sha: commit.sha })
  }
  const plainCommits = commits.filter((commit) => !isMergeCommit(commit))
  // Le contrôle des commits partagés porte sur les commits à un parent. Les références aux tickets incluent aussi
  // les commits racines.
  const sharedCandidates = plainCommits.filter((commit) => commit?.parents?.length === 1)

  // Pour un commit repris d’une autre demande de fusion, vérifier le renvoi vers la demande d’origine.
  if (against != null) {
    const original = await getPullRequest(repo, against, context)
    const originalAuthor = original?.user?.login || ''
    const originalCommits = await getPullRequestCommits(repo, against, context)
    const originalShas = new Set(
      originalCommits.filter((commit) => commit?.parents?.length === 1).map((commit) => commit.sha),
    )
    for (const commit of sharedCandidates) {
      const author = commitLogin(commit)
      if (!author) {
        skipped.push({ type: 'unlinked-author', sha: commit.sha })
        continue
      }
      if (sameLogin(author, currentAuthor)) {
        passed.push({ type: 'own-commit', sha: commit.sha, login: author })
        continue
      }
      if (!originalShas.has(commit.sha)) {
        passed.push({ type: 'external-new', sha: commit.sha, login: author })
        continue
      }
      if (!sameLogin(author, originalAuthor)) {
        skipped.push({ type: 'shared-other-author', sha: commit.sha })
        continue
      }
      failures.push({
        type: 'shared-commit',
        sha: commit.sha,
        short: shortSha(commit.sha),
        author,
        originalPr: original.number,
        originalAuthor,
      })
    }
  } else {
    // La recherche par SHA peut manquer une demande concurrente. Examiner les commits des demandes ouvertes en
    // présence d’auteurs tiers. Éviter cette requête si tout appartient à l’auteur courant.
    const hasExternalCommit = plainCommits.some((commit) => {
      const author = commitLogin(commit)
      return author && !sameLogin(author, currentAuthor)
    })
    const pullsBySha = new Map()
    if (hasExternalCommit) {
      const openPulls = await getPaged(repo, `/repos/${repo}/pulls?state=open`, context)
      for (const other of openPulls) {
        if (Number(other?.number) === Number(current.number || pr)) continue
        const otherCommits = await getPullRequestCommits(repo, other.number, context)
        for (const otherCommit of otherCommits) {
          if (otherCommit?.parents?.length !== 1 || !otherCommit?.sha) continue
          const related = pullsBySha.get(otherCommit.sha) || []
          related.push(other)
          pullsBySha.set(otherCommit.sha, related)
        }
      }
    }
    for (const commit of sharedCandidates) {
      const author = commitLogin(commit)
      if (!author) {
        skipped.push({ type: 'unlinked-author', sha: commit.sha })
        continue
      }
      if (sameLogin(author, currentAuthor)) {
        passed.push({ type: 'own-commit', sha: commit.sha, login: author })
        continue
      }
      const related = pullsBySha.get(commit.sha) || []
      const original = related.find((item) => sameLogin(item?.user?.login, author))
      if (!original) {
        passed.push({ type: 'external-new', sha: commit.sha, login: author })
        continue
      }
      failures.push({
        type: 'shared-commit',
        sha: commit.sha,
        short: shortSha(commit.sha),
        author,
        originalPr: original.number,
        originalAuthor: original.user.login,
      })
    }
  }

  // Une proposition de code issue d’un ticket externe exige la mention Co-authored-by du contributeur.
  const issueCache = new Map()
  for (const commit of plainCommits) {
    const message = commit?.commit?.message || ''
    for (const ref of referencedNumbers(message)) {
      let record = issueCache.get(ref)
      if (!record) {
        try {
          const issue = await getIssue(repo, ref, context)
          const comments = issue?.pull_request ? [] : await getIssueComments(repo, ref, context)
          record = { issue, comments }
        } catch (error) {
          // Un numéro repris d’un autre dépôt peut ne pas exister ici. Consigner ce cas 404 dans les références
          // ignorées. Propager les refus 401 et 403 ainsi que les erreurs du serveur.
          if (error?.status === 404) record = { missing: true }
          else throw error
        }
        issueCache.set(ref, record)
      }
      if (record.missing) {
        skipped.push({ type: 'missing-issue', ref, sha: commit.sha })
        continue
      }
      if (record.issue?.pull_request) {
        skipped.push({ type: 'pr-reference', ref, sha: commit.sha })
        continue
      }
      const required = requiredLogins(record.issue, record.comments)
      if (required.length === 0) {
        passed.push({ type: 'issue-no-code', ref, sha: commit.sha })
        continue
      }
      const coAuthors = coAuthorLogins(message)
      const skips = parseAttributionSkips(message)
      for (const login of required) {
        if (skips.some((skip) => skip.ref === ref && sameLogin(skip.login, login))) {
          skipped.push({ type: 'attribution-skip', ref, login, sha: commit.sha })
          continue
        }
        if (coAuthors.has(login.toLowerCase())) {
          passed.push({ type: 'co-author', ref, login, sha: commit.sha })
          continue
        }
        failures.push({
          type: 'missing-coauthor',
          sha: commit.sha,
          short: shortSha(commit.sha),
          ref,
          login,
        })
      }
    }
  }

  const status = failures.length > 0 ? 'FAIL' : 'PASS'
  return {
    status,
    exitCode: status === 'FAIL' ? 1 : 0,
    repo,
    pr,
    against: against ?? null,
    currentAuthor,
    commitCount: commits.length,
    failures,
    passed,
    skipped,
  }
}

// Conserver le nom court pour les intégrations existantes et proposer un alias reprenant celui du script.
export { checkAttribution as checkPrAttribution }

// Préciser dans chaque échec la demande d’origine ou le compte dont il manque la mention.
export function formatResult(result) {
  if (!result || result.status === 'SKIP') {
    return 'SKIP Attribution non contrôlée en dehors d’une PR (--pr N absent).'
  }
  const lines = []
  if (result.status === 'FAIL') {
    lines.push(`FAIL PR #${result.pr} attribution incomplète (${result.failures.length} cas)`)
    for (const failure of result.failures) {
      if (failure.type === 'shared-commit') {
        lines.push(
          `  - Commit commun ${failure.short} (auteur @${failure.author}) déjà inclus dans la PR nº ${failure.originalPr}`
          + ` (auteur @${failure.originalAuthor}). Revenir à la PR nº ${failure.originalPr}`,
        )
      } else if (failure.type === 'missing-coauthor') {
        lines.push(
          `  - Commit ${failure.short} cite le ticket nº ${failure.ref} (contribution de @${failure.login}), `
          + `Mention manquante Co-authored-by: ${failure.login}`,
        )
      } else {
        lines.push(`  - ${failure.type} : ${failure.short || failure.sha || ''}`)
      }
    }
    lines.push('  Ajouter `Co-authored-by: <login> <email>` ou, après examen d’un faux positif, `Attribution-Skip: @<login> #<N>`.')
    return lines.join('\n')
  }
  lines.push(
    `PASS PR #${result.pr} attributions vérifiées (${result.commitCount} commits, `
    + `${result.passed.length} retenus et ${result.skipped.length} ignorés)`,
  )
  return lines.join('\n')
}

// Le contrôle utilise gh api par défaut. Les tests injectent api, fetchImpl ou execFileImpl pour rester hors
// ligne.
export async function runCli(argv = [], options = {}) {
  const log = options.log || ((line) => console.log(line))
  const errorLog = options.errorLog || ((line) => console.error(line))
  const env = options.env || process.env
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || ''
  let parsed
  try {
    parsed = parseArgs(argv)
  } catch (error) {
    errorLog(`ERROR ${redactSecret(error?.message || String(error), token)}`)
    return 2
  }
  if (parsed.help) {
    log(USAGE)
    return 0
  }
  if (parsed.pr == null) {
    log('SKIP Attribution non contrôlée en dehors d’une PR (--pr N absent).')
    return 0
  }
  try {
    const result = await checkAttribution({
      ...parsed,
      token,
      env,
      api: options.api,
      fetchImpl: options.fetchImpl,
      execFileImpl: options.execFileImpl,
    })
    log(formatResult(result))
    return result.exitCode
  } catch (error) {
    errorLog(`ERROR ${redactSecret(error?.message || String(error), token)}`)
    return 2
  }
}

const INVOKED_AS_SCRIPT = typeof process.argv[1] === 'string'
  && import.meta.url === pathToFileURL(process.argv[1]).href
if (INVOKED_AS_SCRIPT) {
  const code = await runCli(process.argv.slice(2))
  if (code === 1) process.exitCode = 1
  else if (code !== 0) process.exitCode = code
}
