import test from 'node:test'
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'
import { repositoryBatch, repositoryRule, repositoryStatus } from '../lib/repository-rules.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('couverture-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
const { __test, apply } = await import('../lib/index.js')
const { writeState, readState, pollRepository } = __test
const tools = {}
const messages = []
const agent = { id: 'suivi', status: 'idle', followup: m => messages.push(m.content[0].text) }
const ctx = { tools: { register: t => { tools[t.name] = t } }, webServer: { register: () => () => {} },
  agents: { currentInitiator: () => agent, get: () => agent }, get: () => null, on() {}, effect: f => f(), inject() {} }
const brand = { locale: 'fr', gitlabHosts: [] }
apply(ctx, brand)
const instant = n => new Date(Date.parse('2026-03-01T10:00:00Z') + n * 1000).toISOString()
const rule = repositoryRule({ families: ['issues'], delivery: 'inbox' })
const target = { provider: 'github', repo: 'demo/app', projectId: '23', host: 'github.com' }
const generation = '6'.repeat(32)
const ticket = n => ({ ...target, id: 'livraison-' + n, family: 'issues', type: 'issue', action: 'created',
  source: 'webhook', title: 'Demande ' + n, at: instant(n), receivedAt: instant(n), correlationKey: 'essai-' + n })
const gone = (requestedAfter = 1, resumeAfter = 3, patch = {}) => Response.json({
  schemaVersion: 1, target, requestedAfter, resumeAfter, first: resumeAfter + 1, last: resumeAfter + 2, count: 2,
  generation, ...patch,
}, { status: 410 })
const page = (after, events, patch = {}) => Response.json({ schemaVersion: 1, target, generation,
  after, events, hasMore: false, ...patch })
function fixture(initial = {}) {
  process.env.DSH_SUPERAGENT_STATE = tempDir('couverture-relais-')
  const id = 'repo:demo/app#suivi'
  const watcher = { id, kind: 'repository', provider: target.provider, repo: target.repo,
    sessionId: 'suivi', createdAt: instant(0), enabled: true, repositoryRule: rule, projectId: 23,
    repositoryJournal: { revision: 1, hookSince: instant(0), hookAfter: 1, hookCheckedAt: instant(1), ...initial } }
  writeState({ watchers: { [id]: watcher } })
  const live = () => readState().watchers[id]
  const positions = []
  async function poll(respond, { issues = 200, project = 23, connectionCurrent, onRelayReady } = {}) {
    await pollRepository(ctx, live(), 60000, brand, {
      accountRequest: async () => ({ status: 200, data: { id: 8, login: 'test' } }),
      request: async path => path === 'repos/demo/app'
        ? { status: 200, data: { id: project, full_name: target.repo } } : { status: issues, data: [] },
      relay: { endpoint: 'https://relais.example.test', token: 'test-local' }, connectionCurrent, onRelayReady,
      fetchImpl: async url => {
        const pos = Number(new URL(url).searchParams.get('after'))
        positions.push(pos)
        return respond(pos)
      },
    })
    return live().repositoryJournal
  }
  return { live, positions, poll }
}

test('Rétention · reprendre au premier élément conservé et garder la lacune après une page vide', async () => {
  const h = fixture()
  const first = await h.poll(pos => pos === 1 ? gone() : page(5, [ticket(4), ticket(5)]))
  assert.deepEqual(h.positions, [1, 3])
  assert.equal(first.hookAfter, 5)
  assert.equal(first.hookGeneration, generation)
  assert.equal(first.coverage.issues.status, 'partial')
  assert.deepEqual(first.inbox.map(r => r.title), ['Demande 4', 'Demande 5'])
  const restored = await h.poll(() => page(5, []))
  assert.equal(restored.coverage.issues.status, 'active')
  assert.equal(restored.hookStatus, 'À jour')
  const gaps = repositoryStatus(h.live()).coverageGaps
  assert.equal(gaps.length, 1)
  assert.equal(gaps[0].code, 'retention')
  assert.equal(gaps[0].from, instant(1))
  assert.ok(Date.parse(gaps[0].to) >= Date.parse(instant(1)))
  assert.match(gaps[0].reason, /rétention/)
  assert.equal(restored.inbox.length, 2)
  assert.deepEqual(messages, [])
  const text = await tools.watch_status.execute({})
  assert.match(text, /Périodes à vérifier.*rétention/)
  assert.doesNotMatch(text, /Demande 4|66666666666666/)
  const view = JSON.parse(await tools.watch_status.execute({ format: 'json' }))
  assert.deepEqual(view.watchers[0].repositoryStatus.coverageGaps, gaps)
  assert.doesNotMatch(JSON.stringify(view), /66666666666666/)
})

for (const [label, invalid] of [
  ['absence de borne', () => new Response(null, { status: 410 })],
  ['mauvais projet', () => gone(1, 3, { target: { ...target, projectId: '39' } })],
  ['ancienne demande', () => gone(0)],
  ['position finale impossible', () => gone(1, 3, { last: 30 })],
]) {
  test('Rétention · ' + label + ' ne permet aucun saut', async () => {
    const h = fixture()
    await h.poll(invalid)
    const result = await h.poll(invalid)
    assert.deepEqual(h.positions, [1, 1])
    assert.equal(result.hookAfter, 1)
    assert.equal(result.coverageGaps.length, 1)
    assert.equal(result.coverage.issues.status, 'partial')
    assert.equal(result.coverageGaps[0].code, 'retention')
  })
}

test('Rétention · en cas de panne à la seconde requête ni saut ni doublon après reprise', async () => {
  const h = fixture()
  const bad = await h.poll(pos => pos === 1 ? gone() : new Response(null, { status: 503 }))
  assert.equal(bad.hookAfter, 1)
  assert.equal(bad.coverageGaps.length, 1)
  const restored = await h.poll(pos => pos === 1 ? gone() : page(5, [ticket(4), ticket(5)]))
  assert.deepEqual(h.positions, [1, 3, 1, 3])
  assert.equal(restored.hookAfter, 5)
  assert.equal(restored.coverageGaps.length, 1)
  assert.equal(restored.inbox.length, 2)
})

test('Un journal remplacé entre les deux lectures ne doit ni avancer ni livrer', async () => {
  const h = fixture()
  const result = await h.poll(pos => pos === 1 ? gone() : page(5, [ticket(4), ticket(5)], { generation: '7'.repeat(32) }))
  assert.deepEqual(h.positions, [1, 3])
  assert.equal(result.hookAfter, 1)
  assert.equal(result.inbox?.length || 0, 0)
  assert.ok(result.coverageGaps.some(row => row.code === 'reset'))
  assert.doesNotMatch(JSON.stringify(repositoryStatus(h.live())), /Demande [45]/)
})

test('Un relais retrouvé avec le même compteur et une autre génération ne peut pas faire avancer la veille', async () => {
  const h = fixture({ hookGeneration: generation })
  const result = await h.poll(() => page(2, [ticket(2)], { generation: '1'.repeat(32) }))
  assert.equal(result.hookAfter, 1)
  assert.equal(result.hookGeneration, generation)
  assert.equal(result.coverageGaps[0].code, 'reset')
  assert.equal(result.inbox?.length || 0, 0)
})

test('Une réinitialisation 409 conserve la position et un avertissement après le retour de la cible', async () => {
  const h = fixture()
  await h.poll(() => new Response(null, { status: 409 }))
  const result = await h.poll(() => page(1, []))
  assert.deepEqual(h.positions, [1, 1])
  assert.equal(result.coverageGaps[0].code, 'reset')
  assert.equal(result.coverage.issues.status, 'active')
})

test('Une panne temporaire ou une identité refusée ne prouvent pas une perte', async () => {
  const h = fixture()
  const before = await h.poll(() => gone(), { project: 60 })
  assert.equal(before.coverageGaps, undefined)
  const failed = await h.poll(() => new Response(null, { status: 503 }))
  assert.equal(failed.coverageGaps, undefined)
  await h.poll(() => page(1, []))
  assert.deepEqual(h.positions, [1, 1])
  assert.equal(repositoryStatus(h.live()).coverageGaps, undefined)
})

test('Un ancien avertissement de visibilité reste lisible lors du passage en 1.0.28', async () => {
  const h = fixture({ hookStatus: 'Visibilité d’anciens tickets inconnue. Vérifiez la période sur GitLab.' })
  await h.poll(() => page(1, []))
  const status = repositoryStatus(h.live())
  assert.equal(status.coverageGaps[0].code, 'visibility')
  assert.equal(status.hookStatus, 'À jour')
})

const scan = (before, n, stream) => repositoryBatch(before, {
  events: [], state: { streams: { issue: stream } }, coverage: { issues: { status: stream.overflow || stream.undatedInitial ? 'partial' : 'active' } },
  sources: [{ key: 'issue', status: stream.overflow || stream.undatedInitial ? 'partial' : 'active' }],
}, rule, instant(n), instant(0))

for (const [flag, code] of [['overflow', 'history'], ['undatedInitial', 'undated']]) {
  test('Historique · ' + flag + ' reste daté après reprise et ne multiplie pas les alertes', () => {
    const ok = scan({}, 1, {})
    const initial = scan(ok, 2, { [flag]: true })
    const again = scan(initial, 3, { [flag]: true })
    const restored = scan(again, 4, {})
    const status = repositoryStatus({ repositoryJournal: restored })
    assert.equal(status.coverageGaps.length, 1)
    const [gap] = status.coverageGaps
    assert.equal(gap.code, code)
    assert.equal(gap.source, 'issue')
    assert.equal(gap.from, instant(1))
    assert.ok(Date.parse(gap.to) >= Date.parse(instant(3)))
    assert.match(gap.reason, /tickets/i)
    assert.equal(restored.lastCompleteAt, instant(4))
    assert.deepEqual(ok.state.streams.issue, {})
    assert.equal(initial.coverageGaps[0].to, instant(2))
    assert.equal(again.coverageGaps[0].to, instant(3))
  })
}

test('Une série de lacunes reste bornée sans masquer la période des plus anciennes', () => {
  let journal = scan({}, 1, {})
  for (let i = 2; i < 80; i++) journal = scan(journal, i, { overflow: i % 2 === 0 })
  const gaps = repositoryStatus({ repositoryJournal: journal }).coverageGaps
  assert.equal(gaps.length, 12)
  assert.equal(gaps.at(-1).code, 'grouped')
  assert.equal(gaps.at(-1).from, instant(1))
  assert.equal(gaps[0].from, instant(77))
  assert.ok(Date.parse(gaps.at(-1).to) >= Date.parse(instant(56)))
})

test('Les champs non reconnus du journal ne deviennent pas du texte de diagnostic', () => {
  const journal = { coverageGaps: [
    { code: 'visibility', from: 'TITRE_INTERDIT', to: instant(1), source: 'relay', url: 'TITRE_INTERDIT', reason: 'TITRE_INTERDIT' },
    { code: '__proto__', from: instant(1), to: instant(2), source: 'TITRE_INTERDIT' },
    { code: 'history', source: 'TITRE_INTERDIT', from: instant(1), to: instant(2) },
  ] }
  const view = repositoryStatus({ repositoryJournal: journal })
  assert.doesNotMatch(JSON.stringify(view), /TITRE_INTERDIT/)
})

test('Une reprise sans aucune position conservée ne valide pas la borne du 410', async () => {
  const h = fixture()
  const before = await h.poll(pos => pos === 1 ? gone() : page(3, []))
  assert.equal(before.hookAfter, 1)
  assert.equal(before.coverageGaps[0].code, 'retention')
  assert.equal(before.coverage.issues.status, 'partial')
})

const ciRule = repositoryRule({ preset: 'ci-incidents', delivery: 'observe' })
function ciBatch(previous, n, status = 'failed') {
  const event = { ...target, id: 'ci-' + n, type: 'pipeline', family: 'ci', at: instant(n),
    resourceId: String(n), workflow: 'tests', action: status, status, branch: 'main' }
  return repositoryBatch(previous, { events: [event], coverage: { ci: { status: 'active' } } }, ciRule, instant(n))
}

function fullIncidents() {
  const base = ciBatch({}, 1)
  const open = Object.values(base.incidents)[0]
  assert.equal(open.observed, true)
  for (let i = 0; i < 1999; i++) base.incidents['autre-' + i] = { ...open }
  return base
}

test('À capacité maximale, préférer un incident déjà fermé et conserver le retour au vert', () => {
  const previous = fullIncidents()
  previous.incidents['autre-199'] = { status: 'success', order: [0, 0, 0] }
  const input = { ...target, id: 'autre-ci', type: 'pipeline', family: 'ci', at: instant(2), resourceId: '4',
    workflow: 'second', action: 'failed', status: 'failed', branch: 'main' }
  const next = repositoryBatch(previous, { events: [input], coverage: { ci: { status: 'active' } } }, ciRule, instant(2))
  assert.equal(Object.keys(next.incidents).length, 2000)
  assert.equal(next.incidents['autre-199'], undefined)
  assert.equal(next.coverageGaps, undefined)
  assert.equal(ciBatch(next, 3, 'success').decisions[0].action, 'recovered')
})

test('Un échec évincé parmi 2 000 incidents ouverts laisse une période à vérifier', () => {
  const previous = fullIncidents()
  const input = { ...target, id: 'autre-ci', type: 'pipeline', family: 'ci', at: instant(2), resourceId: '5',
    workflow: 'second', action: 'failed', status: 'failed', branch: 'main' }
  const next = repositoryBatch(previous, { events: [input], coverage: { ci: { status: 'active' } } }, ciRule, instant(2))
  assert.equal(Object.keys(next.incidents).length, 2000)
  assert.equal(next.complete, false)
  assert.equal(next.coverage.ci.status, 'partial')
  assert.equal(next.coverageGaps[0].code, 'incident')
  const later = ciBatch(next, 3, 'success')
  assert.equal(later.decisions[0].action, 'success')
  assert.equal(repositoryStatus({ repositoryJournal: later }).coverageGaps[0].code, 'incident')
})

test('La perte des droits avant la relecture du relais empêche toute seconde requête', async () => {
  const h = fixture()
  let valid = true
  const result = await h.poll(() => { valid = false; return gone() }, { connectionCurrent: () => valid })
  assert.deepEqual(h.positions, [1])
  assert.equal(result.hookAfter, 1)
  assert.equal(result.inbox?.length || 0, 0)
  assert.equal(result.accessSuspended, true)
})

test('Une lacune après une lecture lente couvre aussi la durée du sondage précédent', () => {
  const previous = repositoryBatch({}, {
    events: [], state: { streams: { issue: {} } }, coverage: { issues: { status: 'active' } },
    sources: [{ key: 'issue', status: 'active' }], relayCheck: { complete: true, gaps: [] },
  }, rule, instant(40), instant(0), instant(1))
  assert.equal(previous.lastCompleteAt, instant(40))
  const next = repositoryBatch(previous, {
    events: [], state: { streams: { issue: { overflow: true } } }, coverage: { issues: { status: 'partial' } },
    sources: [{ key: 'issue', status: 'partial' }], relayCheck: { complete: false, gaps: ['retention'] },
  }, rule, instant(90), instant(0), instant(60))
  assert.deepEqual(next.coverageGaps.map(x => [x.code, x.from, x.to]), [
    ['history', instant(1), instant(90)], ['retention', instant(1), instant(90)],
  ])
  assert.equal(next.lastCompleteAt, instant(40))
})

test('Sondes · une page validée du relais compatible arme la surveillance rapide si son curseur progresse ou si la lecture est terminée', async () => {
  for (const mode of ['complet', 'ancien', 'suite', 'refus', 'autre', 'lacune']) {
    const h = fixture()
    const keys = []
    const journal = await h.poll(() => {
      const result = mode === 'lacune' ? gone() : page(2, [ticket(2)], { hasMore: mode === 'suite' })
      if (mode !== 'ancien') result.headers.set('X-Superagent-Probe', '1')
      return result
    }, { issues: mode === 'refus' ? 403 : 200, project: mode === 'autre' ? 777 : 23,
      onRelayReady: key => keys.push(key) })
    assert.equal(keys.length, ['complet', 'suite'].includes(mode) ? 1 : 0, mode)
    if (keys.length) {
      assert.match(keys[0], /^[a-f0-9]{64}$/)
      assert.equal(journal.hookAfter, 2)
      assert.ok(!JSON.stringify(h.live()).includes(keys[0]))
    }
    assert.ok(!JSON.stringify(h.live()).includes('test-local'))
  }
})

test('Sondes · une page qui annonce une suite sans avancer ne provoque pas de nouvelle lecture anticipée', async () => {
  const h = fixture()
  const keys = []
  await h.poll(() => {
    const batch = page(1, [], { hasMore: true })
    batch.headers.set('X-Superagent-Probe', '1')
    return batch
  }, { onRelayReady: key => keys.push(key) })
  assert.equal(keys.length, 0)
})

for (const provider of ['github', 'gitlab']) {
  for (const relay of [false, true]) {
    test(provider + ' · l’accès rétabli ' + (relay ? 'avec' : 'sans') + ' relais conserve la portée du dernier relevé', async () => {
      process.env.DSH_SUPERAGENT_STATE = tempDir('interruption-dépôt-')
      const gl = provider === 'gitlab'
      const id = 'interruption-' + provider
      const project = gl ? { id: 23, path_with_namespace: target.repo } : { id: 23, full_name: target.repo }
      const entry = { id, kind: 'repository', provider, repo: target.repo, sessionId: 'suivi',
        createdAt: instant(0), enabled: true, repositoryRule: rule, projectId: 23 }
      writeState({ watchers: { [id]: entry } })
      const live = () => readState().watchers[id]
      const base = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
      async function poll(status) {
        await pollRepository(ctx, live(), 60000, brand, {
          accountRequest: async () => ({ status: 200, data: { id: 8, username: 'test', login: 'test' } }),
          request: async path => path === base ? { status, data: status === 200 ? project : null } : { status: 200, data: [] },
          ...(relay ? {
            relay: { endpoint: 'https://relais.example.test', token: 'test-local' },
            fetchImpl: async () => page(0, [], { target: { ...target, provider, host: gl ? 'gitlab.com' : 'github.com' } }),
          } : {}),
        })
        return live().repositoryJournal
      }
      assert.equal((await poll(403)).coverageGaps, undefined)
      const initial = await poll(200)
      assert.equal(initial.coverageGaps, undefined, 'aucune référence antérieure')
      assert.equal(initial.coverage.issues.status, 'active')
      assert.equal((await poll(403)).accessSuspended, true)
      assert.equal((await poll(403)).accessSuspended, true)
      const current = await poll(200)
      assert.equal(current.coverage.issues.status, 'active')
      const again = await poll(200)
      assert.deepEqual(again.coverageGaps, current.coverageGaps)
      const gaps = repositoryStatus(live()).coverageGaps
      if (relay) {
        assert.equal(current.hookStatus, 'À jour')
        assert.equal(gaps, undefined)
      } else {
        assert.equal(gaps?.length, 1)
        const [period] = gaps
        assert.equal(period.code, 'interruption')
        assert.equal(period.source, 'all')
        assert.equal(period.from, initial.sourcesCheckedAt.issue)
        assert.equal(period.to, current.lastCompleteAt)
        assert.match(period.reason, /sans relais.*annulés/)
        const text = await tools.watch_status.execute({})
        assert.match(text, /Périodes à vérifier.*sans relais/)
        const json = JSON.parse(await tools.watch_status.execute({ format: 'json' }))
        assert.deepEqual(json.watchers[0].repositoryStatus.coverageGaps, gaps)
      }
      assert.deepEqual(again.decisions, [])
      assert.deepEqual(messages, [])
    })
  }
}

function sourceFixture(provider) {
  process.env.DSH_SUPERAGENT_STATE = tempDir('interruption-source-')
  const gl = provider === 'gitlab'
  const id = 'source-' + provider
  const project = gl ? { id: 23, path_with_namespace: target.repo } : { id: 23, full_name: target.repo }
  const base = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const entry = { id, kind: 'repository', provider, repo: target.repo, sessionId: 'suivi',
    createdAt: instant(0), enabled: true, repositoryRule: rule, projectId: 23 }
  writeState({ watchers: { [id]: entry } })
  const live = () => readState().watchers[id]
  async function poll({ issues = 200, access = 200, relay } = {}) {
    await pollRepository(ctx, live(), 60000, brand, {
      accountRequest: async () => ({ status: 200, data: { id: 8, username: 'test', login: 'test' } }),
      request: async path => {
        if (path === base) return { status: access, data: access === 200 ? project : null }
        if (issues === 'réseau') throw new Error('Connexion interrompue')
        return { status: issues, data: issues === 200 ? [] : null }
      },
      ...(relay ? {
        relay: { endpoint: 'https://relais.example.test', token: 'test-local' },
        fetchImpl: async () => relay === 200
          ? page(0, [], { target: { ...target, provider, host: gl ? 'gitlab.com' : 'github.com' } })
          : new Response(null, { status: relay }),
      } : {}),
    })
    return live().repositoryJournal
  }
  return { live, poll }
}

for (const provider of ['github', 'gitlab']) {
  for (const issues of [401, 403, 404, 410, 503, 'réseau']) {
    test(provider + ' · retour de la seule source tickets après ' + issues, async () => {
      const { live, poll } = sourceFixture(provider)
      await poll({ issues })
      const before = await poll()
      assert.equal(before.coverageGaps, undefined, 'aucune lecture antérieure')
      await poll({ issues })
      const blocked = await poll({ issues })
      assert.notEqual(blocked.coverage.issues.status, 'active')
      assert.equal(blocked.coverageGaps, undefined)
      const current = await poll()
      assert.equal(current.coverage.issues.status, 'active')
      const gaps = repositoryStatus(live()).coverageGaps
      assert.equal(gaps?.length, 1)
      const [gap] = gaps
      assert.equal(gap.code, 'interruption')
      assert.equal(gap.source, 'issue')
      assert.equal(gap.from, before.sourcesCheckedAt.issue)
      assert.equal(gap.to, current.lastCompleteAt)
      assert.match(gap.reason, /tickets/)
      const after = await poll()
      assert.deepEqual(after.coverageGaps, current.coverageGaps)
      assert.equal(after.pendingInterruptions, undefined)
      assert.deepEqual(after.decisions, [])
      assert.deepEqual(messages, [])
    })
  }
  for (const level of ['issues', 'access']) {
    for (const drain of [false, true]) {
      test(provider + ' · ' + (level === 'issues' ? 'tickets indisponibles' : 'dépôt indisponible') + ', retrait du relais ' + (drain ? 'après' : 'avant') + ' lecture', async () => {
        const { live, poll } = sourceFixture(provider)
        const before = await poll({ relay: 200 })
        await poll({ [level]: 403, relay: 503 })
        await poll({ relay: 503 })
        const waiting = await poll({ relay: 503 })
        assert.equal(waiting.coverageGaps, undefined)
        assert.notEqual(waiting.coverage.issues.status, 'active')
        if (drain) await poll({ relay: 200 })
        const current = await poll()
        assert.equal(current.coverage.issues.status, 'active')
        const gaps = repositoryStatus(live()).coverageGaps
        if (drain) assert.equal(gaps, undefined)
        else {
          assert.equal(gaps?.length, 1)
          assert.equal(gaps[0].source, level === 'issues' ? 'issue' : 'all')
          assert.equal(gaps[0].from, before.sourcesCheckedAt.issue)
        }
        assert.equal(current.pendingInterruptions, undefined)
        assert.deepEqual((await poll()).coverageGaps, current.coverageGaps)
      })
    }
  }
}

test('Interruption · une coupure de la source prolonge la vérification au-delà du retour du projet', async () => {
  const { poll } = sourceFixture('github')
  const before = await poll()
  await poll({ access: 403 })
  await poll({ issues: 403 })
  await poll({ issues: 503 })
  const final = await poll()
  assert.ok(final.coverageGaps.some(row => row.code === 'interruption' && row.source === 'issue' &&
    row.from === before.sourcesCheckedAt.issue && row.to === final.lastCompleteAt))
})

test('Interruption · les pages en attente, l’absence de tâche et un quota ne sont pas un refus de lecture', () => {
  const initial = { sourcesCheckedAt: { issue: instant(1), pull: instant(1) } }
  const pass = (prev, status, n) => repositoryBatch(prev, { coverage: {}, events: [],
    sources: [{ key: 'issue', status }, { key: 'pull', status: 'active' }] }, rule, instant(n))
  const quiet = ['pending', 'deferred', 'idle', 'partial', 'active'].reduce((prev, s, i) => pass(prev, s, i + 2), initial)
  assert.equal(quiet.coverageGaps, undefined)
  const outage = pass(quiet, 'unavailable', 7)
  const next = pass(outage, 'partial', 8)
  const restored = pass(next, 'active', 9)
  assert.deepEqual(restored.coverageGaps, [{ code: 'interruption', source: 'issue', from: instant(6), to: instant(9) }])
})

function scheduledScan(previous, start, { end = start, interval = 30, relay = false, complete = true } = {}) {
  const result = {
    events: [], state: { projectId: '23', streams: { issue: {} } },
    coverage: { issues: { status: 'active' } }, sources: [{ key: 'issue', status: 'active' }],
    pollIntervalMs: interval * 1000, relayConfigured: relay, relayCheck: relay ? { complete } : undefined,
  }
  return repositoryBatch(previous, result, rule, instant(end), instant(0), instant(start))
}

test('Sondage retardé · conserver une seule période après reprise sans créer de notification', () => {
  const initial = scheduledScan({}, 1, { end: 5 })
  const resumed = scheduledScan(initial, 76, { end: 80 })
  const stable = scheduledScan(JSON.parse(JSON.stringify(resumed)), 106)
  const status = repositoryStatus({ repositoryJournal: stable })
  assert.equal(status.coverage.issues.status, 'active')
  assert.equal(status.lastCompleteAt, instant(106))
  assert.equal(status.coverageGaps?.length, 1)
  assert.deepEqual(stable.coverageGaps, [{ code: 'delay', from: instant(1), to: instant(80), source: 'all' }])
  assert.match(status.coverageGaps[0].reason, /retardé.*annulés/)
  assert.equal(status.pending, 0)
  assert.deepEqual(status.decisions, [])
  assert.equal(initial.coverageGaps, undefined)
})

test('Sondage retardé · distinguer un relais continu d’un relais ajouté à la reprise ou retiré', () => {
  for (const before of [true, false]) for (const after of [true, false]) {
    const initial = scheduledScan({}, 1, { relay: before })
    const resumed = scheduledScan(initial, 76, { relay: after })
    assert.deepEqual(resumed.coverageGaps?.map(gap => gap.code) || [], before && after ? [] : ['delay'])
  }
})

test('Sondage retardé · tolérer une lecture lente, la marge prévue et un changement de cadence', () => {
  const initial = scheduledScan({}, 1, { end: 41 })
  assert.equal(scheduledScan(initial, 86).coverageGaps, undefined)
  assert.equal(scheduledScan(initial, 87).coverageGaps?.length, 1)
  assert.equal(scheduledScan(initial, 100, { interval: 60 }).coverageGaps, undefined)
  assert.equal(scheduledScan(scheduledScan({}, 1, { interval: 120 }), 121).coverageGaps, undefined)
  assert.equal(scheduledScan({ ...initial, selectionChanged: true }, 200).coverageGaps, undefined)
  assert.equal(scheduledScan({ ...initial, accessSuspended: true }, 200).coverageGaps.length, 1)
  assert.equal(scheduledScan({ ...initial, accessSuspended: true }, 200).coverageGaps[0].code, 'interruption')
})

test('Sondage retardé · le retrait du relais en panne rend la période à vérifier visible une seule fois', () => {
  const initial = scheduledScan({}, 1, { relay: true })
  const failed = scheduledScan(initial, 76, { relay: true, complete: false })
  const later = scheduledScan(JSON.parse(JSON.stringify(failed)), 106, { relay: true, complete: false })
  assert.equal(later.coverageGaps, undefined)
  const removed = scheduledScan(later, 136)
  const stable = scheduledScan(removed, 166)
  assert.deepEqual(stable.coverageGaps, [{ code: 'delay', from: instant(1), to: instant(136), source: 'all' }])
  assert.match(repositoryStatus({ repositoryJournal: stable }).coverageGaps[0].reason, /retardé/)
  assert.equal(stable.pending.length, 0)
})

test('Sondage retardé · un rattrapage complet avant le retrait du relais évite une fausse alerte', () => {
  const initial = scheduledScan({}, 1, { relay: true })
  const failed = scheduledScan(initial, 76, { relay: true, complete: false })
  const caughtUp = scheduledScan(failed, 106, { relay: true })
  assert.equal(caughtUp.hookCheckedAt, instant(106))
  assert.equal(scheduledScan(caughtUp, 136).coverageGaps, undefined)
  const onTime = scheduledScan(initial, 31, { relay: true, complete: false })
  assert.equal(scheduledScan(onTime, 61).coverageGaps, undefined)
})

test('Sondage retardé · plusieurs attentes sans rattrapage gardent la première borne même après redémarrage', () => {
  const initial = scheduledScan({}, 1, { relay: true })
  const first = scheduledScan(initial, 76, { relay: true, complete: false })
  const second = scheduledScan(first, 151, { relay: true, complete: false })
  const removed = scheduledScan(JSON.parse(JSON.stringify(second)), 226)
  assert.deepEqual(removed.coverageGaps, [{ code: 'delay', from: instant(1), to: instant(226), source: 'all' }])
})
