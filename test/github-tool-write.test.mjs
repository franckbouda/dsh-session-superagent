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
      assert.deepEqual(calls, [route.startsWith('/') ? 'repos/acme/app' : 'repositories/42', ...(blocked ? [] : ['-X'])])
    }
  }
})

test('GitHub conserve les lectures et le rendu Markdown sans transmettre les identifiants à une autre instance', async () => {
  for (const path of ['//example.org', 'https://example.org/repos/a/b', 'repos/a/../c', 'repos/%2e%2e/b',
    'repos/a/b/%2E%2e/comments', 'repos/a/b#fragment', '-H', 'repos/a%2Fb/c', 'repositories/abc']) {
    assert.equal((await __test.githubRestCall('POST', path, '{}', assert.fail)).code, 1, path)
  }
  for (const [method, path, expected] of [['GET', 'https://api.github.com/repos/a/b', 'repos/a/b'], ['POST', '/markdown', 'markdown']]) {
    let calls = 0
    const reply = await __test.githubRestCall(method, path, '{}', async (_command, args) => {
      calls++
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
