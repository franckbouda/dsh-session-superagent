// Comparer les nombres de tests annoncés dans le README au résultat réel. Le preflight fournit son décompte pour
// éviter une seconde exécution de la suite. En mode autonome, calculer le total ici.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const files = [
  ['README.md', /(\d+)\s*tests? unitaires?\b/g],
]
let actual = process.argv[2]
if (!actual) {
  // La commande utilisée en CI sélectionne la suite principale et active le mode hors ligne.
  const result = spawnSync(process.execPath, ['scripts/test.mjs'], {
    cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 8 * 1024 * 1024,
  })
  const out = result.stdout || ''
  if (result.status !== 0) {
    // En cas d’échec, afficher le résumé des erreurs. Le total de tests peut être incomplet.
    const summaryAt = out.indexOf('✖ failing tests:')
    process.stderr.write(summaryAt >= 0 ? out.slice(summaryAt) : out)
    if (result.error) console.error(result.error.message)
    process.exit(result.status || 1)
  }
  actual = (out.match(/^ℹ tests (\d+)/m) || out.match(/# tests (\d+)/) || [])[1]
}

const errors = []
for (const [file, pattern] of files) {
  const text = readFileSync(join(ROOT, file), 'utf8')
  const claims = [...text.matchAll(pattern)].map((match) => match[1])
  if (!claims.length || claims.some((claim) => claim !== String(actual))) {
    errors.push(file + ' : ' + (claims.join(' / ') || 'absent') + ' ; attendu ' + actual)
  }
}
if (errors.length) {
  console.log('FAIL Décompte des tests du README, ' + errors.join(' | '))
  process.exitCode = 1
} else {
  console.log('PASS Décompte des tests du README, ' + actual)
}
