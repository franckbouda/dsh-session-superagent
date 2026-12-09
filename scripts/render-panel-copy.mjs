// 面板文案快照：把四个 tab 上「客户会读到的字」导出成一份文档。
//
// 为什么：唤醒消息已经有文案快照（docs/exemple-reveil.fr.md），但**面板上那几十条提示**
// 一直是"改了也没人看见"。这里用与测试相同的渲染桩，把可见文字抽出来。
//
// 用法：
//   node scripts/render-panel-copy.mjs           # 打印
//   node scripts/render-panel-copy.mjs --write   # 写入 docs/textes-interface.fr.md
//   node scripts/render-panel-copy.mjs --check   # 与文件比对
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deskForm, deskQueue, loadClient, walk, watcher } from '../test/fixtures/panel-harness.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const snap = {
  loading: false,
  error: null,
  body: {
    sessionGoal: null,
    sessionTitle: '会话 x',
    credentials: {},
    sessionUsage: { used: 3, cap: 12, capped: 1, suggest: 18 },
    watchers: [
      watcher('acme/widgets', {
        id: 'acme/widgets#s1',
        // 2026-11-04 修：原先这里钉死 '2026-11-02T09:55:00.000Z'，而 client.js 把它渲染成「N 小时前」
        // ⇒ 快照每过一小时就漂一格，`--check` 在 CI 上周期性变红（17:25 那次就是 47→48 导致的）。
        // 改成「相对生成时刻固定 47 小时前」：输出恒定，快照不再随真实时间腐烂。
        lastWake: new Date(Date.now() - 47 * 3600 * 1000).toISOString(),
        deferReason: 'cap-session',
        lastDeferred: '这条会话一小时内已被唤醒 12 次',
        silentWakes: 2,
        daily: { days: 3, total: 9, avg: 3, today: 4 },
        busy: true,
        repoAccess: { push: false, archived: false, hasIssues: true },
        lastError: 'GitHub API 请求: EOF',
      }),
    ],
  },
}


const tabs = [
  ['overview', '总览', 'Vue d’ensemble'],
  ['judge', '判定', 'Décisions'],
  ['trigger', '触发', 'Déclencheurs'],
  ['settings', '设置', 'Réglages'],
]

function renderSnapshot(locale) {
  const french = locale === 'fr'
  const { registrations, render, context } = loadClient()
  const desk = registrations.find((entry) => entry.opts.name === 'main' && entry.opts.key === 'session-superagent')
  // Examples come from the simulated host, just like titles and notes entered by users.
  const body = french ? {
    ...snap.body, locale, sessionTitle: 'Session de maintenance', defaultAckLabels: { github: 'traité' },
    watchers: snap.body.watchers.map((item) => ({
      ...item, title: 'Maintenance des composants', ackLabel: 'traité',
      lastDeferred: 'Cette session a déjà reçu 12 réveils en une heure.',
      lastError: 'Requête API GitHub : EOF',
    })),
  } : snap.body
  if (french) {
    context.get('sessions').list.getSnapshot = () => ({
      phase: 'ready', byId: { s1: { title: 'Session de maintenance' }, 'session-a': { title: 'Session A' } },
    })
  }
  const lines = french
    ? ['# Textes du panneau', '', 'Cette référence est générée par `scripts/render-panel-copy.mjs` à partir du panneau français et de données de démonstration.', '']
    : ['# 面板文案（由 `scripts/render-panel-copy.mjs` 生成，不要手改）', '',
      '四个 tab 上客户能读到的文字。改文案会让 `--check` 变红 —— **改动必须是有意的**。', '']

  function section(heading, tab, data, kinds) {
    const unique = new Set()
    for (const kind of kinds) {
      const fixture = { loading: false, error: null, body: data }
      const queue = deskQueue(fixture, null, {}, tab)
      queue[3] = { ...deskForm, watchKind: kind }
      if (french) queue[23] = 'SuperAgent'
      for (const node of walk(render(desk, queue))) {
        if (node.type === '#text' && node.text.trim()) unique.add(node.text.trim())
      }
    }
    lines.push('## ' + heading, '', french ? unique.size + ' libellés.' : '`' + unique.size + '` 条文字：', '')
    for (const item of unique) lines.push('- ' + item.replace(/\n/g, ' '))
    lines.push('')
  }

  for (const [tab, zh, fr] of tabs) {
    section(french ? fr : zh + '（' + tab + '）', tab, body, tab === 'trigger' ? ['issue', 'pr'] : ['issue'])
  }
  section(french ? 'Premier démarrage' : '首次使用（空态 · 总览）', 'overview',
    { locale, sessionGoal: null, sessionTitle: null, credentials: {}, sessionUsage: null, watchers: [] }, ['issue'])
  // Preserve the byte-for-byte reference of the original Chinese snapshot.
  if (!french) lines.push('')
  return lines.join('\n')
}

const mode = process.argv.find((arg) => arg === '--check' || arg === '--write')
const selected = process.argv.find((arg) => arg.startsWith('--locale='))?.slice('--locale='.length)
const limitFlag = process.argv.indexOf('--limit')
const maxLong = limitFlag > 0 ? Number(process.argv[limitFlag + 1]) : 3
const locales = mode ? ['zh', 'fr'] : [selected || 'zh']
for (const locale of locales) {
  if (locale !== 'zh' && locale !== 'fr') throw new Error('Unsupported snapshot locale: ' + locale)
  const name = locale === 'fr' ? 'docs/textes-interface.fr.md' : 'test/fixtures/panel-copy.zh.txt'
  const target = join(root, name)
  const body = renderSnapshot(locale)
  if (mode === '--write') {
    writeFileSync(target, body)
    console.log('Wrote ' + name)
  } else if (mode === '--check') {
    const items = body.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2))
    const longOnes = items.filter((item) => [...item].length > 80)
    if (locale === 'zh' && longOnes.length > maxLong) {
      console.error('FAIL ' + longOnes.length + ' Chinese strings exceed 80 characters (maximum ' + maxLong + ')')
      process.exitCode = 1
    }
    if (!existsSync(target) || readFileSync(target, 'utf8') !== body) {
      console.error('FAIL ' + name + ' differs. Run node scripts/render-panel-copy.mjs --write and review the diff.')
      process.exitCode = 1
    } else {
      console.log('PASS ' + name + ' (' + items.length + ' visible strings)')
    }
  } else {
    console.log(body)
  }
}
