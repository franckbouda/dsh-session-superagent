/**
 * dsh-session-superagent — browser half.
 *
 * Registers the global workspace into `main` / `sidebar.panellist`, and the
 * current-session workspace into the official right-sidebar slots. It reads
 * the read-only host route the server half registers; no credential ever
 * crosses this boundary.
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
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    // 服务端只传状态名；人话统一在客户端翻译，弹层与主面板共用。
    // The host sends the selected language on /state. Only plugin-owned literals
    // are translated here. Repository names, labels, drafts and comments pass through.
    //
    // Issue #52 — priorité de la locale du panneau (documentée) :
    //   1. locale explicite de la config plugin (« fr ») ;
    //   2. locale hôte/navigateur (navigator.language, au chargement du module) ;
    //   3. repli « zh ».
    // Le « zh » serveur est ambigu : le défaut du schéma Config est indissociable
    // d'une config absente une fois cordis/schemastery appliqués, donc il ne
    // rétrograde jamais un navigateur français — seule une préférence « fr »
    // explicite écrase la locale navigateur.
    let panelLocale = 'zh'
    // Issue #52 — le tag de locale résolu (fr, fr-FR, fr-CA…) nourrit Intl.DateTimeFormat
    // et Intl.PluralRules ; le panelLocale binaire ('fr'/'zh') continue de piloter uiText.
    let panelLocaleTag = 'zh'
    if (typeof navigator !== 'undefined') selectPanelLocale(navigator.language)
    function selectPanelLocale(value) {
      if (typeof value !== 'string') return
      const tag = value.trim().replaceAll('_', '-')
      if (/^fr(?:$|-)/i.test(tag)) {
        panelLocale = 'fr'
        panelLocaleTag = tag
      } else {
        panelLocale = 'zh'
        panelLocaleTag = 'zh'
      }
    }
    function applyServerPanelLocale(value) {
      if (typeof value !== 'string') return
      if (!/^fr(?:[-_]|$)/i.test(value.trim())) return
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
    function displayedError(value) {
      return value && ((panelLocale === 'fr' && value.displayError) || value.error)
    }
    const EVENT_LABEL_FR = Object.freeze({
      acked: 'Traité', admission: 'Admission', 'cap-session': 'Limite de session', 'cap-watcher': 'Limite de suivi',
      defer: 'Report', error: 'Erreur', observe: 'Observation', other: 'Autre', partial: 'Résultat partiel',
      ratelimit: 'Limite de requêtes', timeout: 'Délai dépassé', unchanged: 'Aucun changement',
      wake: 'Réveil', 'wake-deferred': 'Réveil reporté', 'wake-failed': 'Échec du réveil',
    })
    function uiText(chinese, french) {
      return panelLocale === 'fr' ? french : chinese
    }
    function localizedDefinition(build) {
      const byLocale = new Map()
      return () => {
        if (!byLocale.has(panelLocale)) byLocale.set(panelLocale, build())
        return byLocale.get(panelLocale)
      }
    }

    const POLL_STALE_TEXT = localizedDefinition(() => ({ 'boot-miss': uiText('重启后没跑起来', 'Le suivi n’a pas repris après le redémarrage'), stalled: uiText('轮询停了', 'Les vérifications périodiques se sont arrêtées') }))

    // Issue #35：本地回退 Modal 的 portal 通道。composer dock 的祖先可能带 transform / contain，
    // 那会让 position:fixed 以该祖先为包含块并被 overflow 裁掉 —— 确认层 footer 既看不见也点不到。
    // 宿主 react-dom 走 factory require；拿不到时保持内联渲染，不另造第三套 Modal。
    let localCreatePortal = null
    try {
      const reactDom = require('react-dom')
      if (reactDom && typeof reactDom.createPortal === 'function') localCreatePortal = reactDom.createPortal
    } catch {
      localCreatePortal = null
    }

    // client.js 是 UMD：宿主原语只能走 factory 注入的 require，不能 import 相对 ESM 适配模块。
    // 这里的参数与 ui-host-primitives.js 的 createHostUi 保持一致，仅接入本面板需要的 Modal/Toast/Tooltip。
    function dismissToast(current, id) {
      return current && current.id === id ? null : current
    }

    function createHostUi({ React: HostReact, primitives, localize = (source) => source } = {}) {
      if (!HostReact || typeof HostReact.createElement !== 'function' || typeof HostReact.isValidElement !== 'function') {
        throw new TypeError(localize('createHostUi 需要宿主 React.createElement 与 React.isValidElement', 'createHostUi requiert React.createElement et React.isValidElement'))
      }
      if (!primitives || (typeof primitives !== 'object' && typeof primitives !== 'function')) {
        throw new TypeError(localize('createHostUi 需要 DSH primitives', 'createHostUi requiert les composants DSH'))
      }
      const hostH = HostReact.createElement
      const primitive = (name) => {
        const value = primitives[name]
        if (!value) throw new Error('DSH primitives.' + name + localize(' 不可用', ' est indisponible'))
        return value
      }
      const HostModal = ({ open, title, description, footer, onClose, className, children } = {}) => {
        if (!open) return null
        return hostH(primitive('Modal'), {
          open, title, description, footer, onClose, className, closeLabel: localize('关闭', 'Fermer'),
        }, children)
      }
      const HostToast = ({ item, onDone } = {}) => {
        if (item === null || item === undefined) return null
        return hostH(primitive('Toast'), {
          key: item.id,
          text: item.text,
          tone: item.tone,
          holdMs: 3000,
          // success 使用宿主内建勾；error 必须显式使用官方 warning icon。
          icon: item.tone === 'error' ? hostH(primitive('IconWarningOutlineMedium')) : undefined,
          // 宿主 onDone 不带参数；由 dismiss 按 id 防止旧回调清除新通知。
          onDone: () => onDone(item.id),
        })
      }
      // DSH 只给 trigger 合并 aria-describedby，不维护 aria-expanded。
      // forwardRef 把宿主 ref/事件原样落到原 button；expanded 仅映射 DSH 已管理的 describedby，不另管 open。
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
      const HostTooltip = ({ text, icon = 'question', warn = false } = {}) => {
        const TooltipPrimitive = primitive('Tooltip')
        if (!TooltipTrigger) throw new Error(localize('DSH Tooltip 需要宿主 React.forwardRef', 'L’infobulle DSH requiert React.forwardRef'))
        const [remountKey, setRemountKey] = HostReact.useState(0)
        const [scrollFocusSuppressed, setScrollFocusSuppressed] = HostReact.useState(false)
        const triggerNodeRef = HostReact.useRef(null)
        const restoreFocusRef = HostReact.useRef(false)
        HostReact.useEffect(() => {
          if (typeof window === 'undefined') return undefined
          const closeOnScroll = () => {
            const triggerNode = triggerNodeRef.current
            const activeElement = typeof document === 'undefined' ? null : document.activeElement
            // 滚动卸载前记录：只有焦点原本位于 trigger 或其内部才允许恢复。
            restoreFocusRef.current = Boolean(triggerNode && activeElement && (
              activeElement === triggerNode
              || (typeof triggerNode.contains === 'function' && triggerNode.contains(activeElement))
            ))
            setRemountKey((current) => current + 1)
            setScrollFocusSuppressed(restoreFocusRef.current)
          }
          // Tooltip 没有受控 open API；capture 覆盖主面板及任意嵌套滚动容器。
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
              // disabled 只覆盖这次同步回焦，避免 focus 让新 Tooltip 立即重开。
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
          side: 'top',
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

    // 以下来源：ui-orbit-popover.js（L84e）的同一薄适配，因 client.js 是 UMD 而在 factory 内镜像。
    // createOrbitPopover({React, primitives}) 的参数、OrbitPopover/useOrbitConfirm 调用面与来源模块一致；
    // React.createPortal 由调用方用宿主 require('react-dom').createPortal 注入，不伪造 primitives.createPortal。
    const DEFAULT_ORBIT_Z_INDEX = 1100
    // confirm 由父组件的 useOrbitConfirm 直接关闭 orbit，不经过 OrbitPopover.close；按 ref 关联原因，避免新增公开参数。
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

    // 单独抽出确认 hook 只为让 StatusOrbit 在 fallback 也无条件执行同样数量的 hooks；
    // 弹层创建仍严格要求完整 DSH 能力，缺少能力不会创建替代 Popover。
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

    function createOrbitPopover({ React: HostReact, primitives, localize = (source) => source } = {}) {
      if (!HostReact || typeof HostReact.createElement !== 'function') {
        throw new TypeError(localize('createOrbitPopover 需要宿主 React.createElement', 'createOrbitPopover requiert React.createElement'))
      }
      for (const hook of ['useRef', 'useCallback', 'useEffect']) {
        if (typeof HostReact[hook] !== 'function') {
          throw new TypeError(localize(`createOrbitPopover 需要宿主 React.${hook}`, `createOrbitPopover requiert React.${hook}`))
        }
      }
      if (typeof HostReact.createPortal !== 'function') {
        throw new TypeError(localize('createOrbitPopover 需要宿主 React.createPortal（从 react-dom 注入）', 'createOrbitPopover requiert React.createPortal fourni par react-dom'))
      }
      if (!primitives || (typeof primitives !== 'object' && typeof primitives !== 'function')) {
        throw new TypeError(localize('createOrbitPopover 需要 DSH primitives', 'createOrbitPopover requiert les composants DSH'))
      }

      const primitive = (name, kind) => {
        const value = primitives[name]
        if (kind === 'function' ? typeof value !== 'function' : !value) {
          throw new Error(localize(`DSH primitives.${name} 不可用；OrbitPopover 不会创建替代弹层`, `Le composant DSH ${name} requis par le menu Orbit est indisponible`))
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

        // 与来源适配器一致：宿主 hooks 和本地 effect 都在 open 分支前无条件调用。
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
          // 首帧 position=null 时 surface 是 hidden，focus() 会被浏览器拒绝；等可见后只尝试一次。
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
          throw new TypeError(localize('OrbitPopover 需要调用方传入 anchorRef', 'OrbitPopover requiert une référence anchorRef'))
        }
        if (!Number.isFinite(width) || width <= 0) {
          throw new TypeError(localize('OrbitPopover 需要调用方传入正数 width；适配器不推导业务宽度', 'OrbitPopover requiert une largeur positive'))
        }
        if (!portalTarget) {
          throw new Error(localize('OrbitPopover portal target 不可用；不会退化为非 portal surface', 'Le portail du menu Orbit est indisponible'))
        }
        // 与独立适配器一致：先缩到视口内，再交给 DSH 计算坐标。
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
            width: effectiveWidth,
            zIndex,
            visibility: position ? 'visible' : 'hidden',
          },
        }, children)
        return createPortal(surface, portalTarget)
      }

      return { OrbitPopover, useOrbitConfirm: createOrbitConfirm({ React: HostReact }) }
    }

    // 老宿主没有这个映射时 require 会抛错；可选探测失败必须完整保留本地实现。
    let hostUi = null
    let hostButton = null
    let hostInput = null
    let hostSwitch = null
    let hostSegmentedTabs = null
    let hostTag = null
    let hostStateDot = null
    let hostPill = null
    let hostCollapsibleRow = null
    let hostTooltip = null
    let hostTooltipPrimitive = null
    let hostOrbit = null
    let hostOrbitRow = null
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      // Button 独立探测：老宿主缺 Modal/Toast 时仍可复用官方按钮；缺 Button 时所有 variant 完整回退旧 Btn。
      hostButton = primitives.Button || null
      // Input 同样独立探测：缺导出只回退共享输入框，不影响 Button/Tabs 等其它原语。
      hostInput = primitives.Input || null
      // Switch 同样独立探测：缺导出只回退共享 Toggle，不影响其它原语。
      hostSwitch = primitives.Switch || null
      // SegmentedTabs est également sondé indépendamment : sans export, le SegTabs local ci-dessous est conservé intégralement, sans affecter les autres primitives.
      hostSegmentedTabs = primitives.SegmentedTabs || null
      // issue 157 : SegmentedControl n'est volontairement PAS délégué à l'hôte — son
      // composant expose des onglets avec aria-controls vers un panneau absent ; un choix
      // unique de formulaire doit employer la sémantique radio locale (voir SegmentedControl).
      // Tag et StateDot sont sondés indépendamment : l’absence d’export de l’un ne déclenche que son propre repli, sans affecter l’autre ni les autres primitives.
      hostTag = primitives.Tag || null
      hostStateDot = primitives.StateDot || null
      // Pill 同样独立探测：缺导出时完整保留下方本地胶囊，不影响其它原语。
      hostPill = primitives.Pill || null
      // 仅供 CollapsibleList：WatcherForm 高级区需要 bodyId/aria-controls，必须继续走本地 DisclosureRow。
      hostCollapsibleRow = primitives.DisclosureRow || null
      // 头部入口直接复用官方 Tooltip 包装 Button；InfoTip 适配器只服务它自己的问号 trigger。
      hostTooltipPrimitive = primitives.Tooltip || null
      if (primitives && primitives.Modal && primitives.Toast && primitives.IconWarningOutlineMedium) {
        hostUi = createHostUi({ React, primitives, localize: uiText })
        // Tooltip 独立探测：缺少它只回退 InfoTip，不把已接入的 Modal/Toast 一起降级。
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

    // Orbit 独立探测：容器用官方 MenuSurface，watcher 行用官方 DisclosureRow。
    // 没有通用 Popover/Card/List 导出；DockLayout/FloatLayer 是带分栏/拖拽动作的标签坞，不冒充本弹层。
    // 缺任一实际用到的能力（含 react-dom.createPortal）都完整保留旧 StatusOrbit，不做半套原生结构。
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      if (primitives && primitives.MenuSurface && primitives.DisclosureRow
        && typeof primitives.useAnchoredPosition === 'function'
        && typeof primitives.useDismissOnOutsidePointer === 'function') {
        const reactDom = require('react-dom')
        if (reactDom && typeof reactDom.createPortal === 'function') {
          hostOrbit = createOrbitPopover({ React: { ...React, createPortal: reactDom.createPortal }, primitives, localize: uiText })
          hostOrbitRow = primitives.DisclosureRow
        }
      }
    } catch {
      hostOrbit = null
      hostOrbitRow = null
    }

    // 客户端版本探针：每次模块加载写一次，用来确认浏览器里跑的是哪一版
    const CLIENT_VERSION = '0.0.29'

    // 会话级导航使用官方 root/session slot。服务是可选的：老宿主没有它们时，
    // 全局页仍可用，头部入口明确禁用，Dock 保留旧操作列表；不能用猜来的路由代替真实服务。
    const GLOBAL_PANEL_ID = 'session-superagent'
    const RIGHT_TAB_ID = 'dsh-session-superagent/session'
    const RIGHT_TAB_KIND = 'sessionSuperagent'
    const RIGHT_TAB_UNAVAILABLE = localizedDefinition(() => (uiText('宿主 sidebarRight.openTab 服务不存在', 'Impossible d’ouvrir l’onglet : le service sidebarRight.openTab n’est pas disponible')))
    const RIGHT_TAB_DEFINITION_UNAVAILABLE = localizedDefinition(() => (uiText('宿主 sidebarRightTabs.register 服务不存在', 'Impossible d’ajouter l’onglet : le service sidebarRightTabs.register n’est pas disponible')))
    const RIGHT_TAB_DEFINITION_PENDING = localizedDefinition(() => (uiText('宿主 sidebarRightTabs 尚未注册本页签', 'L’hôte n’a pas encore enregistré cet onglet dans sidebarRightTabs')))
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
      // 右栏 session slot 自带当前 sessionId；调用方只传 kind，不拼 sidebar:// 地址或伪造 params。
      return hostSidebarRight.openTab(RIGHT_TAB_KIND)
    }
    // 宿主 openTab 在 kind 没有注册时直接抛 `sidebarRight: no tab type is registered as "…"`，
    // 所以入口可用性必须以宿主注册表的真实内容为准：既要 kind 在，也要 inForce 的 definition
    // 就是我们这一条（同 kind 被别的插件 shadow 时 get(kind) 返回的是别人，点开会是别人的页签）。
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
      // 宿主只暴露 register（老宿主/测试桩）时无法查询：按已注册处理，保持原有的 open-only 行为。
      return true
    }

    // 会话头部与 Dock/Orbit 共用同一个判定：null 表示「现在点下去宿主一定按我们的 kind 打开」。
    // 只看 register 方法是否存在会把「服务在、注册却没跑到」显示成可点 —— 真机上就是那条红字。
    function rightTabIssue() {
      if (!hostSidebarRight || typeof hostSidebarRight.openTab !== 'function') return RIGHT_TAB_UNAVAILABLE()
      if (!hostSidebarRightTabs || typeof hostSidebarRightTabs.register !== 'function') return RIGHT_TAB_DEFINITION_UNAVAILABLE()
      if (rightTabOwnedByUs()) return null
      // kind 在、但不是我们的 definition：可能被别的插件 shadow（extension band 更高）。
      try {
        const held = typeof hostSidebarRightTabs.get === 'function'
          ? hostSidebarRightTabs.get(RIGHT_TAB_KIND)
          : null
        if (held && held.id !== RIGHT_TAB_ID) return uiText('主理鱼右栏页签已被 ', 'L’onglet SuperAgent du panneau droit est indisponible : ') + String(held.id || uiText('其它插件', 'un autre plugin')) + uiText(' 占用', ' l’utilise déjà')
      } catch {}
      if (rightRegistrationError) return uiText('主理鱼右栏注册失败：', 'Impossible d’ajouter SuperAgent au panneau droit : ') + rightRegistrationError
      return RIGHT_TAB_DEFINITION_PENDING()
    }
    // SEMVER_COMPARATOR_SOURCE_START
    // This block is duplicated verbatim in client.js because the browser UMD cannot import ESM.
    // test/update-semver.test.mjs audits both copies and exercises their behavior.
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

    // Numeric identifiers are compared as decimal strings: Number/BigInt would either
    // lose precision or impose a fixed-width limit that SemVer itself does not have.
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

    /** Return -1/0/1 by SemVer precedence, or null when either input is invalid. */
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
    // ── 入口名称（左侧全局中枢 / 会话右栏标题）───────────────────────────────
    // 名称只有一份品牌语义（issue #11 的 brandName，`/state` 下发），这里不另造字段：
    //   本地显示覆盖（本浏览器 localStorage）> /state.brandName > 默认「主理鱼」。
    // 左栏、右栏 definition 与右栏标题在改名时先 dispose 再按原 id/key/component 重注册，
    // 让宿主立刻重算文案；覆盖不动唤醒抬头、插件包名和 ack 标签。
    const TAB_NAME_DEFAULT = '主理鱼'
    const TAB_NAME_STORAGE_KEY = 'dsh-session-superagent.tab-name'
    // 页签条不允许无限长：超过 24 个码点就截断。按码点切（Array.from）而不是 UTF-16 单元，
    // 否则「😀」这类增补平面字符会被劈成半个代理对，渲染出一个替换符。
    const TAB_NAME_MAX = 24

    /**
     * 页签名称归一化：与 `lib/watch.js` 的 `normalizeBrandName` 同一套规则
     * （trim → 压平换行 → 空值回落默认），再按码点截断到 TAB_NAME_MAX。
     * client.js 是 UMD，不能 import ESM，所以规则在这里镜像一份；
     * `test/client.test.mjs` 有「与 normalizeBrandName 同源」的用例钉住两边一致。
     */
    function normalizeTabName(value, fallback = TAB_NAME_DEFAULT) {
      const text = String(value ?? '').trim().replace(/[\r\n]+/g, ' ')
      if (!text) return fallback
      const points = Array.from(text)
      return points.length <= TAB_NAME_MAX ? text : points.slice(0, TAB_NAME_MAX).join('')
    }

    /**
     * 输入框的即时截断：只截长度，不 trim、不回落空值 ——
     * 否则客户清空输入框想「恢复默认」时，值会被当场改回默认名，看起来像清不掉。
     */
    function clampTabNameDraft(value) {
      const text = String(value ?? '')
      const points = Array.from(text)
      return points.length <= TAB_NAME_MAX ? text : points.slice(0, TAB_NAME_MAX).join('')
    }

    /**
     * 取 localStorage。桌面/浏览器两种宿主都可能禁用它（隐私模式、沙箱、配额满），
     * 访问本身也可能抛 —— 一律返回 null，调用方回落默认，绝不因为一个页签名把 apply() 弄挂。
     */
    function tabNameStorage() {
      try {
        const storage = typeof localStorage === 'undefined' ? null : localStorage
        if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') return null
        return storage
      } catch {
        return null
      }
    }

    /** 本地显示覆盖（null = 没有覆盖，跟随 /state.brandName）。读不到/读坏都回落 null。 */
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

    let tabNameOverride = null   // 本地显示覆盖；null = 跟随品牌名
    let tabNameBrand = ''        // /state.brandName；'' = 还没读到（老服务端也没有）
    const tabNameListeners = new Set()

    /** 当前页签名称：覆盖 > 品牌名 > 默认。 */
    function displayBrand(value) {
      return !value || value === TAB_NAME_DEFAULT ? uiText(TAB_NAME_DEFAULT, 'SuperAgent') : value
    }

    function tabNameLabel() {
      return normalizeTabName(tabNameOverride || displayBrand(tabNameBrand))
    }

    /** 页签名变化时重注册（apply 里订阅）。返回清理函数。 */
    function subscribeTabName(listener) {
      tabNameListeners.add(listener)
      return () => { tabNameListeners.delete(listener) }
    }

    /**
     * 通知订阅者；单个订阅者抛错不能连坐其它订阅者。
     * `previous` 是**变化前**的文案，订阅者据此判断「草稿还是干净的」：
     * 干净草稿跟着新值走，用户正在编辑的脏草稿不许被外部事件覆盖（终审 M1）。
     */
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

    /**
     * 保存页签名称：空值（含全空格）= 清除覆盖，回到 /state 的 brandName（默认「主理鱼」）。
     * 返回 { label, persisted }：persisted=false 表示 localStorage 不可用 —— 本次会话内有效，
     * 刷新后回到默认。面板必须把这件事说清楚，不能假装存住了。
     */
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

    /**
     * /state 的品牌名同步到页签（issue #11 的唯一品牌源）。变了才重注册；
     * 有本地覆盖时文案不变，因此不会为品牌名抖动重画。
     */
    function syncTabNameBrand(value, locale) {
      const before = tabNameLabel()
      applyServerPanelLocale(locale)
      tabNameBrand = typeof value === 'string' ? value.trim() : ''
      if (tabNameLabel() === before) return before
      return notifyTabName(before)
    }

    const UPDATE_UNKNOWN_HINT = localizedDefinition(() => (uiText('请求结果未知，请先重新检查 installed/running，再手动确认', 'Résultat inconnu. Vérifiez à nouveau la version installée et celle en cours d’exécution (installed/running), puis confirmez manuellement')))
    let BASE = CANONICAL_BASE
    /**
     * 挑「最新的那个服务端实例」。
     *
     * 宿主重载时旧 handler 摘不掉，所以可能同时存在多个前缀：默认的（旧代码）和 `/rN`（新代码）。
     * 甚至出现过「新实例在默认前缀注册成功、但请求仍被旧 handler 接走」的情况 ——
     * 所以不能只看「注册成功」，要按实例自报的版本 + routeBase 匹配来选。
     */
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
          // 只有「自报前缀 = 我请求的前缀」才说明这个实例真的在这条路径上服务
          if (!body || body.routeBase !== base) continue
          if (!isStrictSemver(body.serverVersion)) continue
          if (!best || compareSemver(body.serverVersion, best.version) === 1) best = { base, version: body.serverVersion }
        } catch {}
      }
      if (best && best.base !== BASE) {
        BASE = best.base
        // 记一笔：排查「面板到底在跟哪一代」时用得上（不像轮询那样完全不落痕迹）
        try { note('client-base', BASE) } catch {}
      } else if (best) {
        BASE = best.base
      }
      return BASE
    }

    const POLL_MS = 5000

    // 上一次 /state 的 ETag：带上它，没变化时服务端回 304，省掉整份 JSON。
    // 必须按作用域分开存（终审 N3）：状态栏圆环拉的是全局 /state，主面板拉的是 /state?sessionId=…；
    // 服务端 etag 对整份 body 求值，两个作用域 body 不同 —— 共用一个 etag 会让面板的条件请求永远打不中 304。
    // 不带 sessionId 时仍然只有一个键，与旧行为一致。
    const stateEtags = new Map()
    const readStateEtag = (path) => (typeof path === 'string' && path.startsWith('/state')
      ? (stateEtags.get(path) || null)
      : null)
    const writeStateEtag = (path, etag) => {
      if (typeof path !== 'string' || !path.startsWith('/state')) return
      if (etag) stateEtags.set(path, etag)
      else stateEtags.delete(path)
    }

    async function call(path, options, retried) {
      const init = {
        ...(options || {}),
        headers: { 'content-type': 'application/json', accept: 'application/json', ...((options && options.headers) || {}) },
      }
      // 更新可能已经开始安装；响应丢失不代表请求未执行，自动重放会重复修改安装副本。
      // 特例只覆盖更新 POST：GET 与其它 mutation 的 discover/retry 行为保持原样。
      const updatePost = path === '/update' && String(init.method || 'GET').toUpperCase() === 'POST'
      const unknownUpdateError = (error) => {
        const failure = error && (typeof error === 'object' || typeof error === 'function')
          ? error
          : new Error(String(error))
        failure.updateResultUnknown = true
        return failure
      }
      let res
      try {
        res = await fetch(BASE + path, init)
      } catch (error) {
        if (updatePost) throw unknownUpdateError(error)
        // Issue #51 : relance automatique réservée aux actions idempotentes. Une mutation
        // dont la réponse a été perdue a pu déjà prendre effet côté hôte — la renvoyer
        // pourrait facturer deux fois. On lève une erreur « résultat inconnu » ; l'UI
        // relit l'état au lieu de rejouer.
        if (!isIdempotentMethod(init)) {
          const failure = error instanceof Error ? error : new Error(String(error))
          failure.resultUnknown = true
          throw failure
        }
        // 前缀失效（这一代被新实例接管并释放了）：重新探一次再试，还不行就把错抛出去
        if (retried) throw error
        await discoverBase()
        return call(path, options, true)
      }
      // 旧前缀被释放后宿主会 404：只读请求可重探一次；更新 POST 绝不自动重放。
      if (res.status === 404 && !retried && !updatePost) {
        await discoverBase()
        return call(path, options, true)
      }
      // 304：内容没变（服务端带 ETag）。不是错误，也没有正文。
      if (res.status === 304) {
        const etag = res.headers && res.headers.get ? res.headers.get('etag') : null
        if (etag) writeStateEtag(path, etag)
        return { notModified: true }
      }
      const freshEtag = res.headers && res.headers.get ? res.headers.get('etag') : null
      const isStatePath = path.startsWith('/state')
      const text = await res.text()
      let body = null
      let decoded = true
      try { body = text ? JSON.parse(text) : null } catch { body = { raw: text }; decoded = false }
      if (!res.ok) {
        const error = new Error(displayedError(body) || ('HTTP ' + res.status))
        if (updatePost && res.status === 404) throw unknownUpdateError(error)
        throw error
      }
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
        throw new Error(displayedError(body) || ('HTTP ' + res.status + ' — ' + uiText('响应不是合法 JSON', 'la réponse n’est pas un JSON valide')))
      }
      if (freshEtag && isStatePath) writeStateEtag(path, freshEtag)
      // Le nom de l’onglet suit le nom de la marque (source unique de la marque depuis l’issue #11) : /state est la seule route qui porte brandName,
      // et toutes les lectures passent par elle — aucune requête de plus, aucune copie locale du nom de la marque.
      if (path.startsWith('/state')) {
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
    const ISOLATED_HINT = localizedDefinition(() => (uiText('隔离执行（每次唤醒开一个临时副本；在副本里改，用完自动回收）', 'À chaque réveil, les modifications se font dans une copie de travail temporaire. Elle est supprimée automatiquement après utilisation.')))
    const PORTED_CSS = "/* Hub three-column layout: sessions / dispatch / sources. Widths from measurement (1539px available => ~500px per column). Narrow panes degrade via container query, never via JS measurement. 2026-12-03 : ajout de max-width — quand le conteneur atteint 1539px, les trois colonnes mesurent chacune 766px et une ligne de texte n’en occupe qu’un dixième, ce qui ressemble visuellement à trois boîtes vides ; avec une limite globale, la largeur des colonnes retombe vers ~340px, plus lisible. */ .dt-hub3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; max-width: 1100px; } .dt-hub3-col { min-width: 0; padding: 10px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-layer-2); } .dt-hub3-title { margin: 0 0 6px; font-size: 12px; line-height: 18px; font-weight: 600; color: var(--dsw-alias-label-secondary); } .dt-hub3-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; } .dt-hub3-row { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; line-height: 18px; } .dt-hub3-name { min-width: 0; flex: 1 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--dsw-alias-label-primary); } .dt-hub3-num { flex: none; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; } .dt-hub3-tag { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); } .dt-hub3-empty { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); } .dt-hub3-meta { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 8px; padding-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l3); font-size: 12px; color: var(--dsw-alias-label-secondary); } @container (max-width: 900px) { .dt-hub3 { grid-template-columns: repeat(2, minmax(0, 1fr)); } } @container (max-width: 560px) { .dt-hub3 { grid-template-columns: minmax(0, 1fr); } } /* Panel layout and local UI controls styled with DSH `--dsw-alias-*` design tokens; one rule per line. */\n.dt-page { box-sizing: border-box; height: 100%; overflow: auto; scrollbar-gutter: stable; scroll-padding: 48px 0 72px; container-type: inline-size; padding: 28px clamp(24px, 4vw, 48px) 0; color: var(--dsw-alias-label-primary); }\n/* Deployment page rendered inside DSH Plugin Manager, which owns scrolling and padding. */\n.dt-embedded { container-type: inline-size; color: var(--dsw-alias-label-primary); }\n/* Disable sticky positioning inside DSH Plugin Manager, where the host container owns scrolling and bottom padding. */\n.dt-embedded .dt-savebar { position: static; }\n.dt-page > * + *, .dt-tabpanel > * + * { margin-top: 16px; }\n.dt-page > .dt-column, .dt-tabpanel > .dt-column { max-width: 960px; margin: 0 auto; padding-bottom: 48px; display: flex; flex-direction: column; gap: 24px; }\n.dt-head { position: relative; z-index: 3; display: flex; align-items: flex-start; justify-content: space-between; gap: 8px 16px; flex-wrap: wrap; }\n.dt-search { position: relative; width: 240px; max-width: 100%; }\n.dt-search-results { position: absolute; top: calc(100% + 6px); right: 0; width: min(560px, 90cqw); max-height: 60vh; overflow: auto; padding: 8px 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); z-index: 5; display: flex; flex-direction: column; gap: 8px; }\n.dt-mark { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 25%, transparent); color: inherit; border-radius: 2px; }\n[data-platform='darwin'] .dt-page .dt-head { padding-top: var(--dsh-frame-top-clearance, 0px); }\n.dt-title { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; color: var(--dsw-alias-label-secondary); }\n.dt-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }\n.dt-page .dt-tabs { overflow-x: auto; display: flex; gap: 20px; max-width: none; padding: 0; border-radius: 0; background: none; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-segmented, .dt-choice-segment { width: 100%; max-width: 420px; box-sizing: border-box; display: inline-grid; gap: 2px; padding: 3px; border-radius: 9px; background: var(--dsw-alias-interactive-bg-hover); }\n.dt-ticket-body .dt-form { position: relative; z-index: 1; }\n.dt-form.dt-block { padding: 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 16px; gap: 16px; }\n.dt-block-title { display: flex; align-items: center; gap: 4px; margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }\n.dt-section { display: flex; flex-direction: column; gap: 8px; min-width: 0; }\n.dt-section-title { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 14px; line-height: 22px; font-weight: 600; color: var(--dsw-alias-label-primary); }\n.dt-section-name { white-space: nowrap; }\n.dt-count { font-size: 14px; color: var(--dsw-alias-label-caption); font-variant-numeric: tabular-nums; font-weight: 400; } .dt-section-sub { font-size: 12px; line-height: 18px; font-weight: 400; color: var(--dsw-alias-label-caption); }\n.dt-hint { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary); }\n.dt-error { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-state-error-primary); }\n.dt-banner { margin: 0; padding: 8px 12px; border-radius: 10px; font-size: 13px; line-height: 20px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent); overflow-wrap: anywhere; }\n.dt-banner.dt-danger { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); }\n.dt-list { list-style: none; margin: 0 -8px; padding: 0; display: flex; flex-direction: column; gap: 2px; }\n.dt-row { position: relative; min-width: 0; border-radius: 12px; padding: 10px 8px; display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: flex-start; }\n.dt-row.dt-link:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-row-main { flex: 1 1 200px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }\n.dt-disclosure-body .dt-row-main { flex-basis: 0; }\n.dt-row-title { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 14px; line-height: 20px; font-weight: 500; }\n.dt-open { max-width: 100%; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; font-size: 14px; line-height: 20px; font-weight: 500; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-open::after { content: ''; position: absolute; inset: 0; border-radius: 12px; }\n.dt-open:focus-visible { outline: none; }\n.dt-open-wrap { white-space: normal; }\n.dt-open:focus-visible::after { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n.dt-row-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-caption); overflow-wrap: anywhere; }\n.dt-row-quote { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-clamp { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }\n/* Transparent block borders preserve vertical spacing when line clamping clips padding. */\n.dt-banner:is(.dt-clamp, .dt-clamp-8) { padding-block: 0; border-block: 8px solid transparent; }\n.dt-banner-label { font-weight: 500; }\n.dt-banner .dt-md { display: inline; }\n.dt-banner .dt-md > p:first-child { display: inline; }\n.dt-row-buttons { position: relative; z-index: 1; gap: 8px; margin-top: 4px; }\n.dt-row-actions { position: relative; z-index: 1; display: flex; align-items: center; gap: 4px; flex: none; margin-left: auto; font-size: 13px; line-height: 20px; }\n.dt-dot { flex: none; margin-top: 5px; }\n.dt-inline-link { position: relative; z-index: 1; color: var(--dsw-alias-link); text-decoration: none; }\n.dt-inline-link:hover { text-decoration: underline; }\n.dt-textlink { padding: 0; border: 0; background: none; font: inherit; color: var(--dsw-alias-link); cursor: pointer; text-align: left; }\n.dt-textlink:hover { text-decoration: underline; }\n.dt-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; line-height: 20px; }\n.dt-kv { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; font-size: 13px; line-height: 20px; }\n.dt-kv dt { color: var(--dsw-alias-label-tertiary); }\n.dt-kv dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }\n@container (max-width: 640px) { .dt-kv dt { margin-top: 4px; } .dt-kv dt:first-of-type { margin-top: 0; } }\n.dt-timeline-day { position: sticky; top: 0; z-index: 1; padding: 6px 0 2px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); font-weight: 500; list-style: none; background: var(--dsw-alias-bg-base); }\n.dt-event-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }\n.dt-event-head .dt-event-time { margin-left: auto; flex: none; font-size: 12px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }\n.dt-event-nums { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }\n.dt-timeline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }\n.dt-event { padding: 12px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); display: flex; flex-direction: column; gap: 6px; min-width: 0; }\n.dt-event:last-child { border-bottom: 0; }\n.dt-event.dt-highlight { background: var(--dsw-alias-interactive-bg-hover); border-radius: 8px; padding-inline: 8px; margin-inline: -8px; }\n.dt-event-text { margin: 0; font-size: 13px; line-height: 20px; white-space: pre-wrap; overflow-wrap: anywhere; }\n.dt-event-actor { font-weight: 500; color: var(--dsw-alias-label-secondary); }\n.dt-event-quiet .dt-event-text { color: var(--dsw-alias-label-tertiary); }\n.dt-flow { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }\n.dt-clamp-8 { display: -webkit-box; -webkit-line-clamp: 8; -webkit-box-orient: vertical; overflow: hidden; }\n.dt-more { align-self: flex-start; font-size: 12px; }\n.dt-reveal { opacity: 0; }\n.dt-event:hover .dt-reveal, .dt-reveal:focus-visible { opacity: 1; }\n@media (hover: none) {\n  .dt-reveal { opacity: 1; }\n}\n.dt-event-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }\n.dt-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }\n.dt-filters .dt-search { margin-left: auto; }\n.dt-form { display: flex; flex-direction: column; gap: 24px; }\n.dt-fieldset { display: flex; flex-direction: column; gap: inherit; min-width: 0; margin: 0; padding: 0; border: 0; }\n.dt-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; line-height: 20px; min-width: 0; }\n.dt-field small { color: var(--dsw-alias-label-caption); font-size: 12px; }\n/* issue 156 : aide de saisie permanente — jeton de texte normal (label-secondary), pas le gris du placeholder ni label-caption (contraste < 4,5:1). */\n.dt-field .dt-field-help { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }\n.dt-textarea { box-sizing: border-box; width: 100%; min-width: 0; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 10px; padding: 8px 12px; font: inherit; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1, transparent); resize: vertical; }\n.dt-select { box-sizing: border-box; width: 100%; min-width: 0; height: 32px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 8px; padding: 0 28px 0 8px; text-overflow: ellipsis; font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1, transparent); }\n.dt-textarea:focus-visible, .dt-select:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n.dt-mono { font-family: var(--ds-font-family-code, Menlo, monospace); font-size: 12px; overflow-wrap: anywhere; }\n.dt-detail { margin-top: 2px; color: var(--dsw-alias-label-secondary); }\n.dt-savebar .dt-error { white-space: pre-line; }\n.dt-switch-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 36px; font-size: 13px; }\n/* issue 158 : formulaire étroit — l'aide « Exécution isolée » (.dt-switch-help) prend sa propre ligne sous le libellé et le commutateur ; disposition large inchangée, aucune couleur en dur (deux thèmes). */\n@container (max-width: 520px) { .dt-switch-row { flex-wrap: wrap; } .dt-switch-row .dt-switch-help { flex-basis: 100%; } }\n.dt-subhead-actions { display: inline-flex; align-items: center; gap: 4px; }\n.dt-btn-busy .dt-btn-icon svg { animation: dt-spin 1s linear infinite; }\n.dt-subhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }\n.dt-rules, .dt-changes { list-style: none; margin: 0; padding: 0; }\n.dt-field-head { display: inline-flex; align-items: center; gap: 4px; color: var(--dsw-alias-label-secondary); }\n.dt-info { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; border: 0; background: none; color: var(--dsw-alias-label-caption); cursor: help; }\n.dt-info:hover, .dt-info:focus-visible { color: var(--dsw-alias-label-secondary); }\n.dt-info:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 50%; }\n.dt-tooltip { position: fixed; z-index: 1100; width: max-content; max-width: min(320px, calc(100vw - 24px)); padding: 3px 7px; border-radius: 8px; background: var(--dsw-alias-tooltip-bg); color: var(--dsw-static-neutral-bluish-00); font-size: 13px; line-height: 20px; overflow-wrap: break-word; pointer-events: none; animation: dt-tooltip-in 150ms ease-in-out; }\n@keyframes dt-tooltip-in { from { opacity: 0; } }\n.dt-rules { border-top: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-rule { display: flex; align-items: flex-start; gap: 12px; padding: 6px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-rule > :first-child { flex: 1; min-width: 0; }\n.dt-rule-preview { flex: 1; min-width: 0; margin-left: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--dsw-alias-label-caption); }\n.dt-rule-switch { margin-top: 2px; flex: none; }\n.dt-rule-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-label-caption); }\n.dt-rule-dot[data-enabled] { background: var(--dsw-alias-brand-primary); }\n.dt-rule-body { display: flex; flex-direction: column; gap: 12px; padding: 8px 0 8px 28px; }\n.dt-model { display: flex; flex-direction: column; gap: 6px; }\n.dt-grid3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }\n.dt-changes { display: flex; flex-direction: column; gap: 2px; font-size: 13px; line-height: 20px; }\n.dt-changes li::before { content: '· '; color: var(--dsw-alias-label-caption); }\n.dt-main { display: flex; flex-direction: column; gap: 24px; min-width: 0; }\n.dt-modal.dt-glossary-modal { width: min(680px, 100%); }\n.dt-nav-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; min-height: 32px; padding: 6px 10px; border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }\n.dt-nav-item:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-nav-item[aria-current='true'] { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); font-weight: 500; }\n.dt-nav-item:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }\n.dt-changed-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-brand-primary); flex: none; }\n.dt-add-skill { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; padding-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-prompt-main { display: flex; flex-direction: column; gap: 12px; min-width: 0; }\n.dt-editor { min-height: 360px; }\n.dt-inline-select { width: auto; }\n.dt-preview-part { display: flex; flex-direction: column; gap: 6px; padding: 2px 0 2px 12px; border-left: 2px solid var(--dsw-alias-border-l3); }\n.dt-preview-head { font-size: 13px; line-height: 20px; display: flex; align-items: baseline; gap: 8px; }\ndiv.dt-preview-head { color: var(--dsw-alias-label-secondary); }\n.dt-card { display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 16px; min-width: 0; }\n.dt-card-head { display: flex; align-items: center; gap: 12px; min-height: 28px; }\n.dt-card-head .dt-row-main { flex: 1 1 0; min-width: 64px; }\n.dt-card-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-row-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 500; }\n.dt-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }\n.dt-rows-item { display: grid; grid-template-columns: repeat(var(--dt-columns), minmax(0, 1fr)) auto; gap: 8px; align-items: center; }\n.dt-filter-gap { flex: 1; }\n.dt-page-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px 16px; width: 100%; }\n.dt-page-head > div:first-child { display: flex; flex-direction: column; gap: 4px; min-width: 0; }\n.dt-page-head .dt-toolbar { flex: 0 1 auto; margin-left: auto; }\n.dt-page-head > .dt-btn { margin-left: -10px; }\n.dt-page-title { display: flex; align-items: center; gap: 8px 16px; flex-wrap: wrap; width: 100%; }\n.dt-page-title h2 { margin: 0; flex: 1 1 auto; min-width: 0; font-size: 20px; line-height: 28px; font-weight: 500; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }\n.dt-status-line { margin-top: -16px; }\n.dt-plain-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; font-size: 13px; line-height: 20px; }\n.dt-plain-list > li { position: relative; padding-left: 12px; }\n.dt-plain-list > li::before { content: ''; position: absolute; left: 0; top: 5px; bottom: 5px; width: 2px; border-radius: 1px; background: currentColor; opacity: 0.45; }\n.dt-details { display: flex; flex-direction: column; gap: 2px; border-top: 0.5px solid var(--dsw-alias-border-l2); padding-top: 8px; }\n.dt-danger-zone { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding-top: 16px; border-top: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-danger-zone .dt-btn { color: var(--dsw-alias-state-error-primary); }\n.dt-md { display: flex; flex-direction: column; gap: 6px; font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }\n.dt-md p, .dt-md ul, .dt-md ol { margin: 0; }\n.dt-md ul, .dt-md ol { padding-left: 20px; display: flex; flex-direction: column; gap: 2px; }\n.dt-md-heading { font-weight: 500; }\n.dt-code { font-family: var(--ds-font-family-code, Menlo, monospace); font-size: 12px; padding: 0 4px; border-radius: 4px; background: var(--dsw-alias-bg-module-platform); }\n.dt-dot-wrap { display: inline-flex; flex: none; }\n.dt-search-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n.dt-ellipsis { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 280px; }\n.dt-legend-title { margin: 16px 0 6px; font-size: 13px; color: var(--dsw-alias-label-tertiary); }\n.dt-legend { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 13px; }\n.dt-legend li { display: flex; align-items: center; gap: 6px; }\n.dt-legend .dt-dot { margin-top: 0; }\n.dt-savebar { position: sticky; bottom: 0; z-index: 2; display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; padding: 12px 0; background: var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-1)); border-top: 0.5px solid var(--dsw-alias-border-l2); }\n.dt-savebar .dt-hint { margin-right: auto; }\n.dt-card > .dt-savebar, .dt-block > .dt-savebar { margin: 0 -16px -16px; padding: 12px 16px; border-radius: 0 0 16px 16px; }\n.dt-glossary { width: 100%; border-collapse: collapse; font-size: 13px; line-height: 20px; }\n.dt-glossary th, .dt-glossary td { text-align: left; padding: 6px 8px; border-bottom: 0.5px solid var(--dsw-alias-border-l2); vertical-align: top; }\n.dt-glossary th { color: var(--dsw-alias-label-tertiary); font-weight: 400; }\n.dt-glossary th.dt-glossary-group { color: var(--dsw-alias-label-secondary); font-weight: 600; padding-top: 14px; }\n.dt-glossary th:nth-child(-n+2), .dt-glossary td:nth-child(-n+2) { white-space: nowrap; }\n.dt-values { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 16px 0 0; font-size: 13px; }\n.dt-values dt { color: var(--dsw-alias-label-tertiary); }\n.dt-values dd { margin: 0; }\n.dt-pre { margin: 0; padding: 12px; border-radius: 10px; background: var(--dsw-alias-bg-module-platform); font-family: var(--ds-font-family-code, Menlo, monospace); font-size: 12px; line-height: 18px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 480px; overflow: auto; }\n.dt-pre ins { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, green) 18%, transparent); text-decoration: none; }\n.dt-pre del { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent); text-decoration: none; }\n.dt-prompt { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 20px; align-items: start; }\n.dt-prompt-nav { display: flex; flex-direction: column; gap: 2px; }\n.dt-prompt-nav button { justify-content: flex-start; }\n.dt-disclosure-body { padding: 8px 0 8px 28px; display: flex; flex-direction: column; gap: 8px; }\n@container (max-width: 640px) {\n  .dt-tab { padding: 0 8px; font-size: 13px; }\n  .dt-segment { padding: 0 10px; }\n  .dt-head { align-items: center; }\n  .dt-search-results { right: auto; left: 0; width: 100%; }\n  .dt-page-title h2 { font-size: 17px; line-height: 24px; }\n  .dt-status-line { margin-top: -12px; }\n  .dt-page .dt-tabs { display: flex; flex-wrap: nowrap; scrollbar-width: thin; }\n  .dt-page .dt-tab { flex: none; }\n  .dt-page .dt-tabs[data-more='end'] { mask-image: linear-gradient(to right, #000 calc(100% - 40px), transparent); }\n  .dt-page .dt-tabs[data-more='start'] { mask-image: linear-gradient(to right, transparent, #000 40px); }\n  .dt-page .dt-tabs[data-more='both'] { mask-image: linear-gradient(to right, transparent, #000 40px, #000 calc(100% - 40px), transparent); }\n  .dt-kv { grid-template-columns: 1fr; gap: 6px; }\n  .dt-grid3, .dt-prompt { grid-template-columns: 1fr; }\n  .dt-search { width: 100%; }\n  .dt-filters .dt-search { margin-left: 0; }\n}\n/* Local UI primitive styles (see controls.tsx). */\n.dt-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; border: none; border-radius: 18px; cursor: pointer; font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); background: transparent; padding: 0 14px; white-space: nowrap; }\n.dt-btn:disabled { cursor: not-allowed; opacity: 0.4; }\n.dt-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n.dt-btn-md { height: 36px; }\n.dt-btn-sm { height: 28px; font-size: 12px; line-height: 18px; padding: 0 10px; border-radius: 14px; }\n/* Bouton principal : en sombre, label-primary-foreground (sombre) sur le fond vert ne fait que 4.09 — dans le thème sombre, le premier plan doit être clair. */\n/* Mélangé à 70 % de blanc : en clair, le texte reste clair (4.5+) ; en sombre, il devient clair (>4.5) — les deux passent. */\n.dt-btn-primary { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-static-neutral-bluish-00); }\n.dt-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }\n.dt-btn-ghost { background: transparent; border: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-label-secondary); }\n.dt-btn-ghost:hover:not(:disabled), .dt-btn-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-btn-ghost:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }\n.dt-btn-outline { border: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-btn-icon { display: inline-flex; width: 16px; height: 16px; align-items: center; justify-content: center; }\n.dt-tag { display: inline-flex; align-items: center; border-radius: 999px; padding: 1px 8px; font-size: 11px; line-height: 17px; font-weight: 500; white-space: nowrap; }\n.dt-tag[data-tone='outline'] { border: 0.5px solid var(--dsw-alias-border-l4); color: var(--dsw-alias-label-tertiary); }\n.dt-tag[data-tone='neutral'] { background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-secondary); }\n.dt-tag[data-tone='quiet'] { color: var(--dsw-alias-label-secondary); }\n.dt-tag[data-tone='success'] { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, var(--dsw-alias-label-primary)); }\n.dt-tag[data-tone='info'] { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent); color: var(--dsw-alias-state-business-primary); }\n/* La pastille porte la seule couleur d’état de « suspendu / backoff / décision » : texte posé sur un fond de 12 % de la même teinte — en clair, l’avertissement ne fait que 4.17. */\n/* Mélangé à 28 % de label-primary : plus foncé en clair, plus clair en sombre — les deux niveaux gardent de la marge. */\n.dt-tag[data-tone='warning'] { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 72%, var(--dsw-alias-label-primary)); }\n.dt-tag[data-tone='danger'] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 76%, var(--dsw-alias-label-primary)); }\n.dt-pill { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px; border: none; border-radius: 12px; font: inherit; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); cursor: pointer; }\n.dt-pill:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-pill-active, .dt-pill-active:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-button-ghost-active-fill); box-shadow: inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border); }\n.dt-tabs { display: grid; padding: 4px; border-radius: 12px; background: var(--dsw-alias-bg-module-platform); }\n.dt-tab { box-sizing: border-box; height: 34px; padding: 0 12px; border: 0.5px solid transparent; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 14px; line-height: 20px; white-space: nowrap; cursor: pointer; transition: color 180ms ease, background 180ms ease; }\n.dt-tab:hover { color: var(--dsw-alias-label-primary); }\n.dt-tab[aria-selected='true'] { color: var(--dsw-alias-label-primary); font-weight: 600; background: var(--dsw-alias-bg-layer-3); border-color: var(--dsw-alias-border-l3); }\n.dt-tab:focus-visible { outline: none; text-decoration: underline; text-underline-offset: 4px; }\n.dt-segment { height: 28px; padding: 0 16px; border: 0; border-radius: 7px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: color 120ms ease, background 160ms ease; }\n.dt-segment:hover:not(:disabled), .dt-segment[aria-selected='true'], .dt-segment[aria-checked='true'] { color: var(--dsw-alias-label-primary); }\n/* issue 157 F1 : le contrôle radio émet aria-checked, pas aria-selected — styler aussi l'état sélectionné par aria-checked (mêmes jetons, deux thèmes, aucune couleur en dur). */\n.dt-segment[aria-selected='true'], .dt-segment[aria-checked='true'] { background: var(--dsw-alias-bg-layer-1); box-shadow: var(--dsw-elevation-soft); }\n.dt-segment:disabled { cursor: default; opacity: 0.4; }\n.dt-segment:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }\n.dt-input { box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; height: 32px; min-width: 0; padding: 0 8px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); }\n.dt-input:focus-within { border-color: var(--dsw-alias-brand-primary); }\n.dt-input-icon { display: inline-flex; width: 16px; height: 16px; align-items: center; justify-content: center; color: var(--dsw-alias-label-tertiary); }\n.dt-input input { flex: 1; min-width: 0; border: none; outline: none; background: transparent; font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); }\n.dt-input input/* Espace réservé : label-dimmed ne fait que 2.17 en clair (3.81 en sombre) ; s’il n’est pas lisible, ce n’est plus un espace réservé. */\n/* Mélangé à 60 % de label-tertiary : plus foncé en clair, plus clair en sombre — les deux passent 4.5. */\n::placeholder { color: color-mix(in srgb, var(--dsw-alias-label-dimmed) 40%, var(--dsw-alias-label-tertiary)); }\n.dt-input input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }\n.dt-field .dt-input, .dt-search .dt-input, .dt-add-skill .dt-input { display: flex; width: 100%; }\n.dt-switch { box-sizing: border-box; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 10px; background: var(--dsw-alias-border-l3); cursor: pointer; }\n.dt-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary); }\n.dt-switch:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n.dt-switch-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-label-primary-foreground); transition: transform 120ms ease; }\n.dt-switch[aria-checked='true'] .dt-switch-thumb { transform: translateX(16px); }\n.dt-state-dot { position: relative; display: inline-block; flex: none; width: 10px; height: 10px; color: var(--dsw-alias-state-idle-primary); }\n.dt-state-dot::after { content: ''; position: absolute; inset: 20%; border-radius: 50%; background: currentColor; }\n.dt-state-dot[data-state='done'] { color: var(--dsw-alias-state-success-primary); }\n.dt-state-dot[data-state='warning'] { color: var(--dsw-alias-state-warn-primary); }\n.dt-state-dot[data-state='error'] { color: var(--dsw-alias-state-error-primary); }\n.dt-spinner { flex: none; color: var(--dsw-alias-label-tertiary); }\n.dt-spinner g { transform-origin: center; animation: dt-spin 1.5s linear infinite; }\n.dt-spinner circle { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }\n.dt-spinner circle:first-child { opacity: 0.25; }\n.dt-spinner circle:last-child { stroke-dasharray: 18 150; }\n@keyframes dt-spin { to { transform: rotate(360deg); } }\n.dt-disclosure-row { display: flex; align-items: center; gap: 4px; min-height: 28px; min-width: 0; border-radius: 8px; cursor: pointer; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }\n.dt-disclosure-row:hover { color: var(--dsw-alias-label-primary); }\n.dt-disclosure-row:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n.dt-disclosure-lead { position: relative; display: inline-flex; flex: none; width: 24px; height: 24px; align-items: center; justify-content: center; }\n.dt-disclosure-icon { display: inline-flex; align-items: center; justify-content: center; }\n.dt-disclosure-chevron { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; }\n.dt-disclosure-row:hover .dt-disclosure-icon, .dt-disclosure[data-open] .dt-disclosure-icon { visibility: hidden; }\n.dt-disclosure-row:hover .dt-disclosure-chevron, .dt-disclosure[data-open] .dt-disclosure-chevron { display: inline-flex; }\n.dt-disclosure-title { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-modal-root { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: max(24px, var(--dsh-frame-top-clearance, 24px)) 24px; }\n.dt-modal-mask { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1); backdrop-filter: var(--dsw-mask-blur); }\n.dt-modal { position: relative; z-index: 1; display: flex; flex-direction: column; gap: 20px; width: min(380px, 100%); max-height: 100%; padding: 0 0 24px; overflow-x: hidden; overflow-y: auto; border-radius: 24px; background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); color: var(--dsw-alias-label-primary); outline: none; }\n.dt-modal-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 22px 14px 0 24px; }\n.dt-modal-header h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }\n.dt-modal-close { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: none; border-radius: 8px; background: transparent; cursor: pointer; color: var(--dsw-alias-label-secondary); }\n.dt-modal-close:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-modal-description { margin: -8px 0 0; padding: 0 24px; font-size: 14px; line-height: 22px; white-space: pre-line; }\n.dt-modal-body { min-width: 0; min-height: 0; overflow: auto; padding: 0 24px; }\n.dt-modal-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 0 24px; }\n.dt-modal-header, .dt-modal-description, .dt-modal-footer { flex-shrink: 0; }\n.dt-toast { position: fixed; top: 40px; left: 50%; z-index: 1100; pointer-events: none; width: max-content; max-width: min(640px, calc(100vw - 48px)); padding: 12px 16px; border-radius: 14px; background: var(--dsw-alias-toast-bg); color: var(--dsw-static-neutral-bluish-00); font-size: 14px; line-height: 22px; box-shadow: var(--dsw-shadow-lv3); transform: translateX(-50%); animation: dt-toast-in 160ms ease-out, dt-toast-fade 1000ms ease var(--dt-toast-hold, 3000ms) forwards; }\n@keyframes dt-toast-in { from { opacity: 0; transform: translate(-50%, -6px); } to { opacity: 1; transform: translate(-50%, 0); } }\n@keyframes dt-toast-fade { to { opacity: 0; visibility: hidden; } }\n@media (prefers-reduced-motion: reduce) {\n  .dt-tab, .dt-segment, .dt-switch-thumb, .dt-spinner g, .dt-btn-busy .dt-btn-icon svg, .dt-tooltip { transition: none; animation: none; }\n  .dt-toast { animation: dt-toast-fade 1000ms ease var(--dt-toast-hold, 3000ms) forwards; }\n}\n.dt-page .dt-tab { height: 34px; padding: 0 2px; border: 0; border-radius: 0; color: var(--dsw-alias-label-tertiary); font-size: 14px; }\n.dt-page .dt-tab[aria-selected='true'] { background: none; color: var(--dsw-alias-label-primary); font-weight: 500; box-shadow: inset 0 -1.5px 0 var(--dsw-alias-label-primary); }\n.dt-status-head { display: flex; align-items: center; gap: 8px; }\n.dt-status-title { margin: 0; flex: 1; display: flex; align-items: center; gap: 4px; font-size: 15px; line-height: 22px; font-weight: 600; }\n.dt-status-text { margin-left: auto; flex: none; font-size: 12px; font-weight: 400; color: var(--dsw-alias-label-secondary); }\n.dt-status-line .dt-status-text { margin-left: 0; }\n.dt-status-text[data-state='warning'] { color: var(--dsw-alias-state-warn-primary); }\n.dt-status-text[data-state='error'] { color: var(--dsw-alias-state-error-primary); }\n.dt-row-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }\n.dt-lv { white-space: nowrap; }\n.dt-lv-label { color: var(--dsw-alias-label-caption); }\n.dt-lv-value { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }\n.dt-chip { display: inline-flex; flex-wrap: wrap; max-width: 100%; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 6px; overflow: hidden; font-size: 11px; line-height: 18px; color: var(--dsw-alias-label-secondary); }\n.dt-chip-source { padding: 0 6px; color: var(--dsw-alias-label-tertiary); background: var(--dsw-alias-bg-module-platform); }\n.dt-chip-fact { padding: 0 6px; border-left: 0.5px solid var(--dsw-alias-border-l3); white-space: nowrap; }\n.dt-chip-label { margin-right: 4px; color: var(--dsw-alias-label-caption); }\n.dt-chip-link { position: relative; z-index: 1; text-decoration: none; cursor: pointer; transition: border-color 120ms ease; }\n.dt-chip-link:hover { border-color: var(--dsw-alias-brand-primary); }\n.dt-chip-link:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n.dt-chip-open { display: inline-flex; align-items: center; padding: 0 5px; border-left: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-brand-primary); }\n.dt-chip-problem, .dt-chip-problem .dt-chip-label { color: var(--dsw-alias-state-error-primary); }\n.dt-cards { gap: 8px; }\n.dt-att .dt-inline-link { font-size: 13px; font-weight: 500; }\n.dt-list > .dt-att { margin: 2px 8px; }\n.dt-att { padding: 10px 12px 10px 16px; border: 0; border-radius: 0; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-att::before { content: ''; position: absolute; left: 6px; top: 10px; bottom: 10px; width: 2px; border-radius: 1px; background: var(--dsw-alias-state-warn-primary); opacity: 0.7; }\n.dt-att-error::before { background: var(--dsw-alias-state-error-primary); }\n.dt-att-what { font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-state-warn-primary); }\n.dt-att-error .dt-att-what, .dt-att-error .dt-att-what .dt-open { color: var(--dsw-alias-state-error-primary); }\n.dt-stats { display: flex; flex-wrap: wrap; gap: 6px 24px; padding: 10px 14px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-module-platform); }\n.dt-stat { display: inline-flex; align-items: baseline; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-caption); }\n/* Chiffre statistique cliquable : on retire l’aspect de bouton natif et on garde la typographie ; la sélection se signale par un fond clair */\n.dt-stat-btn { border: 0; background: none; padding: 2px 6px; margin: -2px -6px; border-radius: 8px; font: inherit; color: inherit; cursor: pointer; }\n.dt-stat-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }\n/* En clair, interactive-bg-hover ne diffère du fond blanc que de 1.03 : cliquer sur un chiffre statistique pour filtrer ne donne aucun retour visuel. */\n/* Remplacé par un fond à 12 % de la couleur de marque + un liseré de 0.5px de la même couleur (distingables dans les deux thèmes). */\n.dt-stat-btn[aria-pressed='true'] { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-brand-primary); }\n.dt-stat-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n/* Unités de la barre de statistiques : le color:inherit du bouton teinterait les unités avec la couleur des chiffres ; les unités forment donc un niveau à part. */\n/* En clair, caption (#818b98) sur fond blanc ne fait que 3.14–3.45 ; en sombre, ce même niveau fait 4.34–5.07. */\n/* Mélangé à 30 % de label-primary : plus foncé en clair, plus clair en sombre — le contraste des deux thèmes s’améliore en même temps (aucun nouveau token). */\n/* Attention : le sélecteur ne porte **pas** le préfixe .dt-stat-btn — avec, il ne viserait que les cellules cliquables et les non cliquables garderaient l’ancienne couleur (déjà rencontré sur l’hôte réel). */\n.dt-stat-unit { color: color-mix(in srgb, var(--dsw-alias-label-caption) 70%, var(--dsw-alias-label-primary)); }\n/* Cellule statistique sélectionnée : le fond à 12 % de la couleur de marque écrase les unités à 4.20 ; on remonte en mélangeant 10 % de plus vers la couleur principale. */\n.dt-stat-btn[aria-pressed='true'] .dt-stat-unit { color: color-mix(in srgb, var(--dsw-alias-label-caption) 58%, var(--dsw-alias-label-primary)); }\n.dt-stat-value { font-size: 14px; font-weight: 500; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }\n.dt-more-link { font-size: 12px; font-weight: 400; }\n.dt-settings { display: grid; grid-template-columns: 140px minmax(0, 1fr); gap: 24px; align-items: start; }\n.dt-settings-nav { position: sticky; top: 0; display: flex; flex-direction: column; gap: 2px; }\n.dt-settings-link { padding: 6px 10px; border: 0; border-radius: 8px; background: none; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }\n.dt-settings-link:hover { color: var(--dsw-alias-label-primary); }\n.dt-settings-link[aria-current='page'] { background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-primary); font-weight: 500; }\n.dt-settings-link[data-stage] + .dt-settings-link:not([data-stage]) { margin-top: 10px; }\n.dt-settings-body { display: flex; flex-direction: column; gap: 16px; min-width: 0; padding: 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }\n.dt-settings-title { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; }\n.dt-settings-body .dt-section-title { font-size: 15px; line-height: 22px; }\n.dt-subtabs { display: flex; gap: 16px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-subtab { padding: 0 0 6px; border: 0; background: none; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 13px; cursor: pointer; }\n.dt-subtab[aria-selected='true'] { color: var(--dsw-alias-label-primary); font-weight: 500; box-shadow: inset 0 -1.5px 0 var(--dsw-alias-label-primary); }\n.dt-part { display: flex; flex-direction: column; gap: 12px; }\n.dt-rows-summary { text-align: left; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }\n.dt-table { width: 100%; border-collapse: collapse; font-size: 12px; line-height: 18px; }\n.dt-table th { text-align: left; font-weight: 400; color: var(--dsw-alias-label-caption); padding: 2px 8px 2px 0; }\n.dt-table td { padding: 4px 8px 4px 0; border-top: 0.5px solid var(--dsw-alias-border-l3); vertical-align: top; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }\n@container (max-width: 640px) {\n  .dt-settings { grid-template-columns: 1fr; gap: 12px; }\n  .dt-settings-nav { position: static; flex-direction: row; flex-wrap: wrap; }\n  .dt-settings-link[data-stage] + .dt-settings-link:not([data-stage]) { margin-top: 0; }\n  .dt-page .dt-tabs { gap: 14px; }\n}\n.dt-list > .dt-ticket { display: grid; grid-template-columns: 112px minmax(0, 1fr); column-gap: 12px; align-items: start; margin: 0; padding: 12px 8px 12px 18px; border-radius: 0; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-list > .dt-ticket[data-state]::before { content: ''; position: absolute; left: 6px; top: 12px; bottom: 12px; width: 2px; border-radius: 1px; background: var(--dsw-alias-state-warn-primary); opacity: 0.7; }\n.dt-list > .dt-ticket[data-state='error']::before { background: var(--dsw-alias-state-error-primary); }\n.dt-ticket-stage { align-self: stretch; padding-top: 1px; border-right: 0.5px solid var(--dsw-alias-border-l3); }\n.dt-ticket-body { display: flex; flex-direction: column; gap: 4px; min-width: 0; }\n.dt-ticket-body .dt-row-title .dt-open { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dt-ticket-meta { flex-wrap: nowrap; overflow: hidden; white-space: nowrap; }\n.dt-ticket-meta .dt-chip { flex: none; }\n.dt-ticket-meta .dt-ticket-actions { margin-top: 0; margin-left: auto; min-height: 0; flex-wrap: nowrap; }\n@container (max-width: 640px) { .dt-ticket-meta { flex-wrap: wrap; white-space: normal; } .dt-ticket-meta .dt-ticket-actions { flex-wrap: wrap; } }\n.dt-ticket-note { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--dsw-alias-label-primary); }\n.dt-ticket-note-error { color: var(--dsw-alias-state-error-primary); }\n.dt-ticket-note-pause { font-weight: 500; color: var(--dsw-alias-state-warn-primary); }\n.dt-ticket-actions { position: relative; z-index: 1; display: flex; flex-wrap: wrap; gap: 8px; min-height: 30px; margin-top: 2px; }\n/* Pass pointer events through action containers to the row link, keeping only child controls interactive. */\n.dt-ticket-actions, .dt-row-buttons, .dt-row-actions { pointer-events: none; }\n.dt-ticket-actions > *, .dt-row-buttons > *, .dt-row-actions > * { pointer-events: auto; }\n.dt-line { min-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.dt-row-meta.dt-line { flex-wrap: nowrap; }\n.dt-line-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); }\n.dt-error-text { color: var(--dsw-alias-state-error-primary); }\n.dt-stage { display: inline-flex; align-items: flex-start; gap: 5px; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary); }\n.dt-stage svg { flex: none; margin-top: 2px; }\n.dt-stage[data-state='warning'] { color: var(--dsw-alias-state-warn-primary); }\n.dt-stage[data-state='error'] { color: var(--dsw-alias-state-error-primary); }\n.dt-stage[data-state='ongoing'] { color: var(--dsw-alias-state-business-primary); }\n.dt-icon-link { display: inline-flex; align-items: center; gap: 4px; }\na.dt-btn, a.dt-btn:hover { text-decoration: none; }\n.dt-section-icon { display: inline-flex; align-self: center; color: var(--dsw-alias-label-tertiary); }\n.dt-trigger-link { display: flex; flex-direction: column; gap: 2px; width: 100%; margin: -4px 0 -4px -8px; padding: 4px 8px; border: 0; border-radius: 8px; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; }\n.dt-trigger-link:hover { background: var(--dsw-alias-interactive-bg-hover); }\n.dt-trigger-link:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n.dt-trigger-text { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }\n.dt-kv-stack { display: flex; flex-direction: column; gap: 2px; min-width: 0; }\n.dt-banner-actions { margin-top: 6px; }\n@container (max-width: 640px) {\n  .dt-list > .dt-ticket { grid-template-columns: 1fr; row-gap: 4px; }\n  .dt-ticket-stage { border-right: 0; }\n}\n.dt-nav-group { margin: 10px 10px 2px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }\n.dt-nav-group:first-child { margin-top: 0; }\n.dt-prompt-nav .dt-nav-item { flex-direction: column; align-items: flex-start; gap: 2px; text-align: left; }\n.dt-nav-item > span { display: inline-flex; align-items: center; gap: 6px; }\n.dt-nav-item small { font-size: 12px; line-height: 18px; font-weight: 400; color: var(--dsw-alias-label-caption); }\n.dt-preview-part[data-editable] { border-left-color: var(--dsw-alias-brand-primary); }\n.dt-preview-head b { font-weight: 500; }\n.dt-preview-head > span { font-size: 12px; color: var(--dsw-alias-label-caption); }\n.dt-changed-tag { margin-left: 6px; padding: 0 5px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 4px; font-size: 11px; line-height: 16px; font-weight: 400; color: var(--dsw-alias-label-secondary); }\n.dt-updated-tag { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }\n.dt-default-updated { display: flex; flex-direction: column; gap: 6px; padding: 2px 0 2px 12px; border-left: 2px solid var(--dsw-alias-state-warn-primary); }\n.dt-diff-fold { color: var(--dsw-alias-label-caption); font-style: italic; }\n.dt-compare { margin-left: auto; }\n.dt-admission th { white-space: nowrap; }\n.dt-admission thead tr:first-child th:not(:first-child) { color: var(--dsw-alias-label-secondary); font-weight: 500; }\n.dt-admission td { vertical-align: middle; }\n.dt-admission-scope { color: var(--dsw-alias-label-primary); font-size: 13px; }\n.dt-admission-scope small { display: block; font-size: 11px; color: var(--dsw-alias-label-caption); }\n.dt-admission-na { color: var(--dsw-alias-label-caption); }\n.dt-admission-cell { display: flex; align-items: center; gap: 4px; }\n.dt-admission-cell .dt-select { flex: 1; min-width: 0; }\n.dt-admission-slot { display: inline-flex; flex: none; width: 16px; }\n.dt-info-warn { color: var(--dsw-alias-state-warn-primary); }\n.dt-field-segmented { max-width: 240px; }\n/* Plage active : deux sélecteurs time natifs + bouton « toute la journée » */\n/* Les contrôles de formulaire n’ont pas besoin de toute la largeur : étirer un nombre court sur 900px ne ferait que laisser du vide */\n.dt-form > .dt-field > .dt-input { max-width: 480px; }\n.dt-error-card { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, var(--dsw-alias-border-l3)); }\n.dt-error-card .dt-card-title { color: var(--dsw-alias-state-error-primary); }\n/* Guide d’état vide : numéro d’étape circulaire + titre + explication, en remplacement de la duplication « ① + puces de liste » */\n.dt-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; counter-reset: none; }\n.dt-step { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }\n.dt-step-num { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 50%; background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1; font-variant-numeric: tabular-nums; }\n.dt-step-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }\n.dt-step-title { font-size: 13px; line-height: 20px; font-weight: 500; color: var(--dsw-alias-label-primary); }\n.dt-empty { display: flex; flex-direction: column; gap: 6px; padding: 16px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 12px; }\n.dt-step-detail { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }\n.dt-hours { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }\n.dt-time { box-sizing: border-box; height: 32px; padding: 0 8px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; font-variant-numeric: tabular-nums; }\n.dt-time:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }\n.dt-hours-sep { color: var(--dsw-alias-label-tertiary); }\n.dt-hours-hint { font-size: 12px; color: var(--dsw-alias-label-caption); }\n/* Tableau des signaux de tri (Réglages → Diagnostic) : colonne de gauche « nom + deux étiquettes » groupées, colonne de droite `+N 分` en largeur fixe alignée à droite avec des chiffres à chasse fixe. Seules des classes locales sont ajoutées ; la règle globale .dt-row-title reste intacte — d’autres listes l’utilisent encore. */\n.dt-signal-title { display: grid; grid-template-columns: minmax(0, 1fr) 4.5em; align-items: baseline; column-gap: 12px; }\n.dt-signal-lead { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; }\n.dt-signal-meta { display: block; justify-self: stretch; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }\n/* Les deux niveaux d’une même dimension (activé/désactivé par défaut) doivent peser pareil : `默认关` était du texte nu de 49×19 et `默认开` une pastille contourée de 51×21. */\n.dt-signal-lead .dt-tag[data-tone='quiet'] { border: 0.5px solid var(--dsw-alias-border-l4); }\n/* Entrée d’en-tête de session : dimensions et couleurs calquées sur le .trigger officiel de Forge HeaderButton.module.css (28px, label-secondary ; interactive-bg-active seulement à l’enfoncement). */\n.dt-header-entry { position: relative; flex: none; width: 28px; color: var(--dsw-alias-label-secondary); }\nbutton.dt-header-entry { display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; background: transparent; font: inherit; cursor: pointer; }\n.dt-header-entry:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }\n.dt-header-entry[aria-pressed='true'] { color: var(--dsw-alias-label-primary); }\n/* Seul le chemin du Button officiel reçoit un fond : le rayon des coins appartient au Button hôte lui-même ; on ne définit ici aucun rayon maison. */\n.dt-header-entry-host[aria-pressed='true'] { background: var(--dsw-alias-interactive-bg-active); }\n@media (hover: hover) { .dt-header-entry-host[aria-pressed='true']:hover:not(:disabled) { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-active); } }\n.dt-header-entry:disabled { cursor: not-allowed; opacity: .4; }\n.dt-header-entry:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }\n/* Le volet de session ne garde qu’une vue minimale « projet en cours » : recherche, quatre onglets et barre de statistiques sont des outils du centre global — dans 350px, ils s’entassent et se répètent ; les capacités complètes sont dans la page globale à gauche, ici on y entre via « Panneau complet » près du titre. */.dt-page[data-scope='session'] .dt-toolbar, .dt-page[data-scope='session'] .dt-tabs, .dt-page[data-scope='session'] .dt-segmented, .dt-page[data-scope='session'] .dt-stats, .dt-page[data-scope='session'] .dt-filters { display: none !important; }\n/* Issue #97 (revue à l'aveugle, C1) : le sélecteur compact du volet de session porte SA propre classe — hors de la liste masquée ci-dessus — avec la même mise en page que .dt-filters. La règle documentée ci-dessus n'est pas touchée. */\n.dt-session-nav { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }.dt-page[data-scope='session'] .dt-page-title h1 { flex: 1 1 auto; min-width: 0; }.dt-page[data-scope='session'] .dt-page-title > .dt-btn { margin-left: auto; }/* Volet de session en 314px : la colonne de statut de 112px de .dt-ticket presse le contenu à 190px, le nom du dépôt est forcément tronqué et les boutons passent à la ligne. Le volet passe en une seule colonne, le contenu de la colonne de statut rejoint la ligne de titre ; les blocs d’information secondaire (sous-titre, filtré) ne sont pas répétés. */.dt-page[data-scope='session'] .dt-ticket { grid-template-columns: minmax(0, 1fr); row-gap: 2px; padding: 9px 6px; }.dt-page[data-scope='session'] { padding: 18px 12px 0; }.dt-page[data-scope='session'] .dt-list { margin: 0; }.dt-page[data-scope='session'] .dt-row { padding: 8px 4px; }.dt-page[data-scope='session'] .dt-ticket-actions { flex-wrap: wrap; }.dt-page[data-scope='session'] .dt-page-head .dt-hint { display: none !important; }.dt-page[data-scope='session'] .dt-tag { display: none; }.dt-page[data-scope='session'] .dt-ticket-actions { gap: 4px; }/* Colonne étroite (largeur par défaut du volet de session) : le contrôle segmenté ne doit pas passer à la ligne caractère par caractère. .dt-segmented est un inline-grid ; dans un conteneur étroit, les colonnes sont comprimées à min-content et les libellés chinois se font couper en « 总/览 ». On passe en rangée horizontale + défilement horizontal : les libellés ne se coupent jamais. */\n@container (max-width: 520px) { .dt-segmented, .dt-choice-segment { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: thin; } .dt-segmented > *, .dt-choice-segment > * { flex: none; } .dt-segmented .dt-segment, .dt-choice-segment .dt-segment { padding: 0 10px; } .dt-page-head > div:first-child .dt-hint { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; } .dt-page-head .dt-toolbar { flex: 1 1 100%; margin-left: 0; justify-content: flex-start; gap: 6px; } .dt-toolbar .dt-search, .dt-toolbar .dt-input { flex: 1 1 100%; width: 100%; } .dt-stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; } .dt-stat { min-width: 0; } .dt-section:has(.dt-admission), .dt-section:has(.dt-table), .dt-modal-body:has(.dt-glossary) { overflow-x: auto; overscroll-behavior-x: contain; } .dt-admission th, .dt-glossary th:nth-child(-n+2), .dt-glossary td:nth-child(-n+2) { white-space: nowrap; } } /* Issue 155 : arène des onglets du panneau global. container-type: inline-size fait de l'arène le conteneur de requête ; à 480 px ou moins, la primitive native SegmentedTabs (conservée telle quelle) se replie sur plusieurs lignes au lieu de chevaucher. L'indicateur coulissant — qui suppose une grille sur une seule ligne — laisse sa place au fond de l'onglet sélectionné ; les libellés gardent leur largeur maximale (pas de troncature) et le focus reste visible. */ .dt-tabs-arena { container-type: inline-size; } @container (max-width: 480px) { .dt-tabs-arena > [role='tablist'] { display: flex; flex-wrap: wrap; gap: 4px; } .dt-tabs-arena > [role='tablist'] > span[aria-hidden='true'] { display: none; } .dt-tabs-arena > [role='tablist'] > [role='tab'] { flex: 1 1 auto; min-width: max-content; } .dt-tabs-arena > [role='tablist'] > [role='tab'][aria-selected='true'] { background: var(--dsw-alias-bg-layer-3); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3); } }\n/* Issue 145 : conteneur adaptable du « Type de suivi » — le composant DSH est conservé ; sous 430 px disponibles les deux libellés passent à la ligne sans défilement horizontal, au-dessus l'apparence large est inchangée. Mesures natives à confirmer dans DSH. */ .sa-fit-segmented { min-width: 0; max-width: 100%; } @container (max-width: 430px) { .sa-fit-segmented .dt-segmented { display: flex; flex-wrap: wrap; overflow-x: visible; max-width: none; } .sa-fit-segmented .dt-segmented > * { flex: 1 1 auto; } .sa-fit-segmented .dt-segment { white-space: normal; height: auto; min-height: 28px; padding: 4px 10px; } }\n";

    /** Accroche les styles portés au document ; une seule fois. */
    /**
     * 悬浮面板只保留「定位」用 inline style，视觉全部走 dt-* + token。
     * 以前这里是一整套自成体系的 inline style，和原生界面放一起能看出断层。
     */
    const DOCK_CSS = `
/* 目标会话选择器进入预览后，控件边界也须达到 3:1；只换官方 token，不提高豁免基线。 */
.dt-page .dt-select { border-color: var(--dsw-alias-label-tertiary); }
/* HoursField 多段：沿用官方 dt-hours 行与 dt-btn，只补 derived 纵向列表。 */
.sa-hours-list { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
/* Composer dock 入口：保留 20px derived 几何；交互色与焦点复用官方 dt-btn / ghost 规则。 */
.dt-btn.sa-orbit-trigger { display: inline-flex; align-items: center; justify-content: center; height: 20px; min-width: 20px; padding: 0 2px; margin: 0 2px; border: 0; border-radius: 6px; background: transparent; cursor: pointer; color: inherit; font: inherit; opacity: 1; }
.dt-btn.sa-orbit-trigger:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dt-btn.sa-orbit-trigger:active, .dt-btn.sa-orbit-trigger[aria-expanded='true'] { background: var(--dsw-alias-interactive-bg-active); }
/* 初始读取仍可点击；0.4 与官方 .dt-btn:disabled 同档，不再手写 0.45 inline。 */
.dt-btn.sa-orbit-trigger.is-loading { opacity: 0.4; }
/* 弹层：卡片 + 一行摘要 + 比例条，全部走 dt-* 与 --dsw-alias-* token（官方弹层的做法） */
/* dt-card 只有边框没有底色，弹层叠在聊天内容上会透字 —— 官方弹层是实心 layer-2 */
.sa-dock-panel { display: flex; flex-direction: column; gap: 0; padding: 0; overflow: hidden; border: 0.5px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); border-radius: 16px; font-size: 12px; line-height: 18px; max-width: calc(100vw - 16px); box-sizing: border-box; }
.sa-dock-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 14px 10px; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
.sa-dock-title { font-size: 13px; line-height: 20px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.sa-dock-metric { margin-left: auto; }
.sa-dock-bar { display: flex; gap: 2px; height: 2px; margin: 0; border-radius: 0; overflow: hidden; background: var(--dsw-alias-bg-module-platform); }
.sa-dock-bar > span { display: block; height: 100%; border-radius: 0; }
.sa-dock-bar > span[data-tone='ok'] { background: var(--dsw-alias-state-success-primary); }
.sa-dock-bar > span[data-tone='warn'] { background: var(--dsw-alias-border-l4); }
.sa-dock-bar > span[data-tone='err'] { background: var(--dsw-alias-state-error-primary); }
.sa-dock-rows { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0 6px 4px; max-height: 264px; overflow: auto; list-style: none; }
.sa-dock-row { display: flex; align-items: flex-start; gap: 8px; padding: 7px 8px; border-radius: 10px; }
.sa-dock-row:hover, .sa-dock-row:focus-within { background: var(--dsw-alias-interactive-bg-hover); }
.sa-dock-row > .dt-state-dot { margin-top: 5px; }
.sa-dock-body { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.sa-dock-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
/* DSH DisclosureRow 承载行头；sa-dock-* 只补 watcher 的多行详情与动作布局，不冒充官方类名。 */
.sa-dock-official-row { flex-direction: column; align-items: stretch; gap: 2px; }
.sa-dock-official-row .sa-dock-content { display: block; width: 100%; }
.sa-dock-official-row .sa-dock-name { flex: 0 1 auto; }
.sa-dock-official-row .sa-dock-body { margin-left: 22px; }
.sa-dock-session { flex: none; font-size: 11px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.sa-dock-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.sa-dock-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-tertiary); }
/* 最近唤醒的条目：仓库名与状态之后的第二行事实，比 sub 亮一档（客户最关心的一条） */
.sa-dock-wake { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); }
.sa-dock-err { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-state-error-primary); }
.sa-dock-actions { display: flex; flex: none; gap: 2px; opacity: 0; transition: opacity 120ms ease; }
.sa-dock-row:hover .sa-dock-actions, .sa-dock-row:focus-within .sa-dock-actions { opacity: 1; }
@media (hover: none) { .sa-dock-actions { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .sa-dock-actions { transition: none; } }
.sa-dock-empty { padding: 4px 14px 12px; color: var(--dsw-alias-label-tertiary); }
.sa-dock-foot { padding: 8px 14px 10px; border-top: 0.5px solid var(--dsw-alias-border-l3); color: var(--dsw-alias-label-secondary); }
`

    /**
     * 注入设计系统样式表。
     *
     * `force = true` 时**无条件重建**：弹层每次打开都调一次，用来兜住
     * 「宿主热重载 / 路由切换把 <head> 清掉」这种情况 —— 那时标签不在了，
     * 弹层就会变成一堆无样式裸文字（2026-11-03 真机复现过）。
     * 正常渲染路径用默认的幂等模式，只有"就快显示了"时才付出重建代价。
     */
    function ensurePortedCss(force) {
      try {
        if (!force) {
          const existing = document.getElementById('dsh-zhuli-ported-css')
          if (existing) return
        } else {
          const stale = document.getElementById('dsh-zhuli-ported-css')
          if (stale && stale.parentNode) stale.parentNode.removeChild(stale)
        }
        const style = document.createElement('style')
        style.id = 'dsh-zhuli-ported-css'
        style.textContent = PORTED_CSS + DOCK_CSS
        document.head.appendChild(style)
      } catch {}
    }

    // ── 官方 GUI 原语（移植自 dsh-superagent 的 src/client/controls.tsx + widgets.tsx）──
    // 类名沿用官方 `dt-*`，样式由上面的 PORTED_CSS 提供，所以视觉与官方一致。
    const ICON_PATHS = {
      // 以下 16×16 path 直接复用 home/dsh-ui-official/assets（官方 0.2.1-rc.5），不是照截图重画。
      'chevron-left': 'M10 4L6.70711 7.29289C6.31658 7.68342 6.31658 8.31658 6.70711 8.70711L10 12',
      'chevron-right': 'M6 12L9.29289 8.70711C9.68342 8.31658 9.68342 7.68342 9.29289 7.29289L6 4',
      'chevron-down': 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6',
      // derived：主库没有 chevron-up，按官方 chevron-down 做垂直镜像，仍是 16×16。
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

    // 直接复用的官方图标都是 16×16；其余 derived 图标仍是 24×24，不能混用 viewBox。
    const OFFICIAL_16 = new Set(['chevron-left', 'chevron-right', 'chevron-down', 'chevron-up', 'search', 'plus', 'clock', 'close', 'settings'])

    function Icon({ name, size = 16 }) {
      const value = ICON_PATHS[name] || ICON_PATHS.question
      const paths = Array.isArray(value) ? value : [value]
      return h('svg', {
        width: size, height: size, viewBox: OFFICIAL_16.has(name) ? '0 0 16 16' : '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      }, paths.map((d, index) => h('path', { key: index, d })))
    }

    const cx = (...names) => names.filter(Boolean).join(' ')

    // 安装版 Button 的真实 variant 映射：primary/ghost/outline/toolbar × md/sm，默认 ghost/md。
    // 业务的 link 没有官方同物：保留旧 dt-btn-link，不借 toolbar/ghost 自造映射。
    const HOST_BUTTON_VARIANTS = new Set(['primary', 'ghost', 'outline', 'toolbar'])

    function Btn({ variant = 'ghost', size = 'md', icon, children, className, ...rest }) {
      if (hostButton && HOST_BUTTON_VARIANTS.has(variant)) {
        // 只转发业务 className：旧 dt-btn + variant/size 会覆盖宿主主题，不能回填到官方路径。
        // type 默认 button，但显式 submit 等原生 props（含 ref）必须原样交给 DSH Button；key 仍由 React 管理。
        return h(hostButton, { type: 'button', ...rest, variant, size, icon, className }, children)
      }
      // className 必须最后合并：之前 ...rest 直接覆盖，导致 ConfirmButton 的删除按钮丢掉全部样式
      return h('button', { type: 'button', ...rest, className: cx('dt-btn', 'dt-btn-' + variant, 'dt-btn-' + size, className) },
        icon !== undefined ? h('span', { className: 'dt-btn-icon' }, icon) : null,
        children)
    }

    // 保留安装动作现有调用面；其它受支持 variant 也统一由 Btn 内的宿主分支委托，老宿主完整回退。
    const UpdateButton = hostButton || Btn

    function Tag({ tone = 'outline', title, className, children }) {
      if (hostTag) {
        const tag = h(hostTag, { tone, className }, children)
        // 官方 Tag 是静态只读组件，不收 title；只在确有提示时加无样式 wrapper，不丢原有悬停语义。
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
          // 焦点跟随：旧页签变成 tabIndex=-1 后，键盘用户会掉出 tablist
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
        // 官方 className 作用于唯一 wrapper；保留 dt-input 让现有 Field/Search 布局选择器继续命中。
        // icon 只交给官方渲染，ref 随 rest 交给官方 forwardRef，不能再包本地 span 或复刻 icon。
        return h(hostInput, { ...rest, icon, className: cx('dt-input', className) })
      }
      // 老宿主完整保留 superagent 同源结构；ref 与全部原生 input 属性仍落在真正的 input 上。
      return h('span', { className: 'dt-input' },
        icon !== undefined ? h('span', { className: 'dt-input-icon' }, icon) : null,
        h('input', { ...rest, className }))
    }

    function Toggle({ checked, onChange, label, id, disabled, title }) {
      if (hostSwitch) {
        const control = h(hostSwitch, { checked: !!checked, onChange, label, disabled, title })
        // 官方 Switch 不接收 id；仅用无样式 span 保留调用方 id，官方仍拥有 switch 语义与交互。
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

    // 官方 Section 还支持 hint（说明）与 action（右上角动作），我们之前只有 title/count。
    /**
     * 官方统计单元：数值强（`dt-stat-value`）+ 单位弱（caption）。
     * 面板总览的统计条与弹层顶部指标共用 —— 以前是两份渲染代码，
     * 改一处忘一处就会变成"同一页两种数字排版"。
     */
    function Stat({ value, unit, className, onClick, active }) {
      const cls = 'dt-stat' + (className ? ' ' + className : '') + (onClick ? ' dt-stat-btn' : '')
      const kids = [
        h('span', { className: 'dt-stat-value' }, String(value)),
        h('span', { className: 'dt-stat-unit' }, unit),
      ]
      // 可点的统计数字就是筛选入口（官方 rows 的做法）：点「异常」只看异常，再点一次取消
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

    /**
     * 第一次打开面板时的空态：官方那种「不是白屏，而是告诉你下一步做什么」。
     * 三步走完就能跑起来 —— 客户不用去翻 README。
     */
    function Onboarding({ onStart, sessionScope = false }) {
      // 空态是「引导」不是「表格」：① 不当列表符号，而是**步骤圆点 + 标题 + 说明**三件套。
      // 出图时看到「① 填一个仓库（owner/name，比如 …）」——列表符号和步骤号重复，说明文字又和标题挤在同一行。
      const steps = [
        [uiText('填一个仓库', 'Indiquez le dépôt à suivre'), uiText('owner/name，例如 MYCF711/dsh-session-superagent', 'GitHub : owner/name. GitLab : gitlab:groupe/projet.')],
        [uiText('填间隔', 'Choisissez l’intervalle entre les vérifications'), uiText('新手先填 300 秒（5 分钟）—— 默认 60 秒适合盯得紧的仓库，公开仓库容易撞限流', 'Pour commencer, choisissez 300 secondes (5 minutes). L’intervalle par défaut de 60 secondes permet un suivi plus rapproché, mais un dépôt public risque d’atteindre la limite de requêtes.')],
        [uiText('点「添加到当前会话」', 'Cliquez sur « Ajouter à la session actuelle »'), uiText('之后仓库有动静，这个会话就会被叫醒', 'La session sera réveillée en cas d’activité sur ce dépôt.')],
      ]
      return h('div', { className: 'dt-card sa-onboarding' },
        h('div', { className: 'dt-card-head' },
          h('span', { className: 'dt-card-title' }, uiText('三步让这个会话开始盯办', 'Suivre un dépôt depuis cette session en trois étapes'))),
        h('ol', { className: 'dt-steps' },
          steps.map(([title, detail], index) => h('li', { key: title, className: 'dt-step' },
            h('span', { className: 'dt-step-num', 'aria-hidden': 'true' }, String(index + 1)),
            h('div', { className: 'dt-step-body' },
              h('span', { className: 'dt-step-title' }, title),
              h('span', { className: 'dt-step-detail' }, detail))))),
        h('div', { className: 'dt-actions' },
          h(Btn, { variant: 'primary', icon: h(Icon, { name: 'plus' }), onClick: onStart }, uiText('去添加第一条', 'Ajouter mon premier suivi'))),
        sessionScope
          // 会话右栏不渲染分区页签（314px 放不下），「触发」页只在左侧完整面板可达 ——
          // 在这里指路到不存在的页签等于引导失效（test/client.test.mjs 有断言盯着）。
          ? h(Hint, null, uiText('想先看看效果？勾上「仅观察」，并把「间隔」调大：它只记录本会唤醒哪几条，不会真打扰你。', 'Pour faire un essai, cochez « Observation seule » et augmentez l’intervalle. SuperAgent note les éléments qui auraient déclenché un réveil, sans réveiller la session.'))
          : h(Hint, null, uiText('想先看看效果？在「触发」页勾上「仅观察」：它只记录本会唤醒哪几条，不会真打扰你。', 'Pour faire un essai, cochez « Observation seule » dans l’onglet « Déclencheurs ». SuperAgent note les éléments qui auraient déclenché un réveil, sans réveiller la session.')))
    }

    /** 官方 DisclosureRow 承载过滤清单；缺导出时完整保留本地键盘与焦点行为。 */
    function CollapsibleList({ title, items }) {
      const [open, setOpen] = useState(false)
      // 字符串仍是兼容调用面；结构化记录带独立摘要、正文和稳定 key，避免先压平而丢失来源。
      const summaryOf = (item) => item && typeof item === 'object' && 'summary' in item ? item.summary : item
      const contentOf = (item) => item && typeof item === 'object' && 'content' in item ? item.content : item
      const rowProps = {
        title: title + uiText('（', ' (') + items.length + uiText('）', ')'),
        open, onToggle: () => setOpen((current) => !current),
        icon: h(Icon, { name: 'question', size: 14 }),
        collapsedContent: h('span', { className: 'dt-hint' }, items[0] ? String(summaryOf(items[0])).slice(0, 40) : ''),
      }
      return h(hostCollapsibleRow || DisclosureRow,
        hostCollapsibleRow ? { ...rowProps, expandable: true, expandOnRowClick: true } : rowProps,
        h('ul', { className: 'dt-plain-list' },
          items.map((item, index) => h('li', {
            key: item && typeof item === 'object' && item.key !== undefined ? item.key : index,
          }, contentOf(item)))))
    }

    /** DSH Pill：active 有定义时才是 toggle；无 active 的 onClick 只是动作，静态则无 onClick。 */
    function Pill({ active, className, onClick, children, ...rest }) {
      if (hostPill) {
        // 官方没有 aria-pressed；只给真正的 toggle 补齐，清除等普通动作不得误报 pressed=false。
        return h(hostPill, {
          ...rest, active, className, onClick,
          'aria-pressed': onClick && active !== undefined ? !!active : undefined,
        }, children)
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
    function SegmentedControl({ id, options, value, onChange, label, disabled }) {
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

    /** 官方 DisclosureRow：折叠行的标准写法（Enter / 空格可切换，带 aria-expanded）。 */
    function DisclosureRow({ icon, title, open, onToggle, collapsedContent, bodyId, busy = false, disabled = false, children }) {
      const content = Array.isArray(children) && children.length === 1 ? children[0] : children
      const unavailable = Boolean(busy || disabled)
      return h('div', { className: 'dt-disclosure', 'data-open': open ? 'true' : undefined },
        h('div', {
          className: 'dt-disclosure-row', role: 'button', tabIndex: unavailable ? -1 : 0, 'aria-expanded': !!open,
          'aria-controls': bodyId,
          'aria-disabled': unavailable,
          'aria-busy': busy ? 'true' : undefined,
          'aria-label': busy && typeof title === 'string' ? title + uiText('（保存中，暂不可开合）', ' (enregistrement en cours : impossible de déplier ou de replier la section)') : undefined,
          onClick: () => { if (!unavailable) onToggle() },
          onKeyDown: (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            // 长按只认第一次；busy/disabled 也必须在本层拦截，不能依赖调用方静默吞掉。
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

    // 本地气泡的 id 序号：同一 trigger 反复开合复用同一个 id，trigger 才能稳定用 aria-describedby 指向它。
    // 用 ref 而不是新增 state，避免打乱父组件按位置取值的 hook 队列。
    let fallbackTipSerial = 0
    /** 无 DSH Tooltip 时完整保留原实现；补上 Escape 关闭与 trigger↔tooltip 关联（W15）。 */
    function FallbackInfoTip({ text, icon = 'question', warn }) {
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
          // 只有气泡真的在 DOM 里才关联；关闭时同步清掉，读屏不会指向已消失的节点。
          'aria-describedby': open ? tipId : undefined,
          onClick: () => setOpen(!open), onBlur: () => setOpen(false),
          onKeyDown: (event) => {
            if (event.key !== 'Escape' || !open) return
            // 键盘约定：Escape 只关气泡，焦点留在 trigger 上（不能 blur 掉）。
            event.preventDefault()
            setOpen(false)
          },
        }, h(Icon, { name: icon, size: 14 })),
        open ? h('span', {
          id: tipId, className: 'dt-tooltip', role: 'tooltip',
          style: { position: 'absolute', bottom: '130%', left: 0, visibility: 'visible' },
        }, text) : null)
    }

    // 保持 InfoTip({text,icon,warn}) 调用面；静态分支不会在组件生命周期内改变 hooks 顺序。
    function InfoTip(props) {
      return hostTooltip ? h(hostTooltip, props) : h(FallbackInfoTip, props)
    }

    const Hint = ({ children }) => h('p', { className: 'dt-hint' }, children)

    // ── L84c WatcherForm：新增与行内编辑共用的一份字段 schema 与草稿控件 ──
    // 这里刻意不引入 DSH InlineEditor：watcher 是多字段表单，不是单文本编辑器。
    const AUTHOR_LIST_PLACEHOLDER = localizedDefinition(() => (uiText('GitHub 登录名，逗号分隔，留空 = 谁都算', 'Identifiants GitHub séparés par des virgules. Laissez vide pour accepter tous les auteurs.')))
    const PRIORITY_LABEL = localizedDefinition(() => (uiText('优先级（在「单次最多唤醒条数」内先挑谁）', 'Éléments à traiter en priorité si la limite par réveil est atteinte')))
    // PR 响应监控：watchKind 决定后面三项显不显示，所以必须进初值 ——
    // 否则新建表单的分段控件没有选中项（两个都不亮），dirty 比较也会漏掉这个键。
    const CREATE_WATCHER_VALUES = {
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
    // ack 默认值来自 /state.defaultAckLabels（issue #11）；老服务端没有这个字段时仍回落旧字面量。
    const ACK_LABEL_FALLBACK = { github: '主理鱼:已处理', gitlab: '主理鱼:已处理', gitee: '主理鱼-已处理' }
    const ackLabelFallback = (watcher, defaults) => {
      const repo = String(watcher?.repo || '').trim()
      const prefix = repo.match(/^(github|gitlab|gitee)\s*[:：]|^https?:\/\/(?:[a-z0-9.-]+\.)?(github|gitlab|gitee)\.com\//i)
      const inferred = (prefix?.[1] || prefix?.[2] || 'github').toLowerCase()
      const provider = Object.hasOwn(ACK_LABEL_FALLBACK, watcher?.provider) ? watcher.provider : inferred
      const fromState = defaults && typeof defaults[provider] === 'string' ? defaults[provider].trim() : ''
      return fromState || ACK_LABEL_FALLBACK[provider]
    }
    const watcherValuesFrom = (watcher, ackDefaults) => ({
      repo: watcher.repo || '',
      // 服务端用 kind: 'pr' 表示 PR 响应监控（老 watcher 没有这个字段 → issue）。
      watchKind: watcher.kind === 'pr' ? 'pr' : 'issue',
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
    const watcherSameValue = (left, right) => String(left ?? '') === String(right ?? '')
    const watcherDirty = (value, snapshot) => Object.keys(snapshot || {}).some((key) => !watcherSameValue(value && value[key], snapshot[key]))

    // L’ordre label/hint/note/control n’est déclaré qu’une seule fois ici ; les deux points d’appel ne fournissent que les valeurs et les callbacks.
    // Issue #97 : rubriques du sélecteur compact du volet de session — la vue d'ensemble
    // (suivis) puis les cinq vues modulaires annoncées par la documentation. Les valeurs
    // « modular:<rubrique » sont portées par l'état tab existant (aucun état racine de plus).
    const SESSION_SECTIONS = localizedDefinition(() => ([
      ['overview', uiText('总览', 'Vue d’ensemble')],
      ['modular:records', uiText('工单', 'Tickets')],
      ['modular:execution', uiText('执行', 'Exécution')],
      ['modular:health', uiText('健康', 'Santé')],
      ['modular:outbox', uiText('发送箱', 'Boîte d’envoi')],
      ['modular:draft', uiText('草稿', 'Brouillon')],
    ]))
    const WATCHER_FIELD_SCHEMA = localizedDefinition(() => ([
      { key: 'repo', label: uiText('仓库', 'Dépôt'), kind: 'text', modes: ['create'], required: true, placeholder: uiText('owner/name，或 gitee:owner/name', 'owner/name, gitlab:groupe/projet ou gitee:owner/name') },
      // Surveillance des réponses PR (task 6) : le type suit le dépôt, donc pas « advanced » ; les trois derniers champs n’apparaissent que pour le type PR.
      { key: 'watchKind', label: uiText('监控类型', 'Type de suivi'), kind: 'segmented', options: [
        // 两条路的语义完全不同：左边是「别人提给我们、我们来处理」，右边是「我们提给别人、等别人回」。
        // 只写 Issue / PR 会让人以为右边是「监控仓库里的 PR」，实际正好相反。
        { value: 'issue', label: uiText('收到的 Issue/PR', 'Tickets et pull requests reçus') },
        { value: 'pr', label: uiText('对外发出的 PR', 'Pull requests envoyées') },
      ] },
      { key: 'audit', label: uiText('审计', 'Audit'), kind: 'switch', when: (value) => value.watchKind === 'pr', hint: uiText('修改后先自审一遍再提交', 'Relire les modifications avant de les soumettre.') },
      { key: 'adversarialAudit', label: uiText('对抗性审计', 'Audit contradictoire'), kind: 'switch', when: (value) => value.watchKind === 'pr', hint: uiText('专门挑刺：假设这段代码一定有 bug', 'Chercher les défauts en partant du principe que le code contient un bug.') },
      { key: 'auditMode', label: uiText('执行方式', 'Mode d’exécution'), kind: 'segmented', when: (value) => value.watchKind === 'pr', options: [
        { value: 'inline', label: uiText('当前会话', 'Session actuelle') },
        { value: 'subagent', label: uiText('子代理', 'Sous-agent') },
      ], disabledWhen: (value) => !value.audit && !value.adversarialAudit },
      { key: 'intervalSec', label: uiText('间隔（秒）', 'Intervalle (secondes)'), kind: 'number', min: 30, max: 3600, required: true, hint: uiText('多长时间检查一次这个仓库，最小 30 秒', 'Délai entre deux vérifications du dépôt : 30 secondes minimum.') },
      { key: 'labels', label: uiText('只处理这些标签', 'Étiquettes à inclure'), kind: 'text', placeholder: uiText('逗号分隔，留空 = 全部', 'Séparez les étiquettes par des virgules. Laissez vide pour tout inclure.') },
      { key: 'ignoreLabels', label: uiText('排除这些标签', 'Étiquettes à exclure'), kind: 'text', placeholder: uiText('逗号分隔，留空 = 不排除', 'Séparez les étiquettes par des virgules. Laissez vide pour ne rien exclure.'), hint: uiText('命中任意一个就跳过，优先级高于上面的白名单', 'Les éléments portant au moins une de ces étiquettes sont ignorés, même s’ils portent aussi une étiquette à inclure.') },
      { key: 'allowAuthors', label: uiText('只理这些人提的', 'Limiter le suivi à ces auteurs'), kind: 'text', placeholder: AUTHOR_LIST_PLACEHOLDER(), hint: uiText('不在名单里的人提的 issue/PR 不会叫醒你（Gitee 也可以填）', 'Les tickets et les pull requests des autres auteurs ne réveillent pas la session. Vous pouvez aussi indiquer des identifiants Gitee.') },
      { key: 'activeHours', label: uiText('活跃时段', 'Plages horaires'), kind: 'hours', hint: uiText('可添加多段；只在任一时段内唤醒，窗口外只攒条目，不打扰', 'Vous pouvez ajouter plusieurs plages. En dehors de ces horaires, les éléments sont mis en attente sans réveiller la session.') },
      { key: 'goal', label: uiText('目标/规则', 'Objectif ou règles'), kind: 'text', placeholder: uiText('可选，会附在唤醒消息里', 'Facultatif. Ce texte sera joint au message de réveil.') },
      { key: 'ackLabel', label: uiText('已处理标签', 'Étiquette des éléments traités'), kind: 'text',
        placeholder: (defaults, value) => ackLabelFallback({ repo: value.repo, provider: defaults.provider }, defaults.ackLabels),
        hint: uiText('watch_ack 会把同名标签打到 issue/PR 上；改名字等于换一套已处理标记', 'watch_ack applique cette étiquette aux issues traitées. Pour le suivi des commentaires d’une PR ou d’une MR, utilisez watch_pr_ack.') },
      { key: 'onlyAssigned', label: uiText('只看已指派', 'Éléments attribués uniquement'), kind: 'switch', hint: uiText('只处理已指派给人的条目', 'Ne traiter que les éléments déjà attribués à quelqu’un.') },
      { key: 'onlyNewComments', label: uiText('只看新评论', 'Nouveaux commentaires uniquement'), kind: 'switch', when: (value) => value.watchKind !== 'pr', hint: uiText('只有 discussion 或 PR review 新评论才唤醒；push、改标签不唤醒。「评论优先」只调整排序，不过滤。', 'Seuls les nouveaux commentaires de discussion ou de revue de pull request réveillent la session. Les envois de commits et les changements d’étiquette ne la réveillent pas. L’option « Priorité aux commentaires » change l’ordre sans filtrer les éléments.') },
      { key: 'assignee', label: uiText('只看指派给谁', 'Limiter aux éléments attribués à'), kind: 'text', when: (value) => !!value.onlyAssigned, placeholder: uiText('GitHub 登录名，留空 = 只要有指派就行', 'Identifiant GitHub. Laissez vide pour inclure tous les éléments attribués.') },
      { key: 'observe', label: uiText('仅观察', 'Observation seule'), kind: 'switch', hint: uiText('仅观察（只记录本会唤醒哪几条，不真唤醒）', 'Enregistre les éléments qui auraient déclenché un réveil, sans réveiller la session.') },
      // PR 守不做隔离执行：worktree 要建在本地仓库里，而 PR 在别人仓库，建出来的树没用。
      // 所以这四个控件在「对外发出的 PR」类型下整个不渲染（2026-11-13 review B7）。
      { key: 'isolated', label: uiText('隔离执行', 'Exécution isolée'), kind: 'switch', when: (value) => value.watchKind !== 'pr', hint: ISOLATED_HINT() },
      { key: 'batchLimit', label: uiText('单次最多唤醒条数', 'Nombre maximal d’éléments par réveil'), kind: 'number', advanced: true, min: 1, max: 20, placeholder: (defaults) => String(defaults.batchLimit ?? 5) + uiText('（1-20）', ' (1–20)') },
      { key: 'maxWakesPerHour', label: uiText('每小时最多唤醒次数', 'Réveils par heure pour ce suivi (maximum)'), kind: 'number', advanced: true, min: 1, max: 60, placeholder: (defaults) => String(defaults.maxWakesPerHour ?? 6) + uiText('（1-60）', ' (1–60)') },
      { key: 'sessionMaxWakes', label: uiText('这条会话每小时最多被唤醒', 'Réveils par heure pour cette session (maximum)'), kind: 'number', advanced: true, min: 1, max: 60, placeholder: (defaults) => String(defaults.sessionMaxWakes ?? 12) + uiText('（1-60）', ' (1–60)'), hint: uiText('跨所有守累计：守 5 个仓库时，光有单守上限挡不住叠加', 'Cette limite couvre tous les suivis de la session. Si vous suivez 5 dépôts, les réveils de chaque suivi s’additionnent.') },
      { key: 'priority', label: PRIORITY_LABEL(), kind: 'priority', advanced: true, hint: uiText('全部关掉时按 GitHub 的「最近更新」顺序处理', 'Si toutes les priorités sont désactivées, les éléments suivent l’ordre de GitHub : les plus récemment mis à jour en premier.') },
      { key: 'workdir', label: uiText('隔离工作目录', 'Répertoire de travail isolé'), kind: 'text', advanced: true, when: (value) => value.watchKind !== 'pr' && !!value.isolated, placeholder: uiText('绝对路径，留空 = 当前工作目录', 'Chemin absolu. Laissez vide pour utiliser le répertoire de travail actuel.') },
      { key: 'isolateKeepDays', label: uiText('隔离区保留天数', 'Conservation des espaces isolés (jours)'), kind: 'number', advanced: true, when: (value) => value.watchKind !== 'pr' && !!value.isolated, min: 1, max: 30, placeholder: (defaults) => String(defaults.isolateKeepDays ?? 3) + uiText('（1-30）', ' (1–30)'), hint: uiText('每次唤醒前回收这个天数之前的一次性工作区；留空用默认天数', 'Avant chaque réveil, les espaces de travail temporaires plus anciens que ce délai sont supprimés. Laissez vide pour utiliser le délai par défaut.') },
      { key: 'maxIsolated', label: uiText('最多保留几个隔离区', 'Nombre maximal d’espaces isolés à conserver'), kind: 'number', advanced: true, when: (value) => value.watchKind !== 'pr' && !!value.isolated, min: 1, max: 50, placeholder: uiText('5（1-50）', '5 (1–50)'), hint: uiText('天数之外的第二道线：超出就回收最旧的（不影响正在用的那个）', 'Cette limite complète le délai de conservation. Si elle est dépassée, les espaces les plus anciens sont supprimés, sauf celui en cours d’utilisation.') },
    ]))

    /** DOM du Field de superagent : le label et l’InfoTip sont des nœuds frères, le contrôle reçoit le même identifiant unique.
     * issue 156 : `help` est la consigne de saisie permanente — rendue sous le contrôle avec le
     * jeton de texte normal, et le contrôle y est relié par aria-describedby. Le placeholder seul
     * disparaît dès la saisie et son contraste mesuré (1,26:1 en clair) le rendait illisible. */
    let watcherFieldSerial = 0
    function Field({ id, label, hint, note, help, children }) {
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
      const control = bare && helpId
        ? { ...bare, props: { ...bare.props, 'aria-describedby': bare.props['aria-describedby'] || helpId } }
        : bare
      return h('div', { className: 'dt-field' },
        h('span', { className: 'dt-field-head' },
          h('label', { htmlFor: fieldId }, label),
          hint ? h(InfoTip, { text: hint }) : null),
        control,
        helpId ? h('small', { className: 'dt-field-help', id: helpId }, help) : null,
        note ? h('small', null, note) : null)
    }

    /** superagent Fields：保存期间由原生 fieldset 统一禁用所有字段。 */
    function Fields({ disabled, children }) {
      return h('fieldset', { className: 'dt-fieldset', disabled: !!disabled }, children)
    }

    /** superagent SaveBar 的精简草稿状态：clean 不挂载，dirty/busy/error 才挂载。 */
    function SaveBar({ dirty, busy, error, disabled, onDiscard, onSave, saveLabel = uiText('保存', 'Enregistrer'), discardLabel = uiText('放弃', 'Abandonner'), status, busyLabel = uiText('保存中…', 'Enregistrement…') }) {
      if (!dirty && !busy && !error) return null
      return h('div', { className: 'dt-savebar' },
        error
          ? h('p', { className: 'dt-error', role: 'alert' }, error)
          : h('p', { className: 'dt-hint', 'aria-live': 'polite' }, status || (busy ? busyLabel : uiText('未保存', 'Modifications non enregistrées'))),
        h(Btn, { size: 'sm', variant: 'ghost', 'aria-label': discardLabel, disabled: !dirty || !!busy || !!disabled, onClick: onDiscard }, discardLabel),
        h(Btn, { size: 'sm', variant: 'primary', type: 'submit', 'aria-label': busy ? busyLabel : saveLabel, disabled: !dirty || !!busy || !!disabled, onClick: onSave }, busy ? busyLabel : saveLabel))
    }

    /**
     * SaveBar 消失后只在焦点仍属于这张表单时归还；用户已移到其它存活控件就不抢。
     * 编辑保存会卸载整个 form，所以 opener 在提交前捕获；新增/放弃则回首个可编辑控件。
     */
    function restoreSaveBarFocus({ form, saveBar, opener, wasFocused = false, shouldRestore }) {
      if (typeof document === 'undefined') return
      const active = document.activeElement
      const inSaveBar = (node) => Boolean(node && saveBar && typeof saveBar.contains === 'function' && saveBar.contains(node))
      const lost = (node) => !node || node === document.body || node.isConnected === false
      if (!inSaveBar(active) && !wasFocused) return
      setTimeout(() => {
        const current = document.activeElement
        if (!inSaveBar(current) && !lost(current)) return
        if (typeof shouldRestore === 'function' && !shouldRestore()) return
        // busy=true 时 input 仍 disabled；必须等 finally 与 React commit 后再找可编辑控件。
        const target = opener && opener.isConnected !== false
          ? opener
          : form && form.isConnected !== false && typeof form.querySelector === 'function'
            ? form.querySelector('input:not(:disabled), textarea:not(:disabled), select:not(:disabled)')
            : null
        if (!target || target.isConnected === false || typeof target.focus !== 'function') return
        try { target.focus({ preventScroll: true }) } catch { try { target.focus() } catch {} }
      }, 0)
    }

    /** derived HoursField：每段两个原生时间控件；多段直接由 value 推导，不新增 hook。 */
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
        'aria-label': uiText('添加时段', 'Ajouter une plage horaire'),
        onClick: () => onChange([serialize(rows), '09:00-10:00'].filter(Boolean).join(',')),
      }, uiText('添加时段', 'Ajouter une plage horaire'))
      const renderRow = (row, index) => {
        const startId = index === 0 ? id : id ? id + '-' + (index + 1) + '-start' : undefined
        const endId = index === 0 ? (id ? id + '-end' : undefined) : id ? id + '-' + (index + 1) + '-end' : undefined
        const label = multiple ? uiText('第 ', 'Plage horaire ') + (index + 1) + uiText(' 段', ' — ') : ''
        const overnight = Boolean(row.start && row.end && row.end <= row.start)
        return [
          h('input', {
            id: startId, type: 'time', className: 'dt-time', value: row.start,
            'aria-label': label + uiText('起始时间', 'Heure de début'), disabled,
            onChange: (event) => write(index, event.target.value, row.end || '23:00'),
          }),
          h('span', { className: 'dt-hours-sep' }, '→'),
          h('input', {
            id: endId, type: 'time', className: 'dt-time', value: row.end,
            'aria-label': label + uiText('结束时间', 'Heure de fin'), disabled,
            onChange: (event) => write(index, row.start || '09:00', event.target.value),
          }),
          multiple
            ? h('button', {
              type: 'button', className: 'dt-btn dt-btn-sm dt-btn-ghost', disabled,
              'aria-label': uiText('删除第 ', 'Supprimer la plage horaire ') + (index + 1) + uiText(' 段', ' de la liste'),
              onClick: () => onChange(serialize(rows.filter((_, rowIndex) => rowIndex !== index))),
            }, uiText('删除', 'Supprimer'))
            : value
              ? h('button', {
                type: 'button', className: 'dt-btn dt-btn-sm dt-btn-ghost', disabled,
                onClick: () => onChange(''),
              }, uiText('全天', 'Toute la journée'))
              : h('span', { className: 'dt-hours-hint' }, uiText('留空 = 全天', 'Laissez vide pour couvrir toute la journée.')),
          overnight ? h('span', { className: 'dt-hours-hint' }, uiText('跨夜窗口', 'Fin le lendemain')) : null,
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
        ['priorityReopened', uiText('重开优先', 'Priorité aux éléments rouverts'), uiText('被重开的排最前', 'Placer les éléments rouverts en tête.')],
        ['priorityComments', uiText('评论优先', 'Priorité aux commentaires'), uiText('只排序：有人在等回应的靠前，不过滤其它更新', 'Faire passer en premier les éléments en attente d’une réponse, sans exclure les autres mises à jour.')],
        ['priorityLabels', uiText('标签优先', 'Priorité aux éléments étiquetés'), uiText('带标签的靠前', 'Faire passer en premier les éléments qui portent une étiquette.')],
        ['priorityUnassigned', uiText('未认领优先', 'Priorité aux éléments non attribués'), uiText('没人认领的靠前（默认关：这是我们的判断，不是规则）', 'Faire passer en premier les éléments que personne n’a pris en charge. Ce choix est facultatif et désactivé par défaut.')],
        ['priorityStale', uiText('积压优先', 'Priorité aux éléments en attente'), uiText('躺了 30 天以上的靠前（默认关，只展示）', 'Faire passer en premier les éléments en attente depuis au moins 30 jours. Option désactivée par défaut, sans effet au-delà de l’affichage.')],
      ]
      return h('div', { className: 'dt-actions' },
        h('div', { className: 'dt-field-head' }, h('span', null, PRIORITY_LABEL()),
          h(InfoTip, { text: uiText('全部关掉时按 GitHub 的「最近更新」顺序处理', 'Si toutes les priorités sont désactivées, les éléments suivent l’ordre de GitHub : les plus récemment mis à jour en premier.') })),
        h('div', { className: 'dt-actions' }, items.map(([key, label, hint]) => h('div', { className: 'dt-switch-row', key },
          h('div', { className: 'dt-field-head' }, h('span', null, hint)),
          h(Toggle, { id: idPrefix + '-' + key, checked: key === 'priorityUnassigned' || key === 'priorityStale' ? value[key] === true : value[key] !== false,
            onChange: (next) => onChange(key, next), label, disabled })))))
    }

    function WatcherForm({ mode = 'edit', idPrefix = 'watcher', value, snapshot, defaults = {}, disabled = false,
      onChange, onSave, onDiscard, submitLabel = uiText('保存', 'Enregistrer'), sessionId, targetControl = null }) {
      const [advancedOpen, setAdvancedOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const busyRef = useRef(false)
      const formRef = useRef(null)
      const formFocusedRef = useRef(false)
      const values = value || {}
      const opening = snapshot || values
      const dirty = watcherDirty(values, opening)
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
        // 原生点击保存时仍执行 constraints；测试桩没有 form，直接走同一提交函数。
        const form = event && event.currentTarget && event.currentTarget.form
        if (form && typeof form.checkValidity === 'function' && !form.checkValidity()) {
          if (typeof form.reportValidity === 'function') form.reportValidity()
          const invalid = typeof form.querySelector === 'function' ? form.querySelector(':invalid') : null
          if (invalid && typeof invalid.focus === 'function') invalid.focus()
          return false
        }
        if (busyRef.current || disabled || (mode === 'edit' && !dirty)) return false
        if (mode === 'create' && (!sessionId || !String(values.repo || '').trim())) return false
        const focus = captureFocus()
        busyRef.current = true
        setBusy(true)
        setError(null)
        try {
          const result = await onSave(values)
          if (result === false) throw new Error(uiText('保存失败，请重试', 'Impossible d’enregistrer les modifications. Réessayez.'))
          restoreSaveBarFocus(focus)
          return result
        } catch (failure) {
          setError(String((failure && failure.message) || failure || uiText('保存失败，请重试', 'Impossible d’enregistrer les modifications. Réessayez.')))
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
        // 统一算一次：busy/disabled 是整表语义，disabledWhen 是字段自己的规则，两者取或。
        // 以前三处各写一遍 `busy || disabled` —— 加第四种控件时漏一处就静默可点。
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
          const field = h(Field, { key: spec.key, id, label: spec.label, hint: spec.hint, note: spec.note },
            h(SegmentedControl, {
              id, label: spec.label, options: spec.options, value: values[spec.key],
              disabled: specDisabled, onChange: (next) => change(spec.key, next),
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
            placeholder: placeholderText,
            disabled: specDisabled,
            onChange: (event) => change(spec.key, event.target.value),
          })
        // issue 156 : la consigne du placeholder (séparateurs, sens d'un champ vide, format
        // attendu) devient une aide permanente, reliée au contrôle par aria-describedby.
        // Les champs hours ont leurs propres libellés internes — pas de placeholder dédié.
        return h(Field, { key: spec.key, id, label: spec.label, hint: spec.hint, note: spec.note,
          help: spec.kind === 'hours' ? undefined : placeholderText }, control)
      }
      const basic = WATCHER_FIELD_SCHEMA().filter((spec) => !spec.advanced).map(renderField)
      const advanced = WATCHER_FIELD_SCHEMA().filter((spec) => spec.advanced).map(renderField)
      const collapsedAdvanced = h('span', { className: 'dt-row-meta' },
        // 标题也要按类型分流：PR 守没有隔离配置，标题再写「隔离保留策略」就是误导
        // （2026-11-13 真实 Chromium 复验 B7 最后一处）。
        h('span', { className: 'dt-hint' },
          values.watchKind === 'pr' ? uiText('限额与优先级', 'Limites et priorités') : uiText('限额、优先级与隔离保留策略', 'Limites, priorités et conservation des espaces isolés')),
        // 收起时只展示默认值摘要，不挂载高级 input；默认值仍来自 /state.defaults。
        // `when` 必须和 renderField 走同一套判断：只按 advanced+number 过滤时，
        // 真正的高级 input 已经被隐藏，摘要却仍把「隔离区保留天数 / 最多保留几个隔离区」
        // 显示出来（2026-11-13 真实 Chromium 复验 B7 遗漏）。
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
        onFocusCapture: () => { formFocusedRef.current = true },
        onBlurCapture: (event) => {
          const next = event.relatedTarget
          // disabled 让当前控件失焦时 relatedTarget 可能为空；保存 pending 不应因此丢掉回焦资格。
          if ((!next || !event.currentTarget.contains(next)) && !(busyRef.current && !next)) formFocusedRef.current = false
        },
      },
        typeof targetControl === 'function' ? targetControl(busy) : targetControl,
        h(Fields, { disabled: busy || disabled },
          basic,
          h(DisclosureRow, {
            icon: h(Icon, { name: 'settings' }), title: uiText('高级设置', 'Réglages avancés'), open: advancedOpen,
            busy, disabled,
            onToggle: () => { if (!busyRef.current && !busy && !disabled) setAdvancedOpen((current) => !current) },
            collapsedContent: collapsedAdvanced, bodyId: idPrefix + '-advanced-body',
          }, h('div', { className: 'dt-disclosure-body' }, advanced))),
        h(SaveBar, { dirty, busy, error, disabled, onDiscard: discard, onSave: submitFromClick, saveLabel: submitLabel }),
        // 新建空白表单也要给入口；开始输入后由 SaveBar 接管，不在屏幕上重复两个提交按钮。
        mode === 'create' && !dirty && !busy && !error
          ? h('div', { className: 'dt-actions' }, h(Btn, {
            variant: 'primary', icon: h(Icon, { name: 'plus' }), type: 'submit', onClick: submitFromClick,
            'aria-label': submitLabel, disabled: disabled || !String(values.repo || '').trim(),
          }, submitLabel))
          : null)
    }

    function KeyValues({ rows }) {
      // 与官方 widgets.tsx 一致：每对 dt/dd 都由 display:contents 行容器包裹。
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

    // 模块化房间只复用现有 Section/Btn/KeyValues/TicketLine 结构；动作由宿主数据层注入，
    // 浏览器视图不自行臆造 HTTP 路径。未知计数必须显式写“未知”，不能用 || 0 吞掉 null。
    const MODULAR_VIEW_TEXT = {
      zh: {
        tab: '房间', records: 'Ticket records', execution: '当前执行', health: '部署与健康', outbox: 'Outbox', draft: '草稿',
        unknown: '未知', none: '无', yes: '是', no: '否', all: '全部', filterEmpty: '当前筛选没有 Ticket。',
        searchPlaceholder: '搜索仓库 / 编号 / 标题', clearSearch: '清空搜索',
        // Issue 147 : le titre de la forge comme libellé principal ; repli lisible des anciens tickets.
        internalId: '内部标识符', repository: '仓库', number: '编号', ordinal: 'Ticket',
        total: '总数', open: '待接单', assigned: '执行中', waiting: '等待', ended: '已结束',
        currentTicket: '当前 Ticket', assignment: 'Assignment', session: '会话', running: '运行中', queued: '排队',
        active: '活跃 Ticket', maxWorkers: 'worker 上限', paused: '已暂停', status: '状态', stateDir: '状态目录', problem: '问题',
        pending: '待发送', sending: '发送中', sent: '已发送', failed: '失败', gone: '已失效',
        attempts: '尝试', history: '历史', resumes: '恢复次数', workdir: '工作目录',
        createdAt: '创建时间', updatedAt: '更新时间', endedAt: '结束时间', endReason: '结束原因',
        recordsUnknown: 'Ticket records 未知。', recordsEmpty: '没有 Ticket records。',
        // Issue 149 : première utilisation — le panneau explique quand arrivent les tickets.
        firstRunRecords: '还没有 Ticket。Ticket 会在某个跟踪的仓库出现新活动时到来 —— 到「触发」页添加第一个跟踪。',
        openTriggers: '打开触发器',
        firstRunDraft: '第一个 Ticket 到来后会出现草稿。',
        executionUnknown: '当前执行未知。', executionEmpty: '当前没有执行。',
        executionIntro: '这里显示当前 Ticket、执行 Assignment 与 worker 负载；停止的是当前 Ticket，不是全局暂停。',
        executorRunning: '执行器运行中', processingPaused: 'worker 执行已暂停', executionIdle: '当前没有执行',
        pauseProcessing: '暂停 worker', resumeProcessing: '恢复 worker', pauseMessage: '只暂停或恢复新的 worker 自动执行；inline 会话的既有唤醒规则不变。',
        openSession: '打开 Session',
        healthUnknown: '健康项未知。', healthEmpty: '没有健康项。',
        outboxUnknown: 'Outbox 未知。', outboxEmpty: 'Outbox 为空。', draftUnknown: '草稿未知。',
        back: '返回 Ticket records', identifiers: '标识与执行信息',
        resume: '恢复', stop: '停止', flush: '发送 Outbox', save: '保存草稿', clear: '清空草稿',
        confirm: '确认', cancel: '取消', resumeTitle: '恢复 Ticket', stopTitle: '停止 Ticket',
        resumeMessage: (id) => '确定要恢复 ' + id + ' 吗？恢复后仍需等待新的执行分派。',
        stopMessage: (id) => '确定要停止 ' + id + ' 吗？当前执行会结束。',
        draftValue: '草稿内容', revision: 'revision', phase: '阶段', dirty: '已有修改', unsaved: '未保存',
        discard: '放弃修改', saving: '保存中…', saveFailed: '保存失败，草稿仍保留在本地。',
        clearFailed: '清空失败，草稿仍保留。', invalidJson: '草稿必须是合法 JSON。',
        // Issue #88 : conflit brouillon local / serveur avancé — choix explicite requis.
        conflictMessage: (localRevision, serverRevision) => '草稿冲突：服务器版本（修订 ' + serverRevision + '）在此本地文本（修订 ' + localRevision + '）修改期间已推进。请选择保留哪个版本；在此之前无法保存或清空。',
        keepLocal: '保留本地文本', adoptServer: '采用服务器版本',
        adoptServerMessage: '用服务器版本替换本地文本？本地文本将不再提供。',
        states: {
          open: '待接单', assigned: '执行中', waiting: '等待', ended: '已结束',
          pending: '待发送', sending: '发送中', sent: '已发送', failed: '失败', gone: '已失效',
          ready: '就绪', error: '异常', starting: '启动中', paused: '已暂停', unknown: '未知',
          clean: '干净', editing: '编辑中',
        },
      },
      en: {
        tab: 'Rooms', records: 'Ticket records', execution: 'Current execution', health: 'Deployment & health', outbox: 'Outbox', draft: 'Draft',
        unknown: 'Unknown', none: 'None', yes: 'Yes', no: 'No', all: 'All', filterEmpty: 'No Tickets match this filter.',
        searchPlaceholder: 'Search by repo, number, or title', clearSearch: 'Clear search',
        // Issue 147 : forge title as the primary label; readable fallback for older tickets.
        internalId: 'Internal identifier', repository: 'Repository', number: 'Number', ordinal: 'Ticket',
        total: 'Total', open: 'Open', assigned: 'Assigned', waiting: 'Waiting', ended: 'Ended',
        currentTicket: 'Current Ticket', assignment: 'Assignment', session: 'Session', running: 'Running', queued: 'Queued',
        active: 'Active Tickets', maxWorkers: 'Worker limit', paused: 'Paused', status: 'Status', stateDir: 'State directory', problem: 'Problem',
        pending: 'Pending', sending: 'Sending', sent: 'Sent', failed: 'Failed', gone: 'Gone',
        attempts: 'Attempts', history: 'History', resumes: 'Resumes', workdir: 'Working directory',
        createdAt: 'Created', updatedAt: 'Updated', endedAt: 'Ended at', endReason: 'End reason',
        recordsUnknown: 'Ticket records are unknown.', recordsEmpty: 'No Ticket records.',
        // Issue 149 : first use — the panel explains when Tickets arrive.
        firstRunRecords: 'No Tickets yet. Tickets arrive when a watched repository sees new activity — add your first watch in “Triggers”.',
        openTriggers: 'Open triggers',
        firstRunDraft: 'A draft will appear with the first Ticket.',
        executionUnknown: 'Current execution is unknown.', executionEmpty: 'No current execution.',
        executionIntro: 'Shows the current Ticket, Assignment, and worker load. Stop ends the current Ticket; it is not a global pause.',
        executorRunning: 'Executor running', processingPaused: 'Worker execution paused', executionIdle: 'No current execution',
        pauseProcessing: 'Pause workers', resumeProcessing: 'Resume workers', pauseMessage: 'Pause or resume new automatic worker execution only; existing inline wake rules are unchanged.',
        openSession: 'Open Session',
        healthUnknown: 'Health entries are unknown.', healthEmpty: 'No health entries.',
        outboxUnknown: 'Outbox is unknown.', outboxEmpty: 'Outbox is empty.', draftUnknown: 'Draft is unknown.',
        back: 'Back to Ticket records', identifiers: 'Identifiers & execution',
        resume: 'Resume', stop: 'Stop', flush: 'Flush outbox', save: 'Save draft', clear: 'Clear draft',
        confirm: 'Confirm', cancel: 'Cancel', resumeTitle: 'Resume Ticket', stopTitle: 'Stop Ticket',
        resumeMessage: (id) => 'Resume ' + id + '? A new Assignment is still required before work can continue.',
        stopMessage: (id) => 'Stop ' + id + '? The current execution will end.',
        draftValue: 'Draft value', revision: 'Revision', phase: 'Phase', dirty: 'Modified', unsaved: 'Unsaved changes',
        discard: 'Discard changes', saving: 'Saving…', saveFailed: 'Save failed. Your local draft is preserved.',
        clearFailed: 'Clear failed. Your draft is preserved.', invalidJson: 'Draft must be valid JSON.',
        conflictMessage: (localRevision, serverRevision) => 'Draft conflict: the server version (revision ' + serverRevision + ') moved on while this local text (revision ' + localRevision + ') was edited. Choose which version to keep; saving and clearing stay blocked until then.',
        keepLocal: 'Keep local text', adoptServer: 'Adopt server version',
        adoptServerMessage: 'Replace the local text with the server version? The local text will no longer be offered.',
        states: {
          open: 'Open', assigned: 'Assigned', waiting: 'Waiting', ended: 'Ended',
          pending: 'Pending', sending: 'Sending', sent: 'Sent', failed: 'Failed', gone: 'Gone',
          ready: 'Ready', error: 'Error', starting: 'Starting', paused: 'Paused', unknown: 'Unknown',
          clean: 'Clean', editing: 'Editing',
        },
      },
      // Issue #52 : le français devient une locale de première classe (fr, fr-FR, fr_CA…).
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
        openTriggers: 'Ouvrir les déclencheurs',
        firstRunDraft: 'Un brouillon apparaîtra avec le premier ticket.',
        executionUnknown: 'État de l’exécution indisponible.', executionEmpty: 'Aucune exécution en cours.',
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
        conflictMessage: (localRevision, serverRevision) => 'Conflit de brouillon : la version serveur (révision ' + serverRevision + ') a avancé pendant que ce texte local (révision ' + localRevision + ') était modifié. Choisissez quelle version conserver ; enregistrer et vider restent bloqués jusque-là.',
        keepLocal: 'Garder le texte local', adoptServer: 'Adopter la version serveur',
        adoptServerMessage: 'Remplacer le texte local par la version serveur ? Le texte local ne sera plus proposé.',
        states: {
          open: 'À prendre', assigned: 'En cours', waiting: 'En attente', ended: 'Terminé',
          pending: 'À envoyer', sending: 'Envoi', sent: 'Envoyé', failed: 'Échec', gone: 'Perdu',
          ready: 'Prêt', error: 'Erreur', starting: 'Démarrage', paused: 'En pause', unknown: 'Inconnu',
          clean: 'Enregistré', editing: 'En édition',
        },
      },
    }

    function modularCopy(locale) {
      const tag = String(locale || '').trim().toLowerCase().replaceAll('_', '-')
      // Issue #52 : le français est une locale de première classe (fr, fr-FR, fr_CA…),
      // plus un repli silencieux vers le chinois.
      if (tag === 'en' || tag.startsWith('en-')) return MODULAR_VIEW_TEXT.en
      if (tag === 'fr' || tag.startsWith('fr-')) return MODULAR_VIEW_TEXT.fr
      return MODULAR_VIEW_TEXT.zh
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

    function modularState(value, copy) {
      return (value && copy.states[value]) || value || copy.unknown
    }

    function ModularDraft({ draft, ticketId, copy, onSave, onClear }) {
      // 生产 /draft 的 value 是 {ticketId, body:string}；编辑器只改 body，
      // 不能把整个 value 对象 String 成 "[object Object]" 再交给服务端。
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
      const [conflict, setConflict] = useState(() => {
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
      const previousInitial = useRef(initial)
      useEffect(() => {
        // Issue #88 : le cache distingue une copie propre d'une modification locale
        // (clean = le texte égale la valeur serveur au moment de la mise en cache).
        try { globalThis.sessionStorage.setItem(storageKey, JSON.stringify({ ticketId, body: value, revision: draft.revision, baseRevision, clean: value === initial })) } catch {}
      }, [storageKey, ticketId, value, draft.revision, baseRevision, initial])
      useEffect(() => {
        // Après un 409, la relecture fait avancer la révision côté serveur ; le texte local déjà modifié doit être conservé.
        // On ne suit la nouvelle valeur (et sa révision) d’un autre onglet ou du serveur que si l’utilisateur n’a aucune modification non enregistrée.
        if (value === previousInitial.current) { setValue(initial); setBaseRevision(draft.revision) }
        previousInitial.current = initial
      }, [initial])
      const dirty = value !== initial || draft.dirty === true
      const save = async (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        if (busyRef.current || !dirty || !onSave || conflict) return false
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
          // Issue #88 : on transmet la révision de base du texte (pas la révision serveur
          // courante) — c'est elle qui permet au serveur de détecter un écrasement (409).
          const result = await onSave(body, { ticketId, body, revision: baseRevision })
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
      const clear = async () => {
        if (busyRef.current || !onClear || conflict) return false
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
      return h('form', { className: 'dt-form', onSubmit: save },
        // Issue #88 : en conflit, les deux versions sont affichées (le texte local dans la
        // zone de saisie, la version serveur ici) et tout enregistrement ou effacement est
        // bloqué jusqu'à un choix explicite. Adopter le serveur demande confirmation ;
        // garder le texte local ne déclenche aucune écriture à lui seul.
        conflict ? h('div', { className: 'dt-banner dt-danger', role: 'alert' },
          h('p', null, copy.conflictMessage(conflict.localRevision, conflict.serverRevision)),
          h('div', { className: 'dt-row-quote' }, conflict.serverText),
          h('div', { className: 'dt-actions' },
            h(Btn, {
              size: 'sm', variant: 'outline', 'aria-label': copy.keepLocal,
              onClick: () => setConflict(null),
            }, copy.keepLocal),
            h(ConfirmButton, {
              size: 'sm', variant: 'primary', label: copy.adoptServer,
              confirmLabel: copy.confirm, cancelLabel: copy.cancel,
              title: copy.adoptServer, message: copy.adoptServerMessage,
              onConfirm: () => {
                setValue(conflict.serverText)
                setBaseRevision(conflict.serverRevision)
                setConflict(null)
                return true
              },
            }))) : null,
        h(KeyValues, { rows: [
          [copy.revision, modularCount(draft.revision, copy)],
          [copy.phase, modularState(draft.phase, copy)],
          [copy.dirty, draft.dirty === true ? copy.yes : draft.dirty === false ? copy.no : copy.unknown],
        ] }),
        h(Fields, { disabled: busy || Boolean(conflict) },
          h(Field, { id: 'modular-draft-body', label: copy.draftValue },
            h('textarea', {
              className: 'dt-textarea', rows: 6, value, spellCheck: false,
              'aria-label': copy.draftValue,
              onChange: (event) => { setError(null); setValue(event.target.value) },
            }))),
        h(SaveBar, {
          dirty, busy, error, disabled: !onSave || Boolean(conflict),
          // Abandonner les modifications pendant un conflit équivaut à adopter le serveur :
          // le texte local est lâché et la révision de base suit le serveur.
          onDiscard: () => {
            setError(null)
            setValue(initial)
            if (conflict) { setBaseRevision(draft.revision); setConflict(null) }
          },
          onSave: save, saveLabel: copy.save, discardLabel: copy.discard,
          status: dirty ? copy.unsaved : undefined, busyLabel: copy.saving,
        }),
        h('div', { className: 'dt-danger-zone' },
          h('span', { className: 'dt-hint' }, copy.draftValue + ' · ' + modularState(draft.phase, copy)),
          h(Btn, {
            size: 'sm', variant: 'outline', 'aria-label': copy.clear, disabled: busy || !onClear || Boolean(conflict), onClick: clear,
          }, copy.clear)))
    }

    function ModularView({ data, actions, onAction, onOpenSession, section = null, search = '', onSearch, onClearSearch, pane = false, onOpenTriggers }) {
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
      // 陈旧 Ticket 扫描结果。服务端 2.0.79 就产出了 staleTickets，但面板一直没消费 ——
      // 算了不用等于没做，用户根本看不到。这里补上（纯前端读取，不改服务端任何判定）。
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
        // ticket-state：只有 ended 才能被显式人类 resume；已结束的执行不再 stop。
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
              ['Thread', h('span', { className: 'dt-mono' }, modularValue(selectedTicket.threadKey, copy))],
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
              [copy.endReason, modularValue(selectedTicket.endReason, copy)],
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
                h(Hint, null, copy.firstRunRecords),
                h('div', { className: 'dt-actions' },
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
              execution.paused === true ? copy.processingPaused : current ? copy.executorRunning : copy.executionIdle),
            h(LabelValue, { label: copy.running, value: modularCount(execution.running, copy) + ' / ' + modularCount(execution.maxWorkers, copy) }),
            h(LabelValue, { label: copy.queued, value: modularCount(execution.queued, copy) }),
            available('pauseProcessing') ? h(ConfirmButton, {
              variant: 'outline', size: 'sm', label: execution.paused === true ? copy.resumeProcessing : copy.pauseProcessing,
              confirmLabel: copy.confirm, title: execution.paused === true ? copy.resumeProcessing : copy.pauseProcessing,
              message: copy.pauseMessage,
              onConfirm: () => perform('pauseProcessing', [!execution.paused], { paused: !execution.paused }),
            }) : null),
          !current && !assignment ? h(Hint, null, execution.total === null || execution.total === undefined ? copy.executionUnknown : copy.executionEmpty) : null,
          h(KeyValues, { rows: [
            [copy.currentTicket, current && current.id ? current.id : execution.total === null || execution.total === undefined ? copy.unknown : copy.none],
            [copy.assignment, assignment && assignment.id ? assignment.id : execution.total === null || execution.total === undefined ? copy.unknown : copy.none],
            [copy.session, assignment ? modularValue(assignment.sessionId, copy) : execution.total === 0 ? copy.none : copy.unknown],
            [copy.paused, execution.paused === true ? copy.yes : execution.paused === false ? copy.no : copy.unknown],
          ] }),
          currentTicketId ? h('div', { className: 'dt-actions' }, actionButtons(currentTicketId, (current && current.status) || (assignment && assignment.status))) : null),

        h(Section, { title: copy.health, count: modularCount(deployment.counts && deployment.counts.total, copy), hidden: inactive('health') },
          h(KeyValues, { rows: [
            [copy.status, modularState(deployment.status, copy)],
            [copy.stateDir, modularValue(deployment.stateDir, copy)],
          ] }),
          deployment.problem !== null && deployment.problem !== undefined
            ? h('div', { className: 'dt-banner dt-danger' }, copy.problem + ': ' + modularValue(deployment.problem, copy)) : null,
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
                    h('span', { className: 'dt-row-name' }, (entry && entry.name) || copy.unknown),
                    h(Tag, { tone: entry && entry.state === 'error' ? 'danger' : entry && entry.state === 'ready' ? 'success' : 'outline' }, modularState(entry && entry.state, copy))),
                  h('div', { className: 'dt-row-meta' },
                    h('span', null, (entry && (entry.code || entry.detail)) || copy.none),
                    entry && entry.at ? h('time', { dateTime: entry.at, title: entry.at }, entry.at) : null)))))),

        h(Section, {
          title: copy.outbox, count: modularCount(outbox.total, copy), hidden: inactive('outbox'),
          action: h(Btn, { size: 'sm', variant: 'outline', 'aria-label': copy.flush, disabled: !available('flush'), onClick: () => perform('flush') }, copy.flush),
        },
          h('div', { className: 'dt-row-meta' }, ['pending', 'sending', 'sent', 'failed', 'gone'].map((key) =>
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
                  message && message.lastError ? h('div', { className: 'dt-error', role: 'alert' }, message.lastError) : null,
                  message && message.body ? h('div', { className: 'dt-row-quote', title: message.body }, message.body) : null))))),

        h(Section, { title: copy.draft, hidden: inactive('draft') },
          draft
            ? h(ModularDraft, {
              key: 'modular-draft-' + String(draftTicketId || 'unknown'), draft, ticketId: draftTicketId, copy,
              onSave: available('save') ? (body, context) => perform('save', [body, context], context) : null,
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

    /**
     * 本地 Modal 的 portal 宿主。只有真实可挂载的 body 才接；
     * 非 DOM/老宿主拿不到时返回 null，保持内联渲染（不另建第二个 root）。
     */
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
        // 打开后把焦点挪进对话框，否则键盘用户还停在背后的页面上
        const timer = setTimeout(() => {
          const node = dialog.current
          if (!node) return
          const first = [...node.querySelectorAll('*')].filter((el) => el.matches(FOCUSABLE))[0]
          ;(first || node).focus()
        }, 0)
        const onKey = (event) => {
          if (event.key === 'Escape') {
            // 已被更上层控件（如 fallback Tooltip）消费的 Escape 不再关 Modal。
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
      // class 必须与移植来的官方 CSS 对齐：dt-modal-root / dt-modal-mask / dt-modal-header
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
            h('button', { type: 'button', className: 'dt-modal-close', onClick: onClose, 'aria-label': uiText('关闭', 'Fermer') }, h(Icon, { name: 'close' }))),
          description ? h('p', { className: 'dt-modal-description', id: descriptionIdRef.current }, description) : null,
          children !== undefined && children !== null ? h('div', { className: 'dt-modal-body' }, children) : null,
          footer !== undefined ? h('div', { className: 'dt-modal-footer' }, footer) : null))
// Issue #35 : la couche de confirmation est portée (portal) vers le body — les ancêtres du dock avec transform/contain ne peuvent plus la rogner.
// Quand createPortal est indisponible (ancien hôte / sans DOM), on revient au rendu en ligne : sémantique strictement identique à avant.
      const host = localCreatePortal ? localModalHost() : null
      return host ? localCreatePortal(root, host) : root
    }

    // 主面板使用 DSH Modal；没有宿主原语时回退到上面的 superagent 同源实现。
    // 直接别名而不是 h(Component, props) 转发，避免测试桩与真 React 的 children 处理差异。
    const PanelModal = hostUi ? hostUi.Modal : Modal

    /** 确认层与触发器分离：DSH orbit 关闭后，同一个本地 Modal 仍能由 StatusOrbit 持有。 */
    function ConfirmDialog({ open, label, confirmLabel = uiText('确定执行', 'Confirmer'), cancelLabel = uiText('取消', 'Annuler'), title = confirmLabel, message, onConfirm, onClose, modalContext = 'panel', ButtonComponent = Btn, danger = true, preventDismissOnBusy = false, error = null, busyLabel = confirmLabel, busyHint = uiText('安装进行中，完成后才能关闭', 'Installation en cours. Vous pourrez fermer cette fenêtre une fois l’installation terminée.') }) {
      const [busy, setBusy] = useState(false)
      const busyRef = useRef(false)
      const dismiss = () => {
        if (preventDismissOnBusy && (busy || busyRef.current)) return false
        onClose()
        return true
      }
      const confirm = async () => {
        // state 还没来得及重渲染时也可能连点；同步 ref 是第二道锁。
        if (busyRef.current) return false
        busyRef.current = true
        setBusy(true)
        try {
          const done = await onConfirm()
          // 成功关闭走原回调，只执行一次，不能被 busy dismiss guard 挡住。
          if (done) onClose()
          return done
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }
      // orbit 删除明确保留 superagent 同源 Modal；普通主面板删除仍走 PanelModal，不换 RiskConfirmation。
      const ModalView = modalContext === 'orbit' ? Modal : PanelModal
      const feedback = error || (preventDismissOnBusy && busy)
        ? h(React.Fragment, null,
          error ? h('div', { className: 'dt-error', role: 'alert' }, error) : null,
          preventDismissOnBusy && busy ? h(Hint, null, busyHint) : null)
        : null
      return h(ModalView, {
        open,
        title,
        description: message || (uiText('确定要执行「', 'Exécuter l’action « ') + label + uiText('」操作吗？', ' » ?')),
        onClose: dismiss,
        footer: h(React.Fragment, null,
          h(ButtonComponent, { variant: 'ghost', disabled: preventDismissOnBusy && busy, onClick: dismiss }, cancelLabel),
          h(ButtonComponent, {
            variant: 'primary',
            className: cx(danger && 'dt-danger', busy && 'dt-btn-busy'),
            disabled: busy,
            'aria-label': confirmLabel,
            'aria-busy': busy ? 'true' : undefined,
            onClick: confirm,
          }, busy ? busyLabel : confirmLabel)),
      }, feedback)
    }

    /** 官方 ConfirmButton 动线：触发按钮只开 Modal，取消不执行，确认期间 busy 防重复。 */
    function ConfirmButton({ label, confirmLabel = uiText('确定执行', 'Confirmer'), cancelLabel = uiText('取消', 'Annuler'), title = confirmLabel, message, onConfirm, variant = 'ghost', icon, size, disabled = false, modalContext = 'panel', ButtonComponent = Btn, danger = true, preventDismissOnBusy = false, error = null, busyLabel = confirmLabel, busyHint, onOpen }) {
      const [open, setOpen] = useState(false)
      const close = useCallback(() => setOpen(false), [])
      return h(React.Fragment, null,
        h(ButtonComponent, {
          variant,
          size,
          icon,
          'aria-label': label,
          'aria-haspopup': 'dialog', ...(disabled ? { disabled: true } : {}),
          onClick: () => {
            if (disabled) return
            // 打开前先跑调用方的清理（例如清掉上一次「删除失败」）；打开行为本身不变。
            if (typeof onOpen === 'function') onOpen()
            setOpen(true)
          },
        }, label),
        h(ConfirmDialog, { open, label, confirmLabel, cancelLabel, title, message, onConfirm, onClose: close, modalContext, ButtonComponent, danger, preventDismissOnBusy, error, busyLabel, busyHint }))
    }

    const watcherRepoSpec = (watcher) => {
      const prefix = watcher?.provider === 'gitee' || watcher?.provider === 'gitlab' ? watcher.provider + ':' : ''
      return prefix + (watcher?.repo || '')
    }
    const watcherKeyOf = (watcher) => (watcher?.kind === 'pr' ? 'pr:' : '') + watcherRepoSpec(watcher) + '#' + (watcher?.sessionId || '')
    const watcherId = (watcher) => watcher?.id || watcherKeyOf(watcher)
    const orbitActionKey = (w, action) => JSON.stringify([watcherId(w), action])
    const short = (value, width = 19) => (typeof value === 'string' && value.length > width ? value.slice(0, width - 1) + '…' : (value ?? '—'))
    const when = (iso) => (typeof iso === 'string' ? iso.replace('T', ' ').replace('Z', '').slice(5, 19) : '—')

    // ── orbit badge: session header indicator ──────────────────────────────
    // Static geometry, three states: green dot orbiting (watching), amber dot on
    // a dashed ring (paused), red dot breathing (error). Icon only — the text
    // lives in the native tooltip so it does not compete with the session title.
    // ── status orbit: composer-dock indicator ─────────────────────────────
    // One ring for the whole machine. Every satellite on the ring is one
    // session-level superagent (a live watcher): green = watching, amber =
    // paused, red = last poll failed. Icon only — details live in the
    // click-through panel, and a native tooltip carries the one-line summary.
    /**
     * 现在是否落在活跃时段里。支持跨夜（22:00-06:00）与逗号/分号多段，任一段命中即可。
     * 任一段解析不了就整串返回 null —— 宁可显示「主理中」，也不要乱标。
     */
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

    function orbitStateOf(w) {
      if (!w) return 'paused'
      // 历史数据里可能残留「gh: HTTP 304」这类不是错误的记录 —— 不把它当异常
      if (w.lastError && !/HTTP 304|304 Not Modified/i.test(String(w.lastError))) return 'error'
      if (w.poll && POLL_STALE_TEXT()[w.poll]) return 'error'
      if (w.enabled === false) return 'paused'
      // 设了活跃时段、而此刻在窗口外：它其实不会唤醒，只是把条目攒着 ——
      // 这时候还标「主理中」就是在骗人（2026-11-02 用户截图指出）。
      if (w.activeHours && inWindowNow(w.activeHours) === false) return 'dormant'
      return 'active'
    }

    // 状态色一律走 token（写死 hex 在深色/浅色两套主题里会有一个是错的）
    const SAT_COLOR = {
      active: 'var(--dsw-alias-state-success-primary)',
      paused: 'var(--dsw-alias-state-warn-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      dormant: 'var(--dsw-alias-label-caption)',
    }
    const STATE_TEXT = localizedDefinition(() => ({ active: uiText('主理中', 'Suivi actif'), paused: uiText('已暂停', 'Suspendu'), error: uiText('异常', 'En erreur'), dormant: uiText('时段外', 'Hors plage horaire') }))

    /** 尊重系统的「减少动态效果」设置。 */
    const prefersReducedMotion = () => {
      try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false }
    }

    function OrbitMark(props) {
      const watchers = props.watchers || []
      const shown = watchers.slice(0, 6)
      const states = watchers.map(orbitStateOf)
      const anyActive = states.indexOf('active') >= 0
      // Zero watchers still draws the ring, just grey: an idle machine should
      // read as "nothing being watched", not as "the plugin is broken".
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

      // 动画用 SMIL 写进 SVG 本身：不依赖注入的 <style>，也不吃 CSP /
      // transform-box 的差异；单独存成 .html 就能预览。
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

    // 官方品牌鲸鱼（assets/brand/whale-dark.svg）：只取主轮廓与尾鳍两段子路径。
    // 官方 path 还带眼睛和腹部纹理，16px 缩到一行时会糊成一团；去掉细节后是一笔清楚的线稿。
    // 用 stroke 描边、不填色，也不引入位图或底色 —— 头部入口、左栏与右栏标题都用它当品牌标记。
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
    /** Diagnostics: write once per page load, never on every poll. */
    function noteOnce(key, value) {
      if (notedOnce.has(key)) return
      notedOnce.add(key)
      note(key, value)
    }

    function note(key, value) {
      try { fetch(BASE + '/client-note?key=' + encodeURIComponent(key) + '&value=' + encodeURIComponent(String(value || ''))).catch(() => {}) } catch {}
    }

    /** 8-char session tag. Titles come from the title model and several sessions
     *  can share one, so every row carries the id suffix to stay unambiguous. */
    const sessionTag = (id) => {
      const raw = String(id || '')
      const core = raw.indexOf('session-') === 0 ? raw.slice(8) : raw
      return core.slice(0, 8) || '—'
    }

    // Issue 151 : la confirmation de suppression nomme le dépôt, le type de suivi et la
    // session cible — avec la référence d'identifiant quand le nom ne suffit pas (titre
    // absent, ou deux sessions qui partagent le même titre). Deux suivis du même dépôt
    // venant de deux sessions se distinguent enfin à la lecture. Le retour à la ligne est
    // rendu grâce à white-space: pre-line sur .dt-modal-description (dialogue local) ; le
    // dialogue natif de l'hôte reçoit le même message sans changement de structure.
    const deleteConfirmMessage = (w) => {
      const repo = watcherRepoSpec(w)
      const kind = String((w && w.kind) || '').toLowerCase() === 'pr' ? uiText('PR', 'PR') : uiText('Issue', 'tickets')
      const title = String((w && w.title) || '').trim()
      const tag = sessionTag(w && w.sessionId)
      const session = title
        ? uiText('会话「', 'session « ') + title + uiText('」（#', ' » (#') + tag + uiText('）', ')')
        : uiText('会话 ', 'session ') + tag
      return uiText(
        '确定要删除 ' + repo + '（' + kind + '）在' + session + '的守吗？\n只移除这一条守；同仓库的其他守不受影响。',
        'Supprimer le suivi ' + repo + ' (' + kind + ') de ' + session + ' ?\nSeul ce suivi est retiré ; les autres suivis du même dépôt restent en place.')
    }

    /** Compresse les filtres en une ligne lisible ; une configuration vide renvoie une chaîne vide. */
    const filterText = (f) => {
      if (!f) return ''
      const parts = []
      if (f.labels && f.labels.length) parts.push(uiText('标签: ', 'Étiquettes : ') + f.labels.join(','))
      if (f.ignoreLabels && f.ignoreLabels.length) parts.push(uiText('排除: ', 'Étiquettes exclues : ') + f.ignoreLabels.join(','))
      if (f.onlyAssigned) parts.push(f.assignee ? uiText('只看指派给 @', 'Uniquement les éléments attribués à @') + f.assignee : uiText('只看已指派', 'Uniquement les éléments attribués'))
      if (f.onlyNewComments) parts.push(uiText('只看新评论', 'Nouveaux commentaires uniquement'))
      // 设了作者白名单就要能自查；只在编辑器里出现，列表上看不出「到底生效的是谁」。
      if (f.allowAuthors && f.allowAuthors.length) parts.push(uiText('作者: ', 'Auteurs : ') + f.allowAuthors.join(','))
      return parts.join(' · ')
    }

    /** 只留路径最后两段，面板里放得下。 */
    const pathTail = (value) => String(value || '')
      .split(String.fromCharCode(92)).join('/')
      .split('/').filter(Boolean).slice(-2).join('/')

    /** 隔离执行状态：开着隔离就显示上次用的 worktree。 */
    const isolationText = (w) => {
      if (!w || !w.isolated) return ''
      return uiText('隔离 · ', 'Exécution isolée · ') + (pathTail(w.lastWorktree) || pathTail(w.workdir) || uiText('未建', 'Aucune copie de travail créée'))
    }

    /** 最近一次唤醒的结果（面板第二行用）。 */
    const historyText = (w) => {
      const list = (w && w.history) || []
      const last = list[list.length - 1]
      if (!last) return ''
      const nums = (last.numbers || []).map((n) => '#' + n).join(' ')
      return (last.ok ? uiText('上次唤醒 ', 'Dernier réveil : ') : uiText('上次唤醒失败 ', 'Échec du dernier réveil : ')) + nums + ' · ' + ageText(last.at)
    }

    /** 等待回执：投递出去之后，接收方有没有真的处理（设计文档 3.3 的分支结论）。 */
    const receiptText = (w) => {
      const r = w && w.receipt
      if (!r || !r.state) return ''
      // delivered-working：目标会话**在跑**，说明它收到了、正在干 —— 别催。
      // 2.0.80 服务端就拆出了这一档，但面板一条文案都没有，等于白拆（双盲 B 组实测）。
      if (r.state === 'delivered-working') return uiText('已投递 · 对方正在处理 ', 'Transmis · traitement en cours ') + ageText(r.since)
      if (r.state === 'delivered-waiting') return uiText('已投递 · 等待回复 ', 'En attente de réponse · message remis ') + ageText(r.since)
      if (r.state === 'acked') return r.since ? uiText('已回复 ', 'Réponse reçue ') + ageText(r.since) : uiText('已回复', 'Réponse reçue')
      if (r.state === 'not-delivered') return uiText('未送达', 'Message non remis')
      return ''
    }

    /** 失败退避中显示剩余秒数，否则空串。 */
    const backoffText = (w) => {
      if (!w || !w.nextAt) return ''
      const left = Date.parse(w.nextAt) - Date.now()
      if (!isFinite(left) || left <= 0) return ''
      return uiText('退避 ', 'Nouvel essai dans ') + Math.ceil(left / 1000) + 's'
    }

    /** 下次轮询还有多久：正常轮询时不写 nextAt，用 lastPoll + intervalSec 推算。
     *  以前只在退避时显示，于是 14 条守里 12 条看不到节奏，用户以为没在跑。 */
    const nextPollText = (w) => {
      if (!w || !w.lastPoll || !w.intervalSec) return ''
      if (w.nextAt) return ''
      const next = Date.parse(w.lastPoll) + Number(w.intervalSec) * 1000
      const left = next - Date.now()
      if (!isFinite(left) || left <= 0) return uiText('即将检查', 'Vérification imminente')
      if (left > 3600 * 1000) return ''
      return Math.ceil(left / 1000) + uiText('s 后检查', ' s avant la prochaine vérification')
    }

    const ageText = (iso) => {
      if (typeof iso !== 'string') return '—'
      const ms = Date.now() - Date.parse(iso)
      if (!isFinite(ms) || ms < 0) return '—'
      const s = Math.round(ms / 1000)
      if (s < 90) return s + uiText(' 秒前', ' s plus tôt')
      if (s < 5400) return Math.round(s / 60) + uiText(' 分钟前', ' min plus tôt')
      return Math.round(s / 3600) + uiText(' 小时前', ' h plus tôt')
    }
    const wakeText = (value) => {
      if (typeof value !== 'string' || value === '') return '—'
      if (value.indexOf('failed') === 0) return uiText('失败', 'Échec')
      return ageText(value)
    }

    const PANEL_W = 368
    const BORDER = '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))'

    /** Dock entry: the machine-wide ring plus its click-through detail list. */
    /** 把错误拆成「现象」和「建议」：服务端存的是 short +（hint），建议在末尾的括号里。 */
    // 唤醒失败 vs 轮询失败：前者轮询是成功的，说成「轮询失败」会让客户去查网络
    // KB: paused-means-no-new-facts.md —— 暂停=不再产生新事实（不要拿旧数据冒充当前状态）
    function isWakeFailure(text) { return /^wake:/.test(String(text || '')) }

    // KB: error-must-have-next-step.md —— 每个错误都要带下一步（现象与建议分开存）
    // KB: error-needs-a-button.md —— 能一键解决的错误，不要只给一句话
    function splitErrorText(text) {
      const value = String(text || '')
      const match = /（[^（）]*）\s*$/.exec(value)
      if (!match) return { main: value, hint: '' }
      return { main: value.slice(0, match.index).trim(), hint: match[0].trim() }
    }
    function StatusOrbit(props = {}) {
      // Dock 的 session slot 已提供当前 sessionId；右栏打开动作只传 kind。
      // 与头部共用 rightTabIssue()：definition 没注册时要直接降级并说明原因 ——
      // 以前这里只看 openTab 存在，点击把宿主内部错误塞进弹层（弹层没开时用户根本看不见）。
      const rightIssue = rightTabIssue()
      const canOpenRight = Boolean(props.sessionId && !rightIssue)
      const [watchers, setWatchers] = useState(null)
      // 写操作的失败提示（M4）：为空表示没有错误
      const [orbitError, setOrbitError] = useState(null)
      const [open, setOpen] = useState(false)
      const [anchor, setAnchor] = useState(null)
      // 品牌名（issue #11）：/state 下发；老服务端没有这个字段时仍是「主理鱼」。
      // 只能在末尾追加状态槽，前面的位置契约（观测/删除确认）保持不变。
      const [brandName, setBrandName] = useState(() => displayBrand())
      const btnRef = useRef(null)
      const panelRef = useRef(null)
      const actionLocks = useRef(new Set())
      const stateSequence = useRef(0)
      const orbitAlive = useRef(true)
      const orbitConfirm = useOrbitConfirm({
        orbitRef: btnRef,
        onCloseOrbit: () => setOpen(false),
        // DSH 路径复用旧 anchor 槽保存待删 watcher；fallback 仍只保存手算坐标，状态槽位不变。
        // 打开时先清掉上一次的「删除失败：…」，否则新确认框一打开就带着别人的错误。
        onRequestConfirm: ({ watcher }) => openDeleteConfirm(watcher),
      })

      const isReadError = (value) => typeof value === 'string'
        && (value.startsWith(uiText('读取失败：', 'Échec de la lecture : ')) || value.startsWith(uiText('写成功了，但刷新列表失败：', 'Enregistrement effectué. L’actualisation de la liste a échoué : ')))
      // 定时轮询与写后回读共用同一个代际：只允许最后一次请求改 watchers/读取错误。
      const loadState = async (failurePrefix = uiText('读取失败：', 'Échec de la lecture : ')) => {
        const sequence = ++stateSequence.current
        try {
          const body = await call('/state')
          if (!orbitAlive.current || sequence !== stateSequence.current) return { applied: false, ok: true }
          setWatchers(Array.isArray(body && body.watchers) ? body.watchers : [])
          setBrandName(displayBrand(typeof (body && body.brandName) === 'string' && body.brandName.trim()))
          setOrbitError((current) => isReadError(current) ? null : current)
          return { applied: true, ok: true }
        } catch (error) {
          if (orbitAlive.current && sequence === stateSequence.current) {
            setOrbitError(failurePrefix + String((error && error.message) || error).slice(0, 160))
          }
          return { applied: orbitAlive.current && sequence === stateSequence.current, ok: false }
        }
      }

      // 弹层的样式（DOCK_CSS）挂在 PORTED_CSS 同一张 <style> 里，而那张表以前只有「主理鱼」面板挂载时才注入。
      // 用户从没打开过面板就直接点状态栏圆环时，弹层就是一堆无样式的裸文字（真机复现过）。
      useEffect(() => { ensurePortedCss() }, [])

      useEffect(() => {
        orbitAlive.current = true
        noteOnce('orbit-mount', 'ok')
        const load = () => loadState()
        load()
        const timer = setInterval(load, POLL_MS)
        return () => { orbitAlive.current = false; clearInterval(timer) }
      }, [])

      // 弹层每次打开都把样式表钉一遍：宿主热重载可能把 <style> 清掉，
      // 而弹层是"一开就要好看"的东西，不能等到下次渲染才发现没样式
      useEffect(() => { if (open) ensurePortedCss(true) }, [open])

      // 终审 N2：删除失败只属于「那一次确认框」。打开新的删除确认时必须先清掉它，
      // 否则 A 的失败会跟着 B 的确认框一起出现（B 还没发任何请求）。读取错误属于列表状态，不能一起清。
      const clearDeleteError = () => setOrbitError((current) =>
        typeof current === 'string' && current.startsWith(uiText('删除失败：', 'Échec de la suppression : ')) ? null : current)
      const openDeleteConfirm = (watcher) => {
        // 先选中待删 watcher（保持原有 state 调用顺序），再清旧错误；两者同批渲染。
        setAnchor(watcher)
        clearDeleteError()
      }

      useEffect(() => {
        // 仅旧路径保留 capture mousedown / 手算焦点；DSH 由 OrbitPopover 与宿主 dismiss hook 接管。
        if (!open || hostOrbit) return undefined
        const onDown = (event) => {
          // 本地确认 Modal 在最上层时，点背板/取消不能穿透到 Orbit（W16）。
          if (localDialogDepth > 0) return
          const target = event.target
          if (panelRef.current && panelRef.current.contains(target)) return
          if (btnRef.current && btnRef.current.contains(target)) return
          setOpen(false)
        }
        const onKey = (event) => {
          if (event.key !== 'Escape' || event.repeat) return
          // 第一次 Escape 只关 Modal；Modal 的 keydown 在 bubble 阶段处理并归还焦点（W16）。
          if (localDialogDepth > 0) return
          setOpen(false)
        }
        document.addEventListener('mousedown', onDown, true)
        document.addEventListener('keydown', onKey, true)
        // 键盘可达：打开后把焦点送进弹层（Tab 才能顺序走进去），关掉时还给圆环按钮。
        // 官方 Modal 就是这么做的（见上面 Modal 的 Escape + 焦点归还），弹层同样适用。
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

      const list = watchers || []
      const readError = isReadError(orbitError) ? orbitError : null
      // Never hide the entry: with nothing being watched it stays as a grey
      // ring, so the affordance is always findable in the dock row.
      const running = list.filter((w) => orbitStateOf(w) === 'active').length
      const broken = list.filter((w) => orbitStateOf(w) === 'error').length
      const summary = readError && watchers === null
        ? uiText('读不到', 'Impossible de lire l’état de ') + brandName + uiText('状态', '.')
        : list.length === 0
          ? uiText('还没有', 'Aucun suivi pour ') + brandName
          : uiText('会话级 superagent：', 'Suivis de session SuperAgent : ') + running + uiText(' 运行中', ' en cours')
            + (broken ? uiText('，', ', ') + broken + uiText(' 异常', ' en erreur') : '')
            + uiText('（共 ', ' (total : ') + list.length + uiText(' 条）', ')')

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
          setOrbitError(uiText('打开本会话右栏失败：', 'Impossible d’ouvrir le volet droit de cette session : ') + String((error && error.message) || error))
        }
      }

      const button = h('button', {
        ref: btnRef,
        type: 'button',
        title: readError && watchers === null
          ? readError
          : list.length
            ? list.map((w) => (w.repo + ' · ' + (w.title || uiText('未命名会话', 'Session sans titre')) + ' · ' + sessionTag(w.sessionId) + ' · ' + STATE_TEXT()[orbitStateOf(w)])).join('\n')
            : uiText('还没有', 'Aucun suivi pour ') + brandName + uiText(' —— 在「', '. Ajoutez-en un dans l’onglet « ') + brandName + uiText('」页加一条', ' ».'),
        'aria-label': summary,
        'aria-expanded': canOpenRight ? undefined : open ? 'true' : 'false',
        className: cx('dt-btn', 'dt-btn-ghost', 'sa-orbit-trigger', watchers === null && 'is-loading'),
        onClick: canOpenRight ? openRight : toggle,
      }, h(OrbitMark, { watchers: list }))

      // DSH 固定业务宽度 252/368，坐标全部交给 useAnchoredPosition；只有 fallback 保留视口夹紧与手算 bottom。
      const viewport = Number(window && window.innerWidth) || 1200
      const width = hostOrbit
        ? (list.length === 0 ? 252 : PANEL_W)
        : Math.min(list.length === 0 ? 252 : PANEL_W, Math.max(240, viewport - 16))
      const left = !hostOrbit && anchor
        ? Math.max(8, Math.min(anchor.x - width / 2, (window.innerWidth || 1200) - width - 8))
        : 8
      const bottom = !hostOrbit && anchor ? Math.max(8, (window.innerHeight || 800) - anchor.y + 8) : 64

      const act = async (w, action) => {
        const key = orbitActionKey(w, action)
        if (actionLocks.current.has(key)) return false
        actionLocks.current.add(key)
        // 不新增根 useState：旧 fallback 的位置化 hook 契约必须保持不变。
        // 新数组只触发一次渲染，watcher 内容不变；可见 pending 直接读取同步锁集合。
        setWatchers((current) => Array.isArray(current) ? [...current] : current)
        if (action === 'delete') {
          clearDeleteError()
        }
        try {
          // 删除只走 ConfirmButton + Modal；不要再叠一层原生确认框（同一动作问两次）。
          try {
            await call('/watch', { method: 'POST', body: JSON.stringify({ action, id: watcherId(w) }) })
          } catch (error) {
            const message = String((error && error.message) || error).slice(0, 160)
            setOrbitError(action === 'delete' ? uiText('删除失败：', 'Échec de la suppression : ') + message : message)
            return false
          }
          // 写已成功：清掉上一代操作/读取错误；回读失败会由 loadState 写入新的可见错误。
          setOrbitError(null)
          await loadState(uiText('写成功了，但刷新列表失败：', 'Enregistrement effectué. L’actualisation de la liste a échoué : '))
          // 刷新失败不等于删除失败：动作已成功，确认框仍应关闭。
          return true
        } finally {
          actionLocks.current.delete(key)
          setWatchers((current) => Array.isArray(current) ? [...current] : current)
        }
      }

      // fallback 完全保留原提前返回；DSH 即使 orbit 已关，也要继续渲染由本组件持有的确认 Modal。
      if (!open && !hostOrbit) return button
      const closeConfirm = () => {
        // 关掉确认框等于放弃这一次删除：错误跟着走，不要留在弹层里冒充「刚发生的失败」。
        clearDeleteError()
        setAnchor(null)
        orbitConfirm.onConfirmClose()
      }
      const deleteError = typeof orbitError === 'string' && orbitError.startsWith(uiText('删除失败：', 'Échec de la suppression : ')) ? orbitError : null
      const actionPending = (w, action) => actionLocks.current.has(orbitActionKey(w, action))

      // 悬浮面板也走移植来的 dt-* 设计系统（以前这里是一套自成体系的 inline style，
      // 和原生界面放在一起能看出断层；ui-audit ⑥ 就是在盯这件事）。
      // 摘要行（官方弹层的写法）：主名一行 + 一行 muted 细节，细节超长就省略号。
      // 以前每条守最多 5 行提示挤在一起（goal / 时段 / 隔离 / 错误 / 历史），弹层读不动。
      // 弹层里先给人看的名字：会话标题（客户自己起的），没有标题才退回短 ID。
      // 以前只放 8 位 ID —— 客户认不出这是哪个会话。
      const whoName = (w) => String(w.title || '').trim() || (uiText('会话 ', 'Session ') + sessionTag(w.sessionId))
      const whoId = (w) => (String(w.title || '').trim() ? ' · #' + sessionTag(w.sessionId) : '')
      const shortSub = (w) => {
        const parts = [whoName(w) + whoId(w), uiText('每 ', 'Intervalle : ') + (Number(w.intervalSec) || 60) + 's']
        // ageText 自己已经带「前」（「76 秒前」），别再拼一个 —— 真机上显示成「76 秒前前」
        if (w.lastPoll) parts.push(ageText(w.lastPoll))
        if (w.poll && POLL_STALE_TEXT()[w.poll]) parts.push(POLL_STALE_TEXT()[w.poll])
        if (w.activeHours) parts.push(uiText('时段 ', 'Plage horaire : ') + w.activeHours)
        return parts.join(' · ')
      }
      // 「这个仓库正在处理哪一条」：服务端在唤醒真正发出后写 lastWakeItem（编号 + 标题 + 类型）。
      // 只显示**一条**（batchFresh 已按优先级降序，取 head = listed[0]），
      // 条数用 lastWakeCount（本轮新增条数，可能大于 batchLimit），行高不变 ——
      // 弹层一行摘要的写法，不新增展开层级。
      const wakeLine = (w) => {
        const item = w.lastWakeItem && typeof w.lastWakeItem === 'object' ? w.lastWakeItem : null
        if (!item || !String(item.number || '').trim()) return ''
        const title = String(item.title || '').trim()
        const kind = String(item.kind || '').toLowerCase() === 'pr' ? 'PR' : 'issue'
        // 失败时 lastWake 是 'failed: …'：那条时间不属于「处理过」，前缀也要说清是上一批
        const failed = typeof w.lastWake === 'string' && w.lastWake.indexOf('failed') === 0
        const total = Math.max(0, Number(w.lastWakeCount) || 0)
        const at = !failed && typeof w.lastWake === 'string' && w.lastWake ? ' · ' + ageText(w.lastWake) : ''
        return (failed ? uiText('上次成功唤醒 ', 'Dernier réveil réussi : ') : uiText('最近唤醒 ', 'Dernier réveil : ')) + kind + ' #' + String(item.number)
          + (title ? ' ' + title : '')
          + (total > 1 ? uiText(' 等 ', ' (') + total + uiText(' 条', ' éléments au total)') : '') + at
      }
      const detailTitle = (w) => [
        w.title || uiText('未命名会话', 'Session sans titre'),
        uiText('会话 ', 'Session ') + sessionTag(w.sessionId),
        filterText(w.filters),
        isolationText(w),
        backoffText(w),
        nextPollText(w),
        historyText(w),
        receiptText(w),
        wakeLine(w),
        w.lastDeferred,
        w.goal && w.goal.objective ? 'goal · ' + String(w.goal.objective).slice(0, 80) : '',
        w.lastError || '',
      ].filter(Boolean).join('\n')

      const noRowToggle = () => {}
      const rows = list.map((w) => {
        const state = orbitStateOf(w)
        const dotState = state === 'active' ? 'done' : state === 'paused' ? 'warning' : state === 'error' ? 'error' : 'idle'
        const tone = state === 'active' ? 'success' : state === 'paused' ? 'neutral' : state === 'error' ? 'danger' : 'quiet'
        const key = String(w.repo || '') + '#' + String(w.sessionId || '')
        const statusDot = h('span', { className: 'dt-state-dot', 'data-state': dotState })
        const statusTag = h('span', { className: 'dt-tag', 'data-tone': tone }, STATE_TEXT()[state])
        const pollPending = actionPending(w, 'poll')
        const toggleAction = w.enabled ? 'pause' : 'resume'
        const togglePending = actionPending(w, toggleAction)
        const detailContent = h(React.Fragment, null,
          h('div', { className: 'sa-dock-sub' }, shortSub(w)),
          // 最近唤醒条目（编号 + 标题）：客户在弹层里就能看出「轮到哪一条了」，
          // 不用回会话翻消息。没有唤醒记录时不占一行。
          wakeLine(w) ? h('div', { className: 'sa-dock-wake' }, wakeLine(w)) : null,
          w.lastError
            ? h('div', { className: 'sa-dock-err' }, splitErrorText(w.lastError).main)
            : null)
        const details = h('div', { className: 'sa-dock-body' }, detailContent)
        const actions = h('div', { className: 'sa-dock-actions' },
          h(Btn, {
            size: 'sm', variant: 'ghost', disabled: pollPending,
            className: cx(pollPending && 'dt-btn-busy'), 'aria-busy': pollPending ? 'true' : undefined,
            onClick: () => act(w, 'poll'),
          }, pollPending ? uiText('轮询中…', 'Vérification…') : uiText('立刻', 'Vérifier maintenant')),
          h(Btn, {
            size: 'sm', variant: 'ghost', disabled: togglePending,
            className: cx(togglePending && 'dt-btn-busy'), 'aria-busy': togglePending ? 'true' : undefined,
            onClick: () => act(w, toggleAction),
          }, togglePending ? (toggleAction === 'pause' ? uiText('暂停中…', 'Suspension…') : uiText('恢复中…', 'Reprise…')) : (w.enabled ? uiText('暂停', 'Suspendre') : uiText('恢复', 'Reprendre'))),
          hostOrbit
            ? h(Btn, {
              variant: 'ghost', size: 'sm', icon: h(Icon, { name: 'trash' }),
              'aria-label': uiText('删除', 'Supprimer'), 'aria-haspopup': 'dialog',
              // 适配器保证先 onCloseOrbit，再由 onRequestConfirm 选中待删 watcher。
              onClick: () => orbitConfirm.onRequestConfirm({ watcher: w }),
            }, uiText('删除', 'Supprimer'))
            : h(ConfirmButton, {
              label: uiText('删除', 'Supprimer'), confirmLabel: uiText('确认删除', 'Confirmer la suppression'), variant: 'ghost', size: 'sm', modalContext: 'orbit',
              icon: h(Icon, { name: 'trash' }),
              // Issue 151 : la confirmation de l'anneau nomme sa cible (dépôt, type, session).
              message: deleteConfirmMessage(w),
              // À l’ouverture de la confirmation, on efface l’échec de suppression précédent (les erreurs de lecture ne sont pas touchées) ; l’échec de cette fois est réécrit par act().
              onOpen: clearDeleteError,
              onConfirm: () => act(w, 'delete'), error: deleteError,
              preventDismissOnBusy: true, busyLabel: uiText('删除中…', 'Suppression…'), busyHint: uiText('删除进行中，完成后才能关闭', 'Suppression en cours. Vous pourrez fermer cette fenêtre une fois la suppression terminée.'),
            }))

        if (hostOrbitRow) {
          // 官方非展开 DisclosureRow：状态/仓库/状态标签走行头，三个独立动作走 headerAccessory。
          // 语义列表沿用 conversation QueueDock 的 ul>li；watcher 详情是官方无同物的 derived 内容。
          return h('li', { key, className: 'sa-dock-row sa-dock-official-row', title: detailTitle(w) },
            h(hostOrbitRow, {
              icon: statusDot,
              title: String(w.repo || '?'),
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

        // 旧宿主完整回退：不改 DOM、不依赖 DisclosureRow 或语义列表。
        return h('div', { key, className: 'sa-dock-row', title: detailTitle(w) },
          statusDot,
          h('div', { className: 'sa-dock-body' },
            h('div', { className: 'sa-dock-line' },
              h('span', { className: 'sa-dock-name' }, String(w.repo || '?')),
              statusTag),
            detailContent),
          actions)
      })

      // 比例条：和官方的「上下文已用」同一种表达（一眼看出多少在跑）
      // 为 0 的类别不画那一小截（以前用 0.001 撑出 1px 细丝，看着像脏点）
      const rest = list.length - running - broken
      const barCounts = [['ok', running], ['warn', rest], ['err', broken]].filter(([, n]) => n > 0)
      const bar = barCounts.length === 0 ? null : h('div', { className: 'sa-dock-bar', 'aria-hidden': 'true' },
        barCounts.map(([tone, n]) => h('span', { key: tone, 'data-tone': tone, style: { flexGrow: n } })))

      const panelBody = h(React.Fragment, null,
        h('div', { className: 'sa-dock-head' },
          h('span', { className: 'sa-dock-title' }, brandName),
          // 和面板统计条同一套官方素材：dt-stat（数值强 + 单位弱），不再自己发明 sa-dock-metric-*
          h(Stat, {
            className: 'sa-dock-metric',
            value: watchers === null ? '—' : running + ' / ' + list.length,
            unit: watchers === null ? (readError ? uiText('读取失败', 'Échec du chargement') : uiText('读取中', 'Chargement')) : uiText('主理中', 'en cours'),
          })),
        bar,
        watchers === null
          ? (!readError ? h('div', { className: 'sa-dock-empty' }, uiText('正在读取…', 'Chargement…')) : null)
          : list.length === 0
            ? h('div', { className: 'sa-dock-empty' }, uiText('还没有。在「', 'Aucun suivi. Dans l’onglet « ') + brandName + uiText('」标签页填 owner/name 加一条。', ' », saisissez le dépôt au format owner/name pour ajouter un suivi.'))
            : h(hostOrbitRow ? 'ul' : 'div', { className: 'sa-dock-rows' }, rows),
        // 读失败与写操作失败分开说；旧列表仍可保留在错误上方。
        readError ? h('div', { className: 'sa-dock-err', role: 'alert' }, readError) : null,
        !readError && orbitError ? h('div', { className: 'sa-dock-err', role: 'alert' }, uiText('操作失败：', 'Échec de l’action : ') + orbitError) : null,
        !canOpenRight ? h('div', { className: 'sa-dock-foot', role: 'status' },
          !hostSidebarRight || typeof hostSidebarRight.openTab !== 'function'
            ? uiText('宿主 sidebarRight 服务不存在；已保留旧操作列表。', 'Le service sidebarRight de l’application hôte est indisponible. La liste d’actions précédente reste affichée.')
            : !props.sessionId
              ? uiText('当前 Dock 没有 sessionId；已保留旧操作列表，未读取右栏。', 'Le dock n’a pas d’identifiant de session (sessionId). La liste d’actions précédente reste affichée ; le volet droit n’a pas été consulté.')
              : (rightIssue || RIGHT_TAB_UNAVAILABLE()) + uiText('；已保留旧操作列表。', ' ; la liste d’actions précédente reste affichée.')) : null,
        list.length > 0
          ? h('div', { className: 'sa-dock-foot' }, uiText('详细状态与凭证在「', 'Consultez l’état détaillé et les identifiants dans l’onglet « ') + brandName + uiText('」标签页', ' ».'))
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

      // 选中待删 watcher 时 open 已被适配器先置 false：portal surface 卸载，本地确认 Modal 才打开。
      const confirmation = hostOrbit && anchor
        ? h(ConfirmDialog, {
          open: true,
          label: uiText('删除', 'Supprimer'),
          confirmLabel: uiText('确认删除', 'Confirmer la suppression'),
          title: uiText('确认删除', 'Confirmer la suppression'),
          // Issue 151 : nommer dépôt, type et session dans le dialogue conservé.
          message: deleteConfirmMessage(anchor),
          modalContext: 'orbit',
          onConfirm: () => act(anchor, 'delete'),
          onClose: closeConfirm,
          error: deleteError,
          preventDismissOnBusy: true,
          busyLabel: uiText('删除中…', 'Suppression…'),
          busyHint: uiText('删除进行中，完成后才能关闭', 'Suppression en cours. Vous pourrez fermer cette fenêtre une fois la suppression terminée.'),
        })
        : null

      return h(React.Fragment, null, button, panel, confirmation)
    }


    // ── 主理鱼面板（按官方 GUI 的信息架构重写：总览 / 触发 / 设置）────────────────
    // 布局、类名、控件都来自上面移植的 dt-* 设计系统，数据和动作接我们自己的 /state、/watch。
    // ── 官方 GUI 的三个交互件（移植自 src/client/provider.tsx + draft.tsx + src/client/controls.tsx）──

    /** 轮询：可见时按 interval，隐藏时降频 6 倍；上一轮没跑完就跳过；卸载时清干净。 */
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

    /** 轻量 Toast：DSH 可用时由宿主计时；fallback 保留 4 秒自动消失。 */
    const TOAST_HOLD_MS = 3000
    const TOAST_FADE_MS = 1000
    function useToast() {
      if (hostUi) {
        const { item, notify, dismiss } = hostUi.createToastState()
        // 保持 [view, notify] 调用面；item 替换加 key 保证同时只有最新一条。
        const view = h(hostUi.Toast, { item, onDone: dismiss })
        return [view, notify]
      }
      // 官方 .dt-toast 是 position:fixed 顶部居中、且带自动淡出动画 —— 同时挂两条会重叠，
      // 所以这里保持「同一时刻只有最新一条」，停留时长用官方的 --dt-toast-hold 控制。
      const [item, setItem] = useState(null)
      const timer = useRef(null)
      useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
      const notify = useCallback((text, tone = 'info') => {
        if (timer.current) clearTimeout(timer.current)
        setItem({ id: Math.random().toString(36).slice(2), text, tone })
        // timer 覆盖 hold + fade 全段；比只等 hold 长 1 秒，淡出不会被提前卸载打断。
        timer.current = setTimeout(() => setItem(null), TOAST_HOLD_MS + TOAST_FADE_MS)
      }, [])
      const view = item === null ? null : h('div', {
        // key 用 item.id：连续通知换 id 时 React 会重建节点，dt-toast-in 动画才会从头播（W17）。
        key: item.id,
        className: cx('dt-toast', item.tone === 'error' && 'dt-danger'),
        role: 'status',
        'aria-live': 'polite',
        // 官方 toast 是深底白字；错误态不要改成浅红底（白字会看不清），改用左侧红条标记
        style: item.tone === 'error'
          ? { '--dt-toast-hold': TOAST_HOLD_MS + 'ms', borderLeft: '3px solid var(--dsw-alias-state-error-primary)' }
          : { '--dt-toast-hold': TOAST_HOLD_MS + 'ms' },
      }, item.text)
      return [view, notify]
    }

    /** 判定页内联追溯时间线：结构化 traces 优先，旧服务端只有 text 时降级。 */
    function TraceTimeline({ payload }) {
      if (payload.loading) return h('p', { className: 'dt-hint' }, uiText('正在追溯 #', 'Chargement de l’historique de l’élément #') + payload.number + '…')
      if (payload.error) return h('p', { className: 'dt-error', role: 'alert', 'aria-atomic': 'true' }, uiText('追溯失败：', 'Impossible de récupérer l’historique : ') + payload.error)
      const traces = Array.isArray(payload.traces) ? payload.traces : []
      if (traces.length === 0) return h('p', { className: 'dt-hint' }, payload.text || uiText('没有结果', 'Aucun résultat'))
      return h('ol', { className: 'dt-timeline' }, traces.map((trace) => {
        const events = []
        if (trace.seen) events.push({ at: trace.seen, label: uiText('首次看到', 'Première détection') })
        if (trace.reported) events.push({ at: trace.reported, label: uiText('上次上报', 'Dernier signalement') })
        for (const item of trace.filtered || []) events.push({ at: item.at, label: uiText('被过滤：', 'Écarté par le filtre : ') + (item.reason || uiText('未知', 'motif inconnu')) })
        for (const item of trace.absorbed || []) events.push({ at: item.at, label: uiText('被冷却期吸收', 'Aucun réveil : délai minimal entre deux réveils non écoulé') })
        for (const item of trace.wakes || []) events.push({ at: item.at, label: item.ok ? uiText('唤醒成功', 'Réveil réussi') : uiText('唤醒失败：', 'Échec du réveil : ') + (item.reason || uiText('未知', 'motif inconnu')) })
        events.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))
        // 官方 Thread/ConfigHistory 是「一个事件一个 li」，不是一整个 trace 里塞一叠 foot。
        return [
          h('li', { className: 'dt-event', key: 'head' },
            h('div', { className: 'dt-event-head' }, '#' + trace.number + ' @ ' + (trace.repo || '?') + uiText('：', ' : ') + trace.verdict)),
          ...events.map((event, index) => h('li', { className: 'dt-event', key: index },
            h('div', { className: 'dt-event-text' }, event.label),
            h('div', { className: 'dt-event-foot' }, event.at))),
        ]
      }))
    }

    // ── G3 · 设置 → 门禁 ────────────────────────────────────────────────────────
    // 门禁是内容层检查：只看要发出去的正文，不改工具权限（权限层留给官方那套）。
    // 所有状态都挂在这个子组件里 —— 主面板的 useState 队列按位置取值，
    // 往主面板加槽位会让一批用例静默错位（AGENTS 坑 9）。
    const GATE_SCOPES = localizedDefinition(() => ([
      { value: 'default', label: uiText('默认（只读）', 'Par défaut (lecture seule)') },
      { value: 'user', label: uiText('我的', 'Mes règles') },
      { value: 'project', label: uiText('项目', 'Projet') },
    ]))
    const GATE_LAYER_LABELS = localizedDefinition(() => ({ default: uiText('默认', 'Par défaut'), user: uiText('我的', 'Mes règles'), project: uiText('项目', 'Projet'), local: uiText('本地', 'Local') }))
    // 四层顺序：数值越大越靠后、优先级越高。面板只能写 user / project 两层。
    const GATE_LAYER_RANK = { default: 0, user: 1, project: 2, local: 3 }
    const GATE_SCOPE_HINTS = localizedDefinition(() => ({
      default: uiText('默认规则随包发布，这里只读；要调整就切到「我的」或「项目」。', 'Les règles par défaut sont fournies avec le plugin et ne sont pas modifiables ici. Pour les personnaliser, sélectionnez « Mes règles » ou « Projet ».'),
      user: uiText('「我的」写到用户全局配置，本机所有仓库都生效。', 'Dans « Mes règles », les modifications sont enregistrées dans votre configuration globale et s’appliquent à tous les dépôts de cet ordinateur.'),
      project: uiText('「项目」写到这个仓库的 .superagent/gates.json，跟着仓库走。', 'Au niveau « Projet », les réglages sont enregistrés dans le fichier .superagent/gates.json et suivent ainsi le dépôt.'),
    }))
    const GATE_TRIGGER_LABELS = localizedDefinition(() => ({
      'issue.reply': uiText('议题回复', 'Réponse à un ticket'),
      'pr.reply': uiText('PR 回复', 'Réponse à une PR'),
      'pr.handle': uiText('处理 PR', 'Traitement d’une PR'),
      merge: uiText('合并', 'Fusion'),
      release: uiText('发布', 'Publication'),
    }))
    const GATE_TYPE_LABELS = localizedDefinition(() => ({
      regex: uiText('正则匹配', 'Correspondance avec une expression régulière'),
      contains: uiText('包含指定文字', 'Présence du texte indiqué'),
      maxLength: uiText('长度上限', 'Longueur maximale'),
      nonEmpty: uiText('内容不能为空', 'Contenu obligatoire'),
      'foreign-ref': uiText('只引用当前编号', 'Références limitées au numéro en cours'),
    }))
    // 语义复审只对这两类触发生效（G1 契约）；面板只如实说明，不另开判断。
    const GATE_SEMANTIC_TRIGGERS = ['merge', 'release']

    /**
     * 规则的可比较快照：会落盘的字段，**包含** `enabled`（缺省 = 开）。
     * 不把开关算进来，「本层只有开关不同」就会被当成没改 → 不落盘，等于假启停。
     */
    const gateRuleKey = (rule) => JSON.stringify([
      rule.id, rule.label, rule.description || '', rule.severity || 'error',
      rule.triggers || null, rule.type, rule.pattern === undefined ? null : rule.pattern,
      rule.flags || '', rule.value === undefined ? null : rule.value, rule.message || '',
      rule.enabled !== false,
    ])

    /** 某一层的原始配置对象（GET /gates 的 scopes[scope].config）；null = 这层没有文件。 */
    const gateRawLayer = (data, scope) => {
      const layer = data && data.scopes && data.scopes[scope] ? data.scopes[scope].config : null
      return layer && typeof layer === 'object' && !Array.isArray(layer) ? layer : null
    }

    /**
     * 合并后是哪一层把这条规则写成停用的（取最靠后、也即真正生效的那一层）。
     * 返回层级名；'' = 没有哪一层显式停用（或这条规则来自 extends 基文件）。
     */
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

    /** 这条规则被哪几层定义（卡片上的来源标签；本地层也要显示，否则看不出是手工覆盖）。 */
    // /gates keeps editable rules canonical and projects localized text separately.
    // Keep an unsaved change or an explicit override verbatim in every locale.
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

    /**
     * 某一层的语义复审配置：本层写过就用本层的，没写就继承生效值。
     * 本层写 `semantic:false`（或 `{enabled:false}`）就是「这一层关了」：`enabled` 必须跟着是 false。
     * 开关、底部状态、预览三处都读 `enabled`，拿继承来的 true 会渲染出「开关亮着 + 底部说关闭」。
     */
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

    /** 草稿：规则取「四层合并结果」，开关照合并后的真实状态（停用的就是关的）。 */
    const gateDraftOf = (data, scope) => {
      const rules = data && data.config && Array.isArray(data.config.rules) ? data.config.rules : []
      return {
        rules: rules.map((rule) => ({ ...rule, enabled: rule.enabled !== false })),
        semantic: gateSemanticOf(data, scope),
      }
    }

    /** GET /gates 回显的仓库（服务端没回显时返回 ''）。 */
    const gateDataRepo = (data) => (data && typeof data.repo === 'string' && data.repo) || ''

    /**
     * 草稿显式记着它来自哪个仓库（U2）。
     * data.repo 之后可能被新仓库的响应改写；保存/预览/优化和确认条都只认草稿自己的来源，
     * 否则「切仓库在途时改的草稿」会被写进新仓库（项目层 / 全局 user 层都复现过）。
     */
    const gateDraftRepo = (draft) => (draft && typeof draft.repo === 'string' && draft.repo) || ''

    /**
     * 落盘形状：完整规则 + 布尔 `enabled`。
     * 复启也必须写完整规则 —— 只写 `{ id, enabled:true }` 缺 type，validateConfig 会判非法。
     */
    const gateRuleBody = (rule) => {
      const entry = {
        id: rule.id,
        label: String(rule.label || rule.id),
        description: rule.description || '',
        severity: rule.severity === 'warn' ? 'warn' : 'error',
        type: rule.type,
        message: rule.message || rule.label || '未通过门禁',
        enabled: rule.enabled !== false,
      }
      if (Array.isArray(rule.triggers) && rule.triggers.length > 0) entry.triggers = rule.triggers
      if (rule.pattern !== undefined) entry.pattern = rule.pattern
      if (rule.flags) entry.flags = rule.flags
      if (rule.value !== undefined) entry.value = rule.value
      return entry
    }

    /**
     * 落盘配置（写当前层）。
     * - 本层已有的规则原样保留：保存是**整层替换**，漏一条就等于把它删了；
     * - 只有和「四层合并结果」不同的规则才新建；
     * - 关掉写 `enabled:false`（完整规则），打开写 `enabled:true`（完整规则）；
     * - 本层原有的 `semantic`（对象或 `false`）没改就原样写回 —— 否则一次只改规则的保存
     *   会顺手把「语义复审开/关」删掉，改变模型调用边界（Q1-F2）；
     * - 本层原有的 `extends:false / 'none'` 也原样写回 —— 这两个是「不再继承上层」的合法写法，
     *   整层重写时丢掉它，replace 就会变回 merge（上层规则重新混进来）。
     */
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
        // 没动过的规则不写：本层没有覆盖就继续跟着下层走。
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
        // 项目层只能关，不能开或换模型（G1 契约）。
        if (semantic.off !== base.off) {
          if (semantic.off) config.semantic = false
          // 取消勾选「关闭」= 去掉本层覆盖、回到继承：不写 semantic 这一项。
        } else if (rawSemantic !== undefined) {
          // 没动过：本层原本写的是什么就原样写回（`false` 或对象）—— 否则一次规则保存
          // 会让项目层重新开始请求模型（Q1-F2 证据 B）。
          config.semantic = rawSemantic
        }
      } else if (changed) {
        // 面板改过语义复审：以本层原有的 semantic 对象为底，保留 mode / baseURL / timeout
        // 这些面板不展示的字段。
        const baseFields = rawSemantic && typeof rawSemantic === 'object' && !Array.isArray(rawSemantic) ? rawSemantic : {}
        config.semantic = { ...baseFields, enabled: semantic.enabled, model: semantic.model, prompt: semantic.prompt }
      } else if (rawSemantic !== undefined) {
        // 没改语义复审：本层原有的 semantic 原样写回（Q1-F2 证据 A）。
        config.semantic = rawSemantic
      }
      return config
    }

    /** 草稿相对「它自己那个仓库的数据」是不是真有未保存改动（只比落盘形状，来源字段不参与）。 */
    const gateDraftDirty = (candidate, source, layerScope) => {
      const derived = gateDraftOf(source, layerScope)
      return JSON.stringify(gateConfigOf(layerScope, candidate, source))
        !== JSON.stringify(gateConfigOf(layerScope, derived, source))
    }

    /** 模型下拉：当前值一定在列表里，取不到列表时也要有个能显示的项。 */
    const gateModelOptions = (value, models) => {
      const list = (models && Array.isArray(models.list) ? models.list : [])
        .map((item) => ({ id: String((item && item.id) || ''), label: String((item && (item.label || item.id)) || '') }))
        .filter((item) => item.id)
      if (value && !list.some((item) => item.id === value)) list.unshift({ id: value, label: value })
      if (list.length === 0) list.push({ id: '', label: uiText('（还没读到模型）', 'Aucun modèle chargé pour le moment') })
      return list
    }

    /** `extends` 的可读形态：只用于「为什么不能从面板保存」的说明（false / 'none' 不算共享）。 */
    const gateExtendsText = (value) => {
      if (typeof value === 'string') return 'extends:' + value
      if (value === true) return 'extends:true'
      if (value && typeof value === 'object') return uiText('extends 内联对象', 'extends (objet défini directement)')
      return 'extends:' + String(value)
    }

    /** `extends:false / 'none'` 的面板文案：这两个值是「不再继承上层」，不是共享规则。 */
    const gateExtendsDetachedText = (value) => (value === false ? 'extends:false' : "extends:'none'")

    function GateSettings({ repo, notify }) {
      // 12 个 useState 全在这里，顺序被 test/client.test.mjs 的 gateQueue 按位置锁定。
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
      // 切作用域 / 切仓库时如果还有草稿：先问一句 —— 取消保留草稿，确认才放弃。
      // 形状：{ type: 'scope', next }（作用域确认，可带 repoHeld）或 { repoHeld: true }（换仓库已选择保留草稿）。
      // 只能在末尾追加（位置化队列），同步 test/client.test.mjs 的 gateQueue。
      const [pendingSwitch, setPendingSwitch] = useState(null)
      const repoQuery = (value) => (value ? '?repo=' + encodeURIComponent(String(value)) : '')
      const scopeQuery = repoQuery(repo)
      // U1：load 的代际与取消。切仓库 / 保存后重读 / 点「重新读取」都可能并发：
      // 没有序号时后到的旧响应会覆盖新仓库的数据；没有取消时卸载后还会继续 setState。
      const loadSeqRef = useRef(0)
      const aliveRef = useRef(true)
      // 响应回来时用它判断「仓库还是发起这次请求的那个」：/state 后到时仓库已经换了，
      // 旧仓库的响应不能再提交（否则面板显示旧配置，保存却按新仓库写）。
      const repoRef = useRef(repo)
      repoRef.current = repo
      // 草稿脏不脏要按「提交那一刻的作用域」算 —— 请求在途时用户可能已经切过作用域。
      const scopeRef = useRef(scope)
      scopeRef.current = scope
      // load 的闭包停在请求发起那一刻；提交时要拿「现在」的草稿和数据判断能不能落地。
      const draftRef = useRef(draft)
      draftRef.current = draft
      const dataRef = useRef(data)
      dataRef.current = data
      const modelsSeqRef = useRef(0)
      // 模型列表属于哪个仓库（落地时记进 state.repo）；这里的镜像让异步回调能同步读到最新值。
      const modelsStateRef = useRef(models)
      modelsStateRef.current = models
      // 「面板这份配置现在属于哪个仓库」的渲染值镜像：草稿来源优先（与下面 panelRepo 同一份计算）。
      const panelRepoRef = useRef('')
      useEffect(() => {
        // StrictMode（开发态）会 mount → cleanup → 再 mount：effect 体里必须复位 alive，
        // 否则第一次 cleanup 把它置 false 之后就永远拦掉响应（门禁页停在「正在读取…」，Q2 F3）。
        aliveRef.current = true
        return () => { aliveRef.current = false }
      }, [])

      /**
       * 面板这份配置属于哪个仓库：dirty 草稿认它自己的来源，否则认 data.repo，最后才是 prop。
       * 异步回调（models 落地、load 的闸门分支）都只认这一个值 —— 换仓库时 prop 先变，
       * 面板数据/草稿还是旧仓库的，模型列表跟着 prop 走就是跨仓库（v4 R1）。
       */
      const panelRepoOf = () => panelRepoRef.current || gateDataRepo(dataRef.current) || repoRef.current

      async function load() {
        const seq = ++loadSeqRef.current
        const requestedRepo = repo
        setLoadError('')
        try {
          const value = await call('/gates' + scopeQuery)
          // 卸载了，或者已经有更新的一次 load：这份响应作废（不许再 setState）。
          if (!aliveRef.current || seq !== loadSeqRef.current) return
          // 仓库已经换过：旧仓库的响应不能提交（新仓库的读取由 effect 或确认流程负责）。
          if (repoRef.current !== requestedRepo) return
          if (!value || value.ok === false) throw new Error(displayedError(value) || uiText('服务端没有返回门禁配置', 'Le serveur n’a renvoyé aucune configuration des règles de validation.'))
          // 草稿来自旧仓库、这次响应的却是新仓库：先不动 data（Q2 F1）。
          // 提交会让 repoMismatch 变 false、确认条消失，保存/预览/优化随后就会把旧仓库的
          // 规则状态和提示词写进新仓库（项目层和全局 user 层都复现过）。
          // 只有草稿其实「和它自己那份配置一致」（改回原样）才放行新数据 —— 它没有要保留的内容。
          const replyRepo = gateDataRepo(value) || requestedRepo
          const pendingDraft = draftRef.current
          const pendingSource = gateDraftRepo(pendingDraft)
          if (pendingSource && pendingSource !== replyRepo) {
            const sourceData = gateDataRepo(dataRef.current) === pendingSource ? dataRef.current : null
            const stillDirty = sourceData ? gateDraftDirty(pendingDraft, sourceData, scopeRef.current) : true
            if (stillDirty) {
              // 这份响应被闸门挡住：在途的模型列表同样不能落地（新仓库的 baseURL 换了模型 id），
              // 再把列表拉回草稿来源仓库 —— 保留草稿时面板显示的还是那个仓库的配置（v4 R1）。
              modelsSeqRef.current += 1
              setModels((prev) => (prev.loading ? { ...prev, loading: false } : prev))
              loadModels(pendingSource)
              return
            }
            setGateDraft(null)
          }
          setData(value)
          // 请求在途时用户可能已经改出草稿：只放下「和新数据一致」的草稿，
          // dirty 的一律留着 —— 旧实现无条件 setGateDraft(null)，切仓库在途的草稿会被静默清掉。
          setGateDraft((prev) => {
            if (!prev) return null
            try {
              return gateDraftDirty(prev, value, scopeRef.current) ? prev : null
            } catch {
              // 算不清就保留：宁可多留一份草稿，也不能替用户丢掉改动。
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
        // 模型列表同样是「按仓库读」的请求：乱序/卸载时旧响应不能盖新列表。
        const requestedRepo = forRepo || repoRef.current
        const seq = ++modelsSeqRef.current
        setModels((prev) => ({ ...prev, loading: true, error: '' }))
        try {
          const value = await call('/gates/models' + repoQuery(requestedRepo))
          if (!aliveRef.current || seq !== modelsSeqRef.current) return
          // 只认「现在」的面板仓库：响应在途时仓库/草稿可能已经换过，
          // 落错仓库的列表一旦被选中保存，就是把别的仓库的模型 id 写进这份配置。
          if (requestedRepo !== panelRepoOf()) return
          const list = value && Array.isArray(value.models)
            ? value.models.map((item) => ({ id: String((item && item.id) || ''), label: String((item && (item.label || item.id)) || '') })).filter((item) => item.id)
            : []
          setModels({ repo: requestedRepo, list, loading: false, error: value && value.ok === false ? String(displayedError(value) || '') : '' })
        } catch (error) {
          if (!aliveRef.current || seq !== modelsSeqRef.current) return
          if (requestedRepo !== panelRepoOf()) return
          setModels({ repo: requestedRepo, list: [], loading: false, error: String((error && error.message) || error) })
        }
      }

      const derived = gateDraftOf(data, scope)
      const current = draft || derived
      const readOnly = scope === 'default'
      // 项目层只允许「关闭语义复审」，模型与提示词在项目层不可编辑。
      const semanticLocked = readOnly || scope === 'project'
      const dirty = !readOnly && gateDraftDirty(current, data, scope)
      const scopePath = data && data.scopes && data.scopes[scope] ? data.scopes[scope].path : ''
      // 本层的 `extends` 分两种（v3 冻结行为）：
      // - 共享规则（字符串 / 对象 / true）：面板整层重写会把共享规则冲掉 → 明确拒绝保存，让人去改文件；
      // - 断开继承（false / 'none'）：不是共享，能保存；写回时原样带上这一项（见 gateConfigOf）。
      const rawLayer = gateRawLayer(data, scope)
      const rawExtends = rawLayer && Object.prototype.hasOwnProperty.call(rawLayer, 'extends') ? rawLayer.extends : undefined
      const extendsDetached = rawExtends === false || rawExtends === 'none'
      const layerExtends = rawExtends !== undefined && !extendsDetached
      // 面板里这份配置属于哪个仓库（GET /gates 会回显 repo）：写盘与预览都认它，
      // 否则「/state 换了 workdir 但用户还没确认」时会把旧配置写到新仓库去。
      const dataRepo = gateDataRepo(data)
      // dirty 草稿认**自己的来源仓库**：data.repo 可能已经（或即将）换成新仓库，
      // 保存/预览/优化和确认条都必须跟草稿走 —— 跟 data.repo 走就会把旧仓库的草稿写进新仓库（Q2 F1）。
      const draftRepo = gateDraftRepo(draft)
      const panelRepo = dirty && draftRepo ? draftRepo : dataRepo
      // 渲染值镜像给异步回调用：models 落地、load 的闸门分支都要在「现在」判断面板仓库。
      panelRepoRef.current = panelRepo
      const targetRepo = panelRepo || repo
      const repoMismatch = Boolean(panelRepo && repo && panelRepo !== repo)
      // 模型列表只属于面板这份配置的仓库：列表带了别的仓库（旧版本/迟到响应）就忽略，
      // 下拉里只剩当前值 —— 选它保存就是跨仓库模型 id（v4 R1）。
      const modelsRepo = models && typeof models.repo === 'string' ? models.repo : ''
      const modelsPanelRepo = panelRepo || repo
      const modelsStale = Boolean(modelsRepo && modelsRepo !== modelsPanelRepo)
      const modelsView = modelsStale ? { list: [], loading: models.loading, error: models.error } : models
      // 创建/修改草稿时记下来源仓库；之后 data 怎么变，这份草稿都只写回它自己的仓库。
      const draftSourceRepo = () => draftRepo || dataRepo || repo
      const setDraftConfig = (next) => setGateDraft({ ...next, repo: draftSourceRepo() })
      // 切仓库遇到草稿：确认（取消 → 保留草稿并显示提示；确认 → 放弃后才去读新仓库）。
      const repoHeld = Boolean(pendingSwitch && pendingSwitch.repoHeld === true && repoMismatch && dirty)
      const repoConfirm = repoMismatch && dirty && !repoHeld
      const scopeConfirm = Boolean(pendingSwitch && pendingSwitch.type === 'scope' && pendingSwitch.next)

      // 依赖 repo：面板先挂载、/state 后到的顺序下，仓库路径变了要重读一次（否则项目层会写到服务端 cwd）。
      // 有草稿时**不发新请求**：换仓库这件事交给页面上的确认条（确认 / 保存 / 放弃 都会各自 load）；
      // 已经在途的响应由 load() 里的「草稿来源仓库」闸门挡住，不会把面板数据翻到新仓库去。
      useEffect(() => {
        if (dirty) return
        load()
      }, [repo])
      // 草稿变干净之后（保存 / 放弃 / 手工改回）如果仓库已经换过，补一次重读，别一直停在旧仓库上。
      // 模型列表跟着面板仓库走：取消换仓库后可能在途响应被作废，这里要把它补回来。
      useEffect(() => {
        if (dirty || !repoMismatch) return
        load()
        // 同仓库的列表不用重读（切数据后由 [modelsPanelRepo] effect 负责）；不同仓库才补。
        const currentModels = modelsStateRef.current
        if (currentModels.loading || currentModels.repo !== modelsPanelRepo) loadModels(modelsPanelRepo)
      }, [dirty])
      // 模型列表跟着「面板这份配置」的仓库走：保留草稿时是草稿来源，数据换了之后才是新仓库。
      // 以前依赖 prop repo —— 换仓库会立刻读新仓库的模型列表，而面板数据还是旧仓库的（R1）。
      useEffect(() => { loadModels(modelsPanelRepo) }, [modelsPanelRepo])

      async function save() {
        if (!data || readOnly || busy) return
        if (layerExtends) {
          setStatus({
            tone: 'error',
            text: uiText('保存失败：本层写了 ', 'Enregistrement impossible : ce niveau utilise ') + gateExtendsText(rawExtends) + uiText('（共享规则），面板整层重写会把共享规则冲掉；请直接改配置文件', ' (règles partagées). Enregistrer depuis ce panneau remplacerait tout le niveau et effacerait ces règles. Modifiez directement le fichier de configuration') + (scopePath ? uiText('：', ' : ') + scopePath : ''),
          })
          return
        }
        setBusy('save')
        setStatus(null)
        try {
          const value = await call('/gates', { method: 'POST', body: JSON.stringify({ scope, config: gateConfigOf(scope, current, data), repo: targetRepo }) })
          if (!value || value.ok === false) throw new Error(displayedError(value) || uiText('服务端没有返回保存结果', 'Le serveur n’a pas renvoyé le résultat de l’enregistrement.'))
          const where = value.path ? uiText('：', ' : ') + value.path : ''
          setGateDraft(null)
          setPendingSwitch(null)
          setStatus({ tone: 'ok', text: uiText('已保存到「', 'Configuration enregistrée au niveau « ') + GATE_LAYER_LABELS()[scope] + uiText('」', ' »') + where })
          if (notify) notify(uiText('门禁配置已保存', 'La configuration des règles de validation a été enregistrée.'), 'info')
          await load()
        } catch (error) {
          const text = uiText('保存失败：', 'Échec de l’enregistrement : ') + String((error && error.message) || error)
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
          if (!value || typeof value !== 'object') throw new Error(uiText('服务端没有返回预览结果', 'Le serveur n’a renvoyé aucun résultat pour l’aperçu.'))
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
          if (!value || value.ok === false) throw new Error(displayedError(value) || uiText('服务端没有返回提示词', 'Le serveur n’a renvoyé aucune consigne.'))
          const text = String(value.text || '').trim()
          if (!text) throw new Error(uiText('模型返回空内容', 'Le modèle a renvoyé une réponse vide.'))
          setDraftConfig({ ...current, semantic: { ...current.semantic, prompt: text } })
          setStatus({ tone: 'ok', text: uiText('提示词已更新，确认后点保存', 'La consigne a été mise à jour. Vérifiez-la, puis cliquez sur « Enregistrer ».') })
        } catch (error) {
          setStatus({ tone: 'error', text: uiText('优化提示词失败：', 'Échec de l’optimisation de la consigne : ') + String((error && error.message) || error) })
        } finally {
          setBusy('')
        }
      }

      // 改草稿一律走 setDraftConfig：顺手记下来源仓库，后面 data.repo 怎么变都不影响保存目标。
      const setSemantic = (next) => setDraftConfig({ ...current, semantic: { ...current.semantic, ...next } })
      const toggleRule = (id, next) => setDraftConfig({
        ...current,
        rules: current.rules.map((rule) => (rule.id === id ? { ...rule, enabled: next } : rule)),
      })
      // 切作用域：没有草稿就直接切（保持原行为）；有草稿先挂确认，取消保留草稿，确认才放弃。
      const applyScope = (next) => {
        setScope(next)
        setGateDraft(null)
        setStatus(null)
        setPreview(null)
      }
      const requestScope = (next) => {
        if (!next || next === scope) return
        if (dirty) {
          // 带上 repoHeld：取消这次作用域切换后，之前「保留草稿」的换仓库决定不能被抹掉。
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
      // 取消换仓库：把已经发出去的新仓库读取一并作废。否则它晚到时代码会把数据切到新仓库，
      // 和「已保留草稿：面板仍是旧仓库」的承诺相反（草稿还在，数据却换了仓库）。
      const cancelRepoSwitch = () => {
        loadSeqRef.current += 1
        // 模型列表也属于面板这份配置（baseURL 来自它）：新仓库的 /gates/models 不能落地，
        // 再把面板仓库（草稿来源）的模型列表重新读一次，别让下拉里留着新仓库的模型（Q2 F2）。
        modelsSeqRef.current += 1
        setModels((prev) => (prev.loading ? { ...prev, loading: false } : prev))
        const panelRepoNow = gateDraftRepo(draftRef.current) || gateDataRepo(dataRef.current)
        if (panelRepoNow) loadModels(panelRepoNow)
        setPendingSwitch({ repoHeld: true })
      }
      // 切仓库由父面板的 workdir 驱动，没法拦在「点击」上：草稿还在时不去读新仓库，
      // 只有这里（明确放弃）才 reset + load，且 load 用的是新的 repo prop。
      const confirmRepoSwitch = () => {
        setGateDraft(null)
        setStatus(null)
        setPreview(null)
        setPendingSwitch(null)
        load()
      }
      // 本层显式关闭（off）优先于继承来的 enabled：项目层写 semantic:false 时，
      // 合并后的 enabled 可能还是上层继承值，不能同屏出现「已关闭 + 当前开启」。
      const semanticOn = current.semantic.off !== true && current.semantic.enabled === true
      const semanticState = !semanticOn
        ? uiText('当前关闭：规则照跑，语义复审不发请求。', 'Relecture désactivée : les règles restent appliquées, mais aucune requête n’est envoyée au modèle.')
        : !current.semantic.model
          ? uiText('开了但没选模型：语义复审会跳过，硬门禁照常。', 'La relecture est activée, mais aucun modèle n’est sélectionné. Elle sera ignorée et les règles de validation resteront appliquées.')
          : uiText('当前开启：命中只给提示，不阻断回复。', 'Relecture activée : les problèmes relevés donnent lieu à un avertissement, sans bloquer la réponse.')
      const enabledRules = current.rules.filter((rule) => rule.enabled).length

      return h(Section, { key: 'gate', title: uiText('门禁', 'Règles de validation') },
        h(Hint, null, uiText('内容层检查：只看要发出去的正文，不改工具权限。关掉一条规则会真正停用，不再参与检查。', 'Les règles vérifient uniquement le texte à envoyer, sans modifier les autorisations des outils. Une règle désactivée ne participe plus aux vérifications.')),
        h('div', { className: 'dt-field' },
          h('span', { className: 'dt-field-head' }, h('span', null, uiText('作用域', 'Portée'))),
          h(SegmentedControl, {
            id: 'gate-scope',
            options: GATE_SCOPES(),
            value: scope,
            label: uiText('门禁作用域', 'Portée des règles de validation'),
            onChange: requestScope,
          }),
          h('small', null, GATE_SCOPE_HINTS()[scope] || '')),
        scopeConfirm
          ? h('div', { className: 'dt-banner', role: 'group', 'aria-label': uiText('切换作用域确认', 'Confirmer le changement de portée') },
            h('p', null, uiText('还有未保存的改动：切到「', 'Des modifications ne sont pas enregistrées. Si vous passez à « ') + (GATE_LAYER_LABELS()[pendingSwitch.next] || pendingSwitch.next) + uiText('」会丢掉这份草稿。', ' », ce brouillon sera perdu.')),
            h('div', { className: 'dt-actions dt-banner-actions' },
              h(Btn, { size: 'sm', variant: 'ghost', onClick: cancelSwitch }, uiText('取消', 'Annuler')),
              h(Btn, { size: 'sm', variant: 'primary', onClick: confirmScopeSwitch }, uiText('放弃草稿并切换', 'Abandonner le brouillon et changer de portée'))))
          : null,
        repoConfirm
          ? h('div', { className: 'dt-banner', role: 'group', 'aria-label': uiText('切换仓库确认', 'Confirmer le changement de dépôt') },
            h('p', null, uiText('仓库已切换到 ', 'Le dépôt actif est maintenant « ') + repo + uiText('：当前面板还是 ', ' ». Ce panneau affiche encore la configuration de « ') + panelRepo + uiText(' 的配置，这份草稿还没保存。', ' ». Votre brouillon n’est pas enregistré.')),
            h('div', { className: 'dt-actions dt-banner-actions' },
              h(Btn, { size: 'sm', variant: 'ghost', onClick: cancelRepoSwitch }, uiText('取消', 'Annuler')),
              h(Btn, { size: 'sm', variant: 'primary', onClick: confirmRepoSwitch }, uiText('放弃草稿并切换', 'Abandonner le brouillon et changer de dépôt'))))
          : null,
        repoHeld
          ? h('div', { className: 'dt-banner' },
            h('p', null, uiText('已保留草稿：面板仍是 ', 'Brouillon conservé : le panneau affiche toujours « ') + panelRepo + uiText('，保存或放弃这份草稿后才会切到 ', ' ». Il ne passera à « ') + repo + uiText('。', '.')),
            h('div', { className: 'dt-actions dt-banner-actions' },
              h(Btn, { size: 'sm', variant: 'primary', onClick: confirmRepoSwitch }, uiText('放弃草稿并切换', 'Abandonner le brouillon et changer de dépôt'))))
          : null,
        h('p', { className: 'dt-hint' }, uiText('配置文件：', 'Fichier de configuration : '), h('span', { className: 'dt-mono' }, scopePath || uiText('（服务端没有返回路径）', '(aucun chemin renvoyé par le serveur)'))),
        !readOnly && data && extendsDetached
          ? h('p', { className: 'dt-hint' },
            uiText('本层用 ', 'Ce niveau utilise ') + gateExtendsDetachedText(rawExtends) + uiText(' 断开了上层规则：保存会把这一项原样写回，上层规则不会重新合进来。', ' pour ne pas hériter des règles des niveaux précédents. L’enregistrement conserve ce réglage et ne réintègre pas ces règles.'))
          : null,
        !data && !loadError ? h('p', { className: 'dt-hint' }, uiText('正在读取门禁配置…', 'Chargement de la configuration des règles de validation…')) : null,
        loadError
          ? h('div', { className: 'dt-banner dt-danger' },
            h('p', { className: 'dt-error', role: 'alert' }, uiText('读取门禁配置失败：', 'Impossible de charger la configuration des règles de validation : ') + loadError),
            h('div', { className: 'dt-actions dt-banner-actions' },
              h(Btn, { size: 'sm', variant: 'outline', onClick: () => { load() } }, uiText('重新读取', 'Recharger'))))
          : null,
        data
          ? h('div', { className: 'dt-subhead' },
            h('span', null, uiText('规则 ', 'Règles actives : ') + enabledRules + ' / ' + current.rules.length),
            readOnly ? h(Tag, { tone: 'neutral' }, uiText('只读', 'Lecture seule')) : null)
          : null,
        data
          ? h('ul', { className: 'dt-rules' }, current.rules.map((rule) => {
            const displayed = displayedGateRule(data, rule)
            const open = advanced === rule.id
            const disabledLayer = gateDisabledLayer(data, rule.id)
            // 停用来自更靠后的层（项目 / 本地）：当前作用域写什么都不生效，开关不能假装能改。
            const lockedByLaterLayer = Boolean(disabledLayer && GATE_LAYER_RANK[disabledLayer] > GATE_LAYER_RANK[scope])
            return h('li', { key: rule.id, className: 'dt-rule' },
              h('div', { className: 'dt-row-main' },
                h('div', { className: 'dt-row-title' },
                  h('span', { className: 'dt-row-name' }, displayed.label),
                  h(Tag, { tone: rule.severity === 'warn' ? 'warning' : 'quiet' }, rule.severity === 'warn' ? uiText('提示', 'Avertissement') : uiText('阻断', 'Blocage')),
                  gateLayerNames(data, rule.id).map((name) => h(Tag, { key: name, tone: 'outline' }, GATE_LAYER_LABELS()[name]))),
                h('div', { className: 'dt-hint' }, displayed.description || uiText('没有说明', 'Aucune description')),
                !rule.enabled
                  ? h('div', { className: 'dt-hint' }, readOnly
                    ? uiText('已停用：这条规则不参与检查。', 'Règle désactivée : elle ne participe pas aux vérifications.')
                    : lockedByLaterLayer
                      ? disabledLayer === 'local'
                        ? uiText('本地层（.superagent/gates.local.json，优先级最高）停用了这条：面板改不回来，要恢复请手改这个文件。', 'Cette règle a été désactivée au niveau local (.superagent/gates.local.json), qui est prioritaire sur tous les autres. Vous ne pouvez pas la réactiver dans ce panneau : modifiez directement ce fichier.')
                        : uiText('「', '« ') + GATE_LAYER_LABELS()[disabledLayer] + uiText('」层比当前作用域更靠后，停用了这条：这里改不回来，请到「', ' », qui est prioritaire. Vous ne pouvez pas la réactiver ici : passez au niveau « ') + GATE_LAYER_LABELS()[disabledLayer] + uiText('」层处理。', ' ».')
                      : disabledLayer === scope
                        ? uiText('本层已停用：这条规则不参与检查；打开会把完整规则（含 enabled:true）写回本层。', 'Désactivée à ce niveau, cette règle ne participe pas aux vérifications. Si vous la réactivez, la règle complète sera enregistrée à ce niveau avec enabled:true.')
                        : uiText('上层已停用：打开会写一条完整规则到本层，把它恢复。', 'Un niveau précédent a désactivé cette règle. Si vous la réactivez ici, la règle complète sera enregistrée à ce niveau.'))
                  : null,
                h(DisclosureRow, {
                  title: uiText('高级', 'Options avancées'),
                  icon: h(Icon, { name: 'question', size: 14 }),
                  open,
                  bodyId: 'gate-rule-' + rule.id + '-body',
                  onToggle: () => setAdvanced(open ? '' : rule.id),
                }, h('div', { className: 'dt-rule-body' },
                  h('div', { className: 'dt-field' },
                    h('span', { className: 'dt-field-head' }, h('span', null, uiText('类型', 'Type de règle'))),
                    h('small', null, GATE_TYPE_LABELS()[rule.type] || rule.type)),
                  rule.pattern
                    ? h('div', { className: 'dt-field' },
                      h('span', { className: 'dt-field-head' }, h('span', null, uiText('正则', 'Expression régulière'))),
                      h('span', { className: 'dt-mono' }, rule.pattern))
                    : null,
                  h('div', { className: 'dt-field' },
                    h('span', { className: 'dt-field-head' }, h('span', null, uiText('命中后提示', 'Message affiché si la règle se déclenche'))),
                    h('small', null, displayed.message || uiText('没有提示', 'Aucun message'))),
                  h('div', { className: 'dt-field' },
                    h('span', { className: 'dt-field-head' }, h('span', null, uiText('适用触发', 'Événements déclencheurs'))),
                    h('small', null, (rule.triggers || []).map((item) => GATE_TRIGGER_LABELS()[item] || item).join(uiText('、', ', ')) || uiText('未指定', 'Aucun déclencheur indiqué')))))),
              h('div', { className: 'dt-rule-switch' },
                h(Toggle, {
                  id: 'gate-rule-' + rule.id + '-switch',
                  checked: rule.enabled,
                  disabled: readOnly || lockedByLaterLayer,
                  label: uiText('启用「', 'Activer la règle « ') + displayed.label + uiText('」', ' »'),
                  onChange: (next) => toggleRule(rule.id, next),
                })))
          }))
          : null,
        !readOnly && data && layerExtends
          ? h('div', { className: 'dt-banner dt-danger' },
            h('p', { className: 'dt-error', role: 'alert' },
              uiText('这一层用了 ', 'Ce niveau utilise ') + gateExtendsText(rawExtends) + uiText('（共享规则）：面板保存会整层重写并把共享规则冲掉，所以这里不写入。请直接改配置文件：', ' (règles partagées). Enregistrer depuis ce panneau remplacerait tout le niveau et effacerait ces règles. L’enregistrement y est donc désactivé. Modifiez directement le fichier de configuration : ')
              + (scopePath || uiText('（服务端没有返回路径）', '(aucun chemin renvoyé par le serveur)'))))
          : null,
        !readOnly && data
          ? h('div', { className: 'dt-savebar' },
            h('p', { className: 'dt-hint', 'aria-live': 'polite' },
              busy === 'save' ? uiText('保存中…', 'Enregistrement…') : layerExtends ? uiText('本层有 extends：保存已禁用', 'Enregistrement désactivé : ce niveau utilise extends') : dirty ? uiText('未保存', 'Modifications non enregistrées') : uiText('与已保存的一致', 'Aucune modification à enregistrer')),
            h(Btn, {
              size: 'sm',
              variant: 'ghost',
              disabled: !dirty || Boolean(busy),
              // 放弃草稿后，如果父面板已经换了仓库，这一步才真的切过去（否则草稿一清就静默换仓库）。
              onClick: () => {
                setGateDraft(null)
                setStatus(null)
                setPendingSwitch(null)
                if (repoMismatch) load()
              },
            }, uiText('放弃', 'Abandonner les modifications')),
            h(Btn, { size: 'sm', variant: 'primary', disabled: !dirty || Boolean(busy) || layerExtends, onClick: save }, busy === 'save' ? uiText('保存中…', 'Enregistrement…') : uiText('保存', 'Enregistrer')))
          : null,
        status
          ? h('p', { className: status.tone === 'error' ? 'dt-error' : 'dt-hint', role: status.tone === 'error' ? 'alert' : 'status' }, status.text)
          : null,
        h(Hint, null, uiText('保存是整层替换：本层已有的覆盖会原样带上，没改过的规则继续跟着下层走。关掉一条会写成 enabled:false 真正停用，重新打开会写成完整规则 + enabled:true。', 'L’enregistrement remplace la configuration de tout le niveau, mais conserve les règles déjà redéfinies ici. Les règles héritées que vous n’avez pas modifiées continuent de suivre les niveaux précédents. Désactiver une règle l’exclut des vérifications (enabled:false). La réactiver enregistre la règle complète avec enabled:true.')),
        data
          ? h('div', { className: 'dt-part' },
            h('div', { className: 'dt-subhead' }, h('span', null, uiText('试跑预览', 'Aperçu de la validation'))),
            h(Hint, null, uiText('预览跑的是已保存的配置：先把改动保存，再看效果。', 'L’aperçu utilise la configuration enregistrée. Enregistrez vos modifications pour voir leur effet.')),
            h('div', { className: 'dt-field' },
              h('span', { className: 'dt-field-head' }, h('span', null, uiText('触发', 'Événement déclencheur'))),
              h('select', {
                className: 'dt-select',
                id: 'gate-preview-trigger',
                value: trigger,
                onChange: (event) => { setTrigger(event.target.value); setPreview(null) },
              }, Object.keys(GATE_TRIGGER_LABELS()).map((value) => h('option', { key: value, value }, GATE_TRIGGER_LABELS()[value])))),
            h('div', { className: 'dt-field' },
              h('span', { className: 'dt-field-head' }, h('span', null, uiText('试跑正文', 'Texte à tester'))),
              h('textarea', {
                className: 'dt-textarea',
                id: 'gate-preview-text',
                rows: 4,
                value: sample,
                placeholder: uiText('把要发出去的那段回复粘进来', 'Collez ici le texte de la réponse que vous souhaitez envoyer.'),
                onChange: (event) => { setSample(event.target.value); setPreview(null) },
              })),
            h('div', { className: 'dt-actions' },
              h(Btn, { size: 'sm', variant: 'outline', disabled: Boolean(busy), onClick: runPreview }, busy === 'preview' ? uiText('预览中…', 'Aperçu en cours…') : uiText('预览', 'Lancer l’aperçu')),
              GATE_SEMANTIC_TRIGGERS.includes(trigger)
                ? h(Tag, { tone: 'info' }, semanticOn ? uiText('这类触发会追加语义复审', 'Cet événement prévoit aussi une relecture par le modèle') : uiText('这类触发支持语义复审（当前关闭）', 'Cet événement permet une relecture par le modèle (actuellement désactivée)'))
                : null),
            preview && preview.failed
              ? h('p', { className: 'dt-error', role: 'alert' }, uiText('预览失败：', 'Échec de l’aperçu : ') + preview.failed)
              : preview
                ? h('div', { className: preview.ok ? 'dt-banner' : 'dt-banner dt-danger' },
                  h('p', { className: 'dt-banner-label' },
                    preview.ok ? uiText('通过：没有阻断项', 'Validation réussie : aucun blocage') : uiText('命中 ', 'Règles déclenchées : ') + ((preview.hits || []).length) + uiText(' 条', ' au total')),
                  (preview.hits || []).map((hit) => h('p', { key: hit.id || hit.label, className: 'dt-hint' },
                    (hit.severity === 'error' ? uiText('阻断 · ', 'Blocage · ') : uiText('提示 · ', 'Avertissement · ')) + (panelLocale === 'fr' && hit.displayLabel || hit.label || hit.id) + uiText('：', ' : ') + (panelLocale === 'fr' && hit.displayMessage || hit.message || ''))),
                  preview.semantic && preview.semantic.warning
                    ? h('p', { className: 'dt-hint' }, uiText('语义复审：', 'Relecture par le modèle : ') + (panelLocale === 'fr' && preview.semantic.displayWarning || preview.semantic.warning))
                    : null,
                  preview.semantic && preview.semantic.skipped
                    ? h('p', { className: 'dt-hint' }, uiText('语义复审：已跳过（只对合并/发布生效，或没开、没配模型）', 'Relecture par le modèle ignorée : elle ne s’applique qu’aux fusions et aux publications, et seulement si elle est activée et qu’un modèle est sélectionné.'))
                    : null)
                : null)
          : null,
        data
          ? h('div', { className: 'dt-part' },
            h('div', { className: 'dt-subhead' }, h('span', null, uiText('语义复审', 'Relecture par le modèle'))),
            h(Hint, null, uiText('只对合并（merge）和发布（release）生效；议题与 PR 回复永远只跑规则。模型不可用时放行并给提示，不阻断硬门禁。', 'La relecture ne s’applique qu’aux fusions (merge) et aux publications (release). Les réponses aux tickets et aux PR sont toujours vérifiées par les seules règles de validation. Si le modèle est indisponible, la relecture émet un avertissement sans bloquer l’envoi ; les règles bloquantes restent appliquées.')),
            scope === 'project'
              ? h('div', { className: 'dt-switch-row' },
                h('div', { className: 'dt-field-head' }, h('span', null, uiText('在本项目关闭语义复审', 'Désactiver la relecture par le modèle pour ce projet'))),
                h(Toggle, {
                  id: 'gate-semantic-off',
                  checked: current.semantic.off,
                  disabled: readOnly,
                  label: uiText('在本项目关闭语义复审', 'Désactiver la relecture par le modèle pour ce projet'),
                  onChange: (next) => setSemantic({ off: next }),
                }))
              : h('div', { className: 'dt-switch-row' },
                h('div', { className: 'dt-field-head' }, h('span', null, uiText('开启语义复审', 'Activer la relecture par le modèle'))),
                h(Toggle, {
                  id: 'gate-semantic-enabled',
                  // 本层写了 semantic:false 时 gateSemanticOf 已经把 enabled 算成 false，三处一致。
                  checked: current.semantic.enabled,
                  disabled: readOnly,
                  label: uiText('开启语义复审', 'Activer la relecture par le modèle'),
                  // 打开时清掉 off：本层的 semantic:false 不擦掉就永远显示关闭（开关成了装饰）。
                  onChange: (next) => setSemantic({ enabled: next, off: next ? false : current.semantic.off }),
                })),
            h('div', { className: 'dt-field' },
              h('span', { className: 'dt-field-head' }, h('span', null, uiText('模型', 'Modèle'))),
              h('select', {
                className: 'dt-select',
                id: 'gate-semantic-model',
                value: current.semantic.model,
                disabled: semanticLocked,
                onChange: (event) => setSemantic({ model: event.target.value }),
              }, gateModelOptions(current.semantic.model, modelsView).map((item) => h('option', { key: item.id || 'empty', value: item.id }, item.label === item.id ? item.id : item.label + uiText('（', ' (') + item.id + uiText('）', ')'))))),
            h('div', { className: 'dt-actions' },
              h(Btn, { size: 'sm', variant: 'ghost', disabled: models.loading, onClick: () => { loadModels() } }, models.loading ? uiText('读取中…', 'Chargement…') : uiText('读取模型列表', 'Charger la liste des modèles')),
              models.error ? h('span', { className: 'dt-error' }, uiText('模型列表读取失败：', 'Impossible de charger la liste des modèles : ') + models.error) : null,
              modelsStale
                ? h('span', { className: 'dt-error' }, uiText('模型列表属于 ', 'La liste des modèles appartient au dépôt « ') + modelsRepo + uiText('，不是当前面板的 ', ' », mais le panneau affiche « ') + modelsPanelRepo + uiText('：已忽略，请重新读取', ' ». La liste a été ignorée. Rechargez-la.'))
                : null,
              scope === 'project' ? h('span', { className: 'dt-hint' }, uiText('项目层只能关闭语义复审，不能换模型或改提示词', 'Au niveau « Projet », vous pouvez seulement désactiver la relecture par le modèle, sans changer de modèle ni modifier la consigne.')) : null),
            h('div', { className: 'dt-field' },
              h('span', { className: 'dt-field-head' }, h('span', null, uiText('审核提示词', 'Consigne de relecture'))),
              h('textarea', {
                className: 'dt-textarea',
                id: 'gate-semantic-prompt',
                rows: 5,
                value: current.semantic.prompt,
                disabled: semanticLocked,
                placeholder: uiText('给模型审核用的提示词，要求它输出 JSON', 'Indiquez ce que le modèle doit vérifier et demandez-lui une réponse au format JSON.'),
                onChange: (event) => setSemantic({ prompt: event.target.value }),
              })),
            h('div', { className: 'dt-actions' },
              h(Btn, { size: 'sm', variant: 'outline', disabled: Boolean(busy) || semanticLocked, onClick: optimizePrompt },
                busy === 'optimize' ? uiText('优化中…', 'Optimisation…') : uiText('优化提示词', 'Optimiser la consigne')),
              h('span', { className: 'dt-hint' }, semanticState)))
          : null)
    }

    function SuperagentPage(props = {}) {
      // 同一个领域页面服务两个宿主容器；scope 只决定数据范围，不复制 watcher/Ticket/草稿动作。
      const scope = props.scope === 'global' ? 'global' : 'session'
      const sessionId = scope === 'session' ? props.sessionId : null
      const missingSession = scope === 'session' && !sessionId
      /** 暂停原因码 → 人话（服务端 deferReason 是唯一来源）。 */
      const DEFER_LABELS = {
        'active-hours': uiText('不在活跃时段', 'Hors des plages actives'),
        ratelimit: uiText('被 GitHub 限流', 'Limite de requêtes GitHub atteinte'),
        quota: uiText('额度紧张', 'Quota presque épuisé'),
        unchanged: uiText('没有变化', 'Aucun changement'),
        observe: uiText('仅观察', 'Observation seule'),
        'cap-session': uiText('撞会话上限', 'Limite de la session atteinte'),
        'cap-watcher': uiText('撞单守上限', 'Limite du suivi atteinte'),
        busy: uiText('会话忙', 'Session occupée'),
      }
      const [snap, setSnap] = useState({ loading: true, error: null, body: null })
      const [tab, setTab] = useState('overview')
      const [notice, setNotice] = useState(null)
      const [form, setForm] = useState({ ...CREATE_WATCHER_VALUES })
      // 全局新建复用现有 form 状态，不新增位置化 hook；目标 sessionId 只进入新建请求。
      const createSessionId = scope === 'global' ? String(form.createSessionId || '') : sessionId
      let sessionCatalog = null
      let sessionCatalogMessage = null
      let sessionCatalogIds = []
      if (scope === 'global') {
        try {
          if (!hostSessions || !hostSessions.list || typeof hostSessions.list.getSnapshot !== 'function') {
            sessionCatalogMessage = uiText('宿主 sessions catalog 不可用，无法选择目标会话。', 'Le catalogue des sessions de DSH est indisponible. Impossible de choisir une session cible.')
          } else {
            sessionCatalog = hostSessions.list.getSnapshot()
            const byId = sessionCatalog && sessionCatalog.byId && typeof sessionCatalog.byId === 'object' ? sessionCatalog.byId : {}
            sessionCatalogIds = Object.keys(byId).sort()
            if (sessionCatalog.phase === 'error') {
              sessionCatalogMessage = uiText('会话目录读取失败：', 'Impossible de lire la liste des sessions : ') + String(sessionCatalog.error || uiText('未知错误', 'erreur inconnue'))
            } else if (sessionCatalog.phase !== 'ready') {
              sessionCatalogMessage = uiText('正在读取会话目录…', 'Chargement des sessions…')
            } else if (sessionCatalogIds.length === 0) {
              sessionCatalogMessage = uiText('会话目录为空，无法新建 watcher。', 'Aucune session disponible pour créer un suivi.')
            }
          }
        } catch (error) {
          sessionCatalog = null
          sessionCatalogMessage = uiText('会话目录读取失败：', 'Impossible de lire la liste des sessions : ') + String((error && error.message) || error)
        }
      }
      const createSessionReady = scope === 'session'
        ? Boolean(sessionId)
        : Boolean(sessionCatalog && sessionCatalog.phase === 'ready'
          && createSessionId && sessionCatalog.byId && sessionCatalog.byId[createSessionId])
      const [token, setToken] = useState('')
      const [goalDraft, setGoalDraft] = useState('')
      const [goalTouched, setGoalTouched] = useState(false)
      const [toastView, notify] = useToast()
      // 三处复制共用同一个成功/失败出口：禁止剪贴板时不能假报「已复制」。
      const copyText = async (text, successMessage) => {
        try {
          await navigator.clipboard.writeText(text)
          notify(successMessage, 'info')
          return true
        } catch (error) {
          notify(uiText('复制失败：', 'Échec de la copie : ') + String((error && error.message) || error || uiText('请手动选中文本', 'sélectionnez le texte et copiez-le manuellement')), 'error')
          return false
        }
      }
      const [editing, setEditing] = useState(null)
      const [draft, setDraft] = useState({})
      // 审核 M2：记下「这次编辑真的改过哪些字段」—— 保存时只发改过的，
      // 否则全量 PUT 会把别处刚改的值按打开那一刻的旧快照写回（lost update）。
      const touchedRef = useRef(new Set())
      const createTouchedRef = useRef(new Set())
      const createSnapshotRef = useRef({ ...CREATE_WATCHER_VALUES })
      const editSnapshotRef = useRef(null)
      const watcherDraftConfirmedRef = useRef(false)
      // 保存期间仍可输入：旧响应只能清理它提交的那份草稿，不能覆盖 pending 后的新输入。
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
        if (watcherSameValue(value, createSnapshotRef.current[key])) createTouchedRef.current.delete(key)
        else createTouchedRef.current.add(key)
        setForm({ ...form, [key]: value })
      }
      const [search, setSearch] = useState('')
      // 面板弹层共用既有状态槽：术语/规则使用 boolean/string，dirty 编辑确认使用对象。
      const [glossary, setGlossary] = useState(false)
      // 术语表数据抽成函数：弹层和「设置 → 术语表」共用一份，避免两处各写一遍再漂移。
      const glossaryRows = () => [
        [BRAND, uiText('一条「盯办」绑定：某个仓库 → 某个会话', 'Un suivi associe un dépôt à une session.')],
        [uiText('盯', 'Surveiller'), uiText('轮询 issue/PR、按水位去重、冷却期吸收自己的操作', 'Vérifier régulièrement les tickets et PR, écarter les doublons et laisser passer le délai après ses propres actions.')],
        [uiText('办', 'Traiter'), uiText('唤醒会话后按仓库 AGENTS.md 主动处理，完成后 watch_ack 打标签', 'Réveiller la session pour traiter les éléments selon le fichier AGENTS.md du dépôt, puis les marquer avec watch_ack.')],
        [uiText('唤醒', 'Réveil'), uiText('只在会话空闲（idle）时注入一条【', 'Lorsque la session est libre (idle), lui envoyer un message identifié par « ') + BRAND + uiText('】消息', ' ».')],
        [uiText('过滤', 'Filtres'), uiText('标签白名单/黑名单、只看已指派、跳过机器人/草稿/已关闭', 'Limiter par étiquette ou personne assignée et exclure les robots, les brouillons ou les éléments fermés.')],
        [uiText('时段', 'Plages actives'), uiText('activeHours，比如 09:00-12:00,14:00-23:00；多段任一命中，时段外只攒不唤醒', 'activeHours accepte plusieurs plages, par exemple 09:00-12:00,14:00-23:00. En dehors de ces plages, les éléments sont conservés sans réveil.')],
        [uiText('隔离', 'Exécution isolée'), uiText('isolated：每次唤醒开一次性 git worktree，改副本不碰主工作区', 'L’option isolated crée un worktree Git temporaire par réveil. Les modifications restent dans cette copie, hors de l’espace principal.')],
        ['ack', uiText('处理完给条目打「', 'Marquer l’élément traité avec l’étiquette « ') + (ACK_DEFAULTS && ACK_DEFAULTS.github ? ACK_DEFAULTS.github : '主理鱼:已处理') + uiText('」标签，轮询直接跳过', ' » pour l’ignorer lors des prochaines vérifications.')],
        ['goal', uiText('会话目标（ctx.goals），和 /goal 命令同一份状态', 'Objectif de session (ctx.goals), partagé avec la commande /goal.')],
        [uiText('凭证', 'Identifiants'), uiText('token 存在服务端 secrets.json，面板只显示是否已配置', 'Le jeton est conservé côté serveur. Le panneau indique seulement s’il est configuré.')],
        [uiText('上限', 'Limites'), uiText('两种：单条守每小时最多 6 次、整条会话 12 次（面板里可调）；和 GitHub 的限流不是一回事', 'Deux limites réglables : par défaut 6 réveils par heure par suivi et 12 par session. Elles sont distinctes des limites GitHub.')],
        [uiText('没有动作', 'Sans action'), uiText('叫醒后会话没有调用 watch_ack（既没改也没回），连续 2 次就会在「需要关注」里提示', 'La session réveillée n’a pas appelé watch_ack. Après deux réveils consécutifs sans action, un avertissement apparaît dans « Points à vérifier ».')],
        [uiText('临时副本', 'Copie temporaire'), uiText('隔离执行开的一次性 git worktree：只在这里改，用完回收，不碰主工作区', 'Worktree Git réservé à l’exécution isolée. Il est supprimé après utilisation et ne change pas l’espace principal.')],
        [uiText('盯办', 'Suivi'), uiText('把「某个仓库」和「某个会话」绑在一起：仓库有动静就叫醒会话', 'Associer un dépôt à une session pour la réveiller lorsqu’une activité est détectée.')],
        [uiText('轮询', 'Vérification périodique'), uiText('每隔一段时间问一次 GitHub「有没有新变化」（问不到会退避重试，不用管）', 'Interroger régulièrement GitHub pour détecter les changements. En cas d’échec, les essais sont automatiquement espacés.')],
        [uiText('限流', 'Limitation'), uiText('单位时间内唤醒次数撞到上限：会话每小时 12 次、单条守每小时 6 次。撞上不会丢消息，条目会攒到下一轮', 'Par défaut, 12 réveils par heure par session et 6 par suivi. Les éléments en excès sont mis en attente pour la vérification suivante.')],
        // Hub 三条（2.0.60）：面板里原来一个字都没提 Hub，用户看到「Hub · 分派」框
        // 完全不知道怎么用 —— 预设随插件装好了，但没人告诉他去哪儿开。
        [uiText('SuperAgent', 'Mode SuperAgent'), uiText('一个新会话模式：只负责把外部事件分派给已配置的会话，自己不执行。新建会话时在模式里选「SuperAgent」（旧称中控 Hub）', 'Ce mode distribue les événements externes aux sessions configurées. Sélectionnez SuperAgent lors de la création de la session.')],
        [uiText('分派规则', 'Règles de distribution'), uiText('Hub 判定「这条事件交给谁」的依据，分四档：显式指定 > 按内容正则匹配 > 默认会话（default）> 你从候选里挑（llm）', 'Le Hub choisit une session dans cet ordre : destination explicite, correspondance avec une expression régulière, session par défaut (default), puis choix parmi les candidates (llm).')],
        [uiText('未路由', 'Sans destination'), uiText('事件有动静但没有任何规则命中，于是留在收件箱不硬塞。补好规则或人工指定后再处理，不会丢', 'En l’absence de règle correspondante, l’événement reste dans la boîte de réception. Attribuez-lui une destination pour le traiter.')],
      ]
      // 版本检查结果（只读）：面板里直接告诉客户「有没有新版本、该跑什么命令」
      const [update, setUpdate] = useState(null)
      const [checking, setChecking] = useState(false)
      // 设置页用官方的「左栏 + 内容」结构（dt-settings），所以要记当前分区
      const [settingsSection, setSettingsSection] = useState('source')
      // 判定页：点「跳过原因」标签就只看这一类（知识库里记的"还没做"，本轮补上）
      const [reasonFilter, setReasonFilter] = useState(null)
      // 行内徽章可点：点「只读」就只看只读的守（与跳过原因筛选同一套交互）
      const [badgeFilter, setBadgeFilter] = useState(null)
      // 只看有问题的：放在最后追加，避免打乱测试桩按位置取值的队列
      const [problemsOnly, setProblemsOnly] = useState(false)
      // 统计条筛选：点「异常」只看异常。放在 hook 列表末尾，避免打乱既有下标（测试桩按位置取值）
      const [stateFilter, setStateFilter] = useState(null)
      // gh 账号配置目录（只收绝对路径；留空 = 用宿主当前登录的账号）
      const [ghDir, setGhDir] = useState('')
      // Gitee 私人令牌（和 GitHub token 分开存；留空 = 公开仓库也能读）
      const [giteeToken, setGiteeToken] = useState('')
      // 判定页内联追溯结果（官方 Thread 详情最小吸收）：不再只塞进一条 Toast。
      const [traceResult, setTraceResult] = useState(null)
      // 每次追溯独占一个代际：新编号一开始，旧请求的结果/错误就全部作废。
      const traceSeqRef = useRef(0)
      // 安装回执与版本检查分开：POST 失败不能冲掉当前版本和命令回退。
      const [updateResult, setUpdateResult] = useState(null)
      // 设置→来源里的页签名称草稿。只能在 hook 队列**末尾**追加：前面的下标是测试桩的
      // 位置化契约（deskQueue / 预览 deskHooks 必须同步追加一位）。
      const [tabNameDraft, setTabNameDraft] = useState(() => tabNameLabel())
      // #29 : jeton GitLab personnel (stocké à part des jetons Gitee/GitHub ; vide =
      // lecture des dépôts publics possible).只能在 hook 队列**末尾**追加：前面的下标是
      // 测试桩的位置化契约（deskQueue / 预览 deskHooks 必须同步追加一位）。
      const [gitlabToken, setGitlabToken] = useState('')
      // 别处改了名字（另一个页面 / 晚到的 brandName）时同步草稿：**干净草稿**跟着新生效的名字走，
      // 用户正在编辑的**脏草稿**不动 —— 否则外部刚设的名字会被下一次「保存」用旧草稿覆盖回去（终审 M1）。
      // 只按「变化前的 label」判断脏净，不新增状态槽，也不碰 hook 队列位置。
      useEffect(() => subscribeTabName((next, previous) => {
        setTabNameDraft((current) => (normalizeTabName(current) === previous ? next : current))
      }), [])
      // POST 后 GET 仍以 runningVersion 比较 latest；已装到 latest 且等待重载时，回执优先于 hasUpdate。
      const updateAwaitingReload = Boolean(updateResult && updateResult.needsReload === true
        && update && updateResult.installedVersion === update.latest)
      // 去设置页时必须同时定位分区；只切 Tab 会把人留在上次看的分区（官方 settingsRoute(group) 的最小等价）。
      const openSettings = (section) => {
        setSettingsSection(section)
        setTab('settings')
        // Issue 148 : arriver ici depuis un bouton «下一步 » laisserait le focus à l'écran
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
          ? uiText('页签名称已保存：', 'Nom de l’onglet enregistré : ') + result.label
          : uiText('页签名称已改为「', 'L’onglet a été renommé « ') + result.label + uiText('」；浏览器本地存储不可用，刷新后会回到默认', ' ». Le stockage local du navigateur est indisponible. Le nom par défaut sera rétabli après actualisation.'),
        result.persisted ? 'info' : 'error')
      }
      const resetTabNameDraft = () => {
        // 删不掉覆盖时不能报「已恢复默认」：本次会话内确实回到了默认，但刷新后旧名字会回来。
        const previous = tabNameLabel()
        const result = saveTabName('')
        setTabNameDraft(result.label)
        notify(result.persisted
          ? uiText('页签名称已恢复默认：', 'Nom par défaut de l’onglet rétabli : ') + result.label
          : uiText('页签名称已在本次会话内恢复默认：「', 'Le nom par défaut a été rétabli pour cette session : « ') + result.label + uiText('」；浏览器本地存储不可用（删除失败），刷新后可能又回到「', ' ». L’ancien nom n’a pas pu être effacé du stockage du navigateur. Après rechargement, il pourrait redevenir « ') + previous + uiText('」', ' »'),
        result.persisted ? 'info' : 'error')
      }
      // 建议规则弹层：给"叫醒了没回音"一个下一步动作（只提供可复制的规则，不替客户写仓库文件）

      // 「我现在手上有没有能渲染的数据」。判断依据必须是**当前 snap**，不是"以前拿到过一次" ——
      // 会话作用域的 etag 只属于本会话；面板挂载时如果带着一份自己以前留下的 etag（快照已丢），
      // 首帧会 304。旧代码在 304 分支直接 return、从不 setSnap，于是面板永远停在
      // {loading:true, body:null}：统计条全 0、列表空态、底下还挂着「正在读取…」（真机现象：2 条显示 0 条）。
      const hasBodyRef = useRef(false)
      hasBodyRef.current = Boolean(snap.body)

      // 审核 M1：四条路径（轮询 / 工具栏刷新 / 错误卡重试 / run() 成功后）都能并发，
      // 没有序号时「后到的旧响应」会覆盖新数据。序号只认最新的那次。
      const loadSeqRef = useRef(0)
      // 终审 N1：被更新的一次 load 顶掉时，旧的那次不能把「成功」当失败 ——
      // run() 的 requireReload 会因此假报「回读失败，请重试」（数据其实已经取到了）。
      // 记下最新一次的 promise：被顶掉就等它，用最新快照回话；它真失败时仍然按失败返回。
      const latestLoadRef = useRef(null)
      const load = useCallback(() => {
        if (missingSession) return Promise.resolve(null)
        const seq = ++loadSeqRef.current
        const job = (async () => {
          const statePath = scope === 'global'
            ? '/state?scope=global'
            : '/state?sessionId=' + encodeURIComponent(String(sessionId))
          const etag = readStateEtag(statePath)
          try {
            const payload = await call(statePath, etag ? { headers: { 'if-none-match': etag } } : undefined)
            // 已经有更新的一次请求在飞：等它的结果，别把自己的成功报成失败
            if (seq !== loadSeqRef.current) return await (latestLoadRef.current || null)
            // 304：内容没变，前提是本地已经有一份能渲染的 body
            if (payload && payload.notModified) {
              // 有本地快照时，304 也是一次成功回读；清掉此前的 500/网络错误。
              // 正常且无旧错时返回原 state，避免每次条件轮询都重渲染。
              if (hasBodyRef.current) {
                setSnap((prev) => prev.error || prev.loading
                  ? { loading: false, error: null, body: prev.body }
                  : prev)
                return payload
              }
              // 本地没有数据：这次 304 是被同一作用域旧 etag 带出来的，清掉它重取一次全量
              writeStateEtag(statePath, null)
              return load()
            }
            const body = payload
            setSnap({ loading: false, error: null, body })
            return body
          } catch (error) {
            // 旧请求的失败同样不盖新数据：等最新那次的结果（它失败就一并按失败返回）
            if (seq !== loadSeqRef.current) return await (latestLoadRef.current || null)
            const message = String((error && error.message) || error)
            // 同文轮询失败复用同一 snap/alert DOM；显式重试成功仍会清错，错误文本变化仍会通知。
            setSnap((prev) => prev.error === message && !prev.loading
              ? prev
              : { loading: false, error: message, body: prev.body })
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
            if (alive) setNotice({ ok: false, text: uiText('会话目录读取失败：', 'Impossible de lire la liste des sessions : ') + String((error && error.message) || error) })
          })
        return () => { alive = false }
      }, [scope, load])

      const body = snap.body || {}
      applyServerPanelLocale(body.locale)
      // 默认值提示从后端读：写死 12/3/6 会在常量变化后变成谎话（JSON Schema 的 default 也是这个用法）
      const DEFAULTS = { ...body.defaults, ackLabels: body.defaultAckLabels }
      // 品牌与默认 ack 都来自 /state（issue #11）；缺省时保持 0.10.0 的文案。
      const BRAND = displayBrand(typeof body.brandName === 'string' && body.brandName.trim())
      const ACK_DEFAULTS = body.defaultAckLabels || null
      const watchers = body.watchers || []
      const modular = body.modular && typeof body.modular === 'object' ? body.modular : null
      const hasExternalModularActions = Boolean(props.modularActions || typeof props.onModularAction === 'function')
      // 会话右栏的写操作显式携带 scope，全局动作不绑定某个当前会话。
      const scopedWriteSessionId = scope === 'session' ? sessionId : null
      const withWriteScope = (payload) => scopedWriteSessionId ? { ...payload, sessionId: scopedWriteSessionId } : payload
      const modularActions = {
        ...(modular && modular.actions === true && !hasExternalModularActions ? {
          resume: (ticketId) => run(() => call('/tickets', { method: 'POST', body: JSON.stringify(withWriteScope({ action: 'resume', ticketId })) }), uiText('已提交恢复', 'Demande de reprise envoyée')),
          stop: (ticketId) => run(() => call('/tickets', { method: 'POST', body: JSON.stringify(withWriteScope({ action: 'stop', ticketId })) }), uiText('已停止 Ticket', 'Ticket arrêté')),
          flush: () => run(() => call('/outbox', { method: 'POST', body: JSON.stringify(withWriteScope({})) }), uiText('Outbox 已刷新', 'Boîte d’envoi actualisée')),
          ...(scope === 'global' ? {
            // executorPaused 是全局开关；会话右栏不展示这个必然跨 scope 的动作。
            pauseProcessing: (paused) => run(() => call('/tickets', { method: 'POST', body: JSON.stringify({ action: paused ? 'pause-processing' : 'resume-processing' }) }), paused ? uiText('已暂停 worker', 'Exécutant suspendu') : uiText('已恢复 worker', 'Exécutant relancé')),
          } : {}),
          save: (body, context) => run(() => call('/draft', { method: 'POST', body: JSON.stringify(withWriteScope({ ...context, body })) }), uiText('草稿已保存', 'Brouillon enregistré')),
          clear: (context) => run(() => call('/draft', { method: 'POST', body: JSON.stringify(withWriteScope({ ...context, clear: true })) }), uiText('草稿已清空', 'Brouillon effacé')),
        } : {}),
        ...(props.modularActions || {}),
      }
      // 行内编辑只有这一条入口：clean 维持原直达行为；dirty 先确认，取消绝不重置 draft/touched。
      const applyWatcherEditor = (watcher, nextKey) => {
        const values = watcherValuesFrom(watcher, ACK_DEFAULTS)
        setEditing(nextKey)
        touchedRef.current = new Set()
        editSnapshotRef.current = nextKey ? { key: nextKey, values } : null
        setDraft({
          // PR 响应监控的四项必须一起进 draft：watcherDirty 只比较 snapshot 里有的键，
          // 少一个键就等于「切了类型不算修改」，SaveBar 永远不出现。
          watchKind: values.watchKind,
          audit: values.audit,
          adversarialAudit: values.adversarialAudit,
          auditMode: values.auditMode,
          intervalSec: watcherNumberText(watcher.intervalSec ?? 60),
          labels: (watcher.filters && watcher.filters.labels ? watcher.filters.labels : []).join(','),
          ignoreLabels: (watcher.filters && watcher.filters.ignoreLabels ? watcher.filters.ignoreLabels : []).join(','),
          assignee: (watcher.filters && watcher.filters.assignee) || '',
          activeHours: watcher.activeHours || '',
          // `watcher.goal` 可能是 goalView 对象；输入框只能接收已展开的字符串。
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
      // 同仓库同会话的 issue 守与 PR 守 repo#sessionId 一模一样：编辑目标必须带上 kind 前缀，
      // 否则点 PR 行会展开 issue 的表单（2026-11-13 review 实测 prClickEditingCalls=[{next:"o/r#s"}]、
      // prEditForms:0 / issueEditForms:1）。与渲染时的行 key 保持同一套算法。
      const editingWatcher = watchers.find((watcher) => watcherKeyOf(watcher) === editing)
      const editingOpening = editSnapshotRef.current && editSnapshotRef.current.key === editing
        ? editSnapshotRef.current.values
        : editingWatcher ? watcherValuesFrom(editingWatcher, ACK_DEFAULTS) : null
      const editingDirty = Boolean(editing && editingOpening && (
        touchedRef.current.size > 0 || watcherDirty({ ...editingOpening, ...draft }, editingOpening)))
      const pendingCollapseKey = glossary && glossary.type === 'watcher-draft' && !glossary.nextKey
        ? glossary.fromKey : null
      // dirty 折叠在确认期间挂起 editing id，但原表单仍挂载；取消/确认之前绝不清它的 draft。
      const displayedEditing = editing || pendingCollapseKey
      const toggleWatcherEditor = (watcher) => {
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
      // 未路由收件箱（2.0.12 的服务端能力）：事件有动静但没有命中任何规则。
      // 面板以前完全没有入口 —— 只有 API 能看见，等于「静默」在界面上。
      const unrouted = body.unrouted && typeof body.unrouted === 'object'
        ? { count: Number(body.unrouted.count) || 0, recent: Array.isArray(body.unrouted.recent) ? body.unrouted.recent : [] }
        : { count: 0, recent: [] }

      useEffect(() => {
        if (goalTouched) return
        // null 也是服务端事实：干净草稿要同步清空；dirty 草稿仍由用户自己决定保存或放弃。
        setGoalDraft(sessionGoal ? sessionGoal.objective || '' : '')
      }, [goalTouched, sessionGoal])

      const busyRef = useRef(false)
      const run = async (work, done, options = {}) => {
        // 审核 T22 B3：上一件事没跑完时点了会**静默丢弃**（界面毫无反应，客户以为按钮坏了）。
        // 至少说一句「还在处理」—— 不说的话没人知道该等。
        if (busyRef.current) {
          const error = new Error(uiText('上一件事还在处理，请稍等再点', 'Une action est déjà en cours. Attendez la fin avant de réessayer.'))
          setNotice({ ok: false, text: error.message })
          if (options.rethrow) throw error
          return false
        }
        busyRef.current = true
        setNotice(null)
        try {
          await work()
          if (options.requireReload) {
            const body = await load()
            if (!body) throw new Error(options.reloadError || uiText('操作已提交，但回读失败，请重试', 'L’action a été envoyée, mais le résultat n’a pas pu être relu. Réessayez.'))
            if (options.afterReload) options.afterReload(body)
          }
          // 必须回读的保存只有在确认成功后才提示；其它动作保留原有通知/刷新契约。
          if (done) notify(done)
          if (!options.requireReload) await load()
          return true
        } catch (error) {
          const text = String((error && error.message) || error)
          setNotice({ ok: false, text })
          notify(text, 'error')
          // 审核 T22 B3：失败后不回读 —— 批量操作「一半成功一半失败」时 UI 停在旧状态，
          // 客户看到的是「全都失败了」。回读一次，让已经成功的那些如实显示。
          try { await load() } catch { /* 回读失败不影响错误提示本身 */ }
          // WatcherForm 需要原始错误来留在自己的 SaveBar；其它动作保留旧的 false 契约。
          if (options.rethrow) throw error
          return false
        } finally {
          busyRef.current = false
        }
      }

      /** 保存某条 watcher 的编辑（同一 repo+sessionId 即更新，enabled 不传 = 保持原值）。 */
      const saveEdit = (watcher) => run(async () => {
        await call('/watch', {
          method: 'POST',
          // 只发 touched 字段；repo/sessionId 只是现有 /watch 的定位键，不是全量快照。
          body: JSON.stringify((() => {
            const full = {
              // /state 里的 repo 是**规范化后**的 `owner/name`（provider 单独一个字段）——
              // 提交前必须把 `gitee:` 前缀补回去。否则服务端 parseRepoSpec 会把它判成 GitHub：
              // id 从 `gitee:owner/name#s` 变成 `owner/name#s`，匹配不到已有守 ⇒ **静默新建一条
              // github 孪生守**（每轮 gh 404），而原来那条的间隔/过滤分毫不动
              //（0.10.12 真机踩到：Gitee 仓库改 600 秒保存后仍是 180 秒，面板里还多出一条 404 的孪生）。
              repo: watcherRepoSpec(watcher),
              sessionId: watcher.sessionId,
              // 类型决定服务端 id 前缀（`pr:`）。编辑时 `watchKind` 控件不渲染（modes: ['create']），
              // 所以这里的值只用来让服务端认对 id，不是「用户改类型」的入口。
              watchKind: watcher.kind === 'pr' ? 'pr' : 'issue',
              audit: !!draft.audit,
              adversarialAudit: !!draft.adversarialAudit,
              auditMode: draft.auditMode === 'inline' ? 'inline' : 'subagent',
              intervalSec: numberOrUndefined(draft.intervalSec) ?? watcher.intervalSec,
              filters: {
                labels: String(draft.labels ?? '').split(',').map((v) => v.trim()).filter(Boolean),
                // filters 整块发送，三个名单都必须带上，否则改标签会顺带清空另外两项。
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
            const out = { repo: full.repo, sessionId: full.sessionId }
            // Le type doit partir inconditionnellement : en édition, le contrôle `watchKind` n’est pas rendu, touchedRef ne le contient jamais,
            // et n’envoyer que les champs touchés laisserait le serveur calculer l’id comme « issue » — modifier une veille PR en créerait silencieusement une veille issue.
            out.watchKind = full.watchKind
            const filtersPatch = {}
            const priorityPatch = {}
            for (const key of touchedRef.current) {
              if (key in FILTER_SUBFIELD) filtersPatch[FILTER_SUBFIELD[key]] = full.filters[FILTER_SUBFIELD[key]]
              else if (key in PRIORITY_SUBFIELD) priorityPatch[PRIORITY_SUBFIELD[key]] = full.priority[PRIORITY_SUBFIELD[key]]
              else if (Object.prototype.hasOwnProperty.call(full, key)) out[key] = full[key]
            }
            if (Object.keys(filtersPatch).length > 0) out.filters = filtersPatch
            if (Object.keys(priorityPatch).length > 0) out.priority = priorityPatch
            return out
          })()),
        })
        setEditing(null)
        touchedRef.current = new Set()
        editSnapshotRef.current = null
      }, uiText('已保存：', 'Enregistré : ') + watcher.repo, { rethrow: true })

      const act = (watcher, action) => run(async () => {
        await call('/watch', { method: 'POST', body: JSON.stringify(withWriteScope({ action, id: watcherId(watcher) })) })
      }, action === 'delete' ? uiText('已删除 ', 'Supprimé : ') + watcher.repo
        : action === 'poll' ? uiText('已触发一次轮询：', 'Vérification lancée : ') + watcher.repo
        // 审核 T24 W6：暂停/恢复成功以前什么都不说，客户不确定点没点上。
        : action === 'pause' ? uiText('已暂停：', 'Suspendu : ') + watcher.repo
        : action === 'resume' ? uiText('已恢复：', 'Repris : ') + watcher.repo
        : null)

      // 审核 T24 W1：title 写「这一屏」，实现却遍历全部 watchers —— 筛到 1 条点「全部暂停」会发出 2 条 POST。
      // 让按钮对**看见的那些**生效（与它的文案同口径）。
      const actBulk = (action, list = watchers) => run(async () => {
        for (const watcher of list) {
          if (action === 'pause' && !watcher.enabled) continue
          if (action === 'resume' && watcher.enabled) continue
          await call('/watch', { method: 'POST', body: JSON.stringify(withWriteScope({ action, id: watcherId(watcher) })) })
        }
      }, action === 'pause' ? uiText('全部已暂停', 'Tous les suivis ont été suspendus') : uiText('全部已恢复', 'Tous les suivis ont repris'))

      // Issue 152 : les actions groupées sont ancrées dans la liste des suivis qu'elles
      // appliquent. Après la disparition de la dernière cible (par exemple « Tout suspendre »
      // alors que tous les suivis visibles sont déjà actifs), le bouton correspondant se
      // démonte : s'il avait le focus, on le rend au titre de la liste (tabindex=-1) pour
      // que le clavier ne tombe pas sur <body>.
      const bulkListTitleRef = useRef(null)
      const runBulk = (action, event) => {
        const button = event && event.currentTarget
        const hadFocus = Boolean(button && typeof document !== 'undefined' && document.activeElement === button)
        return actBulk(action, visible).then((result) => {
          if (hadFocus) focusIfConnected(bulkListTitleRef.current)
          return result
        })
      }

      const addWatcher = () => run(async () => {
        if (!createSessionReady) throw new Error(uiText('目标会话不可用：', 'Session cible indisponible : ') + (sessionCatalogMessage || uiText('请选择目标会话', 'choisissez une session cible')))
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
        const nextForm = { ...form, repo: '', goal: '', labels: '', onlyAssigned: false, onlyNewComments: false, allowAuthors: '' }
        setForm(nextForm)
        // Issue 114 : la référence redevient les VALEURS PAR DÉFAUT — les options reconduites
        // restent affichées et seront donc transmises à la veille suivante. Les fondre dans la
        // référence les rendrait « propres » et ferait disparaître du POST suivant les valeurs
        // que le formulaire affiche (réglage fantôme).
        createSnapshotRef.current = { ...CREATE_WATCHER_VALUES }
        createTouchedRef.current = new Set()
        const warnings = (created && Array.isArray(created.warnings)) ? created.warnings : []
        if (warnings.length > 0) notify(uiText('已添加，但注意：', 'Suivi ajouté. À noter : ') + warnings.join(' ／ '), 'error')
        else notify(uiText('已添加，首轮立即开始轮询', 'Suivi ajouté. La première vérification commence maintenant.'), 'info')
        return warnings
      }, null, { rethrow: true })

      const credentialsDirty = Boolean(token.trim() || giteeToken.trim() || gitlabToken.trim() || ghDir.trim())
      const saveCredentials = () => {
        // 空草稿没有可保存的改动；即使绕过 disabled 直接调用，也不能发 {} 后假报成功。
        if (!credentialsDirty) return Promise.resolve(false)
        const draftVersion = credentialsDraftVersionRef.current
        let saveSeq = 0
        return run(async () => {
          saveSeq = ++credentialsSaveSeqRef.current
          const payload = {}
          if (token.trim()) payload.token = token.trim()
          if (giteeToken.trim()) payload.giteeToken = giteeToken.trim()
          if (gitlabToken.trim()) payload.gitlabToken = gitlabToken.trim()
          // 审核 T24 M3：这里以前无条件带 "ghConfigDir" —— ghDir 初值恒为空串且从不回填服务端值，
          // 于是「只改 token」也会发 ghConfigDir:""，服务端把它当「显式清空」，
          // 已绑定的 gh 账号目录被静默解绑（评论改回宿主账号）。
          // 现在只有**填了东西**才发；要解绑请用旁边的「清除」按钮（它显式发空串）。
          if (ghDir.trim()) payload.ghConfigDir = ghDir.trim()
          await call('/credentials', { method: 'POST', body: JSON.stringify(payload) })
        }, uiText('凭证已保存', 'Identifiants enregistrés'), {
          requireReload: true,
          reloadError: uiText('凭证已提交，但回读失败，请重试', 'Les identifiants ont été transmis, mais leur relecture a échoué. Réessayez.'),
          afterReload: () => {
            if (saveSeq !== credentialsSaveSeqRef.current || draftVersion !== credentialsDraftVersionRef.current) return
            setToken('')
            setGhDir('')
            setGiteeToken('')
            setGitlabToken('')
          },
        })
      }

      /** 显式解绑 gh 账号目录（T24 M3：不能在「只改 token」时顺带清掉）。 */
      const clearGhDir = () => run(async () => {
        await call('/credentials', { method: 'POST', body: JSON.stringify({ ghConfigDir: '' }) })
      }, uiText('已解绑 gh 账号目录（评论改回宿主账号）', 'Dossier du compte gh dissocié. Les commentaires seront de nouveau publiés au nom du compte de l’hôte.'))

      const saveGoal = () => {
        // 与按钮/文本域的 disabled 同一道防线：没有会话归属时不能提交或假报成功。
        if (!sessionId) return Promise.resolve(false)
        const draftVersion = goalDraftVersionRef.current
        let saveSeq = 0
        return run(async () => {
          saveSeq = ++goalSaveSeqRef.current
          await call('/goal', { method: 'POST', body: JSON.stringify({ sessionId, objective: goalDraft }) })
        }, uiText('goal 已保存', 'Objectif de la session enregistré'), {
          requireReload: true,
          reloadError: uiText('goal 已提交，但回读失败，请重试', 'L’objectif a été transmis, mais sa relecture a échoué. Réessayez.'),
          afterReload: () => {
            if (saveSeq !== goalSaveSeqRef.current || draftVersion !== goalDraftVersionRef.current) return
            setGoalTouched(false)
          },
        })
      }

      // 四个数字必须加得上总数（以前「已暂停」按 enabled 数、「异常」按 lastError 数：
      // 一条已暂停又有错误的守会被数两次，而「时段外」根本没被数）
      const byState = { active: 0, paused: 0, error: 0, dormant: 0 }
      for (const w of watchers) byState[orbitStateOf(w)] += 1
      const running = byState.active
      const broken = byState.error
      const paused = byState.paused
      const dormant = byState.dormant
      // 可暂停的守 = 还在 enabled 的那些。actBulk('pause') 正是按这个条件跳过的，
      // 按钮的可用状态必须跟它同口径 —— 不同口径就会出现「可点、但一条都没动」。
      // 可暂停 = **当前这一屏**里还在轮询的（与 actBulk 的入参同口径）
      const countPausable = (list) => list.filter((w) => w.enabled).length

      const stateTag = (watcher) => {
        const state = orbitStateOf(watcher)
        const tone = state === 'active' ? 'success' : state === 'paused' ? 'warning' : state === 'dormant' ? 'outline' : 'danger'
        return h(Tag, { tone, title: state === 'dormant' ? uiText('不在活跃时段：只攒条目，不唤醒', 'Hors plage active : les éléments sont conservés sans réveiller la session') : undefined }, STATE_TEXT()[state])
      }

      // 暂停原因：以前它是卡片第 5 行的一句普通字（14px，和「轮询 10 分钟前」同字号同色），
      // 扫一眼只看到琥珀色的「已暂停」胶囊，看不出这条守为什么停着。
      // 现在它跟在标题后面单独一行、加粗 + 警告色（.dt-ticket-note-pause）；
      // 同时全面板只保留这一处 —— 「需要关注」以前又抄了一遍同一句（同一屏出现两次）。
      // 冒号只留一个：后端句子自带冒号时（「不在活跃时段（09:00-23:00 之外）：只攒条目，不唤醒」），
      // 再拼上「暂停唤醒：」就是两个冒号；句内冒号降成破折号，「之外」也多余（「不在…之外」是重复表达）。
      // 正常等待 vs 真异常：以前一律「暂停唤醒：」+ 警告色，把「这轮没变化（304）」
      // 渲染成故障，用户以为守挂了。按 deferReason 分档：等待用中性灰，只有
      // timeout / truncated / admission / session-missing 这类才用警告色。
      const DEFER_CALM = new Set(['active-hours', 'ratelimit', 'quota', 'unchanged', 'observe',
        'cap-session', 'cap-watcher', 'busy', 'etag-stale'])
      const pauseNote = (watcher) => {
        if (watcher.enabled === false) {
          return h('div', { className: 'dt-ticket-note' }, uiText('已停用 —— 不轮询也不唤醒；点「恢复」继续', 'Suivi suspendu : aucune vérification et aucun réveil. Cliquez sur « Reprendre » pour continuer.'))
        }
        const raw = String(watcher.lastDeferred || '').trim()
        const reason = raw
          // 只降全角冒号：时钟 09:00 的冒号是半角，动了就成了「09—— 00」
          ? raw.replace(/（([^）]*?)\s*之外）/, uiText('（$1）', ' ($1)')).replace(/：/g, '—— ')
          : ''
        if (!reason) return null
        const code = String(watcher.deferReason || '').trim()
        const calm = code ? DEFER_CALM.has(code) : /未变化|没有变化|不在活跃时段|仅观察|会话忙|上限|限流|额度/.test(raw)
        return calm
          ? h('div', { className: 'dt-ticket-note' }, uiText('等待中 · ', 'En attente · ') + reason)
          : h('div', { className: 'dt-ticket-note dt-ticket-note-pause' }, uiText('未唤醒 · ', 'Pas de réveil · ') + reason)
      }

      // 行结构对齐官方 rows.tsx 的 TicketLine：dt-ticket（左侧状态列）+ dt-open 标题 + dt-ticket-actions。
      // 标题本身是按钮 —— 官方就是点标题进详情，我们点标题展开行内编辑，交互更轻但不脱离这套结构。
      const STAGE_STATE = { active: undefined, paused: 'warning', error: 'error', dormant: 'warning' }
      const row = (watcher) => {
        // key 必须带 kind：同一个仓库同一个会话完全可以同时开一条 issue 守和一条 PR 守，
        // 而它们的 `repo#sessionId` 一模一样 —— 只按 repo#session 生成的 key 会撞，
        // React 会把两行当成同一条（重复 key），编辑态也会一起展开、改一个两个都动。
        // 服务端的 id 前缀（`pr:`）本来就是为这个存在的，这里跟它对齐。
        const key = watcherKeyOf(watcher)
        const state = orbitStateOf(watcher)
        const rowBody = h('div', { className: 'dt-ticket-body' },
          h('div', { className: 'dt-row-title' },
            h('button', {
              type: 'button', className: 'dt-open', title: uiText('展开或收起这条' + BRAND + '的设置', 'Afficher ou masquer les réglages de ce suivi ' + BRAND),
              'aria-expanded': displayedEditing === key, onClick: () => toggleWatcherEditor(watcher),
            }, watcher.repo)),
          pauseNote(watcher),
          h('div', { className: 'dt-row-meta dt-ticket-meta' },
            stateTag(watcher),
            ...repoBadges(watcher.repoAccess).map((badge) => h(Pill, {
              key: 'b-' + badge.text,
              active: badgeFilter === badge.text,
              onClick: () => setBadgeFilter(badgeFilter === badge.text ? null : badge.text),
            }, badge.text)),
            watcher.observe ? h(Tag, { tone: 'warning' }, uiText('仅观察', 'Observation seule')) : null,
            watcher.activeHours ? h(Tag, null, uiText('时段 ', 'Horaires : ') + watcher.activeHours) : null,
            watcher.isolated ? h(Tag, null, isolationText(watcher)) : null,
            filterText(watcher.filters) ? h(Tag, null, filterText(watcher.filters)) : null,
            // ack 标签决定这条是否还会被叫醒，不能只在工具参数里出现。
            h(Tag, { tone: 'quiet' }, uiText('回执 ', 'Étiquette de traitement : ') + (watcher.ackLabel || ackLabelFallback(watcher, ACK_DEFAULTS))),
            watcher.queuedWakes > 0 ? h(Tag, { tone: 'warning' }, uiText('排队 ', 'En attente : ') + watcher.queuedWakes) : null,
            backoffText(watcher) ? h(Tag, { tone: 'warning' }, backoffText(watcher)) : null,
            (watcher.poll && POLL_STALE_TEXT()[watcher.poll])
              ? h(Tag, { tone: 'warning' }, POLL_STALE_TEXT()[watcher.poll])
              : null),
          // 三行，各管一件事：① 是谁 ② 节律与最近结果 ③ 目标
          // 原来六段用 ' · ' 串成一行（会话 · 每 60s · 轮询 · 唤醒 · 上次唤醒 · 目标），
          // 出图时那行在浅色主题下折成两行、读起来像一堵墙。
          // 标题行已经写了仓库名；这里只补「会话 + 间隔」，并把最近一次结果并进来
          // （原来这一行和下面那行各占 20px，其实说的是同一件事：这个守在干什么、最近怎么样）
          h('div', { className: 'dt-ticket-note' },
            (watcher.title || uiText('未命名会话', 'Session sans nom')) + ' · ' + sessionTag(watcher.sessionId) + uiText(' · 每 ', ' · toutes les ') + (Number(watcher.intervalSec) || 60) + uiText('s', ' s')
            + uiText(' · 轮询 ', ' · dernière vérification : ') + ageText(watcher.lastPoll)),
          watcher.lastWake
            ? h('div', { className: 'dt-ticket-note' },
              uiText('唤醒 ', 'Réveil : ') + wakeText(watcher.lastWake) + (historyText(watcher) ? ' · ' + historyText(watcher) : ''))
            : null,
          watcher.note ? h('div', { className: 'dt-ticket-note' }, uiText('目标: ', 'Objectif : ') + String(watcher.note).slice(0, 40)) : null,
          (watcher.otherSessions && watcher.otherSessions.length > 0)
            ? h('div', { className: 'dt-ticket-note' }, uiText('还有 ', 'Ce dépôt est aussi suivi par ') + watcher.otherSessions.length + uiText(' 个会话也在守这个仓库：', watcher.otherSessions.length > 1 ? ' autres sessions : ' : ' autre session : ') + watcher.otherSessions.join(uiText('、', ', ')) + uiText('（各自独立唤醒；但 ack 标签是仓库级的 —— 任一方 ack 后两边都会跳过，想让两边各处理各的就给对方设不同标签）', '. Les réveils sont indépendants, mais l’étiquette d’acquittement est commune au dépôt. Choisissez des étiquettes différentes pour que chaque session traite les éléments séparément.'))
            : null,
          (() => {
            const fails = Number(watcher.consecutiveFailures) || 0
            if (fails < 1 || !watcher.nextAt) return null
            // 让「为什么很久没动」写在面板上：K8s 的 Job 也是把 backoff 状态暴露在 status 里
            const wait = Math.max(0, Date.now() - Date.parse(watcher.nextAt))
            const left = Date.parse(watcher.nextAt) - Date.now()
            const mins = Math.max(0, Math.round((left > 0 ? left : wait) / 60000))
            // 档位文案从后端给的 retryPolicy 算：写死「2 小时」会在有人改常量后变成谎话
            const policy = (body && body.retryPolicy) || {}
            const budget = Number(policy.budgetAttempts) || 6
            const capMin = Number(policy.slowCapMinutes) || 120
            const capText = capMin >= 60 ? (capMin / 60) + uiText(' 小时', ' h') : capMin + uiText(' 分钟', ' min')
            const slow = fails >= budget ? uiText('（已放慢到 ', ' (intervalle porté à ') + capText + uiText('档）', ')') : ''
            return h('div', { className: 'dt-hint' },
              uiText('已连续失败 ', 'Échecs consécutifs : ') + fails + uiText(' 次 · ', ' · ') + (left > 0 ? uiText('下次重试约 ', 'nouvel essai dans environ ') + mins + uiText(' 分钟后', ' min') : uiText('等待重试', 'en attente d’un nouvel essai')) + slow)
          })(),
          watcher.needsReauth ? h('div', { className: 'dt-banner dt-danger' },
            uiText('凭证失效：跑 gh auth login 重新登录 —— 它不会自己恢复，在此之前这条守只会一直失败', 'Identifiants expirés : reconnectez-vous avec gh auth login. Le suivi restera en échec tant que la connexion ne sera pas rétablie.')) : null,
          watcher.lastError ? (() => {
            const parts = splitErrorText(watcher.lastError)
            // 错误光说「为什么」不够，要能点一下就到「下一步」（服务端已给 kind）
            const FIX = {
              auth: { label: uiText('去填 token', 'Renseigner un jeton'), onClick: () => openSettings('creds') },
              moved: { label: uiText('改仓库地址', 'Modifier l’adresse du dépôt'), onClick: () => setTab('trigger') },
              notfound: { label: uiText('改仓库地址', 'Modifier l’adresse du dépôt'), onClick: () => setTab('trigger') },
              permission: { label: uiText('去填 token', 'Renseigner un jeton'), onClick: () => openSettings('creds') },
              // 本地解析错误：重试没用，只能让人把这段贴出来
              'local-parse': { label: uiText('看诊断', 'Voir le diagnostic'), onClick: () => openSettings('diagnose') },
              network: { label: uiText('立刻重试', 'Réessayer maintenant'), onClick: () => act(watcher, 'poll') },
              ratelimit: { label: uiText('立刻重试', 'Réessayer maintenant'), onClick: () => act(watcher, 'poll') },
              gateway: { label: uiText('立刻重试', 'Réessayer maintenant'), onClick: () => act(watcher, 'poll') },
            }
            const fix = FIX[watcher.lastErrorKind] || null
            // Issue 148 : l'aide d'erreur dépend de l'identifiant réellement utilisé — jeton du
            // panneau, dossier gh dédié ou compte CLI par défaut. Pointer le bon prochain
            // pas, puis « Vérifier maintenant ». L'ouverture des réglages n'émet aucune requête.
            const authGuidance = watcher.lastErrorKind === 'auth'
              ? (credentials.token === 'configured'
                ? uiText('面板 token 在用：到设置 → 凭证替换它，然后点「立刻」重新检查。', 'Le jeton du panneau est en service : remplacez-le dans Réglages → Identifiants, puis cliquez sur « Vérifier maintenant ».')
                : credentials.ghConfigDir === 'configured'
                  ? uiText('这个守用了独立的 gh 配置目录：用 gh auth login 重连那个账号，或在设置 → 凭证填 token，然后点「立刻」重新检查。', 'Ce suivi utilise un dossier de configuration gh dédié : reconnectez son compte avec gh auth login, ou renseignez un jeton dans Réglages → Identifiants, puis cliquez sur « Vérifier maintenant ».')
                  : uiText('gh 没有连接账号：用 gh auth login 登录（或在设置 → 凭证填 token），然后点「立刻」重新检查。', 'gh n’est connecté à aucun compte : connectez-vous avec gh auth login (ou renseignez un jeton dans Réglages → Identifiants), puis cliquez sur « Vérifier maintenant ».'))
              : null
            const errAge = watcher.lastErrorAt ? ageText(watcher.lastErrorAt) : ''
            const staleErr = watcher.lastErrorAt && (Date.now() - Date.parse(watcher.lastErrorAt)) > 3600 * 1000
            return h('div', { className: 'dt-ticket-note dt-ticket-note-error' },
              (errAge && errAge !== '—' ? (staleErr ? uiText('旧记录（', 'Ancien incident (') + errAge + uiText('）：', ') : ') : '(' + errAge + ') ') : '')
              + parts.main.slice(0, 120) + (parts.main.length > 120 ? '…' : ''),
              parts.hint ? h('div', { className: 'dt-hint' }, parts.hint) : null,
              authGuidance ? h('div', { className: 'dt-hint' }, authGuidance) : null,
              fix ? h('div', { className: 'dt-actions' }, h(Btn, { size: 'sm', variant: 'outline', 'aria-label': fix.label, onClick: fix.onClick }, fix.label)) : null)
          })() : null,
          h('div', { className: 'dt-ticket-actions' },
            h(Btn, { size: 'sm', variant: 'outline', icon: h(Icon, { name: 'refresh' }), onClick: () => act(watcher, 'poll') }, uiText('立刻', 'Vérifier maintenant')),
            h(Btn, {
              size: 'sm', variant: 'ghost',
              icon: h(Icon, { name: watcher.enabled ? 'pause' : 'play' }),
              label: watcher.enabled ? uiText('暂停', 'Suspendre') : uiText('恢复', 'Reprendre'),
              onClick: () => act(watcher, watcher.enabled ? 'pause' : 'resume'),
            }, watcher.enabled ? uiText('暂停', 'Suspendre') : uiText('恢复', 'Reprendre')),
            h(ConfirmButton, {
              size: 'sm', variant: 'ghost', icon: h(Icon, { name: 'trash' }), label: uiText('删除', 'Supprimer'),
              confirmLabel: uiText('确认删除', 'Confirmer la suppression'), onConfirm: () => act(watcher, 'delete'),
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
            mode: 'edit', idPrefix: 'watcher-edit-' + encodeURIComponent(key),
            value: editorValue, snapshot: opening, defaults: { ...DEFAULTS, provider: watcher.provider }, sessionId,
            submitLabel: uiText('保存', 'Enregistrer'),
            onChange: (name, next) => setField({ ...draft, [name]: next }),
            onSave: () => saveEdit(watcher),
            onDiscard: (snapshot) => {
              setDraft({ ...snapshot })
              touchedRef.current = new Set()
              setNotice(null)
            },
          })
          : null
        // 官方 TicketLine 是 <li class="dt-row dt-link dt-ticket"> 里套「状态列 + 正文列」，
        // 展开的表单跟在正文列里，不破坏两列网格。
        const bodyChildren = [].concat(rowBody.props.children || []).filter(Boolean)
        // 把「立刻/暂停/删除」并进徽章行的右侧：动作原本独占一行（30px + gap ≈ 22% 行高）。
        // 这里用组合的方式改，而不是剪贴 JSX —— 上一版靠文本替换搬这段，括号错位了两次。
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
            h('span', { className: 'dt-stage', 'data-state': STAGE_STATE[state] }, STATE_TEXT()[state])),
          h('div', { className: 'dt-ticket-body' }, ...bodyChildren, editor))
      }

      const problems = []
      // 按暂停原因筛选时，「需要关注」也一起收窄（否则列表和告警会自相矛盾）
      const deferFilter = reasonFilter && reasonFilter.startsWith('defer:') ? reasonFilter.slice(6) : null
      for (const watcher of watchers) {
        if (deferFilter && watcher.deferReason !== deferFilter) continue
        // 仓库结构问题（关闭 Issues / 是 fork）比轮询失败更早该说：它注定收不到条目
        const structure = repoStructureNote(watcher.repoAccess)
        if (structure) problems.push({ key: 's-' + watcher.repo, text: structure, rank: 3, kind: 'structure' })
        // 只读：以前只在行内显示一个徽章，客户在「需要关注」里看不到，也不知道回写会 403
        const readOnly = accessNoteForPanel(watcher.repoAccess, watcher.repo)
        if (readOnly) problems.push({ key: 'ro-' + watcher.repo, text: readOnly, rank: 4, kind: 'readonly' })
        // 叫醒了但没回音：守在工作、消息也进去了，但会话没动手（规则缺失或被忽略）
        if (Number(watcher.silentWakes) >= 2) {
          problems.push({
            key: 'silent-' + watcher.repo,
            rank: 2, kind: 'silent',
            text: watcher.repo + uiText(' 连续 ', ' : ') + watcher.silentWakes + uiText(' 次被叫醒后没有动作（没看到 watch_ack 标签）—— 会话可能没按规则处理', ' réveils consécutifs sans action (aucune étiquette watch_ack). Vérifiez que la session suit les consignes du dépôt.'),
            action: { label: uiText('看建议规则', 'Voir la règle suggérée'), onClick: () => setGlossary('rules:' + watcher.repo) },
          })
        }
        // 被反复重开的条目：说明"之前判过不做"可能有问题，值得人看一眼
        if (watcher.lastReopened) {
          problems.push({ key: 'r-' + watcher.repo, text: watcher.repo + ' #' + watcher.lastReopened + uiText(' 被重新打开过 —— 之前判"不做"可能不对', ' a été rouvert. La décision précédente de ne pas intervenir est peut-être à revoir.'), rank: 5, kind: 'reopened' })
        }
        if (watcher.lastError) {
          // 同样拆开：现象截断、建议保留（这里原来是整串塞进「需要关注」）
          const parts = splitErrorText(watcher.lastError)
          problems.push({
            key: 'e-' + watcher.repo,
            rank: 1, kind: 'error',
            // 审核 T33 M3：以前一律写「轮询失败」—— 而唤醒失败时轮询是**成功的**，归错了类。
            // `wake:` 前缀由 lib/watch.js 的 planWakeSettlement 打上。
            text: watcher.repo + (isWakeFailure(watcher.lastError) ? uiText(' 唤醒失败：', ' · échec du réveil : ') : uiText(' 轮询失败：', ' · échec de la vérification : '))
              + parts.main.replace(/^wake:\s*/, '').slice(0, 120) + (parts.main.length > 120 ? '…' : '') + ' ' + parts.hint,
          })
        }
        // 暂停原因不在「需要关注」里重复：卡片里已经有一行加粗警告色的「暂停唤醒：…」（见 pauseNote），
        // 两处并排会让同一句话在同一屏出现两次；而且「时段外 / 已停用」是配置出来的状态、不是待处理的问题。
      }
      if (body.gh && body.gh.ok === false && credentials.token === 'none') {
        problems.push({ key: 'gh', rank: 0, kind: 'gh', text: uiText('gh CLI 不可用，且没有配置 token —— 现在所有轮询都会失败。先跑 gh auth login，或在「设置 → 凭证」填一个 token。', 'Aucun jeton configuré et gh CLI indisponible : toutes les vérifications échoueront. Connectez-vous avec gh auth login ou renseignez un jeton dans Réglages → Identifiants.') })
      }
      if (watchers.length > 0 && credentials.token === 'none') {
        problems.push({ key: 'cred', rank: 7, kind: 'cred', text: uiText('未配置 token，正在复用已登录的 gh CLI（可用 panel 填 token 换成独立凭据）', 'Aucun jeton configuré : le plugin utilise le compte déjà connecté dans gh CLI. Vous pouvez définir un jeton distinct dans les réglages.') })
      }

      const needle = search.trim().toLowerCase()
      const matches = (watcher) => !needle
        || watcher.repo.toLowerCase().includes(needle)
        || (watcher.title || '').toLowerCase().includes(needle)
        || (watcher.filteredLog || []).some((entry) => String(entry.number).includes(needle) || String(entry.title || '').toLowerCase().includes(needle))
      const matchesBadge = (watcher) => !badgeFilter
        || repoBadges(watcher.repoAccess).some((badge) => badge.text === badgeFilter)
      const hasProblem = (watcher) => Boolean(watcher.lastError)
        || Boolean(watcher.poll && POLL_STALE_TEXT()[watcher.poll])
        || Boolean(watcher.lastReopened)
        || Number(watcher.silentWakes) >= 2
        || Boolean(repoStructureNote(watcher.repoAccess))
        || repoBadges(watcher.repoAccess).some((badge) => badge.tone === 'warning' || badge.tone === 'danger')
      const problemCount = watchers.filter(hasProblem).length
      const stateMatches = (watcher) => {
        const state = orbitStateOf(watcher)
        if (stateFilter === 'active') return state === 'active'
        if (stateFilter === 'paused') return state === 'paused'
        if (stateFilter === 'error') return state === 'error'
        if (stateFilter === 'dormant') return state === 'dormant'
        return true
      }
      const visible = watchers.filter((watcher) => matches(watcher) && matchesBadge(watcher) && stateMatches(watcher)
        && (!problemsOnly || hasProblem(watcher))
        && (!deferFilter || watcher.deferReason === deferFilter))
      const hasActiveFilters = Boolean(needle || badgeFilter || stateFilter || problemsOnly || deferFilter)
      const clearAllFilters = () => {
        setBadgeFilter(null); setStateFilter(null); setSearch(''); setProblemsOnly(false); setReasonFilter(null)
      }

      // T24 W1：「全部暂停/全部恢复」对**这一屏**生效，可用性也按这一屏算（同口径）。
      const pausable = countPausable(visible)
      const resumable = visible.length - pausable

      const filterSummary = (() => {
        // 筛选汇总：叠加时用一行说清「应用了哪几个」，而不是每条各占一行。
        // 只有一个筛选时仍然是一句「只看 X 的守（N 条）：清除」。
          const chips = []
          if (badgeFilter) chips.push({ label: badgeFilter, clear: () => setBadgeFilter(null) })
          if (stateFilter) chips.push({ label: STATE_TEXT()[stateFilter], clear: () => setStateFilter(null) })
          if (needle) chips.push({ label: uiText('搜索「', 'Recherche : « ') + needle + uiText('」', ' »'), clear: () => setSearch('') })
          if (problemsOnly) chips.push({ label: uiText('有问题', 'Avec incident'), clear: () => setProblemsOnly(false) })
          if (deferFilter) chips.push({ label: uiText('暂停原因「', 'Motif de suspension : « ') + (DEFER_LABELS[deferFilter] || deferFilter) + uiText('」', ' »'), clear: () => setReasonFilter(null) })
          if (chips.length === 0) return null
          return h('div', { className: 'dt-row-meta', key: 'filter-summary' },
            (() => {
              // 拼成一个文本节点：拆成多段会让文案断言断在标签边界上
              const head = chips.length > 1
                ? uiText('已应用 ' + chips.length + ' 个筛选', 'Filtres actifs : ' + chips.length)
                : uiText('只看 ', 'Filtre : ') + chips.map((c) => c.label).join(uiText('、', ', '))
              return h('span', null, head + uiText(' 的守（', ' · suivis affichés : ') + visible.length + uiText(' 条）：', '. '))
            })(),
            ...chips.map((chip) => h(Pill, { key: chip.label, onClick: chip.clear }, chip.label + ' ✕')),
            chips.length > 1
              ? h(Pill, { key: '__all', onClick: clearAllFilters }, uiText('全部清除', 'Effacer tous les filtres'))
              : null)
      })()

      // 《为什么做这个产品》的三个成功指标：叫醒之后**有没有动作**。
      // 没有这个数，「不打断」只是信念 —— 你没法知道自己在优化还是在变吵。
      const qualityTotals = watchers.reduce((acc, w) => {
        const q = w.quality
        if (q && typeof q === 'object') {
          acc.woken += Number(q.itemsWoken) || 0
          acc.acked += Number(q.itemsAcked) || 0
        }
        return acc
      }, { woken: 0, acked: 0 })

      // 服务端已限制每守带回的记录数；面板在全局合并后排序，不能按守各切两条再拼接。
      const filteredEntries = watchers
        .flatMap((watcher) => (watcher.filteredLog || []).map((entry, sourceIndex) => ({ watcher, entry, sourceIndex })))
        .sort((a, b) => String(b.entry.at || '').localeCompare(String(a.entry.at || '')))

      // ── Hub 三栏投影（左会话 / 中规则 / 右来源）────────────────────────
      // 数据全部来自已有的 body.watchers 与 body.unrouted，不新增接口、不新增 hook。
      // 布局宽度依据实测（2026-12-02 真实 GUI）：点开插件页后可用 1539px，三栏每栏 ~500px。
      // 窄屏靠 CSS 容器查询降级，不在 JS 里量宽度（避免 resize 抖动与首帧错位）。
      const hubSessions = (() => {
        const byId = new Map()
        for (const w of watchers) {
          for (const id of [w.sessionId, w.ownerSessionId]) {
            if (!id) continue
            const row = byId.get(id) || { id, owned: 0, received: 0, repos: [] }
            if (w.sessionId === id) row.received += 1
            if (w.ownerSessionId === id) row.owned += 1
            // 带上这个会话在盯的仓库：sessionId 是 UUID，用户认不出；
            // 仓库名 `owner/repo` 才是他一眼能对上的东西（2.0.58）。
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
          const key = String(w.repo || '?')
          row.repos.set(key, (row.repos.get(key) || 0) + 1)
          byProvider.set(provider, row)
        }
        return [...byProvider.values()]
      })()
      const hubRules = (() => {
        // 规则表来自 hub_route 的语义：显式绑定 > 正则 > LLM 兜底。
        // 面板这边只展示「当前有哪些守指向哪个会话」这一层可推导的事实，
        // 不编造规则 —— 规则本身存在预设里，面板读不到就不假装有。
        const explicitRows = watchers
          .filter((w) => w.ownerSessionId && w.sessionId && w.ownerSessionId !== w.sessionId)
          .map((w) => ({ kind: 'explicit', repo: w.repo, from: w.ownerSessionId, to: w.sessionId }))
        return explicitRows
      })()

      // 三栏内容：每栏先算成一个节点，外层只做排布 —— 括号层级扁平，改起来不易错。
      //
      // 设计约束（用户 2026-12-03 明确要求）：**UI 是给人看的，要简洁可读**。
      // 原来的「会话」栏列的是 sessionId 前 20 个字符 —— 真实 id 是
      // `session-bdb66fbf-aefb-49e1-bfbc-d7244948d903`，截断后是 `session-bdb66fbf-aef`，
      // 用户既认不出这是哪个会话，也不知道该拿它做什么。
      // 改成展示**用户认识的东西**：这个会话在替哪些仓库盯着。仓库名 `owner/repo` 一眼可辨。
      // 第一栏：从「按会话聚合」改成「**有什么需要我决定**」（2.0.59）。
      // 理由：会话栏列的是 sessionId（UUID），用户认不出也不关心；
      // 「要不要我处理」才是使用者视角，按会话/来源分组是运维视角。
      // 注意：这里**只列种类和计数，不复述每一条** —— 条目本身下面还有专门的一块，
      // 复述会让同一条问题在页面上出现两次（T34 那条规则管的就是这个）。
      const hubTodoKinds = (() => {
        const kinds = new Map()
        for (const p of new Map(problems.map((x) => [x.key, x])).values()) {
          const k = String(p.kind || 'other')
          kinds.set(k, (kinds.get(k) || 0) + 1)
        }
        const LABEL = {
          structure: uiText('仓库结构问题（收不到条目）', 'Configuration du dépôt empêchant la réception'),
          readonly: uiText('只读仓库（回写会 403）', 'Dépôt en lecture seule (écriture refusée avec un code 403)'),
          silent: uiText('叫醒了没回音', 'Réveil sans réponse'),
          error: uiText('轮询失败', 'Échec de l’interrogation'),
          cred: uiText('cred', 'Identifiants GitHub'),
          gh: uiText('gh', 'Accès à GitHub CLI'),
          reopened: uiText('reopened', 'Éléments rouverts'),
          other: uiText('其他', 'Autres'),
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
        : h('p', { className: 'dt-hub3-empty' }, uiText('没有需要你处理的', 'Aucune action requise'))
      const hubColumn = (title, body) => h('section', { className: 'dt-hub3-col' },
        h('h4', { className: 'dt-hub3-title' }, title), body)
      const hubSessionList = hubSessions.length > 0
        ? h('ul', { className: 'dt-hub3-list' },
          hubSessions.slice(0, 6).map((row) => h('li', { key: row.id, className: 'dt-hub3-row' },
            h('span', { className: 'dt-hub3-name', title: row.id + (row.repos.length ? uiText('\n盯着：', '\nDépôts suivis : ') + row.repos.join('\n') : '') },
              row.repos.length > 0 ? row.repos.slice(0, 2).join(' · ') : uiText('（暂无仓库）', '(aucun dépôt)')),
            h('span', { className: 'dt-hub3-num' }, String(row.received + row.owned)))))
        : h('p', { className: 'dt-hub3-empty' }, uiText('还没有会话在盯着仓库', 'Aucune session ne suit de dépôt pour le moment'))
      const hubRuleList = hubRules.length > 0
        ? h('ul', { className: 'dt-hub3-list' },
          hubRules.slice(0, 6).map((row, i) => h('li', { key: 'r' + i, className: 'dt-hub3-row' },
            h('span', { className: 'dt-hub3-tag' }, uiText('绑定', 'Associer')),
            h('span', { className: 'dt-hub3-name', title: row.repo }, String(row.repo || '?')))))
        // 空态要回答「那我该怎么用」而不是只说「还没有」（2.0.60）。
        // 用户实测反馈：「就一个小框，也没有设置页面，我该怎么使用呢」——
        // 根因是 Hub 预设随插件装好了、工具也有了，但面板里从没告诉人去哪儿开。
        : h('div', { className: 'dt-hub3-empty' },
          h('p', null, uiText('还没有跨会话分派。', 'Aucune distribution entre sessions.')),
          h('p', null, uiText('用法：新建一个会话，模式选「SuperAgent」。它能读外部事件、', 'Créez une session en mode SuperAgent pour lire les événements externes ')
            + uiText('判断该交给哪个已配置的会话，自己不执行命令。', 'et les attribuer à une session configurée. Le Hub exécute uniquement la distribution.')))
      const hubRuleMeta = h('div', { className: 'dt-hub3-meta' },
        h('span', null, uiText('守 ', 'Suivis : '), h('b', null, String(watchers.length))),
        h('span', null, uiText('会话 ', 'Sessions : '), h('b', null, String(hubSessions.length))),
        h('span', null, uiText('未路由 ', 'Sans destination : '), h('b', null, String(unrouted.count))))
      const providerLabels = { github: uiText('GH', 'GitHub'), gitlab: uiText('GL', 'GitLab'), gitee: uiText('GT', 'Gitee') }
      const hubSourceList = h('ul', { className: 'dt-hub3-list' },
        hubSources.map((row) => h('li', { key: row.provider, className: 'dt-hub3-row' },
          h('span', { className: 'dt-hub3-tag' }, providerLabels[row.provider] || row.provider),
          h('span', { className: 'dt-hub3-name', title: [...row.repos.keys()].join(', ') },
            [...row.repos.keys()].join(' · ')))))
      // 三栏只在**有东西要看**时出现（2.0.60，取经 DeepSeek 官方 superagent 原型）。
      //
      // 官方 `docs/000-philosophy.md` 原话：
      //   "A panel that shows only what needs a person. **A healthy state takes no space.**"
      //
      // 以前无论有没有内容，三栏都占一整块，里面写着「没有需要你处理的」——
      // 那是**用一整块版面告诉人「没事」**，本身就是注意力成本。
      // 现在：三栏全空 → 整块不渲染。信息没少（本来也是"没有"），像素少了。
      // 判据只看「**有没有事要人处理**」，不看「有没有配置」。
      //
      // 2.0.61 我写成 problems || hubRules || hubSources —— 但 hubSources 只要有守就非空，
      // 于是「全健康不占用版面」实际只在**一条守都没有**时成立（那时用户看的是引导卡，
      // 根本不需要这一块）。健康用户首屏一直看到一块版面和一句「没有需要你处理的」。
      // 双盲 B 组当场指出这与我宣称的修法不符 —— 声明与行为必须一致。
      //
      // 分派规则与信息源属于「**配置**」，不是「需要处理」，不占版面 ——
      // 那份信息在「总览」的按仓库列表和守列表里已经有了，不丢。
      //
      // unrouted.count > 0 要算进来：未路由事件就是「有人发了话、但没有任何规则
      // 认领它」——那正是最需要人来看的东西，不是健康状态。
      const hubHasContent = problems.length > 0 || unrouted.count > 0
      const hubColumns = hubHasContent
        ? h('div', { className: 'dt-hub3' },
          hubColumn(uiText('需要我处理', 'À traiter'), hubTodoList),
          hubColumn(uiText('Hub · 分派', 'Centre de distribution'), h('div', null, hubRuleList, hubRuleMeta)),
          hubColumn(uiText('信息源', 'Sources'), hubSourceList))
        : null

      const overview = [
        filterSummary,
        h('div', { className: 'dt-stats', key: 'stats', style: scope === 'session' ? { display: 'none' } : undefined },
          h(Stat, {
            key: 'all', value: watchers.length, unit: uiText('条', watchers.length > 1 ? 'suivis ' : 'suivi ') + BRAND,
            active: stateFilter === null, onClick: () => setStateFilter(null),
          }),
          h(Stat, {
            key: 'run', value: running, unit: uiText('主理中', 'en cours'),
            active: stateFilter === 'active', onClick: () => setStateFilter(stateFilter === 'active' ? null : 'active'),
          }),
          h(Stat, {
            key: 'pause', value: paused, unit: uiText('已暂停', paused > 1 ? 'suspendus' : 'suspendu'),
            active: stateFilter === 'paused', onClick: () => setStateFilter(stateFilter === 'paused' ? null : 'paused'),
          }),
          h(Stat, {
            key: 'err', value: broken, unit: uiText('异常', 'en erreur'),
            active: stateFilter === 'error', onClick: () => setStateFilter(stateFilter === 'error' ? null : 'error'),
          }),
          // 「有动作（ack）」与「时段外」从首屏移到「判定」页（2.0.59）。
          // 理由：用户要第一眼看的是「在盯多少 / 有没有异常 / 有没有要我处理的」，
          // 这两个是调优指标（叫醒准不准、时段配置合不合适），不是日常状态。
          // 仍然是可查的，只是不占首屏位置。
          dormant > 0 ? h(Stat, {
            key: 'dormant', value: dormant, unit: uiText('时段外', 'hors plage active'),
            active: stateFilter === 'dormant', onClick: () => setStateFilter(stateFilter === 'dormant' ? null : 'dormant'),
          }) : null),
        filteredEntries.length > 0 && scope !== 'session'
          // 右栏是「当前项目的最小视图」，被过滤明细留在左侧完整面板，避免 314px 里塞两块折叠列表。
          ? h(Section, { key: 'filtered', title: uiText('最近被过滤', 'Éléments filtrés récemment') },
            h(CollapsibleList, {
              title: uiText('看被过滤的条目', 'Voir les éléments filtrés'),
              items: filteredEntries.map(({ watcher, entry, sourceIndex }) => {
                const head = watcher.repo + uiText(' · 会话 ', ' · session ') + sessionTag(watcher.sessionId)
                  + ' · #' + String(entry.number ?? '—') + ' ' + (entry.title || '') + ' — ' + entry.reason
                const at = String(entry.at || '')
                return {
                  key: ['filtered', watcher.sessionId, watcher.repo, entry.number, entry.at, entry.reason, sourceIndex]
                    .map((part) => String(part ?? '')).join('|'),
                  summary: head + ' · ' + (at || uiText('时间未知', 'Heure inconnue')),
                  content: h(React.Fragment, null, head, ' · ',
                    h('time', { dateTime: at || undefined, title: at || undefined }, at || uiText('时间未知', 'Heure inconnue'))),
                }
              }),
            }))
          : null,
        // 排序：会丢消息的（失败/没回音）排前面；静态提示（仓库归档、只读）排后面
        (() => {
          // 审核 T34：知识库那条「同一条只出现一次」从 0.9.87 落地起就**没成立过** ——
          // 当时只删掉了循环体内重复 push 的那一行，从未按 key 去重。
          // 而面板拿到的是**全部会话**的守：两个会话守同一仓库，就会出两条一字不差的条目。
          // 排序前按 key 去重（保留第一条：先 push 的 rank 更高）。
          const deduped = [...new Map(problems.map((item) => [item.key, item])).values()]
          problems.length = 0
          problems.push(...deduped)
          problems.sort((a, b) => ((a.rank ?? 9) - (b.rank ?? 9)) || String(a.text).localeCompare(String(b.text)))
          return problems.length > 0
        })()
          // 审核 T24 W4：这里的 count 是**条目数**（一条守可能贡献多条），而「只看有问题的 (N)」是**守的条数**。
        // 两个数字口径不同是对的，但要说清，否则客户会以为算错了。
        ? h(Section, { key: 'problems', title: uiText('需要关注', 'Points à vérifier'), count: problems.length, subtitle: uiText('共 ' + problems.length + ' 条问题，涉及 ' + problemCount + ' 条守',
          problems.length + (problems.length > 1 ? ' incidents' : ' incident') + ' · ' + problemCount + (problemCount > 1 ? ' suivis concernés' : ' suivi concerné')) },
            // 审核 T24 M4：以前只渲染 item.text，构造好的 item.action（「看建议规则」）没人消费 ——
            // 于是那个按钮永不出现，而 AGENTS.md 建议弹层唯一的入口就是它。
            h('ul', { className: 'dt-plain-list' }, problems.map((item) => h('li', { key: item.key, className: 'dt-danger' },
              item.text,
              item.action ? h(Btn, { variant: 'link', size: 'sm', 'aria-label': item.action.label, onClick: item.action.onClick }, item.action.label) : null))))
          : null,
        // 中间态：已经有守、但一次都没唤醒过 —— 这不是"没配置"，是"在等"。
        // 只留一句。叫醒之后按什么规则处理（AGENTS.md → 修/回/待定 → watch_ack）
        // 移进「判定」页的问号提示：主面板常驻四行灰字会把右栏挤成一团。
        (watchers.length > 0 && watchers.every((w) => !w.lastWake))
          ? h('div', { className: 'sa-dock-foot', key: 'waiting' },
            uiText('还没有唤醒过：仓库有新条目就叫醒本会话，点「立刻」可以先试一次。', 'Aucun réveil pour l’instant. Cette session sera réveillée en cas de nouvelle activité sur le dépôt. Pour essayer, cliquez sur « Vérifier maintenant ».'))
          : null,
        // 需要重启：这是"功能看起来没生效"最常见的根因，必须显眼
        (body.installedVersion && body.runningVersion && body.installedVersion !== body.runningVersion)
          ? h('div', { className: 'dt-banner dt-danger', key: 'restart-needed' },
            uiText('代码已更新到 ', 'Version installée : ') + body.installedVersion + uiText('，但宿主还在跑 ', ' ; version en cours : ') + body.runningVersion
            + uiText(' —— 服务端改动需要重启宿主才生效（客户端部分已生效，所以界面可能看起来是新的）。', '. Redémarrez DSH pour activer la partie serveur ; l’interface utilise déjà la nouvelle version.'))
          : null,
        h(Section, {
          key: 'list',
          title: needle ? uiText('搜索结果', 'Résultats de recherche') : uiText(BRAND, 'Suivis'),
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
                title: uiText('暂停这一屏显示的 主理鱼', 'Suspendre les suivis affichés') + (visible.length !== watchers.length ? uiText('（已筛选：', ' (filtre : ') + visible.length + '/' + watchers.length + uiText('）', ')') : '') + uiText('，共 ', ' ; suivis à suspendre : ') + pausable + uiText(' 条可暂停', '.'),
                'aria-label': uiText('全部暂停', 'Tout suspendre'),
                onClick: (event) => runBulk('pause', event),
              }, uiText('全部暂停', 'Tout suspendre')) : null,
              resumable > 0 ? h(Btn, {
                size: 'sm',
                title: uiText('恢复这一屏显示的已暂停主理鱼', 'Reprendre les suivis suspendus affichés') + (visible.length !== watchers.length ? uiText('（已筛选：', ' (filtre : ') + visible.length + '/' + watchers.length + uiText('）', ')') : '') + uiText('，共 ', ' ; suivis à reprendre : ') + resumable + uiText(' 条可恢复', '.'),
                'aria-label': uiText('全部恢复', 'Tout reprendre'),
                onClick: (event) => runBulk('resume', event),
              }, uiText('全部恢复', 'Tout reprendre')) : null)
            : undefined,
        },
          watchers.length === 0
            ? h(Onboarding, { onStart: () => setTab('trigger'), sessionScope: scope === 'session' })
            : visible.length === 0
              ? h('div', { className: 'dt-empty' },
                h(Hint, null, needle
                  ? uiText('没有匹配「', 'Aucun résultat pour « ') + search.trim() + uiText('」的', ' » dans ') + BRAND + uiText('。', '.')
                  : hasActiveFilters
                    ? uiText('没有符合当前筛选条件的', 'Aucun suivi ne correspond aux filtres dans ') + BRAND + uiText('。', '.')
                    : uiText('当前没有可显示的', 'Aucun suivi à afficher dans ') + BRAND + uiText('。', '.')),
                hasActiveFilters
                  ? h('div', { className: 'dt-actions' },
                    h(Btn, { size: 'sm', variant: 'outline', onClick: clearAllFilters }, uiText('清除全部筛选', 'Effacer tous les filtres')))
                  : null)
              : h('ul', { className: 'dt-list' }, visible.map(row))),
      ]

      // 判定日志（对应官方 eval 页）：每轮的唤醒结果、跳过原因、被过滤记录，一次看全。
      // 结构对齐官方 rows.tsx DecisionLine：ul.dt-list > li.dt-row.dt-ticket；
      // ol.dt-timeline 只保留给追溯与运行时事件，不再把不同语义混成一种列表。
      // 跳过原因分布：把「为什么没叫醒」做成可读的统计（客户最常问的问题）
      const reasonTotals = (() => {
        const merged = {}
        for (const w of watchers) for (const [reason, n] of Object.entries(w.filterCounts || {})) {
          merged[reason] = (Number(merged[reason]) || 0) + (Number(n) || 0)
        }
        return Object.entries(merged).sort((a, b) => b[1] - a[1]).slice(0, 8)
      })()
      const judge = h(Section, {
        title: uiText('判定日志（最近 5 次唤醒）', 'Journal des décisions (5 derniers réveils)'),
        count: watchers.reduce((n, w) => n + (w.history || []).length, 0),
        action: h(InfoTip, { text: uiText('每轮判定都会记一条：唤醒、仅观察，或跳过及其原因。只存最近若干条。', 'Chaque vérification indique sa décision : réveil, observation seule ou passage ignoré avec son motif. Seules les décisions récentes sont conservées.') }),
      },
        // 规则说明放这里而不是主面板：主面板只留一句，避免右栏被灰字堆满。
        h(Hint, { key: 'rules' }, uiText('叫醒后按 AGENTS.md → 修 / 回 / 待定 → 做完写回并 watch_ack；只处理列出的几条，不会扩大范围。', 'Après le réveil, la session suit AGENTS.md pour corriger, répondre ou différer. Elle rend compte du résultat et marque les éléments traités avec watch_ack, sans sortir de la liste.')),
        // 叫醒准不准：有动作（ack）的条数 / 叫醒过的条数。
        // 这是**调优指标**，从首屏搬到这里（2.0.59）—— 首屏留给「在盯多少 / 有没有异常」。
        // 低于 0.7 说明叫醒的多是噪音，该调过滤/优先级，而不是叫醒更多。
        qualityTotals.woken > 0
          ? h('div', { key: 'quality', className: 'dt-banner', role: 'status' },
            // Issue #52 : pluriel français — singulier pour 0 et 1 (Intl.PluralRules).
            h('p', null, uiText('叫醒质量：', 'Réveils utiles : ') + qualityTotals.acked + ' / ' + qualityTotals.woken + uiText(' 条叫醒后有动作（ack）。', panelPlural(qualityTotals.woken, ' réveil a été suivi d’une action (ack). ', ' réveils ont été suivis d’une action (ack). '))),
            h('p', null, qualityTotals.acked / qualityTotals.woken >= 0.7
              ? uiText('这个比例算健康 —— 叫醒的多数确实需要处理。', 'La plupart des réveils ont nécessité une intervention.')
              : uiText('低于 0.7 说明叫醒的有不少是噪音：该调过滤条件或优先级，而不是叫醒更多。', 'En dessous de 70 %, ajustez les filtres ou les priorités pour réduire les réveils inutiles.')))
          : null,
        (() => {
          const needle = search.trim()
          // 审核 T40 M3：以前只认纯数字 —— Gitee 的编号是 IKSQJH 这种字符串，
          // 于是**连追溯按钮都不生成**。而「这条为什么没叫醒我」正是这个产品的核心诉求。
          const asNumber = /^#?[A-Za-z0-9_-]+$/.test(needle) ? needle.replace(/^#/, '') : ''
          const onlyRepo = watchers.length === 1 ? watchers[0].repo : ''
          return h(Section, { key: 'trace', title: uiText('追溯一条', 'Historique d’un élément'), hint: uiText('在右上角搜索框输入编号（GitHub 如 42，Gitee 如 IKSQJH），就能查它经历了什么：被过滤、已唤醒，还是根本没轮到', 'Dans la recherche en haut à droite, saisissez son numéro (par exemple 42 pour GitHub ou IKSQJH pour Gitee) pour savoir s’il a été filtré, a déclenché un réveil ou n’a pas encore été examiné.') },
            asNumber
              ? h('div', { className: 'dt-row-meta' },
                h('button', {
                  className: 'dt-textlink',
                  type: 'button',
                  onClick: async () => {
                    const seq = ++traceSeqRef.current
                    setTraceResult({ loading: true, number: asNumber })
                    try {
                      const query = '/trace?number=' + encodeURIComponent(asNumber) + (onlyRepo ? '&repo=' + encodeURIComponent(onlyRepo) : '')
                      const payload = await call(query)
                      if (seq !== traceSeqRef.current) return
                      setTraceResult(payload || { text: uiText('没有结果', 'Aucun résultat'), traces: [] })
                    } catch (error) {
                      if (seq !== traceSeqRef.current) return
                      setTraceResult({ error: String((error && error.message) || error), number: asNumber })
                    }
                  },
                }, uiText('追溯 #', 'Suivre le parcours du nº ') + asNumber),
                h('span', { className: 'dt-row-meta' }, onlyRepo ? uiText('（在 ', ' (dans ') + onlyRepo + uiText(' 里查）', ')') : uiText('（在所有守里查）', ' (dans tous les suivis)')))
              : null,
            traceResult ? h(TraceTimeline, { payload: traceResult }) : null)
        })(),
        (() => {
          const counts = new Map()
          for (const w of watchers) if (w.deferReason) counts.set(w.deferReason, (counts.get(w.deferReason) || 0) + 1)
          if (counts.size === 0) return null
          return h('div', { className: 'dt-row-meta', key: 'defer-totals' },
            h('span', null, uiText('暂停原因：', 'Motif de suspension : ')),
            [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([code, n]) => h(Pill, {
              key: code,
              active: deferFilter === code,
              onClick: () => setReasonFilter(deferFilter === code ? null : 'defer:' + code),
            }, (DEFER_LABELS[code] || code) + ' × ' + n)),
            deferFilter ? h(Pill, { key: 'clear-defer', onClick: () => setReasonFilter(null) }, uiText('清除', 'Effacer')) : null)
        })(),
        reasonTotals.length > 0
          ? h('div', { className: 'dt-row-meta', key: 'reason-totals' },
            h('span', null, uiText('跳过原因累计：', 'Motifs d’omission cumulés : ')),
            reasonTotals.map(([reason, n]) => h(Pill, {
              key: reason,
              active: reasonFilter === reason,
              onClick: () => setReasonFilter(reasonFilter === reason ? null : reason),
            }, reason + ' × ' + n)),
            reasonFilter ? h(Pill, { key: 'clear', onClick: () => setReasonFilter(null) }, uiText('清除筛选', 'Effacer le filtre')) : null)
          : null,
        reasonFilter
          ? h('ul', { className: 'dt-plain-list', key: 'reason-entries' },
            watchers.flatMap((w) => (w.filteredLog || [])
              .filter((entry) => entry.reason === reasonFilter)
              .map((entry) => h('li', { key: w.repo + '#' + entry.number + entry.at },
                w.repo + ' #' + entry.number + ' ' + String(entry.title || '').slice(0, 60)))))
          : null,
        watchers.length === 0
          // 判定页的空态也要给路径：说清「加一条之后这里会出现什么」，而不是一句「还没有主理鱼」
          ? h('div', { className: 'dt-empty' },
            h('p', { className: 'dt-step-title' }, uiText('还没有可判定的记录', 'Aucune décision enregistrée')),
            h('p', { className: 'dt-step-detail' }, uiText('添加一条', 'Ajoutez un suivi dans ') + BRAND + uiText('之后，每轮判定都会记在这里：唤醒、仅观察，或跳过及其原因。', ' pour voir ici chaque décision : réveil, observation seule ou passage ignoré avec son motif.')),
            h('div', { className: 'dt-actions' },
              h(Btn, { size: 'sm', variant: 'primary', onClick: () => setTab('trigger') }, uiText('去添加第一条', 'Ajouter le premier suivi'))))
          : (() => {
            // 跨守按时间倒序合并，再按「今天 / 昨天 / 具体日期」分组：
            // 每天独立 Section + ul，日期标题不是事件 li，列表语义不再混用。
            const merged = watchers
              .flatMap((watcher) => (watcher.history || []).slice(-6).map((entry) => ({ watcher, entry })))
              .sort((a, b) => String(b.entry.at || '').localeCompare(String(a.entry.at || '')))
            const groups = []
            merged.forEach(({ watcher, entry }, index) => {
              const day = String(entry.at || '').slice(0, 10)
              let group = groups[groups.length - 1]
              if (!group || group.day !== day) {
                group = { day, label: dayLabel(entry.at), items: [] }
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

      /** 时间线分组标题：今天 / 昨天 / 具体日期（本地时区）。 */
      function dayLabel(iso) {
        const date = new Date(iso)
        if (Number.isNaN(date.getTime())) return uiText('更早', 'Plus ancien')
        const today = new Date()
        const day = (d) => d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate()
        if (day(date) === day(today)) return uiText('今天', 'Aujourd’hui')
        const yesterday = new Date(today.getTime() - 86400000)
        if (day(date) === day(yesterday)) return uiText('昨天', 'Hier')
        // Issue #52 : même tag résolu que les dates modulaires (fr, fr-FR, fr-CA…).
        if (panelLocale === 'fr') {
          const localized = panelDateText(date, { day: 'numeric', month: 'long' })
          if (localized) return localized
        }
        return (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日'
      }

      function eventRow(watcher, entry, index) {
        const label = entry.ok ? uiText('已唤醒', 'Réveil effectué') : entry.reason === 'observe' ? uiText('仅观察（未唤醒）', 'Observation seule (sans réveil)') : uiText('跳过：', 'Ignoré : ') + (entry.reason || uiText('未知', 'inconnu'))
        const mark = entry.ok
          ? { state: 'done', icon: 'decision', label: uiText('已唤醒', 'Réveil effectué') }
          : entry.reason === 'observe'
            ? { state: 'idle', icon: 'clock', label: uiText('仅观察', 'Observation seule') }
            : { state: 'warning', icon: 'alert', label: uiText('跳过', 'Ignoré') }
        const reason = entry.ok ? uiText('判定通过', 'Décision validée') : entry.reason === 'observe' ? uiText('仅观察（未唤醒）', 'Observation seule (sans réveil)') : uiText('原因：', 'Motif : ') + (entry.reason || uiText('未知', 'inconnu'))
        const numbers = (entry.numbers || []).map((n) => '#' + n).join(' ')
        return h('li', {
          key: watcher.repo + '#' + watcher.sessionId + entry.at + index,
          className: 'dt-row dt-link dt-ticket',
          'data-state': mark.state,
        },
          h('div', { className: 'dt-ticket-stage' },
            h('span', { className: 'dt-stage', 'data-state': mark.state },
              h(Icon, { name: mark.icon, size: 14 }), mark.label)),
          h('div', { className: 'dt-ticket-body' },
            // dt-event-head 仅为旧主题兼容保留；语义与布局均以 DecisionLine 的 dt-row-title 为准。
            h('div', { className: 'dt-row-title' },
              h('div', { className: 'dt-event-head' },
                h('strong', { className: 'dt-event-actor' }, watcher.repo))),
            h('div', { className: 'dt-row-quote dt-line' },
              label, ' · ', h('span', { className: 'dt-event-nums' }, numbers || uiText('无编号', 'Sans numéro'))),
            h('div', { className: 'dt-row-meta dt-line' },
              h('span', { className: 'dt-line-text' }, reason),
              h('time', { className: 'dt-event-time', dateTime: entry.at, title: entry.at }, ageText(entry.at)))))
      }

      // 迷你时间线：回答"为什么这一轮没叫醒我"。先全局合并排序，再兑现标题的最近 20 条。
      const runtimeEvents = watchers
        .flatMap((watcher) => (watcher.events || []).map((event, sourceIndex) => ({ watcher, event, sourceIndex })))
        .sort((a, b) => String(b.event.at || '').localeCompare(String(a.event.at || ''))
          // 同守同时间戳仍保持原先 slice().reverse() 的后进先出；跨守同刻交给稳定排序。
          || (a.watcher === b.watcher ? b.sourceIndex - a.sourceIndex : 0))
        .slice(0, 20)
      const timeline = h(Section, {
        key: 'timeline',
        title: uiText('运行时事件（最近 20 条）', 'Événements récents (20 derniers)'),
        // 和上面的「判定日志」区分开：那条记的是**每轮判定结果**，这条记的是**每次轮询做了什么**
        hint: uiText('每次轮询做了什么：唤醒、攒着、限流、回收。上面那条只记判定结果。', 'Retrouvez les réveils, les mises en attente, les limites atteintes et les nettoyages. Le journal précédent présente uniquement les décisions.'),
      },
        watchers.length === 0
          ? h(Hint, null, uiText('还没有守。添加一条之后，这里会记录每次唤醒、攒着、限流、回收。', 'Aucun suivi. Une fois le premier ajouté, les réveils, mises en attente, limitations et nettoyages apparaîtront ici.'))
          : runtimeEvents.length === 0
            ? h(Hint, null, uiText('还没有运行时事件；完成一次轮询后，这里会记录唤醒、攒着、限流、回收。', 'Aucun événement pour l’instant. Les résultats apparaîtront après une vérification.'))
            : h('ol', { className: 'dt-timeline' }, runtimeEvents.map(({ watcher, event, sourceIndex }) => h('li', {
              key: ['event', watcher.sessionId, watcher.repo,
                event.number ?? (Array.isArray(event.numbers) ? event.numbers.join(',') : ''),
                event.kind, event.at, sourceIndex].map((part) => String(part ?? '')).join('|'),
              className: 'dt-event',
            },
              h('div', { className: 'dt-event-head' },
                h(Tag, { tone: event.kind === 'wake' ? 'success' : event.kind === 'wake-failed' ? 'danger' : 'outline' },
                  uiText(event.kind, EVENT_LABEL_FR[event.kind] || event.kind) + (Number(event.count) > 1 ? ' ×' + event.count : '')),
                (Number(event.count) > 1 && event.since)
                  ? h('span', { className: 'dt-row-meta' }, uiText('持续 ', 'Durée : ') + durationText(event.since, event.at))
                  : null,
                h('span', { className: 'dt-row-meta' }, uiText('会话 ', 'Session ') + sessionTag(watcher.sessionId)),
                h('span', { className: 'dt-row-meta' }, ageText(event.at))),
              h('div', { className: 'dt-event-text' }, watcher.repo + ' · ' + event.text),
              h('div', { className: 'dt-event-foot' }, event.at)))))

      // 按仓库汇总：守多个仓库时先看哪个健康，再看明细（渐进披露）
      const repoSummary = watchers.length === 0 ? null : h(Section, { key: 'repo-summary', title: uiText('按仓库', 'Par dépôt'), hint: uiText('点仓库名只看它（再点取消）', 'Cliquez sur un dépôt pour le sélectionner, puis à nouveau pour désactiver le filtre.') },
        h('div', { className: 'dt-row-meta' },
          h(Pill, { active: problemsOnly, onClick: () => setProblemsOnly(!problemsOnly) }, uiText('只看有问题的', 'Avec incidents uniquement') + (problemCount > 0 ? ' (' + problemCount + ')' : '')),
          problemsOnly ? h(Pill, { onClick: () => setProblemsOnly(false) }, uiText('全部', 'Tous')) : null),
        body.sessionUsage
          ? h('div', { className: 'dt-row-meta' },
            // 和统计条同一套官方素材：数值强（dt-stat-value）+ 单位弱
            h(Stat, { value: body.sessionUsage.used + ' / ' + body.sessionUsage.cap, unit: uiText('本会话近一小时唤醒', 'réveils de cette session sur la dernière heure') }),
            body.sessionUsage.used >= body.sessionUsage.cap
              ? h('span', { className: 'dt-error-text' },
                uiText('已到上限：新条目会攒到下一小时', 'Limite atteinte : les nouveaux éléments attendront l’heure suivante') +
                (body.sessionUsage.suggest ? uiText('；建议把「这条会话每小时最多被唤醒」调到 ', ' ; limite horaire recommandée pour cette session : ') + body.sessionUsage.suggest : uiText('；可以把该上限调大', ' ; vous pouvez augmenter cette limite')))
              : null,
            body.sessionUsage.capped > 0
              ? h('span', { className: 'dt-error-text' }, body.sessionUsage.capped + uiText(' 条守正因上限暂停', body.sessionUsage.capped > 1 ? ' suivis suspendus par la limite horaire' : ' suivi suspendu par la limite horaire'))
              : null,
            (() => {
              // 过去几天累计（数据来自每条守的 daily，几十字节）
              const days = watchers.reduce((n, w) => n + (Number(w.daily && w.daily.days) || 0), 0)
              const total = watchers.reduce((n, w) => n + (Number(w.daily && w.daily.total) || 0), 0)
              if (total === 0) return null
              const span = Math.max(...watchers.map((w) => Number(w.daily && w.daily.days) || 0))
              return [
                h('span', { key: 'hist', className: 'dt-row-meta' }, uiText('过去 ', 'Sur ') + span + uiText(' 天：共 ', span > 1 ? ' jours : ' : ' jour : ') + total + uiText(' 次（日均 ', total > 1 ? ' réveils (moyenne par jour : ' : ' réveil (moyenne par jour : ') + (Math.round((total / Math.max(1, span)) * 10) / 10) + uiText('）', ')')),
                watchers.some((w) => w.busy)
                  ? h('span', { key: 'busy', className: 'dt-error-text' }, uiText('今天明显比平时忙 —— 上限可能不够用', 'L’activité du jour dépasse la normale. La limite risque d’être insuffisante.'))
                  : null,
              ]
            })())
          : null,
        visible.length === 0 && watchers.length > 0
          ? h(Hint, null, uiText('按仓库汇总也为空；请用上方「清除全部筛选」恢复。', 'Aucun dépôt à afficher. Utilisez « Effacer tous les filtres » pour les retrouver.'))
          : null,
        h('div', { className: 'dt-rows' }, ...summarizeByRepo(visible).map((group) => h('div', { key: 'repo-' + group.repo, className: 'dt-row' },
          h('div', { className: 'dt-row-main' },
            h('div', { className: 'dt-row-title' },
              h(StateDot, { state: group.errors > 0 ? 'error' : group.silentWakes >= 2 ? 'warning' : 'done' }),
              h('button', {
                className: 'dt-textlink dt-row-name',
                type: 'button',
                onClick: () => setSearch(search === group.repo ? '' : group.repo),
                title: uiText('点一下只看这个仓库（再点取消）', 'Cliquer pour filtrer sur ce dépôt ; cliquer à nouveau pour annuler'),
              }, group.repo),
              ...group.badges.map((badge) => h(Tag, { key: 'rb-' + badge.text, tone: badge.tone }, badge.text))),
            h('div', { className: 'dt-row-meta' },
              h('span', null, group.count + uiText(' 条守（启用 ', group.count > 1 ? ' suivis (actifs : ' : ' suivi (actif : ') + group.enabled + uiText('）', ')')),
              h('span', null, group.lastWake ? uiText('最近唤醒 ', 'Dernier réveil : ') + ageText(group.lastWake) : uiText('还没唤醒过', 'Aucun réveil')),
              group.silentWakes > 0 ? h('span', { className: 'dt-error-text' }, uiText('未回音 ', 'Sans réponse : ') + group.silentWakes + uiText(' 次', ' fois')) : null,
              group.errors > 0 ? h('span', { className: 'dt-error-text' }, group.errors + uiText(' 条报错', group.errors > 1 ? ' suivis en erreur' : ' suivi en erreur')) : null))))))

      const trigger = h(Section, { title: uiText('新增', 'Ajouter un suivi · ') + BRAND },
        h(WatcherForm, {
          mode: 'create', idPrefix: 'watcher-new', value: { ...CREATE_WATCHER_VALUES, ...form },
          snapshot: createSnapshotRef.current, defaults: DEFAULTS, disabled: !createSessionReady, sessionId: createSessionId,
          submitLabel: scope === 'global'
            ? (createSessionReady ? uiText('添加到所选会话', 'Ajouter à la session sélectionnée') : uiText('选择目标会话', 'Choisir la session cible'))
            : (sessionId ? uiText('添加到当前会话', 'Ajouter à la session actuelle') : uiText('先打开一个会话', 'Ouvrez d’abord une session')),
          targetControl: scope === 'global' ? (busy) => h(Field, { id: 'watcher-new-session', label: uiText('目标会话', 'Session cible') },
            h(React.Fragment, null,
              h('select', {
                id: 'watcher-new-session', className: 'dt-select', 'aria-label': uiText('目标会话', 'Session cible'),
                value: createSessionId,
                disabled: busy || !sessionCatalog || sessionCatalog.phase !== 'ready' || sessionCatalogIds.length === 0,
                onChange: (event) => setCreateField('createSessionId', event.target.value),
              },
                h('option', { value: '' }, uiText('选择目标会话', 'Choisir la session cible')),
                sessionCatalogIds.map((id) => {
                  const item = sessionCatalog.byId[id]
                  const title = item && (item.title || item.name)
                  return h('option', { key: id, value: id }, title ? String(title) + ' · ' + id : id)
                })),
              sessionCatalogMessage
                ? h('p', { className: sessionCatalog && sessionCatalog.phase === 'error' ? 'dt-error' : 'dt-hint', role: sessionCatalog && sessionCatalog.phase === 'error' ? 'alert' : undefined }, sessionCatalogMessage)
                : h('p', { className: 'dt-hint' }, uiText('只用于新建 watcher；不改变全局读取或批量动作范围。', 'Ce choix concerne uniquement les nouveaux suivis. Il ne modifie ni la lecture globale ni les actions groupées.')))) : null,
          onChange: setCreateField,
          onSave: addWatcher,
          onDiscard: () => {
            setForm({ ...createSnapshotRef.current })
            createTouchedRef.current = new Set()
            setNotice(null)
          },
        }))

      // 「仓库」行：先给条数，再看名字；超过 3 条截断成「… 等」。
      // 原先用 ", " 把三个 owner/name 粘成一行（实测 518px / 可用 541px），
      // 读者数不清有几条守，窄屏还会劈在 owner/name 中间；改用顿号后换行只发生在条目之间。
      const repoListText = (list) => list.length + uiText(' 条：', ' : ')
        + list.slice(0, 3).map((w) => w.repo).join(uiText('、', ', '))
        + (list.length > 3 ? uiText(' 等', '…') : '')

      // 项目层写到 <repo>/.superagent/gates.json：有隔离工作目录时它就是真实仓库路径；
      // 没有就交给服务端按默认目录来，面板把服务端回的路径原样显示出来。
      const gateRepo = (watchers.find((item) => typeof item.workdir === 'string' && item.workdir.trim()) || {}).workdir || ''

      // 页签名称的草稿状态：脏 = 「保存后文案会变」（空值 = 恢复默认，也算一种改动）。
      const tabNameDirty = normalizeTabName(tabNameDraft) !== tabNameLabel()
      const tabNameOverridden = tabNameOverride !== null
      const settingsSections = [
        h(Section, { key: 'source', title: uiText('来源', 'Sources') },
          h(KeyValues, { rows: [
            [uiText('仓库', 'Dépôts'), watchers.length === 0 ? uiText('未绑定', 'Aucun dépôt associé') : repoListText(watchers)],
            // 审核 T26 M1：`gh.ok` 是**三态**（true / false / null=「这次没探测，因为不需要」）。
            // 以前当二态用，null 落进 else —— 新客户（零守）和全 Gitee 客户都被要求去跑 gh auth login。
            ['gh CLI', !body.gh
              ? uiText('检测中…', 'Vérification en cours…')
              : body.gh.ok === null || body.gh.ok === undefined
                ? uiText('不需要（没有 GitHub 主理鱼）', 'Inutile ici : aucun dépôt GitHub suivi') + (body.gh.skipped ? ' · ' + String(body.gh.skipped) : '')
                : body.gh.ok
                  ? uiText('可用 · ', 'Disponible · ') + (body.gh.version || '')
                  : uiText('不可用 —— 先跑 gh auth login（或装 gh CLI）；也可以去「凭证」填 token · ', 'Indisponible. Exécutez gh auth login (ou installez gh CLI). Vous pouvez aussi saisir un jeton dans « Identifiants ». ') + String(body.gh.error || '').slice(0, 80)],
            // #36 : ligne GitLab — même tri-état que gh CLI (sonde GET /user, cache 5 min).
            // Les deux forges ont leur propre sonde ; une session sans watcher GitLab
            // n'est pas promptée à configurer un jeton GitLab.
            ['GitLab', !body.gitlab
              ? uiText('检测中…', 'Vérification en cours…')
              : body.gitlab.ok === null || body.gitlab.ok === undefined
                ? uiText('不需要（没有 GitLab 主理鱼）', 'Inutile ici : aucune veille GitLab suivie') + (body.gitlab.skipped ? ' · ' + String(body.gitlab.skipped) : '')
                : body.gitlab.ok
                  ? uiText('可用 · ', 'Disponible · ') + (body.gitlab.login ? '@' + String(body.gitlab.login) : '')
                  : uiText('不可用 —— 去「凭证」填 GitLab 令牌（glpat-…）· ', 'Indisponible. Saisissez un jeton GitLab (glpat-…) dans « Identifiants ». ') + String(body.gitlab.error || '').slice(0, 80)],
            // 标签要能和左栏「凭证」分区区分开；值要写出「面板 token / gh 登录态」二选一。
            [uiText('GitHub 凭证', 'Identifiants GitHub'), credentials.token === 'none' ? uiText('回退到已登录的 gh CLI', 'À défaut de jeton, le plugin utilise le compte déjà connecté via gh CLI') : uiText('用面板 token（不再需要 gh login）', 'Jeton du panneau (gh login n’est plus nécessaire)')],
            [uiText('权限范围', 'Autorisations du jeton'), (() => {
              const info = body.tokenScopes
              // issue 159 : sonde ignorée (aucun dépôt GitHub suivi dans ce périmètre) —
              // état « sans objet » explicite, distinct de « vérification en cours »
              // (sonde réellement en cours), du résultat et de l'échec.
              if (info && info.ok === null) return uiText('无需探测：没有跟踪任何 GitHub 仓库', 'Sans objet : aucun dépôt GitHub suivi')
              if (!info) return uiText('正在探测…', 'Vérification en cours…')
              if (!info.ok) return uiText('探测失败：', 'Échec de la vérification : ') + String(info.error || '').slice(0, 60)
              if (!info.scopes.length) return uiText('细粒度 token（无 OAuth scope）', 'Jeton à permissions ciblées (sans portée OAuth)')
              return info.scopes.join(', ')
            })()],
            (body.tokenScopes && body.tokenScopes.broad && body.tokenScopes.broad.length > 0)
              ? [uiText('提示', 'Conseil'), uiText('这个 token 带 ', 'Autorisations de ce jeton : ') + body.tokenScopes.broad.join(', ') + uiText(' —— 我们的功能只需要「读 issue/PR + 写评论和标签」，建议换细粒度 token 只授 Issues 读写', '. Le plugin a seulement besoin de lire les tickets et les pull requests, de publier des commentaires et de gérer les étiquettes. Préférez un jeton à permissions ciblées avec la seule autorisation « Issues » en lecture et en écriture.')]
              : null,
            // 只有一个隔离根时「合计」恒等于前面那个数 —— 同一个数字写两遍；只有多根时才补合计。
            [uiText('隔离占用', 'Dossiers d’isolation'), (() => {
              const roots = (body.isolation && body.isolation.roots) || []
              if (roots.length === 0) return uiText('没有开隔离执行', 'L’exécution isolée n’est pas activée')
              const each = roots.map((r) => r.count + uiText(' 个隔离根 · ', ' sur disque · ') + bytesText(r.bytes)).join(uiText('；', ' ; '))
              return roots.length > 1 ? each + uiText('（合计 ', ' (total : ') + bytesText(body.isolation.totalBytes) + uiText('）', ')') : each
            })()],
          ] }),
          // 页签名称：只改会话头第二个 row（对话 / 轨迹 / …）上的这一个页签，
          // 不动面板标题、唤醒抬头、插件包名和 ack 标签。
          field(uiText('页签名称', 'Nom de l’onglet'),
            h(Input, {
              value: tabNameDraft,
              'aria-label': uiText('页签名称', 'Nom de l’onglet'),
              placeholder: BRAND,
              onChange: (e) => setTabNameDraft(clampTabNameDraft(e.target.value)),
            }),
            uiText('只改这个页签：会话标题、插件包名和 ack 标签都不动', 'Seul cet onglet est renommé. Le titre de la session, le nom du paquet et l’étiquette ack restent inchangés.')),
          h(Hint, null, uiText('默认跟随品牌名「', 'Par défaut, l’onglet porte le nom de la marque : « ') + BRAND + uiText('」；留空 = 恢复默认。最多 ', ' ». Laissez le champ vide pour rétablir ce nom. Limite : ') + TAB_NAME_MAX
            + uiText(' 个字符。存在这台机器的浏览器本地（同一浏览器的所有会话共用），不同步到服务端或其他设备。', ' caractères. Ce nom est enregistré dans ce navigateur et partagé entre toutes ses sessions. Il n’est synchronisé ni avec le serveur ni avec d’autres appareils.')),
          h('div', { className: 'dt-actions' },
            h(Btn, { variant: 'primary', size: 'sm', onClick: saveTabNameDraft, disabled: !tabNameDirty }, uiText('保存名称', 'Enregistrer le nom')),
            h(Btn, { variant: 'ghost', size: 'sm', onClick: resetTabNameDraft, disabled: !tabNameOverridden }, uiText('恢复默认', 'Rétablir le nom par défaut'))),
        ),
        // Issue 148 : identifiant du titre — openSettings('creds') y transfère le focus.
        h(Section, { key: 'creds', id: 'sa-settings-title-creds', title: uiText('凭证', 'Identifiants') },
          h(KeyValues, { rows: [['GitHub token', credentials.token === 'none' ? uiText('未配置（回退到已登录的 gh CLI）', 'Non configuré (le plugin utilise le compte déjà connecté via gh CLI)') : uiText('已配置', 'En place')], [uiText('SSH 私钥', 'Clé privée SSH'), credentials.sshKeyPath === 'none' ? uiText('未配置（当前版本不使用）', 'Non configurée (cette version ne l’utilise pas)') : uiText('已配置', 'En place')],
            [uiText('gh 账号', 'Compte gh'), credentials.ghConfigDir === 'configured' ? uiText('已绑定独立配置目录（评论挂智能体账号）', 'Dossier de configuration dédié associé (commentaires publiés au nom de l’agent)') : uiText('宿主当前登录的账号', 'Compte actuellement connecté sur l’hôte')],
            [uiText('Gitee 令牌', 'Jeton Gitee'), credentials.giteeToken === 'configured' ? uiText('已配置', 'En place') : uiText('未配置（公开仓库也能读，私有仓库需要）', 'Non configuré (facultatif pour lire les dépôts publics, nécessaire pour les dépôts privés)')],
            [uiText('GitLab 令牌', 'Jeton GitLab'), credentials.gitlabToken === 'configured' ? uiText('已配置', 'En place') : uiText('未配置（私有仓库需要）', 'Non configuré (nécessaire pour les dépôts privés)')]] }),
          field('Token', h(Input, { type: 'password', value: token, placeholder: uiText('ghp_… / github_pat_…（留空不改）', 'ghp_… / github_pat_… (laisser vide pour ne rien modifier)'), onChange: (e) => { credentialsDraftVersionRef.current += 1; setToken(e.target.value) } })),
          field(uiText('Gitee 令牌', 'Jeton Gitee'), h(Input, { type: 'password', value: giteeToken, placeholder: uiText('私人令牌（留空不改）；只盯 GitHub 可以不管', 'Jeton personnel (laisser vide pour ne rien modifier). Inutile si vous suivez uniquement GitHub.') , onChange: (e) => { credentialsDraftVersionRef.current += 1; setGiteeToken(e.target.value) } })),
          // #29 : le serveur sait déjà recevoir gitlabToken (/credentials) — le champ
          // manquait côté panneau : watch_doctor demandait le PAT GitLab sans donner moyen de le saisir.
          field(uiText('GitLab 令牌', 'Jeton GitLab'), h(Input, { type: 'password', value: gitlabToken, placeholder: uiText('私人令牌 glpat-…（留空不改）', 'Jeton personnel glpat-… (laisser vide pour ne rien modifier)') , onChange: (e) => { credentialsDraftVersionRef.current += 1; setGitlabToken(e.target.value) } })),
          field(uiText('gh 账号目录', 'Dossier du compte gh'), h(Input, { value: ghDir, placeholder: uiText('绝对路径（留空 = 用宿主账号）', 'Chemin absolu (laisser vide pour conserver le compte actuel ; par défaut, celui de l’hôte)'), onChange: (e) => { credentialsDraftVersionRef.current += 1; setGhDir(e.target.value) } })),
          // 解绑要**显式**：以前只改 token 时会顺带把已绑定的目录清掉，客户不知道评论为什么换回了宿主账号。
          credentials.ghConfigDir === 'configured'
            ? h('div', { className: 'dt-actions' }, h(Btn, { variant: 'ghost', size: 'sm', onClick: clearGhDir }, uiText('解绑 gh 账号目录', 'Dissocier le dossier du compte gh')))
            : null,
          h('div', { className: 'dt-actions' }, h(Btn, { variant: 'primary', onClick: saveCredentials, disabled: !credentialsDirty }, uiText('保存凭证', 'Enregistrer les identifiants'))),
          h(Hint, null, uiText('不填也能用：插件直接复用已登录的 gh CLI。填了 gh 账号目录，插件就用那个目录里的账号发言（git push 仍用会话自己的身份，唤醒消息里会提醒会话）。', 'Ces champs sont facultatifs : le plugin peut utiliser le compte déjà connecté via gh CLI. Si vous indiquez un dossier de configuration gh, le plugin publie ses commentaires au nom du compte associé à ce dossier. La commande git push continue d’utiliser l’identité de la session ; un rappel figure dans le message de réveil.'))),
        h(GateSettings, { key: 'gate', repo: gateRepo, notify }),
        h(Section, { key: 'update', title: uiText('版本与更新', 'Version et mises à jour') },
          h(KeyValues, { rows: [
            [uiText('当前版本', 'Version actuelle'), (update && update.current) || CLIENT_VERSION],
            [uiText('npm 最新', 'Dernière version sur npm'), !update ? uiText('检测中…', 'Vérification en cours…') : update.error
              ? h('span', { className: 'dt-error', role: 'alert', 'aria-atomic': 'true' }, uiText('检测失败 · ', 'Échec de la vérification · ') + update.error)
              : (update.latest || uiText('未知', 'Inconnue'))],
            [uiText('状态', 'État'), updateResult && updateResult.resultUnknown
              ? UPDATE_UNKNOWN_HINT()
              : updateAwaitingReload
                ? uiText('已安装，等待重载', 'Mise à jour installée, en attente du rechargement')
                : updateResult
                  ? (updateResult.needsReload ? uiText('安装完成，需要重载才生效', 'Installation terminée. Rechargez l’application hôte pour activer la mise à jour.') : uiText('安装完成', 'Installation terminée'))
                  : !update ? '…' : update.error ? uiText('检查失败', 'Échec de la vérification') : update.hasUpdate ? uiText('有新版本，可以升级', 'Nouvelle version disponible') : uiText('已是最新', 'Déjà à jour')],
            updateResult ? [uiText('安装副本（installedVersion）', 'Version installée (installedVersion)'), updateResult.resultUnknown ? uiText('未知 · 请重新检查', 'Impossible à déterminer · Relancez la vérification') : updateResult.installedVersion] : null,
            updateResult ? [uiText('运行版本（runningVersion）', 'Version en cours d’exécution (runningVersion)'), updateResult.resultUnknown ? uiText('未知 · 请重新检查', 'Impossible à déterminer · Relancez la vérification') : updateResult.runningVersion] : null,
            updateResult ? [uiText('重载要求（needsReload）', 'Rechargement requis (needsReload)'), updateResult.resultUnknown ? uiText('未知 · 请重新检查', 'Impossible à déterminer · Relancez la vérification') : updateResult.needsReload ? uiText('true · 需要重载才生效', 'true · Rechargez l’application hôte pour activer la mise à jour') : uiText('false · 当前无需重载', 'false · Aucun rechargement nécessaire pour le moment')] : null,
          ] }),
          update && update.hasUpdate
            ? h('div', null,
                h('code', { className: 'dt-code' }, update.command),
                h('div', { className: 'dt-actions' },
                  !updateAwaitingReload ? h(ConfirmButton, {
                    label: uiText('安装更新', 'Installer la mise à jour'),
                    confirmLabel: uiText('确认安装', 'Confirmer l’installation'),
                    title: uiText('安装更新', 'Installer la mise à jour'),
                    message: uiText('将安装 ', 'La version ') + update.latest + uiText('（当前 ', ' sera installée (version actuelle : ') + (update.current || CLIENT_VERSION) + uiText('）。这会修改安装副本；安装完成后需要重载宿主才生效，不会自动重启。', '). Cette opération modifie la copie installée. L’application hôte ne redémarrera pas automatiquement : vous devrez la recharger pour activer la mise à jour.'),
                    variant: 'primary',
                    size: 'sm',
                    ButtonComponent: UpdateButton,
                    danger: false,
                    preventDismissOnBusy: true,
                    onConfirm: installUpdate,
                  }) : null,
                  h(Btn, {
                    size: 'sm',
                    // 审核 T24 W2：以前点了零反馈，writeText 的 rejection 也没人接 —— 客户不知道复制没成。
                    // 对照旁边「复制诊断信息」：await + notify 才是正例。
                    onClick: () => copyText(update.command, uiText('升级命令已复制', 'Commande de mise à jour copiée')),
                  }, uiText('复制命令', 'Copier la commande'))))
            : null,
          h('div', { className: 'dt-actions' },
            h(Btn, { size: 'sm', variant: 'ghost', onClick: () => checkUpdate(true), disabled: checking }, checking ? uiText('检查中…', 'Vérification en cours…') : uiText('重新检查', 'Relancer la vérification'))),
          h(Hint, null, uiText('安装会修改当前安装副本，不会自动重启；安装成功后需要重载宿主才生效。复制命令保留作手动回退。', 'La mise à jour modifie la copie installée sans redémarrage automatique. Une fois l’installation réussie, rechargez l’application hôte pour activer la mise à jour. Vous pouvez aussi copier la commande pour effectuer la mise à jour manuellement.')),
          h(Hint, null, uiText('反馈问题时把下面这份诊断贴给对方：里面有版本、挂载状态和每条守的最近错误（凭证已脱敏）。', 'Si vous signalez un problème, joignez le diagnostic ci-dessous. Il indique la version, l’état de chargement du plugin et la dernière erreur de chaque suivi. Les identifiants y sont masqués.')),
          h('div', { className: 'dt-actions' },
            h(Btn, {
              size: 'sm',
              variant: 'outline',
              onClick: async () => {
                try {
                  const payload = await call('/diagnose')
                  const text = String((payload && payload.text) || '')
                  await copyText(text, uiText('诊断信息已复制（', 'Diagnostic copié (nombre de lignes : ') + text.split(String.fromCharCode(10)).length + uiText(' 行）', ')'))
                } catch (error) {
                  notify(uiText('生成诊断失败：', 'Impossible de produire le diagnostic : ') + String((error && error.message) || error), 'error')
                }
              },
            }, uiText('复制诊断信息', 'Copier le diagnostic')))),
        h(Section, { key: 'diagnose', title: uiText('分诊信号与取舍', 'Critères de tri') },
          h(Hint, null, uiText('一次只处理上限条数之内，这些信号的加权决定先后。事实默认展示，判断默认关闭。', 'Chaque passage traite un nombre limité d’éléments. Le poids de ces critères détermine quels éléments passent en premier. Par défaut, les faits sont affichés et les appréciations sont désactivées.')),
          // 这张表要「竖着看是两列」：左列名字 + 两个标签成组，右列 `+N 分` 定宽贴右（数字等宽）。
          // 只挂局部类 dt-signal-*，全局 `.dt-row-title` 一行不动 —— 别的列表还在用它。
          h('div', { className: 'dt-rows' }, (body.triageSignals || []).map((sig) => h('div', { key: sig.key, className: 'dt-row' },
            h('div', { className: 'dt-row-main' },
              h('div', { className: 'dt-row-title dt-signal-title' },
                h('div', { className: 'dt-signal-lead' },
                  h('span', { className: 'dt-row-name' }, sig.label),
                  h(Tag, { tone: sig.kind === 'fact' ? 'success' : 'warning' }, sig.kind === 'fact' ? uiText('事实', 'Fait') : uiText('判断', 'Appréciation')),
                  h(Tag, { tone: sig.default ? 'outline' : 'quiet' }, sig.default ? uiText('默认开', 'Par défaut : oui') : uiText('默认关', 'Par défaut : non'))),
                h('span', { className: 'dt-row-meta dt-signal-meta' }, '+' + sig.weight + uiText(' 分', ' au score'))),
              h('div', { className: 'dt-hint' }, sig.why)))))),

        h(Section, { key: 'goal', title: uiText('会话 goal', 'Objectif de la session') },
          h('textarea', {
            className: 'dt-textarea', rows: 3, value: goalDraft,
            'aria-label': uiText('会话 goal', 'Objectif de la session'), disabled: !sessionId,
            placeholder: uiText('这个会话要达成什么（会写进 /goal）', 'Objectif à atteindre dans cette session (enregistré dans /goal)'),
            onChange: (e) => { goalDraftVersionRef.current += 1; setGoalTouched(true); setGoalDraft(e.target.value) },
          }),
          !sessionId ? h(Hint, null, uiText('没有会话上下文，无法编辑或保存 goal；请先在会话里打开本面板。', 'Aucune session associée : impossible de modifier ou d’enregistrer l’objectif. Ouvrez d’abord ce panneau depuis une session.')) : null,
          h('div', { className: 'dt-actions' }, h(Btn, { variant: 'primary', onClick: saveGoal, disabled: !sessionId }, uiText('保存 goal', 'Enregistrer l’objectif')))),
        // 术语表从工具栏挪到这里（2.0.59）：它是**查一次就走**的东西，
        // 常驻工具栏只会挤掉日常操作。工具栏现在留搜索、刷新、暂停/恢复。
        h(Section, { key: 'glossary', title: BRAND + uiText('术语表', ' · Glossaire'), hint: uiText('面板里出现的说法，按你关心的顺序排', 'Termes utilisés dans le panneau') },
          h(KeyValues, { rows: glossaryRows() })),
      ]


      // 官方设置页是「左栏导航 + 右侧内容」的网格（dt-settings / dt-settings-nav / dt-settings-body）。
      // 我们之前是单列堆叠，四个分区一起铺开，深链路里翻起来很累。
      const SETTINGS_SECTIONS = [
        { key: 'source', title: uiText('来源', 'Sources') },
        { key: 'creds', title: uiText('凭证', 'Identifiants') },
        { key: 'gate', title: uiText('门禁', 'Règles de validation') },
        { key: 'update', title: uiText('版本与更新', 'Version et mises à jour') },
        { key: 'diagnose', title: uiText('分诊信号', 'Critères de tri') },   // 与卡片标题「分诊信号与取舍」同名：导航与标题不同名会让人以为是两块东西
        { key: 'goal', title: uiText('会话 goal', 'Objectif de la session') },
        // 术语表不是配置项，但它是**查一次就走**的东西 —— 常驻工具栏会挤掉日常操作（2.0.59）。
        { key: 'glossary', title: uiText('术语表', ' · Glossaire') },
      ]
      // 审核（客户实拍）：**React 会把 `key` 从 props 里剥掉** —— `node.props.key` 在真机上是
      // undefined，于是 find 永远落空、回退到第一个分区。表现就是：点左栏导航高亮会动，
      // 右边内容永远是「来源」。按**顺序**取（settingsSections 与 SETTINGS_SECTIONS 同序）。
      const settingsIndex = Math.max(0, SETTINGS_SECTIONS.findIndex((item) => item.key === settingsSection))
      const settingsBody = settingsSections[settingsIndex] || settingsSections.find(Boolean) || null
      const settings = h('div', { className: 'dt-settings' },
        h('nav', { className: 'dt-settings-nav', 'aria-label': uiText('设置分区', 'Rubriques des réglages') },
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
          const text = uiText('安装更新失败：缺少目标版本，请先重新检查', 'Impossible d’installer la mise à jour : aucune version cible. Relancez d’abord la vérification.')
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
          if (!result || result.ok === false) throw new Error((result && result.error) || uiText('服务端没有返回安装结果', 'Le serveur n’a pas renvoyé le résultat de l’installation'))
          const receipt = {
            installedVersion: String(result.installedVersion || uiText('未知', 'Inconnu')),
            runningVersion: String(result.runningVersion || uiText('未知', 'Inconnu')),
            needsReload: result.needsReload === true,
          }
          setUpdateResult(receipt)
          notify(uiText('安装完成：installedVersion ', 'Installation terminée. Version installée (installedVersion) : ') + receipt.installedVersion
            + uiText('，runningVersion ', ' ; runningVersion ') + receipt.runningVersion
            + (receipt.needsReload ? uiText('，需要重载才生效', '. Rechargez l’application hôte pour activer la mise à jour.') : ''), 'success')
          // 安装只改副本；重新检查由 GET 完成，不触发重启，也不推断 runningVersion 已变化。
          await checkUpdate(true, true)
          return true
        } catch (error) {
          const detail = String((error && error.message) || error)
          const resultUnknown = Boolean(error && error.updateResultUnknown)
          if (resultUnknown) {
            setUpdateResult({
              installedVersion: uiText('未知', 'Inconnu'),
              runningVersion: uiText('未知', 'Inconnu'),
              needsReload: null,
              resultUnknown: true,
            })
          }
          const text = resultUnknown
            ? uiText('安装更新', 'Installation de la mise à jour — ') + UPDATE_UNKNOWN_HINT() + uiText('：', ' : ') + detail
            : uiText('安装更新失败：', 'Échec de l’installation de la mise à jour : ') + detail
          setNotice({ ok: false, text })
          notify(text, 'error')
          return false
        }
      }

      useEffect(() => {
        // 初始检查与手动「重新检查」共用一条错误路径：失败要显示「检查失败」，不能吞掉后永远检测中。
        checkUpdate(false)
      }, [])


      /**
       * 面板自己遇到的错误也要说人话。
       *
       * 服务端那边的 gh 错误已经由 classifyGhError 归类（并附了 hint）；
       * 但**面板拉自己接口失败**（宿主正在重启、端口变了、fetch 被拒）不会经过那套，
       * 以前界面上就是一行 "Failed to fetch" —— 客户看不懂，也不知道要做什么。
       */
      function humanizeError(text) {
        const raw = String(text == null ? '' : text)
        if (!raw) return ''
        if (/Failed to fetch|NetworkError|Load failed/i.test(raw)) {
          return uiText('连不上宿主：DSH 可能正在重启，或插件刚被重载。稍等几秒会自动重试；一直这样就去「设置 → 诊断」复制信息。', 'Connexion à DSH impossible. L’application ou le plugin est peut-être en cours de redémarrage. Un nouvel essai aura lieu automatiquement. Si le problème persiste, copiez le diagnostic dans Réglages → Version et mises à jour.')
        }
        if (/HTTP 401|HTTP 403/i.test(raw)) return uiText('宿主拒绝了请求（401/403）：面板接口可能需要重新挂载，重启宿主即可。', 'Requête refusée (401/403). L’interface du plugin doit peut-être être reconnectée : redémarrez DSH.')
        if (/HTTP 5\d\d/.test(raw)) return uiText('宿主内部报错（5xx）：先把「设置 → 诊断」里的信息复制出来，再重启宿主试试。', 'Erreur interne de DSH (5xx). Copiez le diagnostic dans Réglages → Version et mises à jour, puis redémarrez DSH.')
        if (/HTTP 404/.test(raw)) return uiText('接口不存在（404）：多半还在跑旧版本代码，重启宿主。', 'Interface introuvable (404). Une ancienne version est probablement encore en cours d’exécution. Redémarrez DSH.')
        if (/timeout|timed out|ETIMEDOUT/i.test(raw)) return uiText('请求超时：宿主可能正忙（比如同时在建隔离 worktree），稍后自动重试。', 'Délai dépassé. DSH est peut-être occupé. Une nouvelle tentative aura lieu automatiquement.')
        return raw
      }

      /** 建议追加到仓库 AGENTS.md 的处理规则（只给文本，绝不代写文件）。 */
      const AGENTS_SNIPPET = [
        uiText('## 主理鱼（dsh-session-superagent）处理规则', '## Règles de traitement de SuperAgent'),
        '',
        uiText('- 收到「【主理鱼】<owner/name> 有 N 条新动态」时，先读完整条目再决定做不做。', '- À la réception d’un réveil pour un dépôt, lire l’élément complet avant de décider de la suite.'),
        uiText('- 做：按【完成标准】三件事写清（改了什么 / 怎么验证 / 回写到哪），改完推分支开 PR。', '- Pour une intervention, préciser ce qui a changé, les vérifications effectuées et où la réponse a été publiée. Pousser la branche et ouvrir une PR.'),
        uiText('- 不做：也要说明理由（例如"已有 PR 在做"），然后照样 ack。', '- Si aucune intervention n’est nécessaire, en donner la raison (par exemple, une PR est déjà ouverte) puis accuser réception.'),
        uiText('- **无论做还是不做，最后都要 watch_ack 打标签**，否则下一轮会被再次唤醒。', '- Dans les deux cas, appeler watch_ack pour que le même événement ne déclenche pas un nouveau réveil.'),
      ].join(String.fromCharCode(10))

      /** 按仓库汇总（与服务端 watch.js:summarizeByRepo 同语义）。 */
      function summarizeByRepo(list) {
        const groups = new Map()
        for (const watcher of Array.isArray(list) ? list : []) {
          if (!watcher || !watcher.repo) continue
          const repo = String(watcher.repo)
          const group = groups.get(repo) || { repo, count: 0, lastWake: null, silentWakes: 0, errors: 0, enabled: 0, badges: [] }
          group.count += 1
          if (watcher.enabled !== false) group.enabled += 1
          if (watcher.lastWake && (!group.lastWake || String(watcher.lastWake) > String(group.lastWake))) group.lastWake = watcher.lastWake
          group.silentWakes = Math.max(group.silentWakes, Number(watcher.silentWakes) || 0)
          if (watcher.lastError || (watcher.poll && POLL_STALE_TEXT()[watcher.poll])) group.errors += 1
          for (const badge of repoBadges(watcher.repoAccess) || []) {
            if (!group.badges.some((b) => b.text === badge.text)) group.badges.push(badge)
          }
          groups.set(repo, group)
        }
        const weight = (g) => (g.errors > 0 ? 0 : g.silentWakes >= 2 ? 1 : 2)
        return [...groups.values()].sort((a, b) => (weight(a) - weight(b)) || a.repo.localeCompare(b.repo))
      }

      /** 持续时长（与服务端 watch.js:durationText 同语义）。 */
      function durationText(sinceIso, untilIso) {
        const from = Date.parse(String(sinceIso || ''))
        const to = Date.parse(String(untilIso || ''))
        if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return ''
        const minutes = Math.floor((to - from) / 60000)
        if (minutes < 1) return uiText('不到 1 分钟', 'moins de 1 min')
        if (minutes < 60) return minutes + uiText(' 分钟', ' min')
        const hours = Math.floor(minutes / 60)
        const rest = minutes % 60
        return rest > 0 ? hours + uiText(' 小时 ', ' h ') + rest + uiText(' 分', ' min') : hours + uiText(' 小时', ' h')
      }

      /** 只读仓库的提示（与服务端 gh-format.js:accessNote 同语义；面板要独立一份）。 */
      function accessNoteForPanel(access, repo) {
        if (!access || typeof access !== 'object') return ''
        if (access.push === true) return ''
        if (access.push !== false) return ''
        return uiText('你对 ', 'Accès à ') + String(access.repo || repo || uiText('这个仓库', 'ce dépôt')) + uiText(' 只有读权限：能看、能被叫醒，但没法回写评论或打标签 —— ', ' en lecture seule : vous pouvez consulter le dépôt et recevoir les réveils, mais pas publier de commentaires ni d’étiquettes. ') +
          uiText('要么换有写权限的 token，要么把结论写在本地/PR 描述里。', 'Utilisez un jeton avec accès en écriture ou consignez le résultat localement ou dans la description de la PR.')
      }

      /** 仓库能力徽章（与服务端 watch.js:repoBadges 同语义）。 */
      function repoBadges(access) {
        if (!access || typeof access !== 'object') return []
        const badges = []
        if (access.archived === true) badges.push({ text: uiText('已归档', 'Archivé'), tone: 'warning' })
        if (access.disabled === true) badges.push({ text: uiText('已禁用', 'Désactivé'), tone: 'danger' })
        if (access.hasIssues === false) badges.push({ text: uiText('无 Issues', 'Tickets désactivés'), tone: 'warning' })
        if (access.fork === true && access.parent && access.hasIssues !== true) badges.push({ text: uiText('fork · 上游 ', 'Fork · dépôt amont : ') + String(access.parent), tone: 'outline' })
        if (access.push === false) badges.push({ text: uiText('只读', 'Lecture seule'), tone: 'warning' })
        if (access.private === true) badges.push({ text: uiText('私有', 'Privé'), tone: 'outline' })
        return badges
      }

      /** 仓库结构提示（与服务端 watch.js:repoStructureNote 同语义；客户端要独立一份，不能跨包 import）。 */
      function repoStructureNote(access) {
        if (!access || typeof access !== 'object') return ''
        const repo = String(access.repo || uiText('这个仓库', 'Ce dépôt'))
        // 顺序与服务端 gh-format.js:repoStructureNote 保持一致：归档/禁用优先
        if (access.archived === true) return repo + uiText(' 已归档：GitHub 上归档仓库是只读的，评论和打标签都会失败 —— 守它只能看、不能回写。', ' est archivé et en lecture seule sur GitHub : consultation possible, mais pas de commentaires ni d’étiquettes.')
        if (access.disabled === true) return repo + uiText(' 已被禁用：这个仓库当前不可用，主理鱼不会拿到任何条目。', ' est désactivé : aucun élément ne pourra être récupéré.')
        if (access.hasIssues === false) return repo + uiText(' 关闭了 Issues —— 主理鱼只认 issue / PR，这里不会有任何条目可接。', ' n’accepte pas les tickets. SuperAgent ne prend en charge que les tickets et PR ; aucun élément n’est disponible ici.')
        if (access.fork === true && access.parent && access.hasIssues !== true) {
          return repo + uiText(' 是 ', ' est un fork de ') + String(access.parent) + uiText(' 的 fork。fork 默认不带 Issues，issue 大多落在上游 —— 确认你要守的是哪一个。', '. Les tickets sont généralement ouverts sur le dépôt amont ; vérifiez lequel vous souhaitez suivre.')
        }
        return ''
      }

      /** 人话字节数：客户看的是"3.2 MB"，不是 3355443。 */
      function bytesText(n) {
        const value = Number(n) || 0
        if (value < 1024) return value + ' B'
        if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB'
        if (value < 1024 * 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB'
        return (value / 1024 / 1024 / 1024).toFixed(2) + ' GB'
      }

      // 设置页的旧调用面保留，但 DOM 也统一走共享 Field，避免再生成嵌套 label。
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

      if (missingSession) {
        return h('div', { className: 'dt-page' }, h('div', { className: 'dt-column' },
          h('div', { className: 'dt-card dt-error-card' },
            h('div', { className: 'dt-card-head' }, h('span', { className: 'dt-card-title' }, uiText('无法打开会话工作台', 'Impossible d’ouvrir le panneau de la session'))),
            h('p', { className: 'dt-error', role: 'alert' }, uiText('右栏 slot 没有提供当前 sessionId；未读取全局数据，也未发出任何会话写操作。', 'DSH n’a pas fourni l’identifiant de la session. Aucune donnée globale n’a été lue et aucune modification n’a été envoyée.')),
            h(Hint, null, uiText('请从已打开会话的头部入口或 Dock 进入；宿主必须提供真实 sessionId。', 'Ouvrez le panneau depuis l’en-tête d’une session ou depuis le Dock.')))))
      }

      // scope 标在根节点上：会话右栏是「当前项目的轻量视图」，完整中枢在左侧全局页。
      return h('div', { className: 'dt-page', 'data-scope': scope },
        h('div', { className: 'dt-page-head' },
          h('div', null,
            h('h1', { className: 'dt-page-title' }, BRAND),
            scope === 'session' && hostLayout && typeof hostLayout.selectPanel === 'function'
              ? h(Btn, { size: 'sm', variant: 'ghost', 'aria-label': uiText('在左侧打开完整面板', 'Ouvrir le panneau complet à gauche'),
                  onClick: () => { try { hostLayout.selectPanel(GLOBAL_PANEL_ID) } catch {} } }, uiText('完整面板', 'Panneau complet'))
              : null,
            h('span', { className: 'dt-hint' },
              scope === 'global'
                ? uiText('全局中枢 · 全部项目会话的 watcher、Ticket、执行、Outbox 与健康', 'Vue globale : suivis, tickets, exécutions, boîte d’envoi et état de toutes les sessions du projet')
                : (body.sessionTitle ? uiText('会话：', 'Session : ') + body.sessionTitle + ' · ' : '')
                  + (sessionId ? uiText('盯办 + 主动办：仓库有动静就叫醒本会话', 'Le suivi peut réveiller cette session en cas d’activité sur le dépôt.') : uiText('（在会话里打开本面板，才能把仓库绑到会话上）', 'Ouvrez ce panneau depuis une session pour lui associer un dépôt.')))),
          h('div', { className: 'dt-toolbar', style: scope === 'session' ? { display: 'none' } : undefined },
            h(Input, { value: search, placeholder: uiText('搜索仓库 / 编号 / 标题', 'Rechercher'), onChange: (e) => setSearch(e.target.value), 'aria-label': uiText('搜索', 'Rechercher par dépôt, numéro ou titre') }),
            // L’entrée du glossaire a été déplacée vers « Réglages → Glossaire » (2.0.59) : ce n’est pas une action quotidienne ; la garder en barre d’outils permanente ne ferait que compresser l’espace.
            h(Btn, { size: 'sm', icon: h(Icon, { name: 'refresh' }), onClick: () => load() }, uiText('刷新', 'Actualiser')))),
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
            { value: 'overview', label: uiText('总览', 'Vue d’ensemble'), id: 'sa-main-tab-overview', panelId: 'sa-main-panel-overview' },
            { value: 'judge', label: uiText('判定', 'Décisions'), id: 'sa-main-tab-judge', panelId: 'sa-main-panel-judge' },
            { value: 'trigger', label: uiText('触发', 'Déclencheurs'), id: 'sa-main-tab-trigger', panelId: 'sa-main-panel-trigger' },
            { value: 'settings', label: uiText('设置', 'Réglages'), id: 'sa-main-tab-settings', panelId: 'sa-main-panel-settings' },
            ...(modular ? [{ value: 'modular', label: modularCopy(modular.locale || panelLocale).tab, id: 'sa-main-tab-modular', panelId: 'sa-main-panel-modular' }] : []),
          ],
          value: tab, onChange: setTab, label: uiText('主理鱼分区', 'Rubriques de SuperAgent'),
        }),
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
          ? h('div', { id: 'sa-session-sections', className: 'dt-session-nav', role: 'group', 'aria-label': uiText('会话视图', 'Vues de la session') },
            SESSION_SECTIONS().map(([value, label]) => h(Pill, {
              key: value, active: tab === value, 'aria-label': label, 'aria-pressed': tab === value,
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
            h('p', null, uiText('有 ', 'Éléments sans destination : ') + unrouted.count + uiText(' 条未路由：它们有动静但没命中任何规则，还没派出去。', panelPlural(unrouted.count, '. Il a reçu de l’activité mais aucune règle ne lui correspond.', '. Ils ont reçu de l’activité mais aucune règle ne leur correspond.'))
              // 原来这句写「要处理请在收件箱里选它重新路由」—— 面板里**没有**这个入口，
              // 也没有任何重放 API（双盲 B 组 2026-12-04 实测全仓 0 处实现）。
              // 承诺一个不存在的按钮，比不提示更糟：用户会去找，找不到就以为坏了。
              // 改成用户**真的能做**的事：补规则 + 用 hub_inbox 看/清。
              + uiText('（已留在收件箱，补好规则后**不会自动重新判定**。', '(L’événement reste dans la boîte de réception. L’ajout d’une règle ne relance pas son traitement. ')
              + uiText('补完规则后请用 hub_inbox 查看具体条目、用 hub_inbox drop 清掉已过时的；', 'Consultez les événements avec hub_inbox et retirez les éléments périmés avec hub_inbox drop. ')
              + uiText('要让它重新走一遍规则，需要把事件重新发出来）', 'Renvoyez l’événement pour évaluer de nouveau les règles.)')),
            unrouted.recent.length > 0
              ? h('p', null, uiText('最近：', 'Dernier élément : ') + unrouted.recent.slice(-3).map((row) => {
                const subject = String((row && row.subject) || uiText('（无 subject）', '(sans objet)'))
                const at = String((row && row.at) || '').slice(0, 16).replace('T', ' ')
                // 2.0.57 的服务端会算「为什么没派出去」（whyText 是给人读的一句话，
                // 带下一步动作）。以前面板只有 subject + 时间，用户看到也不知道该做什么。
                const why = row && typeof row.whyText === 'string' && row.whyText ? row.whyText : ''
                return subject + (at ? ' @ ' + at : '') + (why ? ' —— ' + why : '')
              }).join(uiText('；', ' ; ')))
              : null)
          : null,
        // 有新版本时在顶部提示一次；已装到 latest 且等待重载时完全隐藏，避免重复安装入口。
        update && update.hasUpdate && !updateAwaitingReload
          ? h('div', { className: 'dt-banner dt-banner-actions' },
              h('span', { className: 'dt-banner-label' }, uiText('有新版本 ', 'Nouvelle version : ') + update.latest + uiText('（当前 ', ' (version actuelle : ') + update.current + uiText('）', ')')),
              h('button', { className: 'dt-btn dt-btn-sm dt-btn-outline', type: 'button', onClick: () => openSettings('update') }, uiText('去更新', 'Voir la mise à jour')))
          : null,
        toastView,
        snap.error
          ? h('div', { className: 'dt-card dt-error-card', key: 'read-error' },
            h('div', { className: 'dt-card-head' }, h('span', { className: 'dt-card-title' }, uiText('读不到面板数据', 'Impossible de lire les données du panneau'))),
            h('p', { className: 'dt-error', role: 'alert', 'aria-atomic': 'true' }, humanizeError(snap.error)),
            h('div', { className: 'dt-actions' }, h(Btn, { size: 'sm', variant: 'primary', onClick: () => load() }, uiText('重试', 'Réessayer'))))
          : null,
        snap.loading && !snap.body ? h(Hint, null, uiText('正在读取…', 'Chargement…')) : null,
        snap.body && tab === 'overview' ? h('div', {
          id: 'sa-main-panel-overview', role: 'tabpanel', 'aria-labelledby': 'sa-main-tab-overview', className: 'dt-tabpanel',
        },
        // Hub 三栏：只在全局中枢、有会话数据、且**没有激活筛选**时出现。
        // 为什么必须受 hasActiveFilters 管：三栏画的是全量聚合（所有会话/来源），
        // 如果不跟着搜索与筛选走，用户搜 "a/b" 时三栏仍把 c/d 显示出来 ——
        // 「不命中的要被过滤掉」这条就废了（2026-12-02 被 client.test.mjs 当场抓到）。
        // 会话右栏不放（314px 装不下）。
        // 健康判定已收进 hubColumns 本身（全空就是 null），这里不再重复看 hubSessions ——
        scope === 'global' && !hasActiveFilters ? hubColumns : null,
        overview, repoSummary) : null,
        snap.body && tab === 'judge' ? h('div', {
          id: 'sa-main-panel-judge', role: 'tabpanel', 'aria-labelledby': 'sa-main-tab-judge', className: 'dt-tabpanel',
        }, judge, timeline) : null,
        snap.body && tab === 'trigger' ? h('div', {
          id: 'sa-main-panel-trigger', role: 'tabpanel', 'aria-labelledby': 'sa-main-tab-trigger', className: 'dt-tabpanel',
        }, trigger) : null,
        snap.body && tab === 'settings' ? h('div', {
          id: 'sa-main-panel-settings', role: 'tabpanel', 'aria-labelledby': 'sa-main-tab-settings', className: 'dt-tabpanel',
        }, settings) : null,
        // Issue #97 : « modular » = page globale (toutes les rubriques empilées) ;
        // « modular:<rubrique> » = volet de session (sélecteur compact, une rubrique).
        snap.body && modular && (tab === 'modular' || tab.startsWith('modular:')) ? h('div', {
          id: 'sa-main-panel-modular', role: 'tabpanel',
          // Revue à l'aveugle, C2 : en périmètre session SegTabs renvoie null —
          // « sa-main-tab-modular » y est suspendu ; le sélecteur compact porte l'étiquette.
          'aria-labelledby': scope === 'session' ? 'sa-session-sections' : 'sa-main-tab-modular',
          className: 'dt-tabpanel',
        }, h(ModularView, {
          data: modular, actions: modularActions, onAction: props.onModularAction,
          section: tab.startsWith('modular:') ? tab.slice('modular:'.length) : null,
          // Issue 146 : la recherche du panneau (état partagé avec la barre d'outils) s'applique
          // aux tickets de Salles ; dans le volet de session la vue porte sa propre recherche.
          search, onSearch: setSearch, onClearSearch: () => setSearch(''),
          pane: scope === 'session',
          // Issue 149 : première utilisation → prochaine action applicable.
          onOpenTriggers: openTriggersTab,
          onOpenSession: (props.onOpenSession || hostOpenSession) ? (id) => run(() => (props.onOpenSession || hostOpenSession)(id), uiText('已打开 Session', 'Session ouverte')) : null,
        })) : null,
        glossary && glossary.type === 'watcher-draft' ? h(ConfirmDialog, {
          open: true,
          label: uiText('放弃未保存的修改', 'Abandonner les modifications non enregistrées'),
          title: uiText('放弃未保存的修改？', 'Abandonner les modifications non enregistrées ?'),
          confirmLabel: glossary.nextKey ? uiText('放弃并切换', 'Abandonner et changer') : uiText('放弃并收起', 'Abandonner et replier'),
          message: glossary.nextKey
            ? uiText('当前 watcher 有未保存的修改。切换到 ', 'Ce suivi a des modifications non enregistrées. Passer à ') + glossary.watcher.repo + uiText(' 会丢弃这些修改；取消会继续编辑当前草稿。', ' les abandonnera. Annulez pour continuer à modifier le brouillon.')
            : uiText('当前 watcher 有未保存的修改。收起会丢弃这些修改；取消会继续编辑当前草稿。', 'Ce suivi a des modifications non enregistrées. Replier le panneau les abandonnera. Annulez pour conserver le brouillon ouvert.'),
          onClose: dismissWatcherDraft,
          onConfirm: () => {
            watcherDraftConfirmedRef.current = true
            applyWatcherEditor(glossary.watcher, glossary.nextKey)
            return true
          },
        }) : null,
        typeof glossary === 'string' ? h(PanelModal, {
          open: true,
          title: uiText('建议追加到 ', 'Règle suggérée pour ') + String(glossary).replace('rules:', '') + uiText(' 的 AGENTS.md', ' (AGENTS.md)'),
          onClose: () => setGlossary(false),
        },
          h('p', { className: 'dt-hint' }, uiText('问题通常不是"没叫醒"，而是"叫醒了但没动手"。这段规则会明确要求：无论做不做，最后都要 ack。', 'Une session peut se réveiller sans intervenir. Cette règle lui rappelle de confirmer le traitement (ack), même si elle décide de ne pas agir.')),
          h('pre', { className: 'dt-pre' }, AGENTS_SNIPPET),
          h('div', { className: 'dt-actions' },
            h(Btn, {
              size: 'sm',
              variant: 'primary',
              onClick: () => copyText(AGENTS_SNIPPET, uiText('规则已复制，粘贴到 AGENTS.md 末尾即可', 'Règle copiée. Vous pouvez la coller à la fin de votre fichier AGENTS.md.')),
            }, uiText('复制这段规则', 'Copier la règle d’origine (en chinois)')),
            h(Btn, { size: 'sm', variant: 'ghost', onClick: () => setGlossary(false) }, uiText('关闭', 'Fermer')))) : null,
        h(PanelModal, { open: glossary === true, title: BRAND + uiText('术语表', ' · Glossaire'), onClose: () => setGlossary(false) },
          h(KeyValues, { rows: [
            ...glossaryRows(),
          ] })))
    }


    function SuperagentGlobalPage(props = {}) {
      return h(SuperagentPage, { ...props, scope: 'global' })
    }

    function SuperagentSessionPage(props = {}) {
      // sessionId 只从右栏 session slot 读取，不从 URL、watcher 或全局状态猜测。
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
      return h(SuperagentPage, { ...props, scope: 'session' })
    }

    function SuperagentNavIcon() {
      // 品牌用官方 DeepSeek 鲸鱼线稿；轨道环只留在面板内部表达每条守的状态，不再当入口图标。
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
        ? uiText('当前头部 slot 没有 sessionId', 'Identifiant de session indisponible dans cet en-tête')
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
      const label = uiText('本会话的主理鱼', 'SuperAgent de cette session')
      const tip = unavailable || label
      // 官方 Forge 头部入口不传 variant：默认 ghost 就是无底色，只有按下态才给
      // interactive-bg-active。之前传 toolbar，命中安装版 Button 的填充 variant，
      // 于是真机上多出一块深色圆角底 —— 这就是"不像原生"的来源。
      // DSH Tooltip 要把 ref 合并到真实 trigger；本地 Btn 是普通函数，不能接住 ref。
      // 两个能力同时存在时直接用官方 forwardRef Button，缺任一项就显式回退 title。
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
        error ? h('span', { className: 'dt-error', role: 'alert' }, uiText('切换右栏失败：', 'Impossible d’ouvrir le volet droit : ') + error) : null)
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
        // 样式表在这里注入一次就够了：任何槽位（面板 / 圆环 / 将来的入口）都用得上。
        // 之前只在面板组件挂载时注入，没打开过面板就直接点圆环 → 弹层没有样式（0.9.159 才补上那次调用）。
        try { ensurePortedCss() } catch {}

        // 品牌名同时驱动左栏、右栏 definition 与右栏标题。旧中栏删除后，
        // 改名订阅仍保留在这些存活入口上：先释放原注册，再按同 id/key/component 重注册。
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
            // 宿主服务可能比本插件晚就绪：记下 remount，服务到位后重挂一次，
            // 让入口用「服务已可用」的新状态渲染（否则真机会一直显示禁用）。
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
          if (!sessions || !uiWorkspace || !sessions.list) throw new Error('Session navigation unavailable')
          if (sessions.list.getSnapshot().phase !== 'ready' || !sessions.list.getSnapshot().byId[id]) await sessions.refresh()
          const catalog = sessions.list.getSnapshot()
          if (catalog.phase !== 'ready') throw new Error('Session catalog is not ready')
          if (!catalog.byId[id]) throw new Error('Session is not listed: ' + id)
          uiWorkspace.openSession(id)
        }
        hostOpenSession = openSession

        // 左侧全局中枢：main 与 sidebar.panellist 使用同一个 panel id。
        // layout 同样可能晚于 apply 就绪（与右栏同源问题）：只挂一次会让左栏全局页永久缺失，
        // 所以也做成可重入 mount，由下方 ctx.inject(['layout']) 在服务到位后补挂。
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
            noteOnce('layout-unavailable', uiText('layout.selectPanel 服务不存在；不注册无法选择的全局入口', 'L’entrée globale requiert le service layout.selectPanel.'))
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

        // 右栏 page type：definition.id 用于 keyed body/title 分派，definition.kind 用于 openTab。
        // 这三件事都依赖宿主 sidebarRightTabs 就绪。真机上该服务晚于本插件 apply，而 ctx.effect
        // 只在 apply 跑一次 —— 只靠 ctx.effect 会出现「服务到位后头部被启用、definition 却没注册」，
        // 点下去宿主抛 `sidebarRight: no tab type is registered as "sessionSuperagent"`。
        // 所以拆成可重入的 mount 函数：apply 时试一次，服务到位/重建时（见下方 ctx.inject）再试。
        // 幂等判据必须看「宿主注册表里还有没有我们的 id」：宿主 HMR 换掉 service 实例后，
        // 本地 cleanup 还在，但新 registry 是空的 —— 只看本地 flag 会把右栏永久丢掉。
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
            noteOnce('sidebar-right-tabs-unavailable', uiText('sidebarRightTabs.register 服务不存在；会话头部入口显示不可用原因', 'Le service sidebarRightTabs.register est indisponible. Le motif figure dans l’en-tête de session.'))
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
                description: () => uiText('查看当前项目会话的 watcher、Ticket、执行、Outbox 与草稿', 'Consulter les suivis, tickets, exécutions, envois et brouillons de la session du projet'),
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

        // 真机上 sidebarRight 等宿主服务可能在本插件 apply 之后才就绪，也可能在宿主 HMR 时
        // 被换成新实例：Cordis 的 ctx.inject(deps, cb) 是子插件 fiber —— 依赖到位时跑一次，
        // 依赖重建再跑。各入口的依赖要拆开：右栏 definition 只依赖 sidebarRightTabs，
        // 头部只依赖 sidebarRight，全局页只依赖 layout。把它们绑在同一个 inject 上，
        // 任一服务缺失/晚到就会连累其余入口（2.0.0 真机：sessions 缺失 → definition 永不注册）。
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
          // 顺序不能反：先补注册右栏 definition 与 body/title、补挂左栏全局页，
          // 再重挂头部 —— 头部渲染时按宿主注册表的真实内容决定是否可用（见 rightTabIssue）。
          mountRightDefinition()
          mountRightPane()
          mountGlobalEntries()
          if (changed) note('host-services-ready', uiText('收到宿主导航服务，补挂右栏与头部入口', 'Navigation disponible. Enregistrement du volet de session et de son bouton.'))
          if (headerCleanup) {
            if (headerRemount) {
              try { headerRemount() } catch {}
            }
          } else {
            // apply 时服务全缺，头部当时根本没注册 —— 这里补挂。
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

        // 同一浏览器的其它页面改了名字：storage 事件只当触发器，真值回 localStorage 读。
        // 该监听独立于任何页面是否打开，确保左栏/右栏与设置草稿都收到改名通知。
        ctx.effect(() => {
          const onStorage = (event) => {
            if (!event) return
            // localStorage.clear() 的事件 key 是 null —— 那是「所有覆盖都没了」，按删除处理。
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

        // ② the machine-wide orbit in the composer dock row — the same row as
        //    轮/步 · token 用量 · 上下文环. One ring, one satellite per live
        //    session-level superagent; click opens the per-agent detail list.
        ctx.effect(() => {
          try {
            return ctx.slots.inject('conversation.composer.dock', () => {
              const dispose = ctx.slots.register({
                name: 'conversation.composer.dock',
                id: 'session-superagent-orbit',
                order: -10, // 最左端：activity/usage 是 0/1，上下文环在槽位之外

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
