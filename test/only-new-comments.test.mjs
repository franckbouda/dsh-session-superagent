import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { mergeFilters, normalizeFilters } from '../lib/watch.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-only-new-comments-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('only-new-comments.test.mjs')

const mod = await import('../lib/index.js?only-new-comments=' + Date.now())
const { __test } = mod

// Des dates relatives à l’heure actuelle, pour éviter que la fenêtre d’oubli de 30 jours de pruneSeen ne vide d’abord les seen du test.
const NOW = Date.now()
const atDay = (offset) => new Date(NOW + offset * 86400000).toISOString()
const BASE = atDay(-4)
const OLD = atDay(-3)
const NEW = atDay(-2)
const NEWER = atDay(-1)
const PUSH = atDay(0)

const ctx = {
  agents: { get: () => ({ status: 'idle' }), currentInitiator: () => ({ id: 'session-only-comments' }) },
  get: () => null,
}

function makeEntry(number = 1, extra = {}) {
  return {
    id: 'acme/comments#session-only-comments',
    repo: 'acme/comments', provider: 'github', sessionId: 'session-only-comments',
    enabled: true, observe: true, seen: {}, cursor: BASE, lastReported: {}, wakeTimes: [],
    filters: { ...normalizeFilters(), onlyNewComments: true },
    ...extra,
  }
}

function makeItem(number = 1, extra = {}) {
  return {
    number, title: 'Ticket ' + number, state: 'open', updated_at: PUSH,
    user: { login: 'octocat' }, labels: [], assignees: [], comments: 0,
    html_url: 'https://github.com/acme/comments/issues/' + number,
    ...extra,
  }
}

function parsed(items, etag = 'W/"next"') {
  return { status: 200, etag, body: JSON.stringify(items) }
}

function graphReply(number, comments) {
  return {
    data: {
      repository: {
        i0: {
          number,
          comments: { totalCount: comments.length, nodes: comments.map((at, index) => ({ author: { login: 'octocat' }, createdAt: at, databaseId: index + 1 })) },
          timelineItems: { nodes: [] },
        },
      },
    },
  }
}

function githubDeps({ discussion = [], review = [], reviewError = false } = {}) {
  const calls = []
  return {
    calls,
    ghRun: async (_file, args) => {
      calls.push(args)
      if (args.includes('graphql')) return { code: 0, stdout: JSON.stringify(graphReply(1, discussion)), stderr: '' }
      if (args.some((arg) => String(arg).includes('/pulls/'))) {
        if (reviewError) return { code: 1, stdout: '', stderr: 'review unavailable' }
        return { code: 0, stdout: JSON.stringify(review.map((at, index) => ({ created_at: at, id: 100 + index }))), stderr: '' }
      }
      if (args.some((arg) => String(arg).includes('/issues/'))) {
        return { code: 0, stdout: discussion.length ? JSON.stringify({ login: 'octocat', at: discussion.at(-1) }) : 'null', stderr: '' }
      }
      throw new Error('appel gh inattendu : ' + args.join(' '))
    },
  }
}

async function poll(entry, items, deps) {
  await __test.pollWithItems(ctx, entry, 60000, parsed(items), null, deps)
}

test('normalizeFilters / mergeFilters conservent le booléen onlyNewComments et les mises à jour partielles', () => {
  assert.equal(normalizeFilters().onlyNewComments, false)
  assert.equal(normalizeFilters({ onlyNewComments: true }).onlyNewComments, true)
  assert.equal(normalizeFilters({ onlyNewComments: 1 }).onlyNewComments, false)
  const merged = mergeFilters({ labels: ['bug'], onlyNewComments: true }, { onlyAssigned: true })
  assert.equal(merged.onlyNewComments, true)
  assert.deepEqual(merged.labels, ['bug'])
  assert.equal(mergeFilters(merged, { onlyNewComments: false }).onlyNewComments, false)
})

test('onlyNewComments : sans commentaire, pas de réveil et ni seen ni cursor avancés', async () => {
  const entry = makeEntry()
  await poll(entry, [makeItem()], githubDeps())
  assert.equal(entry.deferReason, null)
  assert.equal(entry.filterCounts['aucun nouveau commentaire'], 1)
  assert.deepEqual(entry.seen, {})
  assert.equal(entry.cursor, BASE)
})

test('onlyNewComments : un push ou un changement d’étiquette qui ne met à jour que updated_at ne réveille pas', async () => {
  const entry = makeEntry()
  await poll(entry, [makeItem(1, { labels: [{ name: 'priority' }] })], githubDeps())
  assert.equal(entry.deferReason, null)
  assert.deepEqual(entry.seen, {})
  assert.equal(entry.cursor, BASE)
})

test('#99 onlyNewComments : renommer une issue ne rend pas son dernier commentaire nouveau', async () => {
  const entry = makeEntry(1, { watermarkVersion: 2, round: 0, obs: {} })
  const item = makeItem(1, { comments: 1, updated_at: OLD })
  const deps = githubDeps({ discussion: [OLD] })
  await poll(entry, [item], deps)
  assert.equal(entry.deferReason, 'observe', 'Le commentaire établit le curseur initial')
  const round = entry.round

  await poll(entry, [{ ...item, title: 'Nouveau titre', updated_at: PUSH }], deps)

  assert.equal(entry.deferReason, null)
  assert.equal(entry.round, round)
})

test('onlyNewComments : un ancien discussion comment ne réveille pas', async () => {
  const entry = makeEntry(1, { seen: { 1: OLD }, cursor: BASE })
  await poll(entry, [makeItem()], githubDeps({ discussion: [OLD] }))
  assert.equal(entry.deferReason, null)
  assert.equal(entry.obs['issue:1'].delivered, null)
  assert.deepEqual(entry.seen, { 1: OLD })
  assert.equal(entry.cursor, BASE)
})

test('onlyNewComments : un nouveau discussion comment réveille et pousse le watermark jusqu’à l’heure du commentaire', async () => {
  const entry = makeEntry()
  await poll(entry, [makeItem()], githubDeps({ discussion: [NEW] }))
  assert.equal(entry.deferReason, 'observe')
  assert.ok(entry.obs['issue:1'].observedRound)
  assert.match(entry.obs['issue:1'].cursor, /^c:/)
})

test('onlyNewComments : GitHub prend les plus récents parmi PR discussion et review comments ; la review peut pousser le watermark', async () => {
  const entry = makeEntry()
  const deps = githubDeps({ discussion: [OLD], review: [NEWER] })
  await poll(entry, [makeItem(1, { pull_request: {} })], deps)
  assert.equal(entry.deferReason, 'observe')
  assert.ok(entry.obs['issue:1'].observedRound)
  assert.match(entry.obs['issue:1'].cursor, /^c:/)
  assert.ok(deps.calls.some((args) => args.some((arg) => String(arg).includes('/pulls/1/comments'))), 'doit interroger les PR review comments')
})

test('onlyNewComments v2 : le deuxième commentaire du même timestamp reste candidate grâce au comptage', async () => {
  const entry = makeEntry(1, { watermarkVersion: 2, round: 0, obs: {}, observe: true })
  await poll(entry, [makeItem(1, { comments: 1 })], githubDeps({ discussion: [NEW] }))
  assert.equal(entry.deferReason, 'observe')
  const firstRound = entry.round
  await poll(entry, [makeItem(1, { comments: 2 })], githubDeps({ discussion: [NEW, NEW] }))
  assert.equal(entry.deferReason, 'observe', 'le deuxième commentaire de la même seconde ne doit pas être jugé ancienne')
  assert.ok(entry.round > firstRound)
})

test('onlyNewComments v2 : les review id ne masquent pas les ajouts discussion de la même seconde', async () => {
  const entry = makeEntry(1, { watermarkVersion: 2, round: 0, obs: {}, observe: true })
  await poll(entry, [makeItem(1, { pull_request: {}, comments: 1 })], githubDeps({ discussion: [NEW], review: [NEW] }))
  const firstRound = entry.round
  await poll(entry, [makeItem(1, { pull_request: {}, comments: 2 })], githubDeps({ discussion: [NEW, NEW], review: [NEW] }))
  assert.equal(entry.deferReason, 'observe')
  assert.ok(entry.round > firstRound, 'le changement discussion doit entrer dans l’empreinte du canal indépendant')
})

test('onlyNewComments v2 : le repli GraphQL→REST et le rétablissement GraphQL suivant ne produisent pas de nouveau contenu', async () => {
  const entry = makeEntry(1, { watermarkVersion: 2, round: 0, obs: {}, observe: true })
  const fallback = {
    ghRun: async (_file, args) => {
      if (args.includes('graphql')) return { code: 1, stdout: '', stderr: 'temporary' }
      if (args.some((arg) => String(arg).includes('/pulls/'))) return { code: 0, stdout: JSON.stringify([{ created_at: NEW, id: 100 }]) }
      return { code: 0, stdout: JSON.stringify({ login: 'octocat', at: NEW }), stderr: '' }
    },
  }
  await poll(entry, [makeItem(1, { pull_request: {}, comments: 1 })], fallback)
  const firstRound = entry.round
  await poll(entry, [makeItem(1, { pull_request: {}, comments: 1 })], githubDeps({ discussion: [NEW], review: [NEW] }))
  assert.equal(entry.deferReason, null, 'le rétablissement du chemin de sonde n’est pas un nouveau commentaire')
  assert.equal(entry.round, firstRound)
})

test('onlyNewComments : l’échec de requête des commentaires est compté à part ; pas de réveil, pas d’avancée du watermark, retry forcé au cycle suivant', async () => {
  const entry = makeEntry(1, { etag: 'W/"old"' })
  const deps = { ghRun: async () => ({ code: 1, stdout: '', stderr: 'boom' }) }
  await poll(entry, [makeItem()], deps)
  assert.equal(entry.deferReason, null)
  assert.equal(entry.filterCounts['lecture des commentaires en échec'], 1)
  assert.equal(entry.filterCounts['aucun nouveau commentaire'], undefined)
  assert.deepEqual(entry.seen, {})
  assert.equal(entry.cursor, BASE)
  assert.equal(entry.etag, undefined, 'ne pas soumettre l’ETag, sinon le 304 du cycle suivant avalerait l’échec')
})

test('onlyNewComments : une réponse vide des commentaires GitHub est un échec de récupération, pas une absence de commentaires', async () => {
  const entry = makeEntry()
  const deps = {
    ghRun: async (_file, args) => args.includes('graphql')
      ? { code: 1, stdout: '', stderr: 'graphql down' }
      : { code: 0, stdout: '', stderr: '' },
  }
  await poll(entry, [makeItem()], deps)
  assert.equal(entry.deferReason, null)
  assert.equal(entry.filterCounts['lecture des commentaires en échec'], 1)
  assert.equal(entry.filterCounts['aucun nouveau commentaire'], undefined)
  assert.deepEqual(entry.seen, {})
  assert.equal(entry.cursor, BASE)
  assert.equal(entry.etag, undefined)
})

test('onlyNewComments : Gitee prend les plus récents parmi les deux types de commentaires PR discussion et review', async () => {
  const entry = makeEntry(8, { id: 'gitee:acme/comments#session-only-comments', provider: 'gitee' })
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    const review = url.includes('comment_type=pr_comment')
    const body = review
      ? [{ id: 2, created_at: NEWER, user: { login: 'reviewer' }, body: 'review' }]
      : [{ id: 1, created_at: OLD, user: { login: 'discusser' }, body: 'discussion' }]
    return { ok: true, status: 200, text: async () => JSON.stringify(body) }
  }
  await poll(entry, [makeItem(8, { pull_request: {} })], { fetchImpl })
  assert.equal(entry.deferReason, 'observe')
  assert.ok(entry.obs['issue:8'].observedRound)
  assert.match(entry.obs['issue:8'].cursor, /^c:/)
  assert.ok(calls.some((url) => url.includes('/pulls/8/comments?per_page=100')), 'doit y avoir une pull discussion')
  assert.ok(calls.some((url) => url.includes('/pulls/8/comments?comment_type=pr_comment')), 'doit y avoir une PR review')
})

test('onlyNewComments : un nouveau commentaire sur la issue discussion Gitee réveille et passe par le point d’arrivée issues', async () => {
  const entry = makeEntry(9, { id: 'gitee:acme/comments#session-only-comments', provider: 'gitee' })
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    return { ok: true, status: 200, text: async () => JSON.stringify([{ id: 1, created_at: NEW, user: { login: 'discusser' } }]) }
  }
  await poll(entry, [makeItem(9)], { fetchImpl })
  assert.equal(entry.deferReason, 'observe')
  assert.ok(entry.obs['issue:9'].observedRound)
  assert.match(entry.obs['issue:9'].cursor, /^c:/)
  assert.ok(calls.some((url) => url.includes('/issues/9/comments?per_page=100')))
  assert.ok(calls.every((url) => !url.includes('comment_type=pr_comment')), 'une issue ordinaire ne doit pas interroger les PR review')
})

test('onlyNewComments : quand la discussion Gitee compte exactement 500 commentaires, le réveil est possible après confirmation que la page 6 est vide', async () => {
  const entry = makeEntry(500, { id: 'gitee:acme/comments#session-only-comments', provider: 'gitee', seen: { 500: OLD } })
  const pages = []
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    pages.push(page)
    const comments = page <= 5 ? Array.from({ length: 100 }, (_, index) => ({
      id: (page - 1) * 100 + index + 1,
      created_at: page === 5 && index === 99 ? NEW : OLD,
      user: { login: 'reader' },
    })) : []
    return { ok: true, status: 200, text: async () => JSON.stringify(comments) }
  }
  await poll(entry, [makeItem(500)], { fetchImpl })
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6])
  assert.equal(entry.deferReason, 'observe')
  assert.ok(entry.obs['issue:500'].observedRound)
  assert.equal(entry.filterCounts['lecture des commentaires en échec'], undefined)
})

test('onlyNewComments : quand la discussion Gitee dépasse 500 commentaires, retry comme un échec de récupération ; sans feindre d’avoir vu le plus récent', async () => {
  const entry = makeEntry(501, { id: 'gitee:acme/comments#session-only-comments', provider: 'gitee', seen: { 501: OLD } })
  const pages = []
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    pages.push(page)
    const comments = Array.from({ length: 100 }, (_, index) => ({
      id: (page - 1) * 100 + index + 1, created_at: OLD, user: { login: 'old' }, body: 'old',
    }))
    return { ok: true, status: 200, text: async () => JSON.stringify(comments) }
  }
  await poll(entry, [makeItem(501)], { fetchImpl })
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6])
  assert.equal(entry.deferReason, null)
  assert.equal(entry.filterCounts['lecture des commentaires en échec'], 1)
  assert.equal(entry.filterCounts['aucun nouveau commentaire'], undefined)
  assert.deepEqual(entry.seen, { 501: OLD })
  assert.equal(entry.cursor, BASE)
})

test('onlyNewComments : pending n’est pas repassé quand il n’y a pas de nouveau commentaire ; les données pending sont préservées', async () => {
  const pending = { 1: { tries: 1, first: OLD, at: OLD } }
  const entry = makeEntry(1, { pending, seen: { 1: OLD } })
  await poll(entry, [makeItem()], githubDeps({ discussion: [OLD] }))
  assert.equal(entry.deferReason, null)
  assert.deepEqual(entry.pending, pending)
  assert.deepEqual(entry.seen, { 1: OLD })
  assert.equal(entry.cursor, BASE)
})

test('onlyNewComments : quand le même lot contient d’autres fresh, pending ne doit pas en profiter pour repasser d’anciens commentaires', async () => {
  const pending = { 2: { tries: 1, first: OLD, at: OLD } }
  const entry = makeEntry(1, { observe: false, pending, seen: { 2: OLD }, batchLimit: 5 })
  const state = __test.readState()
  state.watchers[entry.id] = entry
  __test.writeState(state)
  const calls = []
  const deps = {
    ghRun: async (_file, args) => {
      calls.push(args)
      if (!args.includes('graphql')) throw new Error('deux issues ne doivent pas interroger les PR review')
      return {
        code: 0, stderr: '',
        stdout: JSON.stringify({ data: { repository: {
          i0: { number: 1, comments: { nodes: [{ author: { login: 'a' }, createdAt: NEW }] }, timelineItems: { nodes: [] } },
          i1: { number: 2, comments: { nodes: [{ author: { login: 'b' }, createdAt: OLD }] }, timelineItems: { nodes: [] } },
        } } }),
      }
    },
    wake: async (_ctx, _session, message, done) => {
      calls.push(message)
      done({ ok: true })
    },
  }
  await poll(entry, [makeItem(1), makeItem(2)], deps)
  const message = String(calls.at(-1))
  assert.match(message, /Ticket 1/)
  assert.ok(!message.includes('Ticket 2'), 'le pending d’ancien commentaire ne doit pas en profiter pour repasser à cause d’un autre fresh : ' + message)
  assert.deepEqual(entry.pending[2], pending[2], 'le pending n’ayant pas passé le filtre nouveau commentaire doit être préservé')
})

test('le mode ordinaire n’est pas affecté par les requêtes et le filtrage onlyNewComments', async () => {
  const entry = makeEntry(1, { filters: normalizeFilters() })
  await poll(entry, [makeItem()], { ghRun: async () => { throw new Error('le mode ordinaire ne doit pas interroger les commentaires') } })
  assert.equal(entry.deferReason, 'observe')
  assert.ok(entry.obs['issue:1'].observedRound)
  assert.match(entry.obs['issue:1'].cursor, /^h:/)
})
