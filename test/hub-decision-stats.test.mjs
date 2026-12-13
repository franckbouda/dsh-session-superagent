// « Vue d’essai » : decisionStats dans l’accusé de réception de hub_inbox.
//
// Inspiré du niveau `accept: observe` de HiSeax/dsh-windows-superagent —
// montrer d’abord à l’utilisateur « ce qui aurait été fait », puis le laisser activer le mode
// automatique (voir docs/kb/observe-before-auto.md).
//
// Les deux contraintes fortes de cette fonctionnalité sont toute la raison de son « coût nul » :
//   ① n’occupe pas de place dans la boîte de réception (plafond de 50 entrées ; prendre une place
//      reviendrait à transformer la statistique en panne)
//   ② n’écrit pas sur le disque (une écriture de plus par événement = 12 ms payés pour chacun)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'

const boot = async (tag) => {
  const dir = tempDir(tag + '-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?' + tag + '=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: (n) => (n === 'agents'
      ? { currentInitiator: () => ({ id: 'SELF' }), get: () => ({ id: 'SELF', status: 'idle' }) }
      : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  return {
    route: bag.find((t) => t.name === 'hub_route'),
    inbox: bag.find((t) => t.name === 'hub_inbox'),
  }
}

test('hub_inbox.decisionStats : compte toutes les décisions et n’occupe pas de place dans la boîte de réception', async () => {
  const { route, inbox } = await boot('stats')
  // 3 envoyés vers S1, 2 vers S2, 1 sans correspondance
  for (let i = 0; i < 3; i += 1) {
    await route.execute({ subject: 'repo:a/' + i, rules: [{ kind: 'explicit', sessionId: 'S1' }], candidates: ['S1'], record: false })
  }
  for (let i = 0; i < 2; i += 1) {
    await route.execute({ subject: 'repo:b/' + i, rules: [{ kind: 'explicit', sessionId: 'S2' }], candidates: ['S2'], record: false })
  }
  await route.execute({ subject: 'repo:c/0', rules: [], candidates: ['S1'], record: false })

  const j = JSON.parse(String(await inbox.execute({ format: 'json' })))

  // ① Le comptage porte sur **tout le trafic**, pas seulement sur ce qui figure dans la boîte de réception
  assert.equal(j.decisionStats.routedTotal, 5, 'Les éléments routés doivent aussi être comptés')
  assert.equal(j.decisionStats.unrouted, 1, 'Les sans correspondance se comptent séparément')
  assert.deepEqual(j.decisionStats.routed,
    [{ sessionId: 'S1', count: 3 }, { sessionId: 'S2', count: 2 }],
    'Tri par nombre décroissant')

  // ② N’occupe pas de place — c’est le cœur du « coût nul » : tout passe par record:false, la boîte de réception doit rester vide
  assert.equal(j.count, 0, 'Les statistiques d’essai ne doivent pas gonfler la boîte de réception (le plafond de 50 entrées serait saturé par les stats)')

  // ③ Un redémarrage remet les compteurs à zéro : il faut donc emporter le début de la fenêtre, sinon l’utilisateur prendra « depuis ce démarrage » pour le total historique
  assert.ok(j.decisionStats.since, 'Doit inclure since, qui indique le début de la fenêtre statistique')
})
