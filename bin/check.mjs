#!/usr/bin/env node
// Diagnostic local utilisable même si DSH ne peut pas charger le plugin et fournir watch_doctor.
// Vérifier le paquet, le dossier d’état et les permissions, puis éventuellement le port de l’hôte.
// npx dabou-dsh-superagent
// npx dabou-dsh-superagent check
// npx dabou-dsh-superagent check --port 65466
// Le code de sortie vaut 1 en cas d’erreur d’installation et 0 sinon.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverCopy } from '../lib/server-copy.js'

// Le dossier bin se trouve directement sous la racine du paquet.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
// L’option explicite précède le réglage de l’extension et la langue du système.
const localeFlag = args.indexOf('--locale')
const say = serverCopy(localeFlag >= 0 ? args[localeFlag + 1] : process.env.DSH_SUPERAGENT_LOCALE || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG)
const portArg = args.includes('--port') ? args[args.indexOf('--port') + 1] : process.env.DSH_PORT || 65466

const lines = []
let bad = 0
const ok = (text) => lines.push('OK   ' + text)
const warn = (text) => lines.push(say('fr.avertissement', text))
const fail = (text) => { lines.push('FAIL ' + text); bad += 1 }

// Contrôler la présence des fichiers indispensables au chargement.
const NEEDED = ['package.json', 'client.js', 'lib/index.js', 'lib/watch.js', 'cordis.patch.yml']
const missing = NEEDED.filter((rel) => !existsSync(join(ROOT, rel)))
if (missing.length > 0) fail(say('fr.fichiers_manquants_dans_installation_reinstallez_extension', missing.join(', ')))
else ok(say('fr.installation_complete_fichiers_requis_presents', NEEDED.length))

// Importer le module sans lancer DSH pour tester aussi les dépendances transitives.
// Le contrôle des fichiers principaux avait laissé passer l’absence de lib/body.js (#121).
try {
  await import(new URL('../lib/index.js', import.meta.url).href)
  ok(say('fr.modules_execution_chargeables_lib_index_chaine'))
} catch (error) {
  // Ne pas recopier le chemin absolu de la chaîne d’imports ni l’exception de Node.
  const file = error?.code === 'ERR_MODULE_NOT_FOUND' && /\/([\w.-]+\.[cm]?js)$/.exec(error.url)?.[1]
  fail(file ? say('fr.module_execution_manquant_casse_reinstallez_extension', file) : say('fr.echec_chargement_module'))
}

let version = '?'
let packageName = ''
try {
  const metadata = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  version = metadata.version
  if (typeof metadata.name === 'string') packageName = metadata.name
  ok(say('fr.version', version))
} catch {
  fail(say('fr.package_json_est_illisible_reinstallez_extension'))
}

// Vérifier la présence du répertoire d’état sans lire son contenu.
const stateDir = process.env.DSH_SUPERAGENT_STATE
  ? String(process.env.DSH_SUPERAGENT_STATE)
  : join(homedir(), '.dsh', 'state', 'session-superagent')
if (!existsSync(stateDir)) {
  warn(say('fr.aucun_repertoire_etat_sera_cree_lors', stateDir))
} else {
  const watchers = join(stateDir, 'watchers.json')
  if (!existsSync(watchers)) warn(say('fr.repertoire_etat_existe_aucune_veille_enregistree'))
  else {
    try {
      const state = JSON.parse(readFileSync(watchers, 'utf8'))
      const count = Object.keys(state.watchers || {}).length
      const enabled = Object.values(state.watchers || {}).filter((w) => w && w.enabled !== false).length
      ok(say('fr.veilles_configurees_veilles_actives', count, enabled))
    } catch {
      fail(say('fr.watchers_json_contient_json_invalide_sauvegardez'))
    }
  }
  const secrets = join(stateDir, 'secrets.json')
  if (existsSync(secrets)) {
    // Vérifier les permissions sans afficher les identifiants.
    let mode = ''
    try { mode = (statSync(secrets).mode & 0o777).toString(8) } catch {}
    ok(say('fr.fichier_identifiants_present_son_contenu_reste', mode ? say('fr.permissions', mode) : ''))
  } else {
    ok(say('fr.aucun_fichier_identifiants_separe_extension_utilise'))
  }
}

// La sonde du port reste facultative. Une installation peut encore n’être liée à aucun profil.
const port = Number(portArg)
const probe = async () => {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return warn(say('fr.port_sonde_invalide'))
  try {
    const res = await fetch('http://127.0.0.1:' + port + '/session-superagent/state', { signal: AbortSignal.timeout(2500) })
    if (res.status === 404) {
      const hint = packageName ? ` (dsh plugin --profile <p> add ${packageName})` : ''
      warn(say('fr.hote_joignable_sur_port_extension_absente', port, hint))
      return
    }
    if (!res.ok) {
      fail(say('fr.hote_renvoye_http_sur_port_dans', res.status, port))
      return
    }
    const body = await res.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) return warn(say('fr.reponse_sonde_illisible', port))
    const running = body.runningVersion || body.serverVersion || '?'
    ok(say('fr.hote_joignable_sur_port_version_chargee', port, running))
    if (version !== '?' && running !== version) {
      warn(say('fr.version_installee_version_chargee_redemarrez_hote', version, running))
    }
  } catch (error) {
    if (error?.name === 'SyntaxError') return warn(say('fr.reponse_sonde_illisible', port))
    const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    warn(say('fr.connexion_impossible_port_verifiez_hote_indiquez', port,
      timeout ? say('fr.delai_sonde_depasse') : say('fr.sonde_hote_injoignable')))
  }
}

await probe()

// Signaler les répertoires de travail isolés restants, sans les supprimer.
const zhuliDirs = []
try {
  for (const name of readdirSync(homedir())) {
    if (name !== 'projects') continue
  }
} catch {}
void zhuliDirs

console.log(lines.join('\n'))
console.log('---')
if (bad === 0) {
  console.log(say('fr.autodiagnostic_reussi_controles_reussis_avertissements', lines.filter((l) => l.startsWith('OK')).length, lines.filter((l) => l.startsWith(say('fr.avertissement_2'))).length))
} else {
  console.log(say('fr.echecs_consultez_les_lignes_fail_dessus', bad))
  process.exitCode = 1
}
