/**
 * SpaceLink — another name for a property, in every note and base that has it.
 *
 * Only what was sent is counted as done, and it is sent only over the text it
 * was made on: a note that changed since this device read it, or while it is on
 * its way, gets the new name in the text it has by then. The words are in
 * `core/properties.ts`.
 */
import { create } from 'zustand'

import { askingRename, isNeeded, leftOf, planRename, propertyNameProblem, renameIn, saidRename } from '../core/properties'
import { isDenied } from '../core/vault/access'
import { documentAt, documentAtRest, openDocument, saveDocument, setDocumentText } from '../state/documents'
import { dropUnsaved, makeNote, useAppStore } from '../state/store'
import type { NotePath } from '../types'

/** What a file held before and after, to take it back exactly. */
interface Change {
  before: string
  after: string
}
type Changes = ReadonlyMap<NotePath, Change>

export interface PropertyRename {
  from: string
  to: string
  /** `done` can be taken back; `undone` was. */
  state: 'working' | 'done' | 'undone'
  /** How far it is, while it works. */
  at: number
  all: number
  said: string
  /** Notes were left with the old name, or could not be saved. */
  notAll: boolean
}

interface Held {
  rename: PropertyRename
  epoch: number
  notes: Changes
  bases: Changes
}

/** The last one, until it is put away or another vault is opened. */
const useHeld = create<{ held: Held | null }>(() => ({ held: null }))

export function usePropertyRename(): PropertyRename | null {
  const held = useHeld((state) => state.held)
  const epoch = useAppStore((state) => state.vaultEpoch)
  return held?.epoch === epoch ? held.rename : null
}

export const putRenameAway = (): void => useHeld.setState({ held: null })

const store = () => useAppStore.getState()

/** Saves on their way at the same time. */
const AT_ONCE = 6
/** Notes changed on the screen in one step: each step works out the links of the whole vault again. */
const STEP = 60

async function sixAtATime<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  const waiting = [...items]
  const worker = async (): Promise<void> => {
    for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) await run(item)
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker))
}

interface Outcome {
  changes: Map<NotePath, Change>
  /** Those `edit` had nothing for. */
  left: number
  failed: number
}

/** `edit` in each of the notes, and in the vault. It gives null for a text it leaves alone. */
async function changeNotes(
  asked: readonly NotePath[],
  edit: (path: NotePath, text: string) => string | null,
  onStep: (done: number) => void,
): Promise<Outcome> {
  const { vaultEpoch, adapter } = store()
  const outcome: Outcome = { changes: new Map(), left: 0, failed: 0 }
  // The rules may be others than when these notes were listed. What they keep
  // from changing is no sign that nothing gets through.
  const paths = asked.filter((path) => !isDenied(adapter, path))
  outcome.left = asked.length - paths.length
  const here = (): boolean => store().vaultEpoch === vaultEpoch
  // Nothing gets through any more: the rest is not tried, and keeps its name.
  let failedInRow = 0
  const failed = (): void => {
    outcome.failed += 1
    failedInRow += 1
  }
  const changed = (path: NotePath, change: Change): void => {
    outcome.changes.set(path, change)
    failedInRow = 0
  }

  /** One that could not be saved keeps its old name, also when the vault can be reached again: nobody would undo it then. */
  const asItWas = (path: NotePath, { before, after }: Change): void => {
    if (store().notes.get(path)?.content !== after) return
    // The right went while it was sent, and nobody typed this.
    if (isDenied(adapter, path)) void dropUnsaved(path)
    else store().editNotes(new Map([[path, before]]))
  }

  /** One by one on what the vault holds, however often that changes. */
  const carefully = async (path: NotePath): Promise<void> => {
    if (isDenied(adapter, path)) {
      outcome.left += 1
      return
    }
    let change: Change | null = null
    const answer = await store().changeNote(path, (text) => {
      const after = edit(path, text)
      change = after === null ? null : { before: text, after }
      return after
    })
    if (answer === 'saved' && change) changed(path, change)
    else if (answer === 'failed') {
      if (change) asItWas(path, change)
      failed()
    } else outcome.left += 1
  }

  for (let start = 0; start < paths.length && here() && failedInRow < AT_ONCE; start += STEP) {
    const step = paths.slice(start, start + STEP)
    const quick = new Map<NotePath, Change>()
    const slow: NotePath[] = []
    await sixAtATime(step, async (path) => {
      const note = store().notes.get(path)
      // Another device may have changed it, and the word of that be on its way.
      const file = store().dirty.has(path) || !note ? null : await adapter!.read(path).catch(() => null)
      if (!note || file === null || makeNote(path, file, 0).content !== note.content) {
        slow.push(path)
        return
      }
      const after = edit(path, note.content)
      if (after === null) outcome.left += 1
      else quick.set(path, { before: note.content, after })
    })
    if (!here()) break
    // Typed in meanwhile: the change goes with what is there now.
    for (const [path, { before }] of quick) {
      if (store().notes.get(path)?.content === before && !store().dirty.has(path)) continue
      quick.delete(path)
      slow.push(path)
    }

    store().editNotes(new Map([...quick].map(([path, { after }]) => [path, after])), true)
    await sixAtATime([...quick], async ([path, change]) => {
      if (failedInRow >= AT_ONCE) {
        asItWas(path, change)
        outcome.failed += 1
        return
      }
      await store().saveNote(path)
      if (!here()) return
      const now = store().notes.get(path)?.content
      if (now === change.after && store().dirty.has(path)) {
        asItWas(path, change)
        failed()
      }
      // Refused, and it shows what another device wrote.
      else if (now === undefined || edit(path, now) !== null) slow.push(path)
      else changed(path, change)
    })
    for (const path of slow) {
      if (!here()) break
      if (failedInRow >= AT_ONCE) outcome.failed += 1
      else await carefully(path)
    }
    onStep(Math.min(start + STEP, paths.length))
  }
  const seen = outcome.changes.size + outcome.left + outcome.failed
  outcome.failed += asked.length - seen
  return outcome
}

/* ---- bases ---------------------------------------------------------------- */

const isBase = (path: NotePath): boolean => /\.base$/i.test(path)

/** `use` with the text of the base, unsaved changes included, or null when it cannot be read. */
async function withBase<T>(path: NotePath, use: (text: string | null) => Promise<T> | T): Promise<T> {
  const release = openDocument(path)
  try {
    const until = Date.now() + 15_000
    while (documentAt(path)?.status === 'loading' && Date.now() < until) {
      await documentAtRest(path)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    const doc = documentAt(path)
    return await use(doc?.status === 'ready' ? doc.text : null)
  } finally {
    release()
  }
}

const bases = (): NotePath[] => store().attachments.map((file) => file.path).filter(isBase)

/** Those in which `edit` would change something. */
async function basesWith(edit: (text: string) => string | null): Promise<NotePath[]> {
  const found: NotePath[] = []
  for (const path of bases()) {
    await withBase(path, (text) => {
      if (text !== null && edit(text) !== text) found.push(path)
    })
  }
  return found
}

async function changeBases(
  paths: readonly NotePath[],
  edit: (path: NotePath, text: string) => string | null,
): Promise<{ changes: Map<NotePath, Change>; failed: NotePath[] }> {
  const changes = new Map<NotePath, Change>()
  const failed: NotePath[] = []
  for (const path of paths) {
    await withBase(path, async (text) => {
      const after = text === null ? null : edit(path, text)
      if (text === null || after === null) return void failed.push(path)
      if (after === text) return
      setDocumentText(path, after)
      await saveDocument(path)
      const doc = documentAt(path)
      if (doc?.text === after && !doc.dirty) changes.set(path, { before: text, after })
      else failed.push(path)
    })
  }
  return { changes, failed }
}

/** What is said of the bases behind what is said of the notes. */
function saidBases(changed: number, failed: readonly NotePath[]): string {
  const done = changed === 0 ? '' : ` ${changed} base${changed === 1 ? ' was' : 's were'} changed as well.`
  const names = failed.map((path) => `"${path}"`).join(', ')
  return done + (failed.length === 0 ? '' : ` ${names} could not be changed and still ${failed.length === 1 ? 'uses' : 'use'} the old name.`)
}

/* ---- the whole of it --------------------------------------------------------- */

/** Ask for the new name and whether to go ahead, and do it. */
export async function askToRenameProperty(from: string): Promise<void> {
  const { held } = useHeld.getState()
  if (held?.rename.state === 'working' && held.epoch === store().vaultEpoch) {
    store().pushToast('Another property is being renamed. Try again when it is done.', 'info')
    return
  }
  const { vaultEpoch: epoch } = store()
  const here = (): boolean => store().vaultEpoch === epoch
  const to = await store().askText(`Rename "${from}" everywhere`, from, { inputLabel: 'New name', confirmLabel: 'Rename' })
  if (to === null || !here()) return
  const problem = propertyNameProblem(from, to)
  if (problem) return store().pushToast(problem, 'error')

  const { adapter, pushToast } = store()
  if (!adapter?.writable) return pushToast('This vault is read-only.', 'error')
  const plan = planRename(store().notes, from, to, (path) => !isDenied(adapter, path))
  if (plan.rename.length === 0) {
    const { message } = askingRename(plan, 0)
    return pushToast(`No note can be changed. ${message}`.trim(), 'info')
  }
  let inBase: (text: string, from: string, to: string) => string | null
  try {
    // It brings the YAML reader, which few vaults need.
    inBase = bases().length === 0 ? (text) => text : (await import('../core/basePropertyNames')).renameInBase
  } catch {
    return pushToast('The bases could not be looked at. Check the connection and try again.', 'error')
  }
  const using = await basesWith((text) => inBase(text, from, to))
  if (!here()) return
  const { title, message } = askingRename(plan, using.filter((path) => !isDenied(adapter, path)).length)
  if (!(await store().askConfirm(title, { message, confirmLabel: 'Rename' })) || !here()) return

  const all = plan.rename.length
  const left = leftOf(plan).length
  const show = (rename: Partial<PropertyRename>, notes: Changes = new Map(), changedBases: Changes = new Map()): void =>
    useHeld.setState({
      held: {
        rename: { from, to, state: 'working', at: 0, all, said: '', notAll: false, ...rename },
        epoch,
        notes,
        bases: changedBases,
      },
    })
  show({})
  const outcome = await changeNotes(
    plan.rename,
    (path, text) => {
      // It may have become a task while the question was open.
      if (isNeeded(makeNote(path, text, 0).parsed.frontmatter, from)) return null
      return renameIn(text, from, to)
    },
    (at) => show({ at }),
  )
  if (!here()) return
  const inBases =
    outcome.changes.size === 0 ? { changes: new Map<NotePath, Change>(), failed: [] } : await changeBases(using, (_, text) => inBase(text, from, to))
  if (!here()) return
  show(
    {
      state: 'done',
      at: all,
      said: saidRename(outcome.changes.size, left + outcome.left, outcome.failed) + saidBases(inBases.changes.size, inBases.failed),
      notAll: left + outcome.left + outcome.failed > 0,
    },
    outcome.changes,
    inBases.changes,
  )
}

/** Take the last rename back, in the notes and bases it changed. */
export async function undoPropertyRename(): Promise<void> {
  const { held } = useHeld.getState()
  if (!held || held.rename.state !== 'done' || held.epoch !== store().vaultEpoch) return
  const { from, to } = held.rename
  const here = (): boolean => store().vaultEpoch === held.epoch
  const all = held.notes.size
  const show = (rename: Partial<PropertyRename>): void => useHeld.setState({ held: { ...held, rename: { ...held.rename, ...rename } } })
  show({ state: 'working', at: 0, all })
  /** The text from before where nothing else has happened since, and else only the name. */
  const back = (changes: Changes, path: NotePath, text: string, rename: (text: string) => string | null): string | null => {
    const change = changes.get(path)
    return change?.after === text ? change.before : rename(text)
  }
  const outcome = await changeNotes(
    [...held.notes.keys()].filter((path) => store().notes.has(path)),
    (path, text) => back(held.notes, path, text, (now) => renameIn(now, to, from)),
    (at) => show({ state: 'working', at, all }),
  )
  if (!here()) return
  let failed: NotePath[] = [...held.bases.keys()]
  let changed = 0
  try {
    const { renameInBase } = await import('../core/basePropertyNames')
    const undone = await changeBases(failed, (path, text) => back(held.bases, path, text, (now) => renameInBase(now, to, from)))
    failed = undone.failed
    changed = undone.changes.size
  } catch {
    // Said below: they still have the new name.
  }
  if (!here()) return
  const count = outcome.changes.size
  const rest = all - count
  show({
    state: 'undone',
    at: all,
    said:
      `The old name is back in ${count.toLocaleString('en')} note${count === 1 ? '' : 's'}.` +
      (rest > 0 ? ` ${rest.toLocaleString('en')} could not be changed back.` : '') +
      saidBases(changed, []) +
      (failed.length > 0 ? ` ${failed.map((path) => `"${path}"`).join(', ')} could not be changed back.` : ''),
    notAll: rest > 0,
  })
}
