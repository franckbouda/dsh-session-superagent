// 首次使用演练（不需要宿主、不需要 gh）：把「添加一条守 → 轮询 → 唤醒消息长什么样」
// 用真实的纯函数完整跑一遍，并把结果打印出来。
//
// 为什么要有它：
//   1. 客户/同事不必先装 DSH 才能看到产品实际产出；
//   2. 我每次改文案时，这是第一道自查 —— 改完跑一遍，读一遍客户会读到什么；
//   3. 它只依赖 lib/watch.js 的纯函数，所以在 CI 里也能跑。
//
// 用法：node scripts/first-run.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverCopy } from '../lib/server-copy.js'
import { classifyGhError } from '../lib/gh-format.js'
import {
  accessNote,
  batchFresh,
  decideWake,
  formatWatchText,
  hasAckLabel,
  normalizeFilters,
  pickSuggestion,
  repoBadges,
  repoStructureNote,
  summarizeByRepo,
} from '../lib/watch.js'
import { partitionItems } from '../test/fixtures/legacy-watermark.mjs'

const REPO = 'acme/widgets'
const NOW = Date.UTC(2026, 10, 2, 10, 0, 0)
const iso = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString()

function renderExample(locale) {
  const tr = (zh, fr) => locale === 'fr' ? fr : zh
  const copy = serverCopy(locale)
  const brandName = tr(undefined, 'SuperAgent')
  const items = [
    {
      number: 42, title: tr('登录页在 Safari 上白屏', "Écran blanc à la connexion avec Safari"), state: 'open', html_url: 'https://github.com/' + REPO + '/issues/42',
      user: { login: 'customer-a' }, labels: [{ name: 'bug' }], assignees: [], comments: 3,
      updated_at: iso(12), body: tr('复现步骤：1) 打开 Safari 2) 点登录', "Ouvrir Safari, puis cliquer sur Connexion."),
    },
    {
      number: 43, title: tr('希望支持导出 CSV', "Ajouter un export CSV"), state: 'open', html_url: 'https://github.com/' + REPO + '/issues/43',
      user: { login: 'customer-b' }, labels: [{ name: 'enhancement' }], assignees: [], comments: 0,
      updated_at: iso(40), body: tr('我们每周要导一次报表', "Nous exportons un rapport chaque semaine."),
    },
    {
      number: 77, title: tr('修复表头错位', "Corriger l’alignement de l’en-tête du tableau"), state: 'open', html_url: 'https://github.com/' + REPO + '/pull/77',
      user: { login: 'contributor' }, labels: [], assignees: [], comments: 1,
      updated_at: iso(90), body: tr('这个 PR 修了表头', "Cette PR corrige l’en-tête du tableau."), pull_request: { url: 'x' },
    },
  ]

  const watcher = { id: REPO + '#session-demo', repo: REPO, sessionId: 'session-demo', seen: {}, lastReported: {}, wakeTimes: [] }
  const out = []
  const say = (line = '') => out.push(line)

  say(tr('===== 1. 轮询：从 3 条动态里挑出该唤醒的 =====', "===== 1. Repérer les nouveautés sur le dépôt ====="))
  const { fresh, absorbed } = partitionItems(items, watcher, { now: NOW, cooldownMs: 180_000 })
  say(tr('仓库里最近有 ', "Éléments modifiés sur le dépôt : ") + items.length + tr(' 条动态；其中 ', " ; nouveaux : ") + fresh.length + tr(' 条是「新」的，', " ; dans le délai de répétition : ") + absorbed.length + tr(' 条被冷却期吸收（是我自己刚操作过的）', "."))

  say('')
  say(tr('===== 2. 一次只叫醒 N 条 =====', "===== 2. Limiter le nombre d’éléments par réveil ====="))
  const listed = batchFresh(fresh, 2)
  // 剩余要按编号取差集：batchFresh 会按优先级重排，切片会把已选中的算进剩余（产品里也修过）
  const listedNumbers = new Set(listed.map((item) => item.number))
  const rest = fresh.filter((item) => !listedNumbers.has(item.number))
  say(tr('批大小 2 → 这次唤醒带 ', "Pour un lot de deux, éléments retenus : ") + listed.length + tr(' 条，剩余 ', " ; reportés au prochain passage : ") + rest.length + tr(' 条下一轮再说', "."))
  say(tr('本轮选中：', "Sélection : ") + listed.map((item) => '#' + item.number + ' ' + item.title).join(' / '))

  say('')
  say(tr('===== 3. 唤醒消息（客户会读到的原文）=====', "===== 3. Message reçu dans la session ====="))
  const text = formatWatchText(REPO, listed, {
    // 必须用夹具里的固定 NOW，不能用真实时钟：否则「躺了 N 天」会随今天日期漂移，
    // 快照就变成「今天跑是这个结果、明天跑是另一个结果」的 flaky 门禁。
    now: NOW, locale, brandName,
    more: rest.length,
    restNumbers: rest.map((item) => item.number),
    goal: tr('让客户的问题当天有回应', "Répondre aux utilisateurs dans la journée."),
    access: accessNote({ repo: REPO, push: true }, locale),
    criteria: [
      tr('改了什么：文件清单 + 一句话为什么', "Indiquer les fichiers modifiés et le motif."),
      tr('怎么验证的：跑过的测试/命令 + 结果', "Préciser les tests exécutés et leurs résultats."),
      tr('回写到哪：在 issue 里留言 + watch_ack 打标签', "Commenter le ticket et appliquer l’étiquette avec watch_ack."),
    ],
    changedTotal: fresh.length,
    batchLimit: listed.length,
    skippedReasons: {},
  })
  say(text)

  say('')
  say(tr('===== 3b. 有跳过时的同一条消息 =====', "===== 3b. Motifs affichés lorsque certains éléments sont écartés ====="))
  // 这条分支以前从没被演练过：一直传空 skippedReasons，于是"累计冒充本轮"的 bug 藏了很久
  const skippedText = formatWatchText(REPO, listed, {
    now: NOW, locale, brandName,
    changedTotal: 7,
    batchLimit: listed.length,
    skippedReasons: { '已关闭': 2, '机器人': 1, '已 ack': 1 },
  })
  const skipLine = skippedText.split(String.fromCharCode(10)).find((line) => line.includes(tr('为什么是这几条', "Pourquoi ces éléments")))
  say(skipLine || tr('（没有为什么行——这是个 bug）', "Motifs absents du message, vérifier le rendu."))

  say('')
  say(tr('===== 4. 面板会看到什么 =====', "===== 4. État visible dans le panneau ====="))
  watcher.deferReason = null
  const groups = summarizeByRepo([{ ...watcher, enabled: true, lastWake: iso(5), silentWakes: 0 }])
  say(tr('按仓库：', "Par dépôt : ") + groups.map((g) => g.repo + tr('（', " (") + g.count + tr(' 条守）', " veille)")).join(tr('、', ", ")))
  say(tr('徽章：', "Badges : ") + (repoBadges({ repo: REPO, push: true, hasIssues: true }).map((b) => b.text).join(' / ') || tr('（无）', "aucun")))

  say('')
  say(tr('===== 5. 这些情况下产品会怎么说 =====', "===== 5. Messages sur les capacités du dépôt ====="))
  say(tr('· 仓库已归档：', "· Dépôt archivé — ") + repoStructureNote({ repo: REPO, archived: true }, copy))
  say(tr('· 关闭了 Issues：', "· Tickets désactivés — ") + repoStructureNote({ repo: REPO, hasIssues: false }, copy))
  say(tr('· 只有读权限：', "· Lecture seule — ") + accessNote({ repo: REPO, push: false }, locale))
  say(tr('· 仓库名联想（输入 acme/wid 时）: ', "· Suggestion pour acme/wid — ") + (pickSuggestion('acme/wid', ['acme/widgets', 'acme/gadgets']) || tr('（无）', "aucun")))
  say(tr('· 已打 ack 标签的条目会被跳过：', "· Élément déjà marqué comme traité, à ignorer — ") + hasAckLabel({ labels: [{ name: '主理鱼:已处理' }] }, '主理鱼:已处理'))

  say('')
  say(tr('===== 5b. 失败与不唤醒时长什么样（客户最常问：为什么没动静）=====', "===== 5b. Erreur de la forge ou session occupée ====="))
  const failures = [
    'Get "https://api.github.com/repos/a/b/issues?per_page=20": EOF',
    'HTTP 403: API rate limit exceeded for user ID 1',
    'HTTP 404: Not Found',
  ]
  for (const raw of failures) {
    const got = classifyGhError(raw, copy)
    say('· ' + raw.slice(0, 46) + '…')
    say('    kind=' + got.kind + tr('　面板显示：', " | Panneau : ") + got.short + tr('　建议：', " | Conseil : ") + (got.hint || tr('（不给建议）', "aucun")))
  }
  say('')
  say(tr('· 会话正忙（不在 idle）→ 不唤醒，记下原因：', "· Session occupée, réveil différé — ") + JSON.stringify(decideWake('running', undefined, copy)))
  say(tr('· 会话空闲 → 允许唤醒：', "· Session disponible, réveil autorisé — ") + JSON.stringify(decideWake('idle', undefined, copy)))
  say(tr('    面板上会显示「暂停唤醒：agent busy (running)」，下一轮空闲时自动补上。', "    Le panneau indique la raison du report. La veille reprend lorsque la session se libère."))
  say('')
  say(tr('===== 6. 过滤默认值 =====', "===== 6. Filtres par défaut ====="))
  const filters = normalizeFilters({})
  say(JSON.stringify(filters, null, 2))

  return out.join('\n') + '\n\n'
}

const args = process.argv.slice(2)
const mode = args.find((arg) => arg === '--check' || arg === '--write')
const selected = args.find((arg) => arg.startsWith('--locale='))?.slice(9)
if (selected && !['fr', 'zh'].includes(selected)) throw new Error('Choisissez --locale=fr ou --locale=zh.')
const locales = selected ? [selected] : mode ? ['zh', 'fr'] : ['zh']
for (const locale of locales) {
  const french = locale === 'fr'
  const name = french ? 'docs/exemple-reveil.fr.md' : 'test/fixtures/first-run.zh.txt'
  const target = join(dirname(fileURLToPath(import.meta.url)), '..', name)
  const title = french ? '# Exemple de réveil généré par SuperAgent' : '# 唤醒消息示例（由 scripts/first-run.mjs 生成，不要手改）'
  const rendered = renderExample(locale)
  const wanted = title + '\n\n```text\n' + rendered + '```\n'
  if (mode === '--write') {
    writeFileSync(target, wanted)
    console.log('OK ' + name)
  } else if (mode === '--check') {
    if (existsSync(target) && readFileSync(target, 'utf8') === wanted) {
      console.log('PASS ' + name)
    } else {
      console.error('FAIL ' + name + ' — node scripts/first-run.mjs --write')
      process.exitCode = 1
    }
  } else {
    console.log(rendered)
  }
}
