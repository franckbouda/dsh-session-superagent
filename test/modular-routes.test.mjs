import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const dir = tempDir('zhuli-modular-routes-')
process.env.DSH_SUPERAGENT_STATE = dir
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '1'
process.env.DSH_SUPERAGENT_WAKE_QUEUE_RETRY_MS = '1'
assertTempStateDir('modular-routes')
const mod = await import('../lib/index.js?modular-routes=' + Date.now())
const routes = new Map()
const tools = []
const followupCalls = []
const ackFixtures = new Map()
const agent = { id: 'session-a', status: 'idle', followup(message) { followupCalls.push(message) } }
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
  acknowledge: async (request) => ackFixtures.get(request.repo)?.(request)
    ?? { ok: true, cursor: 'fake:' + request.number },
}] })

async function call(path, method = 'GET', body = null, origin = '') {
  const handler = routes.get(path.split('?')[0])
  assert.equal(typeof handler, 'function', path)
  const req = new EventEmitter()
  req.method = method
  req.url = path
  req.headers = origin ? { origin } : {}
  const res = {
    statusCode: 0, headers: {}, body: '',
    setHeader(name, value) { this.headers[name] = value },
    end(chunk) { if (chunk) this.body += chunk; this.finished = true },
  }
  const promise = handler(req, res)
  if (method !== 'GET') {
    req.emit('data', Buffer.from(body ? JSON.stringify(body) : '{}'))
  }
  req.emit('end')
  await promise
  return { status: res.statusCode, json: () => res.body ? JSON.parse(res.body) : null }
}

// Issue #149 : distinguer première utilisation et panne. Un profil neuf lu avec succès
// dont les routes sont montées a des collections VIDES (zéro connu) + le marqueur
// firstRun ; un état corrompu ou des routes en échec gardent des collections inconnues.
test('#149 : profil neuf — /state présente des collections vides et firstRun, pas des inconnus', async () => {
  const dir = tempDir('zhuli-state-neuf-')
  const previous = process.env.DSH_SUPERAGENT_STATE
  process.env.DSH_SUPERAGENT_STATE = dir
  try {
    const state = await call('/session-superagent/state')
    assert.equal(state.status, 200)
    const body = state.json()
    assert.equal(body.stateSource, 'new')
    assert.equal(body.modular.firstRun, true, 'profil neuf lu avec succès : première utilisation')
    assert.deepEqual(body.modular.records.records, [], 'tickets : collection vide connue, pas null')
    assert.equal(body.modular.records.total, 0)
    assert.deepEqual(body.modular.records.counts, { open: 0, assigned: 0, waiting: 0, ended: 0 })
    assert.deepEqual(body.modular.records.outbox.records, [], 'boîte d\'envoi : collection vide connue')
    assert.equal(body.modular.execution.activeCount, 0, 'exécution : zéro connu')
    assert.equal(body.modular.execution.running, 0)
  } finally {
    process.env.DSH_SUPERAGENT_STATE = previous
  }
})

test('#149 : état corrompu — pas de première utilisation, collections inconnues', async () => {
  const dir = tempDir('zhuli-state-corrompt-')
  const previous = process.env.DSH_SUPERAGENT_STATE
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(join(dir, 'watchers.json'), '{ ceci est du JSON invalide')
  process.env.DSH_SUPERAGENT_STATE = dir
  try {
    const state = await call('/session-superagent/state')
    assert.equal(state.status, 200)
    const body = state.json()
    assert.equal(body.stateSource, 'corrupt')
    assert.ok(body.modular.firstRun !== true, 'un état corrompu ne doit pas passer pour une première utilisation')
    assert.equal(body.modular.records.records, null, 'réponse incomplète : collections inconnues')
  } finally {
    process.env.DSH_SUPERAGENT_STATE = previous
  }
})

test('#149 : arrivée du premier ticket — firstRun disparaît dès qu\'il existe un ticket', async () => {
  const dir = tempDir('zhuli-state-premier-ticket-')
  const previous = process.env.DSH_SUPERAGENT_STATE
  process.env.DSH_SUPERAGENT_STATE = dir
  try {
    const before = await call('/session-superagent/state')
    assert.equal(before.json().modular.firstRun, true, 'avant le premier ticket : première utilisation')
    await mod.__test.recordRuntimeDelivery(
      { provider: 'github', repo: 'o/premier', sessionId: 'session-a', workdir: '/tmp/work' },
      { number: 1, key: 'issue:1', title: 'Premier ticket', updated_at: '2026-12-10T00:00:00Z' },
    )
    const after = await call('/session-superagent/state')
    const body = after.json()
    assert.ok(body.modular.firstRun !== true, 'un ticket existe : ce n\'est plus la première utilisation')
    assert.equal(body.modular.records.total, 1)
    const counted = body.modular.records.counts
    assert.equal(counted.open + counted.assigned + counted.waiting + counted.ended, 1,
      'le ticket est compté dans exactement un statut')
  } finally {
    process.env.DSH_SUPERAGENT_STATE = previous
  }
})

test('Routage modulaire : stop/resume du Ticket et projection /state réellement connectés', async () => {
  await mod.__test.recordRuntimeDelivery(
    { provider: 'github', repo: 'o/r', sessionId: 'session-a', workdir: '/tmp/work' },
    { number: 1, key: 'issue:1', title: 'Ticket', updated_at: '2026-11-22T00:00:00Z' },
  )
  const stopped = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId: 'ticket:github:o/r#1' })
  assert.equal(stopped.status, 200)
  assert.equal(stopped.json().ticket.status, 'ended')
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId: 'ticket:github:o/r#1' })
  assert.equal(resumed.status, 202)
  assert.equal(resumed.json().queued, true)
  assert.equal(resumed.json().ticket.status, 'assigned')
  const state = await call('/session-superagent/state')
  assert.equal(state.json().modular.records.total, 1)
  assert.equal(state.json().modular.records.counts.assigned, 1)
})

test('Routage modulaire : sauvegarde/vidage du draft et flush d’une file Outbox vide', async () => {
  const saved = await call('/session-superagent/draft', 'POST', { ticketId: 'ticket:github:o/r#1', body: 'reply draft', revision: 0 })
  assert.equal(saved.status, 200)
  assert.equal(saved.json().draft.dirty, true)
  assert.equal(saved.json().draft.value.body, 'reply draft')
  const cleared = await call('/session-superagent/draft', 'POST', { ticketId: 'ticket:github:o/r#1', clear: true, revision: 1 })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.json().draft.dirty, false)
  const flushed = await call('/session-superagent/outbox', 'POST', {})
  assert.equal(flushed.status, 200)
  assert.equal(flushed.json().failed, 0)
})

test('watch_start : un watcher worker n’est créé qu’avec executionMode=worker explicite ; inline par défaut', async () => {
  const start = tools.find((tool) => tool.name === 'watch_start')
  await start.execute({ repo: 'o/worker', executionMode: 'worker' })
  await start.execute({ repo: 'o/inline' })
  const state = mod.__test.readState()
  assert.equal(state.watchers['o/worker#session-a'].executionMode, 'worker')
  assert.equal(state.watchers['o/inline#session-a'].executionMode, 'inline')
  const invalid = JSON.parse(await start.execute({ repo: 'o/invalid', executionMode: 'team', format: 'json' }))
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /inline ou worker/)
})

test('draft : révision obsolète → 409 ; une sauvegarde réussie fait avancer la révision sans être écrasée par un vieil onglet', async () => {
  const before = await call('/session-superagent/draft?scope=global')
  assert.equal(before.status, 200)
  const revision = before.json().draft?.revision ?? 0
  const first = await call('/session-superagent/draft', 'POST', { ticketId: 'ticket:github:o/r#1', body: 'client-A', revision })
  assert.equal(first.status, 200)
  assert.equal(first.json().draft.revision, revision + 1)
  const stale = await call('/session-superagent/draft', 'POST', { ticketId: 'ticket:github:o/r#1', body: 'client-B-stale', revision })
  assert.equal(stale.status, 409)
  assert.equal(stale.json().currentRevision, revision + 1)
  const latest = await call('/session-superagent/draft', 'POST', { ticketId: 'ticket:github:o/r#1', body: 'client-C', revision: revision + 1 })
  assert.equal(latest.status, 200)
  assert.equal(latest.json().draft.revision, revision + 2)
  assert.equal(latest.json().draft.value.body, 'client-C')
})

test('inline resume : session absente → 409 ; le Ticket reste ended et peut être réessayé', async () => {
  await mod.__test.recordRuntimeDelivery(
    { provider: 'github', repo: 'o/r', sessionId: 'session-a', workdir: '/tmp/work' },
    { number: 99, key: 'issue:99', title: 'Missing', updated_at: '2026-11-22T00:00:00Z' },
  )
  await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId: 'ticket:github:o/r#99' })
  const originalGet = ctx.agents.get
  ctx.agents.get = () => null
  try {
    const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId: 'ticket:github:o/r#99' })
    assert.equal(resumed.status, 409)
    assert.match(resumed.json().error, /session de reprise est introuvable/)
    const ticket = mod.__test.readState().tickets['ticket:github:o/r#99']
    assert.equal(ticket.status, 'ended')
    assert.equal(ticket.resumeCount, 0)
  } finally {
    ctx.agents.get = originalGet
  }
})

test('inline resume : après busy, le statut queued n’est pas rebobiné ; livraison réelle une fois libre, sans doublon', async () => {
  await mod.__test.recordRuntimeDelivery(
    { provider: 'github', repo: 'o/r', sessionId: 'session-a', workdir: '/tmp/work' },
    { number: 100, key: 'issue:100', title: 'Busy', updated_at: '2026-11-22T00:00:00Z' },
  )
  await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId: 'ticket:github:o/r#100' })
  agent.status = 'idle'
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId: 'ticket:github:o/r#100' })
  assert.equal(resumed.status, 202)
  agent.status = 'running'
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(mod.__test.readState().tickets['ticket:github:o/r#100'].status, 'assigned')
  assert.equal(mod.__test.wakeQueueCount('session-a', ctx), 1)
  const before = followupCalls.length
  agent.status = 'idle'
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(followupCalls.length, before + 1)
  assert.equal(mod.__test.wakeQueueCount('session-a', ctx), 0)
  assert.equal(mod.__test.readState().tickets['ticket:github:o/r#100'].status, 'assigned')
})

test('worker pause/resume-processing : persisté et reflété dans /state', async () => {
  const paused = await call('/session-superagent/tickets', 'POST', { action: 'pause-processing' })
  assert.equal(paused.status, 200)
  assert.equal(paused.json().paused, true)
  assert.equal(mod.__test.readState().executorPaused, true)
  let state = await call('/session-superagent/state')
  assert.equal(state.json().modular.execution.paused, true)
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  assert.equal(resumed.status, 200)
  assert.equal(resumed.json().paused, false)
  state = await call('/session-superagent/state')
  assert.equal(state.json().modular.execution.paused, false)
})

// ---- #93 : le commutateur de pause globale ne confirme que ce qui est persisté ----
// writeState n'élève pas : en cas d'échec il attache writeError à l'ancien état et le
// retourne. Sans contrôle du retour, POST pause-processing / resume-processing rend
// 200 { ok: true, paused: … } alors que rien n'est persisté (constat de triage :
// répertoire d'état chmod 555 → executorPaused reste false sur disque malgré le 200).
// Même contrat que la pause de watcher (#44) et la route draft : échec visible, puis
// confirmation seulement après persistance.

test('#93 : pause-processing sur état non inscriptible → échec visible, disque inchangé, puis persistance après rétablissement', { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root ignore les bits de permission (conteneur du runner) : le chmod ne bloque pas les écritures — cas non représentatif' : false }, async () => {
  const diskBefore = fs.readFileSync(join(dir, 'watchers.json'), 'utf8')
  fs.chmodSync(dir, 0o500)
  let failed
  try {
    failed = await call('/session-superagent/tickets', 'POST', { action: 'pause-processing' })
  } finally {
    fs.chmodSync(dir, 0o700)
  }
  assert.ok(failed.status >= 400, 'un échec d\'écriture durable doit produire un échec visible (code ' + failed.status + ')')
  assert.equal(failed.json().ok, false)
  assert.ok(String(failed.json().error || '').length > 0, 'la réponse doit porter un message lisible')
  assert.notEqual(failed.json().paused, true, 'la pause ne doit pas être confirmée sans persistance')
  assert.equal(fs.readFileSync(join(dir, 'watchers.json'), 'utf8'), diskBefore, 'l\'état sur disque doit être inchangé')
  assert.notEqual(mod.__test.readState().executorPaused, true, 'executorPaused doit rester inactif')
  // Rétablissement du stockage : la pause réussit et se relit sur disque comme dans /state.
  const paused = await call('/session-superagent/tickets', 'POST', { action: 'pause-processing' })
  assert.equal(paused.status, 200, JSON.stringify(paused.json()))
  assert.equal(paused.json().paused, true)
  assert.equal(mod.__test.readState().executorPaused, true)
  const state = await call('/session-superagent/state')
  assert.equal(state.json().modular.execution.paused, true)
  // Remise en l'état pour la suite du fichier : traitement repris.
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  assert.equal(resumed.status, 200)
  assert.equal(resumed.json().paused, false)
})

test('#93 : resume-processing sur état non inscriptible → échec visible, pause conservée, puis reprise persistée', { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root ignore les bits de permission (conteneur du runner) : le chmod ne bloque pas les écritures — cas non représentatif' : false }, async () => {
  // Départ : traitement suspendu et persisté (même branche de code que la pause).
  const setup = await call('/session-superagent/tickets', 'POST', { action: 'pause-processing' })
  assert.equal(setup.status, 200, JSON.stringify(setup.json()))
  assert.equal(setup.json().paused, true)
  const diskBefore = fs.readFileSync(join(dir, 'watchers.json'), 'utf8')
  fs.chmodSync(dir, 0o500)
  let failed
  try {
    failed = await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  } finally {
    fs.chmodSync(dir, 0o700)
  }
  assert.ok(failed.status >= 400, 'un échec d\'écriture durable doit produire un échec visible (code ' + failed.status + ')')
  assert.equal(failed.json().ok, false)
  assert.ok(String(failed.json().error || '').length > 0, 'la réponse doit porter un message lisible')
  assert.notEqual(failed.json().paused, false, 'la reprise ne doit pas être confirmée sans persistance')
  assert.equal(fs.readFileSync(join(dir, 'watchers.json'), 'utf8'), diskBefore, 'l\'état sur disque doit être inchangé')
  assert.equal(mod.__test.readState().executorPaused, true, 'la pause doit tenir sur disque')
  // Rétablissement du stockage : la reprise réussit et se relit sur disque comme dans /state.
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json()))
  assert.equal(resumed.json().paused, false)
  assert.notEqual(mod.__test.readState().executorPaused, true, 'la reprise doit être persistée')
  const state = await call('/session-superagent/state')
  assert.equal(state.json().modular.execution.paused, false)
})

// ---- #90 : la reprise déclenche elle-même les envois devenus éligibles ----
// Un ticket worker livré pendant la pause est mis en file (classify → deferred,
// claim l'exclut). resume-processing ne bascule que le drapeau : sans flush, aucun
// timer ne relance l'outbox et le message reste pending (attempts 0) tant qu'un
// POST /outbox explicite n'intervient pas. La reprise flush donc après persistance
// (#93) et rapporte le settled ; idempotent par construction, deux reprises
// successives ne dupliquent pas.

test('#90 : reprise sans flush explicite livre le message différé ; deux reprises successives ne dupliquent pas', async (t) => {
  const entry = { provider: 'fake', repo: 'o/worker-resume-flush', sessionId: agent.id, workdir: dir, executionMode: 'worker' }
  const prompts = []
  ctx.sessionController = { async resolveAgent() {
    return { agent: { status: 'idle', followup(message) { prompts.push(message.content[0].text) } } }
  } }
  t.after(() => { delete ctx.sessionController })

  // Départ : traitement suspendu ; le ticket worker arrive et son message est mis en file.
  const paused = await call('/session-superagent/tickets', 'POST', { action: 'pause-processing' })
  assert.equal(paused.status, 200)
  assert.equal(paused.json().paused, true)
  const queued = await mod.__test.deliverWorkerItem(ctx, entry, { number: 7, title: 'Pendant la pause', updated_at: '2026-12-11T00:00:00Z' }, 'message pendant la pause')
  assert.equal(queued.status, 'queued')
  const ticketId = 'ticket:fake:o/worker-resume-flush#7'
  const pending = mod.__test.readState().outbox.find((message) => message.ticketId === ticketId)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.attempts, 0)
  assert.deepEqual(prompts, [])

  // Reprise SANS appel /outbox : le flush de reprise doit livrer le message différé.
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json()))
  assert.equal(resumed.json().paused, false)
  assert.equal(resumed.json().flushed, 1, 'la reprise doit rapporter les envois settled')
  assert.deepEqual(prompts, ['message pendant la pause'])
  const delivered = mod.__test.readState().outbox.find((message) => message.ticketId === ticketId)
  assert.equal(delivered.status, 'sent')

  // Deux demandes de reprise successives : idempotentes, aucun doublon de message.
  const second = await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  assert.equal(second.status, 200, JSON.stringify(second.json()))
  assert.equal(second.json().flushed, 0)
  const third = await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  assert.equal(third.status, 200, JSON.stringify(third.json()))
  assert.equal(third.json().flushed, 0)
  assert.deepEqual(prompts, ['message pendant la pause'])
  const rows = mod.__test.readState().outbox.filter((message) => message.ticketId === ticketId)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].status, 'sent')
})

// ---- #89 : deux reprises du même ticket avec le MÊME eventId ----
// Le routage déduplique au niveau ticket (seenEvents → resumeCount inchangé),
// mais l'envoi worker était identifié par une horloge indépendante de
// body.eventId : deux requêtes identiques produisaient deux lignes outbox et
// deux prompts. L'id d'envoi dérive désormais de l'événement de reprise
// (eventId, ou resumeCount post-routage à défaut) : la reprise rejouée
// rapporte duplicate et retrouve le reçu existant sans relancer le worker ;
// un nouvel eventId (ou un resumeCount incrémenté) reste livrable — la
// reprise légitime n'est pas bloquée.

test('#89 : deux reprises avec le même eventId produisent un seul message ; un nouvel eventId reste livrable', async (t) => {
  const entry = { provider: 'fake', repo: 'o/worker-resume-dedup', sessionId: agent.id, workdir: dir, executionMode: 'worker' }
  const prompts = []
  ctx.sessionController = { async resolveAgent() {
    return { agent: { status: 'idle', cancel() {}, followup(message) { prompts.push(message.content[0].text) } } }
  } }
  t.after(() => { delete ctx.sessionController })

  // Départ : ticket worker livré normalement, puis arrêté par un humain.
  const initial = await mod.__test.deliverWorkerItem(ctx, entry, { number: 89, title: 'Resume dedup', updated_at: '2026-12-11T00:00:00Z' }, 'initial prompt')
  assert.equal(initial.ok, true, JSON.stringify(initial))
  assert.equal(initial.status, 'sent')
  const ticketId = 'ticket:fake:o/worker-resume-dedup#89'
  assert.deepEqual(prompts, ['initial prompt'])
  const stopped = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId })
  assert.equal(stopped.status, 200)

  // Deux requêtes de reprise IDENTIQUES (même eventId) : un seul message, un seul prompt.
  const first = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId, eventId: 'evt-89-same', body: 'resume one' })
  assert.equal(first.status, 200, JSON.stringify(first.json()))
  assert.equal(first.json().ok, true)
  const second = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId, eventId: 'evt-89-same', body: 'resume one' })
  assert.equal(second.status, 200, JSON.stringify(second.json()))
  assert.equal(second.json().ok, true)
  assert.equal(second.json().duplicate, true, 'la reprise rejouée doit rapporter duplicate plutôt qu un second envoi')
  assert.equal(second.json().receipt && second.json().receipt.id, first.json().receipt && first.json().receipt.id, 'la reprise rejouée doit retrouver le reçu du message existant')

  const state = mod.__test.readState()
  assert.equal(state.tickets[ticketId].resumeCount, 1, 'le routage ne compte qu une seule reprise pour le même eventId')
  const resumeRows = state.outbox.filter((message) => message.ticketId === ticketId && message.id.startsWith('resume:'))
  assert.equal(resumeRows.length, 1, 'deux requêtes identiques ne doivent produire qu un seul message de reprise')
  assert.equal(resumeRows[0].status, 'sent')
  assert.equal(prompts.length, 2, 'le worker ne doit être sollicité qu une seule fois pour la reprise rejouée')
  assert.match(prompts[1], /resume one/)

  // Reprise légitime : après un nouvel arrêt, un NOUVEL eventId doit être livré.
  const stopped2 = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId })
  assert.equal(stopped2.status, 200)
  const third = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId, eventId: 'evt-89-new', body: 'resume two' })
  assert.equal(third.status, 200, JSON.stringify(third.json()))
  assert.notEqual(third.json().duplicate, true, 'un nouvel eventId ne doit pas être traité comme un doublon')
  const state2 = mod.__test.readState()
  assert.equal(state2.tickets[ticketId].resumeCount, 2, 'une nouvelle reprise doit être comptée')
  const resumeRows2 = state2.outbox.filter((message) => message.ticketId === ticketId && message.id.startsWith('resume:'))
  assert.equal(resumeRows2.length, 2)
  assert.equal(resumeRows2.every((message) => message.status === 'sent'), true)
  assert.equal(prompts.length, 3)
  assert.match(prompts[2], /resume two/)
})

test('worker #110 : une affectation arrêtée ne confie jamais son prompt en file à son remplaçante', async (t) => {
  const entry = { provider: 'fake', repo: 'o/worker-generation', sessionId: agent.id, workdir: dir, executionMode: 'worker' }
  const item = { number: 1, title: 'Lifecycle', body: 'old issue body', updated_at: '2026-11-22T00:00:00Z' }
  const prompts = []
  const cancels = []
  ctx.sessionController = {
    async resolveAgent() {
      return { agent: {
        status: 'idle',
        followup(message) { prompts.push(message.content[0].text) },
        cancel(reason) { cancels.push(reason.reason) },
      } }
    },
  }
  t.after(() => { delete ctx.sessionController })

  await call('/session-superagent/tickets', 'POST', { action: 'pause-processing' })
  const queued = await mod.__test.deliverWorkerItem(ctx, entry, item, 'prompt for assignment A')
  assert.equal(queued.status, 'queued')
  const ticketId = 'ticket:fake:o/worker-generation#1'
  const assignmentA = mod.__test.readState().tickets[ticketId].assignmentId
  assert.deepEqual(prompts, [])

  const stopped = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId })
  assert.equal(stopped.status, 200)
  assert.deepEqual(cancels, ['human-stop'])
  await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId, body: 'prompt for assignment B' })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json()))
  assert.notEqual(resumed.json().assignment.id, assignmentA)
  assert.equal(resumed.json().assignment.sessionId, stopped.json().assignment.sessionId)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0], /prompt for assignment B/)
  const messages = mod.__test.readState().outbox.filter((message) => message.ticketId === ticketId)
  assert.deepEqual(messages.map((message) => [message.channel.assignmentId, message.status]), [
    [assignmentA, 'gone'],
    [resumed.json().assignment.id, 'sent'],
  ])
})

test('worker #110 : la pause du traitement préserve la même affectation et son message en attente', async (t) => {
  const { entry, ticket, assignment } = await recordTicket('o/worker-pause-only', 'worker')
  const prompts = []
  ctx.sessionController = { async resolveAgent() {
    return { agent: { status: 'idle', followup(message) { prompts.push(message.content[0].text) } } }
  } }
  t.after(() => { delete ctx.sessionController })

  await call('/session-superagent/tickets', 'POST', { action: 'pause-processing' })
  const queued = await mod.__test.deliverWorkerItem(ctx, entry, { number: 1, updated_at: '2026-11-23T00:00:00Z' }, 'pause only')
  assert.equal(queued.status, 'queued')
  const paused = await call('/session-superagent/outbox', 'POST', { ticketId: ticket.id })
  assert.equal(paused.json().sent, 0)
  assert.deepEqual(prompts, [])
  const pending = mod.__test.readState().outbox.find((message) => message.ticketId === ticket.id)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.attempts, 0)
  assert.equal(pending.channel.assignmentId, assignment.id)

  // #90 : la reprise livre elle-même le message différé ; le flush explicite
  // suivant reste idempotent (le message est déjà settled).
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json()))
  assert.equal(resumed.json().flushed, 1)
  assert.deepEqual(prompts, ['pause only'])
  const flushed = await call('/session-superagent/outbox', 'POST', { ticketId: ticket.id })
  assert.equal(flushed.json().sent, 0)
  assert.equal(mod.__test.readState().tickets[ticket.id].assignmentId, assignment.id)
})

test('worker #110 : les lignes héritées à génération ambiguë ne sont pas adoptées par un remplaçant', async (t) => {
  const { ticket, assignment } = await recordTicket('o/worker-legacy-generation', 'worker')
  const { ticket: firstTicket } = await recordTicket('o/worker-legacy-first', 'worker')
  const prompts = []
  ctx.sessionController = { async resolveAgent() {
    return { agent: { status: 'idle', cancel() {}, followup(message) { prompts.push(message.content[0].text) } } }
  } }
  t.after(() => { delete ctx.sessionController })

  // Simuler des lignes outbox écrites avant l’existence de assignmentId, y compris un retry en tête.
  const state = mod.__test.readState()
  const at = new Date().toISOString()
  const legacy = (ticketId, body) => ({
    id: 'legacy:' + ticketId, ticketId, channel: { type: 'worker' }, body,
    status: 'pending', attempts: 0, createdAt: at, updatedAt: at, nextAt: at,
  })
  const written = mod.__test.commitModularState(state.modularVersion, (disk) => ({
    ...disk, outbox: [...disk.outbox,
      legacy(firstTicket.id, 'unambiguous first assignment'),
      { ...legacy(ticket.id, 'ambiguous legacy prompt'), status: 'failed', attempts: 1, nextAt: '2099-01-01T00:00:00Z' },
    ],
  }))
  assert.equal(written.writeError, undefined)
  await call('/session-superagent/outbox', 'POST', { ticketId: firstTicket.id })
  const stopped = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId: ticket.id })
  assert.equal(stopped.status, 200)
  const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId: ticket.id, body: 'replacement prompt' })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json()))
  assert.notEqual(resumed.json().assignment.id, assignment.id)
  assert.equal(prompts.length, 2)
  assert.equal(prompts[0], 'unambiguous first assignment')
  assert.match(prompts[1], /replacement prompt/)
  const discarded = mod.__test.readState().outbox.find((message) => message.id === 'legacy:' + ticket.id)
  assert.equal(discarded.status, 'gone')
  assert.match(discarded.lastError, /Impossible de confirmer la destination de cet ancien message/)
})

for (const stop of [false, true]) {
  test(`worker #110 : pause ${stop ? 'avec remplaçante' : 'sans arrêt'} pendant la résolution d’un prompt réclamé`, async (t) => {
    const { entry, ticket, assignment } = await recordTicket('o/worker-in-flight-' + stop, 'worker')
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const prompts = []
    let resolves = 0
    ctx.sessionController = { async resolveAgent(sessionId) {
      assert.equal(sessionId, assignment.sessionId)
      if (++resolves === 2) { // start() résolu ; prompt() attend sa propre poignée hôte.
        entered.resolve()
        await release.promise
      }
      return { agent: { status: 'idle', cancel() {}, followup(message) { prompts.push(message.content[0].text) } } }
    } }
    t.after(() => { delete ctx.sessionController })

    const inFlight = mod.__test.deliverWorkerItem(ctx, entry, { number: 1, updated_at: '2026-11-23T00:00:00Z' }, 'claimed original prompt')
    // Échouer plutôt qu’attendre indéfiniment si l’hôte n’est jamais atteint.
    await Promise.race([entered.promise, inFlight.then(() => assert.fail('expected a claimed send'))])
    try {
      assert.equal(mod.__test.readState().outbox.find((message) => message.ticketId === ticket.id).status, 'sending')
      await call('/session-superagent/tickets', 'POST', { action: 'pause-processing' })
      if (stop) {
        const stopped = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId: ticket.id })
        assert.equal(stopped.status, 200)
        const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume', ticketId: ticket.id, body: 'claimed replacement prompt' })
        assert.equal(resumed.status, 202)
        assert.notEqual(resumed.json().assignment.id, assignment.id)
      }
    } finally {
      release.resolve()
      await inFlight
    }
    assert.deepEqual(prompts, [])
    assert.equal(mod.__test.readState().outbox.find((message) => message.ticketId === ticket.id).status, stop ? 'gone' : 'pending')
    // #90 : la reprise livre elle-même le message rendu eligible ; le flush
    // explicite suivant reste idempotent.
    const resumed = await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
    assert.equal(resumed.status, 200, JSON.stringify(resumed.json()))
    assert.equal(resumed.json().flushed, 1)
    const flushed = await call('/session-superagent/outbox', 'POST', { ticketId: ticket.id })
    assert.equal(flushed.json().sent, 0)
    assert.equal(prompts.length, 1)
    assert.match(prompts[0], stop ? /claimed replacement prompt/ : /^claimed original prompt$/)
  })
}

test('Le routage d’écriture modulaire refuse les requêtes cross-site', async () => {
  const res = await call('/session-superagent/outbox', 'POST', {}, 'https://evil.example')
  assert.equal(res.status, 403)
})

async function recordTicket(repo, executionMode, number = 1) {
  const entry = { provider: 'fake', repo, sessionId: agent.id, workdir: dir, executionMode }
  const { ticket, assignment } = await mod.__test.recordRuntimeDelivery(entry, {
    number, title: 'Lifecycle', updated_at: '2026-11-22T00:00:00Z',
  })
  return { entry, ticket, assignment }
}

function assertTicketState(ticket, status, reason = null) {
  const state = mod.__test.readState()
  assert.equal(state.tickets[ticket.id].status, status)
  assert.equal(state.tickets[ticket.id].endReason, reason)
  assert.equal(state.assignments[ticket.assignmentId].status, status)
  const subscription = state.subscriptions.subscriptions[ticket.threadKey]
  assert.equal(subscription.ticketStatus, status)
  assert.equal(subscription.endReason, reason)
  return state
}

async function ackBatchFixture(t, name, modes, dispatch) {
  const repo = 'o/ack-batch-' + name
  const id = repo + '#' + agent.id
  const tickets = []
  for (const [index, mode] of modes.entries()) {
    const { ticket } = await recordTicket(repo, mode, index + 1)
    tickets.push(ticket)
  }
  const entry = {
    id, repo, sessionId: agent.id, provider: 'fake', enabled: true, intervalSec: 60,
    createdAt: new Date().toISOString(), watermarkVersion: 2, round: 1,
    obs: Object.fromEntries(tickets.map((_, index) => {
      const number = index + 1
      const cursor = 'fixture:delivered:' + number
      return ['issue:' + number, { cursor, round: 1, delivered: { cursor, round: 1 } }]
    })),
    pending: Object.fromEntries(tickets.map((_, index) => [String(index + 1), { at: new Date().toISOString() }])),
  }
  const saved = mod.__test.writeState({ watchers: { [id]: entry } })
  assert.equal(saved.writeError, undefined)
  ackFixtures.set(repo, dispatch)
  t.after(() => ackFixtures.delete(repo))
  const ack = tools.find(tool => tool.name === 'watch_ack')
  return { id, tickets, run: async numbers => JSON.parse(await ack.execute({ repo, numbers, note: 'Bilan de recette', format: 'json' })) }
}

const ackRows = state => Array.isArray(state.outbox) ? state.outbox : state.outbox?.outbox || []

test('#96 : une erreur distante n’annule pas le premier acquittement ; la reprise cible le reste', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-10T12:00:00Z') })
  const sent = []
  let firstAtSecondSend
  let refuseSecond = true
  const { id, tickets, run } = await ackBatchFixture(t, 'remote-failure', ['inline', 'inline', 'inline'], ({ number }) => {
    sent.push(number)
    if (number === '2' && refuseSecond) {
      firstAtSecondSend = mod.__test.readState()
      return { ok: false, stage: 'label', error: 'HTTP 503' }
    }
    return { ok: true, cursor: 'fixture:handled:' + number }
  })
  const result = await run('1,2,3')
  assert.equal(result.ok, false)
  assert.deepEqual(result.acked, ['1'])
  assert.equal(result.failed.number, '2')
  assert.equal(result.failed.phase, 'label')
  assert.deepEqual(sent, ['1', '2'])
  assert.equal(firstAtSecondSend.tickets[tickets[0].id].status, 'ended', 'le premier ticket est clôturé avant le deuxième appel')
  assert.equal(firstAtSecondSend.watchers[id].obs['issue:1'].handled.cursor, 'fixture:handled:1')
  const partial = assertTicketState(tickets[0], 'ended', 'completed')
  assertTicketState(tickets[1], 'assigned')
  assertTicketState(tickets[2], 'assigned')
  const watcher = partial.watchers[id]
  assert.equal(watcher.acked['1'].note, 'Bilan de recette')
  assert.deepEqual(Object.keys(watcher.pending).sort(), ['2', '3'])
  assert.equal(watcher.obs['issue:2'].handled, null)
  assert.deepEqual(ackRows(partial).filter(row => tickets.some(ticket => ticket.id === row.ticketId)).map(row => row.status), ['sent', 'failed'])

  refuseSecond = false
  t.mock.timers.tick(6_000)
  const unresolved = ['1', '2', '3'].filter(number => !result.acked.includes(number))
  const resumed = await run(unresolved.join(','))
  assert.equal(resumed.ok, true, JSON.stringify(resumed))
  assert.deepEqual(resumed.acked, ['2', '3'])
  assert.deepEqual(sent, ['1', '2', '2', '3'], 'ne pas rejouer le succès déjà confirmé')
  const final = assertTicketState(tickets[2], 'ended', 'completed')
  assertTicketState(tickets[1], 'ended', 'completed')
  assert.deepEqual(final.tickets[tickets[0].id], partial.tickets[tickets[0].id])
  assert.deepEqual(final.watchers[id].obs['issue:1'], partial.watchers[id].obs['issue:1'])
  assert.deepEqual(final.watchers[id].lastAcked.numbers, ['2', '3'])
})

test('#96 : une clôture locale en échec ne masque pas un succès précédent', async (t) => {
  const sent = []
  const { id, tickets, run } = await ackBatchFixture(t, 'local-failure', ['inline', 'worker', 'inline'], ({ number }) => {
    sent.push(number)
    return { ok: true, cursor: 'fixture:handled:' + number }
  })
  let canCancel = false
  ctx.sessionController = {
    async resolveAgent() {
      return { agent: { cancel() { if (!canCancel) throw new Error('test : annulation refusée') } } }
    },
  }
  t.after(() => { delete ctx.sessionController })
  const result = await run('1,2,3')
  assert.equal(result.ok, false)
  assert.deepEqual(result.acked, ['1'])
  assert.equal(result.failed.number, '2')
  assert.equal(result.failed.phase, 'local')
  assert.deepEqual(sent, ['1', '2'])
  const partial = assertTicketState(tickets[0], 'ended', 'completed')
  assertTicketState(tickets[1], 'assigned')
  assertTicketState(tickets[2], 'assigned')
  assert.equal(partial.watchers[id].obs['issue:2'].handled, null)
  assert.ok(partial.watchers[id].pending['2'])
  const sentSecond = ackRows(partial).find(row => row.ticketId === tickets[1].id)
  assert.equal(sentSecond.status, 'sent', 'la forge a bien confirmé le deuxième envoi')

  canCancel = true
  const resumed = await run('2,3')
  assert.equal(resumed.ok, true, JSON.stringify(resumed))
  assert.deepEqual(resumed.acked, ['2', '3'])
  const final = assertTicketState(tickets[1], 'ended', 'completed')
  assert.deepEqual(ackRows(final).filter(row => row.ticketId === tickets[1].id), [sentSecond], 'le deuxième envoi confirmé est réutilisé')
  assert.deepEqual(final.watchers[id].obs['issue:1'], partial.watchers[id].obs['issue:1'])
  assert.deepEqual(sent, ['1', '2', '2', '3'], 'seuls la relecture du numéro 2 et le numéro 3 sont nécessaires')
})

for (const [assignedMode, watcherMode] of [['worker', 'inline'], ['inline', 'worker']]) {
  test(`ACK #112 : ${assignedMode} → ${watcherMode} suit l’affectation persistée`, async (t) => {
    const repo = 'o/ack-' + assignedMode
    const { entry, ticket, assignment } = await recordTicket(repo, assignedMode)
    const id = repo + '#' + agent.id
    const saved = mod.__test.writeState({ watchers: { [id]: { ...entry, id, enabled: true, intervalSec: 60, executionMode: watcherMode } } })
    assert.equal(saved.writeError, undefined)
    assert.equal(saved.watchers[id].executionMode, watcherMode)
    assert.equal(assignment.sessionId, assignedMode === 'worker' ? 'worker-' + ticket.id : agent.id)
    const resolves = []
    const cancels = []
    ctx.sessionController = {
      async resolveAgent(sessionId) {
        resolves.push(sessionId)
        if (assignedMode === 'inline') return { error: { code: 'session/not-found', message: 'no worker was created' } }
        return { agent: { cancel: (reason) => cancels.push(reason.reason) } }
      },
    }
    t.after(() => { delete ctx.sessionController })

    const ack = tools.find((tool) => tool.name === 'watch_ack')
    const result = JSON.parse(await ack.execute({ repo, number: 1, format: 'json' }))
    assert.deepEqual(resolves, assignedMode === 'worker' ? [assignment.sessionId] : [])
    assert.deepEqual(cancels, assignedMode === 'worker' ? ['completed'] : [])
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.deepEqual(result.acked, ['1'])
    assertTicketState(ticket, 'ended', 'completed')
  })
}

test('Stop #113 : réessayer un vrai conflit CAS n’annule le worker qu’une seule fois', async (t) => {
  const { ticket, assignment } = await recordTicket('o/cas-stop', 'worker')
  const version = mod.__test.readState().modularVersion
  const cancels = []
  ctx.sessionController = {
    async resolveAgent(sessionId) {
      assert.equal(sessionId, assignment.sessionId)
      return { agent: { cancel(reason) {
        cancels.push(reason.reason)
        if (cancels.length === 1) {
          // Committer un autre changement modulaire pendant que stop attend le port hôte.
          const written = mod.__test.commitModularState(version, (disk) => ({ ...disk, executorPaused: true }))
          assert.equal(written.modularVersion, version + 1)
          assert.equal(written.writeError, undefined)
        }
      } } }
    },
  }
  t.after(() => { delete ctx.sessionController })

  const stop = { action: 'stop', ticketId: ticket.id, eventId: 'stop-cas' }
  const result = await call('/session-superagent/tickets', 'POST', stop)
  assert.equal(result.status, 200, JSON.stringify(result.json()))
  assert.equal(result.json().ticket.status, 'ended')
  assert.equal(result.json().assignment.status, 'ended')
  const state = assertTicketState(ticket, 'ended', 'human-stop')
  assert.equal(state.modularVersion, version + 2)
  assert.equal(state.executorPaused, true)
  assert.deepEqual(cancels, ['human-stop'])

  const repeated = await call('/session-superagent/tickets', 'POST', stop)
  assert.equal(repeated.status, 200, JSON.stringify(repeated.json()))
  assert.deepEqual(cancels, ['human-stop'])
})

test('Stop #113 : une erreur d’annulation laisse l’affectation active et peut être réessayée', async (t) => {
  const { ticket } = await recordTicket('o/error-stop', 'worker')
  let cancels = 0
  ctx.sessionController = {
    async resolveAgent() {
      return { agent: { cancel() {
        cancels++
        if (cancels === 1) throw new Error('test worker cancellation failed')
      } } }
    },
  }
  t.after(() => { delete ctx.sessionController })

  const stop = { action: 'stop', ticketId: ticket.id }
  const failed = await call('/session-superagent/tickets', 'POST', stop)
  assert.equal(failed.status, 409)
  assert.equal(failed.json().error, 'test worker cancellation failed')
  assert.equal(cancels, 1)
  assertTicketState(ticket, 'assigned')

  const retried = await call('/session-superagent/tickets', 'POST', stop)
  assert.equal(retried.status, 200, JSON.stringify(retried.json()))
  assert.equal(cancels, 2)
  assertTicketState(ticket, 'ended', 'human-stop')
})

test('Stop #113 : signale un commit en échec au lieu d’affirmer que le ticket est terminé', async (t) => {
  const { ticket } = await recordTicket('o/write-error-stop', 'worker')
  const version = mod.__test.readState().modularVersion
  let cancels = 0
  ctx.sessionController = {
    async resolveAgent() { return { agent: { cancel() { cancels++ } } } },
  }
  t.after(() => { delete ctx.sessionController })

  const writeFile = fs.writeFileSync
  const stub = t.mock.method(fs, 'writeFileSync', (path, ...args) => {
    if (typeof path === 'string' && path.startsWith(join(dir, 'watchers.json.')) && path.endsWith('.tmp')) {
      throw new Error('test state write failed')
    }
    return writeFile(path, ...args)
  })
  syncBuiltinESMExports()
  t.after(() => { stub.mock.restore(); syncBuiltinESMExports() })

  const result = await call('/session-superagent/tickets', 'POST', { action: 'stop', ticketId: ticket.id })
  assert.equal(result.status, 409)
  assert.equal(result.json().error, 'test state write failed')
  assert.equal(cancels, 1)
  assert.equal(assertTicketState(ticket, 'assigned').modularVersion, version)
})

// ---- #91 : le flush de session récupère les baux expirés de SES tickets ----
// Un message `sending` laissé par un processus mort (bail expiré) ne peut être
// remis en `pending` que par recover() ; claim() bloque sur `sending`. Le flush
// scopé session appelait `recover: false` « pour ne pas toucher d'autres
// sessions » : le message n'était jamais récupéré → 200 {status:'waiting',
// sent:0, recoveredIds:[]}, alors que le flush global l'envoyait (sonde de
// triage : .triage/probe-91b.mjs). Correctif : recover suit désormais le
// filtre ticketId déjà passé à claim — seuls les baux expirés des tickets
// autorisés de la session sont récupérés. Un bail encore actif n'est jamais
// récupéré ; un ticket d'une autre session reste intact.

test('#91 : flush de session — bail expiré envoyé une seule fois, bail actif respecté, autre session intacte', async (t) => {
  // Ticket inline de la session + watcher ack, même montage que la sonde de triage.
  await mod.__test.recordRuntimeDelivery(
    { provider: 'fake', repo: 'o/lease-91', sessionId: agent.id, workdir: dir },
    { number: 91, key: 'issue:91', title: 'Lease', updated_at: '2026-12-11T00:00:00Z' },
  )
  const ticketId = 'ticket:fake:o/lease-91#91'
  const acks = []
  ackFixtures.set('o/lease-91', (request) => { acks.push(request); return { ok: true, cursor: 'fixture:lease-91' } })
  t.after(() => ackFixtures.delete('o/lease-91'))

  const now = new Date().toISOString()
  const expiredLease = new Date(Date.now() - 120_000).toISOString()
  const activeLease = new Date(Date.now() + 600_000).toISOString()
  const ackChannel = (watcherId, repo, number) => ({ type: 'ack', watcherId, watcherCreatedAt: now, repo, number, kind: 'issue', label: 'triage' })
  const saved = mod.__test.writeState({ watchers: {
    'w91': { id: 'w91', repo: 'o/lease-91', provider: 'fake', sessionId: agent.id, enabled: true, createdAt: now },
    'w91-other': { id: 'w91-other', repo: 'o/lease-91-other', provider: 'fake', sessionId: 'session-b', enabled: true, createdAt: now },
  } })
  assert.equal(saved.writeError, undefined)
  const version = mod.__test.readState().modularVersion
  const written = mod.__test.commitModularState(version, (disk) => ({
    ...disk,
    outbox: [...ackRows(disk),
      // Tête de file du ticket : bail expiré laissé par un processus mort.
      { id: 'lease-expired-1', ticketId, channel: ackChannel('w91', 'o/lease-91', '91'), body: 'note ack', status: 'sending', attempts: 1, nextAt: now, createdAt: now, updatedAt: now, leaseUntil: expiredLease, ownerId: 'owner-mort' },
      // Même ticket : bail encore actif — ne doit surtout pas être récupéré.
      { id: 'lease-active-1', ticketId, channel: ackChannel('w91', 'o/lease-91', '91'), body: 'note active', status: 'sending', attempts: 1, nextAt: now, createdAt: now, updatedAt: now, leaseUntil: activeLease, ownerId: 'owner-vivant' },
      // Ticket d'une AUTRE session : le flush de session-a ne doit pas le toucher.
      { id: 'lease-other-1', ticketId: 'ticket:fake:o/lease-91-other#1', channel: ackChannel('w91-other', 'o/lease-91-other', '1'), body: 'note autre session', status: 'sending', attempts: 1, nextAt: now, createdAt: now, updatedAt: now, leaseUntil: expiredLease, ownerId: 'owner-b' },
    ],
  }))
  assert.equal(written.writeError, undefined)

  const flushed = await call('/session-superagent/outbox?sessionId=' + agent.id, 'POST', {})
  assert.equal(flushed.status, 200, JSON.stringify(flushed.json()))
  const report = flushed.json()
  assert.equal(report.sent, 1, 'le bail expiré doit être envoyé une seule fois')
  assert.deepEqual(report.recoveredIds, ['lease-expired-1'], 'seul le bail expiré de la session est récupéré')
  assert.equal(report.failed, 0)
  assert.deepEqual(acks.map((request) => request.number), ['91'], 'un seul acquittement externe, sur le message au bail expiré')

  const rows = Object.fromEntries(ackRows(mod.__test.readState()).map((row) => [row.id, row]))
  assert.equal(rows['lease-expired-1'].status, 'sent')
  assert.equal(rows['lease-expired-1'].attempts, 2, 'la récupération ne doit pas pseudo-incrémenter les tentatives')
  assert.equal(rows['lease-expired-1'].leaseUntil, null)
  // Bail encore actif : intact (statut, propriétaire, échéance, tentatives).
  assert.equal(rows['lease-active-1'].status, 'sending')
  assert.equal(rows['lease-active-1'].ownerId, 'owner-vivant')
  assert.equal(rows['lease-active-1'].leaseUntil, activeLease)
  assert.equal(rows['lease-active-1'].attempts, 1)
  // Autre session : inchangé par le flush de session-a.
  assert.equal(rows['lease-other-1'].status, 'sending')
  assert.equal(rows['lease-other-1'].ownerId, 'owner-b')
  assert.equal(rows['lease-other-1'].leaseUntil, expiredLease)
  assert.equal(rows['lease-other-1'].attempts, 1)
})

// Issue 147 : /state sert le titre de la forge sur chaque ticket — masqué si le titre
// contient un secret reconnu — et le rafraîchit quand la forge change le titre.
test('Issue 147 : /state sert le titre de la forge (masqué) et le rafraîchit', async () => {
  await mod.__test.recordRuntimeDelivery(
    { provider: 'github', repo: 'o/title', sessionId: 'session-a', workdir: '/tmp/work' },
    { number: 5, key: 'issue:5', title: 'Titre avec jeton ghp_abcdefghijklmnopqrstuvwxyz0123456789', updated_at: '2026-12-11T00:00:00Z' },
  )
  const first = await call('/session-superagent/state')
  const record = first.json().modular.records.records.find((row) => row.id === 'ticket:github:o/title#5')
  assert.ok(record, 'le ticket doit être présent dans la projection')
  assert.ok(!record.title.includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'), 'le jeton doit être masqué')
  assert.ok(record.title.includes('Titre avec jeton'))
  assert.ok(record.title.includes('***'))

  // Le titre change sur la forge → la projection sert le nouveau titre.
  await mod.__test.recordRuntimeDelivery(
    { provider: 'github', repo: 'o/title', sessionId: 'session-a', workdir: '/tmp/work' },
    { number: 5, key: 'issue:5', title: 'Titre corrigé sur la forge', updated_at: '2026-12-11T01:00:00Z' },
  )
  const second = await call('/session-superagent/state')
  const refreshed = second.json().modular.records.records.find((row) => row.id === 'ticket:github:o/title#5')
  assert.equal(refreshed.title, 'Titre corrigé sur la forge')
})
