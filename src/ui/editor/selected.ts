/**
 * SpaceLink — how much is selected in each editor, for the status bar.
 *
 * The bar is on screen from the first frame and the editor is fetched later, so
 * this holds no code of CodeMirror: the editor says what is selected
 * (`setSelected`), and the bar listens (`useSelected`).
 */
import { useSyncExternalStore } from 'react'

import { countWords } from '../../core/markdown/parse'

export interface Selected {
  /** Counted as the words of the note are, over all pieces. */
  words: number
  /** How many pieces are selected, for more than one cursor. */
  pieces: number
}

const selected = new Map<string, Selected>()
const listeners = new Set<() => void>()

/**
 * The texts that are selected in the editor of a pane. None, or only empty
 * ones, is nothing; so is the end of the editor, which says it with `[]`.
 * Counting reads all of it: call it after a pause and not for every key.
 */
export function setSelected(paneId: string, texts: readonly string[]): void {
  const pieces = texts.filter((text) => text !== '')
  const before = selected.get(paneId)
  if (pieces.length === 0) {
    if (!selected.delete(paneId)) return
  } else {
    const words = pieces.reduce((sum, text) => sum + countWords(text), 0)
    if (before?.words === words && before.pieces === pieces.length) return
    selected.set(paneId, { words, pieces: pieces.length })
  }
  listeners.forEach((tell) => tell())
}

function subscribe(tell: () => void): () => void {
  listeners.add(tell)
  return () => void listeners.delete(tell)
}

/** What is selected in the editor of this pane; null for nothing. */
export const useSelected = (paneId: string): Selected | null =>
  useSyncExternalStore(subscribe, () => selected.get(paneId) ?? null)
