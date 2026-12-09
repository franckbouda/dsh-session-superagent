// Vérifie les deux guides livrés contre les constantes et les outils du serveur.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = readFileSync(join(root, 'lib/index.js'), 'utf8')
const docs = ['README.md', 'README.zh.md'].map((path) => readFileSync(join(root, path), 'utf8'))
const limits = server.match(/Math\.max\((\d+), Math\.min\((\d+), Math\.round\(args\.intervalSec\)\)\)/)
const number = (name) => Number(server.match(new RegExp('const ' + name + ' = ([\\d_]+)'))?.[1].replace(/_/g, '') || NaN)

const tools = new Set()
const stateDir = mkdtempSync(join(tmpdir(), 'superagent-readme-'))
process.env.DSH_SUPERAGENT_STATE = stateDir
process.env.DSH_SUPERAGENT_NO_POLL = '1'
try {
  const { apply } = await import('../lib/index.js')
  apply({
    tools: { register: (tool) => tools.add(tool.name) }, webServer: { register: () => () => {} },
    agents: { get: () => null, currentInitiator: () => null },
    get: () => null, on() {}, effect: (fn) => fn(), inject() {},
  })
} finally {
  rmSync(stateDir, { recursive: true, force: true })
}

const checks = [
  ['Intervalle', limits?.[1] === '30' && limits?.[2] === '3600',
    /\| Intervalle de vérification \| 30–3600 secondes/, /\| 轮询间隔 \| 30–3600 秒/],
  ['Délai', number('DEFAULT_COOLDOWN_MS') === 180000, /\| Délai après traitement \| 3 minutes \|/, /\| 冷却期 \| \*\*3 分钟\*\* \|/],
  ['Limite de la session', number('DEFAULT_SESSION_WAKES') === 12, /\| Réveils par session \| 12 par heure \|/, /\| 会话上限 \| 12 次\/小时 \|/],
  ['Limite du suivi', number('DEFAULT_WAKES_PER_HOUR') === 6, /\| Réveils par suivi \| 6 par heure \|/, /\| 单守上限 \| 6 次\/小时 \|/],
  ['Copies isolées', server.includes('maxIsolated: w.maxIsolated ?? 5') && number('DEFAULT_ISOLATE_KEEP_DAYS') === 3 && server.includes('isolateKeepDays: w.isolateKeepDays ?? DEFAULT_ISOLATE_KEEP_DAYS'),
    /\| Copies de travail isolées \| 5 copies, avec une durée de conservation de 3 jours \|/, /\| 隔离区 \| 最多 5 个，超 3 天回收 \|/],
  ['Fichier d’état', server.includes("'watchers.json'"), /~\/\.dsh\/state\/session-superagent\/watchers\.json/, /~\/\.dsh\/state\/session-superagent\/watchers\.json/],
]

function report(name, ok, detail) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + '：' + detail)
  if (!ok) process.exitCode = 1
}
for (const [label, code, fr, zh] of checks) {
  report(label, code && fr.test(docs[0]) && zh.test(docs[1]), 'serveur, README.md, README.zh.md')
}
for (const [i, doc] of docs.entries()) {
  const file = ['README.md', 'README.zh.md'][i]
  const scripts = [...doc.matchAll(/\b(scripts\/[a-z\d_.-]+\.mjs)\b/gi)].map((m) => m[1])
  const missingScripts = scripts.filter((path) => !existsSync(join(root, path)))
  report('Scripts ' + file, scripts.length > 0 && !missingScripts.length, missingScripts.join(', ') || scripts.length)
  const names = new Set([...doc.matchAll(/`(watch_[a-z_]+|hub_[a-z_]+|sat_presets|repo_here|github)`/g)].map((m) => m[1]))
  const missing = [...names].filter((name) => !tools.has(name))
  report('Outils ' + file, names.size > 0 && !missing.length, missing.join(', ') || names.size)
}
