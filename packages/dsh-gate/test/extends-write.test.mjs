// C1 : préserver extends lors de l’écriture sur disque.
//
// `writeGateConfig()` **réécrit la couche entière**. Auparavant, seuls les champs `version/name/rules/semantic` étaient écrits :
// `extends` était ignoré sans avertissement (Q1-F3). Modifier une seule règle faisait donc perdre les règles
// du fichier de base partagé, alors que l’enregistrement semblait avoir réussi.
//
// Comportement garanti (docs/任务书-dsh-gate-v3.md) : en cas de doute, l’écriture est refusée (fail closed).
//   - `false` / `"none"` : autorisés et réécrits à l’identique ;
//   - `true` / `"default"` / chemin sous forme de chaîne / objet incorporé : erreur explicite avec le **chemin de la configuration** et la **marche à suivre** ;
//   - si le fichier contient déjà un `extends` partagé, la réécriture est refusée même si `extends` est absent des arguments ou vaut `false`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  loadGateConfig,
  localGatePath,
  projectGatePath,
  readGateScope,
  userGatePath,
  validateConfig,
  writeGateConfig,
} from '../lib/index.js'
import { tempDir, writeJsonFile, writeTextFile } from '../test-support/helpers.mjs'

const rule = (id = 'own', extra = {}) => ({
  id,
  label: '自定义 ' + id,
  type: 'contains',
  value: '禁止词-' + id,
  triggers: ['issue.reply'],
  message: '命中',
  ...extra,
})

/** Un dépôt et un répertoire utilisateur isolé pour ne pas toucher à la configuration réelle. */
function sandbox() {
  const repo = tempDir('gate-ext-')
  const home = tempDir('gate-home-')
  return { repo, home, env: {}, path: projectGatePath(repo), dir: join(repo, '.superagent') }
}

const leftovers = (dir) => readdirSync(dir).filter((name) => name.includes('.tmp-'))

/** L’erreur liée à `extends` doit indiquer le chemin, la marche à suivre et un code stable. */
function assertExtendsError(fn, path) {
  assert.throws(fn, (error) => {
    const message = String((error && error.message) || error)
    assert.match(message, /无法安全写入 extends/)
    assert.ok(message.includes(path), 'L’erreur doit indiquer le chemin du fichier de configuration ; message reçu : ' + message)
    assert.match(message, /解决方式/)
    assert.equal(error.code, 'extends_not_preservable')
    assert.equal(error.path, path)
    return true
  })
}

test('writeGateConfig : un chemin partagé dans extends entraîne un refus explicite, sans écriture ni perte de champs', () => {
  const { repo, home, env, path, dir } = sandbox()
  writeJsonFile(join(dir, 'shared.json'), { version: 1, rules: [rule('shared-a')] })
  writeJsonFile(path, { version: 1, name: 'project', rules: [rule('own')] })
  const before = readFileSync(path, 'utf8')

  assertExtendsError(
    () => writeGateConfig('project', {
      version: 1,
      name: 'project',
      extends: './shared.json',
      rules: [rule('own'), rule('extra')],
    }, { repo, home, env }),
    path,
  )

  assert.equal(readFileSync(path, 'utf8'), before, 'En cas d’erreur, le fichier sur disque doit rester intact')
  assert.equal(existsSync(path + '.bak'), false, 'Sans écriture, aucun fichier .bak ne doit être créé')
  assert.deepEqual(leftovers(dir), [], 'Aucun fichier temporaire ne doit subsister')
})

test('writeGateConfig refuse aussi les autres formes d’héritage partagé via extends (true / "default" / objet incorporé)', () => {
  for (const shared of [true, 'default', { rules: [rule('inline-base')] }]) {
    const { repo, home, env, path } = sandbox()
    assertExtendsError(
      () => writeGateConfig('project', { version: 1, name: 'project', extends: shared, rules: [rule('own')] }, { repo, home, env }),
      path,
    )
    assert.equal(existsSync(path), false, 'Le refus ne doit créer aucun fichier ; valeur fournie : ' + JSON.stringify(shared))
  }
})

test('writeGateConfig écrit extends:false tel quel : après relecture, ce réglage continue de remplacer les couches précédentes', () => {
  const { repo, home, env, path } = sandbox()
  // La couche utilisateur contient une règle qui ne doit pas être fusionnée si la couche projet définit `extends:false`.
  writeJsonFile(userGatePath({ home, env }), { version: 1, name: 'user', rules: [rule('user-only')] })

  const saved = writeGateConfig('project', {
    version: 1,
    name: 'project',
    extends: false,
    rules: [rule('proj-only')],
  }, { repo, home, env })

  assert.equal(saved.path, path)
  const written = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(written.extends, false, 'La réécriture de la couche doit conserver extends:false à l’identique')
  assert.deepEqual(written.rules.map((item) => item.id), ['proj-only'])

  // À la relecture, le panneau utilise la couche brute : `extends` doit encore y figurer.
  const scope = readGateScope('project', { repo, home, env })
  assert.equal(scope.config.extends, false)

  // À la fusion, `extends:false` élimine les couches précédentes ; seules les règles de la couche courante subsistent.
  const loaded = loadGateConfig({ repo, home, env })
  assert.deepEqual(loaded.config.rules.map((item) => item.id), ['proj-only'], 'Une fois écrit, extends:false doit toujours remplacer les couches précédentes')
  assert.equal(loaded.config.rules.length, 1, 'Les 10 règles par défaut ne doivent pas réapparaître après extends:false')
})

test('writeGateConfig : extends:"none" équivaut à false et la chaîne est conservée telle quelle', () => {
  const { repo, home, env, path } = sandbox()
  writeJsonFile(userGatePath({ home, env }), { version: 1, name: 'user', rules: [rule('user-only')] })

  writeGateConfig('local', { version: 1, name: 'local', extends: 'none', rules: [rule('local-only')] }, { repo, home, env })

  const written = JSON.parse(readFileSync(localGatePath(repo), 'utf8'))
  assert.equal(written.extends, 'none', '"none" doit être réécrit tel quel, sans être normalisé en false')
  const loaded = loadGateConfig({ repo, home, env })
  assert.deepEqual(loaded.config.rules.map((item) => item.id), ['local-only'], 'Une fois écrit, extends:"none" doit toujours remplacer les couches précédentes')
  assert.equal(readGateScope('local', { repo, home, env }).config.extends, 'none')
  assert.equal(existsSync(path), false, 'Seule la couche locale est écrite ; aucun fichier de configuration du projet ne doit être créé')
})

test('writeGateConfig refuse de réécrire toute une couche si le fichier contient déjà un extends partagé', () => {
  const { repo, home, env, path, dir } = sandbox()
  writeJsonFile(join(dir, 'shared.json'), { version: 1, rules: [rule('shared-secret')] })
  writeJsonFile(path, { version: 1, name: 'project', extends: './shared.json', rules: [rule('own')] })
  const before = readFileSync(path, 'utf8')
  assert.ok(loadGateConfig({ repo, home, env }).config.rules.some((item) => item.id === 'shared-secret'),
    'Précondition : les règles du fichier de base partagé sont bien appliquées')

  // Sans `extends` dans les arguments, l’ancienne implémentation effaçait le champ sans avertissement.
  assertExtendsError(() => writeGateConfig('project', { version: 1, name: 'project', rules: [rule('own')] }, { repo, home, env }), path)

  assert.equal(readFileSync(path, 'utf8'), before, 'Le fichier sur disque doit rester intact')
  assert.equal(existsSync(path + '.bak'), false, 'Une écriture refusée ne doit pas créer de fichier .bak')
  assert.deepEqual(leftovers(dir), [], 'Aucun fichier temporaire ne doit subsister')
  assert.equal(readGateScope('project', { repo, home, env }).config.extends, './shared.json')
})

test('writeGateConfig protège un extends partagé déjà enregistré, même si extends:false est fourni', () => {
  const { repo, home, env, path } = sandbox()
  writeJsonFile(join(repo, '.superagent', 'shared.json'), { version: 1, rules: [rule('shared-secret')] })
  writeJsonFile(path, { version: 1, name: 'project', extends: './shared.json', rules: [rule('own')] })
  const before = readFileSync(path, 'utf8')

  assertExtendsError(() => writeGateConfig('project', {
    version: 1,
    name: 'project',
    extends: false,
    rules: [rule('own')],
  }, { repo, home, env }), path)

  assert.equal(readFileSync(path, 'utf8'), before, 'Si le remplacement de la base partagée est refusé, le fichier doit rester intact')
})

test('writeGateConfig conserve extends:false déjà enregistré si extends est absent des arguments', () => {
  const { repo, home, env, path } = sandbox()
  writeJsonFile(userGatePath({ home, env }), { version: 1, name: 'user', rules: [rule('user-only')] })
  writeJsonFile(path, { version: 1, name: 'project', extends: false, rules: [rule('own')] })

  writeGateConfig('project', { version: 1, name: 'project', rules: [rule('own'), rule('extra')] }, { repo, home, env })

  const written = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(written.extends, false, 'La forme réinscriptible doit être conservée, sinon le remplacement deviendrait une fusion')
  assert.deepEqual(written.rules.map((item) => item.id), ['own', 'extra'])
  const loaded = loadGateConfig({ repo, home, env })
  assert.deepEqual(loaded.config.rules.map((item) => item.id), ['own', 'extra'], 'Les règles de la couche utilisateur ne doivent pas réapparaître après l’enregistrement')
})

test('validateConfig vérifie la forme du champ extends et le conserve ; writeGateConfig décide selon le chemin si l’écriture est possible', () => {
  // Le POST du panneau au serveur passe par `validateConfig` puis `writeGateConfig`. Sans `extends` dans le résultat
  // de `validateConfig`, le serveur ne saurait pas que le champ avait été fourni.
  const shared = validateConfig({ version: 1, name: 'project', extends: './shared.json', rules: [rule('own')] })
  assert.equal(shared.ok, true, 'Le chemin est valide en lui-même ; c’est writeGateConfig qui détermine si l’écriture est possible')
  assert.equal(shared.config.extends, './shared.json', 'validateConfig doit conserver extends')

  const keep = validateConfig({ version: 1, name: 'project', extends: false, rules: [rule('own')] })
  assert.equal(keep.ok, true)
  assert.equal(keep.config.extends, false)
  assert.equal(keep.config.rules[0].id, 'own', 'Les autres champs doivent être normalisés comme auparavant')

  // Les formes incompatibles (nombre / null / tableau) doivent être refusées dès la validation de la structure.
  for (const bad of [123, null, [], () => {}]) {
    const checked = validateConfig({ rules: [], extends: bad })
    assert.equal(checked.ok, false, 'Forme invalide pour le champ extends, valeur à refuser : ' + String(bad))
    assert.match(checked.error, /extends/)
  }
})

test('writeGateConfig n’ajoute pas de champ extends à une ancienne configuration qui en est dépourvue', () => {
  const { repo, home, env, path } = sandbox()
  writeGateConfig('project', { version: 1, name: 'project', rules: [rule('own')] }, { repo, home, env })
  writeGateConfig('project', { version: 1, name: 'project', rules: [rule('own'), rule('extra')] }, { repo, home, env })
  const written = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(Object.prototype.hasOwnProperty.call(written, 'extends'), false, 'Le champ extends ne doit pas être ajouté s’il était absent')
  assert.deepEqual(written.rules.map((item) => item.id), ['own', 'extra'])
})

test('writeGateConfig sauvegarde le JSON invalide dans .bak avant d’écrire la nouvelle configuration', () => {
  const { repo, home, env, path } = sandbox()
  writeTextFile(path, '{ broken json')

  writeGateConfig('project', { version: 1, name: 'project', rules: [rule('fixed')] }, { repo, home, env })

  assert.equal(readFileSync(path + '.bak', 'utf8'), '{ broken json', 'Le contenu du fichier invalide doit rester récupérable dans .bak, pas seulement en mémoire')
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).rules.map((item) => item.id), ['fixed'])
})
