// Scan des dépôts sans veille (7e bloc de `watch_doctor`) — acceptation d’un diagnostic en
// lecture seule.
//
// Pourquoi ces cas doivent être des **bots d’injection hors ligne** et non des appels réels : tout
// l’intérêt de ce bloc est de « ne rien manquer », et quand quelque chose manque, rien ne rougit.
// Les bots verrouillent ces propriétés :
//   ① ne signaler que le 2e dépôt « sans veille + avec des éléments ouverts + non initié par moi » ;
//   ② ne pas mélanger les restes que j’ai initiés avec les vraies tâches externes (erreur déjà
//      commise en réel) ;
//   ③ en cas d’échec de l’API, rétrograder sans lever d’exception ;
//   ④ pendant l’appel, **aucune requête d’écriture** et le mtime du fichier d’état ne change pas
//      (promesse de lecture seule du doctor).
import assert from 'node:assert/strict'
import test from 'node:test'
import { statSync } from 'node:fs'
import { join } from 'node:path'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const STATE_DIR = tempDir('zhuli-repo-scan-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('repo-scan.test.mjs')

const bag = []
const mod = await import('../lib/index.js?repo-scan=' + Date.now())
mod.apply({
  tools: { register: (tool) => bag.push(tool) },
  webServer: { register: () => () => {} },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-repo-scan' }) },
  get: () => null, on() {}, effect: (fn) => fn(), inject: () => {},
})
const doctor = bag.find((tool) => tool.name === 'watch_doctor')
assert.ok(doctor, 'watch_doctor doit être enregistré')

const ME = 'me-bot'
const REPO_LIST_JQ_HINT = 'user/repos?sort=pushed'

/** Fabrique une sortie NDJSON de « liste de dépôts » (même forme que `--paginate --jq '.[] | {…}'`). */
function repoListLines(rows) {
  return rows.map((row) => JSON.stringify({
    full_name: row.repo,
    push: row.push !== false,
    fork: row.fork === true,
    archived: row.archived === true,
    disabled: row.disabled === true,
  })).join(String.fromCharCode(10))
}

/** Fabrique un lot de résultats GraphQL (`viewer.login` + issues/pullRequests de chaque dépôt). */
function graphqlPayload(counts) {
  const data = { viewer: { login: ME } }
  counts.forEach((row, index) => {
    const conn = (items) => ({
      totalCount: items.length,
      nodes: items.map((item) => ({ number: item.number, title: item.title || '', author: item.author === null ? null : { login: item.author } })),
    })
    data['r' + index] = {
      nameWithOwner: row.repo,
      issues: conn(row.issues || []),
      // Attention : dans GraphQL, issues n’inclut pas les PR — le bot reproduit ce critère réel,
      // sinon le cas « ne requêter que les issues sous-compterait de moitié » ne serait pas testable
      pullRequests: conn(row.prs || []),
    }
  })
  return JSON.stringify({ data })
}

/** Bot d’un scan : `list` est la liste des dépôts, `counts` le détail des éléments ouverts par dépôt. */
function stubExec({ list, counts, listFail = false, graphqlFail = false, calls = [] }) {
  return async (argv, options = {}) => {
    calls.push({ argv: [...argv], input: options.input })
    if (argv.some((one) => String(one).includes(REPO_LIST_JQ_HINT))) {
      if (listFail) return { code: 1, stdout: '', stderr: 'HTTP 401: Bad credentials' }
      return { code: 0, stdout: repoListLines(list), stderr: '' }
    }
    if (argv[1] === 'graphql') {
      if (graphqlFail) return { code: 1, stdout: '', stderr: 'GraphQL: Something went wrong' }
      // Repère dans la requête les noms de dépôts correspondant aux alias, dans l’ordre (l’ordre
      // est celui du scan dans list).
      // Attention : stdin est du JSON (`{"query":"…"}`), les guillemets y sont échappés — parser
      // d’abord, matcher ensuite.
      let query = ''
      try { query = String(JSON.parse(String(options.input || '{}')).query || '') } catch { query = '' }
      const asked = [...query.matchAll(/repository\(owner: "([^"]+)", name: "([^"]+)"\)/g)]
        .map((m) => m[1] + '/' + m[2])
      const mine = counts.filter((row) => asked.includes(row.repo))
      return { code: 0, stdout: graphqlPayload(mine), stderr: '' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
}

async function withExec(fn, run) {
  const restore = mod.__test.setRepoScanExec(fn)
  try {
    return await run()
  } finally {
    restore()
  }
}

function parseDoctor(text) {
  return JSON.parse(text)
}

test('Scan des dépôts sans veille : sur trois dépôts accessibles, ne signale que celui « sans veille + avec des éléments ouverts »', async () => {
  // Déjà sous veille : watched/covered (ne devrait pas être interrogé)
  // Sans veille + avec des éléments ouverts : unwatched-open (le seul à signaler)
  // Sans veille + sans éléments ouverts : unwatched-empty (interrogé, mais ne doit rien dire)
  await mod.__test.writeState({
    ...mod.__test.readState(),
    watchers: {
      'watched/covered#session-repo-scan': {
        id: 'watched/covered#session-repo-scan',
        repo: 'watched/covered',
        provider: 'github',
        kind: 'issue',
        sessionId: 'session-repo-scan',
        intervalSec: 60,
        enabled: false,
      },
    },
  })

  const calls = []
  const exec = stubExec({
    calls,
    list: [
      { repo: 'watched/covered' },
      { repo: 'acme/unwatched-open' },
      { repo: 'acme/unwatched-empty' },
      // Items parasites : fork / archived / sans droit de push — aucun ne devrait entrer dans le scan
      { repo: 'acme/a-fork', fork: true },
      { repo: 'acme/an-archive', archived: true },
      { repo: 'acme/a-disabled', disabled: true },
      { repo: 'acme/read-only', push: false },
    ],
    counts: [
      {
        repo: 'acme/unwatched-open',
        issues: [{ number: 7, author: 'someone-else' }],
        prs: [{ number: 8, author: 'someone-else' }],
      },
      { repo: 'acme/unwatched-empty' },
      { repo: 'watched/covered', issues: [{ number: 1, author: 'someone-else' }] },
    ],
  })

  await withExec(exec, async () => {
    const json = parseDoctor(await doctor.execute({ format: 'json' }))
    const scan = json.repoScan
    assert.ok(scan, 'format=json doit inclure repoScan (les consommateurs structurés ne parsent pas le texte en chinois)')
    assert.equal(scan.scanned, true)
    assert.equal(scan.covered, 3, 'Seuls les trois avec droit push et non fork/archived/disabled entrent dans la statistique :' + JSON.stringify(scan))
    assert.equal(scan.watched, 1)
    assert.equal(scan.unwatched, 2)
    assert.deepEqual(scan.external.map((row) => row.repo), ['acme/unwatched-open'],
      'Ne devrait signaler que celui sans veille et avec des éléments ouverts :' + JSON.stringify(scan.external))
    assert.equal(scan.external[0].issues, 1)
    assert.equal(scan.external[0].prs, 1, 'Dans GraphQL, issues n’inclut pas les PR — c’est en faisant les deux requêtes séparément qu’on obtient cet élément')
    assert.equal(scan.external[0].items[0].author, 'someone-else')
    assert.deepEqual(scan.selfOnly, [], 'Aucun reste initié par soi-même')
    // Les dépôts déjà sous veille ne devraient pas être interrogés, ne serait-ce qu’une fois (économie de quota)
    const asked = calls.filter((call) => call.argv[1] === 'graphql').map((call) => String(call.input)).join(' ')
    assert.ok(!asked.includes('watched/covered'), 'Les dépôts déjà sous veille ne devraient pas entrer dans la requête GraphQL :' + asked.slice(0, 200))
  })
})

test('Scan des dépôts sans veille : les restes que j’ai initiés et « d’autres attendent que vous » sont présentés séparément', async () => {
  await mod.__test.writeState({ ...mod.__test.readState(), watchers: {} })
  const exec = stubExec({
    list: [{ repo: 'acme/external' }, { repo: 'acme/my-leftover' }],
    counts: [
      // Initiés par un utilisateur externe : ce sont de vraies tâches
      { repo: 'acme/external', issues: [{ number: 3, author: 'Zey0829' }], prs: [{ number: 4, author: 'Zey0829' }] },
      // Initiés par moi : des restes non fusionnés laissés par la session du projet
      { repo: 'acme/my-leftover', issues: [{ number: 9, author: ME }], prs: [{ number: 10, author: ME }] },
    ],
  })
  await withExec(exec, async () => {
    const text = String(await doctor.execute({}))
    const json = parseDoctor(await doctor.execute({ format: 'json' }))
    assert.deepEqual(json.repoScan.external.map((row) => row.repo), ['acme/external'])
    assert.deepEqual(json.repoScan.selfOnly.map((row) => row.repo), ['acme/my-leftover'],
      'Ce que j’ai initié doit tomber dans selfOnly :' + JSON.stringify(json.repoScan.selfOnly))
    // Le texte doit aussi être découpé en sections : la section externe donne des watch_start
    // copiables, la section des restes ne donne que des nombres
    assert.match(text, /contributions externes : 1\./)
    assert.match(text, /watch_start repo=acme\/external/)
    assert.match(text, /Contributions de votre compte encore ouvertes dans des dépôts sans veille : 2, réparties sur 1 dépôt/)
    assert.doesNotMatch(text.slice(text.indexOf('Contributions de votre compte encore ouvertes')), /watch_start repo=acme\/my-leftover/,
      'La section des restes ne devrait pas donner de watch_start (ce n’est pas que d’autres attendent que vous)')
  })
})

test('Scan des dépôts sans veille : en cas d’échec de l’API, rétrograde sans lever d’exception, et ne dit pas « aucun problème » quand la vérification a échoué', async () => {
  await mod.__test.writeState({ ...mod.__test.readState(), watchers: {} })
  // ① Échec déjà au chargement de la liste des dépôts
  await withExec(stubExec({ list: [], counts: [], listFail: true }), async () => {
    const text = String(await doctor.execute({}))
    const json = parseDoctor(await doctor.execute({ format: 'json' }))
    assert.equal(json.repoScan.scanned, false)
    assert.match(String(json.repoScan.reason), /Échec de la lecture des dépôts accessibles/)
    assert.match(text, /Recherche des dépôts sans veille ignorée/)
    // Les sections existantes ne doivent pas disparaître pour autant
    assert.match(text, /routes du panneau|Routes du panneau|aucun chargement/)
  })
  // ② Liste réussie mais GraphQL échoue partout
  await withExec(stubExec({ list: [{ repo: 'acme/x' }], counts: [], graphqlFail: true }), async () => {
    const json = parseDoctor(await doctor.execute({ format: 'json' }))
    assert.equal(json.repoScan.scanned, false, 'Quand rien n’a pu être vérifié, scanned doit être false ; ne doit pas annoncer « aucune tâche externe »')
    assert.match(String(json.repoScan.reason), /GraphQL/)
    assert.ok(Array.isArray(json.checks) && json.checks.length > 0, 'Les autres sections d’autocontrôle doivent toujours être là')
  })
  // ③ Le bot lève directement une exception : ne doit pas non plus remonter jusqu’à la couche outil
  await withExec(() => { throw new Error('boom') }, async () => {
    const json = parseDoctor(await doctor.execute({ format: 'json' }))
    assert.equal(json.repoScan.scanned, false)
    assert.match(String(json.repoScan.reason), /Erreur interne/)
  })
})

test('Scan des dépôts sans veille : l’échec de la requête d’un seul dépôt ne fait que le sauter, il compte dans failed, sans faire échouer tout le bloc', async () => {
  await mod.__test.writeState({ ...mod.__test.readState(), watchers: {} })
  const base = stubExec({
    list: [{ repo: 'acme/ok' }, { repo: 'acme/gone' }],
    counts: [{ repo: 'acme/ok', issues: [{ number: 2, author: 'outsider' }] }],
  })
  // Fait manquer un élément au lot acme/gone : pour GraphQL, un dépôt invisible est simplement absent de data
  const exec = async (argv, options = {}) => base(argv, options)
  await withExec(exec, async () => {
    const json = parseDoctor(await doctor.execute({ format: 'json' }))
    const scan = json.repoScan
    assert.equal(scan.scanned, true, 'Un échec partiel ne doit pas condamner tout le bloc')
    assert.deepEqual(scan.external.map((row) => row.repo), ['acme/ok'])
    assert.deepEqual(scan.failed, ['acme/gone'], 'Les dépôts sans données obtenues se comptent séparément :' + JSON.stringify(scan.failed))
    const text = String(await doctor.execute({}))
    assert.match(text, /Échec de la recherche dans 1 dépôt.+Les autres résultats sont disponibles/)
  })
})

test('Le scan des dépôts sans veille est en lecture seule : aucune requête d’écriture pendant l’appel, mtime du fichier d’état inchangé', async () => {
  await mod.__test.writeState({ ...mod.__test.readState(), watchers: {} })
  const stateFile = join(STATE_DIR, 'watchers.json')
  const before = statSync(stateFile).mtimeMs
  const calls = []
  const exec = stubExec({
    calls,
    list: [{ repo: 'acme/ro' }],
    counts: [{ repo: 'acme/ro', issues: [{ number: 1, author: 'outsider' }] }],
  })
  await withExec(exec, async () => {
    await doctor.execute({})
    await doctor.execute({ format: 'json' })
  })
  assert.ok(calls.length > 0, 'Le bot doit avoir réellement été appelé, sinon cette assertion est vide')
  for (const call of calls) {
    const argv = call.argv.join(' ')
    assert.doesNotMatch(argv, /-X|--method/i, 'Lecture seule : aucune méthode d’écriture ne doit apparaître :' + argv)
    assert.doesNotMatch(argv, /\b(POST|PATCH|PUT|DELETE)\b/, 'Lecture seule : aucune méthode d’écriture ne doit apparaître :' + argv)
    // gh api est en GET par défaut ; graphql lit une query par stdin — aucun des deux n’apporte de méthode d’écriture
    assert.ok(argv.includes('api'), 'Ne devrait passer que par gh api :' + argv)
    if (call.input !== undefined) {
      const body = JSON.parse(String(call.input))
      assert.ok(String(body.query || '').trimStart().startsWith('query'), 'GraphQL : query seulement, mutation interdite')
    }
  }
  assert.equal(statSync(stateFile).mtimeMs, before,
    'Promesse de lecture seule : le scan des dépôts sans veille de watch_doctor ne doit pas écrire le fichier d’état')
})

test('Scan des dépôts sans veille : sauté quand un repo est précisé (le dépannage d’un seul dépôt ne devrait pas payer le coût d’un scan de tout le compte)', async () => {
  await mod.__test.writeState({
    ...mod.__test.readState(),
    watchers: {
      'acme/one#session-repo-scan': {
        id: 'acme/one#session-repo-scan',
        repo: 'acme/one',
        provider: 'github',
        kind: 'issue',
        sessionId: 'session-repo-scan',
        intervalSec: 60,
        enabled: false,
      },
    },
  })
  const calls = []
  await withExec(stubExec({ calls, list: [{ repo: 'acme/one' }], counts: [] }), async () => {
    const json = parseDoctor(await doctor.execute({ repo: 'acme/one', format: 'json' }))
    assert.equal(json.repoScan, null, 'Quand un repo est précisé, cette section ne sort pas')
  })
  assert.equal(calls.length, 0, 'Quand un repo est précisé, aucune requête API ne devrait partir :' + JSON.stringify(calls))
})

test('Scan des dépôts sans veille : les résultats sont bornés, les suivants sont résumés en « N autres »', async () => {
  await mod.__test.writeState({ ...mod.__test.readState(), watchers: {} })
  const list = []
  const counts = []
  for (let i = 0; i < 12; i += 1) {
    const repo = 'acme/open-' + i
    list.push({ repo })
    counts.push({ repo, issues: [{ number: i + 1, author: 'outsider-' + i }] })
  }
  await withExec(stubExec({ list, counts }), async () => {
    const text = String(await doctor.execute({}))
    const json = parseDoctor(await doctor.execute({ format: 'json' }))
    assert.equal(json.repoScan.external.length, 12, 'Le JSON donne le complet (le consommateur décide lui-même comment l’afficher)')
    assert.match(text, /contributions externes : 12\./)
    assert.match(text, /Autres dépôts contenant des contributions externes : 2/, 'Le texte ne liste que 10, le reste est résumé')
    assert.equal((text.match(/watch_start repo=/g) || []).length, 10, 'Donne au plus 10 commandes copiables')
  })
})

test('Scan des dépôts sans veille : pour les dépôts suivis uniquement en PR, signale que les issues restent sans surveillance', async () => {
  await mod.__test.writeState({
    ...mod.__test.readState(),
    watchers: {
      'pr:acme/half#session-repo-scan': {
        id: 'pr:acme/half#session-repo-scan',
        repo: 'acme/half',
        provider: 'github',
        kind: 'pr',
        sessionId: 'session-repo-scan',
        intervalSec: 60,
        enabled: false,
      },
    },
  })
  await withExec(stubExec({
    list: [{ repo: 'acme/half' }],
    counts: [{ repo: 'acme/half', issues: [{ number: 5, author: 'outsider' }], prs: [{ number: 6, author: 'outsider' }] }],
  }), async () => {
    const json = parseDoctor(await doctor.execute({ format: 'json' }))
    assert.deepEqual(json.repoScan.partial.map((row) => row.repo), ['acme/half'])
    assert.equal(json.repoScan.partial[0].issues, 1)
    const text = String(await doctor.execute({}))
    assert.match(text, /Seules les PR sont suivies dans acme\/half/)
  })
})
