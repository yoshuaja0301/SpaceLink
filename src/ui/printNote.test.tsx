/** Printing the open note: what it waits for, what it says, and the view the tab has afterwards. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { ViewMode } from '../types'
import { Preview } from './Preview'
import { printNote } from './printNote'

vi.mock('katex', async (real) => (await new Promise((done) => setTimeout(done, 100)), real()))

const PRISTINE = useAppStore.getState()
const CANVAS = JSON.stringify({ nodes: [{ id: 'a', type: 'text', text: 'A card', x: 0, y: 0, width: 200, height: 60 }], edges: [] })
const BASE = 'views:\n  - type: table\n    name: All\n    order: [file.name]\n'
const LATE = 120

/** What was on the page when it was printed. */
let printed: HTMLElement | null
let print: ReturnType<typeof vi.fn>
let complete: (picture: HTMLImageElement) => boolean

beforeEach(() => {
  useAppStore.setState(PRISTINE, true)
  printed = null
  print = vi.fn(() => void (printed = document.querySelector<HTMLElement>('.markdown-preview')?.cloneNode(true) as HTMLElement))
  vi.stubGlobal('print', print)
  URL.createObjectURL = vi.fn(() => 'blob:test/1')
  URL.revokeObjectURL = vi.fn()
  complete = () => true
  // Nothing is ever loaded in jsdom.
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockImplementation(function (this: HTMLImageElement) {
    return complete(this)
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** The note in the pane that is used, drawn as the reading view as soon as the tab is that. */
function Pane(): React.JSX.Element {
  const mode = useAppStore((state) => state.activeTab()?.mode)
  return <div className="pane is-active">{mode === 'preview' && <Preview path="Home.md" paneId="p" />}</div>
}

async function open(content: string, mode: ViewMode = 'edit', late = LATE): Promise<void> {
  const vault = createMemoryVault({ 'Home.md': content, 'Sub.md': 'In it: ![[b.png]] and $x^2$', 'a.png': 'a', 'b.png': 'b', 'c.png': 'c', 'X.base': BASE, 'Y.canvas': CANVAS, 'k.mp3': 'a sound' })
  const { read, readBinary } = vault
  const wait = (): Promise<void> => new Promise((done) => setTimeout(done, late))
  await act(() => useAppStore.getState().openVault(vault))
  vault.readBinary = async (path) => (await wait(), readBinary.call(vault, path))
  vault.read = async (path) => (await wait(), read.call(vault, path))
  act(() => {
    useAppStore.getState().openFile('Home.md')
    useAppStore.getState().setViewMode(mode)
  })
  render(<Pane />)
}
/** Prints with a page that is drawn as it goes on: in `act` all of it would come at the end. */
async function go(meanwhile?: Promise<void>): Promise<void> {
  const react = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  react.IS_REACT_ACT_ENVIRONMENT = false
  try {
    await Promise.all([printNote(), meanwhile])
  } finally {
    react.IS_REACT_ACT_ENVIRONMENT = true
  }
}
const mode = (): ViewMode | undefined => useAppStore.getState().activeTab()?.mode
const said = (): string[] => useAppStore.getState().toasts.map(({ message }) => message)
const after = (): void => act(() => void window.dispatchEvent(new Event('afterprint')))

describe('what printing waits for', () => {
  // First, as mathematics comes once for all notes.
  it('is mathematics', async () => {
    await open('So $x^2$ and\n\n$$y$$')
    await go()
    expect(printed!.querySelector('.math-pending')).toBeNull()
    expect(printed!.querySelectorAll('.katex').length).toBeGreaterThan(1)
  })

  it('is a picture that is read late, also the one of a note inside it', async () => {
    await open('![[a.png]]\n\n![one](c.png)\n\n![[Sub]]')
    await go()
    expect(print).toHaveBeenCalledOnce()
    expect([...printed!.querySelectorAll('img')].map((one) => one.getAttribute('src'))).toEqual(['blob:test/1', 'blob:test/1', 'blob:test/1'])
    expect(printed!.querySelector('.embed-missing')).toBeNull()
    expect(said()).toEqual([])
  })

  it('is a base, a canvas and a sound in the note, also far below the screen', async () => {
    // It never says that anything is near.
    vi.stubGlobal('IntersectionObserver', class { observe(): void {} disconnect(): void {} })
    await open('![[X.base]]\n\n![[Y.canvas]]\n\n![[k.mp3]]')
    await go()
    expect(printed!.querySelector('.base')!.textContent).toContain('Home')
    expect(printed!.querySelector('.canvas-embed svg')!.textContent).toContain('A card')
    expect(printed!.querySelector('.file-audio')).not.toBeNull()
    expect(printed!.textContent).not.toMatch(/Loading/)
    expect(said()).toEqual([])
  }, 15_000)

  it('is a picture that the browser would only fetch near the screen', async () => {
    complete = (picture) => picture.getAttribute('loading') !== 'lazy'
    await open('<img src="https://x.example/a.png" loading="lazy">')
    const start = Date.now()
    await go()
    expect(Date.now() - start).toBeLessThan(2_000)
    expect(print).toHaveBeenCalledOnce()
    expect(said()).toEqual([])
  })

  it('takes 5 seconds at most, and says what is missing', async () => {
    await open('![[a.png]]', 'edit', 60_000)
    const start = Date.now()
    await go()
    expect(Date.now() - start).toBeGreaterThan(4_900)
    expect(Date.now() - start).toBeLessThan(6_000)
    expect(print).toHaveBeenCalledOnce()
    expect(said()).toEqual([expect.stringContaining('not loaded yet')])
  }, 10_000)

  it.each(['', '---\ntags: a\n---\n'])('is nothing in a note without text: %j', async (content) => {
    await open(content)
    const start = Date.now()
    await go()
    expect(Date.now() - start).toBeLessThan(2_000)
    expect(print).toHaveBeenCalledOnce()
    expect(said()).toEqual([])
  }, 10_000)

  it('prints once when it is asked for again meanwhile', async () => {
    await open('![[a.png]]')
    await go(Promise.resolve().then(printNote))
    expect(print).toHaveBeenCalledOnce()
    expect(printed!.querySelector('.embed-missing')).toBeNull()
    await go()
    expect(print).toHaveBeenCalledTimes(2)
  })

  it('prints nothing when the note was left meanwhile', async () => {
    await open('![[a.png]]')
    await go(new Promise((done) => setTimeout(() => done(useAppStore.getState().setViewMode('split')), 40)))
    expect(print).not.toHaveBeenCalled()
    expect(mode()).toBe('split')
    expect(said()).toEqual([expect.stringContaining('Not printed')])
  })
})

describe('a print window that does not open', () => {
  it.each([
    ['a refusal that comes later', () => Promise.reject(new Error('Command plugin:webview|print not allowed by ACL'))],
    ['a failure at once', () => { throw new Error('no printing here') }],
  ])('is told, for %s', async (_, fails) => {
    await open('Hello', 'split')
    print.mockImplementation(fails)
    await go()
    expect(useAppStore.getState().toasts.map(({ kind, message }) => [kind, message])).toEqual([['error', expect.stringContaining('could not be opened')]])
    expect(mode()).toBe('split')
  })

  it('is told where there is no printing at all', async () => {
    await open('Hello')
    vi.stubGlobal('print', undefined)
    await go()
    expect(said()).toEqual([expect.stringContaining('could not be opened')])
  })
})

describe('the view of the tab after printing', () => {
  it.each(['edit', 'split', 'preview'] as const)('is %s again', async (before) => {
    await open('Hello', before)
    await go()
    expect(mode()).toBe('preview')
    after()
    expect(mode()).toBe(before)
    // Only for what was printed here.
    act(() => useAppStore.getState().setViewMode('preview'))
    after()
    expect(mode()).toBe('preview')
  })

  it('is the one that was chosen meanwhile', async () => {
    await open('Hello', 'edit')
    await go()
    act(() => useAppStore.getState().setViewMode('split'))
    act(() => useAppStore.getState().setViewMode('preview'))
    after()
    expect(mode()).toBe('preview')
  })

  it('goes back in its own tab when another is open', async () => {
    await open('Hello', 'edit')
    const { id } = useAppStore.getState().activeTab()!
    await go()
    act(() => useAppStore.getState().openFile('Sub.md', { newTab: true }))
    const other = mode()
    after()
    const tabs = useAppStore.getState().panes.flatMap((pane) => pane.tabs)
    expect(tabs.find((tab) => tab.id === id)!.mode).toBe('edit')
    expect(mode()).toBe(other)
  })

  it('goes back at the first click or key where nothing tells that it is over', async () => {
    const next = (): Promise<void> => act(async () => void (await new Promise((done) => setTimeout(done, 5))))
    for (const event of [() => new MouseEvent('click', { bubbles: true }), () => new KeyboardEvent('keydown', { key: 'a', bubbles: true })]) {
      await open('Hello', 'edit')
      await go()
      document.body.dispatchEvent(event())
      await next()
      expect(mode()).toBe('edit')
      cleanup()
    }
  })

  it('waits for that touch on a phone, which tells too early', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }))
    await open('Hello', 'edit')
    await go()
    after()
    expect(mode()).toBe('preview')
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await act(async () => void (await new Promise((done) => setTimeout(done, 5))))
    expect(mode()).toBe('edit')
  })
})
