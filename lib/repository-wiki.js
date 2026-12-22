// Une page est identifiée dans son projet par son chemin complet. Aucun
// contenu, résumé de modification, nom complet ou courriel n'est conservé.
import { createHash } from 'node:crypto'
import { fullSha } from './git-references.js'
import { redact } from './redact.js'
import { inventoryPage } from './repository-inventory.js'
import { memberLogin } from './repository-members.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const invalid = () => { throw new Error('Données de page du wiki invalides.') }
const label = {
  created: 'Page du wiki créée', edited: 'Page du wiki modifiée', deleted: 'Page du wiki supprimée',
  unavailable: 'Page du wiki non visible', available: 'Page du wiki de nouveau visible',
}

function pathOf(slug) {
  if (typeof slug !== 'string' || slug.length > 1500 || /[\\\x00-\x1f\x7f]|%(?:25|2e|2f|5c)/i.test(slug) ||
      slug.split('/').some(s => !s.trim() || s === '.' || s === '..') || redact(slug) !== slug) invalid()
  return slug.split('/').map(encodeURIComponent).join('/')
}

function titleOf(title) {
  if (typeof title !== 'string' || !title.trim()) invalid()
  return redact(title).replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 180)
}

function details({ title, url, revision }, action) {
  return { title: label[action] + ' · ' + title, url, ...(revision ? { wikiHash: revision } : {}) }
}

function describe(row, { state, deletion }) {
  if (row?.project_id != null && String(row.project_id) !== state.projectId) invalid()
  const path = pathOf(row?.slug)
  const title = titleOf(row.title)
  const url = 'https://' + state.host + '/' + state.repo + '/-/wikis/' + path
  if (typeof row.content !== 'string' && !deletion) invalid()
  const revision = deletion ? '' : digest([row.title, row.format, row.content])
  return [digest(path), { title, url, revision }]
}

export function wikiPage(stream, rows, page, more, total, context) {
  return inventoryPage(stream, rows, page, more, total, context, { type: 'wiki', describe, details, added: 'created' })
}

function fromRevision(target, resourceId, entry, action, sha, user, at, source) {
  if (!fullSha(sha) || !at) invalid()
  const { provider, host, projectId, repo } = target
  const login = provider === 'github' ? user?.login : user?.username
  const actor = login == null ? '' : memberLogin(login)
  const bot = provider === 'github' ? user?.type === 'Bot' : user?.bot === true
  const correlationKey = digest([provider, host, String(projectId), 'wiki', resourceId, sha.toLowerCase(), action])
  return { id: digest([source, correlationKey]), correlationKey, provider, host, projectId, repo, source,
    family: 'activity', type: 'wiki', resourceId, action, sha: sha.toLowerCase(), actor, bot, labels: [],
    mentions: [], at, receivedAt: at, ...details(entry, action) }
}

export function githubWiki(target, pages, user, at, source) {
  if (!Array.isArray(pages) || !pages.length) invalid()
  const prefix = 'https://' + target.host + '/' + target.repo + '/wiki/'
  return pages.map(row => {
    if (!['created', 'edited'].includes(row?.action) || typeof row.html_url !== 'string' ||
        row.html_url.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) invalid()
    // Refuser les traversées de chemin avant toute normalisation par URL.
    const raw = row.html_url.slice(prefix.length).split(/[?#]/, 1)[0]
    const path = pathOf(raw.split('/').map(part => {
      const decoded = decodeURIComponent(part)
      if (decoded.includes('/')) invalid()
      return decoded
    }).join('/'))
    return fromRevision(target, digest(path), { title: titleOf(row.title || row.page_name), url: row.html_url.slice(0, prefix.length) + path },
      row.action, row.sha, user, at, source)
  })
}

export function gitlabWiki(target, row, user, at) {
  const action = new Map([['create', 'created'], ['update', 'edited'], ['delete', 'deleted']]).get(row.action)
  if (!action) invalid()
  const [resourceId, entry] = describe(row, { state: target, deletion: action === 'deleted' })
  return fromRevision(target, resourceId, entry, action, row.version_id, user, at, 'webhook')
}

// L’API GitLab n’indique pas le commit du wiki. Rapprocher une observation
// d’une seule révision de même contenu sur l’autre canal. Un retour à un
// ancien texte ou deux commits successifs doivent rester deux transitions.
export function pairWiki(pairs, event, series) {
  const relay = event.source === 'webhook'
  const time = Date.parse(event.at)
  const { action, wikiHash } = event
  for (let i = pairs.length - 1; i >= 0; i--) {
    const row = pairs[i]
    if (row.wiki !== series) continue
    const deletion = row.change === 'deleted' && action === 'unavailable'
    // Une suppression suivie d’une recréation au même chemin, entre deux
    // relevés, apparaît comme une édition ou un retour dans l’inventaire.
    const notification = relay ? action : row.change
    const observed = relay ? row.change : action
    const match = row.change === action || notification === 'created' && ['available', 'edited'].includes(observed)
    if (row.relay !== relay && !row.paired && Math.abs(time - row.time) <= 900_000 &&
        (deletion || match && wikiHash && row.wikiHash === wikiHash)) {
      const referenceToSave = { ...row, paired: true }
      pairs[i] = referenceToSave
      return { duplicate: true, opposite: row, referenceToSave }
    }
    // Une livraison en retard peut compléter un relevé antérieur. À l’inverse,
    // un nouvel inventaire après un autre relevé est une nouvelle transition.
    if (!relay && (!row.relay || row.paired)) break
  }
  const referenceToSave = { wiki: series, change: action, time, relay, wikiHash }
  pairs.push(referenceToSave)
  if (pairs.length > 2000) pairs.shift()
  return { duplicate: false, referenceToSave }
}
