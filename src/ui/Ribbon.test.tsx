/**
 * What the bar at the left does with the buttons it has no room for. Where
 * nothing has a size, as in the other tests, all of them stand in the bar.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import { Ribbon } from './Ribbon'
import { changes } from './packs/changes'
import { recorder } from './packs/recorder'
import { review } from './packs/review'
import { tasks } from './packs/tasks'
import type { Pack, PackButton } from './packs/types'

const PRISTINE = useAppStore.getState()
const KEPT = [changes, tasks, review, recorder].map((pack) => [pack, pack.useRibbon] as const)

/** As the stylesheet has it. */
const [SIZE, GAP, PADDING, LINE] = [30, 4, 8, 1]
/** A bar that is exactly as high as so many buttons need. */
const heightFor = (buttons: number): number => 2 * PADDING + LINE + buttons * SIZE + (buttons + 1) * GAP

let height = 0
let resized: (() => void)[] = []
const makeHigh = (buttons: number, more = 0): void => {
  height = heightFor(buttons) + more
  act(() => resized.forEach((tell) => tell()))
}

const PANELS = ['Files', 'Search', 'Tags', 'Starred and bookmarks']
const ALL = [...PANELS, 'New note', 'Daily note', 'Graph view', 'Living brain', 'Ask your notes', 'Changes', 'Tasks', 'Review', 'Record sound', 'Switch to dark theme', 'Settings']

/** What a pack has in the bar, which can change. */
const useNow = create<{ badges: Record<string, PackButton['badge']> }>(() => ({ badges: {} }))
const ran = vi.fn()

function giveButton(pack: Pack, icon: PackButton['icon'], label: string): void {
  pack.useRibbon = () => {
    const badge = useNow((state) => state.badges[label])
    return [{ icon, label: badge ? `${label}, ${String(badge)}` : label, badge, run: () => ran(label, badge) }]
  }
}

const bar = (): HTMLElement => screen.getByRole('navigation')
const inBar = (): (string | null)[] => within(bar()).getAllByRole('button').map((button) => button.getAttribute('aria-label'))
const more = (): HTMLElement => within(bar()).getByRole('button', { name: /^More/ })
/** A press of the mouse or of a finger, with all it tells. */
function press(element: HTMLElement): void {
  fireEvent.pointerDown(element)
  fireEvent.mouseDown(element)
  // Firefox and Chromium give a button the focus, Safari does not.
  act(() => element.focus())
  fireEvent.click(element, { detail: 1 })
}
const inMenu = (): string[] => screen.getAllByRole('menuitem').map((item) => item.textContent ?? '')

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  await useAppStore.getState().openVault(createMemoryVault({ 'Home.md': '# Home' }))
  useAppStore.getState().setTheme('light')
  useNow.setState({ badges: {} })
  ran.mockClear()
  giveButton(changes, 'history', 'Changes')
  giveButton(tasks, 'tasks', 'Tasks')
  giveButton(review, 'shield', 'Review')
  giveButton(recorder, 'microphone', 'Record sound')

  resized = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly tell: () => void) {}
    observe(): void { resized.push(this.tell) }
    disconnect(): void { resized = resized.filter((one) => one !== this.tell) }
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.className.includes('ribbon-btn') ? SIZE : this.className === 'ribbon-divider' ? LINE : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.className === 'ribbon' ? height : 0
  })
  const styles = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
    element.className === 'ribbon'
      ? ({ paddingTop: `${PADDING}px`, paddingBottom: `${PADDING}px`, rowGap: `${GAP}px` } as CSSStyleDeclaration)
      : styles(element, pseudo),
  )
  height = heightFor(ALL.length)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const [pack, useRibbon] of KEPT) pack.useRibbon = useRibbon
})

const draw = (): void => void render(<Ribbon onOpenSettings={() => {}} />)

describe('the bar at the left', () => {
  it('has the living brain right after the graph, Ask after that, and no "More" where all of it fits', () => {
    draw()
    expect(inBar()).toEqual(ALL)
  })

  it('puts what does not fit into "More", from the end of the buttons of the packs', () => {
    draw()
    // One pixel too low for all: two go, as "More" takes a place itself.
    makeHigh(ALL.length, -1)
    expect(inBar()).toEqual([...ALL.slice(0, 11), 'More', 'Switch to dark theme', 'Settings'])
    press(more())
    expect(inMenu()).toEqual(['Review', 'Record sound'])
  })

  it('never puts the panels, the brain or the settings there, and what makes a note last', () => {
    draw()
    const always = [...PANELS, 'Living brain', 'More', 'Settings']
    makeHigh(always.length + 4)
    expect(inBar()).toEqual([...PANELS, 'New note', 'Daily note', 'Graph view', 'Living brain', 'More', 'Switch to dark theme', 'Settings'])
    makeHigh(always.length + 3)
    expect(inBar()).toEqual([...PANELS, 'New note', 'Daily note', 'Graph view', 'Living brain', 'More', 'Settings'])
    makeHigh(always.length + 1)
    expect(inBar()).toEqual([...PANELS, 'New note', 'Living brain', 'More', 'Settings'])
    // Lower than any window is: they are still there.
    makeHigh(2)
    expect(inBar()).toEqual(always)
    press(more())
    expect(inMenu()).toEqual(['New note', 'Daily note', 'Graph view', 'Ask your notes', 'Changes', 'Tasks', 'Review', 'Record sound', 'Switch to dark theme'])
  })

  it('has them back once there is room', () => {
    makeHigh(10)
    draw()
    expect(inBar()).toHaveLength(10)
    makeHigh(ALL.length)
    expect(inBar()).toEqual(ALL)
  })

  it('makes room for a button that comes later', () => {
    recorder.useRibbon = () => (useNow((state) => state.badges.Recorder) ? [{ icon: 'microphone', label: 'Record sound', run() {} }] : null)
    height = heightFor(ALL.length - 1)
    draw()
    expect(inBar()).toHaveLength(ALL.length - 1)
    act(() => useNow.setState({ badges: { Recorder: 'dot' } }))
    expect(inBar()).toContain('More')
    expect(inBar()).toHaveLength(ALL.length - 1)
    act(() => useNow.setState({ badges: {} }))
    expect(inBar()).not.toContain('More')
  })

  it('goes on without a pack that throws, and counts no place for it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    tasks.useRibbon = () => {
      throw new Error('It broke.')
    }
    height = heightFor(ALL.length - 1)
    draw()
    expect(inBar()).toEqual(ALL.filter((label) => label !== 'Tasks'))
  })
})

describe('"More"', () => {
  beforeEach(() => {
    height = heightFor(ALL.length - 2)
    draw()
  })

  it('says how many wait in it, and has a dot where something in it is only new', () => {
    expect(more().getAttribute('aria-label')).toBe('More')
    // One that stands in the bar shows its own number.
    act(() => useNow.setState({ badges: { Changes: 3 } }))
    expect(within(bar()).getByRole('button', { name: 'Changes, 3' }).textContent).toBe('3')
    expect(more().querySelector('.ribbon-badge')).toBeNull()

    act(() => useNow.setState({ badges: { Review: 'dot' } }))
    expect(more().getAttribute('aria-label')).toBe('More, something new')
    expect(more().querySelector('.ribbon-badge.is-dot')).toBeTruthy()
    act(() => useNow.setState({ badges: { Tasks: 2 } }))
    expect(more().getAttribute('aria-label')).toBe('More, 2 waiting')
    expect(more().getAttribute('data-tooltip')).toBe('More, 2 waiting')
    expect(more().querySelector('.ribbon-badge')?.textContent).toBe('2')
    expect(more().querySelector('.ribbon-badge.is-dot')).toBeNull()
    // Those of all that are in it, and not of the one in the bar.
    act(() => useNow.setState({ badges: { Changes: 50, Tasks: 40, 'Record sound': 60, Review: 'dot' } }))
    expect(more().getAttribute('aria-label')).toBe('More, 100 waiting')
    expect(more().querySelector('.ribbon-badge')?.textContent).toBe('99+')
    act(() => useNow.setState({ badges: { Tasks: 2 } }))
    press(more())
    expect(inMenu()).toEqual(['Tasks, 2', 'Review', 'Record sound'])
    act(() => useNow.setState({ badges: { Tasks: 0 } }))
    expect(more().querySelector('.ribbon-badge')).toBeNull()
  })

  it('does what the button does, as it is now, and gives the focus back before it does', () => {
    act(() => useNow.setState({ badges: { Tasks: 2 } }))
    act(() => useNow.setState({ badges: { Tasks: 5 } }))
    let focused: Element | null = null
    ran.mockImplementationOnce(() => (focused = document.activeElement))
    press(more())
    press(screen.getByRole('menuitem', { name: 'Tasks, 5' }))
    expect(ran).toHaveBeenCalledExactlyOnceWith('Tasks', 5)
    expect(focused).toBe(more())
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('is closed by a second press on it, by one beside it, and with Escape', () => {
    const isOpen = (): boolean => more().getAttribute('aria-expanded') === 'true' && screen.queryByRole('menu', { name: 'More' }) !== null
    expect(more().getAttribute('aria-haspopup')).toBe('menu')
    expect(isOpen()).toBe(false)
    press(more())
    expect(isOpen()).toBe(true)
    press(more())
    expect(isOpen()).toBe(false)
    press(more())
    expect(isOpen()).toBe(true)
    fireEvent.mouseDown(document.body)
    expect(isOpen()).toBe(false)
    press(more())
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(isOpen()).toBe(false)
    expect(document.activeElement).toBe(more())
  })

  it('works with the keyboard alone, also after a press that ended somewhere else', () => {
    press(more())
    // Pressed again, and let go beside it: no click comes.
    fireEvent.pointerDown(more())
    fireEvent.mouseDown(more())
    act(() => more().focus())
    fireEvent.click(more(), { detail: 0 })
    const menu = screen.getByRole('menu', { name: 'More' })
    expect(document.activeElement).toBe(menu)
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.getElementById(menu.getAttribute('aria-activedescendant')!)?.textContent).toBe('Review')
    fireEvent.keyDown(menu, { key: 'Enter' })
    expect(ran).toHaveBeenCalledExactlyOnceWith('Review', undefined)
    expect(document.activeElement).toBe(more())
  })
})
