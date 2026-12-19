#!/usr/bin/env node
// Vérifier les liens relatifs au dépôt et la cohérence de l’index des fiches. Ce contrôle reste local et ne
// contacte aucun serveur pour les URL externes.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SKIP_DIRS = new Set(['node_modules', '.git', 'tmp', 'dist'])
// Aligner les exclusions sur .gitignore. Des dossiers locaux comme tmp-artifacts peuvent contenir d’anciens liens
// invalides sans rapport avec le contenu livré.

// Recenser les documents Markdown du dépôt.
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith('tmp-') || /^\.tmp-(?:sync-profile-drift|s1)-/.test(name)) continue
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, out)
    else if (name.endsWith('.md')) out.push(full)
  }
  return out
}

const files = walk(ROOT)
const problems = []
const seenTargets = new Set()

for (const file of files) {
  const text = readFileSync(file, 'utf8')
  // Autoriser les caractères Unicode et les parenthèses dans les destinations de liens Markdown.
  const re = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  let match
  while ((match = re.exec(text)) !== null) {
    const raw = match[1].trim()
    if (!raw || raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('mailto:') || raw.startsWith('#')) continue
    const target = raw.split('#')[0]
    if (!target) continue
    const decoded = decodeURI(target)
    const full = normalize(resolve(dirname(file), decoded))
    seenTargets.add(full)
    if (!existsSync(full)) {
      problems.push({ file: relative(ROOT, file), link: raw })
    }
  }
}

// Les liens d’assistance sont des URL littérales sur une seule ligne dans ce YAML.
// Pour les fichiers du fork sur main, vérifier le candidat local plutôt que le réseau.
const contactConfig = '.github/ISSUE_TEMPLATE/config.yml'
const mainDocPrefix = '/franckbouda/dsh-session-superagent/blob/main/'
const contactProblems = []
let contactCount = 0
try {
  const config = readFileSync(join(ROOT, contactConfig), 'utf8')
  for (const [, value] of config.matchAll(/^[ \t]+(?:-[ \t]+)?url:[ \t]*(.*)$/gm)) {
    contactCount += 1
    const literal = value.match(/^(?:"([^"]+)"|'([^']+)'|([^\s"']+))(?:[ \t]+#.*)?$/)
    const link = literal?.[1] ?? literal?.[2] ?? literal?.[3]
    try {
      const url = new URL(link)
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('URL HTTPS attendue')
      if (url.hostname === 'github.com' && url.pathname.startsWith(mainDocPrefix)) {
        const path = decodeURIComponent(url.pathname.slice(mainDocPrefix.length))
        if (!path || path.split(/[\\/]/).some((part) => !part || part === '.' || part === '..')
          || !statSync(join(ROOT, path), { throwIfNoEntry: false })?.isFile()) throw new Error('fichier local introuvable')
      }
    } catch (error) {
      contactProblems.push((link || value) + ' (' + error.message + ')')
    }
  }
  if (contactCount === 0) contactProblems.push('aucune URL d’assistance à vérifier')
} catch (error) {
  contactProblems.push('configuration illisible (' + error.code + ')')
}
if (contactProblems.length) {
  for (const problem of contactProblems) console.log('FAIL ' + contactConfig + ' → ' + problem)
} else {
  console.log('PASS Liens d’assistance (' + contactCount + ')')
}

// L’index français est la seule entrée de la base de connaissances.
const kbDir = join(ROOT, 'docs', 'kb')
const index = readFileSync(join(kbDir, 'README.md'), 'utf8')
const kbArticles = new Set(readdirSync(kbDir).filter((name) => name.endsWith('.md') && name !== 'README.md'))
const sections = new Map()
const indexed = new Set()
const indexProblems = []

for (const section of index.split(/^## /m).slice(1)) {
  const name = section.split('\n', 1)[0].trim()
  if (sections.has(name)) indexProblems.push('Rubrique dupliquée : ' + name)
  const articles = [...section.matchAll(/^- \[[^\]]+\]\(([^)]+\.md)\)$/gm)].map((match) => match[1])
  sections.set(name, articles.length)
  for (const article of articles) {
    if (!kbArticles.has(article)) indexProblems.push('Fiche inconnue : ' + article)
    if (indexed.has(article)) indexProblems.push('Fiche dupliquée : ' + article)
    indexed.add(article)
  }
}
for (const article of kbArticles) {
  if (!indexed.has(article)) indexProblems.push('Fiche absente de l’index : ' + article)
}

const declared = new Map()
for (const [, heading, total] of index.matchAll(/^\| ([^|]+?) \| (\d+) \|$/gm)) {
  if (declared.has(heading)) indexProblems.push('Nombre déclaré plusieurs fois : ' + heading)
  declared.set(heading, Number(total))
}
for (const heading of new Set([...sections.keys(), ...declared.keys()])) {
  if (sections.get(heading) !== declared.get(heading)) {
    indexProblems.push(heading + ' : ' + (declared.get(heading) ?? 'absent') + ' annoncé, ' + (sections.get(heading) ?? 'aucune rubrique') + ' dans l’index')
  }
}
const statedTotal = index.match(/\*\*(\d+) fiches\*\*/)?.[1]
const sectionTotal = [...declared.values()].reduce((sum, total) => sum + total, 0)
if (!statedTotal || Number(statedTotal) !== sectionTotal || sectionTotal !== kbArticles.size) {
  indexProblems.push('Total incohérent : ' + (statedTotal ?? 'absent') + ' annoncé, ' + sectionTotal + ' par rubrique, ' + kbArticles.size + ' fichiers')
}

const readingPath = index.split('\n').find((line) => line.startsWith('Pour commencer,'))
const startingArticles = new Set([...(readingPath || '').matchAll(/\]\(([^)]+\.md)\)/g)].map((match) => match[1]))
if (startingArticles.size < 3 || [...startingArticles].some((article) => !kbArticles.has(article))) {
  indexProblems.push('Le parcours de lecture doit pointer vers au moins trois fiches distinctes.')
}

const verbose = process.argv.includes('--verbose')
console.log(`${files.length} documents Markdown, ${seenTargets.size} cibles de liens internes`)

if (verbose) {
  for (const file of files) console.log('  ' + relative(ROOT, file))
}

if (problems.length > 0) {
  console.log(`FAIL ${problems.length} liens internes non résolus`)
  for (const p of problems) console.log(`  ${p.file} → ${p.link}`)
} else {
  console.log('PASS Liens internes')
}

if (indexProblems.length > 0) {
  console.log('FAIL Index de la base de connaissances')
  for (const problem of indexProblems) console.log('  ' + problem)
} else {
  console.log('PASS Index de la base de connaissances (' + kbArticles.size + ' fiches dans ' + sections.size + ' rubriques)')
}
if (problems.length > 0 || contactProblems.length > 0 || indexProblems.length > 0) process.exitCode = 1
