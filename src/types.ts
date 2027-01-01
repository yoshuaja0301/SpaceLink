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
  /** Optional. The AI models the server can ask, and answers from the notes with them. */
  readonly models?: VaultModels
  /**
   * Optional. The hash the vault gives this text of a note, for whoever has to
   * say which version they mean; null when this device cannot tell, or when the
   * vault holds another text by now. The browser cannot make that hash itself.
   */
  hashOf?(path: NotePath, text: string): Promise<string | null>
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
 * AI models
 * ------------------------------------------------------------------ */

/** What a model is used for: answers from the notes, reading pictures, listening to recordings. */
export type ModelUse = 'answer' | 'look' | 'listen'

/** `own`: a program on the owner's own computer, or on another one in their network. */
export type ModelKind = 'claude' | 'openai' | 'gemini' | 'own'

/** Which model does it, as everybody who can sign in is told. */
export type ModelInUse =
  | { on: false }
  | {
      on: true
      /** What it is called on the screen; for an own program the name its owner gave it. */
      service: string
      /** Who gets what is sent. Empty when it stays in the owner's own network. */
      company: string
      /** Its id, as the service writes it. */
      model: string
      /** Whether what is sent leaves the owner's own network. */
      outside: boolean
      /** The id of the connection it is used through. Only its owner is told, and not by every server. */
      connection?: string
    }

/** A service or a program the server can ask. Its key is never sent to the app. */
export interface ModelConnection {
  id: string
  kind: ModelKind
  name: string
  hasKey: boolean
  /** The day it was connected, such as `2026-12-26`. */
  added: string
  /** Own programs only: where it answers. */
  address?: string
  /** Own programs only: how much it reads at once. */
  window?: number
  /**
   * Own programs on another computer only: whether the owner said that it
   * keeps what it is sent, so that notes of the kept folders may go there too.
   */
  keptTo?: boolean
}

/** What everybody who can sign in is told. */
export interface ModelsTold {
  /** Whether this reader may ask a model here, once one is on. Never for an AI app. */
  mayUse: boolean
  /** Whether today's limit is reached. It is no limit for a model with `outside: false`. */
  limitReached: boolean
  uses: Record<ModelUse, ModelInUse>
}

/** What only the owner is told, and may change. */
export interface ModelsSet {
  /** Who may ask. */
  who: 'owner' | 'everyone'
  /** Folders whose notes are never sent outside. */
  keep: NotePath[]
  /** Whether the folders in `hidden` are not sent either. */
  keepHidden: boolean
  /** The folders some AI app may not see, as the server's rules say now. Also there while `keepHidden` is false. */
  hidden: NotePath[]
  /** The most tokens read and written outside in a day; null: no limit. */
  limit: number | null
  /** How many of them were used today, in UTC. */
  used: number
  /** The most hours of recordings sent outside in a day, and how many were; null: no limit. */
  hours: number | null
  heard: number
  /** What a question takes, on average, to say a limit as a number of questions. */
  a: number
  connections: ModelConnection[]
}

/** What the server says about its models. `mayChange` is true for its owner alone. */
export type ModelsState = ModelsTold & ({ mayChange: false } | ({ mayChange: true } & ModelsSet))

export interface ModelInfo {
  id: string
  name: string
  /** Whether it reads pictures, and whether it listens. Null: the service does not say. */
  looks: boolean | null
  listens: boolean | null
  outside: boolean
  /** Whether it can be told to think less, which is quicker and costs less. */
  effort: boolean
}

export interface ModelList {
  models: ModelInfo[]
  /** The id to begin with for each use; null: this connection has none for it. */
  usual: Record<ModelUse, string | null>
}

export type NewConnection =
  | { kind: Exclude<ModelKind, 'own'>; key: string; name?: string }
  | { kind: 'own'; address: string; key?: string | null; name?: string; window?: number }

/** What to change of a connection; what is left out stays. `key: null` takes the key of an own program away. */
export interface ConnectionChange {
  name?: string
  key?: string | null
  address?: string
  window?: number
  keptTo?: boolean
}

/** A connection that was just made, with its models. */
export interface Connected extends ModelList {
  connection: ModelConnection
}

export interface ModelTry {
  connection: string
  model: string
  use: ModelUse
}

/** It worked. For `listen` nothing is sent, and there are no numbers. */
export interface ModelTried {
  ok: true
  /** How long it took, in ms. */
  ms?: number
  read?: number
  written?: number
  /** Own programs only: how long the text was that it was sent, and whether it still knew its beginning. */
  window?: { tokens: number; holds: boolean }
}

/** What to change of the settings; what is left out stays. */
export interface ModelsChange {
  /** Null turns one off. */
  uses?: Partial<Record<ModelUse, { connection: string; model: string } | null>>
  /** The `hidden` the owner was shown. Needed to turn on the first model outside. */
  knowsHidden?: NotePath[]
  who?: 'owner' | 'everyone'
  /** Folders to put on the list, and to take off it. The list whole would undo what another window did meanwhile. */
  keepAdd?: NotePath[]
  keepRemove?: NotePath[]
  keepHidden?: boolean
  limit?: number | null
  hours?: number | null
}

/** What was used, for the owner. */
export interface ModelsUsed {
  /** The day it is for the server, in UTC. */
  today: string
  limit: number | null
  used: number
  /** Answers being given now. */
  running: number
  /** The newest day first. */
  rows: {
    day: string
    service: string
    outside: boolean
    use: ModelUse
    /** The name of whoever asked. */
    who: string
    asked: number
    read: number
    written: number
    /** Of recordings; for `listen` only. */
    seconds?: number
  }[]
}

/**
 * Why a model gave no answer, in one word; the sentence for people comes with
 * it. Of these only `busy`, `away`, `slow`, `stopped` and `room` can be other
 * when the same is asked again.
 */
export type ModelWhy =
  /** The service does not accept the key. */
  | 'key'
  /** No credit, or the limit the owner set at the service. */
  | 'money'
  /** What the key may ask in a day is used up. */
  | 'day'
  /** The key may not do this. */
  | 'rights'
  /** The key is one for a whole organization, and the service wants one for a part of it. */
  | 'workspace'
  /** There is no such model, or not for this key. */
  | 'model'
  /** More than the model reads at once. */
  | 'long'
  /** The request was not accepted. */
  | 'wrong'
  | 'busy'
  /** It does not answer. */
  | 'away'
  | 'slow'
  /** The model declined. What came before of this answer does not count. */
  | 'refused'
  /** Something was changed on the server meanwhile, such as what the reader may see. */
  | 'stopped'
  /** The model had no room left before its first whole sentence. */
  | 'room'
  /** What came cannot be read. */
  | 'broken'
  /** The server could not write a file. */
  | 'disk'

/** What the server said no to, in its own words. */
export interface ModelsRefusal extends Error {
  status: number
  /** Why a service or a program did not do it, or `limit`: that of the day. */
  why?: ModelWhy | 'limit'
  /** With `limit`: when the next day begins, such as `2026-12-27T00:00:00Z`. */
  until?: string
  /** The folders as they are now, when `knowsHidden` was not what the server's rules say. */
  hidden?: NotePath[]
  /** How many seconds to wait before asking again. */
  retryAfter?: number
}

/**
 * The models of a server. Everything but `state` and `ask` is for its owner.
 * What it says no to is thrown as a `ModelsRefusal`; a server out of reach is
 * another error.
 */
export interface VaultModels {
  /** `null`: this server does not know them after all. */
  state(): Promise<ModelsState | null>
  /** Keeps nothing when the service or the program does not answer. */
  connect(what: NewConnection): Promise<Connected>
  change(id: string, what: ConnectionChange): Promise<ModelsState>
  /** Forgets its key, and turns off what it was used for. */
  remove(id: string): Promise<ModelsState>
  listed(id: string): Promise<ModelList>
  /** Asks the model something small, which is paid for like a question. */
  attempt(what: ModelTry): Promise<ModelTried>
  set(what: ModelsChange): Promise<ModelsState>
  /** Of the last `days` days, today counted; 1 to 62, 31 when left out. */
  used(days?: number): Promise<ModelsUsed>
  /**
   * Ask a question. `hear` is told what comes, one event after the other, and
   * the promise is kept once the last one, `end` or `failed`, was told. It is
   * broken when nothing was asked, and when the answer broke off before that.
   * `signal` stops the model as well, and breaks it with an `AbortError`.
   */
  ask(what: AskRequest, hear: (event: AnswerEvent) => void, signal?: AbortSignal): Promise<void>
  /** Calls `tell` each time the server is in reach again. Ends with the function it gives back. */
  watch?(tell: () => void): () => void
}

/* ------------------------------------------------------------------ *
 * Answers from the notes
 * ------------------------------------------------------------------ */

/** Some lines of a note. Lines count from 1, and both ends belong to it. */
export interface NoteLines {
  path: NotePath
  from: number
  to: number
}

/** A passage that was found for a question. */
export interface FoundPassage extends NoteLines {
  /** The headings it stands under, the biggest first, without their marks. */
  headings: string[]
  /** Those lines, as the note held them then. */
  text: string
  /** The day it is from, such as `2026-02-10`: what the note says, or else when it was last changed. */
  day: string
  /** Best first; only good for comparing it with others of the same question. */
  score: number
  /** Why it is there: it fits the question, it is in a note linked with one that does, or it goes with one that does (`replaced`, `disagree`). */
  as: 'match' | 'linked' | 'other-side'
}

/** Two passages by their numbers, which are their places in the list, from 1. */
export type PassagePair = [number, number]

/** What the notes hold about a question. */
export interface Found {
  /** Best first, at most 12, and at most 3 of a note. */
  passages: FoundPassage[]
  /** What the guardian knows of them: the newer one, then the one it replaced. */
  replaced: PassagePair[]
  /** Two that say something else, and nobody can tell which holds. */
  disagree: PassagePair[]
  /** False: nothing comes close, and what is there is only the least far away. That there is an answer in it is never said here. */
  close: boolean
  /** How many notes were looked through. */
  looked: number
}

/** One passage as a model is to be shown it: which lines, of which version. The server reads the text itself. */
export interface AskPassage extends NoteLines {
  /** The version of the note the lines are of, as the server names it. */
  hash: string
}

/** A question for a model. */
export interface AskRequest {
  /** 1 to 1,000 characters. */
  question: string
  /** The questions before it in this conversation, the oldest first, at most 4. Never an answer. */
  earlier: string[]
  /** 1 to 24, best first. The number of a passage is its place in this list, from 1, in all that follows. */
  passages: AskPassage[]
  replaced: PassagePair[]
  disagree: PassagePair[]
  /** The company it goes to, as whoever asks saw it; empty when that was none. The server sends nothing to another one. */
  company?: string
}

/** The place in a note that a sentence rests on. The server looked it up: the quote does stand there. */
export interface AnswerSource {
  /** The number of the passage in the request. */
  passage: number
  /** The lines the quote is in, counted from 1 in the note, in the version that was asked about. */
  line: number
  to: number
  /** What the note says there, with its own marks and line breaks. Where the model left words out, ` … ` stands between the parts. */
  quote: string
}

/** A sentence of an answer. It is plain text, never Markdown. */
export interface AnswerSentence {
  text: string
  /** At least one. */
  sources: AnswerSource[]
  /** Numbers in the sentence that its sources do not hold, as they are written there. */
  numbers: string[]
}

/** A sentence that is not counted: `cut`, its quote leaves out a "not" or is crossed out in the note; `quote`, it stands in no passage; `none`, there was none. */
export interface LeftOut {
  text: string
  why: 'none' | 'quote' | 'cut'
}

export interface AnswerStart {
  service: string
  company: string
  model: string
  outside: boolean
  /** Every number of the request is in exactly one of these four: the model reads it; */
  sent: number[]
  /** the owner keeps it here; */
  kept: number[]
  /** it is not there any more, or another version of it is; */
  gone: number[]
  /** there was no room for it. */
  cut: number[]
  /** Those of `sent` that not everybody who comes into this vault may read. */
  closed: number[]
}

export interface AnswerEnd {
  /** Whether the notes say it. `no` whenever no sentence counted. */
  found: 'yes' | 'partly' | 'no'
  /** What they do not say, in the model's words; empty when there is nothing. It has no source, so it is only shown behind fixed words. */
  missing: string
  /** It did answer, and nothing it said could be found in the notes: `found` is `no` for that alone. */
  unmatched?: true
  /** Tokens. */
  read: number
  written: number
  /** False: the service gave no numbers, and these are estimates. */
  counted: boolean
  /** The model that wrote the answer, when the one in `start` declined and another took over. */
  model?: string
  /** The model ran out of room, so this may not be all. */
  short?: true
}

/**
 * What is heard of an answer: one `start`, then sentences as soon as each was
 * checked, then one `end` or one `failed`.
 */
export type AnswerEvent =
  | ({ kind: 'start' } & AnswerStart)
  | ({ kind: 'sentence' } & AnswerSentence)
  | ({ kind: 'left' } & LeftOut)
  /** Another model begins anew: every `sentence` and `left` so far is to be forgotten. */
  | { kind: 'again'; model: string }
  | ({ kind: 'end' } & AnswerEnd)
  /** The sentences so far stay, but with `refused`: then they are to be forgotten. */
  | { kind: 'failed'; why: ModelWhy; error: string }

/**
 * A note the open answer rests on, under the number it has on the screen. One
 * for each number, in their order: two passages of one note are two.
 */
export interface CitedNote {
  path: NotePath
  number: number
  /** When it was first cited, in ms since 1970. */
  at: number
}

/** What the note does with a part of a quote: it is crossed out, stands in a remark that nobody sees who only reads, or is a task that is not done or was cancelled. */
export type PartIs = 'struck' | 'remark' | 'open' | 'cancelled'

/** What is kept of a source: enough to find it again, and to see what it said then. */
export interface KeptSource {
  /** Its number on the screen, from 1. */
  number: number
  path: NotePath
  headings: string[]
  /** The day it is from. */
  day: string
  /** The lines the quote is in, from 1. */
  line: number
  to: number
  quote: string
  /**
   * One for each part of the quote, which stand with ` … ` between them: the line
   * it was found on, 0 for one that goes on from the part before, and what it is
   * in the note where that has to be known. `some`: not all of the part is.
   */
  parts?: { line: number; is?: PartIs; some?: true }[]
  /** Not everybody who comes into this vault may read it. */
  closed?: true
}

/**
 * A question that is no longer the last one, and what came of it: as it stands
 * above the next question, and as it is kept. What was left out is not kept.
 */
export interface KeptAnswer {
  question: string
  /** The day it was asked, in the reader's own time, such as `2026-12-26`. */
  asked: string
  /** `passages`: no model was asked. Only of a `whole` one can it be said what the notes do not hold. */
  ended: 'whole' | 'stopped' | 'failed' | 'passages'
  /** Who answered, and the model that wrote it. Both empty for `passages`. */
  service: string
  model: string
  /** Null unless it is `whole`. */
  found: AnswerEnd['found'] | null
  missing: string
  unmatched?: true
  short?: true
  /** `sources` are numbers of the list below. */
  sentences: { text: string; sources: number[]; numbers: string[] }[]
  /** For `passages` those that were shown, without a quote. */
  sources: KeptSource[]
  /** It went to a service, and not only to a model in the network of the owner. */
  outside?: true
  /** The notes it was written from that not everybody may read, whether it names them or not. */
  closed?: NotePath[]
  /** The note it was saved as. */
  saved?: NotePath
}

/** Questions that follow each other, the oldest first. */
export interface Conversation {
  id: string
  /** The folder it is about; null: all notes. */
  folder: NotePath | null
  /** When something was last asked in it, in ms since 1970. */
  at: number
  answers: KeptAnswer[]
  /** The note it is kept in as well, where that was chosen. */
  note?: NotePath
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
  /** Other words it is found by in the palette, such as what it was called before. They are not shown. */
  also?: readonly string[]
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
  /** Why a `prompt` does not take what was typed, in words that are shown; null when it does. */
  whyNot?: (answer: string) => string | null
  /** Rejects nothing — resolves with the answer, or null/false when dismissed. */
  resolve: (answer: string | boolean | null) => void
}

export interface Toast {
  id: string
  message: string
  kind: 'info' | 'error' | 'success'
}
