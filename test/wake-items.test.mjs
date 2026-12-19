// Le popover doit afficher « quel élément a été réveillé en dernier » (dépôt → numéro + titre + type + heure).
//
// Les données viennent de entry.lastWakeItem : le réveil n’est enregistré qu’**après un
// envoi réellement effectué** ; en cas d’échec, le lot précédent est conservé — on ne doit
// pas présenter du « non envoyé » comme du « traité ». Ce cas passe par le chemin d’envoi
// réel (pollWithItems). Un seul élément est enregistré (listed[0], batchFresh étant déjà
// trié par priorité décroissante) ; le nombre est laissé à lastWakeCount.
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'
import test from 'node:test'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-item-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '5'

const { __test, apply } = await import('../lib/index.js')

function makeCtx(agent) {
  return {
    tools: { register: () => {} },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => agent },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const makeEntry = (id = 'o/r#s1', extra = {}) => ({
  id,
  repo: id.split('#')[0],
  provider: 'github',
  sessionId: 's1',
  intervalSec: 60,
  enabled: true,
  observe: false,
  seen: {},
  lastReported: {},
  cursor: null,
  filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: false },
  ...extra,
})

/** pollWithItems relit les entrées sur disque (détection pause/suppression) : les entrées de test doivent donc d’abord être persistées. */
function persist(entry) {
  const state = __test.readState()
  state.watchers = state.watchers || {}
  state.watchers[entry.id] = entry
  __test.writeState(state)
  return entry
}

const parsed = (items) => ({ status: 200, etag: null, body: JSON.stringify(items) })

const issue = (n, extra = {}) => ({
  number: n,
  title: 'Titre ' + n,
  state: 'open',
  user: { login: 'u' },
  labels: [],
  assignees: [],
  html_url: 'https://github.com/o/r/issues/' + n,
  updated_at: new Date().toISOString(),
  ...extra,
})

test('Après l’envoi du réveil, enregistrer l’élément de priorité la plus élevée (pas tout le lot, et encore moins le dernier)', async () => {
  // Ce que le client demande, c’est « quel élément est en cours maintenant ». batchFresh est trié par priorité décroissante : la tête est celle en cours de traitement.
  const sent = []
  const ctx = makeCtx({ status: 'idle', followup: (msg) => sent.push(msg) })
  apply(ctx)
  // batchLimit=10, 12 éléments d’un coup : celui « reopened » a la priorité la plus élevée (priorityScore +100)
  const items = [
    issue(100, { title: 'Connexion 500', state_reason: 'reopened' }),
    ...Array.from({ length: 11 }, (_, i) => issue(101 + i, { title: 'Titre ' + (101 + i) })),
  ]
  const entry = persist(makeEntry('o/r#s1', { batchLimit: 10 }))
  await __test.pollWithItems(ctx, entry, 60000, parsed(items))
  await wait(80)

  assert.equal(sent.length, 1, 'Doit réellement être envoyé une fois (sinon tout enregistrement est faux)')
  assert.equal(entry.lastWakeCount, 12, '12 nouveaux éléments ce tour : le popover lit cette valeur pour « N éléments au total », pas la longueur du tableau')
  assert.deepEqual(entry.lastWakeItem, { number: '100', title: 'Connexion 500', kind: 'issue' },
    'Seul l’élément de priorité la plus élevée est enregistré (prendre la queue ferait passer #110 pour « en cours de traitement »)')
  assert.equal(entry.lastWakeItems, undefined, 'Le tableau complet du lot n’est plus persisté : 20 veilleuses feraient dépasser à /state la barrière des 50 Ko')
})

test('Le titre est tronqué par point de code, sans couper un emoji en deux', async () => {
  const ctx = makeCtx({ status: 'idle', followup: () => {} })
  apply(ctx)
  const longEntry = persist(makeEntry('o/long#s1'))
  await __test.pollWithItems(ctx, longEntry, 60000, parsed([issue(7, { title: 'x'.repeat(500) })]))
  await wait(80)
  assert.equal(longEntry.lastWakeItem.title.length, 60, 'Le titre est tronqué à 60 caractères')

  // 59 ASCII + 1 emoji (2 unités UTF-16) : tronquer à 60 en UTF-16 laisserait un surrogate
  // haut isolé, rendu comme � (le client voit du texte corrompu, pas un titre)
  const emojiEntry = persist(makeEntry('o/emoji#s1'))
  await __test.pollWithItems(ctx, emojiEntry, 60000, parsed([issue(8, { title: 'x'.repeat(59) + '😀' })]))
  await wait(80)
  const title = emojiEntry.lastWakeItem.title
  assert.equal(Array.from(title).length, 60, 'Tronqué à 60 par point de code : ' + title.length)
  assert.ok(title.endsWith('😀'), 'L’emoji ne doit pas être coupé en deux') 
})

test('En cas d’échec réel de l’envoi, conserver le lot précédent (ne pas présenter du non-envoi comme du traité)', async () => {
  const okCtx = makeCtx({ status: 'idle', followup: () => {} })
  apply(okCtx)
  const entry = persist(makeEntry('o/fail#s1'))
  await __test.pollWithItems(okCtx, entry, 60000, parsed([issue(20, { title: 'Lot précédent' })]))
  await wait(80)
  const firstBatch = entry.lastWakeItem
  assert.deepEqual(firstBatch, { number: '20', title: 'Lot précédent', kind: 'issue' })

  // Deuxième envoi réellement en échec : followup lève une erreur (status reste idle — s’il
  // était écrit running, decideWake ferait un return anticipé, le callback d’échec de
  // wakeMerged ne s’exécuterait pas du tout et ce cas deviendrait un faux positif)
  const failCtx = makeCtx({ status: 'idle', followup: () => { throw new Error('gh: HTTP 502 (passerelle)') } })
  apply(failCtx)
  await __test.pollWithItems(failCtx, entry, 60000, parsed([
    issue(21, { title: 'Nouveau lot 1', updated_at: new Date(Date.now() + 60000).toISOString() }),
    issue(22, { title: 'Nouveau lot 2', updated_at: new Date(Date.now() + 90000).toISOString() }),
    issue(23, { title: 'Nouveau lot 3', updated_at: new Date(Date.now() + 120000).toISOString() }),
  ]))
  await wait(80)

  assert.equal(entry.events.at(-1).kind, 'wake-failed')
  assert.match(entry.events.at(-1).text, /Échec du réveil/)
  assert.deepEqual(entry.lastWakeItem, firstBatch, 'Le tour en échec ne doit pas écraser le lot précédent')
  assert.equal(String(entry.lastWake).indexOf('failed'), 0, 'L’échec doit être consigné fidèlement : ' + entry.lastWake)
  // Les deux tours doivent avoir des nombres différents (1 contre 3) : la version précédente du
  // cas mettait 1 élément pour le succès et 1 pour l’échec ; on ne voyait pas le count être
  // écrasé par le lot en échec — c’est exactement ce que la revue externe a pointé : « une
  // cohérence maintenue à la main masquait les deux tours réels, dans l’ordre ».
  assert.equal(entry.lastWakeCount, 1, 'Le nombre conserve le lot précédent avec lastWakeItem (le lot en échec n’écrase pas)')
})

test('Null tant qu’aucun réveil n’a eu lieu (ancien fichier d’état / nouvelle entrée) ; le client ne rend rien d’après cette valeur', async () => {
  const entry = persist(makeEntry('o/never#s1'))
  const state = __test.readState()
  assert.equal(state.watchers['o/never#s1'].lastWakeItem, undefined, 'Une nouvelle entrée ne doit pas avoir une valeur qui sort de nulle part')
  assert.equal(entry.lastWakeItem, undefined)
})

test('Une session devenue occupée au moment de la remise produit un report et aucun échec', async () => {
  const ctx = makeCtx({ status: 'idle', followup: () => { throw new Error('agent busy (running)') } })
  apply(ctx)
  const entry = persist(makeEntry('o/attente#s1'))
  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(87, { title: 'Remise différée' })]))
  await wait(80)
  assert.equal(__test.wakeQueueCount('s1', ctx), 1)
  assert.equal(entry.history.at(-1).ok, false)
  assert.equal(entry.events.at(-1).kind, 'wake-deferred')
  assert.match(entry.events.at(-1).text, /Session occupée/)
  assert.ok(!entry.lastError)
})
