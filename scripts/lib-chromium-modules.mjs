import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Exécuté par le lecteur Electron dans l'archive de DSH. Depuis DSH 0.3,
// React et les primitives sont des modules fournis par des extensions UI.
export function readUiAssets(fs, root, assets) {
  for (const pkg of ['dsh-client-ui-react', 'dsh-client-ui-primitives']) {
    const dir = root + '/../' + pkg + '/lib'
    if (!fs.existsSync(dir)) continue
    for (const file of fs.readdirSync(dir)) {
      if (!(pkg === 'dsh-client-ui-react' ? /^client(?:\.[\w-]+)?\.js$/.test(file) : file === 'client.js')) continue
      const body = fs.readFileSync(dir + '/' + file)
      assets['ui/' + pkg + '/' + file] = { base64: body.toString('base64') }
    }
  }
}

// Fonction autonome injectée dans les pages de recette. Chaque fragment
// est local à son paquet et sa fabrique ne doit s'exécuter qu'une fois.
export async function resolveUiModules(loader, initial, paths, load = (path) => import(path)) {
  if (!Array.isArray(initial)) return initial
  const entries = new Map()
  const exports = Object.create(null)
  const register = (item) => {
    const key = item.chunk ? item.id + '/' + item.chunk : item.id
    entries.set(key, item)
    for (const [id, factory] of Object.entries(item.provides || {})) {
      entries.set(id, { id: item.id, factory })
    }
  }
  initial.forEach(register)
  const previous = loader.load
  try {
    loader.load = register
    for (const path of paths) await load('/' + path)
  } finally {
    loader.load = previous
  }
  function resolve(id) {
    if (Object.hasOwn(exports, id)) return exports[id]
    const item = entries.get(id)
    if (!item) throw new Error('Module DSH indisponible dans le banc : ' + id)
    const local = (key) => resolve(key.startsWith('./') ? item.id + '/' + key.slice(2) : key)
    exports[id] = item.factory(local)
    return exports[id]
  }
  const primitives = '@deepseek-ai/dsh-client-ui-primitives'
  for (const id of ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', primitives]) resolve(id)
  const stylesheets = entries.get(primitives).meta?.().stylesheets || {}
  for (const sheet of Object.values(stylesheets)) {
    const style = document.createElement('style')
    style.textContent = sheet.text({ asset: (url) => '/' + url })
    document.head.appendChild(style)
  }
  return exports
}

export function loadInstalledAssets({ asar: ASAR, electron: ELECTRON }) {
  const FRONTEND = `${ASAR}/dsh/node_modules/@deepseek-ai/dsh-web-frontend`
  const THEME_CLIENT = `${ASAR}/dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/lib/client.js`
  const THEME_SRC_STYLES = `${ASAR}/dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles`
  const reader = String.raw`
const fs = require('fs');
const crypto = require('crypto');
const root = process.argv[1];
const dist = root + '/dist';
const html = fs.readFileSync(dist + '/index.html', 'utf8');
const names = [];
for (const match of html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)) {
  if (/\.(?:js|css)$/.test(match[1]) && !names.includes(match[1])) names.push(match[1]);
}
const assets = {};
for (const name of names) {
  const body = fs.readFileSync(dist + '/' + name);
  assets[name] = { base64: body.toString('base64'), sha256: crypto.createHash('sha256').update(body).digest('hex') };
}
(${readUiAssets.toString()})(fs, root, assets);
const pkg = JSON.parse(fs.readFileSync(root + '/package.json', 'utf8'));
const themeClient = fs.readFileSync(process.argv[3], 'utf8');
const themeStyles = {};
for (const match of themeClient.matchAll(/var ([A-Za-z0-9_]+_css_default) = ("(?:[^"\\]|\\.)*");/g)) {
  themeStyles[match[1]] = JSON.parse(match[2]);
}
const requiredThemeStyles = [
  'base_css_default', 'corner_shape_css_default', 'design_platform_css_default',
  'focus_css_default', 'onboarding_css_default', 'scrollbar_css_default',
  'gradient_shadow_text_css_default', 'shiki_css_default',
];
// Prendre la feuille du thème si la version intégrée à la rc.1 est absente.
const themeStyleFiles = {
  base_css_default: 'base.css',
  corner_shape_css_default: 'corner-shape.css',
  design_platform_css_default: 'design-platform.css',
  focus_css_default: 'focus.css',
  onboarding_css_default: 'onboarding.css',
  scrollbar_css_default: 'scrollbar.css',
  gradient_shadow_text_css_default: 'gradient-shadow-text.css',
  shiki_css_default: 'shiki.css',
};
for (const name of requiredThemeStyles) {
  if (typeof themeStyles[name] === 'string') continue;
  const path = process.argv[4] + '/' + themeStyleFiles[name];
  if (fs.existsSync(path)) themeStyles[name] = fs.readFileSync(path, 'utf8');
}
for (const name of requiredThemeStyles) {
  if (typeof themeStyles[name] !== 'string') {
    throw new Error('Style officiel manquant · ' + name + ' (ni variable de la rc.1 ni feuille CSS de la rc.2)');
  }
}
process.stdout.write(JSON.stringify({
  frontendVersion: pkg.version,
  primitivesRange: pkg.devDependencies?.['@deepseek-ai/dsh-client-ui-primitives'] || null,
  electron: process.versions.electron,
  electronNode: process.version,
  html,
  assets,
  themeStyles: Object.fromEntries(requiredThemeStyles.map((name) => [name, themeStyles[name]])),
}));
`
  const output = execFileSync(ELECTRON, ['-e', reader, FRONTEND, ASAR, THEME_CLIENT, THEME_SRC_STYLES], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
  const parsed = JSON.parse(output)
  parsed.asarSha256 = createHash('sha256').update(readFileSync(ASAR)).digest('hex')
  for (const asset of Object.values(parsed.assets)) {
    asset.body = Buffer.from(asset.base64, 'base64')
    asset.sha256 ??= createHash('sha256').update(asset.body).digest('hex')
  }
  return parsed
}
