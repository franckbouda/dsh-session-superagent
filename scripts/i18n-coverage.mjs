#!/usr/bin/env node
// Issue #55 : mesurer la couverture française des Markdown et détecter la dérive en PR.
//
// Manifeste source/cible/empreinte/état (test/fixtures/i18n-manifest.json) :
//   - source = chaque .md suivi (zh, la version fait foi) ; cible = base.fr.md si elle existe ;
//   - empreinte = sha256 court du contenu source ; état = ok / missing / drift.
// Parité vérifiée par paire : clés (titres), variables (<x> / {x}), liens, ancres.
//
// Détection exigée par l'issue :
//   - texte manquant  : cible .fr.md supprimée alors que la source vit encore -> DRIFT ;
//   - source modifiée : empreinte changée depuis le manifeste -> DRIFT (la fr doit suivre) ;
//   - renommage       : source absente mais cible orpheline présente -> DRIFT ;
//   - parité rompue   : clés/variables/liens/ancres divergent dans une paire -> DRIFT ;
//   - source sans cible (nouveau fichier non traduit) -> WARN + % couverture (pas fatal).
//
// Usage : node scripts/i18n-coverage.mjs [--check] [--write] [--root dir]
//   --check : exit 1 si dérive (gate PR) ; --write : régénère le manifeste après traduction.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const CHECK = args.includes('--check')
const WRITE = args.includes('--write')
const rootAt = args.indexOf('--root')
const ROOT = rootAt >= 0 ? args[rootAt + 1] : join(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST = join(ROOT, 'test', 'fixtures', 'i18n-manifest.json')

const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16)

function walkMd(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name.startsWith('.')) continue
    const abs = join(dir, name)
    const st = statSync(abs)
    if (st.isDirectory()) walkMd(abs, out)
    else if (name.endsWith('.md')) out.push(relative(ROOT, abs).split(String.fromCharCode(92)).join('/'))
  }
  return out
}

// The DSH skill loader reads SKILL.md. The fork ships French at that entry
// point and keeps the original English file beside it for language switching.
const publishedTranslations = new Map([
  ['README.zh.md', 'README.md'],
  ['skills/dsh-session-superagent-github/SKILL.en.md', 'skills/dsh-session-superagent-github/SKILL.md'],
])
const frenchEntryPoints = new Set([
  ...publishedTranslations.values(),
  '.github/PULL_REQUEST_TEMPLATE.md',
  'AGENTS.md', 'CHECKLIST.md', 'CONTRIBUTING.md', 'MAINTENANCE.md',
  'SECURITY.md', 'SETUP.md', 'UPDATING.md',
])

// Issue #197 : arbitrage explicite des sources exclues de la couverture parité français.
//   CHANGELOG.md : 16 000 lignes d'historique chinois amont ; les utilisateurs francophones
//     suivent les publications via les releases GitHub (rédigées en français) et les entrées
//     nouvelles sont rédigées en français dès leur création ; traduire tout l'historique a
//     été écarté comme coûteux et à faible valeur.
//   HANDOFF.md : document interne de passation de session hérité de l'amont (431 blocs CJK
//     pour 147 lignes) ; traduction non planifiée — l'usage francophone est couvert par
//     README.fr.md et docs/.
//   Les deux restent suivis en tant que fichiers ; si une cible .fr.md venait à être créée
//     pour l'un d'eux, basculer la source dans frenchEntryPoints plutôt que d'orpheliner
//     la cible (contrôle « renommage »). Retirer une ligne rétablit le WARN.
const excludedFromParity = new Set(['CHANGELOG.md', 'HANDOFF.md'])

// docs/ est la documentation canonique en français. La parité vise les paires encore publiées.
function isSource(path) {
  return !path.startsWith('docs/') && !path.endsWith('.fr.md') && !frenchEntryPoints.has(path) && !excludedFromParity.has(path)
}

function listSources(root) {
  try {
    const paths = execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: root, encoding: 'utf8' })
      .split(String.fromCharCode(0)).filter(Boolean)
    if (paths.length) return paths.filter((path) => isSource(path) && existsSync(join(root, path))).sort()
  } catch { /* outside a Git checkout, use the Markdown files on disk */ }
  return walkMd(root).filter(isSource).sort()
}

const keysOf = (md) => (md.match(/^#{1,6}\s+.+$/gm) || []).map((l) => l.replace(/^#+\s*/, '').trim()).sort()
// Placeholders génériques : <…> / {…} sans espace (exclut de facto les tags HTML à attributs).
// Empty named anchors preserve old incoming links. They are HTML, not placeholders.
const varsOf = (md) => (md.replace(/<a\s+(?:name|id)="[^"]+"\s*><\/a>/gi, '').match(/<[^<>\s]+>|\{[^{}\s]+\}/g) || []).sort()
const linksOf = (md) => (md.match(/\]\(([^)\s]+)[^)]*\)/g) || []).map((l) => l.slice(2, -1).replace(/#.*$/, '').split('#')[0]).filter((u) => u && !u.startsWith('http')).sort()
const anchorsOf = (md) => (md.match(/^#{1,6}\s+.+$/gm) || []).map((l) => l.replace(/^#+\s*/, '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')).sort()

// Parité par paire (issue #55) : une TRADUCTION a des titres traduits par design — la parité
// inter-langue porte donc sur la STRUCTURE (nombre/niveaux de titres, ensemble de variables),
// et les liens/ancres sont vérifiables PAR LANGUE (cibles relatives qui existent, ancres
// internes qui résolvent dans le même document).
const headingLevels = (md) => (md.match(/^#{1,6}\s+/gm) || []).map((l) => l.trim().length)
const anchorLinksOf = (md) => (md.match(/\]\(#([^)]+)\)/g) || []).map((l) => l.slice(3, -1))

function parity(src, tgt, srcRel, tgtRel) {
  const diffs = []
  const k1 = headingLevels(src); const k2 = headingLevels(tgt)
  if (k1.length !== k2.length || k1.join(',') !== k2.join(',')) diffs.push('clés(structure)')
  // Les placeholders sont TRADUITS dans les crochets (<版本> -> <version>) : la parité
  // inter-langue porte sur leur NOMBRE (structure positionnelle), pas sur leur nom.
  if (varsOf(src).length !== varsOf(tgt).length) diffs.push('variables')
  for (const [lang, md, rel] of [['zh', src, srcRel], ['fr', tgt, tgtRel]]) {
    const dir = dirname(join(ROOT, rel))
    for (const l of linksOf(md)) {
      if (!l) continue
      if (!existsSync(join(dir, l))) diffs.push('liens(' + lang + '): ' + l)
    }
    const anchors = anchorsOf(md)
    for (const a of anchorLinksOf(md)) {
      if (!anchors.includes(a)) diffs.push('ancres(' + lang + '): #' + a)
    }
  }
  return diffs
}

const sources = listSources(ROOT)
const entries = {}
const drift = []
const warns = []
let targets = 0
for (const src of sources) {
  const content = readFileSync(join(ROOT, src), 'utf8')
  const fp = sha(content)
  const targetRel = publishedTranslations.get(src) || src.replace(/\.md$/, '.fr.md')
  const targetAbs = join(ROOT, targetRel)
  const hasTarget = existsSync(targetAbs)
  if (hasTarget) targets += 1
  entries[src] = { fp, target: hasTarget ? targetRel : null, targetFp: hasTarget ? sha(readFileSync(targetAbs, 'utf8')) : null }
  if (hasTarget) {
    const diffs = parity(content, readFileSync(targetAbs, 'utf8'), src, targetRel)
    entries[src].parity = diffs.length ? 'broken:' + diffs.join(',') : 'ok'
    if (diffs.length) drift.push('parité rompue (' + diffs.slice(0, 4).join(', ') + ') : ' + src)
  } else {
    warns.push('texte manquant (pas de cible .fr.md) : ' + src)
  }
}

let manifest = null
if (existsSync(MANIFEST)) {
  try { manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) } catch { manifest = null }
}
// #131 : en mode --check, exiger un manifeste PRÉSENT, LISIBLE et de forme attendue.
// Sinon la comparaison à la référence est abandonnée silencieusement → exit 0 à tort :
// un manifeste JSON incomplet/absent passait alors que la source était modifiée (drift
// non détectée). On échoue explicitement plutôt que de masquer la dérive.
// Intégration de #139 : un `entries` vide alors que des sources suivies existent, ou une
// entrée sans empreinte texte, est structurellement incohérent — la dérive serait masquée.
if (CHECK && (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
    || !manifest.entries || typeof manifest.entries !== 'object' || Array.isArray(manifest.entries)
    || (sources.length > 0 && Object.keys(manifest.entries).length === 0)
    || Object.values(manifest.entries).some((entry) => !entry || typeof entry !== 'object'
      || Array.isArray(entry) || typeof entry.fp !== 'string'))) {
  console.error('ERREUR : manifeste i18n absent, illisible ou mal formé : ' + relative(ROOT, MANIFEST))
  console.error('       --check exige un manifeste valide — relancez : node scripts/i18n-coverage.mjs --write')
  process.exit(1)
}
if (manifest && manifest.entries) {
  for (const [src, old] of Object.entries(manifest.entries)) {
    const now = entries[src]
    if (!now) {
      if (old.target && existsSync(join(ROOT, old.target))) drift.push('renommage : source ' + src + ' absente mais cible orpheline ' + old.target + ' présente')
      continue
    }
    if (old.fp && old.fp !== now.fp) drift.push('source modifiée depuis le manifeste : ' + src)
    if (old.target && !now.target) drift.push('texte manquant : cible ' + old.target + ' supprimée alors que la source ' + src + ' vit encore')
  }
}

const coverage = sources.length ? Math.round((targets / sources.length) * 1000) / 10 : 0
console.log('couverture française : ' + targets + '/' + sources.length + ' sources avec traduction (' + coverage + ' %)')
for (const w of warns.slice(0, 12)) console.log('WARN ' + w)
if (warns.length > 12) console.log('WARN … +' + (warns.length - 12) + ' autres sources non traduites')
for (const d of drift) console.log('DRIFT ' + d)
console.log('dérive : ' + drift.length + ' ; avertissements : ' + warns.length)

if (WRITE) {
  mkdirSync(dirname(MANIFEST), { recursive: true })
  writeFileSync(MANIFEST, JSON.stringify({ generatedAt: new Date().toISOString(), sources: sources.length, targets, coverage, entries }, null, 2) + String.fromCharCode(10))
  console.log('manifeste écrit : ' + relative(ROOT, MANIFEST))
}
if (CHECK && drift.length) process.exit(1)
