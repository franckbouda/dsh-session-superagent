// Rassembler les premières indications visibles dans six situations courantes.
import { readFileSync } from 'node:fs'
const lines = readFileSync(new URL('../client.js', import.meta.url), 'utf8').split('\n')
const examples = [
  ['Droits du dépôt', 'Lecture seule'],
  ['Session sans réponse', 'réveils consécutifs sans action'],
  ['Première activité', 'Aucun réveil pour l’instant'],
  ['Session indisponible', 'Le catalogue des sessions de DSH est indisponible'],
  ['Accès GitHub', 'gh CLI indisponible'],
  ['Dépôt archivé', 'est archivé et en lecture seule'],
]
for (const [name, text] of examples) {
  const line = lines.find(s => s.includes(text) && !s.trim().startsWith('//'))
  if (!line) process.exitCode = 1
  console.log(name + ' — ' + (line?.trim().slice(0, 220) ?? 'FAIL message introuvable'))
}
