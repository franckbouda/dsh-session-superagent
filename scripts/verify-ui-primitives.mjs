// Recette des composants React de DSH et des adaptateurs SuperAgent dans Chromium.
// Commande  ego-browser nodejs < scripts/verify-ui-primitives.mjs
// Le banc utilise une page locale indépendante de l’interface Web de DSH.

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = process.env.DSH_SUPERAGENT_REPO
  || (import.meta.url.startsWith('file:') && !import.meta.url.includes('[eval')
    ? resolve(dirname(fileURLToPath(import.meta.url)), '..')
    : process.cwd())
const { loadInstalledAssets, resolveUiModules } = await import(pathToFileURL(resolve(REPO, 'scripts/lib-chromium-modules.mjs')).href)
const { resolveChromiumInstall } = await import(pathToFileURL(resolve(REPO, 'scripts/lib-chromium-install.mjs')).href)
const SCREENSHOTS = resolve(REPO, process.env.DSH_UI_ARTIFACTS || 'tmp-artifacts/recette-ui')
const SPACE_NAME = 'dsh-ui-primitives-chromium-0.9.269'
const results = []
const observations = []
const unverified = [
  'Les composants sont ceux de DSH. Le montage dans une session Web authentifiée reste à vérifier.',
  'Restent à vérifier le tactile, la lecture d’écran, les thèmes, la réduction des animations et le redimensionnement.',
  'Le focus DOM ne couvre pas toutes les différences entre :focus-visible et la touche Tab.',
  'La confirmation d’Orbit utilise un état local, sans requête de suppression ni interrogation réelle.',
]

function check(name, pass, detail) {
  const row = { name, pass: Boolean(pass), detail }
  results.push(row)
  console.log(`${row.pass ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`)
  return row.pass
}

function observe(name, detail) {
  observations.push({ name, detail })
  console.log(`OBSERVE ${name} ${JSON.stringify(detail)}`)
}

const CAPTURE_FACADE = `
window.__captureErrors = [];
window.__nativeEvents = [];
window.__adapterEvents = [];
window.__refEvents = [];
window.__ModuleLoader__ = {
  create(options) {
    window.__capturedModules = options.staticModules;
    window.__captured = true;
    throw new Error('intentional-capture-stop: modules statiques capturés avant le démarrage de DSH');
  },
};
window.addEventListener('error', (event) => {
  window.__captureErrors.push({ kind: 'error', message: String(event.message || event.error || '') });
});
window.addEventListener('unhandledrejection', (event) => {
  window.__captureErrors.push({ kind: 'unhandledrejection', message: String(event.reason || '') });
});
`

const HARNESS_CSS = `
html, body { margin: 0; min-height: 100%; background: #101114; color: #f4f4f5; font-family: system-ui, sans-serif; }
#root { display: none !important; }
#app { min-height: 900px; padding: 24px; box-sizing: border-box; }
button { font: inherit; }
.verify-title { margin: 0 0 16px; font-size: 18px; }
.verify-section { width: 760px; margin-bottom: 18px; padding: 16px; border: 1px solid #484850; border-radius: 8px; background: #1b1c20; }
.verify-row { display: flex; align-items: center; gap: 12px; }
#tooltip-scroll { height: 150px; overflow: auto; border: 1px solid #60606a; padding: 12px; }
#tooltip-spacer { height: 460px; padding-top: 48px; }
#tooltip-trigger, #after-tooltip, #outside, #orbit-trigger, #orbit-first, #orbit-delete, #modal-cancel, #modal-confirm { min-height: 32px; padding: 4px 12px; }
#outside { margin-left: 24px; }
#orbit-trigger { position: fixed; right: 24px; bottom: 24px; width: max-content; max-width: calc(100vw - 48px); min-height: 40px; white-space: nowrap; z-index: 1; }
.sa-dock-panel { padding: 16px; box-sizing: border-box; color: var(--dsw-alias-label-primary); }
.sa-dock-panel .verify-row { margin-bottom: 12px; }
#modal-cancel, #modal-confirm { margin: 4px; }
#probe-output { width: 760px; min-height: 72px; white-space: pre-wrap; color: #b9bac2; font: 12px/1.5 monospace; }
`

const HARNESS_MODULE = `
const deadline = Date.now() + 15000;
while (!window.__captured && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
if (!window.__captured) throw new Error('Modules statiques de DSH absents');
const modules = await (${resolveUiModules.toString()})(window.__ModuleLoader__, window.__capturedModules, window.__uiPaths);
const React = modules.react;
const ReactDOM = modules['react-dom/client'];
const ReactDom = modules['react-dom'];
const primitives = modules['@deepseek-ai/dsh-client-ui-primitives'];
const [{ createHostUi }, { createOrbitPopover }] = await Promise.all([
  import('/ui-host-primitives.js'),
  import('/ui-orbit-popover.js'),
]);
const h = React.createElement;
const host = createHostUi({ React, primitives });
const orbitUi = createOrbitPopover({
  React: { ...React, createPortal: ReactDom.createPortal },
  primitives,
});
window.__verifyMeta = {
  reactVersion: React.version,
  primitiveExportCount: Object.keys(primitives).length,
  hasRequiredPrimitives: ['MenuSurface', 'Modal', 'Toast', 'Tooltip', 'useDismissOnOutsidePointer']
    .every((name) => Boolean(primitives[name]))
    && typeof (primitives.useAnchoredPosition || primitives.useAnchoredMaxHeight) === 'function',
  moduleNames: Object.keys(modules),
  primitivesIdentity: primitives === modules['@deepseek-ai/dsh-client-ui-primitives'],
  portalIdentity: ReactDom.createPortal === modules['react-dom'].createPortal,
};

function describe(node) {
  if (!node) return null;
  return {
    id: node.id || null,
    tag: node.tagName || null,
    role: node.getAttribute?.('role') || null,
    className: typeof node.className === 'string' ? node.className : null,
    text: node.textContent?.trim().slice(0, 160) || '',
  };
}
function box(node) {
  if (!node) return null;
  const rect = node.getBoundingClientRect();
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
}
function styleOf(node, properties) {
  if (!node) return null;
  const style = getComputedStyle(node);
  return Object.fromEntries(properties.map((name) => [name, style[name]]));
}
function tooltipInfo() {
  const trigger = document.getElementById('tooltip-trigger');
  const describedBy = trigger?.getAttribute('aria-describedby');
  const described = describedBy ? document.getElementById(describedBy) : null;
  const candidates = [...document.querySelectorAll('[role="tooltip"], [data-pinned]')];
  const bubble = described || candidates.find((node) => node.textContent.includes('Infobulle SuperAgent')) || null;
  return {
    trigger: describe(trigger),
    triggerBox: box(trigger),
    describedBy,
    bubble: describe(bubble),
    bubbleBox: box(bubble),
    bubbleParent: bubble?.parentElement?.tagName || null,
    bubblePinned: bubble?.getAttribute('data-pinned'),
    bubblePortal: bubble?.getAttribute('data-portal'),
    bubbleStyle: styleOf(bubble, ['position', 'zIndex', 'pointerEvents', 'visibility', 'display']),
    candidateCount: candidates.length,
  };
}
function orbitInfo() {
  const anchor = document.getElementById('orbit-trigger');
  const panel = document.querySelector('body > [role="dialog"][aria-label="Veilles SuperAgent"]');
  return {
    anchor: describe(anchor),
    anchorBox: box(anchor),
    panel: describe(panel),
    panelBox: box(panel),
    panelParent: panel?.parentElement?.tagName || null,
    panelStyle: styleOf(panel, ['position', 'left', 'top', 'width', 'zIndex', 'visibility', 'isolation']),
    activeInside: Boolean(panel && panel.contains(document.activeElement)),
  };
}
function modalInfo() {
  const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
  const root = dialog?.parentElement;
  return {
    dialog: describe(dialog),
    dialogBox: box(dialog),
    root: describe(root),
    rootStyle: styleOf(root, ['position', 'zIndex', 'inset']),
    dialogStyle: styleOf(dialog, ['position', 'zIndex']),
    activeInside: Boolean(dialog && dialog.contains(document.activeElement)),
  };
}
window.__verify = {
  snapshot() {
    return {
      meta: window.__verifyMeta,
      active: describe(document.activeElement),
      tooltip: tooltipInfo(),
      orbit: orbitInfo(),
      modal: modalInfo(),
      scrollTop: document.getElementById('tooltip-scroll')?.scrollTop,
      nativeEvents: window.__nativeEvents.slice(),
      adapterEvents: window.__adapterEvents.slice(),
      refEvents: window.__refEvents.slice(),
      captureErrors: window.__captureErrors.slice(),
    };
  },
  clearEvents() {
    window.__nativeEvents.length = 0;
    window.__adapterEvents.length = 0;
    window.__refEvents.length = 0;
  },
};

function eventTarget(node) {
  const element = node instanceof Element ? node : null;
  return describe(element?.closest('[id], [role="tooltip"], [role="dialog"]') || element);
}
for (const type of ['pointerdown', 'mousedown', 'click', 'focusin', 'focusout', 'keydown']) {
  document.addEventListener(type, (event) => {
    const row = {
      type,
      key: event.key || null,
      repeat: event.repeat || false,
      defaultPreventedAtCapture: type === 'keydown' ? event.defaultPrevented : null,
      defaultPrevented: event.defaultPrevented,
      target: eventTarget(event.target),
      active: describe(document.activeElement),
      at: performance.now(),
    };
    window.__nativeEvents.push(row);
    if (type === 'keydown') {
      // Attendre la fin de la diffusion des événements, y compris les microtâches.
      setTimeout(() => {
        row.defaultPrevented = event.defaultPrevented;
        row.activeAfterDispatch = describe(document.activeElement);
      }, 0);
    }
  }, type === 'keydown');
}
for (const target of [window, document]) {
  target.addEventListener('scroll', (event) => {
    window.__nativeEvents.push({
      type: 'scroll',
      target: eventTarget(event.target),
      scrollTop: document.getElementById('tooltip-scroll')?.scrollTop,
      active: describe(document.activeElement),
      at: performance.now(),
    });
  }, true);
}

function TooltipFixture() {
  const originalRef = React.useRef(null);
  const setOriginalRef = React.useCallback((node) => {
    originalRef.current = node;
    window.__refEvents.push({ kind: node ? 'attach' : 'detach', id: node?.id || null });
  }, []);
  return h('section', { className: 'verify-section', id: 'tooltip-section' },
    h('h2', null, 'Infobulle DSH épinglée et fermeture au défilement'),
    h('div', { id: 'tooltip-scroll' },
      h('div', { id: 'tooltip-spacer' },
        h('div', { className: 'verify-row' },
          h(host.Tooltip, {
            text: 'Infobulle SuperAgent · Fermeture au défilement et retour du focus',
            children: h('button', { id: 'tooltip-trigger', ref: setOriginalRef, type: 'button' }, 'Description'),
          }),
          h('button', { id: 'after-tooltip', type: 'button' }, 'Focus suivant'),
        ),
      ),
    ),
  );
}

function OrbitFixture() {
  const anchorRef = React.useRef(null);
  const orbitRef = React.useRef(null);
  const [open, setOpen] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const closeOrbit = React.useCallback((detail) => {
    window.__adapterEvents.push({ type: 'orbit-close', detail, at: performance.now() });
    setOpen(false);
  }, []);
  const confirm = orbitUi.useOrbitConfirm({
    orbitRef,
    onCloseOrbit: closeOrbit,
    onRequestConfirm: (detail) => {
      window.__adapterEvents.push({ type: 'confirm-request', detail, at: performance.now() });
      setConfirmOpen(true);
    },
  });
  const closeConfirm = React.useCallback(() => {
    window.__adapterEvents.push({ type: 'confirm-close', at: performance.now() });
    setConfirmOpen(false);
    setTimeout(() => {
      const restored = confirm.onConfirmClose();
      window.__adapterEvents.push({ type: 'confirm-focus-restored', restored, active: describe(document.activeElement), at: performance.now() });
    }, 0);
  }, [confirm.onConfirmClose]);
  return h(React.Fragment, null,
    h('button', {
      id: 'orbit-trigger',
      ref(node) { anchorRef.current = node; orbitRef.current = node; },
      type: 'button',
      'aria-expanded': open,
      onClick() { setOpen((value) => !value); },
    }, open ? 'Fermer Orbit' : 'Ouvrir Orbit'),
    h(orbitUi.OrbitPopover, {
      open,
      anchorRef,
      orbitRef,
      onClose: closeOrbit,
      width: 368,
      className: 'dt-card sa-dock-panel',
      ariaLabel: 'Veilles SuperAgent',
    },
      h('div', { className: 'verify-row' }, h('strong', null, 'MYCF711/dsh-session-superagent')),
      h('div', { className: 'verify-row' },
        h('button', { id: 'orbit-first', type: 'button' }, 'Vérifier maintenant'),
        h('button', {
          id: 'orbit-delete',
          type: 'button',
          onClick() {
            window.__adapterEvents.push({ type: 'delete-click', at: performance.now() });
            confirm.onRequestConfirm({ watcherId: 'MYCF711/dsh-session-superagent#s1' });
          },
        }, 'Supprimer'),
      ),
      h('div', null, 'En haut à droite · écart et marge de 8 px'),
    ),
    h(host.Modal, {
      open: confirmOpen,
      title: 'Supprimer la veille',
      description: 'Le menu Orbit est fermé. Seule la confirmation reste affichée.',
      onClose: closeConfirm,
      footer: h('div', null,
        h('button', { id: 'modal-cancel', type: 'button', 'data-modal-autofocus': true, onClick: closeConfirm }, 'Annuler'),
        h('button', { id: 'modal-confirm', type: 'button', onClick: closeConfirm }, 'Confirmer la suppression'),
      ),
    }, h('p', null, 'Aucune requête de suppression ne sera envoyée.')),
  );
}

function App() {
  return h('main', null,
    h('h1', { className: 'verify-title' }, 'Recette Chromium · Composants DSH'),
    h(TooltipFixture),
    h('section', { className: 'verify-section' },
      h('h2', null, 'Clic extérieur'),
      h('button', { id: 'outside', type: 'button' }, 'Bouton extérieur'),
      h('p', null, 'L’anneau Orbit est fixé en bas à droite. Son menu utilise un portail sous body.'),
    ),
    h(OrbitFixture),
    h('pre', { id: 'probe-output' }, 'Le script Node relève le DOM, le focus et les événements.'),
  );
}

ReactDOM.createRoot(document.getElementById('app')).render(h(App));
window.__harnessReady = true;
`

function htmlFor(installed) {
  const styles = Object.keys(installed.assets).filter((name) => name.endsWith('.css'))
  const entry = Object.keys(installed.assets).find((name) => name.endsWith('.js') && /index-/.test(name))
  if (!entry) throw new Error('Point d’entrée JavaScript absent de dist/index.html')
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Recette des composants DSH dans Chromium</title>
${styles.map((name) => `<link rel="stylesheet" href="/${name}">`).join('\n')}
${Object.entries(installed.themeStyles).map(([name, css]) => `<style data-official-theme="${name}">${css}</style>`).join('\n')}
<style>${HARNESS_CSS}</style>
<script>${CAPTURE_FACADE}
window.__uiPaths = ${JSON.stringify(Object.keys(installed.assets).filter((name) => name.startsWith('ui/')))};</script>
</head><body data-ds-dark-theme="true"><div id="root"></div><div id="app"></div>
<script type="module" src="/${entry}"></script>
<script type="module">${HARNESS_MODULE.replaceAll('</script', '<\\/script')}</script>
</body></html>`
}

async function startServer(installed) {
  const adapterSources = {
    '/ui-host-primitives.js': await readFile(`${REPO}/ui-host-primitives.js`, 'utf8'),
    '/ui-orbit-popover.js': await readFile(`${REPO}/ui-orbit-popover.js`, 'utf8'),
  }
  const html = htmlFor(installed)
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(html)
      return
    }
    if (adapterSources[url.pathname]) {
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
      response.end(adapterSources[url.pathname])
      return
    }
    const name = url.pathname.slice(1)
    const asset = installed.assets[name]
    if (asset) {
      response.writeHead(200, {
        'content-type': name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(asset.body)
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('Ressource introuvable.')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  return { server, origin: `http://127.0.0.1:${address.port}` }
}

if (process.argv.includes('--print-harness')) {
  console.log(htmlFor({ assets: { 'assets/index-test.js': {} }, themeStyles: {} }))
  process.exit(0)
}
const installed = loadInstalledAssets(resolveChromiumInstall())
mkdirSync(SCREENSHOTS, { recursive: true })
const repoPackage = JSON.parse(readFileSync(`${REPO}/package.json`, 'utf8'))
const adapterHashes = Object.fromEntries(['ui-host-primitives.js', 'ui-orbit-popover.js'].map((name) => [
  name,
  createHash('sha256').update(readFileSync(`${REPO}/${name}`)).digest('hex'),
]))
const { server, origin } = await startServer(installed)
const task = await taskSpace(SPACE_NAME)
const page = task.page('p1')
let completed = false
try {
  const browserWindow = await page.cdp('Browser.getWindowForTarget')
  if (browserWindow.bounds?.windowState === 'minimized') {
    await page.cdp('Browser.setWindowBounds', {
      windowId: browserWindow.windowId,
      bounds: { windowState: 'normal' },
    })
  }
  await page.cdp('Page.bringToFront')
  console.log(`ENV ${JSON.stringify({
    origin,
    repoVersion: repoPackage.version,
    adapterHashes,
    frontendVersion: installed.frontendVersion,
    primitivesRange: installed.primitivesRange,
    asarSha256: installed.asarSha256,
    assets: Object.fromEntries(Object.entries(installed.assets).map(([name, asset]) => [name, { bytes: asset.body.length, sha256: asset.sha256 }])),
  })}`)
  await page.goto(origin)
  await page.waitForFunction(() => window.__harnessReady === true, undefined, { timeout: 20000 })
  const browser = await page.evaluate(async () => ({
    userAgent: navigator.userAgent,
    highEntropy: navigator.userAgentData
      ? await navigator.userAgentData.getHighEntropyValues(['fullVersionList'])
      : null,
  }))
  const chromium = browser.highEntropy?.fullVersionList?.find((item) => item.brand === 'Chromium')?.version
    || browser.userAgent.match(/Chrome\/([^ ]+)/)?.[1]
    || 'unknown'
  console.log(`BROWSER ${JSON.stringify({ chromium, ...browser })}`)
  check('Chargement du banc dans Chromium', /^\d+\./.test(chromium) && /Chrome|Chromium/.test(browser.userAgent), { chromium, url: await page.url() })

  let snap = await page.evaluate(() => window.__verify.snapshot())
  check('React 18 ou 19 fourni par DSH', /^(18|19)\./.test(snap.meta.reactVersion), snap.meta)
  check('Présence des composants requis fournis par DSH', snap.meta.primitivesIdentity
    && snap.meta.hasRequiredPrimitives
    && snap.meta.moduleNames.includes('react-dom')
    && snap.meta.moduleNames.includes('react-dom/client'), snap.meta)
  observe('Installation de référence', {
    frontendVersion: installed.frontendVersion,
    primitivesRange: installed.primitivesRange,
    asarSha256: installed.asarSha256,
    assets: Object.fromEntries(Object.entries(installed.assets).map(([name, asset]) => [name, asset.sha256])),
  })

  const tooltipOpen = async () => {
    const state = await page.evaluate(() => window.__verify.snapshot().tooltip)
    return Boolean(state.bubble && state.bubbleStyle.display !== 'none' && state.bubbleStyle.visibility !== 'hidden')
  }
  const waitTooltip = async (open) => {
    await page.waitForFunction((expected) => {
      const trigger = document.getElementById('tooltip-trigger')
      const id = trigger?.getAttribute('aria-describedby')
      const described = id ? document.getElementById(id) : null
      const candidates = [...document.querySelectorAll('[role="tooltip"], [data-pinned]')]
      const found = described || candidates.find((node) => node.textContent.includes('Infobulle SuperAgent'))
      if (!expected) return !found
      if (!found) return false
      const style = getComputedStyle(found)
      return style.display !== 'none' && style.visibility === 'visible'
    }, open, { timeout: 5000 })
  }
  const waitKeySettled = async (key) => {
    await page.waitForFunction((expectedKey) => window.__nativeEvents.some((event) => (
      event.type === 'keydown' && event.key === expectedKey && event.activeAfterDispatch !== undefined
    )), key, { timeout: 3000 })
  }
  const resetPointer = async () => {
    await page.mouse.move(1080, 80, { label: 'Éloigner le pointeur de l’infobulle' })
    await page.waitForTimeout(120)
  }
  const focusOutside = async () => {
    await page.focus('#outside')
    await resetPointer()
  }

  // Survol et sortie de l’infobulle avec la souris.
  await focusOutside()
  await page.hover('#tooltip-trigger', { label: 'Survoler le déclencheur' })
  await waitTooltip(true)
  snap = await page.evaluate(() => window.__verify.snapshot())
  check('Le survol affiche l’infobulle dans un portail sous body', await tooltipOpen()
    && snap.tooltip.bubbleParent === 'BODY'
    && snap.tooltip.bubblePortal !== null
    && snap.tooltip.bubble.text.includes('Fermeture au défilement'), snap.tooltip)
  observe('DOM et styles calculés de l’infobulle au survol', { tooltip: snap.tooltip, active: snap.active })
  await resetPointer()
  await waitTooltip(false)
  check('La sortie du pointeur ferme une infobulle non épinglée', !(await tooltipOpen()), await page.evaluate(() => window.__verify.snapshot().tooltip))

  // Prise et perte du focus.
  await page.focus('#tooltip-trigger')
  await waitTooltip(true)
  snap = await page.evaluate(() => window.__verify.snapshot())
  check('Le focus du déclencheur ouvre l’infobulle', snap.active.id === 'tooltip-trigger' && await tooltipOpen(), {
    active: snap.active,
    tooltip: snap.tooltip,
  })
  await page.focus('#outside')
  await waitTooltip(false)
  check('La perte du focus ferme l’infobulle', !(await tooltipOpen()), await page.evaluate(() => window.__verify.snapshot().tooltip))

  // Éloigner le pointeur avant de tester le clic sur une infobulle fermée.
  await resetPointer()
  await page.click('#tooltip-trigger', { label: 'Épingler l’infobulle par un clic' })
  await waitTooltip(true)
  await resetPointer()
  snap = await page.evaluate(() => window.__verify.snapshot())
  check('Après le clic, l’infobulle reste épinglée quand le pointeur sort', await tooltipOpen()
    && snap.tooltip.bubblePinned !== null
    && snap.tooltip.bubbleStyle.pointerEvents === 'auto', snap.tooltip)
  await page.screenshot({ path: `${SCREENSHOTS}/ui-primitives-chromium-tooltip.png` })
  observe('Capture et état de l’infobulle épinglée', {
    path: `${SCREENSHOTS}/ui-primitives-chromium-tooltip.png`,
    tooltip: snap.tooltip,
    active: snap.active,
  })

  // Vérifier le retour du focus après défilement dans un conteneur imbriqué.
  await page.evaluate(() => window.__verify.clearEvents())
  await page.mouse.move(360, 210, { label: 'Survoler le conteneur imbriqué' })
  await page.mouse.wheel(0, 70, { label: 'Faire défiler le conteneur de l’infobulle' })
  await waitTooltip(false)
  await page.waitForTimeout(100)
  snap = await page.evaluate(() => window.__verify.snapshot())
  check('Le défilement du conteneur imbriqué ferme l’infobulle épinglée', !(await tooltipOpen()) && snap.scrollTop > 0, {
    scrollTop: snap.scrollTop,
    tooltip: snap.tooltip,
  })
  check('Le nouveau déclencheur récupère le focus après le défilement', snap.active.id === 'tooltip-trigger', {
    active: snap.active,
    scrollTop: snap.scrollTop,
    refEvents: snap.refEvents,
  })
  check('Le remontage détache puis rattache la référence initiale', snap.refEvents.some((event) => event.kind === 'detach')
    && snap.refEvents.at(-1)?.kind === 'attach'
    && snap.refEvents.at(-1)?.id === 'tooltip-trigger', snap.refEvents)
  observe('Événements natifs de défilement et de focus', snap.nativeEvents)

  // Échap ferme le composant DSH sans démonter le déclencheur.
  await page.click('#tooltip-trigger', { label: 'Épingler de nouveau l’infobulle' })
  await waitTooltip(true)
  await page.evaluate(() => window.__verify.clearEvents())
  await page.keyboard.press('Escape')
  await waitTooltip(false)
  await waitKeySettled('Escape')
  snap = await page.evaluate(() => window.__verify.snapshot())
  const escapeEvent = snap.nativeEvents.find((event) => event.type === 'keydown' && event.key === 'Escape')
  check('Échap ferme l’infobulle épinglée', !(await tooltipOpen()), snap.tooltip)
  check('Échap annule l’action par défaut et laisse le focus sur le déclencheur', escapeEvent?.defaultPrevented === true && snap.active.id === 'tooltip-trigger', {
    escapeEvent,
    active: snap.active,
  })

  // La fermeture par Tab laisse le navigateur déplacer le focus.
  await page.click('#tooltip-trigger', { label: 'Épingler de nouveau l’infobulle' })
  await waitTooltip(true)
  await page.evaluate(() => window.__verify.clearEvents())
  await page.keyboard.press('Tab')
  await waitTooltip(false)
  await waitKeySettled('Tab')
  snap = await page.evaluate(() => window.__verify.snapshot())
  const tabEvent = snap.nativeEvents.find((event) => event.type === 'keydown' && event.key === 'Tab')
  check('Tab ferme l’infobulle épinglée', !(await tooltipOpen()), snap.tooltip)
  observe('Focus et comportement natif de Tab', { tabEvent, active: snap.active })
  check('Tab conserve le déplacement normal du focus', tabEvent?.defaultPrevented === false && snap.active.id === 'after-tooltip', {
    tabEvent,
    active: snap.active,
  })

  // Tester le clic extérieur avec useDismissOnOutsidePointer.
  await page.click('#tooltip-trigger', { label: 'Épingler l’infobulle avant le clic extérieur' })
  await waitTooltip(true)
  await page.evaluate(() => window.__verify.clearEvents())
  await page.click('#outside', { label: 'Cliquer en dehors de l’infobulle' })
  await waitTooltip(false)
  snap = await page.evaluate(() => window.__verify.snapshot())
  check('Un clic extérieur ferme l’infobulle épinglée et donne le focus au bouton extérieur', !(await tooltipOpen()) && snap.active.id === 'outside', {
    active: snap.active,
    tooltip: snap.tooltip,
  })
  observe('Suite des événements de clic extérieur', snap.nativeEvents)

  const openOrbit = async () => {
    const current = await page.evaluate(() => window.__verify.snapshot().orbit)
    if (!current.panel) {
      await page.click('#orbit-trigger', { label: 'Ouvrir le menu Orbit' })
      await page.waitForSelector('body > [role="dialog"][aria-label="Veilles SuperAgent"]', { state: 'visible', timeout: 5000 })
      await page.waitForTimeout(80)
    }
  }
  const closeOrbitIfOpen = async () => {
    const current = await page.evaluate(() => window.__verify.snapshot().orbit)
    if (current.panel) {
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('body > [role="dialog"][aria-label="Veilles SuperAgent"]'), undefined, { timeout: 5000 })
    }
  }

  // Vérifier le portail, l’alignement, la position et le focus initial.
  await page.evaluate(() => window.__verify.clearEvents())
  await openOrbit()
  await page.waitForTimeout(420)
  snap = await page.evaluate(() => window.__verify.snapshot())
  const orbit = snap.orbit
  const trigger = await page.evaluate(() => {
    const button = document.getElementById('orbit-trigger')
    return { label: button.textContent, fits: button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight }
  })
  check('Le libellé Fermer Orbit tient dans son bouton', trigger.label === 'Fermer Orbit' && trigger.fits, trigger)
  const expectedLeft = orbit.anchorBox.right - orbit.panelBox.width
  const expectedTop = orbit.anchorBox.top - orbit.panelBox.height - 8
  check('Le menu Orbit utilise un portail sous body', orbit.panelParent === 'BODY'
    && orbit.panel.role === 'dialog'
    && orbit.panelStyle.position === 'fixed'
    && orbit.panelStyle.zIndex === '1100', orbit)
  check('Le menu Orbit est aligné en haut à droite avec un écart de 8 px', Math.abs(orbit.panelBox.left - expectedLeft) <= 1
    && Math.abs(orbit.panelBox.top - expectedTop) <= 1, {
    expected: { left: expectedLeft, top: expectedTop },
    actual: { left: orbit.panelBox.left, top: orbit.panelBox.top },
    anchor: orbit.anchorBox,
    panel: orbit.panelBox,
  })
  check('Le focus initial se trouve dans la boîte de dialogue non modale', snap.active.role === 'dialog'
    && snap.active.className.includes('sa-dock-panel')
    && orbit.activeInside, { active: snap.active, orbit, nativeEvents: snap.nativeEvents })
  await page.screenshot({ path: `${SCREENSHOTS}/ui-primitives-chromium-orbit.png` })
  observe('Capture, DOM et styles calculés du menu Orbit', {
    path: `${SCREENSHOTS}/ui-primitives-chromium-orbit.png`,
    orbit,
    active: snap.active,
  })

  // Fermeture d’Orbit et restitution du focus après un clic extérieur.
  await page.evaluate(() => window.__verify.clearEvents())
  await page.click('#outside', { label: 'Cliquer en dehors du menu Orbit' })
  await page.waitForFunction(() => !document.querySelector('body > [role="dialog"][aria-label="Veilles SuperAgent"]'), undefined, { timeout: 5000 })
  await page.waitForTimeout(80)
  snap = await page.evaluate(() => window.__verify.snapshot())
  check('Le clic extérieur ferme Orbit avec le motif outside-pointer', !snap.orbit.panel
    && snap.adapterEvents.some((event) => event.type === 'orbit-close' && event.detail?.reason === 'outside-pointer'), {
    orbit: snap.orbit,
    adapterEvents: snap.adapterEvents,
  })
  observe('Focus après le clic extérieur', { active: snap.active, events: snap.nativeEvents })
  check('La cible du clic extérieur conserve le focus', snap.active.id === 'outside', {
    active: snap.active,
    adapterEvents: snap.adapterEvents,
  })

  // Échap ferme Orbit et rend le focus.
  await openOrbit()
  await page.evaluate(() => window.__verify.clearEvents())
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('body > [role="dialog"][aria-label="Veilles SuperAgent"]'), undefined, { timeout: 5000 })
  await page.waitForTimeout(80)
  await waitKeySettled('Escape')
  snap = await page.evaluate(() => window.__verify.snapshot())
  const orbitEscape = snap.nativeEvents.find((event) => event.type === 'keydown' && event.key === 'Escape')
  check('Échap ferme Orbit, annule l’action par défaut et rend le focus à l’anneau', !snap.orbit.panel
    && orbitEscape?.defaultPrevented === true
    && snap.active.id === 'orbit-trigger'
    && snap.adapterEvents.some((event) => event.type === 'orbit-close' && event.detail?.reason === 'escape'), {
    orbitEscape,
    active: snap.active,
    adapterEvents: snap.adapterEvents,
  })

  // Confirmer une suppression uniquement dans l’état local, sans requête.
  await openOrbit()
  await page.evaluate(() => window.__verify.clearEvents())
  await page.click('#orbit-delete', { label: 'Ouvrir la confirmation locale de suppression' })
  await page.waitForSelector('[role="dialog"][aria-modal="true"]', { state: 'visible', timeout: 5000 })
  await page.waitForTimeout(500)
  snap = await page.evaluate(() => window.__verify.snapshot())
  const order = snap.adapterEvents.map((event) => event.type)
  check('Orbit se ferme avant l’ouverture de la confirmation', order.indexOf('orbit-close') >= 0
    && order.indexOf('confirm-request') === order.indexOf('orbit-close') + 1
    && snap.adapterEvents.find((event) => event.type === 'orbit-close')?.detail?.reason === 'confirm', snap.adapterEvents)
  check('La confirmation est la seule fenêtre ouverte après le démontage d’Orbit', !snap.orbit.panel
    && snap.modal.rootStyle.zIndex === '1000', {
    orbit: snap.orbit,
    modal: snap.modal,
    active: snap.active,
  })
  check('Le bouton Annuler reçoit le focus initial de la fenêtre', snap.active.id === 'modal-cancel', {
    active: snap.active,
    modal: snap.modal,
  })
  await page.screenshot({ path: `${SCREENSHOTS}/ui-primitives-chromium-modal.png` })
  observe('Capture et styles calculés lors du passage d’Orbit à la confirmation', {
    path: `${SCREENSHOTS}/ui-primitives-chromium-modal.png`,
    modal: snap.modal,
    orbit: snap.orbit,
    adapterEvents: snap.adapterEvents,
    nativeEvents: snap.nativeEvents,
  })
  await page.click('#modal-cancel', { label: 'Annuler la suppression locale' })
  await page.waitForFunction(() => !document.querySelector('[role="dialog"][aria-modal="true"]'), undefined, { timeout: 5000 })
  await page.waitForTimeout(100)
  snap = await page.evaluate(() => window.__verify.snapshot())
  check('À la fermeture de la confirmation, l’anneau récupère le focus', snap.active.id === 'orbit-trigger'
    && snap.adapterEvents.some((event) => event.type === 'confirm-focus-restored' && event.restored === true), {
    active: snap.active,
    adapterEvents: snap.adapterEvents,
  })

  snap = await page.evaluate(() => window.__verify.snapshot())
  const unexpectedErrors = snap.captureErrors.filter((event) => !String(event.message).includes('intentional-capture-stop'))
  check('Aucune erreur de page inattendue', unexpectedErrors.length === 0, unexpectedErrors)
  await closeOrbitIfOpen()

  const passed = results.filter((row) => row.pass).length
  const failed = results.length - passed
  const summary = {
    passed,
    failed,
    total: results.length,
    chromium,
    repoVersion: repoPackage.version,
    adapterHashes,
    frontendVersion: installed.frontendVersion,
    react: snap.meta.reactVersion,
    primitiveExportCount: snap.meta.primitiveExportCount,
    screenshots: [
      `${SCREENSHOTS}/ui-primitives-chromium-tooltip.png`,
      `${SCREENSHOTS}/ui-primitives-chromium-orbit.png`,
      `${SCREENSHOTS}/ui-primitives-chromium-modal.png`,
    ],
    unverified,
  }
  console.log(`SUMMARY ${JSON.stringify(summary, null, 2)}`)
  completed = true
  if (failed > 0) process.exitCode = 1
} catch (error) {
  console.error('VERIFY_ERROR', error)
  try {
    console.error('LAST_SNAPSHOT', JSON.stringify(await page.evaluate(() => ({
      ready: window.__harnessReady,
      captured: window.__captured,
      errors: window.__captureErrors,
      snapshot: window.__verify?.snapshot(),
      body: document.body.innerText.slice(0, 3000),
    })), null, 2))
  } catch {}
  process.exitCode = 1
} finally {
  const closing = new Promise((resolve) => server.close(resolve))
  server.closeAllConnections?.()
  await closing
  if (completed) {
    // Fermer le banc même en cas d’assertion en échec. Le code de sortie restitue le résultat.
    await task.finish({ keep: [] })
  } else {
    console.log(`TASK_SPACE_KEPT ${task.spaceId} · interruption du script, état conservé`)
  }
}
