#!/usr/bin/env node
// scripts/sync-upstream.mjs — rapport de sync fork ↔ amont (issue #6).
//
// Pourquoi : le fork (franckbouda/dsh-session-superagent) doit pouvoir absorber
// les mises à jour du dépôt amont (MYCF711/dsh-session-superagent) sans perdre
// le travail fork-only (i18n fr, GitLab…). Cette Action détecte et rapporte ;
// le portage reste humain (v1 — questions tranchées dans l’issue #6) :
//   1. détecter les changements amont (fork « behind » l’amont) ;
//   2. lister les chaînes codées en dur (zh) des fichiers changés côté amont,
//      en marquant celles qui existent à l’identique dans le fork
//      (portage sans conflit attendu) ;
//   3. le portage lui-même (traduction) reste une PR humaine — ce script ne
//      propose aucune modification automatique (contraintes AGENTS.md :
//      chemin zh identique à l’octet près, gates vertes).
//
// Modes :
//   node scripts/sync-upstream.mjs           → rapport lisible (stdout)
//   node scripts/sync-upstream.mjs --json    → JSON structuré
//   flags : --upstream <url> --branch <nom> ; env : UPSTREAM_URL / UPSTREAM_BRANCH
//   Priorité de la source : --upstream, UPSTREAM_URL, remote upstream, URL par défaut.
//   GITHUB_STEP_SUMMARY : le rapport y est aussi appendé (job summary Actions)
//
// Les fonctions pures (parseCompare / extractHardcodedStrings / markInFork /
// buildReport / renderReport) sont exportées pour les tests hors-ligne
// (test/sync-upstream.test.mjs) — conformément à AGENTS.md (code pur = tests).

import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const DEFAULT_UPSTREAM_URL = 'https://github.com/MYCF711/dsh-session-superagent.git'
export const DEFAULT_UPSTREAM_BRANCH = 'main'

const CJK = /[一-龥]/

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
      if (value.trim().length < 2) continue
      out.push({ line: i + 1, text: value })
    }
  }
  return out
}

/**
 * Marque les chaînes extraites qui existent à l’identique dans la version
 * fork du fichier (le fork ne les a pas modifiées → portage sans conflit
 * attendu). inFork=false → portage à la main.
 */
export function markInFork(strings, forkSource) {
  const forkText = String(forkSource ?? '')
  return (Array.isArray(strings) ? strings : []).map((s) => ({ ...s, inFork: forkText.includes(s.text) }))
}

/** Rapport structuré (JSON du mode --json + base du rendu). */
export function buildReport({ behindBy = 0, aheadBy = 0, commits = [], fileReports = [] } = {}) {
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
    summary: {
      filesChanged: files.length,
      hardcodedStrings: totalStrings,
      translatableWithoutConflict: translatable,
    },
  }
}

/** Rendu lisible (stdout + job summary). */
export function renderReport(report) {
  const r = report && typeof report === 'object' ? report : {}
  const lines = ['## Rapport de sync amont (issue #6)', '']
  const behind = Number(r.behindBy) || 0
  const ahead = Number(r.aheadBy) || 0
  lines.push('- Fork en retard sur l’amont : **' + behind + ' commit(s)**')
  lines.push('- Fork en avance (travail fork-only) : ' + ahead + ' commit(s)')
  lines.push('')
  if (behind === 0) {
    lines.push('Rien à syncer : le fork contient déjà tout l’amont.')
    return lines.join('\n')
  }
  const commits = Array.isArray(r.commits) ? r.commits : []
  if (commits.length) {
    lines.push('### Commits amont à porter')
    for (const c of commits.slice(0, 30)) {
      lines.push('- `' + String(c.sha).slice(0, 7) + '` ' + String((c && c.message) || ''))
    }
    if (commits.length > 30) lines.push('- … (+ ' + (commits.length - 30) + ' autres)')
    lines.push('')
  }
  const files = Array.isArray(r.files) ? r.files : []
  const withStrings = files.filter((f) => Array.isArray(f.strings) && f.strings.length)
  if (withStrings.length) {
    lines.push('### Chaînes zh codées en dur dans les fichiers changés')
    lines.push('`[fork]` = la chaîne existe à l’identique côté fork (portage sans conflit attendu) ; sinon : portage à la main.')
    lines.push('')
    for (const f of withStrings) {
      lines.push('**' + String(f.filename) + '** (' + String(f.status) + ')')
      for (const s of f.strings) {
        lines.push('- L' + s.line + (s.inFork ? ' `[fork]`' : '') + ' : ' + String(s.text).slice(0, 80))
      }
      lines.push('')
    }
    const summary = r.summary || {}
    lines.push('Total : ' + (summary.hardcodedStrings || 0) + ' chaîne(s), dont ' + (summary.translatableWithoutConflict || 0) + ' sans conflit attendu.')
    lines.push('')
  }
  lines.push('Le portage (traduction) reste une PR humaine — voir l’issue #6 pour les questions tranchées.')
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Mode réel : git fetch amont + comparaison + rapport.
// ---------------------------------------------------------------------------

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function flagValue(argv, flag, envValue, fallback) {
  const i = argv.indexOf(flag)
  if (i >= 0) {
    const value = String(argv[i + 1] ?? '')
    if (!value.trim() || value.startsWith('--')) throw new Error('Valeur manquante pour ' + flag)
    return value
  }
  if (envValue) return String(envValue)
  return fallback
}

function fetchUpstreamTip(source, branch, cwd) {
  const head = 'refs/heads/' + branch
  try { git(['check-ref-format', head], cwd) } catch { throw new Error('Nom de branche amont invalide.') }
  let line
  try {
    line = git(['ls-remote', '--exit-code', '--refs', '--', source, head], cwd)
  } catch (error) {
    if (error.status === 2) throw new Error('Branche « ' + branch + ' » introuvable dans l’amont sélectionné.')
    throw new Error('Impossible de lire la branche « ' + branch + ' » ; vérifiez l’URL et les accès à l’amont.')
  }
  const [sha, observed] = line.split('\t')
  if (observed !== head || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) {
    throw new Error('Réponse inattendue pour la branche amont « ' + branch + ' ».')
  }
  // Comparer le commit annoncé par cette source, sans toucher à la configuration,
  // aux références de suivi ni à FETCH_HEAD (qui peut appartenir à un autre fetch).
  try {
    git(['fetch', '--quiet', '--no-tags', '--no-prune', '--no-recurse-submodules',
      '--no-write-fetch-head', '--refmap=', '--', source, sha], cwd)
  } catch {
    throw new Error('Impossible de récupérer le commit de « ' + branch + ' » depuis l’amont sélectionné.')
  }
  return sha
}

export async function runReport({ cwd = process.cwd(), argv = [] } = {}) {
  const asJson = argv.includes('--json')
  // L’argument (puis l’environnement) prime sur le remote local. Sans surcharge,
  // conserver l’amont configuré par l’opérateur, sinon utiliser l’URL par défaut.
  const override = flagValue(argv, '--upstream', process.env.UPSTREAM_URL, null)
  const source = override ?? (git(['remote'], cwd).split('\n').includes('upstream') ? 'upstream' : DEFAULT_UPSTREAM_URL)
  const branch = flagValue(argv, '--branch', process.env.UPSTREAM_BRANCH, DEFAULT_UPSTREAM_BRANCH)
  const ref = fetchUpstreamTip(source, branch, cwd)
  const behind = Number(git(['rev-list', '--count', 'HEAD..' + ref], cwd)) || 0
  const ahead = Number(git(['rev-list', '--count', ref + '..HEAD'], cwd)) || 0
  const commits = behind > 0
    ? git(['log', '--oneline', 'HEAD..' + ref], cwd).split('\n').filter(Boolean).map((l) => {
        const parts = l.split(' ')
        return { sha: parts[0] || '', message: parts.slice(1).join(' ') }
      })
    : []

  // #56 : `-z` désactive le quoting core.quotepath — les chemins non-ASCII
  // sortent bruts, NUL-terminés, au lieu d'être échappés en octal (ce qui
  // cassait `git show HEAD:<chemin échappé>` → « path does not exist » avalé
  // en silence, strings: [] trompeusement « propre »).
  // #56/incident-CI : la détection de renommage est FORCÉE — l'environnement git
  // du runner peut porter diff.renames=false (observé en CI : le renommage sortait
  // en D+A, la comparaison sur l'ancien chemin — ci-dessous — n'était jamais atteinte
  // et le rapport cachait le contenu que le fork possède déjà). `-c` prime sur la
  // config d'environnement : rapport identique sur toutes les plateformes.
  const nameStatus = behind > 0 ? git(['-c', 'diff.renames=true', 'diff', '--name-status', '-z', 'HEAD...' + ref], cwd) : ''
  const fileReports = []
  // Format -z : champs NUL-terminés ; une entrée R/C occupe deux chemins
  // (ancien, nouveau), les autres un seul.
  const fields = nameStatus.split('\0').filter((f) => f !== '')
  for (let i = 0; i < fields.length; ) {
    const status = fields[i]
    i += 1
    const isRename = status.startsWith('R') || status.startsWith('C')
    const firstPath = isRename ? fields[i] : fields[i]
    const filename = isRename ? fields[i + 1] : fields[i]
    const oldName = isRename ? firstPath : null
    i += isRename ? 2 : 1
    if (!filename) continue
    if (status.startsWith('D')) {
      // Suppression amont : le blob n'existe plus côté amont — rien à lire.
      fileReports.push({ filename, status, strings: [] })
      continue
    }
    let forkSource = ''
    let upstreamSource = ''
    try { forkSource = git(['show', 'HEAD:' + filename], cwd) } catch { forkSource = '' }
    // #56 : renommage — le fork peut n'avoir que l'ANCIEN chemin ; la
    // comparaison inFork doit l'essayer aussi (sinon tout passe en false).
    if (oldName && forkSource === '') {
      try { forkSource = git(['show', 'HEAD:' + oldName], cwd) } catch { forkSource = '' }
    }
    try { upstreamSource = git(['show', ref + ':' + filename], cwd) } catch (error) {
      // #56 : un échec de lecture amont n'est plus masqué — A/M/R existent amont.
      console.error('sync-upstream: lecture amont impossible pour ' + filename + ' : ' + String((error && error.message) || error).split('\n')[0])
    }
    fileReports.push({ filename, status, strings: markInFork(extractHardcodedStrings(upstreamSource), forkSource) })
  }

  const report = buildReport({ behindBy: behind, aheadBy: ahead, commits, fileReports })
  const text = asJson ? JSON.stringify(report, null, 2) : renderReport(report)
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n') } catch { /* summary optionnel */ }
  }
  return report
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  runReport({ argv: process.argv.slice(2) }).catch((error) => {
    console.error('sync-upstream: ' + String((error && error.message) || error))
    process.exitCode = 1
  })
}
