// Navigation par session dans Chromium avec le vrai client.js et les composants de DSH.
// La navigation et les API sont simulées sur la boucle locale. Aucun accès aux forges.
// Exécution avec ego-browser nodejs, en précisant les chemins de DSH et du dépôt en préambule.
// Résolution des chemins seuls avec node scripts/verify-session-ui-chromium.mjs --print-paths

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SESSION_A = 'session-a'
const SESSION_B = 'session-b'
const GLOBAL_PANEL = 'session-superagent'
const RIGHT_KIND = 'sessionSuperagent'
const SPACE_NAME = 'dsh-session-ui-task-28'
const results = []
const apiLog = []
const screenshots = []
const observations = []

function fail(message) {
  console.error('verify-session-ui-chromium: ' + message)
  process.exit(2)
}
function resolveRepo(env, importUrl, cwd) {
  if (env.DSH_SUPERAGENT_REPO) return resolve(env.DSH_SUPERAGENT_REPO)
  if (typeof importUrl === 'string' && importUrl.startsWith('file:') && !importUrl.includes('[eval')) {
    return resolve(dirname(fileURLToPath(importUrl)), '..')
  }
  return cwd
}
const REPO = resolveRepo(process.env, import.meta.url, process.cwd())
if (!existsSync(join(REPO, 'client.js'))) fail('Racine du dépôt inaccessible · ' + REPO)
// Le chemin absolu permet aussi l’exécution sur l’entrée standard de ego-browser.
const { loadInstalledAssets, resolveUiModules } = await import(pathToFileURL(join(REPO, 'scripts', 'lib-chromium-modules.mjs')).href)
const { resolveChromiumInstall } = await import(pathToFileURL(join(REPO, 'scripts', 'lib-chromium-install.mjs')).href)
let INSTALL
try { INSTALL = resolveChromiumInstall() } catch (error) { fail(error.message) }
const ASAR = INSTALL.asar
const FRONTEND = `${ASAR}/dsh/node_modules/@deepseek-ai/dsh-web-frontend`
const THEME_CLIENT = `${ASAR}/dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/lib/client.js`
const ARTIFACTS = process.env.DSH_SESSION_UI_ARTIFACTS
  ? resolve(process.env.DSH_SESSION_UI_ARTIFACTS)
  : join(REPO, 'tmp-artifacts', 'session-ui-interactive')
if (process.argv.includes('--print-paths')) {
  console.log(JSON.stringify({ repo: REPO, installRoot: INSTALL.root,
    asar: ASAR, electron: INSTALL.electron, source: INSTALL.source,
    frontend: FRONTEND, themeClient: THEME_CLIENT, artifacts: ARTIFACTS }, null, 2))
  process.exit(0)
}

const sha256 = (body) => createHash('sha256').update(body).digest('hex')
function check(name, pass, detail) {
  const row = { name, pass: Boolean(pass), detail }
  results.push(row)
  console.log(`${row.pass ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`)
  return row.pass
}
function observe(name, detail) {
  observations.push({ name, detail })
  console.log(`OBSERVE ${name} ${JSON.stringify(detail)}`)
}
async function waitFor(predicate, timeout = 6000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = predicate()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('Délai dépassé pendant le test local')
}

const CAPTURE_FACADE = `
Object.defineProperty(navigator, 'language', { configurable: true, value: 'fr-FR' });
window.__captureErrors = [];
window.__networkViolations = [];
window.__registrations = {};
window.__definitions = [];
window.__navigationCalls = { selectPanel: [], openTab: [], hide: [] };
window.__ModuleLoader__ = {
  create(options) { window.__capturedModules = options.staticModules; window.__captured = true; throw new Error('intentional-capture-stop'); },
  load(options) { window.__clientFactory = options.factory; window.__clientCaptured = true; },
};
window.addEventListener('error', (event) => window.__captureErrors.push(String(event.message || event.error || '')));
window.addEventListener('unhandledrejection', (event) => window.__captureErrors.push(String(event.reason || '')));
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const raw = typeof input === 'string' ? input : input && input.url;
  const url = new URL(raw, location.href);
  if (url.origin !== location.origin) {
    window.__networkViolations.push(url.href);
    return Promise.reject(new Error('Requête externe interdite dans le banc'));
  }
  return nativeFetch(input, { ...(init || {}), cache: 'no-store' });
};
`
const HARNESS_CSS = `
html,body{margin:0;min-height:100%;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
#root{display:none!important}button,input,select,textarea{font:inherit}
.harness{height:100vh;display:grid;grid-template-columns:180px minmax(0,1fr);overflow:hidden}
.harness.has-right{grid-template-columns:180px minmax(0,1fr) minmax(0,520px)}
.harness-nav{padding:16px 10px;background:var(--dsw-specific-sidebar-fill);display:flex;flex-direction:column;gap:8px}
.harness-nav button{min-height:36px;text-align:left}.harness-main,.harness-right{min-width:0;min-height:0;overflow:hidden}
.harness-right{border-left:1px solid var(--dsw-alias-border-l3)}
.harness-header{height:52px;display:flex;align-items:center;justify-content:space-between;padding:0 16px;border-bottom:1px solid var(--dsw-alias-border-l3)}
.harness-right-title{height:44px;display:flex;align-items:center;justify-content:space-between;padding:0 12px;border-bottom:1px solid var(--dsw-alias-border-l3)}
.harness-right-body{height:calc(100% - 44px)}.harness-conversation{height:calc(100% - 52px);padding:24px}
@media(max-width:700px){.harness{grid-template-columns:64px minmax(0,1fr)}.harness.has-right{grid-template-columns:64px minmax(0,1fr) 50vw}.harness-nav{padding:8px 4px}.harness-nav button{font-size:11px;padding:4px}}
`
const HARNESS_MODULE = `
try {
  const deadline = Date.now() + 15000;
  while (!window.__captured && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  if (!window.__captured) throw new Error('Modules statiques de DSH absents');
  const modules = await (${resolveUiModules.toString()})(window.__ModuleLoader__, window.__capturedModules, window.__uiPaths);
  const React = modules.react;
  const ReactDOM = modules['react-dom/client'];
  await import('/client.js');
  if (!window.__clientCaptured) throw new Error('Le module client.js ne s’est pas enregistré');
  const localRequire = (name) => {
    if (Object.prototype.hasOwnProperty.call(modules, name)) return modules[name];
    if (name === 'cordis' || name === 'zod') return {};
    throw new Error('Module absent de DSH · ' + name);
  };
  const plugin = window.__clientFactory(localRequire);
  const nav = { panel: null, right: false, sessionId: ${JSON.stringify(SESSION_A)} };
  const listeners = new Set();
  const viewListeners = new Set();
  const rightTabs = [{ id:'other-kind', sessionId:${JSON.stringify(SESSION_A)}, kind:'other', visible:true }];
  const emit = () => { for (const fn of listeners) fn(); };
  const publishRight = () => { emit(); for (const fn of [...viewListeners]) fn(); };
  const catalog = { phase:'ready', byId:{ ${JSON.stringify(SESSION_A)}:{title:'Session courante'}, ${JSON.stringify(SESSION_B)}:{title:'Session cible'} } };
  const services = {
    layout: { selectPanel(id) {
      if (id !== null && id !== ${JSON.stringify(GLOBAL_PANEL)}) throw new Error('Panneau inconnu · ' + id);
      window.__navigationCalls.selectPanel.push(id); nav.panel = id; emit();
    } },
    sidebarRight: {
      openTab(kind) {
        if (kind !== ${JSON.stringify(RIGHT_KIND)}) throw new Error('Type de volet droit inconnu · ' + kind);
        window.__navigationCalls.openTab.push([kind]);
        const existing = rightTabs.find((tab) => tab.sessionId === nav.sessionId && tab.kind === kind);
        if (existing) existing.visible = true;
        else rightTabs.push({id:'session-tab',sessionId:nav.sessionId,kind,visible:true});
        nav.right = true; publishRight();
      },
      view: { subscribe(listener) { viewListeners.add(listener); return () => viewListeners.delete(listener); } },
      tabsIn(sessionId) { return rightTabs.filter((tab) => tab.sessionId === sessionId); },
      hide(id) {
        window.__navigationCalls.hide.push(id);
        const tab = rightTabs.find((item) => item.id === id && item.sessionId === nav.sessionId);
        if (!tab) throw new Error('Onglet du volet droit inconnu · ' + id);
        tab.visible = false; nav.right = false; publishRight();
      },
    },
    sidebarRightTabs: { register(definition) { window.__definitions.push(definition); return () => {}; } },
    sessions: { list:{getSnapshot:() => catalog}, refresh:async () => {} },
    uiWorkspace: { openSession(id) { nav.sessionId = id; emit(); } },
  };
  const ctx = {
    get:(name) => services[name], effect:(fn) => fn(),
    slots:{
      inject:(_name,fn) => fn(),
      register(options,Component) {
        const key = options.name + '#' + (options.id || options.key);
        window.__registrations[key] = { options, Component };
        return () => {};
      },
    },
  };
  plugin.apply(ctx);
  function HostApp() {
    const [, redraw] = React.useState(0);
    React.useEffect(() => { const fn = () => redraw((n) => n + 1); listeners.add(fn); return () => listeners.delete(fn); }, []);
    const global = window.__registrations['main#${GLOBAL_PANEL}'];
    const globalNav = window.__registrations['sidebar.panellist#${GLOBAL_PANEL}'];
    const header = window.__registrations['conversation.session.header.utilities#session-superagent-current'];
    const right = window.__registrations['sidebar.right.pane.tab#dsh-session-superagent/session'];
    const title = window.__registrations['sidebar.right.pane.tab.title#dsh-session-superagent/session'];
    if (!global || !globalNav || !header || !right || !title) throw new Error('Enregistrement incomplet des emplacements DSH');
    return React.createElement('div',{className:'harness' + (nav.right ? ' has-right':'')},
      React.createElement('nav',{className:'harness-nav','aria-label':'Navigation de recette'},
        React.createElement('button',{id:'nav-conversation',onClick:() => services.layout.selectPanel(null)},'Session courante'),
        React.createElement('button',{id:'nav-global',onClick:() => services.layout.selectPanel(${JSON.stringify(GLOBAL_PANEL)})},
          React.createElement(globalNav.Component),globalNav.options.label()),
        // Issue #153 : commande hôte — replie/déploie le volet SANS toucher à l'inventaire
        // des onglets (c'est le scénario de l'issue : la valeur annoncée doit suivre).
        React.createElement('button',{id:'nav-host-right',onClick:() => { nav.right = !nav.right; publishRight(); }},
          'Commande hôte : volet droit')),
      React.createElement('main',{className:'harness-main'}, nav.panel === ${JSON.stringify(GLOBAL_PANEL)}
        ? React.createElement('section',{id:'global-panel'},React.createElement(global.Component))
        : React.createElement('section',{id:'conversation-panel'},
          React.createElement('header',{className:'harness-header'},React.createElement('strong',null,'Session courante · ' + nav.sessionId),React.createElement(header.Component,{sessionId:nav.sessionId})),
          React.createElement('div',{className:'harness-conversation'},'Exemple de conversation'))),
      nav.right ? React.createElement('aside',{id:'right-panel',className:'harness-right','data-session-id':nav.sessionId},
        React.createElement('div',{className:'harness-right-title'},React.createElement(title.Component),React.createElement('button',{id:'right-hide',onClick:() => services.sidebarRight.hide('session-tab')},'Replier')),
        React.createElement('div',{className:'harness-right-body'},React.createElement(right.Component,{sessionId:nav.sessionId,
          // Issue #153 : l'hôte lie useTabInfo au corps de l'onglet — le signal natif de
          // visibilité suit ici l'état du volet (nav.right), comme dans le vrai hôte.
          useTabInfo:() => ({ tab: { visible: nav.right } })}))) : null);
  }
  ReactDOM.createRoot(document.getElementById('app')).render(React.createElement(HostApp));
  window.__getNavigation = () => ({ panel:nav.panel, right:nav.right, sessionId:nav.sessionId,
    tabs:rightTabs.map((tab) => ({id:tab.id,sessionId:tab.sessionId,kind:tab.kind,visible:tab.visible})) });
  window.__harnessReady = true;
} catch (error) { window.__harnessError = String(error && error.stack || error); throw error; }
`
function htmlFor(installed) {
  const styles = Object.keys(installed.assets).filter((name) => name.endsWith('.css'))
  const entry = Object.keys(installed.assets).find((name) => name.endsWith('.js') && /index-/.test(name))
  if (!entry) throw new Error('Point d’entrée JavaScript de DSH introuvable')
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>task-22 session UI</title>${styles.map((name) => `<link rel="stylesheet" href="/${name}">`).join('')}<style>${Object.values(installed.themeStyles).join('\n')}</style><style>${HARNESS_CSS}</style><script>${CAPTURE_FACADE}
window.__uiPaths = ${JSON.stringify(Object.keys(installed.assets).filter((name) => name.startsWith('ui/')))};</script></head><body><div id="root"></div><div id="app"></div><script type="module" src="/${entry}"></script><script type="module">${HARNESS_MODULE.replaceAll('</script', '<\\/script')}</script></body></html>`
}

function watcher(repo, sessionId) {
  return { id:`${repo}#${sessionId}`, repo, sessionId, createdAt:'2026-12-01T10:00:00Z', provider:'github', intervalSec:60, enabled:true, observe:false,
    title:sessionId === SESSION_A ? 'Suivi du projet actuel' : 'Suivi du projet cible', note:'', ackLabel:'SuperAgent:traité',
    filters:{labels:[],ignoreLabels:[],onlyAssigned:false,onlyNewComments:false,assignee:null,allowAuthors:[]},
    priority:{reopened:true,comments:true,labels:true,unassigned:false,stale:false}, history:[],filteredLog:[],events:[] }
}
const goals = new Map([[SESSION_A, 'Vérifier le parcours de publication'], [SESSION_B, 'Réviser le guide']])
const sharing = { ownerProfile: 'desktop', readerProfile: 'web' }
let granted = false
const fixture = { watchers:[watcher('fixture/current', SESSION_A), watcher('fixture/target', SESSION_B)] }
function stateFor(url) {
  const global = url.searchParams.get('scope') === 'global'
  const sessionId = url.searchParams.get('sessionId')
  const watchers = global ? fixture.watchers : fixture.watchers.filter((item) => item.sessionId === sessionId)
  return { routeBase:'/session-superagent', serverVersion:repoPackage.version, runningVersion:repoPackage.version, installedVersion:repoPackage.version,
    brandName:'SuperAgent', locale:'fr', modular:{locale:'fr',records:{},execution:{},health:[]}, sessionTitle:sessionId === SESSION_A ? 'Session courante' : sessionId === SESSION_B ? 'Session cible' : null,
    sessionGoal:goals.has(sessionId) ? { objective:goals.get(sessionId) } : null, defaults:{sessionMaxWakes:12,maxWakesPerHour:6,isolateKeepDays:3,batchLimit:5},
    ...(!global && sessionId === SESSION_A ? { sharing, shared: [{
      readOnly: true, ownerProfile: 'web', repo: 'equipe/lecture', host: 'gitlab.exemple.fr',
      provider: 'gitlab', kind: 'repository', status: 'partial', lastPoll: '2026-12-12T12:00:00Z',
    }] } : {}),
    credentials:{token:'configured',sshKeyPath:'none'}, gh:{ok:true,version:'fixture'}, watchers }
}
function json(response, status, body) {
  response.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
  response.end(JSON.stringify(body))
}
async function startServer(installed, clientSource) {
  const html = htmlFor(installed)
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1')
      const method = request.method || 'GET'
      let body = ''
      for await (const chunk of request) body += chunk
      if (url.pathname.startsWith('/session-superagent')) apiLog.push({method,path:url.pathname + url.search,body})
      if (method === 'GET' && url.pathname === '/session-superagent/state') return json(response, 200, stateFor(url))
      if (method === 'GET' && url.pathname === '/session-superagent/update') return json(response, 200, {current:repoPackage.version,latest:repoPackage.version,hasUpdate:false})
      if (method === 'GET' && url.pathname === '/session-superagent/client-note') return json(response, 200, {ok:true})
      if (method === 'POST' && url.pathname === '/session-superagent/goal') {
        const { sessionId, objective } = JSON.parse(body)
        if (sessionId !== SESSION_A || !objective) return json(response, 403, {error:'Objectif de recette non autorisé'})
        goals.set(sessionId, objective)
        return json(response, 200, {ok:true,sessionGoal:{objective}})
      }
      if (method === 'POST' && url.pathname === '/session-superagent/watch') {
        const next = JSON.parse(body || '{}')
        if (['share-preview', 'share-apply'].includes(next.action)) {
          const operation = granted ? 'revoke' : 'grant'
          const confirmation = (granted ? 'b' : 'a').repeat(64)
          if (next.sessionId !== SESSION_A || next.viewer !== 'lecture-web' || next.id !== fixture.watchers[0].id ||
              next.createdAt !== fixture.watchers[0].createdAt) return json(response, 403, {error:'Cible de partage incorrecte'})
          if (next.action === 'share-preview') return json(response, 200, { ok:true, ...sharing, applied:false, operation, confirmation })
          if (next.confirm !== true || next.operation !== operation || next.confirmation !== confirmation) {
            return json(response, 409, {error:'Aperçu de partage périmé'})
          }
          granted = !granted
          return json(response, 200, { ok:true, ...sharing, applied:true, operation })
        }
        if (!next.repo || ![SESSION_A,SESSION_B].includes(next.sessionId)) return json(response, 400, {error:'Le test requiert un dépôt et une session valides'})
        let entry = fixture.watchers.find((item) => item.repo === next.repo && item.sessionId === next.sessionId)
        if (!entry) { entry = watcher(next.repo, next.sessionId); fixture.watchers.push(entry) }
        return json(response, 200, {ok:true,id:entry.id,warnings:[]})
      }
      if (url.pathname.startsWith('/session-superagent/') && method !== 'GET') return json(response, 403, {error:'Écriture refusée par le banc'})
      if (url.pathname === '/') { response.writeHead(200, {'content-type':'text/html; charset=utf-8','cache-control':'no-store'}); return response.end(html) }
      if (url.pathname === '/client.js') { response.writeHead(200, {'content-type':'text/javascript; charset=utf-8','cache-control':'no-store'}); return response.end(clientSource) }
      const asset = installed.assets[url.pathname.slice(1)]
      if (asset) { response.writeHead(200, {'content-type':url.pathname.endsWith('.css') ? 'text/css; charset=utf-8':'text/javascript; charset=utf-8','cache-control':'no-store'}); return response.end(asset.body) }
      return json(response, 404, {error:'Ressource introuvable.'})
    } catch (error) { return json(response, 500, {error:String(error && error.message || error)}) }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return { server, origin:`http://127.0.0.1:${server.address().port}` }
}

if (process.argv.includes('--print-harness')) {
  console.log(htmlFor({ assets: { 'assets/index-test.js': {} }, themeStyles: {} }))
  process.exit(0)
}

mkdirSync(ARTIFACTS, { recursive: true })
const installed = loadInstalledAssets(INSTALL)
const repoPackage = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
const clientSource = readFileSync(join(REPO, 'client.js'), 'utf8')
const clientSha256 = sha256(clientSource)
const scriptSha256 = sha256(readFileSync(join(REPO, 'scripts', 'verify-session-ui-chromium.mjs')))
const { server, origin } = await startServer(installed, clientSource)
const task = await taskSpace(SPACE_NAME)
const page = task.page('p1')
let chromium = 'unknown'
async function shot(name) {
  const path = join(ARTIFACTS, name + '.png')
  await page.screenshot({ path, fullPage:false })
  const bytes = readFileSync(path).length
  if (bytes <= 0) throw new Error('Capture vide · ' + path)
  screenshots.push({name,path,bytes,sha256:sha256(readFileSync(path))})
  console.log('SCREENSHOT ' + path + ' bytes=' + bytes)
}
async function theme(dark) {
  await page.evaluate((value) => {
    if (value) document.body.setAttribute('data-ds-dark-theme','true')
    else document.body.removeAttribute('data-ds-dark-theme')
    document.documentElement.style.colorScheme = value ? 'dark' : 'light'
  }, dark)
  // Attendre la fin de la transition des onglets avant de mesurer les couleurs et l’indicateur.
  await page.evaluate(async () => {
    const nodes = [...document.querySelectorAll("[role='tablist']")]
      .flatMap((root) => [root, ...root.querySelectorAll('*')])
    const animations = nodes.flatMap((node) => node.getAnimations())
    await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)))
  })
}
async function openGlobal() {
  await page.click('#nav-global')
  await page.waitForFunction(() => document.querySelector('#global-panel .dt-page h1')?.textContent === 'SuperAgent'
    && !document.querySelector('#global-panel')?.innerText.includes('Chargement…'), undefined, {timeout:15000})
}
async function openRight() {
  await page.click("button[aria-label='SuperAgent de cette session']")
  await page.waitForFunction(() => document.querySelector('#right-panel .dt-page h1')?.textContent === 'SuperAgent'
    && !document.querySelector('#right-panel')?.innerText.includes('Chargement…'), undefined, {timeout:15000})
}
async function measure(selector) {
  return page.evaluate((sel) => {
    const node = document.querySelector(sel)
    return { viewport:innerWidth, documentOverflow:document.documentElement.scrollWidth > innerWidth + 1,
      rootOverflow:node ? node.scrollWidth > node.clientWidth + 1 : null,
      clientWidth:node?.clientWidth, scrollWidth:node?.scrollWidth }
  }, selector)
}
async function inspectTabs(container) {
  return page.evaluate((sel) => [...document.querySelectorAll(sel + (sel === '#right-panel' ? ' #sa-session-sections button' : " [role='tab']"))].map((node) => {
    const style = getComputedStyle(node)
    const rect = node.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(node)
    const textRect = range.getBoundingClientRect()
    const x = textRect.left + textRect.width / 2
    const y = textRect.top + textRect.height / 2
    const hit = textRect.width > 0 && textRect.height > 0 ? document.elementFromPoint(x, y) : null
    const styleKeys = ['color','backgroundColor','display','visibility','opacity','overflow','fontSize','fontWeight','textIndent','clipPath','filter','mixBlendMode','transform','zIndex','boxShadow','webkitTextFillColor','webkitTextStrokeColor']
    const pseudo = ['::before','::after'].map((name) => {
      const value = getComputedStyle(node, name)
      return {name,content:value.content,style:Object.fromEntries(styleKeys.map((key) => [key,value[key]]))}
    })
    const ancestors = []
    for (let parent = node.parentElement; parent && ancestors.length < 4; parent = parent.parentElement) {
      const parentStyle = getComputedStyle(parent)
      ancestors.push({tag:parent.tagName,id:parent.id,class:parent.getAttribute('class'),
        style:Object.fromEntries(styleKeys.map((key) => [key,parentStyle[key]])),
        pseudo:['::before','::after'].map((name) => {
          const value = getComputedStyle(parent, name)
          return {name,content:value.content,style:Object.fromEntries(styleKeys.map((key) => [key,value[key]]))}
        })})
    }
    const matchedRules = []
    if (node.getAttribute('aria-selected') === 'true') {
      const visit = (rules, conditions = []) => {
        for (const rule of rules) {
          if (rule.selectorText) {
            let matches = false
            try { matches = node.matches(rule.selectorText) } catch {}
            if (matches) matchedRules.push({selector:rule.selectorText,conditions,cssText:rule.cssText})
          }
          if (rule.cssRules) visit(rule.cssRules, [...conditions, rule.conditionText || rule.name || rule.type])
        }
      }
      for (const sheet of document.styleSheets) {
        try { visit(sheet.cssRules) } catch {}
      }
    }
    return {
      id:node.id, text:node.textContent, selected:node.getAttribute('aria-selected'), html:node.outerHTML,
      rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},
      textRect:{x:textRect.x,y:textRect.y,width:textRect.width,height:textRect.height},
      style:Object.fromEntries(styleKeys.map((key) => [key,style[key]])),
      hit:hit ? {tag:hit.tagName,id:hit.id,class:hit.getAttribute('class'),text:hit.textContent} : null,
      pseudo, ancestors, matchedRules,
      children:[...node.children].map((child) => {
        const childStyle = getComputedStyle(child)
        const childRect = child.getBoundingClientRect()
        return {tag:child.tagName,class:child.getAttribute('class'),text:child.textContent,
          rect:{x:childRect.x,y:childRect.y,width:childRect.width,height:childRect.height},
          style:Object.fromEntries(styleKeys.map((key) => [key,childStyle[key]]))}
      }),
    }
  }), container)
}
async function waitHeader(pressed) {
  await page.waitForFunction((expected) => {
    const button = document.querySelector("button[aria-label='SuperAgent de cette session']")
    return button?.getAttribute('aria-pressed') === String(expected)
      && Boolean(document.querySelector('#right-panel')) === expected
  }, pressed, {timeout:10000})
}
async function exerciseTabs(container) {
  const sequence = [
    ['ArrowRight','sa-main-tab-judge'], ['ArrowLeft','sa-main-tab-overview'],
    ['End','sa-main-tab-modular'], ['Home','sa-main-tab-overview'],
    ['ArrowLeft','sa-main-tab-modular'], ['ArrowRight','sa-main-tab-overview'],
  ]
  await page.focus(container + ' #sa-main-tab-overview')
  const actual = []
  for (const [key,id] of sequence) {
    await page.keyboard.press(key)
    await page.waitForFunction(({root,expected}) => document.activeElement?.id === expected
      && document.querySelector(root + ' #' + expected)?.getAttribute('aria-selected') === 'true',
    {root:container,expected:id}, {timeout:6000})
    actual.push([key,await page.evaluate(() => document.activeElement?.id)])
  }
  check(container + ' navigation au clavier et focus', JSON.stringify(actual) === JSON.stringify(sequence), actual)
}
async function tabVisibility(container) {
  return page.evaluate((root) => {
    const selected = document.querySelector(root + (root === '#right-panel'
      ? ' #sa-session-sections [aria-pressed=true]' : " [role='tab'][aria-selected='true']"))
    if (!selected) return {missing:true}
    const range = document.createRange()
    range.selectNodeContents(selected)
    const rect = range.getBoundingClientRect()
    const style = getComputedStyle(selected)
    const probe = document.createElement('span')
    probe.style.color = 'var(--dsw-alias-label-primary)'
    document.body.appendChild(probe)
    const expectedColor = getComputedStyle(probe).color
    probe.remove()
    const indicator = [...selected.parentElement.children].find((node) => String(node.className).includes('indicator'))
    return {
      id:selected.id,text:selected.textContent,rect:{width:rect.width,height:rect.height},
      color:style.color,textFill:style.webkitTextFillColor,expectedColor,
      visibility:style.visibility,opacity:style.opacity,
      indicatorBackground:indicator ? getComputedStyle(indicator).backgroundColor : null,
    }
  }, container)
}

try {
  await page.cdp('Emulation.setDeviceMetricsOverride', {width:1440,height:1000,deviceScaleFactor:1,mobile:false})
  try {
    const info = await page.cdp('Browser.getWindowForTarget', {})
    await page.cdp('Browser.setWindowBounds', {windowId:info.windowId,bounds:{windowState:'normal',left:-10000,top:-10000,width:1440,height:1000}})
    observe('Fenêtre du navigateur hors écran', {left:-10000,top:-10000})
  } catch (error) { observe('Déplacement hors écran impossible, une seule page reste active', String(error && error.message || error)) }
  await page.goto(origin)
  await page.waitForFunction(() => window.__harnessReady === true || window.__harnessError, undefined, {timeout:25000})
  const harnessError = await page.evaluate(() => window.__harnessError || null)
  if (harnessError) throw new Error(harnessError)
  await page.waitForSelector("button[aria-label='SuperAgent de cette session']", {state:'visible',timeout:15000})
  const browser = await page.evaluate(async () => ({userAgent:navigator.userAgent,highEntropy:navigator.userAgentData ? await navigator.userAgentData.getHighEntropyValues(['fullVersionList']) : null}))
  chromium = browser.highEntropy?.fullVersionList?.find((item) => item.brand === 'Chromium')?.version || browser.userAgent.match(/Chrome\/([^ ]+)/)?.[1] || 'unknown'
  check('Chromium et le module client.js sont chargés', /^\d+\./.test(chromium), {chromium,origin})

  const registration = await page.evaluate(() => ({
    keys:Object.keys(window.__registrations),
    definitions:window.__definitions.map((item) => ({id:item.id,kind:item.kind,guide:item.guide?.length})),
    headerText:document.querySelector("button[aria-label='SuperAgent de cette session']")?.textContent || '',
    headerSvg:Boolean(document.querySelector("button[aria-label='SuperAgent de cette session'] svg")),
  }))
  check('Le panneau global, l’en-tête et le volet droit sont enregistrés', ['main#session-superagent','sidebar.panellist#session-superagent','sidebar.right.pane.tab#dsh-session-superagent/session','sidebar.right.pane.tab.title#dsh-session-superagent/session','conversation.session.header.utilities#session-superagent-current'].every((key) => registration.keys.includes(key))
    && registration.definitions.some((item) => item.id === 'dsh-session-superagent/session' && item.kind === RIGHT_KIND && item.guide === 1)
    && registration.headerText === '' && registration.headerSvg, registration)
  check('L’ancienne colonne centrale reste absente', !registration.keys.includes('conversation.view#session-superagent-desk'), registration.keys)

  const headerSelector = "button[aria-label='SuperAgent de cette session']"
  const initialHeader = await page.evaluate((selector) => ({
    pressed:document.querySelector(selector)?.getAttribute('aria-pressed'),
    title:document.querySelector(selector)?.getAttribute('title'),
  }), headerSelector)
  check('Le bouton affiche aria-pressed=false et utilise l’infobulle native sans attribut title', initialHeader.pressed === 'false' && initialHeader.title === null, initialHeader)
  let tooltipOpened = false
  let tooltipDiagnostic = null
  try {
    await page.hover(headerSelector, {label:'Afficher l’infobulle de l’en-tête'})
    await page.waitForFunction((selector) => {
      const trigger = document.querySelector(selector)
      const id = trigger?.getAttribute('aria-describedby')
      const described = id ? document.getElementById(id) : null
      const candidates = [...document.querySelectorAll("[role='tooltip'], [data-pinned]")]
      const bubble = described || candidates.find((node) => node.textContent?.trim() === 'SuperAgent de cette session')
      const style = bubble ? getComputedStyle(bubble) : null
      return Boolean(bubble && style.display !== 'none' && style.visibility === 'visible')
    }, headerSelector, {timeout:3000})
    tooltipOpened = true
  } catch (error) {
    tooltipDiagnostic = await page.evaluate(({selector,message}) => ({
      trigger:document.querySelector(selector)?.outerHTML,
      active:document.activeElement?.outerHTML,
      describedBy:document.querySelector(selector)?.getAttribute('aria-describedby'),
      candidates:[...document.querySelectorAll("[role='tooltip'], [data-pinned]")].map((node) => node.outerHTML),
      bodyTail:document.body.innerHTML.slice(-3000),
      error:message,
    }), {selector:headerSelector,message:String(error && error.message || error)})
  }
  check('Le survol affiche l’infobulle de DSH', tooltipOpened, tooltipDiagnostic)
  observe('DOM de l’infobulle de l’en-tête', tooltipDiagnostic || {opened:true})
  let tooltipDismissed = false
  if (tooltipOpened) {
    // Le clic épingle l’infobulle. Vérifier qu’elle reste visible jusqu’à Échap.
    await page.click(headerSelector)
    await waitHeader(true)
    await page.mouse.move(20, 200, {label:'Quitter l’infobulle épinglée'})
    await page.keyboard.press('Escape')
    try {
      await page.waitForFunction((selector) => {
        const trigger = document.querySelector(selector)
        const id = trigger?.getAttribute('aria-describedby')
        const described = id ? document.getElementById(id) : null
        const candidates = [...document.querySelectorAll("[role='tooltip'], [data-pinned]")]
        const bubble = described || candidates.find((node) => node.textContent?.trim() === 'SuperAgent de cette session')
        if (!bubble) return true
        const style = getComputedStyle(bubble)
        return style.display === 'none' || style.visibility !== 'visible'
      }, headerSelector, {timeout:3000})
      tooltipDismissed = true
    } catch {}
  }
  check('Échap ferme l’infobulle', tooltipDismissed)
  if (await page.evaluate(() => Boolean(document.querySelector('#right-hide')))) {
    await page.click('#right-hide')
    await waitHeader(false)
  }
  // Remettre à zéro le compteur des appels avant de mesurer Entrée et Espace.
  await page.evaluate(() => {
    window.__navigationCalls.openTab.length = 0
    window.__navigationCalls.hide.length = 0
  })

  await page.focus(headerSelector)
  const keyboardHeader = []
  for (const [key,pressed] of [['Enter',true],['Enter',false],['Space',true],['Space',false]]) {
    await page.keyboard.press(key)
    await waitHeader(pressed)
    keyboardHeader.push([key,pressed])
  }
  const headerCalls = await page.evaluate(() => window.__navigationCalls)
  check('Entrée, Espace et les fermetures successives synchronisent aria-pressed', headerCalls.openTab.length === 2
    && JSON.stringify(headerCalls.hide) === JSON.stringify(['session-tab','session-tab']), {keyboardHeader,headerCalls})

  // Issue #153 : la commande hôte replie puis redéploie le volet droit SANS toucher à
  // l'inventaire des onglets — l'annoncé du bouton d'en-tête suit le signal natif
  // (useTabInfo().tab.visible), pas l'inventaire périmé.
  await openRight()
  const beforeHostToggle = await page.evaluate((selector) => ({
    pressed: document.querySelector(selector)?.getAttribute('aria-pressed'),
    tabs: window.__getNavigation().tabs,
  }), headerSelector)
  await page.click('#nav-host-right')
  await page.waitForFunction((selector) => {
    const button = document.querySelector(selector)
    return button?.getAttribute('aria-pressed') === 'false' && !document.querySelector('#right-panel')
  }, headerSelector, {timeout:10000})
  const afterHostCollapse = await page.evaluate(() => window.__getNavigation().tabs)
  check('#153 commande hôte : repli → aria-pressed=false avec inventaire périmé (visible:true)',
    beforeHostToggle.pressed === 'true'
    && afterHostCollapse.some((tab) => tab.id === 'session-tab' && tab.kind === RIGHT_KIND && tab.visible === true),
    {beforeHostToggle, afterHostCollapse})
  await page.click('#nav-host-right')
  await waitHeader(true)
  check('#153 commande hôte : redéploiement → aria-pressed=true', true)
  await page.click('#nav-host-right')
  await waitHeader(false)

  await openRight()
  const right = await page.evaluate(() => ({sessionId:document.querySelector('#right-panel')?.getAttribute('data-session-id'),
    repos:[...document.querySelectorAll('#right-panel .dt-open')].map((node) => node.textContent),
    text:document.querySelector('#right-panel .dt-page-head')?.textContent,
    calls:window.__navigationCalls.openTab}))
  const rightReads = apiLog.filter((row) => row.method === 'GET' && row.path.startsWith('/session-superagent/state'))
  check('Le bouton ouvre le volet droit et charge la seule session A', right.sessionId === SESSION_A
    && JSON.stringify(right.repos) === JSON.stringify(['fixture/current'])
    && right.text?.includes('Session courante') && right.calls.every((args) => JSON.stringify(args) === JSON.stringify([RIGHT_KIND]))
    && rightReads.some((row) => row.path === '/session-superagent/state?sessionId=session-a')
    && !rightReads.some((row) => row.path.includes('scope=global')), {right,rightReads})

  const shared = await page.evaluate(() => ({
    name: document.querySelector('#sa-shared-title')?.textContent,
    label: document.querySelector('.sa-shared')?.textContent,
    commands: document.querySelectorAll('.sa-shared button, .sa-shared a, .sa-shared input').length,
  }))
  check('La session consulte le suivi partagé sans commande de modification',
    shared.name?.includes('Suivis en lecture seule') && shared.label?.includes('gitlab.exemple.fr/equipe/lecture')
    && shared.label.includes('Collecte partielle') && shared.commands === 0, shared)
  const toggle = '#right-panel .sa-sharing summary'
  const verify = '#right-panel .sa-sharing button:text-is("Vérifier le partage")'
  // Le clic sur l’en-tête de DSH peut avoir épinglé son infobulle.
  await page.mouse.move(20, 200)
  await page.keyboard.press('Escape')
  await page.focus(toggle)
  await page.keyboard.press('Enter')
  await page.selectOption('#sa-share-watch', fixture.watchers[0].id + '|' + fixture.watchers[0].createdAt)
  await page.fill('#sa-share-viewer', 'lecture-web')
  await page.focus(verify)
  await page.keyboard.press('Enter')
  const allow = 'button:text-is("Autoriser la lecture")'
  await page.waitForSelector(allow)
  await page.waitForFunction(() => document.querySelector('[role=dialog][aria-modal=true]')?.contains(document.activeElement))
  observe('Focus initial du partage', await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 230)))
  await page.keyboard.press('Escape')
  await page.waitForSelector(allow, { state:'hidden' })
  const focus = await page.evaluate(() => document.activeElement?.textContent)
  check('Échap ferme le partage sans autorisation et restitue le focus', !granted && focus === 'Vérifier le partage', { granted, focus })
  for (const dark of [false, true]) {
    const suffix = dark ? 'dark' : 'light'
    await theme(dark)
    await page.cdp('Emulation.setDeviceMetricsOverride', {width:628,height:1000,deviceScaleFactor:1,mobile:false})
    await page.evaluate(() => document.querySelector('.sa-sharing')?.scrollIntoView({block:'center'}))
    const layout = await measure('#right-panel .dt-page')
    check('Partage dans un volet de 314 px · ' + suffix, !layout.rootOverflow && !layout.documentOverflow, layout)
    await shot('session-partage-314-' + suffix)
    await page.click(verify)
    const command = dark ? 'button:text-is("Retirer l’accès")' : allow
    await page.waitForSelector(command)
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getTiming().iterations))
        .map(animation => animation.finished.catch(() => undefined)))
    })
    const summary = await page.evaluate(() => document.querySelector('[role=dialog][aria-modal=true]')?.innerText)
    check('La confirmation précise le projet et les deux sessions · ' + suffix,
      summary?.includes('github.com/fixture/current') && summary.includes('De Desktop (session-a) vers Web (lecture-web).'), summary)
    await shot('session-partage-confirmation-' + suffix)
    await page.click(command)
    await page.waitForFunction(text => document.querySelector('.sa-sharing [role=status]')?.textContent.includes(text),
      dark ? 'Accès retiré' : 'Lecture autorisée')
    check(dark ? 'Retrait de la lecture Web' : 'Octroi de la lecture Web', granted === !dark)
  }
  await page.cdp('Emulation.setDeviceMetricsOverride', {width:1440,height:1000,deviceScaleFactor:1,mobile:false})
  await page.click(toggle)
  const goalToggle = '#right-panel .dt-disclosure-row:has-text("Objectif de la session")'
  const goalField = '#right-panel textarea[aria-label="Objectif de la session"]'
  await page.focus(goalToggle)
  await page.keyboard.press('Enter')
  await page.waitForFunction((initial) => document.querySelector('#right-panel textarea')?.value === initial, goals.get(SESSION_A))
  const objective = 'Vérifier les nouvelles demandes de fusion'
  await page.fill(goalField, objective)
  await page.focus(goalToggle)
  await page.keyboard.press('Space')
  await page.waitForSelector(goalField, {state:'hidden',timeout:3000})
  await page.click(goalToggle)
  check('Le brouillon d’objectif survit au repli du volet', await page.evaluate((selector) => document.querySelector(selector)?.value, goalField) === objective)
  for (const dark of [false, true]) {
    await theme(dark)
    await shot('session-objective-' + (dark ? 'dark' : 'light'))
  }
  await page.click('#right-panel button:text-is("Enregistrer l’objectif")')
  const saved = await waitFor(() => apiLog.find((row) => row.method === 'POST' && row.path === '/session-superagent/goal'))
  await waitFor(() => apiLog.slice(apiLog.indexOf(saved) + 1).some(row => row.path === '/session-superagent/state?sessionId=session-a'))
  check('L’objectif écrit et relu appartient uniquement à la session A', JSON.parse(saved.body).sessionId === SESSION_A
    && goals.get(SESSION_A) === objective && goals.get(SESSION_B) === 'Réviser le guide'
    && apiLog.filter(row => row.path === '/session-superagent/goal').length === 1)
  await page.click('#right-hide')
  await openGlobal()
  const globalReadStart = apiLog.length
  await page.evaluate(() => [...document.querySelectorAll("#global-panel [role='tab']")].find((node) => node.textContent === 'Déclencheurs')?.scrollIntoView({block:'center',inline:'nearest'}))
  await page.focus("#global-panel [role='tab']:text-is(\"Déclencheurs\")")
  await page.keyboard.press('Enter')
  await page.selectOption("#global-panel select[aria-label='Session cible']", SESSION_B)
  await page.fill('#global-panel #watcher-new-repo', 'fixture/from-global')
  await page.evaluate(() => document.querySelector("#global-panel button[aria-label='Ajouter à la session sélectionnée']")?.scrollIntoView({block:'center',inline:'nearest'}))
  await page.focus("#global-panel button[aria-label='Ajouter à la session sélectionnée']")
  await page.keyboard.press('Enter')
  const created = await waitFor(() => apiLog.find((row) => row.method === 'POST' && row.path === '/session-superagent/watch' && row.body.includes('fixture/from-global')))
  await page.waitForFunction(() => document.querySelector('#global-panel #watcher-new-repo')?.value === '', undefined, {timeout:6000})
  const globalReads = apiLog.slice(globalReadStart).filter((row) => row.method === 'GET' && row.path.startsWith('/session-superagent/state'))
  const createBody = JSON.parse(created.body)
  check('Le panneau global crée un suivi pour B sans restreindre ses lectures à cette session', createBody.repo === 'fixture/from-global' && createBody.sessionId === SESSION_B
    && globalReads.every((row) => row.path === '/session-superagent/state?scope=global'), {createBody,globalReads})

  // Utiliser le clavier après l’enregistrement pour éviter une attente de visibilité hors écran.
  await page.evaluate(() => [...document.querySelectorAll("#global-panel [role='tab']")].find((node) => node.textContent === 'Vue d’ensemble')?.scrollIntoView({block:'center',inline:'nearest'}))
  await page.focus("#global-panel [role='tab']:text-is(\"Vue d’ensemble\")")
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('#global-panel .dt-open')].some((node) => node.textContent === 'fixture/from-global'), undefined, {timeout:6000})
  await theme(false); await shot('global-light')
  await theme(true); await shot('global-dark')

  await page.click('#nav-conversation')
  await openRight()
  const currentAfterGlobal = await page.evaluate(() => ({sessionId:document.querySelector('#right-panel')?.getAttribute('data-session-id'),
    repos:[...document.querySelectorAll('#right-panel .dt-open')].map((node) => node.textContent)}))
  check('Le choix de la session cible conserve la session courante du volet droit', currentAfterGlobal.sessionId === SESSION_A
    && JSON.stringify(currentAfterGlobal.repos) === JSON.stringify(['fixture/current']), currentAfterGlobal)
  await theme(false); await shot('session-light')
  await theme(true); await shot('session-dark')

  await page.cdp('Emulation.setDeviceMetricsOverride', {width:700,height:1000,deviceScaleFactor:1,mobile:false})
  await page.click('#right-hide'); await openGlobal()
  await exerciseTabs('#global-panel')
  await page.click('#nav-conversation'); await openRight()
  const sections = ['Vue d’ensemble', 'Tickets', 'Exécution', 'Santé', 'Boîte d’envoi', 'Brouillon']
  await page.focus('#sa-session-sections button')
  const visited = []
  for (const label of sections) {
    if (visited.length) await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await page.waitForFunction((name) => {
      const current = document.querySelector('#sa-session-sections [aria-pressed=true]')
      return current === document.activeElement && current?.textContent === name
        && document.querySelector('#right-panel .dt-tabpanel')?.innerText.trim().length > 0
    }, label, { timeout: 5000 })
    visited.push(await page.evaluate(() => {
      const current = document.activeElement
      const labelledBy = document.querySelector('#right-panel .dt-tabpanel').getAttribute('aria-labelledby')
      return { label: current.textContent, id: current.id, labelledBy }
    }))
  }
  check('Navigation clavier dans les six rubriques du volet', JSON.stringify(visited.map(v => v.label)) === JSON.stringify(sections), visited)
  check('Le panneau est nommé par la rubrique active du volet', new Set(visited.map(v => v.id)).size === 6
    && visited.every(v => v.id && v.labelledBy === v.id), visited)

  for (const container of ['global','session']) {
    if (container === 'global') {
      await page.click('#right-hide'); await openGlobal()
    } else {
      await page.click('#nav-conversation'); await openRight()
    }
    const root = container === 'global' ? '#global-panel' : '#right-panel'
    for (const dark of [false,true]) {
      await theme(dark)
      const layout = await measure(root + ' .dt-page')
      const selected = await tabVisibility(root)
      const visible = !selected.missing && selected.text?.trim() && selected.rect.width > 0 && selected.rect.height > 0
        && selected.visibility === 'visible' && selected.opacity === '1'
        && selected.color === selected.expectedColor && selected.textFill === selected.expectedColor
      check('700px ' + container + ' ' + (dark ? 'dark' : 'light') + ' onglet actif visible sans débordement horizontal',
        layout.viewport === 700 && layout.documentOverflow === false && layout.rootOverflow === false && Boolean(visible),
        {layout,selected})
      const name = container + '-700-' + (dark ? 'dark' : 'light')
      if (container === 'session' && dark) observe('Volet droit sombre à 700 px après transition, DOM et styles calculés', await inspectTabs(root))
      await shot(name)
    }
  }

  const pageErrors = await page.evaluate(() => ({errors:window.__captureErrors,network:window.__networkViolations,navigation:window.__getNavigation(),calls:window.__navigationCalls}))
  check('Aucune erreur du navigateur ni requête externe', pageErrors.errors.length === 0 && pageErrors.network.length === 0, pageErrors)
  check('Les captures couvrent les deux thèmes et les deux conteneurs à 700 px et en grand écran', ['global-light','global-dark','session-light','session-dark',
    'global-700-light','global-700-dark','session-700-light','session-700-dark'].every((name) => screenshots.some((item) => item.name === name)), screenshots)
} catch (error) {
  console.error('VERIFY_ERROR', error)
  check('Exécution du banc', false, String(error && error.stack || error))
  try {
    const last = await page.evaluate(() => ({ready:window.__harnessReady,error:window.__harnessError || null,errors:window.__captureErrors,body:document.body.innerText.slice(0,5000)}))
    writeFileSync(join(ARTIFACTS, 'last-page.json'), JSON.stringify(last, null, 2))
    console.error('LAST_PAGE ' + JSON.stringify(last))
  } catch {}
  process.exitCode = 1
} finally {
  if (results.some((row) => !row.pass)) process.exitCode = 1
  const summary = {task:'task-28',passed:results.filter((row) => row.pass).length,failed:results.filter((row) => !row.pass).length,
    total:results.length,failedNames:results.filter((row) => !row.pass).map((row) => row.name),exitCode:process.exitCode || 0,
    chromium,repo:REPO,repoVersion:repoPackage.version,clientSha256,scriptSha256,frontendVersion:installed.frontendVersion,
    asar:ASAR,asarSha256:installed.asarSha256,installSource:INSTALL.source,artifacts:ARTIFACTS,screenshots,observations,
    checks:results,unverified:['Les emplacements, les services de navigation et l’API HTTP sont simulés. Aucune écriture sur un dépôt réel.','Le banc ne couvre pas l’habillage DockKit de l’hôte, la lecture d’écran, les interactions tactiles, les méthodes de saisie ni la confirmation par l’utilisateur.']}
  writeFileSync(join(ARTIFACTS, 'summary.json'), JSON.stringify(summary, null, 2))
  writeFileSync(join(ARTIFACTS, 'api.json'), JSON.stringify(apiLog, null, 2))
  console.log('SUMMARY ' + JSON.stringify({passed:summary.passed,failed:summary.failed,total:summary.total,failedNames:summary.failedNames,exitCode:summary.exitCode,artifacts:ARTIFACTS,screenshots:screenshots.map((item) => item.path)}))
  const closing = new Promise((resolve) => server.close(resolve))
  server.closeAllConnections?.()
  await closing
}
