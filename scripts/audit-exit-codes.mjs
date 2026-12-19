// Repérer les scripts qui indiquent un échec sans le transmettre au processus appelant. La fiche
// found-problem-but-exit-zero.md de la base de connaissances explique pourquoi le texte du diagnostic seul ne
// suffit pas.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIRS = ['scripts', 'test']

const bad = []
for (const dir of DIRS) {
  const full = join(ROOT, dir)
  let names = []
  try { names = readdirSync(full) } catch { continue }
  for (const name of names) {
    if (!name.endsWith('.mjs')) continue
    const text = readFileSync(join(full, name), 'utf8')
    const printsFail = /console\.(log|error)\(\s*['"`]FAIL/.test(text) || /['"`]FAIL /.test(text)
    if (!printsFail) continue
    const setsExit = /process\.exitCode\s*=\s*1/.test(text) || /process\.exit\(1\)/.test(text) || /process\.exitCode\s*=\s*truthy/.test(text)
    // Les assertions déterminent l’échec d’un test.
    if (dir === 'test') continue
    if (!setsExit) bad.push(dir + '/' + name)
  }
}

if (bad.length === 0) {
  console.log('PASS Chaque diagnostic FAIL renvoie un code non nul.')
} else {
  console.log('FAIL Ces scripts signalent un échec avec un code de succès.')
  for (const item of bad) console.log('  ' + item)
  process.exitCode = 1
}
