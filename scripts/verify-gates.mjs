// 门禁的"注入式验证"：故意制造一个错误，确认对应检查真的会红，然后还原。
//
// 为什么：门禁最怕**僵尸检查** —— 永远是绿的，看着很安心，其实早就不检查任何东西。
// 这里只用"安全可还原"的注入（临时文件 / 单处字符串），全部在 finally 里还原。
//
// 用法：node scripts/verify-gates.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
// Issue #62 : mécanique de sauvegarde/restauration extraite dans un module testable.
import { makeRecoverer } from './lib-gate-recover.mjs'
// Issue #61 : profil jetable pour l'injection d'import rompu (indépendance du profil installé).
import { withDisposableProfile, makeDisposableProfile, runProfileCheck, classifyProfileCheck } from './lib-profile-inject-check.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const coverage = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'gate-coverage.json'), 'utf8'))
const preflightSrc = readFileSync(join(root, 'scripts', 'preflight.mjs'), 'utf8')
const allChecks = [...new Set([...preflightSrc.matchAll(/record\('([^']+)'/g)].map((m) => m[1]))]
// 计时：注入验证最怕"某一项突然变慢"，没有耗时就看不出是谁
const timings = []
const run = (args) => {
  const started = Date.now()
  try {
    const out = execFileSync('node', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    timings.push({ args: args.join(' '), ms: Date.now() - started })
    return { code: 0, out }
  } catch (error) {
    timings.push({ args: args.join(' '), ms: Date.now() - started })
    return { code: error.status ?? 1, out: String(error.stdout || '') + String(error.stderr || '') }
  }
}

// 审核 T18 M3：以前每个用例都是「内存里存 original → writeFileSync 注入 → finally 还原」。
// 进程被 kill -9 时 finally **不跑**，文件永久留在注入状态（实测留下过 client.js / render-preview.mjs / zz-injected-claim.md）。
// 现在：开工先把这些文件的**原始内容**落盘；每次用例结束后由 finally 还原，进程被强杀则下次启动还原。
// 判据是 fail-closed：只有「当前内容 = 当时注入的」才还原，对不上就报错让人看一眼。
const RECOVER_DIR = join(root, '.gate-recover-verify')
const RECOVER_MANIFEST = join(RECOVER_DIR, 'manifest.json')
const recover = makeRecoverer({ root, recoverDir: RECOVER_DIR })
const WATCHED = [
  "README.md",
  "README.zh.md",
  "client.js",
  "package.json",
  "lib/gh-format.js",
  "lib/index.js",
  "lib/redact.js",
  "lib/watch.js",
  "scripts/preflight.mjs",
  "scripts/render-preview.mjs",
  "test/fixtures/contract-stability.json",
  "test/fixtures/gate-coverage.json",
  "docs/kb/zz-injected-claim.md",
  "docs/zz-injected-link.md",
  "docs/zz-injected-tool.md",
  "test/zz-injected-tmp.test.mjs"
]

// Issue #62 : snapshot/persist/restoreAll vivent dans scripts/lib-gate-recover.mjs
// (mkdirSync importé, échecs signalés, empreintes `injected` tracées, conflits explicites).

// 上次被强杀的残留先还原（#62 : conflit explicite, jamais d'écrasement silencieux）
if (existsSync(RECOVER_MANIFEST)) {
  try {
    const prev = JSON.parse(readFileSync(RECOVER_MANIFEST, "utf8"))
    const res = recover.restoreAll(prev.files, { force: process.env.SUPERAGENT_GATE_FORCE_RECOVER === "1" })
    if (res.conflicted.length > 0) {
      console.error("FAIL 上一次门禁被强杀，但这些文件在那之后**又被改过**（不敢覆盖）：")
      for (const rel of res.conflicted) console.error("  " + rel)
      console.error("  确认要还原请设 SUPERAGENT_GATE_FORCE_RECOVER=1 重跑")
      process.exit(1)
    }
    if (res.restored > 0) console.log("（上一次门禁被强杀，已还原 " + res.restored + " 个文件）")
  } catch (error) {
    if (error && error.code === "ENOENT") { /* 没有残留 */ } else { throw error }
  }
}

const GATE_SNAPSHOT = recover.snapshot(WATCHED)
recover.persist(GATE_SNAPSHOT)
process.on("exit", () => { try { recover.restoreAll(GATE_SNAPSHOT, { force: true }) } catch { /* 尽力而为 */ } })

const results = []
const record = (name, detected, detail) => {
  results.push({ name, detected, detail })
  console.log((detected ? 'PASS ' : 'FAIL ') + name + (detail ? '　' + detail : ''))
}

// ① README 单测数：把数字改错，preflight 的对应项必须红
{
  const cases = [['README.md', /\d+(?=\s+tests unitaires)/], ['README.zh.md', /\d+(?=\s*项单测)/]]
  const caught = cases.map(([name, pattern]) => {
    const path = join(root, name)
    const original = readFileSync(path, 'utf8')
    try {
      const expected = original.match(pattern)?.[0]
      if (!expected) return false
      const broken = original.replace(pattern, '9999')
      writeFileSync(path, broken)
      recover.markInjected(GATE_SNAPSHOT, name, broken)
      const res = run(['scripts/audit-readme-tests.mjs', expected])
      return res.code !== 0 && res.out.includes('FAIL README 单测数  ' + name + ' : 9999')
    } finally {
      writeFileSync(path, original)
    }
  })
  record('README 单测数（注入错数字）', caught.every(Boolean), 'README.md / README.zh.md')
}

// ② 知识库有据：临时写一条 ✅ 到不存在的版本，检查必须红
{
  const path = join(root, 'docs', 'kb', 'zz-injected-claim.md')
  try {
    writeFileSync(path, '# 注入测试\n\n## 是否已落地\n✅ 9.9.9\n')
    const res = run(['scripts/audit-kb-claims.mjs'])
    record('知识库有据（注入假版本）', res.code !== 0 && /9\.9\.9/.test(res.out))
  } finally {
    if (existsSync(path)) unlinkSync(path)
  }
}

// ③ 文档链接：临时写一个断链，check-docs 必须红
{
  const path = join(root, 'docs', 'zz-injected-link.md')
  try {
    writeFileSync(path, '# 注入测试\n\n见 [不存在的文档](nope-not-here.md)。\n')
    const res = run(['scripts/check-docs.mjs'])
    record('文档链接（注入断链）', res.code !== 0 && /nope-not-here\.md/.test(res.out))
  } finally {
    if (existsSync(path)) unlinkSync(path)
  }
}

// ④ 面板文案快照：改一个字符串，--check 必须红
{
  const path = join(root, 'client.js')
  const original = readFileSync(path, 'utf8')
  try {
    // 注入**可见文字**（children），不是 aria-label —— 快照只收可见文案，
    // 以前锚在第一个 '全部暂停' 上，恰好命中 aria-label，于是「改坏了也不红」（假绿）。
    const originalLabel = "}, uiText('全部暂停', 'Tout suspendre')) : null"
    const mutations = [
      ['面板文案.md', "}, uiText('全部暂停（注入）', 'Tout suspendre')) : null"],
      ['面板文案.fr.md', "}, uiText('全部暂停', 'Tout suspendre (mutation)')) : null"],
    ]
    const caught = mutations.map(([name, label]) => {
      const mutated = original.replace(originalLabel, label)
      if (mutated === original) return false
      writeFileSync(path, mutated)
      const res = run(['scripts/render-panel-copy.mjs', '--check'])
      return res.code !== 0 && res.out.includes('FAIL docs/' + name + ' differs')
    })
    record('面板文案快照（注入改字）', caught.every(Boolean))
  } finally {
    writeFileSync(path, original)
  }
}

// ⑤ 版本一致：把 CLIENT_VERSION 改掉，preflight 的「版本一致」必须红
{
  const path = join(root, 'client.js')
  const original = readFileSync(path, 'utf8')
  try {
    const mutated = original.replace(/const CLIENT_VERSION = '[^']+'/, "const CLIENT_VERSION = '0.0.1'")
    writeFileSync(path, mutated)
    // 只跑相关用例（跑整套 preflight 太慢，注入验证要快才能常跑）
    const res = run(['--test', 'test/meta.test.mjs'])
    record('版本一致（注入错版本）', res.code !== 0 && /CLIENT_VERSION/.test(res.out))
  } finally {
    writeFileSync(path, original)
  }
}

// ⑥ 路由面：改一条路由路径，preflight 的「路由面」必须红
{
  const path = join(root, 'lib', 'index.js')
  const original = readFileSync(path, 'utf8')
  try {
    const mutated = original.replace("path: '/session-superagent/trace'", "path: '/session-superagent/zzz'")
    writeFileSync(path, mutated)
    // 只跑路由面那一例（node --test 支持 --test-name-pattern），别让整文件 40 例陪跑
    const res = run(['--test', '--test-name-pattern=路由面收敛', 'test/routes.test.mjs'])
    record('路由面（注入改路径）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// 信息密度：往实际渲染的判定页注入七个区块 Both locales must report the breached limit.
{
  const path = join(root, 'client.js')
  const original = readFileSync(path, 'utf8')
  const anchor = '}, judge, timeline) : null,'
  const name = '信息密度（注入 7 个区块）'
  if (original.split(anchor).length !== 2) {
    record(name, false, 'Point d’injection du panneau Décisions introuvable ou ambigu.')
  } else {
    const sections = Array.from({ length: 7 }, (_, index) =>
      "h(Section, { key: 'density-" + index + "', title: uiText('密度标记', 'Balise de densité') })")
    const injected = original.replace(anchor, '}, judge, timeline, ' + sections.join(', ') + ') : null,')
    try {
      writeFileSync(path, injected)
      const res = run(['scripts/audit-density.mjs'])
      const failures = res.out.split('\n').filter((line) => line.startsWith('FAIL '))
      const caught = [['zh', '密度标记'], ['fr', 'Balise de densité']].every(([locale, marker]) =>
        failures.some((line) => line.startsWith('FAIL ' + locale + '/judge ') && line.includes(' > 6 : ') && line.includes(marker)))
      record(name, res.code !== 0 && caught, 'zh/judge + fr/judge')
    } finally {
      writeFileSync(path, original)
    }
  }
}

// ⑧ JSON 契约：往清单里加一个不存在的字段，render-contract --check 必须红
{
  const path = join(root, 'test', 'fixtures', 'contract-stability.json')
  const original = readFileSync(path, 'utf8')
  try {
    const data = JSON.parse(original)
    data.watch_status.root.zzzInjected = 'stable'
    writeFileSync(path, JSON.stringify(data, null, 2) + String.fromCharCode(10))
    const res = run(['scripts/render-contract.mjs', '--check'])
    record('JSON 契约（注入假字段）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// ⑨ 错误建议：把某条建议拉长到超限，audit-error-hints 必须红
{
  const path = join(root, 'lib', 'gh-format.js')
  const original = readFileSync(path, 'utf8')
  try {
    writeFileSync(path, original.replace('（找不到 gh 命令：确认已安装且在 PATH）',
      '（找不到 gh 命令：请先确认你已经安装了 GitHub CLI，再确认可执行文件所在目录已经加入 PATH 环境变量，必要时重新打开终端）'))
    const res = run(['scripts/audit-error-hints.mjs'])
    record('错误建议（注入超长建议）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// ⑩ 全库文档一致：临时文档里写一个不存在的工具名，audit-docs-all 必须红
{
  const path = join(root, 'docs', 'zz-injected-tool.md')
  try {
    writeFileSync(path, '# 注入测试' + String.fromCharCode(10) + String.fromCharCode(10) + '调用 `watch_nonexistent_tool` 即可。' + String.fromCharCode(10))
    const res = run(['scripts/audit-docs-all.mjs'])
    record('全库文档一致（注入假工具名）', res.code !== 0 && /watch_nonexistent_tool/.test(res.out))
  } finally {
    if (existsSync(path)) unlinkSync(path)
  }
}

// ⑪ 文案快照（唤醒消息）：改一个可见词，first-run --check 必须红
{
  const path = join(root, 'lib', 'watch.js')
  const original = readFileSync(path, 'utf8')
  try {
    writeFileSync(path, original.replace('【为什么是这几条】', '【注入测试标题】'))
    const res = run(['scripts/first-run.mjs', '--check'])
    record('文案快照（注入改标题）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// ⑫ 语法：临时把一行写成非法语法，preflight 的「语法」必须红
{
  const path = join(root, 'lib', 'redact.js')
  const original = readFileSync(path, 'utf8')
  try {
    writeFileSync(path, original + String.fromCharCode(10) + 'const broken = (' + String.fromCharCode(10))
    const res = run(['scripts/audit-syntax.mjs'])
    record('语法（注入非法语法）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// ⑬ profile 一致性：往 lib/index.js 加一条指向不存在文件的 import，--check 必须红
{
  const path = join(root, 'lib', 'index.js')
  const original = readFileSync(path, 'utf8')
  try {
    const broken = original + String.fromCharCode(10) + "import './zz-not-here.js'" + String.fromCharCode(10)
    writeFileSync(path, broken)
    recover.markInjected(GATE_SNAPSHOT, 'lib/index.js', broken)
    // #61 : profil JETABLE (DSH_HOME temporaire) — l'autocontrôle ne dépend plus d'un
    // profil installé, et le verdict distingue « import cassé » d'erreur de configuration.
    let verdict = 'config-error'
    let detail = 'profil jetable non construit'
    withDisposableProfile(root, (home) => {
      makeDisposableProfile({ root, home })
      const res = runProfileCheck({ root, home })
      verdict = classifyProfileCheck(res.code, res.out)
      detail = 'verdict=' + verdict + ' code=' + res.code
    })
    record('profile 一致性（注入断链 import）', verdict === 'broken-import', detail)
  } finally {
    writeFileSync(path, original)
  }
}

// ⑮ 单行长度：把消息里一句改成超长，audit-line-length 必须红
{
  const path = join(root, 'lib', 'watch.js')
  const original = readFileSync(path, 'utf8')
  try {
    const filler = '这是一句被故意拉长的注入文本'.repeat(20)
    const broken = original.replace('【完成标准】', '【完成标准】' + filler)
    writeFileSync(path, broken)
    recover.markInjected(GATE_SNAPSHOT, 'lib/watch.js', broken)
    const res = run(['scripts/audit-line-length.mjs'])
    record('单行长度（注入超长行）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// ⑯ UI 体检：把一处 token 改回写死颜色，ui-audit 必须红（0.9.69 修好指标后这条才成立）
{
  const path = join(root, 'client.js')
  const original = readFileSync(path, 'utf8')
  try {
    const broken = original.replace("badgeOn: { color: 'var(--dsw-alias-state-success-primary)' }", "badgeOn: { color: '#1a7f37' }")
    writeFileSync(path, broken)
    recover.markInjected(GATE_SNAPSHOT, 'client.js', broken)
    const res = run(['scripts/ui-audit.mjs'])
    record('UI 体检（注入写死颜色）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// ⑱ 临时目录收口：临时塞一个自己建临时目录的测试文件，preflight 必须红
{
  const path = join(root, 'test', 'zz-injected-tmp.test.mjs')
  try {
    writeFileSync(path, [
      "import test from 'node:test'",
      "import { mkdtempSync } from 'node:fs'",
      "import { tmpdir } from 'node:os'",
      "import { join } from 'node:path'",
      "test('x', () => { mkdtempSync(join(tmpdir(), 'zhuli-zz-')) })",
    ].join(String.fromCharCode(10)) + String.fromCharCode(10))
    const res = run(['scripts/audit-tmp-dirs.mjs'])
    record('临时目录收口（注入违规测试）', res.code !== 0)
  } finally {
    if (existsSync(path)) unlinkSync(path)
  }
}

// ⑰ npm pack : ensure that each fault is rejected for its own reason.
{
  const path = join(root, 'package.json')
  const original = readFileSync(path, 'utf8')
  const manifest = JSON.parse(original)
  const cases = [
    { overrides: { files: [...manifest.files, 'test'] }, reason: 'fichiers interdits', file: 'test/' },
    { overrides: { bundleDependencies: [] }, reason: 'fichiers manquants', file: 'node_modules/@mycf711/dsh-gate/lib/display-fr.js' },
    { overrides: { bundleDependencies: [...manifest.bundleDependencies, '@deepseek-ai/schemastery'] }, reason: 'fichiers interdits', file: 'node_modules/@deepseek-ai/' },
  ]
  try {
    const detected = cases.map(({ overrides, reason, file }) => {
      writeFileSync(path, JSON.stringify({ ...manifest, ...overrides }, null, 2) + '\n')
      const res = run(['scripts/audit-pack.mjs'])
      return res.code === 1 && res.out.includes(reason) && res.out.includes(file)
    })
    record('npm pack 内容（注入 test/、缺失翻译、额外依赖）', detected.every(Boolean), detected.map((ok) => ok ? 'PASS' : 'FAIL').join(' / '))
  } finally {
    writeFileSync(path, original)
  }
}

// ⑱ 双主题预览：把渲染器里的"浅色主题"标记改掉，检查必须红
{
  const path = join(root, 'scripts', 'render-preview.mjs')
  const original = readFileSync(path, 'utf8')
  try {
    // 必须替换**全部**出现：只换第一处的话，别处还留着原来的字，注入就注不进去（本轮真踩）
    writeFileSync(path, original.split('浅色主题').join('浅色（注入）'))
    const res = run(['scripts/audit-preview.mjs'])
    record('双主题预览可渲染（注入缺主题）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// ⑲ 验收清单：给 preflight 塞一条没有解释的 record，清单检查必须红
{
  const path = join(root, 'scripts', 'preflight.mjs')
  const original = readFileSync(path, 'utf8')
  try {
    writeFileSync(path, original + String.fromCharCode(10) + "record('注入的检查项', true, '没有解释')" + String.fromCharCode(10))
    const res = run(['scripts/render-acceptance.mjs', '--check'])
    record('验收清单（注入无解释检查）', res.code !== 0 && /注入的检查项/.test(res.out))
  } finally {
    writeFileSync(path, original)
  }
}

// 路由面：改一条路由路径，audit-routes 必须红
{
  const path = join(root, 'lib', 'index.js')
  const original = readFileSync(path, 'utf8')
  try {
    writeFileSync(path, original.replace("path: '/session-superagent/trace'", "path: '/session-superagent/zz-injected'"))
    const res = run(['scripts/audit-routes.mjs'])
    record('路由面（16 条）（注入改路径）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// 离线挂载冒烟：让 apply 直接抛错，smoke-mount 必须红
{
  const path = join(root, 'lib', 'index.js')
  const original = readFileSync(path, 'utf8')
  try {
    const injected = original.replace(/export function apply\(ctx[^)]*\) \{/, (signature) => signature + String.fromCharCode(10) + "  throw new Error('注入的挂载失败')")
    if (injected === original) throw new Error('apply 签名已变化，反向注入没有落点')
    writeFileSync(path, injected)
    const res = run(['scripts/smoke-mount.mjs', '--json'])
    record('离线挂载冒烟（注入 apply 抛错）', res.code !== 0)
  } finally {
    writeFileSync(path, original)
  }
}

// 最慢的 5 项（帮下一轮决定该优化谁）
{
  const slowest = timings.slice().sort((a, b) => b.ms - a.ms).slice(0, 5)
  console.log('---')
  console.log('最慢的注入：' + slowest.map((item) => item.ms + 'ms ' + item.args.split(' ').pop()).join(' / '))
}

// 覆盖率报告：明确列出"还没被注入验证过"的检查，别让人以为全验过了
const covered = new Set(coverage.covered)
const exempt = coverage.exempt || {}
const notCovered = allChecks.filter((name) => !covered.has(name) && !exempt[name])
console.log('---')
console.log('注入覆盖：' + (allChecks.length - notCovered.length) + '/' + allChecks.length + ' 项检查有注入验证')
const exemptNames = allChecks.filter((name) => exempt[name])
console.log('豁免注入：' + exemptNames.length + ' 项（' + exemptNames.map((n) => n + '：' + exempt[n]).join('；') + '）')
if (notCovered.length > 0) console.log('仍可注入未做：' + notCovered.join('、'))
const suspect = Object.entries(coverage.suspect || {})
if (suspect.length > 0) {
  console.log('疑似失明（注入后指标没动，需人工查）：')
  for (const [name, why] of suspect) console.log('  ' + name + ' —— ' + why)
}

const failed = results.filter((item) => !item.detected)
console.log('---')
if (failed.length > 0) {
  console.log('FAIL ' + failed.length + '/' + results.length + ' 项注入没有被检测到 —— 这些是"僵尸检查"')
  process.exitCode = 1
} else {
  console.log('PASS ' + results.length + '/' + results.length + ' 项注入都被检测到（门禁是活的）')
}
