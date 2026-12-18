// Une mise à jour des règles ou du code de dsh-gate sans changement de version
// doit être détectée à la vérification du profil (régression 0.10.8).
// Garder la copie jetable sur le même volume pour permettre les liens physiques.
import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
// Un import des fonctions de validation ne lance pas toute la commande.
import { IS_MAIN, resolveIsMain, summarizeProfileCheck } from '../scripts/preflight.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'sync-profile.mjs')
const GATE_SRC = join(ROOT, 'packages', 'dsh-gate')
const GATE_REL = 'node_modules/@mycf711/dsh-gate'
const DEST = join(ROOT, '.tmp-sync-profile-drift-' + process.pid)
after(() => rmSync(DEST, { recursive: true, force: true }))

/** lit TARGETS depuis le script : les tests et l’implémentation ne maintiennent pas chacun leur liste (un endroit de moins où la dérive peut s’installer). */
function scriptTargets() {
  const text = readFileSync(SCRIPT, 'utf8')
  const start = text.indexOf('const TARGETS = [')
  const block = text.slice(start + 'const TARGETS = ['.length)
  return [...block.slice(0, block.indexOf(']')).matchAll(/'([^']+)'/g)].map((match) => match[1])
}

function buildDest({ staleGate = false, root = ROOT, dest = DEST } = {}) {
  rmSync(dest, { recursive: true, force: true })
  for (const rel of scriptTargets()) {
    const dst = join(dest, rel)
    mkdirSync(dirname(dst), { recursive: true })
    linkSync(join(root, rel), dst)
  }
  const gateDst = join(dest, GATE_REL)
  mkdirSync(dirname(gateDst), { recursive: true })
  cpSync(join(root, 'packages', 'dsh-gate'), gateDst, { recursive: true })
  if (staleGate) {
    const lib = join(gateDst, 'lib', 'index.js')
    writeFileSync(lib, readFileSync(lib, 'utf8') + '\n// stale profil copy «ancienne copie du profil»\n')
  }
}

/** fait tourner n’importe quelle copie de sync-profile (celle du dépôt ou celle d’une copie), et ramène stdout/stderr même en cas d’échec. */
function runScript(script, ...args) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: 'utf8' }) }
  } catch (error) {
    return {
      code: typeof error.status === 'number' ? error.status : 1,
      out: String(error.stdout || '') + String(error.stderr || ''),
    }
  }
}

const runSync = (...args) => runScript(SCRIPT, ...args)

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

/** liste récursivement les fichiers d’un répertoire (chemins relatifs, séparés par `/`). */
function listFiles(root, rel = '', out = []) {
  for (const name of readdirSync(join(root, rel))) {
    const childRel = rel ? rel + '/' + name : name
    if (statSync(join(root, childRel)).isDirectory()) { listFiles(root, childRel, out); continue }
    out.push(childRel)
  }
  return out
}

/** snapshot de répertoire : chemin relatif → sha256. Sert à prouver que rien n’a bougé quand l’échec arrive avant l’écriture disque. */
function snapshot(root) {
  const out = new Map()
  for (const rel of listFiles(root)) out.set(rel, sha256(join(root, rel)))
  return out
}

/**
 * crée sur le même volume que le dépôt une copie minimale exécutable : `scripts/sync-profile.mjs` + les fichiers visés par TARGETS + le module de contrôle.
 * ne copie pas test/ docs/ (pour éviter que `node --test` ne les rescanne). L’appelant est responsable du rmSync de nettoyage.
 */
function makeRepoCopy(prefix, { withGate = true } = {}) {
  const copy = join(ROOT, '.tmp-' + prefix + '-' + process.pid)
  const dest = join(copy, '.tmp-dest')
  rmSync(copy, { recursive: true, force: true })
  mkdirSync(join(copy, 'scripts'), { recursive: true })
  cpSync(SCRIPT, join(copy, 'scripts', 'sync-profile.mjs'))
  for (const rel of scriptTargets()) {
    mkdirSync(dirname(join(copy, rel)), { recursive: true })
    cpSync(join(ROOT, rel), join(copy, rel))
  }
  if (withGate) cpSync(GATE_SRC, join(copy, 'packages', 'dsh-gate'), { recursive: true })
  mkdirSync(dest, { recursive: true })
  return { copy, dest, script: join(copy, 'scripts', 'sync-profile.mjs') }
}

test('--check détecte le changement du code du module à version constante', () => {
  buildDest({ staleGate: true })
  // Comparer uniquement les manifestes aurait masqué la modification.
  assert.equal(sha256(join(GATE_SRC, 'package.json')), sha256(join(DEST, GATE_REL, 'package.json')))
  assert.notEqual(sha256(join(GATE_SRC, 'lib', 'index.js')), sha256(join(DEST, GATE_REL, 'lib', 'index.js')))
  const res = runSync('--check', '--dir', DEST)
  assert.equal(res.code, 1, 's’il y a une dérive, doit sortir en 1 : ' + res.out)
  // les périmés restent à 0 : la dérive n’est consignée que dans le quatrième segment (S1 a retiré la cale « fusionnée dans les périmés » — preflight analyse déjà le quatrième segment)
  assert.match(res.out, /manquants 0 \/ liens rompus 0 \/ obsolètes 0 \/ écarts du module de contrôle 1/)
  assert.match(res.out, /écarts avec packages\/dsh-gate : lib\/index\.js/)
})

test('après --repair forcé, --check est tout à zéro et les hashes du module de contrôle concordent fichier par fichier', () => {
  buildDest({ staleGate: true })
  const repaired = runSync('--repair', '--dir', DEST)
  assert.equal(repaired.code, 0)
  assert.match(repaired.out, /recopié node_modules\/@mycf711\/dsh-gate/)
  const check = runSync('--check', '--dir', DEST)
  assert.equal(check.code, 0, 'après correction, tout doit être vert : ' + check.out)
  assert.match(check.out, /manquants 0 \/ liens rompus 0 \/ obsolètes 0 \/ écarts du module de contrôle 0/)
  for (const rel of ['package.json', 'lib/index.js', 'bin/gate.mjs']) {
    assert.equal(sha256(join(GATE_SRC, rel)), sha256(join(DEST, GATE_REL, rel)), rel + ' doit être identique à la copie du dépôt')
  }
})

test('les modifications de test/ et du README du module de contrôle ne comptent pas comme dérive (seuls les fichiers d’exécution sont comparés, pas de recopie répétée pour des éléments de développement)', () => {
  buildDest()
  writeFileSync(join(DEST, GATE_REL, 'README.md'), '# Note locale temporaire\n')
  const anyTest = join(DEST, GATE_REL, 'test', 'cli.test.mjs')
  if (existsSync(anyTest)) writeFileSync(anyTest, readFileSync(anyTest, 'utf8') + '\n// local note\n')
  const res = runSync('--check', '--dir', DEST)
  assert.equal(res.code, 0, 'si les fichiers d’exécution concordent, ne doit pas signaler de dérive : ' + res.out)
  assert.match(res.out, /écarts du module de contrôle 0/)
})

test('modifier uniquement gates/default.json doit aussi signaler la dérive (Q1R-M1 : les règles par défaut sont un comportement d’exécution)', () => {
  // DEFAULT_GATE_PATH de `packages/dsh-gate/lib/index.js` pointe vers gates/default.json :
  // changer uniquement les règles par défaut = le comportement change, le profil non. Le laisser de côté, et le faux vert se rejoue sur un autre fichier.
  buildDest()
  const defaultRule = join(DEST, GATE_REL, 'gates', 'default.json')
  assert.equal(existsSync(defaultRule), true, 'le module de contrôle doit avoir ses règles par défaut d’exécution gates/default.json')
  writeFileSync(defaultRule, readFileSync(defaultRule, 'utf8').replace('{', '{\n'))
  const res = runSync('--check', '--dir', DEST)
  assert.equal(res.code, 1, 'des règles par défaut modifiées doivent donner le rouge : ' + res.out)
  assert.match(res.out, /écarts avec packages\/dsh-gate : gates\/default\.json/)
  assert.match(res.out, /écarts du module de contrôle 1/)
  const repaired = runSync('--repair', '--dir', DEST)
  assert.equal(repaired.code, 0)
  assert.equal(sha256(join(GATE_SRC, 'gates', 'default.json')), sha256(defaultRule), 'après --repair, les règles par défaut doivent être identiques au caractère près')
})

// ── protection anti-oubli de TARGETS (S1) ────────────────────────────────────────────────────────
// Forme de récurrence de l’incident 1 (2026-11-01) : lib/body.js ajouté sans entrer dans TARGETS → fichier manquant dans le profil → tout le plugin ne se monte pas.
// le même piège plus discret : l’autocontrôle post-installation `bin/check.mjs` (T35) et les `assets/icon-*.png` lus directement par l’hôte n’ont jamais été dans TARGETS,
// et `--check` imprimait quand même « manquants 0 / liens rompus 0 / obsolètes 0 » — modifier sans synchroniser, et ne pas signaler la non-synchronisation, revient à n’avoir aucune porte.
// la liste ne peut donc pas reposer uniquement sur l’œil : ci-dessous, on dérive depuis le **contrat de publication** les fichiers d’exécution « qui doivent être dans TARGETS »,
// un oubli de plus et c’est rouge ; et dans l’autre sens, on garde « test/ docs/ hors de la copie d’installation ».
const walkFiles = (root, rel, out) => {
  for (const name of readdirSync(join(root, rel))) {
    const childRel = rel + '/' + name
    if (statSync(join(root, childRel)).isDirectory()) { walkFiles(root, childRel, out); continue }
    out.push(childRel)
  }
}

/** dérive les fichiers d’exécution depuis package.json : lib récursive + éléments non documentaires publiés avec le paquet + exports / bin / cordis patch. */
function derivedRuntimeFiles(root = ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const out = new Set(['package.json'])
  const addTree = (rel) => {
    if (!existsSync(join(root, rel))) return
    if (!statSync(join(root, rel)).isDirectory()) { out.add(rel); return }
    const found = []
    walkFiles(root, rel, found)
    for (const file of found) out.add(file)
  }
  // lib/ récursive : un nouveau .js compte comme fichier d’exécution, même pas encore entré dans package.json.files (c’est une autre porte qui s’en occupe)
  addTree('lib')
  // publiés avec le paquet et non documentaires : les nouveaux fichiers d’exécution de premier niveau (client.js / ui-*.js / bin / assets et semblables) apparaissent ici.
  // **n’inclut volontairement** ni docs/ ni *.md — la documentation ne doit pas être synchronisée dans la copie d’installation (carnet de mission : ne pas élargir le périmètre d’empaquetage).
  for (const entry of pkg.files || []) {
    if (entry.startsWith('docs/') || entry.endsWith('.md')) continue
    addTree(entry.replace(/\/$/, ''))
  }
  const bare = (target) => String(target).replace(/^\.\//, '')
  for (const target of Object.values(pkg.exports || {})) if (typeof target === 'string') out.add(bare(target))
  for (const target of Object.values(pkg.bin || {})) out.add(bare(target))
  if (pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch) out.add(bare(pkg.dsh.bundle.patch))
  return [...out].sort()
}

test('TARGETS doivent couvrir tous les fichiers d’exécution, sans mettre test/ docs/ dans la copie d’installation', () => {
  const listed = new Set(scriptTargets())
  const missing = derivedRuntimeFiles().filter((rel) => !listed.has(rel))
  assert.deepEqual(missing, [],
    'ces fichiers d’exécution ne sont pas dans TARGETS : les modifier ne se synchronisera pas dans le profil, alors que --check reste tout à zéro (tout nouveau fichier d’exécution doit être ajouté à la liste) : ' + missing.join(', '))

  // dans l’autre sens : la liste ne doit pas contenir d’éléments de développement — sinon le profil aurait des tests et de la documentation en trop (et on ne devrait pas les y faire entrer par récursion de répertoire)
  // Les commandes d’administration locale sont livrées avec le module de contrôle.
  const exceptions = new Set(['scripts/migrer-etat.mjs', 'scripts/partager-veille.mjs', 'scripts/rapprocher-envoi.mjs', 'scripts/webhooks.mjs'])
  for (const command of exceptions) {
    assert.ok(listed.has(command), command)
    assert.ok(readFileSync(join(ROOT, command), 'utf8').startsWith('#!/usr/bin/env node'))
  }
  const dev = scriptTargets().filter((rel) =>
    !exceptions.has(rel) && /^(test|docs|scripts|packages)\//.test(rel))
  assert.deepEqual(dev, [], 'TARGETS ne doivent pas contenir d’éléments de développement (test/ docs/ scripts/ packages/) : ' + dev.join(', '))

  // seuls les fichiers publiés avec le paquet peuvent apparaître dans le profil : la liste contenant quelque chose de non publié, la copie installée par npm en sera quand même dépourvue
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const published = pkg.files || []
  const notPublished = scriptTargets().filter((rel) => rel !== 'package.json'
    && !published.some((entry) => entry.endsWith('/') ? rel.startsWith(entry) : entry === rel))
  assert.deepEqual(notPublished, [], 'ces fichiers ne sont pas publiés avec le paquet, le profil installé par npm ne les aura pas : ' + notPublished.join(', '))
})

// ── garde inverse de TARGETS (S1) ────────────────────────────────────────────────────
// une autre forme de récurrence de l’incident 1 : l’entrée de liste est encore là, mais **le fichier a été supprimé**.
// l’ancienne implémentation faisait `if (!existsSync(src)) continue` en boucle, saut en silence — `--check` rapportait toujours « manquants 0 / liens rompus 0 / obsolètes 0 »
// exit 0 (faux vert), et le cas dérivé (sens dépôt → liste) était aussi tout vert. Mesuré le 2026-11-08 en supprimant bin/check.mjs dans une copie du dépôt.

test('chaque entrée de TARGETS doit vraiment exister dans le dépôt (nommer quand l’entrée et le fichier ne concordent pas)', () => {
  const absent = scriptTargets().filter((rel) => !existsSync(join(ROOT, rel)))
  assert.deepEqual(absent, [],
    'ces entrées de TARGETS n’existent pas dans le dépôt : --check ne trouve pas le fichier source (l’ancienne implémentation sautait en silence → faux vert) ; restaurer le fichier, ou les retirer de TARGETS : ' + absent.join(', '))
})

test('supprimer une entrée TARGETS dans une copie du dépôt : --check rouge (code de sortie 2) et nomme l’entrée, l’ancienne implémentation sortait en 0 ici', () => {
  const { copy, dest: copyDest, script } = makeRepoCopy('s1-targets-copy')
  try {
    assert.equal(runScript(script, '--repair', '--dir', copyDest).code, 0, 'la copie doit d’abord pouvoir créer un profil propre')

    // supprimer le fichier visé par une entrée de liste : le lien physique dans dest est encore là (l’inode vit encore), donc « manquants » reste à 0
    rmSync(join(copy, 'bin', 'check.mjs'))
    const res = runScript(script, '--check', '--dir', copyDest)
    assert.equal(res.code, 2, 'une entrée de liste inexistante dans le dépôt doit donner le rouge (2 = problème côté dépôt, --repair ne peut pas le corriger) : ' + res.out)
    assert.match(res.out, /source absente\s+bin\/check\.mjs/, 'doit nommer l’entrée concernée : ' + res.out)
    assert.match(res.out, /manquants 0 \/ liens rompus 0 \/ obsolètes 0 \/ écarts du module de contrôle 0 \/ sources TARGETS absentes 1 «bin\/check\.mjs»/)

    // l’autre moitié de l’ancien faux vert : la règle dérivée ne regarde que « dépôt → liste », ce qui **reste vrai** ici — d’où la nécessité du garde d’existence ci-dessus
    const listed = new Set(scriptTargets())
    assert.deepEqual(derivedRuntimeFiles(copy).filter((rel) => !listed.has(rel)), [],
      'le sens dérivé ne signale rien quand le fichier manque, c’est la forme tout vert de l’ancienne implémentation')

    // --repair non plus ne doit pas feindre la réparation (le fichier ne revient pas tout seul)
    const repaired = runScript(script, '--repair', '--dir', copyDest)
    assert.equal(repaired.code, 2, '--repair ne peut pas davantage : ' + repaired.out)
    assert.match(repaired.out, /Entrées de TARGETS absentes du dépôt : 1/)
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

// ── quatrième segment de preflight (dérive du module de contrôle) : cas in-dépôt des deux types clean / drift ────────────────
// revue v3, R4 : cette ligne n’avait que des exécutions manuelles et la revérification V1 — supprimer l’analyse du quatrième segment (la forme du faux vert 0.10.8) laissait les tests tout verts.
// on ancre maintenant l’analyse de preflight (summarizeProfileCheck de scripts/preflight.mjs, source unique de vérité)
// sur deux **sorties réellement produites** clean / drift + un ancien format : clean ne doit pas ajouter de bruit au quatrième segment, drift doit nommer.

test('quatrième segment de preflight clean : l’analyse d’un --check réellement produit est « propre et sans bruit au quatrième segment »', () => {
  buildDest()
  const res = runSync('--check', '--dir', DEST)
  assert.equal(res.code, 0, 'un profil propre doit sortir en 0 : ' + res.out)
  const summary = summarizeProfileCheck(res.out)
  assert.equal(summary.clean, true)
  assert.equal(summary.drifted, 0)
  assert.equal(summary.gateDrift, 0)
  assert.equal(summary.detail, 'manquants 0 / liens rompus 0 / obsolètes 0', 'quand tout est vert, on ne devrait voir que trois nombres (le quatrième segment n’apparaît qu’en cas de dérive)')
  // clean sans bruit (S1 v6) : à partir du cinquième segment, ils n’apparaissent qu’en valeur non nulle ; quand c’est propre, la ligne de résumé doit contenir **seulement** quatre segments,
  // sans aucune impression de détail « source manquante / import échoué ».
  const summaryLine = (res.out.match(/^manquants \d+ \/ liens rompus \d+ \/ obsolètes \d+ \/ écarts du module de contrôle \d+.*$/m) || [''])[0]
  assert.equal(summaryLine, 'manquants 0 / liens rompus 0 / obsolètes 0 / écarts du module de contrôle 0', 'quand c’est propre, la ligne de résumé ne doit avoir que quatre segments (clean sans bruit)')
  assert.doesNotMatch(res.out, /source absente|import   /, 'quand c’est propre, aucun détail source manquante / import ne doit apparaître : ' + res.out)
})

test('quatrième segment de preflight drift : l’analyse d’un --check réellement produit doit ÉCHOUER et nommer le fichier en divergence', () => {
  buildDest({ staleGate: true })
  const res = runSync('--check', '--dir', DEST)
  assert.equal(res.code, 1, 's’il y a une dérive, doit sortir en 1 : ' + res.out)
  const summary = summarizeProfileCheck(res.out)
  assert.equal(summary.clean, false, 'un quatrième segment non nul ne peut pas compter comme propre (c’est exactement le faux vert 0.10.8)')
  assert.equal(summary.gateDrift, 1)
  assert.match(String(summary.changed), /^lib\/index\.js$/, 'doit nommer le fichier : ' + summary.changed)
  assert.equal(summary.detail,
    'manquants 0 / liens rompus 0 / obsolètes 0 / écarts du module de contrôle 1 «lib/index.js». Exécuter node scripts/sync-profile.mjs --repair')
})

test('quatrième segment de preflight : l’ancien format (trois segments seulement) ne laisse pas lire la dérive, doit être traité comme non propre', () => {
  const summary = summarizeProfileCheck('manquants 0 / liens rompus 2 / obsolètes 0' + String.fromCharCode(10) + 'Tous les imports relatifs sont résolus ✓')
  assert.equal(summary.clean, false, 'sans voir le quatrième segment, on ne peut pas prouver que le module de contrôle ne dérive pas')
  assert.equal(summary.detail, 'manquants 0 / liens rompus 2 / obsolètes 0')
})

test('cinquième segment de preflight, source TARGETS manquante : doit être analysé, nommé, et ne compte pas comme propre', () => {
  const out = 'source absente     bin/check.mjs «restaurer ce fichier ou le retirer de TARGETS»'
    + String.fromCharCode(10) + 'manquants 0 / liens rompus 0 / obsolètes 0 / écarts du module de contrôle 0 / sources TARGETS absentes 1 «bin/check.mjs»'
  const summary = summarizeProfileCheck(out)
  assert.equal(summary.clean, false)
  assert.equal(summary.manifest, 1)
  assert.equal(summary.detail,
    'manquants 0 / liens rompus 0 / obsolètes 0 / sources TARGETS absentes 1 «bin/check.mjs». Corriger le dépôt avant --repair')
})

// ── S1 v6 : le cinquième segment séparé par catégorie (v5 Q1 L3) ─────────────────────────────────────
// auparavant, `sources TARGETS absentes N` englobait aussi `packages/dsh-gate` (répertoire entier manquant) — ce n’est pas une entrée TARGETS,
// et la ligne de résumé laissait croire que la liste le contenait. Désormais les trois catégories de sources manquantes côté dépôt forment chacune son segment, preflight analyse et nomme séparément.
test('cinquième segment de preflight : répertoire lib manquant / source du module de contrôle manquante / imports relatifs manquants, chacun en son segment, aucun ne compte comme propre', () => {
  const base = 'manquants 0 / liens rompus 0 / obsolètes 0 / écarts du module de contrôle 0'

  const libDir = summarizeProfileCheck('source absente     lib/ «restaurer le répertoire lib dans le dépôt avant --repair»'
    + String.fromCharCode(10) + base + ' / répertoire lib absent 1 «lib»')
  assert.equal(libDir.clean, false)
  assert.equal(libDir.libDirMissing, 1)
  assert.equal(libDir.manifest, 0, 'lib n’est pas une entrée TARGETS (v5 Q1 L3)')
  assert.equal(libDir.detail, 'manquants 0 / liens rompus 0 / obsolètes 0 / répertoire lib absent 1 «lib». Corriger le dépôt avant --repair')

  const gate = summarizeProfileCheck(base + ' / module de contrôle absent du dépôt 1 «packages/dsh-gate»')
  assert.equal(gate.clean, false)
  assert.equal(gate.gateSourceMissing, 1)
  assert.equal(gate.manifest, 0, 'packages/dsh-gate n’est pas une entrée TARGETS (v5 Q1 L3)')
  assert.equal(gate.detail, 'manquants 0 / liens rompus 0 / obsolètes 0 / module de contrôle absent du dépôt 1 «packages/dsh-gate». Corriger le dépôt avant --repair')

  const imports = summarizeProfileCheck(base + ' / imports relatifs manquants 2 «body.js -> ./a.js, index.js -> ./b.js»')
  assert.equal(imports.clean, false)
  assert.equal(imports.importMissing, 2)
  assert.equal(imports.detail,
    'manquants 0 / liens rompus 0 / obsolètes 0 / imports relatifs manquants 2 «body.js -> ./a.js, index.js -> ./b.js». Corriger le dépôt avant --repair')

  // les quatre catégories présentes en même temps : chaque segment doit être analysé (ne reconnaître pas seulement le premier)
  const all = summarizeProfileCheck(base
    + ' / sources TARGETS absentes 1 «bin/check.mjs» / répertoire lib absent 1 «lib»'
    + ' / module de contrôle absent du dépôt 1 «packages/dsh-gate» / imports relatifs manquants 1 «body.js -> ./x.js»')
  assert.equal(all.clean, false)
  assert.equal(all.manifest, 1)
  assert.equal(all.libDirMissing, 1)
  assert.equal(all.gateSourceMissing, 1)
  assert.equal(all.importMissing, 1)
})

// ── S1 v5 : échec avant écriture disque si source manquante / module de contrôle entièrement manquant / entrée principale ─────────────────────
// revue v4, F6 : quand la source manque, `--repair` faisait d’abord tout ce qu’il pouvait (relink / copie du sous-paquet / prune des périmés), puis sortait en 2.
// quand ce qui manque est `lib/*.js`, la copie du profil avait déjà été supprimée comme « périmée » — ne pas pouvoir réparer tout en modifiant le disque, c’est la pire forme d’échec
// (l’utilisateur croit à une simple erreur, alors que le profil est déjà modifié de moitié). Les problèmes côté dépôt doivent donc être jugés rouges **avant toute écriture disque**.

test('source TARGETS manquante : --check / --repair doivent tous deux échouer avant toute écriture disque (sans relink / copie / prune préalable)', () => {
  const { copy, dest, script } = makeRepoCopy('s1-repair-atomic')
  try {
    assert.equal(runScript(script, '--repair', '--dir', dest).code, 0, 'la copie doit d’abord pouvoir créer un profil propre')
    // créer trois types de dérive que « --repair aurait normalement modifiées sur le disque » : lien cassé / périmé / contenu du module de contrôle en divergence
    rmSync(join(dest, 'lib', 'body.js'))
    writeFileSync(join(dest, 'lib', 'body.js'), readFileSync(join(copy, 'lib', 'body.js')))
    writeFileSync(join(dest, 'lib', 'zzz-stale.js'), '// Fichier obsolète retiré du dépôt\n')
    const gateIndex = join(dest, GATE_REL, 'lib', 'index.js')
    writeFileSync(gateIndex, readFileSync(gateIndex, 'utf8') + '\n// stale gate copy «ancienne copie du profil»\n')
    const before = snapshot(dest)

    // côté dépôt, supprimer une entrée TARGETS : --repair ne peut pas faire apparaître le fichier, doit donc être rouge avant toute écriture disque
    rmSync(join(copy, 'assets', 'icon-180.png'))
    const check = runScript(script, '--check', '--dir', dest)
    assert.equal(check.code, 2, 'une source manquante est un problème côté dépôt (2) : ' + check.out)
    assert.match(check.out, /source absente\s+assets\/icon-180\.png/, 'doit nommer l’entrée concernée : ' + check.out)
    assert.match(check.out, /sources TARGETS absentes 1 «assets\/icon-180\.png»/, 'la ligne de résumé doit compter dans le cinquième segment : ' + check.out)
    assert.deepEqual(snapshot(dest), before, '--check ne doit pas écrire sur disque')

    const repaired = runScript(script, '--repair', '--dir', dest)
    assert.equal(repaired.code, 2, '--repair ne peut pas davantage corriger une source manquante (2) : ' + repaired.out)
    assert.match(repaired.out, /Entrées de TARGETS absentes du dépôt : 1 — assets\/icon-180\.png/)
    assert.doesNotMatch(repaired.out, /relié|retiré\s+lib\/|recopié/, 'quand la source manque, --repair ne doit pas modifier le disque de moitié : ' + repaired.out)
    assert.deepEqual(snapshot(dest), before, '--repair a modifié le profil alors que la source manquait (doit échouer avant toute écriture disque)')
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

test('le répertoire entier du module de contrôle manque dans le dépôt : --check / --repair nomment tous les deux et sortent en 2 (l’ancienne implémentation sautait en silence)', () => {
  const { copy, dest, script } = makeRepoCopy('s1-gate-src-missing')
  try {
    assert.equal(runScript(script, '--repair', '--dir', dest).code, 0, 'la copie doit d’abord pouvoir créer un profil propre')
    rmSync(join(copy, 'packages', 'dsh-gate'), { recursive: true, force: true })
    const before = snapshot(dest)

    const check = runScript(script, '--check', '--dir', dest)
    assert.equal(check.code, 2, 'un répertoire source du module de contrôle manquant doit donner le rouge (l’ancienne implémentation sortait en 0) : ' + check.out)
    assert.match(check.out, /source absente\s+packages\/dsh-gate/, 'doit nommer que c’est le répertoire du module de contrôle qui manque : ' + check.out)
    assert.match(check.out, /module de contrôle absent du dépôt 1 «packages\/dsh-gate»/, 'le cinquième segment doit nommer séparément par catégorie (v5 Q1 L3)')
    assert.doesNotMatch(check.out, /sources TARGETS absentes 1 «packages\/dsh-gate»/,
      'packages/dsh-gate n’est pas une entrée TARGETS, ne doit pas compter dans « sources TARGETS absentes »')
    assert.doesNotMatch(check.out, /manquants 0 \/ liens rompus 0 \/ obsolètes 0 \/ écarts du module de contrôle 0$/m,
      'ancien faux vert : quatre segments tout à zéro sans aucun module de contrôle')

    const repaired = runScript(script, '--repair', '--dir', dest)
    assert.equal(repaired.code, 2, '--repair doit préserver le profil si une source manque. ' + repaired.out)
    assert.deepEqual(snapshot(dest), before, 'quand la source manque, --repair ne doit pas écrire sur le disque')
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

// sens opposé côté profil : le répertoire entier `node_modules/@mycf711/dsh-gate` n’est pas installé — ici --repair **peut** réparer (copie récursive).
// l’ancienne implémentation se contentait, dans --check, d’incrémenter « manquants » de 1 sans nommer ; l’utilisateur voyant « manquants 1 » ignorait ce qui manquait.
test('le répertoire entier du module de contrôle manque dans le profil : --check nomme (manquants 1), --repair répare par copie récursive', () => {
  buildDest()
  const gateDst = join(DEST, GATE_REL)
  rmSync(gateDst, { recursive: true, force: true })

  const check = runSync('--check', '--dir', DEST)
  assert.equal(check.code, 1, 'un module de contrôle manquant dans le profil doit donner le rouge : ' + check.out)
  assert.match(check.out, /manquants\s+node_modules\/@mycf711\/dsh-gate/, 'doit nommer que c’est le répertoire du module de contrôle qui manque : ' + check.out)
  assert.match(check.out, /manquants 1 \/ liens rompus 0 \/ obsolètes 0 \/ écarts du module de contrôle 0/)

  const repaired = runSync('--repair', '--dir', DEST)
  assert.equal(repaired.code, 0, repaired.out)
  assert.match(repaired.out, /copié\s+node_modules\/@mycf711\/dsh-gate/)
  const clean = runSync('--check', '--dir', DEST)
  assert.equal(clean.code, 0, 'après correction, tout doit être vert : ' + clean.out)
  assert.match(clean.out, /manquants 0 \/ liens rompus 0 \/ obsolètes 0 \/ écarts du module de contrôle 0/)
  for (const rel of ['package.json', 'lib/index.js', 'bin/gate.mjs']) {
    assert.equal(sha256(join(GATE_SRC, rel)), sha256(join(gateDst, rel)), rel + ' doit être identique à la copie du dépôt')
  }
})

test('imports relatifs manquants : --check / --repair doivent tous deux échouer avant toute écriture disque (l’ancienne implémentation faisait relink / prune puis sortait en 2)', () => {
  const { copy, dest, script } = makeRepoCopy('s1-import-missing')
  try {
    assert.equal(runScript(script, '--repair', '--dir', dest).code, 0, 'la copie doit d’abord pouvoir créer un profil propre')
    // créer trois types de dérive que « --repair aurait normalement modifiées sur le disque » : lien cassé / périmé / contenu du module de contrôle en divergence
    rmSync(join(dest, 'lib', 'body.js'))
    writeFileSync(join(dest, 'lib', 'body.js'), readFileSync(join(copy, 'lib', 'body.js')))
    writeFileSync(join(dest, 'lib', 'zzz-stale.js'), '// Fichier obsolète retiré du dépôt\n')
    const gateIndex = join(dest, GATE_REL, 'lib', 'index.js')
    writeFileSync(gateIndex, readFileSync(gateIndex, 'utf8') + '\n// stale gate copy «ancienne copie du profil»\n')
    const before = snapshot(dest)

    // côté dépôt : ajouter dans lib/body.js un import relatif non résoluble
    writeFileSync(join(copy, 'lib', 'body.js'),
      readFileSync(join(copy, 'lib', 'body.js'), 'utf8') + "\nimport './definitely-missing-module.js'\n")

    const check = runScript(script, '--check', '--dir', dest)
    assert.equal(check.code, 2, 'un import relatif manquant est un problème côté dépôt (2) : ' + check.out)
    assert.match(check.out, /import\s+body\.js -> \.\/definitely-missing-module\.js/, 'doit nommer l’import concerné : ' + check.out)
    assert.match(check.out, /imports relatifs manquants 1 «body\.js -> \.\/definitely-missing-module\.js»/, 'la ligne de résumé doit compter dans le cinquième segment : ' + check.out)
    assert.deepEqual(snapshot(dest), before, '--check ne doit pas écrire sur disque')

    const repaired = runScript(script, '--repair', '--dir', dest)
    assert.equal(repaired.code, 2, '--repair ne peut pas corriger un import relatif manquant (2) : ' + repaired.out)
    assert.match(repaired.out, /Imports relatifs introuvables : body\.js -> \.\/definitely-missing-module\.js/)
    assert.doesNotMatch(repaired.out, /relié|retiré\s+lib\/|recopié/, 'quand un import manque, --repair ne doit pas modifier le disque de moitié : ' + repaired.out)
    assert.deepEqual(snapshot(dest), before, '--repair a modifié le profil alors qu’un import manquait (doit échouer avant toute écriture disque)')
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

// Q1 L2 : quand le répertoire `lib/` entier manque, `readdirSync(libDir)` de l’ancienne implémentation levait d’abord `ENOENT` — `--check`
// sortait en 1 + pile (preflight ne pouvait lire que « (aucune sortie) »), au lieu de « source manquante + exit 2 + nommage ».
test('le répertoire lib/ entier manque dans le dépôt : --check / --repair sortent tous les deux en 2 + nommage, sans lever de pile ENOENT', () => {
  const { copy, dest, script } = makeRepoCopy('s1-lib-dir-missing')
  try {
    assert.equal(runScript(script, '--repair', '--dir', dest).code, 0, 'la copie doit d’abord pouvoir créer un profil propre')
    const before = snapshot(dest)
    rmSync(join(copy, 'lib'), { recursive: true, force: true })

    const check = runScript(script, '--check', '--dir', dest)
    assert.equal(check.code, 2, 'le répertoire lib/ entier manquant est un problème côté dépôt (l’ancienne implémentation sortait en 1 + pile ENOENT) : ' + check.out)
    assert.match(check.out, /source absente\s+lib\//, 'doit nommer le répertoire lib/ entier : ' + check.out)
    assert.match(check.out, /répertoire lib absent 1 «lib»/, 'la ligne de résumé doit former un segment à part (ne doit pas compter dans « sources TARGETS absentes ») : ' + check.out)
    assert.doesNotMatch(check.out, /source absente\s+lib\/index\.js/, 'quand le répertoire entier a disparu, ne pas décharger 10 lignes fichier par fichier (même cause) : ' + check.out)
    assert.doesNotMatch(check.out, /ENOENT/, 'ne doit pas rejeter ENOENT sur l’utilisateur : ' + check.out)
    assert.doesNotMatch(check.out, /^\s+at .+sync-profile\.mjs:\d+/m, 'ne doit pas lever de pile : ' + check.out)
    assert.deepEqual(snapshot(dest), before, '--check ne doit pas écrire sur disque')

    const repaired = runScript(script, '--repair', '--dir', dest)
    assert.equal(repaired.code, 2, '--repair ne peut pas davantage corriger une source manquante (2) : ' + repaired.out)
    assert.match(repaired.out, /Répertoire absent du dépôt : lib/)
    assert.doesNotMatch(repaired.out, /relié|retiré\s+lib\/|recopié/, 'quand la source manque, --repair ne doit pas modifier le disque de moitié : ' + repaired.out)
    assert.deepEqual(snapshot(dest), before, '--repair a modifié le profil alors que la source manquait (doit échouer avant toute écriture disque)')
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

test('le répertoire lib/ entier manque dans le profil : --check nomme et sort en 1 (l’ancienne implémentation faisait lever une pile ENOENT par readdirSync)', () => {
  buildDest()
  rmSync(join(DEST, 'lib'), { recursive: true, force: true })

  const check = runSync('--check', '--dir', DEST)
  assert.equal(check.code, 1, 'le profil n’a pas le répertoire lib/ entier (--repair peut réparer) : ' + check.out)
  // le nombre est dérivé de TARGETS, pas codé en dur : ajouter un module lib/ exigerait de changer la constante, et ce cas rougirait au prétexte « celui qui a changé la liste n’a pas changé celui-ci »,
  // alors qu’il doit vraiment prouver « chaque entrée du répertoire lib/ entier est comptée comme manquante ».
  const libCount = scriptTargets().filter((rel) => rel.startsWith('lib/')).length
  assert.match(check.out, new RegExp('manquants ' + libCount + ' \\/ liens rompus 0 \\/ obsolètes 0 \\/ écarts du module de contrôle 0'), libCount + ' fichiers lib doivent tous être comptés comme manquants : ' + check.out)
  assert.match(check.out, /manquants\s+lib\/ «répertoire lib absent du profil/, 'doit nommer que c’est le répertoire entier qui manque : ' + check.out)
  assert.doesNotMatch(check.out, /ENOENT/, 'l’ancienne implémentation faisait lever une pile ENOENT par readdirSync ici : ' + check.out)

  const repaired = runSync('--repair', '--dir', DEST)
  assert.equal(repaired.code, 0, repaired.out)
  const clean = runSync('--check', '--dir', DEST)
  assert.equal(clean.code, 0, 'après correction, tout doit être vert : ' + clean.out)
  assert.match(clean.out, /manquants 0 \/ liens rompus 0 \/ obsolètes 0 \/ écarts du module de contrôle 0$/m)
})

// revue v4, F8 : le jugement d’entrée principal de preflight consistait auparavant à « si import.meta.main n’existe pas → comparer argv[1] caractère par caractère »,
// et s’il ne correspondait pas, il rendait false — la suite de contrôles **sortait en 0 en silence** (aucune sortie, aucun verrou, CI verte). C’est pire qu’un contrôle manquant : c’est du faux vert.
// à présent le jugement est concentré dans la fonction pure resolveIsMain : seul « les deux côtés sont des chemins déterminés et réellement différents » compte comme importé.
const PREFLIGHT = join(ROOT, 'scripts', 'preflight.mjs')
const PREFLIGHT_URL = pathToFileURL(PREFLIGHT).href

test('entrée principale de preflight : quand import.meta.main est disponible, il fait foi (exécution directe / import cohérents)', () => {
  assert.equal(resolveIsMain({ mainFlag: true, moduleUrl: PREFLIGHT_URL, argv1: 'whatever.mjs' }), true)
  assert.equal(resolveIsMain({ mainFlag: false, moduleUrl: PREFLIGHT_URL, argv1: PREFLIGHT }), false)
  // quand le module réel est importé, il n’exporte que des fonctions pures (ne lance pas les contrôles) — c’est la condition pour que le test puisse l’importer
  assert.equal(IS_MAIN, false, 'un import de preflight dans node --test doit être jugé « non entrée »')
})

test('repli de l’entrée principale de preflight : chemin relatif / casse différente comptent comme la même entrée (l’ancienne implémentation comparait caractère par caractère → exit 0 en silence)', () => {
  const relativeEntry = relative(process.cwd(), PREFLIGHT)
  assert.equal(resolveIsMain({ mainFlag: undefined, moduleUrl: PREFLIGHT_URL, argv1: relativeEntry }), true,
    'une exécution directe par chemin relatif doit tourner comme CLI (l’ancienne implémentation donnait false ici → exit 0 en silence)')
  if (process.platform === 'win32') {
    assert.equal(resolveIsMain({ mainFlag: undefined, moduleUrl: PREFLIGHT_URL, argv1: PREFLIGHT.toUpperCase() }), true,
      'sous Windows, une casse différente désigne le même fichier')
  }
  assert.equal(resolveIsMain({ mainFlag: undefined, moduleUrl: PREFLIGHT_URL, argv1: PREFLIGHT }), true)
})

test('repli de l’entrée principale de preflight : quand la comparaison n’aboutit pas, doit tourner comme CLI, pas d’exit 0 en silence', () => {
  // pas d’argv[1] (node -e / REPL) : comme CLI
  assert.equal(resolveIsMain({ mainFlag: undefined, moduleUrl: PREFLIGHT_URL, argv1: undefined }), true)
  assert.equal(resolveIsMain({ mainFlag: undefined, moduleUrl: PREFLIGHT_URL, argv1: '' }), true)
  // résolution de chemin échouée (fichier inexistant / permission) : comme CLI
  assert.equal(resolveIsMain({ mainFlag: undefined, moduleUrl: PREFLIGHT_URL, argv1: join(ROOT, 'no-such-entry.mjs') }), true)
  assert.equal(resolveIsMain({
    mainFlag: undefined, moduleUrl: PREFLIGHT_URL, argv1: PREFLIGHT,
    realpath: () => { throw new Error('EPERM: échec de realpath') },
  }), true)
  // seul « c’est réellement un autre fichier réel » vaut « importé »
  assert.equal(resolveIsMain({ mainFlag: undefined, moduleUrl: PREFLIGHT_URL, argv1: SCRIPT }), false)
})

test('L’import de preflight dans un sous-processus ne lance aucun contrôle', () => {
  const res = spawnSync(process.execPath,
    ['--input-type=module', '-e', `const m = await import(${JSON.stringify(PREFLIGHT_URL)}); console.log('IS_MAIN=' + m.IS_MAIN)`],
    { cwd: ROOT, encoding: 'utf8', timeout: 60000 })
  assert.equal(res.status, 0, String(res.stderr || ''))
  assert.equal(String(res.stdout || '').trim(), 'IS_MAIN=false', 'un import ne doit pas lancer les contrôles (et encore moins sortir en 0 en silence)')
})
