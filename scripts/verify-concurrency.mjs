// Reproduire dans un dépôt temporaire deux sessions modifiant le même fichier dans des copies de travail
// distinctes. Vérifier l’indépendance des répertoires avant intégration et le conflit attendu quand les deux
// branches modifient la même zone.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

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

const root = mkdtempSync(join(tmpdir(), 'zhuli-conc-'))
const repo = join(root, 'repo')
const wtA = join(repo, '.dsh-zhuli', 'zhuli-a')
const wtB = join(repo, '.dsh-zhuli', 'zhuli-b')
const shared = 'src/shared.txt'

try {
  execFileSync('git', ['init', '-q', repo], { windowsHide: true })
  git(repo, ['config', 'user.name', 'zhuli'])
  git(repo, ['config', 'user.email', 'zhuli@example.invalid'])
  execFileSync('git', ['-C', repo, 'config', 'core.autocrlf', 'false'], { windowsHide: true })
  mkdirSync(dirname(join(repo, shared)), { recursive: true })
  writeFileSync(join(repo, shared), 'line1\nline2\nline3\n')
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-qm', 'init'])
  const base = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
  step('Dépôt temporaire prêt', existsSync(join(repo, '.git')), repo.replace(root, '<tmp>') + ' (branche principale ' + base + ')')

  // Créer une copie de travail par session et y modifier le même fichier.
  git(repo, ['worktree', 'add', wtA, '-b', 'zhuli/a'])
  git(repo, ['worktree', 'add', wtB, '-b', 'zhuli/b'])
  step('Deux copies de travail isolées', existsSync(wtA) && existsSync(wtB), 'zhuli/a + zhuli/b')

  // Comme le plugin, ajouter .dsh-zhuli/ aux exclusions locales de Git pour garder un état propre.
  const excludePath = join(repo, '.git', 'info', 'exclude')
  const NL = String.fromCharCode(10)
  const excludeText = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : ''
  if (!excludeText.includes('.dsh-zhuli/')) {
    writeFileSync(excludePath, excludeText + (excludeText.endsWith(NL) || excludeText === '' ? '' : NL) + '.dsh-zhuli/' + NL)
  }
  const dirty = tryGit(repo, ['status', '--porcelain']).out.trim()
  step('.dsh-zhuli reste hors de git status', dirty === '', dirty === '' ? 'État propre' : dirty.slice(0, 80))

  writeFileSync(join(wtA, shared), 'line1\nModification A\nline3\n')
  writeFileSync(join(wtB, shared), 'line1\nModification B\nline3\n')
  const a = readFileSync(join(wtA, shared), 'utf8')
  const b = readFileSync(join(wtB, shared), 'utf8')
  step('Éditions indépendantes du même fichier', a !== b && a.includes('Modification A') && b.includes('Modification B'), 'Contenus A et B distincts')

  // Après le commit de A, la branche et le contenu du dossier de B doivent rester inchangés.
  git(wtA, ['add', '-A'])
  git(wtA, ['commit', '-qm', 'A modifie shared'])
  const bHead = git(wtB, ['log', '--oneline', '-1']).trim()
  const bStillMine = readFileSync(join(wtB, shared), 'utf8').includes('Modification B')
  step('La validation A laisse B intacte', bStillMine, bHead)

  git(wtB, ['add', '-A'])
  git(wtB, ['commit', '-qm', 'B modifie shared'])
  const aHash = git(wtA, ['rev-parse', 'HEAD']).trim()
  const bHash = git(wtB, ['rev-parse', 'HEAD']).trim()
  step('Deux validations indépendantes', aHash !== bHash, aHash.slice(0, 8) + ' vs ' + bHash.slice(0, 8))

  // Les deux branches modifient les mêmes lignes. Leur intégration successive doit exposer le conflit malgré
  // l’isolation des répertoires.
  git(repo, ['checkout', '-q', base])
  const mergeA = tryGit(repo, ['merge', '--no-ff', 'zhuli/a', '-m', 'merge A'])
  const mergeB = tryGit(repo, ['merge', '--no-ff', 'zhuli/b', '-m', 'merge B'])
  step('Première fusion réussie', mergeA.ok, mergeA.ok ? 'zhuli/a intégrée' : mergeA.out.slice(0, 100))
  step('Seconde fusion en conflit sur la même ligne', !mergeB.ok && /CONFLICT|conflict/i.test(mergeB.out), mergeB.ok ? 'Conflit attendu absent' : 'Conflit détecté')
  if (!mergeB.ok) {
    const status = tryGit(repo, ['merge', '--abort'])
    step('Après abandon du conflit le dépôt est propre', status.ok && !tryGit(repo, ['status', '--porcelain']).out.trim(), status.ok ? 'Fusion annulée' : status.out.slice(0, 100))
  }
} finally {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch { /* Un dossier encore utilisé ne change pas le résultat du test. */ }
}

console.log('---')
console.log(failed === 0 ? 'PASS Isolation concurrente, ' + steps.length + ' étapes réussies' : 'FAIL ' + failed + ' étapes en échec')
if (failed > 0) process.exitCode = 1
