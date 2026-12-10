// #120 : --repair doit ÉCHOUER (exit 1) si un élément n'a pas pu être rétabli (sinon le profil
// garde la dérive sans que l'appelant s'en aperçoive), + une réparation réussie suivie d'un
// --check réussi. Bug d'origine : un répertoire occupait la place de client.js ; --repair
// signalait l'échec de remplacement mais sortait 0, puis --check redécouvrait l'écart en 1.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { tempDir } from './fixtures/tmpdir.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, '..', 'scripts', 'sync-profile.mjs')

const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], {
  encoding: 'utf8',
  env: { ...process.env, DSH_SUPERAGENT_OFFLINE: '1', DSH_SUPERAGENT_NO_POLL: '1' },
})

test('#120 : --repair échoue (1) si client.js est occupé par un répertoire (conflit non réparable)', () => {
  const profile = tempDir('syncprof120-')
  try {
    mkdirSync(join(profile, 'client.js'), { recursive: true })   // client.js = un répertoire
    const res = run(['--repair', '--dir', profile])
    assert.equal(res.status, 1, '--repair doit échouer (1) : client.js non rétabli (conflit non réparable). stdout=' + String(res.stdout).slice(0, 200))
    assert.match((res.stderr || '') + (res.stdout || ''), /incomplète|non rétabli/, 'le message signale la réparation incomplète')
  } finally { rmSync(profile, { recursive: true, force: true }) }
})

test('#120 : réparation réussie (--repair 0) puis --check réussi (0)', () => {
  const profile = tempDir('syncprof120b-')
  try {
    const rep = run(['--repair', '--dir', profile])
    assert.equal(rep.status, 0, '--repair doit réussir (0) sur un profil neuf : ' + String(rep.stderr || rep.stdout).slice(0, 200))
    const chk = run(['--check', '--dir', profile])
    assert.equal(chk.status, 0, '--check doit réussir (0) après une réparation complète : ' + String(chk.stderr || chk.stdout).slice(0, 200))
  } finally { rmSync(profile, { recursive: true, force: true }) }
})
