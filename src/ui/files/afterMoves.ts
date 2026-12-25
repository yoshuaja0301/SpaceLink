/**
 * SpaceLink — what follows a file with another name in rounds of its own, a
 * moment after the last one: the canvases and the bases.
 */
import type { FolderMove } from '../../core/bases/relink'
import { renamesSettled, useAppStore, whenMoved } from '../../state/store'
import type { NotePath } from '../../types'

type Moved = { from: NotePath; to: NotePath; joined: boolean }
type FollowAll = (moves: readonly Moved[], folders: readonly FolderMove[]) => Promise<void>

/** A folder is moved a file at a time; this long after the last one they are looked through. */
const REST_MS = 300

const store = () => useAppStore.getState()

/* ---- telling of a folder --------------------------------------------------- */

type FolderListener = (from: string, to: string) => void
const listeners = new Set<FolderListener>()

/** Told once a folder has another name or place. The files in it are told of by `whenMoved`, each by itself. */
export function whenFolderMoved(listener: FolderListener): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function sayFolderMoved(from: string, to: string): void {
  for (const listener of [...listeners]) listener(from, to)
}

/* ---- the rounds ------------------------------------------------------------ */

/** How many have something to follow, or are at it. */
let busy = 0
const waiting: (() => void)[] = []

/** Once everything that was told of has been followed. */
export const allFollowed = (): Promise<void> => (busy === 0 ? Promise.resolve() : new Promise((resolve) => waiting.push(resolve)))

function setBusy(is: boolean): void {
  busy += is ? 1 : -1
  if (busy === 0) for (const go of waiting.splice(0)) go()
}

/** `fetch` gives what follows, and is only asked where `isNeeded`. Returns the way to stop. */
export function followInRounds(isNeeded: () => boolean, fetch: () => Promise<FollowAll>, sorry: string): () => void {
  let moves: Moved[] = []
  let folders: FolderMove[] = []
  let vault = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let isBusy = false
  // One round at a time, or two would change the same file at once.
  let round = Promise.resolve()

  const follow = async (): Promise<void> => {
    try {
      if (store().vaultEpoch === vault && moves.length + folders.length > 0 && isNeeded()) {
        const followAll = await fetch()
        await renamesSettled()
        // Everything until now, and not only what was there when the round was asked for: what a file
        // was called in between can only be told from all of its names.
        const [these, those] = [moves, folders]
        moves = []
        folders = []
        if (store().vaultEpoch === vault) await followAll(these, those)
      } else {
        moves = []
        folders = []
      }
    } catch {
      moves = []
      folders = []
      store().pushToast(sorry, 'error')
    }
    // What came during this round has one of its own behind it.
    if (isBusy && timer === undefined && moves.length + folders.length === 0) setBusy((isBusy = false))
  }
  const heard = (tell: () => void): void => {
    const { vaultEpoch } = store()
    if (vault !== vaultEpoch) {
      moves = []
      folders = []
      vault = vaultEpoch
    }
    tell()
    if (!isBusy) setBusy((isBusy = true))
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      round = round.then(follow)
    }, REST_MS)
  }
  const stops = [
    whenMoved((from, to, joined) => heard(() => moves.push({ from, to, joined }))),
    whenFolderMoved((from, to) => heard(() => folders.push({ from, to }))),
  ]
  return () => {
    stops.forEach((stop) => stop())
    clearTimeout(timer)
    if (isBusy) setBusy((isBusy = false))
  }
}
