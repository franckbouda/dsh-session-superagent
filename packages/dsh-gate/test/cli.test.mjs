import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir, writeJsonFile, writeTextFile } from '../test-support/helpers.mjs'

const BIN = fileURLToPath(new URL('../bin/gate.mjs', import.meta.url))
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))

function runCli(args, { cwd = PACKAGE_ROOT, input, env } = {}) {
  const home = tempDir('gate-cli-home-')
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    input,
    env: {
      ...process.env,
      LANG: 'C',
      LC_ALL: '',
      LC_MESSAGES: '',
      DSH_SUPERAGENT_LOCALE: '',
      DSH_GATE_LOCALE: '',
      DSH_SUPERAGENT_STATE: join(home, 'state'),
      DSH_GATE_USER_CONFIG: join(home, 'user-gates.json'),
      ...env,
    },
  })
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, home }
}

function bodyFile(repo, text) {
  const path = join(repo, 'draft.md')
  writeTextFile(path, text)
  return path
}

test('CLI : une réponse conforme renvoie le code 0 et affiche PASS', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '已修复：更新 lib/gate.js 并补测试，0.10.2 可验证。')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /^PASS issue\.reply/)
  assert.match(result.stdout, /无命中/)
  assert.equal(result.stderr, '')
})

test('CLI : la détection d’un jeton par la règle secret entraîne le code 1', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, 'token=ghp_' + 'a'.repeat(30))
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 1)
  assert.match(result.stdout, /^FAIL issue\.reply/)
  assert.match(result.stdout, /\[error\] secret/)
})

test('CLI : la détection d’un chemin absolu local par abs-path entraîne le code 1', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '见 D:\\主工作区\\x.js')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 1)
  assert.match(result.stdout, /\[error\] abs-path/)
})

test('CLI : une référence à un autre numéro déclenche foreign-ref et entraîne le code 1', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '另见 #13。')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 1)
  assert.match(result.stdout, /\[error\] foreign-ref/)
})

test('CLI : renvoie le code 0 si seul le numéro courant est cité', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '本 issue #15 已修复。')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 0)
})

test('CLI : sans --current, la règle foreign-ref est ignorée', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '另见 #13。')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--repo', repo])
  assert.equal(result.code, 0)
})

test('CLI : --json produit un résultat structuré', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, 'token=ghp_' + 'a'.repeat(30))
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--json', '--repo', repo])
  assert.equal(result.code, 1)
  const parsed = JSON.parse(result.stdout)
  assert.equal(parsed.ok, false)
  assert.equal(parsed.trigger, 'issue.reply')
  assert.equal(parsed.current, null)
  assert.ok(parsed.hits.some((hit) => hit.id === 'secret'))
  assert.deepEqual(parsed.semantic, { skipped: true })
})

test('CLI : --body-file - lit le texte sur l’entrée standard', () => {
  const repo = tempDir('gate-cli-repo-')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', '-', '--current', '15', '--repo', repo], {
    input: '另见 #13。',
  })
  assert.equal(result.code, 1)
  assert.match(result.stdout, /foreign-ref/)
})

test('CLI : renvoie le code 2 si --trigger est absent, si le déclencheur est inconnu ou si une valeur manque', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '正文')

  const missing = runCli(['--body-file', file, '--repo', repo])
  assert.equal(missing.code, 2)
  assert.match(missing.stderr, /缺少 --trigger/)

  const unknown = runCli(['--trigger', 'push', '--body-file', file, '--repo', repo])
  assert.equal(unknown.code, 2)
  assert.match(unknown.stderr, /未知 trigger/)

  const noValue = runCli(['--trigger', 'issue.reply', '--body-file'])
  assert.equal(noValue.code, 2)
  assert.match(noValue.stderr, /需要一个值/)
})

test('CLI : si le fichier de texte est absent ou --current invalide, le code de sortie est 2', () => {
  const repo = tempDir('gate-cli-repo-')
  const missing = runCli(['--trigger', 'issue.reply', '--body-file', join(repo, 'nope.md'), '--repo', repo])
  assert.equal(missing.code, 2)
  assert.match(missing.stderr, /^gate: /)

  const file = bodyFile(repo, '正文')
  const badCurrent = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', 'x', '--repo', repo])
  assert.equal(badCurrent.code, 2)
  assert.match(badCurrent.stderr, /--current 必须是数字编号/)
})

test('CLI : le fichier .superagent/gates.json du projet prévaut sur les règles par défaut', () => {
  const repo = tempDir('gate-cli-repo-')
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    version: 1,
    name: 'project',
    rules: [
      {
        id: 'no-banana',
        label: '禁止香蕉',
        type: 'contains',
        value: 'banana',
        triggers: ['issue.reply'],
        message: '不要提香蕉',
      },
    ],
  })
  const file = bodyFile(repo, '我要 banana')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--repo', repo])
  assert.equal(result.code, 1)
  assert.match(result.stdout, /no-banana/)
})

test('CLI : --config utilise directement le fichier de configuration indiqué', () => {
  const repo = tempDir('gate-cli-repo-')
  const configPath = join(repo, 'gate-config.json')
  writeJsonFile(configPath, {
    version: 1,
    rules: [
      {
        id: 'only-this',
        label: '只允许这个',
        type: 'contains',
        value: 'forbidden',
        triggers: ['issue.reply'],
        message: '命中',
      },
    ],
  })
  const file = bodyFile(repo, 'forbidden')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--config', configPath, '--repo', repo])
  assert.equal(result.code, 1)
  assert.match(result.stdout, /only-this/)
})

test('CLI : --semantic ne lance pas la revue sémantique si elle est désactivée', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '合并说明：无凭证。')
  const result = runCli(['--trigger', 'merge', '--body-file', file, '--semantic', '--json', '--repo', repo])
  assert.equal(result.code, 0)
  const parsed = JSON.parse(result.stdout)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.semantic.skipped, true)
})

test('CLI : --help affiche l’aide et renvoie le code 0', () => {
  const result = runCli(['--help'])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /用法: dsh-gate/)
  assert.match(result.stdout, /退出码: 0 通过 \| 1 未通过 \| 2 用法或配置错误/)
})

// ------------------------------------------------------------ Activation et désactivation des règles (enabled)
//
// Contrat figé : enabled vaut true par défaut ; enabled:false désactive la règle ; une règle complète portant enabled:true à un niveau ultérieur la réactive.
// Une règle limitée à { id, enabled } sans type est invalide (code de sortie 2) ; si les contrôles déterministes échouent, le modèle n’est pas sollicité.

// La revue sémantique envoie ici une requête au serveur simulé : spawn est asynchrone, car spawnSync bloquerait ce serveur local dans le même processus.
function runCliAsync(args, { cwd = PACKAGE_ROOT, input } = {}) {
  return new Promise((resolvePromise) => {
    const home = tempDir('gate-cli-home-')
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: {
        ...process.env,
        DSH_SUPERAGENT_STATE: join(home, 'state'),
        DSH_GATE_USER_CONFIG: join(home, 'user-gates.json'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (code) => resolvePromise({ code, stdout, stderr, home }))
    child.stdin.end(input === undefined ? '' : input)
  })
}

const bananaRule = (extra = {}) => ({
  id: 'no-banana',
  label: '禁止香蕉',
  type: 'contains',
  value: 'banana',
  triggers: ['issue.reply', 'merge', 'release'],
  message: '不要提香蕉',
  ...extra,
})

test('CLI : une règle avec enabled:false ne se déclenche pas et le code de sortie est 0', () => {
  const repo = tempDir('gate-cli-repo-')
  const configPath = join(repo, 'gate-config.json')
  writeJsonFile(configPath, { version: 1, rules: [bananaRule({ enabled: false })] })
  const file = bodyFile(repo, '我要 banana')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--config', configPath, '--repo', repo])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /^PASS issue\.reply/)
  assert.ok(!result.stdout.includes('no-banana'), 'La règle désactivée ne doit pas figurer dans la sortie')
})

test('CLI : lors de la fusion des quatre niveaux, une règle complète au niveau local réactive la règle désactivée au niveau du projet', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '我要 banana')
  writeJsonFile(join(repo, '.superagent', 'gates.json'), {
    version: 1,
    name: 'project',
    rules: [bananaRule({ enabled: false })],
  })
  const disabled = runCli(['--trigger', 'issue.reply', '--body-file', file, '--repo', repo])
  assert.equal(disabled.code, 0)
  assert.ok(!disabled.stdout.includes('no-banana'))

  writeJsonFile(join(repo, '.superagent', 'gates.local.json'), {
    version: 1,
    name: 'local',
    rules: [bananaRule({ enabled: true })],
  })
  const reenabled = runCli(['--trigger', 'issue.reply', '--body-file', file, '--repo', repo])
  assert.equal(reenabled.code, 1, 'enabled:true au niveau local doit réactiver la règle')
  assert.match(reenabled.stdout, /\[error\] no-banana/)
})

test('CLI : une règle limitée à { id, enabled } sans type entraîne le code 2, pas une désactivation silencieuse', () => {
  const repo = tempDir('gate-cli-repo-')
  const configPath = join(repo, 'gate-config.json')
  writeJsonFile(configPath, { version: 1, rules: [{ id: 'secret', enabled: true }] })
  const file = bodyFile(repo, '正文')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--config', configPath, '--repo', repo])
  assert.equal(result.code, 2)
  assert.match(result.stderr, /规则缺少 type/)
  assert.match(result.stderr, /完整规则/)
})

test('CLI : un enabled non booléen invalide la configuration et entraîne le code 2', () => {
  const repo = tempDir('gate-cli-repo-')
  const configPath = join(repo, 'gate-config.json')
  writeJsonFile(configPath, { version: 1, rules: [bananaRule({ enabled: 'false' })] })
  const file = bodyFile(repo, '我要 banana')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--config', configPath, '--repo', repo])
  assert.equal(result.code, 2)
  assert.match(result.stderr, /enabled 必须是布尔值/)
})

test('CLI : un échec des contrôles déterministes ne sollicite pas le modèle (appels comptés par un serveur local simulé)', async () => {
  const requests = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      requests.push({ url: req.url, body })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: '{"pass":true,"issues":[]}' } }] }))
    })
  })
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const { port } = server.address()
  try {
    const repo = tempDir('gate-cli-repo-')
    const configPath = join(repo, 'gate-config.json')
    writeJsonFile(configPath, {
      version: 1,
      rules: [bananaRule()],
      semantic: {
        enabled: true,
        baseURL: 'http://127.0.0.1:' + port + '/v1',
        model: 'stub-model',
        mode: 'warn',
        timeoutMs: 5000,
      },
    })

    const dirtyFile = bodyFile(repo, '我要 banana')
    const dirty = await runCliAsync([
      '--trigger', 'merge', '--body-file', dirtyFile, '--semantic', '--json', '--config', configPath, '--repo', repo,
    ])
    assert.equal(dirty.code, 1)
    assert.equal(requests.length, 0, 'Le modèle ne doit pas être sollicité après un échec des contrôles déterministes')
    const dirtyJson = JSON.parse(dirty.stdout)
    assert.equal(dirtyJson.ok, false)
    assert.equal(dirtyJson.semantic.skipped, true)

    const cleanFile = bodyFile(repo, '干净回复，没有命中任何硬规则。')
    const clean = await runCliAsync([
      '--trigger', 'merge', '--body-file', cleanFile, '--semantic', '--json', '--config', configPath, '--repo', repo,
    ])
    assert.equal(clean.code, 0)
    assert.equal(requests.length, 1, 'Seule une réponse conforme doit déclencher la revue sémantique')
    const cleanJson = JSON.parse(clean.stdout)
    assert.equal(cleanJson.ok, true)
    assert.equal(cleanJson.semantic.skipped, false)
    assert.match(requests[0].url, /\/v1\/chat\/completions$/)
  } finally {
    await new Promise((resolvePromise) => server.close(resolvePromise))
  }
})

test('CLI : l’exécutable affiche l’aide et les erreurs d’arguments en français et respecte la priorité des paramètres régionaux', () => {
  const env = { DSH_GATE_LOCALE: 'fr_CA.UTF-8', LC_ALL: 'zh' }
  const help = runCli(['-h'], { env })
  assert.equal(help.code, 0)
  assert.match(help.stdout, /Utilisation : dsh-gate/)
  assert.match(help.stdout, /--locale/)
  assert.doesNotMatch(help.stdout, /[\p{Script=Han}]/u)
  assert.match(runCli(['--locale=zh', '--help'], { env }).stdout, /用法/)
  assert.match(runCli(['--help'], { env: { LANG: 'fr_FR.UTF-8' } }).stdout, /Codes de sortie/)
  for (const [args, expected] of [
    [['--inconnu', '--locale', 'fr'], /Option inconnue : --inconnu/],
    [['--locale=fr', '--current'], /Valeur manquante pour --current/],
    [['--locale', 'fr'], /L’option --trigger est obligatoire/],
    [['--locale', 'fr', '--trigger', '用户'], /Déclencheur inconnu « 用户 »/],
  ]) {
    const result = runCli(args)
    assert.equal(result.code, 2)
    assert.match(result.stderr, expected)
    assert.equal(result.stdout, '')
  }
})

test('CLI : seuls les textes des règles intégrées héritées sont traduits dans le rapport français ; les reçus JSON restent identiques octet pour octet', () => {
  const repo = tempDir('gate-cli-fr-')
  const args = ['--trigger', 'issue.reply', '--current', '11', '--body-file', '-', '--repo', repo]
  const opts = { input: '#12' }
  const fr = runCli([...args, '--locale', 'fr'], opts)
  assert.equal(fr.code, 1)
  assert.match(fr.stdout, /^FAIL issue\.reply  1 erreur bloquante/)
  assert.match(fr.stdout, /\[erreur\] foreign-ref Rester dans le fil de la demande/)
  assert.doesNotMatch(fr.stdout, /[\p{Script=Han}]/u)
  assert.equal(runCli([...args, '--locale=fr', '--json'], opts).stdout, runCli([...args, '--json'], opts).stdout)
  assert.equal(runCli([...args, '--locale=fr'], { input: 'Texte.' }).stdout, 'PASS issue.reply  aucune règle déclenchée\n')
  // Un libellé fourni explicitement peut reprendre à dessein le libellé intégré.
  const rule = { id: 'foreign-ref', type: 'contains', value: '#12', label: '只引用当前 issue/PR', message: '用户 {0} $&', severity: 'warn' }
  const shared = join(repo, 'shared.json')
  writeJsonFile(shared, { rules: [rule] })
  writeJsonFile(join(repo, '.superagent', 'gates.json'), { extends: '../shared.json', rules: [] })
  for (const config of [[], ['--config', shared]]) {
    const result = runCli([...args, '--locale=fr', ...config], opts)
    assert.equal(result.code, 0)
    assert.equal(result.stdout, 'PASS issue.reply  1 avertissement\n  [avertissement] foreign-ref 只引用当前 issue/PR : 用户 {0} $&\n')
  }
})

test('CLI : traduit en français les diagnostics de configuration, de lecture de fichier et ceux intégrés à la revue sémantique, sans modifier le JSON', () => {
  const repo = tempDir('gate-cli-fr-errors-')
  const path = join(repo, '配置.json')
  const args = ['--locale=fr', '--trigger', 'merge', '--body-file', '-', '--config', path]
  const opts = { input: 'Réponse.' }
  const missing = runCli(args, opts)
  assert.equal(missing.code, 2)
  assert.match(missing.stderr, /Lecture impossible pour « .*配置\.json » \(ENOENT\)/)
  writeTextFile(path, '[')
  assert.match(runCli(args, opts).stderr, /contient du JSON invalide/)
  writeJsonFile(path, { rules: [{ id: 'Mauvais?用户', type: 'contains', value: 'x' }] })
  const invalid = runCli(args, opts)
  assert.equal(invalid.code, 2)
  assert.match(invalid.stderr, /Configuration invalide. Identifiant de règle invalide : Mauvais\?用户/)
  writeJsonFile(path, {
    rules: [],
    semantic: { enabled: true, mode: 'block', baseURL: 'http://127.0.0.1:1', model: 'test' },
  })
  const empty = { input: '' }
  const fr = runCli(args, empty)
  assert.equal(fr.code, 1)
  assert.match(fr.stdout, /semantic-empty Revue sémantique : La revue exige un texte non vide/)
  assert.match(fr.stdout, /Le modèle n’a pas été sollicité/)
  assert.equal(runCli([...args, '--json'], empty).stdout, runCli([...args, '--locale=zh', '--json'], empty).stdout)
})
