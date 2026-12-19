import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { loadGateConfig, mergeConfig } from '../lib/index.js'
import { tempDir, writeJsonFile, writeTextFile } from '../test-support/helpers.mjs'

const rule = (id, extra = {}) => ({
  id,
  label: id,
  type: 'contains',
  value: id,
  triggers: ['issue.reply'],
  message: id,
  ...extra,
})

test('Fusion des quatre couches : default → user → project → local ; les règles de même id sont remplacées, les autres ajoutées', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(home, '.dsh', 'state', 'session-superagent', 'gates.json'), {
    name: 'user',
    rules: [
      rule('secret', {
        label: 'Règle utilisateur',
        type: 'contains',
        value: 'Seulement ici',
        message: 'Règle utilisateur détectée',
      }),
      rule('user-only'),
    ],
  })
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    name: 'project',
    rules: [rule('project-only')],
  })
  writeJsonFile(join(repo, '.superagent', 'gates.local.json'), {
    name: 'local',
    rules: [rule('local-only')],
  })

  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.deepEqual(loaded.sources.map((source) => source.name), ['default', 'user', 'project', 'local'])
  assert.equal(loaded.config.name, 'local')
  // 10 règles par défaut (dont secret, remplacée) + user-only / project-only / local-only = 13 règles.
  assert.equal(loaded.config.rules.length, 13)
  assert.equal(loaded.config.rules.filter((item) => item.id === 'secret').length, 1)
  const secret = loaded.config.rules.find((item) => item.id === 'secret')
  assert.equal(secret.message, 'Règle utilisateur détectée')
  assert.equal(secret.type, 'contains')
  assert.deepEqual(secret.triggers, ['issue.reply'])
  for (const id of ['user-only', 'project-only', 'local-only']) {
    assert.ok(loaded.config.rules.some((item) => item.id === id), id + ' : la règle aurait dû être ajoutée')
  }
  assert.deepEqual(loaded.errors, [])
})

test('La couche utilisateur peut activer la relecture sémantique et choisir le modèle', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(home, '.dsh', 'state', 'session-superagent', 'gates.json'), {
    name: 'user',
    rules: [],
    semantic: { enabled: true, baseURL: 'http://user.example/v1', model: 'user-model', mode: 'warn', prompt: 'p' },
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.equal(loaded.config.semantic.enabled, true)
  assert.equal(loaded.config.semantic.model, 'user-model')
  assert.equal(loaded.config.semantic.baseURL, 'http://user.example/v1')
})

test('Une demande d’activation de la relecture sémantique dans la couche projet est ignorée et signalée comme erreur', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(home, '.dsh', 'state', 'session-superagent', 'gates.json'), {
    name: 'user',
    rules: [],
    semantic: { enabled: true, baseURL: 'http://user.example/v1', model: 'user-model', prompt: 'p' },
  })
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    name: 'project',
    rules: [],
    semantic: { enabled: true, baseURL: 'http://project.example/v1', model: 'project-model' },
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.equal(loaded.config.semantic.enabled, true)
  // La couche projet ne peut pas changer le modèle choisi par l’utilisateur.
  assert.equal(loaded.config.semantic.model, 'user-model')
  assert.equal(loaded.config.semantic.baseURL, 'http://user.example/v1')
  assert.ok(loaded.errors.some((item) => item.layer === 'project' && /uniquement désactiver la revue sémantique/.test(item.error)))
})

test('La couche projet peut désactiver la relecture sémantique activée dans la couche utilisateur', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(home, '.dsh', 'state', 'session-superagent', 'gates.json'), {
    name: 'user',
    rules: [],
    semantic: { enabled: true, baseURL: 'http://user.example/v1', model: 'user-model', prompt: 'p' },
  })
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    name: 'project',
    rules: [],
    semantic: { enabled: false },
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.equal(loaded.config.semantic.enabled, false)
  assert.ok(!loaded.errors.some((item) => item.layer === 'project'))
})

test('La couche locale peut elle aussi désactiver la relecture sémantique, mais pas l’activer', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(repo, '.superagent', 'gates.local.json'), {
    name: 'local',
    rules: [],
    semantic: { enabled: true, model: 'local-model' },
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.equal(loaded.config.semantic.enabled, false)
  assert.equal(loaded.config.semantic.model, 'group/deepseek-v4.1-flash-1017')
  assert.ok(loaded.errors.some((item) => item.layer === 'local' && /uniquement désactiver la revue sémantique/.test(item.error)))
})

test('extends:false remplace toutes les couches précédentes', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    extends: false,
    name: 'replace',
    rules: [rule('only')],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.deepEqual(loaded.sources.map((source) => source.name), ['default', 'project'])
  assert.equal(loaded.config.name, 'replace')
  assert.deepEqual(loaded.config.rules.map((item) => item.id), ['only'])
})

test('extends:"none" équivaut à false', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    extends: 'none',
    name: 'none',
    rules: [rule('only')],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.deepEqual(loaded.config.rules.map((item) => item.id), ['only'])
})

test('Un chemin relatif dans extends charge le fichier comme base puis ajoute les règles de la couche courante', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(repo, '.superagent', 'base.json'), {
    name: 'base',
    rules: [rule('base-rule')],
  })
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    extends: './base.json',
    name: 'project',
    rules: [rule('own-rule')],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.equal(loaded.config.name, 'project')
  assert.ok(loaded.config.rules.some((item) => item.id === 'base-rule'))
  assert.ok(loaded.config.rules.some((item) => item.id === 'own-rule'))
  assert.ok(!loaded.errors.some((item) => item.layer === 'project'))
})

test('Un objet incorporé dans extends sert de base', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    extends: { rules: [rule('inline-base')] },
    name: 'project',
    rules: [rule('own-rule')],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.ok(loaded.config.rules.some((item) => item.id === 'inline-base'))
  assert.ok(loaded.config.rules.some((item) => item.id === 'own-rule'))
})

test('Un cycle dans extends est signalé sans bloquer les autres règles', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(repo, '.superagent', 'a.json'), {
    extends: './b.json',
    rules: [rule('a-rule')],
  })
  writeJsonFile(join(repo, '.superagent', 'b.json'), {
    extends: './a.json',
    rules: [rule('b-rule')],
  })
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    extends: './a.json',
    name: 'project',
    rules: [rule('c-rule')],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.ok(loaded.errors.some((item) => /circulaire/.test(item.error)))
  for (const id of ['a-rule', 'b-rule', 'c-rule']) {
    assert.ok(loaded.config.rules.some((item) => item.id === id), id + ' : la règle aurait dû être conservée')
  }
})

test('Une cible introuvable dans extends est signalée sans désactiver les règles de la couche courante', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    extends: './missing.json',
    name: 'project',
    rules: [rule('own-rule')],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.ok(loaded.errors.some((item) => /cible de extends est introuvable/.test(item.error)))
  assert.ok(loaded.config.rules.some((item) => item.id === 'own-rule'))
})

test('Une couche dont le JSON est invalide est ignorée sans empêcher l’application des autres couches', () => {
  const home = tempDir('gate-home-')
  const repo = tempDir('gate-repo-')
  writeTextFile(join(repo, '.superagent', 'gates.json'), '{ broken json')
  writeJsonFile(join(repo, '.superagent', 'gates.local.json'), {
    name: 'local',
    rules: [rule('local-only')],
  })
  const loaded = loadGateConfig({ repo, home, env: {} })
  assert.deepEqual(loaded.sources.map((source) => source.name), ['default', 'local'])
  assert.ok(loaded.errors.some((item) => item.layer === 'project' && /JSON invalide/.test(item.error)))
  assert.equal(loaded.config.rules.length, 11)
  assert.ok(loaded.config.rules.some((item) => item.id === 'local-only'))
})

test('mergeConfig remplace les règles de même id, ajoute les autres et préserve l’ordre de première apparition', () => {
  const base = {
    name: 'base',
    rules: [rule('rule-a'), rule('rule-b')],
    semantic: { enabled: false, model: 'base-model', prompt: 'base-prompt' },
  }
  const override = {
    name: 'override',
    rules: [rule('rule-b', { label: 'B2' }), rule('rule-c')],
    semantic: { enabled: true, model: 'override-model' },
  }
  const merged = mergeConfig(base, override)
  assert.deepEqual(merged.rules.map((item) => item.id), ['rule-a', 'rule-b', 'rule-c'])
  assert.equal(merged.rules[1].label, 'B2')
  assert.equal(merged.name, 'override')
  assert.equal(merged.semantic.enabled, true)
  assert.equal(merged.semantic.model, 'override-model')
})

test('mergeConfig conserve les champs baseURL et model hérités quand seul mode est redéfini', () => {
  const base = {
    name: 'base',
    rules: [],
    semantic: { enabled: true, baseURL: 'http://base.example/v1', model: 'base-model', prompt: 'base-prompt' },
  }
  const merged = mergeConfig(base, { rules: [], semantic: { mode: 'block' } })
  assert.equal(merged.semantic.enabled, true)
  assert.equal(merged.semantic.mode, 'block')
  assert.equal(merged.semantic.baseURL, 'http://base.example/v1')
  assert.equal(merged.semantic.model, 'base-model')
})

test('mergeConfig conserve la configuration sémantique de base si override ne fournit pas semantic', () => {
  const base = { name: 'base', rules: [], semantic: { enabled: true, model: 'base-model', prompt: 'base-prompt' } }
  const merged = mergeConfig(base, { name: 'next', rules: [rule('rule-a')] })
  assert.equal(merged.semantic.enabled, true)
  assert.equal(merged.semantic.model, 'base-model')
})

test('mergeConfig : semantic:false désactive la relecture sémantique sans perdre les autres champs', () => {
  const base = { name: 'base', rules: [], semantic: { enabled: true, model: 'base-model', prompt: 'base-prompt' } }
  const merged = mergeConfig(base, { rules: [], semantic: false })
  assert.equal(merged.semantic.enabled, false)
  assert.equal(merged.semantic.model, 'base-model')
})

test('mergeConfig laisse la base intacte si la configuration ajoutée est vide', () => {
  const base = { name: 'base', rules: [rule('rule-a')], semantic: { enabled: true, model: 'm', prompt: 'p' } }
  const merged = mergeConfig(base, {})
  assert.deepEqual(merged.rules.map((item) => item.id), ['rule-a'])
  assert.equal(merged.name, 'base')
  assert.equal(merged.semantic.enabled, true)
})
