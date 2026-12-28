/** The form of a task: what it writes, what it refuses, and that nothing typed in it is lost. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { DialogHost } from './DialogHost'
import { askForTask } from './useBoard'
import { tasks as pack } from './packs/tasks'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const text = (path: string): string => store().notes.get(path)!.content
const toasts = (): string[] => store().toasts.map((toast) => toast.message)

const FILES = {
  'T/Buy.md': '---\ntype: task\nstatus: todo\nproject: Website\nowner: Claude\n---\n# Buy the domain\n',
  'T/Move.md':
    '---\ntype: task\nstatus: todo\npriority: high # ask first\nneeds: "[[Buy]]"\ndue: 2026-12-30T14:00\n---\n# Move the site\n\nBy night.\n\n## Log\n\n- 2026-12-20 10:00 (User): Said.\n',
}
const Background = pack.background!
let saved: NotePath[]

async function open(path?: NotePath): Promise<HTMLElement> {
  act(() => askForTask({ path, done: (at) => saved.push(at) }))
  return screen.findByRole('dialog', { name: path === undefined ? 'New task' : 'Edit task' })
}
const field = (name: string): HTMLInputElement => screen.getByLabelText(name) as HTMLInputElement
const fill = (name: string, value: string): void => void fireEvent.change(field(name), { target: { value } })
const click = (name: string): void => void fireEvent.click(screen.getByRole('button', { name }))
const wrong = (): string | null => screen.getByRole('alert').textContent

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  saved = []
  useAppStore.setState(PRISTINE, true)
  store().updateSettings({ taskReminders: false })
  await store().openVault(createMemoryVault(FILES))
  render(
    <>
      <Background />
      <DialogHost />
    </>,
  )
})
afterEach(cleanup)

describe('a new task', () => {
  it('is not taken to be for the reader when it is for one who is only called so', async () => {
    await act(async () => void (await store().changeNote('T/Buy.md', (now) => now.replace('owner: Claude', 'owner: You'))))
    await open('T/Buy.md')
    const choice = field('For') as unknown as HTMLSelectElement
    expect([...choice.options].map(({ textContent }) => textContent)).toEqual(['Anyone', 'Me', 'You (somebody else)', 'Another name…'])
    expect(choice.selectedOptions[0]?.textContent).toBe('You (somebody else)')
  })

  it('is written with all that was filled in', async () => {
    await open()
    await waitFor(() => expect(document.activeElement).toBe(field('Title')))
    fill('Title', 'Design the page')
    fill('Description', 'Three parts.\n\n- [ ] Top')
    expect(within(field('For')).getAllByRole('option').map((one) => one.textContent)).toEqual(['Anyone', 'Me', 'Claude', 'Another name…'])
    fill('For', '\n')
    fill('Name', 'Codex')
    fill('Project', 'Website')
    fill('Due', '2026-12-31')
    fill('Time', '09:30')
    fill('Priority', 'low')
    fill('Has to wait for', 'Buy the domain')
    expect(field('Has to wait for').value).toBe('')
    expect(screen.getByRole('button', { name: 'Do not wait for "Buy the domain"' })).toBeTruthy()
    fill('Part of', 'move the site')
    click('Create task')
    await waitFor(() => expect(saved).toEqual(['Memory/Tasks/Design the page.md']))
    expect(text(saved[0]!).replace(/created: .*/, 'created: X')).toBe(
      '---\ntype: task\nstatus: todo\nowner: Codex\nproject: Website\npriority: low\ndue: 2026-12-31T09:30\nneeds:\n  - "[[Buy]]"\npart_of: "[[Move]]"\ncreated: X\nby: User\n---\n# Design the page\n\nThree parts.\n\n- [ ] Top\n',
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(sessionStorage.length).toBe(0)
  })

  it('is one task, however often the button is pressed', async () => {
    await open()
    fill('Title', 'Once')
    click('Create task')
    click('Create task')
    await waitFor(() => expect(saved).toHaveLength(1))
    expect([...store().notes.keys()].filter((path) => path.includes('Once'))).toHaveLength(1)
  })

  it('says what is missing, at the field', async () => {
    await open()
    click('Create task')
    expect(wrong()).toBe('Give the task a title.')
    expect(document.activeElement).toBe(field('Title'))
    fill('Title', 'X')
    expect(wrong()).toBe('')
    fill('Time', '10:00')
    click('Create task')
    expect(wrong()).toBe('Give the day as well as the time.')
    fill('Time', '')
    fill('Has to wait for', 'Something')
    click('Create task')
    expect(wrong()).toBe('No task is called "Something".')
    expect(document.activeElement).toBe(field('Has to wait for'))
    fill('Has to wait for', '')
    fill('Description', 'a'.repeat(8_001))
    click('Create task')
    expect(wrong()).toBe('The description can have at most 8,000 characters. It has 8,001.')
    expect(field('Description').value).toHaveLength(8_001)
    expect(saved).toEqual([])
  })

  it('takes a task by its name when it is typed and not chosen', async () => {
    await open()
    fill('Title', 'X')
    const need = field('Has to wait for')
    // As a browser tells of a key, and not of a choice from the list.
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      value.call(need, 'Buy the domain')
      need.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    })
    expect(need.value).toBe('Buy the domain')
    fireEvent.keyDown(need, { key: 'Enter' })
    expect(need.value).toBe('')
    expect(screen.getByRole('button', { name: 'Do not wait for "Buy the domain"' })).toBeTruthy()
  })

  it('stays open with its text when it could not be made', async () => {
    const { createTask } = store()
    useAppStore.setState({ createTask: async () => null })
    await open()
    fill('Title', 'Keep me')
    click('Create task')
    await act(async () => {})
    expect(field('Title').value).toBe('Keep me')
    useAppStore.setState({ createTask })
    click('Create task')
    await waitFor(() => expect(saved).toHaveLength(1))
  })

  it('asks before it throws away what was typed, and only then', async () => {
    await open()
    click('Cancel')
    expect(screen.queryByRole('dialog')).toBeNull()
    await open()
    fill('Title', 'Half')
    fireEvent.keyDown(document, { key: 'Escape' })
    const question = await screen.findByRole('dialog', { name: 'Discard this task?' })
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }))
    await act(async () => {})
    expect(field('Title').value).toBe('Half')
    click('Close')
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard this task?' })).getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await open()
    expect(field('Title').value).toBe('')
  })

  it('has its text again after the page was loaded anew', async () => {
    await open()
    fill('Title', 'Half a task')
    fill('Description', 'More')
    cleanup()
    render(<Background />)
    await open()
    expect(field('Title').value).toBe('Half a task')
    expect(field('Description').value).toBe('More')
  })

  it('is not thrown away for another one that is asked for', async () => {
    await open()
    fill('Title', 'First')
    act(() => askForTask({ path: 'T/Buy.md' }))
    expect(field('Title').value).toBe('First')
  })
})

describe('a task that is there', () => {
  it('shows what it holds, and changes only what was changed', async () => {
    await open('T/Move.md')
    expect(field('Title').value).toBe('Move the site')
    expect(field('Description').value).toBe('By night.')
    expect([field('Due').value, field('Time').value, field('Priority').value]).toEqual(['2026-12-30', '14:00', 'high'])
    expect(screen.getByRole('button', { name: 'Do not wait for "Buy the domain"' })).toBeTruthy()
    // An AI writes in the log and changes the project while the form is open.
    await act(async () => void (await store().changeNote('T/Move.md', (now) => `${now.replace('needs:', 'project: New\nneeds:')}- 2026-12-21 10:00 (Codex): More.\n`)))
    fill('Title', 'Move all of it')
    fill('Time', '')
    click('Save')
    await waitFor(() => expect(saved).toEqual(['T/Move.md']))
    expect(text('T/Move.md')).toBe(
      FILES['T/Move.md']
        .replace('Move the site', 'Move all of it')
        .replace('T14:00', '')
        .replace('needs:', 'project: New\nneeds:') + '- 2026-12-21 10:00 (Codex): More.\n',
    )
  })

  it('refuses a circle', async () => {
    await open('T/Buy.md')
    fill('Has to wait for', 'Move the site')
    click('Save')
    expect(wrong()).toBe('That would make "Buy the domain" wait for itself: Buy the domain, Move the site, Buy the domain.')
    expect(saved).toEqual([])
  })

  it('stays open when somebody else changed the description meanwhile', async () => {
    await open('T/Move.md')
    fill('Description', 'By day.')
    await act(async () => void (await store().changeNote('T/Move.md', (now) => now.replace('By night.', 'At noon.'))))
    click('Save')
    await waitFor(() => expect(toasts()).toEqual(['The description has changed meanwhile. Open the note to see it; nothing was saved.']))
    expect(field('Description').value).toBe('By day.')
    expect(text('T/Move.md')).toContain('At noon.')
  })

  it('saves in the task under the name an AI has given it meanwhile', async () => {
    await open('T/Move.md')
    fill('Description', 'By day.')
    await store().adapter!.rename('T/Move.md', 'T/Moved.md')
    await act(() => store().applyVaultChange({ type: 'rename', from: 'T/Move.md', to: 'T/Moved.md' }))
    expect(field('Description').value).toBe('By day.')
    click('Save')
    await waitFor(() => expect(saved).toEqual(['T/Moved.md']))
    expect(text('T/Moved.md')).toContain('By day.')
    expect(sessionStorage.length).toBe(0)
  })

  it('stays open when the task is gone', async () => {
    await open('T/Move.md')
    fill('Description', 'By day.')
    await act(async () => void (await store().deleteNote('T/Move.md')))
    click('Save')
    await waitFor(() => expect(toasts().at(-1)).toBe('"Move the site" is not there any more.'))
    expect(field('Description').value).toBe('By day.')
  })

  it('does not cut a title that is too long', async () => {
    await open('T/Move.md')
    fill('Title', 'x'.repeat(201))
    click('Save')
    expect(wrong()).toBe('A title can have at most 200 characters.')
    expect(field('Title').value).toHaveLength(201)
  })
})
