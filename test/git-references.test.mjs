import assert from 'node:assert/strict'
import test from 'node:test'
import { comparisonPaths, comparisonRoute, referencePage } from '../lib/git-references.js'
import { collectRepositoryEvents, repositoryCorrelationKey } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'

const a = 'a'.repeat(40)
const b = 'b'.repeat(40)
const now = '2026-12-17T06:00:00Z'
const copy = v => JSON.parse(JSON.stringify(v))
const config = extras => repositoryRule({ families: ['git'], delivery: 'notify', ...extras })
const batch = (journal, rule, ...events) => copy(repositoryBatch(journal, { events, coverage: {} }, rule, now))
const ref = (name, sha = a) => ({ name, commit: { sha } })

function fixture(provider) {
  const gl = provider === 'gitlab'
  const repo = gl ? 'projets/test/app' : 'demo/app'
  const base = gl ? 'projects/projets%2Ftest%2Fapp' : 'repos/demo/app'
  const env = { branches: [], tags: [], events: [], calls: [], comparison: null, fail: false }
  const request = async path => {
    env.calls.push(path)
    if (path === base) return { status: 200, data: { id: 8, path_with_namespace: repo, full_name: repo } }
    assert.ok(path.startsWith(base + '/'))
    const url = new URL(path.slice(base.length + 1), 'https://test.invalid/')
    if (url.pathname === '/events') return { status: 200, data: env.events }
    if (url.pathname === (gl ? '/members/all' : '/collaborators')) return { status: 200, data: [] }
    if (gl && ['/protected_branches', '/protected_tags'].includes(url.pathname) ||
        !gl && (url.pathname === '/rulesets' || url.pathname === '/branches' && url.searchParams.get('protected') === 'true')) {
      return { status: 200, data: [] }
    }
    if (gl ? ['/vulnerabilities', '/audit_events'].includes(url.pathname)
      : ['/code-scanning/alerts', '/dependabot/alerts', '/secret-scanning/alerts'].includes(url.pathname)) {
      return { status: 200, data: [] }
    }
    if (gl && url.pathname === '/wikis') return { status: 200, data: [] }
    if (url.pathname.includes('compare')) return env.comparison
    const page = Number(url.searchParams.get('page'))
    if (env.fail && page === 2) return { status: 503 }
    const rows = env[url.pathname.split('/').pop()].slice(100 * (page - 1), 100 * page)
    const headers = env.headers?.(url.pathname, page)
    return { status: 200, headers, data: rows.map(([name, sha]) => gl ? { name, commit: { id: sha } } : ref(name, sha)) }
  }
  let state = {}
  env.poll = async (options = {}) => {
    const original = copy(state)
    env.calls.length = 0
    const result = await collectRepositoryEvents({ provider, accountId: '35', repo, request, state, families: ['git'], ...options })
    assert.deepEqual(state, original)
    assert.equal(result.requests, env.calls.length)
    state = copy(result.state)
    return result
  }
  return env
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · deux références homonymes, retour au même commit et recréation sans journal', async () => {
    const h = fixture(provider)
    h.branches = [['__proto__', a], ['Main', b]]
    const baseline = await h.poll()
    assert.deepEqual(baseline.events, [])
    h.tags = [['main', a]]
    h.branches.push(['main', a])
    let j = {}
    for (const [sha, action] of [[a, 'created'], [b, 'pushed'], [a, 'pushed'], [b, 'pushed'], ['', 'deleted'], [a, 'created']]) {
      h.tags = sha ? [['main', sha]] : []
      h.branches = [['__proto__', a], ['Main', b], ...h.tags]
      const { events, state } = await h.poll()
      assert.deepEqual(events.map(e => e.type).sort(), ['branch', 'tag'])
      assert.ok(events.every(e => e.action === action && e.sha === sha && e.title === 'main'))
      assert.deepEqual(state.streams.branch.heads.slice(0, 2), [['__proto__', a], ['Main', b]])
      j = batch(j, config(), ...events)
      assert.deepEqual((await h.poll()).events, [])
    }
    assert.equal(j.pending.length, 12)
    assert.equal(j.duplicates, 0)
    // Hors de la famille Git, seules les protections nécessitent le nom
    // des branches et des tags. Leurs changements ne sont pas des envois.
    for (const comparisonRule of [undefined, { types: [] }]) {
      const activity = await h.poll({ families: ['activity'], comparisonRule })
      assert.deepEqual(activity.events, [])
      assert.equal(h.calls.length, 8)
      const protectedPaths = provider === 'gitlab'
        ? ['vulnerabilities', 'audit_events']
        : ['code-scanning/alerts', 'dependabot/alerts', 'secret-scanning/alerts']
      assert.deepEqual(h.calls.slice(-protectedPaths.length).map(path => path.split('?')[0].slice(h.calls[0].length + 1)), protectedPaths)
      assert.match(h.calls[1], /\/events\?/)
      assert.ok(h.calls[2].includes(provider === 'gitlab' ? '/members/all?' : '/collaborators?'))
      if (provider === 'gitlab') {
        assert.match(h.calls[4], /\/protected_branches\?/)
        assert.match(h.calls[5], /\/protected_tags\?/)
        assert.match(h.calls[3], /\/wikis\?/)
        assert.equal(new URLSearchParams(h.calls[3].split('?')[1]).get('with_content'), '1')
      } else {
        assert.match(h.calls[3], /\/branches\?protected=true&/)
        assert.match(h.calls[4], /\/rulesets\?includes_parents=true&/)
      }
    }
    await h.poll({ families: ['activity'], comparisonRule: { types: ['activity'] } })
    assert.equal(h.calls.length, 2)
    assert.match(h.calls.at(-1), /\/events\?/)
  })

  test(provider + ' · une panne ou un glissement de page ne signifie pas une suppression', async () => {
    const h = fixture(provider)
    h.branches = Array.from({ length: 102 }, (_, i) => ['ref-' + i, a])
    const { state } = await h.poll()
    assert.equal(state.streams.branch.heads.length, 102)
    h.branches[0][1] = b
    h.fail = true
    const failed = await h.poll()
    assert.match(failed.coverage.git.reason, /503/)
    assert.deepEqual(failed.state.streams.branch.heads, state.streams.branch.heads)
    assert.deepEqual(failed.events, [])
    h.fail = false
    h.branches.unshift(['ajout', b])
    const shifted = await h.poll()
    assert.match(shifted.coverage.git.reason, /invalide/)
    assert.equal(shifted.state.streams.branch.page, 1)
    assert.deepEqual(shifted.events, [])
    assert.deepEqual((await h.poll()).events.map(e => e.action), ['created', 'pushed'])
    const last = h.branches.pop()
    const missing = await h.poll()
    assert.match(missing.coverage.git.reason, /confirmer/)
    assert.deepEqual(missing.events, [])
    h.branches.push(last)
    assert.deepEqual((await h.poll()).events, [])
    h.branches.pop()
    assert.deepEqual((await h.poll()).events, [])
    assert.deepEqual((await h.poll()).events.map(e => [e.action, e.branch]), [['deleted', 'ref-101']])
  })

  test(provider + ' · filtrer un renommage après quota, sans transmettre le nom de branche', async () => {
    const h = fixture(provider)
    const rule = config({ paths: ['src/*'] })
    const poll = () => h.poll({ comparisonRule: rule })
    h.branches = [['secret/local', a]]
    await poll()
    h.branches[0][1] = b
    h.comparison = { status: 429, headers: { 'retry-after': '83' } }
    const limited = await poll()
    assert.equal(limited.retryAfterSec, 83)
    assert.deepEqual(limited.events, [])
    assert.equal(limited.state.comparisons.length, 1)
    assert.match(limited.coverage.git.reason, /attente/)
    h.comparison = { status: 503 }
    assert.deepEqual((await poll()).events, [])
    h.comparison = { status: 200, data: provider === 'github'
      ? { base_commit: { sha: a }, merge_base_commit: { sha: a }, commits: [{ sha: b }],
        files: [{ previous_filename: 'src/avant', filename: 'docs/apres' }] }
      : { commit: { id: b }, diffs: [{ old_path: 'src/avant', new_path: 'docs/apres' }] } }
    const result = await poll()
    const url = h.calls.find(c => c.includes('compare'))
    assert.ok(url.endsWith(provider === 'github' ? '/compare/' + a + '...' + b
      : '/repository/compare?from=' + a + '&to=' + b + '&straight=true'))
    assert.equal(result.state.comparisons.length, 0)
    assert.equal(result.events.length, 1)
    assert.equal(batch({}, rule, ...result.events).pending.length, 1)
    assert.deepEqual((await poll()).events, [])
    h.branches[0][1] = a
    h.comparison = { status: 403 }
    const denied = await poll()
    assert.match(denied.coverage.git.reason, /403/)
    assert.equal(batch({}, rule, ...denied.events).pending.length, 0)
    const earlier = repositoryBatch({}, limited, rule, now)
    assert.equal(earlier.coverageGaps, undefined, 'Le quota reporte encore la comparaison')
    const incomplete = repositoryBatch(earlier, denied, rule, now)
    assert.equal(incomplete.coverageGaps[0].code, 'comparison')
    const later = repositoryBatch(incomplete, await poll(), rule, now)
    assert.deepEqual(later.coverageGaps, incomplete.coverageGaps)
    assert.doesNotMatch(JSON.stringify(later.coverageGaps), /secret|local/)
  })

  test(provider + ' · un relevé incorrect préserve les positions validées', async () => {
    const h = fixture(provider)
    h.tags = [['stable', a]]
    const initial = await h.poll()
    for (const bad of [[['a', a], ['a', b]], [['/a', b]], [['a', 'abc']], [['a', '0'.repeat(40)]]]) {
      h.tags = bad
      const result = await h.poll()
      assert.deepEqual(result.state.streams.tag.heads, initial.state.streams.tag.heads)
      assert.deepEqual(result.events, [])
      assert.match(result.coverage.git.reason, /invalide/)
    }
  })
}

function signal(source, id, fields = {}) {
  const e = { provider: 'github', projectId: '4', host: 'github.com', type: 'branch', family: 'git',
    id, resourceId: id, branch: 'main', at: now, sha: b, action: 'pushed', source, ...fields }
  return { ...e, correlationKey: repositoryCorrelationKey(e) }
}

test('Le journal, le relais et le relevé ne livrent qu’une fois, dans les six ordres', () => {
  const channels = ['snapshot', 'event', 'webhook']
  for (const first of channels) for (const last of channels.filter(c => c !== first)) {
    const order = [first, channels.find(c => c !== first && c !== last), last]
    let j = {}
    for (const source of order) j = batch(j, config(), signal(source, source))
    assert.equal(j.pending.length, 1)
    assert.equal(j.duplicates, 2)
    assert.equal(j.transitions[0].channels, 7)
  }
})

test('Les champs des trois sources peuvent se compléter sous la même règle sans lever une exclusion', () => {
  const rule = config({ paths: ['src/*'], excludeActors: ['admin'], bots: false, pushKinds: ['forced'] })
  const start = batch({}, rule, signal('snapshot', 'liste', { paths: ['doc/a', 'src/b'] }))
  assert.equal(start.pending.length, 0)
  assert.match(start.decisions[0].reason, /Auteur/)
  for (const actor of ['eve', 'admin', 'robot[bot]']) {
    const mid = batch(start, rule, signal('event', 'journal', { actor }))
    const end = batch(mid, rule, signal('webhook', 'relais', { actor, pushKind: 'forced' }))
    assert.equal(mid.pending.length, 0)
    assert.equal(end.pending.length, actor === 'eve' ? 1 : 0)
    assert.equal(end.decisions.length, 1)
  }
  assert.equal(batch(start, config(), signal('event', 'autre', { actor: 'eve' })).pending.length, 0)
})

test('Un aller-retour observé alternativement par le relais et la liste reste visible', () => {
  const rule = config()
  const start = batch({}, rule, signal('webhook', '1'))
  const mid = batch(start, rule, signal('snapshot', '2', { sha: a }))
  const end = batch(mid, rule, signal('webhook', '3'))
  assert.equal(end.pending.length, 3)
  assert.equal(batch(end, rule, signal('webhook', '4')).pending.length, 3)
  assert.equal(batch(end, rule, signal('snapshot', '5')).pending.length, 3)
})

test('Une comparaison incertaine ne satisfait aucun filtre de chemin', () => {
  const event = signal('snapshot', '1', { before: a })
  const data = { commits: [{ sha: b }], base_commit: { sha: a }, merge_base_commit: { sha: a }, files: [{ filename: 'src/a' }] }
  assert.equal(comparisonRoute({ ...event, before: '../autre' }), '')
  assert.equal(comparisonPaths({ ...data, merge_base_commit: { sha: b } }, event), null)
  assert.equal(comparisonPaths({ ...data, files: Array(300).fill(data.files[0]) }, event), null)
  assert.equal(comparisonPaths({ commit: { id: b }, diffs: [], compare_timeout: true }, { ...event, provider: 'gitlab' }), null)
})

test('Une file de comparaison occupée garde les anciennes têtes jusqu’à libération du budget', () => {
  const rows = [ref('a', b), ref('b', b)]
  const stream = { ready: true, heads: [['a', a], ['b', a]] }
  const state = { comparisons: Array(499).fill({}) }
  const read = () => referencePage(stream, 'branch', rows, 1, false, { state, compare: true, now })
  assert.deepEqual(read().map(e => e.branch), ['a'])
  assert.deepEqual(stream.heads, [['a', b], ['b', a]])
  assert.equal(stream.remaining, 1)
  state.comparisons = []
  assert.deepEqual(read().map(e => e.branch), ['b'])
  assert.equal(stream.remaining, 0)
})

test('Un identifiant nul dans un envoi GitHub désigne la création ou la suppression', async () => {
  const h = fixture('github')
  await h.poll()
  for (const [head, before, action] of [[a, '0'.repeat(40), 'created'], ['0'.repeat(40), a, 'deleted']]) {
    h.events.push({ id: h.events.length + 1, type: 'PushEvent', payload: { ref: 'refs/heads/main', head, before } })
    h.branches = action === 'created' ? [['main', a]] : []
    const { events } = await h.poll()
    assert.deepEqual(events.map(e => e.action), [action, action])
    assert.equal(batch({}, config(), ...events).pending.length, 1)
  }
})

test('Un relevé volumineux avance par lots sans abandonner les changements suivants', () => {
  const stream = { ready: true }
  const rows = Array.from({ length: 305 }, (_, i) => ref('lot/' + i))
  const poll = () => referencePage(stream, 'branch', rows, 1, false, { state: {}, now })
  const first = poll()
  assert.equal(stream.remaining, 5)
  assert.equal(first.length, 300)
  const second = poll()
  assert.equal(second.length, 5)
  assert.equal(new Set([...first, ...second].map(e => e.id)).size, 305)
  assert.deepEqual(poll(), [])
  assert.throws(() => referencePage(stream, 'tag', Array.from({ length: 10001 }, (_, i) => ref('r' + i)), 1, false, { state: {}, now }), /Limite/)
  assert.equal(stream.heads.length, 305)
})

for (const [type, list, nom] of [['branch', 'branches', 'branche'], ['tag', 'tags', 'tag']]) {
  test('GitLab · aucun changement de ' + nom + ' sur une liste tronquée ou incohérente', async () => {
    const h = fixture('gitlab')
    const original = [['main', a], ['stable', b]]
    h[list] = original
    await h.poll()
    for (const total of ['2', '0', '-1', 'inconnu']) {
      h[list] = [['main', b]]
      h.headers = path => path.endsWith('/' + list)
        ? { 'x-page': '1', 'x-total-pages': '1', 'x-total': total, 'x-next-page': '' } : {}
      const broken = await h.poll()
      assert.deepEqual(broken.events, [])
      assert.deepEqual(broken.state.streams[type].heads, original)
      assert.equal(broken.coverage.git.status, 'partial')
      assert.match(broken.coverage.git.reason, /invalide/)
    }
    h[list] = original
    h.headers = undefined
    assert.deepEqual((await h.poll()).events, [])
    h[list] = []
    h.headers = () => ({ 'x-total': '0', 'x-total-pages': '0', 'x-next-page': '' })
    assert.deepEqual((await h.poll()).events.map(e => [e.action, e.title]), [['deleted', 'main'], ['deleted', 'stable']])
  })

  test('GitLab · les totaux de ' + nom + ' restent cohérents à travers une reprise en page 2', async () => {
    const h = fixture('gitlab')
    const original = Array.from({ length: 102 }, (_, i) => ['ref-' + i, a])
    h[list] = original
    await h.poll()
    h[list] = [...original.slice(0, 100), ['modification', b]]
    for (const [first, second] of [
      [{ 'x-total': '102' }, { 'x-total': '101' }],
      [{ 'x-total': '102' }, {}],
      [{ 'x-total-pages': '3' }, { 'x-total-pages': '2' }],
      [{ 'x-total-pages': '3' }, {}],
    ]) {
      h.headers = (path, page) => path.endsWith('/' + list)
        ? { 'x-next-page': page === 1 ? '2' : '', ...(page === 1 ? first : second) } : {}
      h.fail = true
      const failed = await h.poll()
      assert.equal(failed.state.streams[type].page, 2)
      h.fail = false
      const retry = await h.poll()
      assert.deepEqual(retry.events, [])
      assert.match(retry.coverage.git.reason, /invalide/)
      const stream = retry.state.streams[type]
      assert.deepEqual(stream.heads, original)
      assert.equal(stream.page, 1)
      assert.equal(stream.staged, undefined)
      assert.equal(stream.total, undefined)
      assert.equal(stream.totalPages, undefined)
    }
    h.headers = (path, page) => path.endsWith('/' + list) && page === 1
      ? { 'x-total': '101', 'x-total-pages': '2' } : {}
    assert.deepEqual((await h.poll()).events.map(e => e.title), ['modification'])
    assert.deepEqual((await h.poll()).events.map(e => e.title), ['ref-100', 'ref-101'])
  })

  for (const provider of ['github', 'gitlab']) {
    test(provider + ' · exclusions sur un envoi de ' + nom + ' sans auteur dans le journal', async () => {
      const h = fixture(provider)
      await h.poll()
      h.events = [{ id: 22, created_at: now, ...(provider === 'gitlab'
        ? { push_data: { action: 'pushed', ref: 'main', ref_type: type, commit_to: b } }
        : { type: 'PushEvent', payload: { ref: 'refs/' + (type === 'tag' ? 'tags' : 'heads') + '/main', head: b } }) }]
      const { events } = await h.poll()
      assert.equal(events.length, 1)
      const [event] = events
      assert.equal(event.type, type)
      assert.equal(event.source, 'event')
      assert.equal(batch({}, config(), event).pending.length, 1)
      for (const [options, actor, bot, expected] of [
        [{ excludeActors: ['alice'] }, 'alice', false, 0],
        [{ excludeActors: ['alice'] }, 'bob', false, 1],
        [{ bots: false }, 'robot', true, 0],
        [{ bots: false, trustedBots: ['robot'] }, 'robot', true, 1],
      ]) {
        const rule = config(options)
        const relay = { ...event, id: 'relais', source: 'webhook', actor, bot }
        const waiting = batch({}, rule, event)
        assert.equal(waiting.pending.length, 0)
        assert.match(waiting.decisions[0].reason, /Auteur/)
        for (const result of [batch(waiting, rule, relay), batch(batch({}, rule, relay), rule, event)]) {
          assert.equal(result.pending.length, expected)
          assert.equal(result.decisions.length, 1)
          assert.equal(result.duplicates, 1)
        }
      }
    })
  }
}
