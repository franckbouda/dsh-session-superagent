import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { normalizeGitlabItem } from '../lib/gitlab.js'
import { issueCursor } from '../lib/rooms/data-provider.js'
import { deliver } from '../lib/rooms/watermark-state.js'
import { decideWatermark } from '../lib/rooms/watermark-decision.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('ack-repetitions-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
const mod = await import('../lib/index.js')
const { readState, writeState } = mod.__test
const repo = 'acme/demo'
const id = 'gitlab:acme/demo#alice'
const key = 'issue:7'
const label = 'traite'
const contract = JSON.parse(readFileSync(new URL('./fixtures/contract-stability.json', import.meta.url))).watch_ack.root

function fixture(t) {
  process.env.DSH_SUPERAGENT_STATE = tempDir('ack-ticket-')
  writeFileSync(join(process.env.DSH_SUPERAGENT_STATE, 'secrets.json'), JSON.stringify({ gitlabToken: 'fictif' }))
  const tools = {}
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    agents: { currentInitiator: () => ({ id: 'alice' }), get: () => null },
    get: () => null, effect: fn => fn(), inject() {}, on() {},
  }
  mod.apply(ctx, { locale: 'fr' })
  const watcher = { id, repo, sessionId: 'alice', provider: 'gitlab', enabled: true, projectId: 11,
    createdAt: '2026-01-02T03:04:05Z', watermarkVersion: 2, round: 0, obs: {}, ackLabel: label }
  assert.ok(!writeState({ watchers: { [id]: watcher } }).writeError)
  const notes = []
  const labels = new Set()
  const writes = []
  const issue = () => ({ id: 70, project_id: 11, iid: 7, state: 'opened', title: 'Ticket', labels: [...labels],
    user_notes_count: notes.length, updated_at: '2026-10-01T10:00:00Z' })
  function addNote(login, body) {
    const note = { id: 500 + notes.length, body, author: { username: login, id: login === 'essai' ? 57 : 73 }, created_at: '2026-10-01T10:00:00Z' }
    notes.push(note)
    return note
  }
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async (url, options) => {
    const { pathname } = new URL(url)
    const method = options.method || 'GET'
    const body = options.body ? JSON.parse(options.body) : null
    if (method !== 'GET') writes.push(method)
    if (pathname.endsWith('/user')) return Response.json({ id: 57, username: 'essai' })
    if (pathname.endsWith('/projects/acme%2Fdemo')) return Response.json({ id: 11, path_with_namespace: repo, archived: false })
    if (pathname.endsWith('/labels')) return Response.json([{ name: label }])
    if (pathname.endsWith('/notes') && method === 'GET') return Response.json(notes)
    if (pathname.endsWith('/notes') && method === 'POST') return Response.json(addNote('essai', body.body), { status: 201 })
    if (pathname.endsWith('/issues/7')) {
      if (method === 'PUT') labels.add(body.add_labels)
      return Response.json(issue())
    }
    throw new Error('Requête imprévue ' + method + ' ' + pathname)
  }
  const get = () => readState().watchers[id]
  const current = () => issueCursor(normalizeGitlabItem(issue()), { ackLabel: label })
  const decide = () => decideWatermark({ obs: get().obs, items: [{ key, cursor: current() }] })
  function markDelivery() {
    const saved = writeState({ watchers: { [id]: deliver(get(), key, current()) } })
    assert.ok(!saved.writeError)
    assert.equal(get().obs[key].delivered.cursor, current())
  }
  async function ack(patch = {}, expectSuccess = true) {
    const answer = JSON.parse(await tools.watch_ack.execute({
      repo: 'gitlab:' + repo, number: 7, label, comment: true, note: 'Pris en charge', format: 'json', ...patch,
    }))
    assert.equal(answer.ok, expectSuccess, JSON.stringify(answer))
    if (!expectSuccess) return answer
    assert.deepEqual(answer.acked, ['7'])
    return answer
  }
  return { issue, notes, labels, writes, get, current, decide, markDelivery, ack, addNote, ctx }
}

test('Deux demandes manuelles identiques sans livraison préalable publient une seule note', async t => {
  const h = fixture(t)
  await h.ack()
  const first = readState().outbox[0]
  await h.ack()
  assert.deepEqual(h.writes, ['PUT', 'POST'])
  assert.deepEqual(readState().outbox, [first])
  assert.equal(h.notes.length, 1)
})

test('Répéter un acquittement ne doit pas marquer comme traité un nouveau commentaire encore non livré', async t => {
  const h = fixture(t)
  h.markDelivery()
  await h.ack()
  const before = h.get().obs[key].handled
  h.addNote('collègue', 'Une question en attente')
  assert.equal(h.decide().fresh.length, 1)
  await h.ack()
  assert.deepEqual(h.writes, ['PUT', 'POST'])
  assert.equal(h.decide().fresh.length, 1)
  assert.deepEqual(h.get().obs[key].handled, before)
})

test('Une véritable nouvelle livraison reste acquittable après répétition de la commande précédente', async t => {
  const h = fixture(t)
  h.markDelivery()
  await h.ack()
  await h.ack()
  assert.equal(h.notes.length, 1)
  h.addNote('collègue', 'Autre changement')
  assert.equal(h.decide().fresh.length, 1)
  h.markDelivery()
  await h.ack()
  await h.ack()
  assert.deepEqual(h.writes, ['PUT', 'POST', 'PUT', 'POST'])
  assert.equal(h.notes.length, 3)
  assert.notEqual(h.notes[0].body, h.notes[2].body)
  assert.equal(new Set(readState().outbox.map(m => m.id)).size, 2)
  assert.equal(h.get().obs[key].handled.cursor, h.current())
})

test('Le contrat couvre le succès avec commentaire et le rejeu conserve la date initiale', async t => {
  const h = fixture(t)
  const first = await h.ack()
  assert.equal(first.commented, true)
  assert.equal(contract.commented, 'optional')
  assert.deepEqual(Object.keys(first).filter(key => !contract[key]), [])
  const before = readState()
  const second = await h.ack()
  assert.equal(second.at, first.at)
  assert.deepEqual(readState(), before)
})

test('Un commentaire différent reste une action distincte sans nouvelle livraison', async t => {
  const h = fixture(t)
  await h.ack()
  await h.ack({ note: 'Précision sur le ticket' })
  await h.ack({ note: 'Précision sur le ticket' })
  assert.equal(h.notes.length, 2)
  assert.match(h.notes[1].body, /^Précision sur le ticket/)
})

test('Après échec de la clôture locale, la reprise ne consomme pas la nouvelle réponse humaine', async t => {
  const h = fixture(t)
  h.markDelivery()
  const entry = { ...h.get(), executionMode: 'worker' }
  const { ticket } = await mod.__test.recordRuntimeDelivery(entry, { number: 7, key, title: 'Ticket' }, h.ctx)
  let allow = false
  h.ctx.sessionController = {
    async resolveAgent() {
      return { agent: { cancel() { if (!allow) throw new Error('Annulation impossible') } } }
    },
  }
  await h.ack({}, false)
  const confirmed = h.current()
  assert.equal(readState().tickets[ticket.id].status, 'assigned')
  h.addNote('collègue', 'Une question après envoi')
  allow = true
  await h.ack()
  assert.equal(readState().tickets[ticket.id].status, 'ended')
  assert.deepEqual(h.writes, ['PUT', 'POST'])
  assert.equal(h.get().obs[key].handled.cursor, confirmed)
  assert.equal(h.decide().fresh.length, 1)
})

for (const stage of ['relecture', 'résolution de la session']) {
  test('Reçu conservé après échec local · suspension pendant la ' + stage, async t => {
    const h = fixture(t)
    h.markDelivery()
    const { ticket } = await mod.__test.recordRuntimeDelivery({ ...h.get(), executionMode: 'worker' },
      { number: 7, key, title: 'Ticket' }, h.ctx)
    let retry = false
    let cancelled = 0
    function suspend() {
      const mode = stage === 'relecture' ? { enabled: false } : { observe: true }
      assert.ok(!writeState({ watchers: { [id]: { ...h.get(), ...mode } } }).writeError)
    }
    h.ctx.sessionController = {
      async resolveAgent() {
        if (retry && stage !== 'relecture') suspend()
        return { agent: { cancel() {
          if (!retry) throw new Error('Annulation impossible')
          cancelled++
        } } }
      },
    }
    await h.ack({}, false)
    const receipt = readState().outbox[0].receipt
    assert.equal(receipt.cursor, h.current())
    retry = true
    const send = globalThis.fetch
    globalThis.fetch = async (url, options) => {
      const response = await send(url, options)
      if (stage === 'relecture' && new URL(url).pathname.endsWith('/issues/7')) suspend()
      return response
    }
    const result = await h.ack({}, false)
    assert.equal(result.failed.phase, 'local')
    assert.ok(h.get().enabled === false || h.get().observe === true)
    assert.equal(cancelled, 0)
    assert.equal(readState().tickets[ticket.id].status, 'assigned')
    assert.equal(h.get().obs[key].handled, null)
    assert.deepEqual(readState().outbox[0].receipt, receipt)
    assert.deepEqual(h.writes, ['PUT', 'POST'])
    globalThis.fetch = send
    h.ctx.sessionController.resolveAgent = async () => ({ agent: { cancel() { cancelled++ } } })
    assert.ok(!writeState({ watchers: { [id]: { ...h.get(), enabled: true, observe: false } } }).writeError)
    await h.ack()
    assert.equal(cancelled, 1)
    assert.equal(readState().tickets[ticket.id].status, 'ended')
    assert.equal(h.get().obs[key].handled.cursor, receipt.cursor)
    assert.deepEqual(h.writes, ['PUT', 'POST'])
  })
}

test('Une livraison pendant l’envoi reste en attente même si le serveur la renvoie à la relecture', async t => {
  const h = fixture(t)
  h.markDelivery()
  const send = globalThis.fetch
  let delivered
  globalThis.fetch = async (...args) => {
    const response = await send(...args)
    if (args[1]?.method === 'POST' && new URL(args[0]).pathname.endsWith('/notes')) {
      h.addNote('collègue', 'Nouvelle demande pendant l’envoi')
      h.markDelivery()
      delivered = h.get().obs[key].delivered
    }
    return response
  }
  await h.ack({}, false)
  assert.ok(delivered)
  assert.deepEqual(h.get().obs[key].delivered, delivered)
  assert.notEqual(h.get().obs[key].handled?.cursor, delivered.cursor)
})

test('Une livraison et un acquittement de même position ne provoquent pas une seconde pose de l’étiquette', async t => {
  const h = fixture(t)
  h.markDelivery()
  await h.ack({ comment: false })
  await h.ack({ comment: false })
  assert.deepEqual(h.writes, ['PUT'])
})

// Rendre l’essai de reprise indépendant du délai de cinq secondes entre tentatives.
function makeRetryDue() {
  const file = join(process.env.DSH_SUPERAGENT_STATE, 'watchers.json')
  const state = JSON.parse(readFileSync(file, 'utf8'))
  const failed = state.outbox.find(m => m.channel.type === 'ack' && m.status === 'failed')
  assert.equal(failed.attempts, 1)
  failed.nextAt = '2000-01-01T00:00:00Z'
  writeFileSync(file, JSON.stringify(state))
}

for (const delivered of [true, false]) {
  const origine = delivered ? 'après livraison' : 'commande manuelle'
  for (const situation of ['avant la relecture', 'avant la reprise', 'sans autre réponse']) {
    test('GitLab · réponse ' + situation + ' · ' + origine, async t => {
      const h = fixture(t)
      if (delivered) h.markDelivery()
      const reply = () => h.addNote('collègue', 'Une question en attente')
      const lost = situation !== 'avant la relecture'
      const expected = situation === 'sans autre réponse' ? 0 : 1
      const send = globalThis.fetch
      globalThis.fetch = async (...args) => {
        const response = await send(...args)
        if (args[1]?.method === 'POST' && new URL(args[0]).pathname.endsWith('/notes')) {
          if (lost) throw new Error('Réponse perdue après publication')
          reply()
        }
        return response
      }
      if (lost) {
        await h.ack({}, false)
        assert.equal(h.notes.length, 1)
        if (expected) reply()
        makeRetryDue()
      }
      await h.ack()
      const saved = readState().outbox[0]
      await h.ack()
      assert.deepEqual(readState().outbox, [saved])
      assert.equal(saved.status, 'sent')
      assert.equal(saved.attempts, lost ? 2 : 1)
      assert.equal(saved.receipt.cursor, h.get().obs[key].handled.cursor)
      assert.deepEqual(h.writes, ['PUT', 'POST'])
      assert.equal(h.notes.length, 1 + expected)
      assert.equal(h.decide().fresh.length, expected)

      // Passer aussi par le cycle de réveil, avec les deux notes datées à la même seconde.
      const notified = []
      h.ctx.agents.get = () => ({ status: 'idle' })
      const entry = { ...h.get(), intervalSec: 60, batchLimit: 5, wakeTimes: [], history: [], filters: {} }
      const body = JSON.stringify([normalizeGitlabItem(h.issue())])
      await mod.__test.pollWithItems(h.ctx, entry, 60000, { status: 200, body }, null, {
        async fetchLastComments(repo, items) {
          const login = h.notes.at(-1).author.username
          for (const item of items) item.lastComment = { login, self: login === 'essai' }
        },
        wake(ctx, sessionId, text, settle) {
          notified.push(sessionId)
          settle({ ok: true })
          return { ok: true }
        },
      })
      assert.deepEqual(notified, expected ? ['alice'] : [])
    })
  }
}

async function lostReply(t) {
  const h = fixture(t)
  h.markDelivery()
  const send = globalThis.fetch
  globalThis.fetch = async (...args) => {
    const response = await send(...args)
    if (args[1]?.method === 'POST') throw new Error('Réponse perdue après publication')
    return response
  }
  await h.ack({}, false)
  assert.deepEqual(h.writes, ['PUT', 'POST'])
  assert.equal(h.notes.length, 1)
  globalThis.fetch = send
  makeRetryDue()
  return h
}

test('GitLab · la reprise respecte le retrait de l’étiquette et le changement de nom du même compte', async t => {
  const h = await lostReply(t)
  h.labels.delete(label)
  h.notes[0].author.username = 'ancien-nom'
  h.addNote('collègue', 'Une question en attente')
  await h.ack()
  assert.deepEqual(h.issue().labels, [])
  assert.deepEqual(h.writes, ['PUT', 'POST'])
  assert.equal(h.decide().fresh.length, 1)
})

test('GitLab · la perte du droit d’écriture après publication ne bloque pas la confirmation du reçu', async t => {
  const h = await lostReply(t)
  const send = globalThis.fetch
  const refused = []
  globalThis.fetch = async (url, options) => {
    if (!options?.method || options.method === 'GET') return send(url, options)
    refused.push(options.method)
    return Response.json({}, { status: 403 })
  }
  await h.ack()
  assert.deepEqual(refused, [])
  assert.equal(readState().outbox[0].status, 'sent')
  assert.equal(h.decide().fresh.length, 0)
})

for (const author of [{ username: 'essai', id: 73 }, { username: 'essai' }]) {
  test('GitLab · un marqueur avec auteur ' + (author.id ? 'différent' : 'inconnu') + ' ne vaut pas reçu', async t => {
    const h = await lostReply(t)
    h.notes[0].author = author
    const reply = await h.ack({}, false)
    assert.equal(reply.failed.phase, 'comment')
    assert.match(reply.failed.text, /auteur/i)
    assert.deepEqual(h.writes, ['PUT', 'POST'])
    assert.equal(readState().outbox[0].status, 'failed')
    assert.equal(h.get().obs[key].handled, null)
  })
}

test('GitLab · même avec le bon commentaire, une autre identité de projet interdit la confirmation', async t => {
  const h = await lostReply(t)
  const send = globalThis.fetch
  globalThis.fetch = async (url, options) => new URL(url).pathname.endsWith('/projects/acme%2Fdemo')
    ? Response.json({ id: 88, path_with_namespace: repo, archived: false }) : send(url, options)
  await h.ack({}, false)
  assert.deepEqual(h.writes, ['PUT', 'POST'])
  assert.equal(readState().outbox[0].status, 'failed')
  assert.equal(h.get().obs[key].handled, null)
})

test('GitLab · la pose de la seule étiquette ne traite pas la réponse arrivée entre-temps', async t => {
  const h = fixture(t)
  h.markDelivery()
  h.addNote('collègue', 'Question non livrée')
  await h.ack({ comment: false })
  assert.deepEqual(h.writes, ['PUT'])
  assert.equal(h.decide().fresh.length, 1)
})

function removeLegacyCursor() {
  const file = join(process.env.DSH_SUPERAGENT_STATE, 'watchers.json')
  const state = JSON.parse(readFileSync(file, 'utf8'))
  const sent = state.outbox.find(m => m.channel.type === 'ack' && m.status === 'sent')
  assert.ok(sent.receipt.cursor)
  delete sent.receipt
  writeFileSync(file, JSON.stringify(state))
  assert.equal(readState().outbox.find(m => m.id === sent.id).receipt, undefined)
}

test('Un ancien reçu sans position ni clôture ne doit pas absorber la réponse reçue après l’envoi', async t => {
  const h = fixture(t)
  h.markDelivery()
  const entry = { ...h.get(), executionMode: 'worker' }
  const { ticket } = await mod.__test.recordRuntimeDelivery(entry, { number: 7, key, title: 'Ticket' }, h.ctx)
  let attempts = 0
  h.ctx.sessionController = {
    async resolveAgent() {
      return { agent: { cancel() { if (++attempts === 1) throw new Error('Annulation impossible') } } }
    },
  }
  assert.equal((await h.ack({}, false)).failed.phase, 'local')
  assert.equal(readState().tickets[ticket.id].status, 'assigned')
  removeLegacyCursor()
  const before = h.get().obs[key]
  h.addNote('collègue', 'Une question après envoi')
  assert.equal(h.decide().fresh.length, 1)
  for (let i = 0; i < 2; i++) {
    const { failed } = await h.ack({}, false)
    assert.equal(failed.phase, 'local')
    assert.equal(failed.retryable, false)
    assert.match(failed.text, /version traitée/)
    assert.equal(readState().tickets[ticket.id].status, 'assigned')
    assert.deepEqual(h.get().obs[key], before)
    assert.equal(h.decide().fresh.length, 1)
    assert.deepEqual(h.writes, ['PUT', 'POST'])
    assert.equal(attempts, 1)
  }

  // La véritable livraison de la réponse autorise une nouvelle commande.
  h.markDelivery()
  await h.ack()
  assert.equal(readState().tickets[ticket.id].status, 'ended')
  assert.deepEqual(h.writes, ['PUT', 'POST', 'PUT', 'POST'])
  assert.equal(h.get().obs[key].handled.cursor, h.current())
})

for (const delivered of [false, true]) {
  test('Un reçu antérieur à la mise à niveau reste utilisable · livraison initiale ' + delivered, async t => {
    const h = fixture(t)
    if (delivered) h.markDelivery()
    await h.ack()
    removeLegacyCursor()
    const old = h.get()
    delete old.obs[key].handled.ackSource
    assert.ok(!writeState({}, { ackWatcher: { id, settle: () => old } }).writeError)
    h.addNote('collègue', 'Une question après mise à niveau')
    await h.ack()
    assert.equal(h.decide().fresh.length, 1)
    assert.deepEqual(h.writes, ['PUT', 'POST'])
  })
}

test('Un échec de la finalisation locale ne remplace pas le reçu par un succès vide', async t => {
  const h = fixture(t)
  h.markDelivery()
  await h.ack()
  const e = h.get()
  e.obs[key].handled = null
  assert.ok(!writeState({}, { ackWatcher: { id, settle: () => e } }).writeError)
  await h.ack()
  assert.equal(h.notes.length, 1)
  assert.equal(h.get().obs[key].handled.cursor, h.current())
})

test('Une note GitLab publiée ne permet ni commande rapide ni secret dans la boîte d’envoi', async t => {
  const h = fixture(t)
  h.markDelivery()
  const before = readState()
  let calls = 0
  const fetch = globalThis.fetch
  globalThis.fetch = (...args) => { calls++; return fetch(...args) }
  for (const note of ['Message\r\n  /close', '/assign personne', 'Merci\n\t/label ~urgent', 'glpat-' + 'x'.repeat(30)]) {
    const r = await h.ack({ note }, false)
    assert.match(r.error, /commentaire GitLab/i)
    assert.ok(!JSON.stringify(r).includes(note))
    assert.deepEqual(readState().outbox, before.outbox)
    assert.deepEqual(h.get().obs, before.watchers[id].obs)
  }
  assert.equal(calls, 0)
  assert.deepEqual(h.writes, [])
})

test('Un commentaire ordinaire peut citer un chemin, une commande locale reste privée', async t => {
  const h = fixture(t)
  await h.ack({ comment: false, note: 'À vérifier\n/close' })
  assert.deepEqual(h.writes, ['PUT'])
  assert.deepEqual(h.notes, [])
  const note = 'Merci.\nLe fichier /exemple est prêt.'
  await h.ack({ note })
  assert.equal(h.notes.length, 1)
  assert.ok(h.notes[0].body.startsWith(note + '\n\n<!-- dsh-outbox:'))
})

test('La reprise d’un ancien envoi GitLab dangereux est bloquée avant la moindre requête', async t => {
  const h = fixture(t)
  await h.ack()
  const sent = readState().outbox[0]
  let calls = 0
  const fetch = globalThis.fetch
  globalThis.fetch = (...args) => { calls++; return fetch(...args) }
  const msg = { ...sent, id: 'ack:reprise', status: 'pending', body: 'Réponse\n /close' }
  const result = await mod.__test.sendRuntimeOutboxMessage(h.ctx, msg)
  assert.equal(result.ok, false)
  assert.equal(result.stage, 'comment')
  assert.match(result.error, /commentaire GitLab/i)
  assert.equal(calls, 0)
  assert.deepEqual(h.writes, ['PUT','POST'])
})

test('GitLab refuse une demande d’acquittement qui ajoute plusieurs étiquettes en une seule écriture', async t => {
  const h = fixture(t)
  const before = readState()
  const response = await h.ack({ label: 'lu,urgent', comment: false }, false)
  assert.match(response.error, /étiquette GitLab/i)
  assert.deepEqual(h.writes, [])
  assert.deepEqual(readState().outbox, before.outbox)
})
