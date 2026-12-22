import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

function writer(stateDir, moduleUrl, owner, count) {
  const source = `
    const mod = await import(${JSON.stringify(moduleUrl)} + '?writer=' + ${JSON.stringify(owner)})
    for (let index = 0; index < ${count}; index += 1) {
      const state = mod.__test.readState()
      state.watchers[${JSON.stringify(owner)} + '/' + index + '#s'] = {
        repo: ${JSON.stringify(owner)} + '/' + index, sessionId: 's', enabled: true,
      }
      const written = mod.__test.writeState(state)
      if (written && written.writeError) throw new Error(written.writeError.message)
    }
  `
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
      env: { ...process.env, DSH_SUPERAGENT_STATE: stateDir, DSH_SUPERAGENT_NO_POLL: '1', DSH_SUPERAGENT_OFFLINE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('sortie du writer ' + code + ' : ' + stderr)))
  })
}

test('Verrou d’écriture d’état : deux processus indépendants écrivent en parallèle, les 50 watchers sont tous conservés et aucun verrou ne subsiste', async () => {
  const stateDir = tempDir('zhuli-write-lock-')
  writeFileSync(join(stateDir, 'watchers.json'), JSON.stringify({ watchers: {} }))
  const moduleUrl = pathToFileURL(join(process.cwd(), 'lib/index.js')).href
  await Promise.all([
    writer(stateDir, moduleUrl, 'o/a', 25),
    writer(stateDir, moduleUrl, 'o/b', 25),
  ])
  const state = JSON.parse(readFileSync(join(stateDir, 'watchers.json'), 'utf8'))
  assert.equal(Object.keys(state.watchers).length, 50)
  assert.equal(Object.values(state.watchers).every((entry) => entry.watermarkVersion === 2), true)
  assert.equal(existsSync(join(stateDir, 'watchers.json.lock')), false)
})

async function localReader(t) {
  const dir = tempDir('etat-reprise-')
  const path = join(dir, 'watchers.json')
  const before = process.env.DSH_SUPERAGENT_STATE
  process.env.DSH_SUPERAGENT_STATE = dir
  t.after(() => {
    if (before === undefined) delete process.env.DSH_SUPERAGENT_STATE
    else process.env.DSH_SUPERAGENT_STATE = before
  })
  const { __test } = await import('../lib/index.js')
  return { dir, path, ...__test }
}

for (const missing of [true, false]) {
  test('Reprise après lecture ' + (missing ? 'absente' : 'invalide') + ' : conserver la remise concurrente confirmée', async t => {
    const { path, dir, readState } = await localReader(t)
    if (!missing) writeFileSync(path, 'incomplet')
    const original = fs.readFileSync
    let interleaved = false
    const entries = () => JSON.parse(original(path, 'utf8')).unrouted.map(row => row.subject)
    const hook = t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file !== path || interleaved) return original(file, ...args)
      interleaved = true
      // Le lecteur a ouvert l’ancien état. L’autre processus termine et
      // vérifie sa remise avant que la première lecture ne soit traitée.
      try { return original(file, ...args) }
      finally {
        execFileSync(process.execPath, [join(import.meta.dirname, 'fixtures', 'inbox-worker.mjs'), '0', 'reprise', '1'], {
          env: { ...process.env, DSH_SUPERAGENT_OFFLINE: '1', DSH_SUPERAGENT_NO_POLL: '1' },
        })
      }
    })
    syncBuiltinESMExports()
    let state
    try { state = readState() }
    finally { hook.mock.restore(); syncBuiltinESMExports() }
    assert.ok(interleaved)
    assert.deepEqual(entries(), ['p0-0'])
    assert.deepEqual(state.unrouted.map(row => row.subject), ['p0-0'])
    assert.equal(fs.readdirSync(dir).filter(name => name.includes('.corrupt-')).length, missing ? 0 : 1)
    assert.equal(existsSync(path + '.lock'), false)
  })
}

test('Une lecture ne répare pas le fichier derrière un autre propriétaire du verrou', async t => {
  const { path, readState } = await localReader(t)
  writeFileSync(path, 'incomplet')
  writeFileSync(path + '.bak', JSON.stringify({ watchers: {}, unrouted: [{ subject: 'conservé' }] }))
  const owner = process.pid + ':autre'
  writeFileSync(path + '.lock', owner)
  assert.equal(readState().unrouted[0].subject, 'conservé')
  assert.equal(readFileSync(path, 'utf8'), 'incomplet')
  assert.equal(readFileSync(path + '.lock', 'utf8'), owner)
  fs.unlinkSync(path + '.lock')
  assert.equal(readState().unrouted[0].subject, 'conservé')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).unrouted[0].subject, 'conservé')
  assert.equal(existsSync(path + '.lock'), false)
})

test('Une écriture déjà verrouillée restaure la sauvegarde et conserve la nouvelle entrée', async t => {
  const { path, writeState } = await localReader(t)
  writeFileSync(path + '.bak', JSON.stringify({ watchers: {}, unrouted: [{ subject: 'avant' }] }))
  const result = writeState({ watchers: {}, unrouted: [{ subject: 'après' }] })
  assert.equal(result.writeError, undefined)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).unrouted.map(x => x.subject), ['avant', 'après'])
  assert.equal(existsSync(path + '.lock'), false)
})
