// Tester le suivi dans le processus avec un contexte simulé et des répertoires d’état temporaires. Ce scénario
// effectue de vraies lectures sur GitHub et crée une copie de travail Git locale.
// Le premier cas observe et filtre sans réveil. Le second contrôle l’appel à followup, son contenu et la création
// du dossier isolé.
// node scripts/smoke-observe.mjs [propriétaire/dépôt]

// Réserver ces lectures au contexte explicitement activé pour l’essai sur hôte. Signaler une exécution ignorée si
// le contexte manque.
if (process.env.DSH_SMOKE_HOST !== '1') {
  console.log('SKIP Relancer dans un hôte de test avec DSH_SMOKE_HOST=1.')
  process.exit(0)
}

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const REPO = process.argv[2] || 'franckbouda/dsh-session-superagent'

// Vérifier la disponibilité de gh et de sa connexion avant d’attribuer un échec au scénario.
try {
  execFileSync('gh', ['auth', 'status'], { stdio: 'pipe', timeout: 15000 })
} catch {
  console.log('SKIP gh indisponible ou déconnecté. Exécuter gh auth login.')
  process.exit(0)
}
const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
const root = mkdtempSync(join(tmpdir(), 'zhuli-smoke-'))

class SmokeError extends Error {}

let failures = 0
const report = (name, ok, extra = '') => {
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : ''))
  if (!ok) failures += 1
}

// Capturer les routes, les minuteurs et les messages followup dans un contexte de test.
async function boot({ tag }) {
  const stateDir = mkdtempSync(join(root, tag + '-'))
  process.env.DSH_SUPERAGENT_STATE = stateDir
  globalThis.setInterval = () => ({ unref() {} })
  globalThis.clearInterval = () => {}

  // Recharger le module pour que chaque scénario bénéficie de son propre répertoire d’état.
  const mod = await import('../lib/index.js?smoke=' + tag)
  const routes = new Map()
  const followups = []
  const agent = { status: 'idle', followup: (message) => followups.push(message) }
  const ctx = {
    tools: { register() {} },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
    agents: { get: (id) => (id === 'smoke-session' ? agent : undefined) },
    get: () => null,
    on() {},
    effect: (fn) => fn(),
  }
  mod.apply(ctx)

  const call = (path, { method = 'GET', body } = {}) => {
    const route = routes.get(path)
    if (!route) throw new Error('Route introuvable : ' + path)
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? '' : JSON.stringify(body)
      const req = {
        method,
        url: path,
        headers: { 'content-type': 'application/json' },
        on(event, handler) {
          if (event === 'data') handler(Buffer.from(payload))
          if (event === 'end') handler()
          return req
        },
      }
      let status = 200
      const res = {
        set statusCode(value) { status = value },
        get statusCode() { return status },
        setHeader() {},
        end(text) { resolve({ status, text: text || '' }) },
      }
      Promise.resolve(route.handler(req, res)).catch(reject)
    })
  }

  return { stateDir, call, followups }
}

// Le premier sondage est décalé. Une fois le worktree créé, il reste encore
// des lectures sur la forge et la fenêtre de regroupement avant le réveil.
async function firstCycle(host, options) {
  const response = await host.call('/session-superagent/watch', {
    method: 'POST',
    body: {
      repo: REPO,
      sessionId: 'smoke-session',
      intervalSec: 3600,
      ...options,
      filters: { skipClosed: false, skipBots: false, skipDrafts: false, ...options.filters },
    },
  })
  const { ok, id } = JSON.parse(response.text)
  if (response.status !== 200 || !ok || !id) throw new SmokeError('Création de la veille impossible.')

  while (true) {
    const state = JSON.parse(readFileSync(join(host.stateDir, 'watchers.json'), 'utf8'))
    const entry = state.watchers[id]
    if (!entry || entry.lastError || entry.history?.at(-1)?.ok === false) {
      throw new SmokeError('Échec du premier sondage ou de la remise.')
    }
    if (options.observe && entry.lastPoll) {
      if (!entry.filteredLog?.length) throw new SmokeError('Aucun filtrage enregistré au premier sondage.')
      return entry
    }
    if (!options.observe && host.followups.length && entry.history?.at(-1)?.ok === true && Number.isFinite(Date.parse(entry.lastWake))) {
      return entry
    }
    await wait(100)
  }
}

async function observe() {
  const host = await boot({ tag: 'a' })
  // Une étiquette propre à cet essai évite de dépendre de celles du dépôt.
  const label = 'smoke-' + randomUUID().slice(0, 12)
  const entry = await firstCycle(host, { observe: true, filters: { labels: [label] } })
  const response = await host.call('/session-superagent/state')
  const projected = JSON.parse(response.text).watchers.find(w => w.id === entry.id)
  const silent = entry.observe && !entry.lastWake && !entry.lastBatch?.length && host.followups.length === 0
  const filtered = entry.filterCounts?.['étiquettes attendues : ' + label] > 0
  report('Aucun réveil pendant l’observation.', silent, 'followups=' + host.followups.length)
  report('Journal de filtrage enregistré', filtered, 'Total = ' + entry.filteredLog.length)
  report('Motif de filtrage lisible', entry.filteredLog.every(e => typeof e.reason === 'string' && e.reason.length > 0))
  report('Lecture du journal par /state', response.status === 200 && projected?.filteredLog?.length > 0)
  report('Vérification vide, ancien report effacé', projected?.lastDeferred === null)
}

async function deliver() {
  const workdir = mkdtempSync(join(root, 'repo-'))
  const git = (...args) => execFileSync('git', ['-C', workdir, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('-c', 'user.name=smoke', '-c', 'user.email=smoke@test', 'commit', '-q', '--allow-empty', '-m', 'init')

  const host = await boot({ tag: 'b' })
  const goal = 'Traiter les tickets de widget'
  const entry = await firstCycle(host, { isolated: true, workdir, goal })
  const text = host.followups[0]?.content?.[0]?.text || ''
  const lines = text.split('\n')

  report('Un réveil confirmé', host.followups.length === 1 && entry.history.length === 1, 'followups=' + host.followups.length)
  report('Titre du réveil conforme', text.startsWith('[SuperAgent] ' + entry.repo + ' '))
  report('Numéro présent', lines.some(line => line.startsWith('#' + entry.lastWakeItem?.number + ' [')))
  report('Objectif présent', lines.includes('Objectif : ' + goal))
  report('Chemin de travail présent', !!entry.lastWorktree && text.includes(entry.lastWorktree))
  report('Copie de travail créée', !!entry.lastWorktree && existsSync(entry.lastWorktree))
  report('Une copie sous .dsh-zhuli', (() => {
    try { return readdirSync(join(workdir, '.dsh-zhuli')).length === 1 } catch { return false }
  })())
}

// Le preflight accorde 180 s à l’ensemble. Borner chaque scénario, y compris
// les routes asynchrones. Ne jamais afficher le message ni les données de la forge.
async function runScenario(title, scenario) {
  console.log(title)
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new SmokeError('Scénario non confirmé sous 70 s.')), 70000)
  })
  try {
    await Promise.race([scenario(), deadline])
  } finally {
    clearTimeout(timer)
  }
}

try {
  await runScenario('A. Observation avec filtrage par étiquette', observe)
  await runScenario('B. Réveil et copie de travail isolée', deliver)
} catch (error) {
  report(error instanceof SmokeError ? error.message : 'Erreur pendant le scénario.', false)
} finally {
  globalThis.setInterval = realSetInterval
  globalThis.clearInterval = realClearInterval
  // Le dépôt jetable, sa branche, le worktree et les deux états sont dans ce dossier.
  rmSync(root, { recursive: true, force: true })
}
console.log('')
console.log(failures === 0 ? 'Tous les contrôles ont réussi' : failures + ' échecs')
if (failures > 0) process.exit(1)
