// @vitest-environment jsdom
/**
 * The one moment the shell owns on its own: reopening the server this device
 * was paired with, and what it says when that does not work.
 *
 * Everything below that — the layout, the panels, the editor — has its own
 * tests. This file is here for the boot path, which nothing else reaches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'

vi.mock('./core/vault/remoteVault', async () => {
  const actual = await vi.importActual<typeof import('./core/vault/remoteVault')>('./core/vault/remoteVault')
  return { ...actual, createRemoteVault: vi.fn() }
})

import { createMemoryVault } from './core/vault/memoryVault'
import { App } from './App'
import { LAST_VAULT_KEY, useAppStore } from './state/store'
import { HANDOFF_KEY, REMOTE_KEY } from './core/vault/remoteConnection'
import { createRemoteVault, RemoteRefused } from './core/vault/remoteVault'

/** The state a device is in after it has been paired with a server. */
function pairedWithAServer(): void {
  // Stored as the store writes it: the kind in an object, not a bare string.
  localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'remote' }))
  localStorage.setItem(
    REMOTE_KEY,
    JSON.stringify({ url: 'http://mac.local:4899', token: 'a session', name: 'Notebook', email: 'me@example.com' }),
  )
}

/** The toasts on screen, as the reader would read them. */
const toasts = (): string[] => useAppStore.getState().toasts.map((toast) => toast.message)

/**
 * Render, and let the boot finish.
 *
 * Reopening a vault is a chain of awaits — the remembered kind, the adapter,
 * the whole vault read into the store — and the toast is the last thing in it.
 * Asserting before that lands would pass for the wrong reason: nothing has
 * been said yet, which is not the same as nothing being said.
 */
async function boot(): Promise<void> {
  await act(async () => {
    render(<App />)
  })
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && useAppStore.getState().loading) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20))
    })
  }
  await act(async () => {
    await new Promise((done) => setTimeout(done, 50))
  })
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.mocked(createRemoteVault).mockReset()
  // The store is module state and outlives a render: a toast from the last
  // test would otherwise be read as this one's.
  useAppStore.setState({ toasts: [] })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
})

describe('reopening the server this device was paired with', () => {
  it('sends a reader whose sign-in was refused to sign in again', async () => {
    // `--set-password` signs every device out, which is what it is for. The
    // device that was signed out is told the truth about it rather than being
    // told its server is unreachable — the server is up; the credential is not.
    pairedWithAServer()
    vi.mocked(createRemoteVault).mockRejectedValue(
      new RemoteRefused('That sign-in is no longer valid. Sign in again.'),
    )

    await boot()

    expect(toasts().join(' ')).toMatch(/sign in again/i)
    expect(toasts().join(' '), 'a refused sign-in was reported as an unreachable server').not.toMatch(/reload/i)
    // The pairing is kept: it is what pre-fills the address and the email.
    expect(localStorage.getItem(REMOTE_KEY)).toContain('me@example.com')
  })

  it('tells a reader whose server is away to reload once it is back', async () => {
    pairedWithAServer()
    vi.mocked(createRemoteVault).mockRejectedValue(new Error('Could not reach http://mac.local:4899.'))

    await boot()

    expect(toasts().join(' ')).toMatch(/reload once it is back/i)
    expect(toasts().join(' '), 'a server that is away was blamed on the reader').not.toMatch(/sign in again/i)
  })

  it('says nothing at all when the server opens', async () => {
    pairedWithAServer()
    vi.mocked(createRemoteVault).mockResolvedValue({
      ...createMemoryVault({ 'Home.md': '# Home\n' }, { name: 'Notebook' }),
      kind: 'remote',
    })

    await boot()

    // The vault really did open — otherwise "no toast" would pass for a boot
    // that never got that far, which is the failure this is meant to catch.
    expect(useAppStore.getState().vaultName, 'the vault never opened').toBe('Notebook')
    expect(toasts(), 'a vault that opened fine still complained').toEqual([])
  })
})

describe('a boot that never had a server to reopen', () => {
  it('says nothing about a sync server to a device that was never paired with one', async () => {
    // The demo vault, reached because nothing else was remembered. A device
    // that has never seen a sync server must not be told its sync server
    // could not be reached — the sentence would be pure noise, and the reader
    // would go looking for a server that does not exist.
    localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'demo' }))

    await boot()

    expect(vi.mocked(createRemoteVault), 'a device with no pairing called a server').not.toHaveBeenCalled()
    expect(toasts(), 'a device that never had a server was told about one').toEqual([])
  })
})

describe('a connection handed over by the desktop app on this PC', () => {
  /** The desktop app opening this page with its own server's token. */
  function handedOver(token: string): void {
    window.history.replaceState(null, '', `/#token=${token}`)
  }

  const thisPc = (): string => window.location.origin

  function opens(name: string): void {
    vi.mocked(createRemoteVault).mockResolvedValue({
      ...createMemoryVault({ 'Home.md': '# Home\n' }, { name }),
      kind: 'remote',
    })
  }

  const connectedTo = (): string[] => vi.mocked(createRemoteVault).mock.calls.map(([connection]) => connection.url)

  it('does not replace the server the reader connected to', async () => {
    pairedWithAServer()
    handedOver('this-pc-token')
    opens('This PC')

    await boot()

    expect(useAppStore.getState().vaultName).toBe('This PC')
    expect(connectedTo()).toEqual([thisPc()])
    // Switching this PC back to "uses another PC's notes" must still find it.
    expect(JSON.parse(localStorage.getItem(REMOTE_KEY) ?? 'null')).toMatchObject({
      url: 'http://mac.local:4899',
      token: 'a session',
    })
  })

  it('is not reopened by a later launch that hands nothing over', async () => {
    handedOver('this-pc-token')
    opens('This PC')
    await boot()
    expect(connectedTo()).toEqual([thisPc()])

    // The next launch, without a token: a window meant to use another PC's
    // notes must not open this PC's own.
    cleanup()
    sessionStorage.clear()
    vi.mocked(createRemoteVault).mockClear()
    await boot()

    expect(connectedTo(), 'this PC\'s own server was reopened without being handed over').toEqual([])
    expect(localStorage.getItem(REMOTE_KEY)).toBeNull()
  })

  it('is reopened by a reload of the same window', async () => {
    handedOver('this-pc-token')
    opens('This PC')
    await boot()
    expect(window.location.hash, 'the token was left in the address').toBe('')

    cleanup()
    vi.mocked(createRemoteVault).mockClear()
    await boot()

    expect(vi.mocked(createRemoteVault).mock.calls.map(([connection]) => connection)).toEqual([
      { url: thisPc(), token: 'this-pc-token' },
    ])
  })
})

describe('a window the desktop app opened to use another PC\'s notes', () => {
  /** What the desktop app opens for "This PC uses another PC's notes". */
  function openedAsClient(): void {
    window.history.replaceState(null, '', '/#client')
  }

  const connectedTo = (): string[] => vi.mocked(createRemoteVault).mock.calls.map(([connection]) => connection.url)

  it('does not show this PC\'s own notes, and asks for the other PC', async () => {
    // The same window was showing this PC's own vault until the reader
    // switched: the handoff is in the session, and a version before the
    // handoff had its own place saved it as the pairing too.
    const ownServer = { url: window.location.origin, token: 'this-pc-token' }
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(ownServer))
    localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'remote' }))
    localStorage.setItem(REMOTE_KEY, JSON.stringify({ ...ownServer, name: 'Notes' }))
    openedAsClient()

    await boot()

    expect(connectedTo(), 'this PC\'s own server was opened').toEqual([])
    expect(screen.getByLabelText('Server address')).toBeTruthy()
    expect(window.location.hash).toBe('')
    expect(sessionStorage.getItem(HANDOFF_KEY)).toBeNull()
    expect(localStorage.getItem(REMOTE_KEY), 'the form was pre-filled with this PC\'s own token').toBeNull()
  })

  it('reconnects to the other PC it was paired with', async () => {
    pairedWithAServer()
    openedAsClient()
    vi.mocked(createRemoteVault).mockResolvedValue({
      ...createMemoryVault({ 'Home.md': '# Home\n' }, { name: 'Notebook' }),
      kind: 'remote',
    })

    await boot()

    expect(connectedTo()).toEqual(['http://mac.local:4899'])
    expect(useAppStore.getState().vaultName).toBe('Notebook')
  })
})
