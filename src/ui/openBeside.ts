/** SpaceLink — Ask and the living brain, side by side. */
import { useAppStore } from '../state/store'
import { isNarrowViewport } from './useNarrowLayout'

/**
 * Opens one of the two beside the pane that is active: in the one where it is
 * already, else in the next one, else in a new one. A phone shows one pane,
 * so there it comes to the front.
 */
export function openBeside(kind: 'ask' | 'brain'): void {
  const { panes, activePaneId, openView, splitPane, closeTab } = useAppStore.getState()
  if (isNarrowViewport()) return openView(kind)
  const others = panes.filter(({ id }) => id !== activePaneId)
  const there = others.find(({ tabs }) => tabs.some((tab) => tab.kind === kind)) ?? others[0]
  if (there) return openView(kind, { paneId: there.id })
  splitPane()
  const { panes: now, activePaneId: made } = useAppStore.getState()
  // Where there was no room for another pane.
  if (made === activePaneId) return openView(kind)
  // The new pane begins with a copy of the tab, which is on the screen already.
  const copy = now.find(({ id }) => id === made)!.tabs[0]!
  openView(kind, { paneId: made })
  closeTab(made, copy.id)
}
