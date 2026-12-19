// Issue #55 : régressions de la dérive i18n (scripts/i18n-coverage.mjs) sur racine fixture.
//
// Chaque scénario reproduit une dérive que la gate doit detecter en PR : source modifiée,
// cible supprimée (texte manquant), renommage (cible orpheline), parité rompue (structure de
// titres, nombre de placeholders, lien mort, ancre non résolue) — plus le cas non fatal
// (nouvelle source non traduite = WARN).
import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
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

// Régressions #131 (apport de #139, adapté au diagnostic unifié de main) :
// --check refuse un manifeste absent, corrompu ou structurellement incohérent au lieu
// d'abandonner silencieusement la comparaison ; --write reste la reconstruction explicite.
test('#131 : --check refuse une référence manquante, illisible ou incomplète', () => {
  const root = makeRoot({ 'doc.md': OK_ZH, 'doc.fr.md': OK_FR })
  const path = join(root, 'test/fixtures/i18n-manifest.json')
  assert.equal(run(root, ['--write']).status, 0)
  const original = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(join(root, 'doc.md'), OK_ZH + '\nUne modification sans mise à jour du manifeste.\n')
  rmSync(path)
  const missing = run(root, ['--check'])
  assert.equal(missing.status, 1, missing.stdout + missing.stderr)
  assert.match(missing.stderr, /manifeste.*absent/i)

  const invalid = [
    ['{', /manifeste/],
    ['{}', /manifeste/],
    [JSON.stringify({ ...original, entries: [] }), /manifeste/],
    [JSON.stringify({ ...original, entries: {} }), /manifeste/],
    [JSON.stringify({ ...original, entries: { 'doc.md': { ...original.entries['doc.md'], fp: null } } }), /manifeste/],
  ]
  for (const [content, diagnostic] of invalid) {
    writeFileSync(path, content)
    const result = run(root, ['--check'])
    assert.equal(result.status, 1, result.stdout + result.stderr)
    assert.match(result.stderr, diagnostic)
    assert.equal(readFileSync(path, 'utf8'), content, '--check ne réécrit pas la référence')
  }
})

test('#131 : --write permet de reconstruire explicitement un manifeste corrompu', () => {
  const root = makeRoot({ 'doc.md': OK_ZH, 'doc.fr.md': OK_FR, 'test/fixtures/i18n-manifest.json': '{' })
  const w = run(root, ['--write'])
  assert.equal(w.status, 0, w.stdout + w.stderr)
  const c = run(root, ['--check'])
  assert.equal(c.status, 0, c.stdout + c.stderr)
  assert.match(c.stdout, /dérive : 0/)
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

test('le SKILL français livré à DSH est compté comme traduction de la source anglaise', () => {
  const skill = 'skills/dsh-session-superagent-github/'
  const root = makeRoot({ [skill + 'SKILL.en.md']: OK_ZH.replaceAll('doc.md', 'SKILL.en.md'),
    [skill + 'SKILL.md']: OK_FR.replaceAll('doc.md', 'SKILL.en.md') })
  const baseline = run(root, ['--write'])
  assert.equal(baseline.status, 0)
  assert.match(baseline.stdout, /1\/1 sources/)
  const healthy = run(root, ['--check'])
  assert.equal(healthy.status, 0, healthy.stdout)
  rmSync(join(root, skill, 'SKILL.md'))
  const missing = run(root, ['--check'])
  assert.equal(missing.status, 1)
  assert.match(missing.stdout, /texte manquant/)
})

test('Le guide français du module et son ancien lien forment un seul document', () => {
  const guide = 'packages/dsh-gate/README.md'
  const alias = 'packages/dsh-gate/README.fr.md'
  const root = makeRoot({
    'doc.md': OK_ZH, 'doc.fr.md': OK_FR,
    [guide]: '# Module\n\n## Utilisation\n',
    [alias]: 'Voir le [guide](README.md).\n',
  })
  assert.equal(run(root, ['--write']).status, 0)
  const check = run(root, ['--check'])
  assert.equal(check.status, 0, check.stdout)
  assert.match(check.stdout, /1\/1 sources/)
  writeFileSync(join(root, alias), '# Ancienne copie du contenu\n')
  const duplicate = run(root, ['--check'])
  assert.equal(duplicate.status, 1)
  assert.match(duplicate.stdout, /renvoi du guide français absent/)
  writeFileSync(join(root, alias), 'Voir le [guide](README.md).\n')
  rmSync(join(root, guide))
  assert.equal(run(root, ['--check']).status, 1)
})

test('le README affiché par défaut est la traduction de README.zh.md et son alias est exclu du calcul', () => {
  const root = makeRoot({
    'README.zh.md': '# Guide source\n\n## Vue-générale\n',
    'README.md': '# Guide de SuperAgent\n\n<a name="Vue-générale"></a>\n\n## Présentation\n',
    'README.fr.md': 'Le [guide français](README.md) a déménagé.\n',
  })
  const baseline = run(root, ['--write'])
  assert.equal(baseline.status, 0)
  const manifest = JSON.parse(readFileSync(join(root, 'test/fixtures/i18n-manifest.json'), 'utf8'))
  assert.deepEqual(Object.keys(manifest.entries), ['README.zh.md'])
  assert.equal(manifest.entries['README.zh.md'].target, 'README.md')
  const good = run(root, ['--check'])
  assert.equal(good.status, 0, good.stdout)
  rmSync(join(root, 'README.md'))
  const missing = run(root, ['--check'])
  assert.equal(missing.status, 1)
  assert.match(missing.stdout, /cible README\.md supprimée/)
})
