import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { migrateState, migratePrWatchers, CURRENT_STATE_SCHEMA } from '../lib/state-migration.js'

test('Un état historique v0 ne reçoit que schemaVersion ; les watchers existants et les champs étendus sont conservés tels quels', () => {
  const legacy = { watchers: { 'a/b#s1': { repo: 'a/b', enabled: true } }, custom: { keep: 1 } }
  const result = migrateState(legacy)
  assert.equal(result.changed, true)
  assert.equal(result.from, 0)
  assert.equal(result.state.schemaVersion, CURRENT_STATE_SCHEMA)
  assert.equal(result.state.custom.keep, 1)
  assert.equal(result.state.watchers['a/b#s1'].repo, 'a/b')
  assert.equal(legacy.schemaVersion, undefined, 'la migration ne doit pas altérer sur place l’objet de l’appelant')
})

test('La version courante n’est pas migrée deux fois ; les versions futures et invalides sont refusées explicitement', () => {
  const current = { schemaVersion: CURRENT_STATE_SCHEMA, watchers: {} }
  const result = migrateState(current)
  assert.equal(result.changed, false)
  assert.equal(result.state, current)
  assert.throws(() => migrateState({ schemaVersion: CURRENT_STATE_SCHEMA + 1 }), /plus récente que la version prise en charge/)
  assert.throws(() => migrateState({ schemaVersion: 'abc' }), /Version du schéma d’état invalide · abc/)
})

test('La version courante complète aussi les champs des watchers (chemin principal après une modification manuelle de watchers.json)', () => {
  const current = {
    schemaVersion: CURRENT_STATE_SCHEMA,
    watchers: {
      'pr:o/r#s1': { repo: 'o/r' },
      'o/r#s2': { repo: 'o/r', kind: 'issue' },
    },
  }
  const result = migrateState(current)
  assert.equal(result.changed, false, 'compléter les champs ne compte pas comme une migration de version')
  assert.equal(result.state.watchers['pr:o/r#s1'].kind, 'pr')
  assert.deepEqual(result.state.watchers['pr:o/r#s1'].seenComments, {})
  assert.equal(result.state.watchers['o/r#s2'].kind, 'issue')
  assert.equal(current.watchers['pr:o/r#s1'].kind, undefined, 'la migration ne doit pas altérer sur place l’objet de l’appelant')
})

const STATE_DIR = tempDir('zhuli-state-migration-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
assertTempStateDir('state-migration.test.mjs')
const { __test } = await import('../lib/index.js?migration=' + Date.now())
const file = join(STATE_DIR, 'watchers.json')

test('readState migre puis normalise d’abord ; writeState écrit le schemaVersion courant sur le disque', () => {
  writeFileSync(file, JSON.stringify({ watchers: { 'a/b#s1': { repo: 'a/b', provider: 'github', enabled: true } } }))
  const state = __test.readState()
  assert.equal(state.schemaVersion, CURRENT_STATE_SCHEMA)
  assert.equal(state.watchers['a/b#s1'].repo, 'a/b')
  __test.writeState(state)
  const disk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(disk.schemaVersion, CURRENT_STATE_SCHEMA)
  assert.equal(disk.watchers['a/b#s1'].repo, 'a/b')
})

test('Quand le fichier principal est d’une version future, on revient à une sauvegarde lisible et on réécrit la sauvegarde migrée dans le fichier principal', () => {
  writeFileSync(file, JSON.stringify({ schemaVersion: 999, watchers: {} }))
  writeFileSync(file + '.bak', JSON.stringify({ watchers: { 'a/b#s1': { repo: 'a/b', provider: 'github', enabled: true } } }))
  const state = __test.readState()
  assert.equal(state.schemaVersion, CURRENT_STATE_SCHEMA)
  assert.equal(state.watchers['a/b#s1'].repo, 'a/b')
  const repaired = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(repaired.schemaVersion, CURRENT_STATE_SCHEMA)
  assert.equal(repaired.watchers['a/b#s1'].repo, 'a/b')
})

test('migratePrWatchers complète kind:issue aux anciens watchers', () => {
  const out = migratePrWatchers({ watchers: { 'o/r#s1': { repo: 'o/r' } } })
  assert.equal(out.watchers['o/r#s1'].kind, 'issue')
})

test('migratePrWatchers complète kind:pr et seenComments aux préfixes pr:', () => {
  const out = migratePrWatchers({ watchers: { 'pr:o/r#s1': { repo: 'o/r' } } })
  assert.equal(out.watchers['pr:o/r#s1'].kind, 'pr')
  assert.deepEqual(out.watchers['pr:o/r#s1'].seenComments, {})
})

test('migratePrWatchers est idempotent', () => {
  const once = migratePrWatchers({ watchers: { 'pr:o/r#s1': { repo: 'o/r', kind: 'pr', seenComments: { 1: 2 } } } })
  const twice = migratePrWatchers(once)
  assert.deepEqual(twice, once)
})

test('migratePrWatchers préserve les champs inconnus', () => {
  const out = migratePrWatchers({ watchers: { 'o/r#s1': { repo: 'o/r', custom: 1 } } })
  assert.equal(out.watchers['o/r#s1'].custom, 1)
})
