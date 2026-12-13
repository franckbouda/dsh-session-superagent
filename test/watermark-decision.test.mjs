import assert from 'node:assert/strict'
import test from 'node:test'

import { createWatermarkState, observe, deliver, handle } from '../lib/rooms/watermark-state.js'
import { decideWatermark } from '../lib/rooms/watermark-decision.js'

const NOW = Date.parse('2026-11-21T12:00:00.000Z')
const AT = new Date(NOW).toISOString()
const rec = (key, cursor, extra = {}) => ({ key, cursor, item: { key, ...extra } })
const keys = (list) => list.map((entry) => entry.key)

test('Salle de décision : une nouvelle entrée est fresh ; une entrée avec baseline inchangée est unchanged', () => {
  const state = observe(createWatermarkState(), 'issue:1', 'a', { round: 1 })
  const out = decideWatermark({ items: [rec('issue:1', 'a'), rec('issue:2', 'b')], obs: state.obs, now: NOW })
  assert.deepEqual(keys(out.fresh), ['issue:2'])
  assert.deepEqual(keys(out.unchanged), ['issue:1'])
})

test('Salle de décision : les entrées non listées restent candidates sans le stockage pending et passent dans le corps au cycle suivant', () => {
  let state = createWatermarkState()
  const items = [rec('issue:1', 'a'), rec('issue:2', 'b'), rec('issue:3', 'c')]
  for (const entry of items) state = observe(state, entry.key, 'baseline', { round: state.round + 1 })
  const first = decideWatermark({ items, obs: state.obs, batchLimit: 1, now: NOW })
  assert.deepEqual(keys(first.listed), ['issue:1'])
  assert.deepEqual(keys(first.rest), ['issue:2', 'issue:3'])

  state = deliver(state, 'issue:1', 'a', { round: state.round + 1, at: AT })
  const second = decideWatermark({ items, obs: state.obs, batchLimit: 1, now: NOW })
  assert.deepEqual(keys(second.fresh), ['issue:2', 'issue:3'], '#1 déjà livré ne prend plus la place fresh')
  assert.deepEqual(keys(second.listed), ['issue:2'])
  assert.deepEqual(keys(second.rest), ['issue:3'])
})

test('Salle de décision : acker son propre nouveau cursor donne handled, ni fresh ni retry', () => {
  let state = observe(createWatermarkState(), 'issue:7', 'before', { round: 1 })
  state = deliver(state, 'issue:7', 'before', { round: 2, at: AT })
  state = handle(state, 'issue:7', 'own-ack', { round: 3, at: AT })
  const out = decideWatermark({ items: [rec('issue:7', 'own-ack')], obs: state.obs, now: NOW + 999999 })
  assert.deepEqual(keys(out.handled), ['issue:7'])
  assert.equal(out.fresh.length, 0)
  assert.equal(out.retry.length, 0)
})

test('Salle de décision : une livraison en double du **même cursor** après l’ack reste handled (pas de retry, pas de réveil supplémentaire)', () => {
  /**
   * Régression en vrai (2026-12-01) : le même issue, contenu inchangé à un mot près, a été réveillé 6 fois de suite.
   * L’état a cette forme — `handled.round` est **plus petit** que `delivered.round` :
   *
   * ```
   * round 130: ack          → handled   = { cursor: C, round: 130 }
   * round 131: livraison du même cursor → delivered = { cursor: C, round: 131 }
   * ```
   *
   * Ancien critère `handled.round >= delivered.round` (130 >= 131 est faux) ⇒ tombe dans retry,
   * chaque nouvelle livraison repousse delivered d’un cran ⇒ rattrapage impossible ⇒ réveils infinis.
   */
  let state = observe(createWatermarkState(), 'issue:7', 'c', { round: 1 })
  state = deliver(state, 'issue:7', 'c', { round: 2, at: AT })
  state = handle(state, 'issue:7', 'c', { round: 3, at: AT })
  state = deliver(state, 'issue:7', 'c', { round: 4, at: AT })
  state = deliver(state, 'issue:7', 'c', { round: 5, at: AT })
  const out = decideWatermark({ items: [rec('issue:7', 'c')], obs: state.obs, now: NOW + 999999 })
  assert.deepEqual(keys(out.handled), ['issue:7'])
  assert.equal(out.fresh.length, 0, '★ ne pas traiter comme du nouveau contenu')
  assert.equal(out.retry.length, 0, '★ pas de réveil par retry (c’est la source des 6 appels de suite)')
  assert.equal(out.waiting.length, 0)
  assert.equal(out.exhausted.length, 0)
})

test('Salle de décision : ack de A, la nouvelle version B livrée mais non ackée ⇒ current=B doit être waiting/retry, **pas** handled', () => {
  /**
   * Brèche de garde trouvée par l’audit adversarial (2026-12-01) : l’implémentation fautive
   * `if (handled && (same(current, handled.cursor) || (delivered && same(current, delivered.cursor)))) → handled`
   * **passait tous les cas**. Elle rendait silencieuse pour toujours la ligne la plus fréquente « ancienne version ackée, nouvelle version réveillée mais pas encore traitée »
   * — car `delivered` est toujours égal à current.
   *
   * Sémantique correcte : seul current égal au cursor **handled** compte comme traité ;
   * current égal à delivered (et non handled) ⇒ pas encore traité ⇒ à confier à retry/waiting.
   */
  let state = observe(createWatermarkState(), 'issue:7', 'A', { round: 1 })
  state = deliver(state, 'issue:7', 'A', { round: 2, at: AT })
  state = handle(state, 'issue:7', 'A', { round: 3, at: AT })
  state = deliver(state, 'issue:7', 'B', { round: 4, at: AT })
  const out = decideWatermark({
    items: [rec('issue:7', 'B')], obs: state.obs, now: NOW + 999999, cooldownMs: 600000, maxRetries: 2,
  })
  assert.equal(out.handled.length, 0, '★ la nouvelle version B n’est pas encore ackée : ne surtout pas la juger handled (silence permanent)')
  assert.equal(out.unchanged.length, 0)
  // B est livrée : hors cooldown ⇒ retry ; dans le cooldown ⇒ waiting. Les deux conviennent ; **jamais** un silence qui ne serait ni handled ni fresh.
  assert.equal(out.retry.length + out.waiting.length, 1, '★ doit toujours être dans les candidats (retry ou waiting)')
})

test('Salle de décision : après l’ack, une véritable mise à jour externe redevient fresh', () => {
  let state = observe(createWatermarkState(), 'issue:7', 'before', { round: 1 })
  state = handle(state, 'issue:7', 'own-ack', { round: 2, at: AT })
  const out = decideWatermark({ items: [rec('issue:7', 'external')], obs: state.obs, now: NOW })
  assert.deepEqual(keys(out.fresh), ['issue:7'])
})

test('Salle de décision : retry est dérivé de delivered/handled, avec cooldown et nombre maximum', () => {
  let state = observe(createWatermarkState(), 'issue:7', 'a', { round: 1 })
  state = deliver(state, 'issue:7', 'a', { round: 2, at: AT })
  const input = { items: [rec('issue:7', 'a')], obs: state.obs, cooldownMs: 600000, maxRetries: 2 }
  assert.deepEqual(keys(decideWatermark({ ...input, now: NOW + 1000 }).waiting), ['issue:7'])
  assert.deepEqual(keys(decideWatermark({ ...input, now: NOW + 600000 }).retry), ['issue:7'])

  state = deliver(state, 'issue:7', 'a', { round: 3, at: AT })
  assert.deepEqual(keys(decideWatermark({ ...input, obs: state.obs, now: NOW + 999999 }).exhausted), ['issue:7'])
})

test('Salle de décision : acker #7 ne change pas la candidate #8 ; il n’existe absolument aucun floor global', () => {
  let state = createWatermarkState()
  state = observe(state, 'issue:7', '7-old', { round: 1 })
  state = observe(state, 'issue:8', '8-old', { round: 2 })
  state = handle(state, 'issue:7', '7-acked', { round: 3, at: AT })
  const out = decideWatermark({
    items: [rec('issue:7', '7-acked'), rec('issue:8', '8-new')], obs: state.obs, now: NOW,
  })
  assert.deepEqual(keys(out.handled), ['issue:7'])
  assert.deepEqual(keys(out.fresh), ['issue:8'])
})

test('Salle de décision : quand la troncature des commentaires ne livre que jusqu’à la 10ᵉ, la 11ᵉ reste fresh au cycle suivant', () => {
  let state = observe(createWatermarkState(), 'pr:9/comment', 0, { round: 1 })
  state = deliver(state, 'pr:9/comment', 10, { round: 2, at: AT })
  const out = decideWatermark({ items: [rec('pr:9/comment', 11)], obs: state.obs, now: NOW })
  assert.deepEqual(keys(out.fresh), ['pr:9/comment'])
})

test('Salle de décision : la limite n’affecte que listed de ce cycle, sans consommer fresh/retry', () => {
  const state = observe(createWatermarkState(), 'issue:1', 'old', { round: 1 })
  const out = decideWatermark({
    items: [rec('issue:1', 'new')], obs: state.obs, batchLimit: 5,
    wakeTimes: [NOW - 1000, NOW - 2000], maxWakesPerHour: 2, now: NOW,
  })
  assert.equal(out.capped, true)
  assert.deepEqual(keys(out.fresh), ['issue:1'])
  assert.equal(out.listed.length, 0)
  assert.deepEqual(keys(out.deferred), ['issue:1'])
  assert.equal(out.budget.used, 2)
  assert.equal(out.budget.remaining, 0)
})

test('Salle de décision : les lignes legacy s’alignent d’abord, sans comparaison directe avec les cursors de la nouvelle version', () => {
  const state = createWatermarkState({ obs: {
    'issue:7': { cursor: 'v1:old', delivered: null, handled: null, retries: 0, round: 0, legacy: true },
  } })
  const out = decideWatermark({ items: [rec('issue:7', 'h:new')], obs: state.obs, now: NOW })
  assert.deepEqual(keys(out.baseline), ['issue:7'])
  assert.equal(out.fresh.length, 0)
})

test('Salle de décision : une entrée invalide renvoie une décision vide, sans faire tomber tout un cycle à une seule mauvaise donnée', () => {
  const out = decideWatermark({ items: [null, { key: '', cursor: 'x' }, rec('issue:1', 'a')], obs: null, now: NOW })
  assert.deepEqual(keys(out.fresh), ['issue:1'])
  assert.equal(out.invalid.length, 2)
})

test('Salle de décision : les entrées non listées v1 tries=0 restent fresh après migration, sans entrer en cooldown de retry', async () => {
  const { migrateV1Watermark } = await import('../lib/rooms/watermark-state.js')
  let state = migrateV1Watermark({
    kind: 'issue', seen: { 131: 'old' }, pending: { 131: { at: AT, tries: 0 } },
  })
  state = observe(state, 'issue:131', 'h:current', { round: state.round + 1 })
  const out = decideWatermark({ items: [rec('issue:131', 'h:current')], obs: state.obs, now: NOW })
  assert.deepEqual(keys(out.fresh), ['issue:131'])
  assert.equal(out.waiting.length, 0)
})

test('Salle de décision : force observe ne consomme que l’observation, sans feindre la livraison ; le nouveau contenu suivant reste fresh', () => {
  let state = observe(createWatermarkState(), 'issue:1', 'a', { round: 1, force: true })
  let out = decideWatermark({ items: [rec('issue:1', 'a')], obs: state.obs, now: NOW })
  assert.deepEqual(keys(out.unchanged), ['issue:1'])
  assert.equal(state.obs['issue:1'].delivered, null)
  out = decideWatermark({ items: [rec('issue:1', 'b')], obs: state.obs, now: NOW })
  assert.deepEqual(keys(out.fresh), ['issue:1'])
})

test('Salle de décision : prise en charge d’un comparateur de cursor injecté par la source de données', () => {
  const state = observe(createWatermarkState(), 'issue:1', 7, { round: 1 })
  const out = decideWatermark({
    items: [rec('issue:1', '7')], obs: state.obs,
    sameCursor: (left, right) => String(left) === String(right), now: NOW,
  })
  assert.deepEqual(keys(out.unchanged), ['issue:1'])
})

test('Salle de décision + Salle d’état : une ligne legacy handled+undelivered doit converger vers handled, sans redevenir fresh à chaque cycle (la blessure profonde qui a percé l’audit adversarial)', () => {
  // Sonde de bout en bout reproduisant l’audit : cette ligne est « déjà ackée » et en même temps « en attente de livraison » (produit de la migration v1→v2).
  // Avant le correctif : le côté décision jugeait fresh pour toujours à cause de undelivered, et le côté écriture, sur `handled.cursor === position`, partait toujours en avance
  // ⇒ delivered jamais écrit, retries constamment à 0 ⇒ réveil à chaque cycle, jamais de convergence.
  let state = observe(createWatermarkState(), 'issue:7', 'C', { round: 1 })
  state = handle(state, 'issue:7', 'C', { round: 2, at: AT })
  state = { ...state, obs: { ...state.obs, 'issue:7': { ...state.obs['issue:7'], undelivered: true } } }

  // Premier cycle : undelivered fait juger fresh par le côté décision (c’est correct — un reliquat de migration doit effectivement être livré une fois)
  const first = decideWatermark({ items: [rec('issue:7', 'C')], obs: state.obs, now: NOW })
  assert.deepEqual(keys(first.fresh), ['issue:7'], 'le premier cycle doit être fresh (la marque d’attente de livraison est encore là)')

  // Livraison réussie → le côté écriture doit effacer undelivered
  state = deliver(state, 'issue:7', 'C', { round: 3, at: AT })
  assert.equal(state.obs['issue:7'].undelivered, undefined, '★ après la livraison, undelivered doit être effacé, sinon fresh pour toujours')

  // Deuxième cycle : doit converger vers handled, plus de réveil
  const second = decideWatermark({ items: [rec('issue:7', 'C')], obs: state.obs, now: NOW + 11 * 60_000, maxRetries: 1 })
  assert.equal(second.fresh.length, 0, '★ le deuxième cycle ne doit plus être fresh (c’est ici la racine du mal que même maxRetries=1 n’arrête pas)')
  assert.deepEqual(keys(second.handled), ['issue:7'], '★ le deuxième cycle doit être handled')
})
