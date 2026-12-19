// Exiger un motif lisible pour chaque désactivation conditionnelle et repérer les retours prématurés qui
// pourraient rendre un test silencieusement inactif.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const testDir = join(ROOT, 'test')
const files = readdirSync(testDir).filter((name) => name.endsWith('.test.mjs'))

const silentSkips = []
const earlyReturns = []

for (const name of files) {
  const text = readFileSync(join(testDir, name), 'utf8')
  const lines = text.split(String.fromCharCode(10))
  // Analyser tout le bloc d’options afin de détecter aussi les conditions de saut écrites sur plusieurs lignes.
  for (const match of text.matchAll(/\{\s*skip:\s*([^}]*)\}/g)) {
    const value = String(match[1] || '').trim()
    const before = text.slice(0, match.index)
    const lineNo = before.split(String.fromCharCode(10)).length
    // Exiger une chaîne de justification dans la branche du saut, indépendamment des chaînes de la condition.
    const hasReason = /\?\s*['"`]/.test(value)
    if (!hasReason) silentSkips.push({ file: name, line: lineNo, value: value.replace(/\s+/g, ' ').slice(0, 80) })
  }
  lines.forEach((line, index) => {
    // Signaler les retours sans valeur ni assertion sur la même ligne.
    if (/^\s{2,}if \([^)]*\) return\s*;?\s*$/.test(line)) earlyReturns.push({ file: name, line: index + 1, text: line.trim() })
  })
}

console.log('Analyse de ' + files.length + ' fichiers de test')
console.log('---')
if (silentSkips.length > 0) {
  console.log('FAIL Tests ignorés sans justification.')
  for (const item of silentSkips) console.log('  ' + item.file + ':' + item.line + '  skip: ' + item.value)
} else {
  console.log('PASS Chaque test ignoré donne un motif.')
}
if (earlyReturns.length > 0) {
  console.log('WARN Vérifier ces sorties anticipées.')
  for (const item of earlyReturns) console.log('  ' + item.file + ':' + item.line + '  ' + item.text)
} else {
  console.log('PASS Aucune sortie anticipée.')
}

if (silentSkips.length > 0) process.exitCode = 1
