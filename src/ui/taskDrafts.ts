/**
 * SpaceLink — what was typed about a task and is not saved yet.
 *
 * An answer is typed on a board that changes under it: the card moves, the tab
 * is closed, the page is loaded again. So what is typed is not in the field but
 * here, by task, and in the storage of this browser tab. It goes when it has
 * been saved, or when the person says so.
 */
import { useSyncExternalStore } from 'react'

import { useAppStore } from '../state/store'
import type { NotePath } from '../types'

export type DraftKind = 'answer' | 'result'
export interface Draft {
  path: NotePath
  /** For when the task itself is gone. */
  title: string
  kind: DraftKind
  text: string
}

const listeners = new Set<() => void>()
/** What could not be stored lasts as long as the page. */
const notStored = new Map<string, string>()

const keyOf = (list: string): string => `spacelink.${list}@${useAppStore.getState().listsOf[0] ?? ''}`

function read(key: string): string | null {
  const here = notStored.get(key)
  if (here !== undefined) return here
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null): void {
  notStored.delete(key)
  try {
    if (value === null) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, value)
  } catch {
    if (value !== null) notStored.set(key, value)
  }
}

let raw: string | null = null
let drafts: readonly Draft[] = []

/** The same list for as long as nothing was typed. */
function draftsHere(): readonly Draft[] {
  const now = read(keyOf('taskDrafts'))
  if (now === raw) return drafts
  raw = now
  try {
    drafts = JSON.parse(now ?? '[]') as Draft[]
  } catch {
    drafts = []
  }
  return drafts
}

function keep(next: readonly Draft[]): void {
  write(keyOf('taskDrafts'), next.length === 0 ? null : JSON.stringify(next))
  listeners.forEach((tell) => tell())
}

function subscribe(tell: () => void): () => void {
  listeners.add(tell)
  // Another vault has drafts of its own.
  const stop = useAppStore.subscribe((state, before) => state.listsOf !== before.listsOf && tell())
  return () => {
    listeners.delete(tell)
    stop()
  }
}

export const useDrafts = (): readonly Draft[] => useSyncExternalStore(subscribe, draftsHere)

export const draftOf = (all: readonly Draft[], path: NotePath, kind: DraftKind): string =>
  all.find((draft) => draft.path === path && draft.kind === kind)?.text ?? ''

/** Empty text takes the draft away. */
export function setDraft(path: NotePath, title: string, kind: DraftKind, text: string): void {
  const others = draftsHere().filter((draft) => draft.path !== path || draft.kind !== kind)
  keep(text === '' ? others : [...others, { path, title, kind, text }])
}

/** Takes a draft away once it is saved, unless it says something else by now. */
export function forgetDraft(path: NotePath, title: string, kind: DraftKind, saved: string): void {
  if (draftOf(draftsHere(), path, kind) === saved) setDraft(path, title, kind, '')
}

// What was typed goes with the task when that is renamed or moved, alone or with its folder.
useAppStore.subscribe((state, before) => {
  if (state.renamed === before.renamed || !state.renamed) return
  const { from, to } = state.renamed
  const moved = draftsHere().map((draft) =>
    draft.path === from
      ? { ...draft, path: to }
      : draft.path.startsWith(`${from}/`)
        ? { ...draft, path: to + draft.path.slice(from.length) }
        : draft,
  )
  if (moved.some((draft, nth) => draft !== drafts[nth])) keep(moved)
  const form = read(keyOf(`taskForm:${from}`))
  if (form === null) return
  write(keyOf(`taskForm:${to}`), form)
  write(keyOf(`taskForm:${from}`), null)
})

/** What the form held for a task, or for a new one, when it went without being saved or closed. */
export function formDraft<Kept>(path: NotePath | undefined): Kept | null {
  try {
    return JSON.parse(read(keyOf(`taskForm:${path ?? ''}`)) ?? 'null') as Kept | null
  } catch {
    return null
  }
}

export const keepForm = (path: NotePath | undefined, kept: unknown): void =>
  write(keyOf(`taskForm:${path ?? ''}`), kept === null ? null : JSON.stringify(kept))
