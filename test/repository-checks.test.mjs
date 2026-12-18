import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'

const sha = 'a'.repeat(40)
const other = 'b'.repeat(40)
const instant = n => new Date(Date.UTC(2026, 11, 17, 12, 0, n)).toISOString()
const head = (name = 'main', value = sha) => ({ name, commit: { sha: value } })
const run = (id, conclusion = 'failure', n = 1) => ({
  id, name: 'Validation', status: conclusion ? 'completed' : 'in_progress', conclusion,
  app: { slug: 'externe' }, head_sha: sha, started_at: instant(0), completed_at: conclusion ? instant(n) : null,
})
const status = (id, state = 'error', n = 1) => ({
  id, context: 'Validation', state, updated_at: instant(n), creator: { login: 'robot', type: 'Bot' },
  target_url: 'https://ailleurs.invalid/?mot=confidentiel',
})
const checks = '/commits/' + sha + '/check-runs'
const statuses = '/commits/' + sha + '/statuses'
const short = e => [e.channel, e.action, e.resourceId, e.branch]

function fixture(options = {}) {
  const repository = 'repos/demo/app'
  const rule = repositoryRule({ families: ['ci'], types: ['check'], delivery: 'inbox', ...options })
  const data = {
    '': { id: 11, full_name: 'demo/app' }, '/actions/runs': { workflow_runs: [] },
    '/branches': [head()], [checks]: { check_runs: [] }, [statuses]: [],
  }
  let state, tick = 10
  const calls = []
  async function poll(settings = {}) {
    calls.length = 0
    const before = structuredClone(state)
    const result = await collectRepositoryEvents({
      provider: 'github', repo: 'demo/app', comparisonRule: rule, families: rule.families,
      state, now: Date.parse(instant(tick++)), ...settings,
      request: async path => {
        calls.push(path.slice(repository.length))
        const [key, query] = calls.at(-1).split('?')
        const page = Number(new URLSearchParams(query).get('page') || 1)
        const reply = data[key]
        if (typeof reply === 'function') return reply(page)
        return reply === undefined ? { status: 404 } : { status: 200, data: reply }
      },
    })
    assert.deepEqual(state, before)
    assert.equal(result.requests, calls.length)
    assert.ok(calls.length <= (settings.maxRequests ?? 12))
    state = JSON.parse(JSON.stringify(result.state))
    return result
  }
  return { data, calls, poll, rule, get state() { return state } }
}

test('GitHub relève sans Actions deux contrôles homonymes et retrouve leurs transitions au redémarrage', async () => {
  const h = fixture()
  assert.deepEqual((await h.poll()).events, [])
  assert.deepEqual(h.calls, ['', '/branches?per_page=100&page=1', checks + '?filter=all&per_page=100&page=1',
    statuses + '?per_page=100&page=1'])
  h.data[checks].check_runs.push(run(1), { ...run(2), app: { slug: 'github-actions' } })
  h.data[statuses].push(status(1))
  const result = await h.poll()
  assert.equal(result.coverage.ci.status, 'partial')
  assert.match(result.coverage.ci.reason, /têtes de branches/)
  assert.deepEqual(result.events.map(short), [['check_run', 'failed', '1', 'main'], ['status', 'failed', '1', 'main']])
  assert.equal(new Set(result.events.map(e => e.correlationKey)).size, 2)
  assert.ok(result.events.every(e => e.sha === sha && e.url === 'https://github.com/demo/app/commit/' + sha))
  assert.ok(!JSON.stringify(result).includes('confidentiel'))
  assert.deepEqual((await h.poll()).events, [])
  h.data[checks].check_runs[0] = run(1, 'success', 12)
  h.data[statuses].unshift(status(3, 'success', 13))
  const fresh = await h.poll()
  assert.deepEqual(fresh.events.map(short), [['check_run', 'success', '1', 'main'], ['status', 'success', '3', 'main']])
  assert.deepEqual(fresh.events.map(e => e.at), [instant(12), instant(13)])
  assert.deepEqual((await h.poll()).events, [])
})

test('Un filtre de branche vise le bon SHA y compris en présence de branches identiques et de jokers', async () => {
  const h = fixture({ types: ['ch*'], branches: ['stable/*'] })
  h.data['/branches'] = [head(), head('stable/v1'), head('essai', other)]
  h.data[checks].check_runs.push(run(11))
  const result = await h.poll({ includeInitial: true })
  assert.deepEqual(result.events.map(short), [['check_run', 'failed', '11', 'stable/v1']])
  assert.equal(h.calls.filter(c => c.includes('/commits/')).length, 2)
  assert.ok(!h.calls.some(c => c.includes(other)))
  // Une deuxième branche ne change pas la révision du contrôle déjà acquis.
  h.data['/branches'].push(head('stable/v2'))
  assert.deepEqual((await h.poll()).events, [])
  const all = fixture({ types: [], families: ['ci', 'git'] })
  Object.assign(all.data, h.data)
  const full = await all.poll({ includeInitial: true })
  assert.equal(all.calls.filter(c => c.startsWith('/branches?')).length, 1)
  assert.deepEqual(full.events.filter(e => e.type === 'check').map(short), [['check_run', 'failed', '11', '']])
  assert.equal(full.events.filter(e => e.type === 'branch').length, 4)
})

test('Le premier relevé silencieux reprend une seconde page et signale une modification plus récente que le début', async () => {
  const h = fixture()
  h.data[checks] = page => page === 1
    ? { status: 200, headers: { link: '<https://ailleurs.invalid/>; rel="next"' }, data: { check_runs: [run(1)] } }
    : { status: 200, data: { check_runs: [run(2, 'success', 2), run(3, 'failure', 11)] } }
  const first = await h.poll({ maxRequests: 3 })
  assert.equal(first.state.queues.checkRun[0].page, 2)
  assert.match(first.coverage.ci.reason, /vérifications externes en attente/)
  assert.deepEqual(first.events, [])
  const resumed = await h.poll()
  assert.ok(h.calls.some(c => c === checks + '?filter=all&per_page=100&page=2'))
  assert.deepEqual(resumed.events.map(short), [['check_run', 'failed', '3', 'main']])
  assert.deepEqual((await h.poll()).events, [])
})

test('Les refus et les quotas sur les statuts ne masquent ni les vérifications ni la reprise', async () => {
  const h = fixture()
  await h.poll()
  h.data[checks].check_runs = [run(7)]
  h.data[statuses] = () => ({ status: 403 })
  const denied = await h.poll()
  assert.match(denied.coverage.ci.reason, /statuts de commit · HTTP 403/)
  assert.deepEqual(denied.events.map(short), [['check_run', 'failed', '7', 'main']])
  h.data[statuses] = () => ({ status: 429, headers: { 'Retry-After': '60' } })
  const limited = await h.poll()
  assert.equal(limited.retryAfterSec, 60)
  assert.match(limited.coverage.ci.reason, /quota/i)
  assert.equal(limited.state.queues.commitStatus.length, 1)
  h.data[statuses] = [status(8)]
  const resumed = await h.poll()
  assert.deepEqual(resumed.events.map(short), [['status', 'failed', '8', 'main']])
  assert.doesNotMatch(resumed.coverage.ci.reason, /HTTP|quota|en attente/)
})

test('Aucune page étrangère ni référence locale invalide ne valide la progression', async () => {
  const h = fixture()
  await h.poll()
  h.data[checks].check_runs = [run(9), { ...run(10), head_sha: other }]
  h.data[statuses] = [{ ...status(12), sha: other }]
  const foreign = await h.poll()
  assert.deepEqual(foreign.events, [])
  assert.equal(foreign.state.streams.checkRun.size, 0)
  assert.match(foreign.coverage.ci.reason, /réponse invalide/)
  assert.equal(foreign.state.queues.checkRun[0].page, 1)
  h.state.queues.checkRun[0].id = '../autre'
  h.data['/branches'] = [head('main', '../autre')]
  const invalid = await h.poll()
  assert.match(invalid.coverage.ci.reason, /référence invalide/)
  assert.ok(h.calls.every(path => !path.includes('../')))
})

test('Le préréglage incidents et les filtres de tâche conservent le seul coût Actions', async () => {
  for (const options of [{ preset: 'ci-incidents' }, { types: ['pipeline', 'job'] },
    { types: [], jobNames: ['Tests'] }, { types: ['j*'] }]) {
    const h = fixture(options)
    const result = await h.poll()
    assert.deepEqual(h.calls, ['', '/actions/runs?per_page=100&page=1'])
    assert.deepEqual(result.coverage.ci, { status: 'active', reason: '' })
  }
})

test('La règle sans filtre inclut les contrôles sans pipeline et respecte les exclusions de robots', async () => {
  const h = fixture({ types: [], bots: false })
  await h.poll()
  h.data[checks].check_runs = [run(1)]
  h.data[statuses] = [status(2), { ...status(3), creator: { login: 'alice', type: 'User' } }]
  const result = await h.poll()
  assert.ok(h.calls.some(c => c.startsWith('/actions/runs?')))
  assert.equal(result.events.length, 3)
  const journal = repositoryBatch({}, result, h.rule, instant(15))
  assert.deepEqual(journal.pending.map(e => e.actor), ['alice'])
  assert.match(journal.decisions.find(e => !e.actor).reason, /inconnu/)
})

test('Les têtes paginées progressent sous un budget de deux appels, sans événement Git ni répétition', async () => {
  const h = fixture()
  h.data['/branches'] = page => page === 1
    ? { status: 200, headers: { link: '<https://ailleurs.invalid/>; rel="next"' }, data: [head()] }
    : { status: 200, data: [head('stable', other)] }
  h.data[checks.replace(sha, other)] = { check_runs: [] }
  h.data[statuses.replace(sha, other)] = []
  const events = []
  for (let n = 0; n < 20; n++) {
    if (n === 7) h.data[statuses.replace(sha, other)].push(status(17, 'success', 17))
    const result = await h.poll({ maxRequests: 2 })
    events.push(...result.events)
    assert.equal(result.requests, 2)
  }
  assert.deepEqual(events.map(short), [['status', 'success', '17', 'stable']])
})

test('Une seconde page en panne ne bloque pas un nouvel échec de la même révision', async () => {
  const h = fixture()
  let rows = [run(1)]
  h.data[checks] = page => page === 1
    ? { status: 200, headers: { link: '<https://ailleurs.invalid/>; rel="next"' }, data: { check_runs: rows } }
    : { status: 503 }
  assert.deepEqual((await h.poll()).events, [])
  rows = [run(2, 'failure', 11), ...rows]
  const results = []
  for (let i = 0; i < 3; i++) {
    const r = await h.poll()
    results.push(...r.events)
    assert.equal(r.state.queues.checkRun[0].page, 2)
    assert.ok(h.calls.filter(c => c.startsWith(checks) && c.endsWith('page=1')).length <= 1)
    assert.ok(h.calls.some(c => c.startsWith(checks) && c.endsWith('page=2')))
  }
  assert.deepEqual(results.map(short), [['check_run', 'failed', '2', 'main']])
})

test('Un filtre qui retient plusieurs branches identiques conserve une seule notification sans deviner la branche', async () => {
  const h = fixture({ branches: ['stable/*'] })
  h.data['/branches'] = [head('stable/a'), head('stable/b'), head()]
  await h.poll()
  h.data[statuses].push(status(2))
  const journal = repositoryBatch({}, await h.poll(), h.rule, instant(15))
  assert.deepEqual(journal.pending.map(e => [e.branch, e.action]), [['', 'failed']])
})

test('Revenir à un ancien commit ne réveille pas la session pour des échecs antérieurs à la veille', async () => {
  const h = fixture()
  await h.poll()
  h.data['/branches'] = [head('main', other)]
  h.data[checks.replace(sha, other)] = { check_runs: [run(1), run(2, 'success', 2), run(3, 'failure', 11)]
    .map(row => ({ ...row, head_sha: other })) }
  h.data[statuses.replace(sha, other)] = [status(4)]
  const fresh = await h.poll()
  assert.deepEqual(fresh.events.map(short), [['check_run', 'failed', '3', 'main']])
  assert.deepEqual((await h.poll()).events, [])
})

test('Un filtre combiné rapproche la branche du sondage et l’auteur du relais dans les deux sens', async () => {
  for (const names of [['main'], ['main', 'maintenance']]) {
    const h = fixture({ branches: ['ma*'], bots: false, excludeActors: ['bloque'] })
    h.data['/branches'] = names.map(name => head(name))
    await h.poll()
    h.data[checks].check_runs.push(run(7))
    const result = await h.poll()
    const rest = result.events[0]
    for (const actor of ['alice', 'bloque', 'automate']) {
      const relay = { ...rest, id: 'relais', source: 'webhook', actor, bot: actor === 'automate', branch: '', branchCandidates: undefined }
      for (const events of [[rest, relay], [relay, rest]]) {
        let journal = { hookSince: instant(1) }
        for (const event of events) {
          journal = repositoryBatch(journal, { ...result, events: [event] }, h.rule, instant(15))
          journal = JSON.parse(JSON.stringify(journal))
        }
        assert.deepEqual(journal.pending.map(e => e.actor), actor === 'alice' ? ['alice'] : [])
        assert.equal(journal.decisions.length, 1)
      }
    }
  }
})

test('Une lecture retardée garde le lien et indique que la branche a avancé', async () => {
  const h = fixture()
  await h.poll()
  h.data[checks] = () => ({ status: 503 })
  await h.poll()
  h.data['/branches'] = [head('main', other)]
  h.data[checks] = { check_runs: [run(9, 'failure', 12)] }
  h.data[checks.replace(sha, other)] = { check_runs: [] }
  h.data[statuses.replace(sha, other)] = []
  const result = await h.poll()
  assert.equal(result.events.length, 1)
  assert.equal(result.events[0].title, 'Ancienne révision aaaaaaaa · Validation')
  assert.equal(result.events[0].url, 'https://github.com/demo/app/commit/' + sha)
})

for (const [source, path] of [['checkRun', checks], ['commitStatus', statuses]]) {
  test('GitHub · seule la relecture du même commit depuis le début lève le refus de ' + source, async () => {
    const h = fixture()
    await h.poll()
    const pages = []
    const reply = (rows, headers) => ({ status: 200, data: source === 'checkRun' ? { check_runs: rows } : rows, headers })
    const more = () => reply([source === 'checkRun' ? run(7) : status(7)], { 'x-next-page': '2', 'retry-after': '5' })
    let headReply = more
    h.data[path] = page => {
      pages.push(page)
      return page === 1 ? headReply() : reply([])
    }
    await h.poll()
    headReply = () => ({ status: 403 })
    for (let i = 0; i < 2; i++) {
      const r = await h.poll()
      assert.equal(pages.at(-1), 1)
      assert.deepEqual(Object.values(r.state.refusals[source]), [403])
    }
    headReply = more
    for (let i = 0; i < 2; i++) assert.ok((await h.poll()).state.refusals[source])
    const completed = await h.poll()
    assert.deepEqual(pages, [1, 1, 1, 1, 1, 2])
    assert.ok(!completed.state.refusals?.[source])
    assert.deepEqual(completed.events, [])
  })
}
