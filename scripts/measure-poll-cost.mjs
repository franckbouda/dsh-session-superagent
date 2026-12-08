#!/usr/bin/env node
// Issue #59 : mesure le coût des polls sur un repo DÉDIÉ (GitHub), pattern conditionnel ETag
// identique à celui du plugin (GET conditionné + If-None-Match).
//
// Phases mesurées : baseline (200 plein), steady (304 attendus avec ETag en cache),
// burst (rafale d'événements), ack (acquittement), restart (reprise après « redémarrage » :
// ETag vidé). Appels/cycle = delta X-RateLimit-Remaining autour de chaque phase ;
// 304/page = statuts relevés par cycle ; quota = remaining avant/après.
//
// Usage : node scripts/measure-poll-cost.mjs --repo owner/name [--write]
//   --write active les phases à écritures réelles (3 commentaires + 1 label sur le repo dédié)
//   — sans lui, lecture seule (reçus d'écriture absents, phase burst/ack simulées en lecture).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const args = process.argv.slice(2)
const repoAt = args.indexOf('--repo')
const repo = repoAt >= 0 ? args[repoAt + 1] : ''
const WRITE = args.includes('--write')
if (!repo || repo.includes(' ')) {
  console.error('usage: node scripts/measure-poll-cost.mjs --repo owner/name [--write]')
  process.exit(2)
}

const GH = (argv, opts = {}) => execFileSync('gh', ['api', ...argv], { encoding: 'utf8', maxBuffer: 1 << 26, ...opts })
const GH_RAW = (argv) => {
  // --include : en-têtes + corps ; le séparateur peut être CRLF (坑 #3 du AGENTS.md).
  // gh sort en NON-ZÉRO sur 304 (« gh: HTTP 304 ») alors que les en-têtes sont dans stdout :
  // on le capture au lieu de laisser le cycle conditionné planter.
  let out = ''
  let failed = null
  try {
    out = execFileSync('gh', ['api', '--include', ...argv], { encoding: 'utf8', maxBuffer: 1 << 26 })
  } catch (error) {
    failed = error
    const so = error.stdout
    out = Array.isArray(so) ? so.join('') : String(so || '')
  }
  const sep = out.indexOf(String.fromCharCode(13) + String.fromCharCode(13)) >= 0
    ? out.indexOf(String.fromCharCode(13) + String.fromCharCode(13))
    : out.indexOf(String.fromCharCode(10) + String.fromCharCode(10))
  const head = sep < 0 ? out : out.slice(0, sep)
  let status = Number((head.match(/HTTP\/[0-9.]+\s+(\d{3})/) || [])[1] || 0)
  if (!status && failed) {
    const m = String(failed.stderr || '').match(/HTTP\s+(\d{3})/) || String(failed.message || '').match(/\b(\d{3})\b/)
    status = Number((m || [])[1] || 0)
  }
  const etag = (head.match(/etag:\s*([^\r\n]+)/i) || [])[1]?.trim() || null
  return { status, etag }
}
const rateRemaining = () => {
  try { return Number(JSON.parse(GH(['rate_limit'])).resources.core.remaining) } catch { return null }
}

const dir = join(tmpdir(), 'zhuli-poll-cost-' + process.pid)
mkdirSync(dir, { recursive: true })
const etagFile = join(dir, 'etag.txt')
const rows = []
const receipts = []

function phase(name, fn) {
  const before = rateRemaining()
  const extra = fn()
  const after = rateRemaining()
  rows.push({ phase: name, calls: before !== null && after !== null ? before - after : null, remaining_after: after, ...(extra || {}) })
}

function conditionalCycle(label) {
  phase(label, () => {
    const headers = []
    if (existsSync(etagFile)) headers.push('-H', 'If-None-Match: ' + readFileSync(etagFile, 'utf8').trim())
    const r = GH_RAW(['repos/' + repo + '/issues?state=all&per_page=30', ...headers])
    if (r.etag) writeFileSync(etagFile, r.etag)
    return { status: r.status }
  })
}

try {
  conditionalCycle('baseline (plein, pas d\'ETag)')
  conditionalCycle('steady-1 (ETag en cache)')
  conditionalCycle('steady-2 (ETag en cache)')
  if (WRITE) {
    phase('burst (3 commentaires réels)', () => {
      for (let i = 1; i <= 3; i += 1) {
        const url = GH(['repos/' + repo + '/issues', '-X', 'POST', '-f', 'title=e2e burst ' + i, '-f', 'body=issue #59 receipt ' + i]).match(/html_url[^\n]*/)
        receipts.push('comment-issue:' + i)
      }
      return {}
    })
    conditionalCycle('post-burst (détection changement)')
    phase('ack (label réel)', () => {
      const issue = JSON.parse(GH(['repos/' + repo + '/issues?state=all&per_page=1&sort=created&direction=desc']))[0]
      if (issue) {
        GH(['repos/' + repo + '/issues/' + issue.number + '/labels', '-X', 'POST', '-f', 'labels[]=' + encodeURIComponent('DSH - SuperAgent')])
        receipts.push('label:' + issue.number)
      }
      return {}
    })
    conditionalCycle('post-ack')
  } else {
    phase('burst (simulé : lecture seule)', () => ({}))
    conditionalCycle('post-burst (simulé)')
    phase('ack (simulé : lecture seule)', () => ({}))
    conditionalCycle('post-ack (simulé)')
  }
  rmSync(etagFile)
  conditionalCycle('restart (ETag vidé = reprise)')
  console.log('| phase | appels/cycle | remaining après | statut |')
  console.log('|---|---|---|---|')
  for (const r of rows) console.log(`| ${r.phase} | ${r.calls} | ${r.remaining_after} | ${r.status ?? ''} |`)
  if (receipts.length) console.log('reçus écritures réelles : ' + receipts.join(', '))
  console.log('quota core remaining final : ' + rateRemaining())
} finally {
  rmSync(dir, { recursive: true, force: true })
}
