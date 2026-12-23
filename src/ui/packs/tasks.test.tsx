/** What the tasks add to the shell: a button with a number, a word in the status bar, and two commands. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import { Ribbon } from '../Ribbon'
import { StatusBar } from '../StatusBar'
import { tasks } from './tasks'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const task = (properties: string): string => `---\ntype: task\n${properties}\n---\n`

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the tasks in the shell', () => {
  it('say how many need the person, and lead to the board', async () => {
    await store().openVault(createMemoryVault({ 'A.md': task('status: waiting'), 'B.md': task('status: todo\nowner: user') }))
    render(
      <>
        <Ribbon onOpenSettings={() => {}} />
        <StatusBar />
      </>,
    )
    const button = screen.getByRole('button', { name: 'Tasks, 2 need you' })
    expect(button.querySelector('.ribbon-badge')?.textContent).toBe('2')
    expect(screen.getByText('2 tasks need you')).toBeTruthy()
    fireEvent.click(button)
    expect(store().activeTab()?.kind).toBe('tasks')
    await act(async () => void (await store().changeNote('A.md', (now) => now.replace('waiting', 'todo'))))
    expect(screen.getByRole('button', { name: 'Tasks, 1 needs you' })).toBeTruthy()
    expect(screen.getByText('1 task needs you')).toBeTruthy()
    await act(async () => void (await store().changeNote('B.md', (now) => now.replace('todo', 'done'))))
    expect(screen.getByRole('button', { name: 'Tasks' }).querySelector('.ribbon-badge')).toBeNull()
    expect(screen.queryByText(/needs? you/)).toBeNull()
  })

  it('count what the person is doing once it is overdue, without a change of the vault', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T09:00:00').getTime() })
    await store().openVault(createMemoryVault({ 'A.md': task('status: doing\nclaimed_by: User\ndue: 2026-12-23T12:00') }))
    render(<Ribbon onOpenSettings={() => {}} />)
    expect(screen.getByRole('button', { name: 'Tasks' })).toBeTruthy()
    act(() => void vi.advanceTimersByTime(3 * 3_600_000))
    expect(screen.getByRole('button', { name: 'Tasks, 1 needs you' })).toBeTruthy()
  })

  it('have commands, and none to make a task where nothing can be written', async () => {
    const enabled = (): string[] => tasks.commands!({} as never).filter((one) => one.enabled!()).map((one) => one.title)
    expect(enabled()).toEqual([])
    await store().openVault(createMemoryVault({}, { writable: false }))
    expect(enabled()).toEqual(['Open tasks'])
    await store().openVault(createMemoryVault({}))
    expect(enabled()).toEqual(['Open tasks', 'New task'])
  })
})
