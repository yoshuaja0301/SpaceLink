/** Panes beside and below each other on the screen: their sizes, dropping a tab, the menus and the commands. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import type { Pane, Tab, VaultAdapter } from '../types'
import { BaseView } from './bases/BaseView'
import { buildCommands } from './commands'
import { FileExplorer } from './FileExplorer'
import { canReopen, reset as resetHistory } from './paneHistory'
import { tightnessOf } from './TabBar'
import { PANE_HEIGHTS_KEY, PANE_SIZES_KEY, Workspace } from './Workspace'

vi.mock('./Editor', () => ({
  Editor: ({ path }: { path: string }) => <div className="cm-content" tabIndex={0} data-testid={`editor-${path}`} />,
}))
vi.mock('./Preview', () => ({ Preview: () => <div className="preview-host" tabIndex={-1} /> }))

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

const tab = (id: string, path: string | null = 'A.md'): Tab => ({ id, kind: 'note', path, mode: 'edit', pinned: false })
function arrange(shape: string, active: string): void {
  const panes = shape.split(' ').flatMap((column) =>
    column.split('/').map((ids, row): Pane => {
      const tabs = ids.split(',').map((id) => tab(id, `${id[0]!.toUpperCase()}.md`))
      return { id: ids[0]!, tabs, activeTabId: tabs[0]!.id, ...(row > 0 && { under: true }) }
    }),
  )
  useAppStore.setState({ panes, activePaneId: active })
}
const shape = (): string => store().panes.map(({ tabs, under }) => `${under ? '/' : ' '}${tabs.map(({ id }) => id).join()}`).join('').trim()

const paneEl = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-pane-id="${id}"]`)!
const columnEl = (id: string): HTMLElement => paneEl(id).parentElement!
const tabEl = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!
const flexOf = (element: HTMLElement): string => element.style.flex

const wide = (): void => void vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
const narrow = (): void =>
  void vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), addEventListener() {}, removeEventListener() {} }))

/** Every pane is 500 by 300, at the corner of the window. */
function stubRects(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 300, width: 500, height: 300, toJSON: () => ({}),
  } as DOMRect)
}

const transfer = () => ({ effectAllowed: '', dropEffect: '', setData: () => {}, getData: () => '' })
const command = (id: string) => buildCommands({ activePath: null, isStarred: false, activeFile: null }).find((one) => one.id === id)!
const isOffered = (id: string): boolean => command(id).enabled?.() ?? true
async function run(id: string): Promise<void> {
  await act(async () => {
    await command(id).run()
    await new Promise((done) => requestAnimationFrame(done))
  })
}

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  resetHistory()
  wide()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
  await store().openVault(createMemoryVault({ 'A.md': 'a', 'B.md': 'b', 'C.md': 'c', 'D.md': 'd' }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('panes on the screen', () => {
  it('stand in columns, and one that is left alone in its column is not drawn anew', async () => {
    arrange('a1/b1 c1', 'b')
    render(<Workspace />)
    const editor = await screen.findByTestId('editor-B.md')
    expect(columnEl('a')).toBe(columnEl('b'))
    expect(columnEl('c')).not.toBe(columnEl('a'))
    act(() => store().closePane('a'))
    expect(screen.getByTestId('editor-B.md')).toBe(editor)
    act(() => store().splitPane('under'))
    act(() => store().splitTab('c', 'c1', store().activePaneId, 'right'))
    expect(within(paneEl('b')).getByTestId('editor-B.md')).toBe(editor)
  })

  it('leave the caret where it is when a search in another one is drawn, as after a reload', async () => {
    arrange('a1 b1', 'a')
    const search: Tab = { ...tab('b1', null), kind: 'search', mode: 'preview' }
    act(() => useAppStore.setState({ panes: store().panes.map((pane) => (pane.id === 'b' ? { ...pane, tabs: [search] } : pane)) }))
    const { unmount } = render(<Workspace />)
    await screen.findByLabelText('Search notes', { selector: 'input' })
    expect([document.activeElement, store().activePaneId]).toEqual([document.body, 'a'])
    unmount()
    act(() => useAppStore.setState({ activePaneId: 'b' }))
    render(<Workspace />)
    expect(document.activeElement).toBe(screen.getByLabelText('Search notes', { selector: 'input' }))
  })

  it('have a splitter between two rows, with keys and a value of its own', () => {
    arrange('a1/b1 c1', 'a')
    stubRects()
    render(<Workspace />)
    const rows = screen.getByRole('separator', { name: 'Resize the panes above and below' })
    expect(rows.getAttribute('aria-orientation')).toBe('horizontal')
    expect(rows.getAttribute('aria-valuenow')).toBe('50')
    fireEvent.keyDown(rows, { key: 'ArrowRight' })
    expect(flexOf(paneEl('a'))).toBe('')
    fireEvent.keyDown(rows, { key: 'ArrowDown' })
    expect([flexOf(paneEl('a')), flexOf(paneEl('b'))]).toEqual(['324 1 324px', '276 1 276px'])
    expect(rows.getAttribute('aria-valuenow')).toBe('54')
    expect(JSON.parse(localStorage.getItem(PANE_HEIGHTS_KEY)!)).toEqual([324, 276, 0])
    fireEvent.keyDown(rows, { key: 'End' })
    expect(flexOf(paneEl('b'))).toBe('120 1 120px')
    fireEvent.doubleClick(rows)
    expect(flexOf(paneEl('a'))).toBe('')
  })

  it('are resized with a finger too, and not after it was taken away', () => {
    arrange('a1/b1', 'a')
    stubRects()
    render(<Workspace />)
    const rows = screen.getByRole('separator')
    fireEvent.pointerDown(rows, { clientY: 300, button: 0, pointerType: 'touch' })
    fireEvent.pointerMove(window, { clientY: 250 })
    expect(flexOf(paneEl('a'))).toBe('250 1 250px')
    fireEvent.pointerCancel(window)
    fireEvent.pointerMove(window, { clientY: 100 })
    expect(flexOf(paneEl('a'))).toBe('250 1 250px')
  })

  it('keep the widths of the columns when one is split down, and have both again after a reload', () => {
    arrange('a1 b1', 'a')
    localStorage.setItem(PANE_SIZES_KEY, '[400,600]')
    stubRects()
    const { unmount } = render(<Workspace />)
    act(() => store().splitPane('under'))
    expect([flexOf(columnEl('a')), flexOf(columnEl('b'))]).toEqual(['400 1 400px', '600 1 600px'])
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize the panes above and below' }), { key: 'ArrowUp' })
    unmount()
    render(<Workspace />)
    expect([flexOf(columnEl('a')), flexOf(columnEl('b')), flexOf(paneEl('a'))]).toEqual(['400 1 400px', '600 1 600px', '276 1 276px'])
  })
})

describe('a tab dropped on a pane', () => {
  /** jsdom gives a drag no place of its own. */
  function fire(kind: 'dragover' | 'drop', id: string, clientX: number, clientY: number): boolean {
    const event = new MouseEvent(kind, { bubbles: true, cancelable: true, clientX, clientY })
    Object.defineProperty(event, 'dataTransfer', { value: transfer() })
    let done = true
    act(() => void (done = paneEl(id).querySelector('.pane-drop')!.dispatchEvent(event)))
    return done
  }
  const start = (id: string): void => void fireEvent.dragStart(tabEl(id), { dataTransfer: transfer() })

  it('on its lower or right part gets a pane there, and a hint shows where', () => {
    arrange('a1,a2 b1', 'a')
    stubRects()
    render(<Workspace />)
    expect(document.querySelector('.pane-drop')).toBeNull()
    start('a2')
    expect(fire('dragover', 'b', 200, 280)).toBe(false)
    expect(paneEl('b').querySelector('.pane-drop-hint')?.className).toContain('is-under')
    fire('dragover', 'b', 490, 100)
    expect(paneEl('b').querySelector('.pane-drop-hint')?.className).toContain('is-right')
    fire('drop', 'b', 200, 280)
    expect(shape()).toBe('a1 b1/a2')
    expect(document.querySelector('.pane-drop')).toBeNull()

    start('b1')
    fire('drop', 'a', 490, 100)
    expect(shape()).toBe('a1 b1 a2')
  })

  it('in the middle goes into that pane, and where there is no room for one', () => {
    arrange('a1,a2 b1/c1', 'a')
    stubRects()
    render(<Workspace />)
    start('a2')
    fire('drop', 'b', 100, 100)
    expect(shape()).toBe('a1 b1,a2/c1')
    start('a2')
    fire('dragover', 'c', 200, 290)
    expect(paneEl('c').querySelector('.pane-drop-hint')?.className).toBe('pane-drop-hint')
    fire('drop', 'c', 200, 290)
    expect(shape()).toBe('a1 b1/c1,a2')
  })

  it('stays where it is when nothing would change, or the drag ends elsewhere', () => {
    arrange('a1 b1', 'a')
    stubRects()
    render(<Workspace />)
    start('a1')
    expect(fire('dragover', 'a', 200, 290)).toBe(true)
    expect(paneEl('a').querySelector('.pane-drop-hint')).toBeNull()
    fireEvent.dragEnd(tabEl('a1'))
    expect(document.querySelector('.pane-drop')).toBeNull()
    expect(shape()).toBe('a1 b1')
  })
})

describe('the menu of a tab', () => {
  const openMenu = (id: string): void => void fireEvent.contextMenu(tabEl(id), { clientX: 5, clientY: 5 })
  const item = (name: string | RegExp): HTMLButtonElement => screen.getByRole('menuitem', { name })
  const choose = (id: string, name: string): void => {
    openMenu(id)
    fireEvent.click(item(name))
  }

  it('does what dragging does', () => {
    arrange('a1,a2,a3 b1', 'a')
    render(<Workspace />)
    choose('a1', 'Move right')
    expect(shape()).toBe('a2,a1,a3 b1')
    choose('a1', 'Move left')
    expect(shape()).toBe('a1,a2,a3 b1')
    choose('a2', 'Move to a new pane below')
    expect(shape()).toBe('a1,a3/a2 b1')
    choose('a3', 'Move to a new pane on the right')
    expect(shape()).toBe('a1/a2 a3 b1')
    choose('a1', 'Move to the next pane')
    expect(shape()).toBe('a2,a1 a3 b1')
    openMenu('b1')
    expect(screen.queryByRole('menuitem', { name: 'Move left' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /new pane/ })).toBeNull()
  })

  it('splits down, and says why it does not', () => {
    arrange('a1', 'a')
    render(<Workspace />)
    choose('a1', 'Split down')
    expect(store().panes[1]).toMatchObject({ under: true, tabs: [{ path: 'A.md' }] })
    openMenu('a1')
    expect(item('Split down')).toMatchObject({ disabled: true, title: 'There is room for two panes below each other.' })
    expect(item('Split right').disabled).toBe(false)
  })

  it('offers no split on a narrow screen, with the reason in the item', () => {
    narrow()
    arrange('a1,a2', 'a')
    render(<Workspace />)
    openMenu('a1')
    for (const name of [/^Split right/, /^Split down/]) {
      expect(item(name).disabled).toBe(true)
      expect(item(name).textContent).toContain('wider screen')
    }
    expect(screen.queryByRole('menuitem', { name: /new pane/ })).toBeNull()
    expect(isOffered('view:split-right')).toBe(false)
    expect(isOffered('view:split-down')).toBe(false)
  })

  it('opens another window for a vault on a server, and only for one', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(window)
    arrange('a1', 'a')
    render(<Workspace />)
    openMenu('a1')
    expect(item('Open in new window').disabled).toBe(true)
    expect(item('Open in new window').title).toContain('server')
    expect(isOffered('view:new-window')).toBe(false)
    fireEvent.keyDown(window, { key: 'Escape' })

    const save = vi.fn(async () => {})
    act(() => useAppStore.setState({ adapter: { ...store().adapter!, kind: 'remote' } as VaultAdapter, dirty: new Set(['A.md']), saveNote: save }))
    choose('a1', 'Open in new window')
    expect(save).toHaveBeenCalledWith('A.md')
    expect(open.mock.calls[0]![0]).toBe(`${location.origin}${location.pathname}#/open?path=A.md`)

    open.mockReturnValue(null)
    choose('a1', 'Open in new window')
    expect(store().toasts.at(-1)?.message).toContain('did not open')
  })
})

describe('the keys on a tab', () => {
  it('move it with Shift and an arrow, and the focus stays on it', () => {
    arrange('a1,a2', 'a')
    render(<Workspace />)
    tabEl('a1').focus()
    fireEvent.keyDown(tabEl('a1'), { key: 'ArrowRight', shiftKey: true })
    expect(shape()).toBe('a2,a1')
    expect(document.activeElement).toBe(tabEl('a1'))
    fireEvent.keyDown(tabEl('a1'), { key: 'ArrowRight', shiftKey: true })
    expect(shape()).toBe('a2,a1')
    fireEvent.keyDown(tabEl('a1'), { key: 'ArrowLeft', shiftKey: true })
    expect(shape()).toBe('a1,a2')
  })
})

describe('the commands', () => {
  it('go to the panes on every side, with the focus', async () => {
    arrange('a1/b1 c1', 'a')
    render(<Workspace />)
    await screen.findByTestId('editor-C.md')
    const steps: [string, string][] = [['below', 'b'], ['above', 'a'], ['right', 'c'], ['left', 'a']]
    for (const [side, id] of steps) {
      await run(`nav:pane-${side}`)
      expect(store().activePaneId).toBe(id)
      expect(paneEl(id).contains(document.activeElement)).toBe(true)
    }
    expect(isOffered('nav:pane-left')).toBe(false)
    expect(isOffered('nav:pane-above')).toBe(false)
    await run('nav:focus-next-pane')
    expect(paneEl('b').contains(document.activeElement)).toBe(true)
  })

  it('go to a tab by its number, and to the last', async () => {
    arrange('a1,a2,a3', 'a')
    await run('nav:tab-2')
    expect(store().panes[0]!.activeTabId).toBe('a2')
    await run('nav:last-tab')
    expect(store().panes[0]!.activeTabId).toBe('a3')
    expect(isOffered('nav:tab-3')).toBe(true)
    expect(isOffered('nav:tab-4')).toBe(false)
  })

  it('make, pin, move and close tabs, and what was closed can come back', async () => {
    arrange('a1,b1,c1,d1', 'a')
    await run('nav:pin-tab')
    expect(store().activeTab()?.pinned).toBe(true)
    await run('nav:pin-tab')
    await run('nav:move-right')
    expect(shape()).toBe('b1,a1,c1,d1')
    await run('nav:move-left')
    expect(isOffered('nav:move-left')).toBe(false)
    act(() => store().setActiveTab('a', 'b1'))
    await run('nav:close-right')
    expect(shape()).toBe('a1,b1')
    expect(isOffered('nav:close-right')).toBe(false)
    await run('nav:close-others')
    expect(shape()).toBe('b1')
    expect(isOffered('nav:close-others')).toBe(false)
    expect(canReopen(() => true)).toBe(true)
    await run('nav:new-tab')
    expect(store().activeTab()).toMatchObject({ path: null, kind: 'note' })
  })

  it('split down, and move a tab into a new pane or the next one', async () => {
    arrange('a1,a2', 'a')
    await run('nav:new-pane-below')
    expect(shape()).toBe('a2/a1')
    expect(isOffered('nav:new-pane-right')).toBe(false)
    await run('nav:next-pane')
    expect(shape()).toBe('a2,a1')
    await run('view:split-down')
    expect(store().panes[1]?.under).toBe(true)
    expect(isOffered('view:split-down')).toBe(false)
  })

  it('have the keys a browser keeps only in the desktop app', () => {
    expect(command('nav:new-tab').shortcut).toBeUndefined()
    expect(command('nav:tab-1').shortcut).toBeUndefined()
    vi.stubGlobal('isTauri', true)
    expect(command('nav:new-tab').shortcut).toBe('Ctrl+T')
    expect(command('nav:tab-1').shortcut).toBe('Ctrl+1')
    expect(command('nav:last-tab').shortcut).toBe('Ctrl+9')
  })
})

describe('on a narrow screen', () => {
  it('the name of an item says why another window cannot be had, as nobody sees a title there', () => {
    narrow()
    arrange('a1', 'a')
    render(<Workspace />)
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    const item = screen.getByRole<HTMLButtonElement>('menuitem', { name: 'Open in new window (for vaults on a server)' })
    expect(item.disabled).toBe(true)
  })

  it('a button leads to the panes that are not shown', async () => {
    narrow()
    arrange('a1/b1 c1', 'a')
    render(<Workspace />)
    const next = (id: string): HTMLElement => within(paneEl(id)).getByRole('button', { name: /^Next pane/ })
    expect(next('a').getAttribute('aria-label')).toBe('Next pane. This is 1 of 3')
    fireEvent.click(next('a'))
    await waitFor(() => expect(store().activePaneId).toBe('b'))
    expect(columnEl('b').className).toContain('is-active')
    act(() => store().closePane('a'))
    act(() => store().closePane('c'))
    expect(screen.queryByRole('button', { name: /^Next pane/ })).toBeNull()
  })
})

describe('"to the right" with panes below each other', () => {
  it('is the next column for a file of the explorer', async () => {
    arrange('a1/b1 c1', 'a')
    render(<FileExplorer />)
    fireEvent.contextMenu(screen.getAllByRole('treeitem', { name: /^D/ })[0]!, { clientX: 1, clientY: 1 })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open to the right' }))
    expect(store().panes.map(({ tabs }) => tabs.map(({ path }) => path).join())).toEqual(['A.md', 'B.md', 'C.md,D.md'])
  })

  it('is a new column for a note made in a base, though two rows are full', async () => {
    await store().openVault(createMemoryVault({ 'A.md': 'a', 'B.base': 'views:\n  - type: table\n    name: All\n' }))
    arrange('a1/b1', 'a')
    render(<BaseView path="B.base" paneId="a" />)
    fireEvent.click(await screen.findByRole('button', { name: 'New' }))
    await waitFor(() => expect(store().panes.map(({ tabs, under }) => [tabs[0]!.path, under === true])).toEqual([['A.md', false], ['B.md', true], ['Untitled.md', false]]))
  })
})

describe('the strip of tabs', () => {
  const frame = (): Promise<void> => act(async () => void (await new Promise((done) => requestAnimationFrame(done))))
  const close = (id: string): HTMLElement => within(tabEl(id)).getByRole('button', { name: /^Close/ })

  it('leaves the focus in the pane that is used once a tab has gone with it', async () => {
    arrange('a1 b1,c1', 'b')
    render(<Workspace />)
    await screen.findByTestId('editor-B.md')
    close('b1').focus()
    fireEvent.click(close('b1'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('editor-C.md')))
    // The last one takes its pane along.
    close('c1').focus()
    fireEvent.click(close('c1'))
    expect(shape()).toBe('a1')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('editor-A.md')))
  })

  it('has it on the tab where the note would bring a keyboard up', async () => {
    narrow()
    arrange('b1,c1', 'b')
    render(<Workspace />)
    await screen.findByTestId('editor-B.md')
    close('b1').focus()
    fireEvent.click(close('b1'))
    await frame()
    expect(document.activeElement).toBe(tabEl('c1'))
  })

  it('leaves the focus alone where it is in something else', async () => {
    arrange('a1,b1', 'a')
    render(
      <>
        <input aria-label="Elsewhere" />
        <Workspace />
      </>,
    )
    screen.getByLabelText('Elsewhere').focus()
    fireEvent.click(close('b1'))
    await frame()
    expect(document.activeElement).toBe(screen.getByLabelText('Elsewhere'))
  })

  it('goes on to the next tab when one is closed with the keyboard', async () => {
    arrange('a1,b1,c1', 'a')
    render(<Workspace />)
    tabEl('a1').focus()
    fireEvent.keyDown(tabEl('a1'), { key: 'Delete' })
    await frame()
    expect(document.activeElement).toBe(tabEl('b1'))
    fireEvent.keyDown(tabEl('b1'), { key: 'Backspace' })
    await frame()
    expect(document.activeElement).toBe(tabEl('c1'))
  })

  it('has the tab in front in view', () => {
    const seen: string[] = []
    Element.prototype.scrollIntoView = function (this: HTMLElement) {
      if (this.dataset.tabId) seen.push(this.dataset.tabId)
      // As Chromium answers.
      return Promise.resolve() as unknown as void
    }
    try {
      arrange('a1,b1,c1', 'a')
      render(<Workspace />)
      act(() => store().setActiveTab('a', 'c1'))
      act(() => store().closeTab('a', 'c1'))
      expect(seen).toEqual(['a1', 'c1', 'b1'])
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it('gives up buttons before the names of the tabs', () => {
    // Beside each other on a desktop, and on phones of 390 and 320 with the ribbon.
    expect([tightnessOf(680, false, false), tightnessOf(334, true, false)]).toEqual([0, 1])
    expect([tightnessOf(700, true, true), tightnessOf(346, false, true), tightnessOf(346, true, true), tightnessOf(276, false, true)]).toEqual([0, 1, 1, 2])
  })

  it('has what it gave up in "More options"', () => {
    narrow()
    let tell = (_width: number): void => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
        tell = (width) => callback([{ contentRect: { width } }])
      }
      observe(): void {}
      disconnect(): void {}
    })
    arrange('a1', 'a')
    render(<Workspace />)
    const names = (): (string | null)[] => {
      fireEvent.click(screen.getByRole('button', { name: 'More options' }))
      const all = screen.getAllByRole('menuitem').map((item) => item.textContent)
      fireEvent.keyDown(document, { key: 'Escape' })
      return all
    }
    expect(names()[0]).toBe('New tab')
    act(() => tell(346))
    expect(names().slice(0, 3)).toEqual(['Back', 'Forward', 'New tab'])
    act(() => tell(276))
    expect(names().slice(0, 6)).toEqual(['Back', 'Forward', 'Edit view', 'Split view', 'Preview view', 'New tab'])
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Preview view' }))
    expect(store().activeTab()?.mode).toBe('preview')
  })
})
