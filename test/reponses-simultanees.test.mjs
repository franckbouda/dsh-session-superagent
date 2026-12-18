import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { tempDir } from './fixtures/tmpdir.mjs'
import { issueCursor } from '../lib/rooms/data-provider.js'
import { completeRuntimeTicket } from '../lib/rooms/modular-runtime.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-tiers-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
globalThis.fetch = async () => { throw new Error('Réseau interdit') }
process.env.DSH_SUPERAGENT_WAKE_WINDOW_MS = '50'
const { apply, __test: api } = await import('../lib/index.js')
const at = '2026-03-01T10:00:00Z'
const label = 'SuperAgent:traité'
const key = 'issue:7'
const original = { number: 7, title: 'Billet', body: 'Texte', user: { login: 'auteur' },
  comments: 1, state: 'open', labels: [label], updated_at: at }
const position = item => issueCursor(item, { ackLabel: label })
const note = (login, id, bot = false) => ({
  id, created_at: '2026-03-01T10:00:15Z', user: { login, type: bot ? 'Bot' : 'User' },
  author: { username: login, bot }, body: 'CORPS_PRIVE',
})
const mine = note('lecteur', 3)
const third = note('camille', 2)
const first = { ...note('lecteur', 1), created_at: at }

async function fixture(provider, mode = 'inline', options = {}) {
  process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-simultane-')
  const project = [], worker = [], requests = []
  const owner = { id: 'projet', status: 'idle', followup(message) { project.push(message.content[0].text) } }
  const ctx = {
    agents: { get: id => id === owner.id ? owner : null, currentInitiator: () => owner },
    sessionController: { async resolveAgent(id) {
      return { agent: { id, status: 'idle', cancel() {}, followup: message => worker.push(message) } }
    } },
    tools: { register() {} }, webServer: { register() {} }, get: () => null, inject() {}, effect: fn => fn(), on() {},
  }
  apply(ctx, { locale: 'fr' })
  const id = (provider === 'gitlab' ? 'gitlab:' : '') + 'lab/app#projet'
  const thread = provider + ':lab/app#7'
  const ticketId = 'ticket:' + thread
  const handled = { cursor: position({ ...original, ...options.before }), at, round: 2 }
  const w = { id, provider, repo: 'lab/app', sessionId: owner.id, createdAt: at,
    filters: { skipBots: true }, executionMode: mode, enabled: true, intervalSec: 60,
    history: [], wakeTimes: [], ackLabel: label, watermarkVersion: 2, round: 2,
    obs: { [key]: { handled, cursor: handled.cursor, round: 2, retries: 0 } } }
  api.writeState({ watchers: { [id]: w } })
  await api.recordRuntimeDelivery(w, { ...original, cursor: 'première-version' }, ctx)
  await api.mutateRuntime(state => completeRuntimeTicket(state, ticketId, {
    reason: options.reason || 'completed', mode, eventId: 'ack:' + w.id + ':7:' + at,
    executor: { start() {}, prompt() {}, status() {}, async stop() { return { ok: true } } },
  }))
  const ticket = () => api.readState().tickets[ticketId]
  const live = () => api.readState().watchers[id]
  const poll = async (after, notes = [first, third, mine], extra = {}) => {
    const item = { ...original, updated_at: mine.created_at, comments: notes.length, ...after }
    const deps = {
      wake(ctx, target, text, done) { assert.equal(target, owner.id); project.push(text); done({ ok: true }) },
      async fetchLastComments(repo, items) {
        for (const row of items) row.lastComment = { login: 'lecteur', at: mine.created_at, self: true }
      },
      async commentPage(path) {
        requests.push(path)
        if (provider === 'gitlab') {
          assert.match(path, /^projects\/lab%2Fapp\/issues\/7\/notes\?/)
          assert.match(path, /sort=desc/)
        } else assert.match(path, /^repos\/lab\/app\/issues\/7\/comments\?/)
        return { status: 200, data: provider === 'gitlab' ? notes.slice().reverse() : notes }
      },
      ...extra,
    }
    await api.pollWithItems(ctx, w, 60000, { status: 200, body: JSON.stringify([item]) }, null, deps)
    await wait(5)
    api.persistEntry(w)
  }
  return { w, poll, ticket, project, worker, live, ctx, thread, requests, owner, ticketId }
}

for (const provider of ['github', 'gitlab']) {
  for (const mode of ['inline', 'worker']) {
    const name = provider + ' · ' + mode + ' · '
    test(name + 'une réponse suivie de notre commentaire la même seconde réactive une seule fois', async () => {
      const h = await fixture(provider, mode)
      await h.poll({})
      assert.equal(h.ticket().resumeCount, 1)
      assert.equal(h.ticket().status, 'assigned')
      assert.equal(h.live().obs[key].delivered.cursor, position({ ...original, comments: 3 }))
      assert.equal(h.requests.length, 1)
      await h.poll({})
      assert.equal(h.requests.length, 1)
      assert.deepEqual([h.project.length, h.worker.length], mode === 'worker' ? [0, 1] : [1, 0])
      assert.match(JSON.stringify([h.project, h.worker]), /camille/)
      assert.doesNotMatch(JSON.stringify([h.project, h.worker, api.readState()]), /CORPS_PRIVE/)
      assert.equal(h.live().lastError, null)
    })
    test(name + 'changement de titre après notre note, informer le projet sans reprendre le travail', async () => {
      const h = await fixture(provider, mode)
      for (let n = 0; n < 3; n++) await h.poll({ title: 'Renommé' }, [first])
      assert.deepEqual([h.project.length, h.worker.length], [1, 0])
      assert.match(h.project[0], /Renommé/)
      assert.equal(h.ticket().status, 'ended')
      assert.equal(h.ticket().title, 'Renommé')
      assert.equal(h.live().lastError, null)
    })
    test(name + 'notre commentaire isolé reste silencieux', async () => {
      const h = await fixture(provider, mode)
      await h.poll({}, [first, mine])
      assert.equal(h.ticket().resumeCount, 0)
      assert.deepEqual([h.project.length, h.worker.length, h.requests.length], [0, 0, 0])
      assert.ok(!h.live().obs[key].delivered)
    })
    test(name + 'un arrêt explicite a priorité sur une réponse suivie de notre commentaire', async () => {
      const h = await fixture(provider, mode, { reason: 'human-stop' })
      await h.poll({})
      assert.equal(h.ticket().endReason, 'human-stop')
      assert.deepEqual([h.project.length, h.worker.length], [0, 0])
      assert.ok(!h.live().obs[key].delivered)
    })
  }
  test(provider + ' · deux commentaires personnels consécutifs restent silencieux', async () => {
    const h = await fixture(provider)
    await h.poll({}, [first, note('lecteur', 2), mine])
    assert.equal(h.project.length, 0)
    assert.equal(h.ticket().resumeCount, 0)
  })
  test(provider + ' · un robot identifié par la forge ne devient pas un auteur humain', async () => {
    const h = await fixture(provider)
    await h.poll({}, [first, note('service', 2, true), mine])
    assert.equal(h.project.length, 0)
    assert.equal(h.ticket().resumeCount, 0)
  })
  test(provider + ' · réponse tronquée, puis relecture sans perte ni fausse remise', async () => {
    const h = await fixture(provider)
    await h.poll({ comments: 3 }, [first, mine])
    assert.equal(h.ticket().resumeCount, 0)
    assert.equal(h.project.length, 0)
    assert.ok(!h.live().obs[key].delivered)
    assert.match(h.live().lastDeferred || '', /commentaire/)
    await h.poll({})
    assert.equal(h.ticket().resumeCount, 1)
    assert.equal(h.project.length, 1)
  })
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · l’ancienne évaluation sans livraison est réparée pour la même affectation', async () => {
    const h = await fixture(provider, 'worker')
    const after = { ...original, comments: 3, lastComment: { login: 'lecteur', self: true } }
    const blocked = await api.recordRuntimeDelivery(h.w, { ...after, cursor: position(after) }, h.ctx)
    assert.equal(blocked.reason, 'ended-non-human-event')
    await h.poll({})
    assert.equal(h.ticket().resumeCount, 1)
    assert.equal(h.worker.length, 1)
    await h.poll({})
    assert.equal(h.worker.length, 1)
    assert.equal(h.live().lastError, null)
  })
  test(provider + ' · un titre et une réponse simultanés restent distingués', async () => {
    const h = await fixture(provider, 'worker')
    await h.poll({ title: 'Nouvelle demande' })
    assert.deepEqual([h.project.length, h.worker.length], [0, 1])
    assert.equal(h.ticket().resumeCount, 1)
    assert.equal(h.ticket().title, 'Nouvelle demande')
  })
  test(provider + ' · une réponse déjà livrée est la référence d’une nouvelle note personnelle', async () => {
    const h = await fixture(provider)
    await h.poll({})
    const cursor = h.live().obs[key].delivered.cursor
    await h.poll({}, [first, third, mine, note('lecteur', 4)])
    assert.equal(h.project.length, 1)
    assert.equal(h.live().obs[key].delivered.cursor, cursor)
  })
  test(provider + ' · ne jamais livrer une réponse après changement de cible pendant la lecture', async () => {
    const h = await fixture(provider)
    await h.poll({}, undefined, { commentPage() {
      api.writeState({ watchers: { [h.w.id]: { ...h.live(), createdAt: '2026-03-01T10:01:00Z' } } })
      return { status: 200, data: provider === 'gitlab' ? [mine, third, first] : [first, third, mine] }
    } })
    assert.deepEqual([h.project.length, h.worker.length], [0, 0])
    assert.equal(h.ticket().resumeCount, 0)
  })
  test(provider + ' · pas de reprise pour un ancien commentaire de tiers si seul le titre change', async () => {
    const h = await fixture(provider, 'worker')
    await h.poll({ title: 'Renommé' }, [first], { async fetchLastComments(repo, items) {
      items[0].lastComment = { login: 'camille', at, self: false }
    } })
    assert.deepEqual([h.project.length, h.worker.length], [1, 0])
    assert.equal(h.ticket().resumeCount, 0)
  })
  test(provider + ' · titre sans auteur sur un ticket sans commentaire', async () => {
    const h = await fixture(provider, 'worker', { before: { comments: 0 } })
    await h.poll({ title: 'Sans réponse' }, [], { fetchLastComments: async () => {} })
    assert.deepEqual([h.project.length, h.worker.length], [1, 0])
    assert.equal(h.ticket().resumeCount, 0)
  })
  test(provider + ' · un projet occupé ne consomme pas le changement de titre', async () => {
    const h = await fixture(provider, 'worker')
    h.owner.status = 'running'
    await h.poll({ title: 'Renommé' }, [first])
    assert.equal(h.project.length, 0)
    assert.ok(!h.live().obs[key].delivered)
    h.owner.status = 'idle'
    await h.poll({ title: 'Renommé' }, [first])
    assert.equal(h.project.length, 1)
    assert.equal(h.ticket().resumeCount, 0)
    h.w.cooldownMs = 1
    await h.poll({ title: 'Renommé' }, [first])
    assert.equal(h.live().lastError, null)
    assert.equal(h.project.length, 1)
  })
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · la réponse HTTP du ticket ne peut pas attribuer un commentaire et fabriquer une reprise', async () => {
    const h = await fixture(provider)
    await h.poll({ title: 'Nouveau titre', lastComment: { login: 'faux', self: false },
      __v2Cursor: position(original), __v2SelfEcho: true }, [first], { fetchLastComments() {} })
    assert.equal(h.ticket().resumeCount, 0)
    assert.equal(h.project.length, 1)
    assert.doesNotMatch(h.project[0], /faux/)
  })
  test(provider + ' · passage en observation pendant le regroupement des notifications', async () => {
    const h = await fixture(provider)
    await h.poll({}, undefined, { wake: api.wakeMerged })
    api.writeState({ watchers: { [h.w.id]: { ...h.live(), observe: true } } })
    await wait(100)
    assert.equal(h.project.length, 0)
    assert.equal(h.ticket().resumeCount, 0)
    assert.ok(!h.live().obs[key].delivered)
  })
  test(provider + ' · un robot n’est jamais considéré comme une réponse humaine', async () => {
    const h = await fixture(provider)
    await h.poll({}, [first, note('service', 2, true)], { fetchLastComments(_repo, items) {
      items[0].lastComment = { login: 'service', at, self: false, bot: true }
    } })
    assert.equal(h.ticket().resumeCount, 0)
    assert.equal(h.project.length, 0)
  })
}

test('GitHub · les lectures natives conservent le type de compte du dernier auteur', async () => {
  const { buildCommentBatchQuery, parseCommentBatch, parseLastComment, lastCommentArgs } = await import('../lib/gh-format.js')
  assert.match(buildCommentBatchQuery(1), /author \{[^}]*__typename/)
  const row = { number: 7, comments: { nodes: [{ author: { login: 'service', __typename: 'Bot' }, createdAt: at }] } }
  assert.equal(parseCommentBatch({ data: { repository: { i0: row } } })['7'].bot, true)
  assert.match(lastCommentArgs('lab/app', 7).at(-1), /user\.type/)
  assert.equal(parseLastComment(JSON.stringify({ login: 'service', type: 'Bot' })).bot, true)
})

test('GitLab · l’indicateur de robot est conservé à la lecture des notes', async () => {
  const { fetchGitlabLastComment } = await import('../lib/gitlab.js')
  const result = await fetchGitlabLastComment({ repo: 'lab/app', item: original, selfLogin: 'autre',
    fetchImpl: async () => new Response(JSON.stringify([note('service', 1, true)])) })
  assert.equal(result.bot, true)
})

test('GitHub · un groupe de réponses réparti sur deux pages est relu dans son intégralité', async () => {
  const h = await fixture('github', 'worker', { before: { comments: 99 } })
  const rows = Array.from({ length: 99 }, (_, n) => note('lecteur', n + 1))
  const pages = []
  await h.poll({ comments: 101 }, [], { commentPage(path) {
    const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
    pages.push(page)
    return { status: 200, data: page === 2 ? [note('lecteur', 101)] : [...rows, note('camille', 100)] }
  } })
  assert.deepEqual(pages, [2, 1])
  assert.equal(h.ticket().resumeCount, 1)
  assert.equal(h.worker.length, 1)
})

test('GitHub · une décision antérieure portée par un autre abonnement reste intacte', async () => {
  const h = await fixture('github', 'worker')
  const cursor = position({ ...original, comments: 3 })
  await api.recordRuntimeDelivery(h.w, { ...original, cursor, lastComment: { login: 'lecteur', self: true } }, h.ctx)
  const decision = JSON.stringify([h.thread, cursor])
  await api.mutateRuntime(state => {
    state.subscriptions.seenEvents[decision].sessionId = 'autre'
    return state
  })
  await h.poll({})
  assert.equal(h.ticket().resumeCount, 0)
  assert.equal(h.worker.length, 0)
  assert.equal(api.readState().subscriptions.seenEvents[decision].sessionId, 'autre')
})

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · commentaires uniquement, distinguer la note personnelle de la réponse tierce antérieure', async () => {
    const h = await fixture(provider, 'worker')
    h.w.filters.onlyNewComments = true
    const base = [{ at, count: 1 }]
    if (provider === 'github') base.push({ at: null, count: null })
    h.w.obs[key].handled.round = h.w.obs[key].round = ++h.w.round
    h.w.obs[key].handled.ackSource = 'c:' + createHash('sha256').update(JSON.stringify(base)).digest('hex').slice(0, 20)
    api.writeState({ watchers: { [h.w.id]: h.w } })
    assert.equal(h.live().obs[key].handled.ackSource, h.w.obs[key].handled.ackSource)
    for (const notes of [[first], [first, mine], [first, third, mine]]) {
      const latest = notes.at(-1)
      await h.poll({ title: 'Changement sans effet' }, notes, {
        async ghRun() {
          const i0 = { number: 7, comments: { totalCount: notes.length, nodes: [{ createdAt: latest.created_at,
            author: { login: 'lecteur' }, databaseId: latest.id }] } }
          return { code: 0, stdout: JSON.stringify({ data: { repository: { i0 } } }) }
        },
        fetchImpl: async () => new Response(JSON.stringify(notes.slice().reverse())),
      })
      assert.equal(h.worker.length, notes.length === 3 ? 1 : 0, JSON.stringify([h.live().lastError, h.live().lastDeferred, h.requests]))
      assert.equal(h.project.length, 0)
    }
    assert.equal(h.ticket().resumeCount, 1)
  })
  test(provider + ' · retrait du droit de réveil pendant la mise en file', async () => {
    const h = await fixture(provider)
    await h.poll({}, undefined, { wake: api.wakeMerged })
    h.owner.status = 'running'
    await wait(100)
    assert.equal(api.wakeQueueCount(h.w.sessionId), 1)
    api.writeState({ watchers: { [h.w.id]: { ...h.live(), enabled: false } } })
    h.owner.status = 'idle'
    await api.flushWakeQueue(h.ctx, h.w.sessionId)
    await wait(5)
    assert.equal(api.wakeQueueCount(h.w.sessionId), 0)
    assert.equal(h.project.length, 0)
    assert.equal(h.ticket().resumeCount, 0)
    assert.ok(!h.live().obs[key].delivered)
  })
  test(provider + ' · en observation, une réponse mixte est vue sans remise', async () => {
    const h = await fixture(provider)
    h.w.observe = true
    api.writeState({ watchers: { [h.w.id]: h.w } })
    await h.poll({})
    assert.equal(h.live().deferReason, 'observe')
    assert.equal(h.project.length, 0)
    assert.equal(h.ticket().resumeCount, 0)
    assert.ok(!h.live().obs[key].delivered)
  })
}

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · réponse en dernier, ne pas annoncer un commentaire personnel ultérieur', async () => {
    const h = await fixture(provider)
    await h.poll({}, [first, third], { fetchLastComments(repo, items) {
      items[0].lastComment = { login: 'camille', self: false, at: third.created_at }
    } })
    assert.equal(h.ticket().resumeCount, 1)
    assert.equal(h.project.length, 1)
    assert.match(h.project[0], /camille/)
    assert.doesNotMatch(h.project[0], /avant votre commentaire/)
  })
  test(provider + ' · un reçu de la session dédiée ne devient pas une erreur après expiration du délai', async () => {
    const h = await fixture(provider, 'worker')
    await h.poll({})
    const saved = h.live().obs[key].delivered
    h.w.cooldownMs = 1
    await h.poll({})
    assert.equal(h.worker.length, 1)
    assert.deepEqual(h.live().obs[key].delivered, saved)
    assert.equal(h.live().lastError, null)
  })
}
