// Collecte REST en lecture seule. La session possède l'authentification,
// les règles et la transaction qui enregistre ensemble les événements et l'état.
import { createHash } from 'node:crypto'
import { redact } from './redact.js'
import { commentList, visibleNote, resetAbsences, markPresent,
  finishComments, restartComments, invalidateCommentScans } from './repository-comments.js'
import { memberEvent, memberLogin, memberPage } from './repository-members.js'
import { isProtection, protectionPage } from './repository-protections.js'
import { hasAccessScans, inventorySource, resetInventory, resetAccessScans } from './repository-inventory.js'
import { suspendPrivateReads, privateTypes, privateSources, privateSource, privateAllowed, privateRecord, privateAction,
  restrictedActivity, cursorSource, privateQuery, privateCursor, paginationLink } from './repository-private.js'
import { observeSettings, githubSettings } from './repository-settings.js'
import { socialFields } from './repository-social.js'
import { githubWiki, wikiPage } from './repository-wiki.js'
import { deploymentDetails, environmentPage, resetEnvironmentPage } from './repository-deliveries.js'
import { checkAttempt, deferAttempts, failedJob, linkFailedJobs } from './repository-ci.js'
import { fullSha, referencePage, referenceTotals, resetReferencePage, comparisonRoute, comparisonPaths, queueComparisons } from './git-references.js'

export const REPOSITORY_EVENT_FAMILIES = Object.freeze(['ci', 'issues', 'comments', 'reviews', 'git', 'releases', 'activity'])
const PAGE_SIZE = 100
const MAX_HISTORY = 2000
// Même budget de positions que la déduplication du journal de dépôt.
const MAX_TICKET_POSITIONS = 8000
const MAX_PENDING = 500
const UPDATED_LISTS = new Set(['issue', 'pull', 'issueNote', 'pullNote'])
// Ces flux ne sont pas nécessairement classés par date de modification.
// Relire leur tête à la reprise sans en déduire une fin d'historique.
const LIVE_LISTS = new Set(['pipeline', 'child', 'event', 'deployment', 'release', 'package', ...Object.keys(privateSources)])
const deployment = type => type === 'deployment' || type === 'deploymentStatus'
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const text = (value, limit = 200) => redact(value).replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, limit)
const numericId = value => /^[1-9]\d{0,19}$/.test(String(value ?? ''))
const timestamp = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : ''
// Garder cette projection dans l’empreinte persistée des versions antérieures.
// Les filtres lisent les métadonnées affinées après le calcul de la révision.
const legacyMentions = row => [...new Set((String(row.body || row.description || '').match(/@[A-Za-z0-9][A-Za-z0-9_.-]*/g) || [])
  .slice(0, 100).map(value => text(value.slice(1), 80)))]
const header = (headers, name) => headers?.get?.(name) ?? Object.entries(headers || {})
  .find(([key]) => key.toLowerCase() === name)?.[1]

// GitLab distingue la décision individuelle de l’état global de la MR.
// Les hooks « approved » et « unapproved » concernent cet état global.
export function individualApproval(event) {
  if (event.provider !== 'gitlab') return ''
  if (event.type === 'mr' && ['approval', 'unapproval'].includes(event.action)) return event.action
  if (event.type === 'approvals') {
    if (event.action === 'approved') return 'approval'
    if (event.action === 'withdrawn') return 'unapproval'
  }
  return ''
}

// GitLab peut envoyer l’identifiant global par webhook alors que la liste
// REST identifie la même publication par son tag. GitHub expose le même id.
function releaseIdentity(event) {
  const id = event.provider === 'gitlab' && event.tag || event.resourceId
  const identity = [event.provider, event.host, String(event.projectId), 'release', String(id)]
  if (event.releaseTagKey) identity.push(event.releaseTagKey)
  return identity
}

// La même transition peut arriver par webhook puis par sondage. L'identifiant
// d'une livraison de transport ne suffit pas pour rapprocher les deux.
export function repositoryCorrelationKey(event, body = '', nativeAt = event.at) {
  if (event.social) return digest([repositorySeries(event), event.action])
  const approval = individualApproval(event)
  if (approval && event.actor && numericId(event.number)) return digest([repositorySeries(event), approval])
  // Les notes peuvent changer sans nouvelle date de publication. Rapprocher
  // leur contenu sans conserver le texte dans le relais ou le journal.
  if (event.type === 'release') {
    return digest([...releaseIdentity(event), event.action === 'deleted', event.tag, event.releaseTitleKey || event.title,
      event.status, Boolean(event.prerelease), nativeAt, body ?? ''])
  }
  const identity = [event.provider, event.host, String(event.projectId), event.type, String(event.resourceId)]
  // La suppression peut reprendre exactement la dernière version de l’objet.
  // Ne pas distinguer systématiquement « edited » du « updated » de l’API,
  // afin de conserver aussi les rapprochements déjà enregistrés.
  if (event.action === 'deleted' && ['issue', 'mr', 'pr', 'milestone', 'label', 'package'].includes(event.type)) {
    identity.push('deleted')
  }
  if (event.type === 'mr' && ['approval', 'unapproval', 'approved', 'unapproved'].includes(event.action)) {
    identity.push(event.action, event.actor)
  }
  // Le webhook GitLab peut n’exposer qu’un SHA court et l’heure du
  // changement de statut. Le relevé REST porte l’ID et l’état natifs.
  if (deployment(event.type)) {
    if (event.provider === 'gitlab' && ['approved', 'rejected'].includes(event.status)) {
      return digest([...identity, event.status, event.actor, nativeAt])
    }
    return digest([...identity, event.status])
  }
  // Un statut et une vérification peuvent avoir le même numéro et la même
  // révision. L’heure de réception et le nom de branche varient selon le canal.
  if (event.type === 'check' && event.channel) {
    return digest([...identity, event.channel, event.sha, event.rawStatus || event.status])
  }
  // GitLab crée une nouvelle tâche à chaque relance. Le compteur de relances
  // du webhook et le SHA ne sont pas systématiquement exposés par la liste REST.
  if (event.type === 'job' && event.provider === 'gitlab') {
    return digest([...identity, String(event.pipelineId), event.status === 'unknown' ? event.rawStatus : event.status])
  }
  if (event.type === 'pipeline' || event.type === 'job') {
    return digest([...identity, event.attempt || 1, event.status, event.sha])
  }
  if (event.type === 'comment') {
    if (event.action === 'deleted' || event.action === 'unavailable') return digest([...identity, event.channel, 'absent'])
    if (event.action === 'available') return digest([...identity, event.channel, 'available', event.id])
    return digest([...identity, event.channel, false, event.resolved, body])
  }
  // GitHub annonce la même publication par deux canaux. L’horodatage
  // du paquet parent peut changer entre les deux. Une modification ultérieure
  // reste distincte de la publication, tout comme une nouvelle version native.
  if (event.type === 'package' && (event.versionId || event.version)) {
    const version = event.versionId ? ['id', event.versionId] : ['version', event.version]
    const published = event.provider === 'github' && event.action === 'published'
    return digest([...identity, version, event.action, ...(published ? [] : [nativeAt, event.status, event.title])])
  }
  if (event.type === 'wiki') return digest([...identity, event.sha, event.action])
  if (event.type === 'member') return digest([...identity, event.action, event.status, event.actor])
  if (event.type === 'discussion') return digest([...identity, nativeAt, event.action, event.status, event.title, body])
  // Sur GitHub submitted_at reste la date de soumission de la revue.
  // Seul le texte et l’état distinguent deux avis successifs sur le même fil.
  if (event.type === 'review') return digest([...identity, String(event.number), event.status, body ?? ''])
  if (event.type === 'reviewThread') return digest([...identity, event.at, event.action])
  if (['issue', 'mr', 'pr'].includes(event.type)) {
    return digest([...identity, nativeAt, event.status, event.sha, event.title, body, event.labels, event.assignees,
      event.milestone, event.draft])
  }
  if (event.type === 'branch' || event.type === 'tag') {
    // Pour la création et la suppression, le journal peut omettre le SHA
    // que le webhook transmet sous forme de commit ou de chaîne de zéros.
    const head = event.action === 'pushed' ? event.sha : ''
    return digest([event.provider, event.host, String(event.projectId), event.type, event.branch || event.tag, head, event.action])
  }
  return digest([...identity, event.at, event.status, event.sha, event.title])
}

// Une branche n'a pas d'identifiant permanent. L'ID d'une ligne du journal
// désigne l'opération, et celui d'un webhook désigne la livraison.
export function repositorySeries(event) {
  const { type, resourceId } = event
  if (event.social && resourceId) {
    return digest([event.provider, event.host, String(event.projectId), event.social, String(resourceId)])
  }
  if (individualApproval(event) && event.actor && numericId(event.number)) {
    // L’API utilise l’iid du projet et le webhook fournit aussi l’id global.
    return digest([event.provider, event.host, String(event.projectId), 'approval', String(event.number), event.actor])
  }
  if (type === 'branch' || type === 'tag') {
    const name = event.branch || event.tag
    return name ? digest([type, name]) : ''
  }
  if ((type === 'settings' || type === 'member' || type === 'wiki' && event.provider === 'gitlab' ||
      isProtection(type) && event.provider === 'github') && resourceId) {
    return digest([event.provider, event.host, String(event.projectId), type, String(resourceId)])
  }
  if (type === 'release' && resourceId) return digest(releaseIdentity(event))
  if (type === 'review' && resourceId) {
    return digest([event.provider, event.host, String(event.projectId), type, String(event.number), String(resourceId)])
  }
  if (type === 'package' && resourceId) {
    // Une ligne GitLab peut retrouver son état précédent. Chez GitHub,
    // les deux noms de webhook désignent la même publication.
    const scope = [event.provider, event.host, String(event.projectId), type, String(resourceId)]
    if (event.provider === 'gitlab') return digest(scope)
    if (event.action === 'published' && (event.version || event.versionId)) return digest([...scope, event.version])
  }
  if (resourceId && deployment(type)) {
    const approval = event.provider === 'gitlab' && ['approved', 'rejected'].includes(event.status)
    return digest([type, String(resourceId), approval ? event.actor : ''])
  }
  if (!resourceId || !['comment', 'discussion', 'reviewThread', 'issue', 'pr', 'mr', 'pipeline', 'job', 'check'].includes(type)) return ''
  return digest([type, event.channel, String(resourceId)])
}

function safeUrl(value, host) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.host !== host || url.username || url.password) return ''
    return redact(url.origin + url.pathname + url.hash)
  } catch {
    return ''
  }
}

export function retryDelay(response, now) {
  const value = response.retryAfter ?? header(response.headers, 'retry-after')
  const delay = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - now) / 1000)
  const remaining = header(response.headers, 'x-ratelimit-remaining') ?? header(response.headers, 'ratelimit-remaining')
  const reset = header(response.headers, 'x-ratelimit-reset') ?? header(response.headers, 'ratelimit-reset')
  const valid = seconds => Number.isSafeInteger(seconds) && seconds > 0 && now + seconds * 1000 <= 8.64e15
  if (valid(delay)) return delay
  if (String(remaining) === '0') {
    const untilReset = Math.ceil(Number(reset) - now / 1000)
    return valid(untilReset) ? untilReset : 60
  }
  return response.status === 429 ? 60 : 0
}

// L'identifiant connu dès la création précède le premier journal. Une adresse
// réattribuée ne doit pas servir de référence, même pendant l'initialisation.
export function projectIdentity(data, provider, repo, expectedId) {
  if (!numericId(data?.id)) return { error: 'Identité du projet invérifiable.' }
  const projectId = String(data.id)
  if (expectedId != null && String(expectedId) !== projectId) {
    return { error: 'Projet remplacé. Vérifier la connexion avant reprise.' }
  }
  const canonical = provider === 'gitlab' ? data.path_with_namespace : data.full_name
  if (canonical != null && (typeof canonical !== 'string' || canonical.toLowerCase() !== repo.toLowerCase())) {
    return { error: 'Le dépôt a été renommé. Vérifier sa nouvelle adresse.' }
  }
  return { projectId }
}

// Les étoiles sont des jokers, jamais des expressions régulières saisies par un tiers.
export function matchesRepositoryPattern(pattern, value) {
  if (!value) return false
  const parts = pattern.split('*')
  const s = String(value)
  if (parts.length === 1) return pattern === s
  const first = parts.shift(), last = parts.pop()
  if (!s.startsWith(first) || !s.endsWith(last)) return false
  let offset = first.length
  for (const part of parts) {
    offset = s.indexOf(part, offset)
    if (offset < 0) return false
    offset += part.length
  }
  return offset <= s.length - last.length
}

const accepts = (values, name) => !values?.length || values.some(pattern => matchesRepositoryPattern(pattern, name))
const commitDetail = key => key === 'checkRun' || key === 'commitStatus'

// Les URL de pagination reçues de la forge ne sont jamais exécutées.
// Les détails utilisent des numéros ou des SHA complets dans des chemins fixes.
function catalog(gl, selected, rule) {
  const checks = !gl && selected.includes('ci') && accepts(rule?.types, 'check') &&
    !rule?.jobNames?.length && !rule?.stages?.length
  const actions = !checks || accepts(rule?.types, 'pipeline') || accepts(rule?.types, 'job')
  const sources = []
  function add(key, families, route, field) {
    const active = families.filter(name => selected.includes(name))
    if (active.length) sources.push({ key, families: active, route, field, detail: typeof route === 'function' })
  }
  if (actions) {
    add('pipeline', ['ci'], gl ? 'pipelines?order_by=updated_at&sort=desc' : 'actions/runs', gl ? '' : 'workflow_runs')
    if (!gl) add('attempt', ['ci'], item => 'actions/runs/' + item.id + '/attempts/' + item.attempt)
    if (gl) add('child', ['ci'], 'pipelines?source=parent_pipeline&order_by=updated_at&sort=desc')
    add('job', ['ci'], item => gl ? 'pipelines/' + item.id + '/jobs?include_retried=true'
      : 'actions/runs/' + item.id + (item.attempt ? '/attempts/' + item.attempt : '') + '/jobs', gl ? '' : 'jobs')
  }
  add('issue', gl ? ['issues', 'comments'] : ['issues'], gl
    ? 'issues?state=all&order_by=updated_at&sort=desc' : 'issues?state=all&sort=updated&direction=desc')
  add('pull', gl ? ['reviews', 'comments'] : ['reviews'], gl
    ? 'merge_requests?state=all&order_by=updated_at&sort=desc' : 'pulls?state=all&sort=updated&direction=desc')
  if (gl) {
    add('issueNote', ['comments'], item => 'issues/' + item.id + '/notes?order_by=updated_at&sort=desc&activity_filter=only_comments')
    add('pullNote', ['comments'], item => 'merge_requests/' + item.id + '/notes?order_by=updated_at&sort=desc&activity_filter=only_comments')
    add('approvals', ['reviews'], item => 'merge_requests/' + item.id + '/approvals')
  } else {
    add('issueNote', ['comments'], 'issues/comments?sort=updated&direction=desc')
    add('pullNote', ['comments'], 'pulls/comments?sort=updated&direction=desc')
    add('commitNote', ['comments'], 'comments')
    add('review', ['reviews'], item => 'pulls/' + item.id + '/reviews')
  }
  // Le journal commun ne prouve aucun droit sur une source restreinte.
  const separateOnly = rule?.types?.some(type => type === 'settings' || privateSource(type)) &&
    rule.types.every(type => type === 'settings' || privateSource(type) || [
      'issue', 'pr', 'mr', 'review', 'approvals', 'pipeline', 'job', 'check', 'comment',
      'release', 'deployment', 'deploymentStatus', 'package', 'environment', 'branch', 'tag',
    ].includes(type))
  const journals = gl ? ['git', 'activity', 'comments'] : ['git', 'activity']
  add('event', separateOnly ? journals.filter(f => f !== 'activity') : journals, 'events')
  add('branch', checks ? ['git', 'ci'] : ['git'], gl ? 'repository/branches' : 'branches')
  add('tag', ['git'], gl ? 'repository/tags' : 'tags')
  const delivers = type => accepts(rule?.types, type)
  if (delivers('release')) add('release', ['releases'], 'releases')
  if (delivers('deployment') || (!gl && delivers('deploymentStatus'))) {
    add('deployment', ['releases'], gl ? 'deployments?order_by=updated_at&sort=desc' : 'deployments')
  }
  if (gl && delivers('package')) add('package', ['releases'], 'packages?order_by=created_at&sort=desc&include_versionless=true')
  if (!gl && delivers('deploymentStatus')) add('deploymentStatus', ['releases'], item => 'deployments/' + item.id + '/statuses')
  if (delivers('environment')) add('environment', ['releases'], 'environments', gl ? '' : 'environments')
  if (checks) {
    add('checkRun', ['ci'], item => 'commits/' + item.id + '/check-runs?filter=all', 'check_runs')
    add('commitStatus', ['ci'], item => 'commits/' + item.id + '/statuses')
  }
  if (accepts(rule?.types, 'member')) add('member', ['activity'], gl ? 'members/all' : 'collaborators?affiliation=all')
  if (gl && accepts(rule?.types, 'wiki')) add('wiki', ['activity'], 'wikis?with_content=1')
  if (delivers('branchProtection')) add('branchProtection', ['activity'], gl ? 'protected_branches' : 'branches?protected=true')
  if (gl && delivers('tagProtection')) add('tagProtection', ['activity'], 'protected_tags')
  if (!gl && delivers('ruleset')) add('ruleset', ['activity'], 'rulesets?includes_parents=true')
  for (const key of privateTypes(gl)) if (delivers(key)) add(key, ['activity'], privateSources[key][0])
  return sources
}

function ciStatus(value) {
  const status = String(value || '').toLowerCase()
  if (['failure', 'failed', 'timed_out', 'startup_failure'].includes(status)) return 'failed'
  if (['queued', 'requested', 'waiting_for_resource', 'preparing', 'created', 'scheduled', 'pending'].includes(status)) return 'pending'
  if (['in_progress', 'running', 'canceling'].includes(status)) return 'running'
  if (['action_required', 'manual', 'waiting', 'blocked'].includes(status)) return 'manual'
  if (['cancelled', 'canceled'].includes(status)) return 'canceled'
  if (['success', 'skipped'].includes(status)) return status
  return 'unknown'
}

// Une copie du journal n’a ni l’identité ni les filtres de la ressource.
// La laisser passer comme activité contournerait les familles décochées,
// même si la lecture du flux spécialisé est refusée par la forge.
const githubCopies = new Set([
  'IssuesEvent', 'IssueCommentEvent', 'CommitCommentEvent', 'PullRequestEvent', 'PullRequestReviewEvent',
  'PullRequestReviewCommentEvent', 'PullRequestReviewThreadEvent', 'DiscussionEvent', 'DiscussionCommentEvent',
  'ReleaseEvent', 'DeploymentEvent', 'DeploymentStatusEvent', 'PackageEvent', 'RegistryPackageEvent',
  'WorkflowRunEvent', 'WorkflowJobEvent', 'CheckRunEvent', 'CheckSuiteEvent', 'StatusEvent', 'LabelEvent', 'MilestoneEvent',
])
const gitlabCopies = new Set([
  'Issue', 'WorkItem', 'MergeRequest', 'Milestone', 'Label', 'Release', 'Deployment', 'Package',
  'Pipeline', 'Build', 'Ci::Pipeline', 'Ci::Build',
])

export function restrictedGitlabNote(row) {
  return Boolean(row?.event_type === 'confidential_note' || row?.internal || row?.confidential || row?.system)
}

function journalItem(row, { gl, state, host, repo, trackWiki }) {
  const generic = { key: 'event', row }
  if (!gl && (row.type === 'ForkEvent' || row.type === 'WatchEvent')) {
    if ((row.repo?.id != null && String(row.repo.id) !== state.projectId) ||
        (row.repo?.name != null && String(row.repo.name).toLowerCase() !== repo.toLowerCase())) return null
    // Une ligne ancienne ou réduite reste visible comme activité générale.
    return generic
  }
  if (!gl && row.type === 'GollumEvent') {
    return { key: 'event', row: { id: row.id, actor: row.actor, created_at: row.created_at,
      type: 'GollumEvent', target_title: 'Page du wiki' } }
  }
  if (!gl && row.type === 'MemberEvent') {
    // Une ligne d’un autre dépôt ne doit pas influencer le suivi, même si
    // le nom du compte ou le nom du dépôt a depuis été réattribué.
    if (!numericId(row.id) || !numericId(row.repo?.id) || String(row.repo.id) !== state.projectId ||
        (row.repo.name != null && row.repo.name !== repo)) return null
    return { key: 'member', row: { actor: row.actor, created_at: row.created_at, action: row.payload?.action,
      member: row.payload?.member, permission: row.payload?.changes?.permission?.to } }
  }
  if (!gl) return githubCopies.has(row.type) ? null : generic
  if (row.push_data) return generic
  if (trackWiki && row.target_type === 'WikiPage' && numericId(row.target_id)) return null
  if (gitlabCopies.has(row.target_type)) return null
  if (!row.note && !/Note$/.test(row.target_type) && row.action_name !== 'commented on') return generic

  // Les notes de ticket et de MR ont leur propre liste. Une note de commit
  // n’est exploitable ici que si la forge en fournit le détail vérifiable.
  const note = row.note
  if (note?.noteable_type !== 'Commit' || restrictedGitlabNote(note) || restrictedGitlabNote(row) ||
      typeof note.body !== 'string' || !numericId(row.id) || !numericId(note.id) ||
      typeof note.commit_id !== 'string' || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(note.commit_id) ||
      (row.target_id != null && String(row.target_id) !== String(note.id)) ||
      String(row.project_id ?? note.project_id) !== state.projectId ||
      (note.project_id != null && String(note.project_id) !== state.projectId)) return null
  return { key: 'commitNote', row: { ...note, author: note.author || row.author,
    created_at: note.created_at || row.created_at,
    web_url: 'https://' + host + '/' + repo + '/-/commit/' + note.commit_id + '#note_' + note.id } }
}

function activity(row) {
  const push = row.push_data || row.payload || {}
  const ref = text(push.ref, 500)
  const tag = push.ref_type === 'tag' || ref.startsWith('refs/tags/')
  const git = Boolean(row.push_data) || ['PushEvent', 'CreateEvent', 'DeleteEvent'].includes(row.type)
  if (!git) return { family: 'activity', type: 'activity', action: text(row.type || row.action_name), title: text(row.target_title || row.type || row.action_name) }
  const zero = /^(?:0{40}|0{64})$/
  const action = row.type === 'DeleteEvent' || push.action === 'removed' || zero.test(push.head) ? 'deleted'
    : row.type === 'CreateEvent' || push.action === 'created' || zero.test(push.before) ? 'created' : 'pushed'
  const name = ref.replace(/^refs\/(heads|tags)\//, '')
  return { family: 'git', type: tag ? 'tag' : 'branch', action, title: name || 'Envoi groupé',
    branch: tag ? '' : name, tag: tag ? name : '', sha: text(push.head || push.commit_to) }
}

function filterMetadata(event, row, context) {
  // Après le calcul de la révision, pour ne pas rejouer les pipelines déjà
  // lus. Un nom GitLab peut être commun aux envois, enfants et planifications.
  if (context.gl && event.type === 'pipeline') {
    event.pipelineSource = text(row.source)
    if (typeof row.name === 'string' && row.name) event.pipelineNameKey = digest(row.name)
  }
  // Actions date une fin de tâche par completed_at. Appliquer la date après
  // le calcul de la révision pour ne pas rejouer le stock à la mise à niveau.
  if (event.type === 'job') {
    event.at = [event.at, timestamp(row.completed_at), timestamp(row.finished_at),
      timestamp(row.started_at)].sort().at(-1)
  }
  // Après le calcul de la révision historique, conserver uniquement les
  // empreintes de ce que la projection affichée ne permet pas de comparer.
  if (['issue', 'pr', 'mr'].includes(event.type)) {
    if (typeof row.title === 'string' && row.title.length >= 200) event.contributionTitleKey = digest(row.title)
    if (event.type !== 'issue') {
      const source = row.head?.ref || row.source_branch
      const target = row.base?.ref || row.target_branch
      if (typeof source === 'string' && source !== event.branch) event.branchKey = digest(source)
      if (typeof target === 'string' && target !== event.targetBranch) event.targetBranchKey = digest(target)
      const reviewers = context.gl ? reviewerKey(row.reviewer_ids ?? row.reviewers, 'username')
        : reviewerKey(row.requested_reviewers, 'login')
      const teams = !context.gl && reviewerKey(row.requested_teams, 'slug')
      if (reviewers) event.reviewersKey = reviewers
      if (teams) event.teamsKey = teams
    }
  }
  // Une adresse électronique ne désigne pas un compte. La ponctuation
  // finale ne fait pas partie du nom, les points internes sont conservés.
  const body = row.body || row.description
  if (body && event.mentions) {
    const names = new Set()
    for (const match of String(body).matchAll(/(?<![\p{L}\p{N}\p{M}_.%+@\/\\-])@([a-z0-9_][a-z0-9_.-]*)/giu)) {
      let end = match[1].length
      while (match[1][end - 1] === '.') end--
      if (end) names.add(text(match[1].slice(0, end), 80))
      if (names.size >= 100) break
    }
    event.mentions = [...names]
  }
  if (event.type === 'release') {
    // Une version peut être publiée longtemps après la création du brouillon.
    // Conserver l’empreinte historique de la ligne calculée avant cette étape.
    event.at = timestamp(context.gl ? row.released_at : row.published_at) || event.at
    // Le relais GitLab indique la date prévue sans nécessairement transmettre
    // le marqueur de la liste REST. Le changement d’état à échéance suffit.
    if (context.gl && (row.upcoming_release === true || timestamp(row.released_at) > context.now)) {
      event.status = 'upcoming'
    }
    if (row.draft === true) event.draft = true
    if (row.prerelease === true) event.prerelease = true
    // Le libellé affiché est tronqué. Conserver une empreinte de la version
    // intégrale au seuil aussi, pour détecter un retour à 200 caractères.
    const name = row.title || row.name
    if (typeof name === 'string' && name.length >= 200) event.releaseTitleKey = digest(name)
    if (context.gl) {
      const born = timestamp(row.created_at)
      if (born) event.releaseCreatedAt = born
      if (typeof row.tag_name === 'string' && row.tag_name !== event.tag) event.releaseTagKey = digest(row.tag_name)
    }
  }
  const account = event.type === 'pipeline' && row.triggering_actor?.login
    ? row.triggering_actor : !event.actor && row.author?.login ? row.author : null
  if (account) setActor(event, account)
  else if (row.user?.bot === true && event.actor === row.user.username) event.bot = true
}

function setActor(event, account) {
  event.actor = text(account?.login || account?.username)
  event.bot = account?.type === 'Bot' || account?.bot === true
}

// Le nom de la personne qui a créé le ticket, la contribution ou la note
// ne prouve pas qu’elle est à l’origine d’une modification ultérieure.
function changeActor(event, row) {
  if (event.action === 'created') return
  if (['issue', 'pr', 'mr'].includes(event.type)) {
    const actor = event.action === 'closed' ? row.closed_by
      : event.action === 'merged' ? row.merge_user || row.merged_by : null
    setActor(event, actor)
  } else if (event.type === 'comment' && ['edited', 'deleted'].includes(event.action) ||
      event.type === 'review' && ['edited', 'dismissed'].includes(event.action)) {
    setActor(event, null)
  }
}

function describe(key, row, parent, context) {
  const { gl, host, repo } = context
  if (gl && key.endsWith('Note') && restrictedGitlabNote(row)) return null
  const base = {
    resourceId: text(row.id ?? row.tag_name, 500),
    title: text(row.title || row.name), url: safeUrl(row.html_url || row.web_url || row._links?.self, host),
    at: timestamp(row.updated_at || row.finished_at || row.submitted_at || row.released_at || row.created_at),
    actor: text(row.user?.login || row.user?.username || row.author?.username || row.actor?.login || row.author_username),
    branch: '', sha: '', status: '', labels: [], mentions: legacyMentions(row),
    bot: row.user?.type === 'Bot' || row.author?.bot === true || row.actor?.type === 'Bot',
  }
  if (key === 'member') return memberEvent(row, base)
  if (key === 'package') {
    if (!numericId(row.id) || typeof row.id === 'number' && !Number.isSafeInteger(row.id) ||
        (gl && row.project_id != null && String(row.project_id) !== context.state.projectId)) {
      throw new Error('Identifiant de paquet ou projet incorrect.')
    }
    if (!gl) {
      // Ne pas enregistrer le corps, les commandes d’installation ou les
      // métadonnées du registre. Seule la version de ce paquet nous concerne.
      const detail = row.package_version
      const versionId = detail?.id
      if (versionId != null && (!numericId(versionId) || typeof versionId === 'number' && !Number.isSafeInteger(versionId))) {
        throw new Error('Identifiant de version incorrect.')
      }
      const version = detail?.version || row.version
      return { ...base, family: 'releases', type: key, versionId: String(versionId ?? ''),
        version: typeof version === 'string' ? text(version) : '',
        at: timestamp(detail?.updated_at) || timestamp(detail?.created_at) || base.at,
        url: safeUrl(detail?.html_url, host) || base.url }
    }
    // GitLab fournit la version au premier niveau. Garder la forme de
    // l’événement REST pour préserver les empreintes des relevés antérieurs.
  }
  if (key === 'event') return { ...base, ...activity(row) }
  if (key === 'discussion') return { ...base, family: 'comments', type: 'discussion',
    title: base.title || 'Discussion nº ' + parent.id, number: Number(parent.id), status: text(row.state) }
  if (key === 'reviewThread') return { ...base, family: 'comments', type: 'reviewThread',
    title: 'Fil de revue de la demande nº ' + parent.id, number: Number(parent.id), resolved: row.is_resolved === true }
  if (key === 'milestone' || key === 'label') return { ...base, family: 'issues', type: key }
  if (key === 'check' || commitDetail(key)) {
    const channel = key === 'checkRun' ? 'check_run' : key === 'commitStatus' ? 'status' : parent?.channel
    const status = channel === 'status'
    const sha = status ? row.sha ?? parent?.id : row.head_sha || row.sha
    const rawStatus = text(row.conclusion || row.state || row.status)
    if (!numericId(row.id) || !rawStatus || !fullSha(sha) || (commitDetail(key) && sha.toLowerCase() !== parent.id)) {
      throw new Error('Contrôle sans révision vérifiée.')
    }
    // Une tâche Actions possède déjà son propre flux, y compris les relances.
    if (!status && row.app?.slug === 'github-actions') return null
    const at = timestamp(row.completed_at) || base.at || timestamp(row.started_at)
    const title = status ? text(row.context) : base.title
    const label = title || (channel === 'check_suite' ? 'Suite de vérifications' : 'Contrôle du commit')
    return { ...base, family: 'ci', type: 'check', channel, rawStatus, at,
      status: rawStatus.toLowerCase() === 'error' ? 'failed' : ciStatus(rawStatus),
      title: parent?.formerHead ? 'Ancienne révision ' + sha.slice(0, 8) + ' · ' + label : label,
      actor: base.actor || text(row.creator?.login), bot: base.bot || row.creator?.type === 'Bot',
      sha: sha.toLowerCase(), branch: text(commitDetail(key) ? parent.branch : row.head_branch, 500),
      ...(commitDetail(key) && parent.names?.length === 2 ? { branchCandidates: parent.names } : {}),
      url: base.url || safeUrl('https://' + host + '/' + repo + '/commit/' + sha, host) }
  }
  if (key === 'child' && row.source !== 'parent_pipeline') return null
  if (key === 'pipeline' || key === 'child' || key === 'job') {
    const job = key === 'job'
    if (job && !gl && ((row.run_id != null && String(row.run_id) !== String(parent.id)) ||
        (parent.attempt && row.run_attempt != null && Number(row.run_attempt) !== parent.attempt))) {
      throw new Error('Tâche sans tentative vérifiée.')
    }
    if (job && gl) {
      if (!numericId(row.id) || !numericId(parent?.id) || (row.pipeline?.id != null && String(row.pipeline.id) !== String(parent.id))) {
        throw new Error('Tâche sans pipeline vérifié.')
      }
      if (!base.url) base.url = safeUrl('https://' + host + '/' + repo + '/-/jobs/' + row.id, host)
      base.stage = text(row.stage)
      base.allowFailure = row.allow_failure === true
    }
    const workflow = text(gl ? row.name || row.source || 'pipeline' : row.workflow_id || row.path || row.name || 'workflow')
    const branch = text(row.head_branch || row.ref || parent?.branch, 500)
    const rawStatus = text(row.conclusion || row.status)
    return { ...base, family: 'ci', type: job ? 'job' : 'pipeline',
      title: base.title || (job ? 'Tâche ' : 'Pipeline ') + base.resourceId, branch, sha: text(row.head_sha || row.sha || row.commit?.id || parent?.sha),
      status: ciStatus(rawStatus), rawStatus, workflow: job ? parent.workflow : workflow,
      pipelineId: job ? parent.id : base.resourceId, attempt: Number(row.run_attempt || parent?.attempt || 1) }
  }
  if (key === 'issue' || key === 'pull') {
    if (key === 'issue' && row.pull_request) return null
    const number = Number(gl ? row.iid : row.number)
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('Numéro de ticket invalide')
    const status = row.merged_at || row.state === 'merged' ? 'merged' : row.state === 'closed' ? 'closed' : 'open'
    return { ...base, family: key === 'issue' ? 'issues' : 'reviews', type: key === 'issue' ? 'issue' : gl ? 'mr' : 'pr',
      number, status, draft: Boolean(row.draft || row.work_in_progress),
      branch: text(row.head?.ref || row.source_branch, 500), targetBranch: text(row.base?.ref || row.target_branch, 500),
      sha: text(row.head?.sha || row.sha), mergeStatus: text(row.detailed_merge_status || row.merge_status),
      labels: readableList(row.labels, labelName) ? row.labels.map(label => text(labelName(label))).sort() : [],
      assignees: readableList(row.assignees, assigneeName) ? row.assignees.map(user => text(assigneeName(user))).sort() : [],
      milestone: text(row.milestone?.title) }
  }
  if (key.endsWith('Note')) {
    if (row.system === true) return null
    const number = Number(parent?.id || String(row.issue_url || row.pull_request_url || '').split('/').pop()) || null
    return { ...base, family: 'comments', type: 'comment', number, sha: text(row.commit_id),
      title: 'Commentaire ' + base.resourceId + (number
        ? (key === 'discussionNote' ? ' sur la discussion nº ' : ' sur la demande nº ') + number : ''),
      url: base.url || (parent?.url ? parent.url + '#note_' + base.resourceId : ''),
      channel: key, resolved: row.resolved === true }
  }
  if (key === 'review') return { ...base, family: 'reviews', type: 'review', number: Number(parent.id),
    title: 'Revue nº ' + parent.id, status: text(row.state).toLowerCase() }
  if (key === 'approvals') {
    // Une réponse incomplète ne prouve aucun retrait. Conserver la liste précédente.
    if ((row.iid != null && String(row.iid) !== parent.id) ||
      (row.project_id != null && String(row.project_id) !== context.state.projectId) ||
      !Array.isArray(row.approved_by) || row.approved_by.some(item => {
        const name = item?.user?.username
        return typeof name !== 'string' || !name || text(name) !== name
      })) throw new Error('Liste des approbations invalide.')
    return { ...base, family: 'reviews', type: 'approvals',
      resourceId: parent.id, number: Number(parent.id), title: 'Approbations de la demande nº ' + parent.id,
      url: parent.url, approvers: row.approved_by.map(item => item.user.username).sort() }
  }
  return { ...base, family: 'releases', type: key, title: base.title || text(row.tag_name || row.environment?.name || row.environment),
    tag: text(row.tag_name), status: text(row.state || row.status || (row.draft ? 'draft' : '')),
    branch: text(row.ref, 500), sha: text(row.sha || row.commit?.id), version: text(row.version) }
}

function mergeConflict(event, row) {
  if (event.type !== 'mr') return
  if (typeof row.has_conflicts === 'boolean') return row.has_conflicts
  if (event.mergeStatus === 'conflict') return true
  if (['mergeable', 'can_be_merged'].includes(event.mergeStatus)) return false
}

// GitHub crée une ligne par statut de déploiement. Même au premier
// relevé, ce statut décrit un résultat. Conserver sa valeur native.
export function deploymentAction(event) {
  if (event.type !== 'deployment' && event.type !== 'deploymentStatus') return ''
  if (event.status === 'error') return 'failed'
  if (event.status === 'inactive') return 'inactive'
  const action = ciStatus(event.status)
  return action === 'unknown' ? '' : action
}

// Une source peut omettre le conflit. Seuls deux états explicites opposés
// prouvent un changement sans autre modification de la contribution.
export function conflictChanged(before, after) {
  return typeof before?.hasConflicts === 'boolean' && typeof after?.hasConflicts === 'boolean' &&
    before.hasConflicts !== after.hasConflicts
}

function actionOf(event, previous) {
  if (event.action) return event.action
  if (event.family === 'ci') return event.status
  const outcome = deploymentAction(event)
  if (outcome && previous?.status !== event.status) return outcome
  if (event.type === 'comment') return !previous ? 'created' : event.resolved !== previous.resolved
    ? event.resolved ? 'resolved' : 'reopened' : 'edited'
  if (event.type === 'review') {
    if (previous && previous.status === event.status) return 'edited'
    return event.status || 'submitted'
  }
  if (event.type === 'release') {
    if (event.status === 'upcoming') return previous ? 'updated' : 'created'
    if (!event.status && (!previous || ['draft', 'upcoming'].includes(previous.status))) return 'published'
    if (event.draft && previous && previous.status !== 'draft') return 'unpublished'
  }
  if (!previous) return 'created'
  if (event.status === 'open' && previous.status === 'closed') return 'reopened'
  if (event.status && previous.status !== event.status) return event.status
  if (event.type === 'mr' && event.status === 'open' && conflictChanged(previous, event)) {
    return event.hasConflicts ? 'conflict' : 'resolved'
  }
  return 'updated'
}

const pipelineOrder = event => [Date.parse(event.at) || 0, Number(event.resourceId) || 0, event.attempt || 1]
const compareOrder = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
export const comparePipelines = (a, b) => compareOrder(pipelineOrder(a), pipelineOrder(b))

function pipelineKey(event, state) {
  // Sans nom GitLab, conserver la clé des anciens incidents fondés sur la
  // source. Un nom complet reste distinct même si son affichage est tronqué.
  const processKey = state.provider === 'gitlab' && event.pipelineNameKey
    ? [event.pipelineSource, event.pipelineNameKey] : event.workflow
  return digest([state.provider, state.host, state.projectId, event.nativeBranch || event.branch, processKey])
}

// Avant la 1.0.84, un nom pouvait regrouper plusieurs sources. Le numéro
// natif conservé dans l’ordre identifie le seul pipeline qui fait foi.
// Ne jamais déplacer un autre échec sur la seule ressemblance du nom.
export function restorePipelineKey(incidents, { legacy, current, id }) {
  const prior = incidents[legacy]
  if (prior?.status !== 'failed' || prior.order?.[1] !== id) return
  if (!incidents[current] || compareOrder(incidents[current].order, prior.order) < 0) incidents[current] = prior
  delete incidents[legacy]
}

export function pipelineTransition(event, state, emit, observe = false) {
  const key = pipelineKey(event, state)
  event.incidentKey = key
  const prior = state.incidents[key]
  const order = pipelineOrder(event)
  if (prior && compareOrder(prior.order, order) > 0) return
  if (prior) event.previousStatus = prior.status
  if (event.status !== 'failed' && event.status !== 'success') return
  const open = prior?.status === 'failed' && prior.alerted
  const observed = prior?.status === 'failed' && prior.observed
  if (event.status === 'success' && (open || (observe && observed))) event.action = 'recovered'
  let lost = false
  if (!prior) {
    const keys = Object.keys(state.incidents)
    if (keys.length >= MAX_HISTORY) {
      // Un incident en attente de son retour au vert est prioritaire sur
      // une réussite ancienne ou un échec écarté par la règle.
      const expendable = keys.find(k => {
        const item = state.incidents[k]
        return item.status !== 'failed' || !(item.alerted || item.observed)
      })
      if (!expendable && (event.status === 'success' || !(emit || observe))) return
      lost = !expendable
      delete state.incidents[expendable || keys[0]]
    }
  }
  // Un échec écarté ne doit ni ouvrir un incident ni effacer une alerte antérieure.
  const failed = event.status === 'failed'
  state.incidents[key] = { order, status: event.status, alerted: failed && Boolean(emit || open),
    ...(failed && (observe || observed) ? { observed: true } : {}) }
  return lost
}

function mergeRequestNumber(event) {
  if (event.provider !== 'gitlab' || !['job', 'pipeline'].includes(event.type) ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(event.sha)) return ''
  return /^refs\/merge-requests\/([1-9]\d{0,19})\/head$/.exec(event.branch)?.[1] || ''
}

// Ne pas attribuer à main le pipeline d'un fork dont la branche porte le
// même nom. L'incident et les empreintes restent liés à la référence native.
function matchMergeRequest(event, row) {
  const iid = mergeRequestNumber(event)
  if (!iid || String(row?.iid) !== iid || String(row.target_project_id ?? row.project_id) !== event.projectId ||
      [row.project_id, row.source_project_id].some(value => value != null && String(value) !== event.projectId) ||
      (row.sha || row.last_commit?.id) !== event.sha || typeof row.source_branch !== 'string' ||
      !row.source_branch || row.source_branch !== text(row.source_branch, 500)) return
  event.nativeBranch = event.branch
  event.branch = row.source_branch
}

// Le tri ignore l’ordre de présentation. Ne jamais conserver les profils
// des relecteurs, leurs noms, ni leurs identifiants dans le journal.
function reviewerKey(list, name) {
  if (!Array.isArray(list)) return
  const keys = new Set()
  for (const item of list) {
    const id = item?.id ?? item
    if (numericId(id) && (typeof id !== 'number' || Number.isSafeInteger(id))) keys.add('id:' + id)
    else if (typeof item?.[name] === 'string' && item[name]) keys.add('nom:' + item[name])
    else return
  }
  return digest([...keys].sort())
}

const labelName = label => typeof label === 'string' ? label : label?.name || label?.title
const assigneeName = user => user?.login || user?.username
const readableList = (list, name) => Array.isArray(list) && list.every(item => {
  const value = name(item)
  return typeof value === 'string' && value.trim()
})
const knownDraft = row => typeof row.draft === 'boolean' || typeof row.work_in_progress === 'boolean'

// Les listes REST peuvent temporairement omettre une partie de la fiche.
// Conserver des empreintes de taille fixe, jamais le corps, les étiquettes
// ou les identités. Seuls [] et les retraits explicites effacent un repère.
function contributionFields(event, row) {
  const fields = {}
  const assign = (key, value) => { fields[key] = value ? digest(value) : null }
  if (typeof row.title === 'string') assign('title', row.title)
  const body = row.body !== undefined ? row.body : row.description
  if (typeof body === 'string' || body === null) assign('body', body)
  if (row.milestone === null || typeof row.milestone?.title === 'string') assign('milestone', event.milestone)
  for (const [key, name] of [['labels', labelName], ['assignees', assigneeName]]) {
    if (readableList(row[key], name)) assign(key, event[key].length && [...new Set(event[key])])
  }
  if (event.sha) assign('sha', event.sha.toLowerCase())
  if (knownDraft(row)) fields.draft = event.draft || null
  return fields
}

const commonFields = ['title', 'body', 'labels', 'assignees', 'milestone']

function mergeFields(previous, observed, event, revision) {
  const fields = { ...previous?.fields }
  if (previous && !previous.fields && previous.revision !== revision) {
    // Une évolution indépendante peut être certaine dès la migration.
    // Les champs encore inconnus seront appris sans la signaler deux fois.
    const expected = event.type === 'issue' ? commonFields : [...commonFields, 'draft', 'sha']
    for (const name of expected) if (!Object.hasOwn(previous.partial || {}, name)) fields[name] = null
  }
  for (const [name, value] of Object.entries({ ...previous?.partial, ...observed })) {
    if (value === null) delete fields[name]
    else fields[name] = value
  }
  return fields
}

// Avant la migration, seule la révision globale distingue les valeurs.
// La préserver tant que l’écart peut venir de la seule omission de champs.
// Une valeur vide explicite est lisible, une clé absente ne l’est pas.
function waitForLegacy(previous, observed, event, row) {
  const partial = previous.partial || {}
  if (Object.keys(observed).some(name => Object.hasOwn(partial, name) && partial[name] !== observed[name])) return false
  const incomplete = commonFields.some(name => !Object.hasOwn(observed, name))
  const pull = event.type !== 'issue' && (!knownDraft(row) ||
    !event.sha && row.head !== null && row.head?.sha !== null && row.sha !== null ||
    previous.contribution?.branch && !event.branch && row.head !== null ||
    previous.contribution?.targetBranch && !event.targetBranch && row.base !== null)
  if (!incomplete && !pull) return false
  previous.partial = { ...partial, ...observed }
  return true
}

// Les valeurs par défaut de la projection historique ne prouvent pas
// qu’une étiquette a été retirée ou qu’un brouillon a été publié.
// Les décisions sur une revue portent sur son auteur et sur la PR ou MR
// parente. Ne pas copier le titre, le corps ou les comptes de la discussion
// dans la file et ne pas inclure les critères du parent dans la révision.
function reviewFilters(row) {
  const criteria = { branch: text(row.head?.ref || row.source_branch, 500) }
  if (knownDraft(row)) criteria.draft = Boolean(row.draft || row.work_in_progress)
  if (readableList(row.labels, labelName)) criteria.labels = row.labels.map(label => text(labelName(label))).sort()
  if (readableList(row.assignees, assigneeName)) criteria.assignees = row.assignees.map(user => text(assigneeName(user))).sort()
  return criteria
}

function applyReviewFilters(event, criteria) {
  // Un ancien curseur peut ne contenir aucun renseignement sur la PR.
  delete event.labels
  Object.assign(event, criteria)
}

function contributionEvidence(output, row) {
  if (!readableList(row.labels, labelName)) delete output.labels
  if (output.type !== 'issue' && !knownDraft(row)) delete output.draft
}

function needsConfirmation(rule, row, type) {
  return rule?.excludeLabels?.length && !readableList(row.labels, labelName) ||
    rule?.drafts === false && type !== 'issue' && !knownDraft(row)
}

// Garder la clé historique du relais. Une seconde empreinte interne permet
// de rapprocher une lecture partielle du même état complet sur l’autre canal.
function contributionKey(event, fields, at) {
  if (event.action === 'deleted' || individualApproval(event) ||
      event.type === 'mr' && ['approved', 'unapproved'].includes(event.action)) return
  return digest([event.provider, event.host, String(event.projectId), repositorySeries(event), at, event.status, fields.title, fields.body,
    fields.labels, fields.assignees, fields.milestone, fields.sha, fields.draft])
}

// Une réponse réduite ou un ancien relais peut omettre des champs. Une
// liste vide, en revanche, permet de confirmer un retrait de relecteur.
export function contributionDetails(event) {
  if (!['issue', 'pr', 'mr'].includes(event?.type)) return
  const details = {}
  const add = (field, key) => {
    if (typeof key === 'string' && /^[a-f0-9]{32}$/.test(key)) details[field] = key
  }
  add('title', event.contributionTitleKey)
  if (event.type !== 'issue') {
    if (event.branch) add('branch', event.branchKey || digest(event.branch))
    if (event.targetBranch) add('targetBranch', event.targetBranchKey || digest(event.targetBranch))
    // GitLab peut omettre son état détaillé pendant le recalcul. Le
    // statut historique de fusion possible est synonyme de « mergeable ».
    if (event.mergeStatus && !['unchecked', 'checking', 'cannot_be_merged_recheck'].includes(event.mergeStatus)) {
      add('mergeStatus', digest(event.mergeStatus === 'can_be_merged' ? 'mergeable' : event.mergeStatus))
    }
    add('reviewers', event.reviewersKey)
    add('teams', event.teamsKey)
  }
  if (Object.keys(details).length) return details
}

export function contributionDetailsChanged(before, after) {
  return Boolean(before && after && Object.keys(before).some(key => after[key] && before[key] !== after[key]))
}

// Les livraisons signées passent par la même normalisation que les lectures
// REST. La signature et l'identité du projet sont vérifiées par le récepteur.
export function normalizeRepositoryHook({ target, key, row, parent, delivery, action, actor, paths, incidents, receivedAt, mergeRequest, social }) {
  const context = { gl: target.provider === 'gitlab', host: target.host, repo: target.repo, state: target, now: timestamp(receivedAt) }
  const sharedTicket = context.gl && key === 'issue'
  if (sharedTicket && (row?.confidential !== false || restrictedActivity(row))) return null
  const raw = describe(key, row, parent, context)
  if (!raw?.resourceId) return null
  filterMetadata(raw, row, context)
  if (key === 'member' && actor) memberLogin(actor)
  const event = deployment(key) ? deploymentDetails(raw, row, parent, context, safeUrl) : raw
  const conflict = mergeConflict(event, row)
  if (conflict !== undefined) event.hasConflicts = conflict
  const output = {
    ...event, ...target, id: digest([target, delivery]), at: event.at || receivedAt,
    ...(sharedTicket ? { projectVisible: true } : {}),
    action: text(deploymentAction(event) || action || actionOf(event)),
    actor: text(deployment(key) ? event.actor || actor : actor || event.actor), source: 'webhook', receivedAt,
    paths: (paths || []).slice(0, 1000).map(path => text(path, 500)),
    ...social,
  }
  // L’identité et le statut de robot doivent désigner le même compte.
  // Le relais ajoute ensuite le type fourni pour l’auteur de la livraison.
  if (!actor) changeActor(output, row)
  else if (output.actor !== event.actor) output.bot = false
  // L’auteur de la MR ou d’un envoi qui réinitialise les approbations
  // n’est pas nécessairement la personne dont l’approbation a été retirée.
  if (individualApproval(output) && (row.system || row.system_action || !actor || actor !== text(actor))) output.actor = ''
  if (output.type === 'pipeline') pipelineTransition(output, { ...target, incidents }, true)
  if (key === 'release' && output.status === 'upcoming' && output.action === 'created') {
    output.at = timestamp(row.created_at) || receivedAt
  }
  if (key === 'release' && ['edited', 'updated', 'deleted', 'unpublished'].includes(output.action)) {
    output.at = timestamp(row.updated_at) || receivedAt
  }
  if (key === 'package' && !context.gl && action === 'updated') {
    // La date de création de la version peut précéder la modification de
    // plusieurs mois. À défaut d’une date de modification, dater la réception.
    output.at = timestamp(row.package_version?.updated_at) || timestamp(row.updated_at) || receivedAt
  }
  if (event.type === 'comment') {
    output.commentAt = timestamp(row.updated_at)
    if (output.action === 'deleted') {
      // La dernière édition du texte peut précéder sa suppression.
      const deletedAt = timestamp(row.deleted_at)
      if (deletedAt) output.deletedAt = deletedAt
      output.at = deletedAt || receivedAt
    }
    if (context.gl && output.action === 'edited' && (key === 'issueNote' || key === 'pullNote') &&
        typeof row.resolved !== 'boolean') {
      output.resolutionUnknown = true
    }
  }
  output.correlationKey = repositoryCorrelationKey(output, row.body ?? row.description, key === 'package' ? output.at : event.at)
  if (['issue', 'mr', 'pr'].includes(event.type)) {
    const key = contributionKey(output, contributionFields(event, row), event.at)
    if (key) output.contributionKey = key
    contributionEvidence(output, row)
  }
  if (key === 'review') {
    applyReviewFilters(output, parent?.pull && reviewFilters(parent.pull))
    if (['edited', 'dismissed'].includes(output.action)) {
      const updated = timestamp(row.updated_at)
      output.at = updated || receivedAt
      if (updated) output.reviewUpdatedAt = updated
    }
  }
  if (mergeRequest) matchMergeRequest(output, mergeRequest)
  return output
}

const detailKey = (id, attempt) => id + ':' + (attempt || '')
const unfinished = status => ['running', 'pending', 'manual'].includes(status)

// Les repères de la 1.0.8 ne contiennent que l’identifiant et le numéro
// dans leur clé. Une relance garde la même exécution et la même révision.
function recoverDeferredAttempts(deferred, entries) {
  if (!deferred) return
  const runs = new Map()
  for (const { event } of entries) if (event.attempt > 1) runs.set(event.resourceId, event)
  if (!runs.size) return
  for (const key of Object.keys(deferred)) {
    if (deferred[key].job) continue
    const [id, number] = key.split(':')
    const run = runs.get(id)
    const attempt = Number(number)
    if (!run || !Number.isSafeInteger(attempt) || attempt < 1 || attempt >= run.attempt) continue
    deferred[key].job = { id, attempt, branch: run.branch, sha: run.sha, workflow: run.workflow }
  }
}

// La file de détails identifie la demande par son numéro local, sous
// forme de chaîne. Une autre demande ne peut pas dater cette revue.
export function lastReviewObservation(state, event) {
  if (!state || state.provider !== event.provider || state.host !== event.host ||
      String(state.projectId) !== String(event.projectId)) return
  const key = digest(['review', String(event.number), event.resourceId])
  return state.streams?.review?.seen?.[key]?.observedAt
}

function enqueueDetails(source, row, event, initial, state, changed) {
  const item = { id: String(event.number ?? event.resourceId), initial, page: 1 }
  if (source === 'branch' ? !fullSha(item.id) : !numericId(item.id)) return
  const queue = (type, extra = {}) => {
    const list = state.queues[type]
    if (!list) return
    const stream = state.streams[type]
    const key = detailKey(item.id, extra.attempt)
    if (state.provider === 'gitlab' && type.endsWith('Note') && restrictedGitlabNote(row)) {
      resetAbsences(stream, item)
      // Une ressource devenue confidentielle peut déjà attendre sa page suivante.
      state.queues[type] = list.filter(entry => entry.id !== item.id)
      delete stream.deferred?.[key]
      delete stream.checked?.[key]
      return
    }
    const deferred = stream.deferred?.[key]
    const urgent = (changed && !initial) || deferred?.urgent
    const checked = stream.checked?.[key]
    // Une nouvelle tête peut désigner une ancienne révision. À la première
    // lecture du SHA, comparer ses contrôles à la date de début de la veille.
    // Une réponse peut faire remonter un ancien ticket non encore lu.
    // Ses autres notes ne viennent pas toutes d’être créées.
    const oldConversation = commentList(type) && !checked && !state.streams[source]?.ready && stream.initialAt &&
      timestamp(row.created_at) && timestamp(row.created_at) < stream.initialAt
    const baseline = initial || (source === 'branch' && !checked) || !!oldConversation
    const active = type === 'job' && (unfinished(event.status) || checked?.unfinished)
    const priority = event.status === 'open' || event.status === 'failed'
    const existing = list.find(value => value.id === item.id && value.attempt === extra.attempt)
    if (existing) {
      if (source === 'branch' || source === 'deployment' || source === 'pull' || commentList(type)) Object.assign(existing, extra)
      // Une modification du parent justifie de relire ses détails en priorité,
      // sans transformer les éléments anciens de la première page en nouveautés.
      if (urgent) {
        existing.urgent = true
        if (existing.page > 1) existing.reload = true
      }
      if (active) existing.active = true
      else delete existing.active
      return
    }
    // Un détail stable déjà lu attend la prochaine passe. Les tâches en
    // cours restent prioritaires, même si seul leur propre statut évolue.
    // Les anciennes veilles ont un repère commun. Une fois la première
    // liste terminée, conserver le repère précédent pour l’autre liste.
    const round = stream.rounds?.[source] ?? stream.round ?? 0
    const read = checked && checked.turn > round && stream.turn - checked.turn < MAX_HISTORY
    if (!urgent && !deferred && read && (!active || checked.turn === stream.turn ||
        (stream.deferred && list.some(entry => entry.active)))) return
    // Réserver une place aux changements sans jamais évincer une page en
    // cours. Conserver le repère du premier relevé pour la prochaine visite
    // du parent, y compris si sa liste de détails n'a pas encore été ouverte.
    if (list.length >= MAX_PENDING - (urgent ? 0 : 1)) {
      if (!deferred && read && !urgent) return
      stream.deferred ||= {}
      stream.deferred[key] = { initial: deferred?.initial ?? baseline, ...(urgent ? { urgent: true } : {}),
        // GitHub ne renverra plus ce numéro de tentative après une relance.
        ...(extra.attempt ? { job: { id: item.id, ...extra } } : { parent: source }) }
      return
    }
    if (deferred) delete stream.deferred[key]
    list.push({ ...item, ...extra, initial: deferred?.initial ?? baseline,
      ...(checked?.noteStart ? { noteStart: checked.noteStart } : {}),
      ...(urgent ? { urgent: true } : {}), ...(active ? { active: true } : {}),
      ...(priority ? { priority: true } : {}) })
  }
  if (source === 'pipeline' || source === 'child') {
    queue('job', { branch: event.branch, sha: event.sha, workflow: event.workflow,
      attempt: numericId(row.run_attempt) ? Number(row.run_attempt) : undefined })
  } else if (source === 'branch') {
    queue('checkRun', { branch: event.branch, names: event.names })
    queue('commitStatus', { branch: event.branch, names: event.names })
  } else if (source === 'pull') {
    queue('pullNote', { url: event.url, globalId: event.resourceId })
    if (state.queues.review) queue('review', { criteria: reviewFilters(row) })
    if (state.queues.approvals) queue('approvals', { url: event.url, criteria: reviewFilters(row) })
  } else if (source === 'issue') queue('issueNote', { url: event.url, globalId: event.resourceId })
  else if (source === 'deployment') {
    queue('deploymentStatus', { branch: event.branch, sha: event.sha, environment: event.title })
  }
}

// Un seul chargement par SHA, même si plusieurs branches le désignent.
// Ne pas deviner de branche quand la sélection en contient plusieurs.
function enqueueCommitChecks(stream, state, rule, before) {
  const selected = new Map()
  const absent = new Set(stream.absent)
  for (const [name, sha] of stream.heads) {
    if (absent.has(name) || !accepts(rule?.branches, name)) continue
    const names = selected.get(sha) || []
    // Deux témoins suffisent à établir l’ambiguïté. Ne pas recopier une liste
    // de milliers de branches par contrôle ni choisir une branche arbitraire.
    if (names.length < 2) names.push(name)
    selected.set(sha, names)
  }
  // Une liste retardée reste liée au commit observé, même si sa branche
  // a depuis avancé. Ne pas présenter son résultat comme celui de la tête.
  for (const list of [state.queues.checkRun, state.queues.commitStatus]) {
    for (const entry of list) {
      if (selected.has(entry.id)) delete entry.formerHead
      else entry.formerHead = true
    }
  }
  const first = !state.streams.checkRun.headsReady
  for (const [sha, names] of selected) {
    const branch = names.length === 1 ? names[0] : ''
    enqueueDetails('branch', null, { resourceId: sha, branch, names }, first, state, !before.has(sha))
  }
  state.streams.checkRun.headsReady = true
}

function nextDetail(stream, list) {
  // Après une promotion, rendre la priorité au plus ancien élément en
  // attente. Une suite de changements ne doit pas bloquer l'initialisation.
  let index = stream.promoted ? 0 : list.findIndex(item => item.urgent)
  if (index < 0) index = list.findIndex(item => item.active && !item.retry)
  if (index < 0) index = list.findIndex(item => item.priority && !item.retry)
  stream.promoted = index > 0
  if (stream.promoted) list.unshift(...list.splice(index, 1))
  delete list[0].urgent
  return list[0]
}

const detailParents = {
  attempt: ['pipeline'], checkRun: ['branch'], commitStatus: ['branch'],
  job: ['pipeline', 'child'], issueNote: ['issue'], pullNote: ['pull'],
  approvals: ['pull'], review: ['pull'], deploymentStatus: ['deployment'],
}

function finishDetails(stream, list, completedParents, parentCount, failedParents) {
  // Ne pas attendre que la forge remontre une tentative devenue historique.
  // Reprendre dès qu'une place se libère, en gardant la priorité aux nouveautés.
  if (stream.deferred) {
    for (const [key, item] of Object.entries(stream.deferred)) {
      if (!item.job) {
        // Chaque visite du parent remplace ou retire le repère. S'il survit
        // à une passe complète supplémentaire, conserver sa position sans
        // lui faire bloquer les autres. Une panne ne confirme pas l'absence.
        // Sans indication du parent (ancienne file), attendre tous les
        // flux possibles, même si leurs dernières pages arrivent séparément.
        if (!item.parent && parentCount > 1) {
          item.completed = [...new Set([...(item.completed || []), ...completedParents])]
          if (item.completed.length < parentCount) continue
          delete item.completed
        }
        if (item.parent ? completedParents.includes(item.parent) : completedParents.length) {
          if (item.awaitingParent) item.missingParent = true
          else item.awaitingParent = true
        }
        continue
      }
      if (list.length >= MAX_PENDING - (item.urgent ? 0 : 1)) continue
      list.push({ ...item.job, page: 1, initial: item.initial, ...(item.urgent ? { urgent: true } : {}) })
      delete stream.deferred[key]
    }
  }
  // Ne recommencer une passe qu'après avoir donné leur tour aux autres
  // parents. Un refus persistant ou une tâche active ne doit pas la retenir.
  for (const table of [stream.checked, stream.deferred]) {
    if (!table) continue
    const keys = Object.keys(table)
    if (keys.length > MAX_HISTORY) {
      stream.overflow = true
      for (const key of keys.slice(0, keys.length - MAX_HISTORY)) delete table[key]
    }
  }
  const deferred = Object.values(stream.deferred || {})
  if (!deferred.length) delete stream.deferred
  if (deferred.some(item => !item.missingParent) ||
      list.some(item => !item.retry && (item.initial || !item.active))) {
    delete stream.drainedParents
    return
  }
  if (parentCount <= 1) {
    if (completedParents.length) stream.round = stream.turn
    return
  }
  // GitLab peut terminer les pipelines principaux et enfants à des tours
  // différents. Attendre les deux résultats avant de relire les listes
  // stables. Un échec ne valide pas ses tâches et ne bloque pas l’autre flux.
  const drained = stream.drainedParents ||= {}
  for (const key of failedParents) drained[key] = false
  for (const key of completedParents) drained[key] = true
  if (Object.keys(drained).length < parentCount) return
  stream.rounds ||= {}
  for (const [key, valid] of Object.entries(drained)) {
    if (valid) stream.rounds[key] = stream.turn
  }
  delete stream.drainedParents
}

// Les pages sont des vues mobiles. Le haut de la liste reste prioritaire à
// chaque reprise, indépendamment de la page plus ancienne encore à acquérir.
function updatedWindow(source, rows, { gl, selected }) {
  if (source.detail || !UPDATED_LISTS.has(source.key)) return null
  const times = rows.map(row => timestamp(row?.updated_at))
  if (!times.length || times.some((at, i) => !at || i && at > times[i - 1])) return null
  // Les notes GitLab et les revues sont relues à partir de leur parent.
  // Une modification du détail ne fait pas toujours remonter celui-ci.
  const incremental = !commentList(source.key) && source.key !== 'pull' && !(gl && selected.includes('comments'))
  return { first: times[0], last: times.at(-1), incremental }
}

// Une tâche peut commencer ou finir pendant que sa première lecture attend
// dans la file. Le pipeline peut alors rester en cours et ne pas changer.
function initialDetailChange(row, event, stream, now) {
  if (stream.initialAt === now) return ''
  if (event.type !== 'job') {
    if (stream.initialAt && event.at) return event.at > stream.initialAt ? event.at : ''
    if (event.type !== 'approvals' || event.approvers.length) stream.undatedInitial = true
    return ''
  }
  const transition = timestamp(row.finished_at) || timestamp(row.completed_at) ||
    timestamp(row.updated_at) || (event.status === 'running' ? timestamp(row.started_at) : '')
  const latest = [transition, timestamp(row.started_at), timestamp(row.created_at)].sort().at(-1)
  if (stream.initialAt && latest > stream.initialAt) return latest
  // Les anciennes files n'ont pas d'heure de début. Une date de création
  // antérieure au suivi ne suffit pas non plus à dater une fin de tâche.
  if (!stream.initialAt || !transition) stream.undatedInitial = true
  return ''
}

// Une lecture de la liste peut contenir plusieurs ajouts et retraits.
// La révision du relevé fait partie de l’id pour conserver une réapprobation.
// Un retrait ne contient plus le compte qui a approuvé. Conserver cette
// information avec la sélection connue, même après un redémarrage.
function accountTypes(row, previous) {
  const bots = new Set(previous?.approvalBots || [])
  const people = new Set(previous?.approvalPeople || [])
  const result = { approvalBots: [], approvalPeople: [] }
  for (const { user } of row.approved_by) {
    const name = user.username
    if (user.bot === true || user.bot == null && bots.has(name)) result.approvalBots.push(name)
    else if (user.bot === false || user.bot == null && people.has(name)) result.approvalPeople.push(name)
  }
  return result
}

function appendApprovalChanges(events, { approvers, ...output }, previous, current) {
  const before = new Set(previous?.approvers || [])
  const after = new Set(approvers)
  for (const [from, to, action] of [[before, after, 'withdrawn'], [after, before, 'approved']]) {
    const snapshot = action === 'withdrawn' ? previous : current
    const bots = new Set(snapshot?.approvalBots || [])
    const people = new Set(snapshot?.approvalPeople || [])
    for (const actor of from) {
      if (to.has(actor)) continue
      const bot = bots.has(actor) ? true : people.has(actor) ? false : undefined
      const event = { ...output, action, actor, bot, id: digest([output.id, action, actor]) }
      event.correlationKey = repositoryCorrelationKey(event)
      events.push(event)
    }
  }
}

// Le plafond porte sur les révisions détaillées, pas sur le nombre de
// lignes d'une rafale. Évincer la page 21 ne prouve rien sur la page 22.
// Conserver un second ensemble borné de positions pour reconnaître aussi
// les chevauchements, les ex æquo et les relectures après un refus.
function trimHistory(stream, ticket) {
  if (stream.size <= MAX_HISTORY) return
  stream.overflow = true
  const ordered = Object.keys(stream.seen).sort((a, b) => stream.seen[a].ordinal.localeCompare(stream.seen[b].ordinal))
  // La borne d'une ancienne version reste acquise. Garder floor lisible
  // pour un retour arrière, sans rouvrir l'ancien historique.
  const tail = ticket && (stream.ticketTail ||= { floor: stream.floor || '', positions: {} })
  for (const key of ordered.slice(0, stream.size - MAX_HISTORY)) {
    const { ordinal } = stream.seen[key]
    if (tail) {
      tail.positions[key] = ordinal
      if (!stream.floor || ordinal > stream.floor) stream.floor = ordinal
    } else stream.floor = ordinal
    delete stream.seen[key]
    stream.size--
  }
  if (!tail) return
  const keys = Object.keys(tail.positions)
  if (keys.length <= MAX_TICKET_POSITIONS) return
  keys.sort((a, b) => tail.positions[a].localeCompare(tail.positions[b]))
  for (const key of keys.slice(0, keys.length - MAX_TICKET_POSITIONS)) {
    if (tail.positions[key] > tail.floor) tail.floor = tail.positions[key]
    delete tail.positions[key]
  }
}

function outsideHistory(stream, key, ordinal, edge) {
  if (!stream.floor || ordinal > stream.floor) return false
  const tail = stream.ticketTail
  if (!tail) return true
  if (tail.positions[key] >= ordinal) return true
  if (ordinal > tail.floor) return false
  // Une liste décroissante peut dépasser les deux fenêtres. La page
  // suivante reste inédite si elle précède strictement la page lue et
  // reste plus récente que tout le stock du début de cette passe.
  return !(edge && ordinal > edge.after && ordinal < edge.before)
}

function applyPage(source, rows, parent, context, refresh, recovery, edge) {
  const { state, selected, events, now, includeInitial } = context
  const stream = state.streams[source.key]
  const initial = recovery ? false : source.detail ? parent.initial : !stream.ready
  const entries = []
  for (const record of rows) {
    if (!record || typeof record !== 'object') throw new Error('Objet manquant')
    if (privateSource(source.key)) {
      const event = privateRecord(source.key, record, context)
      const key = digest([source.key, state.projectId, event.resourceId])
      // Pour l’audit immuable, l’identifiant suffit. Le changement de droits
      // ou de forme de la réponse ne constitue jamais une nouvelle alerte.
      entries.push({ event, row: {}, key, revision: digest([event.status, event.at]) })
      continue
    }
    if (source.key === 'event' && restrictedActivity(record)) continue
    if (source.key === 'event' && !context.gl && record.type === 'PublicEvent') {
      if (!numericId(record.id) || String(record.repo?.id) !== state.projectId ||
          typeof record.repo?.name !== 'string' || record.repo.name.toLowerCase() !== state.repo.toLowerCase()) continue
      const [event] = githubSettings(state, 'public', { sender: record.actor }, record.id, timestamp(record.created_at), 'event')
      const key = digest([source.key, parent?.id, text(record.id, 500)])
      entries.push({ event, row: {}, key, revision: event.correlationKey })
      continue
    }
    if (source.key === 'event' && !context.gl && record.type === 'GollumEvent') {
      if (!numericId(record.id) || String(record.repo?.id) !== state.projectId ||
          typeof record.repo?.name !== 'string' || record.repo.name.toLowerCase() !== state.repo.toLowerCase()) continue
      if (Object.hasOwn(record.payload || {}, 'pages')) {
        const oldKey = digest([source.key, parent?.id, text(record.id, 500)])
        let pages
        try {
          pages = githubWiki(state, record.payload.pages, record.actor, timestamp(record.created_at), 'event')
        } catch {
          // Ce lot ne reçoit aucune empreinte. Les autres livraisons du même
          // journal restent indépendantes, y compris les envois Git.
          context.invalidWiki = true
          continue
        }
        for (const event of pages) {
          const key = digest([source.key, event.correlationKey])
          entries.push({ event, row: {}, key, revision: event.correlationKey, legacyWiki: !!stream.seen[oldKey] })
        }
        continue
      }
    }
    const item = source.key === 'event' ? journalItem(record, context) : { key: source.key, row: record }
    if (!item) continue
    const { row } = item
    if (commentList(source.key)) {
      if (!numericId(row.id)) throw new Error('Numéro de commentaire invalide')
      if (context.gl && restrictedGitlabNote(row)) {
        // Une note devenue privée cesse de participer aux comparaisons.
        // Ne pas masquer les disparitions de ses voisines restées publiques.
        const known = stream.seen[digest([source.key, parent.id, String(row.id)])]
        if (known) {
          delete known.noteId
          delete known.noteParent
          delete known.noteNumber
          delete known.present
          delete known.missingSince
          delete known.unavailable
        }
        continue
      }
      if (context.gl && !visibleNote(source.key, row, parent, state.projectId)) {
        throw new Error('La note ne correspond pas à la demande.')
      }
    }
    const event = describe(item.key, row, parent, context)
    if (!event) continue
    if (!event.resourceId) throw new Error('Référence manquante')
    // Dans le journal, l’identifiant de la ligne est indépendant du numéro
    // de la note. Garder la clé des anciennes lectures pour la migration.
    let key = digest([source.key, parent?.id, source.key === 'event' ? text(record.id, 500) : event.resourceId])
    // Une réponse réduite ne prouve aucune réouverture.
    if (context.gl && commentList(source.key) && typeof row.resolved !== 'boolean') {
      event.resolved = stream.seen[key]?.resolved ?? false
    }
    const revision = event.type === 'check' ? digest([event.channel, event.sha, event.rawStatus])
      : digest([event, row.body || row.description, row.message, row.tag_name, row.prerelease])
    filterMetadata(event, row, context)
    if (event.releaseTagKey && row.id == null && event.resourceId !== row.tag_name) {
      // Au-delà du texte conservé, distinguer aussi les lignes de la liste.
      // Migrer uniquement la révision identique d’un ancien curseur tronqué.
      const exact = digest([source.key, parent?.id, event.resourceId, event.releaseTagKey])
      if (!stream.seen[exact] && stream.seen[key]?.revision === revision) {
        stream.seen[exact] = stream.seen[key]
        delete stream.seen[key]
      }
      key = exact
    }
    const enriched = deployment(event.type) ? deploymentDetails(event, row, parent, context, safeUrl) : event
    entries.push({ event: enriched, row, key, revision })
  }
  if (recovery && recovery.attempt + 1 === recovery.latest.event.attempt) entries.push(recovery.latest)
  if (source.key === 'pipeline' && !context.gl) recoverDeferredAttempts(state.streams.job?.deferred, entries)
  // Les listes de CI présentent les exécutions récentes en premier. Suivre la
  // chronologie réelle afin de relier une réparation à l'échec de sa branche.
  if (source.key === 'pipeline' || source.key === 'child') {
    entries.sort((a, b) => comparePipelines(a.event, b.event))
  }
  for (const { event, row, key, revision, legacyWiki } of entries) {
    if (source.key === 'job' && unfinished(event.status)) parent.unfinished = true
    if (context.gl && source.key === 'pull') context.mergeRequests.set(String(row.iid), row)
    const previous = stream.seen[key]
    if (event.pipelineNameKey && Number.isSafeInteger(Number(event.resourceId)) &&
        (event.status === 'failed' || previous?.status === 'failed')) {
      const alias = { legacy: pipelineKey({ ...event, pipelineNameKey: undefined }, state),
        current: pipelineKey(event, state), id: Number(event.resourceId) }
      restorePipelineKey(state.incidents, alias)
      context.pipelineAliases.push(alias)
    }
    const ticket = source.key === 'issue' || source.key === 'pull'
    if (ticket && previous) {
      if (!timestamp(row.updated_at)) event.at = previous.at
      if (!row.state && !row.merged_at) event.status = previous.status
    }
    const ordinal = (event.at || '') + '|' + event.resourceId.padStart(20, '0')
    if (!previous && outsideHistory(stream, key, ordinal, edge)) continue
    const noteStart = (parent || stream).noteStart
    const head = parent ? stream.scanHead : noteStart || stream.initialHead || stream.scanHead
    const planned = event.type === 'release' && event.status === 'upcoming'
    const scanAt = planned ? timestamp(row.created_at) : event.at
    const changedDuringScan = LIVE_LISTS.has(source.key)
      ? stream.initialAt && scanAt > stream.initialAt && (source.key !== 'release' || scanAt <= now)
      : head && event.at && (event.at > head || refresh && event.at === head &&
        (!stream.initialAt || event.at >= stream.initialAt))
    const detailChange = initial && !previous && source.detail && !includeInitial
      ? initialDetailChange(row, event, stream, now) : ''
    const commitNote = source.key === 'event' && event.channel === 'commitNote'
    const member = source.key === 'event' && event.type === 'member'
    // Une ancienne ligne PublicEvent a déjà été annoncée comme activité.
    const migrated = event.type === 'settings' && previous || legacyWiki || previous && (commitNote && !previous.commitNote || member && !previous.member)
    const historicalPackage = source.key === 'package' && stream.packageUpgradeAt && !event.version &&
      (!event.at || event.at <= stream.packageUpgradeAt)
    // Si une suppression déplace une réponse vers une page déjà lue,
    // une passe ultérieure peut la voir pour la première fois. Seule sa
    // version antérieure à la référence doit alors rester silencieuse.
    const historicalNote = noteStart && event.at && (event.at < noteStart ||
      event.at === noteStart && event.at < stream.initialAt)
    const inheritedJob = stream.legacyJobFloor && event.at <= stream.jobClockFrom &&
      timestamp(row.created_at) && timestamp(row.created_at) + '|' + event.resourceId.padStart(20, '0') <= stream.legacyJobFloor
    const baseline = !previous && (historicalPackage || historicalNote || inheritedJob ||
      initial && !changedDuringScan && !detailChange)
    const githubAttempt = source.key === 'pipeline' && !context.gl && row.run_attempt != null
    if (githubAttempt && !recovery && deferAttempts(state.queues.attempt, { event, key, revision },
      previous, baseline, MAX_PENDING)) continue
    if (previous && commentList(source.key)) {
      // Un doublon indique que la position des pages a changé. La relecture
      // volontaire de la tête ne compte pas comme un doublon de pagination.
      if (previous.present && !refresh) (parent || stream).repeatedNote = true
      // Une ancienne révision prouve néanmoins la présence du commentaire.
      markPresent(previous, event, parent)
    }
    // L’heure de la ligne générale peut être postérieure à la note elle-même.
    // Comparer uniquement des dates qui concernent la même ressource.
    // La date de publication peut être avancée sur GitLab ou disparaître
    // après un retour en brouillon sur GitHub. Elle ne date pas la révision.
    const releaseDate = event.type === 'release' ? timestamp(context.gl ? row.released_at : row.published_at) : undefined
    const releaseUpdatedAt = event.type === 'release' && timestamp(row.updated_at)
    const born = event.releaseCreatedAt || previous?.releaseCreatedAt
    if (born && previous?.releaseCreatedAt > born) continue
    const recreated = born && previous?.releaseCreatedAt && born > previous.releaseCreatedAt
    const older = event.type === 'release'
      ? releaseUpdatedAt && previous?.releaseUpdatedAt > releaseUpdatedAt
      : previous?.at && event.at && previous.at > event.at
    if (!migrated && older) continue
    // Garder le drapeau hors de la révision historique. Une ancienne MR acquiert
    // ainsi sa première référence de conflit sans rejouer son état courant.
    const conflict = mergeConflict(event, row)
    if (conflict !== undefined) event.hasConflicts = conflict
    const details = contributionDetails(event)
    const detailsChanged = contributionDetailsChanged(previous?.contribution, details)
    // Au premier passage sur un ancien curseur, apprendre ces empreintes
    // sans rejouer la contribution. Un champ omis ne détruit pas son repère.
    const contribution = details ? { ...previous?.contribution, ...details } : previous?.contribution
    const returned = previous?.unavailable && previous.revision === revision
    const due = event.type === 'release' && previous?.status === 'upcoming' && !planned
    const titleChanged = previous?.releaseTitleKey && previous.releaseTitleKey !== event.releaseTitleKey
    // Deux déplacements de la parution peuvent partager le même updated_at.
    const rescheduled = previous?.releaseDate !== undefined && releaseDate !== previous.releaseDate
    const observed = ticket && contributionFields(event, row)
    if (observed && previous && !previous.fields && previous.revision !== revision &&
        previous.at === event.at && previous.status === event.status && !detailsChanged &&
        !conflictChanged(previous, event) && waitForLegacy(previous, observed, event, row)) {
      enqueueDetails(source.key, row, event, baseline, state, false)
      continue
    }
    const fields = observed && mergeFields(previous, observed, event, revision)
    // La première lecture d’un ancien curseur utilise sa révision historique.
    // Les suivantes comparent chaque champ connu, indépendamment des autres.
    const revised = fields && previous?.fields
      ? previous.at !== event.at || previous.status !== event.status ||
        Object.keys({ ...previous.fields, ...fields }).some(name => previous.fields[name] !== null && previous.fields[name] !== fields[name])
      : previous?.revision !== revision
    const waiting = fields && needsConfirmation(context.comparisonRule, row, event.type)
    const confirmation = previous?.confirmation?.rule && previous.confirmation.rule === context.confirmationRule
    const changed = returned || recreated || due || rescheduled || revised || confirmation && !waiting ||
      conflictChanged(previous, event) || detailsChanged || Boolean(titleChanged)
    enqueueDetails(source.key, row, event, baseline, state, changed)
    const glDeployment = context.gl && event.type === 'deployment'
    const trackObservation = glDeployment || event.type === 'release' || event.type === 'review'
    const failure = failedJob(event)
    const accounts = event.type === 'approvals' ? accountTypes(row, previous) : undefined
    // Transmettre au rapprochement les seules listes effectivement validées
    // pendant ce passage, y compris si leur empreinte est restée identique.
    // Ne jamais relire une ancienne liste en cas de panne ou de report.
    if (accounts && previous && !baseline && selected.includes('reviews')) {
      const reading = { ...event, ...accounts, provider: state.provider, host: state.host,
        repo: state.repo, projectId: state.projectId, at: now, receivedAt: now, source: source.key }
      applyReviewFilters(reading, parent.criteria)
      context.approvalReads.set(event.number, reading)
    }
    if (!changed) {
      if (accounts) Object.assign(previous, accounts)
      if (fields) {
        previous.fields = fields
        delete previous.partial
      }
      if (previous?.confirmation && !confirmation) delete previous.confirmation
      if (details) previous.contribution = contribution
      if (trackObservation) previous.observedAt = now
      // Établir la référence des titres longs déjà connus sans les rejouer.
      if (event.releaseTitleKey) previous.releaseTitleKey = event.releaseTitleKey
      if (born) previous.releaseCreatedAt = born
      // Les versions antérieures ignoraient l’état programmé. L’enregistrer
      // sans annoncer une modification du contenu au premier passage.
      if (planned) previous.status = event.status
      if (releaseDate !== undefined) previous.releaseDate = releaseDate
      if (releaseUpdatedAt) previous.releaseUpdatedAt = releaseUpdatedAt
      if (event.type === 'job' && event.at > previous.at) {
        previous.at = event.at
        previous.ordinal = ordinal
      }
      if (githubAttempt) previous.attempt = event.attempt
      if (failure) previous.failedJob = failure
      if (conflict !== undefined) previous.hasConflicts = conflict
      continue
    }
    const change = (previous?.change || 0) + 1
    stream.seen[key] = { revision, change, ordinal, at: event.at, status: event.status, resolved: event.resolved,
      ...(contribution ? { contribution } : {}),
      ...(fields ? { fields } : {}),
      ...(trackObservation ? { observedAt: now } : {}),
      ...(event.releaseTitleKey ? { releaseTitleKey: event.releaseTitleKey } : {}),
      ...(born ? { releaseCreatedAt: born } : {}),
      ...(releaseDate !== undefined ? { releaseDate } : {}),
      ...(releaseUpdatedAt ? { releaseUpdatedAt } : {}),
      ...(githubAttempt ? { attempt: event.attempt } : {}), ...(failure ? { failedJob: failure } : {}),
      ...(event.type === 'wiki' ? { wiki: true } : {}),
      approvers: event.approvers, ...accounts, ...(commitNote ? { commitNote: true } : {}), ...(member ? { member: true } : {}),
      ...(event.type === 'mr' ? { hasConflicts: conflict ?? previous?.hasConflicts } : {}) }
    if (commentList(source.key)) markPresent(stream.seen[key], event, parent)
    if (!previous) stream.size++
    if (migrated || !selected.includes(event.family)) continue
    const emit = !baseline || includeInitial
    event.action = privateSource(event.type) ? privateAction(event, previous)
      : returned ? 'available' : actionOf(event, recreated ? undefined : previous)
    if (context.gl && event.type === 'comment' && ['resolved', 'reopened'].includes(event.action)) {
      // Le rédacteur de la note n’est pas nécessairement la personne qui
      // résout la discussion. Ne jamais lui attribuer cette action par défaut.
      const resolver = event.action === 'resolved' && row.resolved_by
      event.actor = text(resolver?.username)
      event.bot = resolver?.bot === true
    }
    if (returned) {
      event.at = now
      event.actor = ''
      event.mentions = []
      event.title += ' de nouveau accessible'
    }
    const created = timestamp(row.created_at)
    const boundary = stream.watermark || noteStart || stream.initialHead || stream.scanHead || (detailChange && stream.initialAt)
    if (!previous && created && boundary && created <= boundary && event.at > created && event.action === 'created') {
      event.action = event.type === 'comment' ? 'edited' : 'updated'
    }
    // Retarder uniquement la révision concernée, sous la règle qui l’a vue.
    // La prochaine réponse confirmée ou le relais complet pourra la livrer.
    if (confirmation && !detailsChanged && !conflictChanged(previous, event) &&
        (!revised || previous.confirmation.action === 'created' && previous.at === event.at && previous.status === event.status)) {
      event.action = previous.confirmation.action
    }
    if (emit && waiting) {
      stream.seen[key].confirmation = { rule: context.confirmationRule, action: event.action }
      continue
    }
    changeActor(event, row)
    event.previousStatus = previous?.status || ''
    if (event.type === 'pipeline') pipelineTransition(event, state, emit)
    if (!emit) continue
    const output = { ...event, id: digest([state.provider, state.host, state.projectId, key, revision, change]),
      provider: state.provider, host: state.host, repo: state.repo, projectId: state.projectId,
      at: detailChange || event.at || now, receivedAt: now, source: source.key }
    // Enrichir après le calcul de la révision pour ne pas rejouer le journal
    // déjà observé par une version qui ne reconnaissait pas ces événements.
    if (source.key === 'event' && !context.gl && (row.type === 'ForkEvent' || row.type === 'WatchEvent') &&
        numericId(row.id) && String(row.repo?.id) === state.projectId) {
      Object.assign(output, socialFields(state, row.type, row.payload, row.actor, row.created_at))
    }
    if (fields) output.contributionKey = contributionKey(output, fields, event.at)
    if (planned) output.at = releaseUpdatedAt || created || now
    // La date de publication ne date pas l’édition des notes, ni la création
    // du déploiement sa panne. Le dernier relevé borne l’incertitude à la reprise.
    const transition = glDeployment && event.status !== previous?.status && !timestamp(row.finished_at)
    const releaseEdit = event.type === 'release' && ['updated', 'unpublished'].includes(event.action)
    if (releaseEdit && releaseUpdatedAt) output.at = releaseUpdatedAt
    // Une édition ou une révocation ne date pas de la soumission de la
    // revue. Conserver la borne du dernier relevé pour la reprise discrète.
    const reviewEdit = event.type === 'review' && ['edited', 'dismissed'].includes(event.action)
    const updated = (transition || releaseEdit || reviewEdit) && timestamp(row.updated_at)
    // Au premier relevé, une modification ou une fin explicite reste datée
    // même si la lecture a lieu après toutes les transitions du déploiement.
    if (glDeployment && output.at === (timestamp(row.updated_at) || timestamp(row.finished_at))) {
      output.deploymentDated = true
    }
    if (reviewEdit && updated) output.reviewUpdatedAt = updated
    if ((transition || releaseEdit || reviewEdit) && !updated && previous?.observedAt) {
      output.at = now
      output.observedAfter = previous.observedAt
    }
    if (event.type === 'review' || event.type === 'approvals') applyReviewFilters(output, parent.criteria)
    if (event.type === 'approvals') {
      appendApprovalChanges(events, output, previous, stream.seen[key])
      continue
    }
    // Garder cette indication de transport hors de l’empreinte persistée
    // pour ne pas annoncer une édition à la première lecture après mise à jour.
    if (event.type === 'comment' && !returned) output.commentAt = timestamp(row.updated_at)
    // Une édition sur un fil déjà résolu peut arriver sans état dans le
    // relais. Conserver aussi son empreinte telle que ce relais la calcule.
    if (context.gl && (source.key === 'issueNote' || source.key === 'pullNote') && event.action === 'edited' && event.resolved) {
      output.openEditKey = repositoryCorrelationKey({ ...output, resolved: false }, row.body ?? row.description)
    }
    if (event.type !== 'settings' && !privateSource(event.type)) output.correlationKey = repositoryCorrelationKey(output, row.body ?? row.description, event.at)
    if (fields) contributionEvidence(output, row)
    events.push(output)
  }
  trimHistory(stream, ticketAndReviewLists.includes(source.key))
}

// Après un refus ou une réponse invalide, seule une nouvelle lecture
// complète peut rendre ce flux visible. Garder les alertes déjà observées.
function restartPrivateScan(stream) {
  stream.readable = false
  stream.rechecking = true
  delete stream.accessScan
  stream.page = 1
  delete stream.advance
  delete stream.nextCursor
  delete stream.lastPageKey
  delete stream.scanHead
}

function restartAccessScan(key, stream, parent) {
  if (privateSource(key)) return restartPrivateScan(stream)
  const cursor = parent || stream
  cursor.rechecking = true
  delete cursor.accessScan
  cursor.page = 1
  delete cursor.advance
  delete cursor.lastPageKey
  // Lors du tout premier relevé, conserver la date qui distingue les
  // nouveautés arrivées pendant la lecture de l'historique.
  if (!parent && stream.ready) delete stream.scanHead
  discardPartialPage(key, stream, parent)
}

function discardPartialPage(key, stream, parent) {
  if (commentList(key)) restartComments(stream, parent)
  if (inventorySource(key)) resetInventory(stream)
  if (key === 'environment') resetEnvironmentPage(stream)
  if (key === 'branch' || key === 'tag') resetReferencePage(stream)
}

function privateContinuation(key, stream) {
  if (!cursorSource(key) || !(stream.page > 1)) return ''
  try {
    const tail = privateQuery(key, stream.nextCursor)
    if (tail) return tail
  } catch {
    // Une position locale invalide ne doit pas bloquer les autres sources.
  }
  restartPrivateScan(stream)
  return ''
}

function nextPage(headers, page, count) {
  const supplied = header(headers, 'x-next-page')
  if (supplied !== undefined && supplied !== null && supplied !== '') {
    if (Number(supplied) !== page + 1) throw new Error('Pagination non séquentielle')
    return true
  }
  const link = header(headers, 'link')
  if (link) {
    const next = Boolean(paginationLink(link))
    if (next && supplied === '') throw new Error('Suite de la liste incohérente.')
    return next
  }
  // Sans indications de pagination, une page pleine ne suffit pas à prouver la fin.
  return supplied == null && count === PAGE_SIZE
}

// Les versions de GitLab et les intermédiaires ne transmettent pas tous
// les mêmes en-têtes. Ne jamais suivre l’adresse fournie par le serveur.
function moreInventoryPages(headers, page, total, count, pages = header(headers, 'x-total-pages')) {
  const indications = []
  if (pages != null && pages !== '') {
    if (!Number.isSafeInteger(Number(pages)) || Number(pages) < page && !(String(pages) === '0' && !count)) {
      throw new Error('Nombre de pages incohérent.')
    }
    indications.push(page < Number(pages))
  }
  if (total != null && total !== '') indications.push(count < Number(total))
  if (header(headers, 'x-next-page') != null || header(headers, 'link')) {
    indications.push(nextPage(headers, page, 0))
  }
  if (new Set(indications).size > 1) throw new Error('Suite de la liste incohérente.')
  return indications[0] || false
}

// Ne pas valider une réussite isolée si la forge annonce d’autres
// exécutions. La page manquante pourrait contenir le début de l’incident.
// Les en-têtes GitLab et total_count sur GitHub restent facultatifs.
function ciContinuation(cursor, headers, page, count, total, refresh) {
  // Un intermédiaire peut omettre les compteurs en page suivante.
  // Une liste mobile peut aussi changer de taille entre deux lectures.
  const prior = page > 1 || refresh ? cursor.ciTotals : null
  const totals = {}
  referenceTotals(totals, total, header(headers, 'x-total-pages'))
  if (totals.total == null && totals.totalPages == null) {
    if (!prior) return null
    Object.assign(totals, prior)
  }
  const size = Number(header(headers, 'x-per-page') || prior?.size || PAGE_SIZE)
  if (!Number.isSafeInteger(size) || size < 1 || size > PAGE_SIZE || count > size) throw new Error('Taille de page CI invalide.')
  const read = (page - 1) * size + count
  const more = moreInventoryPages(headers, page, totals.total, read, totals.totalPages)
  if (more ? count !== size : totals.total != null && read !== totals.total) {
    throw new Error('Liste de CI incomplète.')
  }
  if (more) cursor.ciTotals = { ...totals, size }
  else if (!refresh) delete cursor.ciTotals
  return more
}

// Les en-têtes peuvent disparaître pendant la reprise. Garder les totaux
// annoncés et les empreintes des pages, sans les titres ni les liens.
function checkAccessPage(cursor, headers, page, count, more, pageKey, byCursor) {
  if (page === 1) cursor.accessScan = { count: 0, pages: [] }
  const scan = cursor.accessScan
  if (!scan) throw new Error('Début de vérification manquant.')
  scan.count += count
  if (!byCursor) {
    referenceTotals(scan, header(headers, 'x-total'), header(headers, 'x-total-pages'))
    if (scan.total != null || scan.totalPages != null) {
      if (scan.total != null && scan.count > scan.total) throw new Error('Trop de résultats.')
      more = moreInventoryPages(headers, page, scan.total, scan.count, scan.totalPages)
    }
  }
  if (pageKey) {
    if (scan.pages.includes(pageKey)) throw new Error('Page répétée pendant la vérification.')
    if (scan.pages.length >= MAX_HISTORY) scan.pages.splice(1, 1)
    scan.pages.push(pageKey)
  }
  return more
}

const streamTitles = {
  ...Object.fromEntries(Object.entries(privateSources).map(([k, [, title]]) => [k, title])),
  attempt: 'tentatives GitHub', checkRun: 'vérifications externes', commitStatus: 'statuts de commit',
  branch: 'branches', tag: 'tags', compare: 'chemins modifiés',
  pipeline: 'pipelines', child: 'pipelines enfants', job: 'tâches', issue: 'tickets', pull: 'demandes de fusion',
  issueNote: 'commentaires de tickets', pullNote: 'commentaires de revue', commitNote: 'commentaires de commit',
  approvals: 'approbations', review: 'revues', event: 'activité du dépôt', release: 'versions',
  branchProtection: 'protections de branches', tagProtection: 'protections de tags', ruleset: 'ensembles de règles',
  wiki: 'wiki', member: 'membres', environment: 'environnements', deployment: 'déploiements', deploymentStatus: 'statuts de déploiement', package: 'paquets',
}

export const streamTitle = key => Object.hasOwn(streamTitles, key) ? streamTitles[key] : null

// Un refus concerne la liste ou le parent lu. Une autre page, un autre
// parent ou un tour sans budget ne peuvent rétablir cet accès. Les refus
// restent séparés des curseurs pour survivre au rejet d'un lot complet.
function refusalKey(parent) {
  return parent ? digest([parent.id, parent.attempt]) : 'list'
}

function recordRefusal(state, key, parent, status) {
  const refusals = state.refusals ||= {}
  const source = refusals[key] ||= {}
  const id = refusalKey(parent)
  // Les parents quittant la file sans nouvelle lecture ne prouvent pas
  // un retour des droits. En cas de dépassement, garder la source fermée.
  if (!source[id] && Object.keys(source).length >= MAX_PENDING) source.overflow = status
  else source[id] = status
}

function restoreAccess(state, key, parent) {
  const source = state.refusals?.[key]
  if (!source) return
  delete source[refusalKey(parent)]
  if (!Object.keys(source).length) delete state.refusals[key]
  if (!Object.keys(state.refusals).length) delete state.refusals
}

// Les anciennes notifications ne conservent pas toutes le canal du
// commentaire ou du contrôle. Suspendre les types ambigus, sans bloquer
// les autres ressources (par exemple les versions si le wiki est refusé).
const requiredSources = {
  issue: ['issue'], label: ['issue'], milestone: ['issue'],
  pr: ['pull'], mr: ['pull'], review: ['pull', 'review'], approvals: ['pull', 'approvals'],
  comment: ['issue', 'pull', 'issueNote', 'pullNote', 'commitNote'],
  reviewThread: ['pull', 'pullNote', 'review'], discussion: ['issueNote'],
  pipeline: ['pipeline', 'child', 'attempt'], job: ['pipeline', 'child', 'attempt', 'job'],
  check: ['branch', 'checkRun', 'commitStatus'], deploymentStatus: ['deployment', 'deploymentStatus'],
  activity: ['event'],
}

const ticketAndReviewLists = ['issue', 'pull']

export function repositoryAccess({ state, coverage = {}, accessSuspended }) {
  const barred = new Set(Object.keys(state?.refusals || {}))
  // Une liste non vérifiée bloque aussi les lignes du relais et les
  // notifications existantes, sans transformer un quota en refus HTTP.
  for (const key of ticketAndReviewLists) if (state?.streams?.[key]?.readable === false) barred.add(key)
  const forbidden = family => coverage[family]?.status === 'forbidden' ||
    (family === 'issues' && barred.has('issue')) || (family === 'reviews' && barred.has('pull'))
  const allowed = row => {
    if (accessSuspended || forbidden(row.family) || !privateAllowed(row, state)) return false
    if (!barred.size) return true
    if (!row.type) return false
    if (state?.provider !== 'gitlab' && row.type === 'wiki' && barred.has('event')) return false
    if (state?.provider !== 'github' && row.type === 'comment' && barred.has('event')) return false
    const sources = Object.hasOwn(requiredSources, row.type) ? requiredSources[row.type] : [row.type]
    return !sources.some(key => barred.has(key))
  }
  return { allowed, forbidden }
}

// Les filtres portent sur les types des notifications, pas sur les clés
// de lecture. Une lecture de tickets peut vérifier un droit sans jamais
// produire une notification autonome de jalon ou d’étiquette.
const eventTypes = {
  issues: ['issue', 'label', 'milestone'],
  comments: ['comment', 'discussion', 'reviewThread'],
  reviews: ['pr', 'review', 'mr', 'approvals'],
  ci: ['pipeline', 'job', 'check'],
  git: ['branch', 'tag'],
  releases: ['release', 'deployment', 'deploymentStatus', 'environment', 'package'],
  activity: ['activity', 'member', 'wiki', 'settings', 'branchProtection', 'tagProtection', 'ruleset', ...Object.keys(privateSources)],
}
const githubOnly = new Set(['label', 'discussion', 'reviewThread', 'pr', 'review', 'check', 'deploymentStatus', 'ruleset', ...privateTypes(false)])
const gitlabOnly = new Set(['mr', 'approvals', 'tagProtection', ...privateTypes(true)])
const relayTypes = { label: 'Étiquettes du dépôt', milestone: 'Jalons', discussion: 'Discussions', reviewThread: 'Fils de revue' }

function checkSelectedTypes(gl, types, sources, coverage, relay) {
  // Sans sélection positive, conserver les limites du suivi de la famille.
  if (!types?.length || types.some(pattern => /^\*+$/.test(pattern))) return
  const unavailable = gl ? githubOnly : gitlabOnly
  const known = Object.keys(coverage).flatMap(family => Object.hasOwn(eventTypes, family) ? eventTypes[family] : [])
  const unknown = types.filter(pattern => !known.some(name => matchesRepositoryPattern(pattern, name)))
  for (const [family, report] of Object.entries(coverage)) {
    if (!Object.hasOwn(eventTypes, family)) continue
    const names = eventTypes[family]
    const selected = names.filter(name => accepts(types, name))
    const supported = selected.filter(name => !unavailable.has(name))
    // Un motif reste utilisable s’il désigne au moins un type disponible.
    // Ne pas attribuer à cette famille un filtre destiné à une autre.
    const incompatible = selected.filter(name => unavailable.has(name) && types.some(pattern =>
      matchesRepositoryPattern(pattern, name) &&
      !supported.some(other => matchesRepositoryPattern(pattern, other))))
    const missing = []
    for (const key of supported) {
      if (!Object.hasOwn(relayTypes, key)) continue
      const label = relayTypes[key]
      sources.push({ key, label, families: [family], status: 'relay', reason: 'Réception par relais uniquement.' })
      if (!relay) missing.push(label)
    }
    const warnings = []
    if (unknown.length && (selected.length || unknown.length === types.length)) {
      warnings.push('Un filtre de type ne correspond à aucune des familles choisies.')
    }
    if (incompatible.length) {
      // La liste vient du catalogue interne, jamais du texte libre saisi.
      const list = incompatible.map(name => '« ' + name + ' »').join(', ')
      warnings.push((incompatible.length === 1 ? 'Type de ressource non pris en charge sur ' :
        'Types de ressources non pris en charge sur ') + (gl ? 'GitLab' : 'GitHub') + ' · ' + list + '.')
    }
    if (missing.length) warnings.push(missing.join(', ') + ' · relais du dépôt requis.')
    if (!warnings.length) continue
    if (report.status !== 'forbidden' && !supported.length) report.status = 'unsupported'
    else if (report.status === 'active') report.status = 'partial'
    report.reason = [report.reason, ...warnings].filter(Boolean).join(' · ')
  }
}

// Le dernier passage distingue les sources réellement lues des listes
// différées. Ne pas déduire une permission du succès d’une autre liste
// ni de l’absence de parents à examiner (tâches, commentaires, revues).
function sourceReports(sources, state, errors, replies, finished, retryAfterSec, hookPackages, visibleSettings) {
  function report({ key, families, detail }) {
    const name = streamTitles[key]
    const label = name[0].toUpperCase() + name.slice(1)
    const stream = state.streams[key]
    const failure = errors.get(key)
    const refusal = Object.values(state.refusals?.[key] || {})[0]
    const code = replies.get(key)
    const row = (status, reason, httpStatus) => ({ key, label, families, status, reason,
      ...(Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599 ? { httpStatus } : {}) })
    if (failure && (code === 429 || (code === 403 && retryAfterSec && typeof failure === 'string'))) {
      return row('deferred', 'Quota atteint. Reprise différée.', code)
    }
    const blocked = refusal || (typeof failure === 'number' ? failure : 0)
    if (blocked === 401 || blocked === 403) {
      return row('forbidden', code === blocked
        ? blocked === 401 ? 'Connexion refusée. Vérifiez le compte.' : 'Accès refusé. Vérifiez les droits.'
        : 'Accès à confirmer après un refus.', blocked)
    }
    if (blocked === 404 || blocked === 410) {
      return row('unavailable', code === blocked ? 'Source introuvable ou inaccessible.' : 'Disponibilité à confirmer.', blocked)
    }
    if (failure) {
      if (privateSource(key) && !replies.has(key)) return row('pending', 'Vérification du compte requise.')
      if (typeof failure === 'number' || failure === 'indisponible') return row('unavailable', 'Lecture impossible. Nouvelle tentative prévue.', code)
      return row('partial', 'Lecture incomplète · ' + failure)
    }
    if (stream.overflow || stream.undatedInitial) return row('partial', 'Historique incomplet.')
    if (stream.absent?.length || commentList(key) && Object.values(stream.seen).some(item => item.missingSince)) {
      return row('partial', 'Absences à confirmer.')
    }
    const unfinished = key === 'compare' ? state.comparisons?.length : detail
      ? state.queues[key].length || Object.keys(stream.deferred || {}).length
      : !finished.has(key)
    if (unfinished || stream.remaining) {
      if (retryAfterSec) return row('deferred', 'Quota atteint. Suite à vérifier.')
      return replies.has(key) ? row('partial', 'Suite à vérifier au prochain passage.')
        : row('pending', 'En attente du prochain passage.')
    }
    if (key === 'issue' && stream.recheck) return row('partial', 'Relecture des pages de tickets en attente.')
    if (!replies.has(key)) return row('idle', 'Aucun élément à vérifier.')
    if (key === 'audit' && !(state.permissions?.accessLevel >= 40)) return row('partial', 'Actions de ce compte uniquement.')
    return row('active', 'Lecture réussie.')
  }
  const rows = sources.map(report)
  if (visibleSettings !== undefined) rows.push({ key: 'settings', label: 'Paramètres du dépôt', families: ['activity'],
    status: 'partial', reason: visibleSettings ? 'Paramètres visibles · ' + visibleSettings : 'Aucun paramètre reconnu.' })
  if (hookPackages) rows.push({ key: 'package', label: 'Paquets', families: ['releases'],
    status: 'relay', reason: 'Réception par relais uniquement.' })
  return rows
}

function coverageFor(selected, sources, state, errors, finished, retryAfterSec, hookPackages, visibleSettings) {
  return Object.fromEntries(selected.map(family => {
    const relevant = sources.filter(source => source.families.includes(family))
    const issues = []
    let waitingForQuota = false
    let denied = 0
    for (const { key, detail } of relevant) {
      const current = state.streams[key]
      const name = streamTitles[key] || 'données du dépôt'
      const failure = errors.get(key)
      const refusal = Object.values(state.refusals?.[key] || {})[0]
      if (state.refusals?.[key]?.overflow) issues.push(name + ' · limite des refus atteinte, vérifiez les droits puis recréez la veille')
      if (refusal && failure !== refusal) issues.push(name + ' · accès à rétablir après HTTP ' + refusal)
      if (key === 'compare') {
        if (failure) issues.push('Comparaison des chemins indisponible · ' + failure)
        if (state.comparisons?.length) {
          issues.push('Comparaisons de chemins en attente · ' + state.comparisons.length)
          if (retryAfterSec) waitingForQuota = true
        }
        continue
      }
      if (commentList(key)) {
        const pending = Object.values(current.seen).filter(entry => entry.missingSince).length
        if (pending) issues.push(name + ' · absences à confirmer · ' + pending)
      }
      if (current.absent?.length) {
        issues.push(name + (inventorySource(key) ? ' · absences à confirmer · ' : ' · suppressions à confirmer · ') + current.absent.length)
      }
      if (!failure && key === 'issue' && current.recheck) issues.push('Relecture des pages de tickets en attente.')
      if (current.remaining) issues.push(name + ' · changements restant à traiter · ' + current.remaining)
      if (failure) {
        issues.push(name + ' · ' + (typeof failure === 'number' ? 'HTTP ' + failure : failure))
        if ([401, 403].includes(failure)) denied++
      } else if (current.overflow) issues.push('Limite d’historique atteinte · ' + name)
      const deferred = Object.values(current.deferred || {})
      if (detail && (state.queues[key].length || deferred.length)) {
        if (retryAfterSec && !failure) waitingForQuota = true
        const queue = state.queues[key]
        const first = [...queue, ...deferred].filter(item => item.initial).length
        const missing = deferred.filter(item => item.missingParent).length
        const waiting = deferred.length - missing
        const count = queue.length + deferred.length
        const category = key === 'approvals' ? 'd’approbations' : 'de ' + name
        issues.unshift(count + (count === 1 ? ' liste ' : ' listes ') + category +
          ' en attente' + (first ? ', dont ' + first + ' pour l’initialisation' : '') +
          (waiting ? ' · ' + waiting + (deferred.every(item => item.job || item.missingParent)
            ? ' en attente de place dans la file' : ' à reprendre au prochain passage du parent') : '') +
          (missing ? ' · ' + missing + (missing === 1 ? ' référence absente' : ' références absentes') + ' du dernier relevé' : ''))
      } else if (!failure && !detail && !finished.has(key)) {
        // ready décrit l’initialisation, même après un refus. Seule la fin de
        // la lecture de ce tour permet de dater une vérification complète.
        const cause = retryAfterSec ? 'quota temporairement épuisé' : 'budget de lecture atteint'
        issues.push('Collecte à poursuivre · ' + name + ' · ' + cause)
      }
      if (current.undatedInitial) issues.push('Impossible de dater tous les éléments du premier relevé · ' + name)
    }
    if (waitingForQuota && !issues.some(reason => /quota/i.test(reason))) issues.push('Quota temporairement épuisé')
    const limited = {
      activity: 'Les événements publics du projet ne couvrent pas tout le journal d’audit.',
      git: 'Le journal de la forge peut omettre des références ou des envois groupés. Les relevés des branches et tags peuvent manquer des états intermédiaires.',
      comments: 'Une absence ne prouve pas une suppression. Le relais complète les discussions et les suppressions explicites.',
      releases: 'Les registres et les statuts disponibles dépendent des droits et de la forge.',
    }
    if (family === 'activity' && relevant.some(s => s.key === 'audit') && !(state.permissions?.accessLevel >= 40)) {
      issues.push('Journal d’audit limité aux actions vérifiables du compte.')
    }
    if (family === 'activity' && relevant.some(s => privateSource(s.key))) {
      issues.push('Alertes et audit selon les droits et l’offre de la forge. Seuls les relevés du projet sont utilisés.')
    }
    if (family === 'activity' && visibleSettings !== undefined) {
      issues.push(visibleSettings
        ? 'Paramètres visibles · ' + visibleSettings + '. Des changements entre deux relevés peuvent échapper au suivi.'
        : 'Aucun paramètre reconnu dans la réponse du projet.')
      if (!relevant.length) return [family, { status: 'partial', reason: issues.join(' · ') }]
    }
    if (family === 'activity' && relevant.some(s => isProtection(s.key))) {
      issues.push(state.provider === 'github'
        ? 'Protections visibles des branches et règles du dépôt. Le relais complète les modifications et les suppressions.'
        : 'Protections visibles par le compte. Une absence ne confirme pas une suppression.')
    }
    if (family === 'activity' && relevant.some(s => s.key === 'wiki')) {
      issues.push('Wiki visible par ce compte uniquement. Le relais confirme les suppressions.')
    }
    if (family === 'activity' && relevant.some(s => s.key === 'member')) {
      issues.push('Accès visibles par ce compte uniquement. Une absence ne prouve pas un retrait.')
    }
    if (family === 'ci' && relevant.some(source => commitDetail(source.key))) {
      issues.push('Vérifications externes et statuts limités aux têtes de branches. Le relais complète les transitions intermédiaires et les suites.')
    }
    if (family === 'releases' && hookPackages) {
      issues.push('Paquets GitHub accessibles uniquement par le relais du dépôt.')
      if (!relevant.length) return [family, { status: 'partial', reason: issues.join(' · ') }]
    }
    const scopedDelivery = family === 'releases' && relevant.every(s =>
      ['environment', 'deployment', 'deploymentStatus'].includes(s.key))
    if (relevant.length && limited[family] && !scopedDelivery) issues.push(limited[family])
    const status = !relevant.length ? 'unsupported' : denied === relevant.length && !(family === 'activity' && visibleSettings) ? 'forbidden' : issues.length ? 'partial' : 'active'
    return [family, { status, reason: !relevant.length ? 'Famille non prise en charge.' : issues.join(' · ') }]
  }))
}

/**
 * Lecture incrémentale bornée. Le transport injecté exécute uniquement GET,
 * sur l'instance autorisée, et renvoie { status, ok, headers, data }.
 * Valider le nouvel état avec la file des événements, jamais avant elle.
 */
export async function collectRepositoryEvents({
  provider, repo, host = '', families = REPOSITORY_EVENT_FAMILIES, request, state: saved = {},
  comparisonRule, accountId, pendingTypes = [], digestTypes = [], onAccessReset, hasRelay = false,
  now = Date.now(), maxRequests = 12, includeInitial = false, expectedProjectId,
} = {}) {
  const gl = provider === 'gitlab'
  const selected = [...new Set(Array.isArray(families) ? families : [])]
  const instance = String(host || (gl ? 'gitlab.com' : 'github.com')).toLowerCase()
  const limit = Math.max(0, Math.min(100, Math.floor(Number(maxRequests) || 0)))
  const result = { schemaVersion: 1, events: [], requests: 0, retryAfterSec: 0 }
  const stop = (reason, status = 'partial') => {
    const state = suspendPrivateReads(hasAccessScans(saved) ? structuredClone(saved) : saved)
    resetAccessScans(state)
    return { ...result, state, coverage: Object.fromEntries(selected.map(key => [key, { status, reason }])) }
  }
  if (!gl && provider !== 'github') return stop('Forge non prise en charge.', 'unsupported')
  const parts = String(repo || '').split('/')
  if (parts.length < 2 || (!gl && parts.length !== 2) ||
      parts.some(part => !/^[a-zA-Z0-9._-]+$/.test(part) || part === '.' || part === '..')) return stop('Dépôt invalide.')
  if (saved?.schemaVersion != null && saved.schemaVersion !== 1) return stop('Version de suivi incompatible.')
  if (saved?.provider && (saved.provider !== provider || saved.host !== instance)) return stop('L’instance a changé.')
  const sources = catalog(gl, selected, comparisonRule)
  const checks = sources.some(source => commitDetail(source.key))
  const compare = selected.includes('git') && comparisonRule?.paths?.length
  if (compare) sources.push({ key: 'compare', families: ['git'], detail: false })
  // Pour une règle limitée aux paquets GitHub, vérifier quand même le
  // projet avant la lecture du relais. Ne pas lister les paquets du compte.
  const hookPackages = !gl && selected.includes('releases') && accepts(comparisonRule?.types, 'package')
  const trackSettings = selected.includes('activity') && accepts(comparisonRule?.types, 'settings')
  if (!sources.length && !hookPackages && !trackSettings) return stop('Aucune famille prise en charge.', 'unsupported')
  if (limit < 1) return stop('Budget de lecture épuisé.', 'pending')
  const base = gl ? 'projects/' + encodeURIComponent(repo) : 'repos/' + repo
  async function get(path) {
    result.requests++
    try {
      const response = await request(path)
      result.retryAfterSec = retryDelay(response, Number(now))
      const code = Number(response.status || (response.ok ? 200 : 0))
      if (response.ok === false || code !== 200) return { error: code || 'indisponible' }
      return response
    } catch {
      return { error: 'indisponible' }
    }
  }

  const identity = await get(base)
  if (identity.error) {
    if (result.retryAfterSec && [403, 429].includes(identity.error)) {
      result.projectRateLimited = true
      return stop('Quota temporairement épuisé. Vérification du projet reportée.')
    }
    return stop('Identité du projet invérifiable.', [401, 403].includes(identity.error) ? 'forbidden' : 'partial')
  }
  const { projectId, error } = projectIdentity(identity.data, provider, repo, expectedProjectId ?? saved?.projectId)
  if (error) return stop(error)
  if (saved?.projectId != null && String(saved.projectId) !== projectId) return stop('Projet remplacé. Vérifier la connexion avant reprise.')
  const permissions = identity.data.permissions || {}
  const state = {
    schemaVersion: 1, provider, host: instance, projectId, next: 0, queues: {}, streams: {}, incidents: {},
    ...(saved?.projectId ? structuredClone(saved) : saved?.refusals ? { refusals: structuredClone(saved.refusals) } : {}), repo,
    permissions: gl ? {
      accessLevel: Math.max(permissions.project_access?.access_level || 0, permissions.group_access?.access_level || 0) || null,
      direct: permissions.project_access?.access_level ?? null, inherited: permissions.group_access?.access_level ?? null,
    }
      : { pull: permissions.pull ?? null, push: permissions.push ?? null, triage: permissions.triage ?? null,
          maintain: permissions.maintain ?? null, admin: permissions.admin ?? null },
  }
  for (const key of privateTypes(gl)) if (state.streams[key]) state.streams[key].readable = false
  const context = { gl, repo, accountId, selected, compare, pipelineAliases: [], trackWiki: sources.some(s => s.key === 'wiki'),
    comparisonRule, confirmationRule: comparisonRule && digest(comparisonRule),
    host: instance, state, events: result.events, mergeRequests: new Map(), approvalReads: new Map(),
    now: new Date(now).toISOString(), includeInitial: includeInitial === true }
  const visibleSettings = trackSettings ? observeSettings(identity.data, context) : undefined
  if (saved?.permissions && JSON.stringify(saved.permissions) !== JSON.stringify(state.permissions)) {
    invalidateCommentScans(state)
    resetAccessScans(state)
    for (const [key, stream] of Object.entries(state.streams)) {
      const protectedList = ticketAndReviewLists.includes(key) || privateSource(key)
      if (protectedList) stream.readable = false
      // Une page validée sous l'ancien rôle ne prouve rien pour le nouveau.
      if ((protectedList || stream.rechecking) && stream.page > 1) restartAccessScan(key, stream)
      for (const parent of state.queues[key] || []) {
        if (parent.rechecking && parent.page > 1) restartAccessScan(key, stream, parent)
      }
    }
  }
  const comparisonKey = compare ? digest(comparisonRule) : null
  // Ne jamais appliquer de nouveaux filtres à une comparaison suspendue
  // sous une ancienne règle.
  if (state.comparisonKey !== comparisonKey) delete state.comparisons
  if (compare) state.comparisonKey = comparisonKey
  else delete state.comparisonKey
  const errors = new Map()
  const finished = new Set()
  const headsRead = new Set()
  const extraReads = []
  for (const source of sources) {
    const firstScan = !state.streams[source.key]
    const stream = state.streams[source.key] ||= { page: 1, ready: false, size: 0, seen: {} }
    // Une lecture réussie reste valable pendant la rotation et les pannes
    // temporaires tant que les droits du projet sont stables.
    if (ticketAndReviewLists.includes(source.key)) stream.readable ??= false
    if (privateSource(source.key) && !numericId(accountId)) {
      // Les anciennes veilles peuvent toujours lire les flux ordinaires
      // lorsqu’une sonde du compte échoue. Ne pas initialiser les alertes.
      errors.set(source.key, 'vérification du compte requise')
      finished.add(source.key)
      continue
    }
    if (source.key === 'package' && !stream.includeVersionless) {
      // La nouvelle liste est décroissante et inclut les paquets sans
      // version. L’ancien numéro de page n’y désigne plus les mêmes lignes.
      stream.includeVersionless = true
      if (!firstScan) {
        stream.page = 1
        delete stream.advance
        delete stream.lastPageKey
        delete stream.scanHead
        stream.initialAt = context.now
        stream.packageUpgradeAt = context.now
      }
    }
    if (firstScan && (source.detail || source.key === 'environment' || LIVE_LISTS.has(source.key) ||
        UPDATED_LISTS.has(source.key) || source.key === 'commitNote')) stream.initialAt = context.now
    if (source.key === 'job' && !stream.jobClockFrom) {
      // Un ancien historique réduit a pu oublier une tâche déjà notifiée
      // d’après sa date de création. Ne pas la réannoncer en changeant de date.
      if (stream.floor) stream.legacyJobFloor = stream.floor
      stream.jobClockFrom = context.now
    }
    if (source.detail) {
      state.queues[source.key] ||= []
      stream.turn = (stream.turn || 0) + 1
    }
    // Les versions antérieures conservaient le numéro de page et les dates
    // individuelles. Reconstituer la tête sans perdre leur progression.
    else if (UPDATED_LISTS.has(source.key) && stream.page > 1 && stream.scanHead == null) {
      stream.scanHead = Object.values(stream.seen).reduce((max, entry) => entry.at > max ? entry.at : max, '')
    }
  }

  // Un quart du budget au plus finance les lectures supplémentaires.
  // Lorsque la CI a déjà son créneau, laisser deux lectures aux autres
  // longues files afin que les revues progressent malgré les inventaires.
  let idle = 0
  // Quand toutes les familles ne tiennent pas dans le budget, réserver une
  // lecture aux pipelines et à une tâche avant de reprendre le tour commun.
  // Le curseur des autres sources ne revient jamais à zéro pour cette priorité.
  const reservedSources = limit >= 9 && sources.length >= limit
    ? sources.filter(s => ['pipeline', 'child', 'job'].includes(s.key)) : []
  // Si le quota s'épuise pendant les lectures réservées, donner un appel
  // au tour commun avant de reprendre la CI à la source suivante. Un seul
  // appel après l'identification suffit ainsi à faire avancer les deux tours.
  const start = Math.max(0, reservedSources.findIndex(s => s.key === state.quotaResume?.ci))
  const priority = [...reservedSources.slice(start), ...reservedSources.slice(0, start)]
  // Si les tâches et les revues sont en concurrence, réserver aussi une
  // lecture aux longues files de détail du tour commun. Les créneaux
  // supplémentaires restent soumis au plafond partagé, même après le
  // contrôle du compte qui peut ramener le budget de douze à onze appels.
  if (reservedSources.length) {
    const backlogs = sources.filter(s => s.detail && !reservedSources.includes(s) && state.queues[s.key].length >= limit)
    if (backlogs.length) {
      const turn = state.streams[backlogs[0].key].turn - 1
      priority.push(backlogs[turn % backlogs.length])
    }
  }
  // Un résumé indivisible exige toutes ses autorisations au même tour.
  // Les vérifier avant la CI quand il est dû. Sans créneau CI, réserver
  // aussi la relecture des sources affichées dans le panneau.
  const proofs = state.resumeRotation ? [] : sources.filter(source => privateSource(source.key) &&
    (digestTypes.includes(source.key) || (!reservedSources.length && pendingTypes.includes(source.key))))
  proofs.sort((a, b) => Number(digestTypes.includes(b.key)) - Number(digestTypes.includes(a.key)))
  if (reservedSources.length) {
    const issue = sources.find(s => s.key === 'issue')
    if (issue && !state.quotaResume) priority.push(issue)
    for (const source of sources) {
      if (privateSource(source.key) && pendingTypes.includes(source.key) && !proofs.includes(source)) priority.push(source)
    }
  }
  let commonFirst = priority.length > 0 && state.quotaResume?.common
  const replies = new Map()
  async function readSource(key, path, reserved, proof) {
    const reply = await get(path)
    replies.set(key, reply.error || reply.status)
    // Si les preuves ont consommé le dernier appel, reprendre exactement
    // le tour CI ou commun interrompu au prochain appel de contenu.
    // La seule identification du projet ne fait pas avancer la rotation.
    if (proof) {
      if (result.retryAfterSec || result.requests >= limit) state.resumeRotation = true
      return reply
    }
    delete state.resumeRotation
    if (result.retryAfterSec && reserved) {
      // Après une lecture prioritaire hors CI, repartir du premier pipeline.
      const next = reservedSources[(reservedSources.indexOf(reserved) + 1) % reservedSources.length]
      state.quotaResume = { ci: next.key, common: true }
    } else if (result.retryAfterSec && commonFirst) {
      state.quotaResume = { ci: priority[0].key }
    } else delete state.quotaResume
    commonFirst = false
    return reply
  }
  function extraLimit(key, reserved) {
    if (reserved && sources.some(s => s.detail && s.key !== key && state.queues[s.key].length >= limit)) return 1
    if (!reserved && reservedSources.length) return 2
    return state.queues[key].length >= PAGE_SIZE ? 2 : 1
  }
  const served = new Set()
  while (result.requests < limit && !result.retryAfterSec && idle < sources.length) {
    const proof = proofs.shift()
    const reserved = !proof && !commonFirst ? priority.shift() : null
    const source = proof || reserved || sources[state.next % sources.length]
    if (!proof && !reserved) {
      state.next = (state.next + 1) % sources.length
      if (served.delete(source.key) || (commonFirst && reservedSources.includes(source))) { idle++; continue }
    }
    const { key, route, detail } = source
    const stream = state.streams[key]
    if (key === 'compare') {
      if (finished.has(key) || !state.comparisons?.length) { idle++; continue }
      idle = 0
      const event = state.comparisons[0]
      const route = comparisonRoute(event)
      if (!route || event.provider !== provider || event.host !== instance || event.projectId !== projectId || event.repo !== repo) {
        throw new Error('Cible de comparaison incohérente.')
      }
      const reply = await readSource(key, base + '/' + route, reserved)
      const paths = !reply.error && comparisonPaths(reply.data, event)
      if (!paths) {
        errors.set(key, reply.error || 'liste incomplète')
        finished.add(key)
        if (result.retryAfterSec) continue
        if (reply.error && ![401, 403, 404, 422].includes(reply.error) && (event.retries || 0) < 2) {
          event.retries = (event.retries || 0) + 1
          continue
        }
        result.comparisonLost = true
      } else event.paths = paths
      state.comparisons.shift()
      delete event.retries
      result.events.push(event)
      continue
    }
    if (finished.has(key) || (detail && !state.queues[key].length)) { idle++; continue }
    if (reserved) served.add(key)
    const parent = detail ? nextDetail(stream, state.queues[key]) : null
    idle = 0
    if (detail && (commitDetail(key) ? !fullSha(parent.id)
      : !numericId(parent.id) || (parent.attempt && !numericId(parent.attempt)))) {
      errors.set(key, 'référence invalide')
      finished.add(key)
      continue
    }
    const path = detail ? route(parent) : route
    const cursor = parent || stream
    function invalidateScan() {
      restartAccessScan(key, stream, parent)
      onAccessReset?.(key, parent)
    }
    // Un ancien curseur ou un lot abandonné peut avoir conservé la page
    // suivante malgré le refus. Une reprise en cours survit aux quotas.
    if (state.refusals?.[key]?.[refusalKey(parent)] && !cursor.rechecking) restartAccessScan(key, stream, parent)
    const continuation = privateSource(key) ? privateContinuation(key, stream) : ''
    const pending = Number.isSafeInteger(cursor.page) && cursor.page > 0 ? cursor.page : 1
    // Relire aussi les contrôles récents d’un même commit lorsque la suite de
    // sa liste échoue. L’alternance persiste même avec un appel disponible.
    const liveDetail = commitDetail(key) || key === 'deploymentStatus'
    const refresh = pending > 1 && !cursor.advance && (liveDetail
      ? cursor.headTurn !== stream.turn
      : !detail && (stream.scanHead || LIVE_LISTS.has(key)) && !headsRead.has(key))
    const page = refresh ? 1 : pending
    // L'alternance survit à un quota, y compris si la tête n'a pas pu être lue.
    if (refresh) cursor.advance = true
    if (liveDetail && page === 1) cursor.headTurn = stream.turn
    if (page > 1) delete cursor.advance
    const tail = cursorSource(key) ? (page > 1 ? continuation : '') : '&page=' + page
    const query = key === 'approvals' || key === 'attempt' ? '' : (path.includes('?') ? '&' : '?') + 'per_page=' + PAGE_SIZE + tail
    const response = await readSource(key, base + '/' + path + query, reserved, proof)
    if (response.error) {
      const quota = result.retryAfterSec && [403, 429].includes(response.error)
      errors.set(key, quota ? 'Quota temporairement épuisé (HTTP ' + response.error + ')' : response.error)
      if (privateSource(key)) stream.readable = false
      if (ticketAndReviewLists.includes(key) && [401, 403, 404, 410, 429].includes(response.error)) stream.readable = false
      // Une liste introuvable peut être masquée par les droits. En revanche,
      // la disparition d'un seul parent ne condamne pas les autres détails.
      if (response.error === 401 || (response.error === 403 && !result.retryAfterSec) ||
          !detail && [404, 410].includes(response.error)) {
        recordRefusal(state, key, parent, response.error)
        invalidateScan()
      } else if (!quota && (privateSource(key) || cursor.rechecking)) {
        invalidateScan()
      } else {
        if (commentList(key)) restartComments(stream, parent)
        if (inventorySource(key)) resetInventory(stream)
      }
      if (gl && ['issue', 'pull'].includes(key)) resetAbsences(state.streams[key + 'Note'])
      if (detail && !result.retryAfterSec) {
        parent.retry = true
        state.queues[key].push(state.queues[key].shift())
      }
      finished.add(key)
      continue
    }
    try {
      const { data } = response
      if (key === 'attempt') {
        checkAttempt(parent, data)
        applyPage({ key: 'pipeline' }, [data], null, context, false, parent)
        restoreAccess(state, key, parent)
        state.queues.attempt.shift()
        if (++parent.attempt < parent.latest.event.attempt) state.queues.attempt.push(parent)
        continue
      }
      const rows = key === 'approvals' ? [data] : source.field ? data?.[source.field] : data
      // GitLab peut retourner le wiki entier, y compris au-delà de 100 pages.
      // Seuls les en-têtes explicites demandent alors une lecture supplémentaire.
      if (!Array.isArray(rows) || key !== 'wiki' && rows.length > PAGE_SIZE) throw new Error('Page inattendue')
      const responsePage = header(response.headers, 'x-page')
      if (!cursorSource(key) && responsePage != null && responsePage !== '' && Number(responsePage) !== page) {
        throw new Error('Numéro de page incohérent.')
      }
      const window = updatedWindow(source, rows, context)
      const references = key === 'branch' || key === 'tag'
      if (gl && references) referenceTotals(stream, header(response.headers, 'x-total'), header(response.headers, 'x-total-pages'))
      const total = references ? stream.total : inventorySource(key) ? header(response.headers, 'x-total')
        : key === 'environment' ? (gl ? header(response.headers, 'x-total') : data.total_count) : null
      const exactEnd = total != null && total !== '' && !header(response.headers, 'link') &&
        !header(response.headers, 'x-next-page') && Number(total) === (stream.staged?.length || 0) + rows.length
      const useTotals = references && (stream.total != null || stream.totalPages != null) ||
        key === 'wiki' || inventorySource(key) && (header(response.headers, 'x-total-pages') ||
        total != null || stream.total != null)
      const nextCursor = cursorSource(key) && privateCursor(key, header(response.headers, 'link'), state,
        page > 1 ? cursor.nextCursor : null)
      if (cursorSource(key) && !nextCursor && (header(response.headers, 'x-next-page') ||
          rows.length === PAGE_SIZE && !header(response.headers, 'link') && header(response.headers, 'x-next-page') == null)) {
        throw new Error('Suite du relevé sans curseur vérifiable.')
      }
      // Une date ancienne ne garantit pas la lisibilité des pages suivantes.
      const reachedHistory = !cursor.rechecking && window?.incremental && stream.watermark && window.last < stream.watermark
      let ciPage
      if (['pipeline', 'child', 'job', 'checkRun'].includes(key)) {
        try {
          ciPage = ciContinuation(cursor, response.headers, page, rows.length,
            gl ? header(response.headers, 'x-total') : data.total_count, refresh)
        } catch (error) {
          // Réexaminer la tête si la liste a rétréci. La page 1 seule ne
          // doit pas libérer un rétablissement retenu sur le tour précédent.
          cursor.page = 1
          cursor.ciInterrupted = true
          delete cursor.ciTotals
          delete cursor.lastPageKey
          delete cursor.advance
          throw error
        }
      }
      let more = ciPage != null ? ciPage : cursorSource(key) ? Boolean(nextCursor) : useTotals
        ? moreInventoryPages(response.headers, page, total ?? stream.total, (stream.staged?.length || 0) + rows.length,
          references ? stream.totalPages : undefined)
        : !exactEnd && nextPage(response.headers, page, rows.length) && !reachedHistory
      const names = references || key === 'branchProtection' || key === 'tagProtection'
      const pageKey = (more || cursor.rechecking || (page > 1 && privateSource(key))) && !refresh
        ? digest(rows.map(row => names ? row?.name : key === 'wiki' ? row?.slug : row?.id ?? row?.number ?? row?.tag_name)) : null
      if (cursor.rechecking && !refresh) {
        more = checkAccessPage(cursor, response.headers, page, rows.length, more, pageKey, cursorSource(key))
      }
      if (more && !rows.length) throw new Error('Page vide avec suite')
      if (pageKey && pending > 1 && cursor.lastPageKey === pageKey) throw new Error('Page répétée')
      if (inventorySource(key)) {
        const inventory = key === 'member' ? memberPage : key === 'wiki' ? wikiPage : protectionPage
        result.events.push(...inventory(stream, rows, page, more, total, context, key))
      } else if (key === 'environment') {
        result.events.push(...environmentPage(stream, rows, page, more, total, context))
      } else if (references) {
        const schedule = checks && key === 'branch' && !more
        const before = schedule && new Set((stream.heads || []).map(([, sha]) => sha))
        const changes = referencePage(stream, key, rows, page, more, context)
        if (schedule) enqueueCommitChecks(stream, state, comparisonRule, before)
        if (!selected.includes('git')) changes.length = 0
        for (const event of changes) event.correlationKey = repositoryCorrelationKey(event)
        result.events.push(...(compare ? queueComparisons(state, changes) : changes))
      } else {
        if (commentList(key) && page === 1 && !refresh) {
          cursor.readingNotes = true
          delete cursor.repeatedNote
          delete cursor.incompleteNotes
        }
        if (gl && commentList(key)) {
          const supplied = header(response.headers, 'x-total')
          if (supplied != null && supplied !== '') {
            const count = (page - 1) * PAGE_SIZE + rows.length
            if (more ? Number(supplied) <= count : Number(supplied) !== count) {
              throw new Error('Liste de notes incomplète.')
            }
          }
        }
        // La première tête distingue le stock des arrivées pendant une
        // reprise. Une relecture après refus peut avancer scanHead dès la
        // page 1, avant que les nouveautés de la page 2 soient consommées.
        if ((key === 'issue' || key === 'pull') && !stream.ready && !stream.initialHead && more) {
          stream.initialHead = stream.scanHead || window?.first
        }
        // GitHub sert les commentaires de commit par création croissante.
        // La date de la première ligne ne fournit donc aucune borne haute.
        if (key === 'commitNote' && !stream.ready && stream.initialAt &&
            (more || stream.initialAt !== context.now)) stream.noteStart = stream.initialAt
        if ((key === 'issueNote' || key === 'pullNote') && more &&
            (parent ? parent.initial : !stream.ready) && !cursor.noteStart) {
          // Garder la référence de départ même après une reprise en page 1.
          // Sur GitHub, seule une liste triée par mise à jour fournit une
          // tête fiable. Les commentaires de commit sont triés par création.
          const first = parent ? stream.initialAt : stream.scanHead || window?.first
          if (first) cursor.noteStart = first
        }
        // Une relecture de tête ne déplace pas la frontière de pagination.
        // Après un refus, la nouvelle page 1 appartient à la même passe.
        const track = ticketAndReviewLists.includes(key) && !refresh
        const edge = track && window && stream.ticketEdge
        let nextEdge
        if (track && more && window && (page === 1 || edge)) {
          const after = edge ? edge.after : Object.values(stream.seen).reduce((max, row) =>
            row.ordinal > max ? row.ordinal : max, stream.floor || '')
          // Pour des dates identiques, seule une position strictement plus
          // basse que toutes les précédentes prouve une nouvelle ligne.
          const before = rows.reduce((min, row) => {
            const position = timestamp(row.updated_at) + '|' + text(row.id, 500).padStart(20, '0')
            return !min || position < min ? position : min
          }, edge?.before)
          nextEdge = { after, before }
        }
        applyPage(source, rows, parent, context, refresh, undefined, edge)
        if (nextEdge) stream.ticketEdge = nextEdge
        else if (track) delete stream.ticketEdge
        if (key === 'event' && context.invalidWiki) errors.set(key, 'livraison du wiki invalide')
        if (commentList(key) && !more && !refresh) {
          if (cursor.repeatedNote) {
            cursor.incompleteNotes = true
            delete cursor.repeatedNote
            errors.set(key, 'pagination instable, absences non vérifiées')
          }
          finishComments(stream, parent, key, context, digest, repositoryCorrelationKey)
        }
      }
      // La relecture de tête ne confirme pas le retour des droits sur
      // une page de fond. Attendre la fin valide de la liste refusée.
      if (!more && !refresh && !errors.has(key)) {
        delete cursor.ciInterrupted
        restoreAccess(state, key, parent)
        delete cursor.rechecking
        delete cursor.accessScan
      }
      if (ticketAndReviewLists.includes(key) || privateSource(key)) stream.readable = !stream.rechecking
      if (!refresh && cursorSource(key)) {
        if (nextCursor) cursor.nextCursor = nextCursor
        else delete cursor.nextCursor
      }
      if (!detail && page === 1) headsRead.add(key)
      if (refresh) continue
      if (!detail && page === 1) stream.scanHead = window?.first || ''
      if (more && pageKey) cursor.lastPageKey = pageKey
      else delete cursor.lastPageKey
      if (more) cursor.page = page + 1
      else if (detail && parent.reload) {
        delete parent.reload
        delete parent.unfinished
        parent.page = 1
        parent.urgent = true
        state.queues[key].push(state.queues[key].shift())
      } else if (detail) {
        const id = detailKey(parent.id, parent.attempt)
        stream.checked ||= {}
        delete stream.checked[id]
        stream.checked[id] = { turn: stream.turn, ...(parent.unfinished ? { unfinished: true } : {}),
          ...(parent.noteStart ? { noteStart: parent.noteStart } : {}) }
        state.queues[key].shift()
      } else {
        const reconcile = !stream.ready && page > 1 && stream.scanHead
        // Après une rafale, ne pas arrêter la prochaine lecture à la
        // nouvelle tête avant d’avoir revisité les frontières de pages.
        // Une seule date suffit, même si une seconde rafale arrive entre-temps.
        const verify = key === 'issue' && stream.ready && page > 1 && stream.scanHead &&
          !(gl && selected.includes('comments'))
        if (verify) {
          if (stream.recheck) stream.watermark = stream.recheck
          if (!stream.watermark || stream.scanHead > stream.watermark) stream.recheck = stream.scanHead
          else delete stream.recheck
        } else {
          if (stream.scanHead) stream.watermark = stream.scanHead
          delete stream.recheck
        }
        delete stream.scanHead
        delete stream.initialHead
        stream.page = 1
        stream.ready = true
        if (key === 'package') delete stream.packageUpgradeAt
        // La première passe silencieuse peut s'étaler sur plusieurs minutes.
        // Contrôler immédiatement les nouveautés si le budget le permet.
        if (!reconcile) finished.add(key)
      }
      if (detail && state.queues[key].length >= limit && result.requests < limit && !result.retryAfterSec &&
          extraReads.length < Math.floor(limit / 4) &&
          extraReads.filter(source => source === key).length < extraLimit(key, reserved)) {
        extraReads.push(key)
        if (reserved) priority.unshift(source)
        else state.next = (state.next + sources.length - 1) % sources.length
      }
    } catch {
      if (privateSource(key) || cursor.rechecking) invalidateScan()
      else discardPartialPage(key, stream, parent)
      const limitError = isProtection(key) ? 'limite des protections atteinte'
        : key === 'wiki' ? 'limite des pages du wiki atteinte'
        : key === 'member' ? 'limite des membres atteinte'
        : key === 'environment' ? 'limite des environnements atteinte' : 'limite des références atteinte'
      if (ticketAndReviewLists.includes(key)) stream.readable = false
      errors.set(key, stream.overflow ? limitError : 'réponse invalide')
      if (detail) {
        parent.retry = true
        state.queues[key].push(state.queues[key].shift())
      }
      finished.add(key)
    }
  }
  const selectedSources = new Set(sources.map(source => source.key))
  for (const { key, detail } of sources) {
    if (!detail) continue
    const parents = detailParents[key].filter(parent => selectedSources.has(parent))
    const completed = parents.filter(parent => finished.has(parent) && !errors.has(parent))
    const failed = parents.filter(parent => errors.has(parent))
    finishDetails(state.streams[key], state.queues[key], completed, parents.length, failed)
  }
  if (selected.includes('ci') && state.streams.job) linkFailedJobs(result.events, state.streams.job.seen, safeUrl)
  for (const event of result.events) {
    const iid = mergeRequestNumber(event)
    if (iid) {
      // Priorité aux flux surveillés. Une seule lecture complémentaire par
      // MR et par sondage, uniquement si le budget le permet encore.
      if (!context.mergeRequests.has(iid) && result.requests < limit && !result.retryAfterSec) {
        const response = await get(base + '/merge_requests/' + iid)
        context.mergeRequests.set(iid, response.data)
      }
      matchMergeRequest(event, context.mergeRequests.get(iid))
    }
  }
  if (context.approvalReads.size) result.approvalReads = [...context.approvalReads.values()]
  result.events.sort((a, b) => a.at.localeCompare(b.at))
  const reports = sourceReports(sources, state, errors, replies, finished, result.retryAfterSec, hookPackages, visibleSettings)
  const coverage = coverageFor(selected, sources, state, errors, finished, result.retryAfterSec, hookPackages, visibleSettings)
  // L’hôte vérifie ensuite la lecture du relais et signale tout retard ou refus.
  const relay = typeof hasRelay === 'function' ? hasRelay(projectId) : hasRelay
  checkSelectedTypes(gl, comparisonRule?.types, reports, coverage, relay === true)
  if (context.pipelineAliases.length) result.pipelineAliases = context.pipelineAliases
  return { ...result, state, identityVerified: true, sources: reports, coverage }
}
