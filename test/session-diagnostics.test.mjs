import test from 'node:test'
import assert from 'node:assert/strict'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('superagent-lectures-session-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('session-diagnostics.test.mjs')

const plugin = await import('../lib/index.js?diagnostics=' + Date.now())
const tools = new Map(), routes = new Map()
let initiator = 'salon-a'
plugin.apply({
  agents: { currentInitiator: () => initiator ? { id: initiator } : null, get: () => null },
  tools: { register: tool => tools.set(tool.name, tool) },
  webServer: { register: route => { routes.set(route.path, route); return () => {} } },
  get: () => null, on() {}, effect: fn => fn(), inject() {},
})

function watch(repo, sessionId, reason, ownerSessionId) {
  return {
    id: repo + '#' + sessionId, repo, sessionId, ownerSessionId, provider: 'github', enabled: false,
    intervalSec: 60, lastError: reason, lastReported: { 42: '2026-11-05T10:00:30Z' },
    filteredLog: [{ number: 42, at: '2026-11-05T10:01:00Z', reason }],
  }
}
const entries = [
  watch('atelier/commun', 'salon-a', 'locale'),
  watch('atelier/commun', 'salon-b', 'externe'),
  watch('atelier/delegue', 'salon-c', 'autorisée', 'salon-a'),
  watch('atelier/reserve', 'salon-b', 'indiscrète'),
]
const state = plugin.__test.readState()
state.watchers = Object.fromEntries(entries.map(w => [w.id, w]))
state.unrouted = [{ subject: 'sujet-confidentiel', at: '2026-11-05T10:01:00Z', candidates: ['salon-b'] }]
plugin.__test.writeState(state)

async function get(path) {
  const res = {
    statusCode: 200, parts: [], setHeader() {},
    end(chunk) { if (chunk !== undefined) this.parts.push(chunk) },
  }
  const url = '/session-superagent/' + path
  await routes.get(url.split('?')[0]).handler({ method: 'GET', url, headers: {} }, res)
  return { status: res.statusCode, data: JSON.parse(res.parts.join('')) }
}
const foreign = /salon-b|atelier\/reserve|sujet-confidentiel|indiscrète|externe/u

test('Les traces HTTP distinguent deux sessions sur un même ticket et conservent la délégation', async () => {
  const { data } = await get('trace?number=42&sessionId=salon-a')
  assert.deepEqual(data.traces.map(t => t.repo).sort(), ['atelier/commun', 'atelier/delegue'])
  assert.doesNotMatch(JSON.stringify(data), foreign)
  const { data: other } = await get('trace?repo=atelier%2Fcommun&number=42&sessionId=salon-b')
  assert.equal(other.traces.length, 1)
  assert.equal(other.traces[0].filtered[0].reason, 'externe')
  assert.deepEqual((await get('trace?number=42&sessionId=inconnue')).data.traces, [])
})

test('Un diagnostic de session ne contient ni le nombre ni les erreurs des autres veilles', async () => {
  const { data } = await get('diagnose?sessionId=salon-a')
  assert.match(data.text, /atelier\/delegue/)
  assert.match(data.text, /atelier\/commun/)
  assert.doesNotMatch(data.text, foreign)
  assert.doesNotMatch((await get('diagnose?sessionId=inconnue')).data.text, /atelier\//)
})

test('La boîte sans destination appartient uniquement au panneau global', async () => {
  const local = (await get('state?sessionId=salon-a')).data
  assert.deepEqual(local.unrouted, { count: 0, recent: [] })
  assert.doesNotMatch(JSON.stringify(local), foreign)
  const global = (await get('state?scope=global')).data
  assert.equal(global.unrouted.count, 1)
  assert.equal(global.unrouted.recent[0].subject, 'sujet-confidentiel')
})

test('La consultation globale explicite ou historique reste disponible au panneau', async () => {
  for (const suffix of ['', '&scope=global']) {
    assert.equal((await get('trace?number=42' + suffix)).data.traces.length, 4)
    assert.match((await get('diagnose?' + suffix)).data.text, /atelier\/reserve/)
  }
})

test('Une sélection de session vide ou ambiguë ne doit jamais rouvrir le périmètre global', async () => {
  for (const name of ['state', 'trace', 'diagnose']) {
    for (const query of ['sessionId=', 'sessionId=%20', 'sessionId=salon-a&scope=global', 'sessionId=salon-a&sessionId=salon-b',
      'scope=global&scope=global', 'scope=local']) {
      const result = await get(name + '?number=42&' + query)
      assert.equal(result.status, 400, name + ' ' + query)
      assert.doesNotMatch(JSON.stringify(result.data), foreign)
    }
  }
})

test('Les outils de diagnostic déduisent la session de DSH, même si les arguments en citent une autre', async () => {
  for (const format of ['text', 'json']) {
    const trace = await tools.get('watch_trace').execute({ number: 42, format, sessionId: 'salon-b' })
    assert.match(trace, /atelier\/delegue/)
    assert.doesNotMatch(trace, foreign)
    const doctor = await tools.get('watch_doctor').execute({ repo: 'atelier/reserve', format, sessionId: 'salon-b' })
    assert.doesNotMatch(doctor, foreign)
    const allowed = await tools.get('watch_doctor').execute({ repo: 'atelier/delegue', format })
    assert.match(allowed, /atelier\/delegue/)
  }
})

test('Une session sans veille ne voit aucun élément de diagnostic par les outils', async () => {
  initiator = 'salon-d'
  try {
    const trace = JSON.parse(await tools.get('watch_trace').execute({ number: 42, format: 'json' }))
    assert.ok(trace.error)
    assert.doesNotMatch(JSON.stringify(trace), /atelier\//)
    const doctor = JSON.parse(await tools.get('watch_doctor').execute({ repo: 'atelier/commun', format: 'json' }))
    assert.doesNotMatch(JSON.stringify(doctor), /atelier\//)
  } finally { initiator = 'salon-a' }
})

test('Sans initiateur DSH, les outils ne lisent aucune veille et ne lancent aucun inventaire de compte', async () => {
  initiator = null
  let calls = 0
  const restore = plugin.__test.setRepoScanExec(async () => { calls++; throw new Error('appel inattendu') })
  try {
    const trace = JSON.parse(await tools.get('watch_trace').execute({ number: 42, format: 'json' }))
    const doctor = JSON.parse(await tools.get('watch_doctor').execute({ format: 'json' }))
    assert.doesNotMatch(JSON.stringify({ trace, doctor }), /atelier\//)
    assert.equal(calls, 0)
    assert.equal(doctor.repoScan, null)
  } finally { restore(); initiator = 'salon-a' }
})
