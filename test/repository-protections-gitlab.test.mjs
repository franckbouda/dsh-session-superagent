import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents } from '../lib/repository-events.js'
import { repositoryBatch, repositoryNotice, repositoryRule } from '../lib/repository-rules.js'

const project = { provider: 'gitlab', host: 'gitlab.example.org', repo: 'equipe/groupe/app' }
const base = 'projects/' + encodeURIComponent(project.repo)
const branch = 'branchProtection'
const tag = 'tagProtection'
const routes = { [branch]: '/protected_branches', [tag]: '/protected_tags' }
const levels = { [branch]: 'push_access_levels', [tag]: 'create_access_levels' }
const field = { [branch]: 'branch', [tag]: 'tag' }
const privateData = /personne-privee|groupe-prive|@exemple\.invalid|description-privee|7234400100[1-4]/i
const access = (access_level, fields = {}) => ({ access_level, ...fields })
const actions = result => result.events.map(event => event.action)

// Le projet peut omettre les champs d’héritage et d’approbation par les propriétaires.
function protection(type, id, fields = {}) {
  const rights = type === branch
    ? { push_access_levels: [access(30)], merge_access_levels: [access(40)], allow_force_push: false }
    : { create_access_levels: [access(40)] }
  return { id, name: 'version/' + id, ...rights, ...fields }
}

function fixture(types, filters = {}) {
  const rule = repositoryRule({ families: ['activity'], types, delivery: 'inbox', ...filters })
  let journal = {}, tick = 0
  return async function poll(data, options = {}) {
    const calls = [], pages = []
    const now = new Date(Date.UTC(2026, 11, 1, 0, tick++)).toISOString()
    const before = structuredClone(journal.state)
    const maxRequests = options.maxRequests ?? 12
    const result = await collectRepositoryEvents({
      ...project, expectedProjectId: '23', comparisonRule: rule, families: rule.families,
      state: journal.state, now: Date.parse(now), maxRequests,
      request: async path => {
        calls.push(path)
        if (path === base) return { status: options.identityStatus ?? 200,
          data: { id: options.projectId ?? 23, path_with_namespace: project.repo,
            permissions: { project_access: { access_level: options.accessLevel ?? 40 } } } }
        const [endpoint, query] = path.split('?')
        if (endpoint === base + '/events') return { status: 200, data: [] }
        const type = [branch, tag].find(key => endpoint === base + routes[key])
        if (!type) return { status: 404 }
        const page = Number(new URLSearchParams(query).get('page') || 1)
        pages.push([type, page])
        if (options.denied === type) return { status: 403 }
        if (options.brokenPage === page) return { status: 503 }
        const rows = data[type] || []
        const more = page * 100 < rows.length
        const total = rows.length + (options.unstable && page === 2 ? 1 : 0)
        const headers = options.headers ?? { 'x-total': String(total), 'x-next-page': more ? String(page + 1) : '',
          ...(more ? { link: '<https://ailleurs.invalid/>; rel="next"' } : {}) }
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
      assert.ok(Object.values(routes).some(route => endpoint === base + route), path)
      assert.equal(new URLSearchParams(query).get('per_page'), '100')
    }
    for (const event of result.events) {
      assert.equal(event.family, 'activity')
      assert.ok([branch, tag].includes(event.type))
      assert.ok(!event.actor)
      assert.ok(event[field[event.type]])
      assert.ok(event.title.includes(event[field[event.type]]))
      const url = new URL(event.url)
      assert.equal(url.origin, 'https://' + project.host)
      assert.ok(url.pathname === '/' + project.repo || url.pathname.startsWith('/' + project.repo + '/'))
      assert.equal(url.username + url.password + url.search, '')
    }
    journal = JSON.parse(JSON.stringify(repositoryBatch(journal, result, rule, now)))
    assert.doesNotMatch(JSON.stringify([result, journal, repositoryNotice(project, journal.pending)]), privateData)
    return { ...result, pages, journal }
  }
}

test('GitLab · deux protections homonymes de même numéro restent distinctes par type et par nom', async () => {
  const poll = fixture([branch, tag])
  const same = { name: 'stable/*', web_url: 'https://ailleurs.invalid/projet' }
  const both = { [branch]: [protection(branch, 5, same)], [tag]: [protection(tag, 5, same)] }
  const initial = await poll({})
  assert.deepEqual(initial.pages.sort(), [[branch, 1], [tag, 1]])
  const created = await poll(both)
  assert.deepEqual(created.events.map(event => [event.type, event.action, event[field[event.type]]]).sort(),
    [[branch, 'created', same.name], [tag, 'created', same.name]])
  assert.equal(new Set(created.journal.pending.map(entry => entry.id)).size, 2)
  assert.deepEqual((await poll(both)).events, [])
  const branchOnly = { [branch]: both[branch] }
  assert.deepEqual((await poll(branchOnly)).events, [])
  const missing = await poll(branchOnly)
  assert.deepEqual(missing.events.map(event => [event.type, event.action]), [[tag, 'unavailable']])
  assert.deepEqual(actions(await poll(both)), ['available'])
})

for (const type of [branch, tag]) {
  const name = type === branch ? 'branches' : 'tags'
  const one = row => ({ [type]: [row] })
  const original = protection(type, 1)
  const key = levels[type]

  test('GitLab · référence silencieuse puis création et changement de niveau pour les ' + name, async () => {
    const poll = fixture([type])
    const baseline = await poll(one(original))
    assert.deepEqual(baseline.pages, [[type, 1]])
    assert.deepEqual(baseline.events, [])
    const another = protection(type, 2)
    const result = await poll({ [type]: [another, original] })
    assert.deepEqual(actions(result), ['created'])
    assert.equal(result.events[0][field[type]], another.name)
    assert.equal(result.journal.pending[0].delivery, 'inbox')
    const restricted = { ...another, [key]: [access(0)] }
    const changed = await poll({ [type]: [original, restricted] })
    assert.deepEqual(actions(changed), ['edited'])
    assert.equal(changed.journal.pending.length, 2)
    assert.deepEqual((await poll({ [type]: [restricted, original] })).events, [])
  })

  test('GitLab · droits des ' + name + ' par compte et groupe sans conservation des données personnelles', async () => {
    const poll = fixture([type])
    const user = access(40, { id: 21, user_id: 72344001001, access_level_description: 'personne-privee',
      user: { name: 'personne-privee', email: 'admin@exemple.invalid' } })
    const group = access(40, { id: 22, group_id: 72344001002, access_level_description: 'groupe-prive' })
    const rights = (...entries) => one({ ...original, [key]: entries })
    await poll(rights(user, group))
    // L’ordre des entrées, leurs identifiants techniques et les textes localisés ne sont pas des droits.
    const sorted = await poll(rights({ ...group, id: 90 }, { ...user, id: 91, access_level_description: 'description-privee' }))
    assert.deepEqual(sorted.events, [])
    const other = { ...user, user_id: 72344001003 }
    assert.deepEqual(actions(await poll(rights(other, group))), ['edited'])
    assert.deepEqual(actions(await poll(rights(other, { ...group, group_id: 72344001004 }))), ['edited'])
    const restored = await poll(rights(user, group))
    assert.deepEqual(actions(restored), ['edited'])
    assert.equal(restored.journal.pending.length, 3)
  })

  test('GitLab · un changement d’héritage de la protection des ' + name + ' reste visible', async () => {
    const poll = fixture([type])
    const direct = one({ ...original, inherited: false })
    await poll(direct)
    assert.deepEqual(actions(await poll(one({ ...original, inherited: true }))), ['edited'])
    assert.deepEqual(actions(await poll(direct)), ['edited'])
  })

  test('GitLab · les filtres de motif sur les ' + name + ' ne retiennent que les protections demandées', async () => {
    const poll = fixture([type], { [name]: ['livraison/*'] })
    await poll({})
    const matching = protection(type, 2, { name: 'livraison/v*' })
    const result = await poll({ [type]: [original, matching] })
    assert.deepEqual(result.pages, [[type, 1]])
    assert.equal(result.journal.pending.length, 1)
    assert.ok(result.journal.pending[0].title.includes(matching.name))
  })

  test('GitLab · une exclusion d’auteur ne peut pas être vérifiée par le bénéficiaire des droits sur les ' + name, async () => {
    const poll = fixture([type], { excludeActors: ['robot'] })
    await poll({})
    const result = await poll(one({ ...original, [key]: [access(40, { user_id: 72344001001 })] }))
    assert.deepEqual(actions(result), ['created'])
    assert.deepEqual(result.journal.pending, [])
    assert.equal(result.journal.decisions[0].matched, false)
  })

  test('GitLab · deux absences consécutives sont nécessaires après un refus sur les ' + name, async () => {
    const poll = fixture([type])
    await poll(one(original))
    assert.deepEqual((await poll({})).events, [])
    const denied = await poll({}, { denied: type })
    assert.deepEqual(denied.events, [])
    assert.match(denied.coverage.activity.reason, /403/)
    assert.deepEqual((await poll({})).events, [])
    assert.deepEqual(actions(await poll({})), ['unavailable'])
    assert.deepEqual((await poll({})).events, [])
    const back = await poll(one(original))
    assert.deepEqual(actions(back), ['available'])
    assert.deepEqual(back.journal.pending.map(event => event.action), ['unavailable', 'available'])
  })

  test('GitLab · une panne en deuxième page ou un total incohérent ne prouve aucune disparition de protection des ' + name, async () => {
    const poll = fixture([type])
    const all = Array.from({ length: 102 }, (_, i) => protection(type, i + 1))
    const remaining = { [type]: all.slice(0, 101) }
    const baseline = await poll({ [type]: all })
    assert.deepEqual(baseline.pages, [[type, 1], [type, 2]])
    for (const options of [{ brokenPage: 2 }, { unstable: true }]) {
      assert.deepEqual((await poll(remaining)).events, [])
      const failed = await poll(remaining, options)
      assert.deepEqual(failed.events, [])
      if (options.brokenPage) assert.match(failed.coverage.activity.reason, /503/)
    }
    const first = await poll(remaining)
    assert.deepEqual(first.pages, [[type, 1], [type, 2]])
    assert.deepEqual(first.events, [])
    const second = await poll(remaining)
    assert.deepEqual(actions(second), ['unavailable'])
    assert.equal(second.events[0][field[type]], all[101].name)
  })
}

for (const [label, before, after] of [
  ['la possibilité de forcer les envois', {}, { allow_force_push: true }],
  ['l’approbation par les propriétaires du code', { code_owner_approval_required: false }, { code_owner_approval_required: true }],
  ['le niveau de fusion', {}, { merge_access_levels: [access(30)] }],
]) {
  test('GitLab · une modification isolée concerne ' + label, async () => {
    const poll = fixture([branch])
    const list = fields => ({ [branch]: [protection(branch, 12, fields)] })
    assert.deepEqual((await poll(list(before))).events, [])
    assert.deepEqual(actions(await poll(list(after))), ['edited'])
    assert.deepEqual((await poll(list(after))).events, [])
    const reverted = await poll(list(before))
    assert.deepEqual(actions(reverted), ['edited'])
    assert.equal(new Set(reverted.journal.pending.map(entry => entry.id)).size, 2)
  })
}

test('GitLab · un accès refusé aux branches protégées ne bloque pas la lecture des tags', async () => {
  const poll = fixture(['*Protection'])
  await poll({})
  const rows = { [branch]: [protection(branch, 1)], [tag]: [protection(tag, 1)] }
  const denied = await poll(rows, { denied: branch })
  assert.match(denied.coverage.activity.reason, /403/)
  assert.deepEqual(denied.events.map(event => event.type), [tag])
  const restored = await poll(rows)
  assert.deepEqual(restored.events.map(event => event.type), [branch])
  assert.equal(restored.journal.pending.length, 2)
})

test('GitLab · un refus d’identité ou une baisse de droits interrompent la confirmation des absences', async () => {
  const poll = fixture([branch, tag])
  const both = { [branch]: [protection(branch, 5)], [tag]: [protection(tag, 6)] }
  await poll(both)
  assert.deepEqual((await poll({})).events, [])
  const denied = await poll({}, { identityStatus: 403 })
  assert.deepEqual(denied.pages, [])
  assert.deepEqual((await poll({})).events, [])
  assert.deepEqual((await poll({}, { accessLevel: 30 })).events, [])
  const missing = await poll({}, { accessLevel: 30 })
  assert.deepEqual(actions(missing), ['unavailable', 'unavailable'])
  assert.deepEqual((await poll(both, { projectId: 99 })).pages, [])
})

test('GitLab · un seul appel après identification permet aux deux inventaires de progresser', async () => {
  const poll = fixture([branch, tag])
  const rows = Array.from({ length: 101 }, (_, i) => protection(branch, i + 1))
  const data = { [branch]: rows, [tag]: [protection(tag, 1)] }
  await poll(data)
  rows[100].allow_force_push = true
  data[tag].push(protection(tag, 2))
  const events = []
  for (let turn = 0; turn < 10; turn++) {
    const result = await poll(data, { maxRequests: 2 })
    events.push(...result.events)
  }
  assert.deepEqual(events.map(event => [event.type, event.action, event[field[event.type]]]).sort(),
    [[branch, 'edited', rows[100].name], [tag, 'created', data[tag][1].name]])
})

test('GitLab · une règle limitée aux activités générales ne consulte aucune protection', async () => {
  const poll = fixture(['activity'])
  const result = await poll({ [branch]: [protection(branch, 1)], [tag]: [protection(tag, 1)] })
  assert.deepEqual(result.pages, [])
  assert.deepEqual(result.events, [])
})

test('GitLab · une visibilité réduite puis rétablie ne suffit pas à prouver un changement de protection', async () => {
  const poll = fixture([branch])
  const reduced = protection(branch, 17)
  const complete = { ...reduced, inherited: false, code_owner_approval_required: true,
    unprotect_access_levels: [access(40)] }
  await poll({ [branch]: [complete] })
  const limited = await poll({ [branch]: [reduced] }, { accessLevel: 30 })
  assert.deepEqual(limited.events, [])
  const restored = await poll({ [branch]: [complete] }, { accessLevel: 40 })
  assert.deepEqual(restored.events, [])
  assert.deepEqual(restored.journal.pending, [])
})

test('GitLab · une autorisation d’envoi forcé reste détectable quand la réponse perd des champs facultatifs', async () => {
  const poll = fixture([branch])
  const reduced = protection(branch, 17)
  const complete = { ...reduced, inherited: true, code_owner_approval_required: true,
    unprotect_access_levels: [access(40)] }
  await poll({ [branch]: [complete] })
  const force = await poll({ [branch]: [{ ...reduced, allow_force_push: true }] }, { accessLevel: 30 })
  assert.deepEqual(actions(force), ['edited'])
  assert.equal(force.events[0].branch, reduced.name)
  const restored = await poll({ [branch]: [{ ...complete, allow_force_push: true }] }, { accessLevel: 40 })
  assert.deepEqual(restored.events, [])
  assert.equal(restored.journal.pending.length, 1)
})

test('GitLab · la mauvaise page sans indication de total ne confirme pas une absence de protection', async () => {
  const poll = fixture([branch])
  const rows = Array.from({ length: 101 }, (_, i) => protection(branch, i + 1))
  const baseline = await poll({ [branch]: rows })
  assert.deepEqual(baseline.pages, [[branch, 1], [branch, 2]])
  const wrongPage = { headers: { 'x-page': '2', 'x-next-page': '' } }
  for (let turn = 0; turn < 2; turn++) {
    const invalid = await poll({ [branch]: rows.slice(0, 100) }, wrongPage)
    assert.deepEqual(invalid.pages, [[branch, 1]])
    assert.deepEqual(invalid.events, [])
  }
  const recovered = await poll({ [branch]: rows })
  assert.deepEqual(recovered.events, [])
  assert.deepEqual(recovered.journal.pending, [])
})
