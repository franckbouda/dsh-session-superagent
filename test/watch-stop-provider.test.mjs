// Régression #34 — un arrêt explicite sur une forge ne doit jamais toucher un
// watcher homonyme d'une AUTRE forge.
//
// Bug d'origine : watch_stop / watch_pr_stop construisaient des candidates avec
// les préfixes gitee:/gitlab: quels que soient le fournisseur demandé. Mesure
// empirique (tri) : avec un watcher GitHub acme/homonym#session-34 existant,
// watch_stop({repo: 'gitlab:acme/homonym'}) renvoyait ok:true en mettant le
// watcher GitHub en pause ; watch_pr_stop({repo: 'gitlab:acme/prhom'}) arrêtait
// un watcher PR Gitee homonyme.
//
// Correction : préfixe explicite (github:/gitee:/gitlab: ou URL https://) →
// candidate unique de la forge demandée, erreur sinon. Repo nu → tolérance
// actuelle conservée (verrouillée par watch-delete.test.mjs).
import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const STATE_DIR = tempDir('zhuli-stop-provider-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
assertTempStateDir('watch-stop-provider.test.mjs')

const tools = []
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: { register: () => () => {} },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-stop' }) },
  get: () => null,
  on() {},
  effect: (fn) => fn(),
}

const mod = await import('../lib/index.js?stop-provider=' + Date.now())
mod.apply(ctx)
const start = tools.find((tool) => tool.name === 'watch_start')
const stop = tools.find((tool) => tool.name === 'watch_stop')
const prStop = tools.find((tool) => tool.name === 'watch_pr_stop')
const entry = (id) => mod.__test.readState().watchers[id]

const isError = (out) => String(out).startsWith('[error:') || /"ok":\s*false/.test(String(out))
const isOk = (out) => /"ok":\s*true/.test(String(out)) || (/^stopped/.test(String(out)) && !String(out).includes('[error:'))

function insertPrWatcher(id, repo, provider) {
  const state = mod.__test.readState()
  state.watchers[id] = {
    id, repo, provider, kind: 'pr', sessionId: 'session-stop',
    intervalSec: 60, enabled: true, seen: {}, seenComments: {}, cursor: null,
  }
  mod.__test.writeState(state)
}

test('#34 issue : arrêter gitlab:o/r ne touche pas le watcher GitHub homonyme', async () => {
  await start.execute({ repo: 'acme/homonym' })
  const ghId = 'acme/homonym#session-stop'
  assert.ok(entry(ghId), 'le watcher GitHub de base doit exister')

  const out = await stop.execute({ repo: 'gitlab:acme/homonym', format: 'json' })
  assert.ok(isError(out), 'un arrêt sur une forge absente doit échouer : ' + out)
  assert.equal(JSON.parse(out).ok, false)
  assert.equal(entry(ghId).enabled, true, 'le watcher GitHub homonyme doit rester actif')
})

test('#34 issue : arrêter github:o/r ne touche pas le watcher Gitee homonyme', async () => {
  await start.execute({ repo: 'gitee:acme/rev' })
  const gtId = 'gitee:acme/rev#session-stop'
  assert.ok(entry(gtId), 'le watcher Gitee de base doit exister')

  const out = await stop.execute({ repo: 'github:acme/rev', format: 'json' })
  assert.ok(isError(out), 'un arrêt github: sur un watcher Gitee doit échouer : ' + out)
  assert.equal(entry(gtId).enabled, true, 'le watcher Gitee homonyme doit rester actif')
})

test('#34 issue : préfixe correct — arrêter gitlab:o/r pause bien le watcher GitLab', async () => {
  await start.execute({ repo: 'gitlab:acme/gl' })
  const glId = 'gitlab:acme/gl#session-stop'
  assert.ok(entry(glId), 'le watcher GitLab de base doit exister')

  const out = await stop.execute({ repo: 'gitlab:acme/gl', format: 'json' })
  assert.ok(isOk(out), 'arrêt sur la bonne forge : doit réussir — ' + out)
  assert.equal(JSON.parse(out).id, glId)
  assert.equal(entry(glId).enabled, false, 'le watcher GitLab doit être en pause')
})

test('#34 PR : arrêter gitlab:o/r ne touche pas le watcher PR Gitee homonyme', async () => {
  insertPrWatcher('pr:gitee:acme/prhom#session-stop', 'acme/prhom', 'gitee')
  const gtPrId = 'pr:gitee:acme/prhom#session-stop'

  const out = await prStop.execute({ repo: 'gitlab:acme/prhom', format: 'json' })
  assert.ok(isError(out), 'un arrêt PR sur une forge absente doit échouer : ' + out)
  assert.equal(entry(gtPrId).enabled, true, 'le watcher PR Gitee homonyme doit rester actif')
})

test('#34 PR : préfixe correct — arrêter gitee:o/r pause bien le watcher PR Gitee', async () => {
  insertPrWatcher('pr:gitee:acme/prhom2#session-stop', 'acme/prhom2', 'gitee')
  const gtPrId = 'pr:gitee:acme/prhom2#session-stop'

  const out = await prStop.execute({ repo: 'gitee:acme/prhom2', format: 'json' })
  assert.ok(isOk(out), 'arrêt PR sur la bonne forge : doit réussir — ' + out)
  assert.equal(JSON.parse(out).id, gtPrId)
  assert.equal(entry(gtPrId).enabled, false, 'le watcher PR Gitee doit être en pause')
})

test('#34 tolérance conservée : repo nu atteint toujours le watcher gitee homonyme', async () => {
  await start.execute({ repo: 'gitee:acme/tolerant' })
  const gtId = 'gitee:acme/tolerant#session-stop'

  const out = await stop.execute({ repo: 'acme/tolerant', format: 'json' })
  assert.ok(isOk(out), 'la tolérance repo nu doit rester (watch-delete.test.mjs) : ' + out)
  assert.equal(JSON.parse(out).id, gtId)
  assert.equal(entry(gtId).enabled, false)
})
