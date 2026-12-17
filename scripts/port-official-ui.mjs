// Recopier la feuille de style de l’interface DSH depuis le fichier compilé indiqué en argument. Extraire la
// chaîne JSON de client_default et remplacer PORTED_CSS dans client.js. Deux passages avec la même source doivent
// aboutir au même résultat.
import { readFileSync, writeFileSync } from 'node:fs'

const OFFICIAL = process.argv[2]
if (!OFFICIAL) {
  console.error('Usage, node scripts/port-official-ui.mjs <chemin vers lib/client.js de DSH>')
  process.exit(1)
}
const TARGET = new URL('../client.js', import.meta.url)

const official = readFileSync(OFFICIAL, 'utf8')
const marker = 'var client_default = '
const at = official.indexOf(marker)
if (at < 0) throw new Error('Constante CSS client_default absente. Vérifiez le chemin.' + OFFICIAL)

// Trouver le guillemet fermant en tenant compte des échappements, puis laisser JSON.parse décoder le contenu.
let i = at + marker.length
if (official[i] !== '"') throw new Error('La constante CSS doit être une chaîne littérale.')
let j = i + 1
while (j < official.length) {
  if (official[j] === '\\') j += 2
  else if (official[j] === '"') break
  else j += 1
}
const css = JSON.parse(official.slice(i, j + 1))

const client = readFileSync(TARGET, 'utf8')
const linePrefix = '    const PORTED_CSS = '
const start = client.indexOf(linePrefix)
if (start < 0) throw new Error('Repère PORTED_CSS absent de client.js.')
const end = client.indexOf('\n', start)
if (end < 0) throw new Error('Fin de ligne absente après PORTED_CSS.')

const next = client.slice(0, start) + linePrefix + JSON.stringify(css) + ';' + client.slice(end)
writeFileSync(TARGET, next)

console.log(`CSS officiel, ${css.length} caractères / ${css.split('\n').length} lignes`)
console.log(`client.js: ${client.length} -> ${next.length} octets`)
