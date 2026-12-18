#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { configureShare } from '../lib/watch-sharing.js'

try {
  const { values } = parseArgs({ options: Object.fromEntries(
    ['home', 'profil', 'veille', 'session', 'lecteur', 'revoquer', 'confirmer'].map(name => [name, { type: 'string' }])) })
  const report = configureShare({ home: values.home, owner: values.profil, watcher: values.veille,
    session: values.session, viewer: values.lecteur, revoke: values.revoquer, confirm: values.confirmer })
  console.log(JSON.stringify(report, null, 2))
} catch {
  console.error('Partage refusé. Vérifiez la cible, la session, le profil, la confirmation et les verrous. Aucun détail privé affiché.')
  process.exitCode = 1
}
