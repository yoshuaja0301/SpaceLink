/**
 * SpaceLink — a round of renames and moves, and what links could lead to before
 * it: for what has to follow all of them at once.
 */
import type { Note, NotePath, VaultIndex } from '../../types'
import { basenameOf, buildIndex, leadOf } from './index'
import type { Follow } from './follow'

export interface Move {
  from: NotePath
  to: NotePath
  /** Whether there was one at `to` that this was put into, as `whenMoved` tells it. Left out where nobody knows. */
  joined?: boolean
}

type Files = readonly { path: NotePath }[]

/** What links could lead to at one time: the notes, and the files that are none. */
export interface Known {
  index: VaultIndex
  files: Files
}

/**
 * Where everything is after all moves, by where it was before the first; also what
 * is back where it was. The moves are in the order they were made.
 */
export function endsOf(moves: readonly Move[]): Map<NotePath, NotePath> {
  /** What is at a path by now, by where it was at first. */
  const at = new Map<NotePath, NotePath[]>()
  const left = new Set<NotePath>()
  for (const { from, to, joined } of moves) {
    if (from === to) continue
    // What is made at a path that was left is new, and nothing led to it before.
    const come = at.get(from) ?? (left.has(from) ? [] : [from])
    at.delete(from)
    left.add(from)
    // Something may have been there already: a note that another is put into.
    const there = at.get(to) ?? (left.has(to) || joined === false ? [] : [to])
    for (const one of come) there.push(one)
    at.set(to, there)
  }
  const ends = new Map<NotePath, NotePath>()
  for (const [to, ones] of at) for (const from of ones) ends.set(from, to)
  return ends
}

/**
 * What there was before the moves, made of what there is now. Once for a round
 * of moves, however many canvases there are.
 *
 * A note that is at a new path is put back under its old one. It stays under the
 * new one as well if it was put into one that was there, or if nobody says
 * whether it was. Then a link whose bare name it took from another note cannot
 * be told from one that meant the note at the new path, and is left.
 */
export function knownBefore(notes: ReadonlyMap<NotePath, Note>, files: Files, moves: readonly Move[]): Known {
  const then = new Map(notes)
  const paths = new Map(files.map((file) => [file.path, file]))
  const there = new Set(files.map((file) => file.path))
  for (const { to } of moves) {
    then.delete(to)
    paths.delete(to)
  }
  for (const [from, to] of endsOf(moves)) {
    const note = notes.get(to)
    if (note) then.set(from, { ...note, path: from, name: basenameOf(from) })
    if (there.has(to)) paths.set(from, { path: from })
  }
  return { index: buildIndex(then), files: [...paths.values()] }
}

/** How links follow the moves. */
export function followAll(ends: ReadonlyMap<NotePath, NotePath>, before: Known, after: Known): Follow {
  return {
    before: (target, from, isPicture) => leadOf(target, from, before.index, before.files, isPicture),
    after: (target, from, isPicture) => leadOf(target, from, after.index, after.files, isPicture),
    ends: (path) => ends.get(path) ?? path,
  }
}
