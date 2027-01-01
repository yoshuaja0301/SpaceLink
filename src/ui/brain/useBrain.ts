/**
 * SpaceLink — the facts for the picture of neurons: which notes there are and how
 * they are linked, what happens to them, what happened today, and what waits
 * for the reader. They come from the store, the history and the suggestions.
 *
 * What happens goes through `happeningsOf`. What that gave is the only thing
 * that is lit, listed and said, so the three cannot tell different stories.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import { YOU, happeningsOf, whoOf, whoTook } from '../../core/brain/lights'
import type { BrainNews, Happening, Who, Word } from '../../core/brain/lights'
import type { Brain, BrainInput, Moved, Point } from '../../core/brain/places'
import { lastDay, paceOf, played } from '../../core/brain/today'
import { groupsOf, said, saidEarlier, saidOfMany, saidOfToday } from '../../core/brain/words'
import { isForPerson, memoryFolder, readTask } from '../../core/tasks'
import type { Task } from '../../core/tasks'
import { isMarkdown } from '../../core/vault/paths'
import { awaySince, watchReach } from '../../core/vault/remoteVault'
import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import type { VaultNames } from '../../core/vaultLists'
import { indexNow, personName, useAppStore } from '../../state/store'
import type { ChangeEntry, HistoryNews, Note, NotePath, Proposal, VaultAdapter, VaultIndex } from '../../types'
import { isYou } from '../changeWords'
import { whyNotMine } from '../suggestions'
import { useBoard } from '../useBoard'
import { useWaiting } from '../waiting'
import { freeFolders, hearFolders, putFolder, putFolders } from './folders'
import { startMaker } from './maker'
import type { Scene } from './scene'

/** Many notes may come at once: they are looked at together, at this pace. */
const LOOK_MS = 250
/** The places are made anew so long after the last change, and also while there is no end of changes. */
const REST_MS = 2_000
const REST_MOST_MS = 10_000
/** News waits so long for the note it is about, which may be one of a thousand on their way, and so long for who it was. */
const NOTE_MS = 60_000
const WHO_MS = 3_000
/** An entry of the history this old may be about another change than the one just seen. */
const JUST_NOW_MS = 5_000
/** The server puts what one person saves into one entry until they pause for so long. */
const RUN_MS = 10 * 60_000
/** Without a history: somebody who types on makes one light, until they pause for so long. */
const PAUSE_MS = 60_000
/** What was told of longer ago says nothing any more of what is told now. */
const LATELY_MS = 60_000
/** A change that was announced and never came, as when the note was that text already, is forgotten after this. */
const FORGET_MS = 10 * 60_000
/** What went without a reason is asked about so long after it. */
const WHY_MS = 500
/** So many lines of what happened are kept for the list. */
export const KEPT = 100
/** More notes than this, changed by one and the same without a longer pause, are one line. */
const ONE_BY_ONE = 10
const GOES_ON_MS = 30_000
/** One page of the history, how many of them, and how far back. */
const PAGE = 500
const PAGES = 4
const BACK_MS = 30 * 24 * 60 * 60_000
/** A screen reader is told at most this often. */
const SAID_MS = 12_000
/** A connection that is back sooner was never missed. */
const AWAY_MS = 3_000
/** After it is back, what was missed is read within this time. */
const QUIET_MS = 5_000
/** How long `Now.` stands after the last of what is played. */
const NOW_MS = 2_000
/** While something is in the hand nothing is played: it is looked again after so long. */
const HELD_MS = 200

const store = () => useAppStore.getState()
const you: Who = { key: YOU, kind: 'person', name: 'You' }
/** For how long to wait. The time of day may be put back meanwhile, and this may not. */
const clock = (): number => performance.now()

/** All of it changes a note. */
const CHANGES: ReadonlySet<Word> = new Set<Word>(['made', 'changed', 'renamed', 'removed', 'link'])
const isAlike = (a: Happening, b: Happening): boolean =>
  a.who?.key === b.who?.key && (a.word === b.word || (CHANGES.has(a.word) && CHANGES.has(b.word))) && Math.abs(a.at - b.at) <= GOES_ON_MS

/**
 * What stands on one line of the list, newest first: each by itself, but what
 * came in one go together, and so what one app did to many notes one after the
 * other, whether it took them a second or an hour.
 */
export function linesOf(all: readonly Happening[]): Happening[][] {
  const lines: Happening[][] = []
  let run: Happening[][] = []
  const end = (): void => {
    const together = run.flat()
    lines.push(...(new Set(together.map(({ note }) => note)).size > ONE_BY_ONE ? [together] : run))
    run = []
  }
  for (const group of groupsOf(all)) {
    const last = run.at(-1)?.at(-1)
    if (last && !isAlike(last, group[0]!)) end()
    run.push(group)
  }
  end()
  return lines
}

/* ---- what is told ------------------------------------------------------- */

/** Where the note of a happening is now. */
export const noteOf = ({ word, note, to }: Happening): NotePath => (word === 'renamed' && to !== undefined ? to : note)

export interface Facts {
  /** Null until it is made for the first time. */
  brain: Brain | null
  /** It cannot be made: the list has to do. */
  broken: boolean
  /** Some folder is where somebody put it, and not at its own place. */
  moved: boolean
  /** What happened since the tab was opened, newest first. */
  lately: readonly Happening[]
  /** Lines of it that are left out, as there are too many. */
  left: number
  /** What happened before: today, or on the last day with anything. Newest first. */
  earlier: readonly Happening[]
  /** Whether what happened before is known: on its way, here, not to be had, or never kept. */
  past: 'asked' | 'here' | 'failed' | 'none'
  /** When the last of all that can be played happened, also since the tab was opened. Null: there is nothing. */
  last: number | null
  /** What is played now, in words, and `Now.` at its end. */
  line: string | null
  playing: boolean
  /** How much happened while nobody looked. */
  missed: number
  /** Since when the server cannot be reached. */
  away: number | null
  /** For a screen reader. */
  spoken: string
}

const NOTHING: Facts = {
  brain: null,
  broken: false,
  moved: false,
  lately: [],
  left: 0,
  earlier: [],
  past: 'asked',
  last: null,
  line: null,
  playing: false,
  missed: 0,
  away: null,
  spoken: '',
}

export interface Feed {
  subscribe(tell: () => void): () => void
  facts(): Facts
  /** The picture that is lit. Null: only the list. */
  attach(scene: Scene | null): void
  /** All that wait for a decision, and all tasks. */
  setWaiting(list: readonly Proposal[]): void
  setTasks(tasks: readonly Task[], now: number): void
  /** Plays what happened today. False when there is nothing to play. */
  play(): boolean
  playMissed(): void
  forgetMissed(): void
  stopPlaying(): void
  /** Says once what there is to be played. */
  sayToday(): void
  /** All folders go back to their own places. */
  freeFolders(): void
  stop(): void
}

/** The notes and links of a vault, as the network is made of them. */
export function inputOf(notes: ReadonlyMap<NotePath, Note>, index: VaultIndex): BrainInput {
  const paths = [...notes.keys()]
  const places = new Map(paths.map((path, place) => [path, place]))
  const links: number[] = []
  paths.forEach((path, from) => {
    for (const { to } of index.outgoing.get(path) ?? []) {
      const at = to === null ? undefined : places.get(to)
      if (at !== undefined && at !== from) links.push(from, at)
    }
  })
  return { paths, links: Uint32Array.from(links), memory: memoryFolder(notes) }
}

const same = <T>(a: ArrayLike<T>, b: ArrayLike<T>): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false
  return true
}

/** The notes one note links to, each once and without itself. */
function linksOf(path: NotePath, { outgoing }: VaultIndex): NotePath[] {
  const to = (outgoing.get(path) ?? []).flatMap((edge) => (edge.to === null || edge.to === path ? [] : [edge.to]))
  return [...new Set(to)]
}

/** What to wait for before something is told. */
interface Held {
  ready(): boolean
  /** `came` is false when it was waited for in vain. */
  go(came: boolean): unknown
  until: number
}

/** The names a happening says. The old one of a note is among them. */
const namedIn = ({ note, to }: Happening): NotePath[] => (to === undefined ? [note] : [note, to])

/** Follows the open vault for one tab, until it is stopped. */
export function startFeed(adapter: VaultAdapter): Feed {
  const { history } = adapter
  const maker = startMaker()
  const listeners = new Set<() => void>()
  let facts: Facts = { ...NOTHING, past: history ? 'asked' : 'none' }
  let scene: Scene | null = null
  let over = false

  /** The list with one more. What is one line that says how many counts as one: none of those is left out. */
  const listed = (one: Happening): Pick<Facts, 'lately' | 'left'> => {
    const lately = [one, ...facts.lately]
    if (lately.length <= KEPT) return { lately, left: facts.left }
    const lines = linesOf(lately)
    return { lately: lines.slice(0, KEPT).flat(), left: facts.left + Math.max(0, lines.length - KEPT) }
  }

  const show = (next: Partial<Facts>): void => {
    if (over) return
    facts = { ...facts, ...next }
    for (const tell of listeners) tell()
  }

  /* -- what is there -- */

  let { notes } = store()
  let index = indexNow()
  /** The notes that the index in the store was made of. */
  let indexed = notes
  /**
   * Gone since the tab was opened, and whether the reader may go on hearing of
   * it. One that was deleted, yes: the history says so. One that was hidden
   * from them, no, and then nothing says why it went.
   */
  const gone = new Map<NotePath, boolean>()
  /** Lit already as the reader's own, before the server had it. */
  const litAlready = new Set<NotePath>()
  const knows = (path: NotePath): boolean => store().notes.has(path) || gone.get(path) === true || litAlready.has(path)
  const isYourName = (name: string): boolean => isForPerson(name, personName(adapter))

  /** What is kept on this device is kept under these names. */
  const names = store().listsOf
  let put: readonly Moved[] = putFolders(names)
  let input: BrainInput | null = null
  let restTimer: ReturnType<typeof setTimeout> | undefined
  let restSince = 0

  const make = async (): Promise<void> => {
    restSince = 0
    const next = { ...inputOf(notes, index), moved: put }
    // Typing moves nothing: only notes and links that came or went do, and a hand.
    if (input && next.moved === input.moved && next.memory === input.memory && same(next.paths, input.paths) && same(next.links, input.links)) return
    input = next
    try {
      const brain = await maker.brain(next)
      if (brain === null || over) return
      show({ brain, broken: false, moved: areMoved(brain) })
      scene?.setBrain(brain)
    } catch (error) {
      console.error(error)
      if (facts.brain === null) show({ broken: true })
    }
  }
  /** A folder that shares a cell with others just now is still there. */
  const isThere = (key: string, brain = facts.brain): boolean => (brain?.regions.some((one) => one.key === key) ?? false) || [...notes.keys()].some((path) => path.startsWith(`${key}/`))
  /** Whether a folder is not at its own place. */
  const areMoved = (brain = facts.brain): boolean => put.some(({ key }) => isThere(key, brain))
  /** At once, and not in the next pause: whoever moved it looks at it, and the others make room for it. */
  const place = (): void => {
    put = putFolders(names)
    show({ moved: areMoved() })
    clearTimeout(restTimer)
    void make()
  }
  const makeSoon = (): void => {
    const now = clock()
    restSince ||= now
    clearTimeout(restTimer)
    restTimer = setTimeout(() => void make(), Math.max(0, Math.min(REST_MS, restSince + REST_MOST_MS - now)))
  }

  /* -- what waits to be told -- */

  let held: Held[] = []
  let heldTimer: ReturnType<typeof setTimeout> | undefined
  const settle = (): void => {
    const now = clock()
    const due = held.filter((one) => one.ready() || one.until <= now)
    held = held.filter((one) => !due.includes(one))
    for (const one of due) one.go(one.ready())
    clearTimeout(heldTimer)
    if (held.length > 0 && !over) heldTimer = setTimeout(settle, Math.max(0, Math.min(...held.map(({ until }) => until)) - now))
  }
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  /** Once for all that comes in this moment: each time all that waits is looked at. */
  const settleSoon = (): void => {
    settleTimer ??= setTimeout(() => {
      settleTimer = undefined
      settle()
    }, 0)
  }
  const wait = (one: Held): void => {
    if (one.ready()) one.go(true)
    else {
      held.push(one)
      settleSoon()
    }
  }

  /* -- what happens -- */

  /** While the tab was in the background: it is offered when the reader is back, and does not flash by. */
  let missed: Happening[] = []

  const tell = (news: BrainNews): Happening[] => {
    if (over) return []
    const past = facts.lately.findIndex(({ at }) => at < news.at - LATELY_MS)
    const shown = facts.lately.slice(0, past === -1 ? undefined : past).reverse()
    const told = happeningsOf(news, { knows, isYou, isYourName, shown })
    for (const one of told) {
      show(listed(one))
      if (document.visibilityState === 'hidden') {
        if (scene) show({ missed: missed.push(one) })
      } else {
        // What is real cuts short what is only played.
        stopPlaying()
        scene?.happen(one)
      }
      say(one)
    }
    return told
  }

  /** Who the history said it was, by note. */
  const lastWho = new Map<NotePath, { who: Who | null; at: number }>()
  /**
   * Changed by somebody else, as the vault itself said: when it said so last, how
   * many of those changes the store has not had yet, and how many it has had since
   * they were looked at. Until then they are on their way, however long it takes:
   * with many of them, the last come long after they were announced.
   */
  const announced = new Map<NotePath, { at: number; coming: number; here: number }>()
  /** Typed in here since it was looked at. */
  const typed = new Set<NotePath>()
  const seenEntries = new Set<string>()

  /** Whether `path` went under the eyes of the history, which says so. */
  const ended = (path: NotePath): void => {
    unsure.delete(path)
    if (notes.has(path) || gone.has(path)) gone.set(path, true)
  }
  const heard = (entry: HistoryNews): void => {
    if (!isMarkdown(entry.path)) return
    const at = Date.now()
    const who = whoOf(entry.actor, isYou)
    seenEntries.add(entry.id)
    lastWho.set(entry.path, { who, at: clock() })
    if (entry.action === 'remove') ended(entry.path)
    else gone.delete(entry.path)
    if (entry.from !== undefined) ended(entry.from)
    const keep = (): void => {
      entries.push({ ...entry, time: at, undone: false, textKept: false })
      show({ last: at })
    }
    if (litAlready.delete(entry.path) && who.key === YOU) return keep()
    // Of a new note it may be heard before the note itself has been read.
    wait({
      ready: () => knows(entry.path),
      until: clock() + NOTE_MS,
      go(came) {
        if (!came) return
        keep()
        tell({ kind: 'entry', at, entry })
      },
    })
    settleSoon()
  }

  /** What is known of a change besides the change itself. */
  interface Source {
    /** When it was noticed. */
    at: number
    /** When it was announced, if it was. */
    since: number | undefined
    typed: boolean
  }
  /**
   * Who made a change: undefined while that cannot be known yet. It is the
   * reader's only where that is certain, and otherwise the history has to say.
   */
  const whoDid = (path: NotePath, { at, since, typed }: Source): Who | null | undefined => {
    if (typed || (since === undefined && (!history || awaySince(adapter) !== null))) return you
    if (!history) return null
    const last = lastWho.get(path)
    return last && last.at > (since ?? at) - JUST_NOW_MS ? last.who : undefined
  }

  const lastTouch = new Map<NotePath, number>()
  /** Without a history, or before the server has it, only the notes themselves say what was done. */
  const touched = (path: NotePath, what: 'made' | 'changed' | 'renamed' | 'removed', source: Source, from?: NotePath): void => {
    const who = whoDid(path, source)
    const typedOn = what === 'changed' && source.at - (lastTouch.get(path) ?? -Infinity) < PAUSE_MS
    lastTouch.set(path, source.at)
    if (typedOn) return
    if (history) {
      if (facts.away === null || who !== you) return
      litAlready.add(path)
    }
    tell({ kind: 'touched', at: Date.now(), path, what, who: who ?? null, ...(from !== undefined && { from }) })
  }

  let renamedSeq = store().renamed?.seq ?? 0
  const renames = new Map<NotePath, NotePath>()
  /** What a note that came was called before, when it is one that went. */
  const nameBefore = (path: NotePath, note: Note, went: Set<NotePath>, before: ReadonlyMap<NotePath, Note>): NotePath | undefined => {
    const told = renames.get(path)
    if (told !== undefined && went.has(told)) return told
    // All notes of a folder that was renamed: the store names only one of them.
    for (const old of went) if (note.content !== '' && before.get(old)!.content === note.content) return old
    return undefined
  }

  /** Opened anew: what is different now happened at some other time. */
  let anew = false
  let quietUntil = 0
  /** Something came, went or was changed other than by typing. */
  let arrived = false
  let lookTimer: ReturnType<typeof setTimeout> | undefined
  const look = (): void => {
    lookTimer = undefined
    const [before, beforeIndex] = [notes, index]
    if (arrived) {
      notes = store().notes
      // While many arrive the one in the store may be behind, and nobody would look at these notes again.
      index = indexNow()
    } else {
      // What is typed gets its index in the first pause, and then it is looked at. To make one here
      // as well, for each few letters, would take the time that is left for the typing.
      notes = indexed
      index = store().index
    }
    arrived = false
    if (before === notes && beforeIndex === index) return
    makeSoon()
    const at = clock()
    const came: NotePath[] = []
    const changed: NotePath[] = []
    const went = new Set<NotePath>()
    for (const [path, note] of notes) {
      const old = before.get(path)
      if (!old) came.push(path)
      else if (old !== note && old.content !== note.content) changed.push(path)
    }
    for (const path of before.keys()) if (!notes.has(path)) went.add(path)
    const isQuiet = anew || at < quietUntil
    for (const path of came) gone.delete(path)
    for (const path of went) {
      if (announced.has(path)) litAlready.delete(path)
      if (gone.get(path) === true) continue
      // Without a history a note that goes was deleted, unless there are new rules, or it is not known when it went.
      const isKnown = history ? !isQuiet && !announced.has(path) : !isQuiet
      gone.set(path, isKnown)
      if (!isKnown) askWhy()
    }
    if (went.size > 0) hush()
    if (isQuiet) {
      anew = false
      renames.clear()
      typed.clear()
      return settle()
    }

    const newNames = new Map<NotePath, NotePath>()
    for (const path of came) {
      const old = nameBefore(path, notes.get(path)!, went, before)
      if (old === undefined) continue
      newNames.set(old, path)
      went.delete(old)
    }
    renames.clear()
    const oldNames = new Map([...newNames].map(([old, path]) => [path, old]))

    settle()
    // What is typed in a note that was changed elsewhere as well is still the reader's.
    const sources = new Map([...came, ...changed, ...went].map((path): [NotePath, Source] => [path, { at, since: announced.get(path)?.at, typed: typed.has(path) }]))
    for (const [path, news] of announced) {
      news.coming -= news.here
      news.here = 0
      if (news.coming <= 0 || at - news.at > FORGET_MS) announced.delete(path)
    }
    // What was typed since then is looked at with the next index.
    for (const path of typed) if (store().notes.get(path)?.content === notes.get(path)?.content) typed.delete(path)

    for (const path of came) touched(path, oldNames.has(path) ? 'renamed' : 'made', sources.get(path)!, oldNames.get(path))
    for (const path of changed) touched(path, 'changed', sources.get(path)!)
    for (const path of went) touched(path, 'removed', sources.get(path)!)

    for (const path of [...came, ...changed]) {
      const was = before.get(oldNames.get(path) ?? path)
      const [when, who] = [Date.now(), (): Who | null | undefined => whoDid(path, sources.get(path)!)]
      const waitForWho = (go: () => void): void => wait({ ready: () => who() !== undefined, until: at + WHO_MS, go })
      const [task, now] = [was ? readTask(was) : null, readTask(notes.get(path)!)]
      if (task || now) {
        waitForWho(() => {
          // The name in a task is only what somebody wrote: an AI that takes one for the reader takes it all the same.
          // A person who gives one to somebody has not taken it, and the reader has only when they did it themselves.
          const by = who() ?? null
          const isBy = by !== null && (by.kind === 'ai' || now?.status === 'done')
          if (!isBy && by?.key !== YOU && now && whoTook(now, isYourName, task)?.key === YOU) return
          tell({ kind: 'task', at: when, path, before: task, after: now, ...(isBy && { who: by }) })
        })
      }
      const linked = was ? linksOf(was.path, beforeIndex).map((to) => newNames.get(to) ?? to) : []
      const links = linksOf(path, index)
      if (links.every((to) => linked.includes(to))) continue
      waitForWho(() => {
        // The entry of somebody who goes on writing may have come long before.
        const last = lastWho.get(path)
        const found = who() ?? (last && at - last.at < RUN_MS ? last.who : null)
        tell({ kind: 'links', at: when, path, before: linked, after: links, who: found })
      })
    }
  }

  const stopStore = useAppStore.subscribe((state, before) => {
    if (before.loading && !state.loading) anew = true
    // Other rules: what comes and goes now was there all the time.
    if (state.accessEpoch !== before.accessEpoch) quietUntil = clock() + QUIET_MS
    if (state.notes === before.notes && state.index === before.index) return
    if (state.index !== before.index) indexed = state.notes
    if (state.notes !== before.notes) {
      const differs = (path: NotePath): boolean => state.notes.get(path)?.content !== before.notes.get(path)?.content
      const written = [...state.dirty].filter(differs)
      for (const path of written) typed.add(path)
      if (written.length === 0 || state.notes.size !== before.notes.size) arrived = true
      for (const [path, news] of announced) if (differs(path) && !state.dirty.has(path)) news.here += 1
    }
    if (state.renamed && state.renamed.seq !== renamedSeq) {
      renamedSeq = state.renamed.seq
      renames.set(state.renamed.to, state.renamed.from)
    }
    lookTimer ??= setTimeout(look, LOOK_MS)
  })

  const stopWatch = adapter.watch?.((change) => {
    // One that is gone needs no reading: the store has it before it is told here.
    const isGone = (path: NotePath): boolean => change.type !== 'upsert' && path !== change.to && !store().notes.has(path)
    for (const path of [change.path, change.from, change.to]) {
      if (!path) continue
      const { coming, here } = announced.get(path) ?? { coming: 0, here: 0 }
      announced.set(path, { at: clock(), coming: coming + 1, here: here + (isGone(path) ? 1 : 0) })
    }
  })

  /* -- what waits for the reader, and who is at what -- */

  let waiting: readonly Proposal[] = []
  let claimed: readonly Task[] = []
  const hold = (): void =>
    scene?.hold([
      ...waiting.map(({ path, from, actor }) => ({ note: from ?? path, why: 'suggested' as const, who: whoOf(actor, isYou) })),
      ...claimed.map((task) => ({ note: task.path, why: 'took' as const, who: whoTook(task, isYourName) })),
    ])
  let suggestions: readonly Proposal[] = []
  /** Told before the list had come, by the id of the suggestion. */
  const nameless = new Map<string, Happening>()

  const stopProposals = history?.watchProposals?.((news) => {
    if (news?.state !== 'waiting' || !isMarkdown(news.path)) return
    const at = Date.now()
    // Who made it is only in the list, which is fetched after this.
    const found = (): Proposal | undefined => suggestions.find(({ id }) => id === news.id)
    wait({
      ready: () => found() !== undefined,
      until: clock() + WHO_MS,
      go() {
        const actor = found()?.actor
        const [told] = tell({ kind: 'proposal', at, proposal: { ...news, ...(actor && { actor }) } })
        if (told && !actor) nameless.set(news.id, told)
      },
    })
  })

  /* -- what happened before -- */

  /** All that is known of it, and what the history has told since. */
  let entries: ChangeEntry[] = []
  /** What was heard of already is with what happened lately. */
  const ofLastDay = (): Happening[] => lastDay(entries.filter(({ id }) => !seenEntries.has(id)), Date.now(), { knows, isYou })
  const toPlay = (): Happening[] => played(entries, Date.now(), { knows, isYou })
  let asked = 0
  /** Gone before the history was asked: its answer says whether the reader may still hear of them. */
  let unsure = new Set<NotePath>()
  const askPast = async (): Promise<void> => {
    if (!history) return forget()
    const mine = ++asked
    unsure = new Set(gone.keys())
    const known = entries.length
    try {
      const kept: ChangeEntry[] = []
      const dayOf = (time: number): string => new Date(time).toDateString()
      let before: string | null = null
      for (let page = 0; page < PAGES; page += 1) {
        const answer = await history.list({ since: Date.now() - BACK_MS, limit: PAGE, ...(before !== null && { before }) })
        kept.push(...answer.entries)
        before = answer.next
        // Newest first: all of the last day is there once an older one is.
        if (before === null || (kept.length > 0 && dayOf(kept.at(-1)!.time) !== dayOf(kept[0]!.time))) break
      }
      if (over || mine !== asked) return
      const named = new Set(kept.flatMap(({ path, from }) => [path, from]))
      for (const path of unsure) if (gone.has(path)) gone.set(path, named.has(path))
      // What it told while it was asked may not be in its answer.
      entries = [...entries.slice(known), ...kept]
      show({ earlier: ofLastDay().reverse(), past: 'here', last: toPlay().at(-1)?.at ?? null })
    } catch {
      // The server is away, or has said no: what comes from now on is shown all the same.
      if (!over && mine === asked) show({ past: 'failed' })
    }
    if (!over && mine === asked) forget()
  }
  let whyTimer: ReturnType<typeof setTimeout> | undefined
  /** Notes went, and nothing said why. */
  const askWhy = (): void => {
    whyTimer ??= setTimeout(() => {
      whyTimer = undefined
      void askPast()
    }, WHY_MS)
  }
  /** What the reader may still hear of one that is told already: null when it names a note that was hidden from them. */
  const still = (one: Happening): Happening | null => {
    if (namedIn(one).every(knows)) return one
    return one.word === 'renamed' && knows(one.to!) ? { ...one, note: one.to! } : null
  }
  const allStill = (all: readonly Happening[]): Happening[] => all.flatMap((one) => still(one) ?? [])
  /** Takes back what is played and said, if it names a note the reader may not know of any more. */
  const hush = (): void => {
    if (playedNow && !still(playedNow)) stopPlaying()
    if (spokenOf.some((one) => still(one) !== one)) {
      spokenOf = []
      show({ spoken: '' })
    }
  }
  /** And whatever else names it. */
  const forget = (): void => {
    hush()
    const lately = allStill(facts.lately)
    if (lately.length !== facts.lately.length || lately.some((one, place) => one !== facts.lately[place])) show({ lately })
    if (missed.length > 0) show({ missed: (missed = allStill(missed)).length })
  }
  const stopHistory = history?.watch((news) => {
    if (news) return heard(news)
    // The connection is back. What was missed goes into the list, and nothing flashes.
    quietUntil = clock() + QUIET_MS
    void askPast()
  })

  /* -- today, played -- */

  let step: ReturnType<typeof setTimeout> | undefined
  let playedNow: Happening | null = null
  const stopPlaying = (): void => {
    clearTimeout(step)
    playedNow = null
    if (facts.line !== null || facts.playing) show({ line: null, playing: false })
  }
  const playAll = (all: readonly Happening[]): void => {
    stopPlaying()
    const pace = paceOf(all.length)
    const next = (place: number): void => {
      if (scene?.isHeld) {
        step = setTimeout(() => next(place), HELD_MS)
        return
      }
      const one = all[place]
      playedNow = one ?? null
      if (one === undefined) {
        show({ line: 'Now.', playing: false })
        step = setTimeout(stopPlaying, NOW_MS)
        return
      }
      scene?.happen(one)
      show({ line: saidEarlier(one, Date.now()), playing: true })
      step = setTimeout(() => next(place + 1), pace)
    }
    next(0)
  }

  /* -- for a screen reader -- */

  let toSay: Happening[] = []
  /** What was said last. */
  let spokenOf: readonly Happening[] = []
  let sayTimer: ReturnType<typeof setTimeout> | undefined
  let saidAt = -Infinity
  const speak = (words: string, of: readonly Happening[] = []): void => {
    saidAt = clock()
    spokenOf = of
    // The same words again are read only when something about them is new.
    show({ spoken: words === facts.spoken ? `${words}\u00a0` : words })
  }
  /** Whether a message at the edge of the page has just said it: that is read out as well. */
  const isSaid = ({ word, who }: Happening): boolean =>
    word === 'suggested' && who !== null && store().toasts.some(({ message }) => message.startsWith(`${who.name} suggested `))
  const say = (one: Happening): void => {
    // What was only looked at is in the list, and the reader knows what they did themselves.
    if (one.who?.key === YOU || one.word === 'read' || one.word === 'found' || isSaid(one)) return
    toSay.push(one)
    sayTimer ??= setTimeout(() => {
      sayTimer = undefined
      const all = allStill(toSay)
      toSay = []
      if (all.length > 0) speak(all.length === 1 ? said(all[0]!) : saidOfMany(all), all)
    }, Math.max(LOOK_MS, saidAt + SAID_MS - clock()))
  }

  /* -- the connection -- */

  let awayTimer: ReturnType<typeof setTimeout> | undefined
  const reach = (): void => {
    clearTimeout(awayTimer)
    const since = awaySince(adapter)
    if (since === null) {
      if (facts.away !== null) show({ away: null })
      return
    }
    // Not longer than that, whatever became of the time of day.
    awayTimer = setTimeout(() => show({ away: awaySince(adapter) }), Math.min(AWAY_MS, Math.max(0, since + AWAY_MS - Date.now())))
  }
  const stopReach = watchReach(adapter, reach)

  const seen = (): void => {
    if (document.visibilityState === 'hidden') stopPlaying()
  }
  document.addEventListener('visibilitychange', seen)

  const stopFolders = hearFolders(place)

  reach()
  void make()
  void askPast()

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    facts: () => facts,
    attach(next) {
      stopPlaying()
      scene = next
      if (scene) scene.onMoved = (key: string, at: Point | null) => void putFolder(names, key, at, (one) => isThere(one))
      if (scene && facts.brain) scene.setBrain(facts.brain)
      hold()
    },
    setWaiting(list) {
      suggestions = list
      for (const { id, actor } of list) {
        const told = nameless.get(id)
        if (!told) continue
        nameless.delete(id)
        const who = whoOf(actor, isYou)
        const withName = (one: Happening): Happening => (one === told ? { ...one, who } : one)
        missed = missed.map(withName)
        show({ lately: facts.lately.map(withName) })
        scene?.named(told.note, who)
      }
      waiting = list.filter((proposal) => whyNotMine(proposal) === undefined)
      hold()
      settle()
    },
    setTasks(tasks, now) {
      claimed = tasks.filter(({ status, claimedBy, claimedUntil }) => status === 'doing' && claimedBy !== null && (claimedUntil ?? Infinity) > now)
      hold()
    },
    play() {
      const today = toPlay()
      if (today.length > 0) playAll(today)
      return today.length > 0
    },
    playMissed() {
      const all = missed.map((one) => ({ ...one, earlier: true as const }))
      missed = []
      show({ missed: 0 })
      playAll(all)
    },
    forgetMissed() {
      missed = []
      show({ missed: 0 })
    },
    stopPlaying,
    sayToday() {
      const words = saidOfToday(ofLastDay(), Date.now())
      if (words !== '') speak(words)
    },
    freeFolders() {
      scene?.freeFolders()
      freeFolders(names)
    },
    stop() {
      over = true
      scene = null
      maker.stop()
      stopStore()
      stopWatch?.()
      stopProposals?.()
      stopHistory?.()
      stopReach()
      stopFolders()
      document.removeEventListener('visibilitychange', seen)
      for (const timer of [restTimer, heldTimer, settleTimer, lookTimer, whyTimer, step, sayTimer, awayTimer]) clearTimeout(timer)
    },
  }
}

/* ---- how it is to be shown ---------------------------------------------- */

export interface Choices {
  /** The list and not the picture. */
  list: boolean
  /** Null: as the system wishes. */
  turn: boolean | null
  still: boolean | null
  say: boolean
  /** When today was last played. */
  played: number
}

const PLAIN: Choices = { list: false, turn: null, still: null, say: true, played: 0 }

export function choicesOf(names: VaultNames): Choices {
  let kept: Partial<Record<keyof Choices, unknown>> = {}
  try {
    kept = Object(JSON.parse(loadVaultList('brain', names)[0] ?? '{}')) as typeof kept
  } catch {
    // Changed by hand: as if nothing had been chosen.
  }
  const truth = <T>(value: unknown, other: T): boolean | T => (typeof value === 'boolean' ? value : other)
  return {
    list: truth(kept.list, PLAIN.list),
    turn: truth(kept.turn, PLAIN.turn),
    still: truth(kept.still, PLAIN.still),
    say: truth(kept.say, PLAIN.say),
    played: typeof kept.played === 'number' ? kept.played : 0,
  }
}

/** What was chosen for this vault on this device, and how to choose something else. */
export function useChoices(): [Choices, (next: Partial<Choices>) => void] {
  const names = useAppStore((state) => state.listsOf)
  const [choices, setChoices] = useState(() => ({ names, now: choicesOf(names) }))
  if (choices.names !== names) setChoices({ names, now: choicesOf(names) })
  const choose = useCallback(
    (next: Partial<Choices>) => {
      // Another tab may show the neurons as well, and have chosen something meanwhile.
      const now = { ...choicesOf(names), ...next }
      saveVaultList('brain', names, [JSON.stringify(now)])
      setChoices((had) => ({ names, now: { ...had.now, ...next } }))
    },
    [names],
  )
  return [choices.now, choose]
}

const TOLD = ['lights']
/** Whether nobody was told on this device yet what the lights mean. */
export const helpIsNew = (): boolean => loadVaultList('brain', []).length === 0
export const helpWasSeen = (): void => void saveVaultList('brain', [], TOLD)

/* ---- for the view -------------------------------------------------------- */

export function useBrain(): { facts: Facts; feed: Feed | null } {
  const adapter = useAppStore((state) => state.adapter)
  const [feed, setFeed] = useState<Feed | null>(null)
  useEffect(() => {
    if (!adapter) return undefined
    const next = startFeed(adapter)
    setFeed(next)
    return () => {
      next.stop()
      setFeed(null)
    }
  }, [adapter])
  const nothing = useMemo(() => ({ subscribe: () => () => {}, facts: () => NOTHING }), [])
  const { subscribe, facts } = feed ?? nothing

  const { list } = useWaiting()
  useEffect(() => feed?.setWaiting(list), [feed, list])
  const { tasks, now } = useBoard()
  useEffect(() => feed?.setTasks(tasks, now), [feed, tasks, now])

  return { facts: useSyncExternalStore(subscribe, facts), feed }
}
