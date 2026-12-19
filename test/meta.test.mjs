// Gardes de version/contrat : tous les pièges rencontrés sont dans les commentaires.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const pkg = JSON.parse(read('../package.json'))

test('version en tête du CHANGELOG = version de package.json', () => {
  const first = read('../CHANGELOG.md').match(/## \[(\d+\.\d+\.\d+)\]/)
  assert.ok(first, 'introuvable de titre de version dans le CHANGELOG')
  assert.equal(first[1], pkg.version)
})

test('version du badge README = version de package.json', () => {
  const badge = read('../README.md').match(/badge\/version-(\d+\.\d+\.\d+)-green/)
  assert.ok(badge, 'README.md')
  assert.equal(badge[1], pkg.version)
})

test('CLIENT_VERSION = version de package.json', () => {
  const v = read('../client.js').match(/const CLIENT_VERSION = '([\d.]+)'/)
  assert.ok(v, 'pas de CLIENT_VERSION dans client.js')
  assert.equal(v[1], pkg.version)
})

test('les métadonnées attendues de package.json sont toutes là', () => {
  for (const key of ['name', 'version', 'description', 'license', 'repository', 'author', 'homepage', 'bugs', 'files', 'engines']) {
    assert.ok(pkg[key], 'manque ' + key)
  }
  assert.ok(pkg.files.includes('client.js'), 'client.js doit être publié, sinon le panneau ne le charge pas')
  assert.ok(pkg.files.includes('cordis.patch.yml'), 'le patch doit être publié, sinon l’installation échoue')
})

// Incident réel trouvé à l’audit : recordReported est appelé dans index.js sans jamais être importé,
// donc chaque réveil réussit lève une ReferenceError, sans qu’aucun cas n’ait jamais parcouru ce chemin. Cette garde le bouche précisément.
test('les exports de watch.js utilisés dans lib/index.js doivent vraiment être importés', async () => {
  const src = read('../lib/index.js')
  const watch = await import('../lib/watch.js')
  const marker = "} from './watch.js'"
  const end = src.indexOf(marker)
  assert.ok(end > 0, 'introuvable du bloc d’import de watch.js')
  const start = src.lastIndexOf('import {', end) + 'import {'.length
  const imported = new Set(src.slice(start, end).split(',').map((v) => v.trim()).filter(Boolean))
  const body = src.slice(end + marker.length)
  const missing = Object.keys(watch).filter((name) => {
    if (imported.has(name)) return false
    return new RegExp('\\b' + name + '\\b').test(body)
  })
  assert.deepEqual(missing, [], 'ces noms sont utilisés sans import : ' + missing.join(', '))
})

// Leçon du second audit : en portant la GUI officielle, 3 classes tout à fait absentes du CSS officiel ont été utilisées,
// la couche flottante tombait en bas de page, l’étiquette d’état devenait du texte nu, et les tests restaient tous verts.
test('toutes les classes dt-* utilisées par client.js doivent exister dans le CSS porté', () => {
  const client = read('../client.js')
  // lire PORTED_CSS sans regex : scan par guillemets, pour éviter l’enfer des échappements
  const marker = 'const PORTED_CSS = "'
  const head = client.indexOf(marker)
  assert.ok(head >= 0, 'introuvable de PORTED_CSS')
  let j = head + marker.length
  let closed = -1
  while (j < client.length) {
    if (client[j] === '\\') {
      j += 2
    } else if (client[j] === '"') {
      closed = j
      break
    } else {
      j += 1
    }
  }
  assert.ok(closed > 0, 'introuvable du guillemet de fermeture de PORTED_CSS')
  const css = JSON.parse('"' + client.slice(head + marker.length, closed) + '"')

  const known = new Set()
  let k = 0
  while ((k = css.indexOf('.dt-', k)) >= 0) {
    let end = k + 1
    while (end < css.length && /[a-z0-9-]/.test(css[end])) end += 1
    known.add(css.slice(k + 1, end))
    k = end
  }
  assert.ok(known.size > 150, 'seulement ' + known.size + ' noms de classe analysés dans le CSS, la logique d’analyse est peut-être cassée')

  // scanner deux fois : la chaîne entière dans className, et les littéraux à n’importe quelle position (cas comme catch cx('dt-foo') / 'dt-btn-danger')
  const used = new Set()
  const reClass = /className:\s*'([^']+)'/g
  let m
  while ((m = reClass.exec(client)) !== null) {
    for (const name of m[1].split(/\s+/)) {
      if (name.startsWith('dt-')) used.add(name)
    }
  }
  const reLiteral = /'([a-z0-9-]+)'/g
  while ((m = reLiteral.exec(client)) !== null) {
    const name = m[1]
    // ne collecter que les noms de classe complets de la forme dt-xxx ; ceux qui se terminent par '-' sont des préfixes de concaténation, sautés
    if (/^dt-[a-z0-9-]+[a-z0-9]$/.test(name)) used.add(name)
  }
  const missing = [...used].filter((name) => !known.has(name))
  assert.deepEqual(missing, [], 'ces classes sont utilisées mais absentes du CSS : ' + missing.join(', '))
})

// Incident du 2026-11-01 : lib/body.js ajouté sans être synchronisé dans le profile, l’import de l’hôte échouait et tout le plugin ne se montait pas.
// cette garde bloque au niveau du dépôt la catégorie « import relatif pointant vers un fichier inexistant ».
test('chaque import relatif de lib/ se résout vers un fichier réel', () => {
  const libDir = fileURLToPath(new URL('../lib/', import.meta.url))
  const missing = []
  for (const name of readdirSync(libDir)) {
    if (!name.endsWith('.js')) continue
    const code = readFileSync(join(libDir, name), 'utf8')
    // couvre à la fois `import { x } from './y.js'` et la forme à effet de bord `import './y.js'`
    const specs = []
    for (const line of code.split(String.fromCharCode(10))) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('import ')) continue
      const at = trimmed.lastIndexOf("from '")
      if (at >= 0) {
        specs.push(trimmed.slice(at + 6).split("'")[0])
      } else {
        // forme à effet de bord : import './y.js' — attention, après le découpage le premier caractère est encore un guillemet, le retirer avant de prendre
        const rest = trimmed.slice('import '.length)
        if (!rest.startsWith("'")) continue
        const side = rest.slice(1).split("'")[0]
        if (side.startsWith('.')) specs.push(side)
      }
    }
    for (const spec of specs) {
      if (spec && spec.startsWith('.') && !existsSync(join(libDir, spec))) missing.push(name + ' -> ' + spec)
    }
  }
  assert.deepEqual(missing, [], 'import relatif pointant vers un fichier inexistant : ' + missing.join(', '))
})

// Forme de récurrence de l’incident 1 : un nouveau lib/xxx.js ajouté sans être entré dans les TARGETS de sync-profile,
// résultat : le profile n’a pas ce fichier -> l’import de l’hôte échoue -> tout le plugin ne se monte pas.
test('les TARGETS de sync-profile doivent couvrir tous les fichiers js sous lib/', () => {
  const script = read('../scripts/sync-profile.mjs')
  const start = script.indexOf('const TARGETS = [')
  const end = script.indexOf(']', start)
  assert.ok(start > 0 && end > start, 'TARGETS introuvables à l’analyse')
  const listed = [...script.slice(start, end).matchAll(/'([^']+)'/g)].map((m) => m[1])
  const libs = readdirSync(fileURLToPath(new URL('../lib/', import.meta.url)))
    .filter((f) => f.endsWith('.js'))
    .map((f) => 'lib/' + f)
  const missing = libs.filter((f) => !listed.includes(f))
  assert.deepEqual(missing, [], 'ces fichiers lib ne sont pas dans les TARGETS (à ajouter après tout nouveau fichier) : ' + missing.join(', '))
})

test('SERVER_VERSION = version de package.json', () => {
  const v = read('../lib/index.js').match(/export const SERVER_VERSION = '([\d.]+)'/)
  assert.ok(v, 'pas de SERVER_VERSION dans lib/index.js')
  assert.equal(v[1], pkg.version)
})

test('primitives officielles complètes (toute la série controls.tsx doit être là)', () => {
  const src = read('../client.js')
  for (const name of ['Icon', 'Btn', 'Tag', 'Pill', 'SegTabs', 'SegmentedControl', 'Input', 'Toggle', 'Modal', 'DisclosureRow', 'InfoTip', 'Section']) {
    assert.ok(src.includes('function ' + name + '('), 'primitives manquantes ' + name)
  }
})

test('l’initialisation de l’état d’édition doit lister tous les champs éditables (en manquer un écrit mal la configuration à la sauvegarde)', () => {
  const src = read('../client.js')
  const start = src.indexOf('setDraft({', src.indexOf('dt-open'))
  assert.ok(start > 0, 'introuvable de l’initialisation setDraft au clic sur le titre')
  const block = src.slice(start, src.indexOf('\n        })', start))
  for (const field of ['repositoryRule', 'intervalSec', 'labels', 'activeHours', 'onlyAssigned', 'onlyNewComments', 'observe', 'isolated', 'workdir', 'batchLimit', 'maxWakesPerHour', 'isolateKeepDays', 'priorityReopened', 'priorityComments', 'priorityLabels', 'priorityUnassigned', 'priorityStale', 'maxIsolated', 'sessionMaxWakes']) {
    assert.ok(block.includes(field + ':'), 'l’initialisation de l’état d’édition omet le champ ' + field + ' — ouvrir puis sauvegarder directement réécrit cet article à sa valeur par défaut')
  }
})

test('contrôle de cohérence de version de doctor : la version sur le disque doit égaler la version chargée (sinon c’est « modifié mais pas redémarré »)', () => {
  const src = read('../lib/index.js')
  assert.ok(src.includes('installedVersion'), 'manque l’implémentation installedVersion')
  assert.ok(src.includes('fr.warn_version_installee_version_cours_redemarrez'), 'manque le texte d’invite « modifié mais pas redémarré »')
  // dans l’état actuel du dépôt, les deux doivent concorder (une divergence signifie que quelqu’un a changé la version sans synchroniser)
  const disk = JSON.parse(read('../package.json')).version
  const m = src.match(/export const SERVER_VERSION = '([^']+)'/)
  assert.ok(m, 'introuvable de SERVER_VERSION')
  assert.equal(m[1], disk, 'package.json et SERVER_VERSION doivent concorder')
})

test('le module du plugin peut être chargé (sous installation par liens physiques, un import écrit mal retire sur-le-champ tout le plugin)', async () => {
  // En réel : le node_modules du profile et le dépôt sont en **liens physiques**, donc écrire un import faux un import dans le dépôt,
  // et au chargement suivant de l’hôte, plus de panneau ni de barre d’état — arrivé une fois pour de vrai le 2026-11-04 (le poisson avait disparu).
  const mod = await import('../lib/index.js')
  assert.equal(typeof mod.apply, 'function', 'doit pouvoir exporter apply')
  assert.equal(typeof mod.SERVER_VERSION, 'string')
})

test('apply ne lève pas quand l’hôte n’a pas le service tools (avec les changements comme 0.2.2-rc.1, une garde ne doit pas faire tomber tout l’arbre du plugin)', async () => {
  const { apply } = await import('../lib/index.js')
  const err = console.error
  console.error = () => {}
  try {
    assert.doesNotThrow(() => apply({ tools: null }))
    assert.doesNotThrow(() => apply({}))
  } finally {
    console.error = err
  }
})

test('le paquet doit contenir une commande d’autocontrôle que le client peut lancer (T35 : watch_doctor est un outil modèle, s’en servir pour prouver que l’installation est bonne est circulaire)', async () => {
  const { readFileSync } = await import('node:fs')
  const { existsSync } = await import('node:fs')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(pkg.bin && Object.keys(pkg.bin).length > 0, 'package.json doit avoir bin')
  const target = Object.values(pkg.bin)[0]
  assert.ok(existsSync(new URL('../' + target, import.meta.url)), 'le fichier visé par bin doit exister réellement : ' + target)
  assert.ok((pkg.files || []).includes(target), 'le fichier bin doit être dans files (sinon il n’entre pas dans le paquet) : ' + target)
})

test('les caches et résidus liés à la longue durée doivent tous être bornés (T36 W3/W5 : titleCache et .corrupt-* ne cessaient qu’augmenter)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.match(src, /TITLE_CACHE_MAX/, 'titleCache doit avoir une constante de plafond')
  assert.match(src, /while \(titleCache\.size > TITLE_CACHE_MAX\)/, 'dépasser le plafond doit vraiment évincer')
  assert.match(src, /watchers\.json\.corrupt-/, 'doit nettoyer les résidus .corrupt-*')
  assert.match(src, /olds\.length - 3/, 'ne garder que les 3 plus récents')
})

test('les images et docs référencées dans le README doivent entrer dans le paquet (T35 W1 : npm rend aussi le README ; sans elles, images cassées et liens morts)', async () => {
  const { readFileSync, existsSync } = await import('node:fs')
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const files = pkg.files || []
  // références relatives au dépôt (hors http(s))
  const refs = [...readme.matchAll(/(?:src="|]\()([^)"h][^)"]*\.(?:png|md))(?:")?/g)].map((m) => m[1])
  const missing = refs.filter((rel) => {
    if (!existsSync(new URL('../' + rel, import.meta.url))) return false // Fichier absent, vérifié séparément.
    return !files.includes(rel)
  })
  assert.deepEqual(missing, [], 'ceux-ci sont référencés par le README mais absents de files : ' + missing.join(', '))
})

// ── le document du contrat ne peut pas dire « tous les outils » sans exception (groupe B en double aveugle, 2026-12-04, Medium) ──
// repo_here et github n’ont tout simplement pas de paramètre format, et [exit code: N] est ajouté à la fin de la sortie,
// de sorte que y faire JSON.parse échoue nécessairement. Or docs/contrat-json.fr.md commençait autrefois par « tous les outils supportent format: json »,
// et ce document est la référence de stabilité des champs visée par AGENTS.md — quiconque écrit une couche d’adaptation d’après elle y marchera.
test('le document du contrat json doit nommer les outils qui ne supportent pas format', async () => {
  const { readFileSync } = await import('node:fs')
  const doc = readFileSync(new URL('../docs/contrat-json.fr.md', import.meta.url), 'utf8')
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  // trouver tous les noms d’outils enregistrés
  const names = [...src.matchAll(/name: '((?:watch|hub|sat)_[a-z_]+|github|gitlab|session_create|repo_here)'/g)].map((m) => m[1])
  const uniq = [...new Set(names)]
  assert.ok(uniq.length >= 15, 'nombre d’outils anormal : ' + uniq.length)
  // si le contrat emploie une formulation absolue comme « tous les outils », il doit nommer les exceptions en même temps
  if (doc.includes('tous les outils')) {
    assert.ok(doc.includes('repo_here') && doc.includes('github'),
      'quand le contrat emploie la formulation absolue « tous les outils », il doit nommer repo_here et github comme exceptions')
  } else {
    // même reformulé en « les outils sauf X et Y », les exceptions doivent être toutes écrites
    assert.ok(doc.includes('repo_here'), 'le contrat doit mentionner que repo_here ne supporte pas format')
    assert.ok(doc.includes('github'), 'le contrat doit mentionner que github ne supporte pas format')
    assert.ok(doc.includes('exit code'), 'le contrat doit expliquer que le [exit code: N] en fin de sortie casse JSON.parse')
  }
})