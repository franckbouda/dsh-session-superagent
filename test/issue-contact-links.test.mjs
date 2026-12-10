import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/tmpdir.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CHECK = 'scripts/check-docs.mjs'
const CONFIG = '.github/ISSUE_TEMPLATE/config.yml'
const BASE = 'https://github.com/franckbouda/dsh-session-superagent/blob/main/'

test('#126 : le contrôle documentaire détecte un lien d’assistance sans destination', () => {
  const root = tempDir('zhuli-issue-links-')
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(join(root, '.github/ISSUE_TEMPLATE'), { recursive: true })
  cpSync(join(ROOT, CHECK), join(root, CHECK))
  mkdirSync(join(root, 'docs/kb'), { recursive: true })
  const articles = ['a', 'b', 'c'].map((name) => '[Fiche ' + name + '](' + name + '.md)')
  for (const name of ['a', 'b', 'c']) writeFileSync(join(root, 'docs/kb', name + '.md'), '# Fiche\n')
  writeFileSync(join(root, 'docs/kb/README.md'), [
    '# Index', '**3 fiches**', '| Recette | 3 |', 'Pour commencer, ' + articles.join(', ') + '.',
    '## Recette', ...articles.map((link) => '- ' + link), '',
  ].join('\n'))
  writeFileSync(join(root, 'SETUP.md'), '# Installation\n')
  const checkLink = (url) => {
    writeFileSync(join(root, CONFIG), 'blank_issues_enabled: true\ncontact_links:\n  - name: Installation\n    url: ' + url + '\n    about: Guide\n')
    return spawnSync(process.execPath, [CHECK], { cwd: root, encoding: 'utf8' })
  }
  const invalid = checkLink(BASE + 'SETUP.fr.md')
  assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr)
  assert.match(invalid.stdout, /ISSUE_TEMPLATE\/config\.yml.*SETUP\.fr\.md/)
  const valid = checkLink('"' + BASE + 'SETUP.md" # lien interne')
  assert.equal(valid.status, 0, valid.stdout + valid.stderr)
  assert.match(valid.stdout, /PASS Liens d’assistance/)
})
