/** The three layouts over a real vault and a real `.base` file, with the mouse, a finger, the keys and the menus. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentType, JSX } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { readTask } from '../../../core/tasks'
import { createMemoryVault } from '../../../core/vault/memoryVault'
import { useAppStore } from '../../../state/store'
import { DialogHost } from '../../DialogHost'
import type { LayoutProps } from '../layoutProps'
import { useBase, useBaseText } from '../useBase'
import type { UseBase } from '../useBase'
import { BoardLayout } from './BoardLayout'
import { CalendarLayout } from './CalendarLayout'
import { CardsLayout } from './CardsLayout'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const text = (path: string): string => store().notes.get(path)!.content
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const PATH = 'Views.base'

function Shown({ Layout, ...options }: UseBase & { Layout: ComponentType<LayoutProps> }): JSX.Element {
  return <Layout {...useBase(options).layout} />
}
function Host({ Layout }: { Layout: ComponentType<LayoutProps> }): JSX.Element | null {
  const { read, change } = useBaseText({ path: PATH })
  return read?.ok ? <Shown Layout={Layout} path={PATH} self={PATH} model={read.model} change={change} /> : null
}
let adapter: ReturnType<typeof createMemoryVault>
/** The `.base` file as the vault has it, once what waits is saved. */
const file = (): Promise<string> => adapter.read(PATH)

async function show(Layout: ComponentType<LayoutProps>, base: string, notes: Record<string, string>, writable = true): Promise<void> {
  adapter = createMemoryVault({ [PATH]: base, ...notes }, { name: 'Test vault', writable })
  await store().openVault(adapter)
  render(
    <>
      <Host Layout={Layout} />
      <DialogHost />
    </>,
  )
  await waitFor(() => expect(document.querySelector('[class^="base-"]')).not.toBeNull())
}

const note = (properties: string, body = 'Text.\n'): string => `---\n${properties}\n---\n${body}`
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const press = (key: string, more: object = {}): boolean => fireEvent.keyDown(document.activeElement!, { key, ...more })
const spoken = (): string => document.querySelector('.base-spoken')!.textContent!
const items = (): string[] => screen.getAllByRole('menuitem').map((item) => item.textContent!)
const choose = (name: string): void => void fireEvent.click(screen.getByRole('menuitem', { name }))

/** jsdom has no layout, so a test says what is under the pointer. */
let under: Element | null = null
const pointer = (kind: string, at: Element | Window, x: number, y: number, pointerType = 'mouse'): void => {
  const event = new MouseEvent(kind, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.assign(event, { pointerType, pointerId: 1 })
  act(() => void at.dispatchEvent(event))
}
const drag = (from: Element, onto: Element): void => {
  pointer('pointerdown', from, 10, 10)
  under = onto
  pointer('pointermove', window, 30, 30)
  pointer('pointerup', window, 30, 30)
  // As a browser does, on what both have in common.
  fireEvent.click(document.body)
  under = null
}
const narrow = (): void =>
  void vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('800px'), media: query, addEventListener() {}, removeEventListener() {} }))

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  useAppStore.setState(PRISTINE, true)
  document.elementFromPoint = () => under
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  under = null
})

/* ------------------------------------------------------------------ */

describe('the board', () => {
  const BASE = `# my board
filters: file.ext == "md"
views:
  - type: kanban
    name: Board
    theirs: 7 # not ours
    groupBy:
      property: note.status
      direction: ASC
    order:
      - file.name
      - note.who
`
  const NOTES = {
    'Plan.md': note('who: "[[Ann]]"\nstatus: todo # first\ncost: 3'),
    'Build.md': note('status: todo'),
    'Test.md': note('status: Done'),
    'Idea.md': '# Idea\n',
  }
  const column = (name: string): HTMLElement => screen.getByRole('region', { name: new RegExp(`^${name} \\d`) })
  const cards = (name: string): string[] => [...column(name).querySelectorAll('.base-card-title')].map((title) => title.textContent!)
  const card = (name: string): HTMLElement => button(name).closest('li')!
  const DONE = NOTES['Plan.md'].replace('todo', 'Done')
  const saved = (): Promise<void> => waitFor(() => expect(text('Plan.md')).toBe(DONE))

  it('asks for the property that makes the columns, and writes it into the file', async () => {
    const asks = BASE.replace(/ {4}groupBy:\n.*\n.*\n/, '')
    await show(BoardLayout, asks, NOTES)
    expect(screen.getByText('Choose the property that makes the columns.')).toBeTruthy()
    fireEvent.click(button('status'))
    await waitFor(() => expect(cards('todo')).toEqual(['Build', 'Plan']))
    await waitFor(async () => expect(await file()).toMatch(/groupBy:\n\s+property: note\.status/))
    expect(await file()).toContain('theirs: 7 # not ours')
  })

  it('has a column for each value, None last, and lines without the empty ones', async () => {
    await show(BoardLayout, BASE, NOTES)
    expect(screen.getAllByRole('region').map((one) => one.querySelector('h2')!.textContent)).toEqual(['Done 1', 'todo 2', 'None 1'])
    expect(card('Plan').querySelector('dl')!.textContent).toBe('who: Ann')
    expect(card('Build').querySelector('dl')).toBeNull()
  })

  it('writes the same note by keys, by the menu, by the mouse and by a finger', async () => {
    // `Alt` and an arrow, over the whole way to the other end and back by one.
    await show(BoardLayout, BASE, NOTES)
    act(() => button('Plan').focus())
    press('ArrowLeft', { altKey: true })
    // At once, before anything is saved, and the focus goes along.
    expect(cards('Done')).toEqual(['Plan', 'Test'])
    expect(document.activeElement).toBe(button('Plan'))
    await saved()
    await waitFor(() => expect(spoken()).toBe('"Plan" moved to Done.'))
    expect(cards('Done')).toEqual(['Plan', 'Test'])
    expect(document.activeElement).toBe(button('Plan'))
    cleanup()

    await show(BoardLayout, BASE, NOTES)
    fireEvent.click(button('More actions for "Plan"'))
    expect(items()).toEqual(['Open', 'Open in a new tab', 'Move to Done', 'Move to todo', 'Move to None'])
    choose('Move to Done')
    await saved()
    cleanup()

    await show(BoardLayout, BASE, NOTES)
    drag(card('Plan'), column('Done'))
    expect(cards('Done')).toEqual(['Plan', 'Test'])
    expect(document.querySelector('.base-ghost')).toBeNull()
    await saved()
    cleanup()

    await show(BoardLayout, BASE, NOTES)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    pointer('pointerdown', card('Plan'), 10, 10, 'touch')
    act(() => void vi.advanceTimersByTime(299))
    expect(document.querySelector('.base-ghost')).toBeNull()
    act(() => void vi.advanceTimersByTime(1))
    expect(document.querySelector('.base-ghost')).not.toBeNull()
    vi.useRealTimers()
    under = column('Done')
    pointer('pointermove', window, 40, 40, 'touch')
    pointer('pointerup', window, 40, 40, 'touch')
    await saved()
  })

  it('puts it where the hand is when it lets go, and not where it was seen last', async () => {
    await show(BoardLayout, BASE, NOTES)
    under = column('None')
    pointer('pointerdown', card('Plan'), 10, 10)
    pointer('pointermove', window, 30, 30)
    // The columns were scrolled under a hand that is still, or the last moves came late.
    under = column('Done')
    pointer('pointerup', window, 60, 30)
    await saved()
  })

  it('scrolls as fast on a screen that is drawn 120 times a second as on one drawn 60 times', async () => {
    await show(BoardLayout, BASE, NOTES)
    const columns = document.querySelector<HTMLElement>('.base-columns')!
    columns.style.overflowX = 'auto'
    columns.getBoundingClientRect = () => new DOMRect(0, 0, 300, 300)
    for (const [name, value] of [['scrollWidth', 9000], ['clientWidth', 300]] as const) Object.defineProperty(columns, name, { value })
    under = column('Done')

    const inAThird = (perSecond: number): number => {
      let next: FrameRequestCallback = () => undefined
      const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((draw) => ((next = draw), 1))
      columns.scrollLeft = 0
      pointer('pointerdown', card('Plan'), 10, 10)
      pointer('pointermove', window, 290, 150)
      for (let frame = 0; frame <= perSecond / 3; frame += 1) next(1000 + (frame * 1000) / perSecond)
      const far = columns.scrollLeft
      press('Escape')
      pointer('pointerup', window, 290, 150)
      frames.mockRestore()
      return far
    }
    const usual = inAThird(60)
    expect(usual).toBeGreaterThan(200)
    expect(Math.abs(inAThird(120) - usual)).toBeLessThan(30)
  })

  it('takes nothing for a drag that is a click, a swipe, put back, or given up', async () => {
    await show(BoardLayout, BASE, NOTES)
    under = column('Done')
    pointer('pointerdown', card('Plan'), 10, 10)
    pointer('pointermove', window, 13, 13)
    expect(document.querySelector('.base-ghost')).toBeNull()
    pointer('pointerup', window, 13, 13)

    pointer('pointerdown', card('Plan'), 10, 10, 'touch')
    pointer('pointermove', window, 10, 40, 'touch')
    pointer('pointermove', window, 10, 80, 'touch')
    pointer('pointerup', window, 10, 80, 'touch')

    drag(card('Plan'), column('todo'))
    drag(card('Plan'), document.body)

    under = column('Done')
    pointer('pointerdown', card('Plan'), 10, 10)
    pointer('pointermove', window, 30, 30)
    expect(column('Done').hasAttribute('data-over')).toBe(true)
    press('Escape')
    expect(document.querySelector('.base-ghost')).toBeNull()
    pointer('pointerup', window, 30, 30)
    expect(cards('todo')).toEqual(['Build', 'Plan'])
    expect(text('Plan.md')).toBe(NOTES['Plan.md'])
  })

  it('takes the property out on None, and writes a number as a number', async () => {
    await show(BoardLayout, BASE.replace('note.status', 'note.level'), {
      'Plan.md': note('level: 1\nkeep: "yes"'),
      'Two.md': note('level: 2'),
      'Idea.md': 'Idea',
    })
    act(() => button('Plan').focus())
    press('ArrowRight', { altKey: true })
    await waitFor(() => expect(text('Plan.md')).toBe(note('level: 2\nkeep: "yes"')))
    press('ArrowRight', { altKey: true })
    await waitFor(() => expect(text('Plan.md')).toBe(note('keep: "yes"')))
    await waitFor(() => expect(cards('None')).toContain('Plan'))
    expect(document.activeElement).toBe(button('Plan'))
  })

  it('puts a card back when the note cannot be saved, and says why', async () => {
    await show(BoardLayout, BASE, NOTES)
    const write = vi.spyOn(store(), 'changeNote')
    write.mockImplementation(async () => {
      store().pushToast('The vault is full.', 'error')
      return 'failed'
    })
    useAppStore.setState({ changeNote: write as never })
    act(() => button('Plan').focus())
    press('ArrowLeft', { altKey: true })
    expect(cards('Done')).toEqual(['Plan', 'Test'])
    await waitFor(() => expect(cards('todo')).toEqual(['Build', 'Plan']))
    expect(toasts()).toEqual(['The vault is full.'])
    await waitFor(() => expect(spoken()).toBe('"Plan" is back in todo.'))
    await waitFor(() => expect(document.activeElement).toBe(button('Plan')))
  })

  it('ends the claim of an AI app on a task, and writes none of its keys', async () => {
    const claim = 'claimed_by: An app\nclaimed_until: 2099-12-30T18:05:00Z\nclaim: c0000001'
    const before = `---\ntype: task\nstatus: doing\n${claim}\n---\n# Write\n`
    await show(BoardLayout, BASE, { 'Write.md': before, 'Rest.md': '---\ntype: task\nstatus: todo\n---\n# Rest\n' })
    expect(readTask(store().notes.get('Write.md')!)?.claimedUntil).not.toBeNull()
    act(() => button('Write').focus())
    press('ArrowRight', { altKey: true })
    await waitFor(() => expect(text('Write.md')).toBe(before.replace('doing', 'todo')))
    const task = readTask(store().notes.get('Write.md')!)
    expect([task?.status, task?.claimedUntil]).toEqual(['todo', null])
  })

  it('moves the file when the columns are folders, without a question', async () => {
    await show(BoardLayout, BASE.replace('note.status', 'file.folder'), { 'Open/Plan.md': 'Plan', 'Shut/Old.md': 'Old, see [[Open/Plan]]' })
    drag(card('Plan'), column('Shut'))
    await waitFor(() => expect(store().notes.has('Shut/Plan.md')).toBe(true))
    expect(store().notes.has('Open/Plan.md')).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says so when the columns are worked out, and holds the cards', async () => {
    const base = `formulas:\n  late: '"x" + status'\n${BASE.replace('note.status', 'formula.late')}`
    await show(BoardLayout, base, NOTES)
    expect(screen.getByText('These columns are worked out, so cards cannot be moved.')).toBeTruthy()
    expect(document.querySelector('[data-drag]')).toBeNull()
    fireEvent.click(button('More actions for "Plan"'))
    expect(items()).toEqual(['Open', 'Open in a new tab'])
    expect(screen.queryByRole('button', { name: /^New note/ })).toBeNull()
  })

  it('moves, hides, adds and brings back columns in the file, and changes no note', async () => {
    await show(BoardLayout, BASE, NOTES)
    const names = (): string[] => screen.getAllByRole('region').map((one) => one.querySelector('h2')!.textContent!)
    fireEvent.click(button('Actions for the column todo'))
    expect(items()).toEqual(['Move left', 'Move right', 'Hide'])
    choose('Move left')
    await waitFor(() => expect(names()).toEqual(['todo 2', 'Done 1', 'None 1']))
    fireEvent.click(button('Add column'))
    const field = screen.getByLabelText('Name of the column')
    fireEvent.change(field, { target: { value: 'Done' } })
    fireEvent.submit(field.closest('form')!)
    expect(screen.getByRole('alert').textContent).toBe('There is a column "Done" already.')
    fireEvent.change(field, { target: { value: 'Later' } })
    fireEvent.submit(field.closest('form')!)
    await waitFor(() => expect(names()).toEqual(['todo 2', 'Done 1', 'Later 0', 'None 1']))
    fireEvent.click(button('Actions for the column Done'))
    choose('Hide')
    await waitFor(() => expect(names()).toEqual(['todo 2', 'Later 0', 'None 1']))
    await waitFor(async () => expect(await file()).toMatch(/groupOrder:\n\s+- todo\n\s+- Later\n\s+- (?:null|~)?\n?/))
    expect(await file()).toContain('# my board')
    expect(await file()).toContain('theirs: 7 # not ours')

    // A card goes into a column that no note was in.
    drag(card('Plan'), column('Later'))
    await waitFor(() => expect(text('Plan.md')).toBe(NOTES['Plan.md'].replace('todo', 'Later')))
    fireEvent.click(button('Show all columns'))
    await waitFor(() => expect(names()).toEqual(['Done 1', 'Later 1', 'todo 1', 'None 1']))
    await waitFor(async () => expect(await file()).not.toContain('groupOrder'))
    expect(text('Build.md')).toBe(NOTES['Build.md'])
  })

  it('goes from card to card with the arrows, over an empty column', async () => {
    await show(BoardLayout, BASE.replace('    order:', '    groupOrder: [todo, Empty, Done, null]\n    order:'), NOTES)
    expect([...document.querySelectorAll('.base-card-title[tabindex="0"]')].map((title) => title.textContent)).toEqual(['Build'])
    act(() => button('Build').focus())
    press('ArrowDown')
    expect(document.activeElement).toBe(button('Plan'))
    press('ArrowRight')
    expect(document.activeElement).toBe(button('Test'))
    press('ArrowLeft')
    expect(document.activeElement).toBe(button('Build'))
    press('.')
    expect(items()).toContain('Move to Empty')
  })

  it('changes nothing in a vault that is only read', async () => {
    await show(BoardLayout, BASE, NOTES, false)
    expect(document.querySelector('[data-drag]')).toBeNull()
    expect(card('Plan').title).toBe('This vault is read-only.')
    act(() => button('Plan').focus())
    press('ArrowLeft', { altKey: true })
    expect(cards('todo')).toEqual(['Build', 'Plan'])
    fireEvent.click(button('More actions for "Plan"'))
    expect(screen.getByRole('menuitem', { name: 'Move to…' })).toHaveProperty('disabled', true)
  })

  it('has the names of the columns above them on a phone, and takes a card there', async () => {
    narrow()
    await show(BoardLayout, BASE, NOTES)
    const jump = screen.getByRole('group', { name: 'Go to a column' })
    drag(card('Plan'), within(jump).getByRole('button', { name: /^Done/ }))
    await saved()
  })

  it('asks in a window when there are too many columns for a menu', async () => {
    const many = Object.fromEntries(Array.from({ length: 13 }, (_, nth) => [`N${nth}.md`, note(`status: s${nth}`)]))
    await show(BoardLayout, BASE, { ...many, 'Plan.md': NOTES['Plan.md'] })
    fireEvent.click(button('More actions for "Plan"'))
    expect(items()).toEqual(['Open', 'Open in a new tab', 'Move to…'])
    choose('Move to…')
    const dialog = screen.getByRole('dialog', { name: 'Move "Plan" to' })
    expect(within(dialog).getByRole('button', { name: 'todo' })).toHaveProperty('disabled', true)
    fireEvent.click(within(dialog).getByRole('button', { name: 's12' }))
    await waitFor(() => expect(text('Plan.md')).toBe(NOTES['Plan.md'].replace('todo', 's12')))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('draws a long column a part at a time, and goes on with the arrows', async () => {
    const many = Object.fromEntries(Array.from({ length: 150 }, (_, nth) => [`N${String(nth).padStart(3, '0')}.md`, note('status: todo')]))
    await show(BoardLayout, BASE, many)
    expect(cards('todo')).toHaveLength(60)
    act(() => button('N059').focus())
    press('ArrowDown')
    await waitFor(() => expect(document.activeElement).toBe(button('N060')))
    fireEvent.click(button('Show more (30)'))
    expect(cards('todo')).toHaveLength(150)
  })
})

/* ------------------------------------------------------------------ */

describe('the calendar', () => {
  const BASE = `filters: file.ext == "md"
views:
  - type: spacelink-calendar
    name: Calendar
    dateProperty: note.date
    endProperty: until
    order:
      - file.name
`
  const NOTES = {
    'Plan.md': note('date: 2026-01-02T09:45 # early\nuntil: 2026-01-04T10:00'),
    'Pay.md': note('date: 2026-01-02'),
    'Loose.md': note('who: me'),
    'Vague.md': note('date: soon'),
  }
  const MOVED = NOTES['Plan.md'].replace('2026-01-02', '2026-01-09').replace('2026-01-04', '2026-01-11')
  const cell = (name: string | RegExp): HTMLElement => screen.getByRole('gridcell', { name })
  const entries = (name: RegExp): string[] => [...cell(name).querySelectorAll('[data-entry]')].map((one) => (one as HTMLElement).dataset.entry!)
  const on = (date: string): void => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${date}T12:00`) })
  }
  beforeEach(() => on('2026-01-15'))

  it('asks for the property with the date', async () => {
    await show(CalendarLayout, BASE.replace(/ +dateProperty.*\n/, ''), NOTES)
    expect(screen.getByText('Choose the property that holds the date.')).toBeTruthy()
    fireEvent.click(button('date'))
    expect(await screen.findByRole('grid', { name: 'January 2026' })).toBeTruthy()
    await waitFor(async () => expect(await file()).toContain('dateProperty: note.date'))
  })

  it('is a grid with one day to stop at, and says what is on it', async () => {
    await show(CalendarLayout, BASE, NOTES)
    expect(screen.getAllByRole('columnheader').map((one) => one.getAttribute('aria-label'))[0]).toBe('Monday')
    expect(cell('Friday 2 January 2026, 2 files')).toBeTruthy()
    expect(cell('Saturday 3 January 2026, 1 file')).toBeTruthy()
    expect(cell('Monday 5 January 2026, no files')).toBeTruthy()
    const stops = screen.getAllByRole('gridcell').filter((one) => one.tabIndex === 0)
    expect(stops.map((one) => one.getAttribute('aria-label'))).toEqual(['Thursday 15 January 2026, no files'])
    act(() => stops[0]!.focus())
    press('ArrowDown')
    expect(document.activeElement).toBe(cell(/^Thursday 22 /))
    press('Home')
    expect(document.activeElement).toBe(cell(/^Monday 19 /))
    press('End')
    expect(document.activeElement).toBe(cell(/^Sunday 25 /))
    // Into the next month.
    press('ArrowDown')
    press('ArrowDown')
    expect(screen.getByRole('grid', { name: 'February 2026' })).toBeTruthy()
    expect(document.activeElement).toBe(cell(/^Sunday 8 February/))
    press('PageUp')
    expect(document.activeElement).toBe(cell(/^Thursday 8 January/))
  })

  it('starts the week on a Sunday when the file says so', async () => {
    await show(CalendarLayout, `${BASE}    weekStart: sunday\n`, NOTES)
    expect(screen.getAllByRole('columnheader')[0]!.getAttribute('aria-label')).toBe('Sunday')
  })

  it('moves an entry as a whole, by the keys, the mouse and the menu alike', async () => {
    const saved = (): Promise<void> => waitFor(() => expect(text('Plan.md')).toBe(MOVED))
    await show(CalendarLayout, BASE, NOTES)
    act(() => cell(/^Friday 2 /).querySelector<HTMLElement>('[data-entry="Plan.md"]')!.focus())
    press('ArrowDown', { altKey: true })
    expect(entries(/^Friday 9 /)).toEqual(['Plan.md'])
    expect(entries(/^Sunday 11 /)).toEqual(['Plan.md'])
    expect((document.activeElement as HTMLElement).dataset.entry).toBe('Plan.md')
    expect(document.activeElement!.closest('[role="gridcell"]')).toBe(cell(/^Friday 9 /))
    await saved()
    await waitFor(() => expect(spoken()).toBe('"Plan" moved to Friday 9 January 2026.'))
    cleanup()

    // Taken at its second day, so it is that day that goes where it is put.
    await show(CalendarLayout, BASE, NOTES)
    drag(cell(/^Saturday 3 /).querySelector('[data-entry]')!, cell(/^Saturday 10 /))
    expect(entries(/^Friday 9 /)).toEqual(['Plan.md'])
    await saved()
    cleanup()

    await show(CalendarLayout, BASE, NOTES)
    fireEvent.contextMenu(cell(/^Friday 2 /).querySelector('[data-entry="Plan.md"]')!)
    choose('Set the date…')
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-01-09' } })
    fireEvent.click(button('Set the date'))
    await saved()
  })

  it('goes back as a whole when it cannot be saved', async () => {
    await show(CalendarLayout, BASE, NOTES)
    useAppStore.setState({ changeNote: async () => 'refused' })
    drag(cell(/^Friday 2 /).querySelector('[data-entry="Plan.md"]')!, cell(/^Friday 9 /))
    expect(entries(/^Sunday 11 /)).toEqual(['Plan.md'])
    await waitFor(() => expect(entries(/^Sunday 4 /)).toEqual(['Plan.md']))
    expect(entries(/^Friday 9 /)).toEqual([])
    expect(text('Plan.md')).toBe(NOTES['Plan.md'])
  })

  it('has a list of the files without a date, to drag from', async () => {
    await show(CalendarLayout, BASE, NOTES)
    fireEvent.click(button('2 files have no date'))
    const list = screen.getByRole('region', { name: 'Files without a date' })
    expect(within(list).getByText('date: soon')).toBeTruthy()
    drag(within(list).getByRole('button', { name: 'Loose' }).closest('li')!, cell(/^Monday 5 /))
    await waitFor(() => expect(text('Loose.md')).toBe(note('who: me\ndate: 2026-01-05')))
    expect(await screen.findByRole('button', { name: '1 file has no date' })).toBeTruthy()
  })

  it('shows three on a day, and the rest behind a button', async () => {
    const five = Object.fromEntries(['A', 'B', 'C', 'D', 'E'].map((name) => [`${name}.md`, note('date: 2026-01-02')]))
    await show(CalendarLayout, BASE, five)
    expect(entries(/^Friday 2 /)).toHaveLength(3)
    fireEvent.click(button('2 more on Friday 2 January 2026'))
    const list = screen.getByRole('region', { name: 'Friday 2 January 2026' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    expect(document.activeElement).toBe(within(list).getByRole('heading'))
    press('Escape')
    expect(screen.queryByRole('region', { name: 'Friday 2 January 2026' })).toBeNull()
    expect(document.activeElement).toBe(cell(/^Friday 2 /))
  })

  it.each([
    ['Enter', () => (act(() => cell(/^Monday 5 /).focus()), press('Enter'))],
    ['a double click', () => fireEvent.doubleClick(cell(/^Monday 5 /))],
  ])('makes a note with the date of the day by %s', async (_, make) => {
    await show(CalendarLayout, BASE, NOTES)
    make()
    await waitFor(() => expect(store().notes.has('Untitled.md')).toBe(true))
    expect(text('Untitled.md')).toContain('date: 2026-01-05')
  })

  it('holds the files of a date that is worked out', async () => {
    await show(CalendarLayout, BASE.replace('note.date', 'file.mtime').replace(/ +endProperty.*\n/, ''), NOTES)
    expect(screen.getByText('These dates are worked out, so files cannot be moved.')).toBeTruthy()
    expect(document.querySelector('[data-drag]')).toBeNull()
  })

  it('does not put one date in the place of a list of them', async () => {
    const list = note('date:\n  - 2026-01-02\n  - 2026-01-03')
    await show(CalendarLayout, BASE, { 'List.md': list })
    fireEvent.click(button('1 file has no date'))
    expect(document.querySelector('[data-drag]')).toBeNull()
    expect(screen.getByRole('button', { name: 'List' }).closest('li')!.title).toContain('more than one value')
  })

  it('turns the pages by month and by week, and finds today again', async () => {
    await show(CalendarLayout, BASE, NOTES)
    fireEvent.click(button('Previous month'))
    expect(screen.getByRole('grid', { name: 'December 2025' })).toBeTruthy()
    fireEvent.click(button('Today'))
    fireEvent.click(button('Week'))
    expect(screen.getByRole('grid', { name: '12 January 2026 to 18 January 2026' })).toBeTruthy()
    expect(screen.getAllByRole('gridcell')).toHaveLength(7)
    fireEvent.click(button('Next week'))
    expect(screen.getByRole('grid', { name: '19 January 2026 to 25 January 2026' })).toBeTruthy()
    expect(await file()).toBe(BASE)
  })

  it('says so when a month is empty, and goes to where something is', async () => {
    await show(CalendarLayout, BASE, { ...NOTES, 'Far.md': note('date: 2026-04-07') })
    expect(screen.queryByText(/^Nothing/)).toBeNull()
    fireEvent.click(button('Next month'))
    expect(screen.getByText('Nothing in February 2026.')).toBeTruthy()
    fireEvent.click(button('Next with something: 7 April 2026'))
    expect(screen.getByRole('grid', { name: 'April 2026' })).toBeTruthy()
    expect(document.activeElement).toBe(cell('Tuesday 7 April 2026, 1 file'))
    expect(screen.queryByText(/^Nothing/)).toBeNull()

    fireEvent.click(button('Next month'))
    fireEvent.click(button('Last with something: 7 April 2026'))
    fireEvent.click(button('Week'))
    fireEvent.click(button('Next week'))
    expect(screen.getByText('Nothing from 13 April 2026 to 19 April 2026.')).toBeTruthy()
  })

  it('says of a calendar without a date that nothing is there, and how many files that are', async () => {
    await show(CalendarLayout, BASE, { 'Loose.md': NOTES['Loose.md'] })
    expect(screen.getByText('Nothing in January 2026.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /with something/ })).toBeNull()
    expect(button('1 file has no date')).toBeTruthy()
  })

  it('has dots on a phone, and the chosen day under them', async () => {
    narrow()
    await show(CalendarLayout, BASE, NOTES)
    expect(cell(/^Friday 2 /).querySelectorAll('.base-dots i')).toHaveLength(2)
    fireEvent.click(cell(/^Friday 2 /))
    const list = screen.getByRole('region', { name: 'Friday 2 January 2026' })
    drag(within(list).getByRole('button', { name: 'Plan' }).closest('li')!, cell(/^Friday 9 /))
    await waitFor(() => expect(text('Plan.md')).toBe(MOVED))
  })
})

/* ------------------------------------------------------------------ */

describe('the cards', () => {
  const BASE = `filters: file.ext == "md"
views:
  - type: cards
    name: Cards
    image: note.cover
    cardSize: 240
    order:
      - file.name
      - note.status
`
  const NOTES = {
    'Red.md': note('cover: "#aa0000"\nstatus: a'),
    'Net.md': note('cover: https://example.com/x.png\nstatus: b'),
    'Gone.md': note('cover: "[[Nowhere.png]]"'),
    'Bare.md': 'Bare',
  }

  it('has a picture where there is one, and no empty box', async () => {
    await show(CardsLayout, BASE, NOTES)
    const box = (name: string): HTMLElement | null => button(name).closest('li')!.querySelector('.base-picture')
    expect(box('Red')!.style.backgroundColor).toBe('rgb(170, 0, 0)')
    expect(box('Net')!.querySelector('img')!.src).toBe('https://example.com/x.png')
    expect([box('Gone'), box('Bare')]).toEqual([null, null])
    fireEvent.error(box('Net')!.querySelector('img')!)
    expect(box('Net')).toBeNull()
  })

  it('writes the settings into the file, and takes out what is the default', async () => {
    await show(CardsLayout, BASE, NOTES)
    fireEvent.click(button('Card settings'))
    fireEvent.change(screen.getByLabelText('Fit'), { target: { value: 'contain' } })
    await waitFor(async () => expect(await file()).toContain('imageFit: contain'))
    fireEvent.change(screen.getByLabelText('Shape'), { target: { value: '0.56' } })
    const size = screen.getByLabelText('Size')
    fireEvent.change(size, { target: { value: '200' } })
    expect(await file()).toContain('cardSize: 240')
    fireEvent.pointerUp(size)
    await waitFor(async () => expect(await file()).toContain('imageAspectRatio: 0.56'))
    await waitFor(async () => expect(await file()).not.toContain('cardSize'))
    fireEvent.change(screen.getByLabelText('Picture'), { target: { value: '' } })
    await waitFor(async () => expect(await file()).not.toContain('image:'))
  })

  it('opens a card, and folds a group', async () => {
    await show(CardsLayout, BASE.replace('    order:', '    groupBy: { property: note.status, direction: ASC }\n    order:'), NOTES)
    fireEvent.click(button('Red'))
    expect(store().panes[0]!.tabs.some((tab) => 'path' in tab && tab.path === 'Red.md')).toBe(true)
    fireEvent.click(button(/^a 1$/))
    expect(screen.queryByRole('button', { name: 'Red' })).toBeNull()
    expect(button(/^a 1$/).getAttribute('aria-expanded')).toBe('false')
  })
})
