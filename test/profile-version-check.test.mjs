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
const { name: PKG, version: CURRENT } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

/** crée un faux DSH_HOME : profiles/<name>/{package.json, node_modules/<pkg>/package.json}. */
function makeHome({ declared, installed, home = tempDir('superagent-dshhome-'), name = 'desktop', engines, dependencies }) {
  const prof = join(home, 'profiles', name)
  mkdirSync(join(prof, 'node_modules', PKG), { recursive: true })
  writeFileSync(join(prof, 'package.json'), JSON.stringify({
    name: 'profile-' + name,
    dependencies: { [PKG]: declared },
  }, null, 2), 'utf8')
  writeFileSync(join(prof, 'node_modules', PKG, 'package.json'), JSON.stringify({
    name: PKG, version: installed, engines, dependencies,
  }), 'utf8')
  return { home, prof }
}

function run(home, args = [], overrides = {}) {
  try {
    const env = { ...process.env, DSH_HOME: home, ...overrides }
    delete env.DSH_VERSION
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'],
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
  assert.match(r.out, /PASS desktop · déclaration 2\.0\.32, installation 2\.0\.32/)
})

test('déclaration en retard sur l’installation → FAIL, code de sortie 1, et signale « rétrogradation silencieuse »', () => {
  const { home } = makeHome({ declared: '2.0.29', installed: '2.0.32' })
  const r = run(home)
  assert.equal(r.code, 1, 'la dérive doit sortir en non-zéro : ' + r.out)
  assert.match(r.out, /FAIL/)
  assert.match(r.out, /rétrogradation silencieuse/, 'il faut clarifier la conséquence, sinon personne ne sait pourquoi corriger : ' + r.out)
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
  assert.match(r.out, /copie périmée/, 'il faut préciser qu’il s’agit d’une copie périmée, en réalité : ' + r.out)
  assert.ok(r.out.includes(repoVersion), 'doit rapporter la version de la source du dépôt')
})

test('quand file: pointe vers **un autre dépôt**, il ne participe pas à la comparaison (pas de faux positif)', () => {
  const home = tempDir('zhuli-other-')
  const prof = join(home, 'profiles', 'other')
  mkdirSync(join(prof, 'node_modules', PKG), { recursive: true })
  writeFileSync(join(prof, 'package.json'), JSON.stringify({
    name: 'dsh-profile-other',
    dependencies: { [PKG]: 'file:D:/autre-depot/dsh-session-superagent' },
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

  assert.equal(run(home, ['--fix']).code, 1, 'la copie périmée reste signalée')
  const after = JSON.parse(readFileSync(join(prof, 'package.json'), 'utf8'))
  assert.equal(after.dependencies[PKG], decl, 'la déclaration file: doit être préservée telle quelle, pas réécrite en 0.10.12')
})

test('sans DSH_HOME, les profils desktop et web sont recherchés sous ~/.dsh', () => {
  const parent = tempDir('profil-mac-')
  const home = join(parent, '.dsh')
  makeHome({ home, declared: CURRENT, installed: CURRENT })
  makeHome({ home, name: 'web', declared: '^0.0.3', installed: '0.0.3' })
  const r = run(undefined, [], { HOME: parent, USERPROFILE: parent })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /PASS desktop/)
  assert.match(r.out, /PASS web · déclaration \^0\.0\.3, installation 0\.0\.3/)
  assert.match(r.out, /INFO web · version installée 0\.0\.3, dépôt/)
})

test('DSH peut rejeter le profil Web alors que la plage npm et le profil Desktop sont valides', () => {
  const { home } = makeHome({
    declared: CURRENT, installed: CURRENT, engines: { dsh: '>=0.3.0-rc.1 <0.4.0-0' },
  })
  makeHome({ home, name: 'web', declared: '^0.0.3', installed: '0.0.3', engines: { dsh: '>=0.2.2-rc.1 <0.3.0-0' } })
  const options = ['--dsh-version', '0.3.0-rc.2']
  const r = run(home, options)
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /PASS desktop · DSH 0\.3\.0-rc\.2/)
  assert.match(r.out, /FAIL web · DSH 0\.3\.0-rc\.2/)
  assert.match(r.out, /PASS web · déclaration/)
  assert.equal(run(home, [...options, '--profile', 'desktop', '--require-current']).code, 0)
  assert.equal(run(home, ['--profile', 'web', '--require-current']).code, 1)
  assert.equal(run(home, ['--dsh-version', '0.3']).code, 1)
})

test('--fix préserve les plages npm même non satisfaites et signale les erreurs restantes', () => {
  const { home, prof } = makeHome({ declared: '^0.0.3', installed: '0.0.29' })
  makeHome({ home, name: 'web', declared: '~1.2.0', installed: '1.2.4' })
  const path = join(prof, 'package.json')
  const before = readFileSync(path, 'utf8')
  const r = run(home, ['--fix'])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /FAIL desktop · installation 0\.0\.29 hors de la plage \^0\.0\.3/)
  assert.match(r.out, /PASS web · déclaration ~1\.2\.0/)
  assert.equal(readFileSync(path, 'utf8'), before)
})

test('un manifeste installé invalide ou un moteur incompatible ne peut pas servir de référence à --fix', () => {
  const { home, prof } = makeHome({ declared: '1.1.1', installed: '1.2.3', engines: { node: '<10' } })
  makeHome({ home, name: 'web', declared: '^0.0.3', installed: 'invalide' })
  const r = run(home, ['--fix'])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /FAIL desktop · Node du diagnostic/)
  assert.match(r.out, /FAIL web .*version invalide/)
  assert.equal(JSON.parse(readFileSync(join(prof, 'package.json'), 'utf8')).dependencies[PKG], '1.1.1')
})

test('une dépendance chargée au niveau du profil est utilisable, une copie locale incompatible prend le dessus', () => {
  const gate = '@mycf711/dsh-gate'
  const { home, prof } = makeHome({
    declared: CURRENT, installed: CURRENT, dependencies: { [gate]: '^0.1.5' },
  })
  assert.match(run(home).out, /FAIL desktop .*dsh-gate introuvable/)
  const install = (dir, version) => {
    const target = join(dir, 'node_modules', gate)
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'package.json'), JSON.stringify({ name: gate, version, main: 'index.js' }))
    writeFileSync(join(target, 'index.js'), 'throw new Error("Ce code ne doit pas être chargé")')
  }
  install(prof, '0.1.6')
  const r = run(home)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /PASS desktop .*dsh-gate 0\.1\.6 résolue hors du plugin/)
  install(join(prof, 'node_modules', PKG), '0.2.0')
  const broken = run(home)
  assert.equal(broken.code, 1, broken.out)
  assert.match(broken.out, /FAIL desktop .*dsh-gate 0\.2\.0 dans le plugin/)
})

test('archive file: locale · --require-current contrôle le nom, le contenu, l’installation, DSH et les dépendances', () => {
  const file = `${PKG}-${CURRENT}.tgz`
  const declared = 'file:./archives-superagent/' + file
  const gate = '@mycf711/dsh-gate'
  const { home, prof } = makeHome({
    name: 'web', declared, installed: CURRENT,
    engines: { dsh: '>=0.3.0-rc.1 <0.4.0-0', node: '>=18' }, dependencies: { [gate]: '0.1.5' },
  })
  const archiveDir = join(prof, 'archives-superagent')
  const plugin = join(prof, 'node_modules', PKG, 'package.json')
  const manifest = JSON.parse(readFileSync(plugin, 'utf8'))
  const dependency = join(prof, 'node_modules', gate)
  mkdirSync(dependency, { recursive: true })
  writeFileSync(join(dependency, 'index.js'), 'throw new Error("Chargement interdit")')
  const installGate = version => writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name: gate, version }))
  const pack = data => {
    mkdirSync(join(archiveDir, 'package'), { recursive: true })
    writeFileSync(join(archiveDir, 'package', 'package.json'), JSON.stringify(data))
    execFileSync('tar', ['-czf', file, 'package/package.json'], { cwd: archiveDir })
  }
  const check = (dsh = '0.3.0-rc.3') => run(home, ['--profile', 'web', '--require-current', '--dsh-version', dsh, '--fix'])
  const missing = check()
  assert.equal(missing.code, 1, missing.out)
  assert.match(missing.out, /archive .* absente/)
  pack(manifest)
  installGate('0.1.5')
  const aligned = check()
  assert.equal(aligned.code, 0, aligned.out)
  assert.ok(aligned.out.includes(`PASS web · archive ${file}, installation ${CURRENT}`))
  assert.match(aligned.out, /PASS web · DSH 0\.3\.0-rc\.3/)
  assert.match(aligned.out, /PASS web · @mycf711\/dsh-gate 0\.1\.5/)
  assert.doesNotMatch(aligned.out, /SKIP|FIX/)
  const incompatible = check('0.2.0')
  assert.equal(incompatible.code, 1, incompatible.out)
  assert.match(incompatible.out, /FAIL web · DSH/)
  installGate('0.2.0')
  const broken = check()
  assert.equal(broken.code, 1, broken.out)
  assert.match(broken.out, /FAIL web · @mycf711\/dsh-gate/)
  installGate('0.1.5')
  writeFileSync(plugin, JSON.stringify({ ...manifest, version: '0.0.3' }))
  const stale = check()
  assert.equal(stale.code, 1, stale.out)
  assert.match(stale.out, /FAIL web · version installée 0\.0\.3, dépôt/)
  assert.match(stale.out, /FAIL web · archive .* installation 0\.0\.3/)
  assert.equal(JSON.parse(readFileSync(join(prof, 'package.json'), 'utf8')).dependencies[PKG], declared)
  writeFileSync(plugin, JSON.stringify(manifest))
  pack({ ...manifest, version: '0.0.3' })
  const renamed = check()
  assert.equal(renamed.code, 1, renamed.out)
  assert.match(renamed.out, /manifeste ne correspond pas au nom/)
  writeFileSync(join(prof, 'package.json'), JSON.stringify({ dependencies: { [PKG]: 'file:./archives-superagent/autre-1.0.0.tgz' } }))
  const invalid = check()
  assert.equal(invalid.code, 1, invalid.out)
  assert.ok(invalid.out.includes(`nom d’archive invalide, attendu ${PKG}-x.y.z.tgz`))
})
