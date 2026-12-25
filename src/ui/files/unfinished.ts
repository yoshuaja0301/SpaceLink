/**
 * SpaceLink — a folder on its way to another place, kept in this browser from
 * before the first of its files is moved until all that names them has followed.
 *
 * The links follow once, after the last file. A page that is closed before that,
 * or left for another vault, had left every link to what was moved as it was.
 * Now they follow when the vault is opened again. What was moved is told from
 * where the files are by then, so nothing has to be kept for each of them.
 */
import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import type { VaultNames } from '../../core/vaultLists'
import { dirname, linksFollow, sayMoved, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { allFollowed, sayFolderMoved } from './afterMoves'

interface Kept {
  from: string
  to: string
  /** What was in it, from the folder on: `/Plan.md`. */
  files: string[]
  /** The window that moves it, and when it last said so. */
  by: string
  at: number
  /** Not all of it could be moved: it is kept so that the rest may go there too. `told`: all that names the others has followed. */
  part?: 'following' | 'told'
}

const me = `${Date.now()}-${Math.random()}`
/** Without locks: a window that has not said so for this long is gone. A hidden one may say so only once a minute. */
const ALIVE_MS = 70_000
const SIGN_MS = 10_000
/** A window that has only begun may not have its lock yet. */
const BEGIN_MS = 2_000

const store = () => useAppStore.getState()
const lockOf = (window: string): string => `spacelink-moves ${window}`
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function load(names: VaultNames): Kept[] {
  return loadVaultList('moves', names).flatMap((entry) => {
    try {
      const kept = JSON.parse(entry) as Kept
      return typeof kept.from === 'string' && typeof kept.to === 'string' && Array.isArray(kept.files) ? [kept] : []
    } catch {
      return []
    }
  })
}

/** Keep `next` in the place of what is kept of the same move, or nothing. */
function keep(names: VaultNames, { from, to }: Pick<Kept, 'from' | 'to'>, next: Kept | null): void {
  const others = load(names).filter((kept) => kept.from !== from || kept.to !== to)
  saveVaultList('moves', names, [...others, ...(next ? [next] : [])].map((kept) => JSON.stringify(kept)))
}

/** The moves this window is at, and the vault each is in. */
const running = new Map<Kept, VaultNames>()
const isRunning = ({ from, to }: Kept): boolean => [...running.keys()].some((one) => one.from === from && one.to === to)
let sign: ReturnType<typeof setInterval> | undefined
let hasLock = false

const ask = (event: BeforeUnloadEvent): void => {
  event.preventDefault()
  event.returnValue = ''
}

function begin(names: VaultNames, kept: Kept): void {
  if (!hasLock) {
    hasLock = true
    // As long as this page is there, however it goes.
    void navigator.locks?.request(lockOf(me), () => new Promise(() => {})).catch(() => {})
  }
  if (running.size === 0) window.addEventListener('beforeunload', ask)
  running.set(kept, names)
  keep(names, kept, kept)
  sign ??= setInterval(() => {
    for (const [one, of] of running) keep(of, one, Object.assign(one, { at: Date.now() }))
  }, SIGN_MS)
}

function end(names: VaultNames, kept: Kept, next: Kept | null): void {
  running.delete(kept)
  if (running.size === 0) {
    window.removeEventListener('beforeunload', ask)
    clearInterval(sign)
    sign = undefined
  }
  // Somebody goes on with it already.
  if (!isRunning(kept)) keep(names, kept, next)
}

/** Whether this very move was begun and could not be finished: then what is there already is no stranger. */
export const isUnfinished = (from: string, to: string): boolean => load(store().listsOf).some((kept) => kept.from === from && kept.to === to && kept.part)

const goOn = ({ from, to }: Kept): string => (dirname(from) === dirname(to) ? 'Give the folder that name again to go on.' : 'Move the folder there again to go on.')
const partly = ({ from, to, files }: Kept): string => `${files.length - leftOf({ from, files }).length} of ${files.length} files are in "${to}"`

const allPaths = (): Set<NotePath> => new Set([...store().notes.keys(), ...store().attachments.map((file) => file.path)])

/** Those that are still where they were. */
function leftOf({ from, files }: Pick<Kept, 'from' | 'files'>): string[] {
  const there = allPaths()
  return files.filter((file) => there.has(from + file))
}

/**
 * `move` each file of a folder, with this kept of it. Whether all of it is there;
 * what is not has been said.
 */
export async function movingFolder(from: string, to: string, files: readonly NotePath[], move: (path: NotePath) => Promise<unknown>): Promise<boolean> {
  const { vaultEpoch, listsOf, moveTogether, pushToast } = store()
  const isHere = (): boolean => store().vaultEpoch === vaultEpoch
  const kept: Kept = { from, to, files: files.map((path) => path.slice(from.length)), by: me, at: Date.now() }
  if (kept.files.length > 0) begin(listsOf, kept)
  let left: string[] = []
  try {
    await moveTogether(async () => {
      // One that fails says so itself, and the others are moved.
      for (const file of kept.files) if (isHere()) await move(from + file)
      if (!isHere()) return
      left = leftOf(kept)
      if (left.length === 0) sayFolderMoved(from, to)
    })
  } finally {
    // In another vault now: this one's links are as they were until it is opened again.
    if (!isHere()) end(listsOf, kept, kept)
    else if (left.length === kept.files.length) end(listsOf, kept, null)
    else void allFollowed().then(() => end(listsOf, kept, !isHere() ? kept : left.length > 0 ? { ...kept, part: 'told' } : null))
  }
  if (!isHere()) {
    pushToast(`Another vault was opened while "${from}" was on its way. Open that vault again, and the links to it will follow.`, 'error')
    return false
  }
  if (left.length === 0) return true
  if (left.length === kept.files.length) return false
  keep(listsOf, kept, Object.assign(kept, { part: 'following' }))
  pushToast(`${partly(kept)} now. ${left.length} could not be moved. ${goOn(kept)}`, 'error')
  return false
}

async function isAtWork(kept: Kept): Promise<boolean> {
  if (kept.by === me) return isRunning(kept)
  // A clock that was set back is no sign of life.
  const age = Math.abs(Date.now() - kept.at)
  if (typeof navigator.locks?.query !== 'function') return age < ALIVE_MS
  const { held = [] } = await navigator.locks.query()
  return age < BEGIN_MS || held.some((lock) => lock.name === lockOf(kept.by))
}

/** Let everything follow that was moved when a window went. Whether another window is still at one. */
async function pickUp(): Promise<boolean> {
  const { vaultEpoch, listsOf, adapter } = store()
  const isHere = (): boolean => store().vaultEpoch === vaultEpoch
  let isAnother = false
  for (const found of adapter?.writable ? load(listsOf) : []) {
    if (found.part === 'told') {
      if (leftOf(found).length === 0) keep(listsOf, found, null)
      continue
    }
    if (await isAtWork(found)) {
      isAnother = true
      continue
    }
    const kept: Kept = { ...found, by: me, at: Date.now() }
    keep(listsOf, kept, kept)
    // Two windows may open at once: the last to say so has it.
    await pause(200)
    if (!isHere()) return false
    if (!load(listsOf).some((one) => one.from === kept.from && one.to === kept.to && one.by === me)) continue
    const there = allPaths()
    const moves = kept.files.map((file) => ({ from: kept.from + file, to: kept.to + file })).filter(({ from, to }) => there.has(to) && !there.has(from))
    if (moves.length === 0) {
      keep(listsOf, kept, null)
      continue
    }
    begin(listsOf, kept)
    const left = leftOf(kept)
    try {
      // Nobody says that nothing was at the new place: some of the links may have followed before the page went.
      await linksFollow(moves)
      for (const { from, to } of moves) sayMoved(from, to, vaultEpoch, true)
      if (left.length === 0 && isHere()) sayFolderMoved(kept.from, kept.to)
      await allFollowed()
    } finally {
      end(listsOf, kept, !isHere() ? kept : left.length > 0 ? { ...kept, part: 'told' } : null)
    }
    if (!isHere()) return false
    const how = left.length > 0 ? `${partly(kept)}. ${goOn(kept)}` : 'All of it is there, and the links have followed now.'
    store().pushToast(`Moving "${kept.from}" was cut short: ${how}`, 'info')
  }
  return isAnother
}

/** Look for such moves in each vault that is opened. Returns the way to stop. */
export function pickUpMoves(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let seen: number | null = null
  const look = async (): Promise<void> => {
    const { vaultEpoch } = store()
    const isAnother = await pickUp().catch(() => false)
    clearTimeout(timer)
    if (isAnother && seen === vaultEpoch) timer = setTimeout(() => void look(), SIGN_MS)
  }
  const opened = (): void => {
    const { adapter, vaultEpoch } = store()
    if (adapter === null || seen === vaultEpoch) return
    seen = vaultEpoch
    clearTimeout(timer)
    void look()
  }
  opened()
  const stop = useAppStore.subscribe(opened)
  return () => {
    stop()
    seen = null
    clearTimeout(timer)
  }
}
