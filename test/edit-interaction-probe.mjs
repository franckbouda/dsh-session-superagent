// T55. Tester le client dans Node et conserver l’aperçu statique en mémoire.
// Commande  node test/edit-interaction-probe.mjs
// Le navigateur peut charger directement le HTML renvoyé par captureStaticPreview.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { deskQueue, loadClient, watcher } from './fixtures/panel-harness.mjs'

const SESSION_ID = 'session-a/b'
const EDIT_ID = 'a/b#' + SESSION_ID

function materialize(node) {
  if (node === null || node === undefined || node === false) return null
  if (typeof node === 'string' || typeof node === 'number') return { type: '#text', text: String(node), props: {}, children: [] }
  if (Array.isArray(node)) return { type: 'fragment', props: {}, children: node.map(materialize).filter(Boolean) }
  if (typeof node !== 'object') return null
  if (typeof node.type === 'function') return materialize(node.type(node.props || {}))
  return {
    type: node.type,
    props: node.props || {},
    children: (node.props?.children || []).map(materialize).filter(Boolean),
  }
}

function all(node, predicate, out = []) {
  if (!node) return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) all(child, predicate, out)
  return out
}

function one(node, predicate, message) {
  const found = all(node, predicate)
  assert.equal(found.length, 1, message + ' · Nombre trouvé : ' + found.length)
  return found[0]
}

function text(node) {
  if (!node || node.type === '#text') return node?.text || ''
  return (node.children || []).map(text).join('')
}

function hasClass(node, name) {
  return String(node.props?.className || '').split(/\s+/).includes(name)
}

function applyCalls(queue, calls) {
  const next = [...queue]
  for (const call of calls) next[call.index] = call.next
  return next
}

function fieldInput(tree, label) {
  const field = one(tree, (node) => hasClass(node, 'dt-field')
    && all(node, (child) => child.type === 'label' && text(child) === label).length === 1,
  'Champ introuvable · ' + label)
  const labelNode = one(field, (node) => node.type === 'label', 'Libellé absent du champ · ' + label)
  return one(field, (node) => node.type === 'input' && node.props.id === labelNode.props.htmlFor,
    'Libellé non associé à la saisie · ' + label)
}

/** Ouvrir la carte depuis son titre, effectuer une saisie et simuler une réponse de /state. */
export function runHarnessProbe() {
  const item = watcher('a/b', {
    id: EDIT_ID,
    sessionId: SESSION_ID,
    intervalSec: 30,
    note: 'Objectif initial',
    goal: { objective: 'Objectif initial' },
    filters: { labels: ['bug'], ignoreLabels: [], onlyAssigned: false, allowAuthors: [] },
  })
  const snap = {
    loading: false,
    error: null,
    body: {
      credentials: {},
      gh: { ok: true },
      defaults: {},
      watchers: [item],
    },
  }
  const client = loadClient()
  const desk = client.registrations.find((entry) => entry.opts.name === 'main' && entry.opts.key === 'session-superagent')
  assert.ok(desk, 'Panneau principal introuvable')
  const render = (queue) => {
    const raw = client.render(desk, queue, { sessionId: SESSION_ID })
    const tree = materialize(raw)
    if (typeof raw.__panelVerify === 'function') raw.__panelVerify()
    return tree
  }

  let queue = deskQueue(snap)
  queue[7] = null // Forcer l’absence de notification malgré la valeur [] laissée par deskQueue.
  const closed = render(queue)
  const opener = one(closed, (node) => node.type === 'button' && hasClass(node, 'dt-open') && text(node) === 'a/b',
    'Bouton du titre de dépôt introuvable')
  assert.equal(opener.props['aria-expanded'], false)
  client.resetStateCalls()
  opener.props.onClick()
  queue = applyCalls(queue, client.stateCalls())
  assert.equal(queue[8], EDIT_ID, 'Le clic sur le titre ne modifie pas la bonne veille')

  const opened = render(queue)
  const form = one(opened, (node) => node.type === 'form' && node.props['data-mode'] === 'edit', 'Formulaire d’édition absent après ouverture')
  const goal = fieldInput(form, 'Objectif ou règles')
  assert.equal(goal.props.value, 'Objectif initial')
  assert.notEqual(goal.props.disabled, true, 'Le champ doit rester actif')
  assert.notEqual(goal.props.readOnly, true, 'Le champ doit rester modifiable')
  assert.notEqual(one(form, (node) => node.type === 'fieldset', 'Groupe de champs absent du formulaire').props.disabled, true,
    'Seul un enregistrement en cours peut désactiver le groupe')
  assert.equal(goal.props.inert, undefined, 'Le champ ne doit pas être inerte')
  assert.equal(all(opened, (node) => node.props.inert !== undefined).length, 0, 'Aucun ancêtre du formulaire ne doit être inerte')
  assert.equal(all(opened, (node) => hasClass(node, 'dt-modal-root') || hasClass(node, 'dt-toast')).length, 0,
    'Aucune couche de superposition en l’absence de fenêtre et de notification')
  assert.equal(typeof goal.props.onChange, 'function', 'Le champ contrôlé doit définir onChange')
  assert.equal(goal.props.onInput, undefined, 'Le champ ne doit pas aussi gérer les saisies via onInput')

  const ticket = one(opened, (node) => node.type === 'li' && hasClass(node, 'dt-ticket')
    && all(node, (child) => child === form).length === 1, 'Le formulaire doit rester dans la carte du ticket')
  const titleInTicket = one(ticket, (node) => node.type === 'button' && hasClass(node, 'dt-open'), 'Bouton de titre absent du ticket')
  assert.equal(titleInTicket.props['aria-expanded'], true)
  assert.equal(ticket.props.onClick, undefined, 'Le ticket ne doit pas intercepter le clic')
  assert.equal(form.props.onClick, undefined, 'Le formulaire ne doit pas intercepter le clic')
  assert.equal(one(ticket, (node) => hasClass(node, 'dt-ticket-body'), 'Contenu du ticket absent').props.onClick, undefined,
    'Le contenu du ticket ne doit pas intercepter le clic')
  assert.equal(all(ticket, (node) => node.type === 'form').length, 1, 'Un seul formulaire par ticket')
  const fieldset = one(form, (node) => node.type === 'fieldset', 'Groupe de champs absent')
  assert.equal(fieldset.props.onClick, undefined, 'Le groupe de champs ne doit pas intercepter le clic')

  client.resetStateCalls()
  goal.props.onChange({ target: { value: 'Brouillon à conserver pendant la vérification' } })
  queue = applyCalls(queue, client.stateCalls())
  assert.equal(queue[9].goal, 'Brouillon à conserver pendant la vérification', 'Le gestionnaire onChange doit mettre à jour le brouillon')

  // Comme load(), ne remplacer que les données reçues et conserver le brouillon en cours.
  queue = [...queue]
  queue[0] = {
    ...snap,
    body: {
      ...snap.body,
      watchers: [{ ...item, lastPoll: new Date().toISOString(), title: 'Nouveau titre après vérification' }],
    },
  }
  const polled = render(queue)
  const polledGoal = fieldInput(polled, 'Objectif ou règles')
  assert.equal(polledGoal.props.value, 'Brouillon à conserver pendant la vérification', 'La vérification périodique a écrasé le brouillon')
  assert.notEqual(polledGoal.props.disabled, true, 'Le champ est désactivé après la vérification')
  assert.equal(one(polled, (node) => node.type === 'button' && hasClass(node, 'dt-open'), 'Titre absent après la vérification')
    .props['aria-expanded'], true, 'Le formulaire a été replié par la vérification')

  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const marker = 'const PORTED_CSS = "'
  const start = source.indexOf(marker) + marker.length
  let end = start
  while (end < source.length && source[end] !== '"') end += source[end] === '\\' ? 2 : 1
  const css = JSON.parse('"' + source.slice(start, end) + '"')
  assert.match(css, /\.dt-row\s*\{[^}]*position:\s*relative/, 'La ligne doit définir le cadre de positionnement')
  assert.match(css, /\.dt-open::after\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0/, 'Le pseudo-élément du titre doit couvrir le bloc')
  const stackingProtection = /\.dt-ticket-body(?:\s*>\s*|\s+)\.dt-form\s*\{[^}]*position:\s*relative;[^}]*z-index:\s*[1-9]/.test(css)
  assert.doesNotMatch(css, /\.dt-form[^{]*\{[^}]*pointer-events:\s*none/, 'Le formulaire doit rester accessible au pointeur')

  // Simuler le clic de fermeture dans le banc qui gère les événements React.
  const polledTitle = one(polled, (node) => node.type === 'button' && hasClass(node, 'dt-open'), 'Titre absent après la vérification')
  client.resetStateCalls()
  polledTitle.props.onClick()
  const closedAgain = applyCalls(queue, client.stateCalls())
  assert.equal(closedAgain[8], null, 'Un second clic sur le titre doit replier le formulaire')

  return {
    editId: EDIT_ID,
    inputId: goal.props.id,
    draftAfterPoll: polledGoal.props.value,
    inputDisabled: polledGoal.props.disabled === true,
    inputReadOnly: polledGoal.props.readOnly === true,
    ticketHasOnClick: typeof ticket.props.onClick === 'function',
    formHasOnClick: typeof form.props.onClick === 'function',
    overlay: {
      containingBlock: 'li.dt-row[position:relative]',
      pseudo: 'button.dt-open::after[position:absolute;inset:0]',
      editorInsideSameTicket: true,
      editorHasStackingProtection: stackingProtection,
    },
    titleClickClosesEditor: closedAgain[8] === null,
  }
}

/**
 * Rejouer les deux variantes dans une page Chromium en retirant puis en restaurant la règle de superposition.
 * Un compteur sur le titre indique la cible du clic réel sans simuler les événements React.
 */
export async function runBrowserAbProbe(page, fixedHtml) {
  const guard = '.dt-ticket-body .dt-form { position: relative; z-index: 1; }'
  assert.ok(fixedHtml.includes(guard), 'Règle de superposition absente de l’aperçu')
  const bugHtml = fixedHtml.replace(guard, '')
  await page.goto('about:blank')
  await page.evaluate((source) => {
    document.open()
    document.write(source)
    document.close()
  }, bugHtml)
  const before = await page.evaluate(() => {
    const heading = [...document.querySelectorAll('h2.preview-title')].find((node) => node.textContent === 'Édition sur place')
    if (!heading) throw new Error('Scène d’édition sur place introuvable')
    const form = heading.nextElementSibling.querySelector('form.dt-form')
    form.id = 'probe-edit-form'
    const field = [...form.querySelectorAll('.dt-field')].find((node) => node.querySelector('label')?.textContent === 'Objectif ou règles')
    const input = field.querySelector('input')
    input.id = 'probe-goal-input'
    const opener = form.closest('li.dt-ticket').querySelector('button.dt-open')
    opener.id = 'probe-row-opener'
    window.__probeOpenerClicks = 0
    opener.addEventListener('click', () => { window.__probeOpenerClicks += 1 })
    input.scrollIntoView({ block: 'center', inline: 'nearest' })
    const rect = input.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const pseudo = getComputedStyle(opener, '::after')
    return {
      value: input.value,
      disabled: input.disabled,
      readOnly: input.readOnly,
      rect: { x, y, width: rect.width, height: rect.height },
      viewport: { width: innerWidth, height: innerHeight },
      hit: document.elementFromPoint(x, y)?.id || document.elementFromPoint(x, y)?.tagName,
      hits: document.elementsFromPoint(x, y).slice(0, 6).map((node) => node.id || node.tagName + '.' + node.className),
      pseudo: { position: pseudo.position, inset: pseudo.inset, zIndex: pseudo.zIndex },
      ticketPosition: getComputedStyle(form.closest('li.dt-ticket')).position,
      formPosition: getComputedStyle(form).position,
      formZIndex: getComputedStyle(form).zIndex,
    }
  })
  assert.equal(before.disabled, false)
  assert.equal(before.readOnly, false)
  assert.equal(before.formPosition, 'static')
  assert.equal(before.hit, 'probe-row-opener', 'Sans protection, le pseudo-élément du titre doit intercepter le clic au centre du champ')
  assert.ok(before.rect.y >= 0 && before.rect.y <= before.viewport.height, 'Champ hors écran après défilement')
  await page.mouse.click(before.rect.x, before.rect.y, { label: 'Cliquer dans le champ recouvert' })
  const badClick = await page.evaluate(() => ({
    active: document.activeElement?.id || document.activeElement?.tagName,
    openerClicks: window.__probeOpenerClicks,
    value: document.querySelector('#probe-goal-input').value,
  }))
  assert.equal(badClick.active, 'probe-row-opener')
  assert.equal(badClick.openerClicks, 1)
  assert.equal(badClick.value, before.value)

  const repaired = await page.evaluate((rule) => {
    const style = document.createElement('style')
    style.id = 'probe-minimal-repair'
    style.textContent = rule
    document.head.appendChild(style)
    const input = document.querySelector('#probe-goal-input')
    const form = document.querySelector('#probe-edit-form')
    const rect = input.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    return {
      x, y,
      hit: document.elementFromPoint(x, y)?.id || document.elementFromPoint(x, y)?.tagName,
      hits: document.elementsFromPoint(x, y).slice(0, 5).map((node) => node.id || node.tagName + '.' + node.className),
      formPosition: getComputedStyle(form).position,
      formZIndex: getComputedStyle(form).zIndex,
    }
  }, guard)
  assert.equal(repaired.hit, 'probe-goal-input', 'La protection restaurée ne rend pas le champ accessible')
  await page.mouse.click(repaired.x, repaired.y, { label: 'Cliquer dans le champ après correction' })
  await page.keyboard.insertText('X')
  const goodClick = await page.evaluate(() => ({
    active: document.activeElement?.id || document.activeElement?.tagName,
    openerClicks: window.__probeOpenerClicks,
    value: document.querySelector('#probe-goal-input').value,
  }))
  assert.equal(goodClick.active, 'probe-goal-input')
  assert.equal(goodClick.openerClicks, 1, 'Le clic dans le champ ne doit plus atteindre le titre')
  assert.equal(goodClick.value, before.value + 'X')
  return { guard, withoutGuard: { ...before, click: badClick }, withGuard: { ...repaired, click: goodClick } }
}

/**
 * Réutiliser le générateur et intercepter son dernier appel à writeFileSync.
 * Le rendu utilise le code et les styles courants sans écrire de page HTML sur disque.
 */
export async function captureStaticPreview() {
  const originalArgv = process.argv
  const originalWrite = fs.writeFileSync
  let html = ''
  try {
    process.argv = [originalArgv[0] || 'node', originalArgv[1] || 'edit-interaction-probe', '--only=Édition sur place']
    fs.writeFileSync = (_path, content) => { html = String(content) }
    syncBuiltinESMExports()
    await import('../scripts/render-preview.mjs?edit-interaction-probe=' + Date.now())
  } finally {
    fs.writeFileSync = originalWrite
    syncBuiltinESMExports()
    process.argv = originalArgv
  }
  assert.ok(html.includes('Édition sur place'), 'Scène d’édition sur place absente de l’aperçu')
  assert.ok(html.includes('.dt-open::after'), 'Styles PORTED_CSS absents de l’aperçu')
  return html
}

const invokedDirectly = process.argv[1] && /edit-interaction-probe\.mjs$/i.test(process.argv[1])
if (invokedDirectly) {
  const result = runHarnessProbe()
  const html = await captureStaticPreview()
  console.log(JSON.stringify({ ...result, staticPreviewBytes: html.length, staticPreviewWrite: 'memory-only' }, null, 2))
}
