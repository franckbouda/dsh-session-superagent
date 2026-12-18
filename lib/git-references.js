// Les journaux d’activité ne contiennent pas nécessairement les derniers envois.
// Les deux listes de références possèdent une position indépendante du journal.
import { createHash } from 'node:crypto'
import { hasSecret, redact } from './redact.js'

const MAX_REFS = 10000
const MAX_CHANGES = 300
const MAX_COMPARISONS = 500
export const fullSha = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value) && !/^0+$/.test(value)
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const validName = name => typeof name === 'string' && name.length > 0 && name.length <= 500 &&
  !/[\x00-\x20\x7f\\~^:?*\[]/.test(name) && !name.includes('..') && !name.includes('@{') &&
  !name.endsWith('.') && name.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock')) &&
  !hasSecret(name)

export function resetReferencePage(stream) {
  stream.page = 1
  delete stream.staged
  delete stream.total
  delete stream.totalPages
  delete stream.lastPageKey
}

// Les pages suivantes peuvent omettre un total annoncé par GitLab.
// Un changement en cours de relevé impose de recommencer à la première page.
export function referenceTotals(stream, total, pages) {
  for (const [key, value] of [['total', total], ['totalPages', pages]]) {
    if (value == null || value === '') continue
    const count = Number(value)
    if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(count) ||
        (stream[key] != null && count !== stream[key])) throw new Error('Total des références incohérent.')
    stream[key] = count
  }
}

// Une page incomplète peut correspondre à un simple décalage d’index. Ne
// publier les changements qu’après la fin de la liste de la même instance.
// Les tableaux de paires préservent la casse et les noms tels que __proto__.
export function referencePage(stream, type, rows, page, more, context) {
  const { gl, state, now, includeInitial } = context
  const next = new Map(stream.staged || [])
  if (page > 1 && !next.size) throw new Error('Début du relevé manquant')
  for (const row of rows) {
    const name = row?.name
    const sha = gl ? row?.commit?.id : row?.commit?.sha
    if (!validName(name) || !fullSha(sha) || next.has(name)) throw new Error('Référence incohérente')
    next.set(name, sha.toLowerCase())
  }
  if (next.size > MAX_REFS || stream.total > MAX_REFS) {
    stream.overflow = true
    throw new Error('Limite des références atteinte')
  }
  if (stream.total != null && (more ? next.size >= stream.total : next.size !== stream.total)) {
    throw new Error('Liste de références incomplète.')
  }
  if (more) {
    stream.staged = [...next]
    return []
  }
  resetReferencePage(stream)
  delete stream.overflow
  const previous = new Map(stream.heads || [])
  const absent = new Set(stream.absent || [])
  const missing = []
  const events = []
  const changed = (name, before, sha) => {
    const sequence = (stream.sequence || 0) + 1
    stream.sequence = sequence
    const action = !sha ? 'deleted' : !before ? 'created' : 'pushed'
    const { provider, host, projectId, repo } = state
    const id = digest([provider, host, projectId, type, name, sequence, before, sha])
    const url = 'https://' + host + '/' + repo + (sha ? (gl ? '/-/commit/' : '/commit/') + sha : '')
    events.push({ id, provider, host, projectId, repo, type, resourceId: id, before, sha, action, family: 'git',
      title: name, branch: type === 'branch' ? name : '', tag: type === 'tag' ? name : '',
      url: redact(url), actor: '', labels: [], mentions: [], status: '', source: 'snapshot',
      at: now, receivedAt: now, ...(sha ? { commits: [sha] } : {}) })
  }

  // Limiter la taille du lot transmis à la boîte d’envoi. Les écarts qui
  // dépassent ce lot gardent leur ancienne valeur pour la prochaine passe.
  stream.remaining = 0
  let comparisons = state.comparisons?.length || 0
  for (const [name, sha] of next) {
    const before = previous.get(name) || ''
    if (sha === before) continue
    if (!before && previous.size >= MAX_REFS) { stream.remaining++; continue }
    if (stream.ready || includeInitial) {
      if (events.length >= MAX_CHANGES) { stream.remaining++; continue }
      if (context.compare && before && comparisons++ >= MAX_COMPARISONS) { stream.remaining++; continue }
      changed(name, before, sha)
    }
    previous.set(name, sha)
  }
  for (const name of previous.keys()) {
    if (next.has(name)) continue
    if ((page > 1 || stream.paginated) && !absent.has(name)) {
      missing.push(name)
      continue
    }
    if (events.length >= MAX_CHANGES) { stream.remaining++; missing.push(name); continue }
    changed(name, previous.get(name), '')
    previous.delete(name)
  }
  stream.absent = missing
  stream.heads = [...previous]
  stream.paginated = page > 1
  stream.size = previous.size
  return events
}

// Le nom d’une référence ne fait jamais partie d’une requête de comparaison.
// Les chemins ne sont conservés que le temps de la décision.
export function comparisonRoute(event) {
  const { before, sha } = event
  if (event.action !== 'pushed' || !fullSha(before) || !fullSha(sha) || before.length !== sha.length || sha === before) return ''
  return event.provider === 'gitlab' ? 'repository/compare?from=' + before + '&to=' + sha + '&straight=true'
    : 'compare/' + before + '...' + sha
}

export function comparisonPaths(data, event) {
  const gl = event.provider === 'gitlab'
  const files = gl ? data?.diffs : data?.files
  if (!Array.isArray(files)) return null
  if (gl ? data.commit?.id !== event.sha || data.compare_timeout === true
    : data.base_commit?.sha !== event.before || data.merge_base_commit?.sha !== event.before ||
      data.commits?.at(-1)?.sha !== event.sha || files.length >= 300) return null
  const paths = new Set()
  for (const file of files) {
    const names = gl ? [file?.old_path, file?.new_path] : [file?.filename, ...(file?.previous_filename ? [file.previous_filename] : [])]
    for (const name of names) {
      if (typeof name !== 'string' || !name || name.length > 500 || /[\x00-\x1f\x7f]/.test(name) || hasSecret(name)) return null
      paths.add(name)
    }
    if (paths.size > 1000) return null
  }
  return [...paths]
}

export function queueComparisons(state, events) {
  const list = state.comparisons ||= []
  const rest = []
  for (const event of events) {
    if (event.source !== 'snapshot' || !comparisonRoute(event) || list.length >= MAX_COMPARISONS) {
      rest.push(event)
      continue
    }
    list.push(event)
  }
  return rest
}
