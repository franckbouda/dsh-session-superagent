import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { collectRepositoryEvents, contributionDetails, normalizeRepositoryHook, REPOSITORY_EVENT_FAMILIES } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule } from '../lib/repository-rules.js'

function harness(provider, families, initial = {}) {
  const gitlab = provider === 'gitlab'
  const repo = gitlab ? 'demo/sub/app' : 'demo/app'
  const host = gitlab ? 'gitlab.example.org' : 'github.com'
  const base = gitlab ? 'projects/demo%2Fsub%2Fapp' : 'repos/demo/app'
  const calls = []
  const replies = new Map([['', { id: 12, full_name: repo, path_with_namespace: repo }], ...Object.entries(initial)])
  async function request(path) {
    calls.push(path)
    if (!path.startsWith(base)) throw new Error('Dépôt inattendu')
    const [key, query] = path.slice(base.length).split('?')
    const source = replies.get(key)
    const params = new URLSearchParams(query)
    const page = Number(params.get('page') || 1)
    const result = typeof source === 'function' ? source(page, params) : source
    if (result?.status && Number.isInteger(result.status)) return result
    return { ok: true, status: 200, headers: {}, data: result ?? (!gitlab && key.endsWith('/jobs') ? { jobs: [] } : []) }
  }
  let state
  return {
    calls, replies, base,
    async poll(options = {}) {
      calls.length = 0
      const previous = JSON.stringify(state)
      // Les mesures de pagination des tâches isolent les exécutions Actions.
      // Les scénarios multi-familles gardent l’ensemble des sources.
      const comparisonRule = families.length === 1 && families[0] === 'ci' ? { types: ['pipeline', 'job'] } : undefined
      const result = await collectRepositoryEvents({ provider, accountId: '35', host, repo, request, families, comparisonRule, state, ...options })
      assert.equal(JSON.stringify(state), previous, 'aucune mutation avant validation par le moteur')
      assert.equal(result.requests, calls.length)
      assert.equal(result.schemaVersion, 1)
      state = JSON.parse(JSON.stringify(result.state))
      return result
    },
  }
}

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const endpoint = gl ? '/pipelines' : '/actions/runs'
  const pipeline = (id, status, branch = 'main') => gl
    ? { id, status, ref: branch, source: 'push', web_url: 'https://gitlab.example.org/pipelines/' + id }
    : { id, status: 'completed', workflow_id: 7, head_branch: branch, conclusion: status === 'failed' ? 'failure' : status, html_url: 'https://github.com/demo/app/actions/runs/' + id }
  const page = list => gl ? list : { workflow_runs: list }

  test(provider + ' remonte la CI sans PR, isole les branches et ne clôt un incident qu’une seule fois', async () => {
    const h = harness(provider, ['ci'], { [endpoint]: page([pipeline(1, 'success')]) })
    assert.deepEqual((await h.poll()).events, [])
    h.replies.set(endpoint, page([pipeline(2, 'failed'), pipeline(1, 'success')]))
    const job = { ...pipeline(45, 'failed'), name: 'tests' }
    h.replies.set(gl ? '/pipelines/2/jobs' : '/actions/runs/2/jobs', gl ? [job] : { jobs: [job] })
    const failure = (await h.poll()).events.filter(event => event.type === 'pipeline')
    assert.deepEqual(failure.map(event => [event.branch, event.action]), [['main', 'failed']])
    assert.equal(failure[0].jobUrl, job.web_url || job.html_url)
    assert.deepEqual((await h.poll()).events, [])
    h.replies.set(endpoint, page([pipeline(3, 'success', 'dev')]))
    assert.equal((await h.poll()).events[0].action, 'success')
    h.replies.set(endpoint, page([pipeline(4, 'success')]))
    const recovery = (await h.poll()).events[0]
    assert.equal(recovery.action, 'recovered')
    assert.equal(recovery.incidentKey, failure[0].incidentKey)
    assert.equal(recovery.previousStatus, 'failed')
    assert.deepEqual((await h.poll()).events, [])
  })

  test(provider + ' suit un commentaire modifié sans changement du compteur et une contribution de tiers', async () => {
    const resources = gl ? '/merge_requests' : '/pulls'
    const notes = gl ? '/merge_requests/9/notes' : '/issues/comments'
    const h = harness(provider, ['comments', 'reviews'])
    const row = { id: 9, iid: 9, number: 9, title: 'Revue', user: { login: 'alice' }, author: { username: 'alice' }, state: 'open' }
    const note = { id: 5, body: 'texte privé', issue_url: 'https://api.github.com/repos/demo/app/issues/9' }
    h.replies.set(resources, [row])
    h.replies.set(notes, [note])
    const baseline = await h.poll()
    assert.deepEqual(baseline.events, [])
    assert.ok(!JSON.stringify(baseline.state).includes('texte privé'))
    h.replies.set(notes, [{ ...note, body: 'nouveau texte' }])
    h.replies.set(resources, [{ ...row, title: 'Revue modifiée' }])
    const changes = await h.poll()
    assert.equal(changes.events.filter(e => e.family === 'comments' && e.action === 'edited').length, 1)
    const modified = changes.events.find(e => e.family === 'reviews')
    assert.deepEqual([modified.action, modified.actor], ['updated', ''], 'la liste fournit le créateur, sans identifier qui a changé le titre')
    h.replies.set(resources, [{ ...row, title: 'Revue modifiée' }, { ...row, id: 10, iid: 10, number: 10 }])
    const created = (await h.poll()).events.find(e => e.family === 'reviews')
    assert.deepEqual([created.number, created.action, created.actor], [10, 'created', 'alice'])
    assert.deepEqual((await h.poll()).events, [])
    h.replies.set(notes, [])
    assert.deepEqual((await h.poll()).events, [], 'la disparition d’un résultat ne prouve pas une suppression')
  })

  test(provider + ' distingue un quota épuisé du refus de lecture du projet et de ses flux', async () => {
    const h = harness(provider, ['issues'])
    const capped = { status: 403, headers: { 'Retry-After': '67' } }
    const initial = h.replies.get('')
    h.replies.set('', capped)
    const limited = await h.poll()
    assert.equal(limited.coverage.issues.status, 'partial')
    assert.match(limited.coverage.issues.reason, /quota/i)
    assert.equal(limited.retryAfterSec, 67)
    h.replies.set('', { status: 403 })
    assert.equal((await h.poll()).coverage.issues.status, 'forbidden')
    h.replies.set('', initial)
    h.replies.set('/issues', capped)
    const deferred = await h.poll()
    assert.equal(deferred.coverage.issues.status, 'partial')
    assert.match(deferred.coverage.issues.reason, /quota/i)
    assert.equal(deferred.retryAfterSec, 67)
    h.replies.set('/issues', [])
    assert.equal((await h.poll()).coverage.issues.status, 'active')
  })

  test(provider + ' ne décale pas la dernière lecture complète quand le quota ne permet que l’identification', async () => {
    const h = harness(provider, ['issues'])
    const rule = repositoryRule({ families: ['issues'] })
    const project = h.replies.get('')
    const tour = async (previous, i, options = {}) => {
      const result = await h.poll({ now: Date.parse(instant(i)), ...options })
      return repositoryBatch(previous, result, rule, instant(i))
    }
    const initial = await tour({}, 1)
    assert.equal(initial.lastCompleteAt, instant(1))
    h.replies.set('/issues', { status: 403 })
    const denied = await tour(initial, 2)
    assert.equal(denied.coverage.issues.status, 'forbidden')
    const prefix = gl ? 'ratelimit-' : 'x-ratelimit-'
    const headers = { [prefix + 'remaining']: '0', [prefix + 'reset']: Date.parse(instant(23)) / 1000 }
    h.replies.set('', { status: 200, headers, data: project })
    const quota = await tour(denied, 3)
    assert.deepEqual(h.calls, [h.base])
    assert.equal(quota.complete, false)
    assert.equal(quota.coverage.issues.status, 'partial')
    assert.match(quota.coverage.issues.reason, /quota/i)
    assert.equal(quota.lastCompleteAt, initial.lastCompleteAt)
    h.replies.set('', project)
    const budget = await tour(quota, 24, { maxRequests: 1 })
    assert.equal(budget.complete, false)
    assert.match(budget.coverage.issues.reason, /budget/i)
    assert.equal(budget.lastCompleteAt, initial.lastCompleteAt)
    const again = await tour(budget, 25)
    assert.equal(again.coverage.issues.status, 'forbidden')
    // Atteindre le quota en recevant la dernière page utile permet de valider cette lecture.
    h.replies.set('/issues', { status: 200, headers, data: [ticket(26)] })
    const restored = await tour(again, 27)
    assert.equal(restored.complete, true)
    assert.equal(restored.lastCompleteAt, instant(27))
    assert.deepEqual(restored.decisions.map(e => e.title), ['Ticket 26'])
  })

  test(provider + ' limite le diagnostic de budget aux familles qui attendent encore une lecture', async () => {
    const h = harness(provider, ['issues', 'reviews'])
    assert.equal((await h.poll()).coverage.reviews.status, 'active')
    const limited = await h.poll({ maxRequests: 2 })
    const issueRead = h.calls[1].includes('/issues?')
    assert.equal(limited.coverage[issueRead ? 'issues' : 'reviews'].status, 'active')
    const absent = limited.coverage[issueRead ? 'reviews' : 'issues']
    assert.equal(absent.status, 'partial')
    assert.match(absent.reason, /budget/i)
    const restored = await h.poll()
    assert.ok(Object.values(restored.coverage).every(c => c.status === 'active'))
  })

  test(provider + ' signale un déploiement échoué dès son premier statut par API ou relais', async () => {
    const h = harness(provider, ['releases'])
    const rule = repositoryRule({ families: ['releases'], actions: ['failed'], delivery: 'notify' })
    const key = gl ? 'deployment' : 'deploymentStatus'
    const route = gl ? '/deployments' : '/deployments/1/statuses'
    const status = gl ? 'failed' : 'failure'
    const row = { id: 2, [gl ? 'status' : 'state']: status, created_at: instant(5), environment: 'recette' }
    if (!gl) h.replies.set('/deployments', [{ id: 1, environment: 'recette' }])
    const baseline = repositoryBatch({}, await h.poll({ now: Date.parse(instant(1)) }), rule, instant(1))
    h.replies.set(route, [row])
    const result = await h.poll({ now: Date.parse(instant(6)) })
    assert.equal(result.events.length, 1)
    const { host, repo, projectId } = result.state
    const hook = normalizeRepositoryHook({ row, key, action: status, target: { provider, repo, projectId, host },
      receivedAt: instant(7), delivery: 'déploiement' })
    for (const events of [[hook, ...result.events], [...result.events, hook]]) {
      const journal = repositoryBatch(baseline, { ...result, events }, rule, instant(8))
      assert.deepEqual(journal.pending.map(e => [e.action, e.status]), [['failed', status]])
      assert.equal(journal.duplicates, 1)
      assert.match(repositoryNotice({ repo, host }, journal.pending), /Échec · recette/)
    }
    assert.deepEqual((await h.poll()).events, [])
    h.replies.set(route, [{ ...row, [gl ? 'status' : 'state']: 'success' }])
    const success = await h.poll()
    assert.deepEqual(success.events.map(e => e.action), ['success'])
    assert.equal(repositoryBatch({}, success, rule, instant(9)).pending.length, 0)
  })

  test(provider + ' reprend une page non acquise et n’envoie rien après remplacement du projet', async () => {
    const h = harness(provider, ['issues'])
    const row = id => ({ id, iid: id, number: id, title: 'Ticket ' + id })
    const headers = gl ? { 'x-next-page': '2' } : { Link: '<https://other.invalid/?page=99>; rel="next"' }
    let fail = true
    h.replies.set('/issues', n => n === 1 ? { status: 200, headers, data: [row(1)] }
      : fail ? { status: 429, headers: { 'Retry-After': '67' } } : [row(2)])
    const first = await h.poll({ includeInitial: true, maxRequests: 2 })
    assert.equal(first.events.length, 1)
    assert.equal(first.requests, 2)
    assert.equal(first.coverage.issues.status, 'partial')
    const denied = await h.poll({ includeInitial: true })
    assert.equal(denied.retryAfterSec, 67)
    assert.ok(h.calls[1].includes('page=2'))
    assert.ok(!h.calls.some(path => path.includes('other.invalid')))
    fail = false
    const success = await h.poll({ includeInitial: true })
    assert.deepEqual(success.events.map(e => e.resourceId), ['2'])
    h.replies.set('', { id: 234 })
    const replaced = await h.poll()
    assert.equal(replaced.state.projectId, '12')
    assert.equal(replaced.requests, 1)
    assert.deepEqual(replaced.events, [])
    assert.equal(replaced.coverage.issues.status, 'partial')
  })
}

test('Une source refusée ne masque pas les autres et les familles inconnues sont explicites', async () => {
  const h = harness('github', [...REPOSITORY_EVENT_FAMILIES, 'unknown'], {
    '/issues': { status: 403 }, '/actions/runs': { workflow_runs: [] },
    '/events': [{ id: '1', type: 'PushEvent', payload: { ref: 'refs/heads/main', head: 'abcd' } }],
    '/releases': [{ id: 2, tag_name: 'v1', html_url: 'https://unexpected.invalid/' }],
  })
  const result = await h.poll({ includeInitial: true, maxRequests: 30 })
  assert.equal(result.coverage.issues.status, 'forbidden')
  assert.equal(result.coverage.unknown.status, 'unsupported')
  assert.ok(result.events.some(e => e.family === 'git' && e.branch === 'main'))
  assert.ok(result.events.some(e => e.family === 'releases' && !e.url.includes('unexpected')))
  assert.ok(result.events.every(e => e.id && e.repo === 'demo/app' && e.provider === 'github'))
})

test('Un échec de transport, une réponse mal formée ou un état futur ne valident pas la lecture', async () => {
  const h = harness('github', ['issues'])
  h.replies.set('/issues', () => { throw new Error('Détail confidentiel') })
  const failed = await h.poll()
  assert.equal(failed.coverage.issues.status, 'partial')
  assert.ok(!JSON.stringify(failed).includes('confidentiel'))
  h.replies.set('/issues', {})
  assert.equal((await h.poll()).coverage.issues.status, 'partial')
  const future = await h.poll({ state: { schemaVersion: 999 } })
  assert.equal(future.requests, 0)
  assert.equal(future.state.schemaVersion, 999)
})

const instant = n => new Date(Date.UTC(2026, 2, 1, 0, 0, n)).toISOString()
const ticket = id => ({ id, iid: id, number: id, title: 'Ticket ' + id, created_at: instant(id), updated_at: instant(id) })

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const echoes = gl
    ? ['Issue', 'MergeRequest', 'Note', 'DiffNote', 'DiscussionNote', 'Release', 'Pipeline', 'Deployment']
      .map((target_type, i) => ({ id: i + 1, target_type, action_name: 'created', target_title: 'Copie du journal' }))
    : ['IssuesEvent', 'IssueCommentEvent', 'PullRequestEvent', 'PullRequestReviewEvent', 'PullRequestReviewCommentEvent',
      'CommitCommentEvent', 'ReleaseEvent', 'DeploymentEvent'].map((type, i) => ({ id: i + 1, type }))
  // Le wiki a son propre inventaire. Sans identifiant de page, la ligne
  // minimale du journal reste toutefois la seule trace de cette activité.
  if (gl) echoes.push({ id: 20, target_type: 'WikiPage', target_id: 7, action_name: 'updated', target_title: 'Copie du wiki' })
  const activity = gl ? { id: 21, target_type: 'WikiPage', action_name: 'updated' } : { id: 21, type: 'ForkEvent' }
  const push = gl ? { id: 22, push_data: { ref: 'main', commit_to: 'abc' } }
    : { id: 22, type: 'PushEvent', payload: { ref: 'refs/heads/main', head: 'abc' } }
  test(provider + ' ne réannonce pas les changements des flux spécialisés dans l’activité générale', async () => {
    const h = harness(provider, REPOSITORY_EVENT_FAMILIES, { '/actions/runs': { workflow_runs: [] } })
    await h.poll({ maxRequests: 30 })
    h.replies.set('/events', [...echoes, activity, push])
    h.replies.set('/issues', [{ ...ticket(1), labels: ['exclue'] }])
    h.replies.set(gl ? '/merge_requests' : '/pulls', [ticket(2)])
    h.replies.set('/merge_requests/2/approvals', { approved_by: [] })
    h.replies.set(gl ? '/issues/1/notes' : '/issues/comments', [{ id: 3, body: 'Réponse' }])
    h.replies.set(gl ? '/merge_requests/2/notes' : '/pulls/comments', [{ id: 4, body: 'Revue' }])
    h.replies.set('/releases', [{ id: 5, tag_name: 'v1' }])
    const { events } = await h.poll({ maxRequests: 30 })
    assert.deepEqual(events.map(e => e.family + '/' + e.resourceId).sort(),
      ['activity/21', 'comments/3', 'comments/4', 'git/22', 'issues/1', 'releases/5', 'reviews/2'])
    assert.deepEqual(events.find(e => e.family === 'issues').labels, ['exclue'])
    assert.deepEqual((await h.poll({ maxRequests: 30 })).events, [])
  })

  test(provider + ' avec seulement l’activité cochée ignore aussi les copies sans détails', async () => {
    const h = harness(provider, ['activity'], { '/events': [...echoes, activity, push] })
    const result = await h.poll({ includeInitial: true })
    assert.deepEqual(result.events.map(e => e.resourceId), ['21'])
    assert.equal(result.coverage.activity.status, 'partial')
    assert.equal(result.requests, 8)
    assert.deepEqual(h.calls.map(path => path.split('?')[0]), [h.base, h.base + '/events',
      h.base + (gl ? '/members/all' : '/collaborators'), ...(gl
        ? [h.base + '/wikis', h.base + '/protected_branches', h.base + '/protected_tags', h.base + '/vulnerabilities', h.base + '/audit_events']
        : [h.base + '/branches', h.base + '/rulesets', h.base + '/code-scanning/alerts', h.base + '/dependabot/alerts', h.base + '/secret-scanning/alerts'])])
    if (gl) {
      assert.equal(new URLSearchParams(h.calls[3].split('?')[1]).get('with_content'), '1')
      const wiki = harness(provider, ['activity'])
      const selected = await wiki.poll({ comparisonRule: { types: ['wiki'] } })
      assert.equal(selected.requests, 3)
      assert.deepEqual(wiki.calls.map(path => path.split('?')[0]), [wiki.base, wiki.base + '/events', wiki.base + '/wikis'])
      assert.equal(new URLSearchParams(wiki.calls[2].split('?')[1]).get('with_content'), '1')
    }
  })

  test(provider + ' ne récupère pas le titre d’un ticket refusé par le détour du journal', async () => {
    const h = harness(provider, ['activity', 'issues'], {
      '/issues': { status: 403 }, '/events': [echoes[0], activity],
    })
    const result = await h.poll({ includeInitial: true })
    assert.deepEqual(result.events.map(e => e.resourceId), ['21'])
    assert.equal(result.coverage.issues.status, 'forbidden')
  })
}

const commitNote = { id: 123, noteable_type: 'Commit', commit_id: 'a'.repeat(40), body: 'Message privé @alice',
  project_id: 12, author: { username: 'bob' }, created_at: instant(2), updated_at: instant(2) }
const noteItem = { id: 77, target_type: 'Note', target_id: 123, action_name: 'commented on', project_id: 12,
  created_at: instant(2), note: commitNote }

test('GitLab lit une note de commit dans le journal du projet même avec les seuls commentaires', async () => {
  const h = harness('gitlab', ['comments'])
  await h.poll({ now: Date.parse(instant(1)) })
  h.replies.set('/events', [noteItem])
  const result = await h.poll({ now: Date.parse(instant(3)) })
  assert.equal(result.events.length, 1)
  const [event] = result.events
  assert.deepEqual([event.type, event.channel, event.resourceId, event.actor, event.sha, event.action, event.mentions],
    ['comment', 'commitNote', '123', 'bob', commitNote.commit_id, 'created', ['alice']])
  assert.equal(event.url, 'https://gitlab.example.org/demo/sub/app/-/commit/' + commitNote.commit_id + '#note_123')
  const target = { provider: 'gitlab', host: 'gitlab.example.org', repo: 'demo/sub/app', projectId: '12' }
  const hook = normalizeRepositoryHook({ target, key: 'commitNote', row: commitNote, delivery: 'exemple', receivedAt: instant(3) })
  assert.equal(event.correlationKey, hook.correlationKey)
  assert.equal(event.commentAt, hook.commentAt)
  assert.ok(!JSON.stringify(result).includes('Message privé'))
  assert.deepEqual((await h.poll()).events, [])
  h.replies.set('/events', [{ ...noteItem, note: { ...commitNote, body: 'Modifié', updated_at: instant(4) } }])
  assert.deepEqual((await h.poll()).events.map(e => e.action), ['edited'])
})

test('GitLab ne divulgue pas de note incomplète, privée ou d’un autre projet via le journal', async () => {
  const hidden = [{ note: undefined }, { project_id: 17 }, { target_id: 567 }, { internal: true }, { confidential: true },
    ...[{ project_id: 17 }, { confidential: true }, { internal: true }, { system: true }, { commit_id: null },
      { body: undefined }, { noteable_type: 'MergeRequest' }].map(patch => ({ note: { ...commitNote, ...patch } }))]
    .map((patch, i) => ({ ...noteItem, id: i + 1, target_title: 'Texte masqué', ...patch }))
  const h = harness('gitlab', ['activity', 'comments'], { '/events': hidden })
  const result = await h.poll({ includeInitial: true })
  assert.deepEqual(result.events, [])
  assert.equal(result.coverage.comments.status, 'partial')
  assert.ok(!JSON.stringify(result).includes('Texte masqué'))
})

test('GitLab ne réannonce pas une note de commit déjà vue en tant qu’activité avant la mise à jour', async () => {
  // L’ancienne empreinte portait sur la ligne générale sans analyser le détail de la note.
  const legacy = { id: noteItem.id, created_at: instant(3), action_name: 'created' }
  const h = harness('gitlab', ['activity', 'comments'], { '/events': [legacy] })
  const initial = await h.poll({ includeInitial: true })
  assert.deepEqual(initial.events.map(e => e.family), ['activity'])
  h.replies.set('/events', [noteItem])
  assert.deepEqual((await h.poll()).events, [])
  assert.deepEqual((await h.poll({ state: initial.state, includeInitial: true })).events, [])
  h.replies.set('/events', [{ ...noteItem, note: { ...commitNote, body: 'Après mise à jour', updated_at: instant(8) } }])
  assert.deepEqual((await h.poll()).events.map(e => e.action), ['edited'])
})

function delayedGitlabJobs() {
  const pipelines = Array.from({ length: 6 }, (_, index) => ({
    id: 6 - index, ref: 'main', source: 'push', status: 'running', updated_at: instant(6 - index),
  }))
  const h = harness('gitlab', REPOSITORY_EVENT_FAMILIES, {
    '/pipelines': pipelines, '/issues': [ticket(1)], '/merge_requests': [ticket(1)],
    '/merge_requests/1/approvals': { approved_by: [] },
  })
  for (const { id } of pipelines) {
    h.replies.set('/pipelines/' + id + '/jobs', [{ id: id * 100 + 1, status: 'running', started_at: instant(7) }])
  }
  return { ...h, pipelines, turn: index => h.poll({ now: Date.parse(instant(index * 10)) }) }
}

test('GitLab lit les six listes de tâches à tour de rôle et retient les changements datés même sans modification du pipeline', async () => {
  const h = delayedGitlabJobs()
  const reads = [], events = []
  for (let turn = 1; turn <= 13; turn++) {
    if (turn === 2) h.replies.set('/pipelines/6/jobs', [
      { id: 601, status: 'failed', created_at: instant(5), finished_at: instant(15) },
      { id: 602, status: 'pending', created_at: instant(16) },
    ])
    const result = await h.turn(turn)
    assert.ok(result.requests <= 12)
    reads.push(...h.calls.map(path => path.match(/pipelines\/(\d+)\/jobs/)?.[1]).filter(Boolean))
    events.push(...result.events)
    assert.equal(result.coverage.ci.status, 'partial')
    assert.ok(result.coverage.ci.reason.startsWith(result.state.queues.job.length + ' listes de tâches en attente'))
    if (turn === 1) assert.match(result.coverage.ci.reason, /5 pour l’initialisation/)
    if (turn === 8) assert.equal(result.coverage.ci.reason, '5 listes de tâches en attente')
    if (turn >= 6) assert.doesNotMatch(result.coverage.ci.reason, /initialisation/)
  }
  // Ne pas relire deux fois les mêmes notes dans un tour libère une
  // treizième lecture, sans dépasser les douze requêtes de chaque sondage.
  assert.equal(reads.join(''), '1234561234561')
  assert.deepEqual(events.map(e => [e.resourceId, e.action, e.at]), [
    ['601', 'failed', instant(15)], ['602', 'pending', instant(16)],
  ])
})

test('GitLab ne rejoue pas les autres tâches du pipeline modifié avant la première lecture', async () => {
  const h = delayedGitlabJobs()
  assert.deepEqual((await h.turn(1)).events, [])
  Object.assign(h.pipelines[0], { status: 'failed', updated_at: instant(15) })
  h.replies.set('/pipelines/6/jobs', [
    { id: 601, status: 'failed', finished_at: instant(14) },
    { id: 602, status: 'success', finished_at: instant(8) },
  ])
  // La tâche est maintenant lue dès le sondage du pipeline modifié. Sa date
  // de fin est antérieure à celle du pipeline dans ce même lot.
  const { events } = await h.turn(2)
  assert.deepEqual(events.map(e => [e.type, e.resourceId, e.action]), [
    ['job', '601', 'failed'], ['pipeline', '6', 'failed'],
  ])
  assert.equal(events[1].jobUrl, events[0].url)
  for (let i = 3; i <= 13; i++) assert.deepEqual((await h.turn(i)).events, [])
})

test('GitHub tient compte de la date de fin de la tâche lors de la reprise du premier relevé', async () => {
  const h = harness('github', ['ci'], { '/actions/runs': { workflow_runs: [
    { id: 2, status: 'in_progress', head_branch: 'main' }, { id: 1, status: 'in_progress', head_branch: 'main' },
  ] } })
  assert.deepEqual((await h.poll({ maxRequests: 3, now: Date.parse(instant(10)) })).events, [])
  h.replies.set('/actions/runs/2/jobs', { jobs: [
    { id: 201, status: 'completed', conclusion: 'failure', created_at: instant(3), completed_at: instant(14) },
    { id: 202, status: 'completed', conclusion: 'success', completed_at: instant(9) },
  ] })
  const fresh = await h.poll({ now: Date.parse(instant(20)) })
  assert.deepEqual(fresh.events.map(e => [e.resourceId, e.action, e.at]), [['201', 'failed', instant(14)]])
  assert.equal(fresh.coverage.ci.status, 'active')
  assert.deepEqual((await h.poll({ now: Date.parse(instant(30)) })).events, [])
})

test('Une tâche dont la fin reste indatable pendant la reprise ne produit pas de fausse alerte', async () => {
  const h = harness('gitlab', ['ci'], { '/pipelines': [{ id: 1, status: 'running' }] })
  await h.poll({ maxRequests: 3, now: Date.parse(instant(10)) })
  h.replies.set('/pipelines/1/jobs', [{ id: 101, status: 'failed', created_at: instant(2) }])
  const result = await h.poll({ now: Date.parse(instant(20)) })
  assert.deepEqual(result.events, [])
  assert.equal(result.state.queues.job.length, 0)
  assert.equal(result.coverage.ci.status, 'partial')
  assert.match(result.coverage.ci.reason, /dater/)
  h.replies.set('/pipelines/1/jobs', [{ id: 101, status: 'success', created_at: instant(2), finished_at: instant(28) }])
  assert.deepEqual((await h.poll({ now: Date.parse(instant(30)) })).events.map(e => e.action), ['success'])
})

const listing = (rows, gl = false) => page => {
  const offset = (page - 1) * 100
  const headers = offset + 100 >= rows.length ? {} : gl
    ? { 'x-next-page': String(page + 1) }
    : { link: '<https://api.github.com/ignored?page=' + (page + 1) + '>; rel="next"' }
  return { status: 200, headers, data: rows.slice(offset, offset + 100) }
}

function completedPipelines(provider, count, families = ['ci']) {
  const gl = provider === 'gitlab'
  const h = harness(provider, families)
  const rows = Array.from({ length: count }, (_, n) => ({
    id: count - n, updated_at: instant(count - n),
    ...(gl ? { status: 'success', ref: 'main' } : { status: 'completed', conclusion: 'success', head_branch: 'main' }),
  }))
  const path = gl ? '/pipelines' : '/actions/runs'
  h.replies.set(path, (n, params) => {
    if (params.get('source') === 'parent_pipeline') return []
    const page = listing(rows, gl)(n)
    if (!gl) page.data = { workflow_runs: page.data }
    return page
  })
  return { ...h, rows, jobs: (id, jobs) => h.replies.set(path + '/' + id + '/jobs', gl ? jobs : { jobs }),
    reads: () => h.calls.flatMap(call => call.match(/\/(\d+)\/jobs\?/)?.slice(1) || []) }
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' reprend plus de 500 listes, garde le premier relevé et réexamine les tâches terminées', async () => {
    const h = completedPipelines(provider, 531)
    const old = { id: 20, status: 'success', finished_at: instant(2) }
    h.jobs(31, [old])
    const reads = [], events = []
    let result, deferred = false
    for (let turn = 0; turn < 90; turn++) {
      result = await h.poll({ now: Date.parse(instant(600 + turn)) })
      assert.ok(result.requests <= 12 && result.state.queues.job.length <= 500)
      reads.push(...h.reads())
      events.push(...result.events)
      if (result.state.streams.job.deferred?.['31:']) {
        assert.match(result.coverage.ci.reason, /à reprendre au prochain passage du parent/)
        assert.match(result.coverage.ci.reason, /pour l’initialisation/)
        h.jobs(31, [old, { id: 21, status: 'failed', finished_at: instant(605) }])
        deferred = true
      }
      if (result.coverage.ci.status === 'active') break
      assert.equal(result.coverage.ci.status, 'partial')
    }
    assert.ok(deferred)
    assert.equal(result.coverage.ci.status, 'active')
    assert.equal(reads.length, 531)
    assert.equal(new Set(reads).size, 531)
    assert.deepEqual(events.map(event => [event.resourceId, event.action]), [['21', 'failed']])
    // Changer seulement une tâche d'un pipeline stable après la première passe.
    h.jobs(reads[0], [{ id: 22, status: 'failed', finished_at: instant(700) }])
    const next = await h.poll({ now: Date.parse(instant(701)) })
    assert.deepEqual(next.events.map(event => [event.resourceId, event.action]), [['22', 'failed']])
    assert.equal(next.coverage.ci.status, 'partial')
  })
}

// Le contrôle du compte de la session peut consommer un appel avant le collecteur.
for (const maxRequests of [12, 11]) {
  test('GitHub partage ' + maxRequests + ' requêtes entre une longue file de tâches, les revues et les autres sources', async () => {
    const h = completedPipelines('github', 263, REPOSITORY_EVENT_FAMILIES)
    h.replies.set('/pulls', Array.from({ length: 64 }, (_, n) => ({ ...ticket(n + 1), state: 'closed' })))
    const jobs = [], reviews = new Set(), events = []
    for (let turn = 0; turn < 50; turn++) {
      const result = await h.poll({ maxRequests, now: Date.parse(instant(300 + turn)) })
      assert.ok(result.requests <= maxRequests)
      events.push(...result.events)
      jobs.push(...h.reads())
      for (const path of h.calls) if (path.includes('/reviews?')) reviews.add(path)
      if (turn === 10) h.replies.set('/issues', [ticket(310)])
      if (turn === 12) assert.equal(result.state.streams.issue.size, 1)
    }
    assert.ok(jobs.length >= 70 && jobs.length === new Set(jobs).size)
    assert.ok(reviews.size >= 50)
    assert.deepEqual(events.map(event => [event.resourceId, event.action]), [['310', 'created']])
  })
}

test('GitHub alterne les changements prioritaires, les tâches encore en cours et les anciennes listes', async () => {
  const h = completedPipelines('github', 10)
  Object.assign(h.rows[0], { status: 'in_progress', conclusion: null })
  h.jobs(1, [{ id: 11, status: 'in_progress', started_at: instant(5) }])
  const poll = t => h.poll({ maxRequests: 5, now: Date.parse(instant(t)) })
  assert.deepEqual((await poll(20)).events, [])
  assert.deepEqual(h.reads(), ['10', '1', '2'])
  Object.assign(h.rows[2], { conclusion: 'failure', updated_at: instant(22) })
  h.jobs(1, [{ id: 11, status: 'completed', conclusion: 'failure', completed_at: instant(23) }])
  const next = await poll(25)
  assert.deepEqual(h.reads(), ['8', '3', '1'])
  assert.deepEqual(next.events.map(e => [e.resourceId, e.action]), [['8', 'failed'], ['11', 'failed']])
  await poll(30)
  assert.ok(h.reads().includes('10') && h.reads().includes('4') && !h.reads().includes('1'))
})

test('GitHub conserve la page et la tentative des anciennes files quand une relance arrive', async () => {
  const h = completedPipelines('github', 1)
  h.rows[0].run_attempt = 1
  const old = Array.from({ length: 101 }, (_, n) => ({ id: n + 1, status: 'success', completed_at: instant(n) }))
  h.replies.set('/actions/runs/1/attempts/1/jobs', n => {
    const page = listing(old)(n)
    page.data = { jobs: page.data }
    return page
  })
  const { state } = await h.poll({ maxRequests: 3, now: Date.parse(instant(110)) })
  const stream = state.streams.job
  delete stream.turn
  delete stream.round
  delete stream.checked
  assert.equal(state.queues.job[0].page, 2)
  assert.equal(stream.size, 100)
  Object.assign(h.rows[0], { run_attempt: 2, updated_at: instant(115) })
  h.replies.set('/actions/runs/1/attempts/2/jobs', { jobs: [{ id: 102, status: 'failed', updated_at: instant(114) }] })
  const result = await h.poll({ state, now: Date.parse(instant(120)) })
  assert.deepEqual(h.calls.filter(path => path.includes('/jobs?')).map(path => path.split('/attempts/')[1]),
    ['2/jobs?per_page=100&page=1', '1/jobs?per_page=100&page=2'])
  assert.deepEqual(result.events.map(e => [e.resourceId, e.attempt]), [['102', 2], ['1', 2]])
  assert.equal(result.state.streams.job.size, 102)
  assert.deepEqual((await h.poll({ now: Date.parse(instant(130)) })).events, [])
})

test('GitHub termine la page en cours puis retrouve une modification sur la première page de la même tentative', async () => {
  const h = completedPipelines('github', 1)
  const jobs = Array.from({ length: 101 }, (_, n) => ({ id: n + 1, status: 'success', updated_at: instant(n) }))
  h.replies.set('/actions/runs/1/jobs', n => {
    const page = listing(jobs)(n)
    page.data = { jobs: page.data }
    return page
  })
  await h.poll({ maxRequests: 3, now: Date.parse(instant(110)) })
  h.rows[0].updated_at = instant(120)
  Object.assign(jobs[0], { status: 'failed', updated_at: instant(119) })
  const resumed = await h.poll({ maxRequests: 3, now: Date.parse(instant(121)) })
  assert.ok(h.calls.at(-1).endsWith('page=2'))
  assert.equal(resumed.state.queues.job[0].page, 1)
  assert.equal(resumed.state.streams.job.size, 101)
  const replay = await h.poll({ now: Date.parse(instant(122)) })
  assert.deepEqual(replay.events.map(e => [e.type, e.resourceId, e.action]), [['job', '1', 'failed']])
  assert.equal(replay.coverage.ci.status, 'active')
})

test('Une ancienne file pleine conserve sa dernière page même en cas de nouveau pipeline urgent', async () => {
  const h = completedPipelines('github', 1)
  const { state } = await h.poll({ maxRequests: 2, now: Date.parse(instant(600)) })
  state.next = 0 // Le prochain sondage commence par la liste des pipelines.
  state.queues.job = Array.from({ length: 500 }, (_, n) => ({ id: String(n + 1), page: 1, initial: true }))
  const last = state.queues.job.at(-1)
  Object.assign(last, { page: 2, lastPageKey: 'empreinte' })
  h.rows.unshift({ id: 501, status: 'in_progress', updated_at: instant(601) })
  const first = await h.poll({ state, maxRequests: 3, now: Date.parse(instant(602)) })
  assert.deepEqual(h.reads(), ['1'])
  assert.deepEqual(first.state.queues.job.at(-1), last)
  assert.match(first.coverage.ci.reason, /500 listes de tâches en attente, dont 499 pour l’initialisation/)
  const next = await h.poll({ maxRequests: 3, now: Date.parse(instant(603)) })
  assert.deepEqual(h.reads(), ['501'])
  assert.deepEqual(next.state.queues.job.at(-1), last)
  assert.equal(next.state.streams.job.deferred, undefined)
})

for (const provider of ['github', 'gitlab']) {
  for (const [family, source, path] of [
    ['issues', 'issue', '/issues'],
    ['reviews', 'pull', provider === 'gitlab' ? '/merge_requests' : '/pulls'],
  ]) {
    test(provider + ' ' + source + ' retrouve les 180 nouveautés après un refus en deuxième page du premier relevé', async () => {
      const h = harness(provider, [family])
      const rows = Array.from({ length: 101 }, (_, i) => ticket(101 - i))
      const page = listing(rows, provider === 'gitlab')
      h.replies.set(path, n => n === 2 ? { status: 403 } : page(n))
      const first = await h.poll({ now: Date.parse(instant(110)) })
      assert.equal(first.sources.find(s => s.key === source).status, 'forbidden')
      assert.deepEqual(first.events, [])
      const added = Array.from({ length: 180 }, (_, i) => ticket(121 + i))
      rows.unshift(...[...added].reverse())
      h.replies.set(path, page)
      const resumed = await h.poll({ now: Date.parse(instant(310)) })
      assert.equal(resumed.state.streams[source].size, rows.length)
      assert.equal(resumed.events.length, added.length)
      assert.deepEqual(resumed.events.map(e => [e.number, e.action]), added.map(row => [row.number, 'created']))
      assert.deepEqual((await h.poll({ now: Date.parse(instant(320)) })).events, [])
    })

    test(provider + ' ' + source + ' ne signale pas une permutation d’éléments anciens à date égale pendant la première lecture', async () => {
      const h = harness(provider, [family])
      const rows = Array.from({ length: 101 }, (_, i) => ({ ...ticket(101 - i), updated_at: instant(101) }))
      h.replies.set(path, listing(rows, provider === 'gitlab'))
      const first = await h.poll({ now: Date.parse(instant(110)), maxRequests: 2 })
      assert.equal(first.state.streams[source].page, 2)
      assert.deepEqual(first.events, [])
      rows.unshift(rows.pop())
      const resumed = await h.poll({ now: Date.parse(instant(120)) })
      assert.equal(resumed.state.streams[source].size, rows.length)
      assert.deepEqual(resumed.events, [])
      Object.assign(rows[0], { title: 'Modification du ticket', updated_at: instant(121) })
      const edited = await h.poll({ now: Date.parse(instant(130)) })
      assert.deepEqual(edited.events.map(e => [e.number, e.action]), [[1, 'updated']])
      assert.deepEqual((await h.poll({ now: Date.parse(instant(140)) })).events, [])
    })
  }

  test(provider + ' reprend plus de 200 tickets et rattrape une création et une édition sans réannoncer le stock', async () => {
    const h = harness(provider, ['issues'])
    const rows = Array.from({ length: 243 }, (_, index) => ticket(243 - index))
    const page = listing(rows, provider === 'gitlab')
    h.replies.set('/issues', page)
    const first = await h.poll({ now: Date.parse(instant(250)), maxRequests: 2 })
    assert.equal(first.state.streams.issue.page, 2)
    assert.deepEqual(first.events, [])
    const edited = { ...rows.shift(), updated_at: instant(251), title: 'Édition pendant la collecte' }
    rows.unshift(ticket(252), edited)
    h.replies.set('/issues', n => n === 2 ? { status: 429, headers: { 'Retry-After': '8' } } : page(n))
    const second = await h.poll({ now: Date.parse(instant(253)), maxRequests: 3 })
    assert.deepEqual(second.events.map(e => [e.number, e.action]), [[243, 'updated'], [252, 'created']])
    assert.equal(second.state.streams.issue.page, 2)
    assert.equal(second.retryAfterSec, 8)
    h.replies.set('/issues', page)
    const last = await h.poll({ now: Date.parse(instant(265)), maxRequests: 12 })
    assert.equal(last.state.streams.issue.page, 1)
    assert.equal(last.state.streams.issue.ready, true)
    assert.equal(last.state.streams.issue.size, rows.length)
    assert.equal(last.coverage.issues.status, 'active')
    assert.deepEqual(last.events, [])
    const next = await h.poll({ now: Date.parse(instant(270)) })
    assert.deepEqual(next.events, [])
    assert.equal(next.requests, 2, 'identité et première page si aucun changement')
  })
}

test('GitHub traite immédiatement la création puis l’édition d’un commentaire pendant la pagination', async () => {
  const h = harness('github', ['issues', 'comments'])
  const rows = Array.from({ length: 223 }, (_, index) => ticket(223 - index))
  const notes = Array.from({ length: 610 }, (_, i) => ({ ...ticket(610 - i), body: 'Note ' + i,
    issue_url: 'https://api.github.com/repos/demo/app/issues/223' }))
  h.replies.set('/issues', listing(rows))
  h.replies.set('/issues/comments', listing(notes))
  h.replies.set('/pulls/comments', listing(notes))
  const poll = n => h.poll({ now: Date.parse(instant(n)), maxRequests: 12 })
  const baseline = await poll(700)
  assert.deepEqual(baseline.events, [])
  assert.equal(baseline.coverage.issues.status, 'active')
  assert.ok(baseline.state.streams.issueNote.page > 1)
  // Reproduire une reprise d'un curseur enregistré avant le suivi de la tête.
  delete baseline.state.streams.issueNote.scanHead
  delete baseline.state.streams.pullNote.scanHead
  notes.unshift({ ...ticket(710), body: 'En cours', issue_url: 'https://api.github.com/repos/demo/app/issues/223' })
  rows[0].updated_at = instant(710)
  const created = await h.poll({ now: Date.parse(instant(712)), maxRequests: 12, state: baseline.state })
  assert.deepEqual(created.events.filter(e => e.type === 'comment').map(e => e.action), ['created', 'created'])
  for (const key of ['issueNote', 'pullNote']) {
    assert.ok(created.events.some(e => e.channel === key && e.resourceId === '710'))
  }
  notes[0] = { ...notes[0], body: 'Corrigé', updated_at: instant(722) }
  const edited = await poll(724)
  assert.deepEqual(edited.events.map(e => e.action), ['edited', 'edited'])
  assert.deepEqual(edited.events.map(e => e.commentAt), [instant(722), instant(722)])
  assert.deepEqual((await poll(736)).events, [])
  // En cas d’égalité à la frontière, la page suivante doit encore être lue.
  const burst = Array.from({ length: 121 }, (_, i) => ({ ...ticket(900 - i),
    created_at: instant(722), updated_at: instant(722), body: 'Simultané ' + i,
    issue_url: 'https://api.github.com/repos/demo/app/issues/223' }))
  notes.unshift(...burst)
  const simultaneous = await poll(748)
  assert.equal(simultaneous.events.length, burst.length * 2)
  assert.equal(new Set(simultaneous.events.map(e => e.correlationKey)).size, burst.length * 2)
  assert.deepEqual((await poll(760)).events, [])
})

test('Un budget limité à une page utile par cycle laisse progresser le rattrapage', async () => {
  const h = harness('github', ['issues'])
  const rows = Array.from({ length: 312 }, (_, i) => ticket(312 - i))
  h.replies.set('/issues', listing(rows))
  let result
  for (let i = 0; i < 10; i++) {
    result = await h.poll({ now: Date.parse(instant(400 + i)), maxRequests: 2 })
    assert.ok(result.requests <= 2)
    assert.deepEqual(result.events, [])
  }
  assert.equal(result.coverage.issues.status, 'active')
  assert.equal(result.state.streams.issue.size, rows.length)
})

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const runs = gl ? '/pipelines' : '/actions/runs'
  const contributions = gl ? '/merge_requests' : '/pulls'
  const pipeline = (id, failed = false) => ({ id, created_at: instant(id), updated_at: instant(failed ? 305 : id),
    ...(gl ? { ref: 'main', source: 'push', status: failed ? 'failed' : 'running' }
      : { head_branch: 'main', workflow_id: 7, status: failed ? 'completed' : 'in_progress', conclusion: failed ? 'failure' : null }) })
  const push = id => ({ id, created_at: instant(id), ...(gl
    ? { push_data: { ref: 'main', commit_to: String(id) } }
    : { type: 'PushEvent', payload: { ref: 'refs/heads/main', head: String(id) } }) })

  test(provider + ' surveille la tête des flux CI et Git malgré une panne de la deuxième page sur 250 entrées', async () => {
    for (const ci of [true, false]) {
      const h = harness(provider, [ci ? 'ci' : 'git'])
      const rows = Array.from({ length: 250 }, (_, i) => ci ? pipeline(250 - i) : push(250 - i))
      const pages = []
      let blocked = true
      h.replies.set(ci ? runs : '/events', (n, params) => {
        if (params.get('source') === 'parent_pipeline') return []
        pages.push(n)
        if (n === 2 && blocked) return { status: 503 }
        const page = listing(rows, gl)(n)
        if (ci && !gl) page.data = { workflow_runs: page.data }
        return page
      })
      const poll = t => h.poll({ now: Date.parse(instant(t)), maxRequests: 2 })
      assert.deepEqual((await poll(300)).events, [])
      if (ci) rows[0] = pipeline(250, true)
      else rows.unshift(push(305))
      const changes = []
      for (let t = 310; t <= 430; t += 10) changes.push(...(await poll(t)).events)
      assert.ok(pages.filter(n => n === 1).length >= 2 && pages.filter(n => n === 2).length >= 2)
      assert.deepEqual(changes.map(e => e.action), [ci ? 'failed' : 'pushed'])
      blocked = false
      let result
      for (let t = 440; t <= 580; t += 10) {
        result = await poll(t)
        assert.deepEqual(result.events, [])
      }
      const stream = result.state.streams[ci ? 'pipeline' : 'event']
      assert.equal(stream.ready, true)
      assert.equal(stream.size, rows.length)
    }
  })

  test(provider + ' retient une revue ou une note datée pendant la première lecture différée, sans rejouer le stock', async () => {
    const h = harness(provider, [gl ? 'comments' : 'reviews'], { [contributions]: [ticket(1), ticket(2)] })
    const endpoint = gl ? '/merge_requests/2/notes' : '/pulls/2/reviews'
    assert.deepEqual((await h.poll({ maxRequests: gl ? 4 : 3, now: Date.parse(instant(10)) })).events, [])
    h.replies.set(endpoint, gl
      ? [{ id: 33, body: 'Après', created_at: instant(4), updated_at: instant(13) }, { id: 34, body: 'Avant', created_at: instant(5) }]
      : [{ id: 33, state: 'APPROVED', submitted_at: instant(13) }, { id: 34, state: 'COMMENTED', submitted_at: instant(5) }])
    const fresh = await h.poll({ now: Date.parse(instant(20)) })
    assert.deepEqual(fresh.events.map(e => [e.resourceId, e.action]), [['33', gl ? 'edited' : 'approved']])
    assert.deepEqual((await h.poll({ now: Date.parse(instant(30)) })).events, [])
  })
}

test('Un détail urgent ne bloque pas la progression des premières lectures de tâches', async () => {
  const h = delayedGitlabJobs()
  await h.turn(1)
  const visits = []
  for (let i = 2; i <= 12; i++) {
    Object.assign(h.pipelines[0], { status: i % 2 ? 'running' : 'failed', updated_at: instant(i * 10 - 1) })
    await h.turn(i)
    visits.push(...h.calls.map(path => path.match(/pipelines\/(\d+)\/jobs/)?.[1]).filter(Boolean))
  }
  assert.equal(visits[0], '6')
  for (const id of ['2', '3', '4', '5']) assert.ok(visits.includes(id))
})

const nativeBranch = 'refs/merge-requests/7/head'
const mergeRequest = { id: 33, iid: 7, project_id: 12, target_project_id: 12, source_project_id: 12,
  sha: 'a'.repeat(40), source_branch: 'essais/recette' }
const mergePipeline = { id: 789, status: 'failed', source: 'merge_request_event', ref: nativeBranch, sha: mergeRequest.sha }

test('GitLab retrouve la branche d’une MR pour le pipeline et ses tâches dans le budget du sondage', async () => {
  for (const families of [['ci', 'reviews'], ['ci']]) {
    const h = harness('gitlab', families, { '/merge_requests/7': mergeRequest, '/merge_requests': [mergeRequest],
      '/merge_requests/7/approvals': { approved_by: [] } })
    await h.poll()
    h.replies.set('/pipelines', [mergePipeline])
    h.replies.set('/pipelines/789/jobs', [{ id: 345, status: 'failed' }])
    const read = await h.poll()
    assert.deepEqual(read.events.map(e => [e.type, e.branch, e.nativeBranch]), [
      ['pipeline', 'essais/recette', nativeBranch], ['job', 'essais/recette', nativeBranch],
    ])
    assert.equal(h.calls.filter(path => path.endsWith('/merge_requests/7')).length, families.includes('reviews') ? 0 : 1)
    assert.deepEqual((await h.poll()).events, [])
    assert.equal(h.calls.some(path => path.endsWith('/merge_requests/7')), false)
    h.replies.set('/pipelines', [{ ...mergePipeline, id: 790, status: 'success', sha: 'b'.repeat(40) }])
    const recovered = (await h.poll()).events.find(e => e.type === 'pipeline')
    assert.equal(recovered.branch, nativeBranch)
    assert.equal(recovered.action, 'recovered')
    assert.equal(recovered.incidentKey, read.events[0].incidentKey)
  }
})

test('GitLab conserve la référence native quand le projet, la révision ou la MR ne sont pas prouvés', async () => {
  for (const [mr, pipeline, maxRequests = 12] of [
    [{ iid: 9 }], [{ sha: 'b'.repeat(40) }], [{ project_id: 11 }], [{ target_project_id: 14 }],
    [{ source_project_id: 11 }], [{ source_branch: '' }], [{ status: 403 }], [{}, {}, 4],
    [{ sha: 'abc' }, { sha: 'abc' }], [{}, { ref: 'refs/merge-requests/7/merge' }],
  ]) {
    const row = { ...mergePipeline, ...pipeline }
    const h = harness('gitlab', ['ci'], { '/merge_requests/7': { ...mergeRequest, ...mr }, '/pipelines': [row] })
    const result = await h.poll({ includeInitial: true, maxRequests })
    assert.equal(result.events[0].branch, row.ref)
    assert.equal(result.events[0].nativeBranch, undefined)
    assert.ok(result.requests <= maxRequests)
    if (row.ref !== nativeBranch || row.sha.length < 40) assert.ok(!h.calls.some(path => path.includes('merge_requests')))
  }
})

for (const provider of ['github', 'gitlab']) {
  for (const change of ['suppression', 'permutation']) {
    test(provider + ' · la relecture retrouve un ticket déplacé avant la page 3 par ' + change, async () => {
      const h = harness(provider, ['issues'], { '/issues': [ticket(1)] })
      await h.poll()
      const rows = Array.from({ length: 252 }, (_, i) => ticket(252 - i))
      if (change === 'permutation') rows[200].updated_at = rows[199].updated_at
      const page = listing(rows, provider === 'gitlab')
      h.replies.set('/issues', page)
      const first = await h.poll({ maxRequests: 3 })
      assert.equal(first.state.streams.issue.page, 3)
      assert.equal(first.events.length, 200)
      if (change === 'suppression') rows.shift()
      else [rows[199], rows[200]] = [rows[200], rows[199]]
      const seen = first.events.map(e => e.number)
      for (let i = 0; i < 6; i++) {
        const result = await h.poll({ maxRequests: 4 })
        assert.ok(result.requests <= 4)
        if (i === 0) {
          assert.equal(result.coverage.issues.status, 'partial')
          assert.equal(result.sources.find(row => row.key === 'issue').status, 'partial')
          assert.match(result.coverage.issues.reason, /relecture/i)
        }
        seen.push(...result.events.map(e => e.number))
      }
      assert.equal(seen.filter(n => n === 52).length, 1)
      assert.deepEqual(seen.sort((a, b) => a - b), Array.from({ length: 251 }, (_, i) => i + 2))
      const stable = await h.poll()
      assert.equal(stable.requests, 2)
      assert.equal(stable.coverage.issues.status, 'active')
      assert.deepEqual(stable.events, [])
    })
  }
}

test('GitLab · une mauvaise page de tickets ne termine pas le parcours du dépôt', async () => {
  const h = harness('gitlab', ['issues'], { '/issues': [ticket(1)] })
  await h.poll()
  const rows = Array.from({ length: 102 }, (_, i) => ticket(102 - i))
  const page = listing(rows, true)
  h.replies.set('/issues', n => n === 2 ? { status: 200, headers: { 'x-page': '1' }, data: [ticket(102)] } : page(n))
  const interrupted = await h.poll()
  assert.equal(interrupted.state.streams.issue.page, 2)
  assert.notEqual(interrupted.coverage.issues.status, 'active')
  h.replies.set('/issues', page)
  const recovered = await h.poll()
  assert.deepEqual(recovered.events.map(e => e.number), [2])
})

test('GitHub · les filtres de publication utilisent le brouillon, le compte et le type de son auteur', async () => {
  const h = harness('github', ['releases'])
  await h.poll()
  const draft = { id: 81, tag_name: 'v3', name: 'Version 3', body: 'Merci @alice.', draft: true, author: { login: 'emma', type: 'Bot' } }
  h.replies.set('/releases', [draft])
  const result = await h.poll()
  const [event] = result.events
  assert.deepEqual([event.actor, event.bot, event.draft, event.mentions], ['emma', true, true, ['alice']])
  const queued = filter => repositoryBatch({}, result, repositoryRule({ ...filter, delivery: 'inbox' }), event.at).pending.length
  for (const filter of [{ drafts: false }, { excludeActors: ['emma'] }, { bots: false }]) assert.equal(queued(filter), 0)
  assert.equal(queued({ actors: ['emma'], bots: false, trustedBots: ['emma'] }), 1)
  // Empreinte de cette même ligne stockée par la version 1.0.33.
  const [known] = Object.values(result.state.streams.release.seen)
  assert.equal(known.revision, '6dd5c8a40f5ad128750c9d7752840925')
  assert.deepEqual((await h.poll()).events, [])
  h.replies.set('/releases', [{ ...draft, draft: false }])
  const publication = await h.poll()
  assert.deepEqual(publication.events.map(row => [row.action, Boolean(row.draft)]), [['published', false]])
  assert.equal(repositoryBatch({}, publication, repositoryRule({ drafts: false, delivery: 'notify' }), event.at).pending.length, 1)
})

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const rule = repositoryRule({ families: ['releases'], types: ['release'], delivery: 'notify' })
  const version = (id, note = 'Texte initial') => ({
    name: 'Version ' + id, tag_name: 'v' + id, created_at: instant(id),
    ...(gl ? { description: note, released_at: instant(id) } : { id, body: note, published_at: instant(id) }),
  })

  test(provider + ' distingue les éditions successives des notes de version sans date de modification', async () => {
    const h = harness(provider, rule.families)
    const notes = ['', 'Texte initial', 'Texte confidentiel', 'Texte initial', 'Texte initial']
    let journal = {}
    for (const [i, note] of notes.entries()) {
      h.replies.set('/releases', note ? [version(1, note)] : [])
      const result = await h.poll({ comparisonRule: rule, now: Date.parse(instant(i + 1)) })
      journal = repositoryBatch(JSON.parse(JSON.stringify(journal)), result, rule, instant(i + 1))
      assert.equal(JSON.stringify(journal).includes('Texte confidentiel'), false)
    }
    assert.deepEqual(journal.pending.map(e => e.action), ['published', 'updated', 'updated'])
    assert.equal(new Set(journal.pending.map(e => e.id)).size, 3)
    assert.equal(journal.duplicates, 0)
  })

  test(provider + ' borne une édition de notes non datée par les deux relevés qui la distinguent', async () => {
    const h = harness(provider, rule.families)
    const poll = n => h.poll({ comparisonRule: rule, now: Date.parse(instant(n)) })
    h.replies.set('/releases', [version(1)])
    await poll(2)
    h.replies.set('/releases', [version(1, 'Pendant la pause')])
    const reprise = await poll(4)
    let journal = repositoryBatch({ quietBefore: instant(3) }, reprise, rule, instant(4))
    assert.deepEqual(journal.pending, [])
    assert.deepEqual(journal.decisions.map(e => e.delivery), ['observe'])
    h.replies.set('/releases', [version(1, 'Après la reprise')])
    const suite = await poll(5)
    journal = repositoryBatch(journal, suite, rule, instant(5))
    assert.deepEqual(journal.pending.map(e => [e.action, e.at]), [['updated', instant(5)]])
  })

  for (const initial of [true, false]) {
    test(provider + ' relit les versions récentes malgré une deuxième page en panne ' +
      (initial ? 'pendant le premier inventaire' : 'après le premier inventaire'), async () => {
      const h = harness(provider, rule.families)
      const rows = Array.from({ length: 101 }, (_, i) => version(101 - i))
      const list = listing(rows, gl)
      const poll = n => h.poll({ comparisonRule: rule, now: Date.parse(instant(n)), maxRequests: 3 })
      h.replies.set('/releases', list)
      if (!initial) assert.deepEqual((await poll(110)).events, [])
      h.replies.set('/releases', p => p === 2 ? { status: 503 } : list(p))
      assert.deepEqual((await poll(111)).events, [])
      const fresh = version(112)
      if (!gl) fresh.created_at = instant(1) // Brouillon préparé avant la veille.
      rows.unshift(fresh)
      const observed = await poll(113)
      assert.deepEqual(observed.events.map(e => [e.action, e.tag, e.at]), [['published', 'v112', instant(112)]])
      assert.equal(observed.state.streams.release.page, 2)
      assert.deepEqual((await poll(114)).events, [])
      h.replies.set('/releases', list)
      assert.deepEqual((await poll(115)).events, [])
      const complete = await poll(116)
      assert.deepEqual(complete.events, [])
      assert.equal(complete.state.streams.release.ready, true)
      assert.equal(complete.state.streams.release.size, rows.length)
    })
  }
}

test('GitLab suit la programmation et la vraie parution, sans alerte anticipée', async () => {
  const h = harness('gitlab', ['releases'])
  const row = { tag_name: 'v1', name: 'Version', created_at: instant(2), released_at: instant(50) }
  const rule = repositoryRule({ families: ['releases'], types: ['release'], actions: ['published'], delivery: 'inbox' })
  let journal = {}
  const poll = async n => {
    const result = await h.poll({ comparisonRule: rule, now: Date.parse(instant(n)) })
    journal = repositoryBatch(JSON.parse(JSON.stringify(journal)), result, rule, instant(n))
    return result.events.map(e => [e.action, e.status, e.at])
  }
  await poll(1)
  h.replies.set('/releases', [row])
  assert.deepEqual(await poll(3), [['created', 'upcoming', instant(2)]])
  row.released_at = instant(7)
  assert.deepEqual(await poll(4), [['updated', 'upcoming', instant(4)]])
  row.description = 'Nouvelles notes'
  assert.deepEqual(await poll(5), [['updated', 'upcoming', instant(5)]])
  assert.deepEqual(await poll(6), [])
  assert.deepEqual(journal.pending, [])
  assert.deepEqual(await poll(7), [['published', '', instant(7)]])
  assert.deepEqual(await poll(8), [])
  assert.deepEqual(journal.pending.map(e => e.action), ['published'])
})

test('GitLab prévient à la date de parution même si la dernière édition précède la reprise', async () => {
  const h = harness('gitlab', ['releases'])
  const row = { tag_name: 'v1', name: 'Version', created_at: instant(1), updated_at: instant(2), released_at: instant(50) }
  const rule = repositoryRule({ families: ['releases'], types: ['release'], actions: ['published'], delivery: 'inbox' })
  const poll = n => h.poll({ comparisonRule: rule, now: Date.parse(instant(n)) })
  h.replies.set('/releases', [row])
  assert.deepEqual((await poll(3)).events, [])
  row.released_at = instant(9)
  const moved = await poll(4)
  assert.deepEqual(moved.events.map(e => e.action), ['updated'])
  const due = await poll(9)
  assert.deepEqual(due.events.map(e => [e.action, e.at]), [['published', instant(9)]])
  const journal = repositoryBatch({ quietBefore: instant(7), state: moved.state }, due, rule, instant(9))
  assert.equal(journal.pending.length, 1)
  assert.deepEqual((await poll(10)).events, [])
})

test('GitLab tient compte de l’indication explicite même lorsque la date ne suffit pas', async () => {
  const h = harness('gitlab', ['releases'])
  const row = { tag_name: 'v1', created_at: instant(1), released_at: instant(2), upcoming_release: true }
  h.replies.set('/releases', [row])
  const poll = n => h.poll({ now: Date.parse(instant(n)), comparisonRule: { types: ['release'] } })
  assert.deepEqual((await poll(3)).events, [])
  assert.deepEqual((await poll(4)).events, [])
  delete row.upcoming_release
  assert.deepEqual((await poll(5)).events.map(e => e.action), ['published'])
  assert.deepEqual((await poll(6)).events, [])
})

test('GitLab accepte une date de sortie avancée sans rétablir une ancienne révision datée', async () => {
  const h = harness('gitlab', ['releases'])
  const poll = async (now, update, publication) => {
    h.replies.set('/releases', [{ tag_name: 'v1', created_at: instant(1), updated_at: instant(update), released_at: instant(publication) }])
    const result = await h.poll({ now: Date.parse(instant(now)), comparisonRule: { types: ['release'] } })
    return result.events.map(e => e.action)
  }
  assert.deepEqual(await poll(2, 2, 50), [])
  assert.deepEqual(await poll(4, 4, 4), ['published'])
  assert.deepEqual(await poll(5, 3, 50), [])
  assert.deepEqual(await poll(6, 4, 4), [])
})

test('GitLab adopte en silence une version déjà programmée dans un ancien inventaire', async () => {
  const h = harness('gitlab', ['releases'])
  h.replies.set('/releases', [{ tag_name: 'v2', created_at: instant(1), released_at: instant(7) }])
  const poll = n => h.poll({ now: Date.parse(instant(n)), comparisonRule: { types: ['release'] } })
  const { state } = await poll(2)
  Object.values(state.streams.release.seen)[0].status = ''
  assert.deepEqual((await h.poll({ state, now: Date.parse(instant(3)) })).events, [])
  assert.deepEqual((await poll(7)).events.map(e => e.action), ['published'])
  assert.deepEqual((await poll(8)).events, [])
})

test('GitLab préserve la révision des parutions antérieures à la prise en charge des dates programmées', async () => {
  const h = harness('gitlab', ['releases'])
  const row = { name: 'Version 2', tag_name: 'v2', created_at: instant(1), released_at: instant(2), description: 'Texte initial' }
  h.replies.set('/releases', [row])
  const result = await h.poll({ includeInitial: true, now: Date.parse(instant(3)), comparisonRule: { types: ['release'] } })
  // Identité émise par la version 1.0.51.
  assert.deepEqual(result.events.map(e => e.id), ['e037dbf45c13ef55e7d288dfec12a7ac'])
  assert.deepEqual((await h.poll({ now: Date.parse(instant(4)) })).events, [])
})

test('GitHub conserve la référence des versions déjà publiées avant la migration', async () => {
  const h = harness('github', ['releases'])
  const row = { name: 'Version 2', tag_name: 'v2', created_at: instant(1), published_at: instant(2), id: 2, body: 'Texte initial' }
  h.replies.set('/releases', [row])
  const state = { schemaVersion: 1, repo: 'demo/app', provider: 'github', host: 'github.com', projectId: '12',
    streams: { release: { page: 1, ready: true, size: 1, seen: {
      // Ligne persistée en 1.0.50, avant la prise en compte de published_at.
      '8841a68883677fda9332e9867c670fcb': { revision: 'cfa8528e5fa7a0115457aa7ccb0a4667',
        change: 1, ordinal: instant(1) + '|00000000000000000002', at: instant(1), status: '' },
    } } } }
  assert.deepEqual((await h.poll({ state, now: Date.parse(instant(3)) })).events, [])
  row.body = 'Nouveau texte'
  assert.deepEqual((await h.poll({ now: Date.parse(instant(4)) })).events.map(e => e.action), ['updated'])
})

test('Les mentions restent distinctes des adresses électroniques et de la ponctuation', async () => {
  for (const provider of ['github', 'gitlab']) {
    const gl = provider === 'gitlab'
    const h = harness(provider, ['issues'])
    await h.poll()
    const content = 'Écrire à contact@example.test et prénom@exemple.fr. Ping @alice. Merci (@equipe.dev), @alice et @bob-test !'
    const row = { id: 2, iid: 7, number: 7, confidential: false, [gl ? 'description' : 'body']: content }
    h.replies.set('/issues', [row])
    const result = await h.poll()
    assert.deepEqual(result.events.map(event => event.mentions), [['alice', 'equipe.dev', 'bob-test']])
    const target = { provider, host: gl ? 'gitlab.example.org' : 'github.com', repo: 'demo/app', projectId: '12' }
    const hook = normalizeRepositoryHook({ target, key: 'issue', row, delivery: 'message' })
    assert.deepEqual(hook.mentions, result.events[0].mentions)
    const email = normalizeRepositoryHook({ target, key: 'issue', row: { ...row, body: 'contact@example.test' }, delivery: 'adresse' })
    assert.deepEqual(email.mentions, [])
    assert.equal(repositoryBatch({}, { events: [email], coverage: {} },
      repositoryRule({ delivery: 'notify', mentions: ['*'] }), instant(2)).pending.length, 0)
  }
})

test('GitLab · le compte robot d’un pipeline peut être exclu ou explicitement admis', async () => {
  const h = harness('gitlab', ['ci'])
  await h.poll()
  h.replies.set('/pipelines', [{ id: 13, ref: 'main', status: 'failed', user: { username: 'automate', bot: true } }])
  const result = await h.poll()
  const event = result.events.find(event => event.type === 'pipeline')
  assert.equal(event.bot, true)
  for (const trustedBots of [[], ['automate']]) {
    const rule = repositoryRule({ types: ['pipeline'], bots: false, delivery: 'notify', trustedBots })
    assert.equal(repositoryBatch({}, result, rule, instant(3)).pending.length, trustedBots.length)
  }
})

test('GitHub Actions · la relance est attribuée au compte qui la déclenche', async () => {
  for (const bot of [true, false]) {
    const actor = { login: 'alice', type: bot ? 'User' : 'Bot' }
    const h = harness('github', ['ci'])
    const run = { id: 5, run_attempt: 1, actor, workflow_id: 7, head_branch: 'main', status: 'completed', conclusion: 'success' }
    h.replies.set('/actions/runs', { workflow_runs: [run] })
    await h.poll()
    h.replies.set('/actions/runs', { workflow_runs: [{ ...run, run_attempt: 2, conclusion: 'failure',
      triggering_actor: { login: 'bob', type: bot ? 'Bot' : 'User' } }] })
    const result = await h.poll()
    const event = result.events.find(row => row.type === 'pipeline')
    assert.deepEqual([event.actor, event.bot], ['bob', bot])
    const rule = repositoryRule({ preset: 'ci-incidents', excludeActors: ['bob'], delivery: 'notify' })
    assert.deepEqual(repositoryBatch({}, result, rule, instant(4)).pending, [])
  }
})

test('Un commentaire supprimé sans auteur de la suppression ne contourne aucune exclusion', () => {
  for (const provider of ['github', 'gitlab']) {
    const target = { provider, host: provider === 'gitlab' ? 'gitlab.example.org' : 'github.com', repo: 'demo/app', projectId: '12' }
    const row = { id: 31, user: { login: 'alice' }, author: { username: 'alice' } }
    const hook = normalizeRepositoryHook({ target, key: 'issueNote', row, delivery: 'suppression', action: 'deleted' })
    assert.equal(hook.actor, '')
    for (const rule of [{ bots: false }, { excludeActors: ['bob'] }, { actors: ['alice'] }]) {
      const journal = repositoryBatch({}, { events: [hook], coverage: {} },
        repositoryRule({ ...rule, delivery: 'notify' }), instant(3))
      assert.equal(journal.pending.length, 0)
      assert.match(journal.decisions[0].reason, /inconnu|manquante/)
    }
  }
})

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const route = gl ? '/merge_requests' : '/pulls'
  const setup = family => harness(provider, [family], { '/merge_requests/9/approvals': { approved_by: [] } })
  const target = { provider, host: gl ? 'gitlab.example.org' : 'github.com',
    repo: gl ? 'demo/sub/app' : 'demo/app', projectId: '12' }
  const branches = (source, base) => gl ? { source_branch: source, target_branch: base }
    : { head: { ref: source }, base: { ref: base } }
  const reviewers = ids => ({ [gl ? 'reviewers' : 'requested_reviewers']: ids.map(id =>
    ({ id, [gl ? 'username' : 'login']: 'identité-privée-' + id })) })

  for (const key of ['issue', 'pull']) {
    const pull = key === 'pull'
    const path = pull ? route : '/issues'
    const family = pull ? 'reviews' : 'issues'
    const body = gl ? 'description' : 'body'
    const full = {
      ...ticket(9), state: gl ? 'opened' : 'open', confidential: false, [body]: 'Description confidentielle',
      labels: ['important', 'à relire'], milestone: { title: 'Jalon privé' },
      assignees: ['une-personne', 'autre-personne'].map(name => ({ [gl ? 'username' : 'login']: name })),
      ...(pull ? { draft: true, ...reviewers([3, 5]), ...branches('travail', 'main'),
        ...(gl ? { sha: 'a'.repeat(40), detailed_merge_status: 'mergeable' }
          : { head: { ref: 'travail', sha: 'a'.repeat(40) } }) } : {}),
    }
    const reader = () => {
      const h = setup(family)
      return (row, options) => {
        h.replies.set(path, [row])
        return h.poll(options)
      }
    }

    test(provider + ' · ' + key + ' · le curseur conserve les champs omis sans conserver leur contenu', async () => {
      const poll = reader()
      const first = await poll(full)
      const saved = Object.values(first.state.streams[key].seen)[0]
      const bytes = JSON.stringify(saved.fields)
      for (const value of ['Description confidentielle', 'une-personne', 'Jalon privé', 'important', 'Ticket 9']) {
        assert.equal(bytes.includes(value), false)
      }
      assert.ok(bytes.length < 320)
      delete saved.fields
      const migrated = await poll(full, { state: first.state })
      assert.deepEqual(migrated.events, [])
      assert.equal(Object.values(migrated.state.streams[key].seen)[0].revision, saved.revision)
      for (const row of [
        { ...ticket(9), confidential: false },
        { ...full, labels: null, assignees: null, draft: null, head: null, sha: null },
        { ...full, labels: [null], assignees: [{}], detailed_merge_status: undefined, merge_status: 'can_be_merged' },
        { ...full, detailed_merge_status: 'checking' },
        { ...full, labels: [...full.labels].reverse().concat('important'), assignees: [...full.assignees].reverse() },
        full,
      ]) {
        const result = await poll(row)
        assert.deepEqual(result.events, [])
        assert.equal(Object.values(result.state.streams[key].seen)[0].change, 1)
      }
      const clear = { [body]: null, labels: [], milestone: null, assignees: [], ...(pull && { draft: false }) }
      const current = { ...full }
      for (const [field, value] of Object.entries(clear)) {
        current[field] = value
        assert.deepEqual((await poll(current)).events.map(e => e.action), ['updated'], field)
        assert.deepEqual((await poll(current)).events, [])
      }
      assert.deepEqual((await poll(full)).events.map(e => e.action), ['updated'])
    })

    const entry = result => Object.values(result.state.streams[key].seen)[0]
    const legacy = async poll => {
      const first = await poll(full)
      delete entry(first).fields
      if (entry(first).contribution) delete entry(first).contribution.mergeStatus
      return first.state
    }

    test(provider + ' · ' + key + ' · le premier sondage incomplet ne remplace pas le curseur historique', async () => {
      const poll = reader()
      const state = await legacy(poll)
      const revision = Object.values(state.streams[key].seen)[0].revision
      const omissions = [body, 'labels', 'milestone', 'assignees', ...(pull ? ['draft', gl ? 'sha' : 'head'] : [])]
      for (const name of omissions) {
        const row = { ...full }
        delete row[name]
        for (const result of [await poll(row, { state }), await poll(row)]) {
          assert.deepEqual(result.events, [], name)
          assert.equal(entry(result).revision, revision)
          assert.equal(entry(result).fields, undefined)
          assert.equal(entry(result).change, 1)
          assert.doesNotMatch(JSON.stringify(entry(result)), /confidentielle|Jalon privé|une-personne|important/)
        }
        const complete = await poll(full)
        assert.deepEqual(complete.events, [], name)
        assert.equal(entry(complete).revision, revision)
        assert.equal(entry(complete).partial, undefined)
        assert.ok(entry(complete).fields)
      }
    })

    test(provider + ' · ' + key + ' · la migration distingue une omission, un changement confirmé et un retrait', async () => {
      const poll = reader()
      const state = await legacy(poll)
      const modification = pull ? (gl ? { sha: 'b'.repeat(40) } : { head: { ...full.head, sha: 'b'.repeat(40) } })
        : { title: 'Nouvelle demande' }
      const changed = { ...full, ...modification }
      const empty = { ...changed, [body]: null, labels: [], assignees: [], milestone: null, draft: false }
      for (const complete of [changed, empty]) {
        assert.deepEqual((await poll(complete, { state })).events.map(e => e.action), ['updated'])
        assert.deepEqual((await poll(complete)).events, [])
        assert.deepEqual((await poll({ ...changed, [body]: undefined }, { state })).events, [])
        const confirmed = await poll(complete)
        assert.deepEqual(confirmed.events.map(e => e.action), ['updated'])
        assert.equal(entry(confirmed).partial, undefined)
        assert.deepEqual((await poll(complete)).events, [])
      }
      assert.deepEqual((await poll({ ...full, [body]: undefined }, { state })).events, [])
      const another = await poll({ ...changed, [body]: undefined })
      assert.deepEqual(another.events.map(e => e.action), ['updated'])
      assert.deepEqual((await poll({ ...changed, [body]: undefined })).events, [])
      assert.deepEqual((await poll(changed)).events, [])
      assert.deepEqual((await poll({ ...changed, [body]: 'Autre description' })).events.map(e => e.action), ['updated'])
    })

    test(provider + ' · ' + key + ' · une évolution datée ou déjà identifiable passe même pendant la migration', async () => {
      const poll = reader()
      const state = await legacy(poll)
      for (const [fields, action] of [
        [{ updated_at: instant(11) }, 'updated'], [{ state: 'closed' }, 'closed'],
        ...(pull ? [[reviewers([3, 7]), 'updated'], [branches('travail', 'stable'), 'updated']] : []),
      ]) {
        const row = { ...full, ...fields, [body]: undefined }
        const result = await poll(row, { state })
        assert.deepEqual(result.events.map(event => event.action), [action])
        assert.equal(entry(result).partial, undefined)
        assert.deepEqual((await poll(row)).events, [])
        assert.deepEqual((await poll({ ...row, [body]: full[body] })).events, [])
        assert.deepEqual((await poll({ ...row, [body]: null })).events.map(e => e.action), ['updated'])
      }
    })

    test(provider + ' · ' + key + ' · une modification pendant une omission rejoint sa copie du relais', async () => {
      const poll = reader()
      const rule = repositoryRule({ families: [family], delivery: 'inbox' })
      await poll(full)
      const row = { ...full, title: 'Nouveau titre' }
      const { events } = await poll({ ...row, [body]: undefined, labels: null, milestone: undefined })
      assert.deepEqual(events.map(e => e.title), [row.title])
      assert.deepEqual((await poll(row)).events, [])
      const hook = normalizeRepositoryHook({ target, key, row, action: 'edited', delivery: 'copie' })
      for (const pair of [[events[0], hook], [hook, events[0]]]) {
        let journal = {}
        for (const event of pair) {
          journal = repositoryBatch(JSON.parse(JSON.stringify(journal)), { events: [event], coverage: {} }, rule, instant(20))
        }
        assert.equal(journal.pending.length, 1)
        assert.equal(journal.duplicates, 1)
      }
      const cleared = await poll({ ...row, [body]: null })
      assert.deepEqual(cleared.events.map(e => e.action), ['updated'])
      assert.equal(repositoryBatch({}, { events: [...events, ...cleared.events], coverage: {} }, rule, instant(20)).pending.length, 2)
    })
  }

  test(provider + ' conserve les exclusions de brouillon et d’étiquette lors d’un nouveau commit', async () => {
    const h = setup('reviews')
    const poll = (sha, fields, comparisonRule) => {
      const head = gl ? { sha: sha.repeat(40) } : { head: { sha: sha.repeat(40) } }
      h.replies.set(route, [{ ...ticket(9), ...head, ...fields }])
      return h.poll({ comparisonRule })
    }
    for (const filters of [{ excludeLabels: ['priv*'] }, { drafts: false }]) {
      const rule = repositoryRule({ families: ['reviews'], delivery: 'inbox', ...filters })
      await poll('a', { draft: true, labels: ['privé'] }, rule)
      let journal = {}
      for (const [sha, fields] of [['b', {}], ['c', { labels: null, draft: null }]]) {
        const result = await poll(sha, fields, rule)
        assert.deepEqual(result.events, [])
        journal = repositoryBatch(journal, result, rule, instant(20))
        assert.deepEqual(journal.pending, [])
      }
      const denied = await poll('c', { labels: ['privé'], draft: true }, rule)
      assert.deepEqual(denied.events.map(event => event.sha), ['c'.repeat(40)])
      journal = repositoryBatch(journal, denied, rule, instant(20))
      assert.deepEqual(journal.pending, [])
      const allowed = { labels: [], draft: false }
      const cleared = await poll('c', allowed, rule)
      assert.equal(repositoryBatch(journal, cleared, rule, instant(21)).pending.length, 1)
      assert.deepEqual((await poll('d', {}, rule)).events, [])
      assert.deepEqual((await poll('d', {}, rule)).events, [])
      const confirmed = await poll('d', allowed, rule)
      assert.deepEqual(confirmed.events.map(event => event.sha), ['d'.repeat(40)])
      assert.deepEqual((await poll('d', allowed, rule)).events, [])
      const row = { ...ticket(9), ...allowed, ...(gl ? { sha: 'd'.repeat(40) } : { head: { sha: 'd'.repeat(40) } }) }
      const hook = normalizeRepositoryHook({ target, key: 'pull', row, action: 'edited', delivery: 'confirmée' })
      for (const events of [[hook, ...confirmed.events], [...confirmed.events, hook]]) {
        const batch = repositoryBatch({}, { events, coverage: {} }, rule, instant(21))
        assert.equal(batch.pending.length, 1)
        assert.equal(batch.duplicates, 1)
      }
      const reduced = normalizeRepositoryHook({ target, key: 'pull', row: { ...row, labels: null, draft: null },
        action: 'edited', delivery: 'partielle' })
      const pending = repositoryBatch({}, { events: [reduced], coverage: {} }, rule, instant(21))
      assert.deepEqual(pending.pending, [])
      assert.equal(repositoryBatch(pending, confirmed, rule, instant(21)).pending.length, 1)
      assert.deepEqual((await poll('e', {}, rule)).events, [])
      const modified = repositoryRule({ ...rule, delivery: 'notify' })
      assert.deepEqual((await poll('e', allowed, modified)).events, [])
      assert.deepEqual((await poll('e', allowed, rule)).events, [])
    }
  })

  test(provider + ' attend la confirmation des étiquettes sans perdre la création ni la rejouer', async () => {
    const h = setup('issues')
    const rule = repositoryRule({ families: ['issues'], delivery: 'inbox', actions: ['created'], excludeLabels: ['privé'] })
    const poll = () => h.poll({ comparisonRule: rule })
    await poll()
    for (const labels of [null, [null], undefined]) {
      h.replies.set('/issues', [{ ...ticket(9), labels, confidential: false }])
      assert.deepEqual((await poll()).events, [])
    }
    h.replies.set('/issues', [{ ...ticket(9), labels: ['public'], confidential: false }])
    const result = await poll()
    assert.deepEqual(repositoryBatch({}, result, rule, instant(20)).pending.map(e => e.action), ['created'])
    assert.deepEqual((await poll()).events, [])
  })

  test(provider + ' distingue les branches source et cible successives à date et commit fixes', async () => {
    const h = setup('reviews')
    const rule = repositoryRule({ families: ['reviews'], delivery: 'inbox' })
    const changes = []
    for (const [source, base] of [['début', 'main'], ['début', 'stable'], ['début', 'test'], ['fin', 'test'], ['suite', 'test']]) {
      const refs = branches(source, base)
      const row = { ...ticket(9), ...refs, ...(gl ? { sha: 'a'.repeat(40) } : { head: { ...refs.head, sha: 'a'.repeat(40) } }) }
      h.replies.set(route, [row])
      const { events, coverage } = await h.poll()
      assert.equal(coverage.reviews.status, 'active')
      if (base === 'main') assert.deepEqual(events, [])
      else {
        assert.equal(events.length, 1)
        const hook = normalizeRepositoryHook({ target, key: 'pull', row, action: 'edited', delivery: source + base })
        assert.deepEqual(contributionDetails(events[0]), contributionDetails(hook))
        changes.push([events[0], hook])
      }
    }
    for (const first of [0, 1]) {
      let journal = {}
      for (const pair of changes) for (const event of [pair[first], pair[1 - first]]) {
        journal = repositoryBatch(structuredClone(journal), { events: [event], coverage: {} }, rule, instant(20))
      }
      assert.equal(journal.pending.length, 4)
      assert.equal(journal.duplicates, 4)
    }
  })

  test(provider + ' conserve les relecteurs à la reprise et ignore l’ordre, les doublons et les listes absentes', async () => {
    const h = setup('reviews')
    const poll = (fields, options) => {
      h.replies.set(route, [{ ...ticket(9), ...fields }])
      return h.poll(options)
    }
    const prior = await poll(reviewers([3, 5]))
    const saved = Object.values(prior.state.streams.pull.seen)[0]
    delete saved.contribution
    const migrated = await poll(reviewers([3, 5]), { state: prior.state })
    assert.deepEqual(migrated.events, [])
    assert.equal(Object.values(migrated.state.streams.pull.seen)[0].revision, saved.revision)
    assert.deepEqual((await poll(reviewers([5, 3, 5]))).events, [])
    assert.deepEqual((await poll({})).events, [])
    assert.deepEqual((await poll({ [gl ? 'reviewers' : 'requested_reviewers']: [null] })).events, [])
    const changed = await poll(reviewers([3, 7]))
    assert.equal(changed.coverage.reviews.status, 'active')
    assert.deepEqual(changed.events.map(e => e.action), ['updated'])
    assert.equal(JSON.stringify(changed).includes('identité-privée'), false)
    assert.deepEqual((await poll(reviewers([]))).events.map(e => e.action), ['updated'])
    assert.deepEqual((await poll(reviewers([]))).events, [])
    if (!gl) {
      const teams = ids => ({ requested_teams: ids.map(id => ({ id, slug: 'équipe-privée' })) })
      assert.deepEqual((await poll(teams([2, 4]))).events, [])
      assert.deepEqual((await poll(teams([4, 2]))).events, [])
      const removed = await poll(teams([4]))
      assert.deepEqual(removed.events.map(e => e.action), ['updated'])
      assert.equal(JSON.stringify(removed).includes('équipe-privée'), false)
    }
  })

  test(provider + ' observe la partie non affichée des titres de tickets et de contributions à date égale', async () => {
    for (const key of ['issue', 'pull']) {
      const issue = key === 'issue'
      const h = setup(issue ? 'issues' : 'reviews')
      const prefix = 'x'.repeat(200)
      const poll = (suffix, options) => {
        h.replies.set(issue ? '/issues' : route, [{ ...ticket(9), title: prefix + suffix }])
        return h.poll(options)
      }
      const prior = await poll('')
      delete Object.values(prior.state.streams[key].seen)[0].contribution
      assert.deepEqual((await poll('', { state: prior.state })).events, [])
      const result = await poll('texte masqué')
      assert.equal(result.coverage[issue ? 'issues' : 'reviews'].status, 'active')
      assert.deepEqual(result.events.map(event => event.title), [prefix])
      const hook = normalizeRepositoryHook({ target, key, delivery: 'exemple', action: 'edited',
        row: { ...ticket(9), title: prefix + 'texte masqué', confidential: false } })
      assert.deepEqual(contributionDetails(hook), contributionDetails(result.events[0]))
      assert.equal(JSON.stringify([result, hook]).includes('texte masqué'), false)
      assert.deepEqual((await poll('texte masqué')).events, [])
      assert.equal((await poll('autre texte')).events.length, 1)
      assert.equal((await poll('')).events.length, 1)
    }
  })
}

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const rule = repositoryRule({ families: ['releases'], types: ['release'], delivery: 'inbox' })
  const at = instant(1)
  const target = { provider, host: gl ? 'gitlab.example.org' : 'github.com',
    repo: gl ? 'demo/sub/app' : 'demo/app', projectId: '12' }
  const release = (name, body) => ({ name, tag_name: 'v3', created_at: at, ...(gl
    ? { description: body, released_at: at } : { body, id: 45, published_at: at, draft: false }) })
  const hook = (row, delivery, action = 'edited') => normalizeRepositoryHook({
    target, key: 'release', delivery, row: { ...row, id: 45 }, action, receivedAt: instant(5),
  })
  const poll = async (h, item) => {
    h.replies.set('/releases', [item])
    return h.poll({ comparisonRule: rule, now: Date.parse(instant(5)) })
  }

  test(provider + ' distingue deux titres de version qui diffèrent après le texte affiché', async () => {
    const h = harness(provider, rule.families)
    const prefix = 'v'.repeat(201)
    const before = release(prefix + 'ancien', 'Notes')
    const after = release(prefix + 'nouveau', 'Notes')
    const prior = await poll(h, before)
    const change = await poll(h, after)
    assert.equal(change.events.length, 1)
    const [event] = change.events
    assert.equal(event.title, prefix.slice(0, 200))
    assert.notEqual(event.correlationKey, hook(before, 'initiale').correlationKey)
    const copy = hook(after, 'nouvelle')
    assert.equal(event.correlationKey, copy.correlationKey)
    const journal = repositoryBatch({ state: prior.state }, { ...change, events: [copy, event] }, rule, instant(6))
    assert.equal(journal.pending.length, 1)
    assert.equal(journal.duplicates, 1)
    assert.equal(JSON.stringify([journal, copy]).includes('nouveau'), false)
    assert.deepEqual((await poll(h, after)).events, [])
    assert.equal((await poll(h, release(prefix.slice(0, 200), 'Notes'))).events.length, 1)

    // Une ancienne installation n’avait pas d’empreinte au-delà du titre affiché.
    const legacy = structuredClone(prior.state)
    delete Object.values(legacy.streams.release.seen)[0].releaseTitleKey
    h.replies.set('/releases', [before])
    const restored = await h.poll({ state: legacy, comparisonRule: rule, now: Date.parse(instant(6)) })
    assert.deepEqual(restored.events, [])
    assert.equal((await poll(h, after)).events.length, 1)
  })

  test(provider + ' annonce le retour à une version quand une seule source a vu la modification intermédiaire', async () => {
    const h = harness(provider, rule.families)
    await h.poll({ comparisonRule: rule })
    const a = release('Version', 'A')
    const b = release('Version', 'B')
    const c = release('Version', 'C')
    const [first] = (await poll(h, a)).events
    const [next] = (await poll(h, b)).events
    const [back] = (await poll(h, a)).events
    const [last] = (await poll(h, c)).events
    const initial = hook(a, 'premier', 'created')
    const second = hook(b, 'suivant')
    const returned = hook(a, 'retour')
    for (const sequence of [
      [initial, first, next, returned, last],
      [first, initial, second, back, last],
    ]) {
      let journal = {}
      for (const [i, event] of sequence.entries()) {
        const batch = repositoryBatch(journal, { events: [event], coverage: {} }, rule, instant(6))
        assert.equal(batch.pending.length, [1, 1, 2, 3, 4][i])
        journal = JSON.parse(JSON.stringify(batch))
      }
      const replay = repositoryBatch(journal, { events: sequence, coverage: {} }, rule, instant(7))
      assert.equal(replay.pending.length, 4)
      assert.equal(replay.duplicates, 6)
    }
  })
}

const parutionsGitlab = repositoryRule({ families: ['releases'], types: ['release'], actions: ['published'], delivery: 'inbox' })
const versionGitlab = (n, tag = 'v1') => ({
  tag_name: tag, name: 'Version', description: 'Notes', created_at: instant(n), released_at: instant(n),
})
const avisVersion = (row, id, action = 'created') => normalizeRepositoryHook({
  target: { provider: 'gitlab', host: 'gitlab.example.org', repo: 'demo/sub/app', projectId: '12' },
  key: 'release', delivery: action + '-' + id, row: { ...row, id }, action, receivedAt: instant(12),
})

function suivreParutions() {
  const h = harness('gitlab', ['releases'])
  return async (n, rows, state) => {
    h.replies.set('/releases', rows)
    return h.poll({ now: Date.parse(instant(n)), comparisonRule: parutionsGitlab, ...(state ? { state } : {}) })
  }
}

for (const length of [200, 500]) {
  test('GitLab distingue les publications après ' + length + ' caractères de tag identiques', async () => {
    const lire = suivreParutions()
    const prefix = 'a/'.repeat(length / 2)
    const versions = [versionGitlab(3, prefix + 'x'), versionGitlab(3, prefix + 'y')]
    await lire(2, [])
    const { events, state } = await lire(4, versions)
    assert.equal(state.streams.release.size, 2)
    assert.equal(new Set(events.map(e => e.correlationKey)).size, 2)
    const hooks = versions.map((v, i) => avisVersion(v, 21 + i))
    assert.deepEqual(events.map(e => e.correlationKey), hooks.map(e => e.correlationKey))
    for (const sequence of [[...events, ...hooks], [...hooks, ...events]]) {
      const journal = repositoryBatch({}, { events: sequence, coverage: {} }, parutionsGitlab, instant(13), instant(1))
      assert.equal(journal.pending.length, 2)
      assert.equal(journal.duplicates, 2)
    }
    assert.deepEqual((await lire(5, versions.slice().reverse())).events, [])
  })
}

for (const sameDate of [false, true]) {
  test('GitLab signale la recréation du même tag ' + (sameDate ? 'à date de parution identique' : 'à une nouvelle date'), async () => {
    const lire = suivreParutions()
    const a = versionGitlab(3)
    const b = { ...versionGitlab(7), ...(sameDate ? { released_at: a.released_at } : {}) }
    await lire(2, [])
    const first = await lire(4, [a])
    assert.deepEqual((await lire(6, [])).events, [])
    const next = await lire(8, [b])
    assert.deepEqual(next.events.map(e => e.action), ['published'])
    assert.deepEqual((await lire(9, [a])).events, [], 'Ne pas revenir à une ancienne génération')
    assert.deepEqual((await lire(10, [b])).events, [])
    const before = avisVersion(a, 14)
    const removed = avisVersion(a, 14, 'deleted')
    const after = avisVersion(b, 15)
    for (const sequence of [
      [...first.events, ...next.events],
      [before, ...first.events, removed, ...next.events, after],
      [...first.events, before, removed, after, ...next.events],
      [before, after, ...first.events, ...next.events],
    ]) {
      let journal = {}
      for (const e of [...sequence, ...sequence]) {
        journal = JSON.parse(JSON.stringify(repositoryBatch(journal, { events: [e], coverage: {} },
          parutionsGitlab, instant(14), instant(1))))
      }
      assert.equal(journal.pending.length, 2, sequence.map(e => e.source).join(' → '))
    }
  })
}

test('GitLab apprend la date de création absente sans rejouer une version ni transformer une édition en parution', async () => {
  const lire = suivreParutions()
  const a = versionGitlab(3)
  const { state } = await lire(4, [a])
  delete Object.values(state.streams.release.seen)[0].releaseCreatedAt
  assert.deepEqual((await lire(5, [a], state)).events, [])
  const edited = { ...a, description: 'Notes corrigées', released_at: instant(7) }
  assert.deepEqual((await lire(8, [edited])).events.map(x => x.action), ['updated'])
  const plan = { ...versionGitlab(9), released_at: instant(13) }
  const created = await lire(10, [plan])
  assert.deepEqual(created.events.map(x => [x.action, x.status]), [['created', 'upcoming']])
  assert.deepEqual((await lire(14, [plan])).events.map(x => x.action), ['published'])
})

test('GitLab reprend un ancien curseur de tag tronqué sans rejouer la version ni absorber une autre publication', async () => {
  const prefix = 'a/'.repeat(250)
  const ancien = createHash('sha256').update(JSON.stringify(['release', null, prefix])).digest('hex').slice(0, 32)
  const a = versionGitlab(3, prefix + 'x')
  const b = versionGitlab(3, prefix + 'y')
  for (const ordre of [[a, b], [b, a]]) {
    const lire = suivreParutions()
    const { state } = await lire(4, [a])
    const stream = state.streams.release
    const [repere] = Object.values(stream.seen)
    delete repere.releaseCreatedAt
    stream.seen = { [ancien]: repere }
    const nouveau = await lire(5, ordre, JSON.parse(JSON.stringify(state)))
    assert.equal(nouveau.state.streams.release.size, 2)
    assert.equal(nouveau.state.streams.release.seen[ancien], undefined)
    assert.deepEqual(nouveau.events.map(e => e.correlationKey), [avisVersion(b, 23).correlationKey])
    assert.deepEqual((await lire(6, ordre)).events, [])
  }
})

// Un succès sur les tickets ne prouve pas que le relais des jalons est disponible.
for (const [provider, type] of [['github', 'label'], ['github', 'milestone'], ['gitlab', 'milestone']]) {
  const title = provider === 'github' ? 'GitHub' : 'GitLab'
  test(title + ' · la surveillance autonome de ' + type + ' exige le relais du projet vérifié', async () => {
    const h = harness(provider, ['issues'])
    const rule = repositoryRule({ families: ['issues'], types: [type], delivery: 'inbox' })
    const rest = await h.poll({ comparisonRule: rule })
    assert.deepEqual(h.calls.map(path => path.split('?')[0]), [h.base, h.base + '/issues'])
    assert.equal(rest.coverage.issues.status, 'partial')
    assert.match(rest.coverage.issues.reason, /relais/i)
    assert.equal(rest.sources.find(source => source.key === type)?.status, 'relay')
    const journal = repositoryBatch({}, rest, rule, instant(3))
    assert.equal(journal.complete, false)
    const projects = []
    const connected = await h.poll({ comparisonRule: rule, hasRelay(id) { projects.push(id); return true } })
    assert.deepEqual(projects, ['12'])
    assert.equal(connected.coverage.issues.status, 'active')
    assert.equal(connected.sources.find(source => source.key === type)?.status, 'relay')
    assert.equal(repositoryBatch(journal, connected, rule, instant(4)).complete, true)
    const removed = await h.poll({ comparisonRule: rule, hasRelay: false })
    assert.equal(removed.coverage.issues.status, 'partial')
    h.replies.set('/issues', { status: 403 })
    const denied = await h.poll({ comparisonRule: rule, hasRelay: true })
    assert.equal(denied.coverage.issues.status, 'forbidden')
    assert.match(denied.coverage.issues.reason, /403/)
    await h.poll({ comparisonRule: rule, expectedProjectId: 99, hasRelay(id) { projects.push(id); return true } })
    assert.deepEqual(projects, ['12'])
  })
}

test('GitHub · les motifs de type distinguent tickets, étiquettes autonomes et filtres usuels', async () => {
  const h = harness('github', ['issues'])
  for (const types of [[], ['issue'], ['iss*'], ['*']]) {
    const rule = repositoryRule({ families: ['issues'], types, labels: ['urgent'] })
    const result = await h.poll({ comparisonRule: rule })
    assert.equal(result.coverage.issues.status, 'active')
    assert.deepEqual(result.sources.map(s => s.key), ['issue'])
  }
  for (const types of [['lab*'], ['issue', 'label'], ['label', 'milestone']]) {
    const rule = repositoryRule({ families: ['issues'], types })
    const result = await h.poll({ comparisonRule: rule })
    assert.equal(result.coverage.issues.status, 'partial')
    assert.match(result.coverage.issues.reason, /relais/i)
    assert.equal(result.sources.filter(s => s.key === 'label').length, 1)
  }
})

test('Un filtre exclusif à une autre forge ne valide pas les flux lus à sa place', async () => {
  for (const [provider, family, types] of [
    ['github', 'reviews', ['mr']], ['github', 'reviews', ['approvals']], ['gitlab', 'reviews', ['pr']],
    ['gitlab', 'reviews', ['review']], ['gitlab', 'ci', ['check']], ['gitlab', 'issues', ['label']],
    ['gitlab', 'comments', ['discussion']], ['gitlab', 'releases', ['deploymentStatus']],
    ['github', 'activity', ['tagProtection']], ['gitlab', 'activity', ['ruleset']],
  ]) {
    const h = harness(provider, [family])
    const rule = repositoryRule({ families: [family], types, delivery: 'notify' })
    const result = await h.poll({ comparisonRule: rule, hasRelay: true })
    assert.equal(result.coverage[family].status, 'unsupported', provider + ' · ' + types)
    assert.equal(repositoryBatch({}, result, rule, instant(4)).complete, false)
  }
})

test('GitLab · une étiquette autonome indisponible ne bloque pas les tickets sélectionnés', async () => {
  const h = harness('gitlab', ['issues', 'reviews'])
  const rule = repositoryRule({ families: ['issues', 'reviews'], types: ['issue', 'label', 'mr', 'approvals'], delivery: 'inbox' })
  await h.poll({ comparisonRule: rule })
  h.replies.set('/issues', [{ id: 2, iid: 1, title: 'Nouveau', state: 'opened', created_at: instant(3) }])
  const result = await h.poll({ comparisonRule: rule, hasRelay: true })
  assert.equal(result.coverage.issues.status, 'partial')
  assert.match(result.coverage.issues.reason, /non pris en charge|incompatible/i)
  assert.equal(result.coverage.reviews.status, 'active')
  const journal = repositoryBatch({}, result, rule, instant(4))
  assert.deepEqual(journal.pending.map(e => e.type), ['issue'])
  assert.equal(journal.complete, false)
})

test('Les filtres d’une autre famille et les alias valides n’inventent pas un défaut de couverture', async () => {
  for (const [provider, family, types] of [
    ['github', 'reviews', ['pr', 'review']], ['gitlab', 'reviews', ['approvals']], ['gitlab', 'reviews', ['mr']],
    ['gitlab', 'ci', ['j*']], ['github', 'ci', ['pipeline']], ['gitlab', 'issues', ['issue']],
  ]) {
    const h = harness(provider, [family], { '/actions/runs': { workflow_runs: [] } })
    const rule = repositoryRule({ families: [family], types })
    const result = await h.poll({ comparisonRule: rule })
    assert.equal(result.coverage[family].status, 'active', provider + ' · ' + types)
  }
})

test('GitHub · le relais ne gomme ni les limites des fils ni les refus de lecture', async () => {
  const h = harness('github', ['comments'])
  const rule = repositoryRule({ families: ['comments'], types: ['reviewThread', 'discussion'] })
  const result = await h.poll({ comparisonRule: rule, hasRelay: true })
  assert.equal(result.coverage.comments.status, 'partial')
  assert.match(result.coverage.comments.reason, /suppression/i)
  assert.deepEqual(result.sources.filter(s => s.status === 'relay').map(s => s.key).sort(), ['discussion', 'reviewThread'])
  h.replies.set('/issues/comments', { status: 429, headers: { 'Retry-After': '37' } })
  const limited = await h.poll({ comparisonRule: rule })
  assert.equal(limited.coverage.comments.status, 'partial')
  assert.match(limited.coverage.comments.reason, /quota/i)
})

test('Un filtre sans correspondance ne valide pas les familles sélectionnées ni ne reproduit sa valeur', async () => {
  for (const types of [['lecture_impossible'], ['pr'], ['issue', 'lecture_impossible']]) {
    const h = harness('github', ['issues'])
    const rule = repositoryRule({ families: ['issues'], types })
    const result = await h.poll({ comparisonRule: rule, hasRelay: true })
    assert.equal(result.coverage.issues.status, types.includes('issue') ? 'partial' : 'unsupported')
    assert.doesNotMatch(result.coverage.issues.reason, /lecture_impossible/)
  }
})

test('Un motif commun ne rejette pas les types disponibles sur la forge choisie', async () => {
  for (const [provider, pattern] of [['gitlab', 'm*'], ['github', 'p*']]) {
    const h = harness(provider, ['reviews'])
    const rule = repositoryRule({ families: ['reviews'], types: [pattern] })
    const result = await h.poll({ comparisonRule: rule, hasRelay: false })
    assert.equal(result.coverage.reviews.status, 'active')
  }
})

test('La limite d’un filtre mixte indique le type indisponible sans recopier la saisie libre', async () => {
  for (const [provider, family, ok, absent] of [
    ['gitlab', 'ci', 'pipeline', 'check'], ['github', 'reviews', 'pr', 'mr'], ['gitlab', 'reviews', 'mr', 'pr'],
  ]) {
    const h = harness(provider, [family], { '/actions/runs': { workflow_runs: [] } })
    const comparisonRule = repositoryRule({ families: [family], types: [ok, absent, 'texte-libre'] })
    const { coverage } = await h.poll({ comparisonRule })
    assert.equal(coverage[family].status, 'partial')
    assert.ok(coverage[family].reason.includes('« ' + absent + ' »'), coverage[family].reason)
    assert.doesNotMatch(coverage[family].reason, /texte-libre/)
  }
})

// Une page de fond peut être plus ancienne que la dernière ligne évincée
// de la même passe, sans appartenir au stock du relevé précédent.
for (const provider of ['github', 'gitlab']) {
  for (const mode of ['vide', 'stock', 'égalité', 'refus', 'déplacement', 'stock à égalité', 'longue', 'longue à égalité']) {
    test(provider + ' · pages de fond après saturation de la liste de tickets · ' + mode, async () => {
      const same = mode.endsWith('égalité')
      const long = mode.startsWith('longue')
      const rows = Array.from({ length: mode.startsWith('stock') ? 2000 : 0 }, (_, i) => {
        const row = ticket(2000 - i)
        if (same) Object.assign(row, { id: 30000 - i, updated_at: instant(4000) })
        return row
      })
      const read = listing(rows, provider === 'gitlab')
      const h = harness(provider, ['issues'], { '/issues': read })
      const initial = await h.poll({ maxRequests: 60 })
      assert.deepEqual(initial.events, [])
      assert.equal(initial.state.streams.issue.ready, true)
      const before = rows.length
      const fresh = Array.from({ length: long ? 10105 : 2105 }, (_, i) => {
        const row = ticket(same ? 22000 - i : 9000 + i)
        row.created_at = row.updated_at = instant(same ? 4000 : 17000 - i)
        return row
      })
      rows.unshift(...fresh)
      let interrupted = false
      h.replies.set('/issues', page => {
        if (page === (long ? 102 : 22) && !interrupted) {
          interrupted = true
          if (mode === 'déplacement') rows.shift()
          return { status: mode === 'refus' || long ? 403 : 503 }
        }
        return read(page)
      })
      const events = []
      let completed = 0
      for (let i = 0; i < 36 && completed < 3; i++) {
        const r = await h.poll({ maxRequests: long ? 72 : 10 })
        const stream = r.state.streams.issue
        assert.ok(Object.keys(stream.ticketTail?.positions || {}).length <= 8000)
        assert.ok(stream.size <= 2000)
        assert.equal(Object.keys(stream.seen).length, stream.size)
        if (stream.page === 1 && !stream.recheck && !stream.rechecking) completed++
        if (completed) assert.equal(r.coverage.issues.status, 'partial')
        events.push(...r.events.map(e => e.number))
      }
      assert.equal(completed, 3)
      assert.equal(interrupted, true)
      assert.equal(events.length, fresh.length)
      assert.equal(new Set(events).size, events.length)
      assert.ok(events.every(n => n > before))
      assert.deepEqual(events.sort((a, b) => a - b), fresh.map(row => row.number).sort((a, b) => a - b))
    })
  }
}
