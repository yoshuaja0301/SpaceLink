/**
 * SpaceLink — text files that are not notes, open to be changed: `.base` and
 * `.canvas`.
 *
 * They need what notes have in `store.ts`: a save soon after typing, one
 * conflict copy when another device was first, and no way out of a tab, a file
 * or a vault that loses what was typed. This is a second, small store for
 * that, and the only way such a file is edited.
 *
 * Everything one document asks of its vault is done one thing after the other
 * (`inTurn`): a read cannot come back with what the file said before a save
 * that landed meanwhile, and two saves cannot overtake each other.
 *
 * It and `store.ts` import each other. Nothing here is touched before the
 * first call, so the order in which they load does not matter.
 */
import { useMemo } from 'react'
import { create } from 'zustand'

import { isDenied } from '../core/vault/access'
import type { NotePath, VaultAdapter, VaultChange } from '../types'
import {
  AUTOSAVE_MS_MIN,
  conflictCopyPath,
  isNotFound,
  lookFor,
  nameSettled,
  plainName,
  reasonOf,
  sendSave,
  useAppStore,
} from './store'

export type DocumentStatus = 'loading' | 'ready' | 'missing' | 'failed'

export interface TextDocument {
  path: NotePath
  status: DocumentStatus
  /** With `\n`; the file's own line endings go back on when it is saved. */
  text: string
  /** The text the vault last gave or took. What a save is made on. */
  saved: string
  /** Why it could not be opened. */
  error?: string
  dirty: boolean
  saving: boolean
  /** Counts replacements from outside, so a view can forget its undo steps. */
  outside: number
  /** The vault, or this reader's rights in it, allow no change: `setDocumentText` does nothing. */
  readOnly: boolean
}

/** Joins two versions made from one. null when they cannot be joined safely. */
export type MergeTexts = (base: string, mine: string, theirs: string) => string | null

/** Unsaved text, as the file it belongs in would hold it. */
export interface UnsavedText {
  path: NotePath
  text: string
}

const MB = 1024 * 1024
/** Larger than any base or canvas made by hand, and still quick to parse and draw. */
const LIMIT_MB = 5

/** A copy the vault made of a refused save, and the text in it. */
interface Copy {
  path: NotePath
  text: string
}

interface Doc extends TextDocument {
  adapter: VaultAdapter | null
  /** `saved`, or null when the vault has no such file: the next save then makes it. */
  base: string | null
  /** The marks of the file that are not in `text`. */
  mark: '' | '\uFEFF'
  lineEnding: '\n' | '\r\n'
  merge?: MergeTexts
  /** Everyone who has it open. */
  holders: Set<symbol>
  timer?: ReturnType<typeof setTimeout>
  /** The end of the queue, and what is being done now. */
  queue: Promise<void>
  running: Promise<void> | null
  /** Raised when the document goes to another vault: an answer of the one before is not about it. */
  era: number
  /** A save failed without saying whether the vault has it, so the vault may not hold `base`. */
  unsure: boolean
  /** A read failed: what is shown may be old news. */
  stale: boolean
  /** The vault holds something else than `base`, and it is not shown because of what is unsaved. */
  behind: boolean
  /** Counts what was heard of the file, so an older answer about it is known for one. */
  heard: number
  /**
   * The vault moved on from what the text was typed on: it refused a save and
   * put its text into `copy`, or it was read anew, and there is no copy yet.
   * Until that is settled nothing is saved to the file itself.
   */
  refused: { copy: Copy | null; message?: string } | null
  /** Copies whose text has been joined into the document, to be removed once that is saved. */
  joined: Copy[]
}

/** Every open document by its path, and every one with text the vault does not have. */
const docs = new Map<NotePath, Doc>()

interface DocumentsState {
  documents: ReadonlyMap<NotePath, TextDocument>
  /** A new set only when it changed: it is read by every tab. */
  dirty: ReadonlySet<NotePath>
}

const useDocuments = create<DocumentsState>(() => ({ documents: new Map(), dirty: new Set() }))

const isReadOnly = (doc: Doc): boolean => !doc.adapter?.writable || isDenied(doc.adapter, doc.path)

/** Show the documents as they are now. */
function publish(): void {
  const documents = new Map<NotePath, TextDocument>()
  const dirty = new Set<NotePath>()
  const before = useDocuments.getState()
  for (const doc of docs.values()) {
    if (doc.dirty) dirty.add(doc.path)
    const { path, status, text, saved, error, saving, outside } = doc
    const now: TextDocument = {
      path,
      status,
      text,
      saved,
      ...(error === undefined ? {} : { error }),
      dirty: doc.dirty,
      saving,
      outside,
      readOnly: isReadOnly(doc),
    }
    // One that did not change stays the same object, and its views are not drawn again.
    const old = before.documents.get(path)
    const same = old !== undefined && (Object.keys(now) as (keyof TextDocument)[]).every((key) => old[key] === now[key])
    documents.set(path, same && old.error === error ? old : now)
  }
  const sameDirty = dirty.size === before.dirty.size && [...dirty].every((path) => before.dirty.has(path))
  useDocuments.setState({ documents, dirty: sameDirty ? before.dirty : dirty })
}

/** The vault's rules are others now: what may not be changed is shown as that. */
export function documentRightsChanged(): void {
  publish()
}

/** The document at `path`; `loading` while nobody has opened it. */
export function useDocument(path: NotePath): TextDocument {
  const doc = useDocuments((state) => state.documents.get(path))
  const none = useMemo<TextDocument>(
    () => ({ path, status: 'loading', text: '', saved: '', dirty: false, saving: false, outside: 0, readOnly: true }),
    [path],
  )
  return doc ?? none
}

/** The same outside a component; undefined while nobody has it open. */
export function documentAt(path: NotePath): TextDocument | undefined {
  return useDocuments.getState().documents.get(path)
}

/** Hear of every change of an open document, outside a component. */
export const onDocuments = (heard: (now: DocumentsState, before: DocumentsState) => void): (() => void) => useDocuments.subscribe(heard)

/** The paths of the documents with unsaved text, for the marks on tabs and in the explorer. */
export function useDirtyDocuments(): ReadonlySet<NotePath> {
  return useDocuments((state) => state.dirty)
}

/* ------------------------------------------------------------------ *
 * Reading and writing, one thing at a time
 * ------------------------------------------------------------------ */

const plain = (file: string): string => file.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

function toFile(doc: Doc, text: string): string {
  return doc.mark + (doc.lineEnding === '\r\n' ? text.replace(/\n/g, '\r\n') : text)
}

/** Do `work` after everything asked for before it, and not while the file is being renamed or deleted here. */
function inTurn(doc: Doc, work: () => Promise<void>): Promise<void> {
  const { era } = doc
  const before = doc.queue
  doc.queue = (async () => {
    await before.catch(() => {})
    for (let settled = nameSettled(doc.path); settled; settled = nameSettled(doc.path)) await settled
    if (doc.era !== era) return
    doc.running = work()
    await doc.running
    if (doc.era === era) doc.running = null
  })()
  return doc.queue
}

/** Resolves once nothing of the document at `path` is on its way to the vault. */
export async function documentAtRest(path: NotePath): Promise<void> {
  await docs.get(path)?.running
}

/** What the vault holds, or null for no such file. Throws when it cannot say, or the file is too large. */
async function readFile(doc: Doc, adapter: VaultAdapter): Promise<string | null> {
  const tooLarge = (bytes: number): Error =>
    new Error(
      `"${plainName(doc.path)}" is too large to open here (${Math.ceil((bytes * 10) / MB) / 10} MB). The limit is ${LIMIT_MB} MB.`,
    )
  // The listing knows before anything is fetched.
  const listed = useAppStore.getState().attachments.find((file) => file.path === doc.path)?.size ?? 0
  if (listed > LIMIT_MB * MB) throw tooLarge(listed)
  let path: NotePath
  let file: string | null
  do {
    path = doc.path
    file = await adapter.read(path).catch((error: unknown) => {
      if (isNotFound(error)) return null
      throw error
    })
    // Renamed elsewhere meanwhile: that it is gone from the old name says nothing.
  } while (doc.path !== path)
  const bytes = file === null ? 0 : new Blob([file]).size
  if (bytes > LIMIT_MB * MB) throw tooLarge(bytes)
  return file
}

/** Show what the vault holds in place of what was shown. */
function takeTheirs(doc: Doc, file: string): void {
  doc.mark = file.startsWith('\uFEFF') ? '\uFEFF' : ''
  doc.lineEnding = file.includes('\r\n') ? '\r\n' : '\n'
  doc.text = plain(file)
  settled(doc, doc.text)
}

/** The vault holds `text`, and so does the document. */
function settled(doc: Doc, text: string): void {
  doc.status = 'ready'
  delete doc.error
  doc.base = text
  doc.saved = text
  doc.dirty = false
  doc.unsure = false
  doc.behind = false
  clearTimeout(doc.timer)
}

/** Take the text of both sides, if they can be joined. It is unsaved then, and made on theirs. */
function join(doc: Doc, theirs: string): boolean {
  const joined = doc.base === null ? null : (doc.merge?.(doc.base, doc.text, theirs) ?? null)
  if (joined === null) return false
  doc.text = joined
  doc.base = theirs
  doc.saved = theirs
  doc.dirty = true
  doc.unsure = false
  doc.behind = false
  doc.outside += 1
  return true
}

/**
 * Read the file, and show it or join it with what is unsaved.
 *
 * `apart`: the vault was read anew, and one that is only a folder on a disk
 * will not refuse the next save. Text that cannot be joined goes into a copy
 * then, as that of a note does.
 */
async function refresh(doc: Doc, apart: boolean): Promise<void> {
  const { adapter, era } = doc
  if (!adapter) return
  if (doc.refused) return save(doc)
  const { heard } = doc
  let file: string | null
  try {
    file = await readFile(doc, adapter)
  } catch (error) {
    if (doc.era !== era) return
    doc.stale = true
    if (doc.status !== 'ready') {
      doc.status = 'failed'
      doc.error = reasonOf(error, adapter, 'open')
    }
    publish()
    return
  }
  if (doc.era !== era) return
  doc.stale = false
  // Typed and taken back: nothing of this document would be lost.
  if (doc.text === doc.base && !doc.unsure) doc.dirty = false
  const { attachments, applyVaultChange, pushToast } = useAppStore.getState()
  if (file === null) {
    // This may be all this device ever hears of the delete: the change feed
    // was down for it, and the vault, having said here that the file is gone,
    // has nothing new to tell. Heard of since, the next read decides.
    if (doc.heard === heard && attachments.some((entry) => entry.path === doc.path)) {
      void applyVaultChange({ type: 'remove', path: doc.path })
    }
    if (!doc.dirty) {
      Object.assign(doc, { status: 'missing', text: '', saved: '', base: null, unsure: false })
      delete doc.error
    } else if (doc.base !== null) {
      doc.base = null
      pushToast(`"${plainName(doc.path)}" was deleted elsewhere. Your unsaved version is still here.`, 'info')
    }
    publish()
    return
  }
  const theirs = plain(file)
  if (!doc.dirty) {
    if (doc.status !== 'ready') takeTheirs(doc, file)
    else if (theirs !== doc.text) {
      takeTheirs(doc, file)
      doc.outside += 1
    }
  } else if (theirs === doc.text) settled(doc, theirs)
  else if (theirs !== doc.base) {
    if (join(doc, theirs)) {
      publish()
      return save(doc)
    }
    if (apart) {
      doc.refused = { copy: null }
      return save(doc)
    }
    doc.behind = true
    pushToast(`"${plainName(doc.path)}" also changed elsewhere. Your unsaved version is still here.`, 'info')
  }
  publish()
}

/** Write `text` to `copy`. Returns where it is: someone else may have been there first, and it has a name of its own then. */
async function writeCopy(doc: Doc, copy: NotePath, text: string, base: string | null): Promise<NotePath> {
  try {
    await sendSave(doc.adapter!, copy, toFile(doc, text), base === null ? null : toFile(doc, base))
    return copy
  } catch (error) {
    if (isConflict(error) && typeof error.conflictPath === 'string') return error.conflictPath
    throw error
  }
}

/**
 * Show the vault's version, once all of this one is in the copy: what was
 * typed since the save too. Throws when the copy cannot be written.
 */
async function showTheirs(doc: Doc, refused: NonNullable<Doc['refused']>, file: string): Promise<void> {
  const { era } = doc
  while (doc.text !== refused.copy?.text) {
    const { text } = doc
    const { attachments, applyVaultChange } = useAppStore.getState()
    const taken = (path: NotePath): boolean => attachments.some((entry) => entry.path === path)
    const wanted = refused.copy?.path ?? conflictCopyPath(doc.path, taken, doc.path.slice(doc.path.lastIndexOf('.')))
    const path = await writeCopy(doc, wanted, text, refused.copy?.text ?? null)
    if (doc.era !== era) return
    refused.copy = { path, text }
    void applyVaultChange({ type: 'upsert', path })
  }
  doc.refused = null
  takeTheirs(doc, file)
  doc.outside += 1
  const message =
    refused.message ??
    `"${plainName(doc.path)}" was changed elsewhere. Your version was kept as "${plainName(refused.copy.path)}".`
  useAppStore.getState().pushToast(message, 'info')
}

interface Conflict extends Error {
  conflictPath?: unknown
  kept?: unknown
}

function isConflict(error: unknown): error is Conflict {
  return error instanceof Error && error.name === 'RemoteConflict'
}

/** The text stays, unsaved. It is sent again at the next change and with "Save". */
function failed(doc: Doc, error: unknown): void {
  const name = doc.path.slice(doc.path.lastIndexOf('/') + 1)
  doc.saving = false
  publish()
  if (isDenied(doc.adapter, doc.path)) return
  useAppStore.getState().pushToast(`Could not save ${name}: ${reasonOf(error, doc.adapter!, 'save')}`, 'error')
}

async function save(doc: Doc): Promise<void> {
  clearTimeout(doc.timer)
  const { adapter, era } = doc
  if (!doc.dirty || !adapter || isReadOnly(doc)) return
  if (doc.refused) return settle(doc, doc.refused)
  const { path, text } = doc
  // Typed and taken back: there is nothing to send.
  if (text === doc.base && !doc.unsure) {
    const { behind } = doc
    settled(doc, text)
    publish()
    if (behind) await refresh(doc, false)
    return dropJoined(doc)
  }
  doc.saving = true
  publish()
  try {
    await sendSave(adapter, path, toFile(doc, text), doc.base === null ? null : toFile(doc, doc.base))
  } catch (error) {
    if (doc.era !== era) {
      // Nobody else says where the text has gone.
      if (isConflict(error)) useAppStore.getState().pushToast(error.message, 'info')
      return
    }
    if (!isConflict(error)) {
      doc.unsure = true
      failed(doc, error)
      return
    }
    const { conflictPath, kept, message } = error
    const copy =
      typeof conflictPath === 'string' && conflictPath !== ''
        ? { path: conflictPath, text: typeof kept === 'string' ? plain(kept) : text }
        : null
    doc.refused = { copy, message }
    return settle(doc, doc.refused)
  }
  if (doc.era !== era) return
  doc.saving = false
  doc.unsure = false
  // Renamed elsewhere while this was on its way. Whether the file went along
  // with this text in it, only the vault can say.
  if (doc.path !== path) {
    publish()
    // It may have been made anew under the old name, which nobody else says.
    void lookFor(adapter, path)
    return refresh(doc, false)
  }
  doc.base = text
  doc.saved = text
  doc.dirty = doc.text !== text
  publish()
  const { attachments, applyVaultChange } = useAppStore.getState()
  // Deleted elsewhere, and back with this save.
  if (!attachments.some((file) => file.path === path)) void applyVaultChange({ type: 'upsert', path })
  return dropJoined(doc)
}

/** Take away the copies whose text the document holds, now that it is saved. One changed meanwhile stays: it is somebody's work. */
async function dropJoined(doc: Doc): Promise<void> {
  const adapter = doc.adapter!
  for (const copy of doc.joined.splice(0)) {
    const { path, text } = copy
    try {
      await adapter.remove(path, toFile(doc, text))
    } catch (error) {
      if (error instanceof Error && error.name === 'RemoteDeleteConflict') continue
      if (!isNotFound(error)) {
        // Out of reach again: with the next save.
        doc.joined.push(copy)
        continue
      }
    }
    const { adapter: open, applyVaultChange } = useAppStore.getState()
    if (open === adapter) await applyVaultChange({ type: 'remove', path })
  }
}

/** Join the two versions, or keep this one as a copy and show theirs. */
async function settle(doc: Doc, refused: NonNullable<Doc['refused']>): Promise<void> {
  const { adapter, era } = doc
  try {
    const file = await readFile(doc, adapter!)
    if (doc.era !== era) return
    const theirs = file === null ? null : plain(file)
    if (theirs === null) doc.base = null
    else if (theirs === doc.text) settled(doc, theirs)
    else if (!join(doc, theirs)) {
      await showTheirs(doc, refused, file!)
      if (doc.era !== era) return
      doc.saving = false
      publish()
      return
    }
  } catch (error) {
    if (doc.era === era) failed(doc, error)
    return
  }
  // The document holds everything the copy does, so the copy can go: once
  // that is saved, not before.
  doc.refused = null
  doc.saving = false
  if (refused.copy) doc.joined.push(refused.copy)
  publish()
  return doc.dirty ? save(doc) : dropJoined(doc)
}

/* ------------------------------------------------------------------ *
 * What a view does
 * ------------------------------------------------------------------ */

/** Nobody has it open and nothing in it is unsaved: forget it. */
function dropIfDone(doc: Doc): void {
  if (doc.holders.size > 0 || doc.dirty || docs.get(doc.path) !== doc) return
  docs.delete(doc.path)
  publish()
}

/** Start reading the file, for a document that is new to its vault. */
function start(doc: Doc): void {
  doc.adapter = useAppStore.getState().adapter
  if (doc.adapter) void inTurn(doc, () => refresh(doc, false))
}

/** Reads the file; the returned function gives it up. The last one to leave saves. */
export function openDocument(path: NotePath, merge?: MergeTexts): () => void {
  let doc = docs.get(path)
  if (!doc) {
    doc = {
      path,
      status: 'loading',
      text: '',
      saved: '',
      dirty: false,
      saving: false,
      outside: 0,
      readOnly: true,
      adapter: null,
      base: null,
      mark: '',
      lineEnding: '\n',
      holders: new Set(),
      queue: Promise.resolve(),
      running: null,
      era: 0,
      unsure: false,
      stale: false,
      behind: false,
      heard: 0,
      refused: null,
      joined: [],
    }
    docs.set(path, doc)
    start(doc)
  }
  if (merge) doc.merge = merge
  const holder = Symbol(path)
  doc.holders.add(holder)
  publish()
  return () => {
    // By the holder, not by the path: the document may have been renamed, and
    // its holders go along.
    const held = [...docs.values()].find((candidate) => candidate.holders.delete(holder))
    if (!held || held.holders.size > 0) return
    // Not at once: a tab that follows a rename lets go and takes hold again in
    // one step, and a document read anew would lose its place on the screen.
    void Promise.resolve().then(async () => {
      if (held.holders.size > 0) return
      if (held.dirty) await inTurn(held, () => save(held))
      // Not saved: it stays, unsaved, and is counted by `unsavedDocuments`.
      dropIfDone(held)
    })
  }
}

/** Give up what is unsaved in a document, and show what the vault has. */
export async function dropUnsavedDocument(path: NotePath): Promise<void> {
  const doc = docs.get(path)
  if (!doc) return
  doc.dirty = false
  doc.unsure = false
  doc.refused = null
  // Until it is read; and should the vault be away, this is what it last had.
  if (doc.base !== null) {
    doc.text = doc.base
    doc.saved = doc.base
  }
  doc.outside += 1
  publish()
  await inTurn(doc, () => refresh(doc, false))
}

/** `typed`: it was typed while it still could be, and is kept, unsaved, though the right has gone since. */
export function setDocumentText(path: NotePath, text: string, { typed = false } = {}): void {
  const doc = docs.get(path)
  // What could never be saved is not taken: the view shows that it was not.
  if (!doc || doc.status !== 'ready' || doc.text === text || (!typed && isReadOnly(doc))) return
  doc.text = text
  doc.dirty = true
  publish()
  clearTimeout(doc.timer)
  doc.timer = setTimeout(
    () => void inTurn(doc, () => save(doc)),
    Math.max(AUTOSAVE_MS_MIN, useAppStore.getState().settings.autosaveDelay),
  )
}

/** Save now. Resolves when the vault has answered; what went wrong has been said, and stays unsaved. */
export async function saveDocument(path: NotePath): Promise<void> {
  const doc = docs.get(path)
  if (!doc) return
  await inTurn(doc, () => save(doc))
  dropIfDone(doc)
}

export async function saveAllDocuments(): Promise<void> {
  await Promise.all([...docs.values()].filter((doc) => doc.dirty).map((doc) => saveDocument(doc.path)))
}

/* ------------------------------------------------------------------ *
 * What the store tells
 * ------------------------------------------------------------------ */

export function unsavedDocuments(): UnsavedText[] {
  return [...docs.values()].filter((doc) => doc.dirty).map((doc) => ({ path: doc.path, text: toFile(doc, doc.text) }))
}

/** The vault changed outside this device, or can be reached again. */
export async function documentChanged(change: VaultChange): Promise<void> {
  if (change.type === 'reachable') {
    await Promise.all([...docs.values()].filter((doc) => doc.stale).map((doc) => inTurn(doc, () => refresh(doc, false))))
    return
  }
  // A removed file is looked for as well: whether it is gone now, only the vault can say.
  const doc = change.path === undefined ? undefined : docs.get(change.path)
  if (doc && (change.type === 'upsert' || change.type === 'remove')) {
    doc.heard += 1
    await inTurn(doc, () => refresh(doc, false))
    dropIfDone(doc)
  }
}

/** The file has another name, here or on another device: the document goes along, with what is unsaved in it. */
export function documentRenamed(from: NotePath, to: NotePath): void {
  const doc = docs.get(from)
  if (!doc || from === to) return
  docs.delete(from)
  const taken = docs.get(to)
  if (taken) {
    // It had the name for a file the vault no longer has, or never had. Text
    // the vault has not seen goes into a file of its own.
    for (const holder of taken.holders) doc.holders.add(holder)
    taken.holders.clear()
    cutLoose(taken)
    if (taken.dirty && taken.text !== doc.text) {
      const copy = conflictCopyPath(
        to,
        (path) => docs.has(path) || useAppStore.getState().attachments.some((file) => file.path === path),
        to.slice(to.lastIndexOf('.')),
      )
      useAppStore
        .getState()
        .pushToast(`Another file is now called "${plainName(to)}". Your version was kept as "${plainName(copy)}".`, 'info')
      Object.assign(taken, { path: copy, base: null, refused: null })
      docs.set(copy, taken)
      void saveDocument(copy)
    }
  }
  doc.path = to
  docs.set(to, doc)
  publish()
  // Read under the new name: it may hold something this device has not heard of.
  void inTurn(doc, () => refresh(doc, false)).then(() => (doc.dirty ? saveDocument(doc.path) : undefined))
}

/** The file was deleted here, and what was unsaved in it with it. */
export function documentDeleted(path: NotePath): void {
  const doc = docs.get(path)
  if (!doc) return
  clearTimeout(doc.timer)
  Object.assign(doc, { status: 'missing', text: '', saved: '', base: null, dirty: false, unsure: false, refused: null, joined: [] })
  publish()
  dropIfDone(doc)
}

/** What a save of the document at `path` would be made on, as the file has it. For deleting exactly that. */
export function documentBase(path: NotePath): string | null | undefined {
  const doc = docs.get(path)
  if (!doc || doc.status !== 'ready') return undefined
  return doc.base === null ? null : toFile(doc, doc.base)
}

/** What was on its way to the vault before says nothing about the document any more. */
function cutLoose(doc: Doc): void {
  doc.era += 1
  doc.queue = Promise.resolve()
  doc.running = null
  if (doc.saving) doc.unsure = true
  doc.saving = false
  clearTimeout(doc.timer)
}

/**
 * Another vault takes the place of `adapter`. Every document of it is let go,
 * and what `adapter` was not given is returned, for the reader to keep. One a
 * tab still shows is read from the new vault by `documentsFollow`.
 */
export function leaveVault(adapter: VaultAdapter): UnsavedText[] {
  const unsaved = unsavedDocuments().filter(({ path }) => docs.get(path)!.adapter === adapter)
  for (const doc of [...docs.values()]) {
    if (doc.adapter !== adapter) continue
    cutLoose(doc)
    Object.assign(doc, {
      ...{ status: 'loading', text: '', saved: '', dirty: false, adapter: null, base: null, mark: '', lineEnding: '\n' },
      ...{ unsure: false, stale: false, behind: false, refused: null, joined: [] },
    })
    delete doc.error
    if (doc.holders.size === 0) docs.delete(doc.path)
  }
  publish()
  return unsaved
}

/**
 * The vault in the store was read anew: the same one again (Reload), the same
 * one at another address, or the next one after `leaveVault`. Every document
 * is read from it, and what is unsaved is saved to it.
 */
export function documentsFollow(adapter: VaultAdapter): void {
  for (const doc of docs.values()) {
    if (doc.adapter !== adapter) {
      cutLoose(doc)
      doc.adapter = adapter
    }
    void inTurn(doc, () => refresh(doc, true)).then(() => (doc.dirty ? saveDocument(doc.path) : undefined))
  }
  publish()
}
