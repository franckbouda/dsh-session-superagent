// Vérifier mécaniquement les noms d’outils, les routes, les versions et les chemins mentionnés dans les guides.
// Les documents anciens peuvent garder des références devenues invalides après une refonte.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const current = pkg.version

const clientSrc = readFileSync(join(root, 'client.js'), 'utf8')
const code = [
  readFileSync(join(root, 'lib', 'index.js'), 'utf8'),
  readFileSync(join(root, 'lib', 'watch.js'), 'utf8'),
  readFileSync(join(root, 'lib', 'gh-format.js'), 'utf8'),
].join('\n')

// Recenser aussi les outils dépourvus de préfixe watch_, dont hub_route, hub_inbox et github.
const tools = new Set([...code.matchAll(/name: '((?:watch|hub|sat)_[a-z_]+|github|gitlab|session_create|repo_here)'/g)].map((m) => m[1]))
// Accepter les chemins composés de plusieurs segments comme gates/models.
const routes = new Set([...code.matchAll(/path: '(\/session-superagent\/[a-z/-]+)'/g)].map((m) => m[1]))

function walkDocs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const info = statSync(full)
    if (info.isDirectory()) {
      if (name === 'node_modules' || name === 'kb') continue
      walkDocs(full, out)
    } else if (name.endsWith('.md')) {
      out.push(full)
    }
  }
  return out
}

const files = [
  join(root, 'README.md'),
  join(root, 'MAINTENANCE.md'),
  join(root, 'HANDOFF.md'),
  ...walkDocs(join(root, 'docs')),
].filter((file) => { try { return statSync(file).isFile() } catch { return false } })

const cmp = (a, b) => {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d
  }
  return 0
}

// Le fork a repris sa numérotation à 0.0.1. Tenir compte des publications antérieures et des sous-paquets pour
// conserver les références historiques légitimes.
const historyVersions = [...readFileSync(join(root, 'CHANGELOG.md'), 'utf8').matchAll(/\b(0\.\d+\.\d+)\b/g)].map((m) => m[1])
for (const sub of readdirSync(join(root, 'packages'))) {
  const subPkg = join(root, 'packages', sub, 'package.json')
  if (existsSync(subPkg)) historyVersions.push(JSON.parse(readFileSync(subPkg, 'utf8')).version)
}
const ceiling = [current, ...historyVersions].reduce((a, b) => (cmp(b, a) > 0 ? b : a), '0.0.0')

const problems = { tools: [], routes: [], versions: [], paths: [] }

for (const file of files) {
  const rel = file.slice(root.length + 1).replace(/\\/g, '/')
  if (rel === 'CHANGELOG.md') continue
  // Les rapports historiques peuvent citer un chemin supprimé ou une version fictive pour reproduire une panne.
  if (/rapport-/.test(rel)) continue
  const text = readFileSync(file, 'utf8')

  for (const match of text.matchAll(/\b(watch_[a-z_]+)\b/g)) {
    if (!tools.has(match[1])) problems.tools.push({ rel, id: match[1] })
  }
  // Distinguer les routes des chemins locaux vers les fichiers d’état du plugin.
  for (const match of text.matchAll(/(?<!state)(\/session-superagent\/[a-z/-]+)(?![\w./])/g)) {
    if (!routes.has(match[1])) problems.routes.push({ rel, id: match[1] })
  }
  // Comparer les versions autonomes de la série 0.x.y. Éviter les suites de chiffres incorporées dans une version
  // de navigateur.
  for (const match of text.matchAll(/(?<![\d.])\b(0\.\d+\.\d+)\b(?![\d.])/g)) {
    if (cmp(match[1], ceiling) > 0) problems.versions.push({ rel, id: match[1] })
  }
  // Contrôler les chemins du dépôt, en distinguant les exemples qui décrivent du code externe.
  const lines = text.split(String.fromCharCode(10))
  // Exempter un document entier seulement si son introduction annonce explicitement un dépôt externe. Une simple
  // mention de l’amont excluait auparavant plusieurs guides du contrôle.
  if (/^rapport-/.test(rel.split(/[\/]/).pop())) continue
  const head = lines.slice(0, 15).join(String.fromCharCode(10))
  const externalDoc = /concerne un dépôt externe|dépôt externe|hors du périmètre de ce document/i.test(head)
  for (const line of lines) {
    if (externalDoc) break
    if (/officiel|prototype|amont|upstream/i.test(line)) continue
    for (const match of line.matchAll(/(?:^|[^\w/])((?:scripts|lib|test|src|docs|assets)\/[\w./-]+\.(?:mjs|js|json|md|png|svg|yml|yaml))(?!\w)/g)) {
      // Les liens Markdown se résolvent depuis le dossier du guide. Les chemins cités dans le texte
      // se lisent depuis la racine du dépôt, notamment pour les exemples de commandes.
      const linked = line.startsWith('](', match.index - 1)
      const id = linked ? join(dirname(rel), match[1]).replace(/\\/g, '/') : match[1]
      problems.paths.push({ rel, id })
    }
  }
}

const dedupe = (list) => {
  const seen = new Map()
  for (const item of list) {
    if (!seen.has(item.id)) seen.set(item.id, new Set())
    seen.get(item.id).add(item.rel)
  }
  return [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0]))
}

console.log('Analyse de ' + files.length + ' documents hors base de connaissances et journal des versions')
console.log('Version ' + current + ', ' + tools.size + ' outils et ' + routes.size + ' routes')
console.log('---')

let failed = false
for (const [label, list] of [
  ['Outils', problems.tools],
  ['Routes', problems.routes],
  ['Versions', problems.versions],
  ['Chemins', problems.paths.filter((item) => !existsSync(join(root, item.id)))],
]) {
  const grouped = dedupe(list)
  if (grouped.length === 0) {
    console.log('PASS ' + label + ' conformes')
    continue
  }
  failed = true
  console.log('FAIL ' + label + ' à revoir (' + grouped.length + ' cas)')
  for (const [id, owners] of grouped.slice(0, 12)) {
    console.log('  ' + id + '  ← ' + [...owners].join(', '))
  }
}

// Comparer au code les décomptes annoncés pour l’état actuel des outils et des routes. Un audit a identifié un
// guide resté à 11 outils et 6 routes tandis que le plugin en enregistrait déjà 15 et 16.
const CURRENT_STATE_DOCS = [
  'README.md', 'MAINTENANCE.md', 'AGENTS.md', 'docs/architecture.fr.md', 'docs/contrat-json.fr.md',
]
const wantToolCount = tools.size
const wantRouteCount = routes.size
const badCounts = []
for (const rel of CURRENT_STATE_DOCS) {
  let text = ''
  try { text = readFileSync(join(root, rel), 'utf8') } catch { continue }
  // Ne compter que les affirmations au présent. Les références à l’amont sont datées.
  text = text.replace(/La référence amont de cette grille recensait [0-9]+ outils\./g, '')
  // Tenir compte des variantes de rédaction qui associent explicitement un nombre aux outils ou aux routes.
  for (const m of text.matchAll(/(?<![0-9])(\d{1,3})\s+outils?\b/gi)) {
    if (Number(m[1]) !== wantToolCount) badCounts.push(rel + ' annonce ' + m[1] + ' outils pour ' + wantToolCount)
  }
  if (rel === 'README.md') {
    for (const m of text.matchAll(/(?<![0-9])(\d{1,3})\s+(outils|routes? HTTP)\b/gi)) {
      const expected = m[2].toLowerCase() === 'outils' ? wantToolCount : wantRouteCount
      if (Number(m[1]) !== expected) badCounts.push(rel + ' : ' + m[0] + ', attendu ' + expected)
    }
  }
  for (const m of text.matchAll(/(\d{1,3})\s+routes?\s*(?:HTTP)?\b/gi)) {
    if (Number(m[1]) !== wantRouteCount) badCounts.push(rel + ' annonce ' + m[1] + ' routes pour ' + wantRouteCount)
  }
}
if (badCounts.length === 0) {
  console.log('PASS Décompte conforme (' + wantToolCount + ' outils, ' + wantRouteCount + ' routes)')
} else {
  failed = true
  console.log('FAIL Décompte différent (' + badCounts.length + ' écarts)')
  for (const item of badCounts.slice(0, 12)) console.log('  ' + item)
}


// Les noms de champs peuvent aussi figurer dans le texte courant. Les présenter pour relecture.
if (failed) process.exitCode = 1
