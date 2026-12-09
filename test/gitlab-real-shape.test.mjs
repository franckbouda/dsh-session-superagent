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
import { normalizeGitlabItem, normalizeGitlabList, normalizeGitlabState, listGitlabItems, listGitlabMrPs } from '../lib/gitlab.js'
import { isForkPr } from '../lib/pr-watch.js'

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
// ---------------------------------------------------------------------------
// Issue #25 : la forme REST réelle d'un MR de fork ne contient AUCUN objet imbriqué
// source_project/target_project — seulement source_project_id/target_project_id.
// Fixture réelle : source_project_id=6, target_project_id=5, objets imbriqués absents.
// Sans correction, headRepo/baseRepo restent null → isForkPr false → le MR est écarté
// du filtre fork (lib/index.js) → toute la surveillance de MR GitLab est inopérante.
// ---------------------------------------------------------------------------

const jsonRes = (data, status = 200) => ({ ok: status < 400, status, headers: {}, text: async () => JSON.stringify(data) })
const isProjectCall = (url) => /\/projects\/\d+$/.test(new URL(String(url)).pathname)

test('#25 : listGitlabMrPs reconnaît les MR de fork dans la forme réelle (IDs sans objets imbriqués)', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    const { pathname } = new URL(String(url))
    if (pathname.includes('/merge_requests')) return jsonRes([FIXTURE])
    if (pathname === '/api/v4/projects/6') return jsonRes({ id: 6, path_with_namespace: 'e2e-user/demo-fork' })
    return jsonRes({ message: '404 Project Not Found' }, 404)
  }
  const res = await listGitlabMrPs({ repo: 'e2e/proj', token: 't', fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.prs.length, 1)
  const pr = res.prs[0]
  assert.equal(pr.headRepo, 'e2e-user/demo-fork', 'projet source résolu via GET /projects/6')
  assert.equal(pr.baseRepo, 'e2e/proj', 'projet surveillé = cible (le endpoint de liste est celui du projet cible)')
  assert.equal(isForkPr(pr), true, 'MR de fork : le filtre ne doit plus l’écarter')
  const resolutions = calls.filter(isProjectCall)
  assert.equal(resolutions.length, 1, 'un appel par ID distinct')
})

test('#25 : source_project_id == target_project_id → non fork : headRepo/baseRepo null, aucun appel de résolution', async () => {
  const calls = []
  const mr = { ...FIXTURE, source_project_id: 5, target_project_id: 5 }
  const res = await listGitlabMrPs({
    repo: 'e2e/proj',
    fetchImpl: async (url) => { calls.push(String(url)); return jsonRes([mr]) },
  })
  assert.equal(res.ok, true)
  assert.equal(res.prs[0].headRepo, null, 'IDs égaux → MR non fork → null')
  assert.equal(res.prs[0].baseRepo, null)
  assert.equal(isForkPr(res.prs[0]), false)
  assert.ok(!calls.some(isProjectCall), 'aucun GET /projects/:id inutile')
})

test('#25 : objets imbriqués ET IDs absents → headRepo/baseRepo null sans throw', async () => {
  const mr = { ...FIXTURE }
  delete mr.source_project_id
  delete mr.target_project_id
  const res = await listGitlabMrPs({ repo: 'e2e/proj', fetchImpl: async () => jsonRes([mr]) })
  assert.equal(res.ok, true)
  assert.equal(res.prs[0].headRepo, null)
  assert.equal(res.prs[0].baseRepo, null)
  assert.equal(isForkPr(res.prs[0]), false, 'ni preuve de fork → traité comme non fork, sans crash')
})

test('#25 : forme historique imbriquée inchangée et prioritaire sur les IDs (aucun appel de résolution)', async () => {
  const calls = []
  const mr = {
    ...FIXTURE,
    source_project: { id: 6, path_with_namespace: 'old/fork' },
    target_project: { id: 5, path_with_namespace: 'e2e/proj' },
  }
  const res = await listGitlabMrPs({
    repo: 'e2e/proj',
    fetchImpl: async (url) => { calls.push(String(url)); return jsonRes([mr]) },
  })
  assert.equal(res.prs[0].headRepo, 'old/fork', 'les objets imbriqués gardent la main (forme historique)')
  assert.equal(res.prs[0].baseRepo, 'e2e/proj')
  assert.equal(isForkPr(res.prs[0]), true)
  assert.equal(calls.length, 1, 'forme historique : aucun appel supplémentaire')
})

test('#25 : échec de résolution du projet source (404) → headRepo null, la liste n’est pas interrompue', async () => {
  const res = await listGitlabMrPs({
    repo: 'e2e/proj',
    fetchImpl: async (url) => {
      const { pathname } = new URL(String(url))
      if (pathname.includes('/merge_requests')) return jsonRes([FIXTURE])
      return jsonRes({ message: '404 Project Not Found' }, 404)
    },
  })
  assert.equal(res.ok, true, 'un échec ponctuel de résolution ne casse pas la liste entière')
  assert.equal(res.prs[0].headRepo, null, 'source non prouvée → traité comme non fork (conservateur)')
  assert.equal(isForkPr(res.prs[0]), false)
})

test('#25 : résolution cachée par cycle — un appel par ID distinct, plusieurs MR du même fork', async () => {
  const seen = []
  const mrA = { ...FIXTURE, iid: 7, source_project_id: 6, target_project_id: 5 }
  const mrB = { ...FIXTURE, iid: 8, source_project_id: 6, target_project_id: 5 }
  const mrC = { ...FIXTURE, iid: 9, source_project_id: 9, target_project_id: 5 }
  const res = await listGitlabMrPs({
    repo: 'e2e/proj',
    fetchImpl: async (url) => {
      const { pathname } = new URL(String(url))
      if (pathname.includes('/merge_requests')) return jsonRes([mrA, mrB, mrC])
      seen.push(pathname)
      const id = Number(pathname.split('/').pop())
      return jsonRes({ id, path_with_namespace: 'fork' + id + '/demo' })
    },
  })
  assert.equal(res.prs.length, 3)
  assert.deepEqual(seen, ['/api/v4/projects/6', '/api/v4/projects/9'], 'IDs distincts 6 et 9 → 2 appels ; le 6 est caché')
  assert.equal(res.prs[0].headRepo, 'fork6/demo')
  assert.equal(res.prs[1].headRepo, 'fork6/demo', 'même fork → même résolution')
  assert.equal(res.prs[2].headRepo, 'fork9/demo')
  assert.ok(res.prs.every((pr) => isForkPr(pr)), 'les trois MR sont des forks')
})
