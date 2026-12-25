/**
 * SpaceLink — notes written for other apps, made new: what is found in them, and
 * the change in all that were chosen, which is taken back as one.
 *
 * What becomes of one note is in `core/convert/convert.ts`; how the notes are
 * changed is in `changeMany.ts`, as for a property that gets another name.
 */
import { create } from 'zustand'

import { convert, KINDS, longNames, mayHave } from '../../core/convert/convert'
import type { Found, Kind } from '../../core/convert/convert'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { alone, changeNotes } from '../changeMany'
import type { Changes } from '../changeMany'
import { isInside } from './folders'

export type Findings = ReadonlyMap<Kind, ReadonlyMap<NotePath, readonly Found[]>>
/** For each note, what is to be converted in it. */
export type Choice = ReadonlyMap<NotePath, ReadonlySet<Kind>>

export interface Conversion {
  state: 'working' | 'done' | 'undone'
  canUndo: boolean
  at: number
  all: number
  said: string
}

interface Held {
  conversion: Conversion
  epoch: number
  changes: Changes
}

const store = () => useAppStore.getState()
/** The last one, until another is made or another vault is opened. */
const useHeld = create<{ held: Held | null }>(() => ({ held: null }))

export function useConversion(): Conversion | null {
  const held = useHeld((state) => state.held)
  const epoch = useAppStore((state) => state.vaultEpoch)
  return held?.epoch === epoch ? held.conversion : null
}
export const putConversionAway = (): void => useHeld.setState({ held: null })

const breath = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** Look through the notes of a folder. Null when it was stopped, or another vault was opened. */
export async function look(folder: string, onStep: (at: number, all: number) => void, isStopped: () => boolean): Promise<Findings | null> {
  const { notes, vaultEpoch } = store()
  const names = longNames(notes.keys())
  const asked = [...notes.values()].filter(({ path }) => folder === '' || isInside(path, folder))
  const found = new Map<Kind, Map<NotePath, readonly Found[]>>()
  let rested = Date.now()
  for (const [at, { path, content }] of asked.entries()) {
    if (Date.now() - rested > 30) {
      onStep(at, asked.length)
      await breath()
      rested = Date.now()
    }
    if (isStopped() || store().vaultEpoch !== vaultEpoch) return null
    if (!mayHave(content)) continue
    for (const kind of KINDS) {
      const here = convert(content, new Set([kind]), names).found
      if (here.length > 0) found.set(kind, (found.get(kind) ?? new Map()).set(path, here))
    }
  }
  return found
}

const counted = (count: number, one: string, more: string): string => `${count === 0 ? 'No' : count.toLocaleString('en')} note${count > 1 ? `s ${more}` : ` ${one}`}`
const keeps = (count: number, why: string): string => (count === 0 ? '' : ` ${count.toLocaleString('en')} ${count === 1 ? 'was' : 'were'} changed ${why} and stay${count === 1 ? 's' : ''} as it is.`.replace('stay as it is', 'stay as they are'))
const lost = (count: number): string => (count === 0 ? '' : ` ${count.toLocaleString('en')} could not be saved. Check the connection and try again.`)

/** Convert what was chosen, where the notes still say what was looked at. */
export const convertNotes = (choice: Choice, findings: Findings): Promise<void> =>
  alone(async () => {
    const { vaultEpoch: epoch, notes } = store()
    const names = longNames(notes.keys())
    const paths = [...choice.keys()]
    const show = (conversion: Partial<Conversion>, changes: Changes = new Map()): void =>
      useHeld.setState({ held: { epoch, changes, conversion: { state: 'working', canUndo: false, at: 0, all: paths.length, said: '', ...conversion } } })
    const isAsSeen = (path: NotePath, text: string, kinds: ReadonlySet<Kind>): boolean =>
      [...kinds].every((kind) => JSON.stringify(convert(text, new Set([kind]), names).found) === JSON.stringify(findings.get(kind)?.get(path) ?? []))

    show({})
    const outcome = await changeNotes(
      paths,
      (path, text) => {
        const kinds = choice.get(path)!
        if (!isAsSeen(path, text, kinds)) return null
        const { text: after } = convert(text, kinds, names)
        return after === text ? null : after
      },
      (at) => show({ at }),
    )
    if (store().vaultEpoch !== epoch) return
    const said = `${counted(outcome.changes.size, 'was converted.', 'were converted.')}${keeps(outcome.left, 'meanwhile')}${lost(outcome.failed)}`
    show({ state: 'done', canUndo: outcome.changes.size > 0, at: paths.length, said }, outcome.changes)
  })

/** Take the last one back: each note as it was, where nothing else was written since. */
export const undoConversion = (): Promise<void> =>
  alone(async () => {
    const { held } = useHeld.getState()
    if (!held?.conversion.canUndo || held.epoch !== store().vaultEpoch) return
    const show = (conversion: Partial<Conversion>): void => useHeld.setState({ held: { ...held, conversion: { ...held.conversion, ...conversion } } })
    const all = held.changes.size
    show({ state: 'working', canUndo: false, at: 0, all })
    const outcome = await changeNotes(
      [...held.changes.keys()].filter((path) => store().notes.has(path)),
      (path, text) => {
        const change = held.changes.get(path)!
        return change.after === text ? change.before : null
      },
      (at) => show({ state: 'working', canUndo: false, at, all }),
    )
    if (store().vaultEpoch !== held.epoch) return
    const back = outcome.changes.size
    const said = `${counted(back, 'is as it was.', 'are as they were.')}${keeps(all - back - outcome.failed, 'since')}${lost(outcome.failed)}`
    show({ state: 'undone', canUndo: false, at: all, said })
  })
