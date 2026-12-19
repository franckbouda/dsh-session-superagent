// Issue #61 : l'autocontrôle crée son PROPRE profil jetable (DSH_HOME temporaire) et
// distingue « import cassé » d'erreur de configuration — sans jamais toucher au profil
// DSH installé de l'utilisateur.
//
// Note de portée : `sync-profile.mjs` résout sa racine depuis son propre emplacement
// (pas depuis cwd) — les fixtures de racine factice sont donc hors-propos pour lui.
// La détection « import cassé » sur dépôt réel est prouvée ailleurs : manuellement
// (injection `import './zz-not-here.js'` → « Import relatif manquant 1 » + exit 2) et par
// l'étape ⑬ de verify-gates, qui exige le verdict `broken-import` pour passer.
// Ici : classification des signaux + construction du profil jetable + erreur de config.
import assert from 'node:assert/strict'
import test from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'
import { classifyProfileCheck, makeDisposableProfile, runProfileCheck } from '../scripts/lib-profile-inject-check.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')

test('#61 : classifyProfileCheck distingue import cassé, configuration et succès', () => {
  assert.equal(classifyProfileCheck(2, 'FAIL Liens rompus 1 / relative import missing'), 'broken-import')
  assert.equal(classifyProfileCheck(1, 'manquants 3 / liens rompus 1'), 'broken-import')
  assert.equal(classifyProfileCheck(1, 'Fichiers absents 3 / Liens rompus 0'), 'config-error')
  assert.equal(classifyProfileCheck(0, 'PASS profil cohérent'), 'ok')
  // « Liens rompus 0 » seul ne doit jamais passer pour un import cassé.
  assert.notEqual(classifyProfileCheck(1, 'Fichiers absents 0 / Liens rompus 0'), 'broken-import')
})

test('#61 : profil jetable propre du dépôt réel → --check vert (aucun profil installé requis)', () => {
  const home = tempDir('zhuli-home61-')
  makeDisposableProfile({ root: REPO, home })
  const res = runProfileCheck({ root: REPO, home })
  assert.equal(classifyProfileCheck(res.code, res.out), 'ok', res.out.slice(0, 200))
})

test('#61 : sans profil jetable construit → erreur de configuration DISTINCTE (pas un faux import cassé)', () => {
  const home = tempDir('zhuli-home61c-')
  const res = runProfileCheck({ root: REPO, home })
  assert.equal(classifyProfileCheck(res.code, res.out), 'config-error', 'profil absent ≠ import cassé : ' + res.out.slice(0, 200))
})
