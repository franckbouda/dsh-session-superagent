// Comparer les noms d’outils, les routes et les titres de sections mentionnés dans la documentation avec le code.
// Une référence périmée peut rester lisible après un renommage et pourtant être inutilisable.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const index = readFileSync(join(root, 'lib', 'index.js'), 'utf8')
const client = readFileSync(join(root, 'client.js'), 'utf8')

// Lire les outils et les routes réellement déclarés par le serveur.
const tools = new Set([...index.matchAll(/name: '((?:watch|hub|sat)_[a-z_]+|github|gitlab|session_create|repo_here)'/g)].map((m) => m[1]))
const routes = new Set([...index.matchAll(/path: '(\/session-superagent\/[a-z/-]+)'/g)].map((m) => m[1]))

// Extraire les intitulés du panneau.
const sectionTitles = new Set([...client.matchAll(/title: '([^']{2,24})'/g)].map((m) => m[1]))

// Parcourir les documents Markdown, y compris les guides moins fréquents. Préserver les références historiques du
// journal des versions et des rapports.
const collectDocs = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) { collectDocs(full, out); continue }
    if (!name.endsWith('.md')) continue
    if (name === 'CHANGELOG.md') continue
    out.push(full)
  }
  return out
}
const docs = collectDocs(root).map((full) => full.slice(root.length + 1).replace(/\\/g, '/')).filter((rel) => !rel.split('/').pop().startsWith('rapport-'))

const mentionsTools = []
const mentionsRoutes = []
const mentionsSections = []

for (const name of docs) {
  const text = readFileSync(join(root, name), 'utf8')
  for (const match of text.matchAll(/\b((?:watch|hub|sat)_[a-z_]+|session_create|repo_here)\b/g)) mentionsTools.push({ doc: name, id: match[1] })
  for (const match of text.matchAll(/`(\/session-superagent\/[a-z/-]+)`/g)) mentionsRoutes.push({ doc: name, id: match[1] })
  for (const match of text.matchAll(/«\s*([^»\n]{2,24}?)\s*»/g)) mentionsSections.push({ doc: name, id: match[1] })
}

const badTools = [...new Set(mentionsTools.map((m) => m.id))].filter((id) => !tools.has(id))
const badRoutes = [...new Set(mentionsRoutes.map((m) => m.id))].filter((id) => !routes.has(id))
// Une citation peut désigner un concept du guide au lieu d’un titre du panneau. La signaler pour relecture.
const unknownSections = [...new Set(mentionsSections.map((m) => m.id))]
  .filter((id) => !sectionTitles.has(id))

console.log('Outils, ' + tools.size + ' au total. ' + [...tools].join(' '))
console.log('Routes déclarées · ' + routes.size)
console.log('Outils cités · ' + new Set(mentionsTools.map((m) => m.id)).size)
console.log('Routes citées · ' + new Set(mentionsRoutes.map((m) => m.id)).size)
console.log('---')

let failed = false
if (badTools.length > 0) {
  failed = true
  console.log('FAIL Outils inconnus dans la documentation. ' + badTools.join(', '))
  for (const id of badTools) {
    const owners = [...new Set(mentionsTools.filter((m) => m.id === id).map((m) => m.doc))]
    console.log('  ' + id + '  ← ' + owners.join(', '))
  }
} else {
  console.log('PASS Tous les outils cités existent.')
}

if (badRoutes.length > 0) {
  failed = true
  console.log('FAIL Routes inconnues ou renommées. ' + badRoutes.join(', '))
} else {
  console.log('PASS Toutes les routes citées existent.')
}

if (unknownSections.length > 0) {
  console.log('INFO Ces extraits ne correspondent pas aux titres du panneau. ' + unknownSections.slice(0, 8).join(', ') + (unknownSections.length > 8 ? ' …' : ''))
}

if (failed) process.exitCode = 1
