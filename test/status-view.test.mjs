import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_ACK_LABEL, DEFAULT_PRIORITY, statusView } from '../lib/watch.js'

test('watch_status distingue deux veilles de tickets GitLab sur des instances différentes', () => {
  const entry = { repo: 'equipe/projet', sessionId: 's1', provider: 'gitlab' }
  const publicId = 'gitlab:equipe/projet#s1'
  const customId = 'gitlab:git.exemple.fr/equipe/projet#s1'
  const { watchers } = statusView([
    { ...entry, id: publicId },
    { ...entry, host: 'git.exemple.fr', id: customId },
    { ...entry, kind: 'pr', id: 'pr:' + customId },
  ])
  assert.deepEqual(watchers.map((w) => w.id), [publicId, customId])
  assert.equal(watchers[1].host, 'git.exemple.fr')
})

const configurableFields = (watcher) => ({
  batchLimit: watcher.batchLimit,
  maxWakesPerHour: watcher.maxWakesPerHour,
  sessionMaxWakes: watcher.sessionMaxWakes,
  isolateKeepDays: watcher.isolateKeepDays,
  maxIsolated: watcher.maxIsolated,
  ackLabel: watcher.ackLabel,
  workdir: watcher.workdir,
  priority: watcher.priority,
  ignoreLabels: watcher.ignoreLabels,
  assignee: watcher.assignee,
  allowAuthors: watcher.allowAuthors,
  onlyNewComments: watcher.onlyNewComments,
})

test('statusView transmet tous les champs de configuration inscriptibles et les extensions de priority', () => {
  const entry = {
    repo: 'acme/config', sessionId: 'session-config', wakeTimes: [],
    batchLimit: 3,
    maxWakesPerHour: 4,
    sessionMaxWakes: 24,
    isolateKeepDays: 7,
    maxIsolated: 9,
    ackLabel: 'team:done',
    workdir: 'D:/repo',
    priority: { reopened: false, comments: false, labels: true, unassigned: true, stale: true },
    filters: {
      labels: ['bug'],
      ignoreLabels: ['wontfix', 'duplicate'],
      onlyAssigned: true,
      onlyNewComments: true,
      assignee: 'octocat',
      allowAuthors: ['alice', 'bob'],
    },
  }

  const watcher = statusView([entry]).watchers[0]
  assert.deepEqual(configurableFields(watcher), {
    batchLimit: 3,
    maxWakesPerHour: 4,
    sessionMaxWakes: 24,
    isolateKeepDays: 7,
    maxIsolated: 9,
    ackLabel: 'team:done',
    workdir: 'D:/repo',
    priority: { reopened: false, comments: false, labels: true, unassigned: true, stale: true },
    ignoreLabels: ['wontfix', 'duplicate'],
    assignee: 'octocat',
    allowAuthors: ['alice', 'bob'],
    onlyNewComments: true,
  })
})

test('La configuration par défaut de statusView a des valeurs explicites, et la forme de priority correspond à DEFAULT_PRIORITY', () => {
  const watcher = statusView([{ repo: 'acme/defaults', sessionId: 'session-defaults', wakeTimes: [] }]).watchers[0]

  assert.deepEqual(configurableFields(watcher), {
    batchLimit: 5,
    maxWakesPerHour: 6,
    sessionMaxWakes: 12,
    isolateKeepDays: 3,
    maxIsolated: 5,
    ackLabel: DEFAULT_ACK_LABEL,
    workdir: null,
    priority: DEFAULT_PRIORITY,
    ignoreLabels: [],
    assignee: null,
    allowAuthors: [],
    onlyNewComments: false,
  })
  assert.deepEqual(watcher.priority, DEFAULT_PRIORITY)
  assert.notStrictEqual(watcher.priority, DEFAULT_PRIORITY, 'La priority par défaut ne doit pas partager d’objet mutable')
})

test('Les tableaux retournés par statusView ne partagent aucune modification avec entry ni avec une autre vue', () => {
  const entry = {
    repo: 'acme/copies', sessionId: 'session-copies', wakeTimes: [],
    filters: {
      labels: ['bug'],
      ignoreLabels: ['wontfix'],
      allowAuthors: ['alice'],
    },
  }
  const originals = { labels: ['bug'], ignoreLabels: ['wontfix'], allowAuthors: ['alice'] }
  const first = statusView([entry]).watchers[0]
  const second = statusView([entry]).watchers[0]

  for (const key of Object.keys(originals)) {
    assert.notStrictEqual(first[key], entry.filters[key], key + ' ne doit pas référencer directement le tableau de entry')
    assert.notStrictEqual(first[key], second[key], key + ' ne doit pas partager un tableau entre deux appels')
    first[key].push('view-only')
    assert.deepEqual(entry.filters[key], originals[key], key + ' : modifier une vue ne doit pas polluer entry')
    assert.deepEqual(second[key], originals[key], key + ' : modifier une vue une fois ne doit pas polluer l’autre vue')
  }

  entry.filters.labels[0] = 'source-changed'
  entry.filters.ignoreLabels[0] = 'source-changed'
  entry.filters.allowAuthors[0] = 'source-changed'
  assert.equal(second.labels[0], 'bug', 'Modifier entry.labels ne doit pas polluer en retour les vues déjà retournées')
  assert.equal(second.ignoreLabels[0], 'wontfix', 'Modifier entry.ignoreLabels ne doit pas polluer en retour les vues déjà retournées')
  assert.equal(second.allowAuthors[0], 'alice', 'Modifier entry.allowAuthors ne doit pas polluer en retour les vues déjà retournées')
})

test('Les appels répétés de statusView sont totalement identiques, la sérialisation JSON est stable pour l’ETag', () => {
  const entries = [{
    repo: 'acme/stable', sessionId: 'session-stable', wakeTimes: [],
    batchLimit: 2,
    maxWakesPerHour: 8,
    sessionMaxWakes: 16,
    isolateKeepDays: 5,
    maxIsolated: 4,
    ackLabel: 'stable:done',
    workdir: 'D:/stable',
    priority: { comments: false, stale: true },
    filters: { labels: ['bug'], ignoreLabels: ['wontfix'], assignee: 'octocat', allowAuthors: ['alice'] },
  }]

  const first = statusView(entries)
  const second = statusView(entries)
  assert.deepEqual(first, second)
  assert.equal(JSON.stringify(first), JSON.stringify(second))
})
