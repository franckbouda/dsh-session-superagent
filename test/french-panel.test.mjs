import assert from 'node:assert/strict'
import test from 'node:test'
import { deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'

const customBrand = '设置'
const customGoal = '复制这段规则'

function renderPanel(client, locale, tab = 'overview', watchers = []) {
  const panel = client.registrations.find((registration) => registration.opts.name === 'main')
  const body = { locale, brandName: customBrand, watchers, defaults: {} }
  return walk(client.render(panel, deskQueue({ loading: false, error: null, body }, null, {}, tab)))
}

const textNodes = (nodes) => nodes.filter((node) => node.type === '#text').map((node) => node.text)

test('Panel uses the server locale for its tabs, accessible names and form fields, including regional French', () => {
  const client = loadClient()
  for (const locale of ['fr', 'fr-FR', 'fr_CA']) {
    const overview = renderPanel(client, locale)
    assert.deepEqual(overview.filter((node) => node.props?.role === 'tab').map((tab) => tab.props.children[0]), [
      'Vue d’ensemble', 'Décisions', 'Déclencheurs', 'Réglages',
    ])
    assert.equal(overview.find((node) => node.props?.role === 'tablist').props['aria-label'], 'Rubriques de SuperAgent')
    const search = overview.find((node) => node.type === 'input' && node.props.placeholder === 'Rechercher')
    assert.equal(search.props['aria-label'], 'Rechercher par dépôt, numéro ou titre')
    assert.ok(textNodes(overview).includes('Ajouter mon premier suivi'))
    const form = renderPanel(client, locale, 'trigger')
    assert.equal(form.find((node) => node.props?.id === 'watcher-new-repo').props.placeholder,
      'owner/name, gitlab:groupe/projet ou gitee:owner/name')
    assert.equal(form.find((node) => node.props?.id === 'watcher-new-ackLabel').props.placeholder, '主理鱼:已处理')
    assert.ok(textNodes(form).includes('Éléments attribués uniquement'))
  }
  // #52 : un client neuf par locale — la locale serveur non-fr ne rétrograde plus
  // un français déjà établi dans la même instance (priorité complète : voir
  // test/issue-52-locale-priority.test.mjs). Client neuf = navigateur non français.
  for (const locale of ['zh-CN', 'it']) {
    const zhClient = loadClient()
    assert.ok(textNodes(renderPanel(zhClient, locale)).includes('去添加第一条'))
    assert.ok(textNodes(renderPanel(zhClient, locale, 'trigger')).includes('只看已指派'))
  }
})

test('Chinese content owned by users keeps its original value in the French panel', () => {
  const client = loadClient()
  const item = watcher('equipe/projet', { title: '总览', note: customGoal, ackLabel: '设置' })
  const rendered = textNodes(renderPanel(client, 'fr', 'overview', [item]))
  assert.ok(rendered.includes(customBrand))
  assert.ok(rendered.includes('Objectif : ' + customGoal))
  assert.ok(rendered.includes('Étiquette de traitement : 设置'))
  assert.ok(rendered.some((text) => text.startsWith('总览 ·')))
  assert.ok(rendered.includes('1 suivi (actif : 1)'))
})

test('French gate cards translate bundled rule metadata and preserve every explicit user override', async () => {
  const { readFile } = await import('node:fs/promises')
  const defaults = JSON.parse(await readFile(new URL('../packages/dsh-gate/gates/default.json', import.meta.url), 'utf8'))
  const rule = defaults.rules.find((entry) => entry.id === 'secret')
  const client = loadClient()
  const main = client.registrations.find((entry) => entry.opts.name === 'main')

  function cards(override, preview = null) {
    const body = { locale: 'fr', watchers: [], defaults: {} }
    const queue = deskQueue({ loading: false, error: null, body }, null, {}, 'settings')
    queue[14] = 'gate'
    const rules = [{ ...rule, ...override }]
    const data = {
      config: { rules },
      displayRules: { secret: { label: 'Protéger les identifiants et les clés',
        message: 'Retirez les identifiants. Pour signaler leur présence, utilisez <redacted>.' } },
      scopes: {
        default: { config: { rules: [rule] } },
        user: { config: override ? { rules: [{ id: rule.id, ...override }] } : null },
      },
    }
    const nodes = walk(client.render(main, [...queue, data, '', 'user', null, rule.id, '', 'issue.reply',
      preview, { list: [], loading: false, error: '' }, '', null, null]))
    return textNodes(nodes)
  }

  assert.ok(cards().includes('Protéger les identifiants et les clés'))
  assert.ok(cards().includes('Retirez les identifiants. Pour signaler leur présence, utilisez <redacted>.'))
  assert.ok(cards({ label: 'Ma règle personnelle' }).includes('Ma règle personnelle'))
  assert.ok(cards({ label: rule.label }).includes(rule.label))
  const seen = cards(undefined, { ok: true, hits: [], semantic: {
    warning: '模型返回不是合法 JSON，已放行', displayWarning: 'Le modèle a renvoyé du JSON invalide.',
  } })
  assert.ok(seen.some((text) => text.includes('Le modèle a renvoyé du JSON invalide.')))
  assert.ok(seen.every((text) => !text.includes('模型返回不是合法 JSON，已放行')))
})

test('Host modal exposes its close action to assistive technology in each selected language', async () => {
  const { createHostUi } = await import('../ui-host-primitives.js')
  const React = {
    createElement: (type, props) => ({ type, props }),
    cloneElement: () => ({}),
    isValidElement: () => false,
  }
  const primitives = { Modal: () => null }
  const native = createHostUi({ React, primitives })
  const french = createHostUi({ React, primitives, localize: (_zh, fr) => fr })
  assert.equal(native.Modal({ open: true }).props.closeLabel, '关闭')
  assert.equal(french.Modal({ open: true }).props.closeLabel, 'Fermer')
})

test('The form shows the configured marker for the provider without translating the marker itself', () => {
  const client = loadClient()
  const main = client.registrations.find((entry) => entry.opts.name === 'main')
  const labels = { github: 'suivi:traité', gitlab: 'groupe::terminé', gitee: '标记' }
  const body = { locale: 'fr-FR', watchers: [], defaults: {}, defaultAckLabels: labels }
  for (const [repo, expected] of [['acme/demo', labels.github], ['gitlab:groupe/sous-groupe/demo', labels.gitlab],
    ['https://gitlab.com/groupe/demo', labels.gitlab], ['gitee:acme/demo', labels.gitee]]) {
    const queue = deskQueue({ loading: false, error: null, body }, null, {}, 'trigger')
    queue[3] = { ...queue[3], repo }
    const input = walk(client.render(main, queue)).find((node) => node.props?.id === 'watcher-new-ackLabel')
    assert.equal(input.props.placeholder, expected)
    assert.equal(input.props.value, '')
  }
})

// #148 : quand gh n'est pas connecté (premier poll), l'erreur d'identifiants doit guider —
// selon l'identifiant réellement utilisé (jeton du panneau, dossier gh dédié, compte CLI
// par défaut) — vers Réglages → Identifiants ou gh auth login, puis « Vérifier maintenant ».
// L'ouverture des réglages ne doit lancer aucune requête ; le focus va au titre Identifiants.
test('#148 : l’erreur d’identifiants guide vers les réglages ou gh auth login, sans requête', () => {
  const requests = []
  const client = loadClient({
    fetch: (...args) => { requests.push(args); return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{}') }) },
    dom: ['sa-settings-title-creds'],
  })
  const main = client.registrations.find((registration) => registration.opts.name === 'main')
  const at = new Date(Date.now() - 5 * 60000).toISOString()
  const renderWith = (credentials, extra = {}) => {
    const item = watcher('equipe/projet', {
      id: 'equipe/projet#s1', lastError: 'To get started with GitHub CLI, please run:  gh auth login',
      lastErrorKind: 'auth', lastErrorAt: at, ...extra,
    })
    const body = { locale: 'fr', watchers: [item], defaults: {}, credentials }
    return walk(client.render(main, deskQueue({ loading: false, error: null, body })))
  }

  // Aucun identifiant configuré : pointer gh auth login et les réglages.
  const text = textNodes(renderWith({ token: 'none' })).join(' | ')
  assert.ok(text.includes('gh auth login'), 'gh non connecté doit pointer gh auth login')
  assert.ok(text.includes('Réglages → Identifiants'), 'il faut pointer Réglages → Identifiants')
  assert.ok(text.includes('Vérifier maintenant'), 'il faut indiquer la nouvelle vérification')

  // Jeton du panneau configuré : l'aide dit de le remplacer, pas de reconnecter gh.
  const tokenText = textNodes(renderWith({ token: 'configured' }, { lastError: 'GitHub API 请求: 401（Bad credentials）' })).join(' | ')
  assert.ok(tokenText.includes('remplacez'), 'un jeton configuré doit être remplacé')
  assert.ok(!tokenText.includes('gh auth login'), 'une erreur de jeton du panneau ne doit pas pointer gh auth login')

  // Dossier gh dédié : reconnecter le compte de ce dossier.
  const dirText = textNodes(renderWith({ token: 'none', ghConfigDir: 'configured' })).join(' | ')
  assert.ok(dirText.includes('dossier de configuration gh dédié'), 'le dossier gh dédié doit être nommé')

  // Le bouton « Renseigner un jeton » ouvre Réglages → Identifiants : aucune requête, focus au titre.
  const nodes = renderWith({ token: 'none' })
  const button = nodes.find((node) => node.type === 'button' && node.props?.['aria-label'] === 'Renseigner un jeton')
  assert.ok(button, 'le bouton « Renseigner un jeton » doit être présent')
  client.resetStateCalls()
  requests.length = 0
  button.props.onClick()
  const calls = client.stateCalls()
  assert.ok(calls.some((call) => call.index === 14 && call.next === 'creds'), 'les réglages doivent passer à la section Identifiants')
  assert.ok(calls.some((call) => call.index === 1 && call.next === 'settings'), 'le panneau doit ouvrir l’onglet Réglages')
  assert.deepEqual(requests, [], 'l’ouverture des réglages ne lance aucune requête')
  client.flushTimers()
  assert.ok(client.focusLog().includes('sa-settings-title-creds'), 'le focus doit aller au titre Identifiants')
})

test('Editing one repository leaves its same-name counterpart on the other forge closed', () => {
  const client = loadClient()
  const main = client.registrations.find((entry) => entry.opts.name === 'main')
  const repo = 'equipe/projet'
  const sessionId = 's1'
  const watchers = ['github', 'gitlab'].map((provider) => watcher(repo, { provider, sessionId,
    id: (provider === 'github' ? '' : 'gitlab:') + repo + '#' + sessionId }))
  const body = { locale: 'fr', watchers, defaults: {}, credentials: { token: 'none' } }
  const sources = walk(client.render(main, deskQueue({ loading: false, error: null, body })))
    .filter((node) => node.props?.className === 'dt-hub3-tag')
    .map((node) => node.props.children[0])
  assert.ok(sources.includes('GitHub') && sources.includes('GitLab'))
  for (const watcher of watchers) {
    const queue = deskQueue({ loading: false, error: null, body }, watcher.id, { intervalSec: '600' })
    const forms = walk(client.render(main, queue)).filter((node) => node.type === 'form')
    assert.equal(forms.length, 1)
    assert.ok(walk(forms[0]).some((node) => node.props?.id === 'watcher-edit-' + encodeURIComponent(watcher.id) + '-intervalSec'))
  }
})
