// Vérifie le comportement de l’activation et de la désactivation des règles (`enabled`).
//
// Contrat figé (docs/任务书-dsh-gate-v2.md §3.1) :
// - Le champ `enabled` est facultatif et vaut true par défaut ; `enabled:false` désactive explicitement la règle de même id à ce niveau.
// - À id égal, un niveau ultérieur remplace la règle entière, enabled compris. Un niveau antérieur ne peut pas la réactiver ; un niveau ultérieur le peut avec enabled:true.
// - Pour réactiver la règle, il faut la redéfinir entièrement sous le même id. { id, enabled:true } sans type est invalide et fait l’objet d’un diagnostic précis.
// - L’écriture conserve enabled:false (toujours false à la relecture du JSON) et n’ajoute pas le champ enabled aux anciennes configurations qui l’omettent.
// - lintText ignore les règles dont enabled === false, y compris celles de sévérité warn.
// - Les contrôles déterministes précèdent la revue sémantique : s’ils échouent, le modèle n’est pas sollicité.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createGate,
  lintText,
  loadGateConfig,
  mergeConfig,
  normalizeConfig,
  projectGatePath,
  readGateScope,
  validateConfig,
  writeGateConfig,
} from '../lib/index.js'
import { tempDir, writeJsonFile } from '../test-support/helpers.mjs'

const SECRET_TEXT = 'token=ghp_' + 'a'.repeat(30)

const rule = (id, extra = {}) => ({
  id,
  label: id,
  type: 'contains',
  value: id,
  triggers: ['issue.reply', 'pr.reply', 'pr.handle', 'merge', 'release'],
  message: id + ' 命中',
  ...extra,
})

// Définition complète de la règle par défaut « secret » (nécessaire pour la réactiver).
const secretRule = (extra = {}) => ({
  id: 'secret',
  label: '禁止凭证与密钥',
  type: 'regex',
  pattern: 'ghp_[A-Za-z0-9]{20,}',
  triggers: ['issue.reply', 'pr.reply', 'pr.handle', 'merge', 'release'],
  message: '删掉凭证',
  ...extra,
})

// ---------------------------------------------------------------- normalize

test('normalizeConfig : conserve enabled:false', () => {
  const normalized = normalizeConfig({ rules: [rule('secret-rule', { enabled: false })] })
  assert.equal(normalized.rules.length, 1)
  assert.equal(normalized.rules[0].enabled, false)
})

test('normalizeConfig : conserve enabled:true lorsqu’il est explicite', () => {
  const normalized = normalizeConfig({ rules: [rule('secret-rule', { enabled: true })] })
  assert.equal(normalized.rules[0].enabled, true)
})

test('normalizeConfig : omet enabled s’il est absent, pour réécrire les anciennes configurations à l’identique', () => {
  const normalized = normalizeConfig({ rules: [rule('secret-rule')] })
  assert.equal(Object.prototype.hasOwnProperty.call(normalized.rules[0], 'enabled'), false)
})

test('normalizeConfig : un enabled non booléen ne désactive pas la règle, qui reste applicable par sécurité', () => {
  for (const bad of ['false', 0, null, []]) {
    const normalized = normalizeConfig({ rules: [rule('secret-rule', { enabled: bad })] })
    assert.equal(normalized.rules.length, 1, 'Une valeur invalide de enabled ne doit pas supprimer la règle : ' + JSON.stringify(bad))
    assert.notEqual(normalized.rules[0].enabled, false, 'La chaîne "false" ne désactive pas la règle : ' + JSON.stringify(bad))
  }
})

// ----------------------------------------------------------------- lintText

test('lintText : une règle avec enabled:false ne se déclenche pas, même avec la sévérité error', () => {
  const config = { rules: [rule('banned', { type: 'contains', value: '禁止词', enabled: false })] }
  const result = lintText('这里写了禁止词。', config, { trigger: 'issue.reply' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.hits, [])
})

test('lintText : une règle avec enabled:false et la sévérité warn ne produit aucun avertissement', () => {
  const config = { rules: [rule('soft', { type: 'contains', value: '注意', severity: 'warn', enabled: false })] }
  const result = lintText('这里需要注意事项。', config, { trigger: 'issue.reply' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.hits, [])
})

test('lintText : désactiver une règle ne change pas les autres règles du même niveau', () => {
  const config = {
    rules: [
      rule('off', { type: 'contains', value: '禁止词', enabled: false }),
      rule('on', { type: 'contains', value: '禁止词' }),
    ],
  }
  const result = lintText('这里写了禁止词。', config, { trigger: 'issue.reply' })
  assert.equal(result.ok, false)
  assert.deepEqual(result.hits.map((hit) => hit.id), ['on'])
})

// -------------------------------------------------------------- mergeConfig

test('mergeConfig : enabled:false à un niveau ultérieur désactive la règle de même id', () => {
  const base = { name: 'base', rules: [rule('secret-rule')] }
  const merged = mergeConfig(base, { name: 'override', rules: [rule('secret-rule', { enabled: false })] })
  assert.equal(merged.rules.length, 1)
  assert.equal(merged.rules[0].enabled, false)
})

test('mergeConfig : une règle complète à un niveau ultérieur réactive la règle (enabled vaut true par défaut)', () => {
  const base = { name: 'base', rules: [rule('secret-rule', { enabled: false })] }
  const merged = mergeConfig(base, { name: 'override', rules: [rule('secret-rule', { enabled: true })] })
  assert.equal(merged.rules[0].enabled, true)
  const defaulted = mergeConfig(base, { name: 'override', rules: [rule('secret-rule')] })
  assert.equal(Object.prototype.hasOwnProperty.call(defaulted.rules[0], 'enabled'), false, 'Si enabled est absent, la règle est activée par défaut')
})

test('mergeConfig : ajouter une règle d’id différent ne réactive pas la règle désactivée', () => {
  const base = { name: 'base', rules: [rule('secret-rule', { enabled: false })] }
  const merged = mergeConfig(base, { name: 'override', rules: [rule('other-rule')] })
  const secret = merged.rules.find((item) => item.id === 'secret-rule')
  assert.equal(secret.enabled, false)
  assert.deepEqual(merged.rules.map((item) => item.id), ['secret-rule', 'other-rule'])
})

// ----------------------------------------------------------- Fusion effective des quatre niveaux

test('Fusion des quatre niveaux : enabled:false au niveau utilisateur désactive la règle par défaut, même si les niveaux suivants ajoutent d’autres id', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(home, '.dsh', 'state', 'session-superagent', 'gates.json'), {
    name: 'user',
    rules: [secretRule({ enabled: false })],
  })
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    name: 'project',
    rules: [rule('project-only', { value: '项目专属' })],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  const secret = loaded.config.rules.find((item) => item.id === 'secret')
  assert.equal(secret.enabled, false, 'Le résultat de la fusion doit conserver enabled:false')
  const result = lintText(SECRET_TEXT, loaded.config, { trigger: 'issue.reply' })
  assert.equal(result.ok, true, 'La règle désactivée ne doit plus se déclencher')
  assert.deepEqual(result.hits, [])
})

test('Fusion des quatre niveaux : une règle complète avec enabled:true à un niveau ultérieur réactive la règle', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(home, '.dsh', 'state', 'session-superagent', 'gates.json'), {
    name: 'user',
    rules: [secretRule({ enabled: false })],
  })
  writeJsonFile(join(repo, '.superagent', 'gates.local.json'), {
    name: 'local',
    rules: [secretRule({ enabled: true })],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  const secret = loaded.config.rules.find((item) => item.id === 'secret')
  assert.equal(secret.enabled, true, 'enabled:true à un niveau ultérieur doit réactiver la règle')
  assert.equal(lintText(SECRET_TEXT, loaded.config, { trigger: 'issue.reply' }).ok, false)
})

test('Fusion des quatre niveaux : { id, enabled:true } seul est écarté et ne réactive pas la règle en silence', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(home, '.dsh', 'state', 'session-superagent', 'gates.json'), {
    name: 'user',
    rules: [secretRule({ enabled: false })],
  })
  writeJsonFile(join(repo, '.superagent', 'gates.local.json'), {
    name: 'local',
    rules: [{ id: 'secret', enabled: true }],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.equal(loaded.config.rules.length, 10, 'La fusion doit exclure la règle sans type')
  const secret = loaded.config.rules.find((item) => item.id === 'secret')
  assert.equal(secret.enabled, false, 'Une définition incomplète ne doit pas réactiver silencieusement la règle')
})

// ----------------------------------------------------------- validateConfig

test('validateConfig : accepte un enabled booléen et le conserve tel quel', () => {
  const off = validateConfig({ rules: [rule('secret-rule', { enabled: false })] })
  assert.equal(off.ok, true)
  assert.equal(off.config.rules[0].enabled, false)
  const on = validateConfig({ rules: [rule('secret-rule', { enabled: true })] })
  assert.equal(on.ok, true)
  assert.equal(on.config.rules[0].enabled, true)
})

test('validateConfig : rejette un enabled non booléen et nomme le champ dans le diagnostic', () => {
  for (const bad of ['false', 0, null, []]) {
    const checked = validateConfig({ rules: [rule('secret-rule', { enabled: bad })] })
    assert.equal(checked.ok, false, 'Une valeur non booléenne de enabled doit être rejetée : ' + JSON.stringify(bad))
    assert.match(checked.error, /enabled 必须是布尔值/)
  }
})

test('validateConfig : si la règle ne contient que { id, enabled }, le diagnostic signale que type est manquant', () => {
  const checked = validateConfig({ rules: [{ id: 'secret', enabled: true }] })
  assert.equal(checked.ok, false)
  assert.match(checked.error, /规则缺少 type/)
  assert.match(checked.error, /完整规则/)
})

// --------------------------------------------------------- writeGateConfig

test('writeGateConfig : enabled:false reste false après écriture et relecture du JSON', () => {
  const repo = tempDir('gate-write-')
  const home = tempDir('gate-home-')
  const saved = writeGateConfig('project', { version: 1, rules: [rule('secret-rule', { enabled: false })] }, {
    repo,
    home,
    env: {},
  })
  assert.equal(saved.config.rules[0].enabled, false)
  const written = JSON.parse(readFileSync(projectGatePath(repo), 'utf8'))
  assert.equal(written.rules[0].enabled, false)
  assert.equal(validateConfig(written).ok, true, 'La configuration écrite doit rester valide')
  // Le panneau lit **la forme brute de ce niveau** : la normalisation à la lecture ne doit pas supprimer enabled:false.
  const scope = readGateScope('project', { repo, home, env: {} })
  assert.equal(scope.config.rules[0].enabled, false, 'readGateScope doit conserver enabled')
})

test('writeGateConfig : réécrit une ancienne configuration sans lui ajouter le champ enabled', () => {
  const repo = tempDir('gate-write-')
  const home = tempDir('gate-home-')
  writeGateConfig('project', { version: 1, rules: [rule('legacy-rule')] }, { repo, home, env: {} })
  const written = JSON.parse(readFileSync(projectGatePath(repo), 'utf8'))
  assert.equal(Object.prototype.hasOwnProperty.call(written.rules[0], 'enabled'), false)
})

// ------------------------------------------------------------- createGate

test('createGate : une règle désactivée ne bloque pas la réponse', async () => {
  const gate = createGate({
    config: { rules: [rule('banana', { type: 'contains', value: 'banana', enabled: false })] },
  })
  const result = await gate.check({ trigger: 'issue.reply', text: '我要 banana' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.hits, [])
})

test('createGate : les contrôles déterministes précèdent la revue sémantique et, en cas d’échec, le modèle n’est pas sollicité', async () => {
  let calls = 0
  const gate = createGate({
    config: {
      rules: [rule('banana', { type: 'contains', value: 'banana' })],
      semantic: {
        enabled: true,
        baseURL: 'http://gateway.test/v1',
        model: 'test-model',
        mode: 'warn',
        prompt: 'p',
        timeoutMs: 2000,
        maxInputChars: 8000,
      },
    },
    semanticOptions: {
      fetchImpl: async () => {
        calls += 1
        throw new Error('硬门禁已经不过，不该请求模型')
      },
    },
  })
  const result = await gate.check({ trigger: 'merge', text: '我要 banana' })
  assert.equal(result.ok, false)
  assert.ok(result.hits.some((hit) => hit.id === 'banana'))
  assert.equal(calls, 0, 'Le modèle ne doit pas être sollicité après un échec des contrôles déterministes')
  assert.equal(result.semantic.skipped, true)
})

test('createGate : la revue sémantique est demandée si les contrôles déterministes réussissent (témoin positif)', async () => {
  let calls = 0
  const gate = createGate({
    config: {
      rules: [rule('banana', { type: 'contains', value: 'banana' })],
      semantic: {
        enabled: true,
        baseURL: 'http://gateway.test/v1',
        model: 'test-model',
        mode: 'warn',
        prompt: 'p',
        timeoutMs: 2000,
        maxInputChars: 8000,
      },
    },
    semanticOptions: {
      fetchImpl: async () => {
        calls += 1
        return { ok: true, json: async () => ({ choices: [{ message: { content: '{"pass":true,"issues":[]}' } }] }) }
      },
    },
  })
  const result = await gate.check({ trigger: 'merge', text: '干净回复，没有命中任何硬规则。' })
  assert.equal(result.ok, true)
  assert.equal(calls, 1, 'Seule une réponse conforme doit déclencher la revue sémantique')
  assert.equal(result.semantic.skipped, false)
})
