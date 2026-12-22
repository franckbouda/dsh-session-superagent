// Reproduire dans un dépôt Git temporaire le cycle de vie d’une copie de travail isolée. Créer le dossier, y
// modifier un fichier, valider la branche, puis retirer le dossier. Ce scénario local fonctionne sans DSH.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { staleWorktrees } from '../lib/watch.js'

const steps = []
let failed = 0
const step = (name, ok, detail) => {
  steps.push({ name, ok, detail })
  if (!ok) failed += 1
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' ' + detail : ''))
}

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
const tryGit = (cwd, args) => {
  try {
    return { ok: true, out: git(cwd, args) }
  } catch (error) {
    return { ok: false, out: String((error && error.stdout) || '') + String((error && error.stderr) || '') }
  }
}

const root = mkdtempSync(join(tmpdir(), 'zhuli-iso-'))
const repo = join(root, 'repo')
const isoDir = join(repo, '.dsh-zhuli', 'zhuli-demo')
const branch = 'zhuli/demo'

try {
  // Préparer un dépôt minimal.
  execFileSync('git', ['init', '-q', repo], { windowsHide: true })
  git(repo, ['config', 'user.name', 'zhuli'])
  git(repo, ['config', 'user.email', 'zhuli@example.invalid'])
  writeFileSync(join(repo, 'README.md'), '# demo\n')
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-qm', 'init'])
  step('Dépôt temporaire prêt', existsSync(join(repo, '.git')), repo)

  // Créer une copie de travail avec les arguments utilisés par le plugin.
  const added = tryGit(repo, ['worktree', 'add', isoDir, '-b', branch])
  step('Création de la copie isolée', added.ok && existsSync(isoDir), added.ok ? isoDir.replace(root, '<tmp>') : added.out.slice(0, 120))

  // Modifier le fichier dans cette copie et valider sur sa branche.
  if (added.ok) {
    writeFileSync(join(isoDir, 'README.md'), '# demo\n\nCorrection du ticket nº 42\n')
    git(isoDir, ['add', '-A'])
    git(isoDir, ['commit', '-qm', 'fix: #42'])
    const log = git(isoDir, ['log', '--oneline', '-1']).trim()
    step('Édition et validation dans la copie', log.includes('#42'), log)
    const mainUntouched = readFileSync(join(repo, 'README.md'), 'utf8') === '# demo\n'
    step('Dépôt principal intact', mainUntouched, mainUntouched ? 'README.md inchangé' : 'Le dépôt principal a changé.')
  }

  // Retirer la copie puis sa branche.
  const removed = tryGit(repo, ['worktree', 'remove', '--force', isoDir])
  const listed = git(repo, ['worktree', 'list']).trim().split(String.fromCharCode(10))
  step('Retrait de la copie', removed.ok && !existsSync(isoDir), listed.length + ' copies')
  // git worktree remove conserve la branche. Vérifier également l’effacement explicite avec branch -D.
  const branchBefore = git(repo, ['branch', '--list', branch]).trim()
  const del = tryGit(repo, ['branch', '-D', branch])
  const branchAfter = git(repo, ['branch', '--list', branch]).trim()
  step('Branche conservée après retrait de la copie', Boolean(branchBefore) && branchAfter !== branchBefore, branchBefore.replace(/^\s*/, ''))
  step('Suppression explicite de la branche', del.ok && !branchAfter, del.ok ? branch + ' supprimée' : del.out.slice(0, 100))

  // Donner huit entrées à la fonction de rétention et vérifier qu’elle conserve les cinq plus récentes.
  const now = Date.now()
  const entries = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ name: 'wt' + i, mtimeMs: now - i * 60_000 }))
  const stale = staleWorktrees(entries, { now, keepMs: 3 * 86400_000, keepCount: 5 })
  step('Retrait des trois plus anciennes copies', stale.length === 3, stale.map((e) => e.name).join(','))

  // Après suppression manuelle d’un dossier de travail, vérifier que git worktree prune retire la référence
  // orpheline.
  const orphan = join(repo, '.dsh-zhuli', 'zt-ghost')
  git(repo, ['worktree', 'add', orphan, '-b', 'zhuli/ghost'])
  rmSync(orphan, { recursive: true, force: true })
  git(repo, ['worktree', 'prune'])
  const after = git(repo, ['worktree', 'list'])
  step('Répertoire orphelin détaché après nettoyage', !after.includes('zt-ghost'), after.trim().split(String.fromCharCode(10)).length + ' copies')
} finally {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch { /* Un dossier encore utilisé ne change pas le résultat du test. */ }
}

console.log('---')
console.log(failed === 0 ? 'PASS Isolation, ' + steps.length + ' étapes réussies' : 'FAIL ' + failed + ' étapes en échec')
if (failed > 0) process.exitCode = 1
