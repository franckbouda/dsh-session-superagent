import assert from 'node:assert/strict'
import test from 'node:test'

// #111 : l'ETag de /state doit être STABLE à état d'alerte constant — l'âge relatif des
// tickets inactif (sinceMs/reason de scanStaleTickets) ne doit pas entrer dans l'empreinte,
// sinon 200/200 au lieu de 200/304. Renouvelé au franchissement du seuil (transition
// d'alerte) et différent sur une vraie mutation.
const mod = await import('../lib/index.js?state-etag=' + Date.now())
const { computeStateETag } = mod

const stale = (over = {}) => ({
  ticketId: 't1', status: 'running', kind: 'stale-ticket',
  sinceMs: 3600000, reason: 'État « running » depuis 60 min',
  ...over,
})

test('#111 : état constant (l\'âge avance) → même ETag (304)', () => {
  const before = { watchers: [], modular: { staleTickets: [stale()] }, updatedAt: '2026-12-10T04:00:00Z' }
  const after = {
    watchers: [],
    modular: { staleTickets: [stale({ sinceMs: 7320000, reason: 'État « running » depuis 122 min' })] },
    updatedAt: '2026-12-10T05:02:00Z',
  }
  assert.equal(computeStateETag(before), computeStateETag(after),
    'sinceMs/reason/updatedAt avancent mais l\'état d\'alerte est inchangé → même empreinte → 304')
})

test('#111 : franchissement du seuil (un 2e ticket devient inactif) → ETag différent (renouvellement)', () => {
  const before = { watchers: [], modular: { staleTickets: [stale()] }, updatedAt: '2026-12-10T04:00:00Z' }
  const crossed = {
    watchers: [],
    modular: { staleTickets: [stale(), stale({ ticketId: 't2' })] },
    updatedAt: '2026-12-10T04:00:00Z',
  }
  assert.notEqual(computeStateETag(before), computeStateETag(crossed),
    'franchissement du seuil → l\'ensemble inactif change → renouvellement de l\'état')
})

test('#111 : vraie mutation (un autre champ) → ETag différent (nouvelle réponse)', () => {
  const before = { watchers: [], modular: { staleTickets: [stale()] }, updatedAt: '2026-12-10T04:00:00Z' }
  const mutated = { watchers: [{ id: 'w1' }], modular: { staleTickets: [stale()] }, updatedAt: '2026-12-10T04:00:00Z' }
  assert.notEqual(computeStateETag(before), computeStateETag(mutated),
    'vraie mutation (watchers) → nouvelle réponse')
})

test('#111 : computeStateETag ne mute pas le corps servi (sinceMs/reason conservés pour l\'affichage)', () => {
  const stateBody = { watchers: [], modular: { staleTickets: [stale()] }, updatedAt: '2026-12-10T04:00:00Z' }
  const snapshot = JSON.stringify(stateBody)
  computeStateETag(stateBody)
  assert.equal(JSON.stringify(stateBody), snapshot, 'l\'empreinte est calculée sur un clone — le corps garde sinceMs/reason')
  assert.ok(stateBody.modular.staleTickets[0].sinceMs > 0, 'sinceMs toujours présent dans le corps')
})
