/** Whether the history works, and what is promised before something is deleted. */
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { HistoryNews, HistoryState, VaultHistory } from '../types'
import { useCommands } from './commands'
import { FileExplorer } from './FileExplorer'
import { NoteInfo } from './NoteInfo'
import { changes } from './packs/changes'
import { sizeOf, undoSentence } from './useHistory'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

let state: HistoryState
let tell: (news: HistoryNews | null) => void
const check = vi.fn(async () => state)

/** A vault with a history that says what the test makes it say. */
async function openWith(files: Record<string, string>, history = true): Promise<void> {
  const adapter = createMemoryVault(files)
  if (history) {
    const value = {
      get state() {
        return state
      },
      check,
      list: async () => ({ entries: [], next: null }),
      watch(listener: typeof tell) {
        tell = listener
        return () => {}
      },
    } as unknown as VaultHistory
    Object.assign(adapter, { history: value })
  }
  await store().openVault(adapter)
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  state = { working: true, days: 90 }
  check.mockClear()
})
afterEach(cleanup)

const BACK = 'You can bring it back from the history.'
const GONE = 'This cannot be undone.'

describe('undoSentence', () => {
  it('promises only what the history keeps', async () => {
    await openWith({ 'Plan.md': 'x' })
    expect(undoSentence(0)).toBe(BACK)
    expect(undoSentence(8 * 1024 * 1024)).toBe(BACK)
    expect(undoSentence(100, true)).toBe('You can bring them back from the history.')
    expect(undoSentence(8 * 1024 * 1024 + 1)).toBe(GONE)
    expect(undoSentence(undefined)).toBe(GONE)
    state = { working: false, days: 90 }
    expect(undoSentence(1)).toBe(GONE)
    await openWith({ 'Plan.md': 'x' }, false)
    expect(undoSentence(1)).toBe(GONE)
  })

  it('counts the bytes of a note near the limit, and knows when it does not know', async () => {
    const characters = 'é'.repeat(4.5 * 1024 * 1024)
    await openWith({ 'Big.md': characters })
    expect(sizeOf('Big.md')).toBe(9 * 1024 * 1024)
    useAppStore.setState({ attachments: [{ path: 'new.png', size: 0, mtime: 0 }] as never })
    expect(sizeOf('new.png')).toBeUndefined()
    expect(sizeOf('nowhere.png')).toBeUndefined()
  })
})

describe('the question before a note is deleted', () => {
  it('ends with it, from the command', async () => {
    await openWith({ 'Plan.md': 'x' })
    store().openPath('Plan.md')
    void renderHook(() => useCommands()).result.current.find((command) => command.id === 'file:delete')!.run()
    await waitFor(() => expect(store().dialog).toMatchObject({ title: 'Delete "Plan"?', message: BACK }))
    act(() => store().resolveDialog(false))
    expect(store().notes.has('Plan.md')).toBe(true)
  })

  it('ends with it in the file explorer, for a note and for a folder', async () => {
    await openWith({ 'Plan.md': 'x', 'Work/A.md': 'a', 'Work/B.md': 'b' })
    render(<FileExplorer />)
    const ask = (path: string): string => {
      const row = document.querySelector<HTMLElement>(`[data-path="${path}"]`)!
      act(() => row.focus())
      act(() => void row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })))
      return document.querySelector('.nav-confirm-after')?.textContent ?? ''
    }
    expect(ask('Plan.md')).toBe(BACK)
    expect(ask('Work')).toBe('You can bring them back from the history.')
  })
})

describe('the ways in', () => {
  it('are there only for a vault with a history', async () => {
    await openWith({ 'Plan.md': 'x' }, false)
    store().openPath('Plan.md')
    expect(changes.commands!({} as never).filter((command) => command.enabled!())).toEqual([])
    expect(changes.fileMenu!({ path: 'Plan.md' } as never)).toEqual([])
    const { unmount } = render(<NoteInfo path="Plan.md" />)
    expect(screen.queryByRole('button', { name: 'Show history' })).toBeNull()
    unmount()

    await openWith({ 'Plan.md': 'x' })
    store().openPath('Plan.md')
    expect(changes.commands!({} as never).filter((command) => command.enabled!()).map((command) => command.title)).toEqual([
      'Open changes',
      "Show this note's history",
      'Undo the last AI change to this note',
      'Undo everything an AI did…',
      'Show deleted notes',
    ])
    expect(changes.fileMenu!({ path: 'Plan.md' } as never).map((item) => item.label)).toEqual(['Show history'])
    render(<NoteInfo path="Plan.md" />)
    expect(screen.getByRole('button', { name: 'Show history' })).toBeTruthy()
    // No note on the screen: the Changes tab, for that file alone.
    changes.fileMenu!({ path: 'photo.png' } as never)[0]!.onSelect!()
    expect(store().changesFocus).toMatchObject({ path: 'photo.png' })
  })

  it('say that the history is off as soon as the server does', async () => {
    await openWith({ 'Plan.md': 'x' })
    function Shell() {
      const status = changes.useStatus!()
      const Background = changes.background!
      return (
        <>
          <Background />
          {status?.map((item) => <span key={item.text} title={item.title}>{item.text}</span>)}
        </>
      )
    }
    render(<Shell />)
    expect(screen.queryByText('History is off')).toBeNull()
    state = { working: false, days: 90, problem: 'The disk is full.' }
    act(() => tell({ id: '1' } as HistoryNews))
    expect(check).not.toHaveBeenCalled()
    act(() => tell(null))
    expect((await screen.findByText('History is off')).title).toBe('The disk is full.')
    state = { working: true, days: 90 }
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    await waitFor(() => expect(screen.queryByText('History is off')).toBeNull())
  })
})
