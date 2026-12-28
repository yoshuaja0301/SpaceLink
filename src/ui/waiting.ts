/**
 * SpaceLink — the suggestions that wait for a decision, as this window knows
 * them: one list for the count in the shell, the toast and the Changes tab.
 * Fetched when a vault is opened whose server keeps suggestions at all.
 */
import { useSyncExternalStore } from 'react'

import { reasonOf, useAppStore } from '../state/store'
import type { Proposal, VaultHistory } from '../types'
import { whoOf } from './changeWords'
import { suggested, whyNotMine } from './suggestions'

/** As many as the server gives in one answer. */
const PAGE = 500
/** An AI may suggest many changes a second: the list follows it at this pace. */
const REFRESH_MS = 400
/** One that another computer puts in the folder makes no event. */
const LOOK_MS = 5 * 60_000
/** The reader is told of new ones at most this often. */
const TOLD_MS = 60_000

export interface Waiting {
  /** Newest first, with those somebody else has to decide on. */
  list: readonly Proposal[]
  /** Asked for the first time and not answered yet. */
  loading: boolean
  error?: string
}

const NOTHING: Waiting = { list: [], loading: true }
let now: Waiting = NOTHING
const listeners = new Set<() => void>()
/** What follows the open vault, and how to have it ask again. */
let following: { history: VaultHistory; ask(): Promise<void>; stop(): void; followers: number } | null = null
/** Settled ones: a list that was on its way says that they wait still. */
const gone = new Set<string>()
let toldAt = 0

function show(next: Waiting): void {
  // One that is the same stays the same object, so that its row is not drawn again.
  const had = new Map(now.list.map((proposal) => [proposal.id, proposal]))
  const list = next.list
    .filter((proposal) => !gone.has(proposal.id))
    .map((proposal) => had.get(proposal.id) ?? proposal)
  now = { ...next, list }
  recount()
  for (const tell of listeners) tell()
}

/** Only those the reader can do something about: a number that never goes down says nothing. */
function recount(): void {
  const waitingCount = now.list.filter((proposal) => whyNotMine(proposal) === undefined).length
  if (useAppStore.getState().waitingCount !== waitingCount) useAppStore.setState({ waitingCount })
}

/** Tell of the ones that have just come, unless they can be seen coming or it was told a moment ago. */
function tellOf(fresh: readonly Proposal[]): void {
  const mine = fresh.filter((proposal) => whyNotMine(proposal) === undefined)
  if (mine.length === 0 || Date.now() - toldAt < TOLD_MS) return
  // The list of changes shows them, and the brain lights them and says who it was.
  const kind = useAppStore.getState().activeTab()?.kind
  if (kind === 'changes' || kind === 'brain') return
  toldAt = Date.now()
  const { actor } = mine[0]!
  const one = mine.length === 1 || mine.some((other) => other.actor.id !== actor.id)
  useAppStore.getState().pushToast(one ? suggested(mine[0]!) : `${whoOf(actor)} suggested ${mine.length} changes.`, 'info')
}

/** Follow what waits in the vault of `history`: the shell and the Changes tab both do. Returns the way to stop. */
export function followWaiting(history: VaultHistory): () => void {
  if (following?.history !== history) {
    following?.stop()
    following = { history, followers: 0, ...start(history) }
  } else void following.ask()
  const mine = following
  mine.followers += 1
  return () => {
    mine.followers -= 1
    if (mine.followers > 0 || following !== mine) return
    following = null
    mine.stop()
    show(NOTHING)
  }
}

function start(history: VaultHistory): { ask(): Promise<void>; stop(): void } {
  const { adapter } = useAppStore.getState()
  let over = false
  let busy: Promise<void> | null = null
  let owed = false
  /** Told of by the server, and not in a list yet. */
  const fresh = new Set<string>()

  const look = async (): Promise<void> => {
    try {
      const list: Proposal[] = []
      let before: string | null = null
      do {
        const page = await history.proposals!({ state: 'waiting', limit: PAGE, ...(before === null ? {} : { before }) })
        list.push(...page.proposals)
        before = page.next
      } while (before !== null && !over)
      if (over) return
      show({ list, loading: false })
      const came = list.filter((proposal) => fresh.delete(proposal.id))
      tellOf(came)
    } catch (error) {
      if (over) return
      const reason = reasonOf(error, adapter!, 'see')
      show({ list: now.list, loading: false, error: reason.startsWith('Could not reach') ? 'The server cannot be reached.' : reason })
    }
  }
  const ask = (): Promise<void> => {
    if (busy) {
      owed = true
      return busy
    }
    busy = look().then(() => {
      busy = null
      if (!owed || over) return
      owed = false
      return ask()
    })
    return busy
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const soon = (): void => {
    timer ??= setTimeout(() => {
      timer = undefined
      void ask()
    }, REFRESH_MS)
  }
  const stop = history.watchProposals!((news) => {
    if (news?.state === 'waiting') fresh.add(news.id)
    // It goes at once, whoever settled it.
    else if (news) drop(news.id)
    soon()
  })
  // Which of them are the reader's to decide follows the rules.
  const stopRules = useAppStore.subscribe((state, before) => {
    if (state.accessEpoch !== before.accessEpoch) {
      recount()
      soon()
    }
  })
  const seen = (): void => void (document.visibilityState !== 'hidden' && soon())
  const often = setInterval(seen, LOOK_MS)
  document.addEventListener('visibilitychange', seen)

  show(NOTHING)
  void ask()
  return {
    ask,
    stop() {
      over = true
      stop()
      stopRules()
      clearTimeout(timer)
      clearInterval(often)
      document.removeEventListener('visibilitychange', seen)
    },
  }
}

/** One that is settled. The list says so before the server is asked again. */
export function drop(id: string): void {
  gone.add(id)
  if (now.list.some((proposal) => proposal.id === id)) show({ ...now, list: now.list.filter((proposal) => proposal.id !== id) })
}

/** Ask the server again: one was settled, or the server is back. */
export const lookAgain = (): Promise<void> => following?.ask() ?? Promise.resolve()

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const useWaiting = (): Waiting => useSyncExternalStore(subscribe, () => now)
