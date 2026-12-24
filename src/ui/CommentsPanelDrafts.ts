/**
 * SpaceLink — what was typed for a comment and is not sent yet. The note
 * changes under the field, the panel goes for another one, the page is loaded
 * again: so it is kept here, in the storage of this browser tab, by file and
 * comment. It goes when it was sent, or when the field is empty.
 */
import { useSyncExternalStore } from 'react'

import { serverSays } from '../core/vault/remoteVault'
import { useAppStore } from '../state/store'
import type { NotePath } from '../types'

type Drafts = Record<NotePath, Record<string, string>>

/** What could not be stored lasts as long as the page. */
const notStored = new Map<string, Drafts>()
/** Of this vault and this person: a key or a token opens the same vault for somebody else. */
function vaultKey(): string {
  const { adapter, listsOf } = useAppStore.getState()
  return `spacelink.commentDrafts@${listsOf[0] ?? ''}|${serverSays(adapter).you?.id ?? ''}`
}

const listeners = new Set<() => void>()
let times = 0

function load(): Drafts {
  const key = vaultKey()
  try {
    return notStored.get(key) ?? (JSON.parse(sessionStorage.getItem(key) ?? '{}') as Drafts)
  } catch {
    return {}
  }
}

function keep(all: Drafts): void {
  const key = vaultKey()
  notStored.delete(key)
  try {
    if (Object.keys(all).length === 0) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify(all))
  } catch {
    notStored.set(key, all)
  }
  times += 1
  for (const listener of [...listeners]) listener()
}

/** Draws again when a draft is another. */
export const useDrafts = (): number =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => times,
  )

/** All drafts of a file, by their keys. */
export const draftsOf = (path: NotePath): Readonly<Record<string, string>> => load()[path] ?? {}

export const draftOf = (path: NotePath, key: string): string => load()[path]?.[key] ?? ''

export function setDraft(path: NotePath, key: string, text: string): void {
  const { [path]: here = {}, ...others } = load()
  const { [key]: _was, ...rest } = here
  const next = text === '' ? rest : { ...rest, [key]: text }
  keep(Object.keys(next).length === 0 ? others : { ...others, [path]: next })
}

/** Takes a draft away once it was sent, unless it says something else by now. */
export function forgetDraft(path: NotePath, key: string, sent: string): void {
  if (draftOf(path, key) === sent) setDraft(path, key, '')
}

// It goes along with a file that is renamed, alone or with its folder.
useAppStore.subscribe((state, before) => {
  if (state.renamed === before.renamed || !state.renamed) return
  const { from, to } = state.renamed
  const all = load()
  const moved = Object.entries(all).map(([path, drafts]): [NotePath, Record<string, string>] => [
    path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path,
    drafts,
  ])
  if (moved.some(([path]) => !(path in all))) keep(Object.fromEntries(moved))
})
