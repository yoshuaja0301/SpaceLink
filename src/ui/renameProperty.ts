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
import type { RenamePlan } from '../core/properties'
import { isDenied } from '../core/vault/access'
import { makeNote, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { alone, basesIn, basesWith, changeBases, changeNotes, isChanging, saidBases } from './changeMany'
import type { Change, Changes } from './changeMany'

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

/** Ask for the new name and whether to go ahead, and do it. */
export async function askToRenameProperty(from: string): Promise<void> {
  if (isChanging()) return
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
  let inBase: InBase
  try {
    // It brings the YAML reader, which few vaults need.
    inBase = basesIn().length === 0 ? (text) => text : (await import('../core/basePropertyNames')).renameInBase
  } catch {
    return pushToast('The bases could not be looked at. Check the connection and try again.', 'error')
  }
  const using = await basesWith((text) => inBase(text, from, to))
  if (!here()) return
  const { title, message } = askingRename(plan, using.filter((path) => !isDenied(adapter, path)).length)
  if (!(await store().askConfirm(title, { message, confirmLabel: 'Rename' })) || !here()) return

  await alone(() => renameAll(plan, using, inBase))
}

type InBase = (text: string, from: string, to: string) => string | null

async function renameAll(plan: RenamePlan, using: readonly NotePath[], inBase: InBase): Promise<void> {
  const { from, to } = plan
  const { vaultEpoch: epoch } = store()
  const here = (): boolean => store().vaultEpoch === epoch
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
export const undoPropertyRename = (): Promise<void> => alone(undoIt)

async function undoIt(): Promise<void> {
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
