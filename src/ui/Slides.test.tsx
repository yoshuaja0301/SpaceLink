import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, vi } from 'vitest'

import { buildIndex, emptyIndex } from '../core/graph/index'
import { makeNote, useAppStore } from '../state/store'
import type { AppState } from '../state/store'
import type { NotePath, Tab, VaultAdapter } from '../types'
import { registerEditor } from './editor/activeEditor'
import { Slides } from './Slides'

const PRISTINE = useAppStore.getState()

function seed(files: Record<NotePath, string>): void {
  const notes = new Map(Object.entries(files).map(([path, content]) => [path, makeNote(path, content, 1)]))
  useAppStore.setState({ notes, index: buildIndex(notes) })
}

const DECK = '---\ntitle: Talk\n---\n# One\n\n---\n\n## Two\n\n- [ ] do [[Other]]\n\n---\n\nThree[^1]\n\n[^1]: The why.\n'

const page = (): string => document.querySelector('.slides .markdown-preview')?.textContent ?? ''
const count = (): string => document.querySelector('.slides-count')?.textContent ?? ''
const press = (key: string, init = {}): void => void fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init })

const onClose = vi.fn()
const start = () => render(<Slides detail={{ path: 'Talk.md' }} onClose={onClose} />)

beforeEach(() => {
  onClose.mockReset()
  useAppStore.setState({ ...PRISTINE, notes: new Map(), index: emptyIndex(), adapter: null }, true)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('a note as slides', () => {
  it('goes through them by key, and no further than the ends', () => {
    seed({ 'Talk.md': DECK })
    start()
    expect([page().includes('One'), page().includes('Talk'), count()]).toEqual([true, false, '1 / 3'])
    press('ArrowLeft')
    expect(count()).toBe('1 / 3')
    press('ArrowRight')
    expect([page().includes('Two'), count()]).toEqual([true, '2 / 3'])
    press(' ')
    // The text of the footnote is of the slide with its number.
    expect([page().includes('The why.'), count()]).toEqual([true, '3 / 3'])
    press('PageDown')
    expect(count()).toBe('3 / 3')
    press('PageUp')
    expect(count()).toBe('2 / 3')
    press('End')
    expect(count()).toBe('3 / 3')
    press('Home')
    expect(count()).toBe('1 / 3')
    expect(document.querySelector('.slides [role="status"]')?.textContent).toBe('Slide 1 of 3')
    press('Escape')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('leaves the space bar to a button that has the focus, and keeps Tab inside', () => {
    seed({ 'Talk.md': DECK })
    start()
    const buttons = [...document.querySelectorAll<HTMLElement>('.slides-bar button')]
    buttons[1]!.focus()
    press(' ')
    expect(count()).toBe('1 / 3')
    buttons[2]!.focus()
    press('Tab')
    // "Previous slide" cannot be pressed on the first one; what comes first is in the text or the bar.
    expect(document.querySelector('.slides')!.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(buttons[2])
  })

  it('lets Tab go on from a field on the slide, and past what is not seen', () => {
    seed({ 'Talk.md': '# Head\n\nFind\n\n[[Other]]\n', 'Other.md': '' })
    start()
    const hidden = document.querySelector<HTMLElement>('.slides .heading-anchor')!
    hidden.checkVisibility = () => false
    // As in a base on the slide, which can be searched.
    const box = document.createElement('input')
    document.querySelector('.slides p')!.append(box)
    press('Tab')
    expect(document.activeElement).toBe(box)
    // The browser itself goes on to the link: jsdom does not.
    expect(fireEvent.keyDown(box, { key: 'Tab' })).toBe(true)
    fireEvent.keyDown(box, { key: 'Tab', shiftKey: true })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('End presentation')
    press('Tab')
    expect(document.activeElement).toBe(box)
  })

  it('leaves the keys to a cell of a base and to its menus', async () => {
    seed({ 'Talk.md': '```base\nviews:\n  - type: table\n    order: [file.name, status]\n```\n\n---\n\n# Two\n', 'B.md': '---\nstatus: open\n---\n' })
    const save = vi.fn()
    useAppStore.setState({ adapter: { writable: true } as VaultAdapter, changeNote: save })
    start()
    fireEvent.doubleClick(await screen.findByText('open', {}, { timeout: 5000 }))
    const field = document.querySelector<HTMLInputElement>('.base-field')!
    fireEvent.change(field, { target: { value: 'not this' } })
    press('Escape')
    await act(async () => {})
    expect(document.querySelector('.base-field')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^Filter/ }))
    const panel = document.querySelector<HTMLElement>('.base-panel')!
    act(() => panel.focus())
    press('ArrowRight')
    expect(count()).toBe('1 / 2')
    press('Escape')
    expect(document.querySelector('.base-panel')).toBeNull()
    expect(save).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    press('Escape')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('is over when something in it opens another note, and not when its own gets another name', async () => {
    const tab: Tab = { id: 't', kind: 'note', path: 'Talk.md', mode: 'preview', pinned: false } as Tab
    seed({ 'Talk.md': '# One\n', 'B.md': '# B\n' })
    useAppStore.setState({ panes: [{ id: 'p', tabs: [tab], activeTabId: 't' }], activePaneId: 'p' } as Partial<AppState>)
    start()
    act(() =>
      useAppStore.setState({ renamed: { from: 'Talk.md', to: 'Deck.md', seq: 1 }, panes: [{ id: 'p', tabs: [{ ...tab, path: 'Deck.md' }], activeTabId: 't' }] } as Partial<AppState>),
    )
    expect(onClose).not.toHaveBeenCalled()
    // As a base does, which follows its links itself.
    act(() => useAppStore.getState().openFile('B.md'))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('goes on with a click on the right half, back on the left, and follows a link', () => {
    const openLink = vi.fn(async () => {})
    seed({ 'Talk.md': DECK, 'Other.md': '' })
    useAppStore.setState({ openLink })
    start()
    const stage = document.querySelector<HTMLElement>('.slides-stage')!
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 1000 } as DOMRect)
    fireEvent.click(stage, { clientX: 900 })
    expect(count()).toBe('2 / 3')
    fireEvent.click(stage, { clientX: 100 })
    expect(count()).toBe('1 / 3')
    fireEvent.click(stage, { clientX: 900 })
    fireEvent.click(document.querySelector('.slides .internal-link')!, { clientX: 900 })
    expect(openLink).toHaveBeenCalledWith('Other', 'Talk.md', { newTab: false })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('goes on with a swipe', () => {
    seed({ 'Talk.md': DECK })
    start()
    const stage = document.querySelector('.slides-stage')!
    const touch = (type: string, clientX: number, clientY = 0): void =>
      void fireEvent(stage, Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY }), { pointerType: 'touch', isPrimary: true }))
    touch('pointerdown', 300)
    touch('pointerup', 200)
    expect(count()).toBe('2 / 3')
    touch('pointerdown', 300)
    touch('pointerup', 230, 200)
    expect(count()).toBe('2 / 3')
    touch('pointerdown', 200)
    touch('pointerup', 300)
    expect(count()).toBe('1 / 3')
  })

  it('shows what is changed in the note meanwhile', () => {
    seed({ 'Talk.md': DECK })
    start()
    press('End')
    act(() => seed({ 'Talk.md': '# One\n\n---\n\nNew words' }))
    expect([page().includes('New words'), count()]).toEqual([true, '2 / 2'])
  })

  it('begins at the slide of the cursor', () => {
    seed({ 'Talk.md': DECK })
    const tab: Tab = { id: 't', kind: 'note', path: 'Talk.md', mode: 'edit', pinned: false }
    useAppStore.setState({ panes: [{ id: 'p', tabs: [tab], activeTabId: 't' }], activePaneId: 'p' })
    const host = document.body.appendChild(document.createElement('div'))
    host.className = 'editor-host'
    host.dataset.path = 'Talk.md'
    const view = new EditorView({
      parent: host,
      state: EditorState.create({ doc: DECK, selection: { anchor: DECK.indexOf('do [[') } }),
    })
    registerEditor('p', view)
    start()
    expect(count()).toBe('2 / 3')
    registerEditor('p', null)
    view.destroy()
  })

  it('says why there is nothing to show', () => {
    seed({ 'Talk.md': '---\na: 1\n---\n\n' })
    start()
    expect(document.querySelector('.slides-empty')?.textContent).toBe('No slides: the note is empty.')
    act(() => seed({}))
    expect(document.querySelector('.slides-empty')?.textContent).toBe('This note is no longer in the vault.')
  })

  it('is full screen where that is allowed, and over when that is left', async () => {
    seed({ 'Talk.md': DECK })
    let full: Element | null = null
    const change = (to: Element | null) => async (): Promise<void> => {
      full = to
      document.dispatchEvent(new Event('fullscreenchange'))
    }
    const root = document.documentElement
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => full })
    root.requestFullscreen = change(root)
    document.exitFullscreen = change(null)
    const { unmount } = start()
    await act(async () => {})
    expect(full).toBe(root)
    unmount()
    expect([full, onClose.mock.calls.length]).toEqual([null, 0])

    start()
    await act(async () => {})
    await act(async () => void (await document.exitFullscreen()))
    expect(onClose).toHaveBeenCalledOnce()
    Object.assign(root, { requestFullscreen: undefined })
  })
})
