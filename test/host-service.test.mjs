// Issue #15 — tests de régression pour l’accès optionnel/obligatoire aux services de l’hôte.
// Cas inverses : un proxy de type Cordis qui lève une exception en lecture directe des
// services non injectés ne doit pas faire planter les lookups optionnels (le bug rapporté).
import assert from 'node:assert/strict'
import test from 'node:test'

import { optionalHostService, requireHostService } from '../lib/host-service.js'

/** ctx de type Cordis : seul `get` est lisible ; chaque lecture directe lève une exception. */
function cordisLike(services) {
  return new Proxy({}, {
    get(_t, prop) {
      if (prop === 'get') return (name) => services[name]
      throw new Error(`cannot get property "${prop}" without inject`)
    },
  })
}

test('optionalHostService : renvoie un service visible uniquement via ctx.get (Cordis)', () => {
  const ctx = cordisLike({ sessionController: { create() {} } })
  const svc = optionalHostService(ctx, 'sessionController')
  assert.ok(svc, 'service trouvé via ctx.get')
  assert.equal(typeof svc.create, 'function')
})

test('optionalHostService : cas inverse — la lecture directe lève une exception mais le lookup reste silencieux', () => {
  const ctx = cordisLike({})
  assert.throws(() => ctx.sessionController, /without inject/, 'l’ancien bug doit toujours lever une exception en lecture directe')
  assert.equal(optionalHostService(ctx, 'sessionController'), undefined)
})

test('optionalHostService : cas inverse — un ctx.get qui lève une exception retombe sans jamais planter', () => {
  const withProp = { get() { throw new Error('boom') }, sessionController: { ok: 1 } }
  assert.deepEqual(optionalHostService(withProp, 'sessionController'), { ok: 1 })
  const bare = { get() { throw new Error('boom') } }
  assert.equal(optionalHostService(bare, 'sessionController'), undefined)
})

test('optionalHostService : hôtes à objet simple et ctx null/undefined', () => {
  assert.deepEqual(optionalHostService({ sessionController: { a: 1 } }, 'sessionController'), { a: 1 })
  assert.equal(optionalHostService(null, 'sessionController'), undefined)
  assert.equal(optionalHostService(undefined, 'sessionController'), undefined)
})

test('requireHostService : nomme la capacité manquante au lieu d’une exception du proxy', () => {
  const ctx = cordisLike({ sessionController: { create() {} } })
  assert.ok(requireHostService(ctx, 'sessionController'))
  assert.throws(() => requireHostService(ctx, 'workspaceRegistry'), /DSH host capability missing: workspaceRegistry/)
})
