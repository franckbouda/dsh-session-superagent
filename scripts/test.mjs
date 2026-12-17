#!/usr/bin/env node
// Point d’entrée de npm test. Préparer l’environnement hors ligne avant le chargement des modules. Des tests de
// routes peuvent autrement lancer gh avec le compte courant et utiliser le réseau.
// Pour cibler un fichier, utiliser par exemple node scripts/test.mjs test/watch.test.mjs.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const env = { ...process.env }
// Désactiver les appels externes aux forges et au registre npm.
env.DSH_SUPERAGENT_OFFLINE = '1'
// Neutraliser également la recherche de mises à jour.
env.DSH_SUPERAGENT_UPDATE_OFFLINE = '1'
// Les scénarios qui écrivent doivent déclarer eux-mêmes un répertoire d’état avec tempDir().
delete env.DSH_SUPERAGENT_STATE
delete env.DSH_SUPERAGENT_NO_POLL
delete env.DSH_SUPERAGENT_TRIGGER
delete env.DSH_GATE_LOCK_TOKEN

// Limiter la découverte aux fichiers de test du projet. Une recherche récursive depuis la racine risquerait aussi
// d’exécuter des outils, des copies historiques ou des jeux de données.
const passThrough = process.argv.slice(2).filter(Boolean)
// Fournir le motif des fichiers à Node. Selon sa version, le répertoire seul peut être interprété comme un module
// unique.
const DEFAULT_PATTERN = 'test/*.test.mjs'
const args = ['--test', ...(passThrough.length > 0 ? passThrough : [DEFAULT_PATTERN])]
const res = spawnSync(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' })
process.exit(res.status === null ? 1 : res.status)
