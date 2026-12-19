import assert from 'node:assert/strict'
import test from 'node:test'

import { createWatchScheduler } from '../lib/rooms/scheduler.js'

function fakeTimers() {
  let id = 0
  const intervals = new Map()
  const timeouts = new Map()
  const handle = (callback) => ({ callback, cleared: false, unref() { return this } })
  return {
    intervals, timeouts,
    setInterval(callback) { const value = handle(callback); intervals.set(++id, value); return value },
    setTimeout(callback) { const value = handle(callback); timeouts.set(++id, value); return value },
    clearInterval(value) { if (value) value.cleared = true },
    clearTimeout(value) { if (value) value.cleared = true },
    fireBoot() {
      for (const [key, value] of timeouts) {
        if (!value.cleared) { timeouts.delete(key); value.callback(); return true }
      }
      return false
    },
  }
}

function setup(overrides = {}) {
  const timers = fakeTimers()
  const calls = []
  let gate = Promise.resolve({ ok: true })
  const scheduler = createWatchScheduler({
    poll: async () => { calls.push(calls.length + 1); return gate },
    timers,
    intervalMs: 60000,
    bootDelayMs: 25,
    now: () => 1000000,
    ...overrides,
  })
  return { scheduler, timers, calls, setGate: (value) => { gate = value } }
}

test('Salle de planification : start est idempotent, une seule instance d’intervalle et de boot', () => {
  assert.throws(() => createWatchScheduler(), { name: 'TypeError', message: 'createWatchScheduler exige une fonction poll.' })
  const { scheduler, timers } = setup()
  scheduler.start(); scheduler.start()
  assert.equal(timers.intervals.size, 1)
  assert.equal(timers.timeouts.size, 1)
  assert.equal(scheduler.status().timerPending, true)
  assert.equal(scheduler.status().bootTimerPending, true)
})

test('Salle de planification : pendant le backoff, le tick automatique est sauté ; le manuel immédiat vide le backoff et exécute vraiment', async () => {
  const { scheduler, calls } = setup()
  scheduler.recordFailure()
  assert.equal(scheduler.run().status, 'backoff')
  const out = scheduler.pollNow()
  await scheduler.whenIdle()
  assert.equal(out.status, 'started')
  assert.equal(calls.length, 1)
  assert.equal(scheduler.status().nextAt, null)
  assert.equal(scheduler.status().consecutiveFailures, 0)
})

test('Salle de planification : une deuxième demande immédiate pendant inFlight n’empile pas le polling', async () => {
  let release
  const { scheduler, calls, setGate } = setup()
  setGate(new Promise((resolve) => { release = () => resolve({ ok: true }) }))
  assert.equal(scheduler.pollNow().status, 'started')
  assert.equal(scheduler.pollNow().status, 'in-flight')
  release()
  await scheduler.whenIdle()
  assert.equal(calls.length, 1)
})

test('Salle de planification : la reprise rattrape un seul tour, annule le boot et garde l’intervalle', async () => {
  const { scheduler, timers, calls } = setup()
  scheduler.start()
  scheduler.pause()
  // pause vide l’ancien boot ; on simule ensuite un boot fraîchement armé par startWatcher.
  scheduler.start()
  const out = scheduler.resume()
  await scheduler.whenIdle()
  assert.equal(out.status, 'started')
  assert.equal(calls.length, 1)
  assert.equal(scheduler.status().bootTimerPending, false)
  assert.equal(scheduler.status().timerPending, true)
  assert.equal(timers.fireBoot(), false, 'Il ne doit rester aucun boot fireable')
})

test('Salle de planification : NO_POLL bloque le polling manuel/automatique sans vider le backoff au passage', async () => {
  const { scheduler, timers, calls } = setup({ noPoll: () => true })
  scheduler.recordFailure()
  const before = scheduler.status().nextAt
  scheduler.start()
  assert.equal(scheduler.pollNow().status, 'offline')
  assert.equal(scheduler.resume().status, 'offline')
  assert.equal(calls.length, 0)
  assert.equal(timers.intervals.size, 0)
  assert.equal(timers.timeouts.size, 0)
  assert.equal(scheduler.status().nextAt, before)
})

test('Salle de planification : le retry après timeout de 30 s n’incrémente pas les échecs ; seul un échec ordinaire déclenche le backoff exponentiel', () => {
  const { scheduler } = setup()
  scheduler.recordFailure({ timeout: true })
  assert.equal(scheduler.status().consecutiveFailures, 0)
  assert.equal(scheduler.status().nextAt, 1030000)
  assert.equal(scheduler.status().deferReason, 'timeout')
  scheduler.clearBackoff()
  scheduler.recordFailure()
  assert.equal(scheduler.status().nextAt, 1030000)
  scheduler.recordFailure()
  assert.equal(scheduler.status().consecutiveFailures, 2)
  assert.equal(scheduler.status().nextAt, 1060000)
})

test('Salle de planification : un résultat réussi vide le backoff et le compteur d’échecs', async () => {
  const { scheduler } = setup()
  scheduler.recordFailure()
  scheduler.pollNow()
  await scheduler.whenIdle()
  assert.equal(scheduler.status().consecutiveFailures, 0)
  assert.equal(scheduler.status().nextAt, null)
  assert.equal(scheduler.status().deferReason, null)
})

test('Salle de planification : pause n’arme plus de nouveau polling ; stop vide les deux types de minuteries', async () => {
  const { scheduler, timers, calls } = setup()
  scheduler.start(); scheduler.pause()
  assert.equal(scheduler.run().status, 'paused')
  assert.equal(calls.length, 0)
  assert.equal([...timers.intervals.values()].every((timer) => timer.cleared), true)
  assert.equal([...timers.timeouts.values()].every((timer) => timer.cleared), true)
  scheduler.stop()
  assert.equal(scheduler.status().timerPending, false)
  assert.equal(scheduler.status().bootTimerPending, false)
})

test('Salle de planification : le boot fire n’est exécuté qu’une fois et le pending est effacé', async () => {
  const { scheduler, timers, calls } = setup()
  scheduler.start()
  assert.equal(timers.fireBoot(), true)
  await scheduler.whenIdle()
  assert.equal(timers.fireBoot(), false)
  assert.equal(calls.length, 1)
  assert.equal(scheduler.status().bootTimerPending, false)
})

// ── #49 : respect de la reprise manuelle avec un délai de démarrage nul ──────
// Bug d'origine : avec bootDelayMs === 0, resume() appelait start() avant le
// poll manuel ; start() déclenchait aussitôt le poll de boot (run(false)) qui
// occupait inFlight — le poll manuel retournait alors « in-flight » et le
// poll de boot (manual:false, soumis au backoff) partait à la place.

function setupManualProbe(overrides = {}) {
  const polls = []
  const timers = fakeTimers()
  const scheduler = createWatchScheduler({
    poll: async (opts) => { polls.push(opts); return { ok: true } },
    timers,
    intervalMs: 60000,
    bootDelayMs: 0,
    now: () => 1000000,
    ...overrides,
  })
  return { scheduler, timers, polls }
}

test('#49 : bootDelayMs=0 — resume déclenche un seul poll, sémantique manuelle', async () => {
  const { scheduler, polls } = setupManualProbe()
  scheduler.start()
  await scheduler.whenIdle()
  polls.length = 0 // le poll de boot du start initial ne compte pas pour la reprise
  scheduler.pause()
  const out = scheduler.resume()
  await scheduler.whenIdle()
  assert.equal(out.status, 'started', 'la reprise doit rendre « started » (poll manuel), pas « in-flight »')
  assert.equal(polls.length, 1, 'un seul poll pour la reprise')
  assert.equal(polls[0].manual, true, 'le poll de reprise doit porter la sémantique manuelle')
  assert.equal(scheduler.status().timerPending, true, 'l-intervalle doit rester armé après la reprise')
  assert.equal(scheduler.status().bootTimerPending, false)
})

test('#49 : bootDelayMs>0 — resume déclenche un seul poll manuel, boot annulé', async () => {
  const { scheduler, timers, polls } = setupManualProbe({ bootDelayMs: 25 })
  scheduler.start()
  scheduler.pause() // pause vide le boot ; resume doit refaire un seul poll manuel
  const out = scheduler.resume()
  await scheduler.whenIdle()
  assert.equal(out.status, 'started')
  assert.equal(polls.length, 1, 'un seul poll pour la reprise')
  assert.equal(polls[0].manual, true, 'sémantique manuelle même avec délai de démarrage positif')
  assert.equal(scheduler.status().bootTimerPending, false, 'le boot programmé doit être annulé')
  assert.equal(scheduler.status().timerPending, true)
  assert.equal(timers.fireBoot(), false, 'plus aucun boot fireable')
})
