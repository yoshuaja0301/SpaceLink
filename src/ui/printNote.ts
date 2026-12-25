/**
 * SpaceLink — the open note on paper, or as a PDF: the print window of the
 * browser does both. What is hidden on paper is in `styles/tools.css`.
 */
import { useAppStore } from '../state/store'
import type { Tab } from '../types'
import { isPrinting, setPrinting } from './printNoteState'
import { isReadingPictures } from './useRenderContext'

/** How long what is in the note may take before it is printed without that. */
const WAIT_MS = 5000

const frame = (): Promise<unknown> => new Promise((resolve) => requestAnimationFrame(resolve))

/** Says that it is on its way: a file, a base or a canvas in the note. */
const COMING = '.view-loading, .file-message, .base-empty, .base-notice'

/** Whether all in the note is there: pictures, mathematics with its letters, notes, files, bases and canvases. */
function isDrawn(): boolean {
  // An empty note has no `.markdown-preview` in it.
  const page = document.querySelector('.pane.is-active .preview-host')
  if (page === null || isReadingPictures() || document.fonts?.status === 'loading' || page.querySelector('.math-pending, .is-coming')) return false
  const pictures = [...page.querySelectorAll('img')]
  // A browser fetches these only near the screen.
  for (const picture of pictures) if (picture.getAttribute('loading') === 'lazy') picture.setAttribute('loading', 'eager')
  if (!pictures.every(({ complete }) => complete)) return false
  for (const place of page.querySelectorAll('.live-embed[data-kind]')) {
    if (!place.parentElement!.closest('.live-embed') && !place.querySelector('.live-embed-body')?.hasChildNodes()) return false
  }
  return ![...page.querySelectorAll(COMING)].some((one) => one.matches('.view-loading') || one.textContent === 'Loading…')
}

/**
 * The tab as it was before it became the reading view. `goBack` gives it that view
 * again, unless it was given another one meanwhile; `goBackLater` does that once
 * the print window is closed.
 */
function remember({ id, mode }: Tab): { goBack(): void; goBackLater(): void } {
  const isRead = (): boolean =>
    useAppStore.getState().panes.some(({ tabs }) => tabs.some((tab) => tab.id === id && tab.mode === 'preview'))
  const stop = (): void => {
    unsubscribe()
    window.removeEventListener('afterprint', goBack)
    window.removeEventListener('click', onUse, true)
    window.removeEventListener('keydown', onUse, true)
  }
  let isLeft = false
  const unsubscribe = useAppStore.subscribe(() => {
    if (isRead()) return
    isLeft = true
    stop()
  })
  const goBack = (): void => {
    stop()
    if (isLeft) return
    isLeft = true
    // In its own tab, which may not be the open one any more.
    useAppStore.setState(({ panes }) => ({
      panes: panes.map((pane) => ({ ...pane, tabs: pane.tabs.map((tab) => (tab.id === id ? { ...tab, mode } : tab)) })),
    }))
  }
  // After what the click or the key does by itself: it may choose a view.
  const onUse = (event: Event): void => {
    if (!(event as KeyboardEvent).repeat) setTimeout(goBack)
  }
  const goBackLater = (): void => {
    if (isLeft) return
    // On a phone it is told while the pages are still to be drawn. There, and where
    // it is never told, whoever clicks or types in the app has left the print window.
    if (window.matchMedia?.('(pointer: coarse)').matches !== true) window.addEventListener('afterprint', goBack)
    window.addEventListener('click', onUse, true)
    window.addEventListener('keydown', onUse, true)
  }
  return { goBack, goBackLater }
}

export async function printNote(): Promise<void> {
  const { activeTab, setViewMode, pushToast } = useAppStore.getState()
  const tab = activeTab()
  // Asked for twice, it is one print window.
  if (!tab || isPrinting()) return
  // The editor draws only the lines in view, and so would the paper.
  setViewMode('preview')
  const { goBack, goBackLater } = remember(tab)
  const isHere = (): boolean => activeTab()?.id === tab.id && activeTab()?.mode === 'preview'

  const until = Date.now() + WAIT_MS
  let isWhole = false
  setPrinting(true)
  try {
    // What has just been read is put in with the next drawing, and may ask for more.
    for (let calm = 0; calm < 2 && isHere() && Date.now() < until; ) {
      await frame()
      calm = isDrawn() ? calm + 1 : 0
      isWhole = calm === 2
    }
  } finally {
    setPrinting(false)
  }

  if (!isHere()) {
    goBack()
    return pushToast('Not printed: you left the note before all in it was loaded.', 'info')
  }
  goBackLater()
  try {
    // In the desktop app on macOS this is a promise, and a refusal comes with it.
    await (window.print() as unknown)
  } catch {
    goBack()
    return pushToast('The print window could not be opened. Nothing was printed.', 'error')
  }
  if (!isWhole) pushToast('Something in this note was not loaded yet, and is missing on paper. Print it again to have it whole.', 'info')
}
