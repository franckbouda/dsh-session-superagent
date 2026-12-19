import assert from 'node:assert/strict'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-github-tool-write-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
assertTempStateDir('github-tool-write.test.mjs')

const { __test } = await import('../lib/index.js?github-tool-write=' + Date.now())

test('L’outil GitHub valide le dépôt avant écriture par nom ou numéro et refuse les cibles incertaines', async () => {
  for (const route of ['/repos/acme/app/issues/7/comments', 'repositories/42/issues/7/labels']) {
    for (const patch of [{ archived: true }, { disabled: true }, { archived: undefined }, { disabled: null },
      route.startsWith('/') ? { full_name: 'autre/app' } : { id: 43 }, {}]) {
      const calls = []
      const exec = async (command, args, options) => {
        assert.equal(command, 'gh')
        assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com'])
        calls.push(args[3])
        if (args.at(-1) === 'user') return { code: 0, stdout: 'HTTP/2 200 OK\r\n\r\n{"id":12}' }
        if (args.includes('--jq')) {
          assert.equal(options.input, undefined)
          return { code: 0, stdout: JSON.stringify({ id: 42, full_name: 'acme/app', archived: false, disabled: false, ...patch }) }
        }
        assert.equal(options.input, '{}')
        return { code: 0, stdout: 'ok' }
      }
      const result = await __test.githubRestCall('POST', route, '{}', exec)
      const blocked = Object.keys(patch).length > 0
      assert.equal(result.code, blocked ? 1 : 0)
      assert.equal(Boolean(result.refused), blocked)
      assert.deepEqual(calls, ['--include', route.startsWith('/') ? 'repos/acme/app' : 'repositories/42', ...(blocked ? [] : ['--include', '-X'])])
    }
  }
})

test('GitHub conserve les lectures et le rendu Markdown sans transmettre les identifiants à une autre instance', async t => {
  const previous = process.env.GH_HOST
  t.after(() => { if (previous == null) delete process.env.GH_HOST; else process.env.GH_HOST = previous })
  process.env.GH_HOST = 'autre.invalid'
  for (const route of ['/graphql', 'GraphQL/', 'https://api.github.com/graphql?variable=1']) {
    const result = await __test.githubRestCall('POST', route, '{}', assert.fail)
    assert.equal(result.refused, true)
    assert.match(result.stderr, /REST/)
  }
  for (const path of ['//example.org', 'https://example.org/repos/a/b', 'repos/a/../c', 'repos/%2e%2e/b',
    'repos/a/b/%2E%2e/comments', 'repos/a/b#fragment', '-H', 'repos/a%2Fb/c', 'repositories/abc']) {
    assert.equal((await __test.githubRestCall('POST', path, '{}', assert.fail)).code, 1, path)
  }
  for (const [method, path, expected] of [['GET', 'https://api.github.com/repos/a/b', 'repos/a/b'], ['POST', '/markdown', 'markdown']]) {
    let calls = 0
    const reply = await __test.githubRestCall(method, path, '{}', async (_command, args, { env }) => {
      calls++
      assert.equal(env.GH_HOST, 'github.com')
      assert.deepEqual(args.slice(0, 6), ['api', '--hostname', 'github.com', '-X', method, expected])
      return { code: 0 }
    })
    assert.equal(reply.code, 0)
    assert.equal(calls, 1)
  }
})

test('Issue #63 : les méthodes d’écriture github doivent déclarer --input - et passer le corps JSON brut', () => {
  assert.equal(typeof __test.githubApiRequest, 'function', 'Exporter la vraie construction de requête, pour éviter un faux vert quand gh hors ligne ignore stdin')
  const body = '{"text":"**probe**","nested":{"ok":true}}'
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
    const request = __test.githubApiRequest(method, 'markdown', body)
    assert.deepEqual(request.argv, ['api', '-X', method, 'markdown', '--header', 'Accept: application/vnd.github+json', '--input', '-'], method)
    assert.equal(request.input, body, method + ' : le stdin doit être le corps brut, non réécrit')
  }
  for (const method of ['GET', 'HEAD']) {
    const request = __test.githubApiRequest(method, 'user', body)
    assert.equal(request.argv.includes('--input'), false, method + ' ne construit pas de requête d’écriture depuis stdin')
    assert.equal(request.input, undefined)
  }
  const emptyDelete = __test.githubApiRequest('DELETE', 'repos/o/r/labels/probe', '')
  assert.equal(emptyDelete.argv.includes('--input'), false, 'Un DELETE sans corps n’attache pas de stdin vide')
  assert.equal(emptyDelete.input, undefined)
})

test('Une bascule de compte pendant la vérification ou un conflit avec une veille bloque les deux adresses GitHub', async () => {
  for (const path of ['repos/acme/app/issues/7/comments', 'repositories/42/issues/7/comments']) {
    for (const ids of [[2, 3], [3, 3], [2, 2]]) {
      const w = { id: 'acme/app#s', sessionId: 's', provider: 'github', repo: 'acme/app', projectId: 42,
        forgeAccount: { provider: 'github', host: 'github.com', status: 'verified', id: '2' } }
      __test.writeState({ watchers: { [w.id]: w } })
      let probes = 0, mutations = 0
      const result = await __test.githubRestCall('POST', path, '{}', async (_command, args) => {
        if (args.at(-1) === 'user') return { code: 0, stdout: 'HTTP/2 200 OK\r\n\r\n' + JSON.stringify({ id: ids[probes++] }) }
        if (args.includes('--jq')) return { code: 0, stdout: JSON.stringify({ id: 42, full_name: 'acme/app', archived: false, disabled: false }) }
        mutations++
        return { code: 0 }
      }, 's')
      assert.equal(probes, 2)
      assert.equal(mutations, ids.includes(3) ? 0 : 1)
      if (!mutations) assert.match(result.stderr, /compte GitHub/)
    }
  }
})
