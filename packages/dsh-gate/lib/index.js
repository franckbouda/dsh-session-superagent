import { importedChecks } from './imported.js'
// Service de contrôle du contenu des réponses. DSH conserve la décision d’autoriser chaque outil.
// Les règles par défaut, utilisateur, projet et locales se remplacent par identifiant.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_GATE_GUARD_STALE_MS,
  DEFAULT_GATE_LOCK_POLL_MS,
  DEFAULT_GATE_LOCK_STALE_MS,
  DEFAULT_GATE_LOCK_TIMEOUT_MS,
  DEFAULT_GATE_RENAME_ATTEMPTS,
  DEFAULT_GATE_RENAME_BACKOFF_MS,
  acquireGateConfigLock,
  renameWithRetry,
  sleepSync,
} from './config-lock.js'
import {
  SEMANTIC_TRIGGERS,
  normalizeSemanticConfig,
  semanticReview,
} from './semantic.js'

export {
  DEFAULT_GATE_ARTIFACT_KEEP,
  DEFAULT_GATE_ARTIFACT_MIN_AGE_MS,
  DEFAULT_GATE_GUARD_STALE_MS,
  DEFAULT_GATE_LOCK_POLL_MS,
  DEFAULT_GATE_LOCK_STALE_MS,
  DEFAULT_GATE_LOCK_TIMEOUT_MS,
  DEFAULT_GATE_RENAME_ATTEMPTS,
  DEFAULT_GATE_RENAME_BACKOFF_MS,
  GATE_GUARD_SUFFIX,
  GATE_LOCK_SUFFIX,
  acquireGateConfigLock,
  gateGuardPath,
  gateLockPath,
  pruneLockArtifacts,
  renameWithRetry,
} from './config-lock.js'

export {
  SEMANTIC_TRIGGERS,
  listModels,
  normalizeSemanticConfig,
  optimizePrompt,
  resolveSemanticConfig,
  parseSemanticReply,
  semanticReview,
} from './semantic.js'

export const PACKAGE_NAME = '@mycf711/dsh-gate'
// Conserver cette version synchronisée avec package.json.
export const PACKAGE_VERSION = '0.1.5'

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

export const TRIGGERS = Object.freeze(['issue.reply', 'pr.reply', 'pr.handle', 'merge', 'release'])
const TRIGGER_SET = new Set(TRIGGERS)
const SEMANTIC_TRIGGER_SET = new Set(SEMANTIC_TRIGGERS)

export const RULE_TYPES = Object.freeze(['regex', 'contains', 'maxLength', 'nonEmpty', 'foreign-ref'])
const RULE_TYPE_SET = new Set(RULE_TYPES)

const RULE_ID_RE = /^[a-z][a-z0-9-]{1,63}$/
const MAX_PATTERN_LENGTH = 400
const MAX_EXTENDS_DEPTH = 8

export const DEFAULT_GATE_PATH = join(PACKAGE_ROOT, 'gates', 'default.json')

function stateDir({ home = homedir(), env = process.env } = {}) {
  return env.DSH_SUPERAGENT_STATE || join(home, '.dsh', 'state', 'session-superagent')
}

// La variable DSH_GATE_USER_CONFIG permet de choisir un autre fichier utilisateur.
export function userGatePath({ home = homedir(), env = process.env } = {}) {
  return env.DSH_GATE_USER_CONFIG || join(stateDir({ home, env }), 'gates.json')
}

export function projectGatePath(repo = process.cwd()) {
  return join(repo || process.cwd(), '.superagent', 'gates.json')
}

export function localGatePath(repo = process.cwd()) {
  return join(repo || process.cwd(), '.superagent', 'gates.local.json')
}

// Les anciens noms restent accessibles par lib/gates.js dans le plugin.
export const USER_GATE_PATH = userGatePath
export const PROJECT_GATE_PATH = projectGatePath
export const LOCAL_GATE_PATH = localGatePath

function configPathFor(scope, { repo = process.cwd(), home = homedir(), env = process.env, defaultPath = DEFAULT_GATE_PATH } = {}) {
  if (scope === 'default') return defaultPath
  if (scope === 'user') return userGatePath({ home, env })
  if (scope === 'project') return projectGatePath(repo)
  if (scope === 'local') return localGatePath(repo)
  throw new Error('scope accepte default, user, project ou local. Valeur reçue : ' + String(scope))
}

// La réécriture intégrale d’un niveau doit préserver toute base partagée.
const EXTENDS_ABSENT = 'absent'
const EXTENDS_KEEP = 'keep'
const EXTENDS_SHARED = 'shared'
const EXTENDS_INVALID = 'invalid'

function hasOwn(object, key) {
  return Boolean(object) && typeof object === 'object'
    && Object.prototype.hasOwnProperty.call(object, key)
}

// Seuls false et « none » peuvent être recopiés sans résoudre une base.
function classifyExtends(value) {
  if (value === undefined) return EXTENDS_ABSENT
  if (value === false || value === 'none') return EXTENDS_KEEP
  if (typeof value === 'string') return EXTENDS_SHARED
  if (value === true) return EXTENDS_SHARED
  if (value && typeof value === 'object' && !Array.isArray(value)) return EXTENDS_SHARED
  return EXTENDS_INVALID
}

function describeExtends(value) {
  let text
  try {
    text = JSON.stringify(value)
  } catch {
    text = ''
  }
  if (text === undefined || text === '') text = String(value)
  return text.length > 80 ? text.slice(0, 79) + '…' : text
}

// Le panneau et la ligne de commande doivent indiquer le chemin et une solution.
function extendsWriteError(source, path, value) {
  const detail = source === 'existing'
    ? 'La réécriture supprimerait la base partagée définie par extends (' + describeExtends(value) + '). '
    : 'La réécriture ne peut pas conserver la base définie par extends (' + describeExtends(value) + '). '
  const fix = source === 'existing'
    ? 'Solution proposée : éditer directement le fichier ou y intégrer les règles héritées puis retirer extends avant de revenir au panneau.'
    : 'Solution proposée : intégrer les règles héritées ou choisir extends à false ou "none" avant d’enregistrer.'
  const error = new Error('Écriture non sûre du champ extends dans ' + path + '. ' + detail + fix)
  error.code = 'extends_not_preservable'
  error.path = path
  return error
}

// Une configuration illisible reste sauvegardée dans .bak avant sa réparation.
function existingExtends(path) {
  const absent = { kind: EXTENDS_ABSENT, value: undefined }
  if (!existsSync(path)) return absent
  let raw
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return absent
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !hasOwn(raw, 'extends')) return absent
  return { kind: classifyExtends(raw.extends), value: raw.extends }
}

function normalizeRule(rule) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return null
  const id = String(rule.id || '')
  if (!RULE_ID_RE.test(id)) return null
  if (!RULE_TYPE_SET.has(rule.type)) return null
  if (rule.severity !== undefined && rule.severity !== 'error' && rule.severity !== 'warn') return null
  const triggers = Array.isArray(rule.triggers) && rule.triggers.length > 0
    ? [...new Set(rule.triggers.map(String).filter((trigger) => TRIGGER_SET.has(trigger)))]
    : ['issue.reply', 'pr.reply']
  if (triggers.length === 0) return null
  const flags = typeof rule.flags === 'string' ? rule.flags : ''
  if (rule.type === 'regex') {
    const pattern = String(rule.pattern || '')
    if (!pattern || [...pattern].length > MAX_PATTERN_LENGTH) return null
    try {
      new RegExp(pattern, flags)
    } catch {
      return null
    }
  }
  if (rule.type === 'foreign-ref' && rule.pattern !== undefined) {
    try {
      new RegExp(String(rule.pattern), 'g')
    } catch {
      return null
    }
  }
  // Une valeur vide ou une longueur négative bloquerait toutes les réponses.
  if (rule.type === 'contains' && (typeof rule.value !== 'string' || rule.value.length === 0)) return null
  if (rule.type === 'maxLength' && !(Number.isFinite(Number(rule.value)) && Number(rule.value) > 0)) return null
  const normalized = {
    id,
    label: String(rule.label || id),
    description: String(rule.description || ''),
    severity: rule.severity === 'warn' ? 'warn' : 'error',
    triggers,
    type: rule.type,
    pattern: rule.pattern === undefined ? undefined : String(rule.pattern),
    flags,
    value: rule.value,
    message: String(rule.message || rule.label || 'Le contrôle a échoué.'),
  }
  // Ne pas ajouter enabled aux anciens fichiers qui omettent ce champ.
  if (typeof rule.enabled === 'boolean') normalized.enabled = rule.enabled
  return normalized
}

// Ignorer les règles invalides en lecture. validateConfig les décrit avant écriture.
export function normalizeConfig(input, semanticBase = undefined) {
  const config = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const rules = Array.isArray(config.rules) ? config.rules.map(normalizeRule).filter(Boolean) : []
  return {
    version: 1,
    name: typeof config.name === 'string' && config.name.trim() ? config.name.trim() : 'config',
    rules,
    semantic: normalizeSemanticConfig(config.semantic, semanticBase),
  }
}

// Une règle de même identifiant remplace toute la règle précédente.
export function mergeConfig(base, override) {
  const a = normalizeConfig(base)
  // La revue hérite champ par champ afin de conserver le modèle et son adresse.
  const b = normalizeConfig(override, a.semantic)
  const byId = new Map(a.rules.map((rule) => [rule.id, rule]))
  for (const rule of b.rules) byId.set(rule.id, rule)
  return {
    version: 1,
    name: b.name !== 'config' ? b.name : a.name,
    rules: [...byId.values()],
    semantic: b.semantic,
  }
}

// Résoudre les bases déclarées par extends. Une erreur de référence est signalée,
// mais les règles de ce niveau restent utilisables.
function readLayerConfig(path, { seen = new Set(), depth = 0 } = {}) {
  const absolute = resolve(path)
  const empty = { config: normalizeConfig(null), mode: 'merge', raw: null, error: null }
  if (depth > MAX_EXTENDS_DEPTH) {
    return { ...empty, error: 'La profondeur de extends dépasse ' + MAX_EXTENDS_DEPTH + ' niveaux dans ' + basename(absolute) }
  }
  if (seen.has(absolute)) {
    return { ...empty, error: 'Référence circulaire dans extends pour ' + basename(absolute) }
  }
  seen.add(absolute)
  if (!existsSync(absolute)) {
    return { ...empty, error: 'La cible de extends est introuvable dans ' + basename(absolute) }
  }
  let raw
  try {
    raw = JSON.parse(readFileSync(absolute, 'utf8'))
  } catch (error) {
    return { ...empty, error: 'JSON invalide dans ' + basename(absolute) + ' (' + String((error && error.message) || error) + ')' }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...empty, error: 'La configuration doit être un objet dans ' + basename(absolute) }
  }
  if (!Object.prototype.hasOwnProperty.call(raw, 'extends')) {
    // Conserver les champs absents pour l’héritage des options sémantiques.
    return { config: raw, mode: 'merge', raw, error: null }
  }
  const extended = raw.extends
  if (extended === false || extended === 'none') {
    return { config: raw, mode: 'replace', raw, error: null }
  }
  if (extended === true || extended === 'default') {
    const base = readLayerConfig(DEFAULT_GATE_PATH, { seen: new Set(seen), depth: depth + 1 })
    return { config: mergeConfig(base.config, raw), mode: 'merge', raw, error: base.error }
  }
  if (typeof extended === 'string') {
    const target = resolve(dirname(absolute), extended)
    const base = readLayerConfig(target, { seen, depth: depth + 1 })
    return { config: mergeConfig(base.config, raw), mode: 'merge', raw, error: base.error }
  }
  if (extended && typeof extended === 'object' && !Array.isArray(extended)) {
    return { config: mergeConfig(extended, raw), mode: 'merge', raw, error: null }
  }
  return { config: raw, mode: 'merge', raw, error: 'Valeur de extends invalide dans ' + basename(absolute) }
}

// Une configuration de dépôt ne peut pas envoyer le contenu vers un autre modèle.
function restrictSemantic(config, raw, beforeSemantic, layer, path, errors) {
  const requested = raw && Object.prototype.hasOwnProperty.call(raw, 'semantic') ? raw.semantic : undefined
  const disable = requested === false
    || (requested && typeof requested === 'object' && !Array.isArray(requested) && requested.enabled === false)
  const attempted = requested !== undefined && !disable
  const semantic = beforeSemantic
    ? { ...beforeSemantic, enabled: disable ? false : beforeSemantic.enabled === true }
    : { enabled: false }
  if (attempted) {
    errors.push({ layer, path, error: 'Les niveaux projet et local peuvent uniquement désactiver la revue sémantique. Seul l’utilisateur peut l’activer ou changer de modèle.' })
  }
  return { ...config, semantic }
}

// Résoudre les quatre niveaux et retourner les sources et diagnostics associés.
export function loadGateConfig({
  repo = process.cwd(),
  home = homedir(),
  env = process.env,
  defaultPath = DEFAULT_GATE_PATH,
} = {}) {
  const sources = []
  const errors = []
  let config = normalizeConfig(null)
  const layers = [
    ['default', defaultPath],
    ['user', userGatePath({ home, env })],
    ['project', projectGatePath(repo)],
    ['local', localGatePath(repo)],
  ]
  for (const [name, path] of layers) {
    if (!existsSync(path)) {
      if (name === 'default') errors.push({ layer: name, path, error: 'Le fichier des règles intégrées est introuvable.' })
      continue
    }
    const layer = readLayerConfig(path)
    if (!layer.raw) {
      errors.push({ layer: name, path, error: layer.error || 'Impossible de lire la configuration.' })
      continue
    }
    if (layer.error) errors.push({ layer: name, path, error: layer.error })
    sources.push({ name, path })
    const beforeSemantic = config.semantic
    config = layer.mode === 'replace' ? normalizeConfig(layer.config) : mergeConfig(config, layer.config)
    if (name === 'project' || name === 'local') {
      config = restrictSemantic(config, layer.raw, beforeSemantic, name, path, errors)
    }
  }
  return { config, sources, errors }
}

// Compléter uniquement les expressions livrées. Une règle de même identifiant
// modifiée par un utilisateur doit garder sa propre expression.
const bundledPatterns = new Map()
try {
  const builtins = JSON.parse(readFileSync(DEFAULT_GATE_PATH, 'utf8'))
  for (const rule of builtins.rules) bundledPatterns.set(rule.id, rule)
} catch {
  // loadGateConfig indique à l’appelant tout problème du fichier intégré.
}

function normalizeCurrent(value) {
  if (value === undefined || value === null) return null
  const text = String(value).trim().replace(/^#/, '')
  if (!/^\d+$/.test(text)) return null
  return String(Number(text))
}

function ruleMatches(rule, text, current) {
  if (rule.type === 'nonEmpty') return text.trim().length === 0
  if (rule.type === 'maxLength') return text.length > Number(rule.value || 0)
  if (rule.type === 'contains') return text.includes(String(rule.value || ''))
  if (rule.type === 'foreign-ref') {
    // Sans numéro courant, une référence externe ne peut pas être identifiée.
    const currentRef = normalizeCurrent(current)
    if (currentRef === null) return false
    const re = new RegExp(rule.pattern || '#(\\d+)', 'g')
    const refs = [...text.matchAll(re)].map((match) => (match[1] === undefined ? match[0] : match[1]))
    return refs.some((ref) => normalizeCurrent(ref) !== currentRef)
  }
  return new RegExp(rule.pattern, rule.flags || '').test(text)
}

function assertTrigger(trigger) {
  if (!TRIGGER_SET.has(trigger)) {
    throw new Error('Le déclencheur doit appartenir à ' + TRIGGERS.join(' / ') + '. Valeur reçue : ' + String(trigger))
  }
}

// Seuls les signalements de gravité error bloquent la réponse.
export function lintText(text, config, { trigger = 'issue.reply', current } = {}) {
  assertTrigger(trigger)
  const body = String(text ?? '')
  const hits = []
  const historical = importedChecks(body)
  for (const rule of normalizeConfig(config).rules) {
    // Une règle désactivée ne produit aucun avertissement.
    if (rule.enabled === false) continue
    if (!rule.triggers.includes(trigger)) continue
    const base = historical.has(rule.id) && bundledPatterns.get(rule.id)
    const fromImport = base && rule.type === 'regex' && rule.pattern === base.pattern && rule.flags === base.flags
    if (!fromImport && !ruleMatches(rule, body, current)) continue
    hits.push({ id: rule.id, label: rule.label, severity: rule.severity, message: rule.message })
  }
  return { ok: hits.every((hit) => hit.severity !== 'error'), hits }
}

// Contrôler la forme de extends sans décider ici de la réécriture d’un fichier existant.
export function validateConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'La configuration doit être un objet.' }
  }
  const hasExtends = Object.prototype.hasOwnProperty.call(input, 'extends') && input.extends !== undefined
  if (hasExtends && classifyExtends(input.extends) === EXTENDS_INVALID) {
    return { ok: false, error: 'extends accepte true, false, une chaîne ou un objet.' }
  }
  if (!Array.isArray(input.rules)) return { ok: false, error: 'rules doit être un tableau.' }
  if (input.name !== undefined && typeof input.name !== 'string') return { ok: false, error: 'name doit être une chaîne.' }
  const seen = new Set()
  for (const raw of input.rules) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'Chaque règle doit être un objet.' }
    }
    const id = String(raw.id || '')
    if (!RULE_ID_RE.test(id)) return { ok: false, error: 'Identifiant de règle invalide : ' + (id || '?') }
    if (seen.has(id)) return { ok: false, error: 'Identifiant de règle en double : ' + id }
    seen.add(id)
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
      return { ok: false, error: 'enabled doit être un booléen pour ' + id }
    }
    if (!RULE_TYPE_SET.has(raw.type)) {
      // Une règle incomplète disparaîtrait lors de la normalisation.
      return {
        ok: false,
        error: raw.type === undefined
          ? 'Renseignez le champ type de la règle ' + id + '. Pour changer enabled, fournissez la règle complète.'
          : 'Type de règle invalide pour ' + id,
      }
    }
    if (raw.severity !== undefined && raw.severity !== 'error' && raw.severity !== 'warn') {
      return { ok: false, error: 'severity accepte error ou warn pour ' + id }
    }
    if (raw.triggers !== undefined) {
      if (!Array.isArray(raw.triggers) || raw.triggers.length === 0) {
        return { ok: false, error: 'triggers doit être un tableau non vide pour ' + id }
      }
      for (const trigger of raw.triggers) {
        if (!TRIGGER_SET.has(String(trigger))) {
          return { ok: false, error: 'Déclencheur inconnu : ' + String(trigger) + ' (' + id + ')' }
        }
      }
    }
    if (raw.type === 'regex') {
      const pattern = String(raw.pattern || '')
      if (!pattern) return { ok: false, error: 'La règle regex doit définir pattern : ' + id }
      if ([...pattern].length > MAX_PATTERN_LENGTH) return { ok: false, error: 'L’expression régulière de ' + id + ' dépasse la limite de ' + MAX_PATTERN_LENGTH + ' caractères.' }
      if (raw.flags !== undefined && typeof raw.flags !== 'string') return { ok: false, error: 'flags doit être une chaîne pour ' + id }
      try {
        new RegExp(pattern, raw.flags || '')
      } catch (error) {
        return { ok: false, error: 'Expression régulière invalide pour ' + id + ' (' + String((error && error.message) || error) + ')' }
      }
    }
    if (raw.type === 'contains' && (typeof raw.value !== 'string' || raw.value.length === 0)) {
      return { ok: false, error: 'La règle contains doit définir value : ' + id }
    }
    if (raw.type === 'maxLength' && !(Number.isFinite(Number(raw.value)) && Number(raw.value) > 0)) {
      return { ok: false, error: 'La règle maxLength exige une valeur positive pour ' + id }
    }
    if (raw.type === 'foreign-ref' && raw.pattern !== undefined) {
      try {
        new RegExp(String(raw.pattern), 'g')
      } catch (error) {
        return { ok: false, error: 'Expression régulière foreign-ref invalide pour ' + id + ' (' + String((error && error.message) || error) + ')' }
      }
    }
  }
  if (input.semantic !== undefined && input.semantic !== false) {
    if (typeof input.semantic !== 'object' || Array.isArray(input.semantic)) {
      return { ok: false, error: 'semantic accepte un objet ou false.' }
    }
    if (input.semantic.enabled !== undefined && typeof input.semantic.enabled !== 'boolean') {
      return { ok: false, error: 'semantic.enabled doit être un booléen.' }
    }
    if (input.semantic.mode !== undefined && input.semantic.mode !== 'warn' && input.semantic.mode !== 'block') {
      return { ok: false, error: 'semantic.mode accepte warn ou block.' }
    }
    if (input.semantic.timeoutMs !== undefined && !(Number.isFinite(Number(input.semantic.timeoutMs)) && Number(input.semantic.timeoutMs) > 0)) {
      return { ok: false, error: 'semantic.timeoutMs doit être positif.' }
    }
    if (input.semantic.maxInputChars !== undefined && !(Number.isFinite(Number(input.semantic.maxInputChars)) && Number(input.semantic.maxInputChars) > 0)) {
      return { ok: false, error: 'semantic.maxInputChars doit être positif.' }
    }
  }
  const normalized = normalizeConfig(input)
  if (hasExtends) normalized.extends = input.extends
  return { ok: true, config: normalized }
}

// Lire le contenu brut d’un niveau pour le panneau de configuration.
export function readGateScope(scope, { repo = process.cwd(), home = homedir(), env = process.env, defaultPath = DEFAULT_GATE_PATH } = {}) {
  const path = configPathFor(scope, { repo, home, env, defaultPath })
  try {
    if (!existsSync(path)) return { path, config: null }
    return { path, config: JSON.parse(readFileSync(path, 'utf8')) }
  } catch (error) {
    return { path, config: null, error: 'JSON invalide dans ' + String((error && error.message) || error) }
  }
}

// Sous verrou interprocessus, vérifier l’héritage, sauvegarder et remplacer le fichier.
// Le propriétaire du verrou doit encore être le même au début de la sauvegarde.
// Le résultat lock.broken conserve les preuves des reprises de verrous périmés.
export function writeGateConfig(scope, config, {
  repo = process.cwd(),
  home = homedir(),
  env = process.env,
  lockTimeoutMs = DEFAULT_GATE_LOCK_TIMEOUT_MS,
  lockPollMs = DEFAULT_GATE_LOCK_POLL_MS,
  lockStaleMs = DEFAULT_GATE_LOCK_STALE_MS,
  lockGuardStaleMs = DEFAULT_GATE_GUARD_STALE_MS,
  renameAttempts = DEFAULT_GATE_RENAME_ATTEMPTS,
  renameBackoffMs = DEFAULT_GATE_RENAME_BACKOFF_MS,
  // Les tests injectent les erreurs temporaires que peut renvoyer Windows.
  rename = renameSync,
  sleep = sleepSync,
} = {}) {
  if (scope !== 'user' && scope !== 'project' && scope !== 'local') {
    throw new Error('scope accepte user, project ou local en écriture.')
  }
  const path = configPathFor(scope, { repo, home, env })
  mkdirSync(dirname(path), { recursive: true })
  const lock = acquireGateConfigLock(path, {
    timeoutMs: lockTimeoutMs,
    pollMs: lockPollMs,
    staleMs: lockStaleMs,
    guardStaleMs: lockGuardStaleMs,
    sleep,
  })
  try {
    const input = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
    // Vérifier la demande et le contenu du disque avant toute réécriture.
    const incoming = hasOwn(input, 'extends') ? classifyExtends(input.extends) : EXTENDS_ABSENT
    if (incoming === EXTENDS_SHARED || incoming === EXTENDS_INVALID) {
      throw extendsWriteError('incoming', path, input.extends)
    }
    const existing = existingExtends(path)
    if (existing.kind === EXTENDS_SHARED || existing.kind === EXTENDS_INVALID) {
      throw extendsWriteError('existing', path, existing.value)
    }
    // Conserver la valeur existante si l’appelant n’a rien précisé.
    const keepExtends = incoming === EXTENDS_KEEP
      ? { value: input.extends }
      : existing.kind === EXTENDS_KEEP
        ? { value: existing.value }
        : null
    const checked = validateConfig(config)
    if (!checked.ok) throw new Error(checked.error)
    const normalized = checked.config
    const output = {
      version: normalized.version,
      name: normalized.name,
      ...(keepExtends ? { extends: keepExtends.value } : {}),
      rules: normalized.rules,
      semantic: normalized.semantic,
    }
    const tmp = path + '.tmp-' + process.pid + '-' + Date.now()
    try {
      // Un ancien propriétaire ne doit jamais écraser le travail de son successeur.
      lock.assertOwner()
      if (existsSync(path)) copyFileSync(path, path + '.bak')
      writeFileSync(tmp, JSON.stringify(output, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
      renameWithRetry(tmp, path, { attempts: renameAttempts, backoffMs: renameBackoffMs, rename, sleep })
    } catch (error) {
      try {
        if (existsSync(tmp)) unlinkSync(tmp)
      } catch {
        // Conserver l’erreur d’origine.
      }
      throw error
    }
    return { path, config: output, lock: { path: lock.path, waitedMs: lock.waitedMs, broken: lock.broken } }
  } finally {
    lock.release()
  }
}

// Service autonome utilisé si DSH ne fournit pas de service de contrôle.
export function createGate({
  id = 'dsh-gate',
  version = PACKAGE_VERSION,
  repo,
  config,
  semantic = true,
  semanticOptions = {},
  locale,
  ...loadOptions
} = {}) {
  return {
    id,
    version,
    async check(input = {}) {
      const trigger = input.trigger === undefined ? 'issue.reply' : input.trigger
      assertTrigger(trigger)
      const text = String(input.text ?? '')
      const current = input.current
      const displayLocale = input.locale ?? semanticOptions.locale ?? locale
      const loaded = config !== undefined
        ? { config: normalizeConfig(config), sources: [], errors: [] }
        : loadGateConfig({ ...loadOptions, repo: input.repo || repo || process.cwd() })
      const deterministic = lintText(text, loaded.config, { trigger, current })
      const hits = [...deterministic.hits]
      let semanticResult = { skipped: true }
      const semanticEnabled = Boolean(loaded.config.semantic && loaded.config.semantic.enabled === true)
      if (semantic !== false && semanticEnabled && SEMANTIC_TRIGGER_SET.has(trigger)) {
        if (!deterministic.ok) {
          // Les échecs déterministes interdisent tout transfert du texte au modèle.
          semanticResult = {
            skipped: true,
            reason: 'Un contrôle déterministe a bloqué le texte. Le modèle n’a pas été sollicité.',
            ...(displayLocale === 'fr' ? { displayReason: 'Un contrôle déterministe a bloqué le texte. Le modèle n’a pas été sollicité.' } : {}),
          }
        } else {
          semanticResult = await semanticReview(text, loaded.config, { trigger, current, ...semanticOptions, locale: displayLocale })
          hits.push(...(semanticResult.hits || []))
        }
      }
      return {
        ok: hits.every((hit) => hit.severity !== 'error'),
        hits,
        semantic: semanticResult,
      }
    },
  }
}
