import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyRepoScan, summarizeWatched } from '../lib/repo-scan.js'

// #103 : un dépôt laissé HORS quota (jamais interrogé — dépassement de limite) ne doit
// pas finir dans `failed` (réservé aux dépôts effectivement interrogés en erreur). Il est
// déjà compté séparément par `truncated`. `scanned` = le lot effectivement interrogé.

const conn = { total: 0, items: [] }

test('#103 : dépassement de quota seul — le dépôt hors quota n\'est pas dans failed', () => {
  const permissioned = ['a/one', 'b/two']
  const watched = new Map() // aucune veille → les deux non couverts
  const scan = { repos: { 'a/one': { issues: conn, prs: conn } }, missing: [] }
  const result = classifyRepoScan({ permissioned, watched, scan, viewer: 'me', scanned: ['a/one'] })
  assert.deepEqual(result.failed, [],
    "b/two laissé hors quota (jamais interrogé) → pas une erreur d'API → absente de failed")
})

test('#103 : quota + vraie erreur — failed ne contient que le dépôt interrogé en erreur', () => {
  const permissioned = ['a/one', 'b/two', 'c/three']
  const watched = new Map()
  // a/one interrogé mais en erreur (absent de scan.repos) ; b/two interrogé OK ; c/three hors quota.
  const scan = { repos: { 'b/two': { issues: conn, prs: conn } }, missing: [] }
  const result = classifyRepoScan({ permissioned, watched, scan, viewer: 'me', scanned: ['a/one', 'b/two'] })
  assert.deepEqual(result.failed, ['a/one'],
    'a/one interrogé en erreur → failed ; c/three hors quota → pas dans failed')
})

test('#103 : compatibilité — sans `scanned` (comportement antérieur), tout repo sans données est failed', () => {
  const permissioned = ['a/one', 'b/two']
  const watched = new Map()
  const scan = { repos: {}, missing: [] }
  const result = classifyRepoScan({ permissioned, watched, scan, viewer: 'me' })
  assert.deepEqual(result.failed, ['a/one', 'b/two'],
    'scanned omis → comportement antérieur (compatibilité) : les deux en failed')
})

// #102 : une veille GitLab (ou Gitee) ne doit pas masquer un dépôt GitHub homonyme —
// le scan watch_doctor (gh api graphql) est GitHub-spécifique ; seule une veille GitHub
// (ou une ancienne veille sans champ provider) doit compter pour la couverture.

test('#102 : veille GitLab/Gitee seule ne masque pas le dépôt GitHub homonyme', () => {
  // Scénario #102 : veille GitLab sur owner/one, dépôt GitHub homonyme owner/one.
  const gitlabOnly = summarizeWatched([{ repo: 'owner/one', provider: 'gitlab', kind: 'issue' }])
  assert.ok(!gitlabOnly.has('owner/one'),
    'veille GitLab seule → le dépôt GitHub homonyme nest PAS couvert (son issue externe est signalée)')
  const giteeOnly = summarizeWatched([{ repo: 'owner/one', provider: 'gitee', kind: 'issue' }])
  assert.ok(!giteeOnly.has('owner/one'), 'veille Gitee seule → idem (déjà le comportement antérieur)')
  // Trois dépôts homonymes : seule la veille GitHub couvre owner/one.
  const withGithub = summarizeWatched([
    { repo: 'owner/one', provider: 'gitlab', kind: 'issue' },
    { repo: 'owner/one', provider: 'gitee', kind: 'issue' },
    { repo: 'owner/one', provider: 'github', kind: 'issue' },
  ])
  assert.ok(withGithub.has('owner/one'), 'veille GitHub présente → le dépôt est couvert')
})

test('#102 : compatibilité — ancienne veille GitHub sans champ provider compte', () => {
  const map = summarizeWatched([{ repo: 'owner/legacy', kind: 'issue' }])
  assert.ok(map.get('owner/legacy'), 'veille sans provider (ancienne GitHub) → comptée comme GitHub')
  const mapGithub = summarizeWatched([{ repo: 'owner/gh', provider: 'github', kind: 'pr' }])
  assert.equal(mapGithub.get('owner/gh').hasPr, true, "provider github explicite → compté (PR)")
})
