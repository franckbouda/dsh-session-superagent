#!/usr/bin/env node
// Traitement local d'une réservation interrompue. Ne jamais démarrer DSH
// ni envoyer de notification depuis cette commande de maintenance.
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { normalizeGitlabHost } from '../lib/gitlab.js'
import { deliveryWindow, repositoryRule } from '../lib/repository-rules.js'
import { CURRENT_STATE_SCHEMA } from '../lib/state-migration.js'
import { gitlabWatcherLabel, pruneWakeTimes, pushEvent } from '../lib/watch.js'
import { checkPath, lock, read, write } from './migrer-etat.mjs'

const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const present = value => typeof value === 'string' && value.trim().length > 0
const instant = value => present(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value

// Seules les erreurs de validation rédigées ici sont affichées. Les erreurs
// de lecture et les extraits de JSON malformé peuvent contenir des données privées.
class Refus extends Error {}

function targetFile({ home, profil }) {
  if (!home || !isAbsolute(home) || !['desktop', 'web'].includes(profil)) {
    throw new Refus('Précisez --home avec un chemin absolu et --profil desktop ou web.')
  }
  const dirs = [resolve(home), 'state', 'session-superagent']
  if (profil === 'web') dirs.push('profiles', 'web')
  let dir = ''
  for (const part of dirs) {
    dir = join(dir, part)
    if (!checkPath(dir, true)) throw new Refus('Répertoire du profil introuvable.')
  }
  return join(dir, 'watchers.json')
}

function targetEntry(state, { profil, veille, session, creation }) {
  if (state?.schemaVersion !== CURRENT_STATE_SCHEMA || !record(state.watchers) ||
      (state.profileMigration !== undefined && (state.profileMigration?.owner !== profil || state.profileMigration.version !== 1))) {
    throw new Refus('Le schéma ou le profil de cet état ne correspond pas.')
  }
  const w = state.watchers[veille]
  if (!present(veille) || !present(session) || !Object.hasOwn(state.watchers, veille) || Object.hasOwn(state.deleted || {}, veille) ||
      w?.id !== veille || w.kind !== 'repository' || w.sessionId !== session || !instant(w.createdAt) ||
      (creation !== undefined && w.createdAt !== creation) ||
      [w.profile, w.profileName, w.ownerProfile].some(name => name && name !== profil)) {
    throw new Refus('Vérifiez la veille de dépôt, sa session et sa date de création.')
  }
  const project = w.repositoryJournal?.state
  const gl = w.provider === 'gitlab'
  const host = w.host || (gl ? 'gitlab.com' : 'github.com')
  const prefix = gl ? 'repo:gitlab:' : 'repo:'
  const label = prefix + (gl ? gitlabWatcherLabel(w.repo, w.host) : w.repo) + '#' + session
  const qualified = gl && 'repo:gitlab://' + host + '/' + w.repo + '#' + session
  const parts = present(w.repo) ? w.repo.split('/') : []
  if ((gl ? normalizeGitlabHost(host) !== host : w.provider !== 'github' || host !== 'github.com') ||
      parts.length < 2 || (!gl && parts.length !== 2) ||
      parts.some(p => !/^[a-zA-Z0-9._-]+$/.test(p) || p === '.' || p === '..') ||
      (veille !== label && veille !== qualified) ||
      project?.schemaVersion !== 1 || project.provider !== w.provider || project.host !== host ||
      project.repo !== w.repo || !present(project.projectId) || !/^[1-9]\d{0,19}$/.test(project.projectId)) {
    throw new Refus('Le journal et la destination de la veille ne concordent pas.')
  }
  return w
}

function validateBatch(entry) {
  const rule = repositoryRule(entry.repositoryRule)
  const { revision, pending, reservation, receipts = [] } = entry.repositoryJournal
  if (!reservation) throw new Refus('Aucun envoi interrompu pour cette veille.')
  const { ids, at } = reservation
  const digest = rule.delivery === 'digest'
  // Le moteur réserve toute la file pour un résumé et au plus les vingt
  // premiers éléments pour une notification. Refuser toute autre configuration.
  if (rule.delivery === 'observe' || !Number.isSafeInteger(revision) || revision < 1 || revision === Number.MAX_SAFE_INTEGER ||
      !instant(at) || at < entry.createdAt || !Array.isArray(pending) || pending.length > 2000 ||
      !Array.isArray(ids) || !ids.length || (digest ? ids.length !== pending.length : ids.length > 20) ||
      pending.some(row => !present(row?.id) || row.matched !== true || !['notify', 'digest'].includes(row.delivery)) ||
      ids.some((id, i) => !present(id) || id !== pending[i]?.id) ||
      !Array.isArray(receipts) || receipts.length > 100 || (entry.wakeTimes != null && !Array.isArray(entry.wakeTimes))) {
    throw new Refus('Réservation ou file incohérente. Conservez le journal pour vérification.')
  }
  const awaiting = new Set(pending.map(row => row.id))
  if (awaiting.size !== pending.length || receipts.some(r => !Array.isArray(r?.ids) || r.ids.some(id => awaiting.has(id)))) {
    throw new Refus('Les reçus ne permettent pas de garantir une remise unique.')
  }
  if (!digest) return null
  // Avant l'enregistrement du jour civil, le calcul dépend du fuseau de la
  // règle, ou du fuseau local si l'opérateur n'en avait pas choisi.
  const expected = deliveryWindow(rule, entry.repositoryJournal, at).day
  const day = reservation.digestDay ?? expected
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day ||
      (rule.timeZone && day !== expected) || Math.abs(Date.parse(day) - Date.parse(at.slice(0, 10))) > 86400000 ||
      (entry.repositoryJournal.digestDay && day <= entry.repositoryJournal.digestDay)) {
    throw new Refus('Jour du résumé invalide ou déjà livré.')
  }
  return day
}

function settle(entry, received, day) {
  const journal = entry.repositoryJournal
  const { reservation } = journal
  if (received) {
    // Même comptabilisation que deliverRepositoryBatch et commitJournal, à
    // la date de remise, indépendamment de la date de la vérification humaine.
    const time = Date.parse(reservation.at)
    journal.pending = journal.pending.slice(reservation.ids.length)
    if (!journal.pending.length) journal.pendingSince = null
    journal.lastDeliveredAt = reservation.at
    if (day) journal.digestDay = day
    journal.receipts = [...(journal.receipts || []), reservation].slice(-100)
    entry.wakeTimes = [...pruneWakeTimes(entry.wakeTimes, time), time]
    entry.lastDeferred = null
    entry.deferReason = null
  }
  journal.reservation = null
  journal.revision++
  if (entry.lastError === 'Envoi interrompu. Vérifiez le dernier message de la session avant toute reprise.') {
    entry.lastError = null
    entry.lastErrorAt = null
  }
  entry.events = pushEvent(entry.events, {
    kind: received ? 'wake' : 'defer',
    text: (received ? 'Réception confirmée' : 'Remise en attente') + ' après vérification du lot du ' + reservation.at + '.',
  })
}

function reconcile(options) {
  const { home, profil, veille, session, creation, decision, lot, 'appliquer-hors-ligne': apply = false } = options
  if (!['recu', 'rejouer'].includes(decision)) throw new Refus('Choisissez --decision recu ou --decision rejouer.')
  if (apply && (!instant(creation) || !lot)) throw new Refus('Refaites la simulation pour obtenir --creation et --lot.')
  const file = targetFile(options)
  const execute = () => {
    if (checkPath(join(home, 'state', 'session-superagent', '.migration-en-cours'))) {
      throw new Refus('Terminez d’abord la migration des profils.')
    }
    const raw = read(file)
    const state = JSON.parse(raw)
    const entry = targetEntry(state, options)
    const day = validateBatch(entry)
    const { pending, reservation } = entry.repositoryJournal
    // Une simulation est valable pour cette décision et cette copie précise
    // du profil. Le verrou protège ensuite la relecture et les deux écritures.
    const key = createHash('sha256').update(JSON.stringify([realpathSync(file), profil, veille, session, decision, day]))
      .update(raw).digest('hex')
    if (lot !== undefined && lot !== key) throw new Refus('Le lot, le profil ou la décision a changé. Refaites la simulation.')
    const received = decision === 'recu'
    const report = { profil, creation: entry.createdAt, reservation: reservation.at, nombre: reservation.ids.length,
      jourResume: day, decision, attenteApres: pending.length - (received ? reservation.ids.length : 0), lot: key, applique: apply }
    if (apply) {
      settle(entry, received, day)
      checkPath(file + '.bak')
      write(file + '.bak', raw)
      if (read(file) !== raw) throw new Refus('État modifié pendant le rapprochement. Refaites la simulation.')
      write(file, JSON.stringify(state, null, 1))
    }
    return report
  }
  return apply ? lock(file, execute) : execute()
}

export function rapprocherEnvoi(args) {
  const { values, tokens } = parseArgs({ args, tokens: true, options: {
    home: { type: 'string' }, profil: { type: 'string' }, veille: { type: 'string' }, session: { type: 'string' },
    creation: { type: 'string' }, lot: { type: 'string' }, decision: { type: 'string' },
    'appliquer-hors-ligne': { type: 'boolean' },
  } })
  const names = tokens.filter(token => token.kind === 'option').map(token => token.name)
  if (new Set(names).size !== names.length) throw new Refus('Ne précisez chaque option qu’une seule fois.')
  return reconcile(values)
}

const isMain = import.meta.main ?? (process.argv[1] && existsSync(process.argv[1])
  && realpathSync(process.argv[1]) === import.meta.filename)
if (isMain) {
  try {
    console.log(JSON.stringify(rapprocherEnvoi(process.argv.slice(2)), null, 2))
  } catch (error) {
    console.error(error instanceof Refus ? error.message :
      'Rapprochement interrompu. Vérifiez les options, les chemins, les verrous et le format du fichier hors ligne.')
    process.exitCode = 1
  }
}
