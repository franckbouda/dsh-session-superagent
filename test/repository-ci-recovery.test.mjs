import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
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
