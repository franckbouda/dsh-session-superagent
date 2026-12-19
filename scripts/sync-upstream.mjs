#!/usr/bin/env node
// Suivi en lecture seule du dépôt d’origine. Le registre est revu par PR.
// Le rapport ne charge ni n’exécute le code reçu. Voir docs/suivi-amont.fr.md.
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const DEFAULT_UPSTREAM_URL = 'https://github.com/MYCF711/dsh-session-superagent.git'
export const DEFAULT_UPSTREAM_BRANCH = 'main'

const CJK = /\p{Script=Han}/u

/**
 * Payload GitHub « compare » → forme normalisée.
 * Accepte la réponse API (status/ahead_by/behind_by/commits/files) comme un
 * objet local déjà normalisé ; les entrées cassées ne jettent jamais.
 */
export function parseCompare(payload) {
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
  const commits = (Array.isArray(p.commits) ? p.commits : []).map((c) => {
    const commit = c && typeof c === 'object' ? c : {}
    const sha = String(commit.sha || '')
    const raw = String((commit.commit && commit.commit.message) || commit.message || '')
    return { sha, message: raw.split('\n')[0] }
  })
  const files = (Array.isArray(p.files) ? p.files : []).map((f) => {
    const file = f && typeof f === 'object' ? f : {}
    return {
      filename: String(file.filename || ''),
      status: String(file.status || 'modified'),
      additions: Number(file.additions) || 0,
      deletions: Number(file.deletions) || 0,
    }
  })
  return {
    status: String(p.status || 'unknown'),
    aheadBy: Number(p.ahead_by) || 0,
    behindBy: Number(p.behind_by) || 0,
    commits,
    files,
  }
}
/**
 * Chaînes littérales codées en dur contenant du zh, avec numéros de ligne.
 * Heuristique v1 (documentée dans l’issue #6) : tout littéral entre quotes
 * (simple, double, backtick) contenant au moins un han, sur une seule ligne.
 * Les templates multi-lignes ne sont pas extraits — le portage reste humain,
 * mieux vaut une liste complète que faussement fine.
 */
export function extractHardcodedStrings(source) {
  const text = String(source ?? '')
  const out = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const pattern = /'([^']*)'|\x22([^\x22]*)\x22|`([^`]*)`/g
    let m
    while ((m = pattern.exec(line)) !== null) {
      const value = m[1] ?? m[2] ?? m[3] ?? ''
      if (!CJK.test(value)) continue
      out.push({ line: i + 1, text: value })
    }
  }
  return out
}

/**
 * Marque les chaînes extraites qui existent à l’identique dans la version
 * fork du fichier. Cet indice lexical ne prouve aucune équivalence fonctionnelle.
 */
export function markInFork(strings, forkSource) {
  const forkText = String(forkSource ?? '')
  return (Array.isArray(strings) ? strings : []).map((s) => ({ ...s, inFork: forkText.includes(s.text) }))
}

/** Rapport structuré (JSON du mode --json + base du rendu). */
export function buildReport({ behindBy = 0, aheadBy = 0, commits = [], fileReports = [], error = null } = {}) {
  const files = Array.isArray(fileReports) ? fileReports : []
  let totalStrings = 0
  let translatable = 0
  for (const f of files) {
    const strings = Array.isArray(f.strings) ? f.strings : []
    totalStrings += strings.length
    translatable += strings.filter((s) => s && s.inFork).length
  }
  return {
    behindBy: Number(behindBy) || 0,
    aheadBy: Number(aheadBy) || 0,
    commits: Array.isArray(commits) ? commits : [],
    files,
    error: error || null,
    summary: {
      filesChanged: files.length,
      hardcodedStrings: totalStrings,
      translatableWithoutConflict: translatable,
    },
  }
}

const REPOSITORY = DEFAULT_UPSTREAM_URL.slice(0, -4)
const SHA = /^[a-f0-9]{40}$/
const decisions = new Set(['reprendre', 'adapter', 'déjà couvert', 'différer', 'écarter'])
const categories = ['sécurité', 'données', 'compatibilité DSH', 'forges', 'ergonomie', 'documentation']
const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0
const validNames = (names) => Array.isArray(names) && names.every(nonEmpty)
const validPr = (value) => value === null || (Number.isSafeInteger(value) && value > 0)

function readJson(path, name) {
  let text
  try { text = readFileSync(path, 'utf8') } catch { throw new Error(name + ' illisible.') }
  try { return JSON.parse(text) } catch { throw new Error(name + ' au format JSON invalide.') }
}

export function validateRegistry(registry, branch = DEFAULT_UPSTREAM_BRANCH) {
  if (registry?.schemaVersion !== 1 || registry.repository !== REPOSITORY || registry.branch !== branch ||
      !SHA.test(registry.baseSha) || !SHA.test(registry.reviewedSha) || !Array.isArray(registry.entries)) {
    throw new Error('Registre invalide. Vérifiez le dépôt, la branche et les bornes de la revue.')
  }
  const seen = new Set()
  for (const [index, e] of registry.entries.entries()) {
    if (!SHA.test(e?.sha) || seen.has(e.sha) || !categories.includes(e.category) ||
        !decisions.has(e.decision) || ![e.author, e.impact, e.reason, e.tests].every(nonEmpty) ||
        !validNames(e.coauthors) || !validPr(e.pr) || !Array.isArray(e.dependencies) ||
        !e.dependencies.every((sha) => seen.has(sha))) {
      throw new Error('Décision amont ' + (index + 1) + ' invalide, en double ou sans dépendance antérieure.')
    }
    seen.add(e.sha)
  }
  if (registry.reviewedSha !== (registry.entries.at(-1)?.sha ?? registry.baseSha)) {
    throw new Error('Le dernier SHA examiné ne correspond pas à la dernière décision.')
  }
  return registry
}

// Les données de la forge servent au tri. Seule une revue peut retenir un changement.
export function classifyChanges(files) {
  const subject = files.join('\n')
  const rules = [
    /secur|redact|token|auth|trust|credential|permission|\.github\/workflows/i,
    /state|migrat|storage|outbox|watermark|cursor|watch\.js/i,
    /dsh|session|host|cordis|lib\/index\.js|package\.json/i,
    /gitlab|github|gitee|gh-format|repo-scan|pr-watch|pipeline/i,
    /client\.js|ui-|panel|\.css$/im,
    /docs\/|\.md$/im,
  ]
  const found = categories.filter((_, i) => rules[i].test(subject))
  return found.length ? found : ['à classer']
}

function flagValue(argv, flag, fallback) {
  const i = argv.indexOf(flag)
  if (i < 0) return fallback
  if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('Valeur manquante pour ' + flag + '.')
  return argv[i + 1]
}

// Les erreurs brutes de Git peuvent contenir une URL privée. Ne pas les recopier.
function gitClient(cwd) {
  function git(args, message = 'Lecture de l’historique Git impossible.', accepted = [0]) {
    const result = spawnSync('git', ['--literal-pathspecs', ...args], {
      cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    if (result.error || !accepted.includes(result.status)) throw new Error(message)
    return result.stdout
  }
  git.sha = (ref) => {
    const sha = git(['rev-parse', '--verify', ref + '^{commit}']).trim()
    if (!SHA.test(sha)) throw new Error('Identifiant de commit Git invalide.')
    return sha
  }
  git.isAncestor = (base, tip) => git(['merge-base', base, tip], 'Historique incomplet.', [0, 1, 128]).trim() === base
  return git
}

function history(git, range) {
  // Les noms des coauteurs sont utiles à l’attribution. Ne pas publier leurs adresses.
  const format = '%H%x00%P%x00%an%x00%(trailers:key=Co-authored-by,valueonly,separator=%x1f)%x00%s'
  const fields = git(['log', '--reverse', '--topo-order', '-z', '--format=' + format, range]).split('\0')
  const entries = []
  for (let i = 0; i < fields.length - 1; i += 5) {
    const [sha, parents, author, trailers, subject] = fields.slice(i, i + 5)
    const coauthors = trailers.split('\x1f').map((s) => s.replace(/<[^>]*>/g, '').trim())
    const pr = subject.match(/^Merge pull request #(\d+)\b/) || subject.match(/\(#(\d+)\)\s*$/)
    entries.push({
      sha, parents: parents.split(' '), author, coauthors: [...new Set(coauthors.filter((n) => n && n !== author))],
      pr: pr ? Number(pr[1]) : null,
    })
  }
  return entries
}

function withLinks(entry) {
  return { ...entry, url: REPOSITORY + '/commit/' + entry.sha, pullRequest: entry.pr ? REPOSITORY + '/pull/' + entry.pr : null }
}

function verifiedDecisions(git, registry) {
  const { baseSha, reviewedSha, entries } = registry
  if (!git.isAncestor(baseSha, reviewedSha)) throw new Error('La base du registre ne précède pas le dernier examen.')
  const actual = history(git, baseSha + '..' + reviewedSha)
  const recorded = new Map(entries.map((e) => [e.sha, e]))
  if (actual.length !== recorded.size) throw new Error('Le registre ne couvre pas tous les commits examinés.')
  for (const { sha, author, coauthors, pr } of actual) {
    const note = recorded.get(sha)
    if (!note || author !== note.author || coauthors.length !== note.coauthors.length ||
        !coauthors.every((name) => note.coauthors.includes(name)) || (pr && note.pr !== pr)) {
      throw new Error('Décision absente ou attribution incorrecte pour ' + sha.slice(0, 12) + '.')
    }
  }
  return entries.map(withLinks)
}

function changes(git, fork, reviewedSha, observedSha) {
  const commits = history(git, reviewedSha + '..' + observedSha)
  if (!commits.length) return []
  // cherry ignore les fusions et les commits déjà accessibles dans le fork.
  // Une reprise ensuite annulée doit rester visible, même avec un patch identique.
  const equivalents = new Set(git(['cherry', fork, observedSha, reviewedSha])
    .split('\n').filter((s) => s.startsWith('- ')).map((s) => s.slice(2)))
  const pending = new Set(commits.map((c) => c.sha))
  return commits.map((c) => {
    const files = git(['diff', '--name-only', '--no-renames', '-z', c.parents[0], c.sha]).split('\0').filter(Boolean)
    const tests = files.filter((f) => /(^|\/)tests?\/|\.test\.|^scripts\/(verify|audit|check)/.test(f))
    const changed = files.length
      ? new Set(git(['diff', '--name-only', '--no-renames', '-z', fork, c.sha, '--', ...files]).split('\0').filter(Boolean))
      : new Set()
    return withLinks({
      ...c, files, tests, categories: classifyChanges(files),
      dependencies: c.parents.filter((sha) => pending.has(sha)), decision: null,
      evidence: {
        inHistory: git.isAncestor(c.sha, fork),
        samePatch: c.parents.length > 1 ? null : equivalents.has(c.sha),
        sameContent: files.length ? changed.size === 0 : null,
        sameTests: tests.length ? tests.every((file) => !changed.has(file)) : null,
      },
    })
  })
}

// Conserver les anciens chemins pour les renommages. Un fichier absent du fork
// est normal, un objet référencé mais illisible interrompt le rapport.
function changedFiles(git, fork, range) {
  const fields = git(['diff', '--find-renames', '--name-status', '-z', range]).split('\0')
  const forkPaths = new Set(git(['ls-tree', '-r', '-z', '--name-only', fork]).split('\0'))
  const read = (ref, path) => git(['show', ref + ':' + path], 'Lecture impossible du contenu d’un fichier comparé.')
  const reports = []
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i++]
    const oldName = /^[RC]/.test(status) ? fields[i++] : null
    const filename = fields[i++]
    if (!filename) throw new Error('Liste des fichiers Git incomplète.')
    const path = forkPaths.has(filename) ? filename : oldName
    const source = status === 'D' ? '' : read(range.split('..')[1], filename)
    const local = path && forkPaths.has(path) ? read(fork, path) : ''
    const strings = source.includes('\0') ? [] : markInFork(extractHardcodedStrings(source), local)
    reports.push({ filename, oldName, status, strings })
  }
  return reports
}

export async function runReport({ cwd = process.cwd(), argv = [] } = {}) {
  const report = {
    schemaVersion: 1, status: 'collection-error', observedSha: null, reviewedSha: null,
    previousSha: null, forkSha: null, decisions: [], ...buildReport(),
  }
  try {
    const url = flagValue(argv, '--upstream', process.env.UPSTREAM_URL || DEFAULT_UPSTREAM_URL)
    const branch = flagValue(argv, '--branch', process.env.UPSTREAM_BRANCH || DEFAULT_UPSTREAM_BRANCH)
    const registryFile = flagValue(argv, '--registry', url === DEFAULT_UPSTREAM_URL ? 'scripts/suivi-amont.json' : null)
    const registry = registryFile && validateRegistry(readJson(resolve(cwd, registryFile), 'Registre'), branch)
    report.reviewedSha = registry?.reviewedSha ?? null
    const previous = flagValue(argv, '--previous', null)
    if (previous) {
      const last = readJson(resolve(cwd, previous), 'Rapport précédent')
      if (last?.schemaVersion !== 1 || !['changes', 'unchanged'].includes(last.status) || !SHA.test(last.observedSha)) {
        throw new Error('Dernière observation invalide ou incomplète.')
      }
      report.previousSha = last.observedSha
    }
    const git = gitClient(cwd)
    const ref = 'refs/heads/' + branch
    git(['check-ref-format', ref], 'Nom de branche invalide.')
    report.forkSha = git.sha('HEAD')
    git(['fetch', '--no-tags', '--no-recurse-submodules', '--quiet', '--', url, ref],
      'Collecte impossible. Vérifiez la disponibilité du dépôt amont et de la branche.')
    report.observedSha = git.sha('FETCH_HEAD')
    const { forkSha, reviewedSha, previousSha, observedSha } = report
    report.status = 'partial'
    if ([reviewedSha, previousSha].some((sha) => sha && !git.isAncestor(sha, observedSha))) {
      report.status = 'rewritten'
      throw new Error('Historique amont réécrit ou incomplet. Vérifiez les références avant de poursuivre la revue.')
    }
    if (registry) report.decisions = verifiedDecisions(git, registry)
    const base = reviewedSha || git(['merge-base', forkSha, observedSha], 'Aucune base commune avec le fork.').trim()
    const [aheadBy, behindBy] = git(['rev-list', '--left-right', '--count', forkSha + '...' + observedSha]).trim().split(/\s+/).map(Number)
    const commits = changes(git, forkSha, base, observedSha)
    const fileReports = commits.length ? changedFiles(git, forkSha, base + '..' + observedSha) : []
    Object.assign(report, buildReport({ behindBy, aheadBy, commits, fileReports }), {
      status: commits.length ? 'changes' : 'unchanged', comparisonBase: base,
    })
  } catch (error) {
    report.error = error.message
  }
  return report
}

const statusLabels = {
  'collection-error': 'Collecte impossible',
  partial: 'Analyse partielle',
  rewritten: 'Historique à vérifier',
  changes: 'Changements à examiner',
  unchanged: 'Aucun nouveau changement à examiner',
}

export function renderReport(report, limit = Infinity) {
  const r = report || {}
  const lines = [
    '## Suivi du dépôt d’origine', '',
    '**' + (statusLabels[r.status] || (r.behindBy ? statusLabels.changes : statusLabels.unchanged)) + '**',
    '', '- Dernière observation réussie avant ce rapport — ' + (r.previousSha || 'non fournie'),
    '- Tête observée — ' + (r.observedSha || 'inconnue'),
    '- Dernier examen — ' + (r.reviewedSha || 'sans registre'),
    '- Révision du fork — ' + (r.forkSha || 'inconnue'), '',
  ]
  if (r.error) return [...lines, r.error, '', 'Le dernier examen reste inchangé.', ''].join('\n')
  const commits = r.commits || []
  lines.push(
    (r.decisions || []).length + ' décisions consignées. ' + commits.length + ' changement(s) à examiner.',
    'Écart des historiques avant prise en compte des décisions — ' + r.behindBy + ' commit(s) propres à l’amont, ' +
      r.aheadBy + ' au fork.', '',
  )
  if (!commits.length) return lines.join('\n')
  lines.push('### Revue manuelle', '')
  for (const c of commits.slice(0, limit)) {
    const evidence = c.evidence || {}
    const markers = [
      evidence.inHistory && 'déjà dans l’historique',
      evidence.samePatch && 'patch équivalent',
      evidence.sameContent && 'contenu identique',
      evidence.sameTests && 'fichiers de test identiques',
    ].filter(Boolean)
    const pr = c.pullRequest ? ' · [PR nº ' + c.pr + '](' + c.pullRequest + ')' : ''
    lines.push('- [' + c.sha.slice(0, 12) + '](' + (c.url || REPOSITORY + '/commit/' + c.sha) + ')' + pr +
      ' — ' + (c.categories || []).join(', ') + ' · ' + (c.files || []).length + ' fichier(s)' +
      (markers.length ? ' · ' + markers.join(', ') : ''))
  }
  if (commits.length > limit) lines.push('- Voir les autres changements dans le rapport complet.')
  lines.push('', 'Chaque indice d’équivalence reste à vérifier par un test. Toute reprise passe par une PR humaine.', '')
  return lines.join('\n')
}

function publish(report, argv) {
  const dir = flagValue(argv, '--output-dir', null)
  // Les littéraux externes peuvent contenir du texte sensible. Conserver les
  // comptages pour les artefacts et réserver le détail à la comparaison locale.
  const snapshot = { ...report, files: report.files.map(({ strings, ...file }) => ({
    ...file, literals: strings.length, presentInFork: strings.filter((s) => s.inFork).length,
  })) }
  const json = JSON.stringify(snapshot, null, 2)
  const markdown = renderReport(report)
  if (dir) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'rapport.json'), json + '\n')
    writeFileSync(join(dir, 'rapport.md'), markdown)
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderReport(report, 100))
  console.log(argv.includes('--json') ? json : markdown)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2)
  const report = await runReport({ argv })
  try { publish(report, argv) } catch {
    report.status = 'partial'
    report.error = 'Impossible d’écrire le rapport ou le résumé du contrôle.'
    console.log(argv.includes('--json') ? JSON.stringify({ ...report, files: [] }) : renderReport(report))
  }
  if (report.error) process.exitCode = 1
}
