import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { deliver } from '../lib/rooms/watermark-state.js'
import { tempDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('outbox-sessions-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
const mod = await import('../lib/index.js')
const contract = JSON.parse(readFileSync(new URL('./fixtures/contract-stability.json', import.meta.url))).modular_records
const { readState, writeState, commitModularState } = mod.__test
const at = '2026-01-02T03:04:05.000Z'
const repo = 'acme/demo'
const watcherId = session => 'fake:' + repo + '#' + session
const ticket = number => 'ticket:fake:' + repo + '#' + number

function row(sessionId, number, patch = {}) {
  return {
    id: sessionId + '-' + number, ticketId: ticket(number),
    channel: { type: 'ack', provider: 'fake', repo, sessionId, watcherId: watcherId(sessionId),
      watcherCreatedAt: at, number: String(number), label: sessionId + '-' + number, kind: 'issue', comment: false },
    body: '', status: 'pending', attempts: 0, createdAt: at, updatedAt: at, nextAt: at, ...patch,
  }
}

function fixture(outbox, behavior = {}) {
  process.env.DSH_SUPERAGENT_STATE = tempDir('outbox-cible-')
  const routes = new Map()
  const tools = {}
  const sends = []
  const provider = {
    name: 'fake', capabilities: () => ['issues', 'ack'], list: async () => ({ ok: true, items: [] }),
    keyOf: item => String(item.number), cursorOf: () => 'h:fake', compareCursor: (a, b) => a === b,
    async acknowledge({ label }) {
      sends.push(label)
      await behavior.block?.(label)
      if (behavior.fail) return { ok: false, error: "Échec transitoire" }
      return { ok: true, cursor: 'h:fake' }
    },
  }
  const workers = []
  const stops = []
  const prompts = []
  const ctx = {
    sessionController: { async resolveAgent(id) {
      workers.push(id)
      await behavior.onResolve?.()
      return { agent: {
        id, status: 'idle', followup(message) { prompts.push(message.id) }, cancel: ({ reason }) => stops.push(reason),
      } }
    } },
    tools: { register(tool) { tools[tool.name] = tool } },
    webServer: { register(route) { routes.set(route.path, route.handler); return () => {} } },
    agents: { currentInitiator: () => ({ id: 'alice' }), get: () => null },
    get: () => null, effect: fn => fn(), inject() {}, on() {},
  }
  mod.apply(ctx, { locale: 'fr', providers: [provider] })
  const watchers = Object.fromEntries((behavior.sessions || ['alice', 'bob']).map(sessionId => {
    const id = watcherId(sessionId)
    return [id, { id, provider: 'fake', repo, sessionId, enabled: true, createdAt: at, executionMode: behavior.modes?.[sessionId] || 'inline' }]
  }))
  writeState({ watchers })
  const saved = commitModularState(0, disk => ({ ...disk, outbox }))
  assert.ok(!saved.writeError)
  async function flush(body, path = 'outbox', expected = 200) {
    const request = new EventEmitter()
    request.method = 'POST'
    request.url = '/session-superagent/' + path
    request.headers = {}
    const response = { statusCode: 0, setHeader() {}, end(chunk) { this.body = JSON.parse(chunk) } }
    const waiting = routes.get(request.url)(request, response)
    request.emit('data', Buffer.from(JSON.stringify(body)))
    request.emit('end')
    await waiting
    assert.equal(response.statusCode, expected, JSON.stringify(response.body))
    if (response.body.assignment) {
      assert.deepEqual(Object.keys(response.body.assignment).sort(), Object.keys(contract.assignment).sort())
    }
    return response.body
  }
  const foreign = () => readState().outbox.filter(message => message.channel.sessionId === 'bob')
  return { sends, flush, foreign, tools, workers, stops, ctx, prompts }
}

function edit(fields) {
  const id = watcherId('alice')
  const old = readState().watchers[id]
  const saved = writeState({ watchers: { [id]: { ...old, ...fields } } })
  assert.ok(!saved.writeError)
}

function due() {
  const saved = commitModularState(readState().modularVersion, disk => ({
    ...disk,
    outbox: disk.outbox.map(message => ({ ...message, nextAt: at })),
  }))
  assert.ok(!saved.writeError)
}

const ack = async h => JSON.parse(await h.tools.watch_ack.execute({ repo, number: 7, label: 'alice-7', format: 'json' }))
async function stop(h, remove = false) {
  const result = JSON.parse(await h.tools.watch_stop.execute({ repo: watcherId('alice'), format: 'json', delete: remove }))
  assert.equal(result.ok, true, JSON.stringify(result))
}

test('Une pause par watch_stop interdit tout nouvel envoi et n’inscrit aucune demande', async () => {
  const h = fixture([])
  await stop(h)
  assert.equal(readState().watchers[watcherId('alice')].enabled, false)
  assert.equal((await ack(h)).ok, false)
  assert.equal(readState().outbox.length, 0)
  assert.deepEqual(h.sends, [])
})

for (const reason of ['supprimée', 'remplacée', 'projet modifié']) {
  test('Une cible obsolète est volontairement écartée · ' + reason, async () => {
    const message = row('alice', 7)
    message.channel.projectId = 11
    const h = fixture([message])
    edit({ projectId: 11 })
    if (reason === 'supprimée') await stop(h, true)
    if (reason === 'remplacée') edit({ createdAt: '2026-03-04T00:00:00.000Z' })
    if (reason === 'projet modifié') edit({ projectId: 12 })
    await h.flush({ ticketId: ticket(7) })
    assert.deepEqual(h.sends, [])
    assert.equal(readState().outbox[0].status, 'gone')
  })
}

test('Un bail expiré sur cible valide autorise une nouvelle tentative', async () => {
  const h = fixture([row('alice', 7, { status: 'sending', ownerId: 'ancien', attempts: 1, leaseUntil: at })])
  const report = await h.flush({ sessionId: 'alice', ticketId: ticket(7) })
  assert.deepEqual(h.sends, ['alice-7'])
  assert.deepEqual(report.recoveredIds, ['alice-7'])
  assert.equal(readState().outbox[0].status, 'sent')
  assert.equal(readState().outbox[0].attempts, 2)
})

for (const flushDuringPause of [false, true]) {
  test('Une demande explicite identique peut réussir après reprise · relance en pause ' + flushDuringPause, async () => {
    const behavior = { fail: true }
    const h = fixture([], behavior)
    assert.equal((await ack(h)).ok, false)
    const old = readState().outbox[0]
    assert.equal(old.status, 'failed')
    await stop(h)
    due()
    behavior.fail = false
    if (flushDuringPause) await h.flush({ sessionId: 'alice', ticketId: ticket(7) })
    assert.deepEqual(h.sends, ['alice-7'])
    edit({ enabled: true })
    const answer = await ack(h)
    const status = readState().outbox[0].status
    assert.equal(answer.ok, true, JSON.stringify({ answer, status, sends: h.sends }))
    assert.deepEqual(h.sends, ['alice-7', 'alice-7'])
    assert.equal(status, 'sent')
  })
}

for (const single of [true, false]) {
  for (const foreignFirst of [true, false]) {
    const scope = single ? 'un seul ticket' : 'tous les tickets'
    const order = foreignFirst ? 'Bob en premier' : 'Alice en premier'
    test('Envoi limité à Alice sur le même ticket que Bob · ' + scope + ' · ' + order, async () => {
      const pair = [row('alice', 7), row('bob', 7)]
      if (foreignFirst) pair.reverse()
      const h = fixture([...pair, row('alice', 8), row('bob', 9)])
      const before = h.foreign()
      const report = await h.flush({ sessionId: 'alice', ...(single ? { ticketId: ticket(7) } : {}) })
      const expected = single ? ['alice-7'] : ['alice-7', 'alice-8']
      assert.deepEqual(h.sends, expected)
      assert.deepEqual(h.foreign(), before)
      assert.deepEqual(report.results.map(result => result.id), expected)
      assert.equal(report.sent, expected.length)
      assert.deepEqual(report.recoveredIds, [])
      assert.deepEqual(report.state.outbox.map(message => message.id), ['alice-7', 'alice-8'])
      assert.equal(readState().outbox.find(item => item.id === 'alice-8').status, single ? 'pending' : 'sent')
    })
  }
}

test('La session ne récupère pas le bail expiré d’une autre session sur le même ticket', async () => {
  const h = fixture([row('bob', 7, { status: 'sending', ownerId: 'autre', attempts: 1, leaseUntil: at }), row('alice', 7)])
  const before = h.foreign()
  const report = await h.flush({ sessionId: 'alice', ticketId: ticket(7) })
  assert.deepEqual(report.recoveredIds, [])
  assert.deepEqual(h.foreign(), before)
  assert.deepEqual(h.sends, ['alice-7'])
})

test('Un acquittement explicite ne relance pas celui d’une autre session sur le même ticket', async () => {
  const h = fixture([row('bob', 7)])
  const before = h.foreign()
  const answer = JSON.parse(await h.tools.watch_ack.execute({ repo, number: 7, label: 'alice-7', format: 'json' }))
  assert.equal(answer.ok, true, JSON.stringify(answer))
  assert.deepEqual(h.sends, ['alice-7'])
  assert.deepEqual(h.foreign(), before)
})

test('L’envoi global explicite conserve les deux destinataires sur le ticket partagé', async () => {
  const h = fixture([row('alice', 7), row('bob', 7)])
  const report = await h.flush({ ticketId: ticket(7) })
  assert.deepEqual(h.sends, ['alice-7', 'bob-7'])
  assert.equal(report.sent, 2)
})

test('Deux relances simultanées du même ticket renvoient uniquement le reçu de leur session', async () => {
  let release, started
  const pending = new Promise(resolve => { release = resolve })
  const begun = new Promise(resolve => { started = resolve })
  const h = fixture([row('alice', 7), row('bob', 7)], { block: async label => {
    if (label === 'alice-7') { started(); await pending }
  } })
  const a = h.flush({ sessionId: 'alice', ticketId: ticket(7) })
  await begun
  const b = h.flush({ sessionId: 'bob', ticketId: ticket(7) })
  await new Promise(resolve => setImmediate(resolve))
  release()
  const [ra, rb] = await Promise.all([a, b])
  assert.deepEqual(h.sends, ['alice-7', 'bob-7'])
  assert.deepEqual(ra.results.map(m => m.id), ['alice-7'])
  assert.deepEqual(rb.results.map(m => m.id), ['bob-7'])
  assert.equal(ra.sent, 1)
  assert.equal(rb.sent, 1)
})

test('Un échec de Bob avec reprise différée ne retarde pas le message d’Alice sur le même ticket', async () => {
  const h = fixture([row('bob', 7, { status: 'failed', attempts: 1, nextAt: '2099-01-01T00:00:00.000Z' }), row('alice', 7)])
  const before = h.foreign()
  const report = await h.flush({ sessionId: 'alice', ticketId: ticket(7) })
  assert.deepEqual(h.sends, ['alice-7'])
  assert.deepEqual(h.foreign(), before)
  assert.deepEqual(report.results.map(m => m.id), ['alice-7'])
  assert.equal(report.sent, 1)
  assert.equal(report.nextAt, null)
})

for (const owner of ['alice', 'bob']) {
  test('Un acquittement explicite par Alice et le ticket de ' + owner, async () => {
    const h = fixture([])
    const watcher = readState().watchers[watcherId(owner)]
    const routed = await mod.__test.recordRuntimeDelivery(watcher, { number: 7, key: 'ticket-7', title: 'Accès' })
    assert.equal(routed.ticket.id, ticket(7))
    const before = readState()
    const previous = before.tickets[ticket(7)]
    assert.equal(previous.ownerSessionId, owner)
    assert.notEqual(previous.status, 'ended')
    const answer = JSON.parse(await h.tools.watch_ack.execute({ repo, number: 7, label: 'alice-7', format: 'json' }))
    const after = readState()
    const next = after.tickets[ticket(7)]
    if (owner === 'alice') {
      assert.equal(answer.ok, true)
      assert.equal(next.status, 'ended')
      assert.deepEqual(h.sends, ['alice-7'])
    } else {
      assert.deepEqual(next, previous)
      assert.deepEqual(after.assignments, before.assignments)
      assert.deepEqual(after.subscriptions, before.subscriptions)
    }
  })
}

for (const [owner, sessions] of [
  ['alice', { alice: 'worker' }],
  ['alice', { alice: 'inline' }],
  ['bob', { alice: 'inline', bob: 'worker' }],
  ['bob', { alice: 'worker', bob: 'worker' }],
]) {
  const title = 'Affectation worker de ' + owner + ' avec les veilles ' + JSON.stringify(sessions)
  test(title, async () => {
    const h = fixture([], { modes: sessions })
    const watcher = { ...readState().watchers[watcherId(owner)], executionMode: 'worker' }
    const { ticket: target, assignment } = await mod.__test.recordRuntimeDelivery(watcher, { number: 7, key: 'ticket-7', title: 'Accès' })
    assert.equal(target.id, ticket(7))
    assert.equal(assignment.sessionId, 'worker-' + ticket(7))
    const before = readState()
    const answer = JSON.parse(await h.tools.watch_ack.execute({ repo, number: 7, label: 'alice-7', format: 'json' }))
    const after = readState()
    if (owner === 'alice') {
      assert.equal(answer.ok, true)
      assert.deepEqual(h.workers, [assignment.sessionId])
      assert.deepEqual(h.stops, ['completed'])
      assert.equal(after.tickets[target.id].status, 'ended')
    } else {
      assert.deepEqual(h.stops, [])
      assert.deepEqual(h.workers, [])
      assert.deepEqual(after.tickets, before.tickets)
      assert.deepEqual(after.assignments, before.assignments)
      assert.deepEqual(after.subscriptions, before.subscriptions)
    }
  })
}

test('Livraisons à Bob puis Alice sur le même ticket actif · la session affectée doit rester seule à le terminer', async () => {
  const h = fixture([])
  for (const session of ['bob', 'alice']) {
    const watcher = readState().watchers[watcherId(session)]
    await mod.__test.recordRuntimeDelivery(watcher, { number: 7, key: 'ticket-7-' + session, title: 'Accès' })
  }
  const before = readState()
  const target = before.tickets[ticket(7)]
  assert.equal(target.ownerSessionId, 'bob')
  assert.equal(before.assignments[target.assignmentId].sessionId, 'bob')
  assert.equal(target.status, 'assigned')
  await h.tools.watch_ack.execute({ repo, number: 7, label: 'alice-7', format: 'json' })
  const after = readState()
  assert.deepEqual(after.tickets, before.tickets)
  assert.deepEqual(after.assignments, before.assignments)
  assert.deepEqual(after.subscriptions, before.subscriptions)
})

test('Un réveil en session directe ne réaffecte pas le travail en cours dans une autre session', async () => {
  const h = fixture([], { modes: { bob: 'worker' } })
  const watchers = readState().watchers
  const deliver = id => mod.__test.recordRuntimeDelivery(watchers[watcherId(id)], {
    number: 7, key: 'ticket-' + id, title: 'Titre de ' + id, lastComment: { login: id, text: id },
  }, { sessionController: { resolveAgent: async () => ({ agent: { cancel: () => h.stops.push('arrêt') } }) } })
  await deliver('bob')
  const before = readState()
  await deliver('alice')
  assert.deepEqual(h.stops, [])
  assert.deepEqual(readState().tickets, before.tickets)
  assert.deepEqual(readState().assignments, before.assignments)
  assert.deepEqual(readState().subscriptions, before.subscriptions)
})

for (const kind of ['deliver', 'resume']) {
  for (const foreignPending of [false, true]) {
    test('Le worker d’Alice évolue sans toucher à la demande de Bob · ' + kind + ' · présence d’une demande différée de Bob ' + foreignPending, async () => {
      const queued = row('bob', 7, { status: 'failed', attempts: 1, nextAt: '2099-01-01T00:00:00Z' })
      const h = fixture(foreignPending ? [queued] : [], { modes: { alice: 'worker' } })
      const entry = readState().watchers[watcherId('alice')]
      const item = { number: 7, key: 'ticket-7', title: 'Accès' }
      const before = h.foreign()
      if (kind === 'deliver') {
        const outcome = await mod.__test.deliverWorkerItem(h.ctx, entry, item, 'Essai')
        assert.equal(outcome.ok, true, JSON.stringify(outcome))
      } else {
        const ticketId = ticket(7)
        await mod.__test.recordRuntimeDelivery(entry, item, h.ctx)
        await h.flush({ sessionId: 'alice', ticketId, action: 'stop' }, 'tickets')
        await h.flush({ sessionId: 'alice', ticketId, action: 'resume', eventId: 'reprise-7' }, 'tickets')
      }
      assert.equal(h.prompts.length, 1)
      assert.deepEqual(h.foreign(), before)
    })
  }
}

test('Le rapport de reprise refusée d’Alice ne dévoile aucun message de Bob même sur un autre ticket', async () => {
  const marker = 'contenu privé fictif de Bob'
  const h = fixture([row('bob', 9, { body: marker })], { modes: { alice: 'worker' } })
  const ticketId = ticket(7)
  const entry = readState().watchers[watcherId('alice')]
  const before = h.foreign()
  await mod.__test.recordRuntimeDelivery(entry, { number: 7, key: 'ticket-7', title: 'Accès' }, h.ctx)
  await h.flush({ sessionId: 'alice', ticketId, action: 'stop' }, 'tickets')
  h.ctx.sessionController = { async resolveAgent(id) { return { agent: { id, status: 'running' } } } }
  const response = await h.flush({ sessionId: 'alice', ticketId, action: 'resume', eventId: 'reprise-7' }, 'tickets', 409)
  assert.deepEqual(h.foreign(), before)
  assert.ok(response.error)
  assert.deepEqual(Object.keys(response), Object.keys(contract.workerResumeFailure))
  assert.equal(JSON.stringify(response).includes(marker), false)
  assert.equal(JSON.stringify(response).includes('bob-9'), false)
})

test('La reprise du traitement des sessions dédiées ne vaut pas accord pour acquitter sur la forge', async () => {
  const h = fixture([row('bob', 7)])
  const before = h.foreign()
  await h.flush({ action: 'pause-processing' }, 'tickets')
  await h.flush({ action: 'resume-processing' }, 'tickets')
  assert.deepEqual(h.sends, [])
  assert.deepEqual(h.foreign(), before)
})

test('Un échec de la même session laisse ses messages suivants en attente dans leur ordre initial', async () => {
  const nextAt = '2099-01-01T00:00:00.000Z'
  const h = fixture([row('alice', 7, { id: 'premier', status: 'failed', attempts: 1, nextAt }), row('alice', 7)])
  const report = await h.flush({ sessionId: 'alice' })
  assert.equal(report.nextAt, nextAt)
  assert.deepEqual(report.results, [])
  assert.deepEqual(h.sends, [])
})

test('Une ancienne affectation sans origine et deux sessions possibles restent hors de portée', async () => {
  const h = fixture([], { modes: { bob: 'worker' } })
  const watcher = readState().watchers[watcherId('bob')]
  const { ticket: target, assignment } = await mod.__test.recordRuntimeDelivery(watcher, { number: 7, key: 'ticket-7' })
  assert.equal(assignment.originSessionId, 'bob')
  const { originSessionId, ...legacy } = assignment
  const saved = commitModularState(readState().modularVersion, disk => ({
    ...disk, assignments: { ...disk.assignments, [assignment.id]: legacy },
  }))
  assert.ok(!saved.writeError)
  assert.equal((await ack(h)).ok, true)
  assert.deepEqual(h.stops, [])
  assert.deepEqual(readState().tickets[target.id], target)
})

for (const laterWatcher of [false, true]) {
  test('Une ancienne affectation ne peut être reprise que par la veille antérieure du projet · veille plus récente ' + laterWatcher, async () => {
    const h = fixture([], { sessions: ['alice'], modes: { alice: 'worker' } })
    const watcher = readState().watchers[watcherId('alice')]
    const { ticket: target, assignment } = await mod.__test.recordRuntimeDelivery(watcher, { number: 7, key: 'ticket-7' })
    const { originSessionId, ...legacy } = assignment
    const saved = commitModularState(readState().modularVersion, disk => ({
      ...disk, assignments: { ...disk.assignments, [assignment.id]: legacy },
    }))
    assert.ok(!saved.writeError)
    if (laterWatcher) edit({ createdAt: new Date(Date.parse(target.createdAt) + 1).toISOString() })
    const request = { ticketId: target.id, sessionId: 'alice' }
    await h.flush({ ...request, action: 'stop' }, 'tickets', laterWatcher ? 403 : 200)
    if (laterWatcher) {
      assert.deepEqual(h.stops, [])
      assert.deepEqual(readState().tickets[target.id], target)
    } else {
      await h.flush({ ...request, action: 'resume' }, 'tickets')
      const current = readState()
      assert.equal(current.assignments[current.tickets[target.id].assignmentId].originSessionId, 'alice')
    }
  })
}

for (const stage of ['aucun', 'forge', 'agent']) {
  test('L’acquittement ne doit jamais arrêter la nouvelle affectation · remplacement pendant ' + stage, async () => {
    let release, started
    const blocked = new Promise(resolve => { release = resolve })
    const waiting = new Promise(resolve => { started = resolve })
    const behavior = { sessions: ['alice'], modes: { alice: 'worker' } }
    const pause = async () => {
      behavior.onResolve = undefined
      started()
      await blocked
    }
    if (stage === 'agent') behavior.onResolve = pause
    else behavior.block = pause
    const h = fixture([], behavior)
    const watcher = readState().watchers[watcherId('alice')]
    const { ticket: target, assignment } = await mod.__test.recordRuntimeDelivery(watcher, { number: 7, key: 'ticket-7' })
    const request = { ticketId: target.id, sessionId: 'alice' }
    const sending = ack(h)
    await waiting
    if (stage !== 'aucun') {
      await h.flush({ action: 'pause-processing', scope: 'global' }, 'tickets')
      await h.flush({ ...request, action: 'stop' }, 'tickets')
      await h.flush({ ...request, action: 'resume' }, 'tickets', 202)
      assert.notEqual(readState().tickets[target.id].assignmentId, assignment.id)
      assert.deepEqual(h.stops, ['human-stop'])
    }
    const before = readState()
    release()
    const result = await sending
    if (stage === 'aucun') {
      assert.equal(result.ok, true)
      assert.deepEqual(h.stops, ['completed'])
      assert.equal(readState().tickets[target.id].status, 'ended')
    } else {
      assert.equal(result.ok, false)
      assert.deepEqual(readState().assignments, before.assignments)
      assert.deepEqual(readState().tickets, before.tickets)
      assert.deepEqual(h.stops, ['human-stop'])
      await h.flush({ action: 'resume-processing', scope: 'global' }, 'tickets')
      assert.equal(h.prompts.length, 1)
    }
  })
}

for (const delivered of [true, false]) {
  test('Seule une nouvelle livraison peut acquitter la nouvelle affectation · livraison initiale ' + delivered, async () => {
    const h = fixture([], { sessions: ['alice'], modes: { alice: 'worker' } })
    const id = watcherId('alice')
    const mark = cursor => {
      const current = readState().watchers[id]
      const saved = writeState({ watchers: { [id]: deliver(current, 'issue:7', cursor) } })
      assert.ok(!saved.writeError)
    }
    const { ticket: target, assignment } = await mod.__test.recordRuntimeDelivery(readState().watchers[id], { number: 7, key: 'ticket-7' })
    if (delivered) mark('version-1')
    assert.equal((await ack(h)).ok, true)
    assert.equal((await ack(h)).ok, true)
    assert.deepEqual(h.stops, ['completed'])
    await h.flush({ ticketId: target.id, action: 'resume', sessionId: 'alice' }, 'tickets')
    const next = readState().tickets[target.id]
    assert.notEqual(next.assignmentId, assignment.id)
    const old = await ack(h)
    assert.equal(old.ok, false)
    assert.equal(old.failed.phase, 'local')
    assert.deepEqual(readState().tickets[target.id], next)
    assert.equal(h.sends.length, 1)
    mark('version-2')
    assert.equal((await ack(h)).ok, true)
    assert.equal(h.sends.length, 2)
    assert.deepEqual(h.stops, ['completed', 'completed'])
    assert.equal(readState().tickets[target.id].status, 'ended')
  })
}
