import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule, simulateRepositoryEvent } from '../lib/repository-rules.js'

const instant = n => new Date(Date.UTC(2026, 10, 20, 0, 0, n)).toISOString()
const row = (id, name = 'recette', fields = {}) => ({ id, name, created_at: instant(1), updated_at: instant(2), ...fields })
const compact = rows => rows.map(e => [e.action, e.resourceId, e.title])

function fixture(provider, filters = {}) {
  const gl = provider === 'gitlab'
  const repo = gl ? 'groupe/projet/app' : 'demo/app'
  const base = gl ? 'projects/groupe%2Fprojet%2Fapp' : 'repos/demo/app'
  const rule = repositoryRule({ families: ['releases'], types: ['environment'], delivery: 'inbox', ...filters })
  let journal = {}, tick = 10
  const calls = []
  function page(rows, total = rows.length, more = false) {
    const headers = gl ? { 'x-total': String(total), 'x-next-page': more ? '2' : '' }
      : more ? { link: '<https://ailleurs.invalid/>; rel="next"' } : {}
    return { status: 200, headers, data: gl ? rows : { environments: rows, total_count: total } }
  }
  async function poll(input, options = {}) {
    calls.length = 0
    const previous = structuredClone(journal.state)
    const now = instant(tick++)
    const result = await collectRepositoryEvents({
      provider, repo, families: rule.families, comparisonRule: rule, now: Date.parse(now), state: journal.state, ...options,
      request: async path => {
        calls.push(path)
        if (path === base) return { status: 200, data: { id: 64 } }
        if (!path.startsWith(base + '/environments?')) return { status: 200, data: [] }
        const index = Number(new URLSearchParams(path.split('?')[1]).get('page'))
        return typeof input === 'function' ? input(index) : Array.isArray(input) ? page(input) : input
      },
    })
    assert.deepEqual(journal.state, previous)
    assert.equal(result.requests, calls.length)
    assert.ok(calls.length <= (options.maxRequests || 12))
    assert.ok(calls.every(path => path === base || path.startsWith(base + '/')))
    journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, rule, now)))
    return { ...result, journal, stream: result.state.streams.environment, report: result.coverage.releases }
  }
  return { poll, page, calls, rule }
}

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const forge = gl ? 'GitLab' : 'GitHub'
  test(forge + ' suit les créations, changements, suppressions et recréations sans doubler une notification', async () => {
    const h = fixture(provider)
    const initial = await h.poll([row(1, 'stable')])
    assert.equal(initial.report.status, 'active')
    assert.deepEqual(initial.events, [])
    assert.equal(h.calls.length, 2)
    assert.match(h.calls[1], /\/environments\?per_page=100&page=1$/)
    const added = await h.poll([row(1, 'stable'), row(2)])
    assert.deepEqual(compact(added.events), [['created', '2', 'recette']])
    const changed = await h.poll([row(2, 'renommé'), row(1, 'stable')])
    assert.deepEqual(compact(changed.events), [['updated', '2', 'renommé']])
    const missing = await h.poll([row(1, 'stable')])
    assert.equal(missing.report.status, 'partial')
    assert.match(missing.report.reason, /suppressions à confirmer · 1/)
    assert.equal(missing.journal.complete, false)
    const deletion = await h.poll([row(1, 'stable')])
    assert.deepEqual(compact(deletion.events), [['deleted', '2', 'renommé']])
    assert.equal(deletion.report.status, 'active')
    assert.deepEqual((await h.poll([row(1, 'stable')])).events, [])
    const returned = await h.poll([row(1, 'stable'), row(2)])
    assert.deepEqual(compact(returned.events), [['created', '2', 'recette']])
    assert.equal(new Set(returned.journal.pending.map(e => e.id)).size, 4)
    assert.ok(returned.events[0].url.startsWith(gl ? 'https://gitlab.com/groupe/projet/app/' : 'https://github.com/demo/app/'))
    assert.match(repositoryNotice({ repo: 'demo/app' }, returned.journal.pending), /Environnement/)
  })

  test(forge + ' conserve l’inventaire validé pendant une panne, puis reprend la bonne page', async () => {
    const h = fixture(provider)
    const original = [row(1), row(2, 'stable')]
    const baseline = await h.poll(original)
    const pages = index => index === 1 ? h.page([row(1, 'renommé')], 2, true) : h.page([row(3, 'essai')], 2)
    const start = await h.poll(pages, { maxRequests: 2 })
    assert.equal(start.stream.page, 2)
    assert.deepEqual(start.stream.entries, baseline.stream.entries)
    assert.deepEqual(start.events, [])
    const failed = await h.poll({ status: 503 })
    assert.equal(failed.stream.page, 2)
    assert.match(failed.report.reason, /503/)
    assert.deepEqual(failed.stream.entries, baseline.stream.entries)
    const end = await h.poll(pages)
    assert.match(h.calls[1], /page=2$/)
    assert.deepEqual(compact(end.events), [['updated', '1', 'renommé'], ['created', '3', 'essai']])
    assert.deepEqual(end.stream.absent, ['2'])
    const back = await h.poll([row(3, 'essai'), row(2, 'stable'), row(1, 'renommé')])
    assert.deepEqual(back.events, [])
    assert.deepEqual(back.stream.absent, [])
  })

  test(forge + ' ne traite ni un refus ni une liste tronquée comme une suppression', async () => {
    const h = fixture(provider)
    await h.poll([row(8)])
    await h.poll([])
    const refused = await h.poll({ status: 403 })
    assert.equal(refused.report.status, 'forbidden')
    assert.match(refused.report.reason, /environnements · HTTP 403/)
    assert.equal(refused.stream.size, 1)
    assert.deepEqual((await h.poll([])).events, [])
    for (const bad of [h.page([], 1), h.page([row(8), row(8)]), h.page([row('8/9')]),
      h.page([row(9, 'essai', { project_id: 65 })]), h.page([row(8)], 1, true)]) {
      const result = await h.poll(bad)
      assert.equal(result.stream.page, 1)
      assert.equal(result.stream.size, 1)
      assert.deepEqual(result.events, [])
      assert.match(result.report.reason, /invalide/)
    }
    assert.deepEqual((await h.poll([row(8)])).events, [])
  })

  test(forge + ' écarte les changements de total et les identifiants en double entre deux pages', async () => {
    const h = fixture(provider)
    await h.poll([row(4)])
    for (const second of [h.page([row(7)], 3), h.page([row(4)], 2)]) {
      const result = await h.poll(i => i === 1 ? h.page([row(4, 'autre')], 2, true) : second)
      assert.match(result.report.reason, /invalide/)
      assert.equal(result.stream.staged, undefined)
      assert.deepEqual(result.events, [])
      assert.deepEqual((await h.poll([row(4)])).events, [])
    }
  })

  test(forge + ' conserve les modifications intervenues pendant l’initialisation sous quota', async () => {
    const h = fixture(provider)
    const first = h.page([row(1)], 3, true)
    Object.assign(first.headers, { 'x-ratelimit-remaining': '0', 'retry-after': '60' })
    const blocked = await h.poll(first)
    assert.equal(blocked.retryAfterSec, 60)
    assert.equal(blocked.stream.page, 2)
    const resumed = await h.poll(h.page([row(2, 'ancien'), row(3, 'récent', { updated_at: instant(11) })], 3))
    assert.deepEqual(compact(resumed.events), [['updated', '3', 'récent']])
    assert.equal(resumed.stream.size, 3)
  })

  test(forge + ' limite les grands lots sans perdre la 301e modification ni rediffuser les 300 premières', async () => {
    const h = fixture(provider)
    await h.poll([])
    const rows = Array.from({ length: 301 }, (_, i) => row(i + 1, 'env-' + i))
    function pages(n) {
      const reply = h.page(rows.slice((n - 1) * 100, n * 100), rows.length, n < 4)
      if (gl && n < 4) reply.headers['x-next-page'] = String(n + 1)
      return reply
    }
    const first = await h.poll(pages)
    assert.equal(first.events.length, 300)
    assert.match(first.report.reason, /restant à traiter · 1/)
    const next = await h.poll(pages)
    assert.deepEqual(compact(next.events), [['created', '301', 'env-300']])
    assert.equal(next.journal.pending.length, 301)
    assert.equal(next.report.status, 'active')
    assert.deepEqual((await h.poll(pages)).events, [])
  })

  test(forge + ' applique les filtres à la simulation et aux changements de configuration sans stocker les données privées', async () => {
    const h = fixture(provider, { types: ['envir*'], actions: ['updated'] })
    const metadata = gl
      ? { description: 'description privée', tier: 'testing', state: 'available', external_url: 'https://prive.invalid/identifiant' }
      : { protection_rules: [{ type: 'required_reviewers',
        reviewers: [1, 2].map(id => ({ type: 'User', reviewer: { id, login: 'lecteur-privé' } })) }] }
    const before = row(9, 'recette', metadata)
    await h.poll([before])
    if (!gl) before.protection_rules[0].reviewers.reverse()
    assert.deepEqual((await h.poll([before])).events, [])
    const after = structuredClone(before)
    if (gl) after.state = 'stopped'
    else after.protection_rules[0].reviewers[0].reviewer.id = 8
    const changed = await h.poll([after])
    assert.deepEqual(compact(changed.events), [['updated', '9', 'recette']])
    assert.doesNotMatch(JSON.stringify(changed), /description privée|prive\.invalid|lecteur-privé/)
    assert.equal(changed.journal.pending.length, 1)
    assert.equal(simulateRepositoryEvent(h.rule, changed.events[0]).matched, true)
    await h.poll([])
    const removed = await h.poll([])
    assert.equal(removed.journal.pending.length, 1)
    assert.equal(removed.journal.decisions[0].matched, false)
    assert.equal(simulateRepositoryEvent(h.rule, removed.events[0]).matched, false)
  })
}

test('Le modèle des livraisons inclut les environnements et une règle limitée aux versions ne les interroge pas', async () => {
  for (const provider of ['github', 'gitlab']) {
    const h = fixture(provider, { preset: 'deliveries', types: [] })
    const result = await h.poll([row(1)], { includeInitial: true })
    assert.deepEqual(compact(result.events), [['created', '1', 'recette']])
    assert.equal(result.report.status, 'partial')
    const single = fixture(provider, { types: ['release'] })
    await single.poll([])
    assert.deepEqual(single.calls.slice(1).map(s => s.slice(s.lastIndexOf('/') + 1)), ['releases?per_page=100&page=1'])
  }
})

test('Un dépassement de capacité ne remplace jamais l’inventaire par une liste vide', async () => {
  const h = fixture('github')
  await h.poll([row(1)])
  const large = await h.poll(h.page([row(2)], 2001, true))
  assert.equal(large.report.status, 'partial')
  assert.match(large.report.reason, /limite des environnements/)
  assert.equal(large.stream.size, 1)
  assert.deepEqual(large.events, [])
  const back = await h.poll([row(1)])
  assert.equal(back.report.status, 'active')
  assert.deepEqual(back.events, [])
})

test('Un auteur absent ne contourne ni une exclusion nominative ni l’exclusion des robots', async () => {
  for (const filters of [{ excludeActors: ['alice'] }, { bots: false }]) {
    const h = fixture('gitlab', filters)
    await h.poll([])
    const result = await h.poll([row(1)])
    assert.equal(result.events.length, 1)
    assert.equal(result.journal.pending.length, 0)
    assert.match(result.journal.decisions[0].reason, /inconnu/)
  }
})
