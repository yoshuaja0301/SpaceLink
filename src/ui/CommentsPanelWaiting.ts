/**
 * SpaceLink — a comment, an answer or a `Done` in a note while the server cannot
 * be reached. It is made in the text on the screen, and that is saved as what is
 * typed is: later. If somebody else changed the note by then, the text is not
 * saved over theirs, nor kept as a copy; the change is made once more in what
 * they wrote. Only what cannot be made there any more is told, and nothing that
 * was typed goes with it.
 */
import { isDenied } from '../core/vault/access'
import type { TextEdit } from '../core/tasks'
import { plainName, useAppStore } from '../state/store'
import type { NotePath, VaultAdapter } from '../types'
import { changeIt } from './taskWords'

export interface NoteChange {
  edit: TextEdit
  /** Whether it is in this text already. */
  isIn(text: string): boolean
  /** It could not be made in the note `path` as others left it. `why`, if there is a reason: a sentence. `unsaved`: the note could not be read or saved. */
  missed(path: NotePath, why: string, unsaved: boolean): void
}

const store = () => useAppStore.getState()

let waiting: { epoch: number; of: Map<NotePath, NoteChange[]> } = { epoch: 0, of: new Map() }

function wait(path: NotePath, change: NoteChange): void {
  const { vaultEpoch } = store()
  if (waiting.epoch !== vaultEpoch) waiting = { epoch: vaultEpoch, of: new Map() }
  waiting.of.set(path, [...(waiting.of.get(path) ?? []), change])
}

/** Not to be made any more: it was taken back while it waited. */
export function forgetChange(change: NoteChange): void {
  for (const [path, list] of waiting.of) waiting.of.set(path, list.filter((one) => one !== change))
}

/** Whether the server behind the vault gives no answer. */
async function isAway(adapter: VaultAdapter, path: NotePath): Promise<boolean> {
  try {
    await adapter.read(path)
    return false
  } catch (error) {
    return error instanceof Error && error.message.startsWith('Could not reach')
  }
}

/** Whether it is made, be it on the screen only. What went wrong has been said. */
export async function changeNote(path: NotePath, change: NoteChange): Promise<boolean> {
  const { adapter, vaultEpoch } = store()
  const isHere = (): boolean => store().vaultEpoch === vaultEpoch
  const away = adapter !== null && (await isAway(adapter, path))
  if (!isHere()) return false
  const note = store().notes.get(path)
  if (away && note && !isDenied(adapter, path)) {
    const next = change.edit(note.content)
    if (next === null) return true
    if (typeof next !== 'string') {
      store().pushToast(next.refused, 'error')
      return false
    }
    wait(path, change)
    store().editNotes(new Map([[path, next]]), true)
    return true
  }
  if (await changeIt(path, plainName(path), change.edit)) return true
  if (!isHere()) return false
  // Not saved yet, but it is in the text that waits to be: made again, it would be there twice.
  const now = store().notes.get(path)
  if (!now || !store().dirty.has(path) || !change.isIn(now.content)) return false
  wait(path, change)
  return true
}

/** What waited for `path`, now that the note is saved, or shows what others wrote. */
async function makeAgain(path: NotePath, changes: readonly NoteChange[]): Promise<void> {
  const { vaultEpoch } = store()
  for (const change of changes) {
    let why = ''
    const outcome = await store().changeNote(path, (text) => {
      why = ''
      if (change.isIn(text)) return null
      const next = change.edit(text)
      if (next === null || typeof next === 'string') return next
      why = next.refused
      return null
    })
    if (store().vaultEpoch !== vaultEpoch) return
    if (outcome === 'missing' || outcome === 'failed' || why !== '') change.missed(path, why, outcome === 'failed')
  }
}

useAppStore.subscribe((state, before) => {
  if (waiting.of.size === 0) return
  if (state.vaultEpoch !== waiting.epoch) {
    waiting.of.clear()
    return
  }
  if (state.renamed !== before.renamed && state.renamed) {
    const { from, to } = state.renamed
    waiting.of = new Map([...waiting.of].map(([path, list]) => [path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path, list]))
  }
  if (state.dirty === before.dirty) return
  for (const [path, list] of waiting.of) {
    if (state.dirty.has(path)) continue
    waiting.of.delete(path)
    void makeAgain(path, list)
  }
})
