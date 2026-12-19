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
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { assertTempStateDir, tempDir } from './fixtures/tmpdir.mjs'
import { itemTrace, planWakeSettlement } from '../lib/watch.js'

process.env.DSH_HOME = tempDir('reveil-hote-')
process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-wake-source-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
process.env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'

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

const privateMarker = 'TEMOIN_FICTIF'.repeat(3)
const wakeAt = '2026-12-10T14:30:07.000Z'
const wakeItems = [{ number: 42, updated_at: wakeAt }]

test('Une erreur de remise ne conserve pas les informations privées dans le motif, même avant la limite des 120 caractères', () => {
  const fail = () => { throw new Error('Authorization: Bearer ' + privateMarker) }
  for (const delivery of [{ followup: fail }, { steer: fail }, { inbox: { append: fail } }]) {
    const agent = { id: 's1', status: 'idle', ...delivery }
    const result = __test.wake({ agents: { get: () => agent } }, 's1', 'Message de test')
    assert.equal(result.ok, false)
    const receipt = planWakeSettlement({}, { ...result, fresh: wakeItems })
    assert.equal(receipt.advanceWatermark, false)
    assert.equal(receipt.commitEtag, false)
    assert.equal(receipt.bumpBackoff, true)
    assert.match(receipt.lastWake, /^failed: /)
    assert.ok(receipt.error && receipt.history[0].reason)
    assert.doesNotMatch(JSON.stringify(receipt), /TEMOIN_FICTIF/)
  }

  // Couper le texte d’abord laisserait moins de 20 caractères derrière « Bearer ».
  const reason = 'x'.repeat(98) + ' Bearer ' + privateMarker
  assert.match(reason.slice(0, 120), /TEMOIN_FICTIF/)
  for (const message of [reason, 'Lecture impossible dans /tmp/' + privateMarker]) {
    const receipt = planWakeSettlement({}, { ok: false, reason: message, fresh: wakeItems })
    assert.doesNotMatch(JSON.stringify(receipt), /TEMOIN_FICTIF/)
    assert.ok(receipt.history[0].reason.length <= 120)
  }
})

test('La trace directe d’un ancien journal protège les motifs sans modifier les enregistrements d’origine', () => {
  const entry = {
    repo: 'demo/app',
    history: [
      { at: wakeAt, numbers: [42], ok: false, reason: 'observe' },
      { at: wakeAt, numbers: [42], ok: false, reason: 'Authorization: Bearer ' + privateMarker },
      { at: wakeAt, numbers: [43], ok: true, reason: null },
    ],
  }
  const original = structuredClone(entry)
  const trace = itemTrace(entry, 42)
  assert.deepEqual(entry, original)
  assert.deepEqual(trace.wakes.map(w => w.ok), [false, false])
  assert.equal(trace.wakes[0].reason, 'observe')
  assert.ok(trace.wakes[1].reason)
  assert.doesNotMatch(JSON.stringify(trace), /TEMOIN_FICTIF/)
})

for (const backup of [false, true]) {
  test('Les motifs de réveil restent confidentiels dans l’état ' + (backup ? 'de secours' : 'principal'), () => {
    const path = join(assertTempStateDir(), 'watchers.json')
    const id = 'demo/app#s1'
    const title = 'Corriger le dossier /outils du projet'
    const reason = 'throw: Authorization: Bearer ' + privateMarker
    const row = {
      id, repo: 'demo/app', sessionId: 's1', provider: 'github', enabled: false,
      lastWake: 'failed: ' + reason, lastError: 'Échec du réveil : ' + reason,
      history: [
        { at: wakeAt, numbers: [41], ok: false, reason: 'observe' },
        { at: wakeAt, numbers: [42], ok: false, reason },
        { at: wakeAt, numbers: [43], ok: false, reason: 'Lecture impossible dans /tmp/' + privateMarker },
      ],
      events: [{ kind: 'wake-failed', text: reason, at: wakeAt }, { kind: 'wake', text: title, at: wakeAt }],
    }
    writeFileSync(backup ? path + '.bak' : path, JSON.stringify({ watchers: { [id]: row } }))
    if (backup) writeFileSync(path, '{')
    const restored = __test.readState().watchers[id]
    assert.equal(restored.history[0].reason, 'observe')
    assert.equal(restored.events[1].text, title)
    assert.match(restored.lastWake, /^failed: /)
    assert.doesNotMatch(JSON.stringify(restored), /TEMOIN_FICTIF/)
    if (backup) assert.doesNotMatch(readFileSync(path, 'utf8'), /TEMOIN_FICTIF/)
  })
}

test('Une session occupée conserve ses éléments, une remise réussie avance le curseur et conserve la date', () => {
  const busy = planWakeSettlement({}, { ok: false, busy: true, reason: 'Session occupée.', fresh: wakeItems })
  assert.equal(busy.error, null)
  assert.equal(busy.advanceWatermark, false)
  assert.equal(busy.bumpBackoff, false)
  assert.equal(busy.history[0].reason, 'Session occupée.')
  const success = planWakeSettlement({}, { ok: true, now: Date.parse(wakeAt), fresh: wakeItems })
  assert.equal(success.lastWake, wakeAt)
  assert.equal(success.history[0].reason, null)
  assert.equal(success.advanceWatermark, true)
  assert.equal(success.commitEtag, true)
})
