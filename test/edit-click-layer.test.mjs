import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('le formulaire d’édition en ligne doit se trouver au-dessus de la couche de clic transparente .dt-open::after', () => {
  assert.ok(source.includes('.dt-ticket-body .dt-form { position: relative; z-index: 1; }'),
    'sans la protection z-index du formulaire, un clic sur input touche le bouton de titre et replie')
  // Mesure Chromium : avant correction, elementFromPoint à la position de input touchait button.dt-open ; après correction, il touche input.
})

test('WatcherForm utilise l’enveloppe form.dt-card du DraftEditor officiel', () => {
  assert.ok(source.includes("className: 'dt-form dt-card'"), 'l’enveloppe du formulaire ne doit pas retomber sur un dt-form nu')
})
