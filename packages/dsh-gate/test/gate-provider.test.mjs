import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createGate } from '../lib/index.js'
import { tempDir, writeJsonFile } from '../test-support/helpers.mjs'

const customConfig = (extra = {}) => ({
  version: 1,
  name: 'custom',
  rules: [
    {
      id: 'banana',
      label: 'Éviter la banane',
      type: 'contains',
      value: 'banana',
      triggers: ['issue.reply', 'merge', 'release'],
      message: 'Ne citez pas la banane.',
    },
  ],
  ...extra,
})

const semanticConfig = (mode = 'warn') => ({
  ...customConfig(),
  semantic: {
    enabled: true,
    baseURL: 'http://gateway.test/v1',
    model: 'test-model',
    mode,
    prompt: 'p',
    timeoutMs: 2000,
    maxInputChars: 8000,
  },
})

test('createGate expose un GateProvider de structure stable', async () => {
  const gate = createGate({ config: customConfig() })
  assert.equal(gate.id, 'dsh-gate')
  assert.equal(gate.version, '0.1.5')
  assert.equal(typeof gate.check, 'function')
  const result = await gate.check({ trigger: 'issue.reply', text: 'Réponse conforme' })
  assert.deepEqual(result, { ok: true, hits: [], semantic: { skipped: true } })
})

test('check utilise issue.reply par défaut et la règle de réponse vide bloque un texte vide', async () => {
  const gate = createGate({ home: tempDir('gate-provider-home-'), env: {} })
  const result = await gate.check({ text: '   ', repo: tempDir('gate-provider-repo-') })
  assert.equal(result.ok, false)
  assert.ok(result.hits.some((hit) => hit.id === 'empty'))
})

test('check utilise la configuration personnalisée et conserve la structure de hits', async () => {
  const gate = createGate({ config: customConfig() })
  const result = await gate.check({ trigger: 'issue.reply', text: 'Je choisis banana' })
  assert.equal(result.ok, false)
  assert.deepEqual(result.hits, [
    { id: 'banana', label: 'Éviter la banane', severity: 'error', message: 'Ne citez pas la banane.' },
  ])
})

test('check lit le fichier .superagent/gates.json du dépôt', async () => {
  const repo = tempDir('gate-provider-repo-')
  const home = tempDir('gate-provider-home-')
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    version: 1,
    name: 'project',
    rules: [
      {
        id: 'no-pineapple',
        label: 'Éviter l’ananas',
        type: 'contains',
        value: 'pineapple',
        triggers: ['issue.reply'],
        message: 'Ne citez pas l’ananas.',
      },
    ],
  })
  const gate = createGate({ repo, home, env: {} })
  const result = await gate.check({ trigger: 'issue.reply', text: 'Présence de pineapple' })
  assert.equal(result.ok, false)
  assert.equal(result.hits[0].id, 'no-pineapple')
})

test('check prend en charge current pour repérer les références hors sujet', async () => {
  const home = tempDir('gate-provider-home-')
  const repo = tempDir('gate-provider-repo-')
  const gate = createGate({ home, env: {} })
  const clean = await gate.check({ trigger: 'issue.reply', text: 'Le ticket #15 est corrigé.', current: 15, repo })
  assert.equal(clean.ok, true)
  const foreign = await gate.check({ trigger: 'issue.reply', text: 'Voir aussi #13.', current: 15, repo })
  assert.equal(foreign.ok, false)
  assert.ok(foreign.hits.some((hit) => hit.id === 'foreign-ref'))
})

test('La revue sémantique ne s’applique qu’à merge et release : issue.reply ne sollicite pas le modèle', async () => {
  let calls = 0
  const gate = createGate({
    config: semanticConfig(),
    semanticOptions: {
      fetchImpl: async () => {
        calls += 1
        throw new Error('Appel inattendu')
      },
    },
  })
  const result = await gate.check({ trigger: 'issue.reply', text: 'Texte soumis' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.semantic, { skipped: true })
  assert.equal(calls, 0)
})

test('merge en mode warn : un problème sémantique produit un avertissement sans bloquer', async () => {
  const gate = createGate({
    config: semanticConfig('warn'),
    semanticOptions: {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ choices: [{ message: { content: '{"pass":false,"issues":[{"rule":"scope","reason":"Réponse hors sujet"}]}' } }] }),
      }),
    },
  })
  const result = await gate.check({ trigger: 'merge', text: 'Texte soumis' })
  assert.equal(result.ok, true)
  assert.equal(result.semantic.skipped, false)
  assert.equal(result.hits.length, 1)
  assert.equal(result.hits[0].severity, 'warn')
})

test('release en mode block : un problème sémantique est classé error et bloque la réponse', async () => {
  const gate = createGate({
    config: semanticConfig('block'),
    semanticOptions: {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ choices: [{ message: { content: '{"pass":false,"issues":[{"rule":"evidence","reason":"Vérification absente"}]}' } }] }),
      }),
    },
  })
  const result = await gate.check({ trigger: 'release', text: 'Texte soumis' })
  assert.equal(result.ok, false)
  assert.equal(result.hits[0].severity, 'error')
})

test('semantic:false désactive la revue sémantique même si la configuration l’active', async () => {
  let calls = 0
  const gate = createGate({
    config: semanticConfig(),
    semantic: false,
    semanticOptions: {
      fetchImpl: async () => {
        calls += 1
        throw new Error('Appel inattendu')
      },
    },
  })
  const result = await gate.check({ trigger: 'merge', text: 'Texte soumis' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.semantic, { skipped: true })
  assert.equal(calls, 0)
})

test('Les contrôles déterministes passent en premier : en cas d’échec, le modèle n’est pas sollicité et le verdict reste bloquant', async () => {
  let calls = 0
  const gate = createGate({
    config: semanticConfig(),
    semanticOptions: {
      fetchImpl: async () => {
        calls += 1
        throw new Error('gateway down')
      },
    },
  })
  const result = await gate.check({ trigger: 'merge', text: 'banana' })
  assert.equal(result.ok, false)
  assert.ok(result.hits.some((hit) => hit.id === 'banana'))
  assert.equal(calls, 0, 'Le modèle ne doit pas être sollicité après un échec des contrôles déterministes')
  assert.equal(result.semantic.skipped, true)
})

test('Si la revue sémantique est indisponible, la réponse passe quand les contrôles déterministes réussissent', async () => {
  const gate = createGate({
    config: semanticConfig(),
    semanticOptions: {
      fetchImpl: async () => {
        throw new Error('gateway down')
      },
    },
  })
  const result = await gate.check({ trigger: 'merge', text: 'Réponse conforme aux contrôles déterministes.' })
  assert.equal(result.ok, true)
  assert.equal(result.semantic.ok, true)
  assert.match(result.semantic.warning, /Revue indisponible/)
})

test('check rejette une valeur inconnue de trigger', async () => {
  const gate = createGate({ config: customConfig() })
  await assert.rejects(() => gate.check({ trigger: 'push', text: 'x' }), /Le déclencheur doit appartenir/)
})
