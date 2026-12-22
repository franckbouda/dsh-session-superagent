#!/usr/bin/env node
// Ticket #59. Relever le quota GitHub autour des lectures conditionnelles du plugin.
// La commande reste en lecture seule par défaut. --write crée trois tickets et ajoute une étiquette au
// dernier ticket créé par cette mesure. Utiliser uniquement un dépôt de test réservé à cet effet.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseGhInclude } from '../lib/gh-format.js'
import { isValidRepoName } from '../lib/repo-scan.js'

const usage = 'Usage  node scripts/measure-poll-cost.mjs --repo propriétaire/dépôt [--write]'

// gh peut quitter avec un code non nul pour HTTP 304. Les en-têtes restent alors sur stdout.
// Le parseur du plugin accepte les lignes LF et CRLF sans lire un éventuel faux ETag dans le corps.
function conditionalRead(gh, path, etag) {
  const headers = etag ? ['-H', 'If-None-Match: ' + etag] : []
  let parsed
  try {
    parsed = parseGhInclude(gh(['--include', path, ...headers]))
  } catch (error) {
    parsed = parseGhInclude(error.stdout)
    if (!parsed.status && /\bHTTP\s+304\b/.test(String(error.stderr || ''))) parsed.status = 304
    if (parsed.status !== 304) throw new Error('Échec de la lecture des tickets GitHub.')
  }
  if (parsed.status !== 200 && !(etag && parsed.status === 304)) {
    throw new Error('Réponse GitHub inattendue pendant la mesure (HTTP ' + (parsed.status || 'inconnu') + ').')
  }
  return parsed
}

export function measurePollCost({ repo, write = false, run = execFileSync, log = console.log } = {}) {
  if (!isValidRepoName(repo) || typeof write !== 'boolean') throw new Error(usage)
  const gh = (argv) => run('gh', ['api', ...argv], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: 'pipe' })
  const rateRemaining = () => {
    try {
      const remaining = JSON.parse(gh(['rate_limit']))?.resources?.core?.remaining
      return Number.isSafeInteger(remaining) && remaining >= 0 ? remaining : null
    } catch { return null }
  }
  const issues = 'repos/' + repo + '/issues'
  const created = []
  const rows = []
  let etag = null

  function phase(name, fn) {
    const before = rateRemaining()
    const status = fn?.()
    const after = rateRemaining()
    const calls = before !== null && after !== null ? before - after : null
    rows.push({ phase: name, calls, remaining: after, status })
  }

  function cycle(label) {
    phase(label, () => {
      const response = conditionalRead(gh, issues + '?state=all&per_page=30', etag)
      if (response.status === 200) etag = response.etag
      else if (response.etag) etag = response.etag
      return response.status
    })
  }

  cycle('Lecture initiale')
  cycle('Lecture conditionnelle 1')
  cycle('Lecture conditionnelle 2')
  if (write) {
    phase('Création de trois tickets', () => {
      for (let i = 1; i <= 3; i += 1) {
        const response = gh([issues, '-X', 'POST', '-f', 'title=Mesure SuperAgent ' + i,
          '-f', 'body=Test du coût des requêtes GitHub de SuperAgent.'])
        const number = JSON.parse(response)?.number
        if (!Number.isSafeInteger(number) || number <= 0 || created.includes(number)) {
          throw new Error('Numéro de ticket créé absent ou invalide. Mesure interrompue.')
        }
        created.push(number)
        // Conserver les références même si une requête ultérieure échoue.
        log('Ticket de mesure créé dans ' + repo + ' #' + number)
      }
    })
  } else phase('Création simulée')
  cycle('Après création')
  if (write) {
    phase('Ajout de l’étiquette', () => {
      // Une création concurrente dans le dépôt ne doit jamais devenir la cible de cette écriture.
      const number = created.at(-1)
      gh([issues + '/' + number + '/labels', '-X', 'POST', '-f', 'labels[]=DSH - SuperAgent'])
      log('Étiquette ajoutée au ticket de mesure #' + number)
    })
  } else phase('Étiquetage simulé')
  cycle('Après étiquetage')
  etag = null
  cycle('Reprise sans ETag')

  log('| Phase | Appels par cycle | Quota restant | Statut HTTP |')
  log('|---|---|---|---|')
  for (const row of rows) log(`| ${row.phase} | ${row.calls ?? 'inconnu'} | ${row.remaining ?? 'inconnu'} | ${row.status ?? ''} |`)
  return { rows, created }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const write = args.includes('--write')
  const rest = args.filter((arg) => arg !== '--write')
  if (args.length !== (write ? 3 : 2) || rest[0] !== '--repo' || !isValidRepoName(rest[1])) {
    console.error(usage)
    process.exitCode = 2
  } else {
    try { measurePollCost({ repo: rest[1], write }) } catch (error) {
      // Les erreurs de gh peuvent contenir des informations de l’environnement local.
      console.error(error.code || error instanceof SyntaxError || error.status !== undefined
        ? 'Mesure GitHub interrompue. Vérifiez gh auth status et les droits sur le dépôt.'
        : error.message)
      process.exitCode = 1
    }
  }
}
