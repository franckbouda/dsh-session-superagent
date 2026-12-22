import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { repositoryRule, repositoryStatus } from '../lib/repository-rules.js'
import { normalizeRepositoryHook } from '../lib/repository-events.js'

process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-connexion-')
process.env.DSH_HOME = tempDir('suivi-connexion-hote-')
delete process.env.GH_TOKEN
delete process.env.GITHUB_TOKEN
process.env.DSH_SUPERAGENT_NO_POLL = '1'
const { __test } = await import('../lib/index.js')
const brand = { locale: 'fr', gitlabHosts: ['git.exemple.fr'] }
const original = { id: 1, number: 1, iid: 1, title: 'Alerte initiale' }
const other = { id: 2, number: 2, iid: 2, title: 'Contenu du second compte' }

async function pendingAlert(provider) {
  process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-connexion-')
  process.env.GH_CONFIG_DIR = tempDir('suivi-connexion-gh-')
  assertTempStateDir('suivi-connexion')
  const gl = provider === 'gitlab'
  const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const id = gl ? 'repo:gitlab:git.exemple.fr/demo/app#suivi' : 'repo:demo/app#suivi'
  const watcher = {
    id, kind: 'repository', provider, repo: 'demo/app', projectId: 12, sessionId: 'suivi',
    ...(gl ? { host: brand.gitlabHosts[0] } : {}),
    enabled: true, batchLimit: 5, createdAt: new Date().toISOString(),
    repositoryRule: repositoryRule({ families: ['issues'], delivery: 'notify' }),
  }
  assert.equal(__test.writeState({ watchers: { [id]: watcher } }).writeError, undefined)
  const live = () => __test.readState().watchers[id]
  const messages = []
  const agent = { id: 'suivi', status: 'running', followup: message => messages.push(message.content[0].text) }

  async function poll({ project = 12, name = 'demo/app', status = 200, issues = [original], rotateAt, collect, onIssues } = {}) {
    let account = 35
    const reads = []
    let resumes = 0
    const ctx = {
      agents: { get: sid => sid === agent.id && rotateAt !== 'resume' ? agent : undefined },
      sessionPersistence: { stat: async sid => ({ header: { id: sid } }) },
      sessionController: { resolveAgent: async () => {
        resumes++
        if (rotateAt === 'resume') account = 88
        return { agent }
      } },
    }
    await __test.pollRepository(ctx, live(), 60000, brand, {
      collect,
      ...(rotateAt && { connectionCurrent: () => account === 35 }),
      accountRequest: async path => {
        reads.push(path)
        return { status: 200, data: { id: account, login: 'membre', username: 'membre' } }
      },
      request: async path => {
        reads.push(path)
        if (path === root) {
          if (status !== 200) return { status }
          return { status, data: { id: project, [gl ? 'path_with_namespace' : 'full_name']: name } }
        }
        if (!path.startsWith(root + '/issues?')) throw new Error('Lecture inattendue ' + path)
        if (rotateAt === 'issues') account = 88
        onIssues?.()
        return issues === null ? { status: 503 } : { status: 200, data: issues }
      },
    })
    assert.ok(reads.length <= 12, 'Le budget de lecture inclut la vérification du compte.')
    return { reads, resumes }
  }

  await poll({ issues: [] })
  await poll()
  const before = live().repositoryJournal
  assert.deepEqual(before.pending.map(row => row.title), [original.title])
  assert.equal(live().forgeAccount.id, '35')
  assert.equal(messages.length, 0)
  agent.status = 'idle'

  async function checkRecovery() {
    await poll()
    await poll()
    assert.equal(messages.length, 1)
    assert.match(messages[0], /Alerte initiale/)
    const journal = live().repositoryJournal
    assert.deepEqual(journal.pending, [])
    assert.deepEqual(journal.receipts.map(row => row.ids), [before.pending.map(row => row.id)])
  }

  function checkPending() {
    const { forgeAccount, repositoryJournal: journal } = live()
    assert.equal(messages.length, 0, 'aucune remise avant confirmation de la cible et de la connexion')
    assert.equal(forgeAccount.id, '35')
    assert.deepEqual(journal.pending, before.pending)
    assert.deepEqual(journal.receipts, before.receipts)
    assert.ok(!journal.reservation)
  }

  function checkSuspension() {
    checkPending()
    const { repositoryJournal: journal } = live()
    assert.deepEqual(journal.state, before.state)
    assert.equal(journal.lastCompleteAt, before.lastCompleteAt)
    assert.equal(journal.complete, false)
  }
  return { root, poll, checkPending, checkSuspension, checkRecovery, live, messages }
}

for (const provider of ['github', 'gitlab']) {
  for (const [label, change] of [
    ['projet remplacé', { project: 13 }],
    ['projet renommé', { name: 'demo/autre' }],
    ['connexion refusée', { status: 401 }],
    ['accès au projet refusé', { status: 403 }],
    ['projet introuvable', { status: 404 }],
    ['quota de la forge épuisé', { status: 429 }],
    ['erreur temporaire sur le projet', { status: 503 }],
  ]) {
    test(provider + ' · ' + label + ' · l’alerte attend la confirmation du projet initial', async () => {
      const fixture = await pendingAlert(provider)
      const { reads } = await fixture.poll(change)
      assert.deepEqual(reads.filter(path => path !== 'user'), [fixture.root])
      fixture.checkSuspension()
      await fixture.checkRecovery()
    })
  }

  test(provider + ' · un changement de compte pendant la collecte interdit la remise et la progression', async () => {
    const fixture = await pendingAlert(provider)
    const { reads } = await fixture.poll({ rotateAt: 'issues', issues: [other, original] })
    assert.ok(reads.some(path => path.startsWith(fixture.root + '/issues?')))
    fixture.checkSuspension()
    assert.ok(!JSON.stringify(fixture.live()).includes(other.title))
    await fixture.checkRecovery()
  })

  test(provider + ' · un changement de configuration locale invalide les tickets reçus avec la connexion précédente', async () => {
    const fixture = await pendingAlert(provider)
    let changed = false
    await fixture.poll({ issues: [other, original], onIssues() {
      if (provider === 'github') {
        writeFileSync(join(process.env.GH_CONFIG_DIR, 'hosts.yml'), 'github.com:\n  user: autre\n')
      } else {
        const profile = { gitlabHostTokens: { [brand.gitlabHosts[0]]: 'connexion-fictive' } }
        writeFileSync(join(assertTempStateDir(), 'secrets.json'), JSON.stringify(profile), { mode: 0o600 })
      }
      changed = true
    } })
    assert.equal(changed, true)
    fixture.checkSuspension()
    assert.equal(fixture.live().needsReauth, true)
    assert.ok(!JSON.stringify(fixture.live()).includes(other.title))
    // Le cycle suivant reconfirme le compte numérique initial avec la nouvelle configuration.
    await fixture.checkRecovery()
    assert.equal(fixture.live().needsReauth, false)
  })

  test(provider + ' · la connexion doit rester valide pendant la reprise de la session sur disque', async () => {
    const fixture = await pendingAlert(provider)
    const { resumes } = await fixture.poll({ rotateAt: 'resume' })
    assert.equal(resumes, 1)
    fixture.checkPending()
    await fixture.checkRecovery()
  })

  test(provider + ' · une collecte sans attestation du projet ne livre ni ne consigne ses événements', async () => {
    const fixture = await pendingAlert(provider)
    let calls = 0
    const collect = async ({ state }) => {
      calls++
      // Un ancien relevé peut déjà avoir un numéro de projet sans que la
      // réponse actuelle ait confirmé son identité.
      return {
        state, coverage: { issues: { status: 'active' } },
        events: [{ id: 'sans-identite', family: 'issues', type: 'issue', action: 'created', title: other.title }],
      }
    }
    await fixture.poll({ collect })
    assert.equal(calls, 1)
    fixture.checkSuspension()
    assert.ok(!JSON.stringify(fixture.live()).includes(other.title))
    await fixture.checkRecovery()
    await fixture.poll({ collect })
    assert.equal(calls, 2)
    assert.equal(fixture.messages.length, 1)
    assert.ok(!JSON.stringify(fixture.live()).includes(other.title))
  })

  test(provider + ' · une file pleine de 2 000 alertes libère un lot avant d’ajouter le nouveau ticket', async () => {
    const fixture = await pendingAlert(provider)
    const { id, batchLimit, repositoryJournal } = fixture.live()
    const [first] = repositoryJournal.pending
    const full = [first, ...Array.from({ length: 1999 }, (_, i) => ({ ...first, id: 'alerte-' + i }))]
    const saved = __test.writeState({}, { ackWatcher: { id, settle: w => ({
      ...w, repositoryJournal: { ...w.repositoryJournal, pending: full },
    }) } })
    assert.equal(saved.writeError, undefined)
    assert.equal(fixture.live().repositoryJournal.pending.length, 2000)
    const fresh = { ...other, title: 'Nouvelle alerte' }
    await fixture.poll({ issues: [fresh, original] })
    const { receipts, pending } = fixture.live().repositoryJournal
    assert.equal(fixture.messages.length, 1)
    assert.deepEqual(receipts.map(row => row.ids), [full.slice(0, batchLimit).map(row => row.id)])
    assert.equal(pending.length, 2000 - batchLimit + 1)
    assert.deepEqual(pending.slice(0, -1).map(row => row.id), full.slice(batchLimit).map(row => row.id))
    assert.equal(pending.at(-1).title, fresh.title)
  })

  test(provider + ' · une panne temporaire des tickets laisse passer une alerte déjà due sur le projet confirmé', async () => {
    const fixture = await pendingAlert(provider)
    await fixture.poll({ issues: null })
    assert.equal(fixture.messages.length, 1)
    assert.equal(fixture.live().repositoryJournal.complete, false)
    await fixture.checkRecovery()
  })
}

// L’identité du projet et le droit de consulter ses tickets peuvent évoluer
// séparément. Éprouver le cycle complet, y compris la relecture depuis le disque.
for (const provider of ['github', 'gitlab']) {
  for (const withRelay of [false, true]) {
    const source = withRelay ? 'nouveau ticket du relais' : 'alerte en attente'
    test(provider + ' · ' + source + ' · après un refus du flux, seul un relevé autorisé permet la remise', async () => {
      process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-connexion-flux-')
      process.env.GH_CONFIG_DIR = tempDir('suivi-connexion-gh-')
      assertTempStateDir('suivi-connexion-flux')
      const gl = provider === 'gitlab'
      const host = gl ? brand.gitlabHosts[0] : 'github.com'
      const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
      const id = gl ? 'repo:gitlab:' + host + '/demo/app#suivi' : 'repo:demo/app#suivi'
      const target = { provider, host, repo: 'demo/app', projectId: '12' }
      const watcher = {
        id, kind: 'repository', provider, repo: target.repo, projectId: 12, sessionId: 'suivi',
        ...(gl ? { host } : {}), enabled: true, batchLimit: 5, createdAt: new Date(Date.now() - 60000).toISOString(),
        repositoryRule: repositoryRule({ families: ['issues'], delivery: 'notify' }),
      }
      assert.equal(__test.writeState({ watchers: { [id]: watcher } }).writeError, undefined)
      const live = () => __test.readState().watchers[id]
      const messages = []
      const agent = { id: 'suivi', status: 'running', followup: message => messages.push(message.content[0].text) }
      const ctx = { agents: { get: sid => sid === agent.id ? agent : undefined } }
      const timestamp = new Date().toISOString()
      const ticket = { ...original, confidential: false, title: 'Ticket à accès restreint', created_at: timestamp, updated_at: timestamp }
      const event = normalizeRepositoryHook({ target, key: 'issue', row: ticket, delivery: 'livraison-1',
        actor: 'auteur', action: 'created', receivedAt: timestamp })
      const relay = {
        relay: { token: 'lecture-fictive', endpoint: 'https://relais.example.org' },
        fetchImpl: async url => {
          const after = new URL(url).searchParams.get('after')
          return Response.json({ schemaVersion: 1, target, events: after === '0' ? [event] : [], after: 1 })
        },
      }

      async function poll({ initial = false, denied = false, quota = false } = {}) {
        const reduced = denied || quota
        const permissions = gl ? { project_access: { access_level: reduced ? 10 : 40 } }
          : { pull: true, push: !reduced, admin: !reduced }
        const project = { id: 12, [gl ? 'path_with_namespace' : 'full_name']: target.repo, permissions }
        const headers = quota ? { 'x-ratelimit-remaining': '0', 'retry-after': '60' } : {}
        const reads = []
        await __test.pollRepository(ctx, live(), 60000, brand, {
          ...(withRelay && !initial ? relay : {}),
          accountRequest: async () => ({ status: 200, data: { id: 35, login: 'membre', username: 'membre' } }),
          request: async path => {
            reads.push(path.split('?')[0])
            if (path === root) return { status: 200, headers, data: project }
            if (!path.startsWith(root + '/issues?')) throw new Error('Lecture inattendue ' + path)
            return denied ? { status: 403 } : { status: 200, data: initial ? [] : [ticket] }
          },
        })
        assert.deepEqual(reads, quota ? [root] : [root, root + '/issues'])
        assert.equal(live().forgeAccount.id, '35')
        return live().repositoryJournal
      }

      await poll({ initial: true })
      if (!withRelay) await poll()
      const before = live().repositoryJournal
      assert.equal(before.pending.length, withRelay ? 0 : 1)
      agent.status = 'idle'
      for (const step of [{ denied: true }, { quota: true }]) {
        const journal = await poll(step)
        if (step.denied) assert.match(journal.coverage.issues.reason, /403/)
        assert.notEqual(journal.coverage.issues.status, 'active')
        assert.deepEqual(messages, [])
        assert.deepEqual(journal.pending, before.pending)
        assert.deepEqual(journal.receipts, before.receipts)
        assert.equal(journal.hookAfter, before.hookAfter)
        assert.ok(!journal.reservation)
        if (withRelay) assert.ok(!JSON.stringify(live()).includes(ticket.title))
      }

      await poll()
      const after = await poll()
      assert.equal(messages.length, 1)
      assert.ok(messages[0].includes(ticket.title))
      assert.equal(after.receipts.length, 1)
      assert.equal(after.receipts[0].ids.length, 1)
      assert.deepEqual(after.pending, [])
      if (withRelay) assert.equal(after.hookAfter, 1)
      else assert.deepEqual(after.receipts[0].ids, before.pending.map(row => row.id))
    })
  }
}

for (const provider of ['github', 'gitlab']) {
  for (const delivery of ['notify', 'inbox', 'digest']) {
    test(provider + ' · ' + delivery + ' · un refus antérieur ne doit pas exposer un ticket dans un lot mixte', async () => {
      process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-connexion-mixte-')
      process.env.GH_CONFIG_DIR = tempDir('suivi-connexion-gh-')
      const gl = provider === 'gitlab'
      const host = gl ? brand.gitlabHosts[0] : 'github.com'
      const target = { provider, host, repo: 'demo/app', projectId: '12' }
      const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
      const id = 'repo:demo/app#suivi'
      const createdAt = new Date(Date.now() - 60000).toISOString()
      const watcher = { id, kind: 'repository', provider, repo: target.repo, projectId: 12, sessionId: 'suivi',
        ...(gl ? { host } : {}), enabled: true, batchLimit: 5, createdAt,
        repositoryRule: repositoryRule({ families: ['issues', 'reviews'], delivery, digestAt: '00:00' }) }
      const make = (key, number, title) => normalizeRepositoryHook({ target, key,
        row: { id: number, iid: number, number, title, state: 'open', confidential: false },
        delivery: String(number), receivedAt: new Date().toISOString(), action: 'created', actor: 'membre' })
      const events = [make('issue', 7, 'Ticket masqué'), make('pull', 8, 'Contribution visible')]
      const pending = events.map(e => ({ id: e.id, type: e.type, family: e.family, title: e.title,
        at: e.at, matched: true, action: e.action, delivery }))
      watcher.repositoryJournal = { revision: 1, pendingSince: createdAt, pending, decisions: pending, hookAfter: 0 }
      assert.equal(__test.writeState({ watchers: { [id]: watcher } }).writeError, undefined)
      const live = () => __test.readState().watchers[id]
      const messages = []
      const agent = { id: 'suivi', status: 'idle', followup: m => messages.push(m.content[0].text) }
      async function poll(status) {
        await __test.pollRepository({ agents: { get: () => agent } }, live(), 60000, brand, {
          accountRequest: async () => ({ status: 200, data: { id: 35, login: 'membre', username: 'membre' } }),
          request: async path => {
            if (path === root) return { status: 200, data: { id: 12, full_name: target.repo, path_with_namespace: target.repo } }
            return { status: path.startsWith(root + '/issues?') ? status : 200, data: [] }
          },
          relay: { token: 'fictif', endpoint: 'https://relais.example.org' },
          fetchImpl: async url => Response.json({
            schemaVersion: 1, target, events: new URL(url).searchParams.get('after') === '0' ? events : [], after: 2,
          }),
        })
        return live().repositoryJournal
      }
      for (const status of [403, 503]) {
        const journal = await poll(status)
        assert.equal(journal.hookAfter, 0)
        assert.match(journal.hookStatus, /droits/)
        const shown = repositoryStatus(live())
        assert.deepEqual(shown.decisions.map(e => e.id), [events[1].id])
        assert.ok(!JSON.stringify(shown).includes('Ticket masqué'))
        assert.deepEqual(journal.pending.map(e => e.id), events.slice(0, delivery === 'digest' ? 2 : 1).map(e => e.id))
        if (delivery === 'notify') {
          assert.equal(messages.length, 1)
          assert.match(messages[0], /Contribution visible/)
          assert.doesNotMatch(messages[0], /Ticket masqué/)
        } else assert.equal(messages.length, 0)
        if (delivery === 'inbox') assert.deepEqual(shown.notifications.map(e => e.id), [events[1].id])
      }
      await poll(200)
      const after = await poll(200)
      assert.equal(after.hookAfter, 2)
      assert.deepEqual(after.pending, [])
      assert.deepEqual(repositoryStatus(live()).decisions.map(e => e.id), pending.map(e => e.id))
      const ids = delivery === 'inbox' ? after.inbox.map(e => e.id) : after.receipts.flatMap(r => r.ids)
      assert.deepEqual(ids.sort(), events.map(e => e.id).sort())
      assert.equal(messages.length, delivery === 'notify' ? 2 : delivery === 'digest' ? 1 : 0)
      if (delivery === 'inbox') {
        await poll(401)
        assert.equal(repositoryStatus(live()).unread, 1)
        assert.ok(!JSON.stringify(repositoryStatus(live())).includes('Ticket masqué'))
        assert.equal(live().repositoryJournal.inbox.length, 2)
        await poll(200)
        assert.equal(repositoryStatus(live()).unread, 2)
      }
    })
  }
}

test('GitHub · file pleine · un refus reste acquis après annulation du lot et épuisement du quota', async () => {
  process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-connexion-saturation-')
  process.env.GH_CONFIG_DIR = tempDir('suivi-connexion-gh-')
  assertTempStateDir('suivi-connexion-saturation')
  const id = 'repo:demo/app#suivi'
  const root = 'repos/demo/app'
  const createdAt = new Date(Date.now() - 60000).toISOString()
  const pending = Array.from({ length: 2000 }, (_, i) => ({
    id: 'ticket-' + i, at: createdAt, title: 'Ticket confidentiel nº ' + i,
    family: 'issues', type: 'issue', action: 'created', matched: true, delivery: 'notify',
  }))
  const watcher = { id, kind: 'repository', provider: 'github', repo: 'demo/app', projectId: 12, sessionId: 'suivi',
    enabled: true, batchLimit: 5, createdAt, repositoryRule: repositoryRule({
      families: ['issues', 'releases'], types: ['issue', 'release'], delivery: 'notify',
    }),
    repositoryJournal: { revision: 1, pendingSince: createdAt, pending, decisions: [pending[0]], hookAfter: 7 } }
  assert.equal(__test.writeState({ watchers: { [id]: watcher } }).writeError, undefined)
  const live = () => __test.readState().watchers[id]
  const messages = []
  const agent = { id: 'suivi', status: 'running', followup: m => messages.push(m.content[0].text) }
  const release = { id: 81, name: 'Version stable', tag_name: 'v2', published_at: new Date().toISOString() }
  async function poll({ initial = false, denied = false, quota = false } = {}) {
    const reads = []
    const entry = live()
    await __test.pollRepository({ agents: { get: () => agent } }, entry, 60000, brand, {
      accountRequest: async () => ({ status: 200, data: { id: 35, login: 'membre' } }),
      request: async path => {
        reads.push(path.split('?')[0])
        if (path === root) return { status: 200, data: { id: 12, full_name: 'demo/app' },
          headers: quota ? { 'x-ratelimit-remaining': '0', 'retry-after': '60' } : {} }
        if (path.startsWith(root + '/issues?')) return denied ? { status: 403 } : { status: 200, data: [] }
        if (path.startsWith(root + '/releases?')) return { status: 200, data: initial ? [] : [release] }
        throw new Error('Lecture inattendue ' + path)
      },
    })
    assert.deepEqual(reads.sort(), quota ? [root] : [root, root + '/issues', root + '/releases'])
    return live().repositoryJournal
  }
  const before = await poll({ initial: true })
  assert.equal(repositoryStatus(live()).decisions[0].title, pending[0].title)
  agent.status = 'idle'
  for (const step of [{ denied: true }, { quota: true }]) {
    const journal = await poll(step)
    assert.deepEqual(messages, [])
    assert.doesNotMatch(JSON.stringify(repositoryStatus(live())), /Ticket confidentiel/)
    assert.deepEqual(journal.pending, before.pending)
    assert.deepEqual(journal.receipts, before.receipts)
    assert.deepEqual(journal.seen, before.seen)
    assert.equal(journal.hookAfter, before.hookAfter)
    assert.equal(journal.state.streams.issue.page, before.state.streams.issue.page)
    assert.deepEqual(journal.state.streams.release, before.state.streams.release)
  }
  const restored = await poll()
  assert.equal(messages.length, 1)
  assert.match(messages[0], /Ticket confidentiel/)
  assert.deepEqual(restored.receipts.map(row => row.ids), [pending.slice(0, 5).map(row => row.id)])
  assert.deepEqual(restored.pending.slice(0, -1), pending.slice(5))
  assert.equal(restored.pending.at(-1).type, 'release')
  agent.status = 'running'
  const replay = await poll()
  assert.deepEqual(replay.pending, restored.pending)
  assert.deepEqual(replay.receipts, restored.receipts)
  assert.equal(messages.length, 1)
})

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · un refus en deuxième page ne révèle pas le nombre de nouveaux signaux privés', async () => {
    process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-connexion-')
    process.env.GH_CONFIG_DIR = tempDir('suivi-connexion-gh-')
    assertTempStateDir('suivi-connexion')
    const gl = provider === 'gitlab'
    const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
    const type = gl ? 'vulnerability' : 'secretAlert'
    const id = gl ? 'repo:gitlab:git.exemple.fr/demo/app#suivi' : 'repo:demo/app#suivi'
    const watcher = { id, kind: 'repository', provider, repo: 'demo/app', projectId: 12, sessionId: 'suivi',
      ...(gl ? { host: brand.gitlabHosts[0] } : {}), enabled: true, batchLimit: 5, createdAt: new Date().toISOString(),
      repositoryRule: repositoryRule({ families: ['activity'], types: [type], delivery: 'inbox' }) }
    assert.equal(__test.writeState({ watchers: { [id]: watcher } }).writeError, undefined)
    const live = () => __test.readState().watchers[id]
    const row = gl ? { id: 8, state: 'detected', project_id: 12 } : { number: 8, state: 'open' }
    const now = new Date().toISOString()
    async function run(stage) {
      const current = live()
      await __test.pollRepository({}, current, 60000, brand, {
        accountRequest: async () => stage === 'quota' ? { status: 429, headers: { 'retry-after': '5' } }
          : { status: 200, data: { id: 35, login: 'membre', username: 'membre' } },
        request: async path => {
          if (path === root) return { status: 200, data: { id: 12 } }
          if (stage === 'initial') return { status: 200, data: [] }
          if (new URLSearchParams(path.split('?')[1]).get('page') === '2') {
            return stage === 'refus' ? { status: 403 } : { status: 200, data: [] }
          }
          return { status: 200, headers: { 'x-next-page': '2' }, data: [{ ...row, created_at: now }] }
        },
      })
      return current
    }
    await run('initial')
    const refused = await run('refus')
    assert.match(refused.events.at(-1).text, /0 changement.*0 en attente/)
    assert.equal(live().repositoryJournal.pending.length, 1)
    assert.equal(repositoryStatus(live()).pending, 0)
    await run('reprise')
    assert.equal(repositoryStatus(live()).unread, 1)
    await run('quota')
    assert.equal(repositoryStatus(live()).unread, undefined)
    assert.deepEqual(repositoryStatus(live()).decisions, [])
    await run('reprise')
    assert.equal(repositoryStatus(live()).unread, 1)
  })
}

for (const provider of ['github', 'gitlab']) {
  const gl = provider === 'gitlab'
  const root = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const id = 'repo:demo/app#suivi'
  const routes = gl ? { vulnerability: '/vulnerabilities', audit: '/audit_events' }
    : { codeAlert: '/code-scanning/alerts', dependencyAlert: '/dependabot/alerts', secretAlert: '/secret-scanning/alerts' }
  const sources = Object.keys(routes)

  function prepare(delivery, ci = true) {
    process.env.DSH_SUPERAGENT_STATE = tempDir('suivi-connexion-')
    process.env.GH_CONFIG_DIR = tempDir('suivi-connexion-gh-')
    assertTempStateDir('suivi-connexion')
    const createdAt = new Date(Date.now() - 60000).toISOString()
    const rows = [...sources, 'issue'].map(type => ({ id: 'attente-' + type, type, at: createdAt, action: 'created',
      family: type === 'issue' ? 'issues' : 'activity', title: 'Avis ' + type, matched: true, delivery }))
    const forgeAccount = { provider, host: gl ? brand.gitlabHosts[0] : 'github.com', id: '35', status: 'verified' }
    const selection = ci ? { preset: 'all' } : { families: ['activity', 'issues', 'comments', 'git', 'releases', 'reviews'] }
    const watcher = { id, kind: 'repository', provider, repo: 'demo/app', projectId: 12, sessionId: 'suivi',
      ...(gl ? { host: brand.gitlabHosts[0] } : {}), enabled: true, batchLimit: 5, createdAt, forgeAccount,
      repositoryRule: repositoryRule({ ...selection, delivery, digestAt: '00:00', timeZone: 'UTC' }),
      repositoryJournal: { revision: 1, pendingSince: createdAt, pending: rows, decisions: rows } }
    assert.equal(__test.writeState({ watchers: { [id]: watcher } }).writeError, undefined)
    const live = () => __test.readState().watchers[id]
    const messages = []
    const agent = { id: 'suivi', status: 'idle', followup: m => messages.push(m.content[0].text) }
    const calls = []
    const reports = []
    async function poll(quota, refused) {
      const paths = []
      calls.push(paths)
      const entry = live()
      await __test.pollRepository({ agents: { get: () => agent } }, entry, 60000, brand, {
        accountRequest: async () => ({ status: 200, data: { id: 35, login: 'membre', username: 'membre' } }),
        request: async path => {
          if (path === root) return { status: 200, data: { id: 12, permissions: { project_access: { access_level: 40 } } } }
          const route = path.slice(root.length).split('?')[0]
          paths.push(route)
          const data = route === '/actions/runs' ? { workflow_runs: [] }
            : route === '/environments' && !gl ? { environments: [] } : []
          const headers = paths.length === quota ? { 'x-ratelimit-remaining': '0', 'retry-after': '60' } : {}
          return { status: route === refused ? 403 : 200, headers, data }
        },
      })
      reports.push(entry.lastDeferred)
      const journal = live().repositoryJournal
      assert.equal(journal.requests, paths.length + 2)
      assert.ok(paths.length <= Math.min(quota, 10))
      return journal
    }
    return { calls, messages, live, poll, rows, agent, reports }
  }

  for (const ci of [true, false]) {
    test(provider + ' · résumé en attente avec le budget exact des autorisations, ' + (ci ? 'avec CI' : 'sans CI'), async () => {
      const h = prepare('digest', ci)
      for (let turn = 0; turn < 6 && !h.messages.length; turn++) await h.poll(sources.length)
      assert.equal(h.messages.length, 1)
      assert.deepEqual(h.calls.at(-1).slice().sort(), Object.values(routes).sort())
      for (const row of h.rows) assert.ok(h.messages[0].includes(row.title))
      const after = await h.poll(10)
      assert.deepEqual(after.receipts.map(r => r.ids), [h.rows.map(r => r.id)])
      assert.deepEqual(after.pending, [])
      assert.equal(h.messages.length, 1)
    })
  }

  test(provider + ' · un quota insuffisant ne valide pas les droits de tours différents et ne bloque pas la rotation', async () => {
    const h = prepare('digest')
    for (let turn = 0; turn < 90; turn++) await h.poll(1)
    const seen = new Set(h.calls.flat())
    for (const route of ['/issues', '/events', '/releases', gl ? '/pipelines' : '/actions/runs', ...Object.values(routes)]) {
      assert.ok(seen.has(route), 'Source ignorée ' + route)
    }
    assert.equal(h.messages.length, 0)
    assert.deepEqual(h.live().repositoryJournal.pending, h.rows)
    for (let turn = 0; turn < 4 && !h.messages.length; turn++) await h.poll(sources.length)
    assert.equal(h.messages.length, 1)
  })

  test(provider + ' · le résumé indivisible attend après refus, puis reprend en un seul envoi', async () => {
    const h = prepare('digest')
    const refused = routes[sources[0]]
    for (let i = 0; i < 7; i++) await h.poll(sources.length, refused)
    assert.equal(h.messages.length, 0)
    assert.deepEqual(h.live().repositoryJournal.pending, h.rows)
    assert.doesNotMatch(JSON.stringify(repositoryStatus(h.live())), new RegExp(h.rows[0].title))
    for (let i = 0; i < 5 && !h.messages.length; i++) await h.poll(sources.length)
    assert.equal(h.messages.length, 1)
    assert.deepEqual(h.live().repositoryJournal.pending, [])
  })

  test(provider + ' · une session libérée ne masque plus le motif du report du résumé', async () => {
    const h = prepare('digest')
    h.agent.status = 'running'
    await h.poll(10)
    assert.match(h.reports.at(-1), /disponibilité de la session/)
    h.agent.status = 'idle'
    await h.poll(10, routes[sources[0]])
    assert.match(h.reports.at(-1), /Résumé.*vérification des accès/)
    assert.doesNotMatch(h.reports.at(-1), /Avis|disponibilité/)
    assert.equal(h.messages.length, 0)
    await h.poll(10)
    assert.equal(h.messages.length, 1)
    assert.equal(h.reports.at(-1), null)
  })

  test(provider + ' · une veille étendue sans CI conserve les autorisations du panneau en régime normal', async () => {
    const h = prepare('inbox', false)
    for (let i = 0; i < 8; i++) {
      await h.poll(10)
      const status = repositoryStatus(h.live())
      assert.equal(status.unread, h.rows.length)
      assert.equal(status.pending, 0)
    }
    const seen = new Set(h.calls.flat())
    for (const route of ['/issues', '/events', '/releases', ...Object.values(routes)]) assert.ok(seen.has(route))
    assert.equal(h.messages.length, 0)
  })
}
