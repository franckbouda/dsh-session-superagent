import assert from 'node:assert/strict'
import test from 'node:test'

import { createDraft, editDraft, clearDraft } from '../lib/rooms/draft.js'

function savedConfig() {
  return {
    repo: 'o/r',
    goal: 'Traiter les nouveautés',
    filters: { labels: ['bug'], skipDrafts: true },
  }
}

test('Brouillon : createDraft crée une référence clean, copie et gèle toutes les valeurs imbriquées', () => {
  const saved = savedConfig()
  const before = structuredClone(saved)
  const draft = createDraft(saved, { revision: 3 })

  assert.deepEqual(draft, {
    base: saved,
    value: saved,
    revision: 3,
    phase: 'clean',
    dirty: false,
  })
  assert.notStrictEqual(draft.base, saved)
  assert.notStrictEqual(draft.value, saved)
  assert.notStrictEqual(draft.base, draft.value)
  assert.notStrictEqual(draft.value.filters, saved.filters)
  assert.equal(Object.isFrozen(draft), true)
  assert.equal(Object.isFrozen(draft.value.filters), true)
  assert.equal(Object.isFrozen(draft.value.filters.labels), true)
  assert.throws(() => { draft.value.goal = 'changed' }, TypeError)
  assert.deepEqual(saved, before, 'La création du brouillon ne doit pas modifier la configuration enregistrée')

  saved.filters.labels.push('later')
  assert.deepEqual(draft.value.filters.labels, ['bug'], 'Une modification ultérieure de l’objet source ne doit pas se répercuter dans le brouillon')
})

test('Brouillon : remplacer la valeur passe à editing ; répéter l’opération ne change pas le résultat ni l’ancien état', () => {
  const original = createDraft(savedConfig(), 2)
  const changed = { ...savedConfig(), goal: 'Traiter seulement les PR' }
  const edited = editDraft(original, changed)

  assert.equal(edited.phase, 'editing')
  assert.equal(edited.dirty, true)
  assert.equal(edited.revision, 2)
  assert.equal(edited.base.goal, 'Traiter les nouveautés')
  assert.equal(edited.value.goal, 'Traiter seulement les PR')
  assert.equal(original.phase, 'clean')
  assert.equal(original.value.goal, 'Traiter les nouveautés')

  const repeated = editDraft(original, changed)
  assert.notStrictEqual(repeated, edited, 'La transition renvoie toujours un nouvel objet')
  assert.deepEqual(repeated, edited)

  const reverted = editDraft(edited, savedConfig())
  assert.equal(reverted.phase, 'clean')
  assert.equal(reverted.dirty, false)
  assert.deepEqual(reverted.value, reverted.base)
})

test('Brouillon : un patch superficiel préserve les autres champs et remplace les valeurs imbriquées', () => {
  const draft = createDraft(savedConfig())
  const edited = editDraft(draft, {
    goal: 'Traiter seulement les issues',
    filters: { labels: ['issue'] },
  }, { merge: true })

  assert.equal(edited.value.repo, 'o/r')
  assert.equal(edited.value.goal, 'Traiter seulement les issues')
  assert.deepEqual(edited.value.filters, { labels: ['issue'] })
  assert.equal(edited.base.filters.skipDrafts, true)
  assert.throws(() => editDraft(createDraft([]), {}, { merge: true }), /La fusion exige que le contenu du brouillon et les modifications soient des objets/)
})

test('Brouillon : après reprise d’une saisie non enregistrée, clearDraft l’abandonne sans changer la révision de référence', () => {
  const saved = savedConfig()
  const restoredValue = { ...saved, goal: 'Modification en cours de reprise' }
  const restored = createDraft(saved, { value: restoredValue, revision: 7 })
  assert.equal(restored.phase, 'editing')
  assert.equal(restored.dirty, true)
  assert.equal(restored.value.goal, 'Modification en cours de reprise')

  const cleared = clearDraft(restored)
  assert.deepEqual(cleared, createDraft(saved, { revision: 7 }))
  assert.equal(cleared.phase, 'clean')
  assert.equal(cleared.dirty, false)
  assert.equal(cleared.revision, 7)
  assert.equal(restored.value.goal, 'Modification en cours de reprise', 'L’effacement ne doit pas modifier le brouillon restauré')
})

test('Brouillon : clearDraft peut reprendre la dernière valeur et la dernière révision du serveur', () => {
  const edited = editDraft(createDraft(savedConfig(), { revision: 4 }), { ...savedConfig(), repo: 'old/repo' })
  const latest = { ...savedConfig(), repo: 'new/repo', goal: 'Nouvel objectif du serveur' }
  const rebased = clearDraft(edited, { saved: latest, revision: 5 })

  assert.equal(rebased.phase, 'clean')
  assert.equal(rebased.dirty, false)
  assert.equal(rebased.revision, 5)
  assert.deepEqual(rebased.base, latest)
  assert.deepEqual(rebased.value, latest)
  assert.equal(edited.value.repo, 'old/repo')
})

test('Brouillon : les valeurs fournies à l’édition sont copiées pour isoler le brouillon des changements externes', () => {
  const changes = savedConfig()
  const edited = editDraft(createDraft(savedConfig()), changes)
  changes.filters.labels[0] = 'changed'
  changes.goal = 'changed'
  assert.equal(edited.value.filters.labels[0], 'bug')
  assert.equal(edited.value.goal, 'Traiter les nouveautés')
})

test('Brouillon : revenir à une valeur équivalente rétablit clean, indépendamment de l’ordre des clés', () => {
  const draft = createDraft({ a: 1, b: { c: 2 } }, {
    value: { b: { c: 2 }, a: 1 },
  })
  assert.equal(draft.phase, 'clean')
  assert.equal(draft.dirty, false)
})

test('Brouillon : une révision, un état ou des données de fusion invalides sont refusés', () => {
  assert.throws(() => createDraft({}, { revision: -1 }), /revision/)
  assert.throws(() => createDraft({}, { revision: 1.5 }), /revision/)
  assert.throws(() => editDraft(null, {}), /createDraft/)
  assert.throws(() => clearDraft({}), /createDraft/)
})
