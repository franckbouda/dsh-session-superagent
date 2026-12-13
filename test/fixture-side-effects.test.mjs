// chaque `.mjs` sous `test/` est exécuté comme cas par `node --test` (la découverte de tests de Node reconnaît par défaut
// `test/**/*.{js,mjs,cjs}`). Dès qu’un helper / fixture a un effet de bord au **niveau supérieur**, il est donc
// exécuté « sans paramètres » une fois par suite de tests complète.
//
// ce garde-fou vient d’un incident réel (2026-12-03, machine locale) :
//   `test/fixtures/inbox-worker.mjs` se croyant « worker lancé par execFile »,
//   lisait directement `process.argv[2..4]`. Exécuté nu : tag = 'undefined', count = 10,
//   il écrivait donc dix **événements fantômes non routés** `pundefined-0`…`pundefined-9` dans
//   `~/.dsh/state/session-superagent/watchers.json` (fichier d’état réel),
//   `seenCount` montait jusqu’à 45 — le panneau de l’utilisateur affichait d’un coup 10 « événements dont personne ne s’occupe ».
//   et la suite complète passait encore à 1640/1640 comme d’habitude, sans aucune alerte.
//
// le critère n’est pas « lire le code pour voir s’il y a des effets de bord » (on ne le voit pas), mais **le lancer vraiment sans paramètres**,
// pour voir s’il écrit quelque chose dans le répertoire d’état.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

/** tous les scripts de test/ (fixtures/ compris) autres que *.test.mjs — ce sont eux qui sont exécutés nus comme cas. */
function helperScripts(dir = HERE, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (name === 'node_modules') continue
    if (name.endsWith('.test.mjs')) continue
    if (name.endsWith('.mjs')) { out.push(full); continue }
    // un niveau de répertoire comme fixtures/
    if (!name.includes('.')) helperScripts(full, out)
  }
  return out
}

const SCRIPTS = helperScripts()

test('les scripts helper de test/, exécutés nus, ne doivent rien écrire dans le répertoire d’état', () => {
  assert.ok(SCRIPTS.length >= 5, 'trop peu de scripts helper trouvés (la logique de parcours des répertoires a-t-elle changé ?) : ' + SCRIPTS.length)
  const dirty = []
  for (const script of SCRIPTS) {
    const dir = tempDir('zhuli-naked-')
    const res = spawnSync(process.execPath, [script], {
      cwd: ROOT,
      // le répertoire d’état doit pointer explicitement vers un répertoire temporaire : l’« écriture » est ainsi observable, au lieu de tomber dans l’état réel
      env: { ...process.env, DSH_SUPERAGENT_STATE: dir, DSH_SUPERAGENT_OFFLINE: '1', DSH_SUPERAGENT_NO_POLL: '1' },
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
    })
    const files = existsSync(dir) ? readdirSync(dir) : []
    if (files.length > 0) {
      let subjects = []
      const stateFile = join(dir, 'watchers.json')
      if (existsSync(stateFile)) {
        try {
          const state = JSON.parse(readFileSync(stateFile, 'utf8'))
          subjects = (state.unrouted || []).map((row) => row.subject)
        } catch { /* un JSON invalide compte aussi comme sale */ }
      }
      dirty.push(relative(ROOT, script) + ' → a écrit ' + files.join(',')
        + (subjects.length > 0 ? ' (événements fantômes : ' + subjects.slice(0, 3).join(',') + '…)' : ''))
    }
    // le code de sortie doit aussi être normal : un crash à l’exécution nue devient lui aussi un rouge dans la suite complète
    assert.equal(res.status, 0, relative(ROOT, script) + ' code de sortie à l’exécution nue ' + res.status
      + ' : ' + String(res.stderr || '').slice(0, 300))
  }
  assert.deepEqual(dirty, [],
    'ces helper polluent l’état quand node --test les exécute nus : soit ajouter un garde de paramètres (sortie en 0 sans argv), '
    + ' soit les sortir du répertoire test/ : ' + dirty.join(' | '))
})

test('le garde du worker d’inbox concurrent doit lui-même rester en place (pour éviter que quelqu’un ne supprime le garde de paramètres)', () => {
  // le cas précédent est en boîte noire (le lancer pour voir s’il écrit sur le disque) ; celui-ci est en boîte blanche, pour garantir que la **cause** reste dans le fichier,
  // au cas où quelqu’un ne commenterait que la partie écriture disque en perdant le garde, plutôt que de voir le défaut réapparaître sous un autre angle la prochaine fois.
  const worker = readFileSync(join(HERE, 'fixtures', 'inbox-worker.mjs'), 'utf8')
  assert.match(worker, /process\.argv\[2\] === undefined/, 'sans paramètres, doit sortir immédiatement (sinon l’exécution nue prend undefined comme tag)')
  assert.match(worker, /assertTempStateDir/, 'il faut aussi le garde « le répertoire d’état doit être temporaire »')
})