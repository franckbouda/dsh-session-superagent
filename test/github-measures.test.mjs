import assert from 'node:assert/strict'
import test from 'node:test'
import { benchmarkApi } from '../scripts/bench-api.mjs'
import { measurePollCost } from '../scripts/measure-poll-cost.mjs'

const repo = 'acme/demo'
const log = () => {}

test('Le banc GitHub lit les réponses LF et CRLF et ferme les deux requêtes GraphQL', () => {
  const queries = []
  const messages = []
  const run = (binary, args) => {
    assert.equal(binary, 'gh')
    assert.equal(args[0], 'api')
    if (args.includes('--include')) {
      return { status: 0, stdout: 'HTTP/2 200 OK\nContent-Type: application/json\r\n\r\n[{},{}]' }
    }
    if (args[1] === 'graphql') {
      const query = args.find((item) => item.startsWith('query='))
      assert.equal(query.split('{').length, query.split('}').length)
      queries.push(query)
      return { status: 0, stdout: '{"data":{"repository":{"issues":{"nodes":[{}]}}}}' }
    }
    return { status: 0, stdout: args[1].includes('/comments?') ? 'auteur' : '41\n42\n' }
  }
  benchmarkApi(repo, { run, log: (msg) => messages.push(msg) })
  assert.equal(queries.length, 2)
  assert.match(queries[1], /i0: issue\(number: 41\).*i1: issue\(number: 42\)/)
  assert.ok(messages.some((msg) => /^Liste REST .*2 éléments/.test(msg)))
  assert.throws(() => benchmarkApi(repo, { run: () => ({ status: 1 }), log }), /Échec de la mesure/)
})

test('La mesure de coût reste en lecture seule et réutilise seulement les ETag des en-têtes', () => {
  const calls = []
  const run = (_, args) => {
    calls.push(args)
    if (args[1] === 'rate_limit') return '{"resources":{"core":{"remaining":300}}}'
    if (args.includes('-H')) {
      throw Object.assign(new Error('gh'), { stdout: 'HTTP/2 304 Not Modified\r\n\r\n' })
    }
    return 'HTTP/2 200 OK\nETag: "valeur"\r\n\r\n[]'
  }
  const report = measurePollCost({ repo, run, log })
  assert.deepEqual(report.created, [])
  assert.ok(calls.every((args) => !args.includes('POST')))
  const reads = calls.filter((args) => args.includes('--include'))
  assert.deepEqual(reads.map((args) => args.includes('If-None-Match: "valeur"')), [false, true, true, true, true, false])
  assert.deepEqual(report.rows.map((row) => row.status).filter(Boolean), [200, 304, 304, 304, 304, 200])

  const missing = (_, args) => {
    if (args[1] === 'rate_limit') return '{}'
    assert.ok(!args.includes('-H'))
    return 'HTTP/2 200 OK\r\nContent-Type: application/json\r\n\r\n[{"body":"etag: faux"}]'
  }
  assert.ok(measurePollCost({ repo, run: missing, log }).rows.every((row) => row.remaining === null))
})

test('La simulation des écritures cible exclusivement un ticket créé par la mesure', () => {
  const calls = []
  let number = 40
  const run = (_, args) => {
    calls.push(args)
    if (args[1] === 'rate_limit') return '{}'
    if (args.includes('--include')) return 'HTTP/2 200 OK\n\n[]'
    if (args[1] === 'repos/acme/demo/issues') return JSON.stringify({ number: ++number })
    if (args[1].endsWith('/labels')) return '[]'
    return '[{"number":999}]'
  }
  const report = measurePollCost({ repo, write: true, run, log })
  assert.deepEqual(report.created, [41, 42, 43])
  const writes = calls.filter((args) => args.includes('POST'))
  assert.equal(writes.length, 4)
  assert.equal(writes[3][1], 'repos/acme/demo/issues/43/labels')
  assert.ok(writes[3].includes('labels[]=DSH - SuperAgent'))
  assert.ok(!calls.some((args) => args[1].includes('per_page=1')))
})

test('Un échec de lecture ou un reçu absent interrompt les autres écritures de la mesure', () => {
  const writes = []
  const run = (_, args) => {
    if (args.includes('POST')) writes.push(args[1])
    if (args.includes('--include')) return 'HTTP/2 200 OK\n\n[]'
    return '{}'
  }
  assert.throws(() => measurePollCost({ repo, write: true, run, log }), /Numéro de ticket créé/)
  assert.deepEqual(writes, ['repos/acme/demo/issues'])
  assert.throws(() => measurePollCost({ repo: 'nom/../externe', write: true, run, log }), /Usage/)
  const denied = (_, args) => args.includes('--include') ? 'HTTP/2 403 Forbidden\n\n{}' : run('', args)
  assert.throws(() => measurePollCost({ repo, write: true, run: denied, log }), /HTTP 403/)
  assert.equal(writes.length, 1)
})
