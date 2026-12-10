// Audit the distributable archive, including the French gate bundled in the plugin.
//
// 抽成独立脚本的原因：preflight 要它、注入验证也要它 ——
// 之前注入验证为了跑这一项得跑整套 preflight（多花 30 秒），
// 而"注入验证要快"是它能不能被经常跑的前提。
//
// 用法：node scripts/audit-pack.mjs
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireGate } from './gate-lock.mjs'
import { findBrokenLinks } from './pack-links.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// **先拿锁再跑 npm pack**：反过来的话，别人正在改 package.json 时读到的是半成品，
// 锁等再久也不会重跑 —— 于是假红（文件早还原了，检查还报缺文件）。审核 M1 实测过。
let releaseGate = () => {}
try {
  releaseGate = acquireGate('mutate', { timeoutMs: 180000 })
} catch (error) {
  // 只读检查不该因为「别人正在跑门禁」而变红：明确说跳过，并给出是谁占着
  if (error && error.code === 'GATE_BUSY') {
    // 审核 M6：以前 exit 0 → preflight 的 record(..., res.status === 0) 记成 PASS，
    // 「全部通过（N 项检查）」里含一项**根本没跑**的检查。独立退出码 3 = 跳过（不是通过）。
    console.log('SKIP npm pack 内容  另一个门禁正在跑（pid ' + (error.owner && error.owner.pid) + '），本次跳过')
    process.exit(3)
  }
  throw error
}
process.on('exit', () => { try { releaseGate() } catch { /* 尽力而为 */ } })

// Prefer pnpm for a pnpm node_modules layout. npm and recent pnpm report each
// file as a separate JSON path, preserving Unicode, whitespace and nested paths.
const packOptions = { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' }
const packArgs = ['pack', '--dry-run', '--json']
const hasPnpm = spawnSync('pnpm', ['--version'], packOptions).status === 0
let manager = hasPnpm ? 'pnpm' : 'npm'
let packed = spawnSync(manager, packArgs, packOptions)
if (hasPnpm && packed.status !== 0 && /(?:unknown|unexpected|unsupported).*(?:--json|["']json["'])/i.test(packed.stdout + packed.stderr)) {
  manager = 'npm'
  packed = spawnSync(manager, packArgs, packOptions)
}

const required = [
  'lib/index.js', 'lib/watch.js', 'lib/gh-format.js', 'lib/gitee.js', 'lib/redact.js', 'lib/body.js',
  'client.js', 'cordis.patch.yml', 'package.json', 'README.md', 'LICENSE',
  'CHANGELOG.md', 'bin/check.mjs', 'assets/icon-180.png', 'UPDATING.md', 'CHECKLIST.md',
  'MAINTENANCE.md', 'docs/README.fr.md', 'docs/contrat-json.fr.md',
  // #57 : garde anti-régression — la base de connaissances et le guide du design
  // système font partie du paquet ; les manquer = documentation cassée à l'installation.
  'docs/kb/README.md', 'docs/design-system.fr.md',
]

// The dependency runs inside the installed plugin. Its 11 distributable files
// are both required and the only permitted paths under any node_modules tree.
const bundledGate = new Set([
  'package.json', 'LICENSE', 'README.md', 'README.fr.md', 'bin/gate.mjs',
  'gates/default.json', 'lib/index.js', 'lib/config-lock.js', 'lib/display-fr.js',
  'lib/redact.js', 'lib/semantic.js',
].map((name) => 'node_modules/@mycf711/dsh-gate/' + name))

try {
  if (packed.status !== 0) throw new Error(manager + ' pack : ' + (packed.error?.message || packed.stderr.trim() || packed.stdout.trim()))
  const report = JSON.parse(packed.stdout)
  const entries = Array.isArray(report) && report.length === 1 ? report[0].files : report.files
  if (!Array.isArray(entries) || !entries.length || entries.some((entry) => typeof entry?.path !== 'string' || !entry.path)) {
    throw new Error('Liste de fichiers absente ou invalide dans la réponse de ' + manager + ' pack.')
  }
  const files = new Set(entries.map((entry) => entry.path))
  const missing = [...required, ...bundledGate].filter((name) => !files.has(name))
  const excluded = [...files].filter((name) => {
    if (name.split('/').includes('node_modules')) return !bundledGate.has(name)
    return /(?:^|\/)(?:test|tests|__tests__|fixtures|coverage|release|scripts)\//.test(name)
      || /\.tmp-|(?:^|\/)preview-panel\.html$|\.(?:test|spec)\.[cm]?[jt]sx?$|\.tgz$/.test(name)
  })
  if (excluded.length || missing.length) {
    throw new Error([
      excluded.length && 'fichiers interdits (' + excluded.length + ') : ' + excluded.slice(0, 5).join(', '),
      missing.length && 'fichiers manquants : ' + missing.join(', '),
    ].filter(Boolean).join(' / '))
  }
  // #57 : contrôle post-pack — les liens relatifs des guides packagés doivent
  // résoudre DANS l'arbre du tarball (pas du dépôt). Un lien vers un fichier non
  // packagé = lien mort à l'installation (sonde #57 : gates/default.json).
  const mdReports = [...files]
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({ path: name, text: readFileSync(join(ROOT, name), 'utf8') }))
  const brokenLinks = findBrokenLinks(mdReports, [...files])
  if (brokenLinks.length) {
    throw new Error('liens relatifs cassés (' + brokenLinks.length + ') : ' + brokenLinks.slice(0, 3).map((b) => b.file + ' → ' + b.target).join('; '))
  }
  console.log('PASS npm pack 内容  ' + files.size + ' 个文件')
} catch (error) {
  console.log('FAIL npm pack 内容  ' + error.message)
  process.exitCode = 1
}
