// Tests unitaires de la couche d’adaptation GitLab : pas de réseau, tout passe par un faux fetch.
//
// Pourquoi : les entrées GitLab et GitHub ont des formes différentes (author n’est pas user, description
// n’est pas body, iid n’est pas number, les commentaires passent par notes mélangés aux notes système,
// authentification PRIVATE-TOKEN, pagination x-next-page). Si la normalisation est fausse, la logique
// aval de filtrage/réveil tombe en panne en silence — ce sont exactement les bugs « les données sont là
// mais jamais de réveil ».
//
// Les fixtures proviennent des réponses réelles de l’API publique gitlab.com du 2026-12-07 + les exemples
// de la doc officielle doc/api/notes (issue #7).
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  GITLAB_API, gitlabProjectId, normalizeGitlabState, normalizeGitlabItem, normalizeGitlabList,
  listGitlabItems, fetchGitlabLastComment, fetchGitlabItemComments, addGitlabComment, addGitlabLabel,
  gitlabWhoami, gitlabRepo, getGitlabItem, mapGitlabRepoAccess,
  DEFAULT_ACK_LABEL_GITLAB, isValidGitlabLabel, suggestGitlabLabel, ensureGitlabLabel, gitlabHasLabel, gitlabLabels,
  listGitlabMrPs, fetchGitlabMrComments, fetchGitlabMrApprovals, fetchGitlabMrPipeline,
  gitlabApproverKeys, pickNewApprovals, gitlabApproverFp,
} from '../lib/gitlab.js'

// Forme réelle (gitlab-com/www-gitlab-com issue 35366, mesurée le 2026-12-07)
const gitlabIssue = (over = {}) => ({
  id: 177956629, iid: 35366, project_id: 5,
  title: 'Add GitLab connector', description: 'Contenu du ticket',
  state: 'opened',
  created_at: '2025-12-01T14:53:17.410Z', updated_at: '2026-12-07T19:48:32.616Z',
  labels: ['automation:ml', 'type::maintenance'],
  assignees: [{ id: 11758441, username: 'dbiryukov', name: 'Dmytro Biryukov' }],
  author: { id: 11758441, username: 'dbiryukov', name: 'Dmytro Biryukov', state: 'active' },
  user_notes_count: 64,
  web_url: 'https://gitlab.com/gitlab-com/www-gitlab-com/-/work_items/35366',
  ...over,
})

// Forme réelle (exemple doc/api/notes : body / author.username / system / created_at)
const gitlabNote = (over = {}) => ({
  id: 305, body: 'Text of the comment',
  author: { id: 1, username: 'pipin', name: 'Pip', state: 'active' },
  created_at: '2013-10-02T09:56:03Z', updated_at: '2013-10-02T09:56:03Z',
  system: false, noteable_id: 121, noteable_type: 'Issue', project_id: 5, noteable_iid: 121,
  ...over,
})

const okRes = (data, headers = {}) => ({ ok: true, status: 200, text: async () => JSON.stringify(data), headers })
const errRes = (status, body = 'boom') => ({ ok: false, status, text: async () => body })
const created201 = () => ({ ok: true, status: 201, text: async () => '{}' })

test('Normalisation de l’état GitLab : opened compte comme ouvert, closed/merged/locked comme fermé ; les mauvaises entrées ne lancent pas', () => {
  assert.equal(normalizeGitlabState('opened'), 'open')
  assert.equal(normalizeGitlabState('closed'), 'closed')
  assert.equal(normalizeGitlabState('merged'), 'closed', 'Une MR merged compte aussi comme fermée (critère réservé à #9)')
  assert.equal(normalizeGitlabState('locked'), 'closed')
  // En sens inverse : les mauvaises entrées ne lancent pas, repli sur open
  assert.equal(normalizeGitlabState(undefined), 'open')
  assert.equal(normalizeGitlabState(''), 'open')
  assert.equal(normalizeGitlabState('whatever'), 'open')
})

test('Une issue GitLab est normalisée dans la forme que lisent les consommateurs aval (fixture réelle : author/description/iid/labels à portée)', () => {
  const issue = normalizeGitlabItem(gitlabIssue())
  assert.equal(issue.number, '35366', 'iid est le numéro visible par les humains, uniformisé en chaîne')
  assert.equal(issue.title, 'Add GitLab connector')
  assert.equal(issue.body, 'Contenu du ticket', 'description → body (GitLab n’a pas de champ body)')
  assert.equal(issue.state, 'open')
  assert.equal(issue.state_reason, null, 'GitLab n’a pas de state_reason')
  assert.equal(issue.user.login, 'dbiryukov', 'author.username → user.login (GitLab n’a pas de champ user)')
  assert.deepEqual(issue.labels.map((l) => l.name), ['automation:ml', 'type::maintenance'], 'Les labels à portée sont conservés tels quels')
  assert.deepEqual(issue.assignees, [{ login: 'dbiryukov' }], 'Les objets utilisateur assignees[] → [{login}]')
  assert.equal(issue.comments, 64, 'user_notes_count → comments')
  assert.equal(issue.html_url, 'https://gitlab.com/gitlab-com/www-gitlab-com/-/work_items/35366', 'web_url → html_url')
  assert.equal(issue.updated_at, '2026-12-07T19:48:32.616Z')
})

test('Cas inverse de la normalisation : author/iid/labels manquants ne lancent pas, le numéro retombe sur id, l’entrée vide est sûre', () => {
  const bare = normalizeGitlabItem({ id: 99, title: 't', state: 'closed' })
  assert.equal(bare.number, '99', 'Retombée sur id quand iid manque')
  assert.equal(bare.user.login, '?')
  assert.deepEqual(bare.labels, [])
  assert.deepEqual(bare.assignees, [])
  assert.equal(bare.body, '')
  assert.equal(bare.state, 'closed')
  assert.equal(bare.comments, undefined, 'Aucun champ inventé quand user_notes_count manque')
  const empty = normalizeGitlabItem(null)
  assert.equal(empty.number, '')
  assert.equal(empty.state, 'open')
})

test('La liste d’issues est triée par updated_at décroissant ; les entrées non tableaux ne lancent pas', () => {
  const list = normalizeGitlabList([
    gitlabIssue({ iid: 1, updated_at: '2026-12-01T00:00:00Z' }),
    gitlabIssue({ iid: 2, updated_at: '2026-12-03T00:00:00Z' }),
    gitlabIssue({ iid: 3, updated_at: '2026-12-02T00:00:00Z' }),
  ])
  assert.equal(list.length, 3)
  assert.deepEqual(list.map((i) => i.number), ['2', '3', '1'], 'Le plus récemment mis à jour passe en premier')
  assert.deepEqual(normalizeGitlabList(null), [], 'Entrée non tableau → liste vide, pas de TypeError')
  assert.deepEqual(normalizeGitlabList('nope'), [])
})

test('Récupération de liste : forme de l’URL (state=all, order_by=updated_at, per_page, page) et en-tête private-token', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url, init })
    return okRes([])
  }
  const out = await listGitlabItems({ repo: 'gitlab-com/www-gitlab-com', token: 'glpat-x', perPage: 30, fetchImpl })
  assert.equal(out.ok, true)
  assert.equal(seen.length, 1)
  assert.ok(seen[0].url.startsWith(GITLAB_API + '/projects/gitlab-com%2Fwww-gitlab-com/issues?'), 'La forme de l’URL doit être correcte : ' + seen[0].url)
  assert.ok(seen[0].url.includes('state=all'), 'state=all : les ouvertes et les fermées doivent toutes deux être incluses')
  assert.ok(seen[0].url.includes('order_by=updated_at&sort=desc'))
  assert.ok(seen[0].url.includes('per_page=30'))
  assert.ok(seen[0].url.includes('page=1'))
  assert.equal(seen[0].init.headers['private-token'], 'glpat-x', 'L’en-tête d’authentification GitLab est private-token')
  assert.equal(seen[0].init.headers.authorization, undefined, 'Ne pas utiliser les en-têtes d’authentification de GitHub/Gitee')
  // Les chemins de sous-groupe doivent aussi être URL-encodés
  const seen2 = []
  await listGitlabItems({ repo: 'group/sub/proj', fetchImpl: async (url) => { seen2.push(url); return okRes([]) } })
  assert.ok(seen2[0].includes('/projects/group%2Fsub%2Fproj/issues?'), 'Chemin de sous-groupe URL-encodé : ' + seen2[0])
})

test('Récupération de liste : pagination par l’en-tête x-next-page, jusqu’à épuisement', async () => {
  const pages = []
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    pages.push(page)
    if (page === 1) return okRes([gitlabIssue({ iid: 1 })], { 'x-next-page': '2', 'x-page': '1', 'x-per-page': '1', 'x-total': '2', 'x-total-pages': '2' })
    if (page === 2) return okRes([gitlabIssue({ iid: 2 })], { 'x-next-page': '', 'x-page': '2' })
    return okRes([])
  }
  const out = await listGitlabItems({ repo: 'o/r', perPage: 1, fetchImpl })
  assert.deepEqual(pages, [1, 2], 'Tant qu’il y a un x-next-page, on continue de paginer')
  assert.equal(out.items.length, 2)
  assert.equal(out.truncated, false, 'Une pagination épuisée n’est pas une troncature')
})

test('Récupération de liste : échec de la page 1 → échec global avec le code de statut ; échec de la page 2 → truncated signalé honnêtement (G3)', async () => {
  const out1 = await listGitlabItems({ repo: 'o/r', fetchImpl: async () => errRes(401, '{"message":"401 Unauthorized"}') })
  assert.equal(out1.ok, false)
  assert.equal(out1.status, 401)

  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) return okRes([gitlabIssue({ iid: 1 })], { 'x-next-page': '2' })
    return errRes(500)
  }
  const out2 = await listGitlabItems({ repo: 'o/r', perPage: 1, fetchImpl })
  assert.equal(out2.ok, true, 'Page 1 réussie : la partie récupérée est renvoyée')
  assert.equal(out2.items.length, 1)
  assert.equal(out2.truncated, true, 'Page 2 en échec : données incomplètes, impossible de les faire avancer comme curseur complet')
})

test('Récupération de liste : plafond de 10 pages → truncated (une page suivante existe encore au plafond)', async () => {
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes([gitlabIssue({ iid: page })], { 'x-next-page': String(page + 1) })
  }
  const out = await listGitlabItems({ repo: 'o/r', perPage: 1, fetchImpl })
  assert.equal(out.items.length, 10, '10 pages de pagination au maximum')
  assert.equal(out.truncated, true, 'Page suivante encore présente au plafond → truncated signalé, troncature silencieuse interdite')
})

test('Dernier commentaire : sort=desc prend le premier commentaire humain (system notes sautées) ; détection self ; l’URL porte activity_filter et desc explicite (#32)', async () => {
  // #32 : demande sort=desc (le plus récent d’abord), prend directement la première note non système.
  // Les fixtures sont classées dans l’ordre renvoyé par le serveur en desc : la plus récente (id 4) en premier.
  const notes = [
    gitlabNote({ id: 4, system: false, body: 'last', author: { username: 'bob' }, created_at: '2026-12-04T00:00:00Z' }),
    gitlabNote({ id: 3, system: true, body: 'closed', created_at: '2026-12-03T00:00:00Z' }),
    gitlabNote({ id: 2, system: false, body: 'first', author: { username: 'alice' }, created_at: '2026-12-02T00:00:00Z' }),
    gitlabNote({ id: 1, system: true, body: 'assigned to @x', created_at: '2026-12-01T00:00:00Z' }),
  ]
  const seen = []
  const fetchImpl = async (url) => { seen.push(url); return okRes(notes) }
  const last = await fetchGitlabLastComment({ repo: 'o/r', item: { number: '35366' }, selfLogin: 'bob', fetchImpl })
  assert.equal(last.login, 'bob', 'Les system notes ne comptent pas comme commentaires ; en desc, la première note humaine est la plus récente')
  assert.equal(last.at, '2026-12-04T00:00:00Z')
  assert.equal(last.self, true)
  const other = await fetchGitlabLastComment({ repo: 'o/r', item: { number: '35366' }, selfLogin: 'alice', fetchImpl })
  assert.equal(other.self, false, 'Le dernier commentaire est de bob, alice n’est pas self')
  assert.ok(seen[0].includes('/projects/o%2Fr/issues/35366/notes?'), seen[0])
  assert.ok(seen[0].includes('activity_filter=only_comments'), 'Ne demande que les commentaires humains')
  assert.ok(seen[0].includes('sort=desc&order_by=created_at'), 'Le commentaire le plus récent se trouve en page 1 de desc (#32)')
})

test('Dernier commentaire : withStatus distingue « échec de la requête » et « aucun commentaire » (sécurité du curseur)', async () => {
  const failed = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => errRes(401) })
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 401, 'Un échec ne doit jamais être compté comme « aucun nouveau commentaire » pour faire avancer le curseur')

  const empty = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => okRes([]) })
  assert.equal(empty.ok, true)
  assert.equal(empty.comment, null, 'Liste vide → comment: null')

  const onlySystem = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => okRes([gitlabNote({ system: true })]) })
  assert.equal(onlySystem.ok, true)
  assert.equal(onlySystem.comment, null, 'Seules des notes système → considéré comme personne n’a commenté')

  const noNumber = await fetchGitlabLastComment({ repo: 'o/r', item: {}, withStatus: true, fetchImpl: async () => okRes([]) })
  assert.equal(noNumber.ok, false, 'Numéro manquant → erreur')
})

// ---------------------------------------------------------------------------
// #32 : fils longs — sort=desc en page 1 d'abord, descente bornée uniquement
// si la page est intégralement système. Cas sonde du tri : 501 notes.
// ---------------------------------------------------------------------------

const systemNote = (id) => gitlabNote({ id, system: true, body: 'system ' + id, author: { username: 'bot' }, created_at: '2026-12-01T00:00:00Z' })
const humanNote = (id) => gitlabNote({ id, system: false, body: 'note ' + id, author: { username: 'user' + id }, created_at: '2026-12-02T00:00:00Z' })

test('#32 régression : 501 notes — la note 501 (latest) revient dans les DEUX modes avec truncated:false et UNE requête', async () => {
  // desc : la plus récente d'abord. La page 1 (100 entrées) contient déjà la note 501.
  const notes = []
  for (let id = 501; id >= 1; id -= 1) notes.push(humanNote(id))
  let requests = 0
  const fetchImpl = async (url) => {
    requests += 1
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes(notes.slice((page - 1) * 100, page * 100))
  }
  const plain = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, fetchImpl })
  assert.equal(requests, 1, 'desc : une requête suffit (l’ancien parcours asc coûtait 5-6)')
  assert.equal(plain.login, 'user501', 'la note 501 (latest) doit revenir')
  assert.equal(plain.self, false)

  requests = 0
  const strict = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl })
  assert.equal(requests, 1, 'withStatus : toujours une seule requête')
  assert.equal(strict.ok, true)
  assert.equal(strict.comment.login, 'user501', 'note 501 aussi en mode strict (bug précédent : truncated:true → écartée)')
  assert.equal(strict.truncated, false, 'latest trouvée → pas de troncature')
})

test('#32 régression : exactement 1000 notes — la plus récente humaine → toujours UNE requête, truncated:false', async () => {
  const notes = []
  for (let id = 1000; id >= 1; id -= 1) notes.push(humanNote(id))
  let requests = 0
  const fetchImpl = async (url) => {
    requests += 1
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes(notes.slice((page - 1) * 100, page * 100))
  }
  const strict = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl })
  assert.equal(strict.ok, true)
  assert.equal(strict.comment.login, 'user1000')
  assert.equal(strict.truncated, false)
  assert.equal(requests, 1)
})

test('#32 régression : notes système seules → comment:null ; plafond atteint → truncated:true honnête', async () => {
  // ① Quelques notes système (page épuisée) → personne n'a commenté, pas de troncature.
  const few = [systemNote(1), systemNote(2), systemNote(3)]
  const fewRes = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => okRes(few) })
  assert.equal(fewRes.ok, true)
  assert.equal(fewRes.comment, null, 'notes système seules → comment:null')
  assert.equal(fewRes.truncated, false)

  // ② Pages système pleines avec x-next-page jusqu'au plafond borné → truncated:true
  //    (signalement honnête : l'appelant ne doit pas avancer le curseur).
  let requests = 0
  const fetchImpl = async (url) => {
    requests += 1
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes(Array.from({ length: 100 }, (_, i) => systemNote((page - 1) * 100 + i + 1)), { 'x-next-page': String(page + 1) })
  }
  const many = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl })
  assert.equal(many.ok, true)
  assert.equal(many.comment, null)
  assert.equal(many.truncated, true, 'plafond atteint sans commentaire humain → truncated signalé honnêtement')
  assert.equal(requests, 5, 'plafond borné : 5 pages au maximum')
})

test('#32 : page intégralement système → on descend et le commentaire humain profond est trouvé (borné)', async () => {
  let requests = 0
  const fetchImpl = async (url) => {
    requests += 1
    const page = Number(new URL(url).searchParams.get('page'))
    if (page < 3) return okRes(Array.from({ length: 100 }, (_, i) => systemNote((page - 1) * 100 + i + 1)), { 'x-next-page': String(page + 1) })
    // Page 3 : 99 système puis une humaine (id 201) — plus de page suivante.
    const notes = Array.from({ length: 99 }, (_, i) => systemNote(200 + i))
    notes.push(humanNote(201))
    return okRes(notes, { 'x-next-page': '' })
  }
  const res = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.comment.login, 'user201', 'commentaire humain page 3 : trouvé en descendant')
  assert.equal(res.truncated, false, 'trouvé → pas de troncature')
  assert.equal(requests, 3, 'ne descend que les pages intégralement système')
})

test('#32 régression : erreur réseau → withStatus {ok:false} / mode simple null (pas de throw)', async () => {
  const failed = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, withStatus: true, fetchImpl: async () => errRes(500, 'boom') })
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 500, 'échec ≠ « pas de commentaire » (sémantique withStatus conservée)')
  const plain = await fetchGitlabLastComment({ repo: 'o/r', item: { number: 1 }, fetchImpl: async () => errRes(500, 'boom') })
  assert.equal(plain, null, 'mode simple : erreur → null (calibre inchangé)')
})

test('#32 garde : fetchGitlabMrComments (collecte tout) >1000 notes → truncated honnête', async () => {
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    return okRes(Array.from({ length: 100 }, (_, i) => ({ id: (page - 1) * 100 + i + 1, body: 'n', author: { username: 'u' }, created_at: '2026-12-01T00:00:00Z', system: false })))
  }
  const res = await fetchGitlabMrComments({ repo: 'o/r', number: 7, fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.comments.length, 1000, 'plafond 10 pages × 100 conservé pour la collecte complète')
  assert.equal(res.truncated, true, '>1000 notes : plafond atteint → truncated honnête')
})

test('Liste de commentaires : forme interne {id, body, user.login, created_at}, les system sont filtrés', async () => {
  const notes = [
    gitlabNote({ id: 11, system: false, body: 'hello', author: { username: 'alice' }, created_at: '2026-12-01T00:00:00Z' }),
    gitlabNote({ id: 12, system: true, body: 'moved' }),
  ]
  const out = await fetchGitlabItemComments({ repo: 'o/r', number: '35366', fetchImpl: async () => okRes(notes) })
  assert.equal(out.ok, true)
  assert.equal(out.comments.length, 1, 'Les notes système sont filtrées')
  assert.deepEqual(out.comments[0], { id: 11, body: 'hello', user: { login: 'alice' }, created_at: '2026-12-01T00:00:00Z' })
  const noNumber = await fetchGitlabItemComments({ repo: 'o/r', number: '', fetchImpl: async () => okRes([]) })
  assert.equal(noNumber.ok, false)
})

test('Écrire un commentaire : POST /issues/:iid/notes, paramètre body ; le token va dans l’en-tête private-token, sans token l’en-tête n’est pas envoyé', async () => {
  let captured = null
  const res = await addGitlabComment({ repo: 'o/r', token: 'glpat-x', number: '35366', body: 'Traité', fetchImpl: async (url, init) => { captured = { url, init }; return created201() } })
  assert.equal(res.ok, true)
  assert.ok(captured.url.endsWith('/projects/o%2Fr/issues/35366/notes'), captured.url)
  assert.equal(captured.init.method, 'POST')
  assert.deepEqual(JSON.parse(captured.init.body), { body: 'Traité' })
  assert.equal(captured.init.headers['private-token'], 'glpat-x')
  let captured2 = null
  await addGitlabComment({ repo: 'o/r', number: 1, body: 'x', fetchImpl: async (url, init) => { captured2 = init; return created201() } })
  assert.equal(captured2.headers['private-token'], undefined, 'Sans token, l’en-tête d’authentification n’est pas envoyé')
})

test('Poser un label : PUT /issues/:iid, body { add_labels: name } (ajout incrémental ; la clé labels n’est jamais envoyée — c’est un remplacement total) (#26)', async () => {
  let captured = null
  const res = await addGitlabLabel({ repo: 'o/r', token: 't', number: 7, label: '  SuperAgent:traité  ', fetchImpl: async (url, init) => { captured = { url, init }; return created201() } })
  assert.equal(res.ok, true)
  // #26 : GitLab n’a pas de route POST .../issues/:iid/labels (404) — la route incrémentale documentée est
  // PUT /projects/:id/issues/:issue_iid + add_labels. Le chemin n’a pas de suffixe /labels.
  assert.ok(captured.url.endsWith('/projects/o%2Fr/issues/7'), 'Le chemin PUT s’arrête à l’issue (sans /labels) : ' + captured.url)
  assert.equal(captured.init.method, 'PUT')
  const body = JSON.parse(captured.init.body)
  assert.deepEqual(body, { add_labels: 'SuperAgent:traité' }, 'add_labels = chaîne, nom de label trimé')
  assert.equal('labels' in body, false, 'La clé labels est un remplacement total en PUT : elle efface les labels existants, interdite')
  // Erreurs API (403/404) → {ok:false} structuré, pas de throw
  const forbidden = await addGitlabLabel({ repo: 'o/r', number: 7, label: 'x', fetchImpl: async () => errRes(403, '403 Forbidden') })
  assert.equal(forbidden.ok, false)
  assert.equal(forbidden.status, 403)
  const notFound = await addGitlabLabel({ repo: 'o/r', number: 7, label: 'x', fetchImpl: async () => errRes(404) })
  assert.equal(notFound.ok, false)
  assert.equal(notFound.status, 404)
  const empty = await addGitlabLabel({ repo: 'o/r', number: 7, label: '   ', fetchImpl: async () => created201() })
  assert.equal(empty.ok, false, 'Nom de label vide → erreur, aucune requête émise')
})

test('whoami / repo / issue unique : URL et normalisation', async () => {
  const urls = []
  const f = async (url) => { urls.push(url); return okRes({ id: 1, username: 'me' }) }
  await gitlabWhoami({ token: 't', fetchImpl: f })
  assert.ok(urls[0].endsWith('/user'), urls[0])
  await gitlabRepo({ repo: 'o/r', fetchImpl: f })
  assert.ok(urls[1].endsWith('/projects/o%2Fr'), urls[1])
  const single = await getGitlabItem({ repo: 'o/r', number: '35366', fetchImpl: async () => okRes(gitlabIssue()) })
  assert.equal(single.ok, true)
  assert.equal(single.item.number, '35366')
  assert.equal(single.item.user.login, 'dbiryukov')
  const missing = await getGitlabItem({ repo: 'o/r', number: '', fetchImpl: async () => okRes({}) })
  assert.equal(missing.ok, false)
})

test('Mapping repoAccess : visibility/forked/archived/issues_enabled + access_level>=30 pour écrire ; sans permissions → push=null (cas inverse G7)', () => {
  const rw = mapGitlabRepoAccess('o/r', { visibility: 'private', issues_enabled: true })
  assert.equal(rw.private, true)
  assert.equal(rw.push, null, 'Pas de champ permissions → inconnu, interdit de deviner false (lecture seule)')

  const dev = mapGitlabRepoAccess('o/r', { visibility: 'public', permissions: { project_access: { access_level: 30 } } })
  assert.equal(dev.push, true, 'Developer (30) peut pousser')
  assert.equal(dev.private, false)

  const reporter = mapGitlabRepoAccess('o/r', { permissions: { project_access: { access_level: 20 }, group_access: { access_level: 10 } } })
  assert.equal(reporter.push, false, 'Reporter (20) ne peut pas pousser')

  const maintainer = mapGitlabRepoAccess('o/r', { permissions: { project_access: { access_level: 20 }, group_access: { access_level: 40 } } })
  assert.equal(maintainer.push, true, 'Un Maintainer (40) du groupe peut aussi écrire (le plus élevé de project/group)')

  const forked = mapGitlabRepoAccess('o/r', { forked_from_project: { path_with_namespace: 'up/stream' }, archived: true, issues_enabled: false })
  assert.equal(forked.fork, true)
  assert.equal(forked.parent, 'up/stream')
  assert.equal(forked.archived, true, 'GitLab a le champ archived (Gitee non)')
  assert.equal(forked.hasIssues, false)
  assert.equal(forked.disabled, false, 'GitLab n’a pas de champ disabled : rester à false sans deviner')
})

test('ensureGitlabLabel : déjà existant → pas de POST ; échec de liste → jamais de POST aveugle (G6) ; création normale → POST {name,color}', async () => {
  const posts1 = []
  const f1 = async (url, init) => {
    if (init && init.method === 'POST') posts1.push(url)
    return okRes([{ name: 'SuperAgent:traité', color: '#ededed' }])
  }
  const r1 = await ensureGitlabLabel({ repo: 'o/r', label: 'SuperAgent:traité', fetchImpl: f1 })
  assert.equal(r1.ok, true)
  assert.equal(r1.created, false)
  assert.equal(r1.reason, 'already-exists')
  assert.equal(posts1.length, 0, 'Déjà existant : plus de POST')

  const posts2 = []
  const f2 = async (url, init) => {
    if (init && init.method === 'POST') posts2.push(url)
    return errRes(401)
  }
  const r2 = await ensureGitlabLabel({ repo: 'o/r', label: 'SuperAgent:traité', fetchImpl: f2 })
  assert.equal(r2.ok, false)
  assert.equal(r2.reason, 'list-failed', 'Labels existants introuvables : signalé honnêtement, aucun POST aveugle')
  assert.equal(posts2.length, 0, 'G6 : quand la liste échoue, jamais de POST aveugle (équivaudrait à créer des labels en double dans le dépôt d’autrui)')

  const seen3 = []
  const f3 = async (url, init) => {
    seen3.push({ url, init })
    if (init && init.method === 'POST') return created201()
    return okRes([{ name: 'other', color: '#ffffff' }])
  }
  const r3 = await ensureGitlabLabel({ repo: 'o/r', label: 'SuperAgent:traité', fetchImpl: f3 })
  assert.equal(r3.ok, true)
  assert.equal(r3.created, true)
  const post = seen3.find((s) => s.init && s.init.method === 'POST')
  assert.ok(post, 'Un POST est attendu')
  assert.ok(post.url.endsWith('/projects/o%2Fr/labels'), post.url)
  assert.deepEqual(JSON.parse(post.init.body), { name: 'SuperAgent:traité', color: '#ededed' }, 'GitLab exige color en hexadécimal avec #')

  const r4 = await ensureGitlabLabel({ repo: 'o/r', label: '   ', fetchImpl: async () => okRes([]) })
  assert.equal(r4.ok, false)
  assert.equal(r4.error, 'Indiquez le nom de l’étiquette.', 'Label uniquement composé d’espaces → label manquant (même critère que Gitee, avant la branche invalid-name)')

  const r5 = await ensureGitlabLabel({ repo: 'o/r', label: 'bad\u0001name', fetchImpl: async () => okRes([]) })
  assert.equal(r5.ok, false)
  assert.equal(r5.reason, 'invalid-name', 'Non vide mais contenant des caractères de contrôle → invalid-name')
  assert.equal(r5.suggestion, DEFAULT_ACK_LABEL_GITLAB)
})

// ---------------------------------------------------------------------------
// #37 : au-delà de la première page — pagination jusqu'à épuisement confirmé
// ---------------------------------------------------------------------------

const fillerLabels = (page) => Array.from({ length: 100 }, (_, i) => ({ name: 'label-' + page + '-' + i, color: '#ffffff' }))

test('#37 régression : label en page 6 — pagination jusqu’à épuisement confirmé → trouvé sans POST', async () => {
  const pages = []
  const posts = []
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') { posts.push(url); return created201() }
    const page = Number(new URL(url).searchParams.get('page'))
    pages.push(page)
    if (page < 6) return okRes(fillerLabels(page), { 'x-next-page': String(page + 1) })
    return okRes([{ name: 'SuperAgent:traité', color: '#ededed' }], { 'x-next-page': '' })
  }
  const res = await ensureGitlabLabel({ repo: 'o/r', label: 'SuperAgent:traité', fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.created, false)
  assert.equal(res.reason, 'already-exists', 'label page 6 : trouvé après pagination, sans POST aveugle (ancien plafond 5 pages → POST → 409 → create-failed)')
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6], 'paginate jusqu’à l’épuisement confirmé (x-next-page vide)')
  assert.equal(posts.length, 0)
})

test('#37 garde : 403 en cours de pagination → list-failed, jamais de POST aveugle', async () => {
  const posts = []
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') { posts.push(url); return created201() }
    const page = Number(new URL(url).searchParams.get('page'))
    if (page === 1) return okRes(fillerLabels(1), { 'x-next-page': '2' })
    return errRes(403, '403 Forbidden')
  }
  const res = await ensureGitlabLabel({ repo: 'o/r', label: 'SuperAgent:traité', fetchImpl })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'list-failed')
  assert.equal(res.status, 403)
  assert.equal(posts.length, 0, 'G6 : lecture impossible → jamais de POST aveugle')
})

test('#37 régression : 409 à la création → {ok:true, created:false, reason:already-exists} (idempotent, deux appels)', async () => {
  let posts = 0
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') { posts += 1; return errRes(409, '{"message":"Label already exists"}') }
    return okRes([], {})
  }
  const first = await ensureGitlabLabel({ repo: 'o/r', label: 'SuperAgent:traité', fetchImpl })
  assert.equal(first.ok, true, '409 = la label existe déjà (course entre GET et POST) : succès idempotent, pas create-failed')
  assert.equal(first.created, false)
  assert.equal(first.reason, 'already-exists')
  const second = await ensureGitlabLabel({ repo: 'o/r', label: 'SuperAgent:traité', fetchImpl })
  assert.equal(second.ok, true)
  assert.equal(second.reason, 'already-exists', 'second appel : même idempotence')
  assert.equal(posts, 2, 'un POST par appel, chacun mappé sur already-exists')
})

test('#37 régression : plafond de pagination sans épuisement confirmé → list-incomplete, pas de POST', async () => {
  let gets = 0
  const posts = []
  const fetchImpl = async (url, init) => {
    if (init && init.method === 'POST') { posts.push(url); return created201() }
    gets += 1
    return okRes(fillerLabels(gets), { 'x-next-page': String(gets + 1) })
  }
  const res = await ensureGitlabLabel({ repo: 'o/r', label: 'SuperAgent:traité', fetchImpl })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'list-incomplete', 'plafond atteint sans épuisement confirmé → signaler au lieu de POSTer aveuglement')
  assert.match(res.error, /Liste des étiquettes incomplète après 50 pages\. Aucune étiquette créée\./)
  assert.equal(posts.length, 0, 'jamais de POST aveugle quand la lecture est incomplète')
  assert.equal(gets, 50, 'plafond = 50 pages (5000 labels)')
})

test('#37 : gitlabLabels (diagnostic) pagine jusqu’à l’épuisement et expose la limite atteinte', async () => {
  // ① Pagination : label en page 3 → présent dans data, truncated:false
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    if (page < 3) return okRes(fillerLabels(page), { 'x-next-page': String(page + 1) })
    return okRes([{ name: 'SuperAgent:traité' }], { 'x-next-page': '' })
  }
  const res = await gitlabLabels({ repo: 'o/r', fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.data.length, 201, '3 pages : 100 + 100 + 1')
  assert.ok(gitlabHasLabel(res.data, 'SuperAgent:traité'), 'label page 3 : trouvé par le diagnostic (l’ancien code lisait 1 seule page)')
  assert.equal(res.truncated, false)

  // ② Plafond sans épuisement → truncated:true explicite (honnêteté du diagnostic)
  let gets = 0
  const endless = async () => { gets += 1; return okRes(fillerLabels(gets), { 'x-next-page': String(gets + 1) }) }
  const capped = await gitlabLabels({ repo: 'o/r', fetchImpl: endless })
  assert.equal(capped.ok, true)
  assert.equal(capped.truncated, true, 'limite atteinte → truncated exposé dans le résultat')
  assert.equal(gets, 50, 'même plafond borné que ensureGitlabLabel')

  // ③ Échec → {ok:false, status} structuré, forme inchangée
  const failed = await gitlabLabels({ repo: 'o/r', fetchImpl: async () => errRes(401) })
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 401)
})

test('Règles de nom de label : GitLab n’a pas de liste blanche à la Gitee — simple colon et espaces légaux (par contraste), vides/caractères de contrôle illégaux', () => {
  assert.equal(DEFAULT_ACK_LABEL_GITLAB, 'SuperAgent:traité', 'GitLab autorise le simple colon : le label par défaut est le même que GitHub (Gitee exige la variante avec trait d’union)')
  assert.equal(isValidGitlabLabel('SuperAgent:traité'), true)
  assert.equal(isValidGitlabLabel('trainee maintainer'), true, 'Les espaces sont légaux (exemple réel)')
  assert.equal(isValidGitlabLabel('automation:ml'), true, 'Les labels à simple colon sont légaux (exemple réel)')
  assert.equal(isValidGitlabLabel('  padded  '), true, 'Validation après trim')
  assert.equal(isValidGitlabLabel(''), false)
  assert.equal(isValidGitlabLabel('   '), false)
  assert.equal(isValidGitlabLabel('bad\u0001name'), false, 'Caractères de contrôle illégaux')
  assert.equal(isValidGitlabLabel(null), false)
  assert.equal(suggestGitlabLabel('  x  '), 'x', 'suggest se contente de trimer')
  assert.equal(suggestGitlabLabel(''), DEFAULT_ACK_LABEL_GITLAB)
})

test('gitlabHasLabel : comparaison littérale ; cible vide false ; non tableau false', () => {
  const list = [{ name: 'bug' }, { name: 'Type::Maintenance' }]
  assert.equal(gitlabHasLabel(list, 'bug'), true)
  assert.equal(gitlabHasLabel(list, 'Bug'), false, 'Les noms de label GitLab distinguent la casse, comparaison littérale')
  assert.equal(gitlabHasLabel(list, 'Type::Maintenance'), true, 'Les labels à portée se comparent dans leur ensemble')
  assert.equal(gitlabHasLabel(list, ''), false)
  assert.equal(gitlabHasLabel(null, 'bug'), false)
})

test('gitlabProjectId : chemin de namespace URL-encodé (sous-groupes inclus)', () => {
  assert.equal(gitlabProjectId('o/r'), 'o%2Fr')
  assert.equal(gitlabProjectId('group/sub/proj'), 'group%2Fsub%2Fproj')
  assert.equal(gitlabProjectId('  o/r  '), 'o%2Fr', 'Trim d’abord')
})

// ---------------------------------------------------------------------------
// Suivi des MR (issue #9) : listGitlabMrPs / fetchGitlabMrComments / fetchGitlabMrApprovals
// Les fixtures suivent les formes des exemples doc/api/merge_requests et doc/api/notes (vérifiées le 2026-12-08).
// ---------------------------------------------------------------------------

const gitlabMr = (over = {}) => ({
  id: 9001, iid: 7, project_id: 5,
  title: 'Add MR watch', state: 'opened',
  draft: false, work_in_progress: false,
  author: { id: 11, username: 'me', name: 'Me' },
  source_branch: 'feat/mr-watch', target_branch: 'main',
  sha: 'aaa1111',
  source_project: { id: 6, path_with_namespace: 'forker/demo' },
  target_project: { id: 5, path_with_namespace: 'acme/demo' },
  detailed_merge_status: 'can_be_merged',
  head_pipeline: { id: 77, status: 'failed', sha: 'aaa1111' },
  ...over,
})

const okFetch = (body) => async () => ({ ok: true, status: 200, headers: {}, text: async () => JSON.stringify(body) })

test('listGitlabMrPs : modèle MR → PR (champs de détection du fork, draft, statut pipeline/merge, headAuthor prudemment vide)', async () => {
  const requested = []
  const fetchImpl = async (url) => { requested.push(String(url)); return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([gitlabMr()]) } }
  const res = await listGitlabMrPs({ repo: 'acme/demo', token: 't', author: 'me', fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.prs.length, 1)
  const pr = res.prs[0]
  assert.equal(pr.number, 7)
  assert.equal(pr.title, 'Add MR watch')
  assert.equal(pr.draft, false)
  assert.equal(pr.headRepo, 'forker/demo', 'source_project → headRepo (≠ baseRepo → isForkPr)')
  assert.equal(pr.baseRepo, 'acme/demo')
  assert.equal(pr.headLogin, 'me')
  assert.equal(pr.headRef, 'feat/mr-watch')
  assert.equal(pr.headOid, 'aaa1111')
  assert.equal(pr.headAuthor, '', 'Canal commit prudemment fermé : la liste n’a pas d’auteur de commit')
  assert.equal(pr.mergeStatus, 'can_be_merged')
  assert.equal(pr.pipelineStatus, 'failed')
  // Forme de la requête : state=opened + filtre author + paramètres de pagination
  assert.match(requested[0], /merge_requests\?state=opened/)
  assert.match(requested[0], /author_username=me/)
  assert.match(requested[0], /per_page=100/)
})

test('listGitlabMrPs : l’ancien champ work_in_progress compte aussi comme draft ; échec de la page 1 → erreur structurée', async () => {
  const res = await listGitlabMrPs({ repo: 'acme/demo', fetchImpl: okFetch([gitlabMr({ draft: false, work_in_progress: true })]) })
  assert.equal(res.prs[0].draft, true, 'Les anciennes versions de GitLab utilisent work_in_progress')
  const bad = await listGitlabMrPs({ repo: 'acme/demo', fetchImpl: async () => ({ ok: false, status: 401, headers: {}, text: async () => '401 Unauthorized' }) })
  assert.equal(bad.ok, false)
  assert.equal(bad.status, 401)
})

test('fetchGitlabMrPipeline · #40 — détail → trois états distincts (connu / sans pipeline / inconnu)', async () => {
  // État connu : head_pipeline avec statut.
  const withPipeline = await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7,
    fetchImpl: okFetch({ iid: 7, head_pipeline: { id: 77, status: 'running' }, pipeline: null }),
  })
  assert.deepEqual(withPipeline, { ok: true, pipelineStatus: 'running', noPipeline: false })
  // Repli sur `pipeline` quand head_pipeline est null (forme ancienne).
  const legacy = await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7,
    fetchImpl: okFetch({ iid: 7, head_pipeline: null, pipeline: { id: 5, status: 'success' } }),
  })
  assert.deepEqual(legacy, { ok: true, pipelineStatus: 'success', noPipeline: false })
  // Détail obtenu, aucun pipeline (champs à null) → « sans pipeline » confirmé.
  const none = await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7,
    fetchImpl: okFetch({ iid: 7, head_pipeline: null, pipeline: null }),
  })
  assert.deepEqual(none, { ok: true, pipelineStatus: null, noPipeline: true })
  // Détail illisible (404) → « inconnu » (jamais confondu avec « sans pipeline »).
  const failed = await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7,
    fetchImpl: async () => ({ ok: false, status: 404, headers: {}, text: async () => '404 MR Not Found' }),
  })
  assert.deepEqual(failed, { ok: false, pipelineStatus: null, noPipeline: false })
  // Numéro invalide → inconnu, zéro appel au repos.
  let calls = 0
  const invalid = await fetchGitlabMrPipeline({ repo: 'acme/demo', number: 'x', fetchImpl: async () => { calls += 1; return okFetch({}) } })
  assert.equal(invalid.ok, false)
  assert.equal(calls, 0, 'numéro invalide → aucun appel')
  // Forme de l'URL : détail d'une MR (pas la liste).
  const seen = []
  await fetchGitlabMrPipeline({
    repo: 'acme/demo', number: 7, token: 'glpat-x',
    fetchImpl: async (url, init) => { seen.push({ url, init }); return okFetch({ iid: 7, head_pipeline: null, pipeline: null }) },
  })
  assert.ok(seen[0].url.includes('/projects/acme%2Fdemo/merge_requests/7'), 'URL détail : ' + seen[0].url)
  assert.equal(seen[0].init.headers['private-token'], 'glpat-x')
})

test('fetchGitlabMrComments : notes → forme du canal de commentaires PR (notes système filtrées, l’URL porte le chemin MR et only_comments)', async () => {
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(String(url))
    return { ok: true, status: 200, headers: {}, text: async () => JSON.stringify([
      { id: 101, body: 'Hello', author: { username: 'alice' }, created_at: '2026-12-08T00:00:00Z', system: false },
      { id: 102, body: 'assigned to @bob', author: { username: 'me' }, created_at: '2026-12-08T00:01:00Z', system: true },
    ]) }
  }
  const res = await fetchGitlabMrComments({ repo: 'acme/demo', number: 7, fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.comments.length, 1, 'Les notes système doivent être filtrées')
  assert.deepEqual(res.comments[0], { id: 101, author: 'alice', body: 'Hello', createdAt: '2026-12-08T00:00:00Z' })
  assert.match(requested[0], /merge_requests\/7\/notes/, 'Les commentaires MR passent par le chemin merge_requests (le chemin issues ne les donne pas)')
  assert.match(requested[0], /activity_filter=only_comments/)
  assert.match(requested[0], /sort=desc/, '#117 : latest first — les notes récentes doivent tomber en page 1')
})

test('fetchGitlabMrComments : number manquant → erreur et aucune requête émise', async () => {
  let called = 0
  const fetchImpl = async () => { called += 1; return { ok: true, status: 200, headers: {}, text: async () => '[]' } }
  const res = await fetchGitlabMrComments({ repo: 'acme/demo', fetchImpl })
  assert.equal(res.ok, false)
  assert.equal(called, 0)
})

test('fetchGitlabMrApprovals : approved_by → canal de revue (id synthétique = nombre, state, pas d’horodatage)', async () => {
  const res = await fetchGitlabMrApprovals({ repo: 'acme/demo', number: 7, fetchImpl: okFetch({ approved_by: [{ user: { username: 'bob' } }, { user: { username: 'carol' } }], approvals_required: 2, approvals_left: 0 }) })
  assert.equal(res.ok, true)
  assert.equal(res.approvals.length, 2)
  assert.deepEqual(res.approvals.map((a) => a.author), ['bob', 'carol'])
  assert.equal(res.approvals[0].id, 2, 'Id de curseur synthétique = nombre d’entrées approved_by')
  assert.equal(res.approvals[0].state, 'APPROVED')
  assert.equal(res.approvals[0].submittedAt, '', 'GitLab ne renvoie pas l’horodatage des approbations')
})

test('fetchGitlabMrApprovals : personne n’a approuvé → liste vide (légitime) ; 401 → erreur structurée', async () => {
  const empty = await fetchGitlabMrApprovals({ repo: 'acme/demo', number: 7, fetchImpl: okFetch({ approved_by: [] }) })
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.approvals, [])
  const bad = await fetchGitlabMrApprovals({ repo: 'acme/demo', number: 7, fetchImpl: async () => ({ ok: false, status: 401, headers: {}, text: async () => '401 Unauthorized' }) })
  assert.equal(bad.ok, false)
  assert.equal(bad.status, 401, 'L’endpoint approvals renvoie 401 en anonyme aussi (comme notes/labels)')
})

// ── #33 : détection des approbateurs par IDENTITÉ (et non par le nombre) ──────
// Le endpoint approvals ne renvoie ni id de revue ni horodatage : la fraîcheur se
// calcule sur l'ensemble des auteurs déjà vus (ligne obs), pas sur le count.

test('#33 : gitlabApproverKeys — clés AUTEUR normalisées, triées, dédupliquées (pas le nombre)', () => {
  const mk = (authors) => authors.map((author) => ({ id: authors.length, author, state: 'APPROVED', submittedAt: '', inlineCount: 0 }))
  assert.deepEqual(gitlabApproverKeys(mk(['bob', 'carol', 'bob', ''])), ['bob', 'carol'], 'doublons et auteur vide exclus, tri alphabétique')
  assert.deepEqual(gitlabApproverKeys(mk(['@BOB', 'bob'])), ['bob'], 'normalisation (casse, @) : un seul auteur')
  assert.deepEqual(gitlabApproverKeys([]), [])
  assert.deepEqual(gitlabApproverKeys(undefined), [])
  assert.deepEqual(gitlabApproverKeys(null), [])
})

test('#33 : pickNewApprovals — delta par identité : remplacement, ajout, retrait, répétition', () => {
  const mk = (authors) => authors.map((author) => ({ id: authors.length, author, state: 'APPROVED', submittedAt: '', inlineCount: 0 }))
  // Remplacement à nombre constant : alice → bob (même id synthétique = 1) → bob est nouveau.
  assert.deepEqual(pickNewApprovals(mk(['bob']), ['alice']).map((a) => a.author), ['bob'])
  // Ajout : seul le delta (bob), pas les déjà-vus (alice).
  assert.deepEqual(pickNewApprovals(mk(['alice', 'bob']), ['alice']).map((a) => a.author), ['bob'])
  // Retrait : plus personne de nouveau (politique conservée : pas d'événement de retrait).
  assert.deepEqual(pickNewApprovals(mk(['alice']), ['alice', 'bob']), [])
  // Répétition / second enregistrement du même auteur : rien de nouveau.
  assert.deepEqual(pickNewApprovals(mk(['alice', 'alice']), ['alice']), [])
  // Doublon d'un auteur jamais vu : une seule entrée (pas de doublon dans le réveil).
  assert.deepEqual(pickNewApprovals(mk(['alice', 'alice']), []).map((a) => a.author), ['alice'])
  // Normalisation : '@BOB' déjà vu sous 'bob' → rien de nouveau.
  assert.deepEqual(pickNewApprovals(mk(['@BOB']), ['bob']), [])
  // Entrées sans auteur identifiable : jamais « nouvelles ».
  assert.deepEqual(pickNewApprovals(mk(['']), []), [])
  // Ensembles vides / absents : tout le monde est nouveau.
  assert.deepEqual(pickNewApprovals(mk(['bob']), []).map((a) => a.author), ['bob'])
  assert.deepEqual(pickNewApprovals(mk(['bob']), undefined).map((a) => a.author), ['bob'])
})

test('#33 : gitlabApproverFp — empreinte courte stable de l\'ensemble d\'auteurs (4e segment du curseur)', () => {
  assert.equal(gitlabApproverFp([]), '', 'ensemble vide → pas de segment de curseur')
  assert.equal(gitlabApproverFp(undefined), '')
  assert.equal(gitlabApproverFp(['bob']), gitlabApproverFp(['bob']), 'stable pour un même ensemble')
  assert.notEqual(gitlabApproverFp(['bob']), gitlabApproverFp(['alice']), 'auteurs différents → empreintes différentes')
  assert.notEqual(gitlabApproverFp(['alice', 'bob']), gitlabApproverFp(['bob']), 'ensemble différent → empreinte différente')
  assert.equal(gitlabApproverFp(['bob', 'alice']), gitlabApproverFp(['alice', 'bob']), 'ordre et doublons insignifiants')
  assert.match(gitlabApproverFp(['bob']), /^[0-9a-f]{12}$/, 'empreinte : 12 hex (prête pour le segment « : »-séparé)')
})

// #117 : plus de 1000 notes — sort=desc met la plus récente en page 1. Auparavant asc
// + plafond 10 pages : la note déclencheuse (au-delà de la position 1000) n'était jamais
// lue, l'appelant voyait « unchanged » et la note était perdue.
test('#117 : >1000 notes en desc — la note la plus récente (1001) est lue en page 1', async () => {
  const TOTAL = 1001
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    // GitLab renvoie en desc : page 1 = les 100 plus récentes (1001..902), page 2 = 901..802…
    const start = TOTAL - (page - 1) * 100
    const ids = []
    for (let id = start; id > start - 100 && id >= 1; id -= 1) ids.push(id)
    return okRes(ids.map((id) => gitlabNote({ id, system: false, author: { username: 'u' + id } })))
  }
  const res = await fetchGitlabMrComments({ repo: 'o/r', number: 7, fetchImpl })
  assert.equal(res.ok, true)
  assert.ok(res.comments.some((c) => c.id === 1001), 'la note 1001 (latest) doit être lue (desc → page 1)')
  assert.equal(res.comments.length, 1000, 'plafond 10 pages × 100 conservé')
  assert.equal(res.truncated, true, '1001 notes > plafond 1000 → truncated honnête')
  // Détection (pickNewComments filtre par id, indépendant de l'ordre) : curseur à 1000 → seule 1001 est nouvelle.
  assert.deepEqual(res.comments.filter((c) => c.id > 1000).map((c) => c.id), [1001], 'seule la note 1001 est nouvelle (curseur 1000)')
})

test('#117 : erreur de page intermédiaire → ok:false (watermark non avancé, relecture au cycle suivant)', async () => {
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    if (page === 1) return okRes(Array.from({ length: 100 }, (_, i) => gitlabNote({ id: 1001 - i, system: false, author: { username: 'u' } })))
    return { ok: false, status: 503, headers: {}, text: async () => 'boom' }
  }
  const res = await fetchGitlabMrComments({ repo: 'o/r', number: 7, fetchImpl })
  assert.equal(res.ok, false, 'échec page 2 → ok:false : le caller saute la MR et relit (pas de perte silencieuse)')
})

test('GitLab · après le refus du compte, ne conserver que le délai annoncé par le quota', async () => {
  const reset = Math.ceil(Date.now() / 1000) + 243
  const reply = await gitlabWhoami({ token: 'exemple', fetchImpl: async () => new Response('{}', { status: 403,
    headers: { 'RateLimit-Remaining': '0', 'RateLimit-Reset': String(reset), 'Set-Cookie': 'prive=fictif' } }) })
  assert.equal(reply.status, 403)
  assert.ok(reply.retryAfter >= 242 && reply.retryAfter <= 244)
  assert.ok(!JSON.stringify(reply).includes('fictif'))
})

test('Aucun transport pour une commande rapide ou plusieurs étiquettes dans un acquittement GitLab', async () => {
  let calls = 0
  const opts = { repo: 'groupe/projet', number: 7, fetchImpl: async () => { calls++; return Response.json([]) } }
  for (const body of ['Merci\n/close', 'Merci\r  /label urgent', '   ', 'glpat-' + 'y'.repeat(30)]) {
    const response = await addGitlabComment({ ...opts, body })
    assert.equal(response.ok, false)
    assert.match(response.error, /commentaire GitLab/i)
  }
  for (const label of ['lu,urgent', 'glpat-' + 'y'.repeat(30)]) {
    for (const action of [ensureGitlabLabel, addGitlabLabel]) {
      const response = await action({ ...opts, label })
      assert.equal(response.ok, false)
      assert.match(response.error, /étiquette GitLab/i)
    }
  }
  assert.equal(calls, 0)
})
