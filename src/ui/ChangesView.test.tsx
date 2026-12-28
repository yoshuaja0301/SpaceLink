/// <reference types="node" />
/** The History tab, the Changes tab and the undo dialog, on what a real server wrote down. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAppStore } from '../state/store'
import type { VaultHistory } from '../types'
import { ChangesView } from './ChangesView'
import { HistoryPanel } from './HistoryPanel'
import { UndoDialog } from './UndoDialog'
import { startTestServer } from './testing/syncServer'
import type { TestServer } from './testing/syncServer'
import { UNDO_EVENT } from './useHistory'
import type { UndoRequest } from './useHistory'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
let server: TestServer
let history: VaultHistory

beforeEach(async () => {
  localStorage.clear()
  vi.stubGlobal('Blob', NodeBlob)
  useAppStore.setState(PRISTINE, true)
  server = await startTestServer({ 'Plan.md': 'one\ntwo\nthree\n', 'Work/Budget.md': 'Rent 900\n' })
  history = await server.open()
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await server.close()
})

const row = async (...texts: string[]): Promise<HTMLElement> => {
  const found = await waitFor(() => {
    const rows = screen.getAllByRole('listitem').filter((item) => texts.every((text) => item.textContent?.includes(text)))
    expect(rows).toHaveLength(1)
    return rows[0]!
  })
  return found
}
const undoIn = (item: HTMLElement): HTMLElement => within(item).getByRole('button', { name: /^Undo/ })
const toasts = (): string[] => store().toasts.map((toast) => toast.message)

describe('HistoryPanel', () => {
  it.each([['History', HistoryPanel], ['Changes', ChangesView]])('says in %s that another PC drops old versions sooner, and nothing where there is none', async (_where, View) => {
    const said = /Another PC on this folder has an older SpaceLink/
    const { unmount } = render(<View />)
    expect(screen.queryByText(said)).toBeNull()
    unmount()
    Object.defineProperty(history, 'state', { value: { working: true, days: 1095, older: true } })
    render(<View />)
    expect((await screen.findByText(said)).textContent).toContain('Update it there.')
  })

  it('says that there is nothing yet, and lists what happens to the note', async () => {
    store().openPath('Plan.md')
    const { rerender } = render(<HistoryPanel />)
    expect(await screen.findByText('No changes yet. Changes made from now on are listed here.')).toBeTruthy()

    await server.ai.write('Plan.md', 'one\n2\nthree\n')
    await server.ai.write('Work/Budget.md', 'Rent 1000\n')
    rerender(<HistoryPanel key="again" />)
    const item = await row('Claude Code', 'Edited')
    await waitFor(() => expect(item.textContent).toContain('1 line added, 1 line removed'))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText('Older versions are kept for 90 days.')).toBeTruthy()

    fireEvent.click(undoIn(item))
    await waitFor(() => expect(toasts()).toEqual(['Undid Claude Code\'s change to "Plan".']))
    expect((await server.disk())['Plan.md']).toBe('one\ntwo\nthree\n')
  })

  it('opens a change in the Changes tab, and erases the history when it is told so twice', async () => {
    await server.ai.write('Plan.md', 'secret\n')
    store().openPath('Plan.md')
    render(<HistoryPanel />)
    const item = await row('Claude Code')
    fireEvent.click(within(item).getByRole('button', { name: /^Claude Code/ }))
    expect(store().changesFocus?.entry?.path).toBe('Plan.md')
    act(() => store().openPath('Plan.md'))

    fireEvent.click(await screen.findByRole('button', { name: "Erase this note's history…" }))
    await waitFor(() => expect(store().dialog).toMatchObject({ title: 'Erase the old versions of "Plan"?' }))
    expect(store().dialog).toMatchObject({ message: 'The note itself stays. This cannot be undone.', confirmLabel: 'Erase' })
    act(() => store().resolveDialog(true))
    expect(await screen.findByText('No changes yet. Changes made from now on are listed here.')).toBeTruthy()
    expect((await history.list()).entries).toEqual([])
    expect((await server.disk())['Plan.md']).toBe('secret\n')
  })
})

describe('ChangesView', () => {
  it('groups what was done by who did it, and shows one change with its difference', async () => {
    await server.ai.write('Plan.md', 'one\n2\nthree\n')
    await server.ai.write('Work/Budget.md', 'Rent 1000\n')
    await server.ai.write('Plan.md', 'one\n2\nthree\nfour\n', 'Codex')
    render(<ChangesView />)
    const group = await screen.findByRole('region', { name: /^Claude Code · today .* · 2 notes$/ })
    expect(screen.getByRole('region', { name: /^Codex · today .* · 1 note$/ })).toBeTruthy()
    fireEvent.click(within(group).getByRole('button', { name: /^Plan/ }))
    expect(document.activeElement).toBe(await screen.findByRole('heading', { name: 'Plan' }))
    const difference = await screen.findByRole('group', { name: 'What was changed' })
    expect(difference.textContent).toContain('−Removed: two+Added: 2')
    expect(screen.getByRole('button', { name: 'Undo this change' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Put this version back' }))
    await waitFor(async () => expect((await server.disk())['Plan.md']).toBe('one\n2\nthree\n'))
    fireEvent.click(screen.getByRole('button', { name: 'Open note' }))
    expect(store().activeNote()?.path).toBe('Plan.md')
  })

  it('tells an AI that calls itself like the reader from the reader', async () => {
    await server.ai.write('Plan.md', 'one\n2\nthree\n', 'You')
    await store().changeNote('Work/Budget.md', () => 'Rent 1000\n')
    render(<ChangesView />)
    expect(await screen.findByRole('region', { name: /^You · today .* · 1 note$/ })).toBeTruthy()
    const group = await screen.findByRole('region', { name: /^You \(an AI\) · today .* · 1 note$/ })
    expect(screen.getByRole('option', { name: 'You (an AI)' })).toBeTruthy()
    fireEvent.click(within(group).getByRole('button', { name: /^Plan/ }))
    await screen.findByRole('heading', { name: 'Plan' })
    expect(document.querySelector('.change-detail')!.textContent).toContain('You (an AI)')
  })

  it('is walked with the arrow keys, Enter and Escape', async () => {
    await server.ai.write('Plan.md', '1\n')
    await server.ai.write('Work/Budget.md', '2\n')
    render(<ChangesView />)
    await row('Plan')
    const rows = [...document.querySelectorAll<HTMLElement>('[data-change]')]
    rows[0]!.focus()
    fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[1])
    fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[1])
    fireEvent.keyDown(rows[1]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rows[0])
    fireEvent.click(rows[0]!)
    const heading = await screen.findByRole('heading', { name: 'Budget' })
    fireEvent.keyDown(heading, { key: 'Escape' })
    expect(screen.queryByRole('heading', { name: 'Budget' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(rows[0]))
  })

  it('leaves the keyboard to what was opened right after Back', async () => {
    await server.ai.write('Plan.md', '1\n')
    render(
      <>
        <ChangesView />
        <input aria-label="The palette" />
      </>,
    )
    await row('Plan')
    fireEvent.click(document.querySelector('[data-change]')!)
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }))
    const palette = screen.getByRole('textbox', { name: 'The palette' })
    palette.focus()
    await act(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    expect(document.activeElement).toBe(palette)
  })

  it('shows only whose changes are asked for, and the deleted notes', async () => {
    await server.ai.write('Plan.md', '1\n')
    await server.ai.remove('Work/Budget.md', 'Codex')
    render(<ChangesView />)
    await row('Plan')
    fireEvent.change(screen.getByRole('combobox', { name: 'Name' }), { target: { value: (screen.getByRole('option', { name: 'Codex' }) as HTMLOptionElement).value } })
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
    await row('Budget')
    fireEvent.click(screen.getByRole('button', { name: 'People' }))
    expect(await screen.findByText('Nobody has changed anything yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Deleted' }))
    const gone = await row('Budget', 'Deleted')
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    fireEvent.click(undoIn(gone))
    await waitFor(async () => expect(Object.keys(await server.disk())).toContain('Work/Budget.md'))
  })

  it('asks beside the change when the same line was changed since', async () => {
    await server.ai.write('Plan.md', 'one\n2\nthree\n')
    await server.ai.write('Plan.md', 'one\nTWO\nthree\n', 'Codex')
    render(<ChangesView />)
    fireEvent.click(undoIn(await waitFor(() => within(screen.getByRole('region', { name: /^Claude Code/ })).getByRole('listitem'))))
    const question = await screen.findByRole('alert')
    expect(question.textContent).toContain('The same lines were changed again after this.')
    expect((within(question).getByRole('radio', { name: 'Keep what is there now' }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(within(question).getByRole('radio', { name: 'Put the old text back' }))
    expect((await server.disk())['Plan.md']).toBe('one\nTWO\nthree\n')
    fireEvent.click(within(question).getByRole('button', { name: 'Undo with these choices' }))
    await waitFor(async () => expect((await server.disk())['Plan.md']).toBe('one\ntwo\nthree\n'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it.each([
    ['Keep it', true],
    ['Delete it', false],
  ])('asks before a new note goes that was changed since: %s', async (button, stays) => {
    await server.ai.write('New.md', 'new\n')
    await server.ai.write('New.md', 'new\nmore\n', 'Codex')
    render(<ChangesView />)
    fireEvent.click(undoIn(await waitFor(() => within(screen.getByRole('region', { name: /^Claude Code/ })).getByRole('listitem'))))
    expect(await screen.findByText('"New" was changed after Claude Code made it.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: button }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect('New.md' in (await server.disk())).toBe(stays)
  })

  it('offers another name when a deleted note finds its own taken', async () => {
    await server.ai.remove('Plan.md')
    const { entries } = await history.list()
    await server.ai.write('Plan.md', 'another\n', 'Codex')
    act(() => store().openChanges({ entry: entries[0], undo: true }))
    render(<ChangesView />)
    expect(await screen.findByText('There is another note called "Plan" now.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Bring it back as "Plan (restored)"' }))
    await waitFor(async () => expect((await server.disk())['Plan (restored).md']).toBe('one\ntwo\nthree\n'))
    expect((await server.disk())['Plan.md']).toBe('another\n')
  })

  it('says that the history is off, and why', async () => {
    Object.defineProperty(history, 'state', { value: { working: false, days: 90, problem: 'The disk is full.' } })
    render(<ChangesView />)
    expect((await screen.findByText('History is off.')).parentElement?.textContent).toContain('The disk is full.')
  })
})

describe('UndoDialog', () => {
  it('shows what it will do, does it, and leaves the way to what needs the reader', async () => {
    const before = await server.disk()
    await server.ai.write('Work/Budget.md', 'Rent 1000\n')
    await server.ai.write('Work/Budget.md', 'Rent 1100\n')
    await server.ai.write('New.md', 'new\n')
    await server.ai.write('Plan.md', 'one\n2\nthree\n')
    await server.ai.write('Plan.md', 'one\nTWO\nthree\n', 'Codex')
    const onClose = vi.fn()
    render(<UndoDialog request={{}} onClose={onClose} />)
    // The one that did something last is chosen.
    const who = (await screen.findByRole('combobox', { name: 'AI' })) as HTMLSelectElement
    expect(who.selectedOptions[0]?.textContent).toBe('Codex')
    fireEvent.change(who, { target: { value: '1' } })
    expect(await screen.findByText('This undoes 4 changes to 3 notes.')).toBeTruthy()
    expect(screen.getByText('will be deleted')).toBeTruthy()
    expect((await server.disk())['Work/Budget.md']).toBe('Rent 1100\n')

    fireEvent.click(screen.getByRole('button', { name: 'Undo 4 changes' }))
    expect(await screen.findByText('Undid 3 changes. 1 needs you: "Plan".')).toBeTruthy()
    expect(await server.disk()).toEqual({ ...before, 'Plan.md': 'one\nTWO\nthree\n' })
    fireEvent.click(screen.getByRole('button', { name: 'Plan' }))
    expect(onClose).toHaveBeenCalled()
    expect(store().changesFocus?.entry?.path).toBe('Plan.md')
  })

  it('names an AI that calls itself like the reader as an AI', async () => {
    await server.ai.write('Plan.md', '1\n', 'You')
    const { unmount } = render(<UndoDialog request={{}} onClose={() => {}} />)
    const who = (await screen.findByRole('combobox', { name: 'AI' })) as HTMLSelectElement
    expect(who.selectedOptions[0]?.textContent).toBe('You (an AI)')
    fireEvent.click(await screen.findByRole('radio', { name: 'Since…' }))
    fireEvent.change(screen.getByLabelText('Since when'), { target: { value: '2099-01-01T00:00' } })
    expect(await screen.findByText('You (an AI) changed nothing in that time.')).toBeTruthy()
    unmount()
    const { actor } = (await store().adapter!.history!.list({})).entries[0]!
    render(<UndoDialog request={{ group: { actor, from: 0, to: Date.now(), entries: [] } } as never} onClose={() => {}} />)
    expect(await screen.findByRole('dialog', { name: 'Undo what You (an AI) did' })).toBeTruthy()
  })

  it('takes only what was done in the time that is chosen', async () => {
    await server.ai.write('Plan.md', '1\n')
    render(<UndoDialog request={{}} onClose={() => {}} />)
    fireEvent.click(await screen.findByRole('radio', { name: 'Since…' }))
    expect(await screen.findByText('This undoes 1 change to 1 note.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Since when'), { target: { value: '2099-01-01T00:00' } })
    expect(await screen.findByText('Claude Code changed nothing in that time.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('is opened by a group for just that, and stops when it is told to', async () => {
    for (const name of ['A', 'B', 'C']) await server.ai.write(`${name}.md`, `${name}\n`)
    let request: UndoRequest | undefined
    const listen = (event: Event): void => void (request = (event as CustomEvent<UndoRequest>).detail)
    window.addEventListener(UNDO_EVENT, listen)
    const { unmount } = render(<ChangesView />)
    fireEvent.click(await screen.findByRole('button', { name: 'Undo all of this…' }))
    window.removeEventListener(UNDO_EVENT, listen)
    unmount()

    const { adapter } = store()
    const change = adapter!.change!
    adapter!.change = async (...args) => {
      const answer = await change(...args)
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
      return answer
    }
    render(<UndoDialog request={request!} onClose={() => {}} />)
    expect(await screen.findByRole('dialog', { name: 'Undo what Claude Code did' })).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Undo 3 changes' }))
    expect(await screen.findByText('Undid 1 change. 2 changes were left as they are.')).toBeTruthy()
    expect(Object.keys(await server.disk()).sort()).toEqual(['A.md', 'B.md', 'Plan.md', 'Work/Budget.md'])
  })
})
