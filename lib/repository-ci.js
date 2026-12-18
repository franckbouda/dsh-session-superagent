// La liste GitHub ne décrit que la dernière tentative de chaque exécution.
// Une seule plage par exécution suffit, même après une longue interruption.
// La page courante peut avancer, mais le dernier résultat attend les précédents.
export function deferAttempts(queue, { event, key, revision }, previous, baseline, limit) {
  const { resourceId: id, attempt } = event
  if (!Number.isSafeInteger(attempt) || attempt < 1 || !/^[1-9]\d{0,19}$/.test(id)) {
    throw new Error('Numéro de tentative ou d’exécution invalide.')
  }
  const pending = queue.find(item => item.id === id)
  const newest = pending?.latest.event
  if (newest && (attempt < newest.attempt ||
      (attempt === newest.attempt && event.at && newest.at > event.at))) return true
  if (previous?.attempt > attempt) return true
  // Ne pas reconstruire un historique antérieur à la veille. Les anciens
  // relevés ne conservaient pas le numéro de tentative.
  if (!pending && (baseline || (previous && !Number.isSafeInteger(previous.attempt)))) return false
  const unfinished = ['pending', 'running', 'manual'].includes(previous?.status)
  const start = previous ? previous.attempt + (unfinished ? 0 : 1) : 1
  if (!pending && start >= attempt) return false
  // Ne conserver aucun corps ni réponse brute de la forge.
  const latest = { event, key, revision, row: { run_attempt: attempt } }
  if (pending) pending.latest = latest
  else {
    if (queue.length >= limit) throw new Error('Trop de tentatives en attente.')
    queue.push({ id, attempt: start, latest })
  }
  return true
}

export function checkAttempt(item, row) {
  const latest = item.latest.event
  if (latest.resourceId !== item.id || item.attempt >= latest.attempt ||
      String(row?.id) !== item.id || row?.run_attempt !== item.attempt ||
      row.status !== 'completed' || !row.conclusion ||
      (latest.sha && row.head_sha !== latest.sha) ||
      (latest.branch && row.head_branch !== latest.branch) ||
      (row.workflow_id != null && String(row.workflow_id) !== latest.workflow)) {
    throw new Error('Tentative GitHub invérifiable.')
  }
}

// La tâche peut avoir échoué au relevé précédent alors que d’autres
// tâches continuaient. Réutiliser la fenêtre bornée des révisions de tâches.
export function failedJob(event) {
  if (event.type !== 'job' || event.status !== 'failed' || event.allowFailure || !event.url) return
  return { run: event.pipelineId, attempt: event.attempt, url: event.url, sha: event.sha }
}

export function linkFailedJobs(events, seen, safeUrl) {
  if (!events.some(e => e.type === 'pipeline' && e.status === 'failed')) return
  const byRun = new Map()
  function remember(job, at) {
    if (!job) return
    const key = job.run + '/' + job.attempt
    if (!byRun.has(key) || byRun.get(key).at < at) byRun.set(key, { ...job, at })
  }
  for (const row of Object.values(seen || {})) remember(row.failedJob, row.at)
  // Un événement du lot courant peut sortir de la fenêtre avant la fin du lot.
  for (const event of events) remember(failedJob(event), event.at)
  for (const event of events) {
    if (event.type !== 'pipeline' || event.status !== 'failed') continue
    const job = byRun.get(event.pipelineId + '/' + event.attempt)
    if (!job || (event.sha && job.sha && event.sha !== job.sha)) continue
    const url = safeUrl(job.url, event.host)
    if (url) event.jobUrl = url
  }
}
