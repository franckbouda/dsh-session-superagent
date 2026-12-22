// Tests unitaires de la classification des textes d’erreur Gitee / GitHub : uniquement la fonction pure classifyGhError, sans réseau.
//
// Pourquoi un fichier à part : les erreurs de Gitee **n’ont pas** le préfixe `HTTP <code>`, leur forme est tout autre que celle de GitHub,
// et classifyGhError était écrit d’après la forme GitHub — alors les 404 / 401 / 429 de Gitee
// tombaient tous dans other ; le client voyait « erreur non classée… » et ne songeait pas à une faute de frappe dans le nom du label.
//
// Réponses réelles (reproduction curl locale du 2026-11-05, rejouables telles quelles) :
//   $ curl -sS -o /dev/null -w 'HTTP %{http_code} | %{size_download} bytes | %{content_type}\n' \
//       https://gitee.com/MYCF711/workbuddy-pro/labels/__no_such__
//   HTTP 404 | 7187 bytes | text/html; charset=utf-8
//     <title>Page introuvable (404)</title>
//     <h3>Page introuvable !</h3>
//   $ curl -sS https://gitee.com/api/v5/repos/MYCF711/workbuddy-pro/labels/__no_such__
//   HTTP 404 | 27 bytes | {"message":"404 Not Found"}
//   Le même jour, un autre endpoint répondait {"message":"Not Found Project"} (31 bytes)
//   Jeton invalide :  HTTP 401 | {"message":"401 Unauthorized: Access token does not exist"}
//   Limitation :      HTTP 429 (ligne de statut seule, sans corps)
import assert from 'node:assert/strict'
import test from 'node:test'

import { classifyGhError, formatGhCall, parseGhInclude, paginateGhIssues } from '../lib/gh-format.js'
import { serverCopy } from '../lib/server-copy.js'

// Squelette de la vraie page 404 de Gitee (7187 octets à l’origine ; on ne garde ici que les lignes utiles à la classification, le reste étant CSS / JS / pied de page).
const GITEE_HTML_404 = [
  '<!DOCTYPE html>',
  '<html>',
  '',
  '<head>',
  '  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />',
  '  <title>Page introuvable (404)</title>',
  '</head>',
  '',
  '<body>',
  '  <div class="container error midCenter">',
  '    <div class="image-box"><img src="/static/errors/images/404.png"></div>',
  '    <h3>Page introuvable !</h3>',
  '    <p>Ressource absente ou inaccessible, <a href="/">cliquer ici</a> pour revenir à l’accueil</p>',
  '  </div>',
  '</body>',
  '</html>',
].join('\n')

/** Le « label / dépôt / numéro inexistant » de Gitee doit nommer les trois mots, sinon le client ne sait toujours pas quoi corriger. */
function assertGiteeNotFound(why, label) {
  assert.equal(why.kind, 'notfound', label + ' doit retomber sur notfound, obtenu ' + why.kind + ' (' + why.hint + ')')
  assert.match(why.hint, /Gitee/, label + ' : le hint doit nommer Gitee : ' + why.hint)
  for (const word of ['Étiquette', 'dépôt', 'numéro']) {
    assert.ok(why.hint.includes(word), label + ' : le hint doit mentionner « ' + word + ' » : ' + why.hint)
  }
  assert.ok(why.hint.includes('introuvable'), label + ' : le hint doit bien dire « inexistant » : ' + why.hint)
  assert.ok(why.short.length > 0, label + ' : description lisible manquante')
}

test('Page HTML 404 de Gitee : « label inexistant » doit retomber sur notfound, pas sur « non classé »', () => {
  // Avant correctif, ce cas était rouge : dans tout le HTML, il n’y avait ni `HTTP 404` ni `Not Found` (seulement « 404 » et « page inexistante »),
  // si bien que le repli de fin de fichier s’appliquait → kind: 'other' ; le client voyait « (erreur non classée…) ».
  const why = classifyGhError(GITEE_HTML_404)
  assertGiteeNotFound(why, 'Page HTML 404 de Gitee')
})

test('Corps JSON du 404 Gitee : Not Found Project doit aussi pointer vers label/dépôt/numéro', () => {
  const shapes = [
    '{"message":"Not Found Project"}',
    '{"message":"404 Not Found"}',
    // Il faut aussi reconnaître le cas où le vrai serveur met la ligne de statut, le nombre d’octets et le corps sur une seule ligne (sortie façon curl -w)
    'HTTP 404 | 31 bytes | {"message":"Not Found Project"}',
    'HTTP 404 | 27 bytes | {"message":"404 Not Found"}',
  ]
  for (const text of shapes) {
    const why = classifyGhError(text)
    assertGiteeNotFound(why, text)
  }
})

test('Gitee 401 : Access token does not exist doit être classé auth et pointer vers le jeton privé Gitee', () => {
  const shapes = [
    '{"message":"401 Unauthorized: Access token does not exist"}',
    'HTTP 401 | 65 bytes | {"message":"401 Unauthorized: Access token does not exist"}',
  ]
  for (const text of shapes) {
    const why = classifyGhError(text)
    assert.equal(why.kind, 'auth', text + ' doit être classé auth, obtenu ' + why.kind)
    assert.match(why.hint, /Gitee/, text + ' : le hint doit nommer Gitee : ' + why.hint)
    assert.ok(why.hint.includes('Jeton personnel'), text + ' : le hint doit pointer vers le « jeton privé Gitee » : ' + why.hint)
  }
})

test('Gitee 429 : la seule ligne de statut doit aussi retomber sur ratelimit (pas « non classé »)', () => {
  for (const text of ['HTTP 429', 'HTTP 429 | 0 bytes', '429 Too Many Requests']) {
    const why = classifyGhError(text)
    assert.equal(why.kind, 'ratelimit', text + ' doit retomber sur ratelimit, obtenu ' + why.kind)
    assert.ok(why.hint.length > 0, text + ' : étape suivante manquante')
    assert.match(why.hint, /Attendez/, text + ' : le hint doit dire au client d’« attendre » : ' + why.hint)
  }
})

// #148 : l'invitation standard de gh quand le profil n'a aucun compte (premier poll sur
// un profil de test sans connexion gh). Reproduction réelle 2026-12-11, gh 2.106.1 avec
// GH_CONFIG_DIR vide — les trois commandes (api / pr / issue) répondent :
//   To get started with GitHub CLI, please run:  gh auth login
//   Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.
// Avant correctif ce message tombait dans le repli « other » : le panneau affichait
// « Erreur non classée » au lieu de guider vers les identifiants.
test('#148 : l’invitation standard de gh sans compte est classée auth', () => {
  const standard = 'To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.'
  const why = classifyGhError(standard)
  assert.equal(why.kind, 'auth', 'l’invitation gh sans compte doit être classée auth, réel ' + why.kind)
  assert.ok(why.hint.includes('gh auth login'), 'l’indication doit pointer gh auth login · ' + why.hint)
  // L'explication française existe dans le catalogue serveur — sinon le panneau affiche du chinois.
  const fr = classifyGhError(standard, serverCopy('fr'))
  assert.equal(fr.kind, 'auth')
  assert.equal(fr.hint, why.hint, 'le français doit être proposé dès le premier diagnostic')
  assert.ok(!/\p{Script=Han}/u.test(fr.hint), 'l’indication française ne doit pas contenir de chinois · ' + fr.hint)
})

test('#148 : les erreurs réseau et quota gardent leurs catégories (la règle auth ne déborde pas)', () => {
  assert.equal(classifyGhError('EOF').kind, 'network')
  assert.equal(classifyGhError('dial tcp: lookup api.github.com: no such host').kind, 'network')
  assert.equal(classifyGhError('HTTP 429').kind, 'ratelimit')
  assert.equal(classifyGhError('429 Too Many Requests').kind, 'ratelimit')
  assert.equal(classifyGhError('HTTP 401: Bad credentials').kind, 'auth')
})

test('Les erreurs GitHub ne doivent pas être détournées par les règles Gitee (frontière de formulation)', () => {
  // 401 : le corps GitHub est Bad credentials, pas 401 Unauthorized
  const auth = classifyGhError('HTTP 401: Bad credentials')
  assert.equal(auth.kind, 'auth')
  assert.ok(auth.hint.includes('gh auth login'), 'Le 401 GitHub doit quand même pointer vers gh auth login : ' + auth.hint)

  // 404 : le corps GitHub est Not Found (pas de Project / pas de préfixe 404)
  for (const text of ['HTTP 404: Not Found', '{"message":"Not Found"}']) {
    const why = classifyGhError(text)
    assert.equal(why.kind, 'notfound', text + ' → ' + why.kind)
    assert.match(why.hint, /Vérifiez le chemin du dépôt et les droits du compte/)
    assert.ok(!why.hint.includes('Gitee'), 'Le 404 GitHub ne doit pas mentionner Gitee : ' + why.hint)
  }

  // Ces anciennes classifications ne changent pas du tout
  assert.equal(classifyGhError('gh: command not found').kind, 'nogh')
  assert.equal(classifyGhError('HTTP 403: API rate limit exceeded').kind, 'ratelimit')
  assert.equal(classifyGhError('HTTP 502 Bad Gateway').kind, 'gateway')
  assert.equal(classifyGhError('HTTP 304 Not Modified').kind, 'notmodified')
  assert.equal(classifyGhError('Repository has been moved').kind, 'moved')
  assert.equal(classifyGhError('Get "https://api.github.com/repos/a/b/issues?per_page=20": EOF').kind, 'network')
})

test('Le code Gitee 40001 produit un diagnostic d’authentification quelle que soit la langue du serveur', async () => {
  const { classifyGhError } = await import('../lib/gh-format.js')
  const externe = String.fromCodePoint(0x4e00)
  for (const code of [40001, '40001']) {
    const diagnosis = classifyGhError(JSON.stringify({ message: externe, code }))
    assert.equal(diagnosis.kind, 'auth')
    assert.match(diagnosis.hint, /Gitee/)
    assert.doesNotMatch(diagnosis.short, /\p{Script=Han}/u)
  }
  assert.notEqual(classifyGhError('{"code":400011}').kind, 'auth')
})

test('Le 403 de limitation de débit Gitee ne doit pas être jugé « identifiants invalides » (cela enverrait quelqu’un régénérer son token)', async () => {
  const { classifyGhError } = await import('../lib/gh-format.js')
  // Forme réelle en production : HTTP/1.1 403 + corps « 403 Forbidden (Rate Limit Exceeded) »
  assert.equal(classifyGhError('403 Forbidden (Rate Limit Exceeded)').kind, 'ratelimit')
  // Un 403 pur (sans corps) reste traité comme « pas la permission » (pas une limitation de débit)
  assert.equal(classifyGhError('HTTP 403 Forbidden').kind, 'permission')
})

test('Le critère « `gh` introuvable » ne doit pas être assez large pour voler le 404', async () => {
  const { classifyGhError } = await import('../lib/gh-format.js')
  // Avant, /not found.*gh/ classait ceci en nogh (installez la commande gh)
  assert.notEqual(classifyGhError('HTTP 404: Not Found for owner/ghost-repo').kind, 'nogh')
  // Le vrai « commande inexistante » doit toujours être reconnu
  assert.equal(classifyGhError('gh: command not found').kind, 'nogh')
})

// ── Issue #39 Bug 2 : le repli REST pour « le dernier commentaire » ─────────────────────────────
// L’ancienne écriture `comments?per_page=1&sort=created&direction=desc` + `.[0]` est fausse :
// l’endpoint issue comments de GitHub **ne supporte pas** `sort` / `direction` (ce sont des paramètres de la liste des issues) ;
// passés, ils sont silencieusement ignorés, et `per_page=1` renvoie donc toujours le plus **ancien** — le
// « dernier commentaire » du message de réveil restait bloqué au premier, et la session, croyant « l’autre n’a pas répondu », continuait d’acquitter.
//
// La bonne façon (lib/gh-format.js · lastCommentArgs) : `per_page=100` + `--paginate`, puis
// `--jq '.[-1] | {login: .user.login, at: .created_at}'`. Avec `--paginate`, `--jq` est exécuté **page par page**,
// le stdout fait une ligne par page ; l’analyse (parseLastComment) doit donc prendre le **dernier enregistrement
// valide en fin de ligne**, sinon au-delà de 100 commentaires on ne voit que le 100e.

test('latestIdFromJqLines : la sortie multi-lignes de --paginate prend la **dernière ligne** (pas la première)', async () => {
  const { latestIdFromJqLines } = await import('../lib/gh-format.js')
  // Page unique : une ligne
  assert.equal(latestIdFromJqLines('7300382428'), 7300382428)
  // Multi-pages : `--paginate` lance jq une fois par page ⇒ plusieurs lignes ; la dernière est la plus récente
  assert.equal(latestIdFromJqLines('111\n222\n333'), 333)
  assert.equal(latestIdFromJqLines('111\r\n222\r\n'), 222, 'Les CRLF doivent aussi être reconnus (gh embarque \\r sous Windows)')
  // Tableau vide : jq sort null ; idem pour une sortie vide — ni l’un ni l’autre ne doit devenir NaN ou 0
  assert.equal(latestIdFromJqLines('null'), null)
  assert.equal(latestIdFromJqLines(''), null)
  assert.equal(latestIdFromJqLines('   \n  '), null)
  // null en cours de route (page vide) : il faut quand même prendre l’id valide qui suit
  assert.equal(latestIdFromJqLines('null\n999'), 999)
})

test('id du dernier commentaire PR : ne plus dépendre de `direction=desc` (l’endpoint issues comments de GitHub l’ignore)', async () => {
  // Preuve (2026-12-02, iJetLi/dsh-providers-hub#191) :
  //   comments?per_page=100, dernier → Endericedragon 2026-12-02T08:45:15Z
  //   comments?per_page=1&sort=created&direction=desc, premier → iJetLi 2026-11-28T13:54:47Z
  // Autrement dit, « prendre le premier en ordre inverse » obtient en réalité le plus **ancien**, et renvoie le watermark des commentaires PR au plus ancien.
  // On pinne ici le mode implémentation : `per_page=100 --paginate --jq '.[-1].id'` prend le dernier de la dernière page.
  const { latestIdFromJqLines } = await import('../lib/gh-format.js')
  const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8'))
  const fn = src.slice(src.indexOf('async function fetchLatestPrCommentId'))
  const body = fn.slice(0, fn.indexOf('\n\nasync function fetchLastComments'))
  assert.ok(body.includes("'--paginate'"), 'Doit paginer, pas seulement regarder la première page')
  assert.ok(body.includes("'.[-1].id'"), 'Doit prendre le dernier de la dernière page')
  assert.ok(!body.includes('per_page=1&sort=created&direction=desc'), 'L’écriture « premier en ordre inverse » ne doit plus revenir')
  // Repli comportemental : en sortie multi-pages, la dernière ligne = la plus récente
  assert.equal(latestIdFromJqLines('100\n200\n300'), 300)
})

test('Repli REST pour le dernier commentaire : forme des paramètres verrouillée strictement (per_page=100 + --paginate + .[-1])', async () => {
  const mod = await import('../lib/gh-format.js')
  assert.equal(typeof mod.lastCommentArgs, 'function', 'Fonction pure lastCommentArgs manquante (Issue #39 Bug 2)')
  // Égalité stricte : URL, pagination, expression jq — pas un caractère de trop, pas un caractère en moins
  assert.deepEqual(mod.lastCommentArgs('owner/repo', 89), [
    'api',
    'repos/owner/repo/issues/89/comments?per_page=100',
    '--paginate',
    '--jq',
    '.[-1] | {login: .user.login, type: .user.type, at: .created_at, body: .body}',
  ])
  // La chaîne de requête n’autorise que per_page, et la valeur doit être 100 (plafond de l’endpoint)
  const search = mod.lastCommentArgs('owner/repo', 89)[1].split('?')[1] || ''
  const params = new URLSearchParams(search)
  assert.deepEqual([...params.keys()], ['per_page'], 'La chaîne de requête ne doit avoir que per_page : ' + search)
  assert.equal(params.get('per_page'), '100', 'Une page doit prendre les 100 entrées, sinon des commentaires seront manqués entre les pages')
})

test('Repli REST pour le dernier commentaire : verrouillage inverse des quatre anciennes écritures sort / direction / per_page=1 / .[0]', async () => {
  const mod = await import('../lib/gh-format.js')
  assert.equal(typeof mod.lastCommentArgs, 'function', 'Fonction pure lastCommentArgs manquante (Issue #39 Bug 2)')
  const args = mod.lastCommentArgs('owner/repo', 89)
  const joined = args.join(' ')
  // Chacune de ces quatre écritures, même seule, fait régresser le « dernier commentaire » (sort/direction ignorés, per_page=1 prend le plus ancien, .[0] prend le premier)
  assert.ok(!joined.includes('sort='), 'Ne plus porter sort= (l’endpoint comments ne le connaît pas) : ' + joined)
  assert.ok(!joined.includes('direction='), 'Ne plus porter direction= (l’endpoint comments ne le connaît pas) : ' + joined)
  assert.ok(!/[?&]per_page=1(?:&|$)/.test(joined), 'per_page=1 ne doit plus réapparaître (renvoie toujours le plus ancien) : ' + joined)
  assert.ok(!joined.includes('.[0]'), '.[0] ne doit plus revenir (prend le premier de la première page) : ' + joined)
  assert.ok(joined.includes('--paginate'), '--paginate est obligatoire, sinon au-delà de 100 entrées le dernier est invisible : ' + joined)
  assert.ok(joined.includes('.[-1]'), 'Doit employer .[-1] pour prendre le dernier de chaque page : ' + joined)
})

test('Repli REST pour le dernier commentaire : le stdout multi-pages prend le dernier enregistrement valide (avec CRLF / lignes vides / page vide null)', async () => {
  const mod = await import('../lib/gh-format.js')
  assert.equal(typeof mod.parseLastComment, 'function', 'Fonction pure parseLastComment manquante (Issue #39 Bug 2)')
  const page1 = '{"login":"first","at":"2026-11-09T02:19:11Z"}'
  const page2 = '{"login":"middle","at":"2026-11-09T03:00:00Z"}'
  const page3 = '{"login":"last","at":"2026-11-09T04:30:44Z"}'
  const last = { login: 'last', at: '2026-11-09T04:30:44Z', images: [] }
  // Trois pages (LF) : le dernier de la page 3 est le dernier de toute la discussion
  assert.deepEqual(mod.parseLastComment([page1, page2, page3].join('\n')), last)
  // Windows / le gh réel peut cracher des CRLF ; une différence de fin de ligne ne doit pas changer le résultat
  assert.deepEqual(mod.parseLastComment([page1, page2, page3].join('\r\n')), last)
  // Lignes vides, espaces de fin de ligne, saut de ligne final en trop : rien de tout cela ne doit compter comme un enregistrement
  assert.deepEqual(mod.parseLastComment([page1, '', page2, '  ', page3, '', ''].join('\r\n')), last)
  // Quand la dernière page de --paginate est vide, jq sort null : on la saute et on prend le dernier de la page précédente
  assert.deepEqual(mod.parseLastComment([page1, page2, page3, 'null', ''].join('\n')), last)
  // Page unique avec une seule ligne : renvoyée telle quelle
  assert.deepEqual(mod.parseLastComment(page3 + '\n'), last)
  // at manquant : login reste utilisable, at complété par une chaîne vide (le message n’affiche que la personne)
  assert.deepEqual(mod.parseLastComment('{"login":"helper"}'), { login: 'helper', at: '', images: [] })
})

test('Repli REST pour le dernier commentaire : les URL d’images du corps du commentaire doivent être remontrées (seule source des images des commentaires d’issue)', async () => {
  const mod = await import('../lib/gh-format.js')
  const body = 'Reproduction :\n<img width="1114" src="https://github.com/user-attachments/assets/4c5a7c7f-fe2b-4879-bd77-4f01b55e3de6" />\n'
    + 'Image complémentaire ![shot](https://private-user-images.githubusercontent.com/123/a.png?jwt=x)'
  const line = JSON.stringify({ login: 'reporter', at: '2026-11-26T10:00:00Z', body })
  const parsed = mod.parseLastComment(line + '\n')
  assert.equal(parsed.login, 'reporter')
  assert.deepEqual(parsed.images, [
    'https://github.com/user-attachments/assets/4c5a7c7f-fe2b-4879-bd77-4f01b55e3de6',
    'https://private-user-images.githubusercontent.com/123/a.png?jwt=x',
  ], 'Les deux écritures, img HTML et markdown, doivent être extraites, dans l’ordre d’apparition')
  // Sans body, ce doit être un tableau vide et pas undefined : l’appelant ne devrait pas écrire ?? [] en repli
  assert.deepEqual(mod.parseLastComment(JSON.stringify({ login: 'x', at: 't' })).images, [])
})

test('Repli REST pour le dernier commentaire : vide / JSON cassé / login vide renvoient tous null (sans lever, sans bloquer le réveil)', async () => {
  const mod = await import('../lib/gh-format.js')
  assert.equal(typeof mod.parseLastComment, 'function', 'Fonction pure parseLastComment manquante (Issue #39 Bug 2)')
  const cases = [
    '', '   ', '\r\n\r\n', 'null', 'undefined',
    'not json', '{"login":', '[]', '"just a string"', '123',
    '{"login":""}', '{"login":null}', '{"login":"   "}', '{"user":{"login":"x"}}',
    undefined, null,
  ]
  for (const bad of cases) {
    assert.equal(mod.parseLastComment(bad), null, 'Entrée ' + JSON.stringify(bad) + ' doit renvoyer null')
  }
  // En cas de JSON cassé en queue, on ne revient pas à l’enregistrement précédent : mieux vaut une ligne de moins qu’un commentaire peut-être périmé
  assert.equal(mod.parseLastComment('{"login":"old","at":"2026-11-09T02:19:11Z"}\nnot json'), null)
})

test('Report de quota : deferReason doit être une raison stable, l’heure ne doit apparaître que dans la phrase lisible par un humain (régression du vrai bug T20)', async () => {
  const { quotaDeferText, DEFER_REASONS } = await import('../lib/gh-format.js')
  const t = quotaDeferText(10, 30 * 60 * 1000, Date.parse('2026-11-05T09:00:00Z'))
  // Ancien bug : 'quota' + '09:30' + 'Z' = 'quota09:30Z' — le panneau ne trouve rien dans DEFER_LABELS, le filtre reste toujours vide
  assert.equal(t.reason, 'quota')
  assert.ok(DEFER_REASONS.includes(t.reason), 'reason doit être une valeur stable connue')
  assert.ok(!t.reason.includes(':'), 'reason ne doit pas mélanger de l’heure')
  assert.ok(t.text.includes('09:30'), 'L’heure doit être dans la phrase lisible par un humain')
  assert.ok(t.text.includes('10 requêtes restantes'), 'Doit dire clairement ce qu’il reste')
  // Négatif / invalide ne doit pas faire planter
  assert.equal(quotaDeferText(1, -5000, Date.parse('2026-11-05T09:00:00Z')).reason, 'quota')
  assert.equal(quotaDeferText(1, 'x', 0).reason, 'quota')
})

// ── Task 2 : construction et analyse GraphQL de la recherche PR ─────────────────────────────────────
// Pourquoi l’id de commentaire doit être `databaseId` : l’`id` GraphQL est un node id base64
// (`PRRC_kwDO…`), ni convertible en nombre ni comparable ; le watermark (seenComments) ne connaît que des entiers ordonnables.
// Réponse réelle (mesure du 2026-11-13, PR #48) : `databaseId: 6843186090`.

test('buildPrSearchQuery avec repo et author:@me', async () => {
  const { buildPrSearchQuery } = await import('../lib/gh-format.js')
  assert.equal(typeof buildPrSearchQuery, 'function', 'Fonction pure buildPrSearchQuery manquante (Task 2)')
  const q = buildPrSearchQuery({ base: 'MYCF711/repo' })
  assert.match(q, /repo:MYCF711\/repo/)
  assert.match(q, /is:pr/)
  assert.match(q, /author:@me/)
  assert.match(q, /databaseId/)          // Doit être databaseId, pas id
  // « contient un morceau de texte » ne vaut pas vérification : la chaîne de requête est un contrat figé avec l’amont, verrouillée caractère par caractère (un caractère changé et la recherche peut silencieusement ne rien trouver)
  assert.equal(
    q,
    'query{search(query:"repo:MYCF711/repo is:pr is:open author:@me",type:ISSUE,first:20)'
      + '{pageInfo{hasNextPage}'
      + 'nodes{... on PullRequest{number title isDraft headRefName headRepository{nameWithOwner}'
      + ' baseRepository{nameWithOwner}'
      // headRefOid + commits(last:1) : changement de sha + auteur, pour le jugement « l’autre a poussé un nouveau commit »
      // (le sha seul serait déclenché en auto-réveil par notre propre push ; l’auteur est obligatoire).
      // ⚠️ oid / author sont dans le sous-objet `commit` : le nœud PullRequestCommit n’a pas ces deux champs,
      // et une erreur ici fait échouer toute la requête GitHub (incident de production du 2026-12-01).
      + ' headRefOid commits(last:1){nodes{commit{oid author{user{login}}}}}'
      + ' comments(last:100){pageInfo{hasPreviousPage} nodes{databaseId author{login}'
      + ' createdAt body}}'
      // reviews : Request changes / Approve ne produisent pas d’issue comment, il faut les requêter à part.
      // last:5 est fixé par le quota : les points imbriqués comments{totalCount} se multiplient par le nombre d’entrées parentes.
      + ' reviews(last:5){pageInfo{hasPreviousPage} nodes{databaseId state submittedAt'
      + ' author{login} comments{totalCount}}}}}}}',
    'La chaîne de requête ne correspond pas à la forme mesurée : ' + q,
  )
  // first vaut 20 par défaut (une page de recherche suffit), et la valeur fournie est utilisée si presente
  assert.equal(buildPrSearchQuery({ base: 'a/b' }), buildPrSearchQuery({ base: 'a/b', first: 20 }))
  assert.match(buildPrSearchQuery({ base: 'a/b', first: 5 }), /first:5\)\{pageInfo\{hasNextPage\}nodes/)
})

test('buildPrSearchQuery bornne first et échappe le nom du dépôt', async () => {
  const { buildPrSearchQuery } = await import('../lib/gh-format.js')
  // La recherche GitHub plafonne à 100 par page, au-delà c’est un 400 direct — tout le tour de sondage échouerait : il faut borner
  assert.match(buildPrSearchQuery({ base: 'a/b', first: 500 }), /first:100\)\{pageInfo\{hasNextPage\}nodes/, 'Au-dessus du plafond, borner à 100')
  assert.match(buildPrSearchQuery({ base: 'a/b', first: 0 }), /first:1\)\{pageInfo\{hasNextPage\}nodes/, 'Borne inférieure bornée à 1')
  assert.match(buildPrSearchQuery({ base: 'a/b', first: -3 }), /first:1\)\{pageInfo\{hasNextPage\}nodes/, 'Un négatif est aussi borné à 1')
  // Retour à 20 si non numérique : avec NaN / une chaîne, on ne doit pas assembler `first:NaN` qui casserait la syntaxe de toute la requête
  assert.match(buildPrSearchQuery({ base: 'a/b', first: Number.NaN }), /first:20\)\{pageInfo\{hasNextPage\}nodes/)
  assert.match(buildPrSearchQuery({ base: 'a/b', first: 'abc' }), /first:20\)\{pageInfo\{hasNextPage\}nodes/)
  // Troncature des décimaux : GraphQL Int n’accepte pas 2.5
  assert.match(buildPrSearchQuery({ base: 'a/b', first: 2.9 }), /first:2\)\{pageInfo\{hasNextPage\}nodes/)
  // Les `"` et `\` du nom du dépôt ferment trop tôt le littéral GraphQL ; gh ne répond alors qu’un « Expected Name »
  const escaped = buildPrSearchQuery({ base: 'a"b\\c' })
  assert.ok(escaped.includes('a\\"b\\\\c'), 'Guillemets doubles et antislash doivent tous deux être échappés : ' + escaped)
  // Un base vide ne doit pas produire autre chose qu’un repo: vide — pas d’undefined qui traîne
  assert.ok(buildPrSearchQuery({}).includes('repo: is:pr'), 'Un base vide donne un nom de dépôt vide, sans undefined')
})

test('parsePrSearch analyse la vraie forme de réponse', async () => {
  const { parsePrSearch } = await import('../lib/gh-format.js')
  assert.equal(typeof parsePrSearch, 'function', 'Fonction pure parsePrSearch manquante (Task 2)')
  const stdout = JSON.stringify({ data: { search: { nodes: [{
    number: 48, title: 'fix', isDraft: false, headRefName: 'fix/a',
    headRepository: { nameWithOwner: 'iJetLi/repo' },
    baseRepository: { nameWithOwner: 'MYCF711/repo' },
    comments: { nodes: [{ databaseId: 6843186090, author: { login: 'MYCF711' }, createdAt: '2026-11-13T03:46:07Z', body: 'ok' }] },
  }] } } })
  const out = parsePrSearch(stdout)
  assert.equal(out.ok, true, 'Une réponse valide doit donner ok:true : ' + JSON.stringify(out))
  assert.equal(out.prs.length, 1)
  assert.equal(out.prs[0].number, 48)
  assert.equal(out.prs[0].title, 'fix')
  assert.equal(out.prs[0].isDraft, false)
  assert.equal(out.prs[0].headRepo, 'iJetLi/repo')
  assert.equal(out.prs[0].baseRepo, 'MYCF711/repo')
  // Nom de branche : doit s’afficher dans le message de réveil (côté Gitee : head.ref)
  assert.equal(out.prs[0].headRef, 'fix/a')
  // headRefName manquant : renvoyer null, sans lever (l’amont peut ne pas le donner si le fork est supprimé / permissions insuffisantes)
  assert.equal(parsePrSearch(JSON.stringify({ data: { search: { nodes: [{ number: 1, title: 't' }] } } })).prs[0].headRef, null)
  assert.equal(out.prs[0].comments[0].id, 6843186090)   // databaseId → id
  assert.equal(out.prs[0].comments[0].author, 'MYCF711')
  assert.equal(out.prs[0].comments[0].createdAt, '2026-11-13T03:46:07Z')
  assert.equal(out.prs[0].comments[0].body, 'ok')
})

test('parsePrSearch lit la vraie forme des commits : oid / auteur dans nodes[0].commit (régression de l’incident de production du 2026-12-01)', async () => {
  const { parsePrSearch, buildPrSearchQuery } = await import('../lib/gh-format.js')
  // Réponse réelle : fragment renvoyé par `gh api graphql -f query="$(buildPrSearchQuery …)"` sur la PR #85.
  // Le bug de l’époque accrochait oid / author directement sur PullRequestCommit ; GitHub répondait
  // « Field 'oid' doesn't exist on type 'PullRequestCommit' » — toute la requête échouait, le suivi PR était rouge à chaque tour,
  // le panneau affichait « échec du sondage ». Les fixtures locales avaient été écrites sur la forme supposée, si bien que des tests tous verts n’ont pas suffi à bloquer.
  const live = JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [{
    number: 85,
    title: 'fix(watch): un curseur déjà acquis ne relance pas le réveil',
    isDraft: false,
    headRefName: 'fix/wake-self-echo',
    headRepository: { nameWithOwner: 'iJetLi/dsh-session-superagent' },
    baseRepository: { nameWithOwner: 'MYCF711/dsh-session-superagent' },
    headRefOid: '51bac5713ee77dd20f2fe5a8bb3577b1b56f9c20',
    commits: { nodes: [{ commit: { oid: '51bac5713ee77dd20f2fe5a8bb3577b1b56f9c20', author: { user: { login: 'iJetLi' } } } }] },
    comments: { pageInfo: { hasPreviousPage: false }, nodes: [] },
    reviews: { pageInfo: { hasPreviousPage: false }, nodes: [] },
  }] } } })
  const out = parsePrSearch(live)
  assert.equal(out.ok, true, JSON.stringify(out))
  assert.equal(out.prs[0].headOid, '51bac5713ee77dd20f2fe5a8bb3577b1b56f9c20')
  assert.equal(out.prs[0].headAuthor, 'iJetLi', 'L’auteur est sur commit.author.user.login')

  // Inverse : accrocher oid / author au nœud (la mauvaise forme rencontrée en production) doit rester illisible — on ne peut pas deviner la position des champs,
  // on ne peut que revenir à headRefOid et juger l’auteur « méconnaissable » (ce canal se ferme prudemment).
  const wrong = JSON.parse(live)
  wrong.data.search.nodes[0].commits = { nodes: [{ oid: 'deadbeef', author: { user: { login: 'alice' } } }] }
  const bad = parsePrSearch(JSON.stringify(wrong))
  assert.equal(bad.prs[0].headOid, '51bac5713ee77dd20f2fe5a8bb3577b1b56f9c20', 'Retour à headRefOid, sans lire l’oid du nœud')
  assert.equal(bad.prs[0].headAuthor, '', 'Pas d’auteur sur le nœud → auteur méconnaissable')

  // La chaîne de requête elle-même doit aussi envelopper une couche commit (cette assertion s’adresse à « celui qui modifie la requête »)
  const q = buildPrSearchQuery({ base: 'X/Y' })
  assert.ok(q.includes('commits(last:1){nodes{commit{oid author{user{login}}}}}'), 'Forme de la chaîne de requête incorrecte : ' + q)
})

test('parsePrSearch renvoie ok:false sur JSON cassé', async () => {
  const { parsePrSearch } = await import('../lib/gh-format.js')
  assert.equal(parsePrSearch('not json').ok, false)
  assert.equal(parsePrSearch('').ok, false)
  // Une entrée vide / cassée doit porter une raison lisible, sinon le panneau ne peut afficher que « échoué » sans savoir quoi faire ensuite
  assert.ok(parsePrSearch('not json').error.length > 0)
  assert.ok(parsePrSearch('').error.length > 0)
  // En cas d’échec partiel GraphQL (dépôt invisible / limitation de débit), l’amont donne errors, pas data.search
  const failed = parsePrSearch(JSON.stringify({ errors: [{ message: 'Could not resolve to a Repository' }] }))
  assert.equal(failed.ok, false)
  assert.match(failed.error, /^GitHub/)
  assert.doesNotMatch(failed.error, /Could not resolve/)
})

test('parsePrSearch réponse GraphQL partielle (errors + nodes) : ne pas annoncer la liste complète (#58)', async () => {
  const { parsePrSearch } = await import('../lib/gh-format.js')
  // Charge exacte de l’issue #58 : errors non vides + data.search présent mais nodes tous à null.
  // En échec partiel GraphQL, un nœud null signifie que l’API n’a rien donné en entier ; errors est le seul signal.
  // hasNextPage doit alors être true — sinon l’appelant croit la « liste complète » et coupe le watermark des PR
  // simplement omises ; ces PR, revenue en fenêtre, seraient toutes re-signalées avec seenId=0 (déluge de commentaires historiques).
  const issuePayload = JSON.stringify({
    errors: [{ message: 'Could not resolve to a PullRequest with the number of 123.' }],
    data: { search: { nodes: [null], pageInfo: { hasNextPage: false } } },
  })
  const out = parsePrSearch(issuePayload)
  assert.equal(out.ok, true, 'Si data.search est présent, on analyse normalement (résultat partiel exploitable) : ' + JSON.stringify(out))
  assert.deepEqual(out.prs, [], 'Les nœuds null sont toujours sautés, pas de PR sale produite')
  assert.equal(out.hasNextPage, true, 'errors non vides → la liste ne doit pas être annoncée complète (sinon : coupe du watermark, re-signalement de l’historique)')

  // Variante (triage 58b) : nodes=[pr, null] + errors → cette PR est renvoyée normalement, mais la liste reste de même incomplète.
  const mixed = JSON.stringify({
    errors: [{ message: 'Could not resolve to a PullRequest.' }],
    data: { search: { nodes: [
      { number: 7, title: 't', isDraft: false, headRepository: { nameWithOwner: 'me/r' }, baseRepository: { nameWithOwner: 'o/r' }, comments: { nodes: [] } },
      null,
    ], pageInfo: { hasNextPage: false } } },
  })
  const mixedOut = parsePrSearch(mixed)
  assert.equal(mixedOut.ok, true)
  assert.equal(mixedOut.prs.length, 1)
  assert.equal(mixedOut.prs[0].number, 7)
  assert.equal(mixedOut.hasNextPage, true, 'Idem avec une PR dans la liste : errors non vides → résultat partiel')

  // Contre-exemple 1 : errors est un tableau vide — aucun signal d’échec partiel, comportement inchangé.
  const clean = parsePrSearch(JSON.stringify({ errors: [], data: { search: { nodes: [], pageInfo: { hasNextPage: false } } } }))
  assert.equal(clean.ok, true)
  assert.equal(clean.hasNextPage, false, 'Un tableau errors vide ne doit pas compter comme échec partiel')
  // Contre-exemple 2 : réponse complète (sans errors) → c’est toujours pageInfo qui décide de la troncature, comportement inchangé.
  const complete = parsePrSearch(JSON.stringify({ data: { search: { nodes: [], pageInfo: { hasNextPage: false } } } }))
  assert.equal(complete.ok, true)
  assert.equal(complete.hasNextPage, false, 'Réponse complète sans errors → liste complète comme avant')
  const truncated = parsePrSearch(JSON.stringify({ data: { search: { nodes: [], pageInfo: { hasNextPage: true } } } }))
  assert.equal(truncated.hasNextPage, true, 'Le signal de troncature pageInfo ne change pas')
})

test('parsePrSearch signaux de troncature de fenêtre des sous-listes : commentsTruncated / reviewsTruncated (#35)', async () => {
  const { parsePrSearch } = await import('../lib/gh-format.js')
  // issue #35 : pageInfo.hasPreviousPage de comments(last:100) / reviews(last:5) est le seul signal
  // « il reste des entrées plus anciennes hors fenêtre » (au-delà de 100 commentaires / 5 revues, les plus anciennes sont inaccessibles).
  // Après normalisation, ils doivent être remontrés par PR — l’appelant (pollPrOnce) s’en sert pour décider s’il peut couper le watermark ce tour.
  // Le signal des reviews était auparavant jeté tel quel par normalizePrReviews (pageInfo non lu).
  const payload = JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [
    { number: 7, title: 't', isDraft: false,
      comments: { pageInfo: { hasPreviousPage: true }, nodes: [
        { databaseId: 14, author: { login: 'alice' }, createdAt: '2026-11-13T00:00:00Z', body: 'ancien commentaire' },
      ] },
      reviews: { pageInfo: { hasPreviousPage: true }, nodes: [
        { databaseId: 21, state: 'APPROVED', submittedAt: '2026-11-13T00:00:00Z', author: { login: 'bob' }, comments: { totalCount: 0 } },
      ] },
    },
  ] } } })
  const out = parsePrSearch(payload)
  assert.equal(out.ok, true)
  assert.equal(out.prs[0].commentsTruncated, true, 'comments(last:100) hasPreviousPage → fenêtre des commentaires tronquée')
  assert.equal(out.prs[0].reviewsTruncated, true, 'reviews(last:5) hasPreviousPage → fenêtre des revues tronquée (avant #35, ce signal était jeté par normalizePrReviews)')

  // Contre-exemple 1 : fenêtre complète (hasPreviousPage=false) → les deux signaux doivent être false.
  const complete = parsePrSearch(JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [
    { number: 7, title: 't', comments: { pageInfo: { hasPreviousPage: false }, nodes: [] },
      reviews: { pageInfo: { hasPreviousPage: false }, nodes: [] } },
  ] } } }))
  assert.equal(complete.prs[0].commentsTruncated, false)
  assert.equal(complete.prs[0].reviewsTruncated, false)
  // Contre-exemple 2 : pageInfo entièrement absent (ancienne forme / normalisation défensive) → ne pas inventer de signal de troncature.
  const missing = parsePrSearch(JSON.stringify({ data: { search: { nodes: [
    { number: 7, title: 't', comments: { nodes: [] }, reviews: { nodes: [] } },
  ] } } }))
  assert.equal(missing.prs[0].commentsTruncated, false, 'pageInfo manquant → aucun signal de troncature')
  assert.equal(missing.prs[0].reviewsTruncated, false, 'pageInfo manquant → aucun signal de troncature')
})

test('parsePrSearch normalisation défensive : dépôt null / comments manquant / nœud non-PR / databaseId converti en nombre', async () => {
  const { parsePrSearch } = await import('../lib/gh-format.js')
  const payload = { data: { search: { nodes: [
    // Le résultat d’une recherche type:ISSUE est une union : les fragments inline ne tiennent pas sur Issue, le nœud n’a pas de number — doit être sauté
    {},
    // number explicitement null doit aussi être sauté : Number(null) vaut 0 (fini), avec Number() on collecterait une PR sale avec number=0
    { number: null },
    // fork supprimé : headRepository / baseRepository sont tous les deux null (Review Focus 1), sans lever
    { number: 7, title: 'deleted fork', isDraft: true, headRepository: null, baseRepository: null },
    // Le champ comments entièrement absent (arrive en échec partiel GraphQL) → sortie []
    {
      number: 8, title: 'string id', isDraft: false,
      headRepository: { nameWithOwner: 'iJetLi/r' },
      baseRepository: { nameWithOwner: 'o/r' },
      comments: { nodes: [{ databaseId: '6843186090', author: null, createdAt: '2026-11-13T03:46:07Z', body: 'première ligne\ndeuxième ligne' }] },
    },
  ] } } }
  const out = parsePrSearch(JSON.stringify(payload))
  assert.equal(out.ok, true)
  assert.equal(out.prs.length, 2, 'Les nœuds non-PR sans number doivent être sautés : ' + JSON.stringify(out.prs))
  assert.equal(out.prs[0].headRepo, null, 'headRepository null → sortie null, sans lever')
  assert.equal(out.prs[0].baseRepo, null)
  assert.deepEqual(out.prs[0].comments, [], 'comments.nodes manquant → sortie []')
  assert.equal(typeof out.prs[1].comments[0].id, 'number', 'databaseId doit être normalisé en Number')
  assert.equal(out.prs[1].comments[0].id, 6843186090)
  assert.equal(out.prs[1].comments[0].author, '', 'author null → sortie chaîne vide, sans lever')
})

test('formatPrCommentLine compresse en une ligne : @auteur horodatage: corps', async () => {
  const { formatPrCommentLine } = await import('../lib/gh-format.js')
  assert.equal(typeof formatPrCommentLine, 'function', 'Fonction pure formatPrCommentLine manquante (Task 2)')
  const line = formatPrCommentLine({ author: 'MYCF711', createdAt: '2026-11-13T03:46:07Z', body: 'ok' })
  assert.equal(line, '@MYCF711 2026-11-13T03:46:07Z: ok')
  // Les sauts de ligne / espaces successifs du corps doivent être aplatés : sinon la deuxième ligne serait prise pour une instruction indépendante
  const multi = formatPrCommentLine({ author: 'a', createdAt: 't', body: 'première ligne\n\n  deuxième ligne  ' })
  assert.equal(multi, '@a t: première ligne deuxième ligne')
  assert.ok(!multi.includes('\n'), 'Le résultat ne peut être qu’une seule ligne : ' + JSON.stringify(multi))
  // Auteur absent (compte supprimé) : ne garder que l’horodatage et le corps, sans coquille `@` vide
  assert.equal(formatPrCommentLine({ author: null, createdAt: 't', body: 'ok' }), 't: ok')
  // Corps vide / non-objet ne doivent pas lever
  assert.equal(formatPrCommentLine({ author: 'a', createdAt: 't', body: '' }), '@a t')
  assert.equal(formatPrCommentLine(null), '')
  assert.equal(formatPrCommentLine(undefined), '')
})

// ── #27 : pagination des issues GitHub ───────────────────────────────────────
// Bug d'origine : une seule requête per_page=20 sans boucle de pages — une rafale
// > 20 (ou des PR intercalées qui consomment les emplacements) rendait les issues
// au-delà de la page 1 invisibles ; l'ETag avançait après la seule page 1 → le
// cycle suivant recevait 304 et les éléments page 2 restaient perdus.

test('parseGhInclude #27 : nextPage depuis l\'en-tête Link (rel="next")', () => {
  const LF = String.fromCharCode(10)
  const withNext = [
    'HTTP/2.0 200 OK',
    'link: <https://api.github.com/repositories/1/issues?page=2>; rel="next", <https://api.github.com/repositories/1/issues?page=5>; rel="last"',
    '',
    '[{"number":1}]',
  ].join(LF)
  assert.equal(parseGhInclude(withNext).nextPage, true)
  const lastPage = [
    'HTTP/2.0 200 OK',
    'link: <https://api.github.com/repositories/1/issues?page=5>; rel="prev"',
    '',
    '[{"number":5}]',
  ].join(LF)
  assert.equal(parseGhInclude(lastPage).nextPage, false)
  const noLink = ['HTTP/2.0 200 OK', 'etag: W/"x"', '', '[]'].join(LF)
  assert.equal(parseGhInclude(noLink).nextPage, false)
})

test('paginateGhIssues #27 : boucle de pages, troncature bornée, fusion des corps', async () => {
  const LF = String.fromCharCode(10)
  const page = (items, link) => [
    'HTTP/2.0 200 OK',
    ...(link ? ['link: <https://api.github.com/x?page=2>; rel="next"'] : []),
    '',
    JSON.stringify(items),
  ].join(LF)

  const single = await paginateGhIssues({
    firstParsed: parseGhInclude(page([{ number: 1 }], false)),
    runPage: async () => { throw new Error('ne doit pas être appelé') },
  })
  assert.equal(single.truncated, false)
  assert.equal(single.pages, 1)
  assert.deepEqual(single.items.map((i) => i.number), [1])

  let calls = 0
  const two = await paginateGhIssues({
    firstParsed: parseGhInclude(page([{ number: 1 }], true)),
    maxPages: 3,
    runPage: async (n) => { calls += 1; assert.equal(n, 2); return page([{ number: 2 }], false) },
  })
  assert.equal(two.truncated, false)
  assert.equal(two.pages, 2)
  assert.equal(calls, 1)
  assert.deepEqual(two.items.map((i) => i.number), [1, 2])

  const failed = await paginateGhIssues({
    firstParsed: parseGhInclude(page([{ number: 1 }], true)),
    maxPages: 3,
    runPage: async () => { throw new Error('gh page 2 failed') },
  })
  assert.equal(failed.truncated, true)

  const capped = await paginateGhIssues({
    firstParsed: parseGhInclude(page([{ number: 1 }], true)),
    maxPages: 2,
    runPage: async () => page([{ number: 2 }], true),
  })
  assert.equal(capped.truncated, true)
  assert.equal(capped.pages, 2)
  assert.deepEqual(JSON.parse(capped.body).map((i) => i.number), [1, 2])
})

test('GitHub · les erreurs deviennent des indications françaises reclassables sans détail externe', async () => {
  const { githubFailureText } = await import('../lib/gh-format.js')
  const scenarios = [
    ['gh: Bad credentials (HTTP 401)', 'auth', 401],
    ['gh: Resource not accessible (HTTP 403)', 'permission', 403],
    ['HTTP 403: API rate limit exceeded', 'ratelimit', 403],
    ['HTTP/2 429', 'ratelimit', 429],
    ['HTTP/1.1 503 Service Unavailable', 'gateway', 503],
    ['HTTP 301', 'moved', 301],
    ['HTTP 304', 'notmodified', 304],
    ['gh: Not Found (HTTP 404)', 'notfound', 404],
    ['EACCES', 'permfile'], ['ENOENT', 'nogh'], ['ECONNRESET', 'network'],
    ['dial tcp: lookup interne.invalid: no such host', 'network'],
    ['Please run: gh auth login', 'auth'], ['Forbidden', 'permission'],
    ['Not Found', 'notfound'], ['HTTP 422', 'other', 422],
    ['HTTP 403 puis HTTP 502', 'permission'], ['ticket nº 404', 'other'],
  ]
  for (const [detail, expected, status] of scenarios) {
    const raw = detail + '\nGet "https://interne.invalid/PriveTemoin" /Users/demo/PriveTemoin\n' + String.fromCodePoint(0x4e2d)
    const text = githubFailureText(raw, serverCopy('fr'))
    assert.match(text, /GitHub/)
    assert.doesNotMatch(text, /interne|PriveTemoin|Users|Forbidden|credentials|Gitee|\p{Script=Han}/u)
    assert.equal(classifyGhError(text).kind, expected, detail)
    if (detail.startsWith('Please run')) assert.match(text, /aucun compte/)
    assert.equal(githubFailureText(text), text)
    assert.deepEqual(text.match(/HTTP \d{3}/g) || [], status ? ['HTTP ' + status] : [])
  }
})

test('GitHub · le modèle reçoit le diagnostic et les marqueurs historiques uniquement en cas d’échec', () => {
  const text = 'HTTP/2 403\r\nX-Test: PriveTemoin\r\n\r\n{"message":"PriveTemoin"}\ngh: PriveTemoin (HTTP 403)'
  const failure = formatGhCall({ code: 1, text, classify: classifyGhError })
  assert.doesNotMatch(failure, /PriveTemoin|X-Test|message/)
  assert.match(failure, /HTTP 403/)
  assert.match(failure, /Accès refusé/)
  assert.match(failure, /\[exit code: 1\]\[kind: permission\]$/)
  const success = formatGhCall({ code: 0, text, classify: classifyGhError })
  assert.equal(success, text + '\n[exit code: 0]')
})

test('GitHub · seule une réponse vide réussie reçoit le libellé français, sans changer les marqueurs', () => {
  for (const text of ['', ' \n\t']) {
    assert.equal(formatGhCall({ code: 0, text }), '(réponse vide)\n[exit code: 0]')
    assert.match(formatGhCall({ code: 1, text }), /^GitHub .*?\n\[exit code: 1\]\[kind: other\]$/)
  }
  assert.equal(formatGhCall({ code: 0, text: '[]' }), '[]\n[exit code: 0]')
})

test('Sondes GitHub · version et portées ne reprennent aucun texte libre de la commande', async () => {
  const { githubVersionText, githubScopeNames } = await import('../lib/gh-format.js')
  assert.equal(githubVersionText('gh version 2.101.2 (2026-03-04)\nmessage'), 'gh version 2.101.2')
  assert.equal(githubVersionText('autre version 2.101.2'), '')
  assert.equal(githubVersionText('gh version 2.101.2suite'), '')
  assert.deepEqual(githubScopeNames('HTTP/2 200\r\nX-OAuth-Scopes: repo, read:org, masquer, repo, workflow\r\n\r\nX-OAuth-Scopes: user'), ['repo', 'read:org', 'workflow'])
  assert.deepEqual(githubScopeNames('HTTP/2 200\n\nx-oauth-scopes: admin:org'), [])
})
