import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('DSH StatusOrbit utilise OrbitPopover + createPortal, sans conserver de z-index arbitrairement élevé', () => {
  assert.ok(source.includes('hostOrbit.OrbitPopover'), 'le chemin DSH doit utiliser OrbitPopover')
  assert.ok(source.includes("require('react-dom')"), 'le portal doit provenir du react-dom de l’hôte')
  const panelStart = source.indexOf('const panel = hostOrbit')
  const fallbackStart = source.indexOf(": h('div', {", panelStart)
  const dshPanel = source.slice(panelStart, fallbackStart)
  assert.ok(!dshPanel.includes('2147483000'), 'le chemin DSH ne doit pas conserver de z-index arbitrairement élevé')
  assert.ok(dshPanel.includes('className: \'dt-card sa-dock-panel\''), 'conserver le style surface existant')
})

test('la confirmation de suppression de orbit est portée par un ConfirmDialog indépendant, avec retour explicite du focus sur l’anneau', () => {
  assert.ok(source.includes('function ConfirmDialog'), 'la couche de confirmation doit être séparée du bouton de déclenchement')
  assert.ok(source.includes('onCloseOrbit: () => setOpen(false)'), 'l’orbit doit se fermer avant la demande de confirmation')
  assert.ok(source.includes('orbitConfirm.onConfirmClose()'), 'la fermeture de la confirmation doit invoquer la stratégie de retour du focus sur l’anneau')
  assert.ok(source.includes("modalContext: 'orbit'"), 'orbit continue d’utiliser la Modal de confirmation d’origine superagent')
})
