// Promesse produit de sat_presets : s’il peut lire, il liste tout ; s’il ne peut pas lire, il le dit
// clairement, et **n’invente jamais**.
//
// Exigence de l’axe ② : « les options du preset ne doivent pas être figées, mais lues dynamiquement
// parmi les presets d’agents que DSH propose actuellement (s’ils sont accessibles, les lister ; sinon,
// dire clairement qu’ils ne le sont pas ; jamais inventer) ».
//
// Ici, on ne teste que le cas « tout est illisible » — le cas « config.name manquant » est déjà
// couvert par « sat_presets : un nom d’affichage manquant doit être explicitement signalé, pas
// seulement laissé vide » dans test/watch.test.mjs, qui défend une décision délibérée : **ne pas
// passer l’id pour un nom affiché**, seulement ajouter la mention hasName=false.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'

test('sat_presets : quand rien ne se lit, dit clairement « ce qui a été tenté » et ne liste que les presets embarqués, marqués built-in', async () => {
  const dir = tempDir('preset-none-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  // Pour test seulement : coupe la source patch, simule « le service de l’hôte ne l’a pas non plus et le patch est illisible »
  process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS = '1'
  try {
    const mod = await import('../lib/index.js?presetnone=' + Date.now())
    const bag = []
    mod.apply({
      tools: { register: (t) => bag.push(t) },
      webServer: { register: () => () => {} },
      get: () => null, effect: (f) => f(), inject: () => {}, on() {},
    })
    const j = JSON.parse(String(await bag.find((x) => x.name === 'sat_presets').execute({ format: 'json' })))

    assert.equal(j.ok, false, 'S’il ne peut pas lire, il doit renvoyer ok:false, pas feindre le succès')
    assert.equal(j.partial, true, 'Doit marquer qu’il ne s’agit pas d’une liste complète')
    assert.ok(/agentPresets/.test(j.reason || ''),
      'Doit lister les noms candidats qui ont été tentés, réel :' + String(j.reason).slice(0, 80))

    const presets = j.presets || []
    assert.deepEqual(presets.map(({ id, source }) => ({ id, source })), [
      { id: 'superagent', source: 'built-in' },
      { id: 'superagent-fr', source: 'built-in' },
    ])
  } finally {
    delete process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS
  }
})
