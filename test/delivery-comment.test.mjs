import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const STATE_DIR = tempDir('zhuli-delivery-comment-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
assertTempStateDir('delivery-comment.test.mjs')

const tools = []
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: { register: () => () => {} },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-delivery' }) },
  get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
}
const mod = await import('../lib/index.js?delivery=' + Date.now())
mod.apply(ctx)
const start = tools.find((tool) => tool.name === 'watch_start')
const ack = tools.find((tool) => tool.name === 'watch_ack')

async function withFakeGitee(run) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase()
    calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : null })
    const payload = method === 'GET' && String(url).includes('/labels')
      ? [{ name: 'SuperAgent-traite' }]
      : method === 'GET' && String(url).includes('/comments') ? [] : { ok: true }
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
  }
  try { return await run(calls) } finally { globalThis.fetch = original }
}

test('comment:true renvoie la note sur l’issue Gitee et conserve l’enregistrement d’ack local', async () => {
  await start.execute({ repo: 'gitee:acme/delivery' })
  const result = await withFakeGitee(async (calls) => {
    const out = JSON.parse(await ack.execute({ repo: 'acme/delivery', number: 7, note: 'Résolu, voir #57', comment: true, format: 'json' }))
    const comment = calls.find((call) => call.method === 'POST' && call.url.includes('/issues/7/comments'))
    assert.ok(comment, 'Le commentaire doit vraiment être posté : ' + calls.map((call) => call.method + ' ' + call.url).join('\n'))
    assert.ok(comment.body.body.startsWith('Résolu, voir #57\n\n<!-- dsh-outbox:'), 'le corps doit conserver la note et porter le marker de déduplication après crash')
    return out
  })
  assert.equal(result.ok, true)
  assert.equal(result.commented, true)
  const state = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  const entry = state.watchers['gitee:acme/delivery#session-delivery']
  assert.equal(entry.acked['7'].note, 'Résolu, voir #57')
})

test('kind:pull écrit en retour sur l’endpoint pulls de Gitee ; comment=false par défaut n’envoie pas de commentaire', async () => {
  await withFakeGitee(async (calls) => {
    await ack.execute({ repo: 'acme/delivery', number: 8, note: 'Traité', comment: true, kind: 'pull' })
    assert.ok(calls.some((call) => call.method === 'POST' && call.url.includes('/pulls/8/comments')), 'la PR doit passer par l’endpoint pulls')
  })
  await withFakeGitee(async (calls) => {
    await ack.execute({ repo: 'acme/delivery', number: 9, note: 'Enregistrer localement' })
    assert.ok(!calls.some((call) => call.url.includes('/comments')), 'par défaut, l’envoi de commentaire est interdit')
  })
})

test('L’ID d’ack contient la sémantique de l’opération : un comment:true ultérieur et une nouvelle note ne sont pas avalés par le premier ack', async () => {
  await withFakeGitee(async (calls) => {
    await ack.execute({ repo: 'acme/delivery', number: 7, note: 'first', comment: false, format: 'json' })
    const second = JSON.parse(await ack.execute({ repo: 'acme/delivery', number: 7, note: 'second', comment: true, format: 'json' }))
    assert.equal(second.ok, true)
    const comments = calls.filter((call) => call.method === 'POST' && call.url.includes('/issues/7/comments'))
    assert.equal(comments.length, 1)
    assert.ok(comments[0].body.body.startsWith('second\n\n<!-- dsh-outbox:'))
  })
})

test('comment:true sans note est refusé avant de poser ou de créer un label', async () => {
  await withFakeGitee(async (calls) => {
    const out = String(await ack.execute({ repo: 'acme/delivery', number: 10, comment: true }))
    assert.match(out, /renseignez note/)
    assert.equal(calls.length, 0, 'en cas d’erreur de paramètre, aucune écriture externe ni sonde de label ne doit avoir lieu')
  })
})

// ── Issu du 2e commit de la PR #81 (@Woisol), cas conservé tel quel ────────────────────────
test('Note longue : le corps du commentaire est complet, l’état ne garde qu’une copie de 200 caractères ; deux notes longues de même préférence ne collisionnent pas l’ack id', async () => {
  await start.execute({ repo: 'gitee:acme/longnote' })
  const long = 'A'.repeat(260) + 'fin'
  await withFakeGitee(async (calls) => {
    await ack.execute({ repo: 'acme/longnote', number: 11, note: long, comment: true, format: 'json' })
    const comment = calls.find((call) => call.method === 'POST' && call.url.includes('/issues/11/comments'))
    assert.ok(comment, 'le commentaire doit vraiment être envoyé')
    const body = String(comment.body.body)
    assert.ok(body.startsWith(long), 'Le corps du commentaire doit être complet (pas de troncature à 200 caractères) : ' + body.length + ' caractères')
    assert.ok(body.includes('<!-- dsh-outbox:'), 'le marker de récupération après crash doit toujours suivre le corps complet')
  })
  const state = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  assert.equal(state.watchers['gitee:acme/longnote#session-delivery'].acked['11'].note.length, 200,
    'dans l’état, « comment ça a été traité » reste une copie bornée (acked : 20 entrées maximum)')

  // L’idempotence de l’id utilise la note complète : deux notes de même préférence, différentes seulement après le 200e caractère, doivent chacune en envoyer une.
  await withFakeGitee(async (calls) => {
    await ack.execute({ repo: 'acme/longnote', number: 12, note: 'B'.repeat(260) + 'A', comment: true, format: 'json' })
    await ack.execute({ repo: 'acme/longnote', number: 12, note: 'B'.repeat(260) + 'B', comment: true, format: 'json' })
    const comments = calls.filter((call) => call.method === 'POST' && call.url.includes('/issues/12/comments'))
    assert.equal(comments.length, 2, 'deux notes longues de même préférence sont deux ack distincts : chacun doit envoyer son commentaire')
  })
})

// ── Régression ajoutée par le mainteneur (la branche que le cas de l’auteur ne couvre pas)──────────────────────────────────
//
// Dans le cas de l’auteur, `delivered.cursor` est effacé entre les deux ack (le cursor de relecture
// rejoint le watermark de livraison) : le second ack change d’eventCursor et même un id limité aux 200
// premiers caractères ne collisionne pas — le cas passe, mais ne prouve pas « l’id utilise la note
// complète ». Ici, l’état prend la **forme plus courante en réel** : le watermark de la livraison
// précédente est encore là (`delivered` a un cursor) et, après l’ack, le cursor de relecture en diffère
// ⇒ l’ack suivant reprend le même eventCursor. Si l’id gardait la valeur tronquée, deux notes différentes
test('L’idempotence de la note longue utilise la note complète : tant que le watermark delivered n’a pas convergé, la seconde de même préférence doit aussi partir', async () => {
  await start.execute({ repo: 'gitee:acme/longnote-pending' })
  const watcherId = 'gitee:acme/longnote-pending#session-delivery'
  const file = join(STATE_DIR, 'watchers.json')

  // Fabrique la forme réelle « livré, pas encore traité » : delivered a un cursor, handled reste null.
  const seed = JSON.parse(readFileSync(file, 'utf8'))
  seed.watchers[watcherId].obs = {
    'issue:30': {
      cursor: 'h:waked-version', delivered: { cursor: 'h:waked-version', round: 1 },
      handled: null, retries: 0, round: 1,
    },
  }
  writeFileSync(file, JSON.stringify(seed, null, 1))

  await withFakeGitee(async (calls) => {
    const first = JSON.parse(await ack.execute({
      repo: 'acme/longnote-pending', number: 30, note: 'C'.repeat(260) + '[Conclusion 1]', comment: true, format: 'json',
    }))
    const second = JSON.parse(await ack.execute({
      repo: 'acme/longnote-pending', number: 30, note: 'C'.repeat(260) + '[Conclusion 2]', comment: true, format: 'json',
    }))
    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    const comments = calls.filter((call) => call.method === 'POST' && call.url.includes('/issues/30/comments'))
    assert.equal(comments.length, 2,
      'les deux notes sont deux conclusions de traitement distinctes : chacune exige son commentaire (envoyer un seul = la seconde avalée en silence par duplicate)')
    assert.ok(String(comments[0].body.body).includes('[Conclusion 1]'))
    assert.ok(String(comments[1].body.body).includes('[Conclusion 2]'))
  })
})
