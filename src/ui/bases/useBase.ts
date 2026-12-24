/**
 * SpaceLink — a base as the screen needs it: the file read, the view run over
 * the notes, and everything the reader can do to either.
 *
 * The file is a document (`state/documents.ts`) and is changed there and nowhere
 * else. Where it cannot be changed — a read-only vault, a block in a note — the
 * same changes are made to a text of this screen's own, and are gone with it.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'

import { changeBase, readBase } from '../../core/bases/baseFile'
import { editRow, newRowProperties } from '../../core/bases/edits'
import { STEPS, compile, compileFormulas } from '../../core/bases/evaluate'
import { runView, searchResult } from '../../core/bases/query'
import { queryInput } from '../../core/bases/source'
import type {
  BaseChange,
  BaseGroup,
  BaseModel,
  BaseReadResult,
  BaseResult,
  BaseRow,
  PropertyId,
} from '../../core/bases/types'
import { textOf } from '../../core/bases/values'
import { editProperty, hasProperty, lockedProperties, readProperties } from '../../core/markdown/frontmatter'
import type { PropertyValue } from '../../core/markdown/frontmatter'
import { whyNot, whyNotMake } from '../../core/vault/access'
import { documentAt, openDocument, setDocumentText, useDocument } from '../../state/documents'
import { basename, dirname, joinPath, plainName, resolveFileTarget, sanitizeFileName, useAppStore } from '../../state/store'
import type { AppState } from '../../state/store'
import type { Note, NotePath, ParsedNote } from '../../types'
import { valueToText } from '../PageHeader'
import { isNarrowViewport, NARROW_QUERY } from '../useNarrowLayout'
import { loadKept, saveKept } from './kept'
import type { LayoutProps, PropertyChange } from './layoutProps'
import { commonKind, knownProperties, labelOf, nameOf } from './labels'
import type { KnownProperty } from './labels'

/* ------------------------------------------------------------------ *
 * The notes, a moment after they changed
 * ------------------------------------------------------------------ */

/** A view is run again this long after the notes changed. */
const SETTLE_MS = 150
/** But no later than this, for somebody who does not stop typing. */
const LATEST_MS = 1000

type Vault = Pick<AppState, 'notes' | 'attachments' | 'index'>
const vaultNow = (): Vault => {
  const { notes, attachments, index } = useAppStore.getState()
  return { notes, attachments, index }
}
const sameVault = (a: Vault, b: Vault): boolean =>
  a.notes === b.notes && a.attachments === b.attachments && a.index === b.index

/** The notes and files of the vault, and a function that takes them as they are this moment. */
function useVault(): [Vault, () => Vault] {
  const [vault, setVault] = useState(vaultNow)
  const flush = useCallback((): Vault => {
    const now = vaultNow()
    setVault((was) => (sameVault(was, now) ? was : now))
    return now
  }, [])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let since = 0
    const take = (): void => {
      timer = undefined
      flush()
    }
    // Changed between the first drawing and now.
    flush()
    const stop = useAppStore.subscribe((state, before) => {
      if (sameVault(state, before)) return
      if (timer === undefined) since = Date.now()
      clearTimeout(timer)
      timer = setTimeout(take, Math.max(0, Math.min(SETTLE_MS, since + LATEST_MS - Date.now())))
    })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [flush])
  return [vault, flush]
}

/** Changes when the day does, so that `today()` is not yesterday in a tab left open. */
function useDay(): string {
  const [day, setDay] = useState(() => new Date().toDateString())
  useEffect(() => {
    const look = (): void => setDay(new Date().toDateString())
    const timer = setInterval(look, 60_000)
    return () => clearInterval(timer)
  }, [])
  return day
}

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(isNarrowViewport)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined
    const list = window.matchMedia(NARROW_QUERY)
    const change = (): void => setNarrow(list.matches)
    list.addEventListener?.('change', change)
    return () => list.removeEventListener?.('change', change)
  }, [])
  return narrow
}

/* ------------------------------------------------------------------ *
 * The text of the base
 * ------------------------------------------------------------------ */

export interface BaseSource {
  /** The `.base` file. */
  path?: NotePath
  /** Or the text of a block. */
  text?: string
}

interface BaseText {
  /** The text on the screen. Null while there is none to show. */
  text: string | null
  read: BaseReadResult | null
  /** Why changes are on this screen only; undefined when they are saved. */
  onlyHere: string | undefined
  /** There are such changes. */
  changedHere: boolean
  change(changes: BaseChange[]): boolean
}

const VAULT_READ_ONLY = 'This vault is read-only.'

export function useBaseText({ path, text: block }: BaseSource): BaseText {
  const doc = useDocument(path ?? '')
  const writable = useAppStore((state) => state.adapter?.writable ?? false)
  useEffect(() => (path === undefined ? undefined : openDocument(path)), [path])
  const source = path === undefined ? (block ?? '') : doc.status === 'ready' ? doc.text : null
  /** Changes that cannot be saved, on the text they were made on: another text from outside ends them. */
  const [here, setHere] = useState<{ of: string; text: string } | null>(null)
  const hereNow = useRef(here)
  const text = here && here.of === source ? here.text : source
  const read = useMemo(() => (text === null ? null : readBase(text)), [text])
  const onlyHere =
    path === undefined
      ? 'Changes here are not kept. Edit the block in the note.'
      : !doc.readOnly
        ? undefined
        : `Shown only to you. ${writable ? 'You can read this file but not change it.' : VAULT_READ_ONLY}`

  const change = useCallback(
    (changes: BaseChange[]): boolean => {
      // Not what was drawn: two changes can follow each other within one drawing.
      const now = path === undefined ? undefined : documentAt(path)
      const of = path === undefined ? (block ?? '') : now?.status === 'ready' ? now.text : null
      if (of === null) return false
      const last = hereNow.current
      const saved = now !== undefined && !now.readOnly
      try {
        const next = changeBase(!saved && last?.of === of ? last.text : of, changes)
        if (saved) setDocumentText(path!, next)
        else setHere((hereNow.current = { of, text: next }))
        return true
      } catch {
        const name = path === undefined ? 'This base' : `"${plainName(path)}"`
        useAppStore.getState().pushToast(`${name} could not be changed safely. Use "Edit as text".`, 'error')
        return false
      }
    },
    [path, block],
  )
  return { text, read, onlyHere, changedHere: here !== null && here.of === source, change }
}

/* ------------------------------------------------------------------ *
 * Rights and reasons
 * ------------------------------------------------------------------ */

const WORKED_OUT = 'This is worked out from the file and cannot be changed here.'

/** The locked properties of each note, by what was read from its text: kept until that changes. */
const lockedByNote = new WeakMap<ParsedNote, ReadonlyMap<string, string>>()

function lockedIn(note: Note, key: string): string | undefined {
  let locked = lockedByNote.get(note.parsed)
  if (!locked) lockedByNote.set(note.parsed, (locked = lockedProperties(note.content)))
  return locked.get(key)
}

function whyLocked(vault: Vault, path: NotePath, property: PropertyId): string | undefined {
  const { adapter } = useAppStore.getState()
  const renames = property === 'file.name' || property === 'file.basename' || property === 'file.folder'
  if (!renames && !property.startsWith('note.')) return WORKED_OUT
  if (!adapter?.writable) return VAULT_READ_ONLY
  const refusal = whyNot(adapter, path)
  if (refusal !== null) return refusal
  if (renames) return undefined
  const note = vault.notes.get(path)
  if (note) return lockedIn(note, nameOf(property))
  return vault.attachments.some((file) => file.path === path) ? 'Only notes have properties. This is another kind of file.' : goneOf(path)
}

/** With what was to be written there: no cell is left to show it in. */
function goneOf(path: NotePath, changes: readonly PropertyChange[] = []): string {
  const lost = changes.map(([, value]) => valueToText(value)).filter((text) => text !== '')
  return `"${plainName(path)}" is not in this vault any more.${lost.length === 0 ? '' : ` Not saved: ${lost.join(', ')}`}`
}

/* ------------------------------------------------------------------ *
 * Undo
 * ------------------------------------------------------------------ */

interface Changed {
  path: NotePath
  keys: readonly string[]
  /** The whole text on both sides: where nothing else was typed since, that is what comes back. */
  before: string
  after: string
}

const UNDO_KEPT = 100
const CHANGED_SINCE = 'That change was changed again since. Nothing was undone.'

const valueIn = (source: string, key: string): unknown => (hasProperty(source, key) ? (readProperties(source)[key] ?? null) : undefined)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

function takenBack({ keys, before, after }: Changed, text: string): string | { refused: string } {
  if (text === after) return before
  if (keys.some((key) => !same(valueIn(text, key), valueIn(after, key)))) return { refused: CHANGED_SINCE }
  return withValues(text, keys.map((key) => [key, valueIn(before, key) as PropertyValue | undefined]))
}

/** `source` with several properties set; refused as a whole when one of them is. */
function withValues(
  source: string,
  values: readonly (readonly [key: string, value: PropertyValue | undefined])[],
): string | { refused: string } {
  let text = source
  for (const [key, value] of values) {
    const edit = editRow(text, `note.${key}`, value)
    if (edit.refused !== undefined) return { refused: edit.refused }
    text = edit.source
  }
  return text
}

/* ------------------------------------------------------------------ *
 * The base
 * ------------------------------------------------------------------ */

/** What a value was to be changed to, for one cell. */
export interface CellRef {
  row: BaseRow
  property: PropertyId
}

/** `unreadable`: it is no formula at all, and not one that only fails for this file. */
export type Tried = { value: string; file: string } | { error: string; unreadable?: true }

export interface Base {
  /** The view as the file has it now, for the toolbar and its panels. */
  layout: LayoutProps
  /** What a layout is drawn from. While a big view is worked out again it is still the one before. */
  drawn: LayoutProps
  /** Before the search: how many files the view has. */
  all: BaseResult
  query: string
  setQuery(query: string): void
  /** Show another view. `name` is given because one that was just added or renamed is not in `model` yet. */
  show(index: number, name: string): void
  /** Change the file. False when that was not possible, which has been said. */
  apply(changes: BaseChange[]): boolean
  /** The view that was asked for and is not there. */
  missing: string | undefined
  /** Asked for when a menu opens: it goes through every note. */
  known(): KnownProperty[]
  /** What a formula gives for the first file, or what is wrong with it. */
  tryFormula(name: string, source: string): Tried
  /** Take back the last change of a property made in this view. */
  undo(): Promise<void>
  /** Empty several cells as one change. */
  clear(cells: readonly CellRef[]): Promise<void>
}

export interface UseBase extends BaseSource {
  model: BaseModel
  change(changes: BaseChange[]): boolean
  /** What `this` means. */
  self: NotePath
  /** The view that is asked for by name, and what to do when another is chosen. */
  wanted?: string
  onView?(name: string): void
  paneId?: string
}

/** Open what was just made in the pane beside this one, as "Open to the right" does. */
function openBeside(path: NotePath, paneId: string | undefined, narrow: boolean): void {
  const store = useAppStore.getState()
  const at = store.panes.findIndex((pane) => pane.id === (paneId ?? store.activePaneId))
  const next = store.panes[at + 1]
  if (next) store.openPath(path, { paneId: next.id, mode: 'edit' })
  else if (narrow || store.panes.length >= 3) store.openPath(path, { newTab: true, mode: 'edit' })
  else {
    store.splitPane()
    useAppStore.getState().openPath(path, { mode: 'edit' })
  }
}

export function useBase(options: UseBase): Base {
  const { model, change, path, self, wanted, onView, paneId } = options
  const [vault, flush] = useVault()
  const day = useDay()
  const narrow = useNarrow()
  const names = useAppStore((state) => state.listsOf)
  const writable = useAppStore((state) => state.adapter?.writable ?? false)
  /** Another number: the reader may change other notes than before. */
  const accessEpoch = useAppStore((state) => state.accessEpoch)

  /* -- which view, and which groups are folded ----------------------- */

  const [kept, setKept] = useState(() => (path === undefined ? { collapsed: [] } : loadKept(path, names)))
  const keep = useCallback(
    (next: typeof kept) => {
      setKept(next)
      if (path !== undefined) saveKept(path, names, next)
    },
    [path, names],
  )
  /** Two views can have one name, so the place is remembered beside it. */
  const [chosen, setChosen] = useState<{ index: number; name: string } | null>(null)
  const place = (name: string | undefined): number => model.views.findIndex((view) => view.name === name)
  const asked = wanted === undefined ? -1 : place(wanted)
  const [answered, setAnswered] = useState(wanted)
  // Opened anew at another view, by a link: that counts from then on.
  if (answered !== wanted) {
    setAnswered(wanted)
    if (chosen !== null && chosen.name !== wanted) setChosen(null)
  }
  const held = chosen !== null && model.views[chosen.index]?.name === chosen.name ? chosen.index : place(chosen?.name)
  const viewIndex = [held, asked, place(kept.view), 0].find((index) => index >= 0)!
  const view = model.views[viewIndex]!
  const show = useCallback(
    (index: number, name: string) => {
      setChosen({ index, name })
      keep({ ...keptNow.current, view: name })
      onViewNow.current?.(name)
    },
    [keep],
  )

  /* -- the rows ------------------------------------------------------ */

  const inputOf = useCallback(
    ({ notes, attachments, index }: Vault, now?: Date) =>
      queryInput({ notes, files: attachments, index, resolveFile: resolveFileTarget }, self, now),
    [self],
  )
  // `day` is not read: a new one is what makes `now` another.
  const input = useMemo(() => inputOf(vault), [inputOf, vault, day])
  // Not within the key that changed it: with thousands of notes, reading the file, running the view and drawing
  // it in one go is a pause that somebody who types in a filter notices.
  const now = useMemo(() => ({ model, viewIndex }), [model, viewIndex])
  const ran = useDeferredValue(now)
  const ranView = ran.model.views[ran.viewIndex]!
  const all = useMemo(() => runView(ran.model, ran.viewIndex, input), [ran, input])
  const [query, setQuery] = useState('')
  const later = useDeferredValue(query)
  // The columns of a board must not come and go while somebody types.
  const result = useMemo(() => searchResult(all, ranView.order, later, ranView.type === 'kanban'), [all, ranView, later])

  /* -- what the callbacks below go by, as it is when they are called -- */

  const modelNow = useRef(model)
  const viewNow = useRef(viewIndex)
  const vaultNow = useRef(vault)
  const inputNow = useRef(input)
  const allNow = useRef(all)
  const keptNow = useRef(kept)
  const onViewNow = useRef(onView)
  modelNow.current = model
  viewNow.current = viewIndex
  vaultNow.current = vault
  inputNow.current = input
  allNow.current = all
  keptNow.current = kept
  onViewNow.current = onView

  /* -- changing notes ------------------------------------------------ */

  const undoable = useRef<Changed[][]>([])
  /** The changes on their way. An undo waits for them, or it would take back the one before. */
  const working = useRef<Promise<unknown>>(Promise.resolve())

  /** Properties of one note. What was changed is added to `step`, for the undo. */
  const setValues = useCallback(
    async (at: NotePath, changes: readonly PropertyChange[], step: Changed[]): Promise<boolean> => {
      const values = changes.map(([property, value]) => [nameOf(property), value] as const)
      const keys = values.map(([key]) => key)
      const made: Changed[] = []
      const answer = await useAppStore.getState().changeNote(at, (text) => {
        const next = withValues(text, values)
        // Asked again when the note was changed meanwhile: only the last was written, and is what an undo starts from.
        made.length = 0
        if (typeof next !== 'string') return next
        if (next === text) return null
        made.push({ path: at, keys, before: text, after: next })
        return next
      })
      const { notes, pushToast } = useAppStore.getState()
      if (answer === 'missing') pushToast(goneOf(at, changes), 'error')
      // Not sent, but in the note on this screen, unsaved like anything typed there.
      const shown = notes.get(at)?.content ?? ''
      const waits = answer === 'failed' && values.every(([key, value]) => same(valueIn(shown, key), value))
      const done = answer === 'saved' || answer === 'unchanged' || waits
      if (done) step.push(...made)
      flush()
      return done
    },
    [flush],
  )
  const remember = useCallback((step: Changed[]) => {
    if (step.length > 0) undoable.current = [...undoable.current, step].slice(-UNDO_KEPT)
  }, [])

  const editMany = useCallback(
    async (row: BaseRow, changes: readonly PropertyChange[]): Promise<boolean> => {
      const why = changes.map(([property]) => whyLocked(vaultNow.current, row.path, property)).find((one) => one !== undefined)
      if (why !== undefined) {
        useAppStore.getState().pushToast(why === goneOf(row.path) ? goneOf(row.path, changes) : why, 'error')
        return false
      }
      const work = (async (): Promise<boolean> => {
        const step: Changed[] = []
        const done = await setValues(row.path, changes, step)
        remember(step)
        return done
      })()
      working.current = Promise.allSettled([working.current, work])
      return work
    },
    [remember, setValues],
  )

  const edit = useCallback(
    async (row: BaseRow, property: PropertyId, value: PropertyValue | undefined): Promise<boolean> => {
      if (property.startsWith('note.')) return editMany(row, [[property, value]])
      const { path: at } = row
      const store = useAppStore.getState()
      const why = whyLocked(vaultNow.current, at, property)
      if (why !== undefined) {
        store.pushToast(why, 'error')
        return false
      }
      const text = String(value ?? '').trim()
      const isNote = vaultNow.current.notes.has(at)
      let to: NotePath
      if (property === 'file.folder') {
        const folder = text.split('/').filter((part) => part.trim() !== '').map(sanitizeFileName).join('/')
        to = joinPath(folder, at.slice(at.lastIndexOf('/') + 1))
      } else {
        if (text === '') return false
        const extension = /\.[^./]+$/.exec(at)?.[0] ?? ''
        const plain = text.toLowerCase().endsWith(extension.toLowerCase()) ? text.slice(0, text.length - extension.length) : text
        to = joinPath(dirname(at), sanitizeFileName(plain) + extension)
      }
      if (to === at) return true
      const done = await (isNote ? store.renameNote(at, to) : store.renameFile(at, to))
      flush()
      return done
    },
    [editMany, flush],
  )

  const clear = useCallback(
    async (cells: readonly CellRef[]): Promise<void> => {
      const step: Changed[] = []
      for (const { row, property } of cells) {
        if (!property.startsWith('note.') || whyLocked(vaultNow.current, row.path, property) !== undefined) continue
        // The name stays, without a value. A note that has no such property gets none.
        if (Object.hasOwn(row.facts.properties, nameOf(property))) await setValues(row.path, [[property, null]], step)
      }
      remember(step)
    },
    [remember, setValues],
  )

  const undo = useCallback(async (): Promise<void> => {
    await working.current
    const step = undoable.current.pop()
    if (!step) return useAppStore.getState().pushToast('There is nothing to undo in this view.', 'info')
    const left: Changed[] = []
    for (const changed of [...step].reverse()) {
      let again = false
      const answer = await useAppStore.getState().changeNote(changed.path, (text) => {
        const back = takenBack(changed, text)
        again = typeof back !== 'string'
        return back
      })
      if (answer === 'missing') useAppStore.getState().pushToast(goneOf(changed.path), 'error')
      // Out of reach: it can still be taken back later. One that was changed again cannot.
      if (answer === 'failed' && !again) left.unshift(changed)
    }
    if (left.length > 0) undoable.current.push(left)
    flush()
  }, [flush])

  const create = useCallback(
    async (group?: BaseGroup, properties?: Record<string, PropertyValue>): Promise<void> => {
      const store = useAppStore.getState()
      const wantedOf = newRowProperties(modelNow.current, modelNow.current.views[viewNow.current]!, group)
      let text = ''
      for (const [key, value] of Object.entries({ ...wantedOf.properties, ...properties })) {
        // One that has no spelling is left out; the note is made all the same.
        text = editProperty(text, key, value).source
      }
      const folder = wantedOf.folder ?? store.settings.newNoteFolder
      const made = await store.createNote(joinPath(folder, 'Untitled.md'), text)
      if (made === null) return
      openBeside(made, paneId, isNarrowViewport())
      const shown = runView(modelNow.current, viewNow.current, inputOf(flush()))
      if (!shown.groups.some((entry) => entry.rows.some((row) => row.path === made))) {
        store.pushToast(`"${basename(made)}" was created, but this view does not show it.`, 'info')
      }
    },
    [flush, inputOf, paneId],
  )

  /* -- the rest ------------------------------------------------------ */

  const collapsed = useMemo(() => new Set(kept.collapsed), [kept.collapsed])
  const toggleGroup = useCallback(
    (id: string) => {
      const { collapsed } = keptNow.current
      keep({ ...keptNow.current, collapsed: collapsed.includes(id) ? collapsed.filter((other) => other !== id) : [...collapsed, id] })
    },
    [keep],
  )
  const open = useCallback(
    (at: NotePath, { newTab }: { newTab?: boolean } = {}) =>
      useAppStore.getState().openFile(at, { ...(paneId === undefined ? {} : { paneId }), ...(newTab ? { newTab } : {}) }),
    [paneId],
  )
  const locked = useCallback((row: BaseRow, property: PropertyId) => whyLocked(vault, row.path, property), [vault, accessEpoch])
  const newNoteFolder = useAppStore((state) => state.settings.newNoteFolder)
  const noNew = useCallback(
    (group?: BaseGroup) => {
      const folder = newRowProperties(model, view, group).folder ?? newNoteFolder
      return whyNotMake(useAppStore.getState().adapter, joinPath(folder, 'Untitled.md')) ?? undefined
    },
    [model, view, newNoteFolder, accessEpoch],
  )
  const label = useCallback((id: PropertyId) => labelOf(model, id), [model])
  const changeFile = useCallback((changes: BaseChange[]): void => void change(changes), [change])

  const known = useCallback(
    () =>
      knownProperties(modelNow.current, inputNow.current.files, (id) =>
        commonKind(allNow.current.groups.flatMap((group) => group.rows.slice(0, 50).map((row) => row.values[id]))),
      ),
    [],
  )
  const tryFormula = useCallback((name: string, source: string): Tried => {
    const one = compile(source)
    if (!one.ok) return { error: one.message, unreadable: true }
    const { compiled, problems } = compileFormulas({ ...modelNow.current.formulas, [name]: source })
    if (Object.hasOwn(problems, name)) return { error: problems[name]!, unreadable: true }
    const { files, ...rest } = inputNow.current
    const file = allNow.current.groups.find((group) => group.rows.length > 0)?.rows[0]?.facts ?? files[0]
    if (!file) return { value: '', file: '' }
    const value = one.compiled.run({ ...rest, file, formulas: compiled, now: new Date(), steps: { left: STEPS } })
    if (value !== null && typeof value === 'object' && value.t === 'error') return { error: value.message }
    return { value: textOf(value), file: file.basename }
  }, [])

  const layout: LayoutProps = {
    model,
    view,
    viewIndex,
    result,
    writable,
    narrow,
    collapsed,
    toggleGroup,
    open,
    edit,
    editMany,
    locked,
    create: (group, properties) => void create(group, properties),
    noNew,
    change: changeFile,
    label,
  }
  return {
    layout,
    drawn: ran === now ? layout : { ...layout, model: ran.model, view: ranView, viewIndex: ran.viewIndex },
    all,
    query,
    setQuery,
    show,
    apply: change,
    missing: wanted !== undefined && asked < 0 && chosen === null ? wanted : undefined,
    known,
    tryFormula,
    undo,
    clear,
  }
}
