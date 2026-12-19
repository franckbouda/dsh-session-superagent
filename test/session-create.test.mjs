// Création de session : verrouiller « le plugin sait créer des sessions » comme contrat.
//
// L’utilisateur a signalé le 5 décembre 2026 : le workspace contient toute la documentation MD et
// les fichiers du dépôt GitHub, mais il faut encore créer les sessions une par une à la main dans la
// GUI — cette capacité devrait être fournie par le plugin.
//
// Ce qui est testé ici, ce sont les règles elles-mêmes (sans hôte réel) : génération de l’id,
// validation du chemin absolu, et **ce que chacun des six échecs signale** (pas de dégradation
// silencieuse en « faisant semblant d’être créé »).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  sessionIdForRepo, planCreateSession, interpretCreateResult,
  missingServiceReason, createSessionCreator, DEFAULT_CREATE_PRESET,
} from '../lib/rooms/session-create.js'

test('sessionIdForRepo : le même nom de dépôt donne le même id (reproductible, saisissable à la main)', () => {
  assert.equal(sessionIdForRepo('MYCF711/dsh-session-superagent'), 'agent-mycf711-dsh-session-superagent')
  assert.equal(sessionIdForRepo('MYCF711/dsh-session-superagent'), 'agent-mycf711-dsh-session-superagent')
  assert.equal(sessionIdForRepo('gitee:o/r'), 'agent-gitee-o-r')
  // Vide / composé uniquement de séparateurs : doit lever une erreur, pas renvoyer silencieusement un id vide
  assert.throws(() => sessionIdForRepo(''), /Indiquez le dépôt dans repo/)
  assert.throws(() => sessionIdForRepo('///'), /aucun caractère utilisable/)
})

test('sessionIdForRepo : tronque quand c’est trop long, tout en restant légal', () => {
  const id = sessionIdForRepo('a'.repeat(20) + '/' + 'b'.repeat(80))
  assert.ok(id.length <= 63, 'L’id ne doit pas dépasser la limite :' + id.length)
  assert.match(id, /^[a-z0-9][a-z0-9-]*$/, 'Doit rester légal après troncature :' + id)
})

test('planCreateSession : workdir doit être un chemin absolu (un chemin relatif se résout par rapport au cwd de l’hôte)', () => {
  assert.throws(() => planCreateSession({ repo: 'o/r', workdir: 'some/rel' }),
    /doit être un chemin absolu/)
  // Les trois formes de chemin absolu sont reconnues
  for (const dir of ['D:\\a\\b', 'D:/a/b', '/posix/a', '\\\\server\\share']) {
    const plan = planCreateSession({ repo: 'o/r', workdir: dir })
    assert.equal(plan.workdir, dir)
  }
})

test('planCreateSession : le preset par défaut est standard (qui travaille, pas un Hub en lecture seule)', () => {
  const plan = planCreateSession({ repo: 'o/r', workdir: 'D:/x' })
  assert.equal(plan.preset, DEFAULT_CREATE_PRESET)
  assert.equal(plan.preset, 'standard')
  // S’il est explicitement fourni, on utilise celui qui a été fourni
  assert.equal(planCreateSession({ repo: 'o/r', workdir: 'D:/x', preset: 'shu' }).preset, 'shu')
})

test('planCreateSession : les caractères illégaux dans sessionId doivent être rejetés', () => {
  assert.throws(() => planCreateSession({ repo: 'o/r', workdir: 'D:/x', sessionId: 'a b' }), /Identifiant de session invalide/)
  assert.throws(() => planCreateSession({ repo: 'o/r', workdir: 'D:/x', sessionId: '-lead' }), /Identifiant de session invalide/)
})

test('interpretCreateResult : s’il existe déjà, dit « il était déjà là », sans feindre une création réussie', () => {
  const r = interpretCreateResult({ sessionId: 'x', createResult: { exists: true } })
  assert.equal(r.ok, true)
  assert.equal(r.reused, true)
  // L’hôte exprime la même chose avec session/exists : il faut aussi le reconnaître
  const r2 = interpretCreateResult({ sessionId: 'x', createResult: { error: { code: 'session/exists' } } })
  assert.equal(r2.ok, true)
  assert.equal(r2.reused, true)
})

test('interpretCreateResult : créé mais introuvable ⇒ pas un succès (le faux succès le plus difficile à diagnostiquer)', () => {
  const r = interpretCreateResult({
    sessionId: 'x',
    createResult: { ok: true, workspaceId: 'ws' },
    resolveResult: { error: { code: 'session/not-found', message: 'absente' } },
  })
  assert.equal(r.ok, false, 'S’il n’obtient pas l’agent, ne surtout pas compter comme un succès')
  assert.equal(r.code, 'created-but-unresolvable')
  assert.match(r.reason, /session reste introuvable/)
})

test('interpretCreateResult conserve le code et le motif français de dépassement du quota', () => {
  const r = interpretCreateResult({
    sessionId: 'x',
    createResult: { error: { code: 'session/quota', message: 'Nombre maximal de sessions atteint' } },
  })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'session/quota')
  assert.match(r.reason, /Nombre maximal de sessions atteint/)
  assert.match(r.reason, /création refusée par l’hôte/)
})

test('createSessionCreator : nomme le service manquant quand l’hôte n’en a pas, sans échec silencieux', async () => {
  const c = createSessionCreator({})
  const cap = c.capability()
  assert.equal(cap.ready, false)
  assert.ok(cap.missing.includes('workspaceRegistry.create'))
  const out = await c.create({ sessionId: 'x', workdir: 'D:/x', preset: 'standard' })
  const r = interpretCreateResult({ sessionId: 'x', ...out })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'host-capability-missing')
  // Signale le nom du service précis, pas une formule impasses du type « la version ne le gère pas »
  assert.match(r.reason, /workspaceRegistry\.create/)
})

test('createSessionCreator : le parcours complet crée la session et la résout en retour', async () => {
  const calls = []
  const agents = new Map()
  const ctx = {
    workspaceRegistry: { async create(cwd) { calls.push(['workspace', cwd]); return { id: 'ws-1' } } },
    sessionController: {
      async resolveAgent(id) {
        calls.push(['resolve', id])
        return agents.has(id) ? { agent: agents.get(id) } : { error: { code: 'session/not-found' } }
      },
      async create({ sessionId, workspaceId, agentPreset }) {
        calls.push(['create', sessionId, workspaceId, agentPreset])
        agents.set(sessionId, { id: sessionId, status: 'idle' })
        return { ok: true }
      },
    },
  }
  const c = createSessionCreator(ctx)
  assert.equal(c.capability().ready, true)

  const out = await c.create({ sessionId: 'agent-x', workdir: 'D:/repo', preset: 'standard' })
  const r = interpretCreateResult({ sessionId: 'agent-x', ...out })
  assert.equal(r.ok, true)
  assert.equal(r.reused, false)
  // Les paramètres doivent atteindre l’hôte tels quels, sans être réécrits
  assert.deepEqual(calls.find((x) => x[0] === 'workspace'), ['workspace', 'D:/repo'])
  assert.deepEqual(calls.find((x) => x[0] === 'create'), ['create', 'agent-x', 'ws-1', 'standard'])
})

test('createSessionCreator : quand la session existe déjà, ni écrasement ni recréation du workspace', async () => {
  const calls = []
  const ctx = {
    workspaceRegistry: { async create(cwd) { calls.push(['workspace', cwd]); return { id: 'ws-1' } } },
    sessionController: {
      async resolveAgent(id) { calls.push(['resolve', id]); return { agent: { id, status: 'idle' } } },
      async create() { calls.push(['create']); return { ok: true } },
    },
  }
  const out = await createSessionCreator(ctx).create({ sessionId: 'agent-x', workdir: 'D:/repo', preset: 'standard' })
  const r = interpretCreateResult({ sessionId: 'agent-x', ...out })
  assert.equal(r.ok, true)
  assert.equal(r.reused, true)
  assert.ok(!calls.some((x) => x[0] === 'create'), 'Ne doit pas écraser une session existante')
  assert.ok(!calls.some((x) => x[0] === 'workspace'), 'S’il existe déjà, ne devrait pas recréer de workspace')
})

test('createSessionCreator : les erreurs non not-found de la phase de résolution remontent, sans forcer la création', async () => {
  const ctx = {
    workspaceRegistry: { async create() { return { id: 'ws' } } },
    sessionController: {
      async resolveAgent() { return { error: { code: 'auth/denied', message: 'Accès refusé' } } },
      async create() { throw new Error('Ne devrait jamais arriver ici') },
    },
  }
  const out = await createSessionCreator(ctx).create({ sessionId: 'x', workdir: 'D:/x', preset: 'standard' })
  const r = interpretCreateResult({ sessionId: 'x', ...out })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'auth/denied')
})

test('Les refus et exceptions de l’hôte gardent leur code sans reprendre le détail distant', async () => {
  for (const [step, code, expected] of [
    ['workspace', 'workspace-create-failed', /espace de travail.*accès refusé/i],
    ['create', 'session-create-threw', /création de session.*délai/i],
    ['quota', 'session/quota', /Nombre maximal de sessions atteint/],
    ['other', 'session/other', /création refusée par l’hôte/],
    ['resolve', 'created-but-unresolvable', /session reste introuvable/],
  ]) {
    const message = 'Permission denied PriveTemoin'
    let created = false
    const ctx = {
      workspaceRegistry: { create() {
        if (step === 'workspace') throw Object.assign(new Error(message), { code: 'EPERM' })
        return { id: 'ws' }
      } },
      sessionController: {
        resolveAgent() {
          if (!created) return { error: { code: 'session/not-found' } }
          throw new Error(message)
        },
        create() {
          if (step === 'create') throw Object.assign(new Error(message), { code: 'ETIMEDOUT' })
          if (step !== 'resolve') return { local: true, error: { code: 'session/' + step, message } }
          created = true
          return { ok: true }
        },
      },
    }
    const out = await createSessionCreator(ctx).create({ sessionId: 'x', workdir: '/exemple' })
    const result = interpretCreateResult({ sessionId: 'x', ...out })
    assert.equal(result.ok, false)
    assert.equal(result.code, code)
    assert.match(result.reason, expected)
    assert.doesNotMatch(result.reason, /Permission denied|PriveTemoin/)
    if (step === 'resolve') assert.equal(result.detail, 'resolve-threw')
  }
})

test('missingServiceReason : une chaîne vide renvoie une chaîne vide, pas une demi-phrase', () => {
  assert.equal(missingServiceReason([]), '')
  assert.equal(missingServiceReason(null), '')
  assert.match(missingServiceReason(['a', 'b']), /a \/ b/)
})
