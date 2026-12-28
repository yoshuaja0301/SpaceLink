/**
 * SpaceLink — what is open and where, taken down and brought back.
 *
 * The panes, their tabs and the sidebars are in the store; the sizes of the
 * panes and the tab of the right sidebar are with the parts that show them.
 */
import { MAX_COLUMNS, columnsOf } from '../core/panes'
import { unsavedDocuments } from '../state/documents'
import { atMost, newId, useAppStore } from '../state/store'
import type { NotePath, Pane, Tab, WorkspaceLayout } from '../types'
import { NOTHING_FOLDED, foldedPanels, setFoldedPanels } from './foldedPanels'
import { loadRightSidebarTab, openRightSidebarTab } from './RightSidebar'
import { isNarrowViewport } from './useNarrowLayout'
import { loadPaneHeights, loadPaneSizes, setPaneSizes } from './Workspace'

/** How long opening one waits for a vault that does not answer, in ms. What is not saved by then stays open. */
const SAVE_MS = 5_000

export function currentLayout(): WorkspaceLayout {
  const state = useAppStore.getState()
  const heights = loadPaneHeights(state.panes.length)
  const folded = foldedPanels()
  return {
    panes: state.panes.map(({ tabs, activeTabId, under }) => ({
      tabs: tabs.map(({ id: _, ...tab }) => tab),
      active: Math.max(0, tabs.findIndex((tab) => tab.id === activeTabId)),
      ...(under && { under }),
    })),
    activePane: Math.max(0, state.panes.findIndex((pane) => pane.id === state.activePaneId)),
    widths: loadPaneSizes(state.panes.length),
    ...(heights.length > 0 && state.panes.some(({ under }) => under) && { heights }),
    sidebar: { panel: state.sidebarPanel ?? folded.left, width: state.sidebarWidth },
    rightSidebar: { open: state.rightSidebarOpen || folded.right, width: state.rightSidebarWidth, tab: loadRightSidebarTab() },
  }
}

/** A tab of a file. Those of a folder or of the whole vault are always there to show. */
const fileOf = ({ kind, path }: Pick<Tab, 'kind' | 'path'>): NotePath | null => (kind === 'table' ? null : path)

/**
 * Show `layout` in place of what is open. What is unsaved is saved first, and a
 * tab whose text could not be saved stays, in the first pane. Resolves to how
 * many files of the layout are no longer in the vault: their tabs are left out.
 */
export async function openLayout(layout: WorkspaceLayout): Promise<number> {
  const { vaultEpoch, saveAll } = useAppStore.getState()
  await atMost(SAVE_MS, saveAll())
  const state = useAppStore.getState()
  // Another vault was opened meanwhile, and the layout is not of that one.
  if (state.vaultEpoch !== vaultEpoch) return 0

  const there = new Set([...state.notes.keys(), ...state.attachments.map((file) => file.path)])
  const gone = new Set<NotePath>()
  const panes: Pane[] = columnsOf(layout.panes).slice(0, MAX_COLUMNS).flat().map((pane) => {
    const tabs: Tab[] = []
    let front: string | null = null
    pane.tabs.forEach((entry, index) => {
      const path = fileOf(entry)
      if (path !== null && !there.has(path)) return void gone.add(path)
      const tab = { ...entry, id: newId('tab') }
      tabs.push(tab)
      if (index === pane.active) front = tab.id
    })
    if (tabs.length === 0) tabs.push({ id: newId('tab'), kind: 'note', path: null, mode: 'edit', pinned: false })
    return { id: newId('pane'), tabs, activeTabId: front ?? tabs[0]!.id, ...(pane.under && { under: true }) }
  })
  if (panes.length === 0) return 0

  const unsaved = new Set([...state.dirty, ...unsavedDocuments().map(({ path }) => path)])
  const shown = new Set(panes.flatMap((pane) => pane.tabs.map(fileOf)))
  for (const tab of state.panes.flatMap((pane) => pane.tabs)) {
    const path = fileOf(tab)
    if (path === null || !unsaved.has(path) || shown.has(path)) continue
    shown.add(path)
    panes[0]!.tabs.push(tab)
  }

  useAppStore.setState({ panes, activePaneId: (panes[layout.activePane] ?? panes[0]!).id })
  const fits = (sizes: number[] = []): number[] => (sizes.length === panes.length ? sizes : [])
  setPaneSizes(fits(layout.widths), fits(layout.heights))
  // On a narrow screen the sidebars lie over the note.
  if (!isNarrowViewport()) {
    const { sidebar, rightSidebar } = layout
    openRightSidebarTab(rightSidebar.tab)
    state.setSidebarWidth(sidebar.width)
    state.setRightSidebarWidth(rightSidebar.width)
    useAppStore.setState({ sidebarPanel: sidebar.panel, rightSidebarOpen: rightSidebar.open })
    // One that the layout has closed is not to come back with those that were folded before.
    setFoldedPanels(NOTHING_FOLDED)
  }
  return gone.size
}
