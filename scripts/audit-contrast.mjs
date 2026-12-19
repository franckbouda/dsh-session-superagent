#!/usr/bin/env node
// Audit reproductible des contrastes, en remplacement du contrôle ponctuel de la version 0.9.187.
// node scripts/audit-contrast.mjs                  # Deux thèmes et tableau comparatif
// node scripts/audit-contrast.mjs --light          # Thème clair
// node scripts/audit-contrast.mjs --dark           # Thème sombre
// node scripts/audit-contrast.mjs --json           # Mesures structurées pour la CI
// node scripts/audit-contrast.mjs --text=4.5 --large=3 --nontext=3
// node scripts/audit-contrast.mjs "--only=Vue d’ensemble"   # Une scène de render-preview
// node scripts/audit-contrast.mjs --browser=/chemin/vers/chrome  # Ou DSH_AUDIT_BROWSER
// Codes de sortie  0 conformité, 1 au moins un écart bloquant, 2 mesure indisponible.
// Une absence de navigateur, un échec du rendu ou une page vide donnent le code 2.
// WCAG 2.1, critère 1.4.3  Le texte courant demande 4,5:1 et le grand texte 3:1.
// Le critère 1.4.11 exige 3:1 sur la délimitation et les états des commandes.
// Le tableau conserve les mesures des commandes désactivées et séparateurs décoratifs.
// Sur un élément sélectionné, le texte peut signaler à lui seul le changement d’état.
// EXEMPT_RULES fixe les seuils de cette dernière exception. Les contre-exemples de
// test/audit-contrast.test.mjs couvrent un texte gris à 3,45 et une bordure de commande à 1,36.
// Le navigateur peut renvoyer color(srgb … / 0.12) après un color-mix(). Une lecture limitée à rgba()
// surestime le contraste d’une pastille sur fond clair (4,87 au lieu de 4,17).
// Utiliser des canevas séparés pour lire chaque couleur et composer le fond.
// Les variables de scripts/render-preview.mjs approchent les valeurs --dsw-alias-* de l’hôte.
// Les mesures réelles dans DSH restent nécessaires. Seuls les états statiques sont mesurés.
// Le survol, le focus, les animations, les fonds en dégradé et les images sont exclus.
// Seule la couleur d’une ombre sert à détecter une délimitation visible.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const HARNESS = join(ROOT, 'scripts', 'render-preview.mjs')

// Calculs purs, utilisables sous Node et dans le navigateur.

export const DEFAULT_THRESHOLDS = Object.freeze({ text: 4.5, largeText: 3, nonText: 3 })

// Convertir une composante sRGB entre 0 et 1 en intensité linéaire.
export function srgbChannelToLinear(value) {
  const v = value <= 0 ? 0 : value >= 1 ? 1 : value
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

// Luminance relative WCAG 2.1 des composantes linéarisées.
export function relativeLuminance(color) {
  const r = srgbChannelToLinear(color.r / 255)
  const g = srgbChannelToLinear(color.g / 255)
  const b = srgbChannelToLinear(color.b / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// Contraste WCAG 2.1 entre les deux luminances. Noir sur blanc donne 21, deux couleurs identiques donnent 1.
export function contrastRatio(a, b) {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const light = Math.max(la, lb)
  const dark = Math.min(la, lb)
  return (light + 0.05) / (dark + 0.05)
}

// Analyse de secours pour les couleurs CSS hexadécimales, rgb(), rgba(), color(srgb …) et quelques mots clés.
// Une syntaxe inconnue renvoie null pour éviter une estimation qui masquerait un défaut de contraste.
export function parseColorString(input) {
  if (typeof input !== 'string') return null
  const raw = input.trim()
  if (!raw) return null

  const clamp = (v, max) => (v < 0 ? 0 : v > max ? max : v)
  const named = {
    transparent: [0, 0, 0, 0],
    white: [255, 255, 255, 1],
    black: [0, 0, 0, 1],
    red: [255, 0, 0, 1],
    green: [0, 128, 0, 1],
    blue: [0, 0, 255, 1],
    gray: [128, 128, 128, 1],
    grey: [128, 128, 128, 1],
  }
  const lower = raw.toLowerCase()
  if (Object.prototype.hasOwnProperty.call(named, lower)) {
    const v = named[lower]
    return { r: v[0], g: v[1], b: v[2], a: v[3] }
  }

  if (lower[0] === '#') {
    const hex = lower.slice(1)
    if (!/^[0-9a-f]+$/.test(hex)) return null
    if (hex.length === 3 || hex.length === 4) {
      const parts = hex.split('')
      return {
        r: parseInt(parts[0] + parts[0], 16),
        g: parseInt(parts[1] + parts[1], 16),
        b: parseInt(parts[2] + parts[2], 16),
        a: hex.length === 4 ? parseInt(parts[3] + parts[3], 16) / 255 : 1,
      }
    }
    if (hex.length === 6 || hex.length === 8) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
      }
    }
    return null
  }

  // Les composantes sRGB acceptent des fractions ou des pourcentages.
  const colorFn = lower.match(/^color\(\s*srgb\s+([^)]+)\)$/)
  if (colorFn) {
    const [channelPart, alphaPart] = colorFn[1].split('/')
    const channels = channelPart.trim().split(/\s+/).filter(Boolean)
    if (channels.length < 3) return null
    const unit = (token) => (token.endsWith('%') ? parseFloat(token) / 100 : parseFloat(token))
    const values = channels.slice(0, 3).map(unit)
    const alpha = alphaPart === undefined ? 1 : unit(alphaPart.trim())
    if (values.some((v) => !Number.isFinite(v)) || !Number.isFinite(alpha)) return null
    return {
      r: Math.round(clamp(values[0], 1) * 255),
      g: Math.round(clamp(values[1], 1) * 255),
      b: Math.round(clamp(values[2], 1) * 255),
      a: clamp(alpha, 1),
    }
  }

  // Accepter les arguments séparés par des virgules ou des espaces et le canal alpha après une barre oblique.
  const rgbFn = lower.match(/^rgba?\(([^)]+)\)$/)
  if (rgbFn) {
    const [channelPart, alphaPart] = rgbFn[1].split('/')
    const channels = channelPart.trim().split(/[\s,]+/).filter(Boolean)
    if (channels.length < 3) return null
    const channel = (token) => (token.endsWith('%') ? (parseFloat(token) * 255) / 100 : parseFloat(token))
    const alphaToken = alphaPart !== undefined ? alphaPart.trim() : channels[3]
    const alpha = alphaToken === undefined
      ? 1
      : (String(alphaToken).endsWith('%') ? parseFloat(alphaToken) / 100 : parseFloat(alphaToken))
    const values = channels.slice(0, 3).map(channel)
    if (values.some((v) => !Number.isFinite(v)) || !Number.isFinite(alpha)) return null
    return {
      r: Math.round(clamp(values[0], 255)),
      g: Math.round(clamp(values[1], 255)),
      b: Math.round(clamp(values[2], 255)),
      a: clamp(alpha, 1),
    }
  }

  return null
}

// Composer la couleur du premier plan sur le fond avec la règle source-over.
export function alphaOver(bottom, top) {
  const ba = bottom.a === undefined ? 1 : bottom.a
  const ta = top.a === undefined ? 1 : top.a
  const out = ta + ba * (1 - ta)
  if (out <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  const mix = (tv, bv) => Math.round((tv * ta + bv * ba * (1 - ta)) / out)
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: out }
}

// Grand texte à partir de 24 px, ou de 18,66 px avec une graisse d’au moins 700.
export function isLargeText(fontSizePx, fontWeight) {
  const size = Number(fontSizePx)
  const weight = Number(fontWeight)
  if (!Number.isFinite(size) || size <= 0) return false
  if (size >= 24) return true
  return size >= 18.66 && Number.isFinite(weight) && weight >= 700
}

// Déterminer le seuil selon le type de mesure et la taille du texte.
export function requiredRatio(sample, thresholds = DEFAULT_THRESHOLDS) {
  const kind = sample && sample.kind
  if (kind === 'border' || kind === 'surface') return thresholds.nonText
  return isLargeText(sample && sample.fontSize, sample && sample.fontWeight) ? thresholds.largeText : thresholds.text
}

// Les mesures exemptées restent dans le rapport afin de pouvoir suivre leur évolution.
export function judge(sample, thresholds = DEFAULT_THRESHOLDS) {
  const need = requiredRatio(sample, thresholds)
  if (sample && sample.exempt) return { need, status: 'exempt' }
  const ratio = Number(sample && sample.ratio)
  const ok = Number.isFinite(ratio) && ratio + 1e-9 >= need
  return { need, status: ok ? 'pass' : 'fail' }
}

// Un séparateur décoratif ou un fond de sélection complémentaire peuvent être peu contrastés.
// Identifier ces cas explicitement permet de garder les seuils normaux pour les autres mesures.

// La sélection doit laisser le texte assez lisible, avec un contraste minimal de 4,5 même en grand corps.
// Le facteur de variation de 1,5 est propre à ce contrôle. Le panneau passe par exemple de 6,11 (#59636e)
// à 14,84 (#1f2328), soit ×2,43. Une variation de 6,11 à 7,00 (×1,15) reste insuffisante.
export const EXEMPT_RULES = Object.freeze({
  selectionTextRatio: 4.5,
  selectionColorShift: 1.5,
})

// Le tableau affiche le motif court. Le champ exempt du JSON conserve l’explication complète.
export const EXEMPT_KIND_LABELS = Object.freeze({
  disabled: 'Commande désactivée',
  boundary: 'Contour visible',
  selection: 'Variation du texte',
  decorative: 'Bordure décorative',
})

// Comparer le contraste du texte sélectionné et celui d’un témoin au repos, chacun sur son propre fond composé.
// L’exemption demande les deux mesures, une lisibilité suffisante et une variation assez marquée.
/**
 * @returns {string}
 */
export function selectionExemption(sample, thresholds = DEFAULT_THRESHOLDS, rules = EXEMPT_RULES) {
  if (!sample || sample.kind !== 'surface') return ''
  const shift = sample.textShift
  if (!shift || typeof shift !== 'object') return ''
  const selected = Number(shift.selected)
  const resting = Number(shift.resting)
  if (!Number.isFinite(selected) || !Number.isFinite(resting) || resting <= 0) return ''
  // Le seuil de grand texte ne doit jamais abaisser la valeur de 4,5.
  const needText = Math.max(
    rules.selectionTextRatio,
    requiredRatio({ kind: 'text', fontSize: sample.fontSize, fontWeight: sample.fontWeight }, thresholds)
  )
  if (!(selected + 1e-9 >= needText)) return ''
  const colorShift = selected / resting
  if (!(colorShift + 1e-9 >= rules.selectionColorShift)) return ''
  return 'Le contraste du texte passe de ' + resting.toFixed(2) + ':1 à ' + selected.toFixed(2)
    + ':1 à la sélection (×' + colorShift.toFixed(2) + ', minimum requis ' + needText + ':1). Le fond complète cet indice.'
}

// Un simple séparateur décoratif ne délimite aucune commande. Le critère 1.4.11 ne s’applique pas.
/**
 * @returns {string}
 */
export function decorativeBorderExemption(sample) {
  if (!sample || sample.kind !== 'border') return ''
  if (sample.control) return ''
  return 'Séparateur décoratif sans fonction de délimitation de commande. Le critère WCAG 1.4.11 ne s’applique pas.'
}

// Critère commun aux totaux et au code de sortie. Écarter les séparateurs décoratifs même si une erreur
// les a rangés parmi les échecs.
export function blockingViolation(row) {
  if (!row || row.status !== 'fail') return false
  if (row.kind === 'border' && !row.control) return false
  return true
}

// Formater un triplet RVB en couleur hexadécimale pour le tableau.
export function toHex(color) {
  const part = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return '#' + part(color.r) + part(color.g) + part(color.b)
}

// La fonction injectée dans l’aperçu relève les styles calculés, compose les arrière-plans des ancêtres
// puis y superpose le texte et les bordures. Node agrège les mesures et détermine les résultats.

function measurePage(cfg) {
  const result = { theme: cfg.themeLabel, samples: [], skipped: 0, errors: [] }
  const noteError = (message) => {
    if (result.errors.length < 40) result.errors.push(String(message).slice(0, 200))
  }

  // Deux canevas pour éviter qu’un fillRect de lecture écrase le fond déjà composé.
  const parseCanvas = document.createElement('canvas')
  parseCanvas.width = 1
  parseCanvas.height = 1
  const parseCtx = parseCanvas.getContext('2d', { willReadFrequently: true })

  const compCanvas = document.createElement('canvas')
  compCanvas.width = 1
  compCanvas.height = 1
  const compCtx = compCanvas.getContext('2d', { willReadFrequently: true })

  const SENTINEL = '#010203'

  // Laisser le navigateur interpréter les formes CSS calculées, notamment color(srgb … / α).
  function cssColor(value) {
    if (!value) return null
    parseCtx.fillStyle = SENTINEL
    parseCtx.fillStyle = value
    if (parseCtx.fillStyle === SENTINEL) {
      // Essayer l’analyseur JavaScript si le navigateur ne reconnaît pas la couleur.
      const fallback = parseColorString(value)
      if (!fallback) {
        noteError('Couleur illisible · ' + String(value).slice(0, 80))
        return null
      }
      return fallback
    }
    parseCtx.clearRect(0, 0, 1, 1)
    parseCtx.fillRect(0, 0, 1, 1)
    const pixel = parseCtx.getImageData(0, 0, 1, 1).data
    return { r: pixel[0], g: pixel[1], b: pixel[2], a: pixel[3] / 255 }
  }

  // Composer le fond des couches les plus profondes vers la surface, puis relire le pixel.
  function drawStack(layers) {
    compCtx.clearRect(0, 0, 1, 1)
    for (const layer of layers) {
      if (!layer || !(layer.a > 0)) continue
      compCtx.fillStyle = 'rgba(' + layer.r + ',' + layer.g + ',' + layer.b + ',' + layer.a + ')'
      compCtx.fillRect(0, 0, 1, 1)
    }
    const pixel = compCtx.getImageData(0, 0, 1, 1).data
    return { r: pixel[0], g: pixel[1], b: pixel[2], a: pixel[3] / 255 }
  }

  // Remonter les ancêtres jusqu’au premier fond opaque ou à la racine du thème.
  // Si la composition reste transparente, utiliser le fond de la page.
  function backdrop(el, root) {
    const layers = []
    let hasImage = false
    let node = el
    while (node && node.nodeType === 1) {
      const style = getComputedStyle(node)
      if (style.backgroundImage && style.backgroundImage !== 'none') hasImage = true
      const color = cssColor(style.backgroundColor)
      if (color && color.a > 0) layers.push(color)
      if (color && color.a >= 0.999) break
      if (node === root) break
      node = node.parentElement
    }
    const covered = 1 - layers.reduce((open, layer) => open * (1 - layer.a), 1)
    if (covered < 0.999) {
      const pageBackground = cssColor(getComputedStyle(document.body).backgroundColor)
      if (pageBackground && pageBackground.a > 0) layers.push(pageBackground)
    }
    return { layers: layers.reverse(), hasImage }
  }

  // Approximer l’opacité cumulée de la branche par le canal alpha du premier plan.
  function opacityOf(el, root) {
    let opacity = 1
    let node = el
    while (node && node.nodeType === 1) {
      const value = parseFloat(getComputedStyle(node).opacity)
      if (Number.isFinite(value)) opacity *= value
      if (node === root) break
      node = node.parentElement
    }
    return opacity
  }

  function isDisabled(el, root) {
    let node = el
    while (node && node.nodeType === 1) {
      if (node.hasAttribute('disabled') || node.getAttribute('aria-disabled') === 'true') return true
      if (node === root) break
      node = node.parentElement
    }
    return false
  }

  // La mesure du texte doit suivre la même règle pour la sélection et pour son témoin au repos.

  // Identifier les commandes sélectionnées, enfoncées ou courantes avec une règle commune.
  function isStateful(el) {
    return el.getAttribute('aria-pressed') === 'true'
      || el.getAttribute('aria-selected') === 'true'
      || el.getAttribute('aria-checked') === 'true'
      || /^(page|true|step|location|date|time)$/.test(el.getAttribute('aria-current') || '')
  }

  // Inclure le fond propre de l’élément, y compris le remplissage de sélection, comme pour la ligne de texte du tableau.
  function textRatioOf(el) {
    const style = getComputedStyle(el)
    const text = ownText(el)
    if (!text) return null
    const foreground = cssColor(style.color)
    if (!foreground) return null
    const back = backdrop(el, themed)
    if (back.hasImage) return null
    const background = drawStack(back.layers)
    const opacity = opacityOf(el, themed)
    const painted = alphaOver(background, {
      r: foreground.r,
      g: foreground.g,
      b: foreground.b,
      a: Math.min(1, foreground.a * opacity),
    })
    return { ratio: contrastRatio(background, painted), fg: toHex(painted), bg: toHex(background) }
  }

  // Chercher une commande visible avec la même balise et les mêmes classes, au repos et avec son propre texte.
  // L’absence de témoin donne null. Un zéro serait interprété à tort comme une mesure réelle.
  function restingTextOf(el, root) {
    const classes = (el.getAttribute('class') || '').split(/\s+/)
      .filter((name) => /^[A-Za-z0-9_-]+$/.test(name) && name !== 'active' && !/-active$/.test(name))
    if (!classes.length) return null
    const query = el.tagName.toLowerCase() + classes.map((name) => '.' + name).join('')
    let candidates = []
    try {
      candidates = Array.prototype.slice.call(root.querySelectorAll(query))
    } catch (error) {
      return null
    }
    for (const candidate of candidates) {
      if (candidate === el) continue
      if (isStateful(candidate)) continue
      if (candidate.closest && candidate.closest(SKIP)) continue
      const visible = typeof candidate.checkVisibility === 'function'
        ? candidate.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })
        : candidate.getClientRects().length > 0
      if (!visible) continue
      const measured = textRatioOf(candidate)
      if (measured) return measured
    }
    return null
  }

  // Transmettre les deux mesures à Node pour décider de l’exemption.
  function textShiftOf(el, root) {
    const selected = textRatioOf(el)
    if (!selected) return null
    const resting = restingTextOf(el, root)
    if (!resting) return null
    return { selected: selected.ratio, resting: resting.ratio }
  }

  function selectorOf(el) {
    const classes = (el.getAttribute('class') || '').split(/\s+/).filter((name) => /^(dt-|sa-|dsw-)/.test(name)).slice(0, 4)
    let out = el.tagName.toLowerCase() + classes.map((name) => '.' + name).join('')
    const attrs = ['data-tone', 'data-state', 'role', 'type', 'aria-selected', 'aria-pressed', 'aria-current', 'aria-checked']
    for (const name of attrs) {
      const value = el.getAttribute(name)
      if (value === null) continue
      out += value === '' ? '[' + name + ']' : '[' + name + '="' + value + '"]'
    }
    if (el.hasAttribute('disabled')) out += '[disabled]'
    return out
  }

  function ownText(el) {
    let text = ''
    for (const child of el.childNodes) if (child.nodeType === 3) text += child.nodeValue
    return text.replace(/\s+/g, ' ').trim()
  }

  function placeholderColor(el) {
    try {
      const style = getComputedStyle(el, '::placeholder')
      return style && style.color ? style.color : null
    } catch (error) {
      return null
    }
  }

  // L’ombre sert uniquement à déterminer la présence d’une limite visible.
  function shadowStrength(style, background) {
    const shadow = style.boxShadow
    if (!shadow || shadow === 'none') return 0
    const colors = shadow.match(/(?:rgba?|color)\([^)]*\)|#[0-9a-fA-F]{3,8}/g) || []
    let best = 0
    for (const token of colors) {
      const parsed = cssColor(token)
      if (!parsed || parsed.a <= 0) continue
      const painted = alphaOver(background, parsed)
      best = Math.max(best, contrastRatio(background, painted))
    }
    return best
  }

  const themed = Array.prototype.slice.call(document.querySelectorAll('.themed')).filter((node) => {
    const title = node.previousElementSibling
    return title && (title.textContent || '').indexOf(cfg.themeLabel) >= 0
  })[0]

  if (!themed) {
    const found = Array.prototype.slice.call(document.querySelectorAll('.themed')).map(
      (node) => ((node.previousElementSibling && node.previousElementSibling.textContent) || '?').trim()
    )
    noteError('Section « ' + cfg.themeLabel + ' » introuvable. Sections disponibles · ' + found.join(' / '))
    return result
  }

  // Distinguer les cadres du panneau et les fenêtres Orbit. Le h2 précédent appartient à l’aperçu.
  const scopes = []
  const collect = (selector, fallbackName) => {
    Array.prototype.forEach.call(themed.querySelectorAll(selector), (node) => {
      const title = node.previousElementSibling
      scopes.push({ root: node, page: ((title && title.textContent) || fallbackName).trim() })
    })
  }
  collect('.preview-frame', 'Page sans nom')
  collect('.preview-popover', 'Fenêtre Orbit')
  result.scopes = scopes.map((scope) => scope.page)

  const SKIP = '.preview-mask, .preview-title, .theme-name, script, style, head, title'

  for (const scope of scopes) {
    const nodes = [scope.root].concat(Array.prototype.slice.call(scope.root.querySelectorAll('*')))
    for (const el of nodes) {
      try {
        if (el.closest && el.closest(SKIP)) continue
        const visible = typeof el.checkVisibility === 'function'
          ? el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })
          : el.getClientRects().length > 0
        if (!visible) continue

        const style = getComputedStyle(el)
        const disabled = isDisabled(el, themed)
        const exempt = disabled ? 'Commande désactivée (exemption WCAG 1.4.3)' : ''
        // Le code stable de l’exemption reste indépendant du motif détaillé destiné à la lecture.
        const exemptKind = disabled ? 'disabled' : ''
        const opacity = opacityOf(el, themed)
        // Le critère 1.4.11 distingue les bordures des commandes et les séparateurs décoratifs.
        // Déterminer si la bordure contribue à repérer une commande.
        const control = /^(button|input|select|textarea|a)$/i.test(el.tagName)
          || ['button', 'tab', 'switch', 'checkbox', 'link', 'menuitem', 'option'].indexOf(el.getAttribute('role') || '') >= 0
          || Boolean(el.querySelector(':scope > input, :scope > textarea, :scope > select'))
        // Ignorer les éléments invisibles au repos, comme les actions .sa-dock-actions qui apparaissent au survol.
        if (opacity < 0.05) {
          result.skipped += 1
          continue
        }
        const shared = {
          page: scope.page,
          selector: selectorOf(el),
          fontSize: parseFloat(style.fontSize) || 0,
          fontWeight: parseInt(style.fontWeight, 10) || 400,
          control,
          exempt,
          exemptKind,
        }

        // Mesurer uniquement les nœuds de texte directs pour éviter les doublons avec le parent.
        let text = ownText(el)
        let textColor = style.color
        if (!text && /^(input|textarea)$/i.test(el.tagName)) {
          const value = (el.value || '').trim()
          if (value) {
            text = value
          } else if (el.getAttribute('placeholder')) {
            text = el.getAttribute('placeholder')
            textColor = placeholderColor(el) || style.color
          }
        }
        if (text) {
          const foreground = cssColor(textColor)
          const back = backdrop(el, themed)
          if (!foreground) {
            result.skipped += 1
          } else if (back.hasImage) {
            result.skipped += 1
          } else {
            const background = drawStack(back.layers)
            const painted = alphaOver(background, {
              r: foreground.r,
              g: foreground.g,
              b: foreground.b,
              a: Math.min(1, foreground.a * opacity),
            })
            result.samples.push(Object.assign({}, shared, {
              kind: 'text',
              fg: toHex(painted),
              bg: toHex(background),
              ratio: contrastRatio(background, painted),
            }))
          }
        }

        // Comparer la bordure avec le fond extérieur. Les bordures de .preview-frame et de .preview-popover
        // appartiennent au banc de mesure et restent exclues.
        let worstBorder = null
        let strongestBorder = 0
        for (const side of el === scope.root ? [] : ['Top', 'Right', 'Bottom', 'Left']) {
          const width = parseFloat(style['border' + side + 'Width'])
          const borderStyle = style['border' + side + 'Style']
          if (!(width > 0) || borderStyle === 'none' || borderStyle === 'hidden') continue
          const color = cssColor(style['border' + side + 'Color'])
          if (!color || color.a <= 0) continue
          const parent = el.parentElement || el
          const back = backdrop(parent === el ? el : parent, themed)
          if (back.hasImage) {
            result.skipped += 1
            continue
          }
          const background = drawStack(back.layers)
          const painted = alphaOver(background, {
            r: color.r,
            g: color.g,
            b: color.b,
            a: Math.min(1, color.a * opacity),
          })
          const ratio = contrastRatio(background, painted)
          strongestBorder = Math.max(strongestBorder, ratio)
          if (!worstBorder || ratio < worstBorder.ratio) {
            worstBorder = { ratio, fg: painted, bg: background }
          }
        }
        if (worstBorder) {
          result.samples.push(Object.assign({}, shared, {
            kind: 'border',
            fg: toHex(worstBorder.fg),
            bg: toHex(worstBorder.bg),
            ratio: worstBorder.ratio,
          }))
        }

        // Mesurer le fond quand il indique une sélection ou un appui. Le fond au repos est décoratif.
        if (isStateful(el)) {
          const fill = cssColor(style.backgroundColor)
          if (fill && fill.a > 0) {
            const parent = el.parentElement || el
            const back = backdrop(parent === el ? el : parent, themed)
            if (!back.hasImage) {
              const background = drawStack(back.layers)
              const painted = alphaOver(background, {
                r: fill.r,
                g: fill.g,
                b: fill.b,
                a: Math.min(1, fill.a * opacity),
              })
              const ratio = contrastRatio(background, painted)
              // Une bordure ou un anneau d’ombre qui atteint le seuil délimite déjà la commande.
              const boundary = Math.max(strongestBorder, shadowStrength(style, background))
              const boundaryExempt = boundary >= 3
                ? 'La bordure ou le contour délimite la commande (' + boundary.toFixed(2) + ':1)'
                : ''
              // Joindre les mesures du texte au repos et après sélection. Node maintient le verdict en cas de donnée manquante.
              const textShift = textShiftOf(el, scope.root)
              result.samples.push(Object.assign({}, shared, {
                kind: 'surface',
                fg: toHex(painted),
                bg: toHex(background),
                ratio,
                exempt: exempt || boundaryExempt,
                exemptKind: exemptKind || (boundaryExempt ? 'boundary' : ''),
                textShift,
              }))
            }
          }
        }
      } catch (error) {
        noteError((scope.page || '?') + ' / ' + (el.tagName || '?') + ' · ' + ((error && error.message) || error))
      }
    }
  }

  return result
}

// Options de la ligne de commande et exécution.

const THEMES = {
  light: { label: 'Thème clair', flags: null, title: 'Thème clair (rendu sans --dark)' },
  dark: { label: 'Thème sombre', flags: ['--dark'], title: 'Thème sombre (rendu avec --dark)' },
}

const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/microsoft-edge',
  '/usr/bin/microsoft-edge-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]

function findBrowser(explicit) {
  const wanted = explicit || process.env.DSH_AUDIT_BROWSER || ''
  if (wanted) return existsSync(wanted) ? wanted : null
  for (const candidate of BROWSER_CANDIDATES) if (existsSync(candidate)) return candidate
  return null
}

function parseArgs(argv) {
  const options = {
    themes: ['light', 'dark'],
    thresholds: Object.assign({}, DEFAULT_THRESHOLDS),
    json: false,
    only: '',
    browser: '',
    help: false,
  }
  for (const arg of argv) {
    if (arg === '--json') options.json = true
    else if (arg === '--dark') options.themes = ['dark']
    else if (arg === '--light') options.themes = ['light']
    else if (arg === '--both') options.themes = ['light', 'dark']
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg.startsWith('--text=')) options.thresholds.text = Number(arg.slice('--text='.length))
    else if (arg.startsWith('--large=')) options.thresholds.largeText = Number(arg.slice('--large='.length))
    else if (arg.startsWith('--nontext=')) options.thresholds.nonText = Number(arg.slice('--nontext='.length))
    else if (arg.startsWith('--only=')) options.only = arg.slice('--only='.length)
    else if (arg.startsWith('--browser=')) options.browser = arg.slice('--browser='.length)
    else throw new Error('Argument inconnu « ' + arg + ' ». Consultez --help.')
  }
  for (const [name, value] of Object.entries(options.thresholds)) {
    if (!Number.isFinite(value) || value <= 0) throw new Error('Seuil invalide pour ' + name + '=' + value)
  }
  return options
}

// Réutiliser les fonctions pures dans le script injecté pour conserver les mêmes calculs des deux côtés.
function buildPageScript(themeLabel) {
  const helpers = [parseColorString, alphaOver, contrastRatio, relativeLuminance, srgbChannelToLinear, toHex]
    .map((fn) => fn.toString())
    .join('\n\n')
  const payload = JSON.stringify({ themeLabel })
  return '<script>\n(function () {\n' + helpers + '\n\n' + measurePage.toString() + '\n\n'
    + 'var __result = measurePage(' + payload + ')\n'
    + 'var __pre = document.createElement("pre")\n'
    + '__pre.id = "__audit_result__"\n'
    + '__pre.textContent = JSON.stringify(__result)\n'
    + 'document.documentElement.appendChild(__pre)\n'
    + '})()\n</script>'
}

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&amp;/g, '&')
}

function browserArgs(profileDir) {
  return [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--mute-audio',
    '--force-color-profile=srgb',
    '--hide-scrollbars',
    '--window-size=1000,1000',
    '--user-data-dir=' + profileDir,
    '--virtual-time-budget=5000',
    '--dump-dom',
  ]
}

// Rendre l’aperçu, injecter le script, lancer le navigateur puis recueillir les mesures.
function measureTheme(themeKey, options, browser) {
  const spec = THEMES[themeKey]
  const workdir = mkdtempSync(join(tmpdir(), 'zhuli-contrast-' + themeKey + '-'))
  try {
    const harnessHtml = join(workdir, 'harness.html')
    const auditHtml = join(workdir, 'audit.html')
    const harnessArgs = [HARNESS, harnessHtml].concat(spec.flags || [])
    if (options.only) harnessArgs.push('--only=' + options.only)
    try {
      execFileSync(process.execPath, harnessArgs, { cwd: ROOT, stdio: 'pipe', timeout: 120000 })
    } catch (error) {
      const stderr = (error && error.stderr ? error.stderr.toString() : '').trim()
      throw new Error('Échec de render-preview.mjs (' + themeKey + ') · ' + (stderr || (error && error.message) || error))
    }

    writeFileSync(auditHtml, readFileSync(harnessHtml, 'utf8') + buildPageScript(spec.label))

    let dom = ''
    try {
      dom = execFileSync(browser, browserArgs(join(workdir, 'profile')).concat([pathToFileURL(auditHtml).href]), {
        encoding: 'utf8',
        maxBuffer: 512 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 180000,
      })
    } catch (error) {
      if (error && error.status === null) throw new Error('Arrêt anormal du navigateur sans interface ' + browser)
      dom = (error && error.stdout) || ''
      if (!dom) throw new Error('Échec du navigateur sans interface (' + themeKey + ') · ' + ((error && error.message) || error))
    }

    const matched = dom.match(/<pre id="__audit_result__">([\s\S]*?)<\/pre>/)
    if (!matched) throw new Error('Mesures introuvables dans la page (' + themeKey + '). Vérifiez le rendu de l’aperçu.')
    let parsed = null
    try {
      parsed = JSON.parse(decodeEntities(matched[1]))
    } catch (error) {
      throw new Error('JSON de mesures invalide (' + themeKey + ') · ' + ((error && error.message) || error))
    }
    return parsed
  } finally {
    rmSync(workdir, { recursive: true, force: true })
  }
}

// Conserver en priorité le motif déjà fourni par le navigateur pour une commande désactivée ou un contour visible.
// Évaluer ensuite les exceptions des séparateurs décoratifs et des fonds de sélection.
function exemptionFor(sample, thresholds) {
  if (sample.exempt) return { kind: sample.exemptKind || 'declared', reason: sample.exempt }
  const selection = selectionExemption(sample, thresholds)
  if (selection) return { kind: 'selection', reason: selection }
  const decorative = decorativeBorderExemption(sample)
  if (decorative) return { kind: 'decorative', reason: decorative }
  return null
}

// Regrouper les mesures par sélecteur, couleur et typographie. Compter les nœuds et dédupliquer les pages.
export function aggregate(themeKey, samples, thresholds = DEFAULT_THRESHOLDS) {
  const groups = new Map()
  for (const sample of samples) {
    const exemption = exemptionFor(sample, thresholds)
    const key = [
      sample.kind, sample.selector, sample.fg, sample.bg,
      sample.kind === 'text' ? sample.fontSize + '/' + sample.fontWeight : '-', exemption ? exemption.kind : '0', sample.control ? '1' : '0',
    ].join('\u0001')
    let group = groups.get(key)
    if (!group) {
      group = {
        theme: themeKey,
        kind: sample.kind,
        selector: sample.selector,
        fg: sample.fg,
        bg: sample.bg,
        fontSize: sample.fontSize,
        fontWeight: sample.fontWeight,
        control: Boolean(sample.control),
        exempt: exemption ? exemption.reason : '',
        exemptKind: exemption ? exemption.kind : '',
        ratio: sample.ratio,
        nodes: 0,
        pages: new Set(),
      }
      groups.set(key, group)
    }
    group.nodes += 1
    group.ratio = Math.min(group.ratio, sample.ratio)
    group.pages.add(sample.page)
  }
  const rows = []
  for (const group of groups.values()) {
    const verdict = judge({ kind: group.kind, fontSize: group.fontSize, fontWeight: group.fontWeight, ratio: group.ratio, exempt: group.exempt }, thresholds)
    rows.push(Object.assign({}, group, { pages: Array.from(group.pages), need: verdict.need, status: verdict.status }))
  }
  rows.sort((a, b) => a.theme.localeCompare(b.theme) || a.ratio - b.ratio)
  return rows
}

function summarize(themeKey, rows) {
  let nodes = 0
  let failNodes = 0
  let worst = null
  let worstEnforced = null
  // Reprendre la règle du code de sortie afin qu’un séparateur décoratif ne gonfle jamais le nombre d’échecs.
  const failGroups = rows.filter(blockingViolation)
  const failControlGroups = failGroups.filter((row) => row.kind === 'surface' || (row.kind === 'border' && row.control))
  const failTextGroups = failGroups.filter((row) => row.kind === 'text')
  const exemptCounts = { disabled: 0, boundary: 0, selection: 0, decorative: 0, declared: 0 }
  for (const row of rows) {
    if (row.status !== 'exempt') continue
    const kind = Object.prototype.hasOwnProperty.call(exemptCounts, row.exemptKind) ? row.exemptKind : 'declared'
    exemptCounts[kind] += 1
  }
  for (const row of rows) {
    nodes += row.nodes
    if (row.status === 'fail') failNodes += row.nodes
    if (!worst || row.ratio < worst.ratio) worst = row
    if (row.status !== 'exempt' && (!worstEnforced || row.ratio < worstEnforced.ratio)) worstEnforced = row
  }
  return {
    theme: themeKey,
    groups: rows.length,
    nodes,
    failGroups: failGroups.length,
    failNodes,
    failControlGroups: failControlGroups.length,
    failTextGroups: failTextGroups.length,
    exemptCounts,
    exemptGroups: rows.filter((row) => row.status === 'exempt').length,
    worst: worst ? { ratio: worst.ratio, selector: worst.selector, status: worst.status } : null,
    worstEnforced: worstEnforced ? { ratio: worstEnforced.ratio, selector: worstEnforced.selector } : null,
  }
}

function formatRatio(value) {
  return Number(value).toFixed(2)
}

function statusLabel(row) {
  if (row.status === 'exempt') {
    // Le tableau affiche le libellé court. Le JSON fournit les mesures et le motif détaillé dans exempt.
    const tag = EXEMPT_KIND_LABELS[row.exemptKind]
    return tag ? 'Exemption · ' + tag : 'Exemption'
  }
  if (row.status === 'pass') return 'Conforme ≥' + row.need
  return '**Insuffisant <' + row.need + '**'
}

function kindLabel(row) {
  if (row.kind === 'text') return 'Texte'
  if (row.kind === 'border') return row.control ? 'Bordure de commande' : 'Bordure'
  return 'Fond de commande'
}

function pageLabel(pages) {
  if (!pages.length) return '-'
  if (pages.length === 1) return pages[0]
  return pages[0] + ' (' + pages.length + ' pages)'
}

function printTable(rows) {
  const header = ['#', 'Thème', 'Rapport', 'Type', 'Sélecteur', 'Premier plan', 'Fond', 'Taille/graisse', 'Nœuds', 'Page', 'Résultat']
  const body = rows.map((row, index) => [
    String(index + 1),
    THEMES[row.theme].label,
    formatRatio(row.ratio),
    kindLabel(row),
    row.selector,
    row.fg,
    row.bg,
    Math.round(row.fontSize) + 'px/' + row.fontWeight,
    String(row.nodes),
    pageLabel(row.pages),
    statusLabel(row),
  ])
  const widths = header.map((cell, column) => Math.max(cell.length, ...body.map((line) => line[column].length)))
  const render = (line) => '| ' + line.map((cell, column) => cell.padEnd(widths[column])).join(' | ') + ' |'
  console.log(render(header))
  console.log('|' + widths.map((width) => ' ' + '-'.repeat(width) + ' ').join('|') + '|')
  for (const line of body) console.log(render(line))
}

function printReport(rows, summaries, options) {
  console.log('SuperAgent · Contrôle des contrastes  scripts/audit-contrast.mjs')
  console.log('Le navigateur mesure le rendu statique de client.js via render-preview.mjs et getComputedStyle, hors :hover et :focus.')
  console.log('Seuils du texte courant ≥' + options.thresholds.text + ' · grand texte (≥24 px ou ≥18,66 px et graisse ≥700) ≥' + options.thresholds.largeText
    + ' · bordures et fonds des commandes ≥' + options.thresholds.nonText)
  console.log('Le critère 1.4.11 porte sur la bordure et le fond des commandes. Les séparateurs décoratifs figurent dans le tableau pour information.')
  console.log('Les exemptions couvrent les commandes désactivées, les séparateurs et la sélection signalée par le texte (contraste ≥4,5 et variation ≥1,5×).')
  console.log('')
  for (const summary of summaries) {
    const worst = summary.worst ? formatRatio(summary.worst.ratio) + ' ' + summary.worst.selector + (summary.worst.status === 'exempt' ? ' (exemption)' : '') : '-'
    const exemptDetail = [
      ['Commandes désactivées', summary.exemptCounts.disabled],
      ['Variation du texte', summary.exemptCounts.selection],
      ['Bordures décoratives', summary.exemptCounts.decorative],
      ['Contour visible', summary.exemptCounts.boundary],
      ['Autres', summary.exemptCounts.declared],
    ].filter((entry) => entry[1] > 0).map((entry) => entry[0] + ' ' + entry[1]).join(' / ')
    console.log('· ' + THEMES[summary.theme].label + ' · ' + summary.nodes + ' nœuds, ' + summary.groups + ' groupes. Échecs sur '
      + summary.failGroups + ' groupes et ' + summary.failNodes + ' nœuds (commandes ' + summary.failControlGroups
      + ' / textes ' + summary.failTextGroups + '). Exemptions pour ' + summary.exemptGroups + ' groupes'
      + (exemptDetail ? ' (' + exemptDetail + ')' : '') + '. Minimum ' + worst)
  }
  console.log('')
  if (!rows.length) {
    console.log('Aucun nœud mesuré.')
    return
  }
  console.log('Mesures par ordre de contraste croissant')
  console.log('')
  printTable(rows)
}

function printJson(rows, summaries, options) {
  // Le décompte des violations et le code de sortie partagent le même critère.
  const violations = rows.filter(blockingViolation)
  const payload = {
    ok: violations.length === 0,
    tool: 'scripts/audit-contrast.mjs',
    generatedAt: new Date().toISOString(),
    thresholds: options.thresholds,
    themes: options.themes,
    summary: summaries,
    violations: violations.map((row) => ({
      theme: row.theme,
      kind: row.kind,
      control: row.control,
      selector: row.selector,
      ratio: Number(row.ratio.toFixed(4)),
      need: row.need,
      fg: row.fg,
      bg: row.bg,
      fontSize: row.fontSize,
      fontWeight: row.fontWeight,
      nodes: row.nodes,
      pages: row.pages,
    })),
    groups: rows.map((row) => ({
      theme: row.theme,
      kind: row.kind,
      control: row.control,
      selector: row.selector,
      ratio: Number(row.ratio.toFixed(4)),
      need: row.need,
      status: row.status,
      exempt: row.exempt || null,
      exemptKind: row.exemptKind || null,
      fg: row.fg,
      bg: row.bg,
      fontSize: row.fontSize,
      fontWeight: row.fontWeight,
      nodes: row.nodes,
      pages: row.pages,
    })),
  }
  process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
}

function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(String((error && error.message) || error))
    process.exitCode = 2
    return
  }
  if (options.help) {
    console.log('Usage  node scripts/audit-contrast.mjs [--dark|--light|--both] [--json] [--only=scène]')
    console.log('      [--text=4.5] [--large=3] [--nontext=3] [--browser=/path/to/chrome]')
    console.log('Codes de sortie  0 conformité / 1 écart / 2 échec de la mesure ou environnement incomplet')
    return
  }

  const browser = findBrowser(options.browser)
  if (!browser) {
    console.error('Aucun navigateur sans interface disponible aux emplacements habituels de Edge, Chrome ou Chromium.')
    console.error('Installez un navigateur ou indiquez son chemin via --browser=/chemin/vers/chrome ou DSH_AUDIT_BROWSER.')
    process.exitCode = 2
    return
  }

  const rows = []
  const summaries = []
  for (const themeKey of options.themes) {
    let measured
    try {
      measured = measureTheme(themeKey, options, browser)
    } catch (error) {
      console.error(String((error && error.message) || error))
      process.exitCode = 2
      return
    }
    for (const message of measured.errors || []) console.error('! ' + themeKey + ' · ' + message)
    if (!measured.samples || !measured.samples.length) {
      console.error('! ' + themeKey + ' · Aucun nœud mesuré. Vérifiez le rendu de l’aperçu et les sélecteurs.')
      process.exitCode = 2
      return
    }
    const themeRows = aggregate(themeKey, measured.samples, options.thresholds)
    for (const row of themeRows) rows.push(row)
    summaries.push(Object.assign(summarize(themeKey, themeRows), {
      scopes: measured.scopes || [],
      skipped: measured.skipped || 0,
    }))
  }

  rows.sort((a, b) => options.themes.indexOf(a.theme) - options.themes.indexOf(b.theme) || a.ratio - b.ratio)

  if (options.json) printJson(rows, summaries, options)
  else printReport(rows, summaries, options)

  // Les séparateurs décoratifs figurent dans les résultats sans modifier le code de sortie.
  const violations = rows.filter(blockingViolation)
  process.exitCode = violations.length ? 1 : 0
}

// Importer les fonctions depuis les tests ne doit pas démarrer le navigateur.
const invokedDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url
  } catch (error) {
    return false
  }
})()

if (invokedDirectly) {
  // Une lecture partielle du flux, par exemple avec head, peut fermer la sortie avant la fin du rapport.
  process.stdout.on('error', (error) => {
    if (error && error.code === 'EPIPE') process.exit(process.exitCode || 0)
  })
  main()
}
