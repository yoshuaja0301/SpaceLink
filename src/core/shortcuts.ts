/** SpaceLink — the keys somebody chose for a command, on this device. What may be chosen is settled where it is. */
import { useSyncExternalStore } from 'react'

/** Command id -> 'Mod+Shift+J', or '' for none. */
export type OwnShortcuts = Readonly<Record<string, string>>

const KEY = 'spacelink.shortcuts'
/** A letter alone would run its command while somebody writes. An accent that waits for its letter, or `Shift` as the key, runs nothing. */
const KEYS =
  /^(?:(?=(?:Mod|Alt)\+)(?:Mod\+)?(?:Alt\+)?(?:Shift\+)?(?!(?:Mod|Alt|Shift|Control|Ctrl|Meta|AltGraph|CapsLock|Dead|Process|Unidentified)$)(?:[^\s+]{1,20}|\+)|(?:Shift\+)?F(?:[1-9]|1\d|2[0-4]))$/

const mayBeKept = (keys: string): boolean => keys === '' || KEYS.test(keys)

/** What is stored, without anything odd: it can be written by hand, or by another version. */
function parse(raw: string | null): OwnShortcuts {
  const own = new Map<string, string>()
  try {
    const stored: unknown = JSON.parse(raw ?? '{}')
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {}
    const usedBy = new Map<string, string>()
    for (const [id, keys] of Object.entries(stored)) {
      if (typeof keys !== 'string' || !mayBeKept(keys)) continue
      // Keys run one command: the one that got them last.
      const other = keys === '' ? undefined : usedBy.get(keys.toLowerCase())
      if (other !== undefined) own.set(other, '')
      usedBy.set(keys.toLowerCase(), id)
      own.set(id, keys)
    }
  } catch {
    return {}
  }
  // Not one by one: a command called `__proto__` is a name here like any other.
  return Object.fromEntries(own)
}

let last: { raw: string | null; own: OwnShortcuts } = { raw: null, own: {} }
function load(): OwnShortcuts {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(KEY)
  } catch {
    // Storage is refused here: the presets.
  }
  if (raw !== last.raw) last = { raw, own: parse(raw) }
  return last.own
}

const listeners = new Set<() => void>()
function listen(listener: () => void): () => void {
  // Without a key everything was cleared.
  const other = (event: StorageEvent): void => void ((event.key === KEY || event.key === null) && listener())
  window.addEventListener('storage', other)
  listeners.add(listener)
  return () => {
    window.removeEventListener('storage', other)
    listeners.delete(listener)
  }
}

export const useShortcuts = (): OwnShortcuts => useSyncExternalStore(listen, load)

/** `null`: the preset again. False when it could not be kept, and then nothing has changed. */
export function saveShortcut(id: string, keys: string | null): boolean {
  if (keys !== null && !mayBeKept(keys)) return false
  const others = Object.entries(load()).filter(([other]) => other !== id)
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(keys === null ? others : [...others, [id, keys]])))
  } catch {
    return false
  }
  for (const listener of [...listeners]) listener()
  return true
}

/** The keys of a command: its own, else its preset. */
export const shortcutOf = (id: string, preset: string | undefined, own: OwnShortcuts): string | undefined =>
  (Object.hasOwn(own, id) ? own[id] : preset) || undefined
