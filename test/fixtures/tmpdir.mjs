// Créer les répertoires temporaires des tests et les enregistrer pour le nettoyage en fin de processus. Les
// appels épars à mkdtemp avaient laissé plus d’un millier de dossiers sur un poste de développement.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const made = []

process.on('exit', () => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch { /* Un dossier encore utilisé sera repris par clean-tmp. */ }
  }
})

export function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}

// Avant une écriture, confirmer que DSH_SUPERAGENT_STATE désigne un dossier temporaire. Une variable absente
// pourrait faire écrire un scénario dans l’état réel du profil utilisateur, comme l’a révélé l’audit T30.
export function assertTempStateDir(where = '') {
  const dir = String(process.env.DSH_SUPERAGENT_STATE || '')
  if (!dir) {
    throw new Error('DSH_SUPERAGENT_STATE absent. Écriture refusée dans le profil personnel.' + (where ? ' (' + where + ')' : ''))
  }
  const home = String(process.env.USERPROFILE || process.env.HOME || '')
  if (home && dir.startsWith(home) && !dir.includes('Temp') && !dir.includes('tmp')) {
    throw new Error('DSH_SUPERAGENT_STATE pointe vers un répertoire utilisateur. Écriture refusée dans ' + dir + (where ? ' (' + where + ')' : ''))
  }
  return dir
}
