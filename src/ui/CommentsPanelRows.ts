/**
 * SpaceLink — which row of the panel a comment is. A comment has no name of its
 * own in the text: it is told by what is in it and what it is about. All of that
 * can change while somebody types an answer to it, and two can be the same word
 * for word. So a comment gets an id when it is first seen, and keeps it.
 */
import type { Placed } from './CommentsPanelWork'

/** A comment that was seen: its id, and the key it had last (`Placed.key`). */
export interface Known {
  id: string
  key: string
}

/** Which one it is of several that are the same word for word. */
const NTH = / \d+$/

/** A key without that number. */
export const bareKey = (key: string): string => key.replace(NTH, '')

/** Who said what first, and when: the part of a key that stays when the paragraph is changed. */
function firstEntry(key: string): string {
  try {
    return JSON.stringify((JSON.parse(bareKey(key)) as unknown[]).slice(0, 4))
  } catch {
    return key
  }
}

/** The id of each of `placed`, in order, and what is known afterwards. */
export function follow(known: readonly Known[], placed: readonly Placed[]): { ids: string[]; known: Known[] } {
  const left = new Map(known.map((one) => [one.key, one]))
  const ids = placed.map(({ key }) => {
    const id = left.get(key)?.id
    left.delete(key)
    return id
  })
  // What it is about was changed: the same words by the same person in the same minute.
  const alike = new Map<string, Known[]>()
  for (const one of left.values()) alike.set(firstEntry(one.key), [...(alike.get(firstEntry(one.key)) ?? []), one])
  const taken = new Set(known.map(({ id }) => id))
  const all = placed.map(({ key }, at): string => {
    const same = ids[at] ?? alike.get(firstEntry(key))?.shift()?.id
    if (same !== undefined) return same
    let id = key
    for (let nth = 1; taken.has(id); nth += 1) id = `${key} ${nth}`
    taken.add(id)
    return id
  })
  const used = new Set(all)
  // One that is not there now can come back: a change that was refused, or taken back.
  return { ids: all, known: [...placed.map(({ key }, at) => ({ id: all[at]!, key })), ...known.filter(({ id }) => !used.has(id))] }
}

/** A comment that was deleted here, in the place where it was. */
export interface Gone {
  id: string
  /** `bareKey` of it, and how many such comments were left: one more, and it is back. */
  key: string
  left: number
  /** The comment it stood above; null for the last. */
  before: string | null
  /** False when it could not be put back, which has been said. */
  restore(): Promise<boolean>
}

/** Those that are still gone. */
export function stillGone(gone: readonly Gone[], placed: readonly Placed[]): readonly Gone[] {
  const isGone = ({ key, left }: Gone): boolean => placed.filter((one) => bareKey(one.key) === key).length <= left
  return gone.every(isGone) ? gone : gone.filter(isGone)
}

/** The rows by id, with the deleted ones where they were. */
export function withGone(ids: readonly string[], gone: readonly Gone[]): (string | Gone)[] {
  const all: (string | Gone)[] = [...ids]
  const idOf = (one: string | Gone): string => (typeof one === 'string' ? one : one.id)
  let left = [...gone]
  while (left.length > 0) {
    const next = left.filter((one) => {
      const at = one.before === null ? all.length : all.findIndex((other) => idOf(other) === one.before)
      if (at >= 0) all.splice(at, 0, one)
      return at < 0
    })
    if (next.length === left.length) return [...all, ...next]
    left = next
  }
  return all
}
