// Régression #39 — watch_start sans repo infère la forge depuis le remote git.
//
// Bug d'origine : sans `repo`, watch_start lançait `gh repo view --json nameWithOwner`
// — qui interroge github.com. Sur un checkout GitLab/Gitee, l'inférence échouait
// (« cannot infer repo ») avant même que le connecteur de la forge ne soit sélectionné.
//
// Correction : d'abord `git remote -v` + parseGitRemoteUrl (lib/watch.js, pur) ;
// gh repo view ne reste que le repli (aucun remote, ou hôte inconnu) ; des remotes
// en désaccord produisent une erreur explicite au lieu de deviner.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import { parseGitRemoteUrl, parseRepoSpec } from '../lib/watch.js'

const STATE_DIR = tempDir('zhuli-infer-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
assertTempStateDir('watch-start-infer.test.mjs')

const tools = []
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: { register: () => () => {} },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-infer' }) },
  get: () => null,
  on() {},
  effect: (fn) => fn(),
}

const mod = await import('../lib/index.js?infer=' + Date.now())
mod.apply(ctx, { gitlabHosts: [
  'un.example.org', 'deux.example.org:8443', 'multiple.example.org:8443', 'multiple.example.org:9443',
] })
const start = tools.find((tool) => tool.name === 'watch_start')

// ── Parseur pur ──

test('#39 parseur : HTTPS des trois forges, suffixe .git, sous-groupes GitLab', () => {
  assert.deepEqual(parseGitRemoteUrl('https://github.com/o/r.git'), { provider: 'github', repo: 'o/r' })
  assert.deepEqual(parseGitRemoteUrl('https://github.com/o/r'), { provider: 'github', repo: 'o/r' })
  assert.deepEqual(parseGitRemoteUrl('https://gitee.com/o/r.git'), { provider: 'gitee', repo: 'o/r' })
  assert.deepEqual(parseGitRemoteUrl('https://gitlab.com/groupe/sous-groupe/projet.git'), { provider: 'gitlab', repo: 'groupe/sous-groupe/projet' })
})

test('#39 parseur : SSH (scp-style et ssh://), sous-domaines', () => {
  assert.deepEqual(parseGitRemoteUrl('git@github.com:o/r.git'), { provider: 'github', repo: 'o/r' })
  assert.deepEqual(parseGitRemoteUrl('git@gitlab.com:groupe/sous-groupe/projet.git'), { provider: 'gitlab', repo: 'groupe/sous-groupe/projet' })
  assert.deepEqual(parseGitRemoteUrl('ssh://git@gitee.com/o/r.git'), { provider: 'gitee', repo: 'o/r' })
  assert.deepEqual(parseGitRemoteUrl('https://page.gitee.com/o/r.git'), { provider: 'gitee', repo: 'o/r' })
})

test('#39 parseur : hôte inconnu, valeurs invalides → null (repli gh conservé)', () => {
  assert.equal(parseGitRemoteUrl('https://gitlab.mycompany.com/g/p.git'), null, 'hôte inconnu : null (pas de devinette)')
  assert.equal(parseGitRemoteUrl('git@bitbucket.org:o/r.git'), null)
  assert.equal(parseGitRemoteUrl(''), null)
  assert.equal(parseGitRemoteUrl('pas une url'), null)
  assert.equal(parseGitRemoteUrl('https://github.com/lonely'), null, 'moins de deux segments')
})

// ── Intégration watch_start (vrais dépôts git temporaires) ──

const ORIGINAL_CWD = process.cwd()
const gitRepos = []

function gitRepo(remotes) {
  const dir = mkdtempSync(join(tmpdir(), 'zhuli-infer-repo-'))
  gitRepos.push(dir)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  remotes.forEach(([name, url], i) => {
    execFileSync('git', ['remote', 'add', name + (i === 0 ? '' : '-' + i), url], { cwd: dir })
  })
  return dir
}

test.after(() => {
  process.chdir(ORIGINAL_CWD)
  for (const dir of gitRepos) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* déjà nettoyé */ } }
})

test('#39 intégration : checkout GitLab → watcher gitlab sans appeler gh', async () => {
  const dir = gitRepo([['origin', 'git@gitlab.com:groupe/sous-groupe/projet.git']])
  process.chdir(dir)
  rmSync(join(STATE_DIR, 'watchers.json'), { force: true })
  const out = String(await start.execute({ format: 'json' }))
  const body = JSON.parse(out)
  assert.equal(body.ok, true, out)
  assert.equal(body.repo, 'groupe/sous-groupe/projet')
  const state = mod.__test.readState()
  const watcher = state.watchers['gitlab:groupe/sous-groupe/projet#session-infer']
  assert.ok(watcher, 'le watcher doit porter le préfixe gitlab:')
  assert.equal(watcher.provider, 'gitlab')
})

test('#39 intégration : checkout GitHub → watcher github (comportement actuel)', async () => {
  const dir = gitRepo([['origin', 'https://github.com/o/r.git']])
  process.chdir(dir)
  rmSync(join(STATE_DIR, 'watchers.json'), { force: true })
  const out = String(await start.execute({ format: 'json' }))
  const body = JSON.parse(out)
  assert.equal(body.ok, true, out)
  assert.equal(body.repo, 'o/r')
  assert.ok(mod.__test.readState().watchers['o/r#session-infer'], 'id github sans préfixe')
})

test('Un nom d’instance dans le chemin GitLab.com ne déplace ni la veille ni repo_here', async t => {
  const original = globalThis.fetch
  process.env.DSH_SUPERAGENT_STATE = tempDir('infer-homonymes-')
  t.after(() => {
    globalThis.fetch = original
    process.env.DSH_SUPERAGENT_STATE = STATE_DIR
  })
  const calls = []
  for (const [remote, host, repo] of [
    ['git@gitlab.com:un.example.org/groupe/projet.git', 'gitlab.com', 'un.example.org/groupe/projet'],
    ['https://un.example.org/groupe/projet.git', 'un.example.org', 'groupe/projet'],
  ]) {
    process.chdir(gitRepo([['origin', remote]]))
    globalThis.fetch = async url => {
      calls.push(url)
      return Response.json({ id: 1, path_with_namespace: repo })
    }
    const body = JSON.parse(await start.execute({ format: 'json' }))
    assert.equal(body.ok, true, JSON.stringify(body))
    const watcher = mod.__test.readState().watchers[body.id]
    assert.equal(watcher.repo, repo)
    assert.equal(watcher.host || 'gitlab.com', host)
    const info = await tools.find(tool => tool.name === 'repo_here').execute({})
    assert.equal(JSON.parse(info.split('\n')[0]).host, host)
    assert.deepEqual(calls.splice(0), ['https://' + host + '/api/v4/projects/' + encodeURIComponent(repo)])
  }
  assert.equal(Object.keys(mod.__test.readState().watchers).length, 2)
})

test('#39 intégration : checkout Gitee → watcher gitee', async () => {
  const dir = gitRepo([['origin', 'https://gitee.com/o/r.git']])
  process.chdir(dir)
  rmSync(join(STATE_DIR, 'watchers.json'), { force: true })
  const out = String(await start.execute({ format: 'json' }))
  const body = JSON.parse(out)
  assert.equal(body.ok, true, out)
  assert.ok(mod.__test.readState().watchers['gitee:o/r#session-infer'], 'id avec préfixe gitee:')
})

test('#39 intégration : remotes en désaccord → erreur explicite, aucune devinette', async () => {
  const dir = gitRepo([
    ['origin', 'https://github.com/acme/homonym.git'],
    ['mirror', 'https://gitlab.com/acme/homonym.git'],
  ])
  process.chdir(dir)
  rmSync(join(STATE_DIR, 'watchers.json'), { force: true })
  const out = String(await start.execute({}))
  assert.match(out, /\[error:/, 'un désaccord de remotes doit produire une erreur : ' + out.slice(0, 120))
  assert.equal(Object.keys(mod.__test.readState().watchers || {}).length, 0, 'aucun watcher créé')
})

function sessionLocale(t, wd, projections, cwd) {
  const agent = {
    id: 'session-infer',
    session: { header: { cwd } },
    ctx: { get: key => ({ workingDirectory: wd, sessionProjections: projections })[key] },
  }
  t.mock.method(ctx.agents, 'currentInitiator', () => agent)
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async url => {
    calls.push(url)
    return Response.json({ id: 21, path_with_namespace: 'equipe/sous-groupe/projet' })
  }
  process.chdir(gitRepo([['origin', 'https://github.com/serveur/ailleurs.git']]))
  process.env.DSH_SUPERAGENT_STATE = tempDir('infer-session-')
  t.after(() => {
    globalThis.fetch = original
    process.env.DSH_SUPERAGENT_STATE = STATE_DIR
  })
  return { calls, agent, here: () => tools.find(tool => tool.name === 'repo_here').execute({}) }
}

test('repo_here et watch_start suivent le dossier actif de la session sur deux forges', async t => {
  const original = gitRepo([['origin', 'git@github.com:ancien/depot.git']])
  let dir = gitRepo([['origin', 'git@un.example.org:equipe/sous-groupe/projet.git']])
  const wd = { get: session => session === agent.session ? dir : original, host: () => undefined }
  const projections = { getProjections: () => ({ values: { workingDirectory: dir, workingDirectoryHost: null } }) }
  const { agent, here, calls } = sessionLocale(t, wd, projections, original)
  const info = JSON.parse((await here()).split('\n')[0])
  assert.equal(info.nameWithOwner, 'equipe/sous-groupe/projet')
  assert.equal(info.host, 'un.example.org')
  assert.deepEqual(calls, ['https://un.example.org/api/v4/projects/equipe%2Fsous-groupe%2Fprojet'])
  assert.equal(JSON.parse(await start.execute({ format: 'json' })).repo, 'equipe/sous-groupe/projet')
  dir = gitRepo([['origin', 'https://github.com/autre/dossier.git']])
  assert.equal(JSON.parse(await start.execute({ format: 'json' })).repo, 'autre/dossier')
  assert.equal(Object.keys(mod.__test.readState().watchers).length, 2)
})

test('Sans service de dossier, une session conserve son dossier initial et refuse ses origines contradictoires', async t => {
  const dir = gitRepo([['origin', 'https://un.example.org/equipe/sous-groupe/projet.git']])
  const { here, calls } = sessionLocale(t, undefined, undefined, dir)
  assert.match(await here(), /equipe\/sous-groupe\/projet/)
  execFileSync('git', ['remote', 'add', 'miroir', 'https://github.com/autre/depot.git'], { cwd: dir })
  assert.match(await here(), /\[exit code: 1\]/)
  assert.equal(JSON.parse(await start.execute({ format: 'json' })).ok, false)
  assert.equal(calls.length, 1)
  assert.deepEqual(mod.__test.readState().watchers, {})
})

test('Une session distante ou sans dossier fiable ne prend pas le dépôt du serveur', async t => {
  const dir = gitRepo([['origin', 'https://github.com/local/projet.git']])
  const wd = { get: () => dir, host: () => ({ id: 'distant', cwd: dir }) }
  const { here, calls, agent } = sessionLocale(t, wd, undefined, dir)
  for (const situation of ['distant', 'relatif', 'indisponible', 'défaut', 'erreur', 'autre']) {
    if (situation === 'relatif') { wd.host = () => undefined; wd.get = () => 'relatif' }
    if (situation === 'indisponible') wd.get = () => { throw Error('lecture impossible') }
    if (['défaut', 'erreur', 'autre'].includes(situation)) {
      wd.get = () => dir
      const values = { workingDirectory: situation === 'défaut' ? null : situation === 'autre' ? process.cwd() : dir }
      const meta = { workingDirectory: { error: situation === 'erreur' } }
      agent.ctx.get = key => key === 'workingDirectory' ? wd : { getProjections: () => ({ values, meta }) }
    }
    assert.match(await here(), /\[exit code: 1\]/, situation)
    assert.equal(JSON.parse(await start.execute({ format: 'json' })).ok, false, situation)
  }
  assert.equal(calls.length, 0)
  assert.deepEqual(mod.__test.readState().watchers, {})
  assert.equal(JSON.parse(await start.execute({ repo: 'choisi/explicitement', format: 'json' })).ok, true)
})

test('Le dépôt du processus indiqué par les variables Git ne prime pas sur la session', async t => {
  const dir = gitRepo([['origin', 'https://github.com/espace/agent.git']])
  sessionLocale(t, { get: () => dir })
  const before = process.env.GIT_DIR
  t.after(() => {
    if (before === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = before
  })
  process.env.GIT_DIR = join(process.cwd(), '.git')
  assert.equal(JSON.parse(await start.execute({ format: 'json' })).repo, 'espace/agent')
  assert.equal(process.env.GIT_DIR, join(process.cwd(), '.git'))
})

test('La veille isolée et la session dédiée mémorisent le dossier du projet à la création', async t => {
  let dir = gitRepo([['origin', 'https://github.com/espace/un.git']])
  const first = dir
  sessionLocale(t, { get: () => dir })
  const startWith = args => start.execute({ ...args, observe: true, format: 'json' }).then(JSON.parse)
  const a = await startWith({ isolated: true })
  assert.ok(a.ok)
  assert.equal(mod.__test.readState().watchers[a.id].workdir, first)
  dir = gitRepo([['origin', 'https://github.com/espace/deux.git']])
  const b = await startWith({ executionMode: 'worker' })
  assert.ok(b.ok)
  assert.equal(mod.__test.readState().watchers[b.id].workdir, dir)
  assert.ok((await startWith({ isolated: true, repo: 'espace/un' })).ok)
  assert.equal(mod.__test.readState().watchers[a.id].workdir, first)
  const c = await startWith({ isolated: true, repo: 'autre/projet', workdir: first })
  assert.ok(c.ok)
  assert.equal(mod.__test.readState().watchers[c.id].workdir, first)
})

test('Sans dossier local fiable, pas de répertoire d’exécution implicite', async t => {
  sessionLocale(t, { host: () => ({ id: 'distant' }), get: () => process.cwd() })
  for (const options of [{ isolated: true }, { executionMode: 'worker' }]) {
    const reply = JSON.parse(await start.execute({ repo: 'groupe/projet', ...options, format: 'json' }))
    assert.equal(reply.ok, false)
  }
  assert.deepEqual(mod.__test.readState().watchers, {})
})

test('Ports standard explicites des origines Git et des adresses HTTPS', () => {
  for (const [provider, host] of [['gitlab', 'gitlab.com'], ['github', 'github.com'], ['gitee', 'gitee.com']]) {
    const expected = { provider, repo: 'groupe/projet' }
    assert.deepEqual(parseGitRemoteUrl('ssh://git@' + host + ':22/groupe/projet.git'), expected)
    assert.deepEqual(parseGitRemoteUrl('https://' + host + ':443/groupe/projet.git'), expected)
    assert.equal(parseRepoSpec('https://' + host + ':443/groupe/projet').provider, provider)
  }
})

test('Un port HTTPS explicite ne bascule pas sur une autre instance de même nom', () => {
  const options = { gitlabHosts: ['gl.example.org:8443', 'gl.example.org'] }
  for (const [suffix, host] of [['', 'gl.example.org'], [':443', 'gl.example.org'], [':8443', 'gl.example.org:8443']]) {
    const url = 'https://gl.example.org' + suffix + '/equipe/projet.git'
    assert.deepEqual(parseGitRemoteUrl(url, options), { provider: 'gitlab', host, repo: 'equipe/projet' })
    assert.equal(parseRepoSpec(url, undefined, options).host, host)
  }
  assert.equal(parseRepoSpec('https://gl.example.org:9443/equipe/projet', undefined, options).ok, false)
  assert.ok(parseGitRemoteUrl('https://gl.example.org:9443/equipe/projet.git', options)?.error)
  assert.equal(parseGitRemoteUrl('https://gl.example.org/equipe/projet.git', { gitlabHosts: ['gl.example.org:443'] }).host, 'gl.example.org:443')
})

test('Le sous-domaine GitLab déclaré reste distinct de la forge publique', () => {
  const options = { gitlabHosts: ['equipe.gitlab.com'] }
  const host = 'equipe.gitlab.com'
  const repo = 'groupe/sous-groupe/projet'
  for (const prefix of ['https://', 'ssh://git@']) {
    assert.deepEqual(parseGitRemoteUrl(prefix + host + '/' + repo + '.git', options), { provider: 'gitlab', host, repo })
  }
  for (const prefix of ['gitlab://', 'https://']) {
    const project = parseRepoSpec(prefix + host + '/' + repo, undefined, options)
    assert.equal(project.host, host)
    assert.equal(project.repo, repo)
    assert.deepEqual(parseRepoSpec(project.spec, undefined, options), project)
  }
  assert.equal(parseRepoSpec('https://gitlab.com/' + repo, undefined, options).host, undefined)
})

test('Un port SSH personnalisé ou plusieurs autorités web possibles exigent une cible explicite', () => {
  const a = 'gl.example.org:9443', b = 'gl.example.org:8443'
  for (const gitlabHosts of [[a, b], [b, a], ['gl.example.org', a]]) {
    for (const url of ['ssh://git@gl.example.org:22/o/p.git', 'git@gl.example.org:o/p.git']) {
      assert.match(parseGitRemoteUrl(url, { gitlabHosts })?.error || '', /HTTPS/)
    }
  }
  for (const port of ['2222', '8443']) {
    assert.match(parseGitRemoteUrl('ssh://git@gl.example.org:' + port + '/o/p.git', { gitlabHosts: [b] })?.error || '', /HTTPS/)
  }
  assert.equal(parseGitRemoteUrl('ssh://git@inconnu.example.org:2222/o/p.git', { gitlabHosts: [a] }), null)
})

test('repo_here et watch_start associent le port SSH standard à la seule instance déclarée', async t => {
  const repo = 'equipe/sous-groupe/projet'
  const dir = gitRepo([['origin', 'ssh://git@deux.example.org:22/' + repo + '.git']])
  const { here, calls } = sessionLocale(t, { get: () => dir })
  for (const miroir of [false, true]) {
    if (miroir) execFileSync('git', ['remote', 'add', 'miroir', 'https://deux.example.org:8443/' + repo], { cwd: dir })
    const info = JSON.parse((await here()).split('\n')[0])
    assert.equal(info.host, 'deux.example.org:8443')
    assert.deepEqual(calls.splice(0), ['https://deux.example.org:8443/api/v4/projects/' + encodeURIComponent(repo)])
    const created = JSON.parse(await start.execute({ format: 'json' }))
    assert.equal(created.ok, true)
    assert.equal(mod.__test.readState().watchers[created.id].host, info.host)
  }
  assert.equal(Object.keys(mod.__test.readState().watchers).length, 1)
})

test('Ni repo_here ni watch_start ne choisissent une origine GitHub voisine par défaut', async t => {
  let dir
  const { here, calls } = sessionLocale(t, { get: () => dir })
  for (const remote of [
    'ssh://git@gitlab.com:22/equipe/projet.git',
    'https://un.example.org:443/equipe/projet.git',
    'https://un.example.org:9443/equipe/projet.git',
    'ssh://git@deux.example.org:8443/equipe/projet.git',
    'ssh://git@multiple.example.org:22/equipe/projet.git',
  ]) {
    dir = gitRepo([['origin', remote], ['miroir', 'https://github.com/equipe/projet.git']])
    assert.equal(JSON.parse(await start.execute({ format: 'json' })).ok, false, remote)
    assert.match(await here(), /\[exit code: 1\]/, remote)
  }
  assert.equal(calls.length, 0)
  assert.deepEqual(mod.__test.readState().watchers, {})
})
