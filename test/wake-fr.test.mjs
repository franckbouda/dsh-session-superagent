// Les anciens réglages de langue ne modifient plus les messages de réveil.
import test from 'node:test'
import assert from 'node:assert/strict'

import { buildWakeSections, formatWatchText, wakeCriteria, mergeWakeTexts } from '../lib/watch.js'
import { normalizeWakeLocale, WAKE_FR, buildMrWakeText } from '../lib/wake-text.js'
import { buildPrWakeText } from '../lib/pr-watch.js'
import {
  stateReasonNote, assignmentNote, stalenessNote, linkedPrNote, commentSummaryLine,
} from '../lib/gh-format.js'

const item = (number, extra = {}) => ({
  number,
  title: `t${number}`,
  state: 'open',
  html_url: `https://x/${number}`,
  user: { login: 'alice' },
  labels: [],
  assignees: [],
  ...extra,
})

test('normalizeWakeLocale : français par défaut et ancien réglage explicite', () => {
  for (const locale of ['fr', 'fr-FR', 'fr_CA', 'FR', 'en', 'de-DE', '', undefined, null]) {
    assert.equal(normalizeWakeLocale(locale), 'fr')
  }
  assert.equal(normalizeWakeLocale('zh'), 'fr')
  assert.equal(normalizeWakeLocale('zh_CN'), 'fr')
})

test('wakeCriteria : une ancienne configuration produit les mêmes critères français', () => {
  const fr = wakeCriteria({ locale: 'fr' })
  const zh = wakeCriteria({ locale: 'zh' })
  assert.equal(fr.length, 3)
  for (const line of fr) {
    assert.ok(!/\p{Script=Han}/u.test(line), 'aucun han dans les critères fr')
    assert.ok(/[a-z]/.test(line))
  }
  assert.deepEqual(fr, zh)
  // iso.dir → variante « pousse une branche et ouvre une PR »
  const frIso = wakeCriteria({ isolation: { dir: '/tmp/w' }, locale: 'fr' })
  assert.match(frIso[2], /ouvre une demande de fusion/)
  assert.match(zh[2], /watch_ack/)
})

test('buildWakeSections : locale fr produit un réveil entièrement en français', () => {
  const items = [item(1, { labels: ['bug', 'P1'] })]
  const sections = buildWakeSections('o/r', items, {
    locale: 'fr', criteria: wakeCriteria({ locale: 'fr' }), changedTotal: 1, batchLimit: 1,
  })
  const text = sections.map((s) => s.lines.join('\n')).join('\n')
  assert.ok(text.includes("[Critères d'achèvement]"), 'en-tête critères fr')
  assert.ok(text.includes('Ensuite :'), 'instruction finale en français')
  assert.ok(text.includes('Étiquettes : bug, P1'), 'étiquettes fr')
  assert.ok(text.includes('[SuperAgent] o/r'), 'en-tête machine [marque] repo conservé')
  assert.doesNotMatch(text, /\p{Script=Han}/u)
})

test('cas inversé : les réglages absents ou inconnus utilisent tous le texte français', () => {
  const items = [item(1)]
  const base = { criteria: wakeCriteria(), changedTotal: 1, batchLimit: 5 }
  const noLocale = formatWatchText('o/r', items, base)
  const zh = formatWatchText('o/r', items, { ...base, locale: 'zh' })
  const en = formatWatchText('o/r', items, { ...base, locale: 'en' })
  const bogus = formatWatchText('o/r', items, { ...base, locale: 'xx-YY' })
  assert.equal(zh, noLocale, 'l’ancien réglage produit également le texte français')
  assert.equal(en, noLocale, 'locale en retombe sur fr')
  assert.equal(bogus, noLocale, 'locale inconnue retombe sur fr')
  assert.ok(noLocale.includes("[Critères d'achèvement]"))
  assert.ok(noLocale.includes('Ensuite :'))
  assert.ok(noLocale.includes('Étiquettes :') === false || items[0].labels.length === 0)
})

test('notes des tickets en français par défaut', () => {
  const unassigned = { number: 5, state: 'open', assignees: [] }
  assert.equal(assignmentNote(unassigned, 'fr'), 'Non assigné')
  assert.equal(assignmentNote(unassigned), 'Non assigné', 'fr par défaut')
  assert.equal(assignmentNote(unassigned, 'en'), 'Non assigné', 'en retombe sur fr')

  const reopened = { number: 6, state: 'open', state_reason: 'reopened' }
  assert.ok(stateReasonNote(reopened, 'fr').includes('rouvert'))
  assert.ok(!/\p{Script=Han}/u.test(stateReasonNote(reopened, 'fr')))
  assert.ok(stateReasonNote(reopened).includes('rouvert'))

  const stale = { number: 7, state: 'open', updated_at: '2020-01-01T00:00:00Z' }
  const now40 = Date.parse('2020-02-10T00:00:00Z')
  const now1 = Date.parse('2020-01-02T00:00:00Z')
  assert.equal(stalenessNote(stale, { now: now40 }, 'fr'), 'Inactif depuis 40 jours')
  assert.equal(stalenessNote(stale, { now: now1, thresholdDays: 1 }, 'fr'), 'Inactif depuis 1 jour', 'pluriel singulier')
  assert.equal(stalenessNote(stale, { now: now40 }), 'Inactif depuis 40 jours')

  const prFr = linkedPrNote([{ number: 9, state: 'OPEN', draft: true }], 'fr')
  assert.ok(prFr.includes('Une PR existe : #9'))
  assert.ok(prFr.includes('brouillon'))
  assert.ok(!/\p{Script=Han}/u.test(prFr))
  const prZh = linkedPrNote([{ number: 9, state: 'OPEN', draft: true }], 'zh')
  assert.equal(prZh, prFr)
})

test('commentSummaryLine : marqueur du compte courant en français par défaut', () => {
  assert.equal(commentSummaryLine({ login: 'me', at: 't' }, 'me', 'fr'), WAKE_FR.selfCommentInline + ' t')
  assert.equal(commentSummaryLine({ login: 'me', at: 't' }, 'me'), WAKE_FR.selfCommentInline + ' t', 'français par défaut')
  assert.equal(commentSummaryLine({ login: 'helper', at: 't' }, null, 'fr'), '@helper t', 'self=false inchangé')
})

test('mergeWakeTexts : fusion auto-détectée en français', () => {
  const mk = (repo, n) => formatWatchText(repo, [item(n)], {
    locale: 'fr', criteria: wakeCriteria({ locale: 'fr' }), changedTotal: 1, batchLimit: 5,
  })
  const merged = mergeWakeTexts([mk('o/r', 1), mk('o/other', 2)], { brandName: 'Équipe' })
  assert.ok(merged.includes('2 changements regroupés dans cette notification.'), 'en-tête de fusion fr')
  assert.ok(merged.includes('Changement 1'), 'séparateur fr')
  assert.ok(merged.includes('Ensuite :'), 'pied fr conservé')
  assert.doesNotMatch(merged, /\p{Script=Han}/u)
})

test('La fusion reconnaît les anciens titres en attente et préserve les mentions dans le corps', () => {
  const previous = "A\r\n\u3010Critères d'achèvement\u3011\r\n1. Vérifier\r\nEnsuite : répondre"
  const current = "B\n[Critères d'achèvement]\n1. Vérifier\nEnsuite : répondre"
  const quote = "C cite [Critères d'achèvement]\n1. Vérifier\nEnsuite : répondre"
  const merged = mergeWakeTexts([previous, current, quote])
  assert.equal(merged.split('\n').filter((line) => line === "[Critères d'achèvement]").length, 1)
  assert.ok(merged.includes("C cite [Critères d'achèvement]\n1. Vérifier"))
  assert.equal(merged.split('Ensuite : répondre').length - 1, 1)
  assert.doesNotMatch(merged, /[\u3010\u3011]/u)
})

test('mergeWakeTexts reste en français avec la langue historique', () => {
  const mk = (repo, n) => formatWatchText(repo, [item(n)], {
    locale: 'zh', criteria: wakeCriteria({ locale: 'zh' }), changedTotal: 1, batchLimit: 5,
  })
  const merged = mergeWakeTexts([mk('o/r', 1), mk('o/other', 2)], { brandName: 'SuperAgent', locale: 'zh' })
  assert.match(merged, /2 changements/)
  assert.match(merged, /Changement 1/)
  assert.equal(merged.match(/^Ensuite :/gm).length, 1)
  assert.doesNotMatch(merged, /\p{Script=Han}/u)
})

const mrOpts = (over = {}) => ({
  base: 'acme/demo', number: 7, title: 'Mon MR', branch: 'feat/x',
  comments: [{ id: 1, author: 'alice', body: 'Bonjour', createdAt: '2026-12-08T00:00:00Z' }],
  reviews: [{ id: 1, author: 'bob', state: 'APPROVED', submittedAt: '', inlineCount: 0 }],
  mrState: { mergeStatus: 'can_be_merged', pipelineStatus: 'failed' },
  ...over,
})

test('buildMrWakeText : texte français et repères machine conservés', () => {
  const fr = buildMrWakeText(mrOpts({ locale: 'fr', more: 2 }))
  assert.equal(fr.split('\n')[0], '[Suivi MR] acme/demo#7 — 3 nouveaux commentaires, 1 approbation')
  assert.match(fr, /^Revue de bob — approbation$/m)
  assert.match(fr, /^Auteur du commentaire : alice$/m)
  assert.match(fr, /^Date : 2026-12-08T00:00:00Z$/m)
  assert.match(fr, /^État de la MR : Pipeline : en échec · Fusion : fusionnable$/m)
  assert.match(fr, /^2 commentaires supplémentaires sont disponibles dans la discussion\.$/m)
  assert.doesNotMatch(fr, /\p{Script=Han}/u)
})

test('buildMrWakeText : la langue historique respecte le préfixe et les commentaires omis', () => {
  const opts = mrOpts({ locale: 'zh', more: 3 })
  const mr = buildMrWakeText(opts)
  const pr = buildPrWakeText({ ...opts, provider: 'gitlab' })
  assert.ok(mr.startsWith(pr))
  assert.match(mr, /État de la MR : Pipeline : en échec · Fusion : fusionnable/)
  assert.match(mr, /3 commentaires supplémentaires/)
  assert.doesNotMatch(mr, /\p{Script=Han}/u)
})

test('cas inversé : buildMrWakeText — locale inconnue en français, GitLab sans état → pas de ligne état', () => {
  const defaultText = buildMrWakeText(mrOpts({ locale: 'en' }))
  assert.equal(defaultText, buildMrWakeText(mrOpts({ locale: 'fr' })))
  assert.doesNotMatch(defaultText, /\p{Script=Han}/u)
  const noState = buildMrWakeText(mrOpts({ mrState: null }))
  assert.doesNotMatch(noState, /\p{Script=Han}/u)
  assert.ok(!noState.includes('État de la MR'), 'idem fr')
})

test('buildMrWakeText #40 : trois états pipeline distincts — connu / sans pipeline / inconnu (zh+fr)', () => {
  // État connu (liste ou détail enrichi).
  const known = buildMrWakeText(mrOpts({ locale: 'fr', mrState: { pipelineStatus: 'success', mergeStatus: 'can_be_merged' } }))
  assert.match(known, /Pipeline : réussie/)
  // Détail obtenu, aucun pipeline → « sans pipeline » (confirmé, pas « inconnu »).
  const none = buildMrWakeText(mrOpts({ locale: 'fr', mrState: { pipelineNone: true, mergeStatus: 'can_be_merged' } }))
  assert.match(none, /Pipeline : sans pipeline/)
  // Omission de la liste sans enrichissement (ou détail illisible) → « inconnu ».
  const unknown = buildMrWakeText(mrOpts({ locale: 'fr', mrState: { mergeStatus: 'can_be_merged' } }))
  assert.match(unknown, /Pipeline : inconnu/)
  // Le choix de langue enregistré dans d’anciens profils reste sans effet.
  assert.match(buildMrWakeText(mrOpts({ locale: 'zh', mrState: { pipelineStatus: 'failed' } })), /Pipeline : en échec/)
  assert.match(buildMrWakeText(mrOpts({ locale: 'zh', mrState: { pipelineNone: true } })), /Pipeline : sans pipeline/)
  assert.match(buildMrWakeText(mrOpts({ locale: 'zh', mrState: {} })), /Pipeline : inconnu/)
  // Les trois états sont mutuellement distincts (le point de #40).
  assert.notEqual(known, none)
  assert.notEqual(none, unknown)
  assert.notEqual(known, unknown)
})

test('Fusion de deux notifications de revue sans ticket et motifs de sélection localisés', () => {
  const pr = buildPrWakeText(mrOpts({ locale: 'fr', goal: 'Objectif personnalisé' }))
  const mr = buildMrWakeText(mrOpts({ locale: 'fr', base: 'g/s/projet' }))
  const joined = mergeWakeTexts([pr, mr], { brandName: 'Équipe' })
  assert.match(joined, /^\[Équipe\] 2 changements/)
  assert.match(joined, /\[Suivi MR\] g\/s\/projet#7/)
  assert.match(joined, /Objectif : Objectif personnalisé/)
  const text = formatWatchText('g/s/projet', [item(1)], {
    provider: 'gitlab', locale: 'fr', brandName: 'Équipe', skippedReasons: { 'PR en brouillon': 2, 'étiquette exclue : archive': 3 },
  })
  assert.match(text, /PR en brouillon × 2, étiquette exclue : archive × 3/)
  assert.match(text, /réponds sur GitLab puis appelle watch_ack/)
  assert.doesNotMatch(text, /\p{Script=Han}/u)
})
