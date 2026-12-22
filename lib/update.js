import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { delimiter, dirname, extname, join, resolve } from 'node:path'

import metadata from '../package.json' with { type: 'json' }
import { serverCopy } from './server-copy.js'
import { redact } from './redact.js'
import { isStrictSemver } from './semver.js'

export { isStrictSemver }

export const UPDATE_PACKAGE_NAME = metadata.name
export const DEFAULT_UPDATE_TIMEOUT_MS = 120_000
export const UPDATE_OUTPUT_LIMIT_BYTES = 16 * 1024

const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const UPDATE_LOCK_KEY = Symbol.for('dsh-session-superagent.pluginUpdateInFlight')

function updateError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/** Le corps de la requête POST exclut toute redéfinition de la commande, des arguments, du répertoire, de l’environnement ou du profil. */
export function validateUpdateBody(body, say = serverCopy()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, code: 'invalid_body', error: say('fr.envoyez_objet_json_seul_champ_accepte') }
  }
  const keys = Object.keys(body)
  if (keys.some((key) => key !== 'version')) {
    return { ok: false, code: 'invalid_body', error: say('fr.corps_requete_accepte_uniquement_champ_facultatif') }
  }
  if (body.version !== undefined && !isStrictSemver(body.version)) {
    return { ok: false, code: 'invalid_version', error: say('fr.indiquez_une_version_semver_exacte_pour') }
  }
  return { ok: true, version: body.version }
}

export function resolveProfile(env = process.env, say = serverCopy()) {
  const names = ['DSH_PROFILE', 'DSH_PROFILE_NAME', 'DSH_ACTIVE_PROFILE']
  for (const name of names) {
    const value = typeof env[name] === 'string' ? env[name].trim() : ''
    if (!value) continue
    if (!PROFILE_RE.test(value)) {
      throw updateError('invalid_profile', say('fr.profil_indique_par_est_invalide_utilisez', name))
    }
    return value
  }
  throw updateError('profile_unavailable', say('fr.impossible_determiner_profil_dsh_mettre_jour'))
}

export function pluginAddArguments(profile, version, say = serverCopy()) {
  if (!PROFILE_RE.test(String(profile || ''))) throw updateError('invalid_profile', say('fr.nom_profil_est_invalide'))
  if (!isStrictSemver(version)) throw updateError('invalid_version', say('fr.indiquez_une_version_semver_exacte'))
  return ['plugin', '--profile', profile, 'add', UPDATE_PACKAGE_NAME + '@' + version]
}

function isFile(path) {
  try { return statSync(path).isFile() } catch { return false }
}

function pathCandidates(env, platform) {
  const pathValue = typeof env.PATH === 'string' ? env.PATH : ''
  const names = platform === 'win32' ? ['dsh.exe', 'dsh.cmd', 'dsh'] : ['dsh']
  const dirs = pathValue.split(delimiter).map((part) => part.trim()).filter(Boolean)
  const found = []
  for (const dir of dirs) {
    for (const name of names) found.push(join(dir, name))
  }
  return found
}

function layoutCandidates(resourcesPath, execPath, platform) {
  const roots = []
  for (const root of [resourcesPath, execPath ? join(dirname(execPath), 'resources') : null]) {
    if (root && !roots.includes(root)) roots.push(root)
  }
  const name = platform === 'win32' ? 'dsh.cmd' : 'dsh'
  return roots.map((root) => join(root, 'runtime', 'cli', 'bin', name))
}

/** Electron peut exécuter directement le fichier bin.js officiel de @deepseek-ai/dsh dans l’archive asar installée. */
function cliJsCandidates(resourcesPath, execPath, env) {
  const relative = ['app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js']
  const roots = []
  for (const root of [resourcesPath, execPath ? join(dirname(execPath), 'resources') : null]) {
    if (root && !roots.includes(root)) roots.push(root)
  }
  const installRoots = []
  if (env.DSH_PROFILE_DIR) installRoots.push(resolve(env.DSH_PROFILE_DIR, '..', '..', '..'))
  if (env.DSH_HOME) installRoots.push(resolve(env.DSH_HOME, '..'))
  const candidates = roots.map((root) => join(root, ...relative))
  for (const root of installRoots) {
    if (root) candidates.push(join(root, 'Desktop', 'resources', ...relative))
  }
  return candidates
}

/**
 * Convertir le lanceur Windows standard dsh.cmd en appel direct à Electron.
 * Conserver ainsi shell:false même si la version de Node refuse de lancer un fichier .cmd.
 */
function standardWindowsCommand(cmdPath, fileExists) {
  const binDir = dirname(cmdPath)
  const desktopDir = resolve(binDir, '..', '..', '..', '..')
  const resourcesDir = resolve(binDir, '..', '..', '..')
  const executable = join(desktopDir, 'DeepSeek Harness.exe')
  const asar = join(resourcesDir, 'app.asar')
  if (!fileExists(executable) || !fileExists(asar)) return null
  return {
    file: executable,
    args: [
      '--expose-internals',
      join(asar, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'),
    ],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  }
}

// Le profil réservé « desktop » dépend de desktop-host. Le point d’entrée dsh/bin.js le refuse.
function desktopWindowsCommand(jsPath, execPath, fileExists) {
  if (!/DeepSeek Harness\.exe$/i.test(execPath) || !fileExists(execPath)) return null
  const marker = join('app.asar', 'dsh', 'node_modules', '@deepseek-ai')
  const index = jsPath.indexOf(marker)
  if (index < 0) return null
  const hostSuffix = join('@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  const hostCli = jsPath.endsWith(hostSuffix)
    ? jsPath
    : join(jsPath.slice(0, index), 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  if (!fileExists(hostCli)) return null
  return {
    file: execPath,
    args: ['--expose-internals', hostCli],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  }
}

/**
 * Rechercher la commande dans cet ordre précis.
 *   1. DSH_CLI_PATH
 *   2. Chaque répertoire du PATH
 *   3. resources/runtime/cli/bin/dsh[.cmd] dans le dossier d’installation de DSH
 * Écarter les fichiers qui existent mais ne sont pas utilisables.
 */
export function resolveDshCommand(options = {}) {
  const say = options.say || serverCopy()
  const env = options.env || process.env
  const platform = options.platform || process.platform
  const execPath = options.execPath || process.execPath
  const resourcesPath = options.resourcesPath === undefined ? process.resourcesPath : options.resourcesPath
  const fileExists = options.fileExists || isFile
  const candidates = []
  const add = (path, source) => {
    if (path && !candidates.some((item) => item.path === path)) candidates.push({ path, source })
  }
  if (typeof env.DSH_CLI_PATH === 'string' && env.DSH_CLI_PATH.trim()) add(env.DSH_CLI_PATH.trim(), 'DSH_CLI_PATH')
  for (const path of pathCandidates(env, platform)) add(path, 'PATH')
  for (const path of layoutCandidates(resourcesPath, execPath, platform)) add(path, 'DSH installation')
  for (const path of cliJsCandidates(resourcesPath, execPath, env)) add(path, 'DSH installation CLI JS')

  let unsupported = false
  for (const candidate of candidates) {
    if (!fileExists(candidate.path)) continue
    const extension = extname(candidate.path).toLowerCase()
    if (['.js', '.mjs', '.cjs'].includes(extension)) {
      if (platform === 'win32' && candidate.path.includes('app.asar')) {
        const converted = desktopWindowsCommand(candidate.path, execPath, fileExists)
        if (!converted) {
          throw updateError('cli_unsupported', say('fr.pour_gerer_profil_desktop_sous_windows'))
        }
        return { ...converted, source: candidate.source }
      }
      return {
        file: execPath,
        args: [candidate.path],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        source: candidate.source,
      }
    }
    if (platform === 'win32' && ['.cmd', '.bat'].includes(extension)) {
      const converted = standardWindowsCommand(candidate.path, fileExists)
      if (converted) return { ...converted, source: candidate.source }
      unsupported = true
      continue
    }
    return { file: candidate.path, args: [], env: {}, source: candidate.source }
  }
  if (unsupported) {
    throw updateError('cli_unsupported', say('fr.lanceur_windows_detecte_trouve_dehors_installation'))
  }
  throw updateError('cli_not_found', say('fr.commande_dsh_introuvable_dans_dsh_cli'))
}

function outputCollector(limit) {
  // Garder une marge pour reconnaître un jeton réparti sur plusieurs blocs. Masquer avant de tronquer.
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
      const sanitized = redact(Buffer.concat(chunks, bytes).toString('utf8'))
      const capped = capInjectedOutput(sanitized)
      let text = capped.text
      if (truncated || capped.truncated) {
        // Masquer aussi un préfixe de jeton reconnu au point de coupure, sans retirer le reste du texte.
        text = text.replace(/(?:gh[pousr]_|sk-[A-Za-z0-9_-]*|xox[baprs]-|AKIA|AIza|eyJ)[A-Za-z0-9_+/.=-]*$/i, '***')
      }
      return { text, truncated: truncated || capped.truncated }
    },
  }
}

function normalizeTimeout(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : DEFAULT_UPDATE_TIMEOUT_MS
}

/** En production, argv est un tableau et shell vaut toujours false. */
export function createSpawnRunner(options = {}) {
  const spawnImpl = options.spawn || spawn
  return async function spawnRunner(request) {
    const say = request.say || options.say || serverCopy()
    const timeoutMs = normalizeTimeout(request.timeoutMs ?? options.timeoutMs)
    const env = options.env || process.env
    const command = (options.resolveCommand || resolveDshCommand)({
      env,
      platform: options.platform,
      execPath: options.execPath,
      resourcesPath: options.resourcesPath,
      fileExists: options.fileExists,
      say,
    })
    const args = [...command.args, ...pluginAddArguments(request.profile, request.version, say)]

    return new Promise((resolveResult) => {
      let child
      try {
        child = spawnImpl(command.file, args, {
          env: { ...env, ...(command.env || {}) },
          windowsHide: true,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (error) {
        resolveResult({ code: 'spawn_error', error: String((error && error.message) || error), stdout: '', stderr: '' })
        return
      }

      const stdout = outputCollector(UPDATE_OUTPUT_LIMIT_BYTES)
      const stderr = outputCollector(UPDATE_OUTPUT_LIMIT_BYTES)
      let settled = false
      let timeoutResult = null
      const finish = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const out = stdout.finish()
        const err = stderr.finish()
        resolveResult({
          ...result,
          stdout: out.text,
          stderr: err.text,
          stdoutTruncated: out.truncated,
          stderrTruncated: err.truncated,
        })
      }
      const timer = setTimeout(() => {
        timeoutResult = { code: 'timeout', error: say('fr.commande_dsh_depasse_delai_son_processus', timeoutMs) }
        try { child.kill('SIGKILL') } catch {}
        // kill() signale au processus de s’arrêter. Seul close confirme la fin du processus et de ses flux.
        // En l’absence de close, conserver le verrou au-delà du délai pour prévenir un second lancement.
      }, timeoutMs)

      child.stdout?.on('data', stdout.append)
      child.stderr?.on('data', stderr.append)
      child.on('error', (error) => {
        if (timeoutResult) return
        finish({ code: 'spawn_error', error: String((error && error.message) || error) })
      })
      child.on('close', (code, signal) => {
        if (timeoutResult) {
          finish(timeoutResult)
        } else if (typeof code === 'number') {
          finish({ code })
        } else {
          finish({ code: 'spawn_error', error: say('fr.commande_dsh_est_terminee_sans_code', signal ? ` (signal=${signal})` : '') })
        }
      })
    })
  }
}

export const spawnPluginUpdate = createSpawnRunner()

function capInjectedOutput(value) {
  const text = String(value ?? '')
  const buffer = Buffer.from(text, 'utf8')
  if (buffer.length <= UPDATE_OUTPUT_LIMIT_BYTES) return { text, truncated: false }
  // Reculer de trois octets au maximum pour éviter de couper une séquence UTF-8.
  let end = UPDATE_OUTPUT_LIMIT_BYTES
  let back = 0
  while (end > 0 && back < 4 && (buffer[end] & 0b1100_0000) === 0b1000_0000) {
    end -= 1
    back += 1
  }
  return { text: buffer.subarray(0, end).toString('utf8'), truncated: true }
}

function normalizeRunnerResult(result) {
  // Masquer les secrets avant la limite de 16 Kio. Un jeton coupé ne serait plus reconnu par la route.
  const stdout = capInjectedOutput(redact(result && result.stdout))
  const stderr = capInjectedOutput(redact(result && result.stderr))
  return {
    ...(result || {}),
    stdout: stdout.text,
    stderr: stderr.text,
    stdoutTruncated: Boolean(result && result.stdoutTruncated) || stdout.truncated,
    stderrTruncated: Boolean(result && result.stderrTruncated) || stderr.truncated,
  }
}

function normalizeFailure(error, say) {
  const rawCode = String((error && error.code) || '')
  const code = rawCode.toLowerCase() === 'cli_not_found' ? 'cli_not_found'
    : rawCode.toLowerCase() === 'cli_unsupported' ? 'cli_unsupported'
      : rawCode || 'update_failed'
  return {
    ok: false,
    code,
    // Masquer les identifiants éventuellement présents dans le message d’erreur avant toute coupure.
    error: redact(String((error && error.message) || error || say('fr.echec_mise_jour'))).slice(0, 1000),
    stdout: '',
    stderr: '',
  }
}

/**
 * Les modules d’un même processus partagent le verrou de mise à jour. Un délai externe
 * limite l’attente des exécutants injectés. À son expiration, conserver le verrou
 * jusqu’à la fin de l’exécution pour éviter que deux installations se chevauchent.
 */
export async function runExclusiveUpdate(request) {
  const say = request?.say || serverCopy()
  if (!isStrictSemver(request && request.version)) return normalizeFailure(updateError('invalid_version', say('fr.indiquez_une_version_semver_exacte')), say)
  let profile
  try { profile = resolveProfile(request.env || process.env, say) } catch (error) { return normalizeFailure(error, say) }
  if (globalThis[UPDATE_LOCK_KEY]) {
    return { ok: false, code: 'update_in_flight', error: say('fr.une_mise_jour_plugin_est_deja'), stdout: '', stderr: '' }
  }
  globalThis[UPDATE_LOCK_KEY] = true
  const runner = request.runner || spawnPluginUpdate
  const timeoutMs = normalizeTimeout(request.timeoutMs)
  let timedOut = false
  let released = false
  const release = () => {
    if (released) return
    released = true
    if (globalThis[UPDATE_LOCK_KEY]) delete globalThis[UPDATE_LOCK_KEY]
  }
  const work = Promise.resolve().then(() => runner({
    version: request.version,
    profile,
    timeoutMs,
    ...(runner === spawnPluginUpdate ? { say } : {}),
  }))
  // Attacher les deux gestionnaires dès maintenant pour traiter aussi un rejet après expiration du délai HTTP.
  work.then(() => { if (timedOut) release() }, () => { if (timedOut) release() })
  let timer
  let outerTimeoutError = null
  try {
    const result = await new Promise((resolveResult, rejectResult) => {
      outerTimeoutError = updateError('timeout', say('fr.delai_est_ecoule_verifiez_version_sur', timeoutMs))
      timer = setTimeout(() => rejectResult(outerTimeoutError), timeoutMs)
      work.then(resolveResult, rejectResult)
    })
    const normalized = normalizeRunnerResult(result)
    return { ...normalized, ok: normalized.code === 0, profile, version: request.version }
  } catch (error) {
    if (error === outerTimeoutError) {
      timedOut = true
      return { ...normalizeFailure(error, say), code: 'timeout', profile, version: request.version }
    }
    return { ...normalizeFailure(error, say), profile, version: request.version }
  } finally {
    clearTimeout(timer)
    if (!timedOut) release()
  }
}
