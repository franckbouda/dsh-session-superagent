import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import fs, { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { tempDir } from './fixtures/tmpdir.mjs'
import { createRepositoryHookRelay } from '../lib/repository-webhooks.js'

// La livraison suivante ne dépend ni des identifiants ni des secrets de l’hôte.
function deliver(file, provider, id) {
  const host = provider === 'github' ? 'github.com' : 'gitlab.example.org'
  const secret = randomBytes(32).toString('hex')
  const relay = createRepositoryHookRelay({ file, provider, host, repo: 'demo/app',
    projectId: '23', secret, token: randomBytes(32).toString('hex') })
  const github = provider === 'github'
  const body = Buffer.from(JSON.stringify(github ? {
    repository: { id: 23, full_name: 'demo/app', html_url: 'https://github.com/demo/app' },
    workflow_run: { id, head_branch: 'main', head_sha: 'abc', workflow_id: 7, run_attempt: 1,
      status: 'completed', conclusion: 'failure' },
  } : {
    object_kind: 'pipeline', project: { id: 23, path_with_namespace: 'demo/app', web_url: 'https://gitlab.example.org/demo/app' },
    object_attributes: { id, ref: 'main', status: 'failed', source: 'push' },
  }))
  const delivery = 'test-' + id
  return relay.post(github ? {
    'x-github-event': 'workflow_run', 'x-github-delivery': delivery,
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
  } : { 'idempotency-key': delivery, 'x-gitlab-token': secret }, body).status
}

// Arrêt sans finally à la frontière de publication du journal, dans un autre
// processus. Un simple throw ne reproduit pas l’abandon d’un verrou.
function child(file, provider, phase) {
  const url = new URL('../lib/repository-webhooks.js', import.meta.url)
  const code = `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    import { createHmac, randomBytes } from 'node:crypto'
    import { createRepositoryHookRelay } from ${JSON.stringify(url.href)}
    const [file, provider, phase] = process.argv.slice(1)
    const rename = fs.renameSync
    fs.renameSync = (src, dest) => {
      if (dest === file && phase === 'avant') process.exit(71)
      rename(src, dest)
      if (dest === file && phase === 'après') process.exit(72)
    }
    syncBuiltinESMExports()
    process.stdout.write(String((${deliver})(file, provider, 2)))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, file, provider, phase],
    { encoding: 'utf8', timeout: 15000 })
  assert.ifError(result.error)
  assert.equal(result.status, phase === 'avant' ? 71 : phase === 'après' ? 72 : 0, result.stderr)
  return Number(result.stdout)
}

const setup = () => join(tempDir('superagent-reprise-relais-'), 'journal.json')
const records = file => JSON.parse(readFileSync(file, 'utf8')).records.map(row => [row.position, row.delivery])

for (const provider of ['github', 'gitlab']) {
  for (const phase of ['avant', 'après']) {
    test(provider + ' reprend un relais interrompu ' + phase + ' le remplacement du journal', () => {
      const file = setup()
      assert.equal(deliver(file, provider, 1), 202)
      const unrelated = file + '.lock.' + randomBytes(16).toString('hex') + '.tmp'
      writeFileSync(unrelated, 'intact')
      child(file, provider, phase)
      const committed = phase === 'après'
      assert.equal(records(file).length, committed ? 2 : 1)
      assert.equal(child(file, provider, 'reprise'), committed ? 200 : 202)
      assert.equal(deliver(file, provider, 2), 200)
      assert.equal(deliver(file, provider, 3), 202)
      assert.deepEqual(records(file), [[1, 'test-1'], [2, 'test-2'], [3, 'test-3']])
      assert.equal(existsSync(file + '.lock'), false)
      assert.equal(readFileSync(unrelated, 'utf8'), 'intact')
      assert.equal(readdirSync(dirname(file)).length, 2)
    })
  }
}

test('un verrou anonyme ou inconnu reste intact, même avec un journal valide', () => {
  for (const type of ['historique', 'inconnu']) {
    const file = setup()
    assert.equal(deliver(file, 'github', 1), 202)
    const lock = file + '.lock'
    if (type === 'historique') writeFileSync(lock, '')
    else {
      mkdirSync(lock)
      writeFileSync(join(lock, 'inconnu'), 'intact')
    }
    assert.equal(child(file, 'github', 'concurrent'), 503)
    assert.deepEqual(records(file), [[1, 'test-1']])
    if (type === 'historique') assert.equal(readFileSync(lock, 'utf8'), '')
    else assert.equal(readFileSync(join(lock, 'inconnu'), 'utf8'), 'intact')
    assert.deepEqual(readdirSync(dirname(file)).sort(), ['journal.json', 'journal.json.lock'])
  }
})

function intercept(t, method, before) {
  const original = fs[method]
  const stub = t.mock.method(fs, method, (...args) => {
    before(...args)
    return original(...args)
  })
  syncBuiltinESMExports()
  t.after(() => {
    stub.mock.restore()
    syncBuiltinESMExports()
  })
}

test('un second relais ne peut pas remplacer le verrou d’un processus actif', t => {
  const file = setup()
  let status
  intercept(t, 'renameSync', (_, dest) => {
    if (dest === file) status = child(file, 'github', 'concurrent')
  })
  assert.equal(deliver(file, 'github', 1), 202)
  assert.equal(status, 503)
  assert.deepEqual(records(file), [[1, 'test-1']])
  assert.deepEqual(readdirSync(dirname(file)), ['journal.json'])
})

test('entre deux reprises concurrentes, un ancien témoin ne permet jamais de retirer le nouveau', t => {
  const file = setup()
  child(file, 'github', 'avant')
  const lock = file + '.lock'
  const original = readdirSync(lock)[0]
  let successor
  intercept(t, 'unlinkSync', path => {
    if (path !== join(lock, original)) return
    // Le second processus a repris le verrou et s’est lui aussi arrêté.
    // Le premier a observé un autre témoin. Il doit rendre la main.
    child(file, 'github', 'avant')
    successor = readdirSync(lock)[0]
  })
  assert.equal(deliver(file, 'github', 1), 503)
  assert.ok(successor && successor !== original)
  assert.deepEqual(readdirSync(lock), [successor])
  assert.equal(deliver(file, 'github', 1), 202)
  assert.deepEqual(records(file), [[1, 'test-1']])
})

test('une interruption entre le retrait du témoin et celui du dossier ne bloque pas la reprise', () => {
  const file = setup()
  mkdirSync(file + '.lock')
  assert.equal(deliver(file, 'gitlab', 1), 202)
  assert.deepEqual(readdirSync(dirname(file)), ['journal.json'])
})

test('un contrôle du PID refusé ou un autre hôte ne prouve pas l’arrêt du propriétaire', t => {
  const file = setup()
  child(file, 'github', 'avant')
  const lock = file + '.lock'
  const original = readdirSync(lock)[0]
  const other = original.replace(/-[a-f0-9]{24}-/, '-000000000000000000000000-')
  fs.renameSync(join(lock, original), join(lock, other))
  assert.equal(deliver(file, 'github', 1), 503)
  assert.deepEqual(readdirSync(lock), [other])
  fs.renameSync(join(lock, other), join(lock, original))
  const probe = t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('Permission refusée'), { code: 'EPERM' })
  })
  assert.equal(deliver(file, 'github', 1), 503)
  assert.equal(probe.mock.callCount(), 1)
  assert.deepEqual(readdirSync(lock), [original])
  assert.equal(existsSync(file), false)
})
