/** Outil GitLab. Une opération nommée, une veille de la session et aucune URL fournie par le modèle. */
import { DEFAULT_GITLAB_HOST, gitlabProjectId, isValidGitlabLabel, normalizeGitlabHost, request } from './gitlab.js'
import { displayAckLabel, gitlabWatcherLabel, isWatcherEnabled } from './watch.js'
import { hasSecret, redact } from './redact.js'

export const gitlabParameters = {
  watcherId: { type: 'string', required: true, description: 'Identifiant exact de la veille GitLab de cette session, obtenu avec watch_status ou watch_pr_status.' },
  action: { type: 'string', required: true, description: 'detail, comments, pipelines ou jobs en lecture. comment et label nécessitent une confirmation explicite.' },
  kind: { type: 'string', description: 'issue pour un ticket ou mr pour une demande de fusion. Obligatoire sauf pour pipelines et jobs.' },
  number: { type: 'number', description: 'Numéro local du ticket ou de la demande de fusion.' },
  projectId: { type: 'number', description: 'Identifiant GitLab du projet obtenu en lecture. Requis en écriture si la veille ne le connaît pas.' },
  pipelineId: { type: 'number', description: 'Identifiant du pipeline, obligatoire pour jobs.' },
  page: { type: 'number', description: 'Page des commentaires, pipelines ou tâches, à partir de 1.' },
  body: { type: 'string', description: 'Texte du commentaire, sans commande rapide.' },
  label: { type: 'string', description: 'Nom exact d’une seule étiquette existante, sans portée.' },
  confirm: { type: 'boolean', description: 'Passer true uniquement après accord explicite pour cette écriture.' },
  format: { type: 'string', description: 'text par défaut ou json pour une réponse structurée.' },
}

const actions = ['detail', 'comments', 'pipelines', 'jobs', 'comment', 'label']
const pageSize = 20
const isId = n => (typeof n === 'number' || typeof n === 'string') && /^[1-9]\d*$/.test(n) && Number.isSafeInteger(Number(n))
class ActionError extends Error {}
function check(condition, message) {
  if (!condition) throw new ActionError(message)
}
const mismatch = 'La cible GitLab a changé ou ne correspond pas à la demande. Vérifier la veille et le projet.'
const unknownReceipt = 'Résultat de l’écriture incertain. Vérifier la cible sur GitLab avant toute nouvelle tentative.'

function validate(args) {
  const { action, watcherId, kind, number, projectId, pipelineId, label, body, page, confirm, format } = args
  check(actions.includes(action), 'Action GitLab inconnue.')
  check(typeof watcherId === 'string' && watcherId, 'Indiquer la veille GitLab de cette session.')
  check(format === undefined || ['text', 'json'].includes(format), 'Choisir le format text ou json.')
  const write = action === 'comment' || action === 'label'
  const list = ['comments', 'pipelines', 'jobs'].includes(action)
  const ci = action === 'pipelines' || action === 'jobs'
  const allowed = ['action', 'watcherId', 'projectId', 'format', 'confirm']
  if (write) check(confirm === true, 'Cette écriture GitLab demande une confirmation explicite avec confirm: true.')
  if (list) allowed.push('page')
  if (!ci) {
    allowed.push('kind', 'number')
    check(['issue', 'mr'].includes(kind) && isId(number), 'Préciser le type issue ou mr et un numéro local positif.')
  }
  if (action === 'jobs') {
    allowed.push('pipelineId')
    check(isId(pipelineId), 'Indiquer un identifiant de pipeline positif.')
  }
  if (action === 'comment') {
    allowed.push('body')
    check(typeof body === 'string' && body.trim() && body.length <= 10000 && !hasSecret(body) && !/^\s*\//m.test(body),
      'Utiliser un commentaire de 1 à 10 000 caractères sans secret ni ligne commençant par une barre oblique.')
  }
  if (action === 'label') {
    allowed.push('label')
    check(typeof label === 'string' && isValidGitlabLabel(label) && !hasSecret(label) && label.trim() === label &&
      !/[,\\/]|::|^\.{1,2}$/.test(label) && label.length <= 255, 'Indiquer une seule étiquette existante, sans portée.')
  }
  check(projectId === undefined || isId(projectId), 'Identifiant de projet incorrect.')
  check(page === undefined || isId(page), 'Le numéro de page doit être un entier positif.')
  check(Object.keys(args).every(key => allowed.includes(key)), 'Paramètre incompatible avec cette action GitLab.')
  return { write, list, ci }
}

function scope(args, context, write) {
  const { sessionId, getWatchers, gitlabHosts = [] } = context
  const w = getWatchers()?.[args.watcherId]
  check(sessionId && w?.id === args.watcherId && sessionId === w.sessionId && w.provider === 'gitlab',
    'Choisir une veille GitLab de la session courante.')
  const host = w.host || DEFAULT_GITLAB_HOST
  const repo = w.repo
  const kind = w.kind ?? 'issue'
  const prefix = { issue: '', pr: 'pr:', repository: 'repo:' }[kind]
  check(typeof prefix === 'string' && host === normalizeGitlabHost(host) &&
    (host === DEFAULT_GITLAB_HOST || gitlabHosts.includes(host)), 'Instance GitLab absente des connexions autorisées.')
  check(typeof repo === 'string' && repo.includes('/') &&
    repo.split('/').every(part => /^[a-zA-Z0-9._-]+$/.test(part) && !['.', '..'].includes(part)) &&
    [gitlabWatcherLabel(repo, host), '//' + host + '/' + repo].some(label => w.id === prefix + 'gitlab:' + label + '#' + sessionId), mismatch)
  if (args.kind && kind !== 'repository') {
    check(args.kind === (kind === 'pr' ? 'mr' : 'issue'), 'Le type demandé ne correspond pas à cette veille.')
  }
  const ids = [w.projectId, w.repositoryJournal?.state?.projectId, args.projectId].filter(id => id != null)
  check(ids.every(id => isId(id) && Number(id) === Number(ids[0])), mismatch)
  if (write) {
    check(w.createdAt && isWatcherEnabled(w) && !w.observe && !['observe', 'inbox'].includes(w.repositoryRule?.delivery),
      'Vérifier la génération de la veille, son activation et son mode avant d’écrire.')
    check(ids.length, 'Relire le détail et confirmer l’identifiant du projet avec projectId.')
  }
  return { host, repo, projectId: Number(ids[0]) || null, createdAt: w.createdAt }
}

function pageAfter(reply, page) {
  const next = reply.headers['x-next-page']
  if (next === '') return null
  if (isId(next) && Number(next) === page + 1) return Number(next)
  return reply.data.length === pageSize ? page + 1 : null
}

// Les états natifs restent inchangés dans le contrat JSON.
const states = new Map(Object.entries({
  open: 'ouvert', opened: 'ouvert', closed: 'fermé', reopened: 'rouvert', merged: 'fusionné', locked: 'verrouillé',
  created: 'création', scheduled: 'planification', waiting_for_resource: 'en attente de ressources', preparing: 'préparation',
  pending: 'en attente', running: 'en cours', success: 'réussite', failed: 'échec', canceled: 'annulation',
  canceling: 'annulation en cours', skipped: 'exécution ignorée', manual: 'lancement manuel', blocked: 'blocage',
}))
const mergeStates = new Map(Object.entries({
  open: 'ouverte', opened: 'ouverte', closed: 'fermée', reopened: 'rouverte', merged: 'fusionnée', locked: 'verrouillée',
}))

function present(action, data, nextPage) {
  const lines = ['Projet ' + data.host + '/' + data.repo + ' (identifiant ' + data.projectId + ')']
  if (action === 'detail') {
    const state = (data.kind === 'mr' ? mergeStates : states).get(data.state) || data.state
    lines.push(data.title + ' · ' + state, data.description, data.labels.map(displayAckLabel).join(', '), data.url)
  } else if (action === 'label') {
    lines.push(data.changed ? 'Étiquette ajoutée.' : 'Étiquette déjà présente.', data.url)
  } else if (action === 'comment') {
    lines.push('Commentaire publié.', data.url)
  } else {
    if (!data.items.length) lines.push('Aucun résultat sur cette page.')
    for (const row of data.items) {
      lines.push('#' + row.id + ' ' + [row.author, row.body, row.ref, row.name, row.stage, states.get(row.status) || row.status, row.url].filter(Boolean).join(' · '))
    }
    if (nextPage) lines.push('Suite à consulter page ' + nextPage + '.')
  }
  return lines.filter(Boolean).join('\n')
}

function failure(reply, writing) {
  if (reply.status === 401) return 'Vérifier le jeton de cette instance GitLab.'
  if (reply.status === 403) return 'Les droits GitLab sont insuffisants pour cette action.'
  if (reply.status === 404) return 'Ressource GitLab introuvable ou inaccessible avec cette connexion.'
  if (reply.status === 429) return 'Quota GitLab atteint. Réessayer plus tard.'
  if (writing) return unknownReceipt
  return 'Lecture GitLab impossible. Vérifier la connexion et les droits sur ce projet.'
}

async function execute(args, context) {
  const { action, number, kind, pipelineId } = args
  const { write, list, ci } = validate(args)
  const target = scope(args, context, write)
  const { host, repo } = target
  const token = context.tokenFor(host)
  check(typeof token === 'string' && (!write || token.trim()), 'Configurer le jeton de cette instance GitLab avant d’écrire.')
  if (write) check(!(args.body || args.label).includes(token), 'Contenu sensible refusé.')
  const watcher = context.getWatchers()[args.watcherId]
  async function checkAccount() {
    const error = await context.verifyAccount?.(watcher, { write })
    check(!error, error)
  }
  await checkAccount()
  const clean = (value, limit = 500) => {
    if (typeof value !== 'string') return ''
    const text = redact(token ? value.replaceAll(token, '***') : value)
    return text.length > limit ? text.slice(0, limit) + '…' : text
  }
  async function call(path, method = 'GET', body = null) {
    // Réévaluer les droits locaux après chaque attente réseau.
    const current = scope(args, context, write)
    check(current.host === host && current.repo === repo && current.createdAt === target.createdAt &&
      current.projectId === target.projectId && context.tokenFor(host) === token, mismatch)
    const result = await request(path, { method, body, host, repo, token, fetchImpl: context.fetchImpl })
    check(result.ok, failure(result, method !== 'GET'))
    return result
  }
  async function resolveProject() {
    const project = (await call('/projects/' + gitlabProjectId(repo))).data
    check(isId(project?.id) && project.path_with_namespace === repo &&
      (!target.projectId || target.projectId === Number(project.id)), mismatch)
    if (write) {
      check(project.archived !== true, 'Ce projet GitLab est archivé. Seule la consultation reste possible.')
      check(project.archived === false, 'GitLab ne confirme pas l’état d’archivage du projet. Écriture suspendue.')
    }
    return Number(project.id)
  }
  const projectId = await resolveProject()
  async function mutate(path, method, body) {
    // Le projet peut être archivé, renommé ou remplacé pendant la lecture du ticket ou de l’étiquette.
    check(await resolveProject() === projectId, mismatch)
    await checkAccount()
    return call(path, method, body)
  }
  const root = '/projects/' + projectId
  const data = { projectId, host, repo }
  const page = Number(args.page || 1)
  const base = 'https://' + host + '/' + repo + '/-'
  const path = ci ? '/pipelines' + (pipelineId ? '/' + pipelineId + '/jobs' : '')
    : (kind === 'issue' ? '/issues/' : '/merge_requests/') + number
  const belongs = row => row && (row.project_id === undefined || Number(row.project_id) === projectId)
  const matches = row => belongs(row) && Number(row.iid) === Number(number) && isId(row.id)
  const noteMatches = row => belongs(row) && isId(row.id) &&
    (row.noteable_iid === undefined || Number(row.noteable_iid) === Number(number)) &&
    (row.noteable_type === undefined || row.noteable_type === (kind === 'issue' ? 'Issue' : 'MergeRequest'))
  let nextPage = null
  if (list) {
    const suffix = ci ? '?' : '/notes?order_by=updated_at&sort=desc&'
    const reply = await call(root + path + suffix + 'per_page=' + pageSize + '&page=' + page)
    check(Array.isArray(reply.data) && reply.data.length <= pageSize, mismatch)
    nextPage = pageAfter(reply, page)
    data.items = reply.data.map(row => {
      check(belongs(row) && isId(row.id), mismatch)
      const id = Number(row.id)
      if (action === 'comments') {
        check(noteMatches(row), mismatch)
        return { id, author: clean(row.author?.username), body: clean(row.body, 1500),
          updatedAt: clean(row.updated_at), url: base + path + '#note_' + id }
      }
      if (action === 'jobs') {
        check(Number(row.pipeline?.id) === Number(pipelineId) && belongs(row.pipeline), mismatch)
        return { id, name: clean(row.name), stage: clean(row.stage), status: clean(row.status),
          allowFailure: Boolean(row.allow_failure), url: base + '/jobs/' + id }
      }
      return { id, ref: clean(row.ref), status: clean(row.status), sha: clean(row.sha),
        updatedAt: clean(row.updated_at), url: base + path + '/' + id }
    })
  } else {
    const item = (await call(root + path)).data
    check(matches(item) && Number(item.project_id) === projectId, mismatch)
    // Une instance récente peut afficher le ticket dans la vue des éléments
    // de travail. Accepter uniquement le chemin exact de ce projet et de ce ticket.
    const workItem = base + '/work_items/' + number
    const url = kind === 'issue' && item.web_url === workItem ? workItem : base + path
    Object.assign(data, { kind, number: Number(number), url })
    if (action === 'detail') {
      Object.assign(data, { title: clean(item.title), description: clean(item.description, 5000),
        state: clean(item.state), author: clean(item.author?.username),
        labels: Array.isArray(item.labels) ? item.labels.map(value => clean(value)) : [] })
    } else if (action === 'comment') {
      const note = (await mutate(root + path + '/notes', 'POST', { body: args.body })).data
      check(noteMatches(note) && Number(note.noteable_id) === Number(item.id), unknownReceipt)
      data.noteId = Number(note.id)
      data.url += '#note_' + data.noteId
    } else {
      check(Array.isArray(item.labels), mismatch)
      data.changed = !item.labels.includes(args.label)
      if (data.changed) {
        const label = (await call(root + '/labels/' + encodeURIComponent(args.label))).data
        check(label?.name === args.label && !label.archived, 'Choisir une étiquette GitLab existante et active.')
        const updated = (await mutate(root + path, 'PUT', { add_labels: args.label })).data
        check(matches(updated) && Number(updated.id) === Number(item.id) && Array.isArray(updated.labels) &&
          updated.labels.includes(args.label), unknownReceipt)
      }
    }
  }
  return { schemaVersion: 1, ok: true, action, data, nextPage }
}

export async function runGitlabAction(args = {}, context = {}) {
  const json = args?.format === 'json'
  try {
    const result = await execute(args, context)
    return json ? JSON.stringify(result) : present(result.action, result.data, result.nextPage)
  } catch (reason) {
    const error = reason instanceof ActionError ? reason.message : 'Action GitLab impossible. Vérifier la connexion et la veille.'
    return json ? JSON.stringify({ schemaVersion: 1, ok: false, error }) : error
  }
}
