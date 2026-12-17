// Tests unitaires de la couche d’adaptation Gitee : pas de réseau, tout passe par un faux fetch.
//
// Pourquoi : les entrées Gitee et GitHub ont des formes différentes (state a progressing/rejected, les PR passent par /pulls,
// pas de GraphQL, pas d’ETag). Si la normalisation est fausse, la logique aval de filtrage/réveil tombe en panne en silence —
// ce sont exactement les bugs « les données sont là mais jamais de réveil ».
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseRepoSpec } from '../lib/watch.js'
import * as watchModule from '../lib/watch.js'
import * as giteeModule from '../lib/gitee.js'
import {
  normalizeGiteeItem, normalizeGiteeList, normalizeGiteeState,
  listGiteeItems, fetchGiteeLastComment, addGiteeLabel,
  listGiteePrs, fetchGiteePrComments,
} from '../lib/gitee.js'

test('Écriture du dépôt : owner/name, préfixe gitee:, URL Gitee — tous reconnus', () => {
  assert.equal(parseRepoSpec('a/b').provider, 'github')
  assert.equal(parseRepoSpec('gitee:a/b').provider, 'gitee')
  assert.equal(parseRepoSpec('gitee\uff1aa/b').repo, 'a/b', 'Reconnaître aussi le deux-points pleine largeur des configurations historiques')
  assert.equal(parseRepoSpec('https://gitee.com/Ghandi/workbuddy-pro').repo, 'Ghandi/workbuddy-pro')
  assert.equal(parseRepoSpec('https://gitee.com/Ghandi/workbuddy-pro.git').provider, 'gitee')
  assert.equal(parseRepoSpec('https://github.com/x/y/issues/3').repo, 'x/y', 'Une URL avec queue ne garde que les deux premiers segments')
  assert.equal(parseRepoSpec('bad').ok, false)
  assert.equal(parseRepoSpec('').ok, false)
})

test('Normalisation de l’état Gitee : rejected compte comme fermé, progressing comme ouvert', () => {
  assert.equal(normalizeGiteeState('open'), 'open')
  assert.equal(normalizeGiteeState('progressing'), 'open')
  assert.equal(normalizeGiteeState('closed'), 'closed')
  assert.equal(normalizeGiteeState('rejected'), 'closed')
  assert.equal(normalizeGiteeState(undefined), 'open')
})

test('Une issue/PR Gitee est normalisée dans la forme attendue en aval', () => {
  const issue = normalizeGiteeItem({
    number: 7, title: 'Rapport', state: 'progressing',
    user: { login: 'ysl289' }, assignee: { login: 'MYCF711' },
    labels: [{ name: 'bug' }, 'ui'], html_url: 'https://gitee.com/a/b/issues/7',
    updated_at: '2026-11-04T10:00:00Z',
  })
  assert.equal(issue.number, '7', 'Numéro uniformisé en chaîne (le numéro d’issue Gitee est une chaîne dans le réel)')
  assert.equal(issue.state, 'open', 'progressing doit être compté comme ouvert')
  assert.equal(issue.user.login, 'ysl289')
  assert.deepEqual(issue.assignees, [{ login: 'MYCF711' }])
  assert.deepEqual(issue.labels.map((l) => l.name), ['bug', 'ui'], 'Les labels en chaîne doivent aussi fonctionner')

  const pr = normalizeGiteeItem({ number: 9, title: 'PR', state: 'open', head: {}, user: { login: 'x' }, updated_at: '2026-11-04T11:00:00Z' }, { kind: 'pull' })
  assert.ok(pr.pull_request, 'La PR doit porter pull_request, c’est lui qui permet le tri en aval')
  assert.equal(pr.number, '9')
})

test('Issues et PR fusionnées, triées par updated_at décroissant', () => {
  const list = normalizeGiteeList(
    [{ number: 1, updated_at: '2026-11-01T00:00:00Z', state: 'open' }],
    [{ number: 2, updated_at: '2026-11-03T00:00:00Z', state: 'open' }],
  )
  assert.equal(list.length, 2)
  assert.equal(list[0].number, '2', 'Le plus récemment mis à jour passe en premier')
})

test('Récupération de liste : les deux endpoints issue et PR doivent être appelés, une moitié en échec doit être signalée', async () => {
  const seen = []
  const fetchImpl = async (url) => {
    seen.push(url)
    if (url.includes('/pulls')) return { ok: false, status: 500, text: async () => 'boom' }
    return { ok: true, status: 200, text: async () => JSON.stringify([{ number: 3, state: 'open', updated_at: '2026-11-04T00:00:00Z' }]) }
  }
  const out = await listGiteeItems({ repo: 'a/b', token: 't', fetchImpl })
  assert.equal(seen.length, 2)
  assert.ok(seen.every((u) => u.startsWith('https://gitee.com/api/v5/repos/a/b/')), 'La forme de l’URL doit être correcte : ' + seen[0])
  assert.equal(out.ok, true)
  assert.equal(out.partial, 'pulls', 'Une moitié en échec doit préciser laquelle')
  assert.equal(out.items.length, 1)
})

test('Récupération de liste : ce n’est un échec que si les deux endpoints échouent, avec le code de statut en retour', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, text: async () => 'bad token' })
  const out = await listGiteeItems({ repo: 'a/b', fetchImpl })
  assert.equal(out.ok, false)
  assert.equal(out.status, 401)
})

test('Dernier commentaire : les siens sont marqués self, les autres non', async () => {
  const make = (login) => async () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify([{ user: { login }, created_at: '2026-11-04T09:00:00Z' }]),
  })
  const mine = await fetchGiteeLastComment({ repo: 'a/b', item: { number: 1 }, selfLogin: 'me', fetchImpl: make('me') })
  assert.equal(mine.self, true)
  const other = await fetchGiteeLastComment({ repo: 'a/b', item: { number: 1 }, selfLogin: 'me', fetchImpl: make('someone') })
  assert.equal(other.self, false)
})

test('Poser un label : POST vers issues/{n}/labels, le body est un tableau nu de chaînes', async () => {
  let captured = null
  const fetchImpl = async (url, init) => {
    captured = { url, init }
    return { ok: true, status: 200, text: async () => '{}' }
  }
  const res = await addGiteeLabel({ repo: 'a/b', token: 't', number: 5, label: 'SuperAgent:traité', fetchImpl })
  assert.equal(res.ok, true)
  assert.ok(captured.url.endsWith('/repos/a/b/issues/5/labels'))
  assert.equal(captured.init.method, 'POST')
  assert.deepEqual(JSON.parse(captured.init.body), ['SuperAgent:traité'])
  assert.equal(captured.init.headers.authorization, 'token t')
})

test('Le body de label ne doit pas être encapsulé en { labels: [...] } : Gitee répond 400 Problems parsing JSON', async () => {
  // Réel du 2026-11-08 (dépôt Gitee de type projet/tableau kanban) : tableau nu 201, body objet 400 Problems parsing JSON.
  // Le swagger Gitee définit le body de cet endpoint en type: array / items: string : le body objet n’est donc pas une forme légitime.
  let body = null
  const fetchImpl = async (_url, init) => {
    body = JSON.parse(init.body)
    return { ok: true, status: 200, text: async () => '{}' }
  }
  await addGiteeLabel({ repo: 'o/r', token: 't', number: 'IKTQ5G', label: 'L', fetchImpl })
  assert.ok(Array.isArray(body), 'Le body doit être un tableau')
  assert.equal(body.length, 1)
  assert.equal(body[0], 'L')
  assert.equal(Object.prototype.hasOwnProperty.call(body, 'labels'), false, 'Ne plus encapsuler dans un champ labels')
})

test('Limite : validation serveur reproduite d’après le swagger Gitee — ancien body objet 400 / tableau nu 201 (même URL, même token)', async () => {
  // Texte de la spécification (Gitee OpenAPI 5.4.93, `GET https://gitee.com/api/v5/swagger_doc`) :
  //   POST /v5/repos/{owner}/{repo}/issues/{number}/labels
  //   body: { in: body, name: body, type: 'array', items: { type: 'string' }, required: true,
  //           description: 'Liste d’étiquettes, par exemple ["feat", "bug"]' }
  //   consumes: ['application/json'], responses: ['201'], le paramètre number est de type string
  //
  // Ici, un faux serveur « semblable à Gitee » d’après cette spécification : tableau nu de chaînes → 201 ;
  // tableau contenant un non-chaîne, ou encapsulé en objet → 400 Problems parsing JSON.
  // Contrôle réel (auteur, 2026-11-08, dépôt de type projet/tableau kanban) : tableau nu 201 / body objet 400, conforme à ce faux serveur.
  const giteeLike = (raw) => {
    let parsed
    try { parsed = JSON.parse(raw) } catch { return { ok: false, status: 400, text: '{"message":"Problems parsing JSON"}' } }
    if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === 'string')) {
      return { ok: false, status: 400, text: '{"message":"Problems parsing JSON"}' }
    }
    return { ok: true, status: 201, text: '[]' }
  }
  let captured = null
  const fetchImpl = async (url, init) => {
    captured = { url, init }
    const r = giteeLike(init.body)
    return { ok: r.ok, status: r.status, text: async () => r.text }
  }
  const res = await addGiteeLabel({ repo: 'o/r', token: 't', number: 'IKSQJH', label: 'SuperAgent:traité', fetchImpl })
  assert.equal(res.ok, true, 'La forme de la spécification doit être acceptée')
  assert.equal(res.status, 201, 'Le swagger ne déclare que 201 : obtenir 201 prouve que la forme est la bonne')
  assert.ok(captured.url.endsWith('/repos/o/r/issues/IKSQJH/labels'), 'Les numéros en chaîne (type IKSQJH) doivent entrer dans l’URL tels quels, sans conversion Number')
  assert.equal(captured.init.headers['content-type'], 'application/json; charset=utf-8', 'Gitee ne consomme que application/json')
  // Contre-exemple inverse : la forme 0.10.6 (encapsulée dans labels) doit renvoyer 400 sur le même faux serveur — c’est la raison pour laquelle l’acquittement restait bloqué en phase:label
  const legacy = giteeLike(JSON.stringify({ labels: ['SuperAgent:traité'] }))
  assert.equal(legacy.ok, false)
  assert.equal(legacy.status, 400)
  assert.equal(legacy.text, '{"message":"Problems parsing JSON"}')
})

test('Limite : les guillemets/antislashs d’un tableau à label unique ne doivent pas être cassés, les numéros de PR numériques entrent aussi dans l’URL tels quels', async () => {
  // Le nom de label vient des filtres de l’utilisateur, il peut contenir guillemets ou antislashs ; après JSON.stringify il doit
  // encore pouvoir redevenir la même chaîne ; sinon « la forme est bonne, le contenu est cassé » — Gitee répondrait quand même 400.
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) })
    return { ok: true, status: 201, text: async () => '[]' }
  }
  const label = 'SuperAgent:"traité"\\'
  const res = await addGiteeLabel({ repo: 'o/r', token: 't', number: 14, label, fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(seen.length, 1, 'Un seul appel n’émet qu’une seule requête')
  assert.ok(seen[0].url.endsWith('/repos/o/r/issues/14/labels'), 'Les numéros numériques (PR 14) sont aussi concaténés tels quels')
  assert.deepEqual(seen[0].body, [label], 'Toujours un tableau de chaînes de longueur 1, restaurable à l’identique après échappement')
})

test('Échantillon réel : le number d’une issue est une chaîne (IKSQJH), celui d’une PR est un numérique — aucun ne doit devenir 0', () => {
  // Forme réelle de la réponse capturée sur le réel le 2026-11-04
  const issue = normalizeGiteeItem({ id: 34933085, number: 'IKSQJH', state: 'open', title: 't', user: { login: 'x' }, updated_at: '2026-11-04T10:00:00Z' })
  assert.equal(issue.number, 'IKSQJH', 'Le numéro d’issue Gitee est une chaîne, converti en Number il devient 0 → déduplication et acquittement entièrement cassés')
  const pr = normalizeGiteeItem({ id: 5474824, number: 14, state: 'closed', title: 't', user: { login: 'q' }, updated_at: '2026-11-02T11:16:51+08:00' }, { kind: 'pull' })
  assert.equal(pr.number, '14')
  // Les deux doivent pouvoir entrer dans l’URL (commentaires/labels concaténés tels quels)
  assert.ok(pr.pull_request)
})

test('Les numéros en chaîne doivent aussi permettre de construire les URL de commentaires et de labels', async () => {
  const urls = []
  const f = async (u) => { urls.push(u); return { ok: true, status: 200, text: async () => '[]' } }
  await fetchGiteeLastComment({ repo: 'o/r', item: { number: 'IKSQJH' }, fetchImpl: f })
  await addGiteeLabel({ repo: 'o/r', number: 'IKSQJH', label: 'L', fetchImpl: f })
  // Gitee n’accepte pas le sort/direction de GitHub : paginer jusqu’à la dernière entrée donne le « dernier commentaire » (revue M2)
  assert.ok(urls[0].endsWith('/issues/IKSQJH/comments?per_page=100&page=1'), urls[0])
  assert.ok(urls[1].endsWith('/issues/IKSQJH/labels'), urls[1])
})

test('since est concaténé dans l’URL des deux endpoints (Gitee n’a pas d’ETag, c’est le seul moyen d’économiser le trafic)', async () => {
  const urls = []
  const f = async (u) => { urls.push(u); return { ok: true, status: 200, text: async () => '[]' } }
  await listGiteeItems({ repo: 'o/r', perPage: 5, since: '2026-11-04T00:00:00Z', fetchImpl: f })
  assert.equal(urls.length, 2)
  assert.ok(urls.every((u) => u.includes('since=2026-11-04T00%3A00%3A00Z')), 'Les deux endpoints doivent porter since : ' + urls.join(' '))
  assert.ok(urls[0].includes('per_page=5'))
})

test('Mapping repoAccess : la forme permissions de Gitee → forme interne (ne pas signaler à tort une lecture seule comme accessible en écriture)', () => {
  const { mapGiteeRepoAccess } = giteeModule
  const rw = mapGiteeRepoAccess('o/r', { permissions: { push: true, admin: false }, private: true, has_issues: true })
  assert.equal(rw.push, true)
  assert.equal(rw.private, true)
  assert.equal(rw.fork, false)

  const ro = mapGiteeRepoAccess('o/r', { permissions: { push: false, admin: false, pull: true }, has_issues: false })
  assert.equal(ro.push, false, 'Un dépôt en lecture seule ne doit pas être signalé comme accessible en écriture')
  assert.equal(ro.hasIssues, false, 'On doit pouvoir repérer un dépôt où les issues sont désactivées')

  // Gitee n’a pas les champs archived/disabled : ils doivent rester à false, sans deviner
  assert.equal(ro.archived, false)
  assert.equal(ro.disabled, false)

  const admin = mapGiteeRepoAccess('o/r', { permissions: { admin: true } })
  assert.equal(admin.push, true, 'admin devrait aussi pouvoir écrire')
})

test('Gitee n’a pas de state_reason : la détection « rouverte » se fait d’après l’état du tour précédent', () => {
  // La logique de détection est dans lib/watch.js (fonction pure, testable unitairement), pas dans gitee.js
  const { markGiteeReopened } = watchModule

  // Tour précédent closed, tour actuel open → c’est un reopen
  const items = [{ number: 'IK1', state: 'open' }, { number: 'IK2', state: 'closed' }]
  const states = markGiteeReopened(items, { IK1: 'closed', IK2: 'open' })
  assert.equal(items[0].state_reason, 'reopened', 'Fermé puis rouvert doit être détectable')
  assert.equal(items[1].state_reason, undefined, 'Resté fermé n’est pas un reopen')
  assert.deepEqual(states, { IK1: 'open', IK2: 'closed' }, 'La table d’état doit être mise à jour avec les valeurs du tour actuel')

  // Les entrées ayant déjà un state_reason (par exemple une branche GitHub mal utilisée) ne doivent pas être écrasées
  const keep = [{ number: 'IK3', state: 'open', state_reason: '' }]
  markGiteeReopened(keep, { IK3: 'closed' })
  assert.equal(keep[0].state_reason, 'reopened')

  // Les anciens états hors pagination doivent être nettoyés (sinon le dictionnaire s’allonge indéfiniment)
  const trimmed = markGiteeReopened([{ number: 'IK1', state: 'open' }], { IK1: 'open', OLD1: 'closed', OLD2: 'open' })
  assert.deepEqual(Object.keys(trimmed), ['IK1'], 'Les clés absentes de cette page doivent être supprimées : ' + JSON.stringify(trimmed))
})

test('Avant de poser un label, s’assurer qu’il existe : existant → GET seul, absent → POST de création', async () => {
  const { ensureGiteeLabel } = giteeModule
  const calls = []
  const exists = async (url, init) => {
    calls.push(((init && init.method) || 'GET') + ' ' + url.split('/labels')[0].split('/').pop())
    return { ok: true, status: 200, text: async () => JSON.stringify([{ name: 'SuperAgent-traite' }, { name: 'bug' }]) }
  }
  const a = await ensureGiteeLabel({ repo: 'o/r', token: 't', label: 'SuperAgent-traite', fetchImpl: exists })
  assert.deepEqual(a, { ok: true, created: false, reason: 'already-exists' })
  assert.deepEqual(calls, ['GET r'], 'S’il existe déjà, aucun POST ne devrait être émis')

  calls.length = 0
  const missing = async (url, init) => {
    calls.push((init && init.method) || 'GET')
    return { ok: true, status: 201, text: async () => '{}' }
  }
  const b = await ensureGiteeLabel({ repo: 'o/r', token: 't', label: 'SuperAgent-traite', fetchImpl: missing })
  assert.deepEqual(b, { ok: true, created: true, reason: 'created' })
  assert.deepEqual(calls, ['GET', 'POST'], 'S’il n’existe pas, vérifier puis créer')

  // Même quand la création échoue, pas de throw : l’appelant doit pouvoir continuer et remonter la raison
  const denied = async () => ({ ok: false, status: 403, text: async () => 'no permission' })
  const c = await ensureGiteeLabel({ repo: 'o/r', token: 't', label: 'SuperAgent-traite', fetchImpl: denied })
  assert.equal(c.ok, false)
  assert.equal(c.status, 403)
})

test('Un nom de label vide est refusé d’emblée (ne pas créer un label au nom de chaîne vide)', async () => {
  const { ensureGiteeLabel } = giteeModule
  const res = await ensureGiteeLabel({ repo: 'o/r', label: '   ', fetchImpl: async () => { throw new Error('aucune requête ne devrait être émise') } })
  assert.equal(res.ok, false)
})

test('Règles de nom de label Gitee : le simple colon est illégal (le label d’acquittement par défaut passe au trait d’union)', () => {
  const { isValidGiteeLabel, suggestGiteeLabel, DEFAULT_ACK_LABEL_GITEE } = giteeModule
  // Mesuré sur le réel : Gitee répond « La longueur du nom doit être comprise entre 2 et 20 caractères »
  assert.equal(isValidGiteeLabel('SuperAgent:traité'), false, 'Le simple colon n’est pas dans l’ensemble autorisé')
  assert.equal(isValidGiteeLabel('SuperAgent-traite'), true)
  assert.equal(isValidGiteeLabel('a'), false, 'Trop court')
  assert.equal(isValidGiteeLabel('a'.repeat(21)), false, 'Trop long')
  assert.equal(suggestGiteeLabel('SuperAgent:traité'), 'SuperAgent-traite', 'Le colon remplacé par un trait d’union')
  assert.equal(DEFAULT_ACK_LABEL_GITEE, 'SuperAgent-traite', 'Le label d’acquittement par défaut de Gitee doit être légal')
})

test('Liste de labels et détection pour doctor : existant/absent/casse', async () => {
  const { giteeLabels, giteeHasLabel } = giteeModule
  const f = async (url) => ({ ok: true, status: 200, text: async () => JSON.stringify([{ name: 'SuperAgent-traite' }, { name: 'bug' }]) })
  const res = await giteeLabels({ repo: 'o/r', token: 't', fetchImpl: f })
  assert.equal(res.ok, true)
  assert.equal(giteeHasLabel(res.data, 'SuperAgent-traite'), true)
  assert.equal(giteeHasLabel(res.data, 'bug'), true)
  assert.equal(giteeHasLabel(res.data, 'SuperAgent:traité'), false, 'Gitee distingue casse/punctuation, comparaison littérale')
  assert.equal(giteeHasLabel(null, 'bug'), false, 'Ne doit pas planter quand la liste est introuvable')
  assert.equal(giteeHasLabel(res.data, ''), false)
})

test('merged / rejected comptent tous deux comme fermés (sinon les PR fusionnées seraient comptées comme nouveauté à chaque tour)', () => {
  const { normalizeGiteeState } = giteeModule
  assert.equal(normalizeGiteeState('merged'), 'closed', 'Gitee utilise merged pour les PR fusionnées')
  assert.equal(normalizeGiteeState('rejected'), 'closed')
  assert.equal(normalizeGiteeState('closed'), 'closed')
  assert.equal(normalizeGiteeState('open'), 'open')
  assert.equal(normalizeGiteeState(''), 'open')
})

test('Le champ comments doit être transmis tel quel (sinon « quelqu’un a commenté +10 » reste toujours à 0 sur Gitee)', () => {
  const { normalizeGiteeItem } = giteeModule
  assert.equal(normalizeGiteeItem({ number: 'IK1', comments: 7 }).comments, 7)
  assert.equal(normalizeGiteeItem({ number: 'IK1', comments: '3' }).comments, 3)
  assert.equal(normalizeGiteeItem({ number: 'IK1' }).comments, undefined, 'Ne pas forcer 0 quand le champ est absent')
})

test('Quand la liste des labels échoue, aucun POST aveugle (le seul chemin qui écrit dans le dépôt d’autrui)', async () => {
  const { ensureGiteeLabel } = giteeModule
  let posts = 0
  const f = async (url, init) => {
    if (init && init.method === 'POST') posts += 1
    return { ok: false, status: 403, text: async () => 'rate limit' }
  }
  const res = await ensureGiteeLabel({ repo: 'o/r', label: 'SuperAgent-traite', fetchImpl: f })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'list-failed')
  assert.equal(posts, 0, 'Quand les labels existants sont illisibles, jamais de POST')
})

test('Sans permissions, push est null (inconnu), pas false (lecture seule)', () => {
  const { mapGiteeRepoAccess } = giteeModule
  const unknown = mapGiteeRepoAccess('o/r', { private: false })
  assert.equal(unknown.push, null, 'L’objet dépôt Gitee n’a pas de champ permissions : impossible de mentir en disant lecture seule')
  const known = mapGiteeRepoAccess('o/r', { permissions: { push: true } })
  assert.equal(known.push, true)
  const denied = mapGiteeRepoAccess('o/r', { permissions: { push: false } })
  assert.equal(denied.push, false)
})

test('Une liste pleine doit être marquée truncated (sinon les entrées tronquées ne réapparaissent jamais)', async () => {
  const { listGiteeItems } = giteeModule
  const mk = (n) => async () => ({ ok: true, status: 200, text: async () => JSON.stringify(Array.from({ length: n }, (_, i) => ({ number: 'I' + i, title: 't', state: 'open' }))) })
  assert.equal((await listGiteeItems({ repo: 'o/r', perPage: 20, fetchImpl: mk(20) })).truncated, true)
  assert.equal((await listGiteeItems({ repo: 'o/r', perPage: 20, fetchImpl: mk(5) })).truncated, false)
})

test('issue_state doit aussi participer à la détection (T22 B4 : resolved/rejected comptaient auparavant toujours « ouvert »)', () => {
  const { normalizeGiteeItem } = giteeModule
  assert.equal(normalizeGiteeItem({ number: '1', state: 'open', issue_state: 'resolved' }).state, 'closed')
  assert.equal(normalizeGiteeItem({ number: '2', state: 'open', issue_state: 'rejected' }).state, 'closed')
  assert.equal(normalizeGiteeItem({ number: '3', state: 'open', issue_state: 'progressing' }).state, 'open')
  assert.equal(normalizeGiteeItem({ number: '4', state: 'closed' }).state, 'closed')
  assert.equal(normalizeGiteeItem({ number: '5', state: 'open' }).state, 'open')
})

// ── Surveillance des réponses PR (Task 3) : liste des PR Gitee et commentaires de discussion ──
// Pourquoi vaut-il la peine de les fixer séparément : « quel commentaire compte comme nouveau » dans la surveillance
// des réponses PR dépend entièrement de la sortie de ces deux fonctions. Une seule erreur ici est une erreur silencieuse —
// nom de repo fork mal normalisé → toutes les PR candidates filtrées ; id de commentaire non converti en numérique →
// `'999' > 1000` vrai (comparaison de chaînes), les mêmes commentaires réveillent à chaque tour.

test('listGiteePrs normalise les repos head/base, l’auteur et les branches dans la forme attendue en aval', async () => {
  const urls = []
  const fetchImpl = async (url) => {
    urls.push(url)
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify([{
        number: 9, title: 't', draft: false,
        head: { repo: { full_name: 'iJetLi/r' }, user: { login: 'iJetLi' }, ref: 'b' },
        base: { repo: { full_name: 'o/r' } },
      }]),
    }
  }
  const out = await listGiteePrs({ repo: 'o/r', token: 'x', author: 'iJetLi', fetchImpl })
  assert.equal(out.ok, true)
  // La forme entière est verrouillée : un champ en plus ou en moins doit être visible en revue, ne pas laisser Task 5 deviner
  assert.deepEqual(out.prs, [{
    number: 9,
    title: 't',
    draft: false,
    headRepo: 'iJetLi/r',
    baseRepo: 'o/r',
    headLogin: 'iJetLi',
    headRef: 'b',
    // Le head de cette fixture n’a pas de sha → chaîne vide (le canal de curseur commit s’éteint naturellement sur Gitee,
    // la chaîne vide n’est pas comptée comme « changement »).
    headOid: '',
  }])
  assert.ok(urls[0].startsWith('https://gitee.com/api/v5/repos/o/r/pulls?'), urls[0])
  assert.ok(urls[0].includes('state=open'), 'Seulement les PR ouvertes : ' + urls[0])
  // author est un filtre serveur (efficacité mesurée sur le réel) ; le remplacer par head={user} sans branche renvoie 0 entrée, ne pas revenir en arrière
  assert.ok(urls[0].includes('author=iJetLi'), 'Le filtre author ne doit pas manquer : ' + urls[0])
  assert.ok(urls[0].includes('per_page=100'), urls[0])
})

test('listGiteePrs : ne pas planter quand head.repo est null (les PR dont le fork a été supprimé restent dans la liste)', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify([{ number: 12, title: 'x', draft: true, head: {}, base: { repo: null } }]),
  })
  const out = await listGiteePrs({ repo: 'o/r', fetchImpl })
  assert.equal(out.ok, true)
  assert.equal(out.prs[0].headRepo, null, 'S’ils sont introuvables, sortir null, jamais de throw')
  assert.equal(out.prs[0].baseRepo, null)
  assert.equal(out.prs[0].headLogin, null)
  assert.equal(out.prs[0].headRef, null)
  assert.equal(out.prs[0].draft, true, 'draft est un booléen, pas une chaîne')
})

test('listGiteePrs : en cas d’échec, remonter le code de statut et la raison (429 limitation / 404 sans droit doivent être distinguishables)', async () => {
  const fetchImpl = async () => ({ ok: false, status: 429, text: async () => 'rate limit' })
  const out = await listGiteePrs({ repo: 'o/r', fetchImpl })
  assert.equal(out.ok, false)
  assert.equal(out.status, 429)
  assert.equal(out.prs, undefined, 'En cas d’échec, pas de tableau vide : l’appelant croirait « aucune PR »')
  assert.ok(out.error.includes('rate limit'))
})

test('fetchGiteePrComments convertit les id en chaîne en numérique (sinon la comparaison de curseur est fausse)', async () => {
  const urls = []
  const fetchImpl = async (url) => {
    urls.push(url)
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify([
        { id: '123', user: { login: 'iJetLi' }, created_at: '2026-11-13T10:00:00+08:00', body: 'À vérifier\nDeuxième ligne' },
        { id: 456, user: null, created_at: null, body: null },
      ]),
    }
  }
  const out = await fetchGiteePrComments({ repo: 'o/r', token: 't', number: 9, fetchImpl })
  assert.equal(out.ok, true)
  assert.deepEqual(out.comments[0], {
    id: 123,
    author: 'iJetLi',
    body: 'À vérifier\nDeuxième ligne',
    createdAt: '2026-11-13T10:00:00+08:00',
  })
  assert.equal(out.comments[1].id, 456, 'Ce qui est déjà numérique est conservé tel quel')
  assert.equal(out.comments[1].author, '', 'Compte supprimé (user:null) → chaîne vide, même type que côté GitHub, sans planter')
  assert.equal(out.comments[1].createdAt, '', 'created_at manquant → chaîne vide, pas null qui obligerait l’amont aval à faire un branchement de type')
  assert.equal(out.comments[1].body, '', 'body manquant → chaîne vide, pas undefined')
  assert.ok(urls[0].includes('/repos/o/r/pulls/9/comments?'), urls[0])
  // Les discussions PR passent par pulls/{n}/comments ; issues/{n}/comments renvoie 404 sur une PR, ne pas mélanger
  assert.ok(urls[0].includes('comment_type=pr_comment'), 'Ne prendre que les commentaires de discussion PR : ' + urls[0])
  assert.ok(urls[0].includes('direction=desc'), urls[0])
})

test('fetchGiteePrComments : 404 renvoie ok:false, pas « commentaires vides »', async () => {
  const fetchImpl = async () => ({ ok: false, status: 404, text: async () => '{"message":"Not Found"}' })
  const out = await fetchGiteePrComments({ repo: 'o/r', token: 't', number: 404, fetchImpl })
  assert.equal(out.ok, false)
  assert.equal(out.status, 404)
  assert.equal(out.comments, undefined, 'Renvoyer un tableau vide en cas d’échec ferait croire à l’appelant « personne n’a commenté »')
  assert.ok(out.error.includes('Not Found'))
})

test('fetchGiteePrComments : number manquant refusé d’emblée, ne pas construire /pulls/undefined/comments', async () => {
  let calls = 0
  const fetchImpl = async () => { calls += 1; return { ok: true, status: 200, text: async () => '[]' } }
  const out = await fetchGiteePrComments({ repo: 'o/r', fetchImpl })
  assert.equal(out.ok, false)
  assert.equal(calls, 0, 'Avec des paramètres invalides, aucune requête ne devrait être émise')
})

test('perPage borné entre 1 et 100 (Gitee répond 400 au-delà de 100, 0 retombe sur la valeur par défaut)', async () => {
  const urls = []
  const f = async (url) => { urls.push(url); return { ok: true, status: 200, text: async () => '[]' } }
  await listGiteePrs({ repo: 'o/r', perPage: 500, fetchImpl: f })
  await fetchGiteePrComments({ repo: 'o/r', number: 1, perPage: 0, fetchImpl: f })
  assert.ok(urls[0].includes('per_page=100'), 'Plafond 100 : ' + urls[0])
  assert.ok(urls[1].includes('per_page=100'), 'Valeur invalide → repli sur le défaut 100 : ' + urls[1])
})

test('Échec explicite quand le corps n’est pas un tableau malgré un 200 (ne pas prendre pour « aucune PR / aucun commentaire »)', async () => {
  // La passerelle encapsule l’erreur en {"message":"..."} tout en renvoyant 200 : traitée comme liste vide,
  // l’amont aval enregistrerait ce tour comme « aucune nouvelle PR » et manquerait silencieusement un réveil
  const f = async () => ({ ok: true, status: 200, text: async () => '{}' })
  const listOut = await listGiteePrs({ repo: 'o/r', fetchImpl: f })
  assert.equal(listOut.ok, false)
  assert.equal(listOut.prs, undefined, 'En cas d’échec, pas de tableau vide')
  const commentOut = await fetchGiteePrComments({ repo: 'o/r', number: 1, fetchImpl: f })
  assert.equal(commentOut.ok, false)
  assert.equal(commentOut.comments, undefined)
})

test('fetchGiteePrComments : number à 0 / négatif doit aussi sortir tôt', async () => {
  let calls = 0
  const fetchImpl = async () => { calls += 1; return { ok: true, status: 200, text: async () => '[]' } }
  for (const bad of [0, -1, Number.NaN, '', null, undefined]) {
    const out = await fetchGiteePrComments({ repo: 'o/r', number: bad, fetchImpl })
    assert.equal(out.ok, false, 'Un number invalide=' + String(bad) + ' devrait sortir tôt')
  }
  assert.equal(calls, 0, 'Avec des paramètres invalides, aucune requête ne devrait être émise')
})

test('Les deux endpoints portent l’en-tête authorization (un dépôt privé sans token renvoie 404)', async () => {
  const inits = []
  const f = async (url, init) => { inits.push(init); return { ok: true, status: 200, text: async () => '[]' } }
  await listGiteePrs({ repo: 'o/r', token: 'tk', fetchImpl: f })
  await fetchGiteePrComments({ repo: 'o/r', token: 'tk', number: 1, fetchImpl: f })
  assert.equal(inits.length, 2)
  for (const init of inits) {
    assert.match(String(init.headers.authorization || ''), /tk/, 'Le token doit aller dans l’en-tête authorization')
  }
})

test('listGiteePrs : saute les entrées sans numéro (ne pas collecter de PR saleté avec number=0)', async () => {
  const f = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify([{ number: null, title: 'x' }, { number: '14', title: 'ok' }]),
  })
  const out = await listGiteePrs({ repo: 'o/r', fetchImpl: f })
  assert.equal(out.prs.length, 1)
  assert.equal(out.prs[0].number, 14, 'Les numéros en chaîne sont aussi collectés, uniformisés en numérique')
})

// #101 : pagination des DEUX listes Gitee — une page pleine ne bloque plus la veille.
// Bug d'origine : une seule page lue + truncated dès qu'elle est pleine → un dépôt avec
// exactement perPage issues bloquait la veille « nouveaux commentaires » (truncated à
// chaque cycle, watermark jamais avancé, les deux mêmes requêtes répétées sans progresser).
test('#101 : 19/20/21 issues — paginé, plus de truncated faux sur page pleine', async () => {
  const mk = (issuePages) => async (url) => {
    const u = new URL(url)
    const page = Number(u.searchParams.get('page') || 1)
    const data = u.pathname.includes('/pulls') ? [] : (issuePages[page - 1] || [])
    return { ok: true, status: 200, text: async () => JSON.stringify(data) }
  }
  const items = (n) => Array.from({ length: n }, (_, i) => ({ number: i + 1, state: 'open', updated_at: '2026-11-01T00:00:00Z' }))

  // 19 (< perPage 20) : une page suffit, pas de troncature.
  const a = await listGiteeItems({ repo: 'o/r', perPage: 20, fetchImpl: mk([items(19)]) })
  assert.equal(a.truncated, false)
  assert.equal(a.items.length, 19)

  // 20 (= perPage) : LE bug #101 — avant, page pleine → truncated → veille bloquée.
  // Maintenant : page 2 vide → complétude confirmée → pas de troncature, les 20 sont lus.
  const b = await listGiteeItems({ repo: 'o/r', perPage: 20, fetchImpl: mk([items(20), items(0)]) })
  assert.equal(b.truncated, false, '20 issues = page pleine + page 2 vide → complet, pas tronqué')
  assert.equal(b.items.length, 20)

  // 21 (> perPage) : page 2 (1 issue) → complet, 21 éléments lus.
  const c = await listGiteeItems({ repo: 'o/r', perPage: 20, fetchImpl: mk([items(20), items(1)]) })
  assert.equal(c.truncated, false)
  assert.equal(c.items.length, 21)
})

test('#101 : échec en deuxième page → truncated (le caller préserve le curseur, G3)', async () => {
  const fetchImpl = async (url) => {
    const u = new URL(url)
    const page = Number(u.searchParams.get('page') || 1)
    if (u.pathname.includes('/pulls')) return { ok: true, status: 200, text: async () => '[]' }
    if (page === 1) return { ok: true, status: 200, text: async () => JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ number: i + 1, state: 'open', updated_at: '2026-11-01T00:00:00Z' }))) }
    return { ok: false, status: 503, text: async () => 'boom' }
  }
  const out = await listGiteeItems({ repo: 'o/r', perPage: 20, fetchImpl })
  assert.equal(out.ok, true, 'la page 1 est utile : ok même si la page 2 échoue')
  assert.equal(out.truncated, true, 'échec page 2 → lot incomplet → truncated (curseur préservé)')
})

// ---- #104 : recherche de labels paginee fiable (partagee entre diagnostic et creation) ----
// Extraction de la page par indexOf+parseInt (pas de regex) ; mocks en guillemets simples
// + concatenation (pas de backtick/interpolation) ; label ASCII valide pour isValidGiteeLabel.
function mkLabelFetch(labelName, labelPage, failPage) {
  return async (url, init) => {
    if (init && init.method === 'POST') return { ok: true, status: 201, text: async () => '{}' }
    const u = String(url)
    const query = u.slice(u.indexOf('?') + 1)
    const pageParam = query.split('&').find((p) => p.startsWith('page=')) || ''
    const page = Number(pageParam.slice(5)) || 1
    if (failPage && page === failPage) return { ok: false, status: 503, text: async () => 'unavailable' }
    let items
    if (page < labelPage) items = Array.from({ length: 100 }, (_, i) => ({ name: 'filler-' + page + '-' + i }))
    else if (page === labelPage) items = [{ name: labelName }, { name: 'tail-a' }, { name: 'tail-b' }]
    else items = []
    return { ok: true, status: 200, text: async () => JSON.stringify(items) }
  }
}

test("#104 : label en page 6 (au-dela de l'ancien plafond de 5 pages) -> trouve, pas de POST", async () => {
  const { ensureGiteeLabel } = giteeModule
  let posts = 0
  const inner = mkLabelFetch('ack-label-104', 6, 0)
  const f = async (url, init) => { if (init && init.method === 'POST') posts += 1; return inner(url, init) }
  const res = await ensureGiteeLabel({ repo: 'o/r', token: 't', label: 'ack-label-104', fetchImpl: f })
  assert.deepEqual(res, { ok: true, created: false, reason: 'already-exists' }, 'trouve en page 6 -> already-exists')
  assert.equal(posts, 0, 'label deja existant -> aucun POST')
})

test("#104 : absence confirmee (page partielle sans le label) -> creation POST", async () => {
  const { ensureGiteeLabel } = giteeModule
  let posts = 0
  // Pages 1-2 pleines (100), page 3 partielle (50, sans le label) -> recherche complete -> creation.
  const f = async (url, init) => {
    if (init && init.method === 'POST') { posts += 1; return { ok: true, status: 201, text: async () => '{}' } }
    const u = String(url)
    const query = u.slice(u.indexOf('?') + 1)
    const pageParam = query.split('&').find((p) => p.startsWith('page=')) || ''
    const page = Number(pageParam.slice(5)) || 1
    let items
    if (page < 3) items = Array.from({ length: 100 }, (_, i) => ({ name: 'filler-' + page + '-' + i }))
    else if (page === 3) items = Array.from({ length: 50 }, (_, i) => ({ name: 'tail-' + i }))
    else items = []
    return { ok: true, status: 200, text: async () => JSON.stringify(items) }
  }
  const res = await ensureGiteeLabel({ repo: 'o/r', token: 't', label: 'nouveau-label', fetchImpl: f })
  assert.deepEqual(res, { ok: true, created: true, reason: 'created' }, 'absence confirmee -> creation')
  assert.equal(posts, 1, 'un seul POST (la creation)')
})

test("#104 : interruption d'une recherche (page en echec) -> list-failed, aucun POST", async () => {
  const { ensureGiteeLabel } = giteeModule
  let posts = 0
  const f = async (url, init) => {
    if (init && init.method === 'POST') { posts += 1; return { ok: true, status: 201, text: async () => '{}' } }
    const u = String(url)
    const query = u.slice(u.indexOf('?') + 1)
    const pageParam = query.split('&').find((p) => p.startsWith('page=')) || ''
    const page = Number(pageParam.slice(5)) || 1
    if (page === 2) return { ok: false, status: 503, text: async () => 'unavailable' }
    return { ok: true, status: 200, text: async () => JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ name: 'f-' + page + '-' + i }))) }
  }
  const res = await ensureGiteeLabel({ repo: 'o/r', token: 't', label: 'ack-label-104', fetchImpl: f })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'list-failed', 'recherche interrompue -> list-failed')
  assert.equal(posts, 0, 'recherche echouee -> aucun POST')
})

test("#104 : plafond atteint sans epuisement confirme -> list-incomplete, aucun POST", async () => {
  const { ensureGiteeLabel } = giteeModule
  let posts = 0
  // Toutes les pages sont pleines (100) : le plafond (GITEE_LABEL_MAX_PAGES) est atteint
  // sans page partielle -> recherche INCOMPLETE -> aucune creation (exigence #104).
  const f = async (url, init) => {
    if (init && init.method === 'POST') { posts += 1; return { ok: true, status: 201, text: async () => '{}' } }
    return { ok: true, status: 200, text: async () => JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ name: 'cap-' + i }))) }
  }
  const res = await ensureGiteeLabel({ repo: 'o/r', token: 't', label: 'jamais-present', fetchImpl: f })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'list-incomplete', 'plafond sans epuisement -> list-incomplete')
  assert.match(res.error, /Liste des étiquettes incomplète après 50 pages\. Aucune étiquette créée\./)
  assert.equal(posts, 0, 'recherche incomplete -> aucun POST (exigence #104)')
})

test("#104 : giteeLabels (diagnostic) trouve un label en page 6 + truncated au plafond", async () => {
  const { giteeLabels, giteeHasLabel } = giteeModule
  const found = await giteeLabels({ repo: 'o/r', token: 't', fetchImpl: mkLabelFetch('ack-label-104', 6, 0) })
  assert.equal(found.ok, true)
  assert.equal(found.truncated, false, 'epuisement confirme -> truncated false')
  assert.equal(giteeHasLabel(found.data, 'ack-label-104'), true, 'label de la page 6 present dans le listing')
  const cap = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ name: 'c-' + i }))) })
  const resCap = await giteeLabels({ repo: 'o/r', token: 't', fetchImpl: cap })
  assert.equal(resCap.truncated, true, 'plafond atteint sans epuisement -> truncated true')
})
