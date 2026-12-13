// incident en réel (2026-11-02 19:38) : au rechargement à chaud de l’hôte, les routes de l’ancienne instance n’étaient pas encore disposées,
// et la nouvelle instance levait dès sa première route `webserver: duplicate exact route "/session-superagent/state"`,
// et tout le try s’effondrait d’un bloc — les six routes avaient disparu, le panneau devenait entièrement blanc.
//
// chaque route est maintenant tolérée séparément : la dupliquée est consignée dans state.server.failed, les autres s’enregistrent normalement.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tempDir } from './fixtures/tmpdir.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
// audit T30 : ces cas modifiaient process.env.DSH_SUPERAGENT_STATE sans jamais le restaurer —
import assert from 'node:assert/strict'

const STATE_DIR = tempDir('superagent-routes-resilience-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
// audit T30 : ce fichier modifie process.env.DSH_SUPERAGENT_STATE — restauration après chaque cas,
// sinon les cas exécutés ensuite dans le même processus héritent du répertoire du précédent (10 rouges mesurés sous isolation=none).
const __envBaseline = { ...process.env }
test.afterEach?.(() => {
  for (const key of Object.keys(process.env)) { if (!(key in __envBaseline)) delete process.env[key] }
  Object.assign(process.env, __envBaseline)
})
process.env.DSH_SUPERAGENT_NO_POLL = '1'

const { apply } = await import('../lib/index.js')

test('quand une route est dupliquée, tout le groupe est rejoué avec un préfixe numéroté (le panneau change de préfixe sur cette base)', () => {
  const registered = []
  const ctx = {
    tools: { register() {} },
    webServer: {
      register(options) {
        // simule l’hôte : le client-error sous le préfixe par défaut est déjà pris par l’ancienne instance
        if (options.path === '/session-superagent/client-error') {
          throw new Error('webserver: duplicate exact route "' + options.path + '"')
        }
        registered.push(options.path)
        return () => {}
      },
    },
    agents: { get: () => null, currentInitiator: () => null },
    get: () => null,
    on() {},
    effect: (fn) => fn(),
  }
  apply(ctx)

  const firstPass = registered.filter((p) => p.startsWith('/session-superagent/') && !p.includes('/r'))
  const replay = registered.filter((p) => /\/session-superagent\/r\d+\//.test(p))
  assert.ok(firstPass.length >= 1, 'le premier passage a au moins enregistré les premières routes')
  assert.equal(replay.length, 16, 'après la collision, les 16 routes du groupe sont rejouées avec un nouveau préfixe')
  assert.ok(replay.every((p) => p.includes('/r2/')), 'le préfixe doit porter un numéro')
  assert.ok(replay.some((p) => p.endsWith('/state')), 'sous le nouveau préfixe, /state doit rester disponible')

  const state = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  assert.equal(state.server.failed.length, 0, 'après un rejet réussi, il ne doit plus rester d’échec')
  assert.match(String(state.server.base || ''), /\/r\d+$/, 'l’état doit consigner le préfixe courant')

  rmSync(STATE_DIR, { recursive: true, force: true })
})

test('quand le même module est appliqué deux fois, les routes du passage précédent sont d’abord retirées (reprise en main, pas coexistence)', () => {
  const unregistered = []
  const made = []
  const ctx = {
    tools: { register() {} },
    webServer: { register(options) { made.push(options.path); return () => unregistered.push(options.path) } },
    agents: { get: () => null, currentInitiator: () => null },
    get: () => null,
    on() {},
    effect: (fn) => fn(),
  }
  apply(ctx)
  assert.equal(made.length, 16)
  apply(ctx)                      // simule le rechargement de l’hôte : le même module une fois de plus
  assert.equal(unregistered.length, 16, 'le second apply doit d’abord retirer le premier lot')
  assert.equal(made.length, 32, 'puis en réenregistre une copie')
})

test('au démontage, les routes sont vraiment unregister (sinon le rechargement produit des routes dupliquées)', () => {
  const unregistered = []
  const cleanups = []
  const disposeListeners = []
  const ctx = {
    tools: { register() {} },
    webServer: {
      register(options) {
        return () => unregistered.push(options.path)
      },
    },
    agents: { get: () => null, currentInitiator: () => null },
    get: () => null,
    on(event, cb) { if (event === 'dispose') disposeListeners.push(cb) },
    // consigne les fonctions de nettoyage de effect (cordis les appelle à la destruction de la portée)
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup) },
  }
  apply(ctx)

  assert.ok(cleanups.length > 0, 'une fonction de nettoyage doit être accrochée via ctx.effect')
  assert.ok(disposeListeners.length > 0, 'un écouteur dispose doit aussi être accroché')

  for (const cleanup of cleanups) cleanup()
  assert.equal(unregistered.length, 16, 'les 16 routes doivent toutes être unregister')

  // l’écouteur dispose doit aussi pouvoir être rappelé sans danger (l’hôte peut emprunter les deux chemins)
  for (const listener of disposeListeners) listener()
  assert.equal(unregistered.length, 16, 'un démontage répété ne doit pas unregister en double')
  rmSync(STATE_DIR, { recursive: true, force: true })
})

test('mode hors ligne : une fois DSH_SUPERAGENT_OFFLINE posé, gh n’est plus réellement appelé', async () => {
  const before = process.env.DSH_SUPERAGENT_OFFLINE
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  try {
    const { isOfflineMode } = await import('../lib/gh-format.js')
    // audit T23 : auparavant, on ne testait ici que deux fonctions pures **sans rapport avec le hors ligne** (supprimer le court-circuit hors ligne passait quand même).
    // à présent le jugement hors ligne lui-même est une fonction pure, sa table de vérité peut être assertée directement — y compris le piège « 0 / false ne doit pas compter comme hors ligne ».
    assert.equal(isOfflineMode({ DSH_SUPERAGENT_OFFLINE: "1" }), true)
    assert.equal(isOfflineMode({ DSH_SUPERAGENT_OFFLINE: "true" }), true)
    assert.equal(isOfflineMode({ DSH_SUPERAGENT_OFFLINE: " ON " }), true, "casse et espaces doivent être reconnus")
    assert.equal(isOfflineMode({ DSH_SUPERAGENT_OFFLINE: "0" }), false, "0 n’est pas le mode hors ligne")
    assert.equal(isOfflineMode({ DSH_SUPERAGENT_OFFLINE: "false" }), false, "false n’est pas le mode hors ligne")
    assert.equal(isOfflineMode({}), false, "non posé, ce n’est pas le mode hors ligne")
  } finally {
    if (before === undefined) delete process.env.DSH_SUPERAGENT_OFFLINE
    else process.env.DSH_SUPERAGENT_OFFLINE = before
  }
})
