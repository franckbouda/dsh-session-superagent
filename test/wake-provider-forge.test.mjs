// Régression #38 — le texte de réveil doit nommer la forge effectivement surveillée,
// en chinois comme en français.
//
// Bug d'origine : wakeOptions ne portait `provider` que quand la locale était `fr`
// (`provider: normalizeWakeLocale(brand?.locale) === 'fr' ? entry.provider : undefined`).
// En zh (ou sans brand), une issue GitLab/Gitee recevait « réponds sur GitHub » alors que le
// canal de livraison était GitLab/Gitee — texte et canal de forges différentes.
// Le builder zh sait déjà produire les trois variantes (lib/watch.js) et, pour GitHub,
// `provider: 'github'` produit la chaîne identique à `undefined` : le passage
// inconditionnel ne change aucun snapshot GitHub.
import assert from 'node:assert/strict'
import { tempDir } from './fixtures/tmpdir.mjs'
import test from 'node:test'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-forge-zh-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

const { __test } = await import('../lib/index.js')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const parsed = (items) => ({ status: 200, etag: null, body: JSON.stringify(items) })
const issue = (n) => ({
  number: n,
  title: 't' + n,
  state: 'open',
  user: { login: 'u' },
  labels: [],
  assignees: [],
  comments: 0,
  html_url: 'https://github.com/o/r/issues/' + n,
  updated_at: '2026-11-20T14:31:52.000Z',
})

function makeCtx(tools) {
  const agent = { status: 'idle', followup: () => {} }
  return {
    tools: { register: (tool) => tools.push(tool) },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => agent },
    get: () => null,
    effect: (fn) => fn(),
    inject: () => {},
  }
}

// pollWithItems relit le disque (jugement pause/suppression) : la veille doit être persistée.
function makeEntry(id, repo, provider) {
  const state = __test.readState()
  state.watchers = state.watchers || {}
  const entry = {
    id,
    repo,
    provider,
    sessionId: 's1',
    intervalSec: 60,
    enabled: true,
    observe: false,
    seen: {},
    lastReported: {},
    cursor: '2026-11-19T22:00:00.000Z',
    batchLimit: 2,
    filters: { labels: [], ignoreLabels: [], skipBots: false, skipDrafts: false, skipClosed: true },
    priority: { reopened: true, comments: true, labels: true },
  }
  state.watchers[id] = entry
  __test.writeState(state)
  return entry
}

function captureWake(sent) {
  return (ctx, sessionId, text, onSettled) => {
    sent.push(text)
    if (onSettled) onSettled({ ok: true })
    return { ok: true }
  }
}

// Les connecteurs Gitee/GitLab tentent des appels REST (fetchLastComments, viewerLogin)
// avant le réveil : on les fait échouer vite et hors ligne (le try/catch du chemin
// « Un détail manquant ne bloque pas le réveil » absorbe l'échec).
const originalFetch = globalThis.fetch
test.beforeEach(() => {
  globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => '{}', json: async () => ({}) })
})
test.after(() => { globalThis.fetch = originalFetch })

test('#38 sans configuration : le réveil GitLab nomme GitLab, pas GitHub (par défaut)', async () => {
  const sent = []
  const tools = []
  const ctx = makeCtx(tools)
  const entry = makeEntry('gitlab:o/r#s1', 'o/r', 'gitlab')
  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(1)]), null, { wake: captureWake(sent) })
  await wait(60)
  assert.equal(sent.length, 1, 'le réveil doit partir une fois')
  assert.match(sent[0], /réponds sur GitLab/, 'le texte français par défaut doit nommer la forge GitLab')
  assert.doesNotMatch(sent[0], /réponds sur GitHub/, 'le texte ne doit pas retomber sur GitHub')
})

test('#38 sans configuration : le réveil Gitee nomme Gitee (par défaut)', async () => {
  const sent = []
  const tools = []
  const ctx = makeCtx(tools)
  const entry = makeEntry('gitee:o/r#s1', 'o/r', 'gitee')
  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(1)]), null, { wake: captureWake(sent) })
  await wait(60)
  assert.equal(sent.length, 1, 'le réveil doit partir une fois')
  assert.match(sent[0], /réponds sur Gitee/, 'le texte français par défaut doit nommer la forge Gitee')
  assert.doesNotMatch(sent[0], /réponds sur GitHub/, 'le texte ne doit pas retomber sur GitHub')
})

test('#38 garde : le réveil GitHub par défaut reste inchangé (réponds sur GitHub)', async () => {
  const sent = []
  const tools = []
  const ctx = makeCtx(tools)
  const entry = makeEntry('o/r#s1', 'o/r', 'github')
  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(1)]), null, { wake: captureWake(sent) })
  await wait(60)
  assert.equal(sent.length, 1, 'le réveil doit partir une fois')
  assert.match(sent[0], /réponds sur GitHub/, 'la garde GitHub par défaut ne change pas')
})

test('#38 fr : le réveil GitLab nomme GitLab (locale fr)', async () => {
  const sent = []
  const tools = []
  const ctx = makeCtx(tools)
  const entry = makeEntry('gitlab:o/r#s2', 'o/r', 'gitlab')
  await __test.pollWithItems(ctx, entry, 60000, parsed([issue(1)]), { locale: 'fr' }, { wake: captureWake(sent) })
  await wait(60)
  assert.equal(sent.length, 1, 'le réveil doit partir une fois')
  assert.match(sent[0], /GitLab/, 'le texte fr doit nommer la forge GitLab')
})
