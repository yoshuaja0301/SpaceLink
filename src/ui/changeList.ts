/**
 * SpaceLink — the list of changes, as it is while it grows: the first page,
 * older ones when they are asked for, and new ones as they are made.
 */
import { useEffect, useRef, useState } from 'react'

import { countLines, diffLines } from '../core/history/diff'
import { textIn } from '../core/history/merge'
import { undoPlan } from '../core/history/undo'
import { whyNot as whyMayNot } from '../core/vault/access'
import { reasonOf, useAppStore } from '../state/store'
import type { ChangeEntry, ChangeQuery, VaultHistory } from '../types'
import { lostBefore, mayBeText } from './changeWords'
import { undoneProblem } from './undo'

/** How many entries one page has. */
const PAGE = 100
/** When most of what comes is left out, more is asked for at once. */
const BIG_PAGE = 500
/** How far back a list on the screen is asked for anew when something changes. */
const REFRESHED = 1000
/** An AI may write many files a second: the list follows it at this pace. */
const REFRESH_MS = 400

export interface ChangeList {
  /** Newest first. */
  entries: ChangeEntry[]
  /** There are older ones. */
  more: boolean
  loading: boolean
  error?: string
  older(): void
  /** Ask again: what was erased is gone, or the server is back. */
  again(): void
}

/** What a deleted note leaves in the list, for as long as nobody has brought it back. */
export const isDeletion = (entry: ChangeEntry): boolean => entry.action === 'remove' && !entry.undone

const sameEntry = (a: ChangeEntry, b: ChangeEntry): boolean =>
  a.after === b.after && a.until === b.until && a.undone === b.undone && a.textKept === b.textKept

/**
 * The changes `query` asks for. `only` leaves out what the server cannot be
 * asked to leave out; pages are fetched until there is something to show.
 */
export function useChangeList(history: VaultHistory | null, query: ChangeQuery, only?: (entry: ChangeEntry) => boolean): ChangeList {
  const [state, setState] = useState<Omit<ChangeList, 'older' | 'again'>>({ entries: [], more: false, loading: true })
  const actions = useRef({ older() {}, again() {} })
  const key = JSON.stringify(query)

  useEffect(() => {
    if (!history) return undefined
    const asked = JSON.parse(key) as ChangeQuery
    const { adapter } = useAppStore.getState()
    let over = false
    let busy = false
    let owed = false
    let all: ChangeEntry[] = []
    /** Where the next older page starts. Undefined before the first. */
    let next: string | null | undefined
    const shown = (): ChangeEntry[] => (only ? all.filter(only) : all)
    const show = (loading: boolean, error?: string): void => {
      if (!over) setState({ entries: shown(), more: next !== null && next !== undefined, loading, ...(error ? { error } : {}) })
    }
    const page = (before: string | null | undefined, limit: number): ReturnType<VaultHistory['list']> =>
      history.list({ ...asked, limit, ...(before ? { before } : {}) })

    const work = async (what: () => Promise<void>): Promise<void> => {
      busy = true
      show(true)
      let error: string | undefined
      try {
        await what()
      } catch (caught) {
        const reason = reasonOf(caught, adapter!, 'see')
        error = reason.startsWith('Could not reach') ? 'The server cannot be reached.' : reason
      }
      busy = false
      show(false, error)
      if (owed && !over) {
        owed = false
        again()
      }
    }

    const older = (): void => {
      if (busy || over || next === null) return
      void work(async () => {
        const wanted = shown().length + PAGE / 2
        do {
          const { entries, next: following } = await page(next, only ? BIG_PAGE : PAGE)
          all = all.concat(entries)
          next = following
          show(true)
        } while (only && next !== null && !over && shown().length < wanted)
      })
    }

    const again = (): void => {
      if (over) return
      if (busy) {
        owed = true
        return
      }
      if (next === undefined) return older()
      void work(async () => {
        const depth = Math.min(all.length, REFRESHED)
        const fresh: ChangeEntry[] = []
        let following: string | null = null
        do {
          const got = await page(following, Math.max(PAGE, Math.min(BIG_PAGE, depth + PAGE / 2)))
          fresh.push(...got.entries)
          following = got.next
        } while (following !== null && fresh.length < depth && !over)
        // An entry that is the same stays the same object, so that its row is not drawn again.
        const had = new Map(all.map((entry) => [entry.id, entry]))
        const last = fresh.at(-1)?.id
        const beyond = following === null || last === undefined ? [] : all.filter((entry) => entry.id < last)
        if (beyond.length === 0) next = following
        all = [
          ...fresh.map((entry) => {
            const old = had.get(entry.id)
            return old && sameEntry(old, entry) ? old : entry
          }),
          ...beyond,
        ]
      })
    }
    actions.current = { older, again }

    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = history.watch(() => {
      timer ??= setTimeout(() => {
        timer = undefined
        again()
      }, REFRESH_MS)
    })
    older()
    return () => {
      over = true
      clearTimeout(timer)
      stop()
    }
  }, [history, key, only])

  return { ...state, older: () => actions.current.older(), again: () => actions.current.again() }
}

/**
 * What the rules say of taking a change back. The name in the entry may be an
 * old one: when nothing goes by it any more, the undo itself finds out where
 * the file is, and what may be done there.
 */
function refusedBack({ action, path, from }: ChangeEntry): string | undefined {
  const { adapter, notes, attachments } = useAppStore.getState()
  const here = action === 'remove' || notes.has(path) || attachments.some((file) => file.path === path)
  return (here ? whyMayNot(adapter, path) : null) ?? (from === undefined ? null : whyMayNot(adapter, from)) ?? undefined
}

/** Why a change cannot be undone, or undefined when it can. Whoever asks draws again with `accessEpoch`. */
export function whyNot(entry: ChangeEntry): string | undefined {
  if (entry.undone) return 'This change is undone already.'
  const refusal = refusedBack(entry)
  if (refusal !== undefined) return refusal
  const problem = undoPlan([entry])[0]?.problem
  return problem && undoneProblem[problem]
}

/* ---- how many lines ----------------------------------------------------- */

export interface Counts {
  added: number
  removed: number
}

/** A bigger file is not fetched only to count its lines. */
const MOST_COUNTED = 512 * 1024
/** How many are fetched at a time: this is the least urgent thing the app does. */
const AT_ONCE = 3

/** By entry and text: the entry of a person who writes on gets a new text. */
const counted = new Map<string, Counts | null>()
const waiting: { key: string; wanted(): boolean; work(): Promise<void> }[] = []
let running = 0

function runNext(): void {
  while (running < AT_ONCE) {
    const job = waiting.shift()
    if (!job) return
    // Scrolled away before its turn came.
    if (!job.wanted()) continue
    running += 1
    void job.work().finally(() => {
      running -= 1
      runNext()
    })
  }
}

const canCount = (entry: ChangeEntry): boolean =>
  entry.action !== 'rename' &&
  mayBeText(entry.path) &&
  (entry.size ?? 0) <= MOST_COUNTED &&
  lostBefore(entry) === undefined &&
  (entry.action === 'remove' || (entry.after !== undefined && entry.noAfter === undefined))

async function countsOf(history: Pick<VaultHistory, 'text'>, entry: ChangeEntry): Promise<Counts | null> {
  const side = async (which: 'before' | 'after', none: boolean): Promise<string | null> =>
    none ? '' : textIn(new Uint8Array(await (await history.text(entry.id, which)).arrayBuffer()))
  const [before, after] = await Promise.all([side('before', entry.action === 'create'), side('after', entry.action === 'remove')])
  return before === null || after === null ? null : countLines(diffLines(before, after))
}

/** `+12 −3` of an entry, once its row is `visible`. Null for as long as it is not known. */
export function useCounts(history: Pick<VaultHistory, 'text'>, entry: ChangeEntry, visible: boolean): Counts | null {
  const key = `${entry.id} ${entry.after ?? ''}`
  const [, redraw] = useState(0)
  const known = counted.has(key)
  useEffect(() => {
    if (known || !visible || !canCount(entry)) return undefined
    let wanted = true
    waiting.push({
      key,
      wanted: () => wanted,
      async work() {
        // Fetched meanwhile for another row of the same change: this one has yet to say it.
        // Not there, or not reachable: the row says the rest without it.
        if (!counted.has(key)) counted.set(key, await countsOf(history, entry).catch(() => null))
        if (wanted) redraw((times) => times + 1)
      },
    })
    runNext()
    return () => {
      wanted = false
    }
    // The key says all of the entry that counts here.
  }, [history, key, known, visible])
  return counted.get(key) ?? null
}
