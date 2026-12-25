/**
 * SpaceLink — a folder on its way to another place, kept in this browser from
 * before the first of its files is moved until all that names them has followed.
 *
 * The links follow once, after the last file. A page that is closed before that,
 * or left for another vault, had left every link to what was moved as it was.
 * Now they follow when the vault is opened again. What was moved is told from
 * where the files are by then, so nothing has to be kept for each of them. Only
 * whether the links in a moved file itself have followed cannot be told from it.
 */
import { fingerprint } from '../../core/vault/fingerprint'
import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import type { VaultNames } from '../../core/vaultLists'
import { dirname, linksFollow, sayMoved, useAppStore } from '../../state/store'
import type { OwnLinks } from '../../state/store'
import type { NotePath } from '../../types'
import { allFollowed, sayFolderMoved } from './afterMoves'

interface Kept {
  from: string
  to: string
  /** What was in it, from the folder on: `/Plan.md`. Without `there`. */
  files: string[]
  /** Those that are at the new place, and that the links in notes have followed to. */
  there: string[]
  /** The moved files with links of their own to write anew, and the `fingerprint` of each just before that. */
  texts: Record<string, string>
  /** The window that moves it, `''` for none any more, and when it last said so. */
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
      const kept: Kept = { there: [], texts: {}, ...(JSON.parse(entry) as Omit<Kept, 'there' | 'texts'>) }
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
const isRunning = (names: VaultNames, { from, to }: Kept): boolean => [...running].some(([one, of]) => of[0] === names[0] && one.from === from && one.to === to)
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
  // Begun again while the links of the first try are still to follow: this one goes on with it.
  for (const [one, of] of running) if (of[0] === names[0] && one.from === kept.from && one.to === kept.to) running.delete(one)
  running.set(kept, names)
  keep(names, kept, kept)
  sign ??= setInterval(() => {
    for (const [one, of] of running) keep(of, one, Object.assign(one, { at: Date.now() }))
  }, SIGN_MS)
}

function end(names: VaultNames, kept: Kept, next: Kept | null): void {
  // Another try goes on with it, or has.
  if (!running.delete(kept)) return
  if (running.size === 0) {
    window.removeEventListener('beforeunload', ask)
    clearInterval(sign)
    sign = undefined
  }
  keep(names, kept, next)
}

/** `kept`, for whichever window opens its vault next. This one has its lock for as long as it is open. */
const freed = (kept: Kept): Kept => ({ ...kept, by: '' })

const isIn = (path: string, folder: string): boolean => path.startsWith(`${folder}/`)

/** The moves this window is at in the vault that is open. */
const runningHere = (): Kept[] => [...running].filter(([, names]) => names[0] === store().listsOf[0]).map(([kept]) => kept)

export const ownLinks: OwnLinks = {
  haveFollowed: (path, text) =>
    runningHere().some(({ to, texts }) => {
      const before = isIn(path, to) ? texts[path.slice(to.length)] : undefined
      return before !== undefined && before !== fingerprint(text)
    }),
  willFollow(those) {
    for (const kept of runningHere()) {
      const own = [...those].filter(([path]) => isIn(path, kept.to)).map(([path, text]) => [path.slice(kept.to.length), fingerprint(text)] as const)
      if (own.length === 0) continue
      Object.assign(kept.texts, Object.fromEntries(own))
      keep(store().listsOf, kept, kept)
    }
  },
}

/** Whether this very move was begun and could not be finished: then what is there already is no stranger. */
export function isUnfinished(from: string, to: string): boolean {
  const kept = load(store().listsOf).find((one) => one.from === from && one.to === to && one.part)
  // Not in another vault of the same name.
  return kept !== undefined && movedOf(kept).length > 0
}

const goOn = ({ from, to }: Kept): string => (dirname(from) === dirname(to) ? 'Give the folder that name again to go on.' : 'Move the folder there again to go on.')
const partly = (kept: Kept): string => {
  const many = kept.there.length + kept.files.length
  return `${many - leftOf(kept).length} of ${many} files are in "${kept.to}"`
}

const allPaths = (): Set<NotePath> => new Set([...store().notes.keys(), ...store().attachments.map((file) => file.path)])

/** Those that are still where they were. */
function leftOf({ from, files }: Pick<Kept, 'from' | 'files'>): string[] {
  const there = allPaths()
  return files.filter((file) => there.has(from + file))
}

/** Those that are at the new place, and nowhere else. */
function movedOf({ from, to, files, there }: Kept): string[] {
  const all = allPaths()
  return [...there, ...files].filter((file) => all.has(to + file) && !all.has(from + file))
}

/** The links in notes have followed to all that is at the new place. */
function noteLinks(kept: Kept): void {
  kept.there = movedOf(kept)
  kept.files = leftOf(kept)
}

/** What is still to be kept once all that names the moved files has followed. They may have been moved back by then. */
const rest = (kept: Kept): Kept | null => (leftOf(kept).length > 0 && movedOf(kept).length > 0 ? { ...kept, part: 'told' } : null)

/** Done once nothing is being picked up. */
let pickingUp: Promise<unknown> = Promise.resolve()

/**
 * `move` each file of a folder, with this kept of it. Whether all of it is there;
 * what is not has been said.
 */
export async function movingFolder(from: string, to: string, files: readonly NotePath[], move: (path: NotePath) => Promise<unknown>): Promise<boolean> {
  const { vaultEpoch, listsOf, moveTogether, pushToast } = store()
  const isHere = (): boolean => store().vaultEpoch === vaultEpoch
  const sayAway = (): void => pushToast(`Another vault was opened while "${from}" was on its way. Open that vault again, and the links to it will follow.`, 'error')
  const those = files.map((path) => path.slice(from.length))
  const tried = (): Kept | undefined => load(listsOf).find((one) => one.from === from && one.to === to)
  // One after the other, or neither knows which links the other has had follow.
  if (tried()) await pickingUp
  if (!isHere()) {
    sayAway()
    return false
  }
  // What went there at an earlier try is a part of it.
  const earlier = tried()
  const moved = earlier ? movedOf(earlier) : []
  const isThere = new Set(moved)
  const hasFollowed = new Set(earlier?.there)
  const texts = Object.fromEntries(Object.entries(earlier?.texts ?? {}).filter(([file]) => isThere.has(file)))
  const kept: Kept = {
    from,
    to,
    files: [...moved.filter((file) => !hasFollowed.has(file)), ...those],
    there: moved.filter((file) => hasFollowed.has(file)),
    texts,
    by: me,
    at: Date.now(),
  }
  if (those.length > 0) begin(listsOf, kept)
  let followed: Promise<unknown> = Promise.resolve()
  try {
    ;({ followed } = await moveTogether(async () => {
      // One that fails says so itself, and the others are moved.
      for (const file of those) if (isHere()) await move(from + file)
      if (isHere() && leftOf(kept).length === 0) sayFolderMoved(from, to)
    }, ownLinks))
  } finally {
    // In another vault now: this one's links are as they were until it is opened again.
    if (!isHere()) end(listsOf, kept, freed(kept))
    else if (movedOf(kept).length === 0) end(listsOf, kept, null)
    else {
      // Within another folder's move, its links follow only when that one is over.
      void followed
        .then(() => {
          if (!isHere() || !running.has(kept)) return
          noteLinks(kept)
          keep(listsOf, kept, kept)
        })
        .then(allFollowed)
        .then(() => end(listsOf, kept, isHere() ? rest(kept) : freed(kept)))
    }
  }
  if (!isHere()) {
    sayAway()
    return false
  }
  const left = leftOf(kept)
  if (left.length === 0) return true
  if (movedOf(kept).length === 0) return false
  keep(listsOf, kept, Object.assign(kept, { part: 'following' }))
  pushToast(`${partly(kept)} now. ${left.length} could not be moved. ${goOn(kept)}`, 'error')
  return false
}

async function isAtWork(kept: Kept): Promise<boolean> {
  if (kept.by === '') return false
  if (kept.by === me) return isRunning(store().listsOf, kept)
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
    // It is in another vault of the same name.
    if (movedOf(found).length + leftOf(found).length === 0) continue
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
    const isMine = load(listsOf).some((one) => one.from === kept.from && one.to === kept.to && one.by === me)
    if (!isHere()) {
      if (isMine && !isRunning(listsOf, kept)) keep(listsOf, kept, freed(kept))
      return false
    }
    if (!isMine) continue
    const moved = movedOf(kept).map((file) => ({ from: kept.from + file, to: kept.to + file }))
    if (moved.length === 0) {
      keep(listsOf, kept, null)
      continue
    }
    begin(listsOf, kept)
    try {
      // Nobody says that nothing was at the new place: some of the links may have followed before the page went.
      const followed = new Set(kept.there)
      await linksFollow(moved.filter(({ from }) => !followed.has(from.slice(kept.from.length))), ownLinks)
      if (isHere()) {
        noteLinks(kept)
        keep(listsOf, kept, kept)
      }
      for (const { from, to } of moved) sayMoved(from, to, vaultEpoch, true)
      if (kept.files.length === 0 && isHere()) sayFolderMoved(kept.from, kept.to)
      await allFollowed()
    } finally {
      end(listsOf, kept, isHere() ? rest(kept) : freed(kept))
    }
    if (!isHere()) return false
    const how = kept.files.length > 0 ? `${partly(kept)}. ${goOn(kept)}` : 'All of it is there, and the links have followed now.'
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
    const work = pickUp().catch(() => false)
    pickingUp = work
    const isAnother = await work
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
