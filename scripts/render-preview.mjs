// 把「主理鱼」面板渲染成静态 HTML，用于在真浏览器里看布局（不需要宿主、不需要 React）。
//
// 为什么：client.js 是给宿主用的模块（`window.__ModuleLoader__.load` + `require('react')`），
// 组件树用 h() 构造。这里提供一个极简的假 React，把组件渲染成虚拟节点树，
// 再序列化成 HTML，并内联移植来的官方 CSS —— 于是可以在浏览器里真实地看布局。
//
// 用法： node scripts/render-preview.mjs [输出文件]
//   node scripts/render-preview.mjs preview-panel.html
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const previewLocale = (process.argv.find((arg) => arg.startsWith('--locale=')) || '--locale=zh').slice('--locale='.length)
const frenchPreview = /^fr(?:[-_]|$)/i.test(previewLocale.trim())
const sample = (zh, fr) => frenchPreview ? fr : zh
const OUT = process.argv[2] || join(ROOT, 'preview-panel.html')

// ── 假 React：只需要 createElement/useState/useEffect/useCallback/useRef/memo/Fragment ──
let hookQueue = []
let hookIndex = 0
const React = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    return { type, props: { ...(props || {}), children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) } }
  },
  memo: (fn) => fn,
  useState(init) {
    const value = hookIndex < hookQueue.length ? hookQueue[hookIndex] : (typeof init === 'function' ? init() : init)
    hookIndex += 1
    return [value, () => {}]
  },
  useEffect() {},
  useCallback: (fn) => fn,
  useRef: (value) => ({ current: value }),
}

// 假宿主：只收集注册，不真的挂任何东西
const registrations = []
const sandbox = {
  navigator: { language: previewLocale },
  window: {
    __ModuleLoader__: { load: (mod) => registrations.push(mod) },
    innerWidth: 1280, innerHeight: 900,
    addEventListener() {}, removeEventListener() {},
  },
  document: {
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild() {} },
    addEventListener() {}, removeEventListener() {},
  },
  fetch: () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{}') }),
  // 页签名称的本地覆盖：预览要展示「已保存」的样子（输入框里的名字 = 生效的名字），
  // 所以像真机一样从 localStorage 读，而不是往组件里塞一个假的脏草稿。
  localStorage: {
    getItem: (key) => (key === 'dsh-session-superagent.tab-name' ? sample('夜猫', 'Chouette') : null),
    setItem: () => {},
    removeItem: () => {},
  },
  setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {},
  console,
}
vm.createContext(sandbox)
vm.runInContext(readFileSync(join(ROOT, 'client.js'), 'utf8'), sandbox)

const mod = registrations[0]
if (!mod) throw new Error(sample('client.js 没有注册任何模块', 'Aucun module enregistré par client.js'))
const slots = new Map()
const tabDefinitions = []
const navigationCalls = { selectPanel: [], openTab: [] }
const hostServices = {
  layout: { selectPanel: (id) => { navigationCalls.selectPanel.push(id) } },
  sidebarRight: { openTab: (...args) => { navigationCalls.openTab.push(args) } },
  sidebarRightTabs: { register: (definition) => { tabDefinitions.push(definition); return () => {} } },
  sessions: {
    list: { getSnapshot: () => ({ phase: 'ready', byId: { s1: { title: sample('当前项目会话', 'Session du projet') }, s2: { title: sample('另一项目会话', 'Autre session du projet') } } }) },
    refresh: async () => {},
  },
}
const ctx = {
  get: (name) => hostServices[name],
  slots: {
    inject: (_name, fn) => fn(),
    register: (opts, Component) => { slots.set(opts.name + '#' + (opts.id || opts.key), Component); return () => {} },
  },
  effect: (fn) => fn(),
}
mod.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
}).apply(ctx)

const Desk = slots.get('main#session-superagent')
const SessionDesk = slots.get('sidebar.right.pane.tab#dsh-session-superagent/session')
const HeaderUtility = slots.get('conversation.session.header.utilities#session-superagent-current')
const Orbit = slots.get('conversation.composer.dock#session-superagent-orbit')
if (!Desk || !SessionDesk || !HeaderUtility || !Orbit) {
  throw new Error(sample('全局页/会话右栏/头部/Dock 入口注册不完整，已注册：', 'Entrées manquantes pour la vue globale, le panneau de session, l’en-tête ou le Dock. Entrées enregistrées : ') + [...slots.keys()].join(','))
}
if ([...slots.keys()].some((key) => key.startsWith('conversation.view#'))) {
  throw new Error(sample('旧 conversation.view 中栏注册必须保持删除', 'La vue centrale conversation.view doit rester désactivée'))
}
if (tabDefinitions.length !== 1 || tabDefinitions[0].kind !== 'sessionSuperagent') {
  throw new Error(sample('sidebarRightTabs definition 未按 sessionSuperagent 注册', 'L’onglet sessionSuperagent est absent de sidebarRightTabs'))
}

// ── 样本快照：覆盖各种状态（正常/暂停/异常/仅观察/隔离/退避/过滤记录/历史）──
const now = Date.now()
const iso = (ms) => new Date(now - ms).toISOString()
const snapshot = {
  loading: false, error: null,
  body: {
    locale: previewLocale,
    sessionTitle: sample('README 收尾与发布', 'Finalisation du README et publication'),
    sessionGoal: null,
    // 未路由收件箱（服务端 2.0.12 起就有，面板 2.0.19 起显示）。
    // 预览里给 2 条，才能同时演练「有未路由时的提示行」与 recent 的渲染。
    unrouted: {
      count: 2,
      recent: [
        { at: '2026-12-02T09:30:00.000Z', subject: 'channel:github repo:acme/unknown cause:issue', reason: 'unrouted', candidates: ['session-demo'] },
        { at: '2026-12-02T09:40:00.000Z', subject: 'channel:gitee repo:acme/widgets cause:pr', reason: 'unrouted', candidates: [] },
      ],
    },
    modular: {
      actions: true, locale: previewLocale,
      records: {
        total: 2, counts: { open: 1, assigned: 1, waiting: 0, ended: 0 },
        records: [
          // Issue 147 : le titre de la forge est le libellé principal ; le second ticket
          // est « ancien » (pas de titre) — le panneau lui garde un repère lisible.
          // Issue #52 : createdAt/updatedAt/endedAt alimentent les dates du détail — le
          // français les localise (Intl.DateTimeFormat), les autres locales gardent l'ISO brut.
          { id: 'ticket:github:MYCF711/dsh-session-superagent#67', title: sample('Finaliser la reprise des correctifs UI', 'Finaliser la reprise des correctifs UI'), threadKey: 'github:MYCF711/dsh-session-superagent#67', status: 'assigned', ownerSessionId: 's1', workdir: 'E:/temp/iso', assignmentId: 'assign:ticket:67:1', resumeCount: 0, historyCount: 2, createdAt: iso(26 * 3600000), updatedAt: iso(3600000), endedAt: null },
          // Issue 147 : ticket « ancien » — pas de titre ; repère lisible dépôt#numéro.
          { id: 'ticket:github:acme/widgets#41', threadKey: 'github:acme/widgets#41', status: 'open', ownerSessionId: null, workdir: null, assignmentId: null, resumeCount: 0, historyCount: 0, createdAt: iso(5 * 3600000), updatedAt: iso(5 * 3600000), endedAt: null }],
        subscriptions: { active: 1, inactive: 0 },
        assignments: { total: 1, counts: { assigned: 1, waiting: 0, ended: 0 } },
        outbox: { total: 1, records: [{ id: 'ack:67', ticketId: 'ticket:github:MYCF711/dsh-session-superagent#67', channel: { type: 'ack' }, body: sample('处理完成，准备回写。', 'Traitement terminé. La réponse est prête à être envoyée.'), status: 'failed', attempts: 1, nextAt: iso(-5000), createdAt: iso(60000), updatedAt: iso(5000), lastError: sample('网络超时：已按退避保留，恢复后可重试。', 'Délai réseau dépassé. La réponse reste en attente et pourra être renvoyée.') }], counts: { pending: 0, sending: 0, sent: 0, failed: 1, gone: 0 } },
      },
      execution: { total: 1, activeCount: 1, running: 1, queued: 0, maxWorkers: null, paused: false, current: { id: 'ticket:github:MYCF711/dsh-session-superagent#67', status: 'assigned' }, assignment: { id: 'assign:ticket:67:1', ticketId: 'ticket:github:MYCF711/dsh-session-superagent#67', sessionId: 'worker-ticket:67', workdir: 'E:/temp/iso', status: 'assigned', attempts: 1 } },
      deployment: { status: 'ready', stateDir: 'E:/temp/state', problem: null, health: [{ name: 'executor', state: 'ready', detail: null }], counts: { total: 1, ready: 1, error: 0, starting: 0, paused: 0, unknown: 0 } },
      draft: { base: { ticketId: 'ticket:github:MYCF711/dsh-session-superagent#67', body: '' }, value: { ticketId: 'ticket:github:MYCF711/dsh-session-superagent#67', body: sample('处理完成，准备回写。', 'Traitement terminé. La réponse est prête à être envoyée.') }, revision: 0, phase: 'editing', dirty: true },
    },
    // 诊断页要用：分诊信号（事实/判断 + 权重 + 是否默认开）
    triageSignals: [
      { key: 'reopened', label: sample('被重新打开', 'Élément rouvert'), kind: 'fact', weight: 100, default: true, why: 'state_reason=reopened' },
      { key: 'comments', label: sample('有人评论', 'Commentaire reçu'), kind: 'fact', weight: 10, default: true, why: sample('在等回应', 'Une réponse est attendue') },
      { key: 'labels', label: sample('带标签', 'Étiquette présente'), kind: 'fact', weight: 5, default: true, why: sample('命中过某个分类', 'Une catégorie correspond') },
      { key: 'unassigned', label: sample('无人认领', 'Sans responsable'), kind: 'judgment', weight: 3, default: false, why: sample('团队经验，无官方依据', 'Appréciation de l’équipe, sans critère officiel') },
      { key: 'stale', label: sample('长期没动静', 'Inactivité prolongée'), kind: 'fact', weight: 2, default: false, why: sample('open 且超过 30 天没更新', 'Élément ouvert sans mise à jour depuis plus de 30 jours') },
    ],
    serverVersion: '0.9.140',
    runningVersion: '0.9.140',
    installedVersion: '0.9.140',
    routeBase: '/session-superagent',
    defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3 },
    // issue #11：品牌与两家默认 ack 标签（client.js 从 /state 顶层读）
    brandName: sample('主理鱼', 'SuperAgent'),
    defaultAckLabels: { github: sample('主理鱼:已处理', 'traité'), gitee: sample('主理鱼-已处理', 'traité') },
    retryPolicy: { budgetAttempts: 6, slowCapMinutes: 120 },
    sessionUsage: { used: 3, cap: 12, capped: 0 },
    tokenScopes: { ok: true, scopes: ['repo', 'read:org'] },
    isolation: { roots: [{ root: 'E:/temp/iso', count: 2, bytes: 262144 }], totalBytes: 262144 },
    error: null,
    gh: { ok: true, version: 'gh version 2.101.0' },
    gitlab: { ok: true, login: 'franck' },
    credentials: { token: 'configured', sshKeyPath: 'none' },
    watchers: [
      // 三栏要演练「多会话 / 多来源 / 跨会话分派」三种形态，所以预览给三条：
      // s1 自守（github），s2 由 s1 分派过来的（gitee），s3 只有 owned 没有 received。
      {
        id: 'acme/widgets#s2', repo: 'acme/widgets', provider: 'gitee', sessionId: 's2', ownerSessionId: 's1',
        intervalSec: 120, enabled: true, observe: false, title: sample('小组件', 'Composants'), note: '',
        lastPoll: iso(60000), lastWake: null, lastWakeCount: 0, lastAbsorbed: 0,
        filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        activeHours: null, isolated: false, workdir: null, lastWorktree: null,
        deferReason: null, lastDeferred: null, cursor: null, seen: {},
      },
      {
        id: 'MYCF711/dsh-go#s2', repo: 'MYCF711/dsh-go', sessionId: 's2',
        intervalSec: 60, enabled: true, observe: false, title: 'dsh-go', note: '',
        lastPoll: iso(30000), lastWake: null, lastWakeCount: 0, lastAbsorbed: 0,
        filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        activeHours: null, isolated: false, workdir: null, lastWorktree: null,
        deferReason: null, lastDeferred: null, cursor: null, seen: {},
      },
      {
        id: 'MYCF711/dsh-session-superagent#s1', repo: 'MYCF711/dsh-session-superagent', sessionId: 's1',
        intervalSec: 60, enabled: true, observe: false, title: sample('README 收尾与发布', 'Finalisation du README et publication'), note: sample('把 0.8.x 的文档补齐', 'Compléter la documentation de la version 0.8.x'),
        lastPoll: iso(15000), lastWake: iso(300000), lastWakeCount: 3, lastAbsorbed: 1, receipt: { state: 'delivered-waiting', since: iso(300000), ageMs: 300000 },
        // Issue #52 : un réveil suivi d'un acquittement — le bandeau « Réveils utiles »
        // montre le singulier français à 1 (« 1 réveil a été suivi… »).
        quality: { itemsWoken: 1, itemsAcked: 1 },
        filters: { labels: ['ai-fix'], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        activeHours: '09:00-23:00', isolated: true, workdir: 'E:/temp/iso', lastWorktree: 'E:/temp/iso/.dsh-zhuli/a-b',
        history: [
          { at: iso(300000), numbers: [12], ok: true, reason: null },
          { at: iso(600000), numbers: [11], ok: false, reason: 'observe' },
          // 跨天：用来验「今天 / 昨天 / 具体日期」分组
          { at: iso(26 * 3600000), numbers: [10], ok: true, reason: null },
          { at: iso(50 * 3600000), numbers: [9], ok: false, reason: 'cap-session' },
        ],
        filteredLog: [{ number: 7, title: sample('机器人提的依赖升级', 'Mise à jour des dépendances proposée par un robot'), reason: sample('机器人', 'Robot'), at: iso(120000) }],
      },
      {
        id: 'MYCF711/dsh-GOkifu-compact#s2', repo: 'MYCF711/dsh-GOkifu-compact', sessionId: 's2',
        intervalSec: 120, enabled: false, observe: true, title: sample('联调会话', 'Session d’intégration'),
        lastPoll: iso(900000), lastDeferred: sample('仅观察：本轮本会唤醒 2 条（#4 #3）', 'Observation seule : deux éléments auraient déclenché un réveil (#4 et #3).'),
        filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        history: [], filteredLog: [],
      },
      {
        id: 'a/b#s3', repo: 'someone/broken-repo', sessionId: 's3', intervalSec: 30, enabled: true,
        title: sample('出错示例', 'Exemple d’erreur'), lastPoll: iso(5000), lastError: sample('gh: Not Found (HTTP 404)（仓库不存在或没权限：检查 owner/name）', 'gh: Not Found (HTTP 404). Vérifiez le nom du dépôt et vos droits d’accès.'),
        consecutiveFailures: 2, nextAt: new Date(now + 180000).toISOString(),
        filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
        history: [], filteredLog: [],
      },
    ],
  },
}

// ── 渲染：把元素树序列化成 HTML ───────────────────────────────────────────────
function escapeHtml(text) {
  return String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
}
function styleToCss(style) {
  if (!style) return ''
  return Object.entries(style).map(([k, v]) => {
    const prop = k.startsWith('--') ? k : k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
    return prop + ':' + v
  }).join(';')
}
function attr(name, value) {
  // aria-* / data-* 是**枚举属性**：React 真机渲染成 aria-selected="true"，
  // 而 CSS 写的是 [aria-selected='true']。以前 value===true 渲染成裸属性，
  // 于是所有「选中态」样式在预览里从不生效 —— 之前每一份深色出图都带着这个失真（T11 发现）。
  if (value === true && /^(aria-|data-)/.test(name)) return ` ${name}="true"`
  if (value === undefined || value === null || value === false || value === true) {
    return value === true ? ' ' + name : ''
  }
  return ' ' + name + '="' + escapeHtml(value) + '"'
}
function render(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return escapeHtml(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (typeof node !== 'object') return ''
  const { type, props = {} } = node
  if (typeof type === 'function') return render(type(props))
  if (type === React.Fragment) return (props.children || []).map(render).join('')
  const voidTags = new Set(['input', 'img', 'br', 'hr', 'meta', 'link'])
  const tag = String(type)
  const parts = []
  if (props.className) parts.push(attr('class', props.className))
  if (props.style) parts.push(attr('style', styleToCss(props.style)))
  // #129 : association id ↔ label/champ — htmlFor s’écrit « for » en HTML ; c’est l’id du contrôle qui fait qu’elle existe.
  if (props.id !== undefined && props.id !== false) parts.push(attr('id', props.id))
  if (props.htmlFor !== undefined && props.htmlFor !== false) parts.push(attr('for', props.htmlFor))
  if (props.name !== undefined && props.name !== false) parts.push(attr('name', props.name))
  // #129 : data-* / aria-* sont des attributs énumérés, tous sérialisés — data-scope marque le contexte de session,
  // aria-labelledby / aria-controls / aria-describedby / aria-live conservent l’état.
  // auparavant, la liste blanche était fixe : les attributs non listés (surtout data-scope)
  // étaient silencieusement perdus, si bien que le « CSS réservé au volet de session » ne prenait jamais dans l’aperçu.
  for (const key of Object.keys(props)) {
    if (/^(data-|aria-)/.test(key) && props[key] !== undefined && props[key] !== false) parts.push(attr(key, props[key]))
  }
  // width/height/viewBox du svg doivent être dans la liste blanche : sinon les icônes restent sans dimension et le bouton mesuré fait 28px de haut,
  // 89px de contenu (défaut de l’outillage découvert lors des captures T2 — le panneau va bien, c’est l’outil d’aperçu qui le dessinait mal)
  for (const key of ['role', 'title', 'type', 'placeholder', 'value', 'disabled', 'width', 'height', 'viewBox', 'fill', 'stroke', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin', 'd', 'x', 'y', 'rx', 'ry', 'cx', 'cy', 'r', 'points', 'transform', 'xmlns']) {
    if (props[key] !== undefined && props[key] !== false) parts.push(attr(key, props[key]))
  }
  if (keyIsVoid(tag)) return '<' + tag + parts.join('') + '>'
  if (tag === 'textarea') {
    const attrs = parts.filter((part) => !part.startsWith(' value=')).join('')
    return '<textarea' + attrs + '>' + render(props.value === undefined ? (props.children || []) : props.value) + '</textarea>'
  }
  return '<' + tag + parts.join('') + '>' + (props.children || []).map(render).join('') + '</' + tag + '>'
}
function keyIsVoid(tag) {
  return ['input', 'img', 'br', 'hr', 'meta', 'link'].includes(tag)
}

// 取移植来的 CSS
const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')
const marker = 'const PORTED_CSS = "'
const head = clientSrc.indexOf(marker) + marker.length
let i = head
while (i < clientSrc.length && clientSrc[i] !== '"') i += clientSrc[i] === '\\' ? 2 : 1
const PORTED_CSS = JSON.parse('"' + clientSrc.slice(head, i) + '"')

// 弹层样式是另一段常量（DOCK_CSS），预览也要带进来，否则弹层是"没上色"的假象
const dockMarker = 'const DOCK_CSS = `'
const dockHead = clientSrc.indexOf(dockMarker) + dockMarker.length
const dockTail = clientSrc.indexOf('`', dockHead)
const DOCK_CSS = clientSrc.slice(dockHead, dockTail)

// ── 非正常态快照：空态 / 错误态 / 暂停态 ─────────────────────────────────────
// 上面的 snapshot 是「正常态」（有守、有数据、无错误）。空态和错误态以前从来没有出过图 ——
// 「一条守都没有时面板长什么样」「守失败时红字长什么样」谁也没见过。这里单独造三份：
// 字段与真机 /state 返回同形，只改各自状态关心的那几个键，其余共用一个基座，避免三份快照漂移。
const baseBody = (over = {}) => ({
  locale: previewLocale,
  defaultAckLabels: snapshot.body.defaultAckLabels,
  sessionTitle: sample('新会话', 'Nouvelle session'),
  sessionGoal: null,
  serverVersion: '0.9.183',
  runningVersion: '0.9.183',
  installedVersion: '0.9.183',
  routeBase: '/session-superagent',
  defaults: { sessionMaxWakes: 12, maxWakesPerHour: 6, isolateKeepDays: 3 },
  retryPolicy: { budgetAttempts: 6, slowCapMinutes: 120 },
  sessionUsage: { used: 0, cap: 12, capped: 0 },
  tokenScopes: { ok: true, scopes: ['repo', 'read:org'] },
  isolation: { roots: [], totalBytes: 0 },
  gh: { ok: true, version: 'gh version 2.101.0' },
  gitlab: { ok: null, skipped: sample('没有 GitLab 守', 'Aucune veille GitLab suivie.') },
  credentials: { token: 'none', sshKeyPath: 'none' },
  watchers: [],
  ...over,
})
const baseWatcher = (over = {}) => ({
  id: 'MYCF711/dsh-session-superagent#s1',
  repo: 'MYCF711/dsh-session-superagent',
  sessionId: 'session-1e82afca-8be2-42f9-8186-2bd274e30342',
  intervalSec: 60,
  enabled: true,
  observe: false,
  title: sample('README 收尾与发布', 'Finalisation du README et publication'),
  lastPoll: iso(5000),
  lastWake: iso(1800000),
  filters: { labels: [], ignoreLabels: [], skipBots: true, skipDrafts: true, skipClosed: true, onlyAssigned: false, assignee: null },
  history: [],
  filteredLog: [],
  ...over,
})

/** 空态：一条守都没有。面板该给出「下一步做什么」，而不是一片空白。 */
const emptySnapshot = { loading: false, error: null, body: baseBody() }

/** 错误态：凭证失效（401）+ 连续失败 7 次 + 需要重新登录。看红字与「需要你做什么」。 */
const errorSnapshot = {
  loading: false, error: null,
  body: baseBody({
    sessionTitle: sample('发布 0.9.184', 'Publier la version 0.9.184'),
    watchers: [baseWatcher({
      title: sample('发布 0.9.184', 'Publier la version 0.9.184'),
      lastPoll: iso(28 * 60000),
      lastWake: iso(3 * 3600000),
      lastError: sample('GitHub API 请求: 401 Unauthorized（gh 登录失效：跑 gh auth login，或在面板填 token）', 'API GitHub : 401 Unauthorized. Reconnectez-vous avec gh auth login ou saisissez un jeton dans le panneau.'),
      lastErrorKind: 'auth',
      lastErrorAt: iso(28 * 60000),
      consecutiveFailures: 7,
      nextAt: new Date(now + 2 * 3600000).toISOString(),
      needsReauth: true,
      history: [{ at: iso(3 * 3600000), numbers: [42], ok: true, reason: null }],
    })],
  }),
}

/** 暂停态：enabled=false + 时段外暂停（lastDeferred 有值）。看暂停原因是否一眼可读。 */
const pausedSnapshot = {
  loading: false, error: null,
  body: baseBody({
    sessionTitle: sample('联调会话', 'Session d’intégration'),
    credentials: { token: 'configured', sshKeyPath: 'none' },
    watchers: [baseWatcher({
      repo: 'MYCF711/dsh-GOkifu-compact',
      title: sample('联调会话', 'Session d’intégration'),
      enabled: false,
      lastPoll: iso(10 * 60000),
      lastWake: iso(2 * 3600000),
      activeHours: '09:00-23:00',
      lastDeferred: sample('不在活跃时段（09:00-23:00 之外）：只攒条目，不唤醒', 'Hors plage active (09:00–23:00). Les éléments sont conservés pour le prochain réveil.'),
      deferReason: 'active-hours',
    })],
  }),
}

const stalledSnapshot = {
  loading: false, error: null,
  body: baseBody({
    sessionTitle: sample('无头联调会话', 'Session d’intégration sans interface'),
    credentials: { token: 'configured', sshKeyPath: 'none' },
    watchers: [baseWatcher({
      title: sample('无头联调会话', 'Session d’intégration sans interface'), enabled: true, lastPoll: iso(2 * 3600000), poll: 'boot-miss',
    })],
  }),
}

/**
 * Issue 148 : premier poll sur un profil sans compte gh — l'invitation standard de gh
 * (reproduite avec gh 2.106.1, GH_CONFIG_DIR vide) est classée auth ; le panneau guide
 * vers gh auth login / Réglages → Identifiants, puis « Vérifier maintenant ».
 */
const ghMissingSnapshot = {
  loading: false, error: null,
  body: baseBody({
    credentials: { token: 'none', sshKeyPath: 'none' },
    watchers: [baseWatcher({
      lastPoll: iso(28 * 60000),
      lastError: 'To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.',
      lastErrorKind: 'auth',
      lastErrorAt: iso(28 * 60000),
      consecutiveFailures: 1,
      history: [],
    })],
  }),
}

// L’ordre des slots de hooks doit correspondre exactement à l’ordre des useState de SuperagentPage dans client.js :
// snap, tab, notice, form, token, goalDraft, goalTouched, [], editing, draft, search,
// glossary, update, checking, settingsSection
const blankForm = { repo: '', intervalSec: '60', goal: '', labels: '', onlyAssigned: false, onlyNewComments: false, activeHours: '', isolated: false, workdir: '', createSessionId: 's1' }
const editKey = 'MYCF711/dsh-session-superagent#s1'
const editDraft = {
  intervalSec: '60', labels: 'ai-fix', ignoreLabels: '', assignee: '', activeHours: '09:00-12:00,14:00-23:00',
  goal: sample('把 0.8.x 的文档补齐', 'Compléter la documentation de la version 0.8.x'), ackLabel: sample('主理鱼:已处理', 'traité'), onlyAssigned: false, onlyNewComments: false, allowAuthors: '',
  observe: false, isolated: true, workdir: 'E:/temp/iso', batchLimit: '', maxWakesPerHour: '',
  sessionMaxWakes: '', isolateKeepDays: '', maxIsolated: '', priorityReopened: true,
  priorityComments: true, priorityLabels: true, priorityUnassigned: false, priorityStale: false,
}
const editingHooks = (dirty = false, snap = snapshot) => {
  const hooks = deskHooks({ snap })
  hooks[8] = editKey
  hooks[9] = { ...editDraft, goal: dirty ? sample('修改后的目标', 'Objectif modifié') : editDraft.goal }
  return hooks
}
const deskHooks = ({ snap = snapshot, tab = 'overview', notice = null, glossary = false, update = null, settingsSection = 'source', tabName = sample('主理鱼', 'SuperAgent'), search = '' } = {}) => [
  snap, tab, notice, blankForm, '', '', false, [], null, {}, search, glossary, update, false, settingsSection, null, null, false, null, '', '', null, null,  // en fin : ghDir / giteeToken / traceResult / updateResult / tabName / gitlabToken
  tabName,
  '',
]

const ONLY_NAME = (process.argv.find((a) => a.startsWith('--only=')) || '').slice('--only='.length)
// --only=Nom sous-chaîne ; --only==Nom exact. Le mode exact sert aux captures ciblées :
// un sous-ensemble de scénarios sans le dialog de confirmation, dont le voile fixed
// assombrirait toute la page dans une capture pleine hauteur.
const matchesOnly = (name) => (ONLY_NAME.startsWith('=') ? name === ONLY_NAME.slice(1) : name.includes(ONLY_NAME))
// Issue 145 : largeur de cadre imposée pour les captures statiques (390 / 700 / 1366 px).
const FRAME_WIDTH_ARG = process.argv.find((a) => a.startsWith('--width=')) || ''
const FRAME_WIDTH = /^\d+$/.test(FRAME_WIDTH_ARG.slice('--width='.length)) ? FRAME_WIDTH_ARG.slice('--width='.length) : ''

// Issue #97 : slots de ModularView corrigés — la racine occupe deskHooks().length
// entrées (25) ; ModularView consomme ensuite ticketFilter (25), selectedTicketId
// (26) puis returnFocusTicketId (27) ; le premier ConfirmButton (« Confirmation
// de l'arrêt ») consomme le slot 28. La recherche (issue 146) passe par
// deskHooks({ search }) côté SuperagentPage.
const modularHooks = ({ detail = false, confirm = false, snap = snapshot, tab = 'modular', search = '' } = {}) => {
  const hooks = deskHooks({ tab, snap, search })
  hooks[25] = 'all'
  hooks[26] = detail ? 'ticket:github:MYCF711/dsh-session-superagent#67' : null
  if (confirm) hooks[28] = true
  return hooks
}
const scenarios = [
  { name: sample('总览', 'Vue d’ensemble'), hooks: deskHooks({}) },
  { name: sample('行内编辑', 'Édition sur place'), hooks: editingHooks(false) },
  { name: sample('行内编辑（已修改）', 'Édition sur place avec modifications'), hooks: editingHooks(true) },
  { name: sample('判定', 'Décisions'), hooks: deskHooks({ tab: 'judge' }) },
  { name: sample('模块化任务', 'Salles'), hooks: modularHooks() },
  { name: sample('模块化任务（Ticket 详情）', 'Salles · Détail du ticket'), hooks: modularHooks({ detail: true }) },
  { name: sample('模块化任务（停止确认）', 'Salles · Confirmation de l’arrêt'), hooks: modularHooks({ confirm: true }) },
  // Issue 146 : la recherche du panneau s'applique aux tickets de Salles — ici sans
  // résultat : état vide explicite + « Effacer la recherche ».
  { name: sample('模块化任务（搜索无结果）', 'Salles · Recherche sans résultat'), hooks: modularHooks({ search: 'introuvable' }) },
  { name: sample('触发', 'Déclencheurs'), hooks: deskHooks({ tab: 'trigger' }) },
  // Nom de l’onglet : cette capture montre l’état « enregistré » (le champ contient le nom en vigueur ; le bouton d’enregistrement,
  // désactivé faute de modification, et « rétablir » actif). Pas de toast injecté : la réussite passe par le slot toastView de useToast ; la notice aux couleurs d’erreur ne fait pas l’affaire.
  { name: sample('设置（来源）', 'Réglages · Sources'), hooks: deskHooks({ tab: 'settings', settingsSection: 'source', tabName: sample('夜猫', 'Chouette') }) },
  // issue 159 : profil sans aucune veille GitHub — la sonde gh et les autorisations du jeton
  // sont ignorées. Le panneau doit afficher l'état « sans objet » explicite, pas « vérification
  // en cours » (qui signifierait une sonde réellement en cours).
  { name: sample('设置（来源）— 没有 GitHub 守', 'Réglages · Sources — sans dépôt GitHub suivi'), hooks: deskHooks({ snap: { ...snapshot, body: { ...snapshot.body, watchers: [], gh: { ok: null, skipped: sample('没有 GitHub 守', 'Aucune veille GitHub suivie') }, gitlab: { ok: null, skipped: sample('没有 GitLab 守', 'Aucune veille GitLab suivie') }, tokenScopes: { ok: null, skipped: sample('没有 GitHub 守', 'Aucune veille GitHub suivie') } } }, tab: 'settings', settingsSection: 'source' }) },
  // 页签名称：改完之后的样子（字段里是自定义名 + 保存成功提示），深浅两套各出一张图
  { name: sample('设置（凭证）', 'Réglages · Identifiants'), hooks: deskHooks({ tab: 'settings', settingsSection: 'creds' }) },
  { name: sample('设置（诊断）', 'Réglages · Diagnostic'), hooks: deskHooks({ tab: 'settings', settingsSection: 'diagnose' }) },
  { name: sample('设置（版本与更新）', 'Réglages · Version et mises à jour'), hooks: deskHooks({ tab: 'settings', settingsSection: 'update', update: { current: '0.8.45', latest: '0.9.0', hasUpdate: true, command: 'dsh plugin add dsh-session-superagent@0.9.0' } }) },
  { name: sample('有新版本横幅', 'Bannière de mise à jour'), hooks: deskHooks({ update: { current: '0.8.45', latest: '0.9.0', hasUpdate: true } }) },
  { name: sample('Toast（保存成功）', 'Notification · Enregistrement réussi'), hooks: deskHooks({ notice: { id: 't1', text: sample('已保存：MYCF711/dsh-session-superagent', 'Enregistré : MYCF711/dsh-session-superagent'), tone: 'info' } }) },
  { name: sample('Toast（错误）', 'Notification · Erreur'), hooks: deskHooks({ notice: { id: 't2', text: sample('保存失败：gh: Not Found (HTTP 404)', 'Échec de l’enregistrement : gh: Not Found (HTTP 404)'), tone: 'error' } }) },
  { name: sample('术语表', 'Glossaire'), hooks: deskHooks({ glossary: true }) },
  { name: sample('总览（已按异常筛选）', 'Vue d’ensemble filtrée sur les erreurs'), hooks: [{ loading: false, error: null, body: snapshot.body }, 'overview', null, blankForm, '', '', false, [], null, {}, '', false, null, false, 'source', null, null, false, 'error'] },
  { name: sample('空态（一条都没有）', 'Vue d’ensemble sans suivi'), hooks: [{ loading: false, error: null, body: { sessionGoal: null, sessionTitle: sample('新会话', 'Nouvelle session'), credentials: { token: 'none', sshKeyPath: 'none' }, watchers: [] } }, 'overview', null, blankForm, '', '', false, [], null, {}, '', false, null, false, 'source', null, null] },
  { name: sample('空态（判定页）', 'Décisions sans suivi'), hooks: [{ loading: false, error: null, body: { sessionGoal: null, sessionTitle: sample('新会话', 'Nouvelle session'), credentials: {}, watchers: [] } }, 'judge', null, blankForm, '', '', false, [], null, {}, '', false, null, false, 'source', null, null] },
  // États vide / erreur / suspendu : ces trois états n’avaient jamais été capturés ; chacun produit shot-empty / shot-error / shot-paused
  { name: sample('空态（无守）', 'Aucun suivi'), hooks: deskHooks({ snap: emptySnapshot }) },
  { name: sample('错误态（守失败）', 'Suivi en erreur'), hooks: deskHooks({ snap: errorSnapshot }) },
  // Issue 148 : gh non connecté au premier poll — guidance vers les identifiants.
  { name: sample('gh 未连接（首次轮询）', 'gh non connecté (premier poll)'), hooks: deskHooks({ snap: ghMissingSnapshot }) },
  { name: sample('暂停态（已停用）', 'Suivi suspendu'), hooks: deskHooks({ snap: pausedSnapshot }) },
  { name: sample('轮询停摆（headless）', 'Vérifications interrompues en mode sans interface'), hooks: deskHooks({ snap: stalledSnapshot }) },
  { name: sample('读取失败', 'Échec du chargement'), hooks: [{ loading: false, error: 'Failed to fetch', body: null }, 'overview', null, blankForm, '', '', false, [], null, {}, '', false, null, false, 'source', null, null] },
]

const orbitWatchers = [
  // 第一条带 lastWakeItem：预览图要能看出「最近唤醒的是哪一条」（编号 + 标题 + 时间）
  { repo: 'MYCF711/dsh-go', sessionId: 'session-c0a5847a-d34c-4281-8521-54384849d956', title: sample('用 Go 实现 DSH 插件化方案', 'Développer une extension DSH en Go'), enabled: true, intervalSec: 120, lastPoll: new Date(Date.now() - 83000).toISOString(), lastWake: new Date(Date.now() - 3600000).toISOString(), lastWakeCount: 2, lastWakeItem: { number: '128', title: sample('插件在 0.2.3 下报 tool already registered', 'La version 0.2.3 signale « tool already registered »'), kind: 'issue' }, activeHours: '09:00-23:00', isolated: true, workdir: 'E:/temp/iso', receipt: { state: 'delivered-waiting', since: new Date(Date.now() - 3600000).toISOString(), ageMs: 3600000 } },
  { repo: 'MYCF711/dsh-go', sessionId: 'session-685dfadb-f641-4a4f-95d7-6b659ee238d6', title: sample('询问当前情况', 'Faire le point'), enabled: false, intervalSec: 120, lastPoll: new Date(Date.now() - 3 * 3600000).toISOString(), activeHours: '09:00-23:00' },
  { repo: 'acme/web', sessionId: 'session-7f7155cf-20f0-4d9a', title: sample('前端修 bug', 'Corriger un défaut de l’interface'), enabled: true, intervalSec: 60, lastPoll: new Date(Date.now() - 5000).toISOString(), consecutiveFailures: 2, nextAt: new Date(Date.now() + 45000).toISOString(), lastError: sample('GitHub API 请求: 401（gh 登录失效：跑 gh auth login，或在面板填 token）', 'API GitHub : 401. Reconnectez-vous avec gh auth login ou saisissez un jeton dans le panneau.') },
]

const shown = ONLY_NAME ? scenarios.filter((s) => matchesOnly(s.name)) : scenarios
const sessionSnapshot = {
  ...snapshot,
  body: {
    ...snapshot.body,
    sessionTitle: sample('当前项目会话', 'Session du projet'),
    watchers: snapshot.body.watchers.filter((watcher) => watcher.sessionId === 's1'),
  },
}
const sessionScenarios = [
  // Issue #97 : le volet de session a désormais un point d'entrée compact vers le
  // tableau de bord des tickets — une rubrique affichée, les autres montées mais
  // masquées (saisie conservée entre rubriques, sans sessionStorage).
  { name: sample('会话右栏 · 模块化任务', 'Panneau de session · Salles'), hooks: modularHooks({ snap: sessionSnapshot }) },
  { name: sample('会话右栏 · 工单（紧凑选择器）', 'Panneau de session · Tickets (sélecteur compact)'), hooks: modularHooks({ snap: sessionSnapshot, tab: 'modular:records' }) },
  { name: sample('会话右栏 · 草稿（紧凑选择器）', 'Panneau de session · Brouillon (sélecteur compact)'), hooks: modularHooks({ snap: sessionSnapshot, tab: 'modular:draft' }) },
  { name: sample('会话右栏 · 行内编辑', 'Panneau de session · Édition sur place'), hooks: editingHooks(false, sessionSnapshot) },
  { name: sample('会话右栏 · 空态', 'Panneau de session sans suivi'), hooks: deskHooks({ snap: emptySnapshot }) },
]
const sessionShown = ONLY_NAME ? sessionScenarios.filter((s) => matchesOnly(s.name)) : sessionScenarios

// Jetons de repli : **ils doivent porter les vrais noms** (l’ancienne version écrivait ici --dsw-alias-border-default / success-500 / accent-primary,
// des noms inexistants sur l’hôte, si bien que l’aperçu donnait l’illusion d’un rendu « sans couleur »). Deux jeux, clair et sombre, pour voir la mise en page hors ligne.
const LIGHT = `--dsw-alias-label-primary:#1f2328;-webkit-...`
const lightTokens = `
  --dsw-alias-label-primary:#1f2328; --dsw-alias-label-primary-foreground:#ffffff;
  --dsw-alias-label-secondary:#59636e; --dsw-alias-label-tertiary:#6e7781;
  --dsw-alias-label-caption:#818b98; --dsw-alias-label-dimmed:#a8b1bb;
  --dsw-alias-bg-base:#ffffff; --dsw-alias-bg-layer-1:#ffffff; --dsw-alias-bg-layer-2:#f6f8fa;
  --dsw-alias-bg-layer-3:#eef1f4; --dsw-alias-bg-module-platform:#f6f8fa; --dsw-alias-bg-mask-1:rgba(31,35,40,.35);
  --dsw-alias-border-l2:#e6eaef; --dsw-alias-border-l3:#d8dee4; --dsw-alias-border-l4:#c6cdd5;
  --dsw-alias-brand-primary:#0969da; --dsw-alias-link:#0969da;
  --dsw-alias-state-success-primary:#1a7f37; --dsw-alias-state-warn-primary:#9a6700;
  --dsw-alias-state-error-primary:#cf222e; --dsw-alias-state-business-primary:#0969da;
  --dsw-alias-state-idle-primary:#8c959f;
  --dsw-alias-button-primary-fill:#1f883d; --dsw-alias-button-primary-hover:#1a7f37;
  --dsw-alias-button-ghost-active-fill:#eef1f4; --dsw-alias-button-ghost-active-border:#d8dee4;
  --dsw-alias-interactive-bg-hover:#f3f4f6; --dsw-alias-interactive-bg-active:#eceff2;
  --dsw-alias-toast-bg:#24292f; --dsw-alias-tooltip-bg:#24292f;
  --dsw-elevation-soft:0 1px 3px rgba(31,35,40,.08); --dsw-elevation-prominent:0 8px 24px rgba(31,35,40,.14);
  --dsw-shadow-lv3:0 8px 24px rgba(31,35,40,.14); --dsw-static-neutral-bluish-00:#ffffff;
`
const darkTokens = `
  --dsw-alias-label-primary:#e6edf3; --dsw-alias-label-primary-foreground:#0d1117;
  --dsw-alias-label-secondary:#a9b4bf; --dsw-alias-label-tertiary:#8b949e;
  --dsw-alias-label-caption:#7d8590; --dsw-alias-label-dimmed:#6e7681;
  --dsw-alias-bg-base:#0d1117; --dsw-alias-bg-layer-1:#141a21; --dsw-alias-bg-layer-2:#161b22;
  --dsw-alias-bg-layer-3:#1c232c; --dsw-alias-bg-module-platform:#161b22; --dsw-alias-bg-mask-1:rgba(1,4,9,.6);
  --dsw-alias-border-l2:#21262d; --dsw-alias-border-l3:#30363d; --dsw-alias-border-l4:#3d444d;
  --dsw-alias-brand-primary:#4493f8; --dsw-alias-link:#4493f8;
  --dsw-alias-state-success-primary:#3fb950; --dsw-alias-state-warn-primary:#d29922;
  --dsw-alias-state-error-primary:#f85149; --dsw-alias-state-business-primary:#4493f8;
  --dsw-alias-state-idle-primary:#6e7681;
  --dsw-alias-button-primary-fill:#238636; --dsw-alias-button-primary-hover:#2ea043;
  --dsw-alias-button-ghost-active-fill:#21262d; --dsw-alias-button-ghost-active-border:#30363d;
  --dsw-alias-interactive-bg-hover:#1c2128; --dsw-alias-interactive-bg-active:#22272e;
  --dsw-alias-toast-bg:#30363d; --dsw-alias-tooltip-bg:#30363d;
  --dsw-elevation-soft:0 1px 3px rgba(1,4,9,.4); --dsw-elevation-prominent:0 8px 24px rgba(1,4,9,.6);
  --dsw-shadow-lv3:0 8px 24px rgba(1,4,9,.6); --dsw-static-neutral-bluish-00:#ffffff;
`

// 两套主题各出一份：左边浅色、右边深色，方便一眼看出「只在某个主题下才错」的地方。
const sectionsForTheme = shown.map((scenario) => {
  hookQueue = scenario.hooks
  hookIndex = 0
  const tree = Desk({})
  return '<h2 class="preview-title">' + scenario.name + '</h2>' + '<div class="preview-frame">' + render(tree) + '</div>'
}).join('')

const sessionSectionsForTheme = sessionShown.map((scenario) => {
  hookQueue = scenario.hooks
  hookIndex = 0
  const tree = SessionDesk({ sessionId: 's1' })
  // #129 : le volet de session est un cadre à part — il reprend sa largeur réelle
  // (520 px en bureau, 350 px en mode étroit, d'après le banc de session du dépôt)
  // pour que ses sélecteurs CSS dédiés s'appliquent enfin dans l'aperçu.
  return '<h2 class="preview-title">' + scenario.name + '</h2>' + '<div class="preview-frame preview-frame--session">' + render(tree) + '</div>'
}).join('')

const headerSection = (() => {
  hookQueue = [null, false]
  hookIndex = 0
  const tree = HeaderUtility({ sessionId: 's1' })
  return sample('<h2 class="preview-title">会话头部入口</h2><div class="preview-frame">', '<h2 class="preview-title">En-tête de session</h2><div class="preview-frame">') + render(tree) + '</div>'
})()

const orbitSection = (() => {
  hookQueue = [orbitWatchers, true, { x: 200, y: 400 }]
  hookIndex = 0
  const tree = Orbit()
  return sample('<h2 class="preview-title">卫星环弹层（点开状态栏圆环后的样子）</h2>', '<h2 class="preview-title">Fenêtre Orbit ouverte depuis la barre d’état</h2>')
    + '<div class="preview-popover">' + render(tree) + sample('<div class="preview-mask">宿主里弹层浮在这层内容之上</div></div>', '<div class="preview-mask">Dans DSH, la fenêtre flotte au-dessus de ce contenu.</div></div>')
})()

const ONLY_POPOVER = process.argv.includes('--popover')
const outArg = process.argv.slice(2).find((a) => !a.startsWith('--') && a.endsWith('.html')) || OUT

const themePopover = (label, tokens) => '<section>'
  + '<h1 class="theme-name">' + label + '</h1>'
  + '<div class="themed" style="' + tokens.split(String.fromCharCode(10)).join(' ') + '">'
  + orbitSection
  + '</div></section>'

const themeBlock = (label, tokens) => '<section>'
  + '<h1 class="theme-name">' + label + '</h1>'
  + '<div class="themed" style="' + tokens.split(String.fromCharCode(10)).join(' ') + '">'
  + (ONLY_NAME ? '' : orbitSection)
  + headerSection
  + sample('<h2 class="preview-title">左侧全局中枢</h2>', '<h2 class="preview-title">Vue globale</h2>') + sectionsForTheme
  + sessionSectionsForTheme
  + '</div></section>'



const html = sample('<!doctype html><meta charset="utf-8"><title>主理鱼面板预览（浅色 / 深色）</title>', '<!doctype html><html lang="fr"><meta charset="utf-8"><title>Aperçu du panneau SuperAgent en thèmes clair et sombre</title>')
  + '<style>'
  + 'body{font:14px/1.45 -apple-system,"Segoe UI",system-ui,sans-serif;background:#eef1f4;margin:0;padding:24px;color:#1f2328}'
  + '.theme-name{font-size:18px;margin:28px 0 4px}'
  + '.preview-title{margin:20px 0 8px;font-size:15px;opacity:.7;color:inherit}'
  + (process.argv.includes('--mobile') ? '.preview-frame{width:600px !important}' : '')
  + '.preview-frame{width:900px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l3);'
  + 'border-radius:12px;min-height:120px;max-height:820px;overflow:auto;color:var(--dsw-alias-label-primary)}'
  // #129 : largeur réelle du volet de session — 520 px en bureau (banc de session : minmax(0,520px)) ;
  // en mode étroit le banc passe à 50vw, soit 350 px à 700 px de viewport. La règle sans !important
  // suit .preview-frame ; la règle mobile suit la règle 600px !important et gagne à l'ordre source.
  + '.preview-frame--session{width:520px}'
  + (process.argv.includes('--mobile') ? '.preview-frame--session{width:350px !important}' : '')
  // Issue 145 : --width=N impose la largeur de tous les cadres (captures statiques).
  + (FRAME_WIDTH ? '.preview-frame{width:' + FRAME_WIDTH + 'px !important}' : '')
  // Captures de formulaires longs : le cadre a max-height:820px + overflow:auto (comme le
  // volet réel) — --frame-tall lève cette limite pour qu'une capture statique montre
  // l'intégralité du formulaire (sinon le contrôle concerné reste sous le repli).
  + (process.argv.includes('--frame-tall') ? '.preview-frame{max-height:none!important}' : '')
  + '.dt-page{height:auto!important;max-height:none!important}'
  + '.preview-popover svg{width:20px;height:20px;display:block}'
  + '.preview-popover button{height:20px}'
  + (process.argv.includes('--mobile') ? '.preview-popover{width:360px !important;padding:12px !important}' : '')
  + '.preview-popover .sa-dock-row{background:var(--dsw-alias-bg-layer-2)}'
  + '.preview-popover .sa-dock-row + .sa-dock-row{border-top:0.5px solid var(--dsw-alias-border-l2)}'
  + '.preview-mask{position:absolute;inset:0;background:rgba(128,128,128,.35);border-radius:12px;display:flex;align-items:center;justify-content:center;color:#fff;font:12px system-ui}'
  + '.preview-popover{position:relative;width:400px;margin:8px 0 4px;padding:24px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l3);border-radius:12px}'
  + '.preview-popover .sa-dock-panel{position:static!important;left:auto!important;bottom:auto!important;width:368px!important}'
  + DOCK_CSS
  + PORTED_CSS
  + '* { outline: 0; }'
  + (process.argv.includes('--outline') ? '.dt-page > * { outline: 1px dashed #f0f !important; }' : '')
  + '</style>'
  + (process.argv.includes('--measure') ? '<script>window.addEventListener("load", function () { var body = document.querySelectorAll(".dt-ticket-body")[0]; var rows = []; rows.push("body h" + Math.round(body.getBoundingClientRect().height)); Array.prototype.forEach.call(body.children, function (el) { var r = el.getBoundingClientRect(); rows.push((el.className.split(" ")[0] || el.tagName) + " h" + Math.round(r.height) + " " + (el.textContent || "").slice(0, 14)); }); var pre = document.createElement("pre"); pre.id = "measure"; pre.textContent = rows.join(" | "); document.body.insertBefore(pre, document.body.firstChild); });</script>' : '')
  + sample('<div style="font:13px/1.5 system-ui;opacity:.75">主理鱼最终导航静态预览（无旧 conversation.view 中栏）—— 真实 client.js 渲染的 DOM + 移植的官方 CSS。', '<div style="font:13px/1.5 system-ui;opacity:.75">Aperçu de la navigation du plugin, généré avec le DOM de client.js et les styles de DSH. ')
  + sample('仅保留左侧全局中枢、会话右栏、头部入口与 Dock/Orbit；兜底色值只是近似（真机以宿主注入的 --dsw-alias-* 为准）。</div>', 'La vue globale, le panneau de session, l’en-tête et le Dock/Orbit utilisent ici des couleurs de démonstration. DSH fournit les couleurs exactes dans --dsw-alias-*.</div>')
  + (ONLY_POPOVER
    ? (process.argv.includes('--dark') ? themePopover(sample('深色主题', 'Thème sombre'), darkTokens) : themePopover(sample('浅色主题', 'Thème clair'), lightTokens) + themePopover(sample('深色主题', 'Thème sombre'), darkTokens))
    : (process.argv.includes('--dark') ? themeBlock(sample('深色主题', 'Thème sombre'), darkTokens) : themeBlock(sample('浅色主题', 'Thème clair'), lightTokens) + themeBlock(sample('深色主题', 'Thème sombre'), darkTokens)))

// #129 : chaque cadre reçoit un identifiant distinct (preview-frame-N), attribué dans l'ordre
// du document — les deux thèmes partagent le même fichier, les identifiants restent donc uniques.
// Les outils de mesure ciblent ainsi un cadre précis sans deviner sa position.
let frameSerial = 0
const identifiedHtml = html.replace(/<div class="preview-frame/g, () => '<div id="preview-frame-' + (++frameSerial) + '" class="preview-frame')

writeFileSync(outArg, identifiedHtml)
console.log(sample('已写出：', 'Fichier généré : ') + outArg)
console.log(sample('字节：', 'Taille en octets : ') + Buffer.byteLength(identifiedHtml))
