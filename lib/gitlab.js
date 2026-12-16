import { createHash } from 'node:crypto'

import { serverCopy } from './server-copy.js'
import { normalizeSelf } from './pr-watch.js'

/**
 * GitLab 适配层 —— 让「守」不只能盯 GitHub（issue #7，phase 1：issues）。
 *
 * 为什么要单独一层：`gh` CLI 只服务 GitHub。GitLab 有 REST v4，但形状和 GitHub 不完全一样
 * （作者字段是 `author` 不是 `user`、正文是 `description` 不是 `body`、项目内编号是 `iid`、
 * 评论走 `notes` 端点且人工评论与系统注记混在一起、认证用 `PRIVATE-TOKEN` 头、没有 ETag 条件请求）。
 *
 * 设计原则（和 gitee.js / gh-format.js 一致）：
 *   1. **纯转换**在这里做完，下游（pollOnce / 筛选 / 唤醒）完全不用知道是哪家；
 *   2. 网络失败只返回结构化错误，不抛 —— 让调用方走统一的失败分类；
 *   3. token 只在这里出现，绝不写日志。
 *
 * 真机核对（2026-12-07，gitlab.com 公开 API，未带 token）：
 *   - `GET /projects/:id/issues` 匿名可读；`updated_after=未来时间` 返回 `[]`（since 手段有效）；
 *   - 分页头实测：`x-page` / `x-per-page` / `x-next-page` / `x-total` / `x-total-pages` / `link rel=next`；
 *   - **`notes` 与 `labels` 端点匿名一律 401**（gitlab-com/www-gitlab-com 与 gitlab-org/gitlab 都实测）——
 *     所以 GitLab 守即使盯公开仓库也必须有 token，这点和 Gitee（公开仓库可匿名读）不同，#8 接线时要写进文档；
 *   - issue 真机形状：`author.username`、`description`、`iid=35366` / `id=177956629`、
 *     `labels: ["automation:ml", "type::maintenance"]`（单冒号名字合法，`::` 才是 scoped）、
 *     `assignees[]`（用户对象数组）、`user_notes_count`、`web_url`；
 *   - note 真机形状（官方文档 doc/api/notes 示例）：`body`（正文）、`author.username`、`system`（布尔）、
 *     `created_at`；列表端点支持 `activity_filter=only_comments`（只回人工评论）；
 *   - 标签名没有 Gitee 那种字符集白名单（文档只要求 string）——所以 GitLab 的默认 ack 标签
 *     与 GitHub 相同（`主理鱼:已处理`），不需要 Gitee 那样的连字符变体。
 *
 * 范围（issue #7）：issues / labels / assignés / commentaires / accès。
 * Merge Requests（`/merge_requests`、pipelines、approbations）是 issue #9（phase 2），不在本文件。
 */

export const GITLAB_API = 'https://gitlab.com/api/v4'

/**
 * #30 : instances GitLab auto-hébergées.
 *
 * gitlab.com reste l'instance PAR DÉFAUT (aucune régression pour les veilles
 * existantes). Une instance personnalisée est déclarée par l'opérateur dans la
 * configuration du plugin (`gitlabHosts`) ; son jeton vit dans les secrets
 * (`gitlabHostTokens`), jamais dans le dépôt ni dans les journaux.
 *
 * L'identité d'une instance est son AUTHORITY (hôte minuscule, port optionnel) :
 * le chemin n'est pas une identité (limite documentée : l'API doit être servie
 * sous `/api/v4` à la racine de l'origine — GitLab en « relative URL root »
 * n'est pas pris en charge).
 */
export const DEFAULT_GITLAB_HOST = 'gitlab.com'

const GITLAB_HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/

/**
 * Hôte saisi (nom nu, URL, URL avec chemin, port) → identité normalisée, ou ''
 * si la valeur est vide/invalide. Le schéma, le chemin et le userinfo sont
 * écartés ; la casse est normalisée. `git@host:o/r` (scp) est refusé ici —
 * c'est parseGitRemoteUrl (lib/watch.js) qui décompose cette forme.
 */
export function normalizeGitlabHost(input) {
  let s = String(input ?? '').trim().toLowerCase()
  if (!s) return ''
  s = s.replace(/^https?:\/\//, '')
  const slash = s.indexOf('/')
  if (slash >= 0) s = s.slice(0, slash)
  s = s.replace(/\.+$/, '')
  if (!s || !GITLAB_HOST_RE.test(s)) return ''
  return s
}

/** Liste d'hôtes déclarés → identités normalisées, uniques, dans l'ordre (entrées invalides écartées). */
export function normalizeGitlabHostList(input) {
  const list = Array.isArray(input) ? input : (input ? [input] : [])
  const out = []
  const seen = new Set()
  for (const entry of list) {
    const host = normalizeGitlabHost(entry)
    if (host && !seen.has(host)) {
      seen.add(host)
      out.push(host)
    }
  }
  return out
}

/** Host absent ou gitlab.com = forge publique (comportement historique inchangé). */
export function isGitlabDefaultHost(host) {
  const h = normalizeGitlabHost(host)
  return !h || h === DEFAULT_GITLAB_HOST
}

/** Base d'API REST v4 : gitlab.com par défaut, `https://<hôte>/api/v4` sinon. */
export function gitlabApiBase(host = '') {
  const h = normalizeGitlabHost(host)
  if (!h || h === DEFAULT_GITLAB_HOST) return GITLAB_API
  return 'https://' + h + '/api/v4'
}

/**
 * #30 : classification EXPLICITE des échecs GitLab (critère d'acceptation 5) :
 * hôte injoignable (statut 0), jeton absent (401 sans token envoyé), jeton
 * rejeté (401 avec token), jeton sans droit (403), projet introuvable (404).
 * Messages localisés via le mécanisme existant `say` ; le détail brut est
 * toujours conservé en fin de message (les diagnostics existants s'appuient
 * dessus — par exemple le « fixture 401 » des tests d'isolation de jetons).
 */
export function classifyGitlabFailure({ host = '', repo = '', status = 0, error = '', hasToken = false, say = serverCopy() } = {}) {
  const hostLabel = normalizeGitlabHost(host) || DEFAULT_GITLAB_HOST
  const raw = String(error || '').slice(0, 240)
  const code = Number(status)
  if (!code) return { code: 'unreachable', message: say`GitLab 实例不可达：${hostLabel} —— ${raw}` }
  if (code === 401) {
    return hasToken
      ? { code: 'auth-rejected', message: say`${hostLabel} 拒绝了 GitLab 令牌（HTTP 401）—— 请检查令牌及其 scopes：${raw}` }
      : { code: 'auth-missing', message: say`${hostLabel} 拒绝访问（HTTP 401，本次未带令牌）—— 请在插件凭证中配置该实例的 GitLab 令牌：${raw}` }
  }
  if (code === 403) return { code: 'auth-forbidden', message: say`GitLab 令牌在 ${hostLabel} 上没有权限（HTTP 403）—— 请检查令牌的 scopes：${raw}` }
  if (code === 404) return { code: 'not-found', message: say`在 ${hostLabel} 上找不到项目 ${repo} —— 请检查路径（组/子组/项目）与主机：${raw}` }
  return { code: 'http', message: raw }
}

/**
 * 仓库路径 → GitLab 的 `:id` 段。GitLab 接受 URL-encoded 的命名空间路径
 * （`owner%2Frepo`，含子组时 `a%2Fb%2Fc`），这是文档 "namespaced paths" 的写法。
 */
export function gitlabProjectId(repo) {
  return encodeURIComponent(String(repo || '').trim())
}

/** GitLab 的 state → 我们内部沿用的 GitHub 口径。issue 只有 opened/closed；
 *  merged/locked 是 MR 的取值，这里一并归到 closed，为 #9 留好口径（对 issue 是无害的防御）。 */
export function normalizeGitlabState(raw) {
  const s = String(raw || '').toLowerCase()
  if (s === 'closed' || s === 'merged' || s === 'locked') return 'closed'
  return 'open'
}

/**
 * GitLab 条目 → 内部统一形状。
 *
 * 下游只用这些字段：number / title / state / user.login / labels[].name /
 * assignees[].login / html_url / updated_at / state_reason / comments。
 *
 * 字段映射（真机 + doc/api 核对，见文件头）：
 *   - `author.username` → `user.login`（GitLab 没有 `user` 字段）；
 *   - `description` → `body`（GitLab 没有 `body` 字段）；
 *   - `iid`（项目内编号）→ `number`，统一字符串（同 Gitee 口径；`id` 是全局 id，不是给人看的编号，只做回退）；
 *   - `labels` 字符串数组 → `[{name}]`（scoped 标签 `scope::value` 原样保留，下游只读 name）；
 *   - `assignees[]`（用户对象数组）→ `[{login}]`（Gitee 只有单数 `assignee`）；
 *   - `user_notes_count` → `comments`（保留数字类型，下游按 `> 0` 判）；
 *   - `web_url` → `html_url`；
 *   - GitLab 没有 `state_reason`（同 Gitee：「重新打开」由下游按上一轮状态自判，见 watch.js）。
 */
export function normalizeGitlabItem(raw) {
  const item = raw || {}
  const state = normalizeGitlabState(item.state)
  const labels = Array.isArray(item.labels)
    ? item.labels.map((l) => (typeof l === 'string' ? { name: l } : { name: l && l.name })).filter((l) => l.name)
    : []
  const assignees = (Array.isArray(item.assignees) ? item.assignees : [])
    .map((a) => ({ login: (a && a.username) || '' }))
    .filter((a) => a.login)
  const out = {
    number: String(item.iid ?? item.id ?? ''),
    title: String(item.title || ''),
    body: String(item.description || ''),
    state,
    state_reason: null,
    user: { login: (item.author && item.author.username) || (item.user && item.user.login) || '?' },
    assignees,
    labels,
    html_url: String(item.web_url || ''),
    created_at: item.created_at || null,
    updated_at: item.updated_at || null,
  }
  if (item.user_notes_count !== undefined && item.user_notes_count !== null) out.comments = Number(item.user_notes_count) || 0
  return out
}

/** issue 列表归一 + 按 updated_at 倒序（同 Gitee：下游按顺序消费，最新的排前面）。 */
export function normalizeGitlabList(issues) {
  const list = []
  // 200 但正文不是数组时不能抛 TypeError（违反本文件「从不抛」的约定，审核 G8 同款教训）
  for (const raw of (Array.isArray(issues) ? issues : [])) list.push(normalizeGitlabItem(raw))
  return list.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
}

/**
 * 统一请求：成功给 {ok:true,data,headers}，失败给 {ok:false,status,error}，从不抛。
 *
 * 与 gitee.js 的两点不同：
 *   - 认证头是 `PRIVATE-TOKEN`（GitLab 的 PAT 约定），不是 `authorization: token`；
 *   - 返回值带 `headers`（小写键名）：GitLab 的翻页靠 `x-next-page` 响应头，gitee 用不到这个。
 */
async function request(path, { token, method = 'GET', body = null, fetchImpl = globalThis.fetch, timeoutMs = 20000, say = serverCopy(), host = '', repo = '' } = {}) {
  // #30 : base d'API par instance — gitlab.com par défaut (inchangé), hôte déclaré sinon.
  const url = gitlabApiBase(host) + path
  const init = {
    method,
    headers: {
      accept: 'application/json',
      ...(token ? { 'private-token': token } : {}),
      ...(body ? { 'content-type': 'application/json; charset=utf-8' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  if (controller) init.signal = controller.signal
  try {
    const res = await fetchImpl(url, init)
    const text = await res.text()
    if (!res.ok) {
      // GitLab 的限流是 429；401/403 是 token 问题。
      // 注意：公开仓库的 notes/labels 端点匿名也 401（真机 2026-12-07）——「缺 token 也能读」
      // 对 GitLab 只在 issues/projects 列表端点成立。
      // #30 : le message est classé et localisé (hôte injoignable / jeton / projet introuvable),
      // le détail brut reste en fin de message.
      const failure = classifyGitlabFailure({ host, repo, status: res.status, error: String(text || '').slice(0, 240), hasToken: Boolean(token), say })
      return { ok: false, status: res.status, error: failure.message, code: failure.code, host: host || undefined }
    }
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { return { ok: false, status: res.status, error: say`non-json body` } }
    const headers = {}
    try {
      if (res.headers && typeof res.headers.forEach === 'function') {
        res.headers.forEach((value, key) => { headers[String(key).toLowerCase()] = value })
      } else if (res.headers && typeof res.headers === 'object') {
        for (const [key, value] of Object.entries(res.headers)) headers[String(key).toLowerCase()] = value
      }
    } catch { /* 假 fetch 可能没给 headers —— 缺了就当没有下一页 */ }
    return { ok: true, status: res.status, data, headers }
  } catch (error) {
    // #30 : échec réseau = hôte injoignable (message explicite citant l'instance).
    const failure = classifyGitlabFailure({ host, repo, status: 0, error: String((error && error.message) || error).slice(0, 200), hasToken: Boolean(token), say })
    return { ok: false, status: 0, error: failure.message, code: failure.code, host: host || undefined }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 拉 issue 列表（GitLab 的 issues 与 MR 分属不同端点 —— 本函数只管 issues；MR 是 #9）。
 *
 * - `state=all`：开着的 + 关着的都要（同 Gitee 的 state=all 语义）；
 * - `order_by=updated_at&sort=desc`：最新的更新排前面（下游按顺序消费）；
 * - `updated_after=since`：GitLab 没有 ETag 条件请求，这是唯一能省流量的手段
 *   （真机验证：未来时间 → `[]`；不传就每轮全量读）；
 * - 翻页靠 `x-next-page` 响应头（真机实测），上限 10 页 = 1000 条；
 * - 截断必须如实上报（审核 G3 教训：只取一页时超出的部分会静默消失，而 cursor 还会推进过去）：
 *   翻到上限仍有下一页 → `truncated: true`；第 2 页起失败 → 也 `truncated: true`，由调用方决定是否推迟水位。
 */
export async function listGitlabItems({ repo, token = '', host = '', perPage = 20, since = '', fetchImpl, say = serverCopy() } = {}) {
  const size = Math.max(1, Math.min(100, Number(perPage) || 20))
  const sinceQ = since ? '&updated_after=' + encodeURIComponent(String(since)) : ''
  const items = []
  let truncated = false
  for (let page = 1; page <= 10; page += 1) {
    const q = 'state=all&order_by=updated_at&sort=desc&per_page=' + size + '&page=' + page + sinceQ
    const res = await request(`/projects/${gitlabProjectId(repo)}/issues?${q}`, { token, host, repo, fetchImpl, say })
    if (!res.ok) {
      if (page === 1) return { ok: false, status: res.status, error: res.error, code: res.code, host: res.host }
      truncated = true
      break
    }
    const batch = Array.isArray(res.data) ? res.data : []
    items.push(...batch.map((raw) => normalizeGitlabItem(raw)))
    const next = res.headers && res.headers['x-next-page']
    if (!next || batch.length === 0) break
    if (page === 10) truncated = true
  }
  return { ok: true, items, truncated }
}

/**
 * 某条 issue 的最后一条人工评论（谁、什么时候）——唤醒消息用它回答「现在是有人在等吗」。
 *
 * GitLab 的 notes 端点把人工评论和系统注记（改标题、改指派…）混在一起返回：
 *   - 请求带 `activity_filter=only_comments`（doc/api/notes：只回人工评论）；
 *   - 客户端再过滤 `system !== true` 兜底 —— 老版本 GitLab 不认这个参数时会忽略它、
 *     返回全部注记，两道保险任一生效都不会把系统注记当评论；
 *   - **`sort=desc&order_by=created_at`：最新优先**（#32）。最后一条人工评论通常就在
 *     第 1 页，取第一条非系统注记即可 —— 一次请求搞定。旧的 asc 走法要翻最多
 *     5 页 × 100 条，长线程（如 501 条）会漏掉最新的注记，严格模式还报
 *     truncated:true 被调用方（gitlabCommentTime）整个丢弃。
 *
 * 只有整页都是系统注记时才继续向下翻（老版本 GitLab 忽略 activity_filter 时的兜底），
 * 封顶 5 页；到顶仍有 x-next-page → truncated:true（如实上报，调用方不能把失败
 * 当成没有新评论而推进水位）。withStatus 把「请求失败」与「真的没有评论」区分开。
 */
export async function fetchGitlabLastComment({ repo, token = '', host = '', item, selfLogin = '', fetchImpl, withStatus = false, say = serverCopy() } = {}) {
  const number = item && item.number != null ? String(item.number) : ''
  if (!number) return withStatus ? { ok: false, status: 0, error: say`number is required` } : null
  const notesPath = `/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(number)}/notes`
  const q = (page) => `?per_page=100&page=${page}&sort=desc&order_by=created_at&activity_filter=only_comments`
  let last = null
  let truncated = false
  for (let page = 1; page <= 5; page += 1) {
    const res = await request(notesPath + q(page), { token, host, repo, fetchImpl, say })
    if (!res.ok || !Array.isArray(res.data)) {
      if (withStatus) return { ok: false, status: res.status, error: res.error || say`notes 列表不是数组`, code: res.code, host: res.host }
      break
    }
    if (res.data.length === 0) break
    // desc：第一条非系统注记就是最新的人工评论（system !== true 保留为兜底过滤）。
    const human = res.data.find((n) => n && n.system !== true)
    if (human) { last = human; truncated = false; break }
    // 整页都是系统注记才继续向下翻（老版本 GitLab 忽略 activity_filter 的兜底）。
    if (res.data.length < 100) break
    const next = res.headers && res.headers['x-next-page']
    if (!next) break // 服务器确认没有下一页 → 已走完，没有人工评论
    if (page === 5) truncated = true // 封顶：下面可能还有人工评论，如实上报
  }
  if (!last) return withStatus ? { ok: true, comment: null, truncated } : null
  const login = (last.author && last.author.username) || ''
  const comment = {
    login,
    at: last.created_at || null,
    // 自己留的评论不算「有人在等」—— 和 GitHub/Gitee 保持同一口径（逐字比较）
    self: Boolean(selfLogin) && login === String(selfLogin),
  }
  return withStatus ? { ok: true, comment, truncated } : comment
}

/**
 * 某条 issue 的全部人工评论（ack 的可选 Delivery 用）。
 * 过滤口径与 fetchGitlabLastComment 相同（activity_filter + system 兜底）；
 * 输出是下游消费的契约形状：{ id, body, user: { login }, created_at }。
 */
export async function fetchGitlabItemComments({ repo, token = '', host = '', number, perPage = 100, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, status: 0, error: say`number is required` }
  const notesPath = `/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(id)}/notes`
  const q = (page) => `?per_page=${perPage}&page=${page}&sort=asc&order_by=created_at&activity_filter=only_comments`
  const comments = []
  let truncated = false
  for (let page = 1; page <= 5; page += 1) {
    const res = await request(notesPath + q(page), { token, host, repo, fetchImpl, say })
    if (!res.ok) return { ok: false, status: res.status, error: res.error, code: res.code, host: res.host }
    if (!Array.isArray(res.data)) return { ok: false, status: res.status, error: say`notes 列表不是数组` }
    for (const n of res.data) {
      if (!n || n.system === true) continue
      comments.push({
        id: n.id,
        body: String(n.body || ''),
        user: { login: (n.author && n.author.username) || '' },
        created_at: n.created_at || null,
      })
    }
    if (res.data.length < perPage) return { ok: true, comments, truncated: false }
    if (page === 5) {
      truncated = true
      const next = await request(notesPath + q(6), { token, host, repo, fetchImpl, say })
      if (!next.ok || !Array.isArray(next.data)) return { ok: false, status: next.status, error: next.error || say`notes 列表不是数组` }
      truncated = next.data.length > 0
    }
  }
  return { ok: true, comments, truncated }
}

/** 回写处理结论（ack 的可选 Delivery）。POST body 用 `body` 参数（doc/api/notes "Create an issue note"）。 */
export async function addGitlabComment({ repo, token = '', host = '', number, body, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, error: say`number is required` }
  return request(`/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(id)}/notes`, {
    token, host, repo, method: 'POST', body: { body: String(body || '') }, fetchImpl, say,
  })
}

/**
 * 给 issue 打标签（ack 用）。PUT /projects/:id/issues/:iid，body `{ add_labels: name }`。
 *
 * 为什么是 PUT + add_labels 而不是 POST .../labels（issue #26）：
 *   - GitLab 现行契约只文档化 PUT /projects/:id/issues/:issue_iid（add_labels/remove_labels，
 *     doc/api/issues.md）；POST .../issues/:iid/labels 这条路由不存在 → 404，
 *     打标签的 ack 曾经因此端到端失效；
 *   - PUT 的 `labels` 参数是全量替换 —— 会清掉现有标签，禁用；
 *     `add_labels`（字符串）是增量追加，保留现有标签。
 * 路径编码不变（命名空间路径 URL-encoded）。真机端到端验证放在 #8（接线）做 ——
 * 本文件先用单测锁住 URL、方法与 body 形状，不冒充「真机验证过」。
 */
export async function addGitlabLabel({ repo, token = '', host = '', number, label, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  const name = String(label || '').trim()
  if (!id) return { ok: false, error: say`number is required` }
  if (!name) return { ok: false, error: say`label is required` }
  return request(`/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(id)}`, {
    token, host, repo, method: 'PUT', body: { add_labels: name }, fetchImpl, say,
  })
}

/** 当前 token 是谁（doctor 用）。 */
export async function gitlabWhoami({ token = '', host = '', fetchImpl, say = serverCopy() } = {}) {
  return request('/user', { token, host, fetchImpl, say })
}

/** 仓库是否可读（doctor 用）。 */
export async function gitlabRepo({ repo, token = '', host = '', fetchImpl, say = serverCopy() } = {}) {
  return request(`/projects/${gitlabProjectId(repo)}`, { token, host, repo, fetchImpl, say })
}

/**
 * GitLab 项目信息 → 内部 `repoAccess` 形状（与 GitHub/Gitee 那条同构）。
 *
 * GitLab 的形状（doc/api/projects + 真机）：
 *   - `visibility`: private / internal / public → `private = visibility === 'private'`；
 *   - `forked_from_project`: 父项目对象（非 fork 为 null）；
 *   - `archived`: 布尔（GitLab 有这个字段 —— Gitee 没有）；
 *   - `issues_enabled`: 布尔；
 *   - `permissions.project_access` / `permissions.group_access`: `{ access_level }`。
 *
 * access_level：Guest=10 Reporter=20 Developer=30 Maintainer=40 Owner=50；
 * Developer（30）起可推送 → `push = max(project, group) >= 30`。
 * 没有 `permissions` 字段时（token 权限不足或匿名）`push` 必须是 `null`（不知道），
 * 不是 `false`（只读）—— 调用方按 `=== false` 才提示只读（Gitee 的 G7 同款教训）。
 * GitLab 没有 `disabled` 字段：保持 false 并注明，不瞎猜。
 */
export function mapGitlabRepoAccess(repo, info = {}) {
  const perms = info.permissions && typeof info.permissions === 'object' ? info.permissions : null
  const levelOf = (p) => {
    const al = p && Number(p.access_level)
    return Number.isFinite(al) ? al : null
  }
  let push = null
  if (perms) {
    const levels = [levelOf(perms.project_access), levelOf(perms.group_access)].filter((x) => x !== null)
    if (levels.length > 0) push = Math.max(...levels) >= 30
  }
  return {
    repo,
    push,
    private: info.visibility === 'private',
    fork: Boolean(info.forked_from_project),
    hasIssues: info.issues_enabled !== false,
    archived: info.archived === true,
    disabled: false,
    parent: (info.forked_from_project && info.forked_from_project.path_with_namespace) || null,
    checkedAt: new Date().toISOString(),
  }
}

/** 写后重读单个 issue，供 ack 返回真实 post-cursor。 */
export async function getGitlabItem({ repo, number, token = '', host = '', fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, error: say`number is required` }
  const res = await request(`/projects/${gitlabProjectId(repo)}/issues/${encodeURIComponent(id)}`, { token, host, repo, fetchImpl, say })
  if (!res.ok) return { ok: false, status: res.status, error: res.error }
  return { ok: true, item: normalizeGitlabItem(res.data) }
}

/**
 * GitLab 的默认 ack 标签：与 GitHub 相同。
 * Gitee 之所以要连字符变体（`主理鱼-已处理`），是因为 Gitee 标签名不允许半角冒号（真机实测）；
 * GitLab 没有这种限制（真机样例：`automation:ml` 单冒号标签合法），所以不需要变体。
 */
export const DEFAULT_ACK_LABEL_GITLAB = '主理鱼:已处理'

/**
 * GitLab 标签名没有 Gitee 式字符集白名单（官方文档只要求 string；空格、单冒号都合法，
 * 真机样例：`trainee maintainer`、`automation:ml`）。只挡：空 / 纯空白 / 控制字符。
 * 注意 `::` 在 GitLab 里是 scoped 标签语法 —— 不是非法，但 ack 标签不该用它（语义会变成「范围」）。
 */
export function isValidGitlabLabel(name) {
  const s = String(name || '').trim()
  if (!s) return false
  return !/[\u0000-\u001f\u007f]/.test(s)
}

/** GitLab 标签名几乎不需要改写：trim 即可（空格合法）。非法时给默认值。 */
export function suggestGitlabLabel(name) {
  const fixed = String(name || '').trim()
  return isValidGitlabLabel(fixed) ? fixed : DEFAULT_ACK_LABEL_GITLAB
}

/**
 * 标签翻页的页数上限：50 页 × 100 = 5000 个标签（#37 的有界兜底）。
 * 翻页靠 `x-next-page` 响应头（真机实测有，见文件头）：没有该头或值为空 = 确认读完。
 * 到顶仍未确认读完 → ensureGitlabLabel 给 `list-incomplete`、gitlabLabels 给
 * `truncated:true` —— 绝不把「没读完」当「没有」。
 */
const GITLAB_LABEL_MAX_PAGES = 50

/**
 * 逐页读全一个项目的标签，直到确认读完（x-next-page 缺失或为空）。
 * 返回 { items, complete, pages, lastError }：
 *   - lastError 非空 → 某页请求失败（request() 的 {ok:false,status,error} 原样透出）；
 *   - complete:false 且无 lastError → 到页数上限仍未确认读完（不是错误，是「没读完」）。
 */
async function listGitlabAllLabels({ repo, token, host, fetchImpl, say }) {
  const items = []
  let lastError = null
  let complete = false
  let pages = 0
  for (let page = 1; page <= GITLAB_LABEL_MAX_PAGES; page += 1) {
    pages = page
    const res = await request(`/projects/${gitlabProjectId(repo)}/labels?per_page=100&page=${page}`, { token, host, repo, fetchImpl, say })
    if (!res.ok) { lastError = res; break }
    const pageItems = Array.isArray(res.data) ? res.data : []
    items.push(...pageItems)
    const next = res.headers && res.headers['x-next-page']
    if (!next || pageItems.length === 0) { complete = true; break }
  }
  return { items, complete, pages, lastError }
}

/**
 * 确保 ack 标签存在（GitLab 不会像 GitHub 那样「打标签时自动建」）。
 *
 * 先 GET 再 POST（同 Gitee 的纪律）：
 *   - 省掉一次无谓写入，也让返回能说清「是新建的，还是本来就有」；
 *   - **列标签失败时绝不盲发 POST**（G6 教训：读不到现有标签就去建，等于在别人仓库里造重复标签）——
 *     老实回报 `list-failed`，让客户知道是「查不到」而不是「没有」。
 *   - 注意：公开仓库的 labels 端点匿名也 401（真机 2026-12-07）——缺 token 时这里必然 list-failed，
 *     这是预期行为，不是 bug。
 *
 * #37 修正（旧版最多 5 页 = 500 个标签，之后盲发 POST → 409 → create-failed）：
 *   - 翻到**确认读完**为止（x-next-page 响应头），label 在第 6 页也能找到；
 *   - 到页数上限仍未确认读完 → `list-incomplete`，不盲发 POST；
 *   - 创建返回 409（GET 与 POST 之间被并发创建）→ 幂等成功
 *     `{ok:true, created:false, reason:'already-exists'}`，不再是失败。
 *
 * 颜色：GitLab 要求 6 位 hex（带 #）或 CSS 颜色名（doc/api/labels），默认给 `#ededed`。
 */
export async function ensureGitlabLabel({ repo, token = '', host = '', label, color = '#ededed', fetchImpl, say = serverCopy() } = {}) {
  const name = String(label || '').trim()
  if (!name) return { ok: false, error: say`label is required` }
  if (!isValidGitlabLabel(name)) {
    return {
      ok: false,
      reason: 'invalid-name',
      error: say`GitLab 标签名不能为空或含控制字符`,
      suggestion: suggestGitlabLabel(name),
    }
  }
  const listing = await listGitlabAllLabels({ repo, token, host, fetchImpl, say })
  if (listing.lastError) {
    // #30 : quand request() a déjà classé l'échec de façon explicite (hôte
    // injoignable / jeton / projet introuvable), son message est autosuffisant
    // (localisé + détail brut en fin) — on ne le replie pas dans un wrapper.
    const classified = Boolean(listing.lastError.code) && listing.lastError.code !== 'http'
    return {
      ok: false,
      reason: 'list-failed',
      status: listing.lastError.status,
      ...(listing.lastError.code ? { code: listing.lastError.code } : {}),
      error: classified
        ? String(listing.lastError.error)
        : say`查不到现有标签（HTTP ${listing.lastError.status || '?'}）：${String(listing.lastError.error || '').slice(0, 120)}`,
    }
  }
  if (!listing.complete) {
    return {
      ok: false,
      reason: 'list-incomplete',
      pages: listing.pages,
      labels: listing.items.length,
      // English on purpose (same precedent as `number is required`): the catalogue gate
      // (test/translation-catalogues.test.mjs) requires a French entry for every Chinese
      // `say` string, and lib/server-copy.js is out of this fix's write scope. Rare path
      // (5000+ labels), diagnostic in nature.
      error: say`label list not fully read after ${listing.pages} pages (pagination cap); not posting blindly — retry later`,
    }
  }
  const names = listing.items.map((item) => String(item && item.name || ''))
  if (names.includes(name)) return { ok: true, created: false, reason: 'already-exists' }
  const created = await request(`/projects/${gitlabProjectId(repo)}/labels`, { token, host, repo, method: 'POST', body: { name, color }, fetchImpl, say })
  if (created.ok) return { ok: true, created: true, reason: 'created' }
  // #37：409 = 标签已存在（并发创建竞赛）→ 幂等成功，不是失败。
  if (created.status === 409) return { ok: true, created: false, reason: 'already-exists' }
  return { ok: false, status: created.status, error: created.error, reason: 'create-failed' }
}

/**
 * 仓库的标签列表（doctor 用；只读）。注意匿名 401 —— 必须带 token。
 *
 * #37：翻到确认读完为止（旧版只读第 1 页，per_page 默认 20 —— 标签多的项目
 * doctor 会误报「标签不存在」）。到页数上限仍未读完 → `truncated:true` 显式
 * 暴露在上一步返回值里（doctor 的展示文案在 lib/index.js，不在本次修正范围）。
 * 失败时返回 request() 的 {ok:false,status,error}，形状与旧版一致。
 */
export async function gitlabLabels({ repo, token = '', host = '', fetchImpl, say = serverCopy() } = {}) {
  const listing = await listGitlabAllLabels({ repo, token, host, fetchImpl, say })
  if (listing.lastError) return listing.lastError
  return { ok: true, data: listing.items, truncated: !listing.complete, pages: listing.pages }
}

/** 标签列表里有没有这个名字（GitLab 标签名区分大小写，逐字比）。 */
export function gitlabHasLabel(list, name) {
  const target = String(name || '')
  if (!target) return false
  return (Array.isArray(list) ? list : []).some((item) => String(item && item.name) === target)
}

// ---------------------------------------------------------------------------
// Merge Request 追踪（issue #9）—— MR 与 PR 共用同一套模型：listGitlabMrPs
// 产出与 listGiteePrs 同形的列表，检测层（pollPrOnce）原样复用。
// ---------------------------------------------------------------------------

/**
 * GitLab MR 列表 → 现有 PR 模型（与 listGiteePrs 同形）。
 *
 * 只拉 open 的 MR（state=opened）；author 过滤与 Gitee 相同（只盯「我开的 MR」——
 * 协作场景：我从 fork 开 MR，守的是它上面的评论/审批）。
 * headRepo/baseRepo 取 source_project/target_project（历史嵌套形状）；真实 REST 形状没有嵌套对象、
 * 只有 source_project_id/target_project_id —— ID 不同时经 GET /projects/<id> 解析源项目（每个
 * 不同 ID 一次调用、按周期缓存），被守项目就是列表端点的项目（target），baseRepo 直接用 repo（#25）。
 * isForkPr 判 fork 的方式与 GitHub/Gitee 一致。
 *
 * commit 通道说明（与 Gitee 同一保守约定）：MR 列表里没有「最新 commit 的作者」，
 * 判断不了「是不是对方推的代码」—— headAuthor 恒为空，foreignCommit 保守返回 false，
 * 通道实际不生效（宁可漏掉也不制造噪音）。headOid 照常记录（将来能取到作者时就是基线）。
 *
 * mergeStatus/pipelineStatus 是 GitLab 特有状态（从 MR 对象映射，唤醒文本用）；
 * GitHub/Gitee 的 PR 没有这两个字段，唤醒层只在有值时渲染。
 */
export async function listGitlabMrPs({ repo, token = '', host = '', author = '', perPage = 100, fetchImpl, say = serverCopy() } = {}) {
  const size = Math.max(1, Math.min(100, Number(perPage) || 100))
  const authorQ = String(author || '').trim() ? '&author_username=' + encodeURIComponent(String(author || '').trim()) : ''
  const prs = []
  let truncated = false
  // #25：源项目解析缓存 —— 每个不同的 source_project_id 只发一次 GET /projects/<id>，按周期缓存。
  // 被守项目就是列表端点（/projects/:id/merge_requests）的项目，即 MR 的 target，
  // 所以 baseRepo 直接用 repo 参数，target_project_id 无需解析。
  const baseRepoFromArg = String(repo || '').trim() || null
  const sourcePathCache = new Map()
  const resolveSourcePath = async (projectId) => {
    if (sourcePathCache.has(projectId)) return sourcePathCache.get(projectId)
    const res = await request('/projects/' + encodeURIComponent(String(projectId)), { token, host, fetchImpl, say })
    const path = res.ok && typeof res.data?.path_with_namespace === 'string'
      ? res.data.path_with_namespace.trim() || null
      : null
    // #100 : l'impossibilité temporaire de classer un fork rend le cycle incomplet.
    if (!path && (res.ok || res.status < 300 || res.status === 408 || res.status === 429 || res.status >= 500)) {
      truncated = true
    }
    sourcePathCache.set(projectId, path)
    return path
  }
  // 翻页方式与 listGitlabItems 完全一致：x-next-page 响应头、10 页封顶，
  // 翻到上限仍有下一页 → truncated（调用方决定推不推水位）。
  for (let page = 1; page <= 10; page += 1) {
    const q = 'state=opened&order_by=updated_at&sort=desc&per_page=' + size + '&page=' + page + authorQ
    const res = await request('/projects/' + gitlabProjectId(repo) + '/merge_requests?' + q, { token, host, repo, fetchImpl, say })
    if (!res.ok || !Array.isArray(res.data)) {
      if (page === 1) return { ok: false, status: res.status, error: res.error || say`PR 列表不是数组`, code: res.code, host: res.host }
      truncated = true
      break
    }
    for (const item of res.data) {
      const iid = item?.iid
      const number = typeof iid === 'number' || typeof iid === 'string' ? Number(iid) : NaN
      if (!Number.isSafeInteger(number) || number <= 0) {
        truncated = true
        continue
      }
      const source = item.source_project && typeof item.source_project === 'object' ? item.source_project : {}
      const target = item.target_project && typeof item.target_project === 'object' ? item.target_project : {}
      const pipeline = item.head_pipeline && typeof item.head_pipeline === 'object' ? item.head_pipeline
        : item.pipeline && typeof item.pipeline === 'object' ? item.pipeline : null
      // #25：历史嵌套形状优先；对象整体缺失时改读 source_project_id/target_project_id。
      let headRepo = source.path_with_namespace ? String(source.path_with_namespace) : null
      let baseRepo = target.path_with_namespace ? String(target.path_with_namespace) : null
      if (!item.source_project && !item.target_project) {
        const sourceId = Number(item.source_project_id)
        const targetId = Number(item.target_project_id)
        if (Number.isFinite(sourceId) && Number.isFinite(targetId) && sourceId !== targetId) {
          const resolved = await resolveSourcePath(sourceId)
          if (resolved) {
            headRepo = resolved
            baseRepo = baseRepoFromArg
          }
          // Source illisible : ne pas traiter le MR comme un fork résolu.
        }
        // ID 相等或缺失 → 非 fork：headRepo/baseRepo 保持 null，不崩溃、不发多余请求
      }
      prs.push({
        number,
        title: String(item.title || ''),
        // GitLab 草稿态：新版本用 `draft`，老版本用 `work_in_progress`（已弃用但仍会返回）
        draft: item.draft === true || item.work_in_progress === true,
        headRepo,
        baseRepo,
        headLogin: item.author && item.author.username ? String(item.author.username) : null,
        headRef: item.source_branch ? String(item.source_branch) : null,
        headAuthor: '', // commit 通道保守关闭（见函数头注释）
        headOid: item.sha ? String(item.sha) : '',
        mergeStatus: item.detailed_merge_status || item.merge_status ? String(item.detailed_merge_status || item.merge_status) : null,
        pipelineStatus: pipeline && pipeline.status ? String(pipeline.status) : null,
      })
    }
    const next = res.headers && res.headers['x-next-page']
    if (!next) break
    if (page === 10) truncated = true
  }
  return { ok: true, prs, truncated }
}

/**
 * #40 : pipeline d'UNE MR via son détail (GET /projects/:id/merge_requests/:iid).
 *
 * La liste GitLab omet parfois `pipeline`/`head_pipeline` (constat échantillon
 * public GitLab.com) — le détail les porte toujours. Les trois états sont rendus
 * distincts par le texte de réveil :
 *   - `{ ok: true, pipelineStatus: 'success', noPipeline: false }` — état connu ;
 *   - `{ ok: true, pipelineStatus: null, noPipeline: true }` — détail obtenu,
 *     aucun pipeline (GitLab rend head_pipeline/pipeline à null) ;
 *   - `{ ok: false, pipelineStatus: null, noPipeline: false }` — détail illisible
 *     (404/403/réseau/réponse invalide) → « inconnu ».
 *
 * Appelés uniquement pour les MR qui vont produire un réveil (flux de réveil,
 * budget limité) — jamais pour toute la liste : « contrôler le nombre d'appels ».
 */
export async function fetchGitlabMrPipeline({ repo, token = '', host = '', number, fetchImpl, say = serverCopy() } = {}) {
  const iid = Number(number)
  if (!Number.isFinite(iid) || iid <= 0) return { ok: false, pipelineStatus: null, noPipeline: false }
  const res = await request('/projects/' + gitlabProjectId(repo) + '/merge_requests/' + iid, { token, host, repo, fetchImpl, say })
  if (!res.ok || !res.data || typeof res.data !== 'object') return { ok: false, pipelineStatus: null, noPipeline: false }
  const pipeline = res.data.head_pipeline && typeof res.data.head_pipeline === 'object' ? res.data.head_pipeline
    : res.data.pipeline && typeof res.data.pipeline === 'object' ? res.data.pipeline : null
  if (pipeline && pipeline.status) return { ok: true, pipelineStatus: String(pipeline.status), noPipeline: false }
  // Détail obtenu sans objet pipeline : un détail MR valide porte head_pipeline/pipeline
  // à null — « sans pipeline » est confirmé. Réponse sans identité de MR → inconnu.
  const validMr = res.data.iid != null || res.data.id != null
  return { ok: validMr, pipelineStatus: null, noPipeline: validMr }
}

/**
 * GitLab MR 评论（notes）→ PR 评论通道形状（{id, author, body, createdAt}，
 * 与 fetchGiteePrComments 一致 —— 检测层按 author 过滤、按 id 推水位）。
 *
 * MR 的 notes 与 issue 的 notes 是同一资源形状，但路径是 merge_requests
 * （issues 路径拿不到 MR 评论）。系统注记过滤掉（与 fetchGitlabItemComments 同口径）；
 * #117 : sort=**desc** (latest first). Auparavant asc + un plafond de 10 pages —
 * au-delà de 1000 notes, la plus récente (celle qui déclenche le réveil) tombait
 * au-delà du plafond et n'était jamais lue ; l'appelant voyait « unchanged ».
 * desc met les notes les plus récentes en page 1 — la détection (pickNewComments
 * filtre par id, le watermark prend le max) est indépendante de l'ordre.
 */
export async function fetchGitlabMrComments({ repo, token = '', host = '', number, perPage = 100, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, status: 0, error: say`number is required` }
  const size = Math.max(1, Math.min(100, Number(perPage) || 100))
  const notesPath = '/projects/' + gitlabProjectId(repo) + '/merge_requests/' + encodeURIComponent(id) + '/notes'
  const comments = []
  let truncated = false
  for (let page = 1; page <= 10; page += 1) {
    const q = '?per_page=' + size + '&page=' + page + '&sort=desc&order_by=created_at&activity_filter=only_comments'
    const res = await request(notesPath + q, { token, host, repo, fetchImpl, say })
    if (!res.ok) return { ok: false, status: res.status, error: res.error, code: res.code, host: res.host }
    if (!Array.isArray(res.data)) return { ok: false, status: res.status, error: say`评论列表不是数组` }
    for (const n of res.data) {
      if (!n || n.system === true) continue
      const commentId = n.id != null ? Number(n.id) : NaN
      if (!Number.isFinite(commentId)) continue
      comments.push({
        id: commentId,
        // 评论者账号被删除时 author 是 null：给空串（与 GitHub/Gitee 侧同类型）
        author: n.author && n.author.username ? String(n.author.username) : '',
        body: String(n.body || ''),
        createdAt: n.created_at ? String(n.created_at) : '',
      })
    }
    if (res.data.length < size) break
    if (page === 10) truncated = true
  }
  return { ok: true, comments, truncated }
}

/**
 * #33 : identités AUTEUR des approbateurs courants (pseudos normalisés, triés, dédupliqués).
 *
 * Le endpoint approvals ne renvoie ni id de revue ni horodatage — seulement la liste
 * actuelle des approbateurs (`approved_by[].user`). L'ancien watermark synthétisait un
 * `id` égal au NOMBRE d'approbations : deux approbateurs distincts à nombre constant
 * (alice → bob) étaient invisibles, et l'arrivée d'un nouvel approbateur ré-annonçait
 * les anciens (toutes les entrées partageaient le même id synthétique). La détection
 * se fait désormais par identité : ces clés comparées à l'ensemble vu (ligne obs)
 * produisent le delta. `id: count` reste uniquement pour la compatibilité du champ
 * reviewId du curseur existant (aucune migration de curseur).
 */
export function gitlabApproverKeys(approvals) {
  const keys = new Set()
  for (const entry of Array.isArray(approvals) ? approvals : []) {
    const who = normalizeSelf(entry && entry.author)
    if (who) keys.add(who)
  }
  return [...keys].sort()
}

/**
 * #33 : delta — approvals courantes dont l'auteur n'est pas dans l'ensemble vu.
 *
 * Un auteur jamais vu présent deux fois dans la liste (second enregistrement pour le
 * même auteur) ne produit qu'une entrée : pas de doublon dans le réveil. Les entrées
 * sans auteur identifiable sont ignorées (le filtre aval « author !== me » les excluait
 * de toute façon — jamais « nouvelles »).
 */
export function pickNewApprovals(approvals, seenKeys) {
  const seen = new Set((Array.isArray(seenKeys) ? seenKeys : []).map(normalizeSelf).filter(Boolean))
  const emitted = new Set()
  const out = []
  for (const entry of Array.isArray(approvals) ? approvals : []) {
    const who = normalizeSelf(entry && entry.author)
    if (!who || seen.has(who) || emitted.has(who)) continue
    emitted.add(who)
    out.push(entry)
  }
  return out
}

/**
 * #33 : empreinte courte (12 hex) de l'ensemble d'auteurs — 4e segment optionnel du
 * curseur PR GitLab (`p1:<commentaire>:<revue>:<sha>:<empreinte>`).
 *
 * Une rotation d'approbateurs à nombre constant doit changer le curseur : sinon la
 * salle de décision voit « même cursor » et tombe dans retry/exhausted/handled — le
 * même piège que celui déjà corrigé pour les chaînes review/commit dans le curseur
 * (voir l'en-tête de pr-watch.js). Ensemble vide → chaîne vide (pas de segment :
 * format 3 segments historique).
 */
export function gitlabApproverFp(keys) {
  const list = [...new Set((Array.isArray(keys) ? keys : []).map(normalizeSelf).filter(Boolean))].sort()
  if (list.length === 0) return ''
  return createHash('sha256').update(JSON.stringify(list)).digest('hex').slice(0, 12)
}

/**
 * GitLab MR 审批（approvals）→ review 通道形状。
 *
 * GitLab 的 approvals 端点不返回「review id / 审批时间」（只有 approved_by 用户列表），
 * 所以给水位合成一个稳定 id：approved_by 的数量（每条同值）。这个 id 现在只服务于
 * 既有 curseur 的 reviewId 字段（数量口径不变，避免迁移）；**新鲜度判定不再看它** ——
 * #33 起 le delta se calcule par identité d'auteur (gitlabApproverKeys /
 * pickNewApprovals) ; le watermark = l'ensemble des auteurs déjà vus (ligne obs),
 * poussé seulement après une livraison réussie.
 *
 * 已知局限（与 Gitee commit 通道同一保守哲学）：有人取消审批后那一轮不产事件
 * （ensemble vu conservé : la réapprobation de la même personne reste silencieuse）——
 * 宁可漏掉也不制造噪音。
 * 注意：approvals 端点匿名也 401（与 notes/labels 相同）—— 必须带 token。
 */
export async function fetchGitlabMrApprovals({ repo, token = '', host = '', number, fetchImpl, say = serverCopy() } = {}) {
  const id = number != null ? String(number) : ''
  if (!id) return { ok: false, status: 0, error: say`number is required` }
  const res = await request('/projects/' + gitlabProjectId(repo) + '/merge_requests/' + encodeURIComponent(id) + '/approvals', { token, host, repo, fetchImpl, say })
  if (!res.ok) return { ok: false, status: res.status, error: res.error }
  const data = res.data && typeof res.data === 'object' ? res.data : {}
  const approvedBy = Array.isArray(data.approved_by) ? data.approved_by : []
  const count = approvedBy.length
  const approvals = approvedBy.map((entry) => {
    const user = entry && entry.user && typeof entry.user === 'object' ? entry.user : {}
    return {
      id: count,
      author: user.username ? String(user.username) : '',
      state: 'APPROVED',
      // GitLab 不返回审批时间：留空，唤醒文本层会跳过时间行
      submittedAt: '',
      inlineCount: 0,
    }
  })
  return { ok: true, approvals }
}
