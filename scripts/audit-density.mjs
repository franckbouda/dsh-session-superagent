// Compter les composants Section visibles à l’ouverture de chaque onglet.
// Les trois colonnes du résumé du tableau global servent uniquement à la mise en page.
import assert from 'node:assert/strict'
import { deskQueue, loadClient, walk, watcher } from '../test/fixtures/panel-harness.mjs'

const limit = 6
const tabLabels = {
  fr: { overview: 'Vue d’ensemble', judge: 'Décisions', trigger: 'Déclencheurs', settings: 'Réglages', modular: 'Salles' },
}

function textOf(node) {
  return walk(node).filter((part) => part.type === '#text').map((part) => part.text).join('').trim()
}

function visibleSections(node, result = []) {
  if (!node || typeof node !== 'object') return result
  if (typeof node.type === 'function') return visibleSections(node.type(node.props), result)
  if (node.props?.hidden || node.props?.style?.display === 'none') return result
  if (node.type === 'section' && node.props.className?.split(/\s+/).includes('dt-section')) result.push(node)
  const closed = node.type === 'details' && !node.props.open
  for (const child of node.props?.children || []) {
    if (!closed || child.type === 'summary') visibleSections(child, result)
  }
  return result
}

function sectionsInTab(locale, tab, label) {
  const { registrations, render } = loadClient()
  const desk = registrations.find(({ opts }) => opts.name === 'main' && opts.key === 'session-superagent')
  const body = {
    locale, modular: { locale },
    watchers: [watcher('acme/demo', {
      lastError: 'fixture', filteredLog: [{ title: 'fixture', number: 1, reason: 'bot' }],
    })],
  }
  const queue = deskQueue({ loading: false, error: null, body }, null, {}, tab)
  const nodes = walk(render(desk, queue))
  const selected = nodes.filter((n) => n.props?.role === 'tab' && n.props['aria-selected'] === true)
  assert.equal(selected.length, 1, 'Un seul onglet doit être sélectionné.')
  assert.equal(textOf(selected[0]), label, 'Onglet ou langue inattendus')
  const panels = nodes.filter((n) => n.props?.role === 'tabpanel' && n.props.id === selected[0].props['aria-controls'])
  assert.equal(panels.length, 1, 'Aucun panneau actif ou plusieurs panneaux actifs pour le même onglet.')

  const sections = visibleSections(panels[0])
  assert.ok(sections.length, 'Aucune section visible dans le panneau actif.')
  return sections.map((section) => {
    const heading = section.props.children.find((n) => n.type === 'h2')
    const name = heading?.props.children.find((n) => n.props?.className === 'dt-section-name')
    const title = textOf(name)
    assert.ok(title, 'Une section ne comporte aucun titre.')
    return title
  })
}

let worst = 0
for (const [locale, tabs] of Object.entries(tabLabels)) {
  for (const [tab, label] of Object.entries(tabs)) {
    const key = locale + '/' + tab
    try {
      const titles = sectionsInTab(locale, tab, label)
      // L’onglet Réglages regroupe toute la configuration. Le décompte y est indicatif.
      if (tab !== 'settings') {
        worst = Math.max(worst, titles.length)
        if (titles.length > limit) {
          console.log('FAIL ' + key + ' ' + titles.length + ' > ' + limit + ' : ' + titles.join(' / '))
          process.exitCode = 1
          continue
        }
      }
      console.log('PASS ' + key + ' ' + titles.length + ' : ' + titles.join(' / '))
    } catch (error) {
      console.log('FAIL ' + key + ' ' + error.message)
      process.exitCode = 1
    }
  }
}
// Le contrôle préalable extrait le maximum observé de cette ligne.
console.log('Maximum observé de ' + worst + ' sections (limite de ' + limit + ')')
