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
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = process.argv[2] || 'MYCF711/dsh-GOkifu-compact'

// Vérifier la disponibilité de gh et de sa connexion avant d’attribuer un échec au scénario.
try {
  execFileSync('gh', ['auth', 'status'], { stdio: 'pipe' })
} catch {
  console.log('SKIP gh indisponible ou déconnecté. Exécuter gh auth login.')
  process.exit(0)
}
const realSetInterval = globalThis.setInterval
const realSetTimeout = globalThis.setTimeout
const realClearInterval = globalThis.clearInterval

let failures = 0
const report = (name, ok, extra = '') => {
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : ''))
  if (!ok) failures += 1
}

// Capturer les routes, les minuteurs et les messages followup dans un contexte de test.
async function boot({ tag }) {
  const stateDir = mkdtempSync(join(tmpdir(), 'zhuli-smoke-' + tag + '-'))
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
    return new Promise((resolve) => {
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
      route.handler(req, res)
    })
  }

  return { stateDir, call, followups }
}

const readState = (stateDir) => JSON.parse(readFileSync(join(stateDir, 'watchers.json'), 'utf8'))

// Scénario A. Observer sans réveiller et appliquer le filtre d’étiquettes.
console.log('A. Observation avec filtrage par étiquette')
{
  const host = await boot({ tag: 'a' })
  await host.call('/session-superagent/watch', {
    method: 'POST',
    body: {
      repo: REPO,
      sessionId: 'smoke-session',
      intervalSec: 3600,
      observe: true,
      // Choisir une étiquette absente du dépôt pour exclure tous les éléments.
      filters: { labels: ['ai-fix'], skipClosed: false, skipBots: false, skipDrafts: false },
    },
  })
  // Attendre la fin du premier cycle asynchrone lancé automatiquement par startWatcher.
  await new Promise((resolve) => realSetTimeout(resolve, 7000))

  const entry = Object.values(readState(host.stateDir).watchers)[0]
  const projected = JSON.parse((await host.call('/session-superagent/state')).text).watchers[0] || {}
  report('Aucun réveil pendant l’observation.', host.followups.length === 0, 'followups=' + host.followups.length)
  report('Journal de filtrage enregistré', (entry.filteredLog || []).length > 0, 'Total = ' + (entry.filteredLog || []).length)
  report('Motif de filtrage lisible', (entry.filteredLog || []).every((e) => typeof e.reason === 'string' && e.reason.length > 0))
  report('Lecture du journal par /state', (projected.filteredLog || []).length > 0)
  report('Vérification vide, ancien report effacé', !projected.lastDeferred)
  rmSync(host.stateDir, { recursive: true, force: true })
}

// Scénario B. Contrôler le réveil et la copie de travail isolée.
console.log('')
console.log('B. Réveil et copie de travail isolée')
{
  const workdir = mkdtempSync(join(tmpdir(), 'zhuli-repo-'))
  const git = (...args) => execFileSync('git', ['-C', workdir, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('-c', 'user.name=smoke', '-c', 'user.email=smoke@test', 'commit', '-q', '--allow-empty', '-m', 'init')

  const host = await boot({ tag: 'b' })
  await host.call('/session-superagent/watch', {
    method: 'POST',
    body: {
      repo: REPO,
      sessionId: 'smoke-session',
      intervalSec: 3600,
      isolated: true,
      workdir,
      goal: 'Traiter les tickets de widget',
      filters: { skipClosed: false, skipBots: false, skipDrafts: false },
    },
  })
  await new Promise((resolve) => realSetTimeout(resolve, 9000))

  const entry = Object.values(readState(host.stateDir).watchers)[0]
  const first = host.followups[0]
  const text = (first && first.content && first.content[0] && first.content[0].text) || ''

  report('Un réveil', host.followups.length === 1, 'followups=' + host.followups.length)
  report('Titre du réveil conforme', text.includes('[SuperAgent]'), text.slice(0, 24).replace(/\n/g, ' '))
  report('Numéro présent', /#\d+/.test(text))
  report('Objectif présent', text.includes('Objectif de cette veille : Traiter les tickets de widget'))
  report('Chemin de travail présent', /\.dsh-zhuli/.test(text))
  report('Copie de travail créée', !!(entry.lastWorktree && existsSync(entry.lastWorktree)), String(entry.lastWorktree || ''))
  report('Une copie sous .dsh-zhuli', (() => {
    try { return readdirSync(join(workdir, '.dsh-zhuli')).length === 1 } catch { return false }
  })())

  console.log('  Aperçu du message ')
  for (const line of text.split(String.fromCharCode(10))) console.log('    ' + line.slice(0, 100))

  // Retirer la copie de travail, la branche et le dépôt temporaire.
  try {
    if (entry.lastWorktree) git('worktree', 'remove', '--force', entry.lastWorktree)
    for (const line of execFileSync('git', ['-C', workdir, 'branch', '--list', 'zhuli/*'], { encoding: 'utf8' }).split(String.fromCharCode(10))) {
      const name = line.replace('*', '').trim()
      if (name) git('branch', '-D', name)
    }
  } catch {}
  rmSync(host.stateDir, { recursive: true, force: true })
  rmSync(workdir, { recursive: true, force: true })
}

globalThis.setInterval = realSetInterval
globalThis.clearInterval = realClearInterval
console.log('')
console.log(failures === 0 ? 'Tous les contrôles ont réussi' : failures + ' échecs')
if (failures > 0) process.exit(1)
