#!/usr/bin/env node
// Exécuter apply hors ligne avec un contexte simulé, puis vérifier les nombres d’outils et de routes enregistrés.
// Cette vérification détecte les erreurs de chargement indépendamment de la version déjà active dans DSH.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const stateDir = mkdtempSync(join(tmpdir(), 'zhuli-mount-'))
process.env.DSH_SUPERAGENT_STATE = stateDir
process.env.DSH_SUPERAGENT_NO_POLL = '1'

const expectedRoutes = [
  '/session-superagent/state',
  '/session-superagent/watch',
  '/session-superagent/credentials',
  '/session-superagent/diagnose',
  '/session-superagent/update',
  '/session-superagent/goal',
  '/session-superagent/client-note',
  '/session-superagent/client-error',
]

const tools = []
const routes = new Map()
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: {
    register: (route) => {
      routes.set(route.path, route)
      return () => {}
    },
  },
  agents: { currentInitiator: () => ({ id: 'session-smoke' }), get: () => null },
  get: () => null,
  effect: (fn) => fn(),
  inject: () => {},
}

let failure = null
try {
  const mod = await import('../lib/index.js')
  await mod.apply(ctx)
} catch (error) {
  failure = String((error && error.stack) || error)
}

const missing = expectedRoutes.filter((path) => !routes.has(path))
const result = {
  ok: !failure && missing.length === 0 && tools.length > 0,
  version: failure ? null : (await import('../lib/index.js')).SERVER_VERSION,
  tools: tools.map((tool) => tool.name),
  routes: [...routes.keys()],
  missing,
  failure,
}

rmSync(stateDir, { recursive: true, force: true })

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(result, null, 2))
  // Le mode JSON doit propager le même code d’échec que le rapport destiné à la lecture.
  if (!result.ok) process.exitCode = 1
} else if (result.ok) {
  console.log(`Chargement réussi, version ${result.version}, outils ${result.tools.length} (${result.tools.join(',')}), routes ${result.routes.length} au total`)
} else {
  console.error('Chargement impossible. ' + (result.failure || ('Routes manquantes, ' + result.missing.join(','))))
  process.exitCode = 1
}
