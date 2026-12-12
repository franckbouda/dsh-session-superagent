// GitLab 适配层的单元测试：不联网，全部用假 fetch。
//
// 为什么要有：GitLab 与 GitHub 的条目形状不同（author 不是 user、description 不是 body、
// iid 不是 number、评论走 notes 且与系统注记混排、PRIVATE-TOKEN 认证、x-next-page 翻页）。
// 归一化写错的话，下游的筛选/唤醒逻辑会静默失效 —— 这正是「看起来有数据，但永远不叫醒」那类 bug。
//
// 夹具取自 2026-12-07 gitlab.com 公开 API 真机响应 + 官方文档 doc/api/notes 示例（issue #7）。
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  GITLAB_API, gitlabProjectId, normalizeGitlabState, normalizeGitlabItem, normalizeGitlabList,
  listGitlabItems, fetchGitlabLastComment, fetchGitlabItemComments, addGitlabComment, addGitlabLabel,
  gitlabWhoami, gitlabRepo, getGitlabItem, mapGitlabRepoAccess,
  DEFAULT_ACK_LABEL_GITLAB, isValidGitlabLabel, suggestGitlabLabel, ensureGitlabLabel, gitlabHasLabel, gitlabLabels,
  listGitlabMrPs, fetchGitlabMrComments, fetchGitlabMrApprovals, fetchGitlabMrPipeline,
  gitlabApproverKeys, pickNewApprovals, gitlabApproverFp,
} from '../lib/gitlab.js'

// 真机形状（gitlab-com/www-gitlab-com issue 35366，2026-12-07 实测）
const gitlabIssue = (over = {}) => ({
  id: 177956629, iid: 35366, project_id: 5,
  title: 'Add GitLab connector', description: '正文内容',
  state: 'opened',
  created_at: '2025-12-01T14:53:17.410Z', updated_at: '2026-12-07T19:48:32.616Z',
  labels: ['automation:ml', 'type::maintenance'],
  assignees: [{ id: 11758441, username: 'dbiryukov', name: 'Dmytro Biryukov' }],
  author: { id: 11758441, username: 'dbiryukov', name: 'Dmytro Biryukov', state: 'active' },
  user_notes_count: 64,
  web_url: 'https://gitlab.com/gitlab-com/www-gitlab-com/-/work_items/35366',
  ...over,
})

// 真机形状（doc/api/notes 示例：body / author.username / system / created_at）
const gitlabNote = (over = {}) => ({
  id: 305, body: 'Text of the comment',
  author: { id: 1, username: 'pipin', name: 'Pip', state: 'active' },
  created_at: '2013-10-02T09:56:03Z', updated_at: '2013-10-02T09:56:03Z',
  system: false, noteable_id: 121, noteable_type: 'Issue', project_id: 5, noteable_iid: 121,
  ...over,
})

const okRes = (data, headers = {}) => ({ ok: true, status: 200, text: async () => JSON.stringify(data), headers })
const errRes = (status, body = 'boom') => ({ ok: false, status, text: async () => body })
const created201 = () => ({ ok: true, status: 201, text: async () => '{}' })

test('GitLab state 归一：opened 算开着，closed/merged/locked 算关闭；坏输入不抛', () => {
  assert.equal(normalizeGitlabState('opened'), 'open')
  assert.equal(normalizeGitlabState('closed'), 'closed')
  assert.equal(normalizeGitlabState('merged'), 'closed', 'MR merged 也算关闭（为 #9 留的口径）')
  assert.equal(normalizeGitlabState('locked'), 'closed')
  // 反向：坏输入不抛、回落 open
  assert.equal(normalizeGitlabState(undefined), 'open')
  assert.equal(normalizeGitlabState(''), 'open')
  assert.equal(normalizeGitlabState('whatever'), 'open')
})

test('GitLab issue 归一成下游认识的形状（真机夹具：author/description/iid/scoped 标签）', () => {
  const issue = normalizeGitlabItem(gitlabIssue())
  assert.equal(issue.number, '35366', 'iid 是给人看的编号，统一成字符串')
  assert.equal(issue.title, 'Add GitLab connector')
  assert.equal(issue.body, '正文内容', 'description → body（GitLab 没有 body 字段）')
  assert.equal(issue.state, 'open')
  assert.equal(issue.state_reason, null, 'GitLab 没有 state_reason')
  assert.equal(issue.user.login, 'dbiryukov', 'author.username → user.login（GitLab 没有 user 字段）')
  assert.deepEqual(issue.labels.map((l) => l.name), ['automation:ml', 'type::maintenance'], 'scoped 标签原样保留')
  assert.deepEqual(issue.assignees, [{ login: 'dbiryukov' }], 'assignees[] 用户对象 → [{login}]')
  assert.equal(issue.comments, 64, 'user_notes_count → comments')
  assert.equal(issue.html_url, 'https://gitlab.com/gitlab-com/www-gitlab-com/-/work_items/35366', 'web_url → html_url')
  assert.equal(issue.updated_at, '2026-12-07T19:48:32.616Z')
})

test('归一的逆情况：缺 author/iid/labels 不抛，编号回退 id，空输入也安全', () => {
  const bare = normalizeGitlabItem({ id: 99, title: 't', state: 'closed' })
  assert.equal(bare.number, '99', 'iid 缺失时回退 id')
  assert.equal(bare.user.login, '?')
  assert.deepEqual(bare.labels, [])
  assert.deepEqual(bare.assignees, [])
  assert.equal(bare.body, '')
  assert.equal(bare.state, 'closed')
  assert.equal(bare.comments, undefined, 'user_notes_count 缺失时不编字段')
  const empty = normalizeGitlabItem(null)
  assert.equal(empty.number, '')
  assert.equal(empty.state, 'open')
})

test('issue 列表按 updated_at 倒序；非数组输入不抛', () => {
  const list = normalizeGitlabList([
    gitlabIssue({ iid: 1, updated_at: '2026-12-01T00:00:00Z' }),
    gitlabIssue({ iid: 2, updated_at: '2026-12-03T00:00:00Z' }),
    gitlabIssue({ iid: 3, updated_at: '2026-12-02T00:00:00Z' }),
  ])
  assert.equal(list.length, 3)
  assert.deepEqual(list.map((i) => i.number), ['2', '3', '1'], '最近更新的排前面')
  assert.deepEqual(normalizeGitlabList(null), [], '非数组输入 → 空列表，不抛 TypeError')
  assert.deepEqual(normalizeGitlabList('nope'), [])
})

test('拉列表：URL 形状（state=all、order_by=updated_at、per_page、page）与 private-token 头', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url, init })
    return okRes([])
  }
  const out = await listGitlabItems({ repo: 'gitlab-com/www-gitlab-com', token: 'glpat-x', perPage: 30, fetchImpl })
  assert.equal(out.ok, true)
  assert.equal(seen.length, 1)
  assert.ok(seen[0].url.startsWith(GITLAB_API + '/projects/gitlab-com%2Fwww-gitlab-com/issues?'), 'URL 形状要对：' + seen[0].url)
  assert.ok(seen[0].url.includes('state=all'), 'state=all：开着的和关着的都要')
  assert.ok(seen[0].url.includes('order_by=updated_at&sort=desc'))
  assert.ok(seen[0].url.includes('per_page=30'))
  assert.ok(seen[0].url.includes('page=1'))
  assert.equal(seen[0].init.headers['private-token'], 'glpat-x', 'GitLab 认证头是 private-token')
  assert.equal(seen[0].init.headers.authorization, undefined, '别用 GitHub/Gitee 的认证头')
  // 子组路径也要 URL-encoded
  const seen2 = []
  await listGitlabItems({ repo: 'group/sub/proj', fetchImpl: async (url) => { seen2.push(url); return okRes([]) } })
  assert.ok(seen2[0].includes('/projects/group%2Fsub%2Fproj/issues?'), '子组路径 URL-encoded：' + seen2[0])
})

test('拉列表：x-next-page 头翻页，翻完为止', async () => {
  const pages = []
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    pages.push(page)
    if (page === 1) return okRes([gitlabIssue({ iid: 1 })], { 'x-next-page': '2', 'x-page': '1', 'x-per-page': '1', 'x-total': '2', 'x-total-pages': '2' })
    if (page === 2) return okRes([gitlabIssue({ iid: 2 })], { 'x-next-page': '', 'x-page': '2' })
    return okRes([])
  }
  const out = await listGitlabItems({ repo: 'o/r', perPage: 1, fetchImpl })
  assert.deepEqual(pages, [1, 2], '有 x-next-page 就继续翻')
  assert.equal(out.items.length, 2)
  assert.equal(out.truncated, false, '翻完了就不算截断')
})

test('拉列表：第 1 页失败 → 整体失败带状态码；第 2 页失败 → truncated 如实上报（G3）', async () => {
  const out1 = await listGitlabItems({ repo: 'o/r', fetchImpl: async () => errRes(401, '{"message":"401 Unauthorized"}') })
  assert.equal(out1.ok, false)
  assert.equal(out1.status, 401)

  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) return okRes([gitlabIssue({ iid: 1 })], { 'x-next-page': '2' })
    return errRes(500)
  }
  const out2 = await listGitlabItems({ repo: 'o/r', perPage: 1, fetchImpl })
  assert.equal(out2.ok, true, '第 1 页成功：返回拿到的部分')
  assert.equal(out2.items.length, 1)
  assert.equal(out2.truncated, true, '第 2 页失败：数据不全，不能当完整水位推进')
})

test('拉列表：10 页上限 → truncated（翻到上限仍有下一页）', async () => {
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes([gitlabIssue({ iid: page })], { 'x-next-page': String(page + 1) })
  }
  const out = await listGitlabItems({ repo: 'o/r', perPage: 1, fetchImpl })
  assert.equal(out.items.length, 10, '最多翻 10 页')
  assert.equal(out.truncated, true, '到上限仍有下一页 → 报 truncated，不许静默截断')
})

test('最后评论：sort=desc 取第一条人工评论（跳过 system notes）；self 判定；URL 带 activity_filter 与显式 desc（#32）', async () => {
  // #32：请求 sort=desc（最新在前），直接取第一条非系统注记。
  // 夹具按 desc 时服务器返回的顺序排列：最新的（id 4）在最前。
  const notes = [
    gitlabNote({ id: 4, system: false, body: 'last', author: { username: 'bob' }, created_at: '2026-12-04T00:00:00Z' }),
    gitlabNote({ id: 3, system: true, body: 'closed', created_at: '2026-12-03T00:00:00Z' }),
    gitlabNote({ id: 2, system: false, body: 'first', author: { username: 'alice' }, created_at: '2026-12-02T00:00:00Z' }),
    gitlabNote({ id: 1, system: true, body: 'assigned to @x', created_at: '2026-12-01T00:00:00Z' }),
  ]
  const seen = []
  const fetchImpl = async (url) => { seen.push(url); return okRes(notes) }
  const last = await fetchGitlabLastComment({ repo: 'o/r', item: { number: '35366' }, selfLogin: 'bob', fetchImpl })
  assert.equal(last.login, 'bob', 'system notes 不算评论；desc 下第一条人工注记就是最新的一条')
  assert.equal(last.at, '2026-12-04T00:00:00Z')
  assert.equal(last.self, true)
  const other = await fetchGitlabLastComment({ repo: 'o/r', item: { number: '35366' }, selfLogin: 'alice', fetchImpl })
  assert.equal(other.self, false, '最后一条是 bob 留的，alice 不是 self')
  assert.ok(seen[0].includes('/projects/o%2Fr/issues/35366/notes?'), seen[0])
  assert.ok(seen[0].includes('activity_filter=only_comments'), '只请求人工评论')
  assert.ok(seen[0].includes('sort=desc&order_by=created_at'), '最新评论就在 desc 的第 1 页（#32）')
})

test('最后评论：withStatus 区分「请求失败」与「没有评论」（水位安全）', async () => {
  const failed = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => errRes(401) })
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 401, '失败绝不能被当成「没有新评论」推进水位')

  const empty = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => okRes([]) })
  assert.equal(empty.ok, true)
  assert.equal(empty.comment, null, '空列表 → comment: null')

  const onlySystem = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => okRes([gitlabNote({ system: true })]) })
  assert.equal(onlySystem.ok, true)
  assert.equal(onlySystem.comment, null, '只有系统注记 → 当没有人评论')

  const noNumber = await fetchGitlabLastComment({ repo: 'o/r', item: {}, withStatus: true, fetchImpl: async () => okRes([]) })
  assert.equal(noNumber.ok, false, '缺编号 → 报错')
})

// ---------------------------------------------------------------------------
// #32 : fils longs — sort=desc en page 1 d'abord, descente bornée uniquement
// si la page est intégralement système. Cas sonde du tri : 501 notes.
// ---------------------------------------------------------------------------

const systemNote = (id) => gitlabNote({ id, system: true, body: 'system ' + id, author: { username: 'bot' }, created_at: '2026-12-01T00:00:00Z' })
const humanNote = (id) => gitlabNote({ id, system: false, body: 'note ' + id, author: { username: 'user' + id }, created_at: '2026-12-02T00:00:00Z' })

test('#32 régression : 501 notes — la note 501 (latest) revient dans les DEUX modes avec truncated:false et UNE requête', async () => {
  // desc : la plus récente d'abord. La page 1 (100 entrées) contient déjà la note 501.
  const notes = []
  for (let id = 501; id >= 1; id -= 1) notes.push(humanNote(id))
  let requests = 0
  const fetchImpl = async (url) => {
    requests += 1
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes(notes.slice((page - 1) * 100, page * 100))
  }
  const plain = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, fetchImpl })
  assert.equal(requests, 1, 'desc : une requête suffit (l’ancien parcours asc coûtait 5-6)')
  assert.equal(plain.login, 'user501', 'la note 501 (latest) doit revenir')
  assert.equal(plain.self, false)

  requests = 0
  const strict = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl })
  assert.equal(requests, 1, 'withStatus : toujours une seule requête')
  assert.equal(strict.ok, true)
  assert.equal(strict.comment.login, 'user501', 'note 501 aussi en mode strict (bug précédent : truncated:true → écartée)')
  assert.equal(strict.truncated, false, 'latest trouvée → pas de troncature')
})

test('#32 régression : exactement 1000 notes — la plus récente humaine → toujours UNE requête, truncated:false', async () => {
  const notes = []
  for (let id = 1000; id >= 1; id -= 1) notes.push(humanNote(id))
  let requests = 0
  const fetchImpl = async (url) => {
    requests += 1
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes(notes.slice((page - 1) * 100, page * 100))
  }
  const strict = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl })
  assert.equal(strict.ok, true)
  assert.equal(strict.comment.login, 'user1000')
  assert.equal(strict.truncated, false)
  assert.equal(requests, 1)
})

test('#32 régression : notes système seules → comment:null ; plafond atteint → truncated:true honnête', async () => {
  // ① Quelques notes système (page épuisée) → personne n'a commenté, pas de troncature.
  const few = [systemNote(1), systemNote(2), systemNote(3)]
  const fewRes = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => okRes(few) })
  assert.equal(fewRes.ok, true)
  assert.equal(fewRes.comment, null, 'notes système seules → comment:null')
  assert.equal(fewRes.truncated, false)

  // ② Pages système pleines avec x-next-page jusqu'au plafond borné → truncated:true
  //    (signalement honnête : l'appelant ne doit pas avancer le curseur).
  let requests = 0
  const fetchImpl = async (url) => {
    requests += 1
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes(Array.from({ length: 100 }, (_, i) => systemNote((page - 1) * 100 + i + 1)), { 'x-next-page': String(page + 1) })
  }
  const many = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl })
  assert.equal(many.ok, true)
  assert.equal(many.comment, null)
  assert.equal(many.truncated, true, 'plafond atteint sans commentaire humain → truncated signalé honnêtement')
  assert.equal(requests, 5, 'plafond borné : 5 pages au maximum')
})

test('#32 : page intégralement système → on descend et le commentaire humain profond est trouvé (borné)', async () => {
  let requests = 0
  const fetchImpl = async (url) => {
    requests += 1
    const page = Number(new URL(url).searchParams.get('page'))
    if (page < 3) return okRes(Array.from({ length: 100 }, (_, i) => systemNote((page - 1) * 100 + i + 1)), { 'x-next-page': String(page + 1) })
    // Page 3 : 99 système puis une humaine (id 201) — plus de page suivante.
    const notes = Array.from({ length: 99 }, (_, i) => systemNote(200 + i))
    notes.push(humanNote(201))
    return okRes(notes, { 'x-next-page': '' })
  }
  const res = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.comment.login, 'user201', 'commentaire humain page 3 : trouvé en descendant')
  assert.equal(res.truncated, false, 'trouvé → pas de troncature')
  assert.equal(requests, 3, 'ne descend que les pages intégralement système')
})

test('#32 régression : erreur réseau → withStatus {ok:false} / mode simple null (pas de throw)', async () => {
  const failed = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => errRes(500, 'boom') })
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 500, 'échec ≠ « pas de commentaire » (sémantique withStatus conservée)')
  const plain = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, fetchImpl: async () => errRes(500, 'boom') })
  assert.equal(plain, null, 'mode simple : erreur → null (calibre inchangé)')
})

test('#32 garde : fetchGitlabMrComments (collecte tout) >1000 notes → truncated honnête', async () => {
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes(Array.from({ length: 100 }, (_, i) => ({ id: (page - 1) * 100 + i + 1, body: 'n', author: { username: 'u' }, created_at: '2026-12-01T00:00:00Z', system: false })))
  }
  const res = await fetchGitlabMrComments({ repo: 'o/r', number: 7, fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.comments.length, 1000, 'plafond 10 pages × 100 conservé pour la collecte complète')
  assert.equal(res.truncated, true, '>1000 notes : plafond atteint → truncated honnête')
})

test('评论列表：内部形状 {id, body, user.login, created_at}，system 被过滤', async () => {
  const notes = [
    gitlabNote({ id: 11, system: false, body: 'hello', author: { username: 'alice' }, created_at: '2026-12-01T00:00:00Z' }),
    gitlabNote({ id: 12, system: true, body: 'moved' }),
  ]
  const out = await fetchGitlabItemComments({ repo: 'o/r', number: '35366', fetchImpl: async () => okRes(notes) })
  assert.equal(out.ok, true)
  assert.equal(out.comments.length, 1, '系统注记被过滤')
  assert.deepEqual(out.comments[0], { id: 11, body: 'hello', user: { login: 'alice' }, created_at: '2026-12-01T00:00:00Z' })
  const noNumber = await fetchGitlabItemComments({ repo: 'o/r', number: '', fetchImpl: async () => okRes([]) })
  assert.equal(noNumber.ok, false)
})

test('写评论：POST /issues/:iid/notes，body 参数；token 进 private-token 头，缺 token 不发该头', async () => {
  let captured = null
  const res = await addGitlabComment({ repo: 'o/r', token: 'glpat-x', number: '35366', body: '已处理', fetchImpl: async (url, init) => { captured = { url, init }; return created201() } })
  assert.equal(res.ok, true)
  assert.ok(captured.url.endsWith('/projects/o%2Fr/issues/35366/notes'), captured.url)
  assert.equal(captured.init.method, 'POST')
  assert.deepEqual(JSON.parse(captured.init.body), { body: '已处理' })
  assert.equal(captured.init.headers['private-token'], 'glpat-x')
  let captured2 = null
  await addGitlabComment({ repo: 'o/r', number: 1, body: 'x', fetchImpl: async (url, init) => { captured2 = init; return created201() } })
  assert.equal(captured2.headers['private-token'], undefined, '缺 token 时不发认证头')
})

test('打标签：PUT /issues/:iid，body { add_labels: name }（增量追加；绝不发 labels 键——那是全量替换）（#26）', async () => {
  let captured = null
  const res = await addGitlabLabel({ repo: 'o/r', token: 't', number: 7, label: '  主理鱼:已处理  ', fetchImpl: async (url, init) => { captured = { url, init }; return created201() } })
  assert.equal(res.ok, true)
  // #26：GitLab 没有 POST .../issues/:iid/labels 路由（404）——文档化的增量路由是
  // PUT /projects/:id/issues/:issue_iid + add_labels。路径不带 /labels 后缀。
  assert.ok(captured.url.endsWith('/projects/o%2Fr/issues/7'), 'PUT 路径到 issue 为止（无 /labels）：' + captured.url)
  assert.equal(captured.init.method, 'PUT')
  const body = JSON.parse(captured.init.body)
  assert.deepEqual(body, { add_labels: '主理鱼:已处理' }, 'add_labels = 字符串，标签名 trim')
  assert.equal('labels' in body, false, 'labels 键是 PUT 全量替换：会清掉现有标签，禁用')
  // API 错误（403/404）→ 结构化 {ok:false}，不抛
  const forbidden = await addGitlabLabel({ repo: 'o/r', number: 7, label: 'x', fetchImpl: async () => errRes(403, '403 Forbidden') })
  assert.equal(forbidden.ok, false)
  assert.equal(forbidden.status, 403)
  const notFound = await addGitlabLabel({ repo: 'o/r', number: 7, label: 'x', fetchImpl: async () => errRes(404) })
  assert.equal(notFound.ok, false)
  assert.equal(notFound.status, 404)
  const empty = await addGitlabLabel({ repo: 'o/r', number: 7, label: '   ', fetchImpl: async () => created201() })
  assert.equal(empty.ok, false, '空标签名 → 报错，不发请求')
})

test('whoami / repo / 单条 issue：URL 与归一', async () => {
  const urls = []
  const f = async (url) => { urls.push(url); return okRes({ id: 1, username: 'me' }) }
  await gitlabWhoami({ token: 't', fetchImpl: f })
  assert.ok(urls[0].endsWith('/user'), urls[0])
  await gitlabRepo({ repo: 'o/r', fetchImpl: f })
  assert.ok(urls[1].endsWith('/projects/o%2Fr'), urls[1])
  const single = await getGitlabItem({ repo: 'o/r', number: '35366', fetchImpl: async () => okRes(gitlabIssue()) })
  assert.equal(single.ok, true)
  assert.equal(single.item.number, '35366')
  assert.equal(single.item.user.login, 'dbiryukov')
  const missing = await getGitlabItem({ repo: 'o/r', number: '', fetchImpl: async () => okRes({}) })
  assert.equal(missing.ok, false)
})

test('repoAccess 映射：visibility/forked/archived/issues_enabled + access_level>=30 才可写；无 permissions → push=null（G7 逆情况）', () => {
  const rw = mapGitlabRepoAccess('o/r', { visibility: 'private', issues_enabled: true })
  assert.equal(rw.private, true)
  assert.equal(rw.push, null, '没有 permissions 字段 → 不知道，不许猜 false（只读）')

  const dev = mapGitlabRepoAccess('o/r', { visibility: 'public', permissions: { project_access: { access_level: 30 } } })
  assert.equal(dev.push, true, 'Developer(30) 可推送')
  assert.equal(dev.private, false)

  const reporter = mapGitlabRepoAccess('o/r', { permissions: { project_access: { access_level: 20 }, group_access: { access_level: 10 } } })
  assert.equal(reporter.push, false, 'Reporter(20) 不可推送')

  const maintainer = mapGitlabRepoAccess('o/r', { permissions: { project_access: { access_level: 20 }, group_access: { access_level: 40 } } })
  assert.equal(maintainer.push, true, 'group Maintainer(40) 也可写（取 project/group 较高者）')

  const forked = mapGitlabRepoAccess('o/r', { forked_from_project: { path_with_namespace: 'up/stream' }, archived: true, issues_enabled: false })
  assert.equal(forked.fork, true)
  assert.equal(forked.parent, 'up/stream')
  assert.equal(forked.archived, true, 'GitLab 有 archived 字段（Gitee 没有）')
  assert.equal(forked.hasIssues, false)
  assert.equal(forked.disabled, false, 'GitLab 没有 disabled 字段：保持 false 不瞎猜')
})

test('ensureGitlabLabel：已存在 → 不 POST；列标签失败 → 绝不盲发 POST（G6）；正常创建 → POST {name,color}', async () => {
  const posts1 = []
  const f1 = async (url, init) => {
    if (init && init.method === 'POST') posts1.push(url)
    return okRes([{ name: '主理鱼:已处理', color: '#ededed' }])
  }
  const r1 = await ensureGitlabLabel({ repo: 'o/r', label: '主理鱼:已处理', fetchImpl: f1 })
  assert.equal(r1.ok, true)
  assert.equal(r1.created, false)
  assert.equal(r1.reason, 'already-exists')
  assert.equal(posts1.length, 0, '已存在：不再 POST')

  const posts2 = []
  const f2 = async (url, init) => {
    if (init && init.method === 'POST') posts2.push(url)
    return errRes(401)
  }
  const r2 = await ensureGitlabLabel({ repo: 'o/r', label: '主理鱼:已处理', fetchImpl: f2 })
  assert.equal(r2.ok, false)
  assert.equal(r2.reason, 'list-failed', '查不到现有标签：如实回报，不盲发')
  assert.equal(posts2.length, 0, 'G6：列标签失败时绝不盲发 POST（等于在别人仓库造重复标签）')

  const seen3 = []
  const f3 = async (url, init) => {
    seen3.push({ url, init })
    if (init && init.method === 'POST') return created201()
    return okRes([{ name: 'other', color: '#ffffff' }])
  }
  const r3 = await ensureGitlabLabel({ repo: 'o/r', label: '主理鱼:已处理', fetchImpl: f3 })
  assert.equal(r3.ok, true)
  assert.equal(r3.created, true)
  const post = seen3.find((s) => s.init && s.init.method === 'POST')
  assert.ok(post, '应该有一次 POST')
  assert.ok(post.url.endsWith('/projects/o%2Fr/labels'), post.url)
  assert.deepEqual(JSON.parse(post.init.body), { name: '主理鱼:已处理', color: '#ededed' }, 'GitLab 要求 color 为带 # 的 hex')

  const r4 = await ensureGitlabLabel({ repo: 'o/r', label: '   ', fetchImpl: async () => okRes([]) })
  assert.equal(r4.ok, false)
  assert.equal(r4.error, 'label is required', '纯空白标签 → 缺标签（与 Gitee 同口径，先于 invalid-name 分支）')

  const r5 = await ensureGitlabLabel({ repo: 'o/r', label: 'bad\u0001name', fetchImpl: async () => okRes([]) })
  assert.equal(r5.ok, false)
  assert.equal(r5.reason, 'invalid-name', '非空但含控制字符 → invalid-name')
  assert.equal(r5.suggestion, DEFAULT_ACK_LABEL_GITLAB)
})

// ---------------------------------------------------------------------------
// #37 : au-delà de la première page — pagination jusqu'à épuisement confirmé
// ---------------------------------------------------------------------------

const fillerLabels = (page) => Array.from({ length: 100 }, (_, i) => ({ name: 'label-' + page + '-' + i, color: '#ffffff' }))

test('#37 régression : label en page 6 — pagination jusqu’à épuisement confirmé → trouvé sans POST', async () => {
  const pages = []
  const posts = []
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') { posts.push(url); return created201() }
    const page = Number(new URL(url).searchParams.get('page'))
    pages.push(page)
    if (page < 6) return okRes(fillerLabels(page), { 'x-next-page': String(page + 1) })
    return okRes([{ name: '主理鱼:已处理', color: '#ededed' }], { 'x-next-page': '' })
  }
  const res = await ensureGitlabLabel({ repo: 'o/r', label: '主理鱼:已处理', fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.created, false)
  assert.equal(res.reason, 'already-exists', 'label page 6 : trouvé après pagination, sans POST aveugle (ancien plafond 5 pages → POST → 409 → create-failed)')
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6], 'paginate jusqu’à l’épuisement confirmé (x-next-page vide)')
  assert.equal(posts.length, 0)
})

test('#37 garde : 403 en cours de pagination → list-failed, jamais de POST aveugle', async () => {
  const posts = []
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') { posts.push(url); return created201() }
    const page = Number(new URL(url).searchParams.get('page'))
    if (page === 1) return okRes(fillerLabels(1), { 'x-next-page': '2' })
    return errRes(403, '403 Forbidden')
  }
  const res = await ensureGitlabLabel({ repo: 'o/r', label: '主理鱼:已处理', fetchImpl })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'list-failed')
  assert.equal(res.status, 403)
  assert.equal(posts.length, 0, 'G6 : lecture impossible → jamais de POST aveugle')
})

test('#37 régression : 409 à la création → {ok:true, created:false, reason:already-exists} (idempotent, deux appels)', async () => {
  let posts = 0
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') { posts += 1; return errRes(409, '{"message":"Label already exists"}') }
    return okRes([], {})
  }
  const first = await ensureGitlabLabel({ repo: 'o/r', label: '主理鱼:已处理', fetchImpl })
  assert.equal(first.ok, true, '409 = la label existe déjà (course entre GET et POST) : succès idempotent, pas create-failed')
  assert.equal(first.created, false)
  assert.equal(first.reason, 'already-exists')
  const second = await ensureGitlabLabel({ repo: 'o/r', label: '主理鱼:已处理', fetchImpl })
  assert.equal(second.ok, true)
  assert.equal(second.reason, 'already-exists', 'second appel : même idempotence')
  assert.equal(posts, 2, 'un POST par appel, chacun mappé sur already-exists')
})

test('#37 régression : plafond de pagination sans épuisement confirmé → list-incomplete, pas de POST', async () => {
  let gets = 0
  const posts = []
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') { posts.push(url); return created201() }
    gets += 1
    return okRes(fillerLabels(gets), { 'x-next-page': String(gets + 1) })
  }
  const res = await ensureGitlabLabel({ repo: 'o/r', label: '主理鱼:已处理', fetchImpl })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'list-incomplete', 'plafond atteint sans épuisement confirmé → signaler au lieu de POSTer aveuglement')
  assert.equal(posts.length, 0, 'jamais de POST aveugle quand la lecture est incomplète')
  assert.equal(gets, 50, 'plafond = 50 pages (5000 labels)')
})

test('#37 : gitlabLabels (diagnostic) pagine jusqu’à l’épuisement et expose la limite atteinte', async () => {
  // ① Pagination : label en page 3 → présent dans data, truncated:false
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    if (page < 3) return okRes(fillerLabels(page), { 'x-next-page': String(page + 1) })
    return okRes([{ name: '主理鱼:已处理' }], { 'x-next-page': '' })
  }
  const res = await gitlabLabels({ repo: 'o/r', fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.data.length, 201, '3 pages : 100 + 100 + 1')
  assert.ok(gitlabHasLabel(res.data, '主理鱼:已处理'), 'label page 3 : trouvé par le diagnostic (l’ancien code lisait 1 seule page)')
  assert.equal(res.truncated, false)

  // ② Plafond sans épuisement → truncated:true explicite (honnêteté du diagnostic)
  let gets = 0
  const endless = async () => { gets += 1; return okRes(fillerLabels(gets), { 'x-next-page': String(gets + 1) }) }
  const capped = await gitlabLabels({ repo: 'o/r', fetchImpl: endless })
  assert.equal(capped.ok, true)
  assert.equal(capped.truncated, true, 'limite atteinte → truncated exposé dans le résultat')
  assert.equal(gets, 50, 'même plafond borné que ensureGitlabLabel')

  // ③ Échec → {ok:false, status} structuré, forme inchangée
  const failed = await gitlabLabels({ repo: 'o/r', fetchImpl: async () => errRes(401) })
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 401)
})

test('标签名规则：GitLab 无 Gitee 式白名单 —— 单冒号/空格合法（逆对照），空/控制字符非法', () => {
  assert.equal(DEFAULT_ACK_LABEL_GITLAB, '主理鱼:已处理', 'GitLab 允许单冒号：默认标签与 GitHub 相同（Gitee 才要连字符变体）')
  assert.equal(isValidGitlabLabel('主理鱼:已处理'), true)
  assert.equal(isValidGitlabLabel('trainee maintainer'), true, '空格合法（真机样例）')
  assert.equal(isValidGitlabLabel('automation:ml'), true, '单冒号标签合法（真机样例）')
  assert.equal(isValidGitlabLabel('  padded  '), true, 'trim 后校验')
  assert.equal(isValidGitlabLabel(''), false)
  assert.equal(isValidGitlabLabel('   '), false)
  assert.equal(isValidGitlabLabel('bad\u0001name'), false, '控制字符非法')
  assert.equal(isValidGitlabLabel(null), false)
  assert.equal(suggestGitlabLabel('  x  '), 'x', 'suggest 只 trim')
  assert.equal(suggestGitlabLabel(''), DEFAULT_ACK_LABEL_GITLAB)
})

test('gitlabHasLabel：逐字比较；空目标 false；非数组 false', () => {
  const list = [{ name: 'bug' }, { name: 'Type::Maintenance' }]
  assert.equal(gitlabHasLabel(list, 'bug'), true)
  assert.equal(gitlabHasLabel(list, 'Bug'), false, 'GitLab 标签名区分大小写，逐字比')
  assert.equal(gitlabHasLabel(list, 'Type::Maintenance'), true, 'scoped 标签整体比较')
  assert.equal(gitlabHasLabel(list, ''), false)
  assert.equal(gitlabHasLabel(null, 'bug'), false)
})

test('gitlabProjectId：命名空间路径 URL-encoded（含子组）', () => {
  assert.equal(gitlabProjectId('o/r'), 'o%2Fr')
  assert.equal(gitlabProjectId('group/sub/proj'), 'group%2Fsub%2Fproj')
  assert.equal(gitlabProjectId('  o/r  '), 'o%2Fr', '先 trim')
})

// ---------------------------------------------------------------------------
// MR 追踪（issue #9）：listGitlabMrPs / fetchGitlabMrComments / fetchGitlabMrApprovals
// 夹具取自 doc/api/merge_requests 与 doc/api/notes 示例形状（2026-12-08 核对）。
// ---------------------------------------------------------------------------

const gitlabMr = (over = {}) => ({
  id: 9001, iid: 7, project_id: 5,
  title: 'Add MR watch', state: 'opened',
  draft: false, work_in_progress: false,
  author: { id: 11, username: 'me', name: 'Me' },
  source_branch: 'feat/mr-watch', target_branch: 'main',
  sha: 'aaa1111',
  source_project: { id: 6, path_with_namespace: 'forker/demo' },
  target_project: { id: 5, path_with_namespace: 'acme/demo' },
  detailed_merge_status: 'can_be_merged',
  head_pipeline: { id: 77, status: 'failed', sha: 'aaa1111' },
  ...over,
})

const okFetch = (body) => async () => ({ ok: true, status: 200, headers: {}, text: async () => JSON.stringify(body) })

test('listGitlabMrPs：MR → PR 模型（fork 判定字段、草稿、pipeline/merge 状态、headAuthor 保守空）', async () => {
  const requested = []
  const fetchImpl = async (url) => { requested.push(String(url)); return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([gitlabMr()]) } }
  const res = await listGitlabMrPs({ repo: 'acme/demo', token: 't', author: 'me', fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.prs.length, 1)
  const pr = res.prs[0]
  assert.equal(pr.number, 7)
  assert.equal(pr.title, 'Add MR watch')
  assert.equal(pr.draft, false)
  assert.equal(pr.headRepo, 'forker/demo', 'source_project → headRepo（≠ baseRepo → isForkPr）')
  assert.equal(pr.baseRepo, 'acme/demo')
  assert.equal(pr.headLogin, 'me')
  assert.equal(pr.headRef, 'feat/mr-watch')
  assert.equal(pr.headOid, 'aaa1111')
  assert.equal(pr.headAuthor, '', 'commit 通道保守关闭：列表里没有 commit 作者')
  assert.equal(pr.mergeStatus, 'can_be_merged')
  assert.equal(pr.pipelineStatus, 'failed')
  // 请求形状：state=opened + author 过滤 + 翻页参数
  assert.match(requested[0], /merge_requests\?state=opened/)
  assert.match(requested[0], /author_username=me/)
  assert.match(requested[0], /per_page=100/)
})

test('listGitlabMrPs：work_in_progress 老字段也算草稿；首页失败返回结构化错误', async () => {
  const res = await listGitlabMrPs({ repo: 'acme/demo', fetchImpl: okFetch([gitlabMr({ draft: false, work_in_progress: true })]) })
  assert.equal(res.prs[0].draft, true, '老版本 GitLab 用 work_in_progress')
  const bad = await listGitlabMrPs({ repo: 'acme/demo', fetchImpl: async () => ({ ok: false, status: 401, headers: {}, text: async () => '401 Unauthorized' }) })
  assert.equal(bad.ok, false)
  assert.equal(bad.status, 401)
})

test('fetchGitlabMrPipeline：#40 — détail → trois états distincts (connu / sans pipeline / inconnu)', async () => {
  // État connu : head_pipeline avec statut.
  const withPipeline = await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7,
    fetchImpl: okFetch({ iid: 7, head_pipeline: { id: 77, status: 'running' }, pipeline: null }),
  })
  assert.deepEqual(withPipeline, { ok: true, pipelineStatus: 'running', noPipeline: false })
  // Repli sur `pipeline` quand head_pipeline est null (forme ancienne).
  const legacy = await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7,
    fetchImpl: okFetch({ iid: 7, head_pipeline: null, pipeline: { id: 5, status: 'success' } }),
  })
  assert.deepEqual(legacy, { ok: true, pipelineStatus: 'success', noPipeline: false })
  // Détail obtenu, aucun pipeline (champs à null) → « sans pipeline » confirmé.
  const none = await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7,
    fetchImpl: okFetch({ iid: 7, head_pipeline: null, pipeline: null }),
  })
  assert.deepEqual(none, { ok: true, pipelineStatus: null, noPipeline: true })
  // Détail illisible (404) → « inconnu » (jamais confondu avec « sans pipeline »).
  const failed = await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7,
    fetchImpl: async () => ({ ok: false, status: 404, headers: {}, text: async () => '404 MR Not Found' }),
  })
  assert.deepEqual(failed, { ok: false, pipelineStatus: null, noPipeline: false })
  // Numéro invalide → inconnu, zéro appel au repos.
  let calls = 0
  const invalid = await fetchGitlabMrPipeline({ repo: 'acme/demo', number: 'x', fetchImpl: async () => { calls += 1; return okFetch({}) } })
  assert.equal(invalid.ok, false)
  assert.equal(calls, 0, 'numéro invalide → aucun appel')
  // Forme de l'URL : détail d'une MR (pas la liste).
  const seen = []
  await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7, token: 'glpat-x',
    fetchImpl: async (url, init) => { seen.push({ url, init }); return okFetch({ iid: 7, head_pipeline: null, pipeline: null }) },
  })
  assert.ok(seen[0].url.includes('/projects/acme%2Fdemo/merge_requests/7'), 'URL détail : ' + seen[0].url)
  assert.equal(seen[0].init.headers['private-token'], 'glpat-x')
})

test('fetchGitlabMrComments：notes → PR 评论通道形状（系统注记过滤、URL 带 MR 路径与 only_comments）', async () => {
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(String(url))
    return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([
      { id: 101, body: 'Hello', author: { username: 'alice' }, created_at: '2026-12-08T00:00:00Z', system: false },
      { id: 102, body: 'assigned to @bob', author: { username: 'me' }, created_at: '2026-12-08T00:01:00Z', system: true },
    ]) }
  }
  const res = await fetchGitlabMrComments({ repo: 'acme/demo', number: 7, fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.comments.length, 1, '系统注记要滤掉')
  assert.deepEqual(res.comments[0], { id: 101, author: 'alice', body: 'Hello', createdAt: '2026-12-08T00:00:00Z' })
  assert.match(requested[0], /merge_requests\/7\/notes/, 'MR 评论走 merge_requests 路径（issues 路径拿不到）')
  assert.match(requested[0], /activity_filter=only_comments/)
  assert.match(requested[0], /sort=desc/, '#117 : latest first — les notes récentes doivent tomber en page 1')
})

test('fetchGitlabMrComments：缺 number 时报错且不发请求', async () => {
  let called = 0
  const fetchImpl = async () => { called += 1; return { ok: true, status: 200, headers: {}, text: async () => '[]' } }
  const res = await fetchGitlabMrComments({ repo: 'acme/demo', fetchImpl })
  assert.equal(res.ok, false)
  assert.equal(called, 0)
})

test('fetchGitlabMrApprovals：approved_by → review 通道（合成 id = 数量、state、无时间）', async () => {
  const res = await fetchGitlabMrApprovals({ repo: 'acme/demo', number: 7, fetchImpl: okFetch({ approved_by: [{ user: { username: 'bob' } }, { user: { username: 'carol' } }], approvals_required: 2, approvals_left: 0 }) })
  assert.equal(res.ok, true)
  assert.equal(res.approvals.length, 2)
  assert.deepEqual(res.approvals.map((a) => a.author), ['bob', 'carol'])
  assert.equal(res.approvals[0].id, 2, '合成水位 id = approved_by 数量')
  assert.equal(res.approvals[0].state, 'APPROVED')
  assert.equal(res.approvals[0].submittedAt, '', 'GitLab 不返回审批时间')
})

test('fetchGitlabMrApprovals：无人审批 → 空列表（合法）；401 → 结构化错误', async () => {
  const empty = await fetchGitlabMrApprovals({ repo: 'acme/demo', number: 7, fetchImpl: okFetch({ approved_by: [] }) })
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.approvals, [])
  const bad = await fetchGitlabMrApprovals({ repo: 'acme/demo', number: 7, fetchImpl: async () => ({ ok: false, status: 401, headers: {}, text: async () => '401 Unauthorized' }) })
  assert.equal(bad.ok, false)
  assert.equal(bad.status, 401, 'approvals 端点匿名也 401（与 notes/labels 相同）')
})

// ── #33 : détection des approbateurs par IDENTITÉ (et non par le nombre) ──────
// Le endpoint approvals ne renvoie ni id de revue ni horodatage : la fraîcheur se
// calcule sur l'ensemble des auteurs déjà vus (ligne obs), pas sur le count.

test('#33 : gitlabApproverKeys — clés AUTEUR normalisées, triées, dédupliquées (pas le nombre)', () => {
  const mk = (authors) => authors.map((author) => ({ id: authors.length, author, state: 'APPROVED', submittedAt: '', inlineCount: 0 }))
  assert.deepEqual(gitlabApproverKeys(mk(['bob', 'carol', 'bob', ''])), ['bob', 'carol'], 'doublons et auteur vide exclus, tri alphabétique')
  assert.deepEqual(gitlabApproverKeys(mk(['@BOB', 'bob'])), ['bob'], 'normalisation (casse, @) : un seul auteur')
  assert.deepEqual(gitlabApproverKeys([]), [])
  assert.deepEqual(gitlabApproverKeys(undefined), [])
  assert.deepEqual(gitlabApproverKeys(null), [])
})

test('#33 : pickNewApprovals — delta par identité : remplacement, ajout, retrait, répétition', () => {
  const mk = (authors) => authors.map((author) => ({ id: authors.length, author, state: 'APPROVED', submittedAt: '', inlineCount: 0 }))
  // Remplacement à nombre constant : alice → bob (même id synthétique = 1) → bob est nouveau.
  assert.deepEqual(pickNewApprovals(mk(['bob']), ['alice']).map((a) => a.author), ['bob'])
  // Ajout : seul le delta (bob), pas les déjà-vus (alice).
  assert.deepEqual(pickNewApprovals(mk(['alice', 'bob']), ['alice']).map((a) => a.author), ['bob'])
  // Retrait : plus personne de nouveau (politique conservée : pas d'événement de retrait).
  assert.deepEqual(pickNewApprovals(mk(['alice']), ['alice', 'bob']), [])
  // Répétition / second enregistrement du même auteur : rien de nouveau.
  assert.deepEqual(pickNewApprovals(mk(['alice', 'alice']), ['alice']), [])
  // Doublon d'un auteur jamais vu : une seule entrée (pas de doublon dans le réveil).
  assert.deepEqual(pickNewApprovals(mk(['alice', 'alice']), []).map((a) => a.author), ['alice'])
  // Normalisation : '@BOB' déjà vu sous 'bob' → rien de nouveau.
  assert.deepEqual(pickNewApprovals(mk(['@BOB']), ['bob']), [])
  // Entrées sans auteur identifiable : jamais « nouvelles ».
  assert.deepEqual(pickNewApprovals(mk(['']), []), [])
  // Ensembles vides / absents : tout le monde est nouveau.
  assert.deepEqual(pickNewApprovals(mk(['bob']), []).map((a) => a.author), ['bob'])
  assert.deepEqual(pickNewApprovals(mk(['bob']), undefined).map((a) => a.author), ['bob'])
})

test('#33 : gitlabApproverFp — empreinte courte stable de l\'ensemble d\'auteurs (4e segment du curseur)', () => {
  assert.equal(gitlabApproverFp([]), '', 'ensemble vide → pas de segment de curseur')
  assert.equal(gitlabApproverFp(undefined), '')
  assert.equal(gitlabApproverFp(['bob']), gitlabApproverFp(['bob']), 'stable pour un même ensemble')
  assert.notEqual(gitlabApproverFp(['bob']), gitlabApproverFp(['alice']), 'auteurs différents → empreintes différentes')
  assert.notEqual(gitlabApproverFp(['alice', 'bob']), gitlabApproverFp(['bob']), 'ensemble différent → empreinte différente')
  assert.equal(gitlabApproverFp(['bob', 'alice']), gitlabApproverFp(['alice', 'bob']), 'ordre et doublons insignifiants')
  assert.match(gitlabApproverFp(['bob']), /^[0-9a-f]{12}$/, 'empreinte : 12 hex (prête pour le segment « : »-séparé)')
})

// #117 : plus de 1000 notes — sort=desc met la plus récente en page 1. Auparavant asc
// + plafond 10 pages : la note déclencheuse (au-delà de la position 1000) n'était jamais
// lue, l'appelant voyait « unchanged » et la note était perdue.
test('#117 : >1000 notes en desc — la note la plus récente (1001) est lue en page 1', async () => {
  const TOTAL = 1001
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    // GitLab renvoie en desc : page 1 = les 100 plus récentes (1001..902), page 2 = 901..802…
    const start = TOTAL - (page - 1) * 100
    const ids = []
    for (let id = start; id > start - 100 && id >= 1; id -= 1) ids.push(id)
    return okRes(ids.map((id) => gitlabNote({ id, system: false, author: { username: 'u' + id } })))
  }
  const res = await fetchGitlabMrComments({ repo: 'o/r', number: 7, fetchImpl })
  assert.equal(res.ok, true)
  assert.ok(res.comments.some((c) => c.id === 1001), 'la note 1001 (latest) doit être lue (desc → page 1)')
  assert.equal(res.comments.length, 1000, 'plafond 10 pages × 100 conservé')
  assert.equal(res.truncated, true, '1001 notes > plafond 1000 → truncated honnête')
  // Détection (pickNewComments filtre par id, indépendant de l'ordre) : curseur à 1000 → seule 1001 est nouvelle.
  assert.deepEqual(res.comments.filter((c) => c.id > 1000).map((c) => c.id), [1001], 'seule la note 1001 est nouvelle (curseur 1000)')
})

test('#117 : erreur de page intermédiaire → ok:false (watermark non avancé, relecture au cycle suivant)', async () => {
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    if (page === 1) return okRes(Array.from({ length: 100 }, (_, i) => gitlabNote({ id: 1001 - i, system: false, author: { username: 'u' } })))
    return { ok: false, status: 503, headers: {}, text: async () => 'boom' }
  }
  const res = await fetchGitlabMrComments({ repo: 'o/r', number: 7, fetchImpl })
  assert.equal(res.ok, false, 'échec page 2 → ok:false : le caller saute la MR et relit (pas de perte silencieuse)')
})
