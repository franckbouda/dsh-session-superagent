// #95 — Distinguer deux versions d'une issue worker qui partagent le même horodatage.
//
// Reproduction (sonde de triage 2026-12-11, .triage/rapport-triage-10.md section 95) :
//
//   Deux versions d'une issue portent des titres/étiquettes différents mais la même
//   description et le même `updated_at`. `issueCursor()` (lib/rooms/data-provider.js)
//   hashe le sémantique → la décision de watermark distingue déjà les deux versions.
//   Mais les identités de livraison ne les distinguaient pas :
//
//   - l'identité d'événement de `recordRuntimeDelivery` retombe sur
//     `item.cursor || item.updated_at || item.key`, et aucun code n'assignait
//     `item.cursor` sur les items API → identité = `updated_at` → la seconde version
//     est dédupliquée par `seenEvents` (lib/rooms/thread-subscription.js) ;
//   - l'id outbox était `sha1([ticket.id, updated_at, body])` → un changement
//     titre-seul avec même `updated_at` et même corps donne le MÊME id → `enqueue`
//     retourne `duplicate` → aucun message nouveau ;
//   - `deliverWorkerItem` rapportait quand même `{ok:true, status:'sent'}` (le
//     message stocké reste 'sent') — trompeur : le worker ne reçoit que A et C ;
//   - chemin inline : `wakeQueueKey = number@updated_at` → la seconde version est
//     déclarée « déjà en queue » et avalée par `hasQueuedWake`.
//
// Correctif : poser le curseur sémantique sur les items avant livraison
// (`pollWithItems`), l'inclure dans l'id outbox et dans `wakeQueueKey`, et ne
// rapporter ok/sent que si un message nouveau a réellement été créé.
//
// Ces quatre cas pinpent le contrat :
//   1. worker, deux versions même updated_at → deux messages outbox + deux prompts ;
//   2. worker, relecture identique (même curseur) → un seul message, le second
//      rapporte duplicate ;
//   3. worker via pollWithItems → c'est le polling qui pose le curseur (pas de
//      curseur manuel dans les items) ;
//   4. inline : wakeQueueKey distingue deux versions même updated_at.
import assert from 'node:assert/strict'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { issueCursor } from '../lib/rooms/data-provider.js'

const SAME_UPDATED_AT = '2026-12-11T00:00:00Z'
const SAME_BODY = 'même description pour les deux versions'

async function setup(tag) {
  const dir = tempDir('zhuli-cursor-identity-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  assertTempStateDir(tag)
  const mod = await import('../lib/index.js?' + tag + '=' + Date.now())
  return { mod, dir }
}

// Harnais de test/modular-production.test.mjs (livraison worker). L'agent est
// exposé : le worker passe en « running » après un prompt (lib/rooms/executor-host.js
// refuse d'interrompre un worker occupé) — les tests relèvent le statut à « idle »
// entre deux livraisons, comme un worker qui a terminé la première version.
function workerHost(calls) {
  const agent = {
    id: 'worker-ticket:github:o/r#1', status: 'idle',
    followup(message) { calls.push(message); this.status = 'running' },
    cancel() {},
  }
  const ctx = {
    sessionController: {
      async resolveAgent(id) { return calls.created ? { agent } : { error: { code: 'session/not-found', message: 'missing' } } },
      async create() { calls.created = true },
    },
    workspaceRegistry: { async create() { return { id: 'ws-1' } } },
  }
  return { ctx, agent }
}

/** Deux versions de l'issue #1 : titres différents, même description, même updated_at. */
function versions() {
  const base = {
    number: 1, key: 'issue:1', body: SAME_BODY, updated_at: SAME_UPDATED_AT,
    state: 'open', user: { login: 'u' }, labels: [], assignees: [], comments: 0,
  }
  return { itemA: { ...base, title: 'Version A' }, itemB: { ...base, title: 'Version B' } }
}

const workerEntry = {
  provider: 'github', repo: 'o/r', sessionId: 'session-a', workdir: '/tmp/work', executionMode: 'worker',
}

/** `pollWithItems` relit l'entrée sur disque : elle doit y être d'abord. */
function persistWatcher(mod, id, extra = {}) {
  const state = mod.__test.readState()
  state.watchers = state.watchers || {}
  const entry = {
    id, repo: 'o/r', provider: 'github', sessionId: 'session-a',
    intervalSec: 60, enabled: true, observe: false, seen: {}, lastReported: {}, cursor: null,
    batchLimit: 5,
    filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: true },
    priority: { reopened: true, comments: true, labels: true },
    ...extra,
  }
  state.watchers[id] = entry
  mod.__test.writeState(state)
  return entry
}

const parsed = (items) => ({ status: 200, etag: null, body: JSON.stringify(items) })

test('#95 worker : deux versions même updated_at, titres différents → deux messages outbox et deux prompts', async () => {
  const { mod } = await setup('worker-two-versions')
  const calls = []
  const { ctx, agent } = workerHost(calls)
  const { itemA, itemB } = versions()
  // Le curseur sémantique est ce que pollWithItems pose désormais avant livraison.
  itemA.cursor = issueCursor(itemA)
  itemB.cursor = issueCursor(itemB)
  assert.notEqual(itemA.cursor, itemB.cursor, 'les deux versions doivent avoir des curseurs sémantiques distincts')

  const first = await mod.__test.deliverWorkerItem(ctx, workerEntry, itemA, 'prompt A')
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.equal(first.status, 'sent', JSON.stringify(first))

  // Le worker a terminé la version A : il redevient éligible pour la suivante.
  agent.status = 'idle'
  const second = await mod.__test.deliverWorkerItem(ctx, workerEntry, itemB, 'prompt B')
  assert.equal(second.ok, true, JSON.stringify(second))
  assert.equal(second.status, 'sent', JSON.stringify(second))

  assert.equal(calls.length, 2, 'deux versions distinctes = deux prompts au worker')
  const outbox = mod.__test.readState().outbox
  assert.equal(outbox.length, 2, 'deux versions distinctes = deux messages outbox')
  assert.equal(outbox.every((message) => message.status === 'sent'), true)
})

test('#95 worker : relecture identique (même curseur) → un seul message ; le second rapporte duplicate', async () => {
  const { mod } = await setup('worker-identical-reread')
  const calls = []
  const { ctx } = workerHost(calls)
  const { itemA } = versions()
  itemA.cursor = issueCursor(itemA)

  const first = await mod.__test.deliverWorkerItem(ctx, workerEntry, itemA, 'prompt A')
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.equal(first.status, 'sent', JSON.stringify(first))

  // Relecture identique : même item, même curseur → aucun message nouveau ne doit
  // être créé, et le rapport ne doit pas dire « sent » comme si la version venait
  // d'être livrée une seconde fois.
  const second = await mod.__test.deliverWorkerItem(ctx, workerEntry, itemA, 'prompt A')
  assert.equal(second.status, 'duplicate', JSON.stringify(second))
  assert.equal(second.ok, false, 'aucun message nouveau créé → pas de ok')
  assert.equal(calls.length, 1, 'le worker ne reçoit qu un seul prompt')
  const outbox = mod.__test.readState().outbox
  assert.equal(outbox.length, 1, 'une relecture identique ne crée pas de second message')
  assert.equal(outbox[0].status, 'sent')
})

test('#95 worker via pollWithItems : deux cycles, deux versions même updated_at → deux réveils worker', async () => {
  const { mod } = await setup('worker-poll-two-versions')
  const calls = []
  const { ctx, agent } = workerHost(calls)
  const entry = persistWatcher(mod, 'github:o/r#cursor95', { executionMode: 'worker' })

  const { itemA, itemB } = versions()
  // Aucun curseur manuel ici : c'est pollWithItems qui doit le poser (record.cursor).
  await mod.__test.pollWithItems(ctx, entry, 60000, parsed([itemA]), null, { fetchLastComments: async () => {} })
  // Le worker a terminé la version A : il redevient éligible pour la suivante.
  agent.status = 'idle'
  await mod.__test.pollWithItems(ctx, entry, 60000, parsed([itemB]), null, { fetchLastComments: async () => {} })

  assert.equal(calls.length, 2, 'deux versions distinctes = deux réveils worker')
  const outbox = mod.__test.readState().outbox
  assert.equal(outbox.length, 2, 'deux versions distinctes = deux messages outbox')
  assert.equal(outbox.every((message) => message.status === 'sent'), true)
})

test('#95 inline : wakeQueueKey distingue deux versions même updated_at', async () => {
  const { mod } = await setup('inline-wake-keys')
  const agent = { id: 'session-a', status: 'idle', followup() {} }
  const ctx = {
    tools: { register() {} },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => agent, get: () => agent },
    get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
  }
  mod.apply(ctx, { providers: [{
    name: 'fake', capabilities: () => ['issues', 'ack'],
    list: async () => ({ ok: true, items: [] }), keyOf: (item) => String(item.number),
    cursorOf: (item) => String(item.updated_at || ''), compareCursor: (left, right) => left === right,
    acknowledge: async (request) => ({ ok: true, cursor: 'fake:' + request.number }),
  }] })
  const entry = persistWatcher(mod, 'github:o/r#cursor95-inline')

  const keys = []
  const captureWake = (wakeCtx, sessionId, text, onSettled, queueKey) => {
    keys.push(queueKey)
    if (onSettled) onSettled({ ok: true })
    return { ok: true }
  }
  const { itemA, itemB } = versions()
  await mod.__test.pollWithItems(ctx, entry, 60000, parsed([itemA]), null, { wake: captureWake, fetchLastComments: async () => {} })
  await mod.__test.pollWithItems(ctx, entry, 60000, parsed([itemB]), null, { wake: captureWake, fetchLastComments: async () => {} })

  assert.equal(keys.length, 2, 'chaque version doit composer son propre réveil')
  assert.notEqual(keys[0], keys[1], 'wakeQueueKey doit intégrer le curseur : deux versions même updated_at = deux clés')
})
