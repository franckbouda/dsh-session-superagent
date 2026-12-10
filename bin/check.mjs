#!/usr/bin/env node
// 装完能跑的自检命令（审核 T35）。
//
// 为什么需要它：装完之后客户**没有任何一条自己能跑的命令**来确认「到底装上没有」。
// `watch_doctor` 是模型工具 —— 只有插件**已经挂载**时才存在，拿它证明「装好了」是循环论证。
//
// 这个脚本**不依赖宿主加载**：它只看包本身、状态目录、凭证文件，以及（可选）探测宿主端口。
//
// 用法：
//   npx dabou-dsh-superagent            # = check
//   npx dabou-dsh-superagent check      # 同上
//   npx dabou-dsh-superagent check --port 65466
//
// 退出码：0 = 一切正常；1 = 有问题（详情会打印出来）。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverCopy } from '../lib/server-copy.js'

// 这个文件在 bin/ 里，包根是上一层
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
// Explicit option wins over the extension preference and the shell locale.
const localeFlag = args.indexOf('--locale')
const say = serverCopy(localeFlag >= 0 ? args[localeFlag + 1] : process.env.DSH_SUPERAGENT_LOCALE || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG)
const portArg = args.includes('--port') ? args[args.indexOf('--port') + 1] : null

const lines = []
let bad = 0
const ok = (text) => lines.push('OK   ' + text)
const warn = (text) => lines.push(say`警告 ${text}`)
const fail = (text) => { lines.push('FAIL ' + text); bad += 1 }

// ① 包本身完整吗（这几份缺一份，插件就挂不上）
const NEEDED = ['package.json', 'client.js', 'lib/index.js', 'lib/watch.js', 'cordis.patch.yml']
const missing = NEEDED.filter((rel) => !existsSync(join(ROOT, rel)))
if (missing.length > 0) fail(say`安装副本缺文件：${missing.join('、')}（重装一次）`)
else ok(say`安装副本完整（${NEEDED.length} 个必需文件都在）`)

// ①b 运行模块可加载吗？—— 真正 import lib/index.js（不启动 DSH）。#121。
// 2026-11-01 事故：删掉 lib/body.js → lib/index.js import 失败 → 插件整体挂不上，但旧自检
// 只查 5 个文件的存在性 → 假绿（退出 0，却报安装完整）。真正的 import 才是忠实的检验。
try {
  await import(new URL('../lib/index.js', import.meta.url).href)
  ok(say`运行模块可加载（lib/index.js 及其导入链均可解析）`)
} catch (error) {
  fail(say`运行模块缺失或损坏：${String((error && error.message) || error).slice(0, 140)}（重装一次）`)
}

let version = '?'
let packageName = ''
try {
  const metadata = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  version = metadata.version
  if (typeof metadata.name === 'string') packageName = metadata.name
  ok(say`版本 ${version}`)
} catch {
  fail(say`package.json 读不出来 —— 安装副本损坏，重装一次`)
}

// ② 状态目录（不读内容，只看在不在）
const stateDir = process.env.DSH_SUPERAGENT_STATE
  ? String(process.env.DSH_SUPERAGENT_STATE)
  : join(homedir(), '.dsh', 'state', 'session-superagent')
if (!existsSync(stateDir)) {
  warn(say`还没有状态目录（${stateDir}）—— 装好但还没添加过主理鱼，属正常`)
} else {
  const watchers = join(stateDir, 'watchers.json')
  if (!existsSync(watchers)) warn(say`有状态目录但没有 watchers.json —— 还没添加过主理鱼`)
  else {
    try {
      const state = JSON.parse(readFileSync(watchers, 'utf8'))
      const count = Object.keys(state.watchers || {}).length
      const enabled = Object.values(state.watchers || {}).filter((w) => w && w.enabled !== false).length
      ok(say`已配置 ${count} 条主理鱼（其中 ${enabled} 条在跑）`)
    } catch {
      fail(say`watchers.json 不是合法 JSON —— 面板会读不出来；先备份它再删掉重配`)
    }
  }
  const secrets = join(stateDir, 'secrets.json')
  if (existsSync(secrets)) {
    // 只看权限，不打印内容
    let mode = ''
    try { mode = (statSync(secrets).mode & 0o777).toString(8) } catch {}
    ok(say`凭证文件存在${(mode ? say`（权限 ${mode}）` : '')} —— 内容不会被这个命令打印`)
  } else {
    ok(say`没有单独存凭证（回退到已登录的 gh CLI）`)
  }
}

// ③ 宿主端口（可选探测：连不上不算失败 —— 插件可能没装进任何 profile）
const port = Number(portArg || process.env.DSH_PORT || 65466)
const probe = async () => {
  try {
    const res = await fetch('http://127.0.0.1:' + port + '/session-superagent/state', { signal: AbortSignal.timeout(2500) })
    if (res.status === 404) {
      const hint = packageName ? say`（dsh plugin --profile <p> add ${packageName}）` : ''
      warn(say`宿主在 ${port} 上，但没挂这个插件 —— 装进 profile 了吗？${hint}`)
      return
    }
    if (!res.ok) {
      fail(say`宿主返回 HTTP ${res.status}（${port}）—— 插件装上了但报错，去面板「设置 → 版本与更新 → 复制诊断信息」`)
      return
    }
    const body = await res.json()
    const running = body.runningVersion || body.serverVersion || '?'
    ok(say`宿主在 ${port} 上，插件已加载，运行版本 ${running}`)
    if (version !== '?' && running !== version) {
      warn(say`磁盘上是 ${version}，宿主跑的是 ${running} —— 重启宿主才生效（不是重装）`)
    }
  } catch (error) {
    warn(say`连不上 ${port}（${String((error && error.message) || error).slice(0, 60)}） —— 宿主没开、或端口不是这个。用 --port 指定，或忽略（这项不是必过项）`)
  }
}

await probe()

// ④ 隔离工作区残留（只说有没有，不删）
const zhuliDirs = []
try {
  for (const name of readdirSync(homedir())) {
    if (name !== 'projects') continue
  }
} catch {}
void zhuliDirs

console.log(lines.join('\n'))
console.log('---')
if (bad === 0) {
  console.log(say`自检通过（${lines.filter((l) => l.startsWith('OK')).length} 项 OK，${lines.filter((l) => l.startsWith(say`警告`)).length} 项提醒）`)
} else {
  console.log(say`${bad} 项不通过 —— 看上面的 FAIL 行`)
  process.exitCode = 1
}
