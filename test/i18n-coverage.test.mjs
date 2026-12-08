// Issue #55 : régressions de la dérive i18n (scripts/i18n-coverage.mjs) sur racine fixture.
//
// Chaque scénario reproduit une dérive que la gate doit detecter en PR : source modifiée,
// cible supprimée (texte manquant), renommage (cible orpheline), parité rompue (structure de
// titres, nombre de placeholders, lien mort, ancre non résolue) — plus le cas non fatal
// (nouvelle source non traduite = WARN).
import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

const SCRIPT = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'scripts', 'i18n-coverage.mjs')

function makeRoot(files) {
  const root = tempDir('zhuli-i18n-')
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(root, join(rel, '..').split('/').slice(0, -1).join('/')) || root, { recursive: true })
    const abs = join(root, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  return root
}

const OK_ZH = '# Titre <n>\n\n## Section un\n\nVoir [doc](doc.md) ou [#section-deux](#section-deux).\n\n## Section deux\n'
const OK_FR = '# Titre <n>\n\n## Section unde\n\nVoir [doc](doc.md) ou [#section-deux](#section-deux).\n\n## Section deux\n'

function run(root, args) {
  return spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8' })
}

test('#55 : paire saine → --check exit 0', () => {
  const root = makeRoot({ 'doc.md': OK_ZH, 'doc.fr.md': OK_FR })
  writeFileSync(join(root, 'doc.md'), OK_ZH) // lien doc.md résout (même fichier)
  const w = run(root, ['--write'])
  assert.equal(w.status, 0, w.stdout + w.stderr)
  const c = run(root, ['--check'])
  assert.equal(c.status, 0, 'check doit passer : ' + c.stdout + c.stderr)
  assert.match(c.stdout, /dérive : 0/)
})

test('#55 : source modifiée après manifeste → DRIFT', () => {
  const root = makeRoot({ 'doc.md': OK_ZH, 'doc.fr.md': OK_FR })
  run(root, ['--write'])
  writeFileSync(join(root, 'doc.md'), OK_ZH + '\nNouvelle section <x>\n')
  const c = run(root, ['--check'])
  assert.equal(c.status, 1)
  assert.match(c.stdout, /source modifiée/)
})

test('#55 : cible supprimée → texte manquant DRIFT', () => {
  const root = makeRoot({ 'doc.md': OK_ZH, 'doc.fr.md': OK_FR })
  run(root, ['--write'])
  rmSync(join(root, 'doc.fr.md'))
  const c = run(root, ['--check'])
  assert.equal(c.status, 1)
  assert.match(c.stdout, /texte manquant/)
})

test('#55 : renommage (source absente, cible orpheline) → DRIFT', () => {
  const root = makeRoot({ 'doc.md': OK_ZH, 'doc.fr.md': OK_FR })
  run(root, ['--write'])
  rmSync(join(root, 'doc.md'))
  const c = run(root, ['--check'])
  assert.equal(c.status, 1)
  assert.match(c.stdout, /renommage/)
})

test('#55 : parité rompue — structure de titres, placeholders, lien mort, ancre', () => {
  const cases = [
    ['doc.md', '# Titre <n>\n## A\n\n## B\n', 'doc.fr.md', '# Titre\n## A\n', /clés\(structure\)/],
    ['doc.md', '# Titre <n> <m>\n\n## A\n', 'doc.fr.md', '# Titre\n\n## A\n', /variables/],
    ['doc.md', '# T\n\n[doc](introuvable.md)\n', 'doc.fr.md', '# T\n\n[doc](introuvable.md)\n', /liens\(/],
    ['doc.md', '# T\n\n## Section\n\n[#fantome](#fantome)\n', 'doc.fr.md', '# T\n\n## Section\n\n[#fantome](#fantome)\n', /ancres\(/],
  ]
  for (const [src, srcBody, tgt, tgtBody, re] of cases) {
    const root = makeRoot({ [src]: srcBody, [tgt]: tgtBody })
    run(root, ['--write'])
    const c = run(root, ['--check'])
    assert.equal(c.status, 1, 'dérive attendue : ' + src)
    assert.match(c.stdout, re, 'message attendu : ' + c.stdout)
  }
})

test('#55 : nouvelle source non traduite → WARN non fatal', () => {
  const root = makeRoot({ 'doc.md': OK_ZH, 'doc.fr.md': OK_FR })
  run(root, ['--write'])
  writeFileSync(join(root, 'nouveau.md'), '# Nouveau\n')
  const c = run(root, ['--check'])
  assert.equal(c.status, 0, 'WARN ne doit pas rendre rouge : ' + c.stdout)
  assert.match(c.stdout, /texte manquant \(pas de cible/)
})
