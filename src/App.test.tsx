// @vitest-environment jsdom
/**
 * The one moment the shell owns on its own: reopening the server this device
 * was paired with, and what it says when that does not work.
 *
 * Everything below that — the layout, the panels, the editor — has its own
 * tests. This file is here for the boot path, which nothing else reaches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./core/vault/remoteVault', async () => {
  const actual = await vi.importActual<typeof import('./core/vault/remoteVault')>('./core/vault/remoteVault')
  return { ...actual, createRemoteVault: vi.fn() }
})

import { createMemoryVault } from './core/vault/memoryVault'
import { App } from './App'
import { LAST_VAULT_KEY, useAppStore } from './state/store'
import { HANDOFF_KEY, HANDOFF_LEFT_KEY, REMOTE_KEY } from './core/vault/remoteConnection'
import { createRemoteVault, RemoteRefused, RemoteSaid } from './core/vault/remoteVault'
import type { VaultAdapter } from './types'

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

  it('calls the vault what the server calls it now, and remembers that', async () => {
    // The account was pointed at another folder (`--set-vault`) since.
    pairedWithAServer()
    vi.mocked(createRemoteVault).mockImplementation(async ({ name }) => ({
      ...createMemoryVault({ 'Home.md': '# Home\n' }, { name: name ?? 'Work' }),
      kind: 'remote',
    }))

    await boot()

    expect(useAppStore.getState().vaultName).toBe('Work')
    expect(JSON.parse(localStorage.getItem(REMOTE_KEY)!)).toEqual({
      url: 'http://mac.local:4899',
      token: 'a session',
      name: 'Work',
      email: 'me@example.com',
    })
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

describe('a vault that is found again and then cannot be read', () => {
  /** A vault that says hello, and then breaks while its notes are read. */
  function broken(failure: Error, kind: VaultAdapter['kind'] = 'remote'): VaultAdapter {
    return {
      ...createMemoryVault({}, { name: 'Broken' }),
      kind,
      list: () => Promise.reject(failure),
    }
  }

  it('says that the server went away, and opens something', async () => {
    // It used to end on the first-run screen, with no word about the server.
    pairedWithAServer()
    vi.mocked(createRemoteVault).mockResolvedValue(broken(new Error('Could not reach http://mac.local:4899.')))

    await boot()

    expect(toasts().join(' ')).toMatch(/could not reach your sync server/i)
    expect(useAppStore.getState().adapter?.kind).toBe('demo')
    expect(JSON.parse(localStorage.getItem(LAST_VAULT_KEY) ?? 'null')).toMatchObject({ kind: 'remote' })
  })

  it('gives the server’s own reason when it has one', async () => {
    pairedWithAServer()
    vi.mocked(createRemoteVault).mockResolvedValue(broken(new RemoteSaid('The folder this vault lives in is not there.')))

    await boot()

    expect(toasts().join(' ')).toContain('The folder this vault lives in is not there.')
  })

  it('keeps its advice for a sign-in that is refused only then', async () => {
    pairedWithAServer()
    vi.mocked(createRemoteVault).mockResolvedValue(
      broken(new RemoteRefused('That sign-in is no longer valid. Sign in again.')),
    )

    await boot()

    expect(toasts().join(' ')).toMatch(/sign in again\..*status bar/i)
  })

  it('says so of this PC’s own notes as well, and goes on to the last choice', async () => {
    pairedWithAServer()
    window.history.replaceState(null, '', '/#token=this-pc-token')
    vi.mocked(createRemoteVault).mockImplementation(async ({ url }) =>
      url === window.location.origin
        ? broken(new RemoteSaid('The disk is not mounted.'))
        : { ...createMemoryVault({ 'Home.md': '# Home\n' }, { name: 'Notebook' }), kind: 'remote' },
    )

    await boot()

    expect(useAppStore.getState().vaultName).toBe('Notebook')
    expect(toasts()).toEqual(['Could not open the notes of this PC. The disk is not mounted.'])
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

describe('the first visit', () => {
  const served = (service: string) =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ service })))
  const first = () => screen.findByRole('dialog', { name: 'Open the notes on this server' })
  const vault = () => useAppStore.getState().vaultName
  const inTheDemo = async (): Promise<void> => {
    await boot()
    await waitFor(() => expect(vault()).toBe('Demo vault'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(toasts()).toEqual([])
  }
  beforeEach(() => useAppStore.setState({ adapter: null, vaultName: '', notes: new Map() }))
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    delete (window as { isTauri?: boolean }).isTauri
  })

  it('at one\'s own server asks to connect, with its address there, and not the demo', async () => {
    served('spacelink')
    await boot()
    await first()
    expect(screen.getByLabelText<HTMLInputElement>('Server address').value).toBe(location.origin)
    expect(vault()).toBe('')
  })

  it('does so again once this device was signed out, but not for one whose sign-in is kept', async () => {
    localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'remote' }))
    // Said of every vault that is chosen in the picker, also where none was handed over.
    sessionStorage.setItem(HANDOFF_LEFT_KEY, '1')
    const asked = served('spacelink')
    await boot()
    await first()
    expect(vault()).toBe('')

    cleanup()
    asked.mockClear()
    pairedWithAServer()
    vi.mocked(createRemoteVault).mockRejectedValue(new Error('away'))
    await boot()
    await waitFor(() => expect(vault()).toBe('Demo vault'))
    expect(asked).not.toHaveBeenCalled()
  })

  it('has nothing behind the form that can be used', async () => {
    served('spacelink')
    await boot()
    await first()
    for (const [key, code] of [['p', 'KeyP'], ['n', 'KeyN'], ['o', 'KeyO']]) fireEvent.keyDown(document.body, { key, code, ctrlKey: true })
    fireEvent.keyDown(document.body, { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    expect(useAppStore.getState().palette).toBeNull()
    expect(useAppStore.getState().notes.size).toBe(0)
    const shell = document.querySelectorAll('.ribbon, .sidebar, .workspace-area, .right-sidebar, .statusbar')
    expect(shell.length).toBeGreaterThan(3)
    for (const part of shell) expect(part.hasAttribute('inert'), part.className).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Look at the demo' }))
    await waitFor(() => expect(vault()).toBe('Demo vault'))
    expect(document.querySelector('[inert]')).toBeNull()
    fireEvent.keyDown(document.body, { key: 'o', code: 'KeyO', ctrlKey: true })
    expect(useAppStore.getState().palette).toBe('quickswitch')
    act(() => useAppStore.getState().setPalette(null))
  })

  it('has the demo as a way out, which is then what was open', async () => {
    const asked = served('spacelink')
    await boot()
    await first()
    fireEvent.click(screen.getByRole('button', { name: 'Look at the demo' }))
    await waitFor(() => expect(vault()).toBe('Demo vault'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    cleanup()
    asked.mockClear()
    await inTheDemo()
    expect(asked).not.toHaveBeenCalled()
  })

  it('shows all the ways when the vault picker is asked for', async () => {
    served('spacelink')
    await boot()
    await first()
    act(() => void window.dispatchEvent(new Event('spacelink:open-vault-picker')))
    expect(screen.getByRole('dialog', { name: 'Open a vault' })).toBeTruthy()
  })

  it('opens the demo on a page some other program serves', async () => {
    served('something else')
    await inTheDemo()
  })

  it('opens the demo where nobody answers', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    await inTheDemo()
  })

  it('says that the demo cannot be fetched, and has a way on', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.doMock('./core/vault/demoVault', () => {
      throw new TypeError('Failed to fetch dynamically imported module')
    })
    try {
      await boot()
      await waitFor(() => expect(toasts()).toEqual(['The demo could not be loaded. Check the connection and try again, or reload the app.']))
      expect(vault()).toBe('')
      // The form to choose a vault needs none of its notes.
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Open a vault' })).toBeTruthy())
    } finally {
      vi.doUnmock('./core/vault/demoVault')
    }
  })

  it('opens no demo any more that came after the app was gone', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    let come = (): void => {}
    let isAsked = false
    const came = new Promise<void>((done) => (come = done))
    vi.doMock('./core/vault/demoVault', async (real) => {
      isAsked = true
      await came
      return real()
    })
    try {
      await act(async () => void render(<App />))
      await waitFor(() => expect(isAsked).toBe(true))
      cleanup()
      come()
      // The app had asked for it first, and so it has its answer before this one.
      await import('./core/vault/demoVault')
      await new Promise((done) => setTimeout(done, 0))
      expect(vault()).toBe('')
      expect(useAppStore.getState()).toMatchObject({ loading: false, adapter: null })
    } finally {
      vi.doUnmock('./core/vault/demoVault')
    }
  })

  it('waits no longer than a second and a half for an answer', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => undefined))
    const start = Date.now()
    await act(async () => void render(<App />))
    await waitFor(() => expect(vault()).toBe('Demo vault'), { timeout: 3000 })
    expect(Date.now() - start).toBeGreaterThan(1400)
  })

  it('never asks in the desktop app, where it is another PC that is meant', async () => {
    const asked = served('spacelink')
    ;(window as { isTauri?: boolean }).isTauri = true
    await inTheDemo()
    expect(asked).not.toHaveBeenCalled()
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

describe('a window with this PC\'s notes, once the reader opened others in it', () => {
  const thisPc = (): string => window.location.origin
  let away: Set<string>

  beforeEach(() => {
    away = new Set()
    vi.mocked(createRemoteVault).mockImplementation(async ({ url }) => {
      if (away.has(url)) throw new Error(`Could not reach ${url}.`)
      const name = url === thisPc() ? 'This PC' : 'Other PC'
      return { ...createMemoryVault({ 'Home.md': '# Home\n' }, { name }), kind: 'remote' }
    })
  })

  /** Launched on this PC's notes, the reader then connects to the other PC. */
  async function choosesTheOther(): Promise<void> {
    window.history.replaceState(null, '', '/#token=this-pc-token')
    await boot()
    expect(useAppStore.getState().vaultName).toBe('This PC')
    await act(async () => {
      window.dispatchEvent(new Event('spacelink:open-vault-picker'))
    })
    fireEvent.click(await vi.waitUntil(() => document.querySelector('.vault-picker-option[data-choice="remote"]')))
    fireEvent.click(screen.getByRole('radio', { name: 'Access token' }))
    fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'http://other.local:4899' } })
    fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'the-token' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    })
    await waitFor(() => expect(useAppStore.getState().vaultName).toBe('Other PC'))
  }

  async function reload(): Promise<void> {
    cleanup()
    useAppStore.setState({ toasts: [], adapter: null, vaultName: '' })
    await boot()
  }

  it('comes back to the others on a reload', async () => {
    await choosesTheOther()
    await reload()
    expect(useAppStore.getState().vaultName, 'a reload changed vault').toBe('Other PC')
    expect(toasts()).toEqual([])
  })

  it('falls back on this PC\'s before the demo, says why, and remembers the choice', async () => {
    await choosesTheOther()
    away.add('http://other.local:4899')
    await reload()
    expect(useAppStore.getState().vaultName).toBe('This PC')
    expect(toasts().join(' ')).toMatch(/could not reach your sync server/i)

    away.clear()
    await reload()
    expect(useAppStore.getState().vaultName, 'the fallback was taken for a choice').toBe('Other PC')
  })

  it('opens this PC\'s again when it is launched anew', async () => {
    await choosesTheOther()
    window.history.replaceState(null, '', '/#token=a-new-token')
    await reload()
    expect(useAppStore.getState().vaultName).toBe('This PC')
    expect(sessionStorage.getItem(HANDOFF_LEFT_KEY)).toBeNull()
  })
})

describe('the picker over an open vault', () => {
  it('goes away again on Escape, and stays when there is no vault', async () => {
    localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'demo' }))
    await boot()
    await act(async () => {
      window.dispatchEvent(new Event('spacelink:open-vault-picker'))
    })
    expect(screen.getByRole('dialog', { name: 'Open a vault' })).toBeTruthy()
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })
    expect(screen.queryByRole('dialog', { name: 'Open a vault' })).toBeNull()

    await act(async () => {
      useAppStore.setState({ adapter: null })
    })
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })
    expect(screen.getByRole('dialog', { name: 'Open a vault' })).toBeTruthy()
  })
})

describe('text on its way to a vault that was just left', () => {
  it('is asked about when the page is closed, and by a question on top of the settings', async () => {
    await boot()
    // Here already, as it is soon after the start: its code cannot come while the clock is a false one.
    await import('./ui/SettingsModal')
    const store = useAppStore.getState
    /** Whether the browser would ask before it closes the page. */
    const asks = (): boolean => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    vi.useFakeTimers()
    try {
      const anna = createMemoryVault({ 'Home.md': '# Anna\n' }, { name: 'Anna' })
      anna.write = () => new Promise(() => {}) // never answered
      await act(() => store().openVault(anna))
      expect(asks()).toBe(false)
      act(() => store().setNoteContent('Home.md', '# Anna\n\nmine\n'))
      const opening = store().openVault(createMemoryVault({ 'Home.md': '# Ben\n' }, { name: 'Ben' }))
      await act(() => vi.advanceTimersByTimeAsync(6_000))
      await act(() => opening)
      expect(store().vaultName).toBe('Ben')
      expect(store().dirty.size, 'nothing of the new vault is unsaved').toBe(0)
      expect(store().dialog).toBeNull()
      expect(asks(), 'the page closed without a word').toBe(true)

      act(() => void window.dispatchEvent(new Event('spacelink:open-settings')))
      await act(() => vi.advanceTimersByTimeAsync(5_000))
      const titles = (): (string | null | undefined)[] =>
        [...document.querySelectorAll('.modal h2')].map((title) => title.textContent)
      // The last on the page is the one on top.
      expect(titles()).toEqual(['Settings', 'Unsaved changes'])
      expect(asks(), 'told already').toBe(false)
      act(() => void fireEvent.keyDown(document.activeElement!, { key: 'Escape' }))
      expect(titles(), 'one Escape closed both').toEqual(['Settings'])
      act(() => void fireEvent.keyDown(document.activeElement!, { key: 'Escape' }))
      expect(titles()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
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
