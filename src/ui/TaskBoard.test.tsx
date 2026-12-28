/// <reference types="node" />
/** The board as a person uses it: with a mouse, with keys alone, and while an AI app changes the same tasks. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import { DialogHost } from './DialogHost'
import { TaskBoard } from './TaskBoard'
import { tasks as pack } from './packs/tasks'
import { showTask } from './showTask'
import { startTestServer } from './testing/syncServer'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const text = (path: string): string => store().notes.get(path)!.content
const toasts = (): string[] => store().toasts.map((toast) => toast.message)

const day = (days: number): string => {
  const at = new Date()
  at.setDate(at.getDate() + days)
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
}
const LATER = '2099-12-30T18:05:00Z'
const task = (properties: string, title: string, body = ''): string =>
  `---\ntype: task\n${properties}\n---\n# ${title}\n${body}`
const DOING = `status: doing\nclaimed_by: Claude Code\nclaimed_until: ${LATER}\nclaim: c0000001`

const FILES: Record<string, string> = {
  'Memory/Tasks/Logo.md': task('status: waiting\nowner: Claude', 'Choose a logo', '\n## Log\n\n- 2026-12-20 10:00 (Claude Code): Question: Blue or green?\n'),
  'Memory/Tasks/Pay.md': task('status: todo\nowner: user\nproject: House\ndue: 2020-01-02\npriority: high', 'Pay the bill'),
  'Memory/Tasks/Buy.md': task('status: todo', 'Buy the domain'),
  'Memory/Tasks/Move.md': task('status: todo\nowner: Codex\nneeds: "[[Buy]]"', 'Move the site', '\n- [x] one\n- [ ] two\n'),
  'Memory/Tasks/Write.md': task(DOING, 'Write the text'),
  'Memory/Tasks/Old.md': task('status: done\nclaimed_by: Claude Code', 'Old thing', '\n## Log\n\n- 2020-01-01 10:00 (Claude Code): Done.\n'),
  'Memory/Tasks/New.md': task('status: done\nclaimed_by: Codex', 'New thing', `\n## Log\n\n- ${day(-1)} 10:00 (Codex): Done.\n`),
  'House.md': '# House\n\n- [ ] Call the bank (due 2020-01-02)\n- [ ] Water the plants\n',
}

const Background = pack.background!
async function open(files = FILES, writable = true): Promise<void> {
  await store().openVault(createMemoryVault(files, { name: 'Test vault', writable }))
  store().openView('tasks')
  render(
    <>
      <TaskBoard />
      <Background />
      <DialogHost />
    </>,
  )
}
const column = (name: string): HTMLElement => screen.getByRole('region', { name: new RegExp(`^${name}`) })
const card = (name: string, title: string): HTMLElement => {
  const found = within(column(name)).getByRole('button', { name: title }).closest('li')
  return found!
}
const title = (name: string): HTMLElement => screen.getByRole('button', { name })
const menu = (name: string): string[] => {
  fireEvent.click(title(`More actions for "${name}"`))
  return screen.getAllByRole('menuitem').map((item) => item.textContent!)
}
const choose = (name: string, item: string): void => {
  menu(name)
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}
const press = (key: string): void => void fireEvent.keyDown(document.activeElement!, { key })
const focused = (): string | null => document.activeElement!.textContent

const narrow = (): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('800px'), media: query, addEventListener() {}, removeEventListener() {} }))
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  useAppStore.setState(PRISTINE, true)
  store().updateSettings({ taskReminders: false })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('what the board shows', () => {
  it('puts every task in its column, and says how it stands', async () => {
    await open()
    expect(column('Needs you').querySelector('h2')!.textContent).toBe('Needs you 2')
    const asked = card('Needs you', 'Choose a logo')
    expect(asked.textContent).toContain('Claude Code asks')
    expect(within(asked).getByText('Blue or green?')).toBeTruthy()
    const pay = card('Needs you', 'Pay the bill').textContent
    expect(pay).toContain('overdue')
    expect(pay).toContain('due 2 Jan 2020')
    expect(pay).toContain('high')
    expect(pay).toContain('for you')
    // What cannot be started yet comes last.
    expect([...column('To do').querySelectorAll('.task-title')].map((one) => one.textContent)).toEqual(['Buy the domain', 'Move the site'])
    const move = card('To do', 'Move the site').textContent
    expect(move).toContain('for Codex')
    expect(move).toContain('waits for "Buy the domain"')
    expect(move).toContain('1 of 2 steps')
    expect(card('Doing', 'Write the text').textContent).toMatch(/Claude Code, until 3\d Dec 2099 \d\d:\d\d/)
    expect(card('Done', 'New thing').textContent).toContain('done yesterday by Codex')
  })

  it('never calls somebody else like the reader', async () => {
    const files = {
      'T/A.md': task(DOING.replace('Claude Code', 'User'), 'A'),
      'T/B.md': task(DOING.replace('Claude Code', 'You'), 'B'),
      'T/C.md': task('status: todo\nowner: You', 'C'),
      'T/D.md': task('status: doing\nclaimed_by: User', 'D'),
      'T/E.md': task('status: waiting', 'E', '\n## Log\n\n- 2026-12-20 10:00 (You): Question: Blue or green?\n'),
      'T/F.md': task(`status: done\nclaimed_by: You`, 'F', `\n## Log\n\n- ${day(-1)} 10:00 (You): Done.\n`),
    }
    await open(files)
    expect(card('Doing', 'A').textContent).toContain('User (an AI), until')
    expect(card('Doing', 'B').textContent).toContain('You (an AI), until')
    expect(card('To do', 'C').textContent).toContain('for You (somebody else)')
    expect(card('Doing', 'D').querySelector('.task-at-it')!.textContent).toBe('you')
    expect(card('Needs you', 'E').textContent).toContain('You (somebody else) asks')
    expect(card('Done', 'F').textContent).toContain('by You (somebody else)')
    expect(within(screen.getByRole('combobox', { name: 'For' })).getAllByRole('option').map((one) => one.textContent)).toEqual(['Everyone', 'Me', 'You (somebody else)'])
    // What an AI took under the name of the reader is not what the reader does.
    fireEvent.change(screen.getByRole('combobox', { name: 'For' }), { target: { value: 'me' } })
    expect(column('Doing').textContent).toContain('D')
    expect(within(column('Doing')).queryByRole('button', { name: 'A' })).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: 'For' }), { target: { value: '' } })
    choose('B', 'Take back from You (an AI)')
    expect((await screen.findByRole('dialog')).textContent).toContain('Take "B" back from You (an AI)?')
  })

  it('shows what was done long ago when it is asked for', async () => {
    await open()
    expect(within(column('Done')).queryByText('Old thing')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show older' }))
    expect(card('Done', 'Old thing')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull()
  })

  it('says that a claim has ended, and that a needed task was cancelled or is none', async () => {
    await open({
      'T/A.md': task('status: doing\nclaimed_by: Codex\nclaimed_until: 2020-01-02T18:05:00Z\nclaim: c1', 'A'),
      'T/B.md': task('status: cancelled', 'B', `\n## Log\n\n- ${day(0)} 10:00 (User): Cancelled.\n`),
      'T/C.md': task('status: todo\nneeds:\n  - "[[B]]"\n  - "[[Nowhere]]"', 'C'),
      'T/D.md': task('status: todo\nneeds: "[[D]]"', 'D'),
    })
    expect(card('Doing', 'A').textContent).toMatch(/Codex, claim ended \d+ Jan 2020 \d\d:\d\d/)
    expect(card('To do', 'C').textContent).toContain('waits for "B", which was cancelled')
    expect(card('To do', 'C').textContent).toContain('needs "Nowhere", which is no task')
    expect(card('To do', 'D').textContent).toContain('waits for itself: "D", "D"')
    expect(card('Done', 'B').textContent).toContain('cancelled today')
  })

  it('filters by words and by who it is for', async () => {
    await open()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter' }), { target: { value: 'house' } })
    expect([...document.querySelectorAll('.task-title')].map((one) => one.textContent)).toEqual(['Pay the bill'])
    expect(within(column('Doing')).getByText('No task matches.')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter' }), { target: { value: '' } })
    const who = screen.getByRole('combobox', { name: 'For' })
    expect(within(who).getAllByRole('option').map((one) => one.textContent)).toEqual(['Everyone', 'Me', 'Claude', 'Claude Code', 'Codex'])
    fireEvent.change(who, { target: { value: 'me' } })
    expect([...document.querySelectorAll('.task-title')].map((one) => one.textContent)).toEqual(['Pay the bill', 'Choose a logo'])
    fireEvent.change(who, { target: { value: 'Codex' } })
    expect([...document.querySelectorAll('.task-title')].map((one) => one.textContent)).toEqual(['Move the site', 'New thing'])
  })

  it('says what to do when there is no task, and that a vault is read-only', async () => {
    await open({ 'A.md': 'a' }, false)
    expect(screen.getByText('No tasks yet. Make one here, or ask an AI app that is connected to SpaceLink to make one.')).toBeTruthy()
    expect(screen.getByText('This vault is read-only.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'New task' }) as HTMLButtonElement).disabled).toBe(true)
    cleanup()
    await open(FILES, false)
    expect(screen.queryByRole('button', { name: /^More actions/ })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Your answer' })).toBeNull()
    title('Pay the bill').focus()
    press('d')
    expect(screen.queryByRole('textbox', { name: 'What came of it?' })).toBeNull()
  })

  it('leads from a project to its note, and from a title to the task', async () => {
    await open()
    fireEvent.click(within(card('Needs you', 'Pay the bill')).getByRole('button', { name: 'House' }))
    expect(store().activeNote()?.path).toBe('House.md')
    act(() => store().openView('tasks'))
    fireEvent.click(title('Pay the bill'))
    expect(store().activeNote()?.path).toBe('Memory/Tasks/Pay.md')
  })
})

describe('what the person does', () => {
  it('sends an answer, and keeps what was typed until it is saved', async () => {
    await open()
    const field = () => screen.getByRole('textbox', { name: 'Your answer' }) as HTMLTextAreaElement
    fireEvent.change(field(), { target: { value: 'Green, on ' } })
    // The tab is closed, and opened again.
    cleanup()
    await act(async () => void render(<TaskBoard />))
    expect(field().value).toBe('Green, on ')
    fireEvent.change(field(), { target: { value: 'Green, on the door' } })

    const { changeNote } = store()
    useAppStore.setState({ changeNote: async () => 'failed' })
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    await act(async () => {})
    expect(field().value).toBe('Green, on the door')
    useAppStore.setState({ changeNote })
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    await waitFor(() => expect(card('To do', 'Choose a logo')).toBeTruthy())
    expect(text('Memory/Tasks/Logo.md')).toMatch(/\(User\): Answer: Green, on the door\n$/)
    expect(sessionStorage.length).toBe(0)
    expect(screen.getByRole('status').textContent).toBe('Your answer to "Choose a logo" is saved.')
  })

  it('is sent once, and what was typed while it was being saved stays', async () => {
    await open()
    const { changeNote } = store()
    let go = (): void => {}
    let times = 0
    useAppStore.setState({ changeNote: (...given) => new Promise((done) => ((times += 1), (go = () => done(changeNote(...given))))) })
    const field = () => screen.getByRole('textbox', { name: 'Your answer' }) as HTMLTextAreaElement
    fireEvent.change(field(), { target: { value: 'Green' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true })
    expect(times).toBe(1)
    fireEvent.change(field(), { target: { value: 'Green, no: blue' } })
    await act(async () => go())
    await waitFor(() => expect(card('To do', 'Choose a logo')).toBeTruthy())
    expect(text('Memory/Tasks/Logo.md')).toMatch(/Answer: Green\n$/)
    expect(field().value).toBe('Green, no: blue')
    expect(toasts()).toEqual([])
  })

  it.each([['answer', 'Your answer'], ['result', 'What came of it?']])('leaves whoever types the %s at it when an AI renames the task', async (_, label) => {
    await open()
    if (label !== 'Your answer') {
      fireEvent.click(title('More actions for "Choose a logo"'))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as done…' }))
    }
    const field = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: label })
    act(() => field().focus())
    fireEvent.change(field(), { target: { value: 'Green, as' } })
    const before = field()
    await store().adapter!.rename('Memory/Tasks/Logo.md', 'Memory/Tasks/Sign.md')
    await act(() => store().applyVaultChange({ type: 'rename', from: 'Memory/Tasks/Logo.md', to: 'Memory/Tasks/Sign.md' }))
    expect(field()).toBe(before)
    expect(document.activeElement).toBe(before)
    fireEvent.change(field(), { target: { value: 'Green, as the door' } })
    fireEvent.click(screen.getByRole('button', { name: label === 'Your answer' ? 'Send answer' : 'Mark as done' }))
    await waitFor(() => expect(text('Memory/Tasks/Sign.md')).toContain('Green, as the door'))
  })

  it('keeps a half typed answer in sight when the task moves, is renamed or goes', async () => {
    await open()
    const field = () => screen.getByRole('textbox', { name: 'Your answer' }) as HTMLTextAreaElement
    fireEvent.change(field(), { target: { value: 'Half' } })
    await act(async () => void (await store().renameNote('Memory/Tasks/Logo.md', 'Memory/Tasks/Sign.md')))
    expect(field().value).toBe('Half')
    // Another device has answered.
    await act(async () => void (await store().changeNote('Memory/Tasks/Sign.md', (now) => now.replace('waiting', 'todo'))))
    const moved = card('To do', 'Choose a logo')
    expect(moved.textContent).toContain('It does not wait for an answer any more. What you typed is still here.')
    expect(field().value).toBe('Half')
    await act(async () => void (await store().deleteNote('Memory/Tasks/Sign.md')))
    const lost = screen.getByRole('region', { name: 'What you typed for "Choose a logo"' })
    expect(within(lost).getByText('Half')).toBeTruthy()
    fireEvent.click(within(lost).getByRole('button', { name: 'Discard' }))
    expect(screen.queryByText('Half')).toBeNull()
  })

  it('offers only what applies', async () => {
    await open()
    const shown = (name: string): string[] => {
      const items = menu(name)
      fireEvent.keyDown(document, { key: 'Escape' })
      return items
    }
    expect(shown('Buy the domain')).toEqual(['Take it', 'Mark as done…', 'Edit…', 'Cancel task', 'Delete…'])
    expect(shown('Write the text')).toEqual(['Take it', 'Mark as done…', 'Take back from Claude Code', 'Edit…', 'Cancel task', 'Delete…'])
    expect(shown('New thing')).toEqual(['Reopen', 'Edit…', 'Delete…'])
    choose('Buy the domain', 'Take it')
    await waitFor(() => expect(card('Doing', 'Buy the domain').textContent).toContain('you'))
    expect(shown('Buy the domain')).toEqual(['Mark as done…', 'Hand back', 'Edit…', 'Cancel task', 'Delete…'])
    choose('Buy the domain', 'Hand back')
    await waitFor(() => expect(card('To do', 'Buy the domain')).toBeTruthy())
    choose('Buy the domain', 'Cancel task')
    await waitFor(() => expect(card('Done', 'Buy the domain')).toBeTruthy())
    choose('Buy the domain', 'Reopen')
    await waitFor(() => expect(card('To do', 'Buy the domain')).toBeTruthy())
  })

  it('takes a task back from an AI only after a question', async () => {
    await open()
    choose('Write the text', 'Take back from Claude Code')
    const question = 'Take "Write the text" back from Claude Code? What it reports after this will not be saved.'
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(question)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await act(async () => {})
    expect(card('Doing', 'Write the text')).toBeTruthy()
    choose('Write the text', 'Take it')
    expect(within(await screen.findByRole('dialog')).getByText(question)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    choose('Write the text', 'Take back from Claude Code')
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Take back' }))
    await waitFor(() => expect(card('To do', 'Write the text')).toBeTruthy())
    expect(text('Memory/Tasks/Write.md')).not.toMatch(/claim/)
  })

  it('does not end the claim of an AI that came while the question was open', async () => {
    await open()
    choose('Write the text', 'Take back from Claude Code')
    const dialog = await screen.findByRole('dialog')
    await act(async () => void (await store().changeNote('Memory/Tasks/Write.md', (now) => now.replace('claimed_by: Claude Code', 'claimed_by: Codex'))))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take back' }))
    await waitFor(() => expect(toasts().join()).toContain('"Write the text" is being done by Codex until'))
    expect(text('Memory/Tasks/Write.md')).toContain('claim: c0000001')
  })

  it('marks as done with what came of it, but not before its parts', async () => {
    await open({ ...FILES, 'Memory/Tasks/Part.md': task('status: todo\npart_of: "[[Buy]]"', 'Compare prices') })
    choose('Buy the domain', 'Mark as done…')
    expect(toasts()).toEqual(['"Buy the domain" has parts that are not done: "Compare prices".'])
    expect(screen.queryByRole('textbox', { name: 'What came of it?' })).toBeNull()

    choose('Compare prices', 'Mark as done…')
    const field = screen.getByRole('textbox', { name: 'What came of it?' })
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: 'Ten a year' } })
    fireEvent.click(within(card('To do', 'Compare prices')).getByRole('button', { name: 'Cancel' }))
    expect(focused()).toBe('Compare prices')
    choose('Compare prices', 'Mark as done…')
    expect((screen.getByRole('textbox', { name: 'What came of it?' }) as HTMLTextAreaElement).value).toBe('Ten a year')
    fireEvent.click(screen.getByRole('button', { name: 'Mark as done' }))
    await waitFor(() => expect(card('Done', 'Compare prices')).toBeTruthy())
    expect(text('Memory/Tasks/Part.md')).toMatch(/\(User\): Ten a year\n$/)
    expect(screen.getByRole('status').textContent).toBe('"Compare prices" is done.')
  })

  it('deletes after the usual question', async () => {
    await open()
    choose('Buy the domain', 'Delete…')
    const dialog = await screen.findByRole('dialog', { name: 'Delete "Buy the domain"?' })
    expect(within(dialog).getByText('This cannot be undone.')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(store().notes.has('Memory/Tasks/Buy.md')).toBe(false))
    // Its neighbour has the focus, as the card is gone.
    await waitFor(() => expect(focused()).toBe('Move the site'))
  })
})

describe('keys', () => {
  it('has one stop for the Tab key, and arrows from card to card', async () => {
    await open()
    expect([...document.querySelectorAll('.task-title')].filter((one) => (one as HTMLElement).tabIndex === 0).map((one) => one.textContent)).toEqual(['Pay the bill'])
    title('Pay the bill').focus()
    press('ArrowDown')
    expect(focused()).toBe('Choose a logo')
    press('ArrowDown')
    expect(focused()).toBe('Choose a logo')
    press('ArrowRight')
    expect(focused()).toBe('Move the site')
    press('Home')
    expect(focused()).toBe('Buy the domain')
    press('End')
    expect(focused()).toBe('Move the site')
    press('ArrowRight')
    expect(focused()).toBe('Write the text')
    press('ArrowRight')
    expect(focused()).toBe('New thing')
    press('ArrowLeft')
    expect(focused()).toBe('Write the text')
    expect((document.activeElement as HTMLElement).tabIndex).toBe(0)
    expect(title('Pay the bill').tabIndex).toBe(-1)
  })

  it('answers, finishes and opens the menu by a letter, but not in a field', async () => {
    await open()
    title('Choose a logo').focus()
    press('a')
    const field = screen.getByRole('textbox', { name: 'Your answer' })
    expect(document.activeElement).toBe(field)
    press('n')
    press('d')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'What came of it?' })).toBeNull()
    press('Escape')
    expect(focused()).toBe('Choose a logo')
    press('.')
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(focused()).toBe('Choose a logo')

    title('Buy the domain').focus()
    press('d')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'What came of it?' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Enter', ctrlKey: true })
    // The focus follows the card.
    await waitFor(() => expect(card('Done', 'Buy the domain').contains(document.activeElement)).toBe(true))
    expect(text('Memory/Tasks/Buy.md')).toMatch(/\(User\): Done\.\n$/)
  })

  it('leaves the focus alone when the person has gone on to something else', async () => {
    await open()
    const { changeNote } = store()
    let go = (): void => {}
    useAppStore.setState({ changeNote: (...given) => new Promise((done) => (go = () => done(changeNote(...given)))) })
    fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'Green' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    const filter = screen.getByRole('searchbox', { name: 'Filter' })
    filter.focus()
    await act(async () => go())
    await waitFor(() => expect(card('To do', 'Choose a logo')).toBeTruthy())
    expect(document.activeElement).toBe(filter)
  })

  it('makes a task with N, and goes to its card', async () => {
    await open()
    title('Pay the bill').focus()
    press('n')
    const form = await screen.findByRole('dialog', { name: 'New task' })
    await waitFor(() => expect(document.activeElement).toBe(within(form).getByLabelText('Title')))
    fireEvent.change(document.activeElement!, { target: { value: 'Water the garden' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Create task' }))
    await waitFor(() => expect(focused()).toBe('Water the garden'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(text('Memory/Tasks/Water the garden.md')).toContain('by: User')
  })
})

describe('on a phone', () => {
  it('has tabs with numbers, and starts on the first that is not empty', async () => {
    narrow()
    const { 'Memory/Tasks/Logo.md': _logo, 'Memory/Tasks/Pay.md': _pay, ...rest } = FILES
    await open(rest)
    expect(screen.getAllByRole('tab').map((one) => one.textContent)).toEqual(['Needs you', 'To do 2', 'Doing 1', 'Done'])
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('To do 2')
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
    fireEvent.click(screen.getByRole('tab', { name: 'Doing 1' }))
    expect(within(screen.getByRole('tabpanel', { name: 'Doing 1' })).getByRole('button', { name: 'Write the text' })).toBeTruthy()
  })

  it('stays on the tab when its last card goes, and says where it went', async () => {
    narrow()
    await open()
    fireEvent.click(screen.getByRole('tab', { name: 'Doing 1' }))
    choose('Write the text', 'Mark as done…')
    fireEvent.click(screen.getByRole('button', { name: 'Mark as done' }))
    await waitFor(() => expect(toasts()).toEqual(['"Write the text" is done.']))
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Doing')
    expect(screen.getByText('Nobody is working on a task.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('tab', { selected: true }))
  })
})

describe('checkboxes in notes', () => {
  const unfold = (): void => {
    const box = document.querySelector('details')!
    box.open = true
    fireEvent(box, new Event('toggle'))
  }

  it('are folded, tick their line, and become tasks', async () => {
    await open()
    expect(screen.getByText('Checkboxes in notes (2)')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    unfold()
    expect(screen.getAllByRole('checkbox').map((one) => one.getAttribute('aria-label'))).toEqual(['Call the bank', 'Water the plants'])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Water the plants' }))
    await waitFor(() => expect(text('House.md')).toContain('- [x] Water the plants'))
    fireEvent.click(screen.getByRole('button', { name: 'Make a task of "Call the bank"' }))
    await waitFor(() => expect(text('House.md')).toBe('# House\n\n- [ ] [[Call the bank]]\n- [x] Water the plants\n'))
    expect(text('Memory/Tasks/Call the bank.md')).toContain('due: 2020-01-02')
    expect(text('Memory/Tasks/Call the bank.md')).toContain('# Call the bank\n')
  })

  it('leave a line alone that has changed since', async () => {
    await open()
    unfold()
    const { changeNote } = store()
    // Somebody writes between the click and the save.
    useAppStore.setState({
      changeNote: async (path, edit) => {
        await changeNote(path, (now) => now.replace('Water the plants', 'Water the roses'))
        return changeNote(path, edit)
      },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Water the plants' }))
    await waitFor(() => expect(toasts()).toEqual(['That line has changed. Open the note to see it.']))
    expect(text('House.md')).toContain('- [ ] Water the roses')
  })

  it('lead to their line, also when the editor has to be loaded first', async () => {
    await open()
    unfold()
    const lines: number[] = []
    const heard = (event: Event): void => void lines.push((event as CustomEvent<{ line: number }>).detail.line)
    window.addEventListener('spacelink:reveal-line', heard)
    fireEvent.click(screen.getByRole('button', { name: /^Water the plants/ }))
    expect(store().activeNote()?.path).toBe('House.md')
    lines.length = 0
    await new Promise((done) => setTimeout(done, 80))
    expect(lines).toEqual([])
    const editor = document.body.appendChild(document.createElement('div'))
    // In the pane the note is in: that of another one tells nothing.
    editor.dataset.paneId = store().activePaneId
    editor.append(Object.assign(document.createElement('div'), { className: 'cm-editor' }))
    await waitFor(() => expect(lines).toEqual([3]))
    editor.remove()
    window.removeEventListener('spacelink:reveal-line', heard)
  })

  it('shows 200 of them, and more when asked', async () => {
    await open({ 'A.md': Array.from({ length: 230 }, (_, nth) => `- [ ] Box ${nth}`).join('\n') })
    unfold()
    expect(screen.getAllByRole('checkbox')).toHaveLength(200)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.getAllByRole('checkbox')).toHaveLength(230)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })
})

describe('with an AI app on a real server', () => {
  it('does not take a task the AI took since the card was drawn, and answers what it asks', async () => {
    vi.stubGlobal('Blob', NodeBlob)
    const path = 'Memory/Tasks/Buy.md'
    const server = await startTestServer({ [path]: FILES[path]! })
    try {
      await server.open()
      render(<TaskBoard />)
      const claimed = task(DOING, 'Buy the domain')
      await server.ai.write(path, claimed)
      // This window has not heard of it: no event stream here.
      expect(card('To do', 'Buy the domain')).toBeTruthy()
      choose('Buy the domain', 'Take it')
      await waitFor(() => expect(toasts().join()).toContain('"Buy the domain" is being done by Claude Code until'))
      expect((await server.disk())[path]).toBe(claimed)

      await server.ai.write(path, task('status: waiting', 'Buy the domain', '\n## Log\n\n- 2026-12-20 10:00 (Claude Code): Question: Which one?\n'))
      await act(async () => store().applyVaultChange({ type: 'upsert', path }))
      expect(card('Needs you', 'Buy the domain').textContent).toContain('Which one?')
      fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'The short one' } })
      fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
      await waitFor(async () => expect((await server.disk())[path]).toMatch(/\(User\): Answer: The short one\n$/))
      expect(Object.keys(await server.disk())).toEqual([path])
    } finally {
      cleanup()
      await server.close()
    }
  })

  it('goes to the card somebody else asks for, whatever is filtered or folded away', async () => {
    await open()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter' }), { target: { value: 'domain' } })
    expect(screen.queryByRole('button', { name: 'Move the site' })).toBeNull()
    act(() => showTask('Memory/Tasks/Move.md'))
    await waitFor(() => expect(document.activeElement).toBe(title('Move the site')))
    expect(screen.queryByRole('button', { name: 'Old thing' })).toBeNull()
    act(() => showTask('Memory/Tasks/Old.md'))
    await waitFor(() => expect(document.activeElement).toBe(title('Old thing')))
    act(() => showTask('Gone.md'))
    expect(document.activeElement).toBe(title('Old thing'))
  })
})
