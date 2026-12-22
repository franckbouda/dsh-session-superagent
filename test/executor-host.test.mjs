import assert from 'node:assert/strict'
import test from 'node:test'
import { createDshExecutor, workerSessionId } from '../lib/rooms/executor-host.js'

function fixture() {
  const calls = []
  const agent = {
    id: 'worker-ticket:github:o/r#1', status: 'idle',
    followup(message) { calls.push(['followup', message]); this.status = 'running' },
    cancel(...args) { calls.push(['cancel', ...args]); return undefined },
  }
  const ctx = {
    sessionController: {
      async resolveAgent(id) {
        calls.push(['resolve', id])
        return calls.filter((call) => call[0] === 'create').length ? { agent } : { error: { code: 'session/not-found', message: 'missing' } }
      },
      async create(input) { calls.push(['create', input]); return {} },
    },
    workspaceRegistry: { async create(cwd) { calls.push(['workspace', cwd]); return { id: 'ws-1' } } },
  }
  return { calls, ctx }
}

test('La session dédiée masque le texte externe et sa ponctuation sans modifier la cible', async () => {
  const { ctx, calls } = fixture()
  const executor = createDshExecutor(ctx)
  const ticket = { id: 'ticket:github:o/r#1' }
  await executor.start({ ticket, assignment: { workdir: '/tmp/ticket-1' } })
  const prompt = 'Objet ' + String.fromCodePoint(0x6f22, 0x5b57, 0xff01) + ' · Été'
  await executor.prompt({ ticket, prompt, messageId: 'message:7' })
  const [, message] = calls.at(-1)
  assert.equal(message.id, 'message:7')
  assert.equal(message.content[0].text, 'Objet [Texte externe masqué, voir la source] · Été')
  assert.equal(calls.at(-2)[1], workerSessionId(ticket.id))
})

test('executor-host : crée une session worker indépendante et réutilise le preset standard', async () => {
  const { ctx, calls } = fixture()
  const executor = createDshExecutor(ctx)
  const ticket = { id: 'ticket:github:o/r#1' }
  const started = await executor.start({ ticket, assignment: { workdir: '/tmp/ticket-1' } })
  assert.equal(started.sessionId, 'worker-ticket:github:o/r#1')
  assert.equal(started.workdir, '/tmp/ticket-1')
  assert.ok(calls.some((call) => call[0] === 'workspace' && call[1] === '/tmp/ticket-1'))
  assert.ok(calls.some((call) => call[0] === 'create' && call[1].agentPreset === 'standard'))
  await executor.prompt({ ticket, prompt: 'continue', messageId: 'outbox:abc' })
  assert.equal(calls.at(-1)[0], 'followup')
  assert.equal(calls.at(-1)[1].id, 'outbox:abc')
  const busy = await executor.prompt({ ticket, prompt: 'busy probe' })
  assert.equal(busy.busy, true)
  assert.equal(busy.error, 'Session dédiée occupée · running')
  assert.deepEqual(await executor.status({ ticket }), { sessionId: started.sessionId, status: 'assigned', hostStatus: 'running' })
  await executor.stop({ ticket, reason: 'done' })
  assert.equal(calls.at(-1)[0], 'cancel')
})

test('executor-host : capacités manquantes et workdir relatif échouent explicitement, sans retour à la session courante', async () => {
  await assert.rejects(createDshExecutor({}).start({ ticket: { id: 't' }, assignment: { workdir: '/tmp/t' } }), /sessionController/)
  await assert.rejects(
    createDshExecutor({ sessionController: {}, workspaceRegistry: {} }).start({ ticket: { id: 't' }, assignment: { workdir: 'relative/t' } }),
    /workdir\) doit être un chemin absolu/,
  )
  const executor = createDshExecutor({ sessionController: { resolveAgent: async () => ({ agent: { status: 'idle' } }) } })
  await assert.rejects(executor.prompt({ ticket: { id: 't' }, prompt: 'Suite' }), /Aucune méthode d’envoi vers la session dédiée n’est disponible \(followup, steer, inbox\)/)
  await assert.rejects(executor.stop({ ticket: { id: 't' } }), /La session dédiée ne propose pas de méthode d’annulation \(cancel\)/)
  assert.equal(workerSessionId('ticket:x'), 'worker-ticket:x')
})


test('executor avec un ctx de type Cordis : sessionController trouvé via ctx.get (issue #15)', async () => {
  const services = { sessionController: { resolveAgent: async (id) => ({ agent: { id } }) } }
  const ctx = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'get') return (name) => services[name]
      throw new Error(`cannot get property "${prop}" without inject`)
    },
  })
  const out = await createDshExecutor(ctx).start({ ticket: { id: 't1' }, assignment: { workdir: '/tmp/t1' } })
  assert.equal(out.ok, true)
  assert.equal(out.sessionId, 'worker-t1')
})

