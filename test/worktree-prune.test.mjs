// Forme rencontrée en réel : après un rmSync du répertoire orphelin, les fichiers de gestion git worktrees/<id>/ restent en place,
// si bien que `git worktree list` affiche sans cesse un répertoire qui n’existe plus.
// ce cas parcourt « supprimer le répertoire → prune → list propre » dans un vrai dépôt git.
import { execFileSync } from 'node:child_process'
import { tempDir } from './fixtures/tmpdir.mjs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' })

test('une fois le répertoire orphelin supprimé, git worktree prune nettoie proprement les enregistrements de gestion', () => {
  const root = tempDir('zhuli-prune-')
  try {
    git(root, ['init', '-q'])
    git(root, ['config', 'user.email', 't@t.t'])
    git(root, ['config', 'user.name', 't'])
    writeFileSync(join(root, 'a.txt'), 'x')
    git(root, ['add', '.'])
    git(root, ['commit', '-qm', 'init'])

    const wt = join(root, '.dsh-zhuli', 'one')
    mkdirSync(join(root, '.dsh-zhuli'), { recursive: true })
    git(root, ['worktree', 'add', '-q', '-b', 'zhuli/one', wt])
    assert.match(git(root, ['worktree', 'list']), /\.dsh-zhuli/, 'le worktree est créé')

    // simuler « le répertoire a été supprimé à la main, l’enregistrement de gestion reste »
    rmSync(wt, { recursive: true, force: true })
    assert.match(git(root, ['worktree', 'list']), /\.dsh-zhuli/, 'à ce stade, list affiche encore le répertoire qui n’existe plus (c’est le phénomène vu en réel)')

    git(root, ['worktree', 'prune'])
    assert.doesNotMatch(git(root, ['worktree', 'list']), /\.dsh-zhuli/, 'ce n’est qu’après le prune que list est propre')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
