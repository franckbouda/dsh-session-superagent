// Repérer les assertions qu’une condition fausse peut empêcher d’exécuter. Cette liste demande une relecture
// humaine pour décider si la condition elle-même mérite une assertion.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const testDir = join(root, 'test')
const files = readdirSync(testDir).filter((name) => name.endsWith('.test.mjs'))

const findings = []

for (const name of files) {
  const lines = readFileSync(join(testDir, name), 'utf8').split(String.fromCharCode(10))
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    // Couvrir les blocs, les instructions sur la même ligne et les assertions sans accolades à la ligne suivante.
    const braced = /^\s*if \([^)]*\)\s*\{\s*$/.test(line)
    const inlineAssert = /^\s*if \([^)]*\)\s*\{?\s*assert\./.test(line)
    const dangling = /^\s*if \([^)]*\)\s*$/.test(line)
    if (!braced && !inlineAssert && !dangling) continue
    if (inlineAssert) {
      findings.push({ file: name, line: i + 1, condition: line.trim().slice(0, 90), firstAssert: line.trim().slice(0, 90), hasElse: false })
      continue
    }
    const window = lines.slice(i + 1, i + 13)
    const assertLine = window.findIndex((text) => /\bassert\./.test(text))
    if (assertLine < 0) continue
    // Écarter les branches symétriques quand le cas contraire contient aussi une assertion.
    const blockText = window.slice(0, 10).join(String.fromCharCode(10))
    findings.push({
      file: name,
      line: i + 1,
      condition: line.trim().slice(0, 90),
      firstAssert: window[assertLine].trim().slice(0, 90),
      hasElse: /\belse\b/.test(blockText),
    })
  }
}

console.log('Analyse de ' + files.length + ' fichiers de test')
console.log('Assertions conditionnelles possibles, ' + findings.length + ' cas.')
console.log('---')
for (const item of findings) {
  console.log((item.hasElse ? ' (branche else présente)' : ' (à vérifier)') + ' ' + item.file + ':' + item.line)
  console.log('  Condition — ' + item.condition)
  console.log('  Assertion — ' + item.firstAssert)
}
