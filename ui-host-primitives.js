// L84d. Adaptation des primitives DSH pour le panneau SuperAgent.
// L’hôte conserve la gestion du focus, des portails, du placement et de la durée d’affichage.

const TOOLTIP_ICONS = Object.freeze({
  question: 'IconQuestionOutlineMedium',
  info: 'IconInfoOutlineMedium',
  warn: 'IconWarningOutlineMedium',
  warning: 'IconWarningOutlineMedium',
  alert: 'IconWarningOutlineMedium',
})

/** Le rappel de l’ancienne notification ne doit pas effacer une notification plus récente. */
export function dismissToast(current, id) {
  return current && current.id === id ? null : current
}

/**
 * Réutilise React et @deepseek-ai/dsh-client-ui-primitives fournis par DSH.
 * Le fournisseur de modules de l’hôte résout les dépendances lors de l’appel.
 */
export function createHostUi({ React, primitives } = {}) {
  if (!React || typeof React.createElement !== 'function' || typeof React.cloneElement !== 'function' || typeof React.isValidElement !== 'function') {
    throw new TypeError('createHostUi requiert React.createElement, React.cloneElement et React.isValidElement')
  }
  if (!primitives || (typeof primitives !== 'object' && typeof primitives !== 'function')) {
    throw new TypeError('createHostUi requiert les composants DSH')
  }

  const h = React.createElement
  const primitive = (name) => {
    const value = primitives[name]
    if (!value) {
      throw new Error(`Le composant DSH ${name} requis par la fenêtre est indisponible`)
    }
    return value
  }

  function Modal({ open, title, description, footer, onClose, className, children } = {}) {
    if (!open) return null
    return h(primitive('Modal'), {
      open,
      title,
      description,
      footer,
      onClose,
      className,
      closeLabel: 'Fermer',
    }, children)
  }

  function Toast({ item, onDone } = {}) {
    if (item === null || item === undefined) return null
    return h(primitive('Toast'), {
      key: item.id,
      text: item.text,
      tone: item.tone,
      holdMs: 3000,
      // DSH fournit la coche de succès. Une erreur nécessite une icône d’alerte explicite.
      icon: item.tone === 'error' ? h(primitive('IconWarningOutlineMedium'))
        : item.tone === 'info' && primitives.IconInfoOutlineRegular
          ? h(primitives.IconInfoOutlineRegular, { className: 'sa-toast-symbol' }) : undefined,
      // Le rappel DSH ne reçoit aucun argument. L’identifiant désigne la notification terminée.
      onDone: () => onDone(item.id),
    })
  }

  const defaultTooltipIcon = (icon) => {
    if (React.isValidElement(icon)) return icon
    // Comme InfoTip, utiliser le point d’interrogation officiel pour toute icône inconnue.
    const exportName = TOOLTIP_ICONS[icon] || TOOLTIP_ICONS.question
    return h(primitive(exportName))
  }

  function Tooltip({ text, icon = 'question', warn = false, below = false, children } = {}) {
    const HostTooltip = primitive('Tooltip')
    if (typeof React.cloneElement !== 'function') {
      throw new TypeError('L’infobulle requiert React.cloneElement pour gérer le focus du bouton')
    }
    const [remountKey, setRemountKey] = React.useState(0)
    const [scrollFocusSuppressed, setScrollFocusSuppressed] = React.useState(false)
    const triggerNodeRef = React.useRef(null)
    const restoreFocusRef = React.useRef(false)
    React.useEffect(() => {
      if (typeof window === 'undefined') return undefined
      const target = window
      const closeOnScroll = () => {
        const triggerNode = triggerNodeRef.current
        const activeElement = typeof document === 'undefined' ? null : document.activeElement
        // Avant le démontage, vérifier si le déclencheur ou un descendant possède le focus.
        restoreFocusRef.current = Boolean(triggerNode && activeElement && (
          activeElement === triggerNode
          || (typeof triggerNode.contains === 'function' && triggerNode.contains(activeElement))
        ))
        setRemountKey((current) => current + 1)
        setScrollFocusSuppressed(restoreFocusRef.current)
      }
      // Observer en capture les conteneurs imbriqués. Tooltip ne signale pas leur défilement.
      target.addEventListener('scroll', closeOnScroll, true)
      return () => target.removeEventListener('scroll', closeOnScroll, true)
    }, [])
    // Sans enfant personnalisé, conserver le bouton dt-info de InfoTip.
    const trigger = children === undefined
      ? h('button', {
          type: 'button',
          className: ['dt-info', warn && 'dt-info-warn'].filter(Boolean).join(' '),
          'aria-label': text,
        }, defaultTooltipIcon(icon))
      : children
    if (!React.isValidElement(trigger)) {
      throw new TypeError('Le déclencheur de l’infobulle doit être un seul élément React')
    }
    // React 19 : le ref est une prop ordinaire — lire element.ref n'est plus la source fiable
    // (avertissement en dev). React 18 : le ref vit sur element.ref, pas dans props.
    const originalRef = trigger.props && trigger.props.ref !== undefined ? trigger.props.ref : trigger.ref
    const setTriggerRef = React.useCallback((node) => {
      triggerNodeRef.current = node
      if (typeof originalRef === 'function') originalRef(node)
      else if (originalRef && typeof originalRef === 'object') originalRef.current = node
    }, [originalRef])
    React.useEffect(() => {
      if (!restoreFocusRef.current) return undefined
      // Consommer ce marqueur une seule fois, même si la référence manque, pour préserver le focus.
      restoreFocusRef.current = false
      const triggerNode = triggerNodeRef.current
      try {
        if (triggerNode && typeof triggerNode.focus === 'function'
          && (!('isConnected' in triggerNode) || triggerNode.isConnected)) {
          // Pendant la restitution du focus, disabled empêche Tooltip de se rouvrir.
          // preventScroll évite de relancer le défilement et donc le montage.
          triggerNode.focus({ preventScroll: true })
        }
      } finally {
        // Réactiver le survol, le focus et le clic sans remplacer le déclencheur.
        setScrollFocusSuppressed(false)
      }
      return undefined
    }, [remountKey])
    // DSH combine également les références et les gestionnaires. Conserver les propriétés d’origine.
    return h(HostTooltip, {
      key: remountKey,
      label: text,
      side: below ? 'bottom' : 'top',
      portal: true,
      openOnClick: true,
      disabled: scrollFocusSuppressed,
      gap: 8,
    }, React.cloneElement(trigger, { ref: setTriggerRef }))
  }

  // Toast pilote le délai et appelle dismiss à la fin de la notification courante.
  function createToastState() {
    const [item, setItem] = React.useState(null)
    const sequence = React.useRef(0)
    const notify = React.useCallback((text, tone = 'info') => {
      sequence.current += 1
      const id = sequence.current
      setItem({ id, text, tone })
      return id
    }, [])
    const dismiss = React.useCallback((id) => {
      setItem((current) => dismissToast(current, id))
    }, [])
    return { item, notify, dismiss }
  }

  return { Modal, Toast, Tooltip, createToastState, dismissToast }
}
