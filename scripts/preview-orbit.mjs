// Extraire le SVG de client.js pour obtenir un aperçu autonome du composant.
import { readFileSync, writeFileSync } from 'node:fs'
import vm from 'node:vm'

const SRC = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

let mod = null
const sandbox = {
  window: {
    __ModuleLoader__: { load(m) { mod = m } },
    innerWidth: 1440, innerHeight: 900,
    addEventListener() {}, removeEventListener() {},
  },
  document: {
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild() {} },
    addEventListener() {}, removeEventListener() {},
  },
  fetch: () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{}') }),
  setInterval: () => 0, clearInterval: () => {},
  console,
}
vm.createContext(sandbox)
vm.runInContext(SRC, sandbox)

let queue = [], index = 0
const React = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    return { type, props: { ...(props || {}), children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) } }
  },
  memo: (fn) => fn,
  useState(init) {
    const v = index < queue.length ? queue[index] : (typeof init === 'function' ? init() : init)
    index += 1
    return [v, () => {}]
  },
  useEffect() {},
  useCallback: (fn) => fn,
  useRef: (v) => ({ current: v }),
}
const regs = []
mod.factory((n) => { if (n === 'react') return React; throw new Error(n) }).apply({
  effect: (fn) => fn(),
  slots: { inject: (_n, fn) => fn(), register: (o, C) => { regs.push({ o, C }); return () => {} } },
})
const orbit = regs.find((r) => r.o.id === 'session-superagent-orbit')

const render = (watchers) => { queue = [watchers]; index = 0; return orbit.C({}) }

function renderNode(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node.type === 'function') return renderNode(node.type(node.props || {}))
  const attrs = []
  for (const [k, v] of Object.entries(node.props || {})) {
    if (k === 'children' || v === null || v === undefined || v === false) continue
    if (k === 'key' || k === 'ref') continue
    if (k === 'style') {
      const css = Object.entries(v).map(([sk, sv]) => sk.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()) + ':' + sv).join(';')
      attrs.push(`style="${css}"`)
      continue
    }
    const KEEP = new Set(['viewBox', 'attributeName', 'attributeType', 'repeatCount', 'repeatDur', 'preserveAspectRatio', 'gradientUnits', 'patternUnits', 'spreadMethod', 'startOffset', 'markerWidth', 'markerHeight', 'refX', 'refY', 'baseFrequency', 'numOctaves', 'stdDeviation', 'textLength', 'lengthAdjust'])
    const name = KEEP.has(k) ? k : k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
    attrs.push(`${name}="${String(v).replace(/"/g, '&quot;')}"`)
  }
  const kids = (node.props?.children || []).map(renderNode).join('')
  return `<${node.type}${attrs.length ? ' ' + attrs.join(' ') : ''}>${kids}</${node.type}>`
}

const svgOf = (watchers) => {
  const tree = render(watchers)
  if (!tree) return ''
  // Le bouton ne contient que son SVG.
  const find = (n) => {
    if (!n || typeof n !== 'object') return null
    if (typeof n.type === 'function') return find(n.type(n.props || {}))
    if (n.type === 'svg') return n
    for (const c of n.props?.children || []) { const hit = find(c); if (hit) return hit }
    return null
  }
  return renderNode(find(tree))
}

const w = (repo, extra = {}) => ({ repo, sessionId: 'session-' + repo, intervalSec: 30, enabled: true, lastPoll: null, lastWake: null, lastError: null, title: repo, ...extra })
const cases = [
  ['Aucune veille · Anneau gris, sans point', []],
  ['Une veille active', [w('MYCF711/dsh-GOkifu-compact')]],
  ['Trois veilles actives', [w('a/b'), w('c/d'), w('e/f')]],
  ['Trois veilles · Active en vert, suspendue en orange, en erreur en rouge', [w('a/b'), w('c/d', { enabled: false }), w('e/f', { lastError: 'boom' })]],
  ['Deux veilles suspendues', [w('a/b', { enabled: false }), w('c/d', { enabled: false })]],
  ['Six veilles · Maximum visible', [w('a/b'), w('c/d'), w('e/f'), w('g/h'), w('i/j'), w('k/l')]],
]

const rows = cases.map(([label, list]) => {
  const svg = svgOf(list)
  return `<tr><td class="lb">${label}</td>
      <td class="big">${svg}</td>
      <td class="real">${svg}</td></tr>`
}).join('\n')

const OUT = process.argv[2] || 'orbit-preview.html'
writeFileSync(OUT, `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Aperçu de l’anneau Orbit · dsh-session-superagent</title>
<style>
  :root { color-scheme: dark }
  body { margin:0; padding:28px 34px; background:#1b1b1f; color:#e6e6e6;
         font:13px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif }
  h1 { font-size:15px; font-weight:600; margin:0 0 4px }
  p.sub { margin:0 0 22px; opacity:.55 }
  table { border-collapse:collapse }
  td { padding:10px 22px 10px 0; vertical-align:middle; border-bottom:1px solid #ffffff14 }
  td.lb { opacity:.8; white-space:nowrap; padding-right:34px }
  td.big svg { width:44px; height:44px }   /* Agrandissement */
  td.real svg { width:16px; height:16px }  /* Taille réelle */
  th { text-align:left; font-weight:500; opacity:.45; font-size:12px; padding-bottom:6px }
  .note { margin-top:22px; opacity:.5; font-size:12px }
  code { background:#ffffff12; padding:1px 5px; border-radius:4px }
</style></head>
<body>
  <h1>Anneau Orbit · Aperçu du composant</h1>
  <p class="sub">Les exemples utilisent le même composant <code>client.js</code> que la barre d’état.</p>
  <table>
    <tr><th>État</th><th>Agrandissement à 44 px</th><th>Taille réelle de 16 px</th></tr>
    ${rows}
  </table>
  <div class="note">
    Une veille active effectue un tour en 6 s. L’anneau pulse toutes les 2,6 s. En pause, le trait devient pointillé et la rotation cesse. En cas d’erreur, le point rouge pulse toutes les 1,6 s.<br>
    Les animations SMIL sont intégrées au SVG et fonctionnent sans feuille de style externe.
  </div>
</body></html>
`, 'utf8')
console.log('Fichier généré ·', OUT)
console.log('Animations SMIL dans l’aperçu ·', (readFileSync(OUT, 'utf8').match(/<animateTransform\b/g) || []).length, 'balises animateTransform')
