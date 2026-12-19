import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const STATE_DIR = tempDir('zhuli-watch-delete-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
assertTempStateDir('watch-delete.test.mjs')

const tools = []
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: { register: () => () => {} },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-delete' }) },
  get: () => null,
  on() {},
  effect: (fn) => fn(),
}

const mod = await import('../lib/index.js?watch-delete=' + Date.now())
mod.apply(ctx)
const start = tools.find((tool) => tool.name === 'watch_start')
const stop = tools.find((tool) => tool.name === 'watch_stop')
const entry = (id) => mod.__test.readState().watchers[id]

test('Le stop par défaut met seulement en pause et conserve l’entrée ; la forme du texte et du JSON ne change pas', async () => {
  assert.equal(stop.parameters.properties.delete.type, 'boolean')

  await start.execute({ repo: 'acme/pause' })
  const text = String(await stop.execute({ repo: 'acme/pause' }))
  assert.equal(text, 'Veille en pause : acme/pause#session-delete')
  assert.equal(entry('acme/pause#session-delete').enabled, false)
  assert.equal(mod.__test.readState().deleted?.['acme/pause#session-delete'], undefined)

  await start.execute({ repo: 'acme/pause-json' })
  const json = JSON.parse(await stop.execute({ repo: 'acme/pause-json', format: 'json' }))
  assert.deepEqual(json, {
    schemaVersion: 1,
    ok: true,
    id: 'acme/pause-json#session-delete',
    repo: 'acme/pause-json',
  })
  assert.equal(entry('acme/pause-json#session-delete').enabled, false)
  assert.equal(mod.__test.readState().deleted?.['acme/pause-json#session-delete'], undefined)
})

test('delete:true : le texte indique clairement deleted:true, supprime vraiment l’entrée et écrit une tombstone ISO', async () => {
  const id = 'acme/remove#session-delete'
  await start.execute({ repo: 'acme/remove' })
  const text = String(await stop.execute({ repo: 'acme/remove', delete: true }))
  assert.match(text, /deleted:true/)
  const state = mod.__test.readState()
  assert.equal(state.watchers[id], undefined)
  assert.equal(typeof state.deleted[id], 'string')
  assert.equal(new Date(state.deleted[id]).toISOString(), state.deleted[id])
})

test('delete:true : le JSON indique clairement deleted:true et le même dépôt peut ensuite relancer watch_start', async () => {
  const id = 'acme/rebirth#session-delete'
  await start.execute({ repo: 'acme/rebirth' })
  const deleted = JSON.parse(await stop.execute({ repo: 'acme/rebirth', delete: true, format: 'json' }))
  assert.equal(deleted.ok, true)
  assert.equal(deleted.deleted, true)
  assert.equal(mod.__test.readState().watchers[id], undefined)

  const restarted = JSON.parse(await start.execute({ repo: 'acme/rebirth', format: 'json' }))
  assert.equal(restarted.ok, true)
  assert.equal(restarted.updated, false, 'Une reconstruction après suppression doit créer une nouvelle veille, pas mettre à jour une entrée résiduelle')
  assert.equal(entry(id).enabled, true)
  assert.equal(mod.__test.readState().deleted?.[id], undefined, 'La reconstruction explicite doit lever la tombstone de cet id')
})

test('La suppression d’un candidat au préfixe gitee: ne touche que la session courante et n’efface pas par erreur les autres sessions du même dépôt', async () => {
  const id = 'gitee:acme/shared#session-delete'
  const peerId = 'gitee:acme/shared#session-other'
  await start.execute({ repo: 'gitee:acme/shared' })
  const state = mod.__test.readState()
  state.watchers[peerId] = {
    ...state.watchers[id],
    id: peerId,
    sessionId: 'session-other',
    enabled: true,
  }
  mod.__test.writeState(state)

  const result = JSON.parse(await stop.execute({ repo: 'acme/shared', delete: true, format: 'json' }))
  assert.equal(result.id, id)
  assert.equal(result.deleted, true)
  const after = mod.__test.readState()
  assert.equal(after.watchers[id], undefined)
  assert.equal(after.watchers[peerId].sessionId, 'session-other')
  assert.equal(after.watchers[peerId].enabled, true)
  assert.equal(after.deleted[peerId], undefined)
})
