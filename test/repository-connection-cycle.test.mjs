import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { repositoryRule } from '../lib/repository-rules.js'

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
