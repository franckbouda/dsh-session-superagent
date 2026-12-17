import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadClient } from './fixtures/panel-harness.mjs'

test('À 200 % dans une fenêtre de 314 à 480 px, les titres et commandes du panneau global peuvent se replier', () => {
  let css = ''
  loadClient({ document: { head: { appendChild(style) {
    if (style.id === 'dsh-zhuli-ported-css') css = style.textContent
  } } } })

  // Le champ natif avait un minimum de 160 px et le titre de Décisions restait sur 278 px.
  const narrow = css.match(/@container\s*\(max-width:\s*256px\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/)?.[1]
  assert.ok(narrow, 'Le CSS injecté doit traiter les très petits conteneurs')
  const rule = selector => {
    const block = [...narrow.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors]) => selectors.includes(selector))
    assert.ok(block, 'Règle manquante pour ' + selector)
    assert.match(block[1], /\.dt-page\[data-scope='global'\]/)
    return block[2]
  }
  assert.match(rule('.dt-toolbar input'), /min-width:\s*0\b/)
  assert.match(rule("[role='tab']"), /min-width:\s*0\b/)
  for (const selector of ['.dt-section-name', '.dt-disclosure-title', "[role='tab']", '.dt-hours .dt-btn', '.dt-ticket-meta > span']) {
    assert.match(rule(selector), /white-space:\s*normal/, selector)
  }
  assert.match(rule('.dt-status-text'), /flex-shrink:\s*1/)
  assert.match(css, /@container \(min-width: 481px\) and \(max-width: 760px\)\s*\{\s*\.dt-tabs-arena[^{}]+\{[^}]+line-height: 16px;/)
  assert.match(rule('.dt-subhead-actions'), /height:\s*auto/)
  assert.match(rule('.dt-ticket-actions'), /white-space:\s*normal/)
  assert.doesNotMatch(narrow, /overflow(?:-x)?:\s*(?:hidden|clip)/, 'Les débordements ne doivent pas être masqués')
})
