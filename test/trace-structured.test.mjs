import assert from 'node:assert/strict'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const STATE_DIR = tempDir('zhuli-trace-structured-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
assertTempStateDir('trace-structured.test.mjs')

const tools = []
const routes = new Map()
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-trace' }) },
  get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
}
const mod = await import('../lib/index.js?trace-structured=' + Date.now())
mod.apply(ctx)

const state = mod.__test.readState()
state.watchers['a/b#session-trace'] = {
  id: 'a/b#session-trace', repo: 'a/b', provider: 'github', sessionId: 'session-trace', enabled: false,
  seen: { 42: '2026-11-05T10:00:00Z' },
  lastReported: { 42: '2026-11-05T10:00:30Z' },
  filteredLog: [{ number: 42, at: '2026-11-05T10:01:00Z', reason: 'robot' }],
  absorbedLog: [
    { number: 42, at: '2026-11-05T10:02:00Z' },
    { number: 45, at: '2026-11-05T10:06:00Z' },
  ],
  history: [
    { at: '2026-11-05T10:03:00Z', numbers: [42], ok: true },
    { at: '2026-11-05T10:04:00Z', numbers: [43, 44], ok: false, reason: 'observe' },
    { at: '2026-11-05T10:05:00Z', numbers: [44], ok: false, reason: 'indisponible' },
  ],
}
mod.__test.writeState(state)

async function httpTrace(number) {
  const res = {
    statusCode: 200, chunks: [], headers: {},
    setHeader(key, value) { this.headers[key] = value },
    end(chunk) { if (chunk !== undefined) this.chunks.push(chunk) },
  }
  await routes.get('/session-superagent/trace').handler({
    method: 'GET', url: '/session-superagent/trace?repo=a%2Fb&number=' + number, headers: {},
  }, res)
  return JSON.parse(res.chunks.join(''))
}

test('/trace renvoie à la fois les traces structurées et l’ancien texte, le texte étant mot pour mot identique à l’outil', async () => {
  const body = await httpTrace(42)
  assert.equal(body.ok, true)
  assert.equal(body.traces.length, 1)
  assert.equal(body.traces[0].number, '42')
  assert.equal(body.traces[0].filtered[0].reason, 'robot')
  assert.equal(body.traces[0].absorbed.length, 1)
  const toolText = String(await tools.find((tool) => tool.name === 'watch_trace').execute({ repo: 'a/b', number: 42 }))
  assert.equal(body.text, toolText)
})

test('en l’absence de traces, traces est un tableau vide et le texte reste identique à l’outil', async () => {
  const body = await httpTrace(999)
  assert.deepEqual(body.traces, [])
  const toolText = String(await tools.find((tool) => tool.name === 'watch_trace').execute({ repo: 'a/b', number: 999 }))
  assert.equal(body.text, toolText)
})

test('Une observation silencieuse reste visible sans être comptée comme un échec dans les deux parcours', async () => {
  const trace = tools.find(tool => tool.name === 'watch_trace')
  for (const number of [43, 44]) {
    const body = await httpTrace(number)
    const text = String(await trace.execute({ repo: 'a/b', number }))
    assert.equal(body.text, text)
    assert.match(text, /Observation sans réveil le 2026-11-05T10:04:00Z/)
    assert.equal((text.match(/Tentative de réveil le/g) || []).length, number === 44 ? 1 : 0)
    assert.doesNotMatch(text, /\bobserve\b/)
    if (number === 43) {
      assert.match(body.traces[0].verdict, /sans réveil/)
      assert.doesNotMatch(text, /échec|sans succès/)
    } else assert.match(body.traces[0].verdict, /Tentatives de réveil sans succès : 1/)
  }
})

test('Un report seul suffit pour retrouver un élément dans le panneau et dans l’outil', async () => {
  const body = await httpTrace(45)
  assert.equal(body.traces[0].absorbed[0].at, '2026-11-05T10:06:00Z')
  const trace = tools.find(tool => tool.name === 'watch_trace')
  assert.equal(body.text, await trace.execute({ repo: 'a/b', number: 45 }))
  assert.match(body.text, /2026-11-05T10:06:00Z/)
})
