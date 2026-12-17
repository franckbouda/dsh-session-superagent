// La comptabilisation des réveils doit avoir lieu « après l’envoi réel ».
//
// Contexte : quand la version 0.9.3 a introduit la fenêtre de regroupement, la
// comptabilisation (wakeTimes / curseur seen / historique) se faisait au moment de la
// **mise en file**. Le cas « session occupée, requête rejetée » comptait donc un réveil
// et faisait avancer seen — ces éléments n’étaient jamais réessayés et occupaient
// gratuitement une place. Ce cas verrouille : le callback reçoit ok:false quand la
// requête est rejetée, ok:true quand elle réussit.
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-acct-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '5'

const { __test, apply } = await import('../lib/index.js')

function makeCtx(agent) {
  return {
    tools: { register: () => {} },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => agent },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('Session occupée : le callback doit recevoir ok:false (ainsi l’appelant ne compte pas et ne fait pas avancer le curseur)', async () => {
  const busy = { status: 'running', followup: () => { throw new Error('ne doit jamais être appelé') } }
  apply(makeCtx(busy))
  let settled = null
  __test.wakeMerged(makeCtx(busy), 's1', 'Essai', (result) => { settled = result })
  await wait(60)
  assert.ok(settled, 'Le callback doit être appelé (sinon la comptabilisation n’aura jamais lieu)')
  assert.equal(settled.ok, false, 'Une session occupée ne doit pas compter comme un réveil : ' + JSON.stringify(settled))
  assert.match(String(settled.reason), /Session occupée/)
})

test('Session idle : callback ok:true et followup réellement appelé une fois', async () => {
  const sent = []
  const idle = { status: 'idle', followup: (msg) => sent.push(msg) }
  apply(makeCtx(idle))
  let settled = null
  __test.wakeMerged(makeCtx(idle), 's1', 'Premier', (r) => { settled = r })
  __test.wakeMerged(makeCtx(idle), 's1', 'Deuxième', (r) => { settled = r })
  await wait(60)
  assert.ok(settled && settled.ok === true, 'Doit réussir : ' + JSON.stringify(settled))
  assert.equal(sent.length, 1, 'Les deux éléments de la même fenêtre doivent être fusionnés en un seul envoi')
  assert.ok(String(sent[0].content[0].text).includes('Premier'), 'Le contenu ne doit pas être perdu')
  assert.ok(String(sent[0].content[0].text).includes('Deuxième'), 'Le contenu ne doit pas être perdu')
})
