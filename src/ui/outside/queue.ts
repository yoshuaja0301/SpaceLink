/**
 * SpaceLink — the addresses from outside that are not answered yet, the one that
 * is being looked at first. They are kept for as long as this tab is, so that
 * signing in, or a reload for an update, brings back what somebody sent here and
 * what they have changed in it since.
 */
import { onAddress } from '../../core/startAddress'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'

/** What is in the dialog. A folder and a note not chosen yet are those the address asks for. */
export interface Edits {
  how: 'new' | 'add'
  name: string
  folder?: string
  path?: NotePath
  today: boolean
  text: string
  /** The address of the page, typed in the empty dialog. */
  url: string
  pictures: boolean
  /** A press on Save came to nothing, or nobody could say what came of it. */
  tried?: boolean
}

export interface Asked {
  /** Its own for as long as the page is there. */
  id: number
  raw: string
  /** Under which names the one it was shown to is known. Empty: whoever opens the next vault may have it. */
  whose?: readonly string[]
  /** It is somebody else's who has signed in here before, so it is not shown and nothing is said of it. */
  away?: boolean
  /** "Go on here" was pressed: it was meant for a vault of another name. */
  agreed?: boolean
  edits?: Edits
  /** The key of the text a phone shared that this is about. It is deleted once this is answered. */
  shared?: string
}

const KEY = 'spacelink.from-outside'
/** The one that is looked at, and one that waits: a page can send as many as it likes. */
const MOST = 2

/** A text that a phone has shared waits. Which one is found out when its turn comes. */
export const SHARED = '#/shared'

let count = 0
const isAsked = (one: unknown): one is Asked => typeof (one as Asked | null)?.raw === 'string'

function kept(): Asked[] {
  try {
    const list: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter(isAsked).map((one) => ({ ...one, id: (count += 1) })) : []
  } catch {
    return []
  }
}

let list: readonly Asked[] = kept()
const listeners = new Set<() => void>()

/** Without storage, or in one that is full, the list lasts as long as the page. */
function change(next: readonly Asked[]): void {
  list = next
  try {
    if (list.length > 0) sessionStorage.setItem(KEY, JSON.stringify(list))
    else sessionStorage.removeItem(KEY)
  } catch {
    /* it is still in `list` */
  }
  for (const tell of [...listeners]) tell()
}

export const asked = (): readonly Asked[] => list

export function add(raw: string): void {
  const here = list.filter(({ away }) => !away)
  const isFull = here.length >= MOST
  // The text itself is kept elsewhere, and comes when the others are answered.
  if (raw === SHARED && (isFull || here.some((one) => one.raw === SHARED && one.shared === undefined))) return
  if (!isFull) change([...list, { id: (count += 1), raw }])
  else useAppStore.getState().pushToast(raw.startsWith(SHARED) ? 'What you shared was not kept. Share it once more.' : 'Too many links at once. The last one was left out.')
}

/** Remember more about one of them. */
export const note = (id: number, more: Partial<Asked>): void => change(list.map((one) => (one.id === id ? { ...one, ...more } : one)))

/** One is answered. */
export const drop = (id: number): void => change(list.filter((one) => one.id !== id))

/** Whether it was shown to somebody else than the one who is `here`. */
export const isAnothers = ({ whose = [] }: Asked, here: readonly string[]): boolean => whose.length > 0 && !whose.some((name) => here.includes(name))

/** Say of all of them whose they are, and whether that one is here now. */
export function sortOut(here: readonly string[]): void {
  const next = list.map((one) => {
    const whose = one.whose ?? (here.length > 0 ? here : undefined)
    const away = isAnothers({ ...one, whose }, here)
    return whose === one.whose && away === (one.away ?? false) ? one : { ...one, whose, away }
  })
  if (next.some((one, at) => one !== list[at])) change(next)
}

/** Be told of every change. Returns the way to stop. */
export function onAsked(tell: () => void): () => void {
  listeners.add(tell)
  return () => void listeners.delete(tell)
}

/** Test seam: as after a reload of the page, with the storage as it is. */
export function readAgain(): void {
  list = kept()
}

// From the first line of the app on, and not only once a vault is open: an
// address is taken out of the bar at once, and a reload while a slow server is
// still answering would lose it.
onAddress(add)
