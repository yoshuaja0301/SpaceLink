/** What comes from outside the app: what is followed at once, what is asked first, and that no text is lost on the way. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ADDRESS_EVENT, takeStartAddress } from '../../core/startAddress'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../../state/store'
import type { Access, VaultAdapter } from '../../types'
import { DialogHost } from '../DialogHost'
import { SAFE_EVENT } from '../ask'
import { Overlays } from '../Overlays'
import { linkTo, outside } from '../packs/outside'
import { addText, dailyPath, leave, next, shown } from './act'
import { add, asked, drop, readAgain } from './queue'

/** Who has opened which vault, for those on a server. */
const people = vi.hoisted(() => new Map<unknown, { email?: string; token: string; id?: string }>())
vi.mock('../../core/vault/remoteVault', async (original) => ({
  ...(await original<typeof import('../../core/vault/remoteVault')>()),
  connectionOf: (adapter: VaultAdapter | null) => {
    const who = people.get(adapter)
    return who === undefined ? null : { url: 'https://notes.test', token: who.token, ...(who.email && { email: who.email }) }
  },
  serverSays: (adapter: VaultAdapter | null) => {
    const id = people.get(adapter)?.id
    return { features: [], ...(id && { you: { kind: 'person', id, name: id } }) }
  },
}))

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const KEY = 'spacelink.from-outside'
const Background = outside.background!

takeStartAddress()

/** A vault of the reader's own, and the app around the dialog. */
async function open(files: Record<string, string>, patch: Partial<VaultAdapter> = {}): Promise<VaultAdapter> {
  const vault = Object.defineProperties(createMemoryVault(files, { name: 'Home' }), Object.getOwnPropertyDescriptors({ kind: 'directory', ...patch })) as VaultAdapter
  await act(() => store().openVault(vault))
  useAppStore.setState({ toasts: [] })
  render(
    <>
      <Background />
      <Overlays />
      <DialogHost />
    </>,
  )
  return vault
}

/** The vault of `who` takes the place of the one that is open. */
async function signIn(who: { email?: string; token: string; id?: string }): Promise<void> {
  const vault = Object.defineProperties(createMemoryVault({ 'A.md': 'a' }, { name: 'Home' }), Object.getOwnPropertyDescriptors({ kind: 'directory' })) as VaultAdapter
  people.set(vault, who)
  await act(() => store().openVault(vault))
}
const wait = (ms: number): Promise<void> => act(() => new Promise<void>((resolve) => void setTimeout(resolve, ms)))

/** As a page does it, or the desktop app. */
const send = (raw: string): Promise<void> =>
  act(async () => void window.dispatchEvent(new CustomEvent(ADDRESS_EVENT, { detail: raw })))
const dialog = (name = 'Save to your notes'): Promise<HTMLElement> => screen.findByRole('dialog', { name })
const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const press = (name: string): Promise<void> => act(async () => void fireEvent.click(button(name)))
const field = (name: string): HTMLInputElement => screen.getByLabelText(name) as HTMLInputElement
const type = (name: string, value: string): void => void fireEvent.change(field(name), { target: { value } })
/** The buttons work a moment after the window has the focus. */
async function awake(): Promise<void> {
  act(() => void window.dispatchEvent(new Event('focus')))
  await waitFor(() => expect(button('Cancel').className).not.toContain('outside-dead'), { timeout: 2000 })
}
const gone = (): Promise<void> => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
const content = (path: string): string | undefined => store().notes.get(path)?.content

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  readAgain()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
})
afterEach(async () => {
  cleanup()
  while (asked().length > 0) drop(asked()[0]!.id)
  if (shown()) leave(false)
  vi.restoreAllMocks()
})

describe('an address that only opens something', () => {
  const NOTES = { 'Work/Plan.md': '# Plan\n\nA\n\n## Costs\n\nB ^sum\n', 'C# notes.md': 'x' }

  it.each([
    ['#/open?path=Work%2FPlan.md', 'Work/Plan.md'],
    ['spacelink://open?path=Plan', 'Work/Plan.md'],
    ['#/open?path=C%23%20notes', 'C# notes.md'],
    ['#/open?path=Plan&vault=Home', 'Work/Plan.md'],
  ])('%s', async (raw, path) => {
    await open(NOTES)
    await send(raw)
    await waitFor(() => expect(store().activeTab()?.path).toBe(path))
    expect(asked()).toEqual([])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    ['&heading=Costs', 4],
    ['&block=sum', 6],
  ])('goes to %s', async (part, line) => {
    await open(NOTES)
    const heard = vi.fn()
    window.addEventListener('spacelink:reveal-line', heard)
    await send(`#/open?path=Plan${part}`)
    await waitFor(() => expect((heard.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ path: 'Work/Plan.md', line }))
    window.removeEventListener('spacelink:reveal-line', heard)
  })

  it('makes no note when there is none', async () => {
    await open(NOTES)
    await send('#/open?path=Work%2FGone.md')
    await waitFor(() => expect(toasts()).toEqual(['There is no "Gone" in this vault.']))
    expect(store().notes.size).toBe(2)
  })

  it('searches, but not for a pattern', async () => {
    await open(NOTES)
    await send('#/search?q=tag%3Awork')
    await waitFor(() => expect(store().searchQuery).toBe('tag:work'))
    await send('#/search?q=%2F(a%2B)%2B%24%2F')
    await waitFor(() => expect(toasts()).toEqual(['This link holds a search pattern. SpaceLink runs those only when you type them.']))
    expect(store().searchQuery).toBe('tag:work')
  })

  it.each([
    ['#/open?token=x&server=y', 'This link cannot be read.'],
    ['#/open?path=..%2Fsecret', 'This link cannot be read.'],
    ['#/delete?path=Plan', 'This link asks for something SpaceLink does not know.'],
    ['#/shared', 'There was nothing to save.'],
  ])('%s is answered in words', async (raw, words) => {
    await open(NOTES)
    await send(raw)
    await waitFor(() => expect(toasts()).toEqual([words]))
    expect(store().panes[0]!.tabs.some((tab) => tab.path === 'Work/Plan.md')).toBe(false)
  })

  it('takes the look off', async () => {
    await open(NOTES)
    const heard = vi.fn()
    window.addEventListener(SAFE_EVENT, heard)
    await send('#/safe')
    await waitFor(() => expect(heard).toHaveBeenCalledOnce())
    window.removeEventListener(SAFE_EVENT, heard)
  })

  it('asks first when it is meant for another vault', async () => {
    await open(NOTES)
    await send(`#/open?path=Plan&vault=${encodeURIComponent('Work\u202e'.repeat(20))}`)
    const asks = await dialog('A link for another vault')
    expect(asks.textContent).toContain('You are in "Home".')
    expect(asks.textContent).not.toContain('\u202e')
    expect(store().activeTab()?.path).not.toBe('Work/Plan.md')
    fireEvent.click(button('Go on here'))
    expect(asked()).toHaveLength(1)
    await waitFor(() => expect(button('Go on here').getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
    await press('Go on here')
    await waitFor(() => expect(store().activeTab()?.path).toBe('Work/Plan.md'))
    expect(asked()).toEqual([])
  })

  it('opens today\'s note, and asks before it makes one', async () => {
    const vault = await open(NOTES)
    await send('#/daily')
    expect((await dialog("Today's note")).textContent).toContain('There is no note for today yet.')
    expect(await vault.exists(dailyPath())).toBe(false)
    await waitFor(() => expect(button('Make it').getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
    await press('Make it')
    await waitFor(() => expect(store().notes.has(dailyPath())).toBe(true))
    await gone()
    act(() => store().openPath('Work/Plan.md'))
    await send('#/daily')
    await waitFor(() => expect(store().activeTab()?.path).toBe(dailyPath()))
  })
})

describe('an address that would write', () => {
  it('writes nothing before Save, in the first moment, or because of Enter', async () => {
    await open({ 'A.md': 'a' })
    await send('#/new?folder=Inbox&name=Call&text=Line%20one%0A%7B%7Bdate%7D%7D')
    await dialog()
    expect(document.activeElement).toBe(await dialog())
    fireEvent.click(button('Save'))
    fireEvent.keyDown(await dialog(), { key: 'Enter', ctrlKey: true })
    await awake()
    fireEvent.keyDown(field('Name'), { key: 'Enter' })
    expect(store().notes.size).toBe(1)
    expect(screen.getByText('Home')).toBeTruthy()

    await press('Save')
    await gone()
    // As it is: a page must not have a template filled in.
    expect(content('Inbox/Call.md')).toBe('Line one\n{{date}}')
    expect(toasts()).toEqual(['Saved "Call".'])
    expect(store().activeTab()?.path).toBe('Inbox/Call.md')
    expect(sessionStorage.getItem(KEY)).toBeNull()
  })

  it('is dead again when the window has lost the focus and got it back', async () => {
    await open({ 'A.md': 'a' })
    await send('#/new?name=Call&text=x')
    await dialog()
    await awake()
    act(() => void window.dispatchEvent(new Event('blur')))
    act(() => void window.dispatchEvent(new Event('focus')))
    await press('Save')
    expect(store().notes.size).toBe(1)
  })

  it('stays dead for as long as somebody is made to click', async () => {
    await open({ 'A.md': 'a' })
    await send('#/new?name=Call&text=x')
    await dialog()
    for (let count = 0; count < 6; count += 1) {
      await wait(250)
      fireEvent.pointerDown(button('Save'))
      fireEvent.click(button('Save'))
      fireEvent.keyDown(await dialog(), { key: 'Escape' })
    }
    expect(store().notes.size).toBe(1)
    await waitFor(() => expect(button('Save').className).not.toContain('outside-dead'), { timeout: 2000 })
    await press('Save')
    await waitFor(() => expect(content('Call.md')).toBe('x'))
  })

  it('is dead until a moment after it is on the screen, however long that takes', async () => {
    await open({ 'A.md': 'a' })
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => frames.push(run))
    await send('#/new?name=Call&text=x')
    await dialog()
    await wait(900)
    expect(button('Save').className).toContain('outside-dead')
    // The first is drawn when the second is asked for.
    for (let count = 0; count < 2; count += 1) frames.splice(0).forEach((run) => run(0))
    await wait(100)
    expect(button('Save').className).toContain('outside-dead')
    await waitFor(() => expect(button('Save').className).not.toContain('outside-dead'), { timeout: 2000 })
  })

  it('comes only when nothing lies over it any more', async () => {
    await open({ 'A.md': 'a' })
    const other = document.createElement('div')
    other.setAttribute('aria-modal', 'true')
    document.body.append(other)
    await send('#/new?name=Call&text=x')
    await wait(900)
    expect(shown()).not.toBeNull()
    expect(screen.queryByRole('dialog', { name: 'Save to your notes' })).toBeNull()
    other.remove()
    const shows = await dialog()
    await waitFor(() => expect(shows.contains(document.activeElement)).toBe(true))
    expect(button('Save').className).toContain('outside-dead')
  })

  it.each([
    ['deleted', () => store().deleteNote('Work/Plan.md')],
    ['renamed', () => store().renameNote('Work/Plan.md', 'Work/Budget.md')],
  ])('turns to no other note of that name when the one it showed is %s', async (_, happens) => {
    await open({ 'Work/Plan.md': 'A', 'Old/Plan.md': 'old' })
    await send('#/add?path=Work%2FPlan.md&text=More')
    expect((await dialog()).textContent).toContain('PlanWork')
    await awake()
    await act(async () => void (await happens()))
    expect((await dialog()).textContent).toContain('"Plan" is no longer in this vault. Choose another note.')
    await press('Save')
    expect(content('Old/Plan.md')).toBe('old')
    expect(field('Text').value).toBe('More')
  })

  it('saves with Mod+Enter, and nobody behind it hears that', async () => {
    await open({ 'A.md': 'a' })
    await send('#/new?name=Call&text=x')
    await dialog()
    await awake()
    expect((await dialog()).closest('[data-own-keys]')).not.toBeNull()
    await act(async () => void fireEvent.keyDown(field('Text'), { key: 'Enter', ctrlKey: true, repeat: true }))
    expect(store().notes.size).toBe(1)
    await act(async () => void fireEvent.keyDown(field('Text'), { key: 'Enter', ctrlKey: true }))
    await waitFor(() => expect(content('Call.md')).toBe('x'))
  })

  it('takes a free name, and names a note after its text', async () => {
    await open({ 'Call Mia.md': 'a' })
    await send('#/new?text=%23%20Call%20Mia%0Ax')
    await dialog()
    expect(field('Name').value).toBe('Call Mia')
    await awake()
    await press('Save')
    await gone()
    expect(content('Call Mia.md')).toBe('a')
    expect(content('Call Mia 1.md')).toBe('# Call Mia\nx')
  })

  it('adds to the note it names, an empty line apart', async () => {
    await open({ 'Work/Plan.md': '# Plan\n\nA\n\n\n' })
    await send('#/add?path=Plan&text=One%20more')
    await dialog()
    expect((screen.getByRole('radio', { name: 'Add to a note' }) as HTMLInputElement).checked).toBe(true)
    await awake()
    await press('Save')
    await gone()
    expect(content('Work/Plan.md')).toBe('# Plan\n\nA\n\nOne more\n')
    expect(toasts()).toEqual(['Added to "Plan".'])
  })

  it('makes today\'s note once, and adds to that', async () => {
    const vault = await open({ 'A.md': 'a' })
    // Written by another program: the app does not know of it.
    await act(() => vault.write(dailyPath(), 'Morning\n'))
    useAppStore.setState((state) => ({ notes: new Map([...state.notes].filter(([path]) => path !== dailyPath())) }))
    await send('#/add?daily=1&text=Rang%20back')
    await dialog()
    expect(button("Today's note").getAttribute('aria-pressed')).toBe('true')
    await awake()
    await press('Save')
    await gone()
    expect(content(dailyPath())).toBe('Morning\n\nRang back\n')
    expect(store().notes.size).toBe(2)
  })

  it('lets another note be chosen when there is none of that name, and Esc closes only the list', async () => {
    await open({ 'Work/Plan.md': 'A' })
    await send('#/add?path=Gone&text=x')
    await dialog()
    await awake()
    expect((await dialog()).textContent).toContain('There is no "Gone" in this vault. Choose another note.')
    expect(button('Save').getAttribute('aria-disabled')).toBe('true')
    await press('Note Choose a note…')
    const list = screen.getByRole('dialog', { name: 'Add to a note' })
    fireEvent.keyDown(within(list).getByRole('combobox'), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Add to a note' })).toBeNull()
    await dialog()
    await press('Note Choose a note…')
    fireEvent.click(screen.getByRole('option'))
    await press('Save')
    await gone()
    expect(content('Work/Plan.md')).toBe('A\n\nx\n')
  })

  it('shows nothing of the rules but what they say themselves', async () => {
    const accessOf = (path: string): Access => (path.startsWith('Work') ? 'read' : 'write')
    await open({ 'Work/Plan.md': 'A', 'B/C.md': 'x' }, { accessOf })
    await send('#/new?folder=Work&name=n&text=x')
    await dialog()
    expect((await dialog()).textContent).toContain('You are not allowed to make notes in "Work".')
    expect([...(field('Folder') as unknown as HTMLSelectElement).options].map((one) => one.value)).toEqual(['', 'B'])
    fireEvent.click(screen.getByRole('radio', { name: 'Add to a note' }))
    await press('Note Choose a note…')
    expect(screen.getAllByRole('option')).toHaveLength(1)
  })

  it('writes nothing into a demo, and waits behind the vault picker', async () => {
    await open({ 'A.md': 'a' }, { kind: 'demo' })
    await send('#/new?name=Call&text=x')
    await dialog()
    await awake()
    type('Text', 'mine')
    expect((await dialog()).textContent).toContain('Open your own vault first. The text stays here until you close this window.')
    await press('Save')
    expect(store().notes.size).toBe(1)
    const picker = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'vault-picker' }))
    await press('Open vault…')
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(() => store().openVault(Object.assign(createMemoryVault({}, { name: 'Mine' }), { kind: 'directory' })))
    picker.remove()
    await dialog()
    expect(field('Text').value).toBe('mine')
    await awake()
    await press('Save')
    await waitFor(() => expect(content('Call.md')).toBe('mine'))
  })
})

describe('the text is not lost', () => {
  it('stays when the note is refused', async () => {
    const vault = await open({ 'A.md': 'a' })
    let hidden = false
    Object.assign(vault, {
      accessOf: (path: string): Access => (hidden && path.startsWith('Secret') ? 'none' : 'write'),
      write: async () => {
        hidden = true
        throw new Error('no')
      },
    })
    await send('#/new?folder=Secret&name=n&text=dear')
    await dialog()
    await awake()
    await press('Save')
    await waitFor(() => expect(toasts()).toContain('You are not allowed to make notes in "Secret".'))
    expect(field('Text').value).toBe('dear')
    expect(store().notes.has('Secret/n.md')).toBe(false)
    expect(asked()).toHaveLength(1)
  })

  it.each(['failed', 'refused', 'missing'] as const)('stays when adding was %s, and the second press adds it once', async (answer) => {
    await open({ 'Plan.md': 'A\n' })
    const { changeNote } = store()
    useAppStore.setState({ changeNote: async () => answer })
    await send('#/add?path=Plan&text=x')
    await dialog()
    await awake()
    await press('Save')
    expect(field('Text').value).toBe('x')
    // It had landed after all.
    act(() => store().setNoteContent('Plan.md', 'A\n\nx\n'))
    useAppStore.setState({ changeNote })
    await waitFor(() => expect(button('Save').getAttribute('aria-disabled')).toBeNull())
    await press('Save')
    await gone()
    expect(content('Plan.md')).toBe('A\n\nx\n')
  })

  it('closes when it is in the note and only waits to be sent', async () => {
    await open({ 'Plan.md': 'A\n' })
    useAppStore.setState({
      changeNote: async (path, change) => {
        store().setNoteContent(path, change(content(path)!) as string)
        return 'failed'
      },
    })
    await send('#/add?path=Plan&text=x')
    await dialog()
    await awake()
    await press('Save')
    await gone()
    expect(toasts()).toEqual(['Added to "Plan". It is not saved yet.'])
  })

  it('comes back as it was after a reload', async () => {
    await open({ 'A.md': 'a' })
    await send('#/new?name=Call&text=x')
    await dialog()
    type('Text', 'much longer')
    type('Name', 'Other')
    act(() => void window.dispatchEvent(new Event('pagehide')))
    const kept = sessionStorage.getItem(KEY)!
    cleanup()
    drop(asked()[0]!.id)
    sessionStorage.setItem(KEY, kept)
    readAgain()
    await open({ 'A.md': 'a' })
    await dialog()
    expect(field('Text').value).toBe('much longer')
    expect(field('Name').value).toBe('Other')
  })

  it('lasts as long as the page when nothing can be stored', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    await open({ 'A.md': 'a' })
    await send('#/new?name=Call&text=x')
    await dialog()
    type('Text', 'y')
    await awake()
    await press('Save')
    await waitFor(() => expect(content('Call.md')).toBe('y'))
  })

  it('asks before it throws away what was typed, and nothing else', async () => {
    await open({ 'A.md': 'a' })
    await send('#/new?name=Call&text=x')
    // Too early: nobody has seen it yet.
    fireEvent.keyDown(await dialog(), { key: 'Escape' })
    await dialog()
    await awake()
    type('Text', 'y')
    fireEvent.keyDown(await dialog(), { key: 'Escape' })
    await press('Keep')
    expect(field('Text').value).toBe('y')
    fireEvent.click(button('Cancel'))
    await dialog('Throw this text away?')
    await press('Throw away')
    await gone()
    expect(sessionStorage.getItem(KEY)).toBeNull()

    await send('#/new?name=Call&text=x')
    await dialog()
    await awake()
    await press('Cancel')
    await gone()
    expect(store().notes.size).toBe(1)
  })

  it('lets a second link wait, and leaves out the third', async () => {
    await open({ 'A.md': 'a' })
    await send('#/new?name=One&text=1')
    await dialog()
    type('Text', 'mine')
    await send('#/new?name=Two&text=2')
    await send('#/new?name=Three&text=3')
    expect(field('Text').value).toBe('mine')
    expect((await dialog()).textContent).toContain('Another link is waiting.')
    expect(toasts()).toEqual(['Too many links at once. The last one was left out.'])
    await awake()
    await press('Save')
    await waitFor(() => expect(field('Name').value).toBe('Two'))
    expect(field('Text').value).toBe('2')
    // The second one is dead at first as well.
    await press('Save')
    expect(store().notes.has('Two.md')).toBe(false)
    expect(content('One.md')).toBe('mine')
  })

  it('waits until a vault is open', async () => {
    add('#/new?name=Early&text=x')
    await next()
    expect(shown()).toBeNull()
    await open({ 'A.md': 'a' })
    await dialog()
    expect(field('Name').value).toBe('Early')
  })
})

describe('somebody else signs in on the same browser', () => {
  const MIA = { email: 'you@example.com', token: 'one' }

  it.each([
    ['with a password', MIA, { email: 'other@example.com', token: 'two' }, { email: 'You@example.com', token: 'three' }],
    ['with a key', { token: 'one', id: 'mia' }, { token: 'two', id: 'rina' }, { token: 'three', id: 'mia' }],
    ['with a key, and the server says not whose', { token: 'one' }, { token: 'two' }, { token: 'one' }],
  ])('%s, and sees nothing of what waits', async (_, mia, rina, again) => {
    await open({ 'A.md': 'a' })
    await signIn(mia)
    await send('#/new?name=Letter&text=Dear')
    await dialog()
    type('Text', 'A secret letter')
    // At once, before what was typed is kept for a reload.
    await signIn(rina)
    await gone()
    expect(document.body.textContent).not.toContain('secret')
    expect(toasts()).toEqual([])

    // What comes now is hers, and the other one takes no place from it.
    await send('#/new?name=Hers&text=1')
    await send('#/new?name=Hers%20too&text=2')
    await dialog()
    expect(field('Name').value).toBe('Hers')
    expect(toasts()).toEqual([])

    await signIn(again)
    await waitFor(() => expect(field('Text').value).toBe('A secret letter'))
    expect((await dialog()).textContent).not.toContain('Another link is waiting.')
  })

  it('also after a reload', async () => {
    await open({ 'A.md': 'a' })
    await signIn(MIA)
    await send('#/new?name=Letter&text=Dear')
    await dialog()
    cleanup()
    readAgain()
    await open({ 'A.md': 'a' })
    await signIn({ email: 'other@example.com', token: 'two' })
    await wait(300)
    expect(screen.queryByRole('dialog')).toBeNull()
    await signIn(MIA)
    await dialog()
  })
})

describe('a page of the web', () => {
  const HTML = encodeURIComponent('<h2>Beds</h2><p>[[Secret]] %%x</p><img src="https://example.org/c.png" alt="cat">')

  it('is shown as text, with where it says it is from', async () => {
    await open({ 'A.md': 'a' })
    await send(`#/clip?title=Raised%20beds&url=${encodeURIComponent('https://me:pw@example.org/a')}&html=${HTML}`)
    const shows = await dialog('Save this page')
    expect(shows.textContent).toContain('From example.org. Nothing is saved until you press Save.')
    expect(field('Text').value).toBe('## Beds\n\n\\[\\[Secret\\]\\] \\%\\%x\n\n[cat](https://example.org/c.png)')
    const pictures = screen.getByRole('checkbox') as HTMLInputElement
    fireEvent.click(pictures)
    expect(field('Text').value).toContain('![cat](https://example.org/c.png)')
    fireEvent.click(pictures)
    await awake()
    await press('Save')
    await gone()
    expect(content('Raised beds.md')).toMatch(/^---\nsource: https:\/\/example.org\/a\nclipped: \d{4}-\d\d-\d\d\n---\n\n## Beds\n/)
  })

  it('goes at the end of a note with where it is from, and nobody switches the pictures of a changed text', async () => {
    await open({ 'Plan.md': 'A' })
    await send(`#/clip?title=Beds&url=https%3A%2F%2Fexample.org%2Fa&html=${HTML}`)
    await dialog('Save this page')
    type('Text', 'mine')
    expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: 'Add to a note' }))
    await press("Today's note")
    await press("Today's note")
    await press('Note Choose a note…')
    fireEvent.click(screen.getByRole('option'))
    await awake()
    await press('Save')
    await gone()
    expect(content('Plan.md')).toBe('A\n\nmine\n\nSource: [Beds](https://example.org/a)\n')
  })

  it('can be pasted into an empty dialog', async () => {
    await open({ 'A.md': 'a' })
    const command = outside.commands!({ activePath: null, isStarred: false }).find((one) => one.id === 'outside:save-web')!
    await act(async () => void command.run())
    await dialog('Save this page')
    expect(document.activeElement).toBe(field('Text'))
    const paste = (data: Record<string, string>): void =>
      void fireEvent.paste(field('Text'), { clipboardData: { getData: (kind: string) => data[kind] ?? '' } })
    paste({ 'text/html': '<b>Hello</b>', 'text/plain': 'Hello' })
    expect(field('Text').value).toBe('**Hello**')
    type('Text', '')
    paste({ 'text/plain': '- [[a]]\nhttps://example.org/x_y' })
    expect(field('Text').value).toBe('\\- \\[\\[a\\]\\]\n<https://example.org/x_y>')
    type('Address of the page', 'https://example.org/a')
    type('Name', '')
    await awake()
    await press('Save')
    await waitFor(() => expect([...store().notes.keys()].some((path) => /^Clip \d{4}-\d\d-\d\d\.md$/.test(path))).toBe(true))
  })

  it('says that the text was too long for a link', async () => {
    await open({ 'A.md': 'a' })
    await send('spacelink://clip?title=Beds&url=https%3A%2F%2Fexample.org%2Fa&cut=1')
    expect((await dialog('Save this page')).textContent).toContain('The text was too long for a link. If it was copied, paste it here.')
  })
})

describe('what a phone shares', () => {
  const entries = new Map<string, string>()
  const url = (at: number): string => `https://notes.test/shared-text/${at}`

  beforeEach(() => {
    entries.clear()
    const cache = {
      keys: async () => [...entries.keys()].map((key) => ({ url: key })),
      match: async (key: string) => (entries.has(key) ? { json: async () => JSON.parse(entries.get(key)!) as unknown } : undefined),
      delete: async (key: string) => entries.delete(key),
      put: async (key: string, response: Response) => void entries.set(key, await response.text()),
    }
    vi.stubGlobal('caches', { has: async () => entries.size > 0, open: async () => cache })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('is asked about, and goes only when that is answered', async () => {
    const now = Date.now()
    entries.set(url(now), JSON.stringify({ title: 'Beds', text: 'Look at this\nhttps://example.org/a', url: '' }))
    await open({ 'A.md': 'a' })
    // Nobody sent an address: it was left from the last time.
    expect((await dialog()).textContent).toContain('From the share sheet of this phone.')
    expect([...entries.keys()]).toEqual([url(now)])
    expect(field('Text').value).toBe('Look at this')
    await awake()
    await press('Save')
    await gone()
    expect(content('Beds.md')).toMatch(/^---\nsource: https:\/\/example.org\/a\nclipped: .*\n---\n\nLook at this\n$/)
    await waitFor(() => expect(entries.size).toBe(0))
  })

  it('comes one after the other, however old, and says how many there are', async () => {
    const now = Date.now()
    for (const [at, text] of [[now - 90_000_000, 'Old'], [now - 1000, 'Two'], [now, 'New']] as const) entries.set(url(at), JSON.stringify({ title: '', text, url: '' }))
    entries.set(url(now - 5000), 'broken')
    await open({ 'A.md': 'a' })
    expect((await dialog()).textContent).toContain('2 more shared texts are waiting.')
    expect(field('Text').value).toBe('New')
    for (const [text, says] of [['Two', 'Another shared text is waiting.'], ['Old', '']] as const) {
      await awake()
      await press('Cancel')
      await waitFor(() => expect(field('Text').value).toBe(text))
      expect((await dialog()).textContent).toContain(says)
    }
    expect((await dialog()).textContent).not.toContain('waiting')
    await awake()
    await press('Cancel')
    await gone()
    expect(entries.size).toBe(0)
    expect(toasts()).toEqual([])
  })

  it('says so when it is not all of it, and shows no text that cannot be seen', async () => {
    entries.set(url(1), JSON.stringify({ title: '', text: `Look${String.fromCodePoint(0xe0061, 0xe0062)}`, url: '', cut: true }))
    await open({ 'A.md': 'a' })
    expect((await dialog()).textContent).toContain('This was more text than fits. This is the first part of it.')
    expect(field('Text').value).toBe('Look')
  })

  it.each([
    ['empty', 'There was nothing to save.'],
    ['full', 'Too many shared texts are waiting, so this one was not kept. Answer them, then share it once more.'],
    ['failed', 'What you shared could not be kept. Share it once more.'],
  ])('says why it was not kept: %s, and goes on with those that wait', async (not, says) => {
    entries.set(url(1), JSON.stringify({ title: '', text: 'Waits', url: '' }))
    add(`#/shared?not=${not}`)
    await open({ 'A.md': 'a' })
    await dialog()
    expect(field('Text').value).toBe('Waits')
    await waitFor(() => expect(toasts()).toEqual([says]))
    // Not only when the one that is there has been answered.
    useAppStore.setState({ toasts: [] })
    await send(`#/shared?not=${not}`)
    expect(toasts()).toEqual([says])
    expect(asked()).toHaveLength(1)
  })

  it('is for the one who opened the app with it, and for nobody who signs in later', async () => {
    entries.set(url(1), JSON.stringify({ title: '', text: 'Secret', url: '' }))
    await open({ 'A.md': 'a' })
    await act(async () => void (await store().openVault(createMemoryVault({}, { name: 'x' }))))
    await signIn({ email: 'you@example.com', token: 'one' })
    await waitFor(() => expect(entries.get(url(1))).toContain('you@example.com'))
    // Another window, or the next day.
    cleanup()
    sessionStorage.clear()
    readAgain()
    await open({ 'A.md': 'a' })
    await signIn({ email: 'other@example.com', token: 'two' })
    await wait(300)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(entries.size).toBe(1)
    await signIn({ email: 'you@example.com', token: 'one' })
    await dialog()
    expect(field('Text').value).toBe('Secret')
  })

  it('is still there with what was changed in it when another window has answered it', async () => {
    entries.set(url(1), JSON.stringify({ title: '', text: 'Milk', url: '' }))
    await open({ 'A.md': 'a' })
    await dialog()
    type('Text', 'Milk and bread')
    await wait(600)
    cleanup()
    entries.clear()
    readAgain()
    await open({ 'A.md': 'a' })
    await dialog()
    expect(field('Text').value).toBe('Milk and bread')
  })

  it('says so when it did not arrive', async () => {
    window.history.replaceState(null, '', '/app/share')
    await open({ 'A.md': 'a' })
    await waitFor(() => expect(toasts()).toEqual(['What you shared did not arrive. Share it once more.']))
    expect(window.location.pathname).toBe('/app/')
  })
})

describe('links to a note', () => {
  it('names the vault where the address does not', async () => {
    await open({ 'A.md': 'a' })
    expect(linkTo("Work/It's.md")).toBe(`${location.origin}/#/open?path=Work%2FIt%27s.md&vault=Home`)
    useAppStore.setState((state) => ({ adapter: Object.assign(state.adapter!, { kind: 'remote' }) }))
    expect(linkTo('A.md')).toBe(`${location.origin}/#/open?path=A.md`)
    vi.stubGlobal('isTauri', true)
    expect(linkTo('A.md')).toBe('spacelink://open?path=A.md')
    vi.unstubAllGlobals()
  })

  it.each(['Wait...md', '.hidden/A.md', 'a\\b.md', `${'x'.repeat(1001)}.md`])('gives none that would lead nowhere: %s', (path) => {
    expect(linkTo(path)).toBeNull()
  })
})

it('puts a text after the last line, and once', () => {
  expect(addText('x\n\n', false)('A\n\n\n')).toBe('A\n\nx\n')
  expect(addText('x', false)(' \n')).toBe('x\n')
  expect(addText('x', false)('A\n\nx')).toBe('A\n\nx\n\nx\n')
  expect(addText('x', true)('A\n\nx')).toBeNull()
})
