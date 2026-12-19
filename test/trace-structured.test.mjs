import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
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

const pending = [
  ['agent busy (running)'], ['Session occupée. Position dans la file : 1.', 'Position dans la file : 1.'],
  ['Session dédiée occupée', 'Session dédiée occupée'], ['busy'], ['session busy'],
  ['Session occupée (running). Le réveil est différé.'], ['wake: agent busy'], ['Échec du réveil : busy'],
  ['running'], ['idle'], ['En attente du prochain sondage', 'En attente du prochain sondage'], ['Session dédiée occupée · running', 'Session dédiée occupée'],
  ['queued', 'Demande dans la file d’attente'], ['pending', 'Demande dans la file d’attente'],
  ['admission', 'Demande dans la file d’attente'], ['Sous-tâches en cours : 2.', 'Sous-tâches en cours : 2.'],
  ['L’hôte a dépassé le délai de vérification des sous-tâches.', 'délai de vérification des sous-tâches'],
]
const ignored = Object.entries({
  'cap-session': 'Limite de la session atteinte', 'cap-watcher': 'Limite du suivi atteinte',
  'active-hours': 'Hors des plages actives', 'session-on-disk': 'Session à rouvrir',
  'session-missing': 'Session introuvable', 'session-unknown': 'État de la session inconnu',
  'agents-unavailable': 'Agents indisponibles', 'comments-incomplete': 'Lecture des commentaires en cours',
  'etag-stale': 'Actualisation à vérifier', truncated: 'Lecture incomplète', timeout: 'Délai dépassé',
  backoff: 'Nouvelle tentative différée', auth: 'Connexion à vérifier', permission: 'Accès refusé',
  notfound: 'Dépôt introuvable', network: 'Connexion interrompue', gateway: 'Service indisponible',
  quota: 'Quota presque épuisé', unchanged: 'Aucun changement', ratelimit: 'Limite de requêtes atteinte',
})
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
    { at: '2026-11-05T10:05:00Z', numbers: [44, 49], ok: false, reason: 'indisponible' },
    ...pending.map(([reason], i) => ({ at: '2026-11-05T10:07:00Z', numbers: [50 + i, 49], ok: false, reason })),
    ...ignored.map(([reason], i) => ({ at: '2026-11-05T10:08:00Z', numbers: [70 + i, 49], ok: false, reason })),
    { at: '2026-11-05T10:09:00Z', numbers: [90], ok: false, reason: 'session not live' },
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

function cliTrace(number) {
  const script = fileURLToPath(new URL('../scripts/trace-item.mjs', import.meta.url))
  const output = execFileSync(process.execPath, [script, String(number), '--state', join(STATE_DIR, 'watchers.json')], { encoding: 'utf8' })
  return output.slice(output.indexOf(String.fromCharCode(10))).trim()
}

async function traceAvecJson(number) {
  const trace = tools.find(tool => tool.name === 'watch_trace')
  const args = { repo: 'a/b', number }
  const body = await httpTrace(number)
  assert.equal(body.text, await trace.execute(args))
  assert.deepEqual(JSON.parse(await trace.execute({ ...args, format: 'json' })), {
    schemaVersion: 1, number: String(number), results: body.traces,
  })
  return { text: body.text, ...body.traces[0] }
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
  assert.equal(cliTrace(45), body.text)
})

test('Les sessions occupées et les demandes en file restent en attente, sans modifier le motif JSON', async () => {
  for (const [i, [reason, expected = 'Session occupée']] of pending.entries()) {
    const { verdict, text, wakes } = await traceAvecJson(50 + i)
    assert.match(verdict, /En attente/)
    assert.doesNotMatch(text, /échec|sans succès|ignoré|busy|running|queued|idle|wake:/i)
    assert.ok(text.includes(expected), text)
    assert.deepEqual(wakes, [{ at: '2026-11-05T10:07:00Z', ok: false, reason }])
  }
})

test('Les décisions ignorées affichent le motif de chaque report et conservent leur code JSON', async () => {
  for (const [i, [reason, expected]] of ignored.entries()) {
    const { verdict, text, wakes } = await traceAvecJson(70 + i)
    assert.match(verdict, /Ignoré/)
    assert.ok(text.includes(expected), text)
    assert.doesNotMatch(text, /échec|sans succès|cap-/i)
    assert.equal(wakes[0].reason, reason)
  }
})

test('La commande, l’outil et la route distinguent les pannes de remise des reports dans une même trace', async () => {
  const { text, verdict, wakes } = await traceAvecJson(49)
  assert.match(verdict, /Tentatives de réveil sans succès : 1$/)
  assert.match(text, /Échec du réveil.*indisponible/)
  assert.equal(wakes.filter(w => w.reason === 'indisponible').length, 1)
  assert.doesNotMatch(text, /agent busy|running|queued|cap-/)
  assert.equal(cliTrace(49), text)
  const inactive = await traceAvecJson(90)
  assert.match(inactive.text, /Échec du réveil.*Session indisponible/)
  assert.equal(inactive.wakes[0].reason, 'session not live')
})
