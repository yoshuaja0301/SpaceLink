/**
 * SpaceLink — the far-left icon rail.
 *
 * Three groups, separated by rules: the sidebar panel switches at the top,
 * then the "make something" actions and the buttons of the packs, then theme
 * and settings pinned to the bottom. Every button carries an accessible name
 * and a `data-tooltip` the stylesheet turns into a hover/focus tooltip.
 *
 * It does not scroll. What a low window has no room for stands in the menu of
 * the button "More": the last ones of the packs first.
 */
import type { IconName } from './Icon'
import type { JSX, MouseEvent } from 'react'
import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'

import type { SidebarPanel } from '../types'
import { useAppStore } from '../state/store'
import { ContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { Guard } from './Guard'
import { packsOfBar } from './packs'
import type { Pack, PackButton } from './packs/types'
import { useContextMenu } from './useContextMenu'

interface PanelButton {
  panel: Exclude<SidebarPanel, null>
  icon: IconName
  label: string
}

const PANELS: PanelButton[] = [
  { panel: 'files', icon: 'files', label: 'Files' },
  { panel: 'search', icon: 'search', label: 'Search' },
  { panel: 'tags', icon: 'tag', label: 'Tags' },
  { panel: 'starred', icon: 'star', label: 'Starred and bookmarks' },
]

/** The theme actually on screen — `system` resolves through the media query. */
function resolvedTheme(theme: string): 'dark' | 'light' {
  if (theme === 'dark' || theme === 'light') return theme
  const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null
  return query?.matches ? 'dark' : 'light'
}

/**
 * Geometry for the group rules. The stylesheet has no `.ribbon-divider` rule,
 * so the line is described here — colour still comes from a theme token.
 */
const DIVIDER_STYLE = { flex: 'none', width: '18px', height: '1px', background: 'var(--divider)' } as const

const store = () => useAppStore.getState()

/** What makes or opens something. These go into "More" too, but after all those of the packs. */
const OWN: PackButton[] = [
  { icon: 'plus', label: 'New note', run: () => void store().createNoteFromTitle('Untitled') },
  { icon: 'calendar', label: 'Daily note', run: () => void store().openDailyNote() },
  { icon: 'graph', label: 'Graph view', run: () => store().openView('graph') },
]

const [first, ...others] = packsOfBar as [Pack, ...Pack[]]

function Badge({ badge }: { badge: PackButton['badge'] }): JSX.Element | null {
  if (badge === undefined || badge === 0) return null
  return (
    // The label says it in words.
    <span className={badge === 'dot' ? 'ribbon-badge is-dot' : 'ribbon-badge'} aria-hidden="true">
      {badge === 'dot' ? null : badge > 99 ? '99+' : badge}
    </span>
  )
}

function BarButton({ icon, label, badge, run }: PackButton): JSX.Element {
  return (
    <button type="button" className="ribbon-btn" aria-label={label} data-tooltip={label} onClick={run}>
      <Icon name={icon} size={18} />
      <Badge badge={badge} />
    </button>
  )
}

type Tell = (pack: Pack, buttons: readonly PackButton[]) => void

/**
 * The buttons of one pack, as many as there is room for. By themselves, as a
 * hook that throws takes its component along. The bar is told of all of them,
 * and is drawn anew for that: `memo` keeps it from asking here again.
 */
const PackButtons = memo(function PackButtons({ pack, room, tell }: { pack: Pack; room: number; tell: Tell }): JSX.Element {
  const buttons = pack.useRibbon?.() ?? []
  useLayoutEffect(() => tell(pack, buttons))
  useLayoutEffect(() => () => tell(pack, []), [pack, tell])
  return (
    <>
      {buttons.slice(0, Math.max(0, room)).map((button, index) => (
        <BarButton key={index} {...button} />
      ))}
    </>
  )
})

/** How many buttons there is room for in the bar, one below the other. All of them where nothing has a size. */
function placesIn(bar: HTMLElement): number {
  const size = bar.querySelector<HTMLElement>('.ribbon-btn')?.offsetHeight ?? 0
  if (size === 0) return Infinity
  const { paddingTop, paddingBottom, rowGap } = getComputedStyle(bar)
  const gap = parseFloat(rowGap) || 0
  // The line and the space above the last two take a gap each as well.
  const line = (bar.querySelector<HTMLElement>('.ribbon-divider')?.offsetHeight ?? 0) + 2 * gap
  return Math.floor((bar.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom) - line + gap) / (size + gap))
}

/** How many buttons the bar has room for, now and when the window changes. */
function usePlaces(bar: { current: HTMLElement | null }): number {
  const [places, setPlaces] = useState(Infinity)
  useLayoutEffect(() => {
    const element = bar.current
    if (!element) return undefined
    const look = (): void => setPlaces(placesIn(element))
    look()
    if (typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(look)
    observer.observe(element)
    return () => observer.disconnect()
  }, [bar])
  return places
}

/** The button for what does not stand in the bar. */
function More({ items }: { items: readonly PackButton[] }): JSX.Element {
  const button = useRef<HTMLButtonElement | null>(null)
  const { menu, open, close } = useContextMenu()
  /** The press that closes the menu ends in a click on this button, which is not to open it again. */
  const wasOpen = useRef(false)
  const waiting = items.reduce((sum, { badge }) => sum + (typeof badge === 'number' ? badge : 0), 0)
  const isNew = items.some(({ badge }) => badge === 'dot')
  const label = waiting > 0 ? `More, ${waiting} waiting` : isNew ? 'More, something new' : 'More'

  const show = (event: MouseEvent): void => {
    // A key makes a click without a press before it.
    if (event.detail > 0 && wasOpen.current) return
    const { right, top, bottom } = button.current!.getBoundingClientRect()
    // Up from its lower edge where most of the room is above it, as the menu goes the other way when it does not fit.
    const isLow = top > window.innerHeight / 2
    open(
      { clientX: right + 4, clientY: isLow ? bottom : top },
      items.map(({ icon, label: name, run }, index) => ({
        id: String(index),
        icon,
        label: name,
        onSelect: () => {
          // The row that had the focus is gone. What is opened may take it from here.
          button.current?.focus()
          run()
        },
      })),
    )
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className="ribbon-btn"
        aria-label={label}
        data-tooltip={label}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onPointerDown={() => (wasOpen.current = menu !== null)}
        onClick={show}
      >
        <Icon name="more" size={18} />
        <Badge badge={waiting > 0 ? waiting : isNew ? 'dot' : 0} />
      </button>
      <ContextMenu menu={menu} onClose={close} label="More" />
    </>
  )
}

export function Ribbon({ onOpenSettings }: { onOpenSettings: () => void }): JSX.Element {
  const sidebarPanel = useAppStore((s) => s.sidebarPanel)
  const theme = useAppStore((s) => s.settings.theme)
  const isAway = useAppStore((s) => s.adapter === null)
  const bar = useRef<HTMLElement | null>(null)
  const places = usePlaces(bar)

  /** The buttons each pack has now, for those that have any. */
  const [there, setThere] = useState<ReadonlyMap<Pack, readonly PackButton[]>>(new Map())
  const tell = useCallback<Tell>((pack, buttons) => {
    setThere((before) => {
      if (buttons.length > 0) return new Map(before).set(pack, buttons)
      if (!before.has(pack)) return before
      const after = new Map(before)
      after.delete(pack)
      return after
    })
  }, [])
  const of = (pack: Pack): readonly PackButton[] => there.get(pack) ?? []

  const next = resolvedTheme(theme) === 'dark' ? 'light' : 'dark'
  const themeButton: PackButton = {
    icon: next === 'dark' ? 'moon' : 'sun',
    label: `Switch to ${next} theme`,
    run: () => store().setTheme(next),
  }

  // In the order in which they keep their place: those of the packs go first, from the end.
  const own = [...OWN, themeButton]
  const packed = others.flatMap(of)
  const always = PANELS.length + of(first).length + 1
  const isFull = always + own.length + packed.length > places
  const room = isFull ? Math.max(0, places - always - 1) : Infinity
  const hasTheme = room >= own.length
  const more = isFull ? [...OWN.slice(room), ...packed.slice(Math.max(0, room - own.length)), ...(hasTheme ? [] : [themeButton])] : []

  /** What is left for the packs, less with each of them. */
  let left = room - own.length
  return (
    <nav ref={bar} className="ribbon" inert={isAway} aria-label="Sidebar and actions">
      {PANELS.map(({ panel, icon, label }) => {
        const active = sidebarPanel === panel
        return (
          <button
            key={panel}
            type="button"
            className={active ? 'ribbon-btn is-active' : 'ribbon-btn'}
            aria-label={label}
            aria-pressed={active}
            data-tooltip={label}
            data-panel={panel}
            onClick={() => store().setSidebarPanel(panel)}
          >
            <Icon name={icon} size={18} />
          </button>
        )
      })}

      <div className="ribbon-divider" role="separator" aria-orientation="horizontal" style={DIVIDER_STYLE} />

      {OWN.slice(0, room).map((button) => (
        <BarButton key={button.icon} {...button} />
      ))}
      <Guard quiet>
        <PackButtons pack={first} room={Infinity} tell={tell} />
      </Guard>
      {others.map((pack, index) => {
        const mine = left
        left -= of(pack).length
        return (
          <Guard key={index} quiet>
            <PackButtons pack={pack} room={mine} tell={tell} />
          </Guard>
        )
      })}
      {more.length > 0 && <More items={more} />}

      <div className="ribbon-spacer" />

      {hasTheme && <BarButton {...themeButton} />}
      <button
        type="button"
        className="ribbon-btn"
        aria-label="Settings"
        data-tooltip="Settings"
        onClick={onOpenSettings}
      >
        <Icon name="settings" size={18} />
      </button>
    </nav>
  )
}

export default Ribbon
