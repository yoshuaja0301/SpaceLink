/**
 * SpaceLink — taking changes back.
 *
 * `core/history/undo.ts` says what is to be done; this reads, asks and writes.
 * Two rules hold for all of it: an undo is made on the version of the file it
 * was worked out from, or not at all; and what was written since stays, or the
 * reader is asked about it first.
 */
import type { ChangeEntry, ChangeMarks, NotePath, VaultHistory } from '../types'
import { endOf, followFiles } from '../core/history/changes'
import { mergedText, mergeFile, textIn } from '../core/history/merge'
import type { Merge } from '../core/history/merge'
import { nameBefore, undoPlan } from '../core/history/undo'
import type { UndoStep } from '../core/history/undo'
import { isMarkdown } from '../core/vault/paths'
import { saveDocument, unsavedDocuments } from '../state/documents'
import { reasonOf, useAppStore } from '../state/store'
import { count, madeIt, nameOf, stretchOf, undidIt } from './changeWords'

/** How often an undo is worked out anew when the file changes under it. */
export const ATTEMPTS = 3
/** As many as the server gives in one answer. */
const PAGE = 500

export type Outcome =
  /** `kept`: something was written after the change, and is still there. */
  | { is: 'undone'; path: NotePath; kept: boolean }
  /** `gone`: the file is not there any more. Else it is already as it was. */
  | { is: 'nothing'; gone?: boolean }
  /** The same lines were changed since. The reader says for each place which text it is to be. */
  | { is: 'places'; path: NotePath; merge: Merge }
  /** Changed since, and it can only be deleted or put back whole. `hash`: the version that was looked at. */
  | { is: 'later'; path: NotePath; hash: string }
  /** The deleted file's name is another file's by now. */
  | { is: 'taken'; path: NotePath }
  /** So is the name from before the rename. */
  | { is: 'name'; path: NotePath }
  /** Not done, and nothing to ask. `away`: the server cannot be reached. */
  | { is: 'stuck'; message: string; away?: boolean }

/** What the reader said to one of these. */
export type Answer =
  | { to: 'places'; merge: Merge; theirs: ReadonlySet<number> }
  | { to: 'later'; hash: string }
  | { to: 'taken' }

const store = () => useAppStore.getState()

export const undoneProblem = {
  unknown: 'The text from before this change is not known.',
  gone: 'That version is no longer kept.',
  renamed: 'It was renamed again after this, so this rename cannot be undone by itself.',
} as const

/* ---- reading ------------------------------------------------------------ */

/** Every entry the query asks for, page after page, newest first. */
export async function listAll(
  history: VaultHistory,
  query: NonNullable<Parameters<VaultHistory['list']>[0]>,
  goOn: () => boolean = () => true,
): Promise<ChangeEntry[]> {
  const entries: ChangeEntry[] = []
  let before: string | undefined
  do {
    const page = await history.list({ ...query, limit: PAGE, ...(before === undefined ? {} : { before }) })
    // One at a time: a page may be far more than a call can take as arguments.
    for (const entry of page.entries) entries.push(entry)
    before = page.next ?? undefined
  } while (before !== undefined && goOn())
  return entries
}

/** The entry as it is now, everything since, and what its file is called today. */
export async function sinceThen(
  history: VaultHistory,
  entry: ChangeEntry,
): Promise<{ entry: ChangeEntry; all: ChangeEntry[]; path: NotePath; deleted: boolean }> {
  const all = await listAll(history, { since: entry.time })
  const now = all.find((other) => other.id === entry.id) ?? entry
  const { fileOf, nameOf: names } = followFiles([...all, now])
  const file = fileOf.get(entry.id)!
  const last = [now, ...all].filter((other) => fileOf.get(other.id) === file).reduce((a, b) => (a.id > b.id ? a : b))
  return { entry: now, all, path: names.get(file)!, deleted: last.action === 'remove' }
}

/* ---- one step ----------------------------------------------------------- */

/** Save what is typed in the file. Whether nothing is left that only this window has. */
export async function saveTyping(path: NotePath): Promise<boolean> {
  const unsaved = (): boolean => store().dirty.has(path) || unsavedDocuments().some((document) => document.path === path)
  // More than once, for somebody who types on.
  for (let attempt = 0; unsaved() && attempt < ATTEMPTS; attempt += 1) {
    await (isMarkdown(path) ? store().saveNote(path) : saveDocument(path))
  }
  return !unsaved()
}

const unsavedStill = (path: NotePath): Outcome => ({
  is: 'stuck',
  message: `"${nameOf(path)}" has unsaved changes that could not be saved yet. Nothing was undone.`,
})

export const bytesOf = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer())

/** What is typed while the undo is on its way, made anew in the text it leaves. */
export const retypeIn =
  (path: NotePath) =>
  (base: string, mine: string, theirs: string): string | null => {
    const merge = mergeFile(path, base, mine, theirs)
    return merge.conflicts === 0 ? mergedText(merge) : null
  }

/** Whether two merges ask the reader the same, so that what was answered to one holds for the other. */
export const asksTheSame = (a: Merge, b: Merge): boolean => {
  const places = (merge: Merge): string => JSON.stringify(merge.pieces.filter((piece) => 'conflict' in piece))
  return places(a) === places(b)
}

/** Do one step on the file that is called `path` now. */
export async function takeBack(history: VaultHistory, step: UndoStep, path = step.path, answer?: Answer): Promise<Outcome> {
  if (step.problem) return { is: 'stuck', message: undoneProblem[step.problem] }
  const { adapter } = store()
  if (!adapter) return { is: 'stuck', message: 'Another vault was opened.' }
  try {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      if (!(await saveTyping(path))) return unsavedStill(path)
      const outcome = await attemptAt(history, step, path, answer)
      if (outcome !== 'changed') return outcome
    }
    return { is: 'stuck', message: `"${nameOf(path)}" keeps changing. Nothing was undone. Try again in a moment.` }
  } catch (error) {
    return failed(error, adapter, 'undo')
  }
}

export function failed(
  error: unknown,
  adapter: Parameters<typeof reasonOf>[1],
  again: string,
): Extract<Outcome, { is: 'stuck' }> {
  const reason = reasonOf(error, adapter, again)
  if (reason.startsWith('Could not reach')) {
    return { is: 'stuck', away: true, message: 'The server cannot be reached. Try again in a moment.' }
  }
  return { is: 'stuck', message: reason }
}

async function attemptAt(
  history: VaultHistory,
  step: UndoStep,
  path: NotePath,
  answer: Answer | undefined,
): Promise<Outcome | 'changed'> {
  const { newest, oldest } = step
  const marks: ChangeMarks = { undo: step.ids }
  const retype = retypeIn(path)

  if (step.action === 'rename') return renameBack(history, step, path, marks)

  const present = await history.present(path)

  if (step.action === 'remove') {
    if (present && present.hash === oldest.before) return { is: 'nothing' }
    if (present && answer?.to !== 'taken') return { is: 'taken', path }
    const data = await history.text(oldest.id, 'before')
    const target = present ? restoredName(path) : path
    // Taken by something this window had not heard of: the next name, or the question.
    if ((await store().putBack({ kind: 'write', path: target, data, base: null }, marks, retype)) === 'changed') {
      if (present) await store().applyVaultChange({ type: 'upsert', path: target })
      return 'changed'
    }
    return { is: 'undone', path: target, kept: false }
  }

  if (!present) return { is: 'nothing', gone: true }
  const base = { hash: present.hash }
  const same = newest.after !== undefined && present.hash === newest.after
  const allowed = same || (answer?.to === 'later' && answer.hash === present.hash)

  if (step.action === 'create') {
    if (!allowed) return { is: 'later', path, hash: present.hash }
    const done = await store().putBack({ kind: 'remove', path, base }, marks, retype)
    return done === 'changed' ? 'changed' : { is: 'undone', path, kept: false }
  }

  if (present.hash === oldest.before) return { is: 'nothing' }
  const before = await history.text(oldest.id, 'before')
  let data: Blob | string = before
  if (!allowed) {
    const texts = await Promise.all([history.text(newest.id, 'after'), present.data, before].map(async (blob) => textIn(await bytesOf(await blob))))
    const [after, now, old] = texts
    if (typeof after !== 'string' || typeof now !== 'string' || typeof old !== 'string') {
      return { is: 'later', path, hash: present.hash }
    }
    const merge = mergeFile(path, after, now, old)
    const answered = answer?.to === 'places' && asksTheSame(answer.merge, merge)
    if (merge.conflicts > 0 && !answered) return { is: 'places', path, merge }
    data = mergedText(merge, answered ? answer.theirs : undefined)
    if (data === now) return { is: 'nothing' }
  }
  const done = await store().putBack({ kind: 'write', path, data, base }, marks, retype)
  return done === 'changed' ? 'changed' : { is: 'undone', path, kept: !same && answer?.to !== 'later' }
}

async function renameBack(history: VaultHistory, step: UndoStep, path: NotePath, marks: ChangeMarks): Promise<Outcome> {
  const back = nameBefore(step.newest, path)
  if (back === null) {
    return step.newest.from === path ? { is: 'nothing' } : { is: 'stuck', message: undoneProblem.renamed }
  }
  switch (await renameTo(history, path, back, marks)) {
    case 'done':
      return { is: 'undone', path: back, kept: false }
    case 'gone':
      return { is: 'nothing', gone: true }
    case 'taken':
      return { is: 'name', path: back }
    case 'refused':
      return { is: 'stuck', message: `"${nameOf(path)}" could not be renamed back.` }
  }
}

/** Rename a file, and have its links follow. `refused`: the store has said why. With `base` only that version of it, or it throws. */
export async function renameTo(
  history: VaultHistory,
  from: NotePath,
  to: NotePath,
  marks: ChangeMarks,
  base?: { hash: string },
): Promise<'done' | 'gone' | 'taken' | 'refused'> {
  // Renamed a moment ago, and this window has not heard of it yet.
  if (!knows(from)) await store().applyVaultChange({ type: 'upsert', path: from })
  if (!knows(from) || (await history.present(from)) === null) return 'gone'
  // `plan.md` to `Plan.md` is one file on many disks, and no other in the way.
  if (to.toLowerCase() !== from.toLowerCase()) {
    if (await history.present(to)) return 'taken'
    // Listed here and not there: this window has not heard yet that it went.
    if (knows(to)) await store().applyVaultChange({ type: 'remove', path: to })
    if (taken(to)) return 'taken'
  }
  const renamed = await (isMarkdown(from) ? store().renameNote(from, to, marks, base) : store().renameFile(from, to, marks, base))
  return renamed ? 'done' : 'refused'
}

const knows = (path: NotePath): boolean => store().notes.has(path) || store().attachments.some((file) => file.path === path)

/** Whether a name is used, as a disk that does not tell `Plan` from `plan` sees it. */
function taken(path: NotePath): boolean {
  const wanted = path.toLowerCase()
  for (const name of store().notes.keys()) if (name.toLowerCase() === wanted) return true
  return store().attachments.some((file) => file.path.toLowerCase() === wanted)
}

/** `Plan (restored).md`, or the first after it that is free. */
export function restoredName(path: NotePath): NotePath {
  const dot = path.lastIndexOf('.')
  const cut = dot > path.lastIndexOf('/') + 1 ? dot : path.length
  for (let number = 1; ; number += 1) {
    const name = `${path.slice(0, cut)} (restored${number === 1 ? '' : ` ${number}`})${path.slice(cut)}`
    if (!taken(name)) return name
  }
}

/* ---- one change --------------------------------------------------------- */

/** Take one change back, whatever happened since. */
export async function undoChange(history: VaultHistory, entry: ChangeEntry, answer?: Answer): Promise<Outcome> {
  try {
    const { entry: now, all } = await sinceThen(history, entry)
    if (now.undone) return { is: 'nothing' }
    const [step] = undoPlan([now], all)
    return step ? await takeBack(history, step, step.path, answer) : { is: 'nothing' }
  } catch (error) {
    return failed(error, store().adapter!, 'undo')
  }
}

/** Make the file as it was after `entry` again. What it replaces stays in the history. */
export async function putVersionBack(history: VaultHistory, entry: ChangeEntry): Promise<Outcome> {
  const { adapter } = store()
  if (!adapter) return { is: 'stuck', message: 'Another vault was opened.' }
  try {
    const { path } = await sinceThen(history, entry)
    const data = await history.text(entry.id, 'after')
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      if (!(await saveTyping(path))) {
        return { is: 'stuck', message: `"${nameOf(path)}" has unsaved changes that could not be saved yet. Nothing was changed.` }
      }
      const present = await history.present(path)
      if (present && present.hash === entry.after) return { is: 'nothing' }
      const base = present ? { hash: present.hash } : null
      const done = await store().putBack({ kind: 'write', path, data, base }, { restore: entry.id }, retypeIn(path))
      if (done === 'saved') return { is: 'undone', path, kept: false }
    }
    return { is: 'stuck', message: `"${nameOf(path)}" keeps changing. Nothing was changed. Try again in a moment.` }
  } catch (error) {
    return failed(error, adapter, 'change')
  }
}

/** Say what came of an undo, where nothing is left to ask. */
export function sayUndone(entry: ChangeEntry, outcome: Outcome): void {
  const { pushToast } = store()
  if (outcome.is === 'undone') {
    pushToast(`${undidIt(entry.actor, nameOf(outcome.path))}${outcome.kept ? ' Later changes were kept.' : ''}`, 'success')
  } else if (outcome.is === 'nothing') pushToast(nothingToUndo(entry, outcome), 'info')
  else if (outcome.is === 'stuck') pushToast(outcome.message, 'error')
}

export const nothingToUndo = (entry: ChangeEntry, outcome: { gone?: boolean }): string =>
  outcome.gone
    ? `Nothing to undo: "${nameOf(entry.path)}" is not there any more.`
    : 'Nothing to undo: the note is already as it was.'

export function sayPutBack(entry: ChangeEntry, outcome: Outcome): void {
  const { pushToast } = store()
  if (outcome.is === 'undone') {
    const when = stretchOf(endOf(entry), endOf(entry))
    pushToast(`"${nameOf(outcome.path)}" is again as it was ${/^\d/.test(when) ? 'on ' : ''}${when}. What it replaced is in the history.`, 'success')
  } else if (outcome.is === 'nothing') pushToast('The note is already as it was then.', 'info')
  else if (outcome.is === 'stuck') pushToast(outcome.message, 'error')
}

/**
 * Take a change back from outside the Changes tab. What has to be asked is
 * asked there, beside the difference it is about.
 */
export async function undoFromAfar(history: VaultHistory, entry: ChangeEntry): Promise<void> {
  const outcome = await undoChange(history, entry)
  if (outcome.is === 'places' || outcome.is === 'later' || outcome.is === 'taken' || outcome.is === 'name') {
    store().openChanges({ entry, undo: true })
  } else sayUndone(entry, outcome)
}

/** The newest change an AI made to the note and nobody has taken back. */
export async function undoLastByAi(history: VaultHistory, path: NotePath): Promise<void> {
  try {
    let before: string | undefined
    do {
      const page = await history.list({ path, kind: 'ai', limit: 100, ...(before === undefined ? {} : { before }) })
      const last = page.entries.find((entry) => !entry.undone)
      if (last) return await undoFromAfar(history, last)
      before = page.next ?? undefined
    } while (before !== undefined)
    store().pushToast(`No AI has changed "${nameOf(path)}".`, 'info')
  } catch (error) {
    store().pushToast(`Could not read the history: ${reasonOf(error, store().adapter!, 'undo')}`, 'error')
  }
}

/* ---- many --------------------------------------------------------------- */

export interface Left {
  step: UndoStep
  /** What the file is called now. */
  path: NotePath
  why: string
}

export interface Carried {
  /** How many changes were taken back. */
  undone: number
  left: Left[]
  /** Stopped before the end, by the reader or for this reason: how many changes were not looked at. */
  rest: number
  message?: string
}

/** Why a step of many was left out. */
function whyLeft(step: UndoStep, outcome: Exclude<Outcome, { is: 'undone' | 'nothing' }>): string {
  switch (outcome.is) {
    case 'places':
      return 'The same lines were changed again after this.'
    case 'later':
      return step.action === 'create' ? `It was changed after ${madeIt(step.oldest.actor)}.` : 'It was changed again after this.'
    case 'taken':
    case 'name':
      return `There is another note called "${nameOf(outcome.path)}" now.`
    case 'stuck':
      return outcome.message
  }
}

/**
 * The steps, one after the other. What cannot be done without asking is left
 * out and told at the end: a question for each of fifty notes is no undo.
 */
export async function carryOut(
  history: VaultHistory,
  steps: readonly UndoStep[],
  options: { stopped(): boolean; onStep(done: number): void },
): Promise<Carried> {
  const carried: Carried = { undone: 0, left: [], rest: 0 }
  /** What each file is called after the steps before. */
  const names = new Map<number, NotePath>()
  const { vaultEpoch } = store()
  let index = 0
  /** Do them one by one, to the last or to one that has to wait until the links have followed. */
  const goOn = async (): Promise<void> => {
    let hasRenamed = false
    for (; index < steps.length; index += 1) {
      const step = steps[index]!
      const over = store().vaultEpoch !== vaultEpoch
      const path = names.get(step.file) ?? step.path
      const outcome = over || options.stopped() ? null : await takeBack(history, step, path)
      if (outcome === null || (outcome.is === 'stuck' && outcome.away)) {
        carried.rest = steps.slice(index).reduce((sum, later) => sum + later.ids.length, 0)
        if (outcome || over) carried.message = outcome?.message ?? 'Another vault was opened.'
        index = steps.length
        return
      }
      // What looks as if somebody wrote it since may only be links with the new name.
      if (hasRenamed && (outcome.is === 'places' || outcome.is === 'later')) return
      if (outcome.is === 'undone') {
        carried.undone += step.ids.length
        names.set(step.file, outcome.path)
        hasRenamed ||= step.action === 'rename'
      } else if (outcome.is !== 'nothing') carried.left.push({ step, path, why: whyLeft(step, outcome) })
      options.onStep(index + 1)
    }
  }
  // The files of a folder come back one by one, and a link between two of them is right again once both have.
  while (index < steps.length) {
    const { followed } = await store().moveTogether(goOn)
    // Within another move the links follow only when that one is over.
    if (index < steps.length) await followed
  }
  return carried
}

/** `Undid 13 changes. 1 needs you: "Budget".` */
export function carriedSentence({ undone, left, rest, message }: Carried): string {
  const names = [...new Set(left.map((one) => `"${nameOf(one.path)}"`))]
  const said = [undone === 0 && left.length === 0 && rest === 0 ? 'Nothing to undo: the notes are already as they were.' : `Undid ${count(undone, 'change')}.`]
  if (names.length > 0) {
    const listed = names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')
    said.push(`${names.length} ${names.length === 1 ? 'needs' : 'need'} you: ${listed}.`)
  }
  if (message) said.push(message)
  if (rest > 0) said.push(`${count(rest, 'change')} ${rest === 1 ? 'was' : 'were'} left as ${rest === 1 ? 'it is' : 'they are'}.`)
  return said.join(' ')
}
