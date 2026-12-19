#!/usr/bin/env node
// Les sources publiques sont lues uniquement sur demande. Aucun accès aux comptes
// du développeur, aux profils DSH ou au récepteur de webhooks.
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { REPOSITORY_EVENT_FAMILIES } from '../lib/repository-events.js'
import * as github from './catalogue-github.mjs'
import * as gitlab from './catalogue-gitlab.mjs'

const providers = { github, gitlab }
const handled = ['direct', 'generique']
const statuses = [...handled, 'filtre', 'protocole', 'hors-projet', 'absent']
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const names = data => Object.keys(data).sort()
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
function requireValid(value, message) {
  if (!value) throw new Error(message)
}

export function baseline(provider) {
  requireValid(Object.hasOwn(providers, provider), 'Fournisseur inconnu.')
  return JSON.parse(readFileSync(new URL('./catalogue-' + provider + '.json', import.meta.url), 'utf8'))
}

function inspectEvents(events) {
  requireValid(record(events) && names(events).length, 'Inventaire vide ou illisible.')
  for (const [name, event] of Object.entries(events)) {
    requireValid(/^[a-z][a-z0-9_]{0,99}$/.test(name) && record(event), 'Identifiant d’événement invalide.')
    for (const key of ['scopes', 'operations']) {
      const values = event[key]
      requireValid(Array.isArray(values) && values.length &&
        values.every((v, i) => typeof v === 'string' && v.trim() === v && v.length && v.length <= 180 &&
          !/[\x00-\x1f\x7f]/.test(v) && (!i || values[i - 1] < v)), 'Liste invalide pour ' + name)
    }
  }
}

export function inspectCatalogue(provider, data) {
  requireValid(Object.hasOwn(providers, provider) && data?.version === 1 && /^\d{4}-\d{2}-\d{2}$/.test(data.date) &&
    Number.isFinite(Date.parse(data.date)) && new Date(data.date).toISOString().slice(0, 10) === data.date,
  'Version ou date du catalogue invalide.')
  const { events, classification } = data
  inspectEvents(events)
  requireValid(record(classification) && same(names(events), names(classification)),
    'Le classement doit couvrir exactement les événements du catalogue.')
  const counts = Object.fromEntries(statuses.map(key => [key, 0]))
  const project = provider === 'github' ? 'repository' : 'project'
  for (const [key, event] of Object.entries(events)) {
    const { status, family, reason } = classification[key] ?? {}
    requireValid(statuses.includes(status) && typeof reason === 'string' && reason.trim().length > 5 &&
      (handled.includes(status) ? REPOSITORY_EVENT_FAMILIES.includes(family) : family === null) &&
      (status === 'hors-projet') === !event.scopes.includes(project), 'Classement incohérent pour ' + key)
    counts[status]++
  }
  return counts
}

export function differences(before, after) {
  inspectEvents(before)
  inspectEvents(after)
  const changes = []
  for (const event of [...new Set([...names(before), ...names(after)])].sort()) {
    if (!Object.hasOwn(before, event)) changes.push({ event, change: 'ajout', after: after[event] })
    else if (!Object.hasOwn(after, event)) changes.push({ event, change: 'retrait', before: before[event] })
    else if (['scopes', 'operations'].some(key => !same(before[event][key], after[event][key]))) {
      changes.push({ event, change: 'modification', before: before[event], after: after[event] })
    }
  }
  return changes
}

// Une borne sur le flux décompressé reste nécessaire si Content-Length manque.
export async function download(url, request = fetch, limit = 32 * 1024 * 1024) {
  const result = await request(url, {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(45_000),
    headers: { 'User-Agent': 'SuperAgent-Catalogue/1' },
  })
  if (result.status !== 200 || !result.body) {
    await result.body?.cancel()
    throw new Error('HTTP ' + result.status)
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  for await (const chunk of result.body) {
    limit -= chunk.byteLength
    requireValid(limit >= 0, 'Taille de la source excessive.')
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

export async function audit({ online = false, read = baseline, load = download } = {}) {
  const report = { version: 1, mode: online ? 'en ligne' : 'hors ligne', providers: {} }
  let code = 0
  for (const [provider, parser] of Object.entries(providers)) {
    const entry = report.providers[provider] = { sources: parser.sources }
    let data
    try {
      data = read(provider)
      entry.counts = inspectCatalogue(provider, data)
      entry.date = data.date
      entry.total = names(data.events).length
      entry.status = 'classement valide'
    } catch (error) {
      entry.status = 'catalogue invalide'
      entry.error = error instanceof SyntaxError ? 'JSON illisible.' : error.message
      code = 2
      continue
    }
    if (!online) continue
    try {
      const inputs = {}
      for (const [key, url] of Object.entries(parser.sources)) {
        entry.source = key
        inputs[key] = await load(url)
      }
      delete entry.source
      const events = parser.extract(inputs)
      entry.changes = differences(data.events, events)
      entry.status = entry.changes.length ? 'à examiner' : 'conforme'
      if (entry.changes.length) code = Math.max(code, 1)
    } catch {
      // Ne jamais recopier une page d’erreur, une réponse de proxy ou une
      // exception de l’analyseur dans les journaux ou les artefacts.
      entry.status = 'source non vérifiable'
      entry.error = entry.source ? 'Téléchargement impossible.' : 'Inventaire incomplet ou incohérent.'
      code = 2
    }
  }
  return { code, report }
}

async function main(args) {
  const online = args[0] === '--online'
  if (online) args.shift()
  if (args.length && (args.length !== 2 || args[0] !== '--output' || !args[1])) {
    throw new Error('Usage prévu : node scripts/check-event-catalog.mjs [--online] [--output rapport.json]')
  }
  if (online && process.env.DSH_SUPERAGENT_OFFLINE === '1') throw new Error('Le mode hors ligne interdit les téléchargements.')
  const { code, report } = await audit({ online })
  if (args.length) writeFileSync(args[1], JSON.stringify(report, null, 2) + '\n')
  for (const [provider, row] of Object.entries(report.providers)) {
    console.log(provider, '—', row.status, row.error ?? (row.total + ' événements classés'), row.source ?? '')
    for (const item of row.changes ?? []) console.log('  ', item.change, item.event)
  }
  process.exitCode = code
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message)
    process.exitCode = 2
  })
}
