import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents, normalizeRepositoryHook, repositorySeries } from '../lib/repository-events.js'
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
  async function poll(at, { quietBefore, maxRequests = 12, hooks = [] } = {}) {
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
      const batch = { ...result, events: [...hooks, ...result.events] }
      journal = JSON.parse(JSON.stringify(repositoryBatch(journal, batch, rule, now)))
    }
    return { ...result, pending: journal.pending, decisions: journal.decisions, duplicates: journal.duplicates }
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

const gitlabTarget = { provider: 'gitlab', host: 'gitlab.example.org', repo: 'demo/sub/app', projectId: '12' }
const recordedDeployment = (status, at) => ({ ...gitlabDeployment(status), updated_at: instant(at) })
function deploymentHook(status, at, delivery = status + at, received = at) {
  return normalizeRepositoryHook({
    target: gitlabTarget,
    key: 'deployment', action: status, delivery, receivedAt: instant(received),
    row: { ...recordedDeployment(status, at), environment: 'recette', sha: sha.slice(0, 8) },
  })
}

for (const initialHook of [true, false]) {
  const first = initialHook ? 'les deux sources' : 'le sondage seul'
  test('GitLab conserve le nouvel échec du relais après une reprise REST et un premier échec vu par ' + first, async () => {
    const h = fixture('gitlab', { types: ['deployment'], actions: ['failed'] })
    await h.poll(2)
    h.data['/deployments'] = [recordedDeployment('failed', 3)]
    const initial = await h.poll(4, { hooks: initialHook ? [deploymentHook('failed', 3)] : [] })
    assert.deepEqual(initial.pending.map(e => e.at), [instant(3)])
    h.data['/deployments'] = [recordedDeployment('running', 5)]
    await h.poll(6)
    h.data['/deployments'] = [recordedDeployment('success', 9)]
    const result = await h.poll(10, { hooks: [deploymentHook('failed', 7), deploymentHook('success', 9)] })
    assert.deepEqual(result.pending.map(e => e.at), [instant(3), instant(7)])
    // La première notification peut arriver après le succès, même sous un autre identifiant.
    const replay = await h.poll(12, { hooks: [deploymentHook('failed', 3, 'retard', 11), deploymentHook('failed', 7)] })
    assert.deepEqual(replay.pending.map(e => e.at), [instant(3), instant(7)])
    assert.equal(replay.duplicates, result.duplicates + 2)
  })
}

test('GitLab date le premier échec par sa modification même quand tout le déploiement précède les relevés', async () => {
  const h = fixture('gitlab', { types: ['deployment'], actions: ['failed'] })
  await h.poll(2)
  h.data['/deployments'] = [recordedDeployment('failed', 3)]
  await h.poll(13)
  h.data['/deployments'] = [recordedDeployment('running', 5)]
  await h.poll(14)
  h.data['/deployments'] = [recordedDeployment('success', 9)]
  const result = await h.poll(15, { hooks: [deploymentHook('failed', 7, 'rechute', 14), deploymentHook('success', 9, 'fin', 14)] })
  assert.deepEqual(result.pending.map(e => e.at), [instant(3), instant(7)])
  const replay = await h.poll(17, { hooks: [deploymentHook('failed', 3, 'copie', 16), deploymentHook('failed', 7, 'nouvelle', 16)] })
  assert.deepEqual(replay.pending, result.pending)
})

test('GitLab distingue la reprise vue par le relais et une simple modification REST du même échec', async () => {
  const h = fixture('gitlab', { types: ['deployment'], actions: ['failed'] })
  await h.poll(2)
  h.data['/deployments'] = [recordedDeployment('failed', 3)]
  await h.poll(4)
  h.data['/deployments'] = [recordedDeployment('failed', 5)]
  const unchanged = await h.poll(6, { hooks: [deploymentHook('failed', 3, 'copie', 5)] })
  assert.deepEqual(unchanged.pending.map(e => e.at), [instant(3)])
  await h.poll(8, { hooks: [deploymentHook('running', 7)] })
  // Le dernier état REST reste « failed », mais la reprise intermédiaire est certaine.
  h.data['/deployments'] = [recordedDeployment('failed', 9)]
  const result = await h.poll(10)
  assert.deepEqual(result.pending.map(e => [e.action, e.at]), [['failed', instant(3)], ['failed', instant(9)]])
  const copy = await h.poll(12, { hooks: [deploymentHook('failed', 9, 'tardif', 11)] })
  assert.deepEqual(copy.pending, result.pending)
})

test('Un échec GitLab ancien livré pendant la reprise ne masque pas la rechute', async () => {
  const h = fixture('gitlab', { types: ['deployment'], actions: ['failed'] })
  await h.poll(2)
  h.data['/deployments'] = [recordedDeployment('failed', 3)]
  await h.poll(4, { hooks: [deploymentHook('failed', 3)] })
  h.data['/deployments'] = [recordedDeployment('running', 5)]
  await h.poll(6)
  const late = await h.poll(8, { hooks: [deploymentHook('failed', 3, 'autre-livraison', 7)] })
  assert.deepEqual(late.pending.map(e => e.at), [instant(3)])
  const next = await h.poll(10, { hooks: [deploymentHook('failed', 9)] })
  assert.deepEqual(next.pending.map(e => e.at), [instant(3), instant(9)])
  h.data['/deployments'] = [recordedDeployment('failed', 11)]
  const confirmed = await h.poll(12)
  assert.deepEqual(confirmed.pending, next.pending)
})

test('Le sondage GitLab complète l’auteur de la rechute constatée par le relais', async () => {
  const h = fixture('gitlab', { types: ['deployment'], actions: ['failed'], actors: ['alice'] })
  await h.poll(2)
  h.data['/deployments'] = [recordedDeployment('failed', 3)]
  await h.poll(4)
  const failure = deploymentHook('failed', 7)
  delete failure.actor
  h.data['/deployments'] = [recordedDeployment('failed', 7)]
  const result = await h.poll(8, { hooks: [deploymentHook('running', 5), failure] })
  assert.deepEqual(result.pending.map(e => [e.action, e.actor, e.at]),
    [['failed', 'alice', instant(3)], ['failed', 'alice', instant(7)]])
})

test('Un ancien journal GitLab reconnaît la copie du dernier état puis le nouvel échec à date égale', () => {
  const rule = repositoryRule({ families: ['releases'], types: ['deployment'], actions: ['failed'], delivery: 'inbox' })
  const hook = deploymentHook('failed', 3)
  const key = hook.correlationKey
  const channel = JSON.stringify([false, repositorySeries(hook)])
  const prior = { transitions: [{ key, relay: false, at: '' }], latestTransitions: [[channel, JSON.stringify([key, ''])]] }
  const batch = (journal, events) => JSON.parse(JSON.stringify(repositoryBatch(journal, { events, coverage: {} }, rule, instant(6))))
  const copy = batch(prior, [hook])
  assert.deepEqual(copy.pending, [])
  assert.equal(copy.duplicates, 1)
  const second = deploymentHook('failed', 3, 'deuxieme')
  const result = batch(copy, [deploymentHook('running', 3), second])
  assert.deepEqual(result.pending.map(e => e.id), [second.id])
  assert.deepEqual(batch(result, [hook, second]).pending, result.pending)
})

test('GitLab remet en ordre les statuts datés du même déploiement sans déplacer les autres événements', async () => {
  const h = fixture('gitlab', { types: ['deployment', 'release'] })
  h.data['/deployments'] = [recordedDeployment('pending', 1)]
  await h.poll(2)
  const first = deploymentHook('failed', 3, 'premier', 6)
  const next = deploymentHook('failed', 7, 'suivant', 8)
  const different = normalizeRepositoryHook({
    target: gitlabTarget, key: 'deployment', action: 'success', delivery: 'autre', receivedAt: instant(7),
    row: { ...recordedDeployment('success', 4), id: 16 },
  })
  const release = normalizeRepositoryHook({
    target: gitlabTarget, key: 'release', action: 'created', delivery: 'version', receivedAt: instant(7),
    row: { id: 1, tag_name: 'v1', released_at: instant(6) },
  })
  h.data['/deployments'] = [recordedDeployment('running', 5)]
  const { pending } = await h.poll(8, { hooks: [first, next, different, release] })
  assert.deepEqual(pending.map(e => [e.action, e.at]), [
    ['failed', instant(3)], ['running', instant(5)], ['success', instant(4)], ['created', instant(6)], ['failed', instant(7)],
  ])
})

test('GitLab ne date pas la reprise avec la création du déploiement', async () => {
  const h = fixture('gitlab', { types: ['deployment'] })
  await h.poll(2)
  h.data['/deployments'] = [gitlabDeployment('running', 15, 1)]
  const observed = await h.poll(4, { hooks: [deploymentHook('failed', 3)] })
  assert.deepEqual(observed.pending.map(e => e.action), ['failed', 'running'])
  const next = await h.poll(8, { hooks: [deploymentHook('failed', 7)] })
  assert.deepEqual(next.pending.map(e => e.action), ['failed', 'running', 'failed'])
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
