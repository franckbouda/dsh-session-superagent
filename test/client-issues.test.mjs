// Issues #20 / #50 / #51 / #52 — correctifs client.js (release 0.0.3).
//
// #20 passe par le harness réel (loadClient expose l'id du module) ; les trois autres
// testent des helpers purs extraits du source (client.js est UMD : pas d'import possible).
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadClient } from './fixtures/panel-harness.mjs'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const SRC = readFileSync(join(ROOT, 'client.js'), 'utf8')

/** Extrait un bloc de source par décompte d'accolades (littéraux objet inclus). */
function extractBlock(marker) {
  const start = SRC.indexOf(marker)
  assert.ok(start >= 0, 'bloc introuvable : ' + marker)
  let depth = 0
  for (let i = start + marker.length - 1; i < SRC.length; i += 1) {
    if (SRC[i] === '{') depth += 1
    else if (SRC[i] === '}') {
      depth -= 1
      if (depth === 0) return SRC.slice(start, i + 1)
    }
  }
  throw new Error('accolades non fermées : ' + marker)
}

function extractFunction(name) {
  const sig = SRC.indexOf('function ' + name + '(')
  assert.ok(sig >= 0, 'fonction introuvable : ' + name)
  const open = SRC.indexOf('{', sig)
  assert.ok(open > sig, 'accolade ouvrante introuvable : ' + name)
  let depth = 0
  for (let i = open; i < SRC.length; i += 1) {
    if (SRC[i] === '{') depth += 1
    else if (SRC[i] === '}') {
      depth -= 1
      if (depth === 0) return SRC.slice(sig, i + 1)
    }
  }
  throw new Error('accolades non fermées : ' + name)
}

test('#20 : le module navigateur s\'enregistre sous le nom du paquet publié', () => {
  const client = loadClient()
  assert.equal(client.id, 'dabou-dsh-superagent', 'l\'id du module doit suivre le nom npm publié (manifeste hôte)')
})

test('#50 : la route canonique reste sondée et les candidates sont dédupliquées', () => {
  const routeCandidates = new Function(extractFunction('routeCandidates') + '; return routeCandidates')()
  const canonical = '/session-superagent'
  // Direction 1 : BASE déjà dérivé vers /r2 → la canonique doit rester en tête.
  const fromDerived = routeCandidates(canonical, canonical + '/r2')
  assert.equal(fromDerived[0], canonical)
  assert.ok(fromDerived.includes(canonical + '/r2'), 'l\'ancien préfixe doit aussi être sondé')
  assert.equal(new Set(fromDerived).size, fromDerived.length, 'pas de doublon')
  // Direction 2 : retour à la canonique → plus aucun /rN fantôme en double.
  const fromCanonical = routeCandidates(canonical, canonical)
  assert.equal(fromCanonical[0], canonical)
  assert.equal(new Set(fromCanonical).size, fromCanonical.length)
  assert.ok(fromCanonical.includes(canonical + '/r8'))
  assert.equal(fromCanonical.length, 8, 'canonique + r2..r8 = 8 candidates')
})

test('#51 : seule la méthode idempotente autorise la relance automatique', () => {
  const isIdempotentMethod = new Function(extractFunction('isIdempotentMethod') + '; return isIdempotentMethod')()
  for (const init of [undefined, {}, { method: 'GET' }, { method: 'head' }, { method: 'OPTIONS' }]) {
    assert.equal(isIdempotentMethod(init), true, 'idempotent attendu : ' + JSON.stringify(init))
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post']) {
    assert.equal(isIdempotentMethod({ method }), false, 'mutation : ' + method)
  }
  // Câblage : le catch de transport doit rejeter la relance AVANT discoverBase pour les mutations.
  const catchBlock = SRC.slice(SRC.indexOf('} catch (error) {', SRC.indexOf('res = await fetch(BASE + path, init)')))
  const idempotentGate = catchBlock.indexOf('isIdempotentMethod(init)')
  const replay = catchBlock.indexOf('await discoverBase()')
  assert.ok(idempotentGate >= 0 && replay >= 0 && idempotentGate < replay, 'la garde d\'idempotence doit précéder la relance')
  assert.ok(/failure\.resultUnknown = true/.test(catchBlock), 'mutation au résultat incertain : erreur « résultat inconnu », pas de rejeu')
})

test('#52 : le français est une locale de première classe dans MODULAR_VIEW_TEXT', () => {
  const catalog = new Function(extractBlock('const MODULAR_VIEW_TEXT = {').replace('const MODULAR_VIEW_TEXT =', 'return'))()
  assert.ok(catalog.fr, 'le catalogue fr doit exister')
  // Inventaire complet des textes du volet, y compris les choix en cas de conflit.
  const expected = [
    'active adoptAction adoptServer adoptServerMessage all assigned assignment attempts',
    'back cancel clear clearFailed clearSearch confirm conflictMessage',
    'createdAt currentTicket dirty discard draft draftUnknown draftValue',
    'emptyDraft endReason ended endedAt execution executionIdle executionIntro executionUnknown',
    'executorRunning failed filterEmpty firstRunDraft firstRunRecords flush gone',
    'health healthEmpty healthUnknown history identifiers internalId invalidJson',
    'keepLocal localDraft localKept maxWorkers no none number open openSession',
    'openTriggers ordinal outbox outboxEmpty outboxUnknown pauseMessage pauseProcessing',
    'paused pending phase problem processingPaused queued records',
    'recordsEmpty recordsUnknown replaceAction replaceBusy replaceDraft replaceMessage replaceTitle repository resume resumeMessage resumeProcessing resumeTitle',
    'resumes revision running save saveFailed saving searchPlaceholder',
    'sending sent serverDraft session stateDir states status stop',
    'stopMessage stopTitle tab total unknown unsaved updatedAt',
    'waiting waitingForTickets workdir yes',
  ].join(' ').split(' ')
  assert.deepEqual(Object.keys(catalog), ['fr'])
  assert.deepEqual(Object.keys(catalog.fr).sort(), expected)
  assert.deepEqual(Object.keys(catalog.fr.states).sort(), 'assigned clean editing ended error failed gone open paused pending ready sending sent starting unknown waiting'.split(' '))
  assert.equal(catalog.fr.tab, 'Salles')
  assert.equal(catalog.fr.serverDraft(7), 'Version du serveur · révision 7')
  assert.match(catalog.fr.replaceMessage(7), /remplacera la révision 7/)
  assert.match(catalog.fr.localKept, /« Enregistrer ma version » sous le champ/)
  assert.equal(catalog.fr.replaceTitle, 'Remplacer le brouillon')
  assert.equal(catalog.fr.adoptAction, 'Adopter')
  assert.equal(catalog.fr.replaceAction, 'Remplacer')
  assert.equal(catalog.fr.replaceBusy, 'Enregistrement du brouillon en cours…')
  assert.match(catalog.fr.localDraft(6), /Votre texte local · révision de départ 6/)
  assert.deepEqual([catalog.fr.records, catalog.fr.outbox, catalog.fr.assignment, catalog.fr.revision],
    ['Liste des tickets', 'Boîte d’envoi', 'Attribution', 'Révision'])
  const modularCopy = new Function('MODULAR_VIEW_TEXT', extractFunction('modularCopy').replace(/\n    /g, '\n') + '; return modularCopy')(catalog)
  for (const locale of ['fr', 'fr-FR', 'fr_CA', 'FR', 'fr-CA']) {
    assert.equal(modularCopy(locale), catalog.fr, 'locale fr attendue : ' + locale)
  }
  assert.equal(modularCopy('en'), catalog.fr)
  assert.equal(modularCopy('en-US'), catalog.fr)
  assert.equal(modularCopy('zh'), catalog.fr)
  assert.equal(modularCopy('de'), catalog.fr, 'repli sur le français pour les autres langues')
})

test('#51 e2e : le serveur a appliqué la mutation avant la perte de la réponse — aucun rejeu', async () => {
  const isIdempotentMethod = new Function(extractFunction('isIdempotentMethod') + '; return isIdempotentMethod')()
  const server = { applied: 0, calls: 0, discover: 0 }
  // Serveur simulé : la mutation POST prend effet côté hôte PUIS la réponse se perd
  // (erreur de transport après effet) — le scénario exact que l'issue exige.
  const fetchStub = async (url, init) => {
    server.calls += 1
    const method = String((init && init.method) || 'GET').toUpperCase()
    if (method === 'POST') { server.applied += 1; throw new Error('ECONNRESET: réponse perdue après effet serveur') }
    throw new Error('GET ne doit pas être rejoué ici')
  }
  const call = new Function(
    'BASE', 'fetch', 'isIdempotentMethod', 'discoverBase', 'writeStateEtag', 'displayedError', 'syncTabNameBrand',
    'async ' + extractFunction('call') + '; return call',
  )('http://host', fetchStub, isIdempotentMethod,
    async () => { server.discover += 1 }, () => {}, () => null, () => {})
  await assert.rejects(
    () => call('/gates/optimize', { method: 'POST' }),
    (error) => error && error.resultUnknown === true,
    'la mutation perdue doit remonter en « résultat inconnu »',
  )
  assert.equal(server.applied, 1, 'le serveur a appliqué la mutation une fois')
  assert.equal(server.calls, 1, 'aucun rejeu : le client ne renvoie pas la mutation')
  assert.equal(server.discover, 0, 'pas de redécouverte pour une mutation')

  // Contraste : une lecture idempotente se voit relancée (découverte puis nouvelle requête).
  let getSeen = 0
  const fetchOk = async () => {
    getSeen += 1
    if (getSeen === 1) throw new Error('ECONNRESET lecture')
    return { status: 200, ok: true, headers: { get: () => null }, text: async () => '{"ok":true}' }
  }
  const callGet = new Function(
    'BASE', 'fetch', 'isIdempotentMethod', 'discoverBase', 'writeStateEtag', 'displayedError', 'syncTabNameBrand',
    'async ' + extractFunction('call') + '; return call',
  )('http://host', fetchOk, isIdempotentMethod,
    async () => { server.discover += 1 }, () => {}, () => null, () => {})
  const body = await callGet('/state', {})
  assert.equal(body.ok, true, 'la lecture idempotente finit par revenir')
  assert.equal(getSeen, 2, 'lecture relancée une fois')
})

function clientRequest(fetch, discoverBase) {
  return new Function(
    'BASE', 'fetch', 'discoverBase', 'writeStateEtag', 'displayedError', 'syncTabNameBrand',
    extractFunction('isIdempotentMethod') + '; async ' + extractFunction('call') + '; return call',
  )('http://host', fetch, discoverBase, () => {}, body => body?.error, () => {})
}

test('Une erreur 404 ne doit rejouer aucune écriture du panneau', async () => {
  for (const method of ['POST', 'put', 'PATCH', 'DELETE']) {
    let calls = 0, probes = 0
    const call = clientRequest(async () => {
      calls++
      return { status: 404, ok: false, text: async () => JSON.stringify({ error: 'Suivi introuvable.' }) }
    }, async () => { probes++ })
    await assert.rejects(call('/watch', { method }), /Suivi introuvable/)
    assert.deepEqual([calls, probes], [1, 0])
  }
})

test('Réponse interrompue ou JSON tronqué après une écriture · signaler le doute sans réémettre', async () => {
  for (const path of ['/watch', '/update']) {
    for (const text of [async () => { throw new TypeError('Failed to fetch') }, async () => '{"ok":']) {
      let calls = 0
      const call = clientRequest(async () => {
        calls++
        return { status: 200, ok: true, text }
      }, () => assert.fail('Redécouverte inattendue'))
      await assert.rejects(call(path, { method: 'POST' }), error => {
        assert.equal(error[path === '/update' ? 'updateResultUnknown' : 'resultUnknown'], true)
        assert.match(error.message, /réponse|connexion/i)
        assert.doesNotMatch(error.message, /Failed to fetch/)
        return true
      })
      assert.equal(calls, 1)
    }
  }
})

test('Une lecture peut réessayer une fois et explique les pannes du navigateur en français', async () => {
  for (const [failure, expected] of [['Failed to fetch', /connexion/i], ['Load failed', /connexion/i],
    ['NetworkError when attempting to fetch resource.', /connexion/i], ['The operation timed out', /délai/i]]) {
    let calls = 0, probes = 0
    const call = clientRequest(async () => { calls++; throw new TypeError(failure) }, async () => { probes++ })
    await assert.rejects(call('/state'), error => !error.message.includes(failure) && expected.test(error.message))
    assert.deepEqual([calls, probes], [2, 1])
  }
})
