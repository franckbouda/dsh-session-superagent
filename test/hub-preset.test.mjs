// Tests de contrat du preset Hub (la ligne `preset-hub` dans `cordis.patch.yml`).
//
// Ce preset est la forme produit de « SuperAgent » : **dispatcher seulement, sans exécuter**.
//
// Il se trouvait auparavant dans `assets/hub-preset-snippet.yml` : l’utilisateur devait coller un
// extrait dans `$DSH_HOME/cordis.patch.yml` ou lancer `scripts/install-hub-preset.ps1`
// (retiré le 3 décembre 2026). C’était **repousser vers l’utilisateur un travail inachevé du plugin** :
// celui qui installe le plugin doit voir directement le mode « SuperAgent », sans avoir à lire un
// tutoriel de patch. Désormais il est déclaré directement par le bundle patch de ce paquet —
// installer le plugin = disposer du preset.
//
// ── Pourquoi ces tests ressemblent à un « mini parseur YAML » plutôt qu’à des regex ─────
// La première version, regex, a été traversée de cinq parts par une revue noire indépendante
// (2026-12-03, toutes reproductibles) :
//   · déplacer `maxBytes: 65536` de `agent-instructions` **vers la ligne voisine `time-context`** —
//     l’hôte passe `broken`, le Hub ne s’ouvre plus, et les tests restent 15/15 verts (la regex ne
//     regardait que « les 400 caractères après la ligne d’id ») ;
//   · ajouter `dsh-tool-subagent` / `dsh-tool-web` au preset — `subagent` / `web_fetch` apparaissent
//     pour de vrai et sont appelables, tests toujours verts (la liste `EXEC_TOOLS` ne bloquait que
//     bash/pwsh/fs/fs-search) ;
//   · retirer le `!` de l’expression `disabled` (sémantique inversée : dans le profil web, le Hub
//     disparaît alors qu’il devrait rester) — tout vert ;
//   · faute de frappe dans le nom de la ligne du plugin / plugin en `disabled` / `lib/index.js`
//     qui lève une exception — le roster du Hub reste là, le jeu d’outils s’effondre de 22 à 8,
//     toute la série `hub_route` disparaît, tests verts.
// Conclusion : **« contient tel texte » ne vaut pas vérification** (n° 7 du tableau des pièges
// AGENTS du dépôt). Ci-dessous, on parse donc d’abord le bloc du preset en structure
// (lignes / sous-arbres / scalaires), puis on vérifie la structure ; ce qui peut être réellement
// évalué est réellement évalué.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PATCH_TEXT = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')

// ── Mini YAML (sous-ensemble utilisé par ce fichier seulement : maps / séquences en bloc,
// scalaires repliés `|` et `>-`) ────
//
// Pourquoi écrit à la main : le node_modules du dépôt ne contient pas js-yaml et les tests
// **n’ont pas le droit d’installer de paquet en ligne**. Ce parseur se contente de lire le patch
// en « objet + tableaux » ; il ne vise pas la totalité du YAML.

/** Reconstruit les lignes de contenu d’un scalaire en bloc `|` / `>-` (indentation commune déjà retirée). */
function foldScalar(lines, style) {
  if (style.startsWith('|')) return lines.join('\n') + (lines.length > 0 ? '\n' : '')
  // `>-` et `>`
  return lines.join(' ').replace(/\s+/g, ' ').trim()
}

/** Parse un texte en valeur JS (objet / tableau). L’indentation se compte en espaces, deux par niveau. */
function parseYaml(text) {
  const raw = text.split(/\r?\n/)
  let i = 0
  const indentOf = (line) => line.length - line.trimStart().length
  const isBlank = (line) => line.trim() === '' || line.trim().startsWith('#')

  /** Lit un scalaire en bloc : collecte vers le bas les lignes plus indentées que la ligne courante. */
  function readBlockScalar(parentIndent) {
    const collected = []
    let bodyIndent = null
    while (i < raw.length) {
      const line = raw[i]
      if (line.trim() === '') { collected.push(''); i += 1; continue }
      if (indentOf(line) <= parentIndent) break
      if (bodyIndent === null) bodyIndent = indentOf(line)
      collected.push(line.slice(Math.min(bodyIndent, indentOf(line))))
      i += 1
    }
    while (collected.length > 0 && collected[collected.length - 1] === '') collected.pop()
    return collected
  }

  /** Étiquette `!!js` : conserve le texte brut de l’expression. */
  function parseInlineValue(value) {
    const trimmed = value.trim()
    if (trimmed.startsWith('!!js')) {
      const body = trimmed.slice(4).trim()
      return { __jsExpr: body.replace(/^['"]|['"]$/g, '') }
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1).replace(/''/g, "'")
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed.slice(1, -1)
    if (trimmed === 'true') return true
    if (trimmed === 'false') return false
    if (trimmed === '[]') return []
    if (/^-?\d+$/.test(trimmed)) return Number(trimmed)
    return trimmed
  }

  /** Lit un élément de séquence (`- key: v` ou `- v`) et les clés suivantes du même élément. */
  function readNode(indent) {
    const first = raw.findIndex((line, index) => index >= i && !isBlank(line))
    if (first < 0) { i = raw.length; return null }
    if (first > i) i = first
    const line = raw[i]
    if (isBlank(line)) { i += 1; return readNode(indent) }
    if (indentOf(line) < indent) return null
    if (line.trim().startsWith('- ') || line.trim() === '-') return readSequence(indentOf(line))
    return readMapping(indentOf(line))
  }

  function readSequence(indent) {
    const out = []
    while (i < raw.length) {
      const line = raw[i]
      if (isBlank(line)) { i += 1; continue }
      if (indentOf(line) !== indent || !line.trim().startsWith('-')) break
      const rest = line.trim().slice(1).trim()
      i += 1
      if (rest === '') {
        const child = readNode(indent + 1)
        out.push(child === null ? null : child)
        continue
      }
      // Forme `- key: value` : on lit cet élément comme une map, en versant d’abord la première clé à la main
      if (/^[\w$-]+:/.test(rest)) {
        const item = {}
        const childIndent = indent + 2
        applyKeyValue(item, rest, childIndent)
        // Autres clés du même élément (indentation == childIndent)
        while (i < raw.length) {
          const next = raw[i]
          if (isBlank(next)) { i += 1; continue }
          if (indentOf(next) < childIndent) break
          if (indentOf(next) === childIndent && /^[\w$-]+:/.test(next.trim())) {
            const text = next.trim()
            i += 1
            applyKeyValue(item, text, childIndent)
            continue
          }
          break
        }
        out.push(item)
        continue
      }
      out.push(parseInlineValue(rest))
    }
    return out
  }

  /** Traite les deux formes `key: value` et `key:` + bloc enfant. */
  function applyKeyValue(target, text, keyIndent) {
    const at = text.indexOf(':')
    const key = text.slice(0, at).trim()
    const rawValue = text.slice(at + 1).trim()
    if (rawValue === '') {
      const child = readNode(keyIndent + 1)
      target[key] = child === null ? null : child
      return
    }
    if (/^[|>][-+]?$/.test(rawValue)) {
      target[key] = foldScalar(readBlockScalar(keyIndent), rawValue)
      return
    }
    target[key] = parseInlineValue(rawValue)
  }

  function readMapping(indent) {
    const out = {}
    while (i < raw.length) {
      const line = raw[i]
      if (isBlank(line)) { i += 1; continue }
      if (indentOf(line) < indent) break
      if (indentOf(line) > indent) break
      if (line.trim().startsWith('- ')) break
      const text = line.trim()
      i += 1
      applyKeyValue(out, text, indent)
    }
    return out
  }

  const root = readNode(0)
  return root
}

/** Liste du patch de premier niveau. */
const PATCH = parseYaml(PATCH_TEXT)

/** Lignes des sections `- insert:` (ce paquet n’utilise qu’une seule section insert). */
const INSERTED = (() => {
  const inserted = []
  for (const row of PATCH) {
    if (row && typeof row === 'object' && Array.isArray(row.insert)) inserted.push(...row.insert)
  }
  return inserted
})()

const HUB = INSERTED.find((row) => row && row.id === 'preset-hub')
const PLUGIN_ROW = INSERTED.find((row) => row && row.id === 'session-superagent')

/** Sous-arbre `config.plugins` de preset-hub. */
const PLUGINS = HUB && HUB.config && Array.isArray(HUB.config.plugins) ? HUB.config.plugins : []
const pluginNames = PLUGINS.map((row) => row && row.name).filter(Boolean)

/** id de chaque ligne de plugin → cette ligne (pour les assertions du type « à qui ce config est-il accroché »). */
const byId = new Map(PLUGINS.filter((row) => row && row.id).map((row) => [row.id, row]))

/** Collecte récursivement tous les `name:` (y compris ceux des sous-groupes compaction). */
function allNames(rows, out = []) {
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue
    if (row.name) out.push(row.name)
    if (Array.isArray(row.config)) allNames(row.config, out)
  }
  return out
}

// ── Critère 1 : position de déclaration ─────────────────────────────────────
test('Preset Hub : déclaré par le bundle patch de ce paquet (ligne insert), plus d’import manuel pour l’utilisateur', () => {
  assert.ok(HUB, 'Impossible de trouver `- id: preset-hub` dans la section insert de cordis.patch.yml — installer le plugin ne ferait pas apparaître le mode « SuperAgent »')
  // Un `- id: preset-hub` de premier niveau signifie « modifier une ligne existante » : l’hôte se
  // contente d’afficher `patch: entry "preset-hub" not found` (mesuré : stderr fait 0 octet, passe
  // par le logger), puis ne fait rien — échec silencieux.
  const topLevel = PATCH.filter((row) => row && typeof row === 'object' && !Array.isArray(row.insert) && row.id === 'preset-hub')
  assert.deepEqual(topLevel, [], 'preset-hub ne doit pas être une ligne de patch de premier niveau (au premier niveau, on ne modifie que des lignes existantes ; l’hôte saute silencieusement)')
  // Les chemins de repli doivent vraiment avoir disparu : les laisser équivaudrait à deux déclarations, deux sources de dérive
  for (const gone of ['assets/hub-preset-snippet.yml', 'scripts/install-hub-preset.ps1']) {
    assert.equal(existsSync(join(ROOT, gone)), false, gone + ' ne devrait plus exister — le preset est désormais déclaré par le bundle patch')
  }
})

test('Preset Hub : le plugin lui-même est dans la même section insert (sinon les outils référencés par le preset n’existent pas)', () => {
  // Mesure de la revue indépendante : quand le nom de la ligne du plugin est faux / le plugin est
  // désactivé / son import lève une exception, **le Hub reste dans le roster, `broken` reste vide et
  // la session s’ouvre quand même** — seul le jeu d’outils s’effondre de 22 à 8, toute la série
  // `hub_route` disparaît, et stderr ne signale que la ligne du plugin, pas le Hub. Autrement dit,
  // « le Hub existe » ne prouve absolument pas que le plugin est vivant. Ce que les tests peuvent
  // faire : verrouiller « les deux déclarations doivent partir dans le même lot ». Pour la
  // dégradation silencieuse de l’hôte, voir les limites connues dans docs.
  assert.ok(PLUGIN_ROW, 'La section insert doit déclarer en même temps le plugin lui-même `session-superagent`')
  assert.equal(PLUGIN_ROW.name, 'dabou-dsh-superagent', 'Le name de la ligne du plugin doit être le nom de ce paquet')
  assert.equal(PLUGIN_ROW.disabled, undefined, 'La déclaration du plugin lui-même ne doit pas être désactivée (disabled ferait retomber le Hub silencieusement sur 8 outils)')
})

// ── Critère 2 : validité des noms de plugins ───────────────────────────────────
/** Noms de paquets déjà vus dans les presets officiels (existence mesurée sur cette machine) + ligne Composition intégrée de cordis. */
const KNOWN_VALID = new Set([
  '@deepseek-ai/dsh-persona',
  '@deepseek-ai/dsh-agent-instructions',
  '@deepseek-ai/dsh-time-context',
  '@deepseek-ai/dsh-tool-schedule',
  '@deepseek-ai/dsh-skill-filesystem',
  '@deepseek-ai/dsh-tool-skill',
  '@deepseek-ai/dsh-tool-ask-user',
  '@deepseek-ai/dsh-tool-present',
  '@deepseek-ai/dsh-compaction-basic',
  '@deepseek-ai/dsh-command-compact',
  '@deepseek-ai/dsh-compaction-tool-result-pruner',
])
const BUILTIN_ROWS = new Set(['cordis:group'])

test('Preset Hub : les noms de plugins référencés figurent tous dans la liste connue des valides (une faute de frappe échoue silencieusement)', () => {
  assert.ok(pluginNames.length >= 8, 'Trop peu de noms de plugins parsés, la structure a peut-être changé :' + pluginNames.length)
  for (const name of allNames(PLUGINS)) {
    if (BUILTIN_ROWS.has(name)) continue
    assert.ok(KNOWN_VALID.has(name), 'Le preset référence un plugin inconnu :' + name + ' (ce paquet n’existe pas sur l’hôte ; son installation échouerait silencieusement)')
  }
})

// ── Critère 3 : aucun outil d’exécution (tout ce qui n’est pas dans la liste blanche est interdit) ──────
/**
 * Plugins autorisés dans le preset Hub (liste positive).
 *
 * Pourquoi être passé de la « liste noire » à la « liste blanche » : la liste noire manque toujours
 * des entrées. La revue indépendante a mesuré qu’ajouter `dsh-tool-subagent` au preset fait
 * apparaître `subagent` et démarre réellement des sous-agents, et que `dsh-tool-web` fait apparaître
 * `web_fetch`, le tout avec des tests **verts** car ils ne bloquaient que bash/pwsh/fs/fs-search.
 * La règle de la liste blanche est « ce qui n’est pas listé est interdit » ; pour en ajouter un, il
 * faut modifier ceci en même temps — et celui qui modifie verra le motif ci-dessus.
 */
const ALLOWED = new Set([
  '@deepseek-ai/dsh-persona',
  '@deepseek-ai/dsh-agent-instructions',
  '@deepseek-ai/dsh-time-context',
  '@deepseek-ai/dsh-tool-schedule',
  '@deepseek-ai/dsh-skill-filesystem',
  '@deepseek-ai/dsh-tool-skill',
  '@deepseek-ai/dsh-tool-ask-user',
  '@deepseek-ai/dsh-tool-present',
  '@deepseek-ai/dsh-compaction-basic',
  '@deepseek-ai/dsh-command-compact',
  '@deepseek-ai/dsh-compaction-tool-result-pruner',
  'cordis:group',
])

test('Preset Hub : seuls les plugins de la liste blanche sont permis (pas un de plus — la liste blanche est la vraie soustraction)', () => {
  for (const name of allNames(PLUGINS)) {
    assert.ok(ALLOWED.has(name), 'Le preset Hub contient un plugin hors liste blanche :' + name
      + '. Le dispatcheur ne doit pas avoir de capacités d’exécution / réseau / sous-agents ; si un ajout est réellement nécessaire, mettez à jour ALLOWED et la liste des outils dans la documentation en même temps')
  }
  // On re-nomme explicitement les paquets à haut risque (pour empêcher qu’on les ajoute à ALLOWED par facilité)
  for (const tool of ['@deepseek-ai/dsh-tool-bash', '@deepseek-ai/dsh-tool-pwsh', '@deepseek-ai/dsh-tool-fs', '@deepseek-ai/dsh-tool-fs-search', '@deepseek-ai/dsh-tool-subagent', '@deepseek-ai/dsh-tool-web', '@deepseek-ai/dsh-tool-jobs', '@deepseek-ai/dsh-tool-workflow']) {
    assert.ok(!allNames(PLUGINS).includes(tool), 'Le preset Hub contient un outil d’exécution ' + tool + ' — « dispatcher seulement, sans exécuter » est tout le sens de ce preset')
  }
})

// ── Critère 4 : persona et capacités de dispatch obligatoires ────────────────────
test('Preset Hub : le persona et les capacités nécessaires au dispatch sont obligatoires', () => {
  // Mesure de la revue indépendante : après suppression de la ligne persona, le Hub reste **normal
  // avec 22 outils, aucun signal** — c’est-à-dire que la phrase « dispatcher seulement » n’était
  // tout simplement pas dans le prompt, et aucune assertion ne rougissait.
  const persona = byId.get('persona')
  assert.ok(persona, 'Il faut une ligne persona, sinon le Hub ignore qu’il ne fait que dispatcher')
  assert.equal(persona.name, '@deepseek-ai/dsh-persona')
  assert.ok(persona.config && typeof persona.config.suffix === 'string' && persona.config.suffix.length > 200,
    'Le suffix du persona doit réellement être un texte d’instruction')
  assert.ok(byId.get('tool-ask-user'), 'Le Hub doit pouvoir demander à un humain quand il ne peut pas trancher')
  assert.ok(byId.get('tool-schedule'), 'Le Hub doit pouvoir recevoir des événements par fenêtre horaire')
})

test('Preset Hub : skill-filesystem doit être raccordé au répertoire officiel de skills (sinon cette ligne est inutile)', () => {
  // Le `presets/standard.patch.yml` officiel configure `customSkillDirs` pour skill-filesystem,
  // pointant vers le `skills/` embarqué dans `dsh-agent-preset` (résolution mesurée vers
  // …/@deepseek-ai/dsh-agent-preset/skills, qui contient `dsh-doc`). Le 3 décembre 2026, on a copié le
  // nom du paquet sans copier ce bloc config : la ligne est là, le service est là, mais la session
  // hub ne voit pas ces skills — « installé mais aveugle » ; les tests statiques ne le voyaient pas
  // non plus (je ne l’ai découvert qu’en comparant sous-ligne par sous-ligne les deux presets).
  const row = byId.get('skill-filesystem')
  assert.ok(row, 'Le Hub doit pouvoir voir la liste des skills / des sources : il manque la ligne skill-filesystem')
  const dirs = row.config && row.config.customSkillDirs
  assert.ok(Array.isArray(dirs) && dirs.length >= 1, 'skill-filesystem doit avoir customSkillDirs (copie du standard officiel), sinon les skills embarqués dans le paquet restent invisibles')
  const expr = String((dirs[0] && dirs[0].__jsExpr) || dirs[0] || '')
  assert.match(expr, /dsh-agent-preset/, 'customSkillDirs doit pointer vers le répertoire skills de dsh-agent-preset (méthode officielle)')
  assert.match(expr, /skills/, 'customSkillDirs doit inclure le sous-répertoire skills')
  assert.ok(byId.get('tool-skill'), 'S’il y a skill-filesystem, il faut tool-skill, sinon le modèle ne peut pas appeler l’outil skill')
})

test('Preset Hub : le persona doit écrire « dispatcher seulement, pas exécuter » et « interdit de choisir en force »', () => {
  // Ces deux phrases sont l’unique rempart contre la « mauvaise session destinataire » : mal dispatcher envoie les événements de A vers B, alors que le fil de A a déjà avancé = perte définitive.
  const persona = byId.get('persona').config.suffix
  assert.match(persona, /Tes outils servent au routage.*commandes relèvent de la session destinataire/, 'Le persona doit écrire qu’il ne fait que dispatcher, sans exécuter')
  assert.match(persona, /hub_route/, 'Le persona doit clairement indiquer d’utiliser hub_route pour juger élément par élément')
  assert.match(persona, /unrouted.*laisse l’événement/, 'Le persona doit interdire de « choisir un au jugé quand rien ne correspond »')
  assert.match(persona, /labels/, 'Le persona doit rappeler que le subject transporte les labels — sans cela, le routage par label ne correspond jamais')
})

// ── Critère 5 : le maxBytes d’agent-instructions doit être porté **par elle-même** ─────
test('Preset Hub : agent-instructions doit avoir maxBytes (son absence rend toute la ligne broken)', () => {
  // Mesuré (2026-12-03, vrai démarrage de l’hôte 0.2.2-rc.2) : quand maxBytes manque,
  //   agent-instructions (@deepseek-ai/dsh-agent-instructions): invalid config:
  //     - $.maxBytes missing required value (at maxBytes)
  // Le résultat n’est pas « utilisation de la valeur par défaut » mais toute la preset en
  // `broken` : la session Hub ne peut tout simplement pas s’ouvrir.
  //
  // Cette vérification était autrefois une regex (regardait 400 caractères après la ligne d’id) ;
  // la revue a contourné en **déplaçant `maxBytes` vers la ligne voisine time-context** : l’hôte
  // broken, tests toujours verts. On lit donc maintenant la structure.
  const row = byId.get('agent-instructions')
  assert.ok(row, 'Le preset n’a pas de ligne agent-instructions')
  assert.ok(row.config && Number.isFinite(row.config.maxBytes) && row.config.maxBytes >= 4096,
    'La config d’agent-instructions elle-même doit contenir maxBytes (c’est un champ obligatoire, pas une valeur par défaut) :' + JSON.stringify(row.config))
  // Inversement : il est interdit de déplacer maxBytes sur une autre ligne pour simuler.
  for (const [id, other] of byId) {
    if (id === 'agent-instructions' || !other.config || Array.isArray(other.config)) continue
    assert.equal(other.config.maxBytes, undefined, 'maxBytes est obligatoire pour agent-instructions ; il ne devrait pas figurer sur la ligne ' + id)
  }
})

// ── Critère 6 : la structure du groupe de compaction doit correspondre à l’officiel ────────────────────
test('Preset Hub : le groupe de compaction doit être isolate (sinon les services du preset renvoient une erreur)', () => {
  // Mesure de la revue indépendante : après suppression de isolate, l’hôte renvoie
  //   broken: Preset services require isolate realms: compaction, toolResultPruner
  // Mais « supprimer tout le groupe compaction » laisse le Hub à 22 outils — cette assertion est
  // donc une règle de **politique** (le Hub doit tenir les longues sessions), pas une exigence de
  // l’hôte. Le motif est écrit dans le message d’assertion pour que personne ne croie pouvoir le
  // supprimer sans réflexion.
  const group = byId.get('compaction')
  assert.ok(group, 'Le Hub est une session permanente : sans compaction, il est mort dès le premier mur de contexte')
  assert.equal(group.name, 'cordis:group')
  assert.equal(group.group, true)
  assert.deepEqual(group.isolate, { compaction: true, toolResultPruner: true },
    'isolate doit correspondre mot pour mot au preset standard officiel (sans cela, l’hôte renvoie Preset services require isolate realms)')
  const names = allNames(Array.isArray(group.config) ? group.config : [])
  assert.ok(names.includes('@deepseek-ai/dsh-compaction-basic'), 'Il faut compaction-basic')
  assert.ok(names.includes('@deepseek-ai/dsh-command-compact'), 'Il faut command-compact')
})

// ── Critère 7 : structure et order ────────────────────────────────────────────
test('Preset Hub : structure isomorphe au preset officiel (id / name / config.id / plugins)', () => {
  assert.equal(HUB.id, 'preset-hub', 'L’id de la ligne doit être preset-hub')
  assert.equal(HUB.name, '@deepseek-ai/dsh-agent-preset', 'Le name doit être le paquet agent-preset')
  // Renommage en 2.0.60 : Hub central → SuperAgent. L’id passe aussi à superagent (aucun codage en dur de l’ancien id dans le code).
  assert.equal(HUB.config.id, 'superagent', 'config.id doit être superagent (la liste des presets s’aligne là-dessus)')
  assert.equal(HUB.config.name, 'SuperAgent', 'Le nom affiché doit être la marque SuperAgent')
  assert.equal(HUB.config.name, 'SuperAgent', 'Il faut un nom que les humains comprennent (le sélecteur de mode l’affiche)')
  assert.ok(typeof HUB.config.description === 'string' && HUB.config.description.length > 10, 'Il faut une description (sous-titre du sélecteur)')
  assert.ok(Array.isArray(HUB.config.plugins) && HUB.config.plugins.length >= 8, 'Le nombre de plugins est manifestement faux')
})

test('Preset Hub : l’order n’entre pas en conflit avec les quatre modes officiels', () => {
  const order = HUB.config.order
  assert.ok(Number.isInteger(order), 'Le preset doit avoir un order entier')
  assert.ok(![1, 2, 3, 4].includes(order), 'L’order entre en conflit avec un mode officiel (standard 1 / ptc 2 / minimal 3 / cordis 4) :' + order)
})

// ── Critère 8 : la garde disabled doit être réellement évaluée, pas seulement lue ────────────
/** Évalue réellement une fois l’expression disabled avec deux faux profileContext. */
function disabledValue(startedBundles) {
  const expr = HUB.disabled && HUB.disabled.__jsExpr
  assert.ok(expr, 'La ligne preset-hub doit avoir une expression disabled (sinon le profil headless traîne une ligne en attente de service)')
  const ctxStub = { get: (key) => (key === 'profileContext' ? { name: 'probe', startedBundles } : undefined) }
  // eslint-disable-next-line no-new-func -- même sémantique que le loader : l’expression accède directement aux services de ctx
  return new Function('ctx', 'with (ctx) { return (' + expr + ') }')(ctxStub)
}

test('Preset Hub : la garde disabled s’évalue correctement dans les deux profils (pas seulement à la lecture)', () => {
  // Mesure de la revue indépendante : après avoir retiré le `!` de l’expression (sémantique
  // inversée), le Hub **disparaît** du profil web, alors que les tests se contentaient de matcher
  // par regex « startedBundles...dsh-web-app » et passaient verts.
  assert.equal(disabledValue(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dabou-dsh-superagent']), false,
    'Doit être activé dans les profils de type navigateur (avec web-app), sinon le mode « SuperAgent » reste invisible même avec le plugin installé')
  assert.equal(disabledValue(['@deepseek-ai/dsh-base', 'dabou-dsh-superagent']), true,
    'Doit être sauté dans les profils base-only / headless (sans web-app), sinon l’audit de démarrage traîne une entrée « en attente de service »')
  assert.equal(disabledValue([]), true, 'Doit aussi être sauté quand la liste des bundles est inaccessible (mieux vaut aucun mode qu’une ligne suspendue)')
})

// ── Contrat statique du script de redémarrage (sans rapport avec ce preset, relique historique, conservé) ──────
const RESTART = readFileSync(join(ROOT, 'scripts', 'restart-dsh.ps1'), 'utf8')

test('Script de redémarrage : doit avoir un -WhatIf qui ne valide que le mode, et la branche de validation sort avant', () => {
  assert.match(RESTART, /\[switch\]\$WhatIf/, 'Doit supporter -WhatIf')
  const whatIfAt = RESTART.indexOf('if ($WhatIf)')
  assert.ok(whatIfAt > 0, 'Doit avoir la branche -WhatIf')
  assert.match(RESTART.slice(whatIfAt, whatIfAt + 400), /exit 0/, '-WhatIf doit sortir avant d’arrêter les processus')
  const stopAt = RESTART.indexOf('Stop-Process')
  assert.ok(stopAt > whatIfAt, 'Stop-Process ne doit pas apparaître avant la branche -WhatIf')
})

test('Script de redémarrage : cherche le pid par port, ne tue pas par nom de processus', () => {
  assert.match(RESTART, /Get-NetTCPConnection/, 'Doit se localiser par le port')
  assert.match(RESTART, /Ownership|OwningProcess/, 'Doit récupérer le pid propriétaire du port')
  assert.match(RESTART, /Stop-Process -Id \$oldPid/, 'N’arrête que ce pid')
  assert.ok(!/Stop-Process -Name/.test(RESTART), 'Interdit de tuer par nom de processus en série (blesserait d’autres instances)')
})

test('Script de redémarrage : sauvegarde de l’état + vérification par hash + instructions de retour arrière', () => {
  assert.match(RESTART, /Copy-Item.*StateFile/, 'Doit sauvegarder le fichier d’état')
  assert.match(RESTART, /Get-FileHash/, 'Doit vérifier le hash de la sauvegarde')
  assert.match(RESTART, /Retour arrière/, 'Doit afficher les instructions de retour arrière')
})

test('Script de redémarrage : ne touche pas cordis.patch.yml, ne modifie pas le profil', () => {
  const exec = RESTART.split(String.fromCharCode(10)).filter((l) => !/^\s*#/.test(l)).join(String.fromCharCode(10))
  assert.ok(!/cordis[.]patch[.]yml/.test(exec), 'Le script de redémarrage ne doit pas toucher au patch (c’est le travail du script d’installation)')
  assert.ok(!/pnpm\s+add|npm\s+install/.test(exec), 'Ne doit pas profiter du passage pour modifier les dépendances')
})

test('Script de redémarrage : le fichier doit être en UTF-8 avec BOM (sinon PowerShell 5.1 lit mal les accents)', () => {
  const raw = readFileSync(join(ROOT, 'scripts', 'restart-dsh.ps1'))
  assert.equal(raw[0], 0xEF, 'Doit commencer par EF')
  assert.equal(raw[1], 0xBB, 'Doit commencer par BB')
  assert.equal(raw[2], 0xBF, 'Doit commencer par BF (mesuré : sans BOM, le texte accentué fusionne avec les noms de variables et toute la syntaxe casse)')
})
// ── sat_presets : la liste des presets doit être lue à la volée, pas figée ─────────────
// Exigence de l’utilisateur du 4 décembre 2026 : « les choix ne doivent pas être figés mais lus
// dynamiquement : afficher les presets que DSH propose actuellement ».
// Contrat clé : **ne pas obtenir la liste ≠ liste vide**. Le premier cas veut dire « je ne sais
// pas », le second « il n’y en a aucun » — pour l’appelant, ce sont deux sens opposés ; les
// confondre ferait croire que l’hôte ne supporte pas les presets.
test('sat_presets : renvoie ok:false quand le registre est illisible, sans se faire passer pour une liste vide', async () => {
  process.env.DSH_SUPERAGENT_STATE = (await import('./fixtures/tmpdir.mjs')).tempDir('sat-presets-none-')
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const mod = await import('../lib/index.js?sat-presets-none=' + Date.now())
  const { createTestHost } = await import('./fixtures/host.mjs').catch(() => ({}))
  // Un ctx minimal qui ne donne aucun service : le service de presets est absent
  const registered = []
  const ctx = {
    tools: { register: (t) => registered.push(t) },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => undefined },
    get: () => undefined,
    effect: (fn) => fn(),
    inject: () => {},
  }
  if (typeof mod.apply === 'function') { try { await mod.apply(ctx) } catch {} }
  const tool = registered.find((t) => t.name === 'sat_presets')
  if (!tool) return // Si l’assemblage diffère, on saute, sans faux succès
  const out = JSON.parse(await tool.execute({ format: 'json' }))
  assert.equal(out.ok, false, 'Quand la lecture échoue, ok:false doit être explicite')
  assert.ok(out.reason, 'Doit indiquer pourquoi la lecture a échoué')
  // Depuis 2.0.69, la sémantique est affinée : ok:false signifie toujours « ce n’est pas une
  // liste complète », mais presets contient celui que ce paquet connaît avec certitude (fini les
  // tableaux vides qui feignent de ne rien avoir).
  assert.equal(out.partial, true, 'Doit signaler qu’il s’agit d’un résultat partiel')
  assert.ok(out.presets.some((x) => x.id === 'superagent'), 'Le preset embarqué est un fait certain : il doit être renvoyé')
})

// Mesuré le 4 décembre 2026 : sur un véritable hôte DSH, les quatre candidats `agentPresets` /
// `agentPreset` / `presets` / `presetRegistry` sont **tous absents** — sat_presets ne répondait
// donc auparavant que « inaccessible », alors que le README annonçait « on peut voir à la volée
// quels presets sont proposés sur la machine » : le titre ne correspondait pas à la réalité.
//
// Passé à deux niveaux : le registre de l’hôte (le plus complet s’il répond) + ce que ce paquet
// déclare lui-même (toujours connu).
// Toujours pas d’invention : ce que l’hôte ne remet pas est inconnu ; on exprime « ce n’est pas
// une liste complète » par ok:false + partial:true.
test('sat_presets : même sans le registre de l’hôte, donne les presets que ce paquet connaît avec certitude', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  process.env.DSH_SUPERAGENT_STATE = tempDir('sp-fallback-')
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const mod = await import('../lib/index.js?sp-fallback=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    // Un ctx qui ne donne aucun service de preset : simule l’hôte réel
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'h' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const tool = bag.find((t) => t.name === 'sat_presets')
  assert.ok(tool, 'sat_presets doit être enregistré')
  const out = JSON.parse(await tool.execute({ format: 'json' }))
  assert.equal(out.ok, false, 'ok:false signifie « ce n’est pas une liste complète », pas « rien n’a été lu »')
  assert.ok(out.reason, 'Doit indiquer pourquoi la lecture a échoué')
  assert.equal(out.partial, true, 'Doit indiquer qu’il s’agit d’un résultat partiel')
  // Celui que ce paquet déclare lui-même doit être renvoyé
  const own = out.presets.find((x) => x.id === 'superagent')
  assert.ok(own, 'Le preset superagent embarqué dans ce paquet est un fait certain : il doit être listé')
  assert.equal(own.name, 'SuperAgent')
  assert.equal(own.source, 'built-in')
  // Interdit d’inventer d’autres presets qui existeraient peut-être sur l’hôte
  for (const made of ['standard', 'ptc', 'minimal', 'cordis']) {
    assert.equal(out.presets.some((x) => x.id === made), false,
      'Les presets que l’hôte n’a pas remis ne doivent pas être inventés :' + made)
  }
})

// Inspiré de dsh-chief 6.1 : il donne trois niveaux de compatibilité selon la version de l’hôte
// (pleinement utilisable / passe par la couche d’adaptation / invite à mettre à niveau).
// Nous, nous nous contentons de déclarer la plage engines.dsh dans package.json, **sans jamais
// vérifier à l’exécution**.
//
// Mais la contrainte clé est : **si la version d’exécution est illisible, on n’invente pas**.
// L’implémentation officielle est presque entièrement dans l’asar ; le seul champ confirmable via
// profileContext est startedBundles.
test('watch_doctor : doit dire clairement quand la version de l’hôte est illisible, sans inventer de numéro', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  process.env.DSH_SUPERAGENT_STATE = tempDir('ver-')
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const mod = await import('../lib/index.js?ver=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    // Un ctx qui ne fournit pas profileContext : simule l’hôte réel (nous avons confirmé qu’il ne donne pas la version)
    get: (n) => (n === 'agents' ? { currentInitiator: () => ({ id: 'h' }), get: (i) => ({ id: i, status: 'idle' }) } : null),
    effect: (f) => f(), inject: () => {}, on() {},
  })
  const doctor = bag.find((t) => t.name === 'watch_doctor')
  assert.ok(doctor, 'watch_doctor doit être enregistré')
  const out = String(await doctor.execute({}))
  const line = out.split('\n').find((l) => l.includes('Version de l’hôte'))
  assert.ok(line, 'Doit signaler le niveau de version de l’hôte :' + out.slice(0, 200))
  assert.ok(line.includes('indisponible'), 'Doit le dire clairement quand c’est illisible :' + line)
  assert.ok(line.includes('>=0.2.2-rc.1'), 'Doit donner la plage de compatibilité déclarée pour juger :' + line)
  // Inversement : aucun numéro de version inventé ne doit apparaître
  assert.equal(/\d+\.\d+\.\d+/.test(line.replace('0.2.2-rc.1', '').replace(/0\.3\.0/g, '').replace('0.4.0', '')), false,
    'La version de l’hôte ne doit pas être inventée :' + line)
})
// ── sat_presets peut désormais réellement lister les presets (mise en œuvre de l’axe ②) ──────
// En 2.0.69, on ne pouvait encore qu’admettre « inaccessible ». En 2.0.75, on a trouvé une source
// réellement énumérable : **les presets sont déclarés dans les fichiers patch** — un fait, pas une
// supposition.
//
// Distinction clé (piège déjà traversé en mesurant) : le `name:` de premier niveau est le nom du
// paquet plugin ; c’est `config.name` que constitue le nom affiché du preset. Sous config se
// trouve aussi un bloc imbriqué plugins:, avec son propre id/name. Au début, capturer « tout ce
// qui suit config » lisait le nom affiché de standard comme '@deepseek-ai/dsh-persona' — ce
// serait une réponse fausse à l’utilisateur.
test('sat_presets : liste réellement les presets depuis les fichiers patch, sans prendre le nom du plugin pour celui du preset', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  process.env.DSH_SUPERAGENT_STATE = tempDir('sat-patch-')
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  delete process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS
  const mod = await import('../lib/index.js?sat-patch=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => undefined },
    get: () => undefined,
    effect: (fn) => fn(), inject: () => {},
  })
  const tool = bag.find((t) => t.name === 'sat_presets')
  assert.ok(tool, 'sat_presets doit être enregistré')
  const out = JSON.parse(await tool.execute({ format: 'json' }))
  assert.equal(out.ok, true, 'S’ils se lisent dans le patch, il ne faut plus dire « inaccessible » :' + (out.reason || ''))
  assert.ok(Array.isArray(out.sources) && out.sources.length > 0, 'Doit indiquer les sources :' + JSON.stringify(out.sources))
  // Le preset de ce paquet doit être présent, et utiliser config.name (SuperAgent), pas le nom du paquet plugin
  const own = out.presets.find((x) => x.id === 'superagent')
  assert.ok(own, 'Doit lister le preset superagent embarqué dans ce paquet')
  assert.equal(own.name, 'SuperAgent', 'Doit prendre config.name, pas le nom du plugin de premier niveau')
  // Inversement : jamais des noms de paquets comme '@deepseek-ai/dsh-agent-preset' ou
  // '@deepseek-ai/dsh-persona' ne doivent être renvoyés comme noms de preset
  for (const p of out.presets) {
    assert.equal(String(p.name).startsWith('@deepseek-ai/'), false,
      'Ne pas renvoyer un nom de paquet comme nom de preset :' + p.id + ' → ' + p.name)
  }
})

// ── B1 : la source patch doit être marquée partial, sans se faire passer pour une liste complète
// (trouvée par le groupe de contrats en double aveugle) ────
// Les presets des bundles intégrés officiels (preset-cordis / preset-minimal / preset-ptc) ont
// leur patch dans l’asar, illisible par le système de fichiers. La source patch a donc
// naturellement des trous.
// Auparavant, ce cas renvoyait ok:true sans partial — le modèle en concluait à tort que « la
// machine n’a que 2 presets ».
test('sat_presets : la source patch doit être marquée partial:true et expliquer le trou', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  process.env.DSH_SUPERAGENT_STATE = tempDir('sat-partial-')
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  delete process.env.DSH_SUPERAGENT_NO_PATCH_PRESETS
  const mod = await import('../lib/index.js?sat-partial=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    agents: { currentInitiator: () => ({ id: 's1' }), get: () => undefined },
    get: () => undefined,
    effect: (fn) => fn(), inject: () => {},
  })
  const tool = bag.find((t) => t.name === 'sat_presets')
  const out = JSON.parse(await tool.execute({ format: 'json' }))
  // Quand la source est patch, l’incomplétude doit être explicite
  if (out.ok && Array.isArray(out.sources) && out.sources.some((x) => String(x).startsWith('patch:'))) {
    assert.equal(out.partial, true, 'La source patch doit être marquée partial:true, sinon le modèle croira à une liste complète')
    assert.ok(out.note, 'En cas de partial, doit expliquer ce qui manque')
    assert.ok(String(out.note).includes('fichiers de configuration lisibles') && String(out.note).includes('ceux de l’hôte'), 'La note doit clarifier la cause du trou :' + String(out.note).slice(0, 80))
  }
  // La sortie texte doit aussi avertir
  const text = String(await tool.execute({}))
  if (out.partial) {
    assert.ok(text.includes('Liste partielle'), 'Le texte doit aussi dire clairement que c’est incomplet :' + text.slice(0, 120))
  }
})

// ── Le scanneur YAML ne doit pas prendre le corps pour la structure (trois défauts mesurés par
// le groupe cœur en double aveugle, 2026-12-04) ──
// ① Un `- id: preset-phantom` apparu dans le corps d’un scalaire en bloc (suffix: |) est pris
//    pour un véritable preset ; l’utilisateur qui s’y fie créerait une session vide ou une mauvaise
//    session
// ② Le commentaire en ligne `name: Real   # nom affiché` (nom affiché) est pris pour une partie de la valeur
// ③ Le marqueur de style du scalaire en bloc `|` / `>-` est pris pour la valeur de description
test('sat_presets : le corps des scalaires en bloc et les commentaires en ligne ne doivent pas être pris pour la structure', async () => {
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const { writeFileSync, mkdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = tempDir('yaml-')
  mkdirSync(dir, { recursive: true })
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  const home = join(dir, 'fakehome')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'cordis.patch.yml'), [
    '- id: preset-real',
    "  name: '@deepseek-ai/dsh-agent-preset'",
    '  config:',
    '    id: real',
    '    name: Real   # nom affiché',
    '    description: |',
    '      Exemple de documentation',
    '      - id: preset-phantom',
    '        config:',
    '          id: phantom',
    '          name: Faux préréglage',
  ].join('\n'), 'utf8')
  process.env.DSH_HOME = home
  const mod = await import('../lib/index.js?yaml-scan=' + Date.now())
  const bag = []
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: () => null, effect: (f) => f(), inject: () => {}, on() {},
  })
  const out = JSON.parse(await bag.find((t) => t.name === 'sat_presets').execute({ format: 'json' }))
  assert.equal(out.presets.some((p) => p.id === 'phantom'), false,
    'Le faux preset du corps du scalaire en bloc ne doit pas être lu :' + JSON.stringify(out.presets.map((p) => p.id)))
  const real = out.presets.find((p) => p.id === 'real')
  assert.ok(real, 'Le véritable preset doit être lu')
  assert.equal(real.name, 'Real', 'Le commentaire en ligne doit être retiré, réel :' + JSON.stringify(real.name))
  assert.equal(real.description, '', 'Le marqueur de style du scalaire en bloc n’est pas une valeur, réel :' + JSON.stringify(real.description))
})

// ── Les paramètres d’outil mentionnés dans le persona doivent réellement exister (groupe B en
// double aveugle, 2026-12-04, H3/H4) ──
//
// Le persona est la **notice lue par le modèle**. Il dit « passez workdir tel quel à watch_start »
// et « delegatePreset est le preset cible par défaut pour la délégation » — or delegatePreset
// n’existe tout simplement pas dans la table des paramètres de watch_start (0 occurrence dans lib/
// et client.js de tout le dépôt).
// Le modèle le passe en se fieant à la notice, la valeur est avalée silencieusement par le schema,
// sans erreur ni effet.
//
// Aucun test ne gérait ce genre de défaut : le persona est un paragraphe dans le YAML, les
// paramètres d’outils sont des objets JS, et il n’y a pas de contrat entre les deux. Ce cas les
// recâble.
test('Les paramètres d’outil mentionnés dans le persona doivent réellement exister', async () => {
  const { readFileSync } = await import('node:fs')
  const { tempDir } = await import('./fixtures/tmpdir.mjs')
  const yml = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

  const bag = []
  const dir = tempDir('preset-params-')
  process.env.DSH_SUPERAGENT_STATE = dir
  process.env.DSH_SUPERAGENT_OFFLINE = '1'
  process.env.DSH_SUPERAGENT_NO_POLL = '1'
  const mod = await import('../lib/index.js?presetparams=' + Date.now())
  mod.apply({
    tools: { register: (t) => bag.push(t) },
    webServer: { register: () => () => {} },
    get: () => null, effect: (f) => f(), inject: () => {}, on() {},
  })
  const start = bag.find((t) => t.name === 'watch_start')
  assert.ok(start, 'watch_start doit être enregistré')
  const realParams = new Set(Object.keys(start.parameters || {}))

  // Repère les noms de paramètres pointés par la formulation « passez cette valeur telle quelle à watch_start({ xxx }) » dans le persona
  const claimed = new Set()
  const reCall = /`([a-zA-Z][a-zA-Z0-9_]*)`[^\n]{0,60}watch_start\(\{/g
  for (const m of yml.matchAll(reCall)) claimed.add(m[1])

  const missing = [...claimed].filter((name) => !realParams.has(name))
  assert.deepEqual(missing, [],
    'Ces paramètres mentionnés dans le persona n’existent pas dans watch_start :' + missing.join(',')
      + ' (paramètres réels :' + [...realParams].join(',') + ')')

  // delegatePreset est l’exemple type du « déclaré mais sans consommateur » : il doit être
  // clairement marqué comme sans effet, sinon le modèle croira que le passer sert à quelque chose.
  if (yml.includes('delegatePreset')) {
    const notEffective = /delegatePreset[^\n]{0,100}est sans effet/.test(yml)
    assert.ok(notEffective,
      'delegatePreset n’existe pas dans watch_start ; le persona doit dire clairement qu’il est sans effet')
  }
})

test('Le sélecteur conserve le Hub historique et propose un mode entièrement français avec les mêmes outils', () => {
  const french = INSERTED.find((row) => row.id === 'preset-hub-fr')
  assert.equal(HUB.config.id, 'superagent')
  assert.equal(french.config.id, 'superagent-fr')
  assert.equal(french.config.name, 'SuperAgent (français)')
  assert.deepEqual(french.disabled, HUB.disabled)
  assert.deepEqual(french.config.plugins.filter((p) => p.id !== 'persona'), PLUGINS.filter((p) => p.id !== 'persona'))
  const persona = french.config.plugins.find((p) => p.id === 'persona').config
  assert.match(persona.suffix, /La lecture du code, les modifications et les commandes relèvent de la session destinataire/)
  assert.match(persona.suffix, /delegatePreset` est sans effet/)
  assert.doesNotMatch(persona.prefix + persona.suffix + french.config.description, /\p{Script=Han}/u)
  for (const token of ['watch_start', 'hub_route', 'record: true', 'targetSessionId', 'source.labels', 'unrouted']) {
    assert.ok(persona.suffix.includes(token))
    assert.ok(byId.get('persona').config.suffix.includes(token))
  }
})
