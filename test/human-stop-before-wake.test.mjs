// #94 — Respecter l'arrêt manuel d'un ticket inline lors du prochain réveil.
//
// Reproduction (sonde de triage 2026-12-11, .triage/probe-suite.mjs section 94) :
//
//   cycle 1  → 1 réveil, le Ticket inline est créé ;
//   stop     → Ticket ended / endReason 'human-stop' ;
//   cycle 2  → titre modifié (donc curseur différent) → **1 NOUVEAU réveil**,
//              alors que le ticket était resté ended.
//
// Cause : dans `pollWithItems`, le réveil inline est composé puis envoyé
// (`wakeFn`) avant tout routage. `recordRuntimeDelivery` — la seule fonction qui
// voit le human-stop — ne tourne qu'après, dans `settleWakeResult`. La salle de
// thread (`lib/rooms/thread-subscription.js`, disposition 'ignore' / 'human-stop')
// décide donc trop tard : le message est déjà parti.
//
// Ces trois cas pinpent le contrat « évaluer l'arrêt avant de composer le réveil » :
//   1. lot entièrement arrêté            → aucun réveil composé ni envoyé ;
//   2. lot mixte (arrêté + ordinaire)    → seul l'éligible est notifié ;
//   3. reprise explicite du ticket arrêté → la notification redevient possible.
import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const dir = tempDir('zhuli-human-stop-wake-')
process.env.DSH_SUPERAGENT_STATE = dir
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
assertTempStateDir('human-stop-before-wake')

const mod = await import('../lib/index.js?human-stop-wake=' + Date.now())

const routes = new Map()
const tools = []
const agent = { id: 'session-a', status: 'idle', followup() {} }
const ctx = {
  tools: { register(tool) { tools.push(tool) } },
  webServer: { register(options) { routes.set(options.path, options.handler); return () => routes.delete(options.path) } },
  agents: { currentInitiator: () => agent, get: () => agent },
  get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
}
mod.apply(ctx, { providers: [{
  name: 'fake', capabilities: () => ['issues', 'ack'],
  list: async () => ({ ok: true, items: [] }), keyOf: (item) => String(item.number),
  cursorOf: (item) => String(item.updated_at || ''), compareCursor: (left, right) => left === right,
  acknowledge: async (request) => ({ ok: true, cursor: 'fake:' + request.number }),
}] })

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const parsed = (items) => ({ status: 200, etag: null, body: JSON.stringify(items) })
const issue = (n, title, updatedAt) => ({
  number: n, title, state: 'open', user: { login: 'u' }, labels: [], assignees: [],
  comments: 0, html_url: 'https://github.com/o/r/issues/' + n,
  updated_at: updatedAt || '2026-11-20T14:31:52.000Z',
})

function captureWake(sent) {
  return (wakeCtx, sessionId, text, onSettled) => {
    sent.push(text)
    if (onSettled) onSettled({ ok: true })
    return { ok: true }
  }
}

async function call(path, method = 'GET', body = null) {
  const handler = routes.get(path.split('?')[0])
  assert.equal(typeof handler, 'function', path)
  const req = new EventEmitter()
  req.method = method
  req.url = path
  req.headers = {}
  const res = {
    statusCode: 0, headers: {}, body: '',
    setHeader(name, value) { this.headers[name] = value },
    end(chunk) { if (chunk) this.body += chunk; this.finished = true },
  }
  const promise = handler(req, res)
  if (method !== 'GET') req.emit('data', Buffer.from(body ? JSON.stringify(body) : '{}'))
  req.emit('end')
  await promise
  return { status: res.statusCode, json: () => res.body ? JSON.parse(res.body) : null }
}

/** `pollWithItems` relit l'entrée sur disque (pause/suppression) : elle doit y être d'abord. */
function persistEntry(id, repo) {
  const state = mod.__test.readState()
  state.watchers = state.watchers || {}
  const entry = {
    id, repo, provider: 'github', sessionId: 'session-a',
    intervalSec: 60, enabled: true, observe: false, seen: {}, lastReported: {}, cursor: null,
    batchLimit: 5,
    filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: true },
    priority: { reopened: true, comments: true, labels: true },
  }
  state.watchers[id] = entry
  mod.__test.writeState(state)
  return entry
}

function subscriptionRow(threadKey) {
  const subscriptions = mod.__test.readState().subscriptions
  const rows = subscriptions && subscriptions.subscriptions !== undefined ? subscriptions.subscriptions : subscriptions
  return (rows || {})[threadKey] || null
}

/** Cycle 1 : première synchro → le réveil crée le Ticket inline. */
async function firstCycle(entry, items) {
  const sent = []
  await mod.__test.pollWithItems(ctx, entry, 60000, parsed(items), null, {
    wake: captureWake(sent), fetchLastComments: async () => {},
  })
  await wait(60)
  return sent
}

test("#94 : un arrêt manuel suivi d'une modification ordinaire ne compose aucun réveil", async () => {
  const entry = persistEntry('github:o/hs94a#s1', 'o/hs94a')
  const ticketId = 'ticket:github:o/hs94a#1'

  const first = await firstCycle(entry, [issue(1, 'premier titre')])
  assert.equal(first.length, 1, 'la première synchro doit réveiller une fois')
  assert.equal(mod.__test.readState().tickets[ticketId].status !== 'ended', true,
    'le cycle 1 doit créer le Ticket inline')

  const stopped = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId })
  assert.equal(stopped.status, 200, JSON.stringify(stopped.json()))
  assert.equal(stopped.json().ticket.endReason, 'human-stop')
  assert.equal(subscriptionRow('github:o/hs94a#1').endReason, 'human-stop',
    'la subscription doit porter le human-stop')

  const deliveredBefore = entry.obs['issue:1'] && entry.obs['issue:1'].delivered
  const sent = []
  await mod.__test.pollWithItems(ctx, entry, 60000, parsed([issue(1, 'deuxième titre', '2026-11-20T15:00:00.000Z')]), null, {
    wake: captureWake(sent), fetchLastComments: async () => {},
  })
  await wait(60)

  assert.equal(sent.length, 0,
    'un ticket arrêté manuellement ne doit déclencher aucun réveil, même modifié')
  const after = mod.__test.readState()
  assert.equal(after.tickets[ticketId].status, 'ended', 'le ticket doit rester ended')
  assert.equal(after.tickets[ticketId].endReason, 'human-stop')
  const deliveredAfter = entry.obs['issue:1'] && entry.obs['issue:1'].delivered
  assert.equal(
    deliveredAfter && deliveredAfter.cursor,
    deliveredBefore && deliveredBefore.cursor,
    "le curseur ne doit pas avancer pour un ticket qui n'a pas été réveillé",
  )
})

test('#94 : dans un lot mixte, seul le ticket éligible est notifié', async () => {
  const entry = persistEntry('github:o/hs94b#s1', 'o/hs94b')
  const stoppedTicket = 'ticket:github:o/hs94b#1'

  await firstCycle(entry, [issue(1, 'titre un'), issue(2, 'titre deux')])
  assert.equal(mod.__test.readState().tickets[stoppedTicket].status !== 'ended', true)

  const stopped = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId: stoppedTicket })
  assert.equal(stopped.status, 200, JSON.stringify(stopped.json()))

  const deliveredBefore = entry.obs['issue:1'] && entry.obs['issue:1'].delivered
  const sent = []
  await mod.__test.pollWithItems(ctx, entry, 60000, parsed([
    issue(1, 'titre un modifié', '2026-11-20T15:00:00.000Z'),
    issue(2, 'titre deux modifié', '2026-11-20T15:01:00.000Z'),
  ]), null, { wake: captureWake(sent), fetchLastComments: async () => {} })
  await wait(60)

  assert.equal(sent.length, 1, 'un seul réveil : celui du ticket ordinaire')
  assert.match(sent[0], /#2 \[ouvert\]/, 'le ticket éligible doit être dans le corps du réveil')
  assert.doesNotMatch(sent[0], /#1 \[/, 'le ticket arrêté ne doit être ni corps ni reporté')
  const deliveredAfter = entry.obs['issue:1'] && entry.obs['issue:1'].delivered
  assert.equal(
    deliveredAfter && deliveredAfter.cursor,
    deliveredBefore && deliveredBefore.cursor,
    'le curseur du ticket arrêté ne doit pas avancer',
  )
  assert.ok(entry.obs['issue:2'] && entry.obs['issue:2'].delivered,
    'le ticket réveillé doit bien committer son curseur')
})

test('#94 : une reprise explicite rend de nouveau possible la notification du ticket arrêté', async () => {
  const entry = persistEntry('github:o/hs94c#s1', 'o/hs94c')
  const ticketId = 'ticket:github:o/hs94c#1'

  await firstCycle(entry, [issue(1, 'titre')])
  const stopped = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId })
  assert.equal(stopped.status, 200, JSON.stringify(stopped.json()))

  // Le ticket est arrêté : aucune notification.
  const held = []
  await mod.__test.pollWithItems(ctx, entry, 60000, parsed([issue(1, 'titre modifié', '2026-11-20T15:00:00.000Z')]), null, {
    wake: captureWake(held), fetchLastComments: async () => {},
  })
  await wait(60)
  assert.equal(held.length, 0, 'tant que le ticket est arrêté, pas de réveil')

  // Reprise explicite : la subscription quitte ended/human-stop.
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId, eventId: 'resume-94' })
  assert.equal(resumed.status, 202, JSON.stringify(resumed.json()))
  assert.notEqual(resumed.json().ticket.endReason, 'human-stop')
  assert.notEqual(subscriptionRow('github:o/hs94c#1').endReason, 'human-stop',
    'la reprise explicite doit effacer le human-stop de la subscription')

  const sent = []
  await mod.__test.pollWithItems(ctx, entry, 60000, parsed([issue(1, 'titre re-modifié', '2026-11-20T15:02:00.000Z')]), null, {
    wake: captureWake(sent), fetchLastComments: async () => {},
  })
  await wait(60)
  assert.equal(sent.length, 1, 'après reprise explicite, la notification est de nouveau autorisée')
  assert.match(sent[0], /#1 \[ouvert\]/)
})
