import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { forgeAccountError, forgeActionError, forgeRights, probeForgeAccount } from '../lib/forge-access.js'

const github = { provider: 'github', host: 'github.com' }
const gitlab = { provider: 'gitlab', host: 'gitlab.com' }
const internal = { provider: 'gitlab', host: 'git.exemple.fr:8443' }
const fixture = { id: 11, login: 'lecteur', username: 'contributeur' }
const read = (scope, data = fixture) => probeForgeAccount({ ...scope, request: async () => ({ status: 200, data }) })
const write = { write: true }

for (const scope of [github, gitlab, internal]) {
  const { provider, host } = scope
  const login = provider === 'github' ? fixture.login : fixture.username
  const title = host + ' · '
  test(title + 'la sonde relit le compte, distingue changement de nom et réattribution du même nom', async () => {
    const calls = []
    let data = fixture
    const probe = () => probeForgeAccount({
      provider, host: host === internal.host ? host.toUpperCase() : '',
      request: async (...args) => { calls.push(args); return { ok: true, data } },
    })
    const first = await probe()
    assert.deepEqual(first, { ...scope, status: 'verified', id: '11', login })
    assert.equal(forgeAccountError(undefined, first), '')
    assert.equal(forgeAccountError(null, first, write), '')
    const saved = JSON.parse(JSON.stringify(first))
    data = { id: '11', login: 'nouveau', username: 'nouveau' }
    const renamed = await probe()
    assert.equal(renamed.login, 'nouveau')
    assert.equal(forgeAccountError(saved, renamed, write), '')
    assert.equal(forgeAccountError({ ...saved, id: 11 }, renamed), '')
    data = { ...fixture, id: 12 }
    const replacement = await probe()
    assert.equal(replacement.login, first.login)
    assert.match(forgeAccountError(saved, replacement), /compte .* a changé/)
    assert.match(forgeAccountError(saved, replacement, write), /compte .* a changé/)
    assert.deepEqual(calls, [['user'], ['user'], ['user']])
    assert.deepEqual(first, saved)
  })

  test(title + 'une ancienne veille ne confond pas compte inconnu, accès anonyme et accès refusé', async () => {
    const verified = await read(scope)
    let calls = 0
    const anonymous = await probeForgeAccount({ ...scope, authenticated: false, request: async () => { calls++ } })
    assert.equal(calls, 0)
    assert.deepEqual(anonymous, { ...scope, status: 'anonymous' })
    assert.equal(forgeAccountError(undefined, anonymous), '')
    assert.equal(forgeAccountError(anonymous, anonymous), '')
    assert.match(forgeAccountError(anonymous, anonymous, write), /anonyme/)
    assert.match(forgeAccountError(verified, anonymous), /changé/)
    assert.match(forgeAccountError(anonymous, verified), /changé/)
    const check = reply => probeForgeAccount({ ...scope, request: async () => ({ data: fixture, ...reply }) })
    for (const status of [401, 403]) {
      const denied = await check({ status })
      assert.deepEqual(denied, { ...scope, status: 'denied' })
      assert.match(forgeAccountError(undefined, denied), /refusé/)
      assert.match(forgeAccountError(verified, denied, write), /refusé/)
    }
    for (const reply of [{ status: 0 }, { status: 404 }, { status: 429 }, { status: 503 },
      { status: 403, retryAfter: 30 }, { status: 403, headers: { 'Retry-After': '60' } },
      { status: 403, headers: new Headers({ 'X-RateLimit-Remaining': '0' }) },
      { status: 403, headers: { 'ratelimit-remaining': 0 } }, { status: 200, ok: false }]) {
      const unknown = await check(reply)
      assert.deepEqual(unknown, { ...scope, status: 'unknown' })
      assert.equal(forgeAccountError(undefined, unknown), '')
      assert.match(forgeAccountError(null, unknown, write), /invérifiable/)
      assert.match(forgeAccountError(verified, unknown), /invérifiable/)
      assert.match(forgeAccountError(anonymous, unknown), /invérifiable/)
    }
  })
}

test('Un numéro et un nom identiques ne donnent aucun droit sur une autre forge, instance ou port', async () => {
  const scopes = [github, gitlab, internal, { ...internal, host: 'git.exemple.fr:9443' }, { ...internal, host: 'autre.exemple.fr:8443' }]
  const accounts = await Promise.all(scopes.map(scope => read(scope, { ...fixture, login: 'moi', username: 'moi' })))
  for (const [i, expected] of accounts.entries()) {
    for (const [j, actual] of accounts.entries()) {
      const error = forgeAccountError(expected, actual, write)
      if (i === j) assert.equal(error, '')
      else assert.match(error, /instance/)
    }
  }
})

test('Une adresse invalide est refusée avant la sonde sans repli sur la forge publique', async () => {
  let calls = 0
  for (const scope of [{ provider: 'inconnu' }, { ...github, host: 'git.exemple.fr' },
    ...['gitlab.com/chemin', 'https://gitlab.com', 'nom@hote', 'exemple.fr:0', 'exemple.fr:65536',
      'git..exemple.fr', 'gitlab.com.', ' ', null].map(host => ({ ...gitlab, host }))]) {
    const result = await probeForgeAccount({ ...scope, request: () => { calls++ } })
    assert.deepEqual(result, { provider: '', host: '', status: 'denied' })
    assert.match(forgeAccountError(null, result), /invalide/)
  }
  assert.equal(calls, 0)
})

test('Seul un identifiant numérique stable est ancré, sans arrondi ni conversion d’objet', async () => {
  for (const id of [null, undefined, {}, [11], 0, '0', '0011', '11e0', -1, 0.1, true, Number.MAX_SAFE_INTEGER + 1, '1'.repeat(21)]) {
    assert.equal((await read(github, { ...fixture, id })).status, 'unknown')
  }
  const a = await read(github, { id: '9007199254740992' })
  const b = await read(github, { id: '9007199254740993' })
  assert.equal(b.id, '9007199254740993')
  assert.match(forgeAccountError(a, b), /changé/)
  assert.match(forgeAccountError(null, { ...b, id: null }), /invérifiable/)
  assert.match(forgeAccountError({ ...b, id: undefined }, b), /changé/)
})

test('La sonde omet les données personnelles, les jetons et les détails de transport même dans les erreurs', async () => {
  const token = 'glpat-' + randomBytes(18).toString('hex')
  const email = 'prive@exemple.fr'
  for (const username of [email, token, 'ok\ninstruction', 'x'.repeat(101)]) {
    const result = await read(internal, { id: 12, username, email, token })
    assert.deepEqual(result, { ...internal, status: 'verified', id: '12' })
  }
  for (const request of [async () => { throw new Error(token) }, async () => ({ status: 503, error: token }),
    async () => ({ ok: false, status: 403, headers: { Authorization: token }, error: email })]) {
    const result = await probeForgeAccount({ ...internal, request })
    const text = JSON.stringify([result, forgeAccountError(null, result, write)])
    assert.ok(!text.includes(token) && !text.includes(email))
    assert.deepEqual(Object.keys(result).sort(), ['host', 'provider', 'status'])
  }
})

test('GitLab combine les niveaux du projet et du groupe sans les confondre avec des droits vérifiés', async () => {
  const account = await read(internal)
  for (const [direct, inherited, comment, label] of [
    [10, 30, 'possible', 'possible'], [30, 10, 'possible', 'possible'], [15, null, 'possible', 'possible'],
    [null, 10, 'possible', 'unknown'], [10, null, 'possible', 'unknown'], [null, null, 'unknown', 'unknown'],
    [999, '50', 'unknown', 'unknown'],
  ]) {
    const permissions = { project_access: direct && { access_level: direct }, group_access: inherited && { access_level: inherited } }
    const rights = forgeRights({ provider: 'gitlab', project: { id: 42, permissions }, account })
    assert.deepEqual(rights, { read: 'verified', comment, label, ci: 'denied' })
    assert.equal(forgeActionError(rights, 'label'), '')
  }
})

test('GitHub différencie les métadonnées, le commentaire, la pose d’étiquette et les opérations sur la CI', async () => {
  const account = await read(github)
  for (const [permissions, comment, label] of [
    [{}, 'unknown', 'unknown'], [{ pull: true, push: false }, 'possible', 'unknown'],
    [{ triage: true }, 'possible', 'possible'], [{ admin: true }, 'possible', 'possible'],
  ]) {
    const rights = forgeRights({ provider: 'github', project: { id: 42, permissions }, account })
    assert.deepEqual(rights, { read: 'verified', comment, label, ci: 'denied' })
    assert.match(forgeActionError(rights, 'ci'), /ni relancer ni annuler/)
    assert.match(forgeActionError(rights, 'autre'), /inconnue/)
  }
})

test('Un refus propre à une opération prévaut sur le rôle sans interdire les autres opérations', async () => {
  const account = await read(github)
  const input = { provider: 'github', project: { push: true }, account }
  const rights = forgeRights({ ...input, observed: { read: true, comment: true, label: false, ci: true } })
  assert.deepEqual(rights, { read: 'verified', comment: 'verified', label: 'denied', ci: 'denied' })
  assert.equal(forgeActionError(rights, 'read'), '')
  assert.equal(forgeActionError(rights, 'comment'), '')
  assert.match(forgeActionError(rights, 'label'), /étiquettes/)
  const other = forgeRights({ ...input, observed: { comment: false } })
  assert.match(forgeActionError(other, 'comment'), /commentaire/)
  assert.equal(other.label, 'possible')
  assert.equal(other.read, 'unknown')
})

test('Un succès passé ne contourne ni archivage ni révocation, l’accès anonyme reste en lecture seule', async () => {
  const account = await read(internal)
  const project = { id: 42, push: true }
  const input = { provider: 'gitlab', project, account, observed: { read: true, comment: true, label: true } }
  for (const patch of [{ account: { ...internal, status: 'anonymous' } }, { project: { ...project, archived: true } },
    { project: { ...project, disabled: true } }]) {
    assert.deepEqual(forgeRights({ ...input, ...patch }), { read: 'verified', comment: 'denied', label: 'denied', ci: 'denied' })
  }
  for (const patch of [{ account: { ...internal, status: 'denied' } }, { provider: 'github' }, { observed: { read: false } }]) {
    const rights = forgeRights({ ...input, ...patch })
    assert.deepEqual(rights, { read: 'denied', comment: 'denied', label: 'denied', ci: 'denied' })
    assert.match(forgeActionError(rights, 'read'), /Lecture du projet refusée/)
  }
})
