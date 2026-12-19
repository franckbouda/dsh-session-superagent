import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_GATE_PATH,
  TRIGGERS,
  lintText,
  loadGateConfig,
  normalizeConfig,
  validateConfig,
} from '../lib/index.js'
import { tempDir } from '../test-support/helpers.mjs'
import { hasSecret, redact } from '../lib/redact.js'

const raw = JSON.parse(readFileSync(new URL('../gates/default.json', import.meta.url), 'utf8'))
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('Le JSON des règles par défaut est valide et les métadonnées du paquet concordent', () => {
  assert.equal(raw.version, 1)
  assert.equal(raw.name, 'default')
  assert.equal(pkg.name, '@mycf711/dsh-gate')
  assert.equal(pkg.version, '0.1.5')
  assert.equal(pkg.bin['dsh-gate'], 'bin/gate.mjs')
  assert.ok(pkg.files.includes('gates/'), 'files doit inclure gates/')
  assert.ok(pkg.files.includes('lib/'), 'files doit inclure lib/')
  assert.ok(pkg.files.includes('bin/'), 'files doit inclure bin/')
})

test('Les règles par défaut sont au nombre de 10, ont des id uniques et passent toutes validateConfig', () => {
  assert.equal(raw.rules.length, 10)
  assert.equal(new Set(raw.rules.map((rule) => rule.id)).size, 10)
  const checked = validateConfig(raw)
  assert.equal(checked.ok, true)
  assert.equal(checked.config.rules.length, 10)
})

test('Les règles par défaut couvrent les cinq déclencheurs', () => {
  const triggers = new Set(raw.rules.flatMap((rule) => rule.triggers))
  assert.deepEqual([...triggers].sort(), [...TRIGGERS].sort())
})

test('La relecture sémantique est désactivée par défaut, en mode warn', () => {
  assert.equal(raw.semantic.enabled, false)
  assert.equal(raw.semantic.mode, 'warn')
  assert.ok(raw.semantic.baseURL.startsWith('http://'))
  assert.ok(raw.semantic.model.length > 0)
})

test('Chacune des 10 règles par défaut détecte effectivement un cas à bloquer', () => {
  const samples = {
    secret: 'ghp_' + 'a'.repeat(30),
    'abs-path': 'Voir D:\\dossier\\x.js',
    'runtime-version': 'runningVersion: 0.10.2',
    'local-machine': 'Problème reproduit sur mon poste',
    'background-job': 'La tâche de fond bash-12345678 continue.',
    'internal-id': 'Voir n9641',
    'foreign-ref': 'Voir aussi #13',
    'unpublished-promise': 'Correction prévue en 0.10.5',
    destructive: 'Je conseille de supprimer la branche',
    empty: '   ',
  }
  for (const [id, text] of Object.entries(samples)) {
    const result = lintText(text, raw, { trigger: 'issue.reply', current: 15 })
    assert.ok(result.hits.some((hit) => hit.id === id), id + ' : aucune détection pour le texte suivant : ' + text)
    assert.equal(result.ok, false, id + ' : la règle aurait dû bloquer ce texte : ' + text)
  }
})

test('Les URL ordinaires ne sont pas prises pour des chemins locaux ni des identifiants internes', () => {
  const text = 'Voir https://example.com/a/b et http://127.0.0.1:3425/v1/models.'
  const result = lintText(text, raw, { trigger: 'issue.reply', current: 15 })
  assert.deepEqual(result.hits, [])
  assert.equal(result.ok, true)
})

test('Les règles françaises distinguent les promesses des versions déjà livrées', () => {
  assert.doesNotMatch(JSON.stringify(raw), /\p{Script=Han}/u)
  const examples = [
    ['Résolu SUR MA MACHINE.', 'local-machine'],
    ['Les tâches en arrière-plan sont terminées.', 'background-job'],
    ['Ce sera corrigé dans la version 2.4.0.', 'unpublished-promise'],
    ['Fermez la demande de fusion d’un tiers.', 'destructive'],
  ]
  for (const [body, id] of examples) {
    const result = lintText(body, raw, { trigger: 'pr.reply' })
    assert.deepEqual(result.hits.map((hit) => hit.id), [id])
    assert.equal(result.ok, false)
  }
  for (const body of ['La version 2.4.0 corrige ce ticket.', 'Étape prévue après validation.', 'La branche concerne ce ticket.']) {
    assert.deepEqual(lintText(body, raw, { trigger: 'pr.reply' }).hits, [])
  }
})

test('Une expression personnalisée ou désactivée remplace le motif livré avec le module', () => {
  const local = raw.rules.find((rule) => rule.id === 'local-machine')
  const body = 'Test effectué sur mon poste.'
  const check = (settings) => lintText(body, { rules: [{ ...local, ...settings }] }, { trigger: 'issue.reply' })
  assert.equal(check({}).ok, false)
  assert.equal(check({ enabled: false }).ok, true)
  assert.equal(check({ triggers: ['merge'] }).ok, true)
  assert.equal(check({ pattern: 'motif personnalisé' }).ok, true)
})

test('Les exemples de jetons GitLab et GitHub sont bloqués et masqués avant la revue', () => {
  for (const prefix of ['glpat-', 'github_pat_', 'ghs_']) {
    const value = prefix + 'A'.repeat(28)
    const result = lintText(value, raw, { trigger: 'merge' })
    assert.deepEqual(result.hits.map((hit) => hit.id), ['secret'])
    assert.equal(hasSecret(value), true)
    assert.equal(redact(value), '***')
    assert.ok(!JSON.stringify(result).includes(value))
  }
  assert.equal(hasSecret('Identifiant de commit ' + 'a'.repeat(32)), false)
})

test('Seule la couche par défaut est chargée lorsque le dépôt et le répertoire utilisateur sont vides', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.deepEqual(loaded.sources.map((source) => source.name), ['default'])
  assert.equal(loaded.config.rules.length, 10)
  assert.deepEqual(loaded.errors, [])
  assert.equal(loaded.sources[0].path, DEFAULT_GATE_PATH)
})

test('normalizeConfig écarte silencieusement les règles invalides et conserve les règles valides', () => {
  const config = normalizeConfig({
    name: ' custom ',
    rules: [
      { id: 'ok', type: 'contains', value: 'x', triggers: ['issue.reply'], message: 'ok' },
      { id: 'Bad', type: 'contains', value: 'x' },
      { id: 'bad-regex', type: 'regex', pattern: '(' },
      { id: 'bad-type', type: 'nope' },
      { id: 'bad-trigger', type: 'contains', value: 'x', triggers: ['nope'] },
      null,
    ],
  })
  assert.equal(config.name, 'custom')
  assert.deepEqual(config.rules.map((rule) => rule.id), ['ok'])
  assert.equal(config.semantic, undefined)
})

test('Une règle sans triggers ne s’applique par défaut qu’aux déclencheurs de réponse', () => {
  const config = {
    version: 1,
    rules: [{ id: 'custom', label: 'Personnalisé', type: 'contains', value: 'mot interdit', message: 'détecté' }],
  }
  assert.equal(lintText('Ce texte contient un mot interdit', config, { trigger: 'issue.reply' }).ok, false)
  assert.equal(lintText('Ce texte contient un mot interdit', config, { trigger: 'merge' }).ok, true)
})

test('Des règles invalides ne provoquent pas un blocage systématique', () => {
  const config = normalizeConfig({
    rules: [
      { id: 'empty-contains', type: 'contains', value: '', triggers: ['issue.reply'] },
      { id: 'bad-max', type: 'maxLength', value: 0, triggers: ['issue.reply'] },
      { id: 'ok-rule', type: 'contains', value: 'x', triggers: ['issue.reply'], message: 'ok' },
    ],
  })
  assert.deepEqual(config.rules.map((rule) => rule.id), ['ok-rule'])
  assert.equal(lintText('Un commentaire libre', config, { trigger: 'issue.reply' }).ok, true)
})

test('Le chemin des règles par défaut pointe vers gates/default.json dans le paquet', () => {
  assert.ok(DEFAULT_GATE_PATH.endsWith(join('gates', 'default.json')))
})
