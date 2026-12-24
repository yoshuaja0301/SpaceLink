/**
 * SpaceLink — one change in many notes and bases, for whatever gets another name
 * everywhere: a property, a tag.
 *
 * Only what was sent is counted as done, and it is sent only over the text it
 * was made on: a note that changed since this device read it, or while it is on
 * its way, is changed in the text it has by then.
 */
import { isDenied } from '../core/vault/access'
import { RENAMING } from '../core/tagRename'
import { documentAt, documentAtRest, openDocument, saveDocument, setDocumentText } from '../state/documents'
import { dropUnsaved, makeNote, useAppStore } from '../state/store'
import type { NotePath } from '../types'

/** What a file held before and after, to take it back exactly. */
export interface Change {
  before: string
  after: string
}
export type Changes = ReadonlyMap<NotePath, Change>

const store = () => useAppStore.getState()

/** The vault in which something is being changed everywhere. */
let changing: number | null = null

/** Whether something is; then that is said. */
export function isChanging(): boolean {
  if (changing !== store().vaultEpoch) return false
  store().pushToast(RENAMING, 'info')
  return true
}

/** One at a time: two would each take what the other wrote for what somebody typed. */
export async function alone(run: () => Promise<void>): Promise<void> {
  if (isChanging()) return
  const { vaultEpoch } = store()
  changing = vaultEpoch
  try {
    await run()
  } finally {
    if (changing === vaultEpoch) changing = null
  }
}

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

export interface Outcome {
  changes: Map<NotePath, Change>
  /** Those `edit` had nothing for. */
  left: number
  failed: number
}

/** `edit` in each of the notes, and in the vault. It gives null for a text it leaves alone. */
export async function changeNotes(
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
    else store().editNotes(new Map([[path, before]]), true)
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
export async function withBase<T>(path: NotePath, use: (text: string | null) => Promise<T> | T): Promise<T> {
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

export const basesIn = (): NotePath[] => store().attachments.map((file) => file.path).filter(isBase)

/** Those in which `edit` would change something. */
export async function basesWith(edit: (text: string) => string | null): Promise<NotePath[]> {
  const found: NotePath[] = []
  for (const path of basesIn()) {
    await withBase(path, (text) => {
      if (text !== null && edit(text) !== text) found.push(path)
    })
  }
  return found
}

export async function changeBases(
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
export function saidBases(changed: number, failed: readonly NotePath[]): string {
  const done = changed === 0 ? '' : ` ${changed} base${changed === 1 ? ' was' : 's were'} changed as well.`
  const names = failed.map((path) => `"${path}"`).join(', ')
  return done + (failed.length === 0 ? '' : ` ${names} could not be changed and still ${failed.length === 1 ? 'uses' : 'use'} the old name.`)
}
