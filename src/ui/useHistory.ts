/**
 * SpaceLink — whether this vault keeps a history, and whether it is working.
 *
 * Part of the first download: the shell asks it before it shows a button, and
 * before it says that something cannot be undone. The lists and the undo
 * itself are fetched when they are first needed.
 */
import { useEffect, useSyncExternalStore } from 'react'

import { useAppStore } from '../state/store'
import type { Actor, HistoryState, NotePath, VaultHistory } from '../types'

/** The server keeps no copy of a bigger file (`MAX_KEPT_BYTES`). */
const MOST_KEPT_BYTES = 8 * 1024 * 1024
/** How often the server is asked whether it still keeps the history. */
const CHECK_MS = 5 * 60_000

/** The history of the open vault, if it keeps one. */
export const historyHere = (): VaultHistory | null => useAppStore.getState().adapter?.history ?? null

const listeners = new Set<() => void>()
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** What the server last said of the history; null for a vault without one. */
export function useHistoryState(): HistoryState | null {
  const history = useAppStore((state) => state.adapter?.history)
  return useSyncExternalStore(subscribe, () => history?.state ?? null)
}

/**
 * Follow whether the history works, for as long as the app is open. The server
 * says nothing by itself when it stops, a full disk above all, and the reader
 * would go on believing that everything can be undone.
 */
export function useHistoryChecks(): void {
  const history = useAppStore((state) => state.adapter?.history)
  useEffect(() => {
    if (!history) return undefined
    const check = (): void => {
      // Not reachable: said elsewhere, and what it said last still holds.
      if (document.visibilityState !== 'hidden') void history.check().then(() => listeners.forEach((tell) => tell()), () => {})
    }
    // Null: the connection was away, and the server may be another one by now.
    const stop = history.watch((news) => news === null && check())
    const timer = setInterval(check, CHECK_MS)
    document.addEventListener('visibilitychange', check)
    return () => {
      stop()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [history])
}

/**
 * The last sentence of a question before something is deleted. `size` is that of
 * the biggest file that goes, in bytes: undefined when nobody knows it, and then
 * nothing is promised. `many`: more than one file goes.
 */
export function undoSentence(size: number | undefined, many = false): string {
  const kept = historyHere()?.state.working === true && size !== undefined && size <= MOST_KEPT_BYTES
  if (!kept) return 'This cannot be undone.'
  return `You can bring ${many ? 'them' : 'it'} back from the history.`
}

/** How big a file is; undefined when this window does not know. */
export function sizeOf(path: NotePath): number | undefined {
  const { notes, attachments } = useAppStore.getState()
  const text = notes.get(path)?.content
  // No character takes more than three bytes, so most notes need not be counted.
  if (text !== undefined) return text.length * 3 <= MOST_KEPT_BYTES ? text.length : new TextEncoder().encode(text).length
  // 0 stands for "not told": a file another device has just made.
  return attachments.find((file) => file.path === path)?.size || undefined
}

/** What the undo dialog is opened for. */
export interface UndoRequest {
  /** Only these changes: a group of the Changes tab. Without it the reader chooses. */
  group?: {
    actor: Actor
    session?: string
    /** When the first of them was made. */
    from: number
    ids: string[]
    /** `ids` may be a part of what was done in that sitting, and all of it is meant. */
    whole: boolean
  }
}

export const UNDO_EVENT = 'spacelink:undo-changes'
/** Open the undo dialog. The pack listens for this. */
export const askToUndo = (request: UndoRequest = {}): void =>
  void window.dispatchEvent(new CustomEvent(UNDO_EVENT, { detail: request }))
