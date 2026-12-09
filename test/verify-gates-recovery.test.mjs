// Issue #62 : régressions de la sauvegarde/restauration de l'autocontrôle
// (scripts/lib-gate-recover.mjs) sur copie jetable — sans lancer les gates.
//
// Couvre les trois promesses de l'issue : le manifeste SURVIT à une interruption
// (mkdirSync réellement importé), seules les modifications injectées sont restaurées,
// et une édition indépendante produit un conflit explicite au lieu d'être écrasée.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './fixtures/tmpdir.mjs'
import { makeRecoverer } from '../scripts/lib-gate-recover.mjs'

function makeTree(files) {
  const root = tempDir('zhuli-recover-')
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(root, join(rel, '..')), { recursive: true })
    writeFileSync(join(root, rel), content, 'utf8')
  }
  return root
}

test('#62 : persist écrit réellement le manifeste (régression mkdirSync manquant)', () => {
  const root = makeTree({ 'a.md': 'original a' })
  const rec = makeRecoverer({ root, recoverDir: join(root, '.recover') })
  const snap = rec.snapshot(['a.md'])
  rec.persist(snap)
  assert.ok(existsSync(rec.manifest), 'le manifeste doit exister après persist')
  const man = JSON.parse(readFileSync(rec.manifest, 'utf8'))
  assert.equal(man.files['a.md'].original, 'original a')
  assert.equal(man.files['a.md'].existed, true)
})

test('#62 : manifeste survit à une interruption ; seules les injections sont restaurées', () => {
  const root = makeTree({ 'a.md': 'original a', 'b.md': 'original b' })
  const dir = join(root, '.recover')
  const recA = makeRecoverer({ root, recoverDir: dir })
  const snap = recA.snapshot(['a.md', 'b.md', 'zz-new.md'])
  recA.persist(snap)
  // Injection sur a.md puis « kill -9 » : pas de restoreAll, fichier laissé en état injecté.
  const broken = 'original a + INJECTED'
  writeFileSync(join(root, 'a.md'), broken, 'utf8')
  recA.markInjected(snap, 'a.md', broken)
  // Fichier créé après snapshot (existed false) : la récupération doit le supprimer.
  writeFileSync(join(root, 'zz-new.md'), 'temp', 'utf8')

  const recB = makeRecoverer({ root, recoverDir: dir })
  const man = JSON.parse(readFileSync(recB.manifest, 'utf8'))
  const res = recB.restoreAll(man.files)
  assert.deepEqual(res.conflicted, [], 'aucun conflit attendu ici')
  assert.equal(readFileSync(join(root, 'a.md'), 'utf8'), 'original a', 'injection restaurée')
  assert.equal(readFileSync(join(root, 'b.md'), 'utf8'), 'original b', 'fichier jamais touché intact')
  assert.ok(!existsSync(join(root, 'zz-new.md')), 'fichier temporaire supprimé')
})

test('#62 : édition indépendante après injection = conflit explicite, jamais écrasée', () => {
  const root = makeTree({ 'a.md': 'original a' })
  const dir = join(root, '.recover')
  const rec = makeRecoverer({ root, recoverDir: dir })
  const snap = rec.snapshot(['a.md'])
  rec.persist(snap)
  const broken = 'original a + INJECTED'
  writeFileSync(join(root, 'a.md'), broken, 'utf8')
  rec.markInjected(snap, 'a.md', broken)
  // Édition tierce PAR-DESSUS notre injection.
  writeFileSync(join(root, 'a.md'), 'édition indépendante', 'utf8')

  const soft = rec.restoreAll(snap)
  assert.deepEqual(soft.conflicted, ['a.md'], 'conflit explicite attendu')
  assert.equal(readFileSync(join(root, 'a.md'), 'utf8'), 'édition indépendante', 'lité indépendante préservée')

  const forced = rec.restoreAll(snap, { force: true })
  assert.deepEqual(forced.conflicted, [])
  assert.equal(readFileSync(join(root, 'a.md'), 'utf8'), 'original a', 'force restaure explicitement')
})
