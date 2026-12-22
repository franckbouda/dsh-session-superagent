// Adaptateur de l’exécuteur DSH. Une capacité manquante ne doit pas provoquer de repli sur la session courante.
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { displayExternal, redact } from '../redact.js'
import { requireHostService } from '../host-service.js'

export function workerSessionId(ticketId) {
  const id = String(ticketId || '').trim()
  if (!id) throw new TypeError('Le champ ticketId est obligatoire.')
  return `worker-${id}`
}

function unwrap(result, sessionId) {
  if (result && result.agent) return result.agent
  const error = result && result.error
  const wrapped = new Error(error && error.message || `Session indisponible · ${sessionId}`)
  wrapped.code = error && error.code || 'SESSION_UNAVAILABLE'
  throw wrapped
}

export function createDshExecutor(ctx = {}, { beforePrompt, beforeStop } = {}) {
  function requireHost(name) {
    // Utiliser l’accesseur commun, car Cordis lève une exception à la lecture directe d’un service non injecté (#15).
    return requireHostService(ctx, name)
  }
  async function resolve(sessionId) {
    const controller = requireHost('sessionController')
    if (typeof controller.resolveAgent !== 'function') throw new TypeError('Service DSH indisponible · sessionController.resolveAgent')
    return unwrap(await controller.resolveAgent(sessionId), sessionId)
  }
  return Object.freeze({
    async start({ ticket, assignment } = {}) {
      const workdir = String(assignment && assignment.workdir || ticket && ticket.workdir || '')
      if (!isAbsolute(workdir)) throw new TypeError('Le répertoire de travail de l’exécuteur (workdir) doit être un chemin absolu.')
      const sessionId = workerSessionId(ticket && ticket.id)
      const controller = requireHost('sessionController')
      let result = await controller.resolveAgent(sessionId)
      if (result && result.error && result.error.code === 'session/not-found') {
        const registry = requireHost('workspaceRegistry')
        if (typeof registry.create !== 'function') throw new TypeError('Service DSH indisponible · workspaceRegistry.create')
        const workspace = await registry.create(workdir)
        if (typeof controller.create !== 'function') throw new TypeError('Service DSH indisponible · sessionController.create')
        await controller.create({ sessionId, workspaceId: workspace.id, agentPreset: 'standard' })
        result = await controller.resolveAgent(sessionId)
      }
      const agent = unwrap(result, sessionId)
      return { ok: true, sessionId: agent.id || sessionId, workdir }
    },
    async prompt({ ticket, prompt, messageId } = {}) {
      const sessionId = workerSessionId(ticket && ticket.id)
      const agent = await resolve(sessionId)
      beforePrompt?.()
      if (agent.status && agent.status !== 'idle') return { ok: false, busy: true, error: `Session dédiée occupée · ${agent.status}`, sessionId }
      const message = {
        id: messageId || randomUUID(), role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: displayExternal(redact(String(prompt || ''))) }],
      }
      if (typeof agent.followup === 'function') { await agent.followup(message); return { ok: true, via: 'followup', sessionId } }
      if (typeof agent.steer === 'function') { await agent.steer(message); return { ok: true, via: 'steer', sessionId } }
      const inbox = agent.inbox || agent.session && agent.session.inbox
      if (inbox && typeof inbox.append === 'function') {
        await inbox.append('next-turn', message)
        return { ok: true, via: 'inbox.append', sessionId }
      }
      throw new TypeError('Aucune méthode d’envoi vers la session dédiée n’est disponible (followup, steer, inbox).')
    },
    async status({ ticket } = {}) {
      const sessionId = workerSessionId(ticket && ticket.id)
      const agent = await resolve(sessionId)
      const hostStatus = String(agent.status || '')
      const status = hostStatus === 'running' ? 'assigned' : hostStatus === 'idle' ? 'waiting' : hostStatus === 'ended' ? 'ended' : null
      if (!status) throw new TypeError(`État inconnu de la session dédiée · ${hostStatus || 'non renseigné'}`)
      return { sessionId, status, hostStatus }
    },
    async stop({ ticket, reason = '' } = {}) {
      const sessionId = workerSessionId(ticket && ticket.id)
      const agent = await resolve(sessionId)
      beforeStop?.()
      if (typeof agent.cancel !== 'function') throw new TypeError('La session dédiée ne propose pas de méthode d’annulation (cancel).')
      await agent.cancel({ kind: 'user', reason: String(reason) }, { keepInbox: true })
      return { ok: true, sessionId }
    },
  })
}
