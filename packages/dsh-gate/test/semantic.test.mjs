import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_SEMANTIC_PROMPT,
  listModels,
  normalizeSemanticConfig,
  optimizePrompt,
  parseSemanticReply,
  resolveSemanticConfig,
  semanticReview,
} from '../lib/semantic.js'

const config = (semantic = {}) => ({
  version: 1,
  rules: [],
  semantic: {
    enabled: true,
    baseURL: 'http://gateway.test/v1',
    model: 'test-model',
    prompt: 'Veuillez contrôler le texte.',
    ...semantic,
  },
})

const chatReply = (content) => async () => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content } }] }),
})

test('normalizeSemanticConfig : undefined ne produit pas de configuration, false désactive la revue', () => {
  assert.equal(normalizeSemanticConfig(undefined), undefined)
  assert.equal(normalizeSemanticConfig(null), undefined)
  assert.deepEqual(normalizeSemanticConfig(false), { enabled: false })
  assert.deepEqual(normalizeSemanticConfig(true), { enabled: true })
  assert.equal(normalizeSemanticConfig([]), undefined)
})

test('normalizeSemanticConfig : ne conserve que les champs fournis par l’utilisateur', () => {
  assert.deepEqual(normalizeSemanticConfig({}), {})
  assert.deepEqual(normalizeSemanticConfig({ mode: 'block' }), { mode: 'block' })
  assert.deepEqual(normalizeSemanticConfig({ mode: 'nope' }), { mode: 'warn' })
  assert.deepEqual(normalizeSemanticConfig({ timeoutMs: 1, maxInputChars: 1 }), { timeoutMs: 100, maxInputChars: 200 })
  assert.deepEqual(normalizeSemanticConfig(true), { enabled: true })
  assert.deepEqual(normalizeSemanticConfig(false), { enabled: false })
})

test('resolveSemanticConfig : complète la configuration avec les valeurs par défaut', () => {
  const resolved = resolveSemanticConfig({})
  assert.equal(resolved.enabled, false)
  assert.equal(resolved.mode, 'warn')
  assert.equal(resolved.timeoutMs, 15000)
  assert.equal(resolved.maxInputChars, 8000)
  assert.ok(resolved.prompt.length > 0)
  assert.equal(resolveSemanticConfig(undefined), undefined)
})

test('parseSemanticReply : accepte le JSON seul, en bloc de code ou entouré d’explications', () => {
  assert.deepEqual(parseSemanticReply('{"pass":true}'), { pass: true })
  assert.deepEqual(parseSemanticReply('```json\n{"pass":false,"issues":[]}\n```'), { pass: false, issues: [] })
  assert.deepEqual(parseSemanticReply('Résultat {"pass":true} Fin.'), { pass: true })
  assert.equal(parseSemanticReply('Texte sans JSON'), null)
  assert.equal(parseSemanticReply(''), null)
  assert.equal(parseSemanticReply('[1,2]'), null)
})

test('Quand la revue est désactivée, elle est ignorée et le modèle n’est pas sollicité', async () => {
  let calls = 0
  const result = await semanticReview('Texte soumis', config({ enabled: false }), {
    trigger: 'merge',
    fetchImpl: async () => {
      calls += 1
      throw new Error('Appel inattendu')
    },
  })
  assert.deepEqual(result, { skipped: true, ok: true, hits: [] })
  assert.equal(calls, 0)
})

test('Même activée, la revue est ignorée pour issue.reply et ne s’applique qu’à merge et release', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"pass":true}' } }] }) }
  }
  for (const trigger of ['issue.reply', 'pr.reply', 'pr.handle']) {
    const result = await semanticReview('Texte soumis', config(), { trigger, fetchImpl })
    assert.equal(result.skipped, true, trigger + ' : la revue doit être ignorée')
  }
  assert.equal(calls, 0)
  for (const trigger of ['merge', 'release']) {
    const result = await semanticReview('Texte soumis', config(), { trigger, fetchImpl })
    assert.equal(result.skipped, false, trigger + ' : la revue doit être exécutée')
  }
  assert.equal(calls, 2)
})

test('Sans modèle configuré, la revue est ignorée et renseigne warning sans envoyer de requête', async () => {
  let calls = 0
  const result = await semanticReview('Texte soumis', config({ model: '' }), {
    trigger: 'merge',
    fetchImpl: async () => {
      calls += 1
      throw new Error('Appel inattendu')
    },
  })
  assert.equal(result.skipped, true)
  assert.equal(result.ok, true)
  assert.match(result.warning, /Aucun modèle configuré/)
  assert.equal(calls, 0)
})

test('Une réponse vide ne sollicite pas le modèle : warn laisse passer, block bloque', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    throw new Error('Appel inattendu')
  }
  const warn = await semanticReview('   ', config(), { trigger: 'merge', fetchImpl })
  assert.equal(warn.ok, true)
  assert.equal(warn.hits[0].id, 'semantic-empty')
  assert.equal(warn.hits[0].severity, 'warn')

  const block = await semanticReview('   ', config({ mode: 'block' }), { trigger: 'merge', fetchImpl })
  assert.equal(block.ok, false)
  assert.equal(block.hits[0].severity, 'error')
  assert.equal(calls, 0)
})

test('Un verdict pass:true du modèle ne produit aucune correspondance', async () => {
  const result = await semanticReview('Texte soumis', config(), {
    trigger: 'merge',
    fetchImpl: chatReply('{"pass":true,"issues":[{"rule":"scope","reason":"Élément inattendu"}]}'),
  })
  assert.equal(result.skipped, false)
  assert.equal(result.ok, true)
  assert.deepEqual(result.hits, [])
  assert.equal(result.model, 'test-model')
})

test('Mode warn : un problème sémantique produit un avertissement sans bloquer', async () => {
  const result = await semanticReview('Texte soumis', config({ mode: 'warn' }), {
    trigger: 'merge',
    fetchImpl: chatReply('{"pass":false,"issues":[{"rule":"scope","reason":"Réponse hors sujet"}]}'),
  })
  assert.equal(result.ok, true)
  assert.equal(result.hits.length, 1)
  assert.equal(result.hits[0].id, 'semantic-scope')
  assert.equal(result.hits[0].severity, 'warn')
  assert.equal(result.hits[0].message, 'Réponse hors sujet')
})

test('Mode block : un problème sémantique est classé error et bloque la réponse', async () => {
  const result = await semanticReview('Texte soumis', config({ mode: 'block' }), {
    trigger: 'release',
    fetchImpl: chatReply('{"pass":false,"issues":[{"rule":"evidence","reason":"Absence de preuve de vérification"}]}'),
  })
  assert.equal(result.ok, false)
  assert.equal(result.hits[0].severity, 'error')
})

test('Si le modèle renvoie du JSON invalide, la revue laisse passer et renseigne warning', async () => {
  const result = await semanticReview('Texte soumis', config(), {
    trigger: 'merge',
    fetchImpl: chatReply('Je pense que le texte est correct'),
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.hits, [])
  assert.match(result.warning, /JSON invalide/)
})

test('Si le modèle est indisponible, la revue laisse passer et masque les secrets dans warning', async () => {
  const result = await semanticReview('Texte soumis', config(), {
    trigger: 'merge',
    fetchImpl: async () => {
      throw new Error('boom ghp_' + 'a'.repeat(30))
    },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.hits, [])
  assert.match(result.warning, /Revue indisponible/)
  assert.ok(!result.warning.includes('ghp_'))
  assert.doesNotMatch(result.warning, /boom|aaa/)
  assert.match(result.warning, /Le service de modèles est injoignable[.]$/)
})

test('Les secrets sont masqués dans le texte avant son envoi au modèle', async () => {
  let captured = null
  const fetchImpl = async (url, init) => {
    captured = { url, body: JSON.parse(init.body) }
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"pass":true}' } }] }) }
  }
  await semanticReview('token=ghp_' + 'a'.repeat(30) + ' fin', config(), { trigger: 'merge', fetchImpl })
  assert.ok(captured)
  assert.ok(captured.url.endsWith('/chat/completions'))
  assert.equal(captured.body.model, 'test-model')
  const body = captured.body.messages[1].content
  assert.ok(!body.includes('ghp_'))
  assert.ok(body.includes('***'))
})

test('Si le délai est dépassé, la revue laisse passer et renseigne warning', async () => {
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    assert.ok(init.signal, 'Un AbortSignal doit être fourni')
    init.signal.addEventListener('abort', () => reject(new Error('aborted')))
  })
  const result = await semanticReview('Texte soumis', config({ timeoutMs: 100 }), { trigger: 'merge', fetchImpl })
  assert.equal(result.ok, true)
  assert.match(result.warning, /Revue indisponible/)
})

test('Si le statut HTTP n’est pas dans la plage 2xx, la revue laisse passer et renseigne warning', async () => {
  const result = await semanticReview('Texte soumis', config(), {
    trigger: 'merge',
    fetchImpl: async () => ({ ok: false, status: 502, json: async () => ({}) }),
  })
  assert.equal(result.ok, true)
  assert.match(result.warning, /502/)
})

test('optimizePrompt : renvoie le texte du modèle sans blancs en début ni en fin (trim)', async () => {
  const text = await optimizePrompt('Ancienne consigne', {
    baseURL: 'http://gateway.test/v1',
    model: 'm',
    fetchImpl: chatReply('  Consigne améliorée  '),
  })
  assert.equal(text, 'Consigne améliorée')
})

test('optimizePrompt : lève une erreur si le modèle répond par un texte vide ou si la configuration est incomplète', async () => {
  await assert.rejects(
    () => optimizePrompt('Ancienne', { baseURL: 'http://x', model: 'm', fetchImpl: chatReply('   ') }),
    /Le modèle a renvoyé un contenu vide/,
  )
  await assert.rejects(() => optimizePrompt('Ancienne', { fetchImpl: chatReply('x') }), /baseURL/)
  await assert.rejects(() => optimizePrompt('Ancienne', { baseURL: 'http://x', fetchImpl: chatReply('x') }), /model/)
})

test('listModels : renseigne id et label et filtre les modèles dont id est vide', async () => {
  const models = await listModels({
    baseURL: 'http://gateway.test/v1/',
    fetchImpl: async (url) => {
      assert.ok(url.endsWith('/models'))
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: 'group/a', display_name: 'Modèle A' },
            { id: 'group/b' },
            { id: '' },
            { display_name: 'Sans identifiant' },
          ],
        }),
      }
    },
  })
  assert.deepEqual(models, [
    { id: 'group/a', label: 'Modèle A' },
    { id: 'group/b', label: 'group/b' },
  ])
})

test('listModels : lève une erreur si baseURL manque ou si le statut HTTP n’est pas dans la plage 2xx', async () => {
  await assert.rejects(() => listModels({}), /baseURL/)
  await assert.rejects(
    () => listModels({ baseURL: 'http://x', fetchImpl: async () => ({ ok: false, status: 500 }) }),
    /HTTP 500/,
  )
})

test('#118 : refus modèle sans issue détaillée → diagnostic générique + ok=false en mode block', async () => {
  const cfg = config({ mode: 'block' })
  const fetchImpl = chatReply('{"pass":false,"issues":[]}')
  const result = await semanticReview('texte', cfg, { trigger: 'merge', fetchImpl })
  assert.equal(result.ok, false, 'le refus doit être conservé en mode block')
  assert.equal(result.skipped, false)
  assert.ok(result.hits.length >= 1, 'un diagnostic générique doit être fourni')
  assert.equal(result.hits[0].id, 'semantic-refusal')
  assert.equal(result.hits[0].severity, 'error')
})

test('#118 : refus modèle sans issue → mode warn ne bloque pas mais garde un diagnostic', async () => {
  const cfg = config({ mode: 'warn' })
  const fetchImpl = chatReply('{"pass":false,"issues":[]}')
  const result = await semanticReview('texte', cfg, { trigger: 'merge', fetchImpl })
  assert.equal(result.ok, true, 'le mode warn ne bloque pas')
  assert.ok(result.hits.length >= 1)
  assert.equal(result.hits[0].severity, 'warn')
})

test('La consigne fournie correspond aux deux événements relus et respecte une consigne personnelle', async () => {
  const defaults = JSON.parse(readFileSync(new URL('../gates/default.json', import.meta.url), 'utf8'))
  assert.equal(defaults.semantic.prompt, DEFAULT_SEMANTIC_PROMPT)
  assert.match(DEFAULT_SEMANTIC_PROMPT, /fusion.*publication/)
  assert.doesNotMatch(DEFAULT_SEMANTIC_PROMPT, /ticket/i)
  const sent = []
  const fetchImpl = async (_, init) => {
    sent.push(JSON.parse(init.body).messages[0].content)
    return chatReply('{"pass":true}')()
  }
  for (const trigger of ['issue.reply', 'pr.reply', 'merge', 'release']) {
    await semanticReview('Texte', config({ prompt: undefined }), { trigger, fetchImpl })
  }
  await semanticReview('Texte', config({ prompt: 'Ma consigne' }), { trigger: 'merge', fetchImpl })
  assert.deepEqual(sent, [DEFAULT_SEMANTIC_PROMPT, DEFAULT_SEMANTIC_PROMPT, 'Ma consigne'])
})

test('Un échec de transport ne révèle ni le détail technique ni la cible du service', async () => {
  const fetchImpl = async () => { throw new Error('fetch failed https://prive.test/interne') }
  const opts = { ...config().semantic, fetchImpl, locale: 'fr' }
  const expected = 'Le service de modèles est injoignable.'
  for (const operation of [() => listModels(opts), () => optimizePrompt('Consigne', opts)]) {
    await assert.rejects(operation, { message: expected, displayMessage: expected })
  }
  const result = await semanticReview('Texte', config({ mode: 'block' }), { trigger: 'release', fetchImpl, locale: 'fr' })
  assert.equal(result.ok, true)
  assert.equal(result.displayWarning, result.warning)
  assert.ok(result.warning.includes(expected))
  assert.doesNotMatch(result.warning, /fetch|prive|interne/)
})

test('Le catalogue distingue une liste vide, un délai dépassé et une réponse illisible', async () => {
  const models = (fetchImpl) => listModels({ ...config().semantic, fetchImpl })
  assert.deepEqual(await models(async () => ({ ok: true, json: async () => ({ data: [] }) })), [])
  await assert.rejects(models(async () => { throw new DOMException('aborted', 'AbortError') }), /pas répondu à temps/)
  for (const json of [async () => { throw new SyntaxError('unexpected privé') }, async () => ({ data: null })]) {
    await assert.rejects(models(async () => ({ ok: true, json })), { message: 'La réponse du service de modèles est illisible.' })
  }
})

test('La consigne de relecture et son optimisation masquent les secrets avant tout envoi', async () => {
  const bodies = []
  const prompt = 'Relire avec ghp_' + 'b'.repeat(30)
  const fetchImpl = async (_, init) => {
    bodies.push(JSON.parse(init.body).messages)
    return chatReply('{"pass":true}')()
  }
  await semanticReview('Texte', config({ prompt }), { fetchImpl, trigger: 'merge' })
  await optimizePrompt(prompt, { ...config().semantic, fetchImpl })
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0][0].content, 'Relire avec ***')
  assert.ok(bodies[1][1].content.endsWith('Relire avec ***'))
  assert.doesNotMatch(JSON.stringify(bodies), /ghp_/)
})
