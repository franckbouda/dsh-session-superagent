// Vérifier la syntaxe des sources avec node --check. Ce contrôle autonome sert aussi aux essais par injection.
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// Découvrir les sources et les scripts à chaque exécution pour inclure les nouveaux modules et les contrôles
// eux-mêmes.
const FILES = [
  'client.js',
  ...readdirSync(join(ROOT, 'lib')).filter((n) => n.endsWith('.js')).map((n) => 'lib/' + n),
  ...readdirSync(join(ROOT, 'scripts')).filter((n) => n.endsWith('.mjs')).map((n) => 'scripts/' + n),
]

const bad = []
for (const file of FILES) {
  try {
    execFileSync('node', ['--check', file], { cwd: ROOT, stdio: 'ignore' })
  } catch {
    bad.push(file)
  }
}

if (bad.length === 0) {
  console.log('PASS Syntaxe Node, ' + FILES.length + ' fichiers')
} else {
  console.log('FAIL Vérification de syntaxe Node, ' + bad.join(', '))
  process.exitCode = 1
}
