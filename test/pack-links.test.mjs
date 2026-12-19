// Régression #57 — les liens relatifs des guides packagés doivent résoudre
// dans l'arbre du tarball, pas dans le dépôt.
//
// Bug d'origine : packages/dsh-gate/README.fr.md pointait vers
// `gates/default.json` — fichier non packagé depuis ce sous-dossier (seul
// lib/display-fr.js l’était) → lien mort à l’installation. La sonde npm pack
// (89 .md, 219 liens) n'en trouvait qu'un ; le contrôle post-pack d'audit-pack
// le détecte désormais automatiquement.
import assert from 'node:assert/strict'
import test from 'node:test'

import { findBrokenLinks } from '../scripts/pack-links.mjs'

test('#57 : lien cassé détecté, lien packagé accepté', () => {
  const reports = [
    { path: 'README.md', text: '[guide](docs/guide.fr.md) [externe](https://example.com/x) [ancre](#section) [manquant](docs/absent.md)' },
    { path: 'docs/guide.fr.md', text: '[retour](../README.md)' },
    { path: 'packages/dsh-gate/README.fr.md', text: '[config](gates/default.json)' },
  ]
  const broken = findBrokenLinks(reports)
  assert.deepEqual(broken, [
    { file: 'README.md', target: 'docs/absent.md' },
    { file: 'packages/dsh-gate/README.fr.md', target: 'gates/default.json' },
  ], 'seuls les liens non packagés sont cassés')
})

test('#57 : lien vers un dossier (fichiers packagés dessous) → valide', () => {
  const reports = [
    { path: 'README.md', text: '[kb](docs/kb/)' },
    { path: 'docs/kb/README.md', text: 'x' },
  ]
  assert.deepEqual(findBrokenLinks(reports), [])
})

test('#57 : %20 et ./ normalisés', () => {
  const reports = [
    { path: 'README.md', text: '[f](./docs/a%20b.md)' },
    { path: 'docs/a b.md', text: 'x' },
  ]
  assert.deepEqual(findBrokenLinks(reports), [])
})

test('#57 : la forme corrigée du README.fr.md (code span) ne lien plus', () => {
  // La correction #57 : le lien markdown est devenu un code span — plus de lien
  // relatif du tout, donc plus de casse possible.
  const reports = [
    { path: 'packages/dsh-gate/README.fr.md', text: 'figurent dans la configuration distribuée `gates/default.json` (embarquée : `node_modules/@mycf711/dsh-gate/gates/default.json`).' },
  ]
  assert.deepEqual(findBrokenLinks(reports), [])
})
