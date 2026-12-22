// Accélération facultative entre deux collectes. La sonde ne transporte
// aucun contenu et ne peut ni modifier le journal ni réveiller une session.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { repositoryAccess } from './repository-events.js'
import { isWatcherEnabled } from './watch.js'
import { probeRepositoryHooks } from './repository-webhooks.js'

// Empreinte en mémoire uniquement. Ne garder ni le jeton du relais ni
// celui du compte dans la minuterie entre deux lectures.
export function relayFingerprint(relay, connection) {
  if (!relay?.endpoint || !relay.token || !connection) return null
  return createHash('sha256').update(JSON.stringify([relay.endpoint, relay.token,
    connection.token, connection.env?.GH_CONFIG_DIR, connection.config?.map(String)])).digest('hex')
}

function permitted(entry, time) {
  const journal = entry?.repositoryJournal
  return journal?.state?.projectId && isWatcherEnabled(entry) && !entry.needsReauth &&
    !journal.accessSuspended && !journal.reservation && !journal.hookHeld && !journal.hookBacklog &&
    !(journal.hookRetry?.until > time) && !(Date.parse(entry.nextAt) > time) && entry.repositoryRule?.families?.some(family => !repositoryAccess(journal).forbidden(family))
}

export function sameDeliverySettings(entry, row) {
  return ['activeHours', 'batchLimit', 'sessionMaxWakes', 'maxWakesPerHour'].every(key => isDeepStrictEqual(entry[key], row[key]))
}

function unchanged(entry, row) {
  return ['id', 'repo', 'host', 'provider', 'projectId', 'ownerSessionId', 'sessionId', 'createdAt', 'lastPoll'].every(key => entry[key] === row[key])
    && sameDeliverySettings(entry, row)
    && isDeepStrictEqual(entry.forgeAccount, row.forgeAccount) && isDeepStrictEqual(entry.repositoryRule, row.repositoryRule)
    && entry.repositoryJournal.state.projectId === row.repositoryJournal.state.projectId
    && entry.repositoryJournal.hookAfter === row.repositoryJournal.hookAfter
    && entry.repositoryJournal.hookGeneration === row.repositoryJournal.hookGeneration
}

export function createRepositoryProbes({ plans, active, readWatchers, resolve, now = Date.now, probe = probeRepositoryHooks }) {
  const ready = (plan, time) => plan.relayKey && !plan.first && active(plan) && permitted(plan.entry, time)
    && time - Date.parse(plan.entry.lastPoll) >= 4000 && plan.next - time > 4000

  function request(plan, row, time) {
    const { entry } = plan
    if (!ready(plan, time) || !permitted(row, time) || !unchanged(entry, row)) return
    const { relay, connection, host } = resolve(plan)
    if (relayFingerprint(relay, connection) !== plan.relayKey) return
    const journal = row.repositoryJournal
    return { provider: row.provider, host, repo: row.repo, projectId: journal.state.projectId,
      after: journal.hookAfter || 0, generation: journal.hookGeneration, endpoint: relay.endpoint, token: relay.token }
  }

  function cancel(plan) {
    if (!plan) return
    plan.relayKey = null
    const group = plan.probe
    if (!group) return
    plan.probe = null
    group.plans.delete(plan)
    if (!group.plans.size) group.controller.abort()
  }

  // Limites par hôte. Les consultations habituelles ont toujours la priorité.
  let running = 0
  async function check(group) {
    try {
      return await probe({ ...group.request, signal: group.controller.signal })
    } catch {
      return { pending: false, waitMs: 60000 }
    }
  }

  async function sweep() {
    const time = now()
    const groups = new Map()
    const ticks = []
    try {
      let rows
      const candidates = [...plans.values()].filter(plan =>
        !plan.probe && !(plan.probeAt > time) && ready(plan, time))
        .sort((a, b) => (a.lastProbe || 0) - (b.lastProbe || 0))
      for (const plan of candidates) {
        rows ??= readWatchers()
        const input = request(plan, rows[plan.entry.id], time)
        if (!input) continue
        const key = JSON.stringify([plan.relayKey, input.provider, input.host, input.repo,
          input.projectId, input.after, input.generation])
        if (!groups.has(key)) {
          if (groups.size >= 12) continue
          groups.set(key, { request: input, plans: new Set(), controller: new AbortController() })
        }
        const group = groups.get(key)
        group.plans.add(plan)
        plan.probe = group
        plan.lastProbe = time
      }
      const batch = [...groups.values()]
      const responses = await Promise.all(batch.map(check))
      const checkedAt = now()
      let current
      for (const [i, group] of batch.entries()) {
        const result = responses[i]
        for (const plan of group.plans) {
          plan.probeAt = result.waitMs ? checkedAt + result.waitMs : time + 14500
          if (!result.pending || group.controller.signal.aborted) continue
          if (running >= 8) {
            // Les suivants restent prioritaires au prochain passage. Ne pas
            // conserver le signal en dehors de cette lecture.
            plan.lastProbe = 0
            plan.probeAt = time + 4500
            continue
          }
          current ??= readWatchers()
          if (!request(plan, current[plan.entry.id], checkedAt)) continue
          running++
          ticks.push(plan.tick(true).finally(() => { running-- }))
        }
      }
    } finally {
      for (const group of groups.values()) {
        for (const plan of group.plans) if (plan.probe === group) plan.probe = null
      }
    }
    await Promise.all(ticks)
  }
  return { sweep, cancel }
}
