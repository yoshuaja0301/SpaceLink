/**
 * Which session each tab of this browser is using.
 *
 * Signing in as somebody else ends the session it replaces, but not while
 * another tab still works with it. The tabs used to be asked, and one that was
 * busy, still opening its notes, or put to sleep by the browser did not answer
 * in time: it was signed out, with whatever was typed in it. So each tab writes
 * down what it uses instead, and nobody has to answer.
 *
 * An entry that is left behind by a tab the browser killed only means that one
 * session too many is kept.
 */
import { fingerprint } from './fingerprint'

const PREFIX = 'spacelink.tab.'

/** A session lasts this long and no longer, so an older entry names one that is over. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000

/**
 * This page's own entry. The name is new for every page and stored nowhere: a
 * duplicated tab starts with a copy of `sessionStorage`, and with a name out of
 * that, the two would write over each other's entry.
 */
const OWN = PREFIX + [...crypto.getRandomValues(new Uint32Array(3))].map((part) => part.toString(36)).join('')

/** The tokens in use here, and by how many vaults. One can be on its way in while another still is open. */
const held = new Map<string, number>()

/** The page has been put away, and may never be shown again. */
let hidden = false

/** Write this page's entry, or take it away when nothing is used. Returns whether storage took it. */
function writeOwn(): boolean {
  try {
    const sessions = hidden ? [] : [...held.keys()].map(fingerprint)
    // Written even when it goes again: where this page cannot write, nor can
    // the others, and then a missing entry says nothing.
    localStorage.setItem(OWN, JSON.stringify({ sessions, at: Date.now() }))
    if (sessions.length === 0) localStorage.removeItem(OWN)
    return true
  } catch {
    return false
  }
}

/** What a tab has written, as far as it can be trusted to be one. */
interface Entry {
  sessions?: unknown
  at?: unknown
}

/** The sessions the other tabs have written down. Entries past their time are dropped on the way. */
function usedByOthers(): Set<string> {
  const used = new Set<string>()
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(PREFIX) || key === OWN) continue
    let entry: Entry | null = null
    try {
      entry = JSON.parse(localStorage.getItem(key) ?? 'null') as Entry | null
    } catch {
      /* not an entry */
    }
    if (typeof entry?.at !== 'number' || !Array.isArray(entry.sessions) || Date.now() - entry.at > KEPT_MS) {
      localStorage.removeItem(key)
      continue
    }
    for (const session of entry.sessions) used.add(String(session))
  }
  return used
}

let watching = false
function watchPage(): void {
  if (watching || typeof window === 'undefined') return
  watching = true
  window.addEventListener('pagehide', () => {
    hidden = true
    writeOwn()
  })
  // Back out of the browser's back/forward cache, with the vault still open.
  window.addEventListener('pageshow', () => {
    if (!hidden) return
    hidden = false
    writeOwn()
  })
  try {
    usedByOthers()
  } catch {
    /* no storage, so nothing to tidy up in it */
  }
}

/** This tab uses the session `token` from now on. Returns how to say that it no longer does. */
export function holdSession(token: string): () => void {
  watchPage()
  held.set(token, (held.get(token) ?? 0) + 1)
  writeOwn()
  let released = false
  return () => {
    if (released) return
    released = true
    const left = held.get(token)! - 1
    if (left > 0) held.set(token, left)
    else held.delete(token)
    writeOwn()
  }
}

/**
 * Whether a tab of this browser, this one included, uses the session `token`.
 * True as well when that cannot be known: the answer decides whether the session
 * is ended, and a session too many is better than somebody's work refused.
 */
export function sessionInUse(token: string): boolean {
  if (held.has(token) || !writeOwn()) return true
  try {
    return usedByOthers().has(fingerprint(token))
  } catch {
    return true
  }
}
