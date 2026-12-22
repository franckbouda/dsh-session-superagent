// ③④ de `check-maintenance.mjs` : l’**état intermédiaire de pré-publication** ne doit pas fauxser en CI, mais la rigueur ne doit pas être perdue avec.
//
// pourquoi des cas doivent le pinser (incident en réel, 2026-12-05) :
//   chaque `Merge pull request` sur main déclenchait une CI en failure, 79 notifications d’échec cumulées,
//   l’élément en échec était toujours « cohérence de maintenance ». La cause racine est la séquence de publication — la CI tourne juste après la fusion, le tag est
//   posé ensuite par `release-gh.mjs` ; dans cette fenêtre, « pas de tag » est un état intermédiaire normal.
//
//   et preflight concatène **tous** les sous-éléments FAIL sur la même ligne :
//     FAIL Vérification de la publication   Tag Git de la version courante et Tag lié à un commit
//   quand on ne détend que ④, ③ traîne quand même l’élément entier en rouge, exit 1 — la raison directe de l’existence de ce cas est
//   le faux diagnostic de ce jour-là, où « le regard seul sur la sortie ne disait pas combien d’éléments étaient rouges ».
//
// ce fichier pinse **les deux directions du critère**, pas seulement « la CI passe » :
//   doit être vert — pas de tag + CI (état intermédiaire)
//   doit être rouge — pas de tag + local (la personne qui publie doit le voir)
//   doit être rouge — tag présent mais commit non résoluble (un tag dangling est un vrai défaut, la CI ne doit pas l’avaler)
//   doit être rouge — clone superficiel + zéro tag (la détente échoue, la porte est aveugle)
//
// tout s’exécute dans un **clone temporaire** avec le vrai script : on ne touche pas aux tags de ce dépôt (435 tags ; y toucher, c’est l’incident).
import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT_REL = join('scripts', 'check-maintenance.mjs')

/** chaque fichier lu par le script doit exister dans le clone, sinon le script crache d’abord. */
const NEEDED = ['package.json', 'CHANGELOG.md', 'README.md', join('lib', 'index.js'), 'client.js', SCRIPT_REL]

/**
 * crée un dépôt git minimal : vrai git, vrai tag, vrai script.
 *
 * ne copie pas tout l’arbre — le script ne lit que les 6 fichiers ci-dessus, alors que le dépôt complet a 435 tags et des centaines de Mo d’historique ;
 * un clone complet rendrait ce cas trop lent pour que quelqu’un veuille le lancer (la porte a 1500 cas en dessous).
 */
function makeRepo({ withTag = true, danglingTag = false, shallow = false } = {}) {
  const repo = tempDir('zhuli-maint-')
  const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git(['init', '-q'])
  git(['config', 'user.email', 'test@example.invalid'])
  git(['config', 'user.name', 'test'])

  for (const rel of NEEDED) {
    const dest = join(repo, rel)
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(join(ROOT, rel), dest)
  }
  const version = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version
  const tag = 'v' + version

  git(['add', '-A'])
  git(['commit', '-qm', 'fixture'])
  const head = git(['rev-parse', 'HEAD']).trim()

  if (danglingTag) {
    // scénario : le tag pointe vers un objet qui **n’est pas un commit**. Le construire avec un tree est le plus simple,
    // et c’est une vraie forme de défaut (tag posé sur un tree/blob, `^{commit}` ne le résout pas).
    const tree = git(['rev-parse', 'HEAD^{tree}']).trim()
    git(['tag', tag, tree])
  } else if (withTag) {
    git(['tag', tag, head])
  }
  if (shallow) {
    // vrai clone superficiel, et surtout **vraiment sans tag** : utilisé seul, `--depth 1` laisse git apporter quand même les tags qui pointent
    // vers le commit récupéré (mesuré : --depth 1 seul apporte vX.Y.Z).
    // le `fetch-depth: 1` d’Actions passe par `--depth 1 --no-tags` ; on le reproduit ici.
    const shallowCopy = tempDir('zhuli-maint-shallow-')
    const origin = 'file://' + repo.replace(/\\/g, '/')
    execFileSync('git', ['clone', '-q', '--depth', '1', '--no-tags', origin, shallowCopy], { encoding: 'utf8' })
    for (const rel of NEEDED) cpSync(join(ROOT, rel), join(shallowCopy, rel))
    return { repo: shallowCopy, version, tag, head }
  }
  return { repo, version, tag, head }
}

/** lance le vrai script, renvoie { code, out, items } — les items donnent ok par nom, pour ne pas dépendre uniquement d’un appariement de la chaîne entière. */
function runScript(repo, env = {}, args = []) {
  const finalEnv = { ...process.env, ...env }
  for (const key of ['CI']) if (!(key in env)) delete finalEnv[key]
  try {
    const out = execFileSync(process.execPath, [join(SCRIPT_REL), ...args], {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: finalEnv,
    })
    return { code: 0, out, items: parse(out) }
  } catch (error) {
    const out = String(error.stdout || '') + String(error.stderr || '')
    return { code: error.status ?? 1, out, items: parse(out) }
  }
}

const parse = (out) => {
  const items = {}
  for (const line of String(out).split('\n')) {
    // le format de sortie est `PASS <nom>  <détail>` (deux espaces entre le nom et le détail). Les noms contenant des espaces
    // (« Tag Git de la version courante »), on ne peut pas capturer avec `\S+` — il faut un appariement paresseux jusqu’à ces deux espaces.
    const match = line.match(/^(PASS|FAIL) (.*?) {2}(.*)$/)
    if (match) items[match[2]] = { ok: match[1] === 'PASS', detail: match[3] }
  }
  return items
}

const TAG_ITEM = 'Tag Git de la version courante'
const SHA_ITEM = 'Tag lié à un commit'

test('pas de tag + CI : ③④ passent tous les deux (état intermédiaire de pré-publication), l’élément entier n’est plus faussement rouge', () => {
  const { repo, tag } = makeRepo({ withTag: false })
  const r = runScript(repo, { CI: 'true' })
  assert.equal(r.code, 0, 'sans tag en CI, l’ensemble doit passer, sinon chaque fusion sera rouge :\n' + r.out)
  assert.equal(r.items[TAG_ITEM].ok, true, '③ doit PASSER : ' + JSON.stringify(r.items[TAG_ITEM]))
  assert.equal(r.items[SHA_ITEM].ok, true, '④ doit PASSER : ' + JSON.stringify(r.items[SHA_ITEM]))
  // le texte doit expliquer « pourquoi ça peut passer », sinon la personne suivante verra PASS en croyant que le tag existe vraiment
  assert.match(r.items[TAG_ITEM].detail, /état intermédiaire/, 'le PASS de ③ doit préciser qu’il s’agit d’un état intermédiaire : ' + r.items[TAG_ITEM].detail)
  assert.match(r.items[SHA_ITEM].detail, /état intermédiaire/, 'le PASS de ④ doit préciser qu’il s’agit d’un état intermédiaire : ' + r.items[SHA_ITEM].detail)
  assert.doesNotMatch(r.out, /FAIL /, 'aucun FAIL ne doit apparaître :\n' + r.out)
  assert.equal(tag, 'v' + JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version)
})

test('pas de tag + hors CI : ③④ échouent tous les deux — la rigueur locale n’a rien cédé', () => {
  const { repo } = makeRepo({ withTag: false })
  const r = runScript(repo)
  assert.equal(r.code, 1, 'sans tag local, doit sortir en non-zéro :\n' + r.out)
  assert.equal(r.items[TAG_ITEM].ok, false, '③ doit ÉCHOUER : ' + JSON.stringify(r.items[TAG_ITEM]))
  assert.equal(r.items[SHA_ITEM].ok, false, '④ doit ÉCHOUER : ' + JSON.stringify(r.items[SHA_ITEM]))
  // le texte d’échec doit donner l’action suivante, pas seulement dire « ça manque »
  assert.match(r.items[TAG_ITEM].detail, /release-gh/, 'il faut expliquer comment corriger : ' + r.items[TAG_ITEM].detail)
})

test("#136 : --pending-release en local détend ③④ pour un candidat non tagué", () => {
  const { repo } = makeRepo({ withTag: false })
  // Sans le drapeau (local) : ③ rouge (piné par le test « pas de tag + hors CI : ③④ échouent tous les deux — la rigueur locale n’a rien cédé » ci-dessus).
  const strict = runScript(repo)
  assert.equal(strict.items[TAG_ITEM].ok, false, "sans drapeau : tag manquant → ③ rouge")
  // Avec --pending-release : même détente comme en CI (état intermédiaire « tag pas encore créé »).
  const r = runScript(repo, {}, ['--pending-release'])
  assert.equal(r.code, 0, "--pending-release en local sans tag doit passer : " + r.out)
  assert.equal(r.items[TAG_ITEM].ok, true, "③ doit PASS avec --pending-release")
  assert.equal(r.items[SHA_ITEM].ok, true, "④ doit PASS avec --pending-release")
  assert.match(r.items[TAG_ITEM].detail, /état intermédiaire/, "③ doit signaler l'état intermédiaire")
  assert.doesNotMatch(r.out, /FAIL /, "le drapeau ne doit pas masquer un autre FAIL")
})

test("#124 : ⑦ lit la ligne de référence française, échoue si absente ou incohérente", () => {
  const { repo, version } = makeRepo({ withTag: true })
  const MAINT = join(repo, 'MAINTENANCE.md')
  // Ligne française correcte (le fork) → ⑦ PASS.
  writeFileSync(MAINT, '| Version de référence | ' + version + ' pour ce registre |\n')
  let r = runScript(repo)
  assert.equal(r.items['Version de référence'].ok, true, 'ligne française correcte → ⑦ PASS')
  // Version française absurde → ⑦ FAIL (le bug #124 : avant, libellé chinois absent → vert).
  writeFileSync(MAINT, '| Version de référence | 9.9.9 pour ce registre |\n')
  r = runScript(repo)
  assert.equal(r.items['Version de référence'].ok, false, 'version française incohérente → ⑦ FAIL')
  // Ligne avec un préfixe de version et une casse différente → ⑦ PASS.
  writeFileSync(MAINT, '| Version de Référence | v' + version + ' |\n')
  r = runScript(repo)
  assert.equal(r.items['Version de référence'].ok, true, 'préfixe de version accepté → ⑦ PASS')
  // Aucune ligne de référence → ⑦ FAIL (champ absent, au lieu du saut silencieux d avant).
  writeFileSync(MAINT, '| Autre chose | rien |\n')
  r = runScript(repo)
  assert.equal(r.items['Version de référence'].ok, false, 'ligne de référence absente → ⑦ FAIL')
})

test('CI=1 et CI=true sont équivalents (ne pas manquer les écritures hors Actions)', () => {
  const { repo } = makeRepo({ withTag: false })
  const r = runScript(repo, { CI: '1' })
  assert.equal(r.code, 0, 'CI=1 doit aussi compter comme CI :\n' + r.out)
  assert.equal(r.items[TAG_ITEM].ok, true)
  assert.equal(r.items[SHA_ITEM].ok, true)
})

test('tag présent pointant vers un vrai commit : PASS dans les deux environnements', () => {
  const { repo, tag, head } = makeRepo({ withTag: true })
  for (const env of [{}, { CI: 'true' }]) {
    const r = runScript(repo, env)
    assert.equal(r.code, 0, JSON.stringify(env) + ' avec un tag, tout doit passer :\n' + r.out)
    assert.equal(r.items[TAG_ITEM].ok, true, '③ : ' + JSON.stringify(r.items[TAG_ITEM]))
    assert.equal(r.items[SHA_ITEM].ok, true, '④ : ' + JSON.stringify(r.items[SHA_ITEM]))
    assert.match(r.items[SHA_ITEM].detail, new RegExp('^' + head.slice(0, 8)), '④ doit rapporter le sha court du commit')
    assert.equal(tag, 'v' + JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version)
  }
})

test('tag présent mais commit non résoluble (dangling) : la CI ne doit pas laisser passer', () => {
  // c’est le cas où la détente du critère blesse le plus facilement : pendingRelease ne vaut que « sans tag »,
  // un tag présent qui pointe mal signifie que le processus de publication est vraiment cassé ; doit être rouge.
  const { repo } = makeRepo({ withTag: false, danglingTag: true })
  const r = runScript(repo, { CI: 'true' })
  assert.equal(r.code, 1, 'un tag dangling doit aussi être rouge en CI :\n' + r.out)
  assert.equal(r.items[TAG_ITEM].ok, true, '③ ne demande que « y en a-t-il un », et le tag est là')
  assert.equal(r.items[SHA_ITEM].ok, false, '④ doit ÉCHOUER : ' + JSON.stringify(r.items[SHA_ITEM]))
  assert.match(r.items[SHA_ITEM].detail, /Commit introuvable/)
})

test('clone superficiel + zéro tag : pas reconnu comme état intermédiaire, rapporte la cause racine fetch-depth', () => {
  // le **contre-polet de la détente**. Dès que fetch-depth repasse en clone superficiel, la détection contient zéro tag,
  // et ③④ deviennent toutes deux vertes — or ce sont les seuls endroits du dépôt qui vérifient « si le tag existe vraiment ».
  const { repo } = makeRepo({ withTag: true, shallow: true })
  const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  // la prémisse doit tenir, sinon ce cas teste autre chose
  assert.equal(git(['rev-parse', '--is-shallow-repository']), 'true', 'prémisse : c’est vraiment un clone superficiel')
  assert.equal(git(['tag', '-l']), '', 'prémisse : aucun tag dans le clone superficiel')

  const r = runScript(repo, { CI: 'true' })
  assert.equal(r.code, 1, 'clone superficiel sans tag doit être rouge, sinon la porte est aveugle :\n' + r.out)
  assert.equal(r.items[TAG_ITEM].ok, false, '③ doit ÉCHOUER : ' + JSON.stringify(r.items[TAG_ITEM]))
  assert.equal(r.items[SHA_ITEM].ok, false, '④ doit ÉCHOUER : ' + JSON.stringify(r.items[SHA_ITEM]))
  assert.match(r.items[TAG_ITEM].detail, /fetch-depth/, 'il faut nommer la cause racine, sinon personne ne sait quoi corriger : ' + r.items[TAG_ITEM].detail)
})

test('les results de --json proviennent de la même source que la sortie lisible (pas de vert d’un côté et rouge de l’autre)', () => {
  const { repo } = makeRepo({ withTag: false })
  const ci = runScript(repo, { CI: 'true' })
  const json = execFileSync(process.execPath, [join(SCRIPT_REL), '--json'], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, CI: 'true' },
  })
  const parsed = JSON.parse(json)
  const tagItem = parsed.results.find((row) => row.name === TAG_ITEM)
  assert.ok(tagItem, '--json doit contenir cet élément')
  assert.equal(tagItem.ok, ci.items[TAG_ITEM].ok, 'les conclusions de --json et de la sortie texte doivent concorder')
  const failed = parsed.results.filter((row) => !row.ok)
  assert.equal(failed.length, 0, 'en état intermédiaire CI, chaque élément doit passer : ' + JSON.stringify(failed))
})

// les cas nettoient eux-mêmes les clones temporaires : tempDir est déjà enregistré pour la suppression à la sortie ; on supprime ici en plus la copie superficielle (elle aussi créée par tempDir,
// mais garder la scène en cas d’échec d’assertion facilite le diagnostic, donc on ne la récupère que sur le chemin du succès). Pas de rm explicite — on laisse tout au fixture tmpdir.
test.after(() => { /* le nettoyage est laissé au crochet de sortie de fixtures/tmpdir.mjs */ })
