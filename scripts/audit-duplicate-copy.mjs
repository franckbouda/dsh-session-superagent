// Repérer les phrases françaises répétées qui pourraient diverger après une modification isolée. La longueur
// minimale et la ponctuation finale limitent les alertes sur les termes techniques.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FILES = ['client.js', 'lib/index.js', 'lib/watch.js', 'lib/gh-format.js']
const MIN_LEN = 16

const quote = String.fromCharCode(39)
const pattern = new RegExp(quote + '([^' + quote + String.fromCharCode(10) + ']{' + MIN_LEN + ',160})' + quote, 'g')
const prose = /[a-zà-ÿ]{2,} [a-zà-ÿ]{2,}.*[.?!]$/iu

const findings = []
for (const file of FILES) {
  const src = readFileSync(join(ROOT, file), 'utf8')
  const counts = new Map()
  for (const match of src.matchAll(pattern)) {
    const text = match[1]
    if (!prose.test(text)) continue
    counts.set(text, (counts.get(text) || 0) + 1)
  }
  for (const [text, n] of counts) {
    if (n >= 2) findings.push({ file, text, n })
  }
}

console.log('Analyse de ' + FILES.length + ' fichiers, phrases de ' + MIN_LEN + ' caractères ou plus en double, ' + findings.length + ' cas')
if (findings.length > 0) {
  for (const item of findings) console.log('  x' + item.n + '  ' + item.file + '  ' + item.text.slice(0, 50))
  console.log('---')
  console.log('FAIL Mutualisez chaque phrase répétée après vérification.')
  // Une duplication détectée doit faire échouer le contrôle. Le test par injection couvre le code de sortie.
  process.exitCode = 1
} else {
  console.log('PASS Aucune phrase répétée.')
}
