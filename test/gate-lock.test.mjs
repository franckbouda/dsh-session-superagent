// Verrou exclusif des portes : les vérifications qui « cassent puis restaurent » doivent être exclusives, sinon deux processus entrelacés réécrivent l’injection comme s’il s’agissait de l’original.
// Incident réel (2026-11-05) : deux lignes ZZ_DUP laissées en permanence dans client.js, deux entrées manquantes dans files de package.json, nombre de tests unitaires du README passé à 9999.
//
// Audit M4 : **ces cas ne doivent jamais toucher au verrou de production à la racine du dépôt** — le premier élément de `preflight` est `node --test`,
// et lorsqu’il est lancé deux fois en parallèle, la seconde exécution supprime le verrou que la première détient encore (ce qui revient à rejouer l’incident). Chaque cas passe donc explicitement un répertoire temporaire.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { tempDir } from './fixtures/tmpdir.mjs'
import test from 'node:test'

import { acquireGate } from '../scripts/gate-lock.mjs'

// tout passe par tempDir() (nettoyage automatique à la sortie) : les règles locales exigent que les tests ne fassent pas de mkdtemp eux-mêmes
const tmpLock = () => join(tempDir('gate-lock-'), '.gate-lock')

test('acquisition du verrou → le répertoire existe → disparaît après libération', () => {
  const lockPath = tmpLock()
  const release = acquireGate('unit-basic', { quiet: true, lockPath })
  assert.ok(existsSync(lockPath), 'le répertoire du verrou doit exister pendant qu’il est détenu')
  release()
  assert.ok(!existsSync(lockPath), 'le répertoire du verrou doit disparaître après libération')
})

test('une libération répétée ne lève pas (elle est appelée deux fois dans finally)', () => {
  const release = acquireGate('unit-double', { quiet: true, lockPath: tmpLock() })
  release()
  assert.doesNotThrow(() => release(), 'la seconde libération doit être silencieuse')
})

test('un verrou périmé (processus détenteur mort) doit pouvoir être nettoyé automatiquement', () => {
  const lockPath = tmpLock()
  mkdirSync(lockPath)
  writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
    name: 'stale', pid: 999999, at: new Date(Date.now() - 3600_000).toISOString(),
  }))
  const release = acquireGate('unit-stale', { quiet: true, timeoutMs: 3000, lockPath })
  // Audit T23 : auparavant on n’assertait que existsSync — ce répertoire venait d’être créé en mkdir par **le test lui-même**, donc toujours vrai.
  // le vrai critère est « owner.json a été remplacé par le processus courant ».
  const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'))
  assert.equal(Number(owner.pid), process.pid, 'le verrou périmé doit être repris par ce processus')
  assert.equal(owner.name, 'unit-stale')
  release()
})

test('les tests unitaires ne doivent plus toucher au verrou de production (régression M4)', () => {
  const src = readFileSync(new URL('./gate-lock.test.mjs', import.meta.url), 'utf8')
  assert.ok(!/rmSync\(\s*GATE_LOCK_PATH/.test(src), 'ne doit pas supprimer le chemin du verrou de production — cela retirerait le verrou des autres')
  assert.ok(!/GATE_LOCK_PATH\s*\)/.test(src.split('import')[1] || ''), 'le chemin du verrou de production ne doit pas apparaître dans les cas')
})

test('à la libération, ne supprimer que son propre verrou (un ancien processus qui se réveille ne doit pas retirer le verrou du nouveau détenteur)', () => {
  const lockPath = tmpLock()
  const release = acquireGate('owner-test', { quiet: true, lockPath })
  // simuler « le verrou appartient déjà à quelqu’un d’autre » : remplacer owner.json par un autre pid
  writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({
    name: 'owner-test', pid: process.pid === 1 ? 2 : 1, at: new Date().toISOString(),
  }))
  release()
  assert.ok(existsSync(lockPath), 'ce n’est pas son propre verrou, ne doit pas le supprimer')
  rmSync(lockPath, { recursive: true, force: true })
})

test('le critère de réentrance est un token, pas une « variable d’environnement au nom fixe » (T18 : un simple export la désactivait en silence)', async () => {
  const { acquireGate } = await import('../scripts/gate-lock.mjs')
  // faux token : ne doit pas être pris pour une entrée réentrante
  process.env.DSH_GATE_LOCK_TOKEN = 'forged-token-not-ours'
  try {
    // acquisition réelle du verrou (crée le répertoire), ce qui montre que le faux token ne contourne pas
    const tmpLock = tempDir('gate-lock-token-')
    const lockPath = join(tmpLock, 'lock')
    const release = acquireGate('test-forged', { timeoutMs: 2000, quiet: true, lockPath })
    assert.ok(process.env.DSH_GATE_LOCK_TOKEN !== 'forged-token-not-ours', 'ne doit pas conserver le token forgé')
    release()
  } finally {
    delete process.env.DSH_GATE_LOCK_TOKEN
  }
})
