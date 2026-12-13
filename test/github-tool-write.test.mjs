import assert from 'node:assert/strict'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-github-tool-write-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
assertTempStateDir('github-tool-write.test.mjs')

const { __test } = await import('../lib/index.js?github-tool-write=' + Date.now())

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
