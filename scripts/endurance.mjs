// Banc local autonome. Le transport est injecté et la remise ne quitte jamais le processus.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { collectRepositoryEvents, normalizeRepositoryHook } from '../lib/repository-events.js'
import { repositoryBatch, repositoryRule } from '../lib/repository-rules.js'

const MINUTE = 60_000
const PERIOD = 2
const PROVIDERS = ['github', 'gitlab']
const REPO = 'recette/endurance'
const RULE = repositoryRule({
  families: ['issues', 'comments', 'ci'], delivery: 'notify',
  types: ['issue', 'comment', 'pipeline'], actions: ['updated', 'created', 'edited', 'failed', 'recovered'],
  excludeActors: ['automate'],
})
const iso = ms => new Date(ms).toISOString()
const size = value => Buffer.byteLength(JSON.stringify(value))
const highest = values => values.length ? Math.max(...values) : 0
const percentile = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] ?? null

// Oracle indépendant du transport. Premier cycle après le changement, cycle d'acquisition attendu,
// type, action. Chaque heure de campagne possède les mêmes points de contrôle.
const EXPECTED = [
  [2, 2, 'issue', 'updated'], [4, 4, 'comment', 'created'], [6, 6, 'comment', 'edited'],
  [8, 8, 'pipeline', 'failed'], [16, 18, 'pipeline', 'recovered'],
  [22, 26, 'issue', 'updated'], [28, 30, 'comment', 'edited'], [32, 34, 'comment', 'edited'],
  [42, 42, 'issue', 'updated'], [48, 54, 'comment', 'edited'],
]
const signature = row => [row.at, row.type, row.action].join('/')

function target(provider) {
  const gl = provider === 'gitlab'
  return {
    provider, repo: REPO, host: provider + '.invalid',
    base: gl ? 'projects/' + encodeURIComponent(REPO) : 'repos/' + REPO,
    project: { id: gl ? 22 : 11, full_name: REPO, path_with_namespace: REPO },
  }
}

function activity(source, slot, hour, at) {
  if ([2, 22, 42].includes(slot)) source.ticket = { ...source.ticket, title: 'Ticket ' + at, updated_at: at }
  if ([4, 6, 28, 32, 48].includes(slot)) {
    source.note = { id: hour + 1, body: 'Révision simulée ' + at, updated_at: at, issue_url: '/issues/17',
      created_at: slot === 4 ? at : source.note.created_at }
  }
  if ([8, 12, 16].includes(slot)) {
    const branch = slot === 12 ? 'essai' : 'main'
    const actor = slot === 12 ? 'automate' : 'contributeur'
    const id = hour * 100 + slot
    source.pipeline = {
      id, source: 'push', workflow_id: 7, ref: branch, head_branch: branch, updated_at: at,
      status: slot === 16 ? 'success' : 'failed', sha: 'revision-' + id,
      user: { username: actor, login: actor },
    }
  }
}

function fakeTransport(forge, source, slot) {
  const gl = forge.provider === 'gitlab'
  return async path => {
    if (path === forge.base) {
      if (slot === 14) return { status: 429, headers: { 'Retry-After': '240' } }
      if (slot === 22) throw new Error('Réseau indisponible pendant le scénario')
      if (slot === 24) return { status: 503 }
      if (slot === 28) return { status: 403 }
      return { status: 200, data: forge.project }
    }
    const route = path.slice(forge.base.length).split('?')[0]
    const pipeline = source.pipeline
    const list = pipeline && !path.includes('source=parent_pipeline') ? [pipeline] : []
    let data
    if (route === '/issues') data = [source.ticket]
    else if (route === (gl ? '/issues/17/notes' : '/issues/comments')) data = source.note ? [source.note] : []
    else if (['/merge_requests', '/pulls/comments', '/comments'].includes(route) || (gl && route === '/events')) data = []
    else if (route === (gl ? '/pipelines' : '/actions/runs')) data = gl ? list : { workflow_runs: list }
    else if (pipeline && route === (gl ? '/pipelines/' : '/actions/runs/') + pipeline.id + '/jobs') {
      const jobs = [{ id: pipeline.id + 100_000, name: 'Validation', status: pipeline.status, updated_at: pipeline.updated_at }]
      data = gl ? jobs : { jobs }
    } else throw new Error('Route imprévue dans la simulation')
    return { status: 200, data }
  }
}

async function checkLimits(provider) {
  const forge = target(provider)
  const rule = repositoryRule({ families: ['issues'], delivery: 'notify' })
  const total = 2105
  const result = await collectRepositoryEvents({
    ...forge, families: rule.families, maxRequests: 30,
    request: async path => {
      if (path === forge.base) return { status: 200, data: forge.project }
      const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
      const start = (page - 1) * 100
      const data = Array.from({ length: Math.min(100, total - start) }, (_, index) => {
        const id = total - start - index
        return { id, iid: id, number: id, updated_at: iso(id * MINUTE) }
      })
      const headers = start + data.length >= total ? {} : { 'x-next-page': String(page + 1) }
      return { status: 200, headers, data }
    },
  })
  assert.equal(result.state.streams.issue.size, 2000)
  assert.equal(result.state.streams.issue.ready, true)
  assert.equal(result.coverage.issues.status, 'partial')
  assert.match(result.coverage.issues.reason, /historique/)
  assert.equal(result.events.length, 0)
  const events = Array.from({ length: 8001 }, (_, id) => ({
    id: 'test-' + id, type: 'issue', family: 'issues', action: 'created', title: 'Exemple',
  }))
  const batch = rows => ({ events: rows, state: {}, coverage: {} })
  const full = repositoryBatch({}, batch(events.slice(0, 2000)), rule, iso(0))
  const before = JSON.stringify(full)
  assert.throws(() => repositoryBatch(full, batch([events[2000]]), rule, iso(1)), /File pleine/)
  assert.equal(JSON.stringify(full), before, 'La saturation ne doit pas consommer la position')
  const resumed = repositoryBatch({ ...full, pending: full.pending.slice(1) }, batch([events[2000]]), rule, iso(2))
  assert.equal(resumed.pending.length, 2000)
  assert.equal(resumed.pending.at(-1).id, 'test-2000')
  const observed = repositoryBatch({}, batch(events), repositoryRule({ families: ['issues'] }), iso(3))
  assert.equal(observed.pending.length, 0)
  assert.equal(observed.seen.length, 8000)
  assert.equal(observed.decisions.length, 50)
  return { ticketsSimules: total, historique: result.state.streams.issue.size, file: full.pending.length,
    repriseApresSaturation: true, identifiants: observed.seen.length, decisions: observed.decisions.length }
}

function recordFile(directory, name, value) {
  if (!directory) return
  const path = join(directory, name + '.json')
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true })
  renameSync(path + '.tmp', path)
}

function start(forge, startTime, limits) {
  return {
    forge, journal: { pending: [] }, source: { ticket: { id: 17, iid: 17, number: 17, confidential: false, title: 'Départ', updated_at: iso(startTime) } },
    retryAt: 0, delivered: new Set(), delays: [], waits: [], nominal: [], expected: [], discarded: null,
    metrics: {
      limites: limits, appelsSimules: 0, appelsMaxParCycle: 0, cycles: 0, quotas: 0, cyclesSousQuota: 0,
      pannesReseau: 0, erreursServeur: 0, refusAcces: 0, ecrituresInterrompues: 0, relecturesEtat: 0,
      cyclesDeSommeilSimules: 0, recus: 0, remisAuSimulateur: 0, echecsCI: 0, retoursAuVert: 0,
      doublonsInjectes: 0, absencesEcartees: 0, fileMax: 0, octetsJournalMax: 0, attenteVolontaireMinutes: 38,
    },
  }
}

async function cycle(run, minute, startTime, directory) {
  const { forge, source, metrics } = run
  const hour = Math.floor(minute / 60)
  const slot = minute % 60
  const now = startTime + minute * MINUTE
  // Les modifications arrivent à mi-chemin entre deux sondages.
  activity(source, slot, hour, iso(now - MINUTE))
  if (slot >= 48 && slot < 54) { metrics.cyclesDeSommeilSimules++; return }
  if (now < run.retryAt) { metrics.cyclesSousQuota++; return }
  const checkpoint = forge.provider + '-etat'
  if (slot === 20) {
    // Réinitialiser le journal depuis sa représentation persistée, file en attente comprise.
    const previous = run.journal
    run.journal = JSON.parse(directory ? readFileSync(join(directory, checkpoint + '.json'), 'utf8') : JSON.stringify(previous))
    assert.ok(run.journal.pending.length > 0)
    assert.deepEqual(run.journal.pending, previous.pending)
    metrics.relecturesEtat++
  }
  const result = await collectRepositoryEvents({
    ...forge, families: RULE.families, comparisonRule: RULE, state: run.journal.state, now,
    maxRequests: 12, request: fakeTransport(forge, source, slot),
  })
  metrics.cycles++
  metrics.appelsSimules += result.requests
  metrics.appelsMaxParCycle = Math.max(metrics.appelsMaxParCycle, result.requests)
  assert.ok(result.requests <= 12)
  const failed = [14, 22, 24, 28].includes(slot)
  if (failed) {
    assert.equal(result.events.length, 0)
    assert.equal(result.requests, 1)
    assert.deepEqual(result.state, run.journal.state)
    assert.equal(result.coverage.issues.status, slot === 28 ? 'forbidden' : 'partial')
    if (slot === 14) {
      assert.equal(result.retryAfterSec, 240)
      run.retryAt = now + result.retryAfterSec * 1000
      metrics.quotas++
    } else if (slot === 22) metrics.pannesReseau++
    else if (slot === 24) metrics.erreursServeur++
    else metrics.refusAcces++
  } else {
    assert.equal(result.state.projectId, String(forge.project.id))
    assert.equal(result.coverage.issues.status, 'active')
    assert.equal(result.coverage.ci.status, 'active')
    assert.equal(result.coverage.comments.status, 'partial')
    assert.doesNotMatch(result.coverage.comments.reason, /indisponible|invalide|HTTP/)
  }
  // Le sondage ne donne pas l’identité de la personne qui a modifié un
  // ticket ou une note. Le second canal fournit cette preuve pour la même
  // révision. La règle exclut un compte, donc le sondage seul ne suffit pas.
  const needsActor = e => (e.type === 'issue' && e.action === 'updated') || (e.type === 'comment' && e.action === 'edited')
  if (result.events.some(needsActor)) {
    const alone = repositoryBatch(run.journal, result, RULE, iso(now))
    for (const event of result.events.filter(needsActor)) {
      assert.equal(event.actor, '')
      assert.equal(alone.decisions.find(row => row.id === event.id)?.delivery, 'ignore')
      assert.ok(!alone.pending.some(row => row.id === event.id))
    }
  }
  const replay = result.events.map(event => {
    if (!needsActor(event)) return { ...event, id: 'copie-' + event.id }
    const confirmation = normalizeRepositoryHook({
      target: { provider: forge.provider, repo: REPO, host: forge.host, projectId: String(forge.project.id) },
      key: event.type === 'issue' ? 'issue' : 'issueNote',
      row: event.type === 'issue' ? source.ticket : source.note,
      parent: { id: 17 }, receivedAt: iso(now), action: event.action,
      actor: 'contributeur', delivery: 'temoin-' + event.id,
    })
    assert.equal(confirmation.correlationKey, event.correlationKey)
    return confirmation
  })
  if ([8, 12, 18].includes(slot)) assert.ok(result.events.some(event => event.type === 'job'))
  if (slot === 12) assert.ok(result.events.some(event => event.type === 'pipeline' && event.branch === 'essai'))
  const staged = repositoryBatch(run.journal, { ...result, events: [...result.events, ...replay] }, RULE, iso(now))
  assert.equal(staged.complete, false, 'La source de commentaires reste partielle')
  const additions = staged.pending.slice(run.journal.pending.length)
  if (result.events.some(needsActor)) assert.equal(additions[0]?.actor, 'contributeur')
  if (slot === 32) {
    // Panne entre calcul et écriture. Conserver la version précédemment validée.
    assert.equal(additions.length, 1)
    run.discarded = additions[0].id
    metrics.ecrituresInterrompues++
    return
  }
  if (slot === 34) assert.equal(additions[0]?.id, run.discarded, 'Reprise de la révision perdue')
  const due = EXPECTED.filter(([, when]) => when === slot)
  const oracle = due.map(([at, , type, action]) => signature({ at: iso(startTime + (hour * 60 + at - 1) * MINUTE), type, action }))
  assert.deepEqual(additions.map(signature), oracle, forge.provider + ' à la minute ' + minute)
  run.expected.push(...oracle)
  for (const row of additions) {
    const delay = now - Date.parse(row.at)
    run.delays.push(delay)
    if (![18, 26, 30, 34, 54].includes(slot)) run.nominal.push(delay)
    if (row.type === 'pipeline') {
      assert.equal(row.branch, 'main')
      if (row.action === 'failed') { metrics.echecsCI++; run.incident = row.incidentKey }
      if (row.action === 'recovered') { metrics.retoursAuVert++; assert.equal(row.incidentKey, run.incident) }
    }
  }
  // L’heure suivante remplace la note, à compteur constant. Deux lectures
  // complètes plus tard, l’ancienne doit être inaccessible et rester exclue.
  const missing = result.events.filter(event => event.action === 'unavailable')
  assert.deepEqual(missing.map(event => [event.type, event.resourceId]),
    hour > 0 && slot === 6 ? [['comment', String(hour)]] : [])
  for (const event of missing) {
    const decision = staged.decisions.find(row => row.id === event.id)
    assert.equal(decision?.matched, false)
    assert.equal(decision?.delivery, 'ignore')
  }
  metrics.absencesEcartees += missing.length
  metrics.doublonsInjectes += replay.length
  metrics.recus += additions.length
  metrics.fileMax = Math.max(metrics.fileMax, staged.pending.length)
  assert.ok(staged.seen.length <= 8000 && staged.decisions.length <= 50 && staged.pending.length <= 2000)
  // Le consommateur simulé prend deux éléments par cycle après libération de la session.
  if (slot < 2 || slot >= 40) {
    for (const row of staged.pending.splice(0, 2)) {
      assert.ok(!run.delivered.has(row.id), 'Remise en double')
      run.delivered.add(row.id)
      assert.equal(signature(row), run.expected[metrics.remisAuSimulateur], 'Ordre de remise incorrect')
      run.waits.push(now - Date.parse(row.at))
      metrics.remisAuSimulateur++
    }
  }
  run.journal = staged
  if (slot === 58) {
    assert.equal(staged.pending.length, 0)
    assert.equal(metrics.remisAuSimulateur, EXPECTED.length * (hour + 1))
  }
  metrics.octetsJournalMax = Math.max(metrics.octetsJournalMax, size(staged))
  recordFile(directory, checkpoint, staged)
}

function describe(run) {
  return { ...run.metrics, enAttente: run.journal.pending?.length ?? 0, octetsJournal: size(run.journal),
    acquisitionNormaleP95Ms: percentile(run.nominal), acquisitionMaxMs: highest(run.delays),
    delaiTotalMaxMs: highest(run.waits), couverture: run.journal.coverage ?? {} }
}

export async function runEndurance({ hours = 24, realTime = false, directory, signal, clock = Date.now, pause = wait } = {}) {
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) throw new Error('Durée attendue de 1 à 24 heures.')
  if (realTime && !directory) throw new Error('Un dossier de suivi neuf est requis en temps réel.')
  if (directory) mkdirSync(directory, { mode: 0o700 })
  const started = clock()
  const runs = []
  const report = {
    schemaVersion: 1, mode: realTime ? 'temps réel' : 'accéléré', environnement: 'Simulateur local hors ligne, sans DSH',
    etat: 'en cours', debut: iso(started), heuresPrevues: hours, minutesDuScenario: 0, intervalleMinutes: PERIOD,
    interruptionsHorloge: 0, retardHorlogeMaxMs: 0, forges: {},
  }
  const publish = () => {
    report.actualisation = iso(clock())
    report.secondesEcoulees = (clock() - started) / 1000
    report.forges = Object.fromEntries(runs.map(run => [run.forge.provider, describe(run)]))
    recordFile(directory, 'suivi', report)
    return report
  }
  try {
    for (const provider of PROVIDERS) runs.push(start(target(provider), started, await checkLimits(provider)))
    let targetTime = started
    for (let minute = 0; minute <= hours * 60; minute += PERIOD) {
      if (realTime) {
        const delay = targetTime - clock()
        if (delay > 0) await pause(delay, undefined, { signal })
        const late = Math.max(0, clock() - targetTime)
        report.retardHorlogeMaxMs = Math.max(report.retardHorlogeMaxMs, late)
        if (late >= PERIOD * MINUTE) { report.interruptionsHorloge++; targetTime = clock() }
        targetTime += PERIOD * MINUTE
      }
      signal?.throwIfAborted()
      for (const run of runs) await cycle(run, minute, started, directory)
      report.minutesDuScenario = minute
      if (realTime) publish()
    }
    for (const run of runs) {
      assert.equal(run.metrics.remisAuSimulateur, hours * EXPECTED.length)
      assert.equal(run.metrics.echecsCI, hours)
      assert.equal(run.metrics.retoursAuVert, hours)
      assert.ok(highest(run.waits) > 30 * MINUTE)
      assert.equal(run.journal.pending.length, 0)
    }
    report.etat = report.interruptionsHorloge ? 'terminé avec interruptions' : 'terminé'
    return publish()
  } catch (error) {
    report.etat = signal?.aborted ? 'interrompu' : 'échec'
    report.erreur = signal?.aborted ? 'Arrêt demandé.' : String(error.message).slice(0, 300)
    publish()
    throw error
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const realTime = args[0] === '--temps-reel'
  if (realTime) args.shift()
  const controller = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => controller.abort())
  try {
    if (args.length && (args.length !== 2 || args[0] !== '--dossier' || !args[1])) {
      throw new Error('Utilisation : node scripts/endurance.mjs [--temps-reel] [--dossier <nouveau-dossier>]')
    }
    const report = await runEndurance({ realTime, directory: args[1], signal: controller.signal })
    console.log(JSON.stringify(report, null, 2))
  } catch (error) {
    console.error(controller.signal.aborted ? 'Campagne interrompue.' : error.message)
    process.exitCode = controller.signal.aborted ? 130 : 1
  }
}
