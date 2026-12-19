// Test de validité de ui-audit lui-même.
//
// Pourquoi c’est nécessaire : le groupe B en double aveugle a signalé que deux
// détections de ui-audit sont **auto-certificatrices** —
// ① « Couleurs en dur » : PORTED_CSS est exclu en bloc ; y injecter un
//    hex donne donc un compte de détection toujours à 0 ;
// ② « Variables DSH inconnues » : l’ensemble officiel est extrait de notre
//    propre PORTED_CSS ; l’y écrire d’abord fait passer l’auto-certification.
// Une porte auto-certifiante est plus dangereuse que l’absence de porte : elle donne
// le faux signal « 11/11 parfait ». Ici, on verrouille que la détection marche vraiment.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tempDir } from './fixtures/tmpdir.mjs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Exécute ui-audit dans une copie temporaire et retourne le résultat de la ligne
 * « Couleurs en dur ». Un répertoire temporaire plutôt que le vrai dépôt :
 * un test de porte ne doit jamais polluer l’arbre de travail.
 */
function runAuditWith(mutateClient) {
  // Utilise le tempDir unifié du dépôt : preflight vérifie que « les tests ne doivent pas créer leur propre répertoire temporaire »
  const dir = tempDir('zhuli-uiaudit-')
  try {
    const docsDir = join(dir, 'docs')
    mkdirSync(docsDir, { recursive: true })
    copyFileSync(join(ROOT, 'docs', 'design-system.fr.md'), join(docsDir, 'design-system.fr.md'))
    const scriptsDir = join(dir, 'scripts')
    mkdirSync(scriptsDir, { recursive: true })
    const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')
    writeFileSync(join(dir, 'client.js'), mutateClient(clientSrc), 'utf8')
    copyFileSync(join(ROOT, 'scripts', 'ui-audit.mjs'), join(scriptsDir, 'ui-audit.mjs'))
    let out = ''
    try {
      out = execFileSync(process.execPath, [join(dir, 'scripts', 'ui-audit.mjs')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      out = String((error && error.stdout) || '') + String((error && error.stderr) || '')
    }
    return out
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Extrait le statut et le chiffre d’un élément donné dans la sortie de ui-audit. */
function pick(output, label) {
  const line = output.split('\n').find((l) => l.includes(label))
  if (!line) return null
  const m = line.match(/(PASS|FAIL|SKIP)\s+\S.*?\s+(\d+)\s+cible/)
  return { raw: line.trim(), status: m ? m[1] : (line.includes('FAIL') ? 'FAIL' : 'PASS'), count: m ? Number(m[2]) : null }
}

test('ui-audit : sur du code propre, les couleurs en dur valent 0 (la baseline ne doit pas échouer d’elle-même)', () => {
  const out = runAuditWith((src) => src)
  const row = pick(out, 'Couleurs en dur')
  assert.ok(row, 'La ligne « Couleurs en dur » doit exister : ' + out.slice(0, 400))
  assert.equal(row.count, 0, 'Un client.js non modifié doit valoir 0 : ' + row.raw)
})

test('ui-audit : un hex injecté dans PORTED_CSS doit être détecté (c’était un angle mort)', () => {
  // Régression clé : l’implémentation d’origine exclut PORTED_CSS en bloc ; injecter dedans donnait une détection toujours à 0
  const out = runAuditWith((src) => {
    const at = src.indexOf('const PORTED_CSS = "')
    assert.ok(at > 0, 'client.js doit contenir PORTED_CSS')
    const anchor = src.indexOf('dt-', at)
    const inject = '.dt-hub3-probe { color: ' + String.fromCharCode(35) + 'ff00aa; } '
    return src.slice(0, anchor) + inject + src.slice(anchor)
  })
  const row = pick(out, 'Couleurs en dur')
  assert.ok(row, 'La ligne « Couleurs en dur » doit exister')
  assert.ok(row.count >= 1, 'L’hex injecté dans PORTED_CSS doit être détecté, obtenu ' + row.count + ' : ' + row.raw)
})

test('ui-audit : la couleur du masque mask-image ne compte pas comme couleur en dur (la remplacer par un token casserait)', () => {
  const out = runAuditWith((src) => src)
  const row = pick(out, 'Couleurs en dur')
  assert.equal(row.count, 0, 'Le #000 dans mask-image est une valeur requise par le masque, il ne doit pas être compté : ' + row.raw)
})

test('ui-audit : la liste blanche des tokens fabriqués ne peut pas reposer sur PORTED seul', () => {
  // Dans l’implémentation d’origine, officialTokens venait entièrement de PORTED_CSS ; écrire un token inexistant dans un style maison qui atterrit dans PORTED faisait passer l’auto-certification.
  // Désormais la liste blanche accepte aussi « les familles de préfixes officiels de forme valide », mais une clé mal orthographiée doit toujours être signalée.
  const out = runAuditWith((src) => {
    // Glisser dans la zone maison (hors PORTED) un token manifestement non officiel
    const at = src.indexOf('const PORTED_CSS = "')
    const end = src.indexOf('";', at) + 2
    const inject = 'const PROBE_CSS = `.dt-probe { color: var(' + String.fromCharCode(45, 45) + 'dsw-alias-totally-made-up-999); }`\n'
    return src.slice(0, end) + '\n' + inject + src.slice(end)
  })
  const row = pick(out, 'Variables DSH inconnues')
  assert.ok(row, 'La ligne « Variables DSH inconnues » doit exister : ' + out.slice(0, 400))
  assert.ok(row.count >= 1, 'Le token inventé doit être détecté, obtenu ' + row.count + ' : ' + row.raw)
})
