// Tests unitaires des fonctions pures de scripts/audit-contrast.mjs.
//
// pourquoi les tester à part : le contrôle de contraste le plus redouté est « la formule est fausse mais a l’air juste » — le piège rencontré lors de la vérification ponctuelle de 0.9.187
// (color-mix() non analysable → fond calculé comme blanc pur → ratio gonflé de 0,7) : la formule était juste, c’est l’analyse qui était fausse.
// on fige donc ici trois choses :
//   ① la formule WCAG 2.1 elle-même (noir/blanc = 21, même couleur = 1) ;
//   ② l’analyse des couleurs (y compris la forme `color(srgb … / α)` que getComputedStyle renvoie pour color-mix()) ;
//   ③ le jugement des seuils (texte 4.5 / grand texte 3 / non-texte 3 / exemption désactivé) ;
//   ④ les règles d’exemption (séparateur décoratif / variation du texte en état sélectionné) — chacune est accompagnée d’un cas inverse « ne devrait pas être exempté ».
// ce sont toutes des fonctions pures, sans navigateur ni réseau, exécutables directement en CI.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_THRESHOLDS,
  EXEMPT_RULES,
  srgbChannelToLinear,
  relativeLuminance,
  contrastRatio,
  parseColorString,
  alphaOver,
  isLargeText,
  requiredRatio,
  judge,
  selectionExemption,
  decorativeBorderExemption,
  blockingViolation,
  aggregate,
  toHex,
} from '../scripts/audit-contrast.mjs'

const BLACK = { r: 0, g: 0, b: 0, a: 1 }
const WHITE = { r: 255, g: 255, b: 255, a: 1 }
const near = (actual, expected, tolerance = 0.01) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, 'attendu ' + expected + ' ± ' + tolerance + ', réel ' + actual)

// ── ① formule WCAG 2.1 ────────────────────────────────────────────────

test('contraste noir/blanc = 21 (l’ancre WCAG 2.1)', () => {
  near(contrastRatio(WHITE, BLACK), 21, 1e-9)
  // indépendant de l’ordre : L1 est toujours le côté le plus clair
  near(contrastRatio(BLACK, WHITE), 21, 1e-9)
})

test('contraste d’une couleur à elle-même = 1 (blanc sur blanc, noir sur noir, n’importe quelle couleur sur elle-même)', () => {
  near(contrastRatio(WHITE, WHITE), 1, 1e-9)
  near(contrastRatio(BLACK, BLACK), 1, 1e-9)
  const gray = { r: 129, g: 139, b: 152, a: 1 }
  near(contrastRatio(gray, gray), 1, 1e-9)
})

test('Luminance relative du blanc, du noir et du gris moyen', () => {
  near(relativeLuminance(WHITE), 1, 1e-9)
  near(relativeLuminance(BLACK), 0, 1e-9)
  // le sRGB 0.5 de #808080 linéarisé donne 0.2158, L = 0.2158 (les trois canaux ont la même valeur)
  near(relativeLuminance({ r: 128, g: 128, b: 128, a: 1 }), 0.2158, 0.001)
})

test('la linéarisation sRGB change de régime à 0.04045 (les petites valeurs passent par /12.92, pas par la fonction puissance)', () => {
  near(srgbChannelToLinear(0.04045), 0.04045 / 12.92, 1e-12)
  near(srgbChannelToLinear(1), 1, 1e-12)
  near(srgbChannelToLinear(0), 0, 1e-12)
})

test('la formule donne sur de vraies paires de couleurs des valeurs concordantes avec les outils WCAG (#767676 sur #fff ≈ 4.54)', () => {
  // c’est le gris « juste au-dessus de 4.5 » couramment utilisé dans le cercle WCAG : la formule n’est donc pas inventée
  near(contrastRatio({ r: 0x76, g: 0x76, b: 0x76, a: 1 }, WHITE), 4.54, 0.01)
})

// ── ② analyse des couleurs ─────────────────────────────────────────────────────

test('hex : 3/4/6/8 chiffres se lisent tous, alpha normalisé par /255', () => {
  assert.deepEqual(parseColorString('#f00'), { r: 255, g: 0, b: 0, a: 1 })
  assert.deepEqual(parseColorString('#0f08'), { r: 0, g: 255, b: 0, a: 136 / 255 })
  assert.deepEqual(parseColorString('#818b98'), { r: 129, g: 139, b: 152, a: 1 })
  assert.deepEqual(parseColorString('#96C70080'), { r: 150, g: 199, b: 0, a: 128 / 255 })
  assert.equal(parseColorString('#ggg'), null)
  assert.equal(parseColorString('#12345'), null)
})

test('rgb()/rgba() : l’ancienne syntaxe à virgules et la nouvelle syntaxe à espaces/slaches donnent le même résultat', () => {
  const expected = { r: 154, g: 103, b: 0, a: 1 }
  assert.deepEqual(parseColorString('rgb(154, 103, 0)'), expected)
  assert.deepEqual(parseColorString('rgba(154, 103, 0, 1)'), expected)
  assert.deepEqual(parseColorString('rgb(154 103 0)'), expected)
  assert.deepEqual(parseColorString('rgb(154 103 0 / 1)'), expected)
  // canaux en pourcentage + alpha en pourcentage
  assert.deepEqual(parseColorString('rgba(100%, 0%, 0%, 50%)'), { r: 255, g: 0, b: 0, a: 0.5 })
  near(parseColorString('rgba(0, 0, 0, 0.35)').a, 0.35, 1e-9)
})

test('color(srgb …) se lit — c’est exactement la forme que getComputedStyle renvoie pour color-mix() (piège ①)', () => {
  // le tour précédent analysait avec la regex /^rgba?\(/ et échouaitnet sur ce genre de chaîne → traité comme transparent → fond de pastille calculé comme blanc pur → ratio gonflé.
  assert.deepEqual(parseColorString('color(srgb 0.603922 0.403922 0 / 0.12)'), { r: 154, g: 103, b: 0, a: 0.12 })
  assert.deepEqual(parseColorString('color(srgb 0 0 0)'), BLACK)
  assert.deepEqual(parseColorString('color(srgb 1 1 1 / 50%)'), { r: 255, g: 255, b: 255, a: 0.5 })
})

test('mots-clés et transparence : transparent est un « noir entièrement transparent », pas « pas de couleur »', () => {
  assert.deepEqual(parseColorString('transparent'), { r: 0, g: 0, b: 0, a: 0 })
  assert.deepEqual(parseColorString('WHITE'), WHITE)
  assert.deepEqual(parseColorString('green'), { r: 0, g: 128, b: 0, a: 1 })
  assert.equal(parseColorString('currentcolor'), null)
})

test('quand elle ne peut pas analyser, retourne null — ne pas deviner', () => {
  for (const input of ['', '   ', 'oklab(0.5 0.1 0.1 / 0.2)', 'not-a-color', null, undefined, 42]) {
    assert.equal(parseColorString(input), null, 'ne devrait pas analyser : ' + String(input))
  }
})

// ── composition (source-over) ─────────────────────────────────────────────

test('alphaOver : noir semi-transparent sur blanc ≈ gris médian, entièrement transparent ne change pas le fond', () => {
  const half = alphaOver(WHITE, { r: 0, g: 0, b: 0, a: 0.5 })
  assert.deepEqual(half, { r: 128, g: 128, b: 128, a: 1 })
  assert.deepEqual(alphaOver(WHITE, { r: 255, g: 0, b: 0, a: 0 }), WHITE)
  assert.deepEqual(alphaOver(BLACK, WHITE), WHITE)
})

test('reproduction de bout en bout du piège ① : le fond ambre à 12 % composé doit donner #f3ede0, ratio ≈ 4.17 (pas 4.87)', () => {
  // l’analyse par regex du tour précédent traitait cette couche comme transparente, le fond était donc calculé comme #ffffff, d’où la fausse conclusion 4.87.
  const amber = parseColorString('#9a6700')
  const layer = parseColorString('color(srgb 0.603922 0.403922 0 / 0.12)')
  const tagBackground = alphaOver(WHITE, layer)
  assert.equal(toHex(tagBackground), '#f3ede0')
  near(contrastRatio(amber, tagBackground), 4.17, 0.01)
  // comparaison : traité à tort comme transparent, on obtiendrait 4.87 — 0.7 d’écart, de quoi faire passer un « non conforme » en « conforme »
  near(contrastRatio(amber, WHITE), 4.87, 0.01)
})

// ── ③ jugement des seuils ─────────────────────────────────────────────────────

test('grand texte : ≥24px en normal, ou ≥18.66px avec graisse ≥700', () => {
  assert.equal(isLargeText(28, 700), true)
  assert.equal(isLargeText(24, 400), true)
  assert.equal(isLargeText(18.66, 700), true)
  assert.equal(isLargeText(18.66, 400), false)
  assert.equal(isLargeText(18, 700), false) // 18px manque 0.66, ne compte pas comme grand texte
  assert.equal(isLargeText(14, 500), false)
  assert.equal(isLargeText(0, 700), false)
})

test('requiredRatio : texte 4.5 / grand texte 3 / bordure et surface de contrôle 3', () => {
  assert.equal(requiredRatio({ kind: 'text', fontSize: 14, fontWeight: 400 }), DEFAULT_THRESHOLDS.text)
  assert.equal(requiredRatio({ kind: 'text', fontSize: 28, fontWeight: 700 }), DEFAULT_THRESHOLDS.largeText)
  assert.equal(requiredRatio({ kind: 'border' }), DEFAULT_THRESHOLDS.nonText)
  assert.equal(requiredRatio({ kind: 'surface' }), DEFAULT_THRESHOLDS.nonText)
  // les seuils sont remplaçables
  assert.equal(requiredRatio({ kind: 'text', fontSize: 14 }, { text: 7, largeText: 4.5, nonText: 3 }), 7)
})

test('judge : exactement 4.5 passe, 4.49 ne passe pas ; le grand texte est jugé sur 3', () => {
  assert.deepEqual(judge({ kind: 'text', fontSize: 14, fontWeight: 400, ratio: 4.5 }), { need: 4.5, status: 'pass' })
  assert.deepEqual(judge({ kind: 'text', fontSize: 14, fontWeight: 400, ratio: 4.49 }), { need: 4.5, status: 'fail' })
  assert.deepEqual(judge({ kind: 'text', fontSize: 28, fontWeight: 700, ratio: 3 }), { need: 3, status: 'pass' })
  assert.deepEqual(judge({ kind: 'text', fontSize: 28, fontWeight: 700, ratio: 2.99 }), { need: 3, status: 'fail' })
  assert.deepEqual(judge({ kind: 'border', ratio: 3 }), { need: 3, status: 'pass' })
  assert.deepEqual(judge({ kind: 'border', ratio: 1.36 }), { need: 3, status: 'fail' })
  assert.deepEqual(judge({ kind: 'surface', ratio: 1.06 }), { need: 3, status: 'fail' })
})

test('judge : exemption des contrôles désactivés (mais ils sont quand même mesurés et listés)', () => {
  const disabled = { kind: 'text', fontSize: 12, fontWeight: 400, ratio: 1.81, exempt: 'Commande désactivée (exemption WCAG 1.4.3)' }
  assert.deepEqual(judge(disabled), { need: 4.5, status: 'exempt' })
})

test('judge : ratio injoignable (NaN) compte toujours comme échec, pas de passage silencieux', () => {
  assert.equal(judge({ kind: 'text', fontSize: 14, fontWeight: 400, ratio: NaN }).status, 'fail')
  assert.equal(judge({ kind: 'text', fontSize: 14, fontWeight: 400 }).status, 'fail')
})

test('toHex : complétion par zéros, arrondi, bornage', () => {
  assert.equal(toHex({ r: 0, g: 0, b: 0 }), '#000000')
  assert.equal(toHex({ r: 255, g: 255, b: 255 }), '#ffffff')
  assert.equal(toHex({ r: 1, g: 15, b: 16 }), '#010f10')
  assert.equal(toHex({ r: -5, g: 300, b: 128.4 }), '#00ff80')
})

// ── ④ règles d’exemption ─────────────────────────────────────────────────────
//
// la rédaction de cette section est délibérée : chaque exemption est accompagnée d’un cas « presque identique mais qui ne devrait pas être exempté ».
// la forme de défaillance la plus dangereuse des règles d’exemption n’est pas « ne pas s’appliquer », mais « s’appliquer trop largement » — cela ferait disparaître en silence les vrais problèmes.

/** crée un échantillon surface minimal (= le remplissage de l’état sélectionné), avec les mêmes champs que la forme mesurée par le navigateur. */
const surfaceSample = (ratio, textShift, extra = {}) => Object.assign({
  kind: 'surface',
  selector: 'button.dt-settings-link[type="button"][aria-current="page"]',
  fontSize: 13,
  fontWeight: 500,
  control: true,
  exempt: '',
  exemptKind: '',
  fg: '#f6f8fa',
  bg: '#ffffff',
  ratio,
  page: 'Paramètres (sources)',
  textShift,
}, extra)

test('exemption ③ : en état sélectionné, quand le texte du même élément varie fortement (14.84 vs 6.11 = 2.43×), l’écart de remplissage de 1.06 n’est pas compté', () => {
  // mesure en clair : remplissage #f6f8fa sur fond blanc 1.06 ; texte du même élément #1f2328 14.84 ; non sélectionné #59636e 6.11.
  const light = selectionExemption(surfaceSample(1.06, { selected: 14.84, resting: 6.11 }))
  assert.ok(light.includes('14.84') && light.includes('6.11'), 'le motif doit porter les deux valeurs mesurées : ' + light)
  assert.ok(light.includes('2.43'), 'le motif doit porter le facteur de variation du ratio : ' + light)
  // mesure en sombre : remplissage 1.09, texte 14.64 vs 8.98 = 1.63×, idem.
  const dark = selectionExemption(surfaceSample(1.09, { selected: 14.64, resting: 8.98 }))
  assert.ok(dark.includes('1.63'), 'le groupe sombre doit aussi passer : ' + dark)
})

test('exemption ③ inverse : si le texte ne varie quasi pas (<1.5×), pas d’exemption — le lecteur ne voit pas la sélection', () => {
  // 7.00 vs 6.11 = 1.15× : l’écart de remplissage 1.06 n’a toujours aucun autre indice, doit continuer à signaler en rouge.
  assert.equal(selectionExemption(surfaceSample(1.06, { selected: 7.0, resting: 6.11 })), '')
  // 9.00 vs 6.11 = 1.47× : manque un tout petit peu, toujours pas laissé passer (le seuil est dur, pas « c’est presque bon »).
  assert.equal(selectionExemption(surfaceSample(1.06, { selected: 9.0, resting: 6.11 })), '')
  // 9.20 vs 6.11 = 1.51× : franchit le seuil. Ce cas prouve que la ligne précédente n’est pas un faux test « qui retourne toujours vide ».
  assert.notEqual(selectionExemption(surfaceSample(1.06, { selected: 9.2, resting: 6.11 })), '')
  // le seuil lui-même doit être lisible dans les constantes, pas caché dans un if
  assert.equal(EXEMPT_RULES.selectionColorShift, 1.5)
  assert.equal(EXEMPT_RULES.selectionTextRatio, 4.5)
})

test('exemption ③ inverse : si le texte lui-même n’atteint pas 4.5, pas d’exemption — doit juger « texte pas assez lisible » plutôt que « distingué par le texte »', () => {
  // la variation est grande (4.20 vs 1.20 = 3.5×), mais le texte en état sélectionné ne fait que 4.20 < 4.5 : c’est le texte le problème, on ne peut pas laisser passer.
  assert.equal(selectionExemption(surfaceSample(1.06, { selected: 4.2, resting: 1.2 })), '')
  // exactement 4.50 passe (même critère de frontière que judge)
  assert.notEqual(selectionExemption(surfaceSample(1.06, { selected: 4.5, resting: 2.0 })), '')
})

test('exemption ③ inverse : sans comparaison ou comparaison à 0, jamais d’exemption — « pas mesuré » ne vaut pas « conforme »', () => {
  assert.equal(selectionExemption(surfaceSample(1.06, null)), '')
  assert.equal(selectionExemption(surfaceSample(1.06, { selected: 14.84 })), '')
  assert.equal(selectionExemption(surfaceSample(1.06, { selected: 14.84, resting: 0 })), '')
  assert.equal(selectionExemption(surfaceSample(1.06, { selected: NaN, resting: 6.11 })), '')
  // la règle ne vaut que pour surface : le même texte (kind=text) n’y est pas soumis
  const text = { kind: 'text', fontSize: 13, fontWeight: 400, ratio: 4.2, textShift: { selected: 14.84, resting: 6.11 } }
  assert.equal(selectionExemption(text), '')
})

test('exemption ② : séparateur décoratif exempté, jamais dans le code de sortie ; bordures de contrôle et texte signalés en rouge comme avant', () => {
  const decorative = { kind: 'border', control: false, ratio: 1.36 }
  assert.notEqual(decorativeBorderExemption(decorative), '')
  // la « coque autour d’un contrôle de formulaire » (control: true, par ex. span.dt-input) ne prend pas cette exemption — c’est précisément le vrai problème.
  assert.equal(decorativeBorderExemption({ kind: 'border', control: true, ratio: 1.36 }), '')
  // le texte et la surface de contrôle ne bénéficient pas non plus de cette exemption.
  assert.equal(decorativeBorderExemption({ kind: 'text', control: false, ratio: 3.45 }), '')
  assert.equal(decorativeBorderExemption({ kind: 'surface', control: true, ratio: 1.06 }), '')
  // critère du code de sortie (définition en un point, partagée entre le jugement et le code de sortie). La deuxième ligne est défensive : même si le jugement était cassé en fail,
  // la ligne décorative ne doit pas non plus faire passer le code de sortie à 1.
  assert.equal(blockingViolation({ kind: 'border', control: false, status: 'fail', ratio: 1.36 }), false)
  assert.equal(blockingViolation({ kind: 'border', control: true, status: 'fail', ratio: 1.36 }), true)
  assert.equal(blockingViolation({ kind: 'text', control: false, status: 'fail', ratio: 3.45 }), true)
  assert.equal(blockingViolation({ kind: 'surface', control: true, status: 'fail', ratio: 1.06 }), true)
  assert.equal(blockingViolation({ kind: 'border', control: false, status: 'pass', ratio: 3.6 }), false)
})

test('de bout en bout : après exemptions, aucun vrai problème ne manque, l’exemption désactivée reste active', () => {
  const samples = [
    // état sélectionné : remplissage 1.06 exempté grâce à la variation du texte
    surfaceSample(1.06, { selected: 14.84, resting: 6.11 }),
    // le même non sélectionné, texte 6.11 : passe
    {
      kind: 'text', selector: 'button.dt-settings-link[type="button"]', fontSize: 13, fontWeight: 400,
      control: true, exempt: '', exemptKind: '', fg: '#59636e', bg: '#ffffff', ratio: 6.11, page: 'Paramètres (sources)',
    },
    // vrai problème : bordure de contrôle 1.36 (doit rester)
    {
      kind: 'border', selector: 'button.dt-btn.dt-btn-ghost', fontSize: 14, fontWeight: 400,
      control: true, exempt: '', exemptKind: '', fg: '#ffffff', bg: '#d8dee4', ratio: 1.36, page: 'Vue d’ensemble',
    },
    // ligne décorative 1.36 (exemptée, mais toujours dans le tableau)
    {
      kind: 'border', selector: 'div.dt-tabs[role="tablist"]', fontSize: 14, fontWeight: 400,
      control: false, exempt: '', exemptKind: '', fg: '#ffffff', bg: '#d8dee4', ratio: 1.36, page: 'Vue d’ensemble',
    },
    // vrai problème : texte gris caption 3.45 (doit rester)
    {
      kind: 'text', selector: 'span.dt-count', fontSize: 14, fontWeight: 400,
      control: false, exempt: '', exemptKind: '', fg: '#818b98', bg: '#ffffff', ratio: 3.45, page: 'Vue d’ensemble',
    },
    // contrôle désactivé : l’exemption d’origine doit toujours s’appliquer, et son motif ne doit pas être réécrit par les nouvelles règles
    {
      kind: 'text', selector: 'button.dt-btn[disabled]', fontSize: 12, fontWeight: 400,
      control: true, exempt: 'Commande désactivée (exemption WCAG 1.4.3)', exemptKind: 'disabled',
      fg: '#bdc1c5', bg: '#ffffff', ratio: 1.81, page: 'En pause',
    },
  ]
  const rows = aggregate('light', samples)
  const row = (selector) => rows.find((item) => item.selector === selector)

  assert.equal(row('button.dt-settings-link[type="button"][aria-current="page"]').status, 'exempt')
  assert.equal(row('button.dt-settings-link[type="button"][aria-current="page"]').exemptKind, 'selection')
  assert.equal(row('div.dt-tabs[role="tablist"]').status, 'exempt')
  assert.equal(row('div.dt-tabs[role="tablist"]').exemptKind, 'decorative')
  assert.equal(row('button.dt-btn[disabled]').status, 'exempt')
  assert.equal(row('button.dt-btn[disabled]').exemptKind, 'disabled')
  assert.equal(row('button.dt-btn[disabled]').exempt, 'Commande désactivée (exemption WCAG 1.4.3)')
  assert.equal(row('span.dt-count').status, 'fail')
  assert.equal(row('button.dt-btn.dt-btn-ghost').status, 'fail')
  // exempter n’est pas « supprimer » : les six groupes restent dans le tableau, un par un
  assert.equal(rows.length, 6)
  // seuls les deux vrais problèmes entrent dans le code de sortie
  assert.deepEqual(
    rows.filter(blockingViolation).map((item) => item.selector).sort(),
    ['button.dt-btn.dt-btn-ghost', 'span.dt-count']
  )
})

test('exemption ③ : quand --text est durci, elle suit (le texte sélectionné entre 4.5 et 7 ne compte plus comme « assez lisible »)', () => {
  const strict = { text: 7, largeText: 4.5, nonText: 3 }
  // au critère par défaut, 6.11 est assez lisible
  assert.notEqual(selectionExemption(surfaceSample(1.06, { selected: 6.11, resting: 2.0 })), '')
  // une fois réglé à 7, ce n’est plus assez lisible — preuve que le budget ne cache pas un 4.5 codé en dur
  assert.equal(selectionExemption(surfaceSample(1.06, { selected: 6.11, resting: 2.0 }), strict), '')
  assert.equal(requiredRatio({ kind: 'text', fontSize: 13, fontWeight: 400 }, strict), 7)
})

// ── les chiffres du rapport du tour précédent : ses conclusions comme ancre de régression ───────────────────────

test('ancre de régression : les chiffres du tableau global de l’ancien rapport sont reproduits par cette formule (le critère n’a pas dérivé)', () => {
  const pairs = [
    // [premier plan, arrière-plan, ratio de l’ancien rapport, note]
    ['#818b98', '#ffffff', 3.45, 'label-caption on bg-base'],
    ['#818b98', '#f6f8fa', 3.24, 'label-caption on bg-layer-2'],
    ['#818b98', '#f3f4f6', 3.14, 'label-caption on interactive-bg-hover'],
    ['#6e7781', '#ffffff', 4.55, 'label-tertiary sur bg-base (passage à la limite)'],
    ['#59636e', '#ffffff', 6.11, 'label-secondary on bg-base'],
    ['#c6cdd5', '#ffffff', 1.60, 'border-l4 on bg-base'],
    ['#d8dee4', '#ffffff', 1.36, 'border-l3 on bg-base'],
    ['#cf222e', '#fae8ea', 4.54, 'pastille danger'],
    ['#1a7f37', '#e8f2eb', 4.43, 'pastille success (le fond de même couleur mange le texte)'],
  ]
  for (const [fg, bg, expected, label] of pairs) {
    near(contrastRatio(parseColorString(fg), parseColorString(bg)), expected, 0.011, label)
  }
})
