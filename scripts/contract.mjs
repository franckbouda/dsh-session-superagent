#!/usr/bin/env node
// Capturer en JSON les interfaces réellement enregistrées par le plugin. Un simple décompte ne détecterait ni une
// route renommée ni un paramètre supprimé.
// node scripts/contract.mjs imprime le contrat. Avec --update, la commande régénère test/fixtures/contract.json
// pour relecture des différences.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const FIXTURE = join(ROOT, 'test', 'fixtures', 'contract.json')

// Exécuter apply avec un contexte simulé pour observer les déclarations publiques.
export async function buildContract() {
  const stateDir = mkdtempSync(join(tmpdir(), 'zhuli-contract-'))
  const prevState = process.env.DSH_SUPERAGENT_STATE
  const prevPoll = process.env.DSH_SUPERAGENT_NO_POLL
  process.env.DSH_SUPERAGENT_STATE = stateDir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'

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
    agents: { currentInitiator: () => ({ id: 'session-contract' }), get: () => null },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
  }

  try {
    const mod = await import('../lib/index.js?contract=' + Date.now())
    await mod.apply(ctx)
    const shape = {
      // Exclure la version de publication du contrat pour éviter un changement à chaque livraison.
      inject: [...(mod.inject || [])].sort(),
      tools: tools
        .map((tool) => ({
          name: tool.name,
          // Relever les noms des paramètres. Les descriptions peuvent évoluer indépendamment du contrat.
          params: Object.keys((tool.parameters && tool.parameters.properties) || {}).sort(),
          required: [...((tool.parameters && tool.parameters.required) || [])].sort(),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      routes: [...routes.keys()].sort(),
    }
    return shape
  } finally {
    if (prevState === undefined) delete process.env.DSH_SUPERAGENT_STATE
    else process.env.DSH_SUPERAGENT_STATE = prevState
    if (prevPoll === undefined) delete process.env.DSH_SUPERAGENT_NO_POLL
    else process.env.DSH_SUPERAGENT_NO_POLL = prevPoll
    rmSync(stateDir, { recursive: true, force: true })
  }
}

export function readFixture() {
  return JSON.parse(readFileSync(FIXTURE, 'utf8'))
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  const shape = await buildContract()
  if (process.argv.includes('--update')) {
    writeFileSync(FIXTURE, JSON.stringify(shape, null, 2) + String.fromCharCode(10))
    console.log('Instantané du contrat mis à jour dans ' + FIXTURE)
  } else {
    console.log(JSON.stringify(shape, null, 2))
  }
}
