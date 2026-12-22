import assert from 'node:assert/strict'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents, normalizeRepositoryHook, repositoryAccess } from '../lib/repository-events.js'
import { collectRepositoryHooks, planRepositoryHooks, selectRepositoryHooks } from '../lib/repository-webhooks.js'
import { repositoryRule } from '../lib/repository-rules.js'

process.env.DSH_HOME = tempDir('droits-tickets-hote-')
process.env.DSH_SUPERAGENT_STATE = tempDir('droits-tickets-demarrage-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN', 'GL_TOKEN']) delete process.env[name]
const { __test, apply } = await import('../lib/index.js')
const tools = new Map(), routes = new Map()
const repo = 'demo/app'
const brand = { locale: 'fr', gitlabHosts: ['git.exemple.fr'] }
const ctx = {
  agents: { currentInitiator: () => ({ id: 'suivi' }), get: () => null },
  tools: { register: tool => tools.set(tool.name, tool) },
  webServer: { register: route => { routes.set(route.path, route); return () => {} } },
  get() {}, on() {}, inject() {}, effect(fn) { return fn() },
}
apply(ctx, brand)

const types = rows => (rows || []).map(row => row.type).sort()
const quota = { 'x-ratelimit-remaining': '0', 'retry-after': '60' }
const title = 'Ticket de test à accès restreint'
const contribution = 'Proposition de modification restreinte'

async function verifyViews(expected) {
  const url = '/session-superagent/state'
  const res = { statusCode: 200, setHeader() {}, end(text) { this.body = JSON.parse(text) } }
  await routes.get(url).handler({ method: 'GET', url: url + '?sessionId=suivi', headers: {} }, res)
  assert.equal(res.statusCode, 200)
  const panel = res.body.watchers[0].repositoryStatus
  const pages = []
  let cursor
  do {
    const page = JSON.parse(await tools.get('watch_status').execute({ format: 'json', cursor }))
    assert.ok(page.watchers[0]?.repositoryStatus)
    pages.push(page.watchers[0].repositoryStatus)
    cursor = page.page?.nextCursor
  } while (cursor && pages.length < 20)
  assert.ok(!cursor)
  for (const key of ['notifications', 'decisions']) {
    assert.deepEqual(types(panel[key]), [...expected].sort())
    assert.deepEqual(pages.flatMap(p => p[key] || []), panel[key] || [])
  }
  assert.equal(panel.unread || 0, expected.length)
  const content = JSON.stringify([res.body, pages])
  assert.equal(content.includes(title), expected.includes('issue'))
  assert.equal(content.includes(contribution), expected.includes('pr') || expected.includes('mr'))
}

async function fixture(provider, delivery = 'inbox', reviews = false) {
  process.env.DSH_SUPERAGENT_STATE = tempDir('droits-tickets-')
  process.env.GH_CONFIG_DIR = tempDir('droits-tickets-gh-')
  assertTempStateDir('droits-tickets')
  const gl = provider === 'gitlab'
  const host = gl ? brand.gitlabHosts[0] : 'github.com'
  const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const id = 'repo:demo/app#suivi'
  const restricted = gl ? 'vulnerability' : 'secretAlert'
  const pullType = gl ? 'mr' : 'pr'
  const all = ['issue', 'settings', restricted, ...(reviews ? [pullType, 'comment'] : [])]
  const families = ['issues', 'activity', ...(reviews ? ['reviews', 'comments'] : [])]
  const rule = repositoryRule({ families, types: all, delivery })
  const createdAt = new Date(Date.now() - 60000).toISOString()
  const watcher = { id, kind: 'repository', provider, repo, projectId: 12, sessionId: 'suivi',
    ...(gl ? { host } : {}), enabled: true, batchLimit: 5, createdAt, repositoryRule: rule }
  assert.equal(__test.writeState({ watchers: { [id]: watcher } }).writeError, undefined)
  const live = () => __test.readState().watchers[id].repositoryJournal
  const messages = []
  const agent = { id: 'suivi', status: 'running', followup: m => messages.push(m.content[0].text) }
  const timestamp = new Date().toISOString()
  const ticket = { id: 8, number: 8, iid: 8, title, created_at: timestamp, updated_at: timestamp }
  const pull = { ...ticket, id: 21, iid: 11, number: 11, title: contribution, project_id: 12 }
  const note = { id: 31, created_at: timestamp, updated_at: timestamp, body: 'Texte non conservé',
    ...(gl ? { project_id: 12, noteable_type: 'MergeRequest', noteable_id: 21, noteable_iid: 11 }
      : { pull_request_url: 'https://api.github.com/repos/demo/app/pulls/11' }) }
  const alert = gl ? { id: 9, project_id: 12, state: 'detected' } : { number: 9, state: 'open' }
  const target = { provider, host, repo, projectId: '12' }
  const event = normalizeRepositoryHook({ target, key: reviews ? 'pull' : 'issue', delivery: 'arrivee', action: 'created',
    actor: 'membre', receivedAt: timestamp, row: { ...ticket, id: 10, number: 10, iid: 10, confidential: false, title: 'Titre du relais' } })
  let current
  async function poll({ initial = false, lower = false, projectStatus = 200, projectQuota = false, issueQuota = false,
    issueStatus = 200, alertStatus = 200, pullStatus = 200, pullQuota = false, relay = false, readList, collect } = {}) {
    if (relay === 'historique') delete event.projectVisible
    const permissions = gl ? { project_access: { access_level: lower ? 10 : 40 } }
      : { pull: true, push: !lower, admin: !lower }
    const project = { id: 12, [gl ? 'path_with_namespace' : 'full_name']: repo, permissions,
      description: initial ? 'Texte initial' : 'Révision confidentielle' }
    const paths = []
    current = __test.readState().watchers[id]
    await __test.pollRepository({ agents: { get: () => agent } }, current, 60000, brand, {
      collect,
      ...(relay && {
        relay: { token: 'fictif', endpoint: 'https://relais.example.org' },
        fetchImpl: typeof relay === 'function' ? relay : async url => Response.json({ schemaVersion: 1, target, after: 1,
          events: new URL(url).searchParams.get('after') === '0' ? [event] : [] }),
      }),
      accountRequest: async () => ({ status: 200, data: { id: 35, username: 'membre', login: 'membre' } }),
      request: async path => {
        paths.push(path)
        if (path === root) return { status: projectStatus, data: project, headers: projectQuota ? quota : {} }
        const key = path.slice(root.length + 1).split('?')[0]
        if (readList && (key === 'issues' || key === (gl ? 'merge_requests' : 'pulls'))) {
          const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
          return readList(key === 'issues' ? 'issue' : 'pull', page, key === 'issues' ? ticket : pull)
        }
        if (key === 'issues') return { status: issueStatus, headers: issueQuota ? quota : {}, data: initial ? [] : [ticket] }
        if (key === (gl ? 'merge_requests' : 'pulls')) {
          return { status: pullStatus, headers: pullQuota ? quota : {}, data: initial ? [] : [pull] }
        }
        if (key === (gl ? 'merge_requests/11/notes' : 'pulls/comments')) {
          return { status: 200, data: initial ? [] : [note] }
        }
        if (key === 'merge_requests/11/approvals') return { status: 200, data: { iid: 11, approved_by: [] } }
        if (key === (gl ? 'vulnerabilities' : 'secret-scanning/alerts')) {
          return { status: alertStatus, data: initial ? [] : [{ ...alert, created_at: timestamp }] }
        }
        return { status: 200, data: [] }
      },
    })
    if (projectQuota) assert.deepEqual(paths, [root])
    assert.doesNotMatch(JSON.stringify(live()), /Révision confidentielle/)
    return live()
  }
  await poll({ initial: true })
  const populated = await poll()
  assert.deepEqual(types(populated.decisions), [...all].sort())
  assert.deepEqual(messages, [])
  agent.status = 'idle'
  return { poll, messages, restricted, all, pullType, target, timestamp, current: () => current }
}

for (const provider of ['github', 'gitlab']) {
  for (const status of [403, 404, 410]) {
    test(provider + ' · refus ' + status + ' des tickets maintenu pendant un quota puis levé après relecture', async () => {
      const h = await fixture(provider)
      await verifyViews(h.all)
      const denied = await h.poll({ issueStatus: status, alertStatus: 404 })
      assert.deepEqual(types(denied.inbox), [...h.all].sort())
      await verifyViews(['settings'])
      await h.poll({ projectQuota: true })
      await verifyViews(['settings'])
      await h.poll({ issueStatus: 503 })
      await verifyViews(['settings', h.restricted])
      const restored = await h.poll()
      await verifyViews(h.all)
      assert.deepEqual(restored.inbox.map(r => r.notificationId), denied.inbox.map(r => r.notificationId))
    })
  }

  test(provider + ' · après une baisse des droits, le seul accès au projet ne suffit pas pour livrer le ticket', async () => {
    const h = await fixture(provider, 'notify')
    for (const options of [{ projectQuota: true }, { projectQuota: true }, { issueStatus: 503 }]) {
      const waiting = await h.poll({ lower: true, ...options })
      assert.ok(waiting.pending.some(row => row.type === 'issue'))
      assert.ok(!h.messages.some(text => text.includes(title)))
      assert.ok(!waiting.state.refusals?.issue)
    }
    assert.ok(h.messages.some(text => text.includes('Description du dépôt')))
    await h.poll({ lower: true })
    await h.poll({ lower: true })
    assert.equal(h.messages.filter(text => text.includes(title)).length, 1)
  })

  test(provider + ' · un quota sur /issues diffère le ticket sans inscrire un refus permanent', async () => {
    const h = await fixture(provider)
    for (const status of [403, 429]) {
      const deferred = await h.poll({ issueStatus: status, issueQuota: true })
      assert.ok(!deferred.state.refusals?.issue)
      await verifyViews(['settings', h.restricted])
      await h.poll({ projectQuota: true })
      await verifyViews(['settings'])
      await h.poll()
      await verifyViews(h.all)
    }
  })

  test(provider + ' · un 404 de liste retient le titre du relais et la position, puis reprend une fois', async () => {
    const h = await fixture(provider)
    const refused = await h.poll({ issueStatus: 404, relay: true })
    assert.equal(refused.hookAfter, 0)
    assert.doesNotMatch(JSON.stringify(refused), /Titre du relais/)
    await verifyViews(['settings', h.restricted])
    await h.poll({ relay: true })
    const restored = await h.poll({ relay: true })
    assert.equal(restored.hookAfter, 1)
    assert.equal(restored.inbox.filter(row => row.title === 'Titre du relais').length, 1)
  })
}

test('GitHub · un parent de revue introuvable ne ferme pas la liste des demandes de fusion', async () => {
  const root = 'repos/demo/app'
  const paths = []
  const result = await collectRepositoryEvents({
    provider: 'github', repo, families: ['reviews'], accountId: 35,
    request: async path => {
      paths.push(path.split('?')[0])
      if (path === root) return { status: 200, data: { id: 12, full_name: repo } }
      if (path.startsWith(root + '/pulls?')) return { status: 200, data: [{ id: 7, number: 7, title: 'Contribution' }] }
      return { status: 404 }
    },
  })
  assert.ok(paths.includes(root + '/pulls/7/reviews'))
  assert.ok(!result.state.refusals?.review)
  assert.ok(repositoryAccess(result).allowed({ family: 'reviews', type: 'review' }))
})

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · aucune autorisation implicite avant la première lecture valide des tickets', async () => {
    const gl = provider === 'gitlab'
    const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
    const row = { family: 'issues', type: 'issue', title }
    const settings = { family: 'activity', type: 'settings' }
    const rule = repositoryRule({ families: ['activity', 'issues'], types: ['settings', 'issue'] })
    let state
    async function read(issues, expected, maxRequests = 12) {
      const result = await collectRepositoryEvents({
        provider, repo, families: rule.families, comparisonRule: rule, state, maxRequests,
        request: async path => {
          if (path === root) return { status: 200, data: { id: 12, description: 'test' } }
          return path.startsWith(root + '/issues?') ? issues : { status: 200, data: [] }
        },
      })
      state = result.state
      assert.equal(repositoryAccess(result).allowed(row), expected)
      assert.ok(repositoryAccess(result).allowed(settings))
    }
    const ok = { status: 200, data: [] }
    await read(ok, false, 1)
    await read({ status: 503 }, false)
    await read(ok, true)
    await read(ok, true, 1)
    await read({ status: 503 }, true)
    await read({ status: 200, data: { invalid: true } }, false)
    await read(ok, true)
  })
}

test('GitHub · un 404 de liste des versions reste limité aux versions pendant la rotation', async () => {
  const versions = { family: 'releases', type: 'release' }
  const deployments = { family: 'releases', type: 'deployment' }
  const rule = repositoryRule({ families: ['releases'], types: ['release', 'deployment'] })
  let state
  for (const [status, maxRequests, allowed] of [[404, 12, false], [200, 1, false], [200, 12, true]]) {
    const result = await collectRepositoryEvents({
      provider: 'github', repo, families: rule.families, comparisonRule: rule, state, maxRequests,
      request: async path => {
        if (path === 'repos/demo/app') return { status: 200, data: { id: 12, full_name: repo } }
        return { status: path.includes('/releases?') ? status : 200, data: [] }
      },
    })
    state = result.state
    assert.equal(repositoryAccess(result).allowed(versions), allowed)
    assert.ok(repositoryAccess(result).allowed(deployments))
  }
})

for (const provider of ['github', 'gitlab']) {
  for (const status of [403, 404, 410]) {
    test(provider + ' · refus ' + status + ' d’une liste de contributions, commentaires de revue inclus', async () => {
      const h = await fixture(provider, 'inbox', true)
      await verifyViews(h.all)
      const denied = await h.poll({ pullStatus: status })
      assert.equal(denied.state.refusals.pull.list, status)
      assert.deepEqual(types(denied.inbox), [...h.all].sort())
      await verifyViews(['issue', 'settings', h.restricted])
      await h.poll({ projectQuota: true })
      await verifyViews(['issue', 'settings'])
      await h.poll({ pullStatus: 503 })
      await verifyViews(['issue', 'settings', h.restricted])
      const restored = await h.poll()
      await verifyViews(h.all)
      assert.deepEqual(restored.inbox.map(r => r.notificationId), denied.inbox.map(r => r.notificationId))
    })
  }

  test(provider + ' · une baisse des droits suspend la contribution et son commentaire jusqu’à relecture', async () => {
    const h = await fixture(provider, 'notify', true)
    const limited = await h.poll({ lower: true, projectQuota: true })
    assert.deepEqual(types(limited.pending), h.all.filter(type => type !== 'settings').sort())
    const waiting = await h.poll({ lower: true, pullStatus: 503 })
    assert.deepEqual(types(waiting.pending), [h.pullType, 'comment'].sort())
    assert.ok(!waiting.state.refusals?.pull)
    assert.ok(!h.messages.some(text => text.includes(contribution) || text.includes('Commentaire 31')))
    assert.ok(h.messages.some(text => text.includes(title)))
    await h.poll({ lower: true })
    await h.poll({ lower: true })
    assert.equal(h.messages.filter(text => text.includes(contribution)).length, 1)
    assert.equal(h.messages.filter(text => text.includes('Commentaire 31')).length, 1)
  })

  test(provider + ' · le quota des contributions ne crée pas de refus durable et retient le relais', async () => {
    const h = await fixture(provider, 'inbox', true)
    const limited = await h.poll({ pullStatus: 403, pullQuota: true, relay: true })
    assert.ok(!limited.state.refusals?.pull)
    assert.equal(limited.hookAfter, 0)
    assert.doesNotMatch(JSON.stringify(limited), /Titre du relais/)
    await verifyViews(['issue', 'settings', h.restricted])
    await h.poll({ projectQuota: true })
    await verifyViews(['issue', 'settings'])
    await h.poll({ relay: true })
    const restored = await h.poll({ relay: true })
    await verifyViews([...h.all, h.pullType])
    assert.equal(restored.hookAfter, 1)
    assert.equal(restored.inbox.filter(row => row.title === 'Titre du relais').length, 1)
  })
}

test('GitLab · une ancienne livraison sans visibilité signale une lacune sans retenir les autres sources', async () => {
  const h = await fixture('gitlab')
  const journal = await h.poll({ relay: 'historique' })
  assert.equal(journal.hookAfter, 1)
  assert.match(journal.hookStatus, /Visibilité.*GitLab/)
  assert.equal(journal.coverage.issues.status, 'partial')
  assert.match(journal.coverage.issues.reason, /Visibilité/)
  assert.doesNotMatch(journal.coverage.activity.reason || '', /Visibilité/)
  assert.doesNotMatch(JSON.stringify(journal), /Titre du relais/)
  assert.equal(journal.inbox.filter(row => row.title === title).length, 1)
})

for (const provider of ['github', 'gitlab']) {
  for (const status of [403, 429]) {
    test(provider + ' · le quota HTTP ' + status + ' reste visible pendant la suspension des notifications', async () => {
      const h = await fixture(provider, 'notify')
      await h.poll({ issueStatus: status, issueQuota: true })
      const state = h.current()
      assert.ok(Date.parse(state.nextAt) > Date.now())
      assert.equal(state.deferReason, 'ratelimit')
      assert.match(state.lastDeferred, /quota|limite.*requêtes/i)
      assert.match(state.lastDeferred, /Délai minimal de 60 s/)
      assert.doesNotMatch(state.lastDeferred, /droits|tentative dans/)
      assert.ok(!h.messages.some(text => text.includes(title)))
      await h.poll()
      assert.notEqual(h.current().deferReason, 'ratelimit')
      assert.equal(h.messages.filter(text => text.includes(title)).length, 1)
    })
  }
}

function mixedRelay(h) {
  const { target, timestamp } = h
  const positions = []
  const rows = []
  const stream = {
    positions, generation: 'c'.repeat(32), skip: 0, fail: false,
    append(type, n) {
      rows.push({ ...target, id: 'relais-' + n, source: 'webhook', receivedAt: timestamp, at: timestamp,
        type, family: type === 'issue' ? 'issues' : type === 'settings' ? 'activity' : 'reviews',
        title: 'Modification du relais nº ' + n, resourceId: String(100 + n), correlationKey: 'action-' + n,
        action: 'created', projectVisible: true })
    },
    async read(url) {
      const after = Number(new URL(url).searchParams.get('after'))
      positions.push(after)
      const identity = { schemaVersion: 1, target, generation: stream.generation }
      if (stream.fail) return new Response(null, { status: 503 })
      if (after < stream.skip) return Response.json({ ...identity, requestedAfter: after, resumeAfter: stream.skip,
        first: stream.skip + 1, last: rows.length, count: rows.length - stream.skip }, { status: 410 })
      const events = rows.slice(after, after + 25)
      return Response.json({ ...identity, events, after: after + events.length, hasMore: after + events.length < rows.length })
    },
  }
  return stream
}

const hooks = journal => journal.inbox.filter(row => row.id.startsWith('relais-')).map(row => row.id)

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · les pages suivantes du relais progressent pendant un refus et seule la source retardée reprend', async () => {
    const h = await fixture(provider, 'inbox', true)
    const stream = mixedRelay(h)
    const blocked = { relay: stream.read, issueStatus: 403 }
    for (let n = 1; n <= 53; n++) stream.append([1, 26, 52].includes(n) ? 'issue' : h.pullType, n)
    await h.poll(blocked)
    await h.poll(blocked)
    const last = await h.poll(blocked)
    assert.deepEqual(stream.positions, [0, 25, 50])
    assert.equal(hooks(last).length, 50)
    assert.doesNotMatch(JSON.stringify(last), /"relais-(1|26|52)"|Modification du relais nº (1|26|52)"/)
    assert.equal(last.hookAfter, 0)
    assert.match(last.hookStatus, /droits/)
    assert.doesNotMatch(last.coverage.reviews.reason || '', /Relais en attente/)
    const before = last.duplicates || 0
    const recovering = await h.poll({ relay: stream.read })
    assert.deepEqual(hooks(recovering).slice(-1), ['relais-1'])
    assert.match(recovering.hookStatus, /Suite/)
    await h.poll({ relay: stream.read })
    const restored = await h.poll({ relay: stream.read })
    assert.equal(hooks(restored).length, 53)
    assert.equal(new Set(hooks(restored)).size, 53)
    assert.equal(restored.duplicates || 0, before)
    assert.equal(restored.hookAfter, 53)
    assert.equal(restored.hookBacklog, undefined)
    assert.equal(restored.hookStatus, 'À jour')
    assert.deepEqual(stream.positions, [0, 25, 50, 0, 25, 50])
  })

  test(provider + ' · deux reprises indépendantes, une panne et un changement de journal', async () => {
    const h = await fixture(provider, 'inbox', true)
    const stream = mixedRelay(h)
    const poll = overrides => h.poll({ relay: stream.read, ...overrides })
    stream.append('settings', 1)
    stream.append('issue', 2)
    stream.append(h.pullType, 3)
    const first = await poll({ issueStatus: 403, pullStatus: 403 })
    assert.deepEqual(hooks(first), ['relais-1'])
    stream.fail = true
    const failed = await poll({ pullStatus: 403 })
    assert.deepEqual(failed.hookBacklog, first.hookBacklog)
    stream.fail = false
    stream.generation = 'a'.repeat(32)
    const reset = await poll({})
    assert.deepEqual(reset.hookBacklog, first.hookBacklog)
    assert.equal(reset.coverageGaps[0].code, 'reset')
    stream.generation = 'c'.repeat(32)
    stream.append('settings', 4)
    const some = await poll({ pullStatus: 403 })
    assert.deepEqual(hooks(some), ['relais-1', 'relais-2', 'relais-4'])
    assert.equal(some.hookAfter, 2)
    assert.doesNotMatch(JSON.stringify(some), /relais-3/)
    const all = await poll({})
    assert.deepEqual(hooks(all), ['relais-1', 'relais-2', 'relais-4', 'relais-3'])
    assert.deepEqual(stream.positions, [0, 1, 1, 1, 2])
  })

  test(provider + ' · une expiration pendant le refus signale la lacune sans redécider les lignes conservées', async () => {
    const h = await fixture(provider)
    const stream = mixedRelay(h)
    for (const n of [1, 2, 3, 4]) stream.append(n % 2 ? 'issue' : 'settings', n)
    const first = await h.poll({ issueStatus: 403, relay: stream.read })
    assert.deepEqual(hooks(first), ['relais-2', 'relais-4'])
    stream.skip = 2
    const resumed = await h.poll({ relay: stream.read })
    assert.deepEqual(stream.positions, [0, 0, 2])
    assert.deepEqual(hooks(resumed), ['relais-2', 'relais-4', 'relais-3'])
    assert.equal(resumed.duplicates || 0, first.duplicates || 0)
    assert.equal(resumed.hookAfter, 4)
    assert.equal(resumed.hookBacklog, undefined)
    assert.equal(resumed.coverageGaps[0].code, 'retention')
  })
}

test('Relais · même famille, deux types soumis à des droits différents et refus alternés', () => {
  const families = ['activity']
  const rows = ['wiki', 'member', 'wiki', 'member'].map((type, i) => ({ family: 'activity', type, id: i + 1 }))
  const pass = (journal, refused, end) => {
    const { allowed } = repositoryAccess({ state: { provider: 'github', refusals: { [refused]: { list: 403 } } } })
    const plan = planRepositoryHooks(journal, families, allowed)
    const feed = { generation: 'c'.repeat(32), events: rows.slice(plan.after, end), after: end,
      positions: rows.slice(plan.after, end).map(row => row.id) }
    const result = selectRepositoryHooks(plan, feed, families, allowed)
    return { hookBacklog: result.backlog, hookAfter: result.after, ids: result.events.map(row => row.id) }
  }
  const first = pass({}, 'event', 2)
  assert.deepEqual(first.ids, [2])
  const second = pass(first, 'member', 4)
  assert.deepEqual(second.ids, [1, 3])
  assert.equal(second.hookAfter, 3)
  assert.deepEqual(pass(second, 'event', 4), { hookBacklog: undefined, hookAfter: 4, ids: [4] })
})

test('Relais · la position tient compte du décalage initial et des lignes masquées', async () => {
  const h = await fixture('gitlab')
  const { target, timestamp: since } = h
  const rows = ['redacted', 'issue', 'issue'].map((type, i) => ({
    ...target, source: 'webhook', type, family: i ? 'issues' : 'activity', projectVisible: i === 2,
    receivedAt: since, id: 'livraison-' + i, correlationKey: 'essai-' + i,
  }))
  const feed = await collectRepositoryHooks({ ...target, endpoint: 'https://relais.example.org', token: 'fictif',
    includePositions: true, since, fetchImpl: async () => Response.json({ schemaVersion: 1, generation: 'c'.repeat(32),
      target, since, from: 55, after: 58, hasMore: false, events: rows }) })
  assert.equal(feed.ok, true)
  assert.deepEqual(feed.positions, [58])
  assert.equal(feed.visibilityUnknown, true)
  const batch = selectRepositoryHooks({ through: 0, waiting: [] }, feed, ['issues'], () => false)
  assert.equal(batch.after, 57)
  assert.deepEqual(batch.events, [])
  assert.deepEqual(batch.backlog, { through: 58, waiting: [{ family: 'issues', type: 'issue', after: 57 }] })
})

test('Relais · une copie raccourcie de même génération ne confirme aucune reprise', async () => {
  const h = await fixture('github')
  const stream = mixedRelay(h)
  stream.append('issue', 1)
  stream.append('settings', 2)
  const prior = await h.poll({ issueStatus: 403, relay: stream.read })
  const shorter = mixedRelay(h)
  shorter.append('issue', 1)
  const journal = await h.poll({ relay: shorter.read })
  assert.deepEqual(journal.hookBacklog, prior.hookBacklog)
  assert.deepEqual(hooks(journal), ['relais-2'])
  assert.equal(journal.coverageGaps[0].code, 'reset')
})

test('Relais · sans génération la première page et ses reçus restent en attente', async () => {
  const h = await fixture('github')
  const stream = mixedRelay(h)
  stream.generation = undefined
  stream.append('issue', 1)
  stream.append('settings', 2)
  await h.poll({ issueStatus: 403, relay: stream.read })
  const waiting = await h.poll({ issueStatus: 403, relay: stream.read })
  assert.deepEqual(waiting.hookHeld, ['relais-2'])
  assert.equal(waiting.hookBacklog, undefined)
  const done = await h.poll({ relay: stream.read })
  assert.deepEqual(stream.positions, [0, 0, 0])
  assert.equal(done.hookAfter, 2)
  assert.deepEqual(hooks(done), ['relais-2', 'relais-1'])
})

test('Relais · un type absent ou inconnu laisse les lectures directes se poursuivre sans avancer la page', async () => {
  const h = await fixture('github')
  const stream = mixedRelay(h)
  stream.append('settings', 1)
  stream.append('issue', 2)
  for (const type of [undefined, 'valeur-non-reconnue']) {
    const journal = await h.poll({ issueStatus: 403, relay: async url => {
      const body = await (await stream.read(url)).json()
      body.events[1].type = type
      return Response.json(body)
    } })
    assert.match(journal.hookStatus, /Type inconnu/)
    assert.equal(journal.hookAfter, 0)
    assert.deepEqual(hooks(journal), [])
    assert.doesNotMatch(JSON.stringify(journal), /valeur-non-reconnue/)
    assert.ok(journal.state.refusals.issue)
    assert.ok(journal.requests > 0)
  }
  assert.deepEqual(hooks(await h.poll({ relay: stream.read })), ['relais-1', 'relais-2'])
})

for (const provider of ['github', 'gitlab']) {
  for (const source of ['issue', 'pull']) {
    const label = source === 'issue' ? 'tickets' : 'demandes de fusion'
    test(provider + ' · ' + label + ' · masquage après refus de la première page jusqu’à relecture complète', async () => {
      const h = await fixture(provider, 'inbox', true)
      const pages = []
      const read = reply => h.poll({ readList(key, page, row) {
        if (key !== source) return { status: 200, data: [row] }
        pages.push(page)
        return page === 1 ? reply(row) : { status: 200, data: [] }
      } })
      const limited = row => ({ status: 200, data: [row], headers: { ...quota, 'x-next-page': '2' } })
      const begun = await read(limited)
      assert.equal(begun.state.streams[source].page, 2)
      const ids = begun.inbox.map(r => r.notificationId)
      for (const status of [403, 403, 401, 404, 410]) {
        pages.length = 0
        const denied = await read(() => ({ status }))
        assert.deepEqual(pages, [1])
        assert.equal(denied.state.refusals[source].list, status)
        assert.deepEqual(denied.inbox.map(r => r.notificationId), ids)
        await verifyViews(['settings', source === 'issue' ? h.pullType : 'issue', h.restricted])
      }
      pages.length = 0
      for (let i = 0; i < 2; i++) {
        const recovering = await read(limited)
        assert.equal(recovering.state.refusals[source].list, 410)
        assert.equal(recovering.state.streams[source].page, 2)
      }
      const restored = await read(limited)
      assert.deepEqual(pages, [1, 1, 2])
      assert.ok(!restored.state.refusals?.[source])
      assert.deepEqual(restored.inbox.map(r => r.notificationId), ids)
      await verifyViews(h.all)
    })
  }
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · après refus, la date du relevé précédent et une dernière page répétée ne prouvent pas le retour des droits', async () => {
    const row = n => ({ id: n, number: n, iid: n, title, updated_at: new Date(Date.UTC(2026, 0, n)).toISOString() })
    const more = { 'x-next-page': '2' }
    let state
    async function read(first, last, expected, pages) {
      const reads = []
      const result = await collectRepositoryEvents({
        provider, repo, families: ['issues'], state,
        request: async path => {
          if (!path.includes('/issues?')) return { status: 200, data: { id: 12 } }
          const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
          reads.push(page)
          return page === 1 ? { status: 200, data: first.map(row), headers: last ? more : {} } : last
        },
      })
      state = result.state
      assert.deepEqual(reads, pages)
      assert.equal(repositoryAccess(result).allowed({ family: 'issues', type: 'issue' }), expected)
      assert.equal(state.refusals?.issue?.list, expected ? undefined : 403)
    }
    await read([4], null, true, [1])
    await read([7, 5], { status: 403 }, false, [1, 2])
    // Une ancienne installation ou un lot abandonné peut avoir gardé la suite.
    Object.assign(state.streams.issue, { page: 2, advance: true })
    delete state.streams.issue.rechecking
    await read([7, 3], { status: 403 }, false, [1, 2])
    await read([7, 3], { status: 200, data: [row(7), row(3)] }, false, [1, 2])
    await read([7, 3], { status: 200, data: [row(2)] }, true, [1, 2])
  })
}

for (const provider of ['github', 'gitlab']) {
  for (const mode of ['lecture concurrente', 'lot rejeté']) {
    test(provider + ' · refus répété pendant une reprise avec ' + mode, async () => {
      const h = await fixture(provider)
      await h.poll({ issueStatus: 403 })
      const limited = () => h.poll({ readList: (_, page, row) =>
        ({ status: 200, data: [row], headers: { ...quota, 'x-next-page': '2' } }) })
      await limited()
      const before = await limited()
      assert.equal(before.state.streams.issue.advance, true)
      const pages = []
      const denied = await h.poll({
        readList(_, page) {
          pages.push(page)
          return { status: 403 }
        },
        async collect(options) {
          const result = await collectRepositoryEvents(options)
          if (mode === 'lot rejeté') result.events.push({ type: 'issue', family: 'issues' })
          else {
            const saved = __test.writeState({}, { ackWatcher: { id: h.current().id, settle(w) {
              const journal = w.repositoryJournal
              const inbox = journal.inbox.filter(row => row.type !== 'settings')
              return { ...w, repositoryJournal: { ...journal, inbox, revision: journal.revision + 1 } }
            } } })
            assert.equal(saved.writeError, undefined)
          }
          return result
        },
      })
      assert.deepEqual(pages, [2])
      assert.equal(denied.state.refusals.issue.list, 403)
      if (mode === 'lot rejeté') assert.ok(h.current().lastError)
      const next = await h.poll({ readList(_, page) {
        pages.push(page)
        return page === 1 ? { status: 403 } : { status: 200, data: [] }
      } })
      assert.deepEqual(pages, [2, 1])
      assert.equal(next.state.refusals.issue.list, 403)
      const kept = mode === 'lot rejeté' ? h.all : h.all.filter(type => type !== 'settings')
      assert.deepEqual(types(next.inbox), kept.sort())
      assert.deepEqual(types((await h.poll()).inbox), kept)
    })
  }
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · page suivante obligatoire malgré un attribut placé avant la relation, refus des cycles et des totaux contradictoires', async () => {
    let state
    const ok = (id, headers = {}) => ({ status: 200, data: [{ id, number: id, iid: id, title }], headers })
    const next = ok(1, { link: '<https://ailleurs.invalid/>; type="text/html"; rel="next"' })
    const denied = { status: 403 }
    async function read(steps, expected, allowed = false) {
      const reads = []
      const result = await collectRepositoryEvents({
        provider, repo, families: ['issues'], state,
        request: async path => {
          if (!path.includes('/issues?')) return { status: 200, data: { id: 12 } }
          const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
          reads.push(page)
          return steps[page - 1] || denied
        },
      })
      state = result.state
      assert.deepEqual(reads, expected)
      assert.equal(repositoryAccess(result).allowed({ family: 'issues', type: 'issue' }), allowed)
    }
    await read([ok(1)], [1], true)
    await read([denied], [1])
    await read([next, denied], [1, 2])
    await read([ok(1, { link: '<https://ailleurs.invalid/>; title="Suite, liste"; rel="alternate next"' }), denied], [1, 2])
    await read([next, ok(2, { 'x-next-page': '3' }), ok(1)], [1, 2, 3])
    await read([ok(1, { 'x-total-pages': '2', 'x-total': '2', 'x-next-page': '' })], [1])
    await read([ok(1, { 'x-total-pages': '3', 'x-next-page': '2' }), ok(2, { 'x-next-page': '' })], [1, 2])
    await read([next, ok(2, { 'x-next-page': '3' }), ok(3)], [1, 2, 3], true)
  })

  test(provider + ' · un changement de rôle invalide une reprise en attente sous quota', async () => {
    const h = await fixture(provider)
    await h.poll({ issueStatus: 403 })
    const limited = () => h.poll({ readList: (_, page, row) =>
      ({ status: 200, data: [row], headers: { ...quota, 'x-next-page': '2' } }) })
    await limited()
    assert.equal((await limited()).state.streams.issue.advance, true)
    const pages = []
    const denied = await h.poll({ lower: true, readList(_, page) {
      pages.push(page)
      return page === 1 ? { status: 403 } : { status: 200, data: [] }
    } })
    assert.deepEqual(pages, [1])
    assert.equal(denied.state.refusals.issue.list, 403)
    assert.ok(!(await h.poll({ lower: true })).state.refusals?.issue)
  })
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · le panneau connaît déjà le quota de la liste quand le relais attend encore', async () => {
    const h = await fixture(provider, 'inbox', true)
    const stream = mixedRelay(h)
    let during
    await h.poll({ issueStatus: 429, issueQuota: true, relay: async url => {
      const current = __test.readState().watchers['repo:demo/app#suivi'].repositoryJournal
      during = { sources: current.sources, visible: current.inbox.filter(repositoryAccess(current).allowed) }
      return stream.read(url)
    } })
    assert.deepEqual(during.sources.map(row => [row.key, row.status, row.httpStatus]), [['issue', 'deferred', 429]])
    assert.ok(!during.visible.some(row => row.type === 'issue'))
  })

  test(provider + ' · distinguer un quota de projet des pannes et des refus sans afficher les lignes masquées', async () => {
    const h = await fixture(provider)
    for (const projectStatus of [429, 403]) {
      await h.poll({ projectStatus, projectQuota: true })
      await verifyViews([])
      assert.equal(h.current().deferReason, 'ratelimit')
      assert.match(h.current().lastDeferred, /Quota.*60 s/)
      await h.poll()
      await verifyViews(h.all)
      assert.notEqual(h.current().deferReason, 'ratelimit')
    }
    await h.poll({ projectStatus: 503, projectQuota: true })
    await verifyViews([])
    assert.notEqual(h.current().deferReason, 'ratelimit')
    await h.poll({ projectStatus: 403 })
    await verifyViews([])
    assert.notEqual(h.current().deferReason, 'ratelimit')
    assert.ok(h.current().needsReauth)
  })
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · le report des lectures du relais survit à la relecture du disque sans arrêter la forge', async () => {
    const h = await fixture(provider)
    let calls = 0
    const relay = async () => {
      calls++
      return new Response(null, { status: 429, headers: { 'Retry-After': '95' } })
    }
    const before = await h.poll({ relay: true })
    const blocked = await h.poll({ relay })
    assert.equal(calls, 1)
    assert.equal(blocked.hookAfter, before.hookAfter)
    assert.equal(blocked.hookCheckedAt, before.hookCheckedAt)
    assert.equal(blocked.complete, false)
    let lists = 0
    const next = await h.poll({ relay, readList: (key, page, ticket) => {
      lists++
      return { status: 200, data: [ticket, { ...ticket, number: 44, id: 44, iid: 44, title: 'Reçu de la forge' }] }
    } })
    assert.equal(calls, 1)
    assert.ok(lists > 0)
    assert.ok(next.inbox.some(x => x.title === 'Reçu de la forge'))
    assert.equal(next.hookRetry.status, 429)
    assert.deepEqual(next.hookRetry, blocked.hookRetry)
    assert.equal(next.hookAfter, before.hookAfter)
    assert.equal(next.hookCheckedAt, before.hookCheckedAt)
    assert.match(next.hookStatus, /reportée/)
    assert.equal(next.complete, false)
    assert.equal(h.current().nextAt, null)
    const afterDenial = await h.poll({ projectStatus: 403, relay })
    assert.deepEqual(afterDenial.hookRetry, blocked.hookRetry)
    await h.poll({ relay })
    assert.equal(calls, 1)
    assert.equal(h.messages.length, 0)
  })
}
