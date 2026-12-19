// Une veille dont la session est morte doit aussi être signalée quand « il n’y a aucune nouvelle entrée ce cycle ».
//
// Bug constaté en vrai (2026-12-03, état réel de cette machine) : deux veilles accrochées à une même session cible,
// l’une signalait « la session n’est plus là », l’autre ne signalait rien — car le contrôle de survie de la session se trouve
// sur le chemin « il y a du contenu à livrer », alors que `fresh.length === 0` fait un `return` un pas avant,
// et remet au passage `deferReason` à null.
//
// La conséquence n’est pas qu’un « affichage incohérent » : une veille dont la session cible a disparu depuis longtemps,
// se blanchit elle-même en état sain ; l’utilisateur ne voit pas qu’elle est morte, pendant qu’elle continue de tourner à vide à chaque interval.
import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir } from './fixtures/tmpdir.mjs'

// Le répertoire d’état doit être isolé dans un répertoire temporaire : sinon on lirait et écrirait le vrai état de ~/.dsh.
process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-gone-empty-poll-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

// Un horodatage contourne le cache de modules : les tests dont le répertoire d’état est isolé ne se contaminent pas entre eux.
const { __test } = await import('../lib/index.js?gone-empty=' + Date.now())
const { DEFAULT_ACK_LABEL } = await import('../lib/watch.js')

/** pollWithItems reçoit un parsed de forme HTTP, pas un tableau nu. */
const parsed = (items) => ({ status: 200, etag: null, body: JSON.stringify(items) })

function makeCtx({ agent }) {
  return {
    tools: { register() {} },
    webServer: { register: () => () => {} },
    agents: {
      currentInitiator: () => ({ id: 's1' }),
      get: () => agent,
    },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
  }
}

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
    filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: false },
    watermarkVersion: 2,
    round: 1,
    obs: {},
    ...over,
  }
  const state = __test.readState()
  state.watchers = state.watchers || {}
  state.watchers[entry.id] = entry
  __test.writeState(state)
  return entry
}

test('La session cible n’est plus là + aucune nouvelle entrée ce cycle → toujours marquer session-missing (ne pas blanchir en sain)', async () => {
  const entry = makeEntry('o/r#gone-empty', {
    // simuler « perdue depuis longtemps » : au-delà du délai de grâce, il doit y avoir erreur immédiate et action applicable
    sessionMissingSince: '2026-12-01T00:00:00.000Z',
  })
  // agent introuvable = la session n’est pas dans l’hôte ; et aucune nouvelle entrée ce cycle
  const ctx = makeCtx({ agent: undefined })

  await __test.pollWithItems(ctx, entry, 60000, parsed([]), null, {
    wake: () => ({ ok: true }),
  })

  const onDisk = entry   // pollWithItems modifie directement l’objet passé ; l’écriture sur disque revient à l’appelant
  assert.equal(onDisk.deferReason, 'session-missing',
    'même sans nouvelle entrée, il faut le signaler, sinon une veille morte se fera passer pour saine')
  assert.ok(String(onDisk.lastError || '').includes('Session introuvable'),
    'Il faut conserver le texte d’erreur « Session introuvable », réel : ' + onDisk.lastError)
  assert.equal(onDisk.lastDeferred, null,
    'c’est une erreur ferme, pas un « report » — elle ne doit pas être écrite dans lastDeferred')
})

test('La session cible est toujours là + aucune nouvelle entrée ce cycle → ne doit pas être marquée à tort session-missing', async () => {
  const entry = makeEntry('o/r#alive-empty', {
    sessionMissingSince: '2026-12-01T00:00:00.000Z',
  })
  const ctx = makeCtx({ agent: { status: 'idle', followup: () => {} } })

  await __test.pollWithItems(ctx, entry, 60000, parsed([]), null, {
    wake: () => ({ ok: true }),
  })

  const onDisk = entry   // idem : on asserte l’objet veille en mémoire
  assert.notEqual(onDisk.deferReason, 'session-missing',
    'une veille dont la session est vivante ne doit pas être jugée à tort absente (cas inverse)')
  assert.equal(onDisk.sessionMissingSince, null,
    'quand la session revient, il faut effacer « depuis quand elle est manquante », sinon la prochaine fois sera signalée à tort comme perdue depuis longtemps')
})
// ── Session archivée → la veille se désactive automatiquement (instruction utilisateur du 2026-12-04)──────────────────
// Texte original : « la session a été archivée, ce prouve que l’utilisateur a fait l’archivage de lui-même, SuperAgent doit donc s’arrêter en conséquence ».
// Auparavant, on se contentait d’une erreur invitant l’utilisateur à faire watch_stop à la main — c’est refiler aux humains ce que le plugin doit faire.
test('La session disparaît assez longtemps → cette veille se désactive automatiquement, au lieu de se contenter d’une erreur en attendant le ménage de l’utilisateur', async () => {
  const { autoStopMissingSession } = await import('../lib/watch.js')
  const entry = makeEntry('o/r#auto-stop', {
    // très au-delà du délai de grâce (en vrai sur cette machine, une veille était manquante depuis 2801 minutes et continuait de tourner à vide)
    sessionMissingSince: '2026-12-01T00:00:00.000Z',
  })
  const ctx = makeCtx({ agent: undefined })

  await __test.pollWithItems(ctx, entry, 60000, parsed([]), null, { wake: () => ({ ok: true }) })

  assert.equal(entry.enabled, false, 'la session a disparu, la veille doit s’arrêter toute seule (archivage par l’utilisateur ≠ lui faire refaire le ménage à la main)')
  assert.equal(entry.autoStopReason, 'session-missing', 'il faut laisser la trace de « qui a arrêté », pour distinguer une pause volontaire de l’utilisateur')
  assert.ok(entry.autoStoppedAt, 'l’instant de la désactivation doit être noté')
  assert.ok(entry.autoStopGoneMin >= 60, 'depuis combien de temps elle est manquante doit être noté')
  // conservée et pas supprimée : l’utilisateur a peut-être seulement archivé temporairement ; après reprise, un resume suffit
  assert.ok(__test.readState().watchers['o/r#auto-stop'], 'désactivé ne veut pas dire supprimé — l’entrée doit encore exister')

  // la fonction pure elle-même : ne lève pas quand un argument manque, peut être rappelée (idempotente)
  const again = autoStopMissingSession(entry, 120)
  assert.equal(again.changed, true)
  assert.equal(autoStopMissingSession(null, 120).changed, false)
})

test('La session n’a disparu que temporairement (redémarrage de l’hôte) → ne doit pas être arrêtée à tort', async () => {
  const entry = makeEntry('o/r#short-gone', {
    // manquante depuis quelques minutes, au-delà du délai de grâce mais sans atteindre 1 heure
    sessionMissingSince: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
  })
  const ctx = makeCtx({ agent: undefined })

  await __test.pollWithItems(ctx, entry, 60000, parsed([]), null, { wake: () => ({ ok: true }) })

  assert.notEqual(entry.enabled, false,
    'quand un redémarrage de l’hôte rend la session temporairement introuvable, il ne faut pas arrêter la veille — cela forcerait l’utilisateur à la restaurer à la main à chaque redémarrage')
})
