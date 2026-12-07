// Copied from Rare UI (https://rareui.com, https://github.com/swamimalode07/rare-ui).
// Copyright (c) 2026 Swami Malode. MIT + Commons Clause License Condition v1.0 + Attribution.
// The copyright notice and credit must stay; see app/THIRD_PARTY.md.
// Changed for ttyl: controlled mode (activeId, onSelect) with a label beside each dash, for the panel's tabs,
// an icon in place of the dash when a section has one, and dashScale for a narrow rail in a chat box.


import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react"
import { t } from '../../lib/i18n/index.ts'

type Side = "left" | "right"
type SectionKind = "title" | "subtitle" | "section" | "body"
type SectionLevel = 1 | 2 | 3 | 4 | 5 | 6

export type ProximitySection = {
  id: string
  label: string
  kind?: SectionKind
  level?: SectionLevel
  /** ttyl: drawn in place of the dash, with labels. */
  icon?: React.ReactNode
}

type DashPreset = {
  base: number
  bump: number
  thickness: number
  className: string
}

type DashProps = {
  labels?: boolean
  dashScale: number
  active: boolean
  mouseY: MotionValue<number>
  onSelect: (id: string) => void
  registerDash: (id: string, node: HTMLButtonElement | null) => void
  section: ProximitySection
  sectionKind: SectionKind
  side: Side
}

type ProximitySidebarProps = {
  activeOffset?: number
  className?: string
  sections: ProximitySection[]
  side?: Side
  /** ttyl: the element the sections scroll in, followed even when none of them is on the page (virtualized). */
  scroller?: React.RefObject<HTMLElement | null>
  /** ttyl: told of every jump first; brings a section that isn't on the page (a virtualized row) into view. */
  reveal?: (id: string) => void
  /** ttyl: controlled mode. With onSelect, a dash picks a tab instead of scrolling. */
  activeId?: string
  onSelect?: (id: string) => void
  /** ttyl: show each section's label beside its dash. */
  labels?: boolean
  /** ttyl: shrinks every dash and its reach, for a narrow rail in a chat box. */
  dashScale?: number
}

const RADIUS = 40
const MAX_DASH_WIDTH = 110
const SCROLL_IDLE_RESET_DELAY = 80

const DASH_PRESETS: Record<SectionKind, DashPreset> = {
  title: {
    base: 40,
    bump: 70,
    thickness: 1,
    className: "bg-[var(--text)]",
  },
  subtitle: {
    base: 36,
    bump: 64,
    thickness: 1,
    className: "bg-[var(--text)]",
  },
  section: {
    base: 30,
    bump: 56,
    thickness: 1,
    className: "bg-[var(--text-dim)] opacity-50",
  },
  body: {
    base: 24,
    bump: 50,
    thickness: 1,
    className: "bg-[var(--text-dim)] opacity-50",
  },
}

const getSectionElement = (id: string) =>
  typeof document === "undefined" ? null : document.getElementById(id)

const getSectionKind = (section: ProximitySection): SectionKind => {
  if (section.kind) return section.kind
  if (section.level === 1) return "title"
  if (section.level === 2) return "subtitle"
  if (section.level === 3) return "section"
  return "body"
}

const getElementSectionKind = (id: string): SectionKind | undefined => {
  const heading = getSectionElement(id)?.querySelector("h1, h2, h3, h4, h5, h6")
  const tagName = heading?.tagName.toLowerCase()

  if (tagName === "h1") return "title"
  if (tagName === "h2") return "subtitle"
  if (tagName === "h3") return "section"
  if (tagName) return "body"
}

const getScrollParent = (element: HTMLElement) => {
  let parent = element.parentElement

  while (parent) {
    const { overflowY } = window.getComputedStyle(parent)

    if (/(auto|scroll|overlay)/.test(overflowY)) {
      return parent
    }

    parent = parent.parentElement
  }

  return window
}

const Dash = ({
  labels,
  dashScale,
  active,
  mouseY,
  onSelect,
  registerDash,
  section,
  sectionKind,
  side,
}: DashProps) => {
  const ref = useRef<HTMLButtonElement>(null)
  const preset = DASH_PRESETS[sectionKind]
  const activeWidth = preset.base + preset.bump

  useEffect(() => {
    registerDash(section.id, ref.current)
    return () => registerDash(section.id, null)
  }, [registerDash, section.id])

  const distance = useTransform(mouseY, (y) => {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return RADIUS
    return y - (rect.top + rect.height / 2)
  })

  const targetScaleX = useTransform(
    distance,
    [-RADIUS, 0, RADIUS],
    [
      preset.base / MAX_DASH_WIDTH,
      activeWidth / MAX_DASH_WIDTH,
      preset.base / MAX_DASH_WIDTH,
    ],
    { clamp: true }
  )

  const scaleX = useSpring(targetScaleX, {
    stiffness: 320,
    damping: 34,
    mass: 0.7,
  })

  // ttyl: the label brightens with the same proximity that grows the dash
  const labelOpacity = useTransform(scaleX, [preset.base / MAX_DASH_WIDTH, activeWidth / MAX_DASH_WIDTH], [0.55, 1])
  const icon = labels && section.icon
  const tone = active ? "text-[var(--text)]" : "text-[var(--text-dim)]"

  return (
    <button
      ref={ref}
      type="button"
      role={labels ? "tab" : undefined}
      aria-selected={labels ? active : undefined}
      aria-current={!labels && active ? "location" : undefined}
      aria-label={labels ? undefined : t('Go to {name}', { name: section.label })}
      title={labels ? undefined : section.label}
      data-active={active || undefined}
      className={`group flex items-center border-0 outline-none ${
        icon
          ? `h-[34px] w-full gap-[10px] rounded-[10px] px-[10px] py-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${
              active ? "bg-[var(--fill)]" : "bg-transparent hover:bg-[var(--fill-soft)]"
            }`
          : `bg-transparent p-0 ${labels ? "h-7 w-full gap-3 cursor-pointer" : dashScale < 1 ? "h-[7px] cursor-pointer" : "h-px"}`
      } ${side === "right" ? "flex-row-reverse" : ""}`}
      style={labels ? undefined : { width: MAX_DASH_WIDTH * dashScale }}
      onClick={() => onSelect(section.id)}
    >
      {icon ? (
        <motion.span className={`flex shrink-0 ${tone}`} style={{ opacity: active ? 1 : labelOpacity }}>
          {icon}
        </motion.span>
      ) : (
        <span className={labels ? "flex w-[44px] shrink-0" : "contents"} style={labels ? { justifyContent: side === "left" ? "flex-start" : "flex-end" } : undefined}>
          <motion.span
            className={`block transition-colors duration-150 ease-out group-focus-visible:ring-2 group-focus-visible:ring-[var(--ring)] group-focus-visible:ring-offset-2 ${
              active && labels ? "bg-[var(--text)]" : preset.className
            }`}
            style={{
              height: labels && active ? 2 : preset.thickness,
              scaleX: labels && active ? activeWidth / MAX_DASH_WIDTH : scaleX,
              transformOrigin: side === "left" ? "left center" : "right center",
              width: labels ? 44 : MAX_DASH_WIDTH * dashScale,
            }}
          />
        </span>
      )}
      {labels && (
        <motion.span
          className={`truncate text-[13px] font-semibold ${tone}`}
          style={{ opacity: active ? 1 : labelOpacity }}
        >
          {section.label}
        </motion.span>
      )}
    </button>
  )
}

const ProximitySidebar = ({
  activeOffset = 0.4,
  className = "",
  side = "left",
  sections,
  activeId: controlledId,
  onSelect,
  reveal,
  scroller,
  labels,
  dashScale = 1,
}: ProximitySidebarProps) => {
  const mouseY = useMotionValue(Infinity)
  const shouldReduceMotion = useReducedMotion()
  const dashRefs = useRef(new Map<string, HTMLButtonElement>())
  const pointerInside = useRef(false)
  const resetTimer = useRef<number | null>(null)
  const [ownActiveId, setActiveId] = useState(sections[0]?.id)
  const activeId = controlledId ?? ownActiveId
  const [detectedKinds, setDetectedKinds] = useState<Record<string, SectionKind>>(
    {}
  )

  const sectionIds = useMemo(
    () => sections.map((section) => section.id).join("|"),
    [sections]
  )

  const registerDash = useCallback(
    (id: string, node: HTMLButtonElement | null) => {
      if (node) {
        dashRefs.current.set(id, node)
        return
      }

      dashRefs.current.delete(id)
    },
    []
  )

  const clearPendingReset = useCallback(() => {
    if (!resetTimer.current) return

    window.clearTimeout(resetTimer.current)
    resetTimer.current = null
  }, [])

  const setMouseToDash = useCallback(
    (id?: string) => {
      if (!id) {
        mouseY.set(Infinity)
        return
      }

      const node = dashRefs.current.get(id)
      if (!node) return

      const rect = node.getBoundingClientRect()
      mouseY.set(rect.top + rect.height / 2)
    },
    [mouseY]
  )

  const pulseDash = useCallback(
    (id?: string) => {
      setMouseToDash(id)
      clearPendingReset()

      if (!id || pointerInside.current) return

      resetTimer.current = window.setTimeout(() => {
        mouseY.set(Infinity)
        resetTimer.current = null
      }, SCROLL_IDLE_RESET_DELAY)
    },
    [clearPendingReset, mouseY, setMouseToDash]
  )

  const selectSection = useCallback(
    (id: string) => {
      if (onSelect) {
        onSelect(id)
        return
      }
      reveal?.(id)
      const element = getSectionElement(id)
      if (!element) {
        setActiveId(id)
        pulseDash(id)
        return
      }

      element.scrollIntoView({
        behavior: shouldReduceMotion ? "auto" : "smooth",
        block: "start",
      })

      window.history.replaceState(null, "", `#${id}`)
      setActiveId(id)
      pulseDash(id)
    },
    [onSelect, pulseDash, reveal, shouldReduceMotion]
  )

  useEffect(() => () => clearPendingReset(), [clearPendingReset])

  useEffect(() => {
    const kinds = sections.reduce<Record<string, SectionKind>>(
      (nextKinds, section) => {
        nextKinds[section.id] =
          section.kind || section.level
            ? getSectionKind(section)
            : getElementSectionKind(section.id) ?? getSectionKind(section)

        return nextKinds
      },
      {}
    )

    setDetectedKinds(kinds)
  }, [sectionIds, sections])

  useEffect(() => {
    // ttyl: tabs have no sections on the page to follow
    if (!sections.length || onSelect) return

    let frame = 0

    const updateActiveSection = () => {
      frame = 0

      const anchorY = window.innerHeight * activeOffset
      let nextActiveId = sections[0]?.id
      let shortestDistance = Number.POSITIVE_INFINITY

      for (const section of sections) {
        const element = getSectionElement(section.id)
        if (!element) continue

        const rect = element.getBoundingClientRect()
        const containsAnchor = rect.top <= anchorY && rect.bottom >= anchorY
        const distance = containsAnchor
          ? 0
          : Math.min(Math.abs(rect.top - anchorY), Math.abs(rect.bottom - anchorY))

        if (distance < shortestDistance) {
          shortestDistance = distance
          nextActiveId = section.id
        }
      }

      setActiveId(nextActiveId)

      if (!pointerInside.current) {
        pulseDash(nextActiveId)
      }
    }

    const scheduleUpdate = () => {
      if (frame) return
      frame = window.requestAnimationFrame(updateActiveSection)
    }

    const scrollParents = new Set<EventTarget>([window])
    if (scroller?.current) scrollParents.add(scroller.current)

    for (const section of sections) {
      const element = getSectionElement(section.id)
      if (element) scrollParents.add(getScrollParent(element))
    }

    updateActiveSection()

    for (const parent of scrollParents) {
      parent.addEventListener("scroll", scheduleUpdate, { passive: true })
    }

    window.addEventListener("resize", scheduleUpdate)

    return () => {
      if (frame) window.cancelAnimationFrame(frame)

      for (const parent of scrollParents) {
        parent.removeEventListener("scroll", scheduleUpdate)
      }

      window.removeEventListener("resize", scheduleUpdate)
    }
  }, [activeOffset, onSelect, pulseDash, sectionIds, sections])

  return (
    <nav
      data-slot="proximity-sidebar"
      aria-label={labels ? t('Sections') : t('Page sections')}
      className={`flex h-full min-h-0 items-center ${
        side === "left" ? "justify-start" : "justify-end"
      } ${className}`}
    >
      <div
        role={labels ? "tablist" : undefined}
        aria-orientation={labels ? "vertical" : undefined}
        className={`flex flex-col ${labels ? "w-full" : dashScale < 1 ? "" : "mx-8"} ${
          side === "right" ? "items-end" : "items-start"
        }`}
        style={{ gap: labels ? 2 : dashScale < 1 ? 2 : 8 }}
        onPointerMove={(event) => {
          clearPendingReset()
          pointerInside.current = true
          mouseY.set(event.clientY)
        }}
        onPointerLeave={() => {
          pointerInside.current = false
          mouseY.set(Infinity)
        }}
      >
        {sections.map((section) => (
          <Dash
            key={section.id}
            labels={labels}
            dashScale={dashScale}
            active={section.id === activeId}
            mouseY={mouseY}
            onSelect={selectSection}
            registerDash={registerDash}
            section={section}
            sectionKind={detectedKinds[section.id] ?? getSectionKind(section)}
            side={side}
          />
        ))}
      </div>
    </nav>
  )
}

export default ProximitySidebar
