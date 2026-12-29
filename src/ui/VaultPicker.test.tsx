import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, vi } from 'vitest'

import type { NotePath, VaultAdapter } from '../types'
import { emptyIndex } from '../core/graph/index'
import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import { DEMO_NOTE_COUNT, VaultPicker } from './VaultPicker'

// The browser and directory backends are stubbed: one needs IndexedDB and the
// other needs a user gesture plus the File System Access API, neither of which
// jsdom has. The demo vault is left real — it is pure in-memory.
vi.mock('../core/vault/browserVault', () => ({
  createBrowserVault: vi.fn(),
  hasStoredVault: vi.fn(),
  seedVault: vi.fn(),
}))
vi.mock('../core/vault/directoryVault', () => ({
  isDirectoryVaultSupported: vi.fn(),
  pickDirectoryVault: vi.fn(),
}))
// The sync client is stubbed for the same reason: it wants a server. What is
// under test here is what the form does with the answer, not the HTTP; what
// it asks of a server is in `VaultPicker.server.test.tsx`.
vi.mock('../core/vault/remoteVault', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/vault/remoteVault')>()),
  createRemoteVault: vi.fn(),
  openWithAccount: vi.fn(),
  signOut: vi.fn(),
}))

import { createBrowserVault, hasStoredVault, seedVault } from '../core/vault/browserVault'
import { isDirectoryVaultSupported, pickDirectoryVault } from '../core/vault/directoryVault'
import { createRemoteVault, openWithAccount, signOut } from '../core/vault/remoteVault'

const PRISTINE = useAppStore.getState()

const STORED_NOTES: Record<NotePath, string> = {
  'Kept.md': '# Kept\n',
  'Notes/Other.md': '# Other\n',
  'Notes/Third.md': '# Third\n',
}

function browserAdapter(files: Record<NotePath, string> = {}): VaultAdapter {
  return { ...createMemoryVault(files, { name: 'SpaceLink' }), kind: 'browser' }
}

/** Render and let the "what is in browser storage?" probe settle. */
async function show(onReady?: () => void): Promise<void> {
  await act(async () => {
    render(<VaultPicker onReady={onReady} />)
  })
}

function card(choice: 'demo' | 'browser' | 'directory' | 'remote'): HTMLButtonElement {
  const node = document.querySelector<HTMLButtonElement>(`.vault-picker-option[data-choice="${choice}"]`)
  if (!node) throw new Error(`No ${choice} card rendered`)
  return node
}

async function click(choice: 'demo' | 'browser' | 'directory'): Promise<void> {
  await act(async () => {
    fireEvent.click(card(choice))
  })
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(
    {
      ...PRISTINE,
      notes: new Map(),
      attachments: [],
      index: emptyIndex(),
      adapter: null,
      vaultName: '',
      loading: false,
      error: null,
      dirty: new Set(),
      saving: new Set(),
      settings: { ...DEFAULT_SETTINGS },
      toasts: [],
      recent: [],
      starred: [],
      panes: [{ id: 'pane-a', tabs: [], activeTabId: null }],
      activePaneId: 'pane-a',
    },
    true,
  )

  vi.mocked(hasStoredVault).mockResolvedValue(false)
  vi.mocked(createBrowserVault).mockImplementation(async () => browserAdapter())
  vi.mocked(seedVault).mockResolvedValue(undefined)
  vi.mocked(isDirectoryVaultSupported).mockReturnValue(false)
  vi.mocked(pickDirectoryVault).mockResolvedValue(null)
  vi.mocked(openWithAccount).mockImplementation(async () => ({
    adapter: await vi.mocked(createRemoteVault)({ url: '', token: '' }),
    token: 'session-token',
    email: 'me@example.com',
  }))
  vi.mocked(signOut).mockResolvedValue(undefined)
  vi.mocked(createRemoteVault).mockImplementation(async () => ({
    ...createMemoryVault({ 'Synced.md': '# Synced\n' }, { name: 'Notebook' }),
    kind: 'remote',
  }))
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('VaultPicker', () => {
  it('offers four keyboard-reachable cards, demo first', async () => {
    await show()

    const cards = [...document.querySelectorAll<HTMLButtonElement>('.vault-picker-option')]
    expect(cards).toHaveLength(4)
    expect(cards.every((node) => node.tagName === 'BUTTON' && node.type === 'button')).toBe(true)
    expect(cards.map((node) => node.dataset.choice)).toEqual(['demo', 'browser', 'directory', 'remote'])
    expect(screen.getByText('Try the demo vault')).toBeTruthy()
    // The recommendation, and the size of what you are about to open.
    expect(card('demo').textContent).toMatch(/Recommended — \d+ notes/)
  })

  it('leaves an Escape alone that something on top of it has taken', async () => {
    const onClose = vi.fn()
    await act(async () => {
      render(<VaultPicker onClose={onClose} />)
    })
    // As the command palette does it (`useHotkeys`): on the window, before
    // this is asked, and gone from the page by the time it is.
    const palette = (event: KeyboardEvent): void => event.preventDefault()
    window.addEventListener('keydown', palette, true)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    window.removeEventListener('keydown', palette, true)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('asks for an address and a token before it will connect to a server', async () => {
    await show()

    // The form is not in the way until the card asks for it.
    expect(screen.queryByLabelText('Server address')).toBeNull()

    await act(async () => {
      fireEvent.click(card('remote'))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Access token' }))
    })

    const address = screen.getByLabelText('Server address') as HTMLInputElement
    const token = screen.getByLabelText('Access token') as HTMLInputElement
    expect(token.type).toBe('password')

    // Connecting stays disabled until both halves are there — a half-filled
    // pairing would only fail against the server.
    const connect = screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement
    expect(connect.disabled).toBe(true)

    await act(async () => {
      fireEvent.change(address, { target: { value: 'http://192.168.1.20:4899' } })
    })
    expect((screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement).disabled).toBe(true)

    await act(async () => {
      fireEvent.change(token, { target: { value: 'a-token' } })
    })
    expect((screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('opens the demo vault into the store and tells the shell it is done', async () => {
    const onReady = vi.fn()
    await show(onReady)
    await click('demo')
    await vi.waitFor(() => expect(onReady).toHaveBeenCalled())

    const state = useAppStore.getState()
    expect(state.vaultName).toBe('Demo vault')
    expect(state.adapter?.kind).toBe('demo')
    expect(state.notes.size).toBeGreaterThan(0)
    expect(state.error).toBeNull()
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('says how many notes the demo has, without having fetched them', async () => {
    const { DEMO_NOTES } = await import('../core/vault/demoVault')
    expect(Object.keys(DEMO_NOTES).filter((path) => /\.md$/i.test(path))).toHaveLength(DEMO_NOTE_COUNT)

    vi.resetModules()
    const fetched = vi.fn()
    vi.doMock('../core/vault/demoVault', () => {
      fetched()
      throw new TypeError('Failed to fetch dynamically imported module')
    })
    try {
      const again = await import('./VaultPicker')
      expect(fetched).not.toHaveBeenCalled()
      await act(async () => void render(<again.VaultPicker />))
      await click('demo')
      await vi.waitFor(() => expect(fetched).toHaveBeenCalled())
      expect((await screen.findByRole('alert')).textContent).toContain('The demo could not be loaded. Check the connection and try again, or reload the app.')
      expect(card('demo').disabled).toBe(false)
    } finally {
      vi.doUnmock('../core/vault/demoVault')
      vi.resetModules()
    }
  })

  it('offers an empty browser vault and seeds it with a single welcome note', async () => {
    await show()

    expect(card('browser').textContent).toContain('Start empty')
    await click('browser')

    expect(vi.mocked(seedVault)).toHaveBeenCalledTimes(1)
    const [, files] = vi.mocked(seedVault).mock.calls[0]!
    expect(Object.keys(files)).toEqual(['Welcome.md'])
    expect(useAppStore.getState().adapter?.kind).toBe('browser')
  })

  it('offers to continue an existing browser vault, with its note count, and does not reseed', async () => {
    vi.mocked(hasStoredVault).mockResolvedValue(true)
    vi.mocked(createBrowserVault).mockImplementation(async () => browserAdapter(STORED_NOTES))
    await show()

    expect(screen.getByText('Continue where you left off')).toBeTruthy()
    expect(card('browser').textContent).toContain('3 notes')

    await click('browser')
    expect(vi.mocked(seedVault)).not.toHaveBeenCalled()
    expect([...useAppStore.getState().notes.keys()].sort()).toEqual(['Kept.md', 'Notes/Other.md', 'Notes/Third.md'])
  })

  it('falls back to the empty wording when the storage probe fails', async () => {
    vi.mocked(hasStoredVault).mockRejectedValue(new Error('storage blocked'))
    await show()
    expect(card('browser').textContent).toContain('Start empty')
    expect(useAppStore.getState().toasts).toHaveLength(0)
  })

  it('disables the folder card and says why when the browser lacks the API', async () => {
    await show()

    const folder = card('directory')
    expect(folder.disabled).toBe(true)
    expect(folder.textContent).toContain('File System Access API')

    fireEvent.click(folder)
    expect(vi.mocked(pickDirectoryVault)).not.toHaveBeenCalled()
  })

  it('enables the folder card where the API exists', async () => {
    vi.mocked(isDirectoryVaultSupported).mockReturnValue(true)
    const adapter: VaultAdapter = { ...createMemoryVault({ 'Note.md': '# Note\n' }, { name: 'my-vault' }), kind: 'directory' }
    vi.mocked(pickDirectoryVault).mockResolvedValue(adapter)
    const onReady = vi.fn()
    await show(onReady)

    expect(card('directory').disabled).toBe(false)
    await click('directory')

    expect(useAppStore.getState().vaultName).toBe('my-vault')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('treats a cancelled folder picker as a no-op', async () => {
    vi.mocked(isDirectoryVaultSupported).mockReturnValue(true)
    vi.mocked(pickDirectoryVault).mockResolvedValue(null)
    const onReady = vi.fn()
    await show(onReady)

    await click('directory')

    expect(onReady).not.toHaveBeenCalled()
    expect(useAppStore.getState().adapter).toBeNull()
    expect(useAppStore.getState().toasts).toHaveLength(0)
    expect(screen.queryByRole('alert')).toBeNull()
    // Still usable: the cards are not left in their loading state.
    expect(card('demo').disabled).toBe(false)
  })

  it('shows an error with a retry, and toasts it, when opening fails', async () => {
    vi.mocked(isDirectoryVaultSupported).mockReturnValue(true)
    vi.mocked(pickDirectoryVault).mockRejectedValue(new Error('Permission was not granted.'))
    const onReady = vi.fn()
    await show(onReady)

    await click('directory')

    expect(onReady).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('Permission was not granted.')
    expect(useAppStore.getState().toasts.map((toast) => [toast.kind, toast.message])).toEqual([
      ['error', 'Permission was not granted.'],
    ])

    // Retrying re-runs the same choice, and a success clears the error.
    const adapter: VaultAdapter = { ...createMemoryVault({ 'A.md': '# A\n' }, { name: 'second-try' }), kind: 'directory' }
    vi.mocked(pickDirectoryVault).mockResolvedValue(adapter)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    })

    expect(vi.mocked(pickDirectoryVault)).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(useAppStore.getState().vaultName).toBe('second-try')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('reports a vault that fails to load rather than silently opening nothing', async () => {
    const broken: VaultAdapter = {
      ...createMemoryVault({}, { name: 'broken' }),
      kind: 'browser',
      list: () => Promise.reject(new Error('Vault is unreadable')),
    }
    vi.mocked(createBrowserVault).mockImplementation(async () => broken)
    const onReady = vi.fn()
    await show(onReady)

    await click('browser')

    expect(onReady).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('Vault is unreadable')
  })

  describe('closing it without choosing', () => {
    async function showOver(onClose?: () => void): Promise<void> {
      await act(async () => {
        render(
          <>
            <button type="button">Behind</button>
            <VaultPicker onClose={onClose} />
          </>,
        )
      })
    }
    const layer = (): HTMLElement => document.querySelector<HTMLElement>('.vault-picker-layer')!
    const press = (key: string, shiftKey = false): void => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key, shiftKey })
    }

    it('closes on its button, on Escape and on a click beside it', async () => {
      const onClose = vi.fn()
      await showOver(onClose)
      fireEvent.click(screen.getByRole('button', { name: 'Close' }))
      expect(onClose).toHaveBeenCalledTimes(1)
      press('Escape')
      expect(onClose).toHaveBeenCalledTimes(2)
      fireEvent.mouseDown(layer())
      fireEvent.click(layer())
      expect(onClose).toHaveBeenCalledTimes(3)

      // Neither a click in it, nor text selected in it and let go outside.
      fireEvent.click(screen.getByRole('heading', { name: 'Open a vault' }))
      fireEvent.mouseDown(screen.getByRole('heading', { name: 'Open a vault' }))
      fireEvent.click(layer())
      expect(onClose).toHaveBeenCalledTimes(3)
    })

    it('cannot be closed while there is no vault to go back to', async () => {
      await showOver()
      expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
      press('Escape')
      fireEvent.click(layer())
      expect(screen.getByRole('dialog')).toBeTruthy()
    })

    it('leaves Escape to a dialog that lies over it', async () => {
      const onClose = vi.fn()
      await showOver(onClose)
      const question = document.createElement('div')
      question.setAttribute('aria-modal', 'true')
      document.body.append(question)
      try {
        press('Escape')
        expect(onClose).not.toHaveBeenCalled()
      } finally {
        question.remove()
      }
      press('Escape')
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('stays, with nothing to cancel, while a vault is being opened', async () => {
      // "Cancel" took the form away, and seconds later the vault opened anyway.
      let release = (): void => {}
      vi.mocked(createRemoteVault).mockImplementation(
        () =>
          new Promise<VaultAdapter>((resolve) => {
            release = () => resolve(browserAdapter())
          }),
      )
      localStorage.setItem('spacelink.remote', JSON.stringify({ url: 'http://mac.local:4899', token: 'the-token' }))
      const onClose = vi.fn()
      await showOver(onClose)
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
      })
      expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true)
      expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true)
      press('Escape')
      fireEvent.click(layer())
      expect(onClose).not.toHaveBeenCalled()

      await act(async () => {
        release()
      })
      expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false)
    })

    it('takes the focus, keeps it, and gives it back', async () => {
      const opener = document.createElement('button')
      document.body.append(opener)
      opener.focus()
      try {
        await showOver(vi.fn())
        const dialog = screen.getByRole('dialog')
        expect(document.activeElement).toBe(dialog)

        const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])')]
        press('Tab')
        expect(document.activeElement).toBe(buttons[0])
        press('Tab', true)
        expect(document.activeElement).toBe(buttons[buttons.length - 1])
        press('Tab')
        expect(document.activeElement).toBe(buttons[0])

        cleanup()
        expect(document.activeElement).toBe(opener)
      } finally {
        opener.remove()
      }
    })
  })

  it('locks the other cards while one is opening', async () => {
    let release = (): void => {}
    vi.mocked(createBrowserVault).mockImplementation(
      () =>
        new Promise<VaultAdapter>((resolve) => {
          release = () => resolve(browserAdapter())
        }),
    )
    await show()

    await act(async () => {
      fireEvent.click(card('browser'))
    })
    expect(card('browser').getAttribute('aria-busy')).toBe('true')
    expect(card('browser').textContent).toContain('Opening…')
    expect(card('demo').disabled).toBe(true)

    await act(async () => {
      release()
    })
    expect(card('demo').disabled).toBe(false)
  })

  /**
   * Signing in is the path that makes several devices feel like one app, so
   * what matters is what the form keeps afterwards: the session, never the
   * password.
   */
  describe('signing in to a server', () => {
    /** Open the card and fill the sign-in form. */
    async function fillSignIn(email = 'me@example.com', password = 'a long enough password'): Promise<void> {
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'http://mac.local:4899' } })
      })
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } })
      })
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } })
      })
    }

    it('offers an account before a token, because that is the way that works on more than one device', async () => {
      await show()
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      expect((screen.getByRole('radio', { name: 'Sign in' }) as HTMLElement).getAttribute('aria-checked')).toBe('true')
      expect(screen.getByLabelText('Email')).toBeTruthy()
      expect(screen.queryByLabelText('Access token')).toBeNull()
      // And says where an account comes from, since there is no sign-up form.
      expect(document.querySelector('.vault-connect')?.textContent).toContain('--add-account')
    })

    describe('at the address of a server', () => {
      const served = (service: string) =>
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ service })))
      const address = () => screen.getByLabelText<HTMLInputElement>('Server address').value
      const open = () => act(async () => void fireEvent.click(card('remote')))
      afterEach(() => {
        vi.restoreAllMocks()
        delete (window as { isTauri?: boolean }).isTauri
      })

      it('fills in that address, which is the one meant', async () => {
        const fetched = served('spacelink')
        await show()
        await open()
        expect(address()).toBe(location.origin)
        expect(fetched.mock.calls.map(([url]) => url)).toEqual([`${location.origin}/api/health`])
      })

      it('lets what is typed take its place when somebody is in the field already', async () => {
        let answer: (response: Response) => void = () => undefined
        vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise((resolve) => void (answer = resolve)))
        await show()
        await open()
        const field = screen.getByLabelText<HTMLInputElement>('Server address')
        field.focus()
        await act(async () => answer(new Response(JSON.stringify({ service: 'spacelink' }))))
        expect(field.value).toBe(location.origin)
        // All of it is selected: a pasted address does not come before or behind it.
        expect([field.selectionStart, field.selectionEnd]).toEqual([0, location.origin.length])
      })

      it('fills in nothing on a page some other program serves', async () => {
        served('something else')
        await show()
        await open()
        expect(address()).toBe('')
      })

      it('fills in nothing in the desktop app, where it is another PC that is meant', async () => {
        const fetched = served('spacelink')
        ;(window as { isTauri?: boolean }).isTauri = true
        await show()
        await open()
        expect(address()).toBe('')
        expect(fetched).not.toHaveBeenCalled()
      })
    })

    describe('on the first visit to a server', () => {
      const first = async (): Promise<HTMLInputElement> => {
        await act(async () => void render(<VaultPicker server="http://nas.local:4899" />))
        return screen.getByLabelText<HTMLInputElement>('Server address')
      }

      it('has the form alone, with the address, and the other ways behind a button', async () => {
        const field = await first()
        expect(screen.getByRole('dialog', { name: 'Open the notes on this server' })).toBeTruthy()
        expect(field.value).toBe('http://nas.local:4899')
        expect(document.querySelectorAll('.vault-picker-option')).toHaveLength(0)
        expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()

        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'me@example.com' } })
        fireEvent.click(screen.getByRole('button', { name: 'Other ways to open notes' }))
        expect(document.querySelectorAll('.vault-picker-option')).toHaveLength(4)
        // What was typed is still there.
        expect(screen.getByLabelText<HTMLInputElement>('Email').value).toBe('me@example.com')
        expect(screen.getByRole('dialog', { name: 'Open a vault' })).toBe(document.activeElement)
      })

      it('lets a pasted address take the place of the known one, and of none that was typed', async () => {
        const field = await first()
        field.focus()
        field.setSelectionRange(3, 3)
        fireEvent.paste(field)
        expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length])

        fireEvent.change(field, { target: { value: 'http://other.local' } })
        field.setSelectionRange(3, 3)
        fireEvent.paste(field)
        expect([field.selectionStart, field.selectionEnd]).toEqual([3, 3])
      })

      it('leaves a part of the address that is selected to the paste', async () => {
        const field = await first()
        field.focus()
        field.setSelectionRange(17, 21)
        fireEvent.paste(field)
        expect([field.selectionStart, field.selectionEnd]).toEqual([17, 21])
      })
    })

    it('is one tab stop, and the arrows move within it', async () => {
      await show()
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      const signIn = screen.getByRole('radio', { name: 'Sign in' })
      const token = screen.getByRole('radio', { name: 'Access token' })
      // The selected option is the group's tab stop; the other is skipped.
      expect(signIn.getAttribute('tabindex')).toBe('0')
      expect(token.getAttribute('tabindex')).toBe('-1')

      await act(async () => {
        fireEvent.keyDown(signIn, { key: 'ArrowRight' })
      })
      expect(screen.getByRole('radio', { name: 'Access token' }).getAttribute('aria-checked')).toBe('true')
      expect(screen.getByLabelText('Access token')).toBeTruthy()
      expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Access token' }))

      // Either direction, since there are only two of them.
      await act(async () => {
        fireEvent.keyDown(screen.getByRole('radio', { name: 'Access token' }), { key: 'ArrowLeft' })
      })
      expect(screen.getByRole('radio', { name: 'Sign in' }).getAttribute('aria-checked')).toBe('true')
    })

    it('will not submit half a sign-in', async () => {
      await show()
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      const connect = (): HTMLButtonElement => screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement
      expect(connect().disabled).toBe(true)
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'http://mac.local:4899' } })
      })
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'me@example.com' } })
      })
      expect(connect().disabled).toBe(true)
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a long enough password' } })
      })
      expect(connect().disabled).toBe(false)
    })

    it('opens the account’s vault and remembers the session, never the password', async () => {
      const onReady = vi.fn()
      await show(onReady)
      await fillSignIn()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
      })

      // One call, not two: signing in and opening the vault are a pair, and a
      // sign-in that worked with an open that did not would leave a session on
      // the server this device is about to forget.
      expect(vi.mocked(openWithAccount)).toHaveBeenCalledWith(
        'http://mac.local:4899',
        'me@example.com',
        'a long enough password',
      )
      expect(useAppStore.getState().vaultName).toBe('Notebook')
      expect(onReady).toHaveBeenCalledTimes(1)

      const remembered = JSON.parse(localStorage.getItem('spacelink.remote') ?? '{}') as Record<string, unknown>
      expect(remembered).toEqual({
        url: 'http://mac.local:4899',
        token: 'session-token',
        name: 'Notebook',
        email: 'me@example.com',
      })
      // The password is not in storage, and not left in the field either.
      expect(localStorage.getItem('spacelink.remote')).not.toContain('a long enough password')
      expect((screen.queryByLabelText('Password') as HTMLInputElement | null)?.value ?? '').toBe('')
    })

    it('shows what the server said when the password is refused, and remembers nothing', async () => {
      vi.mocked(openWithAccount).mockRejectedValue(new Error('That email and password do not match an account.'))
      const onReady = vi.fn()
      await show(onReady)
      await fillSignIn()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
      })

      expect(screen.getByRole('alert').textContent).toContain('do not match an account')
      expect(localStorage.getItem('spacelink.remote'), 'a refused sign-in was remembered').toBeNull()
      expect(onReady).not.toHaveBeenCalled()
    })

    it('connects with the token it is about to remember, padding and all', async () => {
      // A token is pasted, and a paste out of a terminal brings a newline with
      // it. The pairing was tried with the padded token and remembered as the
      // trimmed one — and the server, which trims a header but not the change
      // stream's query parameter, took the padded one everywhere except there.
      // The vault opened, listed and saved, and never received one change.
      await show()
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('radio', { name: 'Access token' }))
      })
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'http://mac.local:4899' } })
      })
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Access token'), { target: { value: '  the-token\n' } })
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
      })

      expect(vi.mocked(createRemoteVault)).toHaveBeenCalledWith({
        url: 'http://mac.local:4899',
        token: 'the-token',
      })
      const remembered = JSON.parse(localStorage.getItem('spacelink.remote') ?? '{}') as Record<string, unknown>
      expect(remembered.token).toBe('the-token')
    })

    it('starts on the token form for a device that was paired with a token', async () => {
      localStorage.setItem(
        'spacelink.remote',
        JSON.stringify({ url: 'http://mac.local:4899', token: 'the-token', name: 'Notes' }),
      )
      await show()
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      expect(screen.getByLabelText('Access token')).toBeTruthy()
      expect(screen.queryByLabelText('Password')).toBeNull()
    })

    it('signs out on the server, not only in this browser', async () => {
      // Forgetting the token here would leave the session alive on the server
      // for its full thirty days, which is the opposite of what someone
      // handing a laptop back is asking for.
      localStorage.setItem(
        'spacelink.remote',
        JSON.stringify({ url: 'http://mac.local:4899', token: 'session', name: 'Notebook', email: 'me@example.com' }),
      )
      await show()
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Sign out of me@example.com' }))
      })

      expect(vi.mocked(signOut)).toHaveBeenCalledWith('http://mac.local:4899', 'session')
      expect(localStorage.getItem('spacelink.remote')).toBeNull()
      // And the card stops offering a pairing this device no longer has.
      expect(card('remote').textContent).toContain('Connect to a server')
      expect(useAppStore.getState().toasts.map((toast) => toast.message)).toContain('Signed out of me@example.com.')
    })

    it('unpairs this device at once, even while the server has not answered', async () => {
      // The reader is handing a laptop back and the server is asleep, off the
      // network, or on a LAN this café is not on. A fetch to it does not fail
      // quickly; it hangs for as long as the connection takes to time out.
      // The local half of signing out — forgetting the pairing, saying so —
      // waited on the remote half, so for that whole time the click did
      // nothing visible and the device stayed paired.
      vi.mocked(signOut).mockImplementation(() => new Promise(() => {}))
      localStorage.setItem(
        'spacelink.remote',
        JSON.stringify({ url: 'http://mac.local:4899', token: 'session', name: 'Notebook', email: 'me@example.com' }),
      )
      await show()
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Sign out of me@example.com' }))
      })

      expect(vi.mocked(signOut), 'the server was not asked at all').toHaveBeenCalledWith('http://mac.local:4899', 'session')
      expect(localStorage.getItem('spacelink.remote'), 'still paired while the server hangs').toBeNull()
      expect(card('remote').textContent).toContain('Connect to a server')
      expect(useAppStore.getState().toasts.map((toast) => toast.message), 'nothing said while the server hangs').toContain(
        'Signed out of me@example.com.',
      )
    })

    it('forgets a token pairing, and tells the server without pretending to sign anybody out', async () => {
      // An access token has no session to end, and the server answers the same
      // whether there was one. But a session could be kept as a token, and
      // forgetting that one left it good for its thirty days.
      localStorage.setItem(
        'spacelink.remote',
        JSON.stringify({ url: 'http://mac.local:4899', token: 'the-token', name: 'Notes' }),
      )
      await show()
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Forget this server' }))
      })

      expect(vi.mocked(signOut)).toHaveBeenCalledWith('http://mac.local:4899', 'the-token')
      expect(localStorage.getItem('spacelink.remote')).toBeNull()
      expect(useAppStore.getState().toasts.map((toast) => toast.message)).toEqual(['This device is no longer paired.'])
    })

    it('offers nothing to disconnect on a device that never paired', async () => {
      await show()
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      expect(screen.queryByRole('button', { name: /^Sign out/ })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Forget this server' })).toBeNull()
    })

    it('says who a returning device was signed in as', async () => {
      localStorage.setItem(
        'spacelink.remote',
        JSON.stringify({ url: 'http://mac.local:4899', token: 'session', name: 'Notebook', email: 'me@example.com' }),
      )
      await show()
      expect(card('remote').textContent).toContain('me@example.com')
      await act(async () => {
        fireEvent.click(card('remote'))
      })
      expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('me@example.com')
      // The password is asked for again: it was never kept.
      expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
    })
  })
})
