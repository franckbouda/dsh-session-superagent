import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'

const instant = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString()
const sha = 'a'.repeat(40)
const deployment = (id = 15, ref = 'main', at = 1) => ({
  id, ref, sha, environment: 'recette', created_at: instant(at), creator: { login: 'alice', type: 'User' },
})
const status = (id, login = 'carol', type = 'User', at = 1) => ({
  id, state: 'failure', environment: 'recette', created_at: instant(at), creator: { login, type },
})
const gitlabDeployment = (outcome, id = 15, at = 1) => ({
  id, ref: 'main', sha, status: outcome, created_at: instant(at),
  environment: { id: 8, name: 'recette' }, user: { username: 'alice' },
})

function fixture(provider, filters = {}) {
  const gl = provider === 'gitlab'
  const repo = gl ? 'demo/sub/app' : 'demo/app'
  const host = gl ? 'gitlab.example.org' : 'github.com'
  const base = gl ? 'projects/demo%2Fsub%2Fapp' : 'repos/demo/app'
  const rule = repositoryRule({ families: ['releases'], delivery: 'inbox', ...filters })
  const data = {
    '': { id: 12, [gl ? 'path_with_namespace' : 'full_name']: repo },
    '/environments': gl ? [] : { total_count: 0, environments: [] },
  }
  const calls = []
  let journal = {}
  async function poll(at, { quietBefore, maxRequests = 12 } = {}) {
    calls.length = 0
    const now = instant(at)
    const previous = structuredClone(journal.state)
    const result = await collectRepositoryEvents({
      provider, host, repo, families: rule.families, comparisonRule: rule, state: journal.state,
      now: Date.parse(now), maxRequests,
      request: async path => {
        const [route, query] = path.slice(base.length).split('?')
        const page = Number(new URLSearchParams(query).get('page') || 1)
        calls.push({ path, route, page })
        const reply = data[route]
        return typeof reply === 'function' ? reply(page) : { status: 200, data: reply ?? [] }
      },
    })
    assert.deepEqual(journal.state, previous)
    assert.equal(result.requests, calls.length)
    assert.ok(calls.length <= maxRequests)
    assert.ok(calls.every(({ path }) => path === base || path.startsWith(base + '/')))
    // Reprendre à partir du seul journal persisté, y compris en milieu de liste.
    if (result.identityVerified) {
      if (quietBefore !== undefined) journal.quietBefore = instant(quietBefore)
      journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, rule, now)))
    }
    return { ...result, pending: journal.pending, decisions: journal.decisions }
  }
  return { data, calls, poll }
}

for (const [provider, type] of [['github', 'deployment'], ['gitlab', 'deployment'], ['github', 'deploymentStatus']]) {
  const source = type === 'deployment' ? 'déploiements' : 'statuts de déploiement'
  const forge = provider === 'github' ? 'GitHub' : 'GitLab'
  test(forge + ' relit les ' + source + ' récents pendant une panne de la deuxième page', async () => {
    const h = fixture(provider)
    const details = type === 'deploymentStatus'
    const route = details ? '/deployments/15/statuses' : '/deployments'
    if (details) h.data['/deployments'] = [deployment()]
    const row = (id, at) => details ? status(id, 'carol', 'User', at)
      : provider === 'gitlab' ? gitlabDeployment('failed', id, at) : deployment(id, 'main', at)
    const headers = provider === 'gitlab' ? { 'x-next-page': '2' } : { link: '<https://ailleurs.invalid/>; rel="next"' }
    let unavailable = true
    const rows = [row(2, 2)]
    h.data[route] = page => page === 1 ? { status: 200, headers, data: rows }
      : unavailable ? { status: 503 } : { status: 200, data: [row(1, 1)] }
    const first = await h.poll(10)
    assert.deepEqual(first.events, [])
    assert.match(first.coverage.releases.reason, /503/)
    rows.unshift(row(3, 11))
    const events = []
    const pages = new Set()
    for (let t = 12; t <= 14; t++) {
      const result = await h.poll(t)
      for (const call of h.calls) if (call.route === route) pages.add(call.page)
      events.push(...result.events)
    }
    assert.ok(pages.has(1) && pages.has(2), 'la tête et la page en panne doivent toutes deux être relues')
    assert.deepEqual(events.map(e => [e.type, e.resourceId]), [[type, '3']])
    unavailable = false
    const resumed = await h.poll(15)
    assert.ok(h.calls.some(call => call.route === route && call.page === 2))
    assert.doesNotMatch(resumed.coverage.releases.reason, /503/)
    assert.deepEqual(resumed.events, [], 'la suite du premier relevé silencieux reste silencieuse')
    const stable = await h.poll(16)
    assert.deepEqual(stable.events, [])
    assert.equal(stable.pending.length, 1)
  })
}

test('GitHub filtre un statut par branche du déploiement et par créateur du statut', async () => {
  const h = fixture('github', { actions: ['failed'], branches: ['main'], actors: ['carol'] })
  h.data['/deployments'] = [deployment(), deployment(16, 'essai')]
  await h.poll(10)
  h.data['/deployments/15/statuses'] = [status(3, 'carol', 'User', 12), status(2, 'alice', 'User', 11)]
  h.data['/deployments/16/statuses'] = [status(4, 'carol', 'User', 12)]
  const result = await h.poll(13)
  assert.deepEqual(result.pending.map(e => [e.type, e.branch, e.actor, e.action]),
    [['deploymentStatus', 'main', 'carol', 'failed']])
  assert.equal((await h.poll(14)).pending.length, 1)
})

test('GitHub exclut le robot du statut même lorsque le déploiement appartient à une personne', async () => {
  const h = fixture('github', { actions: ['failed'], bots: false })
  h.data['/deployments'] = [deployment()]
  await h.poll(10)
  h.data['/deployments/15/statuses'] = [status(3, 'robot', 'Bot', 12), status(2, 'carol', 'User', 11)]
  const result = await h.poll(13)
  assert.deepEqual(result.pending.map(e => e.actor), ['carol'])
  assert.equal(result.decisions.find(e => e.actor === 'robot')?.matched, false)
})

test('GitLab conserve deux échecs du même déploiement séparés par une exécution sans date de modification', async () => {
  const h = fixture('gitlab', { actions: ['failed'] })
  await h.poll(10)
  const actions = []
  for (const [i, state] of ['failed', 'failed', 'running', 'failed', 'failed'].entries()) {
    h.data['/deployments'] = [gitlabDeployment(state)]
    const result = await h.poll(11 + i)
    actions.push(...result.events.map(e => e.action))
  }
  assert.deepEqual(actions, ['failed', 'running', 'failed'])
  const { pending } = await h.poll(16)
  assert.deepEqual(pending.map(e => e.action), ['failed', 'failed'])
  assert.equal(new Set(pending.map(e => e.id)).size, 2)
})

test('GitLab date un échec sans updated_at après un premier relevé postérieur à la reprise silencieuse', async () => {
  const h = fixture('gitlab', { actions: ['failed'] })
  h.data['/deployments'] = [gitlabDeployment('running')]
  await h.poll(10, { quietBefore: 9 })
  h.data['/deployments'] = [gitlabDeployment('failed')]
  const result = await h.poll(11)
  assert.deepEqual(result.pending.map(e => [e.action, e.at]), [['failed', instant(11)]])
  assert.equal((await h.poll(12)).pending.length, 1)
})

test('GitLab garde dans le journal un échec daté explicitement avant la reprise silencieuse', async () => {
  const h = fixture('gitlab', { actions: ['failed'] })
  h.data['/deployments'] = [gitlabDeployment('running')]
  await h.poll(10)
  h.data['/deployments'] = [{ ...gitlabDeployment('failed'), updated_at: instant(11) }]
  const result = await h.poll(14, { quietBefore: 12 })
  assert.deepEqual(result.pending, [])
  assert.deepEqual(result.decisions.map(e => [e.action, e.delivery, e.at]), [['failed', 'observe', instant(11)]])
})

for (const provider of ['github', 'gitlab']) {
  const forge = provider === 'github' ? 'GitHub' : 'GitLab'
  test(forge + ' suspend les lectures de livraison si le chemin désigne un autre projet', async () => {
    const h = fixture(provider)
    h.data['/deployments'] = [provider === 'github' ? deployment() : gitlabDeployment('running')]
    const before = await h.poll(10)
    h.data[''].id = 42
    const denied = await h.poll(11)
    assert.deepEqual(h.calls.map(call => call.route), [''])
    assert.notEqual(denied.identityVerified, true)
    assert.deepEqual(denied.state, JSON.parse(JSON.stringify(before.state)))
    assert.deepEqual(denied.events, [])
    assert.equal(denied.coverage.releases.status, 'partial')
  })
}
