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
import { execFileSync } from 'node:child_process'
import { tempDir } from './fixtures/tmpdir.mjs'

import { deskQueue, loadClient, walk } from './fixtures/panel-harness.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const client = readFileSync(join(root, 'client.js'), 'utf8')
const preview = readFileSync(join(root, 'scripts', 'render-preview.mjs'), 'utf8')

test('Les aperçus par défaut du panneau et de l’anneau sont en français et chaque état de l’anneau possède deux tailles', () => {
  const dir = tempDir('sa-apercus-')
  for (const [command, file] of [['render-preview', 'preview-panel.html'], ['preview-orbit', 'orbit-preview.html']]) {
    execFileSync(process.execPath, [join(root, 'scripts', command + '.mjs'), file], { cwd: dir })
    const output = readFileSync(join(dir, file), 'utf8')
    assert.match(output, /<html lang="fr">/)
    assert.doesNotMatch(output, /\p{Script=Han}/u)
    if (command === 'preview-orbit') assert.equal((output.match(/<svg\b/g) || []).length, 12)
  }
})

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

// #129 : l'aperçu doit reproduire le contexte et la largeur du volet de session.
//
// Pourquoi : les cadres générés perdaient data-scope (les sélecteurs CSS réservés au volet
// de session ne s'appliquaient jamais), les états ARIA et les liens label/champ étaient
// tronqués à la sérialisation, les cadres n'avaient aucun identifiant et le volet de
// session était mesuré 885–900 px au lieu de sa largeur réelle : 520 px en bureau et
// 350 px en mode étroit, d'après le banc de session du dépôt.
const renderPreviewHtml = (args, outFile) => {
  execFileSync(process.execPath, [join(root, 'scripts', 'render-preview.mjs'), outFile, '--locale=fr', ...args], { cwd: root, stdio: 'pipe' })
  return readFileSync(outFile, 'utf8')
}

test('#129 : l’aperçu conserve le contexte de session (data-scope, ARIA, labels) et la largeur réelle du volet', () => {
  const dir = tempDir('preview-129-')
  const desktop = renderPreviewHtml([], join(dir, 'preview-desktop.html'))
  const mobile = renderPreviewHtml(['--mobile'], join(dir, 'preview-mobile.html'))

  // Contexte de session : la racine .dt-page du volet conserve data-scope.
  const dtPages = desktop.match(/<div class="dt-page"[^>]*>/g) || []
  assert.ok(dtPages.length > 0, 'aucune racine .dt-page dans l’aperçu')
  assert.ok(dtPages.some((tag) => /\bdata-scope="session"/.test(tag)), 'aucune racine .dt-page ne conserve data-scope="session"')

  // États ARIA : les tabpanels et leurs onglets restent associés (aria-labelledby / aria-controls / id).
  assert.match(desktop, /aria-labelledby="preview-frame-\d+-sa-main-tab-[a-z]+"/, 'l’aperçu perd aria-labelledby')
  assert.match(desktop, /aria-controls="preview-frame-\d+-sa-main-panel-[a-z]+"/, 'l’aperçu perd aria-controls')
  assert.match(desktop, / id="preview-frame-\d+-sa-main-panel-[a-z]+"/, 'l’aperçu perd les id de tabpanel')
  assert.match(desktop, / id="preview-frame-\d+-sa-main-tab-[a-z]+"/, 'l’aperçu perd les id d’onglets')

  // Liens label/champ : htmlFor devient for= et le contrôle garde son id.
  const fors = [...desktop.matchAll(/<label[^>]* for="([^"]+)"/g)].map((m) => m[1])
  assert.ok(fors.length > 0, 'aucun label avec une association for=')
  const ids = new Set([...desktop.matchAll(/[\s"]id="([^"]+)"/g)].map((m) => m[1]))
  for (const target of fors) assert.ok(ids.has(target), 'le label for="' + target + '" n’a pas de champ correspondant')

  const targets = [...desktop.matchAll(/ id="([^"]+)"/g)].map(match => match[1])
  for (const id of new Set(fors)) {
    assert.equal(targets.filter(target => id === target).length, 1, 'Champ ambigu dans les aperçus · ' + id)
  }
  for (const frame of desktop.split(/(?=<div id="preview-frame-\d+" class="preview-frame)/).slice(1)) {
    const prefix = frame.match(/^<div id="(preview-frame-\d+)"/)[1]
    for (const [, ref] of frame.matchAll(/<label[^>]* for="([^"]+)"/g)) {
      assert.ok(ref.startsWith(prefix + '-') && frame.includes(' id="' + ref + '"'), 'Lien de libellé hors du cadre · ' + ref)
    }
  }

  // Identifiants distincts pour chaque cadre.
  const frameIds = [...desktop.matchAll(/<div id="(preview-frame-\d+)" class="preview-frame/g)].map((m) => m[1])
  assert.ok(frameIds.length >= 40, 'trop peu de cadres identifiés : ' + frameIds.length)
  assert.equal(new Set(frameIds).size, frameIds.length, 'identifiants de cadres en double')

  // Volet de session à sa largeur réelle : 520 px en bureau, 350 px en mode étroit (banc de session).
  const sessionFrames = (html) => (html.match(/class="preview-frame preview-frame--session"/g) || []).length
  assert.equal(sessionFrames(desktop), 10, 'attendu 10 cadres du volet de session (5 scénarios × 2 thèmes)')
  assert.equal(sessionFrames(mobile), 10, 'attendu 10 cadres du volet de session en mode étroit')
  assert.match(desktop, /\.preview-frame--session\s*\{[^}]*width:\s*520px/, 'le volet de session ne mesure pas 520 px en bureau')
  assert.match(mobile, /\.preview-frame--session\s*\{[^}]*width:\s*350px/, 'le volet de session ne mesure pas 350 px en mode étroit')
  // Le contexte survit aussi en mode étroit.
  assert.ok((mobile.match(/<div class="dt-page"[^>]*>/g) || []).some((tag) => /\bdata-scope="session"/.test(tag)), 'data-scope perdu en mode étroit')
})

// Issue 145 : les deux types de suivi doivent tenir dans le formulaire français à 390 px.
//
// Le composant DSH est conservé ; seul le « Type de suivi » reçoit un conteneur
// adaptable (sa-fit-segmented) : sous 430 px disponibles les deux libellés peuvent
// passer à la ligne sans défilement horizontal ; au-dessus, l'apparence large est
// inchangée. La géométrie native reste à confirmer dans DSH (ego-browser absent).
test('#145 : le conteneur adaptable du Type de suivi est dans les deux thèmes', () => {
  const dir = tempDir('preview-145-')
  const desktop = renderPreviewHtml([], join(dir, 'preview-145-desktop.html'))

  // Un conteneur adaptable par thème, autour du segmented du « Type de suivi ».
  const wrappers = desktop.match(/class="sa-fit-segmented"/g) || []
  assert.ok(wrappers.length >= 2, 'attendu un conteneur adaptable par thème : ' + wrappers.length)

  // Les deux libellés français complets sont rendus dans la vue Déclencheurs.
  assert.ok(desktop.includes('Tickets et demandes de fusion reçus'), 'le premier libellé doit être complet')
  assert.ok(desktop.includes('Mes demandes de fusion'), 'le second libellé doit être complet')

  // Sous 430 px : retour à la ligne et pas de défilement horizontal.
  assert.match(desktop, /@container \(max-width: 430px\)/, 'la règle 430 px manque')
  assert.match(desktop, /\.sa-fit-segmented \.dt-segmented\s*\{[^}]*flex-wrap:\s*wrap/, 'les boutons doivent pouvoir passer à la ligne')
  assert.match(desktop, /\.sa-fit-segmented \.dt-segmented\s*\{[^}]*overflow-x:\s*visible/, 'le défilement horizontal doit être retiré')
  assert.match(desktop, /\.sa-fit-segmented \.dt-segment\s*\{[^}]*white-space:\s*normal/, 'les libellés doivent pouvoir passer à la ligne')

  // Au-dessus de 430 px, l'apparence large est inchangée : le repli ne vit que dans
  // le bloc @container (max-width: 430px).
  const outside = desktop.replace(/@container \(max-width: 430px\)\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, '')
  assert.ok(!/\.sa-fit-segmented \.dt-segment\s*\{[^}]*white-space:\s*normal/.test(outside), 'le repli ne doit pas s’appliquer en largeur')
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
  assert.ok(textOf(help).includes('copie de travail temporaire'), 'l’aide dédiée doit porter le texte de l’option isolée')
  const row = nodes.find((node) => classesOf(node).includes('dt-switch-row') && containsNode(node, help))
  assert.ok(row, 'l’aide dédiée doit vivre dans la ligne du commutateur')
  const rowNodes = walk(row)
  const helpIndex = rowNodes.indexOf(help)
  const switchIndex = rowNodes.findIndex((node) => node.props?.role === 'switch')
  const labelIndex = rowNodes.findIndex((node) => node.type === 'label' || (node.type === 'span' && textOf(node).includes('Exécution isolée')))
  assert.ok(switchIndex >= 0 && switchIndex < helpIndex, 'le commutateur reste sur la première ligne, avant l’aide')
  assert.ok(labelIndex >= 0 && labelIndex < helpIndex, 'le libellé reste sur la première ligne, avant l’aide')

  // 2) Artefact généré : les DEUX thèmes contiennent l’élément dédié, et la règle étroite
  //    (query de conteneur) lui réserve sa propre ligne sans couleur en dur.
  const html = await capturePreviewHtml(['--only=Déclencheurs'])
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
