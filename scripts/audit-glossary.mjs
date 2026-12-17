// Comparer le glossaire aux libellés visibles du panneau pour la même langue.
// Une définition manquante bloque le contrôle. Une entrée inutilisée entraîne un avertissement.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { deskQueue, loadClient, walk } from '../test/fixtures/panel-harness.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))

// Chaque ligne associe un terme du glossaire à ses variantes dans le panneau.
// Garder les termes techniques même s’ils ne figurent pas dans les vues actuelles.
const technical = {
  fr: [
    ['Limites', 'limite', 'plafond', 'plafonds'], ['Limitation', 'limitations'],
    ['Vérification périodique', 'vérifications périodiques', 'interrogation', 'interrogations', 'polling'],
    ['Réveil', 'réveils'], ['Exécution isolée', 'exécutions isolées', 'isolation'],
    ['Copie temporaire', 'copies temporaires', 'copie de travail temporaire', 'copies de travail temporaires'],
    ['Filtres', 'filtre'], ['Plages actives', 'plage active', 'plage horaire', 'plages horaires'],
    ['Identifiants', 'identifiant'], ['ack', 'acquittement'], ['goal', 'objectif', 'objectifs'],
    ['Suivi', 'suivis'], ['Délai de refroidissement', 'cooldown'], ['Niveau de suivi', 'watermark'],
    ['Déduplication'], ['Idempotence'], ['Curseur', 'curseurs'],
  ],
}

function nodeText(node) {
  return walk(node).filter((part) => part.type === '#text').map((part) => part.text).join('').trim()
}

function glossary(locale) {
  const { registrations, render } = loadClient()
  const desk = registrations.find(({ opts }) => opts.name === 'main' && opts.key === 'session-superagent')
  const body = { locale, watchers: [] }
  const queue = deskQueue({ loading: false, error: null, body }, null, {}, 'settings')
  queue[14] = 'glossary'
  const lists = walk(render(desk, queue)).filter((node) =>
    node.type === 'dl' && node.props.className?.split(/\s+/).includes('dt-kv'))
  if (lists.length !== 1) throw new Error('Une liste de définitions attendue, ' + lists.length + ' trouvée(s).')
  return lists[0].props.children.map((row) => {
    const term = row.props.children.find((node) => node.type === 'dt')
    const description = row.props.children.find((node) => node.type === 'dd')
    return { term: nodeText(term), description: nodeText(description) }
  })
}

function panelLabels(locale) {
  const rendered = execFileSync(process.execPath, ['scripts/render-panel-copy.mjs', '--locale=' + locale],
    { cwd: root, encoding: 'utf8' })
  return rendered.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2))
}

function normalize(text, locale) {
  const lower = text.normalize('NFC').toLocaleLowerCase(locale)
  // Les espaces délimitent les mots pour reconnaître aussi « ack » dans watch_ack et « objectif » dans l’objectif.
  return locale === 'fr' ? ' ' + lower.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ' : lower
}

function audit(locale) {
  const entries = glossary(locale)
  const labels = panelLabels(locale)
  if (!entries.length || !labels.length) throw new Error('Le glossaire ou la liste des textes du panneau est vide.')

  const copy = labels.map((label) => normalize(label, locale)).join('\n')
  const terms = new Set(entries.map(({ term }) => normalize(term, locale)))
  const appears = (word) => copy.includes(normalize(word, locale))
  const missing = technical[locale].filter(([term, ...forms]) =>
    [term, ...forms].some(appears) && !terms.has(normalize(term, locale)))
  const incomplete = entries.filter(({ term, description }) => !term || !description)
  const unused = entries.filter(({ term }) => {
    const forms = technical[locale].find(([title]) => title === term) || [term]
    return !forms.some(appears)
  })

  // Le contrôle préalable lit le nombre d’entrées du glossaire français et les avertissements en retrait.
  console.log('Glossaire français : ' + entries.length + ' entrées')
  console.log('[' + locale + '] ' + labels.length + ' libellés, ' + unused.length + ' entrées absentes des vues échantillonnées.')
  for (const { term } of unused) console.log('  [' + locale + '] ' + term)
  for (const [term] of missing) console.error('FAIL [' + locale + '] Terme employé sans entrée de glossaire : ' + term)
  for (const { term } of incomplete) console.error('FAIL [' + locale + '] Entrée incomplète : ' + (term || '(terme vide)'))
  if (missing.length || incomplete.length) process.exitCode = 1
  else console.log('PASS [' + locale + '] Tous les termes techniques employés ont une définition.')
}

for (const locale of ['fr']) {
  try {
    audit(locale)
  } catch (error) {
    console.error('FAIL [' + locale + '] ' + error.message)
    process.exitCode = 1
  }
}
