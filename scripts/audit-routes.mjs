// Comparer les routes enregistrées par apply à l’ensemble attendu. L’essai par injection peut vérifier qu’un
// renommage imprévu provoque un échec sans relancer le preflight complet.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const EXPECTED = ['state', 'client-note', 'client-error', 'watch', 'credentials', 'diagnose', 'update', 'goal', 'trace', 'gates', 'gates/models', 'gates/optimize', 'gates/preview', 'tickets', 'outbox', 'draft'].map((name) => '/session-superagent/' + name)

const stateDir = mkdtempSync(join(tmpdir(), 'zhuli-routes-audit-'))
process.env.DSH_SUPERAGENT_STATE = stateDir
process.env.DSH_SUPERAGENT_NO_POLL = '1'

let count = 0
const paths = []
let failure = ''
try {
  // Sous Windows, convertir le chemin absolu en URL de fichier pour le chargeur ESM.
  const mod = await import(pathToFileURL(join(ROOT, 'lib', 'index.js')).href + '?audit=' + Date.now())
  mod.apply({
    tools: { register() {} },
    webServer: { register: (r) => { count += 1; paths.push(r.path); return () => {} } },
    agents: { get: () => null, currentInitiator: () => null },
    get: () => null, on() {}, effect: (fn) => fn(),
  })
} catch (error) {
  failure = 'Erreur au chargement, ' + String((error && error.message) || error)
} finally {
  rmSync(stateDir, { recursive: true, force: true })
}

const names = paths.map(String)
const missing = EXPECTED.filter((name) => !names.includes(name))
const extra = names.filter((name) => !EXPECTED.includes(name))

if (!failure && count === 16 && missing.length === 0 && extra.length === 0) {
  console.log('PASS Routes HTTP (16) ' + names.join(' '))
} else {
  const why = failure || (count !== 16 ? 'Nombre ' + count + ' (16 attendues)' : 'Absentes ' + missing.join(',') + ' En trop ' + extra.join(','))
  console.log('FAIL Routes HTTP (16) ' + why)
  process.exitCode = 1
}
