// Issue #6 — tests hors-ligne du rapport de sync amont (fonctions pures +
// cas inversés, conformément à AGENTS.md : code pur = tests + cas inversés).
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseCompare, extractHardcodedStrings, markInFork, buildReport, renderReport,
  DEFAULT_UPSTREAM_URL,
} from '../scripts/sync-upstream.mjs'

test('parseCompare : normalise le payload GitHub compare', () => {
  const c = parseCompare({
    status: 'behind', ahead_by: 2, behind_by: 5,
    commits: [{ sha: 'abc123def456', commit: { message: 'feat: x\n\ncorps' } }],
    files: [{ filename: 'lib/a.js', status: 'modified', additions: 3, deletions: 1 }],
  })
  assert.equal(c.status, 'behind')
  assert.equal(c.behindBy, 5)
  assert.equal(c.aheadBy, 2)
  assert.equal(c.commits[0].sha, 'abc123def456')
  assert.equal(c.commits[0].message, 'feat: x', 'message = première ligne')
  assert.equal(c.files[0].filename, 'lib/a.js')
  assert.equal(c.files[0].additions, 3)
})

test('parseCompare : cas inversés — payload vide/cassé ne jette jamais', () => {
  for (const bad of [null, undefined, {}, 'nope', []]) {
    const c = parseCompare(bad)
    assert.equal(c.behindBy, 0)
    assert.deepEqual(c.commits, [])
    assert.deepEqual(c.files, [])
  }
})

test('extractHardcodedStrings : littéraux zh avec numéros de ligne (3 styles de quotes)', () => {
  const src = [
    `const a = '仓库没有新动静'`,
    `const b = 'plain ascii'`,
    `const c = "文案 double"`,
    'const d = `文案 backtick`',
    `const e = ''`,
    `function f() { return 'ok' }`,
  ].join('\n')
  const out = extractHardcodedStrings(src)
  assert.deepEqual(out.map((s) => s.text), ['仓库没有新动静', '文案 double', '文案 backtick'])
  assert.deepEqual(out.map((s) => s.line), [1, 3, 4])
})

test('extractHardcodedStrings : cas inversés — source vide/cassée', () => {
  assert.deepEqual(extractHardcodedStrings(''), [])
  assert.deepEqual(extractHardcodedStrings(null), [])
  assert.deepEqual(extractHardcodedStrings(42), [])
})

test('markInFork : chaîne identique côté fork → inFork ; modifiée côté fork → false', () => {
  const strings = extractHardcodedStrings(`const a = '仓库没有新动静'\nconst b = '文本 amont'`)
  const fork = `const a = '仓库没有新动静'\nconst b = 'autre chose'`
  const marked = markInFork(strings, fork)
  assert.equal(marked[0].inFork, true, 'identique côté fork')
  assert.equal(marked[1].inFork, false, 'modifié côté fork')
})

test('markInFork : cas inversés — entrées cassées', () => {
  assert.deepEqual(markInFork(null, 'x'), [])
  assert.deepEqual(markInFork([], null), [])
})

test('buildReport : le résumé compte fichiers/chaînes/sans-conflit', () => {
  const report = buildReport({
    behindBy: 1, aheadBy: 11,
    commits: [{ sha: 'abc1234567', message: 'feat: y' }],
    fileReports: [
      { filename: 'lib/x.js', status: 'modified', strings: [{ line: 3, text: '文案', inFork: true }] },
      { filename: 'lib/y.js', status: 'added', strings: [{ line: 1, text: '文本', inFork: false }] },
    ],
  })
  assert.equal(report.summary.filesChanged, 2)
  assert.equal(report.summary.hardcodedStrings, 2)
  assert.equal(report.summary.translatableWithoutConflict, 1)
})

test('renderReport : behind=0 → « Rien à syncer »', () => {
  const text = renderReport(buildReport({ behindBy: 0 }))
  assert.ok(text.includes('Rien à syncer'))
})

test('renderReport : behind>0 → commits + chaînes + marqueur [fork]', () => {
  const report = buildReport({
    behindBy: 2, aheadBy: 0,
    commits: [{ sha: 'abc1234567890', message: 'feat: z' }],
    fileReports: [{ filename: 'lib/x.js', status: 'modified', strings: [{ line: 3, text: '文案', inFork: true }] }],
  })
  const text = renderReport(report)
  assert.ok(text.includes('abc1234'))
  assert.ok(text.includes('lib/x.js'))
  assert.ok(text.includes('[fork]'))
  assert.ok(text.includes('PR humaine'))
})

test('DEFAULT_UPSTREAM_URL pointe vers le vrai amont', () => {
  assert.equal(DEFAULT_UPSTREAM_URL, 'https://github.com/MYCF711/dsh-session-superagent.git')
})
