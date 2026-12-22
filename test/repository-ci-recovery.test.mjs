import assert from 'node:assert/strict'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { collectRepositoryEvents, normalizeRepositoryHook } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'

const instant = n => new Date(Date.UTC(2026, 1, 1, 12, 0, n)).toISOString()
const rule = options => repositoryRule({ preset: 'ci-incidents', delivery: 'inbox', ...options })
const run = (id, second, conclusion, attempt = 1) => ({
  id, actor: { login: 'alice' }, workflow_id: 7, run_attempt: attempt, head_branch: 'main', head_sha: String(id % 10).repeat(40),
  status: conclusion ? 'completed' : 'in_progress', conclusion, updated_at: instant(second),
  html_url: 'https://github.com/demo/app/actions/runs/' + id,
})

// Le succès de la seconde exécution arrive pendant que la page ou la
// tentative précédente de la même branche manque encore au collecteur.
function scenario({ detail = false, failUntil = 2, green = {}, later = [] } = {}) {
  let previous = {}, turn = 0
  return async (config = rule(), options = {}) => {
    const now = instant(20 + ++turn)
    const request = async path => {
      const [route, query] = path.slice('repos/demo/app'.length).split('?')
      const ok = data => ({ status: 200, data })
      if (!route) return ok({ id: 5 })
      if (route === '/actions/runs') {
        if (turn === 1) return ok({ workflow_runs: [run(30, 1, detail ? 'success' : null)] })
        if (new URLSearchParams(query).get('page') === '2') {
          return turn <= failUntil ? { status: 503 } : ok({ workflow_runs: [run(30, 2, 'failure')] })
        }
        const workflow_runs = [...(turn > 2 ? later : []), { ...run(31, 4, 'success'), ...green }]
        if (detail) workflow_runs.push(run(30, 3, 'cancelled', 3))
        return { ...ok({ workflow_runs }), headers: detail ? {} : { link: '<https://api.github.com/?page=2>; rel="next"' } }
      }
      if (route === '/actions/runs/30/attempts/2') {
        return turn <= failUntil ? { status: 503 } : ok(run(30, 2, 'failure', 2))
      }
      assert.match(route, /\/jobs$/)
      return ok({ jobs: [] })
    }
    const result = await collectRepositoryEvents({ provider: 'github', repo: 'demo/app', families: ['ci'],
      comparisonRule: config, state: previous.state, request, now: Date.parse(now) })
    const snapshot = structuredClone(previous)
    const journal = repositoryBatch({ ...previous, ...options }, result, config, now)
    assert.deepEqual(previous, snapshot)
    previous = JSON.parse(JSON.stringify(journal))
    return journal
  }
}

const actions = journal => journal.pending.map(row => row.action)
for (const detail of [false, true]) {
  const name = detail ? 'tentative' : 'page'
  for (const delivery of ['inbox', 'notify']) {
    test('GitHub · retour au vert après reprise de ' + name + ' en mode ' + delivery, async () => {
      const poll = scenario({ detail })
      const config = rule({ delivery })
      assert.deepEqual(actions(await poll(config)), [])
      const interrupted = await poll(config)
      assert.match(interrupted.coverage.ci.reason, /503/)
      assert.deepEqual(actions(interrupted), [])
      const resumed = await poll(config)
      assert.equal(resumed.coverage.ci.status, 'active')
      assert.deepEqual(actions(resumed), ['failed', 'recovered'])
      const [failure, recovery] = resumed.pending
      assert.equal(recovery.incidentKey, failure.incidentKey)
      assert.equal(recovery.at, instant(4))
      assert.equal(recovery.url, run(31, 4, 'success').html_url)
      assert.equal(recovery.delivery, delivery)
      assert.equal(resumed.decisions.filter(row => row.id === recovery.id).length, 1)
      assert.deepEqual((await poll(config)).pending, resumed.pending)
    })
  }
  test('GitHub · une ' + name + ' retardée restitue la même chronologie et laisse le dernier échec ouvert', async () => {
    const later = [run(32, 5, 'failure')]
    const reference = scenario({ detail, later, failUntil: 0 })
    await reference()
    await reference()
    const expected = await reference()
    const poll = scenario({ detail, later })
    await poll()
    await poll()
    const result = await poll()
    assert.deepEqual(actions(result), ['failed', 'recovered', 'failed'])
    assert.deepEqual(result.pending.map(row => row.at), [instant(2), instant(4), instant(5)])
    assert.deepEqual(result.pending, expected.pending)
    assert.equal(result.incidents[result.pending[0].incidentKey].alerted, true)
    assert.deepEqual((await poll()).pending, result.pending)
  })
}

test('GitHub · aucune reprise inventée pour une autre branche, un autre workflow ou un robot exclu', async () => {
  for (const green of [{ head_branch: 'dev' }, { workflow_id: 8 }, { actor: { login: 'robot' } }]) {
    const config = rule({ excludeActors: ['robot'] })
    const poll = scenario({ green })
    await poll(config)
    await poll(config)
    assert.deepEqual(actions(await poll(config)), ['failed'])
  }
})

test('GitHub · le rétablissement différé respecte la destination et la reprise discrète', async () => {
  const poll = scenario()
  await poll()
  await poll()
  assert.deepEqual(actions(await poll(rule({ delivery: 'notify' }))), ['failed'])
  const quiet = scenario()
  await quiet()
  await quiet()
  assert.deepEqual(actions(await quiet(rule(), { quietBefore: instant(6) })), [])
})

test('GitHub · plusieurs erreurs de page ne multiplient pas la notification de rétablissement', async () => {
  const poll = scenario({ failUntil: 5 })
  for (let turn = 1; turn <= 5; turn++) assert.deepEqual(actions(await poll()), [])
  const ready = await poll()
  assert.deepEqual(actions(ready), ['failed', 'recovered'])
  assert.equal(ready.pipelineHold, undefined)
  assert.deepEqual((await poll()).pending, ready.pending)
})

test('GitHub · un filtre modifié pendant la panne ne réutilise pas la réussite précédente', async () => {
  const poll = scenario()
  await poll()
  await poll()
  const config = rule({ excludeActors: ['robot'] })
  assert.deepEqual(actions(await poll(config, { selectionChanged: true })), ['failed'])
})

test('GitHub · la reprise en observation reste dans le journal', async () => {
  const poll = scenario()
  const config = rule({ delivery: 'observe' })
  await poll(config)
  await poll(config)
  const result = await poll(config)
  assert.deepEqual(actions(result), [])
  assert.deepEqual(result.decisions.filter(row => row.matched).reverse().map(row => row.action), ['failed', 'recovered'])
})

test('GitHub · une réussite déjà livrée dans le panneau ne repart pas comme rétablissement', async () => {
  const poll = scenario()
  const config = repositoryRule({ families: ['ci'], types: ['pipeline'], delivery: 'inbox' })
  await poll(config)
  assert.deepEqual(actions(await poll(config)), ['success'])
  assert.deepEqual(actions(await poll(config)), ['success', 'failed'])
})

for (const delivery of ['inbox', 'notify']) {
  for (const secondFailure of [false, true]) {
    test('GitLab · deux pages sur la même branche, ' + (secondFailure ? 'deux incidents' : 'deux réussites') +
        ' en mode ' + delivery, async () => {
      async function sequence(outages) {
        const config = rule({ delivery })
        let journal = {}
        for (let turn = 1; turn <= 6; turn++) {
          const now = instant(20 + turn)
          const pageTwoFails = turn > 1 && turn <= outages + 1
          const request = async path => {
            const [route, query] = path.slice('projects/demo%2Fapp'.length).split('?')
            const ok = data => ({ status: 200, data, headers: {} })
            if (!route) return ok({ id: 5, path_with_namespace: 'demo/app' })
            if (/^\/pipelines\/\d+\/jobs$/.test(route)) return ok([])
            assert.equal(route, '/pipelines')
            const params = new URLSearchParams(query)
            if (params.get('source') === 'parent_pipeline') return ok([])
            const page = Number(params.get('page'))
            if (page === 2 && pageTwoFails) return { status: 503 }
            const feed = Array.from({ length: turn === 1 ? 1 : 102 }, (_, index) => {
              const id = turn === 1 ? 1 : 102 - index
              const status = id === 2 || (id === 4 && secondFailure) ? 'failed' : 'success'
              return { id, ref: id < 5 || id === 102 ? 'main' : 'autre', source: 'push', status,
                web_url: 'https://gitlab.com/demo/app/-/pipelines/' + id,
                sha: id.toString(16).padStart(40, '0'), updated_at: new Date(Date.parse(instant(1)) + id * 100).toISOString(),
                created_at: new Date(Date.parse(instant(1)) + id * 100).toISOString() }
            })
            return { ...ok(feed.slice((page - 1) * 100, page * 100)),
              headers: { 'x-page': String(page), 'x-next-page': page * 100 < feed.length ? '2' : '' } }
          }
          const result = await collectRepositoryEvents({ provider: 'gitlab', repo: 'demo/app',
            accountId: '5', families: config.families, comparisonRule: config, state: journal.state,
            request, now: Date.parse(now) })
          const next = repositoryBatch(journal, result, config, now)
          if (pageTwoFails) {
            assert.equal(next.pending.length, 0)
            assert.equal(next.pipelineHold.rows.length, 3)
          }
          journal = JSON.parse(JSON.stringify(next))
        }
        assert.equal(journal.pipelineHold, undefined)
        return journal.pending
      }
      const expected = await sequence(0)
      assert.deepEqual(expected.map(row => row.action), secondFailure
        ? ['failed', 'recovered', 'failed', 'recovered'] : ['failed', 'recovered'])
      assert.deepEqual(expected.map(row => Number(row.url.split('/').at(-1))), secondFailure ? [2, 3, 4, 102] : [2, 3])
      for (const faults of [1, 2]) assert.deepEqual(await sequence(faults), expected)
    })
  }
}

const pipeline = id => ({ id: 'p-' + id, resourceId: String(id), source: 'pipeline', provider: 'gitlab',
  host: 'gitlab.com', projectId: '5', branch: 'main', family: 'ci', type: 'pipeline', at: instant(id),
  status: 'failed', workflow: 'push', action: 'failed' })
const incomplete = events => ({ events, coverage: { ci: { status: 'partial' } },
  state: { streams: { pipeline: { page: 2 }, child: { page: 1 } } } })

test('La page principale en panne laisse passer les pipelines enfants et un horaire modifié conserve la reprise', () => {
  const parent = pipeline(1)
  const child = { ...pipeline(2), source: 'child', workflow: 'parent_pipeline' }
  const first = repositoryBatch({}, incomplete([parent, child]), rule(), instant(5))
  assert.deepEqual(first.pending.map(e => e.id), ['p-2'])
  const second = repositoryBatch(first, incomplete([parent]), rule({ delaySec: 60 }), instant(6))
  assert.equal(second.pipelineHold.rows.length, 1)
  const ready = { events: [], coverage: { ci: { status: 'active' } } }
  const released = repositoryBatch(second, ready, rule({ delaySec: 60 }), instant(7))
  assert.deepEqual(released.pending.map(e => e.id), ['p-2', 'p-1'])
  assert.equal(released.pipelineHold, undefined)
  const switched = repositoryBatch({ ...second, pending: [] }, ready, rule({ delivery: 'notify' }), instant(7))
  assert.deepEqual(switched.pending, [])
})

test('Un dépassement de capacité signale la période à vérifier et conserve les échecs', () => {
  const rows = Array.from({ length: 751 }, (_, i) => pipeline(i + 1))
  const small = repositoryBatch({}, incomplete(rows.slice(0, 750)), rule(), instant(800))
  assert.equal(small.pipelineHold.rows.length, 750)
  assert.deepEqual(small.pending, [])
  const full = repositoryBatch(small, incomplete(rows.slice(-1)), rule(), instant(801))
  assert.equal(full.pending.length, 751)
  assert.equal(full.pipelineHold, undefined)
  assert.equal(full.complete, false)
  assert.equal(full.coverageGaps[0].code, 'chronology')
  assert.match(full.coverage.ci.reason, /chronologie/)
})

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · la réussite du relais attend la page et ne masque pas le premier rétablissement', () => {
    const event = id => ({ ...pipeline(id), provider, host: provider + '.com',
      correlationKey: 'révision-' + id, status: id % 2 ? 'success' : 'failed' })
    const green = event(3)
    const hook = { ...green, id: 'livraison-3', source: 'webhook', receivedAt: instant(8) }
    const original = { hookSince: instant(1) }
    const first = repositoryBatch(original, incomplete([hook, event(5), event(4), green]), rule(), instant(9))
    assert.deepEqual(first.pending, [])
    // En cas d’accès partiel, le lecteur conservera aussi l’identifiant
    // du signal livré par le relais et le proposera au prochain sondage.
    const replay = repositoryBatch({ ...first, hookHeld: [hook.id] }, incomplete([hook]), rule(), instant(10))
    assert.equal(replay.pipelineHold.rows.length, 4)
    const ready = events => ({ events, coverage: { ci: { status: 'active' } } })
    const result = repositoryBatch(replay, ready([hook, event(2)]), rule(), instant(11))
    const witness = repositoryBatch(original, ready([hook, event(5), event(4), green, event(2)]), rule(), instant(11))
    assert.deepEqual(result.pending, witness.pending)
    assert.deepEqual(actions(result), ['failed', 'recovered', 'failed', 'recovered'])
    assert.deepEqual(result.pending.map(row => row.at), [2, 3, 4, 5].map(instant))
    assert.deepEqual(repositoryBatch(result, ready([hook, green]), rule(), instant(12)).pending, result.pending)
  })
}

test('Une ancienne livraison du relais reste silencieuse malgré une page incomplète au premier relevé', () => {
  const historical = { ...pipeline(1), source: 'webhook', receivedAt: instant(2) }
  const interrupted = { ...incomplete([historical]), identityVerified: true }
  interrupted.state.projectId = '5'
  const first = repositoryBatch({}, interrupted, rule(), instant(5))
  assert.equal(first.pipelineHold, undefined)
  assert.deepEqual(first.pending, [])
  const next = repositoryBatch(first, { events: [{ ...pipeline(2), status: 'success' }],
    coverage: { ci: { status: 'active' } } }, rule(), instant(6))
  assert.deepEqual(next.pending, [])
})

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const base = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const pipeline = (id, second, status) => gl
    ? { id, ref: 'main', source: 'push', status, updated_at: instant(second) }
    : run(id, second, status === 'failed' ? 'failure' : status)

  test(provider + ' refuse une liste de pipelines tronquée avant de conclure au retour au vert', async () => {
    const config = rule()
    const original = pipeline(1, 1, 'success')
    const failure = pipeline(2, 20, 'failed')
    const recovery = pipeline(3, 30, 'success')
    let journal = {}
    async function read(second, rows, total) {
      const now = instant(second)
      const result = await collectRepositoryEvents({
        provider, repo: 'demo/app', families: ['ci'], comparisonRule: config,
        state: journal.state, now: Date.parse(now),
        request: async path => {
          if (path === base) return { status: 200, data: { id: 5, ...(gl ? { path_with_namespace: 'demo/app' } : {}) } }
          if (path.includes('/jobs?')) return { status: 200, data: gl ? [] : { jobs: [], total_count: 0 } }
          if (path.includes('source=parent_pipeline')) return { status: 200, data: [] }
          return gl ? { status: 200, headers: { 'x-total': String(total), 'x-next-page': '' }, data: rows }
            : { status: 200, data: { total_count: total, workflow_runs: rows } }
        },
      })
      journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, config, now)))
      return result
    }
    await read(10, [original], 1)
    assert.equal(journal.coverage.ci.status, 'active')
    await read(40, [recovery], 3)
    assert.equal(journal.coverage.ci.status, 'partial')
    assert.deepEqual(actions(journal), [])
    const complete = [recovery, failure, original]
    await read(50, complete, 3)
    assert.equal(journal.coverage.ci.status, 'active')
    assert.deepEqual(actions(journal), ['failed', 'recovered'])
    assert.deepEqual(journal.pending.map(row => row.at), [instant(20), instant(30)])
    await read(60, complete, 3)
    assert.deepEqual(actions(journal), ['failed', 'recovered'])
  })

  test(provider + ' conserve le total de CI si la page suivante omet les compteurs', async () => {
    const config = rule()
    const rows = Array.from({ length: 102 }, (_, i) => pipeline(102 - i, 102 - i, i === 100 ? 'failed' : 'success'))
    let journal = {}
    async function read(second, stage) {
      const now = instant(second)
      const result = await collectRepositoryEvents({
        provider, repo: 'demo/app', families: ['ci'], comparisonRule: config,
        state: journal.state, now: Date.parse(now),
        request: async path => {
          if (path === base) return { status: 200, data: { id: 5, ...(gl ? { path_with_namespace: 'demo/app' } : {}) } }
          if (path.includes('/jobs?')) return { status: 200, data: gl ? [] : { jobs: [] } }
          if (path.includes('source=parent_pipeline')) return { status: 200, data: [] }
          const first = new URLSearchParams(path.split('?')[1]).get('page') === '1'
          const page = stage === 0 ? [rows.at(-1)] : first ? rows.slice(0, 100) : rows.slice(stage === 1 ? 101 : 100)
          const total = stage === 0 ? 1 : first ? rows.length : undefined
          const headers = gl && total ? { 'x-total': String(total) } : {}
          return { status: 200, headers, data: gl ? page : { workflow_runs: page, total_count: total } }
        },
      })
      journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, config, now)))
      return result.sources.find(s => s.key === 'pipeline')
    }
    await read(1, 0)
    assert.equal((await read(110, 1)).status, 'partial')
    assert.deepEqual(actions(journal), [])
    assert.equal((await read(120, 2)).status, 'active')
    assert.deepEqual(actions(journal), ['failed', 'recovered'])
    await read(130, 2)
    assert.deepEqual(actions(journal), ['failed', 'recovered'])
  })
}

// Les sondages utilisent de vrais fichiers d’état jetables. Une page de
// relais avec 25 lignes est suivie d’une panne, puis d’un échec plus ancien
// que le succès déjà signalé par le relais, la liste REST ou les deux.
async function relayFixture(provider) {
  process.env.DSH_HOME = tempDir('ci-relais-hote-')
  process.env.DSH_SUPERAGENT_STATE = tempDir('ci-relais-')
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.GH_CONFIG_DIR = tempDir('ci-relais-gh-')
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN', 'GL_TOKEN']) delete process.env[name]
  assertTempStateDir('reprise des pipelines')
  const { __test } = await import('../lib/index.js')
  const gl = provider === 'gitlab'
  const repo = 'demo/app', id = 'repo:demo/app#suivi'
  const target = { provider, host: provider + '.com', repo, projectId: '5' }
  const watcher = { id, kind: 'repository', provider, repo, projectId: 5, sessionId: 'suivi',
    enabled: true, createdAt: instant(0), repositoryRule: rule() }
  assert.equal(__test.writeState({ watchers: { [id]: watcher } }).writeError, undefined)
  const read = () => __test.readState().watchers[id]
  const row = n => gl
    ? { id: n, ref: 'main', source: 'push', status: n % 2 ? 'success' : 'failed', updated_at: instant(n) }
    : run(n, n, n % 2 ? 'success' : 'failure')
  const hook = n => normalizeRepositoryHook({ target, key: 'pipeline', row: row(n), delivery: 'transmission-' + n,
    receivedAt: instant(8), incidents: {} })
  const first = Array.from({ length: 25 }, (_, i) => ({ ...target, family: 'activity', type: 'activity',
    action: 'changed', source: 'webhook', receivedAt: instant(7), id: 'autre-' + i, correlationKey: 'copie-' + i }))
  const positions = []
  const page = (after, events, hasMore = false, generation = 'c'.repeat(32)) => Response.json({
    schemaVersion: 1, generation, target, after: after + events.length, events, hasMore,
  })
  const gap = (requestedAfter, last) => Response.json({ schemaVersion: 1, generation: 'c'.repeat(32), target,
    requestedAfter, resumeAfter: 2, first: 3, last, count: last - 2 }, { status: 410 })
  async function poll(numbers, respond) {
    await __test.pollRepository({}, read(), 60000, { locale: 'fr', gitlabHosts: [] }, {
      accountRequest: async () => ({ status: 200, data: { id: 8, username: 'test', login: 'test' } }),
      request: async path => {
        if (path === (gl ? 'projects/demo%2Fapp' : 'repos/demo/app')) {
          return { status: 200, data: { id: 5, [gl ? 'path_with_namespace' : 'full_name']: repo } }
        }
        if (path.includes('/jobs?')) return { status: 200, data: gl ? [] : { jobs: [] } }
        if (path.includes('source=parent_pipeline')) return { status: 200, data: [] }
        const rows = numbers.map(row)
        return { status: 200, data: gl ? rows : { workflow_runs: rows } }
      },
      relay: respond && { endpoint: 'https://relais.example.test', token: 'essai' },
      fetchImpl: async url => {
        const after = Number(new URL(url).searchParams.get('after'))
        positions.push(after)
        return respond(after)
      },
    })
    return read().repositoryJournal
  }
  return { poll, hook, positions, first, page, gap }
}

async function relayScenario(provider, channel) {
  const { poll: read, hook, positions, first, page } = await relayFixture(provider)
  if (channel === 'relais' || channel === 'deux') first[24] = hook(3)
  const poll = turn => {
    const rows = turn >= (channel === 'refus' ? 2 : 1) && channel !== 'relais' ? [3] : []
    return read(rows, after => {
      if (turn === 2 && channel !== 'restauration') return new Response(null, { status: channel === 'refus' ? 403 : 503 })
      const events = turn === 1 ? first : turn === 3 ? [hook(2)] : turn === 4 ? [hook(3), hook(2)] : []
      return page(after, events, turn === 1)
    })
  }
  const initial = await poll(0)
  const partial = await poll(1)
  const outage = await poll(2)
  const done = await poll(3)
  const replay = await poll(4)
  assert.deepEqual(positions, [0, 0, 25, 25, 26])
  assert.deepEqual((done.inbox || []).map(x => x.action), ['failed', 'recovered'])
  assert.deepEqual(done.inbox.map(x => x.at), [instant(2), instant(3)])
  assert.equal(done.inbox[0].incidentKey, done.inbox[1].incidentKey)
  assert.deepEqual(replay.inbox, done.inbox)
  for (const waiting of [partial, outage]) {
    assert.equal(waiting.hookAfter, 25)
    assert.equal(waiting.hookExpected, 26)
    assert.equal(waiting.complete, false)
    assert.equal(waiting.inbox?.length || 0, 0)
    assert.equal(waiting.relayPipelinePending, true)
    assert.equal(waiting.hookGeneration, 'c'.repeat(32))
    assert.equal(waiting.hookCheckedAt, initial.hookCheckedAt)
    if (channel === 'restauration' && waiting === outage) {
      assert.equal(waiting.coverageGaps?.[0]?.code, 'reset')
      assert.equal(done.coverageGaps?.[0]?.code, 'reset')
    } else assert.deepEqual(waiting.coverageGaps, initial.coverageGaps)
    if (channel === 'refus' && waiting === partial) assert.equal(waiting.pipelineHold, undefined)
    else assert.equal(waiting.pipelineHold.rows.length, channel === 'deux' ? 2 : 1)
  }
  assert.equal(done.pipelineHold, undefined)
  assert.equal(done.relayPipelinePending, undefined)
  assert.equal(done.hookExpected, undefined)
  assert.equal(done.complete, true)
}

for (const provider of ['github', 'gitlab']) {
  for (const channel of ['relais', 'sondage', 'deux']) {
    test(provider + ' · succès avant un échec en page 2 du relais, source du succès · ' + channel,
      () => relayScenario(provider, channel))
  }
  test(provider + ' · une copie restaurée du relais s’arrête juste avant la position annoncée',
    () => relayScenario(provider, 'restauration'))
  test(provider + ' · une première page sans pipeline protège aussi la réussite lue pendant un refus du relais',
    () => relayScenario(provider, 'refus'))
}

test('Le relais retardé conserve deux incidents GitLab enfants mais laisse passer les tâches', () => {
  const child = n => ({ ...pipeline(n), source: 'child', workflow: 'parent_pipeline',
    correlationKey: 'enfant-' + n, status: n % 2 ? 'success' : 'failed' })
  const task = { ...pipeline(6), source: 'job', type: 'job' }
  const config = repositoryRule({ families: ['ci'], delivery: 'notify', actions: ['failed', 'recovered'] })
  const first = repositoryBatch({}, { events: [child(5), child(4), child(3), task],
    coverage: { ci: { status: 'partial' } }, relayCheck: { complete: false, pipelinePending: true } }, config, instant(7))
  assert.deepEqual(first.pending.map(e => e.id), ['p-6'])
  const late = { ...child(2), source: 'webhook', receivedAt: instant(8) }
  const done = repositoryBatch(first, { events: [late], coverage: { ci: { status: 'active' } },
    relayCheck: { complete: true, pipelinePending: false } }, config, instant(9))
  assert.deepEqual(done.pending.map(e => e.id), ['p-6', 'p-2', 'p-3', 'p-4', 'p-5'])
  assert.deepEqual(actions(done), ['failed', 'failed', 'recovered', 'failed', 'recovered'])
})

test('Un retard sur une autre famille ou une règle qui signale chaque réussite ne retient pas la CI', () => {
  const events = [pipeline(2), { ...pipeline(3), status: 'success' }]
  const batch = { events, coverage: { ci: { status: 'active' } }, relayCheck: { complete: false, pipelinePending: false } }
  assert.deepEqual(actions(repositoryBatch({}, batch, rule(), instant(5))), ['failed', 'recovered'])
  const all = repositoryRule({ families: ['ci'], delivery: 'notify', actions: ['failed', 'success', 'recovered'] })
  const waiting = { ...batch, relayCheck: { complete: false, pipelinePending: true } }
  assert.deepEqual(actions(repositoryBatch({}, waiting, all, instant(5))), ['failed', 'recovered'])
})

// Le relais garantit aussi sa dernière position dans une réponse 410.
// Une sauvegarde de la même génération peut conserver la première page,
// tout en ayant perdu la fin qui explique le succès déjà lu par l’API.
for (const provider of ['github', 'gitlab']) {
  for (const mode of ['copie raccourcie', 'plusieurs pages', 'erreur puis restauration', 'autre génération']) {
    test(provider + ' · rétention et CI · ' + mode, async () => {
      const { poll, page, gap, first, hook } = await relayFixture(provider)
      await poll([], after => page(after, [first[0]]))
      const multi = mode === 'plusieurs pages'
      const last = multi ? 29 : 4
      const start = after => {
        if (after === 1) return gap(after, last)
        assert.equal(after, 2)
        if (multi) return page(after, [...first.slice(0, 24), hook(3)], true)
        if (mode === 'erreur puis restauration') return new Response(null, { status: 503 })
        if (mode === 'autre génération') return page(after, [hook(3), hook(2)], false, 'd'.repeat(32))
        return page(after, [hook(3)])
      }
      const pending = await poll([3], start)
      assert.equal(pending.hookAfter, multi ? 27 : 1)
      assert.equal(pending.hookExpected, last)
      assert.equal(pending.hookGeneration, 'c'.repeat(32))
      assert.ok(pending.coverageGaps.some(row => row.code === 'retention'))
      assert.equal(pending.inbox?.length || 0, 0)
      assert.equal(pending.relayPipelinePending, true)
      const truncated = await poll([3], after => multi ? page(after, [first[24]]) : page(after, [first[0], hook(3)]))
      assert.equal(truncated.hookAfter, pending.hookAfter)
      assert.equal(truncated.hookExpected, last)
      assert.ok(truncated.coverageGaps.some(row => row.code === 'reset'))
      assert.equal(truncated.inbox?.length || 0, 0)
      assert.equal(truncated.complete, false)
      const resumed = await poll([3], after => {
        if (after === 1) return gap(after, last)
        return page(after, [multi ? first[24] : hook(3), hook(2)])
      })
      assert.equal(resumed.hookAfter, last)
      assert.equal(resumed.hookExpected, undefined)
      assert.deepEqual(resumed.inbox.map(row => row.action), ['failed', 'recovered'])
      const stable = await poll([3], after => page(after, []))
      assert.deepEqual(stable.inbox, resumed.inbox)
      assert.equal(stable.hookStatus, 'À jour')
    })
  }

  test(provider + ' · une première panne du relais préserve la réussite REST encore sans échec', async () => {
    const { poll, page, hook } = await relayFixture(provider)
    await poll([], after => page(after, []))
    const outage = () => new Response(null, { status: 503 })
    for (let i = 0; i < 3; i++) {
      const pending = await poll([3], outage)
      assert.equal(pending.pipelineHold?.rows.length, 1)
      assert.equal(pending.inbox?.length || 0, 0)
      assert.equal(pending.hookAfter, 0)
    }
    const done = await poll([3], after => page(after, [hook(2), hook(3)]))
    assert.deepEqual(done.inbox.map(row => row.action), ['failed', 'recovered'])
    assert.equal(done.pipelineHold, undefined)
  })

  test(provider + ' · une panne durable du relais laisse passer les incidents connus par la forge', async () => {
    const { poll, page } = await relayFixture(provider)
    await poll([], after => page(after, []))
    const outage = () => new Response(null, { status: 503 })
    const failure = await poll([2], outage)
    assert.deepEqual(failure.inbox.map(row => row.action), ['failed'])
    const resumed = await poll([3], outage)
    assert.deepEqual(resumed.inbox.map(row => row.action), ['failed', 'recovered'])
    const both = await poll([5, 4], outage)
    assert.deepEqual(both.inbox.map(row => row.action), ['failed', 'recovered', 'failed', 'recovered'])
    assert.equal(both.pipelineHold, undefined)
    const single = await poll([7], outage)
    assert.equal(single.pipelineHold?.rows.length, 1)
    const local = await poll([7])
    assert.equal(local.pipelineHold, undefined)
    assert.deepEqual(local.inbox, both.inbox)
    assert.equal(local.decisions[0].action, 'success')
  })
}

// L’API et le relais doivent ouvrir et fermer le même incident, même lorsque
// plusieurs processus ont reçu le même nom dans la configuration GitLab.
function gitlabRun(id, source, status, name = 'build') {
  return { id, source, status, name, ref: 'main', sha: 'a'.repeat(40),
    updated_at: instant(id), web_url: 'https://gitlab.com/demo/app/-/pipelines/' + id }
}

function pipelineHook(row) {
  const target = { provider: 'gitlab', host: 'gitlab.com', repo: 'demo/app', projectId: '5' }
  return normalizeRepositoryHook({ target, key: 'pipeline', row, delivery: 'avis-' + row.id,
    receivedAt: instant(row.id + 10), incidents: {} })
}

for (const other of ['parent_pipeline', 'schedule', 'web']) {
  test('GitLab · un succès homonyme de source ' + other + ' ne clôt pas un échec dû à un envoi', async () => {
    const config = rule()
    const rows = [gitlabRun(1, 'push', 'success'), gitlabRun(2, 'push', 'failed'),
      gitlabRun(3, other, 'success'), gitlabRun(4, 'push', 'success')]
    let journal = {}
    for (let turn = 1; turn <= 4; turn++) {
      const now = instant(20 + turn)
      const request = async path => {
        const [route, query] = path.slice('projects/demo%2Fapp'.length).split('?')
        const ok = data => ({ status: 200, data, headers: {} })
        if (!route) return ok({ id: 5, path_with_namespace: 'demo/app' })
        if (/^\/pipelines\/\d+\/jobs$/.test(route)) return ok([])
        assert.equal(route, '/pipelines')
        const child = new URLSearchParams(query).get('source') === 'parent_pipeline'
        return ok(rows.slice(0, turn).reverse().filter(row => (row.source === 'parent_pipeline') === child))
      }
      const result = await collectRepositoryEvents({ provider: 'gitlab', repo: 'demo/app', accountId: '5',
        families: config.families, comparisonRule: config, state: journal.state, request, now: Date.parse(now) })
      const expected = [[2, 'failed'], [4, 'recovered']].filter(([id]) => id <= turn)
      const transitions = result.events.filter(e => e.type === 'pipeline')
      assert.equal(transitions.length, turn === 1 ? 0 : 1)
      if (turn > 1) {
        const hook = pipelineHook(rows[turn - 1])
        assert.equal(hook.incidentKey, transitions[0].incidentKey)
        if (turn % 2 === 0) result.events.unshift(hook)
        else result.events.push(hook)
      }
      journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, config, now)))
      assert.deepEqual(journal.pending.map(e => [Number(e.url.split('/').at(-1)), e.action]), expected)
    }
    assert.equal(journal.pending[0].incidentKey, journal.pending[1].incidentKey)
  })
}

test('GitLab · la page des enfants retient le relais nommé, celle des parents le laisse passer', () => {
  const child = pipelineHook(gitlabRun(2, 'parent_pipeline', 'failed'))
  const main = pipelineHook(gitlabRun(3, 'push', 'failed', 'parent_pipeline'))
  const events = [child, main]
  const previous = { hookSince: instant(1) }
  const parents = repositoryBatch(previous, incomplete(events), rule(), instant(16))
  assert.deepEqual(parents.pending.map(e => e.id), [child.id])
  assert.deepEqual(parents.pipelineHold.rows.map(e => e.id), [main.id])
  const children = repositoryBatch(previous, { ...incomplete(events),
    state: { streams: { pipeline: { page: 1 }, child: { page: 2 } } } }, rule(), instant(16))
  assert.deepEqual(children.pending.map(e => e.id), [main.id])
  assert.deepEqual(children.pipelineHold.rows.map(e => e.id), [child.id])
})

test('GitLab · le nom complet et la source distinguent les incidents, y compris les noms de source', () => {
  const key = (source, name) => pipelineHook(gitlabRun(2, source, 'failed', name)).incidentKey
  const prefix = 'x'.repeat(205)
  assert.notEqual(key('push', prefix + '1'), key('push', prefix + '2'))
  assert.notEqual(key('schedule', 'push'), key('push', null))
  assert.notEqual(key('push', 'build'), key('schedule', 'build'))
  assert.notEqual(key('push', 'build'), key(undefined, 'build'))
  assert.equal(key('push', null), key('push', ''))
})


test('GitLab · un incident nommé antérieur à la mise à jour reste lié au pipeline relu, sans rejouer son échec', async () => {
  const config = rule()
  const rows = [gitlabRun(1, 'push', 'success'), gitlabRun(2, 'push', 'failed'),
    gitlabRun(3, 'schedule', 'success'), gitlabRun(4, 'push', 'success')]
  let journal = {}
  // L’ancienne clé utilisait seulement « build », même si la source était connue.
  const legacy = pipelineHook({ ...rows[1], name: null, source: 'build' }).incidentKey
  for (let turn = 1; turn <= 4; turn++) {
    const now = instant(20 + turn)
    const request = async path => {
      const ok = data => ({ status: 200, data, headers: {} })
      if (path === 'projects/demo%2Fapp') return ok({ id: 5, path_with_namespace: 'demo/app' })
      if (path.includes('/jobs?') || path.includes('source=parent_pipeline')) return ok([])
      return ok(rows.slice(0, turn).reverse())
    }
    const result = await collectRepositoryEvents({ provider: 'gitlab', repo: 'demo/app', accountId: '5',
      families: config.families, comparisonRule: config, state: journal.state, request, now: Date.parse(now) })
    journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, config, now)))
    if (turn === 2) {
      for (const table of [journal.incidents, journal.state.incidents]) {
        table[legacy] = table[journal.pending[0].incidentKey]
        delete table[journal.pending[0].incidentKey]
      }
      journal.pending[0].incidentKey = legacy
    }
    if (turn === 3) assert.deepEqual(actions(journal), ['failed'])
  }
  assert.deepEqual(actions(journal), ['failed', 'recovered'])
  assert.deepEqual(journal.pending.map(e => Number(e.url.split('/').at(-1))), [2, 4])
  assert.equal(journal.incidents[legacy], undefined)
})
