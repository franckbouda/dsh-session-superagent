// Incident attrapé lors d’une revalidation sur machine réelle : le rappel du minutier
// s’exécute dans un « contexte inactif » ; lire `ctx.agents` directement lève
//   cannot get required service "agents" in inactive context
// Le polling échouait donc toujours, sans backoff (GitHub interrogé chaque seconde).
// Après correctif, tout passage par agentsService() : ctx.get('agents') d’abord (ne lève pas), repli ensuite.
//
// Ce cas utilise un substitut d’hôte qui « lève dès qu’on lit ctx.agents » pour vérifier que le plugin reste fonctionnel.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tempDir } from './fixtures/tmpdir.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const STATE_DIR = tempDir('superagent-inactive-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'

const { apply } = await import('../lib/index.js')

const tools = []
const agent = { id: 'session-inactive', status: 'idle', followup() {} }
const agentsService = { get: (id) => (id === agent.id ? agent : undefined), currentInitiator: () => agent }

const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: { register: () => () => {} },
  // Clé : la lecture directe de cette propriété lève (simulation d’un contexte inactif)
  get agents() {
    throw new Error('cannot get required service "agents" in inactive context')
  },
  get: (name) => (name === 'agents' ? agentsService : undefined),
  effect: (fn) => fn(),
  on() {},
}
apply(ctx)

test('Quand l’hôte refuse la lecture de ctx.agents dans un contexte inactif, le plugin reste utilisable', async () => {
  // La lecture directe lève — c’est le comportement réel de l’hôte ; on confirme que le substitut est fiable
  assert.throws(() => ctx.agents, /inactive context/)

  const start = tools.find((t) => t.name === 'watch_start')
  const result = await start.execute({ repo: 'o/inactive', intervalSec: 60 })
  assert.match(String(result), /Veille de o\/inactive/)

  const raw = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  const entry = Object.values(raw.watchers).find((w) => w.repo === 'o/inactive')
  assert.ok(entry, 'Le watcher doit avoir été créé')
  assert.equal(entry.sessionId, 'session-inactive', 'currentInitiator doit aussi être accessible via ctx.get')

  const status = tools.find((t) => t.name === 'watch_status')
  const text = await status.execute({})
  assert.match(String(text), /o\/inactive/, 'La requête d’état doit aussi fonctionner')
  assert.doesNotMatch(String(text), /inactive context/, 'Ne pas prendre l’erreur de contexte de l’hôte pour une erreur de polling')
})

test('nettoyage', () => {
  rmSync(STATE_DIR, { recursive: true, force: true })
})
