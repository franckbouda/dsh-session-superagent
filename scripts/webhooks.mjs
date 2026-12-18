#!/usr/bin/env node
// Processus autonome. Le serveur DSH ne reçoit aucune route supplémentaire.
import { createServer } from 'node:http'
import { existsSync, realpathSync } from 'node:fs'
import { createRepositoryHookRelay, MAX_HOOK_BYTES } from '../lib/repository-webhooks.js'

export function createHookServer(options) {
  const relay = createRepositoryHookRelay(options)
  const limits = new Map()
  function allowed(route) {
    const minute = Math.floor(Date.now() / 60_000)
    if (limits.get(route)?.minute !== minute) limits.set(route, { minute, count: 0 })
    return ++limits.get(route).count <= 300
  }
  return createServer({ headersTimeout: 10_000, requestTimeout: 20_000 }, (req, res) => {
    const send = ({ status, data = {}, signal }) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        ...(status === 200 && req.method === 'GET' ? { 'X-Superagent-Probe': '1' } : {}),
        ...(signal ? { 'X-Superagent-Events': signal } : {}),
        ...(status === 429 ? { 'Retry-After': '60' } : {}) })
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(data))
    }
    let url
    try { url = new URL(req.url, 'http://127.0.0.1') }
    catch { return send({ status: 400 }) }
    if (url.pathname === '/events' && req.method === 'HEAD') {
      return send(allowed('probe')
        ? relay.head(url.searchParams, req.headers.authorization, req.headers['x-superagent-generation'])
        : { status: 429 })
    }
    if (url.pathname === '/events' && req.method === 'GET') {
      return send(allowed('read') ? relay.get(url.searchParams, req.headers.authorization) : { status: 429 })
    }
    if (url.pathname !== '/hooks' || req.method !== 'POST') return send({ status: 404 })
    if (!allowed('write')) return send({ status: 429 })
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return send({ status: 415 })
    if (Number(req.headers['content-length']) > MAX_HOOK_BYTES) return send({ status: 413 })
    let bytes = 0
    const chunks = []
    req.on('data', chunk => {
      bytes += chunk.length
      if (bytes <= MAX_HOOK_BYTES) chunks.push(chunk)
      else if (!res.writableEnded) send({ status: 413 })
    })
    req.on('error', () => { if (!res.writableEnded) send({ status: 400 }) })
    req.on('end', () => {
      if (res.writableEnded) return
      try { send(relay.post(req.headers, Buffer.concat(chunks))) }
      catch { send({ status: 503 }) }
    })
  })
}

// pnpm expose le paquet par un lien. Sans import.meta.main, comparer les chemins réels.
const isMain = import.meta.main ?? (process.argv[1] && existsSync(process.argv[1])
  && realpathSync(process.argv[1]) === import.meta.filename)
if (isMain) {
  const env = process.env
  try {
    const server = createHookServer({
      provider: env.SUPERAGENT_HOOK_PROVIDER, host: env.SUPERAGENT_HOOK_HOST,
      repo: env.SUPERAGENT_HOOK_REPO, projectId: env.SUPERAGENT_HOOK_PROJECT_ID,
      token: env.SUPERAGENT_HOOK_TOKEN, secret: env.SUPERAGENT_HOOK_SECRET, file: env.SUPERAGENT_HOOK_FILE,
      maxEvents: Number(env.SUPERAGENT_HOOK_CAPACITY || 500),
    })
    server.on('error', () => {
      console.error('Échec du démarrage du relais. Vérifiez le port local.')
      process.exitCode = 1
    })
    server.listen(Number(env.SUPERAGENT_HOOK_PORT || 8789), '127.0.0.1', () => {
      console.log('Relais en écoute locale sur le port ' + server.address().port + '.')
    })
  } catch {
    console.error('Configuration du relais invalide. Consultez docs/flux-depot.fr.md.')
    process.exitCode = 1
  }
}
