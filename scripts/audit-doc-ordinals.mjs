// Une position dans la liste des vérifications change à chaque insertion. Les documents doivent identifier un
// contrôle du preflight par son nom pour rester exploitables.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Détecter les numéros de contrôle tout en laissant les étapes des procédures intactes.
const ORDINAL = /contrôle\s+(?:n[°º]\s*)?\d+\b/gi

const files = []
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name)
    if (statSync(abs).isDirectory()) {
      if (name === 'node_modules' || name === '.git') continue
      walk(abs)
    } else if (name.endsWith('.md')) {
      files.push(abs)
    }
  }
}
walk(join(ROOT, 'docs'))
// Inclure les guides Markdown à la racine, en dehors du journal historique.
for (const name of readdirSync(ROOT)) {
  if (name.endsWith('.md') && name !== 'CHANGELOG.md') files.push(join(ROOT, name))
}

const hits = []
for (const abs of files) {
  // Les rapports conservent les positions observées lors de leur rédaction.
  if (abs.split(/[\\/]/).pop().startsWith('rapport-')) continue
  let text
  try { text = readFileSync(abs, 'utf8') } catch { continue }
  const lines = text.split(String.fromCharCode(10))
  lines.forEach((line, index) => {
    // Cibler uniquement les positions des contrôles du preflight. Les emplacements d’éléments d’interface restent
    // valides.
    if (!/preflight/i.test(line)) return
    for (const match of line.matchAll(ORDINAL)) {
      hits.push({ file: relative(ROOT, abs).replace(/\\/g, '/'), line: index + 1, text: match[0], raw: line.trim().slice(0, 90) })
    }
  })
}

console.log('Analyse de ' + files.length + ' fichiers Markdown')
console.log('---')
if (hits.length === 0) {
  console.log('PASS Les contrôles sont identifiés par leur nom.')
  process.exit(0)
}

console.log('FAIL Citez le contrôle par son nom pour éviter une référence instable.')
for (const hit of hits) console.log('  ' + hit.file + ':' + hit.line + '  ' + hit.text + '  ← ' + hit.raw)
process.exit(1)
