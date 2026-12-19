#!/usr/bin/env node
// Contrôler le contenu depuis un fichier ou l’entrée standard.
// Les codes 0, 1 et 2 indiquent une réussite, un blocage et une erreur d’utilisation.
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  SEMANTIC_TRIGGERS,
  TRIGGERS,
  lintText,
  loadGateConfig,
  validateConfig,
} from '../lib/index.js'
import { semanticReview } from '../lib/semantic.js'

const USAGE = [
  'Utilisation : dsh-gate --trigger <déclencheur> --body-file <fichier|-> [options]',
  '',
  '  --trigger    ' + TRIGGERS.join(' | '),
  '  --body-file  Fichier contenant le texte à contrôler, ou - pour lire l’entrée standard.',
  '  --current    Numéro du ticket ou de la PR. Sans numéro, la règle foreign-ref est ignorée.',
  '  --repo       Répertoire du dépôt où chercher .superagent/gates.json et gates.local.json.',
  '  --config     Utiliser un fichier de configuration unique.',
  '  --semantic   Demander la revue sémantique sur merge et release si le modèle est activé.',
  '  --locale     Option de compatibilité. L’affichage est toujours en français.',
  '  --json       Afficher le résultat au format JSON.',
  '  --help       Afficher cette aide.',
  '',
  'Codes de sortie : 0 accepté, 1 bloqué, 2 erreur d’utilisation, de configuration ou de lecture.',
].join('\n')

class UsageError extends Error {}

function parseArgs(argv) {
  const options = {
    locale: '',
    invalidArg: null,
    trigger: '',
    bodyFile: '',
    current: undefined,
    repo: process.cwd(),
    config: '',
    json: false,
    semantic: false,
    help: false,
  }
  const valueFlags = new Set(['--trigger', '--body-file', '--current', '--repo', '--config', '--locale'])
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (arg === '--json') {
      options.json = true
      continue
    }
    if (arg === '--semantic') {
      options.semantic = true
      continue
    }
    const equal = arg.indexOf('=')
    if (equal !== -1 && valueFlags.has(arg.slice(0, equal))) {
      const name = arg.slice(0, equal)
      const value = arg.slice(equal + 1)
      assignOption(options, name, value)
      continue
    }
    if (valueFlags.has(arg)) {
      const value = argv[index + 1]
      if (value === undefined || (arg === '--locale' && (!value || value.startsWith('--')))) {
        options.invalidArg ??= { flag: arg, missing: true }
        continue
      }
      index += 1
      assignOption(options, arg, value)
      continue
    }
    options.invalidArg ??= { flag: arg, missing: false }
  }
  return options
}

function assignOption(options, name, value) {
  if (name === '--locale') {
    if (value) options.locale = value
    else options.invalidArg ??= { flag: name, missing: true }
  } else if (name === '--trigger') options.trigger = value
  else if (name === '--body-file') options.bodyFile = value
  else if (name === '--current') options.current = value
  else if (name === '--repo') options.repo = value
  else if (name === '--config') options.config = value
}

function readStdin() {
  return new Promise((resolvePromise, reject) => {
    const chunks = []
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => chunks.push(chunk))
    process.stdin.on('end', () => resolvePromise(chunks.join('')))
    process.stdin.on('error', reject)
  })
}

async function readBody(bodyFile) {
  if (!bodyFile) throw new UsageError('Indiquez --body-file ou utilisez - pour lire l’entrée standard.')
  if (bodyFile === '-') return readStdin()
  return readFile(bodyFile)
}

function readFile(path) {
  try {
    return readFileSync(resolve(path), 'utf8')
  } catch (error) {
    throw new UsageError('Lecture impossible pour « ' + path + ' » (' + (error.code || error.message) + ').')
  }
}

function printHuman({ ok, trigger, hits, semantic }) {
  const errors = hits.filter(hit => hit.severity === 'error').length
  const count = errors || hits.length
  const detail = count === 0 ? 'aucune règle déclenchée'
    : errors ? count + (count === 1 ? ' erreur bloquante' : ' erreurs bloquantes')
      : count + (count === 1 ? ' avertissement' : ' avertissements')
  console.log((ok ? 'PASS ' : 'FAIL ') + trigger + '  ' + detail)
  for (const hit of hits) {
    const severity = hit.severity === 'warn' ? 'avertissement' : 'erreur'
    console.log('  [' + severity + '] ' + hit.id + ' ' + hit.label + ' : ' + hit.message)
  }
  if (semantic.warning) console.log('  [revue sémantique] ' + semantic.warning)
}

async function main(argv) {
  const options = parseArgs(argv)
  if (options.invalidArg) {
    const { flag, missing } = options.invalidArg
    if (missing) throw new UsageError('Valeur manquante pour ' + flag + '.')
    throw new UsageError('Option inconnue : ' + flag)
  }
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  if (!options.trigger) throw new UsageError('L’option --trigger est obligatoire.')
  if (!TRIGGERS.includes(options.trigger)) {
    throw new UsageError('Déclencheur inconnu « ' + options.trigger + ' ». Valeurs possibles : ' + TRIGGERS.join(' / ') + '.')
  }
  if (options.current !== undefined && !/^\d+$/.test(String(options.current))) {
    throw new UsageError('--current doit être un numéro entier positif ou nul.')
  }
  const text = await readBody(options.bodyFile)
  let config
  if (options.config) {
    const raw = readFile(options.config)
    let input
    try {
      input = JSON.parse(raw)
    } catch {
      throw new UsageError('Le fichier « ' + options.config + ' » contient du JSON invalide.')
    }
    const checked = validateConfig(input)
    if (!checked.ok) throw new UsageError('Configuration invalide. ' + checked.error)
    config = checked.config
  } else {
    const repo = resolve(options.repo)
    const loaded = loadGateConfig({ repo })
    // #119 : une couche trouvée (fichier présent) mais illisible ou en JSON invalide doit
    // échouer en 2 avec un diagnostic (texte ET sortie JSON) ; une couche facultative
    // absente (fichier introuvable) conserve le comportement normal.
    const bad = loaded.errors.filter((e) => e && existsSync(e.path))
    if (bad.length > 0) {
      const first = bad[0]
      const message = 'Couche de configuration « ' + first.layer + ' » (' + first.path + ') : ' + first.error
      if (options.json) console.log(JSON.stringify({ ok: false, code: 2, error: message }, null, 2))
      throw new UsageError(message)
    }
    config = loaded.config
  }
  const deterministic = lintText(text, config, { trigger: options.trigger, current: options.current })
  const hits = [...deterministic.hits]
  let semantic = { skipped: true }
  const semanticEnabled = Boolean(config.semantic && config.semantic.enabled === true)
  if (SEMANTIC_TRIGGERS.includes(options.trigger) && (options.semantic || semanticEnabled)) {
    if (!deterministic.ok) {
      semantic = { skipped: true, reason: 'Un contrôle déterministe a bloqué le texte. Le modèle n’a pas été sollicité.' }
    } else {
      semantic = await semanticReview(text, config, { trigger: options.trigger, current: options.current, locale: 'fr' })
      hits.push(...(semantic.hits || []))
    }
  }
  const ok = hits.every((hit) => hit.severity !== 'error')
  const result = { ok, trigger: options.trigger, current: options.current === undefined ? null : options.current, hits, semantic }
  if (options.json) console.log(JSON.stringify(result, null, 2))
  else printHuman(result)
  return ok ? 0 : 1
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error) => {
    const message = error instanceof UsageError ? error.message : String((error && error.message) || error)
    console.error('gate: ' + message)
    process.exitCode = 2
  },
)
