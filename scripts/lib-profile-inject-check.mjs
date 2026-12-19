// Issue #61 : l'autocontrôle du préflight ne doit pas dépendre d'un profil DSH installé.
//
// L'étape ⑬ de `scripts/verify-gates.mjs` injecte un import rompu dans `lib/index.js`
// puis lance `sync-profile.mjs --check`. Sans profil de test, une copie jetable propre
// échoue d'abord sur « profil manquant » (erreur de CONFIGURATION) au lieu de signaler
// l'import cassé — les deux signaux se confondaient. Ce module :
//   - `makeDisposableProfile` : construit UN profil jetable minimal (DSH_HOME temporaire)
//     à partir du dépôt courant via `sync-profile --repair` ;
//   - `runProfileCheck` : lance `sync-profile --check` contre CE profil ;
//   - `classifyProfileCheck` : distingue « import cassé » (liens rompus, code 2) de
//     « erreur de configuration » (profil absent/incomplet, code 1) et de « tout va bien ».
// Le contrôle de cohérence du profil INSTALLÉ de l'utilisateur reste, lui, facultatif.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Le script sync-profile est CELUI DU DÉPÔT QUI CONTIENT CE MODULE (cwd = racine cible),
// pas `root/scripts/` : les fixtures de test n'ont pas d'arbre scripts/ complet.
const SYNC_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'sync-profile.mjs')

export function classifyProfileCheck(code, out) {
  const text = String(out || '')
  // « liens rompus 0 » ne doit PAS passer pour un import cassé : compteur non nul OU code 2
  // (code réservé à l'import rompu par sync-profile : 1 = profil/config, 2 = liens rompus).
  if (/liens rompus\s*[1-9]\d*/i.test(text) || Number(code) === 2) return 'broken-import'
  if (Number(code) === 0) return 'ok'
  return 'config-error'
}

export function makeDisposableProfile({ root, home }) {
  // `sync-profile --repair` exige que le répertoire d'installation existe : on crée la
  // structure minimale du profil jetable (déclaration file:<racine>) avant de réparer.
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name
  const profDir = join(home, 'profiles', 'desktop')
  mkdirSync(join(profDir, 'node_modules', pkg), { recursive: true })
  writeFileSync(join(profDir, 'package.json'), JSON.stringify({ name: 'profile-desktop', dependencies: { [pkg]: 'file:' + root } }, null, 2), 'utf8')
  execFileSync(process.execPath, [SYNC_SCRIPT, '--repair'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return home
}

export function runProfileCheck({ root, home }) {
  try {
    const out = execFileSync(process.execPath, [SYNC_SCRIPT, '--check'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, DSH_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout || '') + String(error.stderr || '') }
  }
}

export function withDisposableProfile(root, fn) {
  const home = mkdtempSync(join(tmpdir(), 'zhuli-inject-'))
  try {
    return fn(home)
  } finally {
    try { rmSync(home, { recursive: true, force: true }) } catch { /* nettoyage facultatif */ }
  }
}
