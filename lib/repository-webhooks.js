// Relais privé autonome. Aucune route n'est enregistrée sur le serveur de DSH.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  closeSync, fsyncSync, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync,
  rmdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { privateKind, restrictedActivity, unsafeRelayEvent, unverifiedGitlabTicket } from './repository-private.js'
import { githubSettings } from './repository-settings.js'
import { memberLogin } from './repository-members.js'
import { socialFields } from './repository-social.js'
import { protectionHook } from './repository-protections.js'
import { githubWiki, gitlabWiki } from './repository-wiki.js'
import { conflictChanged, contributionDetails, contributionDetailsChanged, normalizeRepositoryHook,
  REPOSITORY_EVENT_FAMILIES, individualApproval, repositorySeries, restrictedGitlabNote } from './repository-events.js'

const MAX_BATCH = 25
const MAX_EVENTS = 5000
const validGeneration = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
export const MAX_HOOK_BYTES = 1024 * 1024
const hash = value => createHash('sha256').update(value).digest('hex')
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  timingSafeEqual(Buffer.from(hash(a), 'hex'), Buffer.from(hash(b), 'hex'))
const safeId = id => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(id)
const nativeId = id => typeof id === 'string' ? /^[1-9]\d{0,19}$/.test(id) : Number.isSafeInteger(id) && id > 0

function identify({ provider, host, repo, projectId }) {
  const instance = String(host || (provider === 'github' ? 'github.com' : 'gitlab.com')).toLowerCase()
  if (!['github', 'gitlab'].includes(provider) || !/^[a-z0-9.-]+(:\d+)?$/.test(instance) ||
      !/^[1-9]\d*$/.test(String(projectId)) || typeof repo !== 'string' ||
      !repo.includes('/') || repo.split('/').some(s => !/^[a-zA-Z0-9_.-]+$/.test(s) || s === '.' || s === '..')) {
    throw new TypeError('Cible du relais invalide.')
  }
  return { provider, host: instance, repo, projectId: String(projectId) }
}

function sameTarget(expected, actual) {
  return Object.entries(expected).every(([key, value]) => actual?.[key] === value)
}

function matchesProject(data, target) {
  const gitlab = target.provider === 'gitlab'
  const project = gitlab ? data.project : data.repository
  if (gitlab && data.project_id != null && String(data.project_id) !== target.projectId) return false
  if (gitlab && data.object_kind === 'build') {
    // Le format Job Hook historique fournit project_id et repository, sans
    // objet project. Ne jamais se contenter du nom affiché ou du numéro seul.
    if (String(data.project_id ?? project?.id) !== target.projectId) return false
    const addresses = [data.repository?.homepage, data.repository?.git_http_url].filter(Boolean)
    if (!addresses.length && data.repository?.url) addresses.push(data.repository.url)
    if (addresses.length && !addresses.every(address => {
      try {
        const url = new URL(address)
        const path = url.pathname.replace(/\/$/, '')
        return url.protocol === 'https:' && url.host === target.host && !url.username && !url.password &&
          !url.search && !url.hash && (path === '/' + target.repo || path === '/' + target.repo + '.git')
      } catch { return false }
    })) return false
    if (!project) return addresses.length > 0
  }
  const path = gitlab ? project?.path_with_namespace : project?.full_name
  if (String(project?.id) !== target.projectId || path !== target.repo) return false
  try {
    const url = new URL(gitlab ? project.web_url : project.html_url)
    return url.protocol === 'https:' && url.host === target.host && !url.username && !url.password
  } catch {
    return false
  }
}

function verify(target, secret, headers, raw, now) {
  if (target.provider === 'github') {
    const signature = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex')
    return equal(headers['x-hub-signature-256'], signature) && headers['x-github-delivery']
  }
  if (secret.startsWith('whsec_')) {
    const id = headers['webhook-id']
    const at = headers['webhook-timestamp']
    if (!safeId(id) || !/^\d+$/.test(at) || Math.abs(now / 1000 - Number(at)) > 300) return false
    const key = Buffer.from(secret.slice(6), 'base64')
    const signature = 'v1,' + createHmac('sha256', key).update(id + '.' + at + '.').update(raw).digest('base64')
    return String(headers['webhook-signature'] || '').split(' ').some(item => equal(item, signature)) && id
  }
  if (!equal(headers['x-gitlab-token'], secret)) return false
  return headers['webhook-id'] || headers['idempotency-key'] || headers['x-gitlab-event-uuid']
}

function mapAction(action) {
  return ({ open: 'created', opened: 'created', update: 'edited', reopen: 'reopened', close: 'closed',
    merge: 'merged', delete: 'deleted', create: 'created', unresolved: 'reopened' })[action] || action
}

const activities = new Map([
  ['feature_flag', 'Paramètre de fonctionnalité'],
  ['access_token', 'Expiration d’un jeton d’accès'],
  ['deploy_token', 'Expiration d’un jeton de déploiement'],
  ['deploy_key', 'Clé de déploiement'],
  ['repository_ruleset', 'Règles du dépôt'],
  ['public', 'Dépôt rendu public'],
  ['team_add', 'Équipe ajoutée'],
  ['repository', 'Dépôt'],
  ['member', 'Membre du projet'],
  ['star', 'Étoile du dépôt'],
  ['watch', 'Suivi du dépôt'],
  ['gollum', 'Page du wiki'],
  ['wiki_page', 'Page du wiki'],
  ['fork', 'Copie du dépôt'],
  ['branch_protection_rule', 'Règle de protection de branche'],
  ['branch_protection_configuration', 'Configuration de la protection de branche'],
  ['emoji', 'Réaction'],
])

function activityItem(kind, delivery, action) {
  const title = activities.get(kind)
  return title ? { key: 'event', row: { id: delivery, type: kind, target_title: title }, action } : null
}

// Le dépôt et sa forge ont déjà été vérifiés. Ces livraisons peuvent
// contenir des URL de rappel, des noms de propriétés ou une carte privée.
// Ne prendre que des libellés locaux et des actions connues.
const githubChanges = new Map([
  ['custom_property_values', ['Propriétés du dépôt', ['updated']]],
  ['meta', ['Webhook du dépôt supprimé', ['deleted']]],
  ['project', ['Tableau du projet', ['closed', 'created', 'deleted', 'edited', 'reopened']]],
  ['project_card', ['Carte du tableau', ['converted', 'created', 'deleted', 'edited', 'moved']]],
  ['project_column', ['Colonne du tableau', ['created', 'deleted', 'edited', 'moved']]],
])
const imports = new Map([['success', 'Import du dépôt réussi'], ['cancelled', 'Import du dépôt annulé'],
  ['failure', 'Import du dépôt échoué']])
const pages = new Map([['built', 'success'], ['errored', 'failed'], ['building', 'running'],
  ['queued', 'queued'], ['pending', 'pending']])

function githubChange(kind, data, delivery) {
  if (kind === 'page_build') {
    const build = data.build
    const status = pages.get(build?.status)
    if (!status || !nativeId(data.id)) return null
    return { key: 'check', parent: { channel: kind }, row: { id: data.id, name: 'Construction GitHub Pages',
      status, head_sha: build.commit, created_at: build.created_at, updated_at: build.updated_at } }
  }
  const [label, actions] = githubChanges.get(kind) || []
  const importing = kind === 'repository_import'
  const title = importing ? imports.get(data.status) : actions?.includes(data.action) && label
  if (!title) return null
  return { key: 'event', action: importing ? data.status : data.action,
    row: { id: delivery, type: kind, target_title: title } }
}

function pushItem(data, id) {
  const tag = String(data.ref || '').startsWith('refs/tags/')
  const deleted = data.deleted || /^0+$/.test(data.after)
  const created = data.created || /^0+$/.test(data.before)
  const paths = (data.commits || []).flatMap(commit =>
    [...(commit.added || []), ...(commit.removed || []), ...(commit.modified || [])])
  return {
    key: 'event', paths, row: { id, type: deleted ? 'DeleteEvent' : created ? 'CreateEvent' : 'PushEvent',
      payload: { ref: data.ref, head: data.after, ref_type: tag ? 'tag' : 'branch' } },
  }
}

// Une discussion et une réponse ont deux espaces d’identifiants. Le numéro
// public est celui du sujet, y compris si le commentaire vient d’être supprimé.
function githubDiscussion(kind, { action, discussion, comment }, target) {
  if (!nativeId(discussion?.id) || !nativeId(discussion.number) || !Number.isSafeInteger(Number(discussion.number))) return null
  const path = '/discussions/' + discussion.number
  const origin = 'https://' + target.host
  const organization = origin + '/orgs/' + target.repo.split('/')[0] + path
  const url = discussion.html_url === organization ? organization : origin + '/' + target.repo + path
  const parent = { id: discussion.number, url }
  if (kind === 'discussion') return { key: 'discussion', row: { ...discussion, html_url: url }, parent, action }
  if (!nativeId(comment?.id) || (comment.discussion_id != null && String(comment.discussion_id) !== String(discussion.id))) return null
  return { key: 'discussionNote', row: { ...comment, html_url: url + '#discussioncomment-' + comment.id }, parent, action }
}

function githubThread({ action, thread, pull_request: request, updated_at }, target) {
  // Le fil GitHub expose normalement node_id, et non un numéro REST.
  const id = thread?.node_id ?? thread?.id
  if (!nativeId(request?.number) || !Number.isSafeInteger(Number(request.number)) ||
      !(nativeId(id) || (typeof id === 'string' && /^[A-Za-z0-9._:+/=-]{1,200}$/.test(id))) ||
      !['resolved', 'unresolved'].includes(action)) return null
  const first = thread.comments?.[0]?.id
  const url = 'https://' + target.host + '/' + target.repo + '/pull/' + request.number +
    (nativeId(first) ? '#discussion_r' + first : '')
  // Ne pas importer le contenu ni les mentions des commentaires du fil.
  return { key: 'reviewThread', action: mapAction(action), parent: { id: request.number },
    row: { id, is_resolved: action === 'resolved', html_url: url, updated_at: updated_at || thread.updated_at } }
}

// Le sens du lien détermine le seul ticket dont ce dépôt peut prouver
// l’identité. Ne jamais se rabattre sur le ticket associé, même sans détail.
const issueRelations = new Map([
  ['blocked_by', ['issue_dependencies', 'blocked_issue', 'blocking_issue',
    'Le ticket est bloqué par un autre', 'Le ticket n’est plus bloqué par ce lien']],
  ['blocking', ['issue_dependencies', 'blocking_issue', 'blocked_issue',
    'Le ticket bloque un autre ticket', 'Ce lien de blocage a été retiré']],
  ['relates_to', ['issue_relates_to', 'issue', 'related_issue',
    'Lien vers un autre ticket ajouté', 'Lien vers un autre ticket retiré']],
  ['parent_issue', ['sub_issues', 'sub_issue', 'parent_issue', 'Ticket parent ajouté', 'Ticket parent retiré']],
  ['sub_issue', ['sub_issues', 'parent_issue', 'sub_issue', 'Sous-ticket ajouté', 'Sous-ticket retiré']],
])

function githubIssueLink(kind, data, target) {
  const action = data.action
  const match = typeof action === 'string' && /^([a-z_]+)_(added|removed)$/.exec(action)
  const relation = match && issueRelations.get(match[1])
  if (!relation || relation[0] !== kind) return null
  const [, local, other, added, removed] = relation
  const ticket = data[local]
  const localId = data[local + '_id'] ?? ticket?.id
  const number = ticket?.number == null ? undefined : Number(ticket.number)
  if ((ticket != null && (typeof ticket !== 'object' || Array.isArray(ticket) || ticket.pull_request || restrictedActivity(ticket))) ||
      (localId != null && !nativeId(localId)) ||
      (ticket?.id != null && (!nativeId(ticket.id) || String(ticket.id) !== String(localId))) ||
      (number != null && (!nativeId(ticket.number) || !Number.isSafeInteger(number)))) return null

  // Ne faire confiance à aucune URL fournie. Si des indices explicites
  // contredisent la cible signée, refuser la livraison entière.
  const root = 'https://' + target.host + '/' + target.repo
  const api = (target.host === 'github.com' ? 'https://api.github.com' : 'https://' + target.host + '/api/v3') +
    '/repos/' + target.repo
  const agrees = (value, expected) => value == null ||
    (typeof value === 'string' && value.toLowerCase() === expected.toLowerCase())
  const sameId = value => value == null || (nativeId(value) && String(value) === target.projectId)
  for (const project of [ticket?.repository, data[local + '_repo']]) {
    if (project != null && (typeof project !== 'object' || Array.isArray(project) || !sameId(project.id) ||
        !agrees(project.full_name, target.repo) || !agrees(project.html_url, root) || !agrees(project.url, api))) return null
  }
  if (!sameId(ticket?.repository_id) || !agrees(ticket?.repository_url, api) ||
      (number && (!agrees(ticket.html_url, root + '/issues/' + number) || !agrees(ticket.url, api + '/issues/' + number)))) return null

  const title = match[2] === 'added' ? added : removed
  return { key: 'issueLink', peer: data[other + '_id'] ?? data[other]?.id, row: {
    ...target, family: 'issues', type: 'issue', action, source: 'webhook',
    // La série est distincte du ticket et de son état. Un ajout après un
    // retrait est un nouveau signal, même si les corps sont identiques.
    channel: match[1], resourceId: localId != null ? String(localId) : number ? 'numero-' + number : 'sans-detail',
    ...(number && { number }), url: root + '/issues' + (number ? '/' + number : ''),
    title: number ? title + ' · ticket nº ' + number : title,
    actor: data.sender?.login == null ? '' : memberLogin(data.sender.login), bot: data.sender?.type === 'Bot',
  } }
}

function githubLinkEvent({ row, peer }, delivery, receivedAt, secret) {
  // Deux liens du même ticket peuvent évoluer indépendamment. Seul un
  // repère opaque propre au projet entre dans le journal. Entre dépôts,
  // GitHub peut omettre complètement le second identifiant.
  const scope = [row.host, row.projectId, 'issueLink']
  const channel = createHmac('sha256', secret).update(JSON.stringify([
    ...scope, row.channel, row.resourceId, nativeId(peer) ? String(peer) : null,
  ])).digest('hex')
  const id = hash(JSON.stringify([...scope, delivery]))
  return { ...row, channel, id, correlationKey: hash(JSON.stringify([id, row.action, channel])), at: receivedAt, receivedAt }
}

function githubItem(kind, data, delivery, target) {
  if (githubChanges.has(kind) || kind === 'page_build' || kind === 'repository_import') {
    return githubChange(kind, data, delivery)
  }
  const { action } = data
  switch (kind) {
    case 'fork':
    case 'star':
    case 'watch': return { ...activityItem(kind, delivery, action), social: socialFields(target, kind, data, data.sender) }
    case 'branch_protection_rule': return Object.hasOwn(data, 'rule')
      ? { key: 'branchProtection', row: data.rule, action } : activityItem(kind, delivery, action)
    case 'repository_ruleset': return Object.hasOwn(data, 'repository_ruleset')
      ? { key: 'ruleset', row: data.repository_ruleset, action } : activityItem(kind, delivery, action)
    case 'gollum': return Object.hasOwn(data, 'pages')
      ? { key: 'wiki', row: data.pages } : activityItem(kind, delivery, action)
    case 'workflow_run': return { key: 'pipeline', row: data.workflow_run }
    case 'workflow_job': return { key: 'job', row: data.workflow_job,
      parent: { id: String(data.workflow_job.run_id), workflow: data.workflow_job.workflow_name } }
    case 'member': return { key: 'member', row: { member: data.member, action, permission: data.changes?.permission?.to }, action }
    case 'issue_dependencies':
    case 'issue_relates_to':
    case 'sub_issues': return githubIssueLink(kind, data, target)
    case 'issues': return { key: 'issue', row: data.issue, action: mapAction(action) }
    case 'pull_request': return { key: 'pull', row: data.pull_request,
      action: data.pull_request.merged ? 'merged' : mapAction(action) }
    case 'pull_request_review': return { key: 'review', row: data.review,
      parent: { id: data.pull_request.number, pull: data.pull_request },
      action: action === 'edited' || action === 'dismissed' ? action : undefined }
    case 'pull_request_review_thread': return githubThread(data, target)
    case 'milestone':
    case 'label': return { key: kind, row: data[kind], action }
    case 'issue_comment': return { key: 'issueNote', row: data.comment, parent: { id: data.issue.number }, action }
    case 'pull_request_review_comment': return { key: 'pullNote', row: data.comment, parent: { id: data.pull_request.number }, action }
    case 'commit_comment': return { key: 'commitNote', row: data.comment, action }
    case 'push': return pushItem(data, delivery)
    case 'create':
    case 'delete': return { key: 'event', row: { id: delivery, type: kind === 'create' ? 'CreateEvent' : 'DeleteEvent',
      payload: { ref: data.ref, ref_type: data.ref_type } } }
    case 'release': return { key: 'release', row: data.release, action }
    case 'registry_package':
    case 'package': return { key: 'package', row: data[kind], action }
    case 'deployment': return { key: 'deployment', row: data.deployment }
    case 'deployment_status': {
      const { deployment, deployment_status: status } = data
      if (!nativeId(deployment?.id) || !nativeId(status?.id) ||
          typeof status.state !== 'string' || !status.state.trim()) return null
      // Les deux liens doivent désigner le même déploiement. La normalisation
      // commune au sondage et au relais vérifie ensuite la cible de l’API.
      if (deployment.url != null && status.deployment_url != null && deployment.url !== status.deployment_url) return null
      return { key: 'deploymentStatus', action: status.state,
        row: { ...status, deployment_url: status.deployment_url ?? deployment.url },
        parent: { id: String(deployment.id), branch: deployment.ref, sha: deployment.sha, environment: deployment.environment } }
    }
    case 'check_run':
    case 'check_suite':
    case 'status': {
      // Un statut de commit est transmis à la racine du corps GitHub.
      const nested = data[kind]
      return { key: 'check', row: nested && typeof nested === 'object' ? nested : data, parent: { channel: kind } }
    }
    case 'discussion_comment':
    case 'discussion': return githubDiscussion(kind, data, target)
    default: return activityItem(kind, delivery, action)
  }
}

// La visibilité du projet et celle d’un ticket GitLab peuvent différer.
// Ne jamais déduire une autorisation d’un champ absent ou contradictoire.
function restrictedGitlabHook(data, headers) {
  if ([data.object_kind, data.event_type, headers['x-gitlab-event']].some(value =>
    typeof value === 'string' && /^confidential(?:_| |$)/i.test(value))) return true
  const row = data.object_attributes
  if (data.object_kind === 'note') {
    return [data, row, data.issue, data.merge_request, data.snippet, data.commit].some(restrictedGitlabNote)
  }
  if (!['issue', 'work_item'].includes(data.object_kind)) return false
  return row?.confidential !== false || data.changes?.confidential?.current === true ||
    [data, row, data.issue, data.work_item].some(item => restrictedActivity(item) || restrictedGitlabNote(item))
}

function gitlabItem(data, delivery) {
  const row = data.object_attributes
  const action = mapAction(row?.action)
  switch (data.object_kind) {
    case 'wiki_page': return row && Object.hasOwn(row, 'slug')
      ? { key: 'wiki', row } : activityItem(data.object_kind, delivery, action)
    case 'build': {
      // Dans cet événement commit.id porte le numéro de pipeline. Le SHA
      // de la révision se lit dans sha ou commit.sha.
      const pipeline = data.pipeline_id ?? data.commit?.id
      if (!nativeId(data.build_id) || !nativeId(pipeline) || !String(data.build_status || '').trim()) return null
      return {
        key: 'job', parent: { id: String(pipeline), workflow: 'pipeline' },
        row: {
          id: data.build_id, name: data.build_name, stage: data.build_stage, status: data.build_status,
          allow_failure: data.build_allow_failure, ref: data.ref, sha: data.sha || data.commit?.sha,
          updated_at: data.build_status_changed_at || data.build_status_changed_at_iso ||
            data.build_finished_at || data.build_finished_at_iso || data.build_started_at || data.build_started_at_iso ||
            data.build_created_at || data.build_created_at_iso,
        },
      }
    }
    case 'pipeline': return { key: 'pipeline', row: { ...row, web_url: row.url }, mergeRequest: data.merge_request }
    case 'milestone': return { key: 'milestone', row: { id: row.id, title: 'Jalon nº ' + (row.iid || row.id) },
      action: mapAction(row.action ?? data.action) }
    case 'work_item':
    case 'issue':
    case 'merge_request': return { key: data.object_kind === 'merge_request' ? 'pull' : 'issue',
      row: { ...row, web_url: row.url, sha: row.last_commit?.id || row.sha,
        labels: data.labels || row.labels, assignees: data.assignees || row.assignees,
        reviewers: data.reviewers ?? row.reviewers }, action }
    case 'note': {
      if (!nativeId(row?.id) || (row.project_id != null && String(row.project_id) !== String(data.project.id))) return null
      const key = row.noteable_type === 'MergeRequest' ? 'pullNote' : row.noteable_type === 'Commit' ? 'commitNote'
        : row.noteable_type === 'Snippet' ? 'snippetNote' : 'issueNote'
      const subject = key === 'pullNote' ? data.merge_request : key === 'issueNote' ? data.issue
        : key === 'snippetNote' ? data.snippet : data.commit
      if (subject?.id != null && row.noteable_id != null && String(row.noteable_id) !== String(subject.id)) return null
      const parent = { id: subject?.iid ?? row.noteable_iid }
      return { key, row: { ...row, web_url: row.url, body: row.note }, parent, action }
    }
    case 'push':
    case 'tag_push': return pushItem(data, delivery)
    case 'release': return { key: 'release', row: { ...data, id: data.id || data.tag, tag_name: data.tag }, action: mapAction(data.action) }
    case 'deployment': {
      if (!nativeId(data.deployment_id) || typeof data.status !== 'string' || !data.status.trim()) return null
      const approval = data.status === 'approved' || data.status === 'rejected'
      if (approval && data.approval?.status != null && data.approval.status !== data.status) return null
      // Une opération par API ou une tâche de déclenchement peut n’avoir
      // aucun lien de tâche. Ne jamais suivre une URL fournie par le corps.
      const deployable = data.deployable_url !== null && nativeId(data.deployable_id) ? { id: data.deployable_id } : null
      return { key: 'deployment', action: data.status,
        row: { id: data.deployment_id, status: data.status, ref: data.ref, sha: data.short_sha,
          environment: data.environment, updated_at: data.status_changed_at, deployable,
          user: approval ? data.approver : data.user } }
    }
    default: return activityItem(data.object_kind, delivery, action)
  }
}

// Un dossier non vide remplace le verrou anonyme. Le nom du témoin désigne
// une unique acquisition, y compris si plusieurs processus tentent la reprise.
// Le journal est local à un hôte et à un espace de PID commun.
const localOwner = () => 'relais-v1-' + hash(hostname()).slice(0, 24) + '-'

const temporaryJournal = (lock, owner) => lock + '.' + owner.slice(-32) + '.tmp'

function removeOwner(lock, owner) {
  // Un concurrent a pu enlever ce même témoin et acquérir le verrou entre
  // temps. Ne jamais retirer son témoin, ni supprimer un dossier non vide.
  if (owner) unlinkSync(join(lock, owner))
  try { rmdirSync(lock) } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
  }
}

function reclaimLock(lock, prefix) {
  const stat = lstatSync(lock, { throwIfNoEntry: false })
  if (!stat) return true
  if (!stat.isDirectory()) return false
  const files = readdirSync(lock, { withFileTypes: true })
  if (!files.length) {
    // Interruption entre la suppression du témoin et celle du dossier.
    removeOwner(lock)
    return true
  }
  if (files.length !== 1 || !files[0].isFile()) return false
  const owner = files[0].name
  if (!owner.startsWith(prefix)) return false
  const match = /^([1-9]\d{0,9})-[a-f0-9]{32}$/.exec(owner.slice(prefix.length))
  if (!match) return false
  try { process.kill(Number(match[1]), 0) } catch (error) {
    // Une vérification interdite ou ambiguë ne prouve pas l’arrêt.
    if (error.code !== 'ESRCH') return false
    // Seule la copie provisoire de cette acquisition peut être abandonnée.
    // Ne jamais promouvoir une copie qui n’a pas été publiée par son auteur.
    try { unlinkSync(temporaryJournal(lock, owner)) } catch (cleanup) {
      if (cleanup.code !== 'ENOENT') throw cleanup
    }
    removeOwner(lock, owner)
    return true
  }
  return false
}

function claimLock(lock) {
  const prefix = localOwner()
  const owner = prefix + process.pid + '-' + randomBytes(16).toString('hex')
  const staging = mkdtempSync(lock + '-')
  let published = false
  try {
    writeFileSync(join(staging, owner), '', { flag: 'wx', mode: 0o600 })
    try {
      // La publication est atomique. Un verrou en cours d’utilisation a
      // toujours un témoin et ne peut pas être remplacé par rename.
      renameSync(staging, lock)
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code) ||
          !reclaimLock(lock, prefix)) throw error
      renameSync(staging, lock)
    }
    published = true
    return { temp: temporaryJournal(lock, owner), release: () => removeOwner(lock, owner) }
  } finally {
    if (!published) {
      try { unlinkSync(join(staging, owner)) } catch (error) { if (error.code !== 'ENOENT') throw error }
      rmdirSync(staging)
    }
  }
}

// Les fichiers ne contiennent ni secrets, ni corps bruts. Un verrou exclusif
// protège la lecture/modification/écriture entre deux processus de relais.
function persist(file, state, temp) {
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, JSON.stringify(state))
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(temp, file)
    if (process.platform !== 'win32') {
      const dir = openSync(dirname(file), 'r')
      try { fsyncSync(dir) } finally { closeSync(dir) }
    }
  } catch (error) {
    try { unlinkSync(temp) } catch (cleanup) { if (cleanup.code !== 'ENOENT') throw cleanup }
    throw error
  }
}

export function createRepositoryHookRelay(options) {
  const target = identify(options)
  const { file, secret, token, maxEvents = 500, now = Date.now } = options
  if (!file || !Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > MAX_EVENTS ||
      typeof secret !== 'string' || typeof token !== 'string' || secret.length < 16 || token.length < 16 ||
      token === secret || (secret.startsWith('whsec_') && Buffer.from(secret.slice(6), 'base64').length < 16)) {
    throw new TypeError('Vérifier les clés distinctes du relais, le journal et sa capacité.')
  }
  const reply = (status, data = {}) => ({ status, data })
  function load() {
    try {
      const state = JSON.parse(readFileSync(file, 'utf8'))
      if (state.schemaVersion !== 1 || !sameTarget(target, state.target) || !Number.isSafeInteger(state.after) ||
          (state.generation !== undefined && !validGeneration(state.generation)) || !Array.isArray(state.records) ||
          state.records.length > MAX_EVENTS || state.after < state.records.length ||
          state.records.some((r, i) => r.position !== state.after - state.records.length + i + 1)) {
        throw new Error('Journal du relais incohérent.')
      }
      return state
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return { schemaVersion: 1, target, records: [], after: 0, incidents: {} }
    }
  }
  function post(headers, raw) {
    if (!Buffer.isBuffer(raw) || raw.length > MAX_HOOK_BYTES) return reply(413)
    const at = now()
    const delivery = verify(target, secret, headers, raw, at)
    if (!safeId(delivery)) return reply(401)
    const github = target.provider === 'github'
    const kind = headers['x-github-event']
    let data, item
    try {
      data = JSON.parse(raw.toString('utf8'))
      if (!data || !matchesProject(data, target)) return reply(403)
      if (github && kind === 'ping') return reply(200)
      // Le jeton du relais est commun au projet. Ne rien écrire, même pas
      // un numéro de séquence, pour un flux exigeant une autre autorisation.
      if (privateKind(github ? kind : data.object_kind) || !github && privateKind(data.event_type)) return reply(200)
      // Ne pas diffuser les résultats d’une analyse de sécurité ni les
      // rappels d’une session individuelle dans le journal commun du projet.
      if (github ? ['code_scanning_analysis', 'secret_scanning_custom_pattern', 'secret_scanning_scan'].includes(kind)
        : data.object_kind === 'duo_workflow') return reply(200)
      // Les tâches Actions ont déjà leur propre événement workflow_job.
      if (github && (kind === 'check_run' || kind === 'check_suite') &&
          data[kind]?.app?.slug === 'github-actions') return reply(200)
      // Ne pas stocker même une empreinte de note ou de ticket restreint.
      if (!github && restrictedGitlabHook(data, headers)) return reply(200)
      item = github ? githubItem(kind, data, delivery, target) : gitlabItem(data, delivery)
      if (!item?.row) return reply(422)
    } catch { return reply(400) }
    let lease
    try {
      lease = claimLock(file + '.lock')
      const state = load()
      const fingerprint = hash(raw)
      // L'identifiant de livraison ne peut jamais être réutilisé. Un corps
      // identique avec un nouvel identifiant peut en revanche correspondre
      // à un retour à l’état précédent après une transition de la même cible.
      const previous = state.records.find(row => row.delivery === delivery) ||
        state.aliases?.find(row => row.delivery === delivery)
      if (previous) return reply(previous.fingerprint === fingerprint ? 200 : 409)
      const identical = state.records.findLast(row => row.fingerprint === fingerprint)
      if (identical) {
        const series = repositorySeries(identical.event)
        const details = contributionDetails(identical.event)
        if (!series || !state.records.some(row => row.position > identical.position &&
          repositorySeries(row.event) === series && (row.event.correlationKey !== identical.event.correlationKey ||
            conflictChanged(row.event, identical.event) ||
            contributionDetailsChanged(details, contributionDetails(row.event))))) {
          // Une copie déjà acquittée ne doit pas se transformer en nouvelle
          // création si elle est rejouée après la suppression de la branche.
          state.aliases = [...(state.aliases || []), { delivery, fingerprint }].slice(-maxEvents)
          persist(file, state, lease.temp)
          return reply(200)
        }
      }
      function append(events) {
        if (events.length > maxEvents || events.some(e => Buffer.byteLength(JSON.stringify(e)) > 32_768)) return reply(413)
        if (!Number.isSafeInteger(state.after + events.length)) return reply(503)
        // Un ancien journal reste inchangé à la lecture. Son prochain ajout
        // lui attribue une identité stable, indépendante de la rétention.
        state.generation ??= randomBytes(16).toString('hex')
        for (const event of events) state.records.push({ delivery, fingerprint, event, position: ++state.after })
        state.records = state.records.slice(-maxEvents)
        persist(file, state, lease.temp)
        return reply(202)
      }
      if (github && item.key === 'issueLink') return append([githubLinkEvent(item, delivery, new Date(at).toISOString(), secret)])
      if (github && (kind === 'repository' || kind === 'public')) {
        let events
        try { events = githubSettings(target, kind, data, delivery, new Date(at).toISOString()) }
        catch { return reply(422) }
        if (events.length) return append(events)
        // Conserver l’activité générique pour les autres opérations du dépôt.
      }
      if (github && (item.key === 'branchProtection' || item.key === 'ruleset')) {
        let event
        try {
          event = protectionHook(target, item.key, item.row, item.action, data.sender, delivery, new Date(at).toISOString())
        } catch { return reply(422) }
        return append([event])
      }
      if (item.key === 'wiki') {
        const received = new Date(at).toISOString()
        let events
        try {
          events = github ? githubWiki(target, item.row, data.sender, received, 'webhook')
            : [gitlabWiki(target, item.row, data.user, received)]
        } catch { return reply(422) }
        return append(events)
      }
      // L’approbateur peut être différent de l’auteur du déploiement.
      const deployment = !github && item.key === 'deployment'
      const user = deployment ? item.row.user : data.user
      const actor = item.key === 'member' ? data.sender?.login
        : deployment ? user?.username : data.sender?.login || user?.username || data.user_username
      let event
      try {
        event = normalizeRepositoryHook({ ...item, delivery, target, incidents: state.incidents,
          actor, receivedAt: new Date(at).toISOString() })
      } catch { return reply(422) }
      if (!event) return reply(422)
      if (event.type === 'mr' && event.status === 'open' && event.action === 'edited') {
        const change = data.changes?.has_conflicts
        if (typeof event.hasConflicts === 'boolean' && change?.current === event.hasConflicts &&
            change.previous === !event.hasConflicts) event.action = event.hasConflicts ? 'conflict' : 'resolved'
      }
      if ((event.type === 'branch' || event.type === 'tag') && (kind === 'push' || !github)) {
        // Le journal REST n’indique pas toujours la réécriture. Une absence
        // d’information ne prouve pas qu’il s’agit d’un envoi ordinaire.
        if (event.action === 'pushed' && typeof data.forced === 'boolean') event.pushKind = data.forced ? 'forced' : 'normal'
        const ids = (data.commits || []).map(commit => commit.id)
          .filter(id => typeof id === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(id))
        if (ids.length) event.commits = [...new Set(ids)].slice(0, 100)
      }
      if (github && data.sender?.type === 'Bot' || !github && user?.bot === true) event.bot = true
      if (individualApproval(event) && typeof user?.bot !== 'boolean') delete event.bot
      if (!github && event.type === 'pipeline' && event.status === 'failed' && Array.isArray(data.builds)) {
        const job = data.builds.find(item => item?.status === 'failed' && !item.allow_failure && nativeId(item.id))
        if (job) event.jobUrl = 'https://' + target.host + '/' + target.repo + '/-/jobs/' + job.id
      }
      return append([event])
    } catch {
      return reply(503)
    } finally {
      lease?.release()
    }
  }
  // Un relais peut être alimenté par plusieurs processus. La signature
  // du fichier change à chaque remplacement, même à longueur identique.
  // Le cache ne contient aucun événement et ne sert jamais aux GET.
  let summary
  function stamp() {
    const stat = statSync(file, { bigint: true, throwIfNoEntry: false })
    return stat ? [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':') : 'absent'
  }
  function metadata() {
    const key = stamp()
    if (summary?.key === key) return summary
    const { generation, after, records } = load()
    if (stamp() !== key) throw new Error('Journal en cours de remplacement.')
    summary = { key, generation, after, count: records.length }
    return summary
  }
  function read(query, authorization, head, generation) {
    if (!equal(authorization, 'Bearer ' + token)) return reply(401)
    const names = [...query.keys()]
    if (new Set(names).size !== names.length) return reply(400)
    if (!sameTarget(target, Object.fromEntries(query))) return reply(403)
    const raw = query.get('after')
    const after = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(after)) return reply(400)
    const since = query.get('since')
    if (since !== null && (after !== 0 || !Number.isFinite(Date.parse(since)))) return reply(400)
    if (head && (since !== null || (generation !== undefined && !validGeneration(generation)))) return reply(400)
    try {
      if (head) {
        const meta = metadata()
        if (after > meta.after || (generation && meta.generation !== generation)) return reply(409)
        if (after < meta.after - meta.count) return reply(410)
        return { status: 200, signal: after < meta.after ? 'pending' : 'idle' }
      }
      const state = load()
      if (after > state.after) return reply(409)
      let from = after
      // Une nouvelle veille commence à sa création, même si ce relais sert
      // déjà d’autres sessions. Un lecteur en reprise garde sa position exacte.
      if (since) {
        const start = Date.parse(since)
        for (const row of state.records) {
          if (!(Date.parse(row.event.receivedAt) < start)) break
          from = row.position
        }
      }
      const identity = { schemaVersion: 1, target, ...(state.generation ? { generation: state.generation } : {}) }
      const count = state.records.length
      if (from < state.after - count) {
        if (!count) return reply(410)
        const first = state.records[0].position
        return reply(410, { ...identity, requestedAfter: after, resumeAfter: first - 1, first, last: state.after, count })
      }
      const events = state.records.filter(row => row.position > from).slice(0, MAX_BATCH).map(row =>
      // Un ancien journal peut contenir des alertes génériques. Maintenir
      // la position pour les lecteurs déjà inscrits sans livrer ces données.
      unsafeRelayEvent(row.event) ? { ...target, id: 'hidden-' + row.position, correlationKey: 'hidden-' + row.position,
        family: 'activity', type: 'redacted', source: 'webhook',
        ...(unverifiedGitlabTicket(row.event) ? { visibilityUnknown: true } : {}) } : row.event)
      const next = from + events.length
      return reply(200, { ...identity, events, after: next, hasMore: next < state.after,
        ...(since ? { since, from } : {}) })
    } catch {
      return reply(503)
    }
  }
  return {
    post,
    get: (query, auth) => read(query, auth, false),
    head: (query, auth, generation) => read(query, auth, true, generation),
  }
}

// Une erreur de rétention n'autorise jamais à déplacer le lecteur. Ces
// bornes permettent seulement à l'appelant de demander une seconde page.
function validGap(gap, target, after) {
  if (gap?.schemaVersion !== 1 || gap.requestedAfter !== after || !sameTarget(target, gap.target) ||
      Object.keys(gap.target).length !== Object.keys(target).length ||
      (gap.generation !== undefined && !validGeneration(gap.generation)) ||
      Object.keys(gap).length !== (gap.generation === undefined ? 7 : 8)) return false
  const { resumeAfter, first, last, count } = gap
  return [resumeAfter, first, last, count].every(Number.isSafeInteger) &&
    resumeAfter > after && first === resumeAfter + 1 &&
    count > 0 && count <= MAX_EVENTS && last - resumeAfter === count
}

function hookAddress({ provider, host, repo, projectId, after, since, generation, endpoint, token, knownThrough }) {
  const target = identify({ provider, host, repo, projectId })
  const url = new URL(endpoint)
  const local = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash ||
      !Number.isSafeInteger(after) || after < 0 || !token ||
      (generation !== undefined && !validGeneration(generation))) return { error: 'Configuration du relais invalide.' }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/events'
  if (since !== undefined && (typeof since !== 'string' || !Number.isFinite(Date.parse(since)))) return { error: 'Date de début du relais invalide.' }
  // Une reprise à zéro doit aussi détecter la purge de la première
  // position. Une livraison plus ancienne enregistrée ensuite pourrait
  // masquer le 410 si le relais appliquait à nouveau la date de départ.
  const initial = after === 0 && since !== undefined && !knownThrough
  url.search = new URLSearchParams({ ...target, after, ...(initial ? { since } : {}) })
  return { url, target, initial }
}

// Les réponses de présence ne contiennent ni événement ni position.
// Une sonde en échec ne fait que ralentir les sondes facultatives.
export async function probeRepositoryHooks(request = {}) {
  const { token, generation, signal, fetchImpl = globalThis.fetch } = request
  const unavailable = { pending: false, waitMs: 60000 }
  try {
    const { url } = hookAddress({ ...request, since: undefined })
    if (!url) return unavailable
    const timeout = AbortSignal.timeout(3000)
    const response = await fetchImpl(url.toString(), { method: 'HEAD', redirect: 'error', cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { authorization: 'Bearer ' + token, ...(generation && { 'x-superagent-generation': generation }) } })
    if (response.status === 429 || response.status === 503) {
      const wait = response.headers.get('retry-after') || ''
      const delay = /^\d+$/.test(wait) ? Number(wait) * 1000 : Date.parse(wait) - Date.now()
      return { pending: false, waitMs: Math.min(86400000, Math.max(60000, delay || 0)) }
    }
    const value = response.headers.get('x-superagent-events')
    if (response.status !== 200 || !['idle', 'pending'].includes(value)) return unavailable
    return { pending: value === 'pending' }
  } catch {
    return unavailable
  }
}

// Le délai demandé porte sur la lecture de ce relais. Ne pas suspendre les
// requêtes à la forge ni réutiliser le report pour une autre adresse.
function relayRetry(response, scope) {
  const { status } = response
  if (status !== 429 && status !== 503) return
  const raw = response.headers?.get?.('retry-after')?.trim() || ''
  const now = Date.now()
  const date = Date.parse(raw)
  const wait = /^\d+$/.test(raw) ? Number(raw) * 1000
    : Number.isFinite(date) && new Date(date).toUTCString() === raw ? date - now : 0
  if (status === 503 && !(wait > 0)) return
  const delay = wait > 0 ? Math.min(wait, 86400000) : 60000
  return { scope, status, until: now + delay }
}

export async function collectRepositoryHooks({
  provider, host, repo, projectId, after = 0, since, generation, endpoint, token, fetchImpl = globalThis.fetch,
  includePositions = false, knownThrough = 0, hookRetry,
} = {}) {
  const fail = error => ({ ok: false, error, events: [], after, hasMore: false })
  const reset = () => ({ ...fail('Le journal du relais a changé. Vérifier la connexion avant la reprise.'), code: 'reset' })
  try {
    const { url, target, initial, error } = hookAddress({
      provider, host, repo, projectId, after, since, generation, endpoint, token, knownThrough,
    })
    if (error) return fail(error)
    const scope = hash(JSON.stringify([url.origin, url.pathname, target]))
    if (hookRetry?.scope === scope && [429, 503].includes(hookRetry.status) &&
        Number.isSafeInteger(hookRetry.until) && hookRetry.until > Date.now()) {
      return { ...fail('Lecture du relais reportée (HTTP ' + hookRetry.status + ').'), hookRetry }
    }
    const response = await fetchImpl(url.toString(), { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' } })
    if (response.status === 409) return reset()
    if (response.status === 410) {
      const failure = { ...fail('Lacune de rétention du relais. Réconcilier la période manquante.'), code: 'retention' }
      let gap
      // Les anciens relais peuvent répondre sans corps, donc sans preuve.
      try { gap = await response.json() } catch { return generation ? reset() : failure }
      if (generation && gap?.generation !== generation) return reset()
      if (!validGap(gap, target, after)) return failure
      // La borne haute est une promesse de lecture, jamais un acquittement.
      // Seule la même génération permet de comparer deux relevés.
      if (generation && gap.last < knownThrough) return reset()
      return { ...failure, resumeAfter: gap.resumeAfter,
        ...(gap.generation ? { generation: gap.generation, knownThrough: gap.last } : {}) }
    }
    if (response.status !== 200) {
      const failure = fail('Lecture du relais impossible (HTTP ' + response.status + ').')
      const retry = relayRetry(response, scope)
      return retry ? { ...failure, hookRetry: retry } : failure
    }
    const batch = await response.json()
    if (generation && batch?.generation !== generation) return reset()
    const from = batch.from === undefined ? after : batch.from
    if (batch.schemaVersion !== 1 || !sameTarget(target, batch.target) || !Array.isArray(batch.events) ||
        (batch.generation !== undefined && !validGeneration(batch.generation)) ||
        ((batch.generation || batch.hasMore !== undefined) && typeof batch.hasMore !== 'boolean') ||
        (batch.from !== undefined && (!initial || batch.since !== since || !Number.isSafeInteger(from) || from < 0)) ||
        batch.events.length > MAX_BATCH || !Number.isSafeInteger(batch.after) || batch.after !== from + batch.events.length ||
        batch.events.some(event => !sameTarget(target, event) || !safeId(event.id) ||
          !safeId(event.correlationKey) || !REPOSITORY_EVENT_FAMILIES.includes(event.family))) {
      return fail('Lot du relais invalide ou destiné à une autre cible.')
    }
    // Une reprise peut remonter dans le journal, jamais raccourcir la
    // suite déjà constatée pour cette génération (restauration de copie).
    if (generation && !batch.hasMore && batch.after < knownThrough) return reset()
    // Filtrer après validation de la page entière, même lorsque le relais
    // ignore la date de départ. La position reste celle de la page reçue.
    const start = since && Date.parse(since)
    const events = []
    const positions = []
    let visibilityUnknown = false
    for (const [index, event] of batch.events.entries()) {
      const received = typeof event.receivedAt === 'string' ? Date.parse(event.receivedAt) : NaN
      if (since && received < start) continue
      if (unverifiedGitlabTicket(event) || (event.type === 'redacted' && event.visibilityUnknown === true)) {
        visibilityUnknown = true
      }
      if (unsafeRelayEvent(event)) continue
      if (includePositions) {
        if (batch.generation && !hookTypes.has(event.type)) return fail('Type inconnu dans le journal du relais.')
        positions.push(from + index + 1)
      }
      if (!since || Number.isFinite(received)) {
        events.push(event)
        continue
      }
      // Un ancien premier lot sans titre peut contenir un signal non daté.
      // Garder uniquement son identité pour l’observation initiale silencieuse.
      // Une reprise, en revanche, exige toujours une date vérifiable.
      const { id, correlationKey, family, type, action } = event
      if (!initial || batch.generation || event.title || event.receivedAt !== undefined || !safeId(type) || !safeId(action)) {
        return fail('Date de réception du relais invérifiable.')
      }
      // La branche native permet d’évaluer le filtre sans l’afficher dans le journal.
      events.push({ ...target, id, correlationKey, family, type, action, source: 'webhook',
        ...(typeof event.branch === 'string' ? { nativeBranch: event.branch } : {}),
        ...(event.projectVisible === true ? { projectVisible: true } : {}) })
    }
    return { ok: true, events, after: batch.after, hasMore: batch.hasMore === true,
      ...(includePositions ? { positions } : {}),
      ...(response.headers?.get?.('x-superagent-probe') === '1' ? { probe: true } : {}),
      ...(batch.generation ? { generation: batch.generation } : {}),
      ...(visibilityUnknown ? { visibilityUnknown: true } : {}) }
  } catch {
    return fail('Le relais n’a pas fourni de réponse exploitable.')
  }
}

// Seuls les types normalisés peuvent figurer dans un repère de reprise.
// Une valeur libre fournie par le relais ne doit pas entrer dans le journal.
const hookTypes = new Set([
  'issue', 'label', 'milestone', 'pr', 'mr', 'review', 'approvals', 'comment', 'discussion', 'reviewThread',
  'pipeline', 'job', 'check', 'branch', 'tag', 'release', 'deployment', 'deploymentStatus', 'package', 'environment',
  'activity', 'wiki', 'member', 'settings', 'branchProtection', 'tagProtection', 'ruleset',
])

// Le contrôle d’accès des lignes publiques du relais dépend de la famille
// et du type. La lecture reprend au plus ancien retard redevenu accessible.
// Sans retard lisible, elle continue pour les autres sources.
export function planRepositoryHooks(journal, families, allowed) {
  const backlog = journal.hookBacklog
  const through = backlog?.through ?? journal.hookAfter ?? 0
  const waiting = (backlog?.waiting || []).filter(row => families.includes(row.family))
  const after = Math.min(through, ...waiting.filter(allowed).map(row => row.after))
  return { through, waiting, after }
}

export function selectRepositoryHooks(plan, feed, families, allowed, resumeAfter = 0) {
  if (!feed.generation) {
    // Sans identité stable du journal, garder la page commune et ses reçus.
    const selected = feed.events.filter(row => families.includes(row.family))
    const events = selected.filter(allowed)
    return { events, held: selected.length !== events.length }
  }
  const through = Math.max(plan.through, feed.after)
  const pending = new Map()
  const key = row => row.family + ':' + row.type
  for (const row of plan.waiting) pending.set(key(row), { ...row, after: Math.max(row.after, resumeAfter) })
  const events = []
  for (const [index, event] of feed.events.entries()) {
    if (!families.includes(event.family)) continue
    const position = feed.positions[index]
    const source = key(event)
    const prior = pending.get(source)
    // Ne jamais rejouer une autre source, même si les reçus ont expiré.
    if (position <= (prior?.after ?? plan.through)) continue
    if (allowed(event)) events.push(event)
    else if (!prior) {
      pending.set(source, { family: event.family, type: event.type, after: position - 1 })
    }
  }
  const waiting = []
  for (const row of pending.values()) {
    if (allowed(row)) row.after = Math.max(row.after, feed.after)
    if (row.after < through) waiting.push(row)
  }
  return { events, held: waiting.some(row => !allowed(row)),
    after: Math.min(through, ...waiting.map(row => row.after)),
    backlog: waiting.length ? { through, waiting } : undefined }
}
