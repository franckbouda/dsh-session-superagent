// #133 : la récupération d'un verrou de preflight orphelin — répertoire créé (mkdirSync) mais
// owner.json jamais écrit (processus interrompu entre les deux opérations). Sans correctif,
// readOwner renvoie null, l'âge calculé reste 0 → l'orphelin passait pour «initialisation en
// cours» → GATE_BUSY au lieu d'une récupération.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { acquireGate } from '../scripts/gate-lock.mjs'
import { tempDir } from './fixtures/tmpdir.mjs'

function freshLock() {
  delete process.env.DSH_GATE_LOCK_TOKEN
  const dir = tempDir('gate133-')
  return join(dir, '.gate-lock')
}

test('#133 : orphelin ANCIEN (répertoire sans owner.json, mtime reculé) → récupéré, verrou acquis', () => {
  const lockPath = freshLock()
  mkdirSync(lockPath)
  const old = new Date(Date.now() - 120000)
  utimesSync(lockPath, old, old)
  const release = acquireGate('mutate', { timeoutMs: 3000, quiet: true, lockPath })
  assert.equal(typeof release, 'function', 'l orphelin ancien doit être récupéré (verrou acquis)')
  release()
})

test('#133 : répertoire RÉCENT sans owner.json → période de grâce, GATE_BUSY (pas de récupération hâtive)', () => {
  const lockPath = freshLock()
  mkdirSync(lockPath)
  assert.throws(
    () => acquireGate('mutate', { timeoutMs: 1200, maxAgeMs: 60000, quiet: true, lockPath }),
    (e) => e.code === 'GATE_BUSY',
    'un répertoire dans la grâce doit attendre (GATE_BUSY), pas être récupéré',
  )
})

test('#133 : propriétaire VALIDE (owner.json, pid vivant, âge faible) → GATE_BUSY (pas de récupération)', () => {
  const lockPath = freshLock()
  mkdirSync(lockPath)
  writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({ name: 'mutate', pid: process.pid, at: new Date().toISOString(), cwd: '/tmp', token: 'x' }))
  assert.throws(
    () => acquireGate('mutate', { timeoutMs: 1200, quiet: true, lockPath }),
    (e) => e.code === 'GATE_BUSY',
    'un propriétaire vivant doit être respecté (GATE_BUSY)',
  )
})
