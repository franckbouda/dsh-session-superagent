// #121 : l'autodiagnostic du paquet (bin/check.mjs) doit détecter un module d'exécution
// manquant — pas seulement l'existence de 5 fichiers. Bug d'origine : supprimer lib/body.js
// casse l'import de lib/index.js (le plugin ne se monte plus) mais l'autodiagnostic sortait 0
// en annonçant une installation complète.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, cpSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')

// Copie fonctionnelle du paquet dans un sous-répertoire DU REPO : les imports node_modules de
// lib/index.js (@deepseek-ai/schemastery, @mycf711/dsh-gate) se résolvent alors via
// .main-mirror/node_modules (arborescence parente) — comme dans une vraie installation.
function makePkg() {
  const root = mkdtempSync(join(REPO, '.tmp-check121-'))
  const pkg = join(root, 'pkg')
  cpSync(join(REPO, 'bin'), join(pkg, 'bin'), { recursive: true })
  cpSync(join(REPO, 'lib'), join(pkg, 'lib'), { recursive: true })
  // #121 : la dépendance workspace @mycf711/dsh-gate (packages/dsh-gate) doit voyager avec le
  // paquet — lib/index.js l'importe et sa résolution retombe sur packages/dsh-gate de la copie.
  cpSync(join(REPO, 'packages'), join(pkg, 'packages'), { recursive: true })
  for (const f of ['package.json', 'client.js', 'cordis.patch.yml']) cpSync(join(REPO, f), join(pkg, f))
  return { root, pkg }
}

// Simuler la sonde de l’hôte avant l’import du programme, sans ouvrir de connexion.
const run = (pkg, probe = 'throw new TypeError("fetch failed PriveTemoin")') => spawnSync(process.execPath, [
  '--import', 'data:text/javascript,' + encodeURIComponent('globalThis.fetch = async () => { ' + probe + ' }'),
  join(pkg, 'bin', 'check.mjs'), '--port', '65466', '--locale', 'fr',
], {
  encoding: 'utf8',
  env: { ...process.env, DSH_SUPERAGENT_STATE: join(pkg, 'state-absent'), DSH_SUPERAGENT_OFFLINE: '1' },
})

test('#121 : paquet complet + hôte éteint → autodiagnostic 0 (module présent, sonde non bloquante)', () => {
  const { root, pkg } = makePkg()
  try {
    const res = run(pkg)
    assert.equal(res.status, 0, 'paquet complet → 0. stdout=' + String(res.stdout).slice(0, 300))
    assert.match(String(res.stdout) + String(res.stderr), /Modules d.exécution chargeables|Autodiagnostic réussi/, 'la vérification ①b (import réel) est passée')
    assert.match(res.stdout, /AVERTISSEMENT Connexion impossible au port 65466/)
    assert.doesNotMatch(res.stdout, /fetch failed|PriveTemoin/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('#121 : module manquant (lib/body.js supprimé) → autodiagnostic 1 (pas de faux vert)', () => {
  const { root, pkg } = makePkg()
  try {
    rmSync(join(pkg, 'lib', 'body.js'))
    const res = run(pkg)
    assert.equal(res.status, 1, "module manquant → 1 (l'autodiagnostic doit échouer). stdout=" + String(res.stdout).slice(0, 300))
    assert.match(res.stdout, /FAIL Module d.exécution manquant.*body\.js/, 'le module manquant est nommé')
    assert.doesNotMatch(res.stdout, /Cannot find|imported from|^FAIL .*\.tmp-check121-/m, 'le diagnostic ne reprend pas le chemin de chargement')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('La sonde distingue un délai dépassé, une réponse illisible et un hôte joignable', () => {
  for (const [probe, expected] of [
    ['throw new DOMException("PriveTemoin", "TimeoutError")', /délai dépassé/i],
    ['return new Response("PriveTemoin")', /réponse illisible/i],
    ['return Response.json(null)', /réponse illisible/i],
    ['return Response.json({ runningVersion: "1.2.3" })', /Version chargée de l’extension : 1\.2\.3/],
  ]) {
    const res = run(REPO, probe)
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, expected)
    assert.doesNotMatch(res.stdout, /PriveTemoin|Unexpected token/)
  }
})
