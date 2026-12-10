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
  acknowledge: async ({ number }) => ({ ok: true, cursor: 'fake:' + number }),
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

test('模块化路由：Ticket stop/resume 与 /state 投影真实连通', async () => {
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

test('模块化路由：draft 保存/清空与 Outbox 空队列 flush', async () => {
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

test('watch_start 显式 executionMode=worker 才创建 worker 守，默认仍 inline', async () => {
  const start = tools.find((tool) => tool.name === 'watch_start')
  await start.execute({ repo: 'o/worker', executionMode: 'worker' })
  await start.execute({ repo: 'o/inline' })
  const state = mod.__test.readState()
  assert.equal(state.watchers['o/worker#session-a'].executionMode, 'worker')
  assert.equal(state.watchers['o/inline#session-a'].executionMode, 'inline')
  const invalid = JSON.parse(await start.execute({ repo: 'o/invalid', executionMode: 'team', format: 'json' }))
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /inline or worker/)
})

test('draft 旧 revision 409，成功保存推进 revision 且不被旧标签页覆盖', async () => {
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

test('inline resume 会话缺失返回 409，Ticket 保持 ended 可重试', async () => {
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
    assert.match(resumed.json().error, /session is missing/)
    const ticket = mod.__test.readState().tickets['ticket:github:o/r#99']
    assert.equal(ticket.status, 'ended')
    assert.equal(ticket.resumeCount, 0)
  } finally {
    ctx.agents.get = originalGet
  }
})

test('inline resume busy 后 queued 不回滚，空闲后真实投递且不重复', async () => {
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

test('worker pause/resume-processing 持久化并反映到 /state', async () => {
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

test('worker #110: a stopped assignment never hands its queued prompt to its replacement', async (t) => {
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

test('worker #110: processing pause preserves the same assignment and its pending message', async (t) => {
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

  await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
  const flushed = await call('/session-superagent/outbox', 'POST', { ticketId: ticket.id })
  assert.equal(flushed.json().sent, 1)
  assert.deepEqual(prompts, ['pause only'])
  assert.equal(mod.__test.readState().tickets[ticket.id].assignmentId, assignment.id)
})

test('worker #110: legacy rows with an ambiguous generation are not adopted by a replacement', async (t) => {
  const { ticket, assignment } = await recordTicket('o/worker-legacy-generation', 'worker')
  const { ticket: firstTicket } = await recordTicket('o/worker-legacy-first', 'worker')
  const prompts = []
  ctx.sessionController = { async resolveAgent() {
    return { agent: { status: 'idle', cancel() {}, followup(message) { prompts.push(message.content[0].text) } } }
  } }
  t.after(() => { delete ctx.sessionController })

  // Simulate outbox rows written before assignmentId existed, including a retry at the head.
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
  assert.match(discarded.lastError, /no provable assignment/)
})

for (const stop of [false, true]) {
  test(`worker #110: pause ${stop ? 'with a replacement' : 'without a stop'} while resolving a claimed prompt`, async (t) => {
    const { entry, ticket, assignment } = await recordTicket('o/worker-in-flight-' + stop, 'worker')
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const prompts = []
    let resolves = 0
    ctx.sessionController = { async resolveAgent(sessionId) {
      assert.equal(sessionId, assignment.sessionId)
      if (++resolves === 2) { // start() resolved; prompt() is awaiting its own host handle.
        entered.resolve()
        await release.promise
      }
      return { agent: { status: 'idle', cancel() {}, followup(message) { prompts.push(message.content[0].text) } } }
    } }
    t.after(() => { delete ctx.sessionController })

    const inFlight = mod.__test.deliverWorkerItem(ctx, entry, { number: 1, updated_at: '2026-11-23T00:00:00Z' }, 'claimed original prompt')
    // Fail rather than wait forever if the host is never reached.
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
    await call('/session-superagent/tickets', 'POST', { action: 'resume-processing' })
    const flushed = await call('/session-superagent/outbox', 'POST', { ticketId: ticket.id })
    assert.equal(flushed.json().sent, 1)
    assert.equal(prompts.length, 1)
    assert.match(prompts[0], stop ? /claimed replacement prompt/ : /^claimed original prompt$/)
  })
}

test('模块化写路由拒绝跨站请求', async () => {
  const res = await call('/session-superagent/outbox', 'POST', {}, 'https://evil.example')
  assert.equal(res.status, 403)
})

async function recordTicket(repo, executionMode) {
  const entry = { provider: 'fake', repo, sessionId: agent.id, workdir: dir, executionMode }
  const { ticket, assignment } = await mod.__test.recordRuntimeDelivery(entry, {
    number: 1, title: 'Lifecycle', updated_at: '2026-11-22T00:00:00Z',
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

for (const [assignedMode, watcherMode] of [['worker', 'inline'], ['inline', 'worker']]) {
  test(`ACK #112: ${assignedMode} → ${watcherMode} follows the persisted assignment`, async (t) => {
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

test('Stop #113: retrying a real CAS conflict cancels the worker only once', async (t) => {
  const { ticket, assignment } = await recordTicket('o/cas-stop', 'worker')
  const version = mod.__test.readState().modularVersion
  const cancels = []
  ctx.sessionController = {
    async resolveAgent(sessionId) {
      assert.equal(sessionId, assignment.sessionId)
      return { agent: { cancel(reason) {
        cancels.push(reason.reason)
        if (cancels.length === 1) {
          // Commit another modular change while stop is awaiting the host port.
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

test('Stop #113: a cancellation error leaves the assignment active and can be retried', async (t) => {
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

test('Stop #113: reports a failed commit rather than claiming the ticket ended', async (t) => {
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
