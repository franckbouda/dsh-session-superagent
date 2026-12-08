// Issue #59 : fixture assainie de la VRAIE forme d'un MR GitLab (54 clés, nulls et objets
// imbriqués compris) + régression sur le normaliseur.
//
// Le constat de l'issue : les fixtures inline des tests étaient plus pauvres que la forme
// réelle (16 champs contre 54) — un MR réel pouvait thus contourner silencieusement des
// branches du parseur. Cette fixture vient d'un MR fusionné réel (gitlab-runner), assainie :
// identités → e2e-user, URLs → gitlab.example, ids → petits entiers fixes.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeGitlabItem, normalizeGitlabList, normalizeGitlabState, listGitlabItems } from '../lib/gitlab.js'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const FIXTURE = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'gitlab-mr-real-shape.json'), 'utf8'))

test('#59 : la fixture garde la forme réelle (clés que les anciennes fixtures inline oubliaient)', () => {
  assert.ok(Object.keys(FIXTURE).length >= 50, 'forme réelle riche : ' + Object.keys(FIXTURE).length + ' clés')
  for (const key of ['references', 'detailed_merge_status', 'reviewers', 'merged_by', 'squash_commit_sha', 'task_completion_status', 'time_stats', 'user_notes_count']) {
    assert.ok(key in FIXTURE, 'clé réelle absente de la fixture : ' + key)
  }
  assert.equal(FIXTURE.state, 'merged')
  assert.equal(FIXTURE.author.username, 'e2e-user', 'identité assainie')
})

test('#59 : normalizeGitlabItem consomme la forme réelle sans y perdre de champ utile', () => {
  const item = normalizeGitlabItem(FIXTURE)
  assert.equal(item.number, '7')
  assert.equal(item.title, 'Add e2e matrix')
  assert.equal(item.state, normalizeGitlabState(FIXTURE.state), 'état normalisé cohérent')
  assert.equal(item.user.login, 'e2e-user')
  assert.equal(item.comments, FIXTURE.user_notes_count)
  assert.ok(Array.isArray(item.labels), 'labels toujours un tableau')
  assert.ok(Array.isArray(item.assignees))
  assert.ok(item.html_url.includes('gitlab.example'))
})

test('#59 : normalizeGitlabList trie et survit aux nulls de la forme réelle', () => {
  const list = normalizeGitlabList([FIXTURE, { ...FIXTURE, iid: 8, updated_at: '2026-12-09T00:00:00Z' }])
  assert.equal(list.length, 2)
  assert.equal(list[0].number, '8', 'le plus récent d\'abord')
  // Les nulls ne font pas planter le normaliseur (il produit des entrées vides, sans throw).
  const withNulls = normalizeGitlabList([null, undefined, FIXTURE])
  assert.equal(withNulls.length, 3, 'nulls tolérés sans throw')
})

test('#59 : listGitlabItems sur la forme réelle via fetchImpl (reproductible en CI)', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    const body = JSON.stringify([FIXTURE])
    return { ok: true, status: 200, headers: {}, text: async () => body, json: async () => JSON.parse(body) }
  }
  const res = await listGitlabItems({ repo: 'gitlab:acme/demo', fetchImpl })
  assert.equal(res.ok, true, 'ok attendu : ' + JSON.stringify(res).slice(0, 200))
  assert.equal(res.items.length, 1)
  assert.equal(res.items[0].number, '7')
  assert.ok(calls.some((c) => c.includes('/issues')), 'la liste issues doit être appelée : ' + calls.join(','))
})
