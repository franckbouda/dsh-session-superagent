// C1 : verrou d’écriture interprocessus par chemin de configuration et nouvelles tentatives de remplacement atomique (`rename`) sous Windows.
//
// Comportement garanti (docs/任务书-dsh-gate-v4.md, section 2 « Écriture de la configuration du garde-fou ») :
//   - pour un même chemin, séquencer lecture de l’ancien fichier → validation → sauvegarde → écriture temporaire → rename, même entre processus ;
//   - échec ou délai expiré à l’acquisition : **échouer explicitement**, sans écrire ; la reprise d’un verrou périmé exige des preuves d’âge et d’identité ;
//   - sur EPERM / EBUSY, réessayer rename avec temporisation bornée ; en cas d’échec définitif, garder l’original, signaler l’erreur et nettoyer les temporaires ;
//   - préserver le refus par défaut lié à extends (fail-closed) et les comportements existants pour false/'none' et .bak.
//
// Ces tests de concurrence utilisent de **vrais sous-processus** (node:child_process), et non des promesses dans un seul processus :
// seule la concurrence réelle révèle les incréments perdus et les écritures concurrentes qui s’écrasent dans une même couche.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  acquireGateConfigLock,
  gateGuardPath,
  gateLockPath,
  projectGatePath,
  pruneLockArtifacts,
  renameWithRetry,
  writeGateConfig,
} from '../lib/index.js'
import { tempDir, writeJsonFile, writeTextFile } from '../test-support/helpers.mjs'

const WORKER = join(dirname(fileURLToPath(import.meta.url)), '..', 'test-support', 'lock-worker.mjs')

const rule = (id = 'own') => ({
  id,
  label: '自定义 ' + id,
  type: 'contains',
  value: '禁止词-' + id,
  triggers: ['issue.reply'],
  message: '命中',
})

/** Lance un sous-processus réel et recueille stdout, stderr et le code de sortie. */
function runWorker(args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [WORKER, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const timer = setTimeout(() => {
      child.kill()
      rejectPromise(new Error('worker 超时：' + args.join(' ') + '\n' + stderr))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      rejectPromise(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise({ code, stdout, stderr })
    })
  })
}

const leftovers = (dir) => readdirSync(dir).filter((name) => name.includes('.tmp-')).sort()

/** Aucun résidu de verrouillage ne doit subsister : temporaires, verrous, verrous de garde ou fichiers isolés lors de la reprise ou de la libération. */
const lockDebris = (dir) => readdirSync(dir)
  .filter((name) => /\.(tmp-|lock|guard|release-|stale-)/.test(name))
  .sort()

/**
 * Test de charge multiprocessus : `workers` processus exécutent chacun `iterations` fois la séquence suivante :
 * préparer éventuellement un verrou périmé → acquérir le verrou → lire le compteur → 2 ms → écrire le compteur et consigner la valeur lue.
 * Renvoie le compteur, le journal des lectures et la liste des fichiers résiduels.
 */
async function runStress({ workers, iterations, plant }) {
  const dir = tempDir('gate-lock-stress-')
  const configPath = join(dir, '.superagent', 'gates.json')
  const counterPath = join(dir, 'counter.json')
  const logPath = join(dir, 'reads.log')
  mkdirSync(dirname(configPath), { recursive: true })
  writeJsonFile(counterPath, { value: 0 })
  writeFileSync(logPath, '', 'utf8')

  const results = await Promise.all(Array.from({ length: workers }, () => runWorker([
    'stress', configPath, counterPath, logPath, String(iterations), plant ? '--plant' : '--no-plant',
  ])))
  results.forEach((result, index) => {
    assert.equal(result.code, 0, 'Processus de travail ' + (index + 1) + ' en échec : ' + result.stdout + result.stderr)
  })
  return {
    dir,
    expected: workers * iterations,
    counter: JSON.parse(readFileSync(counterPath, 'utf8')).value,
    reads: readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map(Number),
    debris: lockDebris(join(dir, '.superagent')),
  }
}

const sleepMs = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

async function waitUntil(predicate, { timeoutMs = 120000, label = '条件' } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await sleepMs(2)
  }
  throw new Error('等待超时：' + label)
}

/** Crée un verrou périmé de façon atomique (PID inactif, mtime vieux de 60 s) : création avec O_EXCL, écriture du contenu, puis antidatage de mtime. */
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
  utimesSync(lockPath, old, old)
  return true
}

const countDone = (controlDir, round) => readdirSync(controlDir)
  .filter((name) => name.startsWith('done-' + round + '-')).length

/**
 * Scénario Q1 : 12 processus d’écriture sont prêts ; à chaque tour, le processus parent crée un verrou périmé **avant** de publier le numéro du tour.
 * Ils démarrent ensemble : la reprise du même verrou est réellement disputée à chacun des `rounds` tours.
 */
async function runBarrierStress({ workers, rounds }) {
  const dir = tempDir('gate-lock-barrier-')
  const configPath = join(dir, '.superagent', 'gates.json')
  const counterPath = join(dir, 'counter.json')
  const logPath = join(dir, 'reads.log')
  const controlDir = join(dir, 'control')
  mkdirSync(dirname(configPath), { recursive: true })
  mkdirSync(controlDir, { recursive: true })
  writeJsonFile(counterPath, { value: 0 })
  writeFileSync(logPath, '', 'utf8')
  const lockPath = gateLockPath(configPath)

  const children = Array.from({ length: workers }, (_, index) => runWorker([
    'barrier', configPath, counterPath, logPath, String(rounds), String(index), controlDir,
  ]))

  for (let round = 1; round <= rounds; round += 1) {
    // Chaque processus écrit un marqueur `done-<round>-<index>` par tour ; attendre les 12 marqueurs avant de lancer le tour suivant.
    await waitUntil(
      () => round === 1 || countDone(controlDir, round - 1) >= workers,
      { label: '第 ' + (round - 1) + ' 轮写完' },
    )
    // Attendre que tous aient libéré le verrou au tour précédent : la création atomique ne doit jamais écraser un verrou existant.
    await waitUntil(() => plantStaleLock(lockPath), { label: '第 ' + round + ' 轮种 stale 锁' })
    // Un fichier marqueur distinct par tour est créé sans écrasement ; les 12 processus peuvent le lire en même temps sans conflit.
    writeFileSync(join(controlDir, 'round-' + round), '1', 'utf8')
  }
  await waitUntil(() => countDone(controlDir, rounds) >= workers, { label: '最后一轮写完' })

  const results = await Promise.all(children)
  results.forEach((result, index) => {
    assert.equal(result.code, 0, 'Processus d’écriture ' + (index + 1) + ' en échec : ' + result.stdout + result.stderr)
  })
  return {
    dir,
    expected: workers * rounds,
    counter: JSON.parse(readFileSync(counterPath, 'utf8')).value,
    reads: readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map(Number),
    debris: lockDebris(join(dir, '.superagent')),
  }
}

/** L’erreur doit porter un code stable, indiquer le chemin du verrou ou de la configuration et fournir une preuve d’identité du détenteur. */
function assertLockError(fn, { code, lockPath, ownerPid }) {
  assert.throws(fn, (error) => {
    const message = String((error && error.message) || error)
    assert.equal(error.code, code, 'Le code d’erreur doit être stable ; message reçu : ' + message)
    assert.ok(message.includes(lockPath), 'L’erreur doit indiquer le chemin du fichier de verrou ; message reçu : ' + message)
    if (ownerPid !== undefined) {
      assert.equal(error.owner && error.owner.pid, ownerPid, 'L’erreur doit fournir une preuve d’identité du détenteur')
      assert.ok(message.includes('pid=' + ownerPid), 'L’erreur doit indiquer le PID du détenteur ; message reçu : ' + message)
    }
    assert.match(message, /未在无锁状态下写入/)
    return true
  })
}

// ── Concurrence multiprocessus réelle : exclusion mutuelle ───────────────────

test('Entre processus, le verrou d’un même chemin sérialise lecture, modification et écriture sans perdre d’incrément', async () => {
  const dir = tempDir('gate-lock-counter-')
  const configPath = join(dir, '.superagent', 'gates.json')
  const counterPath = join(dir, 'counter.json')
  writeJsonFile(counterPath, { value: 0 })
  const iterations = 15

  const [first, second] = await Promise.all([
    runWorker(['counter', configPath, counterPath, String(iterations)]),
    runWorker(['counter', configPath, counterPath, String(iterations)]),
  ])

  assert.equal(first.code, 0, 'Processus de travail 1 en échec : ' + first.stderr)
  assert.equal(second.code, 0, 'Processus de travail 2 en échec : ' + second.stderr)
  assert.equal(
    JSON.parse(readFileSync(counterPath, 'utf8')).value,
    iterations * 2,
    'Chacun des deux processus effectue ' + iterations + ' cycles « lecture → 5 ms → écriture » : un incrément perdu indique un défaut de sérialisation',
  )
  assert.equal(existsSync(gateLockPath(configPath)), false, 'Le verrou doit être libéré après usage')
})

test('Écritures concurrentes dans une même couche : extends:"none" est préservé sous verrou et le JSON reste valide', async () => {
  const repo = tempDir('gate-lock-ext-')
  const path = projectGatePath(repo)
  const iterations = 25

  const [none, plain] = await Promise.all([
    runWorker(['write', repo, tempDir('gate-home-'), String(iterations), 'none']),
    runWorker(['write', repo, tempDir('gate-home-'), String(iterations), 'plain']),
  ])

  assert.equal(none.code, 0, 'Échec du processus d’écriture avec extends : ' + none.stderr)
  assert.equal(plain.code, 0, 'Échec du processus d’écriture ordinaire : ' + plain.stderr)
  const written = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(
    written.extends,
    'none',
    'Une fois "none" écrit, le processus suivant doit le lire sous verrou et le conserver tel quel ; sinon le remplacement devient une fusion',
  )
  assert.equal(written.rules.length, 1, 'Réécriture de la couche entière : le fichier final ne doit contenir que la règle du dernier processus d’écriture')
  assert.deepEqual(leftovers(join(repo, '.superagent')), [], 'Aucun fichier temporaire ne doit subsister')
  assert.equal(existsSync(gateLockPath(path)), false, 'Les deux processus doivent libérer le verrou')
})

// ── C2 : reprise concurrente d’un verrou périmé (Q1 medium) ───────────────────

test('Sous charge, 12 processus se disputent un verrou périmé sans chevauchement en section critique ni perte d’incrément ni lecture en double', async () => {
  const result = await runStress({ workers: 12, iterations: 6, plant: true })
  assert.equal(
    result.counter,
    result.expected,
    'Deux processus simultanés en section critique font perdre un incrément ; attendu : ' + result.expected + ', obtenu : ' + result.counter,
  )
  assert.equal(result.reads.length, result.expected, 'Chaque passage en section critique doit consigner une lecture')
  assert.equal(
    new Set(result.reads).size,
    result.expected,
    'DUP_READS : des valeurs lues en double révèlent deux processus à la fois en section critique (lectures : ' + result.reads.join(',') + ')',
  )
  assert.deepEqual(result.debris, [], 'La reprise et la libération ne doivent laisser aucun .lock / .guard / .tmp- / .release- / .stale-')
})

test('Témoin positif : sans verrou périmé, le verrou de garde laisse les 12 processus d’écriture se relayer sans perdre d’incrément', async () => {
  const result = await runStress({ workers: 12, iterations: 4, plant: false })
  assert.equal(result.counter, result.expected, 'La sérialisation est requise même sans verrou périmé ; attendu : ' + result.expected + ', obtenu : ' + result.counter)
  assert.equal(new Set(result.reads).size, result.expected, 'Aucun DUP_READS non plus dans le cas témoin')
  assert.deepEqual(result.debris, [], 'Aucun fichier résiduel non plus dans le cas témoin')
})

test('Scénario Q1 : 12 processus d’écriture se disputent le même verrou périmé pendant 10 tours sans chevauchement en section critique', async () => {
  const result = await runBarrierStress({ workers: 12, rounds: 10 })
  assert.equal(
    result.counter,
    result.expected,
    'Deux processus simultanés en section critique font perdre un incrément ; attendu : ' + result.expected + ', obtenu : ' + result.counter,
  )
  assert.equal(result.reads.length, result.expected, 'Chaque processus doit consigner une lecture par tour')
  assert.equal(
    new Set(result.reads).size,
    result.expected,
    'DUP_READS : des valeurs lues en double révèlent deux processus à la fois en section critique',
  )
  assert.deepEqual(result.debris, [], 'La reprise et la libération ne doivent laisser aucun .lock / .guard / .tmp- / .release- / .stale-')
})

// ── Verrou indisponible : échec explicite, aucune écriture sans verrou ─────────
test('Entre processus, un verrou occupé entraîne un échec explicite à l’expiration du délai sans modifier le disque', async () => {
  const repo = tempDir('gate-lock-timeout-')
  const path = projectGatePath(repo)
  writeJsonFile(path, { version: 1, name: 'project', extends: 'none', rules: [rule('before')] })
  const before = readFileSync(path, 'utf8')
  const lockPath = gateLockPath(path)

  const lock = acquireGateConfigLock(path, { timeoutMs: 5000 })
  try {
    const result = await runWorker(['write', repo, tempDir('gate-home-'), '1', 'plain', '200'])
    assert.equal(result.code, 2, 'Le sous-processus doit échouer explicitement ; stdout : ' + result.stdout + ' stderr : ' + result.stderr)
    const payload = JSON.parse(result.stdout)
    assert.equal(payload.ok, false)
    assert.equal(payload.code, 'gate_lock_timeout')
    assert.ok(payload.message.includes(lockPath), 'L’erreur doit indiquer le chemin du verrou ; message reçu : ' + payload.message)
    assert.ok(payload.message.includes('pid=' + process.pid), 'L’erreur doit fournir une preuve d’identité du détenteur ; message reçu : ' + payload.message)
    assert.match(payload.message, /未在无锁状态下写入/)
  } finally {
    lock.release()
  }

  assert.equal(readFileSync(path, 'utf8'), before, 'Aucune écriture sur disque sans acquisition du verrou')
  assert.equal(existsSync(path + '.bak'), false, 'Une écriture refusée ne doit pas créer de fichier .bak')
  assert.deepEqual(leftovers(join(repo, '.superagent')), [], 'Aucun fichier temporaire ne doit subsister')
  assert.equal(existsSync(lockPath), false, 'Le fichier de verrou doit disparaître à la libération')
})

test('L’attente d’un verrou actif sous le seuil d’âge échoue au terme du délai sans le reprendre ni le supprimer', () => {
  const repo = tempDir('gate-lock-live-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  const token = 'live-token-' + process.pid
  writeTextFile(lockPath, JSON.stringify({
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
    token,
  }) + '\n')
  const before = readFileSync(lockPath, 'utf8')

  assertLockError(
    () => writeGateConfig('project', { version: 1, name: 'project', rules: [rule('blocked')] }, {
      repo,
      home: tempDir('gate-home-'),
      env: {},
      lockTimeoutMs: 80,
      lockPollMs: 10,
    }),
    { code: 'gate_lock_timeout', lockPath, ownerPid: process.pid },
  )

  assert.equal(existsSync(path), false, 'La configuration ne doit pas être créée sans acquisition du verrou')
  assert.equal(readFileSync(lockPath, 'utf8'), before, 'Un verrou actif sous le seuil d’âge doit être conservé à l’identique')
  writeTextFile(lockPath, '') // Nettoyage : permet à tempDir de retirer le fichier à la sortie.
})

// ── Verrou périmé : preuves d’âge et d’identité du détenteur ──────────────────

test('Verrou périmé : si le processus détenteur est terminé, la reprise est immédiate et consigne son identité', () => {
  const repo = tempDir('gate-lock-stale-dead-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  const deadPid = 999999
  assert.throws(() => process.kill(deadPid, 0), /ESRCH/, 'Précondition : aucun processus ne doit avoir ce PID')
  writeTextFile(lockPath, JSON.stringify({
    pid: deadPid,
    hostname: hostname(),
    startedAt: new Date(Date.now() - 2000).toISOString(),
    token: 'dead-token',
  }) + '\n')

  const saved = writeGateConfig('project', { version: 1, name: 'project', rules: [rule('after-dead')] }, {
    repo,
    home: tempDir('gate-home-'),
    env: {},
  })

  assert.equal(saved.lock.broken.length, 1, 'Le verrou orphelin doit être détecté et consigné une seule fois')
  const [evidence] = saved.lock.broken
  assert.equal(evidence.reason, 'owner_dead')
  assert.equal(evidence.owner.pid, deadPid, 'La preuve doit inclure le PID du détenteur')
  assert.equal(evidence.owner.token, 'dead-token')
  assert.ok(evidence.ageMs >= 0, 'La preuve doit inclure l’âge du verrou')
  assert.equal(evidence.path, lockPath)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).rules.map((item) => item.id), ['after-dead'])
  assert.equal(existsSync(lockPath), false, 'Le verrou doit être libéré après la reprise')
})

test('Verrou périmé : au-delà du seuil d’âge, la reprise consigne l’âge même si le détenteur est toujours actif', () => {
  const repo = tempDir('gate-lock-stale-age-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  writeTextFile(lockPath, JSON.stringify({
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date(Date.now() - 60000).toISOString(),
    token: 'old-token',
  }) + '\n')
  const old = new Date(Date.now() - 60000)
  utimesSync(lockPath, old, old)

  const saved = writeGateConfig('project', { version: 1, name: 'project', rules: [rule('after-age')] }, {
    repo,
    home: tempDir('gate-home-'),
    env: {},
    lockStaleMs: 30000,
  })

  assert.equal(saved.lock.broken.length, 1, 'Le verrou ayant dépassé le seuil d’âge doit être détecté et consigné')
  const [evidence] = saved.lock.broken
  assert.equal(evidence.reason, 'age')
  assert.ok(evidence.ageMs >= 30000, 'L’âge consigné doit atteindre le seuil ; âge obtenu : ' + evidence.ageMs)
  assert.equal(evidence.owner.pid, process.pid)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).rules.map((item) => item.id), ['after-age'])
  assert.equal(existsSync(lockPath), false, 'Le verrou doit être libéré après la reprise')
})

// ── C2 : reprise exclusive, libération sûre et verrou de garde ────────────────

test('La reprise d’un verrou de garde orphelin permet l’écriture sans laisser de .guard', () => {
  const repo = tempDir('gate-lock-guard-stale-')
  const path = projectGatePath(repo)
  const lockPath = gateLockPath(path)
  mkdirSync(dirname(path), { recursive: true })
  const guardPath = lockPath + '.guard'
  const deadPid = 999999
  assert.throws(() => process.kill(deadPid, 0), /ESRCH/, 'Précondition : aucun processus ne doit avoir ce PID')
  writeTextFile(guardPath, JSON.stringify({
    pid: deadPid,
    hostname: hostname(),
    startedAt: new Date(Date.now() - 2000).toISOString(),
    token: 'dead-guard',
  }) + '\n')

  const saved = writeGateConfig('project', { version: 1, name: 'project', rules: [rule('after-guard')] }, {
    repo,
    home: tempDir('gate-home-'),
    env: {},
  })

  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).rules.map((item) => item.id), ['after-guard'])
  assert.equal(saved.lock.broken.length, 0, 'La reprise du verrou de garde ne compte pas comme reprise du verrou de configuration ; seule celle-ci est consignée')
  assert.equal(existsSync(guardPath), false, 'Le verrou de garde doit disparaître après usage ou reprise')
  assert.equal(existsSync(lockPath), false, 'Le verrou de configuration doit aussi être libéré')
})

test('Au-delà du seuil d’âge, le verrou de garde est repris même si son détenteur est actif ; l’écriture ne laisse pas de .guard', () => {
  const repo = tempDir('gate-lock-guard-age-')
  const path = projectGatePath(repo)
  const lockPath = gateLockPath(path)
  mkdirSync(dirname(path), { recursive: true })
  const guardPath = gateGuardPath(path)
  writeTextFile(guardPath, JSON.stringify({
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date(Date.now() - 60000).toISOString(),
    token: 'old-guard',
  }) + '\n')
  const old = new Date(Date.now() - 60000)
  utimesSync(guardPath, old, old)

  const saved = writeGateConfig('project', { version: 1, name: 'project', rules: [rule('after-guard-age')] }, {
    repo,
    home: tempDir('gate-home-'),
    env: {},
    lockGuardStaleMs: 5000,
  })

  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).rules.map((item) => item.id), ['after-guard-age'])
  assert.equal(saved.lock.broken.length, 0, 'La reprise du verrou de garde ne compte pas comme reprise du verrou de configuration')
  assert.equal(existsSync(guardPath), false, 'Le verrou de garde périmé doit être repris puis libéré')
  assert.equal(existsSync(lockPath), false, 'Le verrou de configuration doit aussi être libéré')
})

test('release laisse intact le verrou d’un tiers si le token a changé et renvoie false', () => {
  const repo = tempDir('gate-lock-release-toctou-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  const lock = acquireGateConfigLock(path, { timeoutMs: 2000 })
  assert.equal(lock.isOwner(), true, 'Précondition : le processus doit être détenteur du verrou qu’il vient d’acquérir')

  // Simule la reprise de notre verrou déclaré périmé : le disque contient désormais celui d’un autre détenteur.
  writeTextFile(lockPath, JSON.stringify({
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
    token: 'foreign-token',
  }) + '\n')

  assert.equal(lock.release(), false, 'La libération d’un verrou tiers ne doit pas être annoncée comme réussie')
  assert.ok(existsSync(lockPath), 'Le verrou tiers doit rester en place sans être supprimé')
  assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).token, 'foreign-token', 'Le contenu du verrou doit aussi rester inchangé')
  assert.deepEqual(lockDebris(join(repo, '.superagent')), ['gates.json.lock'], 'Seul le verrou tiers doit subsister, sans fichier mis à l’écart')
})

test('isOwner et assertOwner détectent immédiatement un verrou remplacé et empêchent d’écrire sous un verrou tiers', () => {
  const repo = tempDir('gate-lock-owner-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  const lock = acquireGateConfigLock(path, { timeoutMs: 2000 })
  assert.equal(lock.isOwner(), true)

  writeTextFile(lockPath, JSON.stringify({
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
    token: 'stolen-token',
  }) + '\n')

  assert.equal(lock.isOwner(), false, 'Le verrou sur disque appartient désormais à un autre détenteur')
  assert.throws(
    () => lock.assertOwner(),
    (error) => {
      assert.equal(error.code, 'gate_lock_lost', 'Le code d’erreur doit être stable')
      assert.match(error.message, /写锁已不在自己手里/)
      assert.ok(error.message.includes(lockPath))
      return true
    },
  )
  lock.release()
  assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).token, 'stolen-token', 'release ne doit pas supprimer le verrou d’un tiers')
})

// ── C3 : release ne doit ni déplacer ni libérer le nouveau verrou d’un tiers (Q1R release-window) ──

test('Quand A reprend après sa suspension et tente de libérer le verrou repris par B, aucun tiers ne peut entrer en section critique', async () => {
  const repo = tempDir('gate-release-window-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  const probes = Array.from({ length: 6 }, (_, index) => join(repo, 'c' + (index + 1) + '.json'))

  // A, l’ancien détenteur, est suspendu après l’acquisition ; le verrou dépasse rapidement staleMs.
  const lockA = acquireGateConfigLock(path, { timeoutMs: 2000 })
  assert.equal(lockA.isOwner(), true)
  await sleepMs(150) // Délai simulant la suspension de A : le verrou devient périmé (staleMs=60 lors de la reprise).

  // B, vu comme un autre processus d’écriture, reprend le verrou périmé et en devient le détenteur.
  const lockB = acquireGateConfigLock(path, { timeoutMs: 2000, staleMs: 60, pollMs: 5 })
  assert.equal(lockB.isOwner(), true, 'Précondition : B doit avoir réussi la reprise')
  assert.equal(lockA.isOwner(), false, 'Précondition : A ne doit plus détenir le verrou')
  assert.ok(readFileSync(lockPath, 'utf8').includes(lockB.token), 'Précondition : le verrou sur disque doit être celui de B')

  // Un JSON valide mais volumineux rend observable la fenêtre de concurrence couverte par Q1R.
  // L’ancienne implémentation déplaçait lockPath avant de lire et d’analyser le fichier pour décider de sa restitution.
  // Quel que soit le temps de vérification, le verrou de B doit empêcher tout autre processus d’entrer en section critique.
  const padded = {
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
    token: lockB.token,
    configPath: path,
    padding: 'x'.repeat(2 * 1024 * 1024),
  }
  writeFileSync(lockPath, JSON.stringify(padded) + '\n', 'utf8')
  assert.ok(readFileSync(lockPath, 'utf8').includes(lockB.token), 'Précondition : le verrou doit rester celui de B après ajout du remplissage')

  // C1/C2/C3 : les autres processus attendent pendant la tentative de libération par A, sans reprendre le verrou récent de B (staleMs par défaut).
  const children = probes.map((marker) => runWorker(['probe-lock', path, marker, '900']))
  await sleepMs(50)

  // A reprend et tente de libérer le verrou : le cas de régression vérifie que le verrou de B ne disparaît pas, même temporairement.
  assert.equal(lockA.release(), false, 'A ne détient plus le verrou ; release doit renvoyer false')
  assert.equal(lockB.isOwner(), true, 'Après l’appel à release par A, le verrou de B doit rester en place')

  const results = await Promise.all(children)
  results.forEach((result) => assert.equal(result.code, 0, 'Échec de la sonde : ' + result.stderr))
  for (const marker of probes) {
    const observed = JSON.parse(readFileSync(marker, 'utf8'))
    assert.equal(observed.entered, false, 'Aucun autre processus ne doit entrer en section critique tant que B détient le verrou, même pendant release ; marqueur : ' + marker)
  }
  assert.equal(lockB.isOwner(), true, 'B doit conserver le verrou pendant toute la fenêtre observée')
  assert.equal(lockB.release(), true)
  assert.equal(existsSync(lockPath), false, 'Le fichier de verrou doit disparaître après sa libération par B')
  assert.deepEqual(lockDebris(join(repo, '.superagent')), [], 'Aucun fichier mis à l’écart (.release- / .stale-, etc.) ne doit subsister')
})

test('release laisse le fichier de verrou intact si le verrou de garde ne peut pas être acquis', () => {
  const repo = tempDir('gate-release-guard-busy-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  const guardPath = gateGuardPath(path)
  const lock = acquireGateConfigLock(path, { timeoutMs: 300, pollMs: 20 })
  assert.equal(lock.isOwner(), true)

  // Le scénario utilise un verrou de garde actif et récent, avec notre PID : release ne doit pas entrer dans la section protégée.
  writeTextFile(guardPath, JSON.stringify({
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
    token: 'blocked-guard',
  }) + '\n')

  assert.equal(lock.release(), false, 'Sans le verrou de garde, le verrou ne doit pas être supprimé')
  assert.equal(lock.isOwner(), true, 'Une libération qui échoue doit laisser le verrou intact')

  // Une fois le verrou de garde retiré, la libération doit réussir normalement.
  unlinkSync(guardPath)
  assert.equal(lock.release(), true)
  assert.equal(existsSync(lockPath), false)
  assert.equal(existsSync(guardPath), false)
})

// ── rename sous Windows : temporisation bornée sur EPERM / EBUSY ──────────────

test('rename réessaie avec une temporisation bornée après EPERM puis EBUSY et réussit au troisième essai', () => {
  const dir = tempDir('gate-rename-retry-')
  const tmp = join(dir, 'gates.json.tmp-1')
  const target = join(dir, 'gates.json')
  writeTextFile(tmp, '{"ok":true}\n')
  const calls = []
  const rename = (from, to) => {
    calls.push({ from, to })
    if (calls.length < 3) {
      const error = new Error((calls.length === 1 ? 'EPERM' : 'EBUSY') + ': mock 占用')
      error.code = calls.length === 1 ? 'EPERM' : 'EBUSY'
      throw error
    }
    return renameSync(from, to)
  }

  const result = renameWithRetry(tmp, target, { rename, backoffMs: 1 })
  assert.equal(result.attempts, 3, 'Après les échecs EPERM et EBUSY, le troisième essai doit réussir')
  assert.equal(calls.length, 3)
  assert.equal(readFileSync(target, 'utf8'), '{"ok":true}\n')
  assert.equal(existsSync(tmp), false, 'En cas de succès, le fichier temporaire est devenu le fichier cible')
})

test('rename échoue immédiatement avec EACCES, sans nouvelle tentative ni attente inutile', () => {
  const dir = tempDir('gate-rename-fatal-')
  const tmp = join(dir, 'gates.json.tmp-2')
  writeTextFile(tmp, '{}\n')
  let calls = 0
  const rename = () => {
    calls += 1
    const error = new Error('EACCES: denied')
    error.code = 'EACCES'
    throw error
  }
  assert.throws(
    () => renameWithRetry(tmp, join(dir, 'gates.json'), { rename, backoffMs: 1 }),
    (error) => {
      assert.equal(error.code, 'EACCES')
      assert.match(error.message, /无法原子替换/)
      assert.equal(error.attempts, 1)
      return true
    },
  )
  assert.equal(calls, 1, 'Seuls EPERM et EBUSY justifient un nouvel essai')
})

test('Après le dernier échec de rename, le fichier d’origine est intact, les temporaires sont supprimés et le verrou est libéré ; l’erreur précise le chemin et le nombre d’essais', () => {
  const repo = tempDir('gate-rename-exhaust-')
  const path = projectGatePath(repo)
  const lockPath = gateLockPath(path)
  writeJsonFile(path, { version: 1, name: 'project', extends: 'none', rules: [rule('keep')] })
  const before = readFileSync(path, 'utf8')
  let calls = 0
  const rename = () => {
    calls += 1
    const error = new Error('EPERM: 目标文件被占用')
    error.code = 'EPERM'
    throw error
  }

  assert.throws(
    () => writeGateConfig('project', { version: 1, name: 'project', rules: [rule('lost')] }, {
      repo,
      home: tempDir('gate-home-'),
      env: {},
      rename,
      renameAttempts: 3,
      renameBackoffMs: 1,
    }),
    (error) => {
      assert.equal(error.code, 'EPERM', 'Le code d’erreur initial doit rester identifiable')
      assert.match(error.message, /无法原子替换/)
      assert.ok(error.message.includes(path), 'L’erreur doit indiquer le chemin de la configuration ; message reçu : ' + error.message)
      assert.equal(error.attempts, 3, 'L’erreur doit indiquer le nombre de tentatives')
      return true
    },
  )

  assert.equal(calls, 3, 'EPERM doit donner lieu à des tentatives jusqu’à la limite')
  assert.equal(readFileSync(path, 'utf8'), before, 'Un échec définitif doit laisser le fichier d’origine intact')
  assert.deepEqual(leftovers(join(repo, '.superagent')), [], 'Un échec définitif doit entraîner le nettoyage des fichiers temporaires')
  assert.equal(existsSync(lockPath), false, 'Le verrou doit aussi être libéré en cas d’échec')
})

// ── Windows : création concurrente d’un verrou, EPERM / EBUSY plutôt que EEXIST ──

test('Windows : lors d’une création concurrente du verrou, EPERM et EBUSY entraînent une attente plutôt qu’un échec immédiat', () => {
  const repo = tempDir('gate-lock-eperm-create-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  const codes = ['EPERM', 'EBUSY']
  let calls = 0
  const open = (file, flags, mode) => {
    calls += 1
    if (calls <= codes.length) {
      const error = new Error(codes[calls - 1] + '：并发创建同一个锁文件')
      error.code = codes[calls - 1]
      throw error
    }
    return openSync(file, flags, mode)
  }

  const lock = acquireGateConfigLock(path, { open, sleep: () => {} })
  try {
    // Le même open sert au verrou de garde. Après EPERM puis EBUSY, le verrou de garde est créé, puis celui de configuration.
    assert.ok(calls >= 3, 'EPERM et EBUSY doivent être traités comme de la contention et donner lieu à une nouvelle tentative ; appels à open : ' + calls)
    assert.ok(existsSync(lockPath), 'Le verrou doit finir par être acquis')
    assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).pid, process.pid)
    assert.equal(existsSync(gateGuardPath(path)), false, 'Le verrou de garde doit déjà être libéré')
  } finally {
    lock.release()
  }
  assert.equal(existsSync(lockPath), false, 'Le fichier de verrou doit disparaître à la libération')
})

test('Si le verrou ne peut pas être créé (lecture seule / permissions), l’erreur de création est signalée plutôt qu’un délai expiré', () => {
  const repo = tempDir('gate-lock-create-fail-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  let calls = 0
  const open = () => {
    calls += 1
    const error = new Error('EPERM: 目录只读')
    error.code = 'EPERM'
    throw error
  }

  assert.throws(
    () => acquireGateConfigLock(path, { open, timeoutMs: 0, sleep: () => {} }),
    (error) => {
      assert.equal(error.code, 'EPERM', 'Le code d’erreur initial doit être conservé, sans le remplacer par gate_lock_timeout')
      assert.match(error.message, /无法创建门禁配置写锁/)
      assert.match(error.message, /未在无锁状态下写入/)
      return true
    },
  )
  assert.equal(calls, 1, 'Avec timeout=0, une seule tentative doit être effectuée')
  assert.equal(existsSync(gateLockPath(path)), false, 'Un échec de création ne doit laisser aucun fichier de verrou')
})

// ── Non-régression : le verrouillage ne change pas le comportement du champ extends ni de la sauvegarde .bak ──

test('writeGateConfig libère le verrou après écriture et préserve le comportement de la sauvegarde .bak et du champ extends', () => {
  const repo = tempDir('gate-lock-regress-')
  const path = projectGatePath(repo)
  writeJsonFile(path, { version: 1, name: 'project', extends: 'none', rules: [rule('old')] })

  const saved = writeGateConfig('project', { version: 1, name: 'project', rules: [rule('fresh')] }, {
    repo,
    home: tempDir('gate-home-'),
    env: {},
  })

  assert.equal(saved.config.extends, 'none', 'Sans champ extends dans les arguments, conserver "none" présent sur disque')
  assert.equal(saved.lock.path, gateLockPath(path), 'La valeur de retour doit indiquer le chemin du verrou utilisé')
  assert.deepEqual(saved.lock.broken, [], 'Sans verrou périmé, les preuves de reprise doivent former un tableau vide')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).extends, 'none')
  assert.ok(readFileSync(path + '.bak', 'utf8').includes('old'), 'Le fichier .bak doit contenir le texte exact d’avant l’écriture')
  assert.deepEqual(lockDebris(join(repo, '.superagent')), [], 'Aucun verrou, verrou de garde ni fichier temporaire ne doit subsister')
  assert.equal(existsSync(gateLockPath(path)), false, 'Le verrou doit être libéré dans finally')
})

test('Deux processus écrivant dans une même couche préservent extends:"none" malgré la contention lors de la reprise du verrou périmé', async () => {
  const repo = tempDir('gate-lock-ext-stale-')
  const path = projectGatePath(repo)
  const iterations = 12
  const [none, plain] = await Promise.all([
    runWorker(['write', repo, tempDir('gate-home-'), String(iterations), 'none', '15000', '--plant']),
    runWorker(['write', repo, tempDir('gate-home-'), String(iterations), 'plain', '15000', '--plant']),
  ])
  assert.equal(none.code, 0, 'Échec du processus d’écriture avec extends : ' + none.stdout + none.stderr)
  assert.equal(plain.code, 0, 'Échec du processus d’écriture ordinaire : ' + plain.stdout + plain.stderr)
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).extends, 'none', 'La reprise d’un verrou périmé ne doit pas faire perdre "none"')
  assert.deepEqual(lockDebris(join(repo, '.superagent')), [], 'Aucun fichier .lock / .guard / .tmp- ne doit subsister')
})

test('writeGateConfig libère aussi le verrou dans finally si la base partagée via extends est refusée', () => {
  const repo = tempDir('gate-lock-reject-')
  const path = projectGatePath(repo)
  writeJsonFile(join(repo, '.superagent', 'shared.json'), { version: 1, rules: [rule('shared')] })
  writeJsonFile(path, { version: 1, name: 'project', extends: './shared.json', rules: [rule('own')] })

  assert.throws(
    () => writeGateConfig('project', { version: 1, name: 'project', rules: [rule('next')] }, {
      repo,
      home: tempDir('gate-home-'),
      env: {},
    }),
    (error) => {
      assert.equal(error.code, 'extends_not_preservable')
      return true
    },
  )
  assert.equal(existsSync(gateLockPath(path)), false, 'Le verrou doit aussi être libéré si une exception est levée')
  assert.deepEqual(leftovers(join(repo, '.superagent')), [])
})

// ── v5 C1 : traces de verrou (.stale-* / .release-*) et anciens verrous sans token ──
//
// Comportement garanti (docs/任务书-dsh-gate-v5.md, section 2) :
//   - les fichiers mis à l’écart ne servent que de preuves : les supprimer si l’opération réussit ; en cas d’échec, limiter les traces conservées ;
//   - identifier les anciens verrous par leur token s’il existe, sinon comparer leur contenu original octet par octet ;
//     sans contenu lisible, impossible d’établir l’identité : refuser par défaut (fail closed), sans déplacement ni suppression ;
//   - un échec d’analyse n’autorise pas la suppression : la reprise exige un seuil d’âge dépassé ou un détenteur terminé, puis une vérification d’identité.

/** Fichiers mis à l’écart dans le répertoire du verrou : reprise (`.stale-*`) et ancienne libération (`.release-*`). */
const artifactNames = (dir) => readdirSync(dir).filter((name) => /\.(stale|release)-/.test(name)).sort()

test('v5 C1 : un ancien verrou sans token dont le détenteur est actif reste intact et l’attente échoue explicitement au terme du délai', () => {
  const repo = tempDir('gate-lock-legacy-live-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  const payload = JSON.stringify({
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
    legacy: true, // Ancien verrou : pas de token.
  }) + '\n'
  writeTextFile(lockPath, payload)

  assert.throws(
    () => writeGateConfig('project', { version: 1, name: 'project', rules: [rule('legacy-live')] }, {
      repo,
      home: tempDir('gate-home-'),
      env: {},
      lockTimeoutMs: 120,
      lockPollMs: 10,
    }),
    (error) => {
      assert.equal(error.code, 'gate_lock_timeout')
      assert.equal(error.owner && error.owner.pid, process.pid, 'La preuve doit inclure le PID du détenteur de l’ancien verrou')
      return true
    },
  )
  assert.equal(readFileSync(lockPath, 'utf8'), payload, 'L’ancien verrou actif doit être conservé à l’identique')
  assert.equal(existsSync(path), false, 'La configuration ne doit pas être créée sans acquisition du verrou')
  assert.deepEqual(artifactNames(dirname(lockPath)), [], 'La simple attente ne doit créer aucun fichier mis à l’écart')
})

test('v5 C1 : un ancien verrou sans token peut être repris si son détenteur est terminé ; son contenu fait foi et aucun .stale- ne subsiste', () => {
  const repo = tempDir('gate-lock-legacy-dead-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  const deadPid = 999999
  assert.throws(() => process.kill(deadPid, 0), /ESRCH/, 'Précondition : aucun processus ne doit avoir ce PID')
  writeTextFile(lockPath, JSON.stringify({
    pid: deadPid,
    hostname: hostname(),
    startedAt: new Date(Date.now() - 2000).toISOString(),
    legacy: true,
  }) + '\n')

  const saved = writeGateConfig('project', { version: 1, name: 'project', rules: [rule('legacy-dead')] }, {
    repo,
    home: tempDir('gate-home-'),
    env: {},
  })

  assert.equal(saved.lock.broken.length, 1, 'L’ancien verrou orphelin doit être détecté et consigné')
  const [evidence] = saved.lock.broken
  assert.equal(evidence.reason, 'owner_dead')
  assert.equal(evidence.owner.pid, deadPid)
  assert.equal(evidence.leftover, null, 'leftover doit valoir null si le nettoyage est complet')
  assert.equal(existsSync(lockPath), false, 'Le verrou doit être libéré après la reprise')
  assert.deepEqual(artifactNames(dirname(lockPath)), [], 'Une reprise réussie doit supprimer le fichier de preuve .stale-')
})

test('v5 C1 : un verrou illisible (EISDIR) n’est ni déplacé ni supprimé ; à l’expiration du délai, l’erreur signale qu’il est illisible', () => {
  const repo = tempDir('gate-lock-unreadable-')
  const path = projectGatePath(repo)
  mkdirSync(dirname(path), { recursive: true })
  const lockPath = gateLockPath(path)
  // Pour ce répertoire, stat réussit mais readFileSync renvoie EISDIR : le verrou illisible doit rester intact, pas être traité comme vide.
  mkdirSync(lockPath)
  const old = new Date(Date.now() - 60000)
  utimesSync(lockPath, old, old)
  assert.equal(statSync(lockPath).isDirectory(), true, 'Précondition : le chemin du verrou doit exister mais son contenu doit être illisible')

  assert.throws(
    () => writeGateConfig('project', { version: 1, name: 'project', rules: [rule('unreadable')] }, {
      repo,
      home: tempDir('gate-home-'),
      env: {},
      lockTimeoutMs: 300,
      lockPollMs: 10,
    }),
    (error) => {
      assert.equal(error.code, 'gate_lock_timeout')
      assert.ok(error.message.includes(lockPath), 'L’erreur doit indiquer le chemin du verrou ; message reçu : ' + error.message)
      assert.match(error.message, /内容不可读/, 'L’erreur doit signaler que le contenu est illisible ; message reçu : ' + error.message)
      assert.match(error.message, /fail-closed/)
      assert.match(error.message, /未在无锁状态下写入/)
      return true
    },
  )
  assert.equal(statSync(lockPath).isDirectory(), true, 'Le verrou illisible doit rester intact en place, sans déplacement ni suppression')
  assert.equal(existsSync(path), false, 'Le refus par défaut doit empêcher toute écriture sur disque')
  assert.deepEqual(artifactNames(dirname(lockPath)), [], 'Un verrou illisible ne doit pas être repris ni laisser de trace .stale-')
})

test('v5 C1 : un ancien verrou actif substitué pendant la vérification n’est pas repris à tort (absence de token ≠ "undefined")', () => {
  const repo = tempDir('gate-lock-legacy-swap-')
  const configPath = projectGatePath(repo)
  mkdirSync(dirname(configPath), { recursive: true })
  const lockPath = gateLockPath(configPath)
  const legacyStale = JSON.stringify({
    pid: 999999,
    hostname: hostname(),
    startedAt: new Date(Date.now() - 60000).toISOString(),
    legacy: 'stale',
  }) + '\n'
  writeTextFile(lockPath, legacyStale)
  const old = new Date(Date.now() - 60000)
  utimesSync(lockPath, old, old)
  const legacyLive = JSON.stringify({
    pid: process.pid,
    hostname: hostname(),
    startedAt: new Date().toISOString(),
    legacy: 'live',
  }) + '\n'
  let swapped = false
  const rename = (from, to) => {
    if (!swapped && from === lockPath) {
      // Le cas de régression substitue un ancien verrou **actif** pendant la mise à l’écart et la vérification.
      // String(owner.token) égalait "undefined" des deux côtés ; cette égalité ne suffit pas à autoriser la suppression d’un verrou actif.
      writeFileSync(lockPath, legacyLive, 'utf8')
      swapped = true
    }
    return renameSync(from, to)
  }

  assert.throws(
    () => acquireGateConfigLock(configPath, { timeoutMs: 400, pollMs: 10, rename }),
    (error) => {
      assert.equal(error.code, 'gate_lock_timeout', 'Si un verrou actif est déplacé pendant la vérification, il faut le restituer et poursuivre l’attente')
      return true
    },
  )
  assert.equal(swapped, true, 'Précondition : la substitution doit avoir eu lieu pour que le test couvre la vérification d’identité')
  assert.equal(readFileSync(lockPath, 'utf8'), legacyLive, 'Le verrou actif déplacé à tort doit être remis en place à l’identique')
  assert.deepEqual(artifactNames(dirname(lockPath)), [], 'Aucun fichier mis à l’écart .stale- ne doit subsister après la restitution')
})

test('v5 C1 : le nettoyage limite les traces .stale-* / .release-* aux 3 plus récentes, sans toucher aux fichiers récents ou sans rapport', () => {
  const repo = tempDir('gate-lock-artifacts-')
  const path = projectGatePath(repo)
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const base = basename(gateLockPath(path))
  const artifacts = [
    ['stale-old-360', 360000],
    ['release-old-300', 300000],
    ['stale-old-240', 240000],
    ['release-old-180', 180000],
    ['stale-old-120', 120000],
    ['release-old-60', 60000],
  ]
  for (const [suffix, age] of artifacts) {
    const file = join(dir, base + '.' + suffix)
    writeFileSync(file, 'evidence ' + suffix, 'utf8')
    const stamp = new Date(Date.now() - age)
    utimesSync(file, stamp, stamp)
  }
  const fresh = join(dir, base + '.stale-fresh')
  writeFileSync(fresh, 'fresh', 'utf8') // Un fichier récent peut encore être utilisé par un autre processus : ne pas le supprimer.
  const unrelated = join(dir, base + '-notes.txt')
  writeFileSync(unrelated, 'keep', 'utf8')

  const saved = writeGateConfig('project', { version: 1, name: 'project', rules: [rule('after-prune')] }, {
    repo,
    home: tempDir('gate-home-'),
    env: {},
  })
  assert.deepEqual(saved.lock.broken, [], 'Le nettoyage des anciennes traces ne constitue pas une reprise')

  assert.deepEqual(
    artifactNames(dir),
    [base + '.release-old-60', base + '.stale-fresh', base + '.stale-old-120'],
    'Seules les 3 traces les plus récentes doivent rester : la trace récente en cours d’utilisation et les deux fichiers anciens les plus récents',
  )
  assert.ok(existsSync(unrelated), 'Les fichiers sans rapport doivent rester intacts')
  assert.ok(existsSync(path), 'Le nettoyage des traces ne doit pas perturber l’écriture normale')
})

test('v5 C1 : si le nettoyage échoue, la preuve de reprise indique leftover et la prochaine écriture élimine les anciennes traces en trop', () => {
  const repo = tempDir('gate-lock-leftover-')
  const configPath = projectGatePath(repo)
  mkdirSync(dirname(configPath), { recursive: true })
  const dir = dirname(configPath)
  const lockPath = gateLockPath(configPath)
  const deadPid = 999999
  assert.throws(() => process.kill(deadPid, 0), /ESRCH/, 'Précondition : aucun processus ne doit avoir ce PID')
  writeTextFile(lockPath, JSON.stringify({
    pid: deadPid,
    hostname: hostname(),
    startedAt: new Date(Date.now() - 2000).toISOString(),
    token: 'dead-leftover',
  }) + '\n')

  let unlinkAttempts = 0
  const unlink = (target) => {
    if (String(target).includes('.stale-')) {
      unlinkAttempts += 1
      const error = new Error('EPERM: 被占用（替身）')
      error.code = 'EPERM'
      throw error
    }
    return unlinkSync(target)
  }

  const lock = acquireGateConfigLock(configPath, { timeoutMs: 2000, unlink })
  try {
    assert.equal(lock.broken.length, 1, 'Le verrou orphelin doit être repris une seule fois')
    const [evidence] = lock.broken
    assert.equal(unlinkAttempts, 3, 'Le nettoyage doit être limité à 3 tentatives avec temporisation')
    assert.ok(evidence.leftover && evidence.leftover.includes('.stale-'), 'Si le nettoyage échoue, la preuve doit indiquer le fichier résiduel')
    assert.ok(existsSync(evidence.leftover), 'Le fichier résiduel doit être conservé comme preuve')
    assert.equal(lock.isOwner(), true, 'Le fichier résiduel ne doit pas empêcher la reprise du verrou')
  } finally {
    lock.release()
  }

  const [leftoverName] = artifactNames(dir)
  assert.ok(leftoverName, 'Précondition : un échec du nettoyage lors de la reprise doit laisser un fichier mis à l’écart')
  // Depuis v6 C1, l’âge d’une trace part de son **déplacement** (`<ts>` dans le nom) : utimes seul ne peut plus vieillir
  // une trace récente. Le test date le déplacement de 6 minutes et recule aussi le mtime, comme pour les traces de l’ancien
  // format. Il ajoute ensuite trois traces anciennes, mais plus récentes.
  const stamped = Date.now() - 360000
  const aged = join(dir, basename(gateLockPath(configPath)) + '.stale-' + stamped + '-' + randomUUID())
  renameSync(join(dir, leftoverName), aged)
  utimesSync(aged, new Date(stamped), new Date(stamped))
  for (const [suffix, age] of [['stale-newer-300', 300000], ['release-newer-240', 240000], ['stale-newer-180', 180000]]) {
    const file = join(dir, basename(gateLockPath(configPath)) + '.' + suffix)
    writeFileSync(file, 'evidence ' + suffix, 'utf8')
    utimesSync(file, new Date(Date.now() - age), new Date(Date.now() - age))
  }

  writeGateConfig('project', { version: 1, name: 'project', rules: [rule('recycle')] }, {
    repo,
    home: tempDir('gate-home-'),
    env: {},
  })
  assert.equal(existsSync(aged), false, 'La prochaine écriture doit supprimer la plus ancienne preuve d’échec pour limiter leur nombre')
  assert.equal(
    artifactNames(dir).length,
    3,
    'Seules les trois traces les plus récentes doivent rester, même après un échec',
  )
})

// ── v6 C1 : âge des traces et sensibilité à la casse lors du nettoyage ─────────
//
// Comportement garanti (docs/任务书-dsh-gate-v6.md, section 2, suite de v5 L4 / L5) :
//   - prendre pour âge le temps depuis le **déplacement ou la découverte**, pas le mtime du fichier source : `rename` conserve
//     le mtime ; après déplacement vers `.stale-*`, un verrou périmé depuis 5 minutes ne doit pas compter comme une trace déjà ancienne ;
//   - l’horodatage inscrit dans le nom (`.stale-<ts>-<uuid>`) lors du rename atomique fait foi pour le déplacement ;
//     en l’absence d’horodatage (ancien format ou fichier manuel), mtime reste la référence, comme en v5 ;
//   - la casse suit le système de fichiers : sous Windows, `.STALE-` et `.stale-` du même chemin partagent un espace de noms (v5 L5) ;
//     sous POSIX, ce sont des fichiers distincts. Ne jamais toucher aux autres fichiers (`.bak`, préfixes similaires, traces du verrou de garde).

/** Crée un verrou périmé dont le détenteur est terminé et le mtime ancien ; le PID est réellement vérifié. */
function plantDeadOldLock(lockPath, { ageMs = 300000, token = 'old-mtime' } = {}) {
  const deadPid = 999999
  assert.throws(() => process.kill(deadPid, 0), /ESRCH/, 'Précondition : aucun processus ne doit avoir ce PID')
  writeTextFile(lockPath, JSON.stringify({
    pid: deadPid,
    hostname: hostname(),
    startedAt: new Date(Date.now() - ageMs).toISOString(),
    token,
  }) + '\n')
  const stamp = new Date(Date.now() - ageMs)
  utimesSync(lockPath, stamp, stamp)
  return lockPath
}

/** Simule un EPERM persistant au nettoyage après reprise pour produire une preuve leftover. */
function unlinkStaleAlwaysFails() {
  const counter = { attempts: 0 }
  counter.unlink = (target) => {
    if (String(target).includes('.stale-')) {
      counter.attempts += 1
      const error = new Error('EPERM: 替身占用')
      error.code = 'EPERM'
      throw error
    }
    return unlinkSync(target)
  }
  return counter
}

test('v6 C1 : l’âge d’un ancien verrou repris se compte depuis son déplacement ; aucun nettoyage avant minAge', () => {
  const repo = tempDir('gate-artifact-move-age-')
  const configPath = projectGatePath(repo)
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true })
  const lockPath = plantDeadOldLock(gateLockPath(configPath))

  const flaky = unlinkStaleAlwaysFails()
  let leftover = null
  const lock = acquireGateConfigLock(configPath, { timeoutMs: 2000, unlink: flaky.unlink })
  try {
    assert.equal(flaky.attempts, 3, 'Précondition : le nettoyage qui échoue est limité à 3 tentatives')
    const [evidence] = lock.broken
    assert.ok(evidence, 'Précondition : l’ancien verrou doit être repris une seule fois')
    leftover = evidence.leftover
    assert.ok(leftover && leftover.includes('.stale-'), 'Précondition : la preuve doit indiquer le fichier résiduel en cas d’échec du nettoyage')
    const movedAgeMs = Date.now() - statSync(leftover).mtimeMs
    assert.ok(
      movedAgeMs < 10000,
      'Le mtime du fichier de preuve doit correspondre au déplacement et non au mtime du verrou source, vieux de 5 minutes (âge obtenu : '
        + Math.round(movedAgeMs) + ' ms)',
    )
  } finally {
    lock.release()
  }

  const pruned = pruneLockArtifacts(lockPath, { keep: 0, minAgeMs: 60000 })
  assert.deepEqual(pruned.removed, [], 'Les traces tout juste déplacées ou en cours d’utilisation ne doivent pas être supprimées, même si le mtime source est ancien')
  assert.ok(existsSync(leftover), 'Le fichier de preuve doit rester présent jusqu’au seuil d’âge')
})

test('v6 C1 : les traces sont classées par date de déplacement, l’horodatage du nom primant sur le mtime hérité', () => {
  const repo = tempDir('gate-artifact-order-')
  const path = projectGatePath(repo)
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const lockPath = gateLockPath(path)
  const base = basename(lockPath)
  const now = Date.now()
  const artifact = (name, ageMs) => {
    const file = join(dir, name)
    writeFileSync(file, 'evidence ' + name, 'utf8')
    utimesSync(file, new Date(now - ageMs), new Date(now - ageMs))
    return file
  }

  const oldest = artifact(base + '.stale-' + (now - 120000) + '-a', 120000)
  const middle = artifact(base + '.stale-' + (now - 90000) + '-b', 90000)
  const newer = artifact(base + '.release-' + (now - 62000) + '-c', 62000)
  // Ce fichier de preuve vient d’être déplacé : il est le plus récent, malgré le mtime de 3 heures hérité du verrou source.
  const justMoved = join(dir, base + '.stale-' + now + '-d')
  writeFileSync(justMoved, 'evidence d', 'utf8')
  utimesSync(justMoved, new Date(now - 3 * 3600000), new Date(now - 3 * 3600000))

  const result = pruneLockArtifacts(lockPath, { keep: 3, minAgeMs: 60000 })
  assert.deepEqual(result.removed, [oldest], 'Avec keep=3, seule la preuve déplacée le plus tôt doit être supprimée')
  assert.ok(existsSync(justMoved), 'La trace tout juste déplacée ne doit pas être supprimée comme la plus ancienne ; le mtime hérité ne compte pas')
  assert.ok(existsSync(middle) && existsSync(newer), 'Les trois traces les plus récentes doivent être conservées')
  assert.deepEqual([...result.kept].sort(), [justMoved, middle, newer].sort())
})

test('v6 C1 : la date de déplacement inscrite dans le nom fait foi même si mtime a été actualisé', () => {
  const repo = tempDir('gate-artifact-touched-')
  const path = projectGatePath(repo)
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const lockPath = gateLockPath(path)
  const base = basename(lockPath)
  const now = Date.now()
  // Le nom indique un déplacement il y a 10 minutes ; le mtime vient d’être actualisé, mais la trace est assez ancienne selon le nom.
  const oldByName = join(dir, base + '.stale-' + (now - 600000) + '-old')
  writeFileSync(oldByName, 'old evidence', 'utf8')

  const result = pruneLockArtifacts(lockPath, { keep: 0, minAgeMs: 60000 })
  assert.deepEqual(result.removed, [oldByName], 'Actualiser mtime avec touch ne doit pas conserver indéfiniment une trace ancienne')
})

test('v6 C1 : entre rename et la vérification, un nettoyage concurrent ne doit pas supprimer le fichier mis à l’écart', () => {
  const repo = tempDir('gate-artifact-inflight-')
  const configPath = projectGatePath(repo)
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true })
  const lockPath = plantDeadOldLock(gateLockPath(configPath))

  let raced = null
  const rename = (from, to) => {
    renameSync(from, to)
    if (from === lockPath && raced === null) {
      // Le nettoyage concurrent ne doit pas prendre le mtime de 5 minutes du verrou source pour l’âge du fichier tout juste isolé.
      raced = pruneLockArtifacts(lockPath, { keep: 0, minAgeMs: 60000 })
    }
  }
  const lock = acquireGateConfigLock(configPath, { timeoutMs: 2000, rename })
  try {
    assert.ok(raced, 'Précondition : le nettoyage concurrent doit avoir été déclenché')
    assert.deepEqual(raced.removed, [], 'Le nettoyage concurrent doit épargner le fichier tout juste isolé pour permettre la vérification d’identité et une éventuelle restitution')
    assert.equal(lock.broken.length, 1, 'La reprise doit réussir et être consignée une fois ; le nettoyage concurrent ne doit pas empêcher la vérification d’identité')
  } finally {
    lock.release()
  }
  assert.deepEqual(artifactNames(dir), [], 'Aucun fichier mis à l’écart ne doit subsister en cas de succès')
})

test('v6 C1 : le nettoyage de .STALE-/.RELEASE- respecte la casse du système de fichiers et laisse intacts les fichiers sans rapport', () => {
  const repo = tempDir('gate-artifact-case-')
  const path = projectGatePath(repo)
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const lockPath = gateLockPath(path)
  const base = basename(lockPath)
  const upper = base.toUpperCase()
  const now = Date.now()
  const make = (name, ageMs, text = 'evidence') => {
    const file = join(dir, name)
    writeFileSync(file, text, 'utf8')
    utimesSync(file, new Date(now - ageMs), new Date(now - ageMs))
    return file
  }

  const lowerOld = make(base + '.stale-' + (now - 400000) + '-a', 400000)
  const upperOld = make(upper + '.STALE-' + (now - 300000) + '-b', 300000)
  const upperRelease = make(upper + '.RELEASE-' + (now - 200000) + '-c', 200000)
  const lowerNew = make(base + '.release-' + (now - 100000) + '-d', 100000)
  const unrelated = [
    make(base + '.bak', 500000, 'backup'),
    make(base + '-notes.txt', 500000, 'notes'),
    make(base + 'x.stale-' + (now - 500000) + '-y', 500000, 'prefix lookalike'),
    make(upper + '.BAK', 500000, 'upper backup'),
  ]

  const posix = pruneLockArtifacts(lockPath, { keep: 0, minAgeMs: 60000, caseInsensitive: false })
  assert.deepEqual(
    [...posix.removed].sort(),
    [lowerOld, lowerNew].sort(),
    'Avec la règle POSIX sensible à la casse, seules les traces de ce chemin doivent être reconnues',
  )
  for (const file of [upperOld, upperRelease, ...unrelated]) {
    assert.ok(existsSync(file), 'En mode sensible à la casse, les variantes de casse et les fichiers sans rapport doivent être conservés : ' + basename(file))
  }

  const windows = pruneLockArtifacts(lockPath, { keep: 0, minAgeMs: 60000, caseInsensitive: true })
  assert.deepEqual(
    [...windows.removed].sort(),
    [upperOld, upperRelease].sort(),
    'La règle Windows regroupe les variantes de casse dans un même espace de noms et les nettoie ensemble',
  )
  for (const file of unrelated) {
    assert.ok(existsSync(file), 'Les fichiers sans rapport doivent rester intacts : ' + basename(file))
  }
})

test('v6 C1 : la règle par défaut suit la plateforme (Windows ignore la casse, POSIX la distingue)', () => {
  const repo = tempDir('gate-artifact-case-default-')
  const path = projectGatePath(repo)
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const lockPath = gateLockPath(path)
  const base = basename(lockPath)
  const now = Date.now()
  const upperOld = join(dir, base.toUpperCase() + '.STALE-' + (now - 300000) + '-z')
  writeFileSync(upperOld, 'upper evidence', 'utf8')
  utimesSync(upperOld, new Date(now - 300000), new Date(now - 300000))

  const result = pruneLockArtifacts(lockPath, { keep: 0, minAgeMs: 60000 })
  if (process.platform === 'win32') {
    assert.deepEqual(result.removed, [upperOld], 'Sous Windows, une variante de casse désigne une trace du même verrou par défaut')
  } else {
    assert.deepEqual(result.removed, [], 'Sous POSIX, les fichiers de casse différente sont épargnés par défaut')
    assert.ok(existsSync(upperOld), 'Sous POSIX, l’autre fichier doit rester intact')
  }
})

test('v6 C1 : si la mise à jour de mtime échoue (EPERM simulé), la date de déplacement dans le nom protège la trace récente', () => {
  const repo = tempDir('gate-artifact-utimes-fail-')
  const configPath = projectGatePath(repo)
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true })
  const lockPath = plantDeadOldLock(gateLockPath(configPath))

  const flaky = unlinkStaleAlwaysFails()
  const utimes = () => {
    const error = new Error('EPERM: 替身占用（utimes）')
    error.code = 'EPERM'
    throw error
  }
  let leftover = null
  const lock = acquireGateConfigLock(configPath, { timeoutMs: 2000, unlink: flaky.unlink, utimes })
  try {
    const [evidence] = lock.broken
    assert.ok(evidence, 'Précondition : l’ancien verrou doit être repris une seule fois')
    leftover = evidence.leftover
    assert.ok(leftover && leftover.includes('.stale-'), 'Précondition : la preuve doit indiquer le fichier résiduel en cas d’échec du nettoyage')
    const untouchedAgeMs = Date.now() - statSync(leftover).mtimeMs
    assert.ok(untouchedAgeMs > 240000, 'Précondition : si mtime ne peut pas être actualisé, le mtime du verrou source est conservé (âge obtenu : ' + Math.round(untouchedAgeMs) + ' ms)')
  } finally {
    lock.release()
  }

  const pruned = pruneLockArtifacts(lockPath, { keep: 0, minAgeMs: 60000 })
  assert.deepEqual(pruned.removed, [], 'La date de déplacement inscrite dans le nom fait foi : le fichier récent est protégé malgré un mtime ancien')
  assert.ok(existsSync(leftover), 'Le fichier de preuve doit rester présent')
})

test('v6 C1 : l’âge des traces du verrou de garde se compte depuis leur déplacement et le nettoyage du verrou principal les laisse intactes', () => {
  const repo = tempDir('gate-artifact-guard-')
  const path = projectGatePath(repo)
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const lockPath = gateLockPath(path)
  const guardPath = gateGuardPath(path)
  const base = basename(lockPath)
  const now = Date.now()
  const make = (name, ageMs) => {
    const file = join(dir, name)
    writeFileSync(file, 'evidence ' + name, 'utf8')
    utimesSync(file, new Date(now - ageMs), new Date(now - ageMs))
    return file
  }

  // Trace du verrou de garde tout juste déplacée : elle reste récente, malgré le mtime de 3 heures hérité de la source.
  const justMovedGuard = make(base + '.guard.stale-' + now + '-g', 3 * 3600000)
  const oldGuard = make(base + '.guard.release-' + (now - 300000) + '-h', 300000)

  const lockPrune = pruneLockArtifacts(lockPath, { keep: 3, minAgeMs: 60000 })
  assert.deepEqual(lockPrune.removed, [], 'Le nettoyage du verrou principal ne doit pas supprimer les traces du verrou de garde')

  const guardPrune = pruneLockArtifacts(guardPath, { keep: 0, minAgeMs: 60000 })
  assert.deepEqual(guardPrune.removed, [oldGuard], 'Le nettoyage du verrou de garde supprime les anciennes traces et conserve celles tout juste déplacées, même si elles héritent d’un mtime ancien')
  assert.ok(existsSync(justMovedGuard), 'La preuve du verrou de garde tout juste déplacé doit être conservée')
})

