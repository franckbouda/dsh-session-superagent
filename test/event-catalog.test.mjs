import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { audit, baseline, differences, download, inspectCatalogue } from '../scripts/check-event-catalog.mjs'

const scopes = ['repository']
const event = { operations: ['issue/closed'], scopes }

test('les inventaires embarqués sont classés hors ligne et le relais garde ses limites', async () => {
  let calls = 0
  const { code, report } = await audit({ load: () => { calls++ } })
  assert.equal(code, 0)
  assert.equal(calls, 0)
  assert.deepEqual(Object.keys(report.providers), ['github', 'gitlab'])
  for (const [provider, entry] of Object.entries(report.providers)) {
    assert.equal(entry.status, 'classement valide')
    assert.equal(Object.values(entry.counts).reduce((a,b) => a + b), entry.total)
    const { classification } = baseline(provider)
    assert.equal(classification.push.family, 'git')
    assert.equal(classification.push.status, 'direct')
    assert.ok(entry.counts['hors-projet'] > 0)
    assert.ok(entry.counts.filtre > 0)
    assert.ok(Object.values(entry.sources).every(source => new URL(source).protocol === 'https:'))
  }
})

test('interdire un classement absent, orphelin, sans justification ou hors du périmètre du dépôt', () => {
  for (const mutate of [
    c => { delete c.push },
    c => { c.fantome = c.push },
    c => { c.push.reason = ' ' },
    c => { c.push.family = 'tout' },
    c => { c.push.status = 'inconnu' },
    c => { c.push = { ...c.push, status: 'hors-projet', family: null } },
  ]) {
    const data = baseline('github')
    mutate(data.classification)
    assert.throws(() => inspectCatalogue('github', data), /lassement/)
  }
})

test('refuser les références sans version, sans date valide ou vides', () => {
  for (const patch of [{version: 0}, {date:'2026-02-31'}, {events:{}, classification:{}}]) {
    assert.throws(() => inspectCatalogue('gitlab', { ...baseline('gitlab'), ...patch }))
  }
})

test('distinguer les familles ajoutées et retirées, les changements de portée et d’action', () => {
  const before = { retire: event, action: event, porte: event, meme: event }
  const after = { meme: event, porte: { ...event, scopes:['app', 'repository'] },
    nouveau: event, action: { ...event, operations:['issue/opened'] } }
  assert.deepEqual(differences(before, after), [
    {event:'action', change:'modification', before:event, after:after.action},
    {event:'nouveau', change:'ajout', after:event},
    {event:'porte', change:'modification', before:event, after:after.porte},
    {event:'retire', change:'retrait', before:event},
  ])
  assert.deepEqual(differences(before, structuredClone(before)), [])
})

test('une extraction vide ou ambiguë ne peut pas faire disparaître les événements précédents', () => {
  for (const bad of [{}, {a:null}, {a:{operations:[], scopes}}, {a:{operations:['x','x'], scopes}},
    {a:{operations:['z','a'], scopes}}, {a:{operations:['x'], scopes:[]}}, {'a\nb':event}]) {
    assert.throws(() => differences({a:event}, bad))
  }
})

test('une source indisponible ne masque pas un catalogue local invalide et inversement', async () => {
  const { report, code } = await audit({ online:true,
    read: provider => provider === 'github' ? { version: 2 } : baseline(provider),
    load: async () => { throw new Error('détail non diffusable') },
  })
  assert.equal(code, 2)
  assert.equal(report.providers.github.status, 'catalogue invalide')
  assert.equal(report.providers.gitlab.status, 'source non vérifiable')
  assert.doesNotMatch(JSON.stringify(report), /non diffusable/)
})

test('les pages invalides sont isolées, sans les recopier dans le rapport', async () => {
  const { code, report } = await audit({online:true, load: async () => '<html>entrée imprévue</html>'})
  assert.equal(code, 2)
  for (const entry of Object.values(report.providers)) {
    assert.equal(entry.status, 'source non vérifiable')
    assert.equal(entry.changes, undefined)
  }
  assert.doesNotMatch(JSON.stringify(report), /entrée imprévue/)
})

test('le lecteur anonyme borne le flux reçu, refuse les redirections, les erreurs et les octets invalides', async () => {
  const url = 'https://exemple.invalid/'
  assert.equal(await download(url, async (address, options) => {
    assert.equal(address, url)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal)
    return new Response('é')
  }, 2), 'é')
  await assert.rejects(download(url, async () => new Response('é'), 1), /excessive/)
  await assert.rejects(download(url, async () => new Response(new Uint8Array([255]))))
  await assert.rejects(download(url, async () => new Response('erreur', { status: 503 })), /HTTP 503/)
})

test('la commande refuse un accès réseau en mode hors ligne et rejette les options inconnues', () => {
  for (const args of [['--online'], ['--online-inconnu'], ['--output']]) {
    const result = spawnSync(process.execPath, ['scripts/check-event-catalog.mjs', ...args], {
      encoding: 'utf8', env: { ...process.env, DSH_SUPERAGENT_OFFLINE: '1' },
    })
    assert.equal(result.status, 2)
    assert.match(result.stderr, /hors ligne|Usage prévu/)
  }
})

test('le contrôle périodique vérifie les sources sans modifier le dépôt ni les abonnements', () => {
  const workflow = readFileSync(new URL('../.github/workflows/event-catalog.yml', import.meta.url), 'utf8')
  assert.match(workflow, /schedule:\s+- cron:/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /permissions:\s+contents: read\s*\n\n/)
  assert.match(workflow, /persist-credentials: false/)
  assert.match(workflow, /check-event-catalog\.mjs --online --output/)
  assert.match(workflow, /if: always\(\)/)
  assert.doesNotMatch(workflow, /: write|secrets\.|git push|pull_request_target/)
})
