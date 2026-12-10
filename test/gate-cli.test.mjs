// #119 : la CLI dsh-gate doit signaler une couche de configuration en JSON invalide
// (code 2 documenté), sans casser le comportement normal d'une couche facultative absente.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../packages/dsh-gate/bin/gate.mjs', import.meta.url))

function runGate(args, env) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, DSH_SUPERAGENT_OFFLINE: '1', ...env } })
}

test('#119 : .superagent/gates.json en JSON invalide → la CLI sort en 2 avec diagnostic (texte et JSON)', () => {
  const repo = mkdtempSync(join(tmpdir(), 'gate119-'))
  const user = mkdtempSync(join(tmpdir(), 'gate119-user-'))
  try {
    mkdirSync(join(repo, '.superagent'), { recursive: true })
    // JSON tronqué (accolade fermante manquante) → erreur de syntaxe au chargement.
    writeFileSync(join(repo, '.superagent', 'gates.json'), '{"version":1,"rules":[]', 'utf8')
    const body = join(repo, 'body.txt')
    writeFileSync(body, 'texte à tester', 'utf8')
    const base = ['--trigger', 'issue.reply', '--body-file', body, '--repo', repo]
    const env = { DSH_GATE_USER_CONFIG: join(user, 'gates.json') }
    const text = runGate(base, env)
    assert.equal(text.status, 2, 'couche JSON invalide → code 2')
    assert.match(text.stderr, /gate:/, 'diagnostic sur stderr (mode texte)')
    const json = runGate([...base, '--json'], env)
    assert.equal(json.status, 2, 'mode JSON → code 2 lui aussi')
    assert.match(json.stderr, /gate:/, 'diagnostic sur stderr (mode JSON)')
    assert.match(json.stdout, /"ok": false/, 'erreur propagée dans la sortie JSON')
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(user, { recursive: true, force: true }) }
})

test('#119 : couches facultatives absentes (project et local) → comportement normal, pas de code 2', () => {
  const repo = mkdtempSync(join(tmpdir(), 'gate119b-'))
  const user = mkdtempSync(join(tmpdir(), 'gate119b-user-'))
  try {
    // Aucun .superagent/gates.json ni gates.local.json ; config utilisateur isolée (absente).
    const body = join(repo, 'body.txt')
    writeFileSync(body, 'texte propre', 'utf8')
    const res = runGate(['--trigger', 'issue.reply', '--body-file', body, '--repo', repo], { DSH_GATE_USER_CONFIG: join(user, 'gates.json') })
    assert.notEqual(res.status, 2, 'couche absente ≠ erreur de configuration (pas de code 2)')
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(user, { recursive: true, force: true }) }
})
