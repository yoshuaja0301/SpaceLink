import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undo } from '@codemirror/commands'
import { afterEach, beforeEach, vi } from 'vitest'

import { buildIndex, emptyIndex } from '../core/graph/index'
import { createMemoryVault } from '../core/vault/memoryVault'
import { makeNote, useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { registerEditor } from './editor/activeEditor'
import { OutlinePanel } from './OutlinePanel'

const PRISTINE = useAppStore.getState()
const TEXT = '# Guide\n\n## Setup\n\nHow.\n\n### Details\n\n## Usage\n\nUse it.\n\n## End\n'

const text = (): string => useAppStore.getState().notes.get('Guide.md')!.content
const rows = (): string[] => [...document.querySelectorAll('.outline-item')].map((item) => item.textContent!)
const row = (name: string): HTMLElement => [...document.querySelectorAll<HTMLElement>('.outline-item')].find((item) => item.textContent === name)!
const status = (): string => document.querySelector('.outline-panel [role="status"]')?.textContent ?? ''

async function start(content = TEXT, adapter: VaultAdapter = createMemoryVault({ 'Guide.md': content })): Promise<void> {
  const notes = new Map([['Guide.md', makeNote('Guide.md', content, 1)]])
  const tab = { id: 't', kind: 'note', path: 'Guide.md', mode: 'edit', pinned: false } as const
  useAppStore.setState({ notes, index: buildIndex(notes), adapter, panes: [{ id: 'p', tabs: [tab], activeTabId: 't' }], activePaneId: 'p' })
  render(<OutlinePanel path="Guide.md" />)
  await act(async () => void (await import('./OutlineTools')))
}

beforeEach(() => useAppStore.setState({ ...PRISTINE, notes: new Map(), index: emptyIndex(), toasts: [] }, true))
afterEach(() => {
  cleanup()
  registerEditor('p', null)
  vi.restoreAllMocks()
})

describe('moving a section', () => {
  it('goes with Alt and the arrows, with what is under it, and keeps the focus', async () => {
    await start()
    row('Setup').focus()
    fireEvent.keyDown(row('Setup'), { key: 'ArrowDown', altKey: true })
    expect(rows()).toEqual(['Guide', 'Usage', 'Setup', 'Details', 'End'])
    expect(text()).toBe('# Guide\n\n## Usage\n\nUse it.\n\n## Setup\n\nHow.\n\n### Details\n\n## End\n')
    expect(document.activeElement).toBe(row('Setup'))
    expect(status()).toBe('"Setup" is moved down.')
    fireEvent.keyDown(row('Setup'), { key: 'ArrowUp', altKey: true })
    expect(text()).toBe(TEXT)
    fireEvent.keyDown(row('Setup'), { key: 'ArrowUp', altKey: true })
    expect(status()).toBe('"Setup" is first there already.')
    expect(text()).toBe(TEXT)
  })

  it('goes from the menu', async () => {
    await start()
    fireEvent.click(screen.getByRole('button', { name: 'Move End' }))
    expect(screen.getByRole('menuitem', { name: 'Move down' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }))
    expect(rows()).toEqual(['Guide', 'Setup', 'Details', 'End', 'Usage'])
    expect(document.activeElement).toBe(row('End'))
  })

  it('is dragged to where it may go, and nowhere else', async () => {
    await start()
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    const place = (name: string): HTMLElement => row(name).parentElement!
    // Every row is 0 px high at the top here: below that is its lower half. The
    // drag events of jsdom have no place.
    const over = (name: string, clientY: number): boolean => {
      const event = createEvent.dragOver(place(name), { dataTransfer })
      Object.defineProperty(event, 'clientY', { value: clientY })
      return fireEvent(place(name), event)
    }
    fireEvent.dragStart(place('End'), { dataTransfer })
    expect(dataTransfer.setData.mock.calls.map(([type]) => type)).toEqual(['application/x-spacelink-section'])
    // Under "Setup" it would be another section than it is.
    expect(over('Details', -1)).toBe(true)
    expect(over('Setup', -1)).toBe(false)
    expect(place('Setup').className).toContain('is-before')
    fireEvent.drop(place('Setup'), { dataTransfer })
    expect(rows()).toEqual(['Guide', 'End', 'Setup', 'Details', 'Usage'])

    fireEvent.dragStart(place('End'), { dataTransfer })
    over('Usage', 1)
    expect(place('Usage').className).toContain('is-after')
    fireEvent.drop(place('Usage'), { dataTransfer })
    expect(rows()).toEqual(['Guide', 'Setup', 'Details', 'Usage', 'End'])
  })

  it('is one step to undo in the editor', async () => {
    const host = document.body.appendChild(document.createElement('div'))
    host.className = 'editor-host'
    host.dataset.path = 'Guide.md'
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: TEXT,
        extensions: [
          history(),
          EditorView.updateListener.of(({ docChanged, state }) => {
            if (docChanged) useAppStore.getState().setNoteContent('Guide.md', state.doc.toString())
          }),
        ],
      }),
    })
    registerEditor('p', view)
    await start()
    act(() => void fireEvent.keyDown(row('Usage'), { key: 'ArrowUp', altKey: true }))
    expect(rows()).toEqual(['Guide', 'Usage', 'Setup', 'Details', 'End'])
    act(() => void undo(view))
    expect(text()).toBe(TEXT)
    view.destroy()
    host.remove()
  })

  it('is not there where the note cannot be changed', async () => {
    await start(TEXT, createMemoryVault({ 'Guide.md': TEXT }, { writable: false }))
    expect(screen.queryByRole('button', { name: 'Move End' })).toBeNull()
    fireEvent.keyDown(row('Usage'), { key: 'ArrowUp', altKey: true })
    expect(text()).toBe(TEXT)
    cleanup()
    await start(TEXT, { ...createMemoryVault({ 'Guide.md': TEXT }), accessOf: () => 'read' })
    expect(screen.queryByRole('button', { name: 'Move End' })).toBeNull()
  })
})

describe('the footnotes', () => {
  const NOTE = '# Guide\n\nOne[^a], two[^gone].\n\n[^a]: The *first*.\n[^b]: Nobody asks.\n'
  const list = (): string[][] =>
    [...document.querySelectorAll('.outline-footnote')].map((one) => [...one.children].map((part) => part.textContent!))

  it('are listed, with what is wrong with them', async () => {
    await start(NOTE)
    expect(list()).toEqual([
      ['1', 'The first.'],
      ['gone', '', 'No text'],
      ['b', 'Nobody asks.', 'No mark in the note'],
    ])
    expect(rows()).toEqual(['Guide'])
  })

  it('lead to their line', async () => {
    await start(NOTE)
    const heard: unknown[] = []
    const listen = (event: Event): void => void heard.push((event as CustomEvent).detail)
    window.addEventListener('spacelink:reveal-line', listen)
    for (const one of document.querySelectorAll('.outline-footnote')) fireEvent.click(one)
    window.removeEventListener('spacelink:reveal-line', listen)
    expect(heard).toEqual([4, 2, 5].map((line) => ({ path: 'Guide.md', line })))
  })

  it('have no place of their own in a note without', async () => {
    await start()
    expect(screen.queryByText('Footnotes')).toBeNull()
  })
})
