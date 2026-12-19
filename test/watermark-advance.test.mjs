// Cas « le watermark avance aux moments sûrs » (2026-12-06, task-41).
//
// ## Scene
//
// Le Hub a réveillé trois cycles de suite le même lot d’entrées, alors que leurs `acked` contenaient déjà les marques de traitement et que `obs` avait aussi `handled` :
//
// ```
// magpie-croli       acked 3,4,5,6,7,13   cursor: null
// magpie-monkeycode  acked 11,13          cursor: null
// ```
//
// ## Vraie cause racine (**ce n’est pas** `cursor: null`)
//
// L’axiome 1 de `docs/architecture.fr.md` est clair : si une entrée est fraîche, **cela ne dépend
// que du cursor de cette entrée elle-même et de ses enregistrements de livraison/traitissement** ; le watermark global ne sert qu’à la première synchronisation. Donc `entry.cursor === null`
// est la forme normale de la v2 ; le zéro résultat de `grep 'entry.cursor = ' lib/index.js` **n’est pas** un défaut.
//
// La vraie panne est dans la moitié « lecture » : `watch_ack` passe par `readState()` → modifie le disque → `writeState()`,
// il prend l’entrée sur le disque, **ne touche jamais à l’objet `entry` dans la fermeture du timer** ; tandis que le chemin de sondage issue n’écrit
// qu’après un réveil réussi et **ne relit jamais avant de juger**. D’où :
//
// ```
// 01:07:07  réveil #11             → obs mémoire : delivered={cursor:C, round:8}, handled=null
// 01:08:31  watch_ack #11 de la session → écrit seul le disque : handled={cursor:C, round:8}
// 01:26:48  cycle suivant après cooldown (180 s) → le jugement lit ce snapshot mémoire périmé ⇒ handled invisible
//                                   ⇒ le même cursor tombe dans retry ⇒ réveil une fois de plus
// 01:27:16  deuxième réveil        → livraison en double du même cursor, retries 1→2, delivered.round poussé
// ensuite      retries épuisés ⇒ exhausted ⇒ cette entrée devient silencieuse pour toujours
// ```
//
// Le vrai `watchers.json` en machine a exactement cette forme : `issue:13` a à la fois
// `handled.round=7` et `delivered.round=19, retries=2` ; dans `history`, les réveils de 01:07:07 et
// 01:26:48 concernent **les mêmes numéros**. Le chemin des gardes PR (`pollPrOnce`) a depuis longtemps un `afterFlush`
// qui relit `obs`/`round` ; le chemin issue l’avait oublié — le même état a deux fraîcheurs selon les deux chemins.
//
// ## Trois invariants (verrouillés un par un dans ce fichier)
//
// 1. **lot entier listé + tout ack ⇒ le cycle suivant juge `unchanged`**, plus de réveil (`retries` ne grandit pas).
// 2. **le scénario #131 ne se reproduit pas** : un ack unitaire ne doit pas rendre silencieuses pour toujours les entrées qui ce cycle « n’apparaissent que dans N autres »
//    (2026-11-20 en vrai : l’ack #133 a poussé le cursor à 17:30, alors que le updated_at de #131 est 13:09).
// 3. **quand cap / busy bloque, le watermark ne doit pas avancer** : ce cycle-là, aucun fresh n’a été consommé,
//    avancer revient à « accumuler = jeter ».
//
// Les trois tapent directement `__test.pollWithItems` (entrée de production) : jugement, livraison, règlement — le même code,
// sans construire une implémentation parallèle pour tester.
import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-watermark-advance-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

const { __test, apply } = await import('../lib/index.js?watermark-advance=' + Date.now())
const { issueCursor } = await import('../lib/rooms/data-provider.js')
const { handle } = await import('../lib/rooms/watermark-state.js')
const { DEFAULT_ACK_LABEL } = await import('../lib/watch.js')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const parsed = (items) => ({ status: 200, etag: null, body: JSON.stringify(items) })

const issue = (n, over = {}) => ({
  number: n,
  title: 't' + n,
  body: '',
  state: 'open',
  user: { login: 'u' },
  labels: [],
  assignees: [],
  comments: 0,
  html_url: 'https://github.com/o/r/issues/' + n,
  updated_at: '2026-12-01T00:00:00Z',
  ...over,
})

function makeCtx() {
  const agent = { status: 'idle', followup: () => {} }
  return {
    tools: { register() {} },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => agent },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
  }
}

/** `pollWithItems` relit les entrées sur le disque (pause / suppression / jugement du watermark) : chaque veille est d’abord écrite sur le disque. */
function makeEntry(id, over = {}) {
  const entry = {
    id,
    repo: 'o/r',
    provider: 'github',
    sessionId: 's1',
    intervalSec: 60,
    enabled: true,
    observe: false,
    ackLabel: DEFAULT_ACK_LABEL,
    batchLimit: 5,
    wakeTimes: [],
    history: [],
    acked: {},
    seen: {},
    filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: false },
    watermarkVersion: 2,
    round: 0,
    obs: {},
    cursor: null,
    ...over,
  }
  const state = __test.readState()
  state.watchers = state.watchers || {}
  state.watchers[entry.id] = entry
  __test.writeState(state)
  return entry
}

/**
 * Stub de réveil : rappelle `onSettled` de façon **synchrone**, avec un court délai pour éviter la fenêtre de fusion `WAKE_WINDOW_MS`.
 * Les trois paramètres sont indispensables — omettre `onSettled` équivaut à « jamais d’accusé de réception », `advanceWatermark` ne tient pas.
 */
function captureWake(sent) {
  return (ctx, sessionId, text, onSettled) => {
    sent.push(text)
    if (onSettled) onSettled({ ok: true })
    return { ok: true }
  }
}

/**
 * Simule le vrai `watch_ack` : **écrit seulement le disque**, ne touche pas à l’`entry` dans la fermeture du timer.
 *
 * C’est le point clé de cette panne : il faut le reproduire fidèlement par le chemin réel — faire directement `Object.assign(entry, handle(...))`
 * supprimerait la prémisse « l’entry mémoire est en retard sur le disque » et le cas resterait vert pour toujours (il ne bloquerait pas la régression).
 * Ici on passe par `readState()` / `writeState()`,
 * exactement la même forme que le `live = readState().watchers[id]` de `watch_ack`.
 */
function ackOnDisk(id, numbers, cursors) {
  const disk = __test.readState()
  const live = disk.watchers[id]
  assert.ok(live, 'avant l’ack, cette veille doit déjà être sur le disque')
  for (const number of numbers) {
    const cursor = cursors[number]
    assert.ok(cursor, '#' + number + ' doit avoir un cursor connu')
    live.acked = { ...(live.acked || {}), [String(number)]: { at: new Date().toISOString(), note: 'ok' } }
    Object.assign(live, handle(live, 'issue:' + number, cursor, { round: live.round + 1 }))
  }
  __test.writeState(disk)
  return __test.readState().watchers[id]
}

const cursorsOf = (items) => Object.fromEntries(
  items.map((item) => [item.number, issueCursor(item, { ackLabel: DEFAULT_ACK_LABEL })]),
)

test('avancée du watermark : lot entier listé + tout ack ⇒ le cycle suivant juge unchanged, plus de réveil', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const entry = makeEntry('o/batch#s1')
  const items = [issue(11), issue(13), issue(17)]
  const cursors = cursorsOf(items)

  // tour 1 : les trois sont listés dans le corps et livrés ⇒ delivered est écrit dans leur propre ligne (commitV2Listed).
  await __test.pollWithItems(ctx, entry, 60000, parsed(items), null, { wake: captureWake(sent) })
  await wait(40)
  assert.equal(sent.length, 1, 'le tour 1 doit réveiller une fois : ' + (sent[0] || '').split('\n')[0])
  assert.deepEqual(
    Object.keys(entry.obs || {}).sort(),
    ['issue:11', 'issue:13', 'issue:17'],
    'lot entier listé ⇒ les trois doivent soumettre delivered',
  )
  const roundsAfterWake = Object.fromEntries(
    Object.entries(entry.obs).map(([key, row]) => [key, Number(row.delivered && row.delivered.round) || 0]),
  )

  // la session acke tout ce lot — par le chemin réel « écriture disque seule ».
  const afterAck = ackOnDisk(entry.id, [11, 13, 17], cursors)
  for (const number of [11, 13, 17]) {
    const row = afterAck.obs['issue:' + number]
    assert.ok(row.handled, '#' + number + ' : son ack doit être écrit dans handled')
    assert.equal(row.handled.cursor, cursors[number], '#' + number + ' : le handled.cursor est l’empreinte de l’instant du traitement')
  }
  // assertion de prémisse : l’entry dans la fermeture du timer **est bien en retard sur le disque** (sinon ce cas ne testerait pas la vraie panne).
  assert.equal(
    Object.values(entry.obs).filter((row) => row.handled).length,
    0,
    'prémisse : l’ack ne touche pas à l’entry mémoire du tick — il ne devrait y avoir aucune ligne handled en mémoire à ce stade',
  )

  // tour 2 : plus rien de nouveau sur GitHub. **aucun réveil ne doit se produire.**
  sent.length = 0
  await __test.pollWithItems(ctx, entry, 60000, parsed(items), null, { wake: captureWake(sent) })
  await wait(40)
  assert.equal(sent.length, 0, 'lot entier déjà acké ⇒ le cycle suivant doit juger unchanged ; en réalité, un réveil a eu lieu une fois de plus : '
    + (sent[0] || '').split('\n')[0])
  assert.equal(entry.deferReason, null, 'zéro réveil ne veut pas dire « reporté » : deferReason doit rester null')

  // le tour 2 ne doit pas pousser retries : c’est le signal d’une « livraison en double ». Avant le correctif, il passait de 1 à 2 ici.
  // `row.round` avance normalement avec la fusion des ack (LWW par ligne : on prend le tour de traitement le plus tardif), donc on compare ici
  // **delivered.round** — lui, ne pousse que lors d’une vraie livraison en double.
  for (const number of [11, 13, 17]) {
    const row = entry.obs['issue:' + number]
    assert.equal(Number(row.retries) || 0, 0, '#' + number + ' : les retries ne doivent pas grandir (une livraison en double les pousserait vers exhausted)')
    assert.equal(Number(row.delivered && row.delivered.round) || 0, roundsAfterWake['issue:' + number],
      '#' + number + ' : le delivered.round ne doit pas être poussé par une livraison en double')
    assert.ok(row.handled, '#' + number + ' : doit rester handled (la conclusion de l’ack ne doit pas être effacée par le cycle suivant)')
  }

  // tour 3 : un cycle de plus, toujours pas de réveil — « un cycle sans réveil » peut n’être qu’un cooldown ; deux cycles sans réveil, c’est la convergence stable.
  sent.length = 0
  await __test.pollWithItems(ctx, entry, 60000, parsed(items), null, { wake: captureWake(sent) })
  await wait(40)
  assert.equal(sent.length, 0, 'les deux cycles consécutifs doivent juger unchanged')
})

test('avancée du watermark : le scénario #131 ne se reproduit pas — un ack unitaire ne doit pas rendre silencieuses pour toujours les entrées non listées', async () => {
  // 2026-11-20 en vrai (iJetLi/dsh-providers-hub) : une veille batchLimit=2, un cycle avec 5 activités
  // ne met que les deux premières dans le corps ; la PR #131 n’apparaît que dans la ligne « (3 autres · …) ». Une fois le traitement du corps terminé,
  // la session acke le #133, le watermark est poussé à l’instant (17:30), alors que le updated_at de #131 est 13:09
  // ⇒ silencieuse pour toujours dès lors, sans qu’aucune étiquette ne soit posée.
  //
  // Ce cas garde deux choses :
  //   (a) un ack unitaire **ne pousse aucun** watermark de page entière (`entry.cursor` reste null, les autres lignes ne bougent pas) ;
  //   (b) les entrées qui n’apparaissent que dans « autres » **doivent** revenir dans le corps au cycle suivant.
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  const entry = makeEntry('o/unlisted#s1', { batchLimit: 2 })
  const items = [
    issue(134, { updated_at: '2026-11-20T14:31:52.000Z' }),
    issue(133, { updated_at: '2026-11-20T13:22:37.000Z' }),
    issue(132, { updated_at: '2026-11-20T13:22:12.000Z' }),
    issue(131, { updated_at: '2026-11-20T13:09:06.000Z' }),
    issue(130, { updated_at: '2026-11-20T09:06:59.000Z' }),
  ]
  const cursors = cursorsOf(items)

  await __test.pollWithItems(ctx, entry, 60000, parsed(items), null, { wake: captureWake(sent) })
  await wait(40)
  assert.equal(sent.length, 1, 'le tour 1 doit réveiller une fois')
  assert.match(sent[0], /3 autres/, 'forme de la scene réelle : #131 n’apparaît que dans la ligne « N autres »')
  assert.equal(entry.obs['issue:131'], undefined, '#131 non listé ne doit pas écrire delivered en avance')

  // la session ne traite que les deux entrées du corps (#134 / #133) — dans la vraie vie, personne n’acke une entrée qu’il n’a pas vue.
  const cursorBefore = entry.cursor
  ackOnDisk(entry.id, [134, 133], cursors)

  const afterAck = __test.readState().watchers[entry.id]
  assert.equal(
    afterAck.cursor,
    cursorBefore,
    'un ack unitaire (ici deux) ne doit pas lever le watermark de toute la page — dans la v2, l’action « cursor de page entière » n’existe pas ; il doit garder sa valeur',
  )
  assert.equal(afterAck.obs['issue:131'], undefined, 'l’ack ne doit pas écrire une baseline sortie de nulle part pour une entrée non listée')
  assert.ok(afterAck.obs['issue:134'].handled, 'l’ack de #134 s’écrit normalement dans sa propre ligne')

  // tour 2 : aucune nouvelle activité sur GitHub. **#131 / #132 / #130 qui n’apparaissent que dans « autres » doivent revenir dans le corps.**
  sent.length = 0
  await __test.pollWithItems(ctx, entry, 60000, parsed(items), null, { wake: captureWake(sent) })
  await wait(40)
  assert.equal(sent.length, 1, 'le tour 2 doit réveiller une fois de plus pour les entrées non listées (sinon c’est le silence permanent)')
  assert.match(sent[0], /#131 \[ouvert\]/, '#131 doit revenir dans une ligne du corps — un ack unitaire ne doit pas le juger comme ancienne')
  assert.ok(entry.obs['issue:131'] && entry.obs['issue:131'].delivered,
    'ce n’est qu’après le tour 2 que #131 soumet delivered')
})

test('avancée du watermark : quand cap bloque, le watermark ne doit pas avancer ; le cycle suivant livre normalement', async () => {
  const sent = []
  const ctx = makeCtx()
  apply(ctx)
  // limite horaire de 1, déjà consommée ⇒ ce cycle sera forcément bloqué par cap-watcher.
  const entry = makeEntry('o/cap#s1', { maxWakesPerHour: 1, wakeTimes: [Date.now()] })
  const items = [issue(21), issue(22)]
  const cursors = cursorsOf(items)

  await __test.pollWithItems(ctx, entry, 60000, parsed(items), null, { wake: captureWake(sent) })
  await wait(40)

  assert.equal(sent.length, 0, 'cap plein : aucun réveil ne doit se produire')
  assert.equal(entry.deferReason, 'cap-watcher', 'la vraie raison doit être notée (le panneau s’en sert pour distinguer « en attente » et « demande attention »)')
  // aucune ligne delivered ne doit être soumise : ce cycle-là, aucun fresh n’a été consommé ; pousser revient à « accumuler = jeter »
  // (même famille de problème que le piège nº 2 d’AGENTS).
  assert.deepEqual(
    Object.keys(entry.obs || {}),
    [],
    'quand cap bloque, aucune entrée ne doit recevoir de delivered — le watermark doit rester sur place : ' + JSON.stringify(entry.obs || {}),
  )

  // la session acke à ce moment une entrée **dont elle n’a jamais été notifiée** (déjà vu en vrai : un autre indice dans la boîte de réception).
  // Cela ne doit pas avaler tout le lot. Avant le correctif, le commentaire ici disait « ne pousser que si pending est vide », or le cycle bloqué par cap
  // avait de toute façon un pending vide ⇒ un ack quelconque suffisait à juger toute la page comme ancienne.
  const disk = __test.readState()
  const live = disk.watchers[entry.id]
  live.acked = { 21: { at: new Date().toISOString(), note: 'manual' } }
  Object.assign(live, handle(live, 'issue:21', cursors[21], { round: live.round + 1 }))
  __test.writeState(disk)
  assert.deepEqual(
    Object.keys(__test.readState().watchers[entry.id].obs || {}).sort(),
    ['issue:21'],
    'l’ack n’écrit que sa propre ligne ; il ne doit pas créer de ligne pour les autres entrées de la même page',
  )

  // après la fenêtre de limite, les deux doivent être livrés normalement — surtout #22, qui n’a jamais été notifié.
  entry.wakeTimes = []
  sent.length = 0
  await __test.pollWithItems(ctx, entry, 60000, parsed(items), null, { wake: captureWake(sent) })
  await wait(40)
  assert.equal(sent.length, 1, 'après la fenêtre de cap, le réveil doit se produire normalement : ' + (sent[0] || '').split('\n')[0])
  assert.match(sent[0], /#22 \[ouvert\]/, '#22 n’a jamais été livré : il doit apparaître dans le corps (sans être avalé par l’effet de l’ack)')
  // #21 est déjà acké jusqu’à « l’empreinte courante » ⇒ il doit être jugé handled, plus de notification en double.
  assert.doesNotMatch(sent[0], /#21 \[ouvert\]/, '#21 est déjà acké jusqu’à l’empreinte courante : il ne devrait plus être listé une fois de plus')
  assert.ok(entry.obs['issue:22'] && entry.obs['issue:22'].delivered, 'ce n’est qu’à ce cycle que #22 soumet delivered')
})
