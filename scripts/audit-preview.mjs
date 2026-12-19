// L’aperçu statique permet de contrôler le panneau hors ligne dans les deux thèmes.
// Ce contrôle indépendant accélère les injections de défauts du preflight.
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(tmpdir(), 'superagent-preview-check-' + process.pid + '-' + Date.now() + '.html')

let status = 0
try {
  execFileSync('node', ['scripts/render-preview.mjs', out], { cwd: ROOT, stdio: 'ignore' })
} catch (error) {
  status = error.status ?? 1
}

let ok = false
let detail = 'Échec du rendu de l’aperçu'
try {
  const html = readFileSync(out, 'utf8')
  const hasLight = html.includes('Thème clair')
  const hasDark = html.includes('Thème sombre')
  const scenarios = (html.match(/class="preview-title"/g) || []).length
  // Inclure la fenêtre Orbit dans la vérification hors ligne.
  const hasPopover = html.includes('sa-dock-panel') && html.includes('Fenêtre Orbit ouverte depuis la barre d’état')
  ok = status === 0 && hasLight && hasDark && scenarios >= 18 && hasPopover
  detail = scenarios + ' vues, dont la fenêtre Orbit'
} catch (error) {
  detail = String((error && error.message) || error).slice(0, 120)
} finally {
  try { rmSync(out, { force: true }) } catch {}
}

if (ok) {
  console.log('PASS Aperçu des thèmes clair et sombre  ' + detail)
} else {
  console.log('FAIL Aperçu des thèmes clair et sombre  ' + detail)
  process.exitCode = 1
}
