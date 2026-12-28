/**
 * SpaceLink — who changed something today, each with the last they did, and how
 * much waits for the reader. It stands at the top right of the brain, and in
 * the list.
 */
import type { JSX } from 'react'

import { colourOf } from '../../core/brain/colours'
import type { Look } from '../../core/brain/colours'
import type { Happening, Who } from '../../core/brain/lights'
import { said } from '../../core/brain/words'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { clockOf, count } from '../changeWords'
import type { Facts } from './useBrain'

/** So many have a row of their own. */
const ROWS = 8

export interface Row {
  who: Who
  /** What they last did, without their name: `changed "Plan"`. */
  did: string
  one: Happening
}

/** Each who did something on the day of `now`, whoever was last first. */
export function rowsOf({ lately, earlier }: Pick<Facts, 'lately' | 'earlier'>, now: number): Row[] {
  const day = new Date(now).toDateString()
  const rows = new Map<string, Row>()
  for (const one of [...lately, ...earlier]) {
    if (one.who === null || rows.has(one.who.key) || new Date(one.at).toDateString() !== day) continue
    const words = said(one).replace(/( outside SpaceLink)?\.$/, '')
    const name = `${one.who.name} `
    rows.set(one.who.key, { who: one.who, did: words.startsWith(name) ? words.slice(name.length) : words, one })
  }
  return [...rows.values()].sort((a, b) => b.one.at - a.one.at)
}

/** Where the note of a happening is now. */
export const noteOf = ({ word, note, to }: Happening): NotePath => (word === 'renamed' && to !== undefined ? to : note)

/** `2 wait for you`, and the way there. Nothing while nothing waits. */
export function Waits(): JSX.Element | null {
  const waiting = useAppStore((state) => state.waitingCount)
  if (waiting === 0) return null
  return (
    <button type="button" className="brain-waits" onClick={() => useAppStore.getState().openChanges({ waiting: true })}>
      {waiting === 1 ? '1 waits for you' : `${waiting.toLocaleString('en')} wait for you`}
    </button>
  )
}

export function Today({ rows, look, onNote }: { rows: readonly Row[]; look: Look; onNote(path: NotePath): void }): JSX.Element {
  const notes = useAppStore((state) => state.notes)
  return (
    <ul className="brain-who">
      {rows.slice(0, ROWS).map(({ who, did, one }) => {
        const note = noteOf(one)
        const parts = (
          <>
            <b>{who.kind === 'outside' ? 'Outside SpaceLink' : who.name}</b>
            <time dateTime={new Date(one.at).toISOString()}>{clockOf(one.at)}</time>
            <span title={did}>{did}</span>
          </>
        )
        return (
          <li key={who.key} style={{ '--who': colourOf(who, look) } as React.CSSProperties}>
            {notes.has(note) ? (
              <button type="button" onClick={() => onNote(note)}>
                {parts}
              </button>
            ) : (
              <div>{parts}</div>
            )}
          </li>
        )
      })}
      {rows.length > ROWS && <li className="brain-more">and {count(rows.length - ROWS, 'other')}</li>}
    </ul>
  )
}

/** The card over the picture. Without a history nobody knows who it was, and there is none. */
export function HereNow({ facts, look, now, onNote }: { facts: Facts; look: Look; now: number; onNote(path: NotePath): void }): JSX.Element | null {
  const waiting = useAppStore((state) => state.waitingCount)
  const rows = rowsOf(facts, now)
  if (facts.past === 'none' || facts.past === 'asked') return null
  if (rows.length === 0 && waiting === 0 && facts.past === 'failed') return null
  return (
    <section className={`brain-card brain-today${rows.length === 0 ? ' is-quiet' : ''}`} aria-label="Today">
      <h2>Today</h2>
      {rows.length === 0 ? <p>Nothing has changed yet.</p> : <Today rows={rows} look={look} onNote={onNote} />}
      <Waits />
    </section>
  )
}
