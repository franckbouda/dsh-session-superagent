import assert from 'node:assert/strict'
import test from 'node:test'
import { collectRepositoryEvents, normalizeRepositoryHook } from '../lib/repository-events.js'
const instant = n => new Date(Date.UTC(2026, 1, 1, 0, 0, n)).toISOString()

// Le pipeline reste actif car sa deuxième tâche est toujours en cours.
// La première tâche échoue au sixième passage, après écrêtage de l'historique.
async function scenario(provider, nombre) {
  const gl = provider === 'gitlab'
  const racine = gl ? 'projects/demo%2Fapp' : 'repos/demo/app'
  const flux = gl ? '/pipelines' : '/actions/runs'
  const pipelines = Array.from({ length: 26 }, (_, n) => {
    const id = 26 - n
    const base = { id, updated_at: instant(id * 10) }
    return gl ? { ...base, status: id === 1 ? 'running' : 'success', ref: 'main' }
      : { ...base, status: id === 1 ? 'in_progress' : 'completed', conclusion: id === 1 ? null : 'success',
          head_branch: 'main', workflow_id: 7, run_attempt: 1 }
  })
  const observés = [], lectures = []
  let state, seuil
  for (let tour = 1; tour <= 10; tour++) {
    const request = async path => {
      assert.ok(path.startsWith(racine))
      const [route, query] = path.slice(racine.length).split('?')
      let data
      if (!route) data = { id: 5 }
      else if (route === flux) data = gl ? new URLSearchParams(query).has('source') ? [] : pipelines
        : { workflow_runs: pipelines }
      else {
        const id = Number(route.match(/\/(\d+)(?:\/attempts\/1)?\/jobs$/)[1])
        if (id === 1) lectures.push(tour)
        const tâches = Array.from({ length: nombre }, (_, i) => {
          const enCours = id === 1 && (i === 1 || (i === 0 && tour < 6))
          const échec = id === 1 && i === 0 && tour >= 6
          const fin = enCours ? null : instant(échec ? 655 : id * 10)
          const base = { id: id * 10000 + i, name: 'Contrôle ' + i,
            created_at: instant(id * 10 - 5), started_at: instant(id * 10 - 4) }
          return gl ? { ...base, pipeline: { id }, status: enCours ? 'running' : échec ? 'failed' : 'success', finished_at: fin }
            : { ...base, run_id: id, run_attempt: 1, status: enCours ? 'in_progress' : 'completed',
                conclusion: enCours ? null : échec ? 'failure' : 'success', completed_at: fin }
        })
        data = gl ? tâches : { jobs: tâches }
      }
      return { status: 200, headers: {}, data }
    }
    const résultat = await collectRepositoryEvents({ provider, repo: 'demo/app', families: ['ci'],
      comparisonRule: { types: ['pipeline', 'job'] }, accountId: '35', request, state,
      now: Date.parse(instant(300 + 60 * tour)), maxRequests: 11 })
    assert.ok(résultat.requests <= 11)
    state = JSON.parse(JSON.stringify(résultat.state))
    if (tour === 5) seuil = state.streams.job.floor || null
    for (const e of résultat.events) observés.push([tour, e.type, e.resourceId, e.status, e.at])
  }
  assert.ok(lectures.includes(6))
  return { provider, nombre, seuil, lectures, observés }
}

for (const provider of ['github', 'gitlab']) for (const nombre of [76, 84]) {
  test(provider + ' · fin de tâche après démarrage de la veille, ' + nombre * 26 + ' tâches', async () => {
    const { observés, seuil } = await scenario(provider, nombre)
    assert.equal(Boolean(seuil), nombre === 84)
    assert.deepEqual(observés, [[6, 'job', '10000', 'failed', instant(655)]])
  })
}

const target = { provider: 'github', host: 'github.com', repo: 'demo/app', projectId: '5' }
const parent = { id: '1', attempt: 1, workflow: '7', branch: 'main' }
const started = { id: 21, run_id: 1, run_attempt: 1, name: 'Compilation', status: 'in_progress',
  created_at: instant(1), started_at: instant(9) }

async function collect(row, state, time, includeInitial = false) {
  return collectRepositoryEvents({
    provider: target.provider, repo: target.repo, state, now: Date.parse(instant(time)),
    comparisonRule: { types: ['pipeline', 'job'] }, families: ['ci'], includeInitial,
    request: async path => {
      if (path === 'repos/demo/app') return { status: 200, data: { id: 5 } }
      if (path.includes('/attempts/1/jobs')) return { status: 200, data: { jobs: [row] } }
      assert.ok(path.startsWith('repos/demo/app/actions/runs?'))
      return { status: 200, data: { workflow_runs: [{ id: 1, updated_at: instant(1), status: 'in_progress',
        head_branch: 'main', workflow_id: 7, run_attempt: 1 }] } }
    },
  })
}
const failure = { ...started, status: 'completed', conclusion: 'failure', completed_at: instant(55) }
const hook = row => normalizeRepositoryHook({ target, key: 'job', parent, row,
  action: 'failed', delivery: 'exemple', receivedAt: instant(62) })

test('GitHub · la tâche signée et la tâche sondée indiquent la même fin, même tentative, même empreinte', async () => {
  const { events } = await collect(failure, undefined, 60, true)
  const job = events.find(e => e.type === 'job')
  const signed = hook(failure)
  assert.equal(signed.at, instant(55))
  assert.equal(job.at, signed.at)
  assert.equal(job.correlationKey, signed.correlationKey)
})

test('GitHub · une tâche démarrée conserve le début réel à défaut de fin, une date invalide est ignorée', async () => {
  const event = hook({ ...started, completed_at: 'date invalide' })
  assert.equal(event.at, instant(9))
  const { events } = await collect({ ...started, started_at: null }, undefined, 60, true)
  assert.equal(events.find(e => e.type === 'job').at, instant(1))
})

test('GitHub · mettre à niveau l’ancienne position ne rejoue pas la tâche connue', async () => {
  const { state } = await collect(started, undefined, 20)
  const known = Object.values(state.streams.job.seen)[0]
  assert.equal(known.revision, '57711177d4fdc253d935e4e3ede05e3c')
  known.at = instant(1)
  known.ordinal = instant(1) + '|00000000000000000021'
  const updated = await collect(started, state, 30)
  assert.deepEqual(updated.events, [])
  const record = Object.values(updated.state.streams.job.seen)[0]
  assert.equal(record.at, instant(9))
  assert.ok(record.ordinal.startsWith(instant(9)))
  const ended = await collect(failure, updated.state, 60)
  assert.deepEqual(ended.events.map(e => [e.action, e.at]), [['failed', instant(55)]])
  assert.deepEqual((await collect(failure, ended.state, 70)).events, [])
})

test('GitHub · migrer un historique réduit garde les anciennes fins silencieuses et annonce les suivantes', async () => {
  const { state } = await collect(failure, undefined, 65)
  const job = state.streams.job
  job.floor = instant(5) + '|00000000000000000099'
  job.size = 0
  job.seen = {}
  delete job.jobClockFrom
  const updated = await collect(failure, state, 70)
  assert.deepEqual(updated.events, [])
  const recent = { ...failure, id: 22, completed_at: instant(80) }
  const ended = await collect(recent, updated.state, 85)
  assert.deepEqual(ended.events.map(e => [e.action, e.at]), [['failed', instant(80)]])
  assert.deepEqual((await collect(recent, ended.state, 90)).events, [])
})
