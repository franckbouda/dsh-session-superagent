#!/usr/bin/env node
// Comparer les appels REST et GraphQL avant de modifier la stratégie d’interrogation. La commande node
// scripts/bench-api.mjs [propriétaire/dépôt] effectue des requêtes réelles avec gh.
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseGhInclude } from '../lib/gh-format.js'
import { isValidRepoName } from '../lib/repo-scan.js'

export function benchmarkApi(repo, { run = spawnSync, log = console.log } = {}) {
  if (!isValidRepoName(repo)) throw new Error('Dépôt attendu sous la forme propriétaire/nom.')
  const [owner, name] = repo.split('/')
  const gh = (args) => {
    const t0 = Date.now()
    const res = run('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    if (res.status !== 0) throw new Error('Échec de la mesure GitHub. Vérifiez gh auth status et les droits sur le dépôt.')
    return { ms: Date.now() - t0, stdout: res.stdout || '' }
  }
  const kb = (text) => (Buffer.byteLength(text) / 1024).toFixed(1) + ' Kio'

  log('Dépôt ' + repo)
  log('---')

  // Lecture REST avec les en-têtes pour retrouver l’ETag utilisé par le suivi.
  {
    const r = gh(['api', '--include', `repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=20`])
    const { body } = parseGhInclude(r.stdout)
    const items = JSON.parse(body)
    if (!Array.isArray(items)) throw new Error('La réponse REST ne contient aucune liste exploitable.')
    const count = items.length
    log(`Liste REST (20, --include) ${r.ms} ms, ${count} éléments, ${kb(r.stdout)}`)
  }

  // Lecture GraphQL incluant le dernier commentaire.
  {
    const q = 'query($o:String!,$n:String!){repository(owner:$o,name:$n){issues(first:20,orderBy:{field:UPDATED_AT,direction:DESC})'
      + '{nodes{number title state url author{login} labels(first:5){nodes{name}} assignees(first:5){nodes{login}}'
      + ' comments(last:1){totalCount nodes{author{login} createdAt}}}}}}'
    const r = gh(['api', 'graphql', '-f', 'query=' + q, '-F', 'o=' + owner, '-F', 'n=' + name])
    const items = JSON.parse(r.stdout)?.data?.repository?.issues?.nodes
    if (!Array.isArray(items)) throw new Error('La réponse GraphQL ne contient aucune liste exploitable.')
    const count = items.length
    log(`Liste GraphQL (20, dernier commentaire compris) ${r.ms} ms, ${count} éléments, ${kb(r.stdout)}`)
  }

  // Comparer les requêtes individuelles et groupées sur les premiers tickets disponibles, hors demandes de fusion.
  {
    const list = gh(['api', `repos/${repo}/issues?state=all&per_page=3`, '--jq', '.[] | select(.pull_request == null) | .number'])
    const numbers = String(list.stdout || '').split(String.fromCharCode(10)).map((v) => Number(v.trim())).filter(Boolean).slice(0, 3)
    if (numbers.length === 0) {
      log('Mesure des commentaires ignorée, aucun ticket.')
    } else {
      const t0 = Date.now()
      for (const n of numbers) gh(['api', `repos/${repo}/issues/${n}/comments?per_page=1&sort=created&direction=desc`, '--jq', '.[0].user.login'])
      const perItem = Date.now() - t0

      const aliases = numbers.map((n, i) => `i${i}: issue(number: ${n}) { number comments(last: 1) { nodes { author { login } createdAt } } }`).join(' ')
      const t1 = Date.now()
      gh(['api', 'graphql', '-f', 'query=query($o:String!,$n:String!){repository(owner:$o,name:$n){' + aliases + '}}', '-F', 'o=' + owner, '-F', 'n=' + name])
      const batch = Date.now() - t1
      log(`Lecture du dernier commentaire (${numbers.length} éléments) en série ${perItem} ms et en lot ${batch} ms`)
    }
  }
  log('---')
  log('Le flux principal emploie les ETag et évite de relire une réponse inchangée.')
  log('GraphQL doit réduire la durée totale et le nombre de requêtes pour justifier une migration.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.argv[2] || 'cli/cli'
  if (!isValidRepoName(repo)) {
    console.error('Usage  node scripts/bench-api.mjs propriétaire/dépôt')
    process.exitCode = 2
  } else {
    try { benchmarkApi(repo) } catch (error) {
      console.error(error instanceof SyntaxError ? 'Réponse JSON de GitHub illisible.' : error.message)
      process.exitCode = 1
    }
  }
}
