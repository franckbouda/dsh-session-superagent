import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const preflight = readFileSync(join(root, 'scripts', 'preflight.mjs'), 'utf8')
const coverage = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'gate-coverage.json'), 'utf8'))
const covered = new Set(coverage.covered)
const suspect = new Set(Object.keys(coverage.suspect || {}))
const exempt = coverage.exempt || {}

const names = []
for (const match of preflight.matchAll(/record\('([^']+)'/g)) {
  if (!names.includes(match[1])) names.push(match[1])
}

const WHY = {
  'Autocontrôle': ['Détecter un contrôle qui reste vert lorsqu’on introduit le défaut attendu.', 'KB `gate-mutation-check.md`'],
  'Tests ignorés visibles': ['Signaler les cas qui n’exécutent pas leurs assertions.', 'KB `fake-pass.md`'],
  'Règles des outils': ['Détecter un écart entre les descriptions d’outils et les règles documentées.', 'KB `tool-panel-parity.md`'],
  'Glossaire': ['Repérer les termes visibles qui manquent d’explication.', 'KB `jargon-audit.md`'],
  'Conseils en cas d’erreur': ['Détecter les conseils absents ou trop longs.', 'KB `error-must-have-next-step.md`'],
  'Références à la base': ['Relier les règles métier aux fichiers qui les implémentent.', 'KB `attention-list-order-is-a-decision.md`'],
  'Sémantique React': ['Éviter de lire `props.key` ou de modifier des propriétés gelées.', 'KB `test-harness-must-match-runtime.md`'],
  'Répertoires temporaires': ['Repérer les profils et fichiers temporaires qui échappent au nettoyage.', 'KB `temp-dir-leak.md`'],
  'Tests unitaires': ['Détecter les régressions du moteur, des routes et du panneau.', 'KB `fake-pass.md`'],
  'Décompte des tests': ['Comparer le décompte du README au résultat du moteur de tests.', 'KB `prose-numbers-drift.md`'],
  'Syntaxe JavaScript': ['Détecter une erreur de syntaxe avant de charger le plugin.', 'CHANGELOG 0.9.44'],
  'Cohérence du profil': ['Repérer une copie de développement manquante ou obsolète.', 'KB `limits-must-track-code.md`'],
  'Cohérence des versions': ['Détecter les écarts entre le paquet, le client, le badge et le journal.', 'KB `version-drift-inside.md`'],
  'Routes HTTP': ['Comparer les routes enregistrées à la surface attendue.', 'CHANGELOG 0.9.31'],
  'Contenu du paquet': ['Détecter un fichier requis absent ou un artefact de développement publié.', 'README.md'],
  'Montage hors ligne': ['Détecter un échec de chargement ou d’enregistrement des routes.', 'KB `offline-mount-smoke.md`'],
  'Liens internes': ['Détecter les liens rompus et les écarts dans l’index de la base.', 'KB `identifier-drift.md`'],
  'Frontières des modules': ['Prévenir les dépendances directes entre la décision, la planification et la livraison.', 'docs/architecture.fr.md'],
  'Isolation des sessions': ['Vérifier que deux sessions travaillant sur le même dépôt restent indépendantes.', 'KB `concurrent-isolation.md`'],
  'Cycle de vie de l’isolation': ['Vérifier le nettoyage des worktrees et l’intégrité de la copie principale.', 'KB `verify-isolation-chain.md`'],
  'Textes du réveil': ['Détecter un changement involontaire dans le message de réveil.', 'KB `copy-snapshot.md`'],
  'Contrat JSON': ['Vérifier la correspondance du document et des champs déclarés.', 'KB `field-stability-manifest.md`'],
  'Cohérence de la documentation': ['Détecter les noms d’outils, routes, versions et chemins devenus invalides.', 'KB `audit-false-positives.md`'],
  'Contraste': ['Détecter une dégradation du contraste d’un texte ou d’un contrôle.', 'KB `contrast-baseline.md`'],
  'Références aux contrôles': ['Repérer les références à des numéros dont l’ordre peut changer.', 'KB `prose-numbers-drift.md`'],
  'Longueur des lignes': ['Détecter les lignes de réveil difficiles à parcourir.', 'KB `line-length-limit.md`'],
  'Densité d’information': ['Garder accessibles les actions importantes dès le premier écran.', 'KB `information-density.md`'],
  'Identifiants documentés': ['Repérer des noms d’outils ou de routes périmés.', 'KB `identifier-drift.md`'],
  'Sources de la base': ['Vérifier les versions citées et l’existence des références techniques.', 'KB `audit-kb-claims.md`'],
  'Cas de régression': ['Vérifier qu’un défaut injecté fait échouer le contrôle correspondant.', 'KB `recurring-theme-means-missing-check.md` · CHANGELOG 0.9.109'],
  'Liste des régressions': ['Vérifier que la liste publiée correspond aux cas exécutés.', 'scripts/render-regression-doc.mjs'],
  'Codes de sortie': ['Détecter un script qui annonce un échec et retourne un statut de succès.', 'KB `found-problem-but-exit-zero.md`'],
  'Documentation des modes': ['Vérifier que les omissions du mode rapide sont documentées.', 'scripts/render-preflight-modes.mjs'],
  'Textes dupliqués': ['Repérer un libellé complet recopié dans le code.', 'CHANGELOG 0.9.103'],
  'README et comportement': ['Comparer les paramètres, chemins et outils présentés au code.', 'scripts/verify-readme-claims.mjs'],
  'Taille de la réponse du panneau': ['Surveiller le volume de l’état demandé régulièrement par le panneau.', 'scripts/measure-state.mjs'],
  'Croissance de l’état': ['Détecter un historique dont le volume ne reste pas borné.', 'KB `measure-before-trimming.md` · CHANGELOG 0.9.95'],
  'Aperçu dans les deux thèmes': ['Vérifier le rendu du panneau en clair et en sombre.', 'KB `information-density.md`'],
  'Audit de l’interface': ['Repérer les couleurs fixes et les contrôles sans nom accessible.', 'KB `information-density.md`'],
  'Cohérence de la livraison': ['Vérifier la version, le journal, le badge et le tag attendus.', 'MAINTENANCE.md'],
  'Attribution des contributions': ['Détecter l’intégration d’un travail repris sans l’attribution attendue.', 'PR nº 49 et nº 43'],
  'Observation dans DSH': ['Vérifier le filtrage et le réveil sur GitHub avec un hôte DSH simulé.', 'README.md'],
  'Liste de recette': ['Exiger une explication pour chaque nouveau contrôle.', 'KB `explainable-gates.md`'],
  'Textes du panneau': ['Détecter un changement involontaire dans les libellés de l’interface.', 'KB `copy-snapshot.md`'],
  'Nombre de contrôles publié': ['Détecter un écart entre le nombre annoncé et les contrôles exécutés.', 'CHANGELOG 2.0.84'],
}

const missing = names.filter((name) => !WHY[name])

const kbFiles = new Set(readdirSync(join(root, 'docs', 'kb')).filter((f) => f.endsWith('.md')))
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
const versions = new Set([...changelog.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]))
const badEvidence = []
for (const [name, [, evidence]] of Object.entries(WHY)) {
  for (const match of String(evidence).matchAll(/KB `([^`]+)`/g)) {
    if (!kbFiles.has(match[1])) badEvidence.push(name + ' → fiche absente docs/kb/' + match[1])
  }
  for (const match of String(evidence).matchAll(/CHANGELOG (\d+\.\d+\.\d+)/g)) {
    if (!versions.has(match[1])) badEvidence.push(name + ' → version absente du journal ' + match[1])
  }
}
const stale = Object.keys(WHY).filter((name) => !names.includes(name))

function render() {
  const lines = []
  lines.push('# Liste de recette du preflight')
  lines.push('')
  lines.push('Le preflight déclare **' + names.length + '** contrôles. Chaque ligne précise le défaut visé et sa référence.')
  lines.push('')
  lines.push('| Nº | Contrôle | Défaut visé | Référence | Défaut injecté |')
  lines.push('|---|---|---|---|---|')
  names.forEach((name, index) => {
    const [why, evidence] = WHY[name] || ['Explication absente', 'Référence absente']
    lines.push('| ' + (index + 1) + ' | ' + name + ' | ' + why + ' | ' + evidence.replace(/KB `([^`]+)`/g, '[$1](kb/$1)') + ' | ' + (suspect.has(name) ? '⚠️' : (covered.has(name) ? '✅' : (exempt[name] ? '⛔' : '—'))) + ' |')
  })
  const coveredCount = names.filter((name) => covered.has(name)).length
  lines.push('')
  lines.push('✅ Le défaut est injecté par le contrôle automatique. — Injection absente. ⚠️ Le résultat ne réagit pas à l’injection. ⛔ La raison de l’exemption figure dans `test/fixtures/gate-coverage.json`.')
  lines.push('Les injections couvrent **' + coveredCount + '/' + names.length + '** contrôles.')
  lines.push('')
  lines.push('---')
  lines.push('')
  lines.push('Après un changement du preflight, actualisez la liste avec `node scripts/render-acceptance.mjs --write`. Ajoutez une explication et une référence pour chaque nouveau contrôle.')
  return lines.join(String.fromCharCode(10)) + String.fromCharCode(10)
}

const text = render()
const target = join(root, 'docs', 'recette.fr.md')
const mode = process.argv[2] || ''

if (missing.length > 0) {
  console.log('FAIL Contrôles sans explication : ' + missing.join(', '))
  process.exitCode = 1
}
if (badEvidence.length > 0) {
  console.log('FAIL Références introuvables')
  for (const item of badEvidence) console.log('  ' + item)
  process.exitCode = 1
}
if (stale.length > 0) {
  console.log('WARN Contrôles retirés : ' + stale.join(', '))
}

if (mode === '--write') {
  writeFileSync(target, text)
  console.log('Mise à jour de docs/recette.fr.md (' + names.length + ' contrôles)')
} else if (mode === '--check') {
  const saved = existsSync(target) ? readFileSync(target, 'utf8') : ''
  if (saved === text) {
    console.log('PASS Liste de recette conforme au preflight (' + names.length + ' contrôles documentés)')
  } else {
    console.log('FAIL docs/recette.fr.md diffère du preflight. Exécuter node scripts/render-acceptance.mjs --write')
    process.exitCode = 1
  }
} else {
  console.log(text)
}
