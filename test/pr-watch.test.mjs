// Tests unitaires des fonctions pures au cœur de la surveillance des réponses PR : uniquement lib/pr-watch.js, sans réseau ni filesystem.
//
// Pourquoi tester ces fonctions à part : elles décident « quel commentaire compte comme neuf », « faut-il réveiller »
// et « comment le watermark avance » — des jugements qui peuvent se tromper en silence (un réveil manquant = commentaire
// perdu pour toujours ; un réveil en trop = spam à chaque tour). L’heure est toujours fournie par l’appelant : ce fichier
// ne contient aucun Date.now(), il peut donc tourner hors ligne et de façon reproductible.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  normalizeSelf,
  isForkPr,
  pickNewComments,
  shouldWake,
  buildPrWakeText,
} from '../lib/pr-watch.js'
import { pruneCommentSeen as pruneSeen, advanceCommentSeen as advanceSeen } from './fixtures/legacy-watermark.mjs'

test('normalizeSelf retire le @ et met en minuscules', () => {
  assert.equal(normalizeSelf('@iJetLi '), 'ijetli')
  assert.equal(normalizeSelf('  @@iJetLi'), 'ijetli')
  assert.equal(normalizeSelf(''), '')
  // null / undefined ne doit pas lever : quand l’auteur du commentaire est supprimé, l’amont donne null
  assert.equal(normalizeSelf(null), '')
  assert.equal(normalizeSelf(undefined), '')
})

test('isForkPr : c’est head différent de base qui fait un fork', () => {
  assert.equal(isForkPr({ headRepo: 'iJetLi/repo', baseRepo: 'MYCF711/repo' }), true)
  assert.equal(isForkPr({ headRepo: 'MYCF711/repo', baseRepo: 'MYCF711/repo' }), false)
  assert.equal(isForkPr({ headRepo: null, baseRepo: 'MYCF711/repo' }), false) // fork supprimé
  // le nom du dépôt est insensible à la casse : une simple différence de casse reste le même dépôt, pas un fork
  assert.equal(isForkPr({ headRepo: 'mycf711/repo', baseRepo: 'MYCF711/repo' }), false)
  // les deux manquent → impossible de trancher, on saute en considérant « pas un fork »
  assert.equal(isForkPr({ headRepo: null, baseRepo: null }), false)
  assert.equal(isForkPr(null), false)
})

test('pickNewComments filtre selon le watermark d’id', () => {
  const comments = [{ id: 1 }, { id: 5 }, { id: 9 }]
  assert.deepEqual(pickNewComments(comments, 5).map((c) => c.id), [9])
  assert.equal(pickNewComments(comments, 0).length, 3)
  assert.equal(pickNewComments(comments, 100).length, 0)
  // watermark undefined = premier sondage, tout compte comme neuf
  assert.equal(pickNewComments(comments, undefined).length, 3)
  // ne modifie pas l’argument (l’avancée du watermark est décidée par l’appelant ; la fonction pure est en lecture seule)
  assert.deepEqual(comments.map((c) => c.id), [1, 5, 9])
})

test('pickNewComments tolère les id en chaîne', () => {
  const comments = [{ id: '10' }, { id: '2' }]
  // Quand un côté est un number, JS passe par ToNumber : '2' > 5 est en réalité false — ce que ce cas
  // pinne vraiment, c’est « l’id est converti en valeur avant comparaison », pas le piège de la comparaison de chaînes.
  assert.deepEqual(pickNewComments(comments, 5).map((c) => Number(c.id)), [10])
  // Bordure : un id égal au watermark ne compte pas comme neuf
  assert.deepEqual(pickNewComments(comments, 10).map((c) => Number(c.id)), [])
  // Quand le watermark lui-même est une chaîne, la comparaison doit rester numérique : en réalité '10' > '5' est
  // false (comparaison de chaînes) ; une implémentation qui ne convertit que l’id et pas le watermark raterait id=10
  // (réveil manquant = commentaire perdu pour toujours)
  assert.deepEqual(pickNewComments(comments, '5').map((c) => Number(c.id)), [10])
  // Les deux côtés sont des chaînes : '2' > '10' est true (comparaison de chaînes) ; sans conversion numérique, id=2 serait réveillé en double
  assert.deepEqual(pickNewComments([{ id: '2' }], '10').map((c) => Number(c.id)), [])
})

test('shouldWake : seul un commentaire qui n’est pas à soi déclenche le réveil', () => {
  assert.equal(shouldWake([{ author: 'MYCF711' }], 'iJetLi'), true)
  assert.equal(shouldWake([{ author: 'iJetLi' }], 'iJetLi'), false)
  assert.equal(shouldWake([{ author: '@iJetLi' }], 'ijetli'), false) // insensible à la casse / au @
  assert.equal(shouldWake([], 'iJetLi'), false)
  // mélange de comments à soi et d’autres : dès qu’il y en a un d’un autre, ça vaut le réveil
  assert.equal(shouldWake([{ author: 'iJetLi' }, { author: 'MYCF711' }], 'iJetLi'), true)
})

test('buildPrWakeText avec le numéro de PR, l’auteur du commentaire et le corps', () => {
  const text = buildPrWakeText({
    base: 'MYCF711/repo', number: 48, title: 'fix: xxx', branch: 'fix/a',
    self: 'iJetLi', comments: [{ author: 'MYCF711', body: 'Un cas limite manque', createdAt: '2026-11-13T04:32:15Z' }],
    goal: 'Répondre après correction',
  })
  assert.match(text, /#48/)
  assert.match(text, /MYCF711/)
  assert.match(text, /Un cas limite manque/)
  assert.match(text, /Répondre après correction/)
  // Format figé (dont dépendent la Task 5 et les tests suivants) : nombre sur la ligne de titre, paragraphes par ligne vide, bloc de citation, suggestion de traitement
  const lines = text.split('\n')
  assert.equal(lines[0], '[Suivi PR] MYCF711/repo#48 — 1 nouveau commentaire')
  assert.equal(lines[1], '')
  assert.ok(lines.includes('PR : fix: xxx'))
  assert.ok(lines.includes('Branche : fix/a'))
  assert.ok(lines.includes('Auteur du commentaire : MYCF711'))
  assert.ok(lines.includes('Date : 2026-11-13T04:32:15Z'))
  assert.ok(lines.includes('> Un cas limite manque'))
  assert.ok(lines.includes('Lis les retours, synchronise la branche, apporte les corrections nécessaires et vérifie-les avant de les committer et de répondre.'))
  // Sans goal, aucune ligne « Objectif : » vide ne doit apparaître
  const noGoal = buildPrWakeText({
    base: 'MYCF711/repo', number: 48, title: 'fix: xxx', branch: 'fix/a',
    self: 'iJetLi', comments: [{ author: 'MYCF711', body: 'Un cas limite manque', createdAt: '2026-11-13T04:32:15Z' }],
  })
  assert.equal(noGoal.split('\n').some((line) => line.startsWith('Objectif :')), false)
})

test('buildPrWakeText : l’« autocontrôle » de la suggestion de traitement prend le mode de pilotage et les options d’audit selon la configuration', () => {
  const base = (extra) => buildPrWakeText({
    base: 'MYCF711/repo', number: 53, title: 'feat: yyy', branch: 'feat/b',
    comments: [{ author: 'MYCF711', body: 'Relire le changement', createdAt: '2026-11-13T12:27:29Z' }],
    ...extra,
  })
  const suggestion = (text) => text.split('\n').at(-1)
  // Les deux options activées : doit clairement écrire « l’audit sous pilotage subagent et l’audit adversarial », sinon la session ne ferait qu’un autocontrôle ordinaire
  assert.equal(
    suggestion(base({ audit: true, adversarialAudit: true, auditMode: 'subagent' })),
    'Contrôles demandés : audit et audit contradictoire par un sous-agent.',
  )
  // Une seule option activée : n’écrire que celle-ci, et le mode de pilotage suit auditMode
  assert.equal(
    suggestion(base({ audit: true, auditMode: 'inline' })),
    'Contrôles demandés : audit dans cette session.',
  )
  assert.equal(
    suggestion(base({ adversarialAudit: true, auditMode: 'subagent' })),
    'Contrôles demandés : audit contradictoire par un sous-agent.',
  )
  // Aucune activée : retour à l’« autocontrôle » d’origine, sans inventer un mode de médiation
  assert.equal(
    suggestion(base({})),
    'Lis les retours, synchronise la branche, apporte les corrections nécessaires et vérifie-les avant de les committer et de répondre.',
  )
})

test('buildPrWakeText cite plusieurs commentaires un par un', () => {
  const text = buildPrWakeText({
    base: 'MYCF711/repo', number: 48, title: 'fix: xxx', branch: 'fix/a', self: 'iJetLi',
    comments: [
      { author: 'MYCF711', body: 'Premier avis\nDeuxième ligne', createdAt: '2026-11-13T04:32:15Z' },
      { author: 'someone', body: 'Autre point', createdAt: '2026-11-13T05:00:00Z' },
    ],
  })
  const lines = text.split('\n')
  assert.equal(lines[0], '[Suivi PR] MYCF711/repo#48 — 2 nouveaux commentaires')
  // Les plusieurs lignes du corps doivent toutes tomber dans le bloc de citation, sinon markdown prendrait la deuxième ligne pour une instruction du corps
  assert.ok(lines.includes('> Premier avis'))
  assert.ok(lines.includes('> Deuxième ligne'))
  assert.ok(lines.includes('> Autre point'))
  assert.equal(lines.filter((line) => line.startsWith('Auteur du commentaire : ')).length, 2)
})

test('pruneSeen retire les PR fermées', () => {
  const seen = { 48: 9, 41: 7 }
  assert.deepEqual(pruneSeen(seen, [48]), { 48: 9 })
  // liste open vide → tout effacer ; seen vide → objet vide
  assert.deepEqual(pruneSeen({ 48: 9 }, []), {})
  assert.deepEqual(pruneSeen({}, [48]), {})
  // ne modifie pas l’argument : le watermark est l’état de l’appelant ; la fonction pure ne renvoie qu’un nouvel objet
  assert.deepEqual(seen, { 48: 9, 41: 7 })
})

test('advanceSeen retient le plus grand watermark', () => {
  const seen = { 48: 9, 41: 7 }
  assert.deepEqual(advanceSeen({ 48: 5 }, [{ number: 48, latestId: 9 }, { number: 50, latestId: 3 }]), { 48: 9, 50: 3 })
  assert.deepEqual(advanceSeen({ 48: 9 }, [{ number: 48, latestId: 5 }]), { 48: 9 }) // pas de recul
  // les PR non mises à jour conservent leur watermark d’origine
  assert.deepEqual(advanceSeen(seen, [{ number: 48, latestId: 10 }]), { 48: 10, 41: 7 })
  // Ne modifie pas l’argument
  assert.deepEqual(seen, { 48: 9, 41: 7 })
  // latestId invalide sauté : NaN ne doit pas polluer le watermark (NaN > prev est toujours false, mais l’assertion explicite est plus claire)
  assert.deepEqual(advanceSeen({ 48: 9 }, [{ number: 48, latestId: NaN }]), { 48: 9 })
})
