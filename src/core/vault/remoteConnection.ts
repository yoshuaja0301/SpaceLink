import { RemoteRefused, RemoteSaid } from './remoteVault'

/**
 * The sync server this device is paired with.
 *
 * Stored in `localStorage`, which is the same place the app already keeps the
 * reader's settings and, for a browser vault, their notes. The token is
 * therefore only as private as the browser profile it lives in — which is the
 * honest trade for a device that must reconnect on its own after a reload.
 * `forgetRemoteConnection` is what a shared or borrowed device needs.
 */
export interface RemoteConnection {
  /** Origin of the server, e.g. `https://notes.example.ts.net`. */
  url: string
  token: string
  /** Vault name the server reported when it was paired, for the picker. */
  name?: string
  /**
   * The account this device signed in as, when it did.
   *
   * Absent for a device paired with the server's access token — the two
   * credentials fail differently and are worth telling apart: a token was
   * rotated and must be copied again, while a sign-in expired and needs the
   * password. The password itself is never kept, here or anywhere.
   */
  email?: string
}

export const REMOTE_KEY = 'spacelink.remote'

/**
 * The connection the local host handed this page, in `sessionStorage`.
 *
 * Kept apart from {@link REMOTE_KEY}, which is the server the reader chose:
 * a handoff saved there replaced that choice (a desktop switched from "uses
 * another PC's notes" to "keeps the notes" forgot the other PC's address and
 * token), and then came back as "the server this device remembers" on a load
 * without a token, which reopened this PC's own vault in a window that was
 * meant to use another PC's. The session is what a reload needs: the host
 * hands the token over again at every launch, and the fragment is gone once
 * it has been read.
 */
export const HANDOFF_KEY = 'spacelink.handoff'

/**
 * Set, for the session, once the reader has opened another vault in a window
 * the local host had opened with its own.
 *
 * The handoff is kept, since it is the way back to this PC's notes when the
 * other vault cannot be opened. But it was asked before the last choice at
 * every reload, so one that came back from another PC's notes landed in this
 * PC's without a word, and what was typed next went into the wrong vault.
 */
export const HANDOFF_LEFT_KEY = 'spacelink.handoff.left'

/**
 * What to tell the reader when a remembered server could not be reopened.
 *
 * There are two failures behind that one moment and the advice is opposite.
 * A server that is asleep, off the network, or being restarted comes back, and
 * the pairing works again by itself — so "reload once it is back" is exactly
 * right. A credential the server refused never comes back: a session ended
 * from another device, or an account whose password was changed, which is the
 * command documented as signing every device out. Measured: the server
 * answered 200 on `/api/health` and 401 on the credential, and the reader was
 * told their server could not be reached and to reload until it was — advice
 * that could not work however long they followed it.
 *
 * Between the two is a server that was reached and said why it cannot open the
 * vault, a drive that is not mounted for one. It is quoted, since "could not
 * reach your server" would send the reader to look at the wrong thing.
 *
 * The pairing is kept either way: it is what pre-fills the address and the
 * email, so signing in again is one field rather than a fresh setup.
 */
export function reconnectFailure(error: unknown): string {
  if (error instanceof RemoteRefused) {
    return `${error.message} Open “Connect to a server” from the status bar.`
  }
  if (error instanceof RemoteSaid) {
    return `Your sync server could not open the vault. ${error.message} Your pairing is kept — reload once it is back.`
  }
  return 'Could not reach your sync server. Your pairing is kept — reload once it is back.'
}

export function loadRemoteConnection(): RemoteConnection | null {
  try {
    const raw = localStorage.getItem(REMOTE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null
    const { url, token, name, email } = parsed as Record<string, unknown>
    if (typeof url !== 'string' || url === '') return null
    if (typeof token !== 'string' || token === '') return null
    return {
      url,
      token,
      ...(typeof name === 'string' ? { name } : {}),
      ...(typeof email === 'string' && email !== '' ? { email } : {}),
    }
  } catch {
    return null
  }
}

export function saveRemoteConnection(connection: RemoteConnection): void {
  try {
    localStorage.setItem(REMOTE_KEY, JSON.stringify(connection))
  } catch {
    // Private mode: the device simply asks for the address again next time.
  }
}

/**
 * Keep the name the server gives the vault now. An account can be pointed at
 * another folder, and the picker then went on offering the one from before.
 * Only while `connection` is still the pairing: another tab may have replaced it.
 */
export function renameRemoteConnection(connection: RemoteConnection, name: string): void {
  const stored = loadRemoteConnection()
  if (stored?.token === connection.token && stored.name !== name) saveRemoteConnection({ ...stored, name })
}

export function forgetRemoteConnection(): void {
  try {
    localStorage.removeItem(REMOTE_KEY)
  } catch {
    /* nothing to forget */
  }
}

/** Keeps a handed-over connection for a reload of this page. */
export function saveHandoffConnection(connection: RemoteConnection): void {
  try {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ url: connection.url, token: connection.token }))
  } catch {
    // No session storage: a reload falls back to whatever was remembered.
  }
}

/** The connection handed to this page earlier in this session, if it was for `origin`. */
export function loadHandoffConnection(origin: string): RemoteConnection | null {
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY)
    if (!raw) return null
    const { url, token } = JSON.parse(raw) as Record<string, unknown>
    if (url !== origin || typeof token !== 'string' || token === '') return null
    return { url, token }
  } catch {
    return null
  }
}

export function forgetHandoffConnection(): void {
  try {
    sessionStorage.removeItem(HANDOFF_KEY)
    sessionStorage.removeItem(HANDOFF_LEFT_KEY)
  } catch {
    /* nothing to forget */
  }
}

/** The reader has opened another vault than the one handed over: a reload goes by their choice. */
export function leaveHandoff(): void {
  try {
    sessionStorage.setItem(HANDOFF_LEFT_KEY, '1')
  } catch {
    // No session storage: then there is no handoff kept for a reload either.
  }
}

export function handoffLeft(): boolean {
  try {
    return sessionStorage.getItem(HANDOFF_LEFT_KEY) !== null
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ *
 * Being launched by a local host
 * ------------------------------------------------------------------ */

/**
 * Whether an origin is this machine talking to itself.
 *
 * Only these get to hand a token over in a URL. `localhost` and the loopback
 * addresses never leave the machine, so the token cannot be read off the wire,
 * logged by a proxy, or sent as a referrer to anywhere real.
 */
export function isLoopbackOrigin(origin: string): boolean {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '0:0:0:0:0:0:0:1') return true
  // 127.0.0.0/8 — every one of them is this machine.
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

/**
 * A connection handed to this page in its own address, by whatever started it.
 *
 * The macOS app launches the sync server on a port the system picked, with a
 * token it generated for that launch, and then opens this page — so there is
 * nobody to type the token in, and nothing sensible to type. It arrives as
 * `#token=…` instead.
 *
 * The fragment, not the query string: a fragment is never sent to a server, so
 * it cannot land in an access log even by accident. And only from a loopback
 * origin, so a link someone was sent can never pair their app with a stranger's
 * server.
 *
 * Returns null and leaves the address alone when any of that does not hold.
 */
export function takeHandoffConnection(location: Location, history: History): RemoteConnection | null {
  const hash = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash
  // A link into the app (`startAddress.ts`), which anybody can write: no token in it counts.
  if (!hash || hash.startsWith('/')) return null

  let token: string | null
  try {
    token = new URLSearchParams(hash).get('token')
  } catch {
    return null
  }
  if (!token) return null

  // Consume it either way: an ignored token must not sit in the address bar,
  // in the window title, or in whatever the reader pastes to a colleague next.
  try {
    history.replaceState(null, '', `${location.pathname}${location.search}`)
  } catch {
    /* a page that cannot rewrite its own URL still must not use the token */
    return null
  }

  if (!isLoopbackOrigin(location.origin)) return null
  // A new launch: whatever was chosen before it no longer goes first.
  try {
    sessionStorage.removeItem(HANDOFF_LEFT_KEY)
  } catch {
    /* no session storage, so nothing kept in it */
  }
  return { url: location.origin, token }
}

/**
 * Whether the local host opened this page to use another PC's notes: `#client`.
 *
 * The desktop app does that when the reader chose "This PC uses another PC's
 * notes". The page is still served by this PC's own server, so without the
 * marker it would carry on with whatever it had — this PC's own vault, after a
 * reload of a window that was showing it. The marker names no server and no
 * token, so a link that carries it can only make the page ask for one.
 *
 * Consumed either way; honoured only on a loopback origin, like the token.
 */
export function takeClientMarker(location: Location, history: History): boolean {
  const hash = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash
  if (!hash || hash.startsWith('/')) return false
  let client: boolean
  try {
    client = new URLSearchParams(hash).has('client')
  } catch {
    return false
  }
  if (!client) return false
  try {
    history.replaceState(null, '', `${location.pathname}${location.search}`)
  } catch {
    /* the marker stays in the address; it holds nothing secret */
  }
  return isLoopbackOrigin(location.origin)
}
