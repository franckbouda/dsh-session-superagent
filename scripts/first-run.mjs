// Démonstration hors ligne du premier réveil, avec les fonctions de production.
// Sans argument, afficher le résultat. --check compare le rendu à la référence
// en français et --write la régénère après une modification validée.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverCopy } from '../lib/server-copy.js'
import { classifyGhError } from '../lib/gh-format.js'
import {
  accessNote,
  batchFresh,
  decideWake,
  formatWatchText,
  hasAckLabel,
  normalizeFilters,
  pickSuggestion,
  repoBadges,
  repoStructureNote,
  summarizeByRepo,
} from '../lib/watch.js'
import { partitionItems } from '../test/fixtures/legacy-watermark.mjs'

const REPO = 'acme/widgets'
const NOW = Date.UTC(2026, 10, 2, 10, 0, 0)
const iso = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString()

function renderExample() {
  const locale = 'fr'
  const copy = serverCopy(locale)
  const brandName = 'SuperAgent'
  const items = [
    {
      number: 42, title: "Écran blanc à la connexion avec Safari", state: 'open', html_url: 'https://github.com/' + REPO + '/issues/42',
      user: { login: 'customer-a' }, labels: [{ name: 'bug' }], assignees: [], comments: 3,
      updated_at: iso(12), body: "Ouvrir Safari, puis cliquer sur Connexion.",
    },
    {
      number: 43, title: "Ajouter un export CSV", state: 'open', html_url: 'https://github.com/' + REPO + '/issues/43',
      user: { login: 'customer-b' }, labels: [{ name: 'enhancement' }], assignees: [], comments: 0,
      updated_at: iso(40), body: "Nous exportons un rapport chaque semaine.",
    },
    {
      number: 77, title: "Corriger l’alignement de l’en-tête du tableau", state: 'open', html_url: 'https://github.com/' + REPO + '/pull/77',
      user: { login: 'contributor' }, labels: [], assignees: [], comments: 1,
      updated_at: iso(90), body: "Cette PR corrige l’en-tête du tableau.", pull_request: { url: 'x' },
    },
  ]

  const watcher = { id: REPO + '#session-demo', repo: REPO, sessionId: 'session-demo', seen: {}, lastReported: {}, wakeTimes: [] }
  const out = []
  const say = (line = '') => out.push(line)

  say("===== 1. Repérer les nouveautés sur le dépôt =====")
  const { fresh, absorbed } = partitionItems(items, watcher, { now: NOW, cooldownMs: 180_000 })
  say(`Sur les ${items.length} éléments modifiés, ${fresh.length} sont nouveaux et ${absorbed.length} sont encore dans le délai de répétition.`)

  say('')
  say("===== 2. Limiter le nombre d’éléments par réveil =====")
  const listed = batchFresh(fresh, 2)
  // La priorité peut changer l’ordre. Soustraire les numéros retenus.
  const listedNumbers = new Set(listed.map((item) => item.number))
  const rest = fresh.filter((item) => !listedNumbers.has(item.number))
  say(`Pour un lot de deux, ${listed.length} éléments sont retenus et ${rest.length} reste à traiter au prochain passage.`)
  say("Sélection : " + listed.map((item) => '#' + item.number + ' ' + item.title).join(' / '))

  say('')
  say("===== 3. Message reçu dans la session =====")
  const text = formatWatchText(REPO, listed, {
    // Le temps écoulé doit rester identique quelle que soit la date du test.
    now: NOW, locale, brandName,
    more: rest.length,
    restNumbers: rest.map((item) => item.number),
    goal: "Répondre aux utilisateurs dans la journée.",
    access: accessNote({ repo: REPO, push: true }, locale),
    criteria: [
      "Indiquer les fichiers modifiés et le motif.",
      "Préciser les tests exécutés et leurs résultats.",
      "Commenter le ticket et appliquer l’étiquette avec watch_ack.",
    ],
    changedTotal: fresh.length,
    batchLimit: listed.length,
    skippedReasons: {},
  })
  say(text)

  say('')
  say("===== 3b. Motifs affichés lorsque certains éléments sont écartés =====")
  // Ces motifs concernent uniquement le sondage en cours.
  const skippedText = formatWatchText(REPO, listed, {
    now: NOW, locale, brandName,
    changedTotal: 7,
    batchLimit: listed.length,
    skippedReasons: { 'élément fermé': 2, robot: 1, 'déjà traité': 1 },
  })
  const skipLine = skippedText.split(String.fromCharCode(10)).find((line) => line.includes("Pourquoi ces éléments"))
  say(skipLine || "Motifs absents du message, vérifier le rendu.")

  say('')
  say("===== 4. État visible dans le panneau =====")
  watcher.deferReason = null
  const groups = summarizeByRepo([{ ...watcher, enabled: true, lastWake: iso(5), silentWakes: 0 }])
  say("Par dépôt : " + groups.map((g) => g.repo + " (" + g.count + " veille)").join(", "))
  say("Badges : " + (repoBadges({ repo: REPO, push: true, hasIssues: true }).map((b) => b.text).join(' / ') || "aucun"))

  say('')
  say("===== 5. Messages sur les capacités du dépôt =====")
  // Présenter les diagnostics longs en plusieurs lignes sans altérer la notification.
  const diagnostic = (label, text) => {
    say('· ' + label)
    let line = ''
    for (const word of text.split(/\s+/)) {
      if (line && [...line].length + [...word].length > 115) {
        say('    ' + line)
        line = ''
      }
      line = line ? line + ' ' + word : word
    }
    say('    ' + line)
  }
  diagnostic('Dépôt archivé', repoStructureNote({ repo: REPO, archived: true }, copy))
  diagnostic("Tickets désactivés", repoStructureNote({ repo: REPO, hasIssues: false }, copy))
  diagnostic("Lecture seule", accessNote({ repo: REPO, push: false }, locale))
  say("· Suggestion pour acme/wid — " + (pickSuggestion('acme/wid', ['acme/widgets', 'acme/gadgets']) || "aucun"))
  say('· Ignorer un élément déjà traité — ' + (hasAckLabel({ labels: [{ name: 'SuperAgent:traité' }] }, 'SuperAgent:traité') ? 'oui' : 'non'))

  say('')
  say("===== 5b. Erreur de la forge ou session occupée =====")
  const failures = [
    'Get "https://api.github.com/repos/a/b/issues?per_page=20": EOF',
    'HTTP 403: API rate limit exceeded for user ID 1',
    'HTTP 404: Not Found',
  ]
  for (const raw of failures) {
    const got = classifyGhError(raw, copy)
    diagnostic('Panneau (' + got.kind + ')', got.short)
    diagnostic('Conseil', got.hint || 'aucun')
  }
  say('')
  diagnostic('Session occupée, réveil différé', decideWake('running', undefined, copy).reason)
  say('· Session disponible, réveil autorisé — ' + (decideWake('idle', undefined, copy).ok ? 'oui' : 'non'))
  say("    Le panneau indique la raison du report. La veille reprend lorsque la session se libère.")
  say('')
  say("===== 6. Filtres par défaut =====")
  const filters = normalizeFilters({})
  say(JSON.stringify(filters, null, 2))

  return out.join('\n') + '\n\n'
}

const args = process.argv.slice(2)
const mode = args.find((arg) => arg === '--check' || arg === '--write')
const selected = args.find((arg) => arg.startsWith('--locale='))?.slice(9)
if (selected && selected !== 'fr') throw new Error('Cet exemple est uniquement disponible en français.')
const name = 'docs/exemple-reveil.fr.md'
const target = join(dirname(fileURLToPath(import.meta.url)), '..', name)
const rendered = renderExample()
const wanted = '# Exemple de réveil généré par SuperAgent\n\n```text\n' + rendered + '```\n'
if (mode === '--write') {
  writeFileSync(target, wanted)
  console.log('OK ' + name)
} else if (mode === '--check') {
  if (existsSync(target) && readFileSync(target, 'utf8') === wanted) {
    console.log('PASS ' + name)
  } else {
    console.error('FAIL ' + name + ' — node scripts/first-run.mjs --write')
    process.exitCode = 1
  }
} else {
  console.log(rendered)
}
