// Les conseils du panneau doivent rester courts et proposer une action ou signaler une reprise automatique.
import { classifyGhError } from '../lib/gh-format.js'

const LIMIT = 60
const ACTIONS = ['Exécutez', 'Vérifiez', 'Patientez', 'Attendez', 'Lancez', 'Nouvel essai automatique']

const SAMPLES = [
  ['auth', 'HTTP 401: Bad credentials'],
  ['ratelimit', 'HTTP 403: API rate limit exceeded'],
  ['gateway', 'HTTP 502: Bad Gateway'],
  ['nogh', 'gh: command not found'],
  ['notfound', 'HTTP 404: Not Found'],
  ['network', 'Get "https://api.github.com/x": EOF'],
  ['other', 'something totally unexpected'],
]

let failed = false
const seen = new Set()

console.log('Conseils pour ' + SAMPLES.length + ' catégories d’erreurs, limite de ' + LIMIT + ' caractères.')
console.log('---')
for (const [want, sample] of SAMPLES) {
  const got = classifyGhError(sample)
  const hint = String(got.hint || '').replace(/^\(/, '').replace(/\)$/, '')
  const length = [...hint].length
  const action = ACTIONS.find((word) => hint.includes(word))
  const kindOk = got.kind === want
  const ok = length > 0 && length <= LIMIT && Boolean(action) && kindOk
  if (!ok) failed = true
  seen.add(got.kind)
  console.log((ok ? 'PASS ' : 'FAIL ') + got.kind.padEnd(10)
    + length + ' caractères, action = ' + (action || 'aucune')
    + (kindOk ? '' : ' catégorie attendue ' + want))
  if (!ok) console.log('      ' + hint)
}

console.log('---')
if (seen.size < 6) {
  failed = true
  console.log('FAIL Seulement ' + seen.size + ' catégories sur les 6 requises.')
} else {
  console.log('PASS ' + seen.size + ' catégories d’erreurs')
}
if (failed) process.exitCode = 1
