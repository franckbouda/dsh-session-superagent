import assert from 'node:assert/strict'
import { linkSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { DEFAULT_ACK_LABEL } from '../lib/watch.js'
import { DEFAULT_ACK_LABEL_GITEE } from '../lib/gitee.js'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

const STATE_DIR = tempDir('zhuli-doctor-routes-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('doctor-routes.test.mjs')

const tools = []
const routes = new Map()
const ctx = {
  tools: { register: (tool) => tools.push(tool) },
  webServer: {
    register: (route) => {
      routes.set(route.path, route)
      return () => {}
    },
  },
  agents: { get: () => null, currentInitiator: () => ({ id: 'session-doctor-routes' }) },
  get: () => null,
  on() {},
  effect: (fn) => fn(),
}

const mod = await import('../lib/index.js?doctor-routes=' + Date.now())
mod.apply(ctx)
const doctor = tools.find((tool) => tool.name === 'watch_doctor')

async function withServer(server, run) {
  const state = mod.__test.readState()
  state.server = server
  mod.__test.writeState(state)
  return run()
}

test('un montage partiel en échec utilise le vrai total routes+failed, sans /6 codé en dur', async () => {
  await withServer({ routes: 4, failed: ['duplicate /state'] }, async () => {
    const text = String(await doctor.execute({}))
    assert.match(text, /Routes du panneau chargées : 4\/5/)
    assert.doesNotMatch(text, /\/6/)
  })
})

test('sans échec, rapporte aussi le nombre réel de routes enregistré', async () => {
  await withServer({ routes: 7, failed: [] }, async () => {
    const text = String(await doctor.execute({}))
    assert.match(text, /Routes du panneau chargées : 7\. Aucun échec/)
    assert.doesNotMatch(text, /\/6/)
  })
})

test('quand les anciennes versions n’ont pas de données routes, dégrade en inconnu sans inventer de nombre', async () => {
  await withServer({ failed: ['legacy duplicate'] }, async () => {
    const text = String(await doctor.execute({}))
    assert.match(text, /Chargement partiel des routes du panneau \(total inconnu\)/)
    assert.doesNotMatch(text, /\/6/)
  })

  await withServer({ failed: [] }, async () => {
    const text = String(await doctor.execute({}))
    assert.match(text, /Nombre de routes du panneau inconnu/)
    assert.doesNotMatch(text, /\/6/)
  })
})

test('/state : la projection watcher porte ackLabel, avec un label par défaut selon le provider en cas d’absence', async () => {
  const state = mod.__test.readState()
  state.watchers = {
    'acme/custom#session-doctor-routes': {
      id: 'acme/custom#session-doctor-routes',
      repo: 'acme/custom',
      provider: 'github',
      sessionId: 'session-doctor-routes',
      intervalSec: 60,
      enabled: false,
      ackLabel: 'team:done',
    },
    'acme/default#session-doctor-routes': {
      id: 'acme/default#session-doctor-routes',
      repo: 'acme/default',
      provider: 'github',
      sessionId: 'session-doctor-routes',
      intervalSec: 60,
      enabled: false,
    },
    'gitee:acme/default#session-doctor-routes': {
      id: 'gitee:acme/default#session-doctor-routes',
      repo: 'acme/default',
      provider: 'gitee',
      sessionId: 'session-doctor-routes',
      intervalSec: 60,
      enabled: false,
    },
  }
  mod.__test.writeState(state)

  const res = {
    statusCode: 200,
    headers: {},
    chunks: [],
    setHeader(key, value) { this.headers[key] = value },
    end(chunk) { if (chunk !== undefined) this.chunks.push(chunk) },
  }
  await routes.get('/session-superagent/state').handler({
    method: 'GET',
    url: '/session-superagent/state',
    headers: {},
  }, res)

  assert.equal(res.statusCode, 200)
  const body = JSON.parse(res.chunks.join(''))
  const custom = body.watchers.find((watcher) => watcher.id === 'acme/custom#session-doctor-routes')
  const githubDefault = body.watchers.find((watcher) => watcher.id === 'acme/default#session-doctor-routes')
  const giteeDefault = body.watchers.find((watcher) => watcher.id === 'gitee:acme/default#session-doctor-routes')
  assert.equal(custom.ackLabel, 'team:done')
  assert.equal(githubDefault.ackLabel, DEFAULT_ACK_LABEL)
  assert.equal(giteeDefault.ackLabel, DEFAULT_ACK_LABEL_GITEE)
})

async function withWatches(entries, run) {
  const state = mod.__test.readState()
  const watchers = Object.fromEntries(entries.map(({ provider, repo = 'demo/projet', ...extra }) => {
    const sessionId = extra.sessionId || 'session-doctor-routes'
    const id = (provider === 'github' || !provider ? '' : provider + ':') + repo + '#' + sessionId
    return [id, { id, repo, sessionId, provider, intervalSec: 60, enabled: false, ...extra }]
  }))
  // writeState fusionne les veilles existantes. Ici, chaque scénario doit
  // partir du seul ensemble indiqué, y compris pour la session vide.
  const path = join(STATE_DIR, 'watchers.json')
  writeFileSync(path, JSON.stringify({ ...state, watchers }))
  const fetch = globalThis.fetch
  globalThis.fetch = async url => Response.json(String(url).includes('/labels') ? [] : { id: 8, name: 'projet' })
  try {
    await run()
  } finally {
    globalThis.fetch = fetch
    writeFileSync(path, JSON.stringify(state))
  }
}

test('le diagnostic conserve le fichier existant et ne laisse aucune sonde dans le dossier', async () => {
  const workdir = tempDir('diagnostic-fichier-')
  const original = join(workdir, '.dsh-doctor-probe')
  writeFileSync(original, 'travail à garder')
  await withWatches([{ provider: 'github', isolated: true, workdir }], async () => {
    const results = await Promise.all([doctor.execute({ repo: 'demo/projet' }), doctor.execute({ repo: 'demo/projet' })])
    assert.deepEqual(readdirSync(workdir), ['.dsh-doctor-probe'])
    assert.equal(readFileSync(original, 'utf8'), 'travail à garder')
    for (const text of results) assert.match(text, /Écriture vérifiée dans le répertoire/)
  })
})

test('la sonde ne modifie pas un autre fichier lié au nom historique', async () => {
  const workdir = tempDir('diagnostic-lien-')
  const original = join(tempDir('diagnostic-cible-'), 'document.txt')
  const alias = join(workdir, '.dsh-doctor-probe')
  writeFileSync(original, 'brouillon')
  if (process.platform === 'win32') linkSync(original, alias)
  else symlinkSync(original, alias)
  await withWatches([{ provider: 'github', isolated: true, workdir }], async () => {
    const text = await doctor.execute({ repo: 'demo/projet' })
    assert.equal(readFileSync(original, 'utf8'), 'brouillon')
    assert.equal(readFileSync(alias, 'utf8'), 'brouillon')
    assert.deepEqual(readdirSync(workdir), ['.dsh-doctor-probe'])
    assert.match(text, /Écriture vérifiée dans le répertoire/)
  })
})

test('le diagnostic distingue un fichier d’un dossier d’isolation inscriptible', async () => {
  const workdir = join(tempDir('diagnostic-dossier-'), 'document')
  writeFileSync(workdir, 'conserver')
  await withWatches([{ provider: 'github', isolated: true, workdir }], async () => {
    const result = JSON.parse(await doctor.execute({ repo: 'demo/projet', format: 'json' }))
    assert.ok(result.checks.some(c => c.status === 'fail' && c.text.includes('Écriture impossible')))
    assert.equal(readFileSync(workdir, 'utf8'), 'conserver')
  })
})

test('le diagnostic GitLab ou Gitee seul ne lance aucun inventaire GitHub, même sans filtre', async () => {
  let calls = 0
  const restore = mod.__test.setRepoScanExec(async () => { calls++; return { code: 0, stdout: '', stderr: '' } })
  try {
    for (const provider of ['gitlab', 'gitee']) {
      await withWatches([{ provider }, { provider: 'github', sessionId: 'autre-session', repo: 'demo/autre' }], async () => {
        const result = JSON.parse(await doctor.execute({ format: 'json' }))
        assert.equal(calls, 0)
        assert.equal(result.repoScan, null)
        assert.ok(result.checks.some(c => c.text.includes('Vérification de gh ignorée')))
        assert.doesNotMatch(await doctor.execute({}), /Recherche des dépôts sans veille/)
        assert.equal(calls, 0)
      })
    }
  } finally { restore() }
})

test('la sélection GitLab explicite exclut aussi le contrôle de connexion GitHub en session mixte', async () => {
  await withWatches([{ provider: 'gitlab' }, { provider: 'github' }], async () => {
    const result = JSON.parse(await doctor.execute({ repo: 'gitlab:demo/projet', format: 'json' }))
    assert.equal(result.repoScan, null)
    assert.ok(result.checks.some(c => c.text.includes('Vérification de gh ignorée')))
    assert.ok(result.checks.some(c => c.status === 'ok' && c.text.includes('gitlab:demo/projet')))
    assert.ok(!result.checks.some(c => /Authentification.*gh/.test(c.text)))
  })
})

test('le diagnostic global conserve la découverte initiale et les veilles GitHub historiques et mixtes', async () => {
  let calls = 0
  const restore = mod.__test.setRepoScanExec(async () => { calls++; return { code: 0, stdout: '', stderr: '' } })
  try {
    for (const entries of [[], [{}], [{ provider: 'github' }, { provider: 'gitlab' }]]) {
      await withWatches(entries, async () => {
        const before = calls
        const result = JSON.parse(await doctor.execute({ format: 'json' }))
        assert.ok(calls > before)
        assert.ok(result.repoScan)
      })
    }
  } finally { restore() }
})
