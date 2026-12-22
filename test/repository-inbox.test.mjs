import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'

process.env.DSH_HOME = tempDir('boite-hote-')
process.env.DSH_SUPERAGENT_STATE = tempDir('boite-demarrage-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
globalThis.fetch = async () => { throw new Error('Réseau interdit') }

const { apply, __test } = await import('../lib/index.js')
const { readState, pollRepository } = __test
const brand = { locale: 'fr', gitlabHosts: [] }
const sessionId = 'suivi'
const endpoint = '/session-superagent/watch'
const tools = {}
const agents = { currentInitiator: () => ({ id: sessionId }), get: id => ({ id, status: 'idle' }) }
let handle
apply({
  agents,
  tools: { register(tool) { tools[tool.name] = tool } },
  webServer: { register(route) { if (route.path === endpoint) handle = route.handler } },
  effect: fn => fn(), inject() {}, get: () => null, on() {},
}, brand)

const invoke = async (name, args = {}) => JSON.parse(await tools[name].execute({ ...args, format: 'json' }))
async function post(data) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]), {
    url: endpoint, method: 'POST', headers: {},
  })
  let body
  const res = { setHeader() {}, end(text) { body = JSON.parse(text) } }
  await handle(req, res)
  return { status: res.statusCode, body }
}

const instant = n => new Date(Date.UTC(2026, 0, 14, 12, 0, n)).toISOString()
const rule = { families: ['ci'], delivery: 'inbox' }
async function fixture({ provider = 'github', status = 'running', settings = {}, activeHours, onLookup, onWake } = {}) {
  process.env.DSH_SUPERAGENT_STATE = tempDir('boite-notifications-')
  assertTempStateDir()
  const gl = provider === 'gitlab'
  const repo = provider + ':demo/app'
  const start = async changes => {
    const result = await invoke('watch_start', {
      repo, intervalSec: 3600, activeHours, repositoryRule: { ...rule, ...changes },
      maxWakesPerHour: 1, sessionMaxWakes: 1, batchLimit: 20,
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    return result
  }
  const { id } = await start(settings)
  const live = () => readState().watchers[id]
  const journal = () => live().repositoryJournal
  const view = async () => (await invoke('watch_status')).watchers.find(row => row.id === id)
  const box = async () => (await view()).repositoryStatus
  const mark = notificationIds => ({ action: 'mark-read', id, sessionId, createdAt: live().createdAt, notificationIds })

  // Le contexte de remise est distinct de celui qui a créé la veille.
  const calls = []
  const agent = { id: sessionId, status, followup() { calls.push('réveil'); onWake?.() } }
  const ctx = {
    agents: {
      get() { calls.push('consultation'); onLookup?.(); return status === 'absent' ? undefined : agent },
      list() { calls.push('liste'); return [] },
    },
    sessionPersistence: { stat() { calls.push('stockage') } },
    sessionController: { resolveAgent() { calls.push('reprise'); return { agent } } },
  }
  const url = n => gl ? 'https://gitlab.com/demo/app/-/pipelines/' + n : 'https://github.com/demo/app/actions/runs/' + n
  async function poll(n, duringRead) {
    const run = { id: n, name: 'Contrôle ' + n, updated_at: instant(n),
      ...(gl ? { ref: 'main', source: 'push', status: 'failed', web_url: url(n) }
        : { head_branch: 'main', workflow_id: 7, status: 'completed', conclusion: 'failure', html_url: url(n) }) }
    const entry = live()
    await pollRepository(ctx, entry, 60000, brand, {
      request: async path => {
        const route = path.split('?')[0]
        let data
        if (route === (gl ? 'projects/demo%2Fapp' : 'repos/demo/app')) {
          await duringRead?.()
          data = { id: 12, full_name: 'demo/app', path_with_namespace: 'demo/app' }
        } else if (route.endsWith('/jobs')) data = gl ? [] : { jobs: [] }
        else if (route.endsWith(gl ? '/pipelines' : '/actions/runs')) {
          data = gl ? (path.includes('source=parent_pipeline') ? [] : [run]) : { workflow_runs: [run] }
        } else throw new Error('Lecture inattendue ' + path)
        return { status: 200, data }
      },
    })
    assert.ok(!entry.lastError, entry.lastError)
  }
  await poll(1)
  assert.equal(journal().decisions.length, 0, 'Le premier inventaire doit rester silencieux')
  return { id, repo, live, journal, view, box, mark, start, poll, calls, url }
}

for (const [provider, status] of [['github', 'running'], ['gitlab', 'absent']]) {
  test(provider + ' · la notification locale ne consulte ni ne réveille la session ' +
    (status === 'running' ? 'occupée' : 'absente'), async () => {
    const f = await fixture({ provider, status })
    await f.poll(2)
    const stored = f.journal().inbox
    assert.equal(stored.length, 1)
    await f.poll(2)
    const { unread, notifications, pending } = await f.box()
    assert.equal(pending, 0)
    assert.equal(unread, 1)
    assert.deepEqual(f.journal().inbox, stored)
    const [row] = notifications
    assert.match(row.notificationId, /^[a-f0-9]{64}$/)
    assert.deepEqual(Object.keys(row).sort(),
      ['action', 'at', 'branch', 'family', 'id', 'notificationId', 'notifiedAt', 'title', 'type', 'url'])
    assert.equal(row.notificationId, stored[0].notificationId)
    assert.ok(Number.isFinite(Date.parse(row.notifiedAt)))
    assert.equal(row.notifiedAt, stored[0].notifiedAt)
    assert.equal(row.id, f.journal().decisions[0].id)
    assert.equal(row.at, instant(2))
    assert.equal(row.title, 'Contrôle 2')
    assert.equal(row.url, f.url(2))
    assert.deepEqual([row.type, row.family, row.action, row.branch], ['pipeline', 'ci', 'failed', 'main'])
    assert.deepEqual(f.calls, [])
    assert.ok(!f.journal().reservation)
    assert.equal((await invoke('watch_status')).session.used, 0)
    assert.deepEqual(f.live().wakeTimes || [], [])
  })
}

test('Le délai et la plage de remise se cumulent dans le fuseau choisi', async t => {
  // 08 h 58 à Katmandou. Le premier délai expire une minute avant l’ouverture.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T03:13:00Z') })
  const f = await fixture({ settings: { delaySec: 60, timeZone: 'Asia/Kathmandu' }, activeHours: '09:00-10:00' })
  const { activeHours, repositoryRule } = await f.view()
  assert.equal(activeHours, '09:00-10:00')
  assert.equal(repositoryRule.timeZone, 'Asia/Kathmandu')
  assert.equal(repositoryRule.delaySec, 60)
  await f.poll(2)
  const pending = f.journal().pending[0]
  assert.equal(pending.delivery, 'inbox')
  t.mock.timers.tick(60000)
  await f.poll(2)
  assert.equal((await f.box()).pending, 1)
  assert.equal((await f.box()).unread ?? 0, 0)
  t.mock.timers.tick(60000)
  await f.poll(2)
  assert.equal(f.journal().pending.length, 0)
  assert.equal(f.journal().inbox[0].id, pending.id)
  assert.equal(f.journal().inbox[0].notifiedAt, new Date().toISOString())
  await f.poll(3)
  t.mock.timers.tick(59000)
  await f.poll(3)
  assert.equal((await f.box()).unread, 1)
  t.mock.timers.tick(1000)
  await f.poll(3)
  assert.equal((await f.box()).unread, 2)
  assert.deepEqual(f.calls, [])
})

test('Un réveil simulé de la session épuise les deux plafonds sans bloquer la boîte locale', async () => {
  const f = await fixture({ settings: { delivery: 'notify' }, status: 'idle' })
  await f.poll(2)
  assert.ok(f.calls.includes('réveil'))
  const times = f.live().wakeTimes
  assert.equal(times.length, 1)
  f.calls.length = 0
  await f.start(rule)
  await f.poll(3)
  assert.equal((await f.box()).unread, 1)
  assert.deepEqual(f.live().wakeTimes, times)
  assert.equal((await invoke('watch_status')).session.used, 1)
  assert.deepEqual(f.calls, [])
})

test('La projection limite la lecture à douze lignes et conserve les notifications suivantes', async () => {
  const f = await fixture()
  for (let n = 2; n <= 14; n++) await f.poll(n)
  const { notifications, unread } = await f.box()
  assert.equal(unread, 13)
  assert.equal(notifications.length, 12)
  const ids = notifications.map(row => row.notificationId)
  assert.equal(new Set(ids).size, 12)
  const saved = f.journal().inbox
  assert.deepEqual(ids, saved.slice(0, 12).map(row => row.notificationId))
  assert.deepEqual(await post(f.mark(ids)), { status: 200, body: { ok: true, read: 12, unread: 1 } })
  const last = await f.box()
  assert.equal(last.unread, 1)
  assert.deepEqual(last.notifications.map(row => row.id), [saved[12].id])
  assert.deepEqual(await post(f.mark([saved[12].notificationId])), { status: 200, body: { ok: true, read: 1, unread: 0 } })
  const empty = await f.box()
  assert.equal(empty.unread ?? 0, 0)
  assert.deepEqual(empty.notifications ?? [], [])
})

test('Une demande de lecture incomplète ou mal formée est refusée sans effet', async () => {
  const f = await fixture()
  await f.poll(2)
  const before = f.journal()
  const id = before.inbox[0].notificationId
  const valid = f.mark([id])
  for (const patch of [
    { sessionId: undefined }, { id: undefined }, { createdAt: undefined }, { notificationIds: undefined },
    { sessionId: ' ' }, { id: 2 }, { createdAt: 123 }, { notificationIds: [null] },
    { notificationIds: [] }, { notificationIds: id }, { notificationIds: ['invalide'] },
    { notificationIds: [id, id] },
    { notificationIds: Array.from({ length: 13 }, (_, n) => n.toString(16).padStart(64, '0')) },
  ]) {
    const result = await post({ ...valid, ...patch })
    assert.equal(result.status, 400, JSON.stringify(patch))
    assert.deepEqual(f.journal(), before)
  }
})

test('Une autre session ne peut ni marquer les notifications ni connaître leur nombre', async t => {
  const f = await fixture()
  await f.poll(2)
  const before = f.journal()
  t.mock.method(agents, 'currentInitiator', () => ({ id: 'ailleurs' }))
  const request = f.mark([before.inbox[0].notificationId])
  // Le serveur contrôle aussi le cas où le corps usurpe la session propriétaire.
  for (const data of [{ ...request, sessionId: 'ailleurs' }, request]) {
    const response = await post(data)
    assert.equal(response.status, 403)
    assert.equal(response.body.unread, undefined)
    assert.deepEqual(f.journal(), before)
  }
})

test('Une sélection périmée ne marque aucune ligne du lot, même si certaines sont encore présentes', async () => {
  const f = await fixture()
  await f.poll(2)
  await f.poll(3)
  const ids = (await f.box()).notifications.map(row => row.notificationId)
  assert.equal((await post(f.mark([ids[1]]))).status, 200)
  const before = f.journal()
  assert.equal((await post(f.mark(ids))).status, 409)
  assert.deepEqual(f.journal(), before)
  assert.equal((await f.box()).unread, 1)
})

test('Remplacer la veille sous la même clé invalide la génération du formulaire', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T10:00:00Z') })
  const f = await fixture()
  await f.poll(2)
  const { createdAt } = f.live()
  assert.equal((await invoke('watch_stop', { repo: f.id, delete: true })).ok, true)
  t.mock.timers.tick(1000)
  assert.equal((await f.start(rule)).id, f.id)
  await f.poll(1)
  await f.poll(2)
  assert.notEqual(f.live().createdAt, createdAt)
  const before = f.journal()
  // Employer les identifiants actuels isole le contrôle de génération.
  const request = f.mark([before.inbox[0].notificationId])
  for (const previous of [createdAt, 'génération-précédente']) {
    assert.equal((await post({ ...request, createdAt: previous })).status, 409)
    assert.deepEqual(f.journal(), before)
  }
})

test('Marquer la sélection affichée laisse intacte une arrivée concurrente', async () => {
  const f = await fixture()
  await f.poll(2)
  const first = (await f.box()).notifications[0]
  const selection = f.mark([first.notificationId])
  await f.poll(3)
  assert.deepEqual(await post(selection), { status: 200, body: { ok: true, read: 1, unread: 1 } })
  await f.poll(3)
  assert.deepEqual((await f.box()).notifications.map(row => row.title), ['Contrôle 3'])
})

test('Un sondage commencé avant le marquage ne rétablit pas une notification lue', async () => {
  const f = await fixture()
  await f.poll(2)
  const request = f.mark([(await f.box()).notifications[0].notificationId])
  let response
  await f.poll(3, async () => { response = await post(request) })
  assert.equal(response.status, 200)
  await f.poll(3)
  assert.deepEqual((await f.box()).notifications.map(row => row.title), ['Contrôle 3'])
})

test('Passer de la boîte aux réveils puis revenir annule seulement les éléments non remis', async () => {
  const f = await fixture()
  await f.poll(2)
  const original = f.journal().inbox
  const delaySec = 600
  await f.start({ delaySec })
  await f.poll(3)
  assert.equal(f.journal().pending.length, 1)
  const { createdAt, repositoryRule } = f.live()
  const edited = await post({ repo: f.repo, id: f.id, createdAt, sessionId, watchKind: 'repository',
    expectedRepositoryRule: repositoryRule, repositoryRule: { ...rule, delivery: 'notify', delaySec } })
  assert.equal(edited.status, 200)
  assert.equal(f.live().repositoryRule.delivery, 'notify')
  assert.deepEqual(f.journal().pending, [])
  assert.deepEqual(f.journal().inbox, original)
  await f.poll(4)
  assert.equal(f.journal().pending[0].delivery, 'notify')
  await f.start({ delaySec })
  assert.equal(f.live().repositoryRule.delivery, 'inbox')
  assert.deepEqual(f.journal().pending, [])
  assert.deepEqual(f.journal().inbox, original)
  assert.equal((await f.box()).unread, 1)
  assert.deepEqual(f.calls, [])
})

for (const provider of ['github', 'gitlab']) {
  for (const step of ['compte', 'projet', 'flux']) {
    test(provider + ' · refus du ' + step + ' pendant une lecture concurrente du panneau', async () => {
      const f = await fixture({ provider })
      await f.poll(2)
      await f.poll(3)
      const [first, second] = f.journal().inbox
      assert.equal((await f.box()).unread, 2)
      let marked
      const markFirst = async () => { marked = await post(f.mark([first.notificationId])) }
      const account = { status: 'verified', provider, id: '35',
        host: provider === 'github' ? 'github.com' : 'gitlab.com', login: 'membre' }
      const saved = __test.writeState({}, { ackWatcher: { id: f.id, settle: w => ({ ...w, forgeAccount: account }) } })
      assert.ok(!saved.writeError)
      const entry = f.live()
      await pollRepository({}, entry, 60000, brand, {
        accountRequest: async () => {
          if (step === 'compte') await markFirst()
          return { status: 200, data: { id: step === 'compte' ? 99 : Number(account.id), login: 'membre', username: 'membre' } }
        },
        request: async path => {
          if (path === 'projects/demo%2Fapp' || path === 'repos/demo/app') {
            if (step === 'projet') { await markFirst(); return { status: 403 } }
            return { status: 200, data: { id: 12, full_name: 'demo/app', path_with_namespace: 'demo/app' } }
          }
          if (!marked) await markFirst()
          return { status: 403 }
        },
      })
      assert.equal(marked?.status, 200)
      assert.deepEqual(f.journal().inbox, [second])
      assert.equal(f.journal().complete, false)
      const hidden = await f.box()
      assert.equal(hidden.notifications, undefined)
      assert.equal(hidden.decisions.length, 0)
      assert.equal((await post(f.mark([second.notificationId]))).status, 409)
      assert.deepEqual(f.journal().inbox, [second])
      if (step !== 'flux') assert.equal(f.live().needsReauth, true)
    })
  }
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · dater la réception et la remise après une lecture lente', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T10:00:00Z') })
    const f = await fixture({ provider, settings: { preset: 'ci-incidents' } })
    await f.poll(2, () => t.mock.timers.tick(13000))
    const { notifications, lastNotifiedAt, lastReceivedAt, lastCompleteAt, coverage } = await f.box()
    assert.equal(coverage.ci.status, 'active', coverage.ci.reason)
    const received = new Date().toISOString()
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].at, instant(2), 'La date de la forge reste intacte')
    assert.equal(lastReceivedAt, received)
    assert.equal(lastCompleteAt, received)
    assert.equal(lastNotifiedAt, received)
    assert.equal(notifications[0].notifiedAt, received)
  })

  test(provider + ' · respecter tout le délai de regroupement après la collecte', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T10:00:00Z') })
    const f = await fixture({ provider, settings: { delaySec: 60 } })
    await f.poll(2, () => t.mock.timers.tick(35000))
    const pendingSince = new Date().toISOString()
    t.mock.timers.tick(59000)
    await f.poll(2)
    assert.equal(f.journal().pending.length, 1)
    assert.equal(f.journal().pendingSince, pendingSince)
    await f.poll(2, () => t.mock.timers.tick(1000))
    assert.equal(f.journal().inbox.length, 1)
    assert.equal(f.journal().inbox[0].notifiedAt, new Date().toISOString())
  })

  for (const delivery of ['inbox', 'notify']) {
    test(provider + ' · ' + delivery + ' · le créneau se ferme pendant la collecte', async t => {
      t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T10:59:58Z') })
      const f = await fixture({ provider, settings: { delivery, timeZone: 'UTC' },
        status: 'idle', activeHours: '10:00-11:00' })
      await f.poll(2, () => t.mock.timers.tick(2000))
      assert.equal(f.journal().pending.length, 1)
      assert.equal(f.journal().inbox?.length ?? 0, 0)
      assert.deepEqual(f.calls, [])
      t.mock.timers.tick(23 * 3600000)
      await f.poll(2)
      assert.equal(f.journal().pending.length, 0)
      assert.equal(f.journal().inbox?.length ?? 0, delivery === 'inbox' ? 1 : 0)
      assert.equal(f.calls.filter(v => v === 'réveil').length, delivery === 'notify' ? 1 : 0)
    })

    test(provider + ' · ' + delivery + ' · le créneau s’ouvre pendant la collecte', async t => {
      t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T09:59:58Z') })
      const f = await fixture({ provider, settings: { delivery, timeZone: 'UTC' },
        status: 'idle', activeHours: '10:00-11:00' })
      await f.poll(2, () => t.mock.timers.tick(2000))
      assert.equal(f.journal().pending.length, 0)
      assert.equal(f.journal().inbox?.length ?? 0, delivery === 'inbox' ? 1 : 0)
      assert.equal(f.calls.filter(v => v === 'réveil').length, delivery === 'notify' ? 1 : 0)
    })
  }
}

test('Une session dont la recherche dépasse le créneau ne reçoit rien avant la réouverture', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T10:59:59Z') })
  const f = await fixture({ status: 'idle', settings: { delivery: 'notify', timeZone: 'UTC' },
    activeHours: '10:00-11:00', onLookup: () => t.mock.timers.tick(1000) })
  await f.poll(2)
  assert.ok(f.calls.includes('consultation'))
  assert.ok(!f.calls.includes('réveil'))
  assert.equal(f.journal().pending.length, 1)
  assert.equal(f.journal().reservation ?? null, null)
  assert.equal(f.live().wakeTimes?.length ?? 0, 0)
  t.mock.timers.tick(23 * 3600000)
  await f.poll(2)
  assert.equal(f.calls.filter(v => v === 'réveil').length, 1)
  assert.equal(f.journal().pending.length, 0)
})

test('Un résumé prêt la veille reste en attente si la session devient disponible après minuit', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T23:59:59Z') })
  const f = await fixture({ status: 'idle', settings: { delivery: 'digest', timeZone: 'UTC', digestAt: '09:00' },
    onLookup: () => t.mock.timers.tick(1000) })
  await f.poll(2)
  assert.ok(!f.calls.includes('réveil'))
  assert.equal(f.journal().pending.length, 1)
  assert.ok(!f.journal().digestDay)
  t.mock.timers.tick(9 * 3600000)
  await f.poll(2)
  assert.equal(f.calls.filter(v => v === 'réveil').length, 1)
  assert.equal(f.journal().digestDay, '2026-01-16')
})

test('Le plafond horaire se calcule depuis le réveil effectif après une recherche lente', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T10:00:00Z') })
  let first = true
  const f = await fixture({ status: 'idle', settings: { delivery: 'notify' },
    onLookup: () => { if (first) { first = false; t.mock.timers.tick(11000) } } })
  await f.poll(2)
  const wake = new Date().toISOString()
  assert.equal(f.journal().receipts[0].at, wake)
  assert.equal(f.journal().lastDeliveredAt, wake)
  assert.deepEqual(f.live().wakeTimes, [Date.parse(wake)])
  t.mock.timers.tick(3599000)
  await f.poll(3)
  assert.equal(f.calls.filter(v => v === 'réveil').length, 1)
  assert.equal(f.journal().pending.length, 1)
  t.mock.timers.tick(2000)
  await f.poll(3)
  assert.equal(f.calls.filter(v => v === 'réveil').length, 2)
  assert.equal(f.journal().pending.length, 0)
})

test('Le reçu normal et la reprise utilisent le même instant malgré une remise synchrone lente', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T10:00:00Z') })
  let reservation
  const f = await fixture({ status: 'idle', settings: { delivery: 'notify' }, onWake: () => {
    reservation = f.journal().reservation
    t.mock.timers.tick(1000)
  } })
  await f.poll(2, () => t.mock.timers.tick(9000))
  assert.equal(reservation.at, '2026-01-15T10:00:09.000Z')
  assert.deepEqual(f.journal().receipts.at(-1), reservation)
  assert.equal(f.journal().lastDeliveredAt, reservation.at)
  assert.deepEqual(f.live().wakeTimes, [Date.parse(reservation.at)])
  assert.equal(f.journal().pending.length, 0)
})

for (const delivery of ['inbox', 'notify']) {
  test('Sondes · respecter les horaires modifiés par une autre instance avant livraison · ' + delivery, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T10:00:00Z') })
    const f = await fixture({ settings: { delivery, timeZone: 'UTC' }, activeHours: '09:00-18:00', status: 'idle' })
    await f.poll(2, () => {
      const row = f.live()
      __test.writeState({ watchers: { [row.id]: { ...row, activeHours: '11:00-18:00' } } })
    })
    assert.equal(f.live().activeHours, '11:00-18:00')
    assert.equal(f.journal().pending.length, 1)
    assert.equal(f.journal().inbox?.length || 0, 0)
    assert.ok(!f.calls.includes('réveil'))
    t.mock.timers.tick(3600000)
    await f.poll(2)
    assert.equal(f.journal().pending.length, 0)
    assert.equal(f.journal().inbox?.length || 0, delivery === 'inbox' ? 1 : 0)
    assert.equal(f.calls.filter(v => v === 'réveil').length, delivery === 'notify' ? 1 : 0)
  })
}
