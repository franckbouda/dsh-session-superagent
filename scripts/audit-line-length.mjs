// Chaque ligne de la démonstration et des sept réveils tient sur 120 caractères.
// Compter les points de code Unicode pour ne pas pénaliser les accents ni les emoji.
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = dirname(fileURLToPath(import.meta.url))
const limit = 120
const lines = []
for (const script of ['first-run.mjs', 'wake-samples.mjs']) {
  const output = execFileSync(process.execPath, [join(directory, script)], { encoding: 'utf8' })
  const sample = output.trimEnd().split(/\r?\n/)
  // Les deux sources sont obligatoires. L’une ne peut pas masquer la disparition de l’autre.
  if (sample.filter((line) => line.trim()).length < 5) {
    console.error('FAIL Moins de cinq lignes utiles dans ' + script)
    process.exitCode = 1
  }
  for (const [i, text] of sample.entries()) {
    lines.push({ script, line: i + 1, chars: [...text].length })
  }
}
const worst = lines.reduce((a, b) => a.chars >= b.chars ? a : b)
const over = lines.filter(({ chars }) => chars > limit)
console.log('Ligne la plus longue : ' + worst.chars + ' caractères dans ' + worst.script + ', ligne ' + worst.line)
if (over.length > 0) {
  console.error('FAIL Longueur supérieure à ' + limit + ' caractères sur ' + over.length + ' ligne(s)')
  for (const { script, line, chars } of over.slice(0, 5)) console.error(script + ':' + line + ' — ' + chars + ' caractères')
  process.exitCode = 1
} else if (!process.exitCode) {
  console.log('PASS ' + lines.length + ' lignes contrôlées, limite de ' + limit + ' caractères')
}
