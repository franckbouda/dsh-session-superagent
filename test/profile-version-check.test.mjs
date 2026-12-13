// tests de validité de `check-profile-version.mjs`.
//
// il surveille un piège qui **reconduit à chaque publication** : `sync-profile --repair` reconstruit directement les liens physiques,
// court-circuitant la déclaration de version de pnpm — les fichiers sont neufs, la déclaration reste à l’ancienne valeur, et le prochain `pnpm install` rétrograde en silence.
//
// on reproduit le scénario ici avec un DSH_HOME temporaire, sans toucher au vrai profil de la machine.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'check-profile-version.mjs')
// Issue #64 : le paquet inspecté suit les métadonnées du dépôt (fork), pas l'amont.
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).name

/** crée un faux DSH_HOME : profiles/<name>/{package.json, node_modules/<pkg>/package.json}. */
function makeHome({ declared, installed }) {
  const home = tempDir('zhuli-dshhome-')
  const prof = join(home, 'profiles', 'desktop')
  mkdirSync(join(prof, 'node_modules', PKG), { recursive: true })
  writeFileSync(join(prof, 'package.json'), JSON.stringify({
    name: 'profile-desktop',
    dependencies: { [PKG]: declared },
  }, null, 2), 'utf8')
  writeFileSync(join(prof, 'node_modules', PKG, 'package.json'), JSON.stringify({
    name: PKG, version: installed,
  }), 'utf8')
  return { home, prof }
}

function run(home, args = []) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8', env: { ...process.env, DSH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, out: stdout }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout || '') + String(error.stderr || '') }
  }
}

test('déclaration conforme à l’installation → PASS, code de sortie 0', () => {
  const { home } = makeHome({ declared: '2.0.32', installed: '2.0.32' })
  const r = run(home)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /2\.0\.32 = 实装 2\.0\.32/)
})

test('déclaration en retard sur l’installation → FAIL, code de sortie 1, et signale « rétrogradation silencieuse »', () => {
  const { home } = makeHome({ declared: '2.0.29', installed: '2.0.32' })
  const r = run(home)
  assert.equal(r.code, 1, 'la dérive doit sortir en non-zéro : ' + r.out)
  assert.match(r.out, /FAIL/)
  assert.match(r.out, /静默降级/, 'il faut clarifier la conséquence, sinon personne ne sait pourquoi corriger : ' + r.out)
})

test('--fix aligne la déclaration sur la version installée, sans rien d’autre', () => {
  const { home, prof } = makeHome({ declared: '2.0.29', installed: '2.0.32' })
  const before = JSON.parse(readFileSync(join(prof, 'package.json'), 'utf8'))
  const r = run(home, ['--fix'])
  assert.equal(r.code, 0, r.out)
  const after = JSON.parse(readFileSync(join(prof, 'package.json'), 'utf8'))
  assert.equal(after.dependencies[PKG], '2.0.32', 'après --fix, la déclaration doit être égale à la version installée')
  // les autres champs ne doivent pas bouger : seule cette dépendance change
  assert.equal(after.name, before.name)
  assert.deepEqual(Object.keys(after.dependencies), Object.keys(before.dependencies))
  // revérifier après correction doit être propre
  assert.equal(run(home).code, 0, 'après correction, tout doit être aligné')
})

test('--fix est idempotent : quand tout est déjà aligné, il ne remonte pas d’erreur et ne réécrit pas', () => {
  const { home, prof } = makeHome({ declared: '2.0.32', installed: '2.0.32' })
  const before = readFileSync(join(prof, 'package.json'), 'utf8')
  assert.equal(run(home, ['--fix']).code, 0)
  assert.equal(readFileSync(join(prof, 'package.json'), 'utf8'), before, 'quand tout est déjà aligné, le fichier ne doit pas être réécrit')
})

test('pas de répertoire de profil → SKIP, code de sortie 2 (ce n’est pas un échec)', () => {
  const empty = tempDir('zhuli-nohome-')
  const r = run(empty)
  assert.equal(r.code, 2, 'sans déploiement, doit être traité comme « sauté », pas compté comme rouge : ' + r.out)
  assert.match(r.out, /SKIP/)
})

test('les déclarations non version comme link: ne participent pas à la comparaison', () => {
  const { home } = makeHome({ declared: 'link:../../dev', installed: '2.0.32' })
  const r = run(home)
  assert.equal(r.code, 2, 'sans numéro de version comparable, doit sauter : ' + r.out)
})

// ── les profils à déclaration file: doivent aussi être vérifiés (rencontré en réel le 2026-12-03) ──────────
// un profil déclarait `file:<ce dépôt>` alors que node_modules contenait une **copie périmée d’un mois** (0.10.12),
// et c’est bien elle que l’hôte chargeait — toutes les corrections de 2.0.40 à 2.0.49 restaient donc sans effet.
// l’ancienne version faisait `continue` sur file: ; « le déploiement local est aligné » était donc toujours vert.
test('une copie périmée dans un profil à déclaration file: doit être signalée (pas de saut silencieux)', () => {
  const repoVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
  const home = tempDir('zhuli-file-')
  const prof = join(home, 'profiles', 'stale')
  mkdirSync(join(prof, 'node_modules', PKG), { recursive: true })
  // file: pointe vers ce dépôt, mais node_modules contient une version très ancienne
  writeFileSync(join(prof, 'package.json'), JSON.stringify({
    name: 'dsh-profile-stale',
    dependencies: { [PKG]: 'file:' + ROOT.split(String.fromCharCode(92)).join('/') },
  }, null, 2), 'utf8')
  writeFileSync(join(prof, 'node_modules', PKG, 'package.json'), JSON.stringify({ name: PKG, version: '0.10.12' }), 'utf8')

  const r = run(home)
  assert.equal(r.code, 1, 'une copie périmée file: doit être jugée en échec : ' + r.out)
  assert.match(r.out, /FAIL/)
  assert.match(r.out, /陈旧副本/, 'il faut préciser qu’il s’agit d’une copie périmée, en réalité : ' + r.out)
  assert.ok(r.out.includes(repoVersion), 'doit rapporter la version de la source du dépôt')
})

test('quand file: pointe vers **un autre dépôt**, il ne participe pas à la comparaison (pas de faux positif)', () => {
  const home = tempDir('zhuli-other-')
  const prof = join(home, 'profiles', 'other')
  mkdirSync(join(prof, 'node_modules', PKG), { recursive: true })
  writeFileSync(join(prof, 'package.json'), JSON.stringify({
    name: 'dsh-profile-other',
    dependencies: { [PKG]: 'file:D:/别的仓库/dsh-session-superagent' },
  }, null, 2), 'utf8')
  writeFileSync(join(prof, 'node_modules', PKG, 'package.json'), JSON.stringify({ name: PKG, version: '0.9.275' }), 'utf8')

  const r = run(home)
  assert.equal(r.code, 2, 'quand il pointe vers un autre dépôt, doit SKIP, pas de rouge : ' + r.out)
  assert.match(r.out, /SKIP/)
})

test('--fix ne doit pas réécrire une déclaration file: (elle transformerait le lien en numéro de version figé)', () => {
  const home = tempDir('zhuli-nofix-')
  const prof = join(home, 'profiles', 'stale')
  mkdirSync(join(prof, 'node_modules', PKG), { recursive: true })
  const decl = 'file:' + ROOT.split(String.fromCharCode(92)).join('/')
  writeFileSync(join(prof, 'package.json'), JSON.stringify({
    name: 'dsh-profile-stale', dependencies: { [PKG]: decl },
  }, null, 2), 'utf8')
  writeFileSync(join(prof, 'node_modules', PKG, 'package.json'), JSON.stringify({ name: PKG, version: '0.10.12' }), 'utf8')

  run(home, ['--fix'])
  const after = JSON.parse(readFileSync(join(prof, 'package.json'), 'utf8'))
  assert.equal(after.dependencies[PKG], decl, 'la déclaration file: doit être préservée telle quelle, pas réécrite en 0.10.12')
})
