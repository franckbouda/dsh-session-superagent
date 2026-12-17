// Sémantique source du message de réveil (2026-12-02).
//
// Pourquoi ce fichier : le réveil est une **injection machine**, mais l’ancienne
// implémentation écrivait source.kind = 'user' ; dans la session, on aurait cru qu’une
// personne posait une question — les plugins qui distinguent « dit par un humain » et
// « injecté » (par exemple injectionKind de dsh-gokifu-compact) le prenaient pour une
// question humaine.
//
// On n’emporte que les trois choses que l’utilisateur doit savoir : c’est une injection,
// quel dépôt est surveillé, quel événement. Nom du plugin / version / page d’accueil sont
// des informations de diagnostic pour développeurs : elles vont dans watch_status /
// watch_doctor, pas dans le contexte du modèle.
import assert from 'node:assert/strict'
import test from 'node:test'

import { tempDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-wake-source-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'

const { __test } = await import('../lib/index.js?wake-source=' + Date.now())

test('La source du réveil a la sémantique de l’injection, plus user', () => {
  const facts = __test.wakeSourceFacts('[SuperAgent] MYCF711/dsh-session-superagent — 1 nouvelle activité.\n#88 ...')
  assert.equal(facts.repo, 'MYCF711/dsh-session-superagent')
  assert.equal(facts.cause, 'issue')
})

test('Cause = pr sur la première ligne d’une réponse PR, et le dépôt reste extractible (#88 ne doit pas finir dans le nom du dépôt)', () => {
  const facts = __test.wakeSourceFacts('[Suivi PR] MYCF711/dsh-session-superagent#88 — 2 nouveaux commentaires (le premier affiché)')
  assert.equal(facts.repo, 'MYCF711/dsh-session-superagent', 'Le numéro ne doit pas se mélanger au nom du dépôt')
  assert.equal(facts.cause, 'pr')
})

test('Un texte sans la mention « nouvelle(s) activité(s) » — push d’un nouveau commit, revue — ne doit pas être classé à tort en issue', () => {
  const facts = __test.wakeSourceFacts('[SuperAgent] o/r nouveau commit : abc1234 auteur @someone')
  assert.equal(facts.repo, 'o/r')
  assert.notEqual(facts.cause, 'issue', 'Sans la mention de nouvelle activité, ne pas deviner issue')
})

test('Les anciens réveils GitLab en attente conservent leur dépôt et leur type', () => {
  const previous = __test.wakeSourceFacts('\u3010Suivi MR\u3011groupe/sous-groupe/projet#42 — 1 approbation', 'gitlab')
  const current = __test.wakeSourceFacts('[Suivi MR] groupe/sous-groupe/projet#42 — 1 approbation', 'gitlab')
  assert.deepEqual(previous, { repo: 'groupe/sous-groupe/projet', cause: 'pr', channel: 'gitlab' })
  assert.deepEqual(current, previous)
  const quoted = __test.wakeSourceFacts('> [Suivi PR] autre/projet#12')
  assert.equal(quoted.repo, undefined)
  assert.equal(quoted.cause, 'repo')
})

test('Quand le dépôt est inconnu, ne pas inventer le champ repo', () => {
  const facts = __test.wakeSourceFacts('[watch] ping')
  assert.equal(facts.repo, undefined)
  assert.equal(typeof facts.cause, 'string')
})

test('channel indique la plateforme d’origine de l’événement, en réserve pour qq/Feishu (séparé de cause : l’un dit la plateforme, l’autre l’événement)', () => {
  const github = __test.wakeSourceFacts('[SuperAgent] o/r — 1 nouvelle activité.', 'github')
  assert.equal(github.channel, 'github')
  assert.equal(github.cause, 'issue')
  const gitee = __test.wakeSourceFacts('[SuperAgent] o/r — 1 nouvelle activité.', 'gitee')
  assert.equal(gitee.channel, 'gitee')
  // Sans canal fourni, ne pas inventer le champ channel (un ancien point d’appel ne doit pas recevoir une valeur fausse qui sort de nulle part)
  assert.equal(__test.wakeSourceFacts('[SuperAgent] o/r — 1 nouvelle activité.').channel, undefined)
})

test('Quand une même session surveille plusieurs dépôts, repo doit être présent (sinon le modèle ne sait pas quel dépôt regarder)', () => {
  const a = __test.wakeSourceFacts('[SuperAgent] owner/repo-a — 1 nouvelle activité.', 'github')
  const b = __test.wakeSourceFacts('[SuperAgent] owner/repo-b — 1 nouvelle activité.', 'github')
  assert.equal(a.repo, 'owner/repo-a')
  assert.equal(b.repo, 'owner/repo-b')
  assert.notEqual(a.repo, b.repo)
})

test('Le message émis par un vrai wake a source.kind = superagent-wake, avec repo/cause', () => {
  const sent = []
  const agent = { status: 'idle', followup: (message) => sent.push(message) }
  const ctx = { agents: { get: () => agent }, get: () => null }
  const result = __test.wake(ctx, 's1', '[SuperAgent] MYCF711/dsh-session-superagent — 1 nouvelle activité.\n#88 ...', null, 'github')
  assert.equal(result.ok, true)
  assert.equal(sent.length, 1)
  const source = sent[0].source
  assert.equal(source.kind, 'superagent-wake', 'Ne plus écrire user')
  assert.equal(source.repo, 'MYCF711/dsh-session-superagent')
  assert.equal(source.cause, 'issue')
  assert.equal(source.channel, 'github', 'Le canal doit être indiqué')
  assert.equal(source.plugin, undefined, 'Le nom du plugin n’entre pas dans le contexte du modèle')
  assert.equal(source.pluginVersion, undefined, 'La version n’entre pas dans le contexte du modèle')
  assert.equal(source.homepage, undefined, 'Le lien n’entre pas dans le contexte du modèle')
})

// ── Les étiquettes entrent dans source (2026-12-03) ──────────────────────
// Le deuxième niveau de objective s’appelle « regex / **étiquettes** », mais avant ça les
// étiquettes n’étaient pas exploitables : le corps du wake contient la ligne `Étiquettes : p1, bug`
// (ajoutée par renderItem dans watch.js), et wakeSourceFacts ne l’a jamais extraite — le
// « routage par étiquette » ne pouvait donc que deviner par regex des caractères absents
// du subject.
//
// Attention : le routage lui-même **ne lit pas source** ; le subject est construit par
// l’appelant (préréglage Hub). On garantit donc seulement que « les faits sont correctement
// remis », pour que le préréglage ait de quoi travailler.
test('wakeSourceFacts : extrait les étiquettes et s’arrête à « Assignés : » et « http »', () => {
  const body = '[SuperAgent] acme/widgets — 1 nouvelle activité.\n'
    + '- #42 (issue) Étiquettes : p1, bug Assignés : @x https://github.com/acme/widgets/issues/42'
  const facts = __test.wakeSourceFacts(body, 'github')
  // Une correspondance gourmande avalerait aussi « Assignés : @x https://… » — c’est l’erreur de la première version (attrapée en pratique)
  assert.equal(facts.labels, 'p1,bug', 'Les étiquettes s’arrêtent avant « Assignés : », en réalité ' + JSON.stringify(facts.labels))
})

test('wakeSourceFacts : étiquettes en fin de ligne, une seule étiquette, et absence d’étiquette — les trois cas', () => {
  const mk = (tail) => __test.wakeSourceFacts('[SuperAgent] acme/w — 1 nouvelle activité.\n- #1 (issue) ' + tail, 'github')
  assert.equal(mk('Étiquettes : p1, bug').labels, 'p1,bug', 'Étiquettes en fin de ligne')
  assert.equal(mk('(issue) Étiquettes : only-one https://a/b/1').labels, 'only-one', 'Étiquette unique + URL')
  assert.equal(mk('(issue) Sans étiquette https://a/b/1').labels, undefined, 'Sans étiquette, ne pas en inventer une vide')
})

// ── Issue #3 : dérivation source après la françaisisation du corps du réveil (locale fr) ──
// repo / cause / étiquettes d’un wake français doivent être correctement extraites par
// wakeSourceFacts comme en zh, sinon le Hub, en composant le subject d’après source,
// perdrait dépôt et étiquettes pour les veilles françaises.
test('wakeSourceFacts : dans un wake français, extrait repo, cause=issue et les étiquettes marquées « Étiquettes »', () => {
  const body = '[SuperAgent] acme/widgets — 1 nouvelle(s) activité(s) : #42 [open] Titre — @alice (issue) Étiquettes : p1, bug Assignés : @x https://github.com/acme/widgets/issues/42'
  const facts = __test.wakeSourceFacts(body, 'github')
  assert.equal(facts.repo, 'acme/widgets')
  assert.equal(facts.cause, 'issue', 'En-tête de nouvelle activité en français → issue')
  assert.equal(facts.labels, 'p1,bug', '« Étiquettes » s’arrête avant « Assignés »')
  assert.equal(facts.channel, 'github')
})

test('wakeSourceFacts : première synchronisation française sans mention d’activité → cause=repo (aligné sur zh)', () => {
  const body = '[SuperAgent] acme/widgets — première synchronisation : 3 élément(s) en attente dans le dépôt : #1 [open] T — @a (issue) https://x/1'
  const facts = __test.wakeSourceFacts(body)
  assert.equal(facts.repo, 'acme/widgets')
  assert.equal(facts.cause, 'repo')
})

test('wakeSourceFacts (inverse) : un texte sans mention d’activité en français ni en chinois ne doit pas être deviné en issue', () => {
  const facts = __test.wakeSourceFacts('[SuperAgent] o/r nouveau commit : abc1234 auteur @x')
  assert.notEqual(facts.cause, 'issue')
})
