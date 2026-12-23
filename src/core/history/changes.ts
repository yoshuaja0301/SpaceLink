/**
 * The list of changes, as it is shown: which belong together, and which are
 * about the same file.
 */
import type { Actor, ChangeEntry, NotePath } from '../../types'

/** Changes of one person further apart than this are two sittings. */
const SITTING_MS = 30 * 60_000

export interface ChangeGroup {
  /** Stays the same while newer changes join the group. */
  key: string
  actor: Actor
  session?: string
  /** When the first of the changes was made, and when the last. */
  from: number
  to: number
  /** How many files it is about, whatever they were called in between. */
  notes: number
  /** Newest first. */
  entries: ChangeEntry[]
}

/** Whether two are the same person or program. The name is only for reading. */
export function sameActor(a: Actor, b: Actor): boolean {
  return a.kind === b.kind && a.via === b.via && a.id === b.id
}

/** When the last save an entry stands for was made. */
export const endOf = (entry: ChangeEntry): number => entry.until ?? entry.time

/** Newest first. The ids sort by time, also within one millisecond. */
export function newestFirst(entries: readonly ChangeEntry[]): ChangeEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  return [...byId.values()].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}

/**
 * Groups by who made the changes and in which session; without a session,
 * until nothing happened for half an hour. What others did in between does not
 * split a group. The group with the newest change comes first.
 */
export function groupChanges(entries: readonly ChangeEntry[]): ChangeGroup[] {
  const groups: ChangeGroup[] = []
  /** For each actor and session the group that older changes may still join. */
  const open = new Map<string, ChangeGroup>()
  for (const entry of newestFirst(entries)) {
    const { actor } = entry
    // What an AI that names no session gets from the server.
    const session = entry.session === 'none' ? undefined : entry.session
    const whose = JSON.stringify([actor.kind, actor.via, actor.id, session])
    let group = open.get(whose)
    if (!group || (session === undefined && group.from - endOf(entry) > SITTING_MS)) {
      group = { key: entry.id, actor, ...(session === undefined ? {} : { session }), from: entry.time, to: endOf(entry), notes: 0, entries: [] }
      groups.push(group)
      open.set(whose, group)
    }
    group.entries.push(entry)
    group.key = entry.id
    group.from = Math.min(group.from, entry.time)
    group.to = Math.max(group.to, endOf(entry))
  }
  for (const group of groups) group.notes = countFiles(group.entries)
  return groups
}

/** How many files the entries are about; a renamed one counts once. */
export function countFiles(entries: readonly ChangeEntry[]): number {
  const { fileOf } = followFiles(entries)
  return new Set(fileOf.values()).size
}

export interface FollowedFiles {
  /** Which file each entry is about, by the entry's id. The numbers mean nothing else. */
  fileOf: Map<string, number>
  /** What each file is called after the last entry, or was called when it was deleted. */
  nameOf: Map<number, NotePath>
}

/**
 * Tells the files apart that the entries are about: one keeps its number when
 * it is renamed, and another file that gets its old name does not have it. A
 * file made anew where one was deleted counts as that one.
 */
export function followFiles(entries: readonly ChangeEntry[]): FollowedFiles {
  const fileOf = new Map<string, number>()
  const nameOf = new Map<number, NotePath>()
  /** The file that has a name, or had it last. */
  const at = new Map<NotePath, number>()
  for (const entry of newestFirst(entries).reverse()) {
    const name = entry.action === 'rename' ? (entry.from ?? entry.path) : entry.path
    let file = at.get(name)
    if (file === undefined) at.set(name, (file = nameOf.size))
    if (entry.action === 'rename') {
      at.delete(name)
      at.set(entry.path, file)
    }
    nameOf.set(file, entry.path)
    fileOf.set(entry.id, file)
  }
  return { fileOf, nameOf }
}
