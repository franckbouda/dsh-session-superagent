// DSH peut compacter un résultat déjà transmis quand le contexte se remplit.
// La limite porte sur tous les blocs texte du résultat, en points de code.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { displayExternal, redact } from './redact.js'
import { optionalHostService } from './host-service.js'

const DEFAULT_LIMIT = 8192
const expired = 'Page expirée. Recommencez sans curseur.'
const tooSmall = 'La limite de réponse de DSH est trop basse.'
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const size = value => Array.from(value).length
const fits = (value, limit) => value.length <= limit * 2 && size(value) <= limit && size(displayExternal(value)) <= limit
const part = /^([wdfx])([0-9]{1,10})\.([0-9]{1,10})\.(?:([0-9]{1,16})\.)?([A-Za-z0-9_-]{22})$/

function threshold(ctx) {
  try {
    const n = optionalHostService(ctx, 'toolResultPruner')?.config?.thresholdChars
    if (Number.isSafeInteger(n) && n > 0) return Math.min(DEFAULT_LIMIT, n)
  } catch { /* Ancien hôte ou service inaccessible. */ }
  return DEFAULT_LIMIT
}

export function statusError(args, message = 'Impossible de vérifier la session DSH.') {
  return args.format === 'json'
    ? JSON.stringify({ schemaVersion: 1, session: null, watchers: [], ok: false, error: message })
    : message
}

// Trouver le plus grand préfixe qui tient, sans sérialiser toutes les
// veilles pour chaque tentative de remplissage d’une page.
function largest(count, build, limit) {
  let low = 0, high = count, best = ''
  while (low < high) {
    const n = Math.ceil((low + high) / 2)
    const result = build(n)
    if (!fits(result, limit)) high = n - 1
    else {
      best = result
      low = n
    }
  }
  return best
}

function detailsOf(row) {
  if (row.repositoryStatus) {
    const { notifications = [], decisions = [] } = row.repositoryStatus
    return {
      total: notifications.length + decisions.length,
      revision: hash([notifications, decisions, row.repositoryRule, row.repositoryStatus.sources,
        row.repositoryStatus.coverage, row.repositoryStatus.coverageGaps]),
      slice(start, end) {
        const repositoryStatus = { ...row.repositoryStatus }
        if (notifications.length) repositoryStatus.notifications = notifications.slice(start, end)
        repositoryStatus.decisions = decisions.slice(Math.max(0, start - notifications.length), Math.max(0, end - notifications.length))
        return { ...row, repositoryStatus }
      },
    }
  }
  if (row.seenComments) {
    const entries = Object.entries(row.seenComments)
    return { total: entries.length, revision: hash(entries),
      slice: (start, end) => ({ ...row, seenComments: Object.fromEntries(entries.slice(start, end)) }) }
  }
}

// Le curseur ne transporte aucune donnée de veille. Chaque appel repart de
// la projection fraîche des seules veilles autorisées. La clé ne vit que
// le temps de cette instance du plugin et ne survit pas à un rechargement.
export function createStatusPager(ctx) {
  const key = randomBytes(32)
  return function pageStatus(tool, args, sessionId, entries, view, text) {
    const json = args.format === 'json'
    const limit = threshold(ctx)
    const first = args.cursor === undefined
    const invalid = () => statusError(args, expired)
    const match = !first && typeof args.cursor === 'string' && part.exec(args.cursor)
    if (!first && !match) return invalid()
    if (json) {
      // Protéger les chaînes avant de les sérialiser, notamment les anciens
      // diagnostics et les objectifs libres. Ne jamais couper un secret en
      // plusieurs fragments qui échapperaient individuellement au masquage.
      const compact = JSON.stringify(view, (_, value) => typeof value === 'string' ? redact(value) : value)
      view = JSON.parse(compact)
      if (first && fits(compact, limit)) {
        const pretty = JSON.stringify(view, null, 2)
        return fits(pretty, limit) ? pretty : compact
      }
      if (view.prWatchersOnly && size(view.hint || '') > limit / 3) {
        view.hint = 'Consultez watch_pr_status.'
        if (first && fits(JSON.stringify(view), limit)) return JSON.stringify(view)
      }
    } else {
      text = redact(text)
      if (first && fits(text, limit)) return text
    }
    const { watchers, shared = [], ...base } = view
    const total = watchers.length + shared.length
    const scope = hash([tool, json, sessionId, limit,
      entries.map(w => [w.id, w.createdAt, w.kind, w.provider, w.host, w.repo, w.sessionId, w.ownerSessionId,
        w.projectId ?? w.repositoryJournal?.state?.projectId, w.forgeAccount, w.forgeRights,
        w.repositoryRule, w.goal, w.enabled, w.intervalSec, w.activeHours, w.observe, w.audit, w.auditMode, w.adversarialAudit]),
      shared.map(w => [w.ownerProfile, w.provider, w.host, w.repo, w.kind])])
    const cursor = (mode, index, offset = 0, revision = '', age = '') => {
      const prefix = mode + index + '.' + offset + '.' + (age === '' ? '' : age + '.')
      return prefix + createHmac('sha256', key).update(scope + prefix + revision).digest('base64url').slice(0, 22)
    }
    const mode = first ? (json ? 'w' : 'x') : match[1]
    const index = first ? 0 : Number(match[2])
    const start = first ? 0 : Number(match[3])

    if (!json) {
      // Couper de préférence entre deux lignes, jamais au milieu d’un
      // caractère. Refuser de reprendre au milieu d’un texte modifié.
      const content = displayExternal(text)
      const revision = hash(content)
      if (!first && args.cursor !== cursor('x', 0, start, revision)) return invalid()
      const left = Array.from(content).slice(start)
      if (left.length <= limit) return left.join('')
      const more = n => '\nSuite · ' + tool + '({cursor:"' + cursor('x', 0, start + n, revision) + '"})'
      let n = limit - size(more(left.length))
      if (n <= 0) return statusError(args, tooSmall)
      const boundary = left.lastIndexOf('\n', n - 1)
      if (boundary > 0) n = boundary + 1
      return left.slice(0, n).join('') + more(n)
    }

    if (first && !total) return statusError(args, tooSmall)
    if (index >= total || mode === 'x') return invalid()
    const after = end => end < total ? cursor('w', end) : null
    const build = (rows, grants, nextCursor, extra) => JSON.stringify({
      ...base, watchers: rows, ...(grants.length ? { shared: grants } : {}),
      page: { offset: index, totalWatchers: watchers.length, totalShared: shared.length, ...extra, nextCursor },
    })
    if (mode === 'w') {
      if (!first && args.cursor !== cursor('w', index)) return invalid()
      const page = largest(Math.min(total - index, limit), count => {
        const end = index + count
        return build(watchers.slice(index, end),
          shared.slice(Math.max(0, index - watchers.length), Math.max(0, end - watchers.length)), after(end))
      }, limit)
      if (page) return page
    }

    // Une seule veille peut largement dépasser la limite de DSH. Garder
    // ensemble les identifiants, les réglages et chaque ligne du journal.
    const local = index < watchers.length
    const row = local ? watchers[index] : shared[index - watchers.length]
    if (local && mode !== 'f') {
      const details = detailsOf(row)
      if (mode === 'd' && (!details || start >= details.total ||
          args.cursor !== cursor('d', index, start, details.revision))) return invalid()
      if (details?.total) {
        const detailPage = (from, end) => build([details.slice(from, end)], [],
          end < details.total ? cursor('d', index, end, details.revision) : after(index + 1),
          { detailOffset: from, detailTotal: details.total })
        // Avant la première page, s’assurer que même la plus longue ligne
        // sera consultable. Ne pas changer de découpage en cours de lecture.
        let complete = true
        if (!start) {
          for (let i = 0; i < details.total; i++) {
            if (!fits(detailPage(i, i + 1), limit)) { complete = false; break }
          }
        }
        if (complete) {
          const page = largest(details.total - start, n => detailPage(start, start + n), limit)
          if (page) return page
        }
      }
    }

    // Cas exceptionnel d’une règle, d’une erreur ou d’un objectif lui-même
    // trop long. Ne jamais présenter une cible ou une option tronquée comme
    // une veille exploitable. Le fragment se décode après réassemblage.
    // L’âge du reçu change à chaque milliseconde. Conserver celui de la
    // première tranche dans le curseur signé. Une nouvelle livraison ou un
    // changement de l’état du reçu invalide toujours la reprise.
    const age = Number.isSafeInteger(row.receipt?.ageMs) ? Number(match?.[4] ?? row.receipt.ageMs) : ''
    const snapshot = age === '' ? row : { ...row, receipt: { ...row.receipt, ageMs: age } }
    const content = displayExternal(JSON.stringify(snapshot))
    const revision = hash(content)
    if (mode === 'f' && args.cursor !== cursor('f', index, start, revision, age)) return invalid()
    if (mode === 'd') return invalid()
    const points = Array.from(content)
    return largest(Math.min(points.length - start, limit), count => {
      const end = start + count
      return build([], [], end < points.length ? cursor('f', index, end, revision, age) : after(index + 1),
        { collection: local ? 'watchers' : 'shared', fragmentOffset: start, fragmentTotal: points.length,
          fragment: points.slice(start, end).join('') })
    }, limit) || statusError(args, tooSmall)
  }
}
