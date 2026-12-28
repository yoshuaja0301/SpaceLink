/**
 * SpaceLink — core domain contracts.
 *
 * Every module in `src/core`, `src/state` and `src/ui` is written against the
 * types in this file. Treat it as the single source of truth: if a shape needs
 * to change, change it here first.
 */

/** POSIX-style path relative to the vault root. No leading slash. e.g. `notes/Zettelkasten.md` */
export type NotePath = string

/** A file discovered in the vault (markdown or attachment). */
export interface VaultFile {
  path: NotePath
  /** Basename without the `.md` extension for notes, with extension for attachments. */
  name: string
  /** Lowercase extension without the dot. Empty string for extensionless files. */
  extension: string
  isMarkdown: boolean
  size: number
  /** Epoch milliseconds. */
  mtime: number
}

export interface NoteFrontmatter {
  title?: string
  tags?: string[]
  aliases?: string[]
  [key: string]: unknown
}

/** `[[Target#Heading|Alias]]` or `![[Target]]` (embed). */
export interface WikiLink {
  /** The full raw match, including brackets. */
  raw: string
  /** Link target as written, trimmed. May be empty for `[[#Heading]]` (same-note link). */
  target: string
  /** Heading fragment after `#`, if any. */
  heading?: string
  /** Block reference after `^`, if any. */
  blockId?: string
  /** Display text after `|`, if any. */
  alias?: string
  /** True when the link was written as `![[...]]`. */
  embed: boolean
  /** Character offset of `raw` within the note source. */
  start: number
  /** Exclusive end offset. */
  end: number
  /** 1-based line number in the note source. */
  line: number
}

/** A standard markdown link `[text](url)`. */
export interface MarkdownLink {
  raw: string
  text: string
  url: string
  /** True when the url points inside the vault rather than at http(s)/mailto. */
  internal: boolean
  start: number
  end: number
  line: number
}

/** An inline `#tag` occurrence. `tag` excludes the leading `#`. */
export interface TagRef {
  tag: string
  start: number
  end: number
  line: number
}

export interface HeadingRef {
  level: number
  text: string
  /** URL-safe slug used for `#heading` anchors. */
  slug: string
  start: number
  line: number
}

export interface TaskRef {
  checked: boolean
  text: string
  line: number
  /** Character offset of the `[ ]` / `[x]` marker itself. */
  start: number
}

/** Everything derived from a note's raw text by the markdown layer. */
export interface ParsedNote {
  frontmatter: NoteFrontmatter
  /** Raw YAML between the `---` fences, without the fences. Empty when absent. */
  frontmatterRaw: string
  /** Note text with the frontmatter block removed. */
  body: string
  /** Character offset at which `body` starts inside the original source. */
  bodyOffset: number
  links: WikiLink[]
  markdownLinks: MarkdownLink[]
  /** Inline `#tags` only; frontmatter tags live in `frontmatter.tags`. */
  tags: TagRef[]
  /** Inline tags plus frontmatter tags, deduped, without `#`. */
  allTags: string[]
  headings: HeadingRef[]
  tasks: TaskRef[]
  /** frontmatter.title -> first H1 -> file basename. */
  title: string
  /** First ~200 chars of prose, for previews. */
  excerpt: string
  wordCount: number
}

/** A markdown note held in memory. */
export interface Note {
  path: NotePath
  /** Basename without `.md`. */
  name: string
  /**
   * The note's text, always with `\n` line endings. Everything downstream —
   * the parser's offsets, search, the editor — assumes that.
   */
  content: string
  /**
   * How the file on disk separates its lines. The app works in `\n` internally
   * and restores this on save, so a vault written on Windows, or shared through
   * git with CRLF, is not silently rewritten by opening a note in it.
   */
  lineEnding: '\n' | '\r\n'
  mtime: number
  parsed: ParsedNote
}

/* ------------------------------------------------------------------ *
 * Link graph
 * ------------------------------------------------------------------ */

export interface LinkEdge {
  from: NotePath
  /** Resolved target, or `null` when the link points at a note that does not exist yet. */
  to: NotePath | null
  /** The target exactly as written in the source. */
  targetText: string
  embed: boolean
  /** The source line the link appears on, for backlink context. */
  context: string
  line: number
}

export interface BacklinkGroup {
  source: NotePath
  title: string
  edges: LinkEdge[]
}

/** The whole-vault link index, rebuilt whenever notes change. */
export interface VaultIndex {
  /** path -> links leaving that note. */
  outgoing: Map<NotePath, LinkEdge[]>
  /** path -> links arriving at that note. */
  incoming: Map<NotePath, LinkEdge[]>
  /** lowercased link text -> edges pointing at a note that does not exist. */
  unresolved: Map<string, LinkEdge[]>
  /** tag (without `#`) -> notes carrying it. */
  tags: Map<string, NotePath[]>
  /** lowercased basename or alias -> candidate paths (for link resolution). */
  byName: Map<string, NotePath[]>
}

export interface GraphNode {
  id: NotePath
  label: string
  /** Number of edges touching the node. */
  degree: number
  /** True for placeholder nodes created from unresolved links. */
  unresolved: boolean
  tags: string[]
  x: number
  y: number
  vx: number
  vy: number
  /** Rendered radius in canvas units. */
  radius: number
}

export interface GraphEdge {
  source: NotePath
  target: NotePath
  count: number
}

export interface GraphData {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/* ------------------------------------------------------------------ *
 * Vault storage
 * ------------------------------------------------------------------ */

export type VaultKind = 'demo' | 'browser' | 'directory' | 'remote'

/**
 * Something changing in the vault outside this client — another device saving
 * through the sync server, or an editor writing to the folder directly.
 */
export interface VaultChange {
  /**
   * `refused` is not a change to a file: the backend's credential is no longer
   * accepted — a sign-in ended from another device, a password changed, a
   * token rotated — so no further changes will arrive until the reader signs
   * in again. `message` says which, in words for the reader.
   *
   * `reachable` is not one either: the backend can be reached again after a
   * save it could not take, and what is unsaved is worth sending again.
   */
  type: 'upsert' | 'remove' | 'rename' | 'refused' | 'reachable'
  /** Set for `upsert` and `remove`. */
  path?: NotePath
  /** Set for `rename`. */
  from?: NotePath
  to?: NotePath
  /** Set for `refused`. */
  message?: string
}

/**
 * Storage backend for a vault. Implementations must be safe to call
 * concurrently and must normalise paths to POSIX form.
 */
export interface VaultAdapter {
  readonly kind: VaultKind
  /** Human readable vault name, shown in the UI. */
  readonly name: string
  /** False for read-only backends. */
  readonly writable: boolean
  list(): Promise<VaultFile[]>
  read(path: NotePath): Promise<string>
  readBinary(path: NotePath): Promise<Blob>
  /**
   * `base` is the text `content` was made on, as the vault last gave or took
   * it, and `null` for a note the vault has never held. A backend that other
   * devices write to as well refuses to replace any other text; the rest may
   * ignore it. The same for `remove`: the text the reader is throwing away.
   */
  write(path: NotePath, content: string, base?: string | null): Promise<void>
  /** `base` is `null` for a file meant to be new, whose name only looked free. */
  writeBinary(path: NotePath, data: Blob, base?: null): Promise<void>
  remove(path: NotePath, base?: string | null): Promise<void>
  rename(from: NotePath, to: NotePath): Promise<void>
  exists(path: NotePath): Promise<boolean>
  /**
   * Optional. Backends that can tell when the vault changed underneath them
   * (the sync server, for one) call `listener` and return an unsubscribe
   * function. A backend without it simply never reports outside changes.
   */
  watch?(listener: (change: VaultChange) => void): () => void
  /**
   * Optional. Every note's text in one go, for backends where reading them one
   * at a time is much worse than reading them together — a network backend
   * above all, where five thousand reads queue six deep behind the browser's
   * connection limit.
   *
   * Yields batches so a caller can show progress and stay responsive rather
   * than waiting on one enormous promise. A backend without it is read a note
   * at a time, which is the right thing for local storage.
   */
  readAll?(): AsyncIterable<ReadonlyMap<NotePath, string>>
  /**
   * Optional. Whether `other`, opened separately, is this very vault: the same
   * folder at another address, or picked again. Asked before text that could
   * not be saved to one is saved to the other. False when it cannot be told,
   * and a backend without it is never the same vault as another adapter.
   */
  sameVault?(other: VaultAdapter): Promise<boolean>
  /**
   * Optional. The backend's own id for the vault, the same at every address it
   * is reached by. This browser files its starred notes and recent searches
   * under it (`core/vaultLists.ts`).
   */
  readonly id?: string
  /**
   * Optional. One change made on a version the caller has read: the way for
   * everything that is not typing. `write` keeps what somebody typed at any
   * cost, in a conflict copy if it must; ticking a line or undoing a change
   * has nothing to keep, and is better asked again. So this never makes a
   * copy: `'changed'` means that the file is no longer that version, or that
   * the name is taken, and that nothing was done. Anything else that goes
   * wrong is thrown. For a backend without it the store reads, compares and
   * writes (`changeNote`).
   */
  change?(op: FileChange, marks?: ChangeMarks): Promise<'saved' | 'changed'>
  /** Optional. What this reader may do with a path. A backend without it allows everything. */
  accessOf?(path: NotePath): Access
  /** Optional. Every change made to the vault, and the suggestions waiting for an answer. */
  readonly history?: VaultHistory
  /** Optional. Search by meaning, done by the server. */
  readonly meaning?: VaultMeaning
}

/** `propose`: changes wait until a person has agreed to them. */
export type Access = 'none' | 'read' | 'propose' | 'write'

/** The version a change is made on: its text, `null` for "there must be no such file", or its hash. */
export type Base = string | null | { hash: string }

export type FileChange =
  | { kind: 'write'; path: NotePath; data: string | Blob; base: Base }
  | { kind: 'remove'; path: NotePath; base: Exclude<Base, null> }
  /** Without `base` it is renamed whatever it holds. */
  | { kind: 'rename'; from: NotePath; to: NotePath; base?: { hash: string } }

/** What a change was made for, so that the history can say so. Only sent to a server that keeps one. */
export interface ChangeMarks {
  /** The history entries this change takes back. */
  undo?: string[]
  /** The history entry whose text this change brings back. */
  restore?: string
  /** The suggestion this change carries out. */
  proposal?: string
  /** The reason, in the words of whoever makes the change. */
  why?: string
}

/* ------------------------------------------------------------------ *
 * History and suggestions
 * ------------------------------------------------------------------ */

/** Who made a change. Two are the same when `kind`, `via` and `id` are. */
export interface Actor {
  /** `outside`: a change made on the disk, by whatever program. */
  kind: 'person' | 'ai' | 'outside'
  id: string
  /** For people to read. */
  name: string
  via?: 'token' | 'account' | 'key' | 'app'
  /** People only: a label for the device it was made on. */
  device?: string
  /** The connection to another server it came through, by its id. Without it, it was made at this one. */
  at?: string
}

export type ChangeAction = 'create' | 'edit' | 'remove' | 'rename'

export interface ChangeEntry {
  id: string
  /** Milliseconds since 1970. */
  time: number
  action: ChangeAction
  path: NotePath
  /** The name before a rename. */
  from?: NotePath
  /** Hashes of the text before and after. */
  before?: string
  after?: string
  size?: number
  /** Why the text of that side was never kept. */
  noBefore?: 'unknown' | 'too-big'
  noAfter?: 'unknown' | 'too-big'
  actor: Actor
  /** Groups what one AI did in one sitting. */
  session?: string
  undoes?: string[]
  restores?: string
  proposal?: string
  /** The reason, as whoever made the change gave it, and the task it was made for. */
  why?: string
  task?: NotePath
  /** The person who agreed to an AI's suggestion. */
  approvedBy?: Actor
  /** The person changed the suggestion before agreeing to it. */
  edited?: boolean
  /** Saves of one person close together are one entry: until when, and how many. */
  until?: number
  saves?: number
  /** Found when SpaceLink started, so `time` is when it was noticed. */
  late?: boolean
  /** A later change that still stands took this one back. */
  undone: boolean
  /** Whether the text an undo needs can still be asked for: the one before. Always for a new or renamed file. */
  textKept: boolean
}

export interface ChangeQuery {
  /** Followed back through renames. */
  path?: NotePath
  /** An actor's id. */
  actor?: string
  kind?: Actor['kind']
  session?: string
  since?: number
  until?: number
  /** The `next` of the page before. */
  before?: string
  /** 1 to 500; 100 when left out. */
  limit?: number
}

export interface Proposal {
  id: string
  time: number
  action: ChangeAction
  path: NotePath
  from?: NotePath
  /** Hashes of the text it was made on, also of the file to rename, and of the text suggested. */
  base?: string
  after?: string
  actor: Actor
  session?: string
  /** The reason that came with it, and the task it is for. */
  why?: string
  task?: NotePath
  state: 'waiting' | 'settled'
  result?: 'accepted' | 'rejected' | 'withdrawn'
  settledAt?: number
  by?: Actor
  reason?: string
  /** The history entry it became. */
  entry?: string
}

export interface ProposalQuery {
  state?: 'waiting' | 'settled'
  path?: NotePath
  before?: string
  limit?: number
}

/** Whether changes are being kept. */
export interface HistoryState {
  working: boolean
  /** How long old versions are kept. */
  days: number
  /** Since when changes are written down, as far as the server knows. An older one does not say. */
  from?: number
  /** Why it is not working, in the server's words. */
  problem?: string
  /** Another PC on this folder has an older program, which drops old versions after its own time. Only the owner is told. */
  older?: boolean
}

/** What is told of an entry as it is written. All of it is in `list`. */
export type HistoryNews = Pick<ChangeEntry, 'id' | 'action' | 'path' | 'from' | 'actor'>

/** All of it newest first, and only what this reader may see. */
export interface VaultHistory {
  /** What the server last said of it: as the vault was opened, or at the last `check`. */
  readonly state: HistoryState
  /** Asks the server again. */
  check(): Promise<HistoryState>
  list(query?: ChangeQuery): Promise<{ entries: ChangeEntry[]; next: string | null }>
  /** The bytes as they were. Rejects when that version is no longer kept. */
  text(id: string, side: 'before' | 'after'): Promise<Blob>
  /**
   * A file as the vault holds it now, byte for byte, with the hash the entries
   * would give it: what an undo starts from. `null` when there is none. Its
   * hash is a `Base` for `change`.
   */
  present(path: NotePath): Promise<{ data: Blob; hash: string } | null>
  /** Erases the history of one file; answers how many entries went. */
  forget(path: NotePath): Promise<number>
  /**
   * Calls `listener` for each new entry, whoever made the change, and with
   * `null` when some may have been missed (the connection was away): then the
   * list is to be asked for again. Returns the way to stop.
   */
  watch(listener: (news: HistoryNews | null) => void): () => void
  /** Suggestions. Missing where the server keeps a history but no suggestions. */
  proposals?(query?: ProposalQuery): Promise<{ proposals: Proposal[]; next: string | null; waiting: number }>
  proposalText?(id: string, side: 'base' | 'after'): Promise<Blob>
  /** Accepting is the change itself, with `ChangeMarks.proposal`. */
  settle?(id: string, result: 'rejected' | 'withdrawn', reason?: string): Promise<void>
  /** Hear of each one made or settled, and `null` when some may have been missed, as `watch`. */
  watchProposals?(listener: (news: Pick<Proposal, 'id' | 'path' | 'from' | 'state'> | null) => void): () => void
}

/* ------------------------------------------------------------------ *
 * Search by meaning
 * ------------------------------------------------------------------ */

export interface MeaningHit {
  path: NotePath
  /** 0 to 1. */
  score: number
  /** Where the closest passage starts. */
  line?: number
  /** The version of the note that was read. */
  hash?: string
}

export interface MeaningState {
  state: 'off' | 'downloading' | 'building' | 'ready' | 'failed'
  /** Size of the model, where it comes from and its licence: shown before it is fetched. */
  bytes: number
  from: string
  licence: string
  /** Whether this reader may turn it on and off. */
  mayChange: boolean
  /** Bytes fetched so far. */
  received?: number
  /** Notes read so far, of how many. */
  indexed?: number
  total?: number
  error?: string
}

export interface VaultMeaning {
  /** `null`: this server does not know it. */
  state(): Promise<MeaningState | null>
  turn(on: boolean): Promise<MeaningState>
  /** `complete` is false while notes are still being read. */
  search(query: string, limit: number, signal?: AbortSignal): Promise<{ hits: MeaningHit[]; complete: boolean }>
  related(path: NotePath, limit: number, signal?: AbortSignal): Promise<{ hits: MeaningHit[]; complete: boolean }>
  /** Whether `text` is the version of a note with this hash, as far as this device knows. Without it nobody can tell. */
  holds?(text: string, hash: string): boolean
  /** Calls `tell` each time the server is in reach again. Ends with the function it gives back. */
  watch?(tell: () => void): () => void
}

/* ------------------------------------------------------------------ *
 * Search
 * ------------------------------------------------------------------ */

/** Inclusive-start / exclusive-end character ranges to highlight. */
export type MatchRange = [number, number]

export interface SearchLineMatch {
  line: number
  text: string
  ranges: MatchRange[]
}

export interface SearchHit {
  path: NotePath
  title: string
  score: number
  matches: SearchLineMatch[]
  /** Total number of matches in the note (may exceed `matches.length`). */
  total: number
}

export interface FuzzyMatch {
  score: number
  ranges: MatchRange[]
}

export interface QuickSwitchItem {
  path: NotePath
  title: string
  /** Path shown under the title. */
  subtitle: string
  score: number
  ranges: MatchRange[]
  /** True when the note does not exist yet and would be created. */
  create?: boolean
}

/* ------------------------------------------------------------------ *
 * Workspace
 * ------------------------------------------------------------------ */

export type ViewMode = 'edit' | 'preview' | 'split'

/**
 * `'table'` reads a folder as rows and its frontmatter keys as columns. Its
 * `path` holds the folder, not a note — the field is what the tab is about,
 * and for a table that is a folder.
 *
 * `'base'`, `'canvas'` and `'file'` show one file that is not a note, opened
 * with `openFile`. The rest are views of the whole vault, opened with
 * `openView`. A name can be here before its view: `core/tabKinds.ts` says
 * which of them can be shown.
 */
export type TabKind =
  | 'note'
  | 'graph'
  | 'search'
  | 'table'
  | 'base'
  | 'canvas'
  | 'file'
  | 'changes'
  | 'tasks'
  | 'review'
  | 'brain'
  | 'ask'
  | 'control'
  | 'past'

export interface Tab {
  id: string
  kind: TabKind
  /** The note, file or folder the tab is about; null for a view of the whole vault. */
  path: NotePath | null
  /** The view of a base, or the part of a file: `page=3`, `t=90`. */
  subpath?: string
  mode: ViewMode
  /** Pinned tabs are not reused when opening a different note. */
  pinned: boolean
}

export interface Pane {
  id: string
  tabs: Tab[]
  activeTabId: string | null
  /**
   * It stands below the pane before it in the list, and not to the right of it.
   * The first pane of a column never has it.
   */
  under?: boolean
}

export type ThemeName = 'dark' | 'light' | 'system'

export type SidebarPanel = 'files' | 'search' | 'tags' | 'starred' | null

export interface Command {
  id: string
  title: string
  /** Group label shown in the palette, e.g. "Editor". */
  section: string
  /** Human readable shortcut, e.g. "Ctrl+P". */
  shortcut?: string
  /** Return false to hide the command in the current context. */
  enabled?: () => boolean
  run: () => void | Promise<void>
}

export interface Settings {
  theme: ThemeName
  /** Base font size for the editor, in px. */
  fontSize: number
  /** Editor font family override; empty string = theme default. */
  editorFont: string
  showLineNumbers: boolean
  /** Fold the note as you type by hiding markdown syntax around the cursor. */
  liveSyntaxHiding: boolean
  spellcheck: boolean
  readableLineLength: boolean
  /** Folder new notes land in. Empty string = vault root. */
  newNoteFolder: string
  /** New notes go into `newNoteFolder`, or beside the file that is in front (`core/places.ts`). */
  newNotePlace: 'folder' | 'beside'
  /** Folder pasted and dropped files go into. Empty means the vault root. */
  attachmentFolder: string
  /**
   * They go into `attachmentFolder`, beside the note they are put into, or into
   * a folder with the name of `attachmentFolder` under the folder of the note.
   */
  attachmentPlace: 'folder' | 'beside' | 'under'
  /** Folder for daily notes. */
  dailyNoteFolder: string
  /** `YYYY-MM-DD` style tokens. */
  dailyNoteFormat: string
  /** Autosave debounce in ms. */
  autosaveDelay: number
  graphShowUnresolved: boolean
  graphShowTags: boolean
  graphShowCanvases: boolean
  graphLinkDistance: number
  graphChargeStrength: number
  /** Say it when a task for the reader is due, and once a day which are overdue. */
  taskReminders: boolean
  /** The same as a notification of the system, where the browser may show one. */
  taskNotifications: boolean
  /** Write a note about each week once it is over (`core/guardian/week.ts`). */
  weeklyReview: boolean
  /** Folder the templates to insert are looked for in. */
  templateFolder: string
  /** What `{{date}}` and `{{time}}` of a template give, in the tokens of `formatMoment`. */
  templateDateFormat: string
  templateTimeFormat: string
  /** Paths of the notes new ones are made from; '' for none. */
  defaultTemplate: string
  dailyNoteTemplate: string
  uniqueNoteTemplate: string
  composerTemplate: string
  uniqueNoteFolder: string
  /** In the tokens of `formatMoment`. */
  uniqueNoteFormat: string
  /** What stays where a selection was taken out into another note. */
  composerLeaves: 'link' | 'embed' | 'nothing'
  /** The note that holds the bookmarks. */
  bookmarksNote: string
  /** When resting on a link shows the note it leads to. */
  hoverPreview: 'always' | 'ctrl' | 'never'
  /** A button in the ribbon that records sound. The command is always there. */
  recordButton: boolean
  /** How a note opens: always so, or `last`, the way the tab in front or one beside it shows its note. */
  defaultView: 'last' | ViewMode
  /** As Markdown has it: a single line break is a space when reading. Off, it stays a line break. */
  strictLineBreaks: boolean
  /** What is copied from a page is pasted with its headings, links and lists as Markdown. */
  pasteAsMarkdown: boolean
  /** The keys of Vim in the editor. */
  vimKeys: boolean
}

/** What is open and where, to come back to later. It belongs to a screen, and is kept in this browser. */
export interface WorkspaceLayout {
  panes: {
    tabs: Omit<Tab, 'id'>[]
    /** Which of `tabs` is in front. */
    active: number
    /** As in `Pane`. */
    under?: boolean
  }[]
  /** Which of `panes` is used. */
  activePane: number
  /** Widths of the panes in px; empty when they share the room equally. */
  widths: number[]
  /** Heights of the panes in px, one for each of `panes`; left out when no pane stands below another. */
  heights?: number[]
  sidebar: { panel: SidebarPanel; width: number }
  rightSidebar: { open: boolean; width: number; tab: string }
}

/**
 * A question the app needs answered before it can continue — a rename, or a
 * confirmation before something destructive. Native `prompt`/`confirm` are not
 * an option: they are blocked outright in sandboxed frames, so the action would
 * silently do nothing.
 */
export interface AppDialog {
  kind: 'prompt' | 'confirm'
  title: string
  /** Supporting line under the title. */
  message?: string
  /** Starting value for a `prompt`. */
  initial?: string
  /** Visible label for a `prompt`'s field. Defaults to "Name". */
  inputLabel?: string
  /** Label for the affirmative button. Defaults to "OK". */
  confirmLabel?: string
  /** Style the affirmative button as destructive. */
  danger?: boolean
  /** Rejects nothing — resolves with the answer, or null/false when dismissed. */
  resolve: (answer: string | boolean | null) => void
}

export interface Toast {
  id: string
  message: string
  kind: 'info' | 'error' | 'success'
}
