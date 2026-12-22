#!/usr/bin/env node
// Processus auxiliaire des tests de verrouillage. Les modes counter et stress
// allongent volontairement la section critique pour révéler les écritures concurrentes.
// Le mode --plant prépare un verrou périmé. Une erreur explicite produit le code 2 et un reçu JSON.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { acquireGateConfigLock, gateLockPath, projectGatePath, writeGateConfig } from '../lib/index.js'

const args = process.argv.slice(2)
const [mode] = args

// Marquer une fenêtre de concurrence réelle.
function sleep(ms) {
  if (!(ms > 0)) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function readCounter(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return Number(parsed && parsed.value) || 0
  } catch {
    return 0
  }
}

function criticalSection(counterPath, logPath, holdMs) {
  const value = readCounter(counterPath)
  sleep(holdMs)
  writeFileSync(counterPath, JSON.stringify({ value: value + 1 }) + '\n', 'utf8')
  // Chaque processus doit observer une valeur distincte du compteur.
  if (logPath) appendFileSync(logPath, value + '\n', 'utf8')
}

// Créer un verrou exclusif dont le processus est terminé et antidater le fichier.
function plantStaleLock(lockPath) {
  let fd
  try {
    fd = openSync(lockPath, 'wx', 0o600)
  } catch {
    return false
  }
  try {
    writeSync(fd, JSON.stringify({
      pid: 999999,
      hostname: hostname(),
      startedAt: new Date(Date.now() - 60000).toISOString(),
      token: 'planted-' + randomUUID(),
    }) + '\n')
  } finally {
    closeSync(fd)
  }
  const old = new Date(Date.now() - 60000)
  try {
    utimesSync(lockPath, old, old)
  } catch {
    // Le processus mort suffit à justifier une reprise.
  }
  return true
}

function rule(id) {
  return {
    id,
    label: 'Règle ' + id,
    type: 'contains',
    value: 'mot interdit-' + id,
    triggers: ['issue.reply'],
    message: 'détecté',
  }
}

function payload(variant, index) {
  if (variant === 'none') {
    return { version: 1, name: 'project', extends: 'none', rules: [rule('none-' + index)] }
  }
  return { version: 1, name: 'project', rules: [rule('plain-' + index)] }
}

if (mode === 'counter') {
  const [, configPath, counterPath, rawIterations] = args
  const iterations = Number(rawIterations)
  mkdirSync(dirname(configPath), { recursive: true })
  for (let index = 0; index < iterations; index += 1) {
    const lock = acquireGateConfigLock(configPath, { timeoutMs: 20000 })
    try {
      criticalSection(counterPath, '', 5)
    } finally {
      lock.release()
    }
  }
  process.stdout.write(JSON.stringify({ ok: true, mode, iterations }) + '\n')
} else if (mode === 'stress') {
  const [, configPath, counterPath, logPath, rawIterations, ...flags] = args
  const iterations = Number(rawIterations)
  const plant = !flags.includes('--no-plant')
  // Le mode --spin attend activement pour accentuer la concurrence.
  const spin = flags.includes('--spin')
  const lockOptions = spin ? { timeoutMs: 30000, sleep: () => {} } : { timeoutMs: 30000 }
  mkdirSync(dirname(configPath), { recursive: true })
  for (let index = 0; index < iterations; index += 1) {
    if (plant) plantStaleLock(configPath)
    const lock = acquireGateConfigLock(configPath, lockOptions)
    try {
      criticalSection(counterPath, logPath, 2)
    } finally {
      lock.release()
    }
  }
  process.stdout.write(JSON.stringify({ ok: true, mode, iterations, plant, spin }) + '\n')
} else if (mode === 'barrier') {
  // Le parent déclenche tous les processus sur un même verrou périmé.
  const [, configPath, counterPath, logPath, rawRounds, rawIndex, controlDir] = args
  const rounds = Number(rawRounds)
  const index = Number(rawIndex)
  let last = 0
  const giveUpAt = Date.now() + 180000
  while (last < rounds && Date.now() < giveUpAt) {
    // Un marqueur exclusif par tour évite toute lecture partielle.
    if (!existsSync(join(controlDir, 'round-' + (last + 1)))) {
      sleep(2)
      continue
    }
    last += 1
    // Rapprocher les tentatives des douze processus.
    const lock = acquireGateConfigLock(configPath, { timeoutMs: 30000, pollMs: 5 })
    try {
      criticalSection(counterPath, logPath, 1)
    } finally {
      lock.release()
    }
    writeFileSync(join(controlDir, 'done-' + last + '-' + index), '1', 'utf8')
  }
  process.stdout.write(JSON.stringify({ ok: last >= rounds, mode, last, rounds, index }) + '\n')
} else if (mode === 'probe-lock') {
  // Le troisième processus signale son acquisition avant de libérer le verrou.
  const [, configPath, markerPath, rawDuration] = args
  const duration = Number(rawDuration)
  try {
    const lock = acquireGateConfigLock(configPath, { timeoutMs: duration, pollMs: 1, sleep: () => {} })
    try {
      writeFileSync(markerPath, JSON.stringify({ entered: lock.isOwner() }) + '\n', 'utf8')
    } finally {
      lock.release()
    }
  } catch (error) {
    writeFileSync(markerPath, JSON.stringify({ entered: false, code: (error && error.code) || null }) + '\n', 'utf8')
  }
  process.stdout.write(JSON.stringify({ ok: true, mode, duration }) + '\n')
} else if (mode === 'write') {
  const [, repo, home, rawIterations, variant, rawLockTimeoutMs, ...flags] = args
  const iterations = Number(rawIterations)
  const lockTimeoutMs = rawLockTimeoutMs === undefined || rawLockTimeoutMs.startsWith('--')
    ? 15000
    : Number(rawLockTimeoutMs)
  const plant = flags.includes('--plant')
  try {
    for (let index = 0; index < iterations; index += 1) {
      if (plant) plantStaleLock(gateLockPath(projectGatePath(repo)))
      writeGateConfig('project', payload(variant, index), { repo, home, env: {}, lockTimeoutMs })
    }
    process.stdout.write(JSON.stringify({ ok: true, mode, variant, iterations, plant }) + '\n')
  } catch (error) {
    process.stdout.write(JSON.stringify({
      ok: false,
      code: (error && error.code) || null,
      message: String((error && error.message) || error),
    }) + '\n')
    process.exitCode = 2
  }
} else {
  process.stderr.write('Mode inconnu : ' + String(mode) + '\n')
  process.exitCode = 2
}
