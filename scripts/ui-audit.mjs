#!/usr/bin/env node
// Mesures statiques du panneau, disponibles en JSON pour comparer les exécutions.
//
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientSource = readFileSync(join(ROOT, 'client.js'), 'utf8')

// PORTED_CSS contient les styles repris de DSH. Les autres blocs appartiennent au plugin.
const portedMatch = clientSource.match(/const PORTED_CSS = "([\s\S]*?)";/)
const PORTED = portedMatch ? JSON.parse('"' + portedMatch[1] + '"') : ''
const ownStyleBlocks = [...clientSource.matchAll(/(?:const|let)\s+\w*(?:CSS|STYLE)\w*\s*=\s*`([\s\S]*?)`/g)]
  .map((m) => m[1])
  .join('\n')

/** Retire les commentaires CSS en conservant les échappements. */
function stripCssComments(css) {
  let out = ''
  let i = 0
  while (i < css.length) {
    const open = css.indexOf('/*', i)
    if (open < 0) { out += css.slice(i); break }
    out += css.slice(i, open)
    const close = css.indexOf('*/', open + 2)
    if (close < 0) break
    i = close + 2
  }
  return out
}

const count = (re, text) => (text.match(re) || []).length
const results = []
const add = (name, value, target, note) => {
  const ok = typeof target === 'function' ? target(value) : value <= target
  results.push({ name, value, target: typeof target === 'function' ? 'selon le critère' : target, ok, note })
}

const clickableDivs = [...clientSource.matchAll(/h\('div',\s*\{[^}]*onClick[^}]*\}/g)].map((m) => m[0])
const bareClickable = clickableDivs.filter((s) => !/role:|tabIndex:/.test(s)).length
add('Éléments cliquables sans clavier', bareClickable, 0, clickableDivs.length + ' éléments cliquables à vérifier pour role et tabIndex')

const focusRules = count(/:focus-visible/g, PORTED + ownStyleBlocks)
add('Règles :focus-visible', focusRules, (v) => v >= 1, 'Le contour doit rester visible au clavier.')

const hardcoded = count(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g, ownStyleBlocks)
add('Couleurs explicites du plugin', hardcoded, 0, 'Hors couleurs de l’anneau SVG.')

// Un bouton à icône doit comporter un nom accessible ou un texte visible.
const iconOnlyUnnamed = (() => {
  let bad = 0
  const names = []
  // Parcourir les accolades pour tolérer les gestionnaires de clic longs.
  const propsEnd = (src, from) => {
    let depth = 0
    for (let i = src.indexOf('{', from); i < src.length; i += 1) {
      if (src[i] === '{') depth += 1
      else if (src[i] === '}') { depth -= 1; if (depth === 0) return i }
    }
    return -1
  }
  const NAME_RE = new RegExp('aria-label|(^|[^a-zA-Z])label:')
  for (const m of clientSource.matchAll(/h\(Btn, \{/g)) {
    const close = propsEnd(clientSource, m.index)
    if (close < 0) continue
    const seg = clientSource.slice(m.index, close + 1)
    const tail = clientSource.slice(close + 2, close + 120)
    // Un texte conditionnel peut débuter après une expression ternaire.
    const head = tail.split(')')[0]
    if (NAME_RE.test(seg) || head.includes("'") || head.includes('"')) continue
    bad += 1
    names.push(clientSource.slice(0, m.index).split(String.fromCharCode(10)).length)
  }
  return { bad, names }
})()
add('Boutons sans nom accessible', iconOnlyUnnamed.bad, 0,
  iconOnlyUnnamed.names.length ? 'Lignes à corriger · ' + iconOnlyUnnamed.names.join(', ') : '')

// Le nombre de branches vides estime la couverture des listes, journaux, recherches et fenêtres.
const emptyBranches = count(/length === 0/g, clientSource)
add('Gestion des états vides', emptyBranches, (v) => v >= 4, 'Vérifier la liste, le journal, la recherche et la fenêtre.')

const modalKeys = ['Escape', 'trapTab(', 'restoreTo'].filter((needle) => clientSource.includes(needle)).length
add('Clavier dans les fenêtres', modalKeys + '/3', (v) => v === '3/3',
  'Vérifier Échap, le cycle Tab et le retour du focus.')

const rawButtons = count(/h\('button'/g, clientSource)
const nativeBtns = count(/h\(Btn,/g, clientSource)
add('Boutons HTML / Btn', rawButtons + '/' + nativeBtns, () => true, 'Indicateur de réutilisation des boutons de DSH.')
results[results.length - 1].raw = rawButtons
results[results.length - 1].native = nativeBtns

// Une chaîne className peut contenir plusieurs classes. Ne pas exiger le point CSS dans le code.
const ownClasses = [...new Set([...ownStyleBlocks.matchAll(/\.(sa-[a-z0-9-]+)/g)].map((m) => m[1]))]
const deadOwnClasses = ownClasses.filter((c) => count(new RegExp('(^|[^a-z0-9-])' + c + '([^a-z0-9-]|$)'), clientSource) <= 1)
add('Classes inutilisées', deadOwnClasses.length, 0, deadOwnClasses.length ? 'Classes à vérifier · ' + deadOwnClasses.join(' ') : 'Toutes les classes sont utilisées.')

const OFFICIAL_STRUCTURES = ['dt-ticket', 'dt-list', 'dt-open', 'dt-settings', 'dt-settings-nav', 'dt-timeline', 'dt-event', 'dt-disclosure']
const adopted = OFFICIAL_STRUCTURES.filter((name) => clientSource.includes(name))
add('Structures DSH réutilisées', adopted.length + '/' + OFFICIAL_STRUCTURES.length, (v) => Number(String(v).split('/')[0]) >= 4,
  'Structures utilisées · ' + adopted.join(' ') + '. Structures absentes · ' + OFFICIAL_STRUCTURES.filter((n) => !adopted.includes(n)).join(' '))

// Le texte décodé diffère du littéral de la source. Utiliser les indices du bloc pour le retirer.
const portedStart = clientSource.indexOf('const PORTED_CSS = "')
const portedEnd = portedStart >= 0 ? clientSource.indexOf('";', portedStart) + 2 : -1
const withoutPorted = (portedStart >= 0 && portedEnd > portedStart)
  ? clientSource.slice(0, portedStart) + clientSource.slice(portedEnd)
  : clientSource
// Compter les couleurs dans les ajouts au bloc CSS officiel, hors commentaires et masques.
// Un masque peut répéter une valeur hexadécimale. Compter les occurrences, sans dédoublonner.
const PORTED_NO_COMMENT = stripCssComments(PORTED)
const portedHexTotal = count(/#[0-9a-fA-F]{3,8}\b/g, PORTED_NO_COMMENT)
let portedMaskHexCount = 0
for (const m of PORTED.matchAll(/\.([a-z0-9-]+)[^{}]*\{[^{}]*mask-image[^{}]*\}/gi)) {
  portedMaskHexCount += (m[0].match(/#[0-9a-fA-F]{3,8}\b/g) || []).length
}
const portedHexLeft = Math.max(0, portedHexTotal - portedMaskHexCount)
const hexAnywhere = count(/#[0-9a-fA-F]{3,8}\b/g, withoutPorted) + portedHexLeft
add('Couleurs en dur (CSS et JS)', hexAnywhere, 0,
  'Utiliser --dsw-alias-* pour préserver les deux thèmes.')

// Comparer les références DSH au CSS officiel et à la documentation du système de conception.
// Un préfixe correct ne garantit pas que la variable existe.
const designDoc = readFileSync(join(ROOT, 'docs/design-system.fr.md'), 'utf8')
const documentedTokens = [...designDoc.matchAll(/--dsw-[a-z0-9-]+/g)].map((m) => m[0])
const officialTokens = new Set([
  ...[...PORTED.matchAll(/--dsw-[a-z0-9-]+/g)].map((m) => m[0]),
  ...documentedTokens,
])
/** Une variable doit posséder une référence dans la liste des ressources disponibles. */
const tokenIsOfficial = (token) => officialTokens.has(token)
const ourTokens = new Set([...withoutPorted.matchAll(/--dsw-[a-z0-9-]+/g)].map((m) => m[0]))
const invented = [...ourTokens].filter((token) => !tokenIsOfficial(token))
add('Variables DSH inconnues', invented.length, 0,
  invented.length ? 'Variables sans référence · ' + invented.join(' ') : ourTokens.size + ' références reconnues')

const passed = results.filter((r) => r.ok).length
const score = Math.round((passed / results.length) * 100)

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ score, passed, total: results.length, results }, null, 2))
} else {
  for (const r of results) {
    const mark = r.ok ? 'PASS' : 'FAIL'
    console.log(`${mark} ${String(r.name).padEnd(26)} ${String(r.value).padEnd(10)} cible ${r.target}`)
    if (!r.ok) console.log(`     ↳ ${r.note}`)
  }
  console.log(`\nContrôles de l’interface réussis · ${passed}/${results.length} (${score} %)`)
}
process.exit(passed === results.length ? 0 : 1)
