import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectRepositoryEvents, repositoryAccess } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule, repositoryStatus } from '../lib/repository-rules.js'

const repo = 'demo/app'
const at = n => new Date(Date.UTC(2026, 2, 1, 0, 0, n)).toISOString()
const warning = /donnée-confidentielle|alice@example|127\.0\.0\.7|confidentiel.txt|interne\.test|projet_secret/
const hidden = { description: 'donnée-confidentielle', secret: 'donnée-confidentielle', title: 'donnée-confidentielle',
  html_url: 'https://interne.test', author: { username: 'alice@example' }, location: { path: 'confidentiel.txt' },
  raw_metadata: 'projet_secret', details: { author_email: 'alice@example', ip_address: '127.0.0.7' } }
const catalog = [
  ['codeAlert', 'code-scanning/alerts', 'open', 'fixed'],
  ['dependencyAlert', 'dependabot/alerts', 'open', 'fixed'],
  ['secretAlert', 'secret-scanning/alerts', 'open', 'resolved'],
  ['vulnerability', 'vulnerabilities', 'detected', 'resolved'],
  ['audit', 'audit_events'],
]
function item(type, id, n, state) {
  const values = { ...hidden, created_at: at(0), updated_at: at(n) }
  if (type === 'audit') return { ...values, id, author_id: 15, created_at: at(n), entity_type: 'Project', entity_id: 7 }
  if (type === 'vulnerability') return { ...values, id, project: { id: 7 }, state }
  return { ...values, number: id, state }
}
function scenario(types, overrides = {}) {
  const gl = types.some(t => ['audit', 'vulnerability'].includes(t))
  const provider = gl ? 'gitlab' : 'github'
  const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const rule = repositoryRule({ families: ['activity'], types, delivery: 'inbox', ...overrides })
  let previous = {}
  let n = 30
  return async (sources, { level = 40, maxRequests = 12, accountId = '8', projectId = 7 } = {}) => {
    const calls = []
    const now = at(++n)
    const result = await collectRepositoryEvents({
      provider, repo, families: rule.families, comparisonRule: rule, state: structuredClone(previous.state),
      expectedProjectId: '7', accountId, now: Date.parse(now), maxRequests,
      request: async path => {
        calls.push(path)
        if (path === root) return { status: 200, data: { id: projectId, [gl ? 'path_with_namespace' : 'full_name']: repo,
          permissions: { project_access: { access_level: level }, pull: true } } }
        const [key, params] = path.slice(root.length + 1).split('?')
        const input = sources[key]
        const data = typeof input === 'function' ? input(new URLSearchParams(params)) : input
        return Array.isArray(data) ? { status: 200, data } : data || { status: 404 }
      },
    })
    previous = repositoryBatch(previous, result, rule, now)
    const view = repositoryStatus({ repositoryJournal: previous })
    assert.equal(result.requests, calls.length)
    assert.ok(calls.length <= maxRequests)
    assert.doesNotMatch(JSON.stringify({ result, previous, view }), warning)
    assert.doesNotMatch(repositoryNotice({ provider, repo }, previous.pending), warning)
    return { result, view, calls, journal: previous }
  }
}

for (const [type, route, open, closed] of catalog) {
  test(type + ' · la première lecture est silencieuse et une nouvelle alerte ne copie aucune donnée privée', async () => {
    const poll = scenario([type])
    const first = item(type, 1, 1, open)
    const init = await poll({ [route]: [first] })
    assert.deepEqual(init.result.events, [])
    assert.equal(init.calls.length, 2)
    assert.equal(init.calls[1].split('?')[0].endsWith('/' + route), true)
    const q = new URLSearchParams(init.calls[1].split('?')[1])
    if (type === 'secretAlert') assert.equal(q.get('hide_secret'), 'true')
    if (type === 'audit') assert.equal(q.get('pagination'), 'keyset')
    const second = item(type, 2, 2, open)
    const next = await poll({ [route]: [second, first] })
    assert.deepEqual(next.result.events.map(e => [e.type, e.action]), [[type, 'created']])
    assert.equal(next.view.pending, 1)
    assert.equal(next.view.decisions[0].actor, '')
    assert.match(next.view.decisions[0].url, /^https:\/\/(github|gitlab)\.com\/demo\/app$/)
    const replay = await poll({ [route]: [{ ...second, title: 'donnée-confidentielle modifiée' }, first] })
    assert.equal(replay.result.events.length, 0)
    assert.equal(replay.view.pending, 1)
    if (closed) {
      const resolved = await poll({ [route]: [item(type, 2, 3, closed)] })
      const reopened = await poll({ [route]: [item(type, 2, 4, open)] })
      assert.equal(resolved.result.events[0].action, 'resolved')
      assert.equal(reopened.result.events[0].action, 'reopened')
      assert.equal(reopened.view.pending, 3)
    }
  })

  test(type + ' · le refus de lecture, la dissimulation et la panne suspendent les données de la source', async () => {
    const poll = scenario([type])
    await poll({ [route]: [] })
    const rows = [item(type, 11, 3, open)]
    const first = await poll({ [route]: rows })
    const id = first.view.decisions[0].id
    for (const status of [403, 404, 401, 503, 429]) {
      const blocked = await poll({ [route]: { status } })
      assert.equal(blocked.view.pending, 0)
      assert.deepEqual(blocked.view.decisions, [])
      assert.equal(blocked.view.pendingSince, null)
      assert.equal(blocked.view.lastReceivedAt, null)
      assert.equal(blocked.journal.pending[0].id, id)
      assert.equal(repositoryAccess(blocked.result).allowed(first.journal.pending[0]), false)
      const restored = await poll({ [route]: rows })
      assert.equal(restored.view.pending, 1)
      assert.deepEqual(restored.view.decisions.map(e => e.id), [id])
      assert.deepEqual(restored.result.events, [])
    }
    const waiting = await poll({ [route]: rows }, { maxRequests: 1 })
    assert.equal(repositoryAccess(waiting.result).allowed(first.journal.pending[0]), false)
  })

  test(type + ' · page étrangère refusée en bloc, sans déplacement de la référence', async () => {
    const poll = scenario([type])
    await poll({ [route]: [] })
    const good = item(type, 2, 1, open)
    const bad = { ...item(type, 3, 1, open), project_id: 444 }
    const refused = await poll({ [route]: [good, bad] })
    assert.deepEqual(refused.result.events, [])
    assert.equal(refused.result.state.streams[type].size, 0)
    assert.match(refused.view.coverage.activity.reason, /invalide/)
    const fixed = await poll({ [route]: [good] })
    assert.equal(fixed.view.pending, 1)
    const mismatch = await poll({ [route]: [good] }, { projectId: 44 })
    assert.equal(mismatch.calls.length, 1)
    assert.deepEqual(mismatch.result.events, [])
  })

  test(type + ' · les exclusions d’auteurs ne peuvent pas être contournées par un auteur inconnu', async () => {
    const poll = scenario([type], { excludeActors: ['alice'] })
    await poll({ [route]: [] })
    const next = await poll({ [route]: [item(type, 6, 6, open)] })
    assert.equal(next.view.pending, 0)
    assert.match(next.view.decisions[0].reason, /Auteur/)
  })
}

test('GitLab · une rétrogradation au rôle de développement masque les actions des autres personnes', async () => {
  const poll = scenario(['audit'])
  await poll({ audit_events: [] })
  const others = item('audit', 8, 2)
  const own = { ...item('audit', 9, 3), author_id: 8 }
  const both = await poll({ audit_events: [own, others] })
  assert.equal(both.view.pending, 2)
  const limited = await poll({ audit_events: [own] }, { level: 30 })
  assert.equal(limited.view.pending, 1)
  assert.equal(limited.view.decisions.length, 1)
  assert.ok(!('ownAudit' in limited.view.decisions[0]))
  assert.match(limited.view.coverage.activity.reason, /limité/)
  const invalid = await poll({ audit_events: [item('audit', 10, 4)] }, { level: 30 })
  assert.equal(invalid.result.events.length, 0)
  assert.equal(invalid.view.pending, 0)
  const restored = await poll({ audit_events: [own, others] })
  assert.equal(restored.view.pending, 2)
})

test('GitHub · un même numéro dans les trois flux désigne trois alertes indépendantes', async () => {
  const sources = catalog.slice(0, 3)
  const poll = scenario(sources.map(([type]) => type))
  await poll(Object.fromEntries(sources.map(([, route]) => [route, []])))
  const rows = Object.fromEntries(sources.map(([type, route]) => [route, [item(type, 1, 1, 'open')]]))
  const all = await poll(rows)
  assert.equal(new Set(all.view.decisions.map(e => e.id)).size, 3)
  const reduced = await poll({ ...rows, 'secret-scanning/alerts': { status: 403 } })
  assert.equal(reduced.view.pending, 2)
  assert.deepEqual(reduced.view.decisions.map(e => e.type).sort(), ['codeAlert', 'dependencyAlert'])
})

for (const [type, route, prefix, key, open] of [
  ['dependencyAlert', 'dependabot/alerts', 'https://api.github.com/repositories/7/', 'after', 'open'],
  ['audit', 'audit_events', 'https://gitlab.com/api/v4/projects/7/', 'cursor'],
]) {
  const link = (url, cursor) => '<' + url + route + '?' + key + '=' + cursor + '>; rel="next"'
  test(type + ' · reprise par curseur limité au projet, sans réutiliser l’adresse reçue', async () => {
    const poll = scenario([type])
    const pages = { [route]: q => q.has(key) ? [item(type, 3, 1, open)] :
      { status: 200, data: [item(type, 4, 2, open)], headers: {
        link: link(prefix, 'page-2').replace('; rel=', '; title="Suite, liste"; rel='),
      } } }
    let final
    for (let n = 0; n < 4; n++) {
      final = await poll(pages, { maxRequests: 2 })
      if (final.calls[1].includes(key + '=page-2')) break
    }
    assert.ok(final.calls[1].includes(key + '=page-2'))
    assert.ok(final.calls[1].startsWith('projects/demo%2Fapp/') || final.calls[1].startsWith('repos/demo/app/'))
    assert.equal(final.result.state.streams[type].size, 2)
    assert.equal(final.result.state.streams[type].ready, true)
    assert.equal(final.view.pending, 0)
  })
  test(type + ' · un lien étranger ou un curseur ambigu ne quitte pas le projet', async () => {
    for (const routeLink of [link('https://interne.test/', 'abc'), link(prefix.replace('/7/', '/8/'), 'abc'),
      link(prefix, 'abc&' + key + '=abc'), link(prefix, 'abc') + ', ' + link(prefix, 'autre'),
      link('https://interne.test/', 'abc').replace('; rel=', '; type="text/html"; rel=')]) {
      const poll = scenario([type])
      const result = await poll({ [route]: { status: 200, data: [item(type, 2, 1, open)], headers: { link: routeLink } } })
      assert.equal(result.calls.length, 2)
      assert.equal(result.result.state.streams[type].size, 0)
      assert.match(result.view.coverage.activity.reason, /invalide/)
    }
  })
}

test('Le nettoyage des anciennes alertes génériques ne révèle plus les compteurs lors du relevé suivant', () => {
  const prior = { type: 'activity', family: 'activity', id: 'legacy', title: 'Alerte de détection de secret' }
  const old = { decisions: [prior], pending: [prior], inbox: [prior], lastReceivedAt: at(1),
    pendingSince: at(1), lastDeliveredAt: at(2), lastNotifiedAt: at(3), duplicates: 2 }
  const changed = repositoryBatch(old, { events: [], coverage: {} }, repositoryRule({ families: ['activity'] }), at(4))
  const view = repositoryStatus({ repositoryJournal: changed })
  assert.equal(view.duplicates, 0)
  assert.equal(view.pending, 0)
  assert.deepEqual(view.decisions, [])
  for (const key of ['lastDeliveredAt', 'lastNotifiedAt', 'lastReceivedAt', 'pendingSince']) assert.ok(!view[key])
})

for (const [type, route, open] of [catalog[2], catalog[3]]) {
  test(type + ' · la baisse des droits et le quota de la première requête masquent les détails précédents', async () => {
    const poll = scenario([type])
    await poll({ [route]: [] })
    const known = await poll({ [route]: [item(type, 1, 1, open)] })
    const limited = await poll({ [route]: [] }, { level: 10, maxRequests: 1 })
    assert.deepEqual(limited.view.decisions, [])
    assert.equal(limited.view.pending, 0)
    assert.equal(limited.view.lastReceivedAt, null)
    assert.equal(limited.journal.pending.length, 1)
    assert.equal(known.result.state.streams[type].readable, true)
    const returnOfAccess = await poll({ [route]: [item(type, 1, 1, open)] })
    assert.equal(returnOfAccess.view.pending, 1)
  })
}

test('GitLab · une action de groupe ne peut pas produire une entrée dans le journal du projet', async () => {
  const poll = scenario(['audit'])
  await poll({ audit_events: [] })
  for (const shape of [{ entity_type: 'Group' }, { entity_id: 8 }, { details: { entity_path: 'autre/app' } }]) {
    const refused = await poll({ audit_events: [{ ...item('audit', 8, 2), ...shape }] })
    assert.deepEqual(refused.result.events, [])
    assert.equal(refused.result.state.streams.audit.size, 0)
    assert.match(refused.view.coverage.activity.reason, /invalide/)
  }
})
