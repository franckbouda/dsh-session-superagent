import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_GATE_PATH,
  LOCAL_GATE_PATH,
  PROJECT_GATE_PATH,
  USER_GATE_PATH,
  localGatePath,
  projectGatePath,
  readGateScope,
  userGatePath,
  validateConfig,
  writeGateConfig,
} from '../lib/index.js'
import { tempDir, writeJsonFile, writeTextFile } from '../test-support/helpers.mjs'

const validRule = (id = 'custom') => ({
  id,
  label: 'Personnalisé',
  type: 'contains',
  value: 'mot interdit',
  triggers: ['issue.reply'],
  message: 'détecté',
})

test('validateConfig accepte une configuration valide et la renvoie sous sa forme normalisée', () => {
  const checked = validateConfig({ version: 1, name: 'x', rules: [validRule()] })
  assert.equal(checked.ok, true)
  assert.equal(checked.config.rules[0].id, 'custom')
  assert.equal(checked.config.rules[0].severity, 'error')
})

test('validateConfig refuse les entrées qui ne sont pas des objets et exige un tableau rules', () => {
  assert.equal(validateConfig(null).ok, false)
  assert.equal(validateConfig([]).ok, false)
  assert.equal(validateConfig('x').ok, false)
  assert.equal(validateConfig({}).ok, false)
  assert.equal(validateConfig({ rules: {} }).ok, false)
})

test('validateConfig refuse les id invalides ou en double', () => {
  assert.equal(validateConfig({ rules: [{ ...validRule(), id: 'Bad' }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), id: 'a' }] }).ok, false)
  assert.equal(validateConfig({ rules: [validRule('a'), validRule('a')] }).ok, false)
})

test('validateConfig refuse les types inconnus et les valeurs invalides de severity', () => {
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'nope' }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), severity: 'fatal' }] }).ok, false)
})

test('validateConfig refuse un champ triggers vide, mal formé ou contenant un déclencheur inconnu', () => {
  assert.equal(validateConfig({ rules: [{ ...validRule(), triggers: [] }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), triggers: ['push'] }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), triggers: 'issue.reply' }] }).ok, false)
})

test('validateConfig refuse les expressions régulières manquantes, invalides ou trop longues', () => {
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'regex' }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'regex', pattern: '(' }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'regex', pattern: 'a'.repeat(401) }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'regex', pattern: 'a', flags: 'zz' }] }).ok, false)
})

test('validateConfig exige une valeur valide pour contains et maxLength', () => {
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'contains', value: '' }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'contains', value: 1 }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'maxLength', value: 0 }] }).ok, false)
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'maxLength', value: 'x' }] }).ok, false)
})

test('validateConfig refuse un pattern invalide pour foreign-ref', () => {
  assert.equal(validateConfig({ rules: [{ ...validRule(), type: 'foreign-ref', pattern: '(' }] }).ok, false)
})

test('validateConfig refuse une section semantic invalide', () => {
  assert.equal(validateConfig({ rules: [], semantic: [] }).ok, false)
  assert.equal(validateConfig({ rules: [], semantic: 'on' }).ok, false)
  assert.equal(validateConfig({ rules: [], semantic: { mode: 'nope' } }).ok, false)
  assert.equal(validateConfig({ rules: [], semantic: { timeoutMs: 0 } }).ok, false)
  assert.equal(validateConfig({ rules: [], semantic: { maxInputChars: -1 } }).ok, false)
  assert.equal(validateConfig({ rules: [], semantic: { enabled: false } }).ok, true)
})

test('writeGateConfig écrit la couche projet, crée une sauvegarde .bak et ne laisse aucun fichier temporaire', () => {
  const repo = tempDir('gate-write-')
  const home = tempDir('gate-home-')
  const path = projectGatePath(repo)
  writeTextFile(path, '{"version":1,"rules":[]}\n')
  const saved = writeGateConfig('project', { version: 1, rules: [validRule('zz')] }, { repo, home, env: {} })
  assert.equal(saved.path, path)
  assert.ok(readFileSync(path, 'utf8').includes('"zz"'))
  assert.ok(readFileSync(path + '.bak', 'utf8').includes('"rules"'))
  const leftovers = readdirSync(join(repo, '.superagent')).filter((name) => name.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).rules.length, 1)
})

test('writeGateConfig crée le répertoire de la couche utilisateur et respecte le chemin défini par DSH_GATE_USER_CONFIG', () => {
  const home = tempDir('gate-home-')
  const custom = join(tempDir('gate-user-'), 'nested', 'gates.json')
  const saved = writeGateConfig('user', { version: 1, rules: [validRule('user-rule')] }, {
    home,
    env: { DSH_GATE_USER_CONFIG: custom },
  })
  assert.equal(saved.path, custom)
  assert.ok(existsSync(custom))
  assert.equal(userGatePath({ home, env: { DSH_GATE_USER_CONFIG: custom } }), custom)
  assert.equal(userGatePath({ home, env: {} }), join(home, '.dsh', 'state', 'session-superagent', 'gates.json'))
})

test('writeGateConfig écrit la couche locale', () => {
  const repo = tempDir('gate-write-')
  const home = tempDir('gate-home-')
  const saved = writeGateConfig('local', { version: 1, rules: [validRule('local')] }, { repo, home, env: {} })
  assert.ok(saved.path.endsWith(join('.superagent', 'gates.local.json')))
  assert.ok(existsSync(saved.path))
})

test('writeGateConfig n’ajoute pas les champs sémantiques par défaut à l’écriture', () => {
  const repo = tempDir('gate-write-')
  const home = tempDir('gate-home-')
  const saved = writeGateConfig('project', { version: 1, rules: [], semantic: { mode: 'block' } }, { repo, home, env: {} })
  const written = JSON.parse(readFileSync(saved.path, 'utf8'))
  assert.deepEqual(written.semantic, { mode: 'block' })
})

test('writeGateConfig refuse la couche default et les configurations invalides', () => {
  const repo = tempDir('gate-write-')
  const home = tempDir('gate-home-')
  assert.throws(() => writeGateConfig('default', { rules: [] }, { repo, home, env: {} }), /scope accepte/)
  assert.throws(() => writeGateConfig('user', { rules: [{ id: 'Bad' }] }, { repo, home, env: {} }), /Identifiant de règle invalide/)
})

test('readGateScope lit la couche par défaut et gère une couche absente', () => {
  const repo = tempDir('gate-repo-')
  const home = tempDir('gate-home-')
  const fallback = readGateScope('default', { repo, home, env: {} })
  assert.equal(fallback.path, DEFAULT_GATE_PATH)
  assert.equal(fallback.config.rules.length, 10)

  const missing = readGateScope('project', { repo, home, env: {} })
  assert.equal(missing.config, null)
})

test('readGateScope relit la couche projet après son écriture', () => {
  const repo = tempDir('gate-repo-')
  const home = tempDir('gate-home-')
  writeJsonFile(projectGatePath(repo), { version: 1, name: 'project', rules: [validRule('p')] })
  const scope = readGateScope('project', { repo, home, env: {} })
  assert.equal(scope.config.name, 'project')
  assert.equal(scope.config.rules[0].id, 'p')
})

test('readGateScope renvoie config:null et une erreur si le JSON est invalide', () => {
  const repo = tempDir('gate-repo-')
  const home = tempDir('gate-home-')
  writeTextFile(projectGatePath(repo), '{ broken')
  const scope = readGateScope('project', { repo, home, env: {} })
  assert.equal(scope.config, null)
  assert.ok(/JSON invalide/.test(scope.error))
})

test('readGateScope refuse une portée inconnue', () => {
  assert.throws(() => readGateScope('nope'), /scope accepte/)
})

test('Les anciens noms d’export USER_GATE_PATH / PROJECT_GATE_PATH / LOCAL_GATE_PATH restent compatibles', () => {
  assert.equal(USER_GATE_PATH, userGatePath)
  assert.equal(PROJECT_GATE_PATH, projectGatePath)
  assert.equal(LOCAL_GATE_PATH, localGatePath)
})
