// Tests unitaires des portes (G2) : l’implémentation a été déplacée vers le paquet indépendant `@mycf711/dsh-gate`, le plugin principal ne conservant qu’une couche de compatibilité.
//
// ce fichier défend deux choses :
// 1. l’ancienne surface d’export de `lib/gates.js` **existe toujours** et pointe vers les mêmes fonctions du paquet (pas une réimplémentation copiée) ;
// 2. le comportement extrait ne régresse pas : règles par défaut, configuration à quatre niveaux, écriture disque, revue sémantique, polissage des prompts, liste des modèles.
//
// tous les cas utilisent un home temporaire / un dépôt temporaire : interdiction de lire la vraie configuration de portes de ~/.dsh de la machine.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './fixtures/tmpdir.mjs'

// les anciens points d’appel passent par la couche de compatibilité ; le vrai corps est le paquet indépendant (celui lié par les workspaces npm).
import * as compat from '../lib/gates.js'
import * as gate from '@mycf711/dsh-gate'

const {
  loadGateConfig,
  lintText,
  semanticReview,
  optimizePrompt,
  listModels,
  readGateScope,
  writeGateConfig,
  validateConfig,
  createGate,
} = compat

/** état réel isolé : home temporaire + aucune reprise des overrides DSH_* du processus. */
const isolated = () => ({ home: tempDir('gate-home-'), env: {} })
const isolatedRepo = () => {
  const repo = tempDir('gate-repo-')
  mkdirSync(join(repo, '.superagent'), { recursive: true })
  return repo
}

test('lib/gates.js n’est qu’un ré-export : chaque ancien nom pointe vers la même fonction du paquet', () => {
  const names = [
    'loadGateConfig', 'lintText', 'semanticReview', 'optimizePrompt', 'listModels',
    'readGateScope', 'writeGateConfig', 'validateConfig', 'normalizeConfig', 'mergeConfig', 'createGate',
  ]
  for (const name of names) {
    assert.equal(typeof compat[name], 'function', 'la couche de compatibilité omet l’export : ' + name)
    assert.equal(compat[name], gate[name], name + ' n’est pas la même fonction que celle du paquet — preuve d’une réimplémentation copiée')
  }
  assert.equal(compat.DEFAULT_GATE_PATH, gate.DEFAULT_GATE_PATH, 'les règles par défaut doivent lire gates/default.json du paquet')
  assert.equal(compat.PROJECT_GATE_PATH, gate.projectGatePath, 'la fonction de chemin du niveau projet doit être compatible mot pour mot')
  assert.equal(compat.USER_GATE_PATH, gate.userGatePath, 'la fonction de chemin du niveau utilisateur doit être compatible mot pour mot')
})

test('lib/gates.js ne contient aucune implémentation de règles de portes (seulement import/export)', () => {
  const src = readFileSync(new URL('../lib/gates.js', import.meta.url), 'utf8')
  assert.ok(!/from 'node:fs'/.test(src), 'la couche de compatibilité ne doit pas lire de fichiers elle-même')
  assert.ok(!/readFileSync\(/.test(src), 'la couche de compatibilité ne doit pas lire elle-même la configuration')
  assert.ok(!/new RegExp\(/.test(src), 'la couche de compatibilité ne doit pas compiler elle-même les règles')
})

test('les portes par défaut attrapent credentials, chemins locaux et références étrangères', () => {
  const { config, sources } = loadGateConfig({ repo: isolatedRepo(), ...isolated() })
  assert.ok(config.rules.length >= 8, 'il faut au moins 8 règles par défaut, en réel ' + config.rules.length)
  assert.deepEqual(sources.map((item) => item.name), ['default'], 'un dépôt propre ne devrait lire que le niveau par défaut')
  const bad = lintText(String.raw`Voir D:\dossier\x avec token=ghp_` + 'a'.repeat(30) + ' et voir aussi #13', config, { trigger: 'issue.reply', current: 15 })
  assert.equal(bad.ok, false)
  assert.ok(bad.hits.some((hit) => hit.id === 'secret'))
  assert.ok(bad.hits.some((hit) => hit.id === 'abs-path'))
  assert.ok(bad.hits.some((hit) => hit.id === 'foreign-ref'))
})

test('une réponse propre passe et ne cite que le numéro courant', () => {
  const { config } = loadGateConfig({ repo: isolatedRepo(), ...isolated() })
  assert.equal(lintText('Le ticket #15 est corrigé. À vérifier en 0.10.2.', config, { trigger: 'issue.reply', current: 15 }).ok, true)
})

test('les portes projet : même id remplace, id différent ajoute', () => {
  const repo = isolatedRepo()
  try {
    writeFileSync(join(repo, '.superagent', 'gates.json'), JSON.stringify({
      version: 1,
      rules: [
        { id: 'custom', label: 'Personnalisé', type: 'contains', value: 'mot interdit', triggers: ['issue.reply'], message: 'détecté' },
        { id: 'empty', label: 'Réponse vide personnalisée', type: 'nonEmpty', triggers: ['issue.reply'], message: 'Le projet remplace le texte par défaut' },
      ],
    }), 'utf8')
    const { config, sources } = loadGateConfig({ repo, ...isolated() })
    assert.deepEqual(sources.map((item) => item.name), ['default', 'project'])
    assert.ok(config.rules.some((rule) => rule.id === 'custom'))
    assert.equal(lintText('Ce texte contient un mot interdit', config, { trigger: 'issue.reply', current: 15 }).ok, false)
    const emptyHit = lintText('   ', config, { trigger: 'issue.reply' }).hits.find((hit) => hit.id === 'empty')
    assert.equal(emptyHit.message, 'Le projet remplace le texte par défaut', 'même id doit remplacer, pas ajouter une deuxième règle')
    assert.equal(config.rules.filter((rule) => rule.id === 'empty').length, 1)
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('écrire une porte projet sauvegarde et remplace atomiquement', () => {
  const repo = isolatedRepo()
  try {
    writeFileSync(join(repo, '.superagent', 'gates.json'), '{"version":1,"rules":[]}', 'utf8')
    writeGateConfig('project', { version: 1, rules: [{ id: 'xx', label: 'x', type: 'contains', value: 'x', triggers: ['issue.reply'], message: 'x' }] }, { repo })
    const path = join(repo, '.superagent', 'gates.json')
    assert.ok(readFileSync(path, 'utf8').includes('"xx"'))
    assert.ok(readFileSync(path + '.bak', 'utf8').includes('rules'))
    const scope = readGateScope('project', { repo })
    assert.equal(scope.path, path)
    assert.equal(scope.config.rules[0].id, 'xx')
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('validateConfig bloque les règles invalides et les ids dupliqués', () => {
  assert.equal(validateConfig({ version: 1, rules: [{ id: 'Bad Id', type: 'contains', value: 'x' }] }).ok, false)
  assert.equal(validateConfig({ version: 1, rules: [{ id: 'dup', type: 'nonEmpty' }, { id: 'dup', type: 'nonEmpty' }] }).ok, false)
  assert.equal(validateConfig({ version: 1, rules: [{ id: 'ok', type: 'nonEmpty' }] }).ok, true)
})

test('la revue sémantique n’est autorisée que sur merge/release ; issue.reply est sautée', async () => {
  const config = { version: 1, rules: [], semantic: { enabled: true, baseURL: 'http://x', model: 'm', prompt: 'p' } }
  const skipped = await semanticReview('Brouillon', config, { trigger: 'issue.reply' })
  assert.equal(skipped.skipped, true)
})

test('la revue sémantique analyse le JSON du modèle et conserve la raison', async () => {
  const config = { version: 1, rules: [], semantic: { enabled: true, baseURL: 'http://x', model: 'm', prompt: 'p', mode: 'warn' } }
  const fetchImpl = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{"pass":false,"issues":[{"rule":"scope","reason":"Réponse hors sujet"}]}' } }] }) })
  const result = await semanticReview('Brouillon', config, { trigger: 'merge', fetchImpl })
  assert.equal(result.ok, true)
  assert.equal(result.hits[0].message, 'Réponse hors sujet')
})

test('l’optimisation de prompt appelle le modèle et renvoie le texte', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'Consigne améliorée' } }] }) })
  assert.equal(await optimizePrompt('Ancienne', { baseURL: 'http://x', model: 'm', fetchImpl }), 'Consigne améliorée')
})

test('la liste des modèles est mappée en id / label', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ data: [{ id: 'm1', display_name: 'Modèle 1' }, { id: 'm2' }] }) })
  const models = await listModels({ baseURL: 'http://x/v1', fetchImpl })
  assert.deepEqual(models, [{ id: 'm1', label: 'Modèle 1' }, { id: 'm2', label: 'm2' }])
})

test('l’implémentation de repli de createGate est utilisable directement : c’est elle quand ctx.get(\'gate\') n’est pas injecté', async () => {
  const gateProvider = createGate({ repo: isolatedRepo(), ...isolated() })
  assert.equal(gateProvider.id, 'dsh-gate')
  assert.equal(typeof gateProvider.check, 'function')
  const clean = await gateProvider.check({ trigger: 'issue.reply', text: 'Le ticket #15 est corrigé.', current: 15 })
  assert.deepEqual(clean, { ok: true, hits: [], semantic: { skipped: true } })
  const dirty = await gateProvider.check({ trigger: 'issue.reply', text: 'Voir aussi #13.', current: 15 })
  assert.equal(dirty.ok, false)
  assert.ok(dirty.hits.some((hit) => hit.id === 'foreign-ref'))
})

test('#118 : createGate().check() conserve le refus modèle sans issue en mode block', async () => {
  const gate = createGate({
    config: { version: 1, rules: [], semantic: { enabled: true, mode: 'block', baseURL: 'http://x', model: 'm' } },
    semanticOptions: { fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{"pass":false,"issues":[]}' } }] }) }) },
  })
  const result = await gate.check({ trigger: 'merge', text: 'texte' })
  assert.equal(result.ok, false, 'le refus modèle doit faire échouer le verdict global')
  assert.ok(result.hits.some((h) => h.id === 'semantic-refusal'), 'un diagnostic générique doit accompagner le refus')
})

test('le fichier de règles par défaut lu par la couche de compatibilité existe vraiment', () => {
  assert.ok(existsSync(compat.DEFAULT_GATE_PATH), 'gates/default.json du paquet doit être publié avec lui : ' + compat.DEFAULT_GATE_PATH)
})
