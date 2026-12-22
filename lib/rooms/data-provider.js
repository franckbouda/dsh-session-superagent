// Chaque fournisseur fournit la liste, la clé et la comparaison des curseurs.
// L’interface publie également les opérations facultatives qu’il prend réellement en charge.
// KB: tool-panel-parity.md
import { createHash } from 'node:crypto'
import { serverCopy } from '../server-copy.js'
import { githubFailureText, parseGhInclude } from '../gh-format.js'
import { redact } from '../redact.js'
import {
  listGiteeItems,
  getGiteeItem,
  fetchGiteeLastComment,
  ensureGiteeLabel,
  addGiteeLabel,
  addGiteeComment,
} from '../gitee.js'
import {
  listGitlabItems,
  getGitlabItem,
  fetchGitlabLastComment,
  ensureGitlabLabel,
  addGitlabLabel,
  addGitlabComment,
  gitlabRepo,
  isValidGitlabLabel,
  GITLAB_COMMENT_REFUSED,
  isSafeGitlabComment,
  gitlabLabelWriteError,
} from '../gitlab.js'

const CAPABILITY_METHOD = { comments: 'listComments', ack: 'acknowledge' }

export class CapabilityError extends Error {
  constructor(provider, capability) {
    super(`Le fournisseur ${provider} ne prend pas en charge la fonctionnalité ${capability}.`)
    this.name = 'CapabilityError'
    this.code = 'CAPABILITY_MISSING'
    this.provider = provider
    this.capability = capability
  }
}

export function defineProvider(spec = {}) {
  const name = String(spec.name || 'anonymous')
  for (const method of ['list', 'keyOf', 'cursorOf', 'compareCursor']) {
    if (typeof spec[method] !== 'function') throw new TypeError(`Il manque la méthode obligatoire ${method} au fournisseur ${name}.`)
  }
  const capabilities = new Set(['issues', ...(Array.isArray(spec.capabilities) ? spec.capabilities : [])])
  if (typeof spec.listComments === 'function') capabilities.add('comments')
  if (typeof spec.acknowledge === 'function') capabilities.add('ack')
  for (const [capability, method] of Object.entries(CAPABILITY_METHOD)) {
    if (capabilities.has(capability) && typeof spec[method] !== 'function') {
      throw new TypeError(`Le fournisseur ${name} déclare ${capability} sans fournir la méthode ${method}.`)
    }
  }
  const frozen = Object.freeze([...capabilities])
  return Object.freeze({
    name,
    capabilities: () => [...frozen],
    list: spec.list,
    keyOf: spec.keyOf,
    cursorOf: spec.cursorOf,
    compareCursor: spec.compareCursor,
    ...(typeof spec.listComments === 'function' ? { listComments: spec.listComments } : {}),
    ...(typeof spec.acknowledge === 'function' ? { acknowledge: spec.acknowledge } : {}),
  })
}

export function requireCapability(provider, capability) {
  if (!provider || !provider.capabilities().includes(capability)) {
    throw new CapabilityError(provider && provider.name || 'unknown', capability)
  }
  const method = CAPABILITY_METHOD[capability]
  return method ? provider[method] : true
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]))
  }
  return value
}

function labelNames(item, ackLabel) {
  const excluded = String(ackLabel || '').toLowerCase()
  return (Array.isArray(item.labels) ? item.labels : [])
    .map((label) => String(label && label.name || label || '').trim())
    .filter(Boolean)
    .filter((name) => name.toLowerCase() !== excluded)
    .sort((left, right) => left.localeCompare(right))
}

export function issueCursor(item = {}, options = {}) {
  const semantic = {
    title: String(item.title || ''),
    body: String(item.body || ''),
    state: String(item.state || ''),
    state_reason: item.state_reason || null,
    author: String(item.user && item.user.login || ''),
    assignees: (Array.isArray(item.assignees) ? item.assignees : []).map((user) => String(user && user.login || '')).sort(),
    labels: labelNames(item, options.ackLabel),
    comments: item.comments === undefined ? null : Number(item.comments) || 0,
    draft: item.draft === true,
    pr: Boolean(item.pull_request),
  }
  return 'h:' + createHash('sha256').update(JSON.stringify(stable(semantic))).digest('hex').slice(0, 20)
}

// Une relecture peut déjà inclure une réponse reçue pendant l’envoi ou avant
// la reprise. N’avancer la position livrée que si le seul changement observé
// est le commentaire de la session. L’étiquette de suivi est exclue du calcul.
function acknowledgedCursor(item, label, ackWindow) {
  const options = { ackLabel: label }
  const { source, comment, limit } = ackWindow || {}
  if (source) {
    if (!comment || !Number.isSafeInteger(item.comments) || item.comments < 1 ||
        issueCursor({ ...item, comments: item.comments - 1 }, options) !== source) return source
  } else if (Number.isSafeInteger(limit) && item.comments > limit) {
    // Une commande manuelle peut précéder la toute première livraison.
    return issueCursor({ ...item, comments: limit }, options)
  }
  return issueCursor(item, options)
}

export function issueKey(item) {
  return `issue:${String(item && item.number || '')}`
}

function compareCursor(left, right) {
  return left === right
}

function ghEnvValue(env) {
  return typeof env === 'function' ? env() : env
}

const changedTarget = 'La veille ou le projet a changé. Vérifiez la cible avant de reprendre.'
const checkedId = (id, expected) => Number.isSafeInteger(id) && id > 0 && (expected == null || String(id) === String(expected))

function githubError(result) {
  if (result.refused) return redact(result.stderr).slice(0, 240)
  return githubFailureText([result.stderr, result.stdout].filter(Boolean).join('\n'))
}

// Une demande confirmée ne permet pas de contourner un archivage intervenu
// depuis la création de la veille. La relecture d'un reçu reste possible.
export async function checkGithubProject(transport, { repo, projectId, isCurrent, write, verified }) {
  const refusal = { code: 1, refused: true, stderr: changedTarget }
  if (isCurrent && !isCurrent()) return refusal
  const target = await transport([repo ? 'repos/' + repo : 'repositories/' + projectId,
    '--jq', '{id, full_name, archived, disabled}'])
  if (target.code !== 0) return { code: target.code, stderr: githubError(target) }
  let data
  try { data = JSON.parse(target.stdout) } catch { return refusal }
  if (!checkedId(data?.id, projectId) || (repo && String(data.full_name).toLowerCase() !== repo.toLowerCase()) ||
    (isCurrent && !isCurrent(data.id))) return refusal
  if (write && (data.archived !== false || data.disabled !== false)) {
    return { ...refusal, stderr: data.archived === true || data.disabled === true
      ? 'Dépôt GitHub archivé ou désactivé. Seule la consultation reste possible.'
      : 'État du dépôt GitHub non confirmé. Écriture suspendue.' }
  }
  verified?.(data)
  return null
}

async function githubAcknowledge(context, run, env) {
  const { repo, number, label, note = '', isCurrent, projectId, readOnly } = context
  const transport = args => run('gh', ['api', '--hostname', 'github.com', ...args], { timeoutMs: 20000, env: ghEnvValue(env) })
  let verifiedId = projectId
  const call = async args => {
    // GitHub adresse les mutations par chemin. Vérifier de nouveau le nom
    // canonique et le numéro du dépôt juste avant chaque appel.
    if (isCurrent || projectId != null) {
      const refusal = await checkGithubProject(transport, {
        repo, projectId: verifiedId, isCurrent, write: args.includes('POST'),
        verified: data => { verifiedId = data.id },
      })
      if (refusal) return { ...refusal, refused: true }
      const error = await context.verifyAccount?.()
      if (error) return { code: 1, refused: true, stderr: error }
      if (isCurrent && !isCurrent()) return { code: 1, refused: true, stderr: changedTarget }
    }
    return transport(args)
  }
  if (!readOnly) {
    const ensured = await call(['-X', 'POST', `repos/${repo}/labels`, '-f', `name=${label}`, '-f', 'color=ededed'])
    if (ensured.code !== 0 && (ensured.refused || !/422|already exists/i.test(String(ensured.stderr || '')))) {
      return { ok: false, stage: 'ensure-label', error: githubError(ensured) }
    }
    const labeled = await call(['-X', 'POST', `repos/${repo}/issues/${number}/labels`, '-f', `labels[]=${label}`])
    if (labeled.code !== 0) return { ok: false, stage: 'label', error: githubError(labeled) }
    if (note) {
      const commented = await call(['-X', 'POST', `repos/${repo}/issues/${number}/comments`, '-f', `body=${note}`])
      if (commented.code !== 0) return { ok: false, stage: 'comment', error: githubError(commented) }
    }
  }
  const readback = await call([`repos/${repo}/issues/${number}`])
  if (readback.code !== 0) return { ok: false, stage: 'readback', error: githubError(readback) }
  try {
    const item = JSON.parse(String(readback.stdout || ''))
    if (!checkedId(item?.number, number) ||
        (item.repository_url != null && String(item.repository_url).toLowerCase() !== 'https://api.github.com/repos/' + repo.toLowerCase()) ||
        (item.repository?.id != null && !checkedId(item.repository.id, verifiedId))) {
      return { ok: false, stage: 'readback', error: 'Le ticket relu sur GitHub ne confirme pas le numéro et le dépôt attendus.' }
    }
    return { ok: true, cursor: acknowledgedCursor(item, label, context.ackWindow) }
  } catch {
    return { ok: false, stage: 'readback', error: 'La relecture du ticket après acquittement a renvoyé un JSON invalide.' }
  }
}

export function createGithubProvider(options = {}) {
  const run = options.run
  if (typeof run !== 'function') throw new TypeError('createGithubProvider exige la fonction run.')
  const env = options.env || {}
  const say = serverCopy()
  return defineProvider({
    name: 'github',
    keyOf: issueKey,
    cursorOf: issueCursor,
    compareCursor,
    list: async ({ repo, etag = '', perPage = 20 } = {}) => {
      const size = Math.max(1, Math.min(100, Number(perPage) || 20))
      const args = ['api', '--include', `repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=${size}`]
      if (etag) args.push('-H', 'If-None-Match: ' + etag)
      const res = await run('gh', args, { timeoutMs: 45000, env: ghEnvValue(env) })
      const parsed = parseGhInclude(res.stdout)
      if (res.code !== 0) {
        return { ok: false, status: parsed.status, code: res.code, error: githubError(res) }
      }
      let items
      try {
        const body = String(parsed.body || '').trim()
        items = body ? JSON.parse(body) : []
      } catch {
        return { ok: false, status: parsed.status, error: say`non-json body`, body: '' }
      }
      if (!Array.isArray(items)) return { ok: false, status: parsed.status, error: 'La réponse de GitHub doit être un tableau JSON.', body: '' }
      return {
        ok: true, items, truncated: items.length >= size,
        status: parsed.status, etag: parsed.etag, body: parsed.body,
        remaining: parsed.remaining, resetAt: parsed.resetAt, retryAfter: parsed.retryAfter,
        pollInterval: parsed.pollInterval,
      }
    },
    acknowledge: (context) => githubAcknowledge(context, run, env),
    ...(typeof options.listComments === 'function' ? { listComments: options.listComments } : {}),
  })
}

export function createGiteeProvider(options = {}) {
  const say = options.say || serverCopy(options.locale)
  const token = String(options.token || '')
  const fetchImpl = options.fetchImpl || globalThis.fetch
  return defineProvider({
    name: 'gitee',
    keyOf: issueKey,
    cursorOf: issueCursor,
    compareCursor,
    list: ({ repo, perPage = 20, since = '' } = {}) => listGiteeItems({ repo, token, perPage, since, fetchImpl, say }),
    listComments: ({ repo, item, selfLogin = '' } = {}) => fetchGiteeLastComment({
      repo, token, item, selfLogin, fetchImpl, withStatus: true, say,
    }),
    acknowledge: async ({ repo, number, label, note = '', kind = 'issue', isCurrent, readOnly }) => {
      const args = { repo, token, say, fetchImpl(url, init) {
        if (isCurrent && !isCurrent()) throw new Error(changedTarget)
        return fetchImpl(url, init)
      } }
      let created = false
      if (!readOnly) {
        const ensured = await ensureGiteeLabel({ ...args, label })
        if (!ensured.ok) return { ok: false, stage: 'ensure-label', ...ensured }
        created = ensured.created === true
        const labeled = await addGiteeLabel({ ...args, number, label })
        if (!labeled.ok) return { ok: false, stage: 'label', error: labeled.error }
        if (note) {
          const commented = await addGiteeComment({ ...args, number, body: note, kind })
          if (!commented.ok) return { ok: false, stage: 'comment', error: commented.error }
        }
      }
      const readback = await getGiteeItem({ ...args, number, kind })
      if (!readback.ok) return { ok: false, stage: 'readback', error: readback.error }
      return { ok: true, cursor: issueCursor(readback.item, { ackLabel: label }), labelCreated: created }
    },
  })
}

// GitLab expose pour les issues les mêmes opérations que Gitee, en tenant compte des identifiants locaux au projet.
export function createGitlabProvider(options = {}) {
  const say = options.say || serverCopy(options.locale)
  const tokenFor = typeof options.tokenFor === 'function' ? options.tokenFor : (() => String(options.token || ''))
  const fetchImpl = options.fetchImpl || globalThis.fetch
  return defineProvider({
    name: 'gitlab',
    keyOf: issueKey,
    cursorOf: issueCursor,
    compareCursor,
    list: ({ repo, host = '', perPage = 20, since = '' } = {}) => listGitlabItems({ repo, token: tokenFor(host), host, perPage, since, fetchImpl, say }),
    listComments: ({ repo, host = '', item, selfLogin = '' } = {}) => fetchGitlabLastComment({
      repo, token: tokenFor(host), host, item, selfLogin, fetchImpl, withStatus: true, say,
    }),
    acknowledge: async ({ repo, host = '', number, label, note = '', kind = 'issue', projectId, isCurrent, readOnly, verifyAccount, ackWindow }) => {
      if (kind !== 'issue') {
        return { ok: false, stage: 'kind', error: say('fr.cette_operation_gitlab_applique_aux_tickets') }
      }
      const invalidLabel = !readOnly && gitlabLabelWriteError(label)
      if (invalidLabel) return { ok: false, stage: 'ensure-label', error: invalidLabel }
      if (!readOnly && note && !isSafeGitlabComment(note)) {
        return { ok: false, stage: 'comment', error: GITLAB_COMMENT_REFUSED }
      }
      const token = tokenFor(host)
      const stillCurrent = id => tokenFor(host) === token && (!isCurrent || isCurrent(id))
      let verifiedId, refusal
      const verify = async () => {
        if (!stillCurrent()) return changedTarget
        const target = await gitlabRepo({ repo, host, token, fetchImpl, say })
        if (!target.ok) return target.error || changedTarget
        if (!checkedId(target.data?.id, verifiedId ?? projectId) || target.data.path_with_namespace !== repo ||
          !stillCurrent(target.data.id)) return changedTarget
        if (!readOnly && target.data.archived !== false) return target.data.archived === true
          ? 'Projet GitLab archivé. Seule la consultation reste possible.'
          : 'État du projet GitLab non confirmé. Écriture suspendue.'
        const error = await verifyAccount?.()
        if (error || !stillCurrent()) return error || changedTarget
        verifiedId = target.data.id
        return null
      }
      const guardedFetch = async (url, init) => {
        // ensureGitlabLabel peut elle-même alterner plusieurs lectures et
        // une création. Le dernier contrôle précède donc le transport.
        if (verifiedId && init.method !== 'GET') refusal = await verify()
        if (refusal || !stillCurrent()) throw new Error(refusal || changedTarget)
        return fetchImpl(url, init)
      }
      const args = { repo, host, token, fetchImpl: guardedFetch, say }
      if ((isCurrent || projectId != null) && (readOnly || isValidGitlabLabel(label))) {
        refusal = await verify()
        if (refusal) return { ok: false, stage: 'project', error: refusal }
        // Toutes les opérations suivantes utilisent le projet numérique,
        // même si le chemin est libéré puis réattribué entre deux appels.
        args.repo = String(verifiedId)
      }
      let created = false
      if (!readOnly) {
        const ensured = await ensureGitlabLabel({ ...args, label })
        if (refusal) return { ok: false, stage: 'project', error: refusal }
        if (!ensured.ok) return { ok: false, stage: 'ensure-label', ...ensured }
        created = ensured.created === true
        const labeled = await addGitlabLabel({ ...args, number, label })
        if (refusal) return { ok: false, stage: 'project', error: refusal }
        if (!labeled.ok) return { ok: false, stage: 'label', error: labeled.error }
        if (note) {
          const commented = await addGitlabComment({ ...args, number, body: note })
          if (refusal) return { ok: false, stage: 'project', error: refusal }
          if (!commented.ok) return { ok: false, stage: 'comment', error: commented.error }
        }
      }
      const readback = await getGitlabItem({ ...args, number, projectId: verifiedId ?? projectId })
      if (!readback.ok) return { ok: false, stage: 'readback', error: readback.error }
      return { ok: true, cursor: acknowledgedCursor(readback.item, label, ackWindow), labelCreated: created }
    },
  })
}

export async function runProviderConformance(provider) {
  const checks = []
  const check = (name, ok) => checks.push({ name, ok: Boolean(ok) })
  check('name', typeof provider.name === 'string' && provider.name.length > 0)
  for (const method of ['list', 'keyOf', 'cursorOf', 'compareCursor']) check(`required:${method}`, typeof provider[method] === 'function')
  check('keyOf', typeof provider.keyOf(sampleConformanceItem()) === 'string')
  const cursor = provider.cursorOf(sampleConformanceItem())
  check('cursorOf', (typeof cursor === 'string' && cursor) || Number.isSafeInteger(cursor))
  check('compare:same', provider.compareCursor(cursor, cursor) === true)
  check('compare:different', provider.compareCursor(cursor, cursor === 'different' ? 'other' : 'different') === false)
  for (const capability of provider.capabilities()) {
    const method = CAPABILITY_METHOD[capability]
    if (method) check(`capability:${capability}`, typeof provider[method] === 'function')
  }
  const listed = await provider.list({ repo: 'o/r', perPage: 1 })
  check('list:structured', listed && listed.ok === true && Array.isArray(listed.items))
  return checks
}

function sampleConformanceItem() {
  return { number: 1, title: 'conformance', state: 'open', labels: [], assignees: [] }
}
