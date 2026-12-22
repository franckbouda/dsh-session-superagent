// le rechargement à chaud de l’hôte consiste souvent à « réimporter une copie du module » (variables de niveau module neuves), mais le processus est unique.
// le disposer des routes doit donc être accroché à globalThis, sinon la nouvelle instance ne peut pas retirer les routes de l’ancienne —
//   scene réelle (2026-11-02 20:0x) : le watcher créé par le panneau signalait dès le premier cycle
//   cannot get required service "agents" in inactive context
// c’est l’ancien ctx, déjà disposed, qui traitait encore des requêtes HTTP.
import { mkdtempSync, rmSync } from 'node:fs'
import { tempDir } from './fixtures/tmpdir.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const STATE_DIR = tempDir('superagent-cross-instance-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'

function makeCtx(registered) {
  return {
    tools: { register() {} },
    webServer: {
      register(options) {
        registered.push(options.path)
        return () => registered.push('disposed:' + options.path)
      },
    },
    agents: { get: () => null, currentInitiator: () => null },
    get: () => null,
    on() {},
    effect: (fn) => fn(),
  }
}

test('la deuxième instance réimportée retire les routes enregistrées par la première instance', async () => {
  const firstRegistered = []
  const secondRegistered = []

  const first = await import('../lib/index.js?instance=1')
  first.apply(makeCtx(firstRegistered))
  assert.equal(firstRegistered.length, 16, 'la première instance enregistre 16 routes')

  // clé : la query diffère -> le module est réévalué -> les variables de niveau module sont neuves, mais globalThis est le même
  const second = await import('../lib/index.js?instance=2')
  second.apply(makeCtx(secondRegistered))

  const disposed = firstRegistered.filter((x) => String(x).startsWith('disposed:'))
  assert.equal(disposed.length, 16, 'la deuxième instance doit d’abord retirer les 16 routes de la première instance')
  assert.equal(secondRegistered.filter((x) => !String(x).startsWith('disposed:')).length, 16)

  rmSync(STATE_DIR, { recursive: true, force: true })
})

test('contexte déjà libéré : POST /watch refuse immédiatement (ne pas créer une veille condamnée à ne jamais tourner)', async () => {
  const routes = new Map()
  const stale = await import('../lib/index.js?instance=stale')
  stale.apply({
    tools: { register() {} },
    webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    // clé : lire agents lève, get('agents') ne renvoie rien non plus — simule « ctx déjà disposed »
    get agents() { throw new Error('cannot get required service "agents" in inactive context') },
    get: () => undefined,
    on() {},
    effect: (fn) => fn(),
  })

  const route = routes.get('/session-superagent/watch')
  const payload = JSON.stringify({ repo: 'o/stale', sessionId: 's', intervalSec: 60 })
  const result = await new Promise((resolve) => {
    const req = {
      method: 'POST', url: '/session-superagent/watch', headers: { 'content-type': 'application/json' },
      on(event, handler) {
        if (event === 'data') handler(Buffer.from(payload))
        if (event === 'end') handler()
        return req
      },
    }
    let status = 200
    const res = {
      set statusCode(value) { status = value }, get statusCode() { return status },
      setHeader() {}, end(text) { resolve({ status, text: text || '' }) },
    }
    route.handler(req, res)
  })

  assert.equal(result.status, 503, 'doit refuser, pas créer en silence')
  assert.match(result.text, /Rechargez DSH/, 'doit dire à l’utilisateur quoi faire')
  rmSync(STATE_DIR, { recursive: true, force: true })
})
