import test from 'node:test'
import assert from 'node:assert/strict'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryRule, repositoryBatch, repositoryStatus } from '../lib/repository-rules.js'

const repo = 'equipe/projet'
const at = '2026-03-10T12:00:00.000Z'
const ok = data => ({ status: 200, data })
const error = status => ({ status, data: { message: 'DETAIL_INTERDIT' } })
const statuses = view => Object.fromEntries(view.sources.map(s => [s.key, s.status]))
function monitor(provider, families, types) {
  const gl = provider === 'gitlab'
  const root = gl ? 'projects/equipe%2Fprojet' : 'repos/equipe/projet'
  const rule = repositoryRule({ families, types })
  let previous = {}
  return async (routes, options) => {
    const calls = []
    const result = await collectRepositoryEvents({ repo, provider, families, accountId: 13,
      comparisonRule: rule, state: previous.state, now: Date.parse(at), ...options,
      request: async path => {
        if (path === root) return ok({ id: 8, [gl ? 'path_with_namespace' : 'full_name']: repo, archived: false,
          permissions: { project_access: { access_level: 40 } } })
        const [route, query] = path.slice(root.length + 1).split('?')
        calls.push(route)
        const reply = routes[route]
        return typeof reply === 'function' ? reply(new URLSearchParams(query)) : reply || ok([])
      } })
    previous = repositoryBatch(previous, result, rule, at)
    const view = repositoryStatus({ repositoryJournal: previous })
    assert.doesNotMatch(JSON.stringify(view), /DETAIL_INTERDIT|interne\.invalid/)
    return { result, view, calls }
  }
}

for (const [provider, one, two, first, second] of [
  ['github', 'codeAlert', 'dependencyAlert', 'code-scanning/alerts', 'dependabot/alerts'],
  ['gitlab', 'vulnerability', 'audit', 'vulnerabilities', 'audit_events'],
]) {
  test(provider + ' · les droits de chaque liste sont indépendants au retrait et à la reprise', async () => {
    const poll = monitor(provider, ['activity', 'issues'], ['issue', one, two])
    const baseline = await poll({})
    const complete = { issue: 'active', [one]: 'active', [two]: 'active' }
    assert.deepEqual(statuses(baseline.view), complete)
    assert.deepEqual(baseline.calls.sort(), ['issues', first, second].sort())
    const { view } = await poll({ [first]: error(403), [second]: error(404) })
    assert.deepEqual(statuses(view), { issue: 'active', [one]: 'forbidden', [two]: 'unavailable' })
    assert.equal(view.sources.find(row => row.key === one).httpStatus, 403)
    assert.equal(view.sources.find(row => row.key === two).httpStatus, 404)
    assert.equal(view.coverage.issues.status, 'active')
    assert.match(view.coverage.activity.reason, /403/)
    assert.equal(view.sources.length, 3)
    for (const source of view.sources) {
      assert.deepEqual(source.families, [source.key === 'issue' ? 'issues' : 'activity'])
      assert.ok(source.label && typeof source.reason === 'string')
    }
    const waiting = await poll({}, { maxRequests: 1 })
    assert.deepEqual(statuses(waiting.view), { issue: 'pending', [one]: 'forbidden', [two]: 'unavailable' })
    assert.match(waiting.view.sources.find(row => row.key === one).reason, /confirmer|rétablir/i)
    assert.deepEqual(statuses((await poll({ [second]: error(404) })).view), { ...complete, [two]: 'unavailable' })
    assert.deepEqual(statuses((await poll({})).view), complete)
  })

  test(provider + ' · distinguer un quota de la perte de droits et une panne de la liste vide', async () => {
    const poll = monitor(provider, ['activity'], [one])
    for (const code of [403, 429]) {
      const { view } = await poll({ [first]: { ...error(code), headers: { 'retry-after': '32' } } })
      assert.equal(view.sources[0].status, 'deferred')
      assert.equal(view.sources[0].httpStatus, code)
      assert.match(view.sources[0].reason, /quota|limite/i)
    }
    assert.equal((await poll({ [first]: error(503) })).view.sources[0].status, 'unavailable')
    assert.equal((await poll({})).view.sources[0].status, 'active')
    const noAccount = await poll({}, { accountId: null })
    assert.deepEqual(noAccount.calls, [])
    assert.equal(noAccount.view.sources[0].status, 'pending')
    assert.match(noAccount.view.sources[0].reason, /compte/)
    assert.equal(noAccount.view.sources[0].httpStatus, undefined)
  })

  test(provider + ' · une dernière page identique à la précédente ne prouve pas une lecture complète', async () => {
    const poll = monitor(provider, ['activity'], [one])
    const record = provider === 'github' ? { number: 9, state: 'open' } : { id: 9, state: 'detected' }
    const { result } = await poll({ [first]: query => ({
      ...ok([{ ...record, project_id: 8, created_at: at }]),
      headers: { 'x-next-page': query.get('page') === '1' ? '2' : '' },
    }) })
    assert.equal(result.state.streams[one].readable, false)
    assert.match(result.coverage.activity.reason, /invalide/)
    const wrong = await poll({ [first]: { ...ok([]), headers: { 'x-page': '3' } } })
    assert.equal(wrong.result.state.streams[one].readable, false)
    assert.match(wrong.result.coverage.activity.reason, /invalide/)
  })
}

test('Paramètres et paquets GitHub · distinguer les métadonnées visibles de la réception par relais', async () => {
  const { calls, view } = await monitor('github', ['activity', 'releases'], ['settings', 'package'])({})
  assert.deepEqual(calls, [])
  assert.deepEqual(statuses(view), { settings: 'partial', package: 'relay' })
  assert.match(view.sources.find(row => row.key === 'settings').reason, /visible/i)
  assert.match(view.sources.find(row => row.key === 'package').reason, /relais/i)
})

test('Un détail sans parent ne revendique aucun droit de lecture', async () => {
  const { view } = await monitor('github', ['reviews'], ['review'])({})
  assert.deepEqual(statuses(view), { pull: 'active', review: 'idle' })
  assert.match(view.sources[1].reason, /vérifier/)
})

test('GitLab · une source commune figure une seule fois dans le détail', async () => {
  const { view } = await monitor('gitlab', ['issues', 'comments', 'reviews'], [])({})
  assert.equal(view.sources.filter(s => s.key === 'issue').length, 1)
  assert.deepEqual(view.sources.find(s => s.key === 'issue').families, ['issues', 'comments'])
  assert.deepEqual(view.sources.find(s => s.key === 'pull').families, ['reviews', 'comments'])
})

test('Une liste inaccessible ne révèle pas les compteurs du journal ni les dates de ses titres', () => {
  const issue = { type: 'issue', family: 'issues', title: 'TITRE_INTERDIT' }
  const visible = { type: 'release', family: 'releases', title: 'Version' }
  const rows = [issue, visible]
  const journal = { state: { streams: { issue: { readable: false } } }, pending: rows, decisions: rows, inbox: rows,
    pendingSince: at, duplicates: 6, lastReceivedAt: at, lastNotifiedAt: at, lastDeliveredAt: at }
  const status = repositoryStatus({ repositoryJournal: journal })
  assert.doesNotMatch(JSON.stringify(status), /TITRE_INTERDIT|2026-03-10/)
  assert.equal(status.pending, 1)
  assert.equal(status.unread, 1)
  assert.equal(status.duplicates, 0)
  assert.equal(status.decisions[0].title, 'Version')
  assert.equal(journal.pending.length, 2)
  journal.state.streams.issue.readable = true
  const restored = repositoryStatus({ repositoryJournal: journal })
  assert.equal(restored.pending, 2)
  assert.equal(restored.duplicates, 6)
  assert.equal(restored.lastReceivedAt, at)
})
