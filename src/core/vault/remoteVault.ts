/**
 * A vault held by the sync server, so every device sees the same notes.
 *
 * The server owns the folder on disk; this adapter is a thin, careful client.
 * Two things make it more than a fetch wrapper:
 *
 *  - **Conditional writes.** Every save carries the hash of the version its
 *    text was typed on. If the note changed elsewhere in the meantime the
 *    server refuses, and this adapter saves the device's version alongside as
 *    a conflict copy rather than overwriting anybody. Nothing is ever lost,
 *    and no save loops.
 *  - **Live changes.** `watch` streams the server's change feed, so a note
 *    edited on a phone appears on the laptop without a refresh. Events caused
 *    by this copy of the app are dropped — it does not need telling about its
 *    own save.
 */
import type {
  Actor,
  Base,
  ChangeMarks,
  FileChange,
  HistoryNews,
  HistoryState,
  NotePath,
  Proposal,
  VaultAdapter,
  VaultChange,
  VaultFile,
  VaultHistory,
  VaultMeaning,
  VaultModels,
} from '../../types'
import { accessBy, mayWriteAnything } from './access'
import { fingerprint } from './fingerprint'
import { canonicalPath, comparePaths, dirName, extensionOf, isMarkdown, stemOf } from './paths'
import type { HistoryCalls } from './remoteHistory'
import type { AskingMeaning } from './remoteMeaning'
import type { AskingModels, ModelCalls } from './remoteModels'
import { holdSession } from './tabSessions'

export interface RemoteVaultOptions {
  /** Base address of the sync server, e.g. `https://notes.example.ts.net`. */
  url: string
  token: string
  /** Overrides the name the server reports. */
  name?: string
  /** Set when `token` came from signing in, so a refusal can say the right thing. */
  email?: string
  /** How long a change waits for its answer, before what its size adds. For tests; see `ANSWER_MS`. */
  answerMs?: number
  /** How long reading the whole vault waits for the next byte. For tests; see `FIRST_BYTE_MS`. */
  silenceMs?: { first: number; next: number }
}

/** Who wants to hear of something, and of `null` when some of it may have been missed. */
type Told<News> = (news: News | null) => void
type ProposalNews = Pick<Proposal, 'id' | 'path' | 'from' | 'state'>

/**
 * Whether a refusal says that the suggestion this was to accept is not there to
 * be accepted. It has the number of a change that lost against a newer one, and
 * only its words tell it apart.
 */
export const isSettled = (said: string): boolean => /^That suggestion was already |^There is no such suggestion\.$/.test(said)

/** What the server returns for one file. */
interface RemoteFile {
  path: string
  size: number
  mtime: number
  hash: string
  isMarkdown: boolean
}

/** How long to wait before reconnecting a dropped change stream. */
const RECONNECT_MIN_MS = 1000
const RECONNECT_MAX_MS = 30_000

/**
 * How often the server says a change stream is still there: an `event: ping`
 * as the stream opens and every 25 s after (server/index.mjs, SSE_PING_MS).
 */
export const HEARTBEAT_MS = 25_000

/**
 * How long a stream may go without a word — an event or a heartbeat — before
 * it is taken for dead, closed and opened again.
 *
 * A connection can die without a goodbye: a laptop sleeps, Wi-Fi roams, a NAT
 * forgets the mapping, a Tailscale path changes. Nothing reaches the browser,
 * `EventSource` never reports an error, and the device simply stops hearing
 * every other device's edits until something else reconnects it. With five
 * PCs and laptops among them that is the ordinary case, not the odd one.
 *
 * Two and a half beats: one late heartbeat, or two, is a slow network rather
 * than a dead one, and a stream is not torn down for it.
 */
export const STALE_AFTER_MS = HEARTBEAT_MS * 2.5

/**
 * How long a pairing call — the probe, signing in, signing out — waits for a
 * server before giving up on it.
 *
 * A fetch to an address nothing is listening at does not fail quickly; it
 * hangs until the connection times out, which on some stacks is minutes.
 * Measured: with a server that never answers, the probe and the sign-in were
 * both still pending after fifteen seconds, and the picker's Connect button
 * sat on "Opening…" for all of it. Ten seconds is longer than any server that
 * is actually there takes to say hello, and short enough that a mistyped
 * address is an error rather than a wait. Saving a note is bounded more
 * loosely, by its size (`ANSWER_MS`).
 */
const REACH_MS = 10_000

/**
 * How long a save, a delete or a rename waits for its answer, before one more
 * second for every `BYTES_PER_SECOND` it carries.
 *
 * Changes to one note go out one at a time, so one that is never answered — a
 * laptop that changed networks with the request on its way leaves a
 * connection nobody will ever close — held back every later save, rename and
 * delete of the note, and opening another vault, for as long as the page was
 * open. Given up on, it counts as a save without an answer: the next one goes
 * out, and finds out whether this one had landed.
 */
const ANSWER_MS = 20_000
const BYTES_PER_SECOND = 32 * 1024

/**
 * How long the listing and the download of all notes may be silent: until the
 * first byte, and from one byte to the next.
 *
 * They are the two longest requests there are, and had no limit. A laptop that
 * changed networks while its notes were on the way showed "Opening vault…"
 * for good, with no button to press. The first byte gets far longer, since the
 * server reads through the whole vault before it answers, and a big one on a
 * slow disk would otherwise never open.
 */
const FIRST_BYTE_MS = 90_000
const NEXT_BYTE_MS = 20_000

/** The waits before asking what became of a rename that was not answered. */
const RENAME_RETRIES_MS = [250, 1000, 3000]
/** Characters the server keeps of the reason for a change. */
const WHY_MOST = 300

/**
 * How many changes are sent at once. A browser holds six connections to one
 * server, of which the change feed has one; it takes a request with none free,
 * and sends it when there is. The time a change may wait for its answer ran
 * meanwhile: renaming a note many others link to, over a slow connection, had
 * most of those saves given up on before they were sent.
 */
const BOUNDED_AT_ONCE = 4

/** A signal that gives up after `ms`, where the runtime can make one. */
function giveUpAfter(ms: number): { signal?: AbortSignal } {
  const timeout = (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout
  return typeof timeout === 'function' ? { signal: timeout.call(AbortSignal, ms) } : {}
}

const withinReach = (): { signal?: AbortSignal } => giveUpAfter(REACH_MS)

/**
 * How many notes `readAll` hands over at a time. Large enough that the yield
 * itself is not the cost, small enough that the caller can paint between
 * batches instead of freezing until the last note lands.
 */
const READ_ALL_BATCH = 250

/**
 * A new id for one copy of the app, so the server can tag each change with the
 * client that made it and that client can ignore its own.
 *
 * One per adapter, and never stored. It used to be kept in `localStorage`,
 * which every tab and window of a browser profile shares — as does every PC
 * cloned from one disk image — so each of them dropped the others' saves as
 * its own: a save in one window never reached the other, which kept the old
 * text and turned its next edit into a conflict copy. Nothing needs an id that
 * outlives the page: the account's list of devices goes by `describeDevice`.
 */
export function clientId(): string {
  const random = globalThis.crypto?.randomUUID?.()
  if (random) return random
  // Random characters first: the leading ones also tag this client's conflict
  // copies, and a timestamp there would be the same for every client.
  return `${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`
}

/** Trim a server address to its origin, tolerating what a person would type. */
export function normalizeServerUrl(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) throw new Error('Enter the address of your server.')
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new Error(`"${input}" is not a valid address.`)
  }
  return `${parsed.protocol}//${parsed.host}`
}

/** Which of the two credentials a call is carrying. */
export type Credential = 'token' | 'account'

/**
 * What to say when the server refuses a credential.
 *
 * The two are not interchangeable, and neither is the advice: a token was
 * rotated — the server prints a new one every launch — and has to be copied
 * again, while a sign-in expired or was signed out from another device and
 * needs the password. Telling someone to copy a token they never had is how a
 * working app feels broken. And whoever was given a key of their own has no
 * server window to copy it from.
 */
function refused(credential: Credential, token: string): string {
  if (credential === 'account') return 'That sign-in is no longer valid. Sign in again.'
  return token.startsWith('slk_')
    ? 'That key was not accepted. It may have been taken away: ask whoever keeps the notes for a new one.'
    : 'That token was not accepted. Copy it again from the server window.'
}

/** What a server says of itself beyond the vault's name. */
export interface ServerSays {
  /** What it can do that an older one cannot, each by its name. None from an older one. */
  features: string[]
  /** Who it takes this device for. Not said by an older one. */
  you?: Actor
  /** Whether it kept a history as the vault was opened. Only from one with that feature. */
  history?: HistoryState
  /** The rules for this device, as they are sent. None where everything may be changed, as on an older server. */
  access?: unknown
}

/** `ServerSays` from an answer that may be an older server's, or no sense at all. */
function readServerSays(
  info: { features?: unknown; you?: unknown; history?: unknown; access?: unknown } | null,
): ServerSays {
  const features = Array.isArray(info?.features) ? info.features.filter((name) => typeof name === 'string') : []
  const you = info?.you as Partial<Actor> | null | undefined
  const known =
    (you?.kind === 'person' || you?.kind === 'ai') && typeof you.id === 'string' && typeof you.name === 'string'
  return {
    features,
    ...(known ? { you: you as Actor } : {}),
    ...(features.includes('history') ? { history: readHistoryState(info?.history) } : {}),
    ...(features.includes('access') && info?.access != null ? { access: info.access } : {}),
  }
}

/** What `/api/vault` says of the history. Nothing sensible is taken for "not kept": nobody is promised an undo. */
function readHistoryState(said: unknown): HistoryState {
  const { working, days, from, problem, older } = (said ?? {}) as Record<string, unknown>
  return {
    working: working === true,
    days: typeof days === 'number' ? days : 90,
    ...(typeof from === 'number' ? { from } : {}),
    ...(typeof problem === 'string' && problem !== '' ? { problem } : {}),
    ...(older === true ? { older: true } : {}),
  }
}

/** Check an address and token before committing to them. */
export async function probeServer(
  url: string,
  token: string,
  credential: Credential = 'token',
): Promise<
  ({ ok: true; name: string; id?: string } & ServerSays) | { ok: false; error: string; refused?: true; said?: true }
> {
  let origin: string
  try {
    origin = normalizeServerUrl(url)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }

  let health: Response
  try {
    health = await fetch(`${origin}/api/health`, withinReach())
  } catch {
    return { ok: false, error: `Could not reach ${origin}. Is the server running, and is this device allowed to see it?` }
  }
  if (!health.ok) return { ok: false, error: `${origin} answered ${health.status}. That does not look like a SpaceLink server.` }
  const service = (await health.json().catch(() => null)) as { service?: string } | null
  if (service?.service !== 'spacelink') {
    return { ok: false, error: `Something is running at ${origin}, but it is not a SpaceLink server.` }
  }

  const vault = await fetch(`${origin}/api/vault`, { headers: { authorization: `Bearer ${token}` }, ...withinReach() })
  if (vault.status === 401) return { ok: false, error: refused(credential, token), refused: true }
  const info = (await vault.json().catch(() => null)) as
    | { name?: string; id?: string; error?: string; features?: unknown; you?: unknown; history?: unknown; access?: unknown }
    | null
  // The server's own words when it has any: "the folder this vault lives in is
  // not there" tells the reader what to do about it, and a bare status code
  // does not.
  if (!vault.ok) {
    return info?.error
      ? { ok: false, error: info.error, said: true }
      : { ok: false, error: `The server answered ${vault.status}.` }
  }
  const id = typeof info?.id === 'string' && info.id ? { id: info.id } : {}
  return { ok: true, name: info?.name ?? 'Sync server', ...id, ...readServerSays(info) }
}

/** What the server behind each adapter said of itself as it was opened. */
const servers = new WeakMap<VaultAdapter, ServerSays>()

/** What the server behind `adapter` can do, and who it takes this device for; nothing for a vault on no server. */
export function serverSays(adapter: VaultAdapter | null): ServerSays {
  return (adapter && servers.get(adapter)) ?? { features: [] }
}

/** For each adapter, who wants to hear that its rules are others now. */
const accessWatchers = new WeakMap<VaultAdapter, Set<() => void>>()

/**
 * Hear when what `adapter.accessOf` and `adapter.writable` say has changed:
 * somebody was given more, or less, while the vault was open. Told before the
 * notes that came or went with it are. Never for a vault on no server.
 */
export function watchAccess(adapter: VaultAdapter, tell: () => void): () => void {
  const watchers = accessWatchers.get(adapter)
  watchers?.add(tell)
  return () => void watchers?.delete(tell)
}

/** For each adapter, since when nothing is heard from its server, and who wants to know. */
const reaches = new WeakMap<VaultAdapter, { since: number | null; tell: Set<() => void> }>()

/** Since when the server behind `adapter` cannot be reached; null while it can. Never for a vault on no server. */
export const awaySince = (adapter: VaultAdapter | null): number | null => (adapter && reaches.get(adapter)?.since) ?? null

/** Hear when what `awaySince` says has changed. */
export function watchReach(adapter: VaultAdapter, tell: () => void): () => void {
  const watchers = reaches.get(adapter)?.tell
  watchers?.add(tell)
  return () => void watchers?.delete(tell)
}

/** The server's own id for the folder behind each adapter, where it gave one (`sameVault`). */
const vaultIds = new WeakMap<VaultAdapter, string>()

/** What a vault was opened with: the server, the credential, and whose it is. */
export interface OpenedWith {
  /** Origin of the server. */
  url: string
  token: string
  /** Set when `token` is the session of an account rather than the server's own. */
  email?: string
}

const openedWith = new WeakMap<VaultAdapter, OpenedWith>()

/** An account's email as the server compares it. */
export const accountKey = (email: string): string => email.trim().normalize('NFC').toLowerCase()

/** The sessions this window has ended itself (`signOut`). */
const ended = new Set<string>()

/**
 * What ends the reading requests of an account's session with that session, one
 * for each. Answered after it, they were refused: a 401 for every sign-out made
 * while the app was looking something up.
 */
const readings = new Map<string, AbortController>()

/**
 * What `adapter` was opened with, or null for a vault that is on no server.
 *
 * The pairing in storage does not say it: every tab of the browser shares that
 * one, and it holds whichever account signed in last. "Sign out" went by it,
 * and in a tab showing one person's notes it signed out the other.
 */
export function connectionOf(adapter: VaultAdapter | null): OpenedWith | null {
  return (adapter && openedWith.get(adapter)) ?? null
}

/** Whether this window has signed `adapter` out, so that a refusal is no news to its reader. */
export function signedOutHere(adapter: VaultAdapter | null): boolean {
  const connection = connectionOf(adapter)
  return connection !== null && ended.has(connection.token)
}

/** For each adapter, how to say that this tab no longer uses its session. */
const releases = new WeakMap<VaultAdapter, () => void>()

/**
 * This tab is done with `adapter`: another vault has taken its place, or it
 * never opened. Its session counts as used until the last change is answered,
 * so that no other tab ends it while a picture is still on its way.
 */
export function letGo(adapter: VaultAdapter): void {
  const connection = openedWith.get(adapter)
  const release = releases.get(adapter)
  if (connection && release) void changesAnswered(connection.token).then(release)
}

/**
 * The changes this window has begun and has no answer to yet: saves, uploads,
 * deletes, renames, and those waiting for their turn.
 *
 * By credential and not by adapter, since that is what a sign-out ends: a vault
 * reconnected to with the same session is a second adapter, and the first may
 * still be sending.
 */
const underway = new Map<string, Set<Promise<void>>>()

/** Whether a change sent with `token` still waits for its answer. */
export function changesUnderway(token: string): boolean {
  return underway.has(token)
}

/**
 * Resolves once every change sent with `token` has been answered, or given up
 * on. A session ended before that had the server refuse them: a picture on a
 * slow line was then in no folder, and a deleted note came back.
 */
export async function changesAnswered(token: string): Promise<void> {
  for (let some = underway.get(token); some; some = underway.get(token)) await Promise.all(some)
}

/** Resolves when the next of those changes has its answer; with none under way, never. */
export function nextAnswer(token: string): Promise<void> {
  return Promise.race(underway.get(token) ?? [])
}

/**
 * Count `work`, made of more than one request to the vault, as one change until
 * it is done. A note of an import first asks whether its name is free, and
 * between that answer and its save there was nothing under way: the session
 * ended there, and the rest of the import was refused.
 */
export function asOneChange<T>(adapter: VaultAdapter | null, work: Promise<T>): Promise<T> {
  const connection = connectionOf(adapter)
  if (connection) countUnderway(connection.token, work)
  return work
}

/** Count `change` among those sent with `token` until it is settled. Resolves then. */
function countUnderway(token: string, change: Promise<unknown>): Promise<void> {
  const settled = change.then(
    () => undefined,
    () => undefined,
  )
  const others = underway.get(token) ?? new Set()
  underway.set(token, others.add(settled))
  void settled.then(() => {
    others.delete(settled)
    if (others.size === 0) underway.delete(token)
  })
  return settled
}

/* ------------------------------------------------------------------ *
 * Signing in
 * ------------------------------------------------------------------ */

/**
 * Roughly what this device is, for the account's own list of devices.
 *
 * Deliberately coarse. The point is that "an iPhone" and "a Mac" are
 * distinguishable in `--list-accounts` when someone is deciding which device to
 * sign out; nothing here identifies the device more precisely than the request
 * carrying it already does.
 */
export function describeDevice(agent = typeof navigator === 'object' ? navigator.userAgent : ''): string {
  if (/iPhone|iPad|iPod/.test(agent)) return 'an iPhone or iPad'
  if (/Android/.test(agent)) return 'an Android device'
  if (/Macintosh|Mac OS X/.test(agent)) return 'a Mac'
  if (/Windows/.test(agent)) return 'a Windows PC'
  if (/Linux|X11/.test(agent)) return 'a Linux machine'
  return 'a browser'
}

/**
 * Sign in to a server that has accounts, and come back with this device's own
 * session token.
 *
 * The password is sent once, over this one request, and is never stored: what
 * the device keeps afterwards is the session, which the account's owner can
 * end from any other device without changing the password.
 */
export async function signIn(
  url: string,
  email: string,
  password: string,
): Promise<{ ok: true; token: string; email: string; name: string } | { ok: false; error: string }> {
  let origin: string
  try {
    origin = normalizeServerUrl(url)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }

  let response: Response
  try {
    response = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-spacelink-device': describeDevice() },
      body: JSON.stringify({ email: email.trim(), password }),
      ...withinReach(),
    })
  } catch {
    return { ok: false, error: `Could not reach ${origin}. Is the server running, and is this device allowed to see it?` }
  }

  if (response.status === 404) {
    // Not a missing page: this server was started without an accounts file, so
    // there is no account to sign in to and the token is the way in.
    return { ok: false, error: 'This server does not use accounts. Paste its access token instead.' }
  }
  const body = (await response.json().catch(() => null)) as
    | { token?: string; email?: string; vault?: string; error?: string }
    | null
  if (!response.ok) {
    return { ok: false, error: body?.error ?? `The server answered ${response.status}.` }
  }
  if (typeof body?.token !== 'string' || body.token === '') {
    return { ok: false, error: 'The server accepted the password but sent nothing to sign in with.' }
  }
  return { ok: true, token: body.token, email: body.email ?? email.trim(), name: body.vault ?? 'Sync server' }
}

/**
 * End this device's session, best effort.
 *
 * Best effort on purpose: the device is being disconnected either way, and a
 * server that cannot be reached must not be able to keep someone signed in to
 * a vault they are trying to leave.
 *
 * `keepalive`, so that it still goes out when the page is closed right after:
 * signing out is often the last thing done on a borrowed device.
 *
 * What is only being read with it is given up. A change on its way is not: it
 * may yet arrive.
 */
export async function signOut(url: string, token: string): Promise<void> {
  ended.add(token)
  readings.get(token)?.abort()
  readings.delete(token)
  try {
    await fetch(`${normalizeServerUrl(url)}/api/auth/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      keepalive: true,
      ...withinReach(),
    })
  } catch {
    /* the token is being forgotten locally regardless */
  }
}

/**
 * Sign in and open the vault, as one step.
 *
 * They have to be one step because the first half has a side effect on the
 * server: a session that lasts thirty days, whether or not the second half
 * works. When opening the vault fails — most often an account pointed at a
 * folder that is not there, which answers 503 — the device throws its token
 * away and walks off, and the server is left holding a signed-in device that
 * nobody has. Measured: three attempts left three "a Mac" entries in
 * `--list-accounts`, the one command whose job is to say who is signed in,
 * and the owner's only way to clear them was changing the password.
 *
 * So a failed open ends the session it was just given. Best effort, like every
 * other sign-out: a server that cannot be reached is not a reason to keep the
 * reader waiting, and the session expires on its own.
 *
 * Both halves fail by throwing, which is what the caller already did with
 * either one.
 */
export async function openWithAccount(
  url: string,
  email: string,
  password: string,
): Promise<{ adapter: VaultAdapter; token: string; email: string }> {
  const session = await signIn(url, email, password)
  if (!session.ok) throw new Error(session.error)
  try {
    const adapter = await createRemoteVault({ url, token: session.token, email: session.email })
    return { adapter, token: session.token, email: session.email }
  } catch (error) {
    await signOut(url, session.token)
    throw error
  }
}

/**
 * Thrown when the server refused the credential — not a server that is away.
 *
 * The two are told apart because the advice is opposite. A server that is
 * asleep or off the network comes back, and the pairing works again the moment
 * it does; a session that was revoked — signed out from elsewhere, or its
 * account's password changed — never will, however many times the reader
 * reloads. Both used to arrive as a plain `Error`, so a device signed out by
 * `--set-password` was told its server could not be reached and to reload once
 * it was back, while the server was up the whole time.
 */
export class RemoteRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RemoteRefused'
  }
}

/**
 * Thrown with the server's own words for why it could not open the vault, such
 * as "The folder this vault lives in is not there". It was reached, and what it
 * says tells the reader what to do about it; a status code did not. The same
 * for what it is asked of the history.
 */
export class RemoteSaid extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RemoteSaid'
  }
}

/** Thrown when a save was refused because the note changed on another device. */
export class RemoteConflict extends Error {
  readonly conflictPath: NotePath
  /**
   * The text the copy holds. Not always the text of the save that was refused:
   * a newer save of the same note may have been waiting behind it, and then
   * the copy holds that one's.
   */
  readonly kept: string
  constructor(path: NotePath, conflictPath: NotePath, kept: string) {
    super(
      `"${stemOf(path)}" was edited on another device. Your version was kept as "${stemOf(conflictPath)}".`,
    )
    this.name = 'RemoteConflict'
    this.conflictPath = conflictPath
    this.kept = kept
  }
}

/**
 * Thrown when a delete was refused because the note changed on another device
 * since this one last saw it.
 *
 * Nothing of this device's is at stake — it was throwing the note away — so
 * there is no copy to make. The note stays as the other device saved it, and
 * the reader sees that version before deciding again; deleting it unseen is
 * how one device's delete destroyed another's newer save.
 */
export class RemoteDeleteConflict extends Error {
  readonly path: NotePath
  constructor(path: NotePath) {
    super(`"${stemOf(path)}" changed on another device, so it was not deleted.`)
    this.name = 'RemoteDeleteConflict'
    this.path = path
  }
}

/**
 * Thrown when an attachment was not written because another device has a
 * file under that name that this one has never seen. Nothing was replaced;
 * the caller picks another name.
 */
export class RemoteFileExists extends Error {
  readonly path: NotePath
  constructor(path: NotePath) {
    super(`"${path.slice(path.lastIndexOf('/') + 1)}" already exists on another device.`)
    this.name = 'RemoteFileExists'
    this.path = path
  }
}

/**
 * `Note (conflict 2026-08-30 14-05-11 3f9a).md`, or with ` 2`, ` 3` … after
 * the tag when an earlier name was taken.
 *
 * The time alone is not enough: two devices refused in the same second — the
 * everyday case when a server comes back and every device saves at once —
 * built the same name, and the second copy replaced the first while both were
 * told their version was kept. The tag is this client's, so two devices never
 * start from the same name, and the copy is written create-only besides, so a
 * name that is taken anyway moves on to the next rather than overwriting.
 */
function conflictPathFor(path: NotePath, when: Date, tag: string, attempt: number): NotePath {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp =
    `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}` +
    ` ${pad(when.getHours())}-${pad(when.getMinutes())}-${pad(when.getSeconds())}`
  const folder = dirName(path)
  const extension = extensionOf(path)
  // `stemOf`, not `baseName`: the latter keeps the extension, which would name
  // the copy "Home.md (conflict …).md".
  const suffix = ` (conflict ${stamp} ${tag}${attempt > 1 ? ` ${attempt}` : ''})${extension ? `.${extension}` : ''}`
  // A file name has a limit — 255 bytes on every common file system — and a
  // note named near it has no room for the suffix. The copy is the only place
  // this device's text goes, so the stem gives way rather than the copy.
  const name = `${fitStem(stemOf(path), MAX_FILE_NAME_BYTES - utf8Length(suffix))}${suffix}`
  // Joined by hand: `joinPath` trims, and the folder is the server's own
  // spelling, leading space and all.
  return folder ? `${folder}/${name}` : name
}

/**
 * How many names a conflict copy tries before giving up. One is the rule; the
 * rest are for a device that conflicts on one note several times in a second.
 */
const COPY_ATTEMPTS = 20

const MAX_FILE_NAME_BYTES = 255
const utf8Length = (text: string): number => new TextEncoder().encode(text).length

/** `stem` cut to at most `bytes` of UTF-8, at a character boundary. */
function fitStem(stem: string, bytes: number): string {
  let out = stem
  while (out.length > 0 && utf8Length(out) > bytes) out = out.slice(0, -1)
  return out
}

export async function createRemoteVault(options: RemoteVaultOptions): Promise<VaultAdapter> {
  const origin = normalizeServerUrl(options.url)
  const token = options.token
  // From now on and not once the vault is open: a big one takes a while, and
  // another tab that signed in as somebody else meanwhile ended its session.
  const release = holdSession(token)
  const client = clientId()
  /** A few characters of `client`, to keep this client's conflict copies apart from others'. */
  const tag = client.replace(/[^0-9a-z]/gi, '').slice(0, 4).toLowerCase()
  const device = describeDevice()

  /** Hash of what this device last saw for each path, for conditional writes. */
  const hashes = new Map<NotePath, string>()

  /**
   * When each note was last written, as the server last said: the file's own
   * time, which moving it leaves alone. It is what tells a note renamed
   * elsewhere from a new one that only holds the same text.
   */
  const written = new Map<NotePath, number>()

  /**
   * Paths this device knows are gone: deleted or renamed away, here or
   * elsewhere, and not seen since.
   *
   * Forgetting a deleted note's hash used to leave the next save of that path
   * with no condition at all. A device still holding an edit of a note another
   * device deleted then wrote over whatever a third device had made under the
   * same name since. A save to a path in here is create-only instead: if the
   * path is still free the note simply comes back, and if somebody has made a
   * file there it is a conflict copy, never an overwrite.
   */
  const gone = new Set<NotePath>()

  /**
   * The listing's hash for each attachment, kept apart from `hashes`.
   *
   * The server hashes an attachment from its size and mtime in a listing but
   * from its bytes everywhere else, so the two never match for the same file.
   * Catching up after a dropped stream compares listing with listing, or every
   * attachment would look changed and each would reload the whole vault.
   */
  const listed = new Map<NotePath, string>()

  /**
   * `size:mtime` of each attachment this device uploaded and no listing has
   * shown it yet — the two things a listing hashes for an attachment.
   *
   * Without it the next catch-up found an attachment it had never listed,
   * announced it, and the store reloaded the whole vault for a file this very
   * device had just pasted.
   */
  const uploaded = new Map<NotePath, string>()

  /**
   * Attachments heard of on the change feed since the last listing. They are
   * in the store's own list of files by then, so a write under one of these
   * names means to replace the file: importing an export into the vault it
   * came from was refused for each of them, "already exists". Kept apart from
   * `listed`, which has to hold a listing's hash. With when each was last
   * heard of, by `clock`. One that `exists` found counts as well.
   */
  const announced = new Map<NotePath, number>()

  /** When another device's news of a name last came, by `clock`. */
  const newsAt = new Map<NotePath, number>()

  /**
   * The last change sent, or waiting to be sent, under each name: a save, a
   * delete, or a rename, which counts under both of its names.
   *
   * Changes to one note go out one at a time, in the order they were made,
   * because each is conditional on what the one before it left behind. A
   * delete or a second save sent while a save was still on its way carried
   * the hash from before that save, and was refused as another device's edit.
   * A rename sent then left the save's hash filed under the old name. And a
   * save, a delete or another rename of the *new* name, sent before the
   * rename was answered, reached the server while the note still had its old
   * one: it made a second note, or found nothing to delete, and the rename
   * was then refused or brought the deleted note back.
   */
  const inFlight = new Map<NotePath, Promise<void>>()

  /** Run `operation` once every earlier change to any of `paths` is answered. */
  function inOrder<T>(paths: readonly NotePath[], operation: () => Promise<T>): Promise<T> {
    const earlier = paths.flatMap((path) => inFlight.get(path) ?? [])
    const run = earlier.length > 0 ? Promise.all(earlier).then(operation) : operation()
    const settled = countUnderway(token, run)
    for (const path of paths) {
      inFlight.set(path, settled)
      lastSave.delete(path)
    }
    void settled.then(() => {
      for (const path of paths) if (inFlight.get(path) === settled) inFlight.delete(path)
    })
    return run
  }

  /**
   * This device's renames not yet settled, old name to new. The vault can show
   * one before its answer is here, or although its answer was lost, and that
   * is not another device's doing.
   */
  const moving = new Map<NotePath, NotePath>()

  /** One save of a note, from when it is asked for until it is answered. */
  interface Save {
    /** What to write. A newer save replaces it for as long as this one waits. */
    content: string
    /** The text it was typed on; see `conditionFor`. */
    base: string | null | undefined
    started: boolean
    /** The save of the same note, typed on the same text, waiting right behind this one. */
    next?: Save
    /** Set when the save before it was refused and took this text into its copy. */
    refused?: RemoteConflict
    done: Promise<void>
  }

  /** The last change to each name, when that change is a save. */
  const lastSave = new Map<NotePath, Save>()

  /**
   * The hash of every version this device has read or saved, by what it says.
   *
   * A save or a delete is conditional on the version its reader had in front
   * of them, and only the caller knows which that was: it says so by its text.
   * What this device last *heard* of the note is something else. A reload, a
   * read whose text was not shown, a rename, a refusal: each taught it another
   * PC's version while an older text was still on the screen or waiting to be
   * sent, and a save sent with that hash passed the check and replaced text
   * that was then in no file. Which hash goes with a text does not depend on
   * when it is asked, or on the name the note has by then.
   */
  const versions = new Map<string, string>()

  /**
   * What this device's own saves have made of each note: the conditions of the
   * saves that landed, and the one to use now instead of any of them. Text
   * typed while a save was on its way names the version from before that save.
   */
  const replaced = new Map<NotePath, { from: Set<string>; to: string }>()

  /**
   * What each note's saves said that never got an answer: the request failed
   * on the way (Wi-Fi dropping, a Tailscale relay changing), so this device
   * cannot tell whether the server wrote it.
   *
   * Often it did, and the next save — the reader typed on, so a different
   * body against the old hash — was refused against this device's own text,
   * which became a conflict copy beside a toast about another device. When a
   * save is refused, the note is read once: if it holds exactly one of these
   * texts, the refusal was this device's own save, and the save goes again
   * against it.
   */
  const unanswered = new Map<NotePath, Set<string>>()

  function noAnswer(path: NotePath, content: string): void {
    const sent = unanswered.get(path) ?? new Set()
    unanswered.set(path, sent.add(fingerprint(content)))
  }

  /**
   * When what is known about each path last changed, on `clock`: a save
   * answered, a delete, a rename, a read. A read only teaches its hash when
   * nothing newer has been learned about the path since it was sent.
   *
   * Two reads of one note — one per upsert, while another device is typing —
   * can come back out of order over a connection whose paths differ in
   * speed (Wi-Fi beside Tailscale, a relayed path). The older read, landing
   * last, left this device holding the older hash, and its next save was
   * refused as an edit from another device. A read that lands after the
   * note's own save, or after it was renamed or deleted away, is older than
   * those too, and is not learned either.
   */
  let clock = 0
  const learned = new Map<NotePath, number>()
  /** When the vault was last listed: what everything known before then dates from. */
  let listedAt = 0

  /**
   * What was known before the vault was listed to be read, until it has been.
   *
   * A listing says how the vault stands, not what the store shows. One whose
   * texts never came (`readAll` cut off) left this device taking notes and
   * attachments for known that it had never shown, and no later listing had
   * anything new to say of them.
   *
   * A note read meanwhile by itself is shown, texts or no texts, so what that
   * read said goes in here (see `read`). Forgotten along with the listing, it
   * stayed on the screen when it was then renamed or deleted elsewhere.
   */
  let unread: {
    hashes: Map<NotePath, string>
    listed: Map<NotePath, string>
    written: Map<NotePath, number>
    learned: Map<NotePath, number>
    listedAt: number
  } | null = null

  /** The vault was listed and not read: only what was learned since counts. */
  function unlist(): void {
    if (!unread) return
    const back = <T>(now: Map<NotePath, T>, old: Map<NotePath, T>): void => {
      for (const path of now.keys()) if (!old.has(path) && !learned.has(path)) now.delete(path)
      for (const [path, value] of old) if (!learned.has(path)) now.set(path, value)
    }
    back(hashes, unread.hashes)
    back(listed, unread.listed)
    back(written, unread.written)
    for (const [path, at] of unread.learned) if (!learned.has(path)) learned.set(path, at)
    listedAt = unread.listedAt
    unread = null
    owe()
  }

  /** The time of the file in `response`, as the server gives it with every read. */
  const writtenAt = (response: Response): number | undefined => {
    const mtime = response.headers.get('x-spacelink-mtime')
    return mtime === null ? undefined : Number(mtime)
  }

  /** What this device has now seen of `path`: what it says, the hash of that, and that it exists. */
  function know(path: NotePath, text: string, hash: string, mtime: number | undefined, at = ++clock): void {
    versions.set(fingerprint(text), hash)
    if (replaced.get(path)?.to !== `"${hash}"`) replaced.delete(path)
    hashes.set(path, hash)
    if (mtime !== undefined && Number.isFinite(mtime)) written.set(path, mtime)
    else written.delete(path)
    gone.delete(path)
    learned.set(path, at)
  }

  /**
   * This device's own save of `path`, sent with `match`, is what the vault now
   * holds. `base` is the text it was typed on, which `match` does not always
   * name: a note deleted elsewhere comes back with `*`, and what was typed
   * meanwhile still says it was made on the text from before.
   */
  function landed(
    path: NotePath,
    match: string | undefined,
    base: string | null | undefined,
    text: string,
    hash: string,
    mtime: number | undefined,
  ): void {
    const own = replaced.get(path)
    know(path, text, hash, mtime)
    if (match === undefined) return
    const now = `"${hash}"`
    const from = new Set(own?.to === match ? own.from : []).add(match)
    const before = typeof base === 'string' ? versions.get(fingerprint(base)) : undefined
    if (before !== undefined) from.add(`"${before}"`)
    from.delete(now)
    replaced.set(path, { from, to: now })
  }

  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
    authorization: `Bearer ${token}`,
    'x-spacelink-client': client,
    ...extra,
  })

  /** How long a change carrying `bytes` may wait for its answer; see `ANSWER_MS`. */
  const answered = (bytes: number): { signal?: AbortSignal } =>
    giveUpAfter((options.answerMs ?? ANSWER_MS) + Math.ceil((bytes / BYTES_PER_SECOND) * 1000))

  /** Requests under way that may only wait so long for an answer, and the ones waiting for their turn. */
  let bounding = 0
  const waiting: (() => void)[] = []

  /**
   * Ask the server. `carries`, the bytes of a change, bounds how long it may
   * take, from when it is sent and not from when it is asked for.
   *
   * No answer, or one that something between here and there
   * gave for it (a proxy says 502 or 504 while the server restarts, and may
   * say so of a change that was made), leaves this device not knowing: it
   * looks again by itself; see `owe`.
   *
   * Something only read is given up when this window ends the session, unless its
   * answer has begun, and ends as if refused. `ofChange` is for what is read in
   * the middle of a change.
   */
  async function request(
    path: string,
    init: RequestInit & { carries?: number; ofChange?: boolean } = {},
  ): Promise<Response> {
    const { carries, ofChange, ...rest } = init
    const whileSignedIn = init.method === undefined && !init.signal && !ofChange ? reading?.signal : undefined
    const bounded = carries !== undefined
    if (bounded) {
      while (bounding >= BOUNDED_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
      bounding += 1
    }
    const no = (): RemoteRefused => new RemoteRefused(refused(options.email ? 'account' : 'token', options.token))
    const limit = bounded ? answered(carries) : {}
    const stop = whileSignedIn && new AbortController()
    const giveUp = (): void => stop?.abort()
    let response: Response
    try {
      if (whileSignedIn?.aborted) throw no()
      whileSignedIn?.addEventListener('abort', giveUp)
      limit.signal?.addEventListener('abort', () => stop?.abort(limit.signal?.reason))
      response = await fetch(`${origin}${path}`, {
        ...rest,
        ...(stop ? { signal: stop.signal } : limit),
        headers: {
          ...headers(),
          // With every change, for the history. Every server allows it from another origin.
          ...(init.method === undefined ? {} : { 'x-spacelink-device': device }),
          ...(init.headers ?? {}),
        },
      })
    } catch {
      if (whileSignedIn?.aborted) throw no()
      owe()
      throw new Error(`Could not reach ${origin}. Your notes are safe; the change will be saved when it is back.`)
    } finally {
      whileSignedIn?.removeEventListener('abort', giveUp)
      if (bounded) {
        bounding -= 1
        waiting.shift()?.()
      }
    }
    if (response.status === 401) throw no()
    if (response.status >= 500) owe()
    return response
  }

  const probe = await probeServer(origin, token, options.email ? 'account' : 'token').catch((error: unknown) => {
    release()
    throw error
  })
  if (!probe.ok) {
    release()
    if (probe.refused) throw new RemoteRefused(probe.error)
    throw probe.said ? new RemoteSaid(probe.error) : new Error(probe.error)
  }
  const { features, you, history: historyAtFirst } = probe
  // An access token has no session to end: a vault opened with it stays open,
  // and the token good, when this device is told to forget it.
  const reading = options.email ? (readings.get(token) ?? new AbortController()) : undefined
  if (reading) readings.set(token, reading)

  /* ---- who may change what -------------------------------------------- */

  /** What the rules in force say, and those rules as text, to tell others from the same ones. */
  const rulesOf = ({ access, you: who }: ServerSays) => {
    const kind = who?.kind === 'ai' ? 'ai' : 'person'
    return { as: JSON.stringify([access ?? null, kind]), writable: mayWriteAnything(access, kind), of: accessBy(access, kind) }
  }
  let rules = rulesOf(probe)
  /**
   * What the server would not let this device change, though the rules it told
   * allow it: it names no folder that is hidden from whoever asks. Until the
   * stream comes back, which it does when the rules have changed.
   */
  const refusedHere = new Set<string>()
  const accessListeners = new Set<() => void>()
  let rulesAsked = 0

  /**
   * Ask for the rules again. They are not announced: whoever changes them has
   * the server end this device's stream, and it asks as it comes back. Resolves
   * to false when the server could not say, which is no reason to allow more.
   * `afresh`: what was refused may be asked for once more.
   */
  async function readRules(afresh = false): Promise<boolean> {
    const nth = ++rulesAsked
    const response = await request('/api/vault')
    // The folder is not there at the moment, say. The rules are as they were.
    if (response.status >= 500) return false
    if (!response.ok) return true
    const says = (await response.json().catch(() => null)) as Parameters<typeof readServerSays>[0]
    if (says === null) return false
    if (nth !== rulesAsked) return true
    const now = rulesOf(readServerSays(says))
    const tried = afresh && refusedHere.size > 0
    if (tried) refusedHere.clear()
    if (now.as === rules.as && !tried) return true
    rules = now
    for (const path of refusedHere) if (rules.of(path) !== 'write') refusedHere.delete(path)
    // What could not be saved is sent once the vault has been compared: a
    // catch-up does that now, or else one is made for it.
    if (afresh) owed = true
    else owe()
    for (const tell of [...accessListeners]) tell()
    return true
  }

  /**
   * A refused change, in the server's words. When it is over the rules, they are
   * others than this device thought: asked for at once, rather than when the
   * stream ends, so that what is typed is not sent to be refused again.
   * `path` is the file it was about; null where it could be either of two.
   */
  async function refusedChange(path: NotePath | null, response: Response, otherwise: string): Promise<Error> {
    if (response.status !== 403) return new Error(otherwise)
    if (path !== null && rules.of(path) === 'write' && !refusedHere.has(path)) {
      refusedHere.add(path)
      for (const tell of [...accessListeners]) tell()
    }
    void readRules().catch((error: unknown) => {
      if (error instanceof RemoteRefused) refuse(error.message)
    })
    return saidNo(await response.text().catch(() => ''), otherwise)
  }

  /** A failed answer to one of the requests that open the vault, as an error to throw. */
  const saidNo = (body: string, otherwise: string): Error => {
    try {
      const { error } = JSON.parse(body) as { error?: unknown }
      if (typeof error === 'string' && error !== '') return new RemoteSaid(error)
    } catch {
      /* not the server's own answer: a proxy's page, or nothing at all */
    }
    return new Error(otherwise)
  }

  /**
   * Ask for something long, and hand its body over as it arrives. Given up on
   * when nothing has come for a while (`FIRST_BYTE_MS`), or when the connection
   * breaks: the browser's own words for that, "network error", say nothing.
   *
   * The clock only runs while this device waits for the server. What the
   * caller does with a piece takes time too, and is not the server's silence.
   */
  async function receive(path: string): Promise<{ response: Response; pieces: AsyncGenerator<Uint8Array> }> {
    const { first, next } = options.silenceMs ?? { first: FIRST_BYTE_MS, next: NEXT_BYTE_MS }
    const stop = new AbortController()
    let timer = setTimeout(() => stop.abort(), first)
    let response: Response
    try {
      response = await request(path, { signal: stop.signal })
    } catch (error) {
      clearTimeout(timer)
      throw error
    }

    async function* pieces(): AsyncGenerator<Uint8Array> {
      const reader = response.body?.getReader()
      let whole = false
      try {
        while (reader) {
          const { done, value } = await reader.read()
          clearTimeout(timer)
          if (done) break
          yield value
          timer = setTimeout(() => stop.abort(), next)
        }
        whole = true
      } catch {
        owe()
        throw new Error(`Could not reach ${origin}. The connection was lost before everything had arrived.`)
      } finally {
        clearTimeout(timer)
        if (!whole) stop.abort()
      }
    }
    return { response, pieces: pieces() }
  }

  /** All of `pieces`, as text. */
  async function textOf(pieces: AsyncGenerator<Uint8Array>): Promise<string> {
    const decoder = new TextDecoder()
    let text = ''
    for await (const piece of pieces) text += decoder.decode(piece, { stream: true })
    return text + decoder.decode()
  }

  /* ---- change stream ------------------------------------------------ */

  const listeners = new Set<(change: VaultChange) => void>()
  /** Who wants to hear of new entries in the history, and of suggestions; see `VaultHistory.watch`. */
  const historians = { history: new Set<Told<HistoryNews>>(), proposal: new Set<Told<ProposalNews>>() }
  let stream: EventSource | null = null
  /** See `awaySince`. */
  const reach = { since: null as number | null, tell: new Set<() => void>() }
  function reached(since: number | null): void {
    if (since === reach.since) return
    reach.since = since
    for (const tell of [...reach.tell]) tell()
  }
  let reconnectDelay = RECONNECT_MIN_MS
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  /** A file is gone: nothing is known about it any more, except that. */
  function forget(path: NotePath): void {
    hashes.delete(path)
    written.delete(path)
    listed.delete(path)
    uploaded.delete(path)
    announced.delete(path)
    unanswered.delete(path)
    replaced.delete(path)
    gone.add(path)
    learned.set(path, ++clock)
  }

  /** Whether this device takes `path` for a file that is there. */
  const isKnown = (path: NotePath): boolean =>
    hashes.has(path) || listed.has(path) || uploaded.has(path) || announced.has(path)

  /**
   * This device wrote `size` bytes to `path`. An attachment, a base and a
   * canvas included, is then told from another device's by the next listing.
   */
  function uploadedNow(path: NotePath, size: number, mtime: number | undefined): void {
    if (!isMarkdown(path) && typeof mtime === 'number') uploaded.set(path, `${size}:${mtime}`)
  }

  /** A file moved: what is known about it moves with it. */
  function carry(from: NotePath, to: NotePath): void {
    const move = <T>(known: Map<NotePath, T>): void => {
      const value = known.get(from)
      known.delete(from)
      if (value !== undefined) known.set(to, value)
    }
    move(hashes)
    move(written)
    move(listed)
    move(uploaded)
    move(unanswered)
    move(replaced)
    if (announced.delete(from)) announced.set(to, ++clock)
    gone.add(from)
    if (hashes.has(to)) gone.delete(to)
    learned.set(from, ++clock)
    learned.set(to, ++clock)
  }

  /**
   * Set when a stream fails, so the next one to open knows to catch up even
   * without a listing to compare with. Cleared only once a catch-up has
   * actually been made.
   */
  let dropped = false

  /**
   * Set once this device has listed the vault or read the bundle — once there
   * is something to compare a listing with.
   *
   * From then on every stream that opens catches up, the first one included.
   * Opening a vault lists it and reads the bundle before the stream is asked
   * for, and that takes seconds on a large one; a save made elsewhere in
   * between was announced to nobody here, and the device showed the old note
   * until a reload, then turned its next edit into a conflict copy.
   */
  let baseline = false

  /** A catch-up that failed, waiting to be tried again while its stream stays open. */
  let catchUpTimer: ReturnType<typeof setTimeout> | null = null
  let catchUpDelay = RECONNECT_MIN_MS

  /**
   * Set when a request got no answer from the server, until this device has
   * caught up and the store has been told that what is unsaved can be sent
   * again (`reachable`).
   *
   * Nothing else sends it: the reader was told the change would be saved when
   * the server is back, and a note not typed in again stayed unsaved for good
   * — after an ordinary restart of the server, the last thing typed was only
   * in this window. And nothing else finds out what became of a delete or an
   * upload whose answer was lost, or reads a note whose read failed.
   */
  let owed = false
  let owedTimer: ReturnType<typeof setTimeout> | null = null
  let owedDelay = RECONNECT_MIN_MS * 2

  /** A request did not get through: look again shortly, and send what is unsaved. */
  function owe(): void {
    owed = true
    if (owedTimer !== null || refusedForGood || listeners.size === 0) return
    // While the feed is down, coming back and catching up is the time for it;
    // see `startCatchUp`. This is for a failure the feed never noticed.
    owedTimer = setTimeout(() => {
      owedTimer = null
      // A catch-up waiting to be tried again settles it.
      if (stream === null || dropped || catchUpTimer !== null) return
      if (baseline) startCatchUp(stream)
      else settleOwed()
    }, owedDelay)
    owedDelay = Math.min(owedDelay * 2, RECONNECT_MAX_MS)
  }

  /** Tell the store the server is there again, when it is waiting to hear it. */
  function settleOwed(): void {
    if (!owed) return
    owed = false
    emit({ type: 'reachable' })
  }

  /**
   * Set when the server has refused this device's credential for good: the
   * session was ended, the password changed, the token rotated. Nothing
   * reconnects after that; retrying a 401 is not an outage being waited out.
   */
  let refusedForGood = false

  /**
   * Set once this server has been heard beating, on any stream. Only then is
   * silence a sign of death: an older server sends no named heartbeat, and a
   * quiet stream from it is not dead, only quiet. Against such a server the
   * watchdog never arms, and the stream behaves exactly as it always did.
   * Kept for the adapter's life: the server beats as soon as a stream opens,
   * and a stream that comes back after a drop is watched from its first moment.
   */
  let heartbeats = false
  /** When the open stream last said anything, by the wall clock (see `stale`). */
  let lastHeard = 0
  /** Fires when the open stream has been silent for `STALE_AFTER_MS`. */
  let watchdog: ReturnType<typeof setTimeout> | null = null

  /**
   * Bring this device level with the server: after the stream was down, and
   * when it first opens after a listing.
   *
   * One listing, compared with what this device last knew, announced as the
   * changes the stream would have carried. It never learns a note's new hash
   * itself — that is the store's read, as for a live change — and it skips any
   * path whose hash moved while the listing was on its way: that is this
   * device's own save landing, or a read, and the listing may predate it.
   *
   * Belongs to the stream it was started for: if that stream is gone by the
   * time the listing arrives, nothing is announced and the next stream to open
   * does the whole thing again. Resolves to whether it was made.
   */
  async function catchUp(opened: EventSource): Promise<boolean> {
    const before = new Map(hashes)
    const listedBefore = new Map(listed)
    // In the store's list of files as well, though no listing has shown them.
    const unlisted = [...announced.keys(), ...uploaded.keys()]
    // The hash alone does not tell that a note moved: one deleted and made
    // again with the text it had has the same one, and a listing from between
    // the two took it off the screen.
    const asked = ++clock
    const since = (path: NotePath): boolean =>
      (learned.get(path) ?? listedAt) > asked || (announced.get(path) ?? 0) > asked
    let files: RemoteFile[]
    try {
      // The rules count first, so that a note that is gone from the listing, or
      // is not to be changed any more, is known to be that when the listing is
      // compared. Asked for together: on a slow link a wait for one and then the
      // other keeps what is unsaved back for longer.
      const listing = request('/api/files')
      // Heard below. Without this one that fails before the rules are there is nobody's.
      listing.catch(() => {})
      const ruled = await readRules(true).catch((error: unknown) => error)
      if (ruled !== true) {
        // Not left unread: that would hold the connection.
        listing.then((answer) => answer.body?.cancel()).catch(() => {})
        if (ruled === false) return false
        throw ruled
      }
      const response = await listing
      if (!response.ok) return false
      files = ((await response.json()) as { files: RemoteFile[] }).files
    } catch (error) {
      if (error instanceof RemoteRefused) refuse(error.message)
      return false // still away; tried again while the stream stays open
    }
    if (stream !== opened) return false
    if (listeners.size === 0) return true

    // Not news either way: the rename itself finds out what became of it.
    const own = new Set([...moving.keys(), ...moving.values()])
    const present = new Map<NotePath, string>()
    const notes: NotePath[] = []
    const attachments: NotePath[] = []
    for (const file of files) {
      let path: NotePath
      try {
        path = canonicalPath(file.path)
      } catch {
        continue
      }
      present.set(path, file.hash)
      if (own.has(path)) continue
      if (file.isMarkdown) {
        // The same text written again, with nothing else to tell of it.
        if (file.hash === hashes.get(path)) written.set(path, file.mtime)
        if (file.hash !== before.get(path) && hashes.get(path) === before.get(path)) notes.push(path)
      } else if (file.hash !== listed.get(path) && listed.get(path) === listedBefore.get(path)) {
        listed.set(path, file.hash)
        // This device's own upload, now showing in a listing: known, not news.
        if (uploaded.get(path) === `${file.size}:${file.mtime}`) {
          uploaded.delete(path)
          continue
        }
        // Each one: the store adds an announced attachment to its listing,
        // and only that one.
        attachments.push(path)
      }
    }

    const vanished: NotePath[] = []
    for (const path of new Set([...before.keys(), ...listedBefore.keys(), ...unlisted])) {
      if (present.has(path) || own.has(path) || since(path)) continue
      if (hashes.get(path) !== before.get(path) || listed.get(path) !== listedBefore.get(path)) continue
      vanished.push(path)
    }

    // A note that went, and one that appeared with exactly its bytes, is a
    // rename made elsewhere — announced as one, as the stream would have.
    // As a remove and an upsert, a note with an unsaved edit here kept its old
    // name (the store ignores a remove of a note it has unsaved edits in) and
    // its next save brought that name back beside the renamed note. Paired
    // only when the hash names one note on each side, and the file has the
    // time of the one that went: two notes can hold the same text without
    // being the same note — two empty ones, two made from one template — and
    // an edit of the one deleted was then saved into the other.
    const appeared = new Map<string, RemoteFile[]>()
    for (const file of files) {
      if (!file.isMarkdown) continue
      let path: NotePath
      try {
        path = canonicalPath(file.path)
      } catch {
        continue
      }
      if (before.has(path) || hashes.has(path) || own.has(path)) continue
      appeared.set(file.hash, [...(appeared.get(file.hash) ?? []), { ...file, path }])
    }
    const went = new Map<string, NotePath[]>()
    for (const path of vanished) {
      const hash = before.get(path)
      if (hash !== undefined && isMarkdown(path)) went.set(hash, [...(went.get(hash) ?? []), path])
    }
    const renamed = new Map<NotePath, NotePath>()
    for (const [hash, from] of went) {
      const to = appeared.get(hash)
      if (from.length !== 1 || to?.length !== 1) continue
      if (written.get(from[0]!) === to[0]!.mtime) renamed.set(from[0]!, to[0]!.path)
    }

    for (const path of vanished) {
      const to = renamed.get(path)
      if (to !== undefined) {
        carry(path, to)
        emit({ type: 'rename', from: path, to })
        continue
      }
      forget(path)
      emit({ type: 'remove', path })
    }
    // What a save of this device's says while the vault is listed is about the
    // note as that save left it, and what was done to it elsewhere since is in
    // this listing alone. When the two do not agree, the note is read.
    for (const path of new Set([...hashes.keys(), ...inFlight.keys()])) {
      const known = before.get(path)
      const saving = inFlight.get(path)
      if (!isMarkdown(path) || own.has(path) || (!saving && hashes.get(path) === known && !since(path))) continue
      if (known !== undefined && present.get(path) === known) continue
      void Promise.resolve(saving).then(() => {
        if (hashes.has(path) && hashes.get(path) !== present.get(path)) emit({ type: 'upsert', path })
      })
    }
    const arrived = new Set(renamed.values())
    for (const path of notes) if (!arrived.has(path)) emit({ type: 'upsert', path })
    for (const path of attachments) emit({ type: 'upsert', path })
    return true
  }

  /**
   * Catch up for `opened`, and keep trying while it stays open.
   *
   * The stream can open while the listing cannot be had: a host restarted
   * before the drive holding its vault was mounted answers 503 for the listing
   * and 200 for the stream. One failed listing used to be the end of it, and
   * the device stayed behind for good, with no notice, while the stream
   * carried on as if all were well.
   */
  function startCatchUp(opened: EventSource): void {
    void catchUp(opened).then((made) => {
      if (made) {
        if (stream === opened) dropped = false
        catchUpDelay = RECONNECT_MIN_MS
        // After what changed elsewhere is known, not before: an edit of a note
        // renamed there goes out under the new name.
        settleOwed()
        return
      }
      if (refusedForGood || stream !== opened || listeners.size === 0) return
      catchUpTimer = setTimeout(() => {
        catchUpTimer = null
        if (stream === opened) startCatchUp(opened)
      }, catchUpDelay)
      catchUpDelay = Math.min(catchUpDelay * 2, RECONNECT_MAX_MS)
    })
  }

  function stopCatchingUp(): void {
    if (catchUpTimer !== null) clearTimeout(catchUpTimer)
    catchUpTimer = null
    catchUpDelay = RECONNECT_MIN_MS
  }

  /**
   * The credential is no longer accepted: stop, and say so.
   *
   * A device that is only showing notes — a reader, a wall display — never
   * saves, so the refused save that tells everyone else never comes. The
   * server closes a revoked session's stream within five seconds; the device
   * took that for an outage and retried a 401 every thirty seconds for good,
   * while the notes on screen quietly stopped changing.
   */
  function refuse(message: string): void {
    if (refusedForGood) return
    refusedForGood = true
    stopCatchingUp()
    stopWatching()
    if (reconnectTimer !== null) clearTimeout(reconnectTimer)
    reconnectTimer = null
    stream?.close()
    stream = null
    emit({ type: 'refused', message })
  }

  /* ---- the watchdog ----------------------------------------------- */

  function stopWatchdog(): void {
    if (watchdog !== null) clearTimeout(watchdog)
    watchdog = null
  }

  /**
   * Whether the open stream has been silent too long to be alive.
   *
   * By the wall clock, not by a timer alone: a timer does not run while the
   * machine sleeps — on some systems the clock it counts on stops too — so a
   * laptop opened after an hour can find its watchdog still waiting out the
   * thirty seconds it had left. `Date.now()` has moved on regardless.
   */
  function stale(): boolean {
    return heartbeats && stream !== null && Date.now() - lastHeard >= STALE_AFTER_MS
  }

  /** (Re)arm the watchdog for whatever is left of the open stream's allowance. */
  function armWatchdog(): void {
    stopWatchdog()
    if (!heartbeats || stream === null || refusedForGood) return
    const opened = stream
    const left = Math.max(0, lastHeard + STALE_AFTER_MS - Date.now())
    watchdog = setTimeout(() => {
      watchdog = null
      if (stream !== opened) return
      if (stale()) lose(opened)
      else armWatchdog()
    }, left)
  }

  /** `opened` said something — an event, a heartbeat, or opening at all. */
  function heard(opened: EventSource): void {
    if (stream !== opened) return
    lastHeard = Date.now()
    armWatchdog()
  }

  /**
   * The page is back — shown again, or the network returned — which is
   * exactly when a stream is most likely to have died unnoticed: the machine
   * slept, or changed networks, while nothing was looking.
   *
   * A stale stream is dropped now rather than when its watchdog gets round to
   * it. A reconnect waiting out its back-off is brought forward when the
   * network comes back: the wait was for a network that was not there.
   */
  function wake(event: Event): void {
    if (refusedForGood || listeners.size === 0) return
    if (event.type === 'visibilitychange' && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return
    }
    if (stream !== null) {
      if (stale()) lose(stream)
      return
    }
    if (event.type === 'online' && reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
      reconnectDelay = RECONNECT_MIN_MS
      connect()
    }
  }

  let watchingPage = false
  function watchPage(): void {
    if (watchingPage) return
    watchingPage = true
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', wake)
    if (typeof window !== 'undefined') window.addEventListener('online', wake)
  }

  /** Everything the stream keeps running for its own sake, stopped. */
  function stopWatching(): void {
    stopWatchdog()
    if (owedTimer !== null) clearTimeout(owedTimer)
    owedTimer = null
    if (!watchingPage) return
    watchingPage = false
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', wake)
    if (typeof window !== 'undefined') window.removeEventListener('online', wake)
  }

  /** One cheap request after a stream fails, to tell a refusal from an outage. */
  let checking = false
  async function checkCredential(): Promise<void> {
    if (checking || refusedForGood) return
    checking = true
    try {
      // `EventSource` hides the status of a failed connection, so the stream
      // itself cannot say whether it was refused.
      await request('/api/auth/me', withinReach())
    } catch (error) {
      if (error instanceof RemoteRefused) refuse(error.message)
      // Anything else is the network: the reconnect already scheduled waits it out.
    } finally {
      checking = false
    }
  }

  function emit(change: VaultChange): void {
    for (const listener of listeners) listener(change)
  }

  /** Pass on what a `history` or `proposal` event says, unless it makes no sense. */
  function tellHistorians(of: 'history' | 'proposal', data: string): void {
    let news: HistoryNews & ProposalNews
    try {
      const said = JSON.parse(data) as HistoryNews & ProposalNews
      if (typeof said.id !== 'string' || typeof (of === 'history' ? said.actor.name : said.state) !== 'string') return
      const from = said.from === undefined ? {} : { from: canonicalPath(said.from) }
      news = { ...said, path: canonicalPath(said.path), ...from }
    } catch {
      return
    }
    for (const tell of historians[of]) tell(news)
  }

  function connect(): void {
    if (typeof EventSource !== 'function' || listeners.size === 0 || refusedForGood) return
    // Already connected, or already on the way back. Without this, a watcher
    // added between an error and the reconnect it scheduled opened a second
    // stream, and the pending reconnect then opened a third — leaving two live
    // connections announcing every change twice, and one of them held by
    // nothing: `stream` points at the newest, so disposing every watcher
    // closed one and left the other open for the life of the page, still
    // counted by the server as a device to write to.
    if (stream || reconnectTimer !== null) return
    // EventSource cannot carry an Authorization header, so the token rides in
    // the query string. It never leaves the connection to this server, and the
    // server treats both places the same.
    const opened = new EventSource(`${origin}/api/events?token=${encodeURIComponent(token)}`)
    stream = opened
    watchPage()
    // Watched from the start, once the server is known to beat: a connection
    // that hangs before it opens is as dead as one that dies after.
    heard(opened)
    // The heartbeat. A named event, so `onmessage` never sees it — and nor
    // does an older client, which listens with nothing else.
    opened.addEventListener('ping', () => {
      heartbeats = true
      heard(opened)
    })
    opened.onopen = () => {
      heard(opened)
      reached(null)
      reconnectDelay = RECONNECT_MIN_MS
      // Whatever changed while there was no stream — down after a drop, or not
      // yet open after the vault was listed — was announced to nobody here,
      // and the server keeps no backlog to replay. A laptop that slept through
      // another device's edit went on showing the old note until somebody
      // reloaded the page.
      if (baseline || dropped) startCatchUp(opened)
      // The same for the history, which has no listing to compare with.
      for (const tell of [...historians.history, ...historians.proposal]) tell(null)
      asking = null
      modelling = null
      for (const tell of [...askers]) tell(null)
    }
    // A named event as well, for the same reason. One comes for this device's
    // own changes too: their entries are as new to the list as any.
    for (const of of ['history', 'proposal'] as const) {
      opened.addEventListener(of, (event) => {
        heard(opened)
        tellHistorians(of, (event as MessageEvent<string>).data)
      })
    }
    opened.onmessage = (event: MessageEvent<string>) => {
      heard(opened)
      let change: (VaultChange & { origin?: string; hash?: string }) | null = null
      try {
        change = JSON.parse(event.data)
      } catch {
        return
      }
      if (!change) return
      // Only what the server announces. `refused` is this adapter's own word,
      // never something a stream gets to say.
      if (change.type !== 'upsert' && change.type !== 'remove' && change.type !== 'rename') return
      // Exactly as the listing spells them, so they match the store's paths.
      let path: NotePath | undefined
      let from: NotePath | undefined
      let to: NotePath | undefined
      try {
        path = change.path ? canonicalPath(change.path) : undefined
        from = change.from ? canonicalPath(change.from) : undefined
        to = change.to ? canonicalPath(change.to) : undefined
      } catch {
        return
      }
      if (change.origin === client) {
        hearOwn(change.type, change.hash, path, from, to)
        return
      }
      for (const name of [path, from, to]) if (name !== undefined) newsAt.set(name, ++clock)
      // An upsert does NOT teach this device the new hash. Knowing a hash means
      // "I have seen this version", and nothing has been seen yet: the store
      // reads the note, which learns the hash, unless the note has unsaved
      // edits — and then the stale hash is exactly what makes the next save a
      // conflict copy. Learning it here let that save pass the check and write
      // over the other device's version without a word.
      if (change.type === 'remove' && path) forget(path)
      if (change.type === 'upsert' && path && !isMarkdown(path)) announced.set(path, ++clock)
      // A rename done elsewhere: the bytes, and so the hash, travel with the
      // file. Left filed under the old name, the next save of the new one
      // would carry no If-Match and write over whatever that device did next.
      if (change.type === 'rename' && from && to) carry(from, to)
      emit({ type: change.type, path, from, to })
    }
    opened.onerror = () => lose(opened)
  }

  /**
   * A change this device made itself, coming back on the feed. Nearly always
   * it is known already, or its answer is about to say so.
   *
   * Not when something older arrives in between: another device deleted or
   * renamed the note, this one had not heard of that yet and made the name
   * anew, and then the older news took the new note off the screen. And not
   * when the request was given up on and reached the server later. The file is
   * looked at again then, rather than the change taken at its word, since it
   * may be old news itself by now.
   *
   * `at` is when it came: a file that is not a note is not looked at, and what
   * another device did to it since, while this waited, stands.
   */
  function hearOwn(
    type: VaultChange['type'],
    hash?: string,
    path?: NotePath,
    from?: NotePath,
    to?: NotePath,
    at = ++clock,
  ): void {
    const known = (name: NotePath): boolean =>
      isMarkdown(name) ? hashes.has(name) : listed.has(name) || uploaded.has(name) || announced.has(name)
    const current = (name: NotePath | undefined): NotePath | undefined =>
      name !== undefined && !isMarkdown(name) && (newsAt.get(name) ?? 0) > at ? undefined : name
    const there = current(type === 'rename' ? to : type === 'upsert' ? path : undefined)
    const away = current(type === 'rename' ? from : type === 'remove' ? path : undefined)
    // Mostly the very change that waits for its answer, which says it all. But
    // it may be an earlier one the server got late.
    const waiting = [there, away].flatMap((name) => (name === undefined ? [] : (inFlight.get(name) ?? [])))
    if (waiting.length > 0) {
      void Promise.all(waiting).then(() => hearOwn(type, hash, path, from, to, at))
      return
    }
    if (away !== undefined && known(away)) {
      if (isMarkdown(away)) emit({ type: 'upsert', path: away })
      else {
        forget(away)
        emit({ type: 'remove', path: away })
      }
    }
    // Not the text this device last saw there: that of a save it gave up on.
    const other = hash !== undefined && there !== undefined && isMarkdown(there) && hashes.get(there) !== hash
    if (there !== undefined && (other || !known(there))) {
      if (!isMarkdown(there)) announced.set(there, ++clock)
      emit({ type: 'upsert', path: there })
    }
  }

  /**
   * `opened` is gone — it said so, or the watchdog decided it had died
   * without saying. Close it and come back the one way there is: after the
   * back-off, through `connect`, whose `onopen` then catches up on whatever
   * was announced while nobody here was listening.
   */
  function lose(opened: EventSource): void {
    if (stream !== opened) return
    opened.close()
    stream = null
    dropped = true
    stopCatchingUp()
    stopWatchdog()
    if (listeners.size === 0) return
    // A connection that died without saying was away before anybody noticed.
    if (reach.since === null) reached(heartbeats ? lastHeard : Date.now())
    // Back off, so a server that is down does not turn into a reconnect storm.
    reconnectTimer = setTimeout(() => {
      // Cleared before connecting, not after: it is what marks "on the way
      // back", and connect() refuses to run while it is set.
      reconnectTimer = null
      connect()
    }, reconnectDelay)
    reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS)
    void checkCredential()
  }

  /** When the copy each note is waiting for was first asked for, which its name says. */
  const copying = new Map<NotePath, Date>()

  /**
   * Keep this device's version beside the server's, under a name nobody has.
   *
   * Written create-only: a name that is taken — another device's copy made in
   * the same second, or any file at all — is never written over; the next name
   * is tried instead. Returns the name it was written under.
   */
  async function keepCopy(target: NotePath, content: string): Promise<NotePath> {
    // One that got no answer is sent again under the name it had: if it was
    // written after all, that is the copy, not the first of two.
    const when = copying.get(target) ?? new Date()
    copying.set(target, when)
    let status = 409
    for (let attempt = 1; attempt <= COPY_ATTEMPTS; attempt += 1) {
      const conflictPath = conflictPathFor(target, when, tag, attempt)
      const copy = await request(`/api/file?path=${encodeURIComponent(conflictPath)}`, {
        method: 'PUT',
        headers: { 'content-type': 'text/markdown; charset=utf-8', 'if-match': '*' },
        body: content,
        carries: utf8Length(content),
      })
      status = copy.status
      if (status === 409) continue
      if (!copy.ok) break
      const saved = (await copy.json().catch(() => ({}))) as { hash?: string; mtime?: number }
      if (saved.hash) know(conflictPath, content, saved.hash, saved.mtime)
      copying.delete(target)
      return conflictPath
    }
    // RemoteConflict means "your version was kept". When the copy could not
    // be written — a name too long, a full disk — that promise would have the
    // store clear the note's unsaved flag and load the server's text over the
    // only copy of this one. An ordinary failure keeps the note marked, and
    // the hash is left as it was so the next save is refused again rather
    // than writing over the other device's text.
    throw new Error(
      `Could not save "${target}": it changed on another device, and a copy of this version could not be written (${status}).`,
    )
  }

  /**
   * Whether `target` was refused over this device's own save that never got
   * an answer: it holds exactly the text of one. That version is then taken as
   * this device's, so the same change sent again is made on it.
   */
  async function ownSaveLanded(
    target: NotePath,
    match: string | undefined,
    base: string | null | undefined,
  ): Promise<boolean> {
    const sent = unanswered.get(target)
    if (sent === undefined) return false
    // Asked once: kept until there is an answer, so a check the network cuts
    // off is made again on the next save rather than lost.
    const response = await request(`/api/file?path=${encodeURIComponent(target)}`, { carries: 0, ofChange: true })
    unanswered.delete(target)
    if (!response.ok) return false
    const text = await response.text()
    const etag = response.headers.get('etag')
    if (!etag || !sent.has(fingerprint(text))) return false
    landed(target, match, base, text, etag.replace(/^"|"$/g, ''), writtenAt(response))
    return true
  }

  /**
   * Keep the text of a refused save beside the server's version: the newest
   * there is of it. The reader typed on while the save was on its way, and
   * the save of that text is waiting behind it; it belongs in the same copy,
   * and is not sent. Another may be asked for while the copy is being written,
   * and then the copy is brought up to date.
   *
   * The copy is announced either way: written but not brought up to date, it
   * is still a file in the vault. And it counts as one nobody here has seen
   * until the store has read it, so that a read that fails is made up for by
   * the next listing.
   */
  async function keepNewest(target: NotePath, save: Save): Promise<RemoteConflict> {
    let content = save.next?.content ?? save.content
    const conflictPath = await keepCopy(target, content)
    try {
      for (let newer = save.next?.content; newer !== undefined && newer !== content; newer = save.next?.content) {
        const known = hashes.get(conflictPath)
        const response = await request(`/api/file?path=${encodeURIComponent(conflictPath)}`, {
          method: 'PUT',
          headers: {
            'content-type': 'text/markdown; charset=utf-8',
            ...(known === undefined ? {} : { 'if-match': `"${known}"` }),
          },
          body: newer,
          carries: utf8Length(newer),
        })
        if (!response.ok) {
          throw new Error(`Could not save "${target}": it changed on another device, and the copy of this version could not be brought up to date (${response.status}).`)
        }
        const saved = (await response.json().catch(() => ({}))) as { hash?: string; mtime?: number }
        if (saved.hash) know(conflictPath, newer, saved.hash, saved.mtime)
        content = newer
      }
    } finally {
      hashes.delete(conflictPath)
      // The store lists it now, and is told when it has gone by the time the
      // stream comes back. A note is known again once the store has read it.
      if (!isMarkdown(conflictPath)) announced.set(conflictPath, ++clock)
      emit({ type: 'upsert', path: conflictPath })
    }
    return new RemoteConflict(target, conflictPath, content)
  }

  /**
   * The `if-match` for a change to `target` made on the text `base`: `null`
   * for a note the vault has never held, `undefined` when the caller does not
   * say and what this device last saw of the note has to do.
   */
  function conditionFor(target: NotePath, base: string | null | undefined): string | undefined {
    const known = hashes.get(target)
    // A path this device knows was deleted, here or elsewhere: create-only,
    // `*`. A note deleted elsewhere while it was typed in comes back, and
    // never over one made there since.
    if (known === undefined && gone.has(target)) return '*'
    if (base === undefined) {
      // So is a path it has never heard of, once it has listed the vault: the
      // listing named every note there was, so a note this device has not seen
      // since was made elsewhere after it, and is not this device's to replace.
      // Before any listing (an adapter used on its own), a path never heard of
      // is written as asked, as every other adapter does.
      if (known !== undefined) return `"${known}"`
      return baseline ? '*' : undefined
    }
    // A text this device has no hash for matches nothing, so nothing is
    // replaced on the strength of it.
    const match = base === null ? '*' : `"${versions.get(fingerprint(base)) ?? 'unknown'}"`
    const own = replaced.get(target)
    return own?.from.has(match) ? own.to : match
  }

  /** A note's save, once every earlier change to the note is answered. */
  async function writeNote(target: NotePath, save: Save): Promise<void> {
    save.started = true
    if (save.refused) throw save.refused
    const match = conditionFor(target, save.base)
    const { content } = save
    let response: Response
    try {
      response = await request(`/api/file?path=${encodeURIComponent(target)}`, {
        method: 'PUT',
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          ...(match === undefined ? {} : { 'if-match': match }),
        },
        body: content,
        carries: utf8Length(content),
      })
    } catch (error) {
      // No answer: the server may or may not hold this text now.
      if (!(error instanceof RemoteRefused)) noAnswer(target, content)
      throw error
    }

    if (response.status === 409) {
      await response.text().catch(() => '')
      // Refused over this device's own save whose answer was lost: the note
      // holds that save, now seen, and this one goes again on top of it.
      if (await ownSaveLanded(target, match, save.base)) return writeNote(target, save)
      // Somebody else got there first. Keep this device's version beside the
      // server's rather than choosing a winner, and let the change feed bring
      // the server's version down.
      const conflict = await keepNewest(target, save)
      if (save.next) save.next.refused = conflict
      // Only the new copy is announced. Reloading the original is the store's
      // job, in the same step that clears the note's unsaved flag — announcing
      // it here would race that flag and leave the note dirty forever, saving
      // a fresh conflict copy on every retry.
      throw conflict
    }

    if (!response.ok) {
      if (response.status >= 500) noAnswer(target, content)
      throw await refusedChange(target, response, `Could not save "${target}" (${response.status}).`)
    }
    owedDelay = RECONNECT_MIN_MS * 2
    unanswered.delete(target)
    const saved = (await response.json().catch(() => ({}))) as { hash?: string; mtime?: number }
    gone.delete(target)
    uploadedNow(target, utf8Length(content), saved.mtime)
    if (saved.hash) landed(target, match, save.base, content, saved.hash, saved.mtime)
    // Saved, but the connection went before it said as what: the next save is
    // told apart from another device's the same way.
    else noAnswer(target, content)
  }

  /** A delete, once every earlier change to the file is answered. */
  async function removeFile(target: NotePath, base: string | null | undefined): Promise<void> {
    // Renamed or deleted away, and not seen since: nothing of this device's
    // is there to delete. A delete sent anyway would carry no condition and
    // take whatever another device has made under the name since. Heard of
    // since, it is there: a picture another device took away and put back.
    if (gone.has(target) && !isKnown(target)) throw new Error(`File not found: ${target}`)
    // Conditional on the version the reader was throwing away, as a save is:
    // deleting a note another device has changed since destroyed that device's
    // newer text, with no copy anywhere. Any other file only when the caller
    // says what it held, as for a base or a canvas, or that there was none:
    // an attachment's known hash is the listing's size-and-mtime one, which
    // the server would never match.
    let match = isMarkdown(target) || base !== undefined ? conditionFor(target, base) : undefined
    // `*` asks for a file to be deleted whatever it says. This device never
    // had the note in the vault, so whatever is there is somebody else's.
    if (match === '*') match = base === undefined ? undefined : '"unknown"'
    const sent = ++clock
    const response = await request(`/api/file?path=${encodeURIComponent(target)}`, {
      method: 'DELETE',
      ...(match === undefined ? {} : { headers: { 'if-match': match } }),
      carries: 0,
    })
    // Nothing about a file that is not there is known any more, except what
    // was heard since: another device renamed a note to this name, right after
    // the delete, and what is typed in that one is made on what it holds.
    const forgetDeleted = (): void => {
      if ((learned.get(target) ?? listedAt) < sent) forget(target)
    }
    // What every other adapter says for a file that is not there.
    if (response.status === 404) {
      forgetDeleted()
      throw new Error(`File not found: ${target}`)
    }
    // Not learned from the refusal, for the reason a refused save is not:
    // the store reads the note, which is how this device sees that version.
    if (response.status === 409) {
      if (await ownSaveLanded(target, match, base)) return removeFile(target, base)
      throw new RemoteDeleteConflict(target)
    }
    if (!response.ok) throw await refusedChange(target, response, `Could not delete "${target}" (${response.status}).`)
    forgetDeleted()
  }

  /**
   * Whether the vault holds a rename this device never got an answer for: the
   * old name is gone, and there is a file under the new one that was not there
   * before. `null` when the server cannot be asked either.
   */
  async function hasMoved(source: NotePath, target: NotePath): Promise<boolean | null> {
    if (hashes.has(target) || listed.has(target)) return false
    try {
      const response = await request('/api/files', { carries: 0, ofChange: true })
      if (!response.ok) return null
      const there = new Set<NotePath>()
      for (const file of ((await response.json()) as { files: RemoteFile[] }).files) {
        try {
          there.add(canonicalPath(file.path))
        } catch {
          // Not a name this device can use, so neither of these two.
        }
      }
      return there.has(target) && !there.has(source)
    } catch (error) {
      if (error instanceof RemoteRefused) throw error
      return null
    }
  }

  /**
   * A rename, once every earlier change under either name is answered.
   *
   * Refused, it is over: the caller puts the note back. Not answered, nobody
   * can tell yet. It often did happen, and putting the note back then left
   * this device typing in a name the vault no longer had, which the next save
   * turned into a second note, with every rewritten link undone. So it asks,
   * and sends the rename again if it did not happen; that is safe to do twice,
   * since a rename never replaces a file.
   *
   * Resolves to why it was refused, or to null when it was made.
   */
  async function moveFile(
    source: NotePath,
    target: NotePath,
    marks: Record<string, string> = {},
  ): Promise<{ status: number; error: string } | null> {
    moving.set(source, target)
    try {
      for (let attempt = 0; ; attempt += 1) {
        let response: Response
        try {
          response = await request('/api/rename', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...marks },
            body: JSON.stringify({ from: source, to: target }),
            carries: 0,
          })
        } catch (error) {
          const wait = RENAME_RETRIES_MS[attempt]
          if (error instanceof RemoteRefused || wait === undefined) throw error
          await new Promise((resolve) => setTimeout(resolve, wait))
          if (await hasMoved(source, target)) break
          continue
        }
        if (response.ok) break
        if (response.status === 403) {
          const { message } = await refusedChange(null, response, `Could not rename "${source}" (403).`)
          return { status: 403, error: message }
        }
        const body = (await response.json().catch(() => ({}))) as { error?: string }
        // Refused the second time because the first had happened after all.
        const moved = attempt > 0 ? await hasMoved(source, target) : false
        if (moved) break
        // Nobody can say then: it is no refusal to be sure of, whatever the status.
        const status = moved === null ? 0 : response.status
        return { status, error: body.error ?? `Could not rename "${source}" (${response.status}).` }
      }
      carry(source, target)
      return null
    } finally {
      moving.delete(source)
    }
  }

  /* ---- changes that are not typing ----------------------------------- */

  /** `marks` as headers, each only for a server that says it knows it: one that does not would refuse the change. */
  function marksFor(marks: ChangeMarks = {}): Record<string, string> {
    const sent: Record<string, string> = {}
    if (features.includes('history')) {
      if (marks.undo?.length) sent['x-spacelink-undo'] = marks.undo.join(',')
      if (marks.restore) sent['x-spacelink-restore'] = marks.restore
    }
    if (features.includes('proposals') && marks.proposal) sent['x-spacelink-proposal'] = marks.proposal
    // The versions that say since when they keep a history are those that keep the reason too.
    const why = marks.why?.replace(/\s+/g, ' ').trim()
    if (why && history?.state.from !== undefined) sent['x-spacelink-why'] = encodeURIComponent([...why].slice(0, WHY_MOST).join(''))
    return sent
  }

  /**
   * The `if-match` for a change made on `base`, and on nothing else.
   *
   * Not `conditionFor`: that takes a text this device has saved over since for
   * the text it saved, because what is typed next holds what was typed before.
   * An undo or a tick made on the older text holds none of it, and sent like
   * that it replaced what had been typed in between.
   */
  function exactly(base: Base): string {
    if (base === null) return '*'
    return `"${typeof base === 'string' ? (versions.get(fingerprint(base)) ?? 'unknown') : base.hash}"`
  }

  /** The answer to a change, or why there was none. A refused credential is thrown, as everywhere. */
  function askFor(path: string, init: RequestInit & { carries: number }): Promise<Response | Error> {
    return request(path, init).catch((error: unknown) => {
      if (error instanceof RemoteRefused) throw error
      return error as Error
    })
  }

  /**
   * Why the vault did not make a change, in its words where it has any. These
   * are not saves of what is typed, which are only sent again: somebody asked
   * for them, and is told that the history is full, say.
   */
  const whyNotMade = async (path: NotePath, answer: Response, otherwise: string): Promise<Error> =>
    answer.status === 403 ? refusedChange(path, answer, otherwise) : saidNo(await answer.text().catch(() => ''), otherwise)

  /** `'changed'`: the file is another by now. A suggestion that is not there to be accepted is thrown. */
  async function changedOrSettled(answer: Response): Promise<'changed'> {
    const said = saidNo(await answer.text().catch(() => ''), '')
    if (isSettled(said.message)) throw said
    return 'changed'
  }

  /** The hash a file is given in an answer. */
  const etagOf = (response: Response): string | undefined => response.headers.get('etag')?.replace(/^"|"$/g, '')

  /** The write of `change`, once every earlier change to the file is answered. */
  async function putFile(
    target: NotePath,
    data: string | Blob,
    base: Base,
    marks: Record<string, string>,
  ): Promise<'saved' | 'changed'> {
    const address = `/api/file?path=${encodeURIComponent(target)}`
    const size = typeof data === 'string' ? utf8Length(data) : data.size
    const type = typeof data === 'string' ? 'text/markdown; charset=utf-8' : data.type || 'application/octet-stream'
    const bytesOf = async (): Promise<Uint8Array> =>
      typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(await data.arrayBuffer())

    /** The file holds this now, and this device has seen it. */
    const wrote = async (hash: string | undefined, mtime: number | undefined): Promise<'saved'> => {
      const text = typeof data === 'string' ? data : isMarkdown(target) ? new TextDecoder().decode(await bytesOf()) : null
      unanswered.delete(target)
      gone.delete(target)
      uploadedNow(target, size, mtime)
      // `know` and not `landed`: what is typed on the text from before does not
      // hold this change, and is to be refused rather than take its place.
      if (hash && text !== null) know(target, text, hash, mtime)
      return 'saved'
    }

    const answer = await askFor(address, {
      method: 'PUT',
      headers: { 'content-type': type, 'if-match': exactly(base), ...marks },
      body: data,
      carries: size,
    })
    if (answer instanceof Response) {
      if (answer.status === 409) return changedOrSettled(answer)
      if (answer.ok) {
        owedDelay = RECONNECT_MIN_MS * 2
        const saved = (await answer.json().catch(() => ({}))) as { hash?: string; mtime?: number }
        return wrote(saved.hash ?? etagOf(answer), saved.mtime)
      }
    }
    const failure =
      answer instanceof Response ? await whyNotMade(target, answer, `Could not save "${target}" (${answer.status}).`) : answer
    if (answer instanceof Response && answer.status < 500) throw failure

    // Nobody knows whether it was made, so the file is looked at, once. Not
    // remembered as a save without an answer is (`noAnswer`): if it lands after
    // all, what is typed here is not made on it.
    const now = await askFor(address, { carries: size })
    if (now instanceof Response && now.ok) {
      const there = await now.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => null)
      const sent = await bytesOf()
      if (there?.length === sent.length && there.every((byte, at) => byte === sent[at])) {
        return wrote(etagOf(now), writtenAt(now))
      }
    }
    throw failure
  }

  /** The delete of `change`, once every earlier change to the file is answered. */
  async function dropFile(
    target: NotePath,
    base: Exclude<Base, null>,
    marks: Record<string, string>,
  ): Promise<'saved' | 'changed'> {
    const address = `/api/file?path=${encodeURIComponent(target)}`
    const sent = ++clock
    // Not when it was heard of since, as in `removeFile`.
    const forgetDeleted = (): void => {
      if ((learned.get(target) ?? listedAt) < sent) forget(target)
    }
    const answer = await askFor(address, {
      method: 'DELETE',
      headers: { 'if-match': exactly(base), ...marks },
      carries: 0,
    })
    let refused: Error | undefined
    if (answer instanceof Response) {
      // Gone already, and not forgotten here: the store has not heard, and the
      // next listing is what tells it, by comparing with what is known.
      if (answer.status === 409 || answer.status === 404) return changedOrSettled(answer)
      if (answer.ok) {
        forgetDeleted()
        return 'saved'
      }
      const failure = await whyNotMade(target, answer, `Could not delete "${target}" (${answer.status}).`)
      if (answer.status < 500) throw failure
      refused = failure
    }
    // Not there: made, whatever became of the answer.
    const now = await askFor(address, { carries: 0 })
    if (now instanceof Response && now.status === 404) {
      forgetDeleted()
      return 'saved'
    }
    throw refused ?? answer
  }

  /* ---- the history --------------------------------------------------- */

  /** The calls themselves come when the first is made. */
  const historyCall =
    <Name extends keyof HistoryCalls>(name: Name) =>
    async (...args: Parameters<HistoryCalls[Name]>): Promise<Awaited<ReturnType<HistoryCalls[Name]>>> => {
      const { historyCalls } = await import('./remoteHistory').catch(() => {
        throw new Error(`Could not reach ${origin}.`)
      })
      const calls = historyCalls({ request, receive, textOf, saidNo })
      return (calls[name] as (...args: unknown[]) => never)(...args)
    }

  /** Hear of one kind of event of the history; the way to stop is what comes back. */
  function watchFor<News>(watchers: Set<Told<News>>, listener: Told<News>): () => void {
    // A function of its own for each call, so that one listener given twice is two.
    const tell: Told<News> = (news) => listener(news)
    // They come on the change feed, which is open for as long as somebody
    // watches the vault itself. This does not keep it open: whoever signed out
    // stops watching, and a list that is still shown would go on asking.
    watchers.add(tell)
    return () => void watchers.delete(tell)
  }

  /** The history of this vault. Only made for a server that says it keeps one. */
  function historyOf(first: HistoryState): VaultHistory {
    let state = first
    return {
      get state() {
        return state
      },

      async check(): Promise<HistoryState> {
        const response = await request('/api/vault', { carries: 0 })
        const said = await response.text()
        if (!response.ok) throw saidNo(said, `The server could not read the history (${response.status}).`)
        state = readHistoryState((JSON.parse(said) as { history?: unknown }).history)
        return state
      },

      list: historyCall('list'),
      text: historyCall('text'),
      present: historyCall('present'),
      // After the saves of the note that are under way: what they replaced is to go as well.
      forget: (path) => inOrder([canonicalPath(path)], () => historyCall('forget')(path)),
      watch: (listener) => watchFor(historians.history, listener),
      ...(features.includes('proposals')
        ? {
            proposals: historyCall('proposals'),
            proposalText: historyCall('proposalText'),
            settle: historyCall('settle'),
            watchProposals: (listener: Told<ProposalNews>) => watchFor(historians.proposal, listener),
          }
        : {}),
    }
  }

  const history = historyAtFirst && historyOf(historyAtFirst)

  /* ---- search by meaning and AI models -------------------------------- */

  /** What asks the server; it comes with the first question, and anew once the stream is back, maybe from another version. */
  let asking: Promise<VaultMeaning> | null = null
  let modelling: Promise<ModelCalls> | null = null
  /** Who waits for the stream to be back. */
  const askers = new Set<Told<null>>()
  const asAsker = (): AskingMeaning & AskingModels => ({ origin, headers: { ...headers(), 'x-spacelink-device': device }, saidNo })
  const meaning = (): Promise<VaultMeaning> =>
    (asking ??= import('./remoteMeaning').then(
      ({ remoteMeaning }) => remoteMeaning(asAsker()),
      () => {
        asking = null
        throw new Error(`Could not reach ${origin}.`)
      },
    ))
  const modelCall =
    <Name extends keyof ModelCalls>(name: Name) =>
    async (...args: Parameters<ModelCalls[Name]>): Promise<Awaited<ReturnType<ModelCalls[Name]>>> => {
      const calls = await (modelling ??= import('./remoteModels').then(
        ({ remoteModels }) => remoteModels(asAsker()),
        () => {
          modelling = null
          throw new Error(`Could not reach ${origin}.`)
        },
      ))
      return (calls[name] as (...args: unknown[]) => never)(...args)
    }

  /** The notes of the vault, a batch at a time; see `readAll`. */
  async function* everyNote(): AsyncGenerator<ReadonlyMap<NotePath, string>> {
    const sent = ++clock
    const { response, pieces } = await receive('/api/bundle')
    if (!response.ok || !response.body) {
      throw saidNo(await textOf(pieces), `The server could not send the vault (${response.status}).`)
    }
    baseline = true

    const decoder = new TextDecoder()
    let pending = ''
    let batch = new Map<NotePath, string>()

    /** One NDJSON line. Unparseable lines are skipped rather than failing the load. */
    const take = (line: string): void => {
      if (!line) return
      let record: { type?: string; path?: string; text?: string; hash?: string; mtime?: number }
      try {
        record = JSON.parse(line) as typeof record
      } catch {
        return
      }
      if (record.type !== 'note' || typeof record.path !== 'string' || typeof record.text !== 'string') return
      let path: NotePath
      try {
        path = canonicalPath(record.path)
      } catch {
        return
      }
      // Something was learned of the note since this was asked for, as a read
      // of it would find; and one deleted meanwhile is not there to be shown.
      if ((learned.get(path) ?? listedAt) > sent) {
        if (!hashes.has(path)) return
        if (record.hash) versions.set(fingerprint(record.text), record.hash)
      } else if (record.hash) know(path, record.text, record.hash, record.mtime, sent)
      batch.set(path, record.text)
    }

    for await (const piece of pieces) {
      pending += decoder.decode(piece, { stream: true })
      let newline = pending.indexOf('\n')
      while (newline !== -1) {
        take(pending.slice(0, newline))
        pending = pending.slice(newline + 1)
        newline = pending.indexOf('\n')
      }
      if (batch.size >= READ_ALL_BATCH) {
        yield batch
        batch = new Map()
      }
    }
    take(pending + decoder.decode())
    if (batch.size > 0) yield batch
  }

  /* ---- the adapter --------------------------------------------------- */

  const adapter: VaultAdapter = {
    kind: 'remote',
    name: options.name ?? probe.name,
    get writable() {
      return rules.writable
    },
    accessOf: (path) => (refusedHere.has(path) ? 'none' : rules.of(path)),
    // The name its stars and searches are kept under (`core/vaultLists.ts`).
    ...(probe.id !== undefined ? { id: probe.id } : {}),
    ...(history ? { history } : {}),
    ...(features.includes('meaning')
      ? {
          meaning: {
            state: async () => (await meaning()).state(),
            turn: async (on) => (await meaning()).turn(on),
            search: async (...asked) => (await meaning()).search(...asked),
            related: async (...asked) => (await meaning()).related(...asked),
            holds: (text, hash) => versions.get(fingerprint(text)) === hash,
            watch: (tell) => watchFor(askers, tell),
          } satisfies VaultMeaning,
        }
      : {}),
    ...(features.includes('models')
      ? {
          models: {
            state: modelCall('state'),
            connect: modelCall('connect'),
            change: modelCall('change'),
            remove: modelCall('remove'),
            listed: modelCall('listed'),
            attempt: modelCall('attempt'),
            set: modelCall('set'),
            used: modelCall('used'),
            ask: modelCall('ask'),
            watch: (tell) => watchFor(askers, tell),
          } satisfies VaultModels,
        }
      : {}),

    async hashOf(path: NotePath, text: string): Promise<string | null> {
      const target = canonicalPath(path)
      const print = fingerprint(text)
      const known = (): string | null => {
        const hash = versions.get(print)
        return hash !== undefined && hash === hashes.get(target) ? hash : null
      }
      const hash = known()
      if (hash !== null) return hash
      // What was typed last may still be on its way, and is not what the vault holds until then.
      await inFlight.get(target)
      const now = known()
      if (now !== null) return now
      try {
        const found = await historyCall('present')(target)
        if (!found || found.hash === '' || fingerprint(await found.data.text()) !== print) return null
        // Not taken for what is known of the note: the next listing is to find what changed.
        versions.set(print, found.hash)
        return found.hash
      } catch {
        return null
      }
    },

    async sameVault(other: VaultAdapter): Promise<boolean> {
      return probe.id !== undefined && vaultIds.get(other) === probe.id
    },

    async list(): Promise<VaultFile[]> {
      const { response, pieces } = await receive('/api/files')
      const answer = await textOf(pieces)
      if (!response.ok) throw saidNo(answer, `The server could not list the vault (${response.status}).`)
      const body = JSON.parse(answer) as { files: RemoteFile[] }
      unread ??= {
        hashes: new Map(hashes),
        listed: new Map(listed),
        written: new Map(written),
        learned: new Map(learned),
        listedAt,
      }
      hashes.clear()
      written.clear()
      listed.clear()
      uploaded.clear()
      announced.clear()
      gone.clear()
      learned.clear()
      listedAt = ++clock
      baseline = true
      return body.files
        .map((file) => {
          const path = canonicalPath(file.path)
          hashes.set(path, file.hash)
          if (file.isMarkdown) written.set(path, file.mtime)
          else listed.set(path, file.hash)
          return {
            path,
            name: file.isMarkdown ? stemOf(path) : path.slice(path.lastIndexOf('/') + 1),
            extension: extensionOf(path),
            isMarkdown: file.isMarkdown,
            size: file.size,
            mtime: file.mtime,
          }
        })
        // The order every other adapter lists in, not the server's.
        .sort((a, b) => comparePaths(a.path, b.path))
    },

    /**
     * The whole vault in one response, decoded as it arrives.
     *
     * The alternative — a request per note — is what made opening a five
     * thousand note vault take minutes rather than seconds: a browser holds
     * six connections open to an origin, so the reads queue six deep. This is
     * one connection, and the notes are handed over in batches so the caller
     * can show progress instead of a frozen splash.
     */
    async *readAll(): AsyncGenerator<ReadonlyMap<NotePath, string>> {
      try {
        yield* everyNote()
        unread = null
      } finally {
        unlist()
      }
    },

    async read(path: NotePath): Promise<string> {
      const target = canonicalPath(path)
      const sent = ++clock
      const response = await request(`/api/file?path=${encodeURIComponent(target)}`)
      // What every other adapter says for a file that is not there, which is
      // how the store tells a note deleted since it was announced from a read
      // that merely failed.
      if (response.status === 404) {
        // One made there again with the text it had is news. This device, whose
        // feed was down for the delete, took it for the note it knew.
        if ((learned.get(target) ?? listedAt) < sent) forget(target)
        throw new Error(`File not found: ${target}`)
      }
      if (!response.ok) throw new Error(`Could not read "${target}" (${response.status}).`)
      const text = await response.text()
      const etag = response.headers.get('etag')
      // Dated from when it was sent, so a read sent later and landing first
      // still counts as the newer one; see `learned`.
      if (!etag) return text
      const hash = etag.replace(/^"|"$/g, '')
      if ((learned.get(target) ?? listedAt) < sent) know(target, text, hash, writtenAt(response), sent)
      else {
        versions.set(fingerprint(text), hash)
        // Older than the listing, but newer than what was known before it.
        if (unread && !learned.has(target) && (unread.learned.get(target) ?? unread.listedAt) < sent) {
          const mtime = writtenAt(response)
          unread.hashes.set(target, hash)
          if (mtime === undefined) unread.written.delete(target)
          else unread.written.set(target, mtime)
          unread.learned.set(target, sent)
        }
      }
      return text
    },

    async readBinary(path: NotePath): Promise<Blob> {
      const target = canonicalPath(path)
      const response = await request(`/api/file?path=${encodeURIComponent(target)}`)
      if (!response.ok) throw new Error(`Could not read "${target}" (${response.status}).`)
      return response.blob()
    },

    write(path: NotePath, content: string, base?: string | null): Promise<void> {
      const target = canonicalPath(path)
      const last = lastSave.get(target)
      // Still waiting for its turn: only the newest text is worth sending.
      if (last && !last.started && !last.refused) {
        last.content = content
        last.base = base
        return last.done
      }
      // The very save that is on its way, with nothing behind it (that would be
      // the last change then): a sign-out saves everything, and waited for the
      // same text to be sent a second time.
      if (last && last.started && last.content === content && last.base === base) return last.done
      const save: Save = { content, base, started: false, done: Promise.resolve() }
      if (last && last.base === base) last.next = save
      save.done = inOrder([target], () => writeNote(target, save))
      lastSave.set(target, save)
      const over = (): void => {
        if (lastSave.get(target) === save) lastSave.delete(target)
      }
      save.done.then(over, over)
      return save.done
    },

    async writeBinary(path: NotePath, data: Blob, base?: null): Promise<void> {
      const target = canonicalPath(path)
      // One meant to be new is written create-only: the name was picked
      // against what the reader was shown, and a file another device added
      // there since — a pasted image of the same second, a camera's
      // IMG_0001.jpg — is not this device's to replace. That this device knows
      // of it does not say otherwise: a reload not shown yet may have listed
      // it. Otherwise one it knows of is replaced as asked (its known hash is
      // the listing's, which the server never matches), and one it has never
      // seen, once it has listed the vault, is not.
      const createOnly = base === null || (!isKnown(target) && (baseline || gone.has(target)))
      return inOrder([target], async () => {
        const response = await request(`/api/file?path=${encodeURIComponent(target)}`, {
          method: 'PUT',
          headers: { 'content-type': data.type || 'application/octet-stream', ...(createOnly ? { 'if-match': '*' } : {}) },
          body: data,
          carries: data.size,
        })
        if (response.status === 409 && createOnly) {
          await response.text().catch(() => '')
          throw new RemoteFileExists(target)
        }
        if (!response.ok) throw await refusedChange(target, response, `Could not save "${target}" (${response.status}).`)
        const saved = (await response.json().catch(() => ({}))) as { mtime?: number }
        gone.delete(target)
        uploadedNow(target, data.size, saved.mtime)
      })
    },

    async remove(path: NotePath, base?: string | null): Promise<void> {
      const target = canonicalPath(path)
      return inOrder([target], () => removeFile(target, base))
    },

    async rename(from: NotePath, to: NotePath): Promise<void> {
      const source = canonicalPath(from)
      const target = canonicalPath(to)
      if (source === target) return // `./Home.md` is Home.md; nothing to do, as in every other adapter
      return inOrder([source, target], async () => {
        const refused = await moveFile(source, target)
        if (refused) throw new Error(refused.error)
      })
    },

    async change(op: FileChange, marks?: ChangeMarks): Promise<'saved' | 'changed'> {
      if (op.kind !== 'rename') {
        const target = canonicalPath(op.path)
        return inOrder([target], () =>
          op.kind === 'write'
            ? putFile(target, op.data, op.base, marksFor(marks))
            : dropFile(target, op.base, marksFor(marks)),
        )
      }
      const source = canonicalPath(op.from)
      const target = canonicalPath(op.to)
      if (source === target) return 'saved'
      return inOrder([source, target], async () => {
        const refused = await moveFile(source, target, { ...(op.base ? { 'if-match': exactly(op.base) } : {}), ...marksFor(marks) })
        if (!refused) return 'saved'
        // The name is taken, there is nothing to rename any more, or it is another version.
        if ((refused.status === 409 || refused.status === 404) && !isSettled(refused.error)) return 'changed'
        throw new RemoteSaid(refused.error)
      })
    },

    async exists(path: NotePath): Promise<boolean> {
      // Asked of the listing, not of the file: fetching a file that is not
      // there is a 404 the browser logs as an error on the console, and the
      // usual reason to ask is exactly that it may not be there. The listing
      // is small and never 404s.
      let target: NotePath
      try {
        target = canonicalPath(path)
      } catch {
        return false
      }
      // Throws when the vault cannot be asked: that is no "no", and a file
      // taken for gone would leave the listing.
      const asked = ++clock
      const response = await request('/api/files')
      if (!response.ok) throw new Error(`Could not look for "${target}" (${response.status}).`)
      const body = (await response.json()) as { files: RemoteFile[] }
      const there = body.files.some((file) => {
        try {
          return canonicalPath(file.path) === target
        } catch {
          return false
        }
      })
      // As good as heard of: the store lists it now, and is told when it has
      // gone by the time the stream comes back.
      if (there && !isMarkdown(target) && !isKnown(target) && (newsAt.get(target) ?? 0) < asked) {
        announced.set(target, asked)
      }
      return there
    },

    watch(listener: (change: VaultChange) => void): () => void {
      listeners.add(listener)
      // connect() decides: it is a no-op when a stream is open or on its way.
      connect()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          if (reconnectTimer !== null) clearTimeout(reconnectTimer)
          reconnectTimer = null
          stopCatchingUp()
          stopWatching()
          stream?.close()
          stream = null
          reached(null)
        }
      }
    },
  }

  accessWatchers.set(adapter, accessListeners)
  reaches.set(adapter, reach)
  if (probe.id !== undefined) vaultIds.set(adapter, probe.id)
  servers.set(adapter, { features, ...(you ? { you } : {}), ...(historyAtFirst ? { history: historyAtFirst } : {}) })
  // Accepted, so not ended: an access token that was forgotten here, a session
  // whose sign-out never arrived.
  ended.delete(token)
  openedWith.set(adapter, { url: origin, token, ...(options.email ? { email: options.email } : {}) })
  releases.set(adapter, release)
  return adapter
}
