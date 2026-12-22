/**
 * SuperAgent pour DeepSeek Harness.
 * Les outils GitHub et GitLab gardent les identifiants dans le plugin.
 * Une veille rattache la collecte à une session. Un agent occupé doit pouvoir
 * finir son tour avant la remise des messages en attente.
 * Le journal conserve la progression, les décisions et les reçus de livraison.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import { zstdDecompressSync } from 'node:zlib'

import Schema from '@deepseek-ai/schemastery'

import { displayExternal, hasSecret, redact, wakeDiagnostic, watchDiagnostic } from './redact.js'
import { decodeBody, truncateUtf8 } from './body.js'
import { githubFailureText, githubScopeNames, githubVersionText, quotaDeferText, isOfflineMode, lastCommentArgs, parseLastComment, latestIdFromJqLines, buildPrSearchQuery, parsePrSearch, paginateGhIssues } from './gh-format.js'
import {
  normalizeSelf, isForkPr, pickNewComments, pickNewReviews, buildPrWakeText,
  prCursor, parsePrCursor, foreignCommit, PR_CURSOR_PREFIX,
} from './pr-watch.js'
import { runRepoScan, formatRepoScanLines, repoScanPayload, summarizeWatched, REPO_SCAN_TIMEOUT_MS } from './repo-scan.js'
import { DEFAULT_IMAGE_LIMITS, appendImageLines, downloadImages, extractImageUrls, imageDirFor, imageNoteLines } from './images.js'
import { listGiteePrs, fetchGiteePrComments, fetchGiteeItemComments } from './gitee.js'
import { listGiteeItems, fetchGiteeLastComment, giteeWhoami, giteeRepo, mapGiteeRepoAccess, DEFAULT_ACK_LABEL_GITEE, giteeLabels, giteeHasLabel, isValidGiteeLabel, suggestGiteeLabel } from './gitee.js'
// Référence issue #7.
import { collectRepositoryHooks, planRepositoryHooks, selectRepositoryHooks } from './repository-webhooks.js'
import { createRepositoryProbes, relayFingerprint, sameDeliverySettings } from './repository-probes.js'
import {
  panelShare, refreshSharedWatches, sharedWatches, sharedWatchText, shareProfiles, validShareSession,
} from './watch-sharing.js'
import { forgeAccountError, isForgeAuthor, forgeRights, probeForgeAccount, forgeAccessView, forgeAccessText, previewRepositoryAccess } from './forge-access.js'
import { hasAccessScans, resetAccessScans } from './repository-inventory.js'
import { invalidateCommentScans } from './repository-comments.js'
import { privateTypes, privateSource, legacyAlert, suspendPrivateReads, isolateUnboundAlerts } from './repository-private.js'
import { collectRepositoryEvents, projectIdentity, repositoryAccess, retryDelay } from './repository-events.js'
import { simulateRepositoryEvent, deliveryWindow, interruptedReads, repositoryBatch, repositoryNotice, repositoryRule, repositoryScopeText, repositoryStatus } from './repository-rules.js'
import { request as gitlabRequest, listGitlabItems, fetchGitlabLastComment, fetchGitlabItemComments, listGitlabMrPs, fetchGitlabMrComments, fetchGitlabMrApprovals, fetchGitlabMrPipeline, gitlabApproverKeys, pickNewApprovals, gitlabApproverFp, gitlabWhoami, gitlabRepo, mapGitlabRepoAccess, getGitlabItem, gitlabLabels, gitlabHasLabel, DEFAULT_ACK_LABEL_GITLAB, DEFAULT_GITLAB_HOST, normalizeGitlabHost, normalizeGitlabHostList, isValidGitlabLabel, isSafeGitlabComment, GITLAB_COMMENT_REFUSED, gitlabLabelWriteError } from './gitlab.js'
import { createGate, loadGateConfig, lintText, optimizePrompt, listModels, readGateScope, writeGateConfig, validateConfig } from '@mycf711/dsh-gate'
import { migrateState, CURRENT_STATE_SCHEMA } from './state-migration.js'
import { migrateV1Watermark, observe as observeV2, handle as handleV2, mergeWatermarkStates } from './rooms/watermark-state.js'
import { decideWatermark } from './rooms/watermark-decision.js'
import { issueCursor, issueKey, checkGithubProject, createGithubProvider, createGiteeProvider, createGitlabProvider } from './rooms/data-provider.js'
import { commitDeliveryReceipt } from './rooms/delivery.js'
import { projectAssignmentRecord, projectRecords, projectExecution, projectDeployment } from './rooms/ticket-projection.js'
import { createSourceRegistry } from './rooms/source-registry.js'
import { createDraft, editDraft, clearDraft, selectTicketDraft, storeTicketDraft } from './rooms/draft.js'
import { ensureTicket, routeRuntimeEvent, completeRuntimeTicket, startRuntimeAssignment, runtimeThreadKey, evaluateAdmission, renderRuntimePrompt } from './rooms/modular-runtime.js'
// Issue 147 : le rafraîchissement du titre d'un ticket existant depuis le poll.
import { setTitle as setTicketTitle } from './rooms/ticket-state.js'
import { normalizeLanguage } from './rooms/i18n.js'
import { gateDisplayRules, gateDisplayHits, gateValidationError } from '@mycf711/dsh-gate/display-fr'
import { serverCopy } from './server-copy.js'
import { gitlabParameters, runGitlabAction } from './gitlab-actions.js'
import { describeToolFr } from './tool-descriptions-fr.js'
import { normalizeWakeLocale, buildMrWakeText } from './wake-text.js'
import { createModularOutboxHost } from './rooms/modular-outbox-host.js'
import { createDshExecutor, workerSessionId } from './rooms/executor-host.js'
import { createStatusPager, statusError } from './status-pages.js'
import { optionalHostService } from './host-service.js'
import { runExclusiveUpdate, spawnPluginUpdate, UPDATE_PACKAGE_NAME, validateUpdateBody } from './update.js'
import { compareSemver, isStrictSemver } from './semver.js'
import {
  effectiveIntervalMs, planWakeSettlement, applyWatcherAction, migrationKeys, migrationPause, MIGRATION_PAUSE, batchFresh, decideWake, clearBackoff, DEFAULT_ACK_LABEL, DEFAULT_BRAND_NAME, DEFAULT_PRIORITY, formatWatchText,
  defaultAckLabelFor, displayAckLabel, resolveAckLabel, normalizeBrandName,
  wakeQuality,
  parseRepoSpec, markGiteeReopened,
  TRIAGE_SIGNALS, accessNote, wakeCriteria, sessionMissingVerdict, autoStopMissingSession, buildCommentBatchQuery, classifyGhError, commentSummaryLine, parseCommentBatch, pickSuggestion, repoStructureNote, countReasons, filterReason, formatGhCall, diagnoseEmptyBody, diagnoseBadBody, isAuthBroken, hasAckLabel, jitterMs, parseGhInclude, retryAfterMs, scheduleNextPollIso, throttleDelayMs, inActiveHours, nextDelayMs, enterActiveHoursDefer, permanentBackoffMs, RETRY_BUDGET_ATTEMPTS, RETRY_SLOW_CAP_MINUTES, pushFiltered, normalizeFilters, passesFilters,
  shouldRunCleanup,
  bumpDailyWakes,
  busierThanUsual,
  countCapped,
  statusView, pollHealth, STOPPED_STATES, isWatcherEnabled,
  dailySummary,
  suggestSessionCap,
  itemTrace, formatTraceText, noTraceText, watchResult,
  splitBatch,
  mergeFilters, mergePollResult, mergeWakeTexts, pushEvent, silentStreak, msUntilActiveWindow, nextWaketimeAt, sessionWakesLastHour, pruneWakeTimes, pushHistory, staleWorktrees, worktreePlan,
  validateActiveHours,
  resolveTarget, pushUnrouted, pushUnroutedDedup, unroutedKey, unroutedExplain, dropUnrouted, UNROUTED_MAX, receiptState,
  scanStaleTickets,
  parseGitRemoteUrl,
  gitlabWatcherLabel,
} from './watch.js'
import { planCreateSession, interpretCreateResult, createSessionCreator } from './rooms/session-create.js'

export const name = 'dsh-session-superagent'
/** La version chargée est comparée à celle du paquet sur disque lors du diagnostic. */
const TARGET_CONFLICT = 'Identifiant déjà attribué à une autre cible.'
const NEED_SESSION = 'Cette commande nécessite une session active.'
export const SERVER_VERSION = '1.0.87'
export const inject = ['tools', 'agents', 'webServer']
/** Plafond horaire cumulé pour toutes les surveillances de la session. */
const PROCESS_STARTED_AT = Date.now()
function setEntryError(entry, text, code) {
  entry.lastError = watchDiagnostic(text).slice(0, 300)
  entry.lastErrorAt = new Date().toISOString()
  if (code) entry.deferReason = code
  else delete entry.deferReason
}
const UNCHANGED_TEXT = "Aucun changement dans le dépôt lors de ce sondage."
function approvalFailure(number, status) {
  const hint = /^[45]\d{2}$/.test(String(status)) ? ' (HTTP ' + status + ')' : ''
  const access = [401, 403].includes(Number(status)) ? ' Vérifiez les droits d’accès.' : ''
  return 'Lecture des approbations impossible pour la demande de fusion nº ' + number + hint +
    '.' + access + ' Le suivi des commentaires continue.'
}

// Référence #11.
const ETAG_MAX_AGE_MS = 10 * 60 * 1000

/** Une réponse 304 ne fournit aucun corps. Confirmer la dernière lecture complète sans rejouer les événements ni ignorer les livraisons différées. */
export function settleNotModified(entry, now = Date.now(), say = serverCopy()) {
  const freshAt = Date.parse(entry.lastFreshAt || '')
  const stale = !Number.isFinite(freshAt) || now - freshAt > ETAG_MAX_AGE_MS
  entry.lastError = null
  entry.needsReauth = false
  entry.consecutiveFailures = 0
  entry.nextAt = null
  if (stale) {
    delete entry.etag
    entry.lastDeferred = say('fr.etag_peut_etre_perime_apres_dix')
    entry.deferReason = 'etag-stale'
    noteEvent(entry, 'unchanged', entry.lastDeferred)
    return 'etag-stale'
  }
  entry.lastDeferred = say(UNCHANGED_TEXT)
  entry.deferReason = 'unchanged'
  noteEvent(entry, 'unchanged', entry.lastDeferred)
  return 'unchanged'
}
const UNCHANGED_TEXT_GITEE = "Aucun changement sur Gitee après lecture de la liste sans ETag."
const UNCHANGED_TEXT_GITLAB = "Aucun changement sur GitLab après lecture de la liste sans ETag."
const DEFAULT_SESSION_WAKES = 12
const REPO_SPEC_ERROR = "Utilisez owner/name, gitee:owner/name ou gitlab:owner/name. Dépôts non reconnus : "

/** L’identifiant de veille distingue le fournisseur, l’instance, la catégorie et la session.
 * Référence issue #9. */
const providerIdPrefix = (provider) => (provider === 'gitee' || provider === 'gitlab' ? provider + ':' : '')

const isRepository = w => w?.kind === 'repository' || String(w?.id || '').startsWith('repo:')
const isContribution = w => w?.kind === 'pr' || String(w?.id || '').startsWith('pr:')
const forgeName = w => String(w.provider || 'github').toLowerCase()
const GITLAB_HOST_NOT_ALLOWED = 'Instance GitLab absente des connexions autorisées.'
const UNVERIFIED_PROJECT = 'Identité du projet invérifiable.'
const instanceName = w => forgeName(w) === 'gitlab' && w.host && normalizeGitlabHost(w.host) !== DEFAULT_GITLAB_HOST
  ? normalizeGitlabHost(w.host) || 'invalide' : ''
const sameProject = (a, b) => a.repo === b.repo && forgeName(a) === forgeName(b) && instanceName(a) === instanceName(b)
const watchProjectId = w => w.projectId ?? w.repositoryJournal?.state?.projectId
const sameGeneration = (a, b) => a && b && a.id === b.id && sameProject(a, b)
  && a.sessionId === b.sessionId && isContribution(a) === isContribution(b) && isRepository(a) === isRepository(b)
  && (a.createdAt || null) === (b.createdAt || null)

// L’opérateur agit sur la configuration qu’il a vue. Ne pas invalider
// une confirmation à chaque passage du minuteur (curseur, historique…).
function watchActionRevision(w) {
  return createHash('sha256').update(JSON.stringify([
    w.id, w.repo, forgeName(w), instanceName(w), w.sessionId, w.ownerSessionId,
    isRepository(w), isContribution(w), w.createdAt, w.forgeAccount,
    watchProjectId(w), w.repositoryRule,
    profileContext?.name || process.env.DSH_PROFILE || 'desktop', w.repositoryJournal?.state?.permissions,
    isEnabled(w), w.filters, w.intervalSec, w.activeHours, w.priority, w.observe,
  ])).digest('hex')
}

// Une autre casse du chemin ou une autre clé ne doit pas permettre de
// relancer la même cible. La session, le type et l'instance restent distincts.
function migrationConflict(state, id, target) {
  if (!state.profileMigration) return null
  const exact = migrationPause(state, state.watchers?.[id])
  if (exact) return exact
  const reserved = state.profileMigration.reserved
  if (Array.isArray(reserved) && migrationKeys(target).some(key => reserved.includes(key))) return MIGRATION_PAUSE
  for (const w of Object.values(state.watchers || {})) {
    const reason = migrationPause(state, w)
    if (!reason || w.sessionId !== target.sessionId || forgeName(w) !== forgeName(target) ||
        instanceName(w) !== instanceName(target) || isContribution(w) !== isContribution(target) ||
        isRepository(w) !== isRepository(target)) continue
    if (String(w.repo).toLowerCase() === String(target.repo).toLowerCase() ||
        (watchProjectId(w) != null && String(watchProjectId(w)) === String(watchProjectId(target)))) return reason
  }
  return null
}

// Conserver la clé historique d'une veille déjà créée. Si le propriétaire
// d'un nom court est un autre projet, qualifier explicitement l'instance.
function watcherKeyFor(state, project, prefix, sessionId, gitlabHosts) {
  const { repo, host, provider } = project
  const key = label => prefix + providerIdPrefix(provider) + label + '#' + sessionId
  const short = key(gitlabWatcherLabel(repo, host))
  if (provider !== 'gitlab') return short
  const explicit = key('//' + (host || DEFAULT_GITLAB_HOST) + '/' + repo)
  const previous = state.watchers?.[short]
  if (previous && sameProject(previous, project)) return short
  if (state.watchers?.[explicit] || (host && previous?.provider === 'gitlab' &&
    !instanceName(previous) && previous.repo === host + '/' + repo)) return explicit
  return key(gitlabWatcherLabel(repo, host, gitlabHosts))
}

// Un chemin nu n'est jamais implicitement GitHub quand il s'agit d'une veille existante.
function projectFilter(raw, say, gitlabHosts) {
  const name = String(raw || '').trim()
  if (!/^(?:(?:github|gitlab|gitee)\s*[:\uff1a]|https?:\/\/)/i.test(name)) {
    const path = name.replace(/\/+$/, '').replace(/\.git$/i, '')
    return w => w && (w.id === name || w.repo === path)
  }
  const spec = parseRepoSpec(name, say, { gitlabHosts })
  return w => w && (w.id === name || (spec.ok && sameProject(w, spec)))
}

function ambiguity(entries) {
  return 'Plusieurs veilles correspondent. Précisez la cible parmi ' + entries.map(w => w.id).join(', ') + '.'
}

function stopTargets(state, sessionId, filter, pr) {
  const entries = Object.values(state.watchers || {}).filter(w => filter(w) && isContribution(w) === pr)
  const direct = entries.filter(w => w.sessionId === sessionId)
  return direct.length ? direct : entries.filter(w => w.ownerSessionId === sessionId)
}

function runtimeProject(w) {
  const instance = instanceName(w)
  return forgeName(w) + (instance ? '@' + instance : '') + (isContribution(w) ? '/mr' : '')
}

function threadFor(w, number) {
  return runtimeThreadKey({ provider: runtimeProject(w), repo: w.repo, number })
}

function ackTarget(state, message) {
  const ch = message.channel
  const w = state.watchers?.[ch.watcherId]
  if (!w || isContribution(w) || isRepository(w) || w.id !== ch.watcherId || w.repo !== ch.repo || instanceName(w) === 'invalide'
    || (ch.watcherCreatedAt || null) !== (w.createdAt || null)
    || (ch.sessionId !== undefined && ch.sessionId !== w.sessionId)
    || (ch.provider !== undefined && ch.provider !== forgeName(w))
    || (ch.projectId != null && String(ch.projectId) !== String(w.projectId))
    || (ch.host || '') !== instanceName(w) || !ch.number
    || message.ticketId !== 'ticket:' + threadFor(w, ch.number)) return null
  return w
}

// Une commande déjà terminée ne doit pas relire la version actuelle du ticket.
// L’ancienne date de « seen » change pendant l’acquittement et ne peut pas servir de reçu.
function completedAck(state, entry, number, source, idFor) {
  const live = state.watchers?.[entry.id]
  if (!sameGeneration(live, entry) || live.enabled === false || live.observe === true) return null
  const row = live.obs?.[issueKey({ number })]
  const done = row?.handled
  if (!done?.at) return null
  const legacy = done.ackSource === undefined && done.at === live.seen?.[number]
    && (!row.delivered || row.delivered.round <= done.round)
  if (done.ackSource !== source && !legacy) return null
  // Avant la mémorisation de la source, une livraison ayant convergé pouvait
  // disparaître de la ligne. Essayer aussi l’identité d’une demande manuelle.
  const ids = legacy && !row.delivered ? [idFor(done.cursor), idFor('manual')] : [idFor(source)]
  const previous = modularOutboxRows(state).find(message => ids.includes(message.id) &&
    message.status === 'sent' && Date.parse(message.updatedAt) <= Date.parse(done.at) &&
    message.channel?.type === 'ack' && sameGeneration(ackTarget(state, message), entry))
  return previous ? { at: done.at, assignmentId: previous.channel.assignmentId ?? null } : null
}

const ackConnections = new WeakMap()

// Une ancienne veille peut avoir été créée avant la mémorisation de
// l'identifiant de projet ou sans accès réseau. Ancrer la première lecture
// vérifiée sous verrou et refuser ensuite tout changement d'identité.
function ackGuard(ctx, entry, message) {
  const provider = forgeName(entry)
  const allowed = ackConnections.get(ctx)
  const host = instanceName(entry)
  const connection = () => {
    if (provider === 'gitlab') return gitlabTokenFor(entry.host)
    if (provider === 'gitee') return readSecrets().giteeToken
    if (provider !== 'github') return null
    const env = ghEnv()
    return [env.GH_CONFIG_DIR, env.GH_TOKEN, env.GITHUB_TOKEN]
  }
  const startedWith = connection()
  let projectId = entry.projectId
  const matches = state => {
    const current = ackTarget(state, message)
    return current && allowed !== null && ackConnections.get(ctx) === allowed && (!host || allowed?.includes(host)) &&
      sameGeneration(current, entry) && current.ownerSessionId === entry.ownerSessionId &&
      current.enabled !== false && current.observe !== true && isDeepStrictEqual(connection(), startedWith) &&
      (projectId == null || String(current.projectId) === String(projectId))
  }
  return id => {
    if (id == null) return Boolean(matches(readState()))
    if (projectId != null) return String(projectId) === String(id) && Boolean(matches(readState()))
    const saved = writeState({}, { ackWatcher: { id: entry.id, settle(current, watchers) {
      if (!matches({ watchers }) || (current.projectId != null && String(current.projectId) !== String(id))) return null
      return { ...current, projectId: id }
    } } })
    projectId = id
    return !saved.writeError && Boolean(matches(saved))
  }
}

const OBSERVE_FLAG_TEXT = "observation seule (événements enregistrés sans réveil)"
const WRITE_FAIL_DELETE_HINT = "). La veille existe toujours. Vérifiez les droits sur le répertoire d’état."
const WRITE_FAIL_PAUSE_HINT = "). La veille reste active. Vérifiez les droits sur le répertoire d’état."
/** Nombre maximal de lignes détaillées dans une notification. Le formulaire doit annoncer la même limite. */
const DEFAULT_BATCH_LIMIT = 5
// https://json-schema.org/understanding-json-schema/reference/annotations
const DEFAULT_WAKES_PER_HOUR = 6
const DEFAULT_ISOLATE_KEEP_DAYS = 3
const DEFAULT_TOOL_PRIORITY = Object.freeze({ ...DEFAULT_PRIORITY, stale: false })
const MAX_WATCHERS_PER_SESSION = 20

/** Préserver la réponse structurée en cas d’erreur quand l’appelant demande le format JSON. */
function toolError(args, message) {
  if (args && args.format === 'json') return JSON.stringify({ schemaVersion: 1, ok: false, error: message })
  return '[error: ' + message + ']'
}
function ackWatcherReplacedMessage(id, say = serverCopy()) {
  return say('fr.marquage_distant_reussir_veille_ete_supprimee', id)
}
/** Chaque veille active consomme une minuterie. Limiter leur nombre avant tout enregistrement. */
const MAX_WATCHERS_TOTAL = 200

/** DSH utilise ce schéma pour les réglages. Le titre et les étiquettes des trois forges sont indépendants.
 * Référence issue #11. */
export const Config = Schema.object({
  brandName: Schema.string().default(DEFAULT_BRAND_NAME)
    .description('Nom affiché dans le panneau et les notifications. Valeur par défaut « ' + DEFAULT_BRAND_NAME + ' ».'),
  defaultAckLabel: Schema.string().default(DEFAULT_ACK_LABEL)
    .description('Étiquette de traitement GitHub. Valeur par défaut « ' + DEFAULT_ACK_LABEL + ' ».'),
  defaultAckLabelGitee: Schema.string().default(DEFAULT_ACK_LABEL_GITEE)
    .description('Étiquette de traitement Gitee, sans deux-points. Valeur par défaut « ' + DEFAULT_ACK_LABEL_GITEE + ' ».'),
  defaultAckLabelGitlab: Schema.string().default(DEFAULT_ACK_LABEL_GITLAB)
    .description('Étiquette de traitement GitLab. Valeur par défaut « ' + DEFAULT_ACK_LABEL_GITLAB + ' ».'),
  // #30 : instances GitLab auto-hébergées. Les hôtes déclarés ici rendent leurs
  // URL reconnaissables (https://<hôte>/<chemin>, gitlab:<hôte>/<chemin>) ; le jeton
  // de chaque instance se configure séparément dans les identifiants (secrets).
  gitlabHosts: Schema.array(Schema.string()).default([])
    .description('Hôtes GitLab autorisés en plus de gitlab.com. Utilisez https://hôte/groupe/projet ou gitlab:hôte/groupe/projet. Enregistrez chaque jeton séparément dans les identifiants.'),
  locale: Schema.string().default('fr')
    .description('Langue de SuperAgent. Le français est utilisé par défaut.'),
}).i18n({
  fr: {
    brandName: 'Nom affiché dans les réveils et le titre du panneau.',
    defaultAckLabel: 'Étiquette d’acquittement par défaut pour les nouvelles veilles GitHub.',
    defaultAckLabelGitee: 'Étiquette d’acquittement par défaut sur Gitee. Utilisez un nom sans deux-points.',
    defaultAckLabelGitlab: 'Étiquette d’acquittement par défaut sur GitLab. Les deux-points sont autorisés.',
    gitlabHosts: 'Hôtes des instances GitLab auto-hébergées (issue #30). Une URL https://<hôte>/<chemin> ou gitlab:<hôte>/<chemin> n’est reconnue que si son hôte est déclaré ici ; le jeton de chaque instance se configure séparément dans les identifiants. Liste vide par défaut : seul gitlab.com est reconnu, les veilles existantes sont inchangées.',
    locale: 'Les anciennes configurations sont affichées en français.',
  },
})

/** Normaliser l’étiquette avant validation et employer la valeur propre à la forge si elle est vide. */
export function normalizeDefaultAckLabel(value, provider, fallback) {
  const text = String(value ?? '').trim()
  if (provider === 'gitee') {
    if (!text || !isValidGiteeLabel(text)) return fallback || DEFAULT_ACK_LABEL_GITEE
    return text
  }
  if (provider === 'gitlab') {
    if (!text || !isValidGitlabLabel(text)) return fallback || DEFAULT_ACK_LABEL_GITLAB
    return text
  }
  if (!text) return fallback || DEFAULT_ACK_LABEL
  return text.slice(0, 60)
}

/** Résoudre les options à chaque chargement sans écraser les valeurs enregistrées par veille. */
export function resolveBrandConfig(options = {}) {
  const source = options && typeof options === 'object' ? options : {}
  return Object.freeze({
    brandName: normalizeBrandName(source.brandName),
    locale: 'fr',
    // #30 : hôtes GitLab déclarés — identités normalisées, uniques, figées.
    gitlabHosts: Object.freeze(normalizeGitlabHostList(source.gitlabHosts)),
    defaultAckLabels: Object.freeze({
      github: normalizeDefaultAckLabel(source.defaultAckLabel, 'github', DEFAULT_ACK_LABEL),
      gitee: normalizeDefaultAckLabel(source.defaultAckLabelGitee, 'gitee', DEFAULT_ACK_LABEL_GITEE),
      gitlab: normalizeDefaultAckLabel(source.defaultAckLabelGitlab, 'gitlab', DEFAULT_ACK_LABEL_GITLAB),
    }),
  })
}
/** Limiter les parcours du disque lors du nettoyage des copies de travail. */
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000

function githubApiRequest(method, path, body) {
  const write = !['GET', 'HEAD'].includes(method)
  const argv = ['api', '-X', method, path, '--header', 'Accept: application/vnd.github+json']
  const input = write && body ? body : undefined
  if (input !== undefined) argv.push('--input', '-')
  return { argv, input }
}

// Conserver les appels REST hors dépôt (par exemple POST /markdown).
// Les vérifications et l’appel final utilisent le même hôte et le même environnement.
async function githubRestCall(method, path, body, execute = run, sessionId) {
  const invalid = { code: 1, refused: true, stderr: 'Indiquez un chemin de l’API GitHub sans changement d’hôte ni de dossier parent.' }
  const route = String(path || '').replace(/^https:\/\/api\.github\.com\//i, '').replace(/^\/(?!\/)/, '')
  if (!route || /^[\/-]|^[a-z][a-z0-9+.-]*:/i.test(route) || /[\s\\#\x00-\x1f]/.test(route)) return invalid
  const parts = route.split('?')[0].split('/')
  if (parts.at(-1) === '') parts.pop()
  // L’outil REST ne peut pas identifier toutes les cibles d’une mutation
  // GraphQL. Les lectures GraphQL internes du suivi restent indépendantes.
  if (/^graphql$/i.test(parts[0])) return { ...invalid, stderr: 'Cet outil accepte les chemins REST de GitHub uniquement.' }
  if (parts.some(part => !part || /^(?:\.|%2e){1,2}$/i.test(part)) || /%/.test(parts[0] || '')) return invalid
  const env = ghEnv()
  const transport = args => execute('gh', ['api', '--hostname', 'github.com', ...args], { timeoutMs: 20000, env })
  if (method !== 'GET' && method !== 'HEAD') {
    let target
    if (/^repos$/i.test(parts[0])) {
      if (parts.length < 3 || !parts.slice(1, 3).every(part => /^[a-z0-9._-]+$/i.test(part))) return invalid
      target = { repo: parts.slice(1, 3).join('/') }
    } else if (/^repositories$/i.test(parts[0])) {
      if (!/^[1-9]\d*$/.test(parts[1])) return invalid
      target = { projectId: parts[1] }
    }
    if (target) {
      const account = () => probeForgeAccount({ provider: 'github', request: () => githubIdentity(transport) })
      const refuse = stderr => ({ code: 1, refused: true, stderr })
      const first = await account()
      const reason = forgeAccountError(null, first, { write: true })
      if (reason) return refuse(reason)
      let project
      const refusal = await checkGithubProject(transport, { ...target, write: true, verified: data => { project = data } })
      if (refusal) return refusal
      const current = await account()
      const changed = forgeAccountError(first, current, { write: true })
      if (changed) return refuse(changed)
      // Une adresse numérique et le chemin canonique doivent retrouver les
      // mêmes veilles. Ne pas choisir arbitrairement entre deux comptes.
      for (const w of Object.values(readState().watchers || {})) {
        if (!w || forgeName(w) !== 'github' || (sessionId && !canManageWatcher(w, sessionId))) continue
        const id = w.projectId ?? w.repositoryJournal?.state?.projectId
        if (String(w.repo).toLowerCase() !== String(project.full_name).toLowerCase() && String(id) !== String(project.id)) continue
        if (id != null && String(id) !== String(project.id)) return refuse('Le projet GitHub de cette veille a changé.')
        const error = forgeAccountError(w.forgeAccount, current, { write: true })
        if (error) return refuse(error)
      }
    }
  }
  const request = githubApiRequest(method, route, body)
  return execute('gh', ['api', '--hostname', 'github.com', ...request.argv.slice(1)], { input: request.input, env })
}

/** Le test du sondage manuel doit remplacer la fonction appelée par le vrai planificateur. */
let manualPollerOverride = null

/** Le banc peut fournir les résultats de la découverte GitHub hors ligne. */
let repoScanExecOverride = null

/** Compter uniquement les livraisons encore possibles. */
let bootTimerProbe = () => false

/** Origine de temps injectable pour les tests du premier démarrage. */
let bootProbeOverride = () => undefined
function bootPollBootAt() {
  return Number(bootProbeOverride()) || Number(PROCESS_STARTED_AT) || 0
}

/** Vérifier l’intervalle réellement programmé. */
const watchTimerProbe = (id) => sharedTimers.has(String(id))

/** Accès réservé aux tests avec état temporaire. */
export const __test = {
  pollRepository, pollWatcher, verifyPollProject, ackTarget, profileStateDir, sendRuntimeOutboxMessage,
  readState, writeState, mergeUnrouted, commitModularState, hardenSecretsFile, wakeMerged, flushWakeQueue, wakeQueueCount, clearWakeQueues,
  setEntryError, noteEvent, persistEntry,
  outboxMarker, withOutboxMarker, hasOutboxMarker, findOutboxComment,
  projectModular: (state) => buildModularProjection(state, {}),
  recordRuntimeDelivery, deliverWorkerItem, deliverWorkerBatch, filterAdmissionBatch, completeRuntimeForAck, mutateRuntime,
  pollWithItems, pollOnce, pollPrOnce, settleNotModified, githubApiRequest, githubRestCall, fetchLastComments,
  // Référence PR #76.
  collectImageLines, shortErrText,
  resolveSessionTarget, findLiveAgent, sessionPresence, sessionForPoll, localSessionEvidence,
  resetSessionIndex: () => { sessionFileCache.at = 0; sessionFileCache.builds = 0 },
  sessionIndexBuilds: () => sessionFileCache.builds,
  canManageWatcher,
  // #30 : résolveur de jeton GitLab par instance (isolation gitlab.com / hôtes déclarés).
  gitlabTokenFor,
  wakeSourceFacts, wake,
  setAuthStatusCache: (text) => { authStatusCache = { at: text ? Date.now() : 0, text } },
  setBootAt: (at) => {
    bootProbeOverride = at === null || at === undefined ? () => undefined : () => Number(at)
    return () => { bootProbeOverride = () => undefined }
  },
  /** Remplacer le sondage manuel sans changer ses contrôles d’admission. */
  setManualPoller: (fn) => {
    manualPollerOverride = typeof fn === 'function' ? fn : null
    return () => { manualPollerOverride = null }
  },
  /** Vérifier si une notification peut encore parvenir à la session. */
  bootTimerPending: (id) => bootTimerProbe(id),
  /** Lire la période du minuteur actif. */
  watchTimerPending: (id) => watchTimerProbe(id),
  /** Remplacer la découverte des dépôts par un scénario local. */
  setRepoScanExec: (fn) => {
    repoScanExecOverride = typeof fn === 'function' ? fn : null
    return () => { repoScanExecOverride = null }
  },
}

// Le profil Desktop conserve l'ancien état commun. Web démarre sans le copier.
// Chaque profil DSH est chargé dans un processus distinct.
let profileContext = null
function profileStateDir(profile, env = process.env) {
  if (env.DSH_SUPERAGENT_STATE) return String(env.DSH_SUPERAGENT_STATE)
  const home = profile?.home || env.DSH_HOME || join(homedir(), '.dsh')
  const root = join(home, 'state', 'session-superagent')
  const name = profile?.name || env.DSH_PROFILE || 'desktop'
  if (name === 'desktop') return root
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) throw new Error('Nom de profil DSH invalide.')
  return join(root, 'profiles', name)
}
const stateDir = () => profileStateDir(profileContext)
function sharingProfile() {
  if (process.env.DSH_SUPERAGENT_STATE) return null
  const name = profileContext?.name || process.env.DSH_PROFILE
  const home = profileContext?.home || process.env.DSH_HOME || join(homedir(), '.dsh')
  return name ? { name, home } : null
}
const secretsFile = () => join(stateDir(), 'secrets.json')
const stateFile = () => join(stateDir(), 'watchers.json')
const triggerFile = () => join(stateDir(), 'trigger.json')
const PARTIAL_PRESET_NOTE = "Liste partielle des préréglages déclarés dans des fichiers de configuration lisibles. Le sélecteur de mode à la création d’une session inclut aussi ceux de l’hôte."

const CLIENT_NOTE_KEYS = new Set(['client-version', 'client-base', 'apply', 'desk-registered', 'desk-fail', 'orbit-registered', 'orbit-fail', 'orbit-mount', 'badge-registered', 'badge-mount', 'badge-state', 'error'])
const DEFAULT_COOLDOWN_MS = 180_000

/** Conserver les fonctions de libération des routes afin que le rechargement ne les enregistre pas deux fois. */
const TIMERS_KEY = Symbol.for('dsh-session-superagent.timers')
const INFLIGHT_KEY = Symbol.for('dsh-session-superagent.inFlight')
const sharedTimers = (globalThis[TIMERS_KEY] ||= new Map())
const sharedInFlight = (globalThis[INFLIGHT_KEY] ||= new Set())

const DEFAULT_ROUTE_BASE = '/session-superagent'
const ROUTE_GEN_KEY = Symbol.for('dsh-session-superagent.routeGeneration')
/** Préfixe de routage effectif de cette instance. */
let activeBase = DEFAULT_ROUTE_BASE
const RELEASE_KEY = Symbol.for('dsh-session-superagent.release')
const ROUTES_KEY = Symbol.for('dsh-session-superagent.activeRoutes')
const activeRoutes = (globalThis[ROUTES_KEY] ||= [])

let stateSource = 'new'

/** Si le fichier principal est illisible, utiliser la sauvegarde et signaler la restauration. */
/** Conserver le diagnostic de la dernière écriture échouée jusqu’au prochain succès. */
let lastWriteError = null

/** Isoler les entrées mal formées de la boîte de réception. */
/** Rassembler les sessions déjà configurées sans dépendre de l’historique des notifications. */
function knownSessions(callerSessionId) {
  const out = new Set()
  const me = String(callerSessionId || '').trim()
  try {
    const state = readState()
    for (const w of Object.values(state.watchers || {})) {
      if (!w) continue
      const receiver = String(w.sessionId || '')
      const owner = String(w.ownerSessionId || '')
      const related = me !== '' && (receiver === me || owner === me)
      if (!related) continue
      if (receiver && receiver !== me) out.add(receiver)
      if (owner && owner !== me) out.add(owner)
    }
  } catch {}
  if (me) out.delete(me)
  return [...out]
}

function inboxEntries(state) {
  const list = state?.unrouted
  if (!Array.isArray(list)) return []
  return list.length > UNROUTED_MAX ? list.slice(-UNROUTED_MAX) : list
}

// Une sauvegarde suffit à renseigner le panneau mais ne peut pas confirmer
// que la dernière écriture figure dans le fichier principal.
function persistedInbox() {
  try {
    return inboxEntries(JSON.parse(readFileSync(stateFile(), 'utf8')))
  } catch {
    return []
  }
}

/** Consigner une décision sans cible avec son motif afin qu’elle puisse être réexaminée. */
/** Compter les décisions de routage en mémoire sans enregistrer le contenu des messages.
 * Le mode observation reprend le principe de HiSeax/dsh-windows-superagent. Voir docs/kb/observe-before-auto.md. */
const HUB_STATS_MAX_SESSIONS = 50
const hubDecisionStats = {
  routed: new Map(),
  unrouted: 0,
  lastAt: null,
  since: null,
}

function bumpHubDecision(decision) {
  const now = new Date().toISOString()
  if (!hubDecisionStats.since) hubDecisionStats.since = now
  hubDecisionStats.lastAt = now
  const target = decision && decision.targetSessionId
  if (!target) { hubDecisionStats.unrouted += 1; return }
  const key = String(target)
  if (!hubDecisionStats.routed.has(key) && hubDecisionStats.routed.size >= HUB_STATS_MAX_SESSIONS) {
    const oldest = hubDecisionStats.routed.keys().next().value
    hubDecisionStats.routed.delete(oldest)
  }
  hubDecisionStats.routed.set(key, (hubDecisionStats.routed.get(key) || 0) + 1)
}

/** Présenter en premier les décisions les plus fréquentes. */
function hubDecisionStatsSnapshot() {
  const rows = [...hubDecisionStats.routed.entries()]
    .map(([sessionId, count]) => ({ sessionId, count }))
    .sort((a, b) => b.count - a.count)
  return {
    since: hubDecisionStats.since,
    lastAt: hubDecisionStats.lastAt,
    routed: rows,
    routedTotal: rows.reduce((n, r) => n + r.count, 0),
    unrouted: hubDecisionStats.unrouted,
  }
}

async function recordUnrouted(record) {
  try {
    const file = stateFile()
    const deadline = performance.now() + 10_000
    let dropped = 0
    const options = {
      tryLock: true,
      unroutedMutator: (current) => {
        const base = Array.isArray(current) ? current : []
        const next = pushUnroutedDedup(base, {
          at: new Date().toISOString(),
          ...record,
        })
        const key = unroutedKey(record)
        const existedBefore = base.some((row) => unroutedKey(row) === key)
        const keptKeys = new Set(next.map((row) => unroutedKey(row)))
        const lostCount = base.filter((row) => !keptKeys.has(unroutedKey(row))).length
        dropped = existedBefore ? 0 : lostCount
        return next
      },
    }
    // Céder la main pendant la contention. Seul un verrou indisponible avant
    // toute mutation permet une nouvelle tentative, jamais une écriture incertaine.
    let merged
    do {
      if (stateFile() !== file) return { count: 0, dropped: 0, ok: false }
      merged = writeState({ watchers: {} }, options)
      if (merged?.writeError?.code !== 'lock_busy') break
      await new Promise(resolve => setTimeout(resolve, 10 + Math.random() * 40))
    } while (performance.now() < deadline)
    if (!merged || merged.writeError) return { count: 0, dropped: 0, ok: false }
    const wantKey = unroutedKey(record)
    const onDiskList = persistedInbox()
    const mineOnDisk = onDiskList.some((row) => unroutedKey(row) === wantKey)
    return { count: onDiskList.length, dropped, ok: mineOnDisk }
  } catch {
    return { count: 0, dropped: 0, ok: false }
  }
}

/** Réconcilier les deux instantanés de la boîte de réception sans réintroduire les entrées retirées. */
function mergeUnrouted(a, b) {
  const out = []
  const seen = new Set()
  for (const list of [Array.isArray(a) ? a : [], Array.isArray(b) ? b : []]) {
    for (const row of list) {
      if (!row || typeof row !== 'object') continue
      const key = unroutedKey(row)
      const at = out.findIndex((prev) => unroutedKey(prev) === key)
      if (at < 0) {
        seen.add(key)
        out.push(row)
        continue
      }
      const prev = out[at]
      if ((Number(row.seenCount) || 0) > (Number(prev.seenCount) || 0)) out[at] = row
    }
  }
  //
  if (out.length <= UNROUTED_MAX) return out
  const stamped = out.map((row, index) => {
    const t = Date.parse(String((row && row.at) || ''))
    return { row, index, t: Number.isFinite(t) ? t : -Infinity }
  })
  stamped.sort((x, y) => (x.t === y.t ? x.index - y.index : x.t - y.t))
  return stamped.slice(stamped.length - UNROUTED_MAX).map((x) => x.row)
}

// Référence #46.
// Référence issue #46.
// Traiter les diagnostics historiques avant toute projection ou restauration.
// Les titres et les autres événements ne sont pas des messages d’erreur.
function restoreDiagnostics(entry) {
  if (!entry || typeof entry !== 'object') return
  function restore(text) {
    if (entry.provider === 'gitlab') {
      const match = /^pr poll: approbations MR #(\d+) illisibles — curseur conservé, notes livrées\b(.*)$/.exec(text)
      if (match) return approvalFailure(match[1], /(?:HTTP|status) ([45]\d{2})\b/.exec(match[2])?.[1])
    }
    if (entry.provider === 'gitee') {
      const match = /^Gitee (\d{3}|échec de la requête) \(connexion à Gitee impossible/.exec(text)
      if (match) return 'Gitee ' + match[1] + serverCopy()('fr.connexion_gitee_impossible_2', 'réessayez plus tard')
      const review = /^((?:Sondage des demandes de fusion|Commentaires de la demande de fusion #\d+) : )([\s\S]*)$/.exec(text)
      if (review) {
        const status = /^Gitee \(HTTP (\d{3})\)/.exec(review[2])?.[1]
        return review[1] + giteeWatchFailure({ status, error: review[2] }, serverCopy())
      }
    }
    const wake = /^(?:Échec du réveil : |wake: )(throw:.*)$/is.exec(text)
    if (wake) return 'Échec du réveil : ' + wakeDiagnostic(wake[1])
    return watchDiagnostic(text)
  }
  if (entry.lastError) entry.lastError = restore(entry.lastError)
  if (typeof entry.lastWake === 'string' && entry.lastWake.startsWith('failed: ')) {
    entry.lastWake = 'failed: ' + wakeDiagnostic(entry.lastWake.slice(8))
  }
  if (entry.lastDeferred) entry.lastDeferred = wakeDiagnostic(entry.lastDeferred)
  if (Array.isArray(entry.history)) for (const item of entry.history) {
    if (item?.reason) item.reason = wakeDiagnostic(item.reason)
  }
  if (Array.isArray(entry.events)) for (const event of entry.events) {
    if (event?.kind === 'wake-failed' && event.text) event.text = wakeDiagnostic(restore(event.text))
    else if (event?.text && ['error', 'other', 'timeout'].includes(event.kind)) event.text = restore(event.text)
  }
}

function restoreFromBackup(repair) {
  try {
    const backup = migrateState(JSON.parse(readFileSync(stateFile() + '.bak', 'utf8'))).state
    for (const [id, value] of Object.entries(backup.watchers || {})) {
      const entry = migrateV1Watermark(value)
      if (entry.kind === 'pr' || id.startsWith('pr:')) syncPrCommentsProjection(entry)
      normalizePaused(entry, backup); normalizeAckLabel(entry)
      isolateUnboundAlerts(entry)
      restoreDiagnostics(entry)
      backup.watchers[id] = entry
    }
    stateSource = 'backup'
    if (repair) {
      const file = stateFile()
      const tmp = file + '.' + randomUUID() + '.tmp'
      try {
        writeFileSync(tmp, JSON.stringify(backup, null, 2), { mode: 0o600 })
        try { renameSync(file, file + '.corrupt-' + Date.now()) } catch {}
        renameSync(tmp, file)
      } catch {
        try { unlinkSync(tmp) } catch {}
      }
    }
    return backup
  } catch {
    return null
  }
}

// Entre une première lecture infructueuse et la réparation, un autre processus
// peut avoir publié un nouvel état. Reprendre la lecture après prise du verrou.
// Un lecteur en concurrence peut consulter la sauvegarde, sans toucher au disque.
function retryStateRead() {
  let lock = null
  try { lock = acquireStateWriteLock(true) } catch { /* Lecture seule si le verrou est inaccessible. */ }
  try {
    return readState(lock ? 'locked' : 'readonly')
  } finally {
    releaseStateWriteLock(lock)
  }
}

function readState(mode = 'normal') {
  let raw
  let primaryError = null
  try {
    raw = readFileSync(stateFile(), 'utf8')
  } catch (error) {
    primaryError = error
  }
  if (!primaryError) {
    try {
      // #109 : valider la structure AVANT migrateState — `null` ou un tableau est du JSON
      // valide mais un état invalide ; migrateState le normaliserait en état vide (masquant
      // une sauvegarde valide). On lève → le catch ci-dessous récupère le .bak.
      const parsedInput = JSON.parse(raw)
      if (parsedInput === null || typeof parsedInput !== 'object' || Array.isArray(parsedInput)) {
        throw new Error('Structure de l’état invalide. Un objet simple est attendu.')
      }
      const parsed = migrateState(parsedInput).state
      for (const [id, value] of Object.entries(parsed.watchers || {})) {
        const entry = migrateV1Watermark(value)
        if (entry.kind === 'pr' || id.startsWith('pr:')) syncPrCommentsProjection(entry)
        normalizePaused(entry, parsed); normalizeAckLabel(entry)
        isolateUnboundAlerts(entry)
        restoreDiagnostics(entry)
        parsed.watchers[id] = entry
      }
      stateSource = 'ok'
      return parsed
    } catch {
      if (mode === 'normal') return retryStateRead()
      const restored = restoreFromBackup(mode === 'locked')
      if (restored) return restored
      stateSource = 'corrupt'
      if (mode !== 'locked') return { watchers: {} }
      try { renameSync(stateFile(), stateFile() + '.corrupt-' + Date.now()) } catch {}
      try {
        const dir = stateDir()
        const olds = readdirSync(dir)
          .filter((name) => name.startsWith('watchers.json.corrupt-'))
          .sort()
        for (const name of olds.slice(0, Math.max(0, olds.length - 3))) {
          try { unlinkSync(join(dir, name)) } catch {   }
        }
      } catch {   }
      return { watchers: {} }
    }
  }
  // Référence #46.
  if (primaryError && (primaryError.code === 'ENOENT' || primaryError.code === 'EACCES' || primaryError.code === 'EPERM')) {
    if (mode === 'normal' && existsSync(stateFile() + '.bak')) return retryStateRead()
    if (mode !== 'normal') {
      const restored = restoreFromBackup(mode === 'locked')
      if (restored) return restored
    }
  }
  stateSource = 'new'
  return { watchers: {} }
}

function normalizeAckLabel(entry) {
  if (!entry || entry.provider !== 'gitee') return entry
  // Référence issue #11.
  if (typeof entry.ackLabel !== 'string' || !entry.ackLabel.trim()) return entry
  if (!isValidGiteeLabel(entry.ackLabel)) entry.ackLabel = suggestGiteeLabel(entry.ackLabel)
  return entry
}

/** Tenir compte des anciennes représentations de l’état de pause. */
function isEnabled(entry) {
  return isWatcherEnabled(entry)
}

function normalizePaused(entry, state) {
  const reason = migrationPause(state, entry)
  if (reason) entry.enabled = false
  if (!entry || isEnabled(entry)) return entry
  if (entry.lastError || entry.lastErrorAt || entry.consecutiveFailures) {
    entry.lastError = null
    entry.lastErrorAt = null
    entry.consecutiveFailures = 0
    entry.needsReauth = false
  }
  if (reason) entry.lastError = reason
  return entry
}
/** Lors d’une écriture concurrente, conserver les réglages récents et la progression la plus sûre. */
function mergeWatermark(diskEntry, memEntry) {
  if (!diskEntry) return migrateV1Watermark(memEntry)
  if (!memEntry) return migrateV1Watermark(diskEntry)
  const out = { ...diskEntry, ...memEntry }
  // Seule la transaction de vérification peut remplacer ces informations.
  if (diskEntry.forgeAccount) {
    out.forgeAccount = diskEntry.forgeAccount
    out.forgeRights = diskEntry.forgeRights
  }
  // Seule la transaction du journal peut modifier les reçus et la position.
  if (isRepository(diskEntry)) {
    out.repositoryJournal = diskEntry.repositoryJournal
    // Les dates de remise sont enregistrées avec le reçu dans le journal.
    if (diskEntry.repositoryJournal?.lastDeliveredAt) out.wakeTimes = diskEntry.wakeTimes
  }
  const seen = { ...(diskEntry.seen || {}) }
  for (const [key, at] of Object.entries(memEntry.seen || {})) {
    if (!seen[key] || Date.parse(at) >= Date.parse(seen[key])) seen[key] = at
  }
  out.seen = seen
  if (diskEntry.lastPoll && (!out.lastPoll || Date.parse(diskEntry.lastPoll) > Date.parse(out.lastPoll))) out.lastPoll = diskEntry.lastPoll
  const v2 = mergeWatermarkStates(migrateV1Watermark(diskEntry), migrateV1Watermark(memEntry))
  out.watermarkVersion = v2.watermarkVersion
  out.round = v2.round
  out.obs = v2.obs
  return out
}

// KB: concurrent-isolation.md — Couvrir la lecture, la fusion et le remplacement atomique sous le même verrou.
/** Seul le propriétaire du verrou courant peut le libérer, même si le fichier a été repris entre-temps. */
function releaseStateWriteLock(lock) {
  if (!lock) return
  try { closeSync(lock.fd) } catch {}
  try {
    if (readFileSync(lock.path, 'utf8') === lock.token) unlinkSync(lock.path)
  } catch {}
}

function acquireStateWriteLock(tryOnly = false) {
  const path = stateFile() + '.lock'
  //
  const STALE_MS = 60000
  const ownerPid = () => {
    try {
      const raw = readFileSync(path, 'utf8')
      const n = Number(String(raw).split(':')[0])
      return Number.isInteger(n) && n > 0 ? n : null
    } catch { return null }
  }
  const pidAlive = (pid) => {
    if (!pid) return false
    if (pid === process.pid) return true
    try { process.kill(pid, 0); return true } catch (e) {
      return e && e.code === 'EPERM'
    }
  }
  const isStale = () => {
    let age = null
    try { age = Date.now() - statSync(path).mtimeMs } catch { return false }
    const pid = ownerPid()
    return pid ? !pidAlive(pid) : age > STALE_MS
  }
  if (isStale()) { try { unlinkSync(path) } catch {   } }
  const token = process.pid + ':' + Date.now() + ':' + Math.random().toString(36).slice(2, 10)
  const LOCK_BUDGET_MS = 3000
  const deadline = Date.now() + LOCK_BUDGET_MS
  for (let attempt = 0; attempt < 600; attempt += 1) {
    if (attempt > 0 && Date.now() > deadline) break
    try {
      const fd = openSync(path, 'wx')
      try { writeFileSync(fd, token) } catch (error) {
        closeSync(fd)
        try { unlinkSync(path) } catch {}
        throw error
      }
      return { fd, path, token }
    } catch (error) {
      const contended = error && (error.code === 'EEXIST' || error.code === 'EPERM')
      if (!contended) throw error
      if (isStale()) { try { unlinkSync(path); continue } catch {   } }
      if (tryOnly) return null
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(20, 5 + attempt))
    }
  }
  throw new Error('Délai d’attente du verrou d’écriture dépassé. Réessayez.')
}

const MODULAR_STATE_KEYS = Object.freeze(['tickets', 'subscriptions', 'assignments', 'outbox', 'draft', 'drafts', 'promptConfig', 'locale', 'executorPaused'])

/** Calculer l’ETag sur les données qui peuvent changer la réponse, y compris les informations propres à la session.
 * #111 : empreinte ETag de /state — **stable à état d'alerte constant**.
 * `updatedAt` change à chaque requête (exclu, comme avant). **Aussi** l'âge relatif des
 * milliseconde — les inclure ferait 200/200 (ETag différent) au lieu de 200/304 tant que
 * l'alerte ne bouge pas. On fige donc l'empreinte sur l'État stable de l'alerte (quel
 * ticket, son statut, son kind) : le hash ne bouge qu'au **franchissement du seuil**
 * mutation** (un autre champ change). Le corps servi, lui, garde `sinceMs`/`reason`
 * pour l'affichage (« stopped for X minutes »).
 * Référence #111. */
export function computeStateETag(stateBody) {
  const fingerprint = { ...stateBody, updatedAt: undefined }
  if (fingerprint.modular && Array.isArray(fingerprint.modular.staleTickets)) {
    fingerprint.modular = {
      ...fingerprint.modular,
      staleTickets: fingerprint.modular.staleTickets.map((st) => ({
        ticketId: st && st.ticketId, status: st && st.status, kind: st && st.kind,
      })),
    }
  }
  return '"' + createHash('sha1').update(JSON.stringify(fingerprint)).digest('hex').slice(0, 16) + '"'
}

// Issue #149 : « les routes ont bien été montées ». Le relevé de montage est écrit par
// apply() (succès : routes + failed ; échec : error). Absent (vieux fichier), le process
// courant sert justement cette route — on considère alors les routes montées.
function modularRoutesMounted(state) {
  const server = state && state.server && typeof state.server === 'object' ? state.server : null
  if (!server) return true
  if (server.error != null) return false
  return !Array.isArray(server.failed) || server.failed.length === 0
}

function buildModularProjection(state, ctx = {}, defaultLocale, options = {}) {
  const tickets = state.tickets
  const subscriptions = state.subscriptions && state.subscriptions.subscriptions !== undefined
    ? state.subscriptions.subscriptions
    : state.subscriptions
  const assignments = state.assignments
  const outbox = state.outbox && Array.isArray(state.outbox.outbox) ? state.outbox.outbox : state.outbox
  // Issue #149 : « première utilisation ». Un profil lu avec succès qui n'a aucune
  // histoire modulaire a des collections VIDES (zéro connu), pas inconnues — le panneau
  // peut alors expliquer quand arrivent les tickets. Dès qu'il existe une histoire
  // modulaire, ou que la lecture n'est pas fiable / les routes ne sont pas montées
  // (options.firstRunAllowed), les collections manquantes restent inconnues : c'est une
  // réponse incomplète, pas une première utilisation.
  const outboxList = Array.isArray(outbox) ? outbox : []
  const draft = selectTicketDraft(state)
  const hasModularHistory = Object.keys(tickets || {}).length > 0
    || Object.keys(subscriptions || {}).length > 0
    || Object.keys(assignments || {}).length > 0
    || outboxList.length > 0
    || draft != null
  const firstRun = !hasModularHistory && options.firstRunAllowed !== false
  const projectionInput = firstRun
    ? { tickets: {}, subscriptions: {}, assignments: {}, outbox: [] }
    : { tickets, subscriptions, assignments, outbox }
  const workerActive = Object.values(assignments || {}).some((assignment) => assignment && String(assignment.sessionId || '').startsWith('worker-') && assignment.status !== 'ended')
  // Cordis lève une exception à la lecture directe d’un service non injecté (nº 15).
  const workerUnavailable = workerActive && !optionalHostService(ctx, 'sessionController')
  const health = []
  if (lastWriteError) health.push({ name: 'state', state: 'error', detail: lastWriteError.message || null })
  if (workerActive || Object.keys(tickets || {}).length > 0) {
    health.push({ name: 'executor', state: workerUnavailable ? 'paused' : 'ready', detail: workerUnavailable ? 'Le service de session dédié est indisponible.' : workerActive ? 'worker' : 'inline' })
  }
  const staleTickets = scanStaleTickets(tickets, Date.now())
  return {
    // Renvoyé même vide : le panneau peut ainsi distinguer « analysé et rien trouvé » de « non analysé ».
    staleTickets,
    // Issue #149 : marqueur de première utilisation (profil neuf, lecture fiable,
    // routes montées) — le client distingue alors « première utilisation » de
    // « réponse incomplète » sans déduire un zéro qui ne serait pas connu.
    ...(firstRun ? { firstRun: true } : {}),
    records: projectRecords(projectionInput),
    execution: projectExecution({ ...projectionInput, health, paused: state.executorPaused === true || workerUnavailable }),
    deployment: projectDeployment({ health, stateDir: stateDir(), problem: lastWriteError }),
    draft,
    actions: true,
    // Issue #52 — priorité de la locale du panneau (documentée) : la config explicite
    // du plugin d’abord. « fr » est la seule préférence explicite non ambiguë — c’est
    // la seule valeur que la projection affirme. « zh » est le défaut du schéma :
    // une fois cordis/schemastery appliqués, il est indissociable de « non défini »
    // (validate({}) → { locale: 'zh' }), donc sans « fr » on n’affirme rien — le
    // composant retombe sur la locale hôte/navigateur, puis « zh ». La locale stockée
    // (state.locale) n’est plus une source : le moteur n’écrit plus de « zh » implicite
    // (createModularRuntimeState) et un « zh » legacy déjà persisté ne doit pas
    // écraser une config explicite.
    ...(normalizeLanguage(defaultLocale) === 'fr' ? { locale: 'fr' } : {}),
  }
}

function requestSessionScope(req, body = {}, say = serverCopy()) {
  const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
  // L'absence de sélecteur conserve le panneau global historique. Une valeur
  // explicitement vide ou répétée ne doit jamais élargir une lecture.
  for (const key of ['sessionId', 'scope']) {
    const values = url.searchParams.getAll(key)
    if (values.length > 1 || (values.length && !values[0].trim())) {
      return { error: 'Le périmètre de la requête est vide ou ambigu.' }
    }
  }
  if (body && Object.hasOwn(body, 'sessionId') &&
      (typeof body.sessionId !== 'string' || !body.sessionId.trim())) {
    return { error: 'Indiquez une session valide.' }
  }
  const querySession = String(url.searchParams.get('sessionId') || '').trim()
  const bodySession = String(body && body.sessionId || '').trim()
  if (querySession && bodySession && querySession !== bodySession) {
    return { error: say`query and body sessionId must match` }
  }
  const bodyScope = String(body?.scope || '').trim()
  if (bodyScope && bodyScope !== 'global') return { error: say`scope must be global when supplied` }
  const scope = String(url.searchParams.get('scope') || bodyScope).trim()
  if (scope && scope !== 'global') return { error: say`scope must be global when supplied` }
  const sessionId = bodySession || querySession
  if (scope === 'global' && sessionId) return { error: say`scope=global cannot be combined with sessionId` }
  return {
    sessionId,
    explicitGlobal: scope === 'global',
    legacyGlobal: !sessionId && scope !== 'global',
  }
}

function directSessionId(value) {
  const text = String(value || '').trim()
  return text && !text.startsWith('worker-') ? text : ''
}

function ticketSessionIds(state, ticket) {
  const ids = new Set()
  const directOwner = directSessionId(ticket && ticket.ownerSessionId)
  if (directOwner) return new Set([directOwner])
  const assignment = ticket && state.assignments && state.assignments[ticket.assignmentId]
  if (assignment?.sessionId === workerSessionId(ticket.id) && assignment.originSessionId) {
    const origin = directSessionId(assignment.originSessionId)
    return origin ? new Set([origin]) : ids
  }
  const assignmentSession = directSessionId(assignment && assignment.sessionId)
  if (assignmentSession) return new Set([assignmentSession])
  const subscriptions = state.subscriptions && state.subscriptions.subscriptions !== undefined
    ? state.subscriptions.subscriptions
    : state.subscriptions
  for (const row of Object.values(subscriptions || {})) {
    if (!row || row.ticketId !== ticket.id || row.active !== true) continue
    const sessionId = directSessionId(row.sessionId)
    if (sessionId) ids.add(sessionId)
  }
  if (ids.size > 0) return ids

  const workerOwned = String(ticket && ticket.ownerSessionId || '').startsWith('worker-')
    || String(assignment && assignment.sessionId || '').startsWith('worker-')
    || Object.values(subscriptions || {}).some((row) => row && row.ticketId === ticket.id
      && String(row.sessionId || '').startsWith('worker-'))
  if (!workerOwned) return ids
  const threadKey = String(ticket && ticket.threadKey || '')
  const separator = threadKey.lastIndexOf('#')
  const threadPrefix = separator > 0 ? threadKey.slice(0, separator) : ''
  for (const watcher of Object.values(state.watchers || {})) {
    // Anciennes affectations sans origine. Le mode de la veille a pu changer.
    if (!watcher || isRepository(watcher) || !(Date.parse(watcher.createdAt) <= Date.parse(ticket.createdAt))) continue
    const prefix = runtimeProject(watcher) + ':' + String(watcher.repo || '')
    const sessionId = directSessionId(watcher.sessionId)
    if (threadPrefix && prefix === threadPrefix && sessionId) ids.add(sessionId)
  }
  return ids
}

function ticketBelongsToSession(state, ticket, sessionId) {
  if (!ticket || !sessionId) return false
  const owners = ticketSessionIds(state, ticket)
  return owners.size === 1 && owners.has(sessionId)
}

function modularOutboxRows(state) {
  return Array.isArray(state.outbox) ? state.outbox
    : state.outbox && Array.isArray(state.outbox.outbox) ? state.outbox.outbox : []
}

function outboxBelongsToSession(state, message, sessionId) {
  if (!message || !sessionId) return false
  if (message.channel?.type === 'ack') return ackTarget(state, message)?.sessionId === sessionId
  const ticket = state.tickets && state.tickets[message.ticketId]
  if (ticket) return ticketBelongsToSession(state, ticket, sessionId)
  const watcherId = String(message.channel && message.channel.watcherId || '')
  const watcher = watcherId && state.watchers && state.watchers[watcherId]
  if (watcher) return watcher.sessionId === sessionId
  return false
}

function scopeModularStateToSession(state, sessionId) {
  const tickets = Object.fromEntries(Object.entries(state.tickets || {})
    .filter(([, ticket]) => ticketBelongsToSession(state, ticket, sessionId)))
  const ticketIds = new Set(Object.keys(tickets))
  const subscriptionRows = state.subscriptions && state.subscriptions.subscriptions !== undefined
    ? state.subscriptions.subscriptions
    : state.subscriptions
  const subscriptions = Object.fromEntries(Object.entries(subscriptionRows || {})
    .filter(([, row]) => row && ticketIds.has(row.ticketId)))
  const assignments = Object.fromEntries(Object.entries(state.assignments || {})
    .filter(([, row]) => row && ticketIds.has(row.ticketId)))
  const outbox = modularOutboxRows(state).filter((message) => outboxBelongsToSession(state, message, sessionId))
  return {
    ...state,
    tickets,
    subscriptions: state.subscriptions && state.subscriptions.subscriptions !== undefined
      ? { ...state.subscriptions, subscriptions }
      : subscriptions,
    assignments,
    outbox: state.outbox && !Array.isArray(state.outbox) && Array.isArray(state.outbox.outbox)
      ? { ...state.outbox, outbox }
      : outbox,
    drafts: undefined,
    draft: selectTicketDraft(state, (ticketId) => ticketIds.has(ticketId)),
  }
}

function modularVersionOf(state) {
  return Number.isSafeInteger(state && state.modularVersion) && state.modularVersion >= 0 ? state.modularVersion : 0
}

async function mutateRuntime(mutator, attempts = 4) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const current = readState()
    const result = await mutator(current)
    const next = result && result.state ? result.state : result
    const written = commitModularState(modularVersionOf(current), () => next)
    if (!written.writeError) return result && result.state ? { ...result, state: written } : written
    if (written.writeError.code !== 'MODULAR_CAS_CONFLICT') return written
  }
  throw new Error('Trop de modifications concurrentes. Relisez les réglages et réessayez.')
}

// Une modification sans auteur attesté est une information pour la
// session propriétaire. Elle ne constitue pas un ordre de reprise du travail.
function completedThread(state, entry, item) {
  const thread = threadFor(entry, item.number)
  const ticket = state.tickets?.['ticket:' + thread]
  const sub = state.subscriptions?.subscriptions?.[thread]
  const assignment = state.assignments?.[ticket?.assignmentId]
  if (ticket?.threadKey !== thread || ticket.status !== 'ended' || ticket.endReason !== 'completed'
      || !sub?.active || sub.ticketStatus !== 'ended' || sub.endReason !== 'completed' || sub.ticketId !== ticket.id
      || assignment?.status !== 'ended' || sub.sessionId !== assignment.sessionId || assignment.ticketId !== ticket.id
      || !ticketBelongsToSession(state, ticket, entry.sessionId)) return null
  return { ticket, sub, assignment }
}

function sameWatchForReply(current, entry) {
  return sameGeneration(current, entry) && isEnabled(current) && !current.observe &&
    current.ownerSessionId === entry.ownerSessionId && current.executionMode === entry.executionMode &&
    current.projectId === entry.projectId && isDeepStrictEqual(current.forgeAccount, entry.forgeAccount) &&
    isDeepStrictEqual(current.filters, entry.filters) && sameDeliverySettings(current, entry)
}

function canDeliverReplies(state, entry, items) {
  const current = state.watchers?.[entry.id]
  return items.every(item => {
    const proof = replyEvidence.get(item)
    if (!proof) return true
    if (!sameWatchForReply(current, entry)) return false
    const key = issueKey(item)
    if (!isDeepStrictEqual(current.obs?.[key]?.handled ?? null, entry.obs?.[key]?.handled ?? null)) return false
    if (!proof.assignmentId) return true
    return completedThread(state, entry, item)?.assignment.id === proof.assignmentId
  })
}

async function notifyProject(ctx, entry, items, selected, text, baseMs, say) {
  const target = await sessionForPoll(ctx, entry, baseMs, say)
  if (!target) return { ok: false, reason: entry.lastDeferred || entry.lastError }
  const running = await runningSubagents(ctx, entry.sessionId)
  const state = readState()
  const current = state.watchers?.[entry.id]
  if (state.executorPaused || !sameWatchForReply(current, entry) || items.some(item => {
    const thread = completedThread(state, entry, item)
    const row = current.obs?.[issueKey(item)]
    return !thread || thread.assignment.id !== selected.get(item) ||
      row?.delivered?.cursor === item.cursor || row?.handled?.cursor === item.cursor ||
      !isDeepStrictEqual(row?.handled, entry.obs?.[issueKey(item)]?.handled)
  })) return { ok: false, reason: 'La destination du suivi a changé. Nouvelle vérification au prochain sondage.' }
  const result = wake(ctx, entry.sessionId, text, running, forgeName(entry), say, target.resumed ? target.agent : null)
  if (result.ok) {
    for (const item of items) {
      // Mémoriser le titre après réception, sans rouvrir le ticket.
      await recordRuntimeDelivery(entry, item, ctx)
    }
  }
  return result
}

async function recordRuntimeDelivery(entry, item, ctx = null) {
  const threadKey = threadFor(entry, item.number)
  const mode = entry.executionMode === 'worker' ? 'worker' : 'inline'
  const workdir = entry.workdir || process.cwd()
  const proof = replyEvidence.get(item)
  const comment = proof ? proof.human : item.lastComment
  const event = {
    threadKey,
    id: String(item.cursor || item.updated_at || item.key || `${threadKey}:initial`),
    type: comment ? 'comment' : 'update',
    actor: !comment?.login ? 'system' : comment.self || automated(comment) ? 'agent' : 'human',
    body: String(comment?.text || item.title || ''),
    at: new Date().toISOString(),
  }
  return mutateRuntime(async (state) => {
    const previous = state.tickets?.['ticket:' + threadKey]
    if (previous && !ticketBelongsToSession(state, previous, entry.sessionId)) {
      return { state, reason: 'Ce ticket est déjà affecté à une autre session ou son origine est incertaine.' }
    }
    if (proof && !canDeliverReplies(state, entry, [item])) {
      return { state, reason: 'La surveillance a changé. Actualisez le suivi.' }
    }
    // Les anciennes versions ont parfois évalué une note personnelle au
    // lieu de remettre la réponse qui la précède. Réexaminer uniquement
    // cette décision sans reçu, pour la même affectation encore terminée.
    const identity = JSON.stringify([threadKey, event.id])
    const seen = state.subscriptions?.seenEvents?.[identity]
    if (proof?.human && seen?.reason === 'ended-non-human-event' && seen.disposition === 'eval') {
      const thread = completedThread(state, entry, item)
      const row = state.watchers[entry.id].obs?.[issueKey(item)]
      if (thread && seen.ticketId === previous.id && seen.sessionId === thread.assignment.sessionId &&
          seen.threadKey === threadKey && seen.eventId === event.id && row?.handled &&
          row.delivered?.cursor !== event.id && row.handled.cursor !== event.id &&
          previous.history.at(-1)?.eventId === 'ack:' + entry.id + ':' + item.number + ':' + row.handled.at &&
          !modularOutboxRows(state).some(msg => msg.id === workerDeliveryId(previous, item)) &&
          isDeepStrictEqual(row.handled, entry.obs[issueKey(item)]?.handled)) {
        const seenEvents = { ...state.subscriptions.seenEvents }
        delete seenEvents[identity]
        state = { ...state, subscriptions: { ...state.subscriptions, seenEvents } }
      }
    }
    const routed = await routeRuntimeEvent(state, event, {
      mode, sessionId: entry.sessionId, workdir, deferExecution: true,
      executor: optionalHostService(ctx, 'sessionController') ? createDshExecutor(ctx) : undefined,
    })
    if (routed.disposition === 'eval' && !routed.ticket) {
      const ensured = ensureTicket(routed.state, {
        threadKey, sessionId: entry.sessionId, workdir, mode,
        at: event.at, eventId: event.id, title: item.title,
      })
      return { ...ensured, disposition: 'deliver' }
    }
    // Issue 147 : un ticket existant doit suivre le titre de la forge — le poll passe
    // le titre (masqué ici, au point d'entrée) ; setTitle est idempotent.
    if (routed.ticket && item.title !== undefined && item.title !== null) {
      const refreshed = setTicketTitle(routed.ticket, { title: redact(String(item.title)) })
      if (refreshed !== routed.ticket) {
        return { ...routed, state: { ...routed.state, tickets: { ...routed.state.tickets, [refreshed.id]: refreshed } } }
      }
    }
    return routed
  })
}

function prepareRuntimeCompletion(ctx, ticketId, options, expectedAssignmentId, sessionId, checkAck) {
  function checkAssignment(state) {
    checkAck?.()
    const current = state.tickets?.[ticketId]
    if ((current?.assignmentId ?? null) !== expectedAssignmentId ||
        (sessionId && !ticketBelongsToSession(state, current, sessionId))) {
      throw new Error('L’affectation du ticket a changé. La nouvelle exécution reste en cours.')
    }
  }
  const host = createDshExecutor(ctx, {
    // L’hôte peut avoir attendu pendant la résolution de l’agent.
    beforeStop: () => checkAssignment(readState()),
  })
  // En cas de conflit, réutiliser seulement les arrêts confirmés par l’hôte
  // pour la même affectation et la même tentative.
  const stops = new Map()
  const executor = {
    ...host,
    async stop(request) {
      const { id, sessionId, attempts } = request.assignment
      const key = JSON.stringify([id, sessionId, attempts])
      if (!stops.has(key)) stops.set(key, await host.stop(request))
      return stops.get(key)
    },
  }
  return (state) => {
    checkAssignment(state)
    return completeRuntimeTicket(state, ticketId, { ...options, mode: 'persisted', executor })
  }
}

async function completeRuntimeForAck(ctx, entry, number, eventId, assignmentId, checkAck) {
  const ticketId = 'ticket:' + threadFor(entry, number)
  const complete = prepareRuntimeCompletion(ctx, ticketId, {
    reason: 'completed', eventId, at: new Date().toISOString(),
  }, assignmentId === undefined ? readState().tickets?.[ticketId]?.assignmentId ?? null : assignmentId, entry.sessionId, checkAck)
  const result = await mutateRuntime((state) => ticketBelongsToSession(state, state.tickets?.[ticketId], entry.sessionId)
    ? complete(state) : { state })
  if (result.writeError) throw new Error(result.writeError.message)
  return result
}

const workerMessage = (_state, message) => message.channel?.type === 'worker'
const forSession = sessionId => (state, message) => outboxBelongsToSession(state, message, sessionId)

function classifyRuntimeOutboxMessage(state, message) {
  const channel = message.channel || {}
  if (channel.type === 'ack') {
    const target = ackTarget(state, message)
    if (target && (target.enabled === false || target.observe === true)) return { status: 'deferred' }
    return null
  }
  if (channel.type !== 'worker') return null
  const ticket = state.tickets?.[message.ticketId]
  const assignment = state.assignments?.[ticket?.assignmentId]
  if (!ticket || ticket.status === 'ended' || !assignment || assignment.status === 'ended'
    || assignment.ticketId !== ticket.id || assignment.sessionId !== workerSessionId(ticket.id)) {
    return { status: 'gone', error: 'L’affectation à la session dédiée a pris fin.' }
  }
  // Les anciennes entrées n’ont pas de génération. Seule la toute première affectation peut les revendiquer si elle n’a jamais été remplacée.
  if (channel.assignmentId === undefined) {
    if (assignment.id !== 'assign:' + ticket.id + ':1' || ticket.resumeCount > 0) {
      return { status: 'gone', error: 'Impossible de confirmer la destination de cet ancien message.' }
    }
  } else if (channel.assignmentId !== assignment.id) {
    return { status: 'gone', error: 'L’affectation à la session dédiée a changé.' }
  }
  return state.executorPaused === true ? { status: 'deferred' } : null
}

async function sendRuntimeOutboxMessage(ctx, message, providers = [], select) {
  const channel = message.channel || {}
  const say = serverCopy(channel.locale)
  if (channel.type === 'worker') {
    const state = readState()
    const check = current => select && !select(current, message)
      ? { status: 'deferred' } : classifyRuntimeOutboxMessage(current, message)
    let blocked = check(state)
    if (blocked) return blocked
    try {
      const receipt = await startRuntimeAssignment(state, {
        ticketId: message.ticketId,
        executor: createDshExecutor(ctx, {
          beforePrompt() {
            // Un arrêt, une réaffectation ou une pause du traitement peut survenir pendant la résolution de l’hôte.
            blocked = check(readState())
            if (blocked) throw new Error('La session dédiée ne peut plus recevoir ce message.')
          },
        }),
        prompt: message.body,
        messageId: message.id,
      })
      return { ok: true, receipt }
    } catch (error) {
      if (blocked) return blocked
      throw error
    }
  }
  if (channel.type !== 'ack') return { ok: false, error: 'Canal d’envoi inconnu · ' + String(channel.type) }
  const state = readState()
  if (select && !select(state, message)) return { status: 'deferred' }
  const entry = ackTarget(state, message)
  const obsolete = { status: 'gone', ok: false, error: 'La veille a été supprimée, remplacée ou sa cible a changé.' }
  if (!entry) return obsolete
  const interrupted = () => classifyRuntimeOutboxMessage(readState(), message) || obsolete
  const isCurrent = ackGuard(ctx, entry, message)
  if (!isCurrent()) return interrupted()
  // Les anciennes files peuvent précéder le contrôle effectué par watch_ack.
  if (forgeName(entry) === 'gitlab' && channel.comment && !isSafeGitlabComment(message.body)) {
    return { ok: false, stage: 'comment', error: GITLAB_COMMENT_REFUSED }
  }
  const invalidLabel = forgeName(entry) === 'gitlab' && gitlabLabelWriteError(channel.label)
  if (invalidLabel) return { ok: false, stage: 'ensure-label', error: invalidLabel }
  if (forgeName(entry) === 'gitlab' && !isValidGitlabLabel(channel.label)) {
    return { ok: false, stage: 'ensure-label', error: say('fr.nom_etiquette_gitlab_doit_contenir_moins') }
  }
  const verifyAccount = () => checkWatcherAccount(entry, { write: true })
  const accountError = await verifyAccount()
  if (accountError) return { ok: false, stage: 'account', error: accountError }
  if (!isCurrent()) return interrupted()
  const sources = createSourceRegistry([
    createGithubProvider({ run, env: ghEnv() }),
    createGiteeProvider({ token: String(readSecrets().giteeToken || ''), say }),
    // #30 : le jeton se résout par instance (hôte de la veille) — gitlab.com garde
    // `gitlabToken`, une instance déclarée lit `gitlabHostTokens[hôte]`.
    createGitlabProvider({ tokenFor: gitlabTokenFor, say }),
    ...providers,
  ])
  const provider = sources.get(String(entry.provider || 'github').toLowerCase(), 'ack')
  const row = entry.obs?.[issueKey({ number: channel.number })]
  const last = row?.handled && (!row.delivered || row.handled.round >= row.delivered.round) ? row.handled : row?.delivered
  const ackWindow = { comment: channel.comment === true, source: last?.cursor?.startsWith?.('h:') ? last.cursor : null }
  let alreadySent = false
  if (channel.comment) {
    const marker = await findOutboxComment(entry, channel.number, channel.kind, message.id, { say, withLimit: !ackWindow.source })
    if (!marker.ok) return { ok: false, stage: 'comment', error: marker.error }
    alreadySent = marker.found
    ackWindow.limit = marker.limit
    if (!isCurrent()) return interrupted()
  }
  const ack = await provider.acknowledge({
    repo: channel.repo, host: entry.host, number: channel.number, label: channel.label, kind: channel.kind,
    // Le commentaire est publié après la pose de l’étiquette. Une fois
    // retrouvé, le relire suffit, même si quelqu’un a retiré l’étiquette.
    ...(['github', 'gitlab'].includes(forgeName(entry)) ? { ackWindow, readOnly: alreadySent } : {}),
    ...(['github', 'gitlab', 'gitee'].includes(forgeName(entry)) ? { projectId: entry.projectId, isCurrent, verifyAccount } : {}),
    note: channel.comment && !alreadySent ? withOutboxMarker(message.body, message.id) : '',
  })
  if (!isCurrent()) return interrupted()
  return { ...ack, alreadySent }
}

const RUNTIME_OUTBOX_HOSTS_KEY = Symbol.for('dsh-session-superagent.modularOutboxHosts')
const runtimeOutboxHosts = (globalThis[RUNTIME_OUTBOX_HOSTS_KEY] ||= new Map())

function runtimeOutbox(ctx, providers = []) {
  if (!ctx || (typeof ctx !== 'object' && typeof ctx !== 'function')) {
    return createModularOutboxHost({
      readState: async () => readState(), commitModularState,
      classify: classifyRuntimeOutboxMessage,
      send: (message, select) => sendRuntimeOutboxMessage(ctx, message, providers, select),
    })
  }
  const key = stateFile()
  let slot = runtimeOutboxHosts.get(key)
  if (!slot) {
    slot = { ctx, providers, host: null }
    slot.host = createModularOutboxHost({
      readState: async () => readState(), commitModularState,
      classify: classifyRuntimeOutboxMessage,
      send: (message, select) => sendRuntimeOutboxMessage(slot.ctx, message, slot.providers, select),
    })
    runtimeOutboxHosts.set(key, slot)
  }
  slot.ctx = ctx
  slot.providers = providers
  return slot.host
}

function workerOutbox(ctx) {
  return runtimeOutbox(ctx)
}

function workerDeliveryId(ticket, item) {
  return 'worker:' + createHash('sha1').update(JSON.stringify([ticket.id, item.cursor || item.updated_at || '', item.body || ''])).digest('hex').slice(0, 24)
}

async function deliverWorkerItem(ctx, entry, item, prompt) {
  const runtime = await recordRuntimeDelivery(entry, item, ctx)
  const ticket = runtime.ticket
  if (runtime.writeError || !ticket || ticket.status === 'ended' || !runtime.assignment) {
    return { ok: false, key: String(item.key || item.number), error: runtime.writeError?.message || runtime.reason || 'Aucune affectation active à une session dédiée.' }
  }
  // #95 : l'identifiant de livraison dérive du curseur sémantique posé par
  // pollWithItems avant la livraison — pas de `updated_at` seul : deux versions
  // partageant le même horodatage portent désormais des ids distincts, tandis
  // qu'une relecture identique (même curseur) retombe sur l'id existant.
  const id = workerDeliveryId(ticket, item)
  const host = workerOutbox(ctx)
  const enqueued = await host.enqueue({
    id, ticketId: ticket.id,
    channel: { type: 'worker', assignmentId: runtime.assignment.id, repo: entry.repo, number: String(item.number) },
    body: String(prompt || ''),
  })
  // #95 : aucun message nouveau n'a été créé → pas de « sent ». La relecture
  // identique (même curseur) rapporte duplicate au lieu d'un ok/sent trompeur :
  // le worker avait déjà reçu cette version, rien n'est reparti cette fois-ci.
  // La disposition de routage « ignore » coïncide ici avec l'absence de message
  // nouveau ; c'est le `reused` de l'enqueue qui fait foi.
  if (enqueued.status === 'duplicate' || enqueued.reused === true) {
    return {
      ok: false, key: String(item.key || item.number), ticketId: ticket.id,
      status: 'duplicate', error: 'Doublon écarté. Cette version a déjà été remise.',
    }
  }
  if (readState().executorPaused === true) return { ok: true, status: 'queued', paused: true, state: await host.read() }
  const report = await host.flush({
    ticketId: ticket.id, limit: 4,
    select: (root, message) => workerMessage(root, message) && outboxBelongsToSession(root, message, entry.sessionId),
  })
  const current = report.results.find((result) => result.id === id)
  const persisted = await host.read()
  const messages = Array.isArray(persisted.outbox) ? persisted.outbox : persisted.outbox && persisted.outbox.outbox || []
  const stored = messages.find((message) => message.id === id)
  const ok = current && current.status === 'sent' || stored && stored.status === 'sent'
  return {
    ok: Boolean(ok), key: String(item.key || item.number), ticketId: ticket.id,
    status: current && current.status || stored && stored.status || 'unknown',
    error: current && current.error || (!ok ? 'Remise à la session dédiée non confirmée.' : null),
  }
}

/** Télécharger les images autorisées et joindre les chemins et la consigne de prudence à la notification.
 * @returns {Promise<string[]>} Chemins des images et précautions de lecture. */
async function collectImageLines({ repo, kind, number, texts, urls: extraUrls, provider, token, fetchImpl, label, locale }) {
  if (provider === 'gitee') return []
  const urls = []
  const add = (url) => { if (url && !urls.includes(url)) urls.push(String(url)) }
  for (const text of Array.isArray(texts) ? texts : []) {
    for (const url of extractImageUrls(text)) add(url)
  }
  for (const url of Array.isArray(extraUrls) ? extraUrls : []) add(url)
  if (urls.length === 0) return []
  const injected = typeof fetchImpl === 'function'
  if (!injected && isOfflineMode()) {
    return ['[Images] ' + label + ' — téléchargement indisponible hors ligne. Relance la vérification avec une connexion.']
  }
  try {
    const result = await downloadImages({
      urls, locale,
      dir: imageDirFor(stateDir(), repo, kind, number),
      token: String(token || ''),
      fetchImpl: injected ? fetchImpl : undefined,
      maxCount: DEFAULT_IMAGE_LIMITS.maxCount,
      deadlineMs: DEFAULT_IMAGE_LIMITS.deadlineMs,
    })
    return imageNoteLines({ label, locale, files: result.files, failures: result.failures })
  } catch (error) {
    //
    // Référence PR #76.
    if (error instanceof TypeError) {
      return ['[Images] Erreur interne de traitement pour ' + label + ' : ' + shortErrText(error)]
    }
    return []
  }
}

/** Résumer l’erreur en une seule ligne de 120 caractères au plus. */
function shortErrText(error) {
  const text = String((error && error.message) || error || '').replace(/\s+/g, ' ').trim()
  return [...text].slice(0, 120).join('') || 'Erreur inconnue'
}

/** Respecter l’ordre des tickets et isoler les échecs de téléchargement. */
async function collectIssueImageLines(entry, listed, deps = {}, locale) {
  const token = String(readSecrets().token || '')
  const pairs = await Promise.all(listed.map(async (item) => [
    String(item.number),
    await collectImageLines({
      repo: entry.repo,
      kind: 'issue',
      number: item.number,
      texts: [item.body],
      urls: item.lastComment && Array.isArray(item.lastComment.images) ? item.lastComment.images : [],
      provider: entry.provider,
      token,
      fetchImpl: deps.fetchImpl,
      label: '#' + item.number, locale,
    }),
  ]))
  const map = new Map()
  for (const [key, lines] of pairs) if (lines.length > 0) map.set(key, lines)
  return map
}

async function deliverWorkerBatch(ctx, entry, listed, promptForItem) {
  const results = []
  for (const item of listed) {
    try {
      results.push(await deliverWorkerItem(ctx, entry, item, promptForItem(item)))
    } catch (error) {
      results.push({ ok: false, key: String(item.key || item.number), error: String(error && error.message || error) })
    }
  }
  const deliveredItems = listed.filter((item, index) => results[index] && results[index].ok)
  const firstError = results.find((result) => !result.ok)
  return {
    ok: deliveredItems.length > 0,
    results,
    deliveredItems,
    reason: firstError && firstError.error || null,
  }
}

async function filterAdmissionBatch(ctx, items, deps = {}) {
  const gate = deps.admissionGate || optionalHostService(ctx, 'admissionGate') || (() => 'accept')
  const assessment = deps.admissionAssessment || optionalHostService(ctx, 'admissionAssessment') || (() => 'accept')
  const accepted = []
  for (const item of items) {
    const result = await evaluateAdmission({ candidate: item, gate, assessment })
    if (result.disposition === 'accept') accepted.push(item)
  }
  return accepted
}

const ABORT_MODULAR_MUTATION = Symbol('abort modular mutation')

function commitModularState(expectedVersion, mutate) {
  if (typeof mutate !== 'function') throw new TypeError('La fonction de modification de l’état modulaire est requise.')
  return writeState(readState(), { expectedModularVersion: expectedVersion, modularMutator: mutate })
}

function writeState(state, options = {}) {
  let lock = null
  let tmpPath = ''
  try {
    mkdirSync(stateDir(), { recursive: true })
    // Recharger la version courante sous verrou avant de la fusionner avec les seuls champs concernés.
    lock = acquireStateWriteLock(options.tryLock)
    if (lock === null) return { writeError: { code: 'lock_busy', message: 'État en cours de modification.' } }
    // Une suppression concurrente doit prévaloir sur le résultat de la lecture en cours.
    const disk = readState('locked')
    if (options.expectedWatcher) {
      const { id, before, expectedActionRevision } = options.expectedWatcher
      const current = disk.watchers?.[id]
      const conflict = before
        ? !sameGeneration(current, before) || current.ownerSessionId !== before.ownerSessionId
          || (expectedActionRevision !== undefined && expectedActionRevision !== watchActionRevision(current))
          || !isDeepStrictEqual(current.forgeAccount, before.forgeAccount)
          || current.projectId !== before.projectId || !isDeepStrictEqual(current.repositoryRule, before.repositoryRule)
        : Boolean(current)
      if (conflict) return { ...disk, writeError: { code: 'watcher_changed',
        message: 'Cette surveillance a changé. Actualisez la liste avant de recommencer.' } }
    }
    const tombstones = { ...(disk.deleted || {}), ...(state.deleted || {}) }
    // Une suppression concurrente doit prévaloir sur le résultat de la lecture en cours.
    for (const id of (Array.isArray(options.revive) ? options.revive : [])) delete tombstones[id]
    const merged = { ...disk, ...state }
    for (const key of MODULAR_STATE_KEYS) {
      if (disk[key] !== undefined) merged[key] = disk[key]
      else if (!options.modularMutator) delete merged[key]
    }
    if (typeof options.unroutedMutator === 'function') {
      const base = Array.isArray(disk.unrouted) ? disk.unrouted : []
      const changed = options.unroutedMutator(base)
      merged.unrouted = Array.isArray(changed) ? changed.slice() : base.slice()
    } else if (Array.isArray(disk.unrouted) || Array.isArray(state.unrouted)) {
      merged.unrouted = options.unroutedReplace === true
        ? (Array.isArray(state.unrouted) ? state.unrouted.slice() : [])
        : mergeUnrouted(disk.unrouted, state.unrouted)
    }
    if (disk.modularVersion !== undefined) merged.modularVersion = disk.modularVersion
    else if (!options.modularMutator) delete merged.modularVersion
    if (options.modularMutator) {
      const expected = options.expectedModularVersion
      if (!Number.isSafeInteger(expected) || expected < 0 || modularVersionOf(disk) !== expected) {
        const error = new Error(`Conflit de révision de l’état modulaire · attendue ${String(expected)}, actuelle ${modularVersionOf(disk)}`)
        error.code = 'MODULAR_CAS_CONFLICT'
        throw error
      }
      const next = options.modularMutator(disk)
      if (next === ABORT_MODULAR_MUTATION) return disk
      if (!next || typeof next !== 'object') throw new TypeError('La fonction de modification de l’état modulaire doit renvoyer un objet.')
      for (const key of MODULAR_STATE_KEYS) {
        if (Object.hasOwn(next, key)) merged[key] = next[key]
      }
      merged.modularVersion = expected + 1
    }
    if (disk.profileMigration) merged.profileMigration = disk.profileMigration
    merged.watchers = { ...(disk.watchers || {}) }
    for (const [id, watcher] of Object.entries(state.watchers || {})) {
      const diskWatcher = merged.watchers[id]
      const mergedWatcher = mergeWatermark(diskWatcher, watcher)
      // Recontrôler le disque sous verrou, y compris si l'appelant travaille
      // sur un instantané antérieur à la migration ou ne fournit qu'un alias.
      if (isEnabled(mergedWatcher) && !isEnabled(diskWatcher)) {
        const reason = migrationConflict(disk, id, mergedWatcher)
        if (reason) return { ...disk, writeError: { code: 'migration_pending', message: reason } }
      }
      const reason = migrationPause(disk, diskWatcher)
      if (reason) mergedWatcher.migrationReason = reason
      if (options.pollEvents?.id === id) {
        // Le journal a pu changer après la lecture du sondage. Appliquer le
        // nouveau lot sous verrou, même en cas de sauvegardes intermédiaires.
        const events = options.pollEvents.rows.reduce((list, row) => pushEvent(list, row), diskWatcher?.events)
        if (events) mergedWatcher.events = events
        else delete mergedWatcher.events
      }
      if (options.quietResumeId === id) {
        const journal = diskWatcher?.repositoryJournal || {}
        if (!isRepository(diskWatcher) || isEnabled(diskWatcher) || journal.reservation) {
          return { ...disk, writeError: { code: 'watcher_changed',
            message: 'Cette reprise nécessite une veille suspendue sans envoi à vérifier.' } }
        }
        // Le choix couvre aussi les pages retardées. Les messages déjà en file
        // et les reçus restent inchangés. Un sondage plus ancien ne peut les écraser.
        mergedWatcher.repositoryJournal = { ...journal, revision: (journal.revision || 0) + 1,
          quietBefore: new Date().toISOString() }
      }
      if (diskWatcher && isRepository(diskWatcher) && options.expectedWatcher?.id === id && diskWatcher.repositoryJournal
        && !isDeepStrictEqual(diskWatcher.repositoryRule, mergedWatcher.repositoryRule)) {
        const journal = diskWatcher.repositoryJournal
        if (journal.reservation) return { ...disk, writeError: { code: 'watcher_changed',
          message: 'Une remise est en cours de vérification. Vérifiez le dernier message avant de modifier cette règle.' } }
        // Un ancien lot ne doit pas contourner les nouvelles exclusions. Une
        // modification de l’horaire seule conserve les événements en attente.
        const selection = ({ delivery, delaySec, digestAt, timeZone, ...filters }) => filters
        const changed = !isDeepStrictEqual(selection(diskWatcher.repositoryRule), selection(mergedWatcher.repositoryRule))
        // Une notification destinée au panneau ne peut jamais réveiller un
        // agent, même si sa livraison a été différée par les horaires.
        const panelChanged = (diskWatcher.repositoryRule.delivery === 'inbox') !== (mergedWatcher.repositoryRule.delivery === 'inbox')
        // Une sélection ou une destination abandonnée puis rétablie
        // avant le prochain relevé ne réactive pas les anciennes pages.
        const discard = journal.pipelineHold && (changed || panelChanged ||
          diskWatcher.repositoryRule.delivery !== mergedWatcher.repositoryRule.delivery)
        if (journal.pending?.length && (changed || panelChanged || mergedWatcher.repositoryRule.delivery === 'observe')) {
          const oldIds = new Set(journal.pending.map(row => row.id))
          const reason = 'Envoi annulé après modification de la règle.'
          const decisions = (journal.decisions || []).map(row => oldIds.has(row.id)
            ? { ...row, delivery: 'observe', reason } : row)
          mergedWatcher.repositoryJournal = { ...journal, revision: (journal.revision || 0) + 1,
            pending: [], pendingSince: null, decisions,
            receipts: [...(journal.receipts || []), { at: new Date().toISOString(), cancelled: true,
              reason, ids: [...oldIds] }].slice(-100) }
          noteEvent(mergedWatcher, 'observe', reason + ' ' + oldIds.size + ' changement(s) conservé(s) au journal.')
        }
        if (discard) {
          const current = mergedWatcher.repositoryJournal || journal
          mergedWatcher.repositoryJournal = { ...current, pipelineHold: undefined, revision: (current.revision || 0) + 1 }
        }
        if (changed) {
          // L’ancienne couverture décrit une autre sélection. Conserver les
          // refus dans le journal jusqu’au prochain sondage de chaque liste.
          const current = mergedWatcher.repositoryJournal || journal
          mergedWatcher.repositoryJournal = { ...current, revision: (journal.revision || 0) + 1,
            sources: undefined, selectionChanged: true, complete: false, lastCompleteAt: null, requests: 0 }
        }
      }
      // #100 : l'union des curseurs ressuscite une ligne supprimée. Après une liste
      // complète, purger sous le verrou uniquement les lignes inchangées depuis le sondage.
      if (options.gitlabMrPrune?.id === id) {
        for (const [key, row] of options.gitlabMrPrune.rows) {
          const currentRow = diskWatcher?.obs?.[key]
          if (!currentRow || isDeepStrictEqual(currentRow, row)) delete mergedWatcher.obs[key]
        }
        syncPrCommentsProjection(mergedWatcher)
      }
      merged.watchers[id] = mergedWatcher
    }
    const now = Date.now()
    for (const [id, at] of Object.entries(tombstones)) {
      const removed = disk.watchers?.[id]
      if (migrationPause(disk, removed)) {
        const marker = merged.profileMigration
        merged.profileMigration = { ...marker,
          reserved: [...new Set([...(marker.reserved || []), ...migrationKeys(removed)])].sort() }
      }
      delete merged.watchers[id]
      // Une suppression concurrente doit prévaloir sur le résultat de la lecture en cours.
      if (now - Date.parse(at) > 7 * 24 * 3600 * 1000) delete tombstones[id]
    }
    if (Object.keys(tombstones).length > 0) merged.deleted = tombstones
    else delete merged.deleted

    if (options.ackWatcher) {
      const { id, settle } = options.ackWatcher
      // Appliquer le reçu à la veille relue sous verrou après l’appel à la forge.
      const watcher = settle(merged.watchers[id], merged.watchers)
      if (!watcher) return disk
      merged.watchers[id] = watcher
    }

    merged.schemaVersion = CURRENT_STATE_SCHEMA
    delete merged.writeError
    const text = JSON.stringify(merged, null, 1)
    //
    tmpPath = stateFile() + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 10) + '.tmp'
    writeFileSync(tmpPath, text)
    try {
      const current = readFileSync(stateFile(), 'utf8')
      // #109 : valider la STRUCTURE, pas seulement le JSON — `null`/`[]` est du JSON valide
      // mais un état invalide ; le copier en .bak écraserait la bonne sauvegarde. On lève →
      // le catch saute la copie (la bonne sauvegarde est préservée).
      const parsedCurrent = JSON.parse(current)
      if (parsedCurrent === null || typeof parsedCurrent !== 'object' || Array.isArray(parsedCurrent)) {
        throw new Error('Structure de l’état invalide.')
      }
      writeFileSync(stateFile() + '.bak', current)
    } catch {}
    try {
      renameSync(tmpPath, stateFile())
      tmpPath = ''
    } catch {
      writeFileSync(stateFile(), text)
      try { unlinkSync(tmpPath) } catch {   }
      tmpPath = ''
    }
    if (!existsSync(stateFile() + '.bak')) {
      try { writeFileSync(stateFile() + '.bak', text) } catch {}
    }
    // Sous le verrou de l’état, après son remplacement sur disque. Un échec
    // de la projection ne peut invalider la transaction du propriétaire.
    refreshSharedWatches(sharingProfile(), merged)
    lastWriteError = null
    return merged
  } catch (error) {
    if (tmpPath) { try { unlinkSync(tmpPath) } catch {   } tmpPath = '' }
    lastWriteError = {
      at: new Date().toISOString(),
      message: watchDiagnostic(error, 'storage').slice(0, 200),
    }
    try {
      const live = state && state.watchers ? state : { watchers: {} }
      // Le reçu interne pilote les reprises par code, indépendamment du texte affiché.
      live.writeError = error?.code === 'MODULAR_CAS_CONFLICT'
        ? { ...lastWriteError, code: error.code } : lastWriteError
      return live
    } catch { return state   }
  } finally {
    releaseStateWriteLock(lock)
  }
}

/** Ne jamais renvoyer en clair les identifiants saisis dans le panneau. */
function readSecrets() {
  try {
    const raw = JSON.parse(readFileSync(secretsFile(), 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch { return {} }
}

/**
 * #30 : jeton GitLab d'une instance. gitlab.com (ou hôte vide) garde le jeton
 * historique `gitlabToken` ; une instance déclarée lit `gitlabHostTokens[hôte]`.
 * PAS de repli croisé : un hôte sans jeton déclaré n'hérite pas de celui de
 * gitlab.com (isolation vérifiée par les tests — deux instances, deux jetons).
 */
function gitlabTokenFor(host, secrets = readSecrets()) {
  const h = normalizeGitlabHost(host)
  if (!h || h === DEFAULT_GITLAB_HOST) return String(secrets.gitlabToken || '')
  const map = secrets.gitlabHostTokens
  if (!map || typeof map !== 'object' || Array.isArray(map)) return ''
  return String(map[h] || '')
}

function prApiToken(provider, host = '') {
  if (provider === 'gitlab') return gitlabTokenFor(host)
  if (provider === 'gitee') return String(readSecrets().giteeToken || '')
  return ''
}

function writeSecrets(next) {
  // #45 : écriture atomique (tmp + rename) — une panne en cours de route ne détruit
  // plus l'ancienne valeur, et l'erreur n'est plus avalée : le handler /credentials
  // la propage à l'interface au lieu de répondre 200 sur une sauvegarde perdue.
  mkdirSync(stateDir(), { recursive: true })
  const tmp = secretsFile() + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 10) + '.tmp'
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 1), { mode: 0o600 })
    renameSync(tmp, secretsFile())
  } finally {
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* déjà renommé */ }
  }
  // L'ACL est un renfort best-effort : seule une erreur d'écriture est propagée (#45).
  try { hardenSecretsFile(secretsFile()) } catch { /* renfort ACL indisponible */ }
}

/** #30 : vue masquée des jetons par instance GitLab (hôte → « configured »). */
function gitlabHostTokensSummary() {
  const map = readSecrets().gitlabHostTokens
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {}
  const out = {}
  for (const host of Object.keys(map)) out[host] = map[host] ? 'configured' : 'none'
  return out
}

/** Montrer la structure de la configuration en masquant les valeurs. */
function secretsSummary() {
  const s = readSecrets()
  return {
    token: s.token ? 'configured' : 'none',
    tokenHint: s.token ? 'configured' : null,
    sshKeyPath: s.sshKeyPath ? 'configured' : 'none',
    sshKeyHint: null,
    // Référence PR #7.
    ghConfigDir: s.ghConfigDir ? 'configured' : 'none',
    giteeToken: s.giteeToken ? 'configured' : 'none',
    gitlabToken: s.gitlabToken ? 'configured' : 'none',
    // #30 : les hôtes ne sont pas secrets (ils sont dans la config), les jetons non plus.
    gitlabHostTokens: gitlabHostTokensSummary(),
    ghConfigDirHint: null,
    updatedAt: s.updatedAt ?? null,
  }
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const titleCache = new Map()
const TITLE_CACHE_MAX = 32
function putTitleCache(sessionId, value) {
  titleCache.set(sessionId, value)
  while (titleCache.size > TITLE_CACHE_MAX) {
    const oldest = titleCache.keys().next().value
    titleCache.delete(oldest)
  }
}

/** Décompresser en texte un journal de session composé de plusieurs trames zstd. */
function readFrames(buffer) {
  const starts = []
  let index = 0
  while ((index = buffer.indexOf(ZSTD_MAGIC, index)) !== -1) { starts.push(index); index += 4 }
  if (starts.length === 0 || starts[0] !== 0) starts.unshift(0)
  const parts = []
  for (let k = 0; k < starts.length; k += 1) {
    const end = k + 1 < starts.length ? starts[k + 1] : buffer.length
    try { parts.push(zstdDecompressSync(buffer.subarray(starts[k], end)).toString('utf8')) } catch {}
  }
  return parts.join('')
}

// Une même racine regroupe les journaux de plusieurs espaces de travail.
// L’index évite un parcours complet pour chaque veille et pour chaque titre.
const sessionFileCache = { root: '', at: 0, byId: new Map(), builds: 0 }

function sessionDirectory(sessionId) {
  if (!sessionId || !/^[^/\\\0]+$/.test(sessionId) || ['.', '..'].includes(sessionId)) return null
  const home = profileContext?.home || process.env.DSH_HOME || (!process.env.DSH_SUPERAGENT_STATE && join(homedir(), '.dsh'))
  if (!home) return null
  const root = join(home, 'sessions')
  const cache = sessionFileCache
  if (root !== cache.root || Date.now() - cache.at >= 60_000) {
    const byId = new Map()
    let groups
    try { groups = readdirSync(root, { withFileTypes: true }) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      groups = []
    }
    for (const group of groups) {
      if (!group.isDirectory() || group.name.startsWith('.')) continue
      const dir = join(root, group.name)
      for (const child of readdirSync(dir, { withFileTypes: true })) {
        if (child.isDirectory()) byId.set(child.name, join(dir, child.name))
      }
    }
    Object.assign(cache, { root, at: Date.now(), byId, builds: cache.builds + 1 })
  }
  return cache.byId.get(sessionId) || null
}

// Repli pour les anciennes versions sans sessionPersistence.stat. Un répertoire vide,
// une base SQLite commune ou un fichier quelconque ne prouvent pas la présence d’une session.
// Un bail isolé incite à attendre, sans donner le droit de réactiver une session.
function localSessionEvidence(sessionId) {
  const dir = sessionDirectory(sessionId)
  if (!dir) return 'absent'
  try {
    if (!lstatSync(dir).isDirectory()) return 'absent'
    let lease = false
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (!file.isFile()) continue
      if (file.name === 'lease.json') lease = true
      if (/^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(file.name) && lstatSync(join(dir, file.name)).size > 0) return 'stored'
    }
    return lease ? 'uncertain' : 'absent'
  } catch (error) {
    if (error.code === 'ENOENT') return 'absent'
    throw error
  }
}

function sessionTitle(sessionId) {
  try {
    const dir = sessionDirectory(sessionId)
    if (!dir) return null
    const file = join(dir, 'session.v4.jsonl.zstd')
    const stat = lstatSync(file)
    if (!stat.isFile()) return null
    const cached = titleCache.get(file)
    if (cached && cached.mtime === stat.mtimeMs && cached.size === stat.size) return cached.title
    let title = null
    const lines = readFrames(readFileSync(file)).split(String.fromCharCode(10))
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i]
      if (!line || line.indexOf('"session/title"') === -1) continue
      try {
        const parsed = JSON.parse(line)
        if (parsed && parsed.type === 'session/title' && parsed.data && typeof parsed.data.title === 'string') {
          title = parsed.data.title
          break
        }
      } catch {}
    }
    putTitleCache(file, { mtime: stat.mtimeMs, size: stat.size, title })
    return title
  } catch { return null }
}

/**
 * Lire l’objectif courant de la session auprès du service de l’hôte utilisé
 * par `/goal` et l’outil create_goal. Renvoyer null si l’hôte ne fournit pas
 * ce service ou si la session n’a pas d’objectif en cours.
 */
function goalView(ctx, sessionId) {
  try {
    if (!sessionId || typeof ctx.get !== 'function') return null
    const goals = ctx.get('goals')
    const agents = ctx.get('agents')
    if (!goals || !agents || typeof goals.get !== 'function') return null
    const agent = agents.get(sessionId)
    if (!agent) return null
    const view = goals.get(agent)
    if (!view) return null
    return {
      objective: view.objective ?? null,
      phase: view.phase ?? null,
      revision: view.ref ? view.ref.revision : (view.revision ?? null),
    }
  } catch { return null }
}

const GH_TIMEOUT_MS = 45000
const GH_TIMEOUT_RETRY_MS = 30000

/** Distinguer une expiration locale de gh d’une erreur de la forge. */
function isGhTimeout(res) {
  if (!res) return false
  if (res.code === 'timeout') return true
  const text = String(res.stderr || '') + String(res.stdout || '')
  return /timeout executing|context deadline exceeded|i\/o timeout/i.test(text)
}

/** Une commande gh interrompue par le délai local appelle une reprise courte, sans augmenter le délai de panne réseau.
 * Référence PR #65. */
function absorbGhTimeout(entry, res, say = serverCopy()) {
  if (!isGhTimeout(res)) return false
  entry.lastError = say('fr.commande_depasse_delai_verifiez_reseau_proxy', Math.round(GH_TIMEOUT_MS / 1000), Math.round(GH_TIMEOUT_RETRY_MS / 1000))
  entry.nextAt = new Date(Date.now() + GH_TIMEOUT_RETRY_MS).toISOString()
  entry.deferReason = 'timeout'
  entry.needsReauth = false
  noteEvent(entry, 'timeout', entry.lastError)
  return true
}

/** Pour chaque appel à gh, le jeton du panneau prime sur la connexion en ligne de commande. */
function ghEnv(s = readSecrets()) {
  // Les lectures de contenu et la vérification de compte utilisent la même
  // instance même si le terminal a sélectionné une autre forge par défaut.
  const env = { ...process.env, GH_HOST: 'github.com' }
  // Tenir compte de la connexion explicitement sélectionnée pour cette instance.
  // Choix du profil gh proposé par @ysl289 dans la PR nº 7.
  if (s.ghConfigDir) env.GH_CONFIG_DIR = String(s.ghConfigDir)
  if (s.token) env.GH_TOKEN = String(s.token)
  return env
}

/** Un ancien contexte Cordis peut survivre jusqu’au déclenchement de sa minuterie. Consulter le service seulement s’il reste actif. */

function agentsService(ctx) {
  try {
    if (typeof ctx.get === 'function') {
      const viaGet = ctx.get('agents')
      if (viaGet) return viaGet
    }
  } catch {}
  try { return ctx.agents } catch { return undefined }
}

/** Une délégation explicite doit cibler une session existante. En son absence, utiliser la session initiatrice.
 * Référence #80. */
/** Vérifier la session propriétaire avant toute modification d’une surveillance. */
function findLiveAgent(agents, sessionId) {
  let available = false
  if (agents && sessionId) {
    try {
      if (typeof agents.get === 'function') {
        const agent = agents.get(sessionId)
        if (agent) {
          const id = agent.id || agent.session?.id
          if (!id || id === sessionId) return { agent, via: 'get' }
        } else available = true
      }
    } catch { /* La liste peut encore fournir la session. */ }
    try {
      const list = agents.list?.()
      if (Array.isArray(list)) {
        const agent = list.find(item => item?.id === sessionId)
          || list.find(item => !item?.id && item?.session?.id === sessionId)
        if (agent) return { agent, via: 'list' }
        available = true
      }
    } catch { /* Un service indisponible ne prouve aucune suppression. */ }
  }
  return { agent: undefined, via: null, unavailable: !available }
}

// DSH 0.3 fournit stat pour le stockage réellement monté, JSONL ou SQLite.
// Cette lecture d’en-tête ne charge ni l’historique ni l’agent. Un résultat absent
// de ce service prévaut sur tout ancien fichier resté dans le répertoire.
async function sessionPresence(ctx, sessionId) {
  const found = findLiveAgent(agentsService(ctx), sessionId)
  if (found.agent) return { state: 'live', agent: found.agent }
  if (found.unavailable) return { state: 'unavailable' }
  try {
    const persistence = optionalHostService(ctx, 'sessionPersistence')
    if (typeof persistence?.stat !== 'function') return { state: localSessionEvidence(sessionId) }
    const result = await withTimeout(
      Promise.resolve().then(() => persistence.stat(sessionId, { signal: AbortSignal.timeout(OBSERVE_BUDGET_MS) })),
      OBSERVE_BUDGET_MS, 'sessionPersistence.stat')
    if (result.__timedOut || result.error) return { state: 'unknown' }
    if (result.value === undefined) return { state: 'absent' }
    if (result.value?.header?.id !== sessionId) return { state: 'unknown' }
    return { state: result.value.formatStatus === 'migration-required' ? 'migration' : 'stored' }
  } catch { return { state: 'unknown' } }
}

const coldTargetNote = 'Session enregistrée dans DSH. La première notification tentera de la reprendre.'

function canManageWatcher(watcher, sessionId) {
  if (!watcher || !sessionId) return false
  if (watcher.sessionId === sessionId) return true
  return watcher.ownerSessionId === sessionId
}

function watchersForScope(state, sessionId) {
  const all = Object.values(state.watchers || {}).filter(Boolean)
  return sessionId ? all.filter(w => canManageWatcher(w, sessionId)) : all
}

function otherProjectSessions(watcher, visibleWatchers) {
  const sessions = new Set()
  const projectId = watchProjectId(watcher)
  for (const peer of visibleWatchers) {
    const { sessionId } = peer
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId === watcher.sessionId) continue
    if (!sameProject(watcher, peer)) continue
    // Les anciennes veilles n’ont pas toujours de numéro de projet.
    const peerProjectId = watchProjectId(peer)
    if (projectId != null && peerProjectId != null && String(projectId) !== String(peerProjectId)) continue
    sessions.add(sessionId)
  }
  return [...sessions]
}

// Les outils reçoivent leur identité de DSH, jamais des arguments du modèle.
function diagnosticSession(ctx) {
  const id = agentsService(ctx)?.currentInitiator?.()?.id
  return typeof id === 'string' && id.trim() ? id : null
}

// Par la route du panneau, DSH authentifie l’opérateur. Si l’hôte
// désigne un initiateur, il prime sur toute sélection fournie par la vue.
async function canShareInPanel(ctx, sessionId) {
  if (!validShareSession(sessionId)) return false
  try {
    const caller = agentsService(ctx)?.currentInitiator?.()
    if (caller != null) return caller.id === sessionId
    return ['live', 'stored'].includes((await sessionPresence(ctx, sessionId)).state)
  } catch { return false }
}

async function shareFromPanel(ctx, req, body) {
  const fail = (status, code, error) => ({ status, body: { ok: false, code, error } })
  const apply = body.action === 'share-apply'
  const fields = ['action', 'id', 'createdAt', 'sessionId', 'viewer']
  if (apply) fields.push('operation', 'confirmation', 'confirm')
  if (new URL(req.url || '/', 'http://127.0.0.1').search || Object.keys(body).some(k => !fields.includes(k)) ||
      !validShareSession(body.sessionId) || !validShareSession(body.viewer) ||
      typeof body.id !== 'string' || !body.id || body.id.length > 1024 ||
      typeof body.createdAt !== 'string' || !Number.isFinite(Date.parse(body.createdAt)) ||
      (apply && (body.confirm !== true || !['grant', 'revoke'].includes(body.operation) ||
        typeof body.confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(body.confirmation)))) {
    return fail(400, 'invalid_share', 'Vérifiez les identifiants de session et de suivi, puis reprenez l’aperçu du partage.')
  }
  const profile = sharingProfile()
  if (!shareProfiles(profile)) {
    return fail(403, 'sharing_unavailable', 'Le partage nécessite les profils Desktop et Web du même hôte DSH.')
  }
  if (!body.id.endsWith('#' + body.sessionId) || !await canShareInPanel(ctx, body.sessionId)) {
    return fail(403, 'cross_session_write', 'Gérez ce partage depuis la session du suivi.')
  }
  try {
    return { status: 200, body: panelShare(profile, body) }
  } catch {
    return fail(409, 'share_changed', 'Partage indisponible ou modifié. Vérifiez le compte et le dépôt, puis actualisez le suivi.')
  }
}

async function resolveSessionTarget(ctx, args = {}, say = serverCopy()) {
  const agents = agentsService(ctx)
  const caller = agents && typeof agents.currentInitiator === 'function' ? agents.currentInitiator() : undefined
  const self = (caller && caller.id) || undefined
  if (!self) return { error: say('fr.appelez_cet_outil_depuis_une_session') }
  const wanted = String((args && args.targetSessionId) || '').trim()
  if (!wanted) return { target: self, owner: self, routed: false }
  if (wanted.length > 200) return { error: say('fr.targetsessionid_est_limite_200_caracteres') }
  if (wanted === self) return { target: self, owner: self, routed: false }
  if (/^worker-/i.test(wanted)) {
    return { error: say('fr.choisissez_une_session_active_autre_une') }
  }
  const presence = await sessionPresence(ctx, wanted)
  if (presence.state === 'absent') {
    return { error: say('fr.session_est_absente_hote_ouvrez_puis', wanted) + ' Aucune session enregistrée ne correspond.' }
  }
  if (!['live', 'stored'].includes(presence.state)) return { error: 'Impossible de confirmer la session cible dans DSH.' }
  return { target: wanted, owner: self, routed: true, revived: presence.state === 'stored' }
}

/** Une session introuvable ou une session d’exécution interne ne peut pas recevoir une délégation directe. */
async function unwakeableTargetReason(ctx, sessionId) {
  const wanted = String(sessionId || '').trim()
  if (!wanted) return 'Indiquez la session cible.'
  if (wanted.length > 200) return 'L’identifiant de la session cible dépasse 200 caractères.'
  if (/^worker-/i.test(wanted)) return 'La session cible ne peut pas être une sous-session worker-.'
  const presence = await sessionPresence(ctx, wanted)
  if (presence.state === 'absent') return 'Session cible introuvable dans DSH (' + wanted + ')'
  if (!['live', 'stored'].includes(presence.state)) return 'DSH ne permet pas de vérifier la session cible.'
  return null
}

/** Une session peut paraître libre pendant que ses agents secondaires travaillent. Attendre la fin de leurs tâches. */
/** Borner l’attente de l’hôte et différer la décision si le résultat reste inconnu.
 * Voir docs/kb/orca-waiting-on-you.md. */
const OBSERVE_BUDGET_MS = 5000
function withTimeout(promise, ms, tag) {
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      resolve({ __timedOut: true, tag })
    }, ms)
    //
    Promise.resolve(promise).then(
      (value) => { if (!done) { done = true; clearTimeout(timer); resolve({ value }) } },
      (error) => { if (!done) { done = true; clearTimeout(timer); resolve({ error }) } },
    )
  })
}

export async function runningSubagents(ctx, sessionId) {
  const query = ctx && typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
  const sessions = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
  if (!query || typeof query.observeSession !== 'function') return { known: false, running: 0 }
  if (!sessions || typeof sessions.get !== 'function') return { known: false, running: 0 }

  let timedOut = false
  const visited = new Set([String(sessionId)])
  let frontier = [String(sessionId)]
  const running = []
  let depth = 0
  const MAX_DEPTH = 16
  while (frontier.length > 0 && depth < MAX_DEPTH) {
    const next = []
    for (const parentId of frontier) {
      let handle
      try {
        const probed = await withTimeout(query.observeSession(parentId), OBSERVE_BUDGET_MS, 'observeSession')
        if (probed && probed.__timedOut) { timedOut = true; break }
        if (probed && probed.error) throw probed.error
        handle = probed.value
        const catalog = handle && handle.projections && handle.projections.values
          ? handle.projections.values.subagentCatalog
          : undefined
        if (!Array.isArray(catalog)) continue
        for (const entry of catalog) {
          if (!entry || !entry.id) continue
          const id = String(entry.id)
          if (visited.has(id)) continue
          visited.add(id)
          if (entry.mode !== 'unknown') {
            let live = false
            try { live = sessions.get(id) !== undefined } catch { live = false }
            if (live) running.push(id)
          }
          if (entry.mode === 'external') continue
          next.push(id)
        }
      } catch {
      } finally {
        try {
          if (handle && typeof handle[Symbol.dispose] === 'function') handle[Symbol.dispose]()
        } catch {   }
      }
    }
    frontier = next
    depth += 1
  }
  if (timedOut) return { known: false, running: 0, timedOut: true }
  return { known: true, running: running.length, ids: running }
}

/** Conserver brièvement le diagnostic de connexion de gh pour éviter une requête à chaque affichage. */
const ghHealthCache = { at: 0, value: null }
let authStatusCache = { at: 0, text: '' }
const EXPIRED_GITHUB = 'Identifiants expirés. Aucune requête envoyée. Reconnectez-vous avec gh auth login.'
const githubAuthExpired = () => isAuthBroken(authStatusCache.text) && Date.now() - authStatusCache.at < 10 * 60 * 1000
async function ghAuthStatusText() {
  if (Date.now() - authStatusCache.at < 60000 && authStatusCache.text) return authStatusCache.text
  const probe = authStatusCache
  const res = await run('gh', ['auth', 'status'], { timeoutMs: 8000, env: ghEnv() })
  const text = [res.stdout, res.stderr].filter(Boolean).join(String.fromCharCode(10))
  if (authStatusCache !== probe) return authStatusCache.text
  authStatusCache = { at: Date.now(), text }
  return text
}

async function ghHealth() {
  if (Date.now() - ghHealthCache.at < 5 * 60 * 1000 && ghHealthCache.value) return ghHealthCache.value
  let value
  try {
    const res = await run('gh', ['--version'], { timeoutMs: 10000 })
    const version = res.code === 0 && githubVersionText(res.stdout)
    value = version
      ? { ok: true, version }
      : { ok: false, error: githubFailureText(res.stderr) }
  } catch {
    value = { ok: false, error: 'Impossible de vérifier la version de la commande gh.' }
  }
  ghHealthCache.at = Date.now()
  ghHealthCache.value = value
  return value
}

/**
 * #36 : sonde GitLab — même motif que ghHealth (cache 5 min, panel qui rafraîchit
 * toutes les 5 s). Valide le jeton stocké via `GET /api/v4/user` (connectivité +
 * token). Sans jeton : `{ ok: null, skipped }` — le tri-état de gh.ok, pas un échec.
 * Le cache est invalidé par /credentials quand le jeton change (sinon un jeton
 * supprimé resterait « valide » jusqu'à 5 minutes).
 */
// #30 : cache de sonde PAR instance (clé = hôte normalisé, '' = gitlab.com).
const gitlabHealthCache = new Map()
async function gitlabHealthOne(say, host = '') {
  const key = normalizeGitlabHost(host) || ''
  const token = gitlabTokenFor(key)
  const fingerprint = createHash('sha256').update(token).digest('hex')
  const cached = gitlabHealthCache.get(key)
  if (cached?.fingerprint === fingerprint && Date.now() - cached.at < 5 * 60 * 1000) return cached.value
  let value
  if (!token) {
    value = { ok: null, skipped: say('fr.aucun_jeton_gitlab_configure') }
  } else {
    try {
      const res = await gitlabWhoami({ token, host: key })
      const login = res.data?.username
      if (!res.ok) {
        value = { ok: false, status: res.status, code: res.code || null, error: res.error }
      } else if (typeof login === 'string' && /^[A-Za-z0-9_.-]{1,255}$/.test(login)
        && !login.includes(token) && !/^glpat-/i.test(login)) {
        value = { ok: true, login }
      } else {
        value = { ok: false, status: 200, code: 'invalid-account', error: 'GitLab n’a pas fourni de nom de compte valide.' }
      }
    } catch {
      value = { ok: false, status: 0, code: 'unreachable', error: 'Impossible de joindre GitLab. Vérifiez la connexion.' }
    }
    // Une réponse tardive ne doit pas réactiver le compte précédent.
    if (gitlabTokenFor(key) !== token) return { ok: null, skipped: 'Identifiants modifiés. Nouvelle vérification au prochain affichage.' }
  }
  gitlabHealthCache.set(key, { at: Date.now(), fingerprint, value })
  return value
}

// La session peut avoir changé de projet depuis sa création. Consulter les
// services de l’agent sans créer de dossier ni modifier son espace de travail.
function discoveryDirectory(ctx, agent) {
  try {
    const session = agent?.session
    const service = name => agent?.ctx?.get?.(name) ?? ctx.get?.(name)
    const directory = service('workingDirectory')
    // Les anciens hôtes sans session associée ne fournissent que le processus.
    if (!session) return directory ? null : process.cwd()
    if (directory?.host?.(session)) return null
    const snapshot = service('sessionProjections')?.getProjections?.(session, ['workingDirectory', 'workingDirectoryHost'])
    if (snapshot?.error || snapshot?.meta?.workingDirectory?.error ||
        snapshot?.meta?.workingDirectoryHost?.error || snapshot?.values?.workingDirectoryHost) return null
    const recorded = snapshot?.values?.workingDirectory
    // Lorsque la projection vaut null, get() renvoie le dossier par défaut du
    // serveur. Ne pas prendre ce dossier pour celui de la session.
    if (recorded === null) return null
    const cwd = directory ? directory.get(session) : recorded ?? session.header?.cwd
    if (recorded !== undefined && recorded !== cwd) return null
    if (!isAbsolute(cwd) || !statSync(cwd).isDirectory()) return null
    return cwd
  } catch {
    return null
  }
}

const unavailableWorkdir = 'Précisez le dossier local du projet avec workdir avant de demander une copie isolée ou une session dédiée.'

const unavailableDirectory = 'Dossier local de la session indisponible. Ouvrez le projet dans DSH ou indiquez le dépôt dans watch_start.'

function discoveryEnv(env) {
  const clean = { ...env }
  for (const key of ['GH_REPO', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete clean[key]
  return clean
}

/**
 * #39 : inférer le repo depuis les remotes git du répertoire de travail.
 * Rend :
 *   - `{ spec }` quand tous les remotes lisibles s'accordent sur une forge connue
 *     (spec au format parseRepoSpec : `o/r`, `gitee:o/r`, `gitlab:groupe/projet`) ;
 *   - `{ error }` quand les remotes s'accordent mal (homonymes sur deux forges —
 *     on ne devine pas, on liste).
 *   - `null` quand aucun remote n'est exploitable (pas de dépôt git, aucun remote,
 *     hôtes inconnus) — l'appelant garde alors son repli `gh repo view`.
 */
/** #30 : `gitlabHosts` — hôtes déclarés ; un remote vers une instance déclarée
 *  infère une veille GitLab sur cette instance (spec `gitlab:<hôte>/<chemin>`). */
async function inferRepoFromGitRemote(say, gitlabHosts, cwd) {
  let res
  try {
    res = await run('git', ['remote', '-v'], { cwd, env: discoveryEnv(process.env), timeoutMs: 10000 })
  } catch {
    return null
  }
  if (!res || res.code !== 0) return null
  const urls = new Set()
  for (const line of String(res.stdout || '').split(String.fromCharCode(10))) {
    const fields = line.trim().split(/\s+/)
    if (fields.length >= 3 && (fields[2] === '(fetch)' || fields[2] === '(push)')) urls.add(fields[1])
  }
  const parsed = []
  for (const url of urls) {
    const info = parseGitRemoteUrl(url, { gitlabHosts })
    if (info?.error) return { error: info.error }
    if (info) parsed.push({ url, ...info })
  }
  if (parsed.length === 0) return null
  const first = parsed[0]
  // #30 : l'hôte fait partie de l'accord — gitlab.com/o/r et instance/o/r ne sont pas
  // « le même repo » pour l'inférence.
  const agrees = parsed.every((p) => p.provider === first.provider && p.repo === first.repo && (p.host || '') === (first.host || ''))
  if (!agrees) {
    const list = [...new Set(parsed.map(p => p.provider + ':' + (p.host ? p.host + '/' : '') + p.repo))].join(', ')
    return { error: say('fr.les_remotes_git_pointent_vers_plusieurs', list) }
  }
  return { spec: first.provider === 'github' ? first.repo : first.provider + ':' + gitlabWatcherLabel(first.repo, first.host, gitlabHosts) }
}

// Seuls les ajouts locaux du sondage sont à appliquer. Les décisions issues
// du disque ne doivent jamais être rejouées par une autre copie de la veille.
const pendingPollEvents = new WeakMap()

function persistEntry(entry, prunedMrRows = null) {
  try {
    const state = readState()
    state.watchers = state.watchers || {}
    const stored = state.watchers[entry.id]
    // Ne jamais rétablir une veille supprimée entre le début du cycle et l’écriture du résultat.
    if (!sameGeneration(stored, entry)) return
    const merged = mergePollResult(stored, entry)
    const gitlabMrPrune = prunedMrRows ? { id: entry.id, rows: prunedMrRows } : null
    const saved = writeState({ watchers: { [entry.id]: merged } }, {
      gitlabMrPrune, expectedWatcher: { id: entry.id, before: stored },
      pollEvents: { id: entry.id, rows: pendingPollEvents.get(entry) || [] },
    })
    if (!saved.writeError) pendingPollEvents.delete(entry)
  } catch {}
}

/** Espacer les nouvelles tentatives après plusieurs échecs successifs et réinitialiser ce délai après une réussite. */
/** Limiter la taille de l’historique conservé dans l’état. */
function noteEvent(entry, kind, text) {
  try {
    const row = { kind, text, at: new Date().toISOString() }
    entry.events = pushEvent(entry.events, row)
    pendingPollEvents.set(entry, pushEvent(pendingPollEvents.get(entry), row))
  } catch {   }
}


function bumpFailure(entry, baseMs) {
  entry.consecutiveFailures = (Number(entry.consecutiveFailures) || 0) + 1
  entry.nextAt = new Date(Date.now() + nextDelayMs(entry, effectiveIntervalMs(entry, baseMs || 60000))).toISOString()
}

/** Retirer les copies de travail expirées dans la limite de la politique de conservation. */
async function cleanupWorktrees(workdir, keepDays = 3, keepCount = 5, options = {}) {
  if (!workdir) return 0
  const BS = String.fromCharCode(92)
  const base = String(workdir).split(BS).join('/').replace(/\/+$/, '')
  const root = base + '/.dsh-zhuli'
  let names = []
  try { names = readdirSync(root) } catch { return 0 }

  const decision = shouldRunCleanup({
    count: names.length,
    keepCount,
    lastRunAt: Number(options.lastRunAt) || 0,
    intervalMs: CLEANUP_INTERVAL_MS,
  })
  if (!decision.run) return 0
  if (typeof options.onRun === 'function') options.onRun(decision.reason)
  const entries = []
  for (const name of names) {
    try { entries.push({ name, mtimeMs: statSync(root + '/' + name).mtimeMs }) } catch {}
  }
  const stale = staleWorktrees(entries, { keepMs: keepDays * 24 * 3600 * 1000, keepCount: Number(keepCount) || 5 })
  let removed = 0
  for (const item of stale) {
    const target = root + '/' + item.name
    const res = await run('git', ['-C', workdir, 'worktree', 'remove', '--force', target], { timeoutMs: 30000 })
    if (res.code !== 0) {
      try { rmSync(target, { recursive: true, force: true }) } catch {}
      // Vérifier l’état des copies de travail avant le nettoyage.
      await run('git', ['-C', workdir, 'worktree', 'prune'], { timeoutMs: 20000 })
    } else {
      removed += 1
    }
    await run('git', ['-C', workdir, 'branch', '-D', 'zhuli/' + item.name], { timeoutMs: 30000 })
  }
  return removed
}

/** Préparer une branche et un espace de travail propres à cette livraison dans le dépôt sélectionné. */
/** Exclure les copies du statut Git local sans modifier les règles partagées du dépôt. */
async function ensureIsolationExcluded(workdir) {
  try {
    const res = await run('git', ['-C', workdir, 'rev-parse', '--git-path', 'info/exclude'], { timeoutMs: 15000 })
    if (res.code !== 0) return false
    const file = String(res.stdout || '').trim()
    if (!file) return false
    let current = ''
    try { current = readFileSync(file, 'utf8') } catch { current = '' }
    if (current.split(/\r?\n/).includes('.dsh-zhuli/')) return true
    const next = current + (current.endsWith('\n') || current === '' ? '' : '\n') + '.dsh-zhuli/' + '\n'
    writeFileSync(file, next)
    return true
  } catch {
    return false
  }
}

async function prepareIsolation(entry) {
  if (!entry || !entry.isolated || !entry.workdir) return null
  const plan = worktreePlan({ workdir: entry.workdir, repo: entry.repo, sessionTag: entry.sessionId })
  try {
    await cleanupWorktrees(entry.workdir, Number(entry.isolateKeepDays) || 3, Number(entry.maxIsolated) || 5, {
      lastRunAt: Number(entry.lastCleanupAt) || 0,
      onRun: () => { entry.lastCleanupAt = Date.now() },
    })
    await ensureIsolationExcluded(entry.workdir)
    const res = await run('git', ['-C', entry.workdir, 'worktree', 'add', plan.dir, '-b', plan.branch], { timeoutMs: 45000 })
    if (res.code !== 0) {
      return { error: redact([res.stderr, res.stdout].filter(Boolean).join(' ')).slice(0, 200) }
    }
    return plan
  } catch (error) {
    return { error: String((error && error.message) || error).slice(0, 200) }
  }
}

/** Lancer une commande et recueillir ses deux flux de sortie sans divulguer les identifiants. */
/** Les tests hors ligne utilisent des réponses déterministes et n’exécutent aucune requête gh. */
function offlineGhReply(args) {
  const joined = (args || []).join(' ')
  if (joined.includes('--method GET user')) return 'HTTP/2 200 OK\r\n\r\n{"id":1,"login":"offline-user"}'
  if (joined.includes('--version')) return 'gh version 2.0.0 (offline)'
  if (joined.includes('api -i user')) return 'HTTP/2.0 200 OK' + String.fromCharCode(13, 10) + String.fromCharCode(13, 10)
  if (joined.includes('api user')) return 'offline-user'
  if (joined.includes('/comments') && joined.includes('per_page=100')) return '[]'
  const repoMatch = joined.match(new RegExp('repos/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)'))
  if (joined.includes('{id, full_name, archived, disabled}') && repoMatch) return JSON.stringify({ id: 1, full_name: repoMatch[1], archived: false, disabled: false })
  // La relecture d’un ticket doit confirmer la cible comme sur la forge.
  // Une liste, une écriture et une requête de diagnostic restent distinctes.
  const ticket = args.at(-1)?.match?.(/^repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/([1-9]\d*)$/)
  if (ticket && !args.includes('-X') && !args.includes('--method')) {
    return JSON.stringify({ number: Number(ticket[2]), repository_url: 'https://api.github.com/repos/' + ticket[1] })
  }
  if (joined.includes('labels')) return '{}'
  return JSON.stringify({ full_name: repoMatch ? repoMatch[1] : 'offline/repo', private: false, items: [], total_count: 0 })
}

function run(file, args, options = {}) {
  const { input, cwd, env, timeoutMs = 60000 } = options
  return new Promise((resolve) => {
    if (file === 'gh' && !(args || []).includes('--version') && !((args || [])[1] === 'auth')) {
      if (githubAuthExpired()) {
        resolve({ code: 1, refused: true, stdout: '', stderr: EXPIRED_GITHUB })
        return
      }
    }
    if (file === 'gh' && isOfflineMode()) {
      resolve({ code: 0, stdout: offlineGhReply(args), stderr: '' })
      return
    }
    const child = spawn(file, args, { cwd, env: env ?? process.env, windowsHide: true, shell: false })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGKILL') } catch {}
      resolve({ code: 'timeout', stdout, stderr })
    }, timeoutMs)
    child.stdout.on('data', (d) => { stdout += d.toString('utf8') })
    child.stderr.on('data', (d) => { stderr += d.toString('utf8') })
    child.on('error', (e) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: 'spawn-error', stdout, stderr: String((e && e.message) || e) })
    })
    child.on('close', (c) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: c === null ? 0 : c, stdout, stderr })
    })
    if (input !== undefined) child.stdin.write(input)
    child.stdin.end()
  })
}

/** Chaque forge impose sa syntaxe pour les étiquettes de traitement. */
function defaultAckLabel(provider, labels) {
  return defaultAckLabelFor(provider, labels)
}

function gateScopes(repo) {
  const scopes = {}
  for (const scope of ['default', 'user', 'project', 'local']) {
    const value = readGateScope(scope, { repo })
    scopes[scope] = { path: value.path, exists: Boolean(value.config), config: value.config }
  }
  return scopes
}

function defineLocalizedTool(options, brand) {
  const localized = describeToolFr(options.name, brand)
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(options.parameters)) {
    properties[key] = {}
    if (spec.type) properties[key].type = spec.type
    properties[key].description = localized.parameters[key] ?? spec.description
    if (spec.required) required.push(key)
  }
  return {
    name: options.name,
    description: localized.description,
    parameters: { type: 'object', properties, ...(required.length ? { required } : {}) },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: displayExternal(value) }] },
    async execute(args) {
      const record = args && typeof args === 'object' ? args : {}
      const say = serverCopy(brand.locale)
      for (const key of required) {
        if (record[key] === undefined || record[key] === null || record[key] === '') {
          const error = say`[error: missing required parameter "${key}"]`
          return record.format === 'json' ? JSON.stringify({ schemaVersion: 1, ok: false, error }) : error
        }
      }
      return options.execute(record, say)
    },
  }
}

/**
 * Réveiller une session active avec un message utilisateur.
 *
 * `Agent.followup()` met un tour ordinaire en file et réveille le pilote. La boîte
 * de réception persistante seule conserve le message comme brouillon en attente dans le client.
 */

/** Regrouper pendant une courte période les événements à destination de la même session en conservant leur identité de livraison. */
const WAKE_WINDOW_MS = Number(process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS) || 3000
const wakeBuffers = new Map()

const WAKE_QUEUE_RETRY_MS = Number(process.env.DSH_SUPERAGENT_WAKE_QUEUE_RETRY_MS) || 5000
const wakeQueues = new Map()
const isBusyWakeResult = (result) => Boolean(result && result.busy === true) || /session occupée|agent busy|session busy/i.test(String(result && result.reason || ''))

function wakeQueueCount(sessionId, ctx) {
  const queue = wakeQueues.get(sessionId)
  if (ctx && queue && queue.ctx !== ctx) return 0
  return queue ? queue.items.length : 0
}

function scheduleWakeFlush(ctx, sessionId, delay = WAKE_QUEUE_RETRY_MS) {
  const queue = wakeQueues.get(sessionId)
  if (!queue || queue.timer || queue.items.length === 0) return
  queue.timer = setTimeout(() => {
    queue.timer = null
    flushWakeQueue(ctx, sessionId)?.catch(() => {})
  }, delay)
  if (queue.timer && typeof queue.timer.unref === 'function') queue.timer.unref()
}

function guardedWake(check, deliver) {
  if (check && !check()) return { ok: false, reason: 'Surveillance modifiée pendant la préparation de la notification.' }
  return deliver()
}

function flushWakeQueue(ctx, sessionId) {
  const queue = wakeQueues.get(sessionId)
  if (!queue || queue.items.length === 0 || (queue.ctx && queue.ctx !== ctx)) return
  if (queue.flushing) return queue.flushing
  queue.flushing = (async () => {
    try {
      const item = queue.items[0]
      if (!item) return
      const subagents = await runningSubagents(ctx, sessionId)
      const result = guardedWake(item.current, () => wake(ctx, sessionId, item.text, subagents, item.channel, item.say, item.resolvedAgent))
      if (isBusyWakeResult(result)) {
        scheduleWakeFlush(ctx, sessionId)
        return
      }
      queue.items.shift()
      for (const cb of item.settled) {
        try { cb(result) } catch {   }
      }
      if (queue.items.length > 0) scheduleWakeFlush(ctx, sessionId, 0)
      else wakeQueues.delete(sessionId)
    } finally {
      queue.flushing = null
    }
  })()
  return queue.flushing
}

function enqueueWake(ctx, sessionId, text, settled, key, channel = null, say = serverCopy(), resolvedAgent = null, current = null) {
  let queue = wakeQueues.get(sessionId)
  if (queue && queue.ctx !== ctx) {
    if (queue.timer) clearTimeout(queue.timer)
    queue = null
  }
  queue = queue || { items: [], timer: null, ctx }
  queue.items.push({ text, settled, key, channel, say, resolvedAgent, current, queuedAt: new Date().toISOString() })
  wakeQueues.set(sessionId, queue)
  scheduleWakeFlush(ctx, sessionId)
  return { ok: false, busy: true, queued: true, reason: say('fr.session_occupee_position_dans_file_demande', queue.items.length) }
}

function hasQueuedWake(sessionId, key, ctx) {
  const queue = wakeQueues.get(sessionId)
  return Boolean(key && queue && (!ctx || queue.ctx === ctx) && queue.items.some((item) => item.key === key))
}

function clearWakeQueues(ctx) {
  for (const [sessionId, queue] of wakeQueues) {
    if (ctx && queue.ctx !== ctx) continue
    if (queue.timer) clearTimeout(queue.timer)
    wakeQueues.delete(sessionId)
  }
}

function wakeMerged(ctx, sessionId, text, onSettled, queueKey = '', brandName = DEFAULT_BRAND_NAME, channel = null, say = serverCopy(), resolvedAgent = null, check = null) {
  flushWakeQueue(ctx, sessionId)?.catch(() => {})
  if (hasQueuedWake(sessionId, queueKey, ctx)) {
    const result = { ok: false, busy: true, queued: true, reason: say('fr.session_occupee_cet_evenement_est_deja') }
    if (onSettled) onSettled(result)
    return { ok: true, merged: false, queued: true }
  }
  const now = Date.now()
  const buf = wakeBuffers.get(sessionId) || { parts: [], timer: null, openedAt: now, settled: [], channel: null, checks: [] }
  if (check) buf.checks.push(check)
  if (resolvedAgent) buf.resolvedAgent = resolvedAgent
  if (buf.channel == null && channel != null) buf.channel = channel
  buf.parts.push(text)
  if (onSettled) buf.settled.push(onSettled)
  if (buf.timer) return { ok: true, merged: true, pending: buf.parts.length }
  buf.timer = setTimeout(async () => {
    wakeBuffers.delete(sessionId)
    let result = { ok: false, reason: say('fr.tous_les_elements_regroupes_ont_deja') }
    try {
      const merged = mergeWakeTexts(buf.parts, { brandName })
      if (merged) {
        const running = await runningSubagents(ctx, sessionId)
        const current = () => buf.checks.every(fn => fn())
        result = guardedWake(current, () => wake(ctx, sessionId, merged, running, buf.channel, say, buf.resolvedAgent))
        if (isBusyWakeResult(result)) result = enqueueWake(ctx, sessionId, merged, buf.settled, queueKey, buf.channel, say, buf.resolvedAgent, current)
      }
    } catch (error) {
      result = { ok: false, reason: wakeDiagnostic('throw: ' + String(error?.message ?? error)) }
    }
    for (const cb of buf.settled) {
      try { cb(result) } catch {   }
    }
  }, WAKE_WINDOW_MS)
  if (buf.timer && typeof buf.timer.unref === 'function') buf.timer.unref()
  wakeBuffers.set(sessionId, buf)
  return { ok: true, merged: true, pending: buf.parts.length }
}

function outboxMarker(id) {
  const safe = String(id || '').replace(/[^A-Za-z0-9:_.-]/g, '')
  if (!safe) throw new TypeError('Identifiant du marqueur d’envoi requis.')
  return `<!-- dsh-outbox:${safe} -->`
}

function withOutboxMarker(body, id) {
  return String(body || '') + '\n\n' + outboxMarker(id)
}

function hasOutboxMarker(body, id) {
  return String(body || '').includes(outboxMarker(id))
}

function outboxCommentPosition(comments, ownMarker, dates) {
  const marker = comments.find(ownMarker)
  const result = { ok: true, found: Boolean(marker) }
  if (dates) {
    // Sans livraison préalable, la lecture avant publication fait référence.
    // À la reprise, ne compter que les réponses certainement antérieures au
    // marqueur. L’ordre de la page et les dates identiques ne le prouvent pas.
    for (const comment of comments) dates.push(Date.parse(comment.created_at))
    const at = Date.parse(marker?.created_at)
    result.limit = 1 + (marker ? dates.filter(date => date < at).length : dates.length)
  }
  return result
}

async function findOutboxComment(entry, number, kind, id, deps = {}) {
  const say = deps.say || serverCopy()
  const dates = deps.withLimit ? [] : null
  if (entry.provider === 'gitee') {
    const result = await fetchGiteeItemComments({
      repo: entry.repo, number, kind,
      token: String(readSecrets().giteeToken || ''), fetchImpl: deps.fetchImpl, say,
    })
    if (!result.ok) return { ok: false, error: String(result.error || result.status || say`comment readback failed`) }
    if (result.truncated) return { ok: false, error: say`comment readback truncated; refusing to risk a duplicate outbox comment` }
    return { ok: true, found: (result.comments || []).some((comment) => hasOutboxMarker(comment.body, id)) }
  }
  // Une citation peut précéder l’original, y compris sur une autre page.
  // Sans original attribuable au compte, ne confirmer ni réémettre.
  let ambiguous = false
  const ownMarker = comment => {
    if (!hasOutboxMarker(comment?.body, id)) return false
    if (isForgeAuthor(entry.forgeAccount, comment.user?.id)) return true
    ambiguous = true
    return false
  }
  const finish = position => !position.found && ambiguous
    ? { ok: false, error: 'Impossible de confirmer l’auteur du commentaire déjà marqué. Vérifiez le ticket avant de reprendre.' }
    : position
  if (entry.provider === 'gitlab') {
    // Référence issue #9.
    if (kind === 'pull') return { ok: false, error: say('fr.relecture_des_commentaires_merge_request_gitlab') }
    const result = await fetchGitlabItemComments({
      repo: entry.repo, number,
      // #30 : le jeton et l'instance suivent la veille.
      token: gitlabTokenFor(entry.host), host: entry.host, fetchImpl: deps.fetchImpl, say,
    })
    if (!result.ok) return { ok: false, error: String(result.error || result.status || say`comment readback failed`) }
    if (result.truncated) return { ok: false, error: say`comment readback truncated; refusing to risk a duplicate outbox comment` }
    return finish(outboxCommentPosition(result.comments || [], ownMarker, dates))
  }
  const runImpl = deps.run || run
  for (let page = 1; page <= 5; page += 1) {
    const result = await runImpl('gh', ['api', `repos/${entry.repo}/issues/${number}/comments?per_page=100&page=${page}&sort=created&direction=desc`, '--hostname', 'github.com'], { timeoutMs: 20000, env: ghEnv() })
    if (result.code !== 0) return { ok: false, error: githubFailureText(result.stderr || result.stdout, say) }
    let comments
    try { comments = JSON.parse(String(result.stdout || '[]')) } catch { return { ok: false, error: say`comment readback is not valid JSON` } }
    if (!Array.isArray(comments)) return { ok: false, error: say`comment readback is not an array` }
    const position = outboxCommentPosition(comments, ownMarker, dates)
    if (position.found || comments.length < 100) return finish(position)
  }
  return { ok: false, error: say`comment readback truncated; refusing to risk a duplicate outbox comment` }
}

/** Extraire la cible et les étiquettes depuis les en-têtes produits par le plugin. Le contenu cité provient de la forge. */
function wakeSourceFacts(text, channel) {
  const body = String(text || '')
  // Référence #88.
  const repo = (body.match(/^(?:\[[^\r\n]+?\]|\u3010[^\r\n]+?\u3011)[ \t]*([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)(?=[\s#]|$)/m) || [])[1]
  const cause = /^(?:\[Suivi (?:PR|MR)\]|\u3010Suivi (?:PR|MR)\u3011)/m.test(body)
    ? 'pr'
    : (/nouveau changement/.test(body) || /(?:nouvelle\(s\) activité|nouvelles? activités?)/.test(body)) ? 'issue' : 'repo'
  //
  const labelReFr = /Étiquettes\s*:\s*([^\n]+?)(?:\s+(?:Assignés|https?)\s*:|$)/
  const labelLine = (body.match(labelReFr) || [])[1]
  const labels = labelLine
    ? labelLine.split(',').map((x) => x.trim()).filter(Boolean)
    : []
  return {
    ...(channel ? { channel: String(channel) } : null),
    ...(repo ? { repo } : null),
    cause,
    ...(labels.length > 0 ? { labels: labels.join(",") } : null),
  }
}

function wake(ctx, sessionId, text, subagents = null, channel = null, say = serverCopy(), resolvedAgent = null) {
  const agent = resolvedAgent || findLiveAgent(agentsService(ctx), sessionId).agent
  if (!agent || (resolvedAgent && (agent.id || agent.session?.id) !== sessionId)) return { ok: false, reason: say('fr.session_introuvable_sur_hote_actualisez_panneau') }

  const allowed = decideWake(agent.status, subagents, say)
  if (!allowed.ok) return allowed

  const safeText = displayExternal(redact(text))
  const message = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: safeText }],
    source: { kind: 'superagent-wake', ...wakeSourceFacts(safeText, channel) },
  }
  try {
    if (typeof agent.followup === 'function') {
      agent.followup(message)
      return { ok: true, via: 'followup' }
    }
    if (typeof agent.steer === 'function') {
      agent.steer(message)
      return { ok: true, via: 'steer' }
    }
    const inbox = agent.inbox || (agent.session && agent.session.inbox)
    if (inbox && typeof inbox.append === 'function') {
      inbox.append('next-turn', message)
      return { ok: true, via: 'inbox.append' }
    }
    return { ok: false, reason: say('fr.hote_fournit_aucun_point_livraison_cette') }
  } catch (error) {
    return { ok: false, reason: wakeDiagnostic('throw: ' + String(error?.message ?? error)) }
  }
}



/** Appliquer les droits locaux au fichier d’identifiants. Sur Windows, contrôler aussi ses listes d’accès.
 * https://nodejs.org/api/fs.html */
let secretsHardened = 'unknown'
// KB: windows-secrets-perms.md — Les fichiers Windows nécessitent une liste de contrôle d’accès.
function hardenSecretsFile(file) {
  if (process.platform !== 'win32') {
    try {
      chmodSync(file, 0o600)
      secretsHardened = 'posix-0600'
    } catch { secretsHardened = 'failed' }
    return secretsHardened
  }
  try {
    const systemRoot = process.env.SystemRoot || process.env.windir
    if (!systemRoot) throw new Error('Variable SystemRoot absente')
    const whoami = join(systemRoot, 'System32', 'whoami.exe')
    const identity = execFileSync(whoami, ['/user', '/fo', 'csv', '/nh'], { encoding: 'buffer', timeout: 15000 }).toString('latin1')
    const userSid = identity.match(/\bS-\d+(?:-\d+)+\b/i)?.[0]
    if (!userSid) throw new Error('Lecture impossible du SID de l’utilisateur')
    const ordinaryGroups = ['*S-1-5-11', '*S-1-5-32-545', '*S-1-1-0']
    execFileSync('icacls', [
      file, '/inheritance:r', '/grant:r', `*${userSid}:F`,
      '/remove:g', ...ordinaryGroups, '/remove:d', ...ordinaryGroups,
    ], { stdio: 'ignore', timeout: 15000 })
    secretsHardened = 'win32-acl'
  } catch {
    secretsHardened = 'failed'
  }
  return secretsHardened
}


/** Présenter les autorisations du compte sans afficher ses identifiants.
 * https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens */
let scopesCache = { at: 0, value: null }
const BROAD_SCOPES = ['delete:packages', 'admin:repo_hook', 'admin:org', 'workflow', 'write:packages', 'admin:public_key']

// KB: token-scopes.md — Afficher les permissions et limiter leur portée.
async function tokenScopes() {
  if (scopesCache.value && Date.now() - scopesCache.at < 5 * 60 * 1000) return scopesCache.value
  const probe = scopesCache
  const res = await run('gh', ['api', '-i', 'user'], { timeoutMs: 20000, env: ghEnv() })
  let value = { ok: false, scopes: [], broad: [], error: null, checkedAt: new Date().toISOString() }
  if (res.code !== 0) {
    value.error = githubFailureText(res.stderr)
  } else {
    const scopes = githubScopeNames(res.stdout)
    value = {
      ok: true,
      scopes,
      broad: scopes.filter((scope) => BROAD_SCOPES.includes(scope)),
      error: null,
      checkedAt: new Date().toISOString(),
    }
  }
  if (probe === scopesCache) scopesCache = { at: Date.now(), value }
  return value
}


/** Vérifier l’accès et les capacités du dépôt avant la surveillance. Le banc hors ligne ignore cette consultation.
 * https://docs.github.com/en/rest/repos/repos#get-a-repository */
async function githubIdentity(transport, path = 'user') {
  const raw = await transport(['--include', '--method', 'GET', path])
  const { status, body } = parseGhInclude(raw.stdout)
  let data
  try { data = JSON.parse(body) } catch {}
  const headers = {}
  for (const [, name, value] of String(raw.stdout).matchAll(/^(retry-after|x-ratelimit-remaining|x-ratelimit-reset):[ \t]*([^\r\n]+)/gim)) {
    headers[name.toLowerCase()] = value.trim()
  }
  return { ok: !raw.code && status === 200, status, data, headers }
}

// readState peut réparer le fichier ou le renommer. Un simple diagnostic
// doit laisser un profil endommagé intact et ne jamais oublier ses ancrages.
function diagnosticState() {
  const path = stateFile()
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw) &&
        (raw.watchers === undefined || (raw.watchers && typeof raw.watchers === 'object' && !Array.isArray(raw.watchers)))) {
      return migrateState(raw).state
    }
  } catch (error) {
    if (error.code === 'ENOENT' && !existsSync(path + '.bak')) return { watchers: {} }
  }
  return null
}

// L’absence du fichier permet une connexion anonyme ou via gh. Un fichier
// présent mais illisible ne doit jamais provoquer ce repli silencieux.
function diagnosticConnection(provider, host) {
  const path = secretsFile()
  const record = value => value && typeof value === 'object' && !Array.isArray(value)
  const validToken = value => typeof value === 'string' && !/[\s\x00-\x1f\x7f]/.test(value)
  try {
    let secrets = {}
    if (lstatSync(path, { throwIfNoEntry: false })) {
      if (!statSync(path).isFile()) return null
      secrets = JSON.parse(readFileSync(path, 'utf8'))
      if (!record(secrets)) return null
      if (['token', 'gitlabToken'].some(k => k in secrets && !validToken(secrets[k]))) return null
      const map = secrets.gitlabHostTokens
      if (map !== undefined && (!record(map) || !Object.values(map).every(validToken))) return null
      const dir = secrets.ghConfigDir
      if (dir !== undefined && (typeof dir !== 'string' || !isAbsolute(dir) || dir.includes('\0'))) return null
    }
    if (provider === 'gitlab') return { token: gitlabTokenFor(host, secrets) }
    const env = ghEnv(secrets)
    return { token: env.GH_TOKEN || env.GITHUB_TOKEN, env }
  } catch { return null }
}

async function diagnosticForWatch(ctx, sessionId, body, gitlabHosts, say) {
  const refuse = (status, code, error) => ({ status, body: { ok: false, code, error } })
  const conflict = refuse(409, 'watcher_changed', 'La cible de la veille a changé. Actualisez la liste.')
  const invalid = refuse(400, 'invalid_target', 'Vérifiez la forge, le nom du dépôt et son instance.')
  const unknown = refuse(503, 'access_unknown', 'Diagnostic impossible. Vérifiez la connexion et l’état du profil.')
  const wrongSession = refuse(403, 'cross_session_write', 'Vérifiez ce dépôt depuis la session de la veille.')
  const allowed = async () => {
    const caller = agentsService(ctx)?.currentInitiator?.()?.id
    if (caller) return caller === sessionId
    return ['live', 'stored'].includes((await sessionPresence(ctx, sessionId)).state)
  }
  if (!sessionId || sessionId.length > 200 || /^worker-/i.test(sessionId) ||
      (body.sessionId !== undefined && typeof body.sessionId !== 'string')) {
    return refuse(400, 'invalid_session', 'Ouvrez le panneau dans la session à surveiller.')
  }
  if ((body.watchKind ?? body.kind ?? 'repository') !== 'repository' ||
      typeof body.repo !== 'string' || body.repo.length > 1024 || /[@?#%\\\s]/.test(body.repo.trim()) || hasSecret(body.repo)) return invalid
  try { repositoryRule(body.repositoryRule) }
  catch { return refuse(400, 'invalid_rule', 'Vérifiez les options de surveillance du dépôt.') }
  try {
    if (!await allowed()) return wrongSession
    const state = diagnosticState()
    if (!state) return unknown
    const opened = state.watchers?.[body.id]
    if (body.id && opened && opened.sessionId !== sessionId) return wrongSession
    const publicEdit = body.id && body.createdAt && opened?.provider === 'gitlab' && !instanceName(opened) &&
      opened.createdAt === body.createdAt && body.repo === 'gitlab:' + opened.repo
    const spec = parseRepoSpec(publicEdit ? 'gitlab://gitlab.com/' + opened.repo : body.repo, say, { gitlabHosts })
    if (!spec.ok || !['gitlab', 'github'].includes(spec.provider)) return invalid
    const { provider, repo, host } = spec
    const gitlab = provider === 'gitlab'
    const url = body.repo.trim().match(/^(?:https?|gitlab):\/\/([^/]+)\/(.+)$/i)
    if (url && url[1].toLowerCase() !== (host || (gitlab ? DEFAULT_GITLAB_HOST : 'github.com'))) return invalid
    // Le parseur historique accepte une URL de sous-page GitHub. Refuser
    // ces liens ambigus avant d’envoyer la moindre requête à la forge.
    const path = (url?.[2] || body.repo.trim().replace(/^(github|gitlab):/i, '')).replace(/\/$/, '')
    if (path.includes('//') || path.startsWith('/') || (!gitlab && path.split('/').length !== 2)) return invalid
    const id = watcherKeyFor(state, spec, 'repo:', sessionId, gitlabHosts)
    const existing = state.watchers?.[id]
    if (existing && existing.sessionId !== sessionId) return wrongSession
    if ((body.id && (body.id !== id || !existing)) || (body.createdAt && body.createdAt !== existing?.createdAt) ||
        (existing && (!sameProject(existing, spec) || !isRepository(existing)))) return conflict
    const expectedTarget = createHash('sha256').update(JSON.stringify([profileContext?.name || process.env.DSH_PROFILE || 'desktop',
      sessionId, provider, host || '', repo, existing?.createdAt || ''])).digest('hex')
    if (body.expectedTarget !== undefined && body.expectedTarget !== expectedTarget) return conflict
    const damaged = refuse(503, 'credentials_unavailable', 'Fichier de connexion illisible ou invalide. Vérifiez les identifiants du profil.')
    const connection = diagnosticConnection(provider, host)
    if (!connection) return damaged
    const { env, token } = connection
    if (!gitlab && githubAuthExpired()) return refuse(403, 'access_denied', 'Connexion GitHub expirée. Renouvelez-la avant de continuer.')
    const request = gitlab ? path => gitlabRequest('/' + path, { token, host, repo })
      : path => githubIdentity(args => run('gh', ['api', '--hostname', 'github.com', ...args], { timeoutMs: 20000, env }), path)
    const result = await previewRepositoryAccess({ provider, host, repo, existing, request, authenticated: !gitlab || Boolean(token),
      expectedProjectId: body.expectedProjectId, expectedAccountId: body.expectedAccountId })
    if (!result.body.ok) return result
    if (!await allowed()) return wrongSession
    const current = diagnosticState()
    if (!current) return unknown
    const latest = current.watchers?.[id]
    if (existing ? !sameGeneration(existing, latest) || !isDeepStrictEqual(existing.forgeAccount, latest.forgeAccount) ||
      existing.projectId !== latest.projectId || existing.repositoryJournal?.state?.projectId !== latest.repositoryJournal?.state?.projectId
      : latest) return conflict
    const next = diagnosticConnection(provider, host)
    if (!next) return damaged
    if (token !== next.token || env?.GH_CONFIG_DIR !== next.env?.GH_CONFIG_DIR) return conflict
    const account = result.body.forgeAccount
    if (token && account.login?.includes(token)) delete account.login
    result.body.expectedTarget = expectedTarget
    return result
  } catch { return unknown }
}

const CONNECTION_CHANGED = 'La connexion à la forge a changé pendant le sondage. Vérifiez le compte avant de reprendre.'

// Le compte et les lectures d'un sondage doivent utiliser la même connexion.
// Sans jeton explicite, gh sélectionne son compte via hosts.yml. Comparer les
// métadonnées du fichier sans lire ni recopier ses identifiants.
function repositoryConnection(entry) {
  const connection = diagnosticConnection(forgeName(entry), entry.host)
  if (connection?.env && !connection.token) {
    const env = connection.env
    const dir = env.GH_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'gh')
    try {
      const file = statSync(join(dir, 'hosts.yml'), { bigint: true, throwIfNoEntry: false })
      connection.config = [dir, file?.dev, file?.ino, file?.ctimeNs, file?.mtimeNs]
    } catch { return null }
  }
  return connection
}

function currentAccount(entry, request, connection, budget) {
  const provider = forgeName(entry)
  const host = entry.host
  let authenticated
  if (!request && provider === 'gitlab') {
    const token = connection ? connection.token : gitlabTokenFor(host)
    authenticated = Boolean(token)
    request = () => gitlabWhoami({ host, token })
  }
  const read = request || (() => githubIdentity(args =>
    run('gh', ['api', '--hostname', 'github.com', ...args], { timeoutMs: 20000, env: connection?.env || ghEnv() })))
  // La durée de report est propre à ce sondage. Ne jamais copier les
  // en-têtes ou le solde de requêtes dans l'identité persistante.
  return probeForgeAccount({ provider, host, authenticated, request: async path => {
    const reply = await read(path)
    if (budget && reply && [200, 403, 429, 503].includes(reply.status)) {
      budget.wait = retryDelay(reply, Date.now())
    }
    return reply
  } })
}

function deferForgePoll(entry, seconds, message) {
  entry.lastPoll = new Date().toISOString()
  entry.nextAt = new Date(Date.now() + seconds * 1000).toISOString()
  entry.deferReason = 'ratelimit'
  entry.lastDeferred = message
  noteEvent(entry, 'ratelimit', message)
}

const ACCOUNT_QUOTA = 'Quota temporairement épuisé. Vérification du compte reportée.'

// Lier la première identité prouvée sous le verrou du profil. Une autre
// opération a pu établir un lien pendant la requête réseau.
async function checkWatcherAccount(entry, { write = false, accountRequest, budget, connection, connectionCurrent } = {}) {
  const provider = forgeName(entry)
  if (!['github', 'gitlab'].includes(provider)) return ''
  if (provider === 'github' && githubAuthExpired()) return EXPIRED_GITHUB
  const actual = await currentAccount(entry, accountRequest, connection, budget)
  if (budget && actual.status !== 'anonymous') budget.used++
  if (connectionCurrent && !connectionCurrent()) return CONNECTION_CHANGED
  const changed = 'La veille a changé pendant la vérification du compte.'
  const valid = w => sameGeneration(w, entry) && w.ownerSessionId === entry.ownerSessionId
  const initial = readState().watchers?.[entry.id]
  if (!valid(initial)) return changed
  const error = forgeAccountError(entry.forgeAccount, actual, { write }) || forgeAccountError(initial.forgeAccount, actual, { write })
  // Une identité différente reste un refus, même sur la dernière
  // requête autorisée. Un quota seul ne justifie pas une reconnexion.
  if (budget?.wait && actual.status === 'unknown') return ACCOUNT_QUOTA
  if (error || actual.status === 'unknown') return error
  if (!isDeepStrictEqual(initial.forgeAccount, actual)) {
    const saved = writeState({}, { ackWatcher: { id: entry.id, settle(w) {
      if (!valid(w) || (connectionCurrent && !connectionCurrent()) || forgeAccountError(w.forgeAccount, actual, { write })) return null
      return { ...w, forgeAccount: actual, forgeRights: (w.forgeAccount && w.forgeRights) ||
        forgeRights({ provider, project: w.repoAccess, account: actual }) }
    } } })
    if (saved.writeError || !valid(saved.watchers?.[entry.id]) ||
      forgeAccountError(saved.watchers[entry.id].forgeAccount, actual, { write }) ||
      !saved.watchers[entry.id].forgeAccount) return changed
  }
  entry.forgeAccount = actual
  return budget?.wait ? ACCOUNT_QUOTA : ''
}

// Une lecture de projet ne prouve aucune autorisation d’écriture. Conserver
// seulement les indications actualisées sur le même compte et le même projet.
function pollRights(entry, project) {
  return forgeRights({ provider: forgeName(entry), project, account: entry.forgeAccount })
}

async function checkNewWatcher(entry, say, kind) {
  const provider = forgeName(entry)
  const account = provider !== 'gitee' && process.env.DSH_SUPERAGENT_NO_POLL !== '1' ? await currentAccount(entry) : null
  const pre = await precheckRepo(entry.repo, forgeName(entry), say, kind, entry.host || '')
  if (account) {
    const error = forgeAccountError(null, account)
    if (!error && account.status !== 'unknown') entry.forgeAccount = account
    else pre.warnings.push(error || 'Compte non vérifié. Les écritures nécessitent une connexion vérifiée.')
    entry.forgeRights = forgeRights({ provider, account, project: pre.project })
  }
  if (pre.access) entry.repoAccess = pre.access
  if (Number.isSafeInteger(pre.projectId) && pre.projectId > 0) entry.projectId = pre.projectId
  return pre.warnings || []
}

async function precheckRepo(repo, provider = 'github', say = serverCopy(), watchKind = 'issue', host = '') {
  const warnings = []
  if (process.env.DSH_SUPERAGENT_NO_POLL === '1') return { warnings, skipped: true }
  if (provider === 'gitee') {
    try {
      const res = await giteeRepo({ repo, token: String(readSecrets().giteeToken || ''), say })
      if (res.ok) {
        const access = mapGiteeRepoAccess(repo, res.data || {})
        const note = repoStructureNote({
          repo,
          watchKind,
          hasIssues: access.hasIssues,
          archived: access.archived,
          disabled: access.disabled,
          fork: access.fork,
          parent: access.parent,
          push: access.push,
          private: access.private,
        }, say)
        if (note) warnings.push(note)
        return { warnings, access }
      }
      const status = Number(res.status) || 0
      if (status === 401 || status === 403) warnings.push(say('fr.jeton_gitee_invalide_acces_insuffisant_verifiez'))
      else if (status === 404) warnings.push(say('fr.depot_gitee_introuvable_inaccessible_avec_jeton_2', repo))
      else warnings.push(say('fr.depot_gitee_non_verifie_creation_panneau', String(res.error || status).slice(0, 80)))
      return { warnings }
    } catch {
      return { warnings }
    }
  }
  if (provider === 'gitlab') {
    try {
      // #30 : instance personnalisée → sonde sur CETTE instance avec SON jeton.
      const res = await gitlabRepo({ repo, token: gitlabTokenFor(host), host, say })
      if (res.ok) {
        const access = mapGitlabRepoAccess(repo, res.data || {})
        const projectId = res.data?.id
        const note = repoStructureNote({
          repo,
          watchKind,
          hasIssues: access.hasIssues,
          archived: access.archived,
          disabled: access.disabled,
          fork: access.fork,
          parent: access.parent,
          push: access.push,
          private: access.private,
        }, say)
        if (note) warnings.push(note)
        return { warnings, access, projectId, project: res.data }
      }
      const status = Number(res.status) || 0
      if (res.code === 'ratelimit') warnings.push(res.error)
      else if (status === 401 || status === 403) warnings.push(say('fr.jeton_personnel_gitlab_invalide_acces_insuffisant_2'))
      else if (status === 404) warnings.push(say('fr.depot_gitlab_introuvable_inaccessible_avec_jeton_2', repo))
      else warnings.push(say('fr.depot_gitlab_non_verifie_creation_panneau', String(res.error || status).slice(0, 80)))
      return { warnings }
    } catch {
      return { warnings }
    }
  }
  const res = await run('gh', ['api', 'repos/' + repo, '--hostname', 'github.com', '--jq',
    '{id: .id, permissions: .permissions, push: .permissions.push, hasIssues: .has_issues, archived: .archived, disabled: .disabled, private: .private, fork: .fork, parent: (.parent.full_name // null)}',
  ], { timeoutMs: 10000, env: ghEnv() })
  if (res.code !== 0) {
    const detail = redact(res.stderr)
    if (detail.includes('404')) {
      let hint = ''
      const name = repo.split('/')[1] || repo
      if (name.length >= 5) {
        const search = await run('gh', ['api', 'search/repositories?q=' + encodeURIComponent(name + ' in:name') + '&per_page=5', '--jq', '.items[].full_name'],
          { timeoutMs: 10000, env: ghEnv() })
        if (search.code === 0) {
          const picked = pickSuggestion(repo, String(search.stdout || '').split(String.fromCharCode(10)).map((v) => v.trim()).filter(Boolean))
          if (picked) hint = say('fr.vouliez_vous_indiquer', picked)
        }
      }
      warnings.push(say('fr.depot_introuvable_inaccessible_avec_jeton_verifiez', repo, hint))
      return { warnings, notFound: true }
    }
    warnings.push(say('fr.depot_pas_etre_verifie_creation_panneau', githubFailureText(detail, say)))
    return { warnings }
  }
  let info = {}
  try { info = JSON.parse(res.stdout) } catch { return { warnings } }
  const note = repoStructureNote({
    repo,
    watchKind,
    hasIssues: info.hasIssues !== false,
    archived: info.archived === true,
    disabled: info.disabled === true,
    fork: info.fork === true,
    parent: info.parent || null,
    push: info.push === true,
    private: info.private === true,
  }, say)
  if (note) warnings.push(note)
  return { warnings, project: info, projectId: info.id, access: { repo, push: info.push === true, private: info.private === true, fork: info.fork === true, hasIssues: info.hasIssues !== false, archived: info.archived === true, disabled: info.disabled === true, parent: info.parent || null, checkedAt: new Date().toISOString() } }
}

/** Mesurer l’espace occupé par les copies de travail pour le diagnostic. */
function isolationReport(entries) {
  const roots = new Map()
  for (const entry of entries) {
    if (!entry || entry.isolated !== true || !entry.workdir) continue
    roots.set(entry.workdir, true)
  }
  let totalBytes = 0
  const list = []
  for (const workdir of roots.keys()) {
    const base = String(workdir).replace(/[\/]+$/, '') + '/.dsh-zhuli'
    let count = 0
    let bytes = 0
    try {
      for (const name of readdirSync(base)) {
        const full = base + '/' + name
        count += 1
        bytes += dirSize(full, 2)
      }
    } catch {   }
    totalBytes += bytes
    list.push({ workdir, count, bytes })
  }
  return { roots: list, totalBytes }
}

/** Borner la profondeur du parcours de mesure. */
function dirSize(path, depth) {
  if (depth <= 0) return 0
  let total = 0
  let items = []
  try { items = readdirSync(path, { withFileTypes: true }) } catch { return 0 }
  for (const item of items) {
    const full = path + '/' + item.name
    if (item.isDirectory()) total += dirSize(full, depth - 1)
    else {
      try { total += statSync(full).size } catch {}
    }
  }
  return total
}


/** Lire le dernier commentaire de chaque ticket en limitant le nombre d’appels simultanés. */


/** Comparer la version installée à la version chargée. La mise à jour des fichiers ne recharge pas le serveur. */
function installedVersion() {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : null
  } catch { return null }
}

/** Identifier le compte courant pour distinguer ses propres commentaires de ceux des tiers. */
// #30 : les instances GitLab personnalisées ont leur jeton — leur login doit être
// caché à PART (deux instances = deux comptes possibles, même pseudo ailleurs).
function viewerCacheKey(provider, host = '') {
  if (provider === 'gitee') return 'gitee'
  if (provider !== 'gitlab') return 'github'
  const h = normalizeGitlabHost(host)
  return h && h !== DEFAULT_GITLAB_HOST ? 'gitlab:' + h : 'gitlab'
}
let viewerCache = { github: { at: 0, login: null }, gitee: { at: 0, login: null }, gitlab: { at: 0, login: null } }
async function viewerLogin(provider = 'github', host = '') {
  const key = viewerCacheKey(provider, host)
  const cached = viewerCache[key] || (viewerCache[key] = { at: 0, login: null })
  if (cached.login && Date.now() - cached.at < 10 * 60 * 1000) return cached.login
  let login = ''
  try {
    if (key === 'gitee') {
      const res = await giteeWhoami({ token: String(readSecrets().giteeToken || '') })
      if (res.ok && res.data && res.data.login) login = String(res.data.login)
    } else if (key === 'gitlab' || key.startsWith('gitlab:')) {
      // #30 : le jeton et la sonde suivent l'instance de la veille.
      const res = await gitlabWhoami({ token: gitlabTokenFor(host), host })
      if (res.ok && res.data && res.data.username) login = String(res.data.username)
    } else {
      const res = await run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 12000, env: ghEnv() })
      if (res.code === 0) login = String(res.stdout || '').trim()
    }
  } catch {   }
  if (login) viewerCache[key] = { at: Date.now(), login }
  return login || cached.login
}

/** Lire la dernière position d’une contribution quand l’acquittement ne précise aucun commentaire.
 * Référence #191. */
async function fetchLatestPrCommentId(repo, number, provider, say = serverCopy(), host = '') {
  if (provider === 'gitee' || provider === 'gitlab') {
    const fetchComments = provider === 'gitlab' ? fetchGitlabMrComments : fetchGiteePrComments
    // #30 : le jeton et l'instance suivent la veille (hôte déclaré → jeton dédié).
    const res = await fetchComments({ repo, token: prApiToken(provider, host), host, number, say })
    if (!res.ok) return { ok: false, error: res.error || ('status ' + res.status) }
    let max = 0
    for (const comment of res.comments || []) {
      const id = Number(comment && comment.id)
      if (Number.isFinite(id) && id > max) max = id
    }
    return { ok: true, id: max > 0 ? max : null }
  }
  const res = await run('gh', [
    'api', `repos/${repo}/issues/${number}/comments?per_page=100`,
    '--paginate', '--jq', '.[-1].id',
  ], { timeoutMs: 45000, env: ghEnv() })
  if (res.code !== 0) {
    return { ok: false, error: githubFailureText(res.stderr || res.stdout, say) }
  }
  const raw = String(res.stdout || '').trim()
  if (!raw) return { ok: false, error: say('fr.lecture_commentaire_plus_recent_renvoye_une') }
  const id = latestIdFromJqLines(raw)
  if (id === null && raw !== 'null') return { ok: false, error: say('fr.impossible_determiner_identifiant_commentaire_plus_recent') }
  return { ok: true, id }
}

async function fetchLastComments(repo, items, maxItems = 3, options = {}) {
  if (options.provider === 'gitee' || options.provider === 'gitlab') {
    const isGitlab = options.provider === 'gitlab'
    const lastCommentFn = isGitlab ? fetchGitlabLastComment : fetchGiteeLastComment
    // #30 : instance GitLab de la veille (hôte déclaré → jeton + URL dédiés).
    const host = isGitlab ? (options.host || '') : ''
    const picks = (items || []).slice(0, maxItems)
    await Promise.all(picks.map(async (item) => {
      try {
        const info = await lastCommentFn({
          repo, token: String(options.token || ''), host, item, selfLogin: await viewerLogin(isGitlab ? 'gitlab' : 'gitee', host),
        })
        if (info && info.login) item.lastComment = info
      } catch {   }
    }))
    return
  }
  const targets = (items || []).filter((item) => Number(item.comments) > 0).slice(0, maxItems)
  if (targets.length === 0) return
  const me = await viewerLogin()
  const mark = (item, info) => {
    item.lastComment = {
      login: info.login,
      at: info.at,
      ...(info.bot === true ? { bot: true } : {}),
      self: Boolean(me && String(info.login).toLowerCase() === me.toLowerCase()),
      images: Array.isArray(info.images) ? info.images : [],
    }
  }
  try {
    const [owner, name] = String(repo).split('/')
    const query = buildCommentBatchQuery(targets.length)
    const args = ['api', 'graphql', '-f', 'query=' + query, '-F', 'owner=' + owner, '-F', 'name=' + name]
    targets.forEach((item, i) => args.push('-F', 'n' + i + '=' + item.number))
    const res = await run('gh', args, { timeoutMs: 15000, env: ghEnv() })
    const payload = JSON.parse(String(res.stdout || '{}'))
    const parsed = parseCommentBatch(payload)
    let hit = 0
    for (const item of targets) {
      const info = parsed[String(item.number)]
      if (!info) continue
      if (info.login) mark(item, info)
      if (Array.isArray(info.linked) && info.linked.length > 0) item.linkedPr = info.linked
      hit += 1
    }
    if (hit > 0) return
  } catch {   }
  await Promise.all(targets.map(async (item) => {
    try {
      const res = await run('gh', lastCommentArgs(repo, item.number), { timeoutMs: 12000, env: ghEnv() })
      if (res.code !== 0) return
      const parsed = parseLastComment(res.stdout)
      if (parsed) mark(item, parsed)
    } catch {   }
  }))
}

/** En mode commentaires uniquement, exiger une nouvelle activité de conversation. */
function validCommentTime(value) {
  const text = String(value || '')
  return text && Number.isFinite(Date.parse(text)) ? text : null
}

function newestCommentTime(times) {
  const valid = times.map(validCommentTime).filter(Boolean)
  if (valid.length === 0) return null
  return valid.reduce((latest, at) => Date.parse(at) > Date.parse(latest) ? at : latest)
}

function combineCommentResults(...results) {
  if (results.some((result) => !result || result.ok !== true)) return { ok: false, at: null }
  const at = newestCommentTime(results.map((result) => result.at))
  const newest = results.filter((result) => result.at === at && result.id !== undefined && result.id !== null).at(-1)
  const counts = results.map((result) => Number(result.count)).filter((count) => Number.isFinite(count) && count >= 0)
  return {
    ok: true,
    at,
    ...(newest ? { id: newest.id } : {}),
    ...(counts.length > 0 ? { count: counts.reduce((sum, count) => sum + count, 0) } : {}),
    channels: results.map((result) => ({ at: result.at || null, count: result.count ?? null })),
  }
}

async function githubDiscussionRest(repo, item, ghRun) {
  try {
    const res = await ghRun('gh', lastCommentArgs(repo, item.number), { timeoutMs: 12000, env: ghEnv() })
    if (res.code !== 0) return { ok: false, at: null }
    const text = String(res.stdout || '')
    const parsed = parseLastComment(text)
    if (parsed) {
      const at = validCommentTime(parsed.at)
      return at ? { ok: true, at } : { ok: false, at: null }
    }
    const lines = text.split(/\r\n|\n|\r/).map((line) => line.trim()).filter(Boolean)
    if (lines.length > 0 && lines.every((line) => line === 'null')) return { ok: true, at: null }
    const last = lines.at(-1)
    try {
      const raw = JSON.parse(last)
      const at = validCommentTime(raw && raw.at)
      return at ? { ok: true, at } : { ok: false, at: null }
    } catch {
      return { ok: false, at: null }
    }
  } catch {
    return { ok: false, at: null }
  }
}

async function githubDiscussionTimes(repo, items, ghRun) {
  const out = new Map()
  const [owner, name] = String(repo).split('/')
  for (let offset = 0; offset < items.length; offset += 10) {
    const targets = items.slice(offset, offset + 10)
    const fallback = new Set(targets)
    try {
      const query = buildCommentBatchQuery(targets.length)
      const args = ['api', 'graphql', '-f', 'query=' + query, '-F', 'owner=' + owner, '-F', 'name=' + name]
      targets.forEach((item, i) => args.push('-F', 'n' + i + '=' + item.number))
      const res = await ghRun('gh', args, { timeoutMs: 15000, env: ghEnv() })
      if (res.code !== 0) throw new Error('Échec de la requête GraphQL.')
      const payload = JSON.parse(String(res.stdout || '{}'))
      const repository = payload && payload.data && payload.data.repository
      if (!repository || typeof repository !== 'object') throw new Error('La réponse GraphQL ne contient aucun dépôt.')
      const parsed = parseCommentBatch(payload)
      targets.forEach((item, i) => {
        const raw = repository['i' + i]
        const nodes = raw && raw.comments && raw.comments.nodes
        if (!raw || !Array.isArray(nodes)) return
        if (nodes.length === 0) {
          out.set(String(item.number), { ok: true, at: null, count: 0 })
          fallback.delete(item)
          return
        }
        const info = parsed[String(item.number)]
        const rawLast = nodes[nodes.length - 1]
        const at = validCommentTime(info && info.at ? info.at : rawLast && rawLast.createdAt)
        if (!at) return
        out.set(String(item.number), {
          ok: true,
          at,
          ...(rawLast && rawLast.databaseId ? { id: rawLast.databaseId } : {}),
          ...(Number.isFinite(Number(raw.comments && raw.comments.totalCount)) ? { count: Number(raw.comments.totalCount) } : {}),
        })
        fallback.delete(item)
      })
    } catch {   }
    await Promise.all([...fallback].map(async (item) => {
      out.set(String(item.number), await githubDiscussionRest(repo, item, ghRun))
    }))
  }
  return out
}

async function githubReviewTime(repo, item, ghRun) {
  try {
    const path = `repos/${repo}/pulls/${item.number}/comments?per_page=100&sort=created&direction=desc`
    const res = await ghRun('gh', ['api', path], { timeoutMs: 12000, env: ghEnv() })
    if (res.code !== 0) return { ok: false, at: null }
    const data = JSON.parse(String(res.stdout || ''))
    if (!Array.isArray(data)) return { ok: false, at: null }
    if (data.length === 0) return { ok: true, at: null, count: 0 }
    const times = data.map((comment) => comment && comment.created_at)
    if (times.some((at) => !validCommentTime(at))) return { ok: false, at: null }
    return { ok: true, at: newestCommentTime(times), count: data.length, id: data[0] && data[0].id }
  } catch {
    return { ok: false, at: null }
  }
}

async function giteeCommentTime(entry, item, fetchImpl) {
  try {
    const token = String(readSecrets().giteeToken || '')
    const discussion = await fetchGiteeLastComment({
      repo: entry.repo, token, item, fetchImpl, withStatus: true,
    })
    if (!discussion.ok || discussion.truncated) return { ok: false, at: null }
    const discussionAt = discussion.comment ? validCommentTime(discussion.comment.at) : null
    if (discussion.comment && !discussionAt) return { ok: false, at: null }
    if (!item.pull_request) return {
      ok: true, at: discussionAt, count: Number(item.comments) || 0,
      channels: [{ at: discussionAt, count: Number(item.comments) || 0 }],
    }
    const review = await fetchGiteePrComments({
      repo: entry.repo, token, number: item.number, perPage: 100, fetchImpl,
    })
    if (!review.ok) return { ok: false, at: null }
    const reviewTimes = (review.comments || []).map((comment) => comment.createdAt)
    if (reviewTimes.some((at) => !validCommentTime(at))) return { ok: false, at: null }
    return {
      ok: true,
      at: newestCommentTime([discussionAt, ...reviewTimes]),
      count: (Number(item.comments) || 0) + (review.comments || []).length,
      id: (review.comments || []).reduce((max, comment) => Math.max(max, Number(comment.id) || 0), 0) || undefined,
      channels: [
        { at: discussionAt, count: Number(item.comments) || 0 },
        { at: newestCommentTime(reviewTimes), count: (review.comments || []).length },
      ],
    }
  } catch {
    return { ok: false, at: null }
  }
}

/** Comparer les dates de commentaires Gitee sur la même échelle.
 * Référence issue #9. */
async function gitlabCommentTime(entry, item, fetchImpl) {
  try {
    // #30 : le jeton et l'instance suivent la veille.
    const token = gitlabTokenFor(entry.host)
    const discussion = await fetchGitlabLastComment({
      repo: entry.repo, token, host: entry.host, item, fetchImpl, withStatus: true,
    })
    if (!discussion.ok || discussion.truncated) return { ok: false, at: null }
    const discussionAt = discussion.comment ? validCommentTime(discussion.comment.at) : null
    if (discussion.comment && !discussionAt) return { ok: false, at: null }
    return {
      ok: true, at: discussionAt, count: Number(item.comments) || 0,
      channels: [{ at: discussionAt, count: Number(item.comments) || 0 }],
    }
  } catch {
    return { ok: false, at: null }
  }
}

// Une page peut contenir des centaines de tickets. Limiter les lectures de
// notes simultanées, en particulier lors d'un rattrapage après interruption.
async function probeCommentBatches(items, probe) {
  const concurrency = 4
  for (let i = 0; i < items.length; i += concurrency) {
    await Promise.all(items.slice(i, i + concurrency).map(probe))
  }
}

async function collectCommentTimes(entry, items, deps = {}) {
  const out = new Map()
  if (entry.provider === 'gitee' || entry.provider === 'gitlab') {
    const fetchImpl = typeof deps.fetchImpl === 'function' ? deps.fetchImpl : globalThis.fetch
    const commentTimeFn = entry.provider === 'gitlab' ? gitlabCommentTime : giteeCommentTime
    await probeCommentBatches(items, async (item) => {
      out.set(String(item.number), await commentTimeFn(entry, item, fetchImpl))
    })
    return out
  }
  const ghRun = typeof deps.ghRun === 'function' ? deps.ghRun : run
  const discussions = await githubDiscussionTimes(entry.repo, items, ghRun)
  await probeCommentBatches(items, async (item) => {
    const rawDiscussion = discussions.get(String(item.number)) || { ok: false, at: null }
    const discussion = { ...rawDiscussion, count: rawDiscussion.count ?? (Number(item.comments) || 0) }
    const review = item.pull_request ? await githubReviewTime(entry.repo, item, ghRun) : { ok: true, at: null }
    out.set(String(item.number), combineCommentResults(discussion, review))
  })
  return out
}

// Conserver une position sans copier de contenu privé dans l'état. La borne
// temporelle reste celle du début du parcours, même après plusieurs cycles.
function issueScanFor(entry) {
  const source = JSON.stringify([entry.provider || 'github', entry.host || '', entry.repo, entry.filters?.onlyNewComments === true])
  const saved = entry.issueScan
  if (saved?.source === source && Number.isSafeInteger(saved.page) && saved.page > 1
      && Number.isFinite(Date.parse(saved.startedAt))) return saved
  return { source, page: 1, startedAt: new Date().toISOString() }
}

function finishIssueScan(entry, scan, nextPage, commentsComplete = true, lastPage = scan.page) {
  // Le disque fusionne uniquement les champs définis, donc une suppression
  // en mémoire ne suffit pas pour invalider l'ancien ETag après redémarrage.
  if (!commentsComplete || nextPage || scan.page > 1) Object.assign(entry, { etag: null })
  if (!commentsComplete) {
    entry.deferReason = 'truncated'
    entry.lastDeferred = 'Lecture des commentaires incomplète. Nouvelle tentative au prochain contrôle.'
    noteEvent(entry, 'partial', entry.lastDeferred)
    return
  }
  if (nextPage) {
    entry.issueScan = { ...scan, page: nextPage }
    entry.lastDeferred = 'Collecte en cours. Reprise à la page ' + nextPage + '.'
    entry.deferReason = 'truncated'
    noteEvent(entry, 'partial', entry.lastDeferred)
    return
  }
  entry.issueScan = null
  if (entry.provider === 'gitlab') {
    // Une suppression ou un changement d’ordre entre deux pages peut avoir
    // déplacé une ligne avant la page attendue. Garder la borne précédente
    // pour un second passage, y compris si la dernière page était vide.
    entry.issueRecheck = !entry.filters?.onlyNewComments && lastPage > 1
      ? { source: scan.source, from: entry.lastConsumedAt || null, until: scan.startedAt } : null
    entry.lastConsumedAt = scan.startedAt
  }
}

async function repositoryGet(entry, path, connection) {
  const gitlab = entry.provider === 'gitlab'
  const root = gitlab ? 'projects/' + encodeURIComponent(entry.repo) : 'repos/' + entry.repo
  if (!(path === root || path.startsWith(root + '/') || path.startsWith(root + '?'))
    || /(?:^|\/)\.{1,2}(?:\/|$)|[\\#\s]/.test(path)) throw new Error('Lecture hors du dépôt refusée.')
  if (gitlab) {
    const reply = await gitlabRequest('/' + path, { token: connection ? connection.token : gitlabTokenFor(entry.host), host: entry.host, repo: entry.repo })
    if (reply.retryAfter) reply.headers = { 'retry-after': String(reply.retryAfter) }
    return reply
  }
  const reply = await run('gh', ['api', '--hostname', 'github.com', '--include', '--method', 'GET', path], { env: connection?.env || ghEnv(), timeoutMs: 20000 })
  const parsed = parseGhInclude(reply.stdout)
  const headers = {}
  for (const line of String(reply.stdout).split(/\r?\n\r?\n/, 1)[0].split(/\r?\n/)) {
    const i = line.indexOf(':')
    const key = line.slice(0, i).toLowerCase()
    if (['link', 'retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset'].includes(key)) headers[key] = line.slice(i + 1).trim()
  }
  let data
  try { data = JSON.parse(parsed.body) } catch { data = null }
  return { ok: !reply.code && parsed.status === 200 && data !== null, status: parsed.status, headers, data }
}

// Une preuve retirée pendant une lecture concurrente doit aussi fermer
// l’accès à l’ancien journal. Ne pas valider les pages du lot interrompu.
function restrictedState(state, next, resets = []) {
  let saved = retainRefusals(state, next?.refusals)
  // Même code HTTP, mais nouveau refus pendant une relecture. Invalider
  // seulement la suite concernée, y compris si un acquittement a gagné
  // la course. Le collecteur repartira en tête au prochain passage.
  for (const { key, id, attempt } of resets) {
    if (!next?.refusals?.[key]) continue
    const queue = saved.queues?.[key]
    const cursor = id == null ? saved.streams?.[key] : queue?.find(row => row.id === id && row.attempt === attempt)
    if (!cursor?.rechecking || !(cursor.page > 1)) continue
    const copy = { ...cursor }
    delete copy.rechecking
    if (id == null) saved = { ...saved, streams: { ...saved.streams, [key]: copy } }
    else saved = { ...saved, queues: { ...saved.queues, [key]: queue.map(row => row === cursor ? copy : row) } }
  }
  const revoked = ['issue', 'pull'].filter(key => next?.streams?.[key]?.readable === false)
  if (!revoked.length) return saved
  const streams = { ...saved?.streams }
  for (const key of revoked) streams[key] = { ...(streams[key] || { page: 1, ready: false, size: 0, seen: {} }), readable: false }
  return { ...saved, streams }
}

function retainRefusals(state, additional) {
  if (!additional) return state
  const refusals = structuredClone(state?.refusals || {})
  for (const [source, denied] of Object.entries(additional)) {
    refusals[source] = { ...refusals[source], ...denied }
  }
  return { ...state, refusals }
}

// Comparer la génération et le numéro de révision sous le verrou du fichier.
// Un ancien sondage ne peut ni écraser un changement de règle ni réactiver une veille.
function commitJournal(entry, journal, { claimAt, deliveredAt, connectionCurrent, restrict, resets, notifyPanel } = {}) {
  const revision = entry.repositoryJournal?.revision || 0
  let accepted = false
  const saved = writeState({}, { ackWatcher: { id: entry.id, settle(current, watchers) {
    if (!sameGeneration(current, entry) || !isEnabled(current)
      || current.ownerSessionId !== entry.ownerSessionId || current.projectId !== entry.projectId
      || (connectionCurrent && !connectionCurrent())
      || !isDeepStrictEqual(current.forgeAccount, entry.forgeAccount)
      || !isDeepStrictEqual(current.repositoryRule, entry.repositoryRule)) return null
    if ((current.repositoryJournal?.revision || 0) !== revision) {
      // Un marquage comme lu peut s'intercaler pendant la requête.
      // Restreindre le journal actuel sans rejouer la file périmée.
      // L'appelant recevra false et doit arrêter ce sondage.
      const latest = current.repositoryJournal
      if (!restrict || !latest || latest.reservation) return null
      return { ...current, ...(entry.needsReauth && { needsReauth: true, forgeRights: entry.forgeRights }),
        repositoryJournal: { ...latest, revision: latest.revision + 1, complete: false,
          state: suspendPrivateReads(restrictedState(latest.state, journal.state, resets)), coverage: journal.coverage, sources: undefined,
          ...(journal.pendingInterruptions && {
            pendingInterruptions: { ...journal.pendingInterruptions, ...latest.pendingInterruptions },
          }),
          ...(journal.accessSuspended && { accessSuspended: true }) } }
    }
    if ((claimAt || notifyPanel) && !sameDeliverySettings(current, entry)) return null
    if (claimAt) {
      // Réserver la place et la livraison sous le même verrou. Deux dépôts
      // d’une même session peuvent finir leur collecte au même instant.
      const time = Date.parse(claimAt)
      const all = Object.values(watchers)
      const reserved = all.filter(w => w?.sessionId === current.sessionId &&
        Date.parse(w.repositoryJournal?.reservation?.at) > time - 3600000).length
      const used = sessionWakesLastHour(all, current.sessionId, time) + reserved
      const cap = Math.max(1, Number(current.sessionMaxWakes) || DEFAULT_SESSION_WAKES)
      if (used >= cap) {
        entry.deferReason = 'cap-session'
        entry.lastDeferred = 'Plafond horaire de la session atteint. Notification conservée en attente.'
        noteEvent(entry, 'cap-session', entry.lastDeferred)
        return null
      }
      if (pruneWakeTimes(current.wakeTimes, time).length >= (current.maxWakesPerHour || DEFAULT_WAKES_PER_HOUR)) return null
    }
    accepted = true
    const saved = { ...current, repositoryJournal: { ...journal, revision: revision + 1 } }
    if (entry.forgeRights) saved.forgeRights = entry.forgeRights
    if (typeof entry.needsReauth === 'boolean') saved.needsReauth = entry.needsReauth
    if (deliveredAt) saved.wakeTimes = [...pruneWakeTimes(current.wakeTimes, Date.parse(deliveredAt)), Date.parse(deliveredAt)]
    return saved
  } } })
  if (saved.writeError) throw saved.writeError
  if (!accepted) return false
  entry.repositoryJournal = saved.watchers[entry.id].repositoryJournal
  if (deliveredAt) entry.wakeTimes = saved.watchers[entry.id].wakeTimes
  return true
}

const MAX_UNREAD = 2000

// Le passage de la file au panneau est une opération locale atomique.
// Les notifications publiées persistent jusqu’à leur lecture, y compris si
// les filtres changent. Une reprise ne doit pas les remettre à un agent.
function deliverToPanel(entry, journal, now, connectionCurrent, available) {
  const inbox = journal.inbox || []
  const rows = journal.pending.slice(0, Math.min(available, Math.max(0, MAX_UNREAD - inbox.length)))
  const pending = journal.pending.slice(rows.length)
  if (rows.length) {
    const notifications = rows.map((row, i) => ({
      ...row, notifiedAt: now,
      notificationId: createHash('sha256').update(JSON.stringify([
        entry.id, entry.createdAt, journal.revision, row.id, i,
      ])).digest('hex'),
    }))
    if (!commitJournal(entry, {
      ...journal, inbox: [...inbox, ...notifications], lastNotifiedAt: now,
      pending, pendingSince: pending.length ? journal.pendingSince : null,
    }, { connectionCurrent, notifyPanel: true })) return
    noteEvent(entry, 'observe', 'Notifications ajoutées au panneau · ' + rows.length)
  }
  entry.deferReason = null
  entry.lastDeferred = available > rows.length
    ? 'Panneau plein. Marquez des notifications comme lues pour recevoir les suivantes.' : null
}

// Ne retirer que les lignes affichées et désignées par l’utilisateur. Une
// arrivée entre l’affichage et le clic doit survivre, même dans la même veille.
function markNotificationsRead(ctx, target, sessionId, body) {
  const fail = (status, code, error) => ({ status, body: { ok: false, code, error } })
  const ids = body.notificationIds
  if (!sessionId || !body.id || typeof body.id !== 'string' || typeof body.createdAt !== 'string' ||
      !body.createdAt || !Array.isArray(ids) || !ids.length || ids.length > 12 ||
      !ids.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)) || new Set(ids).size !== ids.length) {
    return fail(400, 'invalid_notification', 'Précisez la session, la veille et les notifications à marquer comme lues.')
  }
  const caller = diagnosticSession(ctx)
  if ((caller && caller !== sessionId) || (target && !canManageWatcher(target, sessionId))) {
    return fail(403, 'cross_session_write', 'Cette session ne peut pas modifier ces notifications.')
  }
  const conflict = fail(409, 'watcher_changed', 'Ces notifications ont changé. Actualisez le suivi.')
  if (!isRepository(target) || target.createdAt !== body.createdAt) return conflict
  let unread
  const saved = writeState({}, {
    expectedWatcher: { id: body.id, before: target },
    ackWatcher: { id: body.id, settle(current) {
      const journal = current?.repositoryJournal
      if (!canManageWatcher(current, sessionId) || !journal || journal.reservation) return null
      const inbox = journal.inbox || []
      const selected = new Set(ids)
      const { allowed } = repositoryAccess(journal)
      if (!ids.every(id => inbox.some(row => row.notificationId === id && allowed(row)))) return null
      const remaining = inbox.filter(row => !selected.has(row.notificationId))
      if (inbox.length - remaining.length !== ids.length) return null
      unread = remaining.filter(allowed).length
      return { ...current, repositoryJournal: { ...journal, inbox: remaining, revision: (journal.revision || 0) + 1 } }
    } },
  })
  if (saved.writeError?.code === 'watcher_changed') return conflict
  if (saved.writeError) return fail(500, 'state_write_failed', 'Lecture non enregistrée. Réessayez.')
  if (unread === undefined) return conflict
  return { status: 200, body: { ok: true, read: ids.length, unread } }
}

const INTERRUPTED_DELIVERY = 'Envoi interrompu. Vérifiez le dernier message de la session avant toute reprise.'

async function deliverRepositoryBatch(ctx, entry, baseMs, connectionCurrent, allowed) {
  let journal = entry.repositoryJournal
  if (!journal?.pending?.length || entry.repositoryRule.delivery === 'observe') return
  if (journal.reservation) {
    setEntryError(entry, INTERRUPTED_DELIVERY)
    return
  }
  // Un reçu correspond au préfixe de la file réservée, même après un
  // redémarrage. Le résumé quotidien reste indivisible.
  const available = journal.pending.filter(allowed)
  if (available.length !== journal.pending.length) {
    if (!available.length || entry.repositoryRule.delivery === 'digest') {
      entry.deferReason = null
      // Ne pas révéler la présence de lignes protégées si aucune autre
      // notification n'est visible, ni conserver un ancien état « occupé ».
      const ordinary = journal.pending.some(row => !privateSource(row.type) && !legacyAlert(row))
      entry.lastDeferred = available.length ? 'Résumé en attente de vérification des accès.'
        : ordinary ? 'Notification suspendue en attendant le retour des droits de lecture.' : null
      return
    }
    journal = { ...journal, pending: [...available, ...journal.pending.filter(row => !allowed(row))] }
  }
  // Un sondage peut durer au-delà du créneau. Vérifier l’heure une
  // première fois avant de consulter la session, puis après les attentes.
  const panel = entry.repositoryRule.delivery === 'inbox'
  const checkWindow = at => {
    const slot = deliveryWindow(entry.repositoryRule, journal, at)
    if (!slot.ready) {
      entry.lastDeferred = 'En attente de l’heure de livraison ou du délai de regroupement.'
      return null
    }
    const closed = entry.activeHours && !inActiveHours(entry.activeHours, slot.clock)
    const capped = !panel && pruneWakeTimes(entry.wakeTimes, Date.parse(at)).length >=
      (entry.maxWakesPerHour || DEFAULT_WAKES_PER_HOUR)
    if (closed || capped) {
      entry.lastDeferred = panel ? 'Notification du panneau en attente du prochain créneau.'
        : 'Notification en attente de disponibilité de la session ou du prochain créneau.'
      return null
    }
    return slot
  }
  const readyAt = new Date().toISOString()
  if (!checkWindow(readyAt)) return
  if (panel) return deliverToPanel(entry, journal, readyAt, connectionCurrent, available.length)
  if (journal.pending.some(row => row.delivery === 'inbox')) throw new Error('Une notification du panneau ne peut pas réveiller la session.')
  const target = await sessionForPoll(ctx, entry, baseMs, serverCopy('fr'))
  if (!target) return
  const session = target.agent
  const subagents = await runningSubagents(ctx, entry.sessionId)
  if (!decideWake(session.status, subagents, serverCopy('fr')).ok) {
    entry.deferReason = 'busy'
    entry.lastDeferred = 'Notification en attente de disponibilité de la session.'
    return
  }
  const digest = entry.repositoryRule.delivery === 'digest'
  const rows = digest ? available : available.slice(0, Math.min(20, Math.max(1, entry.batchLimit || 5)))
  const now = new Date().toISOString()
  const slot = checkWindow(now)
  if (!slot) return
  const reservation = { ids: rows.map(row => row.id), at: now, ...(digest ? { digestDay: slot.day } : {}) }
  // La recherche d'une session sur disque et de ses agents peut avoir
  // pris du temps. Vérifier de nouveau sous le verrou avant de réserver.
  if (!commitJournal(entry, { ...journal, reservation }, { claimAt: now, connectionCurrent })) return
  const receipt = wake(ctx, entry.sessionId, repositoryNotice(entry, rows), subagents, entry.provider, serverCopy('fr'), target.resumed ? session : null)
  if (!receipt.ok) {
    entry.lastDeferred = receipt.reason || 'Échec de la remise à la session.'
    commitJournal(entry, { ...journal, reservation: null })
    return
  }
  // La réservation durable précède l’appel synchrone à DSH. La reprise
  // après un arrêt ne connaît que cette date pour reconstituer le reçu.
  const deliveredAt = reservation.at
  const settled = { ...journal, pending: journal.pending.slice(rows.length), lastDeliveredAt: deliveredAt,
    pendingSince: journal.pending.length === rows.length ? null : journal.pendingSince,
    digestDay: digest ? slot.day : journal.digestDay,
    reservation: null, receipts: [...(journal.receipts || []), reservation].slice(-100) }
  if (!commitJournal(entry, settled, { deliveredAt })) return
  entry.deferReason = null
  entry.lastDeferred = null
  noteEvent(entry, 'wake', 'Notification remise à la session pour ' + rows.length + ' changement(s).')
}

async function pollRepository(ctx, entry, baseMs, brand, deps = {}) {
  const now = new Date().toISOString()
  entry.lastPoll = now
  try {
    const current = readState().watchers?.[entry.id]
    if (!sameGeneration(current, entry) || !isEnabled(current) || !isDeepStrictEqual(current.repositoryRule, entry.repositoryRule)) return
    if (instanceName(entry) && !brand.gitlabHosts.includes(instanceName(entry))) throw new Error(GITLAB_HOST_NOT_ALLOWED)
    entry.repositoryJournal = current.repositoryJournal
    const budget = { used: 0 }
    const connection = repositoryConnection(entry)
    const connectionCurrent = () => {
      const next = repositoryConnection(entry)
      return Boolean(connection && next && connection.token === next.token &&
        connection.env?.GH_CONFIG_DIR === next.env?.GH_CONFIG_DIR && isDeepStrictEqual(connection.config, next.config) &&
        deps.connectionCurrent?.() !== false)
    }
    const rule = repositoryRule(entry.repositoryRule)
    function suspend(reason) {
      entry.needsReauth = true
      entry.forgeRights = pollRights(entry, null)
      const coverage = Object.fromEntries(rule.families.map(f => [f, { status: 'partial', reason }]))
      const interrupted = { ...entry.repositoryJournal, sources: undefined, accessSuspended: true, complete: false, coverage, requests: budget.used }
      if (hasAccessScans(interrupted.state)) {
        interrupted.state = structuredClone(interrupted.state)
        resetAccessScans(interrupted.state)
      }
      commitJournal(entry, interrupted, { restrict: true })
      throw new Error(reason)
    }
    if (!connection) suspend('Configuration de connexion illisible. Vérifiez les paramètres de la forge.')
    const reason = await checkWatcherAccount(entry, { accountRequest: deps.accountRequest, budget, connection, connectionCurrent })
    if (reason === ACCOUNT_QUOTA) {
      const coverage = Object.fromEntries(rule.families.map(f => [f, { status: 'partial', reason }]))
      deferForgePoll(entry, budget.wait, reason)
      commitJournal(entry, { ...entry.repositoryJournal, sources: undefined, state: suspendPrivateReads(entry.repositoryJournal?.state),
        complete: false, coverage, requests: budget.used }, { connectionCurrent, restrict: true })
      return
    }
    if (reason) suspend(reason)
    let previous = entry.repositoryJournal || {}
    if (previous.reservation) {
      setEntryError(entry, INTERRUPTED_DELIVERY)
      return
    }
    const queued = Boolean(previous.pending?.length)
    const digest = queued && rule.delivery === 'digest' && deliveryWindow(rule, previous, now)
    const due = digest?.ready && (!entry.activeHours || inActiveHours(entry.activeHours, digest.clock))
    const request = deps.request || (path => repositoryGet(entry, path, connection))
    let project
    async function collect(options) {
      try { return await (deps.collect || collectRepositoryEvents)(options) }
      catch (error) { throw new Error(watchDiagnostic(error, 'collect')) }
    }
    // Le collecteur ne reçoit qu’une indication de disponibilité. La clé
    // de lecture et l’adresse du relais restent dans le profil serveur.
    const host = instanceName(entry) || (entry.provider === 'gitlab' ? 'gitlab.com' : 'github.com')
    let relays
    const relayFor = projectId => {
      if (deps.relay || !projectId) return deps.relay
      relays ??= readSecrets().repositoryRelays || {}
      return relays[[entry.provider, host, projectId].join(':')]
    }
    const resets = []
    const result = await collect({
      hasRelay: projectId => {
        const configured = relayFor(projectId)
        return Boolean(configured?.endpoint && configured.token)
      },
      onAccessReset: (key, parent) => resets.push({ key, id: parent?.id, attempt: parent?.attempt }),
      provider: forgeName(entry), repo: entry.repo, host: entry.host || '', families: rule.families,
      comparisonRule: rule, accountId: entry.forgeAccount?.status === 'verified' ? entry.forgeAccount.id : undefined,
      state: previous.state || {}, expectedProjectId: current.projectId,
      digestTypes: due ? [...new Set(previous.pending.map(row => row.type).filter(privateSource))] : [],
      pendingTypes: [...new Set([...(previous.pending || []), ...(previous.inbox || []), ...(previous.decisions || [])]
        .map(row => row.type).filter(privateSource))],
      maxRequests: 12 - budget.used,
      request: async path => {
        if (!connectionCurrent()) throw new Error(CONNECTION_CHANGED)
        const reply = await request(path)
        // Le contrat impose la lecture du projet en premier.
        if (project === undefined) project = reply?.data ?? null
        return reply
      }, now: Date.parse(now),
    })
    budget.used += result.requests || 0
    result.requests = budget.used
    if (!connectionCurrent()) suspend(CONNECTION_CHANGED)
    const verified = result.identityVerified === true
    if (project !== undefined) entry.forgeRights = pollRights(entry, verified ? project : null)
    if (verified) entry.needsReauth = false
    else if (Object.values(result.coverage).some(c => c.status === 'forbidden')) entry.needsReauth = true
    const relay = relayFor(result.state?.projectId)
    result.relayConfigured = Boolean(relay)
    // Le plancher éventuel reporte le passage au premier tour du minuteur
    // suivant son expiration. Un quota temporaire ne change pas la cadence.
    const every = Math.max(30000, Number(entry.intervalSec) * 1000 || baseMs)
    const floor = Number(entry.minIntervalSec) * 1000
    result.pollIntervalMs = floor > every ? (Math.floor(floor / every) + 1) * every : every
    // Un lot peut échouer après le contrôle (file pleine, relais lent ou
    // arrêt de l’hôte). Enregistrer immédiatement les refus supplémentaires
    // sous verrou, sans valider le reste du lot ni lever de refus ancien.
    const privateRevoked = verified && privateTypes(entry.provider === 'gitlab').some(key =>
      previous.state?.streams?.[key]?.readable && (!result.state.streams?.[key]?.readable ||
        key === 'audit' && previous.state.permissions?.accessLevel >= 40 && !(result.state.permissions?.accessLevel >= 40)))
    const limitedSources = result.sources?.filter(row => row.status === 'deferred' && [403, 429].includes(row.httpStatus))
    const listRevoked = verified && ['issue', 'pull'].some(key =>
      result.state.streams?.[key]?.readable === false && previous.state?.streams?.[key]?.readable !== false)
    if (verified && (result.state.refusals || privateRevoked || listRevoked)) {
      const saved = restrictedState(previous.state, result.state, resets)
      const state = privateRevoked ? suspendPrivateReads(saved) : saved
      if (privateRevoked || listRevoked || !isDeepStrictEqual(state, previous.state)) {
        // Une lecture du panneau peut s’intercaler pendant la réponse du
        // relais. Signaler le quota dès le masquage, sans réutiliser les
        // anciennes sources ni annoncer les succès d’un lot encore en cours.
        const pending = interruptedReads(previous, result)
        const stopped = { ...previous, complete: false, state, sources: limitedSources?.length ? limitedSources : undefined,
          ...(Object.keys(pending).length ? { pendingInterruptions: pending } : {}),
          coverage: result.coverage, requests: result.requests }
        if (!commitJournal(entry, stopped, { connectionCurrent, restrict: true, resets })) return
        previous = entry.repositoryJournal
      }
    }
    let hookRetry = previous.hookRetry?.until > Date.now() ? previous.hookRetry : undefined
    let hookHeld = previous.hookHeld
    let hookBacklog = previous.hookBacklog
    let hookExpected = previous.hookExpected
    let hookAfter = previous.hookAfter || 0
    const hookSince = previous.hookSince || current.createdAt || (hookAfter ? undefined : now)
    let hookStatus = null
    let probeReady = false
    if (relay && !verified) hookStatus = 'Lecture suspendue en attendant la confirmation du projet.'
    const { allowed, forbidden } = repositoryAccess(result)
    const withheld = 'Relais en attente du retour des droits de lecture.'
    if (relay && verified && rule.families.every(forbidden)) {
      hookStatus = withheld
      result.relayCheck = { unavailable: true, pipelinePending: previous.relayPipelinePending === true }
    } else if (relay && verified && result.state?.projectId) {
      const plan = planRepositoryHooks(previous, rule.families, allowed)
      const request = {
        provider: entry.provider, host, repo: entry.repo, projectId: result.state.projectId,
        after: plan.after, since: hookSince, generation: previous.hookGeneration,
        includePositions: true, knownThrough: Math.max(plan.through, hookExpected || 0), hookRetry,
        endpoint: relay.endpoint, token: relay.token, fetchImpl: deps.fetchImpl,
      }
      let feed = await collectRepositoryHooks(request)
      const expired = feed.code === 'retention'
      const resumeAfter = feed.resumeAfter
      const generation = feed.generation || previous.hookGeneration
      // Une seule reprise, strictement avant le premier élément conservé.
      // Le 410 seul ne valide aucune position. Le lot et son avertissement
      // utilisent la même transaction que les décisions et les reçus.
      if (expired && Number.isSafeInteger(feed.resumeAfter) && feed.resumeAfter > request.after) {
        if (!connectionCurrent()) suspend(CONNECTION_CHANGED)
        const first = feed.resumeAfter + 1
        // Une restauration de la même génération peut laisser une page
        // non vide mais plus courte que le journal annoncé avant la reprise.
        if (feed.knownThrough) hookExpected = Math.max(request.knownThrough, feed.knownThrough)
        const retry = await collectRepositoryHooks({ ...request, after: feed.resumeAfter, generation,
          knownThrough: hookExpected || request.knownThrough })
        if (retry.knownThrough) hookExpected = Math.max(request.knownThrough, retry.knownThrough)
        // Le 410 garantissait au moins une position conservée. Une page
        // vide ou un relais rétrogradé ne confirme donc pas la reprise.
        if (!retry.ok || retry.after >= first) feed = retry
      }
      hookRetry = feed.hookRetry
      let held = false
      if (feed.ok) {
        // La position annoncée existe, mais elle n’a pas encore été lue.
        // Une restauration du relais ne doit pas faire passer une page
        // vide pour la fin du journal. Ne pas avancer le curseur de lecture.
        if (feed.generation) hookExpected = feed.hasMore ? Math.max(hookExpected || 0, feed.after + 1) : undefined
        const batch = selectRepositoryHooks(plan, feed, rule.families, allowed, resumeAfter)
        held = batch.held
        result.events = [...batch.events, ...result.events]
        if (held && !feed.generation) {
          hookHeld = [...new Set([...(hookHeld || []), ...batch.events.map(e => e.id)])].slice(-25)
        } else {
          hookHeld = undefined
          hookBacklog = batch.backlog
          hookAfter = batch.after ?? feed.after
        }
      }
      const more = feed.hasMore || Boolean(hookBacklog)
      hookStatus = held ? withheld : feed.ok ? (more ? 'Suite de la collecte en attente.' : 'À jour') : feed.error
      probeReady = feed.ok && feed.probe && !held && !hookBacklog && (!feed.hasMore || feed.after > request.after)
      const unknown = feed.visibilityUnknown && rule.families.includes('issues')
      const gaps = []
      if (feed.code === 'reset') gaps.push('reset')
      // Les motifs sont insérés en tête. La perte de rétention avérée
      // reste le premier avertissement si la reprise échoue à son tour.
      if (expired) gaps.push('retention')
      if (unknown) gaps.push('visibility')
      // Un échec de lecture ne prouve pas que le relais a vidé sa file de CI.
      const pipelinePending = feed.ok
        ? Boolean(feed.hasMore || hookBacklog?.waiting.some(row => row.type === 'pipeline'))
        : Boolean(hookExpected || previous.relayPipelinePending)
      result.relayCheck = { gaps, generation: feed.generation || generation, complete: feed.ok && !held && !more,
        pipelinePending, unavailable: !feed.ok }
      if (expired && feed.code !== 'retention') {
        const warning = 'Historique du relais incomplet. Vérifiez la période sur la forge.'
        hookStatus = held || more || !feed.ok ? hookStatus + ' ' + warning : warning
      }
      if (unknown) {
        const warning = 'Visibilité d’anciens tickets inconnue. Vérifiez la période sur GitLab.'
        hookStatus = expired || held || more ? hookStatus + ' ' + warning : warning
      }
      for (const f of rule.families) {
        const pending = hookBacklog ? hookBacklog.waiting.some(row => row.family === f) : held
        if (!expired && !pending && feed.ok && !feed.hasMore && !(unknown && f === 'issues')) continue
        const info = result.coverage[f]
        if (info) result.coverage[f] = { status: info.status === 'active' ? 'partial' : info.status,
          reason: [info.reason, hookStatus].filter(Boolean).join(' · ') }
      }
    }
    if (!connectionCurrent()) suspend(CONNECTION_CHANGED)
    // Libérer en priorité une place dans une file pleine, mais uniquement
    // après confirmation du projet. Une seule remise au plus par sondage.
    if (verified && queued) {
      await deliverRepositoryBatch(ctx, entry, baseMs, connectionCurrent, allowed)
      if (!connectionCurrent()) suspend(CONNECTION_CHANGED)
      previous = entry.repositoryJournal
      if (previous.reservation) return
    }
    // La date de départ reste la borne basse du contrôle. La réception
    // et le délai de regroupement commencent une fois les réponses reçues.
    const collectedAt = new Date().toISOString()
    const journal = verified
      ? { ...repositoryBatch(previous, result, rule, collectedAt, hookSince, now), hookAfter, hookSince, hookStatus,
          ...(hookExpected ? { hookExpected } : {}), ...(hookRetry ? { hookRetry } : {}),
          ...(hookHeld?.length ? { hookHeld } : {}), ...(hookBacklog ? { hookBacklog } : {}) }
      : { ...previous, sources: undefined, accessSuspended: true, complete: false, coverage: result.coverage, requests: result.requests, hookStatus }
    if (!verified && previous.state?.projectId) {
      const pending = interruptedReads(journal, result)
      if (Object.keys(pending).length) journal.pendingInterruptions = pending
    }
    // Une cible non vérifiée interrompt la confirmation d’une disparition,
    // sans avancer les curseurs ni modifier le journal précédant la transaction.
    if (!verified && previous.state && (rule.families.includes('comments') || hasAccessScans(previous.state))) {
      journal.state = structuredClone(previous.state)
      if (rule.families.includes('comments')) invalidateCommentScans(journal.state)
      resetAccessScans(journal.state)
    }
    if (!commitJournal(entry, journal, { connectionCurrent, restrict: !verified })) {
      if (!connectionCurrent()) suspend(CONNECTION_CHANGED)
      return
    }
    entry.lastError = null
    entry.lastErrorAt = null
    entry.consecutiveFailures = 0
    entry.nextAt = result.retryAfterSec ? new Date(Date.now() + result.retryAfterSec * 1000).toISOString() : null
    if (entry.deferReason === 'ratelimit') {
      entry.deferReason = null
      entry.lastDeferred = null
    }
    const unavailable = Object.values(result.coverage).find(c => ['forbidden', 'unsupported'].includes(c.status))
    if (unavailable) setEntryError(entry, unavailable.reason || 'Accès à un flux indisponible.')
    noteEvent(entry, journal.complete ? 'observe' : 'partial', (journal.complete ? 'Vérification terminée' : 'Couverture partielle') +
      ' · ' + (verified ? result.events.filter(allowed).length : 0) + ' changement(s) reçu(s), ' + (journal.pending?.filter(allowed).length || 0) + ' en attente.')
    if (verified && !queued) {
      await deliverRepositoryBatch(ctx, entry, baseMs, connectionCurrent, allowed)
      if (!connectionCurrent()) suspend(CONNECTION_CHANGED)
    }
    // La liste peut être provisoirement masquée à la page suivante.
    // Ne pas conseiller de modifier les droits quand la forge impose un délai.
    if (result.retryAfterSec && !entry.needsReauth && !entry.lastError &&
        (result.projectRateLimited || limitedSources?.length)) {
      entry.deferReason = 'ratelimit'
      entry.lastDeferred = 'Quota de la forge atteint. Délai minimal de ' + result.retryAfterSec + ' s.'
    }
    // Armer seulement après validation du lot et de son curseur. Ne pas
    // restaurer cet accord depuis le disque après un changement de profil.
    if (probeReady) deps.onRelayReady?.(relayFingerprint(relay, connection))
  } catch (error) {
    setEntryError(entry, error)
    bumpFailure(entry, baseMs)
    noteEvent(entry, 'error', entry.lastError)
  }
}

// Les veilles de tickets et de contributions ont plusieurs transports.
// Valider la cible avant les requêtes de contenu et la reprise de la file.
async function verifyPollProject(entry, baseMs, brand, request = path => repositoryGet(entry, path)) {
  const provider = forgeName(entry)
  const refuse = reason => {
    entry.lastPoll = new Date().toISOString()
    setEntryError(entry, reason)
    bumpFailure(entry, baseMs)
    noteEvent(entry, 'error', entry.lastError)
    return false
  }
  if (instanceName(entry) && !brand?.gitlabHosts?.includes(instanceName(entry))) return refuse(GITLAB_HOST_NOT_ALLOWED)
  const path = provider === 'gitlab' ? 'projects/' + encodeURIComponent(entry.repo) : 'repos/' + entry.repo
  let response
  try { response = await request(path) } catch { return refuse(UNVERIFIED_PROJECT) }
  if (response?.ok === false || response?.status !== 200) {
    const wait = retryDelay(response || {}, Date.now())
    if (wait > 0) {
      deferForgePoll(entry, wait, 'Quota temporairement épuisé. Vérification du projet reportée.')
      return false
    }
    if ([401, 403].includes(response?.status)) entry.needsReauth = true
    return refuse(UNVERIFIED_PROJECT + (response?.status ? ' HTTP ' + response.status : ''))
  }
  const { projectId, error } = projectIdentity(response.data, provider, entry.repo, entry.projectId)
  if (error) return refuse(error)
  const id = Number(projectId)
  if (!Number.isSafeInteger(id)) return refuse(UNVERIFIED_PROJECT)
  const valid = w => sameGeneration(w, entry) && isEnabled(w) && w.ownerSessionId === entry.ownerSessionId
    && isDeepStrictEqual(w.forgeAccount, entry.forgeAccount)
  const rights = pollRights(entry, response.data)
  // Une ancienne veille peut avoir été créée hors ligne. Associer la première
  // identité vérifiable sous verrou, sans remplacer celle d'un acquittement.
  const saved = entry.projectId == null || !isDeepStrictEqual(rights, entry.forgeRights)
    ? writeState({}, { ackWatcher: { id: entry.id, settle(w) {
      return valid(w) && (w.projectId == null || String(w.projectId) === projectId)
        ? { ...w, projectId: id, forgeRights: rights } : null
    } } })
    : readState()
  const current = saved.watchers?.[entry.id]
  if (saved.writeError || !valid(current)) return refuse('Veille modifiée pendant la vérification du projet.')
  if (String(current.projectId) !== projectId) return refuse('Projet remplacé. Vérifier la connexion avant reprise.')
  entry.projectId = current.projectId
  entry.forgeRights = current.forgeRights
  const wait = retryDelay(response, Date.now())
  if (wait) {
    deferForgePoll(entry, wait, 'Quota temporairement épuisé. Lecture du contenu reportée.')
    return false
  }
  return true
}

function giteeWatchFailure(response, say) {
  const status = Number(response?.status)
  const local = [say`non-json body`, say('fr.liste_des_pull_requests_recue_doit'), say('fr.liste_des_commentaires_doit_etre_tableau')]
  if (local.includes(response?.error)) return response.error
  return 'Gitee' + (status ? ' (HTTP ' + status + ')' : '') + ' · ' + say('fr.connexion_gitee_impossible_reessayez_plus_tard')
}

async function pollWatcher(ctx, entry, baseMs, brand, deps = {}) {
  if (isRepository(entry)) return pollRepository(ctx, entry, baseMs, brand, deps)
  if (entry.activeHours && !inActiveHours(entry.activeHours)) {
    enterActiveHoursDefer(entry, msUntilActiveWindow(entry.activeHours), entry.activeHours, undefined, serverCopy(brand?.locale))
    noteEvent(entry, 'defer', entry.lastDeferred)
    return
  }
  if (['github', 'gitlab'].includes(forgeName(entry))) {
    if (instanceName(entry) && !brand?.gitlabHosts?.includes(instanceName(entry))) {
      return verifyPollProject(entry, baseMs, brand, deps.request)
    }
    const budget = { used: 0 }
    const reason = await checkWatcherAccount(entry, { accountRequest: deps.accountRequest, budget })
    if (reason === ACCOUNT_QUOTA) return deferForgePoll(entry, budget.wait, reason)
    if (reason) {
      entry.lastPoll = new Date().toISOString()
      entry.needsReauth = true
      setEntryError(entry, reason)
      bumpFailure(entry, baseMs)
      noteEvent(entry, 'error', entry.lastError)
      return
    }
    if (!await verifyPollProject(entry, baseMs, brand, deps.request)) return
  }
  const poll = isContribution(entry) ? pollPrOnce : pollOnce
  return poll(ctx, entry, baseMs, brand, deps)
}

async function pollOnce(ctx, entry, baseMs, brand = null, deps = {}) {
  if (isRepository(entry)) return pollRepository(ctx, entry, baseMs, brand, deps)
  const say = serverCopy(brand?.locale)
  if (entry.activeHours && !inActiveHours(entry.activeHours)) {
    const wait = msUntilActiveWindow(entry.activeHours)
    enterActiveHoursDefer(entry, wait, entry.activeHours, undefined, say)
    noteEvent(entry, 'defer', entry.lastDeferred)
    return
  }
  if (entry.provider === 'gitee') {
    const sinceIso = (() => {
      // #31 : le watermark est `lastConsumedAt` (avancé uniquement quand le lot est
      // complet), pas `lastPoll` — celui-ci est un horodatage de TENTATIVE (il avance
      // même sur échec/troncature, ce qui faisait glisser la fenêtre pendant une panne
      // et perdre les événements des premières minutes). Repli sur `lastPoll` pour les
      // veilles existantes (pas de lastConsumedAt — migration transparente).
      // onlyNewComments : pas de watermark (null) — première itération / reprise après
      // échec, l'ancienne updated_at doit revenir au candidat au cycle suivant.
      const base = (entry.filters && entry.filters.onlyNewComments ? null : (entry.lastConsumedAt || entry.lastPoll))
      if (!base) return ''
      const t = Date.parse(base)
      if (!Number.isFinite(t)) return ''
      return new Date(Math.max(0, t - 30 * 60 * 1000)).toISOString()
    })()
    const listed = await listGiteeItems({ repo: entry.repo, token: String(readSecrets().giteeToken || ''), perPage: 20, since: sinceIso, say })
    entry.lastPoll = new Date().toISOString()
    if (!listed.ok) {
      const status = Number(listed.status) || 0
      const rateLimited = status === 403 && /rate limit|too many/i.test(String(listed.error || ''))
      const kind = status === 401 || (status === 403 && !rateLimited) ? 'auth'
        : rateLimited || status === 429 ? 'ratelimit'
          : status === 404 ? 'notfound' : 'network'
      const hint = kind === 'auth' ? say('fr.jeton_gitee_invalide_acces_insuffisant_verifiez_2')
        : kind === 'ratelimit' ? say('fr.quota_gitee_atteint_nouvelle_tentative_prochain')
          : kind === 'notfound' ? say('fr.depot_gitee_introuvable_inaccessible_avec_jeton_3')
            : say('fr.connexion_gitee_impossible_2', 'réessayez plus tard')
      if (kind === 'ratelimit') {
        entry.nextAt = new Date(Date.now() + 60 * 1000).toISOString()
        entry.lastDeferred = say('fr.quota_gitee_atteint_nouvelle_tentative_dans')
        entry.deferReason = 'ratelimit'
        entry.lastError = null
        noteEvent(entry, 'ratelimit', entry.lastDeferred)
        return
      }
      setEntryError(entry, ('Gitee ' + (status || say('fr.echec_requete')) + hint).slice(0, 300))
      if (kind === 'auth') entry.needsReauth = true
      bumpFailure(entry, baseMs)
      return
    }
    if (listed.partial) noteEvent(entry, 'partial', say('fr.gitee_pas_renvoye_liste_lors_sondage', listed.partial === 'pulls' ? 'PR' : 'issue'))
    if (listed.truncated) {
      noteEvent(entry, 'partial', say('fr.page_gitee_est_pleine_prochain_sondage'))
      entry.lastDeferred = say('fr.liste_gitee_semble_incomplete_curseur_est')
      entry.deferReason = 'truncated'
      return
    }
    // #31 : lot complet (ok && !truncated) → le watermark consommé avance ici. En cas
    // d'échec ou de troncature ci-dessus il reste où il était : le prochain cycle relit
    // la même fenêtre (rattrapage) au lieu de la faire glisser vers l'avant.
    entry.lastConsumedAt = new Date().toISOString()
    const items = listed.items || []
    if (items.length === 0) {
      entry.lastError = null
      entry.needsReauth = false
      entry.consecutiveFailures = 0
      entry.nextAt = null
      entry.lastDeferred = say(UNCHANGED_TEXT_GITEE)
      entry.deferReason = 'unchanged'
      noteEvent(entry, 'unchanged', entry.lastDeferred)
      return
    }
    return pollWithItems(ctx, entry, baseMs, { status: 200, etag: null, body: JSON.stringify(items) }, brand)
  }

  const scan = issueScanFor(entry)
  if (entry.provider === 'gitlab') {
    // Une tentative ratée ou différée ne sert jamais de borne au cycle suivant.
    const check = entry.issueRecheck
    const from = check?.source === scan.source && check.until === entry.lastConsumedAt
      ? check.from : entry.lastConsumedAt
    const consumed = Date.parse(from || '')
    const since = !entry.filters?.onlyNewComments && Number.isFinite(consumed)
      ? new Date(Math.max(0, consumed - 30 * 60 * 1000)).toISOString() : ''
    // #30 : le jeton et l'instance suivent la veille (hôte déclaré → sonde dédiée).
    const result = await listGitlabItems({
      repo: entry.repo, token: gitlabTokenFor(entry.host), host: entry.host, perPage: 20,
      since, firstPage: scan.page, fetchImpl: deps.fetchImpl, say,
    })
    const listed = result.failure || result
    entry.lastPoll = new Date().toISOString()
    if (!listed.ok) {
      const status = Number(listed.status) || 0
      // Un refus 403 assorti d’un délai signale un quota sur cette instance.
      if (listed.code === 'ratelimit' || status === 429) {
        const wait = retryAfterMs(listed.retryAfter, { capMs: 86400_000 }) || 60_000
        entry.nextAt = scheduleNextPollIso(Date.now(), wait)
        entry.lastDeferred = wait === 60_000 ? say('fr.quota_gitlab_atteint_nouvelle_tentative_dans')
          : 'Quota GitLab atteint. Délai minimal de ' + Math.ceil(wait / 1000) + ' s.'
        entry.deferReason = 'ratelimit'
        entry.lastError = null
        entry.needsReauth = false
        noteEvent(entry, 'ratelimit', entry.lastDeferred)
        return
      }
      setEntryError(entry, listed.error || say('fr.echec_requete'))
      entry.needsReauth = status === 401 || status === 403
      bumpFailure(entry, baseMs)
      return
    }
    const onCollected = complete => finishIssueScan(entry, scan, listed.nextPage, complete, listed.lastPage)
    const items = listed.items || []
    if (items.length === 0) {
      entry.lastError = null
      entry.needsReauth = false
      entry.consecutiveFailures = 0
      entry.nextAt = null
      entry.lastDeferred = say(UNCHANGED_TEXT_GITLAB)
      entry.deferReason = 'unchanged'
      noteEvent(entry, 'unchanged', entry.lastDeferred)
      onCollected()
      return
    }
    return pollWithItems(ctx, entry, baseMs, { status: 200, etag: null, body: JSON.stringify(items) }, brand, { ...deps, onCollected })
  }

  // #27 : per_page=100 (plafond de l'endpoint) — avec per_page=20 sans pagination,
  // une rafale > 20 (ou des PR intercalées qui consomment les emplacements) rendait
  // les issues au-delà de la page 1 invisibles jusqu'à ce que la rafale retombe.
  const GH_ISSUES_PER_PAGE = 100
  const GH_ISSUES_MAX_PAGES = 3
  const ghRun = deps.ghRun || run
  const issuesQuery = `repos/${entry.repo}/issues?state=all&sort=updated&direction=desc&per_page=${GH_ISSUES_PER_PAGE}`
  const args = ['api', '--include', issuesQuery + (scan.page > 1 ? '&page=' + scan.page : '')]
  if (scan.page === 1 && entry.etag) args.push('-H', 'If-None-Match: ' + entry.etag)
  const res = await ghRun('gh', args, { timeoutMs: 45000, env: ghEnv() })
  entry.lastPoll = new Date().toISOString()
  if (res.code !== 0) {
    if (absorbGhTimeout(entry, res, say)) return
    if (/HTTP 304|304 Not Modified|not modified/i.test(String(res.stderr || '') + String(res.stdout || ''))) {
      settleNotModified(entry, undefined, say)
      return
    }
    const detail = githubFailureText([res.stderr, res.stdout].filter(Boolean).join('\n'), say)
    const classified = classifyGhError(detail, say)
    const failure = parseGhInclude(res.stdout)
    const wait = retryAfterMs(failure.retryAfter, { capMs: 86400_000 }) || (failure.status === 429 || classified.kind === 'ratelimit' ? 60 * 1000 : 0)
    if (wait > 0) {
      entry.nextAt = scheduleNextPollIso(Date.now(), wait)
      entry.lastDeferred = say('fr.quota_github_atteint_nouvelle_tentative_dans', Math.round(wait / 1000))
      entry.deferReason = 'ratelimit'
      noteEvent(entry, 'ratelimit', entry.lastDeferred)
      entry.lastError = null
      entry.needsReauth = false
      return
    }
    setEntryError(entry, detail)
    bumpFailure(entry, baseMs)
    if (classified.kind === 'auth') entry.needsReauth = true
    if (classified.kind === 'other') noteEvent(entry, 'other', entry.lastError.slice(0, 120))
    const permanent = permanentBackoffMs(classified.kind, baseMs)
    if (permanent > 0) {
      entry.nextAt = new Date(Date.now() + permanent).toISOString()
      entry.deferReason = classified.kind
    }
    return
  }
  const parsed = parseGhInclude(res.stdout)
  if (parsed.pollInterval && parsed.pollInterval * 1000 > baseMs) {
    entry.minIntervalSec = parsed.pollInterval
  } else if (entry.minIntervalSec && (!parsed.pollInterval || parsed.pollInterval * 1000 <= baseMs)) {
    entry.minIntervalSec = null
  }
  const throttle = throttleDelayMs({ remaining: parsed.remaining, resetAt: parsed.resetAt })
  if (throttle > 0) {
    entry.nextAt = new Date(Date.now() + throttle).toISOString()
    const quotaText = quotaDeferText(parsed.remaining, throttle, undefined, say)
    entry.lastDeferred = quotaText.text
    entry.deferReason = quotaText.reason
    entry.lastError = null
    entry.needsReauth = false
    return
  }
  if (parsed.status === 204) {
    entry.lastError = null
    entry.needsReauth = false
    entry.consecutiveFailures = 0
    entry.nextAt = null
    entry.lastDeferred = say('fr.aucun_contenu_http_204')
    entry.deferReason = 'unchanged'
    noteEvent(entry, 'unchanged', entry.lastDeferred)
    return
  }
  if (parsed.status === 304) {
    settleNotModified(entry, undefined, say)
    return
  }
  entry.lastFreshAt = new Date().toISOString()
  // Un ETag ne décrit que sa page. Ne jamais l'appliquer à une autre page
  // ni masquer une tranche restant à lire derrière une réponse 304.
  if (scan.page > 1 || parsed.nextPage) delete entry.etag
  const paginated = await paginateGhIssues({
    firstParsed: parsed,
    firstPage: scan.page,
    maxPages: GH_ISSUES_MAX_PAGES,
    runPage: async (n) => {
      const pageRes = await ghRun('gh', ['api', '--include', issuesQuery + '&page=' + n], { timeoutMs: 45000, env: ghEnv() })
      if (pageRes.code !== 0 && parseGhInclude(pageRes.stdout).status < 400) throw new Error('Échec de la page ' + n)
      return pageRes.stdout
    },
  })
  if (paginated.failure) {
    const failure = paginated.failure
    const wait = retryAfterMs(failure.retryAfter, { capMs: 86400_000 }) || (failure.status === 429 ? 60_000 : 0)
    const throttle = throttleDelayMs(failure)
    if (wait || throttle) {
      entry.nextAt = scheduleNextPollIso(Date.now(), Math.max(wait, throttle))
      const quota = quotaDeferText(failure.remaining, throttle, undefined, say)
      entry.deferReason = wait ? 'ratelimit' : quota.reason
      entry.lastDeferred = wait ? say('fr.quota_github_atteint_nouvelle_tentative_dans', Math.round(wait / 1000)) : quota.text
      entry.lastError = null
      noteEvent(entry, entry.deferReason, entry.lastDeferred)
      return
    }
    setEntryError(entry, 'Page GitHub ' + (scan.page + paginated.pages) + ' illisible. Reprise à la page ' + scan.page + '.')
    if (failure.status === 401 || failure.status === 403) entry.needsReauth = true
    bumpFailure(entry, baseMs)
    return
  }
  const etag = scan.page === 1 && !parsed.nextPage ? parsed.etag : null
  const onCollected = complete => finishIssueScan(entry, scan, paginated.nextPage, complete)
  return pollWithItems(ctx, entry, baseMs, { ...parsed, etag, body: paginated.body }, brand, { ...deps, onCollected })
}

/** Après lecture, appliquer les filtres et décider de la livraison avant de faire progresser le curseur. */
function applyV2(entry, next) {
  return Object.assign(entry, next)
}

/** Calculer la position effective de l’observation. */
function prRowCursor(row) {
  if (!row || typeof row !== 'object') return undefined
  return (row.handled && row.handled.cursor) ?? (row.delivered && row.delivered.cursor) ?? row.cursor
}

/** Conserver l’ensemble des auteurs nécessaires à la décision.
 * #33 : ensemble d'auteurs d'approbateurs déjà vus pour une MR GitLab (ligne obs).
 * Absent (watcher créé avant le correctif, canal en échec, ou ligne neuve) → ensemble
 * vide : les approbateurs courants sont alors traités comme nouveaux — même prise que
 * dans le callback de livraison réussie (critère d'acceptation #3).
 * Référence #33. */
function approverKeysOfRow(row) {
  return row && Array.isArray(row.approverSet)
    ? row.approverSet.filter((key) => typeof key === 'string' && key !== '')
    : []
}

/** Suivre séparément commentaires, revues et révision de tête. */
function prSeenState(entry, row, number) {
  const projected = entry.seenComments && typeof entry.seenComments === 'object'
    ? entry.seenComments[number]
    : undefined
  if (row && row.legacy) {
    return { commentId: Number(projected) || 0, reviewId: 0, headOid: '' }
  }
  const raw = row ? prRowCursor(row) : projected
  const parsed = parsePrCursor(raw)
  if (parsed.commentId === 0 && raw !== undefined && raw !== null
    && !String(raw).startsWith(PR_CURSOR_PREFIX)) {
    return { ...parsed, commentId: Number(projected) || 0 }
  }
  return parsed
}

/** Migrer les anciennes positions numériques comme identifiants de commentaires, sans inventer de revue. */
function needsPrCursorMigration(row) {
  if (!row || row.legacy) return false
  const raw = prRowCursor(row)
  if (typeof raw === 'number') return true
  return typeof raw === 'string' && raw.length > 0 && !raw.startsWith(PR_CURSOR_PREFIX)
}

function latestReviewId(reviews) {
  let max = 0
  for (const review of Array.isArray(reviews) ? reviews : []) {
    const id = Number(review && review.id)
    if (Number.isFinite(id) && id > max) max = id
  }
  return max
}

function syncPrCommentsProjection(entry, openNumbers = null) {
  const allowed = openNumbers ? new Set(openNumbers.map(String)) : null
  const previous = entry.seenComments && typeof entry.seenComments === 'object' ? entry.seenComments : {}
  const out = {}
  for (const [key, row] of Object.entries(entry.obs || {})) {
    if (!key.startsWith('pr:')) continue
    const number = key.slice(3).split('/')[0]
    if (allowed && !allowed.has(number)) continue
    const cursor = parsePrCursor(prRowCursor(row)).commentId
    if (Number.isFinite(cursor) && cursor > 0) out[number] = Math.max(Number(out[number]) || 0, cursor)
  }
  for (const [number, value] of Object.entries(previous)) {
    if (allowed && !allowed.has(number)) continue
    if (out[number] === undefined) out[number] = Number(value) || 0
  }
  entry.seenComments = out
}

// Seules les preuves construites pendant la lecture courante décident de la
// reprise. Ne pas accepter un indicateur d’acteur transmis dans le ticket.
const replyEvidence = new WeakMap()
const commentChannels = new WeakMap()
const commentCursor = channels => 'c:' + createHash('sha256').update(JSON.stringify(channels)).digest('hex').slice(0, 20)
const automated = comment => comment?.bot === true ||
  /\[bot\]$|^bot$|(?:^|[-_])bot$/i.test(String(comment?.login || ''))

// Retrouver la fin de la conversation sans prendre la première page GitHub
// pour la dernière. Deux lectures au plus, y compris à cheval sur deux pages.
async function recentReplies(entry, item, needed, request) {
  const count = item.comments
  if (!Number.isSafeInteger(count) || count < 1 || !/^[1-9]\d*$/.test(String(item.number))) return null
  const gl = entry.provider === 'gitlab'
  const root = gl ? 'projects/' + encodeURIComponent(entry.repo) : 'repos/' + entry.repo
  const path = root + '/issues/' + item.number + (gl ? '/notes' : '/comments')
  const rows = []
  const last = Math.ceil(count / 100)
  for (let offset = 0; offset < 2 && rows.length < needed; offset++) {
    const page = gl ? 1 + offset : last - offset
    const order = gl ? '&sort=desc&order_by=created_at&activity_filter=only_comments' : ''
    const result = await request(path + '?per_page=100&page=' + page + order)
    if (result?.status !== 200 || result.ok === false || !Array.isArray(result.data)) return null
    const batch = gl ? result.data.filter(n => n?.system !== true) : [...result.data].reverse()
    const expected = Math.min(100, count - (page - 1) * 100)
    if (batch.length !== expected || !batch.length) return null
    for (const n of batch) {
      const account = gl ? n?.author : n?.user
      const login = gl ? account?.username : account?.login
      const at = validCommentTime(n?.created_at)
      if (!at || !Number.isSafeInteger(n?.id) || n.id < 1 || typeof login !== 'string' || !login.trim()) return null
      if (rows.length && (Date.parse(at) > Date.parse(rows.at(-1).at) || (!gl && n.id >= rows.at(-1).id))) return null
      rows.push({ login, at, id: n.id, bot: account.bot === true || account.type === 'Bot' })
    }
  }
  if (rows.length < needed || new Set(rows.map(n => n.id)).size !== rows.length) return null
  const newest = rows[0], info = item.lastComment
  if (newest.login.toLowerCase() !== info.login?.toLowerCase() || Date.parse(newest.at) !== Date.parse(info.at)) return null
  return rows
}

// Les deux types d’empreintes ne sont pas interchangeables. Pour une
// conversation, reconstituer la position du canal avant chaque ajout en
// conservant le canal des revues. Pour le ticket, garder ses métadonnées.
async function replyChange(entry, item, anchor, ackLabel, deps, ticket) {
  const count = item.comments
  const channels = commentChannels.get(item)
  if (!Number.isSafeInteger(count) || count < 1) return { update: true }
  let added = 0
  let renamed = false
  if (!channels) {
    if (!anchor.startsWith('h:')) return { update: true }
    // Le titre local est déjà masqué. Il sert seulement si le remplacement
    // retrouve exactement l’empreinte de la version examinée.
    const before = ticket?.title && ticket.title !== item.title ? { ...item, title: ticket.title } : null
    const limit = Math.min(100, count)
    for (let n = 0; n <= limit; n++) {
      if (before && issueCursor({ ...before, comments: count - n }, { ackLabel }) === anchor) {
        renamed = true
        added = n
        break
      }
      if (n && issueCursor({ ...item, comments: count - n }, { ackLabel }) === anchor) {
        added = n
        break
      }
    }
    if (!added) return { update: true }
    if (!item.lastComment?.self) return { latest: true }
    if (added === 1) return renamed ? { update: true } : { silent: true }
  }
  const read = deps.commentPage || (path => repositoryGet(entry, path))
  const notes = await recentReplies(entry, item, added || Math.min(count, 100), read)
  if (!notes) return null
  if (channels) {
    if (channels[0].count !== count || Date.parse(channels[0].at) !== Date.parse(notes[0].at)) return null
    for (let n = 1; n <= Math.min(notes.length, 100); n++) {
      if (n < count && !notes[n]) break
      const previous = [{ at: notes[n]?.at || null, count: count - n }, ...channels.slice(1)]
      if (commentCursor(previous) === anchor) { added = n; break }
    }
    if (!added) return { update: true }
  }
  const others = notes.slice(0, added).filter(row => row.login.toLowerCase() !== notes[0].login.toLowerCase())
  const human = others.find(row => !automated(row))
  if (human) return { human }
  if (renamed) return { update: true }
  const trusted = new Set((entry.filters?.trustedBots || []).map(x => String(x).replace(/^@/, '').toLowerCase()))
  if (others.some(row => entry.filters?.skipBots === false || trusted.has(row.login.toLowerCase()))) return { update: true }
  return { silent: true }
}

/** Une intervention propre après traitement ne suffit pas pour masquer une nouvelle contribution d’un tiers.
 * Référence #85. */
async function suppressSelfEchoCursors(entry, items, ackLabel, deps = {}) {
  if (!Array.isArray(items) || items.length === 0) return
  const checkCommentDelta = ['github', 'gitlab'].includes(forgeName(entry))
  const state = checkCommentDelta || entry.executionMode === 'worker' ? readState() : null
  let receipts
  const deferred = new Set()
  const pending = []
  for (const item of items) {
    const key = issueKey(item)
    const row = entry.obs && entry.obs[key]
    if (!row || row.legacy) continue
    /** Conserver les événements dont la remise précédente n’est pas confirmée. */
    if (row.undelivered) continue
    const handled = row.handled
    const delivered = row.delivered
    const handledCursor = handled && typeof handled.cursor === 'string' && handled.cursor ? handled.cursor : null
    const deliveredCursor = delivered && typeof delivered.cursor === 'string' && delivered.cursor ? delivered.cursor : null
    /** Comparer avec la dernière position connue. Une référence absente ne permet pas de déduire une activité nouvelle. */
    const useHandled = handledCursor && (!deliveredCursor || Number(handled.round || 0) >= Number(delivered.round || 0))
    let anchor = useHandled ? handledCursor : deliveredCursor
    if (!anchor) continue
    if (commentChannels.has(item) && useHandled && handled.ackSource?.startsWith?.('c:')) anchor = handled.ackSource
    const cursor = item.__v2Cursor || issueCursor(item, { ackLabel })
    if (cursor === anchor) {
      if (useHandled ? cursor !== handledCursor : delivered?.notice === true) item.__v2SelfEcho = true
      else if (!useHandled && entry.executionMode === 'worker') {
        // Le délai de rappel ne rend pas une remise confirmée à nouveau
        // disponible. Ne jamais déduire la livraison d’une simple mise en file.
        const ticket = state.tickets?.['ticket:' + threadFor(entry, item.number)]
        if (ticket && ticketBelongsToSession(state, ticket, entry.sessionId)) {
          receipts ??= new Map(modularOutboxRows(state)
            .filter(msg => msg.status === 'sent' && msg.channel?.type === 'worker')
            .map(msg => [msg.id, msg]))
          const sent = receipts.get(workerDeliveryId(ticket, { ...item, cursor }))
          if (sent?.ticketId === ticket.id && sent.channel.assignmentId === ticket.assignmentId) item.__v2SelfEcho = true
        }
      }
      continue
    }
    const completed = state && completedThread(state, entry, item)
    pending.push({ item, anchor, handledCursor: useHandled ? handledCursor : null, completed })
  }
  if (pending.length === 0) return
  const fetchLast = typeof deps.fetchLastComments === 'function' ? deps.fetchLastComments : fetchLastComments
  /** Grouper les recherches de positions pour limiter les appels à la forge. */
  const CHUNK = 10
  for (let offset = 0; offset < pending.length; offset += CHUNK) {
    const chunk = pending.slice(offset, offset + CHUNK)
    try {
      await fetchLast(entry.repo, chunk.map((one) => one.item), chunk.length, {
        provider: entry.provider,
        // #30 : le jeton et l'instance suivent la veille.
        host: entry.host,
        token: entry.provider === 'gitee' ? String(readSecrets().giteeToken || '')
          : entry.provider === 'gitlab' ? gitlabTokenFor(entry.host) : '',
      })
    } catch {   }
  }
  await probeCommentBatches(pending, async one => {
    const info = one.item.lastComment
    const closedIssue = one.completed && !commentChannels.has(one.item)
    if (!info?.self && !closedIssue) return
    if (checkCommentDelta) {
      let reason
      try {
        reason = await replyChange(entry, one.item, one.anchor, ackLabel, deps, one.completed?.ticket)
      } catch {}
      if (reason?.latest) {
        if (info?.login && !automated(info)) reason = { human: info }
        else if (info?.login && filterReason({ user: { login: info.login, type: 'Bot' } }, {
          skipBots: entry.filters?.skipBots !== false, trustedBots: entry.filters?.trustedBots,
        }) === 'robot') reason = { silent: true }
        else reason = { update: true }
      }
      if (!reason) {
        deferred.add(one.item)
        return
      }
      if (!reason.silent) {
        replyEvidence.set(one.item, { ...reason, assignmentId: one.completed?.assignment.id })
        return
      }
    }
    /** Distinguer le dernier traitement d’une simple observation afin de ne pas perdre de réponse. */
    if (one.handledCursor) {
      one.item.__v2Cursor = one.handledCursor
      return
    }
    one.item.__v2SelfEcho = true
    entry.filterCounts = countReasons(entry.filterCounts, 'propre commentaire')
    entry.filteredLog = pushFiltered(entry.filteredLog, {
      at: entry.lastPoll, number: one.item.number, title: String(one.item.title || '').slice(0, 80), reason: 'propre commentaire',
    })
  })
  return deferred
}

function prepareV2Poll(entry, items, ackLabel, { allowRetry = true } = {}) {
  for (const item of items) {
    const key = issueKey(item)
    const row = entry.obs && entry.obs[key]
    const cursor = item.__v2Cursor || issueCursor(item, { ackLabel })
    if (row && row.legacy) {
      const seenAt = Date.parse(String(entry.seen && entry.seen[item.number] || ''))
      const itemAt = Date.parse(String(item.updated_at || ''))
      const changedAfterSeen = Number.isFinite(seenAt) && Number.isFinite(itemAt) && itemAt > seenAt
      applyV2(entry, observeV2(entry, key, cursor, { round: entry.round + 1 }))
      if (changedAfterSeen) {
        entry.obs = { ...entry.obs, [key]: { ...entry.obs[key], undelivered: true } }
      }
    } else if (!row && entry.v1Migrated && entry.cursor) {
      const floor = Date.parse(String(entry.cursor))
      const itemAt = Date.parse(String(item.updated_at || ''))
      if (Number.isFinite(floor) && Number.isFinite(itemAt) && itemAt <= floor) {
        applyV2(entry, observeV2(entry, key, cursor, { round: entry.round + 1 }))
      }
    }
  }
  entry.v1Migrated = false
  const records = items.map((item) => ({
    key: issueKey(item),
    cursor: item.__v2Cursor || issueCursor(item, { ackLabel }),
    selfEcho: item.__v2SelfEcho === true,
    item,
  }))
  const decision = decideWatermark({
    items: records,
    obs: entry.obs,
    now: Date.now(),
    cooldownMs: Number(entry.cooldownMs) || DEFAULT_COOLDOWN_MS,
    batchLimit: Math.max(1, Number(entry.batchLimit) || 5),
    wakeTimes: entry.wakeTimes,
    maxWakesPerHour: entry.maxWakesPerHour,
  })
  const candidates = allowRetry ? decision.candidates : decision.fresh
  return { records, decision, fresh: candidates.map((record) => record.item) }
}

function commitV2Listed(entry, prepared, listed) {
  if (!prepared) return
  const selected = new Set(listed)
  const records = prepared.records.filter((record) => selected.has(record.item))
  const settled = commitDeliveryReceipt({
    state: entry,
    listed: records,
    receipt: { ok: true, deliveredKeys: records.map((record) => record.key) },
  })
  for (const record of records) {
    const delivered = settled.state.obs?.[record.key]?.delivered
    if (delivered?.cursor === record.cursor && replyEvidence.get(record.item)?.update &&
        replyEvidence.get(record.item)?.assignmentId) delivered.notice = true
  }
  applyV2(entry, settled.state)
}

/** Expliquer une disparition de la session sans réaffecter automatiquement sa veille. */
// Une seule reprise par contexte et par session, même si plusieurs dépôts ont changé.
// Ne jamais créer une autre session à la place du destinataire attendu.
const pendingResumes = new WeakMap()

async function resumeSession(ctx, sessionId) {
  const controller = optionalHostService(ctx, 'sessionController')
  if (typeof controller?.resolveAgent !== 'function') return { reason: 'la reprise automatique est indisponible sur cet hôte' }
  const pending = pendingResumes.get(ctx) || new Map()
  pendingResumes.set(ctx, pending)
  if (!pending.has(sessionId)) {
    const task = withTimeout(Promise.resolve().then(() => controller.resolveAgent(sessionId)),
      OBSERVE_BUDGET_MS, 'sessionController.resolveAgent')
      .then(result => {
        if (result.__timedOut) return { reason: 'DSH n’a pas répondu dans le délai prévu' }
        const error = result.error || result.value?.error
        if (error) {
          // Un message brut de l’hôte peut contenir des chemins ou des identifiants privés.
          if (/archiv/i.test(String(error.code || '') + ' ' + String(error.message || ''))) return { reason: 'la session est archivée' }
          if (error.code === 'session/not-found') return { reason: 'DSH ne retrouve plus la session' }
          return { reason: 'DSH a refusé la reprise' }
        }
        const agent = result.value?.agent
        if ((agent?.id || agent?.session?.id) !== sessionId) return { reason: 'DSH n’a pas confirmé le destinataire' }
        return { agent }
      }).finally(() => pending.delete(sessionId))
    pending.set(sessionId, task)
  }
  return pending.get(sessionId)
}

async function sessionForPoll(ctx, entry, baseMs, say, { deliver = true } = {}) {
  const presence = await sessionPresence(ctx, entry.sessionId)
  if (presence.state === 'absent') {
    const verdict = sessionMissingVerdict({ missingSince: entry.sessionMissingSince })
    if (verdict.justNow) entry.sessionMissingSince = verdict.startedAt
    if (verdict.grace) {
      entry.lastDeferred = say('fr.session_demarre_peut_etre_encore_une', verdict.waitMin)
    } else {
      const goneMin = verdict.waitedMin
      const stopped = goneMin >= 60 ? autoStopMissingSession(entry, goneMin) : { changed: false }
      setEntryError(entry, say('fr.session_introuvable_depuis_min', goneMin, sessionGoneHint(goneMin, stopped.changed, say)), 'session-missing')
      bumpFailure(entry, baseMs)
    }
    return null
  }
  entry.sessionMissingSince = null
  if (presence.agent) return { agent: presence.agent, resumed: false }
  if (presence.state === 'unavailable') {
    entry.deferReason = 'agents-unavailable'
    entry.lastDeferred = 'Le service des sessions DSH est inaccessible. Si le problème persiste, rechargez DSH.'
    return null
  }
  if (presence.state === 'unknown' || presence.state === 'uncertain') {
    entry.deferReason = 'session-unknown'
    entry.lastDeferred = 'Impossible de confirmer la présence de la session. Nouvelle vérification au prochain sondage.'
    return null
  }
  if (presence.state === 'migration' || /^worker-/i.test(entry.sessionId)) {
    entry.deferReason = 'session-on-disk'
    entry.lastDeferred = 'Ouvrez la session dans DSH pour vérifier son état avant la prochaine notification.'
    return null
  }
  if (!deliver) {
    entry.deferReason = 'session-on-disk'
    entry.lastDeferred = 'La session est conservée sur disque. DSH tentera de la reprendre à la prochaine notification.'
    return null
  }
  const { agent, reason } = await resumeSession(ctx, entry.sessionId)
  if (!agent) {
    entry.deferReason = 'session-on-disk'
    entry.lastDeferred = 'Session conservée sur disque. Échec de la reprise automatique, ' + reason + '. Nouvelle tentative au prochain sondage.'
    return null
  }
  // Une pause ou une suppression a pu intervenir pendant la reprise asynchrone.
  const current = readState().watchers?.[entry.id]
  if (!sameGeneration(current, entry) || !isEnabled(current) || current.sessionId !== entry.sessionId) {
    entry.lastDeferred = say('fr.veille_ete_suspendue_supprimee_pendant_sondage')
    return null
  }
  entry.lastDeferred = null
  entry.deferReason = null
  entry.sessionRecoveredAt = new Date().toISOString()
  noteEvent(entry, 'session-recovered', 'DSH a repris la session enregistrée pour recevoir la notification.')
  return { agent, resumed: true }
}

function sessionGoneHint(goneMin, autoStopped, say = serverCopy()) {
  if (goneMin >= 60) {
    return autoStopped
      ? say('fr.session_ete_archivee_supprimee_veille_ete')
      : say('fr.session_ete_archivee_supprimee_desactivation_automatique')
  }
  return say('fr.hote_vient_redemarrer_attendez_que_session')
}

/**
 * #94 : retirer du lot les threads dont le Ticket a été **arrêté à la main**.
 *
 * Le routage de la salle de thread ignore déjà ces événements —
 * `lib/rooms/thread-subscription.js` : subscription active + `ticketStatus ===
 * 'ended'` + `endReason === 'human-stop'`, sans reprise explicite ⇒ disposition
 * `ignore` / raison `human-stop`. Mais ce routage ne tourne que dans
 * `recordRuntimeDelivery`, appelé par `settleWakeResult` **après** que
 * `pollWithItems` a composé puis envoyé le réveil inline : la salle décide donc
 * trop tard et la session est réveillée pour un ticket que l'opérateur vient de
 * mettre de côté.
 *
 * Même condition, lue une fois par cycle, pour filtrer le lot **avant** la
 * composition. Une reprise explicite (`POST /tickets` avec `action=resume`)
 * repasse le Ticket hors de `ended` et resynchronise la subscription : le thread
 * redevient éligible tout seul, sans état à migrer.
 *
 * Les deux formes de `state.subscriptions` sont acceptées (carte imbriquée
 * `{ subscriptions }` après migration, carte plate avant) — c'est exactement la
 * lecture que fait `routeThreadEvent` via `asState()`.
 */
function filterHumanStoppedThreads(state, entry, items) {
  const subscriptions = state && state.subscriptions
  const rows = subscriptions && subscriptions.subscriptions !== undefined ? subscriptions.subscriptions : subscriptions
  if (!rows || typeof rows !== 'object') return items
  const stopped = new Set()
  for (const [threadKey, row] of Object.entries(rows)) {
    if (row && row.active === true && row.ticketStatus === 'ended' && row.endReason === 'human-stop') stopped.add(threadKey)
  }
  if (stopped.size === 0) return items
  return items.filter((item) => {
    try {
      return !stopped.has(threadFor(entry, item.number))
    } catch {
      // Numéro ou dépôt illisible : on ne bloque jamais un cycle là-dessus,
      // la décision de routage rejouée après envoi reste la dernière parole.
      return true
    }
  })
}

async function pollWithItems(ctx, entry, baseMs, parsed, brand = null, deps = {}) {
  const say = serverCopy(brand?.locale)
  Object.assign(entry, migrateV1Watermark(entry))
  /** Relire les observations enregistrées avant la décision. Un acquittement concurrent peut rendre ce lot caduc.
   * Référence #11, #11. */
  const diskNow = (() => {
    try { return (readState().watchers || {})[entry.id] || null } catch { return null }
  })()
  if (diskNow) {
    const synced = mergeWatermarkStates(migrateV1Watermark(entry), migrateV1Watermark(diskNow))
    /** Une remise incertaine exige une reprise contrôlée, même si la position a été observée. */
    for (const [key, row] of Object.entries(entry.obs || {})) {
      if (row && row.undelivered && synced.obs[key] && !synced.obs[key].undelivered) {
        synced.obs[key] = { ...synced.obs[key], undelivered: true }
      }
    }
    entry.obs = synced.obs
    entry.round = Math.max(Number(entry.round) || 0, Number(synced.round) || 0)
  }
  const wakeFn = typeof deps.wake === 'function' ? deps.wake : wakeMerged
  const pendingEtag = parsed.etag
  let commentProbeFailed = false
  const commitEtag = () => { if (pendingEtag) entry.etag = pendingEtag }
  const commitCollected = (complete = true) => {
    if (commentProbeFailed) {
      delete entry.etag
      deps.onCollected?.(false)
      return
    }
    if (!complete) return
    commitEtag()
    deps.onCollected?.(true)
  }
  let items
  try {
    items = JSON.parse(parsed.body)
  } catch {
    const authText = await ghAuthStatusText()
    const diag = diagnoseBadBody({ bodyText: parsed.body, authStatusText: authText, say })
    if (diag && diag.kind === 'auth') entry.needsReauth = true
    setEntryError(entry, say('fr.nouvelle_tentative_automatique_apres_delai', diag ? diag.hint : say('fr.reponse_contient_json_invalide_lancez_watch')))
    bumpFailure(entry, baseMs)
    if (diag && diag.kind === 'auth') {
      const wait = permanentBackoffMs('auth', baseMs)
      if (wait > 0) entry.nextAt = new Date(Date.now() + wait).toISOString()
    }
    return
  }
  if (!Array.isArray(items)) { setEntryError(entry, say('fr.reponse_doit_etre_tableau_une_nouvelle')); bumpFailure(entry, baseMs); return }

  entry.lastError = null
  entry.needsReauth = false
  entry.consecutiveFailures = 0
  entry.nextAt = null
  const ackLabel = entry.ackLabel || defaultAckLabel(entry.provider, brand && brand.defaultAckLabels)
  let considered = []
  entry.filterCounts = {}
  // Le classement par mise à jour peut déplacer un ticket entre deux pages.
  // Garder sa première occurrence, la liste étant triée par date décroissante.
  const processed = new Set()
  for (const item of items) {
    if (processed.has(String(item.number))) continue
    processed.add(String(item.number))
    // Les positions et l’identité de l’auteur viennent des sondes locales.
    delete item.__v2SelfEcho
    delete item.__v2Cursor
    if (entry.obs?.[issueKey(item)]) delete item.lastComment
    if (hasAckLabel(item, ackLabel)) {
      entry.filteredLog = pushFiltered(entry.filteredLog, { at: entry.lastPoll, number: item.number, title: String(item.title || '').slice(0, 80), reason: 'déjà traité' })
      entry.filterCounts = countReasons(entry.filterCounts, 'déjà traité')
      //
      // Référence #14.
      const ackKey = issueKey(item)
      if (!entry.obs || !entry.obs[ackKey]) {
        applyV2(entry, observeV2(entry, ackKey, item.__v2Cursor || issueCursor(item, { ackLabel }), {
          round: entry.round + 1,
        }))
        continue
      }
    }
    const reason = filterReason(item, entry.filters)
    if (reason) {
      entry.filterCounts = countReasons(entry.filterCounts, reason)
      entry.filteredLog = pushFiltered(entry.filteredLog, { at: entry.lastPoll, number: item.number, title: String(item.title || '').slice(0, 80), reason })
      continue
    }
    considered.push(item)
  }
  if (entry.filters && entry.filters.onlyNewComments === true && considered.length > 0) {
    const commentTimes = await collectCommentTimes(entry, considered, deps)
    const withNewComments = []
    for (const item of considered) {
      const key = String(item.number)
      const result = commentTimes.get(key) || { ok: false, at: null }
      if (!result.ok) {
        commentProbeFailed = true
        entry.filterCounts = countReasons(entry.filterCounts, 'lecture des commentaires en échec')
        entry.filteredLog = pushFiltered(entry.filteredLog, { at: entry.lastPoll, number: item.number, title: String(item.title || '').slice(0, 80), reason: 'lecture des commentaires en échec' })
        continue
      }
      if (!result.at) {
        entry.filterCounts = countReasons(entry.filterCounts, 'aucun nouveau commentaire')
        entry.filteredLog = pushFiltered(entry.filteredLog, { at: entry.lastPoll, number: item.number, title: String(item.title || '').slice(0, 80), reason: 'aucun nouveau commentaire' })
        continue
      }
      const channels = result.channels || [{ at: result.at, count: result.count ?? item.comments ?? null }]
      const discussion = { ...item, updated_at: result.at, __v2Cursor: commentCursor(channels) }
      commentChannels.set(discussion, channels)
      withNewComments.push(discussion)
    }
    considered = withNewComments
  }
  if (entry.provider === 'gitee' || entry.provider === 'gitlab') {
    entry.lastStates = markGiteeReopened(items, entry.lastStates || {})
  }
  const reopened = items.find((item) => (item.state_reason || '') === 'reopened')
  if (reopened) entry.lastReopened = reopened.number
  else if (entry.lastReopened && !items.some((item) => String(item.number) === String(entry.lastReopened))) {
    entry.lastReopened = null
  }
  // Filtrer l’auto-écho avant de comparer les curseurs, sans masquer les changements indépendants.
  const uncertain = await suppressSelfEchoCursors(entry, considered, ackLabel, deps)
  if (uncertain?.size) {
    commentProbeFailed = true
    considered = considered.filter(item => !uncertain.has(item))
    entry.lastDeferred = 'Liste des commentaires incomplète. Nouvelle vérification au prochain sondage.'
    entry.deferReason = 'comments-incomplete'
    noteEvent(entry, 'partial', entry.lastDeferred)
  }
  const v2Prepared = prepareV2Poll(entry, considered, ackLabel, {
    allowRetry: !(entry.filters && entry.filters.onlyNewComments),
  })
  /**
   * #95 : attacher le curseur sémantique à chaque item **avant** toute livraison.
   *
   * `recordRuntimeDelivery` privilégie déjà `item.cursor` pour l'identité
   * d'événement, mais aucun code ne l'assignait sur les items API : deux versions
   * d'une issue partageant le même `updated_at` (titre ou étiquettes différents,
   * description identique) portaient la MÊME identité → la seconde était dédupliquée
   * par `seenEvents`, l'id outbox (dérivé de `updated_at` + corps) retombait sur
   * `duplicate`, et le worker ne recevait que la première version. Poser le curseur
   * ici aligne les deux identités (événement + livraison) sur la clé qui distingue
   * déjà les deux versions côté décision de watermark.
   */
  for (const record of v2Prepared.records) record.item.cursor = record.cursor
  const preparedFresh = v2Prepared.fresh
  /** Évaluer l’arrêt sur l’état courant de la surveillance.
   * #94 : **évaluer l'arrêt avant de composer le réveil.**
   * `fresh` alimente tout le reste du cycle : `splitBatch` (donc `listed` et
   * `changedTotal`, `wakeQueueKey`, `planWakeSettlement` et `commitV2Listed`.
   * Filtrer ici, et non au moment de la composition, donne au lot mixte une
   * seule et même règle : seuls les threads éligibles sont notifiés, et le
   * curseur n'avance que pour eux — les exclus restent `fresh` au cycle
   * suivant, sans `delivered` écrit, donc sans être déclarés traités.
   * La relecture de l'état modulaire n'a lieu que s'il y a un lot à évaluer :
   * les cycles « rien de neuf » — le cas courant d'une veille au repos — gardent
   * exactement leur coût d'aujourd'hui.
   * Référence #94. */
  const fresh = preparedFresh.length === 0
    ? preparedFresh
    : filterHumanStoppedThreads(readState(), entry, preparedFresh)
  if (fresh.length === 0) {
    if (uncertain?.size) { commitCollected(false); return }
    entry.lastDeferred = null
    entry.deferReason = null
    //
    if (entry.executionMode !== 'worker') await sessionForPoll(ctx, entry, baseMs, say, { deliver: false })
    commitCollected()
    return
  }

  if (entry.observe === true) {
    entry.lastDeferred = say('fr.observation_seule_sondage_aurait_declenche_reveil', fresh.length, fresh.slice(0, 5).map((i) => '#' + i.number).join(' '))
    entry.deferReason = 'observe'
    noteEvent(entry, 'observe', entry.lastDeferred)
    entry.history = pushHistory(entry.history, {
      at: new Date().toISOString(),
      numbers: fresh.slice(0, 5).map((i) => i.number),
      ok: false,
      reason: 'observe',
    })
    const selected = new Set(fresh)
    for (const record of v2Prepared.records.filter((item) => selected.has(item.item))) {
      applyV2(entry, observeV2(entry, record.key, record.cursor, { round: entry.round + 1, force: true }))
    }
    commitCollected()
    return
  }

  const sessionCap = Math.max(1, Number(entry.sessionMaxWakes) || DEFAULT_SESSION_WAKES)
  const sessionUsed = sessionWakesLastHour(Object.values(readState().watchers || {}), entry.sessionId)
  if (sessionUsed >= sessionCap) {
    entry.lastDeferred = say('fr.cette_session_recu_reveil_une_heure', sessionUsed, sessionCap, fresh.length)
    entry.deferReason = 'cap-session'
    noteEvent(entry, 'cap-session', entry.lastDeferred)
    return
  }

  const cap = Math.max(1, Number(entry.maxWakesPerHour) || 6)
  entry.wakeTimes = pruneWakeTimes(entry.wakeTimes)
  if (entry.wakeTimes.length >= cap) {
    const freeAt = nextWaketimeAt(entry.wakeTimes, cap)
    const waitMin = Math.max(1, Math.round((freeAt - Date.now()) / 60000))
    entry.lastDeferred = say('fr.limite_reveil_par_heure_elements_attente', cap, fresh.length, waitMin)
    entry.deferReason = 'cap-watcher'
    noteEvent(entry, 'cap-watcher', entry.lastDeferred)
    return
  }

  const batchLimit = Math.max(1, Number(entry.batchLimit) || 5)
  let { listed, rest } = splitBatch(fresh, batchLimit, entry.priorityOrder || entry.priority)
  listed = await filterAdmissionBatch(ctx, listed, deps)
  if (listed.length === 0) {
    entry.lastDeferred = say('fr.les_controles_admission_ont_suspendu_reveil')
    entry.deferReason = 'admission'
    noteEvent(entry, 'admission', entry.lastDeferred)
    return
  }
  const currentState = readState()
  const liveEntry = currentState.watchers?.[entry.id]
  if (!liveEntry || !isEnabled(liveEntry) || !canDeliverReplies(currentState, entry, listed)) {
    entry.lastDeferred = say('fr.veille_ete_suspendue_supprimee_pendant_sondage')
    return
  }
  let resolvedAgent
  if (entry.executionMode !== 'worker') {
    const target = await sessionForPoll(ctx, entry, baseMs, say)
    if (!target) return
    const liveAgent = target.agent
    if (target.resumed) resolvedAgent = liveAgent
    const gate = decideWake(liveAgent && liveAgent.status, await runningSubagents(ctx, entry.sessionId), say)
    if (!gate.ok) {
      entry.deferReason = gate.busy ? 'busy' : (entry.deferReason || null)
      entry.lastDeferred = say('fr.nouvelle_tentative_prochain_sondage', gate.reason || say('fr.session_occupee'))
      return
    }

    const agent = resolvedAgent || findLiveAgent(agentsService(ctx), entry.sessionId).agent
    const pre = decideWake(agent?.status, await runningSubagents(ctx, entry.sessionId), say)
    if (!pre.ok) {
      entry.lastDeferred = say('fr.session_occupee_preparation_espace_isole_est', String(pre.reason || ''))
      return
    }
  }
  const isolation = await prepareIsolation(entry)
  if (isolation && isolation.dir) entry.lastWorktree = isolation.dir
  await fetchLastComments(entry.repo, listed.slice(0, 3).filter(item => !item.lastComment), 3, {
    provider: entry.provider,
    // #30 : le jeton et l'instance suivent la veille.
    host: entry.host,
    token: entry.provider === 'gitee' ? String(readSecrets().giteeToken || '')
      : entry.provider === 'gitlab' ? gitlabTokenFor(entry.host) : '',
  })
  const firstSync = !entry.lastWake
  const wakeOptions = {
    replyEvidence,
    // #38 : passer le fournisseur inconditionnellement — le builder (lib/watch.js) sait
    // produire les trois variantes en zh comme en fr, et pour GitHub `'github'` donne
    // la chaîne identique à `undefined` (snapshots zh inchangés). Conditionner à la
    // le canal de livraison était GitLab/Gitee.
    provider: entry.provider,
    brandName: brand ? brand.brandName : undefined,
    locale: brand ? brand.locale : undefined,
    more: rest.length,
    firstSync,
    restNumbers: rest.map((item) => item.number),
    isolation,
    goal: entry.goal || '',
    identityBound: Boolean(readSecrets().ghConfigDir),
    access: accessNote(entry.repoAccess, brand?.locale),
    criteria: wakeCriteria({ isolation, locale: brand ? brand.locale : undefined }),
    changedTotal: fresh.length,
    batchLimit: listed.length,
    skippedReasons: entry.filterCounts || {},
    seenBefore: (() => {
      const map = {}
      for (const event of (Array.isArray(entry.history) ? entry.history : [])) {
        for (const n of event.numbers || []) map[String(n)] = map[String(n)] || event.at
      }
      return map
    })(),
    acked: entry.acked && typeof entry.acked === 'object' ? entry.acked : null,
  }
  const imageLinesByNumber = await collectIssueImageLines(entry, listed, deps, brand?.locale)
  const imageLines = listed.flatMap((item) => imageLinesByNumber.get(String(item.number)) || [])
  if (!canDeliverReplies(readState(), entry, listed)) {
    entry.lastDeferred = say('fr.veille_ete_suspendue_supprimee_pendant_sondage')
    return
  }
  const wakeText = appendImageLines(formatWatchText(entry.repo, listed, wakeOptions), imageLines)
  entry.lastBatch = listed.map((item) => item.number)
  const settleWakeResult = async (result, committedListed = listed) => {
    const settled = planWakeSettlement(entry, {
      ok: result.ok,
      reason: result.reason,
      busy: result.queued === true || result.busy === true,
      say,
      fresh,
      listed,
      firstSync,
      baseMs,
    })
    entry.lastWake = settled.lastWake
    entry.lastWakeCount = settled.lastWakeCount
    entry.lastBatch = settled.lastBatch
    entry.history = settled.history
    if (settled.error) setEntryError(entry, settled.error)
    if (settled.advanceWatermark) {
      if (entry.executionMode !== 'worker') {
        for (const item of committedListed) {
          try { await recordRuntimeDelivery(entry, item, ctx) } catch (error) {
            setEntryError(entry, say('fr.reveil_ete_livre_mais_enregistrement_ticket', String(error && error.message || error)))
          }
        }
      }
      const head = committedListed[0] || listed[0]
      entry.lastWakeItem = head
        ? {
            number: String(head.number ?? ''),
            title: Array.from(String(head.title || '').replace(/\s+/g, ' ')).slice(0, 60).join(''),
            kind: head.pull_request ? 'pr' : 'issue',
          }
        : null
      entry.silentWakes = settled.silentWakes
      if (settled.ackedRecovered && entry.prevWakeAt) noteEvent(entry, 'acked', say('fr.reveil_precedent_recu_accuse_reception'))
      entry.prevWakeAt = settled.prevWakeAt
      entry.wakeTimes = settled.wakeTimes
      entry.dailyWakes = settled.dailyWakes
      entry.lastDeferred = settled.lastDeferred
      entry.deferReason = settled.deferReason
      noteEvent(entry, settled.eventKind, settled.eventText)
      commitV2Listed(entry, v2Prepared, committedListed)
      commitCollected(committedListed.length === fresh.length)
    } else {
      if (settled.error) noteEvent(entry, 'wake-failed', settled.error)
      else noteEvent(entry, 'wake-deferred', settled.lastDeferred)
      entry.deferReason = settled.deferReason
      if (settled.lastDeferred) entry.lastDeferred = settled.lastDeferred
      if (settled.bumpBackoff) bumpFailure(entry, baseMs)
    }
    persistEntry(entry)
  }
  if (entry.executionMode === 'worker') {
    const selected = new Map()
    const state = readState()
    for (const item of listed) {
      if (!replyEvidence.get(item)?.update) continue
      const thread = completedThread(state, entry, item)
      if (thread) selected.set(item, thread.assignment.id)
    }
    const jobs = listed.filter(item => !selected.has(item))
    const outcome = await deliverWorkerBatch(ctx, entry, jobs, (item) => appendImageLines(
      formatWatchText(entry.repo, [item], {
        ...wakeOptions, more: 0, restNumbers: [], changedTotal: 1, batchLimit: 1,
      }),
      imageLinesByNumber.get(String(item.number)) || [],
    ))
    if (selected.size) {
      const changes = [...selected.keys()]
      const notice = formatWatchText(entry.repo, changes, {
        ...wakeOptions, more: 0, restNumbers: [], changedTotal: changes.length, batchLimit: changes.length,
      })
      const report = await notifyProject(ctx, entry, changes, selected,
        'Modification détectée. Le travail terminé reste fermé en l’absence de réponse humaine confirmée.\n' + notice, baseMs, say)
      if (report.ok) outcome.deliveredItems.push(...changes)
      else outcome.reason ||= report.reason
    }
    const delivered = listed.filter(item => outcome.deliveredItems.includes(item))
    await settleWakeResult({ ok: delivered.length > 0, reason: outcome.reason, busy: false }, delivered)
    return
  }
  // #95 : la clé de file doit intégrer le curseur sémantique (posé par
  // pollWithItems) — `number@updated_at` seul confondait deux versions partageant
  // le même horodatage : la seconde était déclarée « déjà en queue » (hasQueuedWake)
  // et avalée. Le chemin PR utilise déjà batch.cursor.
  const wakeQueueKey = entry.id + '|' + fresh.map((item) => String(item.number) + '@' + String(item.cursor || item.updated_at || '')).join(',')
  const wakeChannel = entry.provider === 'gitee' || entry.provider === 'gitlab' ? entry.provider : 'github'
  wakeFn(ctx, entry.sessionId, wakeText, (result) => {
    settleWakeResult(result, listed).catch((error) => {
      setEntryError(entry, say('fr.echec_enregistrement_resultat_reveil', String(error && error.message || error)))
      persistEntry(entry)
    })
  }, wakeQueueKey, brand ? brand.brandName : undefined, wakeChannel, say, resolvedAgent,
    listed.some(item => replyEvidence.has(item)) ? () => canDeliverReplies(readState(), entry, listed) : null)
}

/** Limiter le détail des commentaires dans le message en préservant le décompte total. */
const MAX_PR_COMMENTS_PER_WAKE = 10
// #40 : budget d'enrichissements pipeline par cycle de réveil GitLab — la liste
// omet parfois pipeline/head_pipeline ; on ne rattrape que les MR qui vont
// produire un réveil, et jamais plus de N détails par cycle.
const MAX_MR_PIPELINE_ENRICHMENT = 5

/** Le sondage des contributions suit les revues et révisions en plus des commentaires. */
/** Utiliser le plus grand identifiant présent. Une réponse paginée ne garantit pas l’ordre du dernier élément. */
function latestCommentId(list) {
  let max = 0
  for (const comment of Array.isArray(list) ? list : []) {
    const id = Number(comment && comment.id)
    if (Number.isFinite(id) && id > max) max = id
  }
  return max
}

/** GitHub renvoie les commentaires du ticket par identifiant croissant. */
async function fetchPrCommentPage(ghRun, repo, number, page, say) {
  const res = await ghRun('gh', ['api', `repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`, '--include'], {
    timeoutMs: 45_000,
    env: ghEnv(),
  })
  const raw = String(res?.stdout || '')
  const http = raw.startsWith('HTTP/') ? parseGhInclude(raw) : { body: raw }
  const wait = http.retryAfter || (http.remaining === 0
    ? Math.max(1, Math.ceil((Date.parse(http.resetAt) - Date.now()) / 1000)) || 60 : 0)
  if (wait || http.status === 429) return { ok: false, code: 'ratelimit', retryAfter: wait || 60 }
  if (!res || res.code !== 0 || (http.status && http.status !== 200)) {
    const detail = [http.status ? 'HTTP ' + http.status : '', res?.stderr].join(' ').trim()
    return { ok: false, code: classifyGhError(detail, say).kind,
      error: detail ? githubFailureText(detail, say) : say('fr.impossible_lire_les_commentaires_demande_fusion') }
  }
  let data
  try {
    data = JSON.parse(http.body)
  } catch {
    return { ok: false, error: say('fr.reponse_des_commentaires_contient_json_invalide') }
  }
  if (!Array.isArray(data)) return { ok: false, error: say('fr.liste_des_commentaires_doit_etre_tableau') }
  const comments = data.map(item => ({
    id: Number(item?.id),
    author: String(item?.user?.login || ''),
    body: String(item?.body || ''),
    createdAt: String(item?.created_at || ''),
  }))
  return { ok: true, comments, truncated: data.length === 100 }
}

// Une fenêtre récente suffit si elle atteint une position déjà traitée. Sinon, repartir
// du début par tranches bornées, sans supposer que les identifiants se suivent.
function needsPrCommentRecovery(comments, truncated, seenId) {
  return truncated && !comments.some(c => c.id > 0 && c.id <= seenId)
}

async function recoverPrComments(readPage, seenId, me, scan, say) {
  const account = createHash('sha256').update(me).digest('hex').slice(0, 16)
  const canResume = Number.isSafeInteger(scan?.page) && scan.page > 0
    && (scan.end <= seenId || (scan.seenId === seenId && scan.account === account))
  let page = canResume ? scan.page : 1
  let previous = 0
  let checkpoint = null
  let incomplete = false
  const comments = []
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const res = await readPage(page)
    if (!res.ok) return res
    const list = res.comments
    if (page === 1 && !res.truncated) list.sort((a, b) => a.id - b.id)
    // Revalider la page après une suppression ou une modification de visibilité.
    // Ne jamais sauter une zone incertaine ni acquitter un lot partiel en erreur.
    const end = res.endId ?? list.at(-1)?.id
    if (page > 1 && attempt === 0 && end !== scan?.end) {
      page = 1
      continue
    }
    if (res.truncated && !(end > previous)) {
      return { ok: false, error: say('fr.fenetre_des_commentaires_des_revues_semble', list.length) }
    }
    for (const comment of list) {
      if (!Number.isSafeInteger(comment.id) || comment.id <= previous) {
        return { ok: false, error: say('fr.fenetre_des_commentaires_des_revues_semble', list.length) }
      }
      previous = comment.id
      const author = normalizeSelf(comment.author)
      if (comment.id > seenId && author && author !== me) comments.push(comment)
    }
    incomplete = Boolean(res.truncated)
    if (!incomplete || comments.length >= MAX_PR_COMMENTS_PER_WAKE) break
    // Seules des pages sans commentaire à livrer peuvent être franchies avant le réveil.
    // La reprise ne conserve aucun texte, ni le contenu des notifications en attente.
    if (!comments.length) checkpoint = { page, end, seenId, account }
    previous = end
    page += 1
  }
  return { ok: true, comments, checkpoint, incomplete }
}

// Conserver seulement la position dans la liste. La livraison de chaque contribution
// reste protégée par sa propre ligne d'observation et son reçu.
const PR_LIST_PAGES = 3

async function listGithubPrs(repo, scan, ghRun, say) {
  let after = scan?.after || ''
  let direct = scan?.direct === true
  let offset = scan?.offset || 0
  const cursors = new Set([after])
  const prs = []
  const numbers = new Set()
  const incomplete = () => ({ ok: true, prs: [], truncated: true })
  let pages = 0
  while (pages < PR_LIST_PAGES) {
    const query = buildPrSearchQuery({ base: repo, first: 100, paged: true, after, direct })
    const reply = await ghRun('gh', ['api', 'graphql', '--include', '-f', 'query=' + query], { timeoutMs: 45_000, env: ghEnv() })
    const raw = String(reply?.stdout || '')
    const http = /^HTTP\//.test(raw) ? parseGhInclude(raw) : { body: raw }
    const wait = http.retryAfter || (http.remaining === 0
      ? Math.max(1, Math.ceil((Date.parse(http.resetAt) - Date.now()) / 1000)) || 60 : 0)
    if (wait || http.status === 429) return { ok: false, code: 'ratelimit', retryAfter: wait || 60 }
    if (!reply || reply.code || (http.status && http.status !== 200)) {
      const detail = [http.status ? 'HTTP ' + http.status : '', reply?.stderr].join(' ')
      const kind = classifyGhError(detail, say).kind
      return { ok: false, ghRes: reply, status: http.status, code: kind, error: githubFailureText(detail, say) }
    }
    const page = parsePrSearch(http.body, say, { direct })
    if (!page.ok) return page
    if (page.partial || page.count > 100) return incomplete()
    // La recherche ne donne accès qu'aux mille premiers résultats. Basculer
    // une seule fois vers la connexion du dépôt, filtrée sur viewerDidAuthor.
    if (!direct && page.total >= 1000) {
      direct = true
      after = ''
      offset = 0
      prs.length = 0
      numbers.clear()
      cursors.clear()
      continue
    }
    pages++
    offset += page.count
    for (const pr of page.prs) {
      if (numbers.has(pr.number)) return incomplete()
      numbers.add(pr.number)
      prs.push(pr)
    }
    if (!page.hasNextPage) {
      if (Number.isSafeInteger(page.total) && offset !== page.total) return incomplete()
      return { ok: true, prs, pages }
    }
    after = page.endCursor
    if (!page.count || typeof after !== 'string' || !after || after.length > 512 || cursors.has(after)) return incomplete()
    cursors.add(after)
  }
  return { ok: true, prs, pages, truncated: true, next: { after, direct, offset } }
}

async function pollPrOnce(ctx, entry, baseMs, brand = null, deps = {}) {
  const say = serverCopy(brand?.locale)
  Object.assign(entry, migrateV1Watermark(entry))
  const ghRun = typeof deps.ghRun === 'function' ? deps.ghRun : run
  const wakeFn = typeof deps.wake === 'function' ? deps.wake : wakeMerged
  const provider = entry.provider === 'gitee' || entry.provider === 'gitlab' ? entry.provider : 'github'
  const now = () => new Date().toISOString()

  if (entry.activeHours) {
    if (!inActiveHours(entry.activeHours)) {
      enterActiveHoursDefer(entry, msUntilActiveWindow(entry.activeHours), entry.activeHours, undefined, say)
      noteEvent(entry, 'defer', entry.lastDeferred)
      return
    }
  }
  if (entry.nextAt && Date.now() < Date.parse(entry.nextAt)) return

  await flushWakeQueue(ctx, entry.sessionId)
  const afterFlush = readState().watchers[entry.id]
  if (afterFlush && afterFlush.seenComments && typeof afterFlush.seenComments === 'object') {
    entry.seenComments = afterFlush.seenComments
  }
  if (afterFlush && afterFlush.obs) {
    entry.obs = afterFlush.obs
    entry.round = afterFlush.round
    syncPrCommentsProjection(entry)
  }

  // #30 : le jeton et l'instance suivent la veille (hôte déclaré → jeton dédié).
  const token = prApiToken(provider, entry.host)
  const self = deps.selfLogin !== undefined ? String(deps.selfLogin || '') : ((await viewerLogin(provider, entry.host)) || '')
  if (!normalizeSelf(self)) {
    setEntryError(entry, say('fr.compte_courant_indisponible_verifiez_connexion_gitee'))
    bumpFailure(entry, baseMs)
    noteEvent(entry, 'error', entry.lastError)
    return
  }

  const source = JSON.stringify([provider, entry.host || '', entry.repo, entry.projectId, entry.forgeAccount?.id, normalizeSelf(self)])
  const scan = entry.prScan?.source === source ? entry.prScan : null
  let listing
  if (provider === 'gitee') {
    listing = await listGiteePrs({ repo: entry.repo, token, author: self, fetchImpl: deps.fetchImpl, say })
  } else if (provider === 'gitlab') {
    listing = await (deps.listGitlabMrPs || listGitlabMrPs)({
      repo: entry.repo, token, host: entry.host, author: self, fetchImpl: deps.fetchImpl, say,
      firstPage: scan?.page || 1, maxPages: PR_LIST_PAGES,
    })
  } else {
    listing = await listGithubPrs(entry.repo, scan, ghRun, say)
  }

  entry.lastPoll = now()
  if (!listing?.ok) {
    if (absorbGhTimeout(entry, listing?.ghRes, say)) return
    const wait = retryDelay(listing || {}, Date.now()) || (listing?.code === 'ratelimit' ? 60 : 0)
    if (wait) {
      entry.lastError = null
      entry.needsReauth = false
      return deferForgePoll(entry, wait, 'Quota temporairement épuisé. Lecture des contributions reportée.')
    }
    if (listing?.status === 400 || listing?.status === 422) entry.prScan = null
    entry.needsReauth = listing?.code === 'auth' || [401, 403].includes(listing?.status)
    const failure = provider === 'gitee' ? giteeWatchFailure(listing, say) : listing?.error || say('fr.impossible_lire_liste_des')
    setEntryError(entry, say`pr poll: ${redact(String(failure)).slice(0, 300)}`)
    entry.deferReason = null
    entry.lastDeferred = null
    bumpFailure(entry, baseMs)
    noteEvent(entry, 'error', entry.lastError)
    return
  }
  const prs = Array.isArray(listing.prs) ? listing.prs : []
  const next = listing.nextPage ? { page: listing.nextPage } : listing.next
  if (provider !== 'gitee') {
    entry.prScan = next ? { source, ...next } : null
    if (listing.truncated && !next) {
      entry.deferReason = 'truncated'
      entry.lastDeferred = say('fr.liste_des_demandes_fusion_semble_incomplete', prs.length)
      noteEvent(entry, 'defer', entry.lastDeferred)
      return
    }
  }
  const subListTruncated = prs.some(pr => pr.commentsTruncated || pr.reviewsTruncated)
  const listComplete = !listing.truncated && !subListTruncated
  // Une liste répartie sur plusieurs lectures peut se décaler sans doublon visible.
  // Seule une réponse complète en une page permet de déduire une fermeture.
  const canPrune = listComplete && !scan && !(listing.pages > 1)
  entry.lastError = null
  entry.needsReauth = false
  entry.consecutiveFailures = 0
  entry.nextAt = null

  const followed = prs.filter((pr) => isForkPr(pr))

  const seenObject = entry.seenComments && typeof entry.seenComments === 'object' && !Array.isArray(entry.seenComments) ? entry.seenComments : {}
  if (canPrune) {
    // Une source devenue illisible ne prouve pas la fermeture de la contribution.
    const open = (provider === 'gitee' ? followed : prs).map((pr) => pr.number)
    const allowed = new Set(open.map(String))
    const prunedMrRows = []
    for (const [key, row] of Object.entries(entry.obs || {})) {
      if (!key.startsWith('pr:') || allowed.has(key.slice(3).split('/')[0])) continue
      if (provider === 'gitlab') prunedMrRows.push([key, row])
      delete entry.obs[key]
    }
    syncPrCommentsProjection(entry, open)
    if (prunedMrRows.length) persistEntry(entry, prunedMrRows)
  } else {
    entry.seenComments = seenObject
    syncPrCommentsProjection(entry)
    // Référence #35.
    if (!listComplete) noteEvent(entry, 'defer', subListTruncated
      ? say('fr.fenetre_des_commentaires_des_revues_semble', prs.length)
      : say('fr.liste_des_demandes_fusion_semble_incomplete', prs.length))
  }

  const batches = []
  let commentsPending = false
  const me = normalizeSelf(self)
  for (const pr of followed) {
    const key = `pr:${pr.number}/comment`
    const row = entry.obs && entry.obs[key]
    const seen = prSeenState(entry, row, pr.number)
    const headOid = String(pr.headOid || '')
    let comments = null
    if (provider === 'gitee') {
      const res = await fetchGiteePrComments({ repo: entry.repo, token, number: pr.number, fetchImpl: deps.fetchImpl, say })
      if (!res || !res.ok) {
        setEntryError(entry, say`pr comments #${pr.number}: ${giteeWatchFailure(res, say)}`)
        noteEvent(entry, 'error', entry.lastError)
        continue
      }
      comments = res.comments
    } else {
      const readNotes = deps.fetchGitlabMrComments || fetchGitlabMrComments
      const gitlab = { repo: entry.repo, token, host: entry.host, number: pr.number, fetchImpl: deps.fetchImpl, say }
      let res = provider === 'gitlab'
        ? await readNotes({ ...gitlab, pageNumber: 1 })
        : { ok: true, comments: Array.isArray(pr.comments) ? pr.comments : [], truncated: pr.commentsTruncated }
      const initial = provider === 'github' && seen.commentId === 0 && (!row || row.legacy)
      if (res.ok && (initial || needsPrCommentRecovery(res.comments, res.truncated, seen.commentId))) {
        const readPage = provider === 'gitlab'
          ? page => readNotes({ ...gitlab, pageNumber: page, oldestFirst: true })
          : page => fetchPrCommentPage(ghRun, entry.repo, pr.number, page, say)
        res = await recoverPrComments(readPage, seen.commentId, me, row?.commentScan, say)
      }
      if (!res.ok) {
        const wait = retryDelay(res, Date.now()) || (res.code === 'ratelimit' ? 60 : 0)
        if (wait) {
          // Aucune demande de cette tranche n’a encore été livrée. Reprendre
          // la même tranche sans solliciter les contributions suivantes.
          entry.prScan = scan
          entry.lastError = null
          entry.needsReauth = false
          return deferForgePoll(entry, wait, 'Quota temporairement épuisé. Lecture des commentaires reportée.')
        }
        if (provider === 'gitlab') {
          setEntryError(entry, say`pr poll: ${redact(String(res.error || 'HTTP ' + res.status)).slice(0, 300)}`)
          bumpFailure(entry, baseMs)
        } else {
          setEntryError(entry, say`pr comments #${pr.number}: ${redact(String(res.error || say('fr.impossible_lire_les_commentaires_demande_fusion'))).slice(0, 300)}`)
        }
        noteEvent(entry, 'error', entry.lastError)
        if (provider === 'gitlab') persistEntry(entry)
        continue
      }
      if (res.incomplete) commentsPending = true
      if (res.checkpoint) {
        if (!row) applyV2(entry, observeV2(entry, key, prCursor(seen), { round: entry.round + 1 }))
        entry.obs[key].commentScan = res.checkpoint
      } else if (row?.commentScan) delete row.commentScan
      comments = res.comments
    }
    let reviews = Array.isArray(pr.reviews) ? pr.reviews : []
    // #33 : le canal d'approbation GitLab est piloté par l'IDENTITÉ des approbateurs
    // (ensemble d'auteurs vu, ligne obs), pas par le nombre d'enregistrements.
    // `approverKeys` = ensemble courant ; reste null hors GitLab ou quand le canal est
    // en échec (#105 : curseur conservé, dernier ensemble connu préservé).
    let approverKeys = null
    if (provider === 'gitlab') {
      // du champ reviewId du curseur ; la fraîcheur se décide par identité (#33),
      const ap = await (deps.fetchGitlabMrApprovals || fetchGitlabMrApprovals)({ repo: entry.repo, token, host: entry.host, number: pr.number, fetchImpl: deps.fetchImpl, say })
      if (!ap.ok) {
        // #105 : approbations en échec (503) → traiter les canaux indépendamment.
        // Conserver le curseur du canal en erreur (reviews vidé → reviewId inchangé : 
        // max(seen.reviewId, latestReviewId([])) = seen.reviewId) + livrer le canal
        // disponible (les notes) au lieu d'avaler tout le MR via `continue`. L'erreur est
        // notée ; pas de bumpFailure (le canal notes est livré — pas un échec complet).
        reviews = []
        setEntryError(entry, approvalFailure(pr.number, ap.status))
        noteEvent(entry, 'error', entry.lastError)
      } else {
        reviews = ap.approvals
        approverKeys = gitlabApproverKeys(reviews)
      }
    }
    // #33 : ensemble d'auteurs déjà vus pour cette MR (ligne obs). Canal en échec ou
    // ligne sans ensemble → ensemble vide (voir approverKeysOfRow).
    const seenApproverKeys = provider === 'gitlab' ? approverKeysOfRow(entry.obs && entry.obs[key]) : []
    // #33 : 4e segment du curseur GitLab — empreinte de l'ensemble d'auteurs. Sans
    // elle, une rotation à nombre constant laisserait le curseur identique et
    // decideWatermark verrait « même cursor » (retry/exhausted/handled). Canal en
    // échec → empreinte du dernier ensemble connu (stabilité, esprit #105).
    const approverFp = provider === 'gitlab' ? gitlabApproverFp(approverKeys || seenApproverKeys) : ''
    const cursor = prCursor({
      commentId: Math.max(seen.commentId, latestCommentId(comments)),
      reviewId: Math.max(seen.reviewId, latestReviewId(reviews)),
      headOid: headOid || seen.headOid,
      approverFp,
    })
    if (row && (row.legacy || needsPrCursorMigration(row))) {
      const baseline = prCursor({
        commentId: seen.commentId,
        reviewId: seen.reviewId,
        headOid: headOid || seen.headOid,
      })
      applyV2(entry, observeV2(entry, key, baseline, { force: true, round: entry.round + 1 }))
    }
    const freshComments = pickNewComments(comments, seen.commentId).filter((comment) => {
      const author = normalizeSelf(comment && comment.author)
      return author !== '' && author !== me
    })
    // #33 : GitLab — le delta se calcule par IDENTITÉ d'auteur (ensemble vu), pas par
    // comparaison d'ids synthétiques (= nombre) : deux approbateurs distincts à nombre
    // constant produisent un événement, une réapprobation par le même auteur n'en
    // produit pas. GitHub/Gitee gardent pickNewReviews (ids de review réels).
    const freshReviews = (provider === 'gitlab'
      ? pickNewApprovals(reviews, seenApproverKeys)
      : pickNewReviews(reviews, seen.reviewId)
    ).filter((review) => {
      const author = normalizeSelf(review && review.author)
      return author !== '' && author !== me
    })
    const oidChanged = foreignCommit(seen.headOid, headOid, pr.headAuthor, me)
    const changes = freshComments.length + freshReviews.length + (oidChanged ? 1 : 0)
    if (changes === 0) {
      if (!row || (!seen.headOid && Boolean(headOid))) {
        applyV2(entry, observeV2(entry, key, cursor, { force: true, round: entry.round + 1 }))
      }
      continue
    }
    const decision = decideWatermark({
      items: [{ key, cursor, item: pr }], obs: entry.obs, now: Date.now(),
      cooldownMs: 0, batchLimit: entry.batchLimit, wakeTimes: entry.wakeTimes,
      maxWakesPerHour: entry.maxWakesPerHour,
    })
    if (decision.candidates.length > 0) {
      batches.push({
        number: pr.number,
        pr,
        v2Key: key,
        cursor,
        changes,
        fresh: freshComments,
        reviews: freshReviews,
        commit: oidChanged ? headOid : '',
        seenCommentId: seen.commentId,
        reviewId: Math.max(seen.reviewId, latestReviewId(reviews)),
        headOid: headOid || seen.headOid,
        // #33 : ensemble d'auteurs à committer sur la ligne obs APRÈS livraison
        // réussie (critère #3) ; canal en échec → undefined (ne jamais écraser le
        // dernier ensemble connu). `approverFp` : 4e segment du curseur livré
        // (même valeur que dans `cursor`).
        approverSet: provider === 'gitlab' && approverKeys !== null ? approverKeys : undefined,
        approverFp,
      })
    }
  }

  if (batches.length === 0) {
    // Après une erreur, une absence de lot ne signifie pas que la
    // discussion est inchangée. Effacer aussi le motif précédent sur disque.
    if (entry.lastError) {
      entry.deferReason = null
      entry.lastDeferred = null
      return
    }
    if (entry.prScan || commentsPending) {
      entry.deferReason = 'truncated'
      entry.lastDeferred = 'Lecture des contributions en cours. Reprise au prochain contrôle.'
      return
    }
    entry.deferReason = 'unchanged'
    entry.lastDeferred = null
    return
  }

  const total = batches.reduce((sum, batch) => sum + batch.changes, 0)

  if (entry.observe === true) {
    entry.deferReason = 'observe'
    entry.lastDeferred = say('fr.observation_seule_sondage_aurait_declenche_reveil', total, batches.slice(0, 5).map((batch) => '#' + batch.number + '×' + batch.changes).join(' '))
    noteEvent(entry, 'observe', entry.lastDeferred)
    return
  }

  const sessionCap = Math.max(1, Number(entry.sessionMaxWakes) || DEFAULT_SESSION_WAKES)
  const sessionUsed = sessionWakesLastHour(Object.values(readState().watchers || {}), entry.sessionId)
  if (sessionUsed >= sessionCap) {
    entry.lastDeferred = say('fr.cette_session_recu_reveil_une_heure', sessionUsed, sessionCap, total)
    entry.deferReason = 'cap-session'
    noteEvent(entry, 'cap-session', entry.lastDeferred)
    return
  }

  const cap = Math.max(1, Number(entry.maxWakesPerHour) || 6)
  entry.wakeTimes = pruneWakeTimes(entry.wakeTimes)
  if (entry.wakeTimes.length >= cap) {
    const freeAt = nextWaketimeAt(entry.wakeTimes, cap)
    const waitMin = Math.max(1, Math.round((freeAt - Date.now()) / 60000))
    entry.lastDeferred = say('fr.limite_reveil_par_heure_elements_attente', cap, total, waitMin)
    entry.deferReason = 'cap-watcher'
    noteEvent(entry, 'cap-watcher', entry.lastDeferred)
    return
  }

  const subGate = decideWake('idle', await runningSubagents(ctx, entry.sessionId), say)
  if (!subGate.ok) {
    entry.lastDeferred = say('fr.elements_attente', String(subGate.reason || say('fr.des_sous_taches_sont_cours')), total)
    entry.deferReason = 'busy'
    noteEvent(entry, 'defer', entry.lastDeferred)
    return
  }

  const listedByPr = new Map()
  const imageToken = provider === 'gitee' || provider === 'gitlab' ? '' : String(readSecrets().token || '')
  const sections = []
  // #40 : budget d'enrichissements pipeline GitLab pour CE cycle de réveil.
  let mrPipelineBudget = MAX_MR_PIPELINE_ENRICHMENT
  for (const batch of batches) {
    const ordered = [...batch.fresh].sort((a, b) => Number(a.id) - Number(b.id))
    const listed = ordered.slice(0, MAX_PR_COMMENTS_PER_WAKE)
    listedByPr.set(batch.number, listed)
    const rest = batch.fresh.length - listed.length
    // #40 : la liste GitLab omet parfois pipeline/head_pipeline — enrichir à la
    // demande les MR qui vont produire un réveil (budget limité), pour rendre
    // « inconnu », « sans pipeline » et l'état connu distincts. Au repos (aucun
    // réveil) → zéro appel ; échec de lecture → valeur de liste conservée.
    let mrState = { mergeStatus: batch.pr.mergeStatus, pipelineStatus: batch.pr.pipelineStatus }
    if (provider === 'gitlab' && !batch.pr.pipelineStatus && mrPipelineBudget > 0) {
      mrPipelineBudget -= 1
      try {
        const detail = await fetchGitlabMrPipeline({
          repo: entry.repo,
          // #30 : `token` est déjà résolu par instance (prApiToken ci-dessus).
          token,
          host: entry.host,
          number: batch.number,
          fetchImpl: deps.fetchImpl,
          say,
        })
        if (detail.ok) {
          mrState = { mergeStatus: batch.pr.mergeStatus, pipelineStatus: detail.pipelineStatus, pipelineNone: detail.noPipeline }
        }
      } catch { /* enrichissement best-effort : ne jamais casser le réveil */ }
    }
    const wakeBase = {
      locale: brand?.locale, provider, more: rest,
      base: entry.repo,
      number: batch.number,
      title: batch.pr.title,
      branch: batch.pr.headRef,
      comments: listed,
      reviews: batch.reviews,
      commit: batch.commit,
      goal: entry.goal,
      audit: entry.audit === true,
      adversarialAudit: entry.adversarialAudit === true,
      auditMode: entry.auditMode,
    }
    // Référence issue #9.
    let text = provider === 'gitlab'
      ? buildMrWakeText({ ...wakeBase, mrState })
      : buildPrWakeText(wakeBase)
    const imageLines = await collectImageLines({
      repo: entry.repo,
      kind: 'pr',
      number: batch.number,
      texts: listed.map((comment) => comment && comment.body),
      provider,
      token: imageToken,
      fetchImpl: deps.fetchImpl,
      locale: brand?.locale,
      label: 'Commentaires de #' + batch.number,
    })
    sections.push(appendImageLines(text, imageLines))
  }
  let wakeText = sections.join('\n\n')

  // Les autres transports fournis par l’hôte assurent eux-mêmes la résolution de leur cible.
  let resolvedAgent
  if (entry.executionMode !== 'worker' && wakeFn === wakeMerged) {
    const target = await sessionForPoll(ctx, entry, baseMs, say)
    if (!target) return
    if (target.resumed) resolvedAgent = target.agent
  }
  const wakeQueueKey = 'pr|' + entry.id + '|' + batches.map((batch) => batch.number + '@' + batch.cursor).join(',')
  const wakeChannel = entry.provider === 'gitee' || entry.provider === 'gitlab' ? entry.provider : 'github'
  wakeFn(ctx, entry.sessionId, wakeText, (result) => {
    if (result && result.ok) {
      const records = batches.map((batch) => {
        const listed = listedByPr.get(batch.number) || []
        return {
          key: batch.v2Key || `pr:${batch.number}/comment`,
          // #33 : approverFp — même empreinte que dans le cursor calculé au poll ; sans
          // elle la livraison écrirait un curseur à 3 segments et la rotation suivante
          // re-comparerait « même cursor ».
          cursor: prCursor({
            commentId: Math.max(batch.seenCommentId || 0, latestCommentId(listed)),
            reviewId: batch.reviewId || 0,
            headOid: batch.headOid || '',
            approverFp: batch.approverFp || '',
          }),
          item: batch.pr,
        }
      })
      const settled = commitDeliveryReceipt({
        state: entry, listed: records,
        receipt: { ok: true, deliveredKeys: records.map((record) => record.key) },
      })
      applyV2(entry, settled.state)
      // #33 : l'ensemble d'auteurs vus n'avance qu'ici — après un traitement réussi
      // (critère d'acceptation #3). Un échec de livraison laisse la ligne intacte :
      // le prochain cycle reverra le même delta (reprise sans perte ni doublon).
      if (provider === 'gitlab') {
        for (const batch of batches) {
          if (!Array.isArray(batch.approverSet)) continue
          const rowKey = batch.v2Key || `pr:${batch.number}/comment`
          const liveRow = entry.obs && entry.obs[rowKey]
          if (liveRow) liveRow.approverSet = batch.approverSet
        }
      }
      syncPrCommentsProjection(entry)
      entry.lastWake = now()
      entry.wakeTimes = pruneWakeTimes([...(Array.isArray(entry.wakeTimes) ? entry.wakeTimes : []), Date.now()])
      entry.lastWakeCount = total
      entry.lastBatch = batches.map((batch) => batch.number)
      entry.deferReason = null
      entry.lastDeferred = null
      entry.consecutiveFailures = 0
      entry.nextAt = null
      noteEvent(entry, 'wake', say('fr.reveil_pour_les_demandes_fusion', batches.map((batch) => '#' + batch.number + '×' + batch.changes).join(' ')))
    } else {
      const reason = String((result && result.reason) || '')
      const busy = Boolean(result && (result.queued || result.busy)) || /busy|running|idle|queued|en attente|occupée/i.test(reason)
      if (busy) {
        entry.deferReason = 'busy'
        entry.lastDeferred = reason || say('fr.session_occupee_nouvelle_tentative_prochain_sondage')
        noteEvent(entry, 'wake-deferred', entry.lastDeferred)
      } else {
        setEntryError(entry, say`wake: ${reason || say('fr.echec_livraison')}`)
        bumpFailure(entry, baseMs)
        noteEvent(entry, 'wake-failed', entry.lastError)
      }
    }
    persistEntry(entry)
  }, wakeQueueKey, brand ? brand.brandName : undefined, wakeChannel, say, resolvedAgent)
}

// @param {(sessionId: string) => string} [probeStatus] Consultation facultative de l’état de la session.
function prStatusView(entries, sessionId = null, probeStatus = null) {

  const statusCache = new Map()
  const statusOf = (sid) => {
    if (!probeStatus || !sid) return ''
    if (!statusCache.has(sid)) {
      let st = ''
      try { st = String(probeStatus(sid) || '') } catch { st = '' }
      statusCache.set(sid, st)
    }
    return statusCache.get(sid)
  }
  const all = (Array.isArray(entries) ? entries : Object.values(entries || {}))
    .filter((w) => w && (w.kind === 'pr' || String(w.id || '').startsWith('pr:')))
  const list = sessionId ? all.filter((w) => canManageWatcher(w, sessionId)) : all
  const id = sessionId || (list[0] && list[0].sessionId) || null
  const used = id ? sessionWakesLastHour(list, id) : 0
  const cap = Number((list[0] && list[0].sessionMaxWakes)) || DEFAULT_SESSION_WAKES
  return {
    schemaVersion: 1,
    session: { id, used, cap, capped: countCapped(list) },
    watchers: list.map((w) => {
      const seen = w.seenComments && typeof w.seenComments === 'object' && !Array.isArray(w.seenComments) ? w.seenComments : {}
      return {
        receipt: receiptState(w, Date.now(), statusOf(w.sessionId)),
        ...forgeAccessView(w),
        id: w.id || null,
        repo: w.repo || null,
        ...(w.host ? { host: String(w.host) } : {}),
        provider: w.provider === 'gitee' || w.provider === 'gitlab' ? w.provider : 'github',
        sessionId: w.sessionId || null,
        kind: 'pr',
        enabled: w.enabled !== false,
        intervalSec: Number(w.intervalSec) || 60,
        seenComments: { ...seen },
        tracked: Object.keys(seen).length,
        observe: w.observe === true,
        activeHours: w.activeHours || null,
        audit: w.audit === true,
        adversarialAudit: w.adversarialAudit === true,
        auditMode: w.auditMode === 'inline' ? 'inline' : 'subagent',
        goal: w.goal || null,
        deferReason: w.deferReason || null,
        lastDeferred: w.lastDeferred || null,
        lastPoll: w.lastPoll || null,
        lastWake: w.lastWake || null,
        lastWakeCount: Number(w.lastWakeCount) || 0,
        consecutiveFailures: Number(w.consecutiveFailures) || 0,
        nextAt: w.nextAt || null,
        lastError: w.lastError || null,
      }
    }),
  }
}

export function apply(ctx, options = {}) {
  const profile = optionalHostService(ctx, 'profileContext')
  if (profile?.name && !process.env.DSH_SUPERAGENT_STATE) {
    if (profileContext && profileStateDir(profileContext) !== profileStateDir(profile)) throw new Error('Un autre profil DSH utilise déjà cette instance.')
    profileContext = { name: profile.name, home: profile.home }
  }
  // Référence issue #11.
  const brand = resolveBrandConfig(options)
  // #30 : hôtes GitLab auto-hébergés déclarés dans la configuration (identités
  // normalisées). Une URL ou un préfixe `gitlab:` n'est reconnu sur une instance
  // personnalisée que si son hôte est dans cette liste.
  const gitlabHosts = brand.gitlabHosts
  const say = serverCopy(brand.locale)
  const defineTool = (spec) => defineLocalizedTool(spec, brand)
  const statusPage = createStatusPager(ctx)
  const statusSession = () => {
    try {
      const id = diagnosticSession(ctx)
      return id && id === id.trim() && !/[\x00-\x1f\x7f]/.test(id) ? id : null
    } catch { return null }
  }
  const updateRunner = options.updateRunner || spawnPluginUpdate
  const updateTimeoutMs = options.updateTimeoutMs
  const readInstalledVersion = options.readInstalledVersion || installedVersion
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
    try { console.error('[session-superagent] Service tools absent. Les outils de SuperAgent sont indisponibles. DSH continue de fonctionner.') } catch {}
    return
  }
  // Le nouvel import précède parfois l'appel dispose de l'ancien contexte.
  // Une seule instance dans ce processus possède les routes et les minuteries.
  globalThis[RELEASE_KEY]?.()
  ackConnections.set(ctx, gitlabHosts)
  let released = false
  let sweepHandle
  const timers = sharedTimers
  const schedules = new Map()
  const nextPollAt = watcher => {
    const plan = schedules.get(watcher.id)
    if (!plan || !isEnabled(watcher) || process.env.DSH_SUPERAGENT_NO_POLL === '1') return null
    const limit = Date.parse(watcher.nextAt) || 0
    if (plan.first && plan.first >= limit) return new Date(plan.first).toISOString()
    const steps = Math.max(0, Math.ceil((limit - plan.next) / plan.every))
    return new Date(plan.next + steps * plan.every).toISOString()
  }
  const bootTimers = new Map()
  const bootArmed = new Map()
  bootTimerProbe = (id) => {
    const handle = bootArmed.get(String(id))
    return Boolean(handle && handle._destroyed !== true)
  }


  const inFlight = sharedInFlight
  const probes = createRepositoryProbes({
    plans: schedules,
    active: plan => !released && schedules.get(plan.entry.id) === plan &&
      process.env.DSH_SUPERAGENT_NO_POLL !== '1' && !inFlight.has(plan.entry.id),
    readWatchers: () => readState().watchers || {},
    resolve: ({ entry }) => {
      const host = instanceName(entry) || (entry.provider === 'gitlab' ? 'gitlab.com' : 'github.com')
      const key = [entry.provider, host, entry.repositoryJournal.state.projectId].join(':')
      return { host, relay: readSecrets().repositoryRelays?.[key], connection: repositoryConnection(entry) }
    },
  })
  const relayOptions = plan => ({
    onRelayReady(key) {
      if (plan && schedules.get(plan.entry.id) === plan) plan.relayKey = key
    },
  })

  /** L’absence de droits de modification doit rester distincte d’une consultation impossible. */
  const probeAccess = async (entry) => {
    if (entry.provider === 'gitee') {
      try {
        const res = await giteeRepo({ repo: entry.repo, token: String(readSecrets().giteeToken || '') })
        if (!res.ok) return
        entry.repoAccess = mapGiteeRepoAccess(entry.repo, res.data || {})
        persistEntry(entry)
      } catch {   }
      return
    }
    if (entry.provider === 'gitlab') {
      try {
        // #30 : le jeton et l'instance suivent la veille.
        const res = await gitlabRepo({ repo: entry.repo, token: gitlabTokenFor(entry.host), host: entry.host })
        if (!res.ok) return
        entry.repoAccess = mapGitlabRepoAccess(entry.repo, res.data || {})
        persistEntry(entry)
      } catch {   }
      return
    }
    try {
      const res = await run('gh', ['api', 'repos/' + entry.repo, '--jq',
        '{push: .permissions.push, private: .private, fork: .fork, hasIssues: .has_issues, archived: .archived, disabled: .disabled, parent: (.parent.full_name // null)}'],
      { timeoutMs: 20000, env: ghEnv() })
      if (res.code !== 0) return
      const info = JSON.parse(res.stdout)
      entry.repoAccess = {
        repo: entry.repo,
        push: info.push === true,
        private: info.private === true,
        fork: info.fork === true,
        hasIssues: info.hasIssues !== false,
        archived: info.archived === true,
        disabled: info.disabled === true,
        parent: info.parent || null,
        checkedAt: new Date().toISOString(),
      }
      persistEntry(entry)
    } catch {   }
  }

  const cancelInitialPoll = id => {
    const plan = schedules.get(id)
    if (plan) plan.first = null
    const timer = bootTimers.get(id)
    if (timer) clearTimeout(timer)
    bootTimers.delete(id)
    bootArmed.delete(id)
  }

  /** Une lecture immédiate remplace la première échéance sans toucher à l’intervalle. */
  const runManualPoll = (entry) => {
    if (released || !entry || inFlight.has(entry.id)) return false
    if (!manualPollerOverride && process.env.DSH_SUPERAGENT_NO_POLL === '1') return false
    const plan = schedules.get(entry.id)
    cancelInitialPoll(entry.id)
    clearBackoff(entry)
    const everyMs = Math.max(30, Number(entry.intervalSec) || 60) * 1000
    const poller = manualPollerOverride || pollWatcher
    probes.cancel(plan)
    inFlight.add(entry.id)
    poller(ctx, entry, everyMs, brand, relayOptions(plan))
      .catch(() => {})
      .finally(() => {
        // La route a relu une copie sur disque. Le prochain passage doit
        // utiliser son délai, sans modifier une veille recréée entre-temps.
        if (plan && schedules.get(entry.id) === plan && sameGeneration(plan.entry, entry)) {
          plan.entry = entry
        }
        inFlight.delete(entry.id)
        persistEntry(entry)
      })
    return true
  }

  const startWatcher = (entry) => {
    if (released || timers.has(entry.id)) return
    const every = Math.max(30, Number(entry.intervalSec) || 60) * 1000
    const firstDelay = jitterMs(entry.id, Math.min(5000, every * 0.1))

    const now = Date.now()
    const plan = { entry, every, first: firstDelay > 0 ? now + firstDelay : null, next: now + every }
    schedules.set(entry.id, plan)
    const tick = async (early = false) => {
      const entry = plan.entry
      if (released || schedules.get(entry.id) !== plan || process.env.DSH_SUPERAGENT_NO_POLL === '1') return
      // Une pause ou une suppression entre deux lectures doit arrêter les sondages.
      if (!isEnabled(entry)) return
      if (entry.nextAt && Date.now() < Date.parse(entry.nextAt)) return
      if (inFlight.has(entry.id)) {
        // Une lecture anticipée lente peut franchir l’échéance ordinaire.
        // Rattraper une seule échéance à sa fin, avec les mêmes garde-fous.
        if (!early && plan.early) plan.due = true
        return
      }
      probes.cancel(plan)
      plan.early = early
      inFlight.add(entry.id)
      try {
        await pollWatcher(ctx, entry, every, brand, relayOptions(plan))
        const floor = (Number(entry.minIntervalSec) || 0) * 1000
        if (floor > every) entry.nextAt = new Date(Math.max(Date.parse(entry.nextAt) || 0, Date.now() + floor)).toISOString()
      } catch (error) {
        setEntryError(entry, error)
        bumpFailure(entry, every)
      } finally {
        inFlight.delete(entry.id)
        persistEntry(entry)
        plan.early = false
      }
      if (plan.due) {
        plan.due = false
        await tick()
      }
    }
    plan.tick = tick
    timers.set(entry.id, setInterval(() => {
      plan.next = Date.now() + every
      return tick()
    }, every).unref?.())

    // Le banc de test peut suspendre les lectures automatiques.
    if (process.env.DSH_SUPERAGENT_NO_POLL === '1') return
    if (firstDelay > 0) {
      const boot = setTimeout(() => { cancelInitialPoll(entry.id); tick() }, firstDelay)
      boot.unref?.()
      bootTimers.set(entry.id, boot)
      bootArmed.set(entry.id, boot)
    } else {
      tick()
    }
  }

  // Arrêter les deux minuteurs lorsque la veille devient inactive.
  const stopWatcher = (id) => {
    cancelInitialPoll(id)
    probes.cancel(schedules.get(id))
    schedules.delete(id)
    const timer = timers.get(id)
    if (timer === undefined) return false
    clearInterval(timer)
    timers.delete(id)
    return true
  }

  /** Comparer la version npm à celle du paquet installé. Afficher aussi la version chargée si elle diffère. */
const STATE_EVENTS_PER_WATCHER = 6
const STATE_EVENTS_BUDGET = 240

const UPDATE_CACHE_MS = 10 * 60 * 1000
  let updateCache = null
  let updateCacheGeneration = 0
  const runUpdateAndInvalidateCache = async (request) => {
    try {
      return await updateRunner(updateRunner === spawnPluginUpdate ? { ...request, say } : request)
    } finally {
      updateCacheGeneration += 1
      updateCache = null
    }
  }
  let lastForcedUpdateAt = 0
  const UPDATE_FORCE_MIN_MS = 60 * 1000
  const checkUpdate = async (force) => {
    const mayForce = force && Date.now() - lastForcedUpdateAt >= UPDATE_FORCE_MIN_MS
    if (mayForce) lastForcedUpdateAt = Date.now()
    if (!mayForce && updateCache && Date.now() - updateCache.at < UPDATE_CACHE_MS) return updateCache.value
    const generation = updateCacheGeneration
    const current = SERVER_VERSION
    const installed = readInstalledVersion()
    const baseline = isStrictSemver(installed) ? installed : current
    const value = {
      current,
      runningVersion: current,
      installedVersion: installed,
      latest: null,
      publishedAt: null,
      hasUpdate: false,
      command: '',
      error: null,
    }
    if (process.env.DSH_SUPERAGENT_UPDATE_OFFLINE === '1') {
      value.command = say('fr.dsh_plugin_profile_profil_add_latest', UPDATE_PACKAGE_NAME)
      if (generation === updateCacheGeneration) updateCache = { at: Date.now(), value }
      return value
    }
    try {
      const res = await fetch('https://registry.npmjs.org/' + encodeURIComponent(UPDATE_PACKAGE_NAME) + '/latest', {
        signal: AbortSignal.timeout(5000),
        headers: { accept: 'application/json' },
      })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const body = await res.json()
      value.latest = typeof body.version === 'string' ? body.version : ''
      if (!isStrictSemver(value.latest)) throw new Error(say('fr.registre_npm_renvoye_une_version_latest'))
      const published = typeof body.dist?.tarball === 'string' ? body.dist.tarball : ''
      if (published) value.publishedAt = published
      value.hasUpdate = compareSemver(value.latest, baseline) === 1
      value.command = say('fr.dsh_plugin_profile_profil_add', UPDATE_PACKAGE_NAME, value.latest)
    } catch (error) {
      value.error = String((error && error.message) || error).slice(0, 160)
    }
    if (generation === updateCacheGeneration) updateCache = { at: Date.now(), value }
    return value
  }

  /** Privilégier le service de contrôle fourni par l’hôte, avec repli sur le module @mycf711/dsh-gate. */
  const resolveGate = (options) => {
    const injected = typeof ctx.get === 'function' ? ctx.get('gate') : undefined
    return injected || createGate(options)
  }

  // DSH peut démarrer sans serveur Web. Le cycle de vie des minuteries reste
  // alors le même que sur les profils équipés du panneau.
  const registerRoutes = (httpServer) => {
    if (!httpServer || typeof httpServer.register !== 'function') return
    for (const dispose of activeRoutes) { try { dispose() } catch {} }
    activeRoutes.length = 0
    for (const handle of timers.values()) { try { clearInterval(handle) } catch {} }
    timers.clear()
    for (const handle of bootTimers.values()) { try { clearTimeout(handle) } catch {   } }
    bootTimers.clear()
    const routes = []
    const failedRoutes = []
    const attempted = []
    const addRoute = (options) => {
      attempted.push(options)
      try {
        const dispose = httpServer['register'](options)
        routes.push(dispose)
        activeRoutes.push(dispose)
      } catch (error) {
        failedRoutes.push(String((error && error.message) || error).slice(0, 120))
      }
    }
    const record = (kind, detail) => {
      const state = readState()
      state.client = state.client || {}
      state.client[kind] = { at: new Date().toISOString(), detail }
      writeState(state)
    }
    try {
      addRoute({
        kind: 'exact',
        path: '/session-superagent/state',
        handler: async (req, res) => {
          if (req.method !== 'GET') { res.statusCode = 405; res.end(say('method not allowed')); return }
          const scope = requestSessionScope(req, undefined, say)
          if (scope.error) return json(res, 400, { error: scope.error })
          const focusSession = scope.sessionId
          // Les sondes ne décident pas des droits. Éviter qu’un refus, une
          // suppression ou un changement de session intervenu pendant un
          // appel réseau ne laisse partir une ancienne version du journal.
          const githubNeeded = rows => rows.some(w => w.provider === 'github' || !w.provider)
          const hostsOf = rows => new Set(rows.filter(w => w.provider === 'gitlab').map(w => normalizeGitlabHost(w.host) || ''))
          const initial = watchersForScope(readState(), focusSession)
          const initialSource = stateSource
          const copy = serverCopy(brand.locale)
          const github = githubNeeded(initial)
          if (github) tokenScopes().catch(() => {})
          const [githubProbe, labProbes] = await Promise.all([
            github ? ghHealth() : null,
            Promise.all([...hostsOf(initial)].map(async host => [host, await gitlabHealthOne(copy, host)])),
          ])
          const profile = sharingProfile()
          const sharing = shareProfiles(profile)
          const canShare = sharing && await canShareInPanel(ctx, focusSession)

          // Pas d’attente entre cette relecture et le calcul de l’ETag.
          const state = readState()
          // La première lecture peut avoir isolé un fichier corrompu ou
          // restauré sa sauvegarde. La relecture ne doit pas masquer l’incident.
          const source = initialSource === 'corrupt' && stateSource === 'new' ? 'corrupt'
            : initialSource === 'backup' && stateSource === 'ok' ? 'backup' : stateSource
          const visibleWatchers = watchersForScope(state, focusSession)
          const unrouted = focusSession ? [] : inboxEntries(state)
          const needsGh = githubNeeded(visibleWatchers)
          const gh = needsGh ? githubProbe : { ok: null, skipped: copy('fr.aucune_veille_github') }
          const hosts = hostsOf(visibleWatchers)
          const probes = new Map(labProbes)
          const currentProbe = host => {
            const value = probes.get(host)
            // Une autre sonde peut avoir attendu plus longtemps que celle
            // de cette instance. Ne pas restituer un compte invalidé.
            if (value?.ok != null && gitlabHealthCache.get(host)?.value !== value) return null
            return value || null
          }
          const gitlab = hosts.has('') ? currentProbe('') : { ok: null, skipped: copy('fr.aucune_veille_sur_gitlab_com') }
          const customHosts = [...hosts].filter(Boolean)
          const gitlabHostsProbe = customHosts.length ? Object.fromEntries(customHosts.map(host => [host, currentProbe(host)])) : null
          const perWatcherEvents = Math.max(1, Math.min(STATE_EVENTS_PER_WATCHER, Math.floor(STATE_EVENTS_BUDGET / Math.max(1, visibleWatchers.length))))
          const watchers = visibleWatchers.map((w) => ({
            actionRevision: watchActionRevision(w),
            id: w.id || (w.repo + '#' + w.sessionId),
            repo: w.repo,
            host: w.host || null,
            createdAt: w.createdAt || null,
            provider: w.provider === 'gitee' || w.provider === 'gitlab' ? w.provider : 'github',
            executionMode: w.executionMode === 'worker' ? 'worker' : undefined,
            ackLabel: displayAckLabel(w.ackLabel || defaultAckLabel(w.provider, brand.defaultAckLabels)),
            queuedWakes: wakeQueueCount(w.sessionId, ctx),
            sessionId: w.sessionId,
            kind: isRepository(w) ? 'repository' : isContribution(w) ? 'pr' : 'issue',
            repositoryRule: w.repositoryRule || null,
            repositoryStatus: isRepository(w) ? repositoryStatus(w) : null,
            intervalSec: w.intervalSec,
            enabled: isEnabled(w),
            cursor: w.cursor ?? null,
            lastPoll: w.lastPoll ?? null,
            nextPollAt: nextPollAt(w),
            ...(() => {
              const health = pollHealth(w, { bootAt: bootPollBootAt() })
              return STOPPED_STATES.has(health.state) ? { poll: health.state } : {}
            })(),
            lastWake: w.lastWake ?? null,
            lastWakeCount: w.lastWakeCount ?? 0,
            lastWakeItem: w.lastWakeItem && typeof w.lastWakeItem === 'object' ? w.lastWakeItem : null,
            lastAbsorbed: w.lastAbsorbed ?? 0,
            lastError: w.lastError ?? null,
            ...(migrationPause(state, w) ? { migrationPending: true } : {}),
            filters: w.filters && typeof w.filters === 'object' && !Array.isArray(w.filters) ? {
              labels: Array.isArray(w.filters.labels) ? w.filters.labels : [],
              ignoreLabels: Array.isArray(w.filters.ignoreLabels) ? w.filters.ignoreLabels : [],
              onlyAssigned: w.filters.onlyAssigned === true,
              ...(w.filters.onlyNewComments === true ? { onlyNewComments: true } : {}),
              assignee: w.filters.assignee || null,
              allowAuthors: Array.isArray(w.filters.allowAuthors) ? w.filters.allowAuthors : [],
              trustedBots: Array.isArray(w.filters.trustedBots) ? w.filters.trustedBots : [],
            } : null,
            batchLimit: w.batchLimit ?? 5,
            maxWakesPerHour: w.maxWakesPerHour ?? DEFAULT_WAKES_PER_HOUR,
            sessionMaxWakes: w.sessionMaxWakes ?? 12,
            consecutiveFailures: w.consecutiveFailures ?? 0,
            nextAt: w.nextAt ?? null,
            lastDeferred: w.lastDeferred ?? null,
            observe: w.observe === true,
            audit: w.audit === true,
            adversarialAudit: w.adversarialAudit === true,
            auditMode: w.auditMode === 'inline' ? 'inline' : 'subagent',
            filteredLog: (Array.isArray(w.filteredLog) ? w.filteredLog : []).slice(-5),
            filterCounts: w.filterCounts ?? {},
            repoAccess: w.repoAccess ?? null,
            ...forgeAccessView(w),
            lastReopened: w.lastReopened ?? null,
            priority: w.priority ?? null,
            ...(w.kind === 'pr' ? {} : {
              isolated: w.isolated === true,
              workdir: w.workdir ?? null,
              lastWorktree: w.lastWorktree ?? null,
              isolateKeepDays: w.isolateKeepDays ?? DEFAULT_ISOLATE_KEEP_DAYS,
              maxIsolated: w.maxIsolated ?? 5,
            }),
            activeHours: w.activeHours ?? null,
            history: (Array.isArray(w.history) ? w.history : []).slice(-5),
            quality: wakeQuality(w),
            events: (Array.isArray(w.events) ? w.events : []).slice(-perWatcherEvents),
            otherSessions: focusSession ? [] : otherProjectSessions(w, visibleWatchers),
            lastErrorKind: w.lastError ? classifyGhError(String(w.lastError)).kind : null,
            lastErrorAt: w.lastErrorAt || null,
            needsReauth: w.needsReauth === true,
            deferReason: w.deferReason ?? null,
            daily: dailySummary(w.dailyWakes),
            busy: busierThanUsual(dailySummary(w.dailyWakes)),
            silentWakes: w.silentWakes ?? 0,
            note: focusSession || scope.explicitGlobal ? (w.goal ?? '') : '',
            title: sessionTitle(w.sessionId),
            foreign: focusSession ? (w.sessionId !== focusSession) : false,
            ownerSessionId: w.ownerSessionId || null,
          }))
          const stateBody = {
            gh,
            // #36 : état de la forge GitLab à côté de celui de GitHub (tri-état identique).
            gitlab,
            // #30 : état de sonde des instances GitLab personnalisées (absent quand
            // aucune veille n'utilise d'instance déclarée).
            ...(gitlabHostsProbe ? { gitlabHosts: gitlabHostsProbe } : {}),
            unrouted: {
              count: unrouted.length,
              recent: unrouted.slice(-5),
            },
            routeBase: activeBase,
            serverVersion: SERVER_VERSION,
            updatedAt: new Date().toISOString(),
            credentials: secretsSummary(),
            sessionGoal: goalView(ctx, focusSession),
            stateSource: source,
            sessionUsage: (() => {
              // Un plafond horaire appartient à une session. La vue globale
              // ne peut pas reprendre le plafond du premier suivi de la liste.
              if (!focusSession) return null
              const list = visibleWatchers
              const usage = list.length === 0 ? null : sessionWakesLastHour(list, focusSession)
              const cap = list.length === 0 ? null : (Number(list[0].sessionMaxWakes) || 12)
              const capped = countCapped(list)
              if (usage === null) return null
              const suggest = suggestSessionCap({ used: usage, cap, capped })
              return { used: usage, cap, capped, suggest }
            })(),
            installedVersion: installedVersion(),
            runningVersion: SERVER_VERSION,
            triageSignals: TRIAGE_SIGNALS,
            // issue 159 : dans un périmètre sans veille GitHub la sonde est ignorée — on
            // n'expose ni le résultat précédent (il vient d'un autre périmètre) ni null
            // (côté client null = « vérification en cours ») : état « sans objet » explicite.
            tokenScopes: needsGh ? (scopesCache.value || null) : { ok: null, skipped: serverCopy(brand.locale)('fr.aucune_veille_github') },
            isolation: isolationReport(visibleWatchers),
            sessionTitle: sessionTitle(focusSession),
            retryPolicy: { budgetAttempts: RETRY_BUDGET_ATTEMPTS, slowCapMinutes: RETRY_SLOW_CAP_MINUTES },
            defaults: { sessionMaxWakes: DEFAULT_SESSION_WAKES, maxWakesPerHour: DEFAULT_WAKES_PER_HOUR, isolateKeepDays: DEFAULT_ISOLATE_KEEP_DAYS, batchLimit: DEFAULT_BATCH_LIMIT },
            // Référence issue #11.
            brandName: brand.brandName,
            locale: brand.locale,
            defaultAckLabels: Object.fromEntries(Object.entries(brand.defaultAckLabels).map(([key, name]) => [key, displayAckLabel(name)])),
            watchers: watchers.map((w) => ({
              receipt: receiptState(w),
              ...w,
              goal: focusSession || scope.explicitGlobal ? goalView(ctx, w.sessionId) : null,
            })),
          }
          stateBody.modular = buildModularProjection(
            focusSession ? scopeModularStateToSession(state, focusSession) : state,
            ctx, brand.locale,
            // Issue #149 : première utilisation seulement pour un profil neuf lu avec
            // succès dont les routes sont montées — état corrompu ou montage en échec
            // => réponse incomplète (collections inconnues), jamais « première utilisation ».
            { firstRunAllowed: source !== 'corrupt' && modularRoutesMounted(state) },
          )
          if (scope.legacyGlobal) stateBody.modular = { ...stateBody.modular, draft: null }
          // La vue distante ne participe ni aux sondages ni aux commandes.
          // L’inclure dans l’ETag pour ne pas conserver un accès révoqué.
          if (canShare) {
            stateBody.sharing = sharing
            const shared = sharedWatches(profile, focusSession)
            if (shared.length) stateBody.shared = shared
          }
// ETag/304 : le panneau interroge /state toutes les 5 secondes ; sans changement, inutile de renvoyer tout le JSON —
// c’est ce qu’on fait nous-mêmes avec GitHub, sauf que le sens est inversé (ici nous sommes le serveur).
// Base : la RFC 9110 §15.4.5 veut qu’une 304 n’ait pas de corps ; le client conserve son cache local.
          const payload = JSON.stringify(stateBody)
          // #111 : updatedAt **et** l'âge relatif (sinceMs/reason) sont exclus de l'empreinte —
          // voir computeStateETag. À état d'alerte constant → même ETag → 304.
          const etag = computeStateETag(stateBody)
          res.setHeader('etag', etag)
          const inm = String((req.headers && req.headers['if-none-match']) || '')
          if (inm && inm.split(',').map((v) => v.trim()).includes(etag)) {
            res.statusCode = 304
            res.end()
            return
          }
          res.statusCode = 200
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.setHeader('cache-control', 'no-store')
          res.end(payload)
        },
      })
      addRoute({
        kind: 'exact',
        path: '/session-superagent/client-note',
        handler: (req, res) => {
          const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
          const key = String(url.searchParams.get('key') || '')
          if (CLIENT_NOTE_KEYS.has(key)) {
            record('note:' + key, String(url.searchParams.get('value') || '').slice(0, 300))
          }
          res.statusCode = 204; res.end()
        },
      })
      addRoute({
        kind: 'exact',
        path: '/session-superagent/client-error',
        handler: (req, res) => { record('error', String(req.url).slice(0, 400)); res.statusCode = 204; res.end() },
      })
      const MAX_BODY_BYTES = 64 * 1024
      const INVALID_JSON_BODY = Symbol('invalid-json-body')
      const INVALID_JSON_BODY_TEXT = say('fr.corps_requete_doit_etre_objet_json')
      const readBody = (req, res, strict = false, { requireBody = false } = {}) => new Promise((resolve) => {
        const chunks = []
        let bytes = 0
        let aborted = false
        req.on('data', (chunk) => {
          if (aborted) return
          bytes += chunk.length
          if (bytes > MAX_BODY_BYTES) {
            aborted = true
            try { res.statusCode = 413; res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify({ error: say`request body too large` })) } catch {   }
            try { req.destroy() } catch {   }
            resolve(null)
            return
          }
          chunks.push(chunk)
        })
        req.on('end', () => {
          if (aborted) return
          try {
            const raw = decodeBody(truncateUtf8(Buffer.concat(chunks), 64 * 1024))
            // #137 : requireBody — un corps vide doit être refusé (pas dévié vers {}),
            // pour la route commande outbox qui exige un corps JSON valide.
            const parsed = JSON.parse(requireBody ? raw : raw || '{}')
            if (strict && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
              resolve(INVALID_JSON_BODY)
              return
            }
            resolve(parsed)
          } catch { resolve(strict ? INVALID_JSON_BODY : {}) }
        })
        req.on('error', () => resolve(strict ? INVALID_JSON_BODY : {}))
      })
      const json = (res, code, body) => {
        res.statusCode = code
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(body))
      }

      const readRequestOrigin = (value, protocol, authorityOnly = false) => {
        if (typeof value !== 'string' || /[\s\\]/.test(value)) return null
        try {
          const url = new URL(protocol ? protocol + '//' + value : value)
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
          if (authorityOnly && !/^[a-z0-9.[\]:-]+$/i.test(value)) return null
          return url
        } catch {
          return null
        }
      }
      const allowedWriteOrigin = (headers) => {
        const { origin, referer, host, 'sec-fetch-site': site } = headers
        if (site === 'cross-site' || site === 'same-site') return false
        if (origin === undefined && referer === undefined) return site === undefined
        try {
          const listener = readRequestOrigin(httpServer.getOrigin?.())
          if (!listener) return false
          const target = readRequestOrigin(headers[':authority'] ?? host, listener.protocol, true)
          if (!target) return false
          if (target.host !== listener.host) {
            if (target.hostname !== 'localhost' || target.port !== listener.port
              || !['127.0.0.1', '[::1]'].includes(listener.hostname)) return false
          }
          const source = readRequestOrigin(origin === undefined ? referer : origin)
          if (!source || source.origin !== target.origin) return false
          return origin === undefined || /^https?:\/\/[a-z0-9.[\]:-]+$/i.test(origin)
        } catch {
          return false
        }
      }
      const guardWrite = (req, res) => {
        if (!allowedWriteOrigin(req.headers)) {
          json(res, 403, { error: say`cross-origin request refused` })
          return false
        }
        return true
      }

      addRoute({
        kind: 'exact',
        path: '/session-superagent/tickets',
        handler: async (req, res) => {
          if (req.method === 'GET') {
            const scope = requestSessionScope(req, undefined, say)
            if (scope.error) return json(res, 400, { error: scope.error })
            const state = readState()
            const view = buildModularProjection(scope.sessionId ? scopeModularStateToSession(state, scope.sessionId) : state, ctx, brand.locale,
              { firstRunAllowed: stateSource !== 'corrupt' && modularRoutesMounted(state) })
            return json(res, 200, { records: view.records, execution: view.execution })
          }
          if (req.method !== 'POST') return json(res, 405, { error: say`method not allowed` })
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res)
          if (!body) return
          const scope = requestSessionScope(req, body, say)
          if (scope.error) return json(res, 400, { error: scope.error })
          const action = String(body.action || '')
          const ticketId = String(body.ticketId || '')
          if (!['resume', 'stop', 'pause-processing', 'resume-processing'].includes(action)) return json(res, 400, { error: say`action must be resume, stop, pause-processing or resume-processing` })
          const state = readState()
          if (action === 'pause-processing' || action === 'resume-processing') {
            if (scope.sessionId) return json(res, 403, { error: say`processing pause requires global scope`, code: 'global_scope_required' })
            // #93 : persister d'abord, confirmer ensuite. writeState n'élève pas — en cas
            // d'échec il attache writeError à l'ancien état et le retourne. Sans ce
            // contrôle, un répertoire d'état non inscriptible rend 200 { ok: true,
            // paused: false } alors que rien n'est persisté (même contrat que la route
            // draft et la pause de watcher #44).
            const next = commitModularState(modularVersionOf(state), (disk) => ({ ...disk, executorPaused: action === 'pause-processing' }))
            if (next && next.writeError) {
              const why = String((next.writeError && next.writeError.message) || 'write error')
              return json(res, 409, { ok: false, code: 'state_write_failed', error: say('fr.interrupteur_execution_non_applique_ecriture_etat', why) })
            }
            if (action === 'resume-processing') {
              // #90 : les messages mis en file pendant la pause (classify → deferred,
              // exclus du claim) ne sont relancés par aucun timer. Sans flush ici, la
              // reprise ne bascule que le drapeau et le message reste pending (attempts
              // 0) jusqu'à un POST /outbox explicite. La reprise déclenche donc
              // elle-même le flush global — seulement après persistance (#93) — et
              // rapporte le settled. Idempotent par construction : les messages sent
              // ne sont pas re-claimés, deux reprises successives ne dupliquent pas.
              let flushed = 0
              let flushError = null
              try {
                const report = await workerOutbox(ctx).flush({ limit: 100, select: workerMessage })
                flushed = report.sent
              } catch (error) {
                flushError = String(error && error.message || error)
              }
              return json(res, 200, { ok: true, paused: next.executorPaused === true, flushed, ...(flushError ? { flushError } : {}) })
            }
            return json(res, 200, { ok: true, paused: next.executorPaused === true })
          }
          const ticket = state.tickets && state.tickets[ticketId]
          if (!ticket) return json(res, 404, { error: say`ticket not found: ${ticketId}` })
          if (scope.sessionId && !ticketBelongsToSession(state, ticket, scope.sessionId)) {
            return json(res, 403, { error: say`cross-session Ticket write refused`, code: 'cross_session_write', ticketId })
          }
          const assignment = state.assignments && state.assignments[ticket.assignmentId]
          const mode = assignment && String(assignment.sessionId).startsWith('worker-') ? 'worker' : 'inline'
          if (action === 'resume' && mode === 'inline') {
            const agents = agentsService(ctx)
            const live = agents && typeof agents.get === 'function' ? agents.get(ticket.ownerSessionId) : null
            if (!live) return json(res, 409, { error: say`resume session is missing; Ticket remains ended`, ticket })
            const gate = decideWake(live.status, await runningSubagents(ctx, ticket.ownerSessionId))
            if (!gate.ok) return json(res, 409, { error: say`resume session is busy; Ticket remains ended`, ticket })
          }
          try {
            const stop = action === 'stop' ? prepareRuntimeCompletion(ctx, ticketId, {
              reason: 'human-stop', eventId: String(body.eventId || `stop:${Date.now()}`),
            }, ticket.assignmentId ?? null, scope.sessionId) : null
            const result = await mutateRuntime(async (current) => {
              if (scope.sessionId && !ticketBelongsToSession(current, current.tickets && current.tickets[ticketId], scope.sessionId)) {
                const error = new Error(say`cross-session Ticket write refused`)
                error.code = 'CROSS_SESSION_WRITE'
                throw error
              }
              if (stop) return stop(current)
              return routeRuntimeEvent(current, {
                threadKey: ticket.threadKey,
                id: String(body.eventId || `resume:${Date.now()}`),
                type: 'resume', actor: 'human', body: String(body.body || say`manual resume`),
              }, {
                mode, sessionId: scope.sessionId || ticket.ownerSessionId, workdir: ticket.workdir || process.cwd(), deferExecution: true,
              })
            })
            if (result.writeError) throw new Error(result.writeError.message)
            const publicAssignment = result.assignment ? projectAssignmentRecord(result.assignment) : result.assignment
            if (action === 'resume' && mode === 'worker') {
              // #89 : l'identifiant d'envoi dérive du même événement que le routage
              // (body.eventId), pas d'une horloge indépendante : deux requêtes
              // identiques portent alors le même id, l'enqueue conserve la première
              // ligne (status 'duplicate') et la reprise rejouée retrouve le reçu
              // existant sans relancer le worker. À défaut d'eventId, le resumeCount
              // post-routage identifie la reprise logique — il s'incrémente à chaque
              // reprise acceptée, donc une reprise légitime reste livrable. Aucun
              // doublon n'étant mis en file, le compteur flushed (#90) reste exact.
              const resumeKey = body.eventId ? String(body.eventId) : 'count:' + (Number(result.ticket && result.ticket.resumeCount) || 0)
              const id = 'resume:' + createHash('sha1').update(ticketId + ':' + resumeKey).digest('hex').slice(0, 24)
              const host = workerOutbox(ctx)
              const queued = await host.enqueue({
                id, ticketId, channel: { type: 'worker', assignmentId: result.assignment.id, repo: ticket.threadKey, number: ticket.threadKey },
                body: renderRuntimePrompt('resume', { ticketId, reason: String(body.body || say`manual resume`) }, { locale: brand.locale }),
              })
              const duplicate = queued.status === 'duplicate'
              if (readState().executorPaused === true) {
                return json(res, 202, { ok: true, ticket: result.ticket, assignment: publicAssignment, queued: true, duplicate })
              }
              await host.flush({
                ticketId, limit: 4,
                select: (root, message) => workerMessage(root, message) &&
                  (!scope.sessionId || outboxBelongsToSession(root, message, scope.sessionId)),
              })
              const stored = (await host.read()).outbox.find((message) => message.id === id)
              if (stored?.status !== 'sent') return json(res, 409, { error: say`worker resume was not settled` })
              return json(res, 200, { ok: true, ticket: result.ticket, assignment: publicAssignment, queued: false, duplicate, receipt: { id: stored.id, status: stored.status } })
            } else if (action === 'resume') {
              const prompt = renderRuntimePrompt('resume', { ticketId, reason: String(body.body || say`manual resume`) }, { locale: brand.locale })
              wakeMerged(ctx, result.ticket.ownerSessionId, prompt, (delivery) => {
                if (delivery && (delivery.ok || delivery.queued === true)) return
                mutateRuntime((current) => {
                  const latest = current.tickets && current.tickets[ticketId]
                  if (!latest || latest.assignmentId !== result.assignment.id) return { state: current }
                  return completeRuntimeTicket(current, ticketId, {
                    mode: 'inline', reason: 'resume-delivery-failed', eventId: `resume-failed:${ticketId}:${Date.now()}`,
                    detail: String(delivery && delivery.reason || say`resume delivery failed`),
                  })
                }).catch(() => {})
              }, 'resume:' + ticketId, brand.brandName, null, say)
            }
            return json(res, action === 'resume' && mode === 'inline' ? 202 : 200, { ok: true, ticket: result.ticket, assignment: publicAssignment, queued: action === 'resume' && mode === 'inline' })
          } catch (error) {
            return json(res, error && error.code === 'CROSS_SESSION_WRITE' ? 403 : 409, { error: String(error && error.message || error) })
          }
        },
      })
      addRoute({
        kind: 'exact',
        path: '/session-superagent/outbox',
        handler: async (req, res) => {
          if (req.method === 'GET') {
            const scope = requestSessionScope(req, undefined, say)
            if (scope.error) return json(res, 400, { error: scope.error })
            const state = readState()
            const view = buildModularProjection(scope.sessionId ? scopeModularStateToSession(state, scope.sessionId) : state, ctx, brand.locale,
              { firstRunAllowed: stateSource !== 'corrupt' && modularRoutesMounted(state) })
            return json(res, 200, { outbox: view.records.outbox })
          }
          if (req.method !== 'POST') return json(res, 405, { error: say`method not allowed` })
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res, true, { requireBody: true })
          if (body === null) return // readBody a déjà répondu 413 (corps trop volumineux)
          if (body === INVALID_JSON_BODY) return json(res, 400, { ok: false, code: 'invalid_body', error: INVALID_JSON_BODY_TEXT })
          const scope = requestSessionScope(req, body, say)
          if (scope.error) return json(res, 400, { error: scope.error })
          const ticketId = String(body.ticketId || '').trim()
          try {
            const host = runtimeOutbox(ctx, Array.isArray(options.providers) ? options.providers : [])
            if (!scope.sessionId) {
              const report = await host.flush({ limit: 100, ...(ticketId ? { ticketId } : {}) })
              return json(res, report.failed > 0 ? 409 : 200, report)
            }
            const state = readState()
            const scoped = scopeModularStateToSession(state, scope.sessionId)
            const ownedOutboxIds = new Set(modularOutboxRows(scoped).map((message) => message.ticketId).filter(Boolean))
            if (ticketId) {
              const ticket = state.tickets && state.tickets[ticketId]
              if (ticket && !ownedOutboxIds.has(ticketId) && !ticketBelongsToSession(state, ticket, scope.sessionId)) {
                return json(res, 403, { error: say`cross-session Outbox flush refused`, code: 'cross_session_write', ticketId })
              }
              if (!ticket && !ownedOutboxIds.has(ticketId)) return json(res, 404, { error: say`Outbox Ticket not found: ${ticketId}` })
            }
            // Référence #91.
            const ids = ticketId ? [ticketId] : [...ownedOutboxIds]
            const reports = []
            const select = forSession(scope.sessionId)
            for (const id of ids) reports.push(await host.flush({ ticketId: id, limit: 100, recover: true, select }))
            const finalState = readState()
            const finalRows = modularOutboxRows(scopeModularStateToSession(finalState, scope.sessionId))
            const results = reports.flatMap((report) => report.results || [])
            const sent = results.filter((result) => result.status === 'sent').length
            const failed = results.filter((result) => result.status === 'failed').length
            const stale = results.filter((result) => result.status === 'stale').length
            const alreadySent = results.filter((result) => result.status === 'sent' && result.alreadySent).length
            const nextAt = reports.map((report) => report.nextAt).filter(Boolean).sort()[0] || null
            const report = {
              status: reports.length === 1 ? reports[0].status : failed ? 'failed' : sent ? 'sent' : 'empty',
              queueStatus: reports.length === 1 ? reports[0].queueStatus : (ids.length ? null : 'empty'),
              state: {
                outboxVersion: finalState.outbox && finalState.outbox.outboxVersion || 1,
                revision: modularVersionOf(finalState),
                outbox: finalRows,
              },
              recovery: null,
              recoveredIds: reports.flatMap((report) => report.recoveredIds || []),
              results,
              sent,
              failed,
              stale,
              alreadySent,
              nextAt,
            }
            return json(res, failed > 0 ? 409 : 200, report)
          } catch (error) {
            return json(res, 409, { error: String(error && error.message || error) })
          }
        },
      })
      addRoute({
        kind: 'exact',
        path: '/session-superagent/draft',
        handler: async (req, res) => {
          if (req.method === 'GET') {
            const scope = requestSessionScope(req, undefined, say)
            if (scope.error) return json(res, 400, { error: scope.error })
            const state = readState()
            const draft = scope.sessionId
              ? scopeModularStateToSession(state, scope.sessionId).draft
              : scope.explicitGlobal ? selectTicketDraft(state) : null
            return json(res, 200, { draft })
          }
          if (req.method !== 'POST') return json(res, 405, { error: say`method not allowed` })
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res)
          if (!body) return
          const scope = requestSessionScope(req, body, say)
          if (scope.error) return json(res, 400, { error: scope.error })
          const ticketId = String(body.ticketId || '').trim()
          if (!ticketId) return json(res, 400, { error: say`ticketId is required` })
          const revision = body.revision === undefined ? 0 : Number(body.revision)
          if (!Number.isSafeInteger(revision) || revision < 0) return json(res, 400, { error: say`revision must be a non-negative integer` })
          try {
            for (let attempt = 0; attempt < 4; attempt += 1) {
              let refusal
              let draft
              const refuse = (status, payload) => {
                refusal = { status, payload }
                return ABORT_MODULAR_MUTATION
              }
              const next = commitModularState(modularVersionOf(readState()), (disk) => {
                // Vérifier le propriétaire et la révision sur l’état verrouillé qui sera modifié.
                if (scope.sessionId) {
                  const ticket = disk.tickets && disk.tickets[ticketId]
                  if (!ticket) return refuse(404, { error: say`ticket not found: ${ticketId}` })
                  if (!ticketBelongsToSession(disk, ticket, scope.sessionId)) {
                    return refuse(403, { error: say`cross-session draft write refused`, code: 'cross_session_write', ticketId })
                  }
                }
                const empty = { ticketId, body: '' }
                const current = selectTicketDraft(disk, (id) => id === ticketId) || createDraft(empty)
                if (revision !== current.revision) {
                  return refuse(409, { error: say`draft revision conflict`, currentRevision: current.revision, expectedRevision: revision })
                }
                const nextRevision = current.revision + 1
                draft = body.clear === true
                  ? clearDraft(current, { saved: empty, revision: nextRevision })
                  : editDraft(current, { ticketId, body: String(body.body || '') }, { revision: nextRevision })
                return storeTicketDraft(disk, draft)
              })
              if (refusal) return json(res, refusal.status, refusal.payload)
              if (!next.writeError) return json(res, 200, { draft })
              // Écrire sur un autre ticket peut faire avancer le compteur CAS partagé sans modifier la révision de ce brouillon.
              if (attempt === 3 || next.writeError.code !== 'MODULAR_CAS_CONFLICT') {
                return json(res, 409, { error: next.writeError.message })
              }
            }
          } catch (error) {
            return json(res, 400, { error: String(error && error.message || error) })
          }
        },
      })

      // Pour créer ou modifier une veille, le panneau doit transmettre
      // l’identifiant de la session à laquelle il est rattaché.
      addRoute({
        kind: 'exact',
        path: '/session-superagent/watch',
        handler: async (req, res) => {
          if (req.method !== 'POST') return json(res, 405, { error: say`method not allowed` })
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res)
          if (!body) return
          // Le partage impose une cible complète dans le seul corps JSON.
          if (body.action === 'share-preview' || body.action === 'share-apply') {
            const result = await shareFromPanel(ctx, req, body)
            return json(res, result.status, result.body)
          }
          const scope = requestSessionScope(req, body, say)
          const preview = body.action === 'previewAccess'
          const checked = ['expectedProjectId', 'expectedAccountId', 'expectedTarget'].some(key => Object.hasOwn(body, key))
          if (scope.error) return json(res, 400, { ...(preview || checked ? { ok: false, code: 'invalid_session' } : {}), error: scope.error })
          let access
          if (preview || checked) {
            if (checked && ((!preview && (body.action || (body.watchKind || body.kind) !== 'repository')) ||
                body.expectedProjectId === undefined || body.expectedAccountId === undefined)) {
              return json(res, 400, { ok: false, code: 'invalid_identity', error: 'Le diagnostic exige le projet et le compte de la veille de dépôt.' })
            }
            const result = await diagnosticForWatch(ctx, scope.sessionId, body, gitlabHosts, say)
            if (preview || !result.body.ok) return json(res, result.status, result.body)
            access = result.body
          }
          if (body.action === 'simulate') {
            try {
              const decision = simulateRepositoryEvent(repositoryRule(body.repositoryRule), body.event, body.previousFailure)
              return json(res, 200, { ok: true, decision })
            } catch (error) {
              return json(res, 400, { ok: false, error: error.message })
            }
          }
          // Les actions pause, resume et delete ciblent une veille existante par son identifiant.
          // En l’absence d’action, créer une veille par défaut.
          if (body.action) {
            const action = String(body.action)
            const id = String(body.id || '')
            const state = readState()
            const target = state.watchers && state.watchers[id]
            if (action === 'mark-read') {
              const result = markNotificationsRead(ctx, target, scope.sessionId, body)
              return json(res, result.status, result.body)
            }
            if (scope.sessionId && target && !canManageWatcher(target, scope.sessionId)) {
              return json(res, 403, { error: say`cross-session watcher write refused`, code: 'cross_session_write', id })
            }
            const expectedActionRevision = body.expectedActionRevision
            if (expectedActionRevision !== undefined && (!target || expectedActionRevision !== watchActionRevision(target))) {
              return json(res, 409, { ok: false, code: 'watcher_changed',
                error: 'Ce suivi a changé. Actualisez la liste et vérifiez ses réglages avant de recommencer.' })
            }
            if (body.createdAt && target?.createdAt !== body.createdAt) return json(res, 409, { error: 'Cette veille a été remplacée. Actualisez la liste.' })
            if (action === 'export-rule') {
              if (!isRepository(target)) return json(res, 404, { error: 'Veille de dépôt introuvable.' })
              try {
                // Reconstituer uniquement les paramètres autorisés. Aucune
                // identité, destination, référence de dépôt ou décision privée.
                const rule = repositoryRule(target.repositoryRule)
                const data = JSON.stringify(rule)
                if (hasSecret(data) || /https?:\/\/[^/\s"]+@|(?:password|token|secret|api[_-]?key)\s*[:=]/i.test(data)) {
                  return json(res, 400, { error: 'Export refusé. Un filtre semble contenir un identifiant confidentiel.' })
                }
                return json(res, 200, { ok: true, repositoryRule: rule })
              } catch {
                return json(res, 400, { error: 'Export impossible. Vérifiez la règle.' })
              }
            }
            if (body.catchUp !== undefined && (action !== 'resume' || !isRepository(target) || body.catchUp !== 'journal')) {
              return json(res, 400, { error: 'Option de rattrapage inconnue pour cette veille.' })
            }
            if (action === 'poll') {
              const entry = target
              if (!entry) return json(res, 404, { error: say('fr.veille_introuvable_actualisez_panneau_une_autre', id), code: 'unknown_watcher' })
              if (!isEnabled(entry)) return json(res, 409, { error: migrationPause(state, entry) || say('fr.cette_veille_est_pause_cliquez_sur'), code: 'paused' })
              if (inFlight.has(id)) return json(res, 409, { error: say('fr.sondage_precedent_est_toujours_cours_reessayez'), code: 'in_flight', id })
              // Référence PR #65.
              runManualPoll(entry)
              return json(res, 202, { ok: true, action, id, polling: true })
            }
            const expectedWatcher = { id, before: target && { ...target }, expectedActionRevision }
            const result = applyWatcherAction(state, { action, id }, say)
            if (!result.ok) return json(res, result.code === 'migration_pending' ? 409 : 400, result)
            // #47 : n'écrire que les changements de l'opération — pas l'instantané
            // complet relu en début de handler, qui rollbackerait une pause
            // concurrente prise sur un autre watcher (écrasement de snapshot périmé).
            const minimal = { watchers: {} }
            if (!result.deleted) minimal.watchers[id] = state.watchers[id]
            if (result.deleted) {
              // Une suppression concurrente doit prévaloir sur le résultat de la lecture en cours.
              minimal.deleted = { [id]: new Date().toISOString() }
            }
            // #44 : persister d'abord, planifier ensuite — une erreur d'écriture
            // durable doit produire un échec visible, sans démarrer/arrêter de
            // timer ni rendre ok:true (même contrat que watch_start).
            const saved = writeState(minimal, { expectedWatcher,
              ...(body.catchUp === 'journal' ? { quietResumeId: id } : {}) })
            if (['watcher_changed', 'migration_pending'].includes(saved?.writeError?.code)) {
              return json(res, 409, { ok: false, code: saved.writeError.code, error: saved.writeError.message })
            }
            if (saved && saved.writeError) {
              const why = String((saved.writeError && saved.writeError.message) || 'write error')
              return json(res, 500, { ok: false, code: 'state_write_failed', id, error: say('fr.operation_non_appliquee_ecriture_etat_impossible', why) })
            }
            if (result.deleted || !isEnabled(result)) stopWatcher(id)
            if ((result.enabled === true || String(result.enabled) === 'true') && state.watchers[id]) {
              startWatcher(state.watchers[id])
              runManualPoll(state.watchers[id])
            }
            return json(res, 200, result)
          }
          // #30 : les hôtes GitLab déclarés rendent leurs URL reconnaissables.
          // Un ancien client peut encore envoyer la forme courte du nom
          // public lors de l'édition. Seul le couple clé + génération fait foi.
          const opened = body.id && body.createdAt ? readState().watchers?.[body.id] : null
          const publicEdit = opened?.provider === 'gitlab' && !instanceName(opened) && opened.createdAt === body.createdAt &&
            body.repo === 'gitlab:' + opened.repo
          const spec = parseRepoSpec(publicEdit ? 'gitlab://gitlab.com/' + opened.repo : body.repo, say, { gitlabHosts })
          if (!spec.ok) return json(res, 400, { error: spec.error })
          const repo = spec.repo
          const provider = spec.provider
          const sessionId = scope.sessionId
          if (sessionId.length > 200) return json(res, 400, { error: say`sessionId too long (max 200)` })
          if (!sessionId) return json(res, 400, { error: say`sessionId is required (open the panel in the session that should be woken)` })
          // Une minuterie peut arriver après la libération de son contexte Cordis.
          const agentsHere = agentsService(ctx)
          const canReachSessions = agentsHere && typeof agentsHere.get === 'function'
          if (!canReachSessions) {
            json(res, 503, { ok: false, error: say('fr.instance_plugin_ete_arretee_rechargez_dsh') })
            return
          }
          const intervalSec = Math.max(30, Math.min(3600, Math.round(Number(body.intervalSec) || 60)))
          const state = readState()
          state.watchers = state.watchers || {}
          const watchKind = String(body.watchKind || body.kind || 'issue')
          if (!['pr', 'issue', 'repository'].includes(watchKind)) return json(res, 400, { error: 'Type de suivi inconnu.' })
          const isPrWatch = watchKind === 'pr'
          const isRepoWatch = watchKind === 'repository'
          if (isRepoWatch && provider === 'gitee') return json(res, 400, { error: 'Le suivi du dépôt complet est disponible sur GitHub et GitLab.' })
          // Référence #30.
          const id = watcherKeyFor(state, spec, isRepoWatch ? 'repo:' : isPrWatch ? 'pr:' : '', sessionId, gitlabHosts)
          const existing = state.watchers && state.watchers[id]
          if (existing && body.createOnly === true) {
            return json(res, 409, { error: 'Cette veille existe déjà pour cette session. Choisissez une autre destination ou modifiez le suivi existant.' })
          }
          // Les sources injectées par l'hôte peuvent avoir un identifiant sans préfixe.
          const extension = existing && body.repo === repo && existing.repo === repo && !['github', 'gitlab', 'gitee'].includes(forgeName(existing))
            && options.providers?.some(p => p.name === existing.provider || p.id === existing.provider)
          if (body.id && (body.id !== id || !existing || (body.createdAt && existing.createdAt !== body.createdAt))) return json(res, 409, { error: 'La cible de la veille a changé.' })
          if (existing && ((!extension && !sameProject(existing, spec)) || isContribution(existing) !== isPrWatch || isRepository(existing) !== isRepoWatch)) return json(res, 409, { error: TARGET_CONFLICT })
          if (existing && existing.sessionId !== sessionId) {
            return json(res, 403, { error: say`watcher id ownership mismatch`, code: 'cross_session_write', id })
          }
          const created = !existing
          if (body.enabled === undefined ? created : isEnabled({ enabled: body.enabled })) {
            const reason = migrationConflict(state, id, { ...spec, sessionId, kind: watchKind, projectId: access?.projectId })
            if (reason) return json(res, 409, { ok: false, code: 'migration_pending', error: reason })
          }
          if (created) {
            const mine = Object.values(state.watchers).filter((w) => w && w.sessionId === sessionId && w.enabled !== false)
            if (mine.length >= MAX_WATCHERS_PER_SESSION) {
              return json(res, 429, { error: say('fr.une_session_accepte_plus_veilles_actives', MAX_WATCHERS_PER_SESSION, mine.length) })
            }
            if (Object.keys(state.watchers).length >= MAX_WATCHERS_TOTAL) {
              return json(res, 429, { error: say('fr.nombre_total_veilles_est_limite', MAX_WATCHERS_TOTAL) })
            }
          }
          if (body.executionMode !== undefined && !['inline', 'worker'].includes(String(body.executionMode))) {
            return json(res, 400, { error: say`executionMode must be inline or worker` })
          }
          // Comparer la règle à celle vue à l'ouverture du formulaire. Le contrôle
          // expectedWatcher sous verrou couvre ensuite la fenêtre jusqu'à l'écriture.
          if (body.expectedRepositoryRule !== undefined) {
            if (!isRepoWatch || body.repositoryRule === undefined) {
              return json(res, 400, { error: 'Cette comparaison nécessite la modification d’une règle de dépôt.' })
            }
            let expected
            try { expected = repositoryRule(body.expectedRepositoryRule) }
            catch (error) { return json(res, 400, { error: error.message }) }
            if (!existing || !isDeepStrictEqual(existing.repositoryRule, expected)) {
              return json(res, 409, { ok: false, code: 'watcher_changed',
                error: 'Cette règle a changé dans une autre fenêtre. Actualisez la règle avant de la modifier.' })
            }
          }
          const expectedWatcher = { id, before: existing && { ...existing } }
          const entry = state.watchers[id] || {
            id, repo, provider, sessionId, cursor: null, seen: {}, lastReported: {},
            // #30 : instance GitLab personnalisée (champ absent pour gitlab.com).
            ...(spec.host ? { host: spec.host } : {}),
            executionMode: 'inline',
            cooldownMs: 180000, createdAt: new Date().toISOString(),
            filters: normalizeFilters(), batchLimit: 5, maxWakesPerHour: 6,
            wakeTimes: [], consecutiveFailures: 0, ackLabel: defaultAckLabel(provider, brand.defaultAckLabels),
            isolated: false, workdir: null,
          }
          if (!extension) entry.provider = provider
          if (isRepoWatch) {
            entry.kind = 'repository'
            try {
              entry.repositoryRule = repositoryRule(body.repositoryRule === undefined ? entry.repositoryRule : body.repositoryRule)
            } catch (error) { return json(res, 400, { ok: false, error: error.message }) }
          } else if (body.repositoryRule !== undefined) return json(res, 400, { error: 'Sélectionnez le suivi du dépôt entier.' })
          if (body.executionMode !== undefined) entry.executionMode = String(body.executionMode)
          // #115 : la valeur par défaut (60) ne sintroduit quà la CRÉATION. À la mise à jour,
          // body.intervalSec omis (le panneau n'envoie que les champs modifiés — ex. l'objectif
          // seul) → préserver lintervalle existant ; le réinitialiser à 60 multiplierait par 10
          // la fréquence de poll. `body.intervalSec !== undefined` (et non valeur falsy) détecte
          // « fourni » vs « omis » — une mise à jour explicite à 30 reste respected.
          entry.intervalSec = body.intervalSec !== undefined
            ? intervalSec
            : Math.max(30, Math.min(3600, Math.round(Number(entry.intervalSec) || 60)))
          if (isPrWatch) {
            entry.kind = 'pr'
            if (!entry.seenComments || typeof entry.seenComments !== 'object' || Array.isArray(entry.seenComments)) {
              entry.seenComments = {}
            }
            entry.audit = body.audit === undefined ? entry.audit === true : body.audit === true
            entry.adversarialAudit = body.adversarialAudit === undefined ? entry.adversarialAudit === true : body.adversarialAudit === true
            entry.auditMode = body.auditMode === undefined ? (entry.auditMode === 'inline' ? 'inline' : 'subagent') : (body.auditMode === 'inline' ? 'inline' : 'subagent')
          } else {
            delete entry.seenComments
            delete entry.audit
            delete entry.adversarialAudit
            delete entry.auditMode
          }
          if (typeof body.goal === 'string') entry.goal = body.goal.slice(0, 500)
          entry.filters = mergeFilters(entry.filters, body.filters)
          entry.batchLimit = Math.max(1, Math.min(20, Number(body.batchLimit) || entry.batchLimit || 5))
          entry.maxWakesPerHour = Math.max(1, Math.min(60, Number(body.maxWakesPerHour) || entry.maxWakesPerHour || 6))
          if (body.sessionMaxWakes != null) entry.sessionMaxWakes = Math.max(1, Math.min(60, Number(body.sessionMaxWakes) || DEFAULT_SESSION_WAKES))
          if (typeof body.ackLabel === 'string' && body.ackLabel.trim()) entry.ackLabel = resolveAckLabel(entry.ackLabel, body.ackLabel.trim().slice(0, 60))
          // Interrupteurs de priorité : le client peut désactiver certaines pondérations et ne traiter que selon l’ordre de mise à jour.
          // Issue #116 : fusion champ par champ avec les valeurs persistées — le panneau
          // groupe entier remonterait les valeurs périmées d'un autre éditeur et annulerait
          // sa modification. À la création (aucune entrée persistée), les valeurs par défaut
          // s'appliquent — comportement inchangé.
          if (body.priority && typeof body.priority === 'object') {
            const currentPriority = entry.priority && typeof entry.priority === 'object' ? entry.priority : {}
            entry.priority = {
              reopened: body.priority.reopened === undefined ? currentPriority.reopened !== false : body.priority.reopened !== false,
              comments: body.priority.comments === undefined ? currentPriority.comments !== false : body.priority.comments !== false,
              labels: body.priority.labels === undefined ? currentPriority.labels !== false : body.priority.labels !== false,
              // Désactivé par défaut : aucune source officielle ne confirme que « non attribué = plus urgent »
              unassigned: body.priority.unassigned === undefined ? currentPriority.unassigned === true : body.priority.unassigned === true,
              stale: body.priority.stale === undefined ? currentPriority.stale === true : body.priority.stale === true,
            }
          }
          // Exécution isolée (calquée sur DeepSeek DSec) : chaque réveil ouvre un worktree jetable — on modifie la copie, sans toucher la zone de travail principale
          entry.observe = isRepoWatch ? entry.repositoryRule.delivery === 'observe' : body.observe === undefined ? entry.observe === true : body.observe === true
          entry.isolated = body.isolated === undefined ? entry.isolated === true : body.isolated === true
          if (body.isolateKeepDays != null) entry.isolateKeepDays = Math.max(1, Math.min(30, Number(body.isolateKeepDays) || 3))
          if (body.maxIsolated != null) entry.maxIsolated = Math.max(1, Math.min(50, Number(body.maxIsolated) || 5))
          if (typeof body.activeHours === 'string') {
            const hoursCheck = validateActiveHours(body.activeHours, say)
            if (!hoursCheck.ok) return json(res, 400, { error: hoursCheck.reason })
            entry.activeHours = hoursCheck.normalized || null
          }
          if (typeof body.workdir === 'string' && body.workdir.trim()) {
            const workdir = body.workdir.trim()
            if (!isAbsolute(workdir)) return json(res, 400, { error: say`workdir must be an absolute path` })
            if (!existsSync(workdir)) return json(res, 400, { error: say`workdir does not exist: ${workdir}` })
            entry.workdir = workdir
          }
          else if ((entry.isolated || entry.executionMode === 'worker') && !entry.workdir) {
            const { agent } = findLiveAgent(agentsService(ctx), sessionId)
            entry.workdir = discoveryDirectory(ctx, agent)
            if (!entry.workdir) return json(res, 400, { error: unavailableWorkdir })
          }
          entry.consecutiveFailures = 0
          entry.nextAt = null
          entry.enabled = body.enabled === undefined ? isEnabled(entry) : isEnabled({ enabled: body.enabled })
          if (body.enabled === false || body.enabled === true) {
            entry.lastError = null
            entry.deferReason = null
            entry.lastDeferred = null
            entry.consecutiveFailures = 0
            entry.nextAt = null
          }
          const isNew = created
          if (access) {
            entry.forgeAccount = access.forgeAccount
            entry.forgeRights = access.forgeRights
            entry.projectId = Number.isSafeInteger(Number(access.projectId)) ? Number(access.projectId) : access.projectId
          }
          const warnings = isNew && !access ? await checkNewWatcher(entry, say, watchKind) : []
          state.watchers[id] = migrateV1Watermark(entry)
          // #43 : recréer un id supprimé lève son tombstone (même approche que le revive de watch_start).
          // #47 : n'écrire que le watcher visé — l'instantané complet relu en début de handler
          // rollbackerait une pause concurrente prise sur un autre watcher.
          // #47 (édition) : quand le formulaire ne change pas enabled explicitement, ne pas
          // porter la valeur de l'instantané périmé — la valeur sur disque (éventuellement
          // mise en pause entre-temps) fait foi sous le verrou.
          const writeEntry = { ...state.watchers[id] }
          if (body.enabled === undefined && !created) delete writeEntry.enabled
          const saved = writeState({ watchers: { [id]: writeEntry } }, { revive: [id], expectedWatcher })
          if (['watcher_changed', 'migration_pending'].includes(saved?.writeError?.code)) {
            return json(res, 409, { ok: false, code: saved.writeError.code, error: saved.writeError.message })
          }
          // #44 : persister d'abord, planifier ensuite — une erreur d'écriture durable doit
          // produire un échec visible, sans démarrer de sonde ni rendre ok:true
          // (même contrat que watch_start).
          if (saved && saved.writeError) {
            const why = String((saved.writeError && saved.writeError.message) || 'write error')
            return json(res, 500, { ok: false, code: 'state_write_failed', id, error: say('fr.watcher_non_enregistre_ecriture_etat_impossible', why) })
          }
          const persisted = (saved && saved.watchers && saved.watchers[id]) || entry
          if (isEnabled(persisted)) {
            stopWatcher(id)
            probeAccess(entry).catch(() => {})

            startWatcher(persisted)
          }
          json(res, 200, { ok: true, id, repo, intervalSec: entry.intervalSec, enabled: isEnabled(persisted), warnings })
        },
      })

      // Enregistrer les identifiants saisis dans le répertoire d’état avec les droits 0600.
      // Renvoyer uniquement un résumé masqué.
      addRoute({
        kind: 'exact',
        path: '/session-superagent/credentials',
        handler: async (req, res) => {
          if (req.method !== 'POST') return json(res, 405, { error: say`method not allowed` })
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res)
          if (!body) return
          const next = readSecrets()
          if (typeof body.token === 'string') {
            const token = body.token.trim()
            if (token === '') delete next.token
            else if (!/^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/.test(token)) {
              return json(res, 400, { error: say`token shape not recognized (ghp_… or github_pat_…)` })
            } else next.token = token
          }
          if (typeof body.sshKeyPath === 'string') {
            const keyPath = body.sshKeyPath.trim()
            if (keyPath === '') delete next.sshKeyPath
            else if (!isAbsolute(keyPath)) return json(res, 400, { error: say`sshKeyPath must be absolute` })
            else next.sshKeyPath = keyPath
          }
          if (typeof body.giteeToken === 'string') {
            const gt = body.giteeToken.trim()
            if (gt === '') delete next.giteeToken
            else if (!/^[0-9a-f]{32}$/i.test(gt)) return json(res, 400, { error: say('fr.jeton_gitee_doit_comporter_caracteres_hexadecimaux') })
            else next.giteeToken = gt
          }
          if (typeof body.gitlabToken === 'string') {
            const lt = body.gitlabToken.trim()
            if (lt === '') delete next.gitlabToken
            else if (!/^glpat-[A-Za-z0-9_-]{20,}$/.test(lt)) return json(res, 400, { error: say('fr.jeton_acces_personnel_gitlab_doit_commencer') })
            else next.gitlabToken = lt
          }
          // #30 : jetons par instance GitLab auto-hébergée (hôte → PAT). La clé est
          // normalisée (autorité minuscule, port optionnel) ; une valeur vide supprime
          // le jeton de cette instance. Le jeton gitlab.com reste `gitlabToken`.
          if (body.gitlabHostTokens && typeof body.gitlabHostTokens === 'object' && !Array.isArray(body.gitlabHostTokens)) {
            const map = next.gitlabHostTokens && typeof next.gitlabHostTokens === 'object' && !Array.isArray(next.gitlabHostTokens)
              ? { ...next.gitlabHostTokens } : {}
            for (const [rawHost, rawToken] of Object.entries(body.gitlabHostTokens)) {
              const host = normalizeGitlabHost(rawHost)
              if (!host) return json(res, 400, { error: say('fr.hote_gitlab_invalide', rawHost) })
              const lt = String(rawToken == null ? '' : rawToken).trim()
              if (lt === '') delete map[host]
              // Même validation que le PAT gitlab.com : un jeton mal formé stocké
              // échouerait à chaque sondage avec un message obscur — on refuse ici.
              else if (!/^glpat-[A-Za-z0-9_-]{20,}$/.test(lt)) return json(res, 400, { error: say('fr.jeton_acces_personnel_gitlab_doit_commencer') })
              else map[host] = lt
            }
            next.gitlabHostTokens = map
          }
          if (typeof body.ghConfigDir === 'string') {
            const dir = body.ghConfigDir.trim()
            if (dir === '') delete next.ghConfigDir
            else if (!isAbsolute(dir)) return json(res, 400, { error: say`ghConfigDir must be absolute` })
            else next.ghConfigDir = dir
          }
          next.updatedAt = new Date().toISOString()
          try {
            writeSecrets(next)
          } catch (error) {
            // #45 : une erreur d'écriture durable doit être visible — les anciennes
            // valeurs sont préservées (écriture atomique : rien n'a été rennomé).
            const detail = String((error && error.message) || error).slice(0, 120)
            return json(res, 500, { ok: false, code: 'secrets_write_failed', error: say('fr.echec_enregistrement_des_identifiants_les_valeurs', detail) })
          }
          // #36 : le cache de la sonde GitLab ne survit pas à un changement de jeton —
          // sinon un jeton supprimé resterait « valide » jusqu'à 5 minutes.
          gitlabHealthCache.clear()
          if (typeof body.token === 'string' || typeof body.ghConfigDir === 'string') {
            scopesCache = { at: 0, value: null }
            authStatusCache = { at: 0, text: '' }
          }
          json(res, 200, { credentials: secretsSummary() })
        },
      })

      addRoute({
        kind: 'exact',
        path: '/session-superagent/diagnose',
        handler: (req, res) => {
          if (req.method !== 'GET') return json(res, 405, { error: say`method not allowed` })
          const scope = requestSessionScope(req, undefined, say)
          if (scope.error) return json(res, 400, { error: scope.error })
          const state = readState()
          const mounted = state.server || {}
          const lines = []
          lines.push(say('fr.diagnostic_extension', new Date().toISOString()))
          lines.push(say('fr.version_extension', SERVER_VERSION))
          lines.push(say('fr.hote_dsh_node', String(process.version || '')))
          lines.push(say('fr.protection_des_identifiants', secretsHardened === 'unknown' ? say('fr.aucun_jeton_enregistre') : secretsHardened))
          lines.push(say('fr.routes_chargees_echecs_chemin_date', String(mounted.routes ?? '?'), String((mounted.failed || []).length), String(mounted.base || '-'), String(mounted.at || '-')))
          if ((mounted.failed || []).length > 0) lines.push(say('fr.routes_echec', mounted.failed.join('; ')))
          const entries = watchersForScope(state, scope.sessionId)
          lines.push(say('fr.veilles_configurees', entries.length))
          for (const entry of entries) {
            lines.push(say('fr.intervalle_session_derniere_interrogation_echecs', entry.repo, isEnabled(entry) ? say('fr.active') : say('fr.pause'), entry.intervalSec, String(entry.sessionId || '').slice(0, 20), String(entry.lastPoll || '-'), entry.consecutiveFailures || 0, entry.lastError ? say('fr.erreur_2', (() => {
                const full = String(entry.lastError)
                const cut = full.indexOf(' (')
                if (cut < 0) return full.slice(0, 160)
                const main = full.slice(0, cut).slice(0, 120)
                const hint = full.slice(cut).slice(0, 200)
                return main + hint
              })()) : ''))
          }
          const text = redact(lines.join(String.fromCharCode(10)))
          json(res, 200, { ok: true, text })
        },
      })

      addRoute({
        kind: 'exact',
        path: '/session-superagent/trace',
        handler: async (req, res) => {
          if (req.method !== 'GET') return json(res, 405, { error: say`method not allowed` })
          const scope = requestSessionScope(req, undefined, say)
          if (scope.error) return json(res, 400, { error: scope.error })
          const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
          const repo = url.searchParams.get('repo') || ''
          const number = url.searchParams.get('number') || ''
          const state = readState()
          const list = watchersForScope(state, scope.sessionId).filter(repo ? projectFilter(repo, say, gitlabHosts) : Boolean)
          const traces = list.map((entry) => itemTrace(entry, number)).filter((trace) => trace
            && Boolean(trace.seen || trace.reported || trace.filtered.length || trace.absorbed.length || trace.wakes.length))
          const text = traces.length > 0
            ? formatTraceText(traces, serverCopy(brand.locale))
            : noTraceText(number, repo || null, serverCopy(brand.locale))
          json(res, 200, { ok: true, text, traces })
        },
      })

      addRoute({
        kind: 'exact',
        path: '/session-superagent/gates',
        handler: async (req, res) => {
          if (req.method === 'GET') {
            const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
            const repo = url.searchParams.get('repo') || process.cwd()
            const loaded = loadGateConfig({ repo })
            const scopes = gateScopes(repo)
            const view = brand.locale === 'fr' ? gateDisplayRules(loaded.config, scopes) : null
            if (view) scopes.default.displayRules = view.builtin
            return json(res, 200, { ok: true, repo, sources: loaded.sources, config: loaded.config, scopes, ...(view ? { displayRules: view.effective } : {}) })
          }
          if (req.method !== 'POST') {
            res.setHeader('Allow', 'GET, POST')
            return json(res, 405, { error: say`method not allowed` })
          }
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res, true)
          if (body === null) return
          if (body === INVALID_JSON_BODY) return json(res, 400, { ok: false, code: 'invalid_body', error: INVALID_JSON_BODY_TEXT })
          const scope = String(body.scope || '')
          const checked = validateConfig(body.config)
          if (!checked.ok) return json(res, 400, {
            ok: false, code: 'invalid_config', error: checked.error,
            ...(brand.locale === 'fr' ? { displayError: gateValidationError(checked.error) } : {}),
          })
          try {
            const saved = writeGateConfig(scope, checked.config, { repo: body.repo || process.cwd() })
            return json(res, 200, { ok: true, scope, path: saved.path, config: saved.config })
          } catch (error) {
            return json(res, 400, { ok: false, code: 'save_failed', error: String(error?.message || error) })
          }
        },
      })

      addRoute({
        kind: 'exact',
        path: '/session-superagent/gates/preview',
        handler: async (req, res) => {
          if (req.method !== 'POST') return json(res, 405, { error: say`method not allowed` })
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res, true)
          if (body === null) return
          if (body === INVALID_JSON_BODY) return json(res, 400, { ok: false, code: 'invalid_body', error: INVALID_JSON_BODY_TEXT })
          const repo = body.repo || process.cwd()
          const text = String(body.body || '')
          const trigger = String(body.trigger || 'issue.reply')
          const loaded = loadGateConfig({ repo })
          const first = lintText(text, loaded.config, { trigger, current: body.current })
          const hits = brand.locale === 'fr' && first.hits.length
            ? gateDisplayHits(first.hits, gateDisplayRules(loaded.config, gateScopes(repo)).effective)
            : first.hits
          if (!first.ok || body.semantic !== true) return json(res, 200, { ok: first.ok, trigger, hits, semantic: { skipped: true } })
          const gate = resolveGate({ config: loaded.config, locale: brand.locale })
          const checked = await gate.check({ trigger, text, current: body.current, repo })
          const extra = (checked.hits || []).filter((hit) => !first.hits.some((known) => known.id === hit.id
            && known.severity === hit.severity && known.message === hit.message))
          const semantic = checked.semantic || { skipped: true }
          return json(res, 200, {
            ok: first.ok && checked.ok !== false,
            trigger,
            hits: [...hits, ...extra],
            semantic,
          })
        },
      })

      addRoute({
        kind: 'exact',
        path: '/session-superagent/gates/optimize',
        handler: async (req, res) => {
          if (req.method !== 'POST') return json(res, 405, { error: say`method not allowed` })
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res, true)
          if (body === null) return
          if (body === INVALID_JSON_BODY) return json(res, 400, { ok: false, code: 'invalid_body', error: INVALID_JSON_BODY_TEXT })
          const loaded = loadGateConfig({ repo: body.repo || process.cwd() })
          const semantic = loaded.config.semantic || {}
          try {
            const text = await optimizePrompt(String(body.prompt || semantic.prompt || ''), {
              baseURL: body.baseURL || semantic.baseURL,
              model: body.model || semantic.model,
              locale: brand.locale,
            })
            return json(res, 200, { ok: true, text })
          } catch (error) {
            const detail = String(error?.message || error)
            return json(res, 502, { ok: false, error: 'Échec de la reformulation de la consigne : ' + detail,
              ...(brand.locale === 'fr' ? { displayError: 'Échec de la reformulation de la consigne : ' + (error?.displayMessage || detail) } : {}),
            })
          }
        },
      })

      addRoute({
        kind: 'exact',
        path: '/session-superagent/gates/models',
        handler: async (req, res) => {
          if (req.method !== 'GET') return json(res, 405, { error: say`method not allowed` })
          const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
          const loaded = loadGateConfig({ repo: url.searchParams.get('repo') || process.cwd() })
          const semantic = loaded.config.semantic || {}
          try {
            const models = await listModels({ baseURL: url.searchParams.get('baseURL') || semantic.baseURL, locale: brand.locale })
            return json(res, 200, { ok: true, models })
          } catch (error) {
            return json(res, 200, { ok: false, models: [], error: String(error?.message || error),
              ...(brand.locale === 'fr' && error?.displayMessage ? { displayError: error.displayMessage } : {}),
            })
          }
        },
      })

      addRoute({
        kind: 'exact',
        path: '/session-superagent/update',
        handler: async (req, res) => {
          if (req.method === 'GET') {
            const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
            const value = await checkUpdate(url.searchParams.get('refresh') === '1')
            return json(res, 200, value)
          }
          if (req.method !== 'POST') {
            res.setHeader('Allow', 'GET, POST')
            return json(res, 405, { error: say`method not allowed` })
          }
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res, true)
          if (body === null) return
          if (body === INVALID_JSON_BODY) return json(res, 400, { ok: false, code: 'invalid_body', error: INVALID_JSON_BODY_TEXT })
          const selected = validateUpdateBody(body, say)
          if (!selected.ok) return json(res, 400, selected)

          const versionState = () => {
            const installed = readInstalledVersion()
            return {
              installedVersion: installed,
              runningVersion: SERVER_VERSION,
              needsReload: installed !== null && installed !== SERVER_VERSION,
            }
          }
          let version = selected.version
          if (version === undefined) {
            const checked = await checkUpdate(false)
            if (!isStrictSemver(checked.latest)) {
              return json(res, 503, {
                ...versionState(),
                ok: false,
                code: 'latest_unavailable',
                error: say('fr.impossible_obtenir_une_version_latest_format', checked.error ? say('fr.detail_erreur', redact(String(checked.error))) : ''),
              })
            }
            version = checked.latest
            const before = versionState()
            const installedBaseline = isStrictSemver(before.installedVersion) ? before.installedVersion : SERVER_VERSION
            if (compareSemver(version, installedBaseline) === -1) {
              return json(res, 409, {
                ...before,
                ok: false,
                code: 'downgrade_requires_explicit_version',
                version,
                error: say('fr.version_npm_latest_est_anterieure_version', version, installedBaseline),
              })
            }
          }

          const result = await runExclusiveUpdate({ version, runner: runUpdateAndInvalidateCache, timeoutMs: updateTimeoutMs, say })
          const state = versionState()
          const common = {
            ...state,
            needsReload: state.needsReload || (result.ok === true && version !== SERVER_VERSION),
            version,
            profile: result.profile || null,
            stdout: redact(String(result.stdout || '')),
            stderr: redact(String(result.stderr || '')),
            stdoutTruncated: result.stdoutTruncated === true,
            stderrTruncated: result.stderrTruncated === true,
          }
          if (result.ok === true && result.code === 0) {
            return json(res, 200, {
              ...common,
              ok: true,
              code: 0,
              exitCode: 0,
              message: say('fr.commande_mise_jour_dsh_est_terminee', SERVER_VERSION),
            })
          }
          const code = result.code || 'update_failed'
          const status = code === 'update_in_flight' ? 409
            : code === 'timeout' ? 504
              : ['cli_not_found', 'cli_unsupported', 'profile_unavailable', 'invalid_profile'].includes(code) ? 503
                : 500
          const error = result.error || (typeof code === 'number'
            ? say('fr.commande_mise_jour_dsh_est_terminee_2', code)
            : say('fr.mise_jour_plugin_echoue_installation_reste'))
          return json(res, status, { ...common, ok: false, code, exitCode: typeof code === 'number' ? code : null, error: redact(String(error)) })
        },
      })

      // Définir, modifier ou supprimer l’objectif de session via ctx.goals.
      // Le panneau et la commande /goal de la conversation utilisent le même service,
      // que le panneau interroge à chaque cycle pour relire l’objectif.
      addRoute({
        kind: 'exact',
        path: '/session-superagent/goal',
        handler: async (req, res) => {
          if (req.method !== 'POST') return json(res, 405, { error: say`method not allowed` })
          if (!guardWrite(req, res)) return
          const body = await readBody(req, res)
          if (!body) return
          const sessionId = String(body.sessionId || '').trim()
          if (sessionId.length > 200) return json(res, 400, { error: say`sessionId too long (max 200)` })
          const objective = String(body.objective || '').trim()
          if (!sessionId) return json(res, 400, { error: say`sessionId is required` })
          const goals = typeof ctx.get === 'function' ? ctx.get('goals') : undefined
          const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
          if (!goals || !agents) return json(res, 501, { error: say`this host has no goal service` })
          const agent = agents.get(sessionId)
          if (!agent) return json(res, 404, { error: say`session is not live` })
          try {
            const current = goals.get(agent)
            if (objective === '') {
              if (!current) return json(res, 200, { ok: true, cleared: false, sessionGoal: null })
              goals.clear(agent, current.ref)
              return json(res, 200, { ok: true, cleared: true, sessionGoal: null })
            }
            const view = current
              ? goals.edit(agent, current.ref, { objective })
              : goals.create(agent, { objective })
            return json(res, 200, {
              ok: true,
              sessionGoal: { objective: view.objective, phase: view.phase, revision: view.ref ? view.ref.revision : null },
            })
          } catch (error) {
            return json(res, 400, { error: String((error && error.message) || error) })
          }
        },
      })

      if (failedRoutes.length > 0) {
        const generation = (Number(globalThis[ROUTE_GEN_KEY]) || 1) + 1
        globalThis[ROUTE_GEN_KEY] = generation
        const altBase = DEFAULT_ROUTE_BASE + '/r' + generation
        const replay = attempted.map((options) => ({ ...options, path: String(options.path).replace(DEFAULT_ROUTE_BASE, altBase) }))
        failedRoutes.length = 0
        for (const options of replay) addRoute(options)
        if (failedRoutes.length === 0) {
          activeBase = altBase
          record('route-base', altBase)
        }
      }
      const state = readState()
      state.server = { at: new Date().toISOString(), routes: routes.length, failed: failedRoutes, base: activeBase, startedAt: new Date(PROCESS_STARTED_AT).toISOString() }
      writeState(state)
    } catch (error) {
      const state = readState()
      state.server = { at: new Date().toISOString(), routes: routes.length, failed: failedRoutes, error: String((error && error.message) || error).slice(0, 300), startedAt: new Date(PROCESS_STARTED_AT).toISOString() }
      writeState(state)
    }
  }

  const teardown = () => {
    if (released) return
    released = true
    ackConnections.set(ctx, null)
    if (globalThis[RELEASE_KEY] !== teardown) return
    delete globalThis[RELEASE_KEY]
    for (const dispose of activeRoutes.splice(0)) { try { dispose() } catch {} }
    for (const id of schedules.keys()) stopWatcher(id)
    clearWakeQueues(ctx)
    clearInterval(sweepHandle)
  }
  globalThis[RELEASE_KEY] = teardown
  try { ctx.effect?.(() => teardown) } catch {}
  ctx.on?.('dispose', teardown)

  try {
    registerRoutes(ctx.webServer)
  } catch (error) {
    const state = readState()
    state.server = { at: new Date().toISOString(), error: String((error && error.message) || error).slice(0, 300) }
    writeState(state)
  }

  // Pour tester la boîte de réception sans redémarrer l’hôte, placer {text, sessionId?}
  // dans trigger.json. Au prochain passage, toutes les cinq secondes, le programme
  // supprime le fichier et réveille la session concernée.
  const sweepTrigger = () => {
    if (process.env.DSH_SUPERAGENT_TRIGGER !== '1') return
    if (!existsSync(triggerFile())) return
    let payload = {}
    try { payload = JSON.parse(readFileSync(triggerFile(), 'utf8')) } catch {}
    try { unlinkSync(triggerFile()) } catch {}
    const state = readState()
    const any = Object.values(state.watchers || {}).find((w) => w && w.enabled)
    const sessionId = payload.sessionId || (any && any.sessionId)
    if (!sessionId) return
    const result = wake(ctx, sessionId, payload.text || '[watch] ping')
    state.lastTrigger = { at: new Date().toISOString(), ok: result.ok, reason: result.reason ?? null, sessionId }
    writeState(state)
  }
  sweepHandle = setInterval(() => {
    sweepTrigger()
    if (!released && process.env.DSH_SUPERAGENT_NO_POLL !== '1') probes.sweep().catch(() => {})
  }, 5000)
  sweepHandle.unref?.()

  try {
    const state = readState()
    for (const entry of Object.values(state.watchers || {})) {
      if (!entry || !isEnabled(entry) || !entry.id) continue
      try { startWatcher(entry) } catch (error) {
        try {
          entry.lastError = 'Chargement du plugin impossible. ' + watchDiagnostic(error).slice(0, 160)
          persistEntry(entry)
        } catch {}
      }
    }
  } catch {}

  //
  ctx.tools.register(defineTool({
    name: 'watch_ack',
    parameters: {
      repo: { type: 'string' },
      number: { type: ['number', 'string'] },
      numbers: { type: 'string' },
      label: { type: 'string' },
      note: { type: 'string' },
      comment: { type: 'boolean' },
      kind: { type: 'string' },
      format: { type: 'string' },
    },
    async execute(args, say) {
      const toolAgents = agentsService(ctx)
      const agent = toolAgents && typeof toolAgents.currentInitiator === 'function' ? toolAgents.currentInitiator() : undefined
      const sessionId = agent && agent.id
      if (!sessionId) return toolError(args, say`no live session — watch_ack must be called from a session turn`)

      const numbers = String(args.numbers || args.number || '')
        .split(',')
        .map((v) => v.trim())
        .filter((v) => /^[A-Za-z0-9_-]+$/.test(v))
      if (numbers.length === 0) {
        // Référence #14.
        const given = String(args.numbers || args.number || '').trim()
        return toolError(args, given
          ? say('fr.saisissez_numero_sans_par_exemple_valeur', given)
          : say('fr.indiquez_number_numbers_par_exemple'))
      }
      const state = readState()
      const watchers = Object.values(state.watchers || {})
      const isPrWatcher = (w) => w && (w.kind === 'pr' || String(w.id || '').startsWith('pr:'))
      const isIssueWatcher = (w) => w && !isRepository(w) && !isPrWatcher(w)
      // Référence issue #54.
      const sessionIssueWatchers = watchers.filter((w) => isIssueWatcher(w) && w.sessionId === sessionId)
      const enabledSessionIssueWatchers = sessionIssueWatchers.filter((w) => w.enabled)
      if (!args.repo && enabledSessionIssueWatchers.length > 1) {
        return toolError(args, say('fr.cette_session_veilles_issues_actives_indiquez', enabledSessionIssueWatchers.length, enabledSessionIssueWatchers.map((w) => w.repo).join(', ')))
      }
      const matches = projectFilter(args.repo, say, gitlabHosts)
      const candidates = args.repo ? sessionIssueWatchers.filter(matches) : enabledSessionIssueWatchers
      if (candidates.length > 1) return toolError(args, ambiguity(candidates))
      const [entry] = candidates
      if (!entry) {
        // Sans dépôt, une veille suspendue ne fait pas partie des candidates actives.
        // Ne pas conseiller sa recréation, ni renvoyer vers des PR elles-mêmes bloquées.
        if (!args.repo && sessionIssueWatchers.some(w => migrationPause(state, w))) return toolError(args, MIGRATION_PAUSE)
        const prs = watchers.filter((w) => isPrWatcher(w) && w.sessionId === sessionId
          && (!args.repo || matches(w)))
        if (prs.length && prs.every(w => migrationPause(state, w))) return toolError(args, MIGRATION_PAUSE)
        const otherSessions = watchers.some((w) => w && w.sessionId !== sessionId
          && (!args.repo || matches(w)))
        return toolError(args, prs.length
          ? say('fr.cette_veille_suit_les_utilisez_watch')
          : otherSessions
            ? (args.repo
              ? say('fr.cette_session_suit_pas_les_issues', String(args.repo))
              : say('fr.cette_session_aucune_veille_issues_active'))
            : say`no watcher for that repo — start one with watch_start first`)
      }
      const reason = migrationPause(state, entry)
      if (reason) return toolError(args, reason)
      if (entry.enabled === false || entry.observe === true) return toolError(args, 'Cette veille est suspendue ou en observation seule. Aucun acquittement envoyé.')
      if (instanceName(entry) && !gitlabHosts.includes(instanceName(entry))) return toolError(args, GITLAB_HOST_NOT_ALLOWED)
      const currentLabel = entry.ackLabel || defaultAckLabel(entry.provider, brand.defaultAckLabels)
      const label = args.label ? resolveAckLabel(currentLabel, String(args.label)) : currentLabel
      const invalidLabel = forgeName(entry) === 'gitlab' && gitlabLabelWriteError(label)
      if (invalidLabel) return toolError(args, invalidLabel)
      // PR nº 81 de @Woisol. Le commentaire publié et la copie locale ont des limites de taille distinctes.
      const noteText = typeof args.note === 'string' ? args.note.trim() : ''
      const note = noteText.slice(0, 200)
      if (args.comment === true && !noteText) return toolError(args, say('fr.avec_comment_true_renseignez_note_pour'))
      if (args.comment === true && forgeName(entry) === 'gitlab' && !isSafeGitlabComment(noteText)) {
        return toolError(args, GITLAB_COMMENT_REFUSED)
      }
      const sources = createSourceRegistry([
        createGithubProvider({ run, env: ghEnv() }),
        createGiteeProvider({ token: String(readSecrets().giteeToken || ''), say }),
        // #30 : le jeton se résout par instance (hôte de la veille).
        createGitlabProvider({ tokenFor: gitlabTokenFor, say }),
        ...(Array.isArray(options.providers) ? options.providers : []),
      ])
      const provider = sources.get(String(entry.provider || 'github').toLowerCase(), 'ack')
      const results = []
      const sameWatcher = current => sameGeneration(current, entry)
      const replacedMessage = () => ackWatcherReplacedMessage(entry.id, say)
      let failed = null
      let labelNote = ''
      let lastAckAt = null
      const ackHost = runtimeOutbox(ctx, Array.isArray(options.providers) ? options.providers : [])
      for (const number of numbers) {
        const ticketId = 'ticket:' + threadFor(entry, number)
        const key = issueKey({ number })
        const row = entry.obs?.[key]
        const eventCursor = row?.delivered?.cursor ?? row?.handled?.ackSource ?? (entry.seen?.[number] || 'manual')
        const idFor = source => 'ack:' + createHash('sha1').update(JSON.stringify([
          entry.id, entry.createdAt || null, number, source,
          args.kind === 'pull' ? 'pull' : 'issue', args.comment === true, noteText, label,
        ])).digest('hex').slice(0, 24)
        const id = idFor(eventCursor)
        const hasNewDelivery = watcher => {
          const latest = watcher?.obs?.[key]?.delivered
          return latest && latest.cursor !== row?.delivered?.cursor
        }
        const changed = 'Une nouvelle version du ticket a été livrée. Elle reste à traiter.'
        let report, persisted
        try {
          const state = readState()
          const assignmentId = state.tickets?.[ticketId]?.assignmentId ?? null
          if (hasNewDelivery(state.watchers?.[entry.id])) {
            failed = { number, text: changed, phase: 'local' }
            break
          }
          const done = completedAck(state, entry, number, eventCursor, idFor)
          if (done) {
            if (done.assignmentId !== assignmentId) {
              failed = { number, text: 'Ce reçu concerne une ancienne affectation. La nouvelle exécution reste en cours.', phase: 'local' }
              break
            }
            results.push(number)
            lastAckAt = done.at
            continue
          }
          await ackHost.enqueue({
            id, ticketId,
            channel: {
              type: 'ack', assignmentId, watcherId: entry.id, provider: forgeName(entry), host: instanceName(entry), sessionId, watcherCreatedAt: entry.createdAt || null, repo: entry.repo, number: String(number), label,
              ...(entry.projectId ? { projectId: entry.projectId } : {}),
              kind: args.kind === 'pull' ? 'pull' : 'issue', comment: args.comment === true,
              locale: 'fr',
            },
            body: noteText,
          })
          report = await ackHost.flush({
            ticketId, limit: 4,
            select: (root, message) => message.channel?.type === 'ack' && sameWatcher(ackTarget(root, message)),
          })
          persisted = await ackHost.read()
        } catch (error) {
          failed = { number, text: redact(String(error?.message || error)).slice(0, 200), phase: 'queue' }
          break
        }
        const current = report.results.find((result) => result.id === id)
        const stored = persisted.outbox.find((message) => message.id === id)
        if (current && current.status !== 'sent' || !current && (!stored || stored.status !== 'sent')) {
          const failedResult = report.results.find((result) => result.status === 'failed') || current
          failed = {
            number,
            text: redact(failedResult && failedResult.error || report.error || say`ack failed`).slice(0, 200),
            phase: failedResult && failedResult.receipt && failedResult.receipt.stage === 'comment' ? 'comment' : 'label',
          }
          break
        }
        const target = stored && ackTarget(readState(), stored)
        if (!sameWatcher(target) || target.enabled === false || target.observe === true) {
          failed = { number, text: replacedMessage(), phase: 'local' }
          break
        }
        const isCurrent = ackGuard(ctx, target, stored)
        const interrupted = 'La veille ou sa connexion a changé. Vérifiez la surveillance avant de reprendre.'
        const receipt = current?.receipt
        // Une réponse peut être arrivée après l’envoi. La relecture ne prouve
        // jamais quelle version a été traitée, même pour les anciens reçus.
        const cursor = receipt?.cursor ?? stored?.receipt?.cursor
        if (!cursor) {
          failed = { number, text: say('fr.etiquette_ete_appliquee_mais_curseur_posterieur'), phase: 'local' }
          break
        }
        if (!receipt?.cursor) {
          // Lors d’une reprise, vérifier à nouveau le compte et la cible.
          try {
            const verifyAccount = () => checkWatcherAccount(target, { write: true })
            const error = await verifyAccount()
            if (error) throw new Error(error)
            if (!isCurrent()) throw new Error(interrupted)
            const reread = await provider.acknowledge({ repo: target.repo, host: target.host, number, label, kind: args.kind === 'pull' ? 'pull' : 'issue',
              note: '', readOnly: true, projectId: target.projectId, isCurrent, verifyAccount })
            if (!reread.ok) {
              failed = { number, text: redact(reread.error || say`ack readback failed`).slice(0, 200), phase: 'label' }
              break
            }
          } catch (error) {
            failed = { number, text: redact(String(error?.message || error)).slice(0, 200), phase: 'label' }
            break
          }
        }

        // #96 — Terminer le traitement local de ce ticket avant de passer à l’envoi suivant.
        const live = readState().watchers?.[entry.id]
        const canComplete = watcher => sameWatcher(watcher) && watcher.enabled !== false && watcher.observe !== true &&
          watcher.ownerSessionId === target.ownerSessionId && (target.projectId == null || String(watcher.projectId) === String(target.projectId))
        if (!canComplete(live) || !isCurrent() || hasNewDelivery(live)) {
          failed = { number, text: !sameWatcher(live) ? replacedMessage() : hasNewDelivery(live) ? changed : interrupted, phase: 'local' }
          break
        }
        // Résoudre la session dédiée peut prendre du temps. Vérifier la
        // veille et la livraison au dernier moment avant l’annulation.
        const checkAck = () => {
          if (!isCurrent()) throw new Error(interrupted)
          if (hasNewDelivery(readState().watchers?.[entry.id])) throw new Error(changed)
        }
        const at = new Date().toISOString()
        try {
          await completeRuntimeForAck(ctx, live, number, `ack:${entry.id}:${number}:${at}`, stored?.channel?.assignmentId ?? null, checkAck)
        } catch (error) {
          const detail = redact(String(error?.message || error)).slice(0, 200)
          failed = { number, text: say('fr.acquittement_distant_reussi_echec_cloture_ticket', detail), phase: 'local' }
          break
        }
        let settled = false
        let newer = false
        const written = writeState({ watchers: {} }, { ackWatcher: {
          id: entry.id,
          settle(watcher) {
            if (!canComplete(watcher)) return null
            if (hasNewDelivery(watcher)) {
              newer = true
              return null
            }
            const updated = {
              ...watcher,
              lastAcked: { numbers: [...results, number], label, at },
              seen: { ...watcher.seen, [number]: at },
              pending: { ...watcher.pending },
            }
            delete updated.pending[number]
            // La version 2 acquitte uniquement ce ticket et laisse le curseur global de suivi intact.
            applyV2(updated, handleV2(updated, key, cursor, { at }))
            updated.obs[key].handled.ackSource = eventCursor
            if (note) {
              const notes = { ...updated.acked, [number]: { at, note } }
              updated.acked = Object.fromEntries(Object.entries(notes)
                .sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 20))
            }
            settled = true
            return updated
          },
        } })
        if (written.writeError || !settled) {
          const detail = redact(String(written.writeError?.message || '')).slice(0, 200)
          const text = written.writeError ? say('fr.acquittement_distant_reussi_echec_enregistrement_etat', detail) : newer ? changed : replacedMessage()
          failed = { number, text, phase: 'local' }
          break
        }
        if (receipt?.labelCreated) labelNote = say('fr.etiquette_creee', displayAckLabel(label))
        results.push(number)
        lastAckAt = at
      }
      if (failed) {
        // Garder le format d’erreur historique si aucune opération précédente n’a réussi.
        if (!results.length && !sameWatcher(readState().watchers?.[entry.id])) return toolError(args, replacedMessage())
        let why = failed.phase === 'local' ? { kind: 'other', hint: failed.text } : classifyGhError(failed.text, say)
        const forge = { github: 'GitHub', gitee: 'Gitee', gitlab: 'GitLab' }[String(entry.provider || 'github').toLowerCase()] || 'GitHub'
        const errorLabels = {
          network: say('fr.connexion_instable'),
          ratelimit: say('fr.limite_requetes_atteinte', forge),
          gateway: say('fr.proxy_est_indisponible', forge),
        }
        // Distinguer le libellé du dépôt demandé de la catégorie d’erreur.
        if (forge === 'Gitee' && why.kind === 'notfound') {
          why = { ...why, hint: say('fr.creez_abord_etiquette_dans_depot_gitee', displayAckLabel(label)) }
        } else if (forge !== 'GitHub' && why.kind === 'auth') {
          why = { ...why, hint: say('fr.jeton_invalide_mettez_jour_dans_les', forge) }
        }
        const retryable = ['network', 'ratelimit', 'gateway'].includes(why.kind)
        const advice = retryable ? say('fr.echec_temporaire_reessayez_plus_tard') : say('fr.intervention_necessaire')
        if (args && args.format === 'json') {
          return JSON.stringify({
            schemaVersion: 1, ok: false, repo: entry.repo, acked: results,
            failed: { number: failed.number, text: failed.text, kind: why.kind, retryable, advice, phase: failed.phase || 'label' },
          })
        }
        const detail = brand.locale === 'fr' && why.kind === 'other' && failed.phase !== 'local' ? ' ' + failed.text : ''
        const phaseNote = failed.phase === 'comment' ? say('fr.etiquette_appliquee_publication_commentaire_echec') : ''
        const partial = results.length ? say('fr.acquittements_termines_relancez_uniquement_les_numeros', results.join(' #')) : ''
        return retryable
          ? `[error: #${failed.number} ${advice} (${errorLabels[why.kind]})]${phaseNote}${partial}`
          : `[error: #${failed.number} ${advice}] ${why.hint}${detail}${phaseNote}${partial}`
      }
      if (args && args.format === 'json') {
        return JSON.stringify({ schemaVersion: 1, ok: true, repo: entry.repo, label, acked: results, at: lastAckAt, labelNote: labelNote || null, ...(args.comment === true ? { commented: true } : {}) })
      }
        return say`acked ${entry.repo} #${results.join(' #')} with label "${displayAckLabel(label)}"${labelNote}${(typeof args.note === 'string' && args.note.trim() ? say('fr.note_enregistree', args.note.trim().slice(0, 200)) : '')}${(args.comment === true ? say('fr.commentaire_publie') : '')}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_trace',
    parameters: {
      repo: { type: 'string' },
      number: { type: ['number', 'string'], required: true },
      format: { type: 'string' },
    },
    async execute(args, say) {
      const state = readState()
      const sessionId = diagnosticSession(ctx)
      const all = sessionId ? watchersForScope(state, sessionId) : []
      const wanted = typeof args.repo === 'string' && args.repo.trim() ? args.repo.trim() : null
      const list = wanted ? all.filter(projectFilter(wanted, say, gitlabHosts)) : all
      if (list.length === 0) {
        const message = say`no watcher for that repo — ${(wanted ? say`nothing is watching ${wanted}` : say`run watch_status to see what is watched`)}`
        return (args && args.format === 'json') ? JSON.stringify({ schemaVersion: 1, error: message }) : '[error: ' + message + ']'
      }
      const rawNumber = args.number == null ? '' : String(args.number).trim()
      if (!/^[A-Za-z0-9_-]+$/.test(rawNumber)) {
        // Référence #14.
        const why = rawNumber
          ? say('fr.saisissez_numero_sans_par_exemple_valeur_2', rawNumber)
          : say('fr.indiquez_number_par_exemple_iksqjh_pour')
        return toolError(args, why)
      }
      const number = rawNumber
      const traces = list.map((entry) => itemTrace(entry, number, say)).filter((trace) => trace
        && Boolean(trace.seen || trace.reported || trace.filtered.length || trace.absorbed.length || trace.wakes.length))
      if (args && args.format === 'json') {
        return JSON.stringify({ schemaVersion: 1, number: String(number), results: traces }, null, 2)
      }
      if (traces.length === 0) {
        return noTraceText(number, wanted || null, say)
      }
      return formatTraceText(traces, say)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hub_route',
    parameters: {
      subject: { type: 'string' },
      rules: {
        type: 'array',
        items: { type: 'object' },
        description: describeToolFr("hub_route", brand).parameters.rules,
      },
      candidates: { type: 'array', items: { type: 'string' } },
      record: { type: 'boolean' },
      format: { type: 'string' },
    },
    async execute(args, say) {
      const explicit = Array.isArray(args && args.candidates) ? args.candidates : []
      const callerAgents = agentsService(ctx)
      const caller = callerAgents && typeof callerAgents.currentInitiator === 'function' ? callerAgents.currentInitiator() : undefined
      const callerId = (caller && caller.id) || ''
      const merged = [...new Set([...explicit, ...knownSessions(callerId)].map((v) => String(v || '').trim()).filter(Boolean))]
      const input = {
        subject: String((args && args.subject) || ''),
        rules: Array.isArray(args && args.rules) ? args.rules : [],
        candidates: merged,
      }
      let decision = resolveTarget(input)
      let rejectedTarget = null
      if (decision.targetSessionId) {
        const why = await unwakeableTargetReason(ctx, decision.targetSessionId)
        if (why) {
          rejectedTarget = { sessionId: decision.targetSessionId, reason: why }
          decision = {
            ...decision,
            targetSessionId: null,
            reason: 'unrouted',
            rejectedTarget,
          }
        }
      }
      let recorded = false
      let recordSkippedReason = null
      let droppedByCap = 0
      const forceRecord = args && args.record === true
      const shouldRecord = !decision.targetSessionId
        && decision.reason !== 'explicit'
        && (decision.reason !== 'llm' || forceRecord)
      const explain = unroutedExplain(decision, {
        knownSessions: knownSessions(callerId).length,
        liveSessions: merged.length,
      })
      bumpHubDecision(decision)
      const explicitSkipRecord = Boolean(args && args.record === false)
      if (shouldRecord && !explicitSkipRecord) {
        const saved = await recordUnrouted({
          subject: input.subject,
          reason: decision.reason,
          ruleId: decision.ruleId,
          candidates: decision.candidates,
          why: explain.code,
          whyText: explain.text,
          pool: explain.pool,
          ...(rejectedTarget ? { rejectedTarget } : {}),
        })
        recorded = saved.ok === true && saved.count > 0
        droppedByCap = saved.dropped
        if (!recorded) {
          recordSkippedReason = saved.ok !== true ? 'write-failed'
            : (saved.count === 0 ? 'duplicate' : 'unknown')
        }
      } else if (explicitSkipRecord) {
        recordSkippedReason = 'caller-opted-out'
      }
      if (args && args.format === 'json') {
        //
        const routed = Boolean(decision.targetSessionId)
        return JSON.stringify({
          schemaVersion: 1,
          ...decision,
          recorded,
          ...(recordSkippedReason ? { recordSkippedReason } : {}),
          ...(routed ? {} : {
            why: explain.code,
            whyText: explain.text,
            pool: explain.pool,
          }),
          ...(rejectedTarget ? { rejectedTarget } : {}),
          ...(droppedByCap > 0 ? { droppedByCap } : {}),
        }, null, 2)
      }
      if (decision.targetSessionId) {
        return say('fr.route_vers_regle_motif', decision.targetSessionId, decision.ruleId, decision.reason)
      }
      const skipNote = Array.isArray(decision.skipped) && decision.skipped.length > 0
        ? say('fr.regles_ignorees', decision.skipped.length, decision.skipped.slice(0, 3).map((x) => String(x.ruleId) + ':' + String(x.reason)).join(', '), decision.skipped.length > 3 ? say('fr.message') : '')
        : ''
      return say('fr.evenement_sans_destination_sessions_candidates', decision.reason, decision.candidates.join(', ') || say('fr.aucune'), skipNote, recorded
          ? (rejectedTarget ? say('fr.cible_est_inaccessible_evenement_place_dans', rejectedTarget.sessionId, rejectedTarget.reason) : say('fr.enregistre_dans_boite_reception'))
            + (droppedByCap > 0
              ? say('fr.boite_pleine_entrees_plus_anciennes_evincees', droppedByCap)
              : say('fr.message_2'))
          : (explicitSkipRecord
            ? say('fr.enregistrement_desactive_par_record_false')
            : (decision.reason === 'llm'
              ? say('fr.recours_modele_conserve_pas_evenement_par')
              : say('fr.echec_ecriture_evenement_verifiez_capacite_boite'))))
    },
  }))

  ctx.tools.register(defineTool({
    name: 'session_create',
    parameters: {
      repo: { type: 'string' },
      workdir: { type: 'string' },
      sessionId: { type: 'string' },
      preset: { type: 'string' },
      title: { type: 'string' },
      format: { type: 'string' },
    },
    async execute({ repo, workdir, sessionId, preset, title, format } = {}, say) {
      let plan
      try {
        plan = planCreateSession({ repo, workdir, sessionId, preset, title }, say)
      } catch (error) {
        const reason = String(error && error.message || error)
        if (format === 'json') return JSON.stringify({ schemaVersion: 1, ok: false, code: 'bad-input', reason })
        return say('fr.echec_creation_session', reason)
      }

      const creator = createSessionCreator(ctx, say)
      const capability = creator.capability()
      if (!capability.ready) {
        const out = await creator.create(plan)
        const r = interpretCreateResult({ sessionId: plan.sessionId, ...out }, say)
        if (format === 'json') return JSON.stringify({ schemaVersion: 1, ...r })
        return say('fr.echec_creation_session', r.reason)
      }

      const out = await creator.create(plan)
      const result = interpretCreateResult({ sessionId: plan.sessionId, ...out }, say)
      const payload = {
        schemaVersion: 1,
        ...result,
        workdir: plan.workdir,
        preset: plan.preset,
        title: plan.title,
        next: result.ok ? 'watch_start({ repo, targetSessionId: "' + plan.sessionId + '" })' : undefined,
      }
      if (format === 'json') return JSON.stringify(payload)
      if (!result.ok) return say('fr.echec_creation_session', result.reason)
      return say('fr.workdir_preset_pour_rattacher_une_veille', result.reused ? say('fr.session_existante') : say('fr.session_creee'), plan.sessionId, plan.workdir, plan.preset, result.reused ? say('fr.conservee_telle_quelle') : '', plan.repo || plan.title, plan.sessionId)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'sat_presets',
    parameters: {
      format: { type: 'string' },
    },
    async execute(args, say) {
      const wantJson = args && args.format === 'json'
      const probes = ['agentPresets', 'agentPreset', 'presets', 'presetRegistry']
      const selfPresetSource = 'built-in'
      let rows = null
      let from = null
      const timedOutProbes = []
      for (const name of probes) {
        const svc = ctx.get(name)
        if (!svc) continue
        let got = null
        try {
          if (Array.isArray(svc)) {
            got = svc
          } else if (typeof svc.list === 'function' || typeof svc.all === 'function'
            || typeof svc.entries === 'function') {
            //
            const call = typeof svc.list === 'function' ? () => svc.list()
              : (typeof svc.all === 'function' ? () => svc.all() : () => svc.entries())
            const probed = await withTimeout(call(), OBSERVE_BUDGET_MS, name)
            if (probed && probed.__timedOut) { timedOutProbes.push(name); got = null }
            else if (probed && probed.error) got = null
            else got = probed ? probed.value : null
          } else if (svc instanceof Map) {
            got = [...svc.values()]
          }
        } catch (error) {
          got = null
        }
        if (Array.isArray(got) && got.length > 0) { rows = got; from = name; break }
      }
      //   - id: preset-standard
      //     name: '@deepseek-ai/dsh-agent-preset'
      //     config:
      //       id: standard
      //       name: Standard
      const noPatch = process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS === '1'
      const patchRows = []
      const patchSources = []
      const candidates = []
      try {
        const here = dirname(fileURLToPath(import.meta.url))
        candidates.push({ label: 'self', file: join(here, '..', 'cordis.patch.yml') })
      } catch {   }
      if (process.env.DSH_HOME) candidates.push({ label: 'home', file: join(process.env.DSH_HOME, 'cordis.patch.yml') })
      candidates.push({ label: 'home', file: join(homedir(), '.dsh', 'cordis.patch.yml') })

      //
      const parsePatches = (text) => {
        const rawLines = String(text).split(/\r?\n/)
        const structural = []
        let blockIndent = -1
        for (const line of rawLines) {
          const ind = line.length - line.trimStart().length
          if (line.trim() === '') { structural.push(''); continue }
          if (blockIndent >= 0) {
            if (ind > blockIndent) { structural.push(''); continue }
            blockIndent = -1
          }
          if (/^\s*[A-Za-z_][A-Za-z0-9_-]*:\s*[|>][+-]?\s*(?:#.*)?$/.test(line)) {
            blockIndent = ind
            structural.push('')
            continue
          }
          structural.push(line)
        }

        const stripComment = (val) => {
          let inS = false
          let inD = false
          for (let k = 0; k < val.length; k += 1) {
            const c = val[k]
            if (c === "'" && !inD) inS = !inS
            else if (c === '"' && !inS) inD = !inD
            else if (c === '#' && !inS && !inD && (k === 0 || /\s/.test(val[k - 1]))) {
              return val.slice(0, k).trimEnd()
            }
          }
          return val
        }

        const lines = structural
        const found = []
        for (let i = 0; i < lines.length; i += 1) {
          const m = /^(\s*)-\s*id:\s*preset-([A-Za-z0-9_-]+)\s*$/.exec(lines[i])
          if (!m) continue
          const baseIndent = m[1].length
          const entry = { declId: 'preset-' + m[2] }
          let inConfig = false
          let configIndent = -1
          const ALLOW = new Set(['id', 'name', 'description', 'order'])
          for (let j = i + 1; j < lines.length; j += 1) {
            const line = lines[j]
            if (!line.trim() || line.trim().startsWith('#')) continue
            const ind = line.length - line.trimStart().length
            if (ind <= baseIndent) break
            if (/^\s*config:\s*(?:#.*)?$/.test(line)) { inConfig = true; continue }
            if (!inConfig) continue
            const kv = /^(\s*)([A-Za-z_][A-Za-z0-9_-]*):(.*)$/.exec(line)
            if (!kv) continue
            const keyIndent = kv[1].length
            const key = kv[2]
            if (configIndent < 0) configIndent = keyIndent
            if (keyIndent > configIndent) continue
            if (keyIndent < configIndent) break
            if (!ALLOW.has(key)) break
            const rawVal = stripComment(kv[3].trim()).trim()
            if (!rawVal) continue
            if (/^[|>][+-]?$/.test(rawVal)) continue
            let val = rawVal.replace(/^(['"])([\s\S]*)\1$/, '$2')
            if (!val.startsWith('!!js') && entry[key] === undefined) entry[key] = val
          }
          if (entry.id) found.push(entry)
        }
        return found
      }

      for (const c of (noPatch ? [] : candidates)) {
        try {
          const text = readFileSync(c.file, 'utf8')
          const got = parsePatches(text)
          for (const e of got) {
            if (!patchRows.some((x) => x.id === e.id)) patchRows.push({ ...e, source: 'patch:' + c.label })
          }
          patchSources.push(c.label + ' OK(' + got.length + ')')
        } catch (error) {
          const code = (error && error.code) || 'error'
          patchSources.push(c.label + ' ' + code)
        }
      }

      let partial = false
      if (!rows && patchRows.length > 0) { rows = patchRows; partial = true }

      if (!rows) {
        const reason = say('fr.aucun_registre_prereglages_accessible_sur_hote', probes.join(' / '), patchSources.join(', '), timedOutProbes.length ? say('fr.pas_repondu_dans_delai', timedOutProbes.join(' / '), OBSERVE_BUDGET_MS) : '')
        const own = [{
          id: 'superagent',
          name: 'SuperAgent',
          description: 'Répartit les tâches entre sessions sans exécuter de commande.',
          source: selfPresetSource,
        }, {
          id: 'superagent-fr',
          name: 'SuperAgent (français)',
          description: 'Répartit les événements entre les sessions configurées avec hub_route et confie la livraison au plugin.',
          source: selfPresetSource,
        }]
        if (wantJson) {
          return JSON.stringify({
            schemaVersion: 1, ok: false, reason,
            presets: own, partial: true,
          }, null, 2)
        }
        const list = own.map((preset) => '  - ' + preset.id + ' · ' + preset.name).join('\n')
        return say('fr.liste_complete_indisponible_prereglages_fournis_avec', reason, list)
      }
      const presets = rows.map((row, index) => {
        const r = row && typeof row === 'object' ? row : {}
        const cfg = r.config && typeof r.config === 'object' ? r.config : r
        const name = String(cfg.name || r.name || '').trim()
        const description = String(cfg.description || r.description || '').trim()
        return {
          id: String(cfg.id || r.id || '').trim() || ('preset-' + index),
          name,
          description,
          //
          hasName: name !== '',
          hasDescription: description !== '',
          source: r.source || from,
        }
      })
      const unnamed = presets.filter((p) => !p.hasName).map((p) => p.id)
      const sources = rows && rows.some((r) => r && r.source) ? null : from
      const usedSources = rows && rows.some((r) => r && r.source)
        ? [...new Set(rows.map((r) => r.source))]
        : (from ? [from] : [])
      if (wantJson) {
        const out = { schemaVersion: 1, ok: true, source: sources, sources: usedSources, presets }
        if (partial) {
          out.partial = true
          out.note = PARTIAL_PRESET_NOTE
        }
        if (unnamed.length) {
          out.unnamed = unnamed
          out.unnamedNote = 'Ces préréglages ne déclarent aucun nom dans config.name. Le reçu indique hasName=false.'
        }
        return JSON.stringify(out, null, 2)
      }
      const where = [...new Set(presets.map((x) => x.source).filter(Boolean))].join(' + ') || say('fr.source_inconnue')
      const partialNote = partial ? '\n' + say(PARTIAL_PRESET_NOTE) : ''
      const unnamedNote = unnamed.length
        ? say('fr.les_prereglages_suivants_ont_aucun_nom', unnamed.join(', '))
        : ''
      return say('fr.prereglages_disponibles_depuis', where, presets.length, presets.map((p) => '- ' + p.id + (p.name ? ' · ' + p.name : '') + (p.description ? '\n  ' + (p.source === 'patch:self' && p.id === 'superagent' ? say(p.description) : p.description) : '')).join('\n'), partialNote, unnamedNote)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'hub_inbox',
    parameters: {
      format: { type: 'string' },
      drop: { type: 'array', items: { type: 'string' } },
      clear: { type: 'boolean' },
      confirm: { type: 'boolean' },
    },
    async execute(args, say) {
      if (args && args.drop !== undefined && args.drop !== null && !Array.isArray(args.drop)) {
        return toolError(args, say('fr.drop_attend_une_liste_chaines_contenant', typeof args.drop))
      }
      const dropList = Array.isArray(args && args.drop) ? args.drop : []
      const dropping = Boolean(dropList.length > 0 || (args && args.clear))
      if (dropping) {
        if (!(args && args.confirm === true)) {
          return toolError(args, say('fr.suppression_avec_drop_clear_necessite_confirm'))
        }
        let removed = 0
        let remaining = 0
        let mergedAfter = null
        try {
          const state = readState()
          mergedAfter = writeState({ ...state }, {
            unroutedMutator: (current) => {
              const next = args.clear ? [] : dropUnrouted(current, dropList)
              removed = current.length - next.length
              remaining = next.length
              return next
            },
          })
        } catch (error) {
          return toolError(args, say('fr.echec_suppression', String((error && error.message) || error)))
        }
        if (mergedAfter && mergedAfter.writeError) {
          const msg = String((mergedAfter.writeError && mergedAfter.writeError.message) || say('fr.erreur_inconnue'))
          return toolError(args, say('fr.echec_suppression_boite_reception_est_conservee', msg))
        }
        if (args && args.format === 'json') {
          return JSON.stringify({ schemaVersion: 1, removed, remaining }, null, 2)
        }
        return say('fr.entrees_supprimees_entrees_restantes', removed, remaining)
      }
      const list = inboxEntries(readState('readonly'))
      if (args && args.format === 'json') {
        return JSON.stringify({
          schemaVersion: 1, count: list.length, entries: list,
          decisionStats: hubDecisionStatsSnapshot(),
        }, null, 2)
      }
      const stat = hubDecisionStatsSnapshot()
      const statNote = stat.since
        ? say('fr.depuis_evenements_routes_evenements_sans_destination', String(stat.since).slice(0, 16).replace('T', ' '), stat.routedTotal, stat.routed.slice(0, 3).map((r) => r.sessionId + ' ' + r.count).join(', ') || say('fr.message_3'), stat.unrouted)
        : say('fr.aucune_decision_routage_enregistree')
      if (list.length === 0) return say('fr.boite_reception_est_vide_aucun_evenement', String.fromCharCode(10), statNote)
      return say('fr.boite_reception_entrees_dont_les_dix', list.length, statNote, String.fromCharCode(10), list.slice(-10).map((row) => {
          const at = String(row.at || '').slice(0, 16).replace('T', ' ')
          const seen = Number(row.seenCount) > 1 ? ' ×' + row.seenCount : ''
          return '- ' + String(row.subject || say('fr.sans_subject')) + ' [' + String(row.reason || '?') + ']' + at + seen
        }).join(String.fromCharCode(10)))
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_doctor',
    parameters: {
      repo: { type: 'string' },
      format: { type: 'string' },
    },
    async execute(args, say) {
      const lines = []
      let repoScan = null
      const scanSegment = async (allWatchers, eligibleWatchers) => {
        if (args.repo !== undefined && args.repo !== null && String(args.repo).trim() !== '') {
          return { payload: null, lines: [] }
        }
        let scanResult = null
        try {
          const exec = typeof repoScanExecOverride === 'function'
            ? repoScanExecOverride
            : (argv, options = {}) => run('gh', argv, {
              input: options.input, timeoutMs: REPO_SCAN_TIMEOUT_MS, env: ghEnv(),
            })
          const watched = summarizeWatched(allWatchers)
          if (eligibleWatchers.length < allWatchers.length) {
            // Conserver les dépôts bloqués dans l’inventaire. Sans PR admissible,
            // la découverte ne doit pas interroger leurs tickets par GraphQL.
            const eligible = summarizeWatched(eligibleWatchers)
            for (const [key, row] of watched) {
              if (!eligible.has(key)) row.hasPr = false
            }
          }
          scanResult = await runRepoScan({ exec, watchers: watched, say })
        } catch (error) {
          scanResult = { reason: say('fr.erreur_interne', String((error && error.message) || error).slice(0, 80)) }
        }
        return { payload: repoScanPayload(scanResult), lines: formatRepoScanLines(scanResult, { say }) }
      }
      //
      {
        // La plage déclarée est lue sur place dans le package.json installé — la source unique de
        // vérité. Plus de recopie à la main : une copie dérive dès que engines.dsh change (piège
        // réel constaté sur 0.0.28 : package.json mis à jour, cette ligne continuait d'afficher
        // l'ancienne plage). La constante de repli ne sert que si le fichier est illisible.
        const FALLBACK_DECLARED = '>=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0'
        let declared = FALLBACK_DECLARED
        try {
          const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
          const fromManifest = manifest && manifest.engines && typeof manifest.engines.dsh === 'string' ? manifest.engines.dsh.trim() : ''
          if (fromManifest) declared = fromManifest
        } catch { /* illisible : on garde la constante de repli */ }
        let pc = null
        try { pc = ctx && typeof ctx.get === 'function' ? ctx.get('profileContext') : null } catch { pc = null }
        const raw = pc && typeof pc === 'object'
          ? (pc.version || pc.dshVersion || (pc.package && pc.package.version) || '')
          : ''
        const version = typeof raw === 'string' ? raw.trim() : ''
        if (!version) {
          lines.push(say('fr.version_hote_indisponible_plage_declaree_compatible', declared))
        } else {
          //
          const parseVer = (v) => {
            const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v).trim())
            if (!m) return null
            return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || null }
          }
          const cmpVer = (a, b) => {
            if (a.major !== b.major) return a.major - b.major
            if (a.minor !== b.minor) return a.minor - b.minor
            if (a.patch !== b.patch) return a.patch - b.patch
            if (a.pre && !b.pre) return -1
            if (!a.pre && b.pre) return 1
            if (a.pre && b.pre) return a.pre < b.pre ? -1 : (a.pre > b.pre ? 1 : 0)
            return 0
          }
          const v = parseVer(version)
          // La déclaration est la nôtre : intervalles `>=A <B` séparés par `||`.
          // On parse les intervalles explicitement ; tout le reste est traité
          // comme non analysable (on ne devine pas).
          const parseDeclaredRange = (range) => {
            const intervals = []
            for (const part of String(range).split('||')) {
              const tokens = part.trim().split(/\s+/).filter(Boolean)
              if (tokens.length !== 2) return null
              const lo = /^>=(.+)$/.exec(tokens[0])
              const hi = /^<(.+)$/.exec(tokens[1])
              if (!lo || !hi) return null
              const loVer = parseVer(lo[1])
              const hiVer = parseVer(hi[1])
              if (!loVer || !hiVer) return null
              intervals.push([loVer, hiVer])
            }
            return intervals.length > 0 ? intervals : null
          }
          const declaredIntervals = parseDeclaredRange(declared)
          const inRange = v && declaredIntervals
            ? declaredIntervals.some(([lo, hi]) => cmpVer(v, lo) >= 0 && cmpVer(v, hi) < 0)
            : null
          const verdict = inRange === null
            ? say('fr.version_illisible_verifiez_compatibilite_avec', declared)
            : (inRange
              ? say('fr.compatible_avec_plage_declaree', declared)
              : say('fr.hors_plage_declaree_verifiez_compatibilite_dans', declared))
          lines.push(say('fr.version_hote', version, verdict))
        }
      }
      const state = readState()
      const diskBootAt = state.server && state.server.startedAt ? Date.parse(state.server.startedAt) : NaN
      const bootAt = Math.max(Number.isFinite(diskBootAt) ? diskBootAt : 0, Number(PROCESS_STARTED_AT) || 0)
      const processBornAt = bootProbeOverride() || (Number(PROCESS_STARTED_AT) || 0)
      const sessionId = diagnosticSession(ctx)
      const all = sessionId ? watchersForScope(state, sessionId) : []
      const wanted = args.repo ? all.filter(projectFilter(args.repo, say, gitlabHosts)) : all
      const eligible = wanted.filter(w => !migrationPause(state, w))
      const isGithub = w => w.provider !== 'gitee' && w.provider !== 'gitlab'
      const hasGithub = eligible.some(isGithub)
      // Conserver la découverte initiale dans une session vide. Dès qu’une
      // veille existe, ne consulter GitHub que si le diagnostic le concerne.
      const scanPending = sessionId && (!all.length || hasGithub)
        ? scanSegment(all, eligible) : { payload: null, lines: [] }

      {
        const needAuth = eligible.filter((w) => w.needsReauth === true)
        if (needAuth.length > 0) {
          lines.push(say('fr.fail_identifiants_expires_pour_veilles_reconnectez', needAuth.length))
        }
      }
      if (stateSource === 'backup') {
        lines.push(say('fr.warn_etat_restaure_depuis_sauvegarde_precedente'))
      } else if (stateSource === 'corrupt') {
        lines.push(say('fr.fail_etat_sauvegarde_illisibles_extension_redemarre'))
      }
      const installed = installedVersion()
      if (installed && installed !== SERVER_VERSION) {
        lines.push(say('fr.warn_version_installee_version_cours_redemarrez', installed, SERVER_VERSION))
      } else if (installed) {
        lines.push(say('fr.versions_installee_chargee_identiques', SERVER_VERSION))
      }

      if (state.server) {
        const routeCount = Number(state.server.routes)
        const hasRouteCount = state.server.routes !== undefined && state.server.routes !== null && state.server.routes !== ''
          && Number.isInteger(routeCount) && routeCount >= 0
        const mounted = hasRouteCount ? routeCount : null
        const failed = Array.isArray(state.server.failed) ? state.server.failed : []
        if (state.server.error) {
          lines.push(say('fr.fail_chargement_des_routes_panneau_les', state.server.error))
        } else if (failed.length > 0) {
          const total = mounted === null ? null : mounted + failed.length
          lines.push(total === null
            ? say('fr.warn_chargement_partiel_des_routes_panneau', failed.join(' · '))
            : say('fr.warn_routes_panneau_chargees_echecs', mounted, total, failed.join(' · ')))
        } else if (mounted === null) {
          lines.push(say('fr.warn_nombre_routes_panneau_inconnu_cette'))
        } else {
          lines.push(say('fr.routes_panneau_chargees_aucun_echec', mounted))
        }
      } else {
        lines.push(say('fr.warn_aucun_chargement_des_routes_enregistre'))
      }

      if (!hasGithub) {
        if (!wanted.some(isGithub)) lines.push(say('fr.info_aucune_veille_github_verification_ignoree'))
      } else {
        const auth = await run('gh', ['auth', 'status'], { env: ghEnv() })
        const authed = auth.code === 0
        lines.push(say('fr.authentification', authed ? 'OK  ' : 'FAIL', auth.code === 0 ? say('fr.normal') : githubFailureText([auth.stderr, auth.stdout].join(' '), say)))
      }

      if (wanted.length === 0) {
        lines.push(say('fr.info_aucune_veille_configuree_utilisez_watch'))
        {
          const segment = await scanPending
          repoScan = segment.payload
          for (const line of segment.lines) lines.push(line)
        }
        if (args && args.format === 'json') {
          const checks = lines.map((line) => {
            const m = /^(OK|WARN|FAIL|INFO)\s*(.*)$/.exec(line)
            return { status: m ? m[1].toLowerCase() : 'info', text: (m ? m[2] : line).trim() }
          })
          return JSON.stringify({ schemaVersion: 1, checks, repoScan }, null, 2)
        }
        return lines.join('\n')
      }

      for (const entry of wanted) {
        const reason = migrationPause(state, entry)
        if (reason) {
          const type = isContribution(entry) ? 'Demandes de fusion' : isRepository(entry) ? 'Dépôt entier' : 'Tickets'
          const target = providerIdPrefix(entry.provider) + gitlabWatcherLabel(entry.repo, entry.host, gitlabHosts)
          lines.push('WARN ' + target + ' · ' + type + ' · ' + reason)
          continue
        }
        const isGitee = entry.provider === 'gitee'
        const isGitlab = entry.provider === 'gitlab'
        if (isGitee) {
          const token = String(readSecrets().giteeToken || '')
          const repoRes = await giteeRepo({ repo: entry.repo, token, say })
          if (repoRes.ok) {
            lines.push(say('fr.depot_gitee_accessible', entry.repo))
          } else {
            const status = Number(repoRes.status) || 0
            const why = status === 401 || status === 403 ? say('fr.jeton_gitee_invalide_acces_insuffisant_renseignez')
              : status === 404 ? say('fr.depot_gitee_introuvable_inaccessible_avec_jeton')
                : say('fr.connexion_gitee_impossible', String(repoRes.error || '').slice(0, 80))
            lines.push(say('fr.fail_depot_gitee_inaccessible', entry.repo, why))
          }
          if (!token) lines.push(say('fr.warn_aucun_jeton_gitee_seuls_les'))
          lines.push(say('fr.info_gitee_fournit_pas_etag_pour'))
        } else if (isGitlab) {
          // #30 : le jeton et la sonde suivent l'instance de la veille.
          const token = gitlabTokenFor(entry.host)
          const repoRes = await gitlabRepo({ repo: entry.repo, token, host: entry.host, say })
          if (repoRes.ok) {
            lines.push(say('fr.depot_gitlab_accessible', gitlabWatcherLabel(entry.repo, entry.host)))
          } else {
            const status = Number(repoRes.status) || 0
            const why = repoRes.code === 'ratelimit' ? repoRes.error
              : status === 401 || status === 403 ? say('fr.jeton_personnel_gitlab_invalide_acces_insuffisant')
              : status === 404 ? say('fr.depot_gitlab_introuvable_inaccessible_avec_jeton')
                : say('fr.connexion_gitlab_impossible', String(repoRes.error || '').slice(0, 80))
            lines.push(say('fr.fail_depot_gitlab_inaccessible', gitlabWatcherLabel(entry.repo, entry.host), why))
          }
          if (!token) lines.push(say('fr.warn_aucun_jeton_gitlab_les_listes'))
          lines.push(say('fr.info_gitlab_fournit_pas_etag_pour'))
        } else {
          const repoRes = await run('gh', ['api', `repos/${entry.repo}`, '--jq', '.full_name'], { env: ghEnv() })
          if (repoRes.code === 0) {
            lines.push(say('fr.depot_accessible', entry.repo, repoRes.stdout.trim()))
          } else {
            const why = classifyGhError([repoRes.stderr, repoRes.stdout].join(' '), say)
            lines.push(say('fr.fail_depot_inaccessible', entry.repo, why.hint))
          }

          {
          const dir = readSecrets().ghConfigDir
          if (!dir) {
            lines.push(say('fr.utilise_compte_actuellement_connecte_sur_hote'))
          } else if (!existsSync(dir)) {
            lines.push(say('fr.fail_repertoire_configuration_est_introuvable_verifiez'))
          } else if (!existsSync(join(dir, 'hosts.yml'))) {
            lines.push(say('fr.fail_hosts_yml_absent_repertoire_configuration'))
          } else {
            lines.push(say('fr.utilise_repertoire_configuration_dedie_contenant_hosts'))
          }
          }
        }
        const label = entry.ackLabel || defaultAckLabel(entry.provider, brand.defaultAckLabels)
        if (isGitlab) {
          const labRes = await gitlabLabels({ repo: entry.repo, token: gitlabTokenFor(entry.host), host: entry.host, say })
          if (!labRes.ok) {
            const status = Number(labRes.status) || 0
            lines.push(say('fr.warn_verification_etiquette_acquittement_impossible_http', displayAckLabel(label), status || '?', labRes.code === 'ratelimit' ? labRes.error : status === 401 || status === 403 ? say('fr.jeton_gitlab_invalide_acces_insuffisant_route') : say('fr.connexion_gitlab_impossible_reessayez_plus_tard')))
          } else if (gitlabHasLabel(labRes.data, label)) {
            lines.push(say('fr.etiquette_acquittement_existe', displayAckLabel(label)))
          } else {
            lines.push(say('fr.warn_etiquette_acquittement_est_absente_watch', displayAckLabel(label)))
          }
        } else if (isGitee) {
          const labRes = await giteeLabels({ repo: entry.repo, token: String(readSecrets().giteeToken || ''), say })
          if (!labRes.ok) {
            const status = Number(labRes.status) || 0
            lines.push(say('fr.warn_verification_etiquette_acquittement_impossible_http', displayAckLabel(label), status || '?', status === 401 || status === 403 ? say('fr.jeton_gitee_invalide_acces_insuffisant') : say('fr.connexion_gitee_impossible_reessayez_plus_tard')))
          } else if (giteeHasLabel(labRes.data, label)) {
            lines.push(say('fr.etiquette_acquittement_existe', displayAckLabel(label)))
          } else {
            lines.push(say('fr.warn_etiquette_acquittement_est_absente_watch', displayAckLabel(label)))
          }
        } else {
          const labRes = await run('gh', ['api', `repos/${entry.repo}/labels/${encodeURIComponent(label)}`, '--jq', '.name'], { env: ghEnv() })
          lines.push(say('fr.etiquette_acquittement', labRes.code === 0 ? 'OK  ' : 'WARN', displayAckLabel(label), labRes.code === 0 ? say('fr.presente') : say('fr.absente_watch_ack_creera_premier_appel')))
        }

        if (entry.isolated) {
          const wd = entry.workdir
          if (!wd) lines.push(say('fr.warn_isolation_active_sans_workdir_les'))
          else if (!existsSync(wd)) lines.push(say('fr.fail_repertoire_isolation_introuvable', wd))
          else {
            const gitRes = await run('git', ['-C', wd, 'rev-parse', '--is-inside-work-tree'], { timeoutMs: 15000 })
            lines.push(say('fr.repertoire_isolation', gitRes.code === 0 ? 'OK  ' : 'FAIL', wd, gitRes.code === 0 ? say('fr.depot_git') : say('fr.aucun_depot_git')))
            // Le dossier peut déjà contenir un document ou un lien. Le
            // nettoyage ne commence qu’après la création exclusive de la sonde.
            try {
              const probe = join(wd, '.dsh-doctor-' + randomUUID())
              const fd = openSync(probe, 'wx', 0o600)
              try {
                writeFileSync(fd, '1')
              } finally {
                try { closeSync(fd) } finally { unlinkSync(probe) }
              }
              lines.push(say('fr.ecriture_verifiee_dans_repertoire_isolation_fichier'))
            } catch (error) {
              lines.push(say('fr.fail_ecriture_impossible_dans_repertoire_isolation', wd, String((error && error.code) || error).slice(0, 40)))
            }
          }
        }

        if (isEnabled(entry) && entry.lastPoll) {
          const intervalMs = (Number(entry.intervalSec) || 60) * 1000
          const staleMs = Math.max(intervalMs * 3, 5 * 60 * 1000)
          const age = Date.now() - Date.parse(entry.lastPoll)
          const startedAt = bootProbeOverride() || (Number.isFinite(bootAt) && bootAt > 0 ? bootAt : NaN)
          const uptimeMs = Number.isFinite(startedAt) ? Date.now() - startedAt : Infinity
          const lastPollAt = Date.parse(entry.lastPoll)
          const beforeBoot = Number.isFinite(processBornAt) && processBornAt > 0
            && Number.isFinite(lastPollAt) && lastPollAt < processBornAt
          if (beforeBoot && uptimeMs > staleMs) {
            lines.push(say('fr.warn_pas_ete_interroge_depuis_redemarrage', entry.repo, Math.round(uptimeMs / 60000), Math.round(age / 60000)))
          } else if (Number.isFinite(age) && age > staleMs && uptimeMs > staleMs) {
            lines.push(say('fr.warn_derniere_interrogation_min_intervalle_prevu', entry.repo, Math.round(age / 60000), Math.round(intervalMs / 1000)))
          } else if (Number.isFinite(age) && age > staleMs) {
            lines.push(say('fr.info_derniere_interrogation_min_hote_redemarre', entry.repo, Math.round(age / 60000), Math.round(uptimeMs / 60000)))
          }
          if (Number(entry.consecutiveFailures) >= 6) {
            lines.push(say('fr.info_rencontre_echecs_consecutifs_delai_entre', entry.repo, entry.consecutiveFailures, RETRY_SLOW_CAP_MINUTES / 60))
          }
        }

        const last = entry.lastError ? say('fr.erreur', redact(entry.lastError)) : entry.lastDeferred ? say('fr.attente', redact(entry.lastDeferred)) : say('fr.normal')
        lines.push(say('fr.info_derniere_interrogation', isEnabled(entry) ? say('fr.cours') : say('fr.pause'), entry.lastPoll || say('fr.message_3'), last))
      }

      {
        const segment = await scanPending
        repoScan = segment.payload
        for (const line of segment.lines) lines.push(line)
      }

      if (args && args.format === 'json') {
        const checks = lines.map((line) => {
          const m = /^(OK|WARN|FAIL|INFO)\s*(.*)$/.exec(line)
          return { status: m ? m[1].toLowerCase() : 'info', text: (m ? m[2] : line).trim() }
        })
        return JSON.stringify({ schemaVersion: 1, checks, repoScan }, null, 2)
      }
      return lines.join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'github',
    parameters: {
      method: { type: 'string' },
      path: { type: 'string', required: true },
      body: { type: 'string' },
      confirm: { type: 'boolean' },
    },
    async execute(args, say) {
      const method = String(args.method || 'GET').toUpperCase()
      if (String(args.path || '').trim().startsWith('-')) {
        return say`[error: path must be a GitHub API path, not a flag]`
      }
      if (!['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
        return say`[error: unsupported method ${method}]`
      }
      const write = ['GET', 'HEAD'].indexOf(method) === -1
      if (write && args.confirm !== true) {
        return say`[error: ${method} requires confirm: true — this plugin never writes to GitHub without an explicit flag]`
      }
      const res = await githubRestCall(method, args.path, args.body, run, agentsService(ctx)?.currentInitiator?.()?.id)
      // Ce refus précède la mutation. Le diagnostic réseau de gh ne s’applique pas.
      if (res.refused) return toolError(args, res.stderr)
      const text = redact([res.stdout, res.stderr].filter(Boolean).join(String.fromCharCode(10)).trim())
      return formatGhCall({ code: res.code, text, classify: (body) => classifyGhError(body, say) })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'gitlab',
    parameters: gitlabParameters,
    async execute(args) {
      return runGitlabAction(args, {
        verifyAccount: checkWatcherAccount,
        sessionId: agentsService(ctx)?.currentInitiator?.()?.id,
        getWatchers: () => readState().watchers,
        gitlabHosts, tokenFor: gitlabTokenFor,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'repo_here',
    parameters: {},
    async execute(_args, say) {
      const cwd = discoveryDirectory(ctx, agentsService(ctx)?.currentInitiator?.())
      if (!cwd) return unavailableDirectory + '\n[exit code: 1]'
      const inferred = await inferRepoFromGitRemote(say, gitlabHosts, cwd)
      if (inferred?.error) return inferred.error + '\n[exit code: 1]'
      if (inferred?.spec?.startsWith('gitlab:')) {
        const { repo, host } = parseRepoSpec(inferred.spec, say, { gitlabHosts })
        if (!repo) return 'Projet GitLab inconnu.\n[exit code: 1]'
        const info = await gitlabRepo({ repo, host, token: gitlabTokenFor(host), say })
        if (!info.ok || info.data?.path_with_namespace !== repo) {
          return 'Projet GitLab inaccessible. Vérifiez la connexion et les droits.\n[exit code: 1]'
        }
        const { default_branch, visibility, web_url } = info.data
        const data = { nameWithOwner: repo, defaultBranchRef: { name: default_branch }, visibility, url: web_url, host: host || DEFAULT_GITLAB_HOST }
        return redact(JSON.stringify(data)) + '\n[exit code: 0]'
      }
      const res = await run('gh', ['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef,visibility,url'], { cwd, env: discoveryEnv(ghEnv()) })
      const text = redact([res.stdout, res.stderr].filter(Boolean).join(String.fromCharCode(10)).trim())
      return formatGhCall({ code: res.code, text, classify: (body) => classifyGhError(body, say) })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_pr_start',
    parameters: {
      repo: { type: 'string', required: true },
      targetSessionId: { type: 'string' },
      intervalSec: { type: 'number' },
      audit: { type: 'boolean' },
      adversarialAudit: { type: 'boolean' },
      auditMode: { type: 'string' },
      observe: { type: 'boolean' },
      activeHours: { type: 'string' },
      goal: { type: 'string' },
      maxWakesPerHour: { type: 'number' },
      sessionMaxWakes: { type: 'number' },
      format: { type: 'string' },
    },
    async execute(args, say) {
      const toolAgents = agentsService(ctx)
      const agent = toolAgents && typeof toolAgents.currentInitiator === 'function' ? toolAgents.currentInitiator() : undefined
      if (!(agent && agent.id)) return toolError(args, say`no live session — watch_pr_start must be called from a session turn`)
      const resolved = await resolveSessionTarget(ctx, args, say)
      if (resolved.error) return toolError(args, resolved.error)
      const sessionId = resolved.target

      const auditMode = args.auditMode === undefined ? 'subagent' : String(args.auditMode)
      if (auditMode !== 'inline' && auditMode !== 'subagent') {
        return toolError(args, say('fr.auditmode_accepte_inline_subagent_valeur_recue', JSON.stringify(String(args.auditMode))))
      }

      if (!String(args.repo || '').trim()) return toolError(args, say('fr.indiquez_repo_format_owner_name_gitee'))
      const specs = String(args.repo).split(/[,\s]+/).map((item) => item.trim()).filter(Boolean)
        .map((item) => ({ item, spec: parseRepoSpec(item, say, { gitlabHosts }) }))
      const bad = specs.filter(({ spec }) => !spec.ok).map(({ item }) => item)
      if (bad.length > 0) return toolError(args, say(REPO_SPEC_ERROR) + bad.join(', '))

      {
        const snapshot = readState()
        for (const { spec } of specs) {
          const key = watcherKeyFor(snapshot, spec, 'pr:', sessionId, gitlabHosts)
          const reason = migrationConflict(snapshot, key, { ...spec, sessionId, kind: 'pr' })
          if (reason) return toolError(args, reason)
        }
        const newCount = specs.filter(({ spec }) => {
          // #30 : l'identité encode l'hôte GitLab déclaré (deux instances, deux veilles).
          const key = watcherKeyFor(snapshot, spec, 'pr:', sessionId, gitlabHosts)
          return !(snapshot.watchers && snapshot.watchers[key])
        }).length
        const mine = Object.values(snapshot.watchers || {}).filter((w) => w && w.sessionId === sessionId && w.enabled !== false)
        if (newCount > 0 && mine.length + newCount > MAX_WATCHERS_PER_SESSION) {
          return toolError(args, say('fr.limite_veilles_actives_par_session_veilles', MAX_WATCHERS_PER_SESSION, mine.length, newCount))
        }
        const totalPr = Object.keys(snapshot.watchers || {}).length
        if (totalPr >= MAX_WATCHERS_TOTAL) {
          return toolError(args, say('fr.limite_globale_veilles_veilles_existantes_arretez', MAX_WATCHERS_TOTAL, totalPr))
        }
      }

      const applied = []
      for (const { spec } of specs) {
        const provider = spec.provider === 'gitee' || spec.provider === 'gitlab' ? spec.provider : 'github'
        const state = readState()
        const id = watcherKeyFor(state, spec, 'pr:', sessionId, gitlabHosts)
        const existing = state.watchers && state.watchers[id]
        if (existing && (!sameProject(existing, spec) || !isContribution(existing))) return toolError(args, TARGET_CONFLICT)
        if (existing && !canManageWatcher(existing, resolved.owner)) {
          return toolError(args, say('fr.cette_veille_appartient_createur_cette_session', existing.sessionId, existing.ownerSessionId || existing.sessionId))
        }
        const expectedWatcher = { id, before: existing && { ...existing } }
        const entry = existing || {
          id,
          repo: spec.repo,
          provider,
          // #30 : instance GitLab personnalisée (champ absent pour gitlab.com).
          ...(spec.host ? { host: spec.host } : {}),
          sessionId,
          kind: 'pr',
          intervalSec: 300,
          seenComments: {},
          enabled: true,
          audit: false,
          adversarialAudit: false,
          auditMode: 'subagent',
          observe: false,
          goal: null,
          createdAt: new Date().toISOString(),
        }
        if (resolved.routed && !entry.ownerSessionId) entry.ownerSessionId = resolved.owner
        entry.kind = 'pr'
        if (!entry.seenComments || typeof entry.seenComments !== 'object' || Array.isArray(entry.seenComments)) entry.seenComments = {}
        entry.intervalSec = typeof args.intervalSec === 'number' && args.intervalSec > 0
          ? Math.max(30, Math.min(3600, Math.round(args.intervalSec)))
          : (Number(entry.intervalSec) || 60)
        if (typeof args.observe === 'boolean') entry.observe = args.observe
        if (typeof args.audit === 'boolean') entry.audit = args.audit
        if (typeof args.adversarialAudit === 'boolean') entry.adversarialAudit = args.adversarialAudit
        if (args.auditMode !== undefined) entry.auditMode = auditMode
        if (typeof args.maxWakesPerHour === 'number' && Number.isFinite(args.maxWakesPerHour)) {
          entry.maxWakesPerHour = Math.max(1, Math.min(60, Math.round(args.maxWakesPerHour)))
        }
        if (typeof args.sessionMaxWakes === 'number' && Number.isFinite(args.sessionMaxWakes)) {
          entry.sessionMaxWakes = Math.max(1, Math.min(60, Math.round(args.sessionMaxWakes)))
        }
        if (typeof args.goal === 'string') entry.goal = args.goal.slice(0, 500)
        if (typeof args.activeHours === 'string') {
          const hoursCheck = validateActiveHours(args.activeHours, say)
          if (!hoursCheck.ok) return toolError(args, 'activeHours ' + hoursCheck.reason)
          entry.activeHours = hoursCheck.normalized || null
        }
        entry.enabled = true
        if (!existing && provider !== 'gitee') await checkNewWatcher(entry, say, 'pr')
        state.watchers = state.watchers || {}
        state.watchers[id] = migrateV1Watermark(entry)
        const savedPrStart = writeState({ watchers: { [id]: state.watchers[id] } }, { revive: [id], expectedWatcher })
        if (savedPrStart && savedPrStart.writeError) {
          return toolError(args, say('fr.creation_veille_impossible_ecriture_etat_echec', String((savedPrStart.writeError && savedPrStart.writeError.message) || say('fr.erreur_inconnue'))))
        }
        stopWatcher(id)
        startWatcher(state.watchers[id])
        const flags = []
        if (entry.observe === true) flags.push(say(OBSERVE_FLAG_TEXT))
        if (entry.audit === true) flags.push(say('fr.audit', entry.auditMode))
        if (entry.adversarialAudit === true) flags.push(say('fr.audit_contradictoire', entry.auditMode))
        if (entry.activeHours) flags.push('activeHours=' + entry.activeHours)
        if (entry.goal) flags.push('goal=' + JSON.stringify(entry.goal.slice(0, 40)))
        if (resolved.revived) flags.push(coldTargetNote)
        applied.push({ id, repo: spec.repo, provider, entry, existing, flags })
      }

      if (args && args.format === 'json') {
        const first = applied[0]
        const payload = {
          schemaVersion: 1,
          ok: true,
          repo: first.repo,
          provider: first.provider,
          sessionId,
          id: first.id,
          kind: 'pr',
          intervalSec: first.entry.intervalSec,
          seenComments: first.entry.seenComments,
          updated: Boolean(first.existing),
          audit: first.entry.audit === true,
          adversarialAudit: first.entry.adversarialAudit === true,
          auditMode: first.entry.auditMode,
          observe: first.entry.observe === true,
          activeHours: first.entry.activeHours || null,
          flags: first.flags,
          repos: applied.map((item) => ({ repo: item.repo, provider: item.provider, id: item.id, updated: Boolean(item.existing) })),
        }
        return JSON.stringify(payload, null, 2)
      }
      return applied.map((item) => say`watching PR ${item.repo} → session ${sessionId} every ${item.entry.intervalSec}s${(item.flags.length ? ' [' + item.flags.join(' ') + ']' : '')}${(item.existing ? say` (updated existing watcher)` : '')}`).join(String.fromCharCode(10))
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_pr_status',
    parameters: {
      format: { type: 'string' },
      cursor: { type: 'string' },
    },
    async execute(args, say) {
      const wsSessionId = statusSession()
      if (!wsSessionId) return statusError(args)
      const state = readState()
      const list = watchersForScope(state, wsSessionId)
      const wsAgents = agentsService(ctx)
      const wsProbe = (sid) => {
        try {
          const a = wsAgents && typeof wsAgents.get === 'function' ? wsAgents.get(sid) : null
          return a && a.status ? String(a.status) : ''
        } catch { return '' }
      }
      const entries = list.filter(w => w.kind === 'pr' || String(w.id || '').startsWith('pr:'))
      const view = prStatusView(entries, wsSessionId, wsProbe)
      const reply = text => statusPage('watch_pr_status', args, wsSessionId, entries, view, text)
      if (args.format === 'json') return reply()
      if (view.watchers.length === 0) return reply(say`(no PR watchers)`)
      const lines = view.watchers.map((w) => {
        const parts = [providerIdPrefix(w.provider) + gitlabWatcherLabel(w.repo, w.host, gitlabHosts), '→', w.sessionId, say('fr.toutes_les', w.intervalSec), say('fr.suivies', w.tracked)]
        if (w.repositoryRule) parts.push(repositoryScopeText(w.repositoryRule))
        const access = forgeAccessText(w)
        if (access) parts.push(access)
        if (w.observe) parts.push(say('fr.observation_seule'))
        if (!w.enabled) parts.push(say('fr.pause_2'))
        if (w.audit) parts.push(say('fr.audit_2', w.auditMode))
        if (w.adversarialAudit) parts.push(say('fr.audit_contradictoire_2', w.auditMode))
        return parts.join(' ')
      })
      for (const w of view.watchers) {
        if (w.lastError) lines.push('Attention · ' + w.repo + ' · ' + w.lastError)
        else if (w.enabled && w.deferReason && w.deferReason !== 'unchanged') {
          lines.push(w.repo + ' · ' + (w.lastDeferred || watchResult(w.deferReason)))
        }
      }
      return reply(lines.join(String.fromCharCode(10)))
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_pr_stop',
    parameters: {
      repo: { type: 'string', required: true },
      delete: { type: 'boolean' },
      format: { type: 'string' },
    },
    async execute(args, say) {
      const toolAgents = agentsService(ctx)
      const agent = toolAgents && typeof toolAgents.currentInitiator === 'function' ? toolAgents.currentInitiator() : undefined
      const sessionId = agent && agent.id
      if (!sessionId) return toolError(args, say`no live session — watch_pr_stop must be called from a session turn`)
      const state = readState()
      const rawRepo = String(args.repo || '')
      if (!sessionId) return toolError(args, NEED_SESSION)
      const targets = stopTargets(state, sessionId, projectFilter(rawRepo, say, gitlabHosts), true)
      if (targets.length > 1) return toolError(args, ambiguity(targets))
      const candidates = ['pr:' + rawRepo + '#' + sessionId]
      const id = targets[0]?.id || candidates[0]
      if (!targets.length) {
        const message = say('fr.aucune_veille_pour_identifiants_recherches', rawRepo, candidates.join(' / '))
        return (args && args.format === 'json') ? JSON.stringify({ schemaVersion: 1, ok: false, id, error: message }) : '[error: ' + message + ']'
      }
      stopWatcher(id)
      if (args.delete === true) {
        delete state.watchers[id]
        state.deleted = { ...(state.deleted || {}), [id]: new Date().toISOString() }
        const savedDel = writeState(state)
        if (savedDel && savedDel.writeError) {
          return toolError(args, say('fr.echec_suppression_ecriture_etat_impossible', String((savedDel.writeError && savedDel.writeError.message) || say('fr.erreur_inconnue')), say(WRITE_FAIL_DELETE_HINT)))
        }
        if (args && args.format === 'json') return JSON.stringify({ schemaVersion: 1, ok: true, id, repo: args.repo, deleted: true })
        return say('fr.suppression_confirmee', id)
      }
      state.watchers[id].enabled = false
      const savedStop = writeState(state)
      if (savedStop && savedStop.writeError) {
        return toolError(args, say('fr.echec_mise_pause_ecriture_etat_impossible', String((savedStop.writeError && savedStop.writeError.message) || say('fr.erreur_inconnue')), say(WRITE_FAIL_PAUSE_HINT)))
      }
      if (args && args.format === 'json') return JSON.stringify({ schemaVersion: 1, ok: true, id, repo: args.repo })
      return say`stopped ${id}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_pr_ack',
    parameters: {
      repo: { type: 'string' },
      pr: { type: 'number', required: true },
      commentId: { type: 'number' },
      format: { type: 'string' },
    },
    async execute(args, say) {
      const toolAgents = agentsService(ctx)
      const agent = toolAgents && typeof toolAgents.currentInitiator === 'function' ? toolAgents.currentInitiator() : undefined
      const sessionId = agent && agent.id
      if (!sessionId) return toolError(args, say`no live session — watch_pr_ack must be called from a session turn`)
      const prNumber = Number(args.pr)
      if (!Number.isFinite(prNumber) || prNumber <= 0) return toolError(args, say('fr.doit_etre_entier_positif'))
      const state = readState()
      const watchers = Object.values(state.watchers || {}).filter((w) => w && w.kind === 'pr' && w.sessionId === sessionId)
      if (watchers.length === 0) return toolError(args, say('fr.cette_session_aucune_veille_creez_une'))
      let entry
      if (args.repo) {
        const rawRepo = String(args.repo)
        const candidates = watchers.filter(projectFilter(rawRepo, say, gitlabHosts))
        if (candidates.length > 1) return toolError(args, ambiguity(candidates))
        entry = candidates[0]
        if (!entry) return toolError(args, say('fr.cette_session_suit_pas_les', rawRepo))
      } else if (watchers.length === 1) {
        entry = watchers[0]
      } else {
        return toolError(args, say('fr.cette_session_veilles_indiquez_depot_dans', watchers.length, watchers.map((w) => w.repo).join(', ')))
      }
      const reason = migrationPause(state, entry)
      if (reason) return toolError(args, reason)
      const number = String(prNumber)
      let targetId
      if (args.commentId !== undefined && args.commentId !== null && args.commentId !== '') {
        targetId = Number(args.commentId)
        if (!Number.isSafeInteger(targetId) || targetId <= 0) return toolError(args, say('fr.commentid_doit_etre_entier_positif'))
      } else {
        if (instanceName(entry) && !gitlabHosts.includes(instanceName(entry))) return toolError(args, GITLAB_HOST_NOT_ALLOWED)
        const accountError = await checkWatcherAccount(entry)
        if (accountError) return toolError(args, accountError)
        const fetched = await fetchLatestPrCommentId(entry.repo, prNumber, entry.provider || 'github', say, entry.host)
        if (!fetched.ok) return toolError(args, say('fr.echec_lecture_dernier_commentaire', fetched.error))
        if (fetched.id === null) return toolError(args, say('fr.cette_aucun_commentaire_acquitter'))
        targetId = fetched.id
      }
      const live = readState()
      const liveEntry = live.watchers && live.watchers[entry.id]
      if (!sameGeneration(liveEntry, entry)) return toolError(args, say('fr.cette_veille_ete_supprimee_verifiez_watch'))
      if (!liveEntry.seenComments || typeof liveEntry.seenComments !== 'object' || Array.isArray(liveEntry.seenComments)) liveEntry.seenComments = {}
      const before = Object.prototype.hasOwnProperty.call(liveEntry.seenComments, number) ? liveEntry.seenComments[number] : null
      if (liveEntry) {
        const key = `pr:${prNumber}/comment`
        const row = liveEntry.obs && liveEntry.obs[key]
        const seen = prSeenState(liveEntry, row, number)
        if (targetId >= seen.commentId) {
          applyV2(liveEntry, handleV2(liveEntry, key, prCursor({
            commentId: targetId,
            reviewId: seen.reviewId,
            headOid: seen.headOid,
          }), {
            round: liveEntry.round + 1, at: new Date().toISOString(),
          }))
        }
      }
      syncPrCommentsProjection(liveEntry)
      const after = liveEntry.seenComments[number]
      const moved = before === null || Number(after) > Number(before)
      const savedAck = writeState(live)
      if (savedAck && savedAck.writeError) {
        return toolError(args, say('fr.curseur_des_commentaires_pas_ete_enregistre', String((savedAck.writeError && savedAck.writeError.message) || say('fr.erreur_inconnue'))))
      }
      if (args.format === 'json') {
        return JSON.stringify({
          schemaVersion: 1,
          ok: true,
          id: liveEntry.id,
          repo: liveEntry.repo,
          provider: liveEntry.provider || 'github',
          pr: prNumber,
          before,
          seenCommentId: after,
          moved,
        })
      }
      return say('fr.curseur_commentaires', prNumber, after, before === null ? say('fr.premier_acquittement') : say('fr.valeur_precedente', before))
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_start',
    parameters: {
      repositoryRule: { type: 'object' },
      repo: { type: 'string' },
      targetSessionId: { type: 'string' },
      intervalSec: { type: 'number' },
      labels: { type: 'array', items: { type: 'string' } },
      ignoreLabels: { type: 'array', items: { type: 'string' } },
      onlyAssigned: { type: 'boolean' },
      onlyNewComments: { type: 'boolean' },
      assignee: { type: 'string' },
      allowAuthors: { type: 'array', items: { type: 'string' } },
      trustedBots: { type: 'array', items: { type: 'string' } },
      observe: { type: 'boolean' },
      isolated: { type: 'boolean' },
      executionMode: { type: 'string' },
      workdir: { type: 'string' },
      activeHours: { type: 'string' },
      resume: { type: 'boolean' },
      format: { type: 'string' },
      batchLimit: { type: 'number' },
      maxWakesPerHour: { type: 'number' },
      sessionMaxWakes: { type: 'number' },
      isolateKeepDays: { type: 'number' },
      maxIsolated: { type: 'number' },
      goal: { type: 'string' },
      ackLabel: { type: 'string' },
      priority: { type: 'object' },
    },
    async execute(args, say) {
      const toolAgents = agentsService(ctx)
      const agent = toolAgents && typeof toolAgents.currentInitiator === 'function' ? toolAgents.currentInitiator() : undefined
      if (!(agent && agent.id)) return toolError(args, say`no live session — watch_start must be called from a session turn`)
      const resolved = await resolveSessionTarget(ctx, args, say)
      if (resolved.error) return toolError(args, resolved.error)
      const sessionId = resolved.target

      let repo = args.repo
      let inferredDirectory
      if (!repo) {
        // #39 : inférer d'abord depuis le remote git — un checkout GitLab/Gitee ne
        // doit plus interroger github.com. `gh repo view` ne reste que le repli
        // (aucun remote exploitable, ou hôte inconnu) ; des remotes en désaccord
        // produisent une erreur explicite au lieu de deviner.
        const cwd = discoveryDirectory(ctx, agent)
        inferredDirectory = cwd
        if (!cwd) return toolError(args, unavailableDirectory)
        const inferred = await inferRepoFromGitRemote(say, gitlabHosts, cwd)
        if (inferred && inferred.error) return toolError(args, inferred.error)
        if (inferred && inferred.spec) {
          repo = inferred.spec
        } else {
          const res = await run('gh', ['repo', 'view', '--json', 'nameWithOwner'], { cwd, env: discoveryEnv(ghEnv()) })
          try { repo = JSON.parse(res.stdout).nameWithOwner } catch { return say`[error: cannot infer repo]
${githubFailureText(res.stderr, say)}` }
        }
      }

      const parsedSpecs = String(repo).split(/[,\s]+/).map((item) => item.trim()).filter(Boolean).map((item) => ({ item, spec: parseRepoSpec(item, say, { gitlabHosts }) }))
      const bad = parsedSpecs.filter(({ spec }) => !spec.ok).map(({ item }) => item)
      if (bad.length > 0) {
        const shown = bad.map((v) => (v === undefined || v === null || String(v).trim() === '' ? say('fr.vide') : String(v))).join(', ')
        return toolError(args, say(REPO_SPEC_ERROR) + shown)
      }
      if (parsedSpecs.length === 0) return toolError(args, say('fr.indiquez_moins_depot_format_owner_name'))
      let rule
      if (args.repositoryRule !== undefined) {
        if (parsedSpecs.some(v => v.spec.provider === 'gitee')) return toolError(args, 'Le suivi du dépôt complet est disponible sur GitHub et GitLab.')
        try { rule = repositoryRule(args.repositoryRule) } catch (error) { return toolError(args, error.message) }
      }
      const repoList = parsedSpecs.map(({ item, spec }) => ({ repo: spec.repo, provider: spec.provider, host: spec.host, label: item }))
      const applyOne = async ({ repo, provider, host }) => {
      // #30 : l'identité encode l'hôte GitLab déclaré (deux instances, deux veilles).
      const state = readState()
      const id = watcherKeyFor(state, { repo, provider, host }, rule ? 'repo:' : '', sessionId, gitlabHosts)
      const existing = state.watchers && state.watchers[id]
      if (existing && (!sameProject(existing, { repo, provider, host }) || isContribution(existing))) return toolError(args, TARGET_CONFLICT)
      if (existing && !canManageWatcher(existing, resolved.owner)) {
        return toolError(args, say('fr.cette_veille_appartient_createur_modifiez_depuis', existing.sessionId, existing.ownerSessionId || existing.sessionId))
      }
      const expectedWatcher = { id, before: existing && { ...existing } }
      const entry = existing || {
        id, repo, provider, sessionId,
        // #30 : instance GitLab personnalisée (champ absent pour gitlab.com).
        ...(host ? { host } : {}),
        executionMode: 'inline',
        intervalSec: 60,
        cooldownMs: DEFAULT_COOLDOWN_MS,
        ackLabel: defaultAckLabel(provider, brand.defaultAckLabels),
        priority: { ...DEFAULT_TOOL_PRIORITY },
        cursor: null,
        seen: {},
        lastReported: {},
        enabled: true,
        createdAt: new Date().toISOString(),
      }
      if (resolved.routed && !entry.ownerSessionId) entry.ownerSessionId = resolved.owner
      if (typeof args.intervalSec === 'number' && args.intervalSec > 0) {
        entry.intervalSec = Math.max(30, Math.min(3600, Math.round(args.intervalSec)))
      }
      const patch = {}
      if (args.labels !== undefined) patch.labels = args.labels
      if (args.ignoreLabels !== undefined) patch.ignoreLabels = args.ignoreLabels
      if (args.onlyAssigned !== undefined) patch.onlyAssigned = args.onlyAssigned
      if (args.onlyNewComments !== undefined) patch.onlyNewComments = args.onlyNewComments
      if (args.assignee !== undefined) patch.assignee = args.assignee
      if (args.allowAuthors !== undefined) patch.allowAuthors = args.allowAuthors
      if (args.trustedBots !== undefined) patch.trustedBots = args.trustedBots
      if (Object.keys(patch).length > 0) entry.filters = mergeFilters(entry.filters, patch)
      if (typeof args.goal === 'string') entry.goal = args.goal.slice(0, 500)
      if (rule) {
        entry.kind = 'repository'
        entry.repositoryRule = rule
        entry.observe = rule.delivery === 'observe'
      } else if (typeof args.observe === 'boolean') entry.observe = args.observe
      if (typeof args.isolated === 'boolean') entry.isolated = args.isolated
      if (args.executionMode !== undefined) {
        if (!['inline', 'worker'].includes(String(args.executionMode))) return toolError(args, say`executionMode must be inline or worker`)
        entry.executionMode = String(args.executionMode)
      }
      if (typeof args.workdir === 'string' && args.workdir.trim()) {
        const workdir = args.workdir.trim()
        if (!isAbsolute(workdir)) return toolError(args, say`workdir must be an absolute path`)
        if (!existsSync(workdir)) return toolError(args, say`workdir does not exist: ${workdir}`)
        entry.workdir = workdir
      } else if ((entry.isolated || entry.executionMode === 'worker') && !entry.workdir) {
        entry.workdir = inferredDirectory ?? discoveryDirectory(ctx, agent)
        if (!entry.workdir) return toolError(args, unavailableWorkdir)
      }
      if (typeof args.activeHours === 'string') {
        const hoursCheck = validateActiveHours(args.activeHours, say)
        if (!hoursCheck.ok) return toolError(args, 'activeHours ' + hoursCheck.reason)
        entry.activeHours = hoursCheck.normalized || null
      }
      if (typeof args.batchLimit === 'number') entry.batchLimit = Math.max(1, Math.min(20, Math.round(args.batchLimit)))
      if (typeof args.maxWakesPerHour === 'number') entry.maxWakesPerHour = Math.max(1, Math.min(60, Math.round(args.maxWakesPerHour)))
      if (typeof args.sessionMaxWakes === 'number') entry.sessionMaxWakes = Math.max(1, Math.min(60, Math.round(args.sessionMaxWakes)))
      if (typeof args.isolateKeepDays === 'number') entry.isolateKeepDays = Math.max(1, Math.min(30, Math.round(args.isolateKeepDays)))
      if (typeof args.maxIsolated === 'number') entry.maxIsolated = Math.max(1, Math.min(50, Math.round(args.maxIsolated)))
      if (typeof args.ackLabel === 'string' && args.ackLabel.trim()) entry.ackLabel = resolveAckLabel(entry.ackLabel, args.ackLabel.trim().slice(0, 60))
      if (args.priority && typeof args.priority === 'object' && !Array.isArray(args.priority)) {
        const current = entry.priority && typeof entry.priority === 'object' && !Array.isArray(entry.priority) ? entry.priority : {}
        const next = { ...DEFAULT_TOOL_PRIORITY, ...current }
        for (const key of ['reopened', 'comments', 'labels', 'unassigned', 'stale']) {
          if (Object.hasOwn(args.priority, key) && typeof args.priority[key] === 'boolean') next[key] = args.priority[key]
        }
        entry.priority = next
      }
      const wasPaused = existing && existing.enabled === false
      const keepPaused = args.resume === false && wasPaused
      entry.enabled = !keepPaused
      state.watchers = state.watchers || {}
      if (!existing || wasPaused) {
        const mine = Object.values(state.watchers).filter((w) => w && w.sessionId === sessionId && w.enabled !== false)
        if (mine.length >= MAX_WATCHERS_PER_SESSION) {
          return toolError(args, say('fr.limite_veilles_actives_par_session_veilles_2', MAX_WATCHERS_PER_SESSION, mine.length))
        }
      }
      const warnings = existing ? [] : await checkNewWatcher(entry, say, rule ? 'repository' : 'issue')
      //
      // choose separate directories or worktrees to avoid conflicting edits.
      //
      if (entry.workdir) {
        const norm = (p) => String(p).replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
        const mineWd = norm(entry.workdir)
        const clashes = Object.values(state.watchers || {}).filter((w) => {
          if (!w || w.id === id || !w.workdir) return false
          if (w.enabled === false) return false
          if (w.sessionId === sessionId) return false
          return norm(w.workdir) === mineWd
        })
        if (clashes.length) {
          const names = clashes.slice(0, 3).map((w) => w.repo + ' → ' + w.sessionId).join(', ')
          warnings.push(say('fr.workdir_est_deja_utilise_par_session', names))
        }
      }
      state.watchers[id] = migrateV1Watermark(entry)
      // Une suppression concurrente doit prévaloir sur le résultat de la lecture en cours.
      {
        const willBeRunning = entry.enabled !== false
        const becomesNewlyRunning = willBeRunning && (!existing || existing.enabled === false)
        if (becomesNewlyRunning) {
          const fresh = readState()
          const freshMine = Object.values(fresh.watchers || {})
            .filter((w) => w && w.sessionId === sessionId && w.enabled !== false)
          const alreadyRunningOnDisk = Boolean(fresh.watchers && fresh.watchers[id] && fresh.watchers[id].enabled !== false)
          if (!alreadyRunningOnDisk && freshMine.length >= MAX_WATCHERS_PER_SESSION) {
            return toolError(args, say('fr.limite_veilles_actives_par_session_apres', MAX_WATCHERS_PER_SESSION, freshMine.length, wasPaused ? say('fr.reprise') : say('fr.ajout')))
          }
        }
      }
      const savedStart = writeState({ watchers: { [id]: state.watchers[id] } }, { revive: [id], expectedWatcher })
      if (savedStart && savedStart.writeError) {
        const why = String((savedStart.writeError && savedStart.writeError.message) || say('fr.erreur_inconnue'))
        return toolError(args, say('fr.echec_creation_veille_ecriture_etat_impossible', why))
      }
      stopWatcher(id)
      startWatcher(state.watchers[id])
      const flags = []
      if (wasPaused && entry.enabled) flags.push(say('fr.veille_precedemment_pause_reprise_lors_cet'))
      if (wasPaused && !entry.enabled) flags.push(say('fr.veille_maintenue_pause_resume_false'))
      if (entry.observe === true) flags.push(say(OBSERVE_FLAG_TEXT))
      if (entry.isolated === true) flags.push('isolated')
      if (entry.activeHours) flags.push('activeHours=' + entry.activeHours)
      if (entry.filters && entry.filters.labels && entry.filters.labels.length) flags.push('labels=' + entry.filters.labels.join(','))
      if (entry.filters && entry.filters.onlyAssigned) flags.push('onlyAssigned' + (entry.filters.assignee ? '(' + entry.filters.assignee + ')' : ''))
      if (entry.filters && entry.filters.onlyNewComments) flags.push('onlyNewComments')
      if (entry.filters && entry.filters.allowAuthors && entry.filters.allowAuthors.length) flags.push(say('fr.auteurs', entry.filters.allowAuthors.join(',')))
      if (entry.batchLimit) flags.push('batch=' + entry.batchLimit)
      if (entry.maxWakesPerHour) flags.push('perHour=' + entry.maxWakesPerHour)
      if (entry.goal) flags.push('goal=' + JSON.stringify(entry.goal.slice(0, 40)))
      if (resolved.revived) flags.push(coldTargetNote)
      return { entry, existing, flags, id, repo, warnings }

      }
      {
        const snapshot = readState()
        const mine = Object.values(snapshot.watchers || {}).filter((w) => w && w.sessionId === sessionId && w.enabled !== false)
        const idOf = project => watcherKeyFor(snapshot, project, rule ? 'repo:' : '', sessionId, gitlabHosts)
        for (const project of repoList) {
          const key = idOf(project)
          if (args.resume === false && snapshot.watchers?.[key]?.enabled === false) continue
          const reason = migrationConflict(snapshot, key, { ...project, sessionId, kind: rule ? 'repository' : 'issue' })
          if (reason) return toolError(args, reason)
        }
        const incoming = repoList.filter((item) => !(snapshot.watchers || {})[idOf(item)])
        const room = MAX_WATCHERS_PER_SESSION - mine.length
        if (incoming.length > room) {
          return toolError(args, say('fr.limite_veilles_actives_par_session_veilles_3', MAX_WATCHERS_PER_SESSION, mine.length, incoming.length))
        }
        {
          const total = Object.keys(snapshot.watchers || {}).length
          if (total + incoming.length > MAX_WATCHERS_TOTAL) {
            return toolError(args, say('fr.limite_globale_veilles_veilles_existantes_veilles', MAX_WATCHERS_TOTAL, total, incoming.length))
          }
        }
      }
      const applied = []
      for (const item of repoList) {
        const result = await applyOne(item)
        if (typeof result === 'string') return result
        applied.push(result)
      }
      const warnings = applied.flatMap((item) => item.warnings || [])
      if (args && args.format === 'json') {
        const first = applied[0]
        const base = JSON.parse(JSON.stringify({ schemaVersion: 1, ok: true, repo: first.repo, sessionId, id: first.id, intervalSec: first.entry.intervalSec,
          flags: first.flags, filters: first.entry.filters || {}, updated: Boolean(first.existing), observe: first.entry.observe === true,
          isolated: first.entry.isolated === true, activeHours: first.entry.activeHours || null }))
        if (rule) base.repositoryRule = rule
        base.repos = applied.map((item) => ({ repo: item.repo, id: item.id, updated: Boolean(item.existing), ...(item.warnings.length ? { warnings: item.warnings } : {}) }))
        if (warnings.length) base.warnings = warnings
        return JSON.stringify(base, null, 2)
      }
      const lines = applied.map((item) => say`watching ${item.repo} → session ${sessionId} every ${item.entry.intervalSec}s`
        + (item.flags.length ? ' [' + item.flags.join(' ') + ']' : '')
        + (item.existing ? say` (updated existing watcher)` : ''))
      for (const item of applied) {
        for (const warning of item.warnings || []) lines.push('WARN ' + item.repo + ' : ' + warning)
      }
      return lines.join(String.fromCharCode(10))
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_status',
    parameters: {
      format: { type: 'string' },
      cursor: { type: 'string' },
    },
    async execute(args, say) {
      const wsSessionId = statusSession()
      if (!wsSessionId) return statusError(args)
      const state = readState()
      const list = watchersForScope(state, wsSessionId)
      // Ne jamais ajouter une lecture partagée aux veilles gérables. Seule
      // la session courante de l’hôte peut être destinataire de cette vue.
      const shared = sharedWatches(sharingProfile(), wsSessionId)
      const reply = (view, local) => statusPage('watch_status', args, wsSessionId, list,
        shared.length ? { ...view, shared } : view,
        args.format === 'json' ? undefined : [local, ...shared.map(sharedWatchText)].filter(Boolean).join('\n'))
      const prOnly = list.filter((w) => w && (w.kind === 'pr' || String(w.id || '').startsWith('pr:')))
      const nonPr = list.filter((w) => !(w && (w.kind === 'pr' || String(w.id || '').startsWith('pr:'))))
      if (!nonPr.length && prOnly.length) {
        const blocked = prOnly.filter(w => migrationPause(state, w))
        const targets = blocked.length ? blocked : prOnly
        const names = targets.slice(0, 3).map(w =>
          providerIdPrefix(w.provider) + gitlabWatcherLabel(w.repo, w.host, gitlabHosts)).join(', ')
        const more = targets.length > 3 ? say('fr.message') : ''
        const hint = blocked.length
          ? 'Consultez watch_pr_status pour examiner les suivis de PR bloqués (' + names + more + '). ' + MIGRATION_PAUSE
          : say('fr.cette_session_veilles_consultez_watch_status', prOnly.length, names, more)
        return reply({ schemaVersion: 1, session: null, watchers: [], prWatchersOnly: prOnly.length, hint },
          say`(no issue watchers) ${hint}`)
      }
      if (!list.length) return reply({ schemaVersion: 1, session: null, watchers: [] },
        shared.length ? '' : say`(no watchers)`)
      const view = statusView(list, {
        nextPollAt,
        ...(wsSessionId ? { sessionId: wsSessionId } : {}),
        bootAt: bootPollBootAt(),
        // Référence issue #11.
        defaultAckLabels: brand.defaultAckLabels,
      })
      if (args.format === 'json') return reply(view)
      const body = view.watchers.map((w, index) => {
        const parts = [providerIdPrefix(w.provider) + gitlabWatcherLabel(w.repo, w.host, gitlabHosts), '→', w.sessionId, say('fr.toutes_les', w.intervalSec)]
        if (w.repositoryRule) parts.push(repositoryScopeText(w.repositoryRule))
        if (w.repositoryRule?.delivery === 'inbox') parts.push('Notifications du panneau sans réveil')
        if (w.repositoryStatus?.unread) parts.push('À lire dans le panneau · ' + w.repositoryStatus.unread)
        if (w.repositoryStatus?.coverageGaps?.length) {
          const dates = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC' })
          const gaps = w.repositoryStatus.coverageGaps.map(gap => [
            gap.from ? dates.format(new Date(gap.from)) : 'Début inconnu',
            '→', dates.format(new Date(gap.to)), 'UTC ·', gap.reason,
          ].join(' '))
          parts.push('Périodes à vérifier — ' + gaps.join(' / '))
        }
        if (w.repositoryStatus?.sources?.length) {
          const sources = w.repositoryStatus.sources.map(item => [item.label, item.reason,
            item.httpStatus && 'HTTP ' + item.httpStatus].filter(Boolean).join(' · '))
          parts.push('Sources du dernier sondage — ' + sources.join(' / '))
        }
        const access = forgeAccessText(w)
        if (access) parts.push(access)
        if (w.observe) parts.push(say('fr.observation_seule'))
        if (w.isolated) parts.push(say('fr.isolation'))
        if (!w.enabled) parts.push(say('fr.pause_2'))
        if (w.activeHours) parts.push(say('fr.plages_horaires', w.activeHours))
        if (w.labels.length) parts.push(say('fr.etiquettes', w.labels.join(',')))
        if (w.onlyAssigned) parts.push(say('fr.elements_assignes'))
        if (w.onlyNewComments) parts.push(say('fr.nouveaux_commentaires_uniquement'))
        const problems = []
        if (w.enabled && w.deferReason) parts.push('| ' + watchResult(w.deferReason))
        if (w.silentWakes >= 2) problems.push(say('fr.reveils_sans_reponse', w.silentWakes))
        // La projection conserve l'ordre des veilles hors PR, mais pas tous leurs identifiants.
        const reason = migrationPause(state, nonPr[index])
        if (reason) problems.push(reason)
        else if (w.lastError) {
          const full = String(w.lastError)
          const cut = full.indexOf(' (')
          const main = (cut >= 0 ? full.slice(0, cut) : full).slice(0, 60)
          const hint = cut >= 0 ? full.slice(cut) : ''
          problems.push(say('fr.dernier_echec', main, hint))
        }
        if (w.enabled && w.lastPoll) {
          const age = Date.now() - Date.parse(w.lastPoll)
          if (Number.isFinite(age) && age > Math.max(w.intervalSec * 3000, 300000)) {
            problems.push(say('fr.aucune_interrogation_depuis_min', Math.round(age / 60000)))
          }
        }
        if (!w.lastPoll) problems.push(say('fr.jamais_interroge'))
        if (problems.length) parts.push('| ' + problems.join(' · '))
        return parts.join(' ')
      }).join(String.fromCharCode(10))
      const s2 = view.session
      const summary = say`session: ${s2.used}/${s2.cap} wakes last hour${(s2.capped > 0 ? say('fr.veilles_pause_plafond', s2.capped) : '')}${(s2.suggest ? say('fr.plafond_conseille', s2.suggest) : '')}`
      return reply(view, body + String.fromCharCode(10) + summary)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_stop',
    parameters: {
      repo: { type: 'string', required: true },
      delete: { type: 'boolean' },
      format: { type: 'string' },
    },
    async execute(args, say) {
      const toolAgents = agentsService(ctx)
      const agent = toolAgents && typeof toolAgents.currentInitiator === 'function' ? toolAgents.currentInitiator() : undefined
      const sessionId = agent && agent.id
      const state = readState()
      const rawRepo = String(args.repo || '')
      if (!sessionId) return toolError(args, NEED_SESSION)
      const targets = stopTargets(state, sessionId, projectFilter(rawRepo, say, gitlabHosts), false)
      if (targets.length > 1) return toolError(args, ambiguity(targets))
      const candidates = ['' + rawRepo + '#' + sessionId]
      const id = targets[0]?.id || candidates[0]
      if (!targets.length) {
        const message = say('fr.aucune_veille_pour_identifiants_recherches_2', rawRepo, candidates.join(' / '))
        return (args && args.format === 'json') ? JSON.stringify({ schemaVersion: 1, ok: false, id, error: message }) : '[error: ' + message + ']'
      }
      stopWatcher(id)
      if (args.delete === true) {
        delete state.watchers[id]
        state.deleted = { ...(state.deleted || {}), [id]: new Date().toISOString() }
        const savedDel = writeState(state)
        if (savedDel && savedDel.writeError) {
          return toolError(args, say('fr.echec_suppression_ecriture_etat_impossible', String((savedDel.writeError && savedDel.writeError.message) || say('fr.erreur_inconnue')), say(WRITE_FAIL_DELETE_HINT)))
        }
        if (args && args.format === 'json') return JSON.stringify({ schemaVersion: 1, ok: true, id, repo: args.repo, deleted: true })
        return say('fr.suppression_confirmee', id)
      }
      state.watchers[id].enabled = false
      const savedStop = writeState(state)
      if (savedStop && savedStop.writeError) {
        return toolError(args, say('fr.echec_mise_pause_ecriture_etat_impossible', String((savedStop.writeError && savedStop.writeError.message) || say('fr.erreur_inconnue')), say(WRITE_FAIL_PAUSE_HINT)))
      }
      if (args && args.format === 'json') return JSON.stringify({ schemaVersion: 1, ok: true, id, repo: args.repo })
      return say`stopped ${id}`
    },
  }))
}
