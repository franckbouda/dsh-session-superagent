// Issue #3 —— réveils en français (locale « fr » opt-in).
//
// Contrainte dure : le chemin zh doit rester **byte pour byte identique** (le hash
// SHA-256 des wake-samples dans wake-sections.test.mjs le verrouille). Français = couche
// additive, activée par `locale: 'fr'`. Ces tests couvrent le français + les cas inversés
// (zh / locale inconnue ne dérivent pas), conformément à AGENTS.md.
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

test('normalizeWakeLocale : fr/fr-* → fr ; tout le reste (zh, en, vide) → zh', () => {
  assert.equal(normalizeWakeLocale('fr'), 'fr')
  assert.equal(normalizeWakeLocale('fr-FR'), 'fr')
  assert.equal(normalizeWakeLocale('fr_CA'), 'fr')
  assert.equal(normalizeWakeLocale('FR'), 'fr')
  assert.equal(normalizeWakeLocale('zh'), 'zh')
  assert.equal(normalizeWakeLocale('en'), 'zh', 'pas de wake en : retombe sur zh (comportement historique)')
  assert.equal(normalizeWakeLocale(''), 'zh')
  assert.equal(normalizeWakeLocale(undefined), 'zh')
  assert.equal(normalizeWakeLocale(null), 'zh')
})

test('wakeCriteria : fr rend des critères français ; la variante zh est inchangée', () => {
  const fr = wakeCriteria({ locale: 'fr' })
  const zh = wakeCriteria({})
  assert.equal(fr.length, 3)
  for (const line of fr) {
    assert.ok(!/[\u4e00-\u9fff]/.test(line), 'aucun han dans les critères fr')
    assert.ok(/[a-z]/.test(line))
  }
  assert.notDeepEqual(fr, zh)
  // iso.dir → variante « pousse une branche et ouvre une PR »
  const frIso = wakeCriteria({ isolation: { dir: '/tmp/w' }, locale: 'fr' })
  assert.match(frIso[2], /ouvre une demande de fusion/)
  // zh default inchangé (le hash wake-samples le verrouille déjà ; on re-vérifie la forme)
  assert.ok(zh[2].startsWith('回写到哪：'))
})

test('buildWakeSections : locale fr produit un réveil entièrement en français', () => {
  const items = [item(1, { labels: ['bug', 'P1'] })]
  const sections = buildWakeSections('o/r', items, {
    locale: 'fr', criteria: wakeCriteria({ locale: 'fr' }), changedTotal: 1, batchLimit: 1,
  })
  const text = sections.map((s) => s.lines.join('\n')).join('\n')
  assert.ok(text.includes("【Critères d'achèvement】"), 'en-tête critères fr')
  assert.ok(text.includes('Ensuite :'), 'instruction finale en français')
  assert.ok(text.includes('Étiquettes : bug, P1'), 'étiquettes fr')
  assert.ok(text.includes('【主理鱼】o/r'), 'en-tête machine 【marque】repo conservé')
  // aucun marqueur zh ne fuite dans le réveil fr
  assert.ok(!text.includes('【完成标准】'))
  assert.ok(!text.includes('接下来：'))
  assert.ok(!text.includes('标签:'))
})

test('cas inversé : locale zh / absente / inconnue → sortie zh historique identique', () => {
  const items = [item(1)]
  const base = { criteria: wakeCriteria({}), changedTotal: 1, batchLimit: 5 }
  const noLocale = formatWatchText('o/r', items, base)
  const zh = formatWatchText('o/r', items, { ...base, locale: 'zh' })
  const en = formatWatchText('o/r', items, { ...base, locale: 'en' })
  const bogus = formatWatchText('o/r', items, { ...base, locale: 'xx-YY' })
  assert.equal(zh, noLocale, 'locale zh == pas de locale')
  assert.equal(en, noLocale, 'locale en retombe sur zh')
  assert.equal(bogus, noLocale, 'locale inconnue retombe sur zh')
  assert.ok(noLocale.includes('【完成标准】'))
  assert.ok(noLocale.includes('接下来：'))
  assert.ok(noLocale.includes('标签:') === false || items[0].labels.length === 0)
})

test('notes de queue : versions fr + zh par défaut inchangé', () => {
  const unassigned = { number: 5, state: 'open', assignees: [] }
  assert.equal(assignmentNote(unassigned, 'fr'), 'Non assigné')
  assert.equal(assignmentNote(unassigned), '未认领', 'zh par défaut')
  assert.equal(assignmentNote(unassigned, 'en'), '未认领', 'en retombe sur zh')

  const reopened = { number: 6, state: 'open', state_reason: 'reopened' }
  assert.ok(stateReasonNote(reopened, 'fr').includes('rouvert'))
  assert.ok(!/[\u4e00-\u9fff]/.test(stateReasonNote(reopened, 'fr')))
  assert.ok(stateReasonNote(reopened).includes('重新打开'))

  const stale = { number: 7, state: 'open', updated_at: '2020-01-01T00:00:00Z' }
  const now40 = Date.parse('2020-02-10T00:00:00Z')
  const now1 = Date.parse('2020-01-02T00:00:00Z')
  assert.equal(stalenessNote(stale, { now: now40 }, 'fr'), 'Inactif depuis 40 jours')
  assert.equal(stalenessNote(stale, { now: now1, thresholdDays: 1 }, 'fr'), 'Inactif depuis 1 jour', 'pluriel singulier')
  assert.equal(stalenessNote(stale, { now: now40 }), '躺了 40 天')

  const prFr = linkedPrNote([{ number: 9, state: 'OPEN', draft: true }], 'fr')
  assert.ok(prFr.includes('Une PR existe : #9'))
  assert.ok(prFr.includes('brouillon'))
  assert.ok(!/[\u4e00-\u9fff]/.test(prFr))
  const prZh = linkedPrNote([{ number: 9, state: 'OPEN', draft: true }])
  assert.ok(prZh.includes('已有 PR #9'))
  assert.ok(prZh.includes('草稿'))
})

test('commentSummaryLine : marqueur self en fr ; zh par défaut inchangé', () => {
  assert.equal(commentSummaryLine({ login: 'me', at: 't' }, 'me', 'fr'), WAKE_FR.selfCommentInline + ' t')
  assert.equal(commentSummaryLine({ login: 'me', at: 't' }, 'me'), '我（上一轮留的） t', 'zh par défaut verrouillé')
  assert.equal(commentSummaryLine({ login: 'helper', at: 't' }, null, 'fr'), '@helper t', 'self=false inchangé')
})

test('mergeWakeTexts : fusion auto-détectée en français', () => {
  const mk = (repo, n) => formatWatchText(repo, [item(n)], {
    locale: 'fr', criteria: wakeCriteria({ locale: 'fr' }), changedTotal: 1, batchLimit: 5,
  })
  const merged = mergeWakeTexts([mk('o/r', 1), mk('o/other', 2)], { brandName: '主理鱼' })
  assert.ok(merged.includes('fusionnés en un'), 'en-tête de fusion fr')
  assert.ok(merged.includes('Changement 1'), 'séparateur fr')
  assert.ok(merged.includes('Ensuite :'), 'pied fr conservé')
  assert.ok(!merged.includes('这一小段时间内有'), 'en-tête zh absent')
  assert.ok(!merged.includes('—— 第 1 处 ——'), 'pas de séparateur zh')
})

test('cas inversé : mergeWakeTexts zh reste identique', () => {
  const mk = (repo, n) => formatWatchText(repo, [item(n)], {
    criteria: wakeCriteria({}), changedTotal: 1, batchLimit: 5,
  })
  const merged = mergeWakeTexts([mk('o/r', 1), mk('o/other', 2)], { brandName: '主理鱼' })
  assert.ok(merged.includes('这一小段时间内有 2 处变化'))
  assert.ok(merged.includes('—— 第 1 处 ——'))
  assert.ok(merged.includes('接下来：'))
})

// ---------------------------------------------------------------------------
// Issue #9 —— réveil MR GitLab : zh délègue à buildPrWakeText (identité byte à
// byte), fr intégral dans wake-text.js. Cas inversés inclus (locale inconnue).
// ---------------------------------------------------------------------------

const mrOpts = (over = {}) => ({
  base: 'acme/demo', number: 7, title: 'Mon MR', branch: 'feat/x',
  comments: [{ id: 1, author: 'alice', body: 'Bonjour', createdAt: '2026-12-08T00:00:00Z' }],
  reviews: [{ id: 1, author: 'bob', state: 'APPROVED', submittedAt: '', inlineCount: 0 }],
  mrState: { mergeStatus: 'can_be_merged', pipelineStatus: 'failed' },
  ...over,
})

test('buildMrWakeText : fr — structure isomorphe au zh, chaînes toutes fr, ancre machine conservée', () => {
  const fr = buildMrWakeText(mrOpts({ locale: 'fr', more: 2 }))
  assert.equal(fr.split('\n')[0], '【Suivi MR】acme/demo#7 — 3 nouveaux commentaires, 1 approbation')
  assert.match(fr, /^Revue de bob — approbation$/m)
  assert.match(fr, /^Auteur du commentaire : alice$/m)
  assert.match(fr, /^Date : 2026-12-08T00:00:00Z$/m)
  assert.match(fr, /^État de la MR : Pipeline : en échec · Fusion : fusionnable$/m)
  assert.match(fr, /^2 commentaires supplémentaires sont disponibles dans la discussion\.$/m)
  assert.doesNotMatch(fr, /\p{Script=Han}/u)
})

test('buildMrWakeText : zh — délègue à buildPrWakeText (préfixe identique) + ligne état MR', () => {
  const opts = mrOpts()
  const mr = buildMrWakeText(opts)
  const pr = buildPrWakeText(opts)
  assert.ok(mr.startsWith(pr), 'zh = sortie buildPrWakeText + pied de page additif')
  assert.ok(mr.includes('MR 状态：流水线：失败 · 合并：可合并'), 'ligne état MR zh')
  // Troncature zh gérée par le builder (plus par l'appelant)
  const truncated = buildMrWakeText(mrOpts({ more: 3 }))
  assert.ok(truncated.includes('还有 3 条评论没展开'), 'ligne troncature zh')
})

test('cas inversé : buildMrWakeText — locale inconnue retombe sur zh ; GitLab sans état → pas de ligne état', () => {
  const zh = buildMrWakeText(mrOpts({ locale: 'en' }))
  assert.ok(zh.includes('评论者'), 'locale inconnue → zh')
  assert.ok(!zh.includes('Commenter'), 'pas dérivé en fr')
  const noState = buildMrWakeText(mrOpts({ mrState: null }))
  assert.ok(!noState.includes('MR 状态：'), 'pas d\'état MR → pas de ligne')
  assert.ok(!noState.includes('État du MR'), 'idem fr')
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
  // zh : les trois états aussi.
  assert.match(buildMrWakeText(mrOpts({ mrState: { pipelineStatus: 'failed' } })), /流水线：失败/)
  assert.match(buildMrWakeText(mrOpts({ mrState: { pipelineNone: true } })), /流水线：无流水线/)
  assert.match(buildMrWakeText(mrOpts({ mrState: {} })), /流水线：未知/)
  // Les trois états sont mutuellement distincts (le point de #40).
  assert.notEqual(known, none)
  assert.notEqual(none, unknown)
  assert.notEqual(known, unknown)
})

test('Fusion de deux notifications de revue sans ticket et motifs de sélection localisés', () => {
  const pr = buildPrWakeText(mrOpts({ locale: 'fr', goal: 'Objectif personnalisé' }))
  const mr = buildMrWakeText(mrOpts({ locale: 'fr', base: 'g/s/projet' }))
  const joined = mergeWakeTexts([pr, mr], { brandName: 'Équipe' })
  assert.match(joined, /^【Équipe】2 changements/)
  assert.match(joined, /【Suivi MR】g\/s\/projet#7/)
  assert.match(joined, /Objectif : Objectif personnalisé/)
  const text = formatWatchText('g/s/projet', [item(1)], {
    provider: 'gitlab', locale: 'fr', brandName: 'Équipe', skippedReasons: { '草稿 PR': 2, '排除标签: 存档': 3 },
  })
  assert.match(text, /PR en brouillon × 2, étiquette exclue : 存档 × 3/)
  assert.match(text, /réponds sur GitLab puis appelle watch_ack/)
  assert.doesNotMatch(text.replace('存档', ''), /\p{Script=Han}/u)
})
