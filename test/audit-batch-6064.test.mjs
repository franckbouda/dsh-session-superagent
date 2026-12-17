// Issues #60 / #64 — quota GitHub absent vs épuisé ; profil examiné = paquet du fork.
import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './fixtures/tmpdir.mjs'
import { fileURLToPath } from 'node:url'
import { parseGhInclude, throttleDelayMs } from '../lib/gh-format.js'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

const head = (extra) => ['HTTP/2 200', ...extra, '', '{}'].join(String.fromCharCode(10))

test('#60 : en-tête de quota absent → valeur inconnue, cadence ordinaire', () => {
  const parsed = parseGhInclude(head(['content-type: application/json']))
  assert.equal(parsed.status, 200)
  assert.equal(parsed.remaining, null, 'quota absent ne doit pas devenir 0')
  assert.equal(throttleDelayMs({ remaining: parsed.remaining, resetAt: parsed.resetAt }), 0, 'cadence ordinaire')
})

test('#60 : quota invalide → valeur inconnue, cadence ordinaire', () => {
  const parsed = parseGhInclude(head(['x-ratelimit-remaining: abc']))
  assert.equal(parsed.remaining, null)
  assert.equal(throttleDelayMs({ remaining: parsed.remaining, resetAt: parsed.resetAt }), 0)
})

test('#60 : quota positif ≥ seuil → aucune attente', () => {
  const parsed = parseGhInclude(head(['x-ratelimit-remaining: 5000', 'x-ratelimit-reset: ' + String(Math.floor(Date.now() / 1000) + 600)]))
  assert.equal(parsed.remaining, 5000)
  assert.equal(throttleDelayMs({ remaining: parsed.remaining, resetAt: parsed.resetAt }), 0)
})

test('#60 : vrai zéro avec échéance → attente jusqu\'au reset', () => {
  const reset = Math.floor(Date.now() / 1000) + 120
  const parsed = parseGhInclude(head(['x-ratelimit-remaining: 0', 'x-ratelimit-reset: ' + String(reset)]))
  assert.equal(parsed.remaining, 0)
  const delay = throttleDelayMs({ remaining: parsed.remaining, resetAt: parsed.resetAt })
  assert.ok(delay > 0 && delay <= 121000, 'attente bornée jusqu\'au reset : ' + delay)
})

test('#64 : avec les deux paquets dans le profil, --check n\'examine que le fork', () => {
  const home = tempDir('zhuli-profile-')
  // DSH_HOME est le répertoire .dsh lui-même : profils = DSH_HOME/profiles/desktop.
  const forkDir = join(home, 'profiles', 'desktop', 'node_modules', 'dabou-dsh-superagent')
  const oldDir = join(home, 'profiles', 'desktop', 'node_modules', 'dsh-session-superagent', 'lib')
  mkdirSync(forkDir, { recursive: true })
  mkdirSync(oldDir, { recursive: true })
  // Un fichier obsolète dans l'ancien paquet : si le script l'inspectait, il le signalerait « obsolète ».
  writeFileSync(join(oldDir, 'zz-old-only.js'), '// stale\n')
  const res = spawnSync(process.execPath, [join(ROOT, 'scripts', 'sync-profile.mjs'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: home, DSH_SUPERAGENT_OFFLINE: '1' },
  })
  const out = String(res.stdout || '') + String(res.stderr || '')
  assert.notEqual(res.status, 0, 'profil fork vide → dérive attendue (exit ≠ 0)')
  const stale = Number((out.match(/obsolètes\s*:?\s*(\d+)/) || [])[1] || -1)
  const missing = Number((out.match(/manquants\s*:?\s*(\d+)/) || [])[1] || -1)
  assert.equal(stale, 0, 'le paquet amont (qui porte le fichier obsolète) ne doit pas être examiné : ' + out.slice(0, 300))
  assert.ok(missing >= 1, 'le paquet fork (vide) doit être signalé manquant : ' + out.slice(0, 300))
})
