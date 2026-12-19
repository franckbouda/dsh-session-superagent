// Tests E/S réels de la couche de transport de production (createTransport de lib/images.js).
//
// Pourquoi un fichier à part : l’audit a pointé « la seule couche de transport de production,
// zéro test — on peut muter les octets, les 24 tests restaient verts ». Ici, on remplace le request de https
// par celui de node:http et on pointe le transport vers un serveur local — sans toucher au réseau, mais
// en couvrant la relecture différée du corps après resolve sans perte, la coupure en flux au-delà de la limite,
// le discard du corps, la réutilisation de connexion et le pré-abort — comportements que seul un vrai socket expose.
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { test } from 'node:test'
import { createTransport, ImageTooLargeError } from '../lib/images.js'

const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port))
})
const close = (server) => new Promise((resolve) => server.close(resolve))
const transport = createTransport({ request: httpRequest })

test('Couche de transport : status / ok / headers.get corrects, lecture différée du corps après resolve sans perte d’octets', async () => {
  const body = Buffer.alloc(1024 * 1024, 7)
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(body.length) })
    res.end(body)
  })
  const url = await listen(server)
  try {
    const response = await transport(url)
    assert.equal(response.status, 200)
    assert.equal(response.ok, true)
    assert.equal(response.headers.get('content-type'), 'image/png')
    assert.equal(response.headers.get('x-not-there'), null, 'Un en-tête absent doit être null (pas la chaîne undefined)')
    // Relecture différée : au resolve, aucun écouteur data n’est encore branché ; le flux doit être en pause plutôt que de continuer à perdre des données
    await new Promise((resolve) => setTimeout(resolve, 120))
    const got = Buffer.from(await response.arrayBuffer())
    assert.equal(got.length, body.length, 'Le nombre d’octets doit correspondre à la réponse (une perte corromprait l’image)')
    assert.equal(got.compare(body), 0, 'Le contenu doit être identique octet par octet')
  } finally {
    await close(server)
  }
})

test('Couche de transport : réponse trop volumineuse sans content-length coupée à maxBytes, avec ImageTooLargeError', async () => {
  const chunk = Buffer.alloc(64 * 1024, 1)
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' })
    let sent = 0
    const pump = () => {
      if (sent >= 2 * 1024 * 1024) return res.end()
      sent += chunk.length
      if (!res.write(chunk)) res.once('drain', pump)
      else setImmediate(pump)
    }
    pump()
    res.on('error', () => {})
  })
  const url = await listen(server)
  try {
    const response = await transport(url, { maxBytes: 64 * 1024 })
    await assert.rejects(() => response.arrayBuffer(), (error) => {
      assert.ok(error instanceof ImageTooLargeError, 'Ce doit être une erreur de dépassement identifiable (pas « réponse interrompue »)')
      assert.equal(error.code, 'IMAGE_TOO_LARGE')
      return true
    })
  } finally {
    server.closeAllConnections()
    await close(server)
  }
})

test('Couche de transport : discard vide le corps de la réponse et la connexion est réutilisable (une sortie anticipée qui ne lit pas le corps ne fuit pas la socket)', async () => {
  let connections = 0
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': '4096' })
    res.end(Buffer.alloc(4096, 2))
  })
  server.on('connection', () => { connections += 1 })
  const url = await listen(server)
  try {
    const first = await transport(url)
    first.discard()
    await assert.rejects(() => first.arrayBuffer(), /réponse abandonnée/)
    await new Promise((resolve) => setTimeout(resolve, 80))
    const second = await transport(url)
    await second.arrayBuffer()
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(connections, 1, 'Après le premier discard, la connexion doit être réutilisée ; plus d’une connexion signifie que le corps n’a pas été vidé')
  } finally {
    await close(server)
  }
})

test('Couche de transport : un signal déjà aborté avant l’appel est rejeté directement en AbortError', async () => {
  const server = createServer((req, res) => res.end('x'))
  const url = await listen(server)
  try {
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(() => transport(url, { signal: controller.signal }), (error) => {
      assert.equal(error.name, 'AbortError')
      return true
    })
  } finally {
    await close(server)
  }
})