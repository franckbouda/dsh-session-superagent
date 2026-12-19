// Quand un appel hôte se fige, le polling ne doit pas geler avec lui.
//
// Inspiré du Sentinel Watchdog d’orca : « une question sans réponse ne bloque plus infiniment la session et la file de messages ».
// auparavant, notre `await query.observeSession(...)` était une **attente sans limite** — dès que
// l’hôte ne revient pas, toute la chaîne de polling s’arrête là, plus aucune veille ne vérifie ni ne
// réveille, et le panneau donne seulement l’impression d’un « rien de récent ».
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideWake } from '../lib/watch.js'
import { tempDir } from './fixtures/tmpdir.mjs'

test('decideWake : quand la vérification des sous-tâches expire, reporter ce tour au lieu de laisser passer', () => {
  // une expiration doit compter comme « occupé » — laisser passer insérerait un message pendant que la sous-tâche tourne encore
  const r = decideWake('idle', { known: false, running: 0, timedOut: true })
  assert.equal(r.ok, false, 'une expiration ne doit pas laisser passer')
  assert.equal(r.busy, true)
  assert.ok(/dépassé le délai/.test(r.reason), 'la raison doit clarifier qu’il s’agit d’une expiration, obtenu : ' + r.reason)

  // Contrôle : un known:false normal (l’hôte ne fournit pas la capacité de question, ce n’est pas une expiration) reste « seulement l’état de la session »
  assert.equal(decideWake('idle', { known: false, running: 0 }).ok, true)
  // Contrôle : ce qui tourne vraiment doit être bloqué
  assert.equal(decideWake('idle', { known: true, running: 2 }).ok, false)
})

test('runningSubagents : quand l’hôte ne répond pas, retourner un marqueur d’expiration dans le budget, sans attendre infiniment', async () => {
  // l’hôte fournit un observeSession qui ne se résout jamais
  let called = 0
  const ctx = {
    get: (name) => {
      if (name === 'sessionQuery') {
        return {
          observeSession: () => { called += 1; return new Promise(() => {}) },
        }
      }
      if (name === 'sessions') return { get: () => ({ id: 'x' }) }
      return undefined
    },
  }
  const dir = tempDir('timeout-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?timeout=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'S1' }), get: () => ({ id: 'S1', status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })

  const started = Date.now()
  const r = await mod.runningSubagents(ctx, 'S1')
  const elapsed = Date.now() - started

  assert.ok(called > 0, 'l’hôte a réellement été interrogé')
  assert.equal(r.timedOut, true, 'l’expiration doit être marquée honnêtement, obtenu : ' + JSON.stringify(r))
  assert.equal(r.known, false, 'une expiration ne doit pas compter comme « confirmé qu’il n’y a pas de sous-tâche »')
  assert.ok(elapsed < 15000, 'doit retourner dans le budget, attente réelle de ' + elapsed + 'ms')
})

test('sat_presets : quand le service de presets hôte ne répond pas, retourner dans le budget et clarifier « interrogé sans réponse »', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.DSH_SUPERAGENT_STATE = mkdtempSync(join(tmpdir(), 'preset-hang-'))
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  // désactiver aussi la source patch, pour la forcer à passer par la voie « service hôte »
  process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS = '1'
  try {
    const mod = await import('../lib/index.js?presethang=' + Date.now())
    const bag = []
    mod.apply({
      tools: { register: (t) => bag.push(t) },
      webServer: { register: () => () => {} },
      // le service agentPresets existe, mais list() ne se résout jamais
      get: (name) => (name === 'agentPresets' ? { list: () => new Promise(() => {}) } : null),
      effect: (f) => f(), inject: () => {}, on() {},
    })
    const started = Date.now()
    const j = JSON.parse(String(await bag.find((x) => x.name === 'sat_presets').execute({ format: 'json' })))
    const elapsed = Date.now() - started

    assert.ok(elapsed < 15000, 'doit retourner dans le budget, attente réelle de ' + elapsed + 'ms')
    assert.equal(j.ok, false, 'si la liste hôte est inaccessible, il faut reporter ok:false')
    // distinction clé : « interrogé sans réponse » ne doit pas s’écrire « ce service n’existe pas »
    assert.ok(/n’a pas répondu dans le délai/.test(j.reason || ''),
      'il faut clarifier « interrogé sans réponse », obtenu : ' + String(j.reason).slice(0, 120))
    assert.ok(/agentPresets/.test(j.reason || ''), 'il faut nommer quel candidat a expiré')
  } finally {
    delete process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS
  }
})
