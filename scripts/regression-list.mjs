// Associer à chaque régression un défaut volontaire qui doit faire échouer le contrôle correspondant. Le moteur
// de scripts/regression-cases.mjs et la génération du guide partagent cette liste.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const CASES = [
  {
    name: 'Décompte des tests du README',
    label: 'Décompte des tests',
    files: ['README.md'],
    kb: 'readme-numbers-come-from-code.md',
    what: 'Fausser le nombre de tests dans le README.',
    fault: (root) => {
      const path = join(root, 'README.md')
      const original = readFileSync(path, 'utf8')
      const testCount = /(\d+)(?=\s+tests? unitaires?\b)/
      const claimed = original.match(testCount)?.[1]
      const broken = original.replace(testCount, '9999')
      writeFileSync(path, broken)
      return {
        restore: () => writeFileSync(path, original),
        check: ['scripts/audit-readme-tests.mjs', claimed || '0'],
      }
    },
  },
  {
    name: 'Phrase répétée',
    label: 'Textes dupliqués',
    files: ['client.js'],
    kb: 'recurring-theme-means-missing-check.md',
    what: 'Ajouter deux phrases françaises identiques au client.',
    fault: (root) => {
      const path = join(root, 'client.js')
      const original = readFileSync(path, 'utf8')
      const dup = 'Cette phrase est suffisamment longue pour détecter les répétitions.'
      const q = String.fromCharCode(39)
      const nl = String.fromCharCode(10)
      // Construire deux chaînes littérales identiques avec leurs guillemets. L’injection doit conserver un
      // JavaScript valide.
      const injected = nl + 'const ZZ_DUP = ' + q + dup + q + nl + 'const ZZ_DUP2 = ' + q + dup + q + nl
      writeFileSync(path, original + injected)
      return () => writeFileSync(path, original)
    },
    check: ['scripts/audit-duplicate-copy.mjs'],
  },
  {
    name: 'Fichier absent du paquet',
    label: 'Contenu du paquet',
    files: ['package.json'],
    kb: 'pack-check-both-directions.md',
    what: 'Retirer un fichier requis de la liste de publication.',
    fault: (root) => {
      const path = join(root, 'package.json')
      const original = readFileSync(path, 'utf8')
      const data = JSON.parse(original)
      // Retirer une entrée de la liste courante plutôt que de recopier une liste historique. Une ancienne version
      // du test supprimait ainsi des fichiers ajoutés au manifeste entre deux publications.
      data.files = data.files.filter((item) => item !== 'lib/gitee.js')
      writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
      return () => writeFileSync(path, original)
    },
    check: ['scripts/audit-pack.mjs'],
  },
  {
    name: 'Documentation des modes désynchronisée',
    label: 'Modes du preflight',
    files: ['docs/preflight-modes.md'],
    kb: 'cheap-mode-needs-a-contract.md',
    what: 'Introduire un écart dans le document des modes.',
    fault: (root) => {
      const path = join(root, 'docs', 'preflight-modes.md')
      const original = readFileSync(path, 'utf8')
      writeFileSync(path, original + '\nLigne ajoutée manuellement pour le test.\n')
      return () => writeFileSync(path, original)
    },
    check: ['scripts/render-preflight-modes.mjs', '--check'],
  },
  {
    name: 'Total inexact',
    label: 'Compteurs d’état',
    files: ['scripts/lib-counts.mjs'],
    kb: 'counters-must-partition.md',
    what: 'Forcer le nombre de veilles hors plage à zéro.',
    fault: (root) => {
      const path = join(root, 'client.js')
      const original = readFileSync(path, 'utf8')
      // Reproduire le défaut antérieur à 0.9.104 en forçant à zéro le compteur asynchrone des éléments inactifs.
      writeFileSync(path, original.replace('const dormant = byState.dormant', 'const dormant = 0'))
      return () => writeFileSync(path, original)
    },
    check: ['--test', '--test-name-pattern=Les quatre compteurs du haut', 'test/client.test.mjs'],
  },
]
