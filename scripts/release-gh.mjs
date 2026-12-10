#!/usr/bin/env node
/**
 * 把 CHANGELOG 里的版本同步成 git tag + GitHub Release。
 *
 * 为什么需要它：我们每轮 `npm publish` 都发了新版本，但 GitHub 的 Releases 面板
 * 一直停在 v0.8.11 —— 客户点「发布」看到的是三天前的版本，等于假装没在更新。
 *
 * 用法：
 *   node scripts/release-gh.mjs --latest      # 只处理 CHANGELOG 里最新那个版本（发版默认用这个）
 *   node scripts/release-gh.mjs               # 回填所有缺失的 tag + release（按批次慢慢来）
 *   node scripts/release-gh.mjs --tag-only    # 只补 tag
 *   node scripts/release-gh.mjs --dry-run     # 只打印将要做什么
 *
 * 约定（本仓库）：**Release 标题只写版本号**（`v0.9.168`），说明放正文。
 * 早年那批标题写成「v0.8.11 —— 官方 GUI 移植…」，已在 0.9.168 那次统一改成纯版本号。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Issue #70 : le script doit viser le FORK publié (tag / Release / npm du fork), pas
// l'amont. Override possible via SUPERAGENT_RELEASE_REPO pour les clones hors fork.
const REPO = process.env.SUPERAGENT_RELEASE_REPO || 'franckbouda/dsh-session-superagent'
const LF = String.fromCharCode(10)
const args = new Set(process.argv.slice(2))
const DRY = args.has('--dry-run')
const TAG_ONLY = args.has('--tag-only')
const LATEST_ONLY = args.has('--latest')
// --limit N：按 CHANGELOG 顺序只回填前 N 个（"之前的慢慢改"用这个，别一次造几百个 Release）
// --max-create N：最多新建 N 个 Release（已存在的不算）——回填时用这个，别让「跳过」吃掉额度
// #135 : une option de limite PRÉSENTE mais à la valeur absente, non numérique ou < 1 doit
// être REFUSÉE avant toute écriture — pas assimilée à « aucune limite » (`--limit abc`
// sélectionnait tout l'historique, --max-create abc la même convention). Omettre l'option
// (i < 0) reste « pas de limite ».
const MAX_CREATE = (() => {
  const i = process.argv.indexOf('--max-create')
  if (i < 0) return 0
  const raw = process.argv[i + 1]
  const n = Number(raw)
  if (raw === undefined || !Number.isFinite(n) || n < 1) {
    console.error('--max-create : entier ≥ 1 attendu (reçu : ' + JSON.stringify(raw === undefined ? '' : raw) + ') — arrêt avant toute écriture.')
    process.exit(2)
  }
  return Math.floor(n)
})()
const LIMIT = (() => {
  const i = process.argv.indexOf('--limit')
  if (i < 0) return 0
  const raw = process.argv[i + 1]
  const n = Number(raw)
  if (raw === undefined || !Number.isFinite(n) || n < 1) {
    console.error('--limit : entier ≥ 1 attendu (reçu : ' + JSON.stringify(raw === undefined ? '' : raw) + ') — arrêt avant toute écriture.')
    process.exit(2)
  }
  return Math.floor(n)
})()

const run = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8' })
const quiet = (cmd, argv) => {
  try { return run(cmd, argv) } catch (error) { return String(error.stdout || '') }
}

/** #23 : la release existe-t-elle maintenant ? Revérification après un refus de
 *  création — une course (un autre process/l'opérateur vient de la créer, ou refus
 *  422 « already exists ») doit rester idempotente (skipped), pas un échec. */
const releaseExists = (tag) => {
  try {
    const json = run('gh', ['release', 'view', tag, '--repo', REPO, '--json', 'tagName'])
    return Boolean(JSON.parse(json))
  } catch {
    return false
  }
}

/** CHANGELOG → [{ version, subtitle, body }]，最新在前。 */
function readChangelog() {
  const lines = readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/)
  const entries = []
  let current = null
  for (const line of lines) {
    const head = line.match(/^## \[(\d+\.\d+\.\d+)\](.*)$/)
    if (head) {
      if (current) entries.push(current)
      current = { version: head[1], subtitle: head[2].replace(/^\s*-\s*/, '').trim(), body: [] }
      continue
    }
    if (current && /^## /.test(line)) { entries.push(current); current = null; continue }
    if (current) current.body.push(line)
  }
  if (current) entries.push(current)
  return entries.map((e) => ({ ...e, body: e.body.join(LF).trim() }))
}

/** 版本 → 引入它的那个 commit（最早出现 `"version": "x"` 的提交）。 */
function commitFor(version) {
  const out = quiet('git', ['log', '--format=%H', '-S', `"version": "${version}"`, '--', 'package.json'])
  const list = out.trim().split(LF).filter(Boolean)
  return list[list.length - 1] || ''
}

// 审核 T22 B2：以前只看**本地** tag（`git tag -l`）—— 换一台机器或 clone 浅一点，
// 就会以为「没有 tag」，于是去重复建已经存在的 Release（或漏掉远端有、本地没有的）。
// #122 : « publié » = tag SUR LE DISTANT (T22 B2 préservé) ; un tag local absent du distant
// est poussé au lieu d'être skip à tort (reprise après push échoué).
const localTags = new Set(quiet('git', ['tag', '-l']).trim().split(LF).filter(Boolean))
const remoteTags = new Set()
try {
  const remote = quiet('git', ['ls-remote', '--tags', 'origin'])
  for (const line of remote.trim().split(LF)) {
    const name = String(line.split('refs/tags/')[1] || '').replace(/\^\{\}$/, '')
    if (name) remoteTags.add(name)
  }
} catch (error) {
  console.error('读不到远端 tag（离线？）：', String(error.message || error).split(LF)[0])
}
const existingReleases = new Set()
try {
  const json = run('gh', ['release', 'list', '--repo', REPO, '--limit', '400', '--json', 'tagName'])
  for (const r of JSON.parse(json)) existingReleases.add(r.tagName)
} catch (error) {
  console.error('读不到 release 列表（gh 没登录？）：', String(error.message || error).split(LF)[0])
  process.exit(1)
}

const entries = readChangelog()
const todo = LATEST_ONLY ? entries.slice(0, 1) : (LIMIT > 0 ? entries.slice(0, LIMIT) : entries)
  // --max-create 与 --limit 可以叠加：先按 CHANGELOG 顺序取窗口，再在里面建到 N 个为止
const createdTags = []
// 审核 T28 M3：推送失败的 tag 单独记账 —— 它们既不算「已存在」也不算「已创建」。
const failedTags = []
// #23 : les releases dont la création a réellement échoué (après revérification) —
// elles sortent en exit ≠ 0 au lieu d'un exit 0 trompeur.
const failedReleases = []
const createdReleases = []
const skipped = []
const noCommit = []

for (const entry of todo) {
  if (MAX_CREATE > 0 && createdReleases.length >= MAX_CREATE) break
  const tag = 'v' + entry.version

  // #122 : « publié » = tag SUR LE DISTANT. Un tag local seul nest pas publié — il faut le
  // pousser vers le distant (reprise après un premier push échoué, clone partiel).
  if (!remoteTags.has(tag)) {
    const sha = commitFor(entry.version)
    if (!sha) { noCommit.push(entry.version); continue }
    if (!DRY) {
      if (localTags.has(tag)) {
        // #122 : le tag existe déjà en LOCAL (reprise) — ne pas le recréer. Vérifier son
        // identité : sil pointe un autre commit que commitFor(version), divergence de cible
        // → la signaler et NE PAS pousser le mauvais commit.
        const localSha = quiet('git', ['rev-parse', '--verify', tag + '^{commit}']).trim()
        if (localSha && localSha !== sha) {
          console.error('divergence de cible : ' + tag + ' local ' + localSha.slice(0, 8) + ' ≠ commit attendu ' + sha.slice(0, 8) + ' — tag non poussé')
          failedTags.push(tag)
          continue
        }
      } else {
        run('git', ['tag', tag, sha])
      }
      // 只推新建的这一个：`git push --tags` 会把历史遗留 tag 一起推，
      // 远端已有同名不同 sha 的会整批 reject（v0.2.0 就这样挡过一次）。
      //
      // 审核 T28 M3：以前推送失败只打一行日志，然后**照样** remoteTags.add + createdTags.push ——
      // 报告里写「已创建」，而远端其实没有这个 tag，用户 checkout 会落到错版本。
      try { run('git', ['push', 'origin', tag]) } catch (error) {
        console.error('tag 推送失败', tag, String(error.stderr || '').slice(0, 200))
        failedTags.push(tag)
        continue // 不记账：既不算「已存在」，也不算「已创建」
      }
    }
    remoteTags.add(tag)
    createdTags.push(tag)
  }
  if (TAG_ONLY) continue
  if (existingReleases.has(tag)) { skipped.push(tag); continue }
  if (DRY) { createdReleases.push(tag); continue }

  // 临时目录用完即删：preflight 有一条「只建不删」的体检
  const dir = mkdtempSync(join(tmpdir(), 'rel-'))
  const file = join(dir, 'notes.md')
  const notes = (entry.subtitle ? entry.subtitle + LF + LF : '') + entry.body
  try {
    writeFileSync(file, notes, 'utf8')
    run('gh', ['release', 'create', tag, '--repo', REPO, '--title', tag, '--notes-file', file])
    createdReleases.push(tag)
  } catch (error) {
    // #23 : plus seulement journaliser — revérifier d'abord si la release existe
    // (course / 422 « already exists » → skipped, idempotence). Sinon : échec réel,
    //记账 dans failedReleases → exit ≠ 0 en fin de script.
    if (releaseExists(tag)) {
      skipped.push(tag)
    } else {
      console.error('创建失败', tag, String(error.stderr || error.message).slice(0, 160))
      failedReleases.push(tag)
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
}

console.log(JSON.stringify({
  // #22 : la cible est résolue une fois (REPO = fork, override SUPERAGENT_RELEASE_REPO)
  // et affichée — mode à blanc compris — pour que les lectures et la création
  // utilisent la même cible, vérifiable avec des exécutables factices.
  repo: REPO,
  dryRun: DRY,
  tagOnly: TAG_ONLY,
  tags: createdTags.length,
  failedTags: failedTags.length ? failedTags : undefined,
  releases: createdReleases.length,
  skipped: skipped.length,
  failedReleases: failedReleases.length ? failedReleases : undefined,
  noCommit: noCommit.length ? noCommit : undefined,
}, null, 2))
if (createdReleases.length) {
  console.log('新建 release:', createdReleases.slice(0, 5).join(' '), createdReleases.length > 5 ? '…' : '')
}

// 审核 T28 M3：有 tag 推送失败就非零退出 —— 以前吞掉失败后 exit 0，自动化会以为发版成功。
// #23 : idem pour les releases dont la création a échoué (après revérification).
if (failedTags.length > 0) {
  console.error('有 ' + failedTags.length + ' 个 tag 推送失败：' + failedTags.join(' '))
  process.exitCode = 1
}
if (failedReleases.length > 0) {
  console.error('création de ' + failedReleases.length + ' release(s) échouée(s)：' + failedReleases.join(' '))
  process.exitCode = 1
}
// #123 : une version du champ de traitement sans commit rattachable (commitFor vide — la
// version nen existe dans aucun commit de package.json) ne peut pas être livrée. noCommit
// était seulement journalisé dans le JSON ; la commande finissait en exit 0 alors quil
// fallait un code non nul (sinon une automatisation croit la version livrée).
if (noCommit.length > 0) {
  console.error('version(s) sans commit rattachable, non livrée(s) : ' + noCommit.join(' '))
  process.exitCode = 1
}
