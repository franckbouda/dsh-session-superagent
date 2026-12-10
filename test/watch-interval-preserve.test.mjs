import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

// #115 : la valeur par défaut intervalSec (60) ne sintroduit quà la CRÉATION. À la mise à
// jour, body.intervalSec omis (le panneau n'envoie que les champs modifiés — ex. l'objectif)
// → préserver lintervalle existant ; le réinitialiser à 60 multiplierait par 10 la fréquence.
process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-interval-preserve-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('watch-interval-preserve.test.mjs')

const mod = await import('../lib/index.js?interval-preserve=' + Date.now())
const tools = []
const routes = new Map()
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-interval' }) },
  get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
}
mod.apply(ctx)

function makeReq(method, url, body) {
  const handlers = {}
  const req = {
    method, url, headers: {},
    on(event, cb) { ;(handlers[event] ||= []).push(cb); return req },
    destroy() {},
  }
  queueMicrotask(() => {
    if (body !== undefined) for (const cb of handlers.data || []) cb(Buffer.from(JSON.stringify(body)))
    for (const cb of handlers.end || []) cb()
  })
  return req
}

function makeRes() {
  return {
    statusCode: 200, chunks: [],
    setHeader() {},
    end(chunk) { if (chunk !== undefined) this.chunks.push(chunk) },
    json() { return JSON.parse(this.chunks.join('')) },
  }
}

async function call(method, path, body) {
  const res = makeRes()
  await routes.get(path.split('?')[0]).handler(makeReq(method, path, body), res)
  return res
}

test('#115 : mise à jour dun seul champ (goal) — intervalSec préservé (pas réinitialisé à 60)', async () => {
  const created = await call('POST', '/session-superagent/watch', { repo: 'acme/x', sessionId: 's-115', intervalSec: 600 })
  assert.equal(created.statusCode, 200)
  assert.equal(created.json().intervalSec, 600, 'création : intervalSec transmis reflété dans la réponse')
  assert.equal(mod.__test.readState().watchers['acme/x#s-115'].intervalSec, 600, 'création persistée : 600')

  // Mise à jour comme le panneau : uniquement lobjectif, body.intervalSec OMIS.
  const updated = await call('POST', '/session-superagent/watch', { repo: 'acme/x', sessionId: 's-115', goal: 'nouvel objectif' })
  assert.equal(updated.statusCode, 200)
  assert.equal(updated.json().intervalSec, 600, 'maj : la réponse reflète lintervalle préservé (600, pas 60)')
  assert.equal(mod.__test.readState().watchers['acme/x#s-115'].intervalSec, 600, 'maj : intervalSec persistant reste 600')
  assert.equal(mod.__test.readState().watchers['acme/x#s-115'].goal, 'nouvel objectif', 'le champ indépendant (goal) est bien appliqué')
})

test('#115 : mise à jour EXPLICITE de intervalSec — prise en compte', async () => {
  await call('POST', '/session-superagent/watch', { repo: 'acme/y', sessionId: 's-115b', intervalSec: 600 })
  const updated = await call('POST', '/session-superagent/watch', { repo: 'acme/y', sessionId: 's-115b', intervalSec: 120 })
  assert.equal(updated.json().intervalSec, 120, 'maj explicite : réponse = 120')
  assert.equal(mod.__test.readState().watchers['acme/y#s-115b'].intervalSec, 120, 'maj explicite persistée : 120')
})

test('#115 : création sans intervalSec — défaut 60 (le défaut sintroduit à la création)', async () => {
  const created = await call('POST', '/session-superagent/watch', { repo: 'acme/z', sessionId: 's-115c' })
  assert.equal(created.json().intervalSec, 60, 'création sans intervalSec : défaut 60')
  assert.equal(mod.__test.readState().watchers['acme/z#s-115c'].intervalSec, 60, 'création défaut persistée : 60')
})
