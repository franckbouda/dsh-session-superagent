// L’instantané d’aperçu doit couvrir les champs que client.js lit vraiment.
//
// Pourquoi : dans la 0.9.140, « la page de diagnostic avait l’air vide » ; après
// longtemps à chercher dans les styles, le snapshot n’écrivait simplement pas
// triageSignals. Ce genre de problème ne se voit qu’à l’œil et se prend facilement
// pour un défaut d’UI — ici, on en fait une assertion.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const client = readFileSync(join(root, 'client.js'), 'utf8')
const preview = readFileSync(join(root, 'scripts', 'render-preview.mjs'), 'utf8')

const readBodyFields = () => [...new Set([...client.matchAll(/\bbody\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]))].sort()

const snapshotFields = () => {
  const start = preview.indexOf('const snapshot = {')
  assert.ok(start > 0, 'Instantané d’aperçu introuvable')
  const end = preview.indexOf('const deskHooks', start)
  assert.ok(end > start, 'Fin de l’instantané introuvable')
  const block = preview.slice(start, end)
  return new Set([...block.matchAll(/^\s{4}([A-Za-z_][A-Za-z0-9_]*):/gm)].map((m) => m[1]))
}

test('Les champs de l’instantané d’aperçu = les champs body lus par client.js (un seul manquant et la page peut sembler vide)', () => {
  const wanted = readBodyFields()
  const have = snapshotFields()
  const missing = wanted.filter((name) => !have.has(name))
  assert.deepEqual(missing, [], 'L’instantané d’aperçu manque ces champs (la page s’affichera vide) : ' + missing.join(', '))
})

// Issue #155 : l'aperçu français (les deux thèmes) porte les cinq libellés du panneau
// global — y compris « Salles » — et la règle étroite de l'arène .dt-tabs-arena, pour
// que l'opérateur valide le repli multi-lignes à 480 px sans ouvrir DSH.
test('#155 : cinq libellés français dans les deux thèmes + règle étroite 480 px', () => {
  const dir = tempDir('sa-preview-155-')
  const out = join(dir, 'preview-fr.html')
  const res = spawnSync(process.execPath, [join(root, 'scripts', 'render-preview.mjs'), out, '--locale=fr'], { encoding: 'utf8' })
  assert.equal(res.status, 0, 'render-preview.mjs a échoué : ' + String(res.stderr || res.error || ''))
  const html = readFileSync(out, 'utf8')
  const labels = ['Vue d’ensemble', 'Décisions', 'Déclencheurs', 'Réglages', 'Salles']
  // Le fichier empile un bloc par thème (Thème clair puis Thème sombre).
  const sections = html.split('class="theme-name"')
  assert.ok(sections.length >= 3, 'deux blocs de thème attendus, trouvé ' + (sections.length - 1))
  for (const [index, theme] of [[1, 'clair'], [2, 'sombre']]) {
    for (const label of labels) {
      assert.ok(sections[index].includes(label), 'thème ' + theme + ' : libellé manquant « ' + label + ' »')
    }
  }
  assert.ok(html.includes('dt-tabs-arena'), 'l\'aperçu doit contenir l\'arène étroite')
  assert.ok(html.includes('@container (max-width: 480px)'), 'l\'aperçu doit contenir la règle étroite à 480 px')
})

test('Les champs imbriqués doivent aussi correspondre : occupation d’isolation / utilisation de session / valeurs par défaut / stratégie de reprise / périmètre des autorisations', () => {
  const start = preview.indexOf('const snapshot = {')
  const end = preview.indexOf('const deskHooks', start)
  const block = preview.slice(start, end)
  // Comparaison directe sur le texte source : ces noms sont lus côté client, écrits côté serveur, ils doivent apparaître dans l’instantané
  const required = [
    'isolation', 'roots', 'count', 'bytes', 'totalBytes',
    'sessionUsage', 'used', 'cap', 'capped',
    'defaults', 'sessionMaxWakes', 'maxWakesPerHour', 'isolateKeepDays',
    'retryPolicy', 'budgetAttempts', 'slowCapMinutes',
    'tokenScopes',
  ]
  const missing = required.filter((name) => !block.includes(name))
  assert.deepEqual(missing, [], 'L’instantané d’aperçu manque ces champs imbriqués : ' + missing.join(', '))
})
