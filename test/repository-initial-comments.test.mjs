import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'

const instant = seconds => new Date(Date.UTC(2026, 1, 1, 0, 0, seconds)).toISOString()

function conversation(provider, channel) {
  const gitlab = provider === 'gitlab'
  const pull = channel === 'pullNote'
  const commit = channel === 'commitNote'
  const repo = 'demo/app'
  const base = gitlab ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const parents = pull ? '/merge_requests' : '/issues'
  const path = gitlab ? parents + '/2/notes'
    : commit ? '/comments' : pull ? '/pulls/comments' : '/issues/comments'
  const parent = {
    id: 33, iid: 2, project_id: 12, title: 'Recette', state: 'opened',
    created_at: instant(1), updated_at: instant(301),
  }
  const resources = [parent]
  const target = gitlab
    ? { project_id: 12, noteable_id: 33, noteable_iid: 2, noteable_type: pull ? 'MergeRequest' : 'Issue' }
    : commit ? { commit_id: 'a'.repeat(40) }
      : pull ? { pull_request_url: 'https://api.github.com/repos/demo/app/pulls/2' }
        : { issue_url: 'https://api.github.com/repos/demo/app/issues/2' }
  const note = (id, created = id) => ({
    ...target, id, body: 'Réponse ' + id, created_at: instant(created), updated_at: instant(created),
  })
  const notes = Array.from({ length: 301 }, (_, i) => note(301 - i))
  const rule = repositoryRule({ families: ['comments'], delivery: 'inbox' })
  const events = []
  let journal = {}
  let tick = 500
  async function poll({ failure, remove, maxRequests = 11 } = {}) {
    const now = instant(tick)
    tick += 60
    const result = await collectRepositoryEvents({
      provider, repo, families: rule.families, state: journal.state, now: Date.parse(now), maxRequests,
      request: async route => {
        if (route === base) return { status: 200, data: { id: 12, [gitlab ? 'path_with_namespace' : 'full_name']: repo } }
        const [endpoint, params] = route.slice(base.length).split('?')
        const page = Number(new URLSearchParams(params).get('page'))
        if (gitlab && endpoint === parents) {
          const headers = { 'x-next-page': resources.length > page * 100 ? String(page + 1) : '' }
          return { status: 200, headers, data: structuredClone(resources.slice((page - 1) * 100, page * 100)) }
        }
        if (endpoint !== path) return { status: 200, data: [] }
        if (page === 2 && failure) return { status: 503 }
        // La suppression déplace le nº 201 en fin de première page déjà lue.
        if (page === 2 && remove && notes.length === 301) {
          notes.splice(1, 1)
          parent.updated_at = instant(501)
        }
        const more = notes.length > page * 100
        const headers = gitlab ? { 'x-total': String(notes.length), 'x-next-page': more ? String(page + 1) : '' }
          : more ? { link: '<https://exemple.invalid/>; rel="next"' } : { link: '<https://exemple.invalid/>; rel="prev"' }
        return { status: 200, headers, data: notes.slice((page - 1) * 100, page * 100) }
      },
    })
    events.push(...result.events)
    journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, rule, now)))
    return result.sources.find(source => source.key === channel)
  }
  async function recover({ backlog = false } = {}) {
    for (let i = 0; i < 3; i++) await poll()
    const source = await poll()
    if (!backlog) assert.equal(source.status, 'active')
    assert.deepEqual(journal.pending.map(row => row.id), events.map(row => row.id))
    assert.equal(journal.duplicates, 0)
    return events.map(event => [event.action, Number(event.resourceId)]).sort((a, b) => a[1] - b[1])
  }
  return { notes, note, parent, resources, poll, recover }
}

for (const provider of ['github', 'gitlab']) {
  for (const channel of ['issueNote', 'pullNote']) {
    const label = provider + ' ' + channel + ' — '
    if (provider === 'gitlab') {
      for (const isNew of [false, true]) {
        const name = isNew ? 'un nouveau parent' : 'un ancien parent encore en attente'
        test(label + 'seule la nouvelle réponse est annoncée quand ' + name + ' passe en tête', async () => {
          const h = conversation(provider, channel)
          if (isNew) {
            h.resources.pop()
            h.notes.length = 0
          }
          // Le premier tour s’arrête avant la quatrième page des tickets ou MR.
          for (let i = 0; i < 301; i++) {
            h.resources.unshift({ ...h.parent, id: 1000 + i, iid: 1000 + i,
              created_at: instant(1), updated_at: instant(310 + Math.floor(i / 2)) })
          }
          assert.equal((await h.poll()).status, 'partial')
          if (isNew) h.parent.created_at = instant(510)
          else h.resources.pop()
          h.parent.updated_at = instant(530)
          h.resources.unshift(h.parent)
          h.notes.unshift(h.note(302, 530))
          const changes = await h.recover({ backlog: true })
          assert.equal(changes.length, 1)
          assert.deepEqual(changes, [['created', 302]])
        })
      }
    }

    test(label + 'une suppression pendant la première lecture ne rejoue pas le commentaire déplacé', async () => {
      const h = conversation(provider, channel)
      await h.poll({ remove: true })
      assert.equal(h.notes.length, 300)
      assert.deepEqual(await h.recover(), [['unavailable', 300]])
    })

    test(label + 'une ancienne réponse déplacée à date égale reste dans la référence', async () => {
      const h = conversation(provider, channel)
      for (const note of h.notes) note.updated_at = instant(301)
      await h.poll({ remove: true })
      assert.deepEqual(await h.recover(), [['unavailable', 300]])
    })

    for (const action of ['created', 'edited']) {
      const name = action === 'created' ? 'créations' : 'modifications'
      test(label + 'une panne en page 2 préserve les 180 ' + name + ' survenues avant la reprise', async () => {
        const h = conversation(provider, channel)
        assert.equal((await h.poll({ failure: true })).httpStatus, 503)
        const firstId = action === 'created' ? 302 : 1
        const expected = Array.from({ length: 180 }, (_, i) => [action, firstId + i])
        // Les 180 commentaires ont la même seconde de modification et occupent deux pages.
        if (action === 'edited') h.notes.splice(-180)
        for (const [, id] of expected) {
          h.notes.unshift(action === 'created' ? h.note(id, 530)
            : { ...h.note(id), updated_at: instant(530), body: 'Modification ' + id })
        }
        h.parent.updated_at = instant(530)
        const changes = await h.recover()
        assert.equal(changes.length, expected.length)
        assert.deepEqual(changes, expected)
      })
    }

    test(label + 'la reprise après une panne en page 2 reste silencieuse si rien n’a changé', async () => {
      const h = conversation(provider, channel)
      assert.equal((await h.poll({ failure: true })).httpStatus, 503)
      assert.deepEqual(await h.recover(), [])
    })
  }
}

test('GitHub ne rejoue pas le stock des commentaires de commit lus par création croissante', async () => {
  const h = conversation('github', 'commitNote')
  h.notes.reverse()
  await h.poll()
  assert.equal((await h.recover()).length, 0)
  h.notes.push(h.note(302, 770))
  assert.deepEqual(await h.recover(), [['created', 302]])
})

for (const failure of [false, true]) {
  const reason = failure ? 'une erreur HTTP 503' : 'l’épuisement du budget'
  test('GitHub retrouve une édition et un ajout de commentaires de commit après ' + reason, async () => {
    const h = conversation('github', 'commitNote')
    h.notes.reverse()
    const first = await h.poll(failure ? { failure } : { maxRequests: 4 })
    if (failure) assert.equal(first.httpStatus, 503)
    else assert.equal(first.status, 'partial')
    // La page 2 n’a pas encore été lue. Une édition ne change pas l’ordre de création.
    Object.assign(h.notes[100], { body: 'Réponse corrigée', updated_at: instant(530) })
    h.notes.push(h.note(302, 540))
    assert.deepEqual(await h.recover(), [['edited', 101], ['created', 302]])
  })
}
