/**
 * SpaceLink — opens a note at a line: a search hit, a backlink, a checkbox.
 *
 * The editor and the reading view are told by a window event
 * (`spacelink:reveal-line`, see docs/CONTRACTS.md). One that shows the note
 * already hears it at once. One that has to be drawn first hears nothing, and
 * the first note of a session waits for the editor itself to be loaded. So it
 * is said once more as soon as the note is on the screen.
 */
import { useAppStore } from '../state/store'
import type { OpenOptions } from '../state/store'
import type { NotePath } from '../types'

/** How long a note may take to come to the screen, in ms: the editor over a slow connection. */
const LOADING = 30_000

/** Only the line asked for last is waited for. */
let latest = 0

/** Whether the note is there to be told: false while it is loading, null when the reader went elsewhere. */
function isDrawn(path: NotePath): boolean | null {
  const { activePaneId, activeTab } = useAppStore.getState()
  const tab = activeTab()
  if (tab?.kind !== 'note' || tab.path !== path) return null
  // Side by side, the preview is there long before the editor is.
  const view = tab.mode === 'preview' ? '.markdown-preview' : '.cm-editor'
  return document.querySelector(`[data-pane-id="${activePaneId}"] ${view}`) !== null
}

/** `line` counts from 1. */
export function openAtLine(path: NotePath, line: number, options?: OpenOptions): void {
  const request = (latest += 1)
  // The views count from 0.
  const detail = { path, line: line - 1 }
  const reveal = (): void => void window.dispatchEvent(new CustomEvent('spacelink:reveal-line', { detail }))
  const { openPath } = useAppStore.getState()
  if (options) openPath(path, options)
  else openPath(path)
  reveal()

  const until = Date.now() + LOADING
  const again = (): void => {
    const drawn = request === latest ? isDrawn(path) : null
    if (drawn) reveal()
    else if (drawn === false && Date.now() < until) setTimeout(again, 50)
  }
  setTimeout(again, 0)
}
