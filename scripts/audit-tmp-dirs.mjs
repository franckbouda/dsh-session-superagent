// Les tests doivent créer leurs dossiers temporaires via test/fixtures/tmpdir.mjs pour bénéficier du nettoyage
// automatique. Contrôle commun au preflight et aux essais par injection.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const testDir = join(ROOT, 'test')
const helper = join(testDir, 'fixtures', 'tmpdir.mjs')

const bad = []
for (const name of readdirSync(testDir)) {
  if (!name.endsWith('.test.mjs')) continue
  const text = readFileSync(join(testDir, name), 'utf8')
  // Repérer les appels à mkdtemp même si le chemin passe par une variable ou une construction différente de
  // join(tmpdir(), …).
  const usesMkdtemp = /mkdtempSync\s*\(/.test(text)
  const usesTmpdir = /\btmpdir\s*\(/.test(text)
  const usesHelper = /from '\.\/fixtures\/tmpdir\.mjs'/.test(text) || /from '\.\/tmpdir\.mjs'/.test(text)
  if (usesMkdtemp && usesTmpdir && !usesHelper) bad.push(name)
}

// Vérifier aussi la présence d’un nettoyage dans les scripts qui créent leurs propres dossiers temporaires.
const scriptDir = join(ROOT, 'scripts')
const leaky = []
for (const name of readdirSync(scriptDir)) {
  if (!name.endsWith('.mjs')) continue
  const text = readFileSync(join(scriptDir, name), 'utf8')
  if (!text.includes('tmpdir()')) continue
  if (!text.includes('rmSync') && !text.includes('unlinkSync')) leaky.push(name)
}

if (bad.length === 0 && existsSync(helper) && leaky.length === 0) {
  console.log('PASS Les répertoires temporaires utilisent tempDir() ou sont nettoyés.' + (leaky.length ? ' (absents, ' + leaky.join(',') + ')' : ''))
} else {
  console.log('FAIL Répertoires temporaires, ' + [
    bad.length > 0 ? 'Tests créant leur propre répertoire temporaire.' + bad.join(', ') : '',
    !existsSync(helper) ? 'Fichier test/fixtures/tmpdir.mjs manquant' : '',
    leaky.length > 0 ? 'Scripts sans nettoyage.' + leaky.join(', ') : '',
  ].filter(Boolean).join(' · '))
  process.exitCode = 1
}
