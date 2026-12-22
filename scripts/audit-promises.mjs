// Exiger la concordance entre les descriptions effectivement exposées à DSH et le guide.
import { readFileSync } from 'node:fs'
import { describeToolFr } from '../lib/tool-descriptions-fr.js'
import { buildContract } from './contract.mjs'

const matrix = readFileSync(new URL('../docs/regles-des-outils.fr.md', import.meta.url), 'utf8')
const promises = [
  ['Idempotence', 'watch_start', /réutilise la veille/i],
  ['Lecture seule', 'repo_here', /lecture seule/i],
  ['Une version acquittée ne réveille plus la session', 'watch_ack', /ne provoquera plus de réveil/i],
  ['Identifiants jamais affichés', 'github', /identifiants restent dans le plugin/i],
  ['Intervalle par défaut', 'watch_start', /60 par défaut/i],
  ['Écritures GitLab confirmées', 'gitlab', /confirmation explicite/i],
]

const brand = { defaultAckLabels: { github: 'traité', gitee: 'traite', gitlab: 'traité' } }
const { tools } = await buildContract()
const docs = new Map()
for (const tool of tools) {
  const definition = describeToolFr(tool.name, brand)
  if (!definition?.description || tool.params.some(p => !definition.parameters[p])) {
    throw new Error('Description incomplète pour ' + tool.name)
  }
  docs.set(tool.name, [definition.description, ...Object.values(definition.parameters)].join(' '))
}
console.log(docs.size + ' outils vérifiés.')
for (const [label, name, test] of promises) {
  const ok = matrix.includes(label) && test.test(docs.get(name) || '')
  console.log((ok ? 'PASS ' : 'FAIL ') + label + ' (' + name + ')')
  if (!ok) process.exitCode = 1
}
