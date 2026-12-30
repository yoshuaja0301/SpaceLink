/**
 * SpaceLink — central application store.
 *
 * This module owns all mutable app state. Core modules (markdown, graph,
 * search, vault) are pure and are called from here; UI components read state
 * through `useAppStore` selectors and never talk to an adapter directly.
 */
import { create } from 'zustand'

import type {
  AppDialog,
  BacklinkGroup,
  ChangeEntry,
  ChangeMarks,
  FileChange,
  Note,
  NotePath,
  Pane,
  SidebarPanel,
  Settings,
  Tab,
  TabKind,
  ThemeName,
  Toast,
  VaultAdapter,
  VaultChange,
  VaultFile,
  VaultIndex,
  ViewMode,
} from '../types'
import { parseNote } from '../core/markdown/parse'
import { follow, lastName, namesFor } from '../core/graph/follow'
import type { Follow, Followed } from '../core/graph/follow'
import { endsOf, followAll, knownBefore } from '../core/graph/moves'
import type { Move } from '../core/graph/moves'
import { buildIndex, cleanTarget, emptyIndex, getBacklinks, leadOf, resolveLinkTarget } from '../core/graph/index'
import { pathIn, wholePaths } from '../core/graph/paths'
import { paneToGoTo, withNewPane, withTabSplitOff, withoutPane } from '../core/panes'
import type { PaneSide } from '../core/panes'
import { attachmentFolder, newNoteFolder } from '../core/places'
import { KINDS } from '../core/tabKinds'
import { isDenied, whyNot, whyNotMake } from '../core/vault/access'
import { extensionOf, mimeTypeOf, toVaultFile } from '../core/vault/paths'
import { downloadFile } from '../core/download'
import { memoryFolder, moveInTask, newTask, renameInTask, taskPath } from '../core/tasks'
import type { NewTask, Resolve } from '../core/tasks'
import { adoptSharedLists, loadVaultList, namesOf, saveVaultList } from '../core/vaultLists'
import type { VaultNames } from '../core/vaultLists'
import { fillTemplate } from '../core/templates'
import { reconnectFailure } from '../core/vault/remoteConnection'
import {
  asOneChange,
  changesAnswered,
  changesUnderway,
  connectionOf,
  letGo,
  nextAnswer,
  RemoteRefused,
  serverSays,
  signedOutHere,
  watchAccess,
} from '../core/vault/remoteVault'
import {
  attachmentName,
  DEFAULT_ATTACHMENT_FOLDER,
  embedTextFor,
  uniqueAttachmentPath,
} from '../core/vault/attachments'
import {
  documentAt,
  documentAtRest,
  documentBase,
  documentChanged,
  documentDeleted,
  documentRenamed,
  documentRightsChanged,
  documentsFollow,
  leaveVault,
  openDocument,
  saveAllDocuments,
  unsavedDocuments,
} from './documents'
import type { MergeTexts } from './documents'

export const AUTOSAVE_MS_MIN = 200

/** How many names an attachment tries when each turns out taken on another device. */
const ATTACH_ATTEMPTS = 20

/** How many notes a local backend reads and parses between yields. */
const LOAD_BATCH = 250

/**
 * Hand the main thread back long enough for the browser to paint and handle
 * input, then continue.
 *
 * `setTimeout(0)` is what actually lets a frame through — a resolved promise or
 * `queueMicrotask` runs before rendering, so a loop built on those blocks the
 * page just as thoroughly as one with no yield at all. `MessageChannel` would
 * be a hair faster to resume but has the same problem.
 */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  fontSize: 16,
  editorFont: '',
  showLineNumbers: false,
  liveSyntaxHiding: true,
  spellcheck: false,
  readableLineLength: true,
  newNoteFolder: '',
  newNotePlace: 'folder',
  attachmentFolder: DEFAULT_ATTACHMENT_FOLDER,
  attachmentPlace: 'folder',
  dailyNoteFolder: 'Daily',
  dailyNoteFormat: 'YYYY-MM-DD',
  autosaveDelay: 800,
  graphShowUnresolved: true,
  graphShowTags: false,
  graphShowCanvases: false,
  graphLinkDistance: 70,
  graphChargeStrength: -180,
  taskReminders: true,
  taskNotifications: false,
  weeklyReview: false,
  templateFolder: 'Templates',
  templateDateFormat: 'YYYY-MM-DD',
  templateTimeFormat: 'HH:mm',
  defaultTemplate: '',
  dailyNoteTemplate: '',
  uniqueNoteTemplate: '',
  composerTemplate: '',
  uniqueNoteFolder: '',
  uniqueNoteFormat: 'YYYYMMDDHHmm',
  composerLeaves: 'link',
  bookmarksNote: 'Bookmarks.md',
  hoverPreview: 'always',
  recordButton: false,
  defaultView: 'last',
  strictLineBreaks: true,
  pasteAsMarkdown: false,
  vimKeys: false,
}

const SETTINGS_KEY = 'spacelink.settings'
/** Which kind of vault was last opened, so a reload comes back to the same one. */
export const LAST_VAULT_KEY = 'spacelink.vault'

/**
 * Read a persisted value, keeping the fallback's shape.
 *
 * Arrays are restored as arrays: spreading one into an object literal yields
 * `{"0": "A.md"}`, and every consumer of the value then throws on `.includes`
 * or `new Set(…)`. A persisted value whose shape does not match the fallback
 * (an object where an array is expected, or the reverse) is discarded rather
 * than merged, so a legacy or hand-edited entry cannot brick the app.
 */
function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(fallback)) return (Array.isArray(parsed) ? parsed : fallback) as T
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback
    return { ...fallback, ...parsed } as T
  } catch {
    return fallback
  }
}

function saveJSON(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    /* private mode / quota — settings simply do not persist */
    return false
  }
}

/** The settings changed in this window that could not be stored. */
let unstored: Partial<Settings> = {}

let tabSeq = 0
export const newId = (prefix: string): string => `${prefix}-${(tabSeq += 1).toString(36)}`

/**
 * Build a note from a file's text.
 *
 * The text is normalised to `\n` and the original separator is remembered, so
 * a CRLF vault survives being edited: without this, opening a note written on
 * Windows and typing one character rewrites every line in the file.
 *
 * `lineEnding` is passed explicitly when the text has already been normalised —
 * an edit coming back from the editor, for one — because detection on LF text
 * would forget what the file actually uses.
 */
export function makeNote(path: NotePath, text: string, mtime: number, lineEnding?: Note['lineEnding']): Note {
  const name = basename(path)
  const ending = lineEnding ?? (text.includes('\r\n') ? '\r\n' : '\n')
  const content = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text
  return { path, name, content, lineEnding: ending, mtime, parsed: parseNote(content, name) }
}

/** The note's text as it should land on disk. */
export function toFileText(note: Note): string {
  return note.lineEnding === '\r\n' ? note.content.replace(/\n/g, '\r\n') : note.content
}

export function basename(path: NotePath): string {
  const file = path.slice(path.lastIndexOf('/') + 1)
  return file.toLowerCase().endsWith('.md') ? file.slice(0, -3) : file
}

export function dirname(path: NotePath): string {
  const i = path.lastIndexOf('/')
  return i === -1 ? '' : path.slice(0, i)
}

export function joinPath(dir: string, file: string): NotePath {
  return dir ? `${dir.replace(/\/+$/, '')}/${file}` : file
}

/** The file the tab in front shows; null for a view of the vault or a folder. */
function fileInFront({ panes, activePaneId }: AppState): NotePath | null {
  const pane = panes.find((one) => one.id === activePaneId) ?? panes[0]
  const tab = pane?.tabs.find((one) => one.id === pane.activeTabId)
  return tab === undefined || tab.kind === 'table' ? null : tab.path
}

/** Where a new note goes now. Whoever offers to make one asks the rules about this folder. */
export const folderOfNewNotes = (state: AppState): string => newNoteFolder(state.settings, fileInFront(state))

/** Where a file that is put into `note` goes: the file in front when it is left out, null for none. */
export const folderOfAttachments = (state: AppState, note: NotePath | null = fileInFront(state)): string =>
  attachmentFolder(state.settings, note)

/** Turn arbitrary user text into a filesystem-safe note filename (without `.md`). */
export function sanitizeFileName(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|#^[\]]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'Untitled'
  )
}

/** Files of the vault that `mimeTypeOf` has no type for. */
const VAULT_FILE_EXTENSIONS = new Set(['base', 'canvas'])

/** Extensions that end the names of notes too: `[[Later.md]]` is one, and so is a note on Node.js. */
const NOTE_NAME_EXTENSIONS = new Set(['md', 'js'])

const isNotePath = (path: string): boolean => path.toLowerCase().endsWith('.md')
export const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** A name to read, as the tab of the file says it: a base or a canvas goes without its extension, as a note does. */
export function plainName(path: NotePath): string {
  const name = basename(path)
  return VAULT_FILE_EXTENSIONS.has(extensionOf(name)) ? name.slice(0, name.lastIndexOf('.')) : name
}

export { resolveFileTarget } from '../core/graph/paths'

/**
 * The name of the file a link means that leads to nothing, or null when it is
 * the name of a note to be made. A dot alone says nothing (`v1.2 plan`): the
 * extension has to be one the app knows.
 */
function missingFile(target: string): string | null {
  const name = fileName(cleanTarget(target))
  const extension = extensionOf(name)
  if (NOTE_NAME_EXTENSIONS.has(extension)) return null
  return VAULT_FILE_EXTENSIONS.has(extension) || mimeTypeOf(name) !== 'application/octet-stream' ? name : null
}

/** The part of a file a link asks for: `page=3` of `Report.pdf#page=3`, the view of `Books.base#Read`. */
function subpathOf(target: string, path: NotePath): string | undefined {
  const [written = ''] = target.split('|')
  // The `#` of `C# notes.pdf` starts nothing.
  const from = written.toLowerCase().indexOf(fileName(path).toLowerCase())
  const hash = from === -1 ? -1 : written.indexOf('#', from + fileName(path).length)
  return hash === -1 ? undefined : written.slice(hash + 1).trim() || undefined
}

/** The kind of tab a file that is not a note opens in. */
function fileTabKind(path: NotePath): 'base' | 'canvas' | 'file' {
  const extension = extensionOf(path)
  return extension === 'base' || extension === 'canvas' ? extension : 'file'
}

/** Tabs that show one file; those of a folder or of the whole vault stay when a file goes. */
const showsFile = (tab: Tab, path: NotePath): boolean => tab.kind !== 'table' && tab.path === path

/** `tab` moved to another file or view: all that is about the old one goes. */
function retarget({ id, pinned }: Tab, kind: TabKind, path: NotePath | null, mode: ViewMode, subpath?: string): Tab {
  return { id, kind, path, ...(subpath === undefined ? {} : { subpath }), mode, pinned }
}

/**
 * Where a link that leads to nothing makes its note, so that the next click
 * finds it: the heading, the `.md` and the folders of `[a](../Plans/Later.md#x)`
 * are not part of its name. A bare name goes next to the note it was written in,
 * and a path starts where `resolveLinkTarget` starts it. A folder that is there
 * keeps its spelling. Null when the path leaves the vault: there no note is made.
 */
function placeOfLink(target: string, fromPath: NotePath, state: AppState): { folder: string; name: string } | null {
  const path = pathIn(target)
  const whole = wholePaths(path, fromPath)?.[0]
  if (whole === undefined) return null
  const written = whole.split('/')
  const name = sanitizeFileName(written.pop()!.replace(/\.md$/i, ''))
  if (!path.includes('/')) return { folder: dirname(fromPath) || newNoteFolder(state.settings, fromPath), name }
  const wanted = written.join('/').toLowerCase()
  const there = [...state.notes.keys()].find((path) => dirname(path).toLowerCase() === wanted)
  return { folder: there === undefined ? written.map(sanitizeFileName).join('/') : dirname(there), name }
}

/**
 * The text a new note called `title` starts with: that of the note at
 * `template`, filled in, or its name as a heading when no template is set. One
 * that is not there is said, and the note is made without it. `extra`: values
 * of other `{{names}}`.
 */
export function textOfNewNote(template: string, title: string, extra?: Record<string, string>): string {
  const { notes, settings, pushToast } = useAppStore.getState()
  const plain = `# ${title}\n\n`
  const wanted = template.trim()
  if (wanted === '') return plain
  const path = isNotePath(wanted) ? wanted : `${wanted}.md`
  const text = notes.get(path)?.content
  if (text === undefined) {
    pushToast(`The template "${path}" is not in this vault.`, 'error')
    return plain
  }
  const { templateDateFormat: dateFormat, templateTimeFormat: timeFormat } = settings
  return fillTemplate(text, { title, now: new Date(), dateFormat, timeFormat, ...(extra && { extra }) })
}

type MovedListener = (from: NotePath, to: NotePath, joined: boolean) => void
const movedListeners = new Set<MovedListener>()

/**
 * Hear of every file, note or not, that this device has given another name, once
 * the vault has done it. Not of one it refused, nor of another device's: that
 * one sees to what has to follow. A folder is moved a file at a time. `joined`:
 * there was a note at `to` already, and this one's text was put into it.
 */
export function whenMoved(listener: MovedListener): () => void {
  movedListeners.add(listener)
  return () => void movedListeners.delete(listener)
}

/** Tell them. Also of a note that was joined to another and is gone: its text is in `to` now. */
export function sayMoved(from: NotePath, to: NotePath, vaultEpoch: number, joined = false): void {
  // What would follow is in the vault that was open then.
  if (useAppStore.getState().vaultEpoch !== vaultEpoch) return
  for (const listener of [...movedListeners]) {
    try {
      listener(from, to, joined)
    } catch (error) {
      console.error(error)
    }
  }
}

export function formatDate(pattern: string, date: Date): string {
  const pad = (n: number, len = 2): string => String(n).padStart(len, '0')
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  return pattern
    .replace(/YYYY/g, String(date.getFullYear()))
    .replace(/MMMM/g, months[date.getMonth()]!)
    .replace(/MMM/g, months[date.getMonth()]!.slice(0, 3))
    .replace(/MM/g, pad(date.getMonth() + 1))
    // `dddd` and `ddd` are what other apps call them.
    .replace(/DDDD|dddd/g, days[date.getDay()]!)
    .replace(/DDD|ddd/g, days[date.getDay()]!.slice(0, 3))
    .replace(/DD/g, pad(date.getDate()))
    .replace(/HH/g, pad(date.getHours()))
    .replace(/mm/g, pad(date.getMinutes()))
    .replace(/ss/g, pad(date.getSeconds()))
}

export interface OpenOptions {
  /** Open in a new tab instead of replacing the active one. */
  newTab?: boolean
  /** Target pane; defaults to the active pane. */
  paneId?: string
  mode?: ViewMode
  /** Scroll the view to this heading slug after opening. */
  heading?: string
}

/** What `openFile` and `openLink` take besides: the view of a base, or the part of a file (`page=3`). */
export interface OpenFileOptions extends OpenOptions {
  subpath?: string
}

/** The views `openView` opens. The kinds that show one file are opened with `openFile`. */
export type ViewKind = Exclude<TabKind, 'note' | 'table'>

/**
 * A change to a note's text (with `\n`). `null`: there is nothing to change;
 * `refused`: the sentence to show, and nothing is changed. It may be asked
 * more than once, each time for the text as it is by then, so it has to look
 * for what it changes rather than trust a position it was given before.
 */
export type TextEdit = (text: string) => string | null | { refused: string }

/** What `boardOf` and the other rules for tasks ask about a link, answered from `index`. */
export const linkResolver =
  (index: VaultIndex): Resolve =>
  (target, from) =>
    resolveLinkTarget(target, from, index)

/**
 * What the person at this device is called in a task: who made it, who is at
 * it, who answered. The address of an account is cut at the `@`, as notes are
 * shared; without an account or a key of their own they are `User`.
 */
export function personName(adapter: VaultAdapter | null): string {
  const { you } = serverSays(adapter)
  if (you?.via !== 'account' && you?.via !== 'key') return 'User'
  return you.name.split('@', 1)[0]!.trim() || 'User'
}

/** What the Changes tab is asked to show (`openChanges`). */
export interface ChangesFocus {
  /** One change, opened. */
  entry?: ChangeEntry
  /** Take that change back, as its button would: what has to be asked first is asked there. */
  undo?: boolean
  /** Only what happened to this file. */
  path?: NotePath
  filter?: 'deleted'
  /** What waits for a decision, and not what was done. */
  waiting?: boolean
  /** The suggestion with this id, opened. */
  proposal?: string
  /** Which time this is, so that the same can be asked for again. */
  seq: number
}

export interface AppState {
  /* vault ------------------------------------------------------------ */
  adapter: VaultAdapter | null
  vaultName: string
  /**
   * How many times another vault has taken the place of the one that was open.
   * Not raised by a reload, nor by the same vault reached another way. What the
   * page knows about a note by its path alone — what can be undone in it, where
   * the caret was — is over when this changes: the note of that name is another.
   */
  vaultEpoch: number
  /**
   * Goes up when `adapter.accessOf` says something else than before. What shows
   * who may change what asks again then (`whyNot` in `core/vault/access.ts`).
   */
  accessEpoch: number
  /**
   * The names the open vault's own lists are kept under (`core/vaultLists.ts`);
   * empty while no vault has been opened. A new array says that whoever shows
   * one of them must load it again.
   */
  listsOf: VaultNames
  notes: Map<NotePath, Note>
  attachments: VaultFile[]
  index: VaultIndex
  loading: boolean
  /** How far through opening a vault we are, for the splash. Null when idle. */
  loadingProgress: { done: number; total: number } | null
  error: string | null
  dirty: Set<NotePath>
  saving: Set<NotePath>

  /* workspace -------------------------------------------------------- */
  panes: Pane[]
  activePaneId: string
  sidebarPanel: SidebarPanel
  sidebarWidth: number
  rightSidebarOpen: boolean
  rightSidebarWidth: number

  /* ui --------------------------------------------------------------- */
  settings: Settings
  palette: null | 'commands' | 'quickswitch' | 'headings'
  /** The question currently on screen, if any. Rendered by `DialogHost`. */
  dialog: AppDialog | null
  toasts: Toast[]
  starred: NotePath[]
  recent: NotePath[]
  searchQuery: string
  /** Note the user is hovering in the graph / file tree, highlighted elsewhere. */
  hoveredPath: NotePath | null
  /** Bumped whenever the editor should force-refresh from state. */
  revision: number
  /**
   * The last rename, numbered. A rename rewrites the open tab's path in
   * place; the pane history and the narrow layout must tell that from a
   * navigation, and only the store knows which it was.
   */
  renamed: { from: NotePath; to: NotePath; seq: number } | null
  /**
   * The last time the reader's tabs were moved off a note onto a copy of their
   * own text (a conflict), numbered. The editor carries on in the same
   * document, caret and undo history included, rather than starting afresh.
   */
  retargeted: { from: NotePath; to: NotePath; seq: number } | null
  /** What the Changes tab was last asked to show. */
  changesFocus: ChangesFocus | null
  /** How many changes AIs have suggested that this reader may decide on (`ui/waiting.ts`). */
  waitingCount: number

  /* actions: vault --------------------------------------------------- */
  /**
   * Load a vault and make it the current one.
   *
   * `remember: false` loads it without recording it as the user's choice —
   * used for the automatic fallback at boot, so a vault that could not be
   * reopened this time is still the one reopened next time.
   *
   * Resolves to why it could not be opened, or null. The failure itself rather
   * than its text (`error`): a refused sign-in asks for other advice than a
   * server that is away.
   */
  openVault: (adapter: VaultAdapter, options?: { remember?: boolean }) => Promise<Error | null>
  reloadVault: () => Promise<void>
  /**
   * Apply a change that happened outside this device — another device saving
   * through the sync server, or an editor writing to the folder.
   */
  applyVaultChange: (change: VaultChange) => Promise<void>
  /**
   * `typed`: the reader typed it. That is kept also in a note they may not
   * change any more, unsaved; any other change of such a note is not made.
   */
  setNoteContent: (path: NotePath, content: string, options?: { typed?: boolean }) => void
  /**
   * `setNoteContent` for many notes with one rebuild of the index: a rename of
   * a property, or of a file that notes link to. With `again` the caller looks
   * at each note once it is saved and makes the change anew where another device
   * was first: no copy is kept then of a text that nobody typed.
   */
  editNotes: (edits: ReadonlyMap<NotePath, string>, again?: boolean) => void
  saveNote: (path: NotePath) => Promise<void>
  /** Notes and documents (`documents.ts`). */
  saveAll: () => Promise<void>
  /**
   * One small change that is not typing: a ticked task, a property set from a
   * board. Made on the text the vault holds at that moment, and never at the
   * cost of a conflict copy. A note with unsaved text is changed on the screen
   * and saved, so that what was typed goes along. What went wrong has been
   * said by the time it answers, except for `missing`.
   */
  changeNote: (path: NotePath, edit: TextEdit) => Promise<'saved' | 'unchanged' | 'refused' | 'missing' | 'failed'>
  /**
   * Write or delete one file for the history, on the version it was worked out
   * from and on no other: `'changed'`, and nothing is done, when the vault holds
   * another by now or something is typed in it that is not saved. What is typed
   * while it is on its way is made anew in the new text by `retype`; where that
   * cannot tell, it becomes a conflict copy. Throws why it could not be made.
   */
  putBack: (change: Exclude<FileChange, { kind: 'rename' }>, marks: ChangeMarks, retype: MergeTexts) => Promise<'saved' | 'changed'>
  /**
   * Make a note; returns the name it got. Null when another vault was opened
   * before it could be made: it is then made in neither, and the caller, which
   * may not open it, says so. A text that was not `typed` is not kept as
   * unsaved where the server alone knows that no note may be made: that is said
   * here, and the answer is null.
   */
  createNote: (path: NotePath, content?: string, options?: { typed?: boolean }) => Promise<NotePath | null>
  /** Make a note and open it. Null when another vault was opened meanwhile, which the reader has been told. */
  createNoteFromTitle: (title: string, folder?: string) => Promise<NotePath | null>
  /**
   * With `base`, the note is deleted only while it is that text, here and in the
   * vault, and the caller says what came of it: `changed` when it is another by
   * now. Without it the reader is told here.
   */
  deleteNote: (path: NotePath, base?: string) => Promise<'deleted' | 'changed' | 'failed'>
  /** Write attachment bytes into the vault; returns how many landed. */
  restoreAttachments: (entries: readonly [NotePath, Blob][]) => Promise<number>
  /**
   * Put a pasted or dropped file in the vault; returns what to type in the
   * note. `note` is the one it is put into, which may decide its folder: the
   * file in front when it is left out, and null for none.
   */
  attachFile: (file: File, note?: NotePath | null) => Promise<{ path: NotePath; embed: string } | null>
  /**
   * `marks` tells a vault with a history what the rename was for. Whether it was
   * renamed. With `base` only that version is, and what the vault says against
   * it is thrown, for the caller to look at what is there instead.
   */
  renameNote: (from: NotePath, to: NotePath, marks?: ChangeMarks, base?: { hash: string }) => Promise<boolean>
  /** Rename or move a file that is not a note, and the links to it. Whether it was; `base` as for a note. */
  renameFile: (from: NotePath, to: NotePath, marks?: ChangeMarks, base?: { hash: string }) => Promise<boolean>
  /**
   * Work in which many files get another name, as those of a folder do. The links
   * are worked out once, when all of them are there: what still leads right then
   * stays as it is.
   *
   * Begun within another, it is over with its own `work`, and the links follow with
   * those of the other, which waits for it. `followed` waits for the links to all
   * that `work` renamed.
   */
  moveTogether: (work: () => Promise<void>, own?: OwnLinks) => Promise<{ followed: Promise<unknown> }>
  /**
   * Delete a file that is not a note, with what is unsaved in it. `base` is the
   * text the reader was throwing away; an open document's is known. Whether it
   * is gone.
   */
  deleteFile: (path: NotePath, base?: string) => Promise<boolean>
  /** Make a text file under the first free name; returns that, or null when it could not be made, which has been said. */
  createTextFile: (path: NotePath, text: string) => Promise<NotePath | null>
  /**
   * Make a task in the folder for them, under the first free name. It is on the
   * board when this answers. Null when it was not made, which has been said:
   * what was typed is then still to be kept.
   */
  createTask: (task: Omit<NewTask, 'by' | 'now'>) => Promise<NotePath | null>
  openDailyNote: () => Promise<void>

  /* actions: navigation ---------------------------------------------- */
  openPath: (path: NotePath, options?: OpenOptions) => void
  /** Open any file in the tab for its kind; one already open in the pane is used again. */
  openFile: (path: NotePath, options?: OpenFileOptions) => void
  /**
   * Follow a link. One that leads to no note opens the file it names; one that
   * leads to nothing makes the note, unless it names a file.
   */
  openLink: (target: string, fromPath: NotePath, options?: OpenFileOptions) => Promise<void>
  /** Show a view of the whole vault. The kinds that need a file (`base`, `canvas`, `file`) do nothing here. */
  openView: (kind: ViewKind, options?: OpenOptions) => void
  /** Open the Changes tab, at one change or with only some of them. */
  openChanges: (focus?: Omit<ChangesFocus, 'seq'>) => void
  /** Open `folder` as a table of its notes. One tab per folder, reused. */
  openTable: (folder: string, options?: OpenOptions) => void
  closeTab: (paneId: string, tabId: string) => void
  closeOtherTabs: (paneId: string, tabId: string) => void
  setActiveTab: (paneId: string, tabId: string) => void
  moveTab: (fromPaneId: string, tabId: string, toPaneId: string, toIndex: number) => void
  /** Move a tab into a pane of its own, to the right of or below pane `at`. Nothing where there is no room (`whyNotSplit`). */
  splitTab: (fromPaneId: string, tabId: string, at: string, side: PaneSide) => void
  togglePinTab: (paneId: string, tabId: string) => void
  /** A new pane beside or below the active one, with a copy of its tab. Nothing where there is no room. */
  splitPane: (side?: PaneSide) => void
  closePane: (paneId: string) => void
  setActivePane: (paneId: string) => void
  setViewMode: (mode: ViewMode) => void
  cycleViewMode: () => void

  /* actions: ui ------------------------------------------------------- */
  setSidebarPanel: (panel: SidebarPanel) => void
  setSidebarWidth: (px: number) => void
  toggleRightSidebar: (open?: boolean) => void
  setRightSidebarWidth: (px: number) => void
  updateSettings: (patch: Partial<Settings>) => void
  setTheme: (theme: ThemeName) => void
  setPalette: (palette: AppState['palette']) => void
  /** Ask for a line of text. Resolves with the answer, or null when dismissed. */
  askText: (title: string, initial: string, options?: Pick<AppDialog, 'message' | 'confirmLabel' | 'inputLabel' | 'whyNot'>) => Promise<string | null>
  /** Ask for a yes/no. Resolves false when dismissed. */
  askConfirm: (title: string, options?: { message?: string; confirmLabel?: string; danger?: boolean }) => Promise<boolean>
  /** Answer the open dialog and close it. */
  resolveDialog: (answer: string | boolean | null) => void
  setSearchQuery: (query: string) => void
  setHoveredPath: (path: NotePath | null) => void
  toggleStar: (path: NotePath) => void
  pushToast: (message: string, kind?: Toast['kind']) => void
  dismissToast: (id: string) => void

  /* selectors (cheap derived helpers) --------------------------------- */
  activePane: () => Pane
  activeTab: () => Tab | null
  activeNote: () => Note | null
  backlinksFor: (path: NotePath) => BacklinkGroup[]
  outgoingFor: (path: NotePath) => BacklinkGroup[]
}

const saveTimers = new Map<NotePath, ReturnType<typeof setTimeout>>()
/** The number of the latest save started per note, and the latest to land. */
const saveSequence = new Map<NotePath, number>()
const saveLanded = new Map<NotePath, number>()
/**
 * The latest save started when the note was deleted here, or left the name with
 * its text: none up to it may leave a file behind.
 */
const leftHere = new Map<NotePath, number>()

/**
 * The same for the reads of another device's change: which read of a note
 * was sent, and which has landed, so one that comes back after a newer one
 * is dropped. Each upsert starts a read, and while another device types they
 * overlap; over a connection whose paths differ in speed the older one could
 * land last, and this device went on showing the older text for good.
 */
const readSequence = new Map<NotePath, number>()
const readLanded = new Map<NotePath, number>()

/**
 * The note left this name — deleted, renamed, a copy taken back. A read of it
 * still on its way says what was there before, and must not bring it back.
 */
function outdateReads(path: NotePath): void {
  const sequence = (readSequence.get(path) ?? 0) + 1
  readSequence.set(path, sequence)
  readLanded.set(path, sequence)
}

/**
 * What the vault holds under `path`: `null` for no such note.
 *
 * Read again when a save of the note landed meanwhile: the answer may be the
 * file as it was before that save. Shown, it took the saved line off the
 * screen, and since the adapter knew the save's own version as the current one,
 * the next autosave took it out of the file. Or it says that there is no note
 * where that save has just put one.
 */
async function readVault(adapter: VaultAdapter, path: NotePath): Promise<string | null> {
  for (;;) {
    const landed = saveLanded.get(path)
    const text = await adapter.read(path).catch((error: unknown) => {
      if (isNotFound(error)) return null
      throw error
    })
    if (useAppStore.getState().adapter !== adapter || saveLanded.get(path) === landed) return text
  }
}

/**
 * So many notes that changed elsewhere are read at the same time. A thousand
 * answers at once would stand in one line in the page, and all else that
 * arrives there waited behind them: for seconds no timer went off.
 */
const READS_AT_ONCE = 24
/** Whose turn it is not yet, and how many are being read. Each vault has its own: one that does not answer holds up no other. */
const readers = new WeakMap<VaultAdapter, { now: number; next: (() => void)[] }>()

async function readInTurn(adapter: VaultAdapter, path: NotePath): Promise<string | null> {
  let turns = readers.get(adapter)
  if (!turns) readers.set(adapter, (turns = { now: 0, next: [] }))
  const { next } = turns
  if (turns.now < READS_AT_ONCE) turns.now++
  else await new Promise<void>((go) => next.push(go))
  try {
    return await readVault(adapter, path)
  } finally {
    const go = next.shift()
    if (go) go()
    else turns.now--
  }
}

/** Unsubscribes the current vault's change feed; replaced when another vault opens. */
let detachVaultWatch: (() => void) | null = null

/**
 * The text each note's unsaved edits were typed on top of: what the vault held
 * for it when this device last loaded or saved it. A note marked unsaved and
 * not in here is one the vault has never held.
 *
 * Every save and delete goes out with it (`baseOf`), so that the sync server
 * refuses one made on a version that is no longer there. Comparing it with
 * what the vault now holds is also how the store notices that beforehand, and
 * moves the edit into a conflict copy of its own accord (`keepAsCopy`).
 */
const editBase = new Map<NotePath, string>()

/** The text the note on screen was made on, for the vault to check a change of it against. */
function baseOf(path: NotePath): string | null {
  const { dirty, notes } = useAppStore.getState()
  return (dirty.has(path) ? editBase.get(path) : notes.get(path)?.content) ?? null
}

/** The text `editNotes` gave a note, where its caller makes it again when the vault holds another by then. */
const madeAgain = new Map<NotePath, string>()

/**
 * Notes a save of which failed without saying whether the vault has it. Text
 * taken back to what it was before that save still has to be sent: the vault
 * may hold what was taken out.
 */
const maybeSaved = new Set<NotePath>()

/**
 * How often a read has put another device's version of the note on the screen.
 * The refusal of a save sent before that is not about the text there now.
 */
const replacedHere = new Map<NotePath, number>()

/**
 * The copies that are the only place some text of the reader's is in: unsaved
 * text was moved there (`keepAsCopy`), or they were told it is kept there.
 */
const onlyCopies = new Set<NotePath>()

/**
 * Notes another device changed while they had unsaved edits here, or whose
 * reading failed, so that the change was not shown. Each is read again once it
 * has none and the vault can be reached (`readPassedOver`): nothing else would,
 * and a note changed there while a save of it was on its way stayed on the
 * screen as that save left it.
 */
const passedOver = new Set<NotePath>()

function readPassedOver(path: NotePath): void {
  const { dirty, applyVaultChange } = useAppStore.getState()
  if (!dirty.has(path) && passedOver.delete(path)) void applyVaultChange({ type: 'upsert', path })
}

/**
 * This device's renames the vault has not answered yet, by both names. Until
 * then the note stands under a name the vault may yet refuse it, and whatever
 * is heard of either name waits: it is about the vault's notes, and which of
 * them has the name here is not known before.
 */
const localRenames = new Map<NotePath, Promise<void>>()

/**
 * The rename that gave the note under a name that name, as its answer. Once the
 * note has gone on, the name is another note's, and undoing the rename put that
 * one under the old name, over what the renamed note was typed on.
 */
const namedBy = new Map<NotePath, Promise<void>>()

/**
 * This device's deletes the vault has not answered yet. A save of the note
 * waits for that: sent behind the delete, it put the file back. So does what
 * is heard of the name: it may be another note's by then, and that one went
 * off the screen with the one deleted.
 */
const localDeletes = new Map<NotePath, Promise<void>>()

/** While this device is renaming or deleting the file: when that has its answer. */
export function nameSettled(path: NotePath): Promise<void> | undefined {
  return localRenames.get(path) ?? localDeletes.get(path)
}

/** Counts what became of each name, heard of or done here, to know an older answer about it for one. */
const newsOf = new Map<NotePath, number>()

function noteNews(names: readonly (NotePath | undefined)[]): void {
  for (const name of names) if (name !== undefined) newsOf.set(name, (newsOf.get(name) ?? 0) + 1)
}

/**
 * Ask the vault whether it has a file that is not a note, and list it or not
 * accordingly. Whether, not what: it may be a film. When something is heard of
 * the name while the answer is on its way, that answer is old: it is asked again.
 * `heardOf`: the vault said that it is there, which holds while it cannot be asked.
 */
export async function lookFor(adapter: VaultAdapter, path: NotePath, heardOf = false): Promise<void> {
  let news: number | undefined
  let there: boolean | undefined
  do {
    news = newsOf.get(path)
    there = await adapter.exists(path).catch(() => heardOf || undefined)
    if (useAppStore.getState().adapter !== adapter) return
  } while (news !== newsOf.get(path))
  if (there !== undefined) await useAppStore.getState().applyVaultChange({ type: there ? 'upsert' : 'remove', path })
}

/** Say that `names` are being renamed or deleted here; the function returned says that it is settled. */
function nameUnderway(waiting: Map<NotePath, Promise<void>>, names: readonly NotePath[]): () => void {
  let answered = (): void => {}
  const answer = new Promise<void>((resolve) => {
    answered = resolve
  })
  for (const name of names) waiting.set(name, answer)
  return () => {
    noteNews(names)
    for (const name of names) if (waiting.get(name) === answer) waiting.delete(name)
    answered()
  }
}

/** Openings of a vault asked for, and the latest of them that has been published. */
let opensAsked = 0
let openPublished = 0

/**
 * How long opening another vault waits for what is unsaved in this one.
 *
 * A save over a connection that has died is only given up on after a while,
 * and the reader who opens another vault is often doing it for that very
 * reason. What is not saved by then is dealt with as an edit the outgoing
 * vault could not take.
 */
const FLUSH_MS = 5_000

/** The latest save of a note, and whether the vault it was sent to has its text: `null` while it is on its way. */
interface SentSave {
  text: string
  arrived: boolean | null
  answered: Promise<void>
}

/** The latest save of each note, for each vault: one that has been left still gets its answers. */
const sentSaves = new WeakMap<VaultAdapter, Map<NotePath, SentSave>>()

/** Send a save, and keep note of what becomes of it. */
export function sendSave(adapter: VaultAdapter, path: NotePath, text: string, base: string | null): Promise<void> {
  const writing = adapter.write(path, text, base)
  const sent: SentSave = {
    text,
    arrived: null,
    answered: writing.then(
      () => {
        sent.arrived = true
      },
      (error: unknown) => {
        // Refused over another device's change: the text is in the vault, as a copy.
        sent.arrived = error instanceof Error && error.name === 'RemoteConflict'
      },
    ),
  }
  const saves = sentSaves.get(adapter) ?? new Map<NotePath, SentSave>()
  sentSaves.set(adapter, saves.set(path, sent))
  return writing
}

/** Whether `adapter`, open or not, has answered that it holds what was last saved to `path`. */
export function hasArrived(adapter: VaultAdapter, path: NotePath): boolean {
  return sentSaves.get(adapter)?.get(path)?.arrived === true
}

/** Wait for `work`, but at most `ms`. Resolves to whether it was done by then. */
export async function atMost(ms: number, work: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const done = await Promise.race([
    work.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms)
    }),
  ])
  clearTimeout(timer)
  return done
}

/**
 * How long a sign-out waits for changes altogether. A long import is answered
 * file by file, and the picker offers nothing else until the wait is over.
 */
const SIGN_OUT_MS = 60_000

/** Save everything, waiting at most `ms`. */
async function flush(ms: number): Promise<void> {
  await atMost(ms, useAppStore.getState().saveAll())
}

/** Text a vault was left with and no other can take: the reader may keep it as a file. */
async function offerDownload(
  names: string,
  lost: { path: NotePath; text: string }[],
  message = `The changes in ${names} could not be saved to the vault they were made in, ` +
    'and are not put into this one. Download them, or they are lost.',
): Promise<void> {
  const { askConfirm, pushToast } = useAppStore.getState()
  while (
    !(await askConfirm('Unsaved changes', {
      message,
      confirmLabel: 'Download',
    }))
  ) {
    // Another question took this one off the screen before it was answered:
    // it is asked again after that one.
    if (useAppStore.getState().dialog === null) return
    await new Promise<void>((resolve) => {
      const stop = useAppStore.subscribe((s) => {
        if (s.dialog !== null) return
        stop()
        resolve()
      })
    })
  }
  const [only] = lost
  const saved =
    lost.length === 1
      ? downloadFile(fileName(only!.path), only!.text, isNotePath(only!.path) ? 'text/markdown' : mimeTypeOf(only!.path))
      : downloadFile(
          'Unsaved changes.md',
          lost.map(({ path, text }) => `<!-- ${path} -->\n\n${text.replace(/\s*$/, '')}\n`).join('\n---\n\n'),
          'text/markdown',
        )
  if (!saved) pushToast('Downloads are not available in this browser', 'error')
}

/** How many saves to a vault that was left are still waited for: `reportLost`. */
let leftBehind = 0

/** Whether closing the page now would lose text: some is unsaved, or was on its way when its vault was left. */
export function wouldLoseText(): boolean {
  return leftBehind > 0 || useAppStore.getState().dirty.size > 0 || unsavedDocuments().length > 0
}

/**
 * Name what the vault that was left, `adapter`, does not have, and offer it as
 * a file. A save only on its way there is waited for first: most often it
 * arrives, and the reader was told that a note was lost which was not.
 */
async function reportLost(adapter: VaultAdapter, unsaved: { path: NotePath; text: string }[]): Promise<void> {
  const sentFor = ({ path, text }: { path: NotePath; text: string }): SentSave | undefined => {
    const sent = sentSaves.get(adapter)?.get(path)
    return sent?.text === text ? sent : undefined
  }
  const waiting = unsaved.flatMap((note) => {
    const sent = sentFor(note)
    return sent?.arrived === null ? [sent.answered] : []
  })
  leftBehind += waiting.length
  if (waiting.length > 0) await atMost(FLUSH_MS, Promise.all(waiting))
  leftBehind -= waiting.length
  const lost = unsaved.filter((note) => sentFor(note)?.arrived !== true)
  if (lost.length === 0) return
  const names = lost.map(({ path }) => path).join(', ')
  useAppStore.getState().pushToast(`Unsaved changes in ${names} could not be saved before loading the vault`, 'error')
  await offerDownload(names, lost)
}

/**
 * Before the session `token` is ended: save what is unsaved in the open vault,
 * if that is the one it opened, and wait for every change already on its way.
 * An upload or a delete is in no list of unsaved notes, and was refused.
 *
 * `FLUSH_MS` is for a server that does not answer, so it starts again with each
 * change that got its answer: a picture and then the note that shows it, or a
 * save behind another of the same note, can take longer together, on a line that
 * works. `SIGN_OUT_MS` is for a chain of them that has no end.
 */
export async function saveBeforeSignOut(token: string): Promise<void> {
  const end = Date.now() + SIGN_OUT_MS
  /** Wait for `work` for as long as changes are being answered. Resolves to whether it was done by then. */
  const inTimeFor = async (work: Promise<void>): Promise<boolean> => {
    let done = false
    const finished = work.then(() => {
      done = true
    })
    while (!done) {
      const left = end - Date.now()
      if (left <= 0) return false
      if (!(await atMost(Math.min(FLUSH_MS, left), Promise.race([finished, nextAnswer(token)])))) return false
    }
    return true
  }
  const saved = async (): Promise<boolean> => {
    if (connectionOf(useAppStore.getState().adapter)?.token !== token) return true
    clearSaveTimers()
    return inTimeFor(useAppStore.getState().saveAll())
  }
  const underway = changesUnderway(token)
  let inTime = await saved()
  // A save that was on its way already stands for the one asked for here. Should
  // it not get through, the text has not been sent since: once more.
  if (inTime && underway) inTime = await saved()
  while (inTime && changesUnderway(token)) {
    inTime = await inTimeFor(changesAnswered(token))
    // One change leads to the next: once a picture has arrived, the link to it
    // is put into the note, and that is unsaved then.
    await new Promise((resolve) => setTimeout(resolve))
    if (inTime) inTime = await saved()
  }
}

/**
 * The device is signed out of the open vault: stop following it, and say what
 * could not be saved to it.
 *
 * Followed on, the vault reported the refusal the sign-out itself had asked
 * for, and every one ended with "That sign-in is no longer valid" in red.
 */
export async function signedOutOfOpenVault(): Promise<void> {
  detachVaultWatch?.()
  detachVaultWatch = null
  const { dirty, notes, pushToast } = useAppStore.getState()
  const lost = [...dirty].flatMap((path) => {
    const note = notes.get(path)
    return note ? [{ path, text: toFileText(note) }] : []
  })
  lost.push(...unsavedDocuments())
  if (lost.length === 0) return
  const names = lost.map(({ path }) => path).join(', ')
  pushToast(`Unsaved changes in ${names} could not be saved before signing out`, 'error')
  await offerDownload(
    names,
    lost,
    `The changes in ${names} could not be saved before this device was signed out. ` +
      'Download them, or they are lost when this page is closed.',
  )
}

/** Trailing debounce before a typing burst is reflected in the link index. */
const INDEX_REBUILD_MS = 150

let indexTimer: ReturnType<typeof setTimeout> | null = null
/** The notes map whose index rebuild is still queued behind `indexTimer`. */
let pendingNotes: Map<NotePath, Note> | null = null
/** That rebuild, once somebody needed it before the timer fired. */
let pendingIndex: VaultIndex | null = null
/** The note being typed in, so a burst in one note cannot slow an edit to another. */
let burstPath: NotePath | null = null

/**
 * How long the index may be behind while one change after the other arrives, and
 * at least so many times as long as it takes to build it: the rest of the time
 * is for the reader.
 */
const ARRIVED_MS = 300
const ARRIVED_REST = 4
/** When it was last built for what arrived, and for how long it then rests. */
let arrivedAt = -Infinity
let arrivedRest = 0
let arrivedTimer: ReturnType<typeof setTimeout> | null = null

/** What every adapter says when asked for a file that is not there. */
export function isNotFound(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('File not found')
}

/**
 * Four characters of this window's own, for the conflict copies it names. Two
 * devices typing in one note as each other's change arrives make their copies
 * in the same second, and a copy the store names is written as an ordinary
 * save: without this the second would replace the first.
 */
const COPY_TAG = Math.random().toString(36).slice(2, 6).padEnd(4, '0')

const MAX_NAME_BYTES = 255
const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length

/** `text` cut, at a whole character, to at most `bytes` bytes of UTF-8. */
function fitBytes(text: string, bytes: number): string {
  const characters = Array.from(text)
  while (characters.length > 1 && utf8Bytes(characters.join('')) > bytes) characters.pop()
  return characters.join('')
}

/**
 * A conflict copy's name, for a copy the store makes itself rather than the
 * adapter: `Note (conflict 2026-12-21 10-04-55 k3x9).md`, beside the note, as
 * the sync adapter names its own, with ` 2`, ` 3` … when that is taken. Of a
 * file that is not a note it has that file's `extension`.
 */
export function conflictCopyPath(path: NotePath, taken: (candidate: NotePath) => boolean, extension = '.md'): NotePath {
  const stamp = formatDate('YYYY-MM-DD HH-mm-ss', new Date())
  for (let attempt = 1; ; attempt += 1) {
    const suffix = ` (conflict ${stamp} ${COPY_TAG}${attempt > 1 ? ` ${attempt}` : ''})${extension}`
    // A file name has a limit — 255 bytes on every common file system — and a
    // note named near it leaves no room for the suffix. A copy that cannot be
    // written leaves the typed text in this window alone, so the stem gives
    // way, as it does for the copies the sync adapter names.
    const stem = fileName(path).slice(0, -extension.length)
    const name = `${fitBytes(stem, MAX_NAME_BYTES - utf8Bytes(suffix))}${suffix}`
    const candidate = joinPath(dirname(path), name)
    if (!taken(candidate)) return candidate
  }
}

/**
 * The state with this device's `text` for `path` moved into a conflict copy:
 * the copy holds it, unsaved, and every tab on `path` moves to the copy, so
 * the reader goes on typing in their own words. `path` loses its unsaved mark
 * and shows `server` — the vault's version — when that is known; otherwise the
 * caller reloads it.
 */
function moveToCopy(
  s: AppState,
  path: NotePath,
  text: string,
  copy: NotePath | null,
  server: string | null,
): { copy: NotePath; patch: Partial<AppState> } {
  const notes = new Map(s.notes)
  const target =
    copy ?? conflictCopyPath(path, (candidate) => notes.has(candidate) || s.attachments.some((file) => file.path === candidate))
  notes.set(target, makeNote(target, text, Date.now(), s.notes.get(path)?.lineEnding))
  if (server !== null) notes.set(path, makeNote(path, server, Date.now()))
  const dirty = new Set(s.dirty)
  dirty.delete(path)
  dirty.add(target)
  return {
    copy: target,
    patch: {
      notes,
      index: buildIndex(notes),
      dirty,
      panes: s.panes.map((pane) => ({
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.kind === 'note' && tab.path === path ? { ...tab, path: target } : tab)),
      })),
      retargeted: { from: path, to: target, seq: (s.retargeted?.seq ?? 0) + 1 },
      revision: s.revision + 1,
    },
  }
}

/**
 * Keep this device's unsaved `text` for `path` as a conflict copy, because the
 * vault now holds a version of `path` that the text was not written on.
 *
 * Saving it to `path` would replace that version without a word, and showing
 * that version instead would lose the text; a copy keeps both, as the sync
 * adapter does for a refused save. `copy` is a copy the adapter already wrote
 * (holding `copyBase`); without one the store names its own. Returns the copy.
 */
function keepAsCopy(
  path: NotePath,
  text: string,
  options: { copy?: NotePath; copyBase?: string; server?: string; message?: string } = {},
): NotePath {
  const timer = saveTimers.get(path)
  if (timer) {
    clearTimeout(timer)
    saveTimers.delete(path)
  }
  let copy = options.copy ?? ''
  useAppStore.setState((s) => {
    const moved = moveToCopy(s, path, text, options.copy ?? null, options.server ?? null)
    copy = moved.copy
    return moved.patch
  })
  onlyCopies.add(copy)
  editBase.delete(path)
  if (options.copyBase !== undefined) editBase.set(copy, options.copyBase)
  else editBase.delete(copy)
  useAppStore
    .getState()
    .pushToast(options.message ?? `"${basename(path)}" was edited on another device. Your version was kept as "${basename(copy)}".`, 'info')
  void useAppStore.getState().saveNote(copy)
  // What was passed over for that text can be shown now.
  readPassedOver(path)
  return copy
}

/**
 * Show a file this device has written and could not take away again, and read
 * it. The adapter knows the file, so nothing more is heard of it; and while the
 * server is away the read fails, which left a file in the vault that this
 * device never showed.
 */
function showWritten(path: NotePath, written: Pick<Note, 'content' | 'lineEnding'>): void {
  useAppStore.setState((s) => {
    if (s.notes.has(path)) return {}
    const notes = new Map(s.notes).set(path, makeNote(path, written.content, Date.now(), written.lineEnding))
    return { notes, index: buildIndex(notes), revision: s.revision + 1 }
  })
  void useAppStore.getState().applyVaultChange({ type: 'upsert', path })
}

/**
 * Put a note back under its old name after the vault refused to rename it.
 *
 * `moved` is the text the rename gave the note under its new name (its links
 * to itself rewritten); if the reader has typed since, their text is kept and
 * stays unsaved, so it goes to the old name rather than being lost.
 */
function undoRename(rename: { from: NotePath; target: NotePath; moved: string; original: string; wasDirty: boolean }): void {
  const { from, target, moved, original, wasDirty } = rename
  owedLinksFollow(target, from)
  const { notes, saveNote } = useAppStore.getState()
  // The reader has made another note under the old name since, so this one
  // stays under the new one. That is somebody else's in the vault: saved on
  // the text it was made on, it becomes a conflict copy beside it.
  if (!notes.has(target) || notes.has(from)) {
    if (notes.has(target)) void saveNote(target)
    return
  }
  const timer = saveTimers.get(target)
  if (timer) {
    clearTimeout(timer)
    saveTimers.delete(target)
  }
  const base = editBase.get(target)
  editBase.delete(target)
  let unsaved = false
  useAppStore.setState((s) => {
    const current = s.notes.get(target)!
    const typed = current.content !== moved
    unsaved = wasDirty || typed
    const notes = new Map(s.notes)
    notes.delete(target)
    notes.set(from, makeNote(from, typed ? current.content : original, current.mtime, current.lineEnding))
    const dirty = new Set(s.dirty)
    dirty.delete(target)
    if (unsaved) dirty.add(from)
    const starred = s.starred.map((p) => (p === target ? from : p))
    saveVaultList('starred', s.listsOf, starred)
    return {
      notes,
      index: buildIndex(notes),
      dirty,
      starred,
      recent: s.recent.map((p) => (p === target ? from : p)),
      panes: s.panes.map((pane) => ({
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.path === target ? { ...tab, path: from } : tab)),
      })),
      renamed: { from: target, to: from, seq: (s.renamed?.seq ?? 0) + 1 },
      revision: s.revision + 1,
    }
  })
  if (unsaved && base !== undefined) editBase.set(from, base)
  if (unsaved) void useAppStore.getState().saveNote(from)
}

/**
 * Give back the links a refused rename rewrote, in every note nobody has
 * touched since. `rewrote` holds the text each was given, `original` the text
 * before. One of them may have been saved with its new link while the rename
 * waited, so each is an unsaved edit of what the vault holds now, and is saved;
 * that sends nothing for one the vault still has as it was.
 */
function undoRewrites(
  paths: readonly NotePath[],
  rewrote: ReadonlyMap<NotePath, Note>,
  original: ReadonlyMap<NotePath, Note>,
): void {
  const undone: NotePath[] = []
  useAppStore.setState((s) => {
    const notes = new Map(s.notes)
    const dirty = new Set(s.dirty)
    for (const path of paths) {
      const before = original.get(path)
      if (!before || notes.get(path)?.content !== rewrote.get(path)?.content) continue
      if (!dirty.has(path)) editBase.set(path, notes.get(path)!.content)
      notes.set(path, before)
      dirty.add(path)
      undone.push(path)
    }
    return undone.length > 0 ? { notes, index: buildIndex(notes), dirty, revision: s.revision + 1 } : {}
  })
  for (const path of undone) void useAppStore.getState().saveNote(path)
}

/**
 * The names `adapter`'s own lists go by, once the lists that every vault used
 * to share have found their owner.
 *
 * `chosen` is false for a vault opened because the reader's own could not be.
 * That one does not get them — unless it is what was open last time, or nothing
 * was: a reader who keeps to the demo has theirs there.
 */
function listsFor(adapter: VaultAdapter, chosen: boolean): VaultNames {
  const names = namesOf(adapter)
  const last = loadJSON<{ kind?: unknown }>(LAST_VAULT_KEY, {}).kind
  if (chosen || last === undefined || last === adapter.kind) adoptSharedLists(names)
  return names
}

/** The vault that is open forgets what was searched for in it, on the screen as well. */
export function clearRecentSearchesOfOpenVault(): void {
  const { listsOf } = useAppStore.getState()
  saveVaultList('recentSearches', listsOf, [])
  useAppStore.setState({ listsOf: [...listsOf] })
}

/**
 * Why `adapter` did not do something, for the reader. "No longer valid" is news
 * of something done elsewhere, and this reader signed out right here; `again` is
 * what signing in is needed for then.
 */
export function reasonOf(error: unknown, adapter: VaultAdapter, again: string): string {
  if (error instanceof RemoteRefused && signedOutHere(adapter)) {
    return `this device is signed out of the vault. Sign in again to ${again} it.`
  }
  return error instanceof Error ? error.message : String(error)
}

/** What is said of links that could not be written so that they still lead there: a `[[link]]` cannot name `C#/Plan`. */
function ledAstray(lost: ReadonlyMap<NotePath, number>): string {
  const links = [...lost.values()].reduce((sum, many) => sum + many, 0)
  if (links === 0) return ''
  return links === 1 ? '1 link could not follow, and opens something else of that name now.' : `${links} links could not follow, and open something else of that name now.`
}

/** Where a new task is made. */
export const taskFolder = (notes: ReadonlyMap<NotePath, Note>): string => joinPath(memoryFolder(notes), 'Tasks')

/** What the rules say of giving `from` the name `to`: both have to be this reader's to change. */
function whyNotMoved(adapter: VaultAdapter | null, from: NotePath, to: NotePath): string | null {
  if (isDenied(adapter, from)) return `You are not allowed to rename "${isNotePath(from) ? basename(from) : fileName(from)}".`
  return whyNotMake(adapter, to, isNotePath(to) ? 'notes' : 'files')
}

/** `2 notes you are not allowed to change still link to Old`, by its path when only the folder is another. */
function stillLinking(notes: number, from: NotePath, to: NotePath): string {
  const named = (path: NotePath): string => (isNotePath(path) ? basename(path) : fileName(path))
  const was = named(from) === named(to) ? from.replace(/\.md$/i, '') : named(from)
  return `${notes === 1 ? '1 note' : `${notes} notes`} you are not allowed to change still link${notes === 1 ? 's' : ''} to ${was}.`
}

/* ---- a right that is taken away ------------------------------------- */

let detachAccessWatch: (() => void) | null = null
/** Notes with unsaved text that may not be changed any more, for which that has been said. */
const lockedText = new Set<NotePath>()

/**
 * The rules are others than before. What was typed stays as it is. Notes this
 * reader may not see any more are taken off the screen by the vault's own news,
 * which comes after this, and what may be saved again is sent after that.
 */
function rightsChanged(adapter: VaultAdapter): void {
  const { getState: get, setState: set } = useAppStore
  if (get().adapter !== adapter) return
  set((s) => ({ accessEpoch: s.accessEpoch + 1 }))
  documentRightsChanged()
  // Where the note is open it says so itself, and what can be done.
  const open = new Set(get().panes.map((pane) => pane.tabs.find((tab) => tab.id === pane.activeTabId)?.path))
  for (const path of get().dirty) {
    if (!isDenied(adapter, path) || lockedText.has(path)) continue
    lockedText.add(path)
    if (!open.has(path)) get().pushToast(`You are not allowed to change "${basename(path)}" any more. Your changes are not saved. Open it to keep them elsewhere.`, 'error')
  }
}

/**
 * Make a note of what is typed in one that may not be changed. Resolves to its
 * name, or to null when it was not made: the text is where it was then.
 */
export async function moveUnsaved(path: NotePath, to: NotePath): Promise<NotePath | null> {
  const { getState: get } = useAppStore
  const { vaultEpoch } = get()
  const note = get().notes.get(path)
  if (!note) return null
  const made = await get().createNote(to, toFileText(note))
  if (made === null || get().vaultEpoch !== vaultEpoch) return null
  // Unsaved there as well for as long as the vault does not answer, and so in one place at least.
  if (get().notes.get(path)?.content === note.content) await dropUnsaved(path)
  get().openPath(made, { mode: 'edit' })
  return made
}

/** Give up what is unsaved in a note, and show what the vault has of it, if anything. */
export async function dropUnsaved(path: NotePath): Promise<void> {
  const { getState: get, setState: set } = useAppStore
  const timer = saveTimers.get(path)
  if (timer) clearTimeout(timer)
  saveTimers.delete(path)
  const base = editBase.get(path)
  editBase.delete(path)
  for (const marks of [maybeSaved, lockedText]) marks.delete(path)
  replacedHere.set(path, (replacedHere.get(path) ?? 0) + 1)
  set((s) => {
    const dirty = new Set(s.dirty)
    dirty.delete(path)
    const note = s.notes.get(path)
    if (!note || base === undefined) return { dirty }
    const notes = new Map(settleParses(s.notes)).set(path, makeNote(path, base, note.mtime, note.lineEnding))
    clearPendingIndex()
    return { dirty, notes, index: buildIndex(notes), revision: s.revision + 1 }
  })
  await get().applyVaultChange({ type: 'upsert', path })
}

/** The work of `createNote`, which counts all of it as one change under way. */
async function makeNewNote(path: NotePath, content: string, typed: boolean): Promise<NotePath | null> {
  const { getState: get, setState: set } = useAppStore
  // The vault it was asked for. Asking whether the name is free takes a while
  // on a slow connection, and a note begun in one person's vault used to be
  // made in the next person's when they signed in meanwhile.
  const { vaultEpoch } = get()
  let { adapter } = get()
  const wanted = path.toLowerCase().endsWith('.md') ? path : `${path}.md`
  // Before the vault is asked whether the name is free: what is there is none
  // of this reader's business.
  const refusal = adapter === null ? 'No vault is open, so there is nowhere to keep a note.' : whyNotMake(adapter, wanted)
  if (refusal !== null) {
    get().pushToast(refusal, 'error')
    return null
  }
  let target = wanted
  // Taken means taken on disk too, not only in the store. A directory vault
  // has no change feed, so a file another program created while the app
  // was open is unknown here — and writing over it would be the app
  // destroying a note it never showed.
  // The store is asked again after the disk: a note of that name may have
  // come in while the answer was on its way. That answer counts by itself too:
  // a sign-out waits for as long as there are any.
  const taken = async (candidate: NotePath): Promise<boolean> =>
    get().notes.has(candidate) ||
    (adapter !== null && (await asOneChange(adapter, adapter.exists(candidate)).catch(() => false))) ||
    get().notes.has(candidate)
  for (;;) {
    for (let n = 1; await taken(target); n += 1) target = `${wanted.slice(0, -3)} ${n}.md`
    if (get().vaultEpoch !== vaultEpoch) return null
    if (get().adapter === adapter) break
    // The same vault, connected to anew meanwhile: it is asked again, as the
    // old connection may have ended before it could say that the name is taken.
    adapter = get().adapter
    target = wanted
  }
  // Settled first: clearPendingIndex below forgets which notes still owe a
  // parse, and a note it forgot would keep stale links and tags for good.
  const next = new Map(settleParses(get().notes))
  next.set(target, makeNote(target, content, Date.now()))
  const index = buildIndex(next)
  clearPendingIndex()
  // Unsaved until the vault has it, like any other text: that is what gets
  // it sent again, kept as a copy if the name was taken there meanwhile, and
  // taken along if another address of the vault is opened first.
  set((s) => ({ notes: next, index, dirty: adapter?.writable ? new Set(s.dirty).add(target) : s.dirty }))
  editBase.delete(target)
  if (typed) {
    await get().saveNote(target)
    return target
  }
  // Only the server knows of a folder that is hidden from this reader. Nothing
  // that anybody typed would be lost with the note, so it is not kept.
  lockedText.add(target)
  await get().saveNote(target)
  lockedText.delete(target)
  if (!get().dirty.has(target) || !isDenied(get().adapter, target) || get().notes.get(target)?.content !== content) return target
  get().pushToast(whyNotMake(get().adapter, target)!, 'error')
  await dropUnsaved(target)
  return null
}

/** Said when a note, or a file for one, was on its way as another vault was opened. */
function sayNotMade(name: string): void {
  useAppStore
    .getState()
    .pushToast(`Another vault was opened, so "${name}" was not made. Make it again if you still want it.`, 'error')
}

/** Files being changed by `changeNote` or `putBack`: the end of the queue for each. */
const changing = new Map<NotePath, Promise<unknown>>()

/** Do `work` once every earlier change in that queue is done, however it went. */
function inTurn<T>(path: NotePath, work: () => Promise<T>): Promise<T> {
  const turn = (changing.get(path) ?? Promise.resolve()).then(work, work)
  changing.set(path, turn)
  const done = (): void => {
    if (changing.get(path) === turn) changing.delete(path)
  }
  void turn.then(done, done)
  return turn
}

/**
 * Such a change from when it is sent until it is in the note. A rename or a
 * delete waits for it: a folder on a disk would write the file back under the
 * old name. So does a save, which is made on what the note holds after it.
 */
const changeSent = new Map<NotePath, Promise<unknown>>()

/** How often a small change is made anew when the note was changed by someone else in between. */
const CHANGE_ATTEMPTS = 5

/** `adapter.change`, for a backend without it: read, compare, write. */
async function changeFile(
  adapter: VaultAdapter,
  change: Extract<FileChange, { kind: 'write' }> & { data: string; base: string | null },
  marks?: ChangeMarks,
): Promise<'saved' | 'changed'> {
  if (adapter.change) return adapter.change(change, marks)
  const { path, data, base } = change
  const now = await adapter.read(path).catch((error: unknown) => {
    if (isNotFound(error)) return null
    throw error
  })
  if (now !== base) return 'changed'
  return writeOver(adapter, path, data, base)
}

/**
 * `adapter.write` for a text nobody typed: what the vault holds by then is not
 * `base` any more, and the answer is `'changed'` rather than a conflict copy.
 */
async function writeOver(adapter: VaultAdapter, path: NotePath, text: string, base: string | null): Promise<'saved' | 'changed'> {
  try {
    await adapter.write(path, text, base)
    return 'saved'
  } catch (error) {
    // The vault kept the text under a name of its own making. It is made again
    // from what the file holds now, so that copy is of no use to anyone.
    const { name, conflictPath } = error as { name?: unknown; conflictPath?: unknown }
    if (name !== 'RemoteConflict' || typeof conflictPath !== 'string') throw error
    await adapter.remove(conflictPath, text).catch(() => {})
    void useAppStore.getState().applyVaultChange({ type: 'remove', path: conflictPath })
    return 'changed'
  }
}

/** The work of `changeNote`, once every earlier one of the note is done. */
async function makeChange(path: NotePath, edit: TextEdit): Promise<'saved' | 'unchanged' | 'refused' | 'missing' | 'failed'> {
  const { getState: get, setState: set } = useAppStore
  const { vaultEpoch } = get()
  const failed = (why: string): 'failed' => {
    // Asked for in a vault that is no longer open: whatever became of it, this one has no such change.
    if (get().vaultEpoch === vaultEpoch) get().pushToast(`Could not change "${basename(path)}"${why}`, 'error')
    return 'failed'
  }
  /** `edit` on one text; what to answer when there is nothing to write. */
  const edited = (text: string): { text: string } | 'unchanged' | 'refused' => {
    const result = edit(text)
    if (result === null || result === text) return 'unchanged'
    if (typeof result === 'string') return { text: result }
    get().pushToast(result.refused, 'error')
    return 'refused'
  }

  for (let attempt = 0; attempt < CHANGE_ATTEMPTS; attempt += 1) {
    for (let settled = nameSettled(path); settled; settled = nameSettled(path)) await settled
    const { adapter } = get()
    if (!adapter || get().vaultEpoch !== vaultEpoch) return failed('')
    if (isDenied(adapter, path)) return failed('. You can read it but not change it.')
    if (!adapter.writable) return failed('. This vault is read-only.')

    if (get().dirty.has(path)) {
      const result = edited(get().notes.get(path)!.content)
      if (typeof result === 'string') return result
      get().setNoteContent(path, result.text)
      const landed = saveLanded.get(path)
      await get().saveNote(path)
      // Or typed back to what the vault has: then there was nothing to send.
      const same = !get().dirty.has(path) && get().notes.get(path)?.content === result.text
      // Not saved: saveNote has said so, and the change waits with what was typed.
      return same || saveLanded.get(path) !== landed ? 'saved' : 'failed'
    }

    let done: (() => void) | undefined
    try {
      const file = await readVault(adapter, path)
      if (get().adapter !== adapter) continue
      if (file === null) {
        // Deleted without this device having heard of it: read again as if it had.
        if (get().notes.has(path)) void get().applyVaultChange({ type: 'upsert', path })
        return 'missing'
      }
      // Typed in while it was read: the change goes with that.
      if (get().dirty.has(path)) continue
      const read = makeNote(path, file, Date.now())
      const result = edited(read.content)
      if (typeof result === 'string') return result
      const note = makeNote(path, result.text, Date.now(), read.lineEnding)
      changeSent.set(path, new Promise<void>((resolve) => (done = resolve)))
      const answer = await changeFile(adapter, { kind: 'write', path, data: toFileText(note), base: file })
      if (answer === 'changed') continue
      if (get().adapter !== adapter) return 'saved'
      // Renamed or deleted here meanwhile: only the vault can say what has the name now.
      if (!get().notes.has(path)) {
        void get().applyVaultChange({ type: 'upsert', path })
        return 'saved'
      }

      // Any read still on its way says what was there before.
      outdateReads(path)
      if (!get().dirty.has(path)) {
        replacedHere.set(path, (replacedHere.get(path) ?? 0) + 1)
        // Settled first: clearPendingIndex forgets which notes still owe a parse.
        const notes = new Map(settleParses(get().notes)).set(path, note)
        const index = buildIndex(notes)
        clearPendingIndex()
        set((s) => ({ notes, index, revision: s.revision + 1 }))
        return 'saved'
      }
      // Typed in while it was written. The same change made in that text as
      // well makes it one typed on what the vault holds now.
      const open = get().notes.get(path)!.content
      const also = editBase.get(path) === read.content ? edit(open) : null
      if (typeof also === 'string') {
        get().setNoteContent(path, also)
        editBase.set(path, note.content)
      } else void get().applyVaultChange({ type: 'upsert', path })
      return 'saved'
    } catch (error) {
      const reason = reasonOf(error, adapter, 'change')
      return failed(
        reason.startsWith('Could not reach') ? '. The server cannot be reached; nothing was lost.' : `: ${reason}`,
      )
    } finally {
      if (done) {
        changeSent.delete(path)
        done()
      }
    }
  }
  return failed('. It keeps changing. Try again in a moment.')
}

/** A task whose links are to follow a rename: the name it had before that, and the one it has by now. */
interface OwedLinks {
  readonly was: NotePath
  path: NotePath
}

/** All of them, from when the rename is asked for: any may be renamed itself before its turn comes. */
const owedLinks = new Set<OwedLinks>()

function owedLinksFollow(from: NotePath, to: NotePath): void {
  for (const owed of owedLinks) if (owed.path === from) owed.path = to
}

/** The renames made since a `moveTogether` began in the vault of `epoch`, whose links are still to follow. */
let together: { epoch: number; moves: Move[]; over: Promise<unknown>; within: Promise<void>[]; own: OwnLinks | undefined } | null = null
/** Each `moveTogether` until its links have followed, or another vault was opened. */
const unfollowed = new Set<{ epoch: number; followed: Promise<unknown> }>()
/** Where a rename in the vault that is open is put, so that its links follow with those of the others. */
const movedTogether = (): Move[] | null => (together?.epoch === useAppStore.getState().vaultEpoch ? together.moves : null)

/** Waits until no rename is on its way: whoever tells of one at `whenMoved` has told of it by then. */
export async function renamesSettled(): Promise<void> {
  while (together || localRenames.size > 0) await (together?.over ?? Promise.all(localRenames.values()))
}

const isTaskNote = (note: Note): boolean => /^\s*task\s*$/i.test(String(note.parsed.frontmatter.type ?? ''))

/**
 * Have the links of a task follow a rename the vault has made. `relinked` gives
 * a text of it with its links moved along.
 *
 * With `changeNote` and not as an edit of the text on the screen, which is how
 * other notes follow: an AI app may take the task or report on it in the same
 * moment. The save would then be refused, and leave a conflict copy for a link
 * nobody typed, and a task that no longer waits for what it needs.
 */
async function followInTask(owed: OwedLinks, relinked: (text: string) => string): Promise<void> {
  const { getState: get } = useAppStore
  const { vaultEpoch } = get()
  for (;;) {
    const asked = owed.path
    const answer = await get().changeNote(asked, relinked)
    if (get().vaultEpoch !== vaultEpoch) return
    if (answer === 'missing' && owed.path !== asked) continue
    // The vault went away between the two. It waits here like what is typed,
    // or the task would look as if what it needs had never been there.
    const note = get().notes.get(asked)
    if (answer === 'failed' && note && !get().dirty.has(asked)) {
      get().editNotes(new Map([[asked, relinked(note.content)]]))
    }
    return
  }
}

/**
 * The links in the text of a moved note itself. `../Plan.md` is read from where the note
 * was, so they may follow only once, and the text does not say whether they have.
 */
export interface OwnLinks {
  /** Whether those in `text`, of the note that is at `path` now, have followed already. */
  haveFollowed: (path: NotePath, text: string) => boolean
  /** Told of these texts, by where the notes are now, before any is written anew. */
  willFollow: (texts: ReadonlyMap<NotePath, string>) => void
}

/** Have the links in all notes follow these renames, which the vault has made. */
export async function linksFollow(moves: readonly Move[], own?: OwnLinks): Promise<void> {
  const { getState: get } = useAppStore
  const ends = endsOf(moves)
  if (ends.size === 0) return
  const { adapter, attachments, notes } = get()
  const settled = settleParses(notes)
  const [before, after] = [
    knownBefore(settled, attachments, moves),
    { index: settled === notes ? currentIndex(get()) : buildIndex(settled), files: attachments },
  ]
  const [was, is] = [linkResolver(before.index), linkResolver(after.index)]
  const cameFrom = new Map([...ends].filter(([, to]) => !own?.haveFollowed(to, settled.get(to)?.content ?? '')).map(([from, to]) => [to, from]))
  const names = new Set([...ends].flatMap(([from, to]) => [...namesFor(from, settled.get(to)?.parsed.frontmatter.aliases), lastName(to)]))
  const how: Follow = { ...followAll(ends, before, after), names }
  const lost = new Map<NotePath, number>()
  const relinked = (note: Note, old: NotePath): string => {
    const { text, lost: many } = follow(note.content, old, note.path, how, isTaskNote(note) ? LINKS_OF_TASK : [])
    lost.set(old, many)
    return isTaskNote(note) ? moveInTask(text, old, how.ends, was, is) : text
  }

  const edits = new Map<NotePath, string>()
  const tasks: OwedLinks[] = []
  let left = 0
  for (const [path, note] of settled) {
    const text = relinked(note, cameFrom.get(path) ?? path)
    if (text === note.content) continue
    if (isDenied(adapter, path)) left += 1
    else if (adapter?.writable && isTaskNote(note)) tasks.push({ was: path, path })
    else edits.set(path, text)
  }
  for (const owed of tasks) owedLinks.add(owed)
  const all = [...edits.keys(), ...tasks.map(({ was }) => was)]
  own?.willFollow(new Map(all.filter((path) => cameFrom.has(path)).map((path) => [path, settled.get(path)!.content])))
  if (edits.size > 0) {
    get().editNotes(edits)
    await Promise.all([...edits.keys()].map((path) => get().saveNote(path)))
  }
  await Promise.all(tasks.map((owed) => followInTask(owed, (text) => relinked(makeNote(owed.was, text, 0), cameFrom.get(owed.was) ?? owed.was))))
  for (const owed of tasks) owedLinks.delete(owed)

  const count = (many: number): string => `${many} note${many === 1 ? '' : 's'}`
  const done = edits.size + tasks.length
  const [first] = moves
  const denied = left === 0 ? '' : moves.length === 1 ? stillLinking(left, first!.from, first!.to) : `${count(left)} you are not allowed to change still link${left === 1 ? 's' : ''} to the old names.`
  const undone = [denied, ledAstray(lost)].filter(Boolean).join(' ')
  if (undone !== '') get().pushToast([done > 0 && `Updated the links in ${count(done)}.`, undone].filter(Boolean).join(' '), 'info')
  else if (done > 0) get().pushToast(`Updated the links in ${count(done)}`, 'success')
}

/** The work of `putBack`, once every small change to the file is done. */
async function makePutBack(
  change: Exclude<FileChange, { kind: 'rename' }>,
  marks: ChangeMarks,
  retype: MergeTexts,
): Promise<'saved' | 'changed'> {
  const { getState: get, setState: set } = useAppStore
  const { vaultEpoch } = get()
  const { path } = change
  for (let settled = nameSettled(path); settled; settled = nameSettled(path)) await settled
  for (let sent = changeSent.get(path); sent; sent = changeSent.get(path)) await sent
  const { adapter } = get()
  if (!adapter || get().vaultEpoch !== vaultEpoch) throw new Error('Another vault was opened.')
  if (isDenied(adapter, path)) throw new Error(`You are not allowed to change "${path}".`)
  if (!adapter.writable || !adapter.change) throw new Error('This vault is read-only.')
  if (get().dirty.has(path) || unsavedDocuments().some((document) => document.path === path)) return 'changed'

  const had = get().notes.has(path)
  let done = (): void => {}
  changeSent.set(path, new Promise<void>((resolve) => (done = resolve)))
  try {
    if ((await adapter.change(change, marks)) === 'changed') return 'changed'
    if (get().adapter !== adapter) return 'saved'
    // Any read still on its way says what was there before.
    outdateReads(path)
    // The vault does not tell this device of its own changes, so it is told here.
    if (change.kind === 'remove' || !isNotePath(path)) {
      await get().applyVaultChange({ type: change.kind === 'remove' ? 'remove' : 'upsert', path })
      return 'saved'
    }
    const note = makeNote(path, typeof change.data === 'string' ? change.data : await change.data.text(), Date.now())
    if (get().adapter !== adapter) return 'saved'
    // Renamed here meanwhile: only the vault can say what has the name now.
    if (had && !get().notes.has(path)) {
      void get().applyVaultChange({ type: 'upsert', path })
      return 'saved'
    }
    if (!get().dirty.has(path)) {
      replacedHere.set(path, (replacedHere.get(path) ?? 0) + 1)
      // Settled first: clearPendingIndex forgets which notes still owe a parse.
      const notes = new Map(settleParses(get().notes)).set(path, note)
      const index = buildIndex(notes)
      clearPendingIndex()
      set((s) => ({ notes, index, revision: s.revision + 1 }))
      return 'saved'
    }
    // Typed in while it was on its way. The save of that waits for this.
    const typedOn = editBase.get(path)
    const typed = typedOn === undefined ? null : retype(typedOn, get().notes.get(path)!.content, note.content)
    if (typed === null) await get().applyVaultChange({ type: 'upsert', path })
    else {
      // The line endings are those of the file as it is now, and not of the one that was typed in.
      const { notes } = get()
      const ended = new Map(notes).set(path, { ...notes.get(path)!, lineEnding: note.lineEnding })
      // An index that is still owed is owed for these: no text changed.
      if (pendingNotes === notes) pendingNotes = ended
      set({ notes: ended })
      get().setNoteContent(path, typed)
      editBase.set(path, note.content)
    }
    return 'saved'
  } finally {
    changeSent.delete(path)
    done()
  }
}

/** The first of `X.md`, `X 1.md`, `X 2.md` … that is not taken. */
function numbered(path: NotePath, taken: (candidate: NotePath) => boolean): NotePath {
  const extension = extensionOf(path) === '' ? '' : path.slice(path.lastIndexOf('.'))
  const stem = path.slice(0, path.length - extension.length)
  let target = path
  for (let n = 1; taken(target); n += 1) target = `${stem} ${n}${extension}`
  return target
}

/**
 * The work of `createTextFile` and `createTask`, which count all of it as one
 * change under way. `freeName` gives the first name that is not taken, or null
 * when it knows no other.
 */
async function makeNewFile(
  path: NotePath,
  text: string,
  freeName: (taken: (candidate: NotePath) => boolean) => NotePath | null = (taken) => numbered(path, taken),
): Promise<NotePath | null> {
  const { getState: get } = useAppStore
  const { vaultEpoch } = get()
  const name = basename(path)
  // Names that looked free here, and that the vault said were taken.
  const refused = new Set<NotePath>()
  while (refused.size < ATTACH_ATTEMPTS) {
    // The one open now: the same vault may have been connected to anew.
    const { adapter, attachments, notes, vaultName, pushToast } = get()
    if (get().vaultEpoch !== vaultEpoch) {
      sayNotMade(name)
      return null
    }
    const refusal = whyNotMake(adapter, path, isNotePath(path) ? 'notes' : 'files')
    if (refusal !== null) {
      pushToast(refusal, 'error')
      return null
    }
    if (!adapter?.writable) {
      pushToast(`The ${vaultName || 'current'} vault is read-only, so "${name}" was not made`, 'error')
      return null
    }
    const known = new Set([...notes.keys(), ...attachments.map((file) => file.path), ...refused].map((name) => name.toLowerCase()))
    const target = freeName((candidate) => known.has(candidate.toLowerCase()))
    if (target === null) break
    // On a disk another program may have made it since the vault was listed.
    const there = await adapter.exists(target).catch(() => false)
    if (get().adapter !== adapter) continue
    try {
      if (there || (await createOnly(adapter, target, text)) === 'changed') {
        refused.add(target)
        continue
      }
    } catch (error) {
      if (get().vaultEpoch !== vaultEpoch) sayNotMade(name)
      else pushToast(`Could not write ${target}: ${reasonOf(error, adapter, 'save')}`, 'error')
      return null
    }
    // It is in the vault it was meant for, and not in the one open now.
    if (get().vaultEpoch !== vaultEpoch) {
      sayNotMade(name)
      return null
    }
    // A note is shown as it was written, whether or not it can be read back.
    if (isNotePath(target)) showWritten(target, makeNote(target, text, Date.now()))
    else await get().applyVaultChange({ type: 'upsert', path: target })
    return target
  }
  get().pushToast(`Could not make ${path}: every name tried is taken`, 'error')
  return null
}

/** Rename a file in the vault; throws when the name is taken, or it is not the version `base` names. */
async function moveFile(adapter: VaultAdapter, from: NotePath, to: NotePath, marks?: ChangeMarks, base?: { hash: string }): Promise<void> {
  if (!marks || !adapter.change) return adapter.rename(from, to)
  if ((await adapter.change({ kind: 'rename', from, to, base }, marks)) === 'changed') {
    throw new Error(`"${fileName(to)}" already exists, or "${fileName(from)}" is not there any more.`)
  }
}

/** Write a file that must not be there yet; `'changed'` when it is. */
async function createOnly(adapter: VaultAdapter, path: NotePath, text: string): Promise<'saved' | 'changed'> {
  if (adapter.change) return adapter.change({ kind: 'write', path, data: text, base: null })
  return writeOver(adapter, path, text, null)
}

/**
 * Make the note at `path` and nowhere else: `'there'` when there is one, here or
 * in the vault, also one another device has made meanwhile. Nothing is said to
 * the person, who may not have asked for it; whoever did says it for them.
 */
export async function makeOnce(path: NotePath, text: string): Promise<'made' | 'there' | 'refused' | 'failed'> {
  const { adapter, notes, vaultEpoch } = useAppStore.getState()
  if (notes.has(path)) return 'there'
  if (!adapter?.writable || isDenied(adapter, path)) return 'refused'
  const work = async (): Promise<'made' | 'there'> =>
    (await adapter.exists(path)) || (await createOnly(adapter, path, text)) === 'changed' ? 'there' : 'made'
  try {
    const outcome = await asOneChange(adapter, work())
    // In a vault that is not the one open now there is nothing to show.
    if (useAppStore.getState().vaultEpoch !== vaultEpoch) return 'failed'
    if (outcome === 'made') showWritten(path, { content: text, lineEnding: '\n' })
    else await useAppStore.getState().applyVaultChange({ type: 'upsert', path })
    return outcome
  } catch {
    return 'failed'
  }
}

/** Save the note once nothing has been typed in it for a while. */
function armAutosave(path: NotePath): void {
  const { getState: get } = useAppStore
  const timer = saveTimers.get(path)
  if (timer) clearTimeout(timer)
  saveTimers.set(
    path,
    setTimeout(
      () => {
        saveTimers.delete(path)
        // The text may have gone to a conflict copy since it was typed.
        if (get().dirty.has(path)) void get().saveNote(path)
      },
      Math.max(AUTOSAVE_MS_MIN, get().settings.autosaveDelay),
    ),
  )
}

/** Disarm every autosave debounce — used when the vault underneath them goes away. */
function clearSaveTimers(): void {
  for (const timer of saveTimers.values()) clearTimeout(timer)
  saveTimers.clear()
}

/**
 * Deferred parsing, for notes big enough that parsing them per keystroke is
 * what makes typing stutter.
 *
 * `parseNote` is linear and reasonable — about 90 ns a byte — but a note is
 * parsed *whole* on every edit, so a 1.2 MB journal costs 115 ms per character
 * and the editor becomes unusable. Nothing about the note's size is assumed
 * here: the last parse is timed, and only a note that actually proved slow
 * stops being reparsed mid-burst. Its `parsed` then trails its `content` until
 * the typing settles, at which point one parse catches everything up.
 *
 * What trails, concretely: the word count, the outline, the tab title, the tag
 * and backlink panels — all of which already trail the same 150 ms behind the
 * link index for the same reason. What never trails: the text in the editor,
 * what is written to disk, and any index a caller explicitly asks for.
 */
const REPARSE_BUDGET_MS = 8
/** What the last parse of each note cost, in milliseconds. */
const parseCost = new Map<NotePath, number>()
/** Notes whose `parsed` is behind their `content`. */
const staleParse = new Set<NotePath>()

const now = (): number =>
  typeof performance === 'object' && typeof performance.now === 'function' ? performance.now() : Date.now()

/** Parse `content` into a note, remembering what it cost. */
function parseAndTime(path: NotePath, content: string, mtime: number, lineEnding: Note['lineEnding']): Note {
  const started = now()
  const note = makeNote(path, content, mtime, lineEnding)
  parseCost.set(path, now() - started)
  return note
}

/**
 * The note as it stands after a keystroke — reparsed, unless parsing it has
 * already proved too expensive to do per keystroke.
 */
function retypedNote(previous: Note, content: string): Note {
  if ((parseCost.get(previous.path) ?? 0) > REPARSE_BUDGET_MS) {
    staleParse.add(previous.path)
    return { ...previous, content }
  }
  const note = parseAndTime(previous.path, content, previous.mtime, previous.lineEnding)
  staleParse.delete(previous.path)
  return note
}

/**
 * Every note whose parse was deferred, brought up to date.
 *
 * Returns the same map when there was nothing to do, so callers can tell
 * whether anything needs publishing.
 */
function settleParses(notes: Map<NotePath, Note>): Map<NotePath, Note> {
  if (staleParse.size === 0) return notes
  const settled = new Map(notes)
  for (const path of staleParse) {
    const note = settled.get(path)
    if (!note) continue
    settled.set(path, parseAndTime(path, note.content, note.mtime, note.lineEnding))
  }
  return settled
}

/** Drop a queued index rebuild; the caller is committing a fresh index itself. */
function clearPendingIndex(): void {
  if (indexTimer) clearTimeout(indexTimer)
  if (arrivedTimer) clearTimeout(arrivedTimer)
  indexTimer = null
  arrivedTimer = null
  arrivedAt = -Infinity
  pendingNotes = null
  pendingIndex = null
  burstPath = null
  staleParse.clear()
  parseCost.clear()
}

/**
 * Everything a note contributes to the link index: its link targets, its tags
 * and its aliases. Prose, headings and where on the page a link sits leave the
 * shape of the index alone — only its `line`/`context` detail, which the
 * trailing rebuild catches up on.
 */
function indexSignature(note: Note): string {
  const links = note.parsed.links.map((link) => `${link.embed ? '!' : ''}${link.target}`)
  const aliases = note.parsed.frontmatter.aliases
  return JSON.stringify([links, note.parsed.allTags, Array.isArray(aliases) ? aliases : []])
}

/**
 * The index describing `state.notes`.
 *
 * Usually that is `state.index`. While a rebuild is queued behind the typing
 * debounce it is built here instead — once, then cached — so a caller that
 * needs a correct index right now never sees the pre-keystroke one.
 */
function currentIndex(state: AppState): VaultIndex {
  // A caller here has asked for a correct index *now*, so a parse deferred
  // behind the typing debounce is paid for now too. The result is cached the
  // same way, so a burst of callers costs one parse between them.
  if (staleParse.size > 0) {
    // Nothing is published from here: this runs inside selectors and during
    // render, where writing to the store is not allowed. The freshly parsed
    // notes are used to build the index and then dropped; the trailing timer
    // does the same work once more and publishes it. Only the parse is
    // repeated, and only for a caller that asked for an index mid-burst.
    if (pendingNotes !== state.notes || !pendingIndex) {
      pendingNotes = state.notes
      pendingIndex = buildIndex(settleParses(state.notes))
    }
    return pendingIndex
  }
  if (pendingNotes !== state.notes) return state.index
  if (!pendingIndex) pendingIndex = buildIndex(state.notes)
  return pendingIndex
}

/** Builds the index, and sees to it that the next is not built right after it. */
function arrivedIndex(build: () => VaultIndex): VaultIndex {
  const from = performance.now()
  const index = build()
  arrivedAt = performance.now()
  arrivedRest = Math.max(ARRIVED_MS, (arrivedAt - from) * ARRIVED_REST)
  return index
}

/**
 * The index of `notes`, which the vault has just told of. A change that comes by
 * itself is in it at once. When an app changes a whole folder they come on each
 * other's heels, and an index for each would leave the page no time for anything
 * else: it is then built every so often for all that have come, and until it is,
 * it is owed as it is behind typing.
 */
function whenArrived(notes: Map<NotePath, Note>): { index?: VaultIndex } {
  const past = performance.now() - arrivedAt
  const wait = past < 0 ? 0 : arrivedRest - past
  if (wait <= 0 && !arrivedTimer) return { index: arrivedIndex(() => buildIndex(notes)) }
  pendingNotes = notes
  pendingIndex = null
  arrivedTimer ??= setTimeout(() => {
    arrivedTimer = null
    const latest = useAppStore.getState()
    // Built meanwhile, by whoever changed the notes after that.
    if (pendingNotes !== latest.notes) return
    const index = arrivedIndex(() => currentIndex(latest))
    // What was typed is still owed its own turn, which finds this index then.
    if (!indexTimer) pendingNotes = pendingIndex = null
    useAppStore.setState({ index })
  }, Math.max(0, wait))
  return {}
}

/**
 * The index of the notes as they are now, also while the one in the store is
 * behind them. Whatever is done with a link outside this file asks here: opened
 * by the other one, a link leads to another note than it does a moment later,
 * and written by it, it stays wrong.
 *
 * Only what is drawn goes by the one in the store, and is drawn again when that
 * is another: this one is built for whoever asks, which is too slow for every
 * key and for every note that arrives. `indexReaders.test.ts` holds both to it.
 */
export const indexNow = (): VaultIndex => currentIndex(useAppStore.getState())

function makeTab(kind: TabKind, path: NotePath | null, mode: ViewMode, subpath?: string): Tab {
  return { id: newId('tab'), kind, path, ...(subpath === undefined ? {} : { subpath }), mode, pinned: false }
}

function paneOf(tab: Tab): Pane {
  return { id: newId('pane'), tabs: [tab], activeTabId: tab.id }
}

const firstPane = (): Pane => paneOf(makeTab('note', null, 'edit'))

/** Without `tabId`, and with the tab after it in front if it was. */
function withoutTab(pane: Pane, tabId: string): Pane {
  const index = pane.tabs.findIndex((tab) => tab.id === tabId)
  const tabs = pane.tabs.filter((tab) => tab.id !== tabId)
  return { ...pane, tabs, activeTabId: pane.activeTabId === tabId ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null) : pane.activeTabId }
}

/** The panes without `paneId`, and the one to go on in. */
function closing(state: Pick<AppState, 'panes' | 'activePaneId'>, paneId: string): Pick<AppState, 'panes' | 'activePaneId'> {
  const activePaneId = state.activePaneId === paneId ? (paneToGoTo(state.panes, paneId)?.id ?? '') : state.activePaneId
  return { panes: withoutPane(state.panes, paneId), activePaneId }
}

/* ---- what is open, over a reload of the page --------------------------- */

export const OPEN_PANES_KEY = 'spacelink.openPanes'

/** Keep what is open for as long as this window lasts. */
export function keepPanes(): void {
  const { adapter, listsOf, panes, activePaneId } = useAppStore.getState()
  if (!adapter) return
  const kept = panes.map(({ tabs, activeTabId, under }) => ({ tabs, active: tabs.findIndex(({ id }) => id === activeTabId), under }))
  try {
    // A vault that only stands in for the reader's own, whose server is away,
    // does not take the place of what was open there.
    const isStandIn = loadJSON<{ kind?: unknown }>(LAST_VAULT_KEY, { kind: adapter.kind }).kind !== adapter.kind
    const before = isStandIn && sessionStorage.getItem(OPEN_PANES_KEY)
    if (before && (JSON.parse(before) as { of: unknown }).of !== listsOf[0]) return
    sessionStorage.setItem(OPEN_PANES_KEY, JSON.stringify({ of: listsOf[0], panes: kept, activePane: panes.findIndex(({ id }) => id === activePaneId) }))
  } catch {
    /* a reload then starts as a new window does */
  }
}

/** What was open when this page was loaded again: not in a window that begins with a copy of what another one kept. */
async function keptPanes(): Promise<(Pick<AppState, 'panes' | 'activePaneId'> & { of: unknown }) | null> {
  try {
    const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
    const raw = entry?.type === 'reload' && sessionStorage.getItem(OPEN_PANES_KEY)
    if (!raw) return null
    const kept = JSON.parse(raw) as { of: unknown; panes: unknown; activePane: number }
    const { readPanes } = await import('../core/workspaces')
    const panes = readPanes(kept.panes)?.map(({ tabs, active, ...place }): Pane => {
      const made = tabs.map((tab) => ({ ...tab, id: newId('tab') }))
      return { ...place, id: newId('pane'), tabs: made, activeTabId: (made[active] ?? made[0])?.id ?? null }
    })
    return panes ? { of: kept.of, panes, activePaneId: (panes[kept.activePane] ?? panes[0]!).id } : null
  } catch {
    return null
  }
}

const initialPane = firstPane()

export const useAppStore = create<AppState>((set, get) => ({
  adapter: null,
  vaultName: '',
  vaultEpoch: 0,
  accessEpoch: 0,
  listsOf: [],
  notes: new Map(),
  attachments: [],
  index: emptyIndex(),
  loading: false,
  loadingProgress: null,
  error: null,
  dirty: new Set(),
  saving: new Set(),

  panes: [initialPane],
  activePaneId: initialPane.id,
  sidebarPanel: 'files',
  sidebarWidth: 260,
  rightSidebarOpen: true,
  rightSidebarWidth: 300,

  settings: loadJSON<Settings>(SETTINGS_KEY, DEFAULT_SETTINGS),
  palette: null,
  dialog: null,
  toasts: [],
  starred: loadVaultList('starred', []),
  recent: [],
  searchQuery: '',
  hoveredPath: null,
  revision: 0,
  renamed: null,
  retargeted: null,
  changesFocus: null,
  waitingCount: 0,

  /* ------------------------------------------------------------------ */

  async openVault(adapter, options = {}) {
    // Autosave timers armed against the outgoing vault must never fire once it
    // is gone. Their content is flushed here instead — to the adapter that is
    // still installed, which is the one that owns it.
    clearSaveTimers()
    const flushBy = Date.now() + FLUSH_MS
    set({ loading: true, error: null })
    if (get().adapter) {
      await flush(FLUSH_MS)
      // A reload keeps what is unsaved and saves it once published; another
      // vault takes what it can of it (see below) and names the rest then.
      const unsaved = [...get().dirty, ...unsavedDocuments().map(({ path }) => path)]
      if (unsaved.length > 0 && get().adapter === adapter) {
        get().pushToast(`Unsaved changes in ${unsaved.join(', ')} could not be saved before loading the vault`, 'error')
      }
    }

    // The vault that is open, read again (the Reload command). The editor and
    // the change feed stay live while it is read, which takes seconds on a
    // large vault, so the store moves on meanwhile: the reader types, a save
    // lands, another device's change is applied. All of that is newer than
    // what the read brings back, and the publish below keeps it rather than
    // putting the older text back over it.
    const reloading = get().adapter === adapter
    const before = {
      notes: get().notes,
      attachments: get().attachments,
      dirty: get().dirty,
      saveLanded: new Map(saveLanded),
      news: new Map(newsOf),
    }
    const asked = reloading ? 0 : ++opensAsked

    try {
      // Nothing is published before every read has landed: a store holding the
      // new adapter next to the old notes writes one vault's text into another.
      const files = await adapter.list()
      // Listing took time, and the editor was live throughout: whatever was
      // typed into the outgoing vault meanwhile is flushed to it now, while
      // it is still the adapter installed. Otherwise the publish below would
      // drop those keystrokes without a word. (A reload keeps them instead,
      // and saves them once it is published.)
      // (A write that fails here raises saveNote's own error toast.)
      if (!reloading && get().adapter && (get().dirty.size > 0 || unsavedDocuments().length > 0)) await flush(Math.max(1000, flushBy - Date.now()))
      const notes = new Map<NotePath, Note>()
      const attachments: VaultFile[] = []
      const mtimes = new Map<NotePath, number>()
      let total = 0
      for (const file of files) {
        if (file.isMarkdown) {
          mtimes.set(file.path, file.mtime)
          total += 1
        } else {
          attachments.push(file)
        }
      }
      set({ loadingProgress: { done: 0, total } })

      // Parsing every note is the expensive half of opening a vault — around
      // 120 µs each, so a five thousand note vault is most of a second of
      // straight-line work. Doing it in batches with a yield in between costs a
      // few milliseconds in scheduling and buys a splash that paints, counts up,
      // and answers the window's close button.
      let batches = 0
      const absorb = async (batch: ReadonlyMap<NotePath, string>): Promise<void> => {
        // Between batches, never after the last one: a vault small enough to
        // arrive in one go is parsed and published without ever going near a
        // timer, which is both faster and what the reader expects.
        if (batches > 0) await yieldToBrowser()
        batches += 1
        for (const [path, content] of batch) {
          notes.set(path, makeNote(path, content, mtimes.get(path) ?? Date.now()))
        }
        set({ loadingProgress: { done: notes.size, total } })
      }

      if (adapter.readAll) {
        // One request for the whole vault, where the backend can do that.
        for await (const batch of adapter.readAll()) await absorb(batch)
      } else {
        // Local backends: reading is cheap, so the batching is only about
        // keeping the main thread free between chunks.
        const paths = [...mtimes.keys()]
        for (let start = 0; start < paths.length; start += LOAD_BATCH) {
          const slice = paths.slice(start, start + LOAD_BATCH)
          const texts = await Promise.all(slice.map((path) => adapter.read(path)))
          await absorb(new Map(slice.map((path, at) => [path, texts[at]!])))
        }
      }

      attachments.sort((a, b) => a.path.localeCompare(b.path))

      // Asked before the store is looked at, so nothing below waits.
      const opened = get().adapter === null ? await keptPanes() : null
      const outgoing = get().adapter
      const same = !reloading && outgoing !== null && (await adapter.sameVault?.(outgoing).catch(() => false)) === true

      // Overtaken while it read: by a vault opened since, or, for a reload, by
      // any other vault. Published now it would put that one away again, with
      // whatever has been typed in it.
      if (reloading ? get().adapter !== adapter : openPublished > asked) {
        set({ loadingProgress: null })
        if (!reloading) letGo(adapter)
        return null
      }

      // A reload: whatever changed in the store while the vault was read wins
      // over what the read brought back for it. Without this, text typed
      // during a reload was thrown away with its unsaved mark, and a change
      // from another device applied meanwhile was replaced by the older text
      // for good.
      let kept = new Set<NotePath>()
      const diverged: { path: NotePath; vault: string; local: string }[] = []
      /** Unsaved edits from the outgoing vault that this one cannot take. */
      const lost: { path: NotePath; text: string }[] = []
      /** Notes to be read once more: the vault was read otherwise than the store has them, or they were heard of meanwhile. */
      const unsettled: NotePath[] = []
      if (reloading) {
        const live = get()
        // One that was unsaved when the reload began may have been read before
        // its save landed, and one being renamed under its old name.
        const changed = new Set<NotePath>([...before.dirty, ...live.dirty, ...localRenames.keys()])
        for (const path of new Set([...before.notes.keys(), ...live.notes.keys()])) {
          if (before.notes.get(path)?.content !== live.notes.get(path)?.content) changed.add(path)
        }
        // Made and taken away again elsewhere while the vault was read: the
        // store looks the same as before, and what was read still has it.
        const heardOf = (path: NotePath): boolean => before.news.get(path) !== newsOf.get(path)
        const read = new Map(notes)
        for (const path of read.keys()) {
          if (heardOf(path) && !before.notes.has(path) && !live.notes.has(path)) unsettled.push(path)
        }
        for (const path of changed) {
          const note = live.notes.get(path)
          if (note) notes.set(path, note)
          else notes.delete(path)
          if (note && !live.dirty.has(path) && read.get(path)?.content !== note.content) unsettled.push(path)
        }
        // An unsaved edit made on a version the vault no longer holds becomes
        // a conflict copy once this is published. A save still in flight is
        // settled by its answer, and one that landed meanwhile may be newer
        // than what was read.
        for (const path of live.dirty) {
          const vault = read.get(path)?.content
          const base = editBase.get(path)
          const local = notes.get(path)?.content
          if (vault === undefined || local === undefined || live.saving.has(path)) continue
          if (before.saveLanded.get(path) !== saveLanded.get(path)) continue
          // No copy where this reader may make none: the text waits in the note.
          if (vault !== base && vault !== local && !isDenied(adapter, path)) diverged.push({ path, vault, local })
        }
        kept = new Set([...live.dirty].filter((path) => notes.has(path)))
        // The listing the same way: an attachment added, moved or removed
        // while the vault was read is as the store now has it.
        const listedBefore = new Map(before.attachments.map((file) => [file.path, file]))
        const listedNow = new Map(live.attachments.map((file) => [file.path, file]))
        const listing = new Map(attachments.map((file) => [file.path, file]))
        for (const path of new Set([...listedBefore.keys(), ...listedNow.keys()])) {
          if (listedBefore.get(path) === listedNow.get(path)) continue
          const file = listedNow.get(path)
          if (file) listing.set(path, file)
          else listing.delete(path)
        }
        for (const path of [...listing.keys()]) if (heardOf(path) && !listedNow.has(path)) listing.delete(path)
        attachments.splice(0, attachments.length, ...[...listing.values()].sort((a, b) => a.path.localeCompare(b.path)))
      } else {
        // Edits the outgoing vault could not take — it is out of reach, or
        // has stopped accepting this device — are all that is left of them.
        // Most often this is the same vault reached another way: the PC's LAN
        // address after its Tailscale one dropped, or a sign-in made again.
        // Publishing the new vault with nothing unsaved threw them away after
        // the reader had been told their notes were safe. Into any other
        // vault none of them goes: it may be somebody else's to read, and a
        // `README.md` in both is no reason to think they are one.
        const live = get()
        const stranded = live.adapter
          ? [...live.dirty].flatMap((path) => {
              const note = live.notes.get(path)
              return note ? [{ path, note, base: editBase.get(path) }] : []
            })
          : []
        // The files edited as text go by the same rule: to the same vault they
        // are taken along by `documentsFollow` below.
        if (live.adapter && (!same || live.adapter !== outgoing)) lost.push(...leaveVault(live.adapter))
        editBase.clear()
        passedOver.clear()
        onlyCopies.clear()
        maybeSaved.clear()
        madeAgain.clear()
        localRenames.clear()
        namedBy.clear()
        localDeletes.clear()
        for (const { path, note, base } of stranded) {
          const vault = notes.get(path)?.content
          // Another vault's: it is offered as a download below rather than
          // written into this one.
          if (!same || get().adapter !== outgoing) {
            lost.push({ path, text: toFileText(note) })
            continue
          }
          if (vault === note.content) continue
          if (vault === undefined || vault === base || isDenied(adapter, path)) {
            // The very version the edit was made on, or a note this vault does
            // not have: made here while it was out of reach, or deleted
            // elsewhere, which the save finds out. The edit carries on,
            // unsaved, and is saved to this vault; or stays unsaved, when this
            // reader may not change the note any more.
            notes.set(path, note)
            kept.add(path)
            if (base !== undefined) editBase.set(path, base)
          } else {
            // Changed since: the edit becomes a copy once this is published.
            diverged.push({ path, vault, local: note.content })
          }
        }
      }

      if (!reloading) openPublished = asked
      const index = buildIndex(notes)
      clearPendingIndex()
      // Remember the kind so the next load reopens this vault instead of
      // dropping the reader back into the demo with their notes seemingly gone.
      // A fallback never overwrites the choice: one revoked folder permission
      // must not cost the reader their vault for good.
      const lists = reloading ? get().listsOf : listsFor(adapter, options.remember !== false)
      const sameLists = lists[0] === get().listsOf[0]
      const isAsLeft = opened !== null && opened.of === lists[0]
      if (options.remember !== false) saveJSON(LAST_VAULT_KEY, { kind: adapter.kind })
      const left = get().adapter
      if (left && left !== adapter) letGo(left)
      const there = new Set([...attachments, ...unsavedDocuments()].map((file) => file.path))
      set((s) => ({
        adapter,
        vaultName: adapter.name,
        // Everything the page keeps by a note's path alone ends with the vault
        // it was about; what was searched for is nobody else's to read.
        vaultEpoch: reloading || same ? s.vaultEpoch : s.vaultEpoch + 1,
        changesFocus: reloading || same ? s.changesFocus : null,
        waitingCount: reloading || same ? s.waitingCount : 0,
        searchQuery: reloading || (same && sameLists) ? s.searchQuery : '',
        listsOf: lists,
        starred: sameLists ? s.starred : loadVaultList('starred', lists),
        notes,
        attachments,
        index,
        loading: false,
        loadingProgress: null,
        dirty: kept,
        // A save the outgoing vault has still not answered is no longer this
        // store's business (see saveNote).
        saving: reloading ? s.saving : new Set<NotePath>(),
        // A tab left on a note this vault does not have keeps rendering the
        // previous vault's text and silently swallows every keystroke, so it
        // goes back to being an empty tab. So does one on a file that is not
        // here, unless there is unsaved text in it that belongs to this vault.
        ...(isAsLeft && { activePaneId: opened.activePaneId }),
        panes: (isAsLeft ? opened : s).panes.map((pane) => ({
          ...pane,
          tabs: pane.tabs.map((tab) => {
            if (tab.path === null) return tab
            // The name of a folder this reader has nothing in is not theirs to see.
            if (tab.kind === 'table' && isFolder(tab.path, [...notes.keys(), ...there])) return tab
            if (tab.kind === 'note') return notes.has(tab.path) ? tab : { ...tab, path: null }
            return there.has(tab.path) ? tab : retarget(tab, 'note', null, 'edit')
          }),
        })),
        recent: s.recent.filter((path) => notes.has(path)),
        revision: s.revision + 1,
      }))

      // Follow the vault's change feed, if it has one. Backends without a
      // `watch` simply never report outside changes. A reload keeps the feed
      // it has: unsubscribing closes the sync adapter's stream, and whatever
      // another device saved before the new one opened was never heard of.
      if (!reloading || !detachVaultWatch) {
        detachVaultWatch?.()
        detachVaultWatch =
          adapter.watch?.((change) => {
            void get().applyVaultChange(change)
          }) ?? null
        detachAccessWatch?.()
        lockedText.clear()
        detachAccessWatch = watchAccess(adapter, () => rightsChanged(adapter))
      }

      // An edit the vault moved on from goes into a copy, and the rest are
      // saved against the version they were made on.
      for (const { path, vault, local } of diverged) keepAsCopy(path, local, { server: vault })
      for (const path of unsettled) void get().applyVaultChange({ type: 'upsert', path })
      documentsFollow(adapter)
      if (get().dirty.size > 0) void Promise.all([...get().dirty].map((path) => get().saveNote(path)))
      if (left && lost.length > 0) void reportLost(left, lost)

      // Land on a sensible first note when nothing is open yet.
      const state = get()
      const pane = state.panes.find((p) => p.id === state.activePaneId)
      const activeTab = pane?.tabs.find((t) => t.id === pane.activeTabId)
      if ((!activeTab || (activeTab.kind === 'note' && !activeTab.path)) && notes.size > 0) {
        const home =
          [...notes.keys()].find((p) => /^(readme|home|index|welcome|start here)\.md$/i.test(p)) ??
          [...notes.keys()].sort()[0]!
        get().openPath(home)
      }
      return null
    } catch (error) {
      // The load failed: leave the vault that is open exactly as it was, down
      // to its adapter, rather than running on with a half-swapped store.
      const failure = error instanceof Error ? error : new Error(String(error))
      set({ loading: false, loadingProgress: null, error: failure.message })
      if (get().adapter !== adapter) letGo(adapter)
      return failure
    }
  },

  async reloadVault() {
    const adapter = get().adapter
    if (adapter) await get().openVault(adapter)
  },

  async applyVaultChange(change) {
    const { adapter } = get()
    if (!adapter) return

    // The backend's credential was refused while it was only listening — a
    // sign-in ended from another device, a password changed. Said the way a
    // refused credential is said everywhere else, with where to sign in
    // again; nothing in the vault changed, and nothing here is touched.
    if (change.type === 'refused') {
      get().pushToast(reconnectFailure(new RemoteRefused(change.message ?? 'The server no longer accepts this device.')), 'error')
      // And the vault stops being followed: nothing more will arrive on this
      // credential, and the notes on screen are what the server last said.
      // Signing in again opens the vault afresh, with a feed of its own.
      detachVaultWatch?.()
      detachVaultWatch = null
      return
    }

    // What could not be saved while the backend was away goes out now, rather
    // than waiting for the note to be typed in again.
    if (change.type === 'reachable') {
      for (const path of passedOver) readPassedOver(path)
      await Promise.all([get().saveAll(), documentChanged(change)])
      return
    }

    noteNews([change.from, change.to, change.path])
    const pending = [change.from, change.to, change.path].flatMap((name) =>
      name === undefined ? [] : [localRenames.get(name) ?? [], localDeletes.get(name) ?? []].flat(),
    )
    if (pending.length > 0) {
      await Promise.all(pending)
      if (get().adapter !== adapter) return
    }
    // Whether this came before the change here or after it, only the vault can
    // say now. A note that is where this says it left was put there since.
    const gone = change.type === 'rename' ? change.from : change.type === 'remove' ? change.path : undefined
    if (pending.length > 0 && gone !== undefined) {
      const there = await (isNotePath(gone)
        ? readVault(adapter, gone)
        : adapter.exists(gone).then((exists) => (exists ? '' : null))
      ).catch(() => undefined)
      if (get().adapter !== adapter) return
      if (there !== null) {
        for (const path of [gone, change.to]) {
          if (path === undefined) continue
          if (isNotePath(path)) void get().applyVaultChange({ type: 'upsert', path })
          else void lookFor(adapter, path, true)
        }
        return
      }
    }
    // Saved elsewhere just before it was renamed or deleted here: it would be
    // listed again under a name it no longer has. A note is read, and a read
    // says so by itself.
    if (pending.length > 0 && change.type === 'upsert' && change.path !== undefined && !isNotePath(change.path)) {
      return lookFor(adapter, change.path, true)
    }

    if (change.type === 'rename' && change.from && change.to) {
      const from = change.from
      const to = change.to
      if (isNotePath(from) !== isNotePath(to)) {
        // A file became a note, or a note a file: one goes and another comes.
        await get().applyVaultChange({ type: 'remove', path: from })
        await get().applyVaultChange({ type: 'upsert', path: to })
        return
      }
      if (!isNotePath(from)) {
        // An attachment moved: its entry in the listing moves with it, and so
        // do its tabs and what is unsaved in it.
        set((s) => fileMoved(s, from, to))
        documentRenamed(from, to)
        return
      }
      // Another note already has the new name here, with text in it the vault
      // has never seen: made while the server was out of reach, most often.
      // The renamed note took its place and that text was gone, or, when this
      // device did not have the renamed note, it was saved over it. It
      // becomes a conflict copy first.
      const unsaved = get().dirty.has(to) ? get().notes.get(to)?.content : undefined
      if (unsaved !== undefined && unsaved !== get().notes.get(from)?.content) keepAsCopy(to, unsaved)

      outdateReads(from)
      // An autosave armed for the old name would find no note there and do
      // nothing; re-arm it for the new one so an unsaved edit still lands.
      const timer = saveTimers.get(from)
      if (timer) {
        clearTimeout(timer)
        saveTimers.delete(from)
      }
      set((s) => {
        const note = s.notes.get(from)
        if (!note) return {}
        const notes = new Map(s.notes)
        notes.delete(from)
        // The note moves with whatever is unsaved in it: the other device
        // renamed the file, it did not see this device's edit, and that edit
        // has to be written under the new name or saveAll and the unload
        // flush — which look up notes by their dirty path — will never find it.
        notes.set(to, makeNote(to, note.content, note.mtime, note.lineEnding))
        const dirty = new Set(s.dirty)
        if (dirty.delete(from)) dirty.add(to)
        const base = editBase.get(from)
        editBase.delete(from)
        if (base !== undefined) editBase.set(to, base)
        for (const marks of [passedOver, maybeSaved]) if (marks.delete(from)) marks.add(to)
        // A write still in flight for the old name finishes as a write to the
        // old name: it clears its own flag there, and saveNote (below) raises
        // its own for the new one. Moving the flag would leave it raised for
        // good, with the tab marked and the status bar saying "Saving…".
        const saving = new Set(s.saving)
        saving.delete(from)
        const starred = s.starred.map((path) => (path === from ? to : path))
        // What renameNote does; a remote rename must not leave the persisted
        // list pointing at a name that no longer exists.
        saveVaultList('starred', s.listsOf, starred)
        return {
          notes,
          index: buildIndex(notes),
          dirty,
          saving,
          starred,
          recent: s.recent.map((path) => (path === from ? to : path)),
          panes: s.panes.map((pane) => ({
            ...pane,
            tabs: pane.tabs.map((tab) => (tab.path === from ? { ...tab, path: to } : tab)),
          })),
          renamed: { from, to, seq: (s.renamed?.seq ?? 0) + 1 },
          revision: s.revision + 1,
        }
      })
      if (get().dirty.has(to)) {
        // And read after that save, which may find nothing to send.
        passedOver.add(to)
        leftHere.set(from, saveSequence.get(from) ?? 0)
        void get().saveNote(to)
      }
      // Otherwise the new name is read. The text moved here is what this
      // device last had, and that may not be what was renamed: an edit saved
      // just before the rename, whose read was still on its way, finds the
      // old name empty and is dropped, and nothing else would read the new
      // name again. And a note this device never got at all — its read failed,
      // or it was made and renamed before that read landed — has nothing to
      // move and only appears by being read.
      else void get().applyVaultChange({ type: 'upsert', path: to })
      return
    }

    const path = change.path
    if (!path) return

    // Never let another device's change overwrite work this one has not saved.
    // The unsaved version stays; the reader is told, and their next save goes
    // through the conflict path rather than silently losing either side.
    if (get().dirty.has(path)) {
      passedOver.add(path)
      // It cannot be saved, whatever was done to the note; that has been said.
      if (isDenied(adapter, path)) return
      // A save on its way settles it by itself, one way or the other.
      if (!get().saving.has(path)) {
        get().pushToast(`"${basename(path)}" also changed elsewhere. Your unsaved version is still here.`, 'info')
      }
      return
    }
    passedOver.delete(path)

    // Takes its place among the reads of the note: one that was on its way
    // before this is older news.
    if (change.type === 'remove') {
      outdateReads(path)
      // Only a note with nothing unsaved gets here (the guard above), so there
      // is no flag and no armed autosave to clean up — a write still in flight
      // for it will notice the note is gone and take its own file away again.
      if (!get().notes.has(path)) {
        // An attachment is only an entry in the listing. Its tabs go, but not
        // one with unsaved text in it: that is in no other place.
        const unsaved = unsavedDocuments().some((document) => document.path === path)
        set((s) => {
          const wasHere = s.attachments.some((file) => file.path === path)
          const attachments = wasHere ? s.attachments.filter((file) => file.path !== path) : s.attachments
          const left = wasHere ? [...s.notes.keys(), ...attachments.map((file) => file.path)] : [path]
          return {
            attachments,
            panes: unsaved ? s.panes : s.panes.map((pane) => closeTablesFor(closeTabsFor(pane, path), path, left)),
          }
        })
        await documentChanged(change)
        return
      }
      set((s) => {
        const notes = new Map(s.notes)
        notes.delete(path)
        const attachments = s.attachments.filter((file) => file.path !== path)
        const left = [...notes.keys(), ...attachments.map((file) => file.path)]
        return {
          notes,
          ...whenArrived(notes),
          attachments,
          // A tab left on a note that no longer exists keeps rendering it and
          // swallows every keystroke — there is no note to put them in. Blank
          // it, as deleteNote and openVault do. The table of its folder goes with
          // the last one: this may be how a folder is taken away from this reader.
          panes: s.panes.map((pane) => closeTablesFor(closeTabsFor(pane, path), path, left)),
          recent: s.recent.filter((p) => p !== path),
          revision: s.revision + 1,
        }
      })
      return
    }

    if (!path.toLowerCase().endsWith('.md')) {
      // An attachment: its entry in the listing is all that changes, and the
      // bytes are fetched on demand. Nothing else is touched — not the notes,
      // not what is unsaved, not the change feed. This used to reload the
      // whole vault, so one image pasted on any device made every other one
      // download every note again, throw away whatever was typed meanwhile,
      // and close and reopen its feed. Nor is the vault listed again: for the
      // sync adapter a listing takes every note's current version as seen,
      // and a note with unsaved edits would then be saved over whatever
      // another device did to it.
      set((s) => {
        const existing = s.attachments.find((file) => file.path === path)
        const entry: VaultFile = { ...(existing ?? toVaultFile(path, 0, 0)), path, mtime: Date.now() }
        const attachments = [...s.attachments.filter((file) => file.path !== path), entry].sort((a, b) =>
          a.path.localeCompare(b.path),
        )
        return { attachments }
      })
      await documentChanged({ type: 'upsert', path })
      return
    }

    const sequence = (readSequence.get(path) ?? 0) + 1
    readSequence.set(path, sequence)
    // What the note was before the read, to tell afterwards whether anything
    // here changed it while the read was on its way.
    const before = get().notes.get(path)
    let text: string | null | undefined
    let landed: number | undefined
    // Asked here once more, with nothing between the answer and its use: a save
    // that lands in that moment would be taken off the screen again.
    do {
      landed = saveLanded.get(path)
      text = await readInTurn(adapter, path).catch(() => undefined)
      if (get().adapter !== adapter) return
    } while (saveLanded.get(path) !== landed)
    // The read failed: it is made again when the vault can be reached. Nothing
    // may be heard of the note until then; what was, brought this read.
    if (text === undefined) {
      passedOver.add(path)
      return
    }
    if (text === null) {
      // Gone by the time it was read: deleted on the other device right after
      // it was saved there, or refused as a conflict here and deleted there
      // meanwhile. It goes as a remove would, which leaves a note with
      // unsaved text alone; otherwise this device keeps showing a note no
      // other has. An older read may have put it there while this one was on
      // its way. Not when a newer one is: that one settles it.
      if (readSequence.get(path) === sequence) {
        await get().applyVaultChange({ type: 'remove', path })
      }
      return
    }
    // A newer read of the note has already landed: this one is older news.
    if ((readLanded.get(path) ?? 0) > sequence) return
    readLanded.set(path, sequence)
    const content = text.replace(/\r\n?/g, '\n')
    const current = get().notes.get(path)

    if (current && get().dirty.has(path)) {
      // Typed in while the read was on its way. The adapter has just learned
      // the version it read as the one this device has seen, so the next save
      // of the typed text would be checked against it and would pass. If that
      // version is the one the edit was made on, nothing elsewhere is lost and
      // the edit simply stays. If it is not, the edit becomes a conflict copy
      // and the note shows the other device's version — what happens when the
      // edit came before the announcement, instead of the typed line being
      // replaced without a word.
      const base = editBase.get(path) ?? before?.content
      if (content === base || content === current.content) return
      if (isDenied(adapter, path)) {
        passedOver.add(path)
        return
      }
      keepAsCopy(path, current.content, { server: text })
      return
    }

    set((s) => {
      const existing = s.notes.get(path)
      if (existing?.content === content) return {}
      replacedHere.set(path, (replacedHere.get(path) ?? 0) + 1)
      const notes = new Map(s.notes)
      notes.set(path, makeNote(path, text, Date.now()))
      return { notes, ...whenArrived(notes), revision: s.revision + 1 }
    })
  },

  setNoteContent(path, content, { typed = false } = {}) {
    const state = get()
    const previous = state.notes.get(path)
    if (!previous || previous.content === content) return
    const refusal = whyNot(state.adapter, path)
    if (refusal !== null && !typed) return state.pushToast(refusal, 'error')

    const note = retypedNote(previous, content)
    const notes = new Map(state.notes)
    notes.set(path, note)
    // Only a *changed* dirty set gets a new identity. Handing out a fresh one
    // on every keystroke tells every component subscribed to it that something
    // happened, and the file explorer answers that by reconciling one row per
    // note in the vault — which is why typing used to get slower the more notes
    // you had, in notes of any size.
    const dirty = state.dirty.has(path) ? state.dirty : new Set(state.dirty).add(path)
    // The first unsaved edit: the text it is made on is what the vault holds.
    if (!state.dirty.has(path)) editBase.set(path, previous.content)
    // The notes map is published synchronously — the editor, the word count and
    // the dirty markers all read it — but the link index is not: rebuilding it
    // is O(whole vault) and typing must not pay that per keystroke. It is
    // committed on a short trailing debounce instead, and `currentIndex` hands
    // a fresh one to anyone who asks before the timer fires.
    set({ notes, dirty })
    // One exception: an edit that changes what this note contributes to the
    // index and does *not* arrive inside a typing burst in this same note is a
    // discrete action — linking a mention, a paste, a scripted edit — and costs
    // a single rebuild, so components keyed on `index` reflect it at once.
    const inBurst = indexTimer !== null && burstPath === path
    if (!inBurst && indexSignature(note) !== indexSignature(previous)) {
      pendingNotes = null
      pendingIndex = null
      set({ index: buildIndex(notes) })
    } else {
      pendingNotes = notes
      pendingIndex = null
    }
    burstPath = path
    if (indexTimer) clearTimeout(indexTimer)
    indexTimer = setTimeout(() => {
      indexTimer = null
      const latest = get()
      // A deferred parse comes due here, before the index is rebuilt from it —
      // an index built on stale `parsed` data would be wrong, not merely late.
      const settled = settleParses(latest.notes)
      if (settled !== latest.notes) {
        staleParse.clear()
        pendingNotes = null
        pendingIndex = null
        set({ notes: settled, index: buildIndex(settled) })
        return
      }
      if (pendingNotes !== latest.notes) {
        pendingNotes = null
        pendingIndex = null
        return
      }
      const index = pendingIndex ?? buildIndex(latest.notes)
      pendingNotes = null
      pendingIndex = null
      set({ index })
    }, INDEX_REBUILD_MS)

    armAutosave(path)
  },

  editNotes(edits, again = false) {
    const { notes, dirty } = get()
    const settled = settleParses(notes)
    const next = new Map(settled)
    const changed: NotePath[] = []
    for (const [path, content] of edits) {
      const previous = settled.get(path)
      if (!previous || previous.content === content || isDenied(get().adapter, path)) continue
      next.set(path, makeNote(path, content, previous.mtime, previous.lineEnding))
      if (!dirty.has(path)) editBase.set(path, previous.content)
      // Also when the text that is unsaved was made in this way itself: nothing is typed in it.
      if (again && (!dirty.has(path) || madeAgain.get(path) === previous.content)) madeAgain.set(path, content)
      changed.push(path)
    }
    if (changed.length === 0) return
    const index = buildIndex(next)
    clearPendingIndex()
    set({ notes: next, index, dirty: new Set([...dirty, ...changed]) })
    for (const path of changed) armAutosave(path)
  },

  async saveNote(path) {
    // Not before the vault has settled which name the note has.
    const renaming = localRenames.get(path)
    if (renaming) await renaming
    const deleting = localDeletes.get(path)
    if (deleting) await deleting
    // Nor before a change on its way is in the note: made on the text from
    // before it, this save would be refused, and leave a conflict copy.
    for (let sent = changeSent.get(path); sent; sent = changeSent.get(path)) await sent
    const { adapter, notes } = get()
    const note = notes.get(path)
    if (!adapter || !note || !adapter.writable) return
    // It would be refused every time. The text stays, unsaved, and the note
    // offers what can be done with it.
    if (isDenied(adapter, path)) return
    const timer = saveTimers.get(path)
    if (timer) {
      clearTimeout(timer)
      saveTimers.delete(path)
    }
    // The exact text this call is responsible for. The user can type again
    // while the write is in flight, and this write does not save that edit.
    const written = note.content
    const base = baseOf(path)
    // Nothing to save: typed and taken back again, or renamed and no more. Sent
    // all the same, it would be refused if another device has changed the note,
    // and leave a conflict copy of a text nobody typed.
    if (written === base && get().dirty.has(path) && !get().saving.has(path) && !maybeSaved.has(path)) {
      set((s) => {
        const dirty = new Set(s.dirty)
        dirty.delete(path)
        return { dirty }
      })
      editBase.delete(path)
      readPassedOver(path)
      return
    }
    // Which save this is, so two in flight for one note can tell which of them
    // landed last. A backend is free to finish them out of order.
    const sequence = (saveSequence.get(path) ?? 0) + 1
    saveSequence.set(path, sequence)
    const shown = replacedHere.get(path)
    set((s) => ({ saving: new Set(s.saving).add(path) }))
    // Only the latest save of the note takes the mark off: an older one given
    // up on says nothing about the one still on its way.
    const doneSaving = (s: AppState): Partial<AppState> => {
      if (saveSequence.get(path) !== sequence) return {}
      const saving = new Set(s.saving)
      saving.delete(path)
      return { saving }
    }
    if (get().adapter !== adapter) {
      // The vault was swapped while this save was being set up; its content
      // belongs to a vault that is no longer open.
      set(doneSaving)
      return
    }
    try {
      // Restored to the file's own line endings on the way out; the app works
      // in `\n` everywhere inside.
      await sendSave(adapter, path, toFileText(note), base)
      // Another vault was opened while this was on its way: what happened to
      // it says nothing about the notes on screen now, and the note not being
      // among them does not mean it was deleted.
      if (get().adapter !== adapter) return
      // The note was deleted while this write was in flight: the write has
      // just put the file back. Take it away again rather than resurrect it.
      // Not when another device's change took the note off the screen: that may
      // be older than this write, and then the file is the only one with it.
      if (!get().notes.has(path)) {
        if ((leftHere.get(path) ?? 0) >= sequence) {
          await adapter.remove(path, written).catch((error: unknown) => {
            if (get().adapter === adapter && !isNotFound(error)) showWritten(path, note)
          })
        } else void get().applyVaultChange({ type: 'upsert', path })
        set(doneSaving)
        return
      }
      const landedLate = (saveLanded.get(path) ?? 0) > sequence
      if (!landedLate) saveLanded.set(path, sequence)
      madeAgain.delete(path)
      set((s) => {
        const dirty = new Set(s.dirty)
        // Only this write's text is saved: anything typed since is still dirty,
        // and clearing the flag for it would defeat the unload guard.
        if (s.notes.get(path)?.content === written && !landedLate) dirty.delete(path)
        return { dirty, ...doneSaving(s) }
      })
      maybeSaved.delete(path)
      lockedText.delete(path)
      // Still marked: what is typed since is now made on the text just saved.
      if (get().dirty.has(path)) editBase.set(path, written)
      else editBase.delete(path)
      readPassedOver(path)
      // An older write that finished after a newer one has left the file
      // holding the older text. The note is still marked, and this puts the
      // newest text back on its own.
      if (landedLate) void get().saveNote(path)
      // The note was read again while this was on its way, for an earlier save
      // that was refused, and shows what the vault held before this one.
      else if (!get().dirty.has(path) && get().notes.get(path)?.content !== written) {
        void get().applyVaultChange({ type: 'upsert', path })
      }
    } catch (error) {
      if (get().adapter !== adapter) {
        // Nobody else says where the text has gone.
        if (error instanceof Error && error.name === 'RemoteConflict') get().pushToast(error.message, 'info')
        return
      }
      set(doneSaving)

      // A sync conflict is already resolved by the time it reaches here: the
      // backend kept this device's version as a separate note. Clearing the
      // unsaved flag and reloading the server's version is what stops the next
      // save from making another copy, and another after that.
      if (error instanceof Error && error.name === 'RemoteConflict') {
        const reported = (error as { conflictPath?: unknown }).conflictPath
        const copy = typeof reported === 'string' && reported !== '' ? reported : undefined
        // What the copy holds: this write's text, or that of a newer save of
        // the note that was waiting behind it.
        const held = (error as { kept?: unknown }).kept
        const kept = typeof held === 'string' ? held.replace(/\r\n?/g, '\n') : written
        maybeSaved.delete(path)
        // An earlier refused save of the note was settled meanwhile, and what
        // is typed since is typed in the other device's version.
        if (get().dirty.has(path) && replacedHere.get(path) !== shown) return
        const latest = get().notes.get(path)?.content
        if (latest === undefined) {
          // The note left this name while the refused write was on its way:
          // renamed — here, or on another device, whose rename is what the
          // server refused — or deleted here. Its text went with it, and the
          // copy only repeats it under a third name, beside a toast about an
          // edit nobody made. The copy is taken back, quietly. (A backend that
          // does not say where it put the copy cannot have it taken back, so
          // the reader is told about it instead.) Not one the reader's
          // text was moved to already: two refused saves of one text, a moment
          // apart, end up in the same copy.
          if (!copy) {
            get().pushToast(error.message, 'info')
          } else if (get().adapter === adapter && !onlyCopies.has(copy)) {
            try {
              await adapter.remove(copy, kept)
              outdateReads(copy)
              set((s) => {
                if (!s.notes.has(copy)) return {}
                const notes = new Map(s.notes)
                notes.delete(copy)
                return {
                  notes,
                  index: buildIndex(notes),
                  panes: s.panes.map((pane) => closeTabsFor(pane, copy)),
                  revision: s.revision + 1,
                }
              })
            } catch (failed) {
              // Kept after all (changed meanwhile, or the server is away): it
              // is a file in the vault, so the store shows it.
              if (get().adapter === adapter && !isNotFound(failed)) showWritten(copy, { ...note, content: kept })
            }
          }
          return
        }
        // Still marked as well: a text replaced by the store itself — the
        // other device's version, loaded when an earlier refused save of this
        // note was settled — is not something the reader typed.
        if (latest !== written && get().dirty.has(path)) {
          // The reader kept typing while the refused write was on its way. The
          // latest text belongs to this device's copy, not to the note: left
          // here, unsaved, it would be saved over the other device's version
          // once this device had read it, or refused into a copy of its own
          // every time. It goes to the copy, and the reader's tabs go with it,
          // so they keep typing in their own text; the note shows the other
          // device's version again.
          keepAsCopy(path, latest, { copy, copyBase: copy === undefined ? undefined : kept, message: error.message })
          await get().applyVaultChange({ type: 'upsert', path })
          return
        }
        // Of no use to anyone: whoever made this text makes it again.
        if (copy && madeAgain.get(path) === kept) {
          await adapter.remove(copy, kept).catch(() => {})
          void get().applyVaultChange({ type: 'remove', path: copy })
        } else {
          get().pushToast(error.message, 'info')
          if (copy) onlyCopies.add(copy)
        }
        set((s) => {
          const dirty = new Set(s.dirty)
          dirty.delete(path)
          return { dirty }
        })
        editBase.delete(path)
        await get().applyVaultChange({ type: 'upsert', path })
        return
      }

      // The rules are in the way, and the note says so where it is shown.
      if (isDenied(adapter, path)) return
      maybeSaved.add(path)
      get().pushToast(`Could not save ${path}: ${reasonOf(error, adapter, 'save')}`, 'error')
    }
  },

  async saveAll() {
    const dirty = [...get().dirty]
    await Promise.all([...dirty.map((path) => get().saveNote(path)), saveAllDocuments()])
  },

  changeNote(path, edit) {
    return asOneChange(get().adapter, inTurn(path, () => makeChange(path, edit)))
  },

  putBack(change, marks, retype) {
    return asOneChange(get().adapter, inTurn(change.path, () => makePutBack(change, marks, retype)))
  },

  createNote(path, content = '', { typed = true } = {}) {
    return asOneChange(get().adapter, makeNewNote(path, content, typed))
  },

  async createNoteFromTitle(title, folder) {
    const { vaultEpoch, settings } = get()
    const name = sanitizeFileName(title)
    const dir = folder ?? folderOfNewNotes(get())
    const path = await get().createNote(joinPath(dir, `${name}.md`), textOfNewNote(settings.defaultTemplate, name))
    if (path === null && get().vaultEpoch !== vaultEpoch) sayNotMade(name)
    // Made, and then another vault opened while it was saved: nothing to open.
    if (path === null || get().vaultEpoch !== vaultEpoch) return null
    get().openPath(path, { mode: 'edit' })
    return path
  },

  async restoreAttachments(entries) {
    const { vaultEpoch } = get()
    if (!get().adapter?.writable || entries.length === 0) return 0

    const written: VaultFile[] = []
    for (const [path, blob] of entries) {
      // The one open now: the same vault may have been connected to anew.
      const { adapter } = get()
      if (get().vaultEpoch !== vaultEpoch || !adapter || signedOutHere(adapter)) break
      const refusal = whyNotMake(adapter, path, 'files')
      if (refusal !== null) {
        get().pushToast(refusal, 'error')
        continue
      }
      try {
        await adapter.writeBinary(path, blob)
        written.push(toVaultFile(path, blob.size, Date.now()))
      } catch (error) {
        // Named, not swallowed: an attachment that did not land looks exactly
        // like one the export never had.
        get().pushToast(`Could not write ${path}: ${reasonOf(error, adapter, 'save')}`, 'error')
      }
    }
    // They are in the vault they were meant for, and not in this one's listing.
    if (written.length === 0 || get().vaultEpoch !== vaultEpoch) return written.length

    // The listing is what the preview resolves `![[diagram.png]]` against, so a
    // restored file that is not in it stays a broken image until the next load.
    set((s) => {
      const byPath = new Map(s.attachments.map((file) => [file.path, file]))
      for (const file of written) byPath.set(file.path, file)
      return { attachments: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)) }
    })
    return written.length
  },

  async attachFile(file, note) {
    const state = get()
    const folder = folderOfAttachments(state, note)
    if (!state.adapter?.writable) {
      state.pushToast(`The ${state.vaultName || 'current'} vault is read-only, so it cannot hold attachments`, 'error')
      return null
    }

    // Unique against notes as well as attachments: a bare `![[chart.png]]` is
    // resolved by name across the whole vault, so a second file with that name
    // anywhere would make which one you get a matter of sort order.
    // A name can look free here and be taken on another device this one has
    // not heard from yet; the sync backend then refuses to write over that
    // file, and the next free name is tried.
    const refused: NotePath[] = []
    for (let attempt = 0; attempt < ATTACH_ATTEMPTS; attempt += 1) {
      // Looked up again each time: a file heard of since the last attempt is
      // one the backend would now let this device replace.
      const taken = [...get().notes.keys(), ...get().attachments.map((entry) => entry.path), ...refused]
      const path = uniqueAttachmentPath(
        folder,
        attachmentName(file),
        taken,
      )
      // The one open now: the same vault may have been connected to anew.
      const adapter = get().adapter ?? state.adapter
      const refusal = whyNotMake(adapter, path, 'files')
      if (refusal !== null) {
        get().pushToast(refusal, 'error')
        return null
      }
      try {
        await adapter.writeBinary(path, file, null)
      } catch (error) {
        if (get().vaultEpoch !== state.vaultEpoch) {
          sayNotMade(attachmentName(file))
          return null
        }
        if (error instanceof Error && error.name === 'RemoteFileExists') {
          refused.push(path)
          // It is a file in the vault, so the listing shows it.
          void get().applyVaultChange({ type: 'upsert', path })
          continue
        }
        get().pushToast(`Could not write ${path}: ${reasonOf(error, adapter, 'save')}`, 'error')
        return null
      }
      if (get().vaultEpoch !== state.vaultEpoch) {
        get().pushToast(
          `${path} is in the ${state.vaultName} vault, but another vault was opened before the note could link to it.`,
          'error',
        )
        return null
      }
      set((s) => ({
        attachments: [...s.attachments.filter((entry) => entry.path !== path), toVaultFile(path, file.size, Date.now())].sort(
          (a, b) => a.path.localeCompare(b.path),
        ),
      }))
      return { path, embed: embedTextFor(path, file) }
    }
    get().pushToast(`Could not attach ${attachmentName(file)}: every name tried is taken`, 'error')
    return null
  },

  async deleteNote(path, base) {
    const { adapter, notes } = get()
    if (!notes.has(path)) return 'deleted'
    if (isDenied(adapter, path)) {
      get().pushToast(`You are not allowed to delete "${basename(path)}".`, 'error')
      return 'failed'
    }
    const isOther = (): boolean => base !== undefined && get().notes.get(path)?.content !== base
    if (isOther()) return 'changed'
    if (adapter?.writable) {
      // Remove the file first: a workspace that has forgotten a note the vault
      // still holds reads as data loss the moment the note comes back.
      let answered = (): void => {}
      const answer = new Promise<void>((resolve) => {
        answered = resolve
      })
      localDeletes.set(path, answer)
      const settle = (): void => {
        if (localDeletes.get(path) === answer) localDeletes.delete(path)
        answered()
      }
      try {
        const sent = changeSent.get(path)
        if (sent) await sent.catch(() => {})
        if (isOther()) {
          settle()
          return 'changed'
        }
        // A backend that does not compare is asked what it holds.
        if (base !== undefined && !adapter.change && (await adapter.read(path)).replace(/\r\n?/g, '\n') !== base) {
          settle()
          if (get().adapter === adapter) await get().applyVaultChange({ type: 'upsert', path })
          return 'changed'
        }
        await adapter.remove(path, baseOf(path))
        settle()
      } catch (error) {
        settle()
        // Another vault was opened meanwhile, and its note of that name stays.
        if (get().adapter !== adapter) return 'failed'
        if (error instanceof Error && error.name === 'RemoteDeleteConflict') {
          // Changed on another device since this one last saw it. The note
          // stays, and the reader sees the newer version before deciding
          // again — unless it has unsaved edits here, which are not thrown
          // away for a delete that did not happen.
          if (base === undefined) get().pushToast(error.message, 'info')
          if (!get().dirty.has(path)) await get().applyVaultChange({ type: 'upsert', path })
          return 'changed'
        }
        // Not there any more: that is what was asked for.
        if (!isNotFound(error)) {
          get().pushToast(`Could not delete ${path}: ${reasonOf(error, adapter, 'delete')}`, 'error')
          return 'failed'
        }
      }
      if (get().adapter !== adapter) return 'deleted'
    }
    // Settled before clearPendingIndex forgets who still owes a parse.
    const settled = settleParses(get().notes)
    clearPendingIndex()
    editBase.delete(path)
    // Heard of while it had unsaved text here, or still being read: what the
    // vault has under the name now may be a note somebody made anew.
    const heardOf = passedOver.delete(path) || (readSequence.get(path) ?? 0) > (readLanded.get(path) ?? 0)
    outdateReads(path)
    leftHere.set(path, saveSequence.get(path) ?? 0)
    namedBy.delete(path)
    set((s) => {
      const next = new Map(settled === notes ? s.notes : settled)
      next.delete(path)
      const dirty = new Set(s.dirty)
      dirty.delete(path)
      const starred = s.starred.filter((p) => p !== path)
      saveVaultList('starred', s.listsOf, starred)
      return {
        notes: next,
        index: buildIndex(next),
        dirty,
        starred,
        recent: s.recent.filter((p) => p !== path),
        panes: s.panes.map((pane) => closeTabsFor(pane, path)),
      }
    })
    if (base === undefined) get().pushToast(`Deleted ${path}`, 'info')
    if (heardOf) void get().applyVaultChange({ type: 'upsert', path })
    return 'deleted'
  },

  async renameNote(from, to, marks, base) {
    const state = get()
    const { adapter, notes, vaultEpoch } = state
    const note = notes.get(from)
    if (!note) return false
    const target = to.toLowerCase().endsWith('.md') ? to : `${to}.md`
    // Case-insensitively, as the explorer checks and as the disks of most
    // Macs and every Windows machine compare: `Foo.md` beside `foo.md` would
    // be one file there, and the save after the rename would write over it.
    // The note's own name in another case is the one exception.
    const wanted = target.toLowerCase()
    const refusal = whyNotMoved(adapter, from, target)
    if (refusal !== null) {
      get().pushToast(refusal, 'error')
      return false
    }
    for (const existing of notes.keys()) {
      if (existing !== from && existing.toLowerCase() === wanted) {
        get().pushToast(`A note named ${existing} already exists`, 'error')
        return false
      }
    }

    /** Where the links wait for the names of others too. */
    const later = movedTogether()
    // Every note's `parsed` must describe its `content` before a single link
    // offset is trusted. A big note mid-edit has its reparse deferred, and
    // rewriting at offsets from the previous text splices the new name into
    // whatever prose now sits there — which is how "an Old man" once became
    // "an New man" three lines from the link that actually needed changing.
    const settled = settleParses(notes)
    // Links are rewritten against the vault as it stands *before* the rename,
    // so each one can be checked for where it actually pointed — and against
    // the vault as it will stand *after*, so a rewritten link can be checked to
    // still point there. The two differ only in where this note lives.
    const before = later ? state.index : settled !== notes ? buildIndex(settled) : currentIndex(state)
    const moved = new Map(settled)
    moved.delete(from)
    moved.set(target, makeNote(target, note.content, note.mtime, note.lineEnding))
    const after = later ? before : buildIndex(moved)

    const [was, is] = [linkResolver(before), linkResolver(after)]
    const names = new Set([...namesFor(from, note.parsed.frontmatter.aliases), lastName(target)])
    const moveLinks = followRename(from, target, before, after, state.attachments, names)
    /** The notes that lead to this one, and not only to another whose name it takes. */
    const leading = new Set<NotePath>()
    const lost = new Map<NotePath, number>()
    /** The text of a note as it stood before, with its links following the rename. */
    const relinked = (current: Note): string => {
      if (later) return current.content
      const { text, led, lost: many } = moveLinks(current, current.path === from ? target : current.path)
      if (led) leading.add(current.path)
      lost.set(current.path, many)
      return isTaskNote(current) ? renameInTask(text, current.path, from, target, was, is) : text
    }
    const linksHere = (current: Note): boolean => isTaskNote(current) || leading.has(current.path)

    const newName = basename(target)
    const next = new Map<NotePath, Note>()
    const rewritten: NotePath[] = []
    /** Those that follow once the vault has made the rename (`followInTask`). */
    const tasks: OwedLinks[] = []
    /** How many have such a link and are not this reader's to change. */
    let left = 0
    /** And how many had a name that finds this note now, and meant another. */
    let misled = 0
    let isAllHere = true
    const follows = (current: Note): boolean => adapter?.writable === true && isTaskNote(current)

    for (const [path, current] of settled) {
      if (path === from) continue
      const updated = relinked(current)
      if (updated !== current.content && isDenied(adapter, path)) {
        next.set(path, current)
        if (linksHere(current)) left += 1
        else misled += 1
      } else if (updated !== current.content && follows(current)) {
        next.set(path, current)
        tasks.push({ was: path, path })
      } else if (updated !== current.content) {
        next.set(path, makeNote(path, updated, current.mtime, current.lineEnding))
        rewritten.push(path)
        isAllHere &&= linksHere(current)
      } else {
        next.set(path, current)
      }
    }
    const own = settled.get(from) ?? note
    let ownText = relinked(own)
    if (ownText !== own.content && follows(own)) {
      ownText = own.content
      tasks.push({ was: from, path: target })
    }
    next.set(target, makeNote(target, ownText, note.mtime, note.lineEnding))

    const index = buildIndex(next)
    clearPendingIndex()
    // What the moved and rewritten notes' unsaved edits are made on: the file
    // moves with the text it held, and a note whose link is rewritten was
    // saved as it stood until now.
    const movedBase = state.dirty.has(from) ? editBase.get(from) : note.content
    editBase.delete(from)
    if (movedBase !== undefined) editBase.set(target, movedBase)
    for (const marks of [passedOver, maybeSaved]) if (marks.delete(from)) marks.add(target)
    for (const name of [from, target]) outdateReads(name)
    leftHere.set(from, saveSequence.get(from) ?? 0)
    namedBy.delete(from)
    for (const path of rewritten) if (!state.dirty.has(path)) editBase.set(path, settled.get(path)!.content)
    set((s) => {
      const dirty = new Set(s.dirty)
      dirty.delete(from)
      dirty.add(target)
      rewritten.forEach((p) => dirty.add(p))
      const starred = s.starred.map((p) => (p === from ? target : p))
      saveVaultList('starred', s.listsOf, starred)
      return {
        notes: next,
        index,
        dirty,
        starred,
        recent: s.recent.map((p) => (p === from ? target : p)),
        panes: s.panes.map((pane) => ({
          ...pane,
          tabs: pane.tabs.map((tab) => (tab.path === from ? { ...tab, path: target } : tab)),
        })),
        renamed: { from, to: target, seq: (s.renamed?.seq ?? 0) + 1 },
        revision: s.revision + 1,
      }
    })

    owedLinksFollow(from, target)
    for (const owed of tasks) owedLinks.add(owed)
    const noneOwed = (): void => tasks.forEach((owed) => owedLinks.delete(owed))

    /** Have every task follow, once the vault has made the rename. */
    const tasksFollow = async (): Promise<void> => {
      if (get().vaultEpoch === vaultEpoch) {
        await Promise.all(tasks.map((owed) => followInTask(owed, (text) => relinked(makeNote(owed.was, text, 0)))))
      }
      noneOwed()
    }

    if (adapter?.writable) {
      let answered = (): void => {}
      const answer = new Promise<void>((resolve) => {
        answered = resolve
      })
      for (const name of [from, target]) localRenames.set(name, answer)
      namedBy.set(target, answer)
      const settle = (): void => {
        for (const name of [from, target]) if (localRenames.get(name) === answer) localRenames.delete(name)
        answered()
      }
      try {
        const sent = changeSent.get(from)
        if (sent) await sent.catch(() => {})
        await moveFile(adapter, from, target, marks, base)
        settle()
        sayMoved(from, target, vaultEpoch)
        if (get().vaultEpoch === vaultEpoch) later?.push({ from, to: target, joined: false })
        if (get().adapter !== adapter) {
          await tasksFollow()
          return true
        }
        // The file moved with whatever another device had put in it that this
        // one has not heard of, or could not find under the old name any more.
        passedOver.add(target)
      } catch (error) {
        noneOwed()
        // Given up on after another vault was opened: the note of this name
        // on screen now is that vault's.
        if (get().adapter !== adapter) {
          settle()
          return false
        }
        // The vault kept the old name — most often because the new one was
        // taken on another device this one has not heard from yet. Left as
        // it was, the store showed the note under a name that belongs to
        // somebody else's note, unsaved, with every link rewritten to it, and
        // the next save went to that other note.
        if (namedBy.get(target) === answer) {
          undoRename({ from, target, moved: ownText, original: note.content, wasDirty: state.dirty.has(from) })
        }
        undoRewrites(rewritten, next, settled)
        settle()
        // What took the name is a note in the vault, so it is shown; and the
        // old name may not be there any more, or hold something newer.
        for (const path of [target, from]) void get().applyVaultChange({ type: 'upsert', path })
        if (base) throw error
        get().pushToast(`Could not rename: ${reasonOf(error, adapter, 'rename')}`, 'error')
        return false
      }
      await Promise.all([target, ...rewritten].map((p) => get().saveNote(p)))
      await tasksFollow()
    } else later?.push({ from, to: target, joined: false })
    // That work was over before the vault had answered.
    if (later && later !== movedTogether() && get().vaultEpoch === vaultEpoch) await linksFollow([{ from, to: target, joined: false }])
    const updated = rewritten.length + tasks.filter(({ was }) => was !== from).length
    const many = (one: string): string => `${updated} ${one}${updated === 1 ? '' : 's'}`
    const done = updated === 0 ? '' : isAllHere ? `Updated ${many('link')} to ${newName}` : `Updated the links in ${many('note')}`
    const others = misled === 1 ? '1 note' : `${misled} notes`
    const undone = [
      left > 0 && stillLinking(left, from, target),
      misled > 0 && `${others} you are not allowed to change link${misled === 1 ? 's' : ''} to ${newName} now, and meant another note of that name.`,
      ledAstray(lost),
    ].filter(Boolean)
    if (undone.length > 0) get().pushToast([done && `${done}.`, ...undone].filter(Boolean).join(' '), 'info')
    else if (updated > 0) get().pushToast(done, 'success')
    return true
  },

  async renameFile(from, to, marks, base) {
    const { adapter, attachments, notes, vaultEpoch } = get()
    if (from === to) return true
    if (isNotePath(to) || !adapter?.writable) {
      const why = adapter?.writable ? 'a file that is not a note cannot become one.' : 'this vault is read-only.'
      get().pushToast(`Could not rename: ${why}`, 'error')
      return false
    }
    const refusal = whyNotMoved(adapter, from, to)
    if (refusal !== null) {
      get().pushToast(refusal, 'error')
      return false
    }
    const wanted = to.toLowerCase()
    const taken = [...attachments.map((file) => file.path), ...notes.keys()].find(
      (path) => path !== from && path.toLowerCase() === wanted,
    )
    if (taken !== undefined) {
      get().pushToast(`A file named ${taken} already exists`, 'error')
      return false
    }
    // Whatever is heard of either name, and every save under one of them,
    // waits for the answer.
    const settle = nameUnderway(localRenames, [from, to])
    try {
      // A save on its way to the old name would put the file back there.
      await documentAtRest(from)
      await moveFile(adapter, from, to, marks, base)
    } catch (error) {
      settle()
      if (get().vaultEpoch !== vaultEpoch) return false
      if (!base) get().pushToast(`Could not rename: ${reasonOf(error, adapter, 'rename')}`, 'error')
      // What took the new name is a file in the vault, so the listing shows
      // it. And the old name may be free already, of which this may be the
      // only word.
      await Promise.all([lookFor(adapter, to), lookFor(adapter, from)])
      if (base) throw error
      return false
    }
    // Another vault was opened meanwhile: the file has its name there, and nothing here has.
    if (get().vaultEpoch !== vaultEpoch) {
      settle()
      return true
    }
    const before = get().attachments
    set((s) => fileMoved(s, from, to))
    documentRenamed(from, to)
    settle()
    sayMoved(from, to, vaultEpoch)
    const later = movedTogether()
    if (later) {
      later.push({ from, to, joined: false })
      return true
    }

    // The links to it, in the notes as they are now.
    const edits = new Map<NotePath, string>()
    let left = 0
    const settled = settleParses(get().notes)
    const index = settled === get().notes ? currentIndex(get()) : buildIndex(settled)
    for (const [path, note] of settled) {
      const text = rewriteFileLinks(note, from, to, before, get().attachments, index)
      if (text === note.content) continue
      if (isDenied(get().adapter, path)) left += 1
      else edits.set(path, text)
    }
    if (edits.size > 0) {
      get().editNotes(edits)
      await Promise.all([...edits.keys()].map((path) => get().saveNote(path)))
      get().pushToast(`Updated the links to ${fileName(to)} in ${edits.size} note${edits.size === 1 ? '' : 's'}`, 'success')
    }
    if (left > 0) get().pushToast(stillLinking(left, from, to), 'info')
    return true
  },

  async moveTogether(work, own) {
    const { vaultEpoch } = get()
    /** Those of an earlier one may still be on their way. */
    const allUntilNow = (): Promise<unknown> => Promise.all([...unfollowed].filter(({ epoch }) => epoch === vaultEpoch).map(({ followed }) => followed))
    if (together && movedTogether()) {
      together.own ??= own
      const mine = work()
      together.within.push(mine)
      await mine
      return { followed: allUntilNow() }
    }
    const moves: Move[] = []
    let isOver = (): void => {}
    const mine: NonNullable<typeof together> = { epoch: vaultEpoch, moves, over: new Promise<void>((resolve) => (isOver = resolve)), within: [], own }
    together = mine
    let haveFollowed = (): void => {}
    const links = { epoch: vaultEpoch, followed: new Promise<void>((resolve) => (haveFollowed = resolve)) }
    unfollowed.add(links)
    let followed: Promise<unknown> = links.followed
    try {
      await work()
    } finally {
      // More may be begun while these are waited for.
      for (const one of mine.within) await one.catch(() => {})
      // Another vault may have begun one of its own meanwhile.
      if (together === mine) together = null
      isOver()
      followed = allUntilNow()
      try {
        if (get().vaultEpoch === vaultEpoch) await linksFollow(moves, mine.own)
      } finally {
        unfollowed.delete(links)
        haveFollowed()
      }
    }
    return { followed }
  },

  async deleteFile(path, base) {
    const { adapter, vaultEpoch } = get()
    if (isDenied(adapter, path)) {
      get().pushToast(`You are not allowed to delete "${plainName(path)}".`, 'error')
      return false
    }
    if (!adapter?.writable) {
      get().pushToast(`Could not delete ${path}: this vault is read-only.`, 'error')
      return false
    }
    const settle = nameUnderway(localDeletes, [path])
    const before = documentAt(path)?.outside
    // Held on to until this is over: a document nobody has open is forgotten
    // with its last save, and with it what the file held.
    const letGo = before === undefined ? undefined : openDocument(path)
    try {
      // A save sent behind the delete would put the file back.
      await documentAtRest(path)
      // That save, or a read, brought another device's text: not what the
      // reader asked to delete.
      const now = documentAt(path)?.outside
      if (before !== undefined && now !== undefined && now !== before) {
        settle()
        if (get().vaultEpoch === vaultEpoch) {
          get().pushToast(`"${plainName(path)}" changed on another device, so it was not deleted.`, 'info')
        }
        return false
      }
      await adapter.remove(path, base ?? documentBase(path))
    } catch (error) {
      if (!isNotFound(error)) {
        settle()
        if (get().vaultEpoch !== vaultEpoch) return false
        if (error instanceof Error && error.name === 'RemoteDeleteConflict') {
          // Changed on another device since: the reader sees that before deciding again.
          get().pushToast(error.message, 'info')
          void get().applyVaultChange({ type: 'upsert', path })
        } else get().pushToast(`Could not delete ${path}: ${reasonOf(error, adapter, 'delete')}`, 'error')
        return false
      }
    } finally {
      letGo?.()
    }
    if (get().vaultEpoch === vaultEpoch) {
      documentDeleted(path)
      set((s) => ({
        attachments: s.attachments.filter((file) => file.path !== path),
        panes: s.panes.map((pane) => closeTabsFor(pane, path)),
      }))
      get().pushToast(`Deleted ${path}`, 'info')
    }
    settle()
    return true
  },

  createTextFile(path, text) {
    // A note is made the way notes are, with its place in the index.
    if (isNotePath(path)) return get().createNote(path, text)
    return asOneChange(get().adapter, makeNewFile(path, text))
  },

  createTask(task) {
    const { adapter, notes } = get()
    const folder = taskFolder(notes)
    const named = (taken: (candidate: NotePath) => boolean): NotePath | null => taskPath(folder, task.title, taken)
    const text = newTask({ ...task, by: personName(adapter), now: Date.now() })
    return asOneChange(adapter, makeNewFile(named(() => false)!, text, named))
  },

  async openDailyNote() {
    const { settings, notes, vaultEpoch, adapter } = get()
    const name = formatDate(settings.dailyNoteFormat, new Date())
    const path = joinPath(settings.dailyNoteFolder, `${name}.md`)
    if (notes.has(path)) {
      get().openPath(path)
      return
    }
    // Today's note may exist on disk without the store having heard of it —
    // written by another program, or by this app on another device before the
    // change feed caught up. That note is opened, not written over.
    if (adapter && (await adapter.exists(path).catch(() => false))) {
      try {
        const content = await adapter.read(path)
        if (get().vaultEpoch !== vaultEpoch) return sayNotMade(name)
        // The same vault, connected to anew meanwhile: looked for in what it holds now.
        if (get().adapter !== adapter) return get().openDailyNote()
        set((s) => {
          const next = new Map(s.notes)
          next.set(path, makeNote(path, content, Date.now()))
          return { notes: next, index: buildIndex(next), revision: s.revision + 1 }
        })
        get().openPath(path)
        return
      } catch {
        // Fall through: if it cannot be read, creating it is the next best thing.
      }
    }
    if (get().vaultEpoch !== vaultEpoch) return sayNotMade(name)
    if (get().adapter !== adapter) return get().openDailyNote()
    const made = await get().createNote(path, textOfNewNote(settings.dailyNoteTemplate, name))
    if (get().vaultEpoch !== vaultEpoch) return made === null ? sayNotMade(name) : undefined
    if (made === null) return
    get().openPath(path, { mode: 'edit' })
  },

  /* ------------------------------------------------------------------ */

  openPath(path, options = {}) {
    set((state) => {
      const paneId = options.paneId ?? state.activePaneId
      const panes = state.panes.map((pane) => {
        if (pane.id !== paneId) return pane
        const existing = pane.tabs.find((tab) => tab.kind === 'note' && tab.path === path)
        if (existing) {
          return {
            ...pane,
            activeTabId: existing.id,
            tabs: options.mode ? pane.tabs.map((t) => (t.id === existing.id ? { ...t, mode: options.mode! } : t)) : pane.tabs,
          }
        }
        const active = pane.tabs.find((tab) => tab.id === pane.activeTabId)
        // A graph or search tab carries a placeholder mode; inheriting it would
        // drop the reader into preview when they click through from the graph.
        // Take the mode from a real note tab instead, and fall back to editing.
        const inherited =
          active?.kind === 'note' ? active.mode : pane.tabs.find((tab) => tab.kind === 'note')?.mode
        const { defaultView } = state.settings
        const mode = options.mode ?? (defaultView === 'last' ? inherited : defaultView) ?? 'edit'
        if (!options.newTab && active && !active.pinned) {
          return {
            ...pane,
            tabs: pane.tabs.map((tab) => (tab.id === active.id ? retarget(tab, 'note', path, mode) : tab)),
          }
        }
        const tab = makeTab('note', path, mode)
        return { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id }
      })
      const recent = [path, ...state.recent.filter((p) => p !== path)].slice(0, 50)
      return { panes, activePaneId: paneId, recent }
    })
  },

  openFile(path, options = {}) {
    if (isNotePath(path)) {
      get().openPath(path, options)
      return
    }
    const kind = fileTabKind(path)
    const { subpath } = options
    set((state) => {
      const paneId = options.paneId ?? state.activePaneId
      const panes = state.panes.map((pane) => {
        if (pane.id !== paneId) return pane
        const existing = pane.tabs.find((tab) => tab.kind === kind && tab.path === path)
        if (existing) {
          // Opened without a part of it: it stays at the one the reader is at.
          const tabs = pane.tabs.map((tab) => (tab.id === existing.id && subpath !== undefined ? { ...tab, subpath } : tab))
          return { ...pane, tabs, activeTabId: existing.id }
        }
        const active = pane.tabs.find((tab) => tab.id === pane.activeTabId)
        if (!options.newTab && active && !active.pinned) {
          const tabs = pane.tabs.map((tab) => (tab.id === active.id ? retarget(tab, kind, path, 'preview', subpath) : tab))
          return { ...pane, tabs }
        }
        const tab = makeTab(kind, path, 'preview', subpath)
        return { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id }
      })
      return { panes, activePaneId: paneId }
    })
  },

  async openLink(target, fromPath, options) {
    const state = get()
    const resolved = leadOf(target, fromPath, currentIndex(state), state.attachments)
    if (resolved !== null && (state.notes.has(resolved) || resolved === fromPath)) {
      get().openPath(resolved, options)
      return
    }
    if (resolved !== null) {
      get().openFile(resolved, { ...options, subpath: options?.subpath ?? subpathOf(target, resolved) })
      return
    }
    const place = placeOfLink(target, fromPath, state)
    if (place === null) {
      state.pushToast('This link leads out of this vault.', 'info')
      return
    }
    const missing = missingFile(target)
    if (missing !== null) {
      state.pushToast(`"${missing}" is not in this vault.`, 'info')
      return
    }
    const { folder, name } = place
    const path = await get().createNote(joinPath(folder, `${name}.md`), textOfNewNote(state.settings.defaultTemplate, name))
    if (get().vaultEpoch !== state.vaultEpoch) return path === null ? sayNotMade(name) : undefined
    if (path === null) return
    get().openPath(path, { ...options, mode: 'edit' })
    get().pushToast(`Created ${path}`, 'success')
  },

  openTable(folder, options = {}) {
    set((state) => {
      const paneId = options.paneId ?? state.activePaneId
      const panes = state.panes.map((pane) => {
        if (pane.id !== paneId) return pane
        // Matched on the folder as well as the kind: two folders are two
        // tables, and reusing one for the other would look like the table
        // silently changing what it was showing.
        const existing = pane.tabs.find((tab) => tab.kind === 'table' && tab.path === folder)
        if (existing) return { ...pane, activeTabId: existing.id }
        const tab = makeTab('table', folder as NotePath, 'preview')
        return { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id }
      })
      return { panes, activePaneId: paneId }
    })
  },

  openView(kind, options = {}) {
    // A tab of one of these is about a file, and there is none here.
    if (kind === 'base' || kind === 'canvas' || kind === 'file') return
    // Nothing here can show it.
    if (!KINDS[kind]) return
    set((state) => {
      const paneId = options.paneId ?? state.activePaneId
      const panes = state.panes.map((pane) => {
        if (pane.id !== paneId) return pane
        const existing = pane.tabs.find((tab) => tab.kind === kind)
        if (existing) return { ...pane, activeTabId: existing.id }
        const tab = makeTab(kind, null, 'preview')
        return { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id }
      })
      return { panes, activePaneId: paneId }
    })
  },

  openChanges(focus) {
    set((s) => ({ changesFocus: focus ? { ...focus, seq: (s.changesFocus?.seq ?? 0) + 1 } : null }))
    get().openView('changes')
  },

  closeTab(paneId, tabId) {
    set((state) => {
      const pane = state.panes.find(({ id }) => id === paneId)
      const tab = pane?.tabs.find(({ id }) => id === tabId)
      // A pinned tab is pinned against every way of closing it, not only
      // "close others": Ctrl+W, the tab's own button, a middle click.
      if (!pane || !tab || tab.pinned) return {}
      if (pane.tabs.length === 1 && state.panes.length > 1) return closing(state, paneId)
      let left = withoutTab(pane, tabId)
      if (left.tabs.length === 0) {
        const blank = makeTab('note', null, 'edit')
        left = { ...left, tabs: [blank], activeTabId: blank.id }
      }
      return { panes: state.panes.map((one) => (one === pane ? left : one)) }
    })
  },

  closeOtherTabs(paneId, tabId) {
    set((state) => ({
      panes: state.panes.map((pane) =>
        pane.id === paneId
          ? { ...pane, tabs: pane.tabs.filter((tab) => tab.id === tabId || tab.pinned), activeTabId: tabId }
          : pane,
      ),
    }))
  },

  setActiveTab(paneId, tabId) {
    set((state) => ({
      activePaneId: paneId,
      panes: state.panes.map((pane) => (pane.id === paneId ? { ...pane, activeTabId: tabId } : pane)),
    }))
  },

  moveTab(fromPaneId, tabId, toPaneId, toIndex) {
    set((state) => {
      const tab = state.panes.find((p) => p.id === fromPaneId)?.tabs.find((t) => t.id === tabId)
      if (!tab || !state.panes.some((p) => p.id === toPaneId)) return {}
      const panes = state.panes.map((pane) => {
        const left = pane.id === fromPaneId ? withoutTab(pane, tabId) : pane
        if (pane.id !== toPaneId) return left
        const tabs = [...left.tabs]
        tabs.splice(Math.max(0, Math.min(toIndex, tabs.length)), 0, tab)
        return { ...left, tabs, activeTabId: tab.id }
      })
      const isEmpty = panes.some((pane) => pane.id === fromPaneId && pane.tabs.length === 0)
      return { panes: isEmpty ? withoutPane(panes, fromPaneId) : panes, activePaneId: toPaneId }
    })
  },

  splitTab(fromPaneId, tabId, at, side) {
    set((state) => {
      const source = state.panes.find((p) => p.id === fromPaneId)
      const tab = source?.tabs.find((t) => t.id === tabId)
      if (!source || !tab) return {}
      const pane = paneOf(tab)
      const panes = withTabSplitOff(state.panes, fromPaneId, source.tabs.length === 1, at, side, pane)
      if (!panes) return {}
      return { panes: panes.map((one) => (one.id === fromPaneId ? withoutTab(one, tabId) : one)), activePaneId: pane.id }
    })
  },

  togglePinTab(paneId, tabId) {
    set((state) => ({
      panes: state.panes.map((pane) =>
        pane.id === paneId
          ? { ...pane, tabs: pane.tabs.map((tab) => (tab.id === tabId ? { ...tab, pinned: !tab.pinned } : tab)) }
          : pane,
      ),
    }))
  },

  splitPane(side = 'right') {
    set((state) => {
      const active = state.panes.find((p) => p.id === state.activePaneId)
      const activeTab = active?.tabs.find((t) => t.id === active.activeTabId)
      const pane = paneOf(makeTab(activeTab?.kind ?? 'note', activeTab?.path ?? null, activeTab?.mode ?? 'edit', activeTab?.subpath))
      const panes = withNewPane(state.panes, state.activePaneId, side, pane)
      return panes ? { panes, activePaneId: pane.id } : {}
    })
  },

  closePane(paneId) {
    set((state) => (state.panes.length > 1 ? closing(state, paneId) : {}))
  },

  setActivePane(paneId) {
    set({ activePaneId: paneId })
  },

  setViewMode(mode) {
    const { path = null, kind } = get().activeTab() ?? {}
    // Nowhere to type in: such a note is shown to be read (`ui/Workspace.tsx`).
    const refusal = mode === 'preview' || kind !== 'note' || path === null || get().dirty.has(path) ? null : whyNot(get().adapter, path)
    if (refusal !== null) return get().pushToast(refusal, 'info')
    set((state) => ({
      panes: state.panes.map((pane) =>
        pane.id === state.activePaneId
          ? { ...pane, tabs: pane.tabs.map((tab) => (tab.id === pane.activeTabId ? { ...tab, mode } : tab)) }
          : pane,
      ),
    }))
  },

  cycleViewMode() {
    const order: ViewMode[] = ['edit', 'split', 'preview']
    const current = get().activeTab()?.mode ?? 'edit'
    get().setViewMode(order[(order.indexOf(current) + 1) % order.length]!)
  },

  /* ------------------------------------------------------------------ */

  setSidebarPanel(panel) {
    set((state) => ({ sidebarPanel: state.sidebarPanel === panel ? null : panel }))
  },

  setSidebarWidth(px) {
    set({ sidebarWidth: Math.max(180, Math.min(520, px)) })
  },

  toggleRightSidebar(open) {
    set((state) => ({ rightSidebarOpen: open ?? !state.rightSidebarOpen }))
  },

  setRightSidebarWidth(px) {
    set({ rightSidebarWidth: Math.max(220, Math.min(560, px)) })
  },

  updateSettings(patch) {
    set((state) => {
      // Another window may have changed some that this one has not heard of.
      const settings = { ...loadJSON(SETTINGS_KEY, state.settings), ...unstored, ...patch }
      unstored = saveJSON(SETTINGS_KEY, settings) ? {} : { ...unstored, ...patch }
      return { settings }
    })
  },

  setTheme(theme) {
    get().updateSettings({ theme })
  },

  setPalette(palette) {
    set({ palette })
  },

  askText(title, initial, options = {}) {
    // Only one question at a time: an unanswered one is dismissed rather than
    // left dangling, so its caller always settles.
    get().resolveDialog(null)
    return new Promise<string | null>((resolve) => {
      set({
        dialog: {
          kind: 'prompt',
          title,
          initial,
          ...options,
          resolve: (answer) => resolve(typeof answer === 'string' ? answer : null),
        },
      })
    })
  },

  askConfirm(title, options = {}) {
    get().resolveDialog(null)
    return new Promise<boolean>((resolve) => {
      set({
        dialog: {
          kind: 'confirm',
          title,
          ...options,
          resolve: (answer) => resolve(answer === true),
        },
      })
    })
  },

  resolveDialog(answer) {
    const dialog = get().dialog
    if (!dialog) return
    set({ dialog: null })
    dialog.resolve(answer)
  },

  setSearchQuery(query) {
    set({ searchQuery: query })
  },

  setHoveredPath(path) {
    set({ hoveredPath: path })
  },

  toggleStar(path) {
    set((state) => {
      const starred = state.starred.includes(path) ? state.starred.filter((p) => p !== path) : [...state.starred, path]
      saveVaultList('starred', state.listsOf, starred)
      return { starred }
    })
  },

  pushToast(message, kind = 'info') {
    // Said once while it is still on screen. A device whose sign-in has been
    // revoked fails every autosave the same way, and a reader typing a
    // paragraph pauses several times a minute — measured: five pauses, four
    // identical "sign in again" toasts stacked at once, with anything else
    // worth reading buried under them. A message that is already showing is
    // not shown again beside itself; once it has gone, it may come back.
    if (get().toasts.some((showing) => showing.message === message && showing.kind === kind)) return
    const toast: Toast = { id: newId('toast'), message, kind }
    set((state) => ({ toasts: [...state.toasts, toast] }))
    setTimeout(() => get().dismissToast(toast.id), 4000)
  },

  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }))
  },

  /* ------------------------------------------------------------------ */

  activePane() {
    const state = get()
    return state.panes.find((p) => p.id === state.activePaneId) ?? state.panes[0]!
  },

  activeTab() {
    const pane = get().activePane()
    return pane.tabs.find((t) => t.id === pane.activeTabId) ?? null
  },

  activeNote() {
    const tab = get().activeTab()
    if (!tab?.path) return null
    return get().notes.get(tab.path) ?? null
  },

  backlinksFor(path) {
    const state = get()
    return getBacklinks(path, currentIndex(state), state.notes)
  },

  outgoingFor(path) {
    const state = get()
    const edges = currentIndex(state).outgoing.get(path) ?? []
    const groups = new Map<NotePath, BacklinkGroup>()
    for (const edge of edges) {
      if (!edge.to) continue
      const group = groups.get(edge.to)
      if (group) group.edges.push(edge)
      else
        groups.set(edge.to, {
          source: edge.to,
          title: state.notes.get(edge.to)?.parsed.title ?? basename(edge.to),
          edges: [edge],
        })
    }
    return [...groups.values()]
  },
}))

// Another window of this browser changed the settings, or what was starred or searched for in the vault that is open here.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', ({ key }) => {
    const { settings, listsOf } = useAppStore.getState()
    if (key === SETTINGS_KEY) useAppStore.setState({ settings: { ...loadJSON(SETTINGS_KEY, settings), ...unstored } })
    else if (/^spacelink\.(starred|recentSearches)@/.test(key ?? '')) useAppStore.setState({ listsOf: [...listsOf], starred: loadVaultList('starred', listsOf) })
  })
}

/** Whether one of `paths` is in `folder`; the top folder is always there. */
const isFolder = (folder: string, paths: Iterable<NotePath>): boolean =>
  folder === '' || [...paths].some((path) => path.startsWith(`${folder}/`))

/** The tables of a folder that went elsewhere, with the last file in it: `path`, of which only `left` is there now. */
function closeTablesFor(pane: Pane, path: NotePath, left: Iterable<NotePath>): Pane {
  const isGone = ({ kind, path: folder }: Tab): boolean =>
    kind === 'table' && folder !== null && isFolder(folder, [path]) && !isFolder(folder, left)
  if (!pane.tabs.some(isGone)) return pane
  return { ...pane, tabs: pane.tabs.map((tab) => (isGone(tab) ? retarget(tab, 'note', null, 'edit') : tab)) }
}

function closeTabsFor(pane: Pane, path: NotePath): Pane {
  const tabs = pane.tabs.map((tab) => {
    if (!showsFile(tab, path)) return tab
    return tab.kind === 'note' ? { ...tab, path: null } : retarget(tab, 'note', null, 'edit')
  })
  return { ...pane, tabs }
}

/** The listing and the tabs once the file `from`, which is not a note, is called `to`. */
function fileMoved(s: AppState, from: NotePath, to: NotePath): Partial<AppState> {
  const file = s.attachments.find((entry) => entry.path === from)
  // One this device never had in its listing is there now all the same.
  const known = file ?? s.attachments.find((entry) => entry.path === to)
  const attachments = [
    ...s.attachments.filter((entry) => entry !== file && entry.path !== to),
    { ...toVaultFile(to, known?.size ?? 0, known?.mtime ?? Date.now()), path: to },
  ].sort((a, b) => a.path.localeCompare(b.path))
  const open = s.panes.some((pane) => pane.tabs.some((tab) => showsFile(tab, from)))
  const moved = (tab: Tab): Tab =>
    showsFile(tab, from) ? retarget(tab, fileTabKind(to), to, tab.mode, tab.subpath) : tab
  return {
    attachments,
    panes: open ? s.panes.map((pane) => ({ ...pane, tabs: pane.tabs.map(moved) })) : s.panes,
    // Though no tab shows it: a closed one may be asked for again.
    renamed: { from, to, seq: (s.renamed?.seq ?? 0) + 1 },
  }
}

type Files = readonly { path: NotePath }[]

/** What `follow` leaves in a task, as `renameInTask` sees to it. */
const LINKS_OF_TASK = ['needs', 'part_of']

/**
 * The text of a note with its links as they have to be once the file `from`,
 * which is no note, is at `to`: every link of any kind goes on leading where it did.
 */
export function rewriteFileLinks(
  note: Note,
  from: NotePath,
  to: NotePath,
  before: Files,
  after: Files,
  index: VaultIndex = emptyIndex(),
): string {
  return follow(note.content, note.path, note.path, {
    before: (target, at, isPicture) => leadOf(target, at, index, before, isPicture),
    after: (target, at, isPicture) => leadOf(target, at, index, after, isPicture),
    ends: (path) => (path === from ? to : path),
    names: new Set([lastName(from), lastName(to)]),
  }).text
}

/**
 * What gives the text of a note its links as they have to be once the note `from`
 * is at `to`: every link that led to a note or a file goes on leading to that one.
 *
 * A link that named the note that moved says its new name — whether it was
 * written as a name or as a path, in any spelling the resolver accepts:
 * `[[Foo]]`, `[[Foo.md]]`, `[[Bar/Foo]]`, `[[./Bar/Foo]]`, `[[Bar\\Foo]]`, even
 * `[[Wrong/Foo]]`, which resolves by falling back to the bare name. An alias is
 * not a name of the file, so it stays while it still finds the note. Any other
 * link is only written anew when it would lead elsewhere by now: its bare name
 * was taken by the note that moved, or the note that has it is that one, at
 * `path` now, and finds another neighbour from there.
 *
 * Only the links the parser knows are touched, which is what keeps `[[Foo]]`
 * inside a fenced code block or an inline code span verbatim.
 */
export function followRename(
  from: NotePath,
  to: NotePath,
  before: VaultIndex,
  after: VaultIndex,
  files: Files,
  names?: ReadonlySet<string>,
): (note: Note, path: NotePath) => Followed {
  const how: Follow = {
    before: (target, at, isPicture) => leadOf(target, at, before, files, isPicture),
    after: (target, at, isPicture) => leadOf(target, at, after, files, isPicture),
    ends: (path) => (path === from ? to : path),
    names,
  }
  return (note, path) => follow(note.content, note.path, path, how, isTaskNote(note) ? LINKS_OF_TASK : [])
}

/** `followRename` for one note. */
export function rewriteLinksTo(
  note: Note,
  from: NotePath,
  to: NotePath,
  before: VaultIndex,
  after: VaultIndex = before,
  path: NotePath = note.path,
): string {
  return from === to ? note.content : followRename(from, to, before, after, [])(note, path).text
}
