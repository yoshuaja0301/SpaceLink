/** SpaceLink — what happened today, chosen and paced so that it can be played in a few seconds. */
import type { ChangeEntry } from '../../types'
import { endOf, followFiles } from '../history/changes'
import { happeningsOf } from './lights'
import type { BrainWorld, Happening } from './lights'

/** The most that is played. */
export const MOST = 60

/** How far back the last day with a change may be. */
const DAYS = 30

/**
 * All happenings of today, or of the last day that has any, in their order and
 * each with `earlier`. `entries` in any order; those of the last thirty days
 * are enough.
 */
export function lastDay(entries: readonly ChangeEntry[], now: number, { knows, isYou }: Pick<BrainWorld, 'knows' | 'isYou'>): Happening[] {
  const { fileOf, nameOf } = followFiles(entries)
  // A light needs a note that is there: what a note was called this morning counts as the same note.
  const nameNow = (entry: ChangeEntry): string => nameOf.get(fileOf.get(entry.id)!)!
  const today = new Date(now)
  const first = new Date(today.getFullYear(), today.getMonth(), today.getDate() - DAYS).getTime()
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime()
  const inOrder = [...new Map(entries.map((entry) => [entry.id, entry])).values()]
    .filter((entry) => endOf(entry) >= first && endOf(entry) < tomorrow && knows(nameNow(entry)))
    .sort((a, b) => endOf(b) - endOf(a) || (a.id < b.id ? 1 : -1))

  // From the newest back, until a day is over that had something.
  const day: ChangeEntry[] = []
  for (const entry of inOrder) {
    if (day.length > 0 && new Date(endOf(entry)).toDateString() !== new Date(endOf(day[0]!)).toDateString()) break
    day.push(entry)
  }
  const shown: Happening[] = []
  for (const entry of day.reverse()) {
    const path = nameNow(entry)
    // A name it had only for a while: nothing has it now, so there is nothing to light.
    if (entry.action === 'rename' && entry.path !== path) continue
    const named = entry.action === 'rename' ? entry : { ...entry, path }
    // Its old names are told to whoever may see the note.
    const world: BrainWorld = { knows: (name) => name === path || name === entry.path || name === entry.from, isYou, shown: shown.slice(-MOST) }
    shown.push(...happeningsOf({ kind: 'entry', at: endOf(entry), entry: named, earlier: true }, world))
  }
  return shown
}

/** The same, thinned out evenly to `MOST`: the first and the last are always among them. */
export function played(entries: readonly ChangeEntry[], now: number, world: Pick<BrainWorld, 'knows' | 'isYou'>): Happening[] {
  const all = lastDay(entries, now, world)
  if (all.length <= MOST) return all
  return Array.from({ length: MOST }, (_, i) => all[Math.round((i * (all.length - 1)) / (MOST - 1))]!)
}

/** Milliseconds from one to the next: 600 for a few, less for many, so that all of it is over in twenty seconds. */
export function paceOf(count: number): number {
  return count === 0 ? 0 : Math.min(600, 20_000 / count)
}
