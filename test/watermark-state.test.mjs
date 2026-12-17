import assert from 'node:assert/strict'
import test from 'node:test'

import {
  WATERMARK_V2,
  createWatermarkState,
  observe,
  deliver,
  handle,
  mergeWatermarkStates,
  migrateV1Watermark,
} from '../lib/rooms/watermark-state.js'

const AT = '2026-11-21T12:00:00.000Z'

test('Salle d’état : le premier observe établit seulement la baseline de cette entrée, sans livraison ni traitement', () => {
  const empty = createWatermarkState()
  const next = observe(observe(empty, 'issue:1', 'h:one', { round: 1 }), 'issue:2', 20, { round: 2 })
  assert.equal(next.watermarkVersion, WATERMARK_V2)
  assert.equal(next.round, 2)
  assert.deepEqual(next.obs['issue:1'], {
    cursor: 'h:one', delivered: null, handled: null, retries: 0, round: 1,
  })
  assert.deepEqual(next.obs['issue:2'], {
    cursor: 20, delivered: null, handled: null, retries: 0, round: 2,
  })
  assert.deepEqual(empty, { watermarkVersion: WATERMARK_V2, round: 0, obs: {} }, 'ne doit pas modifier l’entrée sur place')
})

test('Salle d’état : un observe ordinaire ne fait pas avancer la baseline d’une entrée existante ; les entrées non listées ne sont pas avalées pour autant', () => {
  const initial = observe(createWatermarkState(), 'issue:131', 'old', { round: 1 })
  const seenAgain = observe(initial, 'issue:131', 'new', { round: 2 })
  assert.equal(seenAgain, initial, 'voir à nouveau un nouveau cursor avant livraison ne doit pas l’avaler')
  assert.equal(seenAgain.obs['issue:131'].cursor, 'old')
  assert.equal(seenAgain.round, 1)
})

test('Salle d’état : deliver n’écrit que la ligne cible, préserve les autres entrées et leurs comptes de retry respectifs', () => {
  let state = observe(createWatermarkState(), 'issue:7', 'a', { round: 1 })
  state = observe(state, 'issue:8', 'b', { round: 2 })
  const before8 = state.obs['issue:8']
  state = deliver(state, 'issue:7', 'a', { round: 3, at: AT })
  assert.deepEqual(state.obs['issue:8'], before8)
  assert.deepEqual(state.obs['issue:7'].delivered, { cursor: 'a', round: 3, at: AT })
  assert.equal(state.obs['issue:7'].retries, 1)
  assert.equal(state.round, 3)
  assert.throws(() => deliver(state, 'issue:7', 'a', { round: 3 }), /round doit être strictement supérieur à 3/)
})

test('Salle d’état : les repassements du même cursor additionnent les essais ; un nouveau contenu recommence le compte', () => {
  let state = observe(createWatermarkState(), 'issue:7', 'a', { round: 1 })
  state = deliver(state, 'issue:7', 'a', { round: 2, at: AT })
  state = deliver(state, 'issue:7', 'a', { round: 3, at: AT })
  assert.equal(state.obs['issue:7'].retries, 2)
  state = deliver(state, 'issue:7', 'b', { round: 4, at: AT })
  assert.equal(state.obs['issue:7'].retries, 1)
  assert.equal(state.obs['issue:7'].cursor, 'b')
})

test('Salle d’état : handle aligne le cursor après le traitement de cette entrée, s’auto-nettoie et auto-ack, sans toucher aux autres lignes', () => {
  let state = observe(createWatermarkState(), 'issue:7', 'before', { round: 1 })
  state = observe(state, 'issue:8', 'untouched', { round: 2 })
  state = deliver(state, 'issue:7', 'before', { round: 3, at: AT })
  const other = state.obs['issue:8']
  state = handle(state, 'issue:7', 'after-own-ack', { round: 4, at: AT })
  assert.equal(state.obs['issue:7'].cursor, 'after-own-ack')
  assert.deepEqual(state.obs['issue:7'].handled, { cursor: 'after-own-ack', round: 4, at: AT })
  assert.equal(state.obs['issue:7'].retries, 0)
  assert.deepEqual(state.obs['issue:8'], other)
})

test('Salle d’état : la fusion par ligne fait perdre l’ancien snapshot de sondage au profit du nouvel ack ; pending ne ressuscite pas', () => {
  let oldPoll = observe(createWatermarkState(), 'issue:7', 'old', { round: 1 })
  oldPoll = deliver(oldPoll, 'issue:7', 'old', { round: 2, at: AT })
  const acked = handle(oldPoll, 'issue:7', 'acked', { round: 3, at: AT })
  const merged = mergeWatermarkStates(acked, oldPoll)
  assert.deepEqual(merged.obs['issue:7'].handled, acked.obs['issue:7'].handled)
  assert.equal(merged.obs['issue:7'].cursor, 'acked')
  assert.equal(merged.round, 3)
})

test('Salle d’état : la fusion de l’ack #7 ne touche pas #8 non acké', () => {
  let stored = observe(createWatermarkState(), 'issue:7', 'a', { round: 1 })
  stored = observe(stored, 'issue:8', 'b', { round: 2 })
  stored = handle(stored, 'issue:7', 'ack-a', { round: 3, at: AT })
  let oldPoll = observe(createWatermarkState(), 'issue:7', 'a', { round: 1 })
  oldPoll = observe(oldPoll, 'issue:8', 'b', { round: 2 })
  oldPoll = deliver(oldPoll, 'issue:8', 'b', { round: 4, at: AT })
  const merged = mergeWatermarkStates(stored, oldPoll)
  assert.equal(merged.obs['issue:7'].handled.cursor, 'ack-a')
  assert.equal(merged.obs['issue:8'].delivered.cursor, 'b')
  assert.equal(merged.round, 4)
})

test('Salle d’état : en conflit de même round, handle est conservé et delivered/handled restent chacun monotones', () => {
  const base = observe(createWatermarkState(), 'issue:7', 'a', { round: 1 })
  const delivered = deliver(base, 'issue:7', 'a', { round: 2, at: AT })
  const handled = handle(base, 'issue:7', 'ack', { round: 2, at: AT })
  const merged = mergeWatermarkStates(delivered, handled)
  assert.equal(merged.obs['issue:7'].delivered.round, 2)
  assert.equal(merged.obs['issue:7'].handled.cursor, 'ack')
  assert.equal(merged.obs['issue:7'].cursor, 'ack')
})

test('Salle d’état : deux deliver de même round fusionnés — le cursor de la ligne reste cohérent avec delivered', () => {
  const base = observe(createWatermarkState(), 'issue:7', 'base', { round: 1 })
  const left = deliver(base, 'issue:7', 'left', { round: 2, at: '2026-11-21T00:20:00Z' })
  const right = deliver(base, 'issue:7', 'right', { round: 2, at: '2026-11-21T00:10:00Z' })
  const merged = mergeWatermarkStates(left, right)
  assert.equal(merged.obs['issue:7'].cursor, merged.obs['issue:7'].delivered.cursor)
})

test('Salle d’état : deliver et observe legacy de même round fusionnés — la ligne ne doit pas rester undelivered', async () => {
  const { migrateV1Watermark } = await import('../lib/rooms/watermark-state.js')
  const legacy = migrateV1Watermark({ kind: 'issue', seen: { 7: 'old' }, pending: { 7: { tries: 0 } } })
  const deliveredState = deliver(legacy, 'issue:7', 'h:a', { round: 2 })
  const observedState = observe(legacy, 'issue:7', 'h:a', { round: 2 })
  const merged = mergeWatermarkStates(deliveredState, observedState)
  assert.ok(merged.obs['issue:7'].delivered)
  assert.equal(merged.obs['issue:7'].undelivered, undefined)
})

test('Salle d’état : la migration v1 seen/pending/acked préserve le sens, est idempotente et ne modifie pas l’entrée', () => {
  const legacy = {
    repo: 'o/r', kind: 'issue',
    seen: { 7: '2026-11-20T01:00:00Z', 8: '2026-11-20T02:00:00Z' },
    pending: { 7: { at: '2026-11-20T01:10:00Z', tries: 2 } },
    acked: { 8: { at: '2026-11-20T02:10:00Z' } },
    custom: 'keep-me',
  }
  const migrated = migrateV1Watermark(legacy)
  assert.equal(migrated.watermarkVersion, WATERMARK_V2)
  assert.equal(migrated.custom, 'keep-me')
  assert.equal(migrated.obs['issue:7'].legacy, true)
  assert.equal(migrated.obs['issue:7'].delivered.round < migrated.obs['issue:8'].handled.round, true)
  assert.equal(migrated.obs['issue:7'].retries, 2)
  assert.equal(legacy.watermarkVersion, undefined)
  assert.equal(migrateV1Watermark(migrated), migrated)
  const future = { watermarkVersion: WATERMARK_V2 + 1 }
  const message = `La version watermarkVersion ${future.watermarkVersion} est incompatible avec la version prise en charge (${WATERMARK_V2}).`
  assert.throws(() => migrateV1Watermark(future), { message })
  assert.throws(() => observe(future, 'issue:7', 'a'), { message })
})

test('Salle d’état : le premier observe v2 d’une ligne legacy aligne le cursor courant, sans perdre l’ancien pending', () => {
  const migrated = migrateV1Watermark({
    kind: 'issue', seen: { 7: 'old' }, pending: { 7: { at: AT, tries: 1 } },
  })
  const aligned = observe(migrated, 'issue:7', 'h:current', { round: migrated.round + 1 })
  assert.equal(aligned.obs['issue:7'].cursor, 'h:current')
  assert.equal(aligned.obs['issue:7'].delivered.cursor, 'h:current')
  assert.equal(aligned.obs['issue:7'].delivered.at, AT)
  assert.equal(aligned.obs['issue:7'].legacy, undefined)
  assert.equal(aligned.obs['issue:7'].retries, 1)
})

test('Salle d’état : les séquences d’événements aléatoires respectent les invariants de round par ligne et de fusion', () => {
  let state = createWatermarkState()
  let seed = 42
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000 }
  for (let index = 0; index < 200; index += 1) {
    const before = state
    const key = 'issue:' + (1 + Math.floor(random() * 5))
    const cursor = 'h:' + Math.floor(random() * 8)
    const round = state.round + 1
    const choice = Math.floor(random() * 3)
    if (choice === 0) state = observe(state, key, cursor, { round })
    else if (choice === 1) state = deliver(state, key, cursor, { round, at: AT })
    else state = handle(state, key, cursor, { round, at: AT })
    assert.ok(state.round >= before.round)
    for (const row of Object.values(state.obs)) {
      assert.ok(row.round <= state.round)
      if (row.delivered) assert.ok(row.delivered.round <= row.round)
      if (row.handled) assert.ok(row.handled.round <= row.round)
    }
    const merged = mergeWatermarkStates(state, before)
    for (const [rowKey, row] of Object.entries(state.obs)) {
      assert.equal(merged.obs[rowKey].round, row.round)
      if (row.handled) assert.equal(merged.obs[rowKey].handled.round, row.handled.round)
      if (row.delivered) assert.equal(merged.obs[rowKey].delivered.round, row.delivered.round)
    }
  }
})

test('Salle d’état : un cursor déjà acké n’enregistre plus les livraisons en double (défense côté écriture contre l’auto-réveil)', () => {
  let state = observe(createWatermarkState(), 'issue:7', 'C', { round: 1 })
  state = deliver(state, 'issue:7', 'C', { round: 2, at: AT })
  state = handle(state, 'issue:7', 'C', { round: 3, at: AT })
  const before = JSON.stringify(state.obs['issue:7'])
  const after = deliver(state, 'issue:7', 'C', { round: 4, at: AT })
  assert.equal(JSON.stringify(after.obs['issue:7']), before, '★ la livraison en double du même cursor doit être jetée ; delivered.round ne doit pas être poussé')
})

test('Salle d’état : à l’ack, fait converger delivered qui pointe le même cursor', () => {
  let state = observe(createWatermarkState(), 'issue:7', 'C', { round: 1 })
  state = deliver(state, 'issue:7', 'C', { round: 2, at: AT })
  state = handle(state, 'issue:7', 'C', { round: 3, at: AT })
  assert.equal(state.obs['issue:7'].delivered, undefined, '★ une même version déjà traitée ne doit plus laisser « livré non traité »')
})

test('Salle d’état : une ligne legacy handled + undelivered doit converger, sans rester fresh pour toujours (la blessure profonde qui a percé l’audit adversarial)', () => {
  // ⚠️ Ce cas comble « l’angle mort sélectif des tests existants » : la fixture du cas « deliver et observe legacy de même round
  // fusionnés — la ligne ne doit pas rester undelivered » ci-dessous **n’a pas de handled**, ce qui contourne précisément la branche de sortie anticipée de deliver().
  //
  // La forme qui a percé : une ligne legacy produite par la migration v1→v2 (déjà ackée historiquement) qui porte en même temps undelivered.
  // Or undelivered est la marque « réveil obligatoire » du côté décision (decideWatermark la classe dans fresh
  // **avant** le jugement handled). L’ancienne sortie anticipée `if (handled.cursor === position) return state` faisait :
  //   côté décision fresh pour toujours → côté écriture en sortie anticipée pour toujours → delivered jamais écrit, retries constamment à 0, undelivered jamais effacé
  //   ⇒ réveil à chaque cycle, même maxRetries n’arrête pas — le même symptôme que « s’appeler soi-même » signalé par l’utilisateur.
  let state = observe(createWatermarkState(), 'issue:7', 'C', { round: 1 })
  state = handle(state, 'issue:7', 'C', { round: 2, at: AT })
  // simuler un reliquat de migration : handled et undelivered présents en même temps (branche legacy de lib/index.js + migrateV1Watermark)
  state = { ...state, obs: { ...state.obs, 'issue:7': { ...state.obs['issue:7'], undelivered: true } } }

  // livrer une fois : même si handled a le même cursor, cette marque jetable doit être effacée
  const after = deliver(state, 'issue:7', 'C', { round: 3, at: AT })
  assert.equal(after.obs['issue:7'].undelivered, undefined, '★ après la livraison, undelivered doit disparaître, sinon le côté décision reste fresh pour toujours')
  // delivered peut être null (forme initiale de la ligne) ou undefined (supprimé par handle) ; l’essentiel n’est pas un « objet de nouvelle livraison »
  assert.equal(after.obs['issue:7'].delivered ?? null, null, '★ ne pas enregistrer davantage de livraison en double (ne pas pousser delivered)')
  assert.equal(JSON.stringify(after.obs['issue:7'].handled), JSON.stringify(state.obs['issue:7'].handled), '★ handled ne doit pas être modifié')

  // livrer une fois de plus : cette fois il n’y a plus d’undelivered ; doit emprunter le chemin rapide « retour tel quel » (sans même changer d’objet)
  const again = deliver(after, 'issue:7', 'C', { round: 4, at: AT })
  assert.equal(again, after, '★ une ligne déjà convergente repassée doit être retournée telle quelle (plus d’écriture d’état inutile)')
})

test('Salle d’état : la combinaison handled + undelivered produite directement par la migration converge aussi (sans dépendre de la chance des horodatages)', () => {
  // Variante plus dure fournie par l’audit : un état v1 avec pending + lastAcked fait que migrateV1Watermark produit lui-même
  // « handled + undelivered » — sans condition d’horodatage du type « seen antérieur à updated_at ».
  const migrated = migrateV1Watermark({
    v: 1,
    seen: { 5: 'old-cursor' },
    pending: { 5: { tries: 0 } },
    lastAcked: { numbers: ['5'] },
  })
  const row = migrated.obs['issue:5']
  assert.ok(row, 'la ligne issue:5 doit exister après migration')
  assert.ok(row.handled, 'la migration doit préserver le sens « déjà acké »')
  assert.equal(row.undelivered, true, 'la migration doit préserver le sens « en attente de livraison » (c’est précisément la condition préalable qui a permis de percer)')
  const after = deliver(migrated, 'issue:5', row.cursor, { round: 9, at: AT })
  assert.equal(after.obs['issue:5'].undelivered, undefined, '★ après la livraison, il doit converger, sinon la ligne reste fresh pour toujours')
})
