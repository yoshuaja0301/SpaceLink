/**
 * SpaceLink — another name for a tag, in every note and base that has it.
 *
 * How the notes are changed is in `changeMany.ts`, as for a property; what one
 * note becomes, and the sentences, are in `core/tagRename.ts`.
 */
import { create } from 'zustand'

import { allBookmarks, readBookmarks } from '../core/bookmarks'
import { kindOf, textIn } from '../core/canvas/types'
import { readAppLink } from '../core/markdown/render'
import { parseQuery } from '../core/search/engine'
import {
  askingTagRename,
  isTagOrBelow,
  leftOfTag,
  planTagRename,
  saidTagRename,
  saidTagUndo,
  tagName,
  tagProblem,
  tagRenamer,
  tagUndoer,
  usesTag,
} from '../core/tagRename'
import type { TagPlan } from '../core/tagRename'
import { isDenied } from '../core/vault/access'
import { anyCanvas } from '../state/canvasLinks'
import { indexNow, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { alone, basesIn, basesWith, changeBases, changeNotes, isChanging, saidBases, withBase } from './changeMany'
import type { Changes } from './changeMany'
import { bookmarksPath } from './packs/finding'

export interface TagRename {
  from: string
  to: string
  /** `done` can be taken back; `undone` was. */
  state: 'working' | 'done' | 'undone'
  /** How far it is, while it works. */
  at: number
  all: number
  said: string
  /** The notes that still have the name they should not have, to be looked for. */
  rest: string | null
}

interface Held {
  rename: TagRename
  epoch: number
  notes: Changes
  bases: Changes
}

/** The last one, until it is put away or another vault is opened. */
const useHeld = create<{ held: Held | null }>(() => ({ held: null }))

export function useTagRename(): TagRename | null {
  const held = useHeld((state) => state.held)
  const epoch = useAppStore((state) => state.vaultEpoch)
  return held?.epoch === epoch ? held.rename : null
}

export const putTagRenameAway = (): void => useHeld.setState({ held: null })

const store = () => useAppStore.getState()

/** What is in here brings the YAML reader, which few vaults need. */
type InBases = Pick<typeof import('../core/baseTags'), 'renameTagInBase' | 'usesTagOtherwise'>
const NO_BASES: InBases = { renameTagInBase: (text) => text, usesTagOtherwise: () => false }

/** Whether a bookmark looks for the tag, or a card of a canvas has it. */
async function isElsewhere(name: string): Promise<boolean> {
  const bookmarks = store().notes.get(bookmarksPath())
  for (const { target } of allBookmarks(bookmarks ? readBookmarks(bookmarks.content) : [])) {
    const link = target?.kind === 'app' ? readAppLink(target.href) : null
    if (link?.open === 'search' && parseQuery(link.query).tags.some((tag) => isTagOrBelow(tag, name))) return true
  }
  // Most cards have no tag at all, and only those that may are taken apart.
  const sign = `#${name.toLowerCase()}`
  return anyCanvas((model) =>
    model.nodes.some((node) => {
      const text = kindOf(node) === 'text' ? textIn(node, 'text') : ''
      return text.toLowerCase().includes(sign) && usesTag(text, name)
    }),
  )
}

/** The name to be given to `from`, or null. One that cannot be is asked for again, with why, and is not lost. */
async function askForName(from: string): Promise<string | null> {
  const { vaultEpoch } = store()
  let typed = from
  let message: string | null = null
  for (;;) {
    const answer = await store().askText(`Rename "#${from}" everywhere`, typed, {
      inputLabel: 'New name',
      confirmLabel: 'Rename',
      ...(message !== null && { message }),
    })
    if (answer === null || store().vaultEpoch !== vaultEpoch) return null
    message = tagProblem(from, answer)
    if (message === null) return tagName(answer)
    typed = answer
  }
}

/** Ask for the new name and whether to go ahead, and do it. */
export async function askToRenameTag(tag: string): Promise<void> {
  if (isChanging()) return
  const { vaultEpoch: epoch, adapter, pushToast } = store()
  const here = (): boolean => store().vaultEpoch === epoch
  if (!adapter?.writable) return pushToast('This vault is read-only.', 'error')
  const from = tagName(tag)
  const to = await askForName(from)
  if (to === null) return

  const { notes } = store()
  const plan = planTagRename(notes, from, to, (path) => !isDenied(adapter, path))
  if (plan.rename.length + leftOfTag(plan).length === 0) return pushToast(`No note has #${from}.`, 'info')
  if (plan.rename.length === 0) {
    const { message } = askingTagRename({ ...plan, below: [], merges: false }, { changed: 0, left: [] })
    return pushToast(`No note can be changed. ${message}`, 'info')
  }
  let inBases = NO_BASES
  try {
    if (basesIn().length > 0) inBases = await import('../core/baseTags')
  } catch {
    return pushToast('The bases could not be looked at. Check the connection and try again.', 'error')
  }
  // Those that cannot be changed safely are named before, and are not tried.
  const using = await basesWith((text) => inBases.renameTagInBase(text, from, to) ?? text)
  const others: NotePath[] = []
  for (const path of basesIn()) {
    await withBase(path, (text) => {
      if (text !== null && (inBases.usesTagOtherwise(text, from) || inBases.renameTagInBase(text, from, to) === null)) others.push(path)
    })
  }
  if (!here()) return
  const { title, message } = askingTagRename(plan, { changed: using.filter((path) => !isDenied(adapter, path)).length, left: others })
  if (!(await store().askConfirm(title, { message, confirmLabel: 'Rename' })) || !here()) return
  await alone(() => renameAll(plan, using, inBases, notes))
}

async function renameAll(plan: TagPlan, using: readonly NotePath[], inBases: InBases, listed: Parameters<typeof tagRenamer>[0]): Promise<void> {
  const { from, to } = plan
  const { vaultEpoch: epoch } = store()
  const here = (): boolean => store().vaultEpoch === epoch
  const all = plan.rename.length
  const show = (rename: Partial<TagRename>, notes: Changes = new Map(), bases: Changes = new Map()): void =>
    useHeld.setState({ held: { rename: { from, to, state: 'working', at: 0, all, said: '', rest: null, ...rename }, epoch, notes, bases } })
  show({})
  const elsewhere = isElsewhere(from).catch(() => false)
  const outcome = await changeNotes(plan.rename, tagRenamer(listed, from, to), (at) => show({ at }))
  if (!here()) return
  const bases =
    outcome.changes.size === 0
      ? { changes: new Map(), failed: [] }
      : await changeBases(using, (_, text) => inBases.renameTagInBase(text, from, to))
  const isUsed = await elsewhere
  if (!here()) return
  const left = leftOfTag(plan).length + outcome.left
  show(
    {
      state: 'done',
      at: all,
      said: saidTagRename(outcome.changes.size, left, outcome.failed, isUsed) + saidBases(bases.changes.size, bases.failed),
      rest: left + outcome.failed > 0 ? from : null,
    },
    outcome.changes,
    bases.changes,
  )
}

/** Take the last rename back, in the notes and bases it changed. */
export const undoTagRename = (): Promise<void> => alone(undoIt)

async function undoIt(): Promise<void> {
  const { held } = useHeld.getState()
  if (!held || held.rename.state !== 'done' || held.epoch !== store().vaultEpoch) return
  const { from, to } = held.rename
  const here = (): boolean => store().vaultEpoch === held.epoch
  const { adapter } = store()
  const show = (rename: Partial<TagRename>): void => useHeld.setState({ held: { ...held, rename: { ...held.rename, ...rename } } })
  const all = held.notes.size
  show({ state: 'working', at: 0, all })
  // Whoever may not change one any more is told so, and not that somebody did.
  const there = [...held.notes.keys()].filter((path) => store().notes.has(path))
  const paths = there.filter((path) => !isDenied(adapter, path))
  const outcome = await changeNotes(paths, tagUndoer(held.notes, from, to), (at) => show({ state: 'working', at, all }))
  if (!here()) return
  // A base that was changed since may ask for both by now, and is left.
  const bases = await changeBases([...held.bases.keys()], (path, text) => {
    const change = held.bases.get(path)!
    return text === change.after ? change.before : null
  })
  if (!here()) return
  const stuck = outcome.failed + there.length - paths.length
  const changed = outcome.left + all - there.length
  const names = bases.failed.map((path) => `"${path}"`).join(', ')
  show({
    state: 'undone',
    at: all,
    said:
      saidTagUndo(outcome.changes.size, changed) +
      (stuck > 0 ? ` ${stuck.toLocaleString('en')} could not be changed back.` : '') +
      saidBases(bases.changes.size, []) +
      (names === '' ? '' : ` ${names} could not be changed back.`),
    rest: changed + stuck > 0 ? to : null,
  })
}

/** Ask which tag it is, for whoever is not in the list of tags. */
export async function askForTagToRename(): Promise<void> {
  const { searchQuery, vaultEpoch } = store()
  const [, looked = ''] = /^tag:(\S+)$/.exec(searchQuery.trim()) ?? []
  const tag = await store().askText('Rename a tag everywhere', looked, { inputLabel: 'Tag', confirmLabel: 'Next' })
  if (tag === null || store().vaultEpoch !== vaultEpoch) return
  const name = tagName(tag).replace(/\/+$/, '')
  if (name === '') return
  // In the letters it has, whatever was typed.
  const known = [...indexNow().tags.keys()].find((one) => isTagOrBelow(one, name))
  if (known === undefined) return store().pushToast(`No note has #${name}.`, 'info')
  await askToRenameTag(known.slice(0, name.length))
}
