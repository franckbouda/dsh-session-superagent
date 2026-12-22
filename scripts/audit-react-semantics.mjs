// Détecter les écarts entre les doubles de test et React. React réserve key et le retire des props, ce qui
// rendait un choix de section inopérant dans l’application alors que l’aperçu fonctionnait.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const rawClient = readFileSync(join(ROOT, 'client.js'), 'utf8')
// Les commentaires peuvent citer props.key pour expliquer cette erreur.
const stripComments = (text) => text
  .split(String.fromCharCode(10))
  .map((line) => {
    const at = line.indexOf('//')
    return at >= 0 && !/'.*\/\//.test(line.slice(0, at)) ? line.slice(0, at) : line
  })
  .join(String.fromCharCode(10))
const client = stripComments(rawClient)
const harness = readFileSync(join(ROOT, 'test', 'fixtures', 'panel-harness.mjs'), 'utf8')

const findings = []

// ① props.key / node.props.key
for (const match of client.matchAll(/\.props\s*\.\s*key\b/g)) {
  const line = client.slice(0, match.index).split('\n').length
  findings.push({ kind: 'props.key', line, text: 'client.js:' + line })
}
// Rechercher également les accès à la clé par crochets.
for (const match of client.matchAll(/\.props\s*\[\s*['"]key['"]\s*\]/g)) {
  const line = client.slice(0, match.index).split('\n').length
  findings.push({ kind: 'props.key', line, text: 'client.js:' + line })
}

// Repérer les écritures directes dans les propriétés reçues et via Object.assign.
for (const match of client.matchAll(/\.props\s*\.\s*[A-Za-z_$][\w$]*\s*=(?!=)/g)) {
  const line = client.slice(0, match.index).split('\n').length
  findings.push({ kind: 'Modification des propriétés', line, text: 'client.js:' + line })
}
for (const match of client.matchAll(/Object\.assign\(\s*[A-Za-z_$][\w$]*\.props/g)) {
  const line = client.slice(0, match.index).split('\n').length
  findings.push({ kind: 'Modification des propriétés', line, text: 'client.js:' + line })
}

// Le double de React doit extraire key des propriétés.
const stripsKey = /const\s*\{\s*key\s*,\s*\.\.\.rest\s*\}\s*=\s*props/.test(harness)

console.log('Analyse de client.js (' + Math.round(client.length / 1024) + ' ko) et du banc de test')
console.log('---')

let bad = 0
if (findings.length === 0) {
  console.log('PASS Aucune dépendance à props.key ni modification des propriétés.')
} else {
  for (const item of findings) {
    console.log('FAIL ' + item.kind + ' à la ligne ' + item.text + ' (React retire key et gèle les propriétés)')
  }
  bad += 1
}

if (stripsKey) {
  console.log('PASS Le banc retire la clé comme React.')
} else {
  console.log('FAIL Le banc conserve la clé dans les propriétés.')
  bad += 1
}

if (bad > 0) process.exitCode = 1
