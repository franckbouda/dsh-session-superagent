import assert from 'node:assert/strict'
import test from 'node:test'
import { tempDir, assertTempStateDir } from './fixtures/tmpdir.mjs'

process.env.DSH_SUPERAGENT_STATE = tempDir('zhuli-outbox-marker-')
process.env.DSH_SUPERAGENT_NO_POLL = '1'
process.env.DSH_SUPERAGENT_OFFLINE = '1'
assertTempStateDir('outbox-marker')
const githubEntry = { provider: 'github', repo: 'o/r', forgeAccount: { status: 'verified', id: '57' } }

test('Outbox marker : dédoublonnage récupérable sans polluer le corps visible', async () => {
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const mod = await import('../lib/index.js?outbox-marker=' + Date.now())
  const marker = mod.__test.outboxMarker('outbox:abc_1-2')
  assert.equal(marker, '<!-- dsh-outbox:outbox:abc_1-2 -->')
  const body = mod.__test.withOutboxMarker('Traitement terminé', 'outbox:abc_1-2')
  assert.ok(body.startsWith('Traitement terminé\n\n<!--'))
  assert.equal(mod.__test.hasOutboxMarker(body, 'outbox:abc_1-2'), true)
  assert.equal(mod.__test.hasOutboxMarker('Autre commentaire', 'outbox:abc_1-2'), false)
  assert.throws(() => mod.__test.outboxMarker('///'), /Identifiant du marqueur d’envoi requis/)
})

test('Outbox marker distant : le dédoublonnage renvoie found ; l’échec de lecture échoue explicitement', async () => {
  const mod = await import('../lib/index.js?outbox-marker-read=' + Date.now())
  const entry = githubEntry
  const found = await mod.__test.findOutboxComment(entry, 7, 'issue', 'outbox:abc', {
    run: async () => ({ code: 0, stdout: JSON.stringify([{ user: { id: 57 }, body: 'ok\n\n<!-- dsh-outbox:outbox:abc -->' }]), stderr: '' }),
  })
  assert.deepEqual(found, { ok: true, found: true })
  const failed = await mod.__test.findOutboxComment(entry, 7, 'issue', 'outbox:abc', {
    run: async () => ({ code: 1, stdout: '', stderr: 'offline' }),
  })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /GitHub · Connexion interrompue/)
  assert.doesNotMatch(failed.error, /offline/)
})

test('GitHub · pour reprendre une commande manuelle, compter les dates antérieures au marqueur sur toutes les pages lues', async () => {
  const mod = await import('../lib/index.js?outbox-marker-limit=' + Date.now())
  const when = '2026-01-02T03:04:05Z'
  const earlier = { body: 'Avant', created_at: '2026-01-02T03:04:04Z' }
  const simultaneous = { body: 'Simultané', created_at: when }
  const later = { body: 'Après', created_at: '2026-01-02T03:04:06Z' }
  const pages = [
    [...Array(96).fill(earlier), simultaneous, later, { body: 'Sans date' }, { body: 'Date illisible', created_at: '?' }],
    [earlier, { user: { id: 57 }, body: mod.__test.outboxMarker('outbox:abc'), created_at: when }, later],
  ]
  let reads = 0
  const result = await mod.__test.findOutboxComment(githubEntry, 7, 'issue', 'outbox:abc', {
    withLimit: true,
    run: async () => ({ code: 0, stdout: JSON.stringify(pages[reads++]) }),
  })
  assert.equal(reads, 2)
  assert.deepEqual(result, { ok: true, found: true, limit: 98 })
})

test('GitHub · une citation du marqueur ne masque pas l’original sur une page suivante', async () => {
  const { findOutboxComment, outboxMarker } = (await import('../lib/index.js')).__test
  const body = outboxMarker('ack:reprise')
  const pages = [
    [{ user: { id: 98 }, body }, ...Array.from({ length: 99 }, () => ({ body: 'autre' }))],
    [{ user: { id: '57' }, body }],
  ]
  let reads = 0
  const result = await findOutboxComment(githubEntry, 7, 'issue', 'ack:reprise', {
    run: async () => ({ code: 0, stdout: JSON.stringify(pages[reads++]) }),
  })
  assert.equal(reads, 2)
  assert.deepEqual(result, { ok: true, found: true })
})

test('GitHub · refuser de conclure sur un auteur non vérifié, même si le nom ou le texte concorde', async () => {
  const { findOutboxComment, outboxMarker } = (await import('../lib/index.js')).__test
  const body = outboxMarker('ack:reprise')
  for (const id of [null, 93, ['57'], '057', 0]) {
    const result = await findOutboxComment(githubEntry, 7, 'issue', 'ack:reprise', {
      run: async () => ({ code: 0, stdout: JSON.stringify([{ body, user: { id, login: 'essai' } }]) }),
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /auteur/i)
  }
})

test('GitHub/Gitee : le marker de la deuxième page est aussi dédoublonné, sans faux « non envoyé »', async () => {
  const mod = await import('../lib/index.js?outbox-marker-pages=' + Date.now())
  const pages = []
  const run = async (_file, args) => {
    const page = Number((args.join(' ').match(/[?&]page=(\d+)/) || [])[1] || 1)
    pages.push(page)
    const body = page === 2 ? [{ user: { id: 57 }, body: '<!-- dsh-outbox:outbox:paged -->' }] : Array.from({ length: 100 }, () => ({ body: 'other' }))
    return { code: 0, stdout: JSON.stringify(body), stderr: '' }
  }
  const github = await mod.__test.findOutboxComment(githubEntry, 7, 'issue', 'outbox:paged', { run })
  assert.deepEqual(github, { ok: true, found: true })
  assert.deepEqual(pages, [1, 2])

  const giteePages = []
  const gitee = await mod.__test.findOutboxComment({ provider: 'gitee', repo: 'o/r' }, 7, 'issue', 'outbox:paged', {
    fetchImpl: async (url) => {
      const page = Number((String(url).match(/[?&]page=(\d+)/) || [])[1] || 1)
      giteePages.push(page)
      const body = page === 2 ? [{ body: '<!-- dsh-outbox:outbox:paged -->' }] : Array.from({ length: 100 }, () => ({ body: 'other' }))
      return { ok: true, status: 200, text: async () => JSON.stringify(body) }
    },
  })
  assert.deepEqual(gitee, { ok: true, found: true })
  assert.deepEqual(giteePages, [1, 2])
})
