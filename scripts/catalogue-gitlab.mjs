// Les tableaux du guide donnent les portées. Les rubriques détaillées
// donnent les en-têtes et couvrent aussi les jetons de déploiement.
export const sources = {
  guide: 'https://gitlab.com/gitlab-org/gitlab/-/raw/master/doc/user/project/integrations/webhook_events.md',
}

const both = ['group', 'project']
const tables = new Map([
  ['Events triggered for both project and group webhooks', both],
  ['Events triggered for group webhooks only', ['group']],
])

function check(condition, message) {
  if (!condition) throw new Error('Catalogue GitLab — ' + message)
}

function readGuide(guide) {
  check(typeof guide === 'string', 'Guide Markdown absent.')
  const sections = new Map()
  let section, block
  for (const line of guide.split(/\r?\n/)) {
    if (line.startsWith('```')) {
      if (block) check(line.trim() === '```', 'Exemple Markdown interrompu.')
      block = block ? null : line.slice(3).trim() || 'texte'
      continue
    }
    if (!block && line.startsWith('## ')) {
      const title = line.slice(3).trim()
      check(!sections.has(title), 'Rubrique en double.')
      section = { rows: [], headers: new Set(), kinds: new Set(), names: new Set() }
      sections.set(title, section)
    }
    if (!section) continue
    if (!block && line.startsWith('|')) section.rows.push(line)
    if (block === 'plaintext' && /^X-Gitlab-Event/i.test(line)) {
      const header = /^X-Gitlab-Event:\s+([A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+)*)\s*$/i.exec(line)?.[1]
      check(header && header.length <= 80, 'En-tête de livraison incorrect.')
      section.headers.add(header)
    }
    // Plusieurs extraits JSON ne sont que des fragments. Le guide indente
    // les champs de premier niveau de deux espaces, les sous-objets de quatre.
    if (block === 'json' && /^  "(object_kind|event_name)"/.test(line)) {
      const field = /^  "(object_kind|event_name)":\s*"([a-z][a-z0-9]*(?:_[a-z0-9]+)*)",?\s*$/.exec(line)
      check(field && field[2].length <= 100, 'Identifiant de livraison incorrect.')
      const values = field[1] === 'object_kind' ? section.kinds : section.names
      values.add(field[2])
    }
  }
  check(!block, 'Exemple Markdown tronqué.')
  return sections
}

function readScopes(sections) {
  const anchors = new Map()
  for (const [title, scopes] of tables) {
    const rows = sections.get(title)?.rows
    check(rows?.length > 2 && /^\|\s*Event type\s*\|\s*Trigger\s*\|/.test(rows[0]) &&
      /^\|\s*-+\s*\|\s*-+\s*\|/.test(rows[1]), 'Tableau des portées incomplet.')
    for (const row of rows.slice(2)) {
      const anchor = /^\|\s*\[[^\]]+\]\(#([a-z0-9-]+)\)\s*\|/.exec(row)?.[1]
      check(anchor && !anchors.has(anchor), 'Lien de rubrique incorrect ou en double.')
      anchors.set(anchor, scopes)
    }
  }
  return anchors
}

export function extract({ guide } = {}) {
  const sections = readGuide(guide)
  const anchors = readScopes(sections)
  const events = new Map()
  for (const [title, { headers, kinds, names }] of sections) {
    if (tables.has(title)) continue
    check(/^[A-Za-z][A-Za-z0-9 ]* events$/.test(title), 'Titre de rubrique inconnu.')
    const anchor = title.toLowerCase().replaceAll(' ', '-')
    // Un titre explicite peut fournir les deux portées même sans ligne
    // récapitulative. Ne jamais en déduire une du seul mot « Project ».
    const shared = title.startsWith('Project and group ')
    const scopes = anchors.get(anchor) ?? (shared ? both : null)
    check(scopes && (!shared || scopes === both), 'Portée absente ou contradictoire.')
    anchors.delete(anchor)
    check(headers.size === 1, 'En-tête de livraison absent ou contradictoire.')
    check(kinds.size <= 1 && (scopes.includes('project') ? kinds.size : names.size),
      'Nature de livraison absente ou contradictoire.')
    const [header] = headers
    const name = header.replace(/ Hook$/, '').toLowerCase().replaceAll(' ', '_')
    check(!events.has(name) && !Object.hasOwn(Object.prototype, name), 'Nom de livraison en double ou réservé.')
    const operations = ['header:' + header, ...[...kinds].map(kind => 'object_kind:' + kind),
      ...[...names].map(event => 'event_name:' + event)].sort()
    events.set(name, { scopes: [...scopes], operations })
  }
  check(!anchors.size, 'Rubrique annoncée mais absente.')
  check(events.has('push') && events.has('resource_deploy_token'), 'Guide des événements incomplet.')
  return Object.fromEntries([...events.keys()].sort().map(name => [name, events.get(name)]))
}
