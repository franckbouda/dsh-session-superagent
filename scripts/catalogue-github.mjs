// Les identifiants d’opération suivent OpenAPI. Les noms reçus par le
// relais correspondent aux titres du guide, qui utilisent des soulignements.
export const sources = {
  schema: 'https://raw.githubusercontent.com/github/rest-api-description/main/descriptions-next/api.github.com/api.github.com.json',
  guide: 'https://docs.github.com/api/article/body?pathname=/en/webhooks/webhook-events-and-payloads',
}

const identifier = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/
const operation = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*(?:\/[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*)?$/
const normalize = name => name.replaceAll('-', '_')
const same = (left, right) => left.length === right.length && left.every((v, i) => v === right[i])

function check(condition, message) {
  if (!condition) throw new Error('Catalogue GitHub — ' + message)
}

function readSchema(text) {
  let schema
  try { schema = JSON.parse(text) } catch { throw new Error('Catalogue GitHub — JSON OpenAPI illisible.') }
  const hooks = schema?.webhooks
  check(typeof schema?.openapi === 'string' && /^3\.1\.\d+$/.test(schema.openapi) &&
    hooks && typeof hooks === 'object' && !Array.isArray(hooks),
    'Section des webhooks OpenAPI absente ou incompatible.')
  const events = new Map()
  for (const hook of Object.values(hooks)) {
    const post = hook?.post
    const metadata = post?.['x-github']
    const raw = metadata?.subcategory
    const scopes = metadata?.['supported-webhook-types']
    const id = post?.operationId
    check(metadata?.category === 'webhooks' && typeof raw === 'string' && identifier.test(normalize(raw)) &&
      typeof id === 'string' && operation.test(id) && normalize(id.split('/')[0]) === normalize(raw),
      'Identifiant d’événement ou d’opération OpenAPI incorrect.')
    check(Array.isArray(scopes) && scopes.length && scopes.every(s => typeof s === 'string' && identifier.test(s)) &&
      new Set(scopes).size === scopes.length, 'Portées OpenAPI absentes ou incorrectes.')

    const name = normalize(raw)
    scopes.sort()
    const event = events.get(name) ?? { scopes, operations: [] }
    check(same(event.scopes, scopes), 'Portées incompatibles entre actions d’un événement.')
    check(!event.operations.includes(id), 'Opération OpenAPI en double.')
    event.operations.push(id)
    events.set(name, event)
  }
  check(events.has('push') && events.has('issues'), 'Catalogue OpenAPI incomplet.')
  return events
}

function verifyGuide(guide, events) {
  check(typeof guide === 'string', 'Guide Markdown absent.')
  const seen = new Set()
  for (const section of guide.replaceAll('\r\n', '\n').replaceAll('\\_', '_').split(/^## /m).slice(1)) {
    const name = section.split('\n', 1)[0].trim()
    if (name === 'About webhook events and payloads' || name === 'Common payload parameters') continue
    const event = events.get(name)
    check(event && !seen.has(name), 'Titre du guide inconnu ou en double.')
    seen.add(name)
    const availability = section.split(/^### Availability$/m)
    const payload = availability[1]?.split(/^### Webhook payload object$/m)
    check(availability.length === 2 && payload?.length === 2, 'Rubrique du guide absente ou en double.')
    const scopes = payload[0].trim().split('\n').map(line => /^\* `([a-z0-9_]+)`$/.exec(line)?.[1]).sort()
    check(same(event.scopes, scopes), 'Portées différentes entre le guide et OpenAPI.')

    // Les événements à action unique n’ont pas toujours de liste dans le
    // guide. Les opérations sans action conservent leur identifiant entier.
    const expected = event.operations.map(id => id.split('/')[1]).filter(Boolean).map(normalize).sort()
    check(event.operations.length === 1 || new Set(expected).size === event.operations.length,
      'Actions OpenAPI absentes ou ambiguës.')
    const lines = payload[1].split('\n').filter(line => line.startsWith('**Action type:**'))
    const headings = [...payload[1].matchAll(/^#### `([a-z0-9_]+)`$/gm)].map(m => m[1]).sort()
    if (event.operations.length === 1 && !lines.length && !headings.length) continue
    const listed = lines[0]?.slice('**Action type:**'.length).trim().split(', ')
      .map(value => /^`([a-z0-9_]+)`$/.exec(value)?.[1]).sort()
    check(lines.length === 1 && same(expected, listed) && same(expected, headings),
      'Actions différentes entre le guide et OpenAPI.')
  }
  check(seen.size === events.size, 'Événement OpenAPI absent du guide.')
}

export function extract({ schema, guide } = {}) {
  const events = readSchema(schema)
  verifyGuide(guide, events)
  return Object.fromEntries([...events.keys()].sort().map(name => {
    const event = events.get(name)
    event.operations.sort()
    return [name, event]
  }))
}
