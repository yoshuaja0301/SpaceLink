/** What is said of due tasks, when, and only once. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import { TaskReminders } from './TaskReminders'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const at = (time: string): number => new Date(`2026-12-23T${time}:00`).getTime()
const task = (title: string, due: string, more = 'status: todo'): string => `---\ntype: task\n${more}\ndue: ${due}\n---\n# ${title}\n`
const said = (): (string | null)[] => screen.queryAllByRole('status').map((one) => one.querySelector('span')!.textContent)

async function start(files: Record<string, string>): Promise<void> {
  await store().openVault(createMemoryVault(files, { name: 'Test' }))
  await act(async () => void render(<TaskReminders />))
}
const pass = (time: string): void => act(() => void vi.advanceTimersByTime(at(time) - Date.now()))

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ now: at('09:00') })
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('at the start', () => {
  const FILES = {
    'A.md': task('A', '2026-12-20'),
    'B.md': task('B', '2026-12-22T10:00', 'status: todo\nowner: user'),
    'C.md': task('For an AI', '2026-12-20', 'status: todo\nowner: Claude'),
    'D.md': task('Done', '2026-12-20', 'status: done'),
    'E.md': '- [ ] Box (due 2026-12-21)\n- [ ] Later (due 2026-12-25)\n- [ ] Never\n',
  }

  it('says once a day how many are overdue: those of the person, of anyone, and checkboxes', async () => {
    await start(FILES)
    expect(said()).toEqual(['3 tasks are overdue.'])
    fireEvent.click(screen.getByRole('button', { name: 'Open tasks' }))
    expect(store().activeTab()?.kind).toBe('tasks')
    expect(said()).toEqual([])
    cleanup()
    await start(FILES)
    expect(said()).toEqual([])
    cleanup()
    vi.setSystemTime(at('09:00') + 24 * 3_600_000)
    await start(FILES)
    expect(said()).toEqual(['3 tasks are overdue.'])
  })

  it('goes when the person opens the board by another way, but not what comes while they look at it', async () => {
    const more = Object.fromEntries(['P', 'Q', 'R', 'S'].map((name) => [`${name}.md`, task(name, '2026-12-23T10:00')]))
    await start({ 'A.md': task('A', '2026-12-20'), ...more })
    expect(said()).toEqual(['1 task is overdue.'])
    act(() => store().openView('tasks'))
    expect(said()).toEqual([])
    pass('10:00')
    expect(said()).toEqual(['4 tasks are due now.'])
    expect(screen.queryByRole('button', { name: 'Open tasks' })).toBeNull()
  })

  it('says nothing when it is turned off, and takes away what was said', async () => {
    await start({ 'A.md': task('A', '2026-12-20') })
    expect(said()).toEqual(['1 task is overdue.'])
    act(() => store().updateSettings({ taskReminders: false }))
    expect(said()).toEqual([])
  })
})

describe('when a time comes', () => {
  it('says it at that minute, once, and leads there', async () => {
    const files = { 'A.md': task('Call Ann', '2026-12-23T14:30'), 'B.md': task('Whole day', '2026-12-23') }
    await start(files)
    pass('14:29')
    expect(said()).toEqual([])
    pass('14:30')
    expect(said()).toEqual(['Due now: Call Ann'])
    // It stays until it is seen: whoever is reminded may be away.
    pass('16:00')
    expect(said()).toEqual(['Due now: Call Ann'])
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(store().activeNote()?.path).toBe('A.md')
    cleanup()
    localStorage.setItem('unrelated', '1')
    await start(files)
    expect(said().join()).not.toContain('Call Ann')
  })

  it('says it of a task that came while the page was open, and of a new date', async () => {
    await start({ 'A.md': task('A', '2026-12-23T10:00') })
    pass('10:00')
    expect(said()).toEqual(['Due now: A'])
    await act(async () => void (await store().changeNote('A.md', (now) => now.replace('10:00', '11:00'))))
    expect(said()).toEqual([])
    pass('11:00')
    expect(said()).toEqual(['Due now: A'])
    await act(async () => void (await store().createNote('B.md', '- [ ] Box (due 2026-12-23 11:20)')))
    pass('11:20')
    expect(said()).toEqual(['Due now: A', 'Due now: Box (due 2026-12-23 11:20)'])
    await act(async () => void (await store().changeNote('A.md', (now) => now.replace('todo', 'done'))))
    expect(said()).toEqual(['Due now: Box (due 2026-12-23 11:20)'])
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' }))
    expect(said()).toEqual([])
  })

  it('is told by the page being looked at again when the timer slept', async () => {
    await start({ 'A.md': task('A', '2026-12-23T10:00') })
    vi.setSystemTime(at('12:00'))
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(said()).toEqual(['Due now: A'])
  })

  it('says many at once as one', async () => {
    await start(Object.fromEntries(['A', 'B', 'C', 'D'].map((name) => [`${name}.md`, task(name, '2026-12-23T10:00')])))
    pass('10:00')
    expect(said()).toEqual(['4 tasks are due now.'])
  })

  it('goes on with the overdue ones when the day turns', async () => {
    await start({ 'A.md': task('Whole day', '2026-12-23') })
    act(() => void vi.advanceTimersByTime(15 * 3_600_000))
    expect(said()).toEqual(['1 task is overdue.'])
  })
})

describe('notifications of the system', () => {
  it('are shown only when they are turned on and allowed', async () => {
    const shown: string[] = []
    class Notification {
      static permission = 'granted'
      onclick: (() => void) | null = null
      constructor(_title: string, { body }: { body: string }) {
        shown.push(body)
      }
      close(): void {}
    }
    vi.stubGlobal('Notification', Notification)
    vi.stubGlobal('isSecureContext', true)
    await start({ 'A.md': task('A', '2026-12-23T10:00'), 'B.md': task('B', '2026-12-23T11:00') })
    pass('10:00')
    expect(shown).toEqual([])
    store().updateSettings({ taskNotifications: true })
    pass('11:00')
    expect(shown).toEqual(['Due now: B'])
    expect(said()).toEqual(['Due now: A', 'Due now: B'])
  })
})

describe('while somebody types', () => {
  // The browser may give React many letters with no pause between them. A state
  // set after each is one more update inside the last, and after fifty of those
  // React throws at whoever was typing.
  it.each([true, false])('asks for no update of its own after each letter, with reminders %s', async (taskReminders) => {
    await store().openVault(createMemoryVault({ 'A.md': '# A\n- [ ] Box (due 2027-01-01)\n' }, { name: 'Test' }))
    store().updateSettings({ taskReminders })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    const root = createRoot(document.createElement('div'))
    flushSync(() => root.render(<TaskReminders />))
    const problems = vi.spyOn(console, 'error').mockImplementation(() => {})
    let text = '# A\n- [ ] Box (due 2027-01-01)\n'
    for (let i = 0; i < 200; i += 1) {
      text += 'x'
      flushSync(() => store().setNoteContent('A.md', text))
    }
    expect(problems).not.toHaveBeenCalled()
    root.unmount()
  })
})
