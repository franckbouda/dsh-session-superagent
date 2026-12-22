import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CapabilityError,
  defineProvider,
  requireCapability,
  issueCursor,
  createGithubProvider,
  createGiteeProvider,
  createGitlabProvider,
  runProviderConformance,
} from '../lib/rooms/data-provider.js'

const sample = { number: 7, title: 'demo', state: 'open', labels: [], assignees: [] }

function minimalProvider() {
  return defineProvider({
    name: 'fake',
    list: async () => ({ ok: true, items: [sample] }),
    keyOf: (item) => `issue:${item.number}`,
    cursorOf: (item) => `v:${item.title}`,
    compareCursor: (left, right) => left === right,
  })
}

test('Fournisseur de données : les connecteurs obligatoires sont tous requis ; une méthode vide ne peut pas les remplacer', () => {
  assert.throws(() => defineProvider({ name: 'bad', cursorOf: () => 'x', compareCursor: () => true }), /list/)
  assert.throws(() => defineProvider({
    name: 'bad', capabilities: ['issues', 'comments'], list: async () => {},
    keyOf: () => 'k', cursorOf: () => 'x', compareCursor: () => true,
  }), /listComments/)
})

test('Fournisseur de données : le provider minimal en lecture seule n’exige que ses quatre connecteurs obligatoires', async () => {
  const provider = minimalProvider()
  assert.deepEqual(provider.capabilities(), ['issues'])
  assert.equal(provider.listComments, undefined)
  assert.equal(provider.acknowledge, undefined)
  assert.deepEqual((await provider.list({ repo: 'o/r' })).items, [sample])
})

test('Fournisseur de données : demander une capacité non déclarée doit lever une erreur explicite, jamais se dégrader en silence', () => {
  const provider = minimalProvider()
  assert.throws(() => requireCapability(provider, 'comments'), (error) => {
    assert.ok(error instanceof CapabilityError)
    assert.equal(error.capability, 'comments')
    return true
  })
})

test('Fournisseur de données : le cursor sémantique est stable, exclut l’étiquette d’acquittement et change quand le contenu change vraiment', () => {
  const base = {
    ...sample, body: 'body', user: { login: 'a' }, assignees: [{ login: 'z' }],
    labels: [{ name: 'bug' }, { name: 'SuperAgent:traité' }], comments: 1,
  }
  const reordered = { ...base, labels: [{ name: 'SuperAgent:traité' }, { name: 'bug' }] }
  assert.equal(issueCursor(base, { ackLabel: 'SuperAgent:traité' }), issueCursor(reordered, { ackLabel: 'SuperAgent:traité' }))
  assert.notEqual(issueCursor(base), issueCursor({ ...base, title: 'changed' }))
  assert.notEqual(issueCursor(base), issueCursor({ ...base, comments: 2 }))
  assert.notEqual(issueCursor(base), issueCursor({ ...base, body: 'edited' }))
})

test('Fournisseur de données : le cursor ne couvre ni « l’édition du corps d’un commentaire » ni « la collision de comptage » — un angle mort connu fixé comme fait (PR #85)', () => {
  // Ceci n’est pas un « comportement attendu », mais un verrouillage factuel d’une limite connue : la section
  // « formulation précise » du CHANGELOG 2.0.6 indique que « le cursor ne couvre pas l’édition du corps des commentaires » ;
  // si quelqu’un un jour inclus les corps de commentaires dans issueCursor, ce test passera au rouge — il faudra alors
  // mettre le CHANGELOG à jour en même temps, plutôt que laisser la documentation se fausser en silence.
  const base = { ...sample, body: 'body', user: { login: 'a' }, comments: 3 }
  // ① Le corps d’un commentaire est édité (comptage inchangé) ⇒ cursor identique octet par octet (donc « même cursor = traité » ne veut pas dire « contenu inchangé »)
  assert.equal(issueCursor(base), issueCursor({ ...base, comments: 3, commentBodies: ['un texte entièrement différent'] }),
    'Le corps des commentaires n’est pas dans la sémantique : à comptage inchangé, le cursor doit être identique (limite connue, voir CHANGELOG 2.0.6)')
  // ② Collision de comptage : supprimer 1 commentaire puis en ajouter 1 nouveau, le comptage revient à 3 ⇒ même empreinte qu’au moment de l’acquittement ⇒ le nouveau commentaire sera jugé « traité »
  const acked = { ...base, comments: 3 }
  const afterDelete = { ...base, comments: 2 }
  const afterNewComment = { ...base, comments: 3 }
  assert.notEqual(issueCursor(acked), issueCursor(afterDelete), 'Un changement de comptage modifie l’empreinte (la suppression d’un commentaire est détectable)')
  assert.equal(issueCursor(acked), issueCursor(afterNewComment),
    '★ Collision de comptage : à 3 → 2 → 3, l’empreinte revient à sa valeur d’origine, le nouveau commentaire est impossible à identifier (angle mort connu ; le résoudre de fond exigerait d’inclure l’ensemble des id de commentaires dans la sémantique)')
  // ③ Le titre est modifié puis restauré — l’empreinte revient aussi à sa valeur d’origine
  assert.equal(issueCursor(base), issueCursor({ ...base, title: String(base.title || '') }),
    'Le titre revient à sa valeur d’origine ⇒ l’empreinte revient à sa valeur d’origine (A→B→A passe en silence)')
})

test('Fournisseur de données : la liste GitHub réutilise --include/ETag, analyse le corps en CRLF et signale la troncature', async () => {
  const calls = []
  const body = JSON.stringify([sample])
  const provider = createGithubProvider({
    run: async (file, args) => {
      calls.push({ file, args })
      return { code: 0, stdout: `HTTP/2 200\r\netag: "v2"\r\n\r\n${body}`, stderr: '' }
    },
  })
  const out = await provider.list({ repo: 'o/r', etag: '"v1"', perPage: 20 })
  assert.equal(out.ok, true)
  assert.equal(out.etag, '"v2"')
  assert.deepEqual(out.items, [sample])
  assert.equal(out.truncated, false)
  assert.deepEqual(calls[0].args.slice(0, 2), ['api', '--include'])
  assert.deepEqual(calls[0].args.slice(-2), ['-H', 'If-None-Match: "v1"'])
  const checks = await runProviderConformance(provider)
  assert.equal(checks.every((check) => check.ok), true)
})

test('Fournisseur de données : les erreurs GitHub masquent les secrets et signalent les réponses invalides en français', async () => {
  const token = 'ghp_12345678901234567890'
  const provider = createGithubProvider({
    run: async () => ({ code: 1, stdout: '', stderr: `Authorization: token ${token}` }),
  })
  const out = await provider.list({ repo: 'o/r' })
  assert.equal(out.ok, false)
  assert.equal(out.error.includes(token), false)
  assert.doesNotMatch(out.error, /Authorization|token/)
  assert.match(out.error, /GitHub/)

  const invalid = createGithubProvider({ run: async () => ({ code: 0, stdout: '{' }) })
  assert.equal((await invalid.list({ repo: 'o/r' })).error, 'La réponse ne contient pas de JSON valide.')
  const readback = await invalid.acknowledge({ repo: 'o/r', number: 1, readOnly: true })
  assert.deepEqual(readback, {
    ok: false, stage: 'readback', error: 'La relecture du ticket après acquittement a renvoyé un JSON invalide.',
  })
  const malformed = createGithubProvider({ run: async () => ({ code: 0, stdout: '{}' }) })
  assert.equal((await malformed.list({ repo: 'o/r' })).error, 'La réponse de GitHub doit être un tableau JSON.')
})

test('Fournisseur de données : la liste Gitee réutilise la normalisation existante et préserve les numéros d’issue en chaîne', async () => {
  const provider = createGiteeProvider({
    token: '',
    fetchImpl: async (url) => ({
      ok: true, status: 200,
      text: async () => url.includes('/issues?')
        ? JSON.stringify([{ number: 'IKSQJH', title: 'g', body: 'body-g', state: 'open', updated_at: '2026-01-01' }])
        : JSON.stringify([]),
    }),
  })
  const out = await provider.list({ repo: 'o/r', perPage: 20 })
  assert.equal(out.ok, true)
  assert.equal(out.items[0].number, 'IKSQJH')
  assert.equal(out.items[0].state, 'open')
  assert.equal(out.items[0].body, 'body-g', 'La normalisation Gitee ne doit pas perdre la sémantique du corps')
  assert.equal(out.truncated, false)
  const checks = await runProviderConformance(provider)
  assert.equal(checks.every((check) => check.ok), true)
})

test('Fournisseur de données : l’acquittement facultatif Gitee utilise un corps de labels en tableau nu', async () => {
  const writes = []
  const provider = createGiteeProvider({
    token: 'secret', acknowledge: undefined,
    fetchImpl: async (url, init) => {
      writes.push({ url, init })
      if (init.method === 'GET') return { ok: true, status: 200, text: async () => '[]' }
      return { ok: true, status: 200, text: async () => '{}' }
    },
  })
  assert.deepEqual(provider.capabilities(), ['issues', 'comments', 'ack'])
  const out = await provider.acknowledge({ repo: 'o/r', number: 'IKSQJH', label: 'SuperAgent-traite', note: 'done' })
  assert.equal(out.ok, true)
  const addLabel = writes.find((call) => call.url.endsWith('/issues/IKSQJH/labels'))
  assert.equal(addLabel.init.body, '["SuperAgent-traite"]')
})

test('Fournisseur de données : l’acquittement facultatif GitLab utilise un corps de labels objet et n’accepte que les issues (les MR relèvent de l’issue #9)', async () => {
  const writes = []
  const provider = createGitlabProvider({
    token: 'secret',
    fetchImpl: async (url, init) => {
      writes.push({ url, init })
      const method = init && init.method
      if (method === 'GET') {
        if (String(url).includes('/labels?')) return { ok: true, status: 200, text: async () => '[{"name":"SuperAgent:traité"}]' }
        if (/\/issues\/\d+$/.test(String(url))) {
          return { ok: true, status: 200, text: async () => JSON.stringify({
            iid: 7, title: 't', description: 'd', state: 'opened',
            labels: [{ name: 'SuperAgent:traité' }], author: { username: 'u' },
            user_notes_count: 1, updated_at: '2026-12-07T00:00:00Z',
            web_url: 'https://gitlab.com/o/r/-/issues/7',
          }) }
        }
        return { ok: true, status: 200, text: async () => '[]' }
      }
      return { ok: true, status: 200, text: async () => '{}' }
    },
  })
  assert.deepEqual(provider.capabilities(), ['issues', 'comments', 'ack'])
  const out = await provider.acknowledge({ repo: 'o/r', number: 7, label: 'SuperAgent:traité', note: 'done' })
  assert.equal(out.ok, true)
  assert.equal(out.labelCreated, false)
  // #26 : le connecteur GitLab labelise via PUT /issues/:iid + add_labels (la route
  // POST …/labels n'existe pas côté GitLab ; la clé `labels` remplacerait les étiquettes).
  const addLabel = writes.find((call) => call.url.endsWith('/issues/7') && call.init && call.init.method === 'PUT')
  assert.equal(addLabel.init.body, '{"add_labels":"SuperAgent:traité"}')
  const note = writes.find((call) => call.url.endsWith('/issues/7/notes'))
  assert.equal(note.init.body, '{"body":"done"}')
  // En sens inverse : l’écriture sur une MR est refusée explicitement, aucune requête n’est émise
  const before = writes.length
  const prOut = await provider.acknowledge({ repo: 'o/r', number: 7, label: 'x', kind: 'pull' })
  assert.equal(prOut.ok, false)
  assert.equal(writes.length, before)
})

test('Fournisseur de données : la capacité comments n’est déclarée qu’une fois le connecteur de commentaires optionnel branché', () => {
  const without = createGithubProvider({ run: async () => ({ code: 0, stdout: 'HTTP/2 200\n\n[]' }) })
  assert.equal(without.capabilities().includes('comments'), false)
  const withComments = createGithubProvider({
    run: async () => ({ code: 0, stdout: 'HTTP/2 200\n\n[]' }),
    listComments: async () => ({ ok: true, at: null }),
  })
  assert.equal(withComments.capabilities().includes('comments'), true)
})

test('Fournisseur de données : la même suite de cohérence couvre fake/GitHub/Gitee/GitLab', async () => {
  const providers = [
    minimalProvider(),
    createGithubProvider({ run: async () => ({ code: 0, stdout: 'HTTP/2 200\n\n[]' }) }),
    createGiteeProvider({ fetchImpl: async () => ({ ok: true, status: 200, text: async () => '[]' }) }),
    createGitlabProvider({ fetchImpl: async () => ({ ok: true, status: 200, text: async () => '[]' }) }),
  ]
  for (const provider of providers) {
    const checks = await runProviderConformance(provider)
    assert.ok(checks.length >= 5)
    assert.equal(checks.every((check) => check.ok), true, provider.name)
  }
})

test('GitLab masque le corps des erreurs HTTP et Gitee conserve le diagnostic historique', async () => {
  for (const createProvider of [createGitlabProvider, createGiteeProvider]) {
    const calls = []
    const remoteDetail = 'Autorisation refusée — number is required'
    const fetchImpl = async (_url, init) => {
      calls.push(init.method)
      return new Response(remoteDetail, { status: 403 })
    }
    const provider = createProvider({ locale: 'fr-CA', fetchImpl })
    const ctx = { repo: 'g/r', number: 17, label: 'suivi' }
    const missing = await provider.acknowledge({ ...ctx, label: '' })
    assert.deepEqual(missing, { ok: false, stage: 'ensure-label', error: 'Indiquez le nom de l’étiquette.' })
    const failed = await provider.acknowledge(ctx)
    assert.equal(failed.reason, 'list-failed')
    assert.equal(failed.status, 403)
    if (createProvider === createGitlabProvider) {
      assert.equal(failed.code, 'auth-forbidden')
      assert.match(failed.error, /gitlab\.com \(HTTP 403\)/)
      assert.doesNotMatch(failed.error, /number is required/)
    } else {
      assert.equal(failed.error, 'Lecture des étiquettes existantes impossible (HTTP 403) : ' + remoteDetail)
    }
    assert.deepEqual(calls, ['GET'])
    const legacy = await createProvider({ fetchImpl }).acknowledge({ ...ctx, label: '' })
    assert.equal(legacy.error, 'Indiquez le nom de l’étiquette.')
  }
})

test('GitHub · la liste ne renvoie ni le corps invalide ni les détails d’une erreur de transport', async () => {
  for (const [code, status, body] of [[1, 403, 'PriveTemoin'], [0, 200, 'PriveTemoin'], [0, 200, '{"message":"PriveTemoin"}']]) {
    const provider = createGithubProvider({ run: async () => ({
      code, stdout: 'HTTP/2 ' + status + '\r\nX-Detail: PriveTemoin\r\n\r\n' + body, stderr: 'gh: PriveTemoin',
    }) })
    const failure = await provider.list({ repo: 'o/r' })
    assert.equal(failure.ok, false)
    assert.equal(failure.status, status)
    assert.doesNotMatch(JSON.stringify(failure), /PriveTemoin/)
    if (code) assert.match(failure.error, /HTTP 403/)
  }
})

test('GitHub · chaque étape de l’acquittement conserve sa phase et masque les sorties de gh', async () => {
  const steps = ['ensure-label', 'label', 'comment', 'readback']
  for (const [position, stage] of steps.entries()) {
    let calls = 0
    const provider = createGithubProvider({ run: async () => calls++ === position
      ? { code: 1, stderr: 'gh: PriveTemoin (HTTP 403)', stdout: 'PriveTemoin' }
      : { code: 0, stdout: '{}' } })
    const result = await provider.acknowledge({ repo: 'o/r', number: 7, label: 'lu', note: 'accord' })
    assert.equal(result.ok, false)
    assert.equal(result.stage, stage)
    assert.equal(calls, position + 1)
    assert.match(result.error, /HTTP 403/)
    assert.doesNotMatch(JSON.stringify(result), /PriveTemoin/)
  }
})

test('GitHub · un refus local de cible ou de compte reste explicite avant tout envoi', async () => {
  for (const mode of ['compte', 'cible', 'archivé']) {
    let calls = 0
    const provider = createGithubProvider({ run: async () => {
      calls++
      return { code: 0, stdout: JSON.stringify({ id: 8, full_name: 'o/r', archived: mode === 'archivé', disabled: false }) }
    } })
    const result = await provider.acknowledge({
      repo: 'o/r', projectId: 8, number: 7, label: 'lu',
      isCurrent: () => mode !== 'cible' || calls === 0,
      verifyAccount: async () => mode === 'compte' ? 'Le compte GitHub a changé.' : null,
    })
    assert.equal(result.ok, false)
    assert.equal(calls, 1)
    assert.match(result.error, { compte: /compte GitHub/, cible: /cible/, archivé: /archivé/ }[mode])
  }
})

test('GitHub · un refus HTTP 422 du contrôle de projet interrompt la procédure avant la création du libellé', async () => {
  const calls = []
  const provider = createGithubProvider({ run: async (_cmd, args) => {
    calls.push(args)
    return { code: 1, stderr: 'gh: PriveTemoin (HTTP 422)', stdout: 'PriveTemoin' }
  } })
  const failed = await provider.acknowledge({ repo: 'o/r', projectId: 8, number: 7, label: 'lu' })
  assert.equal(failed.ok, false)
  assert.equal(failed.stage, 'ensure-label')
  assert.match(failed.error, /HTTP 422/)
  assert.doesNotMatch(JSON.stringify(failed), /PriveTemoin/)
  assert.equal(calls.length, 1)
  assert.ok(calls[0].includes('repos/o/r'))
  assert.ok(!calls[0].includes('POST'))
})

test('GitHub · un libellé déjà présent laisse aboutir l’acquittement et la relecture du ticket', async () => {
  const calls = []
  const provider = createGithubProvider({ run: async (_cmd, args) => {
    const route = args.find(arg => arg.startsWith('repos/'))
    calls.push(route)
    if (route === 'repos/o/r/labels') return { code: 1, stderr: 'gh: already exists (HTTP 422)' }
    return { code: 0, stdout: JSON.stringify(sample) }
  } })
  const result = await provider.acknowledge({ repo: 'o/r', number: 7, label: 'lu' })
  assert.deepEqual(result, { ok: true, cursor: issueCursor(sample, { ackLabel: 'lu' }) })
  assert.deepEqual(calls, ['repos/o/r/labels', 'repos/o/r/issues/7/labels', 'repos/o/r/issues/7'])
})

for (const comments of [4, 5]) {
  test('GitHub · acquittement de trois commentaires suivi de ' + (comments === 4 ? 'la seule note de la session' : 'deux notes concurrentes'), async () => {
    const initial = { ...sample, comments: 3 }
    const current = { ...sample, comments, labels: [...(sample.labels || []), { name: 'lu' }] }
    const provider = createGithubProvider({ run: async () => ({ code: 0, stdout: JSON.stringify(current) }) })
    const cursor = item => issueCursor(item, { ackLabel: 'lu' })
    const ackWindow = { source: cursor(initial), comment: true }
    const result = await provider.acknowledge({ repo: 'o/r', number: 7, label: 'lu', note: 'Pris en charge', ackWindow })
    assert.equal(result.ok, true)
    assert.equal(result.cursor, comments === 4 ? cursor(current) : cursor(initial))
  })
}

test('GitLab refuse les commandes rapides avant toute écriture, même avec le marqueur de livraison', async () => {
  let calls = 0
  const provider = createGitlabProvider({ fetchImpl: async () => { calls++; return Response.json({}) } })
  const note = 'Compte rendu\n /close\n\n<!-- dsh-outbox:message -->'
  const result = await provider.acknowledge({ repo: 'o/r', number: 7, projectId: 11, label: 'lu', note })
  assert.equal(result.ok, false)
  assert.equal(result.stage, 'comment')
  assert.match(result.error, /commentaire GitLab/i)
  assert.equal(calls, 0)
})

for (const readOnly of [true, false]) {
  test('GitLab contrôle l’identité du ticket relu ' + (readOnly ? 'à la reprise' : 'après écriture'), async () => {
    const target = { iid: 7, project_id: 11, id: 700, title: 'Ticket', labels: ['lu'] }
    for (const item of [{}, null, { ...target, iid: 8 }, { ...target, project_id: 12 },
      { ...target, project_id: undefined }, target]) {
      const provider = createGitlabProvider({ fetchImpl: async url => {
        if (url.endsWith('/projects/o%2Fr')) return Response.json({ id: 11, path_with_namespace: 'o/r', archived: false })
        if (url.includes('/labels')) return Response.json([{ name: 'lu' }])
        assert.ok(url.endsWith('/projects/11/issues/7'))
        return Response.json(item)
      } })
      const result = await provider.acknowledge({ repo: 'o/r', number: '7', projectId: 11, label: 'lu', readOnly })
      assert.equal(result.ok, item === target, JSON.stringify(result))
      if (item === target) assert.ok(result.cursor)
      else {
        assert.equal(result.stage, 'readback')
        assert.equal(result.cursor, undefined)
      }
    }
  })
  test('GitHub contrôle l’identité du ticket relu ' + (readOnly ? 'à la reprise' : 'après écriture'), async () => {
    const target = { number: 7, id: 700, repository_url: 'https://api.github.com/repos/O/r', labels: [{ name: 'lu' }] }
    for (const item of [{}, null, { ...target, number: 8 }, { ...target, repository_url: 'https://api.github.com/repos/autre/r' },
      { ...target, repository: { id: 12 } }, target]) {
      const provider = createGithubProvider({ run: async (_file, args) => ({ code: 0, stdout: JSON.stringify(
        args.includes('--jq') ? { id: 11, full_name: 'o/r', archived: false, disabled: false } : item) }) })
      // Pour les veilles anciennes, le serveur ancre le premier identifiant lu.
      for (const identité of [{ projectId: 11 }, { isCurrent: id => id == null || id === 11 }]) {
        const result = await provider.acknowledge({ repo: 'o/r', number: '7', ...identité, label: 'lu', readOnly })
        assert.equal(result.ok, item === target, JSON.stringify(result))
        if (item === target) assert.ok(result.cursor)
        else {
          assert.equal(result.stage, 'readback')
          assert.equal(result.cursor, undefined)
        }
      }
    }
  })
}
