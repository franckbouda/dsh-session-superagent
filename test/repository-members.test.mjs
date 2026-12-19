import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'

const brief = result => result.events.map(event => [event.action, event.resourceId]).sort()
const instant = n => new Date(Date.UTC(2026, 10, 20, 0, n)).toISOString()

function fixture(provider, filters = {}) {
  const gl = provider === 'gitlab'
  const repo = gl ? 'groupe/sous-groupe/app' : 'demo/app'
  const host = gl ? 'gitlab.example.org' : 'github.com'
  const base = gl ? 'projects/groupe%2Fsous-groupe%2Fapp' : 'repos/demo/app'
  const route = gl ? '/members/all' : '/collaborators'
  const rule = repositoryRule({ families: ['activity'], types: ['member'], delivery: 'inbox', ...filters })
  let journal = {}, tick = 0

  function member(id, elevated = false) {
    const handle = 'compte-' + id
    const access = gl ? { username: handle, access_level: elevated ? 40 : 30, expires_at: null }
      : { login: handle, role_name: elevated ? 'write' : 'read',
          permissions: { pull: true, push: elevated, admin: false, maintain: false, triage: elevated } }
    return { id, ...access, name: 'Nom confidentiel', email: 'adresse@exemple.invalid',
      avatar_url: 'https://exemple.invalid/photo', public_email: 'autre@exemple.invalid' }
  }

  async function poll(rows, { projectId = 23, pathName = repo, identityStatus = 200, permissions,
    denied, brokenPage, maxRequests = 12 } = {}) {
    const calls = [], pages = []
    const before = structuredClone(journal.state)
    const now = instant(tick++)
    const result = await collectRepositoryEvents({
      provider, host, repo, families: rule.families, comparisonRule: rule, state: journal.state,
      expectedProjectId: '23', maxRequests, now: Date.parse(now),
      request: async path => {
        calls.push(path)
        if (path === base) {
          return { status: identityStatus, data: { id: projectId, permissions, [gl ? 'path_with_namespace' : 'full_name']: pathName } }
        }
        const [endpoint, query] = path.split('?')
        // Les événements natifs sont testés séparément. Ce banc ne répond qu’au sondage.
        if (endpoint === base + '/events') return { status: 200, data: [] }
        if (endpoint !== base + route) return { status: 404 }
        const params = new URLSearchParams(query)
        const page = Number(params.get('page'))
        pages.push(page)
        if (denied) return { status: 403 }
        if (page === brokenPage) return { status: 503 }
        const more = rows.length > page * 100
        const headers = gl ? { 'x-total': String(rows.length), 'x-next-page': more ? String(page + 1) : '' }
          : more ? { link: '<https://ailleurs.invalid/>; rel="next"' } : {}
        return { status: 200, headers, data: structuredClone(rows.slice((page - 1) * 100, page * 100)) }
      },
    })
    assert.deepEqual(journal.state, before)
    assert.equal(result.requests, calls.length)
    assert.ok(calls.length <= maxRequests)
    assert.equal(calls[0], base)
    for (const path of calls.slice(1)) {
      const [endpoint, query] = path.split('?')
      if (endpoint === base + '/events') continue
      assert.equal(endpoint, base + route)
      const params = new URLSearchParams(query)
      assert.equal(params.get('per_page'), '100')
      if (!gl) assert.equal(params.get('affiliation'), 'all')
    }
    // Vérifier également l’état et le journal persistés après un rechargement du plugin.
    journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, rule, now)))
    assert.doesNotMatch(JSON.stringify([result, journal]), /confidentiel|exemple\.invalid/i)
    for (const event of result.events) {
      assert.equal(event.family, 'activity')
      assert.equal(event.type, 'member')
      assert.ok(!event.actor)
      assert.notEqual(event.action, 'removed')
    }
    return { ...result, calls, pages, journal }
  }
  return { member, poll }
}

for (const provider of ['github', 'gitlab']) {
  const forge = provider === 'github' ? 'GitHub' : 'GitLab'

  test(forge + ' · inventaire initial silencieux puis ajout unique du membre dans la boîte du panneau', async () => {
    const { member, poll } = fixture(provider)
    const first = await poll([member(1)])
    assert.deepEqual(first.pages, [1])
    assert.deepEqual(first.events, [])
    assert.deepEqual(first.journal.pending, [])
    const added = await poll([member(2), member(1)])
    assert.deepEqual(brief(added), [['added', '2']])
    assert.equal(added.journal.pending.length, 1)
    assert.equal(added.journal.pending[0].delivery, 'inbox')
    assert.match(added.journal.pending[0].title, /compte-2/)
    assert.ok(!added.journal.pending[0].actor)
    const same = await poll([member(1), member(2)])
    assert.deepEqual(same.events, [])
    assert.equal(same.journal.pending.length, 1)
  })

  test(forge + ' · chaque changement de rôle compte, y compris le retour à un rôle antérieur', async () => {
    const { member, poll } = fixture(provider)
    await poll([member(9)])
    for (const [i, elevated] of [true, false, true].entries()) {
      const changed = await poll([member(9, elevated)])
      assert.deepEqual(brief(changed), [['edited', '9']])
      assert.equal(changed.journal.pending.length, i + 1)
      assert.equal(new Set(changed.journal.pending.map(row => row.id)).size, i + 1)
    }
    assert.deepEqual((await poll([member(9, true)])).events, [])
  })

  test(forge + ' · une modification du nom réel ou du courriel ne change pas les accès', async () => {
    const { member, poll } = fixture(provider)
    const first = await poll([member(4)])
    assert.deepEqual(first.pages, [1])
    const update = await poll([{ ...member(4), name: 'Nouveau nom confidentiel', email: 'nouveau@exemple.invalid' }])
    assert.deepEqual(update.events, [])
    assert.deepEqual(update.journal.pending, [])
  })

  test(forge + ' · deux absences consécutives signalent une indisponibilité, puis un seul retour', async () => {
    const { member, poll } = fixture(provider)
    const both = [member(2), member(3)], one = [member(3)]
    await poll(both)
    assert.deepEqual((await poll(one)).events, [])
    assert.deepEqual((await poll(both)).events, [])
    assert.deepEqual((await poll(one)).events, [])
    const missing = await poll(one)
    assert.deepEqual(brief(missing), [['unavailable', '2']])
    assert.deepEqual((await poll(one)).events, [])
    const back = await poll(both)
    assert.deepEqual(brief(back), [['available', '2']])
    assert.deepEqual(back.journal.pending.map(row => row.action), ['unavailable', 'available'])
    assert.notEqual(back.events[0].id, missing.events[0].id)
    assert.deepEqual((await poll(both)).events, [])
  })

  test(forge + ' · un refus HTTP 403 interrompt la confirmation sans perdre la référence', async () => {
    const { member, poll } = fixture(provider)
    await poll([member(3)])
    assert.deepEqual((await poll([])).events, [])
    const denied = await poll([], { denied: true })
    assert.deepEqual(denied.events, [])
    assert.match(denied.coverage.activity.reason, /403/)
    assert.deepEqual((await poll([])).events, [])
    assert.deepEqual(brief(await poll([])), [['unavailable', '3']])
  })

  test(forge + ' · une panne en deuxième page ne confirme pas les absences de deux comptes', async () => {
    const { member, poll } = fixture(provider)
    const all = Array.from({ length: 103 }, (_, i) => member(i + 1))
    const remaining = all.filter(row => row.id !== 2 && row.id !== 103)
    const baseline = await poll(all)
    assert.deepEqual(baseline.pages, [1, 2])
    assert.deepEqual(baseline.events, [])
    for (let n = 0; n < 2; n++) {
      const failed = await poll(remaining, { brokenPage: 2 })
      assert.match(failed.coverage.activity.reason, /503/)
      assert.deepEqual(failed.events, [])
    }
    const first = await poll(remaining)
    assert.ok(first.pages.includes(2))
    assert.deepEqual(first.events, [])
    const second = await poll(remaining)
    assert.deepEqual(second.pages, [1, 2])
    assert.deepEqual(brief(second), [['unavailable', '103'], ['unavailable', '2']])
    assert.equal(second.journal.pending.length, 2)
  })

  test(forge + ' · le chevauchement de deux pages ne prouve aucune disparition', async () => {
    const { member, poll } = fixture(provider)
    const all = Array.from({ length: 101 }, (_, i) => member(i + 1))
    const baseline = await poll(all)
    assert.deepEqual(baseline.pages, [1, 2])
    const overlap = [...all.slice(0, 100), member(100)]
    for (let n = 0; n < 2; n++) assert.deepEqual((await poll(overlap)).events, [])
    const complete = await poll(all)
    assert.deepEqual(complete.events, [])
    assert.deepEqual(complete.journal.pending, [])
  })

  test(forge + ' · un projet remplacé ou renommé bloque la consultation des membres', async () => {
    const { member, poll } = fixture(provider)
    await poll([member(10)])
    for (const target of [{ projectId: 99 }, { pathName: 'autre/app' }]) {
      const blocked = await poll([member(11)], target)
      assert.notEqual(blocked.identityVerified, true)
      assert.equal(blocked.calls.length, 1)
      assert.deepEqual(blocked.events, [])
    }
    assert.deepEqual(brief(await poll([member(10), member(11)])), [['added', '11']])
  })

  test(forge + ' · le membre concerné ne remplace jamais l’auteur inconnu pour les filtres', async () => {
    for (const filters of [{ excludeActors: ['robot'] }, { actors: ['compte-5'] }, { bots: false }]) {
      const { member, poll } = fixture(provider, filters)
      await poll([])
      const result = await poll([member(5)])
      assert.deepEqual(brief(result), [['added', '5']])
      assert.deepEqual(result.journal.pending, [])
      assert.equal(result.journal.decisions[0].matched, false)
    }
  })

  test(forge + ' · les filtres de type évitent les lectures inutiles et acceptent les jokers', async () => {
    const other = fixture(provider, { types: ['activity'] })
    const outside = await other.poll([other.member(1)])
    assert.deepEqual(outside.pages, [])
    assert.deepEqual(outside.events, [])
    const wildcard = fixture(provider, { types: ['mem*'] })
    await wildcard.poll([])
    assert.deepEqual(brief(await wildcard.poll([wildcard.member(2)])), [['added', '2']])
  })
}

test('GitLab · l’ajout et le retrait d’une expiration modifient l’accès à rôle constant', async () => {
  const { member, poll } = fixture('gitlab')
  const original = member(6)
  await poll([original])
  const temporary = { ...original, expires_at: '2027-01-31' }
  assert.deepEqual(brief(await poll([temporary])), [['edited', '6']])
  assert.deepEqual((await poll([temporary])).events, [])
  const restored = await poll([original])
  assert.deepEqual(brief(restored), [['edited', '6']])
  assert.equal(restored.journal.pending.length, 2)
})

for (const provider of ['github', 'gitlab']) {
  const forge = provider === 'github' ? 'GitHub' : 'GitLab'

  test(forge + ' · un refus sur l’identité du projet annule l’absence sans effacer la dernière liste', async () => {
    const { member, poll } = fixture(provider)
    const baseline = await poll([member(7)])
    const first = await poll([])
    assert.deepEqual(first.state.streams.member.absent, ['7'])
    const refused = await poll([], { identityStatus: 403 })
    assert.deepEqual(refused.pages, [])
    assert.notEqual(refused.identityVerified, true)
    assert.deepEqual(refused.state.streams.member.entries, baseline.state.streams.member.entries)
    assert.deepEqual(refused.state.streams.member.absent ?? [], [])
    const resumed = await poll([])
    assert.deepEqual(resumed.events, [])
    assert.deepEqual(resumed.journal.pending, [])
    assert.deepEqual(brief(await poll([])), [['unavailable', '7']])
  })

  test(forge + ' · après une erreur HTTP 503 en page 2, relire les rôles dès la première page', async () => {
    const { member, poll } = fixture(provider)
    const original = Array.from({ length: 101 }, (_, i) => member(i + 1))
    const baseline = await poll(original)
    const failed = await poll([member(1, true), ...original.slice(1)], { brokenPage: 2 })
    assert.deepEqual(failed.pages, [1, 2])
    assert.deepEqual(failed.events, [])
    assert.deepEqual(failed.state.streams.member.entries, baseline.state.streams.member.entries)
    // La modification de la première page n’existe plus quand la liste redevient lisible.
    const resumed = await poll(original)
    assert.deepEqual(resumed.pages, [1, 2])
    assert.deepEqual(resumed.events, [])
    assert.deepEqual((await poll(original)).journal.pending, [])
  })
}

test('GitHub · une baisse de droits interrompt la confirmation même à lecture et écriture constantes', async () => {
  for (const right of ['admin', 'maintain', 'triage']) {
    const { member, poll } = fixture('github')
    const permissions = { pull: true, push: right !== 'triage', [right]: true }
    const reduced = { permissions: { ...permissions, [right]: false } }
    await poll([member(7)], { permissions })
    assert.deepEqual((await poll([], { permissions })).events, [])
    const first = await poll([], reduced)
    assert.deepEqual(first.events, [], right)
    assert.deepEqual(first.journal.pending, [], right)
    assert.deepEqual(brief(await poll([], reduced)), [['unavailable', '7']], right)
  }
})

for (const provider of ['github', 'gitlab']) {
  test(provider + ' · l’inventaire reprend sous quota sans décision partielle', async () => {
    const { member, poll } = fixture(provider)
    const rows = Array.from({ length: 301 }, (_, n) => member(n + 1))
    const baseline = await poll(rows)
    assert.equal(baseline.state.streams.member.size, 301)
    rows[0] = member(1, true)
    rows.push(member(302))
    const events = []
    for (let i = 0; i < 10; i++) {
      const current = await poll(rows, { maxRequests: 2 })
      if (current.events.length) assert.deepEqual(current.pages, [4])
      events.push(...current.events)
    }
    assert.deepEqual(brief({ events }), [['added', '302'], ['edited', '1']])
  })

  test(provider + ' · un identifiant incohérent ne vide pas la référence', async () => {
    const { member, poll } = fixture(provider)
    await poll([member(2)])
    for (const data of [{ id: 0 }, { project_id: 24 }, { id: 'non-numérique' }]) {
      const result = await poll([{ ...member(4), ...data }])
      assert.deepEqual(result.events, [])
      assert.match(result.coverage.activity.reason, /invalide/)
    }
    assert.deepEqual((await poll([member(2)])).events, [])
  })
}

test('GitLab · un changement de la source des droits interrompt une absence à niveau effectif identique', async () => {
  const { member, poll } = fixture('gitlab')
  const inherited = { permissions: { group_access: { access_level: 40 } } }
  const direct = { permissions: { project_access: { access_level: 40 } } }
  await poll([member(2)], inherited)
  await poll([], inherited)
  assert.deepEqual((await poll([], direct)).events, [])
  assert.deepEqual(brief(await poll([], direct)), [['unavailable', '2']])
})
