import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAppStore } from '../../state/store'
import type { VaultAdapter, VaultFile } from '../../types'
import { LOOK_EVENT, SAFE_EVENT } from '../ask'
import { look as pack, storedLook } from '../packs/look'
import { mark, readAgreed, storeLook } from './agreed'
import { LookDialog } from './LookDialog'
import { LookSettings } from './LookSettings'
import { Wearer } from './Wearer'
import { PLAIN, SECONDS, tryLook, wear } from './wear'

const PRISTINE = useAppStore.getState()
const NAMES = ['id:one', 'https://notes.example']
const keyOf = (name: string): string => `spacelink.look@${name}`
const RED = 'body { color: red; }'
const BLUE = 'body { color: blue; }'

/** The text the vault has of each file. */
let texts: Record<string, string> = {}
const file = (path: string, mtime = 1): VaultFile => ({ path, name: path, extension: 'css', isMarkdown: false, size: 1, mtime })
const seed = (files: Record<string, string>): void => {
  texts = files
  useAppStore.setState({ attachments: Object.keys(files).map((path) => file(path)) })
}
const write = (path: string, text: string): void => {
  texts = { ...texts, [path]: text }
  useAppStore.setState({ attachments: Object.keys(texts).map((one) => file(one, one === path ? 2 : 1)) })
}
const agree = (path: string, css: string, more: object = {}): void => void storeLook(JSON.stringify({ path, css, ...more }))

/** What stands in the closed shadow roots, which a page cannot look into. */
let roots: ShadowRoot[] = []
const inside = (): string => roots.filter((root) => root.host.isConnected).map((root) => root.textContent ?? '').join(' ')
const pressIn = (label: string): void => {
  const buttons = roots.filter((root) => root.host.isConnected).flatMap((root) => [...root.querySelectorAll('button')])
  const wanted = buttons.find((one) => one.textContent === label || one.getAttribute('aria-label') === label)
  if (!wanted) throw new Error(`no button ${label}`)
  fireEvent.click(wanted)
}
/** What the page wears, as text. */
const worn = (): string[] =>
  document.adoptedStyleSheets.map((sheet) => [...sheet.cssRules].map((rule) => rule.cssText).join('\n'))
const toasts = (): string[] => useAppStore.getState().toasts.map((toast) => toast.message)
/** Twice: what was read is drawn when the first is over, and said a moment later. */
const settle = async (): Promise<void> => {
  for (const wait of [40, 90]) await act(async () => void (await new Promise((done) => setTimeout(done, wait))))
}

beforeEach(() => {
  localStorage.clear()
  roots = []
  // jsdom has neither.
  Object.defineProperty(document, 'adoptedStyleSheets', { value: [], writable: true, configurable: true })
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  const attach = Element.prototype.attachShadow
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init) {
    const root = attach.call(this, init)
    expect(init.mode).toBe('closed')
    roots.push(root)
    return root
  })
  const adapter = { readBinary: async (path: string) => new Blob([texts[path] ?? '']) } as unknown as VaultAdapter
  useAppStore.setState({ ...PRISTINE, adapter, listsOf: NAMES }, true)
  seed({ 'look.css': RED })
})
afterEach(() => {
  cleanup()
  wear(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('what is kept', () => {
  it('is kept under every name of the vault, and is another one in another vault', () => {
    agree('look.css', RED)
    for (const name of NAMES) expect(readAgreed(localStorage.getItem(keyOf(name)))).toEqual({ path: 'look.css', css: RED })
    useAppStore.setState({ listsOf: ['id:two'] })
    expect(storedLook()).toBeNull()
    useAppStore.setState({ listsOf: [NAMES[1]!] })
    expect(storedLook()).not.toBeNull()
  })

  it.each(['', '7', 'null', '[]', '{', '{"path":"a.css"}', '{"css":"a{}"}', '{"path":1,"css":"a{}"}'])('is nothing for rubbish: %j', (raw) => {
    expect(readAgreed(raw)).toBeNull()
  })

  it('stays as it was when there is no room for the new one', () => {
    agree('look.css', RED)
    const before = storedLook()
    const set = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (value.includes('blue') && key === keyOf(NAMES[1]!)) throw new DOMException('full', 'QuotaExceededError')
      set.call(this, key, value)
    })
    expect(storeLook(JSON.stringify({ path: 'look.css', css: BLUE }))).toBe(false)
    for (const name of NAMES) expect(localStorage.getItem(keyOf(name))).toBe(before)
  })

  it('is taken off by a command that is only there when there is something to take off', () => {
    const [off] = pack.commands!({ activePath: null, isStarred: false })
    expect(off!.enabled!()).toBe(false)
    agree('look.css', RED)
    expect(off!.enabled!()).toBe(true)
    void off!.run()
    expect(storedLook()).toBeNull()
    expect(toasts()).toEqual(['Your own look is off.'])
  })
})

describe('trying one', () => {
  it('goes on, and stays only for a press on Keep', async () => {
    const tried = tryLook('look.css', RED)
    expect(worn()).toEqual([expect.stringContaining('red')])
    expect(document.documentElement.style.getPropertyPriority('display')).toBe('important')
    expect(storedLook()).toBeNull()
    expect(inside()).toContain('Keep this look?')
    pressIn('Keep')
    expect(await tried).toEqual({ kept: true })
    expect(readAgreed(storedLook())).toEqual({ path: 'look.css', css: RED })
    expect(worn()).toHaveLength(1)
  })

  it('goes back when nobody answers', async () => {
    vi.useFakeTimers()
    const tried = tryLook('look.css', RED)
    expect(inside()).toContain(`Go back (${SECONDS})`)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(inside()).toContain('Go back (10)')
    await vi.advanceTimersByTimeAsync(10_200)
    expect(await tried).toEqual({ kept: false })
    expect(worn()).toEqual([])
    expect(document.documentElement.getAttribute('style') ?? '').toBe('')
    expect(storedLook()).toBeNull()
    expect(inside()).toBe('')
  })

  it.each([
    ['Go back', () => pressIn('Go back')],
    ['the plain look is asked for', () => void window.dispatchEvent(new Event(SAFE_EVENT))],
    ['another vault opens', () => useAppStore.setState((state) => ({ vaultEpoch: state.vaultEpoch + 1 }))],
  ])('goes back: %s', async (_, how) => {
    const tried = tryLook('look.css', RED)
    how()
    expect(await tried).toEqual({ kept: false })
    expect(worn()).toEqual([])
    expect(storedLook()).toBeNull()
  })

  it('does not take the second click of two for an answer', async () => {
    const tried = tryLook('look.css', RED)
    const keep = [...roots[0]!.querySelectorAll('button')][0]!
    fireEvent.click(keep, { detail: 2 })
    expect(storedLook()).toBeNull()
    pressIn('Go back')
    await tried
  })

  it('puts nothing on that is refused', async () => {
    expect(await tryLook('look.css', 'a { background: url(https://example.com/x) }')).toEqual({
      why: 'Line 1: "url(" can ask a website for something. SpaceLink does not use CSS that does.',
    })
    expect(worn()).toEqual([])
    expect(roots).toEqual([])
  })
})

describe('the look of a vault', () => {
  const raw = (css: string, more: object = {}): string => JSON.stringify({ path: 'look.css', css, ...more })

  it('is worn while its vault is open', async () => {
    const { rerender, unmount } = render(<Wearer raw={raw(RED)} safe={false} />)
    expect(worn()).toEqual([expect.stringContaining('red')])
    rerender(<Wearer raw={raw(BLUE)} safe={false} />)
    expect(worn()).toEqual([expect.stringContaining('blue')])
    unmount()
    expect(worn()).toEqual([])
    await settle()
  })

  it('is not worn when it is refused by now, and that is said', async () => {
    render(<Wearer raw={raw('a { background: url(x) }')} safe={false} />)
    await settle()
    expect(worn()).toEqual([])
    expect(inside()).toContain('Your own look cannot be used any more.')
    expect(storedLook()).toBeNull()
  })

  it('is off in a window that started so, until it is asked for again', async () => {
    agree('look.css', RED)
    render(<Wearer raw={storedLook()} safe />)
    await settle()
    expect(worn()).toEqual([])
    expect(inside()).toContain('Your own look is off in this window.')
    const heard = vi.fn()
    window.addEventListener('spacelink:look-stored', heard)
    pressIn('Use it again')
    expect(inside()).toContain('Keep this look?')
    pressIn('Keep')
    await settle()
    expect((heard.mock.calls[0]![0] as CustomEvent).detail).toBe(true)
    window.removeEventListener('spacelink:look-stored', heard)
  })

  it('stays when the file is changed, and says so once', async () => {
    agree('look.css', RED)
    const { rerender } = render(<Wearer raw={storedLook()} safe={false} />)
    await settle()
    expect(inside()).toBe('')
    act(() => write('look.css', BLUE))
    await settle()
    expect(worn()).toEqual([expect.stringContaining('red')])
    expect(inside()).toContain('"look.css" was changed. Your look stays as it was.')
    const asked = vi.fn()
    window.addEventListener(LOOK_EVENT, asked)
    act(() => pressIn('Look at it'))
    expect((asked.mock.calls[0]![0] as CustomEvent).detail).toEqual({ path: 'look.css' })
    window.removeEventListener(LOOK_EVENT, asked)
    rerender(<Wearer raw={storedLook()} safe={false} />)
    await settle()
    expect(inside()).toBe('')
    expect(readAgreed(storedLook())).toEqual({ path: 'look.css', css: RED, told: mark(BLUE) })
    // Another change is news again.
    act(() => write('look.css', `${BLUE}\n`))
    await settle()
    expect(inside()).toContain('was changed')
  })

  it('says nothing about a file that is gone', async () => {
    agree('look.css', RED)
    render(<Wearer raw={storedLook()} safe={false} />)
    act(() => seed({}))
    await settle()
    expect(inside()).toBe('')
    expect(worn()).toHaveLength(1)
  })
})

describe('where something is decided', () => {
  /** What `selector` finds. */
  const stands = (selector: string): HTMLElement => {
    const place = document.createElement('div')
    let at: HTMLElement = place
    for (const part of selector.split(' ')) {
      const inner = document.createElement('p')
      inner.className = part.split('.').filter(Boolean).join(' ')
      at.append(inner)
      at = inner
    }
    document.body.append(place)
    return place
  }

  it.each(PLAIN)('it comes off as long as %s stands there', async (selector) => {
    agree('look.css', RED)
    render(<Wearer raw={storedLook()} safe={false} />)
    expect(worn()).toHaveLength(1)
    const place = stands(selector)
    // Before the page is drawn.
    await Promise.resolve()
    expect(worn()).toEqual([])
    expect(document.documentElement.classList.contains('has-own-look')).toBe(false)
    place.remove()
    await Promise.resolve()
    expect(worn()).toEqual([expect.stringContaining('red')])
  })

  it('also when the look comes later than the question', () => {
    const place = stands('.changes-view')
    render(<Wearer raw={JSON.stringify({ path: 'look.css', css: RED })} safe={false} />)
    expect(worn()).toEqual([])
    place.remove()
  })

  it('shows the one that is asked about, and takes it off after the answer', async () => {
    const place = stands('.changes-view')
    const tried = tryLook('look.css', RED)
    expect(worn()).toHaveLength(1)
    pressIn('Keep')
    await tried
    expect(worn()).toEqual([])
    place.remove()
    await Promise.resolve()
    expect(worn()).toHaveLength(1)
  })

  it('goes by classes that the app draws', () => {
    const drawn = Object.values(import.meta.glob<string>(['../**/*.tsx', '!../**/*.test.tsx'], { eager: true, query: '?raw', import: 'default' })).join('\n')
    for (const name of PLAIN.join().match(/(?<=\.)[\w-]+/g)!) expect(drawn, name).toMatch(new RegExp(`(?<=["\`' ])${name}(?=["\`' ])`))
  })
})

describe('the dialog', () => {
  it('shows the text, and says why it cannot be used', async () => {
    seed({ 'bad.css': 'a { color: red }\n@import "x";' })
    render(<LookDialog detail={{ path: 'bad.css' }} onClose={() => undefined} />)
    await settle()
    expect(screen.getByText('This file cannot be used. Line 2: "@import" is not used here.')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'The text of the file' }).textContent).toContain('@import')
    expect(screen.queryByRole('button', { name: 'Use it' })).toBeNull()
  })

  it('has the same sentence for a file that is not there and one that is hidden', async () => {
    render(<LookDialog detail={{ path: 'none.css' }} onClose={() => undefined} />)
    await settle()
    expect(screen.getByText('There is no file "none.css" that you can read.')).toBeTruthy()
  })

  it('uses the text that was shown, whatever the file says by then', async () => {
    agree('look.css', RED)
    seed({ 'look.css': BLUE })
    const onClose = vi.fn()
    render(<LookDialog detail={{ path: 'look.css' }} onClose={onClose} />)
    await settle()
    expect(screen.getByRole('group', { name: 'What was changed' })).toBeTruthy()
    act(() => write('look.css', '* { display: none }'))
    await settle()
    expect(screen.getByText(/The file was changed while you were looking/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use the new one' }))
    act(() => pressIn('Keep'))
    await settle()
    expect(readAgreed(storedLook())).toEqual({ path: 'look.css', css: BLUE })
    expect(onClose).toHaveBeenCalled()
  })
})

describe('the settings', () => {
  it('say what there is to do, and what became of the file', async () => {
    seed({})
    render(<LookSettings />)
    expect(screen.getByText('This vault has no .css file yet.')).toBeTruthy()
    act(() => seed({ 'b.css': RED, 'a.css': BLUE }))
    const choice = screen.getByLabelText<HTMLSelectElement>('Use a CSS file from this vault')
    expect([...choice.options].map((option) => option.value)).toEqual(['a.css', 'b.css'])
    fireEvent.change(choice, { target: { value: 'b.css' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }))
    await settle()
    act(() => pressIn('Keep'))
    await settle()
    expect(screen.getByText('Your look comes from "b.css".')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Use it' })).toBeNull()
    act(() => write('b.css', BLUE))
    await settle()
    expect(screen.getByText('"b.css" was changed. Your look stays as it was.')).toBeTruthy()
    act(() => seed({ 'a.css': BLUE }))
    expect(screen.getByText(/The file is not there any more\. The look is kept\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Turn it off' }))
    expect(storedLook()).toBeNull()
  })

  it('say why a file is refused', async () => {
    seed({ 'a.css': '@font-face { font-family: x }' })
    render(<LookSettings />)
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }))
    await settle()
    expect(screen.getByText('Line 1: "@font-face" is not used here.')).toBeTruthy()
  })
})
