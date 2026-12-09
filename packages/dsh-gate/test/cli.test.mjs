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

test('CLI：干净回复 exit 0，输出 PASS', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '已修复：更新 lib/gate.js 并补测试，0.10.2 可验证。')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /^PASS issue\.reply/)
  assert.match(result.stdout, /无命中/)
  assert.equal(result.stderr, '')
})

test('CLI：含 token exit 1，命中 secret', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, 'token=ghp_' + 'a'.repeat(30))
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 1)
  assert.match(result.stdout, /^FAIL issue\.reply/)
  assert.match(result.stdout, /\[error\] secret/)
})

test('CLI：含本机绝对路径 exit 1，命中 abs-path', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '见 D:\\主工作区\\x.js')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 1)
  assert.match(result.stdout, /\[error\] abs-path/)
})

test('CLI：引用其它 #编号 exit 1，命中 foreign-ref', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '另见 #13。')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 1)
  assert.match(result.stdout, /\[error\] foreign-ref/)
})

test('CLI：只引用当前编号 exit 0', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '本 issue #15 已修复。')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', '15', '--repo', repo])
  assert.equal(result.code, 0)
})

test('CLI：不传 --current 时 foreign-ref 跳过', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '另见 #13。')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--repo', repo])
  assert.equal(result.code, 0)
})

test('CLI：--json 输出结构化结果', () => {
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

test('CLI：stdin（--body-file -）', () => {
  const repo = tempDir('gate-cli-repo-')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', '-', '--current', '15', '--repo', repo], {
    input: '另见 #13。',
  })
  assert.equal(result.code, 1)
  assert.match(result.stdout, /foreign-ref/)
})

test('CLI：缺 --trigger / 未知 trigger / 缺参数值 都是 exit 2', () => {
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

test('CLI：正文文件不存在 / --current 非法 都是 exit 2', () => {
  const repo = tempDir('gate-cli-repo-')
  const missing = runCli(['--trigger', 'issue.reply', '--body-file', join(repo, 'nope.md'), '--repo', repo])
  assert.equal(missing.code, 2)
  assert.match(missing.stderr, /^gate: /)

  const file = bodyFile(repo, '正文')
  const badCurrent = runCli(['--trigger', 'issue.reply', '--body-file', file, '--current', 'x', '--repo', repo])
  assert.equal(badCurrent.code, 2)
  assert.match(badCurrent.stderr, /--current 必须是数字编号/)
})

test('CLI：项目 .superagent/gates.json 覆盖默认规则', () => {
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

test('CLI：--config 直接使用一份配置', () => {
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

test('CLI：--semantic 在语义复审关闭时安全跳过', () => {
  const repo = tempDir('gate-cli-repo-')
  const file = bodyFile(repo, '合并说明：无凭证。')
  const result = runCli(['--trigger', 'merge', '--body-file', file, '--semantic', '--json', '--repo', repo])
  assert.equal(result.code, 0)
  const parsed = JSON.parse(result.stdout)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.semantic.skipped, true)
})

test('CLI：--help exit 0 并打印用法', () => {
  const result = runCli(['--help'])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /用法: dsh-gate/)
  assert.match(result.stdout, /退出码: 0 通过 \| 1 未通过 \| 2 用法或配置错误/)
})

// ------------------------------------------------------------ 规则启停（enabled）
//
// 冻结契约：enabled 缺省 true；enabled:false 真停用；后层完整规则 + enabled:true 复启；
// 只写 { id, enabled } 缺 type 判非法（exit 2）；硬门禁失败时不请求模型。

// 语义复审要真的请求模型，所以这里用异步 spawn（spawnSync 会卡住同进程的本地桩服务器）。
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

test('CLI：enabled:false 的规则不命中，exit 0', () => {
  const repo = tempDir('gate-cli-repo-')
  const configPath = join(repo, 'gate-config.json')
  writeJsonFile(configPath, { version: 1, rules: [bananaRule({ enabled: false })] })
  const file = bodyFile(repo, '我要 banana')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--config', configPath, '--repo', repo])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /^PASS issue\.reply/)
  assert.ok(!result.stdout.includes('no-banana'), '停用的规则不该出现在输出里')
})

test('CLI：项目层停用、本地层完整规则复启（四层真实合并）', () => {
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
  assert.equal(reenabled.code, 1, '本地层 enabled:true 必须复启')
  assert.match(reenabled.stdout, /\[error\] no-banana/)
})

test('CLI：只写 { id, enabled } 缺 type → exit 2（不许静默变回停用）', () => {
  const repo = tempDir('gate-cli-repo-')
  const configPath = join(repo, 'gate-config.json')
  writeJsonFile(configPath, { version: 1, rules: [{ id: 'secret', enabled: true }] })
  const file = bodyFile(repo, '正文')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--config', configPath, '--repo', repo])
  assert.equal(result.code, 2)
  assert.match(result.stderr, /规则缺少 type/)
  assert.match(result.stderr, /完整规则/)
})

test('CLI：enabled 非布尔 → exit 2（配置非法）', () => {
  const repo = tempDir('gate-cli-repo-')
  const configPath = join(repo, 'gate-config.json')
  writeJsonFile(configPath, { version: 1, rules: [bananaRule({ enabled: 'false' })] })
  const file = bodyFile(repo, '我要 banana')
  const result = runCli(['--trigger', 'issue.reply', '--body-file', file, '--config', configPath, '--repo', repo])
  assert.equal(result.code, 2)
  assert.match(result.stderr, /enabled 必须是布尔值/)
})

test('CLI：硬门禁失败时不请求模型（本地模型桩计数）', async () => {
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
    assert.equal(requests.length, 0, '硬门禁已经不过，就不该再花一次模型调用')
    const dirtyJson = JSON.parse(dirty.stdout)
    assert.equal(dirtyJson.ok, false)
    assert.equal(dirtyJson.semantic.skipped, true)

    const cleanFile = bodyFile(repo, '干净回复，没有命中任何硬规则。')
    const clean = await runCliAsync([
      '--trigger', 'merge', '--body-file', cleanFile, '--semantic', '--json', '--config', configPath, '--repo', repo,
    ])
    assert.equal(clean.code, 0)
    assert.equal(requests.length, 1, '干净回复才请求语义复审')
    const cleanJson = JSON.parse(clean.stdout)
    assert.equal(cleanJson.ok, true)
    assert.equal(cleanJson.semantic.skipped, false)
    assert.match(requests[0].url, /\/v1\/chat\/completions$/)
  } finally {
    await new Promise((resolvePromise) => server.close(resolvePromise))
  }
})

test('French help, argument errors and locale precedence from the executable', () => {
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

test('French reports translate only inherited built-in rules and keep JSON receipts byte-identical', () => {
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
  // An explicitly authored label can intentionally equal the bundled wording.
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

test('French configuration, file and native semantic diagnostics stay separate from JSON', () => {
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
