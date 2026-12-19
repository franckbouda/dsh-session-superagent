// Windows resserre les ACL avec icacls ; POSIX utilise chmod 0600. La branche Windows simule aussi
// POSIX, pour couvrir l’implémentation réelle.
import { execFileSync } from 'node:child_process'
import { tempDir } from './fixtures/tmpdir.mjs'
import { rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const ORDINARY_GROUP_SIDS = ['S-1-5-11', 'S-1-5-32-545', 'S-1-1-0']

function withPlatform(platform, fn) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    return fn()
  } finally {
    Object.defineProperty(process, 'platform', descriptor)
  }
}

function currentWindowsSid() {
  const systemRoot = process.env.SystemRoot || process.env.windir
  assert.ok(systemRoot, 'Windows doit fournir SystemRoot')
  // N’utilise pas le /usr/bin/whoami de Git Bash ; le SID est en ASCII, donc insensible à la page de code locale.
  const whoami = join(systemRoot, 'System32', 'whoami.exe')
  const out = execFileSync(whoami, ['/user', '/fo', 'csv', '/nh'], { encoding: 'buffer', timeout: 15000 }).toString('latin1')
  const sid = out.match(/\bS-\d+(?:-\d+)+\b/i)?.[0]
  assert.ok(sid, 'whoami doit renvoyer le SID de l’utilisateur courant :' + out)
  return sid
}

function aclEvidence(file) {
  const icacls = execFileSync('icacls', [file], { encoding: 'buffer', timeout: 15000 }).toString('latin1')
  // La relecture icacls sert de preuve par commande réelle ; les ACE structurées ne dépendent ni
  // des noms de groupes anglais, ni des alias SDDL, ni de la langue d’affichage.
  // Le lanceur de CI utilise parfois PowerShell 7 dont le répertoire de
  // modules est incompatible avec Windows PowerShell. Lire les ACE par .NET
  // sans charger Get-Acl et faire échouer le test si la lecture échoue.
  const shell = join(process.env.SystemRoot || process.env.windir, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const data = execFileSync(shell, [
    '-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference = 'Stop'
     $acl = [System.IO.File]::GetAccessControl($env:DSH_SUPERAGENT_ACL_TEST_FILE)
     foreach ($ace in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
       [Console]::WriteLine(('{0}|{1}|{2}' -f $ace.IdentityReference.Value, $ace.AccessControlType, $ace.FileSystemRights))
     }`,
  ], {
    encoding: 'latin1', timeout: 15000,
    env: { ...process.env, DSH_SUPERAGENT_ACL_TEST_FILE: file },
  }).trim()
  assert.ok(data, 'La liste de contrôle d’accès ne peut pas être vide')
  const aces = data.split(/\r?\n/).map(line => {
    const [Sid, AccessControlType, FileSystemRights] = line.split('|')
    assert.match(Sid, /^S-\d+(?:-\d+)+$/i)
    assert.match(AccessControlType, /^(Allow|Deny)$/)
    assert.ok(FileSystemRights)
    return { Sid, AccessControlType, FileSystemRights }
  })
  return { icacls, aces }
}

function assertOnlyCurrentUser(file) {
  const userSid = currentWindowsSid()
  const { icacls, aces } = aclEvidence(file)
  assert.ok(aces.some((ace) => ace.AccessControlType === 'Allow' && ace.FileSystemRights === 'FullControl' && ace.Sid === userSid), 'L’utilisateur courant doit avoir un FullControl explicite :' + icacls + '\n' + JSON.stringify(aces))
  for (const sid of ORDINARY_GROUP_SIDS) {
    assert.ok(!aces.some((ace) => ace.Sid === sid), `Ne doit rester aucun grant/deny pour ${sid} : ${icacls}\n${JSON.stringify(aces)}`)
  }
}

function seedOrdinaryGroupAces(file) {
  const userSid = currentWindowsSid()
  execFileSync('icacls', [
    file, '/inheritance:r', '/grant:r', `*${userSid}:F`,
    '*S-1-5-11:(M)', '*S-1-5-32-545:(RX)', '*S-1-1-0:(RX)',
  ], { stdio: 'ignore', timeout: 15000 })
  execFileSync('icacls', [
    file, '/deny', '*S-1-5-11:(W)', '*S-1-5-32-545:(W)', '*S-1-1-0:(W)',
  ], { stdio: 'ignore', timeout: 15000 })

  const { icacls, aces } = aclEvidence(file)
  for (const sid of ORDINARY_GROUP_SIDS) {
    assert.ok(aces.some((ace) => ace.AccessControlType === 'Allow' && ace.Sid === sid), `Le cas inverse doit préposer un grant pour ${sid} : ${icacls}`)
    assert.ok(aces.some((ace) => ace.AccessControlType === 'Deny' && ace.Sid === sid), `Le cas inverse doit préposer un deny pour ${sid} : ${icacls}`)
  }
}

test('Permissions du fichier d’identifiants resserrées sur « l’utilisateur courant seulement »', async () => {
  const { __test } = await import('../lib/index.js')
  const dir = tempDir('zhuli-acl-')
  const file = join(dir, 'secrets.json')
  try {
    writeFileSync(file, '{"token":"x"}')
    const mode = __test.hardenSecretsFile(file)
    if (process.platform === 'win32') {
      assert.equal(mode, 'win32-acl', 'Windows devrait suivre le chemin icacls')
      assertOnlyCurrentUser(file)

      const simulated = withPlatform('linux', () => __test.hardenSecretsFile(file))
      assert.equal(simulated, 'posix-0600', 'La simulation POSIX devrait suivre le chemin chmod 0600')
      assert.equal(process.platform, 'win32', 'Doit restaurer le descripteur process.platform')
    } else {
      assert.equal(mode, 'posix-0600', 'POSIX devrait suivre le chemin chmod 0600')
      assert.equal(statSync(file).mode & 0o777, 0o600, 'Seul le propriétaire devrait pouvoir lire et écrire')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Après avoir préposé des grant/deny de groupes ordinaires, tout est aussi retiré', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Réservé aux ACL Windows')
    return
  }
  const { __test } = await import('../lib/index.js')
  const dir = tempDir('zhuli-acl-seeded-')
  const file = join(dir, 'secrets.json')
  try {
    writeFileSync(file, '{"token":"x"}')
    seedOrdinaryGroupAces(file)
    assert.equal(__test.hardenSecretsFile(file), 'win32-acl')
    assertOnlyCurrentUser(file)
  } finally {
    // Un refus d’écriture volontaire peut subsister si une assertion échoue.
    // Rétablir l’héritage du fichier temporaire avant son nettoyage.
    execFileSync('icacls', [file, '/reset'], { stdio: 'ignore', timeout: 15000 })
    rmSync(dir, { recursive: true, force: true })
  }
})
