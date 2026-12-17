// L84e. Adaptation du menu de StatusOrbit aux composants DSH.
// DSH fournit l’ancrage et le clic extérieur, react-dom fournit createPortal.
// Le parent gère les veilles, les requêtes et la fenêtre de confirmation.

const DEFAULT_ORBIT_Z_INDEX = 1100
// La confirmation ferme Orbit via le parent. Associer le motif à la référence du déclencheur.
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
  // Le gestionnaire useDismissOnOutsidePointer de DSH appelle close(false).
  if (detail === false) return { reason: 'outside-pointer' }
  if (typeof detail === 'string') return { reason: detail }
  if (detail && typeof detail === 'object' && typeof detail.reason === 'string') return detail
  return { reason: 'dismiss' }
}

// DSH 0.3 place MenuSurface dans un portail. useAnchoredMaxHeight contraint la hauteur,
// mais le placement au-dessus du bouton incombe désormais à l’appelant.
function anchorOrbit(primitives, React) {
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

/**
 * Assemble le menu avec React et @deepseek-ai/dsh-client-ui-primitives fournis par DSH.
 *
 * Le fournisseur doit ajouter createPortal à partir de react-dom.
 * En cas de primitive manquante, le fournisseur décide de la solution de repli.
 */
export function createOrbitPopover({ React, primitives } = {}) {
  if (!React || typeof React.createElement !== 'function') {
    throw new TypeError('createOrbitPopover requiert React.createElement')
  }
  for (const hook of ['useRef', 'useCallback', 'useEffect']) {
    if (typeof React[hook] !== 'function') {
      throw new TypeError(`createOrbitPopover requiert React.${hook}`)
    }
  }
  if (typeof React.createPortal !== 'function') {
    throw new TypeError('createOrbitPopover requiert React.createPortal fourni par react-dom')
  }
  if (!primitives || (typeof primitives !== 'object' && typeof primitives !== 'function')) {
    throw new TypeError('createOrbitPopover requiert les composants DSH')
  }

  primitives = anchorOrbit(primitives, React)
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
  const h = React.createElement
  const createPortal = React.createPortal

  /**
   * Le parent fixe la largeur du menu selon le contenu (252 ou 368 px).
   * Le côté et l’alignement restent ceux que DSH prend en charge.
   */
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
    const internalPanelRef = React.useRef(null)
    const panelRef = suppliedPanelRef || internalPanelRef
    const returnFocusRef = orbitRef || anchorRef
    const onCloseRef = React.useRef(onClose)
    onCloseRef.current = onClose
    const didFocusRef = React.useRef(false)
    const closeReasonRef = React.useRef(null)

    // Conserver close entre deux interrogations pour ne pas recréer les effets du menu.
    const close = React.useCallback((detail) => {
      const reason = closeReason(detail)
      closeReasonRef.current = reason.reason
      const callback = onCloseRef.current
      if (typeof callback === 'function') callback(reason)
    }, [])

    // Appeler les hooks dans le même ordre, y compris si le menu est fermé.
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

    // Après montage dans le portail, donner le focus au menu sans l’y confiner.
    React.useEffect(() => {
      if (!open) {
        didFocusRef.current = false
        closeReasonRef.current = null
        orbitCloseReasons.delete(returnFocusRef)
        return undefined
      }
      // Attendre le premier placement visible pour effectuer une seule tentative de focus.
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
        // Seul Échap restitue le focus à l’anneau. Un clic extérieur ou la confirmation le conserve.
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
    // DSH borne les coordonnées. Réduire aussi la largeur lorsque le menu dépasse la fenêtre.
    const viewportWidth = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : width + 16
    const effectiveWidth = Math.min(width, Math.max(1, viewportWidth - 16))

    const surface = h(MenuSurface, {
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
        // Masquer le menu avant la première mesure pour éviter un bref affichage en haut à gauche.
        visibility: position ? 'visible' : 'hidden',
      },
    }, children)
    return createPortal(surface, portalTarget)
  }

  /**
   * Politique de confirmation de la suppression. Le parent gère la fenêtre, la veille et la requête.
   * Fermer Orbit avant d’appeler onRequestConfirm pour ouvrir la confirmation.
   */
  function useOrbitConfirm({ orbitRef, onCloseOrbit, onRequestConfirm } = {}) {
    const orbitRefRef = React.useRef(orbitRef)
    const onCloseOrbitRef = React.useRef(onCloseOrbit)
    const onRequestConfirmRef = React.useRef(onRequestConfirm)
    const restoreFocusRef = React.useRef(null)
    orbitRefRef.current = orbitRef
    onCloseOrbitRef.current = onCloseOrbit
    onRequestConfirmRef.current = onRequestConfirm

    const requestConfirm = React.useCallback((detail = {}) => {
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

    const onConfirmClose = React.useCallback(() => {
      if (restoreFocusRef.current !== 'orbit') return false
      restoreFocusRef.current = null
      const ref = orbitRefRef.current
      // Restituer le focus à l’anneau et non au bouton de suppression démonté.
      return focusIfConnected(ref && ref.current)
    }, [])

    return {
      onRequestConfirm: requestConfirm,
      onConfirmClose,
      restoreFocus: restoreFocusRef.current,
    }
  }

  return { OrbitPopover, useOrbitConfirm }
}
