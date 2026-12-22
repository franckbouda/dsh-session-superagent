// Nettoyer uniquement les répertoires temporaires créés par les outils du dépôt. Utiliser --dry pour les recenser
// sans les supprimer.
import { readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Tenir ces préfixes à jour avec les appels à mkdtemp des tests et des scripts.
const PREFIX = /^(superagent-|zhuli-|preflight-)/
const dry = process.argv.includes('--dry')
const root = tmpdir()
const names = readdirSync(root).filter((name) => PREFIX.test(name))

let removed = 0
let bytes = 0
for (const name of names) {
  const full = join(root, name)
  try {
    if (!statSync(full).isDirectory()) continue
    if (!dry) rmSync(full, { recursive: true, force: true })
    removed += 1
  } catch { /* Laisser les dossiers en cours d’utilisation. */ }
}

console.log((dry ? ' (simulation sans suppression)' : '') + 'Nettoyage de ' + removed + ' répertoires temporaires.' + root)
if (dry) for (const name of names.slice(0, 5)) console.log('  ' + name)
