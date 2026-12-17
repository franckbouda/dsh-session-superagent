// Instantané des textes visibles dans les quatre onglets et le formulaire de surveillance.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deskForm, deskQueue, loadClient, walk, watcher } from '../test/fixtures/panel-harness.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const snap = {
  loading: false,
  error: null,
  body: {
    sessionGoal: null,
    sessionTitle: 'Session de maintenance',
    credentials: {},
    sessionUsage: { used: 3, cap: 12, capped: 1, suggest: 18 },
    watchers: [
      watcher('acme/widgets', {
        id: 'acme/widgets#s1',
        lastWake: new Date(Date.now() - 47 * 3600 * 1000).toISOString(),
        deferReason: 'cap-session',
        lastDeferred: 'Cette session a déjà reçu 12 réveils en une heure.',
        silentWakes: 2,
        daily: { days: 3, total: 9, avg: 3, today: 4 },
        busy: true,
        repoAccess: { push: false, archived: false, hasIssues: true },
        lastError: 'Requête API GitHub interrompue.',
      }),
    ],
  },
}


const tabs = [['overview', 'Vue d’ensemble'], ['judge', 'Décisions'], ['trigger', 'Déclencheurs'], ['settings', 'Réglages']]

function renderSnapshot(locale) {
  const { registrations, render, context } = loadClient()
  const desk = registrations.find((entry) => entry.opts.name === 'main' && entry.opts.key === 'session-superagent')
  // L’hôte simulé fournit les exemples, y compris les titres et les notes saisis dans le panneau.
  const body = {
    ...snap.body, locale, sessionTitle: 'Session de maintenance', defaultAckLabels: { github: 'traité' },
    watchers: snap.body.watchers.map((item) => ({
      ...item, title: 'Maintenance des composants', ackLabel: 'traité',
      lastDeferred: 'Cette session a déjà reçu 12 réveils en une heure.',
      lastError: 'Requête API GitHub : EOF',
    })),
  }
  {
    context.get('sessions').list.getSnapshot = () => ({
      phase: 'ready', byId: { s1: { title: 'Session de maintenance' }, 'session-a': { title: 'Session A' } },
    })
  }
  const lines = ['# Textes du panneau', '', 'Cette référence est générée par `scripts/render-panel-copy.mjs` à partir du panneau français et de données de démonstration.', '']

  function section(heading, tab, data, kinds) {
    const unique = new Set()
    for (const kind of kinds) {
      const fixture = { loading: false, error: null, body: data }
      const queue = deskQueue(fixture, null, {}, tab)
      queue[3] = { ...deskForm, watchKind: kind }
      queue[23] = 'SuperAgent'
      for (const node of walk(render(desk, queue))) {
        if (node.type === '#text' && node.text.trim()) unique.add(node.text.trim())
      }
    }
    lines.push('## ' + heading, '', unique.size + ' libellés.', '')
    for (const item of unique) lines.push('- ' + item.replace(/\n/g, ' '))
    lines.push('')
  }

  for (const [tab, title] of tabs) {
    section(title, tab, body, tab === 'trigger' ? ['issue', 'pr', 'repository'] : ['issue'])
  }
  section('Premier démarrage', 'overview',
    { locale, sessionGoal: null, sessionTitle: null, credentials: {}, sessionUsage: null, watchers: [] }, ['issue'])
  return lines.join('\n')
}

const mode = process.argv.find((arg) => arg === '--check' || arg === '--write')
const limitFlag = process.argv.indexOf('--limit')
// Le français est contrôlé à partir de la référence examinée. Les aides longues
// restent visibles dans le fichier, les boutons sont vérifiés séparément dans DSH.
const maxLong = limitFlag > 0 ? Number(process.argv[limitFlag + 1]) : 22
for (const locale of ['fr']) {
  const name = 'docs/textes-interface.fr.md'
  const target = join(root, name)
  const body = renderSnapshot(locale)
  if (mode === '--write') {
    writeFileSync(target, body)
    console.log('Référence mise à jour · ' + name)
  } else if (mode === '--check') {
    const items = body.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2))
    const longOnes = items.filter((item) => [...item].length > 80)
    if (longOnes.length > maxLong) {
      console.error('FAIL ' + longOnes.length + ' textes dépassent 80 caractères (maximum ' + maxLong + ')')
      process.exitCode = 1
    }
    if (!existsSync(target) || readFileSync(target, 'utf8') !== body) {
      console.error('FAIL ' + name + ' ne correspond plus aux textes du panneau. Exécutez node scripts/render-panel-copy.mjs --write puis relisez les changements.')
      process.exitCode = 1
    } else {
      console.log('PASS ' + name + ' (' + items.length + (items.length === 1 ? ' libellé visible)' : ' libellés visibles)'))
    }
  } else {
    console.log(body)
  }
}
