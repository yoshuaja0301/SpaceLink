/**
 * What has to be done to take changes back.
 *
 * An undo never puts an old file in place of the present one. It takes one
 * change out of it: `merge3(base = after, ours = present, theirs = before)`,
 * so what was written since stays. This file only says what to do, in which
 * order; reading, asking and writing are the caller's.
 */
import type { ChangeAction, ChangeEntry, NotePath } from '../../types'
import { baseName, dirName } from '../vault/paths'
import { followFiles, newestFirst } from './changes'

/** The most changes one write may say it takes back. The server refuses more. */
export const MOST_UNDONE_AT_ONCE = 100

export interface UndoStep {
  /**
   * What was done, all in all, and is taken back:
   * - `edit`: put `before` back in the present text;
   * - `create`: delete the file, when it still is `after`;
   * - `remove`: make the file again with `before`;
   * - `rename`: rename it to `nameBefore(entry, name now)`.
   */
  action: ChangeAction
  /** The same for every step about one file. */
  file: number
  /**
   * What the file is called now, before the first step; of a deleted one, what
   * it was called. After a step that renamed the file, what it was renamed to
   * holds for the later steps with the same `file`.
   */
  path: NotePath
  /** The newest change of the step: its text `after` is what the undo starts from. */
  newest: ChangeEntry
  /** The oldest: its text `before` is what to put back. */
  oldest: ChangeEntry
  /** The changes taken back, newest first, for `ChangeMarks.undo`. */
  ids: string[]
  /**
   * Why it cannot be done by itself: the old text is `unknown`, or no longer
   * kept (`gone`); or the file got yet another name since (`renamed`).
   */
  problem?: 'unknown' | 'gone' | 'renamed'
}

/** What there was on one side of a change: a hash, `null` for no file, `undefined` when nobody knows. */
type Side = string | null | undefined
const sideBefore = (entry: ChangeEntry): Side => (entry.action === 'create' ? null : entry.before)
const sideAfter = (entry: ChangeEntry): Side => (entry.action === 'remove' ? null : entry.after)

/** Why the text before `entry` cannot be put back. */
function lacks(entry: ChangeEntry): 'unknown' | 'gone' | undefined {
  if (entry.action === 'create' || entry.textKept) return undefined
  return entry.before === undefined || entry.noBefore !== undefined ? 'unknown' : 'gone'
}

/**
 * The steps that take `entries` back, in the order to do them: newest first.
 *
 * `all` is every change known since the oldest of them, whoever made it. Only
 * from the renames in it can be told what a file is called today; without them
 * a file renamed by somebody else since is looked for under its old name.
 *
 * Changes of one file that follow on each other are one step. Two do when the
 * second started from the text the first left: a change by somebody else in
 * between makes two of them, or its text would be taken out as well. Changes
 * that come to nothing, a file made and deleted again above all, need no step.
 *
 * A step may find no file at `path`: somebody deleted it since, or the step
 * that was to bring it back was left out. There is nothing to undo then.
 */
export function undoPlan(entries: readonly ChangeEntry[], all: readonly ChangeEntry[] = []): UndoStep[] {
  const { fileOf, nameOf } = followFiles([...all, ...entries])
  const files = new Map<number, ChangeEntry[]>()
  for (const entry of newestFirst(entries)) {
    if (entry.undone) continue
    const file = fileOf.get(entry.id)!
    const same = files.get(file)
    if (same) same.push(entry)
    else files.set(file, [entry])
  }

  const steps: UndoStep[] = []
  for (const [file, changes] of files) steps.push(...stepsOf(file, nameOf.get(file)!, changes))
  steps.sort((a, b) => (a.ids[0]! < b.ids[0]! ? 1 : -1))

  // Whether a rename still has something to take back shows only once the ones
  // after it are undone.
  const names = new Map(nameOf)
  for (const step of steps) {
    if (step.action !== 'rename') continue
    const back = nameBefore(step.newest, names.get(step.file)!)
    if (back === null) step.problem = 'renamed'
    else names.set(step.file, back)
  }
  return steps
}

/** The steps for one file; `changes` newest first. */
function stepsOf(file: number, path: NotePath, changes: readonly ChangeEntry[]): UndoStep[] {
  const steps: UndoStep[] = []
  const texts = changes.filter((entry) => entry.action !== 'rename')
  /** Renames that are nobody's concern any more. */
  const moot = new Set<ChangeEntry>()

  for (let at = 0; at < texts.length; ) {
    // As far back as one follows on the other.
    let run = 1
    while (at + run < texts.length) {
      const reached = sideBefore(texts[at + run - 1]!)
      if (reached === undefined || sideAfter(texts[at + run]!) !== reached) break
      run += 1
    }
    const newest = texts[at]!
    if (run > 1 && sideAfter(newest) === sideBefore(texts[at + run - 1]!)) {
      const oldest = texts[at + run - 1]!
      if (sideAfter(newest) === null) {
        for (const entry of changes) if (isRename(entry) && entry.id > oldest.id && entry.id < newest.id) moot.add(entry)
      }
      at += run
      continue
    }
    // No further than one write may say, and to a text that is still there.
    const most = Math.min(run, MOST_UNDONE_AT_ONCE)
    let taken = most
    while (taken > 0 && lacks(texts[at + taken - 1]!)) taken -= 1
    if (taken === 0) taken = most
    const oldest = texts[at + taken - 1]!
    const after = sideAfter(newest)
    const action = sideBefore(oldest) === null ? 'create' : after === null ? 'remove' : 'edit'
    // Without the text the change left, nobody can tell what was written since.
    const problem = lacks(oldest) ?? (action === 'edit' && after === undefined ? 'unknown' : undefined)
    let ids = texts.slice(at, at + taken).map((entry) => entry.id)
    if (action === 'create' && at === 0) {
      // It is deleted whatever it is called, so its renames go with it.
      const renames = changes.filter((entry) => isRename(entry) && entry.id > oldest.id && !moot.has(entry))
      if (ids.length + renames.length <= MOST_UNDONE_AT_ONCE) {
        for (const entry of renames) moot.add(entry)
        ids = [...ids, ...renames.map((entry) => entry.id)].sort().reverse()
      }
    }
    steps.push({ action, file, path, newest, oldest, ids, ...(problem ? { problem } : {}) })
    at += taken
  }
  for (const entry of changes) {
    if (!isRename(entry) || moot.has(entry)) continue
    steps.push({ action: 'rename', file, path, newest: entry, oldest: entry, ids: [entry.id] })
  }
  return steps
}

const isRename = (entry: ChangeEntry): boolean => entry.action === 'rename'

/**
 * The name that takes a rename back, for a file called `now`; null when there
 * is nothing left to take back.
 *
 * Folder and name each by themselves: a note an AI moved to `Archive` and a
 * person gave another name there goes back to its folder and keeps that name.
 */
export function nameBefore(rename: ChangeEntry, now: NotePath): NotePath | null {
  const { from, path } = rename
  if (from === undefined) return null
  const folder = dirName(now) === dirName(path) ? dirName(from) : dirName(now)
  const name = baseName(now) === baseName(path) ? baseName(from) : baseName(now)
  const back = folder ? `${folder}/${name}` : name
  return back === now ? null : back
}

/** What a plan comes to, to be said before it is carried out. */
export function planCounts(steps: readonly UndoStep[]): { changes: number; notes: number; stuck: number } {
  const able = steps.filter((step) => step.problem === undefined)
  const count = (some: readonly UndoStep[]): number => some.reduce((sum, step) => sum + step.ids.length, 0)
  return { changes: count(able), notes: new Set(able.map((step) => step.file)).size, stuck: count(steps) - count(able) }
}
