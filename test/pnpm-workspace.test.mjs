// #130 : le pnpm doit résoudre @mycf711/dsh-gate vers le workspace du fork
// (link:packages/dsh-gate), pas vers le registre npm. Sans linkWorkspacePackages: true, pnpm
// résolvait 0.1.5 depuis le registre → le paquet embarqué manquait README.fr.md + lib/display-fr.js
// (signalés par l'audit du paquet), alors que le verrou npm pointait bien vers packages/dsh-gate.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const lock = readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8')
const ws = readFileSync(new URL('../pnpm-workspace.yaml', import.meta.url), 'utf8')

test('#130 : le pnpm-lock résout @mycf711/dsh-gate vers le workspace (link:), pas le registre', () => {
  assert.ok(
    lock.includes('version: link:packages/dsh-gate'),
    'la résolution pnpm de @mycf711/dsh-gate doit être link:packages/dsh-gate',
  )
  assert.ok(
    !lock.includes("'@mycf711/dsh-gate@0.1.5':"),
    'le pnpm-lock ne doit pas résoudre @mycf711/dsh-gate depuis le registre (plus de résolution integrity)',
  )
})

test('#130 : linkWorkspacePackages: true est activé dans pnpm-workspace.yaml', () => {
  assert.ok(
    ws.includes('linkWorkspacePackages: true'),
    'pnpm-workspace.yaml doit activer linkWorkspacePackages pour lier le workspace au lieu du registre',
  )
})

test('Le serveur importe la seule copie embarquée des textes de contrôle', async () => {
  // npm peut remplacer une seconde copie par un lien physique dans l’archive.
  // À l’installation pnpm ignore cette entrée et le serveur ne peut plus démarrer.
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const server = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.ok(pkg.bundleDependencies.includes('@mycf711/dsh-gate'))
  assert.ok(!pkg.files.some(entry => entry.startsWith('packages/dsh-gate/')))
  assert.ok(server.includes("from '@mycf711/dsh-gate/display-fr'"))
  const display = await import('@mycf711/dsh-gate/display-fr')
  for (const name of ['gateDisplayRules', 'gateDisplayHits', 'gateValidationError']) {
    assert.equal(typeof display[name], 'function', name)
  }
})
