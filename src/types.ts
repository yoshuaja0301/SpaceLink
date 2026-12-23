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
 */
export type TabKind = 'note' | 'graph' | 'search' | 'table'

export interface Tab {
  id: string
  kind: TabKind
  /** Set for `kind === 'note'`. */
  path: NotePath | null
  mode: ViewMode
  /** Pinned tabs are not reused when opening a different note. */
  pinned: boolean
}

export interface Pane {
  id: string
  tabs: Tab[]
  activeTabId: string | null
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
  /** Folder pasted and dropped files go into. Empty means the vault root. */
  attachmentFolder: string
  /** Folder for daily notes. */
  dailyNoteFolder: string
  /** `YYYY-MM-DD` style tokens. */
  dailyNoteFormat: string
  /** Autosave debounce in ms. */
  autosaveDelay: number
  graphShowUnresolved: boolean
  graphShowTags: boolean
  graphLinkDistance: number
  graphChargeStrength: number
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
