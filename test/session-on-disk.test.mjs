// Adaptation française des tests de MYCF711, dsh-session-superagent #207, #225 et #227 (e6e2b1b).
// Les doubles de DSH remplacent les points d’injection globaux pour tester les véritables appels aux services.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { tempDir } from './fixtures/tmpdir.mjs'
process.env.DSH_SUPERAGENT_STATE = tempDir('superagent-on-disk-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
const home = tempDir('superagent-on-disk-home-')
process.env.DSH_HOME = home

const { __test } = await import('../lib/index.js?on-disk=' + Date.now())
const { DEFAULT_ACK_LABEL } = await import('../lib/watch.js')

function seedSessionOnDisk(sessionId, group = 'group-a') {
  const dir = join(home, 'sessions', group, sessionId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), Buffer.from('zstd-placeholder'))
  return dir
}

const sessionExistsOnDisk = id => ['stored', 'uncertain'].includes(__test.localSessionEvidence(id))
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
test.beforeEach(() => { __test.resetSessionIndex() })

test('Une session déchargée reste sur disque après un redémarrage, sans désactiver la veille', async () => {
  const sessionId = 'session-still-on-disk'
  seedSessionOnDisk(sessionId)
  __test.resetSessionIndex()

  const entry = makeEntry('o/r#on-disk', {
    sessionId,
    sessionMissingSince: new Date(Date.now() - 7 * 86400000).toISOString(),
  })
  const ctx = makeCtx({ agent: undefined })

  await __test.pollWithItems(ctx, entry, 60000, parsed([]), null, { wake: () => ({ ok: true }) })
  assert.notEqual(entry.deferReason, 'session-missing',
    'Le journal interdit de conclure à une disparition.')
  assert.notEqual(entry.enabled, false,
    'Une session conservée sur disque ne doit pas faire arrêter les veilles.')
  assert.equal(entry.autoStopReason, undefined,
    'Une veille active n’a aucun motif d’arrêt.')
  assert.ok(!String(entry.lastError || '').includes('Session introuvable'),
    'Diagnostic erroné reçu, ' + entry.lastError)
  assert.equal(entry.deferReason, 'session-on-disk', 'Le panneau doit distinguer une session déchargée.')
  assert.ok(String(entry.lastDeferred).includes('disque'),
    'La présence du journal doit être explicite. Message reçu, ' + entry.lastDeferred)
  assert.ok(!String(entry.lastDeferred).includes('archivée ou supprimée'),
    'Le journal ne permet pas de conclure à une suppression.')
  assert.ok(!String(entry.lastDeferred).includes('watch_stop'),
    'Ne pas suggérer de supprimer une veille qui reprendra au prochain réveil.')
  assert.equal(entry.sessionMissingSince, null,
    'Réinitialiser la durée d’absence.')
})

test('Une session absente de la mémoire et du stockage suit la procédure d’arrêt', async () => {
  const entry = makeEntry('o/r#really-gone', {
    sessionId: 'session-never-existed-anywhere',
    sessionMissingSince: new Date(Date.now() - 7 * 86400000).toISOString(),
  })
  const ctx = makeCtx({ agent: undefined })

  await __test.pollWithItems(ctx, entry, 60000, parsed([]), null, { wake: () => ({ ok: true }) })
  assert.equal(entry.deferReason, 'session-missing',
    'Signaler une session réellement absente.')
  assert.ok(String(entry.lastError || '').includes('Session introuvable'),
    'Conserver le diagnostic de disparition. Message reçu, ' + entry.lastError)
  assert.equal(entry.enabled, false,
    'Une semaine d’absence confirmée doit provoquer l’arrêt.')
  assert.equal(entry.autoStopReason, 'session-missing', 'Conserver sa raison.')
  assert.ok(String(entry.lastError).includes('archivée ou supprimée'),
    'Informer de l’arrêt après une disparition durable. Message reçu, ' + entry.lastError)
})

test('Une session en mémoire reste disponible', async () => {
  const entry = makeEntry('o/r#in-memory', {
    sessionId: 'session-in-memory',
    sessionMissingSince: new Date(Date.now() - 7 * 86400000).toISOString(),
  })
  const ctx = makeCtx({ agent: { status: 'idle', followup: () => {} } })

  await __test.pollWithItems(ctx, entry, 60000, parsed([]), null, { wake: () => ({ ok: true }) })

  assert.notEqual(entry.deferReason, 'session-missing', 'Une session chargée n’est pas manquante.')
  assert.equal(entry.sessionMissingSince, null, 'Réinitialiser la durée d’absence dès le retour en mémoire.')
  assert.notEqual(entry.enabled, false, 'Une session active conserve sa veille.')
  assert.equal(entry.deferReason, null,
    'La session est déjà chargée.')
})

test('Les recherches sur disque réutilisent l’index pendant une minute', () => {
  const sessionId = 'session-cache-probe'
  seedSessionOnDisk(sessionId, 'group-cache')
  __test.resetSessionIndex()
  assert.equal(sessionExistsOnDisk(sessionId), true, 'Le journal doit être détecté.')
  const afterFirst = __test.sessionIndexBuilds()
  assert.equal(afterFirst, 1, 'Nombre initial de constructions attendu, un. Reçu, ' + afterFirst)
  for (let i = 0; i < 50; i += 1) {
    assert.equal(sessionExistsOnDisk(sessionId), true, 'Le résultat reste stable pendant une minute.')
  }
  assert.equal(__test.sessionIndexBuilds(), afterFirst,
    'Une minute de cache évite de relire toute l’arborescence à chaque sondage.')
  for (let i = 0; i < 50; i += 1) {
    assert.equal(sessionExistsOnDisk('session-not-here-at-all'), false,
      'Un résultat négatif doit aussi être stable.')
  }
  assert.equal(__test.sessionIndexBuilds(), afterFirst,
    'Les échecs de recherche ne doivent pas invalider l’index.')
})
test('Si le stockage actif indique une absence, un ancien journal ne protège plus la veille', async () => {
  const sessionId = 'session-shortcircuit'
  seedSessionOnDisk(sessionId, 'group-short')
  __test.resetSessionIndex()

  assert.equal(sessionExistsOnDisk(sessionId), true, 'Le fichier de départ est bien présent.')

  const ctx = makeCtx({ agent: undefined })
  ctx.sessionPersistence = { stat: async () => undefined }
  try {
    assert.equal((await __test.sessionPresence(ctx, sessionId)).state, 'absent', 'La réponse du stockage actif doit prévaloir.')

    const entry = makeEntry('o/r#shortcircuit', {
      sessionId,
      sessionMissingSince: new Date(Date.now() - 7 * 86400000).toISOString(),
    })
    await __test.pollWithItems(ctx, entry, 60000, parsed([]), null, { wake: () => ({ ok: true }) })
    assert.equal(entry.deferReason, 'session-missing',
      'L’absence confirmée réactive la détection des sessions manquantes.')
    assert.equal(entry.enabled, false, 'La durée d’absence justifie l’arrêt.')
  } finally {
    delete ctx.sessionPersistence
  }
  __test.resetSessionIndex()
  assert.equal(sessionExistsOnDisk(sessionId), true, 'Après retrait de la simulation, le journal est de nouveau détecté.')
})

test('Une notification attend quand la session est conservée sur disque sans agent disponible', async () => {
  const sessionId = 'session-on-disk-delivery'
  seedSessionOnDisk(sessionId, 'group-delivery')
  __test.resetSessionIndex()

  const entry = makeEntry('o/r#on-disk-delivery', {
    sessionId,
    sessionMissingSince: new Date(Date.now() - 7 * 86400000).toISOString(),
    obs: {},
  })
  const ctx = makeCtx({ agent: undefined })
  let woke = 0
  const item = { number: 11, title: 'x', user: { login: 'a' }, updated_at: '2026-12-09T00:00:00Z', html_url: 'u', state: 'open' }

  await __test.pollWithItems(ctx, entry, 60000, parsed([item]), null, {
    wake: () => { woke += 1; return { ok: true } },
  })

  assert.equal(woke, 0, 'Ne pas confirmer une livraison sans canal de remise.')
  assert.notEqual(entry.enabled, false,
    'Ne pas désactiver la veille lors d’une notification à une session déchargée.')
  assert.ok(!String(entry.lastError || '').includes('Session introuvable'),
    'Diagnostic erroné reçu, ' + entry.lastError)
  assert.equal(entry.deferReason, 'session-on-disk', 'Signaler que la session reste à charger.')
})

test('Une session du stockage SQLite facultatif peut conserver un bail sans journal JSONL local', async () => {
  const sessionId = 'session-03-sqlite-layout'
  const dir = join(home, 'sessions', 'group-03', sessionId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'lease.json'), '{"holder":"host"}')
  __test.resetSessionIndex()

  assert.equal(sessionExistsOnDisk(sessionId), true,
    'La présence du bail exige une vérification du stockage actif.')

  const entry = makeEntry('o/r#03-layout', { sessionId, sessionMissingSince: new Date(Date.now() - 7 * 86400000).toISOString() })
  // L’hôte, et non son dossier de bail, confirme l’utilisation du stockage actif.
  const ctx = makeCtx({ agent: undefined })
  ctx.sessionPersistence = { stat: async id => ({ header: { id }, revision: 'sqlite-1' }) }
  await __test.pollWithItems(ctx, entry, 60000, parsed([]), null,
    { wake: () => ({ ok: true }) })

  assert.notEqual(entry.enabled, false, 'Ne pas arrêter la veille en se fondant sur un ancien nom de fichier.')
  assert.ok(!String(entry.lastError || '').includes('archivée ou supprimée'),
    'Une session conservée ne doit pas être présumée supprimée. Message reçu, ' + entry.lastError)
})

test('Un répertoire resté vide après une suppression ne prouve aucune présence', async () => {
  const sessionId = 'session-03-empty-shell'
  const dir = join(home, 'sessions', 'group-03-empty', sessionId)
  mkdirSync(dir, { recursive: true })
  __test.resetSessionIndex()
  assert.equal(sessionExistsOnDisk(sessionId), false,
    'Un dossier vide ne suffit pas.')

  const entry = makeEntry('o/r#03-empty', { sessionId, sessionMissingSince: new Date(Date.now() - 7 * 86400000).toISOString() })
  await __test.pollWithItems(makeCtx({ agent: undefined }), entry, 60000, parsed([]), null,
    { wake: () => ({ ok: true }) })
  assert.equal(entry.enabled, false, 'Une absence durable avec un dossier vide entraîne un arrêt.')
})

test('Une base SQLite commune, un fichier résiduel ou un identifiant traversant ne prouvent pas la présence', async () => {
  const dir = join(home, 'sessions', 'groupe', 'residu')
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(home, 'sessions', '.segments'), { recursive: true })
  writeFileSync(join(home, 'sessions', '.segments', 'sessions.sqlite'), 'exemple')
  writeFileSync(join(dir, '.DS_Store'), 'exemple')
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), '')
  assert.equal(__test.localSessionEvidence('residu'), 'absent')
  assert.equal(__test.localSessionEvidence('../residu'), 'absent')
  const ctx = makeCtx({ agent: undefined })
  assert.equal((await __test.sessionPresence(ctx, 'absente')).state, 'absent')
  writeFileSync(join(dir, 'lease.json'), '{}')
  assert.equal((await __test.sessionPresence(ctx, 'residu')).state, 'uncertain')
  assert.ok((await __test.resolveSessionTarget(ctx, { targetSessionId: 'residu' })).error)
  writeFileSync(join(dir, 'session.v3.jsonl.zstd'), 'exemple')
  assert.equal((await __test.sessionPresence(ctx, 'residu')).state, 'stored')
})
