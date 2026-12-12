// issue #8：GitLab provider 接线验收 —— 只走真实工具 / HTTP 入口，不改生产实现。
// 所有状态都落在临时目录；GitLab 请求全部由本地假 fetch 应答（形状与真机一致，见 lib/gitlab.js 头注释）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { parseRepoSpec, defaultAckLabelFor } from '../lib/watch.js'

const ENV_KEYS = ['DSH_SUPERAGENT_STATE', 'DSH_SUPERAGENT_NO_POLL']
const snapshotEnv = () => Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
const restoreEnv = (snapshot) => {
  for (const key of ENV_KEYS) {
    if (snapshot[key] === undefined) delete process.env[key]
    else process.env[key] = snapshot[key]
  }
}

// import 之前先指向临时目录，杜绝任何装载期写入真实 ~/.dsh 的可能。
const processEnv = snapshotEnv()
const processFetch = globalThis.fetch
process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-gitlab-provider-import-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'

const mod = await import('../lib/index.js')
import { parsePrCursor } from '../lib/pr-watch.js'
import { gitlabApproverFp } from '../lib/gitlab.js'
const tools = []
const routes = new Map()
const sessionId = 'session-gitlab-provider'
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: {
    register: (route) => {
      routes.set(route.path, route)
      return () => {}
    },
  },
  agents: { currentInitiator: () => ({ id: sessionId }), get: () => null },
  get: () => null,
  on() {},
  effect: (fn) => fn(),
  inject: () => {},
}
mod.apply(ctx)

const start = tools.find((tool) => tool.name === 'watch_start')
const prStart = tools.find((tool) => tool.name === 'watch_pr_start')
const stop = tools.find((tool) => tool.name === 'watch_stop')
assert.ok(start && prStart && stop, '验收所需的工具都已注册')

test.after(() => {
  globalThis.fetch = processFetch
  restoreEnv(processEnv)
})

function useTempState(prefix, noPoll) {
  const previous = snapshotEnv()
  process.env.DSH_SUPERAGENT_STATE = tempDir(prefix)
  process.env.DSH_SUPERAGENT_NO_POLL = noPoll
  assertTempStateDir(prefix)
  return () => restoreEnv(previous)
}

// —— 路由层假 req/res（同 test/routes.test.mjs 的模式）——
function makeReq(method, url, body, headers) {
  const handlers = {}
  const req = {
    method,
    url,
    headers: headers || {},
    on(event, cb) {
      ;(handlers[event] ||= []).push(cb)
      return req
    },
    destroy() {},
  }
  queueMicrotask(() => {
    if (body !== undefined) for (const cb of handlers.data || []) cb(Buffer.from(body))
    for (const cb of handlers.end || []) cb()
  })
  return req
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    chunks: [],
    setHeader(k, v) {
      this.headers[k] = v
    },
    end(chunk) {
      if (chunk !== undefined) this.chunks.push(chunk)
    },
    get body() {
      return this.chunks.join('')
    },
    json() {
      return JSON.parse(this.body)
    },
  }
}

async function call(method, path, body, headers) {
  const route = routes.get(path.split('?')[0])
  assert.ok(route, '路由不存在：' + path.split('?')[0])
  const res = makeRes()
  await route.handler(makeReq(method, path, body === undefined ? undefined : JSON.stringify(body), headers), res)
  return res
}

// —— GitLab 真机形状 fixtures（与 lib/gitlab.js 头注释、test/gitlab.test.mjs 同源）——
// 假令牌用片段拼接：连续书写的 glpat-… 会被 GitHub push protection 当成真密钥拦下（422）。
const GITLAB_TOKEN = ['glpat', 'testtoken00000000000000'].join('-')
const gitlabProject = (extra = {}) => ({
  id: 42,
  path_with_namespace: 'acme/demo',
  visibility: 'public',
  issues_enabled: true,
  archived: false,
  permissions: { project_access: { access_level: 40 }, group_access: null },
  ...extra,
})
const gitlabIssue = (iid, extra = {}) => ({
  id: iid,
  iid,
  project_id: 42,
  title: 'GitLab issue ' + iid,
  description: 'body',
  state: 'opened',
  labels: [{ name: 'bug' }],
  assignees: [],
  author: { username: 'alice' },
  user_notes_count: 0,
  updated_at: '2026-12-07T12:00:00Z',
  created_at: '2026-12-07T11:00:00Z',
  web_url: 'https://gitlab.com/acme/demo/-/issues/' + iid,
  ...extra,
})

function writeGitlabSecret() {
  writeFileSync(join(process.env.DSH_SUPERAGENT_STATE, 'secrets.json'),
    JSON.stringify({ gitlabToken: GITLAB_TOKEN }), { mode: 0o600 })
}

// ---------------------------------------------------------------------------
// 纯函数：仓库解析与 ack 标签默认值
// ---------------------------------------------------------------------------

test('parseRepoSpec：gitlab: 前缀、URL、嵌套 group（含反向用例与 GitHub/Gitee 回归守护）', () => {
  assert.deepEqual(parseRepoSpec('gitlab:acme/demo'),
    { ok: true, provider: 'gitlab', repo: 'acme/demo', spec: 'gitlab:acme/demo' })
  assert.deepEqual(parseRepoSpec('gitlab：acme/demo'),
    { ok: true, provider: 'gitlab', repo: 'acme/demo', spec: 'gitlab:acme/demo' })
  assert.deepEqual(parseRepoSpec('https://gitlab.com/acme/demo'),
    { ok: true, provider: 'gitlab', repo: 'acme/demo', spec: 'gitlab:acme/demo' })
  assert.deepEqual(parseRepoSpec('https://gitlab.com/acme/demo.git'),
    { ok: true, provider: 'gitlab', repo: 'acme/demo', spec: 'gitlab:acme/demo' })
  // 嵌套 group：GitLab 保留全部段；GitHub/Gitee 保持取前两段的旧行为
  assert.deepEqual(parseRepoSpec('gitlab:group/sub/proj'),
    { ok: true, provider: 'gitlab', repo: 'group/sub/proj', spec: 'gitlab:group/sub/proj' })
  assert.equal(parseRepoSpec('o/r').provider, 'github')
  assert.equal(parseRepoSpec('gitee:o/r').provider, 'gitee')
  assert.equal(parseRepoSpec('a/b/c').repo, 'a/b')
  // 反向：缺段、点段、非法字符、不支持的主机
  assert.equal(parseRepoSpec('gitlab:acme').ok, false)
  assert.equal(parseRepoSpec('gitlab:acme/../b').ok, false)
  assert.equal(parseRepoSpec('gitlab:ac me/demo').ok, false)
  const badHost = parseRepoSpec('https://example.com/o/r')
  assert.equal(badHost.ok, false)
  assert.match(badHost.error, /gitlab\.com/)
})

test('ack 标签默认值：GitLab 用「主理鱼:已处理」，配置可覆盖，Gitee/GitHub 不变', () => {
  assert.equal(defaultAckLabelFor('gitlab', {}), '主理鱼:已处理')
  assert.equal(defaultAckLabelFor('gitlab', { gitlab: 'custom:label' }), 'custom:label')
  assert.equal(defaultAckLabelFor('gitee', {}), '主理鱼-已处理')
  assert.equal(defaultAckLabelFor('github', {}), '主理鱼:已处理')
  // GitLab 允许半角冒号（真实示例 automation:ml）；空值/控制字符回落默认
  assert.equal(mod.normalizeDefaultAckLabel('automation:ml', 'gitlab', '主理鱼:已处理'), 'automation:ml')
  assert.equal(mod.normalizeDefaultAckLabel('   ', 'gitlab', '主理鱼:已处理'), '主理鱼:已处理')
  assert.equal(mod.normalizeDefaultAckLabel('bad\u0001name', 'gitlab', '主理鱼:已处理'), '主理鱼:已处理')
  const brand = mod.resolveBrandConfig({})
  assert.equal(brand.defaultAckLabels.gitlab, '主理鱼:已处理')
  assert.equal(brand.defaultAckLabels.github, '主理鱼:已处理')
  assert.equal(brand.defaultAckLabels.gitee, '主理鱼-已处理')
})

test('wakeSourceFacts：GitLab 嵌套 group 的 repo 也能从唤醒文本推导', () => {
  const nested = mod.__test.wakeSourceFacts('【主理鱼】group/sub/proj 有 2 条新动态\n正文', {})
  assert.equal(nested.repo, 'group/sub/proj')
  const flat = mod.__test.wakeSourceFacts('【主理鱼】acme/demo 有 1 条新动态\n正文', {})
  assert.equal(flat.repo, 'acme/demo')
})

// ---------------------------------------------------------------------------
// 工具入口：watch_start / watch_pr_start
// ---------------------------------------------------------------------------

test('watch_start：gitlab:owner/name 建守 + 体检走 REST + repoAccess 落地', async () => {
  const restore = useTempState('zhuli-gitlab-start-', '0')
  const originalFetch = globalThis.fetch
  const requested = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    requested.push({ url, init })
    const pathname = new URL(url).pathname
    if (pathname === '/api/v4/projects/acme%2Fdemo') {
      return { ok: true, status: 200, text: async () => JSON.stringify(gitlabProject()) }
    }
    return { ok: false, status: 404, text: async () => '{}' }
  }
  try {
    writeGitlabSecret()
    await start.execute({ repo: 'gitlab:acme/demo' })
    const id = 'gitlab:acme/demo#' + sessionId
    const entry = mod.__test.readState().watchers[id]
    assert.ok(entry, 'watcher 应已建立：' + id)
    assert.equal(entry.provider, 'gitlab')
    assert.equal(entry.repo, 'acme/demo')
    assert.equal(entry.ackLabel, '主理鱼:已处理')
    // 体检走 GitLab REST（不是 gh），并带上令牌头
    const precheck = requested.find((r) => r.url.includes('/api/v4/projects/acme%2Fdemo'))
    assert.ok(precheck, '体检应请求 GET /api/v4/projects/acme%2Fdemo')
    assert.equal(precheck.init && precheck.init.headers && precheck.init.headers['private-token'], GITLAB_TOKEN)
    // repoAccess：access_level 40 ≥ 30 → push=true；公开仓库
    assert.equal(entry.repoAccess.push, true)
    assert.equal(entry.repoAccess.private, false)
    assert.equal(entry.repoAccess.hasIssues, true)
  } finally {
    globalThis.fetch = originalFetch
    try { await stop.execute({ repo: 'gitlab:acme/demo' }) } catch { /* 清理失败不影响断言 */ }
    restore()
  }
})

test('watch_pr_start：GitLab 仓库被接受（issue #9 已实现 MR 追踪），建守', async () => {
  const restore = useTempState('zhuli-gitlab-pr-', '1')
  try {
    const out = await prStart.execute({ repo: 'gitlab:acme/demo' })
    const text = typeof out === 'string' ? out : JSON.stringify(out)
    assert.match(text, /watching PR acme\/demo/)
    const state = mod.__test.readState()
    const prWatcher = Object.values(state.watchers || {})
      .find((w) => w && w.provider === 'gitlab' && w.kind === 'pr')
    assert.ok(prWatcher, 'PR 守应已建立')
    assert.equal(prWatcher.id, 'pr:gitlab:acme/demo#' + sessionId)
  } finally {
    restore()
  }
})

// ---------------------------------------------------------------------------
// MR 轮询主体：pollPrOnce 的 GitLab 分支（评论 + 审批唤醒、水位推进、自评论不唤醒）
// ---------------------------------------------------------------------------

/** GitLab MR 真机形状（doc/api/merge_requests 示例 + 2026-12-08 核对）。 */
const gitlabMrRaw = (over = {}) => ({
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

test('pollPrOnce：GitLab MR 分支——评论+审批唤醒、水位推进、无新动静不重唤、自评论不自唤', async () => {
  const restore = useTempState('zhuli-gitlab-mr-', '1')
  const wakeCalls = []
  const wake = (ctx, sid, text, settled) => {
    wakeCalls.push(text)
    if (settled) settled({ ok: true })
    return { ok: true }
  }
  const notes = [
    { id: 101, body: 'Please fix the edge case', author: { username: 'alice' }, created_at: '2026-12-08T00:00:00Z', system: false },
    { id: 102, body: 'assigned to @me', author: { username: 'me' }, created_at: '2026-12-08T00:01:00Z', system: true },
  ]
  const approvals = { approved_by: [{ user: { username: 'bob' } }], approvals_required: 1, approvals_left: 0 }
  const requested = []
  const fetchImpl = async (input) => {
    const url = String(input)
    requested.push(url)
    if (url.includes('/merge_requests?')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([gitlabMrRaw()]) }
    if (url.includes('/merge_requests/7/notes')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify(notes) }
    if (url.includes('/merge_requests/7/approvals')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify(approvals) }
    if (url.includes('/api/v4/user')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify({ username: 'me' }) }
    return { ok: false, status: 404, headers: {}, text: async () => '{}' }
  }
  try {
    const entry = {
      id: 'pr:gitlab:acme/demo#session-gitlab-mr', repo: 'acme/demo', provider: 'gitlab',
      sessionId: 'session-gitlab-mr', kind: 'pr', intervalSec: 300, enabled: true,
      observe: false, audit: false, adversarialAudit: false, auditMode: 'subagent', goal: null,
      seenComments: {}, watermarkVersion: 2, round: 0, obs: {},
    }
    // ① 首轮：已有评论（alice）+ 审批（bob）→ 唤醒一次，水位记到 101/1
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { selfLogin: 'me', fetchImpl, wake })
    assert.equal(wakeCalls.length, 1, '首轮应交付已有评论+审批')
    assert.match(wakeCalls[0], /【PR 响应】acme\/demo#7/)
    assert.match(wakeCalls[0], /alice/, '评论者要出现')
    assert.match(wakeCalls[0], /bob/, '审批者要出现')
    assert.match(wakeCalls[0], /MR 状态：流水线：失败 · 合并：可合并/, 'GitLab 状态行（zh）')
    assert.ok(!wakeCalls[0].includes('assigned to @me'), '系统注记不该当评论展开')
    const delivered = entry.obs['pr:7/comment'] && entry.obs['pr:7/comment'].delivered
    assert.ok(delivered, '水位行应写入')
    const cursor1 = parsePrCursor(delivered.cursor)
    assert.equal(cursor1.commentId, 101)
    assert.equal(cursor1.reviewId, 1, '审批水位 = approved_by 数量（合成 id）')
    // 请求形状核对
    assert.ok(requested.some((u) => u.includes('/api/v4/projects/acme%2Fdemo/merge_requests?state=opened')))
    assert.ok(requested.some((u) => u.includes('/merge_requests/7/notes') && u.includes('activity_filter=only_comments')))
    assert.ok(requested.some((u) => u.includes('/merge_requests/7/approvals')))

    // ② 第二轮：无新动静 → 不重唤
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { selfLogin: 'me', fetchImpl, wake })
    assert.equal(wakeCalls.length, 1, '无新动静不该再唤醒')

    // ③ 第三轮：新评论（103）+ 新审批（carol，数量 1→2）→ 再唤醒。
    // #33 : le réveil ne nomme que le DELTA d'approbateurs — carol vient d'arriver,
    // bob (déjà vu) n'est pas ré-annoncé (« 1 approbation », plus « 2 »).
    notes.push({ id: 103, body: 'Any update?', author: { username: 'alice' }, created_at: '2026-12-08T01:00:00Z', system: false })
    approvals.approved_by.push({ user: { username: 'carol' } })
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl, wake })
    assert.equal(wakeCalls.length, 2)
    assert.match(wakeCalls[1], /Any update\?/)
    assert.match(wakeCalls[1], /^【Suivi MR】acme\/demo#7 — 1 nouveau commentaire, 1 approbation/)
    assert.match(wakeCalls[1], /^Revue de carol — approbation$/m)
    assert.doesNotMatch(wakeCalls[1], /Revue de bob/, '#33 : bob (déjà vu) ne doit pas être ré-annoncé')
    assert.match(wakeCalls[1], /^État de la MR : Pipeline : en échec · Fusion : fusionnable$/m)
    assert.doesNotMatch(wakeCalls[1], /\p{Script=Han}/u)
    assert.deepEqual(mod.__test.wakeSourceFacts(wakeCalls[1], 'gitlab'), { repo: 'acme/demo', cause: 'pr', channel: 'gitlab' })
    const cursor3 = parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor)
    assert.equal(cursor3.commentId, 103)
    assert.equal(cursor3.reviewId, 2)

    // ④ 反向用例：我们自己的人工评论不自唤醒
    notes.push({ id: 104, body: 'my own note', author: { username: 'me' }, created_at: '2026-12-08T02:00:00Z', system: false })
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { selfLogin: 'me', fetchImpl, wake })
    assert.equal(wakeCalls.length, 2, '自己的评论不许把自己叫醒')
  } finally {
    restore()
  }
})

// ---------------------------------------------------------------------------
// #33 : approbations GitLab — distinguer l'identité de l'approbateur du nombre
// d'enregistrements.
//
// L'ancien watermark synthétisait un id égal au NOMBRE d'approbations
// (approved_by.length) : une rotation alice → bob à nombre constant était
// invisible (le curseur ne bougeait pas), et un second enregistrement pour le
// même auteur ré-annonçait cet auteur (toutes les entrées partageaient le
// même id synthétique). La détection se fait désormais par identité : ensemble
// d'auteurs vu stocké sur la ligne obs, delta (courant − vu) émis seulement
// quand le traitement aboutit.
// ---------------------------------------------------------------------------

const mr33Entry = (sid) => ({
  id: 'pr:gitlab:acme/demo#' + sid, repo: 'acme/demo', provider: 'gitlab',
  sessionId: sid, kind: 'pr', intervalSec: 300, enabled: true,
  observe: false, audit: false, adversarialAudit: false, auditMode: 'subagent', goal: null,
  seenComments: {}, watermarkVersion: 2, round: 0, obs: {},
})

const mr33Fetch = (approvals) => async (input) => {
  const url = String(input)
  if (url.includes('/merge_requests?')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([gitlabMrRaw()]) }
  if (url.includes('/merge_requests/7/notes')) return { ok: true, status: 200, headers: {}, text: async () => '[]' }
  if (url.includes('/merge_requests/7/approvals')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify(approvals) }
  if (url.includes('/api/v4/user')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify({ username: 'me' }) }
  return { ok: false, status: 404, headers: {}, text: async () => '{}' }
}

test('#33 : rotation à nombre constant (alice → bob) → nouvel événement nommant bob', async () => {
  const restore = useTempState('zhuli-gitlab-mr33-swap-', '1')
  const wakeCalls = []
  const wake = (_ctx, _sid, text, settled) => { wakeCalls.push(text); if (settled) settled({ ok: true }); return { ok: true } }
  const approvals = { approved_by: [{ user: { username: 'alice' } }], approvals_required: 1, approvals_left: 0 }
  try {
    const entry = mr33Entry('session-gitlab-mr33-swap')
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 1, 'baseline : alice approuve → un réveil')
    assert.match(wakeCalls[0], /Revue de alice — approbation/)
    const cursor1 = entry.obs['pr:7/comment'].delivered.cursor
    // Rotation alice → bob : le nombre d'enregistrements reste à 1 (même id
    // synthétique côté ancien code), mais l'approbateur est différent →
    // nouvel événement obligatoire (critère d'acceptation #33).
    approvals.approved_by = [{ user: { username: 'bob' } }]
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 2, 'rotation à nombre constant : le nouvel approbateur doit déclencher un réveil')
    assert.match(wakeCalls[1], /1 approbation/)
    assert.match(wakeCalls[1], /Revue de bob — approbation/)
    assert.doesNotMatch(wakeCalls[1], /Revue de alice/, 'alice a été remplacée : son approbation ne doit pas revenir')
    const cursor2 = entry.obs['pr:7/comment'].delivered.cursor
    assert.notEqual(cursor2, cursor1, 'le curseur doit refléter le changement d\'approbateur')
    assert.match(cursor2, /^p1:0:1:aaa1111:[0-9a-f]{12}$/, '4e segment : empreinte de l\'ensemble d\'approbateurs')
    assert.deepEqual(entry.obs['pr:7/comment'].approverSet, ['bob'], 'l\'ensemble vu n\'avance qu\'après livraison réussie')
  } finally {
    restore()
  }
})

test('#33 : second enregistrement pour le même auteur → pas de doublon', async () => {
  const restore = useTempState('zhuli-gitlab-mr33-dup-', '1')
  const wakeCalls = []
  const wake = (_ctx, _sid, text, settled) => { wakeCalls.push(text); if (settled) settled({ ok: true }); return { ok: true } }
  const approvals = { approved_by: [{ user: { username: 'alice' } }], approvals_required: 2, approvals_left: 1 }
  try {
    const entry = mr33Entry('session-gitlab-mr33-dup')
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 1, 'baseline : alice approuve → un réveil')
    // Réapprobation par la même personne : un second enregistrement pour alice
    // (même auteur, ensemble d'auteurs inchangé). L'ancien code comparait le
    // NOMBRE (1 → 2) et ré-annonçait alice ; l'identité ne change pas → silence.
    approvals.approved_by = [{ user: { username: 'alice' } }, { user: { username: 'alice' } }]
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 1, 'réapprobation par le même auteur : aucun doublon')
    // Retrait puis réapprobation par le même auteur : toujours pas de doublon
    // (alice reste dans l'ensemble vu — la politique « retrait ignoré » est conservée).
    approvals.approved_by = []
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    approvals.approved_by = [{ user: { username: 'alice' } }]
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 1, 'retrait + réapprobation par le même auteur : toujours pas de doublon')
  } finally {
    restore()
  }
})

test('#33 : livraison en échec → curseur et ensemble d\'approbateurs inchangés, reprise livrée', async () => {
  const restore = useTempState('zhuli-gitlab-mr33-fail-', '1')
  const wakeCalls = []
  let failNext = false
  const wake = (_ctx, _sid, text, settled) => {
    wakeCalls.push(text)
    if (settled) settled(failNext ? { ok: false, reason: 'livraison impossible' } : { ok: true })
    return { ok: true }
  }
  const approvals = { approved_by: [{ user: { username: 'alice' } }], approvals_required: 1, approvals_left: 0 }
  try {
    const entry = mr33Entry('session-gitlab-mr33-fail')
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 1)
    const cursor1 = entry.obs['pr:7/comment'].delivered.cursor
    // Rotation alice → bob avec livraison en échec : le curseur et l'ensemble vu
    // ne doivent pas avancer (critère : le curseur n'avance qu'après un traitement réussi).
    approvals.approved_by = [{ user: { username: 'bob' } }]
    failNext = true
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 2, 'le réveil a bien été tenté malgré la rotation')
    assert.equal(entry.obs['pr:7/comment'].delivered.cursor, cursor1, 'livraison en échec : curseur inchangé')
    assert.deepEqual(entry.obs['pr:7/comment'].approverSet, ['alice'], 'livraison en échec : ensemble d\'approbateurs inchangé')
    // Reprise : même rotation, livraison réussie → bob est livré et le curseur avance.
    // (Le backoff post-échec — bumpFailure/nextAt — est un mécanisme existant : on
    // simule son expiration pour tester la reprise, pas le backoff.)
    entry.nextAt = null
    failNext = false
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 3)
    assert.match(wakeCalls[2], /Revue de bob — approbation/)
    assert.notEqual(entry.obs['pr:7/comment'].delivered.cursor, cursor1, 'reprise réussie : le curseur avance')
    assert.deepEqual(entry.obs['pr:7/comment'].approverSet, ['bob'])
  } finally {
    restore()
  }
})

test('#33 : contre-exemple — un seul approbateur, un enregistrement : comportement inchangé', async () => {
  const restore = useTempState('zhuli-gitlab-mr33-one-', '1')
  const wakeCalls = []
  const wake = (_ctx, _sid, text, settled) => { wakeCalls.push(text); if (settled) settled({ ok: true }); return { ok: true } }
  const approvals = { approved_by: [{ user: { username: 'alice' } }], approvals_required: 1, approvals_left: 0 }
  try {
    const entry = mr33Entry('session-gitlab-mr33-one')
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 1, 'un réveil pour l\'approbation existante')
    assert.match(wakeCalls[0], /Revue de alice — approbation/)
    assert.match(wakeCalls[0], /1 approbation/)
    const parsed = parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor)
    assert.equal(parsed.commentId, 0)
    assert.equal(parsed.reviewId, 1, 'reviewId reste le nombre d\'approbations (compatibilité du curseur)')
    // Le même état au tour suivant : rien de nouveau, pas de doublon.
    await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-CA' }, { selfLogin: 'me', fetchImpl: mr33Fetch(approvals), wake })
    assert.equal(wakeCalls.length, 1, 'même approbateur, même enregistrement : pas de doublon')
  } finally {
    restore()
  }
})

for (const scenario of ['liste 200 non-tableau', 'seconde page 200 non-tableau', 'ligne MR sans IID', 'projet source 503', 'fermeture confirmée']) {
  test('#100 : ' + scenario + ' — curseurs des MR GitLab', async (t) => {
    t.after(useTempState('zhuli-gitlab-mr-prune-', '1'))
    const id = 'pr:gitlab:acme/demo#' + sessionId
    const entry = {
      id, repo: 'acme/demo', provider: 'gitlab', sessionId, kind: 'pr', enabled: true,
      seenComments: {}, watermarkVersion: 2, round: 0, obs: {},
    }
    mod.__test.writeState({ watchers: { [id]: entry } })

    const mr = gitlabMrRaw({
      source_project: undefined, target_project: undefined, source_project_id: 6, target_project_id: 5,
    })
    const respond = (body, status = 200, headers = {}) => ({
      ok: status === 200, status, headers, text: async () => JSON.stringify(body),
    })
    let phase = 'initiale'
    const requests = []
    const fetchImpl = async (input) => {
      const { pathname, searchParams } = new URL(input)
      requests.push(pathname)
      if (pathname === '/api/v4/projects/acme%2Fdemo/merge_requests') {
        assert.equal(searchParams.get('state'), 'opened')
        if (phase === 'fermeture confirmée') return respond([])
        if (phase === 'liste 200 non-tableau') return respond({ message: 'Unexpected payload' })
        if (phase === 'ligne MR sans IID') return respond([{ title: mr.title }])
        if (phase === 'seconde page 200 non-tableau') {
          return searchParams.get('page') === '1'
            ? respond([{ ...mr, iid: 8, source_project_id: 5 }], 200, { 'x-next-page': '2' })
            : respond({ message: 'Unexpected payload' })
        }
        return respond([mr])
      }
      if (pathname === '/api/v4/projects/6') {
        return phase === 'projet source 503'
          ? respond({ message: 'Temporarily unavailable' }, 503)
          : respond({ path_with_namespace: 'forker/demo' })
      }
      if (pathname.endsWith('/7/notes')) {
        return respond([{ id: 101, body: 'Already delivered', author: { username: 'alice' }, system: false }])
      }
      if (pathname.endsWith('/7/approvals')) return respond({ approved_by: [{ user: { username: 'bob' } }] })
      throw new Error('Requête imprévue : ' + pathname)
    }
    const wakes = []
    const wake = (_ctx, _sid, text, settled) => { wakes.push(text); settled({ ok: true }); return { ok: true } }
    let polling
    t.after(mod.__test.setManualPoller((ctx, current, every) => {
      polling = mod.__test.pollPrOnce(ctx, current, every, null, { selfLogin: 'me', fetchImpl, wake }).then(() => current)
      return polling
    }))
    const poll = async () => {
      polling = null
      const res = await call('POST', '/session-superagent/watch', { action: 'poll', id })
      assert.equal(res.statusCode, 202, res.body)
      assert.ok(polling, 'le poller doit être appelé')
      const current = await polling
      // Laisser le .finally de la route persister l'entrée avant la relecture.
      await setImmediate()
      return { current, stored: mod.__test.readState().watchers[id] }
    }

    const key = 'pr:7/comment'
    const initial = (await poll()).stored
    assert.equal(wakes.length, 1)
    const cursor = initial.obs[key].delivered.cursor
    // #33 : 4e segment — empreinte de l'ensemble d'auteurs (bob) ; les 3 premiers
    // segments gardent leur format historique.
    assert.equal(cursor, 'p1:101:1:aaa1111:' + gitlabApproverFp(['bob']))
    assert.deepEqual(initial.seenComments, { 7: 101 })

    phase = scenario
    requests.length = 0
    const { current, stored } = await poll()
    if (scenario === 'fermeture confirmée') {
      assert.equal(current.obs[key], undefined)
      assert.equal(stored.obs[key], undefined, 'la fusion ne doit pas ressusciter le curseur purgé')
      assert.deepEqual(stored.seenComments, {})
      assert.equal(wakes.length, 1)
      return
    }
    assert.equal(current.obs[key]?.delivered?.cursor, cursor, 'le cycle incomplet ne doit pas purger la ligne')
    assert.deepEqual(current.seenComments, initial.seenComments)
    assert.equal(stored.obs[key]?.delivered?.cursor, cursor)
    assert.deepEqual(stored.seenComments, initial.seenComments)
    assert.equal(wakes.length, 1)
    assert.ok(!requests.some((path) => path.endsWith('/notes') || path.endsWith('/approvals')))
    if (scenario === 'liste 200 non-tableau') assert.ok(stored.lastError)
    else assert.equal(current.events?.at(-1)?.kind, 'defer', 'le cycle est signalé comme incomplet')
    if (scenario === 'projet source 503') assert.ok(requests.includes('/api/v4/projects/6'))

    phase = 'rétablie'
    requests.length = 0
    const recovered = (await poll()).stored
    assert.ok(requests.some((path) => path.endsWith('/7/notes')))
    assert.ok(requests.some((path) => path.endsWith('/7/approvals')))
    assert.equal(recovered.lastError, null)
    assert.equal(recovered.obs[key].delivered.cursor, cursor)
    assert.deepEqual(recovered.seenComments, initial.seenComments)
    assert.equal(wakes.length, 1, 'aucun rejeu des notes ou approbations déjà livrées après reprise')
  })
}

test('pollPrOnce：GitLab MR 分支——approvals 失败（401）记错误、不推水位', async () => {
  const restore = useTempState('zhuli-gitlab-mr401-', '1')
  const wakeCalls = []
  const wake = (ctx, sid, text, settled) => { wakeCalls.push(text); if (settled) settled({ ok: true }); return { ok: true } }
  const fetchImpl = async (input) => {
    const url = String(input)
    if (url.includes('/merge_requests?')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([gitlabMrRaw()]) }
    if (url.includes('/merge_requests/7/notes')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([]) }
    if (url.includes('/merge_requests/7/approvals')) return { ok: false, status: 401, headers: {}, text: async () => '401 Unauthorized' }
    return { ok: false, status: 404, headers: {}, text: async () => '{}' }
  }
  try {
    const entry = {
      id: 'pr:gitlab:acme/demo#session-gitlab-mr401', repo: 'acme/demo', provider: 'gitlab',
      sessionId: 'session-gitlab-mr401', kind: 'pr', intervalSec: 300, enabled: true,
      observe: false, audit: false, adversarialAudit: false, auditMode: 'subagent', goal: null,
      seenComments: {}, watermarkVersion: 2, round: 0, obs: {},
    }
    await mod.__test.pollPrOnce({}, entry, 300_000, null, { selfLogin: 'me', fetchImpl, wake })
    assert.equal(wakeCalls.length, 0, '审批拿不到就不该唤醒')
    assert.match(String(entry.lastError), /401|Unauthorized|令牌|凭证/i)
  } finally {
    restore()
  }
})

// ---------------------------------------------------------------------------
// 轮询主体：pollOnce 的 GitLab 分支（空列表 / 401 / 观察记录）
// ---------------------------------------------------------------------------

test('pollOnce：GitLab 分支——空列表「未变化」、401 标 needsReauth、since 生效、observe 记录本会唤醒', async () => {
  const restore = useTempState('zhuli-gitlab-poll-', '1')
  const originalFetch = globalThis.fetch
  const requested = []
  // 每个仓库一个可切换的应答
  const cases = {
    'acme%2Fdemo': { status: 200, body: '[]' },
    'acme%2Fobs': { status: 200, body: '[]' },
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    requested.push(url)
    const pathname = new URL(url).pathname
    const match = pathname.match(/^\/api\/v4\/projects\/([^/]+)\/issues$/)
    if (match) {
      const c = cases[match[1]] || { status: 404, body: '{}' }
      return { ok: c.status < 400, status: c.status, text: async () => c.body }
    }
    if (pathname.includes('/notes')) return { ok: true, status: 200, text: async () => '[]' }
    if (pathname === '/api/v4/user') return { ok: true, status: 200, text: async () => '{"username":"testbot"}' }
    return { ok: false, status: 404, text: async () => '{}' }
  }
  try {
    writeGitlabSecret()
    await start.execute({ repo: 'gitlab:acme/demo' })
    await start.execute({ repo: 'gitlab:acme/obs', observe: true })
    const demoId = 'gitlab:acme/demo#' + sessionId
    const obsId = 'gitlab:acme/obs#' + sessionId

    // ① 空列表 → 「未变化（GitLab 无 ETag…）」，不推错误
    // 注意：pollOnce 改的是传入的 entry 对象；落盘由轮询循环负责（直接调用时不写盘），
    // 所以断言打在同一个对象引用上，不重新 readState。
    const entry = mod.__test.readState().watchers[demoId]
    await mod.__test.pollOnce(ctx, entry, 60000, null)
    assert.ok(!entry.lastError, '空列表不该产生错误，实际：' + String(entry.lastError))
    assert.match(entry.lastDeferred, /未变化（GitLab 无 ETag/)
    assert.equal(entry.deferReason, 'unchanged')
    assert.ok(requested.some((u) => u.includes('/api/v4/projects/acme%2Fdemo/issues')),
      '应请求 GitLab issues 列表')
    assert.ok(!requested.some((u) => u.includes('updated_after')), '首轮没有水位，不该带 since')

    // ② 401 → needsReauth + 错误文案指向 GitLab 令牌；第二轮带上 updated_after
    cases['acme%2Fdemo'] = { status: 401, body: '{"message":"401 Unauthorized"}' }
    await mod.__test.pollOnce(ctx, entry, 60000, null)
    assert.equal(entry.needsReauth, true)
    assert.match(String(entry.lastError), /GitLab/)
    assert.match(String(entry.lastError), /令牌|凭证|PAT/i)
    const lastDemoUrl = requested.filter((u) => u.includes('/api/v4/projects/acme%2Fdemo/issues')).pop()
    assert.match(lastDemoUrl, /updated_after=/, '有水位后应带 updated_after 省流量')

    // ③ observe 守：有条目时记录「本会唤醒」，不真唤醒
    cases['acme%2Fobs'] = { status: 200, body: JSON.stringify([gitlabIssue(7)]) }
    const obsEntry = mod.__test.readState().watchers[obsId]
    await mod.__test.pollOnce(ctx, obsEntry, 60000, null)
    assert.equal(obsEntry.deferReason, 'observe')
    assert.match(obsEntry.lastDeferred, /仅观察：本轮本会唤醒 1 条（#7）/)
    assert.ok(!obsEntry.lastWake, 'observe 守不该产生真实唤醒')
    // 注意：observe 档在 splitBatch/fetchLastComments **之前**就短路返回（轻量记录），
    // 所以这里不断言 notes 探针 —— 那条路径由下面的 fetchLastComments 直测覆盖。
  } finally {
    globalThis.fetch = originalFetch
    restore()
  }
})

// ---------------------------------------------------------------------------
// #31 : watermark consommé (lastConsumedAt) vs horodatage de tentative (lastPoll)
// ---------------------------------------------------------------------------

test("pollOnce #31 : GitLab — le watermark n'avance que sur lot complet ; un échec ne fait pas glisser la fenêtre", async () => {
  const restore = useTempState('zhuli-gitlab-watermark-', '1')
  const originalFetch = globalThis.fetch
  const requested = []
  let issueStatus = 200
  let issueBody = '[]'
  globalThis.fetch = async (input) => {
    const url = String(input)
    requested.push(url)
    const pathname = new URL(url).pathname
    if (/^\/api\/v4\/projects\/([^/]+)\/issues$/.test(pathname)) {
      return { ok: issueStatus < 400, status: issueStatus, text: async () => issueBody }
    }
    if (pathname.includes('/notes')) return { ok: true, status: 200, text: async () => '[]' }
    if (pathname === '/api/v4/user') return { ok: true, status: 200, text: async () => '{"username":"testbot"}' }
    return { ok: false, status: 404, text: async () => '{}' }
  }
  try {
    writeGitlabSecret()
    await start.execute({ repo: 'gitlab:acme/demo' })
    const entry = mod.__test.readState().watchers['gitlab:acme/demo#' + sessionId]

    // ① Lot complet (vide) → lastConsumedAt (watermark consommé) est posé.
    issueStatus = 200; issueBody = '[]'
    await mod.__test.pollOnce(ctx, entry, 60000, null)
    const consumed = entry.lastConsumedAt
    assert.ok(consumed, 'lot complet → lastConsumedAt posé')
    assert.ok(entry.lastPoll, 'lastPoll (tentative) également posé')

    // ② Échec (500) → lastPoll avance (tentative) mais lastConsumedAt reste figé.
    await new Promise((r) => setTimeout(r, 5))
    issueStatus = 500; issueBody = '{}'
    await mod.__test.pollOnce(ctx, entry, 60000, null)
    assert.equal(entry.lastConsumedAt, consumed, 'échec → watermark figé (la fenêtre ne glisse pas)')
    assert.notEqual(entry.lastPoll, consumed, 'échec → lastPoll (tentative) avance quand même')

    // ③ Cycle suivant (succès) → updated_after dérivé du watermark figé, pas de lastPoll.
    //    Avec l'ancien bug (watermark = lastPoll), ce since aurait été lastPoll − 30 min
    //    (glissé pendant la panne) et les événements du début de panne auraient été perdus.
    issueStatus = 200; issueBody = '[]'
    await mod.__test.pollOnce(ctx, entry, 60000, null)
    const withSince = requested.filter((u) => u.includes('/issues?') && u.includes('updated_after')).pop()
    assert.ok(withSince, 'le cycle suivant porte updated_after (watermark connu)')
    const sinceParam = new URL(withSince).searchParams.get('updated_after')
    const expected = new Date(Date.parse(consumed) - 30 * 60 * 1000).toISOString()
    assert.equal(sinceParam, expected, "updated_after = lastConsumedAt − 30 min (fenêtre non glissée pendant la panne)")
  } finally {
    globalThis.fetch = originalFetch
    restore()
  }
})

// ---------------------------------------------------------------------------
// fetchLastComments 的 GitLab 分支：逐条 notes + self 判定用 GitLab 登录名
// ---------------------------------------------------------------------------

test('fetchLastComments：GitLab 分支逐条取 notes，跳过 system note，self 用 GitLab 登录名', async () => {
  const restore = useTempState('zhuli-gitlab-lastcomment-', '1')
  const originalFetch = globalThis.fetch
  const requested = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    requested.push(url)
    const pathname = new URL(url).pathname
    if (pathname.includes('/notes')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([
        { id: 1, body: 'system note', system: true, author: { username: 'bot' }, created_at: '2026-12-07T10:00:00Z' },
        { id: 2, body: 'human note', system: false, author: { username: 'alice' }, created_at: '2026-12-07T11:00:00Z' },
      ]) }
    }
    if (pathname === '/api/v4/user') return { ok: true, status: 200, text: async () => '{"username":"testbot"}' }
    return { ok: false, status: 404, text: async () => '{}' }
  }
  try {
    writeGitlabSecret()
    const item = { number: '7', comments: 1, user: { login: 'alice' }, updated_at: '2026-12-07T12:00:00Z' }
    await mod.__test.fetchLastComments('acme/obs', [item], 3, { provider: 'gitlab', token: GITLAB_TOKEN })
    assert.ok(requested.some((u) => u.includes('/api/v4/projects/acme%2Fobs/issues/7/notes')),
      '应请求 issue #7 的 notes（activity_filter=only_comments）')
    const notesUrl = requested.find((u) => u.includes('/notes'))
    assert.match(notesUrl, /activity_filter=only_comments/, '应带 only_comments 过滤')
    assert.match(notesUrl, /sort=desc/, '应显式 desc（最新评论在 page 1，#32）')
    assert.ok(requested.some((u) => u.includes('/api/v4/user')), '应取 GitLab 登录名做 self 判定')
    assert.ok(item.lastComment, 'lastComment 应落地')
    assert.equal(item.lastComment.login, 'alice', 'system note 应被跳过，取到最后一条人工评论')
    assert.equal(item.lastComment.self, false, 'testbot ≠ alice')
  } finally {
    globalThis.fetch = originalFetch
    restore()
  }
})

// ---------------------------------------------------------------------------
// 凭证路由：GitLab 令牌形状校验（与 Gitee 的 T19 纪律同款）
// ---------------------------------------------------------------------------

test('credentials 路由：GitLab 令牌校验 glpat- 形状，可配置可清除，Gitee 不受影响', async () => {
  const restore = useTempState('zhuli-gitlab-cred-', '1')
  try {
    const ok = await call('POST', '/session-superagent/credentials', { gitlabToken: ['glpat', 'abc123XYZ456789ABCDE'].join('-') })
    assert.equal(ok.statusCode, 200)
    assert.equal(ok.json().credentials.gitlabToken, 'configured')

    const bad = await call('POST', '/session-superagent/credentials', { gitlabToken: 'not-a-pat' })
    assert.equal(bad.statusCode, 400)
    assert.match(bad.json().error, /glpat-/)

    const cleared = await call('POST', '/session-superagent/credentials', { gitlabToken: '' })
    assert.equal(cleared.statusCode, 200)
    assert.equal(cleared.json().credentials.gitlabToken, 'none')

    // 回归守护：Gitee 令牌的既有校验不变
    const gitee = await call('POST', '/session-superagent/credentials', { giteeToken: 'a'.repeat(32) })
    assert.equal(gitee.statusCode, 200)
    assert.equal(gitee.json().credentials.giteeToken, 'configured')
    const giteeBad = await call('POST', '/session-superagent/credentials', { giteeToken: 'zzz' })
    assert.equal(giteeBad.statusCode, 400)
  } finally {
    restore()
  }
})

test('watch_pr_ack distingue le diagnostic français d’une erreur brute renvoyée par GitLab', async () => {
  const restore = useTempState('gitlab-pr-ack-fr-', '1')
  const originalFetch = globalThis.fetch
  try {
    const registered = []
    mod.apply({ ...ctx, tools: { register: (tool) => registered.push(tool) } }, { locale: 'fr' })
    const prStartFr = registered.find((tool) => tool.name === 'watch_pr_start')
    const prAckFr = registered.find((tool) => tool.name === 'watch_pr_ack')
    await prStartFr.execute({ repo: 'gitlab:acme/demo' })
    const args = { repo: 'gitlab:acme/demo', pr: 7 }
    globalThis.fetch = async () => new Response('{}', { status: 200 })
    const invalidShape = await prAckFr.execute(args)
    assert.match(invalidShape, /La liste des commentaires doit être un tableau\./)
    assert.doesNotMatch(invalidShape, /\p{Script=Han}/u)
    globalThis.fetch = async () => new Response('远程 number is required', { status: 403 })
    assert.match(await prAckFr.execute(args), /远程 number is required/)
    globalThis.fetch = async () => new Response('{}', { status: 200 })
    const jsonError = JSON.parse(await prAckFr.execute({ ...args, format: 'json' }))
    assert.equal(jsonError.schemaVersion, 1)
    assert.equal(jsonError.error, '拿最新评论失败：评论列表不是数组')
  } finally {
    globalThis.fetch = originalFetch
    restore()
  }
})

// Real tool and adapters, with an isolated state directory and an in-memory HTTP transport.
const sentinelGitlab = 'fixture-gitlab-only'
const sentinelGitee = 'fixture-gitee-only'
const bothForgeTokens = { gitlabToken: sentinelGitlab, giteeToken: sentinelGitee }
for (const [provider, scenario, credentials, expectedAuth] of [
  ['gitlab', 'deux identifiants', bothForgeTokens, { 'private-token': sentinelGitlab }],
  ['gitlab', 'Gitee seulement', { giteeToken: sentinelGitee }, {}],
  ['gitee', 'deux identifiants', bothForgeTokens, { authorization: 'token ' + sentinelGitee }],
  ['gitee', 'GitLab seulement', { gitlabToken: sentinelGitlab }, {}],
]) {
  test('watch_pr_ack sans commentId isole les identifiants : ' + provider + ', ' + scenario, async (t) => {
    const restore = useTempState('forge-pr-ack-', '1')
    try {
      const requests = []
      const authorized = Object.keys(expectedAuth).length > 0
      t.mock.method(globalThis, 'fetch', async (url, options) => {
        requests.push({ url: new URL(url), method: options.method, headers: Object.fromEntries(new Headers(options.headers)), body: options.body })
        return authorized
          ? new Response(JSON.stringify([{ id: 47, body: 'note' }]), { status: 200 })
          : new Response('fixture 401', { status: 401 })
      })
      const registered = []
      mod.apply({ ...ctx, tools: { register: (tool) => registered.push(tool) } }, { locale: 'fr' })
      const prStartFr = registered.find((tool) => tool.name === 'watch_pr_start')
      const prAckFr = registered.find((tool) => tool.name === 'watch_pr_ack')
      const repo = provider + ':acme/demo'
      await prStartFr.execute({ repo })
      writeFileSync(join(process.env.DSH_SUPERAGENT_STATE, 'secrets.json'), JSON.stringify(credentials), { mode: 0o600 })
      const result = await prAckFr.execute({ repo, pr: 7, format: 'json' })

      assert.equal(requests.length, 1)
      const [request] = requests
      assert.equal(request.method, 'GET')
      assert.equal(request.url.origin, 'https://' + provider + '.com')
      assert.equal(request.url.pathname, provider === 'gitlab'
        ? '/api/v4/projects/acme%2Fdemo/merge_requests/7/notes' : '/api/v5/repos/acme/demo/pulls/7/comments')
      assert.deepEqual(request.headers, { accept: 'application/json', ...expectedAuth })
      assert.ok(!request.url.href.includes(sentinelGitlab) && !request.url.href.includes(sentinelGitee))
      assert.equal(request.body, undefined)
      const receipt = JSON.parse(result)
      const [watcher] = Object.values(mod.__test.readState().watchers)
      if (authorized) {
        assert.equal(receipt.provider, provider)
        assert.equal(receipt.seenCommentId, 47)
        assert.equal(watcher.seenComments['7'], 47)
      } else {
        assert.match(receipt.error, /fixture 401/)
        assert.equal(watcher.seenComments['7'], undefined)
      }
    } finally {
      restore()
    }
  })
}

test('watch_ack livre les consignes françaises à la boîte d’envoi sans modifier la note ni le marqueur', async () => {
  const restore = useTempState('gitlab-ack-label-fr-', '1')
  const originalFetch = globalThis.fetch
  try {
    const registered = []
    mod.apply({ ...ctx, tools: { register: (tool) => registered.push(tool) } }, { locale: 'fr' })
    const startFr = registered.find((tool) => tool.name === 'watch_start')
    const ackFr = registered.find((tool) => tool.name === 'watch_ack')
    await startFr.execute({ repo: 'gitlab:acme/demo' })
    globalThis.fetch = () => { throw new Error('appel réseau inattendu') }
    const note = 'Compte rendu déjà relu 原文'
    const response = await ackFr.execute({ repo: 'acme/demo', number: 7, label: 'a\u0001b', note })
    assert.match(response, /Intervention nécessaire/)
    const message = mod.__test.readState().outbox.find((row) => row.ticketId === 'ticket:gitlab:acme/demo#7')
    assert.equal(message.status, 'failed')
    assert.equal(message.body, note)
    assert.equal(message.channel.label, 'a\u0001b')
    assert.equal(message.lastError, 'Le nom de l’étiquette GitLab doit contenir au moins un caractère et ne contenir aucun caractère de contrôle.')
  } finally {
    globalThis.fetch = originalFetch
    restore()
  }
})

// ---------------------------------------------------------------------------
// #26 : l’ack labelise via PUT /issues/:iid + add_labels — la route
// POST .../issues/:iid/labels n’existe pas côté GitLab (404). Test au niveau
// provider (acknowledge avec transport factice), comme demandé par le tri.
// ---------------------------------------------------------------------------

test('#26 : createGitlabProvider.acknowledge labelise via PUT /issues/:iid + add_labels, sans clé labels ni POST /labels', async () => {
  const { createGitlabProvider } = await import('../lib/rooms/data-provider.js')
  const requests = []
  const fetchImpl = async (url, init) => {
    const { pathname } = new URL(String(url))
    const method = (init && init.method) || 'GET'
    requests.push({ url: String(url), method, body: init && init.body ? JSON.parse(init.body) : undefined })
    if (pathname.endsWith('/labels')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([{ name: '主理鱼:已处理', color: '#ededed' }]) }
    if (method === 'PUT' && /\/issues\/7$/.test(pathname)) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify(gitlabIssue(7)) }
    if (method === 'POST' && pathname.endsWith('/notes')) return { ok: true, status: 201, headers: {}, text: async () => JSON.stringify({ id: 1, body: 'done' }) }
    if (/\/issues\/7$/.test(pathname)) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify(gitlabIssue(7)) }
    return { ok: false, status: 404, headers: {}, text: async () => '{}' }
  }
  const provider = createGitlabProvider({ token: GITLAB_TOKEN, fetchImpl })
  const res = await provider.acknowledge({ repo: 'acme/demo', number: 7, label: '主理鱼:已处理', note: 'done', kind: 'issue' })
  assert.equal(res.ok, true, JSON.stringify(res))
  const put = requests.find((r) => r.method === 'PUT')
  assert.ok(put, 'l’étiquette doit passer par PUT')
  assert.ok(put.url.endsWith('/projects/acme%2Fdemo/issues/7'), 'chemin PUT sans /labels : ' + put.url)
  assert.deepEqual(put.body, { add_labels: '主理鱼:已处理' }, 'add_labels chaîne, pas de clé labels (remplacement total interdit)')
  assert.equal('labels' in put.body, false)
  assert.equal(requests.some((r) => r.method === 'POST' && r.url.includes('/labels')), false, 'POST .../labels n’existe pas côté GitLab (#26 : 404)')
})

test('#26 : acknowledge — 403 sur le PUT → {ok:false, stage:label} structuré, pas de throw', async () => {
  const { createGitlabProvider } = await import('../lib/rooms/data-provider.js')
  const fetchImpl = async (url, init) => {
    const { pathname } = new URL(String(url))
    const method = (init && init.method) || 'GET'
    if (pathname.endsWith('/labels')) return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([{ name: 'x' }]) }
    if (method === 'PUT') return { ok: false, status: 403, headers: {}, text: async () => '403 Forbidden' }
    return { ok: false, status: 404, headers: {}, text: async () => '{}' }
  }
  const provider = createGitlabProvider({ token: GITLAB_TOKEN, fetchImpl })
  const res = await provider.acknowledge({ repo: 'acme/demo', number: 7, label: 'x', kind: 'issue' })
  assert.equal(res.ok, false)
  assert.equal(res.stage, 'label')
  assert.match(String(res.error), /403/)
})

test('La pré-vérification signale en français un dépôt GitLab archivé', async () => {
  const restore = useTempState('gitlab-archived-fr-', '0')
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response(JSON.stringify(gitlabProject({ archived: true })), { status: 200 })
    const registered = []
    mod.apply({ ...ctx, tools: { register: (tool) => registered.push(tool) } }, { locale: 'fr' })
    const startFr = registered.find((tool) => tool.name === 'watch_start')
    const result = await startFr.execute({ repo: 'gitlab:acme/demo' })
    assert.match(result, /acme\/demo est archivé et accessible en lecture seule/)
  } finally {
    globalThis.fetch = originalFetch
    restore()
  }
})
