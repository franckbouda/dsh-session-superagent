// la dérive du sous-paquet de portes doit être attrapée par sync-profile (correctif 0.10.8, F8 faux vert).
//
// reconstitution de la scène : C1 a modifié packages/dsh-gate/lib/index.js sans bump de version → les deux package.json sont identiques auoctet près.
// l’ancien script ne comparait que package.json, donc --check rapportait « 缺失 0 / 断链 0 / 陈旧 0 », exit 0 (faux vert),
// et --repair ne remplaçait pas non plus : le profile continuait de faire tourner l’ancienne implémentation.
//
// DEST doit être sur le même volume que le dépôt : les fichiers du plugin principal sont en liens physiques pour avoir le même inode (le script utilise l’inode pour juger « déjà synchronisé »),
// un lien physique inter-volumes donne EXDEV, d’où le non-usage de os.tmpdir() ici.
import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
// analyse des lignes profile de preflight (fonction pure) : le texte clean / drift du quatrième segment « dérive du sous-paquet de portes » est pinse par ce fichier.
// ce fichier est CLI et module : à l’import, il n’exporte que des fonctions pures et ne fait pas vraiment tourner toute la passe de portes (le corps est dans IS_MAIN).
// S1 v5 : le jugement d’entrée principal (resolveIsMain) est aussi exporté comme fonction pure — exécution directe et import doivent utiliser le même jugement,
// et la branche de repli ne doit pas sortir en 0 en silence (revue v4, F8).
import { IS_MAIN, resolveIsMain, summarizeProfileCheck } from '../scripts/preflight.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'sync-profile.mjs')
const GATE_SRC = join(ROOT, 'packages', 'dsh-gate')
const GATE_REL = 'node_modules/@mycf711/dsh-gate'
const DEST = join(dirname(ROOT), '.tmp-sync-profile-drift-' + process.pid)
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
    writeFileSync(lib, readFileSync(lib, 'utf8') + '\n// stale profile copy（模拟 profile 里还是旧实现）\n')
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
 * crée sur le même volume que le dépôt une copie minimale exécutable : `scripts/sync-profile.mjs` + les fichiers visés par TARGETS + le sous-paquet de portes.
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

test('la lib du sous-paquet de portes a changé, pas son package.json : --check doit être rouge (l’ancien script donnait ici un faux vert)', () => {
  buildDest({ staleGate: true })
  // les deux lignes qui expliquent le faux vert : package.json identique, lib différente → comparer uniquement package.json passe forcément
  assert.equal(sha256(join(GATE_SRC, 'package.json')), sha256(join(DEST, GATE_REL, 'package.json')))
  assert.notEqual(sha256(join(GATE_SRC, 'lib', 'index.js')), sha256(join(DEST, GATE_REL, 'lib', 'index.js')))
  const res = runSync('--check', '--dir', DEST)
  assert.equal(res.code, 1, 's’il y a une dérive, doit sortir en 1 : ' + res.out)
  // les périmés restent à 0 : la dérive n’est consignée que dans le quatrième segment (S1 a retiré la cale « fusionnée dans les périmés » — preflight analyse déjà le quatrième segment)
  assert.match(res.out, /缺失 0 \/ 断链 0 \/ 陈旧 0 \/ 门禁子包漂移 1/)
  assert.match(res.out, /内容与 packages\/dsh-gate 不一致：lib\/index\.js/)
})

test('après --repair forcé, --check est tout à zéro et les hashes du sous-paquet de portes concordent fichier par fichier', () => {
  buildDest({ staleGate: true })
  const repaired = runSync('--repair', '--dir', DEST)
  assert.equal(repaired.code, 0)
  assert.match(repaired.out, /recopied node_modules\/@mycf711\/dsh-gate/)
  const check = runSync('--check', '--dir', DEST)
  assert.equal(check.code, 0, 'après correction, tout doit être vert : ' + check.out)
  assert.match(check.out, /缺失 0 \/ 断链 0 \/ 陈旧 0 \/ 门禁子包漂移 0/)
  for (const rel of ['package.json', 'lib/index.js', 'bin/gate.mjs']) {
    assert.equal(sha256(join(GATE_SRC, rel)), sha256(join(DEST, GATE_REL, rel)), rel + ' doit être identique auoctet près au dépôt')
  }
})

test('les modifications de test/ et du README du sous-paquet de portes ne comptent pas comme dérive (seuls les fichiers d’exécution sont comparés, pas de recopie répétée pour des éléments de développement)', () => {
  buildDest()
  writeFileSync(join(DEST, GATE_REL, 'README.md'), '# 本地临时说明\n')
  const anyTest = join(DEST, GATE_REL, 'test', 'cli.test.mjs')
  if (existsSync(anyTest)) writeFileSync(anyTest, readFileSync(anyTest, 'utf8') + '\n// local note\n')
  const res = runSync('--check', '--dir', DEST)
  assert.equal(res.code, 0, 'si les fichiers d’exécution concordent, ne doit pas signaler de dérive : ' + res.out)
  assert.match(res.out, /门禁子包漂移 0/)
})

test('modifier uniquement gates/default.json doit aussi signaler la dérive (Q1R-M1 : les règles par défaut sont un comportement d’exécution)', () => {
  // DEFAULT_GATE_PATH de `packages/dsh-gate/lib/index.js` pointe vers gates/default.json :
  // changer uniquement les règles par défaut = le comportement change, le profile non. Le laisser de côté, et le faux vert se rejoue sur un autre fichier.
  buildDest()
  const defaultRule = join(DEST, GATE_REL, 'gates', 'default.json')
  assert.equal(existsSync(defaultRule), true, 'le sous-paquet de portes doit avoir ses règles par défaut d’exécution gates/default.json')
  writeFileSync(defaultRule, readFileSync(defaultRule, 'utf8').replace('{', '{\n'))
  const res = runSync('--check', '--dir', DEST)
  assert.equal(res.code, 1, 'des règles par défaut modifiées doivent donner le rouge : ' + res.out)
  assert.match(res.out, /内容与 packages\/dsh-gate 不一致：gates\/default\.json/)
  assert.match(res.out, /门禁子包漂移 1/)
  const repaired = runSync('--repair', '--dir', DEST)
  assert.equal(repaired.code, 0)
  assert.equal(sha256(join(GATE_SRC, 'gates', 'default.json')), sha256(defaultRule), 'après --repair, les règles par défaut doivent être identiques auoctet près')
})

// ── protection anti-oubli de TARGETS (S1) ────────────────────────────────────────────────────────
// Forme de récurrence de l’incident 1 (2026-11-01) : lib/body.js ajouté sans entrer dans TARGETS → fichier manquant dans le profile → tout le plugin ne se monte pas.
// le même piège plus discret : l’autocontrôle post-installation `bin/check.mjs` (T35) et les `assets/icon-*.png` lus directement par l’hôte n’ont jamais été dans TARGETS,
// et `--check` imprimait quand même « 缺失 0 / 断链 0 / 陈旧 0 » — modifier sans synchroniser, et ne pas signaler la non-synchronisation, revient à n’avoir aucune porte.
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
    'ces fichiers d’exécution ne sont pas dans TARGETS : les modifier ne se synchronisera pas dans le profile, alors que --check reste tout à zéro (tout nouveau fichier d’exécution doit être ajouté à la liste) : ' + missing.join(', '))

  // dans l’autre sens : la liste ne doit pas contenir d’éléments de développement — sinon le profile aurait des tests et de la documentation en trop (et on ne devrait pas les y faire entrer par récursion de répertoire)
  // le plugin principal et la CLI de portes empaquetée indépendamment importent ce module d’exécution.
  const gateDisplay = 'packages/dsh-gate/lib/display-fr.js'
  assert.ok(readFileSync(join(ROOT, 'lib/index.js'), 'utf8').includes("from '../" + gateDisplay + "'"))
  const dev = scriptTargets().filter((rel) =>
    rel !== gateDisplay && /^(test|docs|scripts|packages)\//.test(rel))
  assert.deepEqual(dev, [], 'TARGETS ne doivent pas contenir d’éléments de développement (test/ docs/ scripts/ packages/) : ' + dev.join(', '))

  // seuls les fichiers publiés avec le paquet peuvent apparaître dans le profile : la liste contenant quelque chose de non publié, la copie installée par npm en sera quand même dépourvue
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const published = pkg.files || []
  const notPublished = scriptTargets().filter((rel) => rel !== 'package.json'
    && !published.some((entry) => entry.endsWith('/') ? rel.startsWith(entry) : entry === rel))
  assert.deepEqual(notPublished, [], 'ces fichiers ne sont pas publiés avec le paquet, le profile installé par npm ne les aura pas : ' + notPublished.join(', '))
})

// ── garde inverse de TARGETS (S1) ────────────────────────────────────────────────────
// une autre forme de récurrence de l’incident 1 : l’entrée de liste est encore là, mais **le fichier a été supprimé**.
// l’ancienne implémentation faisait `if (!existsSync(src)) continue` en boucle, saut en silence — `--check` rapportait toujours « 缺失 0 / 断链 0 / 陈旧 0 »
// exit 0 (faux vert), et le cas dérivé (sens dépôt → liste) était aussi tout vert. Mesuré le 2026-11-08 en supprimant bin/check.mjs dans une copie du dépôt.

test('chaque entrée de TARGETS doit vraiment exister dans le dépôt (nommer quand l’entrée et le fichier ne concordent pas)', () => {
  const absent = scriptTargets().filter((rel) => !existsSync(join(ROOT, rel)))
  assert.deepEqual(absent, [],
    'ces entrées de TARGETS n’existent pas dans le dépôt : --check ne trouve pas le fichier source (l’ancienne implémentation sautait en silence → faux vert) ; restaurer le fichier, ou les retirer de TARGETS : ' + absent.join(', '))
})

test('supprimer une entrée TARGETS dans une copie du dépôt : --check rouge (code de sortie 2) et nomme l’entrée, l’ancienne implémentation sortait en 0 ici', () => {
  const { copy, dest: copyDest, script } = makeRepoCopy('s1-targets-copy')
  try {
    assert.equal(runScript(script, '--repair', '--dir', copyDest).code, 0, 'la copie doit d’abord pouvoir créer un profile propre')

    // supprimer le fichier visé par une entrée de liste : le lien physique dans dest est encore là (l’inode vit encore), donc « manquants » reste à 0
    rmSync(join(copy, 'bin', 'check.mjs'))
    const res = runScript(script, '--check', '--dir', copyDest)
    assert.equal(res.code, 2, 'une entrée de liste inexistante dans le dépôt doit donner le rouge (2 = problème côté dépôt, --repair ne peut pas le corriger) : ' + res.out)
    assert.match(res.out, /缺源\s+bin\/check\.mjs/, 'doit nommer l’entrée concernée : ' + res.out)
    assert.match(res.out, /缺失 0 \/ 断链 0 \/ 陈旧 0 \/ 门禁子包漂移 0 \/ TARGETS 缺源 1（bin\/check\.mjs）/)

    // l’autre moitié de l’ancien faux vert : la règle dérivée ne regarde que « dépôt → liste », ce qui **reste vrai** ici — d’où la nécessité du garde d’existence ci-dessus
    const listed = new Set(scriptTargets())
    assert.deepEqual(derivedRuntimeFiles(copy).filter((rel) => !listed.has(rel)), [],
      'le sens dérivé ne signale rien quand le fichier manque, c’est la forme tout vert de l’ancienne implémentation')

    // --repair non plus ne doit pas feindre la réparation (le fichier ne revient pas tout seul)
    const repaired = runScript(script, '--repair', '--dir', copyDest)
    assert.equal(repaired.code, 2, '--repair ne peut pas davantage : ' + repaired.out)
    assert.match(repaired.out, /TARGETS 有 1 条在仓库里不存在/)
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

// ── quatrième segment de preflight (dérive du sous-paquet de portes) : cas in-dépôt des deux types clean / drift ────────────────
// revue v3, R4 : cette ligne n’avait que des exécutions manuelles et la revérification V1 — supprimer l’analyse du quatrième segment (la forme du faux vert 0.10.8) laissait les tests tout verts.
// on ancre maintenant l’analyse de preflight (summarizeProfileCheck de scripts/preflight.mjs, source unique de vérité)
// sur deux **sorties réellement produites** clean / drift + un ancien format : clean ne doit pas ajouter de bruit au quatrième segment, drift doit nommer.

test('quatrième segment de preflight clean : l’analyse d’un --check réellement produit est « propre et sans bruit au quatrième segment »', () => {
  buildDest()
  const res = runSync('--check', '--dir', DEST)
  assert.equal(res.code, 0, 'un profile propre doit sortir en 0 : ' + res.out)
  const summary = summarizeProfileCheck(res.out)
  assert.equal(summary.clean, true)
  assert.equal(summary.drifted, 0)
  assert.equal(summary.gateDrift, 0)
  assert.equal(summary.detail, '缺失 0 / 断链 0 / 陈旧 0', 'quand tout est vert, on ne devrait voir que trois nombres (le quatrième segment n’apparaît qu’en cas de dérive)')
  // clean sans bruit (S1 v6) : à partir du cinquième segment, ils n’apparaissent qu’en valeur non nulle ; quand c’est propre, la ligne de résumé doit contenir **seulement** quatre segments,
  // sans aucune impression de détail « source manquante / import échoué ».
  const summaryLine = (res.out.match(/^缺失 \d+ \/ 断链 \d+ \/ 陈旧 \d+ \/ 门禁子包漂移 \d+.*$/m) || [''])[0]
  assert.equal(summaryLine, '缺失 0 / 断链 0 / 陈旧 0 / 门禁子包漂移 0', 'quand c’est propre, la ligne de résumé ne doit avoir que quatre segments (clean sans bruit)')
  assert.doesNotMatch(res.out, /缺源|import   /, 'quand c’est propre, aucun détail source manquante / import ne doit apparaître : ' + res.out)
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
    '缺失 0 / 断链 0 / 陈旧 0 / 门禁子包漂移 1（lib/index.js），跑 node scripts/sync-profile.mjs --repair')
})

test('quatrième segment de preflight : l’ancien format (trois segments seulement) ne laisse pas lire la dérive, doit être traité comme non propre', () => {
  const summary = summarizeProfileCheck('缺失 0 / 断链 2 / 陈旧 0' + String.fromCharCode(10) + '相对 import 全部可解析 ✓')
  assert.equal(summary.clean, false, 'sans voir le quatrième segment, on ne peut pas prouver que le sous-paquet de portes ne dérive pas')
  assert.equal(summary.detail, '缺失 0 / 断链 2 / 陈旧 0')
})

test('cinquième segment de preflight, source TARGETS manquante : doit être analysé, nommé, et ne compte pas comme propre', () => {
  const out = '缺源     bin/check.mjs（仓库里没有这个文件：恢复它，或把这一行从 TARGETS 删掉）'
    + String.fromCharCode(10) + '缺失 0 / 断链 0 / 陈旧 0 / 门禁子包漂移 0 / TARGETS 缺源 1（bin/check.mjs）'
  const summary = summarizeProfileCheck(out)
  assert.equal(summary.clean, false)
  assert.equal(summary.manifest, 1)
  assert.equal(summary.detail,
    '缺失 0 / 断链 0 / 陈旧 0 / TARGETS 缺源 1（bin/check.mjs），仓库侧问题（--repair 修不了）')
})

// ── S1 v6 : le cinquième segment séparé par catégorie (v5 Q1 L3) ─────────────────────────────────────
// auparavant, `TARGETS 缺源 N` englobait aussi `packages/dsh-gate` (répertoire entier manquant) — ce n’est pas une entrée TARGETS,
// et la ligne de résumé laissait croire que la liste le contenait. Désormais les trois catégories de sources manquantes côté dépôt forment chacune son segment, preflight analyse et nomme séparément.
test('cinquième segment de preflight : répertoire lib manquant / source du sous-paquet de portes manquante / imports relatifs manquants, chacun en son segment, aucun ne compte comme propre', () => {
  const base = '缺失 0 / 断链 0 / 陈旧 0 / 门禁子包漂移 0'

  const libDir = summarizeProfileCheck('缺源     lib/（仓库里没有整个 lib 目录：恢复它，--repair 修不了）'
    + String.fromCharCode(10) + base + ' / lib 目录缺失 1（lib）')
  assert.equal(libDir.clean, false)
  assert.equal(libDir.libDirMissing, 1)
  assert.equal(libDir.manifest, 0, 'lib n’est pas une entrée TARGETS (v5 Q1 L3)')
  assert.equal(libDir.detail, '缺失 0 / 断链 0 / 陈旧 0 / lib 目录缺失 1（lib），仓库侧问题（--repair 修不了）')

  const gate = summarizeProfileCheck(base + ' / 门禁子包源缺失 1（packages/dsh-gate）')
  assert.equal(gate.clean, false)
  assert.equal(gate.gateSourceMissing, 1)
  assert.equal(gate.manifest, 0, 'packages/dsh-gate n’est pas une entrée TARGETS (v5 Q1 L3)')
  assert.equal(gate.detail, '缺失 0 / 断链 0 / 陈旧 0 / 门禁子包源缺失 1（packages/dsh-gate），仓库侧问题（--repair 修不了）')

  const imports = summarizeProfileCheck(base + ' / 相对 import 缺失 2（body.js -> ./a.js, index.js -> ./b.js）')
  assert.equal(imports.clean, false)
  assert.equal(imports.importMissing, 2)
  assert.equal(imports.detail,
    '缺失 0 / 断链 0 / 陈旧 0 / 相对 import 缺失 2（body.js -> ./a.js, index.js -> ./b.js），仓库侧问题（--repair 修不了）')

  // les quatre catégories présentes en même temps : chaque segment doit être analysé (ne reconnaître pas seulement le premier)
  const all = summarizeProfileCheck(base
    + ' / TARGETS 缺源 1（bin/check.mjs） / lib 目录缺失 1（lib）'
    + ' / 门禁子包源缺失 1（packages/dsh-gate） / 相对 import 缺失 1（body.js -> ./x.js）')
  assert.equal(all.clean, false)
  assert.equal(all.manifest, 1)
  assert.equal(all.libDirMissing, 1)
  assert.equal(all.gateSourceMissing, 1)
  assert.equal(all.importMissing, 1)
})

// ── S1 v5 : échec avant écriture disque si source manquante / sous-paquet de portes entièrement manquant / entrée principale ─────────────────────
// revue v4, F6 : quand la source manque, `--repair` faisait d’abord tout ce qu’il pouvait (relink / copie du sous-paquet / prune des périmés), puis sortait en 2.
// quand ce qui manque est `lib/*.js`, la copie du profile avait déjà été supprimée comme « périmée » — ne pas pouvoir réparer tout en modifiant le disque, c’est la pire forme d’échec
// (l’utilisateur croit à une simple erreur, alors que le profile est déjà modifié de moitié). Les problèmes côté dépôt doivent donc être jugés rouges **avant toute écriture disque**.

test('source TARGETS manquante : --check / --repair doivent tous deux échouer avant toute écriture disque (sans relink / copie / prune préalable)', () => {
  const { copy, dest, script } = makeRepoCopy('s1-repair-atomic')
  try {
    assert.equal(runScript(script, '--repair', '--dir', dest).code, 0, 'la copie doit d’abord pouvoir créer un profile propre')
    // créer trois types de dérive que « --repair aurait normalement modifiées sur le disque » : lien cassé / périmé / contenu du sous-paquet de portes en divergence
    rmSync(join(dest, 'lib', 'body.js'))
    writeFileSync(join(dest, 'lib', 'body.js'), readFileSync(join(copy, 'lib', 'body.js')))
    writeFileSync(join(dest, 'lib', 'zzz-stale.js'), '// 仓库已删除的陈旧文件\n')
    const gateIndex = join(dest, GATE_REL, 'lib', 'index.js')
    writeFileSync(gateIndex, readFileSync(gateIndex, 'utf8') + '\n// stale gate copy（profile 里还是旧实现）\n')
    const before = snapshot(dest)

    // côté dépôt, supprimer une entrée TARGETS : --repair ne peut pas faire apparaître le fichier, doit donc être rouge avant toute écriture disque
    rmSync(join(copy, 'assets', 'icon-180.png'))
    const check = runScript(script, '--check', '--dir', dest)
    assert.equal(check.code, 2, 'une source manquante est un problème côté dépôt (2) : ' + check.out)
    assert.match(check.out, /缺源\s+assets\/icon-180\.png/, 'doit nommer l’entrée concernée : ' + check.out)
    assert.match(check.out, /TARGETS 缺源 1（assets\/icon-180\.png）/, 'la ligne de résumé doit compter dans le cinquième segment : ' + check.out)
    assert.deepEqual(snapshot(dest), before, '--check 不该写盘')

    const repaired = runScript(script, '--repair', '--dir', dest)
    assert.equal(repaired.code, 2, '--repair ne peut pas davantage corriger une source manquante (2) : ' + repaired.out)
    assert.match(repaired.out, /TARGETS 有 1 条在仓库里不存在：assets\/icon-180\.png/)
    assert.doesNotMatch(repaired.out, /relinked|pruned|recopied/, 'quand la source manque, --repair ne doit pas modifier le disque de moitié : ' + repaired.out)
    assert.deepEqual(snapshot(dest), before, '--repair a modifié le profile alors que la source manquait (doit échouer avant toute écriture disque)')
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

// v4 审查 F7：`packages/dsh-gate` 整个目录在仓库里缺失时，旧实现 `if (existsSync(gateSrc))` 静默跳过 ——
// profile 检查可能仍然「四段全零」，门禁子包根本没人管。这也是仓库侧问题：--repair 修不了，必须点名 + exit 2。
test('le répertoire entier du sous-paquet de portes manque dans le dépôt : --check / --repair nomment tous les deux et sortent en 2 (l’ancienne implémentation sautait en silence)', () => {
  const { copy, dest, script } = makeRepoCopy('s1-gate-src-missing')
  try {
    assert.equal(runScript(script, '--repair', '--dir', dest).code, 0, 'la copie doit d’abord pouvoir créer un profile propre')
    rmSync(join(copy, 'packages', 'dsh-gate'), { recursive: true, force: true })
    const before = snapshot(dest)

    const check = runScript(script, '--check', '--dir', dest)
    assert.equal(check.code, 2, 'un répertoire source du sous-paquet de portes manquant doit donner le rouge (l’ancienne implémentation sortait en 0) : ' + check.out)
    assert.match(check.out, /缺源\s+packages\/dsh-gate/, 'doit nommer que c’est le répertoire du sous-paquet de portes qui manque : ' + check.out)
    assert.match(check.out, /门禁子包源缺失 1（packages\/dsh-gate）/, 'le cinquième segment doit nommer séparément par catégorie (v5 Q1 L3)')
    assert.doesNotMatch(check.out, /TARGETS 缺源 1（packages\/dsh-gate）/,
      'packages/dsh-gate n’est pas une entrée TARGETS, ne doit pas compter dans « TARGETS 缺源 »')
    assert.doesNotMatch(check.out, /缺失 0 \/ 断链 0 \/ 陈旧 0 \/ 门禁子包漂移 0$/m,
      'ancien faux vert : quatre segments tout à zéro sans aucun sous-paquet de portes')

    const repaired = runScript(script, '--repair', '--dir', dest)
    assert.equal(repaired.code, 2, '--repair 修不了缺源：' + repaired.out)
    assert.deepEqual(snapshot(dest), before, 'quand la source manque, --repair ne doit pas écrire sur le disque')
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

// sens opposé côté profile : le répertoire entier `node_modules/@mycf711/dsh-gate` n’est pas installé — ici --repair **peut** réparer (copie récursive).
// l’ancienne implémentation se contentait, dans --check, d’incrémenter « 缺失 » de 1 sans nommer ; l’utilisateur voyant « 缺失 1 » ignorait ce qui manquait.
test('le répertoire entier du sous-paquet de portes manque dans le profile : --check nomme (缺失 1), --repair répare par copie récursive', () => {
  buildDest()
  const gateDst = join(DEST, GATE_REL)
  rmSync(gateDst, { recursive: true, force: true })

  const check = runSync('--check', '--dir', DEST)
  assert.equal(check.code, 1, 'un sous-paquet de portes manquant dans le profile doit donner le rouge : ' + check.out)
  assert.match(check.out, /缺失\s+node_modules\/@mycf711\/dsh-gate/, 'doit nommer que c’est le répertoire du sous-paquet de portes qui manque : ' + check.out)
  assert.match(check.out, /缺失 1 \/ 断链 0 \/ 陈旧 0 \/ 门禁子包漂移 0/)

  const repaired = runSync('--repair', '--dir', DEST)
  assert.equal(repaired.code, 0, repaired.out)
  assert.match(repaired.out, /copied\s+node_modules\/@mycf711\/dsh-gate/)
  const clean = runSync('--check', '--dir', DEST)
  assert.equal(clean.code, 0, 'après correction, tout doit être vert : ' + clean.out)
  assert.match(clean.out, /缺失 0 \/ 断链 0 \/ 陈旧 0 \/ 门禁子包漂移 0/)
  for (const rel of ['package.json', 'lib/index.js', 'bin/gate.mjs']) {
    assert.equal(sha256(join(GATE_SRC, rel)), sha256(join(gateDst, rel)), rel + ' doit être identique auoctet près au dépôt')
  }
})

// ── S1 v6 : imports relatifs en échec avant écriture / répertoire lib entier manquant (v5 Q1 L1-L2) ──────────────
// Q1 L1 mesuré (sonde 4) : l’ancienne implémentation faisait d’abord `relinked lib/body.js`, `pruned lib/zzz-stale.js`, puis
// puis « 相对 import 解析失败 » + exit 2 — l’atomicité ne couvrait que `repoMissing`, un troisième erreur côté dépôt modifiait quand même le disque.
// à présent, le calcul de `missingImports` est avancé avant toute écriture disque et, avec les sources manquantes, décide de `REPO_BLOCKED`.
test('imports relatifs manquants : --check / --repair doivent tous deux échouer avant toute écriture disque (l’ancienne implémentation faisait relink / prune puis sortait en 2)', () => {
  const { copy, dest, script } = makeRepoCopy('s1-import-missing')
  try {
    assert.equal(runScript(script, '--repair', '--dir', dest).code, 0, 'la copie doit d’abord pouvoir créer un profile propre')
    // créer trois types de dérive que « --repair aurait normalement modifiées sur le disque » : lien cassé / périmé / contenu du sous-paquet de portes en divergence
    rmSync(join(dest, 'lib', 'body.js'))
    writeFileSync(join(dest, 'lib', 'body.js'), readFileSync(join(copy, 'lib', 'body.js')))
    writeFileSync(join(dest, 'lib', 'zzz-stale.js'), '// 仓库已删除的陈旧文件\n')
    const gateIndex = join(dest, GATE_REL, 'lib', 'index.js')
    writeFileSync(gateIndex, readFileSync(gateIndex, 'utf8') + '\n// stale gate copy（profile 里还是旧实现）\n')
    const before = snapshot(dest)

    // côté dépôt : ajouter dans lib/body.js un import relatif non résoluble
    writeFileSync(join(copy, 'lib', 'body.js'),
      readFileSync(join(copy, 'lib', 'body.js'), 'utf8') + "\nimport './definitely-missing-module.js'\n")

    const check = runScript(script, '--check', '--dir', dest)
    assert.equal(check.code, 2, 'un import relatif manquant est un problème côté dépôt (2) : ' + check.out)
    assert.match(check.out, /import\s+body\.js -> \.\/definitely-missing-module\.js/, 'doit nommer l’import concerné : ' + check.out)
    assert.match(check.out, /相对 import 缺失 1（body\.js -> \.\/definitely-missing-module\.js）/, 'la ligne de résumé doit compter dans le cinquième segment : ' + check.out)
    assert.deepEqual(snapshot(dest), before, '--check 不该写盘')

    const repaired = runScript(script, '--repair', '--dir', dest)
    assert.equal(repaired.code, 2, '--repair ne peut pas corriger un import relatif manquant (2) : ' + repaired.out)
    assert.match(repaired.out, /相对 import 解析失败：body\.js -> \.\/definitely-missing-module\.js/)
    assert.doesNotMatch(repaired.out, /relinked|pruned|recopied/, 'quand un import manque, --repair ne doit pas modifier le disque de moitié : ' + repaired.out)
    assert.deepEqual(snapshot(dest), before, '--repair a modifié le profile alors qu’un import manquait (doit échouer avant toute écriture disque)')
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

// Q1 L2 : quand le répertoire `lib/` entier manque, `readdirSync(libDir)` de l’ancienne implémentation levait d’abord `ENOENT` — `--check`
// sortait en 1 + pile (preflight ne pouvait lire que « (无输出) »), au lieu de « source manquante + exit 2 + nommage ».
test('le répertoire lib/ entier manque dans le dépôt : --check / --repair sortent tous les deux en 2 + nommage, sans lever de pile ENOENT', () => {
  const { copy, dest, script } = makeRepoCopy('s1-lib-dir-missing')
  try {
    assert.equal(runScript(script, '--repair', '--dir', dest).code, 0, 'la copie doit d’abord pouvoir créer un profile propre')
    const before = snapshot(dest)
    rmSync(join(copy, 'lib'), { recursive: true, force: true })

    const check = runScript(script, '--check', '--dir', dest)
    assert.equal(check.code, 2, 'le répertoire lib/ entier manquant est un problème côté dépôt (l’ancienne implémentation sortait en 1 + pile ENOENT) : ' + check.out)
    assert.match(check.out, /缺源\s+lib\//, 'doit nommer le répertoire lib/ entier : ' + check.out)
    assert.match(check.out, /lib 目录缺失 1（lib）/, 'la ligne de résumé doit former un segment à part (ne doit pas compter dans « TARGETS 缺源 ») : ' + check.out)
    assert.doesNotMatch(check.out, /缺源\s+lib\/index\.js/, 'quand le répertoire entier a disparu, ne pas décharger 10 lignes fichier par fichier (même cause) : ' + check.out)
    assert.doesNotMatch(check.out, /ENOENT/, 'ne doit pas rejeter ENOENT sur l’utilisateur : ' + check.out)
    assert.doesNotMatch(check.out, /^\s+at .+sync-profile\.mjs:\d+/m, 'ne doit pas lever de pile : ' + check.out)
    assert.deepEqual(snapshot(dest), before, '--check 不该写盘')

    const repaired = runScript(script, '--repair', '--dir', dest)
    assert.equal(repaired.code, 2, '--repair ne peut pas davantage corriger une source manquante (2) : ' + repaired.out)
    assert.match(repaired.out, /仓库里没有整个 lib 目录：lib/)
    assert.doesNotMatch(repaired.out, /relinked|pruned|recopied/, 'quand la source manque, --repair ne doit pas modifier le disque de moitié : ' + repaired.out)
    assert.deepEqual(snapshot(dest), before, '--repair a modifié le profile alors que la source manquait (doit échouer avant toute écriture disque)')
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
})

// profile 侧相反方向：整个 `lib/` 目录没装 —— 这一条 --repair **能**修（按 TARGETS 重建硬链接）。
// 旧实现在这里 `readdirSync(join(DEST, 'lib'))` 抛 ENOENT 栈（exit 1 + 崩），--check 永远红不了。
test('le répertoire lib/ entier manque dans le profile : --check nomme et sort en 1 (l’ancienne implémentation faisait lever une pile ENOENT par readdirSync)', () => {
  buildDest()
  rmSync(join(DEST, 'lib'), { recursive: true, force: true })

  const check = runSync('--check', '--dir', DEST)
  assert.equal(check.code, 1, 'le profile n’a pas le répertoire lib/ entier (--repair peut réparer) : ' + check.out)
  // le nombre est dérivé de TARGETS, pas codé en dur : ajouter un module lib/ exigerait de changer la constante, et ce cas rougirait au prétexte « celui qui a changé la liste n’a pas changé celui-ci »,
  // alors qu’il doit vraiment prouver « chaque entrée du répertoire lib/ entier est comptée comme manquante ».
  const libCount = scriptTargets().filter((rel) => rel.startsWith('lib/')).length
  assert.match(check.out, new RegExp('缺失 ' + libCount + ' \\/ 断链 0 \\/ 陈旧 0 \\/ 门禁子包漂移 0'), libCount + ' fichiers lib doivent tous être comptés comme manquants : ' + check.out)
  assert.match(check.out, /缺失\s+lib\/（profile 里没有整个 lib 目录/, 'doit nommer que c’est le répertoire entier qui manque : ' + check.out)
  assert.doesNotMatch(check.out, /ENOENT/, 'l’ancienne implémentation faisait lever une pile ENOENT par readdirSync ici : ' + check.out)

  const repaired = runSync('--repair', '--dir', DEST)
  assert.equal(repaired.code, 0, repaired.out)
  const clean = runSync('--check', '--dir', DEST)
  assert.equal(clean.code, 0, 'après correction, tout doit être vert : ' + clean.out)
  assert.match(clean.out, /缺失 0 \/ 断链 0 \/ 陈旧 0 \/ 门禁子包漂移 0$/m)
})

// revue v4, F8 : le jugement d’entrée principal de preflight consistait auparavant à « si import.meta.main n’existe pas → comparer argv[1] caractère par caractère »,
// et s’il ne correspondait pas, il rendait false — toute la passe de portes **sortait en 0 en silence** (aucune sortie, aucun verrou, CI verte). C’est pire qu’un contrôle manquant : c’est du faux vert.
// à présent le jugement est concentré dans la fonction pure resolveIsMain : seul « les deux côtés sont des chemins déterminés et réellement différents » compte comme importé.
const PREFLIGHT = join(ROOT, 'scripts', 'preflight.mjs')
const PREFLIGHT_URL = pathToFileURL(PREFLIGHT).href

test('entrée principale de preflight : quand import.meta.main est disponible, il fait foi (exécution directe / import cohérents)', () => {
  assert.equal(resolveIsMain({ mainFlag: true, moduleUrl: PREFLIGHT_URL, argv1: 'whatever.mjs' }), true)
  assert.equal(resolveIsMain({ mainFlag: false, moduleUrl: PREFLIGHT_URL, argv1: PREFLIGHT }), false)
  // quand le module réel est importé, il n’exporte que des fonctions pures (ne fait pas tourner les portes) — c’est la condition pour que le test puisse l’importer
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
    realpath: () => { throw new Error('EPERM: realpath 解析失败') },
  }), true)
  // seul « c’est réellement un autre fichier réel » vaut « importé »
  assert.equal(resolveIsMain({ mainFlag: undefined, moduleUrl: PREFLIGHT_URL, argv1: SCRIPT }), false)
})

test('preflight importé ne fait pas tourner toute la passe de portes (contrôle par sous-processus : sa propre sortie uniquement)', () => {
  const res = spawnSync(process.execPath,
    ['--input-type=module', '-e', `const m = await import(${JSON.stringify(PREFLIGHT_URL)}); console.log('IS_MAIN=' + m.IS_MAIN)`],
    { cwd: ROOT, encoding: 'utf8', timeout: 60000 })
  assert.equal(res.status, 0, String(res.stderr || ''))
  assert.equal(String(res.stdout || '').trim(), 'IS_MAIN=false', 'un import ne doit pas faire tourner les portes (et encore moins sortir en 0 en silence)')
})
