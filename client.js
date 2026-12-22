/**
 * dsh-session-superagent — partie navigateur.
 *
 * Enregistrer l’espace global dans `main` / `sidebar.panellist` et l’espace de
 * la session courante aux emplacements prévus dans le volet droit de DSH.
 * Le panneau consulte la route en lecture seule que le serveur déclare auprès
 * de l’hôte. Aucun identifiant de connexion ne transite par cette route.
 */
// Issue #20 : la moitié navigateur doit s'enregistrer sous le nom du paquet publié —
// le manifeste de l'hôte (name de la ligne bundle) demande le module par nom de paquet ;
// s'enregistrer sous l'ancien nom de paquet laisse le panneau non monté (« Superagent introuvable »).
//
// Issues #50 / #51 : deux helpers purs gardés au top level pour que les tests puissent
// les extraire et les tester unitairement sans booter React.
const CANONICAL_BASE = '/session-superagent'

function routeCandidates(canonical, current) {
  const out = [canonical]
  if (current && current !== canonical) out.push(current)
  for (let i = 2; i <= 8; i += 1) {
    const c = canonical + '/r' + i
    if (!out.includes(c)) out.push(c)
  }
  return out
}

function isIdempotentMethod(init) {
  const m = String((init && init.method) || 'GET').toUpperCase()
  return m === 'GET' || m === 'HEAD' || m === 'OPTIONS'
}

window.__ModuleLoader__.load({
  id: 'dabou-dsh-superagent',
  factory(require) {
    const React = require('react')
    // Les identifiants, valeurs de formulaire, liens et données enregistrées
    // conservent leur contenu. Seule la présentation de texte est adaptée.
    const displayExternal = value => Array.isArray(value) ? value.map(displayExternal)
      : typeof value === 'string'
        ? value.replace(/[\p{Script=Han}\u3000-\u303f\uff01-\uff60\uffe0-\uffee]+(?:[ \t]+[\p{Script=Han}\u3000-\u303f\uff01-\uff60\uffe0-\uffee]+)*/gu, '[Texte externe masqué, voir la source]')
        : value
    function h(type, props, ...children) {
      if (typeof type === 'string' && !['textarea', 'input', 'style', 'script'].includes(type)) {
        children = children.map(displayExternal)
        for (const key of ['title', 'aria-label', 'aria-description', 'alt']) {
          if (props?.[key] && displayExternal(props[key]) !== props[key]) {
            props = { ...props, [key]: displayExternal(props[key]) }
          }
        }
      }
      return React.createElement(type, props, ...children)
    }
    const { useCallback, useEffect, useRef, useState } = React

    // Les dates reprennent la variante régionale française du navigateur.
    // Les noms des dépôts, étiquettes et brouillons restent ceux de la forge.
    const panelLocale = 'fr'
    let panelLocaleTag = 'fr'
    if (typeof navigator !== 'undefined') selectPanelLocale(navigator.language)
    function selectPanelLocale(value) {
      const tag = String(value || '').trim().replaceAll('_', '-')
      if (/^fr(?:$|-)/i.test(tag)) {
        try { panelLocaleTag = Intl.getCanonicalLocales(tag)[0] } catch { panelLocaleTag = 'fr' }
      }
    }
    function applyServerPanelLocale(value) {
      if (typeof value !== 'string') return
      if (!/^fr(?:[-_]|$)/i.test(value.trim())) return
      if (/^fr$/i.test(value.trim()) && /^fr-/i.test(panelLocaleTag)) return
      selectPanelLocale(value)
    }
    // Issue #52 — dates et pluriels localisés : tous deux passent par le tag de locale
    // résolu. Intl.PluralRules porte la règle française (0 et 1 → catégorie « one ») ;
    // si l'hôte n'a pas d'Intl, repli sur la règle historique (compteur > 1).
    function panelDateText(value, options) {
      const date = value instanceof Date ? value : new Date(value)
      if (Number.isNaN(date.getTime())) return null
      try {
        return new Intl.DateTimeFormat(panelLocaleTag, options).format(date)
      } catch {
        return null
      }
    }
    function panelPlural(count, singular, plural) {
      try {
        return new Intl.PluralRules(panelLocaleTag).select(count) === 'one' ? singular : plural
      } catch {
        return count > 1 ? plural : singular
      }
    }
    function retryFormAction(command) {
      return 'Connexion à DSH interrompue. Votre saisie est conservée. Réessayez avec « ' + command + ' ».'
    }
    function displayedError(value) {
      return value && ((panelLocale === 'fr' && value.displayError) || value.error)
    }
    const EVENT_LABEL_FR = Object.freeze({
      acked: 'Traité', admission: 'Admission', 'cap-session': 'Limite de session', 'cap-watcher': 'Limite de suivi',
      defer: 'Report', error: 'Erreur', observe: 'Observation', other: 'Autre', partial: 'Résultat partiel',
      ratelimit: 'Limite de requêtes', timeout: 'Délai dépassé', unchanged: 'Aucun changement',
      wake: 'Réveil', 'wake-deferred': 'Réveil reporté', 'wake-failed': 'Échec du réveil',
    })
    function localizedDefinition(build) {
      const byLocale = new Map()
      return () => {
        if (!byLocale.has(panelLocale)) byLocale.set(panelLocale, build())
        return byLocale.get(panelLocale)
      }
    }

    const POLL_STALE_TEXT = localizedDefinition(() => ({ 'boot-miss': 'Le suivi n’a pas repris après le redémarrage', stalled: 'Les vérifications périodiques se sont arrêtées' }))

    // Monter la fenêtre de confirmation hors des conteneurs transformés pour empêcher leur rognage. Référence Issue #35.
    let localCreatePortal = null
    try {
      const reactDom = require('react-dom')
      if (reactDom && typeof reactDom.createPortal === 'function') localCreatePortal = reactDom.createPortal
    } catch {
      localCreatePortal = null
    }

    // Le client UMD obtient ses composants par le chargeur fourni par DSH.
    function dismissToast(current, id) {
      return current && current.id === id ? null : current
    }

    function createHostUi({ React: HostReact, primitives } = {}) {
      if (!HostReact || typeof HostReact.createElement !== 'function' || typeof HostReact.isValidElement !== 'function') {
        throw new TypeError('createHostUi requiert React.createElement et React.isValidElement')
      }
      if (!primitives || (typeof primitives !== 'object' && typeof primitives !== 'function')) {
        throw new TypeError('createHostUi requiert les composants DSH')
      }
      const hostH = HostReact.createElement
      const primitive = (name) => {
        const value = primitives[name]
        if (!value) throw new Error('DSH primitives.' + name + ' est indisponible')
        return value
      }
      const HostModal = ({ open, title, description, footer, onClose, className, children } = {}) => {
        if (!open) return null
        return hostH(primitive('Modal'), {
          open, title, description, footer, onClose, className, closeLabel: 'Fermer',
        }, children)
      }
      const HostToast = ({ item, onDone } = {}) => {
        if (item === null || item === undefined) return null
        return hostH(primitive('Toast'), {
          key: item.id,
          text: item.text,
          tone: item.tone,
          holdMs: 3000,
          icon: item.tone === 'error' ? hostH(primitive('IconWarningOutlineMedium'))
            : item.tone === 'info' && primitives.IconInfoOutlineRegular
              ? hostH(primitives.IconInfoOutlineRegular, { className: 'sa-toast-symbol' }) : undefined,
          onDone: () => onDone(item.id),
        })
      }
      const TooltipTrigger = primitives.Tooltip && typeof HostReact.forwardRef === 'function'
        ? HostReact.forwardRef(function InfoTipTrigger({ text, icon = 'question', warn, triggerRef, 'aria-describedby': describedBy, ...triggerProps }, ref) {
          const triggerIcon = HostReact.isValidElement(icon) ? icon : hostH(Icon, { name: icon, size: 14 })
          const setTriggerRefs = (node) => {
            if (triggerRef) triggerRef.current = node
            if (typeof ref === 'function') ref(node)
            else if (ref && typeof ref === 'object') ref.current = node
          }
          return hostH('button', {
            ...triggerProps,
            ref: setTriggerRefs,
            type: 'button',
            className: cx('dt-info', warn && 'dt-info-warn'),
            'aria-label': text,
            'aria-describedby': describedBy,
            'aria-expanded': Boolean(describedBy),
          }, triggerIcon)
        })
        : null
      const HostTooltip = ({ text, icon = 'question', warn = false, below = false } = {}) => {
        const TooltipPrimitive = primitive('Tooltip')
        if (!TooltipTrigger) throw new Error('L’infobulle DSH requiert React.forwardRef')
        const [remountKey, setRemountKey] = HostReact.useState(0)
        const [scrollFocusSuppressed, setScrollFocusSuppressed] = HostReact.useState(false)
        const triggerNodeRef = HostReact.useRef(null)
        const restoreFocusRef = HostReact.useRef(false)
        HostReact.useEffect(() => {
          if (typeof window === 'undefined') return undefined
          const closeOnScroll = () => {
            const triggerNode = triggerNodeRef.current
            const activeElement = typeof document === 'undefined' ? null : document.activeElement
            restoreFocusRef.current = Boolean(triggerNode && activeElement && (
              activeElement === triggerNode
              || (typeof triggerNode.contains === 'function' && triggerNode.contains(activeElement))
            ))
            setRemountKey((current) => current + 1)
            setScrollFocusSuppressed(restoreFocusRef.current)
          }
          window.addEventListener('scroll', closeOnScroll, true)
          return () => window.removeEventListener('scroll', closeOnScroll, true)
        }, [])
        HostReact.useEffect(() => {
          if (!restoreFocusRef.current) return undefined
          restoreFocusRef.current = false
          const triggerNode = triggerNodeRef.current
          try {
            if (triggerNode && typeof triggerNode.focus === 'function'
              && (!('isConnected' in triggerNode) || triggerNode.isConnected)) {
              triggerNode.focus({ preventScroll: true })
            }
          } finally {
            setScrollFocusSuppressed(false)
          }
          return undefined
        }, [remountKey])
        return hostH(TooltipPrimitive, {
          key: remountKey,
          label: text,
          side: below ? 'bottom' : 'top',
          portal: true,
          openOnClick: true,
          disabled: scrollFocusSuppressed,
          gap: 8,
        }, hostH(TooltipTrigger, { text, icon, warn, triggerRef: triggerNodeRef }))
      }
      const createToastState = () => {
        const [item, setItem] = HostReact.useState(null)
        const sequence = HostReact.useRef(0)
        const notify = HostReact.useCallback((text, tone = 'info') => {
          sequence.current += 1
          const id = sequence.current
          setItem({ id, text, tone })
          return id
        }, [])
        const dismiss = HostReact.useCallback((id) => {
          setItem((current) => dismissToast(current, id))
        }, [])
        return { item, notify, dismiss }
      }
      return { Modal: HostModal, Toast: HostToast, Tooltip: HostTooltip, createToastState }
    }

    // Le client UMD obtient ses composants par le chargeur fourni par DSH.
    const DEFAULT_ORBIT_Z_INDEX = 1100
    const orbitCloseReasons = new WeakMap()

    function focusIfConnected(node) {
      if (!node || typeof node.focus !== 'function') return false
      if ('isConnected' in node && !node.isConnected) return false
      try {
        node.focus()
        return true
      } catch {
        return false
      }
    }

    function closeReason(detail) {
      if (detail === false) return { reason: 'outside-pointer' }
      if (typeof detail === 'string') return { reason: detail }
      if (detail && typeof detail === 'object' && typeof detail.reason === 'string') return detail
      return { reason: 'dismiss' }
    }

    function createOrbitConfirm({ React: HostReact }) {
      return function useOrbitConfirm({ orbitRef, onCloseOrbit, onRequestConfirm } = {}) {
        const orbitRefRef = HostReact.useRef(orbitRef)
        const onCloseOrbitRef = HostReact.useRef(onCloseOrbit)
        const onRequestConfirmRef = HostReact.useRef(onRequestConfirm)
        const restoreFocusRef = HostReact.useRef(null)
        orbitRefRef.current = orbitRef
        onCloseOrbitRef.current = onCloseOrbit
        onRequestConfirmRef.current = onRequestConfirm

        const requestConfirm = HostReact.useCallback((detail = {}) => {
          restoreFocusRef.current = 'orbit'
          const ref = orbitRefRef.current
          if (ref && (typeof ref === 'object' || typeof ref === 'function')) {
            orbitCloseReasons.set(ref, 'confirm')
          }
          if (typeof onCloseOrbitRef.current === 'function') {
            onCloseOrbitRef.current({ reason: 'confirm' })
          }
          const request = onRequestConfirmRef.current
          if (typeof request === 'function') {
            const extra = detail && typeof detail === 'object' ? detail : { value: detail }
            return request({ ...extra, reason: 'confirm', restoreFocus: 'orbit' })
          }
          return undefined
        }, [])

        const onConfirmClose = HostReact.useCallback(() => {
          if (restoreFocusRef.current !== 'orbit') return false
          restoreFocusRef.current = null
          const ref = orbitRefRef.current
          return focusIfConnected(ref && ref.current)
        }, [])

        return {
          onRequestConfirm: requestConfirm,
          onConfirmClose,
          restoreFocus: restoreFocusRef.current,
        }
      }
    }

    const useOrbitConfirm = createOrbitConfirm({ React })

    function createOrbitPopover({ React: HostReact, primitives } = {}) {
      if (!HostReact || typeof HostReact.createElement !== 'function') {
        throw new TypeError('createOrbitPopover requiert React.createElement')
      }
      for (const hook of ['useRef', 'useCallback', 'useEffect']) {
        if (typeof HostReact[hook] !== 'function') {
          throw new TypeError(`createOrbitPopover requiert React.${hook}`)
        }
      }
      if (typeof HostReact.createPortal !== 'function') {
        throw new TypeError('createOrbitPopover requiert React.createPortal fourni par react-dom')
      }
      if (!primitives || (typeof primitives !== 'object' && typeof primitives !== 'function')) {
        throw new TypeError('createOrbitPopover requiert les composants DSH')
      }

      const primitive = (name, kind) => {
        const value = primitives[name]
        if (kind === 'function' ? typeof value !== 'function' : !value) {
          throw new Error(`Le composant DSH ${name} requis par le menu Orbit est indisponible`)
        }
        return value
      }
      const useAnchoredPosition = primitive('useAnchoredPosition', 'function')
      const useDismissOnOutsidePointer = primitive('useDismissOnOutsidePointer', 'function')
      const MenuSurface = primitive('MenuSurface')
      const hostH = HostReact.createElement
      const createPortal = HostReact.createPortal

      function OrbitPopover({
        open,
        anchorRef,
        orbitRef,
        panelRef: suppliedPanelRef,
        onClose,
        width,
        zIndex = DEFAULT_ORBIT_Z_INDEX,
        portalTarget: suppliedPortalTarget,
        className,
        style,
        ariaLabel,
        children,
      } = {}) {
        const internalPanelRef = HostReact.useRef(null)
        const panelRef = suppliedPanelRef || internalPanelRef
        const returnFocusRef = orbitRef || anchorRef
        const onCloseRef = HostReact.useRef(onClose)
        onCloseRef.current = onClose
        const didFocusRef = HostReact.useRef(false)
        const closeReasonRef = HostReact.useRef(null)

        const close = HostReact.useCallback((detail) => {
          const reason = closeReason(detail)
          closeReasonRef.current = reason.reason
          const callback = onCloseRef.current
          if (typeof callback === 'function') callback(reason)
        }, [])

        const position = useAnchoredPosition({
          open: Boolean(open),
          anchorRef,
          panelRef,
          side: 'top',
          align: 'end',
          gap: 8,
          margin: 8,
        })
        useDismissOnOutsidePointer(panelRef, Boolean(open), close, anchorRef)

        const portalTarget = suppliedPortalTarget === undefined
          ? (typeof document !== 'undefined' ? document.body : null)
          : suppliedPortalTarget
        const ownerDocument = portalTarget && portalTarget.ownerDocument
          ? portalTarget.ownerDocument
          : (typeof document !== 'undefined' ? document : null)

        HostReact.useEffect(() => {
          if (!open) {
            didFocusRef.current = false
            closeReasonRef.current = null
            orbitCloseReasons.delete(returnFocusRef)
            return undefined
          }
          if (position && !didFocusRef.current) {
            didFocusRef.current = true
            focusIfConnected(panelRef.current)
          }
          if (!ownerDocument || typeof ownerDocument.addEventListener !== 'function') return undefined
          const onKeyDown = (event) => {
            if (!event || event.key !== 'Escape' || event.repeat) return
            if (typeof event.preventDefault === 'function') event.preventDefault()
            if (typeof event.stopPropagation === 'function') event.stopPropagation()
            close({ reason: 'escape' })
          }
          ownerDocument.addEventListener('keydown', onKeyDown, true)
          return () => {
            ownerDocument.removeEventListener('keydown', onKeyDown, true)
            closeReasonRef.current = closeReasonRef.current || orbitCloseReasons.get(returnFocusRef) || null
            if (closeReasonRef.current === 'escape') focusIfConnected(returnFocusRef && returnFocusRef.current)
            closeReasonRef.current = null
          }
        }, [open, position, close, ownerDocument, panelRef, returnFocusRef])

        if (!open) return null
        if (!anchorRef || typeof anchorRef !== 'object') {
          throw new TypeError('OrbitPopover requiert une référence anchorRef')
        }
        if (!Number.isFinite(width) || width <= 0) {
          throw new TypeError('OrbitPopover requiert une largeur positive')
        }
        if (!portalTarget) {
          throw new Error('Le portail du menu Orbit est indisponible')
        }
        const viewportWidth = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : width + 16
        const effectiveWidth = Math.min(width, Math.max(1, viewportWidth - 16))

        const surface = hostH(MenuSurface, {
          ref: panelRef,
          role: 'dialog',
          'aria-label': ariaLabel,
          tabIndex: -1,
          className,
          style: {
            ...style,
            position: 'fixed',
            left: position ? position.left : 0,
            top: position ? position.top : 0,
            ...(position && position.bottom !== undefined ? { bottom: position.bottom, maxHeight: position.maxHeight } : {}),
            width: effectiveWidth,
            zIndex,
            visibility: position ? 'visible' : 'hidden',
          },
        }, children)
        return createPortal(surface, portalTarget)
      }

      return { OrbitPopover, useOrbitConfirm: createOrbitConfirm({ React: HostReact }) }
    }

    let hostUi = null
    let hostButton = null
    let hostPlay = null
    let hostPause = null
    let hostInput = null
    let hostSwitch = null
    let hostSegmentedTabs = null
    let hostTag = null
    let hostStateDot = null
    let hostPill = null
    let hostCollapsibleRow = null
    let hostTooltip = null
    let hostTooltipPrimitive = null
    // DSH 0.3 place MenuSurface dans un portail. useAnchoredMaxHeight contraint la hauteur,
    // mais le placement au-dessus du bouton incombe désormais à l’appelant.
    function anchorOrbit(primitives) {
      if (!primitives || typeof primitives.useAnchoredPosition === 'function') return primitives
      if (typeof primitives.useAnchoredMaxHeight !== 'function' || typeof React.useLayoutEffect !== 'function') return primitives
      function useAnchoredPosition({ open, anchorRef, panelRef, gap, margin }) {
        const [position, setPosition] = React.useState(null)
        const maxHeight = primitives.useAnchoredMaxHeight(panelRef, window.innerHeight, open && position, margin)
        React.useLayoutEffect(() => {
          if (!open) {
            setPosition(null)
            return undefined
          }
          const fit = () => {
            if (!anchorRef.current || !panelRef.current) return
            const anchor = anchorRef.current.getBoundingClientRect()
            const { width, height } = panelRef.current.getBoundingClientRect()
            const left = Math.max(margin, Math.min(anchor.right - width, window.innerWidth - width - margin))
            const bottom = Math.max(margin, Math.min(window.innerHeight - anchor.top + gap, window.innerHeight - margin - height))
            setPosition(old => old && old.left === left && old.bottom === bottom ? old : { left, bottom })
          }
          fit()
          const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null
          if (resize && panelRef.current) resize.observe(panelRef.current)
          if (resize && anchorRef.current) resize.observe(anchorRef.current)
          window.addEventListener('resize', fit)
          window.addEventListener('scroll', fit, true)
          return () => {
            if (resize) resize.disconnect()
            window.removeEventListener('resize', fit)
            window.removeEventListener('scroll', fit, true)
          }
        }, [open, anchorRef, panelRef, gap, margin])
        return open && position ? { ...position, maxHeight } : null
      }
      return { ...primitives, useAnchoredPosition }
    }

    let hostOrbit = null
    let hostOrbitRow = null
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      hostButton = primitives.Button || null
      hostPlay = primitives.IconPlayOutlineMedium || null
      hostPause = primitives.IconPauseOutlineMedium || null
      hostInput = primitives.Input || null
      hostSwitch = primitives.Switch || null
      // SegmentedTabs est également sondé indépendamment : sans export, le SegTabs local ci-dessous est conservé intégralement, sans affecter les autres primitives.
      hostSegmentedTabs = primitives.SegmentedTabs || null
      // issue 157 : SegmentedControl n'est volontairement PAS délégué à l'hôte — son
      // composant expose des onglets avec aria-controls vers un panneau absent ; un choix
      // unique de formulaire doit employer la sémantique radio locale (voir SegmentedControl).
      // Tag et StateDot sont sondés indépendamment : l’absence d’export de l’un ne déclenche que son propre repli, sans affecter l’autre ni les autres primitives.
      hostTag = primitives.Tag || null
      hostStateDot = primitives.StateDot || null
      hostPill = primitives.Pill || null
      hostCollapsibleRow = primitives.DisclosureRow || null
      hostTooltipPrimitive = primitives.Tooltip || null
      if (primitives && primitives.Modal && primitives.Toast && primitives.IconWarningOutlineMedium) {
        hostUi = createHostUi({ React, primitives })
        if (primitives.Tooltip && typeof React.forwardRef === 'function') hostTooltip = hostUi.Tooltip
      }
    } catch {
      hostUi = null
      hostButton = null
      hostInput = null
      hostSwitch = null
      hostSegmentedTabs = null
      hostTag = null
      hostStateDot = null
      hostPill = null
      hostCollapsibleRow = null
      hostTooltip = null
      hostTooltipPrimitive = null
    }

    // Revenir au menu local si le portail ou les composants indispensables manquent.
    try {
      const primitives = anchorOrbit(require('@deepseek-ai/dsh-client-ui-primitives'))
      if (primitives && primitives.MenuSurface && primitives.DisclosureRow
        && typeof primitives.useAnchoredPosition === 'function'
        && typeof primitives.useDismissOnOutsidePointer === 'function') {
        const reactDom = require('react-dom')
        if (reactDom && typeof reactDom.createPortal === 'function') {
          hostOrbit = createOrbitPopover({ React: { ...React, createPortal: reactDom.createPortal }, primitives })
          hostOrbitRow = primitives.DisclosureRow
        }
      }
    } catch {
      hostOrbit = null
      hostOrbitRow = null
    }

    const SAVE_FAILURE = 'Impossible d’enregistrer les modifications. Réessayez.'
    const DELETE_HINT = 'Suppression en cours. Vous pourrez fermer cette fenêtre une fois la suppression terminée.'
    const CLIENT_VERSION = '1.0.84'

    const GLOBAL_PANEL_ID = 'session-superagent'
    const RIGHT_TAB_ID = 'dsh-session-superagent/session'
    const RIGHT_TAB_KIND = 'sessionSuperagent'
    const RIGHT_TAB_UNAVAILABLE = localizedDefinition(() => ('Impossible d’ouvrir l’onglet : le volet droit de DSH est indisponible'))
    const RIGHT_TAB_DEFINITION_UNAVAILABLE = localizedDefinition(() => ('Impossible d’ajouter l’onglet : DSH ne permet pas d’ajouter un onglet au volet droit'))
    const RIGHT_TAB_DEFINITION_PENDING = localizedDefinition(() => ('DSH prépare encore cet onglet dans le volet droit'))
    let rightRegistrationError = null
    const HEADER_UTILITY_ID = 'session-superagent-current'
    let hostLayout = null
    let hostSidebarRight = null
    let hostSidebarRightTabs = null
    let hostSessions = null

    function canToggleSessionRightTab() {
      return Boolean(hostSidebarRight
        && hostSidebarRight.view && typeof hostSidebarRight.view.subscribe === 'function'
        && typeof hostSidebarRight.tabsIn === 'function' && typeof hostSidebarRight.hide === 'function')
    }
    function visibleSessionRightTab(sessionId) {
      if (!canToggleSessionRightTab()) return null
      const tabs = hostSidebarRight.tabsIn(sessionId) || []
      return tabs.find((tab) => tab && tab.kind === RIGHT_TAB_KIND && tab.visible !== false) || null
    }

    // Issue 153 : l'état annoncé de la visibilité du volet (aria-pressed de l'entrée
    // d'en-tête) est dérivé du signal natif de l'onglet — useTabInfo().tab.visible —
    // PAR SESSION, ni de la dernière action, ni de l'inventaire des onglets. Le corps
    // de l'onglet (SuperagentSessionPage) publie le signal ; l'entrée d'en-tête le lit.
    // Quand aucun signal n'a encore été publié (hôte sans useTabInfo, corps pas encore
    // monté), l'inventaire reste le repli — comportement historique préservé.
    const nativeTabVisibility = new Map()
    const nativeTabVisibilityListeners = new Set()

    function setNativeTabVisibility(sessionId, visible) {
      const key = String(sessionId || '')
      if (!key) return
      if (nativeTabVisibility.get(key) === visible) return
      nativeTabVisibility.set(key, visible)
      for (const listener of [...nativeTabVisibilityListeners]) {
        try { listener(key) } catch {}
      }
    }

    function subscribeNativeTabVisibility(listener) {
      nativeTabVisibilityListeners.add(listener)
      return () => { nativeTabVisibilityListeners.delete(listener) }
    }

    function announcedPanePressed(sessionId) {
      const key = String(sessionId || '')
      if (nativeTabVisibility.has(key)) return nativeTabVisibility.get(key) === true
      return Boolean(visibleSessionRightTab(key))
    }

    function optionalHostService(ctx, name) {
      try {
        const service = typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
        return service || null
      } catch {
        return null
      }
    }

    function openSessionSuperagentTab() {
      if (!hostSidebarRight || typeof hostSidebarRight.openTab !== 'function') {
        throw new Error(RIGHT_TAB_UNAVAILABLE())
      }
      return hostSidebarRight.openTab(RIGHT_TAB_KIND)
    }
    function rightTabOwnedByUs() {
      if (!hostSidebarRightTabs) return false
      try {
        if (typeof hostSidebarRightTabs.get === 'function') {
          const definition = hostSidebarRightTabs.get(RIGHT_TAB_KIND)
          return Boolean(definition && definition.id === RIGHT_TAB_ID)
        }
        if (typeof hostSidebarRightTabs.entries === 'function') {
          const entries = hostSidebarRightTabs.entries() || []
          return entries.some((definition) => definition
            && definition.kind === RIGHT_TAB_KIND && definition.id === RIGHT_TAB_ID)
        }
      } catch {
        return false
      }
      return true
    }

    function rightTabIssue() {
      if (!hostSidebarRight || typeof hostSidebarRight.openTab !== 'function') return RIGHT_TAB_UNAVAILABLE()
      if (!hostSidebarRightTabs || typeof hostSidebarRightTabs.register !== 'function') return RIGHT_TAB_DEFINITION_UNAVAILABLE()
      if (rightTabOwnedByUs()) return null
      try {
        const held = typeof hostSidebarRightTabs.get === 'function'
          ? hostSidebarRightTabs.get(RIGHT_TAB_KIND)
          : null
        if (held && held.id !== RIGHT_TAB_ID) return 'L’onglet SuperAgent du panneau droit est indisponible : ' + String(held.id || 'un autre plugin') + ' l’utilise déjà'
      } catch {}
      if (rightRegistrationError) return 'Impossible d’ajouter SuperAgent au panneau droit : ' + rightRegistrationError
      return RIGHT_TAB_DEFINITION_PENDING()
    }
    // SEMVER_COMPARATOR_SOURCE_START
    // Le module UMD du navigateur ne peut pas importer de module ESM. Ce bloc est donc repris à l’identique dans client.js.
    // test/update-semver.test.mjs compare les deux copies et vérifie leur comportement.
    const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

    function parseSemver(value) {
      if (typeof value !== 'string') return null
      const match = SEMVER_RE.exec(value)
      if (!match) return null
      return {
        core: [match[1], match[2], match[3]],
        prerelease: match[4] === undefined ? null : match[4].split('.'),
      }
    }

    // Comparer les identifiants numériques sous forme de chaînes décimales pour éviter
    // toute perte de précision ou limite de taille que la norme SemVer n’impose pas.
    function compareNumericIdentifiers(left, right) {
      if (left.length !== right.length) return left.length < right.length ? -1 : 1
      if (left === right) return 0
      return left < right ? -1 : 1
    }

    function comparePrerelease(left, right) {
      if (left === null || right === null) {
        if (left === right) return 0
        return left === null ? 1 : -1
      }
      const length = Math.max(left.length, right.length)
      for (let index = 0; index < length; index += 1) {
        if (index >= left.length) return -1
        if (index >= right.length) return 1
        const a = left[index]
        const b = right[index]
        if (a === b) continue
        const aNumeric = /^\d+$/.test(a)
        const bNumeric = /^\d+$/.test(b)
        if (aNumeric && bNumeric) return compareNumericIdentifiers(a, b)
        if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
        return a < b ? -1 : 1
      }
      return 0
    }

    /** Renvoyer -1, 0 ou 1 selon l’ordre SemVer, ou null si une version est invalide. */
    function compareSemver(left, right) {
      const a = parseSemver(left)
      const b = parseSemver(right)
      if (!a || !b) return null
      for (let index = 0; index < 3; index += 1) {
        const compared = compareNumericIdentifiers(a.core[index], b.core[index])
        if (compared !== 0) return compared
      }
      return comparePrerelease(a.prerelease, b.prerelease)
    }

    function isStrictSemver(value) {
      return parseSemver(value) !== null
    }
    // SEMVER_COMPARATOR_SOURCE_END
    // Référence issue #11.
    const TAB_NAME_DEFAULT = 'SuperAgent'
    const TAB_NAME_STORAGE_KEY = 'dsh-session-superagent.tab-name'
    const TAB_NAME_MAX = 24

    /** Normaliser le nom de l’onglet suivant les règles de marque du serveur. */
    function normalizeTabName(value, fallback = TAB_NAME_DEFAULT) {
      const text = String(value ?? '').trim().replace(/[\r\n]+/g, ' ')
      if (!text) return fallback
      const points = Array.from(text)
      return points.length <= TAB_NAME_MAX ? text : points.slice(0, TAB_NAME_MAX).join('')
    }

    /** Limiter la longueur pendant la saisie sans retirer les espaces que l’utilisateur est en train de taper. */
    function clampTabNameDraft(value) {
      const text = String(value ?? '')
      const points = Array.from(text)
      return points.length <= TAB_NAME_MAX ? text : points.slice(0, TAB_NAME_MAX).join('')
    }

    /** Le stockage local peut être indisponible dans certains contextes Web ou Electron. */
    function tabNameStorage() {
      try {
        const storage = typeof localStorage === 'undefined' ? null : localStorage
        if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') return null
        return storage
      } catch {
        return null
      }
    }

    /** Une préférence locale absente laisse la marque du serveur décider. */
    function readTabNameOverride() {
      const storage = tabNameStorage()
      if (!storage) return null
      try {
        const raw = storage.getItem(TAB_NAME_STORAGE_KEY)
        if (typeof raw !== 'string') return null
        const text = raw.trim()
        return text ? text : null
      } catch {
        return null
      }
    }

    let tabNameOverride = null
    let tabNameBrand = ''
    const tabNameListeners = new Set()

    /** Ordre de choix du titre de l’onglet, préférence locale puis marque puis nom par défaut. */
    function displayBrand(value) {
      return !value || value === TAB_NAME_DEFAULT ? 'SuperAgent' : value
    }

    function tabNameLabel() {
      return normalizeTabName(tabNameOverride || displayBrand(tabNameBrand))
    }

    /** Réenregistrer l’onglet lorsque son nom change. */
    function subscribeTabName(listener) {
      tabNameListeners.add(listener)
      return () => { tabNameListeners.delete(listener) }
    }

    /** Isoler l’échec d’un abonnement pour que les autres vues continuent à recevoir les changements. */
    function notifyTabName(previous) {
      const label = tabNameLabel()
      for (const listener of [...tabNameListeners]) {
        try {
          listener(label, previous)
        } catch (error) {
          try { note('desk-fail', String((error && error.message) || error)) } catch {}
        }
      }
      return label
    }

    /** Un nom vide ou composé d’espaces retire la préférence locale. */
    function saveTabName(value) {
      const previous = tabNameLabel()
      const text = String(value ?? '').trim()
      tabNameOverride = text ? normalizeTabName(text) : null
      let persisted = false
      const storage = tabNameStorage()
      if (storage) {
        try {
          if (tabNameOverride === null) {
            if (typeof storage.removeItem === 'function') storage.removeItem(TAB_NAME_STORAGE_KEY)
            else storage.setItem(TAB_NAME_STORAGE_KEY, '')
          } else {
            storage.setItem(TAB_NAME_STORAGE_KEY, tabNameOverride)
          }
          persisted = true
        } catch {
          persisted = false
        }
      }
      return { label: notifyTabName(previous), persisted }
    }

    /** Actualiser le titre depuis la réponse d’état sans écraser une préférence personnelle.
     * Référence issue #11. */
    function syncTabNameBrand(value, locale) {
      const before = tabNameLabel()
      applyServerPanelLocale(locale)
      tabNameBrand = typeof value === 'string' ? value.trim() : ''
      if (tabNameLabel() === before) return before
      return notifyTabName(before)
    }

    const UPDATE_UNKNOWN_HINT = localizedDefinition(() => ('Résultat inconnu. Vérifiez à nouveau la version installée et celle en cours d’exécution (installed/running), puis confirmez manuellement'))
    let BASE = CANONICAL_BASE
    /** Après un rechargement, sélectionner l’instance serveur la plus récente. */
    async function discoverBase() {
      // Issue #50 : la route canonique doit toujours être sondée (un ancien /rN ne doit
      // pas la cacher après un changement de préfixe), candidates dédupliqués.
      const candidates = routeCandidates(CANONICAL_BASE, BASE)
      let best = null
      for (const base of candidates) {
        try {
          const res = await fetch(base + '/state', { headers: { accept: 'application/json' } })
          if (!res.ok) continue
          const body = await res.json()
          if (!body || body.routeBase !== base) continue
          if (!isStrictSemver(body.serverVersion)) continue
          if (!best || compareSemver(body.serverVersion, best.version) === 1) best = { base, version: body.serverVersion }
        } catch {}
      }
      if (best && best.base !== BASE) {
        BASE = best.base
        try { note('client-base', BASE) } catch {}
      } else if (best) {
        BASE = best.base
      }
      return BASE
    }

    const POLL_MS = 5000

    // Une réponse 304 requiert une version locale complète. Sans corps en cache, répéter la lecture sans condition.
    const stateEtags = new Map()
    const readStateEtag = (path) => (typeof path === 'string' && path.startsWith('/state')
      ? (stateEtags.get(path) || null)
      : null)
    const writeStateEtag = (path, etag) => {
      if (typeof path !== 'string' || !path.startsWith('/state')) return
      if (etag) stateEtags.set(path, etag)
      else stateEtags.delete(path)
    }

    async function call(path, options, retried, stateMeta) {
      const init = {
        ...(options || {}),
        headers: { 'content-type': 'application/json', accept: 'application/json', ...((options && options.headers) || {}) },
      }
      const updatePost = path === '/update' && String(init.method || 'GET').toUpperCase() === 'POST'
      const unknownUpdateError = (error) => {
        const failure = error && (typeof error === 'object' || typeof error === 'function')
          ? error
          : new Error(String(error))
        failure.updateResultUnknown = true
        return failure
      }
      // Ne pas promettre une relance automatique dans les formulaires.
      // Les données saisies et les erreurs métier de DSH restent distinctes.
      const transportFailure = error => {
        const message = String(error?.message || error)
        if (error?.name === 'TimeoutError' || /timed? ?out|ETIMEDOUT/i.test(message)) {
          return new Error('Délai de réponse dépassé. Vérifiez que DSH est disponible.')
        }
        if (error?.name === 'AbortError' || /request was aborted|operation was aborted/i.test(message)) {
          return new Error('Requête interrompue. Vérifiez l’état du panneau.')
        }
        if (error?.name === 'TypeError' || /failed to fetch|fetch failed|network ?error|load failed|ECONNRESET|ECONNREFUSED/i.test(message)) {
          const failure = new Error('Connexion à DSH impossible. Une fois la connexion rétablie, actualisez le panneau avant de réessayer.')
          failure.connectionUnavailable = true
          return failure
        }
        return error instanceof Error ? error : new Error(message)
      }
      const unreadable = () => {
        const failure = new Error('Réponse de DSH illisible. Actualisez le panneau pour vérifier le résultat.')
        if (updatePost) return unknownUpdateError(failure)
        if (!isIdempotentMethod(init)) failure.resultUnknown = true
        return failure
      }
      let res
      try {
        res = await fetch(BASE + path, init)
      } catch (error) {
        const failure = transportFailure(error)
        if (updatePost) throw unknownUpdateError(failure)
        // Issue #51 : relance automatique réservée aux actions idempotentes. Une mutation
        // dont la réponse a été perdue a pu déjà prendre effet côté hôte — la renvoyer
        // pourrait facturer deux fois. On lève une erreur « résultat inconnu » ; l'UI
        // relit l'état au lieu de rejouer.
        if (!isIdempotentMethod(init)) {
          failure.resultUnknown = true
          throw failure
        }
        if (retried) throw failure
        await discoverBase()
        return call(path, options, true, stateMeta)
      }
      // Une route absente ne justifie pas de renvoyer une écriture.
      if (res.status === 404 && !retried && isIdempotentMethod(init)) {
        await discoverBase()
        return call(path, options, true, stateMeta)
      }
      const isStatePath = path.startsWith('/state')
      if (isStatePath && (res.status === 401 || res.status === 403)) {
        const error = new Error(res.status === 401
          ? 'Reconnectez-vous à DSH pour consulter les suivis.'
          : 'Accès aux suivis refusé. Vérifiez vos droits dans DSH, puis réessayez.')
        error.stateDenied = true
        throw error
      }
      const freshEtag = res.headers && res.headers.get ? res.headers.get('etag') : null
      if (res.status === 304) {
        if (stateMeta) {
          stateMeta.notModified = true
          stateMeta.etag = freshEtag
        }
        return { notModified: true }
      }
      let text
      try { text = await res.text() } catch { throw unreadable() }
      let body = null
      let decoded = true
      try { body = text ? JSON.parse(text) : null } catch { body = { raw: text }; decoded = false }
      if (!res.ok) {
        const error = new Error(displayedError(body) || ('HTTP ' + res.status))
        if (res.status === 409 && body?.code === 'watcher_changed') error.code = 'watcher_changed'
        if (updatePost && res.status === 404) throw unknownUpdateError(error)
        throw error
      }
      if (!decoded && !isIdempotentMethod(init)) throw unreadable()
      // Issue 107 : l'ETag de /state n'avance qu'après lecture, décodage et réponse OK.
      // (Écrire « Issue 107 » et non le motif dièse + numéro : ui-audit compte tout
      // hexadécimal de 3 chiffres ou plus comme une couleur écrite en dur.)
      // Une lecture interrompue (text() lève), un JSON invalide ou un échec HTTP ne doivent
      // pas l'avancer : sinon la prochaine requête conditionnelle obtient 304, le panneau
      // conserve le dernier corps valide en croyant être à jour, et le serveur n'a plus
      // raison de renvoyer le nouveau corps tant que ses données ne changent pas.
      // Le JSON invalide est un échec de lecture, pas un état vide : un état vide est un 200
      // sans corps (body null), qui se rend normalement.
      if (isStatePath && !decoded) {
        throw new Error(displayedError(body) || ('HTTP ' + res.status + ' — ' + 'la réponse n’est pas un JSON valide'))
      }
      // Pour les lectures concurrentes, laisser le panneau accepter le
      // corps et son ETag ensemble une fois le numéro de lecture vérifié.
      if (stateMeta) stateMeta.etag = freshEtag
      else if (isStatePath) {
        try { syncTabNameBrand(body && body.brandName, body && body.locale) } catch {}
      }
      return body
    }

    const S = {
      wrap: { padding: '16px 20px', font: '13px/1.5 system-ui, sans-serif', height: '100%', overflow: 'auto' },
      title: { fontSize: 15, fontWeight: 600, margin: '0 0 4px' },
      sub: { opacity: 0.65, margin: '0 0 14px' },
      row: { display: 'grid', gridTemplateColumns: '1.4fr 1fr 70px 1.2fr 1.2fr 70px 112px', gap: 10, padding: '7px 0', borderBottom: '1px solid rgba(128,128,128,.18)' },
      head: { fontWeight: 600, opacity: 0.7, borderBottom: '1px solid rgba(128,128,128,.35)' },
      mono: { fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12 },
      badgeOn: { color: 'var(--dsw-alias-state-success-primary)' },
      badgeOff: { color: 'var(--dsw-alias-state-warn-primary)' },
      err: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 },
      empty: { opacity: 0.6, marginTop: 12 },
      foot: { marginTop: 14, opacity: 0.55, fontSize: 12 },
      card: { border: '1px solid rgba(128,128,128,.25)', borderRadius: 8, padding: '12px 14px', marginBottom: 14 },
      cardTitle: { fontWeight: 600, margin: '0 0 8px' },
      field: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' },
      label: { minWidth: 72, opacity: 0.75 },
      input: { flex: 1, minWidth: 180, padding: '5px 8px', borderRadius: 6, border: '1px solid rgba(128,128,128,.4)', background: 'transparent', color: 'inherit', font: 'inherit' },
      button: { padding: '5px 12px', borderRadius: 6, border: '1px solid rgba(128,128,128,.5)', background: 'rgba(128,128,128,.12)', color: 'inherit', cursor: 'pointer' },
      tiny: { padding: '2px 8px', fontSize: 11, lineHeight: '16px', borderRadius: 5, border: '1px solid rgba(128,128,128,.45)', background: 'transparent', color: 'inherit', cursor: 'pointer' },
      ok: { color: 'var(--dsw-alias-state-success-primary)', fontSize: 12 },
    }

    // ── Design system porté depuis l’officiel dsh-superagent (généré par scripts/port-official-ui.mjs) ──
    // Les 376 sélecteurs et les 40 Ko de styles de la GUI officielle sont repris tels quels, classes préfixées `dt-` pour ne pas polluer l’hôte.
    // Les deux formulaires partagent cet interrupteur : le texte n’existe qu’à un seul exemplaire, une modification ne peut pas oublier l’autre.
    const ISOLATED_HINT = localizedDefinition(() => ('À chaque réveil, les modifications se font dans une copie de travail temporaire. Elle est supprimée automatiquement après utilisation.'))
    const PORTED_CSS = "/* Hub à trois colonnes pour les sessions, la distribution et les sources. La mesure initiale donnait environ 500 px par colonne sur 1 539 px disponibles. Dans les volets étroits, une requête CSS sur la largeur du conteneur adapte la disposition sans mesure en JavaScript. Le 3 décembre 2026, ajout de max-width. Dans un conteneur de 1 539 px, chaque colonne atteignait 766 px et une ligne de texte n’en occupait qu’un dixième. Limiter la largeur totale ramène chaque colonne à environ 340 px et améliore la lisibilité. */ .dt-hub3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; max-width: 1100px; } .dt-hub3-col { min-width: 0; padding: 10px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-layer-2); } .dt-hub3-title { margin: 0 0 6px; font-size: 12px; line-height: 18px; font-weight: 600; color: var(--dsw-alias-label-secondary); } .dt-hub3-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; } .dt-hub3-row { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; line-height: 18px; } .dt-hub3-name { min-width: 0; flex: 1 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--dsw-alias-label-primary); } .dt-hub3-num { flex: none; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; } .dt-hub3-tag { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); } .dt-hub3-empty { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); } .dt-hub3-meta { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 8px; padding-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l3); font-size: 12px; color: var(--dsw-alias-label-secondary); } @container (max-width: 900px) { .dt-hub3 { grid-template-columns: repeat(2, minmax(0, 1fr)); } } @container (max-width: 560px) { .dt-hub3 { grid-template-columns: minmax(0, 1fr); } } /* Mise en page du panneau et commandes locales avec les variables de style `--dsw-alias-*` de DSH. Une règle par ligne. */\n.dt-page { box-sizing: border-box; height: 100%; overflow: auto; scrollbar-gutter: stable; scroll-padding: 48px 0 72px; container-type: inline-size; padding: 28px clamp(24px, 4vw, 48px) 0; color: var(--dsw-alias-label-primary); }\n/* Le gestionnaire de plugins de DSH héberge la page de déploiement et gère le défilement et les marges intérieures. */\n.dt-embedded { container-type: inline-size; color: var(--dsw-alias-label-primary); }\n/* Désactiver le positionnement adhérent dans le gestionnaire de plugins de DSH, car le conteneur hôte gère le défilement et la marge intérieure basse. */\n.dt-embedded .dt-savebar { position: static; }\n.dt-page > * + *, .dt-tabpanel > * + * { margin-top: 16px; }\n.dt-page > .dt-column, .dt-tabpanel > .dt-column { max-width: 960px; margin: 0 auto; padding-bottom: 48px; display: flex; flex-direction: column; gap: 24px; }\n.dt-head { position: relative; z-index: 3; display: flex; align-items: flex-start; justify-content: space-between; gap: 8px 16px; flex-wrap: wrap; }\n.dt-search { position: relative; width: 240px; max-width: 100%; }\n.dt-search-results { position: absolute; top: calc(100% + 6px); right: 0; width: min(560px, 90cqw); max-height: 60vh; overflow: auto; padding: 8px 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); z-index: 5; display: flex; flex-direction: column; gap: 8px; }\n.dt-mark { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 25%, transparent); color: inherit; border-radius: 2px; }\n[data-platform='darwin'] .dt-page .dt-head { padding-top: var(--dsh-frame-top-clearance, 0px); }\n.dt-title { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; color: var(--dsw-alias-label-secondary); }\n.dt-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }\n.dt-page .dt-tabs { overflow-x: auto; display: flex; gap: 20px; max-width: none; padding: 0; border-radius: 0; background: none; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-segmented, .dt-choice-segment { width: 100%; max-width: 420px; box-sizing: border-box; display: inline-grid; gap: 2px; padding: 3px; border-radius: 9px; background: var(--dsw-alias-interactive-bg-hover); }\n.dt-ticket-body .dt-form { position: relative; z-index: 1; }\n.dt-form.dt-block { padding: 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 16px; gap: 16px; }\n.dt-block-title { display: flex; align-items: center; gap: 4px; margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }\n.dt-section { display: flex; flex-direction: column; gap: 8px; min-width: 0; }\n.dt-section-title { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 14px; line-height: 22px; font-weight: 600; color: var(--dsw-alias-label-primary); }\n.dt-section-name { white-space: nowrap; }\n.dt-count { font-size: 14px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; font-weight: 400; } .dt-section-sub { font-size: 12px; line-height: 18px; font-weight: 400; color: var(--dsw-alias-label-secondary); }\n.dt-hint { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }\n.dt-error { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-state-error-primary); }\n.dt-banner { margin: 0; padding: 8px 12px; border-radius: 10px; font-size: 13px; line-height: 20px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent); overflow-wrap: anywhere; }\n.dt-banner.dt-danger { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); }\n.dt-list { list-style: none; margin: 0 -8px; padding: 0; display: flex; flex-direction: column; gap: 2px; }\n.dt-row { position: relative; min-width: 0; border-radius: 12px; padding: 10px 8px; display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: flex-start; }\n.dt-row.dt-link:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-row-main { flex: 1 1 200px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }\n.dt-disclosure-body .dt-row-main { flex-basis: 0; }\n.dt-row-title { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 14px; line-height: 20px; font-weight: 500; }\n.dt-open { max-width: 100%; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; font-size: 14px; line-height: 20px; font-weight: 500; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-open::after { content: ''; position: absolute; inset: 0; border-radius: 12px; }\n.dt-open:focus-visible { outline: none; }\n.dt-open-wrap { white-space: normal; }\n.dt-open:focus-visible::after { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n.dt-row-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }\n.sa-draft-comparison { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 12em; overflow-y: auto; margin: 6px 0 12px; }\n.dt-row-quote { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-clamp { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }\n/* Les bordures transparentes du bloc préservent l’espacement vertical lorsque la limite de lignes rogne les marges intérieures. */\n.dt-banner:is(.dt-clamp, .dt-clamp-8) { padding-block: 0; border-block: 8px solid transparent; }\n.dt-banner-label { font-weight: 500; }\n.dt-banner .dt-md { display: inline; }\n.dt-banner .dt-md > p:first-child { display: inline; }\n.dt-row-buttons { position: relative; z-index: 1; gap: 8px; margin-top: 4px; }\n.dt-row-actions { position: relative; z-index: 1; display: flex; align-items: center; gap: 4px; flex: none; margin-left: auto; font-size: 13px; line-height: 20px; }\n.dt-dot { flex: none; margin-top: 5px; }\n.dt-inline-link { position: relative; z-index: 1; color: var(--dsw-alias-link); text-decoration: none; }\n.dt-inline-link:hover { text-decoration: underline; }\n.dt-textlink { padding: 0; border: 0; background: none; font: inherit; color: var(--dsw-alias-link); cursor: pointer; text-align: left; }\n.dt-textlink:hover { text-decoration: underline; }\n.dt-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; line-height: 20px; }\n.dt-kv { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; font-size: 13px; line-height: 20px; }\n.dt-kv dt { color: var(--dsw-alias-label-secondary); }\n.dt-kv dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }\n@container (max-width: 640px) { .dt-kv dt { margin-top: 4px; } .dt-kv dt:first-of-type { margin-top: 0; } }\n.dt-timeline-day { position: sticky; top: 0; z-index: 1; padding: 6px 0 2px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); font-weight: 500; list-style: none; background: var(--dsw-alias-bg-base); }\n.dt-event-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }\n.dt-event-head .dt-event-time { margin-left: auto; flex: none; font-size: 12px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }\n.dt-event-nums { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }\n.dt-timeline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }\n.dt-event { padding: 12px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); display: flex; flex-direction: column; gap: 6px; min-width: 0; }\n.dt-event:last-child { border-bottom: 0; }\n.dt-event.dt-highlight { background: var(--dsw-alias-interactive-bg-hover); border-radius: 8px; padding-inline: 8px; margin-inline: -8px; }\n.dt-event-text { margin: 0; font-size: 13px; line-height: 20px; white-space: pre-wrap; overflow-wrap: anywhere; }\n.dt-event-actor { font-weight: 500; color: var(--dsw-alias-label-secondary); }\n.dt-event-quiet .dt-event-text { color: var(--dsw-alias-label-tertiary); }\n.dt-flow { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }\n.dt-clamp-8 { display: -webkit-box; -webkit-line-clamp: 8; -webkit-box-orient: vertical; overflow: hidden; }\n.dt-more { align-self: flex-start; font-size: 12px; }\n.dt-reveal { opacity: 0; }\n.dt-event:hover .dt-reveal, .dt-reveal:focus-visible { opacity: 1; }\n@media (hover: none) {\n  .dt-reveal { opacity: 1; }\n}\n.dt-event-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }\n.dt-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }\n.dt-filters .dt-search { margin-left: auto; }\n.dt-form { display: flex; flex-direction: column; gap: 24px; }\n.dt-fieldset { display: flex; flex-direction: column; gap: inherit; min-width: 0; margin: 0; padding: 0; border: 0; }\n.dt-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; line-height: 20px; min-width: 0; }\n.dt-field small { color: var(--dsw-alias-label-secondary); font-size: 12px; }\n/* issue 156 : aide de saisie permanente — jeton de texte normal (label-secondary), pas le gris du placeholder ni label-caption (contraste < 4,5:1). */\n.dt-field .dt-field-help { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }\n.dt-textarea { box-sizing: border-box; width: 100%; min-width: 0; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 10px; padding: 8px 12px; font: inherit; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1, transparent); resize: vertical; }\n.dt-select { box-sizing: border-box; width: 100%; min-width: 0; height: 32px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 8px; padding: 0 28px 0 8px; text-overflow: ellipsis; font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1, transparent); }\n.dt-textarea:focus-visible, .dt-select:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n.dt-mono { font-family: var(--ds-font-family-code, Menlo, monospace); font-size: 12px; overflow-wrap: anywhere; }\n.dt-detail { margin-top: 2px; color: var(--dsw-alias-label-secondary); }\n.dt-savebar .dt-error { white-space: pre-line; }\n.dt-switch-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 36px; font-size: 13px; }\n/* issue 158 : formulaire étroit — l'aide « Exécution isolée » (.dt-switch-help) prend sa propre ligne sous le libellé et le commutateur ; disposition large inchangée, aucune couleur en dur (deux thèmes). */\n@container (max-width: 520px) { .dt-switch-row { flex-wrap: wrap; } .dt-switch-row .dt-switch-help { flex-basis: 100%; } }\n.dt-subhead-actions { display: inline-flex; align-items: center; gap: 4px; }\n.dt-btn-busy .dt-btn-icon svg { animation: dt-spin 1s linear infinite; }\n.dt-subhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }\n.dt-rules, .dt-changes { list-style: none; margin: 0; padding: 0; }\n.dt-field-head { display: inline-flex; align-items: center; gap: 4px; color: var(--dsw-alias-label-secondary); }\n.dt-info { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; border: 0; background: none; color: var(--dsw-alias-label-primary); cursor: help; }\n.dt-info:hover, .dt-info:focus-visible { color: var(--dsw-alias-label-primary); }\n.dt-info:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 50%; }\n.dt-tooltip { position: fixed; z-index: 1100; width: max-content; max-width: min(320px, calc(100vw - 24px)); padding: 3px 7px; border-radius: 8px; background: var(--dsw-alias-tooltip-bg); color: var(--dsw-static-neutral-bluish-00); font-size: 13px; line-height: 20px; overflow-wrap: break-word; pointer-events: none; animation: dt-tooltip-in 150ms ease-in-out; }\n@keyframes dt-tooltip-in { from { opacity: 0; } }\n.dt-rules { border-top: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-rule { display: flex; align-items: flex-start; gap: 12px; padding: 6px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-rule > :first-child { flex: 1; min-width: 0; }\n.dt-rule-preview { flex: 1; min-width: 0; margin-left: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--dsw-alias-label-caption); }\n.dt-rule-switch { margin-top: 2px; flex: none; }\n.dt-rule-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-label-caption); }\n.dt-rule-dot[data-enabled] { background: var(--dsw-alias-brand-primary); }\n.dt-rule-body { display: flex; flex-direction: column; gap: 12px; padding: 8px 0 8px 28px; }\n.dt-model { display: flex; flex-direction: column; gap: 6px; }\n.dt-grid3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }\n.dt-changes { display: flex; flex-direction: column; gap: 2px; font-size: 13px; line-height: 20px; }\n.dt-changes li::before { content: '· '; color: var(--dsw-alias-label-caption); }\n.dt-main { display: flex; flex-direction: column; gap: 24px; min-width: 0; }\n.dt-modal.dt-glossary-modal { width: min(680px, 100%); }\n.dt-nav-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; min-height: 32px; padding: 6px 10px; border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }\n.dt-nav-item:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-nav-item[aria-current='true'] { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); font-weight: 500; }\n.dt-nav-item:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }\n.dt-changed-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-brand-primary); flex: none; }\n.dt-add-skill { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; padding-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-prompt-main { display: flex; flex-direction: column; gap: 12px; min-width: 0; }\n.dt-editor { min-height: 360px; }\n.dt-inline-select { width: auto; }\n.dt-preview-part { display: flex; flex-direction: column; gap: 6px; padding: 2px 0 2px 12px; border-left: 2px solid var(--dsw-alias-border-l3); }\n.dt-preview-head { font-size: 13px; line-height: 20px; display: flex; align-items: baseline; gap: 8px; }\ndiv.dt-preview-head { color: var(--dsw-alias-label-secondary); }\n.dt-card { display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 16px; min-width: 0; }\n.dt-card-head { display: flex; align-items: center; gap: 12px; min-height: 28px; }\n.dt-card-head .dt-row-main { flex: 1 1 0; min-width: 64px; }\n.dt-card-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-row-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 500; }\n.dt-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }\n.dt-rows-item { display: grid; grid-template-columns: repeat(var(--dt-columns), minmax(0, 1fr)) auto; gap: 8px; align-items: center; }\n.dt-filter-gap { flex: 1; }\n.dt-page-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px 16px; width: 100%; }\n.dt-page-head > div:first-child { display: flex; flex-direction: column; gap: 4px; min-width: 0; }\n.dt-page-head .dt-toolbar { flex: 0 1 auto; margin-left: auto; }\n.dt-page-head > .dt-btn { margin-left: -10px; }\n.dt-page-title { display: flex; align-items: center; gap: 8px 16px; flex-wrap: wrap; width: 100%; }\n.dt-page-title h2 { margin: 0; flex: 1 1 auto; min-width: 0; font-size: 20px; line-height: 28px; font-weight: 500; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }\n.dt-status-line { margin-top: -16px; }\n.dt-plain-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; font-size: 13px; line-height: 20px; }\n.dt-plain-list > li { position: relative; padding-left: 12px; }\n.dt-plain-list > li::before { content: ''; position: absolute; left: 0; top: 5px; bottom: 5px; width: 2px; border-radius: 1px; background: currentColor; opacity: 0.45; }\n.dt-details { display: flex; flex-direction: column; gap: 2px; border-top: 0.5px solid var(--dsw-alias-border-l2); padding-top: 8px; }\n.dt-danger-zone { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding-top: 16px; border-top: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-danger-zone .dt-btn { color: var(--dsw-alias-state-error-primary); }\n.dt-md { display: flex; flex-direction: column; gap: 6px; font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }\n.dt-md p, .dt-md ul, .dt-md ol { margin: 0; }\n.dt-md ul, .dt-md ol { padding-left: 20px; display: flex; flex-direction: column; gap: 2px; }\n.dt-md-heading { font-weight: 500; }\n.dt-code { font-family: var(--ds-font-family-code, Menlo, monospace); font-size: 12px; padding: 0 4px; border-radius: 4px; background: var(--dsw-alias-bg-module-platform); }\n.dt-dot-wrap { display: inline-flex; flex: none; }\n.dt-search-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n.dt-ellipsis { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 280px; }\n.dt-legend-title { margin: 16px 0 6px; font-size: 13px; color: var(--dsw-alias-label-tertiary); }\n.dt-legend { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 13px; }\n.dt-legend li { display: flex; align-items: center; gap: 6px; }\n.dt-legend .dt-dot { margin-top: 0; }\n.dt-savebar { position: sticky; bottom: 0; z-index: 2; display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; padding: 12px 0; background: var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-1)); border-top: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-savebar .dt-hint { margin-right: auto; }\n.dt-card > .dt-savebar, .dt-block > .dt-savebar { margin: 0 -16px -16px; padding: 12px 16px; border-radius: 0 0 16px 16px; }\n.dt-glossary { width: 100%; border-collapse: collapse; font-size: 13px; line-height: 20px; }\n.dt-glossary th, .dt-glossary td { text-align: left; padding: 6px 8px; border-bottom: 0.5px solid var(--dsw-alias-border-l2); vertical-align: top; }\n.dt-glossary th { color: var(--dsw-alias-label-tertiary); font-weight: 400; }\n.dt-glossary th.dt-glossary-group { color: var(--dsw-alias-label-secondary); font-weight: 600; padding-top: 14px; }\n.dt-glossary th:nth-child(-n+2), .dt-glossary td:nth-child(-n+2) { white-space: nowrap; }\n.dt-values { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 16px 0 0; font-size: 13px; }\n.dt-values dt { color: var(--dsw-alias-label-secondary); }\n.dt-values dd { margin: 0; }\n.dt-pre { margin: 0; padding: 12px; border-radius: 10px; background: var(--dsw-alias-bg-module-platform); font-family: var(--ds-font-family-code, Menlo, monospace); font-size: 12px; line-height: 18px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 480px; overflow: auto; }\n.dt-pre ins { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, green) 18%, transparent); text-decoration: none; }\n.dt-pre del { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent); text-decoration: none; }\n.dt-prompt { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 20px; align-items: start; }\n.dt-prompt-nav { display: flex; flex-direction: column; gap: 2px; }\n.dt-prompt-nav button { justify-content: flex-start; }\n.dt-disclosure-body { padding: 8px 0 8px 28px; display: flex; flex-direction: column; gap: 8px; }\n@container (max-width: 640px) {\n  .dt-tab { padding: 0 8px; font-size: 13px; }\n  .dt-segment { padding: 0 10px; }\n  .dt-head { align-items: center; }\n  .dt-search-results { right: auto; left: 0; width: 100%; }\n  .dt-page-title h2 { font-size: 17px; line-height: 24px; }\n  .dt-status-line { margin-top: -12px; }\n  .dt-page .dt-tabs { display: flex; flex-wrap: nowrap; scrollbar-width: thin; }\n  .dt-page .dt-tab { flex: none; }\n  .dt-page .dt-tabs[data-more='end'] { mask-image: linear-gradient(to right, #000 calc(100% - 40px), transparent); }\n  .dt-page .dt-tabs[data-more='start'] { mask-image: linear-gradient(to right, transparent, #000 40px); }\n  .dt-page .dt-tabs[data-more='both'] { mask-image: linear-gradient(to right, transparent, #000 40px, #000 calc(100% - 40px), transparent); }\n  .dt-kv { grid-template-columns: 1fr; gap: 6px; }\n  .dt-grid3, .dt-prompt { grid-template-columns: 1fr; }\n  .dt-search { width: 100%; }\n  .dt-filters .dt-search { margin-left: 0; }\n}\n/* Styles des composants de base de l’interface locale (voir controls.tsx). */\n.dt-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; border: none; border-radius: 18px; cursor: pointer; font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); background: transparent; padding: 0 14px; white-space: nowrap; }\n.dt-btn:disabled { cursor: not-allowed; opacity: 0.4; }\n.dt-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n.dt-btn-md { height: 36px; }\n.dt-btn-sm { height: 28px; font-size: 12px; line-height: 18px; padding: 0 10px; border-radius: 14px; }\n/* Bouton principal : en sombre, label-primary-foreground (sombre) sur le fond vert ne fait que 4.09 — dans le thème sombre, le premier plan doit être clair. */\n/* Mélangé à 70 % de blanc : en clair, le texte reste clair (4.5+) ; en sombre, il devient clair (>4.5) — les deux passent. */\n.dt-btn-primary { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-static-neutral-bluish-00); }\n.dt-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }\n.dt-btn-ghost { background: transparent; border: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-label-secondary); }\n.dt-btn-ghost:hover:not(:disabled), .dt-btn-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-btn-ghost:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }\n.dt-btn-outline { border: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-btn-icon { display: inline-flex; width: 16px; height: 16px; align-items: center; justify-content: center; }\n.dt-tag { display: inline-flex; align-items: center; border-radius: 999px; padding: 1px 8px; font-size: 11px; line-height: 17px; font-weight: 500; white-space: nowrap; }\n.dt-tag[data-tone='outline'] { border: 0.5px solid var(--dsw-alias-border-l4); color: var(--dsw-alias-label-tertiary); }\n.dt-tag[data-tone='neutral'] { background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-secondary); }\n.dt-tag[data-tone='quiet'] { color: var(--dsw-alias-label-secondary); }\n.dt-tag[data-tone='success'] { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, var(--dsw-alias-label-primary)); }\n.dt-tag[data-tone='info'] { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent); color: var(--dsw-alias-state-business-primary); }\n/* La pastille porte la seule couleur d’état de « suspendu / backoff / décision » : texte posé sur un fond de 12 % de la même teinte — en clair, l’avertissement ne fait que 4.17. */\n/* Mélangé à 28 % de label-primary : plus foncé en clair, plus clair en sombre — les deux niveaux gardent de la marge. */\n.dt-tag[data-tone='warning'] { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, var(--dsw-alias-label-primary)); }\n.dt-tag[data-tone='danger'] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 76%, var(--dsw-alias-label-primary)); }\n.dt-pill { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px; border: none; border-radius: 12px; font: inherit; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); cursor: pointer; }\n.dt-pill:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-pill-active, .dt-pill-active:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-button-ghost-active-fill); box-shadow: inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border); }\n.dt-tabs { display: grid; padding: 4px; border-radius: 12px; background: var(--dsw-alias-bg-module-platform); }\n.dt-tab { box-sizing: border-box; height: 34px; padding: 0 12px; border: 0.5px solid transparent; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 14px; line-height: 20px; white-space: nowrap; cursor: pointer; transition: color 180ms ease, background 180ms ease; }\n.dt-tab:hover { color: var(--dsw-alias-label-primary); }\n.dt-tab[aria-selected='true'] { color: var(--dsw-alias-label-primary); font-weight: 600; background: var(--dsw-alias-bg-layer-3); border-color: var(--dsw-alias-border-l3); }\n.dt-tab:focus-visible { outline: none; text-decoration: underline; text-underline-offset: 4px; }\n.dt-segment { height: 28px; padding: 0 16px; border: 0; border-radius: 7px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: color 120ms ease, background 160ms ease; }\n.dt-segment:hover:not(:disabled), .dt-segment[aria-selected='true'], .dt-segment[aria-checked='true'] { color: var(--dsw-alias-label-primary); }\n/* issue 157 F1 : le contrôle radio émet aria-checked, pas aria-selected — styler aussi l'état sélectionné par aria-checked (mêmes jetons, deux thèmes, aucune couleur en dur). */\n.dt-segment[aria-selected='true'], .dt-segment[aria-checked='true'] { background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-soft); }\n.dt-segment:disabled { cursor: default; opacity: 0.4; }\n.dt-segment:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }\n.dt-input { box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; height: 32px; min-width: 0; padding: 0 8px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); }\n.dt-input:focus-within { border-color: var(--dsw-alias-brand-primary); }\n.dt-input-icon { display: inline-flex; width: 16px; height: 16px; align-items: center; justify-content: center; color: var(--dsw-alias-label-tertiary); }\n.dt-input input { flex: 1; min-width: 0; border: none; outline: none; background: transparent; font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); }\n.dt-input input::placeholder, .dt-textarea::placeholder { color: var(--dsw-alias-label-secondary); opacity: 1; }\n.dt-input input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }\n.dt-field .dt-input, .dt-search .dt-input, .dt-add-skill .dt-input { display: flex; width: 100%; }\n.dt-switch { box-sizing: border-box; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 10px; background: var(--dsw-alias-border-l3); cursor: pointer; }\n.dt-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary); }\n.dt-switch:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n.dt-switch-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-label-primary-foreground); transition: transform 120ms ease; }\n.dt-switch[aria-checked='true'] .dt-switch-thumb { transform: translateX(16px); }\n.dt-state-dot { position: relative; display: inline-block; flex: none; width: 10px; height: 10px; color: var(--dsw-alias-state-idle-primary); }\n.dt-state-dot::after { content: ''; position: absolute; inset: 20%; border-radius: 50%; background: currentColor; }\n.dt-state-dot[data-state='done'] { color: var(--dsw-alias-state-success-primary); }\n.dt-state-dot[data-state='warning'] { color: var(--dsw-alias-state-warn-primary); }\n.dt-state-dot[data-state='error'] { color: var(--dsw-alias-state-error-primary); }\n.dt-spinner { flex: none; color: var(--dsw-alias-label-tertiary); }\n.dt-spinner g { transform-origin: center; animation: dt-spin 1.5s linear infinite; }\n.dt-spinner circle { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }\n.dt-spinner circle:first-child { opacity: 0.25; }\n.dt-spinner circle:last-child { stroke-dasharray: 18 150; }\n@keyframes dt-spin { to { transform: rotate(360deg); } }\n.dt-disclosure-row { display: flex; align-items: center; gap: 4px; min-height: 28px; min-width: 0; border-radius: 8px; cursor: pointer; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }\n.dt-disclosure-row:hover { color: var(--dsw-alias-label-primary); }\n.dt-disclosure-row:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n.dt-disclosure-lead { position: relative; display: inline-flex; flex: none; width: 24px; height: 24px; align-items: center; justify-content: center; }\n.dt-disclosure-icon { display: inline-flex; align-items: center; justify-content: center; }\n.dt-disclosure-chevron { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; }\n.dt-disclosure-row:hover .dt-disclosure-icon, .dt-disclosure[data-open] .dt-disclosure-icon { visibility: hidden; }\n.dt-disclosure-row:hover .dt-disclosure-chevron, .dt-disclosure[data-open] .dt-disclosure-chevron { display: inline-flex; }\n.dt-disclosure-title { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-modal-root { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: max(24px, var(--dsh-frame-top-clearance, 24px)) 24px; }\n.dt-modal-mask { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1); backdrop-filter: var(--dsw-mask-blur); }\n.dt-modal { position: relative; z-index: 1; display: flex; flex-direction: column; gap: 20px; width: min(380px, 100%); max-height: 100%; padding: 0 0 24px; overflow-x: hidden; overflow-y: auto; border-radius: 24px; background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); color: var(--dsw-alias-label-primary); outline: none; }\n.dt-modal-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 22px 14px 0 24px; }\n.dt-modal-header h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }\n.dt-modal-close { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: none; border-radius: 8px; background: transparent; cursor: pointer; color: var(--dsw-alias-label-secondary); }\n.dt-modal-close:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-modal-description { margin: -8px 0 0; padding: 0 24px; font-size: 14px; line-height: 22px; white-space: pre-line; }\n.dt-modal-body { min-width: 0; min-height: 0; overflow: auto; padding: 0 24px; }\n.dt-modal-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 0 24px; }\n.dt-modal-header, .dt-modal-description, .dt-modal-footer { flex-shrink: 0; }\n.dt-toast { position: fixed; top: 40px; left: 50%; z-index: 1100; pointer-events: none; width: max-content; max-width: min(640px, calc(100vw - 48px)); padding: 12px 16px; border-radius: 14px; background: var(--dsw-alias-toast-bg); color: var(--dsw-static-neutral-bluish-00); font-size: 14px; line-height: 22px; box-shadow: var(--dsw-shadow-lv3); transform: translateX(-50%); animation: dt-toast-in 160ms ease-out, dt-toast-fade 1000ms ease var(--dt-toast-hold, 3000ms) forwards; }\n@keyframes dt-toast-in { from { opacity: 0; transform: translate(-50%, -6px); } to { opacity: 1; transform: translate(-50%, 0); } }\n@keyframes dt-toast-fade { to { opacity: 0; visibility: hidden; } }\n@media (prefers-reduced-motion: reduce) {\n  .dt-tab, .dt-segment, .dt-switch-thumb, .dt-spinner g, .dt-btn-busy .dt-btn-icon svg, .dt-tooltip { transition: none; animation: none; }\n  .dt-toast { animation: dt-toast-fade 1000ms ease var(--dt-toast-hold, 3000ms) forwards; }\n}\n.dt-page .dt-tab { height: 34px; padding: 0 2px; border: 0; border-radius: 0; color: var(--dsw-alias-label-tertiary); font-size: 14px; }\n.dt-page .dt-tab[aria-selected='true'] { background: none; color: var(--dsw-alias-label-primary); font-weight: 500; box-shadow: inset 0 -1.5px 0 var(--dsw-alias-label-primary); }\n.dt-status-head { display: flex; align-items: center; gap: 8px; }\n.dt-status-title { margin: 0; flex: 1; display: flex; align-items: center; gap: 4px; font-size: 15px; line-height: 22px; font-weight: 600; }\n.dt-status-text { margin-left: auto; flex: none; font-size: 12px; font-weight: 400; color: var(--dsw-alias-label-secondary); }\n.dt-status-line .dt-status-text { margin-left: 0; }\n.dt-status-text[data-state='warning'] { color: var(--dsw-alias-state-warn-primary); }\n.dt-status-text[data-state='error'] { color: var(--dsw-alias-state-error-primary); }\n.dt-row-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }\n.dt-lv { white-space: nowrap; }\n.dt-lv-label { color: var(--dsw-alias-label-caption); }\n.dt-lv-value { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }\n.dt-chip { display: inline-flex; flex-wrap: wrap; max-width: 100%; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 6px; overflow: hidden; font-size: 11px; line-height: 18px; color: var(--dsw-alias-label-secondary); }\n.dt-chip-source { padding: 0 6px; color: var(--dsw-alias-label-tertiary); background: var(--dsw-alias-bg-module-platform); }\n.dt-chip-fact { padding: 0 6px; border-left: 0.5px solid var(--dsw-alias-border-l3); white-space: nowrap; }\n.dt-chip-label { margin-right: 4px; color: var(--dsw-alias-label-caption); }\n.dt-chip-link { position: relative; z-index: 1; text-decoration: none; cursor: pointer; transition: border-color 120ms ease; }\n.dt-chip-link:hover { border-color: var(--dsw-alias-brand-primary); }\n.dt-chip-link:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n.dt-chip-open { display: inline-flex; align-items: center; padding: 0 5px; border-left: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-brand-primary); }\n.dt-chip-problem, .dt-chip-problem .dt-chip-label { color: var(--dsw-alias-state-error-primary); }\n.dt-cards { gap: 8px; }\n.dt-att .dt-inline-link { font-size: 13px; font-weight: 500; }\n.dt-list > .dt-att { margin: 2px 8px; }\n.dt-att { padding: 10px 12px 10px 16px; border: 0; border-radius: 0; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-att::before { content: ''; position: absolute; left: 6px; top: 10px; bottom: 10px; width: 2px; border-radius: 1px; background: var(--dsw-alias-state-warn-primary); opacity: 0.7; }\n.dt-att-error::before { background: var(--dsw-alias-state-error-primary); }\n.dt-att-what { font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-state-warn-primary); }\n.dt-att-error .dt-att-what, .dt-att-error .dt-att-what .dt-open { color: var(--dsw-alias-state-error-primary); }\n.dt-stats { display: flex; flex-wrap: wrap; gap: 6px 24px; padding: 10px 14px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-module-platform); }\n.dt-stat { display: inline-flex; align-items: baseline; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-caption); }\n/* Chiffre statistique cliquable : on retire l’aspect de bouton natif et on garde la typographie ; la sélection se signale par un fond clair */\n.dt-stat-btn { border: 0; background: none; padding: 2px 6px; margin: -2px -6px; border-radius: 8px; font: inherit; color: inherit; cursor: pointer; }\n.dt-stat-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }\n/* En clair, interactive-bg-hover ne diffère du fond blanc que de 1.03 : cliquer sur un chiffre statistique pour filtrer ne donne aucun retour visuel. */\n/* Remplacé par un fond à 12 % de la couleur de marque + un liseré de 0.5px de la même couleur (distingables dans les deux thèmes). */\n.dt-stat-btn[aria-pressed='true'] { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-brand-primary); }\n.dt-stat-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n/* Unités de la barre de statistiques : le color:inherit du bouton teinterait les unités avec la couleur des chiffres ; les unités forment donc un niveau à part. */\n/* En clair, caption (#818b98) sur fond blanc ne fait que 3.14–3.45 ; en sombre, ce même niveau fait 4.34–5.07. */\n/* Mélangé à 30 % de label-primary : plus foncé en clair, plus clair en sombre — le contraste des deux thèmes s’améliore en même temps (aucun nouveau token). */\n/* Attention : le sélecteur ne porte **pas** le préfixe .dt-stat-btn — avec, il ne viserait que les cellules cliquables et les non cliquables garderaient l’ancienne couleur (déjà rencontré sur l’hôte réel). */\n.dt-stat-unit { color: color-mix(in srgb, var(--dsw-alias-label-caption) 70%, var(--dsw-alias-label-primary)); }\n/* Cellule statistique sélectionnée : le fond à 12 % de la couleur de marque écrase les unités à 4.20 ; on remonte en mélangeant 10 % de plus vers la couleur principale. */\n.dt-stat-btn[aria-pressed='true'] .dt-stat-unit { color: color-mix(in srgb, var(--dsw-alias-label-caption) 58%, var(--dsw-alias-label-primary)); }\n.dt-stat-value { font-size: 14px; font-weight: 500; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }\n.dt-more-link { font-size: 12px; font-weight: 400; }\n.dt-settings { display: grid; grid-template-columns: 140px minmax(0, 1fr); gap: 24px; align-items: start; }\n.dt-settings-nav { position: sticky; top: 0; display: flex; flex-direction: column; gap: 2px; }\n.dt-settings-link { padding: 6px 10px; border: 0; border-radius: 8px; background: none; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }\n.dt-settings-link:hover { color: var(--dsw-alias-label-primary); }\n.dt-settings-link[aria-current='page'] { background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-primary); font-weight: 500; }\n.dt-settings-link[data-stage] + .dt-settings-link:not([data-stage]) { margin-top: 10px; }\n.dt-settings-body { display: flex; flex-direction: column; gap: 16px; min-width: 0; padding: 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }\n.dt-settings-title { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; }\n.dt-settings-body .dt-section-title { font-size: 15px; line-height: 22px; }\n.dt-subtabs { display: flex; gap: 16px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-subtab { padding: 0 0 6px; border: 0; background: none; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 13px; cursor: pointer; }\n.dt-subtab[aria-selected='true'] { color: var(--dsw-alias-label-primary); font-weight: 500; box-shadow: inset 0 -1.5px 0 var(--dsw-alias-label-primary); }\n.dt-part { display: flex; flex-direction: column; gap: 12px; }\n.dt-rows-summary { text-align: left; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }\n.dt-table { width: 100%; border-collapse: collapse; font-size: 12px; line-height: 18px; }\n.dt-table th { text-align: left; font-weight: 400; color: var(--dsw-alias-label-caption); padding: 2px 8px 2px 0; }\n.dt-table td { padding: 4px 8px 4px 0; border-top: 0.5px solid var(--dsw-alias-border-l3); vertical-align: top; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }\n@container (max-width: 640px) {\n  .dt-settings { grid-template-columns: 1fr; gap: 12px; }\n  .dt-settings-nav { position: static; flex-direction: row; flex-wrap: wrap; }\n  .dt-settings-link[data-stage] + .dt-settings-link:not([data-stage]) { margin-top: 0; }\n  .dt-page .dt-tabs { gap: 14px; }\n}\n.dt-list > .dt-ticket { display: grid; grid-template-columns: 112px minmax(0, 1fr); column-gap: 12px; align-items: start; margin: 0; padding: 12px 8px 12px 18px; border-radius: 0; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-list > .dt-ticket[data-state]::before { content: ''; position: absolute; left: 6px; top: 12px; bottom: 12px; width: 2px; border-radius: 1px; background: var(--dsw-alias-state-warn-primary); opacity: 0.7; }\n.dt-list > .dt-ticket[data-state='error']::before { background: var(--dsw-alias-state-error-primary); }\n.dt-ticket-stage { align-self: stretch; padding-top: 1px; border-right: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-ticket-body { display: flex; flex-direction: column; gap: 4px; min-width: 0; }\n.dt-watch-target { overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); font-weight: 400; }\n.dt-ticket-body .dt-row-title.dt-watch-title { flex-wrap: wrap; gap: 2px 8px; }\n.dt-ticket-body .dt-row-title .dt-open { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-ticket-meta { flex-wrap: nowrap; overflow: hidden; white-space: nowrap; }\n.dt-ticket-meta .dt-chip { flex: none; }\n.dt-ticket-meta .dt-ticket-actions { margin-top: 0; margin-left: auto; min-height: 0; flex-wrap: nowrap; }\n@container (max-width: 640px) { .dt-ticket-meta { flex-wrap: wrap; white-space: normal; } .dt-ticket-meta .dt-ticket-actions { flex-wrap: wrap; } }\n.dt-ticket-note { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--dsw-alias-label-primary); }\n.dt-watch-target, .dt-ticket-note { font-size: var(--dsh-content-font-size-secondary, 13px); line-height: 20px; overflow-wrap: anywhere; }\n/* Le nom du dépôt recouvre la ligne pour ouvrir l’éditeur. Les contrôles internes doivent rester au-dessus de cette zone. */\n.dt-ticket-note details, .dt-ticket-note button, .dt-ticket-meta > button { position: relative; z-index: 1; }\n.dt-ticket-note details { color: var(--dsw-alias-label-secondary); }\n.dt-ticket-note summary { width: fit-content; box-sizing: border-box; max-width: 100%; padding: 3px 6px; font-weight: 500; cursor: pointer; color: var(--dsw-alias-label-primary); }\n.dt-ticket-note summary:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; border-radius: 4px; }\n.dt-ticket .dt-ticket-meta [data-tone='outline'], .dt-ticket .dt-ticket-meta [data-tone='quiet'] { color: var(--dsw-alias-label-secondary); }\n.dt-ticket .dt-ticket-meta [data-tone='warning'] { color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, var(--dsw-alias-label-primary)); }\n.dt-ticket-note-error { color: var(--dsw-alias-state-error-primary); }\n.dt-ticket-note-pause { font-weight: 500; color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, var(--dsw-alias-label-primary)); }\n.dt-ticket-actions { position: relative; z-index: 1; display: flex; flex-wrap: wrap; gap: 8px; min-height: 30px; margin-top: 2px; }\n/* Les conteneurs d’actions laissent passer les événements du pointeur vers le lien de la ligne. Seules les commandes qu’ils contiennent restent interactives. */\n.dt-ticket-actions, .dt-row-buttons, .dt-row-actions { pointer-events: none; }\n.dt-ticket-actions > *, .dt-row-buttons > *, .dt-row-actions > * { pointer-events: auto; }\n.dt-line { min-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.dt-row-meta.dt-line { flex-wrap: nowrap; }\n.dt-line-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); }\n.dt-error-text { color: var(--dsw-alias-state-error-primary); }\n.dt-stage { display: inline-flex; align-items: flex-start; gap: 5px; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary); }\n.dt-stage svg { flex: none; margin-top: 2px; }\n.dt-stage[data-state='warning'] { color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, var(--dsw-alias-label-primary)); }\n.dt-stage[data-state='error'] { color: var(--dsw-alias-state-error-primary); }\n.dt-stage[data-state='ongoing'] { color: var(--dsw-alias-state-business-primary); }\n.dt-icon-link { display: inline-flex; align-items: center; gap: 4px; }\na.dt-btn, a.dt-btn:hover { text-decoration: none; }\n.dt-section-icon { display: inline-flex; align-self: center; color: var(--dsw-alias-label-tertiary); }\n.dt-trigger-link { display: flex; flex-direction: column; gap: 2px; width: 100%; margin: -4px 0 -4px -8px; padding: 4px 8px; border: 0; border-radius: 8px; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; }\n.dt-trigger-link:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-trigger-link:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n.dt-trigger-text { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }\n.dt-kv-stack { display: flex; flex-direction: column; gap: 2px; min-width: 0; }\n.dt-banner-actions { margin-top: 6px; }\n@container (max-width: 640px) {\n  .dt-list > .dt-ticket { grid-template-columns: 1fr; row-gap: 4px; }\n  .dt-ticket-stage { border-right: 0; }\n}\n.dt-nav-group { margin: 10px 10px 2px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }\n.dt-nav-group:first-child { margin-top: 0; }\n.dt-prompt-nav .dt-nav-item { flex-direction: column; align-items: flex-start; gap: 2px; text-align: left; }\n.dt-nav-item > span { display: inline-flex; align-items: center; gap: 6px; }\n.dt-nav-item small { font-size: 12px; line-height: 18px; font-weight: 400; color: var(--dsw-alias-label-caption); }\n.dt-preview-part[data-editable] { border-left-color: var(--dsw-alias-brand-primary); }\n.dt-preview-head b { font-weight: 500; }\n.dt-preview-head > span { font-size: 12px; color: var(--dsw-alias-label-caption); }\n.dt-changed-tag { margin-left: 6px; padding: 0 5px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 4px; font-size: 11px; line-height: 16px; font-weight: 400; color: var(--dsw-alias-label-secondary); }\n.dt-updated-tag { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }\n.dt-default-updated { display: flex; flex-direction: column; gap: 6px; padding: 2px 0 2px 12px; border-left: 2px solid var(--dsw-alias-state-warn-primary); }\n.dt-diff-fold { color: var(--dsw-alias-label-caption); font-style: italic; }\n.dt-compare { margin-left: auto; }\n.dt-admission th { white-space: nowrap; }\n.dt-admission thead tr:first-child th:not(:first-child) { color: var(--dsw-alias-label-secondary); font-weight: 500; }\n.dt-admission td { vertical-align: middle; }\n.dt-admission-scope { color: var(--dsw-alias-label-primary); font-size: 13px; }\n.dt-admission-scope small { display: block; font-size: 11px; color: var(--dsw-alias-label-caption); }\n.dt-admission-na { color: var(--dsw-alias-label-caption); }\n.dt-admission-cell { display: flex; align-items: center; gap: 4px; }\n.dt-admission-cell .dt-select { flex: 1; min-width: 0; }\n.dt-admission-slot { display: inline-flex; flex: none; width: 16px; }\n.dt-info-warn { color: var(--dsw-alias-state-warn-primary); }\n.dt-field-segmented { max-width: 240px; }\n/* Plage active : deux sélecteurs time natifs + bouton « toute la journée » */\n/* Les contrôles de formulaire n’ont pas besoin de toute la largeur : étirer un nombre court sur 900px ne ferait que laisser du vide */\n.dt-form > .dt-field > .dt-input { max-width: 480px; }\n.dt-error-card { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, var(--dsw-alias-border-l3)); }\n.dt-error-card .dt-card-title { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 75%, var(--dsw-alias-label-primary)); white-space: normal; overflow-wrap: anywhere; }\n/* Guide d’état vide : numéro d’étape circulaire + titre + explication, en remplacement de la duplication « ① + puces de liste » */\n.dt-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; counter-reset: none; }\n.dt-step { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }\n.dt-step-num { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 50%; background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1; font-variant-numeric: tabular-nums; }\n.dt-step-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }\n.dt-step-title { font-size: 13px; line-height: 20px; font-weight: 500; color: var(--dsw-alias-label-primary); }\n.dt-empty { display: flex; flex-direction: column; gap: 6px; padding: 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; }\n.dt-step-detail { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }\n.dt-hours { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }\n.dt-time { box-sizing: border-box; height: 32px; padding: 0 8px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; font-variant-numeric: tabular-nums; }\n.dt-time:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n.dt-hours-sep { color: var(--dsw-alias-label-tertiary); }\n.dt-hours-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); }\n/* Tableau des signaux de tri (Réglages → Diagnostic) : colonne de gauche « nom + deux étiquettes » groupées, colonne de droite `+N points` en largeur fixe alignée à droite avec des chiffres à chasse fixe. Seules des classes locales sont ajoutées ; la règle globale .dt-row-title reste intacte — d’autres listes l’utilisent encore. */\n.dt-signal-title { display: grid; grid-template-columns: minmax(0, 1fr) 4.5em; align-items: baseline; column-gap: 12px; }\n.dt-signal-lead { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; }\n.dt-signal-meta { display: block; justify-self: stretch; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }\n/* Les deux niveaux d’une même dimension (activé/désactivé par défaut) doivent peser pareil : `désactivé par défaut` était du texte nu de 49×19 et `activé par défaut` une pastille contourée de 51×21. */\n.dt-signal-lead .dt-tag[data-tone='quiet'] { border: 0.5px solid var(--dsw-alias-border-l4); }\n/* Entrée d’en-tête de session : dimensions et couleurs calquées sur le .trigger officiel de Forge HeaderButton.module.css (28px, label-secondary ; interactive-bg-active seulement à l’enfoncement). */\n.dt-header-entry { position: relative; flex: none; width: 28px; color: var(--dsw-alias-label-secondary); }\nbutton.dt-header-entry { display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; background: transparent; font: inherit; cursor: pointer; }\n.dt-header-entry:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }\n.dt-header-entry[aria-pressed='true'] { color: var(--dsw-alias-label-primary); }\n/* Seul le chemin du Button officiel reçoit un fond : le rayon des coins appartient au Button hôte lui-même ; on ne définit ici aucun rayon maison. */\n.dt-header-entry-host[aria-pressed='true'] { background: var(--dsw-alias-interactive-bg-active); }\n@media (hover: hover) { .dt-header-entry-host[aria-pressed='true']:hover:not(:disabled) { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-active); } }\n.dt-header-entry:disabled { cursor: not-allowed; opacity: .4; }\n.dt-header-entry:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n/* Le volet de session ne garde qu’une vue minimale « projet en cours » : recherche, quatre onglets et barre de statistiques sont des outils du centre global — dans 350px, ils s’entassent et se répètent ; les capacités complètes sont dans la page globale à gauche, ici on y entre via « Panneau complet » près du titre. */.dt-page[data-scope='session'] .dt-toolbar, .dt-page[data-scope='session'] .dt-tabs, .dt-page[data-scope='session'] .dt-segmented, .dt-page[data-scope='session'] .dt-stats, .dt-page[data-scope='session'] .dt-filters { display: none !important; }\n/* Issue #97 (revue à l'aveugle, C1) : le sélecteur compact du volet de session porte SA propre classe — hors de la liste masquée ci-dessus — avec la même mise en page que .dt-filters. La règle documentée ci-dessus n'est pas touchée. */\n.dt-session-nav { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }.dt-page[data-scope='session'] .dt-page-title h1 { flex: 1 1 auto; min-width: 0; }.dt-page[data-scope='session'] .dt-page-title > .dt-btn { margin-left: auto; }/* Volet de session en 314px : la colonne de statut de 112px de .dt-ticket presse le contenu à 190px, le nom du dépôt est forcément tronqué et les boutons passent à la ligne. Le volet passe en une seule colonne, le contenu de la colonne de statut rejoint la ligne de titre ; les blocs d’information secondaire (sous-titre, filtré) ne sont pas répétés. */.dt-page[data-scope='session'] .dt-ticket { grid-template-columns: minmax(0, 1fr); row-gap: 2px; padding: 9px 6px; }.dt-page[data-scope='session'] { padding: 18px 12px 0; }.dt-page[data-scope='session'] .dt-list { margin: 0; }.dt-page[data-scope='session'] .dt-row { padding: 8px 4px; }.dt-page[data-scope='session'] .dt-ticket-actions { flex-wrap: wrap; }.dt-page[data-scope='session'] .dt-page-head .dt-hint { display: none !important; }.dt-page[data-scope='session'] .dt-tag { display: none; }.dt-page[data-scope='session'] .dt-ticket-actions { gap: 4px; }/* Colonne étroite (largeur par défaut du volet de session) : le contrôle segmenté ne doit pas passer à la ligne caractère par caractère. .dt-segmented est un inline-grid ; dans un conteneur étroit, les colonnes sont comprimées à min-content et les libellés chinois se font couper en « Vue / d’ensemble ». On passe en rangée horizontale + défilement horizontal : les libellés ne se coupent jamais. */\n@container (max-width: 520px) { .dt-segmented, .dt-choice-segment { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: thin; } .dt-segmented > *, .dt-choice-segment > * { flex: none; } .dt-segmented .dt-segment, .dt-choice-segment .dt-segment { padding: 0 10px; } .dt-page-head > div:first-child .dt-hint { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; } .dt-page-head .dt-toolbar { flex: 1 1 100%; margin-left: 0; justify-content: flex-start; gap: 6px; } .dt-toolbar .dt-search, .dt-toolbar .dt-input { flex: 1 1 100%; width: 100%; } .dt-stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; } .dt-stat { min-width: 0; } .dt-section:has(.dt-admission), .dt-section:has(.dt-table), .dt-modal-body:has(.dt-glossary) { overflow-x: auto; overscroll-behavior-x: contain; } .dt-admission th, .dt-glossary th:nth-child(-n+2), .dt-glossary td:nth-child(-n+2) { white-space: nowrap; } } /* Issue 155 : arène des onglets du panneau global. container-type: inline-size fait de l'arène le conteneur de requête ; à 480 px ou moins, la primitive native SegmentedTabs (conservée telle quelle) se replie sur plusieurs lignes au lieu de chevaucher. L'indicateur coulissant — qui suppose une grille sur une seule ligne — laisse sa place au fond de l'onglet sélectionné ; les libellés gardent leur largeur maximale (pas de troncature) et le focus reste visible. */ .dt-tabs-arena { container-type: inline-size; } @container (max-width: 480px) { .dt-tabs-arena > [role='tablist'] { display: flex; flex-wrap: wrap; gap: 4px; } .dt-tabs-arena > [role='tablist'] > span[aria-hidden='true'] { display: none; } .dt-tabs-arena > [role='tablist'] > [role='tab'] { flex: 1 1 auto; min-width: max-content; } .dt-tabs-arena > [role='tablist'] > [role='tab'][aria-selected='true'] { background: var(--dsw-alias-bg-layer-3); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3); } }\n/* Issue 145 : conteneur adaptable du « Type de suivi » — le composant DSH est conservé ; sous 430 px disponibles les deux libellés passent à la ligne sans défilement horizontal, au-dessus l'apparence large est inchangée. Mesures natives à confirmer dans DSH. */ .sa-fit-segmented { min-width: 0; max-width: 100%; } @container (max-width: 430px) { .sa-fit-segmented .dt-segmented { display: flex; flex-wrap: wrap; overflow-x: visible; max-width: none; } .sa-fit-segmented .dt-segmented > * { flex: 1 1 auto; } .sa-fit-segmented .dt-segment { white-space: normal; height: auto; min-height: 28px; padding: 4px 10px; } }\n";

    /** Accroche les styles portés au document ; une seule fois. */
    /** Réserver le style calculé à la position du panneau flottant. */
    const DOCK_CSS = `
/* Le portail de DSH est extérieur au panneau. Ne déplacer que ses
   confirmations, jamais les erreurs ni les notifications d’une autre extension. */
.dt-page[data-scope='global'] .dt-tabs-arena { anchor-name: --sa-global-tabs; }
.sa-toast-symbol { color: var(--dsw-alias-toast-label); }
body > [role='alert']:has(.sa-toast-symbol), .dt-page .dt-toast:not(.dt-danger) {
  overflow-wrap: anywhere;
  top: auto;
  bottom: 40px;
  @supports (position-anchor: --sa-global-tabs) {
    position-anchor: --sa-global-tabs;
    top: max(40px, anchor(--sa-global-tabs bottom, 30px) + 10px);
    bottom: auto;
    position-try-fallbacks: --sa-toast-above, --sa-toast-bottom;
  }
}
@position-try --sa-toast-above { top: auto; bottom: calc(anchor(--sa-global-tabs top) + 10px); }
@position-try --sa-toast-bottom { top: auto; bottom: 40px; }
/* Une confirmation précédente ne doit pas recouvrir une boîte ouverte ensuite. */
body:has([role='dialog'][aria-modal='true']) > [role='alert']:has(.sa-toast-symbol),
body:has([role='dialog'][aria-modal='true']) .dt-page .dt-toast:not(.dt-danger) { visibility: hidden; }
.sa-target-dialog[role='dialog'], .dt-modal-description { overflow-wrap: anywhere; }
.sa-target-dialog[role='dialog'] { max-height: 100%; overflow-y: auto; }
.sa-target-dialog[role='dialog'] [id]:not(button) { white-space: pre-line; }
.dt-page[data-scope='global']:has(.sa-toast-space) { overflow-anchor: none; }
.sa-toast-space { flex: none; pointer-events: none; }
/* Le bouton natif dessine le trait à l’intérieur de sa bordure transparente. */
button[data-sa-outline]:not(:disabled, [aria-disabled="true"]) {
  --dsh-button-outline-color: var(--dsw-alias-label-tertiary);
}
/* Conserver la géométrie des commandes, y compris dans les fenêtres et la barre d’état. */
:is(.dt-page, .dt-modal-root, .sa-dock-panel)
:is(.dt-select, .dt-textarea, .dt-time, .dt-btn-outline, .dt-btn-ghost, .dt-input:not(:focus-within)):where(:not(:disabled, [aria-disabled="true"], :has(input:disabled))) {
  border-color: var(--dsw-alias-label-tertiary);
}
/* Après un clic suivi d’Entrée, DSH peut encore appliquer le mode pointeur. */
.dt-page[data-scope] button.sa-incident-filter:focus-visible,
.dt-page .dt-input:has(input:focus-visible) {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
/* Le rouge de DSH seul passe sous 4,5:1 sur fond clair. */
.dt-page .dt-stage[data-state='error'], .dt-page .dt-ticket-note-error, .dt-page .dt-error-text {
  color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 80%, var(--dsw-alias-label-primary));
}
.dt-page[data-scope='global'] .dt-page-head > div:first-child .dt-hint {
  display: block;
  overflow-wrap: anywhere;
}
.dt-page .dt-error, .dt-page .dt-banner.dt-danger, .dt-error.sa-confirm-error {
  color: var(--dsw-alias-label-primary);
}
.dt-page .dt-savebar > .dt-error {
  flex-basis: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}
.dt-error.sa-confirm-error, .dt-page .dt-savebar .dt-error, .dt-page .dt-banner.dt-danger,
.dt-page .dt-actions + .dt-error, .dt-page .dt-field > .dt-error {
  border-inline-start: 3px solid var(--dsw-alias-state-error-primary);
  padding-inline-start: 8px;
}
.dt-page .dt-field .dt-input:has(input[aria-invalid="true"]),
.dt-page .dt-field input.dt-input[aria-invalid="true"] {
  border-color: var(--dsw-alias-state-error-primary);
  outline: 1px solid var(--dsw-alias-state-error-primary);
}
.dt-page .dt-field .dt-input:has(input[aria-invalid="true"]):focus-within,
.dt-page .dt-field input.dt-input[aria-invalid="true"]:focus {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.dt-page .dt-textlink.sa-correct-list {
  max-width: 100%; text-align: start; white-space: normal; overflow-wrap: anywhere;
}
/* Laisser la barre native macOS hors de la zone défilante, même après un défilement. */
[data-platform='darwin'] .dt-page[data-scope='global'] {
  margin-top: var(--dsh-frame-top-clearance, 0px);
  height: calc(100% - var(--dsh-frame-top-clearance, 0px));
  /* Réserver le contour du champ et son décalage quand la barre occupe déjà 28 px. */
  padding-top: max(6px, 28px - var(--dsh-frame-top-clearance, 0px));
}
.dt-page[data-scope='global'] .dt-tabs-arena > [role='tablist'] > [role='tab'][aria-selected='true'] {
  text-decoration: underline;
  text-decoration-thickness: 2px;
  text-underline-offset: 3px;
}
/* Les fonds des compteurs restent ceux de DSH, le texte garde un contraste lisible. */
.dt-page .dt-row-meta.sa-outbox-counts > span, .dt-page .dt-stat-unit,
.dt-page .dt-stat-btn[aria-pressed='true'] .dt-stat-unit { color: var(--dsw-alias-label-primary); }
.dt-page .dt-textlink { color: color-mix(in srgb, var(--dsw-alias-link) 85%, var(--dsw-alias-label-primary)); }
/* Le fond exprime l’état. Le libellé et la date restent lisibles dans les deux thèmes. */
:is(.dt-page, .sa-dock-rows) .dt-tag[data-tone], .dt-page span.sa-readable-tag,
.sa-dock-metric .dt-stat-unit { color: var(--dsw-alias-label-primary); }
.dt-page .dt-event-time { color: var(--dsw-alias-label-primary); }
.dt-page .dt-event-foot { color: var(--dsw-alias-label-secondary); }
.dt-page .dt-textlink.sa-trace-action { text-decoration: underline; text-underline-offset: 0.18em; }
/* Adapter la couleur du titre officiel dans cette seule liste. */
.dt-page .sa-filtered { --dsw-alias-label-tertiary: var(--dsw-alias-label-secondary); }
.dt-page .sa-inbox, .dt-page .sa-inbox-warning, .dt-page .sa-sharing, .dt-page .sa-shared { overflow-wrap: anywhere; min-width: 0; }
.dt-page .sa-sharing summary { cursor: pointer; color: var(--dsw-alias-label-primary); }
.dt-page .sa-sharing .dt-form { padding-top: 12px; }
.dt-page .sa-sharing .dt-select { min-width: 0; max-width: 100%; }
.dt-page .sa-sharing .dt-actions { flex-wrap: wrap; }
.dt-page .sa-sharing button { white-space: normal; height: auto; min-height: 28px; }
.dt-page .sa-sharing code { user-select: text; }
.dt-page .sa-inbox summary { cursor: pointer; color: var(--dsw-alias-label-primary); }
.dt-page button.sa-incident-filter {
  border: 1px solid var(--dsw-alias-label-tertiary);
  color: var(--dsw-alias-label-primary);
  min-height: 28px;
  max-width: 100%;
  white-space: normal;
}
.dt-page button.sa-incident-filter[aria-pressed='true'] {
  border-color: currentColor;
  background: var(--dsw-alias-interactive-bg-hover);
  font-weight: 600;
}
.dt-page .sa-inbox .dt-actions { flex-wrap: wrap; }
.dt-page .sa-inbox li { padding-block: 8px; border-bottom: 1px solid var(--dsw-alias-border-l3); }
.dt-page .sa-inbox button { white-space: normal; height: auto; min-height: 28px; }
.dt-page button.dt-stat-btn { appearance: none; border: 0; border-radius: 6px; font-family: inherit; }
.dt-page button.dt-stat-btn[aria-pressed='true'] { background: var(--dsw-alias-interactive-bg-hover); box-shadow: inset 0 0 0 1px var(--dsw-alias-label-tertiary); }
.sa-watch-edit { color: var(--dsw-alias-label-secondary); font-size: 13px; font-weight: 400; text-decoration: underline; pointer-events: none; }
/* Le formulaire utilise sa propre classe pour rester visible dans le volet de session. */
.sa-fit-segmented .dt-choice-segment > .dt-segment[aria-checked="true"] {
  box-shadow: inset 0 0 0 1px var(--dsw-alias-label-primary);
}
.sa-fit-segmented .dt-choice-segment { display: flex; flex-wrap: wrap; max-width: 640px; overflow-x: visible; }
.sa-fit-segmented .dt-choice-segment > .dt-segment { flex: 1 1 auto; height: auto; min-height: 28px; padding: 4px 10px; white-space: normal; }
.dt-page .dt-form .dt-section-name { white-space: normal; overflow-wrap: anywhere; }
.dt-page .dt-form .dt-card[id$="-access"] { flex: 1 1 100%; min-width: 0; overflow-wrap: anywhere; gap: 8px; }
/* Garder toutes les commandes dans leur ligne, même avec une étiquette longue. */
.dt-page .dt-ticket-meta, .dt-page .dt-ticket-meta .dt-ticket-actions { flex-wrap: wrap; min-width: 0; max-width: 100%; white-space: normal; }
.dt-page .dt-ticket-meta { overflow: visible; }
.dt-page .dt-ticket-meta > .dt-chip { max-width: 100%; white-space: normal; overflow-wrap: anywhere; height: auto; }
.dt-page .dt-ticket-note details { overflow-wrap: anywhere; }
/* Plages horaires alignées sur les lignes et boutons DSH. */
.sa-hours-list { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
/* À 200 %, une fenêtre de 314 px ne laisse que 157 px CSS. Garder si possible
   160 px utiles pour la recherche et au moins 8 px pour les marges de la liste. */
.dt-page[data-scope='global'] { padding-inline: clamp(8px, 50% - 80px, clamp(24px, 4vw, 48px)); }
@container (min-width: 481px) and (max-width: 760px) {
  .dt-tabs-arena > [role='tablist'] > [role='tab'] { padding-inline: 5px; line-height: 16px; }
}
@container (max-width: 256px) {
  .dt-page[data-scope='global'] > * { overflow-wrap: anywhere; }
  .dt-page[data-scope='global'] .dt-page-title { font-size: 19px; line-height: 26px; }
  .dt-page[data-scope='global'] .dt-page-head :is(.dt-toolbar, .dt-toolbar > *, .dt-toolbar input) { min-width: 0; max-width: 100%; }
  .dt-page[data-scope='global'] :is(.dt-section-name, .dt-disclosure-title) { white-space: normal; }
  .dt-page[data-scope='global'] .dt-disclosure-row { flex-wrap: wrap; }
  .dt-page[data-scope='global'] .dt-tabs-arena > [role='tablist'] > [role='tab'] { min-width: 0; white-space: normal; height: auto; min-height: 28px; padding: 4px; }
  .dt-page[data-scope='global'] .dt-stats { grid-template-columns: minmax(0, 1fr); }
  .dt-page[data-scope='global'] :is(.dt-hours .dt-btn, .dt-ticket-meta > span) { max-width: 100%; height: auto; white-space: normal; padding-block: 4px; }
  .dt-page[data-scope='global'] :is(.dt-actions, .dt-ticket-actions, .dt-row-meta, .dt-subhead-actions) > button { height: auto; min-height: 28px; max-width: 100%; padding: 4px; white-space: normal; }
  .dt-page[data-scope='global'] .dt-status-line .dt-status-text { flex-shrink: 1; }
}
/* Le bouton de saisie mesure 20 px et reprend le focus DSH. */
.dt-btn.sa-orbit-trigger { display: inline-flex; align-items: center; justify-content: center; height: 20px; min-width: 20px; padding: 0 2px; margin: 0 2px; border: 0; border-radius: 6px; background: transparent; cursor: pointer; color: inherit; font: inherit; opacity: 1; }
.dt-btn.sa-orbit-trigger:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dt-btn.sa-orbit-trigger:active, .dt-btn.sa-orbit-trigger[aria-expanded='true'] { background: var(--dsw-alias-interactive-bg-active); }
/* Les commandes restent actives pendant le premier chargement. */
.dt-btn.sa-orbit-trigger.is-loading { opacity: 0.4; }
/* Le résumé reprend les couleurs et les proportions de DSH. */
/* Le résumé réutilise les couleurs et les proportions de DSH. */
.sa-dock-panel { display: flex; flex-direction: column; gap: 0; padding: 0; overflow: hidden; border: 0.5px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); border-radius: 16px; font-size: 12px; line-height: 18px; max-width: calc(100vw - 16px); box-sizing: border-box; }
.sa-dock-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 14px 10px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
.sa-dock-title { font-size: 13px; line-height: 20px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.sa-dock-metric { margin-left: auto; }
.sa-dock-bar { display: flex; gap: 2px; height: 2px; margin: 0; border-radius: 0; overflow: hidden; background: var(--dsw-alias-bg-module-platform); }
.sa-dock-bar > span { display: block; height: 100%; border-radius: 0; }
.sa-dock-bar > span[data-tone='ok'] { background: var(--dsw-alias-state-success-primary); }
.sa-dock-bar > span[data-tone='warn'] { background: var(--dsw-alias-border-l4); }
.sa-dock-bar > span[data-tone='err'] { background: var(--dsw-alias-state-error-primary); }
.sa-dock-rows { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0 6px 4px; max-height: min(320px, 52vh); overflow: auto; list-style: none; }
.sa-dock-row { display: flex; flex: none; flex-wrap: wrap; min-width: 0; align-items: flex-start; gap: 6px 8px; padding: 7px 8px; border-radius: 10px; }
.sa-dock-row:hover, .sa-dock-row:focus-within { background: var(--dsw-alias-interactive-bg-hover); }
.sa-dock-row > .dt-state-dot { margin-top: 5px; }
.sa-dock-body { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.sa-dock-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
/* Les détails multi-lignes complètent l’en-tête DisclosureRow de DSH. */
.sa-dock-official-row { flex-flow: column nowrap; align-items: stretch; gap: 2px; }
.sa-dock-disclosure [data-disclosure-header] { flex-wrap: wrap; }
.sa-dock-disclosure [data-disclosure-header] > :first-child { flex-basis: 100%; }
.sa-dock-target { overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; font-weight: 400; }
.sa-dock-official-row .sa-dock-content { display: block; width: 100%; }
.sa-dock-official-row .sa-dock-name { flex: 0 1 auto; }
.sa-dock-official-row .sa-dock-body { margin-left: 22px; max-width: calc(100% - 22px); flex: none; }
.sa-dock-session { flex: none; font-size: 11px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.sa-dock-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.sa-dock-sub { overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); }
/* Le fond opaque évite la superposition avec la conversation. */
.sa-dock-wake { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); }
.sa-dock-err { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-state-error-primary); }
.sa-dock-err[role='alert'] { white-space: normal; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary); border-inline-start: 3px solid var(--dsw-alias-state-error-primary); padding: 6px 12px; }
.sa-dock-actions { display: flex; flex-wrap: wrap; flex: 0 0 100%; gap: 2px; }
.sa-dock-empty { padding: 4px 14px 12px; color: var(--dsw-alias-label-tertiary); }
.sa-dock-foot { padding: 8px 14px 10px; border-top: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-label-secondary); }
`

    /** Injecter les styles avant d’ouvrir une fenêtre et remplacer une version périmée après rechargement. */
    function ensurePortedCss(force) {
      try {
        if (!force) {
          const existing = document.getElementById('dsh-zhuli-ported-css')
          if (existing && existing.dataset?.superagentVersion === CLIENT_VERSION) return
          if (existing?.parentNode) existing.parentNode.removeChild(existing)
        } else {
          const stale = document.getElementById('dsh-zhuli-ported-css')
          if (stale && stale.parentNode) stale.parentNode.removeChild(stale)
        }
        const style = document.createElement('style')
        style.id = 'dsh-zhuli-ported-css'
        if (style.dataset) style.dataset.superagentVersion = CLIENT_VERSION
        style.textContent = PORTED_CSS + DOCK_CSS
        document.head.appendChild(style)
      } catch {}
    }

    const ICON_PATHS = {
      'chevron-left': 'M10 4L6.70711 7.29289C6.31658 7.68342 6.31658 8.31658 6.70711 8.70711L10 12',
      'chevron-right': 'M6 12L9.29289 8.70711C9.68342 8.31658 9.68342 7.68342 9.29289 7.29289L6 4',
      'chevron-down': 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6',
      'chevron-up': 'M4 10L7.29289 6.70711C7.68342 6.31658 8.31658 6.31658 8.70711 6.70711L12 10',
      search: [
        'M6.58727 11.8586C9.55061 11.8586 11.9529 9.45637 11.9529 6.49304C11.9529 3.5297 9.55061 1.12744 6.58727 1.12744C3.62394 1.12744 1.22168 3.5297 1.22168 6.49304C1.22168 9.45637 3.62394 11.8586 6.58727 11.8586Z',
        'M10.2991 10.3933L14.7783 14.8725',
      ],
      question: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
      plus: ['M8 2V14', 'M2 8H14'],
      trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
      refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
      clock: [
        'M8 14C11.3137 14 14 11.3137 14 8C14 4.68629 11.3137 2 8 2C4.68629 2 2 4.68629 2 8C2 11.3137 4.68629 14 8 14Z',
        'M8 4.31V8.46L11 10.08',
      ],
      history: 'M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4h4M12 8v4l3 2',
      shield: 'M12 3l7 3v6c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z',
      decision: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 12.5l2.5 2.5 4.5-5',
      message: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-5 4V6a1 1 0 0 1 1-1z',
      inbox: 'M4 13l2.5-8h11l2.5 8M4 13v6h16v-6M4 13h5l1 2h4l1-2h5',
      hash: 'M10 4L8 20M16 4l-2 16M5 9h15M4 15h15',
      filter: 'M4 5h16l-6 7.5V18l-4 2v-7.5z',
      user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5',
      close: ['M2.5 2.5L13.5 13.5', 'M13.5 2.5L2.5 13.5'],
      settings: [
        'M8 9.75012C8.9665 9.75012 9.75 8.96662 9.75 8.00012C9.75 7.03362 8.9665 6.25012 8 6.25012C7.0335 6.25012 6.25 7.03362 6.25 8.00012C6.25 8.96662 7.0335 9.75012 8 9.75012Z',
        'M13.0107 7.79377C12.9505 7.89401 12.9205 7.94413 12.9205 7.99951C12.9205 8.0549 12.9505 8.10502 13.0106 8.20528L13.9849 9.83006C14.045 9.93029 14.0751 9.9804 14.0751 10.0358C14.0751 10.0911 14.045 10.1413 13.9849 10.2415L13.0037 11.8777C12.9468 11.9726 12.9184 12.0201 12.8725 12.0461C12.8267 12.072 12.7713 12.072 12.6607 12.072H10.6704C10.5598 12.072 10.5045 12.072 10.4586 12.098C10.4128 12.1239 10.3843 12.1714 10.3274 12.2662L9.33825 13.9142C9.28133 14.009 9.25287 14.0564 9.20703 14.0823C9.16118 14.1083 9.10588 14.1083 8.99529 14.1083H7.00486C6.89426 14.1083 6.83896 14.1083 6.79312 14.0823C6.74727 14.0564 6.71881 14.009 6.6619 13.9142L5.67273 12.2662C5.61581 12.1714 5.58735 12.1239 5.54151 12.098C5.49566 12.072 5.44036 12.072 5.32977 12.072H3.33945C3.2288 12.072 3.17347 12.072 3.12761 12.0461C3.08176 12.0201 3.0533 11.9726 2.9964 11.8777L2.0152 10.2415C1.9551 10.1413 1.92505 10.0911 1.92505 10.0358C1.92505 9.9804 1.9551 9.93029 2.0152 9.83006L2.98951 8.20528C3.04963 8.10502 3.07969 8.0549 3.07969 7.99951C3.07968 7.94413 3.04961 7.89401 2.98946 7.79377L2.01529 6.17011C1.95514 6.06987 1.92507 6.01975 1.92507 5.96437C1.92506 5.90899 1.95512 5.85886 2.01524 5.7586L2.9964 4.1224C3.0533 4.0275 3.08176 3.98005 3.12761 3.95408C3.17347 3.92811 3.2288 3.92811 3.33945 3.92811H5.32977C5.44036 3.92811 5.49566 3.92811 5.54151 3.90216C5.58735 3.87621 5.61581 3.82879 5.67273 3.73397L6.6619 2.08599C6.71881 1.99116 6.74727 1.94375 6.79312 1.9178C6.83896 1.89185 6.89426 1.89185 7.00486 1.89185H8.99529C9.10588 1.89185 9.16118 1.89185 9.20703 1.9178C9.25287 1.94375 9.28133 1.99116 9.33825 2.08599L10.3274 3.73397C10.3843 3.82879 10.4128 3.87621 10.4586 3.90216C10.5045 3.92811 10.5598 3.92811 10.6704 3.92811H12.6607C12.7713 3.92811 12.8267 3.92811 12.8725 3.95408C12.9184 3.98005 12.9468 4.0275 13.0037 4.1224L13.9849 5.7586C14.045 5.85886 14.0751 5.90899 14.0751 5.96437C14.0751 6.01975 14.045 6.06987 13.9849 6.17011L13.0107 7.79377Z',
      ],
      external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
      session: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3',
      stop: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5h5v5h-5z',
      pause: 'M9 6v12M15 6v12',
      play: 'M8 5l11 7-11 7z',
      copy: 'M9 9h10v11H9zM5 15V4h10',
      alert: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v5.5M12 16.5h.01',
      running: 'M12 3a9 9 0 1 0 9 9',
      blocked: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8',
      queue: 'M4 6h16M4 12h16M4 18h10',
    }

    const OFFICIAL_16 = new Set(['chevron-left', 'chevron-right', 'chevron-down', 'chevron-up', 'search', 'plus', 'clock', 'close', 'settings'])

    function Icon({ name, size = 16 }) {
      const control = name === 'pause' ? hostPause : name === 'play' ? hostPlay : null
      if (control) return h(control, { 'aria-hidden': 'true', size })
      const value = ICON_PATHS[name] || ICON_PATHS.question
      const paths = Array.isArray(value) ? value : [value]
      return h('svg', {
        width: size, height: size, viewBox: OFFICIAL_16.has(name) ? '0 0 16 16' : '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      }, paths.map((d, index) => h('path', { key: index, d })))
    }

    const cx = (...names) => names.filter(Boolean).join(' ')

    const HOST_BUTTON_VARIANTS = new Set(['primary', 'ghost', 'outline', 'toolbar'])

    function Btn({ variant = 'ghost', size = 'md', icon, children, className, ...rest }) {
      if (hostButton && HOST_BUTTON_VARIANTS.has(variant)) {
        // Ne pas écraser les styles fournis par le composant hôte.
        // Dans React, key identifie le composant et ne fait pas partie de ses propriétés.
        return h(hostButton, { type: 'button', ...rest, variant, size, icon, className,
          ...(variant === 'outline' ? { 'data-sa-outline': '' } : {}),
        }, displayExternal(children))
      }
      // Ne pas écraser les styles fournis par le composant hôte.
      return h('button', { type: 'button', ...rest, className: cx('dt-btn', 'dt-btn-' + variant, 'dt-btn-' + size, className) },
        icon !== undefined ? h('span', { className: 'dt-btn-icon' }, icon) : null,
        children)
    }

    const UpdateButton = hostButton || Btn

    function Tag({ tone = 'outline', title, className, children }) {
      if (hostTag) {
        const tag = h(hostTag, { tone, className: className || (tone === 'solid' ? undefined : 'sa-readable-tag') }, displayExternal(children))
        return title === undefined ? tag : h('span', { title }, tag)
      }
      return h('span', { className: cx('dt-tag', className), 'data-tone': tone, title }, children)
    }

/** Barre d’onglets de niveau page : cliquer l’onglet courant renvoie onChange une fois de plus (le rappel peut réinitialiser à la racine).
*  wrap (issue 155) : place la barre d’onglets dans .dt-tabs-arena (container-type: inline-size) ; lorsque le conteneur
*  mesure ≤ 480 px, les cinq onglets peuvent se répartir sur plusieurs lignes — la structure et les props du SegmentedTabs
*  natif sont inchangées ; la disposition étroite est assurée par les règles @container de PORTED_CSS. Le volet de session ne passe pas wrap. */
    function SegTabs({ items, value, onChange, label, hidden, wrap }) {
// hidden doit être traité avant la branche hôte : sur la vraie machine, si hostSegmentedTabs existe, on
// revient juste en dessous ; sans cela, hidden était passé à un composant hôte qui ignore cette prop, et les cinq onglets restaient rendus.
      if (hidden) return null
      // Le composant officiel gère le clic, les flèches/Home/End, le roving tab stop et le déplacement du focus ; ici on ne fait que transmettre les props contrôlées.
      if (hostSegmentedTabs) {
        const bar = h(hostSegmentedTabs, { items, value, onChange, label })
        return wrap ? h('div', { className: 'dt-tabs-arena' }, bar) : bar
      }
      const buttons = useRef({})
      const walk = (event) => {
        if (items.length === 0) return
        const values = items.map((item) => item.value)
        const index = values.indexOf(value)
        const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: values.length - 1 }[event.key]
        if (target === undefined) return
        event.preventDefault()
        const next = values[(target + values.length) % values.length]
        if (next !== value) {
          onChange(next)
          const nextButton = buttons.current[next]
          if (nextButton && typeof nextButton.focus === 'function') nextButton.focus()
        }
      }
      const tablist = h('div', {
        role: 'tablist', 'aria-label': label, className: 'dt-tabs', onKeyDown: walk,
        style: { gridTemplateColumns: 'repeat(' + items.length + ', minmax(0, 1fr))', ...(hidden ? { display: 'none' } : null) },
      }, items.map((item) => h('button', {
        key: item.value, id: item.id, type: 'button', role: 'tab',
        ref: (node) => { buttons.current[item.value] = node },
        'aria-selected': item.value === value,
        'aria-controls': item.panelId,
        tabIndex: item.value === value ? 0 : -1,
        className: 'dt-tab',
        onClick: () => onChange(item.value),
      }, item.label)))
      // Issue 155 : le repli local passe par la même arène que la primitive native —
      // l'aperçu statique (sans hôte) montre donc le même comportement étroit.
      return wrap ? h('div', { className: 'dt-tabs-arena' }, tablist) : tablist
    }

    function Input({ icon, className, ...rest }) {
      if (hostInput) {
        return h(hostInput, { ...rest, icon, className: cx('dt-input', className) })
      }
      return h('span', { className: 'dt-input' },
        icon !== undefined ? h('span', { className: 'dt-input-icon' }, icon) : null,
        h('input', { ...rest, className }))
    }

    function Toggle({ checked, onChange, label, id, disabled, title }) {
      if (hostSwitch) {
        const control = h(hostSwitch, { checked: !!checked, onChange, label, disabled, title })
        return id === undefined ? control : h('span', { id }, control)
      }
      return h('button', {
        id, type: 'button', role: 'switch', 'aria-checked': !!checked, 'aria-label': label, title,
        className: 'dt-switch', disabled, onClick: () => onChange(!checked),
      }, h('span', { className: 'dt-switch-thumb' }))
    }

    function StateDot({ state, size, className }) {
      if (hostStateDot) return h(hostStateDot, { state, size, className })
      if (state === 'ongoing') {
        return h('svg', { className: cx('dt-spinner', className), 'data-state': 'ongoing', width: size ?? 14, height: size ?? 14, viewBox: '0 0 24 24', 'aria-hidden': 'true' },
          h('g', null,
            h('circle', { cx: 12, cy: 12, r: 9.5 }),
            h('animateTransform', { attributeName: 'transform', type: 'rotate', from: '0 12 12', to: '360 12 12', dur: '1.6s', repeatCount: 'indefinite' })))
      }
      return h('span', { className: cx('dt-state-dot', className), 'data-state': state, 'aria-hidden': 'true' })
    }

    function Dot({ state, label }) {
      const dot = h(StateDot, { className: 'dt-dot', state })
      if (!label) return dot
      return h('span', { className: 'dt-dot-wrap', title: label, role: 'img', 'aria-label': label }, dot)
    }

    /** Présenter la mesure avant son explication, comme dans les statistiques de DSH. */
    function Stat({ value, unit, className, onClick, active }) {
      const cls = 'dt-stat' + (className ? ' ' + className : '') + (onClick ? ' dt-stat-btn' : '')
      const kids = [
        h('span', { className: 'dt-stat-value' }, String(value)),
        h('span', { className: 'dt-stat-unit' }, unit),
      ]
      return onClick
        ? h('button', { type: 'button', className: cls, 'aria-pressed': !!active, onClick }, kids[0], kids[1])
        : h('span', { className: cls }, kids[0], kids[1])
    }

    // Audit T26 W2 : la prop était transmise mais pas déstructurée ici — celui qui la passait croyait qu’elle s’afficherait, elle était avalée en silence.
    // Issue #97 : « hidden » masque la rubrique sans la démonter — la saisie locale
    // (brouillon, filtres du tableau de bord) survit aux changements de rubrique du
    // volet de session, même sans sessionStorage. Sans cette prop, rien ne change.
    // titleId/titleRef (issue 152) : donnent au titre de section une prise focusable par programme — après une
    function Section({ title, count, subtitle, hint, action, icon, hidden, id, titleId, titleRef, children }) {
      return h('section', { className: 'dt-section', style: hidden ? { display: 'none' } : undefined, 'aria-hidden': hidden ? 'true' : undefined },
        title
          ? h('h2', { className: 'dt-section-title', id: id ?? titleId, ref: titleRef, tabIndex: (titleRef || id !== undefined) ? -1 : undefined },
            icon ? h('span', { className: 'dt-section-icon' }, h(Icon, { name: icon, size: 14 })) : null,
            h('span', { className: 'dt-section-name' }, title),
            count !== undefined && count !== null ? h('span', { className: 'dt-count' }, String(count)) : null,
            subtitle ? h('span', { className: 'dt-section-sub' }, subtitle) : null,
            action ? h('span', { className: 'dt-subhead-actions', style: { marginLeft: 'auto' } }, action) : null)
          : null,
        hint ? h(Hint, null, hint) : null,
        children)
    }

    /** À la première ouverture, indiquer comment ajouter une surveillance. */
    function Onboarding({ onStart, sessionScope = false }) {
      const steps = [
        ['Indiquez le dépôt à suivre', 'GitHub : organisation/projet. GitLab : gitlab:groupe/projet.'],
        ['Choisissez l’intervalle entre les vérifications', 'Pour commencer, choisissez 300 secondes (5 minutes). L’intervalle par défaut de 60 secondes permet un suivi plus rapproché, mais un dépôt public risque d’atteindre la limite de requêtes.'],
        ['Cliquez sur « Ajouter à la session actuelle »', 'La session sera réveillée en cas d’activité sur ce dépôt.'],
      ]
      return h('div', { className: 'dt-card sa-onboarding' },
        h('div', { className: 'dt-card-head' },
          h('span', { className: 'dt-card-title' }, 'Suivre un dépôt depuis cette session en trois étapes')),
        h('ol', { className: 'dt-steps' },
          steps.map(([title, detail], index) => h('li', { key: title, className: 'dt-step' },
            h('span', { className: 'dt-step-num', 'aria-hidden': 'true' }, String(index + 1)),
            h('div', { className: 'dt-step-body' },
              h('span', { className: 'dt-step-title' }, title),
              h('span', { className: 'dt-step-detail' }, detail))))),
        h('div', { className: 'dt-actions' },
          h(Btn, { variant: 'primary', icon: h(Icon, { name: 'plus' }), onClick: onStart }, 'Ajouter mon premier suivi')),
        sessionScope
          ? h(Hint, null, 'Pour faire un essai, cochez « Observation seule » et augmentez l’intervalle. SuperAgent note les éléments qui auraient déclenché un réveil, sans réveiller la session.')
          : h(Hint, null, 'Pour faire un essai, cochez « Observation seule » dans l’onglet « Déclencheurs ». SuperAgent note les éléments qui auraient déclenché un réveil, sans réveiller la session.'))
    }

    /** Utiliser la ligne dépliable de DSH en conservant le résumé et les clés de chaque élément. */
    function CollapsibleList({ title, items }) {
      const [open, setOpen] = useState(false)
      const summaryOf = (item) => item && typeof item === 'object' && 'summary' in item ? item.summary : item
      const contentOf = (item) => item && typeof item === 'object' && 'content' in item ? item.content : item
      const rowProps = {
        title: title + ' (' + items.length + ')',
        open, onToggle: () => setOpen((current) => !current),
        icon: h(Icon, { name: 'question', size: 14 }),
        collapsedContent: h('span', { className: 'dt-hint' }, items[0] ? ' · ' + short(String(summaryOf(items[0])), 40) : ''),
      }
      return h(hostCollapsibleRow || DisclosureRow,
        hostCollapsibleRow ? { ...rowProps, expandable: true, expandOnRowClick: true } : rowProps,
        h('ul', { className: 'dt-plain-list' },
          items.map((item, index) => h('li', {
            key: item && typeof item === 'object' && item.key !== undefined ? item.key : index,
          }, contentOf(item)))))
    }

    /** Réserver aria-pressed aux commandes qui représentent un véritable choix. */
    function Pill({ active, className, onClick, children, ...rest }) {
      if (hostPill) {
        // Réserver aria-pressed aux commandes qui représentent un état.
        return h(hostPill, {
          ...rest, active, className, onClick,
          'aria-pressed': onClick && active !== undefined ? !!active : undefined,
        }, displayExternal(children))
      }
      if (!onClick) {
        return h('span', { className: cx('dt-pill', active && 'dt-pill-active', className) }, children)
      }
      return h('button', {
        type: 'button', ...rest, className: cx('dt-pill', active && 'dt-pill-active', className),
        'aria-pressed': active !== undefined ? !!active : undefined, onClick,
      }, children)
    }

    /** SegmentedControl : choix unique d'un formulaire — groupe radio nommé (issue 157).
     * Le SegmentedControl de l'hôte expose des onglets (role=tab) avec aria-controls vers un
     * panneau absent du document ; un contrôle qui sélectionne une valeur de formulaire doit
     * employer la primitive d'un choix unique. La délégation est donc supprimée : la
     * sémantique radio locale s'applique toujours, hôte fourni ou non. */
    function SegmentedControl({ id, options, value, onChange, label, disabled, 'aria-describedby': describedBy }) {
      // Comportement clavier aligné sur l’officiel : flèches / Home / End / saut des éléments disabled / roving tab stop.
      const buttons = useRef({})
      const enabled = options.filter((option) => !(disabled || option.disabled))
      const hasValue = options.some((option) => option.value === value)
      const walk = (event) => {
        const index = enabled.findIndex((option) => option.value === value)
        // Issue 145 : en plus des flèches horizontales, haut/bas naviguent comme
        // gauche/droite (sémantique radiogroup) — à 390 px le conteneur adaptable
        // empile les libellés, les deux axes doivent fonctionner.
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 }[event.key]
        let next
        if (step !== undefined) {
          if (enabled.length === 0) return
          const from = index < 0 ? 0 : index
          next = enabled[(from + step + enabled.length) % enabled.length]
        } else if (event.key === 'Home') {
          next = enabled[0]
        } else if (event.key === 'End') {
          next = enabled[enabled.length - 1]
        } else {
          return
        }
        if (!next) return
        event.preventDefault()
        if (next.value !== value) onChange(next.value)
        // Le focus suit la sélection : une fois l’ancien élément sélectionné passé à tabIndex=-1, les utilisateurs clavier tombaient hors du radiogroup.
        // Issue 145 : sans faire défiler la page — le transfert de focus entre options
        // ne doit pas emporter la vue (preventScroll ignoré par les navigateurs qui
        // ne le supportent pas).
        const node = buttons.current[next.value]
        if (node && typeof node.focus === 'function') {
          try { node.focus({ preventScroll: true }) } catch { node.focus() }
        }
      }
      // Revue boîte noire issue 157 (C1) : classe racine dédiée, hors de la liste masquée du
      // périmètre session (.dt-page[data-scope='session'] .dt-segmented { display:none }) —
      // avec la délégation hôte supprimée, cette classe masquait le contrôle dans le volet ;
      // mise en page reprise dans tous les sélecteurs de .dt-segmented (les deux périmètres).
      return h('div', {
        className: 'dt-choice-segment',
        id,
        role: 'radiogroup',
        'aria-label': label,
        'aria-describedby': describedBy,
        onKeyDown: walk,
        style: { gridTemplateColumns: 'repeat(' + options.length + ', minmax(0, 1fr))' },
      },
        options.map((option, index) => {
          const selected = option.value === value
          const unavailable = Boolean(disabled || option.disabled)
          return h('button', {
            key: option.value, type: 'button', role: 'radio',
            'aria-checked': selected,
            ref: (node) => { buttons.current[option.value] = node },
            tabIndex: selected ? 0 : (hasValue ? -1 : (index === 0 ? 0 : -1)),
            className: 'dt-segment', disabled: unavailable,
            onClick: () => { if (!unavailable) onChange(option.value) },
          }, option.label)
        }))
    }

    /** Adapter la ligne dépliable au contenu local sans changer la navigation DSH. */
    function DisclosureRow({ icon, title, open, onToggle, collapsedContent, bodyId, busy = false, disabled = false, children }) {
      const content = Array.isArray(children) && children.length === 1 ? children[0] : children
      const unavailable = Boolean(busy || disabled)
      return h('div', { className: 'dt-disclosure', 'data-open': open ? 'true' : undefined },
        h('div', {
          className: 'dt-disclosure-row', role: 'button', tabIndex: unavailable ? -1 : 0, 'aria-expanded': !!open,
          'aria-controls': bodyId,
          'aria-disabled': unavailable,
          'aria-busy': busy ? 'true' : undefined,
          'aria-label': busy && typeof title === 'string' ? title + ' (enregistrement en cours : impossible de déplier ou de replier la section)' : undefined,
          onClick: () => { if (!unavailable) onToggle() },
          onKeyDown: (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            if (unavailable || event.repeat) return
            onToggle()
          },
        },
          h('span', { className: 'dt-disclosure-lead' },
            h('span', { className: 'dt-disclosure-icon' }, icon),
            h('span', { className: 'dt-disclosure-chevron' }, h(Icon, { name: open ? 'chevron-up' : 'chevron-down' }))),
          h('span', { className: 'dt-disclosure-title' }, title),
          !open ? collapsedContent : null),
        open
          ? bodyId
            ? content && typeof content === 'object' && !Array.isArray(content)
              ? { ...content, props: { ...(content.props || {}), id: bodyId } }
              : h('div', { id: bodyId }, content)
            : children
          : null)
    }

    let fallbackTipSerial = 0
    /** Conserver un libellé accessible si l’infobulle de l’hôte est indisponible. */
    function FallbackInfoTip({ text, icon = 'question', warn, below = false }) {
      const [open, setOpen] = useState(false)
      const tipIdRef = useRef(null)
      if (!tipIdRef.current) {
        fallbackTipSerial += 1
        tipIdRef.current = 'dt-info-tip-' + fallbackTipSerial
      }
      const tipId = tipIdRef.current
      return h('span', { style: { position: 'relative', display: 'inline-flex' } },
        h('button', {
          type: 'button', className: cx('dt-info', warn && 'dt-info-warn'),
          'aria-label': text, 'aria-expanded': open,
          'aria-describedby': open ? tipId : undefined,
          onClick: () => setOpen(!open), onBlur: () => setOpen(false),
          onKeyDown: (event) => {
            if (event.key !== 'Escape' || !open) return
            event.preventDefault()
            setOpen(false)
          },
        }, h(Icon, { name: icon, size: 14 })),
        open ? h('span', {
          id: tipId, className: 'dt-tooltip', role: 'tooltip',
          style: { position: 'absolute', visibility: 'visible',
            ...(below ? { top: '130%', right: 0 } : { bottom: '130%', left: 0 }) },
        }, text) : null)
    }

    function InfoTip(props) {
      return hostTooltip ? h(hostTooltip, props) : h(FallbackInfoTip, props)
    }

    const Hint = ({ children }) => h('p', { className: 'dt-hint' }, children)

    const AUTHOR_LIST_PLACEHOLDER = localizedDefinition(() => ('Identifiants séparés par des virgules. Laissez vide pour tous les auteurs.'))
    const PRIORITY_LABEL = localizedDefinition(() => ('Éléments à traiter en priorité si la limite par réveil est atteinte'))
    const REPOSITORY_FAMILIES = {
      issues: 'Tickets', comments: 'Commentaires', reviews: 'Demandes de fusion et revues',
      git: 'Commits, branches et tags', ci: 'Pipelines et tâches', releases: 'Versions et déploiements',
      activity: 'Autres activités du dépôt',
    }
    const REPOSITORY_FILTERS = [
      ['branches', 'Branches', 'main, version/*'], ['paths', 'Chemins', 'src/*, docs/*'],
      ['actors', 'Auteurs', 'alice, marc'], ['excludeActors', 'Auteurs exclus', 'robot-ci'],
      ['labels', 'Étiquettes', 'bug, urgent'], ['excludeLabels', 'Étiquettes exclues', 'doublon'],
      ['actions', 'Actions', 'failed, recovered', 'Échec et retour au vert.'],
      ['types', 'Ressources', 'pipeline, job, issue', 'Pipeline, tâche et ticket.'],
      ['statuses', 'États', 'failed, success', 'Échec et réussite.'],
      ['tags', 'Tags', 'v1.*'], ['assignees', 'Responsables', 'alice, marc'], ['mentions', 'Mentions', 'alice, marc'],
      ['trustedBots', 'Robots autorisés', 'build[bot], robot-ci', 'Noms exacts acceptés quand les autres robots sont exclus.'],
      ['priorities', 'Priorités', 'P0, P1', 'Accepte aussi les étiquettes de la forme priorité::P1.'],
      ['jobNames', 'Noms de tâches', 'tests*, compilation', 'Limite la sélection aux tâches de CI.'],
      ['stages', 'Étapes de CI', 'test, deploy', 'Selon les étapes fournies par GitLab.'],
      ['pushKinds', 'Types d’envoi Git'],
    ]
    const repositoryPreset = (preset) => ({
      preset, delivery: 'observe', bots: true, drafts: true,
      families: ({ 'ci-incidents': ['ci'], conversations: ['issues', 'comments'], reviews: ['reviews'], deliveries: ['releases'] })[preset] || Object.keys(REPOSITORY_FAMILIES),
      ...(preset === 'ci-incidents' ? { branches: ['main'], actions: ['failed', 'recovered'], types: ['pipeline'] } : {}),
    })
    // Les listes enregistrées restent des tableaux. Dans le champ de texte,
    // protéger les virgules internes et doubler chaque guillemet littéral.
    const repositoryListText = list => list.map(item => item.includes('"') || item.includes(',')
      ? '"' + item.replaceAll('"', '""') + '"' : item).join(', ')
    function parseRepositoryList(value) {
      if (Array.isArray(value)) return value
      const input = String(value || '')
      const items = []
      let i = 0
      while (i < input.length) {
        while (i < input.length && /[\s,]/.test(input[i])) i++
        if (i === input.length) break
        if (input[i] !== '"') {
          const start = i
          while (i < input.length && input[i] !== ',') i++
          items.push(input.slice(start, i).trim())
          continue
        }
        let part = ''
        i++
        for (;;) {
          const end = input.indexOf('"', i)
          if (end === -1) return null
          part += input.slice(i, end)
          i = end + 1
          if (input[i] !== '"') break
          part += '"'
          i++
        }
        while (i < input.length && /\s/.test(input[i])) i++
        if (!part.trim() || i < input.length && input[i] !== ',') return null
        items.push(part.trim())
      }
      return items
    }
    const repositoryList = value => parseRepositoryList(value) ?? [String(value)]
    const invalidRepositoryFilter = rule => REPOSITORY_FILTERS.find(([key]) => !parseRepositoryList(rule[key]))
    function listError(key) {
      const example = key === 'branches' ? 'release/lot,1' : key === 'paths' ? 'docs/lot,1' : 'urgent, projet'
      return 'Vérifiez les guillemets. Exemple pour une seule valeur · "' + example + '".'
    }
    function correctList(label, disabled, onClick) {
      return h('button', { type: 'button', className: 'dt-textlink sa-correct-list', disabled: !!disabled, onClick }, label)
    }
    const repositoryPayload = rule => {
      const payload = { ...rule }
      if (rule.delivery !== 'digest') delete payload.digestAt
      if (!['inbox', 'notify'].includes(rule.delivery)) delete payload.delaySec
      else if (rule.delaySec !== undefined) payload.delaySec = /^\d+$/.test(String(rule.delaySec || 0)) ? Number(rule.delaySec || 0) : -1
      for (const [key] of REPOSITORY_FILTERS) {
        payload[key] = repositoryList(rule[key])
        if (!payload[key].length && ['trustedBots', 'priorities', 'jobNames', 'stages', 'pushKinds'].includes(key)) delete payload[key]
      }
      return payload
    }
    // Comparer la saisie et la relecture indépendamment de l’ordre des clés JSON.
    // Le serveur supprime les doublons dans les listes et applique les valeurs par défaut.
    const sameRepositoryRule = (expected, saved) => {
      const signature = source => {
        const rule = repositoryPayload(source)
        const list = values => [...new Set(repositoryList(values).map(v => v.trim()))].sort()
        return JSON.stringify([rule.preset, rule.delivery, rule.bots !== false, rule.drafts !== false,
          rule.timeZone || '', rule.delivery === 'digest' ? rule.digestAt ?? '09:00' : '', rule.delaySec || 0,
          list(rule.families), ...REPOSITORY_FILTERS.map(([key]) => list(rule[key]))])
      }
      return signature(expected) === signature(saved)
    }
    const CREATE_WATCHER_VALUES = {
      repositoryRule: repositoryPreset('all'),
      repo: '', watchKind: 'issue', audit: false, adversarialAudit: false, auditMode: 'subagent',
      intervalSec: '60', labels: '', ignoreLabels: '', assignee: '',
      activeHours: '', goal: '', ackLabel: '', onlyAssigned: false, onlyNewComments: false, allowAuthors: '',
      observe: false, isolated: false, workdir: '', batchLimit: '', maxWakesPerHour: '',
      sessionMaxWakes: '', isolateKeepDays: '', maxIsolated: '',
      priorityReopened: true, priorityComments: true, priorityLabels: true,
      priorityUnassigned: false, priorityStale: false,
    }
    const watcherNumberText = (value) => value === undefined || value === null || value === '' ? '' : String(value)
    const numberOrUndefined = (value) => {
      if (value === undefined || value === null || String(value).trim() === '') return undefined
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : undefined
    }
    // Référence issue #11.
    const ACK_LABEL_FALLBACK = { github: 'SuperAgent:traité', gitlab: 'SuperAgent:traité', gitee: 'SuperAgent-traite' }
    const ackLabelFallback = (watcher, defaults) => {
      const repo = String(watcher?.repo || '').trim()
      const prefix = repo.match(/^(github|gitlab|gitee)\s*[:\uff1a]|^https?:\/\/(?:[a-z0-9.-]+\.)?(github|gitlab|gitee)\.com\//i)
      const inferred = (prefix?.[1] || prefix?.[2] || 'github').toLowerCase()
      const provider = Object.hasOwn(ACK_LABEL_FALLBACK, watcher?.provider) ? watcher.provider : inferred
      const fromState = defaults && typeof defaults[provider] === 'string' ? defaults[provider].trim() : ''
      return fromState || ACK_LABEL_FALLBACK[provider]
    }
    const watcherValuesFrom = (watcher, ackDefaults) => ({
      repo: watcher.repo || '',
      watchKind: watcher.kind === 'repository' ? 'repository' : watcher.kind === 'pr' ? 'pr' : 'issue',
      ...(watcher.kind === 'repository' ? { repositoryRule: watcher.repositoryRule || repositoryPreset('all') } : {}),
      audit: watcher.audit === true,
      adversarialAudit: watcher.adversarialAudit === true,
      auditMode: watcher.auditMode === 'inline' ? 'inline' : 'subagent',
      intervalSec: watcherNumberText(watcher.intervalSec ?? 60),
      labels: (watcher.filters && Array.isArray(watcher.filters.labels) ? watcher.filters.labels : []).join(','),
      ignoreLabels: (watcher.filters && Array.isArray(watcher.filters.ignoreLabels) ? watcher.filters.ignoreLabels : []).join(','),
      assignee: (watcher.filters && watcher.filters.assignee) || '',
      activeHours: watcher.activeHours || '',
      goal: watcher.note || (typeof watcher.goal === 'string' ? watcher.goal : (watcher.goal && watcher.goal.objective) || ''),
      ackLabel: watcher.ackLabel || ackLabelFallback(watcher, ackDefaults),
      onlyAssigned: !!(watcher.filters && watcher.filters.onlyAssigned),
      onlyNewComments: !!(watcher.filters && watcher.filters.onlyNewComments),
      allowAuthors: (watcher.filters && Array.isArray(watcher.filters.allowAuthors) ? watcher.filters.allowAuthors : []).join(', '),
      observe: !!watcher.observe,
      isolated: !!watcher.isolated,
      workdir: watcher.workdir || '',
      batchLimit: watcherNumberText(watcher.batchLimit),
      maxWakesPerHour: watcherNumberText(watcher.maxWakesPerHour),
      sessionMaxWakes: watcherNumberText(watcher.sessionMaxWakes),
      isolateKeepDays: watcherNumberText(watcher.isolateKeepDays),
      maxIsolated: watcherNumberText(watcher.maxIsolated),
      priorityReopened: (watcher.priority && watcher.priority.reopened) !== false,
      priorityComments: (watcher.priority && watcher.priority.comments) !== false,
      priorityLabels: (watcher.priority && watcher.priority.labels) !== false,
      priorityUnassigned: Boolean(watcher.priority && watcher.priority.unassigned) === true,
      priorityStale: Boolean(watcher.priority && watcher.priority.stale) === true,
    })
    const watcherSameValue = (left, right) => left && right && typeof left === 'object' && typeof right === 'object'
      ? JSON.stringify(repositoryPayload(left)) === JSON.stringify(repositoryPayload(right))
      : String(left ?? '') === String(right ?? '')
    const watcherDirty = (value, snapshot) => Object.keys(snapshot || {}).some((key) => !watcherSameValue(value && value[key], snapshot[key]))

    // L’ordre label/hint/note/control n’est déclaré qu’une seule fois ici ; les deux points d’appel ne fournissent que les valeurs et les callbacks.
    // Issue #97 : rubriques du sélecteur compact du volet de session — la vue d'ensemble
    // (suivis) puis les cinq vues modulaires annoncées par la documentation. Les valeurs
    // « modular:<rubrique » sont portées par l'état tab existant (aucun état racine de plus).
    const SESSION_SECTIONS = localizedDefinition(() => ([
      ['overview', 'Vue d’ensemble'],
      ['modular:records', 'Tickets'],
      ['modular:execution', 'Exécution'],
      ['modular:health', 'Santé'],
      ['modular:outbox', 'Boîte d’envoi'],
      ['modular:draft', 'Brouillon'],
    ]))
    const WATCHER_FIELD_SCHEMA = localizedDefinition(() => ([
      { key: 'repo', label: 'Dépôt', kind: 'text', modes: ['create'], required: true, placeholder: 'Adresse du dépôt' },
      // Surveillance des réponses PR (task 6) : le type suit le dépôt, donc pas « advanced » ; les trois derniers champs n’apparaissent que pour le type PR.
      { key: 'watchKind', label: 'Type de suivi', kind: 'segmented', options: [
        { value: 'issue', label: 'Tickets et demandes de fusion reçus' },
        { value: 'pr', label: 'Mes demandes de fusion' },
      ] },
      { key: 'audit', label: 'Audit', kind: 'switch', when: (value) => value.watchKind === 'pr', hint: 'Relire les modifications avant de les soumettre.' },
      { key: 'adversarialAudit', label: 'Audit contradictoire', kind: 'switch', when: (value) => value.watchKind === 'pr', hint: 'Chercher les défauts en partant du principe que le code contient un bug.' },
      { key: 'auditMode', label: 'Mode d’exécution', kind: 'segmented', when: (value) => value.watchKind === 'pr', options: [
        { value: 'inline', label: 'Session actuelle' },
        { value: 'subagent', label: 'Sous-agent' },
      ], disabledWhen: (value) => !value.audit && !value.adversarialAudit },
      { key: 'intervalSec', label: 'Intervalle (secondes)', kind: 'number', min: 30, max: 3600, required: true, hint: 'Délai entre deux vérifications du dépôt : 30 secondes minimum.' },
      { key: 'labels', label: 'Étiquettes à inclure', kind: 'text', placeholder: 'Séparez les étiquettes par des virgules. Laissez vide pour tout inclure.' },
      { key: 'ignoreLabels', label: 'Étiquettes à exclure', kind: 'text', placeholder: 'Séparez les étiquettes par des virgules. Laissez vide pour ne rien exclure.', hint: 'Les éléments portant au moins une de ces étiquettes sont ignorés, même s’ils portent aussi une étiquette à inclure.' },
      { key: 'allowAuthors', label: 'Limiter le suivi à ces auteurs', kind: 'text', placeholder: AUTHOR_LIST_PLACEHOLDER(), hint: 'Les tickets et les demandes de fusion des autres auteurs ne réveillent pas la session. Vous pouvez aussi indiquer des identifiants Gitee.' },
      { key: 'activeHours', label: 'Plages horaires', kind: 'hours', hint: 'Vous pouvez ajouter plusieurs plages. En dehors de ces horaires, les éléments sont mis en attente sans réveiller la session.' },
      { key: 'goal', label: 'Objectif ou règles', kind: 'text', placeholder: 'Facultatif. Ce texte sera joint au message de réveil.' },
      { key: 'ackLabel', label: 'Étiquette des éléments traités', kind: 'text',
        placeholder: (defaults, value) => ackLabelFallback({ repo: value.repo, provider: defaults.provider }, defaults.ackLabels),
        hint: 'watch_ack applique cette étiquette aux tickets traités. Pour le suivi des commentaires d’une PR ou d’une MR, utilisez watch_pr_ack.' },
      { key: 'onlyAssigned', label: 'Éléments attribués uniquement', kind: 'switch', hint: 'Ne traiter que les éléments déjà attribués à quelqu’un.' },
      { key: 'onlyNewComments', label: 'Nouveaux commentaires uniquement', kind: 'switch', when: (value) => value.watchKind !== 'pr', hint: 'Seuls les nouveaux commentaires de discussion ou de revue de demande de fusion réveillent la session. Les envois de commits et les changements d’étiquette ne la réveillent pas. L’option « Priorité aux commentaires » change l’ordre sans filtrer les éléments.' },
      { key: 'assignee', label: 'Limiter aux éléments attribués à', kind: 'text', when: (value) => !!value.onlyAssigned, placeholder: 'Identifiant sur la forge. Laissez vide pour inclure tous les éléments attribués.' },
      { key: 'observe', label: 'Observation seule', kind: 'switch', hint: 'Enregistre les éléments qui auraient déclenché un réveil, sans réveiller la session.' },
      { key: 'isolated', label: 'Exécution isolée', kind: 'switch', when: (value) => value.watchKind !== 'pr', hint: ISOLATED_HINT() },
      { key: 'batchLimit', label: 'Nombre maximal d’éléments par réveil', kind: 'number', advanced: true, min: 1, max: 20, placeholder: (defaults) => String(defaults.batchLimit ?? 5) + ' (1–20)' },
      { key: 'maxWakesPerHour', label: 'Réveils par heure pour ce suivi (maximum)', kind: 'number', advanced: true, min: 1, max: 60, placeholder: (defaults) => String(defaults.maxWakesPerHour ?? 6) + ' (1–60)' },
      { key: 'sessionMaxWakes', label: 'Réveils par heure pour cette session (maximum)', kind: 'number', advanced: true, min: 1, max: 60, placeholder: (defaults) => String(defaults.sessionMaxWakes ?? 12) + ' (1–60)', hint: 'Cette limite couvre tous les suivis de la session. Si vous suivez 5 dépôts, les réveils de chaque suivi s’additionnent.' },
      { key: 'priority', label: PRIORITY_LABEL(), kind: 'priority', advanced: true, hint: 'Si toutes les priorités sont désactivées, les éléments les plus récemment mis à jour passent en premier.' },
      { key: 'workdir', label: 'Répertoire de travail isolé', kind: 'text', advanced: true, when: (value) => value.watchKind !== 'pr' && !!value.isolated, placeholder: 'Chemin absolu. Laissez vide pour utiliser le répertoire de travail actuel.' },
      { key: 'isolateKeepDays', label: 'Conservation des espaces isolés (jours)', kind: 'number', advanced: true, when: (value) => value.watchKind !== 'pr' && !!value.isolated, min: 1, max: 30, placeholder: (defaults) => String(defaults.isolateKeepDays ?? 3) + ' (1–30)', hint: 'Avant chaque réveil, les espaces de travail temporaires plus anciens que ce délai sont supprimés. Laissez vide pour utiliser le délai par défaut.' },
      { key: 'maxIsolated', label: 'Nombre maximal d’espaces isolés à conserver', kind: 'number', advanced: true, when: (value) => value.watchKind !== 'pr' && !!value.isolated, min: 1, max: 50, placeholder: '5 (1–50)', hint: 'Cette limite complète le délai de conservation. Si elle est dépassée, les espaces les plus anciens sont supprimés, sauf celui en cours d’utilisation.' },
    ]))

    /** DOM du Field de superagent : le label et l’InfoTip sont des nœuds frères, le contrôle reçoit le même identifiant unique.
     * issue 156 : `help` est la consigne de saisie permanente — rendue sous le contrôle avec le
     * jeton de texte normal, et le contrôle y est relié par aria-describedby. Le placeholder seul
     * disparaît dès la saisie et son contraste mesuré (1,26:1 en clair) le rendait illisible. */
    let watcherFieldSerial = 0
    function Field({ id, label, hint, note, help, error, children }) {
      const generated = useRef(null)
      if (!generated.current) {
        watcherFieldSerial += 1
        generated.current = id || ('dt-watcher-field-' + watcherFieldSerial)
      }
      const fieldId = id || generated.current
      const helpId = help ? fieldId + '-help' : undefined
      const child = Array.isArray(children) ? children[0] : children
      const bare = child && typeof child === 'object'
        ? { ...child, props: { ...(child.props || {}), id: (child.props && child.props.id) || fieldId } }
        : child
      const errorId = error ? fieldId + '-error' : undefined
      const control = bare && (helpId || errorId)
        ? { ...bare, props: {
          ...bare.props,
          ...(errorId ? { 'aria-invalid': true } : {}),
          'aria-describedby': [errorId, bare.props['aria-describedby'] || helpId].filter(Boolean).join(' '),
        } }
        : bare
      return h('div', { className: 'dt-field' },
        h('span', { className: 'dt-field-head' },
          h('label', { htmlFor: fieldId }, label),
          hint ? h(InfoTip, { text: hint }) : null),
        control,
        errorId ? h('p', { className: 'dt-error', id: errorId, role: 'alert' }, error) : null,
        helpId ? h('small', { className: 'dt-field-help', id: helpId }, help) : null,
        note ? h('small', null, note) : null)
    }

    /** Conserver le regroupement des champs du formulaire hôte. */
    function Fields({ disabled, children }) {
      return h('fieldset', { className: 'dt-fieldset', disabled: !!disabled }, children)
    }

    /** Rassembler les actions du formulaire dans la barre d’enregistrement de DSH. */
    function SaveBar({ dirty, busy, error, disabled, saveDisabled, onDiscard, onSave, saveLabel = 'Enregistrer', discardLabel = 'Abandonner', status, busyLabel = 'Enregistrement…', recovery }) {
      if (!dirty && !busy && !error) return null
      return h('div', { className: 'dt-savebar' },
        error
          ? h('p', { className: 'dt-error', role: 'alert' }, error)
          : h('p', { className: 'dt-hint', 'aria-live': 'polite' }, status || (busy ? busyLabel : 'Modifications non enregistrées')),
        h(Btn, { size: 'sm', variant: 'ghost', 'aria-label': discardLabel, disabled: !dirty || !!busy || !!disabled, onClick: onDiscard }, discardLabel),
        recovery || h(Btn, { size: 'sm', variant: 'primary', type: 'submit', 'aria-label': busy ? busyLabel : saveLabel, disabled: !dirty || !!busy || !!disabled || !!saveDisabled, onClick: onSave }, busy ? busyLabel : saveLabel))
    }

    /** Restituer le focus après la disparition de la barre uniquement si celle-ci le détenait encore. */
    function restoreSaveBarFocus({ form, saveBar, opener, wasFocused = false, shouldRestore, created }) {
      if (typeof document === 'undefined') return
      const active = document.activeElement
      const inSaveBar = (node) => Boolean(node && saveBar && typeof saveBar.contains === 'function' && saveBar.contains(node))
      const lost = (node) => !node || node === document.body || node.isConnected === false
      if (!inSaveBar(active) && !wasFocused) return
      const restore = (waitForRender) => {
        const current = document.activeElement
        if (!inSaveBar(current) && !lost(current)) return
        if (typeof shouldRestore === 'function' && !shouldRestore()) return
        const target = opener && opener.isConnected !== false
          ? opener
          : form && form.isConnected !== false && typeof form.querySelector === 'function'
            ? form.querySelector('input:not(:disabled), textarea:not(:disabled), select:not(:disabled)')
            : null
        // WebKit peut exécuter le minuteur avant que React réactive les champs.
        // Observer ce seul formulaire et contrôler à nouveau le focus au rendu.
        const Observer = document.defaultView?.MutationObserver
        if (!target && created && waitForRender && Observer && form?.isConnected && form.querySelector('fieldset:disabled')) {
          const observer = new Observer(() => {
            if (form.isConnected && form.querySelector('fieldset:disabled')) return
            observer.disconnect()
            clearTimeout(expire)
            restore(false)
          })
          const expire = setTimeout(() => observer.disconnect(), 1000)
          observer.observe(form, { attributes: true, subtree: true, attributeFilter: ['disabled'] })
          return
        }
        if (!target || target.isConnected === false || typeof target.focus !== 'function') return
        try { target.focus({ preventScroll: true }) } catch { try { target.focus() } catch {} }
        // La confirmation DSH occupe le haut du panneau. Garder la session choisie lisible.
        if (created && document.activeElement === target) {
          target.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' })
        }
      }
      setTimeout(() => restore(true), 0)
    }

    /** Aligner chaque plage horaire sur le composant DSH et autoriser plusieurs segments. */
    function HoursField({ value, onChange, id, disabled }) {
      const text = String(value || '')
      const rows = (text ? text.split(/[,;]/) : ['']).map((segment) => {
        const match = segment.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/)
        return {
          start: match ? String(match[1]).padStart(2, '0') + ':' + match[2] : '',
          end: match ? String(match[3]).padStart(2, '0') + ':' + match[4] : '',
        }
      })
      const multiple = rows.length > 1
      const serialize = (list) => list
        .map((row) => row.start && row.end ? row.start + '-' + row.end : '')
        .filter(Boolean).join(',')
      const write = (index, nextStart, nextEnd) => {
        const next = rows.map((row) => ({ ...row }))
        next[index] = { start: nextStart, end: nextEnd }
        onChange(serialize(next))
      }
      const addButton = h('button', {
        type: 'button', className: 'dt-btn dt-btn-sm dt-btn-ghost', disabled,
        'aria-label': 'Ajouter une plage horaire',
        onClick: () => onChange([serialize(rows), '09:00-10:00'].filter(Boolean).join(',')),
      }, 'Ajouter une plage horaire')
      const renderRow = (row, index) => {
        const startId = index === 0 ? id : id ? id + '-' + (index + 1) + '-start' : undefined
        const endId = index === 0 ? (id ? id + '-end' : undefined) : id ? id + '-' + (index + 1) + '-end' : undefined
        const label = multiple ? 'Plage horaire ' + (index + 1) + ' — ' : ''
        const overnight = Boolean(row.start && row.end && row.end <= row.start)
        return [
          h('input', {
            id: startId, type: 'time', className: 'dt-time', value: row.start,
            'aria-label': label + 'Heure de début', disabled,
            onChange: (event) => write(index, event.target.value, row.end || '23:00'),
          }),
          h('span', { className: 'dt-hours-sep' }, '→'),
          h('input', {
            id: endId, type: 'time', className: 'dt-time', value: row.end,
            'aria-label': label + 'Heure de fin', disabled,
            onChange: (event) => write(index, row.start || '09:00', event.target.value),
          }),
          multiple
            ? h('button', {
              type: 'button', className: 'dt-btn dt-btn-sm dt-btn-ghost', disabled,
              'aria-label': 'Supprimer la plage horaire ' + (index + 1) + ' de la liste',
              onClick: () => onChange(serialize(rows.filter((_, rowIndex) => rowIndex !== index))),
            }, 'Supprimer')
            : value
              ? h('button', {
                type: 'button', className: 'dt-btn dt-btn-sm dt-btn-ghost', disabled,
                onClick: () => onChange(''),
              }, 'Toute la journée')
              : h('span', { className: 'dt-hours-hint' }, 'Laissez vide pour couvrir toute la journée.'),
          overnight ? h('span', { className: 'dt-hours-hint' }, 'Fin le lendemain') : null,
        ]
      }
      if (!multiple) return h('div', { className: 'dt-hours' }, ...renderRow(rows[0], 0), addButton)
      return h('div', { className: 'sa-hours-list' },
        rows.map((row, index) => h('div', { className: 'dt-hours', key: index }, ...renderRow(row, index))),
        addButton)
    }

    function WatcherSwitch({ spec, value, onChange, disabled, id }) {
      return h('div', { className: 'dt-switch-row' },
        h('div', { className: 'dt-field-head' }, h('span', null, spec.label), spec.hint ? h(InfoTip, { text: spec.hint }) : null),
        h(Toggle, { id, checked: !!value, onChange, label: spec.label, disabled }),
        // La sémantique de recyclage de l’isolation était une note visible : la migration vers SwitchRow ne doit pas l’enfermer dans une info-bulle.
        // issue 158 : élément dédié — dans les formulaires étroits il prend sa propre ligne (CSS container query).
        spec.key === 'isolated' ? h('span', { className: 'dt-hint dt-switch-help' }, spec.hint) : null)
    }

    function WatcherPriority({ value, onChange, disabled, idPrefix }) {
      const items = [
        ['priorityReopened', 'Priorité aux éléments rouverts', 'Placer les éléments rouverts en tête.'],
        ['priorityComments', 'Priorité aux commentaires', 'Faire passer en premier les éléments en attente d’une réponse, sans exclure les autres mises à jour.'],
        ['priorityLabels', 'Priorité aux éléments étiquetés', 'Faire passer en premier les éléments qui portent une étiquette.'],
        ['priorityUnassigned', 'Priorité aux éléments non attribués', 'Faire passer en premier les éléments que personne n’a pris en charge. Ce choix est facultatif et désactivé par défaut.'],
        ['priorityStale', 'Priorité aux éléments en attente', 'Faire passer en premier les éléments en attente depuis au moins 30 jours. Option désactivée par défaut, sans effet au-delà de l’affichage.'],
      ]
      return h('div', { className: 'dt-actions' },
        h('div', { className: 'dt-field-head' }, h('span', null, PRIORITY_LABEL()),
          h(InfoTip, { text: 'Si toutes les priorités sont désactivées, les éléments les plus récemment mis à jour passent en premier.' })),
        h('div', { className: 'dt-actions' }, items.map(([key, label, hint]) => h('div', { className: 'dt-switch-row', key },
          h('div', { className: 'dt-field-head' }, h('span', null, hint)),
          h(Toggle, { id: idPrefix + '-' + key, checked: key === 'priorityUnassigned' || key === 'priorityStale' ? value[key] === true : value[key] !== false,
            onChange: (next) => onChange(key, next), label, disabled })))))
    }

    const repositoryExample = family => {
      const [type, action, status, branch] = {
        ci: ['pipeline', 'failed', 'failed', 'main'], issues: ['issue', 'created', 'open'],
        comments: ['comment', 'created'], reviews: ['review', 'submitted'],
        git: ['branch', 'created', '', 'main'], releases: ['release', 'published'],
        activity: ['activity', 'updated'],
      }[family]
      return { family, type, action, status: status || '', branch: branch || '' }
    }
    const repositoryActions = {
      unapproved: 'retrait d’approbation', unapproval: 'retrait d’approbation', conflict: 'conflit de fusion',
      unavailable: 'indisponibilité', available: 'retour', answered: 'réponse retenue', unanswered: 'réponse retirée',
      dismissed: 'révocation', confirmed: 'confirmation', added: 'ajout', removed: 'retrait', rejected: 'refus', inactive: 'désactivation',
      failed: 'échec', recovered: 'retour au vert', success: 'réussite', created: 'création',
      updated: 'modification', edited: 'modification', submitted: 'envoi', published: 'publication',
      canceled: 'annulation', running: 'en cours', manual: 'intervention manuelle', resolved: 'résolution',
      approved: 'approbation', approval: 'approbation', withdrawn: 'retrait d’approbation', pending: 'en attente', skipped: 'ignoré',
      reopened: 'réouverture', closed: 'fermeture', merged: 'fusion', deleted: 'suppression', pushed: 'envoi de commits',
    }
    const repositoryActionLabel = actual => typeof actual === 'string' && Object.hasOwn(repositoryActions, actual)
      ? repositoryActions[actual] : 'changement'
    const decisionLabel = row => {
      if (row.pushKind === 'forced') return 'Envoi forcé'
      if (row.type === 'mr' && row.action === 'approved') return 'Approbation globale'
      if (row.type === 'mr' && row.action === 'unapproved') return 'Retrait de l’approbation globale'
      if (row.action === 'dismissed' && row.type === 'review') return 'Révocation de la revue'
      if (row.action === 'dismissed') return 'Alerte écartée'
      const label = repositoryActionLabel(row.action)
      return label.charAt(0).toUpperCase() + label.slice(1)
    }
    const decisionSubject = (row, decisions) => {
      // La notification ne contient pas l’auteur. Pour la compléter, ne
      // consulter que la même révision du journal encore visible de ce suivi.
      const source = decisions
        ? row.id && row.at && decisions.find(d => d.id === row.id && d.at === row.at &&
          d.type === row.type && d.action === row.action && d.family === row.family)
        : row
      const actor = row.type === 'comment' && typeof source?.actor === 'string' &&
        /^[\p{L}\p{N}_.-]+(?:\[bot\])?$/u.test(source.actor) ? '@' + source.actor : ''
      // Seul le titre technique du relevé d’approbations est généré ici.
      // Un titre fourni par la forge doit rester intact, même s’il ressemble à ce modèle.
      const title = row.type === 'approvals' && typeof row.title === 'string'
        ? row.title.replace(/^Approbations de la demande nº ([0-9]+)$/, 'Demande de fusion nº $1') : row.title
      return [title, actor, row.title === row.branch ? '' : row.branch, row.commits?.join(', ')].filter(Boolean).join(' · ')
    }
    const describeSimulation = (event, decision) => {
      const actual = decision.action || event.action
      const action = actual && repositoryActionLabel(actual)
      const subject = event.family === 'ci' && event.type === 'pipeline' ? 'Pipeline'
        : event.family === 'ci' && event.type === 'job' ? 'Tâche' : REPOSITORY_FAMILIES[event.family]
      const condition = subject + (action ? ' · ' + action : '') + (event.branch ? ' sur la branche « ' + event.branch + ' »' : '')
      const effect = !decision.matched ? decision.reason + ' La session ne serait pas prévenue.'
        : decision.delivery === 'inbox' ? 'Cet événement apparaîtrait dans le panneau sans réveiller la session.'
        : decision.delivery === 'digest' ? 'Cet événement serait inclus dans le prochain résumé quotidien.'
        : decision.delivery === 'notify' ? 'La session serait prévenue pendant les plages actives.'
        : 'Cet événement serait consigné dans le journal sans réveiller la session.'
      const context = event.family === 'ci' && event.type === 'pipeline' && actual === 'success'
        ? event.action === 'recovered' ? ' L’échec précédent a été exclu par cette règle.'
          : ' Aucun échec précédent dans cet exemple.'
        : actual === 'recovered' ? ' Cette réussite clôt l’incident précédent.' : ''
      return condition + '.' + context + ' Simulation avec un suivi actif. ' + effect
    }

    function repositoryScope(rule) {
      if (rule.preset === 'all') return 'Toutes les activités accessibles'
      const types = repositoryList(rule.types)
      if (rule.families.length === 1 && rule.families[0] === 'ci' && types.length === 1) {
        if (types[0] === 'job') return 'Tâches individuelles'
        if (types[0] === 'pipeline') return 'Pipelines'
      }
      return rule.families.map(f => REPOSITORY_FAMILIES[f]).join(', ')
    }

    const PANEL_REACTION = 'Afficher dans le panneau'
    const WAKE_REACTION = 'Réveiller la session'
    const reactions = { observe: 'Consigner dans le journal uniquement', inbox: PANEL_REACTION, notify: WAKE_REACTION, digest: 'Résumé quotidien' }
    function repositoryPlan(rule, target, activeHours) {
      const branches = repositoryList(rule.branches)
      const events = rule.preset === 'ci-incidents' ? 'échecs et retours au vert des pipelines'
        : repositoryScope(rule)
      const effect = rule.delivery === 'digest' ? 'Résumé quotidien à ' + (rule.digestAt || '09:00')
        : ['inbox', 'notify'].includes(rule.delivery)
          ? (rule.delivery === 'inbox' ? PANEL_REACTION + ' sans réveil' : WAKE_REACTION)
            + (Number(rule.delaySec) > 0 ? ' après regroupement de ' + rule.delaySec + ' s' : '')
        : 'Journal uniquement, sans réveil'
      const when = rule.delivery === 'observe' ? ''
        : [activeHours, rule.timeZone || 'heure du serveur'].filter(Boolean).join(' · ')
      return [target?.label, events, branches.length ? 'Branches · ' + branches.join(', ') : '', effect, when].filter(Boolean).join(' · ')
    }

    function RepositorySettings({ rule, onChange, idPrefix, disabled, schedule, target, activeHours, creating, revealRule }) {
      const [filtersOpen, setFiltersOpen] = useState(false)
      const [detailsOpen, setDetailsOpen] = useState(false)
      const types = repositoryList(rule.types)
      const ciOnly = rule.families.length === 1 && rule.families[0] === 'ci'
      const simpleCi = ciOnly && (types.length === 0 || (types.length === 1 && ['pipeline', 'job'].includes(types[0])))
      const [example, setExample] = useState(simpleCi && types[0] === 'job' ? { ...repositoryExample('ci'), type: 'job' }
        : repositoryExample(rule.families.includes('ci') ? 'ci' : rule.families[0] || 'ci'))
      const [result, setResult] = useState(null)
      const [testing, setTesting] = useState(false)
      const simulationOutput = useRef(null)
      useEffect(() => {
        const node = simulationOutput.current
        if (!node || !node.scrollIntoView) return
        const bar = node.closest('form')?.querySelector('.dt-savebar')
        const bottom = Math.min(window.innerHeight, bar?.getBoundingClientRect().top ?? Infinity)
        const rect = node.getBoundingClientRect()
        if (rect.bottom > bottom || rect.top < 0) node.scrollIntoView({ block: 'center', inline: 'nearest' })
      }, [result])
      const update = patch => onChange({ ...rule, ...patch })
      // Ne déplacer le focus que sur demande. Une section repliée doit
      // d’abord monter ses champs avant de pouvoir les centrer.
      const pendingFocus = useRef(null)
      const focusList = id => {
        const node = document.getElementById(id)
        if (!node) return
        node.focus({ preventScroll: true })
        node.scrollIntoView({ block: 'center', inline: 'nearest' })
      }
      const reveal = (kind, key) => {
        const id = idPrefix + '-' + kind + '-' + key
        if (document.getElementById(id)) return focusList(id)
        pendingFocus.current = id
        if (kind === 'rule') setFiltersOpen(true)
        else setDetailsOpen(true)
      }
      useEffect(() => {
        revealRule.current = key => reveal('rule', key)
        return () => { revealRule.current = null }
      }, [idPrefix, revealRule])
      useEffect(() => {
        if (!pendingFocus.current) return
        focusList(pendingFocus.current)
        pendingFocus.current = null
      }, [filtersOpen, detailsOpen])
      const namedField = (key, label, value, change, help, error) => h(Field, {
        key, id: idPrefix + '-' + key, label, help, error,
      }, h(Input, {
        type: 'text', disabled, value: Array.isArray(value) ? repositoryListText(value) : value || '',
        onChange: event => change(event.target.value),
      }))
      const choice = (key, label, options, value, change) => h(Field, { id: idPrefix + '-' + key, label },
        h('select', {
          className: 'dt-select', value, disabled, onChange: event => change(event.target.value),
        }, Object.entries(options).map(([id, name]) => h('option', { key: id, value: id }, name))))
      const toggle = (key, label, checked, change) => h(WatcherSwitch, {
        key, id: idPrefix + '-' + key, spec: { key, label }, value: checked, disabled, onChange: change,
      })
      const extra = (name, title, open, setOpen, children) => h(DisclosureRow, {
        title, open, disabled, bodyId: open ? idPrefix + '-' + name : undefined,
        icon: h(Icon, { name: 'settings' }), onToggle: () => setOpen(current => !current),
      }, h('div', { className: 'dt-disclosure-body' }, children))
      const selectPreset = preset => {
        if (preset === 'custom') return update({ preset })
        const defaults = repositoryPreset(preset)
        setExample(repositoryExample(defaults.families.includes('ci') ? 'ci' : defaults.families[0]))
        // Le choix du modèle ne doit jamais lever silencieusement les exclusions d’auteurs ou d’étiquettes.
        update({ preset, families: defaults.families, branches: defaults.branches || [],
          actions: defaults.actions || [], types: defaults.types || [] })
      }
      const selectCiType = type => {
        setExample({ ...repositoryExample('ci'), type: type || 'pipeline' })
        update({ preset: 'custom', types: type ? [type] : [] })
      }
      const pushChoices = { forced: 'Envoi forcé', normal: 'Envoi ordinaire' }
      const filterField = ([key, label, example, explanation]) => {
        if (key === 'pushKinds') return h('div', { key },
          choice('rule-pushKinds', label, { '': 'Sans restriction', ...pushChoices, 'forced,normal': 'Type connu uniquement' },
            [...repositoryList(rule[key])].sort().join(','), next => update({ preset: 'custom', pushKinds: repositoryList(next) })),
          h(Hint, null, 'La forge doit indiquer si l’envoi est forcé. Sans cette information, seul « Sans restriction » accepte le changement.'))
        return namedField('rule-' + key, label, rule[key], next =>
          update({ preset: 'custom', [key]: next }), 'Exemple · ' + example + (explanation ? ' — ' + explanation : ''),
        !parseRepositoryList(rule[key]) ? listError(key) : undefined)
      }
      const enabledFilters = REPOSITORY_FILTERS.filter(([key]) => repositoryList(rule[key]).length).map(([, label]) => label)
      const invalidFilter = invalidRepositoryFilter(rule)
      const sample = { ...example, provider: target?.provider }
      const listFields = { labels: 'Étiquettes', paths: 'Chemins', assignees: 'Responsables', mentions: 'Mentions' }
      const invalidExample = Object.keys(listFields).find(key => !parseRepositoryList(example[key]))
      for (const key of Object.keys(listFields)) sample[key] = repositoryList(example[key])
      const request = JSON.stringify({ action: 'simulate', repositoryRule: repositoryPayload(rule), event: sample,
        ...(sample.family === 'ci' && sample.type === 'pipeline' && sample.action === 'recovered' ? { previousFailure: true } : {}) })
      const simulate = async () => {
        if (testing || disabled || !rule.families.length || invalidFilter || invalidExample) return
        setTesting(true)
        setResult(null)
        try {
          const response = await call('/watch', { method: 'POST', body: request })
          if (!response?.ok || typeof response.decision?.matched !== 'boolean') throw new Error('Résultat de simulation indisponible.')
          setResult({ request, decision: response.decision })
        } catch (error) {
          setResult({ request, error: error?.connectionUnavailable ? retryFormAction('Simuler cet événement')
            : 'Échec de la simulation. ' + String(error.message || error) })
        } finally {
          setTesting(false)
        }
      }
      const changeExample = (key, value) => setExample(current => {
        if (key === 'family') return repositoryExample(value)
        if (key === 'type' && current.family === 'ci' && current.action === 'recovered' && value !== 'pipeline') {
          return { ...current, type: value, action: 'failed', status: 'failed' }
        }
        if (key === 'action' && current.family === 'ci') {
          return { ...current, action: value, status: value === 'recovered' ? 'success' : value }
        }
        return { ...current, [key]: value }
      })
      const eventField = ([key, label]) => {
        if (key === 'action' && example.family === 'ci') {
          return choice('event-action', label, {
            failed: 'Échec', ...(example.type === 'pipeline' ? { recovered: 'Réussite après un échec' } : {}),
            success: example.type === 'pipeline' ? 'Réussite sans échec préalable' : 'Réussite',
            canceled: 'Annulation', running: 'En cours', pending: 'En attente',
            manual: 'Intervention manuelle', skipped: 'Ignoré',
          }, example.action, next => changeExample(key, next))
        }
        return namedField('event-' + key, label, example[key], next => changeExample(key, next),
          key === 'action' ? 'Exemples · created (création), updated (modification), deleted (suppression).' : undefined,
          listFields[key] && !parseRepositoryList(example[key]) ? listError(key) : undefined)
      }
      return h(React.Fragment, null,
        h(Section, { title: '1. Choisir les événements', hint: 'Disponible pour GitHub et GitLab, selon les droits d’accès au dépôt.' },
          !creating ? h(Hint, null, 'Ce suivi porte sur l’activité du dépôt. Pour changer de type, créez un autre suivi.') : null,
          choice('preset', 'Modèle de surveillance', {
            all: 'Toutes les familles', conversations: 'Tickets et commentaires', reviews: 'Demandes de fusion et revues',
            deliveries: 'Versions et déploiements', 'ci-incidents': 'Incidents des pipelines sur main', custom: 'Sélection personnalisée',
          }, rule.preset, selectPreset),
          rule.preset === 'custom'
            ? Object.entries(REPOSITORY_FAMILIES).map(([key, label]) =>
              toggle('family-' + key, label, rule.families.includes(key), checked => update({
                families: Object.keys(REPOSITORY_FAMILIES).filter(k => k === key ? checked : rule.families.includes(k)),
              })))
            : h(Hint, null, rule.preset === 'ci-incidents'
              ? 'Détecter les échecs et les retours au vert des pipelines. Les tâches individuelles sont exclues.'
              : rule.families.map(f => REPOSITORY_FAMILIES[f]).join(' · ')),
          creating ? h(Hint, null, 'Après la première collecte, vérifiez la couverture dans la vue d’ensemble.') : null,
          !rule.families.length ? h('p', { className: 'dt-error', role: 'alert' }, 'Sélectionnez au moins une famille d’événements.') : null),
        h(Section, { title: '2. Affiner la sélection', hint: 'Séparez par des virgules. * remplace du texte. Un champ vide accepte tout.' },
          filterField(REPOSITORY_FILTERS[0]),
          simpleCi ? choice('ci-type', 'Éléments d’intégration continue à suivre',
            { '': 'Tous les éléments disponibles', pipeline: 'Pipelines uniquement', job: 'Tâches individuelles uniquement' },
            types[0] || '', selectCiType) : null,
          simpleCi && types[0] === 'job' ? h(Hint, null, 'Les retours au vert concernent uniquement les pipelines. Vérifiez les actions dans « Autres filtres ».') : null,
          toggle('bots', 'Inclure les robots', rule.bots !== false, bots => update({ bots })),
          toggle('drafts', 'Inclure les brouillons', rule.drafts !== false, drafts => update({ drafts })),
          extra('filters', 'Autres filtres', filtersOpen, setFiltersOpen, [
            h(Hint, { key: 'list-help' }, 'Entourez de guillemets doubles les valeurs contenant une virgule, comme "urgent, projet".'),
            ...REPOSITORY_FILTERS.slice(1).map(filterField),
          ]),
          enabledFilters.length ? h(Hint, null, 'Filtres actifs · ' + enabledFilters.join(' · ') + '. Les exclusions priment. Les critères se cumulent. Une seule valeur par liste suffit. Une donnée absente peut écarter un événement.') : null),
        h(Section, { title: '3. Choisir la réaction et la fréquence' },
          choice('delivery', 'Pour chaque événement retenu', reactions, rule.delivery, delivery => update({ delivery })),
          h(Hint, null, 'Réaction choisie · ' + reactions[rule.delivery]),
          rule.delivery === 'digest'
            ? namedField('digest-at', 'Heure du résumé', rule.digestAt ?? '09:00', digestAt => update({ digestAt }), 'HH:MM · Un seul résumé par jour, s’il y a des changements.')
            : ['notify', 'inbox'].includes(rule.delivery)
              ? namedField('delay', 'Regrouper pendant (secondes)', String(rule.delaySec ?? 0), delaySec => update({ delaySec }), 'De 0 à 86 400 secondes à partir du premier changement.')
              : null,
          rule.delivery !== 'observe' ? namedField('zone', 'Fuseau horaire', rule.timeZone, timeZone => update({ timeZone }), 'Par exemple Europe/Paris. Laissez vide pour utiliser le fuseau du serveur DSH.') : null,
          h(Hint, null, rule.delivery === 'inbox'
            ? 'Les alertes restent dans « Notifications à lire » sur la vue d’ensemble. Elles ne réveillent jamais la session.'
            : rule.delivery !== 'observe'
            ? 'La session peut être réveillée pendant les plages actives. Une plage peut passer minuit.'
            : 'Collecte continue sans réveil. Vos horaires de notification sont conservés.'),
          h(Hint, null, 'Des vérifications fréquentes risquent d’épuiser le quota de la forge.'),
          schedule),
        h(Section, { title: '4. Tester la règle', hint: 'Exemple fictif, sans enregistrement ni réveil de la session. Seuls les filtres de cette règle sont testés, sans accès à la forge ni contrôle des droits et horaires.' },
          h('p', { className: 'dt-hint', id: idPrefix + '-rule-summary' }, repositoryPlan(rule, target, activeHours)),
          target?.otherCount ? h(Hint, null, 'Les autres suivis de ce dépôt gardent leurs propres règles. Leurs notifications restent indépendantes.') : null,
          target?.noIssues && rule.families.includes('issues') ? h(Hint, null, 'Les tickets sont désactivés sur ce dépôt. La simulation peut accepter un ticket fictif. Les autres activités restent accessibles selon vos droits.') : null,
          rule.preset === 'ci-incidents' && repositoryList(rule.branches).length === 1 && repositoryList(rule.branches)[0] === 'main'
            ? h('div', { className: 'dt-actions' },
              h(Btn, { type: 'button', size: 'sm', disabled, onClick: () => setExample(repositoryExample('ci')) }, 'Exemple sur main'),
              h(Btn, { type: 'button', size: 'sm', disabled, onClick: () => setExample({ ...repositoryExample('ci'), branch: 'develop' }) }, 'Exemple exclu sur develop'))
            : rule.preset === 'all'
              ? h(Hint, null, 'Ce modèle inclut toutes les familles. Ajoutez un filtre pour écarter certains événements.')
              : ['conversations', 'reviews', 'deliveries'].includes(rule.preset)
                ? h('div', { className: 'dt-actions' },
                  h(Btn, { type: 'button', size: 'sm', disabled, onClick: () => setExample(repositoryExample(rule.families[0])) },
                    { conversations: 'Exemple de ticket', reviews: 'Exemple de revue', deliveries: 'Exemple de version' }[rule.preset]),
                  h(Btn, { type: 'button', size: 'sm', disabled, onClick: () => setExample(repositoryExample('ci')) }, 'Exemple exclu de pipeline'))
                : null,
          choice('event-family', 'Famille à tester', REPOSITORY_FAMILIES, example.family, value => changeExample('family', value)),
          [['branch', 'Branche à tester'], ['action', 'Action à tester']].map(eventField),
          example.family === 'ci' && example.type === 'pipeline' && example.status === 'success'
            ? h(Hint, null, example.action === 'recovered'
              ? 'Un échec fictif précède cette réussite sur la même branche. Seul un échec retenu par la règle permet un retour au vert.'
              : 'Une réussite isolée ne déclenche pas d’alerte de retour au vert.') : null,
          extra('event', 'Détails de l’événement', detailsOpen, setDetailsOpen, [
            ...[['type', 'Ressource'], ...(example.family === 'ci' ? [] : [['status', 'État']]), ['actor', 'Auteur'],
              ['labels', listFields.labels], ['paths', listFields.paths], ['tag', 'Tag'],
              ['assignees', listFields.assignees], ['mentions', listFields.mentions]].map(eventField),
            ...(example.family === 'ci' && example.type === 'job' ? [['title', 'Nom de tâche'], ['stage', 'Étape de CI']].map(eventField) : []),
            example.family === 'git' ? choice('event-pushKind', 'Type d’envoi à tester', { '': 'Non précisé', ...pushChoices },
              example.pushKind || '', next => setExample({ ...example, pushKind: next, action: 'pushed' })) : null,
            toggle('event-bot', 'Émis par un robot', example.bot, next => changeExample('bot', next)),
            toggle('event-draft', 'Brouillon', example.draft, next => changeExample('draft', next)),
          ]),
          invalidExample ? correctList('Corriger l’exemple « ' + listFields[invalidExample] + ' »',
            disabled, () => reveal('event', invalidExample)) : null,
          h('div', { className: 'dt-actions' }, h(Btn, {
            type: 'button', disabled: disabled || testing || !rule.families.length || !!invalidFilter || !!invalidExample, onClick: simulate,
          }, testing ? 'Simulation en cours…' : 'Simuler cet événement')),
          !invalidFilter && !invalidExample && result && result.request === request ? h('p', {
            ref: simulationOutput, className: result.error ? 'dt-error' : 'dt-hint',
            role: result.error ? 'alert' : 'status',
          }, result.error || describeSimulation(sample, result.decision)) : null))
    }

    function RepositoryAccess({ check, disabled, busy, result, destination, idPrefix }) {
      const { forgeAccount: account, forgeRights: rights } = result || {}
      const right = code => ({ verified: 'Vérifié', possible: 'Probablement autorisé', denied: 'Refusé' }[code] || 'Non vérifié')
      const login = account?.status === 'anonymous' ? 'Lecture anonyme'
        : account?.status === 'verified' ? (account.login || 'Compte') + ' · nº ' + account.id : 'Identité non vérifiée'
      return h('div', { className: 'dt-actions' },
        h(Btn, { type: 'button', size: 'sm', variant: 'outline', disabled, onClick: check },
          busy ? 'Vérification en cours…' : result ? 'Vérifier à nouveau' : 'Vérifier mes accès'),
        !result ? h(Hint, null, 'Cette vérification consulte le compte et les droits sans créer de suivi ni écrire dans le dépôt.') : null,
        result ? h('div', { id: idPrefix + '-access', tabIndex: -1, className: 'dt-card', role: 'status',
          'aria-labelledby': idPrefix + '-access-title' },
          h('strong', { id: idPrefix + '-access-title' }, result.host + '/' + result.repo),
          h(Hint, null, (result.provider === 'gitlab' ? 'GitLab' : 'GitHub') + ' · Projet nº ' + result.projectId + ' · ' + destination),
          h(KeyValues, { rows: [
            ['Compte', login], ['Lecture du projet', right(rights.read)], ['Commenter', right(rights.comment)],
            ['Gérer les étiquettes', right(rights.label)], ['Relancer une tâche', 'Hors du suivi'],
          ] }),
          (result.limits || []).map((note, i) => h(Hint, { key: i }, note)),
          !['anonymous', 'verified'].includes(account?.status) ? h(Hint, null, 'Vérifiez votre connexion avant d’activer ce suivi.') : null) : null)
    }

    function WatcherForm({ mode = 'edit', idPrefix = 'watcher', value, snapshot, defaults = {}, disabled = false, stale = false,
      onChange, onSave, onDiscard, onReload, submitLabel = 'Enregistrer', sessionId, targetControl = null, repositoryTarget }) {
      const [advancedOpen, setAdvancedOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const busyRef = useRef(false)
      const formRef = useRef(null)
      const formFocusedRef = useRef(false)
      const values = value || {}
      const opening = snapshot || values
      const dirty = watcherDirty(values, opening)
      const repository = values.watchKind === 'repository'
      const repositoryRule = values.repositoryRule || CREATE_WATCHER_VALUES.repositoryRule
      const invalidFilter = repository && invalidRepositoryFilter(repositoryRule)
      const revealRule = useRef(null)
      const [access, setAccess] = useState(null)
      const destination = repositoryTarget?.sessionId || sessionId
      const sessionLabel = repositoryTarget?.sessionName || (destination ? 'Session ' + destination : 'Session à choisir')
      const repo = String(repositoryTarget?.address || values.repo || '').trim()
      // Une vérification n’est valable que pour la sélection qui l’a demandée.
      // Ne pas contacter la forge à chaque touche ni pendant une simulation.
      const accessKey = repository && repo && destination && repositoryRule.families.length
        ? JSON.stringify({ action: 'previewAccess', sessionId: destination, repo,
          ...(repositoryTarget?.id ? { id: repositoryTarget.id, createdAt: repositoryTarget.createdAt } : {}),
          repositoryRule: { families: repositoryRule.families } }) : ''
      const checked = accessKey && access?.key === accessKey ? access.result : null
      const verifying = busy && access?.checking
      const anchor = checked?.expectedProjectId && checked.expectedAccountId && checked.expectedTarget
        && checked.forgeRights?.read === 'verified' && ['verified', 'anonymous'].includes(checked.forgeAccount?.status)
        ? { expectedProjectId: checked.expectedProjectId, expectedAccountId: checked.expectedAccountId,
          expectedTarget: checked.expectedTarget } : null
      const needsCheck = repository && mode === 'create' && !anchor
      const saveLabel = needsCheck && !disabled ? 'Vérifier avant d’ajouter' : submitLabel
      useEffect(() => {
        if (access && access.key !== accessKey) setAccess(null)
      }, [accessKey])
      useEffect(() => {
        if (!checked || busy || typeof document === 'undefined') return
        const form = formRef.current
        if (!form || (document.activeElement !== document.body && !form.contains(document.activeElement))) return
        const node = form.querySelector('[id$="-access"]')
        node?.focus?.({ preventScroll: true })
        node?.scrollIntoView?.({ block: 'center' })
      }, [checked, busy])
      const verifyAccess = async () => {
        if (!accessKey || busyRef.current || disabled) return false
        busyRef.current = true
        setBusy(true)
        setAccess({ key: accessKey, checking: true })
        setError(null)
        try {
          const result = await call('/watch', { method: 'POST', body: accessKey })
          if (!result?.ok || !result.forgeRights || !result.forgeAccount || !result.host || !result.repo ||
            !result.projectId || !Array.isArray(result.limits)) throw new Error('Droits du dépôt indisponibles.')
          setAccess({ key: accessKey, result })
        } catch (failure) {
          setAccess(null)
          // Après un échec, la création perd sa confirmation. La commande
          // visible près de l’erreur relance alors uniquement la vérification.
          const retryLabel = mode === 'create' && dirty && !invalidFilter ? 'Vérifier avant d’ajouter' : 'Vérifier mes accès'
          setError(failure?.connectionUnavailable ? retryFormAction(retryLabel)
            : 'Vérification impossible. ' + (failure?.message || 'Vérifiez votre connexion à la forge.'))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
        return false
      }
      const change = (key, next) => { setError(null); onChange(key, next) }
      const captureFocus = () => {
        const form = formRef.current
        const active = typeof document === 'undefined' ? null : document.activeElement
        const ticket = mode === 'edit' && form && typeof form.closest === 'function' ? form.closest('.dt-ticket') : null
        return {
          form,
          saveBar: form && typeof form.querySelector === 'function' ? form.querySelector('.dt-savebar') : null,
          opener: ticket && typeof ticket.querySelector === 'function' ? ticket.querySelector('.dt-open') : null,
          wasFocused: formFocusedRef.current || Boolean(form && active && typeof form.contains === 'function' && form.contains(active)),
          shouldRestore: () => formFocusedRef.current,
        }
      }
      const submit = async (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        const form = event && event.currentTarget && event.currentTarget.form
        if (form && typeof form.checkValidity === 'function' && !form.checkValidity()) {
          if (typeof form.reportValidity === 'function') form.reportValidity()
          const invalid = typeof form.querySelector === 'function' ? form.querySelector(':invalid') : null
          if (invalid && typeof invalid.focus === 'function') invalid.focus()
          return false
        }
        if (busyRef.current || disabled || stale || (mode === 'edit' && !dirty)) return false
        if (invalidFilter) return false
        if (repository && !repositoryRule.families.length) {
          setError('Sélectionnez au moins une famille d’événements avant d’enregistrer.')
          return false
        }
        if (mode === 'create' && (!sessionId || !String(values.repo || '').trim())) return false
        if (needsCheck) return verifyAccess()
        const focus = captureFocus()
        busyRef.current = true
        setBusy(true)
        setError(null)
        try {
          const result = await onSave(values, anchor)
          if (result === false) throw new Error(SAVE_FAILURE)
          setAccess(null)
          restoreSaveBarFocus({ ...focus, created: mode === 'create' })
          return result
        } catch (failure) {
          setAccess(null)
          setError(failure?.code === 'watcher_changed' ? failure : String((failure && failure.message) || failure || SAVE_FAILURE))
          return false
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }
      const discard = () => {
        if (busyRef.current) return
        const focus = captureFocus()
        setError(null)
        onDiscard(opening)
        restoreSaveBarFocus({ ...focus, opener: null })
      }
      const renderField = (spec) => {
        if (spec.modes && !spec.modes.includes(mode)) return null
        if (spec.when && !spec.when(values)) return null
        const id = idPrefix + '-' + spec.key
        const specDisabled = busy || disabled || (typeof spec.disabledWhen === 'function' ? !!spec.disabledWhen(values) : false)
        if (spec.kind === 'switch') {
          return h(WatcherSwitch, { key: spec.key, spec, value: values[spec.key], disabled: specDisabled, id,
            onChange: (next) => change(spec.key, next) })
        }
        if (spec.kind === 'priority') {
          return h(WatcherPriority, { key: spec.key, value: values, disabled: specDisabled, idPrefix,
            onChange: change })
        }
        if (spec.kind === 'segmented') {
          const options = spec.key === 'watchKind' && mode === 'create'
            ? [...spec.options, { value: 'repository', label: 'Activité du dépôt' }] : spec.options
          const fixedKind = spec.key === 'watchKind' && mode === 'edit'
          const field = h(Field, { key: spec.key, id, label: spec.label, hint: spec.hint, note: spec.note,
            help: fixedKind ? 'Le type de ce suivi est fixe. Pour changer de type, créez un autre suivi.' : undefined },
            h(SegmentedControl, {
              id, label: spec.label, options, value: values[spec.key],
              disabled: fixedKind || specDisabled, onChange: (next) => change(spec.key, next),
            }))
          // Issue 145 : seul le « Type de suivi » reçoit un conteneur adaptable —
          // sous 430 px disponibles les deux libellés peuvent passer à la ligne sans
          // défilement horizontal ; au-dessus, l'apparence large est inchangée.
          return spec.key === 'watchKind'
            ? h('div', { key: spec.key + '-fit', className: 'sa-fit-segmented' }, field)
            : field
        }
        const common = {
          value: spec.kind === 'hours' ? (values[spec.key] || '') : watcherNumberText(values[spec.key]),
          disabled: specDisabled,
          onChange: (next) => change(spec.key, next),
        }
        const placeholderText = typeof spec.placeholder === 'function' ? spec.placeholder(defaults, values) : spec.placeholder
        const control = spec.kind === 'hours'
          ? h(HoursField, common)
          : h(Input, {
            type: spec.kind === 'number' ? 'number' : 'text',
            value: common.value,
            min: spec.min, max: spec.max, step: spec.kind === 'number' ? 1 : undefined,
            required: !!spec.required,
            placeholder: ({ labels: 'anomalie, urgent', ignoreLabels: 'en attente, interne',
              allowAuthors: 'alice, marc', assignee: 'alice', goal: 'Résumer les blocages', workdir: '/projets/exemple' })[spec.key] || placeholderText,
            disabled: specDisabled,
            onChange: (event) => change(spec.key, event.target.value),
          })
        // issue 156 : la consigne du placeholder (séparateurs, sens d'un champ vide, format
        // attendu) devient une aide permanente, reliée au contrôle par aria-describedby.
        // Les champs hours ont leurs propres libellés internes — pas de placeholder dédié.
        return h(Field, { key: spec.key, id, label: spec.label, hint: spec.hint, note: spec.note,
          help: spec.key === 'repo' ? 'Sur GitHub, indiquez organisation/projet. Pour GitLab, collez l’adresse du projet. Les sous-groupes sont acceptés. Sur Gitee, indiquez gitee:organisation/projet.'
            : spec.kind === 'hours' ? undefined : spec.kind === 'number' && placeholderText
            ? 'Valeur par défaut · ' + placeholderText : placeholderText }, control)
      }
      const schema = WATCHER_FIELD_SCHEMA()
      const basic = schema.filter(spec => repository ? mode === 'create' && ['repo', 'watchKind'].includes(spec.key) : !spec.advanced).map(renderField)
      const advanced = schema.filter(spec => !repository && spec.advanced).map(renderField)
      const collapsedAdvanced = h('span', { className: 'dt-row-meta' },
        h('span', { className: 'dt-hint' },
          values.watchKind === 'pr' ? 'Limites et priorités' : 'Limites, priorités et conservation des espaces isolés'),
        WATCHER_FIELD_SCHEMA()
          .filter((spec) => spec.advanced && spec.kind === 'number')
          .filter((spec) => !spec.when || spec.when(values))
          .map((spec) => {
            const placeholder = typeof spec.placeholder === 'function' ? spec.placeholder(defaults, values) : spec.placeholder
            return h('span', { key: spec.key, className: 'dt-hint', placeholder }, spec.label + ' ' + placeholder)
          }))
      const submitFromClick = (event) => submit(event)
      return h('form', {
        id: idPrefix, ref: formRef, className: 'dt-form dt-card', 'data-mode': mode, onSubmit: submit,
        'aria-label': mode === 'create' ? 'Créer une surveillance'
          : 'Modifier la surveillance' + (repositoryTarget?.label ? ' · ' + repositoryTarget.label : ''),
        onFocusCapture: () => { formFocusedRef.current = true },
        onBlurCapture: (event) => {
          const next = event.relatedTarget
          if ((!next || !event.currentTarget.contains(next)) && !(busyRef.current && !next)) formFocusedRef.current = false
        },
      },
        typeof targetControl === 'function' ? targetControl(busy) : targetControl,
        h(Fields, { disabled: busy || disabled },
          basic,
          repository ? h(RepositoryAccess, { check: verifyAccess, disabled: busy || disabled || !accessKey,
            busy: verifying, result: checked, destination: sessionLabel, idPrefix }) : null,
          repository ? h(RepositorySettings, {
            idPrefix, rule: repositoryRule, disabled: busy || disabled, target: repositoryTarget, revealRule,
            creating: mode === 'create', activeHours: values.activeHours,
            onChange: next => change('repositoryRule', next),
            schedule: schema.filter(spec => spec.key === 'intervalSec'
              || (spec.key === 'activeHours' && repositoryRule.delivery !== 'observe')
              || (spec.key === 'sessionMaxWakes' && ['notify', 'digest'].includes(repositoryRule.delivery))
              || (repositoryRule.delivery === 'notify' && ['maxWakesPerHour', 'batchLimit'].includes(spec.key)))
              .map(spec => renderField(spec.key === 'intervalSec' ? { ...spec, label: 'Intervalle entre les vérifications (secondes)' } : spec)),
          }) : h(DisclosureRow, {
            icon: h(Icon, { name: 'settings' }), title: 'Réglages avancés', open: advancedOpen,
            busy, disabled,
            onToggle: () => { if (!busyRef.current && !busy && !disabled) setAdvancedOpen((current) => !current) },
            collapsedContent: collapsedAdvanced, bodyId: idPrefix + '-advanced-body',
          }, h('div', { className: 'dt-disclosure-body' }, advanced))),
        h(SaveBar, { dirty, busy, disabled, onDiscard: discard, onSave: submitFromClick, saveLabel,
          saveDisabled: stale || !!invalidFilter,
          error: error && repository && mode === 'create' && repositoryTarget?.label
            ? (error.message || error) + ' · ' + repositoryTarget.label : error?.message || error,
          busyLabel: verifying ? 'Vérification…' : 'Enregistrement…',
          status: busy ? undefined
            : stale ? staleAction
            : invalidFilter ? correctList('Corriger « ' + invalidFilter[1] + ' »', disabled, () => revealRule.current?.(invalidFilter[0]))
            : repository && anchor ? 'Lecture vérifiée · ' + checked.host + '/' + checked.repo + ' · ' + sessionLabel
            : mode === 'create' && repo && repositoryTarget?.destination
              ? 'Modifications non enregistrées · ' + repositoryTarget.destination + ' · ' + sessionLabel : undefined,
          recovery: error?.code === 'watcher_changed' && onReload ? h(ConfirmButton, {
            label: 'Actualiser la règle', variant: 'outline', size: 'sm', danger: false,
            confirmLabel: 'Charger la dernière version', title: 'Remplacer votre saisie ?',
            message: (repositoryTarget?.label ? repositoryTarget.label + '.\n' : '') +
              'Les modifications non enregistrées de ce formulaire seront remplacées par les réglages actuels du serveur.',
            disabled: disabled || busy, preventDismissOnBusy: true, busyLabel: 'Actualisation…',
            busyHint: 'Lecture de la dernière règle enregistrée.', error: error.reloadError,
            onConfirm: async () => {
              try {
                await onReload()
                setError(null)
                // La commande qui ouvrait le dialogue disparaît après la relecture.
                setTimeout(() => formRef.current?.querySelector('select')?.focus(), 0)
                return true
              } catch (failure) {
                setError({ code: error.code, message: error.message,
                  reloadError: failure?.message || 'Relecture impossible. Votre saisie reste ouverte.' })
                return false
              }
            } }) : null }),
        mode === 'create' && !dirty && !busy && !error
          ? h('div', { className: 'dt-actions' }, h(Btn, {
            variant: 'primary', icon: h(Icon, { name: 'plus' }), type: 'submit', onClick: submitFromClick,
            'aria-label': saveLabel, disabled: stale || disabled || !String(values.repo || '').trim(),
          }, saveLabel))
          : null)
    }

    function KeyValues({ rows }) {
      return h('dl', { className: 'dt-kv' },
        rows.filter(Boolean).map(([key, value], index) => h('div', { key: String(key) + '-' + index, style: { display: 'contents' } },
          h('dt', null, key),
          h('dd', null, value))))
    }

    function LabelValue({ label, value }) {
      return h('span', { className: 'dt-lv' },
        h('span', { className: 'dt-section-sub' }, label),
        ' ',
        h('span', { className: 'dt-lv-value' }, value))
    }

    function StageMark({ state, icon, label }) {
      return h('span', { className: 'dt-stage', 'data-state': state },
        state === 'ongoing' ? h(StateDot, { state: 'ongoing' }) : h(Icon, { name: icon, size: 14 }),
        label)
    }

    const MODULAR_VIEW_TEXT = {
      fr: {
        tab: 'Salles', records: 'Liste des tickets', execution: 'Exécution en cours', health: 'Déploiement et état des services', outbox: 'Boîte d’envoi', draft: 'Brouillon',
        unknown: 'Inconnu', none: 'Aucun', yes: 'Oui', no: 'Non', all: 'Tous', filterEmpty: 'Aucun ticket ne correspond à ce filtre.',
        searchPlaceholder: 'Rechercher par dépôt, numéro ou titre', clearSearch: 'Effacer la recherche',
        // Issue 147 : le titre de la forge comme libellé principal ; repli lisible des anciens tickets.
        internalId: 'Identifiant interne', repository: 'Dépôt', number: 'Numéro', ordinal: 'Ticket',
        total: 'Total', open: 'À prendre', assigned: 'En cours', waiting: 'En attente', ended: 'Terminé',
        currentTicket: 'Ticket actuel', assignment: 'Attribution', session: 'Session', running: 'En cours', queued: 'En attente',
        active: 'Tickets actifs', maxWorkers: 'Nombre maximal d’exécutants', paused: 'En pause', status: 'État', stateDir: 'Répertoire d’état', problem: 'Problème',
        pending: 'À envoyer', sending: 'Envoi', sent: 'Envoyé', failed: 'Échec', gone: 'Perdu',
        attempts: 'Tentatives', history: 'Historique', resumes: 'Reprises', workdir: 'Répertoire de travail',
        createdAt: 'Créé le', updatedAt: 'Mis à jour le', endedAt: 'Terminé le', endReason: 'Motif de clôture',
        recordsUnknown: 'Liste des tickets indisponible.', recordsEmpty: 'Aucun ticket.',
        // Issue 149 : première utilisation — le panneau explique quand arrivent les tickets
        // et propose la prochaine action applicable (sans requête d'écriture).
        firstRunRecords: 'Aucun ticket pour l’instant. Les tickets arrivent dès qu’un suivi rencontre une activité sur son dépôt — ajoutez votre premier suivi dans « Déclencheurs ».',
        waitingForTickets: 'Aucun ticket pour l’instant. Vérifiez vos suivis dans la vue d’ensemble.',
        openTriggers: 'Ouvrir les déclencheurs',
        firstRunDraft: 'Un brouillon apparaîtra avec le premier ticket.',
        executionUnknown: 'État de l’exécution indisponible.',
        executionIntro: 'Consultez le ticket en cours, son attribution et la charge des exécutants. La commande Arrêter termine l’exécution de ce ticket.',
        executorRunning: 'Exécutant actif', processingPaused: 'Exécution des tâches suspendue', executionIdle: 'Aucune exécution en cours',
        pauseProcessing: 'Suspendre les exécutants', resumeProcessing: 'Relancer les exécutants', pauseMessage: 'Ce réglage commande le lancement automatique de nouvelles tâches dans des sessions dédiées.',
        openSession: 'Ouvrir la session',
        healthUnknown: 'État des services indisponible.', healthEmpty: 'Aucun service à afficher.',
        outboxUnknown: 'Boîte d’envoi indisponible.', outboxEmpty: 'Boîte d’envoi vide.', draftUnknown: 'Brouillon indisponible.',
        back: 'Retour à la liste des tickets', identifiers: 'Identifiants et exécution',
        resume: 'Reprendre', stop: 'Arrêter', flush: 'Envoyer les messages en attente', save: 'Enregistrer le brouillon', clear: 'Vider le brouillon',
        confirm: 'Confirmer', cancel: 'Annuler', resumeTitle: 'Reprendre le ticket', stopTitle: 'Arrêter le ticket',
        resumeMessage: (id) => 'Reprendre ' + id + ' ? Une nouvelle attribution reste nécessaire avant de continuer.',
        stopMessage: (id) => 'Arrêter ' + id + ' ? L’exécution en cours va se terminer.',
        draftValue: 'Contenu du brouillon', revision: 'Révision', phase: 'Phase', dirty: 'Modifié', unsaved: 'Non enregistré',
        discard: 'Abandonner les modifications', saving: 'Enregistrement…', saveFailed: 'Échec de l’enregistrement, le brouillon est conservé dans ce navigateur.',
        clearFailed: 'Impossible de vider le brouillon. Son contenu est conservé.', invalidJson: 'Le brouillon doit contenir du JSON valide.',
        conflictMessage: (localRevision, serverRevision) => 'Conflit de brouillon. Votre texte part de la révision ' + localRevision +
          '. Comparez-le avec la révision ' + serverRevision + ' avant de continuer.',
        serverDraft: revision => 'Version du serveur · révision ' + revision,
        emptyDraft: 'Brouillon vide', replaceDraft: 'Enregistrer ma version',
        replaceTitle: 'Remplacer le brouillon', replaceMessage: revision =>
          'Votre texte remplacera la révision ' + revision + ' du serveur. Aucun commentaire ne sera envoyé.',
        localKept: 'Vous pouvez modifier votre texte. Choisissez ensuite « Enregistrer ma version » sous le champ.',
        localDraft: revision => 'Votre texte local · révision de départ ' + revision,
        adoptAction: 'Adopter', replaceAction: 'Remplacer', replaceBusy: 'Enregistrement du brouillon en cours…',
        keepLocal: 'Garder le texte local', adoptServer: 'Adopter la version serveur',
        adoptServerMessage: 'Remplacer le texte local par la version serveur ? Le texte local ne sera plus proposé.',
        states: {
          open: 'À prendre', assigned: 'En cours', waiting: 'En attente', ended: 'Terminé',
          pending: 'À envoyer', sending: 'Envoi', sent: 'Envoyé', failed: 'Échec', gone: 'Perdu',
          ready: 'Prêt', error: 'Erreur', starting: 'Démarrage', paused: 'En pause', unknown: 'Inconnu',
          clean: 'Enregistré', editing: 'En édition',
        },
      }
    }

    // Les anciennes sessions conservent leur locale en stockage.
    // Les libellés de ce fork restent français dans toutes les vues.
    function modularCopy() {
      return MODULAR_VIEW_TEXT.fr
    }

    function modularCount(value, copy) {
      return value === null || value === undefined ? copy.unknown : String(value)
    }

    function modularValue(value, copy) {
      if (value === null || value === undefined) return copy.unknown
      if (typeof value === 'string') return value || copy.none
      if (typeof value === 'number' || typeof value === 'boolean') return String(value)
      try { return JSON.stringify(value) } catch { return copy.unknown }
    }

    // Issue #52 : une date absolue suit la locale du panneau — le français est localisé
    // (Intl.DateTimeFormat, tag résolu fr / fr-FR / fr-CA…) ; les autres locales gardent
    // la valeur brute (comportement historique, aucune régression). Valeur manquante ou
    // invalide : repli sur modularValue (« Aucun » / « Inconnu »).
    function modularDateText(value, copy) {
      if (panelLocale !== 'fr' || value === null || value === undefined || value === '') return modularValue(value, copy)
      const formatted = panelDateText(value, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      return formatted === null ? modularValue(value, copy) : formatted
    }

    // Les codes reçus de l’hôte et les messages déjà enregistrés restent stables.
    const modularLabels = new Map([
      ['completed', 'Terminé'], ['human-stop', 'Arrêt demandé par l’utilisateur'],
      ['github', 'GitHub'], ['gitlab', 'GitLab'], ['outbox', 'Boîte d’envoi'],
      ['sendFailed', 'Échec de l’envoi'], ['delivery failed', 'La remise du message a échoué.'],
      ['executor', 'Exécution'], ['state', 'État enregistré'], ['worker', 'Session dédiée'],
      ['inline', 'Session courante'], ['sessionController unavailable for worker', 'Le service de session dédié est indisponible.'],
      ['worker assignment has changed', 'L’affectation à la session dédiée a changé.'],
      ['worker assignment is no longer active', 'L’affectation à la session dédiée a pris fin.'],
      ['legacy worker message has no provable assignment', 'Impossible de confirmer la destination de cet ancien message.'],
      ['state write lock timed out', 'Le délai d’attente de l’écriture a expiré. Réessayez.'],
    ])
    function modularLabel(value) {
      if (typeof value !== 'string') return value
      if (value.startsWith('worker busy: ')) return 'La session dédiée est occupée.'
      return modularLabels.get(value) || value
    }

    function modularProblem(problem, copy) {
      if (!problem || typeof problem !== 'object') return modularValue(modularLabel(problem), copy)
      const details = [problem.code, problem.detail, problem.message].filter(Boolean).map(modularLabel)
      return details.length ? [...new Set(details)].join(' · ') : modularValue(problem, copy)
    }

    function modularState(value, copy) {
      return (value && copy.states[value]) || value || copy.unknown
    }

    function ModularDraft({ draft, ticketId, copy, onSave, onClear, onReplace }) {
      const bodyValue = draft.value && typeof draft.value === 'object' && typeof draft.value.body === 'string'
      const plainText = typeof draft.value === 'string' || bodyValue
      const initial = typeof draft.value === 'string'
        ? draft.value
        : bodyValue ? draft.value.body : JSON.stringify(draft.value === undefined ? null : draft.value, null, 2)
      const storageKey = 'dsh-session-superagent:draft:' + String(ticketId || 'unknown')
      // Issue #88 : à la réouverture, une copie propre du cache suit le serveur ; une copie
      // modifiée conserve son texte ET sa révision de base. Si le serveur a avancé entre-temps,
      // conflit : les deux versions sont affichées et tout enregistrement ou effacement est
      // bloqué jusqu'à un choix explicite (adopter le serveur / garder le texte local).
      const readCache = () => {
        try {
          const stored = JSON.parse(globalThis.sessionStorage.getItem(storageKey) || 'null')
          if (!stored || typeof stored.body !== 'string') return null
          const base = Number.isInteger(stored.baseRevision) ? stored.baseRevision : stored.revision
          return { body: stored.body, base: Number.isInteger(base) ? base : null, clean: stored.clean === true }
        } catch { return null }
      }
      const [value, setValue] = useState(() => {
        const stored = readCache()
        if (!stored || stored.clean) return initial
        // Révision de base inconnue ou postérieure au serveur (anomale) : le serveur fait foi.
        if (stored.base === null || stored.base > draft.revision) return initial
        return stored.body
      })
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      // Issue #88 — ajoutés en fin de file des états de ce composant (régression AGENTS n°9) :
      const [comparison, setConflict] = useState(() => {
        const stored = readCache()
        if (!stored || stored.clean || stored.base === null || stored.base >= draft.revision) return null
        return { localText: stored.body, localRevision: stored.base, serverText: initial, serverRevision: draft.revision }
      })
      // La révision sur laquelle le texte affiché repose : c'est elle que l'enregistrement
      // transmet, pour que le serveur puisse encore détecter un écrasement (CAS 409).
      const [baseRevision, setBaseRevision] = useState(() => {
        const stored = readCache()
        if (stored && !stored.clean && stored.base !== null && stored.base <= draft.revision) return stored.base
        return draft.revision
      })
      const busyRef = useRef(false)
      const field = useRef(null)
      const previous = useRef({ text: initial, revision: draft.revision })
      const conflict = comparison?.kept ? null : comparison
      const replacing = comparison?.kept && !!onReplace
      const returnToDraft = useRef(false)
      // Le dialogue et son déclencheur peuvent disparaître pendant la
      // relecture, alors que le champ est encore désactivé par le formulaire.
      useEffect(() => {
        if (busy || replacing || !returnToDraft.current) return
        returnToDraft.current = false
        if (typeof document !== 'undefined' && document.activeElement === document.body) {
          focusIfConnected(field.current)
        }
      }, [busy, replacing])
      const restoreInput = () => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => field.current?.focus())
      }
      useEffect(() => {
        try {
          globalThis.sessionStorage.setItem(storageKey, JSON.stringify({
            ticketId, body: value, revision: draft.revision, baseRevision, clean: value === initial && !comparison,
          }))
        } catch {}
      }, [storageKey, ticketId, value, draft.revision, baseRevision, initial, comparison])
      useEffect(() => {
        const before = previous.current
        if (before.revision === draft.revision && before.text === initial) return
        previous.current = { text: initial, revision: draft.revision }
        // Une relecture peut survenir sans démontage, notamment après un refus 409.
        // Un texte accepté suit sa nouvelle base, même si le contenu n’a pas changé.
        if (value === initial || (!comparison && value === before.text)) {
          setValue(initial)
          setBaseRevision(draft.revision)
          setConflict(null)
          setError(null)
        } else if (draft.revision !== baseRevision) {
          setConflict({ localRevision: baseRevision, serverText: initial, serverRevision: draft.revision })
        }
      }, [initial, draft.revision])
      const dirty = value !== initial || draft.dirty === true || Boolean(comparison)
      const submit = async (replace) => {
        if (busyRef.current || !dirty || !onSave || conflict || replace !== Boolean(replacing)) return false
        if (replace && comparison.serverRevision !== draft.revision) return false
        let body = value
        if (!plainText) {
          try { body = JSON.parse(value) } catch {
            setError(copy.invalidJson)
            return false
          }
        }
        busyRef.current = true
        setBusy(true)
        setError(null)
        try {
          // Seule la confirmation explicite autorise la révision comparée.
          // Une modification plus récente sera encore refusée par le serveur.
          const revision = replace ? comparison.serverRevision : baseRevision
          returnToDraft.current = replace
          const result = await (replace ? onReplace : onSave)(body, { ticketId, body, revision })
          if (result === false) setError(copy.saveFailed)
          return result
        } catch (failure) {
          setError(String((failure && failure.message) || failure || copy.saveFailed))
          return false
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }
      const save = event => {
        event?.preventDefault?.()
        return submit(false)
      }
      const clear = async () => {
        if (busyRef.current || !onClear || conflict || replacing) return false
        busyRef.current = true
        setBusy(true)
        setError(null)
        try {
          const result = await onClear({ ticketId, revision: baseRevision, clear: true })
          if (result === false) setError(copy.clearFailed)
          else setValue('')
          return result
        } catch (failure) {
          setError(String((failure && failure.message) || failure || copy.clearFailed))
          return false
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }
      const adopt = () => h(ConfirmButton, {
        key: 'adopter-' + comparison.serverRevision,
        size: 'sm', variant: 'outline', label: copy.adoptServer, disabled: busy,
        confirmLabel: copy.adoptAction, cancelLabel: copy.cancel,
        title: copy.adoptServer, message: copy.adoptServerMessage, fallbackFocus: field,
        onConfirm: () => {
          if (comparison.serverRevision !== draft.revision) return false
          setValue(comparison.serverText)
          setBaseRevision(comparison.serverRevision)
          setConflict(null)
          setError(null)
          restoreInput()
          return true
        },
      })
      return h('form', { className: 'dt-form', onSubmit: save },
        // Issue #88 : en conflit, les deux versions sont affichées (le texte local dans la
        // zone de saisie, la version serveur ici) et tout enregistrement ou effacement est
        // bloqué jusqu'à un choix explicite. Adopter le serveur demande confirmation ;
        // garder le texte local ne déclenche aucune écriture à lui seul.
        conflict || replacing ? h('div', { className: conflict ? 'dt-banner dt-danger' : 'dt-banner', role: conflict ? 'alert' : 'status' },
          h('p', null, conflict ? copy.conflictMessage(comparison.localRevision, comparison.serverRevision) : copy.localKept),
          h('strong', null, copy.serverDraft(comparison.serverRevision)),
          h('div', { className: 'sa-draft-comparison', tabIndex: 0 }, comparison.serverText || copy.emptyDraft),
          conflict ? h('div', { className: 'dt-actions' },
            h(Btn, {
              size: 'sm', variant: 'primary', 'aria-label': copy.keepLocal, disabled: busy,
              onClick: () => {
                setError(null)
                setConflict({ ...comparison, kept: true })
                restoreInput()
              },
            }, copy.keepLocal),
            adopt()) : null) : null,
        conflict || replacing ? h('strong', { id: 'modular-draft-local' }, copy.localDraft(comparison.localRevision)) :
          h(KeyValues, { rows: [
            [copy.revision, modularCount(draft.revision, copy)],
            [copy.phase, modularState(draft.phase, copy)],
            [copy.dirty, draft.dirty === true ? copy.yes : draft.dirty === false ? copy.no : copy.unknown],
          ] }),
        h(Fields, { disabled: busy },
          h(Field, { id: 'modular-draft-body', label: copy.draftValue },
            h('textarea', {
              className: 'dt-textarea', rows: 6, value, spellCheck: false, ref: field, readOnly: Boolean(conflict),
              'aria-label': copy.draftValue, 'aria-describedby': conflict || replacing ? 'modular-draft-local' : undefined,
              onChange: (event) => { setError(null); setValue(event.target.value) },
            }))),
        replacing ? h('div', { className: 'dt-savebar' },
          error ? h('p', { className: 'dt-error', role: 'alert' }, error) : null,
          h('div', { className: 'dt-actions' },
            h(ConfirmButton, {
              key: 'remplacer-' + comparison.serverRevision,
              label: copy.replaceDraft, title: copy.replaceTitle, confirmLabel: copy.replaceAction,
              message: copy.replaceMessage(comparison.serverRevision), cancelLabel: copy.cancel,
              size: 'sm', variant: 'primary', disabled: busy, error, fallbackFocus: field,
              preventDismissOnBusy: true, busyHint: copy.replaceBusy, onConfirm: () => submit(true),
            }),
            adopt())) : h(SaveBar, {
          dirty, busy, error: conflict ? null : error, disabled: !onSave || Boolean(conflict),
          onDiscard: () => {
            if (conflict || replacing) return
            setError(null)
            setValue(initial)
            setBaseRevision(draft.revision)
            setConflict(null)
          },
          onSave: save, saveLabel: copy.save, discardLabel: copy.discard,
          status: dirty ? copy.unsaved : undefined, busyLabel: copy.saving,
        }),
        h('div', { className: 'dt-danger-zone' },
          h('span', { className: 'dt-hint' }, copy.draftValue + ' · ' + modularState(draft.phase, copy)),
          h(Btn, {
            size: 'sm', variant: 'outline', 'aria-label': copy.clear, disabled: busy || !onClear || Boolean(conflict) || replacing, onClick: clear,
          }, copy.clear)))
    }

    function ModularView({ data, actions, onAction, onOpenSession, section = null, search = '', onSearch, onClearSearch, pane = false, onOpenTriggers, hasWatchers }) {
      const source = data && typeof data === 'object' ? data : {}
      // Issue 149 : le serveur ne pose firstRun que pour un profil neuf lu avec succès
      // dont les routes sont montées — ici on distingue première utilisation (vide sain +
      // explication), réponse incomplète (collections null) et erreur de lecture (carte
      // d'erreur du panneau, hors de ce composant).
      const firstRun = source.firstRun === true
      const records = source.records && typeof source.records === 'object' ? source.records : {}
      const execution = source.execution && typeof source.execution === 'object' ? source.execution : {}
      const deployment = source.deployment && typeof source.deployment === 'object' ? source.deployment : {}
      const outbox = records.outbox && typeof records.outbox === 'object'
        ? records.outbox
        : (execution.outbox && typeof execution.outbox === 'object' ? execution.outbox : {})
      const copy = modularCopy(source.locale || panelLocale)
      const available = (name) => Boolean((actions && typeof actions[name] === 'function') || typeof onAction === 'function')
      const perform = (name, args = [], payload) => {
        if (actions && typeof actions[name] === 'function') return actions[name](...args)
        if (typeof onAction === 'function') return onAction(name, payload)
        return false
      }
      const current = execution.current && typeof execution.current === 'object' ? execution.current : null
      const assignment = execution.assignment && typeof execution.assignment === 'object' ? execution.assignment : null
      const currentTicketId = (current && current.id) || (assignment && assignment.ticketId) || null
      const draft = source.draft && typeof source.draft === 'object' ? source.draft : null
      const draftTicketId = (draft && (draft.ticketId || (draft.value && draft.value.ticketId))) || currentTicketId
        || (Array.isArray(records.records) && records.records[0] && records.records[0].id) || null
      const ticketRows = Array.isArray(records.records) ? records.records : []
      const healthRows = Array.isArray(deployment.health) ? deployment.health : []
      const outboxRows = Array.isArray(outbox.records) ? outbox.records : []
      const staleRows = Array.isArray(source.staleTickets) ? source.staleTickets : []
      const staleById = new Map()
      for (const row of staleRows) {
        if (row && row.ticketId) staleById.set(String(row.ticketId), row)
      }
      const [ticketFilter, setTicketFilter] = useState('all')
      const [selectedTicketId, setSelectedTicketId] = useState(null)
      // Issue #97 : en revenant d'un ticket, le focus retourne sur sa ligne si elle est
      // toujours là — le parcours clavier du volet de session ne doit pas perdre l'utilisateur.
      // Ajouté en fin de file des états de ce composant (régression AGENTS n°9).
      const [returnFocusTicketId, setReturnFocusTicketId] = useState(null)
      useEffect(() => {
        if (!returnFocusTicketId || selectedTicketId) return
        const root = typeof document !== 'undefined' ? document : null
        if (!root || typeof root.querySelector !== 'function') { setReturnFocusTicketId(null); return }
        const target = root.querySelector('[data-ticket-row="' + String(returnFocusTicketId).replace(/"/g, '\\"') + '"]')
        if (target && typeof target.focus === 'function') { try { target.focus() } catch {} }
        setReturnFocusTicketId(null)
      }, [returnFocusTicketId, selectedTicketId])
      const selectedTicket = ticketRows.find((record) => record && record.id === selectedTicketId) || null
      // Issue #97 : une rubrique n'est « active » que lorsque le sélecteur compact du
      // volet de session la désigne ; les autres restent montées mais masquées (saisie
      // conservée). Dans la page globale, section = null : aucune rubrique masquée.
      const inactive = (name) => section !== null && section !== name
      // Issue 146 : la recherche du panneau s'applique aussi ici — titre, dépôt et numéro,
      // combinée avec le filtre de statut. Le dépôt et le numéro sont extraits de
      // l'identifiant interne (ticket:forge:owner/repo#NN) tant que la projection ne les
      // porte pas directement ; le titre viendra avec la projection (issue 147).
      const needle = String(search || '').trim().toLowerCase()
      // Issue 147 : dépôt, numéro et titre d'un ticket — depuis les champs explicites de
      // la projection, sinon extraits de l'identifiant interne (ticket:forge:owner/repo#NN).
      const ticketPartsOf = (record) => {
        const id = String((record && record.id) || '')
        const match = /^ticket:[^:]+:(.+)#(\d+)$/.exec(id)
        const repo = (record && record.repo) ? String(record.repo) : (match ? match[1] : '')
        const number = (record && record.number !== undefined && record.number !== null && record.number !== '')
          ? String(record.number)
          : (match ? match[2] : '')
        return { id, repo, number, title: (record && record.title) ? String(record.title) : '' }
      }
      // Libellé principal : le titre de la forge ; à défaut un repère lisible (dépôt#numéro,
      // puis repère ordinal — les anciens tickets restent distinguables à l'écran comme
      // au clavier).
      const ticketLabelOf = (record, index) => {
        const parts = ticketPartsOf(record)
        if (parts.title) return parts.title
        if (parts.repo && parts.number) return parts.repo + '#' + parts.number
        return copy.ordinal + ' ' + (index + 1)
      }
      // Nom accessible : titre + référence — les homonymes et les tickets sans titre
      // restent distinguables à la lecture clavier.
      const ticketNameOf = (record, index) => {
        const parts = ticketPartsOf(record)
        const reference = parts.repo && parts.number ? parts.repo + '#' + parts.number : ''
        if (parts.title) return reference ? parts.title + ' — ' + reference : parts.title
        return reference || (copy.ordinal + ' ' + (index + 1))
      }
      const matchesSearch = (record) => {
        if (!needle) return true
        const parts = ticketPartsOf(record)
        return String(parts.title).toLowerCase().includes(needle)
          || parts.repo.toLowerCase().includes(needle)
          || (parts.number !== '' && parts.number.includes(needle.replace(/^#/, '')))
      }
      const visibleTickets = ticketRows.filter((record) => {
        if (!record) return false
        if (ticketFilter !== 'all' && record.status !== ticketFilter) return false
        return matchesSearch(record)
      })
      // Le périmé prime sur l’état d’origine : un « en cours » bloqué depuis 3 heures doit être visible comme tel.
      // Le texte réutilise directement le reason calculé côté serveur ; le front ne le reformule pas (pour éviter deux formulations divergentes).
      const stageProps = (status, ticketId) => {
        const stale = ticketId ? staleById.get(String(ticketId)) : null
        if (stale) return { state: 'warning', icon: 'clock', stale: true, staleReason: stale.reason || '' }
        return status === 'assigned'
          ? { state: 'ongoing', icon: 'refresh' }
          : status === 'waiting' ? { state: 'warning', icon: 'clock' }
            : status === 'ended' ? { state: 'idle', icon: 'stop' } : { state: 'idle', icon: 'inbox' }
      }
      const actionButtons = (ticketId, status) => {
        const canResume = Boolean(ticketId && status === 'ended' && available('resume'))
        const canStop = Boolean(ticketId && status && status !== 'ended' && available('stop'))
        return h(React.Fragment, null,
          h(Btn, {
            size: 'sm', variant: 'ghost', 'aria-label': copy.resume, disabled: !canResume,
            onClick: () => canResume ? perform('resume', [ticketId], { ticketId }) : false,
          }, copy.resume),
          h(ConfirmButton, {
            size: 'sm', variant: 'outline', label: copy.stop, confirmLabel: copy.stop, disabled: !canStop,
            title: copy.stopTitle, message: copy.stopMessage(ticketId),
            onConfirm: () => canStop ? perform('stop', [ticketId], { ticketId }) : false,
          }))
      }

      return h('div', { className: 'dt-column' },
        h(Section, { title: copy.records, count: modularCount(records.total, copy), hidden: inactive('records') },
          // Issue 146 : dans le volet de session la barre d'outils globale est masquée —
          // la recherche de Salles vit dans la vue elle-même, avec le filtre d'état juste
          // en dessous. Échap efface la saisie sans toucher au statut.
          pane ? h('div', { className: 'sa-modular-search', style: { margin: '0 0 8px' } },
            h(Input, {
              value: String(search || ''),
              placeholder: copy.searchPlaceholder,
              'aria-label': copy.searchPlaceholder,
              onChange: (e) => { if (onSearch) onSearch(e.target.value) },
              onKeyDown: (e) => { if (e && e.key === 'Escape' && onClearSearch) onClearSearch() },
            })) : null,
          h('div', { className: 'dt-filters', role: 'group', 'aria-label': copy.records }, ['all', 'open', 'assigned', 'waiting', 'ended'].map((key) =>
            h(Pill, {
              key, active: ticketFilter === key, 'aria-label': copy[key], 'aria-pressed': ticketFilter === key,
              onClick: () => { setTicketFilter(key); setSelectedTicketId(null) },
            }, copy[key] + ' ' + (key === 'all' ? modularCount(records.total, copy) : modularCount(records.counts && records.counts[key], copy))))),
          // Issue 146 : moyen d'effacer la saisie quand la recherche est active — le filtre
          // de statut n'est pas touché (les deux filtres se combinent, ils s'effacent séparément).
          needle && onClearSearch ? h('div', { className: 'dt-actions', style: { margin: '8px 0 0' } },
            h(Btn, { size: 'sm', variant: 'ghost', 'aria-label': copy.clearSearch, onClick: () => onClearSearch() }, copy.clearSearch)) : null,
          selectedTicket ? (() => {
            // Issue 147 : le détail reprend le titre comme libellé principal, avec le
            // dépôt et le numéro ; l'identifiant interne reste disponible pour le diagnostic.
            const parts = ticketPartsOf(selectedTicket)
            const selectedIndex = ticketRows.findIndex((row) => row && row.id === selectedTicket.id)
            return h('div', { className: 'dt-column' },
            h('div', { className: 'dt-page-head' },
              // Issue #97 : le retour depuis le détail mémorise la ligne à refocusser.
          h(Btn, { variant: 'ghost', size: 'sm', icon: h(Icon, { name: 'chevron-left' }), 'aria-label': copy.back, onClick: () => { setReturnFocusTicketId(selectedTicketId); setSelectedTicketId(null) } }, copy.back),
              h('h1', { className: 'dt-title' }, ticketLabelOf(selectedTicket, selectedIndex < 0 ? 0 : selectedIndex)),
              h(StageMark, { ...stageProps(selectedTicket.status, selectedTicket.id), label: modularState(selectedTicket.status, copy) })),
            h(KeyValues, { rows: [
              [copy.repository, parts.repo || copy.unknown],
              [copy.number, parts.number || copy.unknown],
              [copy.internalId, h('span', { className: 'dt-mono' }, selectedTicket.id)],
              ['Fil de discussion', h('span', { className: 'dt-mono' }, modularValue(selectedTicket.threadKey, copy))],
              [copy.session, selectedTicket.ownerSessionId ? h('span', null,
                h('span', { className: 'dt-mono' }, selectedTicket.ownerSessionId), ' ',
                h(Btn, { size: 'sm', variant: 'ghost', 'aria-label': copy.openSession, disabled: !onOpenSession, onClick: () => onOpenSession(selectedTicket.ownerSessionId) }, copy.openSession)) : modularValue(selectedTicket.ownerSessionId, copy)],
              [copy.assignment, modularValue(selectedTicket.assignmentId, copy)],
              [copy.workdir, h('span', { className: 'dt-mono' }, modularValue(selectedTicket.workdir, copy))],
              [copy.resumes, modularCount(selectedTicket.resumeCount, copy)],
              [copy.history, modularCount(selectedTicket.historyCount, copy)],
              [copy.createdAt, modularDateText(selectedTicket.createdAt, copy)],
              [copy.updatedAt, modularDateText(selectedTicket.updatedAt, copy)],
              [copy.endedAt, modularDateText(selectedTicket.endedAt, copy)],
              [copy.endReason, modularValue(modularLabel(selectedTicket.endReason), copy)],
            ] }),
            h('div', { className: 'dt-danger-zone' },
              h('span', { className: 'dt-hint' }, selectedTicket.id),
              h('div', { className: 'dt-ticket-actions' }, actionButtons(selectedTicket.id, selectedTicket.status))))
          })()
            // Issue 149 : première utilisation — explication de l'arrivée des tickets +
            // prochaine action (« Ouvrir les déclencheurs », simple changement d'onglet,
            // aucune requête d'écriture). Les états partiels gardent recordsUnknown.
            : firstRun && ticketRows.length === 0
              ? h('div', { key: 'modular-first-run' },
                h(Hint, null, hasWatchers ? copy.waitingForTickets : copy.firstRunRecords),
                !hasWatchers && h('div', { className: 'dt-actions' },
                  h(Btn, { size: 'sm', variant: 'primary', 'aria-label': copy.openTriggers, onClick: () => { if (onOpenTriggers) onOpenTriggers() } }, copy.openTriggers)))
              : records.records === null || records.records === undefined
              ? h(Hint, null, copy.recordsUnknown)
              : visibleTickets.length === 0
                ? h(Hint, null, ticketRows.length === 0 ? copy.recordsEmpty : copy.filterEmpty)
                : h('ul', { className: 'dt-list' }, visibleTickets.map((record, index) => {
                  const ticketId = record && record.id
                  // Issue 147 : le titre de la forge est le libellé principal ; l'identifiant
                  // technique reste disponible pour le diagnostic (info-bulle) et le nom
                  // accessible ; les anciens tickets sans titre gardent un repère lisible.
                  const ticketParts = ticketPartsOf(record)
                  return h('li', { key: ticketId || index, className: 'dt-row dt-ticket', 'data-state': record && record.status === 'assigned' ? 'ongoing' : 'idle' },
                    h('div', { className: 'dt-ticket-stage' }, h(StageMark, { ...stageProps(record && record.status, record && record.id), label: modularState(record && record.status, copy) })),
                    h('div', { className: 'dt-ticket-body' },
                      h('div', { className: 'dt-row-title' },
                        // Issue #97 : data-ticket-row = cible du focus de retour (parcours clavier).
                        h('button', { type: 'button', className: 'dt-open', 'data-ticket-row': ticketId || undefined, title: ticketId || copy.unknown, 'aria-label': ticketNameOf(record, index), onClick: () => setSelectedTicketId(ticketId) }, ticketLabelOf(record, index))),
                      h('div', { className: 'dt-row-meta' },
                        ticketParts.repo && ticketParts.number ? h('span', null, ticketParts.repo + '#' + ticketParts.number) : null,
                        h('span', null, (record && record.threadKey) || copy.unknown),
                        h('span', null, copy.resumes + ' ' + modularCount(record && record.resumeCount, copy)),
                        h('span', null, copy.history + ' ' + modularCount(record && record.historyCount, copy))),
                      h('div', { className: 'dt-ticket-actions' }, actionButtons(ticketId, record && record.status))))
                }))),

        h(Section, { title: copy.execution, count: modularCount(execution.activeCount, copy), hidden: inactive('execution') },
          h(Hint, null, copy.executionIntro),
          h('div', { className: 'dt-row-meta dt-status-line' },
            h('span', { className: 'dt-status-text', 'data-state': execution.paused === true ? 'warning' : current ? 'ongoing' : 'idle' },
              execution.paused === true ? copy.processingPaused
                : current || assignment ? copy.executorRunning : execution.total == null ? copy.executionUnknown : copy.executionIdle),
            h(LabelValue, { label: copy.running, value: modularCount(execution.running, copy) + ' / ' + modularCount(execution.maxWorkers, copy) }),
            h(LabelValue, { label: copy.queued, value: modularCount(execution.queued, copy) }),
            available('pauseProcessing') ? h(ConfirmButton, {
              variant: 'outline', size: 'sm', label: execution.paused === true ? copy.resumeProcessing : copy.pauseProcessing,
              confirmLabel: copy.confirm, title: execution.paused === true ? copy.resumeProcessing : copy.pauseProcessing,
              message: copy.pauseMessage,
              onConfirm: () => perform('pauseProcessing', [!execution.paused], { paused: !execution.paused }),
            }) : null),
          current || assignment || execution.total == null ? h(KeyValues, { rows: [
            [copy.currentTicket, current && current.id ? current.id : execution.total === null || execution.total === undefined ? copy.unknown : copy.none],
            [copy.assignment, assignment && assignment.id ? assignment.id : execution.total === null || execution.total === undefined ? copy.unknown : copy.none],
            [copy.session, assignment ? modularValue(assignment.sessionId, copy) : execution.total === 0 ? copy.none : copy.unknown],
            [copy.paused, execution.paused === true ? copy.yes : execution.paused === false ? copy.no : copy.unknown],
          ] }) : null,
          currentTicketId ? h('div', { className: 'dt-actions' }, actionButtons(currentTicketId, (current && current.status) || (assignment && assignment.status))) : null),

        h(Section, { title: copy.health, count: modularCount(deployment.counts && deployment.counts.total, copy), hidden: inactive('health') },
          h(KeyValues, { rows: [
            [copy.status, modularState(deployment.status, copy)],
            [copy.stateDir, modularValue(deployment.stateDir, copy)],
          ] }),
          deployment.problem !== null && deployment.problem !== undefined
            ? h('div', { className: 'dt-banner dt-danger' }, copy.problem + ': ' + modularProblem(deployment.problem, copy)) : null,
          deployment.health === null || deployment.health === undefined
            ? h(Hint, null, copy.healthUnknown)
            : healthRows.length === 0
              ? h(Hint, null, copy.healthEmpty)
              : h('ul', { className: 'dt-list' }, healthRows.map((entry, index) => h('li', {
                key: (entry && entry.name) || index, className: 'dt-row',
              },
                h('div', { className: 'dt-row-main' },
                  h('div', { className: 'dt-row-title' },
                    h(StateDot, { state: entry && entry.state === 'ready' ? 'done' : entry && entry.state === 'error' ? 'error' : entry && entry.state === 'starting' ? 'ongoing' : 'idle' }),
                    h('span', { className: 'dt-row-name' }, modularLabel(entry && entry.name) || copy.unknown),
                    h(Tag, { tone: entry && entry.state === 'error' ? 'danger' : entry && entry.state === 'ready' ? 'success' : 'outline' }, modularState(entry && entry.state, copy))),
                  h('div', { className: 'dt-row-meta' },
                    h('span', null, modularLabel(entry && (entry.code || entry.detail)) || copy.none),
                    entry && entry.at ? h('time', { dateTime: entry.at, title: entry.at }, entry.at) : null)))))),

        h(Section, {
          title: copy.outbox, count: modularCount(outbox.total, copy), hidden: inactive('outbox'),
          action: h(Btn, { size: 'sm', variant: 'outline', 'aria-label': copy.flush, disabled: !available('flush'), onClick: () => perform('flush') }, copy.flush),
        },
          h('div', { className: 'dt-row-meta sa-outbox-counts' }, ['pending', 'sending', 'sent', 'failed', 'gone'].map((key) =>
            h(Tag, { key, tone: key === 'failed' ? 'danger' : key === 'sent' ? 'success' : 'outline' },
              copy[key] + ' ' + modularCount(outbox.counts && outbox.counts[key], copy)))),
          outbox.records === null || outbox.records === undefined
            ? h(Hint, null, copy.outboxUnknown)
            : outboxRows.length === 0
              ? h(Hint, null, copy.outboxEmpty)
              : h('ul', { className: 'dt-list' }, outboxRows.map((message, index) => h('li', {
                key: (message && message.id) || index, className: 'dt-row',
              },
                h('div', { className: 'dt-row-main' },
                  h('div', { className: 'dt-row-title' },
                    h(StateDot, { state: message && message.status === 'failed' ? 'error' : message && message.status === 'sent' ? 'done' : message && message.status === 'sending' ? 'ongoing' : 'idle' }),
                    h('span', { className: 'dt-row-name' }, (message && message.id) || copy.unknown),
                    h(Tag, { tone: message && message.status === 'failed' ? 'danger' : message && message.status === 'sent' ? 'success' : 'outline' }, modularState(message && message.status, copy))),
                  h('div', { className: 'dt-row-meta' },
                    h('span', null, (message && message.ticketId) || copy.unknown),
                    h('span', null, copy.attempts + ' ' + modularCount(message && message.attempts, copy))),
                  message && message.lastError ? h('div', { className: 'dt-error', role: 'alert' }, modularLabel(message.lastError)) : null,
                  message && message.body ? h('div', { className: 'dt-row-quote', title: message.body }, message.body) : null))))),

        h(Section, { title: copy.draft, hidden: inactive('draft') },
          draft
            ? h(ModularDraft, {
              key: 'modular-draft-' + String(draftTicketId || 'unknown'), draft, ticketId: draftTicketId, copy,
              onSave: available('save') ? (body, context) => perform('save', [body, context], context) : null,
              onReplace: typeof actions?.replaceDraft === 'function' ? actions.replaceDraft : null,
              onClear: available('clear') ? (context) => perform('clear', [context], context) : null,
            })
            // Issue 149 : sans ticket il n'y a pas encore de brouillon — on le dit, au
            // lieu de « indisponible » qui ferait croire à une panne de lecture.
            : firstRun
              ? h(Hint, null, copy.firstRunDraft)
              : h(Hint, null, copy.draftUnknown)))
    }

// Comportement clavier du Modal officiel : Escape ferme + piège à focus Tab + le focus revient à l’élément déclencheur à la fermeture.
// Le portage n’avait repris que les styles ; le comportement a été ajouté ensuite (découvert le 2026-11-02 en comparant controls.tsx de l’officiel ligne à ligne).
// Nombre de Modals locaux ouverts : quand un Modal existe, Escape appartient au dialogue du sommet ; la capture de l’Orbit en dessous doit céder la place (W16).
// Un compteur au niveau du module plutôt qu’un hook ajouté à StatusOrbit, pour laisser inchangé son contrat de hooks pris par position.
    let localDialogDepth = 0
    const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
    function trapTab(event, dialog) {
      const items = [...dialog.querySelectorAll('*')].filter((element) => element.matches(FOCUSABLE))
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      const target = event.shiftKey ? last : first
      if (!target || !dialog.contains(active) || active === dialog || active === (event.shiftKey ? first : last)) {
        event.preventDefault()
        target.focus()
      }
    }

    /** Monter la fenêtre locale dans un portail extérieur au panneau. */
    function localModalHost() {
      if (typeof document === 'undefined' || !document.body) return null
      const host = document.body
      if (typeof host.appendChild !== 'function' || typeof host.contains !== 'function') return null
      return host
    }

    // Issue 151 : identifiant unique des descriptions de dialogue local — chaque Modal
    // relie sa description au lecteur d'écran (aria-describedby) sans collision quand
    // deux dialogues coexistent dans le même document.
    let modalDescriptionSerial = 0

    function Modal({ open, title, description, footer, className, children, onClose }) {
      const dialog = useRef(null)
      const restoreTo = useRef(null)
      const descriptionIdRef = useRef(null)
      if (descriptionIdRef.current === null) descriptionIdRef.current = 'dt-modal-desc-' + (++modalDescriptionSerial)
      // Comme dans controls.tsx de l’officiel : le rappel vit dans une ref — le re-rendu par polling du parent ne doit pas reconstruire l’effet et voler le focus dans la fenêtre.
      const close = useRef(onClose)
      close.current = onClose
      useEffect(() => {
        if (!open || typeof document === 'undefined') return undefined
        localDialogDepth += 1
        restoreTo.current = document.activeElement
        const timer = setTimeout(() => {
          const node = dialog.current
          if (!node) return
          const first = [...node.querySelectorAll('*')].filter((el) => el.matches(FOCUSABLE))[0]
          ;(first || node).focus()
        }, 0)
        const onKey = (event) => {
          if (event.key === 'Escape') {
            if (event.defaultPrevented) return
            event.preventDefault(); close.current(); return
          }
          if (event.key === 'Tab' && dialog.current) trapTab(event, dialog.current)
        }
        document.addEventListener('keydown', onKey)
        return () => {
          localDialogDepth = Math.max(0, localDialogDepth - 1)
          clearTimeout(timer)
          document.removeEventListener('keydown', onKey)
          const back = restoreTo.current
          if (back && typeof back.focus === 'function') { try { back.focus() } catch {} }
        }
      }, [open])
      if (!open) return null
      const root = h('div', { className: 'dt-modal-root' },
        h('div', { className: 'dt-modal-mask', role: 'presentation', onClick: onClose }),
        h('div', {
          ref: dialog, tabIndex: -1,
          className: cx('dt-modal', className), role: 'dialog', 'aria-modal': 'true',
          'aria-label': typeof title === 'string' ? title : undefined,
          // Issue 151 : la description est lue par le lecteur d'écran même sans survol.
          'aria-describedby': description ? descriptionIdRef.current : undefined,
        },
          h('div', { className: 'dt-modal-header' },
            h('span', { className: 'dt-title' }, title),
            h('button', { type: 'button', className: 'dt-modal-close', onClick: onClose, 'aria-label': 'Fermer' }, h(Icon, { name: 'close' }))),
          description ? h('p', { className: 'dt-modal-description', id: descriptionIdRef.current }, description) : null,
          children !== undefined && children !== null ? h('div', { className: 'dt-modal-body' }, children) : null,
          footer !== undefined ? h('div', { className: 'dt-modal-footer' }, footer) : null))
// Issue #35 : la couche de confirmation est portée (portal) vers le body — les ancêtres du dock avec transform/contain ne peuvent plus la rogner.
// Quand createPortal est indisponible (ancien hôte / sans DOM), on revient au rendu en ligne : sémantique strictement identique à avant.
      const host = localCreatePortal ? localModalHost() : null
      return host ? localCreatePortal(root, host) : root
    }

    const PanelModal = hostUi ? hostUi.Modal : Modal

    /** La confirmation doit rester montée lorsque la fermeture du menu Orbit détruit son déclencheur. */
    function ConfirmDialog({ open, disabled = false, label, confirmLabel = 'Confirmer', cancelLabel = 'Annuler', title = confirmLabel, message, onConfirm, onClose, modalContext = 'panel', ButtonComponent = Btn, danger = true, preventDismissOnBusy = false, error = null, busyLabel = confirmLabel, busyHint = 'Installation en cours. Vous pourrez fermer cette fenêtre une fois l’installation terminée.' }) {
      const [busy, setBusy] = useState(false)
      const busyRef = useRef(false)
      const dismiss = () => {
        if (preventDismissOnBusy && (busy || busyRef.current)) return false
        onClose()
        return true
      }
      const confirm = async () => {
        if (busyRef.current || disabled) return false
        busyRef.current = true
        setBusy(true)
        try {
          const done = await onConfirm()
          if (done) onClose()
          return done
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }
      const ModalView = modalContext === 'orbit' ? Modal : PanelModal
      const feedback = error || (preventDismissOnBusy && busy)
        ? h(React.Fragment, null,
          error ? h('div', { className: 'dt-error sa-confirm-error', role: 'alert' }, error) : null,
          preventDismissOnBusy && busy ? h(Hint, null, busyHint) : null)
        : null
      return h(ModalView, {
        open, className: ModalView === Modal ? undefined : 'sa-target-dialog',
        title,
        description: message || ('Exécuter l’action « ' + label + ' » ?'),
        onClose: dismiss,
        footer: h(React.Fragment, null,
          h(ButtonComponent, { variant: 'ghost', disabled: preventDismissOnBusy && busy, onClick: dismiss }, cancelLabel),
          h(ButtonComponent, {
            variant: 'primary',
            className: cx(danger && 'dt-danger', busy && 'dt-btn-busy'),
            disabled: busy || disabled,
            'aria-label': confirmLabel,
            'aria-busy': busy ? 'true' : undefined,
            onClick: confirm,
          }, busy ? busyLabel : confirmLabel)),
      }, feedback)
    }

    /** Utiliser le même dialogue pour les opérations de confirmation de la page et du menu. */
    function ConfirmButton({ label, confirmLabel = 'Confirmer', cancelLabel = 'Annuler', title = confirmLabel, message, onConfirm, variant = 'ghost', icon, size, disabled = false, modalContext = 'panel', ButtonComponent = Btn, danger = true, preventDismissOnBusy = false, error = null, busyLabel = confirmLabel, busyHint, onOpen, watcher, fallbackFocus }) {
      const [open, setOpen] = useState(false)
      const opening = useRef(null)
      const close = useCallback(() => {
        opening.current = null
        setOpen(false)
        // Le dialogue DSH tente de revenir au déclencheur. S’il est
        // désactivé ou retiré, rendre le focus à la liste du même panneau.
        if (fallbackFocus && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => {
          if (document.activeElement === document.body) focusIfConnected(fallbackFocus.current)
        })
      }, [fallbackFocus])
      // Une relecture ne peut pas donner un autre sens au bouton déjà ouvert.
      const changed = open && opening.current && changedTarget(opening.current, watcher)
      return h(React.Fragment, null,
        h(ButtonComponent, {
          ...(watcher ? watcherAction(watcher, label) : {}),
          variant,
          size,
          icon,
          'aria-label': label,
          'aria-haspopup': 'dialog', ...(disabled ? { disabled: true } : {}),
          onClick: () => {
            if (disabled) return
            if (typeof onOpen === 'function') onOpen()
            if (watcher) opening.current = {
              id: watcherId(watcher), createdAt: watcher.createdAt, actionRevision: watcher.actionRevision, message,
            }
            setOpen(true)
          },
        }, label),
        h(ConfirmDialog, { open, disabled: disabled || Boolean(changed), label, confirmLabel, cancelLabel, title,
          message: opening.current?.message || message, onConfirm, onClose: close, modalContext, ButtonComponent, danger, preventDismissOnBusy,
          error: changed ? changedAction : error, busyLabel, busyHint }))
    }

    const watcherRepoSpec = (watcher) => {
      const prefix = watcher?.provider === 'gitee' || watcher?.provider === 'gitlab' ? watcher.provider + ':' : ''
      // Un groupe public peut porter exactement le nom d’une instance configurée.
      if (prefix === 'gitlab:' && (!watcher.host || watcher.host === 'gitlab.com') && watcher.repo?.split('/').length > 2) {
        return 'gitlab://gitlab.com/' + watcher.repo
      }
      const host = watcher?.provider === 'gitlab' && watcher?.host ? watcher.host + '/' : ''
      return prefix + host + (watcher?.repo || '')
    }
    const watcherKeyOf = (watcher) => watcher?.id || (watcher?.kind === 'repository' ? 'repo:' : watcher?.kind === 'pr' ? 'pr:' : '') + watcherRepoSpec(watcher) + '#' + (watcher?.sessionId || '')
    const watcherId = watcherKeyOf
    const actionTarget = w => ({
      id: watcherId(w), createdAt: w.createdAt, expectedActionRevision: w.actionRevision,
    })
    const changedTarget = (before, now) => !now || watcherId(before) !== watcherId(now)
      || before.createdAt !== now.createdAt || before.actionRevision !== now.actionRevision
    const staleAction = 'Actualisez la liste avant de modifier un suivi.'
    const staleConfirm = 'Suppression indisponible. Cliquez sur « Annuler », puis sur « Réessayer » dans la liste.'
    const changedAction = 'Ce suivi a changé. Annulez puis vérifiez ses réglages avant de le supprimer.'
    // Rappeler la destination sans recopier une URL contenant des identifiants.
    function repositoryTarget(input, sessionId, watchers, current, sessionName) {
      const raw = String(input || '').trim().replace(/\/+$/, '').replace(/\.git$/i, '')
      const safe = raw.replace(/^https?:\/\//i, '')
      const target = /^[\w.:-]+(?:\/[\w.-]+)+$/.test(safe) ? safe : ''
      const spec = target.replace(/^github:/i, '')
      const existing = current || (target && watchers.find(w => watcherRepoSpec(w) === spec || watcherAddress(w) === target))
      const destination = existing ? watcherAddress(existing)
        : /^[\w.-]+\/[\w.-]+$/.test(spec) ? 'github.com/' + spec : target || 'Dépôt à préciser'
      const related = existing ? watchers.filter(w => watcherAddress(w) === destination) : []
      const otherCount = related.filter(w => w !== current).length
      const label = [destination, sessionId ? (sessionName ? sessionName + ' · ' : '') + 'Session ' + sessionId : 'Session à choisir',
        otherCount ? otherCount + panelPlural(otherCount, ' autre suivi sur ce dépôt', ' autres suivis sur ce dépôt') : null].filter(Boolean).join(' · ')
      // Transmettre seulement la forge au simulateur, jamais le dépôt ou la session.
      const host = raw.match(/^https?:\/\/([^/]+)\//i)?.[1]?.toLowerCase()
      // Les instances personnalisées admises par le serveur sont toutes GitLab.
      // La liste des sondes peut être vide avant la première veille. Le serveur
      // reste seul chargé de vérifier l’hôte au moment de la création.
      const gitlab = /^gitlab\s*[:\uff1a]/i.test(raw) || (host && /^[\w.-]+(?::\d+)?$/.test(host)
        && !/(^|\.)(github|gitee)\.com$/i.test(host))
      const provider = existing?.provider || (gitlab ? 'gitlab' : 'github')
      return { label, destination, otherCount, provider, noIssues: related.some(w => w.repoAccess?.hasIssues === false), sessionId, sessionName,
        ...(current ? { id: watcherId(current), createdAt: current.createdAt, address: watcherRepoSpec(current) } : {}) }
    }
    const orbitActionKey = (w, action) => JSON.stringify([watcherId(w), action])
    const short = (value, width = 19) => (typeof value === 'string' && value.length > width ? value.slice(0, width - 1) + '…' : (value ?? '—'))
    const when = (iso) => (typeof iso === 'string' ? iso.replace('T', ' ').replace('Z', '').slice(5, 19) : '—')

    // Indicateur de l’en-tête de session
    // La géométrie reste fixe. Un point vert en orbite signale une veille active,
    // un point orange sur un anneau en pointillé une pause, un point rouge pulsant
    // une erreur. L’infobulle native contient le texte pour laisser la place au titre.
    // Indicateur de la barre de saisie
    // Un seul anneau représente la machine. Chaque satellite correspond à une veille
    // de session. Le vert indique une veille active, l’orange une pause et le rouge
    // un échec de la dernière interrogation. L’infobulle native résume l’état en
    // une ligne. Un clic sur l’icône ouvre le panneau détaillé.
    /** Accepter les horaires de nuit qui traversent minuit. */
    function inWindowNow(hours) {
      const segments = String(hours || '').split(/[,;]/).map((segment) => segment.trim())
      if (segments.some((segment) => !segment)) return null
      const parsed = []
      for (const segment of segments) {
        const match = segment.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/)
        if (!match) return null
        const parts = match.slice(1).map(Number)
        if (parts[0] > 23 || parts[2] > 23 || parts[1] > 59 || parts[3] > 59) return null
        parsed.push({ from: parts[0] * 60 + parts[1], to: parts[2] * 60 + parts[3] })
      }
      const now = new Date()
      const current = now.getHours() * 60 + now.getMinutes()
      return parsed.some(({ from, to }) => from === to
        ? true
        : from < to ? current >= from && current < to : current >= from || current < to)
    }

    const migrationPending = w => w?.enabled === false && w.migrationPending === true
    const migrationTitle = 'Migration à vérifier'
    const migrationHelp = 'Comparez le dépôt et la session dans Desktop et Web avant de reprendre ce suivi.'
    const migrationSteps = () => h('details', null,
      h('summary', null, 'Comment terminer la migration ?'),
      h('div', null, 'Vérifiez aussi la forge. En cas de doublon, choisissez le profil qui doit prévenir la session. En cas de doute, gardez le suivi suspendu.'),
      h('div', null, 'Consultez le guide docs/migration-etat.fr.md du plugin. Après correction, arrêtez les deux profils et utilisez le script local scripts/migrer-etat.mjs pour simuler puis appliquer la migration.'),
      h('div', null, 'Au redémarrage, vérifiez la destination avant de reprendre le suivi.'))
    const pauseHelp = w => migrationPending(w) ? migrationTitle + '. ' + migrationHelp : resumeBeforePoll

    function orbitStateOf(w) {
      if (!w || migrationPending(w)) return 'paused'
      if (w.lastError && !/HTTP 304|304 Not Modified/i.test(String(w.lastError))) return 'error'
      if (w.poll && POLL_STALE_TEXT()[w.poll]) return 'error'
      if (w.enabled === false) return 'paused'
      if (w.activeHours && inWindowNow(w.activeHours) === false) return 'dormant'
      return 'active'
    }

    const SAT_COLOR = {
      active: 'var(--dsw-alias-state-success-primary)',
      paused: 'var(--dsw-alias-state-warn-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      dormant: 'var(--dsw-alias-label-caption)',
    }
    const STATE_TEXT = localizedDefinition(() => ({ active: 'Suivi actif', paused: 'Suspendu', error: 'En erreur', dormant: 'Hors plage horaire' }))

    /** Respecter la préférence système de réduction des animations. */
    const prefersReducedMotion = () => {
      try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false }
    }

    function OrbitMark(props) {
      const watchers = props.watchers || []
      const shown = watchers.slice(0, 6)
      const states = watchers.map(orbitStateOf)
      const anyActive = states.indexOf('active') >= 0
      // Sans veille, garder un anneau gris pour indiquer que la machine est
      // au repos et que le plugin reste disponible.
      const empty = states.length === 0
      const ringColor = empty
        ? 'currentColor'
        : states.indexOf('error') >= 0
          ? SAT_COLOR.error
          : anyActive ? SAT_COLOR.active : states.indexOf('dormant') >= 0 ? SAT_COLOR.dormant : SAT_COLOR.paused
      const dashed = states.indexOf('paused') >= 0
      const still = prefersReducedMotion()

      const dots = shown.map((w, i) => {
        const angle = (i / Math.max(shown.length, 1)) * Math.PI * 2 - Math.PI / 2
        const state = orbitStateOf(w)
        return h('circle', {
          key: String(w.repo || '') + '#' + String(w.sessionId || i),
          cx: 8 + Math.cos(angle) * 6.1,
          cy: 8 + Math.sin(angle) * 6.1,
          r: shown.length > 3 ? 1.75 : 2.05,
          fill: SAT_COLOR[state],
        }, state === 'error' && !still
          ? h('animate', { attributeName: 'opacity', values: '1;.3;1', dur: '1.6s', repeatCount: 'indefinite' })
          : null)
      })

      const spin = anyActive && !still
        ? h('animateTransform', {
          attributeName: 'transform', type: 'rotate',
          from: '0 8 8', to: '360 8 8', dur: '6s', repeatCount: 'indefinite',
        })
        : null
      const breathe = anyActive && !still
        ? h('animate', { attributeName: 'opacity', values: '.95;.45;.95', dur: '2.6s', repeatCount: 'indefinite' })
        : null

      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true',
        style: { overflow: 'visible' },
      },
        h('circle', {
          cx: 8, cy: 8, r: 6.1, fill: 'none', stroke: ringColor, strokeWidth: 1.1,
          strokeDasharray: dashed ? '2.2 1.9' : undefined,
          opacity: empty ? 0.38 : 0.9,
        }, breathe),
        h('g', null, spin, dots))
    }

    const WHALE_PATH = 'M48.8354 10.0479C48.3232 9.79199 48.1025 10.2798 47.8032 10.5278C47.7007 10.6079 47.6143 10.7119 47.5273 10.8076C46.7793 11.624 45.9048 12.1597 44.7622 12.0957C43.0923 12 41.666 12.5356 40.4058 13.8398C40.1377 12.2319 39.2476 11.272 37.8926 10.6558C37.1836 10.3359 36.4668 10.0156 35.9702 9.31982C35.6235 8.82373 35.5293 8.27197 35.356 7.72754C35.2456 7.3999 35.1353 7.06396 34.7651 7.00781C34.3633 6.94385 34.2056 7.2876 34.0479 7.57568C33.418 8.75195 33.1733 10.0479 33.1973 11.3599C33.2524 14.312 34.4736 16.6641 36.8999 18.3359C37.1758 18.5278 37.2466 18.7197 37.1597 19C36.9946 19.5757 36.7974 20.1357 36.624 20.7119C36.5137 21.0801 36.3486 21.1597 35.9624 21C34.6309 20.4321 33.481 19.5918 32.4644 18.5757C30.7393 16.8721 29.1792 14.9917 27.2334 13.52C26.7764 13.1758 26.3193 12.856 25.8467 12.5518C23.8618 10.584 26.1069 8.96777 26.627 8.77588C27.1704 8.57568 26.8159 7.8877 25.0591 7.896C23.3022 7.90381 21.6953 8.50391 19.647 9.30371C19.3477 9.42383 19.0322 9.51172 18.7095 9.58398C16.8501 9.22363 14.9199 9.14355 12.9033 9.37598C9.10596 9.80762 6.07275 11.6396 3.84326 14.7681C1.16455 18.5278 0.53418 22.7998 1.30664 27.2559C2.11768 31.9521 4.46582 35.8398 8.07373 38.8799C11.8159 42.0322 16.1255 43.5762 21.041 43.2803C24.0269 43.104 27.3516 42.6963 31.1016 39.4561C32.0469 39.936 33.0396 40.1279 34.686 40.272C35.9546 40.3921 37.1758 40.208 38.1211 40.0078C39.6021 39.688 39.4995 38.2881 38.9639 38.0322C34.623 35.9678 35.5762 36.8081 34.71 36.1279C36.9155 33.4639 40.2402 30.6958 41.54 21.728C41.6426 21.0161 41.5557 20.5679 41.54 19.9917C41.5322 19.6396 41.6108 19.5039 42.0049 19.4639C43.0923 19.3359 44.1479 19.0317 45.1167 18.4878C47.9292 16.9199 49.064 14.3438 49.3315 11.2559C49.3711 10.7837 49.3237 10.2959 48.8354 10.0479ZM32.6064 27.8799C32.2046 28.0479 31.8027 28.1919 31.4165 28.208C30.8179 28.2397 30.1641 27.9922 29.8096 27.688C29.2583 27.2158 28.8643 26.9521 28.6987 26.1279C28.6279 25.7759 28.6675 25.2319 28.7305 24.9199C28.8721 24.248 28.7144 23.8159 28.2495 23.4238C27.8716 23.104 27.3911 23.0161 26.8633 23.0161C26.666 23.0161 26.4849 22.9277 26.3511 22.856C26.1304 22.7441 25.9492 22.4639 26.1226 22.1201C26.1777 22.0078 26.4458 21.7358 26.5088 21.688C27.2256 21.272 28.0527 21.4077 28.8169 21.7197C29.5259 22.0161 30.0615 22.5601 30.834 23.3281C31.6216 24.2559 31.7632 24.5117 32.2124 25.208C32.5669 25.752 32.8901 26.312 33.1104 26.9521C33.2446 27.3521 33.0713 27.6802 32.6064 27.8799Z'

    function DeepSeekWhaleMark(props = {}) {
      const size = Number(props.size) || 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 50 50', fill: 'none',
        'aria-hidden': 'true', style: { overflow: 'visible' },
      }, h('path', {
        d: WHALE_PATH, fill: 'none', stroke: 'currentColor',
        strokeWidth: 2.8, strokeLinejoin: 'round', strokeLinecap: 'round',
      }))
    }

    const notedOnce = new Set()
    /** Consigner chaque diagnostic une seule fois par chargement de page, même après plusieurs interrogations. */
    function noteOnce(key, value) {
      if (notedOnce.has(key)) return
      notedOnce.add(key)
      note(key, value)
    }

    function note(key, value) {
      try { fetch(BASE + '/client-note?key=' + encodeURIComponent(key) + '&value=' + encodeURIComponent(String(value || ''))).catch(() => {}) } catch {}
    }

    // Une commande doit toujours donner l’identifiant intégral, y compris si
    // le panneau ne montre plus l’autre session au moment de la confirmation.
    const sessionReference = id => String(id || '—')
    // Réserver les abréviations aux listes et aux aperçus sans homonyme.
    const sessionLabels = watchers => {
      const byId = new Map()
      const used = new Set()
      const clashes = new Set()
      for (const { sessionId } of watchers) {
        if (byId.has(sessionId)) continue
        const core = sessionReference(sessionId).replace(/^session-/, '')
        const tag = core.length > 16 ? core.slice(0, 8) + '…' + core.slice(-4) : core
        if (used.has(tag)) clashes.add(tag)
        used.add(tag)
        byId.set(sessionId, tag)
      }
      return id => {
        const tag = byId.get(id)
        return tag && !clashes.has(tag) && !byId.has(tag) ? tag : sessionReference(id)
      }
    }
    const watcherHost = w => w.host || ({ gitlab: 'gitlab.com', gitee: 'gitee.com' }[w.provider] || 'github.com')
    const watcherAddress = w => watcherHost(w) + '/' + w.repo
    const watcherKind = w => w.kind === 'repository' ? 'Dépôt entier' : w.kind === 'pr' ? 'Demandes de fusion' : 'Tickets'
    const watcherTarget = w => [
      watcherAddress(w), watcherKind(w), w.title || 'Session sans titre', sessionReference(w.sessionId),
    ].map(displayExternal).join(' · ')
    const resumeBeforePoll = 'Reprenez ce suivi avant de le vérifier.'
    const watcherAction = (w, label, explanation) => {
      const description = watcherTarget(w) + (explanation ? '. ' + explanation : '')
      return { title: label + ' · ' + description, 'aria-description': description }
    }

    // Issue 151 : la confirmation de suppression nomme le dépôt, le type de suivi et la
    // session cible — avec la référence d'identifiant quand le nom ne suffit pas (titre
    // absent, ou deux sessions qui partagent le même titre). Deux suivis du même dépôt
    // venant de deux sessions se distinguent enfin à la lecture. Le retour à la ligne est
    // rendu grâce à white-space: pre-line sur .dt-modal-description (dialogue local) ; le
    // dialogue natif de l'hôte reçoit le même message sans changement de structure.
    const deleteConfirmMessage = (w) => {
      const repo = watcherAddress(w)
      const kind = w?.kind === 'repository' ? 'activité du dépôt' : String((w && w.kind) || '').toLowerCase() === 'pr' ? 'PR' : 'tickets'
      const title = String((w && w.title) || '').trim()
      const tag = sessionReference(w && w.sessionId)
      const session = title
        ? 'session « ' + title + ' » (#' + tag + ')'
        : 'session ' + tag
      return ('Supprimer le suivi ' + repo + ' (' + kind + ') ?\nCible · ' + session + '.\nSeul ce suivi est retiré. Les autres suivis du même dépôt restent en place.')
    }

    /** Compresse les filtres en une ligne lisible ; une configuration vide renvoie une chaîne vide. */
    const filterText = (f) => {
      if (!f) return ''
      const parts = []
      if (f.labels && f.labels.length) parts.push('Étiquettes : ' + f.labels.join(','))
      if (f.ignoreLabels && f.ignoreLabels.length) parts.push('Étiquettes exclues : ' + f.ignoreLabels.join(','))
      if (f.onlyAssigned) parts.push(f.assignee ? 'Uniquement les éléments attribués à @' + f.assignee : 'Uniquement les éléments attribués')
      if (f.onlyNewComments) parts.push('Nouveaux commentaires uniquement')
      if (f.allowAuthors && f.allowAuthors.length) parts.push('Auteurs : ' + f.allowAuthors.join(','))
      return parts.join(' · ')
    }

    /** Limiter l’affichage du chemin aux deux derniers segments. */
    const pathTail = (value) => String(value || '')
      .split(String.fromCharCode(92)).join('/')
      .split('/').filter(Boolean).slice(-2).join('/')

    /** Montrer la dernière copie de travail utilisée lorsque l’exécution isolée est activée. */
    const isolationText = (w) => {
      if (!w || !w.isolated) return ''
      return 'Exécution isolée · ' + (pathTail(w.lastWorktree) || pathTail(w.workdir) || 'Aucune copie de travail créée')
    }

    const DEFER_LABELS = {
      'active-hours': 'Hors des plages actives',
      'session-on-disk': 'Session à rouvrir', 'session-missing': 'Session introuvable',
      'session-unknown': 'État de la session inconnu', 'agents-unavailable': 'Agents indisponibles',
      'comments-incomplete': 'Lecture des commentaires en cours', truncated: 'Lecture incomplète',
      'etag-stale': 'Actualisation à vérifier', timeout: 'Délai dépassé', backoff: 'Nouvelle tentative différée',
      admission: 'Réveil en attente', auth: 'Connexion à vérifier', permission: 'Accès refusé',
      notfound: 'Dépôt introuvable', network: 'Connexion interrompue', gateway: 'Service indisponible',
      ratelimit: 'Limite de requêtes atteinte', quota: 'Quota presque épuisé',
      unchanged: 'Aucun changement',
      observe: 'Observation seule',
      'cap-session': 'Limite de la session atteinte',
      'cap-watcher': 'Limite du suivi atteinte',
      busy: 'Session occupée',
    }

    const wakePrefix = /^(?:wake|échec du réveil)\s*:\s*/iu
    // Les historiques anciens contiennent des codes et des formulations de l’hôte.
    // Ne jamais traduire les champs du contrat ni le texte d’un ticket.
    function wakeDecision(item) {
      if (item.ok) return { state: 'done', icon: 'decision', label: 'Réveil effectué', reason: '' }
      const raw = String(item.reason || '').trim().replace(wakePrefix, '')
      if (raw === 'observe') return { state: 'idle', icon: 'clock', label: 'Observation seule (sans réveil)', reason: '' }
      const pending = reason => ({ state: 'idle', icon: 'clock', label: 'En attente', pending: true, reason })
      if (/^(?:queued|pending|admission)$/iu.test(raw)) return pending('Demande dans la file d’attente')
      if (/^(?:(?:agent |session )?busy\b|running\b|idle\b)/iu.test(raw)) return pending('Session occupée')
      if (/^(?:session (?:dédiée )?occupée(?:\s|[.,:]|$)|en attente\b|Sous-tâches en cours|L’hôte a dépassé le délai de vérification des sous-tâches)/iu.test(raw)) {
        return pending(raw.replace(/ (?:\([^)]+\)|· \w+)/, ''))
      }
      if (Object.hasOwn(DEFER_LABELS, raw)) {
        return { state: 'idle', icon: 'clock', label: 'Ignoré', reason: DEFER_LABELS[raw] }
      }
      const reason = /^session not live$/i.test(raw) ? 'Session indisponible'
        : /^throw:|\p{Script=Han}/iu.test(raw) ? 'DSH n’a pas pu remettre le message à la session.'
          : raw || 'Motif inconnu'
      return { state: 'warning', icon: 'alert', label: 'Échec du réveil', reason }
    }

    function latestDecision(w) {
      const list = Array.isArray(w?.history) ? w.history : []
      const last = list.reduce((latest, item) => {
        if (!item || !Number.isFinite(journalInstant(item.at))) return latest
        return !latest || journalInstant(item.at) >= journalInstant(latest.at) ? item : latest
      }, null)
      return !last || journalInstant(w.lastWake) > journalInstant(last.at) ? null : last
    }

    /** Résumer le résultat du dernier réveil. */
    const historyText = w => {
      const last = latestDecision(w)
      if (!last) return ''
      const decision = wakeDecision(last)
      const title = last.ok ? 'Dernier réveil' : decision.state === 'warning' ? 'Échec du dernier réveil' : decision.label
      const nums = (last.numbers || []).map(n => journalPrefix(w) + n).join(' ')
      return title + (nums ? ' : ' + nums : '') + ' · ' + ageText(last.at)
    }

    /** Distinguer la notification livrée de l’action confirmée par la session. */
    const receiptText = (w) => {
      const r = w && w.receipt
      if (!r || !r.state) return ''
      if (r.state === 'delivered-working') return 'Transmis · traitement en cours ' + ageText(r.since)
      if (r.state === 'delivered-waiting') return 'En attente de réponse · message remis ' + ageText(r.since)
      if (r.state === 'acked') return r.since ? 'Réponse reçue ' + ageText(r.since) : 'Réponse reçue'
      if (r.state === 'not-delivered') return 'Message non remis'
      return ''
    }

    // nextAt borne les passages automatiques. Seul nextPollAt tient aussi
    // compte de l’intervalle choisi. Les relevés manuels restent indépendants.
    const plannedPollText = w => {
      if (!w || w.enabled === false || !w.nextPollAt) return ''
      const time = panelDateText(w.nextPollAt, { dateStyle: 'short', timeStyle: 'medium' })
      return time ? 'Prochaine vérification estimée · ' + time : ''
    }
    const deferredText = w => {
      if (!w || w.enabled === false) return ''
      const raw = String(w.lastDeferred || '').trim()
      if (/\p{Script=Han}/u.test(raw)) return 'Ancienne information de suivi. Relancez une vérification.'
      // Ancien texte conservé dans les profils existants. L’historique reste intact.
      const reason = raw.replace(/^(Quota (?:de la forge|GitHub|GitLab|Gitee) atteint\.) Nouvelle tentative dans (\d+) s(?: selon Retry-After)?\.$/,
        '$1 Délai minimal de $2 s.')
      if (!(Date.parse(w.nextAt) > Date.now())) return reason
      return reason.replace(/^(Quota (?:de la forge|GitHub|GitLab|Gitee) atteint\.) Délai minimal de \d+ s\.$/,
        '$1 « Vérifier maintenant » relance la lecture sans attendre.')
    }
    const backoffText = (w) => {
      if (!w || w.enabled === false || !w.nextAt) return ''
      const left = Date.parse(w.nextAt) - Date.now()
      if (!isFinite(left) || left <= 0) return ''
      const seconds = Math.ceil(left / 1000)
      const minutes = Math.floor(seconds / 60)
      const duration = [minutes && minutes + ' min', seconds % 60 && seconds % 60 + ' s']
      return 'Délai restant · ' + duration.filter(Boolean).join(' ')
    }

    // Une réponse 304 conserve la même liste. Actualiser le décompte local
    // jusqu’à la dernière échéance visible, sans relancer la lecture réseau.
    function useWaitClock(rows, refresh) {
      const now = Date.now()
      const deadline = (rows || []).reduce((last, w) => {
        if (w.enabled === false || !w.nextAt) return last
        const until = Date.parse(w.nextAt)
        return until > now && until > last ? until : last
      }, 0)
      useEffect(() => {
        if (!deadline) return
        const timer = setInterval(() => {
          if (Date.now() >= deadline) clearInterval(timer)
          refresh(current => Array.isArray(current) ? current.slice() : { ...current })
        }, 1000)
        return () => clearInterval(timer)
      }, [deadline, refresh])
    }

    /** Indiquer la prochaine lecture à partir de la planification ou du dernier passage. */
    const nextPollText = (w) => {
      if (!w || w.enabled === false) return ''
      if (w.nextPollAt) return plannedPollText(w)
      if (!w.lastPoll || !w.intervalSec || w.nextAt) return ''
      const next = Date.parse(w.lastPoll) + Number(w.intervalSec) * 1000
      const left = next - Date.now()
      if (!isFinite(left) || left <= 0) return 'Vérification imminente'
      if (left > 3600 * 1000) return ''
      return Math.ceil(left / 1000) + ' s avant la prochaine vérification'
    }

    const ageText = (iso) => {
      if (typeof iso !== 'string') return '—'
      const ms = Date.now() - Date.parse(iso)
      if (!isFinite(ms) || ms < 0) return '—'
      const s = Math.round(ms / 1000)
      if (s < 90) return s + ' s plus tôt'
      if (s < 5400) return Math.round(s / 60) + ' min plus tôt'
      return Math.round(s / 3600) + ' h plus tôt'
    }
    const wakeText = (value) => {
      if (typeof value !== 'string' || value === '') return '—'
      if (value.startsWith('failed')) {
        const mark = wakeDecision({ reason: value.replace(/^failed:\s*/, '') })
        return mark.state === 'warning' ? 'Échec' : mark.label
      }
      return ageText(value)
    }

    const PANEL_W = 368
    const BORDER = '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))'

    /** Dans la barre de saisie, un clic sur l’anneau global ouvre la liste détaillée des veilles. */
    /** Présenter séparément le problème et l’action conseillée. */
    // KB: paused-means-no-new-facts.md — En pause, aucune donnée nouvelle. Afficher la date du dernier résultat.
    function isWakeFailure(text) { return wakePrefix.test(String(text || '')) }

    // KB: error-must-have-next-step.md — Conserver séparément le problème et la marche à suivre.
    // KB: error-needs-a-button.md — Proposer un bouton quand la correction est immédiate.
    function splitErrorText(text) {
      const value = String(text || '').replace(wakePrefix, 'Échec du réveil : ')
      // Les profils antérieurs peuvent encore contenir des parenthèses pleine chasse.
      const match = /(?:\([^()]*\)|\uff08[^\uff08\uff09]*\uff09)\s*$/u.exec(value)
      if (!match) return { main: value, hint: '' }
      return { main: value.slice(0, match.index).trim(), hint: match[0].trim() }
    }
    function StatusOrbit(props = {}) {
      const rightIssue = rightTabIssue()
      const canOpenRight = Boolean(props.sessionId && !rightIssue)
      const [watchers, setWatchers] = useState(null)
      const [orbitError, setOrbitError] = useState(null)
      const [open, setOpen] = useState(false)
      const [anchor, setAnchor] = useState(null)
      // Référence issue #11.
      const [brandName, setBrandName] = useState(() => displayBrand())
      const btnRef = useRef(null)
      const panelRef = useRef(null)
      const actionLocks = useRef(new Set())
      const stateSequence = useRef(0)
      const orbitAlive = useRef(true)
      const orbitStale = useRef(false)
      const orbitConfirm = useOrbitConfirm({
        orbitRef: btnRef,
        onCloseOrbit: () => setOpen(false),
        onRequestConfirm: ({ watcher }) => openDeleteConfirm(watcher),
      })

      const isReadError = (value) => typeof value === 'string'
        && (value.startsWith('Échec de la lecture : ') || value.startsWith('Enregistrement effectué. L’actualisation de la liste a échoué : '))
      const loadState = async (failurePrefix = 'Échec de la lecture : ') => {
        const sequence = ++stateSequence.current
        try {
          const body = await call('/state')
          if (!orbitAlive.current || sequence !== stateSequence.current) return { applied: false, ok: true }
          orbitStale.current = !Array.isArray(body?.watchers)
          setWatchers(Array.isArray(body && body.watchers) ? body.watchers : [])
          setBrandName(displayBrand(typeof (body && body.brandName) === 'string' && body.brandName.trim()))
          setOrbitError((current) => isReadError(current) ? null : current)
          return { applied: true, ok: true }
        } catch (error) {
          if (orbitAlive.current && sequence === stateSequence.current) {
            orbitStale.current = true
            if (error?.stateDenied) {
              setWatchers(null)
              setAnchor(null)
            }
            setOrbitError(failurePrefix + String((error && error.message) || error).slice(0, 160))
          }
          return { applied: orbitAlive.current && sequence === stateSequence.current, ok: false }
        }
      }

      useEffect(() => { ensurePortedCss() }, [])

      useEffect(() => {
        orbitAlive.current = true
        noteOnce('orbit-mount', 'ok')
        const load = () => loadState()
        load()
        const timer = setInterval(load, POLL_MS)
        return () => { orbitAlive.current = false; clearInterval(timer) }
      }, [])

      useEffect(() => { if (open) ensurePortedCss(true) }, [open])

      const clearDeleteError = () => setOrbitError((current) =>
        typeof current === 'string' && current.startsWith('Échec de la suppression : ') ? null : current)
      const openDeleteConfirm = (watcher) => {
        setAnchor(watcher)
        clearDeleteError()
      }

      useEffect(() => {
        if (!open || hostOrbit) return undefined
        const onDown = (event) => {
          if (localDialogDepth > 0) return
          const target = event.target
          if (panelRef.current && panelRef.current.contains(target)) return
          if (btnRef.current && btnRef.current.contains(target)) return
          setOpen(false)
        }
        const onKey = (event) => {
          if (event.key !== 'Escape' || event.repeat) return
          if (localDialogDepth > 0) return
          setOpen(false)
        }
        document.addEventListener('mousedown', onDown, true)
        document.addEventListener('keydown', onKey, true)
        const focusTimer = setTimeout(() => {
          const panel = panelRef.current
          if (panel && typeof panel.focus === 'function') panel.focus()
        }, 0)
        return () => {
          clearTimeout(focusTimer)
          document.removeEventListener('mousedown', onDown, true)
          document.removeEventListener('keydown', onKey, true)
          const button = btnRef.current
          if (button && typeof button.focus === 'function') button.focus()
        }
      }, [open])

      useWaitClock(open ? watchers : null, setWatchers)
      const list = watchers || []
      const readError = isReadError(orbitError) ? orbitError : null
      // Garder l’anneau visible dans la barre même en l’absence de veille.
      // Il reste alors gris pour que la commande soit toujours repérable.
      const running = list.filter((w) => orbitStateOf(w) === 'active').length
      const broken = list.filter((w) => orbitStateOf(w) === 'error').length
      const summary = readError && watchers === null
        ? 'Impossible de lire l’état de ' + brandName + '.'
        : list.length === 0
          ? 'Aucun suivi pour ' + brandName
          : 'Suivis de session SuperAgent : ' + running + ' en cours'
            + (broken ? ', ' + broken + ' en erreur' : '')
            + ' (total : ' + list.length + ')'

      const toggle = () => {
        if (!hostOrbit) {
          const el = btnRef.current
          if (el) {
            const rect = el.getBoundingClientRect()
            setAnchor({ x: rect.left + rect.width / 2, y: rect.top })
          }
        }
        setOpen((value) => !value)
      }

      const openRight = async () => {
        try {
          await openSessionSuperagentTab()
          setOrbitError(null)
        } catch (error) {
          setOrbitError('Impossible d’ouvrir le volet droit de cette session : ' + String((error && error.message) || error))
        }
      }

      const button = h('button', {
        ref: btnRef,
        type: 'button',
        title: readError && watchers === null
          ? readError
          : list.length
            ? list.map((w) => watcherTarget(w) + ' · ' + (migrationPending(w) ? migrationTitle : STATE_TEXT()[orbitStateOf(w)])).join('\n')
            : 'Aucun suivi pour ' + brandName + '. Ajoutez-en un dans l’onglet « ' + brandName + ' ».',
        'aria-label': summary,
        'aria-expanded': canOpenRight ? undefined : open ? 'true' : 'false',
        className: cx('dt-btn', 'dt-btn-ghost', 'sa-orbit-trigger', watchers === null && 'is-loading'),
        onClick: canOpenRight ? openRight : toggle,
      }, h(OrbitMark, { watchers: list }))

      const viewport = Number(window && window.innerWidth) || 1200
      const width = hostOrbit
        ? (list.length === 0 ? 252 : PANEL_W)
        : Math.min(list.length === 0 ? 252 : PANEL_W, Math.max(240, viewport - 16))
      const left = !hostOrbit && anchor
        ? Math.max(8, Math.min(anchor.x - width / 2, (window.innerWidth || 1200) - width - 8))
        : 8
      const bottom = !hostOrbit && anchor ? Math.max(8, (window.innerHeight || 800) - anchor.y + 8) : 64

      const act = async (w, action) => {
        if (orbitStale.current || (action === 'poll' && w.enabled === false)) return false
        const key = orbitActionKey(w, action)
        if (actionLocks.current.has(key)) return false
        actionLocks.current.add(key)
        setWatchers((current) => Array.isArray(current) ? [...current] : current)
        if (action === 'delete') {
          clearDeleteError()
        }
        try {
          try {
            await call('/watch', { method: 'POST', body: JSON.stringify({ action, ...actionTarget(w) }) })
          } catch (error) {
            const message = String((error && error.message) || error).slice(0, 160)
            setOrbitError(action === 'delete' ? 'Échec de la suppression : ' + message : message)
            return false
          }
          setOrbitError(null)
          await loadState('Enregistrement effectué. L’actualisation de la liste a échoué : ')
          return true
        } finally {
          actionLocks.current.delete(key)
          setWatchers((current) => Array.isArray(current) ? [...current] : current)
        }
      }

      if (!open && !hostOrbit) return button
      const closeConfirm = () => {
        clearDeleteError()
        setAnchor(null)
        orbitConfirm.onConfirmClose()
      }
      const deleteError = typeof orbitError === 'string' && orbitError.startsWith('Échec de la suppression : ') ? orbitError : null
      const actionPending = (w, action) => actionLocks.current.has(orbitActionKey(w, action))

      const sessionTag = sessionLabels(list)
      const whoName = (w) => String(w.title || '').trim() || ('Session ' + sessionTag(w.sessionId))
      const whoId = (w) => (String(w.title || '').trim() ? ' · #' + sessionTag(w.sessionId) : '')
      const shortSub = (w) => {
        const parts = [whoName(w) + whoId(w), 'Intervalle : ' + (Number(w.intervalSec) || 60) + 's']
        if (w.lastPoll) parts.push(ageText(w.lastPoll))
        if (w.poll && POLL_STALE_TEXT()[w.poll]) parts.push(POLL_STALE_TEXT()[w.poll])
        if (w.activeHours) parts.push('Plage horaire : ' + w.activeHours)
        return parts.join(' · ')
      }
      const wakeLine = (w) => {
        const item = w.lastWakeItem && typeof w.lastWakeItem === 'object' ? w.lastWakeItem : null
        if (!item || !String(item.number || '').trim()) return ''
        const title = String(item.title || '').trim()
        const kind = String(item.kind || '').toLowerCase() === 'pr' ? 'PR' : 'issue'
        const failed = typeof w.lastWake === 'string' && w.lastWake.indexOf('failed') === 0
        const total = Math.max(0, Number(w.lastWakeCount) || 0)
        const at = !failed && typeof w.lastWake === 'string' && w.lastWake ? ' · ' + ageText(w.lastWake) : ''
        return (failed ? 'Dernier réveil réussi : ' : 'Dernier réveil : ') + kind + ' #' + String(item.number)
          + (title ? ' ' + title : '')
          + (total > 1 ? ' (' + total + ' éléments au total)' : '') + at
      }
      const detailTitle = (w) => [
        watcherTarget(w),
        filterText(w.filters),
        isolationText(w),
        backoffText(w),
        nextPollText(w),
        historyText(w),
        receiptText(w),
        wakeLine(w),
        deferredText(w),
        w.goal && w.goal.objective ? 'goal · ' + String(w.goal.objective).slice(0, 80) : '',
        migrationPending(w) ? pauseHelp(w) : w.lastError || '',
      ].filter(Boolean).join('\n')

      const noRowToggle = () => {}
      const rows = list.map((w) => {
        const state = orbitStateOf(w)
        const dotState = state === 'active' ? 'done' : state === 'paused' ? 'warning' : state === 'error' ? 'error' : 'idle'
        const tone = state === 'active' ? 'success' : state === 'paused' ? 'neutral' : state === 'error' ? 'danger' : 'quiet'
        const key = watcherId(w)
        const statusDot = h('span', { className: 'dt-state-dot', 'data-state': dotState })
        const statusTag = h('span', { className: 'dt-tag', 'data-tone': tone }, STATE_TEXT()[state])
        const pollPending = actionPending(w, 'poll')
        const toggleAction = w.enabled ? 'pause' : 'resume'
        const togglePending = actionPending(w, toggleAction)
        const detailContent = h(React.Fragment, null,
          h('div', { className: 'sa-dock-target' }, watcherHost(w) + ' · ' + watcherKind(w)),
          h('div', { className: 'sa-dock-sub' }, shortSub(w)),
          w.enabled === false ? h('div', { className: 'dt-hint' }, pauseHelp(w)) : null,
          wakeLine(w) ? h('div', { className: 'sa-dock-wake' }, wakeLine(w)) : null,
          w.lastError && !migrationPending(w)
            ? h('div', { className: 'sa-dock-err' }, splitErrorText(w.lastError).main)
            : null)
        const details = h('div', { className: 'sa-dock-body' }, detailContent)
        const actions = h('div', { className: 'sa-dock-actions' },
          h(Btn, {
            ...watcherAction(w, 'Vérifier maintenant', w.enabled === false && pauseHelp(w)),
            size: 'sm', variant: 'ghost', disabled: Boolean(readError) || pollPending || w.enabled === false,
            className: cx(pollPending && 'dt-btn-busy'), 'aria-busy': pollPending ? 'true' : undefined,
            onClick: () => act(w, 'poll'),
          }, pollPending ? 'Vérification…' : 'Vérifier maintenant'),
          migrationPending(w) ? null : h(Btn, {
            ...watcherAction(w, w.enabled ? 'Suspendre' : 'Reprendre'),
            size: 'sm', variant: 'ghost', disabled: Boolean(readError) || togglePending,
            className: cx(togglePending && 'dt-btn-busy'), 'aria-busy': togglePending ? 'true' : undefined,
            onClick: () => act(w, toggleAction),
          }, togglePending ? (toggleAction === 'pause' ? 'Suspension…' : 'Reprise…') : (w.enabled ? 'Suspendre' : 'Reprendre')),
          hostOrbit
            ? h(Btn, {
              variant: 'ghost', size: 'sm', icon: h(Icon, { name: 'trash' }),
              ...watcherAction(w, 'Supprimer'), disabled: Boolean(readError),
              'aria-label': 'Supprimer', 'aria-haspopup': 'dialog',
              // Fermer Orbit avant d’ouvrir la confirmation pour conserver la cible.
              onClick: () => !orbitStale.current && orbitConfirm.onRequestConfirm({ watcher: w }),
            }, 'Supprimer')
            : h(ConfirmButton, {
              watcher: w, disabled: Boolean(readError),
              label: 'Supprimer', confirmLabel: 'Confirmer la suppression', variant: 'ghost', size: 'sm', modalContext: 'orbit',
              icon: h(Icon, { name: 'trash' }),
              // Issue 151 : la confirmation de l'anneau nomme sa cible (dépôt, type, session).
              message: deleteConfirmMessage(w),
              // À l’ouverture de la confirmation, on efface l’échec de suppression précédent (les erreurs de lecture ne sont pas touchées) ; l’échec de cette fois est réécrit par act().
              onOpen: clearDeleteError,
              onConfirm: () => act(w, 'delete'), error: readError ? staleConfirm : deleteError,
              preventDismissOnBusy: true, busyLabel: 'Suppression…', busyHint: DELETE_HINT,
            }))

        if (hostOrbitRow) {
          return h('li', { key, className: 'sa-dock-row sa-dock-official-row', title: detailTitle(w) },
            h(hostOrbitRow, {
              icon: statusDot,
              title: displayExternal(String(w.repo || '?')),
              open: false,
              expandable: false,
              previewChevron: false,
              onToggle: noRowToggle,
              collapsedContent: statusTag,
              headerAccessory: actions,
              className: 'sa-dock-disclosure',
              contentClassName: 'sa-dock-content',
              contentLayoutClassName: 'sa-dock-line',
              titleClassName: 'sa-dock-name',
            }),
            details)
        }

        return h('div', { key, className: 'sa-dock-row', title: detailTitle(w) },
          statusDot,
          h('div', { className: 'sa-dock-body' },
            h('div', { className: 'sa-dock-line' },
              h('span', { className: 'sa-dock-name' }, String(w.repo || '?')),
              statusTag),
            detailContent),
          actions)
      })

      const rest = list.length - running - broken
      const barCounts = [['ok', running], ['warn', rest], ['err', broken]].filter(([, n]) => n > 0)
      const bar = barCounts.length === 0 ? null : h('div', { className: 'sa-dock-bar', 'aria-hidden': 'true' },
        barCounts.map(([tone, n]) => h('span', { key: tone, 'data-tone': tone, style: { flexGrow: n } })))

      const panelBody = h(React.Fragment, null,
        h('div', { className: 'sa-dock-head' },
          h('span', { className: 'sa-dock-title' }, brandName),
          h(Stat, {
            className: 'sa-dock-metric',
            value: watchers === null ? '—' : running + ' / ' + list.length,
            unit: watchers === null ? (readError ? 'Échec du chargement' : 'Chargement') : 'en cours',
          })),
        bar,
        readError ? h('div', { className: 'sa-dock-err', role: 'alert' },
          list.length ? 'La liste peut être périmée. ' + readError : readError,
          h(Btn, { size: 'sm', variant: 'outline', onClick: () => loadState() }, 'Réessayer')) : null,
        !canOpenRight ? h('div', { className: 'sa-dock-foot', role: 'status' },
          !hostSidebarRight || typeof hostSidebarRight.openTab !== 'function'
            ? 'Le volet droit de DSH est indisponible. Le menu reste disponible.'
            : !props.sessionId
              ? 'Aucune session sélectionnée pour ouvrir le volet droit. Le menu reste disponible.'
              : (rightIssue || RIGHT_TAB_UNAVAILABLE()) + ' Le menu reste disponible.') : null,
        watchers === null
          ? (!readError ? h('div', { className: 'sa-dock-empty' }, 'Chargement…') : null)
          : list.length === 0
            ? h('div', { className: 'sa-dock-empty' }, 'Aucun suivi. Dans l’onglet « ' + brandName + ' », saisissez le dépôt au format organisation/projet pour ajouter un suivi.')
            : h(hostOrbitRow ? 'ul' : 'div', { className: 'sa-dock-rows' }, rows),
        !readError && orbitError ? h('div', { className: 'sa-dock-err', role: 'alert' }, 'Échec de l’action : ' + orbitError) : null,
        list.length > 0
          ? h('div', { className: 'sa-dock-foot' }, 'Consultez l’état détaillé et les identifiants dans l’onglet « ' + brandName + ' ».')
          : null)

      const panel = hostOrbit
        ? h(hostOrbit.OrbitPopover, {
          open,
          anchorRef: btnRef,
          orbitRef: btnRef,
          panelRef,
          onClose: () => setOpen(false),
          width,
          className: 'dt-card sa-dock-panel',
          ariaLabel: summary,
        }, panelBody)
        : h('div', {
          ref: panelRef, role: 'dialog', 'aria-label': summary, tabIndex: -1, className: 'dt-card sa-dock-panel',
          style: { position: 'fixed', left, bottom, width, zIndex: 2147483000 },
        }, panelBody)

      const changed = hostOrbit && anchor && changedTarget(anchor, list.find(w => watcherId(w) === watcherId(anchor)))
      const confirmation = hostOrbit && anchor
        ? h(ConfirmDialog, {
          open: true,
          label: 'Supprimer',
          confirmLabel: 'Confirmer la suppression',
          title: 'Confirmer la suppression',
          // Issue 151 : nommer dépôt, type et session dans le dialogue conservé.
          message: deleteConfirmMessage(anchor),
          modalContext: 'orbit',
          onConfirm: () => act(anchor, 'delete'),
          onClose: closeConfirm,
          disabled: Boolean(readError || changed),
          error: readError ? staleConfirm : changed ? changedAction : deleteError,
          preventDismissOnBusy: true,
          busyLabel: 'Suppression…',
          busyHint: DELETE_HINT,
        })
        : null

      return h(React.Fragment, null, button, panel, confirmation)
    }



    /** Réduire les lectures lorsque le panneau n’est plus visible. */
    function usePoll(task, intervalMs = POLL_MS, enabled = true) {
      const ref = useRef(task)
      ref.current = task
      const busy = useRef(false)
      useEffect(() => {
        if (!enabled) return undefined
        let alive = true
        let timer = null
        let discovered = false
        const step = async () => {
          if (!alive) return
          if (!discovered) {
            discovered = true
            try { await discoverBase() } catch {}
          }
          const hidden = typeof document !== 'undefined' && document.hidden === true
          const delay = hidden ? intervalMs * 6 : intervalMs
          if (!busy.current) {
            busy.current = true
            try { await ref.current() } catch {}
            finally { busy.current = false }
          }
          if (alive) timer = setTimeout(step, delay)
        }
        step()
        return () => { alive = false; if (timer) clearTimeout(timer) }
      }, [intervalMs, enabled])
    }

    /** Employer la notification native de DSH si elle est disponible. */
    const TOAST_HOLD_MS = 3000
    const TOAST_FADE_MS = 1000
    // Le portail est hors du flux. Réserver la taille réelle de l’avis
    // sous les onglets, sans dupliquer son texte ni son annonce vocale.
    function ToastSpace() {
      const space = useRef(null)
      const useMeasure = React.useLayoutEffect || useEffect
      useMeasure(() => {
        const node = space.current
        const panel = node?.closest('.dt-page')
        const message = panel?.querySelector('.dt-toast:not(.dt-danger)') ||
          node?.ownerDocument.querySelector('body > [role="alert"]:has(.sa-toast-symbol)')
        if (!message) return
        const fit = () => { node.style.height = (message.offsetHeight + 20) + 'px' }
        fit()
        if (typeof ResizeObserver !== 'function') return
        const observer = new ResizeObserver(fit)
        observer.observe(message)
        return () => observer.disconnect()
      }, [])
      return h('div', { ref: space, className: 'sa-toast-space', 'aria-hidden': 'true' })
    }

    function useToast() {
      if (hostUi) {
        const { item, notify, dismiss } = hostUi.createToastState()
        const view = h(hostUi.Toast, { item, onDone: dismiss })
        return [view, (text, tone) => notify(displayExternal(text), tone), () => { if (item) dismiss(item.id) }, item]
      }
      const [item, setItem] = useState(null)
      const timer = useRef(null)
      useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
      const notify = useCallback((text, tone = 'info') => {
        if (timer.current) clearTimeout(timer.current)
        setItem({ id: Math.random().toString(36).slice(2), text, tone })
        timer.current = setTimeout(() => setItem(null), TOAST_HOLD_MS + TOAST_FADE_MS)
      }, [])
      const view = item === null ? null : h('div', {
        // Dans React, key identifie le composant et ne fait pas partie de ses propriétés.
        key: item.id,
        className: cx('dt-toast', item.tone === 'error' && 'dt-danger'),
        role: 'status',
        'aria-live': 'polite',
        style: item.tone === 'error'
          ? { '--dt-toast-hold': TOAST_HOLD_MS + 'ms', borderLeft: '3px solid var(--dsw-alias-state-error-primary)' }
          : { '--dt-toast-hold': TOAST_HOLD_MS + 'ms' },
      }, item.text)
      return [view, notify, () => {
        if (!item) return
        if (timer.current) clearTimeout(timer.current)
        setItem(current => dismissToast(current, item.id))
      }, item]
    }

    // La valeur « seen » d’une demande de fusion peut être un identifiant
    // de commentaire. Seul un horodatage complet peut changer de fuseau.
    const journalInstant = at => typeof at === 'string' && /^\d{4}-\d\d-\d\dT/.test(at) ? Date.parse(at) : NaN
    const journalClock = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }
    const journalLocalTime = instant => panelDateText(instant, {
      day: 'numeric', month: 'long', year: 'numeric', ...journalClock,
    })
    function journalFoot(at) {
      const instant = journalInstant(at)
      const local = Number.isFinite(instant) && journalLocalTime(instant)
      return h('div', { className: 'dt-event-foot' },
        local ? h('time', { dateTime: at, title: local }, local) : at)
    }

    /** Construire une chronologie à partir des événements structurés de la décision. */
    const journalPrefix = watcher => watcher.provider !== 'gitlab' ? '#'
      : watcher.kind === 'pr' ? '!' : watcher.kind === 'repository' ? 'nº ' : '#'
    function TraceTimeline({ payload, watchers = [] }) {
      if (payload.loading) return h('p', { className: 'dt-hint' }, 'Chargement de l’historique de l’élément #' + payload.number + '…')
      if (payload.error) return h('p', { className: 'dt-error', role: 'alert', 'aria-atomic': 'true' }, 'Impossible de récupérer l’historique : ' + payload.error)
      const traces = Array.isArray(payload.traces) ? payload.traces : []
      if (traces.length === 0) return h('p', { className: 'dt-hint' }, payload.text || 'Aucun résultat')
      return h('ol', { className: 'dt-timeline' }, traces.map((trace) => {
        const events = []
        // Une ancienne trace ne précise ni la forge ni le type de suivi.
        // Avec deux cibles homonymes, ne pas déduire le type de la saisie.
        const prefixes = new Set(watchers.filter(w => w.repo === trace.repo).map(journalPrefix))
        const prefix = prefixes.size === 1 ? [...prefixes][0] : 'nº '
        if (trace.seen) events.push({ at: trace.seen, label: 'Première détection' })
        if (trace.reported) events.push({ at: trace.reported, label: 'Dernier signalement' })
        for (const item of trace.filtered || []) events.push({ at: item.at, label: 'Écarté par le filtre : ' + (item.reason || 'motif inconnu') })
        for (const item of trace.absorbed || []) events.push({ at: item.at, label: 'Aucun réveil : délai minimal entre deux réveils non écoulé' })
        for (const item of trace.wakes || []) {
          const mark = wakeDecision(item)
          const label = item.ok ? 'Réveil réussi' : mark.label + (mark.reason ? ' : ' + mark.reason : '')
          events.push({ at: item.at, label })
        }
        events.sort((a, b) => {
          const left = journalInstant(a.at)
          const right = journalInstant(b.at)
          return (Number.isFinite(left) ? left : -Infinity) - (Number.isFinite(right) ? right : -Infinity)
        })
        return [
          h('li', { className: 'dt-event', key: 'head' },
            h('div', { className: 'dt-event-head' }, prefix + trace.number + ' @ ' + (trace.repo || '?') + ' : ' + trace.verdict)),
          ...events.map((event, index) => h('li', { className: 'dt-event', key: index },
            h('div', { className: 'dt-event-text' }, event.label),
            journalFoot(event.at))),
        ]
      }))
    }

    // Conserver l’ordre des appels à useState dans le banc de rendu.
    const GATE_SCOPES = localizedDefinition(() => ([
      { value: 'default', label: 'Par défaut (lecture seule)' },
      { value: 'user', label: 'Mes règles' },
      { value: 'project', label: 'Projet' },
    ]))
    const GATE_LAYER_LABELS = localizedDefinition(() => ({ default: 'Par défaut', user: 'Mes règles', project: 'Projet', local: 'Local' }))
    const GATE_LAYER_RANK = { default: 0, user: 1, project: 2, local: 3 }
    const GATE_SCOPE_HINTS = localizedDefinition(() => ({
      default: 'Les règles par défaut sont fournies avec le plugin et ne sont pas modifiables ici. Pour les personnaliser, sélectionnez « Mes règles » ou « Projet ».',
      user: 'Dans « Mes règles », les modifications sont enregistrées dans votre configuration globale et s’appliquent à tous les dépôts de cet ordinateur.',
      project: 'Au niveau « Projet », les réglages sont enregistrés dans le fichier .superagent/gates.json et suivent ainsi le dépôt.',
    }))
    const GATE_TRIGGER_LABELS = localizedDefinition(() => ({
      'issue.reply': 'Réponse à un ticket',
      'pr.reply': 'Réponse à une PR',
      'pr.handle': 'Traitement d’une PR',
      merge: 'Fusion',
      release: 'Publication',
    }))
    const GATE_TYPE_LABELS = localizedDefinition(() => ({
      regex: 'Correspondance avec une expression régulière',
      contains: 'Présence du texte indiqué',
      maxLength: 'Longueur maximale',
      nonEmpty: 'Contenu obligatoire',
      'foreign-ref': 'Références limitées au numéro en cours',
    }))
    const GATE_SEMANTIC_TRIGGERS = ['merge', 'release']

    /** Comparer uniquement les champs qui font partie de la règle enregistrée. */
    const gateRuleKey = (rule) => JSON.stringify([
      rule.id, rule.label, rule.description || '', rule.severity || 'error',
      rule.triggers || null, rule.type, rule.pattern === undefined ? null : rule.pattern,
      rule.flags || '', rule.value === undefined ? null : rule.value, rule.message || '',
      rule.enabled !== false,
    ])

    /** Retrouver la configuration brute avant l’application des règles héritées. */
    const gateRawLayer = (data, scope) => {
      const layer = data && data.scopes && data.scopes[scope] ? data.scopes[scope].config : null
      return layer && typeof layer === 'object' && !Array.isArray(layer) ? layer : null
    }

    /** Expliquer à quel niveau la règle a été désactivée. */
    const gateDisabledLayer = (data, id) => {
      let found = ''
      for (const name of ['default', 'user', 'project', 'local']) {
        const layer = gateRawLayer(data, name)
        const rules = layer && Array.isArray(layer.rules) ? layer.rules : []
        const rule = rules.find((item) => item && item.id === id)
        if (rule) found = rule.enabled === false ? name : ''
      }
      return found
    }

    /** Indiquer les niveaux de configuration qui contribuent à la règle. */
    // /gates distingue les règles modifiables des textes traduits destinés à l’affichage.
    // Dans chaque langue, conserver telles quelles les modifications non enregistrées et les valeurs imposées explicitement.
    function displayedGateRule(data, rule) {
      const copy = data.displayRules?.[rule.id]
      if (panelLocale !== 'fr' || !copy) return rule
      const persisted = data.config?.rules?.find((entry) => entry.id === rule.id)
      if (!persisted) return rule
      const overrides = ['user', 'project', 'local']
        .flatMap((scope) => gateRawLayer(data, scope)?.rules || [])
        .filter((entry) => entry && entry.id === rule.id)
      const displayed = { ...rule }
      for (const field of ['label', 'description', 'message']) {
        if (typeof copy[field] === 'string' && rule[field] === persisted[field]
          && !overrides.some((entry) => Object.hasOwn(entry, field))) displayed[field] = copy[field]
      }
      return displayed
    }

    const gateLayerNames = (data, ruleId) => ['default', 'user', 'project', 'local'].filter((name) => {
      const layer = data && data.scopes && data.scopes[name] && data.scopes[name].config
      const rules = layer && Array.isArray(layer.rules) ? layer.rules : []
      return rules.some((rule) => rule && rule.id === ruleId)
    })

    /** Conserver la configuration de relecture propre au niveau choisi. */
    const gateSemanticOf = (data, scope) => {
      const inherited = (data && data.config && data.config.semantic) || {}
      const layer = data && data.scopes && data.scopes[scope] ? data.scopes[scope].config : null
      const own = layer ? layer.semantic : undefined
      const fields = own && typeof own === 'object' ? own : {}
      const off = own === false || Boolean(own && typeof own === 'object' && own.enabled === false)
      return {
        enabled: off ? false : (typeof fields.enabled === 'boolean' ? fields.enabled : inherited.enabled === true),
        model: typeof fields.model === 'string' && fields.model ? fields.model : (inherited.model || ''),
        prompt: typeof fields.prompt === 'string' && fields.prompt ? fields.prompt : (inherited.prompt || ''),
        off,
      }
    }

    /** Préparer le brouillon depuis les règles effectives et leurs paramètres hérités. */
    const gateDraftOf = (data, scope) => {
      const rules = data && data.config && Array.isArray(data.config.rules) ? data.config.rules : []
      return {
        rules: rules.map((rule) => ({ ...rule, enabled: rule.enabled !== false })),
        semantic: gateSemanticOf(data, scope),
      }
    }

    /** Utiliser la cible renvoyée par le serveur pour relire les règles. */
    const gateDataRepo = (data) => (data && typeof data.repo === 'string' && data.repo) || ''

    /** Le brouillon conserve le dépôt qui l’a produit, même après un changement de sélection. */
    const gateDraftRepo = (draft) => (draft && typeof draft.repo === 'string' && draft.repo) || ''

    /** Enregistrer la règle complète et son état d’activation. */
    const gateRuleBody = (rule) => {
      const entry = {
        id: rule.id,
        label: String(rule.label || rule.id),
        description: rule.description || '',
        severity: rule.severity === 'warn' ? 'warn' : 'error',
        type: rule.type,
        message: rule.message || rule.label || 'Contrôle non validé',
        enabled: rule.enabled !== false,
      }
      if (Array.isArray(rule.triggers) && rule.triggers.length > 0) entry.triggers = rule.triggers
      if (rule.pattern !== undefined) entry.pattern = rule.pattern
      if (rule.flags) entry.flags = rule.flags
      if (rule.value !== undefined) entry.value = rule.value
      return entry
    }

    /** Écrire uniquement les réglages du niveau choisi, en préservant les champs inconnus. */
    const gateConfigOf = (scope, draft, data) => {
      const derived = gateDraftOf(data, scope)
      const baseById = new Map(derived.rules.map((rule) => [rule.id, rule]))
      const rules = new Map()
      const layer = gateRawLayer(data, scope)
      const ownRules = layer && Array.isArray(layer.rules) ? layer.rules : []
      for (const own of ownRules) {
        if (!own || !own.id) continue
        rules.set(own.id, gateRuleBody({ ...own, enabled: own.enabled !== false }))
      }
      for (const rule of draft.rules) {
        const base = baseById.get(rule.id)
        if (base && gateRuleKey(base) === gateRuleKey(rule)) continue
        rules.set(rule.id, gateRuleBody(rule))
      }
      const config = {
        name: scope === 'user' ? 'user' : 'project',
        rules: [...rules.values()],
      }
      const rawExtends = layer && Object.prototype.hasOwnProperty.call(layer, 'extends') ? layer.extends : undefined
      if (rawExtends === false || rawExtends === 'none') config.extends = rawExtends
      const base = gateSemanticOf(data, scope)
      const semantic = draft.semantic
      const rawSemantic = layer && Object.prototype.hasOwnProperty.call(layer, 'semantic') ? layer.semantic : undefined
      const changed = semantic.enabled !== base.enabled || semantic.model !== base.model || semantic.prompt !== base.prompt
      if (scope === 'project') {
        if (semantic.off !== base.off) {
          if (semantic.off) config.semantic = false
        } else if (rawSemantic !== undefined) {
          config.semantic = rawSemantic
        }
      } else if (changed) {
        const baseFields = rawSemantic && typeof rawSemantic === 'object' && !Array.isArray(rawSemantic) ? rawSemantic : {}
        config.semantic = { ...baseFields, enabled: semantic.enabled, model: semantic.model, prompt: semantic.prompt }
      } else if (rawSemantic !== undefined) {
        config.semantic = rawSemantic
      }
      return config
    }

    /** Comparer le brouillon à la version initiale de son propre dépôt. */
    const gateDraftDirty = (candidate, source, layerScope) => {
      const derived = gateDraftOf(source, layerScope)
      return JSON.stringify(gateConfigOf(layerScope, candidate, source))
        !== JSON.stringify(gateConfigOf(layerScope, derived, source))
    }

    /** Garder le modèle sélectionné visible même si le catalogue est indisponible. */
    const gateModelOptions = (value, models) => {
      const list = (models && Array.isArray(models.list) ? models.list : [])
        .map((item) => ({ id: String((item && item.id) || ''), label: String((item && (item.label || item.id)) || '') }))
        .filter((item) => item.id)
      if (value && !list.some((item) => item.id === value)) list.unshift({ id: value, label: value })
      if (list.length === 0) list.push({ id: '', label: 'Aucun modèle chargé pour le moment' })
      return list
    }

    /** Le résumé de l’héritage est destiné à la lecture seule. */
    const gateExtendsText = (value) => {
      if (typeof value === 'string') return 'extends:' + value
      if (value === true) return 'extends:true'
      if (value && typeof value === 'object') return 'extends (objet défini directement)'
      return 'extends:' + String(value)
    }

    /** Respecter la désactivation explicite de l’héritage. */
    const gateExtendsDetachedText = (value) => (value === false ? 'extends:false' : "extends:'none'")

    function GateSettings({ repo, notify }) {
      // Conserver l’ordre des appels à useState dans le banc de rendu.
      const [data, setData] = useState(null)
      const [loadError, setLoadError] = useState('')
      const [scope, setScope] = useState('user')
      const [draft, setGateDraft] = useState(null)
      const [advanced, setAdvanced] = useState('')
      const [sample, setSample] = useState('')
      const [trigger, setTrigger] = useState('issue.reply')
      const [preview, setPreview] = useState(null)
      const [models, setModels] = useState({ repo: '', list: [], loading: false, error: '' })
      const [busy, setBusy] = useState('')
      const [status, setStatus] = useState(null)
      const [pendingSwitch, setPendingSwitch] = useState(null)
      const repoQuery = (value) => (value ? '?repo=' + encodeURIComponent(String(value)) : '')
      const scopeQuery = repoQuery(repo)
      const loadSeqRef = useRef(0)
      const aliveRef = useRef(true)
      const repoRef = useRef(repo)
      repoRef.current = repo
      const scopeRef = useRef(scope)
      scopeRef.current = scope
      const draftRef = useRef(draft)
      draftRef.current = draft
      const dataRef = useRef(data)
      dataRef.current = data
      const modelsSeqRef = useRef(0)
      const modelsStateRef = useRef(models)
      modelsStateRef.current = models
      const panelRepoRef = useRef('')
      useEffect(() => {
        aliveRef.current = true
        return () => { aliveRef.current = false }
      }, [])

      /** Identifier le dépôt du brouillon avant toute sauvegarde ou restauration. */
      const panelRepoOf = () => panelRepoRef.current || gateDataRepo(dataRef.current) || repoRef.current

      async function load() {
        const seq = ++loadSeqRef.current
        const requestedRepo = repo
        setLoadError('')
        try {
          const value = await call('/gates' + scopeQuery)
          if (!aliveRef.current || seq !== loadSeqRef.current) return
          if (repoRef.current !== requestedRepo) return
          if (!value || value.ok === false) throw new Error(displayedError(value) || 'Le serveur n’a renvoyé aucune configuration des règles de validation.')
          const replyRepo = gateDataRepo(value) || requestedRepo
          const pendingDraft = draftRef.current
          const pendingSource = gateDraftRepo(pendingDraft)
          if (pendingSource && pendingSource !== replyRepo) {
            const sourceData = gateDataRepo(dataRef.current) === pendingSource ? dataRef.current : null
            const stillDirty = sourceData ? gateDraftDirty(pendingDraft, sourceData, scopeRef.current) : true
            if (stillDirty) {
              modelsSeqRef.current += 1
              setModels((prev) => (prev.loading ? { ...prev, loading: false } : prev))
              loadModels(pendingSource)
              return
            }
            setGateDraft(null)
          }
          setData(value)
          setGateDraft((prev) => {
            if (!prev) return null
            try {
              return gateDraftDirty(prev, value, scopeRef.current) ? prev : null
            } catch {
              return prev
            }
          })
        } catch (error) {
          if (!aliveRef.current || seq !== loadSeqRef.current) return
          if (repoRef.current !== requestedRepo) return
          setLoadError(String((error && error.message) || error))
        }
      }

      async function loadModels(forRepo = panelRepoOf()) {
        const requestedRepo = forRepo || repoRef.current
        const seq = ++modelsSeqRef.current
        setModels((prev) => ({ ...prev, loading: true, error: '' }))
        try {
          const value = await call('/gates/models' + repoQuery(requestedRepo))
          if (!aliveRef.current || seq !== modelsSeqRef.current) return
          if (requestedRepo !== panelRepoOf()) return
          const available = value?.ok !== false && Array.isArray(value?.models)
          const list = available
            ? value.models.map((item) => ({ id: String((item && item.id) || ''), label: String((item && (item.label || item.id)) || '') })).filter((item) => item.id)
            : []
          setModels({ repo: requestedRepo, list, loading: false, error: !available })
        } catch {
          if (!aliveRef.current || seq !== modelsSeqRef.current) return
          if (requestedRepo !== panelRepoOf()) return
          setModels({ repo: requestedRepo, list: [], loading: false, error: true })
        }
      }

      const derived = gateDraftOf(data, scope)
      const current = draft || derived
      const readOnly = scope === 'default'
      const semanticLocked = readOnly || scope === 'project'
      const dirty = !readOnly && gateDraftDirty(current, data, scope)
      const scopePath = data && data.scopes && data.scopes[scope] ? data.scopes[scope].path : ''
      const rawLayer = gateRawLayer(data, scope)
      const rawExtends = rawLayer && Object.prototype.hasOwnProperty.call(rawLayer, 'extends') ? rawLayer.extends : undefined
      const extendsDetached = rawExtends === false || rawExtends === 'none'
      const layerExtends = rawExtends !== undefined && !extendsDetached
      const dataRepo = gateDataRepo(data)
      const draftRepo = gateDraftRepo(draft)
      const panelRepo = dirty && draftRepo ? draftRepo : dataRepo
      panelRepoRef.current = panelRepo
      const targetRepo = panelRepo || repo
      const repoMismatch = Boolean(panelRepo && repo && panelRepo !== repo)
      const modelsRepo = models && typeof models.repo === 'string' ? models.repo : ''
      const modelsPanelRepo = panelRepo || repo
      const modelsStale = Boolean(modelsRepo && modelsRepo !== modelsPanelRepo)
      const modelsView = modelsStale ? { list: [] } : models
      const modelsUnavailable = !modelsStale && Boolean(models.error)
      const draftSourceRepo = () => draftRepo || dataRepo || repo
      const setDraftConfig = (next) => setGateDraft({ ...next, repo: draftSourceRepo() })
      const repoHeld = Boolean(pendingSwitch && pendingSwitch.repoHeld === true && repoMismatch && dirty)
      const repoConfirm = repoMismatch && dirty && !repoHeld
      const scopeConfirm = Boolean(pendingSwitch && pendingSwitch.type === 'scope' && pendingSwitch.next)

      useEffect(() => {
        if (dirty) return
        load()
      }, [repo])
      useEffect(() => {
        if (dirty || !repoMismatch) return
        load()
        const currentModels = modelsStateRef.current
        if (currentModels.loading || currentModels.repo !== modelsPanelRepo) loadModels(modelsPanelRepo)
      }, [dirty])
      useEffect(() => { loadModels(modelsPanelRepo) }, [modelsPanelRepo])

      async function save() {
        if (!data || readOnly || busy) return
        if (layerExtends) {
          setStatus({
            tone: 'error',
            text: 'Enregistrement impossible : ce niveau utilise ' + gateExtendsText(rawExtends) + ' (règles partagées). Enregistrer depuis ce panneau remplacerait tout le niveau et effacerait ces règles. Modifiez directement le fichier de configuration' + (scopePath ? ' : ' + scopePath : ''),
          })
          return
        }
        setBusy('save')
        setStatus(null)
        try {
          const value = await call('/gates', { method: 'POST', body: JSON.stringify({ scope, config: gateConfigOf(scope, current, data), repo: targetRepo }) })
          if (!value || value.ok === false) throw new Error(displayedError(value) || 'Le serveur n’a pas renvoyé le résultat de l’enregistrement.')
          const where = value.path ? ' : ' + value.path : ''
          setGateDraft(null)
          setPendingSwitch(null)
          setStatus({ tone: 'ok', text: 'Configuration enregistrée au niveau « ' + GATE_LAYER_LABELS()[scope] + ' »' + where })
          if (notify) notify('La configuration des règles de validation a été enregistrée.', 'info')
          await load()
        } catch (error) {
          const text = 'Échec de l’enregistrement : ' + String((error && error.message) || error)
          setStatus({ tone: 'error', text })
          if (notify) notify(text, 'error')
        } finally {
          setBusy('')
        }
      }

      async function runPreview() {
        if (!data || busy) return
        setBusy('preview')
        setStatus(null)
        try {
          const value = await call('/gates/preview', {
            method: 'POST',
            body: JSON.stringify({
              repo: targetRepo,
              trigger,
              body: sample,
              semantic: semanticOn && GATE_SEMANTIC_TRIGGERS.includes(trigger),
            }),
          })
          if (!value || typeof value !== 'object') throw new Error('Le serveur n’a renvoyé aucun résultat pour l’aperçu.')
          setPreview(value)
        } catch (error) {
          setPreview({ ok: false, hits: [], failed: String((error && error.message) || error) })
        } finally {
          setBusy('')
        }
      }

      async function optimizePrompt() {
        if (busy || semanticLocked) return
        setBusy('optimize')
        setStatus(null)
        try {
          const value = await call('/gates/optimize', {
            method: 'POST',
            body: JSON.stringify({ repo: targetRepo, prompt: current.semantic.prompt, model: current.semantic.model }),
          })
          if (!value || value.ok === false) throw new Error(displayedError(value) || 'Le serveur n’a renvoyé aucune consigne.')
          const text = String(value.text || '').trim()
          if (!text) throw new Error('Le modèle a renvoyé une réponse vide.')
          setDraftConfig({ ...current, semantic: { ...current.semantic, prompt: text } })
          setStatus({ tone: 'ok', text: 'La consigne a été mise à jour. Vérifiez-la, puis cliquez sur « Enregistrer ».' })
        } catch (error) {
          setStatus({ tone: 'error', text: 'Échec de l’optimisation de la consigne : ' + String((error && error.message) || error) })
        } finally {
          setBusy('')
        }
      }

      const setSemantic = (next) => setDraftConfig({ ...current, semantic: { ...current.semantic, ...next } })
      const toggleRule = (id, next) => setDraftConfig({
        ...current,
        rules: current.rules.map((rule) => (rule.id === id ? { ...rule, enabled: next } : rule)),
      })
      const applyScope = (next) => {
        setScope(next)
        setGateDraft(null)
        setStatus(null)
        setPreview(null)
      }
      const requestScope = (next) => {
        if (!next || next === scope) return
        if (dirty) {
          setPendingSwitch({ ...(pendingSwitch || {}), type: 'scope', next })
          setStatus(null)
          return
        }
        setPendingSwitch(null)
        applyScope(next)
      }
      const cancelSwitch = () => setPendingSwitch(pendingSwitch && pendingSwitch.repoHeld === true ? { repoHeld: true } : null)
      const confirmScopeSwitch = () => {
        const next = scopeConfirm ? pendingSwitch.next : ''
        setPendingSwitch(null)
        if (next) applyScope(next)
      }
      const cancelRepoSwitch = () => {
        loadSeqRef.current += 1
        modelsSeqRef.current += 1
        setModels((prev) => (prev.loading ? { ...prev, loading: false } : prev))
        const panelRepoNow = gateDraftRepo(draftRef.current) || gateDataRepo(dataRef.current)
        if (panelRepoNow) loadModels(panelRepoNow)
        setPendingSwitch({ repoHeld: true })
      }
      const confirmRepoSwitch = () => {
        setGateDraft(null)
        setStatus(null)
        setPreview(null)
        setPendingSwitch(null)
        load()
      }
      const semanticOn = current.semantic.off !== true && current.semantic.enabled === true
      const semanticState = !semanticOn
        ? 'Relecture automatique désactivée. Les règles de validation restent actives.'
        : !current.semantic.model
          ? 'La relecture est activée, mais aucun modèle n’est sélectionné. Elle sera ignorée et les règles de validation resteront appliquées.'
          : data?.config?.semantic?.mode === 'block'
            ? 'Relecture activée. En mode bloquant, un refus du modèle bloque la fusion ou la publication.'
            : 'Relecture activée. En mode avertissement, un refus du modèle déclenche un avertissement sans bloquer la fusion ou la publication.'
      const enabledRules = current.rules.filter((rule) => rule.enabled).length

      return h(Section, { key: 'gate', title: 'Règles de validation' },
        h(Hint, null, 'Les règles vérifient uniquement le texte à envoyer, sans modifier les autorisations des outils. Une règle désactivée ne participe plus aux vérifications.'),
        h('div', { className: 'dt-field sa-fit-segmented' },
          h('span', { className: 'dt-field-head' }, h('span', null, 'Portée')),
          h(SegmentedControl, {
            id: 'gate-scope',
            options: GATE_SCOPES(),
            value: scope,
            label: 'Portée des règles de validation',
            onChange: requestScope,
          }),
          h('small', null, GATE_SCOPE_HINTS()[scope] || '')),
        scopeConfirm
          ? h('div', { className: 'dt-banner', role: 'group', 'aria-label': 'Confirmer le changement de portée' },
            h('p', null, 'Des modifications ne sont pas enregistrées. Si vous passez à « ' + (GATE_LAYER_LABELS()[pendingSwitch.next] || pendingSwitch.next) + ' », ce brouillon sera perdu.'),
            h('div', { className: 'dt-actions dt-banner-actions' },
              h(Btn, { size: 'sm', variant: 'ghost', onClick: cancelSwitch }, 'Annuler'),
              h(Btn, { size: 'sm', variant: 'primary', onClick: confirmScopeSwitch }, 'Abandonner le brouillon et changer de portée')))
          : null,
        repoConfirm
          ? h('div', { className: 'dt-banner', role: 'group', 'aria-label': 'Confirmer le changement de dépôt' },
            h('p', null, 'Le dépôt actif est maintenant « ' + repo + ' ». Ce panneau affiche encore la configuration de « ' + panelRepo + ' ». Votre brouillon n’est pas enregistré.'),
            h('div', { className: 'dt-actions dt-banner-actions' },
              h(Btn, { size: 'sm', variant: 'ghost', onClick: cancelRepoSwitch }, 'Annuler'),
              h(Btn, { size: 'sm', variant: 'primary', onClick: confirmRepoSwitch }, 'Abandonner le brouillon et changer de dépôt')))
          : null,
        repoHeld
          ? h('div', { className: 'dt-banner' },
            h('p', null, 'Brouillon conservé : le panneau affiche toujours « ' + panelRepo + ' ». Il ne passera à « ' + repo + '.'),
            h('div', { className: 'dt-actions dt-banner-actions' },
              h(Btn, { size: 'sm', variant: 'primary', onClick: confirmRepoSwitch }, 'Abandonner le brouillon et changer de dépôt')))
          : null,
        h('p', { className: 'dt-hint' }, 'Fichier de configuration : ', h('span', { className: 'dt-mono' }, scopePath || '(aucun chemin renvoyé par le serveur)')),
        !readOnly && data && extendsDetached
          ? h('p', { className: 'dt-hint' },
            'Ce niveau utilise ' + gateExtendsDetachedText(rawExtends) + ' pour ne pas hériter des règles des niveaux précédents. L’enregistrement conserve ce réglage et ne réintègre pas ces règles.')
          : null,
        !data && !loadError ? h('p', { className: 'dt-hint' }, 'Chargement de la configuration des règles de validation…') : null,
        loadError
          ? h('div', { className: 'dt-banner dt-danger' },
            h('p', { className: 'dt-error', role: 'alert' }, 'Impossible de charger la configuration des règles de validation : ' + loadError),
            h('div', { className: 'dt-actions dt-banner-actions' },
              h(Btn, { size: 'sm', variant: 'outline', onClick: () => { load() } }, 'Recharger')))
          : null,
        data
          ? h('div', { className: 'dt-subhead' },
            h('span', null, 'Règles actives : ' + enabledRules + ' / ' + current.rules.length),
            readOnly ? h(Tag, { tone: 'neutral' }, 'Lecture seule') : null)
          : null,
        data
          ? h('ul', { className: 'dt-rules' }, current.rules.map((rule) => {
            const displayed = displayedGateRule(data, rule)
            const open = advanced === rule.id
            const disabledLayer = gateDisabledLayer(data, rule.id)
            const lockedByLaterLayer = Boolean(disabledLayer && GATE_LAYER_RANK[disabledLayer] > GATE_LAYER_RANK[scope])
            return h('li', { key: rule.id, className: 'dt-rule' },
              h('div', { className: 'dt-row-main' },
                h('div', { className: 'dt-row-title' },
                  h('span', { className: 'dt-row-name' }, displayed.label),
                  h(Tag, { tone: rule.severity === 'warn' ? 'warning' : 'quiet' }, rule.severity === 'warn' ? 'Avertissement' : 'Blocage'),
                  gateLayerNames(data, rule.id).map((name) => h(Tag, { key: name, tone: 'outline' }, GATE_LAYER_LABELS()[name]))),
                h('div', { className: 'dt-hint' }, displayed.description || 'Aucune description'),
                !rule.enabled
                  ? h('div', { className: 'dt-hint' }, readOnly
                    ? 'Règle désactivée : elle ne participe pas aux vérifications.'
                    : lockedByLaterLayer
                      ? disabledLayer === 'local'
                        ? 'Cette règle a été désactivée au niveau local (.superagent/gates.local.json), qui est prioritaire sur tous les autres. Vous ne pouvez pas la réactiver dans ce panneau : modifiez directement ce fichier.'
                        : '« ' + GATE_LAYER_LABELS()[disabledLayer] + ' », qui est prioritaire. Vous ne pouvez pas la réactiver ici : passez au niveau « ' + GATE_LAYER_LABELS()[disabledLayer] + ' ».'
                      : disabledLayer === scope
                        ? 'Désactivée à ce niveau, cette règle ne participe pas aux vérifications. Si vous la réactivez, la règle complète sera enregistrée à ce niveau.'
                        : 'Un niveau précédent a désactivé cette règle. Si vous la réactivez ici, la règle complète sera enregistrée à ce niveau.')
                  : null,
                h(DisclosureRow, {
                  title: 'Options avancées',
                  icon: h(Icon, { name: 'question', size: 14 }),
                  open,
                  bodyId: 'gate-rule-' + rule.id + '-body',
                  onToggle: () => setAdvanced(open ? '' : rule.id),
                }, h('div', { className: 'dt-rule-body' },
                  h('div', { className: 'dt-field' },
                    h('span', { className: 'dt-field-head' }, h('span', null, 'Type de règle')),
                    h('small', null, GATE_TYPE_LABELS()[rule.type] || rule.type)),
                  rule.pattern
                    ? h('div', { className: 'dt-field' },
                      h('span', { className: 'dt-field-head' }, h('span', null, 'Expression régulière')),
                      h('span', { className: 'dt-mono' }, rule.pattern))
                    : null,
                  h('div', { className: 'dt-field' },
                    h('span', { className: 'dt-field-head' }, h('span', null, 'Message affiché si la règle se déclenche')),
                    h('small', null, displayed.message || 'Aucun message')),
                  h('div', { className: 'dt-field' },
                    h('span', { className: 'dt-field-head' }, h('span', null, 'Événements déclencheurs')),
                    h('small', null, (rule.triggers || []).map((item) => GATE_TRIGGER_LABELS()[item] || item).join(', ') || 'Aucun déclencheur indiqué'))))),
              h('div', { className: 'dt-rule-switch' },
                h(Toggle, {
                  id: 'gate-rule-' + rule.id + '-switch',
                  checked: rule.enabled,
                  disabled: readOnly || lockedByLaterLayer,
                  label: 'Activer la règle « ' + displayed.label + ' »',
                  onChange: (next) => toggleRule(rule.id, next),
                })))
          }))
          : null,
        !readOnly && data && layerExtends
          ? h('div', { className: 'dt-banner dt-danger' },
            h('p', { className: 'dt-error', role: 'alert' },
              'Ce niveau utilise ' + gateExtendsText(rawExtends) + ' (règles partagées). Enregistrer depuis ce panneau remplacerait tout le niveau et effacerait ces règles. L’enregistrement y est donc désactivé. Modifiez directement le fichier de configuration : '
              + (scopePath || '(aucun chemin renvoyé par le serveur)')))
          : null,
        !readOnly && data
          ? h('div', { className: 'dt-savebar' },
            h('p', { className: 'dt-hint', 'aria-live': 'polite' },
              busy === 'save' ? 'Enregistrement…' : layerExtends ? 'Enregistrement désactivé : ce niveau utilise extends' : dirty ? 'Modifications non enregistrées' : 'Aucune modification à enregistrer'),
            h(Btn, {
              size: 'sm',
              variant: 'ghost',
              disabled: !dirty || Boolean(busy),
              onClick: () => {
                setGateDraft(null)
                setStatus(null)
                setPendingSwitch(null)
                if (repoMismatch) load()
              },
            }, 'Abandonner les modifications'),
            h(Btn, { size: 'sm', variant: 'primary', disabled: !dirty || Boolean(busy) || layerExtends, onClick: save }, busy === 'save' ? 'Enregistrement…' : 'Enregistrer'))
          : null,
        status
          ? h('p', { className: status.tone === 'error' ? 'dt-error' : 'dt-hint', role: status.tone === 'error' ? 'alert' : 'status' }, status.text)
          : null,
        h(Hint, null, 'L’enregistrement remplace la configuration de tout le niveau, mais conserve les règles déjà redéfinies ici. Les règles héritées que vous n’avez pas modifiées continuent de suivre les niveaux précédents. Désactiver une règle l’exclut des vérifications. Sa réactivation enregistre la règle complète à ce niveau.'),
        data
          ? h('div', { className: 'dt-part' },
            h('div', { className: 'dt-subhead' }, h('span', null, 'Aperçu de la validation')),
            h(Hint, null, 'L’aperçu utilise la configuration enregistrée. Enregistrez vos modifications pour voir leur effet.'),
            h('div', { className: 'dt-field' },
              h('label', { className: 'dt-field-head', htmlFor: 'gate-preview-trigger' }, h('span', null, 'Événement déclencheur')),
              h('select', {
                className: 'dt-select',
                id: 'gate-preview-trigger',
                value: trigger,
                onChange: (event) => { setTrigger(event.target.value); setPreview(null) },
              }, Object.keys(GATE_TRIGGER_LABELS()).map((value) => h('option', { key: value, value }, GATE_TRIGGER_LABELS()[value])))),
            h('div', { className: 'dt-field' },
              h('label', { className: 'dt-field-head', htmlFor: 'gate-preview-text' }, h('span', null, 'Texte à tester')),
              h('textarea', {
                className: 'dt-textarea',
                id: 'gate-preview-text',
                rows: 4,
                value: sample,
                placeholder: 'Collez ici le texte à vérifier.',
                onChange: (event) => { setSample(event.target.value); setPreview(null) },
              })),
            h('div', { className: 'dt-actions' },
              h(Btn, { size: 'sm', variant: 'outline', disabled: Boolean(busy), onClick: runPreview }, busy === 'preview' ? 'Aperçu en cours…' : 'Lancer l’aperçu'),
              GATE_SEMANTIC_TRIGGERS.includes(trigger)
                ? h(Tag, { tone: 'info' }, semanticOn ? 'Cet événement prévoit aussi une relecture par le modèle' : 'Cet événement permet une relecture par le modèle (actuellement désactivée)')
                : null),
            preview && preview.failed
              ? h('p', { className: 'dt-error', role: 'alert' }, 'Échec de l’aperçu : ' + preview.failed)
              : preview
                ? h('div', { className: preview.ok ? 'dt-banner' : 'dt-banner dt-danger' },
                  h('p', { className: 'dt-banner-label' },
                    preview.ok ? 'Validation réussie : aucun blocage' : 'Règles déclenchées : ' + ((preview.hits || []).length) + ' au total'),
                  (preview.hits || []).map((hit) => h('p', { key: hit.id || hit.label, className: 'dt-hint' },
                    (hit.severity === 'error' ? 'Blocage · ' : 'Avertissement · ') + (panelLocale === 'fr' && hit.displayLabel || hit.label || hit.id) + ' : ' + (panelLocale === 'fr' && hit.displayMessage || hit.message || ''))),
                  preview.semantic && preview.semantic.warning
                    ? h('p', { className: 'dt-hint' }, 'Relecture par le modèle : ' + (panelLocale === 'fr' && preview.semantic.displayWarning || preview.semantic.warning))
                    : null,
                  preview.semantic && preview.semantic.skipped
                    ? h('p', { className: 'dt-hint' }, 'Relecture par le modèle ignorée : elle ne s’applique qu’aux fusions et aux publications, et seulement si elle est activée et qu’un modèle est sélectionné.')
                    : null)
                : null)
          : null,
        data
          ? h('div', { className: 'dt-part' },
            h('div', { className: 'dt-subhead' }, h('span', null, 'Relecture par le modèle')),
            h(Hint, null, 'Le modèle relit uniquement les textes de fusion et de publication. Les règles de validation contrôlent les réponses aux tickets et aux demandes de fusion sans les envoyer au modèle. Si le modèle est indisponible, un avertissement s’affiche. Les règles bloquantes restent actives.'),
            scope === 'project'
              ? h('div', { className: 'dt-switch-row' },
                h('div', { className: 'dt-field-head' }, h('span', null, 'Désactiver la relecture par le modèle pour ce projet')),
                h(Toggle, {
                  id: 'gate-semantic-off',
                  checked: current.semantic.off,
                  disabled: readOnly,
                  label: 'Désactiver la relecture par le modèle pour ce projet',
                  onChange: (next) => setSemantic({ off: next }),
                }))
              : h('div', { className: 'dt-switch-row' },
                h('div', { className: 'dt-field-head' }, h('span', null, 'Activer la relecture par le modèle')),
                h(Toggle, {
                  id: 'gate-semantic-enabled',
                  checked: current.semantic.enabled,
                  disabled: readOnly,
                  label: 'Activer la relecture par le modèle',
                  onChange: (next) => setSemantic({ enabled: next, off: next ? false : current.semantic.off }),
                })),
            h('div', { className: 'dt-field' },
              h('label', { className: 'dt-field-head', htmlFor: 'gate-semantic-model' }, h('span', null, 'Modèle')),
              h('select', {
                className: 'dt-select',
                id: 'gate-semantic-model',
                'aria-describedby': modelsUnavailable ? 'gate-models-error' : undefined,
                value: current.semantic.model,
                disabled: semanticLocked,
                onChange: (event) => setSemantic({ model: event.target.value }),
              }, gateModelOptions(current.semantic.model, modelsView).map((item) => h('option', { key: item.id || 'empty', value: item.id }, item.label === item.id ? item.id : item.label + ' (' + item.id + ')')))),
            h('div', { className: 'dt-actions' },
              h(Btn, {
                size: 'sm', variant: 'outline',
                'aria-disabled': models.loading,
                'aria-busy': models.loading,
                onClick: () => { if (!models.loading) loadModels() },
              }, models.loading ? 'Chargement…' : 'Charger la liste des modèles'),
              modelsUnavailable ? h('span', { className: 'dt-error', id: 'gate-models-error', role: 'status' },
                'Liste des modèles indisponible. ' +
                (current.semantic.model ? 'Le modèle sélectionné reste affiché, mais sa disponibilité est inconnue. ' : '') +
                'Vérifiez le service de modèles, puis rechargez la liste.') : null,
              modelsStale
                ? h('span', { className: 'dt-error' }, 'La liste des modèles appartient au dépôt « ' + modelsRepo + ' », mais le panneau affiche « ' + modelsPanelRepo + ' ». La liste a été ignorée. Rechargez-la.')
                : null,
              scope === 'project' ? h('span', { className: 'dt-hint' }, 'Au niveau « Projet », vous pouvez seulement désactiver la relecture par le modèle, sans changer de modèle ni modifier la consigne.') : null),
            h('div', { className: 'dt-field' },
              h('label', { className: 'dt-field-head', htmlFor: 'gate-semantic-prompt' }, h('span', null, 'Consigne de relecture')),
              h('textarea', {
                className: 'dt-textarea',
                id: 'gate-semantic-prompt',
                spellCheck: false,
                rows: 5,
                value: current.semantic.prompt,
                disabled: semanticLocked,
                placeholder: 'Indiquez ce que le modèle doit vérifier et demandez-lui une réponse au format JSON.',
                onChange: (event) => setSemantic({ prompt: event.target.value }),
              })),
            h('div', { className: 'dt-actions' },
              h(Btn, {
                size: 'sm', variant: 'outline', disabled: Boolean(busy) || semanticLocked,
                'aria-describedby': semanticLocked ? undefined : 'gate-optimize-help', onClick: optimizePrompt,
              }, busy === 'optimize' ? 'Optimisation…' : 'Optimiser la consigne avec le modèle'),
              !semanticLocked ? h('span', { className: 'dt-hint', id: 'gate-optimize-help' },
                'L’optimisation envoie la consigne au modèle, même si la relecture automatique est désactivée.') : null),
            h(Hint, null, semanticState))
          : null)
    }

    const profileLabel = profile => profile === 'desktop' ? 'Desktop' : 'Web'
    const shareKey = watcher => watcher.id + '|' + watcher.createdAt
    const shareStatus = {
      paused: 'En pause', error: 'En erreur', partial: 'Collecte partielle',
      complete: 'Dernière collecte complète', checked: 'Vérifié', waiting: 'En attente du premier relevé',
    }

    // Les lectures distantes restent hors des listes de veilles et de leurs commandes.
    function SharedWatches({ rows, profile }) {
      return h(Section, { titleId: 'sa-shared-title', title: 'Suivis en lecture seule', count: rows.length,
        hint: 'Seul le profil ' + profileLabel(profile) + ' interroge la forge. Aucun réveil dans cette session.' },
      h('ul', { className: 'dt-plain-list sa-shared' }, rows.map((row, i) =>
        h('li', { key: [row.host, row.repo, row.kind, i].join('|') },
          h('strong', null, watcherAddress(row)),
          h('div', null, watcherKind(row) + ' · ' + (shareStatus[row.status] || 'État inconnu')),
          row.lastPoll ? h(Hint, null, 'Dernière vérification · ', h('time', {
            title: row.lastPoll, dateTime: row.lastPoll,
          }, ageText(row.lastPoll))) : null,
          row.status === 'partial' && row.lastCompleteAt
            ? h(Hint, null, 'Dernière collecte complète · ' + ageText(row.lastCompleteAt)) : null))))
    }

    function WatchSharing({ profiles, sessionId, watchers, copyText }) {
      const [selection, select] = useState('')
      const [input, setInput] = useState('')
      const [preview, setPreview] = useState(null)
      const [feedback, setFeedback] = useState(null)
      const [busy, setBusy] = useState(false)
      const lock = useRef(false)
      const from = profileLabel(profiles.ownerProfile)
      const to = profileLabel(profiles.readerProfile)
      const own = watchers.filter(w => w.sessionId === sessionId && w.id && w.createdAt && !w.foreign
        && !w.needsReauth && ['github', 'gitlab'].includes(w.provider))
      const watcher = own.find(w => shareKey(w) === selection)
      const viewer = input.trim()
      const valid = watcher && /^[a-zA-Z0-9_.:@-]{1,200}$/.test(viewer) && !/^(?:worker-|\.{1,2}$)/i.test(viewer)
      const key = valid ? JSON.stringify([profiles.ownerProfile, sessionId, selection, viewer]) : null
      const current = key && preview?.key === key ? preview : null
      const revoke = current?.operation === 'revoke'
      const clear = () => { setPreview(null); setFeedback(null) }
      useEffect(() => {
        if (selection && !watcher) { select(''); clear() }
      }, [selection, Boolean(watcher)])
      const request = async apply => {
        if (!key || lock.current || (apply && !current)) return false
        lock.current = true
        setBusy(true)
        setFeedback(null)
        const payload = {
          action: apply ? 'share-apply' : 'share-preview',
          id: watcher.id, createdAt: watcher.createdAt, sessionId, viewer,
          ...(apply ? { operation: current.operation, confirmation: current.confirmation, confirm: true } : {}),
        }
        try {
          const result = await call('/watch', { method: 'POST', body: JSON.stringify(payload) })
          if (result?.ok !== true || result.ownerProfile !== profiles.ownerProfile || result.readerProfile !== profiles.readerProfile
            || result.applied !== apply || !['grant', 'revoke'].includes(result.operation)
            || (apply ? result.operation !== current.operation : !/^[0-9a-f]{64}$/.test(result.confirmation || ''))) {
            throw new Error('Résultat du partage incertain. Vérifiez de nouveau le partage.')
          }
          if (apply) {
            setFeedback({ key, text: (revoke ? 'Accès retiré' : 'Lecture autorisée') + ' · ' + watcherAddress(watcher)
              + ' · ' + watcherKind(watcher) + ' · ' + to + ' · ' + viewer })
          } else {
            setPreview({ key, operation: result.operation, confirmation: result.confirmation })
          }
          return true
        } catch (error) {
          setPreview(null)
          setFeedback({ key, error: true, text: apply && error?.resultUnknown
            ? 'La réponse a été interrompue. Vérifiez de nouveau le partage avant de poursuivre.'
            : error?.message || 'Impossible de vérifier le partage. Réessayez.' })
          return false
        } finally {
          lock.current = false
          setBusy(false)
        }
      }
      return h('details', { className: 'dt-card sa-sharing' },
        h('summary', null, 'Partage entre profils'),
        h('div', { className: 'dt-form' },
          h('div', null, 'Identifiant de cette session ' + from + ' · ', h('code', { id: 'sa-share-session' }, sessionId)),
          h('div', { className: 'dt-actions' }, h(Btn, { variant: 'outline', size: 'sm',
            onClick: () => copyText(sessionId, 'Identifiant de cette session copié.') }, 'Copier mon identifiant de session')),
          h(Hint, null, 'Pour consulter ici un suivi de ' + to + ', indiquez cet identifiant dans le volet de la session qui le gère.'),
          own.length ? h(React.Fragment, null,
            h('strong', null, 'Gérer l’accès d’une session ' + to),
            h(Field, { id: 'sa-share-watch', label: 'Suivi de cette session',
              help: watcher ? watcherAddress(watcher) + ' · ' + watcherKind(watcher) : undefined },
              h('select', { className: 'dt-select', value: watcher ? selection : '', disabled: busy,
                onChange: event => { select(event.target.value); clear() } },
                h('option', { value: '' }, 'Choisir un suivi'),
                own.map(w => h('option', { key: shareKey(w), value: shareKey(w) }, watcherAddress(w) + ' · ' + watcherKind(w))))),
            h(Field, { id: 'sa-share-viewer', label: 'Identifiant de la session ' + to,
              help: 'Copiez-le dans « Partage entre profils » sur ' + to + '. Utilisez le même identifiant pour retirer l’accès.' },
              h(Input, { value: input, autoComplete: 'off', spellCheck: false, disabled: busy,
                onChange: event => { setInput(event.target.value); clear() } })),
            viewer && !valid && watcher ? h(Hint, null, 'Utilisez l’identifiant exact, sans espace ni barre oblique.') : null,
            h('div', { className: 'dt-actions' },
              h(Btn, { size: 'sm', variant: 'outline', disabled: !valid, 'aria-busy': busy,
                onClick: () => request(false) }, 'Vérifier le partage')),
            feedback && feedback.key === key
              ? h('p', { className: feedback.error ? 'dt-error' : 'dt-hint', role: feedback.error ? 'alert' : 'status' }, feedback.text) : null,
            current ? h(ConfirmDialog, {
              open: true, title: revoke ? 'Retirer cet accès ?' : 'Autoriser la lecture seule ?',
              message: watcherAddress(watcher) + ' · ' + watcherKind(watcher) + '.\n'
                + 'De ' + from + ' (' + sessionId + ') vers ' + to + ' (' + viewer + ').\n'
                + (revoke ? 'Cette session ne verra plus l’état de ce suivi. La surveillance continuera sur ' + from + '.'
                  : 'La session pourra voir le dépôt, le type de suivi, son état et les dates de vérification. Elle ne recevra aucune alerte et ne pourra rien modifier. Vérifiez son identifiant sur ' + to + '.'),
              confirmLabel: revoke ? 'Retirer l’accès' : 'Autoriser la lecture',
              danger: revoke, preventDismissOnBusy: true, busyLabel: 'Enregistrement…', busyHint: 'Mise à jour du partage.',
              onConfirm: () => request(true), onClose: () => setPreview(null),
            }) : null) : null))
    }

    function SessionGoalEntry({ sessionId, children }) {
      const [open, setOpen] = useState(false)
      return h(DisclosureRow, {
        title: 'Objectif de la session',
        icon: h(Icon, { name: 'settings' }),
        open, onToggle: () => setOpen(value => !value),
        bodyId: open ? 'sa-session-goal-' + encodeURIComponent(sessionId) : undefined,
      }, children)
    }

    function SuperagentPage(props = {}) {
      const scope = props.scope === 'global' ? 'global' : 'session'
      const sessionId = scope === 'session' ? props.sessionId : null
      const missingSession = scope === 'session' && !sessionId
      /** Les filtres conservent les codes du serveur et affichent le résultat en français. */
      const [snap, setSnap] = useState({ loading: true, error: null, body: null })
      const [tab, selectTab] = useState('overview')
      const [notice, setNotice] = useState(null)
      const [form, setForm] = useState({ ...CREATE_WATCHER_VALUES })
      const createSessionId = scope === 'global' ? String(form.createSessionId || '') : sessionId
      let sessionCatalog = null
      let sessionCatalogMessage = null
      let sessionCatalogIds = []
      if (scope === 'global') {
        try {
          if (!hostSessions || !hostSessions.list || typeof hostSessions.list.getSnapshot !== 'function') {
            sessionCatalogMessage = 'Le catalogue des sessions de DSH est indisponible. Impossible de choisir une session cible.'
          } else {
            sessionCatalog = hostSessions.list.getSnapshot()
            const byId = sessionCatalog && sessionCatalog.byId && typeof sessionCatalog.byId === 'object' ? sessionCatalog.byId : {}
            sessionCatalogIds = Object.keys(byId).sort()
            if (sessionCatalog.phase === 'error') {
              sessionCatalogMessage = 'Impossible de lire la liste des sessions : ' + String(sessionCatalog.error || 'erreur inconnue')
            } else if (sessionCatalog.phase !== 'ready') {
              sessionCatalogMessage = 'Chargement des sessions…'
            } else if (sessionCatalogIds.length === 0) {
              sessionCatalogMessage = 'Aucune session disponible pour créer un suivi.'
            }
          }
        } catch (error) {
          sessionCatalog = null
          sessionCatalogMessage = 'Impossible de lire la liste des sessions : ' + String((error && error.message) || error)
        }
      }
      const createSessionReady = scope === 'session'
        ? Boolean(sessionId)
        : Boolean(sessionCatalog && sessionCatalog.phase === 'ready'
          && createSessionId && sessionCatalog.byId && sessionCatalog.byId[createSessionId])
      const [token, setToken] = useState('')
      const [goalDraft, setGoalDraft] = useState('')
      const [goalTouched, setGoalTouched] = useState(false)
      const [toastView, notify, clearToast, toastItem] = useToast()
      const setTab = next => {
        if (next !== tab) {
          clearToast()
          if (notice) setNotice(null)
        }
        selectTab(next)
      }
      const copyText = async (text, successMessage) => {
        try {
          if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
            notify('Presse-papiers indisponible dans cette fenêtre. Réessayez depuis une autre fenêtre DSH.', 'error')
            return false
          }
          await navigator.clipboard.writeText(text)
          notify(successMessage, 'info')
          return true
        } catch {
          notify('Copie impossible. Vérifiez l’accès au presse-papiers et réessayez.', 'error')
          return false
        }
      }
      const [editing, setEditing] = useState(null)
      const [draft, setDraft] = useState({})
      const touchedRef = useRef(new Set())
      const createTouchedRef = useRef(new Set())
      const createSnapshotRef = useRef({ ...CREATE_WATCHER_VALUES })
      const editSnapshotRef = useRef(null)
      const watcherDraftConfirmedRef = useRef(false)
      const credentialsDraftVersionRef = useRef(0)
      const credentialsSaveSeqRef = useRef(0)
      const goalDraftVersionRef = useRef(0)
      const goalSaveSeqRef = useRef(0)
      const setField = (next) => {
        const opening = editSnapshotRef.current && editSnapshotRef.current.values
        for (const key of Object.keys(next)) {
          if (opening && watcherSameValue(next[key], opening[key])) touchedRef.current.delete(key)
          else if (next[key] !== draft[key]) touchedRef.current.add(key)
        }
        setDraft(next)
      }
      const setCreateField = (key, value) => {
        if (['repo', 'watchKind', 'createSessionId'].includes(key) && value !== form[key]) {
          clearToast()
          if (notice) setNotice(null)
        }
        if (watcherSameValue(value, createSnapshotRef.current[key])) createTouchedRef.current.delete(key)
        else createTouchedRef.current.add(key)
        setForm({ ...form, [key]: value })
      }
      const [search, setSearchText] = useState('')
      const [glossary, setGlossary] = useState(false)
      const glossaryRows = () => [
        [BRAND, 'Un suivi associe un dépôt à une session.'],
        ['Surveiller', 'Vérifier régulièrement les tickets et PR, écarter les doublons et laisser passer le délai après ses propres actions.'],
        ['Traiter', 'Réveiller la session pour traiter les éléments selon le fichier AGENTS.md du dépôt, puis les marquer avec watch_ack.'],
        ['Réveil', 'Lorsque la session est libre (idle), lui envoyer un message identifié par « ' + BRAND + ' ».'],
        ['Filtres', 'Limiter par étiquette ou personne assignée et exclure les robots, les brouillons ou les éléments fermés.'],
        ['Plages actives', 'activeHours accepte plusieurs plages, par exemple 09:00-12:00,14:00-23:00. En dehors de ces plages, les éléments sont conservés sans réveil.'],
        ['Exécution isolée', 'L’option isolated crée un worktree Git temporaire par réveil. Les modifications restent dans cette copie, hors de l’espace principal.'],
        ['ack', 'Marquer l’élément traité avec l’étiquette « ' + (ACK_DEFAULTS && ACK_DEFAULTS.github ? ACK_DEFAULTS.github : 'SuperAgent:traité') + ' » pour l’ignorer lors des prochaines vérifications.'],
        ['goal', 'Objectif de session (ctx.goals), partagé avec la commande /goal.'],
        ['Identifiants', 'Le jeton est conservé côté serveur. Le panneau indique seulement s’il est configuré.'],
        ['Limites', 'Deux limites réglables : par défaut 6 réveils par heure par suivi et 12 par session. Elles sont distinctes des limites GitHub.'],
        ['Sans action', 'La session réveillée n’a pas appelé watch_ack. Après deux réveils consécutifs sans action, un avertissement apparaît dans « Points à vérifier ».'],
        ['Copie temporaire', 'Worktree Git réservé à l’exécution isolée. Il est supprimé après utilisation et ne change pas l’espace principal.'],
        ['Suivi', 'Associer un dépôt à une session pour la réveiller lorsqu’une activité est détectée.'],
        ['Vérification périodique', 'Interroger régulièrement GitHub pour détecter les changements. En cas d’échec, les essais sont automatiquement espacés.'],
        ['Limitation', 'Par défaut, 12 réveils par heure par session et 6 par suivi. Les éléments en excès sont mis en attente pour la vérification suivante.'],
        ['Mode SuperAgent', 'Ce mode distribue les événements externes aux sessions configurées. Sélectionnez SuperAgent lors de la création de la session.'],
        ['Règles de distribution', 'Le Hub choisit une session dans cet ordre : destination explicite, correspondance avec une expression régulière, session par défaut (default), puis choix parmi les candidates (llm).'],
        ['Sans destination', 'En l’absence de règle correspondante, l’événement reste dans la boîte de réception. Attribuez-lui une destination pour le traiter.'],
      ]
      const [update, setUpdate] = useState(null)
      const [checking, setChecking] = useState(false)
      const [settingsSection, setSettingsSection] = useState('source')
      const [reasonFilter, setReasonFilter] = useState(null)
      const [badgeFilter, setBadgeFilter] = useState(null)
      const [problemsOnly, setProblemsOnly] = useState(false)
      const [stateFilter, setStateFilter] = useState(null)
      const [ghDir, setGhDir] = useState('')
      const [giteeToken, setGiteeToken] = useState('')
      const [traceResult, setTraceResult] = useState(null)
      const traceSeqRef = useRef(0)
      // Invalider aussi les réponses en vol, même si le même numéro est
      // ressaisi avant le retour de la première demande de parcours.
      const clearTrace = () => {
        traceSeqRef.current++
        setTraceResult(null)
      }
      const setSearch = value => {
        if (value !== search && (traceResult || traceSeqRef.current)) clearTrace()
        setSearchText(value)
      }
      const [updateResult, setUpdateResult] = useState(null)
      const [tabNameDraft, setTabNameDraft] = useState(() => tabNameLabel())
      // #29 : jeton GitLab personnel (stocké à part des jetons Gitee/GitHub ; vide =
      const [gitlabToken, setGitlabToken] = useState('')
      useEffect(() => subscribeTabName((next, previous) => {
        setTabNameDraft((current) => (normalizeTabName(current) === previous ? next : current))
      }), [])
      const updateAvailable = Boolean(update?.latest && !update.error && update.hasUpdate)
      const updateAwaitingReload = Boolean(updateResult && updateResult.needsReload === true
        && update && updateResult.installedVersion === update.latest)
      const openSettings = (section) => {
        setSettingsSection(section)
        setTab('settings')
        // précédent — le titre de la section le reprend après le rendu (setTimeout 0,
        // le motif déjà employé par Modal). Aucune requête n'est émise.
        setTimeout(() => {
          const title = document.getElementById('sa-settings-title-' + section)
          if (title && typeof title.focus === 'function') { try { title.focus() } catch {} }
        }, 0)
      }
      // Réglages → Sources : enregistrer / rétablir le nom d’onglet par défaut. Réenregistrement immédiat après l’enregistrement : l’onglet de la GUI courante change sur-le-champ ;
      // quand l’écriture est impossible (localStorage désactivé), le nom ne vaut que pour cette session — il faut le dire franchement, pas prétendre qu’il est enregistré.
      const saveTabNameDraft = () => {
        const result = saveTabName(tabNameDraft)
        setTabNameDraft(result.label)
        notify(result.persisted
          ? 'Nom de l’onglet enregistré : ' + result.label
          : 'L’onglet a été renommé « ' + result.label + ' ». Le stockage local du navigateur est indisponible. Le nom par défaut sera rétabli après actualisation.',
        result.persisted ? 'info' : 'error')
      }
      const resetTabNameDraft = () => {
        const previous = tabNameLabel()
        const result = saveTabName('')
        setTabNameDraft(result.label)
        notify(result.persisted
          ? 'Nom par défaut de l’onglet rétabli : ' + result.label
          : 'Le nom par défaut a été rétabli pour cette session : « ' + result.label + ' ». L’ancien nom n’a pas pu être effacé du stockage du navigateur. Après rechargement, il pourrait redevenir « ' + previous + ' »',
        result.persisted ? 'info' : 'error')
      }

      // Chaque panneau valide sa propre copie. Une autre vue ouverte sur
      // la même session peut avoir reçu une réponse plus récente.
      const stateCache = useRef(null)
      // Ne conserver que les empreintes des boîtes ouvertes dans ce panneau.
      // Aucun titre, contenu, identifiant de ligne ou réglage persistant.
      const openInboxes = useRef(new Set())
      const keepOpenInboxes = rows => {
        const keep = new Set()
        for (const w of rows || []) {
          if (w.kind !== 'repository' || !openInboxes.current.has(w.actionRevision)) continue
          const status = w.repositoryStatus
          const sources = Array.isArray(status?.sources) ? status.sources : []
          if (w.needsReauth || w.lastError || Object.values(status?.coverage || {}).some(c => c.status === 'forbidden')) continue
          if (sources.some(s => s.status === 'forbidden' || [401, 404, 410].includes(s.httpStatus)
              || (s.httpStatus === 403 && s.status !== 'deferred'))) continue
          const quota = w.deferReason === 'ratelimit' || sources.some(s => s.status === 'deferred' && [403, 429].includes(s.httpStatus))
          if (status?.notifications?.length || quota) keep.add(w.actionRevision)
        }
        openInboxes.current = keep
      }
      const loadSeqRef = useRef(0)
      const latestLoadRef = useRef(null)
      const load = useCallback((force = false) => {
        if (missingSession) return Promise.resolve(null)
        const seq = ++loadSeqRef.current
        const job = (async () => {
          const statePath = scope === 'global'
            ? '/state?scope=global'
            : '/state?sessionId=' + encodeURIComponent(String(sessionId))
          const previous = stateCache.current
          const sameView = !previous || previous.path === statePath
          if (!sameView) clearTrace()
          const hasBody = sameView && (previous ? previous.hasBody : Boolean(snap.body))
          const etag = force === true || !sameView ? null : previous ? previous.etag : readStateEtag(statePath)
          function remember(tag, hasBody) {
            stateCache.current = { path: statePath, etag: tag, hasBody, stale: !hasBody }
            writeStateEtag(statePath, tag)
          }
          try {
            let meta = {}
            let body = await call(statePath, etag ? { headers: { 'if-none-match': etag } } : undefined, false, meta)
            if (seq !== loadSeqRef.current) return await (latestLoadRef.current || null)
            if (meta.notModified) {
              if (hasBody && etag && (!meta.etag || meta.etag === etag)) {
                remember(etag, true)
                setSnap((prev) => prev.error || prev.loading
                  ? { loading: false, error: null, body: prev.body }
                  : prev)
                return body
              }
              // Sans copie correspondante, une seule relance sans condition.
              remember(null, false)
              meta = {}
              body = await call(statePath, undefined, false, meta)
              if (seq !== loadSeqRef.current) return await (latestLoadRef.current || null)
              if (meta.notModified) throw new Error('DSH n’a pas renvoyé les données du panneau. Réessayez.')
            }
            keepOpenInboxes(body?.watchers)
            remember(body ? meta.etag : null, Boolean(body))
            try { syncTabNameBrand(body && body.brandName, body && body.locale) } catch {}
            setSnap({ loading: false, error: null, body })
            return body
          } catch (error) {
            if (seq !== loadSeqRef.current) return await (latestLoadRef.current || null)
            const message = String((error && error.message) || error)
            if (error?.stateDenied) {
              remember(null, false)
              clearTrace()
              openInboxes.current = new Set()
              setGlossary(false)
              setNotice(null)
              clearToast()
              setSnap({ loading: false, error: message, body: null, denied: true })
            } else {
              const last = stateCache.current
              stateCache.current = last?.path === statePath
                ? { ...last, stale: true }
                : { path: statePath, hasBody, etag, stale: true }
              setSnap((prev) => prev.denied || (prev.error === message && !prev.loading)
                ? prev
                : { ...prev, loading: false, error: message })
            }
            return null
          }
        })()
        latestLoadRef.current = job
        return job
      }, [sessionId, scope, missingSession])

      useEffect(() => { ensurePortedCss() }, [])
      usePoll(load, POLL_MS, !missingSession)
      useEffect(() => {
        if (scope !== 'global' || !hostSessions || !hostSessions.list
          || typeof hostSessions.list.getSnapshot !== 'function' || typeof hostSessions.refresh !== 'function') return undefined
        let current
        try { current = hostSessions.list.getSnapshot() } catch { return undefined }
        if (current.phase === 'ready') return undefined
        let alive = true
        Promise.resolve().then(() => hostSessions.refresh())
          .then(() => { if (alive) load() })
          .catch((error) => {
            if (alive) setNotice({ ok: false, text: 'Impossible de lire la liste des sessions : ' + String((error && error.message) || error) })
          })
        return () => { alive = false }
      }, [scope, load])

      const body = snap.body || {}
      applyServerPanelLocale(body.locale)
      const DEFAULTS = { ...body.defaults, ackLabels: body.defaultAckLabels }
      // Référence issue #11.
      const BRAND = displayBrand(typeof body.brandName === 'string' && body.brandName.trim())
      const ACK_DEFAULTS = body.defaultAckLabels || null
      const watchers = body.watchers || []
      const sessionTag = sessionLabels(watchers)
      const providerLabels = { github: 'GitHub', gitlab: 'GitLab', gitee: 'Gitee' }
      const resultLabel = code => {
        if (code !== 'ratelimit') return Object.hasOwn(DEFER_LABELS, code)
          ? DEFER_LABELS[code] : 'Vérification en attente'
        const providers = new Set(watchers.filter(w => w.deferReason === code).map(w => w.provider || 'github'))
        const [provider] = providers
        const forge = providers.size === 1 && Object.hasOwn(providerLabels, provider) ? ' ' + providerLabels[provider] : ''
        return 'Limite de requêtes' + forge + ' atteinte'
      }
      useWaitClock(watchers, setSnap)
      const allPaused = watchers.length > 0 && watchers.every(w => w.enabled === false)
      const canWake = w => w.enabled !== false && !w.observe && !['observe', 'inbox'].includes(w.repositoryRule?.delivery)
      const canNotify = watchers.some(canWake)
      const modular = body.modular && typeof body.modular === 'object' ? body.modular : null
      const hasExternalModularActions = Boolean(props.modularActions || typeof props.onModularAction === 'function')
      const scopedWriteSessionId = scope === 'session' ? sessionId : null
      const scopedRead = path => scopedWriteSessionId
        ? path + (path.includes('?') ? '&' : '?') + 'sessionId=' + encodeURIComponent(scopedWriteSessionId)
        : path
      const withWriteScope = (payload) => scopedWriteSessionId ? { ...payload, sessionId: scopedWriteSessionId } : payload
      const writeDraft = (context, done) => run(() => call('/draft', {
        method: 'POST', body: JSON.stringify(withWriteScope(context)),
      }), done, { draft: true })
      const persistDraft = (body, context) => writeDraft({ ...context, body }, 'Brouillon enregistré')
      const modularActions = {
        ...(modular && modular.actions === true && !hasExternalModularActions ? {
          resume: (ticketId) => run(() => call('/tickets', { method: 'POST', body: JSON.stringify(withWriteScope({ action: 'resume', ticketId })) }), 'Demande de reprise envoyée'),
          stop: (ticketId) => run(() => call('/tickets', { method: 'POST', body: JSON.stringify(withWriteScope({ action: 'stop', ticketId })) }), 'Ticket arrêté'),
          flush: () => run(() => call('/outbox', { method: 'POST', body: JSON.stringify(withWriteScope({})) }), 'Boîte d’envoi actualisée'),
          ...(scope === 'global' ? {
            pauseProcessing: (paused) => run(() => call('/tickets', { method: 'POST', body: JSON.stringify({ action: paused ? 'pause-processing' : 'resume-processing' }) }), paused ? 'Exécutant suspendu' : 'Exécutant relancé'),
          } : {}),
          save: persistDraft, replaceDraft: persistDraft,
          clear: context => writeDraft({ ...context, clear: true }, 'Brouillon effacé'),
        } : {}),
        ...(props.modularActions || {}),
      }
      const applyWatcherEditor = (watcher, nextKey) => {
        const values = watcherValuesFrom(watcher, ACK_DEFAULTS)
        setEditing(nextKey)
        touchedRef.current = new Set()
        editSnapshotRef.current = nextKey ? { key: nextKey, createdAt: watcher.createdAt, values } : null
        setDraft({
          watchKind: values.watchKind,
          ...(values.repositoryRule ? { repositoryRule: values.repositoryRule } : {}),
          audit: values.audit,
          adversarialAudit: values.adversarialAudit,
          auditMode: values.auditMode,
          intervalSec: watcherNumberText(watcher.intervalSec ?? 60),
          labels: (watcher.filters && watcher.filters.labels ? watcher.filters.labels : []).join(','),
          ignoreLabels: (watcher.filters && watcher.filters.ignoreLabels ? watcher.filters.ignoreLabels : []).join(','),
          assignee: (watcher.filters && watcher.filters.assignee) || '',
          activeHours: watcher.activeHours || '',
          goal: watcher.note || (typeof watcher.goal === 'string' ? watcher.goal : (watcher.goal && watcher.goal.objective) || ''),
          ackLabel: watcher.ackLabel || ackLabelFallback(watcher, ACK_DEFAULTS),
          onlyAssigned: !!(watcher.filters && watcher.filters.onlyAssigned),
          onlyNewComments: !!(watcher.filters && watcher.filters.onlyNewComments),
          allowAuthors: (watcher.filters && watcher.filters.allowAuthors ? watcher.filters.allowAuthors : []).join(', '),
          observe: !!watcher.observe,
          isolated: !!watcher.isolated,
          workdir: watcher.workdir || '',
          batchLimit: watcherNumberText(watcher.batchLimit),
          maxWakesPerHour: watcherNumberText(watcher.maxWakesPerHour),
          sessionMaxWakes: watcherNumberText(watcher.sessionMaxWakes),
          isolateKeepDays: watcherNumberText(watcher.isolateKeepDays),
          maxIsolated: watcherNumberText(watcher.maxIsolated),
          priorityReopened: (watcher.priority && watcher.priority.reopened) !== false,
          priorityComments: (watcher.priority && watcher.priority.comments) !== false,
          priorityLabels: (watcher.priority && watcher.priority.labels) !== false,
          priorityUnassigned: Boolean(watcher.priority && watcher.priority.unassigned) === true,
          priorityStale: Boolean(watcher.priority && watcher.priority.stale) === true,
        })
      }
      const editingWatcher = watchers.find((watcher) => watcherKeyOf(watcher) === editing)
      const editingOpening = editSnapshotRef.current && editSnapshotRef.current.key === editing
        ? editSnapshotRef.current.values
        : editingWatcher ? watcherValuesFrom(editingWatcher, ACK_DEFAULTS) : null
      const editingDirty = Boolean(editing && editingOpening && (
        touchedRef.current.size > 0 || watcherDirty({ ...editingOpening, ...draft }, editingOpening)))
      const pendingCollapseKey = glossary && glossary.type === 'watcher-draft' && !glossary.nextKey
        ? glossary.fromKey : null
      const displayedEditing = editing || pendingCollapseKey
      const toggleWatcherEditor = (watcher) => {
        clearToast()
        if (notice) setNotice(null)
        const key = watcherKeyOf(watcher)
        const nextKey = editing === key ? null : key
        if (editing && editingDirty) {
          watcherDraftConfirmedRef.current = false
          setGlossary({ type: 'watcher-draft', watcher, nextKey, fromKey: editing })
          if (!nextKey) setEditing(null)
          return
        }
        applyWatcherEditor(watcher, nextKey)
      }
      const dismissWatcherDraft = () => {
        if (glossary && glossary.type === 'watcher-draft' && !glossary.nextKey
          && !watcherDraftConfirmedRef.current) setEditing(glossary.fromKey)
        watcherDraftConfirmedRef.current = false
        setGlossary(false)
      }
      const sessionGoal = body.sessionGoal || null
      const credentials = body.credentials || { token: 'none', sshKeyPath: 'none' }
      const unrouted = body.unrouted && typeof body.unrouted === 'object'
        ? { count: Number(body.unrouted.count) || 0, recent: Array.isArray(body.unrouted.recent) ? body.unrouted.recent : [] }
        : { count: 0, recent: [] }

      useEffect(() => {
        if (goalTouched) return
        setGoalDraft(sessionGoal ? sessionGoal.objective || '' : '')
      }, [goalTouched, sessionGoal])

      const busyRef = useRef(false)
      const stale = Boolean(snap.error)
      const staleView = () => stateCache.current?.stale ?? stale
      const run = async (work, done, options = {}) => {
        if (options.watcher && staleView()) {
          if (options.rethrow) throw new Error(staleAction)
          return false
        }
        if (busyRef.current) {
          const error = new Error('Une action est déjà en cours. Attendez la fin avant de réessayer.')
          setNotice({ ok: false, text: error.message })
          if (options.rethrow) throw error
          return false
        }
        busyRef.current = true
        setNotice(null)
        try {
          const receipt = await work()
          if (options.requireReload || receipt?.verifyRule) {
            const body = await load(Boolean(receipt?.verifyRule))
            if (!body) throw new Error(options.reloadError || 'L’action a été envoyée, mais le résultat n’a pas pu être relu. Réessayez.')
            if (receipt?.verifyRule) {
              const saved = body.watchers?.find(w => w.id === receipt.id)
              if (!saved?.repositoryRule || !sameRepositoryRule(receipt.verifyRule, saved.repositoryRule)) {
                throw new Error('La règle relue sur le serveur ne correspond pas à votre saisie. Actualisez le suivi avant de le modifier.')
              }
              if (receipt.added) notify(receipt.added, receipt.warning ? 'error' : 'info')
            }
            if (options.afterReload) options.afterReload(body)
          }
          if (done) notify(done)
          if (!options.requireReload && !receipt?.verifyRule) await load()
          return true
        } catch (error) {
          const text = String((error && error.message) || error)
          // Le formulaire annonce déjà le conflit à côté de la commande de reprise.
          if (options.rethrow && error?.code === 'watcher_changed') {
            clearToast()
          } else {
            setNotice({ ok: false, text })
            notify(text, 'error')
          }
          try { await load(options.draft === true) } catch {   }
          if (options.rethrow) throw error
          return false
        } finally {
          busyRef.current = false
        }
      }

      /** Envoyer les modifications de la surveillance avec sa cible et sa génération. */
      const saveEdit = (watcher, anchor) => run(async () => {
        const verifyRule = watcher.kind === 'repository' && touchedRef.current.has('repositoryRule') && draft.repositoryRule
        const saved = await call('/watch', {
          method: 'POST',
          body: JSON.stringify((() => {
            const full = {
              repo: watcherRepoSpec(watcher),
              sessionId: watcher.sessionId,
              watchKind: watcher.kind === 'repository' ? 'repository' : watcher.kind === 'pr' ? 'pr' : 'issue',
              ...(watcher.kind === 'repository' && draft.repositoryRule ? { repositoryRule: repositoryPayload(draft.repositoryRule) } : {}),
              audit: !!draft.audit,
              adversarialAudit: !!draft.adversarialAudit,
              auditMode: draft.auditMode === 'inline' ? 'inline' : 'subagent',
              intervalSec: numberOrUndefined(draft.intervalSec) ?? watcher.intervalSec,
              filters: {
                labels: String(draft.labels ?? '').split(',').map((v) => v.trim()).filter(Boolean),
                ignoreLabels: String(draft.ignoreLabels ?? '').split(',').map((v) => v.trim()).filter(Boolean),
                onlyAssigned: !!draft.onlyAssigned,
                onlyNewComments: !!draft.onlyNewComments,
                assignee: String(draft.assignee ?? '').trim().replace(/^@/, '') || null,
                allowAuthors: String(draft.allowAuthors ?? '').split(',').map((v) => v.trim().replace(/^@/, '')).filter(Boolean),
              },
              activeHours: draft.activeHours || '',
              goal: draft.goal || '',
              ackLabel: String(draft.ackLabel ?? '').trim() || undefined,
              isolated: !!draft.isolated,
              workdir: draft.workdir || '',
              observe: !!draft.observe,
              isolateKeepDays: numberOrUndefined(draft.isolateKeepDays),
              maxIsolated: numberOrUndefined(draft.maxIsolated),
              priority: {
                reopened: draft.priorityReopened !== false,
                comments: draft.priorityComments !== false,
                labels: draft.priorityLabels !== false,
                unassigned: draft.priorityUnassigned === true,
                stale: draft.priorityStale === true,
              },
              batchLimit: numberOrUndefined(draft.batchLimit),
              maxWakesPerHour: numberOrUndefined(draft.maxWakesPerHour),
              sessionMaxWakes: numberOrUndefined(draft.sessionMaxWakes),
            }
            // Issue 116 : fusion champ par champ. Deux éditeurs peuvent partir des mêmes
            // réglages — l'un modifie la liste des auteurs, l'autre seulement un libellé.
            // Envoyer le groupe filters/priority entier ferait remonter l'ancienne valeur de
            // l'autre champ et la fusion serveur annulerait sa modification. On n'envoie donc
            // que les SOUS-CHAMPS touchés ; le serveur fusionne avec les valeurs persistées
            // (mergeFilters pour filters, fusion champ par champ pour priority).
            // Priorité documentée : le dernier enregistrement l'emporte champ par champ —
            // jamais un groupe entier par-dessus un autre.
            const FILTER_SUBFIELD = {
              labels: 'labels',
              ignoreLabels: 'ignoreLabels',
              onlyAssigned: 'onlyAssigned',
              onlyNewComments: 'onlyNewComments',
              assignee: 'assignee',
              allowAuthors: 'allowAuthors',
            }
            const PRIORITY_SUBFIELD = {
              priorityReopened: 'reopened',
              priorityComments: 'comments',
              priorityLabels: 'labels',
              priorityUnassigned: 'unassigned',
              priorityStale: 'stale',
            }
            const opened = editSnapshotRef.current
            const out = { repo: full.repo, sessionId: full.sessionId, id: watcher.id, createdAt: opened?.createdAt || watcher.createdAt,
              ...(watcher.kind === 'repository' && anchor ? anchor : {}) }
            // Le type doit partir inconditionnellement. Il est fixe en édition,
            // et n’envoyer que les champs touchés laisserait le serveur calculer l’id comme « issue » — modifier une veille PR en créerait silencieusement une veille issue.
            out.watchKind = full.watchKind
            const filtersPatch = {}
            const priorityPatch = {}
            for (const key of touchedRef.current) {
              if (watcher.kind === 'repository') {
                const mode = draft.repositoryRule?.delivery || watcher.repositoryRule?.delivery
                if (['batchLimit', 'maxWakesPerHour'].includes(key) && mode !== 'notify') continue
                if (key === 'sessionMaxWakes' && !['notify', 'digest'].includes(mode)) continue
                if (key === 'activeHours' && mode === 'observe') continue
              }
              if (key in FILTER_SUBFIELD) filtersPatch[FILTER_SUBFIELD[key]] = full.filters[FILTER_SUBFIELD[key]]
              else if (key in PRIORITY_SUBFIELD) priorityPatch[PRIORITY_SUBFIELD[key]] = full.priority[PRIORITY_SUBFIELD[key]]
              else if (Object.prototype.hasOwnProperty.call(full, key)) out[key] = full[key]
            }
            if (Object.keys(filtersPatch).length > 0) out.filters = filtersPatch
            if (Object.keys(priorityPatch).length > 0) out.priority = priorityPatch
            if (out.repositoryRule) out.expectedRepositoryRule = opened?.values?.repositoryRule || watcher.repositoryRule
            return out
          })()),
        })
        setEditing(null)
        touchedRef.current = new Set()
        editSnapshotRef.current = null
        if (verifyRule && saved?.id) return { id: saved.id, verifyRule }
      }, 'Enregistré · ' + watcherTarget(watcher), { rethrow: true, watcher: true })

      const act = (watcher, action, catchUp) => action === 'poll' && watcher.enabled === false ? false : run(async () => {
        await call('/watch', { method: 'POST', body: JSON.stringify(withWriteScope({ action, ...actionTarget(watcher), ...(catchUp ? { catchUp, sessionId: watcher.sessionId } : {}) })) })
      }, action === 'delete' ? 'Supprimé · ' + watcherTarget(watcher)
        : action === 'poll' ? 'Vérification lancée · ' + watcherTarget(watcher)
        : action === 'pause' ? 'Suspendu · ' + watcherTarget(watcher)
        : action === 'resume' ? 'Repris · ' + watcherTarget(watcher)
        : null, { watcher: true })

      const actBulk = (action, list) => {
        const targets = list.filter(w => action === 'pause' ? w.enabled : !w.enabled && !migrationPending(w))
        const count = targets.length
        const result = action === 'pause'
          ? (count === 1 ? 'Un suivi a été suspendu.' : count + ' suivis ont été suspendus.')
          : (count === 1 ? 'Un suivi a repris.' : count + ' suivis ont repris.')
        const reminder = action === 'resume' && list.some(migrationPending)
          ? ' Les suivis en attente de migration restent suspendus.' : ''
        return run(async () => {
          for (const watcher of targets) {
            if (staleView()) throw new Error(staleAction)
            await call('/watch', { method: 'POST', body: JSON.stringify(withWriteScope({ action, ...actionTarget(watcher) })) })
          }
        }, result + reminder, { watcher: true })
      }

      // Issue 152 : les actions groupées sont ancrées dans la liste des suivis qu'elles
      // appliquent. Après la disparition de la dernière cible (par exemple « Tout suspendre »
      // alors que tous les suivis visibles sont déjà actifs), le bouton correspondant se
      // démonte : s'il avait le focus, on le rend au titre de la liste (tabindex=-1) pour
      // que le clavier ne tombe pas sur <body>.
      const bulkListTitleRef = useRef(null)
      const pageTitleRef = useRef(null)
      // En cas de remontage, ne pas voler le focus si l’utilisateur a déjà
      // poursuivi la navigation pendant la requête.
      const restoreListFocus = async (event, work) => {
        const button = event?.currentTarget
        const focused = button && typeof document !== 'undefined' && document.activeElement === button
        const result = await work()
        if (focused && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => {
          if (document.activeElement === document.body && !button.isConnected) {
            if (!focusIfConnected(bulkListTitleRef.current)) focusIfConnected(pageTitleRef.current)
          }
        })
        return result
      }
      const runBulk = (action, event) => {
        const button = event && event.currentTarget
        const hadFocus = Boolean(button && typeof document !== 'undefined' && document.activeElement === button)
        return actBulk(action, visible).then((result) => {
          if (hadFocus) focusIfConnected(bulkListTitleRef.current)
          return result
        })
      }

      const addWatcher = (_values, anchor) => run(async () => {
        if (!createSessionReady) throw new Error('Session cible indisponible : ' + (sessionCatalogMessage || 'choisissez une session cible'))
        const value = { ...CREATE_WATCHER_VALUES, ...form }
        const created = await call('/watch', {
          method: 'POST',
          body: JSON.stringify((() => {
            // Issue 114 : ce qui est affiché est ce qui est envoyé.
            // — La référence de comparaison est toujours les VALEURS PAR DÉFAUT : une option
            //   reconduite d'une création précédente (intervalle, limites…) reste affichée
            //   dans le formulaire ; si elle était absorbée par la référence, elle ne partirait
            //   pas dans le POST suivant et le serveur appliquerait son propre défaut — un
            //   réglage fantôme (le formulaire montrait 180 s, le serveur a appliqué 60 s).
            // — Un champ masqué par la valeur courante (spec.when) n'est pas affiché : il ne
            //   doit pas partir (ex. les options d'isolation en mode « PR envoyées »).
            const fieldSpec = (key) => WATCHER_FIELD_SCHEMA().find((spec) => spec.key === key)
            const visible = (key) => {
              const spec = key.startsWith('priority') ? fieldSpec('priority') : fieldSpec(key)
              return !spec || !spec.when || !!spec.when(value)
            }
            const valueDirty = (key) => createTouchedRef.current.has(key) || !watcherSameValue(value[key], createSnapshotRef.current[key])
            const sendable = (key) => visible(key) && valueDirty(key)
            const payload = { repo: value.repo.trim(), sessionId: createSessionId }
            if (value.watchKind === 'repository') {
              return {
                ...payload, ...anchor, watchKind: 'repository', createOnly: true, repositoryRule: repositoryPayload(value.repositoryRule),
                intervalSec: numberOrUndefined(value.intervalSec) ?? 60, activeHours: value.activeHours || '',
                ...(['notify', 'digest'].includes(value.repositoryRule.delivery) ? { sessionMaxWakes: numberOrUndefined(value.sessionMaxWakes) } : {}),
                ...(value.repositoryRule.delivery === 'notify' ? {
                  batchLimit: numberOrUndefined(value.batchLimit), maxWakesPerHour: numberOrUndefined(value.maxWakesPerHour),
                } : {}),
              }
            }
            // Le type de surveillance est toujours soumis : il fixe le préfixe d’id côté serveur (`pr:`) ; s’il manque, la veille est créée comme une issue.
            payload.watchKind = value.watchKind === 'pr' ? 'pr' : 'issue'
            // Les trois champs d’audit ne sont visibles que pour le type PR (spec.when) — sendable intègre déjà cette condition.
            if (sendable('audit')) payload.audit = !!value.audit
            if (sendable('adversarialAudit')) payload.adversarialAudit = !!value.adversarialAudit
            if (sendable('auditMode')) payload.auditMode = value.auditMode === 'inline' ? 'inline' : 'subagent'
            if (sendable('intervalSec')) payload.intervalSec = numberOrUndefined(value.intervalSec) ?? 60
            if (sendable('goal')) payload.goal = value.goal || ''
            // Issue 116 : seuls les sous-champs modifiés et visibles partent — le serveur
            // fusionne avec ses valeurs par défaut (mergeFilters) au lieu de recevoir un
            // groupe complet qui pourrait remonter un état périmé.
            const filtersPatch = {}
            if (sendable('labels')) filtersPatch.labels = String(value.labels ?? '').split(',').map((v) => v.trim()).filter(Boolean)
            if (sendable('ignoreLabels')) filtersPatch.ignoreLabels = String(value.ignoreLabels ?? '').split(',').map((v) => v.trim()).filter(Boolean)
            if (sendable('onlyAssigned')) filtersPatch.onlyAssigned = !!value.onlyAssigned
            if (sendable('onlyNewComments')) filtersPatch.onlyNewComments = !!value.onlyNewComments
            if (sendable('assignee')) filtersPatch.assignee = String(value.assignee ?? '').trim().replace(/^@/, '') || null
            if (sendable('allowAuthors')) filtersPatch.allowAuthors = String(value.allowAuthors ?? '').split(',').map((v) => v.trim().replace(/^@/, '')).filter(Boolean)
            if (Object.keys(filtersPatch).length > 0) payload.filters = filtersPatch
            if (sendable('activeHours')) payload.activeHours = value.activeHours || ''
            if (sendable('ackLabel')) payload.ackLabel = String(value.ackLabel ?? '').trim() || undefined
            if (sendable('isolated')) payload.isolated = !!value.isolated
            if (sendable('workdir')) payload.workdir = value.workdir || ''
            if (sendable('observe')) payload.observe = !!value.observe
            const priorityPatch = {}
            if (sendable('priorityReopened')) priorityPatch.reopened = value.priorityReopened !== false
            if (sendable('priorityComments')) priorityPatch.comments = value.priorityComments !== false
            if (sendable('priorityLabels')) priorityPatch.labels = value.priorityLabels !== false
            if (sendable('priorityUnassigned')) priorityPatch.unassigned = value.priorityUnassigned === true
            if (sendable('priorityStale')) priorityPatch.stale = value.priorityStale === true
            if (Object.keys(priorityPatch).length > 0) payload.priority = priorityPatch
            for (const key of ['batchLimit', 'maxWakesPerHour', 'sessionMaxWakes', 'isolateKeepDays', 'maxIsolated']) {
              if (sendable(key)) payload[key] = numberOrUndefined(value[key])
            }
            return payload
          })()),
        })
        // On ne réinitialise que les champs liés au dépôt choisi ; limites, politique d’isolation et plages horaires sont conservés, pour ajouter sans tout ressaisir.
        const nextForm = value.watchKind === 'repository'
          ? { ...CREATE_WATCHER_VALUES, watchKind: 'repository', createSessionId: form.createSessionId }
          : { ...form, repo: '', goal: '', labels: '', onlyAssigned: false, onlyNewComments: false, allowAuthors: '' }
        setForm(nextForm)
        // Issue 114 : la référence redevient les VALEURS PAR DÉFAUT — les options reconduites
        // restent affichées et seront donc transmises à la veille suivante. Les fondre dans la
        // référence les rendrait « propres » et ferait disparaître du POST suivant les valeurs
        // que le formulaire affiche (réglage fantôme).
        createSnapshotRef.current = value.watchKind === 'repository' ? { ...nextForm } : { ...CREATE_WATCHER_VALUES }
        createTouchedRef.current = new Set()
        const warnings = (created && Array.isArray(created.warnings)) ? created.warnings : []
        const destination = repositoryTarget(value.repo, createSessionId, watchers).destination
        const context = value.watchKind === 'repository'
          ? ' · Session ' + createSessionId + ' · ' + reactions[value.repositoryRule.delivery] : ''
        const added = 'Suivi ajouté · ' + destination + context + (warnings.length
          ? ' · ' + warnings.join(' / ') : ' · Première vérification en cours.')
          + (value.watchKind === 'repository' ? ' Le formulaire est prêt pour un autre suivi.' : '')
        if (value.watchKind === 'repository' && created?.id) {
          return { id: created.id, verifyRule: value.repositoryRule, added, warning: warnings.length > 0 }
        }
        notify(added, warnings.length ? 'error' : 'info')
        return warnings
      }, null, { rethrow: true, watcher: true })

      const credentialsDirty = Boolean(token.trim() || giteeToken.trim() || gitlabToken.trim() || ghDir.trim())
      const saveCredentials = () => {
        if (!credentialsDirty) return Promise.resolve(false)
        const draftVersion = credentialsDraftVersionRef.current
        let saveSeq = 0
        return run(async () => {
          saveSeq = ++credentialsSaveSeqRef.current
          const payload = {}
          if (token.trim()) payload.token = token.trim()
          if (giteeToken.trim()) payload.giteeToken = giteeToken.trim()
          if (gitlabToken.trim()) payload.gitlabToken = gitlabToken.trim()
          if (ghDir.trim()) payload.ghConfigDir = ghDir.trim()
          await call('/credentials', { method: 'POST', body: JSON.stringify(payload) })
        }, 'Identifiants enregistrés', {
          requireReload: true,
          reloadError: 'Les identifiants ont été transmis, mais leur relecture a échoué. Réessayez.',
          afterReload: () => {
            if (saveSeq !== credentialsSaveSeqRef.current || draftVersion !== credentialsDraftVersionRef.current) return
            setToken('')
            setGhDir('')
            setGiteeToken('')
            setGitlabToken('')
          },
        })
      }

      /** La dissociation du profil GitHub demande une action explicite. */
      const clearGhDir = () => run(async () => {
        await call('/credentials', { method: 'POST', body: JSON.stringify({ ghConfigDir: '' }) })
      }, 'Dossier du compte gh dissocié. Les commentaires seront de nouveau publiés au nom du compte de l’hôte.')

      const saveGoal = () => {
        if (!sessionId) return Promise.resolve(false)
        const draftVersion = goalDraftVersionRef.current
        let saveSeq = 0
        return run(async () => {
          saveSeq = ++goalSaveSeqRef.current
          await call('/goal', { method: 'POST', body: JSON.stringify({ sessionId, objective: goalDraft }) })
        }, 'Objectif de la session enregistré', {
          requireReload: true,
          reloadError: 'L’objectif a été transmis, mais sa relecture a échoué. Réessayez.',
          afterReload: () => {
            if (saveSeq !== goalSaveSeqRef.current || draftVersion !== goalDraftVersionRef.current) return
            setGoalTouched(false)
          },
        })
      }

      const byState = { active: 0, paused: 0, error: 0, dormant: 0 }
      for (const w of watchers) byState[orbitStateOf(w)] += 1
      const running = byState.active
      const broken = byState.error
      const paused = byState.paused
      const dormant = byState.dormant
      // Une veille active peut avoir une couverture partielle ou des
      // périodes à contrôler. Ce filtre est indépendant de l’état du moteur.
      const needsReview = w => {
        const status = w.repositoryStatus
        return Boolean(w.kind === 'repository' && status && (status.coverageGaps?.length ||
          Object.values(status.coverage || {}).some(row => row?.status !== 'active')))
      }
      const reviewCount = watchers.filter(needsReview).length
      const countPausable = (list) => list.filter((w) => w.enabled).length

      const DEFER_CALM = new Set(['active-hours', 'ratelimit', 'quota', 'unchanged', 'observe',
        'cap-session', 'cap-watcher', 'busy', 'etag-stale'])
      const canResumeQuietly = watcher => watcher.enabled === false && !migrationPending(watcher) && watcher.kind === 'repository'
        && watcher.repositoryRule?.delivery !== 'observe' && !watcher.repositoryStatus?.uncertain
      const pauseNote = (watcher) => {
        if (migrationPending(watcher)) return h('div', { className: 'dt-ticket-note' },
          h('strong', null, migrationTitle), ' · ', migrationHelp, migrationSteps())
        if (watcher.enabled === false) {
          if (canResumeQuietly(watcher)) return h('div', { className: 'dt-ticket-note' },
            '« Reprendre » inclut le rattrapage. « Reprise discrète » garde les changements antérieurs dans le journal uniquement. Les notifications déjà en file restent prévues.')
          return h('div', { className: 'dt-ticket-note' }, 'Suivi suspendu : aucune vérification et aucun réveil. Cliquez sur « Reprendre » pour continuer.')
        }
        const reason = deferredText(watcher)
        if (!reason) return null
        const code = String(watcher.deferReason || '').trim()
        if (code === 'unchanged') return h('div', { className: 'dt-ticket-note' }, reason)
        if (['ratelimit', 'quota'].includes(code) && Date.parse(watcher.nextAt) <= Date.now()) {
          return h('div', { className: 'dt-ticket-note' }, 'Dernier report · ' + reason)
        }
        const calm = code ? DEFER_CALM.has(code) : /inchangé|aucun changement|hors plage|observation|session occupée|plafond|limite|quota/i.test(reason)
        return calm
          ? h('div', { className: 'dt-ticket-note' }, 'En attente · ' + reason)
          : h('div', { className: 'dt-ticket-note dt-ticket-note-pause' }, 'Pas de réveil · ' + reason)
      }

      const STAGE_STATE = { active: undefined, paused: 'warning', error: 'error', dormant: 'warning' }
      const duplicateRepository = w => {
        if (busyRef.current || createTouchedRef.current.size || form.repo) {
          notify('Terminez ou annulez la création en cours avant de dupliquer une règle.', 'error')
          return
        }
        // Une copie n’a ni cible ni historique. L’utilisateur choisit sa
        // destination et valide le formulaire avant toute création.
        setForm({ ...CREATE_WATCHER_VALUES, watchKind: 'repository', repositoryRule: repositoryPayload(w.repositoryRule),
          intervalSec: watcherNumberText(w.intervalSec ?? 60), activeHours: w.activeHours || '',
          batchLimit: watcherNumberText(w.batchLimit), maxWakesPerHour: watcherNumberText(w.maxWakesPerHour),
          sessionMaxWakes: watcherNumberText(w.sessionMaxWakes) })
        createTouchedRef.current = new Set(['watchKind', 'repositoryRule'])
        openTriggersTab()
        notify('Règle copiée. Choisissez le dépôt et la session avant de l’enregistrer.')
      }
      const exportRepository = w => run(async () => {
        const result = await call('/watch', { method: 'POST', body: JSON.stringify(withWriteScope({
          action: 'export-rule', id: watcherId(w), createdAt: w.createdAt, sessionId: w.sessionId,
        })) })
        if (!result?.repositoryRule) throw new Error('Export de la règle indisponible.')
        await copyText(JSON.stringify(result.repositoryRule, null, 2), 'Règle copiée en JSON, sans dépôt ni session.')
      })
      // Une couverture partielle peut être normale (relais, historique limité).
      // Pour un 403, le collecteur distingue déjà quota et refus d’accès.
      const sourceIncident = w => {
        const status = w.repositoryStatus
        const sources = status?.sources || []
        if (w.needsReauth || sources.some(s => s.status === 'forbidden' && s.httpStatus === 401)) {
          return { label: 'Connexion refusée', hint: 'vérifier le compte' }
        }
        if (sources.some(s => s.status === 'forbidden') ||
            Object.values(status?.coverage || {}).some(c => c?.status === 'forbidden')) {
          return { label: 'Accès refusé', hint: 'vérifier les droits' }
        }
        if (sources.some(s => s.status === 'unavailable')) return { label: 'Source indisponible', hint: 'voir le détail' }
        if (w.deferReason === 'ratelimit' || sources.some(s => s.status === 'deferred')) {
          return { label: 'Quota atteint', hint: 'vérification différée' }
        }
        return null
      }
      const incidents = new Map()
      for (const w of watchers) {
        if (w.kind !== 'repository') continue
        const incident = sourceIncident(w)
        if (incident) incidents.set(w, incident)
      }
      const repositorySummary = w => {
        if (w.kind !== 'repository' || !w.repositoryRule) return null
        const rule = w.repositoryRule
        const status = w.repositoryStatus || {}
        const coverage = status.coverage || {}
        const gaps = status.coverageGaps || []
        const incident = incidents.get(w)
        const period = gap => {
          const day = value => panelDateText(value, { dateStyle: 'short' })
          const local = (key, value, sameDay = false) => h('time', {
            key, dateTime: value, style: { display: 'inline-block', maxWidth: '100%' },
          }, panelDateText(value, sameDay ? { timeStyle: 'medium' } : { dateStyle: 'short', timeStyle: 'medium' }) || value)
          const sameDay = gap.from && day(gap.from) === day(gap.to)
          return [gap.from ? local('from', gap.from) : 'Début inconnu', ' → ', local('to', gap.to, sameDay)]
        }
        const stateNames = { active: 'Actif', partial: 'Partiel', forbidden: 'Autorisation requise', unsupported: 'Indisponible', pending: 'En attente' }
        const scope = rule.preset === 'ci-incidents' ? 'Échecs et retours au vert' : repositoryScope(rule)
        const limited = rule.families.filter(f => coverage[f]?.status !== 'active')
        const priority = { forbidden: 0, unavailable: 0, deferred: 1, partial: 1, pending: 2, relay: 2, idle: 3, active: 3 }
        const sources = [...(status.sources || [])].sort((a, b) => (priority[a.status] ?? 2) - (priority[b.status] ?? 2))
        // Une lecture réussie confirme l’accès à une source, sans garantir
        // que le filtre puisse retenir un seul de ses événements.
        const types = repositoryList(rule.types)
        const incompatible = !incident && types.length > 0 && rule.families.length > 0 &&
          ['github', 'gitlab'].includes(w.provider) && rule.families.every(f => coverage[f]?.status === 'unsupported')
        const tickets = rule.families.length === 1 && rule.families[0] === 'issues'
        const labelsOnly = tickets && types.length === 1 && types[0] === 'label'
        const pipelines = !incident && w.provider === 'gitlab' && rule.families.length === 1 &&
          coverage.ci?.status === 'partial' && types.length === 2 && types.includes('pipeline') && types.includes('check')
        const relayLabels = !incident && labelsOnly && w.provider === 'github' && coverage.issues?.status === 'partial' &&
          sources.some(source => source.key === 'label' && source.status === 'relay')
        const guidance = stale ? null : incompatible
          ? labelsOnly && w.provider === 'gitlab'
            ? 'Dans Modifier → Autres filtres → Ressources, remplacez « label » par « issue » pour suivre les tickets. Pour les limiter à une étiquette, utilisez le champ Étiquettes.'
            : 'Dans Modifier → Autres filtres → Ressources, choisissez un type compatible ou videz le champ pour inclure tous les types des familles sélectionnées.'
          : pipelines ? 'Les pipelines restent sélectionnés. Dans Modifier → Autres filtres → Ressources, retirez « check », indisponible sur GitLab.'
          : relayLabels ? 'La liste des étiquettes du dépôt se surveille par relais. Pour suivre les tickets, choisissez « issue » dans Modifier → Autres filtres → Ressources.'
          : null
        const recent = status.decisions?.[0]
        const latest = recent && [decisionLabel(recent), decisionSubject(recent), recent.reason].filter(Boolean).join(' · ')
        const decisionRow = d => {
          const subject = decisionSubject(d)
          const family = rule.families.length > 1 && REPOSITORY_FAMILIES[d.family]
          return h('li', { key: d.id, className: 'dt-event' },
            h('div', null, h('strong', null, decisionLabel(d)), subject ? ' · ' + subject : null),
            h('div', { className: 'dt-row-meta' },
              typeof d.at === 'string' && Number.isFinite(Date.parse(d.at)) ? h('time', { className: 'dt-event-time', dateTime: d.at, title: d.at }, ageText(d.at)) : null,
              family ? h('span', null, family) : null,
              d.reason ? h('span', null, d.reason) : null))
        }
        return h('div', { className: 'dt-ticket-note' },
          h('div', null, [scope, rule.branches?.join(', '), rule.delivery === 'digest' ? 'Résumé à ' + rule.digestAt : rule.delivery === 'notify' ? WAKE_REACTION : rule.delivery === 'inbox' ? PANEL_REACTION : 'Journal uniquement', rule.timeZone].filter(Boolean).join(' · ')),
          status.uncertain ? h('div', { role: 'alert' }, 'Envoi interrompu. Consultez le dernier message de la session.') : null,
          status.pending ? h('div', null, 'Changements en attente de livraison · ' + status.pending) : null,
          latest ? h('div', null, latest) : null,
          h('details', null,
            h('summary', null, incident ? incident.label + ' · ' + incident.hint + (gaps.length ? ' · périodes à vérifier' : '')
              : incompatible ? 'Aucune ressource compatible · règle à modifier' + (gaps.length ? ' · périodes à vérifier' : '')
              : rule.families.length && !limited.length && gaps.some(gap => gap.code === 'interruption') ? 'Périodes à vérifier · accès rétabli'
              : gaps.length ? 'Périodes à vérifier'
              : !Object.keys(coverage).length ? 'Couverture à vérifier' : limited.length ? 'Couverture partielle · voir les limites' : 'Couverture et décisions'),
            gaps.length ? h('div', null,
              h('div', null, 'Comparez ces périodes avec l’historique de la forge. Heures locales.'),
              h(KeyValues, { rows: gaps.map(gap => [period(gap), gap.reason]) }),
              h('strong', null, 'Dernière vérification')) : null,
            incompatible ? h('strong', null, 'Aucun nouvel événement ne peut être retenu avec ce filtre.') : null,
            guidance ? h('div', { className: 'dt-hint' }, guidance) : null,
            status.requests ? h('div', null, 'Requêtes de collecte · ' + status.requests) : null,
            status.lastReceivedAt ? h('div', null, 'Dernier changement · ' + ageText(status.lastReceivedAt)) : null,
            status.lastNotifiedAt ? h('div', null, 'Dernière alerte du panneau · ' + ageText(status.lastNotifiedAt)) : null,
            status.lastDeliveredAt ? h('div', null, 'Dernière remise à la session · ' + ageText(status.lastDeliveredAt)) : null,
            status.duplicates ? h('div', null, 'Doublons écartés · ' + status.duplicates) : null,
            status.hookStatus ? h('div', null, 'Relais · ' + status.hookStatus) : null,
            h('div', { className: 'dt-actions' },
              h(Btn, { size: 'sm', variant: 'outline', ...watcherAction(w, 'Dupliquer la règle'),
                onClick: () => duplicateRepository(w) }, 'Dupliquer la règle'),
              h(Btn, { size: 'sm', variant: 'outline', ...watcherAction(w, 'Copier la règle en JSON'),
                onClick: () => exportRepository(w) }, 'Copier la règle en JSON')),
            sources.length ? h('div', null,
              h('strong', null, incompatible ? 'Accès aux données de la forge' : 'Sources du dernier sondage'),
              h(KeyValues, { rows: sources.map(source => [source.label,
                source.reason + (source.httpStatus ? ' (HTTP ' + source.httpStatus + ')' : '')]) })) : null,
            sources.length && limited.length ? h('strong', null, 'Limites de la surveillance') : null,
            ...(sources.length ? limited : rule.families).map(f => h('div', { key: f },
              [REPOSITORY_FAMILIES[f], incompatible ? 'Filtre incompatible' : stateNames[coverage[f]?.status] || 'À vérifier',
                coverage[f]?.reason].filter(Boolean).join(' · '))),
            status.decisions?.length ? h('ol', { className: 'dt-timeline', role: 'list', 'aria-label': 'Décisions récentes' },
              status.decisions.map(decisionRow)) : null))
      }
      const row = (watcher) => {
        const planned = plannedPollText(watcher)
        const remaining = backoffText(watcher)
        // Dans React, key identifie le composant et ne fait pas partie de ses propriétés.
        const key = watcherKeyOf(watcher)
        const state = orbitStateOf(watcher)
        const editAction = displayedEditing === key ? 'Fermer les réglages' : stale ? 'Voir les réglages' : 'Modifier'
        const rowBody = h('div', { className: 'dt-ticket-body' },
          h('div', { className: 'dt-row-title dt-watch-title' },
            h('button', {
              type: 'button', className: 'dt-open', ...watcherAction(watcher, editAction + ' · ' + BRAND),
              'aria-label': editAction + ' · ' + watcher.repo,
              'aria-expanded': displayedEditing === key, onClick: () => toggleWatcherEditor(watcher),
            }, watcher.repo),
            h('span', { className: 'dt-watch-target' }, watcherHost(watcher) + ' · ' + watcherKind(watcher)),
            h('span', { className: 'sa-watch-edit', 'aria-hidden': true }, editAction)),
          repositorySummary(watcher),
          scope === 'global' && pendingMigration > 0 && !watcher.enabled && !migrationPending(watcher)
            ? h('div', { className: 'dt-ticket-note' }, h('strong', null, 'Inclus dans la reprise groupée')) : null,
          pauseNote(watcher),
          h('div', { className: 'dt-row-meta dt-ticket-meta' },
            ...repoBadges(watcher.repoAccess).map((badge) => h(Pill, {
              key: 'b-' + badge.text,
              active: badgeFilter === badge.text,
              onClick: () => setBadgeFilter(badgeFilter === badge.text ? null : badge.text),
            }, badge.text)),
            watcher.observe ? h(Tag, { tone: 'warning' }, 'Observation seule') : null,
            watcher.activeHours ? h(Tag, null, 'Horaires : ' + watcher.activeHours) : null,
            watcher.isolated ? h(Tag, null, isolationText(watcher)) : null,
            filterText(watcher.filters) ? h(Tag, null, filterText(watcher.filters)) : null,
            watcher.kind === 'repository' ? null : h(Tag, { tone: 'quiet' }, 'Étiquette de traitement : ' + (watcher.ackLabel || ackLabelFallback(watcher, ACK_DEFAULTS))),
            watcher.queuedWakes > 0 ? h(Tag, { tone: 'warning' }, 'En attente : ' + watcher.queuedWakes) : null,
            remaining ? h(Tag, { tone: 'warning' }, remaining) : null,
            (watcher.poll && POLL_STALE_TEXT()[watcher.poll])
              ? h(Tag, { tone: 'warning' }, POLL_STALE_TEXT()[watcher.poll])
              : null),
          h('div', { className: 'dt-ticket-note' },
            (watcher.title || 'Session sans nom') + ' · ' + sessionTag(watcher.sessionId) + ' · toutes les ' + (Number(watcher.intervalSec) || 60) + ' s'
            + (watcher.kind === 'repository'
              ? ' · Dernière collecte complète · ' + (watcher.repositoryStatus?.lastCompleteAt ? ageText(watcher.repositoryStatus.lastCompleteAt) : 'aucune')
              : ' · dernière vérification : ' + ageText(watcher.lastPoll))
            + (planned ? ' · ' + planned : '')),
          watcher.lastWake
            ? h('div', { className: 'dt-ticket-note' },
              historyText(watcher) || 'Réveil : ' + wakeText(watcher.lastWake))
            : null,
          watcher.note ? h('div', { className: 'dt-ticket-note' }, 'Objectif : ' + String(watcher.note).slice(0, 40)) : null,
          (watcher.otherSessions && watcher.otherSessions.length > 0)
            ? h('div', { className: 'dt-ticket-note' }, 'Ce dépôt est aussi suivi par ' + watcher.otherSessions.length
              + panelPlural(watcher.otherSessions.length, ' autre session', ' autres sessions') + ' · ' + watcher.otherSessions.join(', ')
              + (watcher.kind === 'repository' || watcher.kind === 'pr'
                ? '. Chaque session conserve ses propres réglages.'
                : '. Pour les tickets, l’étiquette d’acquittement est commune au dépôt. Choisissez des étiquettes différentes pour traiter les tickets séparément.'))
            : null,
          (() => {
            const fails = Number(watcher.consecutiveFailures) || 0
            if (fails < 1 || !watcher.nextAt) return null
            const policy = (body && body.retryPolicy) || {}
            const budget = Number(policy.budgetAttempts) || 6
            const capMin = Number(policy.slowCapMinutes) || 120
            const capText = [capMin >= 60 && Math.floor(capMin / 60) + ' h', capMin % 60 && capMin % 60 + ' min'].filter(Boolean).join(' ')
            const slow = fails >= budget ? ' (intervalle porté à ' + capText + ')' : ''
            return h('div', { className: 'dt-hint' },
              'Échecs consécutifs : ' + fails + slow)
          })(),
          watcher.needsReauth ? h('div', { className: 'dt-banner dt-danger' },
            watcher.provider === 'gitlab' || watcher.provider === 'gitee'
              ? 'Identifiants expirés pour ' + watcherHost(watcher) + '. Vérifiez le jeton de cette connexion dans les réglages.'
              : 'Identifiants expirés : reconnectez-vous avec gh auth login. Le suivi restera en échec tant que la connexion ne sera pas rétablie.') : null,
          watcher.lastError && !migrationPending(watcher) ? (() => {
            const parts = splitErrorText(watcher.lastError)
            const retry = {
              label: 'Réessayer maintenant', onClick: () => act(watcher, 'poll'),
              disabled: stale || watcher.enabled === false,
            }
            const FIX = {
              auth: { label: 'Renseigner un jeton', onClick: () => openSettings('creds') },
              moved: { label: 'Modifier l’adresse du dépôt', onClick: () => setTab('trigger') },
              notfound: { label: 'Modifier l’adresse du dépôt', onClick: () => setTab('trigger') },
              permission: { label: 'Renseigner un jeton', onClick: () => openSettings('creds') },
              'local-parse': { label: 'Voir le diagnostic', onClick: () => openSettings('diagnose') },
              network: retry, ratelimit: retry, gateway: retry,
            }
            const fix = FIX[watcher.lastErrorKind] || null
            // Issue 148 : l'aide d'erreur dépend de l'identifiant réellement utilisé — jeton du
            // panneau, dossier gh dédié ou compte CLI par défaut. Pointer le bon prochain
            // pas, puis « Vérifier maintenant ». L'ouverture des réglages n'émet aucune requête.
            const authGuidance = watcher.lastErrorKind === 'auth' && (!watcher.provider || watcher.provider === 'github')
              ? (credentials.token === 'configured'
                ? 'Le jeton du panneau est en service : remplacez-le dans Réglages → Identifiants, puis cliquez sur « Vérifier maintenant ».'
                : credentials.ghConfigDir === 'configured'
                  ? 'Ce suivi utilise un dossier de configuration gh dédié : reconnectez son compte avec gh auth login, ou renseignez un jeton dans Réglages → Identifiants, puis cliquez sur « Vérifier maintenant ».'
                  : 'gh n’est connecté à aucun compte : connectez-vous avec gh auth login (ou renseignez un jeton dans Réglages → Identifiants), puis cliquez sur « Vérifier maintenant ».')
              : null
            const errAge = watcher.lastErrorAt ? ageText(watcher.lastErrorAt) : ''
            const staleErr = watcher.lastErrorAt && (Date.now() - Date.parse(watcher.lastErrorAt)) > 3600 * 1000
            return h('div', { className: 'dt-ticket-note dt-ticket-note-error' },
              (errAge && errAge !== '—' ? (staleErr ? 'Ancien incident (' + errAge + ') : ' : '(' + errAge + ') ') : '')
              + parts.main.slice(0, 120) + (parts.main.length > 120 ? '…' : ''),
              parts.hint ? h('div', { className: 'dt-hint' }, parts.hint) : null,
              authGuidance ? h('div', { className: 'dt-hint' }, authGuidance) : null,
              fix ? h('div', { className: 'dt-actions' }, h(Btn, {
                size: 'sm', variant: 'outline', 'aria-label': fix.label, onClick: fix.onClick,
                ...watcherAction(watcher, fix.label, fix.disabled && resumeBeforePoll),
                ...(fix.disabled ? { disabled: true } : {}),
              }, fix.label)) : null)
          })() : null,
          h('div', { className: 'dt-ticket-actions' },
            h(Btn, {
              size: 'sm', variant: 'outline', icon: h(Icon, { name: 'refresh' }),
              ...watcherAction(watcher, 'Vérifier maintenant', watcher.enabled === false && pauseHelp(watcher)),
              ...(stale || watcher.enabled === false ? { disabled: true } : {}), onClick: () => act(watcher, 'poll'),
            }, 'Vérifier maintenant'),
            migrationPending(watcher) ? null : h(Btn, {
              size: 'sm', variant: 'ghost',
              ...watcherAction(watcher, watcher.enabled ? 'Suspendre' : 'Reprendre'),
              icon: h(Icon, { name: watcher.enabled ? 'pause' : 'play' }),
              label: watcher.enabled ? 'Suspendre' : 'Reprendre',
              ...(stale ? { disabled: true } : {}), onClick: event => restoreListFocus(event, () => act(watcher, watcher.enabled ? 'pause' : 'resume')),
            }, watcher.enabled ? 'Suspendre' : 'Reprendre'),
            canResumeQuietly(watcher) ? h(Btn, { size: 'sm', variant: 'outline', ...watcherAction(watcher, 'Reprise discrète'),
              disabled: stale, onClick: event => restoreListFocus(event, () => act(watcher, 'resume', 'journal')) }, 'Reprise discrète') : null,
            h(ConfirmButton, {
              watcher, disabled: stale, error: stale ? staleConfirm : null, fallbackFocus: bulkListTitleRef,
              size: 'sm', variant: 'ghost', icon: h(Icon, { name: 'trash' }), label: 'Supprimer',
              confirmLabel: 'Confirmer la suppression', onConfirm: () => act(watcher, 'delete'),
              // Issue 151 : nommer dépôt, type et session — l'ancien dialogue se réduisait
              // à « Confirmer la suppression » / « Exécuter l'action « Supprimer » ? ».
              message: deleteConfirmMessage(watcher),
            })))
        const opening = editSnapshotRef.current && editSnapshotRef.current.key === key
          ? editSnapshotRef.current.values
          : watcherValuesFrom(watcher, ACK_DEFAULTS)
        const editorValue = { ...opening, ...draft }
        const editor = displayedEditing === key
          ? h(WatcherForm, {
            mode: 'edit', stale, idPrefix: 'watcher-edit-' + encodeURIComponent(key),
            value: editorValue, snapshot: opening, defaults: { ...DEFAULTS, provider: watcher.provider }, sessionId,
            repositoryTarget: watcher.kind === 'repository' ? repositoryTarget(watcher.repo, watcher.sessionId, watchers, watcher,
              watcher.title || sessionCatalog?.byId?.[watcher.sessionId]?.title) : undefined,
            submitLabel: 'Enregistrer',
            onChange: (name, next) => setField({ ...draft, [name]: next }),
            onSave: (_values, anchor) => saveEdit(watcher, anchor),
            onReload: async () => {
              const refreshed = await load(true)
              const current = refreshed?.watchers?.find(w => watcherKeyOf(w) === key)
              if (!current || current.createdAt !== (editSnapshotRef.current?.createdAt || watcher.createdAt)) {
                throw new Error('Cette veille a changé ou n’est plus disponible. Votre saisie reste ouverte.')
              }
              applyWatcherEditor(current, key)
              setNotice(null)
              clearToast()
            },
            onDiscard: (snapshot) => {
              setDraft({ ...snapshot })
              touchedRef.current = new Set()
              setNotice(null)
            },
          })
          : null
        const bodyChildren = [].concat(rowBody.props.children || []).filter(Boolean)
        {
          const has = (node, name) => node && node.props && String(node.props.className || '').includes(name)
          const actionsAt = bodyChildren.findIndex((n) => has(n, 'dt-ticket-actions'))
          const metaAt = bodyChildren.findIndex((n) => has(n, 'dt-ticket-meta'))
          if (actionsAt >= 0 && metaAt >= 0) {
            const actions = bodyChildren[actionsAt]
            const meta = bodyChildren[metaAt]
            bodyChildren[metaAt] = {
              ...meta,
              props: { ...meta.props, children: [...(meta.props.children || []), actions] },
            }
            bodyChildren.splice(actionsAt, 1)
          }
        }
        return h('li', {
          key,
          className: 'dt-row dt-link dt-ticket',
          'data-state': state === 'error' ? 'error' : undefined,
        },
          h('div', { className: 'dt-ticket-stage' },
            h('span', {
              className: 'dt-stage', 'data-state': STAGE_STATE[state],
              title: state === 'dormant' ? 'Hors plage active : les éléments sont conservés sans réveiller la session' : undefined,
            }, STATE_TEXT()[state])),
          h('div', { className: 'dt-ticket-body' }, ...bodyChildren, editor))
      }

      const problems = []
      const deferFilter = reasonFilter && reasonFilter.startsWith('defer:') ? reasonFilter.slice(6) : null
      // Un résultat sélectionne les suivis concernés. Conserver l’historique
      // complet de ces suivis, y compris les événements d’un autre type.
      const byResult = deferFilter ? watchers.filter(w => w.deferReason === deferFilter) : watchers
      for (const watcher of byResult) {
        const structure = repoStructureNote(watcher)
        if (structure) problems.push({ key: 's-' + watcherAddress(watcher), text: structure, rank: 3, kind: 'structure' })
        const readOnly = watcher.kind !== 'repository' && accessNoteForPanel(watcher.repoAccess, watcher.repo)
        if (readOnly) problems.push({ key: 'ro-' + watcherAddress(watcher), text: readOnly, rank: 4, kind: 'readonly' })
        if (Number(watcher.silentWakes) >= 2) {
          problems.push({
            key: 'silent-' + watcher.repo,
            rank: 2, kind: 'silent',
            text: watcher.repo + ' : ' + watcher.silentWakes + ' réveils consécutifs sans action (aucun traitement confirmé). Vérifiez que la session suit les consignes du dépôt.',
            action: { label: 'Voir la règle suggérée', onClick: () => setGlossary('rules:' + watcher.repo) },
          })
        }
        if (watcher.lastReopened) {
          problems.push({ key: 'r-' + watcher.repo, text: watcher.repo + ' #' + watcher.lastReopened + ' a été rouvert. La décision précédente de ne pas intervenir est peut-être à revoir.', rank: 5, kind: 'reopened' })
        }
        if (migrationPending(watcher)) {
          problems.push({ key: 'migration-' + watcherId(watcher), rank: 1, kind: 'migration',
            text: watcherTarget(watcher) + ' · ' + migrationTitle })
        } else if (watcher.lastError) {
          // Ne requalifier que le motif exact du collecteur. Une autre panne
          // sur la même règle garde son diagnostic et sa procédure de reprise.
          const filterError = watcher.kind === 'repository' && !incidents.has(watcher) &&
            repositoryList(watcher.repositoryRule?.types).length > 0 &&
            watcher.repositoryRule?.families?.some(family => {
              const result = watcher.repositoryStatus?.coverage?.[family]
              return result?.status === 'unsupported' && result.reason === watcher.lastError
            })
          if (filterError) {
            problems.push({ key: 'filter-' + watcherKeyOf(watcher), rank: 1, kind: 'filter',
              text: watcher.repo + ' · filtre à modifier · ' + watcher.lastError })
            continue
          }
          const parts = splitErrorText(watcher.lastError)
          const wake = isWakeFailure(watcher.lastError)
          const message = parts.main.replace(wakePrefix, '')
          problems.push({
            key: 'e-' + watcherKeyOf(watcher),
            rank: 1, kind: wake ? 'wake' : 'error',
            text: watcher.repo + (wake ? ' · échec du réveil : ' : ' · échec de la vérification : ')
              + message.slice(0, 120) + (message.length > 120 ? '…' : '') + ' ' + parts.hint,
          })
        }
      }
      // La présence de gh n’atteste pas l’accès au dépôt. L’échec d’une
      // requête authentifiée est déjà détaillé sur la ligne correspondante.
      const needsGithub = watchers.some(w => watcherHost(w) === 'github.com' && w.enabled !== false)
      if (needsGithub && body.gh?.ok === false) {
        problems.push({ key: 'gh', rank: 0, kind: 'gh', text: 'Commande gh indisponible. Les vérifications GitHub sont bloquées. Installez ou réparez la commande gh, puis vérifiez le compte dans Réglages → Identifiants.' })
      } else if (needsGithub && credentials.token === 'none' && body.gh?.ok !== true) {
        problems.push({ key: 'cred', rank: 7, kind: 'cred', text: 'Aucun jeton configuré. Vérifiez le compte utilisé par gh dans Réglages → Identifiants.' })
      }

      const needle = search.trim().toLowerCase()
      // Un clic dans « Par dépôt » précise aussi l’hôte. Éviter qu’un titre
      // ou un commentaire d’une autre forge ne sélectionne une autre veille.
      const exactAddress = needle && watchers.some(w => watcherAddress(w).toLowerCase() === needle)
      const matchesTarget = (watcher) => exactAddress ? watcherAddress(watcher).toLowerCase() === needle : !needle
        || watcherAddress(watcher).toLowerCase().includes(needle)
        || watcherRepoSpec(watcher).toLowerCase().includes(needle)
        || (watcher.title || '').toLowerCase().includes(needle)
      const matches = watcher => matchesTarget(watcher) || (!exactAddress && (watcher.filteredLog || [])
        .some(entry => String(entry.number).includes(needle) || String(entry.title || '').toLowerCase().includes(needle)))
      const matchesBadge = (watcher) => !badgeFilter
        || repoBadges(watcher.repoAccess).some((badge) => badge.text === badgeFilter)
      const hasProblem = (watcher) => incidents.has(watcher) || Boolean(watcher.lastError)
        || Boolean(watcher.poll && POLL_STALE_TEXT()[watcher.poll])
        || Boolean(watcher.lastReopened)
        || Number(watcher.silentWakes) >= 2
        || Boolean(repoStructureNote(watcher))
        || repoBadges(watcher.repoAccess).some((badge) => badge.tone === 'warning' || badge.tone === 'danger')
      const problemCount = watchers.filter(hasProblem).length
      const stateMatches = (watcher) => {
        const state = orbitStateOf(watcher)
        if (stateFilter === 'active') return state === 'active'
        if (stateFilter === 'paused') return state === 'paused'
        if (stateFilter === 'error') return state === 'error'
        if (stateFilter === 'review') return needsReview(watcher)
        if (stateFilter === 'dormant') return state === 'dormant'
        return true
      }
      const visible = byResult.filter((watcher) => matches(watcher) && matchesBadge(watcher) && stateMatches(watcher)
        && (!problemsOnly || hasProblem(watcher)))
      const hasActiveFilters = Boolean(needle || badgeFilter || stateFilter || problemsOnly || deferFilter)
      // Rendre le focus avant que React retire la commande utilisée. Garder la
      // recherche locale à la rangée, même si plusieurs panneaux sont ouverts.
      const journalTitleRef = useRef(null)
      const returnFilterFocus = (event, journal = false) => {
        const button = event?.currentTarget
        if (!button || typeof document === 'undefined' || document.activeElement !== button) return
        let target = journal && button.parentElement?.querySelector('[aria-pressed="true"]')
        if (!focusIfConnected(target)) {
          target = journal ? journalTitleRef.current : bulkListTitleRef.current
          if (!focusIfConnected(target)) return
        }
        // Le tableau peut se réinsérer au-dessus du titre après le rendu.
        // Ne pas reprendre le focus si la personne a déjà poursuivi sa navigation.
        const view = target.ownerDocument?.defaultView
        view?.requestAnimationFrame?.(() => {
          if (!target.isConnected || target.ownerDocument.activeElement !== target) return
          const rect = target.getBoundingClientRect()
          if (rect.top < 0 || rect.bottom > view.innerHeight) {
            target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          }
        })
      }
      const clearJournalFilter = (event) => {
        returnFilterFocus(event, true)
        setReasonFilter(null)
      }
      const clearAllFilters = (event) => {
        returnFilterFocus(event)
        setBadgeFilter(null); setStateFilter(null); setSearch(''); setProblemsOnly(false); setReasonFilter(null)
      }

      const pausable = countPausable(visible)
      const pendingMigration = visible.filter(migrationPending).length
      const resumable = visible.length - pausable - pendingMigration
      const targetCount = n => n + (n === 1 ? ' suivi' : ' suivis')
      const pauseLabel = hasActiveFilters ? 'Suspendre ' + targetCount(pausable) : 'Tout suspendre'
      const resumeLabel = pendingMigration || hasActiveFilters
        ? 'Reprendre ' + targetCount(resumable) : 'Tout reprendre'

      const filterSummary = (() => {
          const chips = []
          if (badgeFilter) chips.push({ label: badgeFilter, clear: () => setBadgeFilter(null) })
          if (stateFilter) chips.push({ label: stateFilter === 'review' ? 'Couverture à vérifier' : STATE_TEXT()[stateFilter], clear: () => setStateFilter(null) })
          if (needle) chips.push({ label: 'Recherche : « ' + needle + ' »', clear: () => setSearch('') })
          if (problemsOnly) chips.push({ label: 'Avec incident', clear: () => setProblemsOnly(false) })
          if (deferFilter) chips.push({ label: 'Dernier résultat · « ' + resultLabel(deferFilter) + ' »', clear: () => setReasonFilter(null) })
          if (chips.length === 0) return null
          return h('div', { className: 'dt-row-meta', key: 'filter-summary' },
            (() => {
              const head = chips.length > 1
                ? ('Filtres actifs : ' + chips.length)
                : 'Filtre : ' + chips.map((c) => c.label).join(', ')
              return h('span', null, head + ' · suivis affichés : ' + visible.length + '. ')
            })(),
            ...chips.map((chip) => h(Pill, { key: chip.label, onClick: (event) => { returnFilterFocus(event); chip.clear() } }, chip.label + ' ✕')),
            chips.length > 1
              ? h(Pill, { key: '__all', onClick: clearAllFilters }, 'Effacer tous les filtres')
              : null)
      })()

      const qualityTotals = byResult.reduce((acc, w) => {
        const q = w.quality
        if (q && typeof q === 'object') {
          acc.woken += Number(q.itemsWoken) || 0
          acc.acked += Number(q.itemsAcked) || 0
        }
        return acc
      }, { woken: 0, acked: 0 })

      const filteredEntries = byResult
        .flatMap((watcher) => (watcher.filteredLog || []).map((entry, sourceIndex) => ({ watcher, entry, sourceIndex })))
        .sort((a, b) => String(b.entry.at || '').localeCompare(String(a.entry.at || '')))

      const hubSessions = (() => {
        const byId = new Map()
        for (const w of watchers) {
          for (const id of [w.sessionId, w.ownerSessionId]) {
            if (!id) continue
            const row = byId.get(id) || { id, owned: 0, received: 0, repos: [] }
            if (w.sessionId === id) row.received += 1
            if (w.ownerSessionId === id) row.owned += 1
            if (w.repo && !row.repos.includes(w.repo)) row.repos.push(w.repo)
            byId.set(id, row)
          }
        }
        return [...byId.values()].sort((a, b) => (b.received + b.owned) - (a.received + a.owned))
      })()
      const hubSources = (() => {
        const byProvider = new Map()
        for (const w of watchers) {
          const provider = String(w.provider || 'github')
          const row = byProvider.get(provider) || { provider, repos: new Map() }
          const key = watcherRepoSpec(w) || '?'
          row.repos.set(key, (row.repos.get(key) || 0) + 1)
          byProvider.set(provider, row)
        }
        return [...byProvider.values()]
      })()
      const hubRules = (() => {
        const explicitRows = watchers
          .filter((w) => w.ownerSessionId && w.sessionId && w.ownerSessionId !== w.sessionId)
          .map((w) => ({ kind: 'explicit', repo: w.repo, from: w.ownerSessionId, to: w.sessionId }))
        return explicitRows
      })()

      //
      const hubTodoKinds = (() => {
        const kinds = new Map()
        for (const p of new Map(problems.map((x) => [x.key, x])).values()) {
          const k = String(p.kind || 'other')
          kinds.set(k, (kinds.get(k) || 0) + 1)
        }
        const LABEL = {
          structure: 'Configuration du dépôt empêchant la réception',
          readonly: 'Dépôt en lecture seule (écriture refusée avec un code 403)',
          silent: 'Réveil sans réponse',
          error: 'Échec de l’interrogation',
          wake: 'Échec du réveil',
          filter: 'Filtre de ressources incompatible',
          migration: kinds.get('migration') > 1 ? 'Migrations à vérifier' : migrationTitle,
          cred: 'Identifiants GitHub',
          gh: 'Accès à GitHub CLI',
          reopened: 'Éléments rouverts',
          other: 'Autres',
        }
        return [...kinds.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([k, n]) => ({ key: k, label: LABEL[k] || k, n }))
      })()
      const hubTodoList = hubTodoKinds.length > 0
        ? h('ul', { className: 'dt-hub3-list' },
          hubTodoKinds.map((row) => h('li', { key: row.key, className: 'dt-hub3-row' },
            h('span', { className: 'dt-hub3-name' }, row.label),
            h('span', { className: 'dt-hub3-num' }, String(row.n)))))
        : h('p', { className: 'dt-hub3-empty' }, 'Aucune action requise')
      const hubColumn = (title, body) => h('section', { className: 'dt-hub3-col' },
        h('h4', { className: 'dt-hub3-title' }, title), body)
      const hubSessionList = hubSessions.length > 0
        ? h('ul', { className: 'dt-hub3-list' },
          hubSessions.slice(0, 6).map((row) => h('li', { key: row.id, className: 'dt-hub3-row' },
            h('span', { className: 'dt-hub3-name', title: row.id + (row.repos.length ? '\nDépôts suivis : ' + row.repos.join('\n') : '') },
              row.repos.length > 0 ? row.repos.slice(0, 2).join(' · ') : '(aucun dépôt)'),
            h('span', { className: 'dt-hub3-num' }, String(row.received + row.owned)))))
        : h('p', { className: 'dt-hub3-empty' }, 'Aucune session ne suit de dépôt pour le moment')
      const hubRuleList = hubRules.length > 0
        ? h('ul', { className: 'dt-hub3-list' },
          hubRules.slice(0, 6).map((row, i) => h('li', { key: 'r' + i, className: 'dt-hub3-row' },
            h('span', { className: 'dt-hub3-tag' }, 'Associer'),
            h('span', { className: 'dt-hub3-name', title: row.repo }, String(row.repo || '?')))))
        : h('div', { className: 'dt-hub3-empty' },
          h('p', null, 'Aucune distribution entre sessions.'),
          h('p', null, 'Créez une session en mode SuperAgent pour lire les événements externes '
            + 'et les attribuer à une session configurée. Le Hub exécute uniquement la distribution.'))
      const hubRuleMeta = h('div', { className: 'dt-hub3-meta' },
        h('span', null, 'Suivis : ', h('b', null, String(watchers.length))),
        h('span', null, 'Sessions : ', h('b', null, String(hubSessions.length))),
        h('span', null, 'Sans destination : ', h('b', null, String(unrouted.count))))
      const hubSourceList = h('ul', { className: 'dt-hub3-list' },
        hubSources.map((row) => h('li', { key: row.provider, className: 'dt-hub3-row' },
          h('span', { className: 'dt-hub3-tag' }, providerLabels[row.provider] || row.provider),
          h('span', { className: 'dt-hub3-name', title: [...row.repos.keys()].join(', ') },
            [...row.repos.keys()].join(' · ')))))
      //
      //   "A panel that shows only what needs a person. **A healthy state takes no space.**"
      //
      //
      //
      //
      const hubHasContent = problems.length > 0 || unrouted.count > 0
      const hubColumns = hubHasContent
        ? h('div', { className: 'dt-hub3' },
          hubColumn('À traiter', hubTodoList),
          hubColumn('Centre de distribution', h('div', null, hubRuleList, hubRuleMeta)),
          hubColumn('Sources', hubSourceList))
        : null

      // La lecture est locale. La requête contient uniquement les identifiants
      // affichés, même si d’autres alertes arrivent avant le retour du serveur.
      const markRead = (watcher, rows, event) => {
        const button = event?.currentTarget
        const group = button?.closest?.('details')?.querySelector('summary')
        const hadFocus = button && typeof document !== 'undefined' && document.activeElement === button
        return run(async () => {
          const receipt = await call('/watch', { method: 'POST', body: JSON.stringify(withWriteScope({
            action: 'mark-read', id: watcherId(watcher), sessionId: watcher.sessionId,
            createdAt: watcher.createdAt, notificationIds: rows.map(row => row.notificationId),
          })) })
          if (!receipt?.ok || receipt.read !== rows.length) throw new Error('Lecture non confirmée. Actualisez le panneau.')
        }, rows.length === 1 ? 'Notification marquée comme lue.' : 'Notifications affichées marquées comme lues.', {
          requireReload: true, watcher: true,
        }).then(ok => {
          if (ok && hadFocus) {
            const restore = () => {
              if (typeof document !== 'undefined' && document.activeElement !== document.body && document.activeElement !== button) return
              if (!focusIfConnected(group)) focusIfConnected(bulkListTitleRef.current)
            }
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restore)
            else restore()
          }
          return ok
        })
      }
      const inboxWatchers = visible.filter(w => w.kind === 'repository' && w.repositoryStatus?.notifications?.length)
      const inboxCount = inboxWatchers.reduce((count, w) => count + w.repositoryStatus.unread, 0)
      const interrupted = [...new Set(visible
        .filter(w => w.repositoryRule?.delivery === 'inbox' && incidents.has(w))
        .map(watcherAddress))]
      const inboxView = inboxCount || interrupted.length ? h(Section, {
        key: 'notifications', title: inboxCount ? 'Notifications à lire' : 'Notifications', count: inboxCount || undefined,
        hint: inboxCount ? 'Ouvrez un dépôt pour lire ses alertes. La lecture reste locale et ne modifie aucun ticket.' : null,
      }, interrupted.length ? h('div', { className: 'dt-banner sa-inbox-warning', role: 'status' },
        'Certaines alertes peuvent manquer. ',
        interrupted.length === 1 ? 'Dépôt concerné · ' : 'Dépôts concernés · ',
        interrupted.slice(0, 3).join(', '), interrupted.length > 3 ? ' et d’autres dépôts' : '',
        '. Consultez le détail des sources dans les suivis concernés.') : null,
      inboxWatchers.map(w => {
        const { unread, notifications } = w.repositoryStatus
        const destination = [watcherAddress(w), w.title || 'Session', w.sessionId].join(' · ')
        // Changer de révision remonte le volet, même sans passage par une
        // liste vide. Une ancienne vue ne peut pas rouvrir la nouvelle.
        const revision = w.actionRevision
        const openings = openInboxes.current
        return h('details', {
          key: revision || watcherId(w), className: 'dt-card sa-inbox',
          open: openings.has(revision),
          onToggle: event => {
            const node = event.currentTarget
            if (!revision || node.isConnected === false || openings !== openInboxes.current) return
            if (node.open) openings.add(revision)
            else openings.delete(revision)
          },
        },
          h('summary', null, destination, ' · ', unread + panelPlural(unread, ' alerte', ' alertes')),
          unread > notifications.length ? h(Hint, null, 'Les ' + notifications.length + ' plus anciennes sont affichées. Marquez-les comme lues pour voir la suite.') : null,
          h('ul', { className: 'dt-plain-list' }, notifications.map(row => {
            const description = [decisionLabel(row), decisionSubject(row, w.repositoryStatus.decisions || [])].filter(Boolean).join(' · ')
            // Le lien de la forge peut provenir du relais. Refuser les liens
            // qui changent de dépôt, d’hôte ou de protocole.
            let link
            try {
              const url = new URL(row.url)
              if (url.protocol === 'https:' && !url.username && !url.password && url.host === watcherHost(w)
                && url.pathname.startsWith('/' + w.repo + '/')) link = url.href
            } catch {}
            return h('li', { key: row.notificationId },
              h('div', null, description),
              h('div', { className: 'dt-actions' },
                h('time', { dateTime: row.at, title: row.at, className: 'dt-event-time' }, ageText(row.at)),
                link ? h('a', { className: 'dt-textlink', href: link, target: '_blank', rel: 'noopener noreferrer',
                  'aria-label': 'Ouvrir sur la forge · ' + description }, 'Ouvrir sur la forge') : null,
                h(Btn, { size: 'sm', variant: 'outline', 'aria-label': 'Marquer comme lue · ' + description,
                  'aria-description': destination, disabled: stale, onClick: event => markRead(w, [row], event) }, 'Marquer comme lue')))
          })),
          notifications.length > 1 ? h('div', { className: 'dt-actions' },
            h(Btn, { variant: 'outline', size: 'sm', 'aria-description': destination,
              disabled: stale, onClick: event => markRead(w, notifications, event) }, 'Marquer les ' + notifications.length + ' affichées comme lues')) : null)
      })) : null

      // Ne pas conserver une projection sur erreur ou l’exposer dans la vue globale.
      const profiles = scope === 'session' && !snap.error && !snap.loading && body.sharing
      const canShare = profiles && ['desktop', 'web'].includes(profiles.ownerProfile)
        && profiles.readerProfile === (profiles.ownerProfile === 'desktop' ? 'web' : 'desktop')
      const shared = canShare && Array.isArray(body.shared) ? body.shared.filter(row =>
        row?.readOnly === true && row.ownerProfile === profiles.readerProfile && ['github', 'gitlab'].includes(row.provider)) : []
      const overview = [
        filterSummary,
        inboxView,
        shared.length ? h(SharedWatches, { key: 'shared', rows: shared, profile: profiles.readerProfile }) : null,
        canShare ? h(WatchSharing, { key: 'sharing-' + profiles.ownerProfile + '-' + sessionId, profiles, sessionId, watchers, copyText }) : null,
        h('div', { className: 'dt-stats', key: 'stats', style: scope === 'session' ? { display: 'none' } : undefined },
          h(Stat, {
            key: 'all', value: watchers.length, unit: (watchers.length > 1 ? 'suivis ' : 'suivi ') + BRAND,
            active: stateFilter === null, onClick: () => setStateFilter(null),
          }),
          h(Stat, {
            key: 'run', value: running, unit: 'en cours',
            active: stateFilter === 'active', onClick: () => setStateFilter(stateFilter === 'active' ? null : 'active'),
          }),
          h(Stat, {
            key: 'pause', value: paused, unit: (paused > 1 ? 'suspendus' : 'suspendu'),
            active: stateFilter === 'paused', onClick: () => setStateFilter(stateFilter === 'paused' ? null : 'paused'),
          }),
          h(Stat, {
            key: 'err', value: broken, unit: 'en erreur',
            active: stateFilter === 'error', onClick: () => setStateFilter(stateFilter === 'error' ? null : 'error'),
          }),
          reviewCount || stateFilter === 'review' ? h(Stat, {
            key: 'review', value: reviewCount, unit: reviewCount > 1 ? 'suivis à vérifier' : 'suivi à vérifier',
            active: stateFilter === 'review', onClick: () => setStateFilter(stateFilter === 'review' ? null : 'review'),
          }) : null,
          dormant > 0 ? h(Stat, {
            key: 'dormant', value: dormant, unit: 'hors plage active',
            active: stateFilter === 'dormant', onClick: () => setStateFilter(stateFilter === 'dormant' ? null : 'dormant'),
          }) : null),
        filteredEntries.length > 0 && scope !== 'session'
          ? h(Section, { key: 'filtered', title: 'Éléments filtrés récemment' },
            h('div', { className: 'sa-filtered' }, h(CollapsibleList, {
              title: 'Voir les éléments filtrés',
              items: filteredEntries.map(({ watcher, entry, sourceIndex }) => {
                const head = watcher.repo + ' · session ' + sessionTag(watcher.sessionId)
                  + ' · #' + String(entry.number ?? '—') + ' ' + (entry.title || '') + ' — ' + entry.reason
                const at = String(entry.at || '')
                return {
                  key: ['filtered', watcher.sessionId, watcher.repo, entry.number, entry.at, entry.reason, sourceIndex]
                    .map((part) => String(part ?? '')).join('|'),
                  summary: head + ' · ' + (at || 'Heure inconnue'),
                  content: h(React.Fragment, null, head, ' · ',
                    h('time', { dateTime: at || undefined, title: at || undefined }, at || 'Heure inconnue')),
                }
              }),
            })))
          : null,
        (() => {
          const deduped = [...new Map(problems.map((item) => [item.key, item])).values()]
          problems.length = 0
          problems.push(...deduped)
          problems.sort((a, b) => ((a.rank ?? 9) - (b.rank ?? 9)) || String(a.text).localeCompare(String(b.text)))
          return problems.length > 0
        })()
        ? h(Section, { key: 'problems', title: 'Points à vérifier', count: problems.length, subtitle: (problems.length + (problems.length > 1 ? ' incidents' : ' incident') + ' · ' + problemCount + (problemCount > 1 ? ' suivis concernés' : ' suivi concerné')) },
            h('ul', { className: 'dt-plain-list' }, problems.map((item) => h('li', { key: item.key, className: 'dt-danger' },
              item.text,
              item.action ? h(Btn, { variant: 'link', size: 'sm', 'aria-label': item.action.label, onClick: item.action.onClick }, item.action.label) : null))))
          : null,
        (!stale && visible.some(w => canWake(w) && !incidents.has(w)) && watchers.every((w) => !w.lastWake))
          ? h('div', { className: 'sa-dock-foot', key: 'waiting' },
            'Aucun réveil pour l’instant. Une activité correspondant à vos règles peut réveiller la session. Pour essayer, cliquez sur « Vérifier maintenant » sur un suivi actif.')
          : null,
        (body.installedVersion && body.runningVersion && body.installedVersion !== body.runningVersion)
          ? h('div', { className: 'dt-banner dt-danger', key: 'restart-needed' },
            'Version installée : ' + body.installedVersion + ' ; version en cours : ' + body.runningVersion
            + '. Redémarrez DSH pour activer la partie serveur ; l’interface utilise déjà la nouvelle version.')
          : null,
        h(Section, {
          key: 'list',
          title: needle ? 'Résultats de recherche' : 'Suivis',
          count: visible.length,
          // Issue 152 : titre identifié + poignée de focus (tabindex=-1) — après une action
          // groupée le bouton peut se démonter (plus de cible) ; le focus revient ici.
          titleId: 'sa-followup-list',
          titleRef: (node) => { bulkListTitleRef.current = node },
          // Issue 152 : les actions groupées « Tout suspendre » / « Tout reprendre » sont
          // ancrées dans cette liste, seulement quand elle contient des cibles — chacune
          // n'apparaît que s'il existe au moins une cible visible et éligible pour elle.
          // La barre d'outils (visible sur tous les onglets, y compris sans liste) ne les
          // porte plus. Côté global uniquement : le volet de session ne les a jamais eues.
          action: scope === 'global' && (pausable > 0 || resumable > 0)
            ? h(React.Fragment, null,
              pausable > 0 ? h(Btn, {
                size: 'sm',
                title: 'Suspendre les suivis affichés' + (visible.length !== watchers.length ? ' (filtre : ' + visible.length + '/' + watchers.length + ')' : '') + ' ; suivis à suspendre : ' + pausable + '.',
                'aria-label': pauseLabel,
                disabled: stale, onClick: (event) => runBulk('pause', event),
              }, pauseLabel) : null,
              resumable > 0 ? h(Btn, {
                size: 'sm',
                title: (pendingMigration ? 'Seuls les suivis sans conflit de migration reprendront' : 'Reprendre les suivis suspendus affichés') + (visible.length !== watchers.length ? ' (filtre : ' + visible.length + '/' + watchers.length + ')' : '') + ' ; suivis à reprendre : ' + resumable + '. Les changements en attente peuvent réveiller les sessions concernées.',
                'aria-label': resumeLabel,
                disabled: stale, onClick: (event) => runBulk('resume', event),
              }, resumeLabel) : null)
            : undefined,
        },
          watchers.length === 0
            ? (shared.length ? h(Hint, null, 'Aucun suivi géré dans cette session.')
              : h(Onboarding, { onStart: () => setTab('trigger'), sessionScope: scope === 'session' }))
            : visible.length === 0
              ? h('div', { className: 'dt-empty' },
                h(Hint, null, needle
                  ? 'Aucun résultat pour « ' + search.trim() + ' » dans ' + BRAND + '.'
                  : hasActiveFilters
                    ? 'Aucun suivi ne correspond aux filtres dans ' + BRAND + '.'
                    : 'Aucun suivi à afficher dans ' + BRAND + '.'),
                hasActiveFilters
                  ? h('div', { className: 'dt-actions' },
                    h(Btn, { size: 'sm', variant: 'outline', onClick: clearAllFilters }, 'Effacer tous les filtres'))
                  : null)
              : h('ul', { className: 'dt-list' }, visible.map(row))),
      ]

      // Un numéro désigne uniquement les décisions qui le citent. Conserver
      // le lot complet et accepter aussi les identifiants alphanumériques.
      const journalNumber = needle.replace(/^[#!]/, '')
      const numberOnly = /^(?:\d+|[#!][a-z0-9_-]+)$/.test(needle)
      const sameNumber = value => value != null && String(value).toLowerCase() === journalNumber
      const matchesJournal = (watcher, entry) => {
        if (!needle || exactAddress) return matchesTarget(watcher)
        if (sameNumber(entry.number) || (Array.isArray(entry.numbers) && entry.numbers.some(sameNumber))) return true
        // Les événements de session plus anciens portent souvent le numéro
        // dans le seul texte. Une durée ou un compteur n’est pas un numéro.
        const text = String(entry.text || '').toLowerCase()
        if (entry.number == null && !entry.numbers?.length && text) {
          for (const match of text.matchAll(/(?:[#!]|\bn[º°]\s*)([a-z0-9_-]+)/g)) {
            if (sameNumber(match[1])) return true
          }
        }
        return !numberOnly && (matchesTarget(watcher) || String(entry.title || '').toLowerCase().includes(needle) || text.includes(needle))
      }
      const journalTime = date => Number.isNaN(date.getTime()) ? -Infinity : date.getTime()
      const decisions = byResult.flatMap(watcher => (watcher.history || []).slice(-5)
        .filter(entry => matchesJournal(watcher, entry))
        .map(entry => {
          const date = new Date(entry.at || NaN)
          return { watcher, entry, date, time: journalTime(date) }
        }))
        .sort((a, b) => b.time - a.time)

      const reasonTotals = (() => {
        const merged = {}
        for (const w of byResult) for (const [reason, n] of Object.entries(w.filterCounts || {})) {
          merged[reason] = (Number(merged[reason]) || 0) + (Number(n) || 0)
        }
        return Object.entries(merged).sort((a, b) => b[1] - a[1]).slice(0, 8)
      })()
      const judge = h(Section, {
        title: 'Journal des décisions',
        titleRef: (node) => { journalTitleRef.current = node },
        count: decisions.length,
        action: h(InfoTip, { below: true, text: 'Chaque vérification indique sa décision : réveil, observation seule ou passage ignoré avec son motif. Seules les décisions récentes sont conservées.' }),
      },
        h(Hint, { key: 'rules' }, 'Le journal affiche les 5 dernières décisions de chaque suivi en heure locale, y compris les observations sans réveil. La session suit AGENTS.md pour corriger, répondre ou différer, sans sortir de la liste. Elle confirme le traitement avec watch_ack.'),
        qualityTotals.woken > 0
          ? h('div', { key: 'quality', className: 'dt-banner', role: 'status' },
            // Issue #52 : pluriel français — singulier pour 0 et 1 (Intl.PluralRules).
            h('p', null, 'Réveils utiles : ' + qualityTotals.acked + ' / ' + qualityTotals.woken + panelPlural(qualityTotals.woken, ' réveil a été suivi d’une action confirmée. ', ' réveils ont été suivis d’une action confirmée. ')),
            h('p', null, qualityTotals.acked / qualityTotals.woken >= 0.7
              ? 'La plupart des réveils ont nécessité une intervention.'
              : 'En dessous de 70 %, ajustez les filtres ou les priorités pour réduire les réveils inutiles.'))
          : null,
        (() => {
          const needle = search.trim()
          const asNumber = /^[#!]?[A-Za-z0-9_-]+$/.test(needle) ? needle.replace(/^[#!]/, '') : ''
          const onlyRepo = watchers.length === 1 ? watchers[0].repo : ''
          return h(Section, { key: 'trace', title: 'Historique d’un élément', hint: 'Dans « Rechercher », saisissez son numéro. # et ! ne changent pas le résultat.' },
            asNumber
              ? h('div', { className: 'dt-row-meta' },
                h('button', {
                  className: 'dt-textlink sa-trace-action',
                  type: 'button',
                  onClick: async () => {
                    const seq = ++traceSeqRef.current
                    setTraceResult({ loading: true, number: asNumber })
                    try {
                      const query = '/trace?number=' + encodeURIComponent(asNumber) + (onlyRepo ? '&repo=' + encodeURIComponent(onlyRepo) : '')
                      const payload = await call(scopedRead(query))
                      if (seq !== traceSeqRef.current) return
                      setTraceResult(payload || { text: 'Aucun résultat', traces: [] })
                    } catch (error) {
                      if (seq !== traceSeqRef.current) return
                      setTraceResult({ error: String((error && error.message) || error), number: asNumber })
                    }
                  },
                }, 'Suivre le parcours du nº ' + asNumber),
                h('span', { className: 'dt-row-meta' }, onlyRepo ? ' (dans ' + onlyRepo + ')' : ' (dans tous les suivis)'))
              : null,
            traceResult ? h(TraceTimeline, { payload: traceResult, watchers }) : null)
        })(),
        (() => {
          const counts = new Map()
          for (const w of watchers) if (w.deferReason) counts.set(w.deferReason, (counts.get(w.deferReason) || 0) + 1)
          if (!counts.size && !deferFilter) return null
          return h('div', { className: 'dt-row-meta', key: 'defer-totals' },
            h('span', null, 'Dernier résultat · '),
            [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([code, n]) => h(Pill, {
              key: code,
              active: deferFilter === code,
              onClick: () => setReasonFilter(deferFilter === code ? null : 'defer:' + code),
            }, resultLabel(code) + ' × ' + n)),
            deferFilter ? h(Pill, { key: 'clear-defer', onClick: clearJournalFilter }, 'Retirer le filtre') : null)
        })(),
        deferFilter ? h('div', { className: 'dt-row-meta', role: 'status' },
          byResult.length ? 'Historique de ' + byResult.length + (byResult.length === 1 ? ' suivi' : ' suivis') +
            ' sur ' + watchers.length + '.'
            : 'Aucun suivi ne correspond à « ' + resultLabel(deferFilter) + ' ». Retirez le filtre pour tous les retrouver.') : null,
        reasonTotals.length > 0 || (reasonFilter && !deferFilter)
          ? h('div', { className: 'dt-row-meta', key: 'reason-totals' },
            h('span', null, 'Motifs d’omission cumulés : '),
            reasonTotals.map(([reason, n]) => h(Pill, {
              key: reason,
              active: reasonFilter === reason,
              onClick: () => setReasonFilter(reasonFilter === reason ? null : reason),
            }, reason + ' × ' + n)),
            reasonFilter && !deferFilter ? h(Pill, { key: 'clear', onClick: clearJournalFilter }, 'Retirer le filtre') : null)
          : null,
        reasonFilter && !deferFilter
          ? h('ul', { className: 'dt-plain-list', key: 'reason-entries' },
            watchers.flatMap((w) => (w.filteredLog || [])
              .filter((entry) => entry.reason === reasonFilter && matchesJournal(w, entry))
              .map((entry) => h('li', { key: w.repo + '#' + entry.number + entry.at },
                w.repo + ' #' + entry.number + ' ' + String(entry.title || '').slice(0, 60)))))
          : null,
        watchers.length === 0
          ? h('div', { className: 'dt-empty' },
            h('p', { className: 'dt-step-title' }, 'Aucune décision enregistrée'),
            h('p', { className: 'dt-step-detail' }, 'Ajoutez un suivi dans ' + BRAND + ' pour voir ici chaque décision : réveil, observation seule ou passage ignoré avec son motif.'),
            h('div', { className: 'dt-actions' },
              h(Btn, { size: 'sm', variant: 'primary', onClick: () => setTab('trigger') }, 'Ajouter le premier suivi')))
          : (() => {
            if (needle && !decisions.length) return h('div', { className: 'dt-empty', role: 'status' },
              'Aucune décision récente ne correspond à « ' + search.trim() + ' ».')
            const today = new Date()
            const yesterday = new Date(today)
            yesterday.setDate(today.getDate() - 1)
            const groups = []
            decisions.forEach(({ watcher, entry, date }, index) => {
              const day = localDay(date)
              let group = groups[groups.length - 1]
              if (!group || group.day !== day) {
                group = { day, label: dayLabel(date, today, yesterday), items: [] }
                groups.push(group)
              }
              group.items.push({ watcher, entry, index })
            })
            return groups.map((group) => h(Section, {
              key: 'day-' + group.day,
              title: h('span', { className: 'dt-timeline-day' }, group.label),
            }, h('ul', { className: 'dt-list' },
              group.items.map(({ watcher, entry, index }) => eventRow(watcher, entry, index)))))
          })())

      /** Regrouper les événements par jour dans le fuseau local. */
      function localDay(date) {
        return date.getFullYear() + '-' + date.getMonth() + '-' + date.getDate()
      }
      function dayLabel(date, today, yesterday) {
        if (Number.isNaN(date.getTime())) return 'Plus ancien'
        if (localDay(date) === localDay(today)) return 'Aujourd’hui'
        if (localDay(date) === localDay(yesterday)) return 'Hier'
        // Issue #52 : même tag résolu que les dates modulaires (fr, fr-FR, fr-CA…).
        if (panelLocale === 'fr') {
          const localized = panelDateText(date, { day: 'numeric', month: 'long' })
          if (localized) return localized
        }
        return date.getDate() + '/' + (date.getMonth() + 1)
      }

      function eventRow(watcher, entry, index) {
        const mark = wakeDecision(entry)
        const instant = journalInstant(entry.at)
        const clock = Number.isFinite(instant) && panelDateText(instant, journalClock)
        const numbers = (entry.numbers || []).map(n => journalPrefix(watcher) + n).join(' ')
        return h('li', {
          key: [watcherKeyOf(watcher), entry.at, index].join('|'),
          className: 'dt-row dt-link dt-ticket',
          'data-state': mark.state,
        },
          h('div', { className: 'dt-ticket-stage' },
            h('span', { className: 'dt-stage', 'data-state': mark.state },
              h(Icon, { name: mark.icon, size: 14 }), mark.label)),
          h('div', { className: 'dt-ticket-body' },
            h('div', { className: 'dt-row-title' },
              h('div', { className: 'dt-event-head', style: { flexWrap: 'wrap', overflowWrap: 'anywhere', rowGap: 0 } },
                h('strong', { className: 'dt-event-actor' }, watcherAddress(watcher)),
                h('span', { className: 'dt-hint', title: watcher.sessionId }, 'Session ' + sessionTag(watcher.sessionId)))),
            h('div', { className: 'dt-row-quote', style: { whiteSpace: 'normal', overflowWrap: 'anywhere' } },
              h('span', { className: 'dt-event-nums' }, numbers || 'Sans numéro'),
              mark.reason ? ' · ' + mark.reason : null,
              mark.reason === 'Session occupée' ? '. Remise à vérifier dans la session.' : null),
            h('div', { className: 'dt-row-meta' },
              h('span', { className: 'dt-line-text' }, Date.now() - instant >= 86400000
                ? panelDateText(instant, { dateStyle: 'medium' }) || ageText(entry.at) : ageText(entry.at)),
              clock ? h('time', { className: 'dt-event-time', dateTime: entry.at, title: journalLocalTime(instant) }, clock)
                : h('span', { className: 'dt-event-time' }, 'Heure indisponible'))))
      }

      function journalEvent(watcher, event) {
        // Certains anciens reports sont enregistrés comme une erreur vide.
        // N’inférer le report que pour une seule décision au même instant.
        if (event.kind !== 'wake-failed' || event.text || event.count > 1 || !Number.isFinite(journalInstant(event.at))) return event
        const matches = (watcher.history || []).filter(item => item?.at === event.at)
        if (matches.length !== 1) return event
        const mark = wakeDecision(matches[0])
        return mark.pending ? { ...event, kind: 'wake-deferred', text: mark.reason } : event
      }
      const runtimeEvents = byResult
        .flatMap(watcher => (watcher.events || []).map((event, sourceIndex) => ({
          watcher, event: journalEvent(watcher, event), sourceIndex, time: journalTime(new Date(event.at || NaN)),
        })))
        .filter(({ watcher, event }) => matchesJournal(watcher, event))
        .sort((a, b) => b.time - a.time
          || (a.watcher === b.watcher ? b.sourceIndex - a.sourceIndex : 0))
        .slice(0, 20)
      const timeline = h(Section, {
        key: 'timeline',
        title: 'Événements récents (20 derniers)',
        hint: 'Retrouvez les réveils, les mises en attente, les limites atteintes et les nettoyages. Le journal précédent présente uniquement les décisions.',
      },
        watchers.length === 0
          ? h(Hint, null, 'Aucun suivi. Une fois le premier ajouté, les réveils, mises en attente, limitations et nettoyages apparaîtront ici.')
          : runtimeEvents.length === 0
            ? h(Hint, null, deferFilter || needle ? 'Aucun événement pour cette sélection.'
              : 'Aucun événement pour l’instant. Revenez après la prochaine vérification.')
            : h('ol', { className: 'dt-timeline' }, runtimeEvents.map(({ watcher, event, sourceIndex }) => h('li', {
              key: ['event', watcher.sessionId, watcher.repo,
                event.number ?? (Array.isArray(event.numbers) ? event.numbers.join(',') : ''),
                event.kind, event.at, sourceIndex].map((part) => String(part ?? '')).join('|'),
              className: 'dt-event',
            },
              h('div', { className: 'dt-event-head' },
                h(Tag, { tone: event.kind === 'wake' ? 'success' : event.kind === 'wake-failed' ? 'danger' : 'outline' },
                  (EVENT_LABEL_FR[event.kind] || event.kind) + (Number(event.count) > 1 ? ' ×' + event.count : '')),
                (Number(event.count) > 1 && event.since)
                  ? h('span', { className: 'dt-row-meta' }, 'Durée : ' + durationText(event.since, event.at))
                  : null,
                h('span', { className: 'dt-row-meta' }, 'Session ' + sessionTag(watcher.sessionId)),
                h('span', { className: 'dt-row-meta' }, ageText(event.at))),
              h('div', { className: 'dt-event-text' }, watcher.repo + ' · ' + event.text),
              journalFoot(event.at)))))

      const repoSummary = watchers.length === 0 ? null : h(Section, { key: 'repo-summary', title: 'Par dépôt', hint: 'Cliquez sur un dépôt pour le sélectionner, puis à nouveau pour désactiver le filtre.' },
        h('div', { className: 'dt-row-meta' },
          h(Pill, { className: 'sa-incident-filter', active: problemsOnly, onClick: () => setProblemsOnly(!problemsOnly) }, 'Avec incidents uniquement' + (problemCount > 0 ? ' (' + problemCount + ')' : '')),
          problemsOnly ? h(Pill, { className: 'sa-incident-filter', onClick: () => setProblemsOnly(false) }, 'Tous') : null),
        body.sessionUsage
          ? h('div', { className: 'dt-row-meta' },
            h(Stat, { value: body.sessionUsage.used + ' / ' + body.sessionUsage.cap, unit: 'réveils de cette session sur la dernière heure' }),
            body.sessionUsage.used >= body.sessionUsage.cap
              ? h('span', { className: 'dt-error-text' },
                'Limite atteinte : les nouveaux éléments attendront l’heure suivante' +
                (body.sessionUsage.suggest ? ' ; limite horaire recommandée pour cette session : ' + body.sessionUsage.suggest : ' ; vous pouvez augmenter cette limite'))
              : null,
            body.sessionUsage.capped > 0
              ? h('span', { className: 'dt-error-text' }, body.sessionUsage.capped + (body.sessionUsage.capped > 1 ? ' suivis suspendus par la limite horaire' : ' suivi suspendu par la limite horaire'))
              : null,
            (() => {
              const days = watchers.reduce((n, w) => n + (Number(w.daily && w.daily.days) || 0), 0)
              const total = watchers.reduce((n, w) => n + (Number(w.daily && w.daily.total) || 0), 0)
              if (total === 0) return null
              const span = Math.max(...watchers.map((w) => Number(w.daily && w.daily.days) || 0))
              return [
                h('span', { key: 'hist', className: 'dt-row-meta' }, 'Sur ' + span + (span > 1 ? ' jours : ' : ' jour : ') + total + (total > 1 ? ' réveils (moyenne par jour : ' : ' réveil (moyenne par jour : ') + (Math.round((total / Math.max(1, span)) * 10) / 10) + ')'),
                watchers.some((w) => w.busy)
                  ? h('span', { key: 'busy', className: 'dt-error-text' }, 'L’activité du jour dépasse la normale. La limite risque d’être insuffisante.')
                  : null,
              ]
            })())
          : null,
        visible.length === 0 && watchers.length > 0
          ? h(Hint, null, 'Aucun dépôt à afficher. Utilisez « Effacer tous les filtres » pour les retrouver.')
          : null,
        h('div', { className: 'dt-rows' }, ...summarizeByRepo(visible).map((group) => h('div', { key: 'repo-' + group.repo, className: 'dt-row' },
          h('div', { className: 'dt-row-main' },
            h('div', { className: 'dt-row-title' },
              h(StateDot, { state: group.errors > 0 ? 'error' : !group.enabled ? 'idle' : group.deferred || group.incidents.size || group.silentWakes >= 2 ? 'warning' : 'done' }),
              h('button', {
                className: 'dt-textlink dt-row-name',
                type: 'button',
                onClick: () => setSearch(search === group.repo ? '' : group.repo),
                title: 'Cliquer pour filtrer sur ce dépôt ; cliquer à nouveau pour annuler',
              }, group.repo),
              ...group.badges.map((badge) => h(Tag, { key: 'rb-' + badge.text, tone: badge.tone }, badge.text))),
            h('div', { className: 'dt-row-meta' },
              h('span', null, group.count + (group.count > 1 ? ' suivis (actifs : ' : ' suivi (actif : ') + group.enabled + ')'),
              h('span', null, group.lastWake ? 'Dernier réveil : ' + ageText(group.lastWake) : 'Aucun réveil confirmé'),
              group.deferred ? h('strong', null, 'Dernière tentative reportée pour un suivi') : null,
              ...[...group.incidents].map(label => h('strong', { key: label }, label)),
              group.silentWakes > 0 ? h('span', { className: 'dt-error-text' }, 'Sans réponse : ' + group.silentWakes + ' fois') : null,
              group.errors > 0 ? h('span', { className: 'dt-error-text' }, group.errors + (group.errors > 1 ? ' suivis en erreur' : ' suivi en erreur')) : null))))))

      const trigger = h(Section, { title: 'Ajouter un suivi · ' + BRAND },
        h(WatcherForm, {
          mode: 'create', stale, idPrefix: 'watcher-new', value: { ...CREATE_WATCHER_VALUES, ...form },
          snapshot: createSnapshotRef.current, defaults: DEFAULTS, disabled: !createSessionReady, sessionId: createSessionId,
          repositoryTarget: repositoryTarget(form.repo, createSessionId, watchers, null,
            scope === 'global' ? sessionCatalog?.byId?.[createSessionId]?.title || sessionCatalog?.byId?.[createSessionId]?.name : body.sessionTitle),
          submitLabel: scope === 'global'
            ? (createSessionReady ? 'Ajouter à la session sélectionnée' : 'Choisir la session cible')
            : (sessionId ? 'Ajouter à la session actuelle' : 'Ouvrez d’abord une session'),
          targetControl: scope === 'global' ? (busy) => h(Field, { id: 'watcher-new-session', label: 'Session cible' },
            h(React.Fragment, null,
              h('select', {
                id: 'watcher-new-session', className: 'dt-select', 'aria-label': 'Session cible',
                value: createSessionId,
                disabled: busy || !sessionCatalog || sessionCatalog.phase !== 'ready' || sessionCatalogIds.length === 0,
                onChange: (event) => setCreateField('createSessionId', event.target.value),
              },
                h('option', { value: '' }, 'Choisir la session cible'),
                sessionCatalogIds.map((id) => {
                  const item = sessionCatalog.byId[id]
                  const title = item && (item.title || item.name)
                  return h('option', { key: id, value: id }, title ? String(title) + ' · ' + id : id)
                })),
              sessionCatalogMessage
                ? h('p', { className: sessionCatalog && sessionCatalog.phase === 'error' ? 'dt-error' : 'dt-hint', role: sessionCatalog && sessionCatalog.phase === 'error' ? 'alert' : undefined }, sessionCatalogMessage)
                : h('p', { className: 'dt-hint' }, createSessionReady ? 'Ce choix concerne uniquement le nouveau suivi.' : 'Sélectionnez une session pour activer le formulaire.'))) : null,
          onChange: setCreateField,
          onSave: addWatcher,
          onDiscard: () => {
            setForm({ ...createSnapshotRef.current })
            createTouchedRef.current = new Set()
            setNotice(null)
          },
        }))

      const repoListText = (list) => {
        const addresses = [...new Set(list.map(watcherAddress))]
        return addresses.length + ' · ' + addresses.slice(0, 3).join(', ')
          + (addresses.length > 3 ? ' · +' + (addresses.length - 3) : '')
      }
      // Ne pas reprendre le texte de la forge, même face à un ancien serveur.
      const gitlabAdvice = ({ status, code }) => {
        const http = Number.isInteger(status) && status >= 400 && status < 600 ? ' (HTTP ' + status + ')' : ''
        const later = http + '. Réessayez plus tard.'
        if (code === 'ratelimit' || status === 429) return 'Limite de requêtes atteinte' + later
        if (status === 401) return 'Connexion refusée' + http + '. Vérifiez le jeton dans « Identifiants ».'
        if (status === 403) return 'Accès refusé' + http + '. Vérifiez les droits du compte et du jeton.'
        if (status === 404) return 'Service introuvable' + http + '. Vérifiez l’adresse de l’instance.'
        if (status >= 500) return 'Service indisponible' + later
        if (code === 'invalid-account') return 'Compte non reconnu. Vérifiez la réponse de l’instance.'
        return 'Vérification impossible' + http + '. Vérifiez la connexion à GitLab.'
      }
      const gitlabSource = () => {
        const hosts = [...new Set(watchers.filter(w => w.provider === 'gitlab').map(watcherHost))]
        if (!hosts.length) return 'Aucun dépôt GitLab suivi'
        return hosts.map(host => {
          const probe = host === 'gitlab.com' ? body.gitlab : body.gitlabHosts?.[host]
          const status = !probe ? 'Vérification en cours…'
            : probe.ok == null ? probe.skipped || 'Connexion non vérifiée'
            : probe.ok ? 'Disponible' + (probe.login ? ' · @' + probe.login : '')
            : gitlabAdvice(probe)
          return h('div', { key: host }, host + ' · ' + status)
        })
      }

      const gateRepo = (watchers.find((item) => typeof item.workdir === 'string' && item.workdir.trim()) || {}).workdir || ''

      const tabNameDirty = normalizeTabName(tabNameDraft) !== tabNameLabel()
      const tabNameOverridden = tabNameOverride !== null
      const goalEditor = h('div', { className: 'dt-section' },
        h('textarea', {
          className: 'dt-textarea', rows: 3, value: goalDraft,
          'aria-label': 'Objectif de la session', disabled: !sessionId,
          placeholder: 'Que souhaitez-vous accomplir dans cette session ?',
          onChange: (e) => { goalDraftVersionRef.current += 1; setGoalTouched(true); setGoalDraft(e.target.value) },
        }),
        !sessionId ? h(Hint, null, 'Aucune session associée : impossible de modifier ou d’enregistrer l’objectif ici. Dans la session concernée, ouvrez SuperAgent puis dépliez « Objectif de la session » dans la vue d’ensemble.') : null,
        h('div', { className: 'dt-actions' }, h(Btn, { variant: 'primary', onClick: saveGoal, disabled: !sessionId }, 'Enregistrer l’objectif')))
      const settingsSections = [
        h(Section, { key: 'source', title: 'Sources' },
          h(KeyValues, { rows: [
            ['Dépôts', watchers.length === 0 ? 'Aucun dépôt associé' : repoListText(watchers)],
            ['Commande GitHub (gh)', !body.gh
              ? 'Vérification en cours…'
              : body.gh.ok === null || body.gh.ok === undefined
                ? 'Non utilisée dans cette vue'
                : body.gh.ok
                  ? 'Disponible · ' + (body.gh.version || '')
                  : 'Indisponible. Installez ou réparez la commande gh. Pour vous connecter ensuite, utilisez gh auth login. Vous pouvez aussi saisir un jeton dans « Identifiants ».'],
            // #36 : ligne GitLab — même tri-état que gh CLI (sonde GET /user, cache 5 min).
            // Les deux forges ont leur propre sonde ; une session sans watcher GitLab
            // n'est pas promptée à configurer un jeton GitLab.
            ['GitLab', gitlabSource()],
            ['Identifiants GitHub', credentials.token === 'none' ? 'À défaut de jeton, le plugin utilise le compte déjà connecté avec la commande gh' : 'Jeton du panneau, sans connexion supplémentaire'],
            ['Autorisations du jeton', (() => {
              const info = body.tokenScopes
              // issue 159 : sonde ignorée (aucun dépôt GitHub suivi dans ce périmètre) —
              // état « sans objet » explicite, distinct de « vérification en cours »
              // (sonde réellement en cours), du résultat et de l'échec.
              if (info && info.ok === null) return 'Sans objet : aucun dépôt GitHub suivi'
              if (!info) return 'Vérification en cours…'
              if (!info.ok) return 'Échec de la vérification. Vérifiez la connexion à GitHub.'
              if (!info.scopes.length) return 'Aucune autorisation OAuth reconnue. Les droits dépendent du dépôt.'
              return info.scopes.join(', ')
            })()],
            (body.tokenScopes && body.tokenScopes.broad && body.tokenScopes.broad.length > 0)
              ? ['Conseil', 'Autorisations de ce jeton : ' + body.tokenScopes.broad.join(', ') + '. Le plugin a seulement besoin de lire les tickets et les demandes de fusion, de publier des commentaires et de gérer les étiquettes. Préférez un jeton à permissions ciblées avec la seule autorisation « Issues » en lecture et en écriture.']
              : null,
            ['Dossiers d’isolation', (() => {
              const roots = (body.isolation && body.isolation.roots) || []
              if (roots.length === 0) return 'L’exécution isolée n’est pas activée'
              const each = roots.map((r) => r.count + ' sur disque · ' + bytesText(r.bytes)).join(' ; ')
              return roots.length > 1 ? each + ' (total : ' + bytesText(body.isolation.totalBytes) + ')' : each
            })()],
          ] }),
          field('Nom de l’onglet',
            h(Input, {
              value: tabNameDraft,
              'aria-label': 'Nom de l’onglet',
              placeholder: BRAND,
              onChange: (e) => setTabNameDraft(clampTabNameDraft(e.target.value)),
            }),
            'Seul cet onglet est renommé. Le titre de la session, le nom du paquet et l’étiquette ack restent inchangés.'),
          h(Hint, null, 'Par défaut, l’onglet porte le nom de la marque : « ' + BRAND + ' ». Laissez le champ vide pour rétablir ce nom. Limite : ' + TAB_NAME_MAX
            + ' caractères. Ce nom est enregistré dans ce navigateur et partagé entre toutes ses sessions. Il n’est synchronisé ni avec le serveur ni avec d’autres appareils.'),
          h('div', { className: 'dt-actions' },
            h(Btn, { variant: 'primary', size: 'sm', onClick: saveTabNameDraft, disabled: !tabNameDirty }, 'Enregistrer le nom'),
            h(Btn, { variant: 'ghost', size: 'sm', onClick: resetTabNameDraft, disabled: !tabNameOverridden }, 'Rétablir le nom par défaut')),
        ),
        // Issue 148 : identifiant du titre — openSettings('creds') y transfère le focus.
        h(Section, { key: 'creds', id: 'sa-settings-title-creds', title: 'Identifiants' },
          h(KeyValues, { rows: [['Jeton GitHub', credentials.token === 'none' ? 'Non configuré (le plugin utilise le compte déjà connecté avec la commande gh)' : 'En place'], ['Clé privée SSH', credentials.sshKeyPath === 'none' ? 'Non configurée (cette version ne l’utilise pas)' : 'En place'],
            ['Compte gh', credentials.ghConfigDir === 'configured' ? 'Dossier de configuration dédié associé (commentaires publiés au nom de l’agent)' : 'Compte actuellement connecté sur l’hôte'],
            ['Jeton Gitee', credentials.giteeToken === 'configured' ? 'En place' : 'Non configuré (facultatif pour lire les dépôts publics, nécessaire pour les dépôts privés)'],
            ['Jeton GitLab', credentials.gitlabToken === 'configured' ? 'En place' : 'Non configuré (nécessaire pour les dépôts privés)']] }),
          field('Jeton GitHub', h(Input, { type: 'password', value: token, placeholder: 'ghp_… / github_pat_… (laisser vide pour ne rien modifier)', onChange: (e) => { credentialsDraftVersionRef.current += 1; setToken(e.target.value) } })),
          field('Jeton Gitee', h(Input, { type: 'password', value: giteeToken, placeholder: 'Jeton personnel (laisser vide pour ne rien modifier). Inutile si vous suivez uniquement GitHub.' , onChange: (e) => { credentialsDraftVersionRef.current += 1; setGiteeToken(e.target.value) } })),
          // #29 : le serveur sait déjà recevoir gitlabToken (/credentials) — le champ
          // manquait côté panneau : watch_doctor demandait le PAT GitLab sans donner moyen de le saisir.
          field('Jeton GitLab', h(Input, { type: 'password', value: gitlabToken, placeholder: 'Jeton personnel glpat-… (laisser vide pour ne rien modifier)' , onChange: (e) => { credentialsDraftVersionRef.current += 1; setGitlabToken(e.target.value) } })),
          field('Dossier du compte gh', h(Input, { value: ghDir, placeholder: 'Chemin absolu (laisser vide pour conserver le compte actuel ; par défaut, celui de l’hôte)', onChange: (e) => { credentialsDraftVersionRef.current += 1; setGhDir(e.target.value) } })),
          credentials.ghConfigDir === 'configured'
            ? h('div', { className: 'dt-actions' }, h(Btn, { variant: 'ghost', size: 'sm', onClick: clearGhDir }, 'Dissocier le dossier du compte gh'))
            : null,
          h('div', { className: 'dt-actions' }, h(Btn, { variant: 'primary', onClick: saveCredentials, disabled: !credentialsDirty }, 'Enregistrer les identifiants')),
          h(Hint, null, 'Ces champs sont facultatifs : le plugin peut utiliser le compte déjà connecté avec la commande gh. Si vous indiquez un dossier de configuration gh, le plugin publie ses commentaires au nom du compte associé à ce dossier. La commande git push continue d’utiliser l’identité de la session ; un rappel figure dans le message de réveil.')),
        h(GateSettings, { key: 'gate', repo: gateRepo, notify }),
        h(Section, { key: 'update', title: 'Version et mises à jour' },
          h(KeyValues, { rows: [
            ['Version actuelle', (update && update.current) || CLIENT_VERSION],
            ['Dernière version sur npm', !update ? 'Vérification en cours…' : update.error
              ? h('span', { className: 'dt-error', role: 'alert', 'aria-atomic': 'true' }, 'Échec de la vérification · ' + update.error)
              : (update.latest || 'Inconnue')],
            ['État', updateResult && updateResult.resultUnknown
              ? UPDATE_UNKNOWN_HINT()
              : updateAwaitingReload
                ? 'Mise à jour installée, en attente du rechargement'
                : updateResult
                  ? (updateResult.needsReload ? 'Installation terminée. Rechargez l’application hôte pour activer la mise à jour.' : 'Installation terminée')
                  : !update ? '…'
                    : update.error ? 'Échec de la vérification'
                      : !update.latest ? 'Version non vérifiée'
                        : updateAvailable ? 'Nouvelle version disponible' : 'Déjà à jour'],
            updateResult ? ['Version installée (installedVersion)', updateResult.resultUnknown ? 'Impossible à déterminer · Relancez la vérification' : updateResult.installedVersion] : null,
            updateResult ? ['Version en cours d’exécution (runningVersion)', updateResult.resultUnknown ? 'Impossible à déterminer · Relancez la vérification' : updateResult.runningVersion] : null,
            updateResult ? ['Rechargement requis (needsReload)', updateResult.resultUnknown ? 'Impossible à déterminer · Relancez la vérification' : updateResult.needsReload ? 'true · Rechargez l’application hôte pour activer la mise à jour' : 'false · Aucun rechargement nécessaire pour le moment'] : null,
          ] }),
          updateAvailable
            ? h('div', null,
                h('code', { className: 'dt-code' }, update.command),
                h('div', { className: 'dt-actions' },
                  !updateAwaitingReload ? h(ConfirmButton, {
                    label: 'Installer la mise à jour',
                    confirmLabel: 'Confirmer l’installation',
                    title: 'Installer la mise à jour',
                    message: 'La version ' + update.latest + ' sera installée (version actuelle : ' + (update.current || CLIENT_VERSION) + '). Cette opération modifie la copie installée. L’application hôte ne redémarrera pas automatiquement : vous devrez la recharger pour activer la mise à jour.',
                    variant: 'primary',
                    size: 'sm',
                    ButtonComponent: UpdateButton,
                    danger: false,
                    preventDismissOnBusy: true,
                    onConfirm: installUpdate,
                  }) : null,
                  h(Btn, {
                    size: 'sm',
                    onClick: () => copyText(update.command, 'Commande de mise à jour copiée'),
                  }, 'Copier la commande')))
            : null,
          h('div', { className: 'dt-actions' },
            h(Btn, { size: 'sm', variant: 'ghost', onClick: () => checkUpdate(true), disabled: checking }, checking ? 'Vérification en cours…' : 'Relancer la vérification')),
          updateAvailable && !updateAwaitingReload ? h(Hint, null, 'Installez la mise à jour ici ou copiez la commande pour l’exécuter dans un terminal. Rechargez ensuite DSH pour activer la nouvelle version.') : null,
          h(Hint, null, 'Pour signaler un problème, copiez le diagnostic et joignez-le à votre message. Il indique la version, l’état de chargement du plugin et la dernière erreur de chaque suivi. Les identifiants y sont masqués.'),
          h('div', { className: 'dt-actions' },
            h(Btn, {
              size: 'sm',
              variant: 'outline',
              onClick: async () => {
                try {
                  const payload = await call(scopedRead('/diagnose'))
                  const text = String((payload && payload.text) || '')
                  await copyText(text, 'Diagnostic copié (nombre de lignes : ' + text.split(String.fromCharCode(10)).length + ')')
                } catch (error) {
                  notify('Impossible de produire le diagnostic : ' + String((error && error.message) || error), 'error')
                }
              },
            }, 'Copier le diagnostic'))),
        h(Section, { key: 'diagnose', title: 'Critères de tri' },
          h(Hint, null, 'Chaque passage traite un nombre limité d’éléments. Le poids de ces critères détermine quels éléments passent en premier. Par défaut, les faits sont affichés et les appréciations sont désactivées.'),
          h('div', { className: 'dt-rows' }, (body.triageSignals || []).map((sig) => h('div', { key: sig.key, className: 'dt-row' },
            h('div', { className: 'dt-row-main' },
              h('div', { className: 'dt-row-title dt-signal-title' },
                h('div', { className: 'dt-signal-lead' },
                  h('span', { className: 'dt-row-name' }, sig.label),
                  h(Tag, { tone: sig.kind === 'fact' ? 'success' : 'warning' }, sig.kind === 'fact' ? 'Fait' : 'Appréciation'),
                  h(Tag, { tone: sig.default ? 'outline' : 'quiet' }, sig.default ? 'Par défaut : oui' : 'Par défaut : non')),
                h('span', { className: 'dt-row-meta dt-signal-meta' }, '+' + sig.weight + ' au score')),
              h('div', { className: 'dt-hint' }, sig.why)))))),

        h(Section, { key: 'goal', title: 'Objectif de la session' }, goalEditor),
        h(Section, { key: 'glossary', title: BRAND + ' · Glossaire', hint: 'Termes utilisés dans le panneau' },
          h(KeyValues, { rows: glossaryRows() })),
      ]


      const SETTINGS_SECTIONS = [
        { key: 'source', title: 'Sources' },
        { key: 'creds', title: 'Identifiants' },
        { key: 'gate', title: 'Règles de validation' },
        { key: 'update', title: 'Version et mises à jour' },
        { key: 'diagnose', title: 'Critères de tri' },
        { key: 'goal', title: 'Objectif de la session' },
        { key: 'glossary', title: ' · Glossaire' },
      ]
      // Dans React, key identifie le composant et ne fait pas partie de ses propriétés.
      const settingsIndex = Math.max(0, SETTINGS_SECTIONS.findIndex((item) => item.key === settingsSection))
      const settingsBody = settingsSections[settingsIndex] || settingsSections.find(Boolean) || null
      const settings = h('div', { className: 'dt-settings' },
        h('nav', { className: 'dt-settings-nav', 'aria-label': 'Rubriques des réglages' },
          SETTINGS_SECTIONS.map((item) => h('button', {
            key: item.key, type: 'button', className: 'dt-settings-link',
            'aria-current': settingsSection === item.key ? 'page' : undefined,
            onClick: () => setSettingsSection(item.key),
          }, item.title))),
        h('div', { className: 'dt-settings-body' }, settingsBody))

      const checkUpdate = useCallback(async (force, preserveResult = false) => {
        if (!preserveResult) setUpdateResult(null)
        setChecking(true)
        try {
          const value = await call('/update' + (force ? '?refresh=1' : ''))
          setUpdate(value)
          return true
        } catch (error) {
          setUpdate({ current: CLIENT_VERSION, latest: null, hasUpdate: false, error: String(error && error.message || error) })
          return false
        } finally {
          setChecking(false)
        }
      }, [])

      async function installUpdate() {
        const version = update && update.latest
        if (!version) {
          const text = 'Impossible d’installer la mise à jour : aucune version cible. Relancez d’abord la vérification.'
          setNotice({ ok: false, text })
          notify(text, 'error')
          return false
        }
        setNotice(null)
        try {
          const result = await call('/update', {
            method: 'POST',
            body: JSON.stringify({ version }),
          })
          if (!result || result.ok === false) throw new Error((result && result.error) || 'Le serveur n’a pas renvoyé le résultat de l’installation')
          const receipt = {
            installedVersion: String(result.installedVersion || 'Inconnu'),
            runningVersion: String(result.runningVersion || 'Inconnu'),
            needsReload: result.needsReload === true,
          }
          setUpdateResult(receipt)
          notify('Installation terminée. Version installée (installedVersion) : ' + receipt.installedVersion
            + ' ; runningVersion ' + receipt.runningVersion
            + (receipt.needsReload ? '. Rechargez l’application hôte pour activer la mise à jour.' : ''), 'success')
          await checkUpdate(true, true)
          return true
        } catch (error) {
          const detail = String((error && error.message) || error)
          const resultUnknown = Boolean(error && error.updateResultUnknown)
          if (resultUnknown) {
            setUpdateResult({
              installedVersion: 'Inconnu',
              runningVersion: 'Inconnu',
              needsReload: null,
              resultUnknown: true,
            })
          }
          const text = resultUnknown
            ? 'Installation de la mise à jour — ' + UPDATE_UNKNOWN_HINT() + ' : ' + detail
            : 'Échec de l’installation de la mise à jour : ' + detail
          setNotice({ ok: false, text })
          notify(text, 'error')
          return false
        }
      }

      useEffect(() => {
        checkUpdate(false)
      }, [])


      /** Ajouter une étape de résolution aux erreurs du panneau. */
      function humanizeError(text) {
        const raw = String(text == null ? '' : text)
        if (!raw) return ''
        if (/Failed to fetch|NetworkError|Load failed|^Connexion à DSH impossible/i.test(raw)) {
          return 'Connexion à DSH impossible. L’application ou le plugin est peut-être en cours de redémarrage. Un nouvel essai aura lieu automatiquement. Si le problème persiste, copiez le diagnostic dans Réglages → Version et mises à jour.'
        }
        if (/HTTP 401|HTTP 403/i.test(raw)) return 'Requête refusée (401/403). L’interface du plugin doit peut-être être reconnectée : redémarrez DSH.'
        if (/HTTP 5\d\d/.test(raw)) return 'DSH n’a pas pu actualiser le panneau. Réessayez dans quelques instants.'
        if (/HTTP 404/.test(raw)) return 'Interface introuvable (404). Une ancienne version est probablement encore en cours d’exécution. Redémarrez DSH.'
        if (/timeout|timed out|ETIMEDOUT/i.test(raw)) return 'Délai dépassé. DSH est peut-être occupé. Une nouvelle tentative aura lieu automatiquement.'
        return raw
      }

      /** Proposer des instructions à examiner avant leur ajout au guide du projet. */
      const AGENTS_SNIPPET = [
        '## Règles de traitement de SuperAgent',
        '',
        '- À la réception d’un réveil pour un dépôt, lire l’élément complet avant de décider de la suite.',
        '- Pour une intervention, préciser ce qui a changé, les vérifications effectuées et où la réponse a été publiée. Pousser la branche et ouvrir une PR.',
        '- Si aucune intervention n’est nécessaire, en donner la raison (par exemple, une PR est déjà ouverte) puis accuser réception.',
        '- Dans les deux cas, appeler watch_ack pour que le même événement ne déclenche pas un nouveau réveil.',
      ].join(String.fromCharCode(10))

      /** Grouper par dépôt en distinguant les instances GitLab. */
      function summarizeByRepo(list) {
        const groups = new Map()
        for (const watcher of Array.isArray(list) ? list : []) {
          if (!watcher || !watcher.repo) continue
          const repo = watcherAddress(watcher)
          const group = groups.get(repo) || { repo, count: 0, lastWake: null, silentWakes: 0, errors: 0, enabled: 0, badges: [], incidents: new Set() }
          group.count += 1
          const incident = incidents.get(watcher)
          if (incident) group.incidents.add(incident.label)
          // Une décision historique ne prouve pas qu’un message est encore en file.
          const last = latestDecision(watcher)
          if (last && wakeDecision(last).pending) group.deferred = true
          if (watcher.enabled !== false) group.enabled += 1
          // Une remise refusée peut laisser « failed: … » à la place de l’heure.
          for (const at of [watcher.lastWake, ...(Array.isArray(watcher.history)
            ? watcher.history.filter(item => item?.ok === true).map(item => item.at) : [])]) {
            if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(at)) continue
            const instant = Date.parse(at)
            if (Number.isFinite(instant) && (!group.lastWake || instant > Date.parse(group.lastWake))) group.lastWake = at
          }
          group.silentWakes = Math.max(group.silentWakes, Number(watcher.silentWakes) || 0)
          if (!migrationPending(watcher) && (watcher.lastError || (watcher.poll && POLL_STALE_TEXT()[watcher.poll]))) group.errors += 1
          for (const badge of repoBadges(watcher.repoAccess) || []) {
            if (!group.badges.some((b) => b.text === badge.text)) group.badges.push(badge)
          }
          groups.set(repo, group)
        }
        const weight = (g) => (g.errors > 0 ? 0 : g.incidents.size || g.silentWakes >= 2 ? 1 : 2)
        return [...groups.values()].sort((a, b) => (weight(a) - weight(b)) || a.repo.localeCompare(b.repo))
      }

      /** Afficher une durée compréhensible pour les traitements en cours. */
      function durationText(sinceIso, untilIso) {
        const from = Date.parse(String(sinceIso || ''))
        const to = Date.parse(String(untilIso || ''))
        if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return ''
        const minutes = Math.floor((to - from) / 60000)
        if (minutes < 1) return 'moins de 1 min'
        if (minutes < 60) return minutes + ' min'
        const hours = Math.floor(minutes / 60)
        const rest = minutes % 60
        return rest > 0 ? hours + ' h ' + rest + ' min' : hours + ' h'
      }

      /** Expliquer les limites de la lecture seule pour cette forge. */
      function accessNoteForPanel(access, repo) {
        if (!access || typeof access !== 'object') return ''
        if (access.push === true) return ''
        if (access.push !== false) return ''
        return 'Accès à ' + String(access.repo || repo || 'ce dépôt') + ' en lecture seule : vous pouvez consulter le dépôt et recevoir les réveils, mais pas publier de commentaires ni d’étiquettes. ' +
          'Utilisez un jeton avec accès en écriture ou consignez le résultat localement ou dans la description de la PR.'
      }

      /** Montrer les capacités observées du dépôt. */
      function repoBadges(access) {
        if (!access || typeof access !== 'object') return []
        const badges = []
        if (access.archived === true) badges.push({ text: 'Archivé', tone: 'warning' })
        if (access.disabled === true) badges.push({ text: 'Désactivé', tone: 'danger' })
        if (access.hasIssues === false) badges.push({ text: 'Tickets désactivés', tone: 'warning' })
        if (access.fork === true && access.parent && access.hasIssues !== true) badges.push({ text: 'Fork · dépôt amont : ' + String(access.parent), tone: 'outline' })
        if (access.push === false) badges.push({ text: 'Lecture seule', tone: 'warning' })
        if (access.private === true) badges.push({ text: 'Privé', tone: 'outline' })
        return badges
      }

      /** Expliquer la disponibilité des tickets et des contributions. */
      function repoStructureNote(watcher) {
        const access = watcher.repoAccess
        if (!access || typeof access !== 'object') return ''
        const repo = watcherAddress(watcher)
        const forge = { gitlab: 'GitLab', gitee: 'Gitee' }[watcher.provider] || 'GitHub'
        if (access.archived === true) return repo + ' est archivé et en lecture seule sur ' + forge + ' : consultation possible, mais pas de commentaires ni d’étiquettes.'
        if (access.disabled === true) return repo + ' est désactivé : aucun élément ne pourra être récupéré.'
        if (watcher.kind === 'pr' || (watcher.kind === 'repository' && !watcher.repositoryRule?.families?.includes('issues'))) return ''
        if (access.hasIssues === false) return repo + ' n’accepte pas les tickets. Les autres activités restent accessibles selon les droits de la connexion.'
        if (access.fork === true && access.parent && access.hasIssues !== true) {
          return repo + ' est un fork de ' + String(access.parent) + '. Les tickets sont généralement ouverts sur le dépôt amont ; vérifiez lequel vous souhaitez suivre.'
        }
        return ''
      }

      /** Présenter la taille du stockage dans une unité adaptée. */
      function bytesText(n) {
        const value = Number(n) || 0
        if (value < 1024) return value + ' B'
        if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB'
        if (value < 1024 * 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB'
        return (value / 1024 / 1024 / 1024).toFixed(2) + ' GB'
      }

      function field(label, control, hint, note) {
        return h(Field, { key: label, label, hint, note }, control)
      }

      // Issue 149 : « Ouvrir les déclencheurs » depuis l'onglet Salles — change d'onglet
      // et rend le focus à l'onglet Déclencheurs ; aucune requête d'écriture.
      const openTriggersTab = () => {
        setTab('trigger')
        const target = typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('sa-main-tab-trigger')
          : null
        if (target && typeof target.focus === 'function') { try { target.focus() } catch {} }
      }

      const sessionSectionId = value => 'sa-session-section-' + value.replace(':', '-')
      const panelLabel = (view, label) => scope === 'global'
        ? { 'aria-labelledby': 'sa-main-tab-' + view }
        : modular && SESSION_SECTIONS().some(([value]) => value === tab)
          ? { 'aria-labelledby': sessionSectionId(tab) }
          : { 'aria-label': label }
      if (missingSession) {
        return h('div', { className: 'dt-page' }, h('div', { className: 'dt-column' },
          h('div', { className: 'dt-card dt-error-card' },
            h('div', { className: 'dt-card-head' }, h('span', { className: 'dt-card-title' }, 'Impossible d’ouvrir le panneau de la session')),
            h('p', { className: 'dt-error', role: 'alert' }, 'DSH n’a pas fourni l’identifiant de la session. Aucune donnée globale n’a été lue et aucune modification n’a été envoyée.'),
            h(Hint, null, 'Ouvrez le panneau depuis l’en-tête d’une session ou depuis le Dock.'))))
      }

      const readFailure = snap.error
        ? h('div', { className: 'dt-card dt-error-card', key: 'read-error' },
          h('div', { className: 'dt-card-head' }, h('span', { className: 'dt-card-title' }, 'Impossible de lire les données du panneau')),
          h('p', { className: 'dt-error', role: 'alert', 'aria-atomic': 'true' },
            humanizeError(snap.error),
            snap.body ? ' Les données affichées datent de la dernière lecture réussie. « Réessayer » actualise la liste sans envoyer de commande.' : null),
          h('div', { className: 'dt-actions' }, h(Btn, { size: 'sm', variant: 'primary', onClick: event => restoreListFocus(event, () => load()) }, 'Réessayer')))
        : null
      if (snap.denied) {
        return h('div', { className: 'dt-page', 'data-scope': scope }, h('div', { className: 'dt-column' }, readFailure))
      }

      return h('div', { className: 'dt-page', 'data-scope': scope },
        h('div', { className: 'dt-page-head' },
          h('div', null,
            h('h1', { className: 'dt-page-title', tabIndex: -1, ref: pageTitleRef }, BRAND),
            scope === 'session' && hostLayout && typeof hostLayout.selectPanel === 'function'
              ? h(Btn, { size: 'sm', variant: 'ghost', 'aria-label': 'Ouvrir le panneau complet à gauche',
                  onClick: () => { try { hostLayout.selectPanel(GLOBAL_PANEL_ID) } catch {} } }, 'Panneau complet')
              : null,
            h('span', { className: 'dt-hint' },
              scope === 'global'
                ? 'Vue globale : suivis, tickets, exécutions, boîte d’envoi et état de toutes les sessions du projet'
                : (body.sessionTitle ? 'Session : ' + body.sessionTitle + ' · ' : '')
                  + (!sessionId ? 'Ouvrez ce panneau depuis une session pour lui associer un dépôt.'
                    : allPaused && watchers.some(migrationPending) ? 'Tous les suivis sont suspendus. Vérifiez les migrations indiquées ci-dessous.'
                    : allPaused ? 'Tous les suivis sont suspendus. Reprenez un suivi pour réactiver les vérifications.'
                    : watchers.length && !canNotify ? 'Les suivis actifs consignent les changements sans réveiller cette session.'
                    : 'Le suivi peut réveiller cette session en cas d’activité sur le dépôt.'))),
          h('div', { className: 'dt-toolbar', style: scope === 'session' ? { display: 'none' } : undefined },
            h(Input, { value: search, placeholder: 'Rechercher', onChange: (e) => setSearch(e.target.value), 'aria-label': 'Rechercher par dépôt, numéro ou titre' }),
            // L’entrée du glossaire a été déplacée vers « Réglages → Glossaire » (2.0.59) : ce n’est pas une action quotidienne ; la garder en barre d’outils permanente ne ferait que compresser l’espace.
            h(Btn, { size: 'sm', icon: h(Icon, { name: 'refresh' }), onClick: () => load() }, 'Actualiser'))),
            // Issue 152 : « Tout suspendre » / « Tout reprendre » quittaient la barre
            // d'outils — visible sur tous les onglets, y compris ceux sans liste de suivis,
            // où l'action agissait sans présenter ses cibles. Les deux actions vivent
            // désormais dans l'en-tête de la liste des suivis (voir la section « list »).
        h(SegTabs, {
          hidden: scope === 'session',
          // Issue 155 : arène étroite côté global uniquement — le volet de session ne
          // rend pas cette barre (hidden) et ne doit pas en hériter d'un conteneur.
          wrap: scope === 'global',
          items: [
            { value: 'overview', label: 'Vue d’ensemble', id: 'sa-main-tab-overview', panelId: 'sa-main-panel-overview' },
            { value: 'judge', label: 'Décisions', id: 'sa-main-tab-judge', panelId: 'sa-main-panel-judge' },
            { value: 'trigger', label: 'Déclencheurs', id: 'sa-main-tab-trigger', panelId: 'sa-main-panel-trigger' },
            { value: 'settings', label: 'Réglages', id: 'sa-main-tab-settings', panelId: 'sa-main-panel-settings' },
            ...(modular ? [{ value: 'modular', label: modularCopy(modular.locale || panelLocale).tab, id: 'sa-main-tab-modular', panelId: 'sa-main-panel-modular' }] : []),
          ],
          value: tab, onChange: setTab, label: 'Rubriques de SuperAgent',
        }),
        scope === 'global' && toastItem?.tone === 'info' ? h(ToastSpace, { key: toastItem.id }) : null,
        // Issue #97 : le volet de session (314 px) masque le sélecteur complet — sans
        // remplacement, le tableau de bord des tickets (vues modulaires) n'avait aucun
        // point d'entrée : seule la vue d'ensemble était montée. Un sélecteur compact
        // donne accès aux cinq rubriques annoncées par la documentation, sans changer de
        // session ; la source de vérité reste ModularView (aucune duplication de vue).
        // Les valeurs « modular:<rubrique » portent l'état tab existant (régression n°9).
        // Classe dédiée (revue à l'aveugle, C1) : PAS « dt-filters » — cette classe
        // appartient à la liste masquée du périmètre session dans PORTED_CSS
        // (.dt-page[data-scope='session'] … { display:none !important }) ; le point
        // d'entrée serait invisible et non focusable dans l'hôte. SA propre classe,
        // SA propre règle (plus bas dans PORTED_CSS), même mise en page que .dt-filters.
        scope === 'session' && modular && snap.body
          ? h('div', { id: 'sa-session-sections', className: 'dt-session-nav', role: 'group', 'aria-label': 'Vues de la session' },
            SESSION_SECTIONS().map(([value, label]) => h(Pill, {
              key: value, id: sessionSectionId(value), active: tab === value, 'aria-label': label, 'aria-pressed': tab === value,
              onClick: () => setTab(value),
            }, label)))
          : null,
        notice ? h('div', { className: 'dt-banner dt-danger', role: 'alert', 'aria-atomic': 'true' }, notice.text) : null,
        // Événements non routés : de l’activité a eu lieu, mais aucune règle n’a correspondu, donc rien n’a été dispatché.
        // Le serveur les persiste depuis la 2.0.12 (plafond 50, le curseur n’avance pas), mais le panneau n’en proposait aucun accès —
        // sans quoi l’utilisateur ne découvrirait « quelque chose de bloqué » qu’en appelant l’API — un silence de l’interface.
        // N’apparaît que si > 0 : 0 est l’état normal, ça ne doit pas prendre de place.
        unrouted.count > 0
          ? h('div', { className: 'dt-banner', role: 'status', 'aria-atomic': 'true' },
            // Issue #52 : pluriel français — singulier pour 0 et 1 (Intl.PluralRules).
            h('p', null, 'Éléments sans destination : ' + unrouted.count + panelPlural(unrouted.count, '. Il a reçu de l’activité mais aucune règle ne lui correspond.', '. Ils ont reçu de l’activité mais aucune règle ne leur correspond.')
              + '(L’événement reste dans la boîte de réception. L’ajout d’une règle ne relance pas son traitement. '
              + 'Consultez les événements avec hub_inbox et retirez les éléments périmés avec hub_inbox drop. '
              + 'Renvoyez l’événement pour évaluer de nouveau les règles.)'),
            unrouted.recent.length > 0
              ? h('p', null, 'Dernier élément : ' + unrouted.recent.slice(-3).map((row) => {
                const subject = String((row && row.subject) || '(sans objet)')
                const at = String((row && row.at) || '').slice(0, 16).replace('T', ' ')
                const why = row && typeof row.whyText === 'string' && row.whyText ? row.whyText : ''
                return subject + (at ? ' @ ' + at : '') + (why ? ' —— ' + why : '')
              }).join(' ; '))
              : null)
          : null,
        updateAvailable && !updateAwaitingReload
          ? h('div', { className: 'dt-banner dt-banner-actions' },
              h('span', { className: 'dt-banner-label' }, 'Nouvelle version : ' + update.latest + ' (version actuelle : ' + update.current + ')'),
              h('button', { className: 'dt-btn dt-btn-sm dt-btn-outline', type: 'button', onClick: () => openSettings('update') }, 'Voir la mise à jour'))
          : null,
        toastView,
        readFailure,
        snap.loading && !snap.body ? h(Hint, null, 'Chargement…') : null,
        snap.body && tab === 'overview' ? h('div', {
          id: 'sa-main-panel-overview', role: 'tabpanel', ...panelLabel('overview', 'Vue d’ensemble'), className: 'dt-tabpanel',
        },
        scope === 'global' && !hasActiveFilters ? hubColumns : null,
        scope === 'session' ? h(SessionGoalEntry, { sessionId }, goalEditor) : null,
        overview, repoSummary) : null,
        snap.body && tab === 'judge' ? h('div', {
          id: 'sa-main-panel-judge', role: 'tabpanel', ...panelLabel('judge', 'Décisions'), className: 'dt-tabpanel',
        }, judge, timeline) : null,
        snap.body && tab === 'trigger' ? h('div', {
          id: 'sa-main-panel-trigger', role: 'tabpanel', ...panelLabel('trigger', 'Déclencheurs'), className: 'dt-tabpanel',
        }, trigger) : null,
        snap.body && tab === 'settings' ? h('div', {
          id: 'sa-main-panel-settings', role: 'tabpanel', ...panelLabel('settings', 'Réglages'), className: 'dt-tabpanel',
        }, settings) : null,
        // Issue #97 : « modular » = page globale (toutes les rubriques empilées) ;
        // « modular:<rubrique> » = volet de session (sélecteur compact, une rubrique).
        snap.body && modular && (tab === 'modular' || tab.startsWith('modular:')) ? h('div', {
          id: 'sa-main-panel-modular', role: 'tabpanel',
          // Revue à l'aveugle, C2 : en périmètre session SegTabs renvoie null —
          // « sa-main-tab-modular » y est suspendu ; le sélecteur compact porte l'étiquette.
          ...panelLabel('modular', 'Tickets et exécutions'),
          className: 'dt-tabpanel',
        }, h(ModularView, {
          data: modular, actions: modularActions, onAction: props.onModularAction, hasWatchers: watchers.length > 0,
          section: tab.startsWith('modular:') ? tab.slice('modular:'.length) : null,
          // Issue 146 : la recherche du panneau (état partagé avec la barre d'outils) s'applique
          // aux tickets de Salles ; dans le volet de session la vue porte sa propre recherche.
          search, onSearch: setSearch, onClearSearch: () => setSearch(''),
          pane: scope === 'session',
          // Issue 149 : première utilisation → prochaine action applicable.
          onOpenTriggers: openTriggersTab,
          onOpenSession: (props.onOpenSession || hostOpenSession) ? (id) => run(() => (props.onOpenSession || hostOpenSession)(id), 'Session ouverte') : null,
        })) : null,
        glossary && glossary.type === 'watcher-draft' ? h(ConfirmDialog, {
          open: true,
          label: 'Abandonner les modifications non enregistrées',
          title: 'Abandonner les modifications non enregistrées ?',
          confirmLabel: glossary.nextKey ? 'Abandonner et changer' : 'Abandonner et replier',
          message: glossary.nextKey
            ? 'Ce suivi a des modifications non enregistrées. Passer à ' + glossary.watcher.repo + ' les abandonnera. Annulez pour continuer à modifier le brouillon.'
            : 'Ce suivi a des modifications non enregistrées. Replier le panneau les abandonnera. Annulez pour conserver le brouillon ouvert.',
          onClose: dismissWatcherDraft,
          onConfirm: () => {
            watcherDraftConfirmedRef.current = true
            applyWatcherEditor(glossary.watcher, glossary.nextKey)
            return true
          },
        }) : null,
        typeof glossary === 'string' ? h(PanelModal, {
          open: true,
          title: 'Règle suggérée pour ' + String(glossary).replace('rules:', '') + ' (AGENTS.md)',
          onClose: () => setGlossary(false),
        },
          h('p', { className: 'dt-hint' }, 'Une session peut se réveiller sans intervenir. Cette règle lui rappelle de confirmer le traitement, même si elle décide de ne pas agir.'),
          h('pre', { className: 'dt-pre' }, AGENTS_SNIPPET),
          h('div', { className: 'dt-actions' },
            h(Btn, {
              size: 'sm',
              variant: 'primary',
              onClick: () => copyText(AGENTS_SNIPPET, 'Règle copiée. Vous pouvez la coller à la fin de votre fichier AGENTS.md.'),
            }, 'Copier la règle'),
            h(Btn, { size: 'sm', variant: 'ghost', onClick: () => setGlossary(false) }, 'Fermer'))) : null,
        h(PanelModal, { open: glossary === true, title: BRAND + ' · Glossaire', onClose: () => setGlossary(false) },
          h(KeyValues, { rows: [
            ...glossaryRows(),
          ] })))
    }


    function SuperagentGlobalPage(props = {}) {
      return h(SuperagentPage, { ...props, scope: 'global' })
    }

    function SuperagentSessionPage(props = {}) {
      // Issue 153 : le signal natif de visibilité de l'onglet (useTabInfo().tab.visible)
      // est la source de l'état annoncé — le corps le publie par session. L'hôte lie
      // useTabInfo au corps du tab ; un hôte ancien ne le fournit pas : aucun signal
      // n'est alors publié et l'entrée d'en-tête retombe sur l'inventaire.
      const tabInfo = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null
      const nativeVisible = tabInfo && tabInfo.tab && typeof tabInfo.tab.visible === 'boolean'
        ? tabInfo.tab.visible
        : null
      useEffect(() => {
        if (nativeVisible === null) return undefined
        setNativeTabVisibility(props.sessionId, nativeVisible)
        // Démontage (onglet refermé, ou volet démonté) : l'onglet n'est plus visible.
        return () => { setNativeTabVisibility(props.sessionId, false) }
      }, [props.sessionId, nativeVisible])
      // Si DSH réaffecte un volet, les brouillons de l’ancienne session ne doivent pas passer à la suivante.
      return h(SuperagentPage, { ...props, key: props.sessionId, scope: 'session' })
    }

    function SuperagentNavIcon() {
      return h(DeepSeekWhaleMark, { size: 16 })
    }

    function SuperagentHeaderUtility(props = {}) {
      const [error, setError] = useState(null)
      // Issue 153 : état annoncé dérivé du signal natif (par session), repli inventaire.
      const [pressed, setPressed] = useState(() => announcedPanePressed(props.sessionId))
      useEffect(() => {
        if (!canToggleSessionRightTab()) return undefined
        const update = () => setPressed(announcedPanePressed(props.sessionId))
        const unsubscribeSignal = subscribeNativeTabVisibility(update)
        const unsubscribeView = hostSidebarRight.view.subscribe(update)
        update()
        return () => {
          unsubscribeSignal()
          if (typeof unsubscribeView === 'function') unsubscribeView()
        }
      }, [props.sessionId])
      const unavailable = !props.sessionId
        ? 'Identifiant de session indisponible dans cet en-tête'
        : rightTabIssue()
      const toggle = async () => {
        if (unavailable) return
        try {
          const tab = pressed ? visibleSessionRightTab(props.sessionId) : null
          if (tab) await hostSidebarRight.hide(tab.id)
          else await openSessionSuperagentTab()
          setError(null)
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
        }
      }
      const label = 'SuperAgent de cette session'
      const tip = unavailable || label
      const useHostTooltip = Boolean(hostTooltipPrimitive && hostButton)
      const shared = {
        'aria-label': label, 'aria-pressed': pressed,
        title: useHostTooltip ? undefined : tip,
        disabled: Boolean(unavailable), onClick: toggle,
      }
      const button = hostButton
        ? h(hostButton, { type: 'button', variant: 'ghost', size: 'sm', icon: h(SuperagentNavIcon), className: 'dt-header-entry dt-header-entry-host', ...shared })
        : h('button', { type: 'button', className: 'dt-header-entry', ...shared }, h(SuperagentNavIcon))
      return h(React.Fragment, null,
        useHostTooltip ? h(hostTooltipPrimitive, { label: tip, side: 'bottom', openOnClick: true }, button) : button,
        error ? h('span', { className: 'dt-error', role: 'alert' }, 'Impossible d’ouvrir le volet droit : ' + error) : null)
    }

    function SuperagentRightTabTitle() {
      return h(React.Fragment, null, h(SuperagentNavIcon), h('span', null, tabNameLabel()))
    }

    let hostOpenSession = null
    return {
      inject: ['slots'],
      apply(ctx) {
        hostLayout = optionalHostService(ctx, 'layout')
        hostSidebarRight = optionalHostService(ctx, 'sidebarRight')
        hostSidebarRightTabs = optionalHostService(ctx, 'sidebarRightTabs')
        hostSessions = optionalHostService(ctx, 'sessions')
        try { noteOnce('client-version', CLIENT_VERSION) } catch {}
        try { note('apply', 'start') } catch {}
        try { ensurePortedCss() } catch {}

        tabNameOverride = readTabNameOverride()
        const mountBrandEntry = (mount, failureKey, onFailure) => {
          let dispose = null
          const fail = (error) => {
            const message = String((error && error.message) || error)
            note(failureKey, message)
            if (typeof onFailure === 'function') {
              try { onFailure(message) } catch {}
            }
          }
          const unmount = () => {
            if (!dispose) return
            const current = dispose
            dispose = null
            try { current() } catch {}
          }
          const remount = () => {
            unmount()
            dispose = mount()
          }
          try {
            remount()
            const stopWatching = subscribeTabName(() => {
              try { remount() } catch (error) {
                fail(error)
              }
            })
            const cleanup = () => { stopWatching(); unmount() }
            cleanup.remount = remount
            return cleanup
          } catch (error) {
            fail(error)
            unmount()
            return undefined
          }
        }
        const openSession = async (id) => {
          const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
          const uiWorkspace = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : ctx.uiWorkspace
          if (!sessions || !uiWorkspace || !sessions.list) throw new Error('La navigation entre les sessions est indisponible.')
          if (sessions.list.getSnapshot().phase !== 'ready' || !sessions.list.getSnapshot().byId[id]) await sessions.refresh()
          const catalog = sessions.list.getSnapshot()
          if (catalog.phase !== 'ready') throw new Error('La liste des sessions est en cours de chargement.')
          if (!catalog.byId[id]) throw new Error('Session absente de la liste · ' + id)
          uiWorkspace.openSession(id)
        }
        hostOpenSession = openSession

        let globalEntriesCleanup = null
        let globalEntriesHost = null
        const unmountGlobalEntries = () => {
          if (globalEntriesCleanup) {
            try { globalEntriesCleanup() } catch {}
          }
          globalEntriesCleanup = null
          globalEntriesHost = null
        }
        const mountGlobalEntries = () => {
          if (!hostLayout || typeof hostLayout.selectPanel !== 'function') {
            noteOnce('layout-unavailable', 'L’entrée globale requiert le service layout.selectPanel.')
            return
          }
          if (globalEntriesCleanup && globalEntriesHost === hostLayout) return
          unmountGlobalEntries()
          const disposers = []
          try {
            const disposePanel = ctx.slots.inject('main', () => ctx.slots.register({
              name: 'main', key: GLOBAL_PANEL_ID,
            }, SuperagentGlobalPage))
            if (typeof disposePanel === 'function') disposers.push(disposePanel)
          } catch (error) {
            note('global-panel-fail', String((error && error.message) || error))
          }
          const sidebarCleanup = mountBrandEntry(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist', id: GLOBAL_PANEL_ID, order: 20,
            label: () => tabNameLabel(),
          }, SuperagentNavIcon)), 'global-sidebar-fail')
          if (sidebarCleanup) disposers.push(sidebarCleanup)
          if (!disposers.length) return
          globalEntriesCleanup = () => {
            for (const dispose of disposers.reverse()) {
              try { dispose() } catch {}
            }
          }
          globalEntriesHost = hostLayout
        }
        ctx.effect(() => {
          mountGlobalEntries()
          return unmountGlobalEntries
        })

        const canRegisterRightTab = () => Boolean(hostSidebarRightTabs
          && typeof hostSidebarRightTabs.register === 'function')
        let rightDefinitionCleanup = null
        let rightDefinitionHost = null
        let rightPaneCleanup = null
        let rightPaneHost = null
        const unmountRightDefinition = () => {
          if (rightDefinitionCleanup) {
            try { rightDefinitionCleanup() } catch {}
          }
          rightDefinitionCleanup = null
          rightDefinitionHost = null
        }
        const mountRightDefinition = () => {
          if (!canRegisterRightTab()) {
            noteOnce('sidebar-right-tabs-unavailable', 'Le service sidebarRightTabs.register est indisponible. Le motif figure dans l’en-tête de session.')
            return
          }
          if (rightDefinitionCleanup && rightDefinitionHost === hostSidebarRightTabs && rightTabOwnedByUs()) return
          unmountRightDefinition()
          const cleanup = mountBrandEntry(() => {
            const dispose = hostSidebarRightTabs.register({
              id: RIGHT_TAB_ID,
              kind: RIGHT_TAB_KIND,
              priority: 'builtin',
              title: () => tabNameLabel(),
              guide: [{
                id: 'session-superagent',
                order: 20,
                title: () => tabNameLabel(),
                description: () => 'Consulter les suivis, tickets, exécutions, envois et brouillons de la session du projet',
                icon: SuperagentNavIcon,
              }],
            })
            rightRegistrationError = null
            return dispose
          }, 'right-definition-fail', (message) => { rightRegistrationError = message })
          if (!cleanup) return
          rightDefinitionCleanup = cleanup
          rightDefinitionHost = hostSidebarRightTabs
        }
        const unmountRightPane = () => {
          if (rightPaneCleanup) {
            try { rightPaneCleanup() } catch {}
          }
          rightPaneCleanup = null
          rightPaneHost = null
        }
        const mountRightPane = () => {
          if (!canRegisterRightTab()) return
          if (rightPaneCleanup && rightPaneHost === hostSidebarRightTabs) return
          unmountRightPane()
          const disposers = []
          try {
            const disposeBody = ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
              name: 'sidebar.right.pane.tab', key: RIGHT_TAB_ID,
            }, SuperagentSessionPage))
            if (typeof disposeBody === 'function') disposers.push(disposeBody)
          } catch (error) {
            note('right-tab-fail', String((error && error.message) || error))
          }
          const titleCleanup = mountBrandEntry(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab.title', key: RIGHT_TAB_ID,
          }, SuperagentRightTabTitle)), 'right-title-fail')
          if (titleCleanup) disposers.push(titleCleanup)
          if (!disposers.length) return
          rightPaneCleanup = () => {
            for (const dispose of disposers.reverse()) {
              try { dispose() } catch {}
            }
          }
          rightPaneHost = hostSidebarRightTabs
        }
        ctx.effect(() => {
          mountRightDefinition()
          mountRightPane()
          return () => {
            unmountRightDefinition()
            unmountRightPane()
          }
        })
        let headerRemount = null
        let headerCleanup = null
        const mountHeaderEntry = () => {
          if (headerCleanup) return
          if (!hostLayout && !hostSidebarRight && !hostSidebarRightTabs) return
          try {
            const cleanup = mountBrandEntry(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
              name: 'conversation.session.header.utilities', id: HEADER_UTILITY_ID, order: -6,
            }, SuperagentHeaderUtility)), 'header-utility-fail')
            if (!cleanup) return
            headerCleanup = cleanup
            if (typeof cleanup.remount === 'function') headerRemount = cleanup.remount
          } catch (error) {
            note('header-utility-fail', String((error && error.message) || error))
          }
        }
        ctx.effect(() => {
          mountHeaderEntry()
          return () => {
            if (headerCleanup) {
              try { headerCleanup() } catch {}
              headerCleanup = null
              headerRemount = null
            }
          }
        })

        const refreshHostServices = (scoped) => {
          const host = scoped && typeof scoped.get === 'function' ? scoped : ctx
          const nextRight = optionalHostService(host, 'sidebarRight')
          const nextTabs = optionalHostService(host, 'sidebarRightTabs')
          const nextSessions = optionalHostService(host, 'sessions')
          const nextLayout = optionalHostService(host, 'layout')
          const changed = nextRight !== hostSidebarRight || nextTabs !== hostSidebarRightTabs
            || nextSessions !== hostSessions || nextLayout !== hostLayout
          hostSidebarRight = nextRight
          hostSidebarRightTabs = nextTabs
          hostSessions = nextSessions
          if (nextLayout) hostLayout = nextLayout
          return changed
        }
        const onHostServicesReady = (scoped) => {
          const changed = refreshHostServices(scoped)
          mountRightDefinition()
          mountRightPane()
          mountGlobalEntries()
          if (changed) note('host-services-ready', 'Navigation disponible. Enregistrement du volet de session et de son bouton.')
          if (headerCleanup) {
            if (headerRemount) {
              try { headerRemount() } catch {}
            }
          } else {
            mountHeaderEntry()
          }
        }
        if (typeof ctx.inject === 'function') {
          for (const deps of [['sidebarRightTabs'], ['sidebarRight'], ['layout']]) {
            try {
              ctx.inject(deps, onHostServicesReady)
            } catch (error) {
              note('host-services-inject-fail', String((error && error.message) || error))
            }
          }
        }

        ctx.effect(() => {
          const onStorage = (event) => {
            if (!event) return
            const cleared = event.key === null || event.key === undefined
            if (!cleared && event.key !== TAB_NAME_STORAGE_KEY) return
            const before = tabNameLabel()
            tabNameOverride = (cleared || event.newValue === null || event.newValue === undefined)
              ? null
              : readTabNameOverride()
            if (tabNameLabel() === before) return
            try { notifyTabName(before) } catch {}
          }
          try {
            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
              window.addEventListener('storage', onStorage)
            }
          } catch {}
          return () => {
            try {
              if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                window.removeEventListener('storage', onStorage)
              }
            } catch {}
          }
        })

        // ② L’anneau global occupe la même ligne de la barre de saisie que le SuperAgent
        //    de session. Un clic affiche la liste détaillée des agents.
        ctx.effect(() => {
          try {
            return ctx.slots.inject('conversation.composer.dock', () => {
              const dispose = ctx.slots.register({
                name: 'conversation.composer.dock',
                id: 'session-superagent-orbit',
                order: -10,

              }, StatusOrbit)
              note('orbit-registered', 'ok')
              return dispose
            })
          } catch (error) {
            note('orbit-fail', String((error && error.message) || error))
            return undefined
          }
        })

        note('apply', 'done')
      },
    }
  },
})
