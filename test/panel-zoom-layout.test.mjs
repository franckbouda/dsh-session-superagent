import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadClient } from './fixtures/panel-harness.mjs'

function injectedStyles() {
  let css = ''
  loadClient({ document: { head: { appendChild(style) {
    if (style.id === 'dsh-zhuli-ported-css') css = style.textContent
  } } } })
  return css
}

test('Les alertes de formulaire et les bannières conservent le contraste du texte principal de DSH', () => {
  const css = injectedStyles().replace(/\/\*[\s\S]*?\*\//g, '')
  // Comparer chaque sélecteur entier. « .dt-error-text » commence aussi par « .dt-error ».
  const colorRule = selector => {
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, list, body]) =>
      list.split(',').some(item => item.trim() === selector) && /(?:^|;)\s*color:/.test(body))
    assert.ok(rule, selector)
    return rule[2]
  }
  for (const selector of ['.dt-page .dt-error', '.dt-page .dt-banner.dt-danger']) {
    assert.match(colorRule(selector), /\bcolor:\s*var\(--dsw-alias-label-primary\);/)
  }
  for (const selector of [".dt-page .dt-stage[data-state='error']", '.dt-page .dt-ticket-note-error', '.dt-page .dt-error-text']) {
    assert.match(colorRule(selector), /color:\s*color-mix\(in srgb, var\(--dsw-alias-state-error-primary\) 80%, var\(--dsw-alias-label-primary\)\)/)
  }
  assert.match(css, /\.dt-page \.dt-savebar \.dt-error[^{}]*\{[^}]*border-inline-start:[^;]+var\(--dsw-alias-state-error-primary\)/)
})

test('À 200 % dans une fenêtre de 314 à 480 px, les titres et commandes du panneau global peuvent se replier', () => {
  const css = injectedStyles()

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

test('Les champs du plugin ont un contour au repos et gardent un indicateur de focus distinct en cas d’erreur', () => {
  const css = injectedStyles()
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const native = rules.find(([, selector]) => selector.includes('button[data-sa-outline]'))
  assert.ok(native)
  assert.match(native[2], /--dsh-button-outline-color:\s*var\(--dsw-alias-label-tertiary\)/)
  assert.doesNotMatch(native[2], /(?:box-shadow|border|padding):/)
  for (const selector of ['.dt-input', '.dt-textarea', '.dt-time', '.dt-btn-outline', '.dt-btn-ghost']) {
    const rule = rules.find(([, list, style]) => list.includes(selector) &&
      style.includes('border-color: var(--dsw-alias-label-tertiary)'))
    assert.ok(rule, selector)
    assert.match(rule[1], /\.dt-page/)
    assert.match(rule[1], /:disabled/)
  }
  const focus = rules.find(([, list]) => list.includes('.dt-input:has(input:focus-visible)'))
  assert.ok(focus)
  const incident = rules.find(([, list]) => list.includes('button.sa-incident-filter:focus-visible'))
  assert.ok(incident)
  assert.match(incident[2], /outline: 2px solid var\(--dsw-alias-brand-primary\)/)
  assert.match(focus[2], /outline: 2px solid var\(--dsw-alias-brand-primary\)/)
  assert.match(css, /\.dt-input:has\(input\[aria-invalid="true"\]\)[^{}]*\{[^}]*border-color: var\(--dsw-alias-state-error-primary\)/)
})

test('Dans le panneau global, le contour de recherche tient sous la barre macOS et la sélection est soulignée', () => {
  const css = injectedStyles()
  const mac = css.match(/\[data-platform='darwin'\] \.dt-page\[data-scope='global'\]\s*\{([^}]+)\}/)?.[1]
  assert.ok(mac)
  const minimum = Number(mac.match(/padding-top:\s*max\((\d+)px,/)?.[1])
  assert.ok(minimum >= 4, 'Le trait de 2 px et son décalage de 2 px doivent rester visibles')
  const active = css.match(/\.dt-page\[data-scope='global'\] \.dt-tabs-arena > \[role='tablist'\] > \[role='tab'\]\[aria-selected='true'\]\s*\{([^}]+)\}/)?.[1]
  assert.ok(active)
  assert.match(active, /text-decoration:\s*underline/)
  assert.doesNotMatch(active, /(?:padding|border|font-weight):/, 'La sélection ne doit pas déplacer les autres onglets')
})
