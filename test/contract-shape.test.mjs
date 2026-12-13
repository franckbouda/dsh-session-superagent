// Instantané du contrat : la forme change → rouge, au lieu d’attendre l’échec d’un appel client.
//
// Répartition avec routes.test.mjs : là-bas on vérifie le « comportement » (requête → réponse), ici seulement la « forme »
// (quels outils, quels paramètres pour chacun, quelles routes, dépendances inject).
// un changement de forme exige de mettre à jour explicitement l’instantané (node scripts/contract.mjs --update) et d’expliquer pourquoi dans le CHANGELOG.
import assert from 'node:assert/strict'
import test from 'node:test'

import { buildContract, readFixture } from '../scripts/contract.mjs'

test('la forme de l’interface correspond à test/fixtures/contract.json', async () => {
  const current = await buildContract()
  const expected = readFixture()

  // la version n’est pas comparée : elle change à chaque publication (garmée par le test meta)
  assert.equal(current.version, undefined, 'l’instantané ne doit pas contenir version, pour éviter un --update forcé à chaque publication')

  assert.deepEqual(
    current.tools,
    expected.tools,
    'la forme des outils a changé (noms/paramètres/champs obligatoires). S’il s’agit d’un changement volontaire, lancer node scripts/contract.mjs --update et l’expliquer dans le CHANGELOG',
  )
  assert.deepEqual(current.routes, expected.routes, 'l’ensemble des routes a changé, idem')
  assert.deepEqual(current.inject, expected.inject, 'les dépendances inject ont changé (noms des services injectés par l’hôte), idem')
})
