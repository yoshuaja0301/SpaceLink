/**
 * What the vault picker asks of a sync server, and what it leaves behind there.
 *
 * The other picker tests stub the sync client. Here it is the real one, over a
 * stand-in for the server that answers `fetch`: which session is ended, in what
 * order a last save and a sign-out go out, and what a failed opening leaves are
 * things only the requests can show.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { emptyIndex } from '../core/graph/index'
import { createMemoryVault } from '../core/vault/memoryVault'
import { createRemoteVault } from '../core/vault/remoteVault'
import { sessionInUse } from '../core/vault/tabSessions'
import { loadVaultList, saveVaultList } from '../core/vaultLists'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import { SettingsModal } from './SettingsModal'
// Not by way of `useAsk`, which fetches it: after `anotherTab` that would be the one of the other tab.
import { ask, keepAsNotes } from './asking'
import { useAsk } from './useAsk'
import { VaultPicker } from './VaultPicker'

const HOST = 'http://mac.local:4899'
const PASSWORD = 'a long enough password'
const ANNA = 'anna@example.com'
const BEN = 'ben@example.com'

const PRISTINE = useAppStore.getState()

interface Asked {
  what: string
  /** Whose session it carried, or the password of a sign-in. */
  who: string
  status: number
  keepalive: boolean
}

/** The stand-in: two accounts with a vault each, and sessions that can be ended. */
let sessions: Map<string, string>
let vaults: Map<string, Map<string, string>>
/** The folders that are called something else by now. */
let renamed: Map<string, string>
let asked: Asked[]
/** Never the same token twice, as from a real server: this window remembers the ones it has used. */
let made = 0
/** Answers instead of the server, for a request it is given. */
let instead: ((what: string) => Response | Promise<Response> | undefined) | undefined

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

const hashOf = (text: string): string => `${text.length}`

async function serve(input: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input)
  const what = `${init.method ?? 'GET'} ${url.pathname}`
  const token = new Headers(init.headers).get('authorization')?.replace('Bearer ', '') ?? ''
  const entry: Asked = { what, who: sessions.get(token) ?? token, status: 0, keepalive: init.keepalive === true }
  asked.push(entry)
  const answer = (await instead?.(what)) ?? (await answerFor(what, url, token, init, entry))
  entry.status = answer.status
  return answer
}

async function answerFor(what: string, url: URL, token: string, init: RequestInit, entry: Asked): Promise<Response> {
  if (what === 'GET /api/health') return json({ service: 'spacelink' })
  if (what === 'POST /api/auth/login') {
    const { email, password } = JSON.parse(String(init.body)) as { email: string; password: string }
    entry.who = password
    if (!vaults.has(email) || password !== PASSWORD) {
      return json({ error: 'That email and password do not match an account.' }, 401)
    }
    const session = `session-${(made += 1)}-of-${email}`
    sessions.set(session, email)
    return json({ token: session, email, vault: email.split('@')[0] })
  }
  if (what === 'POST /api/auth/logout') {
    sessions.delete(token)
    return json({ ok: true })
  }
  const files = vaults.get(sessions.get(token) ?? '')
  if (!files) return json({ error: 'Unauthorized' }, 401)
  const email = sessions.get(token)!
  if (what === 'GET /api/vault') return json({ name: renamed.get(email) ?? email.split('@')[0], id: `folder of ${email}`, writable: true })
  if (what === 'GET /api/files') {
    return json({
      files: [...files].map(([path, text]) => ({ path, size: text.length, mtime: 1, hash: hashOf(text), isMarkdown: true })),
    })
  }
  if (what === 'GET /api/bundle') {
    return new Response(
      [...files].map(([path, text]) => `${JSON.stringify({ type: 'note', path, text, hash: hashOf(text), mtime: 1 })}\n`).join(''),
    )
  }
  if (what === 'DELETE /api/file') return json({ ok: files.delete(url.searchParams.get('path')!) })
  if (what === 'PUT /api/file') {
    const text = String(init.body)
    files.set(url.searchParams.get('path')!, text)
    return json({ hash: hashOf(text), mtime: 2 })
  }
  return json({ error: 'Not found' }, 404)
}

const requests = (what: string): Asked[] => asked.filter((entry) => entry.what === what)
const toasts = (): string[] => useAppStore.getState().toasts.map((toast) => toast.message)
/** Every toast from now on, also those that have gone by themselves since. */
function everyToast(): string[] {
  const seen = new Set<string>()
  const said: string[] = []
  useAppStore.subscribe(({ toasts: shown }) => {
    for (const { id, message } of shown) if (seen.size < seen.add(id).size) said.push(message)
  })
  return said
}
const paired = (): Record<string, string> | null =>
  JSON.parse(localStorage.getItem('spacelink.remote') ?? 'null') as Record<string, string> | null
const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement
const field = (label: string): HTMLInputElement => screen.getByLabelText(label) as HTMLInputElement

/** Wait for `check` to hold, letting React settle in between. */
async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 4000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`waited for: ${what}`)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
}

/** Open the picker with the connect form out, as from the status bar. */
async function show(): Promise<void> {
  cleanup()
  await act(async () => {
    render(<VaultPicker />)
  })
  await act(async () => {
    fireEvent.click(document.querySelector('.vault-picker-option[data-choice="remote"]')!)
  })
}

async function fill(values: Record<string, string>): Promise<void> {
  for (const [label, value] of Object.entries(values)) {
    await act(async () => {
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    })
  }
}

const settled = (): boolean => !button(/^(Connect|Signing in…|Connecting…)$/).disabled || screen.queryByRole('status')?.textContent === ''

/** Press a button of the form once it can be, and wait until the picker is no longer busy with it. */
async function press(name: string | RegExp): Promise<void> {
  await until(() => !button(name).disabled, `"${String(name)}" to be enabled`)
  await act(async () => {
    fireEvent.click(button(name))
  })
  await until(settled, `the picker to be done with "${String(name)}"`)
}

async function signIn(email: string, password = PASSWORD): Promise<void> {
  await show()
  await fill({ 'Server address': HOST, Email: email, Password: password })
  await press('Connect')
}

/** Sign out as from the status bar: the picker closes on a sign-in, and is opened again for this. */
async function signOutOf(email: string): Promise<void> {
  await show()
  await press(`Sign out of ${email}`)
}

/** A pairing another tab made, or this device had from before. */
function pairedAs(email: string, token: string, alive = true): void {
  if (alive) sessions.set(token, email)
  localStorage.setItem('spacelink.remote', JSON.stringify({ url: HOST, token, name: email.split('@')[0], email }))
}

/** Keep the changes back, as a slow line does, until `letThrough` is called. */
function slowChanges(): { letThrough: () => void } {
  let letThrough = (): void => {}
  const through = new Promise<void>((resolve) => {
    letThrough = resolve
  })
  instead = (what) => (/^(PUT|DELETE) /.test(what) ? through.then(() => undefined as never) : undefined)
  return { letThrough }
}

const photo = (): File => new File(['pixels'], 'photo.png', { type: 'image/png' })
const PHOTO = 'attachments/photo.png'

/** Longer than a replaced session is kept for the other tabs' sake. */
const settle = (): Promise<void> => act(() => new Promise<void>((resolve) => setTimeout(resolve, 1000)))

/** Choose a file with `count` notes in the settings, to import them. They are read by the time this is done. */
async function importNotes(count: number): Promise<void> {
  const notes = Object.fromEntries(Array.from({ length: count }, (_, i) => [`In/${i + 1}.md`, `# ${i + 1}\n`]))
  const file = new File([JSON.stringify({ notes })], 'vault.json')
  const { text } = file
  let read = Promise.resolve('')
  file.text = () => (read = text.call(file))
  render(<SettingsModal open onClose={() => undefined} />)
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Import notes from JSON'), { target: { files: [file] } })
    await read
  })
}
const imported = (email: string): string[] => [...vaults.get(email)!.keys()].filter((path) => path.startsWith('In/'))

/** Another tab of this browser: the same code once more, over the same storage. */
async function anotherTab(): Promise<typeof import('../core/vault/remoteVault')> {
  vi.resetModules()
  return import('../core/vault/remoteVault')
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  sessions = new Map()
  vaults = new Map([
    [ANNA, new Map([['Home.md', '# Home of Anna\n']])],
    [BEN, new Map([['Home.md', '# Home of Ben\n']])],
  ])
  renamed = new Map()
  asked = []
  instead = undefined
  vi.stubGlobal('fetch', vi.fn(serve))
  useAppStore.setState(
    {
      ...PRISTINE,
      notes: new Map(),
      attachments: [],
      index: emptyIndex(),
      adapter: null,
      dirty: new Set(),
      saving: new Set(),
      settings: { ...DEFAULT_SETTINGS },
      toasts: [],
      dialog: null,
      panes: [{ id: 'pane-a', tabs: [], activeTabId: null }],
      activePaneId: 'pane-a',
    },
    true,
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('a vault that does not open after the sign-in', () => {
  /** The connection drops while the notes are on their way, the first time. */
  function cutOnce(): void {
    let cut = false
    instead = (what) => {
      if (what !== 'GET /api/bundle' || cut) return undefined
      cut = true
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError('network error'))
          },
        }),
      )
    }
  }

  it('keeps the password for "Try again", which then opens it', async () => {
    cutOnce()
    await signIn(ANNA)
    expect(screen.getByRole('alert').textContent).toContain(`Could not reach ${HOST}`)
    expect(field('Password').value).toBe(PASSWORD)

    await press('Try again')
    expect(requests('POST /api/auth/login').map((entry) => entry.who)).toEqual([PASSWORD, PASSWORD])
    expect(useAppStore.getState().vaultName).toBe('anna')
    expect(paired()).toMatchObject({ email: ANNA })
    expect(field('Password').value).toBe('')
  })

  it('leaves no session behind, and the pairing there was', async () => {
    pairedAs(BEN, 'bens')
    cutOnce()
    await signIn(ANNA)
    expect([...sessions.values()], 'the failed attempt is still signed in').toEqual([BEN])
    expect(paired()).toMatchObject({ email: BEN, token: 'bens' })
  })

  it('does not offer "Try again" without the password', async () => {
    cutOnce()
    await signIn(ANNA)
    await fill({ Password: '' })
    expect(button('Try again').disabled).toBe(true)
    fireEvent.click(button('Try again'))
    expect(requests('POST /api/auth/login')).toHaveLength(1)
  })

  it('says why in the words of the server', async () => {
    const gone = 'The folder this vault lives in is not there. Its drive may not be mounted.'
    instead = (what) => (what === 'GET /api/files' ? json({ error: gone }, 503) : undefined)
    await signIn(ANNA)
    expect(screen.getByRole('alert').textContent).toContain(gone)
  })
})

describe('connecting again as the same account', () => {
  it('goes on with the session this device has, without the password', async () => {
    pairedAs(ANNA, 'annas')
    await show()
    expect(field('Password').value).toBe('')
    await press('Connect')

    expect(useAppStore.getState().vaultName).toBe('anna')
    expect(requests('POST /api/auth/login')).toHaveLength(0)
    expect([...sessions.keys()]).toEqual(['annas'])
    expect(paired()).toMatchObject({ email: ANNA, token: 'annas' })
  })

  it('calls the vault what the server calls it now', async () => {
    pairedAs(ANNA, 'annas')
    renamed.set(ANNA, 'anna-work')
    await show()
    await press('Connect')
    expect(useAppStore.getState().vaultName).toBe('anna-work')
    expect(paired()).toMatchObject({ token: 'annas', name: 'anna-work' })
  })

  it('asks for the password once that session is refused', async () => {
    pairedAs(ANNA, 'annas', false)
    await show()
    await press('Connect')
    expect(screen.getByRole('alert').textContent).toContain('Sign in again')
    expect(button('Connect').disabled).toBe(true)
    expect(button('Try again').disabled).toBe(true)

    await fill({ Password: PASSWORD })
    await press('Connect')
    expect(useAppStore.getState().vaultName).toBe('anna')
    expect(paired()?.token).not.toBe('annas')
  })

  it('asks for the password for any other account or server', async () => {
    pairedAs(ANNA, 'annas')
    await show()
    await fill({ Email: BEN })
    expect(button('Connect').disabled).toBe(true)
    // The same account, though typed otherwise.
    await fill({ Email: ` ${ANNA.toUpperCase()}`, 'Server address': 'mac.local:4899/' })
    expect(button('Connect').disabled).toBe(false)
    await fill({ 'Server address': 'http://other.local:4899' })
    expect(button('Connect').disabled).toBe(true)
  })

  it('does not put the session in the access token field', async () => {
    // Connecting with it there made a pairing without an account, which could
    // then only be forgotten: the session went on for its thirty days.
    pairedAs(ANNA, 'annas')
    await show()
    fireEvent.click(screen.getByRole('radio', { name: 'Access token' }))
    expect(field('Access token').value).toBe('')
    expect(button('Connect').disabled).toBe(true)
  })
})

describe('signing in as somebody else', () => {
  it('ends the session it replaces, once the new vault is open', async () => {
    await signIn(ANNA)
    await signIn(BEN)
    expect(useAppStore.getState().vaultName).toBe('ben')
    await until(() => sessions.size === 1, 'the replaced session to end')
    expect([...sessions.values()]).toEqual([BEN])
  })

  it('leaves the session to another tab that is using it, or is only opening it', async () => {
    await signIn(ANNA)
    const { createRemoteVault, letGo } = await anotherTab()
    // The first thing a tab asks, and it has no answer for as long as this lasts.
    let answer = (): void => {}
    const answered = new Promise<void>((resolve) => {
      answer = resolve
    })
    let hellos = 0
    instead = (what) => (what === 'GET /api/health' && (hellos += 1) === 1 ? answered.then(() => undefined as never) : undefined)
    const opening = createRemoteVault({ url: HOST, token: paired()!.token!, email: ANNA })

    await signIn(BEN)
    await settle()
    expect([...sessions.values()].sort(), 'a tab still opening its notes was signed out').toEqual([ANNA, BEN])

    // It has them open now, does nothing with them, and leaves them again.
    answer()
    const annas = await opening
    await signIn(ANNA)
    await signIn(BEN)
    await settle()
    expect([...sessions.values()].filter((who) => who === ANNA), 'only what this window used last is ended').toHaveLength(1)
    letGo(annas)
  })

  it('does not take a tab that could not open its vault for one that uses it', async () => {
    await signIn(ANNA)
    const { createRemoteVault } = await anotherTab()
    instead = (what) => (what === 'GET /api/vault' ? json({ error: 'The drive is not mounted.' }, 503) : undefined)
    await expect(createRemoteVault({ url: HOST, token: paired()!.token!, email: ANNA })).rejects.toThrow('not mounted')
    // Or the server went away between saying hello and saying whose vault it is.
    instead = (what) => (what === 'GET /api/vault' ? Promise.reject(new TypeError('Failed to fetch')) : undefined)
    await expect(createRemoteVault({ url: HOST, token: paired()!.token!, email: ANNA })).rejects.toThrow('Failed to fetch')
    instead = undefined
    await signIn(BEN)
    await until(() => sessions.size === 1, 'the replaced session to end')
  })

  it('does not count a session as used whose vault did not load', async () => {
    pairedAs(ANNA, 'never-opened')
    instead = (what) => (what === 'GET /api/bundle' || what === 'GET /api/files' ? json({ error: 'No.' }, 503) : undefined)
    await show()
    await press('Connect')
    expect(useAppStore.getState().adapter).toBeNull()
    await until(() => !sessionInUse('never-opened'), 'the session to be let go')
  })

  it('leaves a session alone that this window was not using', async () => {
    pairedAs(ANNA, 'annas')
    await signIn(BEN)
    await settle()
    expect([...sessions.values()].sort()).toEqual([ANNA, BEN])
  })

  it('lets a picture and a delete that are on their way arrive before the session ends', async () => {
    vaults.get(ANNA)!.set('Old.md', '# Old\n')
    await signIn(ANNA)
    const { letThrough } = slowChanges()
    const attached = useAppStore.getState().attachFile(photo())
    const deleted = useAppStore.getState().deleteNote('Old.md')
    const annas = paired()!.token!
    await signIn(BEN)
    await settle()
    expect([...sessions.values()].sort(), 'the session was ended under them').toEqual([ANNA, BEN])
    // Nor may another tab end it, that leaves the same vault meanwhile.
    await anotherTab()
    const other = await import('../core/vault/tabSessions')
    expect(other.sessionInUse(annas), 'nothing says that it is still needed').toBe(true)

    letThrough()
    await act(async () => {
      await Promise.all([attached, deleted])
    })
    expect([...vaults.get(ANNA)!.keys()].sort()).toEqual(['Home.md', PHOTO])
    expect([...vaults.get(BEN)!.keys()]).toEqual(['Home.md'])
    await until(() => sessions.size === 1, 'the replaced session to end')
    expect([...sessions.values()]).toEqual([BEN])
    expect(other.sessionInUse(annas)).toBe(false)
  })

  it('waits for them as well when the vault was opened anew with the same session', async () => {
    await signIn(ANNA)
    const { letThrough } = slowChanges()
    const attached = useAppStore.getState().attachFile(photo())
    await show()
    await press('Connect')
    await signIn(BEN)
    await settle()
    expect([...sessions.values()].sort()).toEqual([ANNA, BEN])
    letThrough()
    await act(async () => {
      await attached
    })
    expect([...vaults.get(ANNA)!.keys()]).toContain(PHOTO)
    // Its session ends a moment later, and not in the middle of the next test.
    await settle()
  })

  describe('with a save on its way', () => {
    // Only the clock of the page: what the server is asked keeps its own time.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })
    const pass = (ms: number): Promise<unknown> => act(() => vi.advanceTimersByTimeAsync(ms))
    const typed = '# Home of Anna\n\nThe last line.\n'

    /** Anna's vault is open with `typed` on its way, each of her changes takes `ms`, and Ben signs in. */
    async function benAfterAnna(ms: number): Promise<void> {
      pairedAs(ANNA, 'annas')
      await show()
      fireEvent.click(button('Connect'))
      await pass(100)
      instead = (what) =>
        what === 'PUT /api/file'
          ? new Promise<void>((resolve) => setTimeout(resolve, ms)).then(() => undefined as never)
          : undefined
      act(() => useAppStore.getState().setNoteContent('Home.md', typed))
      void useAppStore.getState().saveNote('Home.md')
      await show()
      await fill({ 'Server address': HOST, Email: BEN, Password: PASSWORD })
      fireEvent.click(button('Connect'))
      // As long as opening a vault waits for the one before it.
      await pass(6_100)
      expect(useAppStore.getState().vaultName).toBe('ben')
    }

    it('does not call it lost when it arrives', async () => {
      const said = everyToast()
      await benAfterAnna(9_000)
      await pass(10_000)
      expect(vaults.get(ANNA)!.get('Home.md')).toBe(typed)
      expect(said).toEqual([])
      expect(useAppStore.getState().dialog).toBeNull()
    })

    it('says so after five seconds when it does not', async () => {
      const said = everyToast()
      await benAfterAnna(20_000)
      expect(said).toEqual([])
      await pass(5_000)
      expect(said).toEqual(['Unsaved changes in Home.md could not be saved before loading the vault'])
      expect(useAppStore.getState().dialog).toMatchObject({ title: 'Unsaved changes', confirmLabel: 'Download' })
      act(() => useAppStore.getState().resolveDialog(true))
      await pass(20_000)
    })

    it('counts the note of an import it was, and makes no more of them', async () => {
      const said = everyToast()
      pairedAs(ANNA, 'annas')
      await show()
      fireEvent.click(button('Connect'))
      await pass(100)
      await show()
      await fill({ 'Server address': HOST, Email: BEN, Password: PASSWORD })
      // Ben's notes take a while to read, and each of Anna's a while to save.
      instead = (what) =>
        what === 'GET /api/bundle' || what === 'PUT /api/file'
          ? new Promise<void>((resolve) => setTimeout(resolve, what === 'PUT /api/file' ? 700 : 3000)).then(() => undefined as never)
          : undefined
      await importNotes(30)
      fireEvent.click(button('Connect'))
      await pass(12_000)
      expect(useAppStore.getState().vaultName).toBe('ben')
      const saved = imported(ANNA).length
      expect(saved).toBeGreaterThan(2)
      expect(imported(BEN)).toEqual([])
      expect(said).toEqual([
        `Another vault was opened, so the import into "anna" stopped: ${saved} of 30 notes imported.`,
      ])
      expect(useAppStore.getState().dialog).toBeNull()
    })
  })

  it('leaves the session alone when they take longer than a minute', async () => {
    await signIn(ANNA)
    const { letThrough } = slowChanges()
    const attached = useAppStore.getState().attachFile(photo())
    // Only the clock of the page: what the server is asked keeps its own time.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await show()
      await fill({ 'Server address': HOST, Email: BEN, Password: PASSWORD })
      await act(async () => {
        fireEvent.click(button('Connect'))
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect(useAppStore.getState().vaultName).toBe('ben')
      await act(() => vi.advanceTimersByTimeAsync(61_000))
      letThrough()
      await act(async () => {
        await attached
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect([...sessions.values()].sort()).toEqual([ANNA, BEN])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('signing out', () => {
  const typed = '# Home of Anna\n\nThe last line.\n'
  const type = (): void => act(() => useAppStore.getState().setNoteContent('Home.md', typed))

  it('saves what is unsaved first, with the session that is about to end', async () => {
    await signIn(ANNA)
    type()
    await signOutOf(ANNA)

    expect(vaults.get(ANNA)!.get('Home.md')).toBe(typed)
    const changes = asked.filter(({ what }) => what === 'PUT /api/file' || what === 'POST /api/auth/logout')
    expect(changes.map(({ what, status }) => `${what} ${status}`)).toEqual([
      'PUT /api/file 200',
      'POST /api/auth/logout 200',
    ])
    // It is often the last thing done before the page is closed.
    expect(changes[1]!.keepalive).toBe(true)
    expect(sessions.size).toBe(0)
    expect(paired()).toBeNull()
    expect(toasts()).toEqual([`Signed out of ${ANNA}.`])
    expect(useAppStore.getState().dialog).toBeNull()
  })

  it('waits for a picture on its way, and saves the link to it', async () => {
    await signIn(ANNA)
    const { letThrough } = slowChanges()
    // As the editor does it: the link is typed once the picture has arrived,
    // and that word is passed on a few times before it gets there.
    const pasted = (async () => {
      const attached = await useAppStore.getState().attachFile(photo())
      for (let hop = 0; hop < 20; hop += 1) await null
      useAppStore.getState().setNoteContent('Home.md', `# Home of Anna\n\n${attached!.embed}\n`)
    })()
    await show()
    await act(async () => {
      fireEvent.click(button(`Sign out of ${ANNA}`))
    })
    expect(screen.getByRole('status').textContent).toContain('Saving your last changes')
    expect(sessions.size).toBe(1)
    letThrough()
    await act(() => pasted)
    await until(settled, 'the sign-out')

    expect([...vaults.get(ANNA)!.keys()]).toContain(PHOTO)
    expect(vaults.get(ANNA)!.get('Home.md')).toContain('photo.png')
    expect(sessions.size).toBe(0)
    expect(toasts()).toEqual([`Signed out of ${ANNA}.`])
    expect(useAppStore.getState().dialog).toBeNull()
  })

  it('says why a picture, a delete and a rename did not get through after it', async () => {
    await signIn(ANNA)
    await signOutOf(ANNA)
    await act(async () => {
      await useAppStore.getState().attachFile(photo())
      await useAppStore.getState().deleteNote('Home.md')
      await useAppStore.getState().renameNote('Home.md', 'House.md')
    })
    const said = toasts().join('\n')
    expect(said).not.toMatch(/no longer valid/)
    expect(said).toContain(`Could not write ${PHOTO}: this device is signed out of the vault. Sign in again to save it.`)
    expect(said).toContain('Could not delete Home.md: this device is signed out of the vault. Sign in again to delete it.')
    expect(said).toContain('Could not rename: this device is signed out of the vault. Sign in again to rename it.')
  })

  it('does not try the attachments of an import after it, one by one', async () => {
    await signIn(ANNA)
    await signOutOf(ANNA)
    const before = toasts()
    const pictures = [1, 2, 3].map((n): [string, Blob] => [`files/${n}.png`, new Blob(['pixels'])])
    await act(async () => expect(await useAppStore.getState().restoreAttachments(pictures)).toBe(0))
    expect(requests('PUT /api/file')).toEqual([])
    expect(toasts()).toEqual(before)
  })

  it('says what could not be saved, and offers it as a file', async () => {
    await signIn(ANNA)
    instead = (what) => (what === 'PUT /api/file' ? json({ error: 'The disk is full.' }, 507) : undefined)
    type()
    await signOutOf(ANNA)

    expect(sessions.size, 'the session was kept').toBe(0)
    expect(toasts()).toContain('Unsaved changes in Home.md could not be saved before signing out')
    expect(useAppStore.getState().dialog).toMatchObject({ title: 'Unsaved changes', confirmLabel: 'Download' })
    act(() => useAppStore.getState().resolveDialog(false))
  })

  it('does not call the sign-in it ended itself no longer valid', async () => {
    await signIn(ANNA)
    await signOutOf(ANNA)
    type()
    await act(() => useAppStore.getState().saveNote('Home.md'))
    expect(toasts().join(' ')).not.toMatch(/no longer valid/)
    expect(toasts().join(' ')).toMatch(/Could not save Home\.md: this device is signed out/)
  })

  it('gives up what it was still reading, without a word and without having it refused', async () => {
    await signIn(ANNA)
    const send = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      if (init?.method === undefined) {
        await new Promise((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('given up', 'AbortError')))
          setTimeout(resolve, 200)
        })
      }
      return send(input, init)
    }
    try {
      const said = everyToast()
      // A note saved on another PC, and one made there, as the change feed tells of them.
      const { applyVaultChange } = useAppStore.getState()
      const reading = Promise.all([
        applyVaultChange({ type: 'upsert', path: 'Home.md' }),
        applyVaultChange({ type: 'upsert', path: 'New.md' }),
      ])
      await signOutOf(ANNA)
      await act(async () => {
        await reading
        await new Promise((resolve) => setTimeout(resolve, 300))
      })
      expect(asked.filter(({ status }) => status === 401)).toEqual([])
      expect(said).toEqual([`Signed out of ${ANNA}.`])
      // The notes stay on the screen as they were.
      expect(useAppStore.getState().notes.get('Home.md')?.content).toBe('# Home of Anna\n')
      expect(useAppStore.getState().loadingProgress).toBeNull()
    } finally {
      globalThis.fetch = send
    }
  })

  it('ends the session of the vault this window shows, not of the one signed in last', async () => {
    await signIn(ANNA)
    // Another tab of this browser signs in as Ben.
    pairedAs(BEN, 'bens')
    await signOutOf(ANNA)

    expect([...sessions.values()]).toEqual([BEN])
    expect(paired(), 'the other tab lost its pairing').toMatchObject({ token: 'bens' })
    expect(toasts()).toEqual([`Signed out of ${ANNA}.`])
    // What is left to press is for Ben, and says so.
    expect(screen.getAllByRole('button', { name: /^Sign out/ }).map((node) => node.textContent)).toEqual([
      `Sign out of ${BEN}`,
    ])
  })

  it('does not say somebody is signed out who has a second session here', async () => {
    await signIn(ANNA)
    // Another tab signed in as Anna too, by another address of the server.
    sessions.set('annas-second', ANNA)
    localStorage.setItem(
      'spacelink.remote',
      JSON.stringify({ url: 'http://100.64.0.1:4899', token: 'annas-second', name: 'anna', email: ANNA }),
    )
    await signOutOf(ANNA)
    expect([...sessions.keys()]).toEqual(['annas-second'])
    expect(toasts()).toEqual([
      `Signed out here, but this browser is still signed in as ${ANNA} at http://100.64.0.1:4899.`,
    ])

    await press(`Sign out of ${ANNA}`)
    expect(sessions.size).toBe(0)
    expect(paired()).toBeNull()
    expect(toasts()[1]).toBe(`Signed out of ${ANNA}.`)
    expect(screen.queryByRole('button', { name: /^Sign out/ })).toBeNull()
  })

  it('follows a pairing another tab makes while the picker is open', async () => {
    pairedAs(ANNA, 'annas')
    await show()
    expect(button(`Sign out of ${ANNA}`)).toBeTruthy()
    pairedAs(BEN, 'bens')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'spacelink.remote' }))
    })
    expect(button(`Sign out of ${BEN}`)).toBeTruthy()
  })

  describe('with somebody else signed in in another tab', () => {
    beforeEach(async () => {
      await signIn(ANNA)
      pairedAs(BEN, 'bens')
      await show()
    })
    /** Everything that has no more to wait for than the server. */
    const answered = (): Promise<void> => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))

    it('ends one session for a double click', async () => {
      await act(async () => {
        fireEvent.click(button(`Sign out of ${ANNA}`), { detail: 1 })
      })
      await answered()
      // Where the first button was there is another one now.
      const second = button(`Sign out of ${BEN}`)
      fireEvent.click(second, { detail: 2 })
      await answered()
      expect(requests('POST /api/auth/logout').map(({ who }) => who)).toEqual([ANNA])

      // Nor when the system takes clicks further apart for one double click.
      await until(() => !second.disabled, 'the button to be enabled')
      fireEvent.click(second, { detail: 2 })
      await answered()
      expect(requests('POST /api/auth/logout')).toHaveLength(1)

      await press(`Sign out of ${BEN}`)
      expect(requests('POST /api/auth/logout').map(({ who }) => who)).toEqual([ANNA, BEN])
    })

    it('ends one session for Enter pressed again or held down', async () => {
      const first = button(`Sign out of ${ANNA}`)
      first.focus()
      // Enter presses what has the focus, if that can be pressed.
      const enter = (): Promise<void> =>
        act(async () => {
          const { activeElement } = document
          if (activeElement instanceof HTMLButtonElement) fireEvent.click(activeElement, { detail: 0 })
          await new Promise((resolve) => setTimeout(resolve, 100))
        })
      // Longer than the next button is out of use.
      for (let press = 0; press < 15; press += 1) {
        await enter()
        expect(screen.getByRole('dialog').contains(document.activeElement), 'the focus left the picker').toBe(true)
      }
      expect(requests('POST /api/auth/logout').map(({ who }) => who)).toEqual([ANNA])
      expect(button(`Sign out of ${BEN}`), 'the button of one account became that of another').not.toBe(first)
      expect(button(`Sign out of ${BEN}`).disabled).toBe(false)
    })

    it('does not take a second press, however soon it comes', async () => {
      await act(async () => {
        fireEvent.click(button(`Sign out of ${ANNA}`))
      })
      await answered()
      expect(button(`Sign out of ${BEN}`).disabled).toBe(true)
      expect(button('Cancel').disabled, 'only that button waits').toBe(false)
    })
  })

  describe('while changes are on their way', () => {
    // Only the clock of the page: what the server is asked keeps its own time.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })
    const pass = (ms: number): Promise<unknown> => act(() => vi.advanceTimersByTimeAsync(ms))
    const logouts = (): number => requests('POST /api/auth/logout').length

    /** Anna has her notes open, over a line on which each change takes `ms` to be answered. */
    async function annaOver(ms: number): Promise<void> {
      pairedAs(ANNA, 'annas')
      await show()
      fireEvent.click(button('Connect'))
      await pass(100)
      expect(useAppStore.getState().vaultName).toBe('anna')
      instead = (what) =>
        /^(PUT|DELETE) /.test(what)
          ? new Promise<void>((resolve) => setTimeout(resolve, ms)).then(() => undefined as never)
          : undefined
      await show()
    }
    const pressSignOut = (): void => void fireEvent.click(button(`Sign out of ${ANNA}`))
    const pictures = (count: number): [string, Blob][] =>
      Array.from({ length: count }, (_, i) => [`files/${i}.png`, new Blob(['pixels'])])

    it('waits for each of them that follow one another', async () => {
      await annaOver(3000)
      const restored = useAppStore.getState().restoreAttachments(pictures(5))
      pressSignOut()
      await pass(14_000)
      expect(logouts(), 'signed out with changes on their way').toBe(0)
      expect(screen.getByRole('status').textContent).toBe('Saving your last changes before signing out…')
      await pass(2_000)
      expect(await restored).toBe(5)
      expect(logouts()).toBe(1)
      expect(toasts()).toEqual([`Signed out of ${ANNA}.`])
    })

    it('waits for a save that waits for the one before it', async () => {
      await annaOver(3000)
      type()
      void useAppStore.getState().saveNote('Home.md')
      await pass(100)
      act(() => useAppStore.getState().setNoteContent('Home.md', `${typed}And one more.\n`))
      pressSignOut()
      await pass(5_800)
      expect(logouts()).toBe(0)
      await pass(400)
      expect(logouts()).toBe(1)
      expect(vaults.get(ANNA)!.get('Home.md')).toContain('And one more.')
      expect(toasts()).toEqual([`Signed out of ${ANNA}.`])
    })

    it('sends a save that is on its way once', async () => {
      await annaOver(4000)
      type()
      void useAppStore.getState().saveNote('Home.md')
      await pass(1_000)
      pressSignOut()
      await pass(2_800)
      expect(logouts()).toBe(0)
      await pass(400)
      expect(logouts(), 'waited for the same save once more').toBe(1)
      expect(requests('PUT /api/file').map(({ status }) => status)).toEqual([200])
      expect(vaults.get(ANNA)!.get('Home.md')).toBe(typed)
    })

    it('saves once more when the save that was on its way does not get through', async () => {
      await annaOver(2000)
      const slow = instead!
      let first = true
      instead = (what) => {
        if (what !== 'PUT /api/file' || !first) return slow(what)
        first = false
        return new Promise((resolve) => setTimeout(() => resolve(json({ error: 'Busy.' }, 503)), 2000))
      }
      type()
      void useAppStore.getState().saveNote('Home.md')
      await pass(1_000)
      pressSignOut()
      await pass(6_000)
      expect(logouts()).toBe(1)
      expect(vaults.get(ANNA)!.get('Home.md')).toBe(typed)
    })

    it('waits for an import of notes, each of which asks first whether its name is free', async () => {
      await annaOver(3000)
      const said = everyToast()
      const changes = instead!
      instead = (what) =>
        what === 'GET /api/files'
          ? new Promise<void>((resolve) => setTimeout(resolve, 3000)).then(() => undefined as never)
          : changes(what)
      // Taken by a note this window has not heard of, so that two names are asked about.
      vaults.get(ANNA)!.set('In/2.md', '# Of another device\n')
      await importNotes(3)
      await pass(1_000)
      pressSignOut()
      await pass(19_000)
      expect(logouts(), 'signed out in the middle of the import').toBe(0)
      await pass(1_500)
      expect(logouts()).toBe(1)
      expect(imported(ANNA)).toEqual(['In/2.md', 'In/1.md', 'In/2 1.md', 'In/3.md'])
      expect(asked.filter(({ status }) => status === 401)).toEqual([])
      expect(said.sort()).toEqual(['Imported 3 notes', `Signed out of ${ANNA}.`])
      expect(useAppStore.getState().dialog).toBeNull()
    })

    it('stops an import that takes longer than that, and says once how many notes were saved', async () => {
      const said = everyToast()
      await annaOver(4000)
      await importNotes(30)
      pressSignOut()
      await pass(59_000)
      expect(logouts()).toBe(0)
      await pass(10_000)
      expect(logouts()).toBe(1)
      const saved = imported(ANNA).length
      expect(saved).toBeGreaterThan(10)
      expect(said.filter((text) => /import/i.test(text))).toEqual([
        `This device was signed out, so the import into "anna" stopped: ${saved} of 30 notes imported.`,
      ])
      // The one that was on its way at the time is named, and no other was tried.
      expect(requests('PUT /api/file').filter(({ status }) => status !== 200).length).toBeLessThanOrEqual(1)
      expect(said.filter((text) => text.startsWith('Could not save')).length).toBeLessThanOrEqual(1)
      act(() => useAppStore.getState().resolveDialog(false))
    })

    it('gives up after five seconds on one that is not answered', async () => {
      await annaOver(3000)
      const restored = useAppStore.getState().restoreAttachments(pictures(2))
      pressSignOut()
      await pass(100)
      // The first is answered after three seconds, the second not at all.
      let answer = (): void => {}
      instead = (what) =>
        what === 'PUT /api/file' ? new Promise((resolve) => (answer = () => resolve(json({ mtime: 2 })))) : undefined
      await pass(7_700)
      expect(logouts()).toBe(0)
      await pass(400)
      expect(logouts()).toBe(1)
      instead = undefined
      answer()
      await act(() => restored)
    })

    it('does not wait longer than a minute for a chain that goes on', async () => {
      await annaOver(1000)
      const restored = useAppStore.getState().restoreAttachments(pictures(100))
      pressSignOut()
      await pass(59_000)
      expect(logouts(), 'given up on although the server answers').toBe(0)
      await pass(1_100)
      expect(logouts()).toBe(1)
      instead = undefined
      await pass(1_000)
      await act(() => restored)
    })
  })

  it('forgets what was searched for in that vault, and keeps the stars', async () => {
    await signIn(ANNA)
    const searches = (): string =>
      Object.keys(localStorage)
        .filter((key) => key.includes('recentSearches'))
        .map((key) => localStorage.getItem(key))
        .join()
    act(() => useAppStore.getState().toggleStar('Home.md'))
    saveVaultList('recentSearches', useAppStore.getState().listsOf, ['lawyer'])
    expect(searches()).toContain('lawyer')
    await signOutOf(ANNA)
    expect(searches()).not.toContain('lawyer')
    expect(loadVaultList('starred', useAppStore.getState().listsOf)).toEqual(['Home.md'])

    // The same when that vault is not the one open.
    await signIn(BEN)
    saveVaultList('recentSearches', useAppStore.getState().listsOf, ['doctor'])
    await act(async () => {
      await useAppStore.getState().openVault(createMemoryVault({ 'A.md': '# A\n' }))
    })
    await signOutOf(BEN)
    expect(searches()).not.toContain('doctor')
  })

  it('forgets what was asked in that vault, stops what is being asked, and keeps nothing of it afterwards', async () => {
    const onDevice = (): string => Object.entries({ ...localStorage }).filter(([key]) => key.startsWith('spacelink.asked@')).join()
    const question = 'What does it say about Anna?'
    await signIn(ANNA)
    await act(() => ask(question))
    expect(onDevice()).toContain(question)
    expect(useAsk.getState().kept).toHaveLength(1)
    await signOutOf(ANNA)
    expect(onDevice()).toBe('')
    expect(useAsk.getState()).toMatchObject({ open: null, conversation: null, kept: [], cited: [] })
    // Her notes are on the screen until another vault is opened, and nobody is stopped from asking them.
    await act(() => ask(question))
    expect(useAsk.getState().open).toMatchObject({ question, step: 'found' })
    expect(onDevice(), 'kept for somebody who has signed out').toBe('')

    // Signed in again, over the same notes on the screen, it is kept again.
    await signIn(ANNA)
    await act(() => ask(question))
    expect(onDevice(), 'not kept for somebody who came straight back').toContain(question)
    await signOutOf(ANNA)
    expect(onDevice()).toBe('')

    // The same when that vault is not the one open. Ben, whose place Anna took, has not signed out.
    await signIn(BEN)
    expect(useAsk.getState()).toMatchObject({ open: null, kept: [] })
    await act(() => ask(question))
    await signIn(ANNA)
    await act(() => ask(question))
    expect(onDevice(), 'not kept for somebody who has signed in again').toContain(`|${ANNA}`)
    await act(async () => {
      await useAppStore.getState().openVault(createMemoryVault({ 'Home.md': '# Home of nobody\n' }))
    })
    await act(() => ask('Whose home is it?'))
    await signOutOf(ANNA)
    expect(useAsk.getState().open, 'what is asked in another vault was taken away').toMatchObject({ question: 'Whose home is it?' })
    expect(onDevice()).not.toContain(`|${ANNA}`)
    expect(onDevice()).toContain(`|${BEN}`)
  })

  it('forgets it with the server too, where somebody came with a key, and shows it to no other key', async () => {
    const onDevice = (): string => Object.entries({ ...localStorage }).filter(([key]) => /^spacelink\.ask/.test(key)).join()
    const cameWith = async (token: string): Promise<void> => {
      sessions.set(token, ANNA)
      localStorage.setItem('spacelink.remote', JSON.stringify({ url: HOST, token, name: 'anna' }))
      await act(async () => useAppStore.getState().openVault(await createRemoteVault({ url: HOST, token })))
    }
    await cameWith('key-of-the-owner')
    await act(() => ask('What does Budi earn?'))
    await act(async () => keepAsNotes('Answers'))
    expect(onDevice()).toContain('Budi')
    expect(onDevice(), 'a key does not stand in the browser a second time').not.toContain('key-of-the-owner')

    // Somebody else, though nobody has pressed anything.
    await cameWith('key-of-rina')
    expect(useAsk.getState()).toMatchObject({ kept: [], notesIn: null })
    await cameWith('key-of-the-owner')
    expect(useAsk.getState()).toMatchObject({ kept: [{ answers: [{ question: 'What does Budi earn?' }] }], notesIn: 'Answers' })

    await show()
    await press('Forget this server')
    expect(onDevice()).not.toContain('Budi')
    expect(useAsk.getState()).toMatchObject({ open: null, conversation: null, kept: [] })
    await act(() => ask('Budi once more?'))
    expect(onDevice(), 'kept for somebody who has gone').not.toContain('Budi')
    await cameWith('key-of-the-owner')
    expect(useAsk.getState().kept).toEqual([])
    await act(() => ask('And now?'))
    expect(onDevice(), 'not kept for somebody who came back').toContain('And now?')
  })
})
