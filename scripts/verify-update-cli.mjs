#!/usr/bin/env node
// Vérifier la résolution du CLI officiel de DSH avec desktop-host cli.js --help. La sonde ne lance aucune
// installation et aucun redémarrage. Elle ne lit ni n’affiche les identifiants.

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { redact } from '../lib/redact.js'

const SCHEMA_VERSION = 1
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_OUTPUT_LIMIT_BYTES = 16 * 1024
const SCRIPT_PATH = fileURLToPath(import.meta.url)
const ROOT = resolve(dirname(SCRIPT_PATH), '..')
const STARTED = Date.now()
const STARTED_AT = new Date(STARTED).toISOString()
const ELECTRON_NAME = 'DeepSeek Harness.exe'
const OFFICIAL_HOST_CLI_SUFFIX = join('app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
const USAGE = [
  'Usage, node scripts/verify-update-cli.mjs [--json] [--timeout-ms 30000] [--output-limit-bytes 16384]',
  'Recherche de DeepSeek Harness.exe via DSH_ELECTRON_PATH, resourcesPath, DSH_PROFILE_DIR puis DSH_HOME.',
  'Exécutable absent, SKIP et code 2. La CI doit signaler ce cas.',
  'Commande possible DSH_ELECTRON_PATH="D:/DeepSeek Harness/Desktop/DeepSeek Harness.exe" node scripts/verify-update-cli.mjs',
  'Autre commande ELECTRON_RUN_AS_NODE=1 "D:/DeepSeek Harness/Desktop/DeepSeek Harness.exe" scripts/verify-update-cli.mjs',
  'Seuls resolveDshCommand({}) et cli.js --help sont exécutés. Aucune installation ni relance.',
].join('\n')

let cliOptions = { json: false, nested: false }

function sanitize(value) {
  let text = redact(String(value ?? ''))
  // Inclure les formats sk-* employés par DeepSeek et OpenAI et les identifiants reproduits sous forme de paires
  // clé-valeur.
  text = text
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '***')
    .replace(/\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|token)\s*[:=]\s*["']?[^\s,"']{6,}/gi, (match) => match.slice(0, match.search(/[:=]/) + 1) + ' ***')
  return text
}

function capUtf8(value, limit) {
  const buffer = Buffer.from(String(value ?? ''), 'utf8')
  if (buffer.length <= limit) return { text: buffer.toString('utf8'), truncated: false }
  let end = limit
  while (end > 0 && (buffer[end] & 0b1100_0000) === 0b1000_0000) end -= 1
  return { text: buffer.subarray(0, end).toString('utf8'), truncated: true }
}

function collector(limit) {
  // Garder 4 Kio de marge pour détecter les identifiants répartis entre deux blocs avant de limiter le résultat.
  const captureLimit = limit + 4096
  const chunks = []
  let bytes = 0
  let truncated = false
  return {
    append(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ''), 'utf8')
      const remaining = Math.max(0, captureLimit - bytes)
      if (remaining > 0) chunks.push(buffer.subarray(0, Math.min(remaining, buffer.length)))
      bytes += Math.min(remaining, buffer.length)
      if (buffer.length > remaining) truncated = true
    },
    finish() {
      const sanitized = sanitize(Buffer.concat(chunks, bytes).toString('utf8'))
      const capped = capUtf8(sanitized, limit)
      let text = capped.text
      if (truncated || capped.truncated) {
        // Un jeton partiel à la limite du texte peut échapper aux expressions complètes. Masquer aussi son
        // préfixe.
        text = text.replace(/[A-Za-z0-9_+/.=-]{20,}$/, '***')
      }
      return { text, truncated: truncated || capped.truncated }
    },
  }
}

function isFile(path) {
  try { return statSync(path).isFile() } catch { return false }
}

function normalizedPath(path) {
  let value = resolve(String(path || '')).replace(/[\\/]+/g, '/').replace(/\/$/, '')
  if (process.platform === 'win32') value = value.toLowerCase()
  return value
}

function samePath(a, b) {
  return normalizedPath(a) === normalizedPath(b)
}

function normalizedSuffix(path) {
  let value = String(path || '').replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '')
  if (process.platform === 'win32') value = value.toLowerCase()
  return value
}

function baseReport(status, exitCode) {
  return {
    schemaVersion: SCHEMA_VERSION,
    status,
    ok: status === 'PASS',
    ciPass: status === 'PASS',
    exitCode,
    startedAt: STARTED_AT,
    workspace: ROOT,
    runtime: {
      platform: process.platform,
      node: process.version,
      electron: process.versions.electron || null,
      execPath: process.execPath,
      resourcesPath: process.resourcesPath || null,
      electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE || null,
    },
    checks: [],
  }
}

function finishReport(report, status, exitCode) {
  report.status = status
  report.ok = status === 'PASS'
  report.ciPass = report.ok
  report.exitCode = exitCode
  report.finishedAt = new Date().toISOString()
  report.durationMs = Date.now() - STARTED
  return report
}

function check(report, name, pass, detail) {
  const row = { name, pass: Boolean(pass) }
  if (detail !== undefined) row.detail = typeof detail === 'string' ? sanitize(detail) : detail
  report.checks.push(row)
  return row.pass
}

function errorInfo(error) {
  return {
    code: error && error.code ? String(error.code) : 'probe_error',
    message: sanitize((error && error.message) || error),
  }
}

function sanitizeJson(value) {
  // Nettoyer les champs avant la sérialisation JSON. Un remplacement global risquerait d’absorber les guillemets
  // ou les virgules à proximité d’un en-tête Authorization.
  if (typeof value === 'string') return sanitize(value)
  if (Array.isArray(value)) return value.map(sanitizeJson)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeJson(item)]))
  }
  return value
}

function emit(report, human) {
  const safeReport = sanitizeJson(report)
  process.stdout.write(JSON.stringify(safeReport) + '\n')
  if (!human) return
  for (const row of safeReport.checks || []) {
    const detail = row.detail === undefined
      ? ''
      : ' ' + (typeof row.detail === 'string' ? row.detail : JSON.stringify(row.detail))
    process.stderr.write(`${row.pass ? 'PASS' : 'FAIL'} ${row.name}${detail}\n`)
  }
  const summary = safeReport.status === 'PASS'
    ? `PASS Sonde DSH, profil=${safeReport.profile?.name || '-'} source=${safeReport.resolution?.source || '-'} helpExit=${safeReport.help?.exitCode}`
    : safeReport.status === 'SKIP'
      ? `SKIP Introuvable, ${ELECTRON_NAME}. Aucune commande exécutée, code 2.`
      : `FAIL Sonde de la commande DSH ${safeReport.error ? `${safeReport.error.code}: ${safeReport.error.message}` : 'Un ou plusieurs contrôles ont échoué.'}`
  process.stderr.write(summary + '\n')
  if (safeReport.status === 'SKIP') process.stderr.write(USAGE + '\n')
}

function parsePositiveInteger(name, value, minimum, maximum) {
  if (!/^\d+$/.test(String(value || ''))) throw new Error(`${name} doit être un entier`)
  const number = Number(value)
  if (number < minimum || number > maximum) throw new Error(`${name} doit être dans ${minimum}..${maximum} inclus`)
  return number
}

function parseArgs(argv) {
  const options = {
    timeoutMs: DEFAULT_TIMEOUT_MS,
    outputLimitBytes: DEFAULT_OUTPUT_LIMIT_BYTES,
    json: false,
    nested: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') options.json = true
    else if (arg === '--nested') options.nested = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--timeout-ms') options.timeoutMs = parsePositiveInteger(arg, argv[++index], 1, 300_000)
    else if (arg.startsWith('--timeout-ms=')) options.timeoutMs = parsePositiveInteger('--timeout-ms', arg.slice(13), 1, 300_000)
    else if (arg === '--output-limit-bytes') options.outputLimitBytes = parsePositiveInteger(arg, argv[++index], 32, 65_536)
    else if (arg.startsWith('--output-limit-bytes=')) options.outputLimitBytes = parsePositiveInteger('--output-limit-bytes', arg.slice(21), 32, 65_536)
    else throw new Error(`Argument inconnu ${arg}. Indiquer uniquement les options de la sonde.`)
  }
  return options
}

function discoverElectron() {
  const candidates = []
  const seen = new Set()
  const add = (source, path) => {
    if (!path || typeof path !== 'string') return
    const absolute = resolve(path)
    const key = normalizedPath(absolute)
    if (seen.has(key)) return
    seen.add(key)
    candidates.push({ source, path: absolute, exists: isFile(absolute) })
  }
  add('DSH_ELECTRON_PATH', process.env.DSH_ELECTRON_PATH)
  add('process.resourcesPath', process.resourcesPath ? resolve(process.resourcesPath, '..', ELECTRON_NAME) : null)
  add('resourcesPath', process.env.resourcesPath ? resolve(process.env.resourcesPath, '..', ELECTRON_NAME) : null)
  add('DSH_RESOURCES_PATH', process.env.DSH_RESOURCES_PATH ? resolve(process.env.DSH_RESOURCES_PATH, '..', ELECTRON_NAME) : null)
  add('DSH_PROFILE_DIR', process.env.DSH_PROFILE_DIR ? resolve(process.env.DSH_PROFILE_DIR, '..', '..', '..', 'Desktop', ELECTRON_NAME) : null)
  add('DSH_HOME', process.env.DSH_HOME ? resolve(process.env.DSH_HOME, '..', 'Desktop', ELECTRON_NAME) : null)
  return { candidates, selected: candidates.find((candidate) => candidate.exists) || null }
}

function profileInfo() {
  for (const name of ['DSH_PROFILE', 'DSH_PROFILE_NAME', 'DSH_ACTIVE_PROFILE']) {
    if (process.env[name]) return { name: process.env[name], source: name }
  }
  if (process.env.DSH_PROFILE_DIR) return { name: basename(process.env.DSH_PROFILE_DIR), source: 'DSH_PROFILE_DIR basename' }
  return { name: null, source: null }
}

function runOfficialHelp(command, options) {
  const args = [...command.args, '--help']
  const stdout = collector(options.outputLimitBytes)
  const stderr = collector(options.outputLimitBytes)
  const started = Date.now()
  return new Promise((resolveResult) => {
    let child
    let settled = false
    let timedOut = false
    let timer = null
    const finish = (exitCode, signal, spawnError) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      const out = stdout.finish()
      const err = stderr.finish()
      resolveResult({
        file: command.file,
        args,
        shell: false,
        timeoutMs: options.timeoutMs,
        exitCode,
        signal: signal || null,
        timedOut,
        error: spawnError ? errorInfo(spawnError) : null,
        stdout: out.text,
        stderr: err.text,
        stdoutTruncated: out.truncated,
        stderrTruncated: err.truncated,
        durationMs: Date.now() - started,
      })
    }
    try {
      child = spawn(command.file, args, {
        cwd: ROOT,
        env: { ...process.env, ...(command.env || {}), ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      finish(null, null, error)
      return
    }
    timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGKILL') } catch {}
      finish(null, 'SIGKILL', null)
    }, options.timeoutMs)
    child.stdout?.on('data', stdout.append)
    child.stderr?.on('data', stderr.append)
    child.on('error', (error) => finish(null, null, error))
    child.on('close', (code, signal) => finish(typeof code === 'number' ? code : null, signal, null))
  })
}

async function runElectronProbe(options) {
  const report = baseReport('FAIL', 1)
  report.mode = 'electron'
  report.discovery = { source: 'process.execPath', path: process.execPath }
  report.profile = profileInfo()
  check(report, 'Moteur Electron réel', Boolean(process.versions.electron), `electron=${process.versions.electron || '-'}`)
  check(report, 'ELECTRON_RUN_AS_NODE=1', process.env.ELECTRON_RUN_AS_NODE === '1')
  check(report, 'DeepSeek Harness.exe officiel', basename(process.execPath).toLowerCase() === ELECTRON_NAME.toLowerCase(), process.execPath)

  let command
  try {
    // Appeler sans argument afin de vérifier la résolution par défaut avec les vrais paramètres de la plateforme.
    const { resolveDshCommand } = await import('../lib/update.js')
    command = resolveDshCommand({})
    report.resolution = {
      file: command.file,
      args: command.args,
      source: command.source,
      electronRunAsNode: command.env?.ELECTRON_RUN_AS_NODE || null,
    }
  } catch (error) {
    report.error = errorInfo(error)
    check(report, 'resolveDshCommand({})', false, report.error.message)
    return finishReport(report, 'FAIL', 1)
  }

  const entry = typeof command.args?.[1] === 'string' ? command.args[1] : null
  check(report, 'Résolution complète des champs file, args et source', typeof command.file === 'string' && Array.isArray(command.args) && typeof command.source === 'string')
  check(report, 'Exécutable Electron courant', typeof command.file === 'string' && samePath(command.file, process.execPath) && isFile(command.file), command.file)
  check(report, 'Arguments --expose-internals et cli.js de desktop-host', Array.isArray(command.args) && command.args.length === 2
    && command.args[0] === '--expose-internals' && entry && normalizedPath(entry).endsWith('/' + normalizedSuffix(OFFICIAL_HOST_CLI_SUFFIX)), command.args)
  check(report, 'Origine du fichier CLI installé', command.source === 'DSH installation CLI JS', command.source)
  check(report, 'Environnement avec ELECTRON_RUN_AS_NODE=1', command.env?.ELECTRON_RUN_AS_NODE === '1', command.env)

  if (report.checks.some((row) => !row.pass) || !entry) {
    report.error = { code: 'invalid_resolution', message: 'Commande non reconnue. Exécution de --help annulée.' }
    return finishReport(report, 'FAIL', 1)
  }

  try {
    const body = readFileSync(entry)
    report.entry = {
      path: entry,
      bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
    }
    check(report, 'Lecture et empreinte de cli.js dans asar par Electron', body.length > 0, report.entry)
  } catch (error) {
    report.error = errorInfo(error)
    check(report, 'Lecture et empreinte de cli.js dans asar par Electron', false, report.error.message)
    return finishReport(report, 'FAIL', 1)
  }

  report.help = await runOfficialHelp(command, options)
  report.help.firstLine = report.help.stdout.split(/\r?\n/, 1)[0].trim()
  check(report, 'Code 0 pour cli.js --help', !report.help.timedOut && !report.help.error && report.help.exitCode === 0, {
    exitCode: report.help.exitCode,
    signal: report.help.signal,
    timedOut: report.help.timedOut,
    error: report.help.error,
  })
  check(report, 'Première ligne d’aide renseignée', Boolean(report.help.firstLine), report.help.firstLine || '(empty)')
  if (report.help.timedOut) report.error = { code: 'timeout', message: `Délai de cli.js --help dépassé après ${options.timeoutMs} ms. Processus enfant arrêté.` }
  else if (report.help.error) report.error = report.help.error
  else if (report.help.exitCode !== 0) report.error = { code: 'help_exit_nonzero', message: `Code de sortie de cli.js --help, ${report.help.exitCode}` }
  const pass = report.checks.every((row) => row.pass)
  return finishReport(report, pass ? 'PASS' : 'FAIL', pass ? 0 : 1)
}

function runLauncher(options) {
  const discovery = discoverElectron()
  if (!discovery.selected) {
    const report = baseReport('SKIP', 2)
    report.mode = 'launcher'
    report.discovery = discovery.candidates
    report.error = { code: 'electron_not_found', message: `Introuvable, ${ELECTRON_NAME}. Résolution et --help ignorés.` }
    report.usage = USAGE
    return Promise.resolve(finishReport(report, 'SKIP', 2))
  }

  const childArgs = [SCRIPT_PATH, ...process.argv.slice(2).filter((arg) => arg !== '--nested'), '--nested']
  return new Promise((resolveResult) => {
    execFile(discovery.selected.path, childArgs, {
      cwd: ROOT,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      shell: false,
      encoding: 'utf8',
      timeout: options.timeoutMs + 15_000,
      killSignal: 'SIGKILL',
      maxBuffer: 2 * 1024 * 1024,
    }, (launcherError, stdout, stderr) => {
      const actualExitCode = launcherError
        ? (typeof launcherError.code === 'number' ? launcherError.code : null)
        : 0
      let report
      try {
        const lines = String(stdout).trim().split(/\r?\n/).filter(Boolean)
        report = JSON.parse(lines.at(-1))
        if (report.schemaVersion !== SCHEMA_VERSION || !['PASS', 'FAIL', 'SKIP'].includes(report.status)) throw new Error('Schéma JSON de la sonde invalide.')
        report.launcher = {
          file: discovery.selected.path,
          source: discovery.selected.source,
          args: childArgs,
          exitCode: actualExitCode,
          stderr: capUtf8(sanitize(stderr), options.outputLimitBytes).text,
        }
        if (report.exitCode !== actualExitCode) {
          const jsonExitCode = report.exitCode
          report = finishReport(report, 'FAIL', 1)
          report.error = { code: 'launcher_exit_mismatch', message: `Code de la sonde JSON=${jsonExitCode}, code Electron=${actualExitCode}` }
        }
      } catch (error) {
        report = baseReport('FAIL', 1)
        report.mode = 'launcher'
        report.discovery = discovery
        report.launcher = { file: discovery.selected.path, args: childArgs, exitCode: actualExitCode }
        report.error = launcherError && !String(stdout).trim()
          ? errorInfo(launcherError)
          : { code: 'invalid_probe_output', message: `Réponse JSON de la sonde Electron illisible, ${sanitize(error.message)}` }
        const out = capUtf8(sanitize(stdout), options.outputLimitBytes)
        const err = capUtf8(sanitize(stderr), options.outputLimitBytes)
        report.output = { stdout: out.text, stderr: err.text, stdoutTruncated: out.truncated, stderrTruncated: err.truncated }
        finishReport(report, 'FAIL', 1)
      }
      resolveResult(report)
    })
  })
}

async function main() {
  try {
    cliOptions = parseArgs(process.argv.slice(2))
  } catch (error) {
    const report = baseReport('FAIL', 1)
    report.error = errorInfo(error)
    report.usage = USAGE
    return finishReport(report, 'FAIL', 1)
  }
  if (cliOptions.help) {
    process.stderr.write(USAGE + '\n')
    return null
  }
  if (process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1') return runElectronProbe(cliOptions)
  return runLauncher(cliOptions)
}

main().then((report) => {
  if (!report) return
  emit(report, !cliOptions.json && !cliOptions.nested)
  process.exitCode = report.exitCode
}).catch((error) => {
  const report = baseReport('FAIL', 1)
  report.error = errorInfo(error)
  finishReport(report, 'FAIL', 1)
  emit(report, !cliOptions.json && !cliOptions.nested)
  process.exitCode = 1
})
