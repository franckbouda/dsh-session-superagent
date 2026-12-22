import assert from 'node:assert/strict'
import test from 'node:test'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'
import { collectRepositoryEvents, normalizeRepositoryHook } from '../lib/repository-events.js'

const instant = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString()
const sha = 'a'.repeat(40)
const brief = result => result.events.map(e => [e.channel, e.resourceId, e.action])
const channels = {
  github: { issueNote: '/issues/comments', pullNote: '/pulls/comments', commitNote: '/comments' },
  gitlab: { issueNote: '/issues/2/notes', pullNote: '/merge_requests/2/notes' },
}

function fixture(provider, channel = 'issueNote') {
  const gl = provider === 'gitlab'
  const repo = gl ? 'demo/sub/app' : 'demo/app'
  const host = gl ? 'gitlab.example.org' : 'github.com'
  const base = gl ? 'projects/demo%2Fsub%2Fapp' : 'repos/demo/app'
  const route = gl && channel === 'commitNote' ? '/events' : channels[provider][channel]
  const parent = { id: 123, iid: 2, project_id: 12, title: 'Recette', updated_at: instant(2) }
  const parents = channel === 'pullNote' ? '/merge_requests' : '/issues'
  const calls = []
  let state, tick = 10
  function note(id, extra = {}) {
    const target = gl ? { project_id: 12, noteable_id: 123, noteable_iid: 2,
      noteable_type: channel === 'pullNote' ? 'MergeRequest' : 'Issue', author: { username: 'alice' } }
      : channel === 'commitNote' ? { commit_id: sha }
      : channel === 'issueNote' ? { issue_url: 'https://api.github.com/repos/demo/app/issues/2' }
      : { pull_request_url: 'https://api.github.com/repos/demo/app/pulls/2' }
    return { id, ...target, body: 'Même texte', created_at: instant(1), updated_at: instant(1), ...extra }
  }
  async function poll(notes, { denied, brokenPage, maxRequests = 12 } = {}) {
    calls.length = 0
    const before = structuredClone(state)
    const result = await collectRepositoryEvents({
      provider, host, repo, families: ['comments'], state, maxRequests, now: Date.parse(instant(tick++)),
      request: async path => {
        const [key, query] = path.slice(base.length).split('?')
        const page = Number(new URLSearchParams(query).get('page') || 1)
        calls.push({ path, key, page })
        if (path === base) return { status: 200, data: { id: 12, [gl ? 'path_with_namespace' : 'full_name']: repo } }
        if (gl && key === parents) return { status: 200, data: [parent] }
        if (key !== route) return { status: 200, data: [] }
        if (denied) return { status: 403 }
        if (page === brokenPage) return { status: 503 }
        const more = notes.length > page * 100
        const headers = gl ? { 'x-total': String(notes.length), 'x-next-page': more ? String(page + 1) : '' }
          : more ? { link: '<https://ailleurs.invalid/>; rel="next"' } : {}
        return { status: 200, headers, data: notes.slice((page - 1) * 100, page * 100) }
      },
    })
    assert.deepEqual(state, before)
    assert.equal(result.requests, calls.length)
    assert.ok(calls.length <= maxRequests)
    assert.ok(calls.every(({ path }) => path === base || path.startsWith(base + '/')))
    // Les repères de présence et les pages en attente doivent survivre au redémarrage.
    state = JSON.parse(JSON.stringify(result.state))
    return result
  }
  return { note, parent, poll, calls, route }
}

// Révisions persistées avant la précision des titres, URL et contenu inchangés.
for (const [provider, channel, subject, path, revision] of [
  ['gitlab', 'issueNote', 'le ticket', 'issues/2', '425403493f2168562de0605b41760453'],
  ['gitlab', 'pullNote', 'la demande de fusion', 'merge_requests/2', '44403df0de030756d7135b4bc77b28a0'],
  ['github', 'issueNote', 'l’élément', 'issues/2#issuecomment-42', '12476ce0284226ddf305736b69cb4d59'],
  ['github', 'pullNote', 'la demande de fusion', 'pull/2#discussion_r42', 'e6d9c1e95ffb4cc6ee68bed56f5bea21'],
]) {
  test(provider + ' ' + channel + ' nomme ' + subject + ' sans rejouer les commentaires', async () => {
    const h = fixture(provider, channel)
    const gl = provider === 'gitlab'
    if (gl) h.parent.web_url = 'https://gitlab.example.org/demo/sub/app/-/' + path
    const url = gl ? h.parent.web_url + '#note_42' : 'https://github.com/demo/app/' + path
    const notes = [h.note(42, { created_at: instant(11), updated_at: instant(11), ...(!gl && { html_url: url }) })]
    const title = 'Commentaire 42 sur ' + subject + ' nº 2'
    await h.poll([])
    const result = await h.poll(notes)
    assert.deepEqual(brief(result), [[channel, '42', 'created']])
    assert.equal(result.events[0].url, url)
    assert.deepEqual(Object.values(result.state.streams[channel].seen).map(row => row.revision), [revision])
    const titleOf = event => {
      const rule = repositoryRule({ families: ['comments'], delivery: 'inbox' })
      const { decisions } = repositoryBatch({}, { events: [event], coverage: {} }, rule, instant(12))
      return decisions[0].title
    }
    assert.equal(titleOf(result.events[0]), title)
    const target = { provider, host: gl ? 'gitlab.example.org' : 'github.com',
      repo: gl ? 'demo/sub/app' : 'demo/app', projectId: '12' }
    const hook = normalizeRepositoryHook({ target, key: channel, row: notes[0], parent: { id: 2 },
      action: 'created', delivery: 'exemple', receivedAt: instant(12) })
    assert.equal(titleOf(hook), title)
    assert.equal(hook.correlationKey, result.events[0].correlationKey)
    assert.deepEqual(brief(await h.poll(notes)), [])
    await h.poll([])
    assert.equal(titleOf((await h.poll([])).events[0]), title + ' devenu inaccessible')
    assert.equal(titleOf((await h.poll(notes)).events[0]), title + ' de nouveau accessible')
  })
}

for (const provider of ['github', 'gitlab']) {
  const forge = provider === 'github' ? 'GitHub' : 'GitLab'
  for (const [channel, route] of Object.entries(channels[provider])) {
    test(forge + ' distingue l’indisponibilité du retour inchangé sur ' + route, async () => {
      const h = fixture(provider, channel)
      const notes = [h.note(2), h.note(1)]
      const remaining = [notes[1]]
      assert.deepEqual(brief(await h.poll(notes)), [])
      // Une absence isolée suivie d’un retour ne mérite aucune notification.
      assert.deepEqual(brief(await h.poll(remaining)), [])
      assert.deepEqual(brief(await h.poll(notes)), [])
      assert.deepEqual(brief(await h.poll(remaining)), [])
      const missing = await h.poll(remaining)
      assert.deepEqual(brief(missing), [[channel, '2', 'unavailable']])
      assert.deepEqual(brief(await h.poll(remaining)), [])
      const back = await h.poll(notes)
      assert.deepEqual(brief(back), [[channel, '2', 'available']])
      assert.notEqual(back.events[0].id, missing.events[0].id)
      assert.deepEqual(brief(await h.poll(notes)), [])
    })
  }

  test(forge + ' interrompt la confirmation d’une absence après un refus de lecture', async () => {
    const h = fixture(provider)
    await h.poll([h.note(1)])
    assert.deepEqual(brief(await h.poll([])), [])
    const denied = await h.poll([], { denied: true })
    assert.deepEqual(brief(denied), [])
    assert.match(denied.coverage.comments.reason, /403/)
    assert.deepEqual(brief(await h.poll([])), [])
    assert.deepEqual(brief(await h.poll([])), [['issueNote', '1', 'unavailable']])
  })

  test(forge + ' attend deux inventaires complets de 101 commentaires après une panne en seconde page', async () => {
    const h = fixture(provider)
    // Même texte et même date. Les deux absences touchent des pages différentes.
    const all = Array.from({ length: 103 }, (_, i) => h.note(103 - i))
    const remaining = all.filter(n => n.id !== 102 && n.id !== 1)
    assert.deepEqual(brief(await h.poll(all)), [])
    for (let turn = 0; turn < 2; turn++) {
      const incomplete = await h.poll(remaining, { brokenPage: 2 })
      assert.deepEqual(brief(incomplete), [])
      assert.match(incomplete.coverage.comments.reason, /503/)
    }
    const first = await h.poll(remaining)
    assert.ok(h.calls.some(c => c.key === h.route && c.page === 2))
    assert.deepEqual(brief(first), [])
    const second = await h.poll(remaining)
    assert.ok(h.calls.some(c => c.key === h.route && c.page === 2))
    assert.deepEqual(brief(second).sort(), [['issueNote', '1', 'unavailable'], ['issueNote', '102', 'unavailable']])
    assert.equal(new Set(second.events.map(e => e.id)).size, 2)
    assert.deepEqual(brief(await h.poll(remaining)), [])
  })

  test(forge + ' ne confirme aucune absence quand les pages se chevauchent malgré un total correct', async () => {
    const h = fixture(provider)
    const all = Array.from({ length: 101 }, (_, index) => h.note(index + 1))
    assert.deepEqual(brief(await h.poll(all)), [])
    // La dernière note de la première page revient en tête de la deuxième.
    const firstPage = all.slice(0, 100)
    const overlap = [...firstPage, firstPage.at(-1)]
    for (let turn = 0; turn < 2; turn++) {
      const result = await h.poll(overlap)
      assert.ok(h.calls.some(c => c.key === h.route && c.page === 2))
      assert.deepEqual(brief(result), [])
    }
    // Seules les deux lectures complètes suivantes peuvent établir l’absence.
    assert.deepEqual(brief(await h.poll(firstPage)), [])
    assert.deepEqual(brief(await h.poll(firstPage)), [['issueNote', '101', 'unavailable']])
  })

  test(forge + ' reconnaît la présence d’une révision ancienne sans annuler une édition plus récente', async () => {
    const h = fixture(provider)
    const current = [h.note(1, { body: 'Révision courante', updated_at: instant(7) })]
    const stale = [h.note(1, { body: 'Ancien texte', updated_at: instant(6) })]
    assert.deepEqual(brief(await h.poll(current)), [])
    assert.deepEqual(brief(await h.poll(stale)), [])
    assert.deepEqual(brief(await h.poll(stale)), [])
    assert.deepEqual(brief(await h.poll(current)), [])
    const edited = [h.note(1, { body: 'Nouvelle édition', updated_at: instant(14) })]
    assert.deepEqual(brief(await h.poll(edited)), [['issueNote', '1', 'edited']])
    assert.deepEqual(brief(await h.poll(edited)), [])
  })

  test(forge + ' annonce seulement l’édition lorsque le commentaire redevient visible avec un texte modifié', async () => {
    const h = fixture(provider)
    await h.poll([h.note(9)])
    await h.poll([])
    assert.deepEqual(brief(await h.poll([])), [['issueNote', '9', 'unavailable']])
    const edited = [h.note(9, { body: 'Texte modifié', updated_at: instant(13) })]
    assert.deepEqual(brief(await h.poll(edited)), [['issueNote', '9', 'edited']])
    assert.deepEqual(brief(await h.poll(edited)), [])
  })
}

test('GitLab conserve la dernière résolution explicite et ne double pas les retours du fil', async () => {
  const h = fixture('gitlab', 'pullNote')
  const thread = (resolved, at) => [h.note(8, { resolvable: true, resolved, updated_at: instant(at) })]
  await h.poll(thread(false, 1))
  await h.poll([])
  assert.deepEqual(brief(await h.poll([])), [['pullNote', '8', 'unavailable']])
  assert.deepEqual(brief(await h.poll(thread(true, 13))), [['pullNote', '8', 'resolved']])
  // Une réponse sans indicateur de résolution n’établit pas une réouverture.
  const unknown = await h.poll([h.note(8, { resolvable: true, updated_at: instant(13) })])
  assert.ok(!unknown.events.some(e => e.action === 'reopened'))
  await h.poll([])
  assert.deepEqual(brief(await h.poll([])), [['pullNote', '8', 'unavailable']])
  assert.deepEqual(brief(await h.poll(thread(false, 17))), [['pullNote', '8', 'reopened']])
  assert.deepEqual(brief(await h.poll(thread(false, 17))), [])
})

test('GitLab ne divulgue pas une note devenue privée en la signalant comme indisponible', async () => {
  for (const attribute of ['internal', 'confidential', 'system']) {
    const h = fixture('gitlab')
    await h.poll([h.note(1)])
    for (let turn = 0; turn < 3; turn++) {
      const result = await h.poll([h.note(1, { [attribute]: true, body: '@invisible texte privé' })])
      assert.deepEqual(brief(result), [])
      assert.doesNotMatch(JSON.stringify(result), /invisible|texte privé/)
    }
  }
})

test('GitLab ne déduit aucune disparition du changement de confidentialité du parent', async () => {
  const h = fixture('gitlab')
  await h.poll([h.note(2)])
  await h.poll([])
  h.parent.confidential = true
  for (let turn = 0; turn < 2; turn++) {
    assert.deepEqual(brief(await h.poll([])), [])
    assert.ok(!h.calls.some(c => c.key === h.route))
  }
})

test('GitLab ne rattache aucune note étrangère au ticket suivi', async () => {
  for (const invalid of [{ project_id: 45 }, { noteable_id: 456 }, { noteable_iid: 3 }, { noteable_type: 'MergeRequest' }]) {
    const h = fixture('gitlab')
    await h.poll([])
    const result = await h.poll([h.note(3, { ...invalid, body: '@autreprojet contenu étranger' })])
    assert.deepEqual(brief(result), [])
    assert.doesNotMatch(JSON.stringify(result), /autreprojet|contenu étranger/)
    assert.equal(result.state.streams.issueNote.size, 0)
  }
})

test('GitLab ne traite pas la sortie d’une note de commit du journal comme une disparition', async () => {
  const h = fixture('gitlab', 'commitNote')
  const entry = { id: 51, target_type: 'Note', target_id: 9, project_id: 12, action_name: 'commented on',
    note: { id: 9, project_id: 12, noteable_type: 'Commit', commit_id: sha, body: 'Réponse', created_at: instant(11) } }
  await h.poll([])
  assert.deepEqual(brief(await h.poll([entry])), [['commitNote', '9', 'created']])
  for (let turn = 0; turn < 3; turn++) assert.deepEqual(brief(await h.poll([])), [])
})

test('Une note interne ne masque pas la disparition d’une autre réponse de la même MR GitLab', async () => {
  const h = fixture('gitlab', 'pullNote')
  const internal = h.note(765, { internal: true, body: '@secret' })
  const stable = h.note(701)
  const hidden = h.note(700, { confidential: true, body: '@secret' })
  await h.poll([stable, h.note(700), h.note(712), internal])
  const remaining = [stable, hidden, internal]
  assert.deepEqual(brief(await h.poll(remaining)), [])
  assert.deepEqual(brief(await h.poll(remaining, { denied: true })), [])
  assert.deepEqual(brief(await h.poll(remaining)), [])
  const check = await h.poll(remaining)
  assert.deepEqual(brief(check), [['pullNote', '712', 'unavailable']])
  assert.doesNotMatch(JSON.stringify(check), /secret/)
  for (let i = 0; i < 2; i++) assert.deepEqual(brief(await h.poll([stable])), [])
})
