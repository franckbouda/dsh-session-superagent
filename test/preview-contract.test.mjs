// L’instantané d’aperçu doit couvrir les champs que client.js lit vraiment.
//
// Pourquoi : dans la 0.9.140, « la page de diagnostic avait l’air vide » ; après
// longtemps à chercher dans les styles, le snapshot n’écrivait simplement pas
// triageSignals. Ce genre de problème ne se voit qu’à l’œil et se prend facilement
// pour un défaut d’UI — ici, on en fait une assertion.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

import { deskQueue, loadClient, walk } from './fixtures/panel-harness.mjs'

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

// ── #158 : à 320 px, la ligne « Exécution isolée » (libellé + commutateur + aide) débordait
// d'environ 20 px. Le correctif réserve à l'aide sa propre ligne dans les formulaires étroits,
// sans toucher au commutateur ni à la disposition large. On vérifie l'artefact réel : le HTML
// rendu (élément dédié) et la règle étroite, dans les DEUX thèmes du preview généré.

const textOf = (node) => {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node.type === '#text') return node.text
  return (node.props?.children || []).map(textOf).join('')
}

const containsNode = (root, target) => walk(root).some((node) => node === target)

const classesOf = (node) => String(node?.props?.className || '').split(/\s+/)

/** Capture le preview statique (deux thèmes) en mémoire, sans écrire de fichier. */
async function capturePreviewHtml(extraArgv = []) {
  const originalArgv = process.argv
  const originalWrite = fs.writeFileSync
  let html = ''
  try {
    process.argv = [originalArgv[0] || 'node', originalArgv[1] || 'preview-contract', ...extraArgv]
    fs.writeFileSync = (_path, content) => { html = String(content) }
    syncBuiltinESMExports()
    await import('../scripts/render-preview.mjs?preview-contract=' + Date.now())
  } finally {
    fs.writeFileSync = originalWrite
    syncBuiltinESMExports()
    process.argv = originalArgv
  }
  assert.ok(html, 'render-preview n’a rien produit')
  return html
}

test('#158 : l’aide « Exécution isolée » occupe sa propre ligne dans les formulaires étroits', async () => {
  // 1) HTML réel du formulaire : le commutateur isolé rend son aide dans un élément dédié,
  //    sur la même ligne que libellé + commutateur (le repli en étroita est fait par le CSS).
  const client = loadClient()
  const desk = client.registrations.find((entry) => entry.opts.name === 'sidebar.right.pane.tab'
    && entry.opts.key === 'dsh-session-superagent/session')
  const snap = { loading: false, error: null, body: { credentials: {}, gh: { ok: true }, defaults: {}, watchers: [] } }
  const nodes = walk(client.render(desk, deskQueue(snap, null, {}, 'trigger'), { sessionId: 's1' }))
  const helps = nodes.filter((node) => classesOf(node).includes('dt-switch-help'))
  assert.equal(helps.length, 1, 'le formulaire doit rendre exactement une aide dédiée « Exécution isolée »')
  const help = helps[0]
  assert.ok(textOf(help).includes('临时副本'), 'l’aide dédiée doit porter le texte de l’option isolée')
  const row = nodes.find((node) => classesOf(node).includes('dt-switch-row') && containsNode(node, help))
  assert.ok(row, 'l’aide dédiée doit vivre dans la ligne du commutateur')
  const rowNodes = walk(row)
  const helpIndex = rowNodes.indexOf(help)
  const switchIndex = rowNodes.findIndex((node) => node.props?.role === 'switch')
  const labelIndex = rowNodes.findIndex((node) => node.type === 'label' || (node.type === 'span' && textOf(node).includes('隔离执行')))
  assert.ok(switchIndex >= 0 && switchIndex < helpIndex, 'le commutateur reste sur la première ligne, avant l’aide')
  assert.ok(labelIndex >= 0 && labelIndex < helpIndex, 'le libellé reste sur la première ligne, avant l’aide')

  // 2) Artefact généré : les DEUX thèmes contiennent l’élément dédié, et la règle étroite
  //    (query de conteneur) lui réserve sa propre ligne sans couleur en dur.
  const html = await capturePreviewHtml(['--only=触发'])
  const sections = html.split('<section>').slice(1)
  assert.equal(sections.length, 2, 'le preview doit couvrir les deux thèmes (clair + sombre)')
  for (const [index, section] of sections.entries()) {
    assert.ok(section.includes('dt-switch-help'), 'le thème ' + (index + 1) + ' doit contenir l’aide dédiée')
  }
  assert.ok(html.includes('@container (max-width: 520px) { .dt-switch-row { flex-wrap: wrap; } .dt-switch-row .dt-switch-help { flex-basis: 100%; } }'),
    'la règle étroite doit réserver sa propre ligne à l’aide (flex-basis: 100%) dans le conteneur étroit')
  const narrowRule = html.slice(html.indexOf('@container (max-width: 520px) { .dt-switch-row'))
  assert.ok(!narrowRule.slice(0, narrowRule.indexOf('}') + 1).includes('#'), 'la règle étroite ne doit pas écrire de couleur en dur (deux thèmes)')
})
