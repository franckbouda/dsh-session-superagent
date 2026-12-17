import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ApiError,
  checkAttribution,
  checkPrAttribution,
  coAuthorLogins,
  formatResult,
  ghApiResponse,
  hasCodeBlock,
  parseAttributionSkips,
  referencedNumbers,
  runCli,
} from '../scripts/check-pr-attribution.mjs'

const REPO = 'MYCF711/dsh-session-superagent'
const ROOT = `/repos/${REPO}`

function pull(number, login) {
  return { number, user: { login } }
}

function commit(sha, login, message = 'implement fix', parentCount = 1) {
  return {
    sha,
    author: login ? { login } : null,
    parents: Array.from({ length: parentCount }, (_, index) => ({ sha: `parent-${index}` })),
    commit: { message },
  }
}

function fakeApi(routes) {
  const calls = []
  const api = async (requestPath) => {
    calls.push(requestPath)
    const path = requestPath.split('?')[0]
    if (!Object.hasOwn(routes, path)) throw new Error(`Unexpected API request: ${requestPath}`)
    const value = routes[path]
    if (value instanceof Error) throw value
    return typeof value === 'function' ? await value(requestPath) : value
  }
  api.calls = calls
  return api
}

function sharedCommitRoutes() {
  const shared = commit('shared-sha', 'external-author')
  return {
    [`${ROOT}/pulls/49`]: pull(49, 'maintainer'),
    [`${ROOT}/pulls/49/commits`]: [shared],
    [`${ROOT}/pulls/41`]: pull(41, 'external-author'),
    [`${ROOT}/pulls/41/commits`]: [shared],
  }
}

async function checkIssue39(message, { issue, comments = [] } = {}) {
  const api = fakeApi({
    [`${ROOT}/pulls/50`]: pull(50, 'maintainer'),
    [`${ROOT}/pulls/50/commits`]: [commit('fix-39-sha', 'maintainer', message)],
    [`${ROOT}/pulls/41`]: pull(41, 'external-author'),
    [`${ROOT}/pulls/41/commits`]: [],
    [`${ROOT}/issues/39`]: issue || {
      number: 39,
      user: { login: 'octocat' },
      author_association: 'CONTRIBUTOR',
      body: 'Proposition\n```js\nconst answer = 42\n```\nSECRET_ISSUE_BODY',
    },
    [`${ROOT}/issues/39/comments`]: comments,
  })
  const result = await checkAttribution({ repo: REPO, pr: 50, against: 41, api })
  return { result, api }
}

test('La #49 du mainteneur contient un commit d’un auteur externe de la #41 : FAIL / exit 1', async () => {
  const result = await checkAttribution({
    repo: REPO,
    pr: 49,
    against: 41,
    api: fakeApi(sharedCommitRoutes()),
  })

  assert.equal(result.status, 'FAIL')
  assert.equal(result.exitCode, 1)
  assert.deepEqual(result.failures.map((failure) => failure.type), ['shared-commit'])
  assert.equal(result.failures[0].sha, 'shared-sha')
  assert.equal(result.failures[0].originalPr, 41)
  assert.match(formatResult(result), /Revenir à la PR nº 41/)
})

test('La #41 du client est elle-même l’auteur externe du commit partagé : PASS', async () => {
  const result = await checkAttribution({
    repo: REPO,
    pr: 41,
    against: 49,
    api: fakeApi(sharedCommitRoutes()),
  })

  assert.equal(result.status, 'PASS')
  assert.equal(result.exitCode, 0)
  assert.deepEqual(result.failures, [])
  assert.ok(result.passed.some((item) => item.type === 'own-commit'))
})

test('La #49 sans against énumère les commits ouverts de la #41 ; le commit externe partagé reste FAIL', async () => {
  const shared = commit('shared-sha', 'external-author')
  const api = fakeApi({
    [`${ROOT}/pulls/49`]: pull(49, 'maintainer'),
    [`${ROOT}/pulls/49/commits`]: [shared],
    [`${ROOT}/pulls`]: [pull(49, 'maintainer'), pull(41, 'external-author')],
    [`${ROOT}/pulls/41/commits`]: [shared],
  })

  const result = await checkAttribution({ repo: REPO, pr: 49, api })
  assert.equal(result.status, 'FAIL')
  assert.equal(result.exitCode, 1)
  assert.deepEqual(result.failures.map((failure) => failure.type), ['shared-commit'])
  assert.equal(result.failures[0].originalPr, 41)
  assert.ok(api.calls.some((path) => path.startsWith(`${ROOT}/pulls?state=open`)))
  assert.equal(api.calls.some((path) => path.includes('/commits/shared-sha/pulls')), false)
})

test('La #41 sans against n’a que des commits own : la liste des PR ouvertes n’est pas appelée, résultat PASS', async () => {
  const api = fakeApi({
    [`${ROOT}/pulls/41`]: pull(41, 'external-author'),
    [`${ROOT}/pulls/41/commits`]: [commit('own-sha', 'external-author')],
  })

  const result = await checkAttribution({ repo: REPO, pr: 41, api })
  assert.equal(result.status, 'PASS')
  assert.deepEqual(result.failures, [])
  assert.equal(api.calls.length, 2)
  assert.equal(api.calls.some((path) => path.startsWith(`${ROOT}/pulls?`)), false)
})

test('Le merge commit partagé (parents.length > 1) est sauté en entier', async () => {
  const merge = commit('merge-sha', 'external-author', 'merge #41', 2)
  const api = fakeApi({
    [`${ROOT}/pulls/49`]: pull(49, 'maintainer'),
    [`${ROOT}/pulls/49/commits`]: [merge],
    [`${ROOT}/pulls/41`]: pull(41, 'external-author'),
    [`${ROOT}/pulls/41/commits`]: [merge],
  })

  const result = await checkAttribution({ repo: REPO, pr: 49, against: 41, api })
  assert.equal(result.status, 'PASS')
  assert.deepEqual(result.failures, [])
  assert.deepEqual(result.skipped, [{ type: 'merge', sha: 'merge-sha' }])
  assert.equal(api.calls.some((path) => path.includes('/issues/')), false)
})

test('#39 : le contributeur externe a du code js mais le commit n’a pas de Co-authored-by : FAIL', async () => {
  const { result } = await checkIssue39('fix #39')

  assert.equal(result.status, 'FAIL')
  assert.equal(result.exitCode, 1)
  assert.deepEqual(result.failures.map((failure) => failure.type), ['missing-coauthor'])
  assert.equal(result.failures[0].login, 'octocat')
  assert.equal(result.failures[0].ref, 39)
  const output = formatResult(result)
  assert.match(output, /Mention manquante Co-authored-by: octocat/)
  assert.equal(output.includes('SECRET_ISSUE_BODY'), false)
  assert.equal(output.includes('const answer'), false)
})

test('#39 : Co-authored-by ajouté avec ID+login@users.noreply.github.com : PASS', async () => {
  const { result } = await checkIssue39(
    'fix #39\n\nCo-authored-by: Octo Cat <123+octocat@users.noreply.github.com>',
  )

  assert.equal(result.status, 'PASS')
  assert.deepEqual(result.failures, [])
  assert.ok(result.passed.some((item) => item.type === 'co-author' && item.login === 'octocat'))
})

test('#39 : Attribution-Skip: @octocat #39 saute précisément ce contributeur : PASS', async () => {
  const { result } = await checkIssue39('fix #39\n\nAttribution-Skip: @octocat #39')

  assert.equal(result.status, 'PASS')
  assert.deepEqual(result.failures, [])
  assert.deepEqual(result.skipped.at(-1), {
    type: 'attribution-skip',
    ref: 39,
    login: 'octocat',
    sha: 'fix-39-sha',
  })
})

test('Un bloc js de reproduction d’un reporter ordinaire, sans localisation dans la source, ne compte pas comme contribution : PASS', async () => {
  const body = 'Exemple de reproduction de l’erreur actuelle\n```js\nconst current = broken()\n```'
  const { result } = await checkIssue39('fix #39', {
    issue: {
      number: 39,
      user: { login: 'reporter' },
      author_association: 'NONE',
      body,
    },
  })

  assert.equal(hasCodeBlock(body), false)
  assert.equal(result.status, 'PASS')
  assert.deepEqual(result.failures, [])
})

test('Un bloc de correction js dans un contexte de suggestion explicite doit être signé : FAIL', async () => {
  const body = 'Correctif proposé\n```js\nconst fixed = repair()\n```'
  const { result } = await checkIssue39('fix #39', {
    issue: {
      number: 39,
      user: { login: 'reporter' },
      author_association: 'NONE',
      body,
    },
  })

  assert.equal(hasCodeBlock(body), true)
  assert.equal(result.status, 'FAIL')
  assert.deepEqual(result.failures.map((failure) => failure.login), ['reporter'])
})

test('Un bloc js de reproduction qui suit une ligne de localisation dans la source ne compte pas comme contribution, signature non requise', async () => {
  const body = '`lib/index.js:1494`\uff08`pollOnce` )\n\n```js\nconst current = broken()\n```\n'
    + '`lib/index.js:1286` : \n\n```javascript\nconst alsoCurrent = true\n```'
  const { result } = await checkIssue39('fix #39', {
    issue: {
      number: 39,
      user: { login: 'ZhuDiGit' },
      author_association: 'CONTRIBUTOR',
      body,
    },
  })

  assert.equal(hasCodeBlock(body), false)
  assert.equal(result.status, 'PASS')
  assert.deepEqual(result.failures, [])
})

test('Même body avec, en plus du bloc de reproduction localisé, un bloc de correction : la signature reste requise', async () => {
  const body = 'lib/index.js:1494\n```js\nconst current = broken()\n```\n'
    + 'Correctif proposé\n```ts\nconst fixed: string = repair()\n```'
  const { result } = await checkIssue39('fix #39', {
    issue: {
      number: 39,
      user: { login: 'ZhuDiGit' },
      author_association: 'CONTRIBUTOR',
      body,
    },
  })

  assert.equal(hasCodeBlock(body), true)
  assert.equal(result.status, 'FAIL')
  assert.deepEqual(result.failures.map((failure) => failure.login), ['ZhuDiGit'])
})

test('Une clôture diff reste un candidat à contribution même avec une ligne de localisation dans la source', async () => {
  const body = '`lib/index.mjs:20`\n```diff\n-old\n+new\n```'
  const { result } = await checkIssue39('fix #39', {
    issue: {
      number: 39,
      user: { login: 'fixriver' },
      author_association: 'CONTRIBUTOR',
      body,
    },
  })

  assert.equal(hasCodeBlock(body), true)
  assert.equal(result.status, 'FAIL')
  assert.deepEqual(result.failures.map((failure) => failure.login), ['fixriver'])
})

test('Sans contexte PR : SKIP / exit 0 et l’API n’est pas appelée', async () => {
  let called = false
  const api = async () => {
    called = true
    throw new Error('must not be called')
  }
  const result = await checkPrAttribution({ repo: REPO, against: 41, api })

  assert.equal(result.status, 'SKIP')
  assert.equal(result.exitCode, 0)
  assert.equal(result.reason, 'no-pr-context')
  assert.equal(called, false)

  const output = []
  const exitCode = await runCli([], { api, log: (line) => output.push(line) })
  assert.equal(exitCode, 0)
  assert.match(output.join('\n'), /^SKIP/)
  assert.equal(called, false)
})

test('Le code du body OWNER et les commentaires texte pur externes ne requièrent pas de signature', async () => {
  const { result } = await checkIssue39('fix #39', {
    issue: {
      number: 39,
      user: { login: 'maintainer' },
      author_association: 'OWNER',
      body: '```diff\n-old\n+new\n```',
    },
    comments: [{
      user: { login: 'octocat' },
      author_association: 'CONTRIBUTOR',
      body: 'Texte sans bloc de code',
    }],
  })

  assert.equal(result.status, 'PASS')
  assert.deepEqual(result.failures, [])
})

test('Dans un commentaire externe, la clôture typescript sous son alias ts déclenche aussi la vérification', async () => {
  const { result } = await checkIssue39('fix #39', {
    issue: {
      number: 39,
      user: { login: 'maintainer' },
      author_association: 'MEMBER',
      body: 'Message du mainteneur sans extrait',
    },
    comments: [{
      user: { login: 'commenter' },
      author_association: 'NONE',
      body: 'Proposition : \n```ts\nexport const value: number = 1\n```',
    }],
  })

  assert.equal(result.status, 'FAIL')
  assert.equal(result.failures[0].login, 'commenter')
})

test('#N pointant vers une PR plutôt qu’une issue : sauté, sans lecture des commentaires', async () => {
  const { result, api } = await checkIssue39('fix #39', {
    issue: { number: 39, pull_request: { url: 'https://api.github.test/pulls/39' } },
  })

  assert.equal(result.status, 'PASS')
  assert.ok(result.skipped.some((item) => item.type === 'pr-reference' && item.ref === 39))
  assert.equal(api.calls.some((path) => path.includes('/issues/39/comments')), false)
})

test('CLI avec fausse API injectée : le commit partagé renvoie 1, les journaux ne fuient ni le token ni le body de l’issue', async () => {
  const logs = []
  const errors = []
  const exitCode = await runCli(
    ['--pr', '49', '--against', '41', '--repo', REPO],
    {
      api: fakeApi(sharedCommitRoutes()),
      env: { GH_TOKEN: 'super-secret-token' },
      log: (line) => logs.push(line),
      errorLog: (line) => errors.push(line),
    },
  )

  assert.equal(exitCode, 1)
  assert.match(logs.join('\n'), /^FAIL PR #49/)
  assert.deepEqual(errors, [])
  assert.equal(logs.join('\n').includes('super-secret-token'), false)
})

test('Le CLI renvoie un code non nul en cas d’erreur d’API et masque le token', async () => {
  const logs = []
  const errors = []
  const api = async () => {
    throw new Error('request failed with super-secret-token')
  }
  const exitCode = await runCli(
    ['--pr', '49', '--against', '41', '--repo', REPO],
    {
      api,
      env: { GH_TOKEN: 'super-secret-token' },
      log: (line) => logs.push(line),
      errorLog: (line) => errors.push(line),
    },
  )

  assert.equal(exitCode, 2)
  assert.deepEqual(logs, [])
  assert.match(errors.join('\n'), /^ERROR/)
  assert.equal(errors.join('\n').includes('super-secret-token'), false)
  assert.match(errors.join('\n'), /\*\*\*/)
})

test('Transport gh api par défaut du CLI : execFile mocké, le token ne passe que par l’environnement et jamais dans l’argv', async () => {
  const routes = sharedCommitRoutes()
  const calls = []
  const execFileImpl = (file, args, options, callback) => {
    calls.push({ file, args, options })
    const path = args[1].split('?')[0]
    if (!Object.hasOwn(routes, path)) {
      callback(new Error(`Unexpected gh request: ${args[1]}`), '', 'gh: Not Found (HTTP 404)')
      return
    }
    callback(null, JSON.stringify(routes[path]), '')
  }
  const logs = []
  const errors = []
  const exitCode = await runCli(
    ['--pr', '49', '--against', '41', '--repo', REPO],
    {
      execFileImpl,
      env: { GH_TOKEN: 'super-secret-token' },
      log: (line) => logs.push(line),
      errorLog: (line) => errors.push(line),
    },
  )

  assert.equal(exitCode, 1)
  assert.match(logs.join('\n'), /^FAIL PR #49/)
  assert.deepEqual(errors, [])
  assert.equal(calls.length, 4)
  for (const call of calls) {
    assert.equal(call.file, 'gh')
    assert.equal(call.args[0], 'api')
    assert.equal(call.args.length, 2)
    assert.equal(call.args.join(' ').includes('super-secret-token'), false)
    assert.equal(call.options.env.GH_TOKEN, 'super-secret-token')
    assert.equal(call.options.encoding, 'utf8')
    assert.ok(call.options.timeout > 0)
  }
})

test('Un échec du transport gh api analyse le statut HTTP et masque le stderr', async () => {
  const execFileImpl = (file, args, options, callback) => {
    callback(
      new Error('command failed'),
      '',
      'gh: Not Found (HTTP 404); super-secret-token',
    )
  }
  const errors = []
  const exitCode = await runCli(
    ['--pr', '49', '--against', '41', '--repo', REPO],
    {
      execFileImpl,
      env: { GH_TOKEN: 'super-secret-token' },
      log: () => {},
      errorLog: (line) => errors.push(line),
    },
  )

  assert.equal(exitCode, 2)
  assert.match(errors.join('\n'), /HTTP 404/)
  assert.equal(errors.join('\n').includes('super-secret-token'), false)

  const sansDetail = await ghApiResponse(`${ROOT}/pulls/49`, {
    execFileImpl: (_file, _args, _options, callback) => callback(new Error(' '), '', '\n'),
  })
  assert.equal(sansDetail.ok, false)
  assert.equal(sansDetail.status, 0)
  assert.deepEqual(JSON.parse(await sansDetail.text()), { message: 'Échec de la commande gh api.' })
})

test('Avec fetchImpl injecté explicitement, le transport fetch d’origine est conservé et gh n’est pas appelé', async () => {
  const routes = sharedCommitRoutes()
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    const path = url.replace('https://api.github.com', '').split('?')[0]
    if (!Object.hasOwn(routes, path)) return { ok: false, status: 404, text: async () => '{}' }
    return { ok: true, status: 200, text: async () => JSON.stringify(routes[path]) }
  }
  const exitCode = await runCli(
    ['--pr', '49', '--against', '41', '--repo', REPO],
    {
      fetchImpl,
      execFileImpl: () => { throw new Error('gh must not be called') },
      env: { GH_TOKEN: 'super-secret-token' },
      log: () => {},
      errorLog: () => {},
    },
  )

  assert.equal(exitCode, 1)
  assert.equal(calls.length, 4)
  assert.equal(calls[0].options.headers.Authorization, 'Bearer super-secret-token')
})

test('Les fonctions pures analysent #N, les clôtures de code, skip et les co-auteurs noreply', () => {
  assert.deepEqual(referencedNumbers('fix (#39), #39 and #41; C#12'), [39, 41])
  assert.equal(hasCodeBlock('solution:\n```javascript\nconst x = 1\n```'), true)
  assert.equal(hasCodeBlock('```python\nprint(1)\n```'), false)
  assert.deepEqual(parseAttributionSkips('Attribution-Skip: @octocat #39'), [
    { login: 'octocat', ref: 39 },
  ])
  assert.ok(coAuthorLogins(
    'Co-authored-by: Octo Cat <123+octocat@users.noreply.github.com>',
  ).has('octocat'))
})

test('Un message de commit qui mentionne un #N inexistant dans ce dépôt : sauté plutôt que de mettre le contrôle en ERROR', async () => {
  // Scénario réel : le relevé de terrain dans le body du commit écrivait « #95 / #96 / #97 réveillés en double »,
  // et ces numéros appartiennent à un autre dépôt — interroger les issues ici donne 404.
  const api = fakeApi({
    [`${ROOT}/pulls/51`]: pull(51, 'maintainer'),
    [`${ROOT}/pulls/51/commits`]: [commit('fix-95-sha', 'maintainer', 'fix: Exemple relevé #95 / #96 / #97 réveils répétés')],
    [`${ROOT}/pulls/41`]: pull(41, 'external-author'),
    [`${ROOT}/pulls/41/commits`]: [],
    [`${ROOT}/issues/95`]: new ApiError('HTTP 404 /repos/x/issues/95', { status: 404 }),
    [`${ROOT}/issues/96`]: new ApiError('HTTP 404 /repos/x/issues/96', { status: 404 }),
    [`${ROOT}/issues/97`]: new ApiError('HTTP 404 /repos/x/issues/97', { status: 404 }),
  })

  const result = await checkAttribution({ repo: REPO, pr: 51, against: 41, api })

  assert.equal(result.status, 'PASS', 'une issue inexistante ne doit pas produire FAIL')
  assert.deepEqual(result.failures, [])
  assert.deepEqual(
    result.skipped.filter((item) => item.type === 'missing-issue').map((item) => item.ref).sort((a, b) => a - b),
    [95, 96, 97],
    'les trois références doivent être enregistrées comme missing-issue, pas seulement sauter la première',
  )
})

test('Une requête d’issue qui rencontre une panne autre qu’un 404 la remonte quand même (ne pas prendre une limitation de débit ou un 5xx pour « inexistant »)', async () => {
  const api = fakeApi({
    [`${ROOT}/pulls/52`]: pull(52, 'maintainer'),
    [`${ROOT}/pulls/52/commits`]: [commit('fix-500-sha', 'maintainer', 'fix: Voir #500 pour le correctif')],
    [`${ROOT}/pulls/41`]: pull(41, 'external-author'),
    [`${ROOT}/pulls/41/commits`]: [],
    [`${ROOT}/issues/500`]: new ApiError('HTTP 503 /repos/x/issues/500', { status: 503 }),
  })

  await assert.rejects(
    () => checkAttribution({ repo: REPO, pr: 52, against: 41, api }),
    (error) => error.status === 503,
  )
})
