import assert from 'node:assert/strict'
import test from 'node:test'
import { deskQueue, loadClient, walk, watcher } from './fixtures/panel-harness.mjs'

const customBrand = 'Préférences de Léa'
const customGoal = 'Copier cette règle sans la modifier'

function renderPanel(client, locale, tab = 'overview', watchers = []) {
  const panel = client.registrations.find((registration) => registration.opts.name === 'main')
  const body = { locale, brandName: customBrand, watchers, defaults: {} }
  return walk(client.render(panel, deskQueue({ loading: false, error: null, body }, null, {}, tab)))
}

const textNodes = (nodes) => nodes.filter((node) => node.type === '#text').map((node) => node.text)

test('Le panneau utilise la locale du serveur pour ses onglets, ses noms accessibles et ses champs de formulaire, y compris le français régional', () => {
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
      'Adresse du dépôt')
    assert.ok(textNodes(form).some(text => text.includes('gitee:organisation/projet')))
    assert.equal(form.find((node) => node.props?.id === 'watcher-new-ackLabel').props.placeholder, 'SuperAgent:traité')
    assert.ok(textNodes(form).includes('Éléments attribués uniquement'))
  }
  // #52. Le premier affichage doit rester en français même si le serveur propose une autre langue.
  for (const locale of ['zh-CN', 'it']) {
    const freshClient = loadClient()
    assert.ok(textNodes(renderPanel(freshClient, locale)).includes('Ajouter mon premier suivi'))
    assert.ok(textNodes(renderPanel(freshClient, locale, 'trigger')).includes('Éléments attribués uniquement'))
  }
})

test('Un texte personnalisé par l’utilisateur garde sa valeur d’origine dans le panneau français', () => {
  const client = loadClient()
  const item = watcher('equipe/projet', { title: 'Bilan de l’équipe', note: customGoal, ackLabel: 'Préférences de Léa' })
  const rendered = textNodes(renderPanel(client, 'fr', 'overview', [item]))
  assert.ok(rendered.includes(customBrand))
  assert.ok(rendered.includes('Objectif : ' + customGoal))
  assert.ok(rendered.includes('Étiquette de traitement : Préférences de Léa'))
  assert.ok(rendered.some((text) => text.startsWith('Bilan de l’équipe ·')))
  assert.ok(rendered.includes('1 suivi (actif : 1)'))
})

test('Les cartes de contrôle françaises traduisent les métadonnées des règles embarquées et préservent toute surcharge explicite de l’utilisateur', async () => {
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
    warning: 'Sortie JSON brute non conforme', displayWarning: 'Le modèle a renvoyé du JSON invalide.',
  } })
  assert.ok(seen.some((text) => text.includes('Le modèle a renvoyé du JSON invalide.')))
  assert.ok(seen.every((text) => !text.includes('Sortie JSON brute non conforme')))
})

test('La fenêtre DSH expose la fermeture en français avec ou sans ancien service de traduction', async () => {
  const { createHostUi } = await import('../ui-host-primitives.js')
  const React = {
    createElement: (type, props) => ({ type, props }),
    cloneElement: () => ({}),
    isValidElement: () => false,
  }
  const primitives = { Modal: () => null }
  const native = createHostUi({ React, primitives })
  const legacy = createHostUi({ React, primitives, localize: () => 'Ignoré' })
  assert.equal(native.Modal({ open: true }).props.closeLabel, 'Fermer')
  assert.equal(legacy.Modal({ open: true }).props.closeLabel, 'Fermer')
})

test('Le formulaire affiche le marqueur configuré pour la forge sans traduire le marqueur lui-même', () => {
  const client = loadClient()
  const main = client.registrations.find((entry) => entry.opts.name === 'main')
  const labels = { github: 'suivi:traité', gitlab: 'groupe::terminé', gitee: 'gitee:validé' }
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
  const tokenText = textNodes(renderWith({ token: 'configured' }, { lastError: 'API GitHub : 401 (Bad credentials)' })).join(' | ')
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

// ── issue 159 : quand aucun dépôt GitHub n'est suivi, la sonde des autorisations du jeton
// est ignorée — le client ne doit plus lire une absence de résultat comme « vérification en
// cours » (état inferred qui persiste après actualisation). Quatre états distincts : sans
// objet, en cours, résultat, échec. Et le formulaire Identifiants doit rester accessible
// avant la première veille.

test('issue 159 : Réglages → Sources distingue sans objet, en cours, résultat et échec des autorisations GitHub', () => {
  const client = loadClient()
  const main = client.registrations.find((entry) => entry.opts.name === 'main')
  const sourcesText = (extra) => {
    const body = { locale: 'fr', brandName: customBrand, watchers: [], defaults: {}, credentials: {}, ...extra }
    return textNodes(walk(client.render(main, deskQueue({ loading: false, error: null, body }, null, {}, 'settings'))))
  }
  // 1. Sonde ignorée (aucun dépôt GitHub suivi) → état « sans objet » explicite.
  //    Les deux forges sont ignorées dans un profil sans veille : aucune ligne ne doit
  //    rester sur « vérification en cours », qui signifierait une sonde réellement en cours.
  const skipped = sourcesText({
    gh: { ok: null, skipped: 'Aucune veille GitHub suivie' },
    gitlab: { ok: null, skipped: 'Aucune veille GitLab suivie' },
    tokenScopes: { ok: null, skipped: 'Aucune veille GitHub suivie' },
  })
  assert.ok(skipped.includes('Sans objet : aucun dépôt GitHub suivi'),
    'sonde ignorée : les autorisations doivent afficher un état « sans objet » explicite')
  assert.ok(!skipped.includes('Vérification en cours…'),
    'sonde ignorée : l’état ne doit pas rester « vérification en cours »')
  // 2. Sonde réellement en cours (aucun résultat encore) → « vérification en cours ».
  const probing = sourcesText({
    gh: { ok: true, version: 'gh version 2.106.1' },
    gitlab: { ok: null, skipped: 'Aucune veille GitLab suivie' },
  })
  assert.ok(probing.includes('Vérification en cours…'), 'sonde en cours : l’état doit le dire')
  assert.ok(!probing.includes('Sans objet : aucun dépôt GitHub suivi'),
    'sonde en cours : ne pas confondre avec « sans objet »')
  // 3. Sonde terminée → les scopes sont listés.
  const result = sourcesText({ gh: { ok: true }, tokenScopes: { ok: true, scopes: ['repo', 'read:org'] } })
  assert.ok(result.includes('repo, read:org'), 'résultat : les scopes doivent être listés')
  // 4. Échec de la sonde → état d'échec, distinct de « sans objet ».
  const failed = sourcesText({ gh: { ok: false }, tokenScopes: { ok: false, error: 'gh: HTTP 401' } })
  assert.ok(failed.some((text) => text.includes('Échec de la vérification')), 'échec : l’état doit le dire')
  assert.ok(!failed.includes('Sans objet : aucun dépôt GitHub suivi'), 'échec : ne pas confondre avec « sans objet »')
})

test('Sources · chaque instance conseille une action adaptée sans recopier une erreur de la forge', () => {
  const client = loadClient()
  const main = client.registrations.find((entry) => entry.opts.name === 'main')
  const cases = [
    [401, 'auth-rejected', 'Vérifiez le jeton'],
    [403, 'auth-forbidden', 'Vérifiez les droits'],
    [403, 'ratelimit', 'Limite de requêtes'],
    [429, 'ratelimit', 'Limite de requêtes'],
    [404, 'not-found', 'Vérifiez l’adresse'],
    [503, 'http', 'Service indisponible'],
    [0, 'unreachable', 'Vérifiez la connexion'],
    [200, 'invalid-account', 'Compte non reconnu'],
  ]
  for (const [status, code, advice] of cases) {
    const error = 'DETAIL_DISTANT'
    const body = {
      locale: 'fr', brandName: customBrand, credentials: {}, defaults: {},
      gh: { ok: false, error }, tokenScopes: { ok: false, error },
      watchers: [{ id: 'm', repo: 'equipe/a', provider: 'gitlab' },
        { id: 'n', repo: 'equipe/b', host: 'git.exemple.fr', provider: 'gitlab' }],
      gitlab: { ok: true, login: 'alice' }, gitlabHosts: { 'git.exemple.fr': { ok: false, error, code, status } },
    }
    const nodes = textNodes(walk(client.render(main, deskQueue({ loading: false, error: null, body }, null, {}, 'settings'))))
    assert.ok(nodes.includes('gitlab.com · Disponible · @alice'), 'Un diagnostic par instance')
    const sources = nodes.find(line => line.startsWith('git.exemple.fr · '))
    assert.ok(sources?.includes('git.exemple.fr · ') && sources.includes(advice), String(sources))
    if (status >= 400) assert.ok(sources.includes('HTTP ' + status))
    if (status !== 401) assert.doesNotMatch(sources, /Vérifiez le jeton/)
    assert.doesNotMatch(nodes.join(' '), /DETAIL_DISTANT/)
  }
})

test('issue 159 : le formulaire Identifiants reste accessible avant la première veille', () => {
  const client = loadClient()
  const main = client.registrations.find((entry) => entry.opts.name === 'main')
  const body = { locale: 'fr', brandName: customBrand, watchers: [], defaults: {}, credentials: {} }
  // Navigation : la rubrique Identifiants est proposée même sans aucune veille.
  const navNodes = walk(client.render(main, deskQueue({ loading: false, error: null, body }, null, {}, 'settings')))
  const navButtons = navNodes.filter((node) => node.type === 'button'
    && String(node.props?.className || '').split(/\s+/).includes('dt-settings-link'))
  assert.ok(navButtons.some((node) => node.props.children[0] === 'Identifiants'),
    'la navigation des réglages doit proposer Identifiants avant la première veille')
  // Section : ouverte, le formulaire de saisie des jetons est bien rendu.
  const queue = deskQueue({ loading: false, error: null, body }, null, {}, 'settings')
  queue[14] = 'creds'
  const credsNodes = walk(client.render(main, queue))
  const credsText = textNodes(credsNodes)
  assert.ok(credsText.includes('Identifiants'), 'la section Identifiants doit rendre son titre')
  assert.ok(credsText.includes('Jeton GitLab'), 'le formulaire Identifiants doit rester complet (jeton GitLab)')
  assert.ok(credsNodes.some((node) => node.type === 'input' && node.props?.type === 'password'),
    'le formulaire Identifiants doit exposer ses champs de saisie')
})

test('Éditer un dépôt laisse sa version homonyme sur l’autre forge fermée', () => {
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
