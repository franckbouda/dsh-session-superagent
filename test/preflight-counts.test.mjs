import assert from 'node:assert/strict'
import test from 'node:test'

import { CHECKS, expectedCount, checkDocClaims, annotationFor } from '../scripts/preflight-modes.mjs'

test('#68 : catalogue — 45 contrôles, noms uniques, drapeaux explicites', () => {
  const names = CHECKS.map((c) => c.name)
  assert.equal(new Set(names).size, names.length, 'aucun nom en double')
  assert.equal(names.length, 45, '40 inconditionnels + 5 conditionnels')
  const conditionnels = CHECKS.filter((c) => c.fullOnly || c.env)
  assert.deepEqual(conditionnels.map((c) => c.name).sort(), [
    'Cohérence du profil',
    'Observation dans DSH',
    'Attribution des contributions',
    'Cohérence de la livraison',
    'Autocontrôle',
  ].sort(), 'les 5 conditionnels attendus')
})

test('#68 : expectedCount — rapide, complet, PR, profil, maintenance, smoke', () => {
  // Scénario de l'issue #68 : --fast --no-maintenance sans profil, hors PR.
  assert.equal(expectedCount({ fast: true }), 40, 'rapide nu')
  assert.equal(expectedCount({ fast: true, profile: true }), 41, 'rapide + profil installé')
  assert.equal(expectedCount({ fast: false }), 41, 'complet nu')
  assert.equal(expectedCount({ fast: false, maintenance: true }), 42, 'complet + maintenance')
  assert.equal(expectedCount({ fast: false, profile: true, maintenance: true }), 43, 'complet + profil + maintenance')
  assert.equal(expectedCount({ fast: false, profile: true, maintenance: true, smokeHost: true }), 44, '… + smoke hôte réel')
  assert.equal(expectedCount({ fast: false, pr: true }), 42, 'complet + PR (local hors CI : pas de maintenance)')
  assert.equal(expectedCount({ fast: false, pr: true, maintenance: true, profile: true }), 44, 'complet + PR + profil + maintenance')
  assert.equal(expectedCount({ fast: false, pr: true, maintenance: true, profile: true, smokeHost: true }), 45, 'complet + tout (smoke inclus)')
  // Le smoke n'est jamais compté en rapide (sauté par --fast de toute façon).
  assert.equal(expectedCount({ fast: true, smokeHost: true }), 40, 'smoke ignoré en rapide')
})

test('#68 : expectedCount — le verdict ne dépend plus de rows (défauts explicites)', () => {
  // Les mêmes faits d'environnement donnent le même décompte, quel que soit
  // l'ordre des omissions — la fonction est pure et déterministe.
  const a = expectedCount({ fast: false, profile: true, maintenance: true })
  const b = expectedCount({ maintenance: true, profile: true, fast: false })
  assert.equal(a, b)
  // Chaque omission explicite retire exactement un contrôle.
  assert.equal(expectedCount({ fast: false }) - expectedCount({ fast: false, maintenance: true }), -1)
  assert.equal(expectedCount({ fast: false }) - expectedCount({ fast: false, profile: true }), -1)
})

test('#68 : checkDocClaims — lignes historiques ignorées, total faux détecté', () => {
  // La ligne historique d'AGENTS.md (§6/§10) doit être ignorée.
  const historique = 'La référence historique comptait 42 contrôles rapides ou 43 complets, et 11 pour l\'interface.'
  assert.deepEqual(checkDocClaims({ rel: 'AGENTS.md', text: historique, expectedFast: 40, expectedFull: 42 }), [], 'ligne historique ignorée')
  // Un total courant réellement faux est détecté.
  const faux = 'Le préflight compte 99 contrôles rapides.'
  const bad = checkDocClaims({ rel: 'README.md', text: faux, expectedFast: 40, expectedFull: 42 })
  assert.equal(bad.length, 1, 'total faux détecté')
  assert.match(bad[0], /99/, 'le message cite le total faux')
  // Un total courant correct (rapide OU complet) passe.
  assert.deepEqual(checkDocClaims({ rel: 'README.md', text: 'Le préflight compte 40 contrôles rapides.', expectedFast: 40, expectedFull: 42 }), [])
  assert.deepEqual(checkDocClaims({ rel: 'README.md', text: 'Le préflight complet compte 42 contrôles complets.', expectedFast: 40, expectedFull: 42 }), [])
  // Autre formulation française.
  assert.deepEqual(checkDocClaims({ rel: 'AGENTS.md', text: 'preflight de 40 vérifications', expectedFast: 40, expectedFull: 42 }), [])
  assert.equal(checkDocClaims({ rel: 'AGENTS.md', text: 'preflight de 7 vérifications', expectedFast: 40, expectedFull: 42 }).length, 1, 'décompte de vérifications erroné détecté')
  // Les autres comptages (UI, tests) ne sont pas des décomptes preflight.
  assert.deepEqual(checkDocClaims({ rel: 'README.md', text: '11 contrôles d\'interface sur 11', expectedFast: 40, expectedFull: 42 }), [], 'comptage UI non concerné')
})

test('annotationFor : échec → annotation GitHub lisible sans logs bruts', () => {
  const line = annotationFor('Tests unitaires', '1770/1774 réussis, 4 échecs')
  assert.ok(line.startsWith('::error title=preflight '), 'commande de workflow ::error:: : ' + line)
  assert.ok(line.includes('Tests unitaires'), 'le nom du contrôle est présent')
  assert.ok(line.includes('1770/1774'), 'le détail est présent')
  // Sauts de ligne aplatis (une annotation = une ligne), « % » échappé.
  const multiline = annotationFor('X', 'a\nb\r\nc 100% ok')
  assert.ok(!multiline.slice(9).includes(String.fromCharCode(10)), 'détail aplati sur une ligne')
  assert.ok(multiline.includes('100%25'), '% échappé en %25')
  // Détail null/undefined → annotation valide quand même.
  assert.ok(annotationFor('Y', null).startsWith('::error title=preflight Y::'))
  // Titre sans « : » ni « , » (les noms du catalogue n'en contiennent pas, mais
  // le helper doit rester sûr si un nom dérive).
  const colonTitle = annotationFor('A:B,C', 'd')
  assert.ok(!colonTitle.slice(9, colonTitle.indexOf('::', 9)).includes(':'), 'titre assaini')
})
