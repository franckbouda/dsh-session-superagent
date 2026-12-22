import assert from 'node:assert/strict'
import test from 'node:test'

import { evaluateAdmission } from '../lib/rooms/admission-eval.js'

const gateAccept = { disposition: 'accept', reason: 'gate-accept' }
const noTimers = {
  setTimeout: () => { throw new Error('Un arrêt anticipé ne doit pas créer de minuterie.') },
  clearTimeout: () => {},
}

function manualTimers() {
  const state = { callback: null, delay: null, cleared: false }
  return {
    state,
    setTimeout(callback, delay) {
      state.callback = callback
      state.delay = delay
      return { id: 1 }
    },
    clearTimeout() {
      state.cleared = true
      state.callback = null
    },
    fire() {
      const callback = state.callback
      assert.equal(typeof callback, 'function', 'La minuterie doit être activée.')
      callback()
    },
  }
}

test('Admission : un reject déterministe du gate court-circuite ; un accept du modèle ne peut pas renverser', async () => {
  let modelCalls = 0
  const candidate = { id: 'trigger:1', body: 'do not run' }
  const before = structuredClone(candidate)
  const out = await evaluateAdmission({
    candidate,
    gate: () => ({ disposition: 'reject', reason: 'author-not-listed' }),
    assessment: async () => {
      modelCalls += 1
      return { disposition: 'accept', reason: 'model-overreach' }
    },
    timers: noTimers,
  })

  assert.deepEqual(out, {
    stage: 'gate',
    disposition: 'reject',
    reason: 'author-not-listed',
    gate: { disposition: 'reject', reason: 'author-not-listed' },
    assessment: null,
    error: null,
  })
  assert.equal(modelCalls, 0)
  assert.deepEqual(candidate, before, 'L’évaluation ne doit pas modifier l’entrée candidate')
})

test('Admission : gate unknown et retour invalide ne passent pas, et le modèle n’est pas appelé', async () => {
  let modelCalls = 0
  const assessment = async () => { modelCalls += 1; return 'accept' }
  const unknown = await evaluateAdmission({
    gate: () => ({ allowed: null, reason: 'policy-missing' }), assessment, timers: noTimers,
  })
  assert.equal(unknown.stage, 'gate')
  assert.equal(unknown.disposition, 'unknown')
  assert.equal(unknown.reason, 'policy-missing')
  assert.equal(unknown.error, null)

  const invalid = await evaluateAdmission({ gate: () => ({ allowed: 'yes' }), assessment, timers: noTimers })
  assert.equal(invalid.stage, 'gate')
  assert.equal(invalid.disposition, 'unknown')
  assert.equal(invalid.reason, 'gate-invalid')
  assert.equal(invalid.error.name, 'AdmissionResultError')
  assert.equal(invalid.error.code, 'GATE_INVALID_RESULT')
  assert.match(invalid.error.message, /gate doit renvoyer accept, reject, unknown/)
  assert.equal(modelCalls, 0)
})

test('Admission : après passage du gate, assessment accept donne le résultat complet à deux niveaux et nettoie la minuterie', async () => {
  const timers = manualTimers()
  let receivedSignal
  let receivedGate
  const out = await evaluateAdmission({
    candidate: { id: 'trigger:2' },
    gate: () => true,
    assessment: async (candidate, context) => {
      assert.equal(candidate.id, 'trigger:2')
      receivedSignal = context.signal
      receivedGate = context.gate
      return { disposition: 'accept', reason: 'actionable-request' }
    },
    timeoutMs: 50,
    timers,
  })

  assert.deepEqual(out, {
    stage: 'assessment',
    disposition: 'accept',
    reason: 'actionable-request',
    gate: gateAccept,
    assessment: { disposition: 'accept', reason: 'actionable-request' },
    error: null,
  })
  assert.deepEqual(receivedGate, gateAccept)
  assert.equal(receivedSignal.aborted, false)
  assert.equal(timers.state.delay, 50)
  assert.equal(timers.state.cleared, true)
  assert.equal(timers.state.callback, null)
})

test('Admission : assessment reject et unknown conservent chacun leur sémantique', async () => {
  const rejected = await evaluateAdmission({
    gate: () => ({ allowed: true, reason: 'listed-author' }),
    assessment: async () => ({ disposition: 'reject', reason: 'discussion-only' }),
    timeoutMs: 0,
  })
  assert.equal(rejected.stage, 'assessment')
  assert.equal(rejected.disposition, 'reject')
  assert.equal(rejected.reason, 'discussion-only')
  assert.deepEqual(rejected.gate, { disposition: 'accept', reason: 'listed-author' })
  assert.equal(rejected.error, null)

  const unknown = await evaluateAdmission({
    gate: () => true,
    assessment: async () => null,
    timeoutMs: 0,
  })
  assert.deepEqual(unknown, {
    stage: 'assessment',
    disposition: 'unknown',
    reason: 'assessment-unknown',
    gate: gateAccept,
    assessment: { disposition: 'unknown', reason: 'assessment-unknown' },
    error: null,
  })
})

test('Admission : une anomalie du gate rétrograde explicitement en unknown, sans avaler l’erreur ni atteindre le modèle', async () => {
  let modelCalls = 0
  const failure = new Error('policy store unavailable')
  failure.code = 'POLICY_DOWN'
  const out = await evaluateAdmission({
    gate: async () => { throw failure },
    assessment: async () => { modelCalls += 1; return 'accept' },
    timers: noTimers,
  })

  assert.equal(out.stage, 'gate')
  assert.equal(out.disposition, 'unknown')
  assert.equal(out.reason, 'gate-error')
  assert.deepEqual(out.gate, { disposition: 'unknown', reason: 'gate-error' })
  assert.equal(out.assessment, null)
  assert.deepEqual(out.error, { name: 'Error', message: 'policy store unavailable', code: 'POLICY_DOWN' })
  assert.equal(modelCalls, 0)
})

test('Admission : une anomalie du modèle rétrograde explicitement, en conservant le gate passé et l’erreur d’origine', async () => {
  const failure = new Error('model endpoint failed')
  failure.code = 'MODEL_DOWN'
  const out = await evaluateAdmission({
    gate: () => true,
    assessment: async () => { throw failure },
    timeoutMs: 0,
  })

  assert.equal(out.stage, 'assessment')
  assert.equal(out.disposition, 'unknown')
  assert.equal(out.reason, 'assessment-error')
  assert.deepEqual(out.gate, gateAccept)
  assert.deepEqual(out.assessment, { disposition: 'unknown', reason: 'assessment-error' })
  assert.deepEqual(out.error, { name: 'Error', message: 'model endpoint failed', code: 'MODEL_DOWN' })
})

test('Admission : un retour invalide du modèle ne fabrique pas un accept ; la raison d’erreur reste entièrement visible', async () => {
  const out = await evaluateAdmission({
    gate: () => true,
    assessment: async () => ({ disposition: 'definitely-accept' }),
    timeoutMs: 0,
  })

  assert.equal(out.stage, 'assessment')
  assert.equal(out.disposition, 'unknown')
  assert.equal(out.reason, 'assessment-invalid')
  assert.equal(out.error.name, 'AdmissionResultError')
  assert.equal(out.error.code, 'ASSESSMENT_INVALID_RESULT')
  assert.match(out.error.message, /assessment doit renvoyer accept, reject, unknown ou un objet contenant allowed, allow ou disposition/)
})

test('Admission : le timeout renvoie unknown + TimeoutError, émet l’annulation et nettoie la minuterie', async () => {
  const timers = manualTimers()
  let signal
  let rejectLate
  const pending = evaluateAdmission({
    gate: () => true,
    assessment: async (candidate, context) => {
      signal = context.signal
      return new Promise((resolve, reject) => { rejectLate = reject })
    },
    timeoutMs: 25,
    timers,
  })

  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(timers.state.delay, 25)
  timers.fire()
  const out = await pending

  assert.equal(out.stage, 'assessment')
  assert.equal(out.disposition, 'unknown')
  assert.equal(out.reason, 'assessment-timeout')
  assert.deepEqual(out.gate, gateAccept)
  assert.deepEqual(out.assessment, { disposition: 'unknown', reason: 'assessment-timeout' })
  assert.deepEqual(out.error, {
    name: 'TimeoutError',
    message: 'L’évaluation a dépassé le délai de 25 ms.',
    code: 'ASSESSMENT_TIMEOUT',
  })
  assert.equal(signal.aborted, true)
  assert.equal(timers.state.cleared, true)

  // Un reject tardif après le timeout doit aussi être pris en charge par Promise.race ; il ne doit pas devenir une promesse rejetée non gérée.
  rejectLate(new Error('late model failure'))
  await new Promise((resolve) => setImmediate(resolve))
})

test('Admission : gate passé mais port modèle manquant — rétrogradation explicite sans fail-open', async () => {
  const out = await evaluateAdmission({ gate: () => true, timeoutMs: 0 })
  assert.equal(out.stage, 'assessment')
  assert.equal(out.disposition, 'unknown')
  assert.equal(out.reason, 'assessment-error')
  assert.equal(out.error.code, 'ASSESSMENT_ERROR')
  assert.match(out.error.message, /Après acceptation par gate, evaluateAdmission exige une fonction assessment/)
})
