// Un watcher a déjà été perdu en vrai (dont un de l’utilisateur Betsy20/magpie-Jet-Hub) : quand l’hôte se recharge ou que deux instances alternent,
// une écriture qui **détient un vieux snapshot** écrase entièrement une entrée fraîchement créée par quelqu’un d’autre.
//
// Correction : quand on écrit l’état, on fusionne avec le contenu sur le disque — les entrées présentes sur le disque mais absentes de la mémoire sont conservées ;
// seuls les « id déjà notés dans les tombstones » ont le droit de disparaître (on pose une tombstone à la suppression, pour éviter qu’une écriture tardive la ressuscite).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tempDir } from './fixtures/tmpdir.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const STATE_DIR = tempDir('superagent-merge-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'

const { __test } = await import('../lib/index.js')
const { readState, writeState } = __test

const entry = (repo) => ({ id: repo + '#s', repo, sessionId: 's', intervalSec: 60, enabled: true })

test('Un vieux snapshot en retard n’efface pas un watcher fraîchement créé par quelqu’un d’autre', () => {
  writeState({ watchers: { 'a/one#s': entry('a/one') } })
  const stale = readState()                        // vieux snapshot entre les mains d’une instance
  stale.watchers['a/one#s'].lastError = 'old'

  writeState({ watchers: { 'b/two#s': entry('b/two') } })   // une autre instance vient de créer une entrée
  const merged = writeState(stale)                          // le vieux snapshot réécrit par-dessus

  assert.ok(merged.watchers['a/one#s'], 'la sienne est toujours là')
  assert.ok(merged.watchers['b/two#s'], 'l’entrée fraîchement créée par l’autre doit aussi toujours être là')
})

test('La tombstone laissée par une suppression bloque la résurrection par une écriture tardive', () => {
  writeState({ watchers: { 'c/three#s': entry('c/three'), 'd/four#s': entry('d/four') } })
  const stale = readState()

  // suppression normale de c/three : retirée de watchers, avec pose d’une tombstone
  const deleting = readState()
  delete deleting.watchers['c/three#s']
  deleting.deleted = { 'c/three#s': new Date().toISOString() }
  writeState(deleting)
  assert.equal(readState().watchers['c/three#s'], undefined, 'supprimée')

  // une écriture détenant un vieux snapshot (où c/three est encore présent) ne doit pas le ressusciter
  const merged = writeState(stale)
  assert.equal(merged.watchers['c/three#s'], undefined, 'la tombstone doit bloquer la résurrection')
  assert.ok(merged.watchers['d/four#s'], 'l’entrée non supprimée reste comme avant')

  const onDisk = JSON.parse(readFileSync(join(STATE_DIR, 'watchers.json'), 'utf8'))
  assert.equal(onDisk.watchers['c/three#s'], undefined)
  rmSync(STATE_DIR, { recursive: true, force: true })
})

test('Si le fichier principal est corrompu, on revient à la sauvegarde au lieu de traiter toutes les veilles du client comme un état vide', async () => {
  const dir = tempDir('zhuli-bak-')
  process.env.DSH_SUPERAGENT_STATE = dir
  const mod = await import('../lib/index.js?bak=' + Date.now())
  const { readState, writeState } = mod.__test

  // on écrit d’abord une bonne version : writeState aura ainsi l’occasion de produire un .bak au tour suivant
  writeState({ watchers: { 'a#1': { repo: 'a/b', sessionId: '1', intervalSec: 60 } } })
  // on réécrit, pour que la version fraîchement écrite devienne le .bak
  writeState({ watchers: { 'a#1': { repo: 'a/b', sessionId: '1', intervalSec: 90 } } })
  assert.ok(existsSync(join(dir, 'watchers.json.bak')), 'une sauvegarde doit rester')

  // on corrompt le fichier principal
  writeFileSync(join(dir, 'watchers.json'), '{ ceci ne constitue pas du JSON')
  const recovered = readState()
  assert.ok(recovered.watchers && recovered.watchers['a#1'], 'l’entrée doit être restaurée depuis la sauvegarde : ' + JSON.stringify(recovered).slice(0, 120))
  // après restauration, le fichier principal doit se parser normalement
  const again = JSON.parse(readFileSync(join(dir, 'watchers.json'), 'utf8'))
  assert.ok(again.watchers['a#1'], 'la restauration doit réécrire le bon contenu dans le fichier principal')
  rmSync(dir, { recursive: true, force: true })
})

test('Quand le fichier principal est corrompu, la restauration depuis la sauvegarde fonctionne (la première écriture doit aussi produire une sauvegarde)', async () => {
  const dir = tempDir('zhuli-recover-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?recover=' + Date.now())

  // la première écriture doit déjà laisser un .bak (sinon une seule corruption suffit à tout perdre)
  const state = mod.__test.readState()
  state.watchers['a/b#s'] = { id: 'a/b#s', repo: 'a/b', sessionId: 's', intervalSec: 60, enabled: true }
  mod.__test.writeState(state)
  assert.ok(existsSync(join(dir, 'watchers.json.bak')), 'une sauvegarde doit exister dès la première écriture')

  // on tronque le fichier principal pour simuler une coupure de courant ou une modification manuelle
  writeFileSync(join(dir, 'watchers.json'), '{"watchers": {"a/b#s": {"id"')
  const recovered = mod.__test.readState()
  assert.equal(Object.keys(recovered.watchers).length, 1, 'restauration depuis la sauvegarde : aucune veille ne doit être perdue')
  assert.equal(recovered.watchers['a/b#s'].repo, 'a/b')
})

test('Quand le fichier principal et la sauvegarde sont tous deux corrompus : laisser la preuve et repartir d’un état vide (sans avaler en silence)', async () => {
  const dir = tempDir('zhuli-corrupt-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?corrupt=' + Date.now())
  const state = mod.__test.readState()
  state.watchers['a/b#s'] = { id: 'a/b#s', repo: 'a/b', sessionId: 's', intervalSec: 60, enabled: true }
  mod.__test.writeState(state)

  writeFileSync(join(dir, 'watchers.json'), 'not json')
  writeFileSync(join(dir, 'watchers.json.bak'), 'also not json')
  const empty = mod.__test.readState()
  assert.equal(Object.keys(empty.watchers).length, 0, 'tous corrompus, on repart de vide')
  const files = readdirSync(dir)
  assert.ok(files.some((name) => name.includes('.corrupt-')), 'les fichiers corrompus doivent laisser la preuve : ' + files.join(','))
})

test('Une veille en pause relue ne doit pas traîner d’ancienne erreur (laissée par les anciennes versions au moment de la mise en pause)', async () => {
  const dir = tempDir('zhuli-paused-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?paused=' + Date.now())

  // on écrit directement un état « laissé par une ancienne version » : en pause, mais avec encore une erreur accrochée
  writeFileSync(join(dir, 'watchers.json'), JSON.stringify({
    watchers: {
      'a/b#s1': {
        id: 'a/b#s1', repo: 'a/b', sessionId: 's1', enabled: false,
        lastError: 'JSON invalide dans la réponse du proxy',
        lastErrorAt: '2026-11-03T05:53:57.327Z', consecutiveFailures: 1,
      },
    },
  }, null, 2))

  const state = mod.__test.readState()
  const entry = state.watchers['a/b#s1']
  assert.equal(entry.lastError, null, 'une veille en pause ne doit pas traîner d’ancienne erreur')
  assert.equal(entry.lastErrorAt, null)
  assert.equal(entry.consecutiveFailures, 0)
})
