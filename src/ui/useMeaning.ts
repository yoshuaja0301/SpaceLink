/**
 * SpaceLink — search by meaning, as the open vault's server does it: what state
 * it is in, and the two questions the app asks. Loaded late (`meaningParts.ts`).
 *
 * It is an extra beside the search for words. Out of reach, off or broken it
 * answers nothing, and says nothing: only the settings say why.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { parseQuery } from '../core/search/engine'
import { useAppStore } from '../state/store'
import type { MeaningHit, MeaningState, Note, NotePath, VaultMeaning } from '../types'

/* ---- the state ---------------------------------------------------------- */

interface Known {
  /** null: the server does not know it. undefined: it has not said yet. */
  state: MeaningState | null | undefined
  at: number
  /** It was asked, and has never said anything. */
  silent?: boolean
  /** The question on its way. One that is not in here any more was overtaken, and its answer is not taken. */
  asking: Promise<boolean> | null
}

const known = new WeakMap<VaultMeaning, Known>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function knownOf(meaning: VaultMeaning): Known {
  let now = known.get(meaning)
  if (!now) known.set(meaning, (now = { state: undefined, at: -Infinity, asking: null }))
  return now
}

function learn(meaning: VaultMeaning, state: MeaningState | null | undefined): void {
  Object.assign(knownOf(meaning), { state, at: Date.now(), silent: false })
  tell()
}

function tell(): void {
  for (const listener of [...listeners]) listener()
}

/** How long what the server last said of itself is good enough before a question, in ms. */
const FRESH_MS = 10_000

/**
 * Ask the server, unless it was asked less than `fresh` ms ago. Never fails:
 * what it said last holds until it says more. False: it did not answer.
 */
export function askState(meaning: VaultMeaning, fresh = 0): Promise<boolean> {
  const now = knownOf(meaning)
  if (now.asking) return now.asking
  if (Date.now() - now.at < fresh) return Promise.resolve(true)
  const asking: Promise<boolean> = meaning
    .state()
    .then(
      (state) => {
        if (now.asking === asking) learn(meaning, state)
        return true
      },
      () => {
        // Asked in vain counts as well, or every letter typed would ask again.
        now.at = Date.now()
        now.silent = now.state === undefined
        tell()
        return false
      },
    )
    .finally(() => {
      if (now.asking === asking) now.asking = null
    })
  now.asking = asking
  return asking
}

/** Turn it on or off. A refusal is thrown in the server's words. */
export async function turnMeaning(meaning: VaultMeaning, on: boolean): Promise<void> {
  const now = knownOf(meaning)
  // What is still on its way was said before this, or may have been.
  now.asking = null
  const state = await meaning.turn(on)
  now.asking = null
  learn(meaning, state)
}

/** What the server last said; undefined until it has, and null when it does not know search by meaning. */
export function useMeaningState(meaning: VaultMeaning | undefined): MeaningState | null | undefined {
  return useSyncExternalStore(subscribe, () => (meaning ? knownOf(meaning).state : undefined))
}

/** Whether it was asked what state it is in and has never answered. */
export const useIsSilent = (meaning: VaultMeaning | undefined): boolean =>
  useSyncExternalStore(subscribe, () => meaning !== undefined && knownOf(meaning).silent === true)

/** The same, asked again for every other `about`: a note, a search. */
export function useAskedState(meaning: VaultMeaning | undefined, about?: unknown): MeaningState | null | undefined {
  useEffect(() => {
    if (meaning) void askState(meaning, FRESH_MS)
  }, [meaning, about])
  // While it was away it may have been turned on or off, and what was asked then got no answer.
  useEffect(() => meaning?.watch?.(() => void askState(meaning)), [meaning])
  return useMeaningState(meaning)
}

export const canAnswer = (state: MeaningState | null | undefined): boolean =>
  state?.state === 'ready' || state?.state === 'building'

/* ---- a question --------------------------------------------------------- */

/** The waits before asking once more while the server is still reading the notes, in ms. */
const AGAIN_MS = [2000, 4000, 8000, 16_000, 32_000]

interface Answer {
  hits: MeaningHit[]
  complete: boolean
  /** There is none: the server is out of reach, or it does not work. */
  failed?: true
}

/**
 * The answer to `question`, or null while there is none. An answer to another
 * question, of another vault, or from before the rules changed is never given.
 * `again`: when it changes, the same question is asked anew, and its last
 * answer stands until then. `held`: nothing is asked now, as the question is
 * about to be another one.
 */
function useAnswer(
  meaning: VaultMeaning | undefined,
  question: string | null,
  ask: (meaning: VaultMeaning, question: string, signal: AbortSignal) => Promise<Answer>,
  waits: { first: number; again: number },
  { again, held = false }: { again?: unknown; held?: boolean },
): Answer | null {
  const usable = canAnswer(useMeaningState(meaning))
  const rules = useAppStore((state) => state.accessEpoch)
  const [last, setLast] = useState<(Answer & { of: readonly unknown[]; again: unknown }) | null>(null)
  const latest = useRef({ ask, waits, last })
  latest.current = { ask, waits, last }
  /** How often the server came back to a question that had failed: nobody else would ask that one again. */
  const [retries, setRetries] = useState(0)
  useEffect(() => meaning?.watch?.(() => void (latest.current.last?.failed && setRetries((count) => count + 1))), [meaning])

  useEffect(() => {
    // Once it is on, this runs again.
    if (!meaning || question === null || !usable || held) return undefined
    const of = [meaning, question, rules] as const
    const isOf = (answer: { of: readonly unknown[] } | null): boolean => answer !== null && of.every((part, at) => part === answer.of[at])
    const before = latest.current.last
    if (isOf(before) && before?.complete && !before.failed && before.again === again) return undefined
    const stop = new AbortController()
    let tries = 0
    const go = async (): Promise<void> => {
      try {
        const answer = await latest.current.ask(meaning, question, stop.signal)
        if (stop.signal.aborted) return
        setLast({ ...answer, of, again })
        if (!answer.complete && tries < AGAIN_MS.length) timer = setTimeout(() => void go(), AGAIN_MS[tries++])
      } catch {
        if (stop.signal.aborted) return
        if (!isOf(latest.current.last)) setLast({ hits: [], complete: true, failed: true, of, again })
        // Turned off meanwhile, perhaps.
        await askState(meaning)
      }
    }
    let timer = setTimeout(() => void go(), isOf(before) && !before?.failed ? latest.current.waits.again : latest.current.waits.first)
    return () => {
      stop.abort()
      clearTimeout(timer)
    }
  }, [meaning, question, rules, usable, again, held, retries])

  return last && usable && last.of[0] === meaning && last.of[1] === question && last.of[2] === rules ? last : null
}

/* ---- notes close to what is searched for --------------------------------- */

/** Shorter ones mean nothing yet. */
const SHORTEST_QUERY = 3
/** From here up a note may be about it, and lower ones are mostly not. */
const SEARCH_FLOOR = 0.25
export const HITS_SHOWN = 8
/** The most the server gives. */
const MOST_HITS = 200

/**
 * What to ask for `query`: null when it is anything but plain words. Whoever
 * types a tag, a quote or `-word` says exactly what they want.
 */
export function plainWords(query: string): string | null {
  const words = query.trim().split(/\s+/)
  const { terms } = parseQuery(query)
  // An operator leaves fewer terms than there are words, or an empty one like `tag:` does.
  // One that is still being typed, or has a mistake in it, is taken for a term.
  const plain = terms.length === words.length && !terms.some((term) => /^[[/]/.test(term)) && !query.includes('"')
  const asked = words.join(' ')
  return plain && [...asked].length >= SHORTEST_QUERY ? asked : null
}

/** What the server is asked for `query`: what is behind `meaning:`, or plain words. */
export const askedBy = (query: string): string | null => parseQuery(query).meaning ?? plainWords(query)

/** A word nobody searches for. */
const MARK = '\u2063'

/** The query without the `meaning:` that counts: its words are looked for as words. */
export function asWords(query: string): string {
  for (const found of query.matchAll(/(?<=^|\s)meaning:(?:"([^"]*)"?|(\S+))/gi)) {
    const [all, quoted, bare] = found
    const words = (quoted ?? bare ?? '').trim()
    const [before, after] = [query.slice(0, found.index), query.slice(found.index + all.length)]
    // It may stand in a quote or a pattern, where it is only text: then another word in it changes nothing.
    const marked = before + all.replace(/^meaning:"?/i, (start) => start + MARK) + after
    if (words === '' || !parseQuery(marked).meaning?.startsWith(MARK)) continue
    // What would be an operator without the quotes keeps them.
    return before + (plainWords(words) === null && quoted !== undefined ? `"${words}"` : words) + after
  }
  return query
}

/** A place in a note, by what it says. */
interface Passage {
  line: number
  text: string
}

/** Where `passage` is in `text` now: on its line, or else on the nearest one that says the same. Null when it is gone. */
export function passageIn(text: string, passage: Passage): Passage | null {
  const lines = text.split('\n')
  if (lines[passage.line - 1] === passage.text) return passage
  let found: number | null = null
  lines.forEach((line, at) => {
    if (line === passage.text && (found === null || Math.abs(at + 1 - passage.line) < Math.abs(found - passage.line))) found = at + 1
  })
  return found === null ? null : { line: found, text: passage.text }
}

/** A note close to what is searched for. */
export interface CloseNote {
  note: Note
  /** Where; null when the note is not the one the server read, and it cannot be told. */
  passage: Passage | null
}

/** Which of some notes fit the rest of a query. */
export type Fitting = (notes: ReadonlyMap<NotePath, Note>) => ReadonlySet<NotePath>

/**
 * The notes closest to `query`, best first, without those in `besides`; null
 * while the server has not said. Only notes this app holds, with its own text.
 * A few, or with `fitting` all that the server gives and that fit.
 */
export function useCloseNotes(
  meaning: VaultMeaning | undefined,
  query: string | null,
  notes: ReadonlyMap<NotePath, Note>,
  besides: ReadonlySet<NotePath>,
  wait: number,
  held: boolean,
  fitting?: Fitting,
): { close: CloseNote[]; complete: boolean; failed: boolean } | null {
  const count = besides.size
  const answer = useAnswer(
    meaning,
    query,
    // Enough for the ones that are in the list already, and a few this app does not have yet.
    (of, words, signal) => of.search(words, fitting ? MOST_HITS : Math.min(MOST_HITS, count + 2 * HITS_SHOWN), signal),
    { first: wait, again: wait },
    { held },
  )
  // The place the server named, kept by its text: the note may be edited while it is shown.
  const places = useMemo(() => ({ of: answer, at: new Map<NotePath, { note: Note; passage: Passage | null }>() }), [answer])

  return useMemo(() => {
    if (!answer) return null
    const close: CloseNote[] = []
    const fits = fitting?.(new Map(answer.hits.flatMap(({ path }) => (notes.has(path) ? [[path, notes.get(path)!]] : []))))
    for (const hit of answer.hits) {
      if (!fits && close.length === HITS_SHOWN) break
      const note = notes.get(hit.path)
      if (!note || hit.score < SEARCH_FLOOR || besides.has(hit.path) || fits?.has(hit.path) === false) continue
      let place = places.at.get(hit.path)
      if (place?.note !== note) {
        // In another version than the server read, that line may be about something else.
        const same = hit.hash === undefined || (meaning?.holds?.(note.content, hit.hash) ?? true)
        const text = same && hit.line !== undefined ? note.content.split('\n')[hit.line - 1] : undefined
        const before = same ? null : (place?.passage ?? null)
        place = { note, passage: text?.trim() ? { line: hit.line!, text } : before && passageIn(note.content, before) }
        places.at.set(hit.path, place)
      }
      close.push(place)
    }
    return { close, complete: answer.complete, failed: answer.failed === true }
  }, [answer, notes, besides, places, meaning, fitting])
}

/* ---- notes close to a note ------------------------------------------------ */

const RELATED_FLOOR = 0.3
/** How long a note has to be open before the server is asked, and how long after it was saved, in ms. */
const OPEN_MS = 500
const SAVED_MS = 3000

/** The notes closest to the one at `path`, best first, without those linked either way; null while the server has not said. */
export function useRelated(
  meaning: VaultMeaning | undefined,
  path: NotePath | null,
): { related: Note[]; complete: boolean; failed: boolean } | null {
  const notes = useAppStore((state) => state.notes)
  const index = useAppStore((state) => state.index)
  const text = path === null ? undefined : notes.get(path)?.content
  const dirty = useAppStore((state) => path !== null && state.dirty.has(path))
  // What the server can have read: while something is typed, the text from before.
  const saved = useRef<{ path: NotePath | null; text: string | undefined }>({ path: null, text: undefined })
  if (!dirty || saved.current.path !== path) saved.current = { path, text }

  const linked = useMemo(() => {
    const { outgoingFor, backlinksFor } = useAppStore.getState()
    return new Set(path === null ? [] : [...outgoingFor(path), ...backlinksFor(path)].map((group) => group.source).concat(path))
    // The two read the index.
  }, [path, index])

  const answer = useAnswer(
    meaning,
    path,
    (of, note, signal) => of.related(note, Math.min(MOST_HITS, linked.size + 2 * HITS_SHOWN), signal),
    { first: OPEN_MS, again: SAVED_MS },
    { again: saved.current.text },
  )

  return useMemo(() => {
    if (!answer) return null
    const related = answer.hits
      .flatMap((hit) => (hit.score >= RELATED_FLOOR && !linked.has(hit.path) ? (notes.get(hit.path) ?? []) : []))
      .slice(0, HITS_SHOWN)
    return { related, complete: answer.complete, failed: answer.failed === true }
  }, [answer, linked, notes])
}

/* ---- the settings ---------------------------------------------------------- */

/** Set when somebody comes to the settings for this: they are long, and it is not at the top. */
let wanted = false

export function openMeaningSettings(): void {
  wanted = true
  window.dispatchEvent(new CustomEvent('spacelink:open-settings'))
}

/** Whether the settings were opened for this. Asked once. */
export function takeWanted(): boolean {
  const was = wanted
  wanted = false
  return was
}
