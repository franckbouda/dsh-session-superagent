// #132 : un verrou détenu par un processus VIVANT ne doit plus être repris sur l'âge seul.
//
// Avant le correctif, la condition « âge > maxAgeMs » déclarait un verrou périmé même quand son
// propriétaire tournait encore. Or preflight détient le verrou avec timeoutMs = 600000 (10 min)
// alors que maxAgeMs = 5 min : un preflight légitime voyait son verrou repris au bout de 5 min et
// deux contrôles mutaient alors les fixtures en même temps (l'incident 2026-11-05 en miroir).
//
// Le correctif ne reprend un verrou que si : le propriétaire est mort, son pid a été réutilisé
// (identité /proc starttime, prouvable sur Linux), ou c'est un orphelin ancien (#133).
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { acquireGate } from '../scripts/gate-lock.mjs'
import { tempDir } from './fixtures/tmpdir.mjs'

function freshLock() {
  delete process.env.DSH_GATE_LOCK_TOKEN
  return join(tempDir('gate132-'), '.gate-lock')
}

const isLinux = process.platform === 'linux' && existsSync('/proc')

test('#132 : propriétaire VIVANT mais verrou ÂGÉ (≫ maxAgeMs) → GATE_BUSY, jamais repris', () => {
  const lockPath = freshLock()
  mkdirSync(lockPath)
  // pid = processus de test (vivant) ; âge de 30 min, soit 30× maxAgeMs (60 s) ci-dessous.
  writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
    name: 'mutate', pid: process.pid, at: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
    cwd: '/tmp', token: 'x',
  }))
  assert.throws(
    () => acquireGate('mutate', { timeoutMs: 1200, maxAgeMs: 60000, quiet: true, lockPath }),
    (e) => e.code === 'GATE_BUSY',
    "un verrou vivant ne doit PAS être repris sur l'âge, même vieux de 30 min",
  )
})

test('#132 : propriétaire MORT (pid inexistant) → verrou repris et acquis', () => {
  const lockPath = freshLock()
  mkdirSync(lockPath)
  writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
    name: 'mutate', pid: 999999, at: new Date(Date.now() - 3600_000).toISOString(),
    cwd: '/tmp', token: 'x', start: '12345',
  }))
  const release = acquireGate('mutate', { timeoutMs: 3000, quiet: true, lockPath })
  const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'))
  assert.equal(Number(owner.pid), process.pid, "le verrou d'un propriétaire mort doit être repris")
  release()
  assert.ok(!existsSync(lockPath), 'le verrou repris doit être relâché')
})

test('#132 : libération par le propriétaire initial après une longue exécution → verrou supprimé', () => {
  const lockPath = freshLock()
  const release = acquireGate('mutate', { quiet: true, lockPath })
  const ownerPath = join(lockPath, 'owner.json')
  // Simule 30 min d'exécution : on recule l'horodatage du propriétaire (pid inchangé).
  const owner = JSON.parse(readFileSync(ownerPath, 'utf8'))
  owner.at = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  writeFileSync(ownerPath, JSON.stringify(owner))
  assert.ok(existsSync(lockPath), 'le verrou est toujours détenu avant libération')
  release()
  assert.ok(!existsSync(lockPath), "le propriétaire initial peut toujours libérer son verrou, même âgé")
})

test('#132 : pid réutilisé prouvé (identité /proc divergente) → verrou repris', { skip: !isLinux ? 'réutilisation de pid non prouvable hors Linux (/proc absent)' : false }, () => {
  const lockPath = freshLock()
  // Acquérir pour de vrai : owner.json porte le starttime réel du processus.
  acquireGate('mutate', { quiet: true, lockPath })
  const ownerPath = join(lockPath, 'owner.json')
  const owner = JSON.parse(readFileSync(ownerPath, 'utf8'))
  assert.ok(owner.start, 'sur Linux, owner.start est le starttime réel (/proc)')
  // Simuler la réutilisation : même pid (vivant) mais starttime différent → ce n'est plus lui.
  writeFileSync(ownerPath, JSON.stringify({ ...owner, start: owner.start + '-reused' }))
  delete process.env.DSH_GATE_LOCK_TOKEN // pas de réentrance via le token hérité
  const release2 = acquireGate('mutate', { timeoutMs: 3000, quiet: true, lockPath })
  const owner2 = JSON.parse(readFileSync(ownerPath, 'utf8'))
  assert.equal(Number(owner2.pid), process.pid, 'un pid réutilisé prouvé doit voir son verrou repris')
  release2()
})
