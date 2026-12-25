/**
 * SpaceLink — panes: the commands and the menu of a tab for panes beside
 * and below each other, and for another window.
 */
import { paneBeside, whyNotSplit } from '../../core/panes'
import type { PaneSide } from '../../core/panes'
import { saveDocument } from '../../state/documents'
import { useAppStore } from '../../state/store'
import type { NotePath, Pane, Tab } from '../../types'
import type { CommandSpec } from '../commands'
import type { ContextMenuItem } from '../useContextMenu'
import { isNarrowViewport } from '../useNarrowLayout'
import { linkTo } from './outside'
import type { Pack } from './types'

const store = () => useAppStore.getState()

/** Why there is no split on this side, or null. */
export const whyNoSplit = (paneId: string, side: PaneSide): string | null =>
  isNarrowViewport() ? 'Two panes need a wider screen.' : whyNotSplit(store().panes, paneId, side)

/** The one after `paneId`, and the first after the last. */
export function nextPane(paneId: string): string {
  const { panes } = store()
  return panes[(panes.findIndex(({ id }) => id === paneId) + 1) % panes.length]!.id
}

/** Go on in this pane: what is typed next is typed there. */
export function focusPane(paneId: string): void {
  store().setActivePane(paneId)
  // Not before it is shown, and the palette has given the focus back to where it was.
  requestAnimationFrame(() => {
    const pane = document.querySelector(`[data-pane-id="${paneId}"]`)
    for (const place of ['.cm-content', '.preview-host', '[role="tab"][aria-selected="true"]']) {
      const element = pane?.querySelector<HTMLElement>(place)
      element?.focus()
      if (element && element === document.activeElement) return
    }
  })
}

/** Close a pane and go on in the one that has its place. */
export function leavePane(paneId: string): void {
  store().closePane(paneId)
  focusPane(store().activePaneId)
}

/** One place to the left or the right in its strip. */
export function moveTabBy(pane: Pane, tab: Tab, step: -1 | 1): void {
  const to = pane.tabs.indexOf(tab) + step
  if (to >= 0 && to < pane.tabs.length) store().moveTab(pane.id, tab.id, pane.id, to)
}

/** What dragging a tab does, for its menu and as commands. */
interface Way {
  id: string
  /** Begins with "Move". */
  label: string
  can(pane: Pane, tab: Tab): boolean
  go(pane: Pane, tab: Tab): void
}

const newPane = (id: string, words: string, side: PaneSide): Way => ({
  id: `new-pane-${id}`,
  label: `Move to a new pane ${words}`,
  can: ({ id: at, tabs }) => tabs.length > 1 && whyNoSplit(at, side) === null,
  go: ({ id: at }, tab) => {
    store().splitTab(at, tab.id, at, side)
    focusPane(store().activePaneId)
  },
})

const WAYS: Way[] = [
  { id: 'move-left', label: 'Move left', can: ({ tabs }, tab) => tabs[0] !== tab, go: (pane, tab) => moveTabBy(pane, tab, -1) },
  { id: 'move-right', label: 'Move right', can: ({ tabs }, tab) => tabs.at(-1) !== tab, go: (pane, tab) => moveTabBy(pane, tab, 1) },
  newPane('right', 'on the right', 'right'),
  newPane('below', 'below', 'under'),
  {
    id: 'next-pane',
    label: 'Move to the next pane',
    can: () => store().panes.length > 1,
    go: ({ id }, tab) => {
      const to = nextPane(id)
      store().moveTab(id, tab.id, to, Infinity)
      focusPane(to)
    },
  },
]

const onServer = (): boolean => store().adapter?.kind === 'remote'

/** Why this file cannot be opened in another window as well, or null. */
function whyNoWindow(path: NotePath | null): string | null {
  if (path === null) return 'There is no file in this tab.'
  if (!onServer()) {
    return 'Only for a vault on a server. Two windows with a folder, or with the notes of this browser, do not hear of each other.'
  }
  return linkTo(path) === null ? 'A link cannot hold this name.' : null
}

function openWindow(path: NotePath): void {
  const { dirty, saveNote, notes, pushToast } = store()
  // The other window reads it from the server, and hears of what is saved after that.
  if (dirty.has(path)) void saveNote(path)
  else if (!notes.has(path)) void saveDocument(path)
  const address = linkTo(path)!.replace(/^spacelink:\/\//, `${window.location.origin}${window.location.pathname}#/`)
  // With its opener: a window without one does not know the connection that was handed to this one (`remoteConnection.ts`).
  const opened = window.open(address, '_blank', 'popup,width=1000,height=800')
  // In the desktop app the window is made outside the page, which is not told.
  if (!opened && !('isTauri' in window)) {
    pushToast('The browser did not open another window. Allow it for this address, and try again.', 'info')
  }
}

/** A tab of the kinds that show a file. The path of a table is a folder. */
const fileOf = (tab: Tab): NotePath | null => (tab.kind === 'table' ? null : tab.path)

/** The pane that is used and its tab in front, for `what`. */
function here<Result>(what: (pane: Pane, tab: Tab) => Result): Result | undefined {
  const tab = store().activeTab()
  return tab ? what(store().activePane(), tab) : undefined
}

function command(id: string, title: string, can: Way['can'], go: Way['go'], section: CommandSpec['section'] = 'Navigation'): CommandSpec {
  return { id, title, section, enabled: () => here(can) === true, run: () => here(go) }
}

const commands = (): CommandSpec[] => [
  ...(['left', 'right', 'above', 'below'] as const).map((side) => {
    const beside = ({ id }: Pane): Pane | undefined => paneBeside(store().panes, id, side)
    const name = /t$/.test(side) ? `on the ${side}` : side
    return command(`nav:pane-${side}`, `Go to the pane ${name}`, (pane) => beside(pane) !== undefined, (pane) => focusPane(beside(pane)!.id))
  }),
  command('nav:pin-tab', 'Pin or unpin tab', () => true, (pane, tab) => store().togglePinTab(pane.id, tab.id)),
  ...WAYS.map(({ id, label, can, go }) => command(`nav:${id}`, label.replace('Move', 'Move tab'), can, go)),
  command('view:new-window', 'Open in new window', (_, tab) => whyNoWindow(fileOf(tab)) === null, (_, tab) => openWindow(fileOf(tab)!), 'View'),
]

function tabMenu(tab: Tab): ContextMenuItem[] {
  const pane = store().panes.find(({ tabs }) => tabs.includes(tab))
  if (!pane) return []
  const why = whyNoWindow(fileOf(tab))
  return [
    ...WAYS.filter(({ can }) => can(pane, tab)).map(({ id, label, go }) => ({ id, label, onSelect: () => go(pane, tab) })),
    {
      id: 'new-window',
      label: isNarrowViewport() && !onServer() ? 'Open in new window (for vaults on a server)' : 'Open in new window',
      disabled: why !== null,
      title: why ?? undefined,
      onSelect: () => openWindow(fileOf(tab)!),
    },
  ]
}

export const panes: Pack = { commands, tabMenu }
