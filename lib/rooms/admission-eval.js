// L’autorisation relève exclusivement de la règle d’admission. L’évaluation supplémentaire
// n’est appelée qu’en présence d’une décision explicite d’acceptation.

const DISPOSITIONS = new Set(['accept', 'reject', 'unknown'])
const DEFAULT_TIMEOUT_MS = 30_000

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function invalidResult(stage) {
  const error = new TypeError(`${stage} doit renvoyer accept, reject, unknown ou un objet contenant allowed, allow ou disposition.`)
  error.name = 'AdmissionResultError'
  error.code = stage === 'gate' ? 'GATE_INVALID_RESULT' : 'ASSESSMENT_INVALID_RESULT'
  return error
}

function normalizeDecision(value, stage) {
  let disposition

  if (value === null || value === undefined) {
    disposition = 'unknown'
  } else if (typeof value === 'boolean') {
    disposition = value ? 'accept' : 'reject'
  } else if (typeof value === 'string' && DISPOSITIONS.has(value)) {
    disposition = value
  } else if (isObject(value)) {
    if (value.disposition !== undefined) {
      if (!DISPOSITIONS.has(value.disposition)) throw invalidResult(stage)
      disposition = value.disposition
    } else {
      const hasAllowed = Object.hasOwn(value, 'allowed')
      const hasAllow = Object.hasOwn(value, 'allow')
      if (!hasAllowed && !hasAllow) throw invalidResult(stage)
      const allowed = hasAllowed ? value.allowed : value.allow
      if (allowed === null || allowed === undefined) disposition = 'unknown'
      else if (typeof allowed === 'boolean') disposition = allowed ? 'accept' : 'reject'
      else throw invalidResult(stage)
    }
  } else {
    throw invalidResult(stage)
  }

  const suppliedReason = isObject(value) && typeof value.reason === 'string'
    ? value.reason.trim()
    : ''
  return {
    disposition,
    reason: suppliedReason || `${stage}-${disposition}`,
  }
}

function errorResult(error, fallbackCode) {
  return {
    name: String(error && error.name || 'Error'),
    message: String(error && error.message || error || 'Erreur inconnue'),
    code: String(error && error.code || fallbackCode),
  }
}

function unknownDecision(stage, reason) {
  return { disposition: 'unknown', reason }
}

function completeResult(stage, gate, assessment, error = null) {
  const terminal = stage === 'gate' ? gate : assessment
  return {
    stage,
    disposition: terminal.disposition,
    reason: terminal.reason,
    gate: { ...gate },
    assessment: assessment ? { ...assessment } : null,
    error,
  }
}

function failedResult(stage, reason, gate, assessment, error, fallbackCode) {
  const failed = unknownDecision(stage, reason)
  return completeResult(
    stage,
    stage === 'gate' ? failed : gate,
    stage === 'assessment' ? failed : assessment,
    errorResult(error, fallbackCode),
  )
}

function timeoutError(timeoutMs) {
  const error = new Error(`L’évaluation a dépassé le délai de ${timeoutMs} ms.`)
  error.name = 'TimeoutError'
  error.code = 'ASSESSMENT_TIMEOUT'
  return error
}

// Exécuter les deux étapes. La limite de temps de la seconde est de 30 secondes par défaut.
// Une valeur nulle désactive cette limite.
export async function evaluateAdmission({
  candidate = null,
  gate,
  assessment,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  timers = globalThis,
} = {}) {
  if (typeof gate !== 'function') throw new TypeError('evaluateAdmission exige une fonction gate.')
  const budget = Number(timeoutMs)
  if (!Number.isFinite(budget) || budget < 0) {
    throw new TypeError('Pour evaluateAdmission, timeoutMs doit être un nombre fini supérieur ou égal à zéro.')
  }

  let gateDecision
  try {
    gateDecision = normalizeDecision(await gate(candidate), 'gate')
  } catch (error) {
    const invalid = error && error.name === 'AdmissionResultError'
    return failedResult(
      'gate',
      invalid ? 'gate-invalid' : 'gate-error',
      null,
      null,
      error,
      'GATE_ERROR',
    )
  }

  // Un refus ou une décision inconnue ne donne jamais accès à la seconde étape.
  if (gateDecision.disposition !== 'accept') {
    return completeResult('gate', gateDecision, null)
  }

  if (typeof assessment !== 'function') {
    return failedResult(
      'assessment',
      'assessment-error',
      gateDecision,
      null,
      new TypeError('Après acceptation par gate, evaluateAdmission exige une fonction assessment.'),
      'ASSESSMENT_ERROR',
    )
  }

  const controller = new AbortController()
  let timer = null
  try {
    const pending = Promise.resolve().then(() => assessment(candidate, {
      signal: controller.signal,
      gate: { ...gateDecision },
    }))

    let rawAssessment
    if (budget === 0) {
      rawAssessment = await pending
    } else {
      const expired = new Promise((resolve, reject) => {
        timer = timers.setTimeout(() => {
          const error = timeoutError(budget)
          controller.abort(error)
          reject(error)
        }, budget)
      })
      rawAssessment = await Promise.race([pending, expired])
    }

    const assessmentDecision = normalizeDecision(rawAssessment, 'assessment')
    return completeResult('assessment', gateDecision, assessmentDecision)
  } catch (error) {
    const reason = error && error.code === 'ASSESSMENT_TIMEOUT'
      ? 'assessment-timeout'
      : error && error.name === 'AdmissionResultError'
        ? 'assessment-invalid'
        : 'assessment-error'
    return failedResult('assessment', reason, gateDecision, null, error, 'ASSESSMENT_ERROR')
  } finally {
    if (timer !== null) timers.clearTimeout(timer)
  }
}
