// Les six scénarios reproduisent les arguments réels de pollWithItems.
// audit-line-length.mjs mesure aussi les messages longs que le premier lancement ne couvre pas.
//   node scripts/wake-samples.mjs          # Afficher les textes complets
//   node scripts/wake-samples.mjs --stats  # Afficher les longueurs
import { wakeCriteria, formatWatchText, mergeWakeTexts, accessNote } from '../lib/watch.js'

// Date fixe pour que la durée d’inactivité et les empreintes des exemples restent stables.
const SAMPLE_NOW = Date.parse('2026-12-05T12:00:00Z')

const item = (n, extra = {}) => ({
  number: n,
  title: 'Ticket ' + n + ' — Corriger la valeur nulle lors de la connexion',
  state: 'open',
  html_url: 'https://github.com/acme/widgets/issues/' + n,
  user: { login: 'octocat' },
  labels: [{ name: 'bug' }, { name: 'P1' }],
  comments: 3,
  updated_at: '2026-11-05T08:00:00Z',
  ...extra,
})

const base = (fresh, options = {}) => ({
  repo: 'acme/widgets',
  fresh,
  options: {
    now: SAMPLE_NOW,
    more: 0,
    batchLimit: 5,
    changedTotal: fresh.length,
    goal: null,
    identityBound: true,
    access: accessNote({ canPush: true, hasIssues: true }),
    criteria: wakeCriteria({}),
    skippedReasons: null,
    ...options,
  },
})

const longTitle = 'Corriger la connexion et décrire la marche à suivre en détail. '.repeat(3)
const longGoal = 'Corriger les incidents P1 en 24 h. '.repeat(3).trim()

export const SAMPLES = [
  { name: '① Un ticket', spec: base([item(51)]) },
  {
    name: '② Sept tickets, limite de cinq',
    spec: base([1, 2, 3, 4, 5].map((n) => item(n)), { more: 2, changedTotal: 7 }),
  },
  { name: '③ Objectif du client', spec: base([item(52)], { goal: 'Traiter uniquement les P0 et P1.' }) },
  {
    name: '④ État de la PR et de la CI',
    spec: base([item(53, { linkedPr: [{ number: 87, state: 'OPEN', ci: 'FAILURE', mergeable: 'CONFLICTING' }] })]),
  },
  {
    name: '⑤ Motifs du filtrage',
    spec: base([item(54)], { skippedReasons: { 'fermé': 3, 'traité': 2, 'exclu': 1 }, changedTotal: 6 }),
  },
  { name: '⑥ Titre et objectif longs', spec: base([item(55, { title: longTitle })], { goal: longGoal }) },
]

export function buildSamples() {
  return SAMPLES.map(({ name, spec }) => ({
    name,
    text: formatWatchText(spec.repo, spec.fresh, spec.options),
  }))
}

/** Deux veilles avec les mêmes consignes finales, à conserver une seule fois après la fusion. */
export function buildMerged() {
  const a = formatWatchText('acme/widgets', [item(61)], { now: SAMPLE_NOW, batchLimit: 5, changedTotal: 1, criteria: wakeCriteria({}) })
  const b = formatWatchText('acme/other', [item(62)], { now: SAMPLE_NOW, batchLimit: 5, changedTotal: 1, criteria: wakeCriteria({}) })
  return { name: '⑦ Fusion de deux veilles', text: mergeWakeTexts([a, b]) }
}

const stat = (text) => {
  const lines = text.split(String.fromCharCode(10))
  const longest = lines.reduce((max, line) => Math.max(max, [...line].length), 0)
  return { lines: lines.length, chars: [...text].length, longest }
}

if (process.argv[1] && process.argv[1].endsWith('wake-samples.mjs')) {
  const all = [...buildSamples(), buildMerged()]
  if (process.argv.includes('--stats')) {
    for (const { name, text } of all) {
      const s = stat(text)
      console.log(name.padEnd(32) + s.lines + ' lignes / ' + s.chars + ' caractères / maximum ' + s.longest)
    }
  } else {
    for (const { name, text } of all) {
      console.log('='.repeat(60))
      console.log(name)
      console.log('='.repeat(60))
      console.log(text)
      console.log('')
    }
  }
}
