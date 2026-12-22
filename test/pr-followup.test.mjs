// Cas supplémentaires du suivi continu des PR (2026-12-01).
//
// Les trous n° 1 et 2 signalés par un utilisateur :
// 1. L’autre modifie le code et **pousse un nouveau commit sans laisser de message** → l’ancienne
//    implémentation n’avait que l’id de commentaire comme watermark : jugé unchanged pour toujours,
//    la session ne serait plus jamais réveillée ;
// 2. L’autre se contente de cliquer **Request changes / Approve** (GitHub ne produit pas d’issue
//    comment) → même silence.
//
// Les cas ici se répartissent en deux couches :
// - fonctions pures (lib/pr-watch.js) : encodage du cursor, jugement de l’auteur du commit,
//   watermark des reviews, format du message ;
// - sondage (__test.pollPrOnce) : les trois canaux réunis décident-ils de réveiller, jusqu’où
//   le watermark avance-t-il.
//
// Les cas inverses sont le point clé : **notre propre push** ne doit pas s’auto-réveiller,
// **le tour de la mise à niveau** ne doit pas re-signaler les commentaires historiques.
import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'
import {
  prCursor, parsePrCursor, commitChanged, foreignCommit, pickNewReviews, buildPrWakeText,
} from '../lib/pr-watch.js'

// ── Fonctions pures ────────────────────────────────────────────────────────────────

test('prCursor / parsePrCursor font l’aller-retour et lisent l’ancien format (numéro d’id de commentaire pur)', () => {
  const encoded = prCursor({ commentId: 123, reviewId: 45, headOid: 'ABC1234' })
  assert.equal(encoded, 'p1:123:45:abc1234', 'Le sha est mis en minuscules de façon uniforme, pour qu’une différence de casse ne soit pas prise pour un nouveau commit')
  assert.deepEqual(parsePrCursor(encoded), { commentId: 123, reviewId: 45, headOid: 'abc1234' })

  // L’ancien état ne stockait que le numéro d’id de commentaire : il doit être lisible, sinon tous les PR
  // re-signaleraient les commentaires historiques au tour de la mise à niveau
  assert.deepEqual(parsePrCursor(100), { commentId: 100, reviewId: 0, headOid: '' })
  // Résidu de migration v1 (v1:…) sans id de commentaire lisible → traité comme sans base : on établit
  // seulement la base, sans réveil
  assert.deepEqual(parsePrCursor('v1:2026-11-01T00:00:00Z'), { commentId: 0, reviewId: 0, headOid: '' })
  // L’entrée sale ne doit pas lever : quand une main altère le fichier d’état, tout le tour de sondage ne doit pas s’effondrer
  for (const bad of [null, undefined, '', 'p1:', 'p1:abc', {}, []]) {
    assert.deepEqual(parsePrCursor(bad), { commentId: 0, reviewId: 0, headOid: '' }, 'Entrée sale : ' + JSON.stringify(bad))
  }
  // Un canal vide doit aussi encoder une valeur valide (sinon la salle d’état laisserait un cursor numérique
  // et re-jugerait « neuf » au tour suivant)
  assert.equal(prCursor({}), 'p1:0:0:-')
})

test('#33 : prCursor — 4e segment optionnel (empreinte d\'approbateurs GitLab), format 3 segments inchangé', () => {
  // Format historique intact sans empreinte (GitHub/Gitee, MR sans approbation).
  assert.equal(prCursor({ commentId: 123, reviewId: 45, headOid: 'ABC1234' }), 'p1:123:45:abc1234')
  // GitLab : l'empreinte de l'ensemble d'auteurs devient un 4e segment — une rotation
  // d'approbateurs à nombre constant doit changer le curseur, sinon la salle de décision
  // voit « même cursor » et tombe dans retry/exhausted/handled.
  const encoded = prCursor({ commentId: 101, reviewId: 1, headOid: 'aaa1111', approverFp: 'a1b2c3d4e5f6' })
  assert.equal(encoded, 'p1:101:1:aaa1111:a1b2c3d4e5f6')
  assert.deepEqual(parsePrCursor(encoded), { commentId: 101, reviewId: 1, headOid: 'aaa1111', approverFp: 'a1b2c3d4e5f6' })
  // Ancien format 3 segments : toujours lisible, sans clé approverFp (compatibilité —
  // les comparaisons deepEqual de l'existant restent valides).
  assert.deepEqual(parsePrCursor('p1:101:1:aaa1111'), { commentId: 101, reviewId: 1, headOid: 'aaa1111' })
  // Empreinte vide → pas de segment supplémentaire.
  assert.equal(prCursor({ commentId: 1, reviewId: 2, headOid: 'x', approverFp: '' }), 'p1:1:2:x')
})

test('commitChanged : le premier tour ne compte pas comme changement, insensible à la casse', () => {
  assert.equal(commitChanged('', 'abc'), false, 'Sans base, on établit seulement la base ; pas de réveil à vide')
  assert.equal(commitChanged('abc', ''), false, 'Quand l’amont ne donne pas de sha, ne pas juger changement')
  assert.equal(commitChanged('abc', 'abc'), false)
  assert.equal(commitChanged('abc', 'ABC'), false, 'Une différence de casse du même sha n’est pas un nouveau commit')
  assert.equal(commitChanged('abc', 'def'), true)
})

test('foreignCommit : ne reconnaît que les nouveaux commits « dont l’auteur n’est pas nous »', () => {
  // Notre branche de fork à nous : notre propre push change aussi le sha, pas d’auto-réveil
  assert.equal(foreignCommit('a1', 'b2', 'me', 'me'), false, 'Notre propre nouveau commit ne compte pas comme activité de l’autre')
  assert.equal(foreignCommit('a1', 'b2', '@Me  ', 'me'), false, 'Insensible à la casse et au @')
  assert.equal(foreignCommit('a1', 'b2', 'alice', 'me'), true)
  // Auteur méconnaissable (l’email du commit n’est associé à aucun compte GitHub) : ce canal ne
  // s’applique pas à cette PR
  assert.equal(foreignCommit('a1', 'b2', '', 'me'), false)
  // Quand le sha ne change pas, ne rien faire
  assert.equal(foreignCommit('a1', 'a1', 'alice', 'me'), false)
})

test('pickNewReviews : reviews et commentaires ont chacun leur espace d’id', () => {
  const reviews = [{ id: 7 }, { id: 9 }]
  assert.deepEqual(pickNewReviews(reviews, 7).map((r) => r.id), [9])
  assert.equal(pickNewReviews(reviews, 0).length, 2)
  assert.equal(pickNewReviews(reviews, 99).length, 0)
  // Ne modifie pas l’argument
  assert.deepEqual(reviews.map((r) => r.id), [7, 9])
})

test('buildPrWakeText : avec seulement des commentaires, titre français au singulier (régression)', () => {
  const text = buildPrWakeText({
    base: 'o/r', number: 48, title: 'fix: x', branch: 'b',
    comments: [{ author: 'alice', body: 'Il manque ce cas limite', createdAt: '2026-12-01T00:00:00Z' }],
  })
  assert.equal(text.split('\n')[0], '[Suivi PR] o/r#48 — 1 nouveau commentaire')
})

test('buildPrWakeText : avec seulement une nouvelle review, doit aussi clarifier la conclusion de revue et le nombre de commentaires en ligne', () => {
  const text = buildPrWakeText({
    base: 'o/r', number: 48, title: 'fix: x', branch: 'b',
    comments: [],
    reviews: [{ author: 'alice', state: 'CHANGES_REQUESTED', submittedAt: '2026-12-01T01:00:00Z', inlineCount: 2 }],
  })
  const lines = text.split('\n')
  assert.equal(lines[0], '[Suivi PR] o/r#48 — 1 nouvelle revue')
  assert.ok(lines.includes('Revue de alice — modifications demandées'), 'L’état de la revue doit être traduit en français : ' + text)
  assert.ok(lines.some((line) => line.startsWith('Commentaires sur les lignes modifiées : 2')), 'Il doit donner le nombre, pour que la session sache aller voir la page Files changed')
})

test('buildPrWakeText : avec seulement un nouveau commit, donne le sha court et l’indication de synchronisation', () => {
  const text = buildPrWakeText({
    base: 'o/r', number: 48, title: 'fix: x', branch: 'b',
    comments: [], commit: 'abcdef1234567',
  })
  const lines = text.split('\n')
  assert.equal(lines[0], '[Suivi PR] o/r#48 — commit abcdef1')
  assert.ok(lines.some((line) => line.startsWith('Nouveau commit : abcdef1')), text)
  assert.match(text, /Synchronise la branche/)
})

test('buildPrWakeText : quand les trois canaux se mélangent, le titre les liste tous dans l’ordre', () => {
  const text = buildPrWakeText({
    base: 'o/r', number: 48, title: 'fix: x', branch: 'b',
    comments: [{ author: 'alice', body: 'À vérifier' }],
    reviews: [{ author: 'bob', state: 'APPROVED', submittedAt: 'x', inlineCount: 0 }],
    commit: 'abcdef1',
  })
  assert.equal(text.split('\n')[0], '[Suivi PR] o/r#48 — 1 nouveau commentaire, 1 nouvelle revue, commit abcdef1')
})

// ── Intégration du sondage ──────────────────────────────────────────────────────────────

const STATE_DIR = tempDir('zhuli-pr-followup-')
process.env.DSH_SUPERAGENT_STATE = STATE_DIR
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
assertTempStateDir('pr-followup.test.mjs')

const mod = await import('../lib/index.js?pr-followup=' + Date.now())

const comment = (id, author, body = 'body ' + id) => ({
  id, author, body, createdAt: '2026-12-01T00:00:0' + (id % 10) + 'Z',
})

/** Forme GraphQL d’une PR (entrée de parsePrSearch). */
function prNode(row) {
  return {
    number: row.number,
    title: row.title || 'PR ' + row.number,
    isDraft: false,
    headRefName: row.headRef || 'feature',
    headRepository: { nameWithOwner: row.headRepo || 'fork/r' },
    baseRepository: { nameWithOwner: row.baseRepo || 'o/r' },
    headRefOid: row.headOid || '',
    commits: { nodes: row.headOid ? [{ commit: { oid: row.headOid, author: { user: { login: row.headAuthor || '' } } } }] : [] },
    comments: {
      nodes: (row.comments || []).map((c) => ({
        databaseId: c.id, author: { login: c.author }, createdAt: c.createdAt, body: c.body,
      })),
    },
    reviews: {
      pageInfo: { hasPreviousPage: false },
      nodes: (row.reviews || []).map((r) => ({
        databaseId: r.id, state: r.state, submittedAt: r.submittedAt || '2026-12-01T02:00:00Z',
        author: { login: r.author }, comments: { totalCount: r.inlineCount || 0 },
      })),
    },
  }
}

function deps(rows) {
  return {
    selfLogin: 'me',
    ghRun: async (file, args) => {
      const joined = (args || []).join(' ')
      const rest = joined.match(/repos\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)\/comments/)
      if (rest) {
        const row = rows.find((item) => String(item.number) === String(rest[3]))
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify(((row && row.comments) || []).map((c) => ({
            id: c.id, user: { login: c.author }, body: c.body || '', created_at: c.createdAt || '',
          }))),
        }
      }
      return { code: 0, stderr: '', stdout: JSON.stringify({ data: { search: { nodes: rows.map(prNode) } } }) }
    },
  }
}

function fakeWake(result = { ok: true }) {
  const calls = []
  const wake = (ctx, sessionId, text, settled) => {
    calls.push(text)
    if (settled) settled(result)
    return { ok: Boolean(result && result.ok) }
  }
  wake.calls = calls
  return wake
}

const entryOf = (over = {}) => ({
  id: 'pr:o/r#session-followup',
  repo: 'o/r',
  provider: 'github',
  sessionId: 'session-followup',
  kind: 'pr',
  intervalSec: 300,
  enabled: true,
  observe: false,
  audit: false,
  adversarialAudit: false,
  auditMode: 'subagent',
  goal: null,
  seenComments: {},
  watermarkVersion: 2,
  round: 0,
  obs: {},
  ...over,
})

test('L’autre pousse un nouveau commit (commentaires inchangés) → réveil ; même sha ne réveille pas deux fois', async () => {
  const wake = fakeWake()
  const entry = entryOf()
  const first = [{ number: 7, headOid: 'aaa1111', headAuthor: 'alice', comments: [comment(5, 'alice')] }]
  await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps(first), wake })
  assert.equal(wake.calls.length, 1, 'La première souscription livre une fois les commentaires existants (comportement actuel)')
  assert.equal(parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor).headOid, 'aaa1111', 'À la livraison, le sha est enregistré dans le watermark')

  // L’autre a modifié le code et l’a poussé, sans laisser de message
  const second = [{ number: 7, headOid: 'bbb2222', headAuthor: 'alice', comments: [comment(5, 'alice')] }]
  await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps(second), wake })
  assert.equal(wake.calls.length, 2, 'Un changement de commit seul doit aussi réveiller')
  assert.match(wake.calls[1], /Nouveau commit/, 'Le message doit écrire clairement que l’autre a poussé du code : ' + wake.calls[1])
  assert.match(wake.calls[1], /bbb2222/)
  assert.equal(parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor).headOid, 'bbb2222')

  // Un nouveau tour avec le même sha : ne doit pas réveiller en double
  await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps(second), wake })
  assert.equal(wake.calls.length, 2, 'Un même sha ne doit pas réveiller une seconde fois')
})

test('Notre propre push de nouveau commit ne s’auto-réveille pas (la branche head est sur notre fork)', async () => {
  const wake = fakeWake()
  const entry = entryOf()
  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{ number: 7, headOid: 'aaa1111', headAuthor: 'me', comments: [comment(5, 'alice')] }]),
    wake,
  })
  assert.equal(wake.calls.length, 1)
  const before = entry.obs['pr:7/comment'].delivered.cursor

  // On a poussé sa propre version : le sha change, mais l’auteur est nous
  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{ number: 7, headOid: 'self999', headAuthor: 'me', comments: [comment(5, 'alice')] }]),
    wake,
  })
  assert.equal(wake.calls.length, 1, 'Un commit poussé par soi-même ne doit pas nous réveiller nous-mêmes')
  assert.equal(entry.obs['pr:7/comment'].delivered.cursor, before, 'Sans livraison, ne pas faire avancer le watermark')
})

test('Seulement une nouvelle review (Request changes, sans commentaire) → réveil, et pas de re-signalement après l’avancée du watermark', async () => {
  const wake = fakeWake()
  const entry = entryOf()
  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{ number: 7, headOid: 'aaa1111', headAuthor: 'alice', comments: [comment(5, 'alice')] }]),
    wake,
  })
  assert.equal(wake.calls.length, 1)

  const withReview = [{
    number: 7, headOid: 'aaa1111', headAuthor: 'alice', comments: [comment(5, 'alice')],
    reviews: [{ id: 88, author: 'alice', state: 'CHANGES_REQUESTED', inlineCount: 3 }],
  }]
  await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps(withReview), wake })
  assert.equal(wake.calls.length, 2, 'Une review doit aussi réveiller')
  assert.match(wake.calls[1], /modifications demandées/, wake.calls[1])
  assert.match(wake.calls[1], /Commentaires sur les lignes modifiées : 3/, wake.calls[1])
  assert.equal(parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor).reviewId, 88)

  await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps(withReview), wake })
  assert.equal(wake.calls.length, 2, 'Une même review ne doit pas réveiller en double')
})

test('Mise à niveau d’un ancien watermark numérique : pas de re-signalement des commentaires historiques, mais le nouveau du tour de la mise à niveau doit réveiller', async () => {
  const wake = fakeWake()
  const entry = entryOf({
    seenComments: { 7: 5 },
    round: 1,
    obs: {
      'pr:7/comment': {
        cursor: 5,
        delivered: { cursor: 5, round: 1, at: '2026-11-30T00:00:00Z' },
        handled: null,
        retries: 0,
        round: 1,
      },
    },
  })
  // 5 est l’ancien, 6 est le nouveau commentaire arrivé au tour de la mise à niveau
  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{ number: 7, headOid: 'aaa1111', headAuthor: 'alice', comments: [comment(5, 'alice'), comment(6, 'alice')] }]),
    wake,
  })
  assert.equal(wake.calls.length, 1, 'S’il y a du neuf, il faut réveiller')
  assert.match(wake.calls[0], /body 6/, 'Le nouveau commentaire doit être inclus : ' + wake.calls[0])
  assert.doesNotMatch(wake.calls[0], /body 5/, 'Les anciens commentaires ne doivent pas être re-signalés')
})

test('Mise à niveau d’un ancien watermark numérique sans contenu neuf : pas de réveil (sinon chaque PR souscrite serait rafraîchie une fois)', async () => {
  const wake = fakeWake()
  const entry = entryOf({
    seenComments: { 7: 5 },
    round: 1,
    obs: {
      'pr:7/comment': {
        cursor: 5,
        delivered: { cursor: 5, round: 1, at: '2026-11-30T00:00:00Z' },
        handled: null,
        retries: 0,
        round: 1,
      },
    },
  })
  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{ number: 7, headOid: 'aaa1111', headAuthor: 'alice', comments: [comment(5, 'alice')] }]),
    wake,
  })
  assert.equal(wake.calls.length, 0, 'Seul le format du cursor a changé, ne pas prendre pour nouvelle activité')
  assert.equal(parsePrCursor(entry.obs['pr:7/comment'].cursor).headOid, 'aaa1111', 'Après la mise à niveau, la base doit inclure le sha courant')
})

test('PR sans commentaire ni review : la première souscription ne fait qu’établir la base, puis un nouveau commit de l’autre doit réveiller', async () => {
  // Audit red team 2026-12-01 P0 : cette PR n’a ni discussion ni revue ; si `changes === 0` passe
  // directement en continue, la ligne obs n’est pas écrite → `seen.headOid` reste une chaîne vide
  // pour toujours → `commitChanged('', sha)` est toujours false → le canal commit meurt pour de bon
  // sur les PR « code seul ». C’est pourtant la forme la plus courante.
  const wake = fakeWake()
  const entry = entryOf()
  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{ number: 7, headOid: 'aaa1111', headAuthor: 'alice' }]),
    wake,
  })
  assert.equal(wake.calls.length, 0, 'Rien à la première souscription : ne doit pas réveiller')
  assert.ok(entry.obs['pr:7/comment'], 'Mais la base doit être établie, sinon le canal commit n’aura jamais de point de départ')
  assert.equal(parsePrCursor(entry.obs['pr:7/comment'].cursor).headOid, 'aaa1111')

  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{ number: 7, headOid: 'bbb2222', headAuthor: 'alice' }]),
    wake,
  })
  assert.equal(wake.calls.length, 1, 'Un changement de commit seul doit aussi réveiller (c’est le point corrigé du P0)')
  assert.match(wake.calls[0], /Nouveau commit/)
})

test('Une nouvelle review arrivée au tour de la mise à niveau ne doit pas être avalée comme base', async () => {
  // Audit red team 2026-12-01 P1 : si la base de migration s’aligne sur « l’id de review courant »,
  // l’Approve / Request changes arrivé au tour de la mise à niveau sera fondu dans la base → perdu pour de bon.
  const wake = fakeWake()
  const entry = entryOf({
    seenComments: { 7: 5 },
    round: 1,
    obs: {
      'pr:7/comment': {
        cursor: 5,
        delivered: { cursor: 5, round: 1, at: '2026-11-30T00:00:00Z' },
        handled: null,
        retries: 0,
        round: 1,
      },
    },
  })
  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{
      number: 7, headOid: 'aaa1111', headAuthor: 'alice',
      comments: [comment(5, 'alice')],
      reviews: [{ id: 40, author: 'alice', state: 'APPROVED', inlineCount: 0 }],
    }]),
    wake,
  })
  assert.equal(wake.calls.length, 1, 'La review arrivée au tour de la mise à niveau doit réveiller')
  assert.match(wake.calls[0], /approbation/, wake.calls[0])
})

test('Ligne v1 legacy (traitée) + nouveau commentaire du tour de la mise à niveau : doit réveiller, avalé par handled interdit', async () => {
  // Audit d’exactitude 2026-12-01 M1 : si l’alignement de la ligne legacy passe « la dernière valeur en
  // cours », `observe()` écrit cursor / delivered / handled tous à la dernière valeur → decideWatermark
  // juge handled → le commentaire arrivé au tour de la mise à niveau est perdu pour de bon
  // (l’ancien `legacyCursor: seenId` de la branche principale était correct).
  const wake = fakeWake()
  const entry = entryOf({
    seenComments: { 7: 5 },
    round: 3,
    obs: {
      'pr:7/comment': {
        cursor: 'v1:2026-11-30T00:00:00Z',
        delivered: { cursor: 'v1:2026-11-30T00:00:00Z', round: 2, at: '2026-11-30T00:00:00Z' },
        handled: { cursor: 'v1:2026-11-30T00:00:00Z', round: 3, at: '2026-11-30T01:00:00Z' },
        retries: 0,
        round: 3,
        legacy: true,
      },
    },
  })
  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{ number: 7, headOid: 'aaa1111', headAuthor: 'alice', comments: [comment(5, 'alice'), comment(6, 'alice')] }]),
    wake,
  })
  assert.equal(wake.calls.length, 1, 'L’alignement legacy ne doit pas avaler le nouveau commentaire du tour')
  assert.match(wake.calls[0], /body 6/)
  assert.doesNotMatch(wake.calls[0], /body 5/, 'Les anciens commentaires ne doivent toujours pas être re-signalés')
})

test('Après la mise à niveau, watch_pr_ack puis sondage : le canal commit doit pouvoir compléter la base et continuer à réveiller', async () => {
  // Audit d’exactitude 2026-12-01 m1 : watch_pr_ack n’écrit que `p1:<commentaire>:<review>:-` (pas de sha) ;
  // s’il a lieu avant le premier sondage, `needsPrCursorMigration` répond false « parce que c’est déjà du
  // format p1 », la base n’aura jamais de sha → le canal commit de cette PR meurt pour de bon.
  const wake = fakeWake()
  const entry = entryOf({
    seenComments: { 7: 7 },
    round: 3,
    obs: {
      'pr:7/comment': {
        cursor: 'p1:7:0:-',
        delivered: { cursor: 5, round: 1, at: '2026-11-30T00:00:00Z' },
        handled: { cursor: 'p1:7:0:-', round: 3, at: '2026-11-30T01:00:00Z' },
        retries: 0,
        round: 3,
      },
    },
  })
  const base = [{ number: 7, headOid: 'aaa1111', headAuthor: 'alice', comments: [comment(7, 'alice')] }]
  await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps(base), wake })
  assert.equal(wake.calls.length, 0, 'Premier tour sans activité neuve : ne doit pas réveiller')
  assert.equal(parsePrCursor(entry.obs['pr:7/comment'].cursor).headOid, 'aaa1111', 'Le sha doit être ajouté à la base')

  await mod.__test.pollPrOnce({}, entry, 300_000, null, {
    ...deps([{ number: 7, headOid: 'bbb2222', headAuthor: 'alice', comments: [comment(7, 'alice')] }]),
    wake,
  })
  assert.equal(wake.calls.length, 1, 'Après que la base est complétée, un nouveau commit de l’autre doit pouvoir réveiller')
  assert.match(wake.calls[0], /Nouveau commit/)
})

test('itemTrace n’expose pour une ligne PR que l’id du commentaire, pas la chaîne composite p1 (la chronologie du panneau doit pouvoir l’afficher)', async () => {
  // Audit d’exactitude 2026-12-01 m2 : `itemTrace` lit la ligne obs directement en contournant la
  // projection seenComments ; le watermark visible du client devient donc `p1:12:88:abc`,
  // que le panneau affiche comme un horodatage.
  const { itemTrace } = await import('../lib/watch.js')
  const trace = itemTrace({
    repo: 'o/r',
    obs: {
      'pr:7/comment': {
        cursor: 'p1:12:88:abc',
        delivered: { cursor: 'p1:12:88:abc', round: 2, at: '2026-11-30T00:00:00Z' },
        handled: { cursor: 'p1:12:88:abc', round: 3, at: '2026-11-30T01:00:00Z' },
        round: 3,
      },
    },
  }, 7)
  assert.equal(trace.seen, 12, 'Vers l’extérieur, ne donner que l’id du commentaire : ' + JSON.stringify(trace.seen))
})

test('Scénario de troncature : commit et review déjà écrits en entier dans le message, pas de répétition après la livraison', async () => {
  const wake = fakeWake()
  const entry = entryOf()
  const comments = Array.from({ length: 12 }, (_, i) => comment(i + 1, 'alice'))
  const rows = [{
    number: 7, headOid: 'aaa1111', headAuthor: 'alice', comments,
    reviews: [{ id: 90, author: 'alice', state: 'APPROVED', inlineCount: 0 }],
  }]
  await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps(rows), wake })
  const delivered = parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor)
  assert.equal(delivered.commentId, 10, 'Les commentaires n’avancent que jusqu’au 10e déplié')
  assert.equal(delivered.reviewId, 90, 'La review entière est déjà écrite dans le message, on peut avancer')
  assert.equal(delivered.headOid, 'aaa1111')
  // Deuxième tour : il ne reste que les 11/12 non dépliés, review / commit ne doivent plus réapparaître
  await mod.__test.pollPrOnce({}, entry, 300_000, null, { ...deps(rows), wake })
  assert.equal(wake.calls.length, 2)
  assert.doesNotMatch(wake.calls[1], /nouvelle revue/, 'La review est livrée, ne pas re-signaler')
  assert.doesNotMatch(wake.calls[1], /Nouveau commit/, 'Le sha est livré, ne pas re-signaler')
  assert.match(wake.calls[1], /body 11/)
})
test('Le suivi GitHub transmet en français le commentaire original, les consignes personnalisées et les métadonnées de routage', async () => {
  const wake = fakeWake()
  const goal = 'Respecter la convention Équipe et le ticket T-17.'
  const entry = entryOf({ id: 'pr:o/r#fr', goal, audit: true, adversarialAudit: true, auditMode: 'inline' })
  const rows = [{ number: 8, headOid: 'aaa1111', comments: [comment(22, 'alice', 'Please keep this quoted line.')] }]
  await mod.__test.pollPrOnce({}, entry, 300_000, { locale: 'fr-FR' }, { ...deps(rows), wake })
  assert.equal(wake.calls.length, 1)
  const text = wake.calls[0]
  assert.equal(text.split('\n')[0], '[Suivi PR] o/r#8 — 1 nouveau commentaire')
  assert.ok(text.includes('> Please keep this quoted line.'))
  assert.ok(text.includes('Objectif : ' + goal))
  assert.ok(text.includes('Contrôles demandés : audit et audit contradictoire dans cette session.'))
  assert.doesNotMatch(text.replace(goal, ''), /\p{Script=Han}/u)
  assert.deepEqual(mod.__test.wakeSourceFacts(text, 'github'), { repo: 'o/r', cause: 'pr', channel: 'github' })
  assert.equal(parsePrCursor(entry.obs['pr:8/comment'].delivered.cursor).commentId, 22)
})

// ── #105 : approbations GitLab en échec → les notes (canal disponible) restent livrées ──────────
test('#105 : approbations en échec (503) → notes livrées + curseur approbations conservé + reprise sans double notif', async () => {
  const wake = fakeWake()
  const entry = entryOf({ provider: 'gitlab' })
  // MR d'un fork (headRepo ≠ baseRepo). Une note nouvelle d'autrui (id 5).
  const mr = { number: 7, headOid: 'aaa1111', headAuthor: 'alice', headRepo: 'alice/r', baseRepo: 'o/r' }
  const depsGitlab = {
    selfLogin: 'me',
    wake,
    listGitlabMrPs: async () => ({ ok: true, prs: [mr], truncated: false }),
    fetchGitlabMrComments: async () => ({ ok: true, comments: [comment(5, 'alice')] }),
    fetchGitlabMrApprovals: async () => ({ ok: false, status: 503, error: 'service indisponible' }),
  }

  // Cycle 1 — souscription : la note est livrée MALGRÉ le 503 des approbations (le bug d'origine
  // faisait `continue` → tout le MR était avalé, « unchanged », note ignorée).
  await mod.__test.pollPrOnce({}, entry, 300_000, null, depsGitlab)
  assert.equal(wake.calls.length, 1, 'la note (canal disponible) est livrée malgré le 503 des approbations')
  const row = entry.obs['pr:7/comment']
  assert.ok(row, 'la ligne obs du MR est écrite')
  const c1 = parsePrCursor(row.delivered.cursor)
  assert.equal(c1.commentId, 5, 'le curseur notes a avancé (note livrée)')
  assert.equal(c1.reviewId, 0, 'le curseur du canal approbations en erreur est conservé (reviewId non avancé)')

  // Cycle 2 — même état (note déjà vue, approbations toujours 503) → PAS de double notification.
  await mod.__test.pollPrOnce({}, entry, 300_000, null, depsGitlab)
  assert.equal(wake.calls.length, 1, 'pas de double notification : la note déjà livrée ne repasse pas')

  // Cycle 3 — les approbations reviennent (200, 1 approbation de bob) → la reprise livre la
  // nouvelle approbation SANS re-livrer la note déjà vue.
  depsGitlab.fetchGitlabMrApprovals = async () => ({
    ok: true,
    approvals: [{ id: 1, author: 'bob', state: 'APPROVED', submittedAt: '', inlineCount: 0 }],
  })
  await mod.__test.pollPrOnce({}, entry, 300_000, null, depsGitlab)
  assert.equal(wake.calls.length, 2, 'la reprise livre la nouvelle approbation')
  const c3 = parsePrCursor(entry.obs['pr:7/comment'].delivered.cursor)
  assert.equal(c3.reviewId, 1, 'le curseur approbations a avancé à la reprise')
  assert.equal(c3.commentId, 5, 'le curseur notes reste à 5 (note non re-livrée)')
})
