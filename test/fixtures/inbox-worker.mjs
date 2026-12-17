// Processus auxiliaire de unrouted-concurrency.test.mjs pour les écritures concurrentes dans la boîte de
// réception. Un fichier séparé évite les problèmes d’échappement des imports et des chaînes dans le shell. Une
// exécution sans arguments s’arrête immédiatement.
import assert from 'node:assert/strict'
import { assertTempStateDir } from './tmpdir.mjs'

if (process.argv[2] === undefined || process.argv[3] === undefined) process.exit(0)
// Exiger un répertoire d’état temporaire explicite avant tout accès, même en cas de lancement manuel de ce
// fichier.
assertTempStateDir('test/fixtures/inbox-worker.mjs')

const mod = await import('../../lib/index.js?w=' + process.argv[3])

const bag = []
mod.apply({
  tools: { register: (t) => bag.push(t) },
  webServer: { register: () => () => {} },
  get: (n) => (n === 'agents'
    ? { currentInitiator: () => ({ id: 'h' }), get: (i) => ({ id: i, status: 'idle' }) }
    : null),
  effect: (fn) => fn(), inject: () => {}, on() {},
})

const route = bag.find((t) => t.name === 'hub_route')
assert.ok(route, 'hub_route non enregistré. Vérifier le chargement dans lib/index.js.')
const tag = process.argv[2]
const count = Number(process.argv[4]) || 10
// Examiner le résultat de chaque écriture. Une expiration d’attente du verrou peut empêcher l’enregistrement sans
// exception. Les reçus distinguent ce cas d’une perte de données lors d’une écriture concurrente.
let writeFailures = 0
for (let i = 0; i < count; i += 1) {
  const subject = 'p' + tag + '-' + i
  const raw = await route.execute({ subject, rules: [], candidates: [], format: 'json' })
  let parsed = null
  try { parsed = JSON.parse(String(raw)) } catch { parsed = null }
  // Accumuler toutes les réponses recorded: false afin de présenter les échecs ensemble au test appelant.
  if (!parsed || parsed.recorded === false) {
    writeFailures += 1
    process.stderr.write('WRITE_NOT_RECORDED subject=' + subject
      + ' reason=' + String((parsed && (parsed.recordSkippedReason || parsed.receipt || parsed.message)) || 'inconnue') + '\n')
  }
}
if (writeFailures > 0) {
  process.stderr.write('TOTAL_NOT_RECORDED=' + writeFailures + '/' + count + '\n')
  process.exitCode = 3
}
