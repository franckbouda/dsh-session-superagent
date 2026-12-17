// Comparer les versions indiquées comme mises en œuvre dans les fiches de la base avec celles du journal.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const kbDir = join(root, 'docs', 'kb')

const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
const released = new Set([...changelog.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]))

const files = readdirSync(kbDir).filter((name) => name.endsWith('.md') && name !== 'README.md')
const claims = []
const noClaim = []

for (const name of files) {
  const text = readFileSync(join(kbDir, name), 'utf8')
  // Le symbole de validation et la version peuvent figurer sur deux lignes du même paragraphe. Une ligne vide met
  // fin à la recherche pour ne pas rattacher la version du paragraphe suivant.
  const versions = [...text.matchAll(/✅(?:(?!\n\s*\n)[\s\S]){0,200}?(\d+\.\d+\.\d+)/g)].map((m) => m[1])
  // Un état explicite peut aussi indiquer qu’une mesure reste à mettre en œuvre.
  const statesStatus = /^#{1,4}\s+.*(?:mise en œuvre|état d.implémentation|état dans le (?:plugin|projet)|application dans le plugin)/imu.test(text)
  if (!statesStatus) noClaim.push(name)
  for (const version of versions) claims.push({ name, version })
}

const unknown = claims.filter((c) => !released.has(c.version))

console.log('Fiches consultées, ' + files.length + ' au total')
console.log('Versions du journal, ' + released.size + ' (dernière ' + [...released][0] + ')')
console.log('Confirmations ✅ ' + claims.length + ' au total')
console.log('États manquants, ' + noClaim.length + ' au total')
console.log('---')

for (const item of noClaim) console.log('  État absent dans docs/kb/' + item)


let failed = false
if (unknown.length > 0) {
  failed = true
  console.log('FAIL Versions déclarées absentes du journal.')
  for (const item of unknown) console.log('  ' + item.version + '  ← docs/kb/' + item.name)
} else {
  console.log('PASS Chaque version confirmée figure dans le journal.')
}

if (noClaim.length > 0) {
  console.log('WARN ' + noClaim.length + ' fiches sans état de réalisation.')
  failed = true
}

// Chercher au moins un identifiant partagé par la fiche et le passage du journal relatif à cette version.
const changelogSections = new Map()
for (const match of changelog.matchAll(/^## \[(\d+\.\d+\.\d+)\][^\n]*\n([\s\S]*?)(?=^## \[|\Z)/gm)) {
  changelogSections.set(match[1], match[2])
}
const weakClaims = []
for (const name of files) {
  const text = readFileSync(join(kbDir, name), 'utf8')
  const versionMatch = text.match(/\u2705[^\n]*?(\d+\.\d+\.\d+)/)
  if (!versionMatch) continue
  const version = versionMatch[1]
  const section = changelogSections.get(version)
  if (!section) continue
  const idents = [...text.matchAll(/\`([\w.-]{4,})\`/g)]
    .map((m) => m[1])
    .filter((token) => !['true', 'false', 'null', 'undefined', 'node', 'json', 'text'].includes(token))
  const unique = [...new Set(idents)]
  if (unique.length === 0) continue
  if (!unique.some((token) => section.includes(token))) weakClaims.push({ name, version, sample: unique.slice(0, 3).join(', ') })
}
// Une absence de recoupement appelle une relecture. Le journal décrit les effets et la fiche expose les détails
// techniques, avec un vocabulaire parfois différent. Voir audit-false-positives.md dans la base.
if (weakClaims.length > 0) {
  console.log('INFO Les noms de la fiche et du journal divergent. Vérifiez la formulation.')
  for (const item of weakClaims) console.log('  ' + item.version + '  ← docs/kb/' + item.name + ' (exemple ' + item.sample + ')')
} else {
  console.log('PASS Les identifiants de chaque fiche figurent dans le journal.')
}
// Vérifier aussi les chemins des sources et des scripts cités dans les fiches.
// Un renommage de fichier suffit à rendre ces indications inutilisables.
const pathClaims = []
for (const name of files) {
  const text = readFileSync(join(kbDir, name), 'utf8')
  for (const match of text.matchAll(/(?:^|[^\w/])((?:scripts|lib|test|src|docs)\/[\w./-]+\.(?:mjs|js|md|yml|json))(?!\w)/g)) {
    pathClaims.push({ name, path: match[1] })
  }
}
const allPaths = new Set(pathClaims.map((c) => c.path))
const missingPaths = [...allPaths].filter((item) => !existsSync(join(root, item)))
console.log('Chemins cités, ' + allPaths.size + ' fichiers')
if (missingPaths.length > 0) {
  failed = true
  console.log('FAIL Chemins introuvables dans le dépôt.')
  for (const missing of missingPaths) {
    const owners = [...new Set(pathClaims.filter((c) => c.path === missing).map((c) => c.name))]
    console.log('  ' + missing + '  <- ' + owners.join(', '))
  }
} else {
  console.log('PASS Tous les chemins cités existent.')
}

if (failed) process.exitCode = 1
