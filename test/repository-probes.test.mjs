import assert from 'node:assert/strict'
import test from 'node:test'
import { createRepositoryProbes, relayFingerprint } from '../lib/repository-probes.js'

const relay = { endpoint: 'https://relais.exemple.test', token: 'lecture' }
const connection = { token: 'compte', config: [1n, 2n] }
function setup(probe = async () => ({ pending: true })) {
  let time = 15000
  const plans = new Map(), rows = {}, calls = [], ticks = []
  const active = plan => plans.get(plan.entry.id) === plan && !plan.blocked
  const add = id => {
    const entry = { id, enabled: true, ownerSessionId: id, projectId: '23', repo: 'demo/app', provider: 'github',
      repositoryRule: { families: ['issues'] }, forgeAccount: { id: 'alice' }, lastPoll: new Date(0).toISOString(),
      repositoryJournal: { state: { projectId: '23' }, hookAfter: 6, hookGeneration: 'c'.repeat(32) } }
    const plan = { entry, next: 60000, relayKey: relayFingerprint(relay, connection),
      relay, connection, tick: async early => { ticks.push([id, early]) } }
    rows[id] = structuredClone(entry)
    plans.set(id, plan)
    return plan
  }
  const plan = add('a')
  const monitor = createRepositoryProbes({ plans, active, readWatchers: () => rows,
    resolve: p => ({ relay: p.relay, connection: p.connection, host: 'github.com' }),
    now: () => time, probe: async request => { calls.push(request); return probe(request) } })
  return { plan, plans, rows, calls, ticks, monitor, add, sweep: ms => { time = ms; return monitor.sweep() } }
}

test('Sondes · sans accord explicite du relais, sans contenu et sans nouveau projet, aucune collecte', async () => {
  const b = setup(async () => ({ pending: false }))
  b.plan.relayKey = undefined
  await b.sweep(15000)
  assert.equal(b.calls.length, 0)
  b.plan.relayKey = relayFingerprint(relay, connection)
  await b.sweep(20000)
  assert.equal(b.calls.length, 1)
  assert.deepEqual(b.ticks, [])
  assert.equal(b.plan.entry.repositoryJournal.hookAfter, 6)
  assert.equal(b.plan.next, 60000)
})

test('Sondes · mutualiser une même lecture sans mélanger comptes, positions et destinations', async () => {
  const b = setup()
  b.add('b')
  const c = b.add('c')
  c.entry.repositoryJournal.hookAfter = b.rows.c.repositoryJournal.hookAfter = 9
  const d = b.add('d')
  d.connection = { token: 'autre' }
  d.relayKey = relayFingerprint(d.relay, d.connection)
  await b.sweep(15000)
  assert.deepEqual(b.calls.map(item => item.after), [6, 9, 6])
  assert.deepEqual(b.ticks.sort(), ['a','b','c','d'].map(id => [id, true]))
  await b.sweep(20000)
  assert.equal(b.calls.length, 3)
})

test('Sondes · éviter le démarrage, les collectes concurrentes et le voisinage du cycle normal', async () => {
  const b = setup()
  await b.sweep(2000)
  b.plan.first = 18000
  await b.sweep(15000)
  b.plan.first = null
  b.plan.blocked = true
  await b.sweep(20000)
  b.plan.blocked = false
  await b.sweep(58000)
  assert.equal(b.calls.length, 0)
  assert.equal(b.plan.next, 60000)
})

test('Sondes · ne pas lire après une suspension, une modification, un quota ou une perte de droits', async () => {
  for (const change of [
    (p, r) => { r.enabled = false }, (p, r) => { r.forgeAccount.id = 'bob' },
    (p, r) => { r.repositoryRule.families = ['ci'] }, (p, r) => { r.ownerSessionId = 'nouveau' },
    (p, r) => { r.repositoryJournal.hookAfter++ }, (p, r) => { r.repositoryJournal.hookGeneration = 'd'.repeat(32) },
    (p, r) => { r.repositoryJournal.reservation = {} }, (p, r) => { r.needsReauth = true },
    (p, r) => { r.repositoryJournal.accessSuspended = true }, (p, r) => { r.repositoryJournal.hookHeld = ['incident'] },
    (p, r) => { r.repositoryJournal.hookBacklog = { through: 9, waiting: [{ family: 'issues', type: 'issue', after: 6 }] } },
    (p, r) => { r.nextAt = new Date(80000).toISOString() }, p => { p.entry.nextAt = new Date(80000).toISOString() },
    p => { p.relay = { ...relay, token: 'remplacé' } }, p => { p.connection = { ...connection, config: [1n, 3n] } },
    p => { p.connection = null }, p => { p.relay = null },
    (p, r) => { r.activeHours = '09:00-17:00' }, (p, r) => { r.batchLimit = 1 },
    (p, r) => { r.lastPoll = new Date(14900).toISOString() },
    (p, r) => { r.repositoryJournal.state.streams = { issue: { readable: false } } },
    (p, r) => { r.repositoryJournal.coverage = { issues: { status: 'forbidden' } } },
  ]) {
    const b = setup()
    change(b.plan, b.rows.a)
    await b.sweep(15000)
    assert.equal(b.calls.length, 0, String(change))
  }
})

test('Sondes · une réponse tardive respecte le remplacement, la pause et la rotation des clés', async () => {
  for (const change of [b => { b.rows.a.enabled = false }, b => { b.plans.clear() },
    b => { b.plan.relay = { ...relay, token: 'autre' } }, b => { b.plan.blocked = true },
    b => { b.rows.a.repositoryJournal.hookAfter++ }, b => { b.add('a') },
    b => { b.rows.a.activeHours = '10:00-11:00' }, b => { b.rows.a.repositoryJournal.state.refusals = { issue: {} } }]) {
    const b = setup(async () => { change(b); return { pending: true } })
    await b.sweep(15000)
    assert.equal(b.calls.length, 1)
    assert.deepEqual(b.ticks, [])
  }
})

test('Sondes · annuler la requête au départ du dernier lecteur uniquement', async () => {
  const b = setup(async ({ signal }) => {
    b.monitor.cancel(b.plan)
    assert.equal(signal.aborted, false)
    b.monitor.cancel(other)
    return { pending: true }
  })
  const other = b.add('b')
  await b.sweep(15000)
  assert.equal(b.calls[0].signal.aborted, true)
  assert.deepEqual(b.ticks, [])
})

test('Sondes · le recul du relais reste indépendant de la prochaine lecture périodique', async () => {
  const b = setup(async () => ({ pending: false, waitMs: 90000 }))
  await b.sweep(15000)
  assert.equal(b.plan.next, 60000)
  b.plan.next = 120000
  await b.sweep(95000)
  assert.equal(b.calls.length, 1)
  await b.sweep(105000)
  assert.equal(b.calls.length, 2)
  assert.equal(b.plan.entry.nextAt, undefined)
})

test('Sondes · une erreur de lecture reste silencieuse et ne bloque pas la minuterie', async () => {
  const b = setup(async () => { throw new Error('inaccessible') })
  await b.sweep(15000)
  await b.sweep(30000)
  assert.equal(b.calls.length, 1)
  assert.deepEqual(b.ticks, [])
  assert.equal(b.plan.next, 60000)
})

for (const shared of [true, false]) {
  test('Sondes · borner les appels et servir les suivis suivants sous charge · ' + (shared ? 'position commune' : 'positions distinctes'), async () => {
    const b = setup()
    for (let i = 1; i < 200; i++) {
      const row = b.add(String(i))
      if (!shared) row.entry.repositoryJournal.hookAfter = b.rows[i].repositoryJournal.hookAfter = 50 + i
    }
    await b.sweep(15000)
    assert.equal(b.calls.length, shared ? 1 : 12)
    assert.equal(b.ticks.length, 8)
    await b.sweep(20000)
    assert.equal(b.ticks.length, 16)
    assert.equal(new Set(b.ticks.map(([id]) => id)).size, 16)
  })
}

test('Sondes · le report de lecture en mémoire ou sur disque empêche un réveil anticipé', async () => {
  for (const fromMemory of [true, false]) {
    const b = setup()
    const row = fromMemory ? b.plan.entry : b.rows.a
    row.repositoryJournal.hookRetry = { until: 30000 }
    await b.sweep(15000)
    assert.equal(b.calls.length, 0)
    assert.deepEqual(b.ticks, [])
    await b.sweep(30000)
    assert.equal(b.calls.length, 1)
    assert.deepEqual(b.ticks, [['a', true]])
  }
})
