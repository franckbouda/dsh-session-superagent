// Issue #15 — regression tests for optional/required host-service access.
// Reverse cases: a Cordis-like proxy that throws on direct reads of
// non-injected services must not crash optional lookups (the reported bug).
import assert from 'node:assert/strict'
import test from 'node:test'

import { optionalHostService, requireHostService } from '../lib/host-service.js'

/** Cordis-like ctx: only `get` is readable; every direct read throws. */
function cordisLike(services) {
  return new Proxy({}, {
    get(_t, prop) {
      if (prop === 'get') return (name) => services[name]
      throw new Error(`cannot get property "${prop}" without inject`)
    },
  })
}

test('optionalHostService: returns a service visible only via ctx.get (Cordis)', () => {
  const ctx = cordisLike({ sessionController: { create() {} } })
  const svc = optionalHostService(ctx, 'sessionController')
  assert.ok(svc, 'service found via ctx.get')
  assert.equal(typeof svc.create, 'function')
})

test('optionalHostService: reverse — direct read throws but the lookup stays silent', () => {
  const ctx = cordisLike({})
  assert.throws(() => ctx.sessionController, /without inject/, 'the old bug must still throw on direct read')
  assert.equal(optionalHostService(ctx, 'sessionController'), undefined)
})

test('optionalHostService: reverse — a throwing ctx.get falls back, never crashes', () => {
  const withProp = { get() { throw new Error('boom') }, sessionController: { ok: 1 } }
  assert.deepEqual(optionalHostService(withProp, 'sessionController'), { ok: 1 })
  const bare = { get() { throw new Error('boom') } }
  assert.equal(optionalHostService(bare, 'sessionController'), undefined)
})

test('optionalHostService: plain-object hosts and null/undefined ctx', () => {
  assert.deepEqual(optionalHostService({ sessionController: { a: 1 } }, 'sessionController'), { a: 1 })
  assert.equal(optionalHostService(null, 'sessionController'), undefined)
  assert.equal(optionalHostService(undefined, 'sessionController'), undefined)
})

test('requireHostService: names the missing capability instead of a proxy throw', () => {
  const ctx = cordisLike({ sessionController: { create() {} } })
  assert.ok(requireHostService(ctx, 'sessionController'))
  assert.throws(() => requireHostService(ctx, 'workspaceRegistry'), /DSH host capability missing: workspaceRegistry/)
})
