/**
 * SpaceLink — what is put into a note at the cursor and needs more than the
 * editor: a moment, a footnote, a template, a base or a canvas made beside the
 * note. And the unique note, whose name is a moment. Loaded when first used.
 */
import type { Command, EditorView } from '@codemirror/view'

import { formatMoment } from '../../core/dates'
import { uniqueName, whyNoName } from '../../core/uniqueNote'
import { whyNotMake } from '../../core/vault/access'
import { basename, dirname, joinPath, resolveFileTarget, textOfNewNote, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { askForTemplate } from '../ask'
import { fromPacks } from '../packs'
import { editorOf } from './activeEditor'

const store = () => useAppStore.getState()

/** The pane an editor is in, and the note it shows. Null for one that shows no note. */
function placeOf(view: EditorView | undefined): { paneId: string; path: NotePath } | null {
  const pane = view && store().panes.find((one) => editorOf(one.id) === view)
  const tab = pane?.tabs.find((one) => one.id === pane.activeTabId)
  return pane && tab?.kind === 'note' && tab.path ? { paneId: pane.id, path: tab.path } : null
}

/** Over what is selected, as anything typed goes. */
function write(view: EditorView, text: string): void {
  view.dispatch(view.state.replaceSelection(text), { userEvent: 'input', scrollIntoView: true })
}

/** The date or the time of now, as `{{date}}` and `{{time}}` of a template give it. */
export function insertMoment(view: EditorView, what: 'date' | 'time'): void {
  const { templateDateFormat, templateTimeFormat } = store().settings
  if (!view.state.readOnly) write(view, formatMoment(what === 'date' ? templateDateFormat : templateTimeFormat, new Date()))
  view.focus()
}

export const pickTemplate = {
  can: (view: EditorView | undefined): boolean => placeOf(view) !== null,
  run: ((view) => {
    const place = placeOf(view)
    if (place) askForTemplate({ paneId: place.paneId })
    return place !== null
  }) satisfies Command,
}

/** A footnote is numbered and given its text by the command for it. */
const footnote = () =>
  fromPacks((pack) => pack.commands?.({ activePath: null, isStarred: false })).find((one) => one.id === 'reading:footnote')

export const insertFootnote = {
  can: (view: EditorView | undefined): boolean => placeOf(view) !== null && footnote() !== undefined,
  run: (() => {
    void footnote()?.run()
    return true
  }) satisfies Command,
}

/** Whether a file may be made beside the note of this editor. */
export function mayMakeFilesHere(view: EditorView | undefined): boolean {
  const place = placeOf(view)
  const { adapter } = store()
  return place !== null && adapter?.writable === true && whyNotMake(adapter, joinPath(dirname(place.path), 'Untitled.base'), 'files') === null
}

/** Make a file beside the note, and show it where the cursor is. */
async function makeBeside(view: EditorView, name: string, text: () => string | Promise<string>): Promise<void> {
  const place = placeOf(view)
  if (!place) return
  const made = await store().createTextFile(joinPath(dirname(place.path), name), await text())
  // Not made: said already.
  if (made === null) return
  if (placeOf(view)?.path !== place.path || view.state.readOnly) {
    store().pushToast(`"${basename(made)}" was made, and is not in the note, which is not open any more.`, 'info')
    return
  }
  const short = made.slice(made.lastIndexOf('/') + 1)
  const found = resolveFileTarget(short, place.path, store().attachments) === made
  write(view, `![[${found ? short : made}]]`)
  view.focus()
}

/** So that a library that could not be loaded is said. */
function make(view: EditorView, name: string, text: () => string | Promise<string>): boolean {
  makeBeside(view, name, text).catch(() =>
    store().pushToast(`"${name}" could not be made. Check the connection and try again.`, 'error'),
  )
  return true
}

export const insertBase: Command = (view) =>
  make(view, 'Untitled.base', async () => (await import('../../core/bases/baseFile')).newBase())

export const insertCanvas: Command = (view) => make(view, 'Untitled.canvas', () => '')

async function makeUnique(): Promise<void> {
  const { settings, vaultEpoch, pushToast } = store()
  const { uniqueNoteFolder: folder, uniqueNoteFormat: format, uniqueNoteTemplate: template } = settings
  const wrong = whyNoName(format, new Date())
  if (wrong !== null) return pushToast(`${wrong} Change the format of unique notes in the settings.`, 'error')
  const pathOf = (name: string): NotePath => joinPath(folder, `${name}.md`)
  // Names another device or program has, and this window has not heard of.
  const found = new Set<string>()
  for (;;) {
    const { adapter, notes } = store()
    const known = new Set([...notes.keys()].map((path) => path.toLowerCase()))
    const name = uniqueName(format, new Date(), (one) => found.has(one) || known.has(pathOf(one).toLowerCase()))
    if (name === null) return pushToast('No free name was found.', 'error')
    const path = pathOf(name)
    const why = whyNotMake(adapter, path)
    if (why !== null) return pushToast(why, 'error')
    const there = (await adapter?.exists(path).catch(() => false)) === true
    if (store().vaultEpoch !== vaultEpoch) return
    if (there) {
      found.add(name)
      continue
    }
    const made = await store().createNote(path, textOfNewNote(template, name))
    if (made !== null && store().vaultEpoch === vaultEpoch) store().openPath(made, { mode: 'edit' })
    return
  }
}

let last: Promise<void> = Promise.resolve()
/** A note named after this minute. One after the other, so that two asked for at once get two names. */
export function newUniqueNote(): Promise<void> {
  last = last.then(makeUnique)
  return last
}
