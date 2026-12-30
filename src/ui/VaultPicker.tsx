/**
 * SpaceLink — first-run / switch-vault screen.
 *
 * Three ways in, in the order most people want them:
 *
 *   1. the demo vault — read the feature tour without committing anything,
 *   2. the browser vault — IndexedDB, survives a reload, no permission prompt,
 *   3. a real folder on disk — File System Access API, Chromium only,
 *   4. a sync server — the same vault on every device you own.
 *
 * Whichever is chosen ends the same way: build a `VaultAdapter`, hand it to
 * `openVault`, then tell the shell we are done. Failures stay on this screen
 * (with a retry) *and* raise a toast, because the picker is sometimes opened
 * over an already-working vault. There it can also be closed again without
 * choosing anything, like every other dialog.
 *
 * On the first visit to somebody's own server it asks how to connect to that one,
 * and shows the four ways only when asked to.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ClipboardEvent as ReactClipboardEvent, JSX, MouseEvent as ReactMouseEvent } from 'react'

import type { NotePath, VaultAdapter } from '../types'
import {
  atMost,
  clearRecentSearchesOfOpenVault,
  saveBeforeSignOut,
  signedOutOfOpenVault,
  useAppStore,
} from '../state/store'
import { fetchPart } from '../core/fetchPart'
import { createBrowserVault, hasStoredVault, seedVault } from '../core/vault/browserVault'
import { isDirectoryVaultSupported, pickDirectoryVault } from '../core/vault/directoryVault'
import {
  accountKey,
  changesAnswered,
  connectionOf,
  createRemoteVault,
  normalizeServerUrl,
  openWithAccount,
  RemoteRefused,
  signedOutHere,
  signOut,
} from '../core/vault/remoteVault'
import {
  forgetRemoteConnection,
  leaveHandoff,
  loadRemoteConnection,
  REMOTE_KEY,
  saveRemoteConnection,
} from '../core/vault/remoteConnection'
import type { RemoteConnection } from '../core/vault/remoteConnection'
import { sessionInUse } from '../core/vault/tabSessions'
import { forgetListOf } from '../core/vaultLists'
import { isTab } from './focus'
import { Icon } from './Icon'
import type { IconName } from './Icon'
import { ownServer } from './ownServer'

type Choice = 'demo' | 'browser' | 'directory' | 'remote'

/**
 * The two ways in to a sync server.
 *
 * An account is the one that makes several devices feel like one app: the same
 * email and password on the Mac, the phone and the PC reach the same notes. A
 * token is what a server started without accounts hands out, and what the
 * macOS app pairs itself with — so both stay on offer.
 */
type SignInWith = 'account' | 'token'

/** The segmented control's options, in the order they are shown. */
const WAYS_IN: [SignInWith, string][] = [
  ['account', 'Sign in'],
  ['token', 'Access token'],
]
/** Either direction moves to the other option; there are only two. */
const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']

/** The single note a brand-new browser vault starts with. */
const WELCOME_NOTE: Record<NotePath, string> = {
  'Welcome.md': `# Welcome

This vault lives in your browser's storage, so it is still here after a reload —
no account, no server, nothing leaves this tab.

Some things to try:

- Type \`[[\` anywhere to link to another note. Linking to a note that does not
  exist yet creates it when you follow the link.
- Add a #tag inline, or a \`tags:\` list in the frontmatter.
- Press the graph button in the left rail to watch the vault take shape.

When you outgrow the browser, open a real folder from the vault picker in the
status bar and keep your notes as ordinary Markdown files.
`,
}

/** How many the demo has. Written down, as counting them would fetch them for everybody who starts the app. */
export const DEMO_NOTE_COUNT = 22

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  const text = String(error)
  return text && text !== 'undefined' ? text : 'Something went wrong opening that vault.'
}

/** A vault that is ready to be opened, and what to remember once it is. */
interface Attempt {
  adapter: VaultAdapter
  pairing?: RemoteConnection
  /** The pairing's session was made for this attempt, and ends with it. */
  signedIn?: boolean
}

/** Whether both name one server, however the address was typed. */
function sameServer(a: string, b: string): boolean {
  try {
    return normalizeServerUrl(a) === normalizeServerUrl(b)
  } catch {
    return false
  }
}

/** How long a session that has been replaced is kept for the changes still sent with it. */
const LAST_CHANGES_MS = 60_000
/** What another tab has just written to storage takes a moment to be seen here. */
const OTHER_TABS_MS = 500

/**
 * End the session of the vault this window has just left for another, when
 * nothing can use it any more.
 *
 * The pairing it was remembered by has been replaced, so no button could end it
 * later: one browser signing in three times was three devices in the account's
 * list, for thirty days, and only a new password, which signs out all of them,
 * cleared it. Another tab may still have that vault open, though, and this one
 * may still be sending to it: a picture, a delete. Those are waited for, and when
 * they take too long the session stays. One too many is the lesser harm.
 */
async function endReplaced(outgoing: VaultAdapter | null): Promise<void> {
  const left = connectionOf(outgoing)
  if (!left?.email || signedOutHere(outgoing)) return
  if (!(await atMost(LAST_CHANGES_MS, changesAnswered(left.token)))) return
  await new Promise((resolve) => setTimeout(resolve, OTHER_TABS_MS))
  if (loadRemoteConnection()?.token === left.token || sessionInUse(left.token)) return
  await signOut(left.url, left.token)
}

/**
 * Forget what `email` searched for, in a vault that is not the one open.
 *
 * All of its vaults: a list is kept under the id of the folder too
 * (`core/vaultLists.ts`), and only a vault that is open tells its id.
 */
function forgetSearchesOf(email: string): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('spacelink.recentSearches@remote:') && key.endsWith(`|${accountKey(email)}`)) {
        localStorage.setItem(key, '[]')
      }
    }
  } catch {
    /* no storage, so nothing kept in it */
  }
}

/** Further apart than the two clicks of a double click, or an Enter that repeats itself. */
const NEXT_SIGN_OUT_MS = 1_000

/** What Tab stops at in the dialog, in order. */
const TAB_STOPS = 'a[href], button:not([disabled]):not([tabindex="-1"]), input:not([disabled])'

/** Plural-safe "3 notes" / "1 note". */
function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

interface CardProps {
  choice: Choice
  icon: IconName
  title: string
  description: string
  disabled: boolean
  busy: boolean
  onPick: (choice: Choice) => void
}

function VaultCard({ choice, icon, title, description, disabled, busy, onPick }: CardProps): JSX.Element {
  return (
    <button
      type="button"
      className="vault-picker-option"
      data-choice={choice}
      disabled={disabled}
      aria-busy={busy || undefined}
      onClick={() => onPick(choice)}
    >
      <Icon name={icon} size={20} />
      <span>
        <span className="vault-picker-option-title">{title}</span>
        <span className="vault-picker-option-description">{busy ? 'Opening…' : description}</span>
      </span>
    </button>
  )
}

export interface VaultPickerProps {
  /** A vault has been opened. */
  onReady?: () => void
  /** Close without choosing. Left out while there is no vault to go back to. */
  onClose?: () => void
  /** Start on the connect-to-a-server form. */
  connect?: boolean
  /** The first visit to a server, by its address: what is asked is how to connect to that one, and the rest is behind a button. */
  server?: string
}

export function VaultPicker({ onReady, onClose, connect = false, server }: VaultPickerProps): JSX.Element {
  const openVault = useAppStore((s) => s.openVault)
  const pushToast = useAppStore((s) => s.pushToast)
  const adapter = useAppStore((s) => s.adapter)

  const titleId = useId()
  const [opening, setOpening] = useState<Choice | null>(null)
  /** Signing out, which first saves what is unsaved. */
  const [leaving, setLeaving] = useState(false)
  const busy = opening !== null || leaving
  /** Just signed out: the next account's button is where the last one's was, and not to be pressed by the same gesture. */
  const [justLeft, setJustLeft] = useState(false)
  const [error, setError] = useState<{ choice: Choice; message: string } | null>(null)
  /** `null` until the IndexedDB probe below has answered. */
  const [stored, setStored] = useState<{ present: boolean; count: number } | null>(null)
  /** The connect-to-a-server form, opened by its card (or from the start, with `connect`). */
  const [connecting, setConnecting] = useState(connect)
  /** On the first visit: the other ways were asked for. */
  const [allWays, setAllWays] = useState(false)
  const isFirst = server !== undefined && !allWays
  // Read again after a disconnect, and when another tab changes it, so the
  // card and the form offer the pairing this device has and not one it had.
  const [remembered, setRemembered] = useState(loadRemoteConnection)
  const [serverUrl, setServerUrl] = useState(remembered?.url ?? server ?? '')
  /** The address of the server that gave this page, once it has said that it is one. */
  const [knownUrl, setKnownUrl] = useState<string | null>(server ?? null)
  const addressRef = useRef<HTMLInputElement | null>(null)
  // An account's session is no access token. In this field it was a way in
  // without the password, and the pairing that made had no email, so that the
  // session could not be signed out any more.
  const [serverToken, setServerToken] = useState(remembered && !remembered.email ? remembered.token : '')
  // Whatever this device used last, since that is what it is most likely to
  // use again; an account for a device that has never connected, because that
  // is the way that works on more than one device.
  const [signInWith, setSignInWith] = useState<SignInWith>(remembered && !remembered.email ? 'token' : 'account')
  const [email, setEmail] = useState(remembered?.email ?? '')
  const [password, setPassword] = useState('')
  /** The remembered session the server has refused: only the password helps now. */
  const [refusedToken, setRefusedToken] = useState<string | null>(null)

  /** The session this device still has for the address and email in the form. */
  const session =
    remembered?.email &&
    remembered.token !== refusedToken &&
    sameServer(remembered.url, serverUrl) &&
    accountKey(remembered.email) === accountKey(email)
      ? remembered
      : null
  const incomplete =
    serverUrl.trim() === '' ||
    (signInWith === 'token'
      ? serverToken.trim() === ''
      : email.trim() === '' || (password === '' && session === null))

  // What "Sign out" ends: the account whose notes this window shows. The
  // remembered pairing is the whole browser's, and holds somebody else when
  // they have signed in in another tab since. Once this window is signed out,
  // that one is what this browser is still signed in with.
  const open = connectionOf(adapter)
  const pairing = open?.email && !signedOutHere(adapter) ? open : remembered

  const directorySupported = isDirectoryVaultSupported()
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const follow = (event: StorageEvent): void => {
      if (event.key === REMOTE_KEY || event.key === null) setRemembered(loadRemoteConnection())
    }
    window.addEventListener('storage', follow)
    return () => window.removeEventListener('storage', follow)
  }, [])

  useEffect(() => {
    if (!connecting || remembered || knownUrl !== null) return
    void ownServer().then((address) => {
      if (!mountedRef.current || address === null) return
      setKnownUrl(address)
      setServerUrl((typed) => typed || address)
    })
  }, [connecting, remembered, knownUrl])

  // Somebody may be in the empty field when it is filled in, about to paste. All of it
  // is selected then, so that what comes takes its place instead of standing beside it.
  useLayoutEffect(() => {
    const field = addressRef.current
    if (field && field.value === knownUrl && field === document.activeElement) field.select()
  }, [knownUrl])

  // Nor does it stand beside the address when that was there from the start.
  const makeRoom = (event: ReactClipboardEvent<HTMLInputElement>): void => {
    const field = event.currentTarget
    if (field.value === knownUrl && field.selectionStart === field.selectionEnd) field.select()
  }

  useEffect(() => {
    if (!justLeft) return
    const timer = setTimeout(() => setJustLeft(false), NEXT_SIGN_OUT_MS)
    return () => clearTimeout(timer)
  }, [justLeft])

  /* ---- a dialog like the others ------------------------------------- */

  const dialogRef = useRef<HTMLElement | null>(null)
  /** Whether the pointer went down beside the dialog; see `Modal`. */
  const pressedBesideRef = useRef<boolean | null>(null)
  // Not while a vault is being opened: it would open all the same, behind a
  // picker the reader believes they have put away.
  const close = busy ? undefined : onClose
  const closeRef = useRef(close)
  closeRef.current = close

  // Focus moves in, and back to where it was when the picker goes.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogRef.current?.focus()
    return () => {
      if (before?.isConnected) before.focus()
    }
  }, [])

  // Escape closes, Tab stays inside. On the document, so that it holds when the
  // focus was on something that has gone: every button is disabled for as long
  // as a vault is being opened.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const dialog = dialogRef.current
      if (!dialog || (event.key !== 'Escape' && !isTab(event))) return
      // Taken already, by a dialog that lay on top of this one and is gone from
      // the page by now: the command palette goes before this is asked.
      if (event.defaultPrevented) return
      // Another dialog is always the one on top: a question of the app's, the
      // command palette. The key is that one's.
      if ([...document.querySelectorAll('[aria-modal="true"]')].some((other) => other !== dialog)) return
      if (event.key === 'Escape') {
        if (!closeRef.current) return
        event.preventDefault()
        event.stopPropagation()
        closeRef.current()
        return
      }
      const stops = [...dialog.querySelectorAll<HTMLElement>(TAB_STOPS)]
      const at = stops.indexOf(document.activeElement as HTMLElement)
      const next = event.shiftKey
        ? at <= 0 && stops[stops.length - 1]
        : (at === -1 || at === stops.length - 1) && stops[0]
      if (next === false) return
      event.preventDefault()
      ;(next ?? dialog).focus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const onLayerClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const startedBeside = pressedBesideRef.current
    pressedBesideRef.current = null
    // Selecting text and letting go outside is not a click beside the dialog.
    if (event.target === event.currentTarget && startedBeside !== false) close?.()
  }

  // Look up what is already in browser storage so the second card can offer to
  // continue rather than to start over. Failures are not worth reporting — the
  // card simply falls back to its "start empty" wording.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const present = await hasStoredVault()
        if (!present) {
          if (!cancelled) setStored({ present: false, count: 0 })
          return
        }
        const adapter = await createBrowserVault()
        const files = await adapter.list()
        if (!cancelled) {
          setStored({ present: true, count: files.filter((file) => file.isMarkdown).length })
        }
      } catch {
        if (!cancelled) setStored({ present: false, count: 0 })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  /** Build the adapter for a choice. `null` means the user backed out. */
  const buildAdapter = useCallback(
    async (choice: Choice): Promise<Attempt | null> => {
      if (choice === 'demo') {
        const demo = await fetchPart(() => import('../core/vault/demoVault')).catch(() => null)
        if (!demo) throw new Error('The demo could not be loaded. Check the connection and try again, or reload the app.')
        return { adapter: demo.createDemoVault() }
      }
      if (choice === 'directory') {
        const adapter = await pickDirectoryVault()
        return adapter && { adapter }
      }
      if (choice === 'remote') {
        const url = serverUrl.trim()
        if (signInWith === 'token') {
          // Trimmed before it is used, not only before it is stored. A token is
          // pasted, and a paste out of a terminal brings a newline with it — so
          // the pairing was tried with one token and remembered as another.
          const token = serverToken.trim()
          const adapter = await createRemoteVault({ url, token })
          return { adapter, pairing: { url, token, name: adapter.name } }
        }
        // This device is still signed in, as far as it knows. Asking for the
        // password regardless left a second session on the server each time.
        if (session) {
          try {
            // Without its name, which is the one from when it was stored.
            const adapter = await createRemoteVault({ url: session.url, token: session.token, email: session.email })
            return { adapter, pairing: { ...session, name: adapter.name } }
          } catch (error) {
            if (!(error instanceof RemoteRefused)) throw error
            setRefusedToken(session.token)
            if (password === '') throw error
          }
        }
        // Signing in and opening the vault are one call: a sign-in that works
        // followed by an open that does not would otherwise leave a session on
        // the server that this device is about to forget.
        const opened = await openWithAccount(url, email, password)
        // The password goes no further than the request that just used it. What
        // this device keeps is the session, which can be ended from elsewhere.
        return {
          adapter: opened.adapter,
          pairing: { url, token: opened.token, name: opened.adapter.name, email: opened.email },
          signedIn: true,
        }
      }

      // Seeding is skipped for a vault that already has content, so a returning
      // user never gets a second copy of the welcome note.
      const existing = await hasStoredVault()
      const adapter = await createBrowserVault()
      if (!existing) await seedVault(adapter, WELCOME_NOTE)
      return { adapter }
    },
    [email, password, serverToken, serverUrl, session, signInWith],
  )

  const pick = useCallback(
    async (choice: Choice) => {
      setOpening(choice)
      setError(null)
      const outgoing = useAppStore.getState().adapter
      try {
        const attempt = await buildAdapter(choice)
        // The directory picker resolves null when the dialog is dismissed:
        // that is not an error, so leave the screen exactly as it was.
        if (!attempt) return
        const { pairing: made } = attempt
        const failure = await openVault(attempt.adapter)
        if (failure) {
          // The notes did not arrive. The session just made for them goes, the
          // password stays in its field, and whatever this device was paired
          // with before it still is: "Try again" is then the same thing again.
          if (made && attempt.signedIn) void signOut(made.url, made.token)
          else if (made && failure instanceof RemoteRefused) setRefusedToken(made.token)
          throw failure
        }
        // Only remembered once the vault is open, so that neither a typo nor a
        // vault that cannot be read becomes the connection this device retries
        // on every load.
        if (made) saveRemoteConnection(made)
        leaveHandoff()
        setPassword('')
        void endReplaced(outgoing)
        onReady?.()
      } catch (caught) {
        const message = describeError(caught)
        if (mountedRef.current) setError({ choice, message })
        pushToast(message, 'error')
      } finally {
        if (mountedRef.current) setOpening(null)
      }
    },
    [buildAdapter, onReady, openVault, pushToast],
  )

  const onPick = useCallback(
    (choice: Choice) => {
      void pick(choice)
    },
    [pick],
  )

  /**
   * Unpair this device: end the session on the server, then forget it here.
   *
   * The server-side half is what makes this more than clearing a field. A
   * session outlives the browser it was made in — thirty days — so a borrowed
   * or shared device that merely forgot its token would still be signed in as
   * far as the server is concerned. It is best effort: an unreachable server
   * must not be able to keep this device paired to a vault it is leaving.
   * An access token has no session to end, and the server is told all the same:
   * it answers alike, and a session that was kept as a token is then ended too.
   */
  const disconnect = useCallback(
    async (going: Pick<RemoteConnection, 'url' | 'token' | 'email'>) => {
      // The button pressed is about to go, and would take the focus with it, out
      // of the dialog. On the dialog itself an Enter still held down does nothing.
      dialogRef.current?.focus({ preventScroll: true })
      const leavesOpenVault =
        going.email !== undefined && connectionOf(useAppStore.getState().adapter)?.token === going.token
      // What is unsaved can only be saved with the session about to end, and
      // what is on its way only arrive with it. Sent off right behind them, it
      // had the last words typed, and the last picture, refused.
      if (going.email) {
        setLeaving(true)
        await saveBeforeSignOut(going.token)
      }
      // Another tab may have signed in as somebody else: that pairing is theirs.
      if (loadRemoteConnection()?.token === going.token) forgetRemoteConnection()
      if (leavesOpenVault) clearRecentSearchesOfOpenVault()
      else if (going.email) forgetSearchesOf(going.email)
      // What was asked, and the answers with their words out of the notes. Also
      // of whoever came with a key: the next one may not read all of that.
      forgetListOf('asked', going)
      // Not waited for. A fetch to a server that is asleep or off the network
      // does not fail quickly; it hangs for as long as the connection takes to
      // time out, and the local half used to wait behind it — so for that whole
      // time the click did nothing visible and the device stayed paired.
      // Measured with a sign-out that never answers.
      void signOut(going.url, going.token)
      // The same person can be signed in twice: another tab did so by another
      // address of the server. Only the one session ended, and "Signed out" on
      // a computer about to be handed on would be taken for both.
      const still = loadRemoteConnection()
      const signedInStill = still?.email && going.email && accountKey(still.email) === accountKey(going.email)
      if (!going.email) pushToast('This device is no longer paired.', 'info')
      else if (signedInStill) {
        pushToast(`Signed out here, but this browser is still signed in as ${still.email} at ${still.url}.`, 'info')
      } else pushToast(`Signed out of ${going.email}.`, 'info')
      if (leavesOpenVault) void signedOutOfOpenVault()
      if (mountedRef.current) {
        setServerToken('')
        setPassword('')
        setRemembered(loadRemoteConnection())
        setLeaving(false)
        setJustLeft(true)
      }
    },
    [pushToast],
  )

  const browserDescription = stored?.present
    ? `Continue where you left off — ${plural(stored.count, 'note')} saved in this browser.`
    : 'Start empty. Notes are kept in this browser’s storage and survive a reload.'

  return (
    <div
      className="vault-picker-layer"
      onMouseDown={(event) => {
        pressedBesideRef.current = event.target === event.currentTarget
      }}
      onClick={onLayerClick}
    >
      <section
        className="vault-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={dialogRef}
      >
        <div>
          <div className="vault-picker-header">
            <h1 id={titleId}>{isFirst ? 'Open the notes on this server' : 'Open a vault'}</h1>
            {onClose && (
              <button type="button" className="btn btn-ghost" aria-label="Close" disabled={busy} onClick={onClose}>
                <Icon name="close" size={16} />
              </button>
            )}
          </div>
          <p>
            {isFirst
              ? 'This page comes from a SpaceLink server, and the notes on it are for the people who may sign in.'
              : 'A vault is just a folder of Markdown files. Pick where SpaceLink should keep yours — you can switch at any time from the status bar.'}
          </p>
        </div>

        {!isFirst && (
          <div className="vault-picker-options">
            <VaultCard
              choice="demo"
              icon="star"
              title="Try the demo vault"
              description={`Recommended — ${plural(DEMO_NOTE_COUNT, 'note')} covering links, tags, search and the graph. Nothing is saved.`}
              disabled={busy}
              busy={opening === 'demo'}
              onPick={onPick}
            />

            <VaultCard
              choice="browser"
              icon="files"
              title={stored?.present ? 'Continue where you left off' : 'Start empty'}
              description={browserDescription}
              disabled={busy}
              busy={opening === 'browser'}
              onPick={onPick}
            />

            <VaultCard
              choice="directory"
              icon="folder-open"
              title="Open a folder"
              description={
                directorySupported
                  ? 'Read and write real Markdown files on your machine. You choose the folder; nothing else is touched.'
                  : 'Unavailable: this browser has no File System Access API, so a local folder cannot be opened.'
              }
              disabled={busy || !directorySupported}
              busy={opening === 'directory'}
              onPick={onPick}
            />
            <VaultCard
              choice="remote"
              icon="link"
              title={remembered ? `Reconnect to ${remembered.name ?? 'your server'}` : 'Connect to a server'}
              description={
                remembered?.email
                  ? `Sync the same vault across every device you own. This device last signed in to that server as ${remembered.email}.`
                  : 'Sync the same vault across every device you own. Run the server on the machine that holds your notes, then sign in here — the same account on your Mac, your PC and your phone shows the same notes.'
              }
              disabled={busy}
              busy={opening === 'remote'}
              onPick={() => setConnecting((open) => !open)}
            />
          </div>
        )}

        {(connecting || isFirst) && (
          <form
            className="vault-connect"
            onSubmit={(event) => {
              event.preventDefault()
              onPick('remote')
            }}
          >
            <label className="dialog-field" htmlFor={`${titleId}-url`}>
              <span>Server address</span>
              <input
                id={`${titleId}-url`}
                ref={addressRef}
                className="input"
                value={serverUrl}
                placeholder="http://192.168.1.20:4899"
                autoComplete="url"
                onPaste={makeRoom}
                onChange={(event) => setServerUrl(event.target.value)}
              />
            </label>
            <div className="segmented" role="radiogroup" aria-label="How to connect">
              {WAYS_IN.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={signInWith === value}
                  // A radio group is one tab stop, and the arrows move within it.
                  // Claiming the role without the behaviour tells a screen-reader
                  // user to press an arrow key that does nothing.
                  tabIndex={signInWith === value ? 0 : -1}
                  className={signInWith === value ? 'segmented-option is-selected' : 'segmented-option'}
                  onClick={() => setSignInWith(value)}
                  onKeyDown={(event) => {
                    if (!ARROWS.includes(event.key)) return
                    event.preventDefault()
                    const next = WAYS_IN[(WAYS_IN.findIndex(([candidate]) => candidate === signInWith) + 1) % WAYS_IN.length]
                    setSignInWith(next[0])
                    const group = event.currentTarget.parentElement
                    const button = group?.querySelectorAll('button')[WAYS_IN.indexOf(next)]
                    if (button instanceof HTMLElement) button.focus()
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {signInWith === 'account' ? (
              <>
                <label className="dialog-field" htmlFor={`${titleId}-email`}>
                  <span>Email</span>
                  <input
                    id={`${titleId}-email`}
                    className="input"
                    value={email}
                    type="email"
                    placeholder="you@example.com"
                    autoComplete="username"
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </label>
                <label className="dialog-field" htmlFor={`${titleId}-password`}>
                  <span>Password</span>
                  <input
                    id={`${titleId}-password`}
                    className="input"
                    value={password}
                    type="password"
                    autoComplete="current-password"
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </label>
                {session && (
                  <p className="dialog-hint">
                    This device is signed in already. It asks for the password only if that sign-in has ended.
                  </p>
                )}
                <p className="dialog-hint">
                  Accounts are made on the machine that holds the notes, with{' '}
                  <code>node server/index.mjs --add-account you@example.com</code>. There is no sign-up form, so there is
                  none to attack.
                </p>
              </>
            ) : (
              <label className="dialog-field" htmlFor={`${titleId}-token`}>
                <span>Access token</span>
                <input
                  id={`${titleId}-token`}
                  className="input"
                  value={serverToken}
                  type="password"
                  placeholder="Printed by the server when it starts"
                  autoComplete="off"
                  onChange={(event) => setServerToken(event.target.value)}
                />
              </label>
            )}
            <div className="dialog-actions">
              {pairing && (
                <button
                  // Another account's button is another button: neither a click
                  // begun on the last one nor its focus carries over to it.
                  key={pairing.token}
                  type="button"
                  className="btn btn-ghost vault-connect-leave"
                  disabled={busy || justLeft}
                  onClick={(event) => {
                    // The second click of a double click was meant for the first account.
                    if (event.detail > 1) return
                    void disconnect(pairing)
                  }}
                >
                  {pairing.email ? `Sign out of ${pairing.email}` : 'Forget this server'}
                </button>
              )}
              {/* The attempt cannot be taken back once it is under way, so there is
                  nothing to press: it opened the vault seconds after "Cancel". */}
              {isFirst ? (
                <button type="button" className="btn" disabled={busy} onClick={() => onPick('demo')}>
                  Look at the demo
                </button>
              ) : (
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setConnecting(false)}>
                  Cancel
                </button>
              )}
              <button type="submit" className="btn btn-primary" disabled={busy || incomplete}>
                {opening === 'remote' ? (signInWith === 'account' ? 'Signing in…' : 'Connecting…') : 'Connect'}
              </button>
            </div>
          </form>
        )}

        {isFirst && (
          <button
            type="button"
            className="btn btn-ghost vault-picker-ways"
            disabled={busy}
            onClick={() => {
              setAllWays(true)
              setConnecting(true)
              // The button goes, and would take the focus out of the dialog with it.
              dialogRef.current?.focus({ preventScroll: true })
            }}
          >
            Other ways to open notes
          </button>
        )}

        <p className="vault-picker-status" role="status">
          {opening !== null && 'Opening vault…'}
          {leaving && 'Saving your last changes before signing out…'}
          {!busy && !isFirst && error === null && stored === null && 'Checking browser storage…'}
        </p>

        {error !== null && (
          <div className="vault-picker-error" role="alert">
            <p>{error.message}</p>
            <button
              type="button"
              className="btn btn-primary"
              // As "Connect": without the password it was a guess at one, and a
              // few of them had the server refuse the right one, too, for a while.
              disabled={busy || (error.choice === 'remote' && incomplete)}
              onClick={() => onPick(error.choice)}
            >
              Try again
            </button>
          </div>
        )}
      </section>
    </div>
  )
}

export default VaultPicker
