/**
 * SpaceLink — "Close in meaning", under what the search found by its words. For
 * a query with `meaning:` in it these are all there is, and when there can be
 * none it says why, as nothing else would.
 *
 * Its rows go to the panel (`onRows`), which puts them after its own in the
 * list the keys walk. So an answer that comes late never moves what is chosen.
 */
import type { JSX, Ref } from 'react'
import { useId, useLayoutEffect, useMemo, useRef } from 'react'

import { parseQuery, searchNotes } from '../core/search/engine'
import { useAppStore } from '../state/store'
import type { MeaningState, Note, NotePath, SearchHit } from '../types'
import { Icon } from './Icon'
import { whyNoBookmarks } from './packs/finding'
import type { ResultRow } from './SearchPanel'
import { asWords, askedBy, canAnswer, openMeaningSettings, useAskedState, useCloseNotes, useIsSilent } from './useMeaning'
import type { Fitting } from './useMeaning'

/** Typing has rested for `DEBOUNCE_MS` of the panel already: together 300 ms. */
const WAIT_MS = 180
const LONGEST_LINE = 200

/** One line of a note, as a row can show it. */
function shortened(text: string): string {
  // By characters, so that none is cut in half; the rest of a huge line is not looked at.
  const start = [...text.trim().slice(0, 2 * LONGEST_LINE + 2)]
  return start.length > LONGEST_LINE ? `${start.slice(0, LONGEST_LINE).join('').trimEnd()}…` : start.join('')
}

export interface MeaningHitsProps {
  /** What the list above was searched for, in these notes, and what was found. */
  query: string
  notes: ReadonlyMap<NotePath, Note>
  results: readonly SearchHit[]
  /** How many rows are above these. */
  offset: number
  selected: number
  register(key: string): Ref<HTMLButtonElement>
  /** `select`: where the chosen row is now, when it is one of these and has moved. */
  onRows(rows: readonly ResultRow[], select?: number): void
  onOpen(row: ResultRow, index: number, newTab: boolean): void
}

const NONE: readonly ResultRow[] = []

/** Why a search by meaning finds nothing, in words; null when it can be made, or the server is still to say. */
function whyNone(state: MeaningState | null | undefined, isOutOfReach: boolean): string | null {
  if (isOutOfReach) return 'This search needs the server, which cannot be reached now.'
  if (state === undefined || canAnswer(state)) return null
  if (state?.state === 'downloading') return 'This search goes by meaning, which is still being made ready. Try again in a moment, or search for the words.'
  if (state?.state === 'failed') return 'This search goes by meaning, which does not work now. Settings say why. Until then, search for the words.'
  // Who cannot turn it on is not sent to look for it.
  return state?.mayChange
    ? 'This search goes by meaning, which is off. Turn it on in Settings, or search for the words.'
    : 'This search goes by meaning, which is off here. You can search for the words.'
}

/** Bookmarks it as it is, so that it finds the same way when it is opened. */
async function bookmarkMeaning(words: string): Promise<void> {
  try {
    await (await import('./findingParts')).bookmarking.bookmarkSearch(`meaning:"${words}"`)
  } catch {
    useAppStore.getState().pushToast('That could not be loaded. Check the connection and try again, or reload the app.', 'error')
  }
}

export function MeaningHits({ query, notes, results, offset, selected, register, onRows, onOpen }: MeaningHitsProps): JSX.Element | null {
  const meaning = useAppStore((state) => state.adapter?.meaning)
  const words = askedBy(query)
  const byMeaning = useMemo(() => parseQuery(query).meaning !== null, [query])
  const state = useAskedState(meaning, words)
  const found = useMemo(() => new Set(results.map((hit) => hit.path)), [results])
  // Somebody is typing on: what they search for is not what the list shows yet.
  const typing = useAppStore((store) => askedBy(store.searchQuery) !== words)
  const fitting = useMemo<Fitting | undefined>(
    () => (byMeaning ? (some) => new Set(searchNotes(query, new Map(some), { limit: some.size, maxMatchesPerNote: 1 }).map(({ path }) => path)) : undefined),
    [byMeaning, query],
  )
  const answer = useCloseNotes(meaning, words, notes, found, WAIT_MS, typing, fitting)
  const isSilent = useIsSilent(meaning)
  const title = useId()

  const rows = useMemo(
    () =>
      answer?.close.map(({ note, passage }): ResultRow => ({
        key: `meaning:${note.path}`,
        kind: 'meaning',
        hit: { path: note.path, title: note.parsed.title || note.name, score: 0, matches: [], total: 0 },
        match: passage && { line: passage.line, text: shortened(passage.text), ranges: [] },
      })) ?? NONE,
    [answer],
  )
  // Before the screen is drawn, so that no key meets rows that are not there any more.
  const last = useRef({ rows, offset })
  useLayoutEffect(() => {
    const chosen = last.current.rows[selected - last.current.offset]
    last.current = { rows, offset }
    const at = chosen ? rows.findIndex((row) => row.key === chosen.key) : -1
    onRows(rows, !chosen ? undefined : at >= 0 ? offset + at : Math.max(0, Math.min(selected, offset + rows.length - 1)))
    // Only when the rows are others or have moved, and not when another one is chosen.
  }, [onRows, rows, offset])
  useLayoutEffect(() => () => onRows(NONE), [onRows])

  if (byMeaning) {
    const why = whyNone(meaning === undefined ? null : state, isSilent || (answer?.failed ?? false))
    if (why !== null) {
      return (
        <div className="empty-state meaning-none" role="status">
          <p>{why}</p>
          {state?.state === 'off' && state.mayChange && (
            <button type="button" className="empty-state-action" onClick={openMeaningSettings}>
              Open settings
            </button>
          )}
          <button type="button" className="empty-state-action" onClick={() => useAppStore.getState().setSearchQuery(asWords(query))}>
            Search for the words
          </button>
        </div>
      )
    }
    if (answer?.complete && rows.length === 0) return <p className="empty-state">No notes are close to this in meaning.</p>
  } else if (results.length === 0 && words !== null && state?.state === 'off' && state.mayChange) {
    return (
      <div className="meaning-hint">
        <p>Search by meaning can find notes that use other words.</p>
        <button type="button" className="empty-state-action" onClick={openMeaningSettings}>
          Turn on in Settings
        </button>
      </div>
    )
  }
  if (!answer) return null
  return (
    <>
      {rows.length > 0 && (
        <section className="meaning-hits" aria-labelledby={title}>
          <div className="meaning-title">
            <h3 id={title}>Close in meaning</h3>
            {!byMeaning && whyNoBookmarks() === null && (
              <button type="button" title="Bookmark this search by meaning" onClick={() => void bookmarkMeaning(words!)}>
                <Icon name="bookmark" size={13} />
                Bookmark this search by meaning
              </button>
            )}
          </div>
          {rows.map((row, at) => {
            const index = offset + at
            const chosen = index === selected
            return (
              <button
                key={row.key}
                type="button"
                ref={register(row.key)}
                className={chosen ? 'meaning-hit is-selected' : 'meaning-hit'}
                aria-current={chosen || undefined}
                title={row.match ? `${row.hit.path}, line ${row.match.line}` : row.hit.path}
                data-preview={row.hit.path}
                onClick={(event) => onOpen(row, index, event.metaKey || event.ctrlKey)}
              >
                <span className="meaning-hit-name">
                  <span className="search-result-name">{row.hit.title}</span>
                  <span className="search-result-path">{row.hit.path}</span>
                </span>
                {row.match && <span className="meaning-hit-line">{row.match.text}</span>}
              </button>
            )
          })}
        </section>
      )}
      {!answer.complete && <p className="meaning-note">Still reading your notes, so some may be missing.</p>}
    </>
  )
}
