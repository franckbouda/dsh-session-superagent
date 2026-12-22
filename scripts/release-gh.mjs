#!/usr/bin/env node
// Synchroniser les versions de CHANGELOG.md avec les étiquettes Git et les publications GitHub. Les notes vont
// dans le corps de la publication et seul le numéro préfixé par v figure dans son titre.
// Avec --latest, traiter uniquement la dernière version. Sans cette option, parcourir l’historique pour compléter
// les éléments absents. Utiliser --tag-only pour les seules étiquettes et --dry-run pour prévisualiser les
// actions.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Issue #70 : le script doit viser le FORK publié (tag / Release / npm du fork), pas
// l'amont. Override possible via SUPERAGENT_RELEASE_REPO pour les clones hors fork.
const REPO = process.env.SUPERAGENT_RELEASE_REPO || 'franckbouda/dsh-session-superagent'
const LF = String.fromCharCode(10)
const args = new Set(process.argv.slice(2))
const DRY = args.has('--dry-run')
const TAG_ONLY = args.has('--tag-only')
const LATEST_ONLY = args.has('--latest')
// --limit N retient les N premières entrées du journal. --max-create N borne les créations effectives, sans
// consommer cette limite pour les versions déjà publiées. Exiger un entier positif si une de ces options est
// présente. Une erreur de saisie ne doit jamais provoquer une publication de tout l’historique (#135).
const MAX_CREATE = (() => {
  const i = process.argv.indexOf('--max-create')
  if (i < 0) return 0
  const raw = process.argv[i + 1]
  const n = Number(raw)
  if (raw === undefined || !Number.isFinite(n) || n < 1) {
    console.error('--max-create : entier ≥ 1 attendu (reçu : ' + JSON.stringify(raw === undefined ? '' : raw) + ') — arrêt avant toute écriture.')
    process.exit(2)
  }
  return Math.floor(n)
})()
const LIMIT = (() => {
  const i = process.argv.indexOf('--limit')
  if (i < 0) return 0
  const raw = process.argv[i + 1]
  const n = Number(raw)
  if (raw === undefined || !Number.isFinite(n) || n < 1) {
    console.error('--limit : entier ≥ 1 attendu (reçu : ' + JSON.stringify(raw === undefined ? '' : raw) + ') — arrêt avant toute écriture.')
    process.exit(2)
  }
  return Math.floor(n)
})()

const run = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8' })
const quiet = (cmd, argv) => {
  try { return run(cmd, argv) } catch (error) { return String(error.stdout || '') }
}

/** #23 : la release existe-t-elle maintenant ? Revérification après un refus de
 *  création — une course (un autre process/l'opérateur vient de la créer, ou refus
 *  422 « already exists ») doit rester idempotente (skipped), pas un échec. */
const releaseExists = (tag) => {
  try {
    const json = run('gh', ['release', 'view', tag, '--repo', REPO, '--json', 'tagName'])
    return Boolean(JSON.parse(json))
  } catch {
    return false
  }
}

// Extraire le numéro, le sous-titre et les notes de chaque version, en commençant par la plus récente.
function readChangelog() {
  const lines = readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/)
  const entries = []
  let current = null
  for (const line of lines) {
    const head = line.match(/^## \[(\d+\.\d+\.\d+)\](.*)$/)
    if (head) {
      if (current) entries.push(current)
      current = { version: head[1], subtitle: head[2].replace(/^\s*-\s*/, '').trim(), body: [] }
      continue
    }
    if (current && /^## /.test(line)) { entries.push(current); current = null; continue }
    if (current) current.body.push(line)
  }
  if (current) entries.push(current)
  return entries.map((e) => ({ ...e, body: e.body.join(LF).trim() }))
}

// Rechercher le premier commit qui déclare cette version du paquet.
function commitFor(version) {
  const out = quiet('git', ['log', '--format=%H', '-S', `"version": "${version}"`, '--', 'package.json'])
  const list = out.trim().split(LF).filter(Boolean)
  return list[list.length - 1] || ''
}

// Tenir compte des étiquettes distantes. Un clone récent ou superficiel peut ignorer des références déjà
// publiées.
const localTags = new Set(quiet('git', ['tag', '-l']).trim().split(LF).filter(Boolean))
const remoteTags = new Set()
try {
  const remote = quiet('git', ['ls-remote', '--tags', 'origin'])
  for (const line of remote.trim().split(LF)) {
    const name = String(line.split('refs/tags/')[1] || '').replace(/\^\{\}$/, '')
    if (name) remoteTags.add(name)
  }
} catch (error) {
  console.error('Lecture du tag distant impossible. Vérifier la connexion. ', String(error.message || error).split(LF)[0])
}
const existingReleases = new Set()
try {
  const json = run('gh', ['release', 'list', '--repo', REPO, '--limit', '400', '--json', 'tagName'])
  for (const r of JSON.parse(json)) existingReleases.add(r.tagName)
} catch (error) {
  console.error('Liste des publications inaccessible. Vérifier gh auth status. ', String(error.message || error).split(LF)[0])
  process.exit(1)
}

const entries = readChangelog()
const todo = LATEST_ONLY ? entries.slice(0, 1) : (LIMIT > 0 ? entries.slice(0, LIMIT) : entries)
  // Appliquer d’abord la fenêtre du journal et ensuite la limite de créations.
const createdTags = []
// Tenir un décompte distinct des échecs d’envoi d’étiquettes.
const failedTags = []
// #23 : les releases dont la création a réellement échoué (après revérification) —
// elles sortent en exit ≠ 0 au lieu d'un exit 0 trompeur.
const failedReleases = []
const createdReleases = []
const skipped = []
const noCommit = []

for (const entry of todo) {
  if (MAX_CREATE > 0 && createdReleases.length >= MAX_CREATE) break
  const tag = 'v' + entry.version

  // #122 : « publié » = tag SUR LE DISTANT. Un tag local seul nest pas publié — il faut le
  // pousser vers le distant (reprise après un premier push échoué, clone partiel).
  if (!remoteTags.has(tag)) {
    const sha = commitFor(entry.version)
    if (!sha) { noCommit.push(entry.version); continue }
    if (!DRY) {
      if (localTags.has(tag)) {
        // #122 : le tag existe déjà en LOCAL (reprise) — ne pas le recréer. Vérifier son
        // identité : sil pointe un autre commit que commitFor(version), divergence de cible
        // → la signaler et NE PAS pousser le mauvais commit.
        const localSha = quiet('git', ['rev-parse', '--verify', tag + '^{commit}']).trim()
        if (localSha && localSha !== sha) {
          console.error('divergence de cible : ' + tag + ' local ' + localSha.slice(0, 8) + ' ≠ commit attendu ' + sha.slice(0, 8) + ' — tag non poussé')
          failedTags.push(tag)
          continue
        }
      } else {
        run('git', ['tag', tag, sha])
      }
      // Envoyer seulement l’étiquette créée pour cette version. Un envoi global pourrait échouer à cause d’une
      // référence historique divergente, comme v0.2.0. Si l’envoi échoue, consigner l’erreur et renoncer à
      // publier cette version.
      try { run('git', ['push', 'origin', tag]) } catch (error) {
        console.error('Échec de l’envoi du tag', tag, String(error.stderr || '').slice(0, 200))
        failedTags.push(tag)
        continue // Ne pas compter cet échec parmi les versions présentes ou créées.
      }
    }
    remoteTags.add(tag)
    createdTags.push(tag)
  }
  if (TAG_ONLY) continue
  if (existingReleases.has(tag)) { skipped.push(tag); continue }
  if (DRY) { createdReleases.push(tag); continue }

  // Nettoyer le répertoire temporaire après utilisation, y compris si la publication échoue.
  const dir = mkdtempSync(join(tmpdir(), 'rel-'))
  const file = join(dir, 'notes.md')
  const notes = (entry.subtitle ? entry.subtitle + LF + LF : '') + entry.body
  try {
    writeFileSync(file, notes, 'utf8')
    run('gh', ['release', 'create', tag, '--repo', REPO, '--title', tag, '--notes-file', file])
    createdReleases.push(tag)
  } catch (error) {
    // Vérifier si une publication concurrente a déjà créé cette version après un refus, notamment en cas de
    // réponse 422. Sinon, comptabiliser l’échec pour le code de sortie (#23).
    if (releaseExists(tag)) {
      skipped.push(tag)
    } else {
      console.error('Création impossible', tag, String(error.stderr || error.message).slice(0, 160))
      failedReleases.push(tag)
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
}

console.log(JSON.stringify({
  // #22 : la cible est résolue une fois (REPO = fork, override SUPERAGENT_RELEASE_REPO)
  // et affichée — mode à blanc compris — pour que les lectures et la création
  // utilisent la même cible, vérifiable avec des exécutables factices.
  repo: REPO,
  dryRun: DRY,
  tagOnly: TAG_ONLY,
  tags: createdTags.length,
  failedTags: failedTags.length ? failedTags : undefined,
  releases: createdReleases.length,
  skipped: skipped.length,
  failedReleases: failedReleases.length ? failedReleases : undefined,
  noCommit: noCommit.length ? noCommit : undefined,
}, null, 2))
if (createdReleases.length) {
  console.log('Nouvelle publication ', createdReleases.slice(0, 5).join(' '), createdReleases.length > 5 ? '…' : '')
}

// Signaler par un code non nul toute étiquette ou publication dont l’envoi a réellement échoué (#23).
if (failedTags.length > 0) {
  console.error('Nombre de tags en échec, ' + failedTags.length + ' au total.' + failedTags.join(' '))
  process.exitCode = 1
}
if (failedReleases.length > 0) {
  console.error('création de ' + failedReleases.length + ' release(s) échouée(s) · ' + failedReleases.join(' '))
  process.exitCode = 1
}
// #123 : une version du champ de traitement sans commit rattachable (commitFor vide — la
// version nen existe dans aucun commit de package.json) ne peut pas être livrée. noCommit
// était seulement journalisé dans le JSON ; la commande finissait en exit 0 alors quil
// fallait un code non nul (sinon une automatisation croit la version livrée).
if (noCommit.length > 0) {
  console.error('version(s) sans commit rattachable, non livrée(s) : ' + noCommit.join(' '))
  process.exitCode = 1
}
