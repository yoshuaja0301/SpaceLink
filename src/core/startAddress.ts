/**
 * SpaceLink — the address the app was opened with, `#/new?text=…`: taken out of
 * the address bar at once, and kept until somebody asks. Nothing is read here;
 * a page that shows the app in a frame of its own is not listened to at all.
 */
export const ADDRESS_EVENT = 'spacelink:address'

/** Those nobody has heard yet, the oldest first. A page can send as many as it likes. */
const waiting: string[] = []
const MOST = 10
let listener: ((raw: string) => void) | null = null
let safe = false

function hear(raw: unknown): void {
  if (typeof raw !== 'string' || raw === '') return
  if (listener) listener(raw)
  else if (waiting.length < MOST) waiting.push(raw)
}

function isFramed(): boolean {
  try {
    return window.top !== window.self
  } catch {
    return true
  }
}

/** Take a `#/…` address out of the address bar. Called first in main.tsx. In a frame nobody is told of it. */
export function takeStartAddress(): void {
  const framed = isFramed()
  const take = (): void => {
    const { hash, pathname, search } = window.location
    // A heading of a note is `#its-name`, which has no `/`.
    if (!hash.startsWith('#/')) return
    try {
      window.history.replaceState(window.history.state, '', pathname + search)
    } catch {
      /* it stays in the bar, and a reload asks once more */
    }
    if (!framed) hear(hash)
  }
  safe = !framed && /^#\/safe(?:\?|$)/.test(window.location.hash)
  take()
  window.addEventListener('hashchange', take)
  // The desktop app is given one by the system and says it so.
  if (!framed) window.addEventListener(ADDRESS_EVENT, (event) => hear((event as CustomEvent<unknown>).detail))
}

/** The one that waits, and every later one. Returns the way to stop. */
export function onAddress(tell: (raw: string) => void): () => void {
  listener = tell
  for (const raw of waiting.splice(0)) tell(raw)
  return () => {
    if (listener === tell) listener = null
  }
}

/** `#/safe` came at the start of this window. Read before a look is put on. */
export const startedSafe = (): boolean => safe
