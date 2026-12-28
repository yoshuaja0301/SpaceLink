/// <reference types="node" />
/** What waits for a decision, on the screen, beside a real server that keeps it. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAppStore } from '../state/store'
import type { Proposal, VaultHistory } from '../types'
import { ChangesView } from './ChangesView'
import { DialogHost } from './DialogHost'
import { keepOwnText, ownTexts } from './suggestions'
import { changes } from './packs/changes'
import { startTestServer } from './testing/syncServer'
import type { TestServer } from './testing/syncServer'
import { lookAgain } from './waiting'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const PLAN = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n'
const LONG = { timeout: 5000 }
let server: TestServer
let history: VaultHistory
let streams: EventTarget[] = []

/** The event stream, which jsdom has none of. */
class Stream extends EventTarget {
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor() {
    super()
    streams.push(this)
  }
  close(): void {
    streams = streams.filter((stream) => stream !== this)
  }
}
/** Say what the server would have said about its newest suggestions. */
const heard = (proposal: Pick<Proposal, 'id' | 'path'>, state: 'waiting' | 'settled'): void =>
  act(() => {
    const data = JSON.stringify({ id: proposal.id, path: proposal.path, state })
    for (const stream of streams) stream.dispatchEvent(new MessageEvent('proposal', { data }))
  })

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('EventSource', Stream)
  useAppStore.setState(PRISTINE, true)
  server = await startTestServer({ 'Plan.md': PLAN, 'List.md': 'bread\n', 'Work/Budget.md': 'Rent 900\n' }, { asks: true })
  history = await server.open()
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await server.close()
})

const waiting = async (): Promise<Proposal[]> => (await history.proposals!({ state: 'waiting' })).proposals
const onDisk = async (path: string): Promise<string | undefined> => (await server.disk())[path]
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const show = (): void => {
  render(
    <>
      <ChangesView />
      <DialogHost />
    </>,
  )
}
const review = (): void => {
  store().openChanges({ waiting: true })
  show()
}
const row = (path: string): Promise<HTMLElement> => screen.findByRole('button', { name: new RegExp(`^${path}`) }, LONG)
const open = async (path: string): Promise<HTMLElement> => {
  fireEvent.click(await row(path))
  await screen.findByRole('heading', { name: path })
  return document.querySelector<HTMLElement>('.change-detail')!
}
const press = (name: string | RegExp): void => void fireEvent.click(screen.getByRole('button', { name }))

describe('what waits', { timeout: 30_000 }, () => {
  it('is the first thing the tab shows when there is any, in groups of who suggested it', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    await server.ai.remove('Work/Budget.md')
    await server.ai.write('List.md', 'milk\n', 'Codex')
    useAppStore.setState({ waitingCount: 3 })
    show()
    expect((await screen.findByRole('tab', { name: 'Waiting (3)' })).getAttribute('aria-selected')).toBe('true')
    const group = await screen.findByRole('region', { name: /^Claude Code · today .* · 2 suggestions$/ })
    expect(screen.getByRole('region', { name: /^Codex · today .* · 1 suggestion$/ })).toBeTruthy()
    expect(within(group).getAllByRole('listitem')).toHaveLength(2)
    expect((await row('Budget')).textContent).toContain('Delete this note')
    await waitFor(() => expect(within(group).getByRole('button', { name: /^Plan/ }).textContent).toContain('1 line added, 1 line removed'))
    // The other part is a key away.
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Waiting (3)' }), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'All changes' }))
    expect(await screen.findByRole('group', { name: 'Whose changes' })).toBeTruthy()
  })

  it('never calls an AI like the person who decides', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'), 'You')
    await server.ai.write('List.md', 'milk\n', 'You')
    review()
    const group = await screen.findByRole('region', { name: /^You \(an AI\) · today .* · 2 suggestions$/ })
    expect(within(group).getByRole('heading').textContent).toMatch(/^You \(an AI\)/)
    press('Reject all…')
    expect(await screen.findByRole('dialog', { name: 'Reject 2 suggestions by You (an AI)?' })).toBeTruthy()
    press('Cancel')
    const detail = await open('Plan')
    expect(detail.textContent).toContain('You (an AI)')
    press('Reject…')
    expect(await screen.findByRole('dialog', { name: 'Reject You (an AI)\'s change to "Plan"?' })).toBeTruthy()
  })

  it('says when nothing does, and shows all changes unless it was asked for', async () => {
    show()
    expect(screen.getByRole('tab', { name: 'All changes' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: 'Waiting' }))
    expect(await screen.findByText('Nothing is waiting for you.')).toBeTruthy()
  })

  it('has no parts on a server that keeps no suggestions', async () => {
    const { proposals: _, ...without } = { ...history, state: history.state }
    useAppStore.setState({ adapter: { ...store().adapter!, history: without } })
    show()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByRole('group', { name: 'Whose changes' })).toBeTruthy()
  })

  it('accepts the parts that are left on, says so, and goes on at the next row', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2').replace('six', '6'))
    await server.ai.write('List.md', 'milk\n')
    review()
    await open('Plan')
    const boxes = await screen.findAllByRole('checkbox', { name: /^Use this part/ })
    expect(boxes.map((box) => (box as HTMLInputElement).checked)).toEqual([true, true])
    fireEvent.click(boxes[1]!)
    fireEvent.click(boxes[0]!)
    expect(screen.getByRole('button', { name: 'Accept 0 of 2 parts' })).toHaveProperty('disabled', true)
    fireEvent.click(boxes[0]!)
    press('Accept 1 of 2 parts')
    await waitFor(() => expect(toasts()).toContain('Accepted Claude Code\'s change to "Plan".'), LONG)
    expect(await onDisk('Plan.md')).toBe(PLAN.replace('two', '2'))
    expect(await screen.findByRole('tab', { name: 'Waiting (1)' })).toBeTruthy()
    const next = await row('List')
    await waitFor(() => expect(document.activeElement).toBe(next))
  })

  it('has one part without a box', async () => {
    await server.ai.write('List.md', 'milk\n')
    review()
    await open('List')
    const difference = await screen.findByRole('group', { name: 'What would change' })
    expect(difference.textContent).toContain('−Removed: bread+Added: milk')
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open note' }))
    expect(store().activeNote()?.path).toBe('List.md')
  })

  it('asks where the person wrote something else on the same line, and does not take "none of it" for a yes', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    store().setNoteContent('Plan.md', PLAN.replace('two', 'zwei'))
    review()
    await open('Plan')
    await screen.findByRole('group', { name: 'What would change' })
    press('Accept')
    const keep = await screen.findByRole('radio', { name: 'Keep what is there now' }, LONG)
    expect(keep).toHaveProperty('checked', true)
    expect(screen.getByRole('button', { name: 'Accept with these choices' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('radio', { name: 'Use the suggestion' }))
    press('Accept with these choices')
    await waitFor(async () => expect(await onDisk('Plan.md')).toBe(PLAN.replace('two', '2')), LONG)
  })

  it('lets the person write in the text first; leaving it asks, and what is typed outlives the tab', async () => {
    await server.ai.write('List.md', 'bread\ncaviar\n')
    review()
    await open('List')
    await screen.findByRole('group', { name: 'What would change' })
    press('Edit first')
    const field = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'The text to accept' }, LONG)
    expect((await field()).value).toBe('bread\ncaviar\n')
    fireEvent.change(await field(), { target: { value: 'bread\nolives\n' } })
    press('Cancel')
    await waitFor(() => expect(store().dialog).toMatchObject({ title: 'Throw away what you typed?' }))
    act(() => store().resolveDialog(false))
    expect((await field()).value).toBe('bread\nolives\n')

    // The tab goes, and so does everything it held.
    cleanup()
    store().openChanges({ proposal: (await waiting())[0]!.id })
    show()
    expect((await field()).value).toBe('bread\nolives\n')
    press('Accept')
    await waitFor(async () => expect(await onDisk('List.md')).toBe('bread\nolives\n'), LONG)
    await waitFor(() => expect(ownTexts()).toEqual({}))
  })

  it('keeps what was typed when somebody else decides meanwhile', async () => {
    await server.ai.write('List.md', 'caviar\n')
    review()
    await open('List')
    await screen.findByRole('group', { name: 'What would change' })
    press('Edit first')
    fireEvent.change(await screen.findByRole('textbox', { name: 'The text to accept' }, LONG), { target: { value: 'olives\n' } })
    const [proposal] = await waiting()
    await history.settle!(proposal!.id, 'rejected')
    press('Accept')
    await waitFor(() => expect(toasts()).toContain('That suggestion was already rejected.'), LONG)
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'The text to accept' }).value).toBe('olives\n')
    expect(screen.getByRole('button', { name: 'Accept' })).toHaveProperty('disabled', true)
    expect(screen.getAllByRole('button', { name: 'Copy your text' }).length).toBeGreaterThan(0)
    expect(await onDisk('List.md')).toBe('bread\n')
    // Also from the list, where nothing else leads to it any more.
    cleanup()
    review()
    const left = await screen.findByRole('region', { name: 'Texts you typed' }, LONG)
    fireEvent.click(within(left).getByRole('button', { name: 'Throw it away' }))
    expect(screen.queryByRole('region', { name: 'Texts you typed' })).toBeNull()
  })

  it('keeps what is typed in the text after it was sent', async () => {
    await server.ai.write('List.md', 'caviar\n')
    review()
    await open('List')
    await screen.findByRole('group', { name: 'What would change' })
    press('Edit first')
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'The text to accept' }, LONG)
    fireEvent.change(field, { target: { value: 'olives\n' } })
    const { fetch } = globalThis
    let send = (): void => {}
    const held = new Promise<void>((go) => (send = go))
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      if (args[1]?.method === 'PUT') await held
      return fetch(...args)
    })
    press('Accept')
    fireEvent.change(field, { target: { value: 'olives\nand bread\n' } })
    send()
    await waitFor(async () => expect(await onDisk('List.md')).toBe('olives\n'), LONG)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept' })).toHaveProperty('disabled', true))
    expect((await screen.findAllByRole('button', { name: 'Copy your text' })).length).toBeGreaterThan(0)
    expect(field.value).toBe('olives\nand bread\n')
    expect(Object.values(ownTexts()).map((own) => own.text)).toEqual(['olives\nand bread\n'])
  })

  it('shows a text that is left over, and copies it on a page without https', async () => {
    await server.ai.write('List.md', 'caviar\n')
    const [proposal] = await waiting()
    keepOwnText(proposal!.id, { path: 'List.md', from: 'bread\n', made: 'caviar\n', text: 'olives\n' })
    await history.settle!(proposal!.id, 'rejected')
    review()
    const left = await screen.findByRole('region', { name: 'Texts you typed' }, LONG)
    expect(within(left).getByRole<HTMLTextAreaElement>('textbox', { name: 'What you typed for "List"' }).value).toBe('olives\n')
    // jsdom has no clipboard, like a page that came over plain http.
    let copied = ''
    document.execCommand = () => {
      copied = document.querySelector<HTMLTextAreaElement>('body > textarea')!.value
      return true
    }
    fireEvent.click(within(left).getByRole('button', { name: 'Copy your text' }))
    await waitFor(() => expect(toasts()).toContain('Copied.'))
    expect(copied).toBe('olives\n')
  })

  it('asks anew where the note says something else by now, without the choice made before', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    store().setNoteContent('Plan.md', PLAN.replace('two', 'zwei'))
    review()
    await open('Plan')
    await screen.findByRole('group', { name: 'What would change' })
    press('Accept')
    fireEvent.click(await screen.findByRole('radio', { name: 'Use the suggestion' }, LONG))
    store().setNoteContent('Plan.md', PLAN.replace('two', 'deux'))
    press('Accept with these choices')
    await screen.findByText('deux', {}, LONG)
    expect(screen.getByRole('radio', { name: 'Keep what is there now' })).toHaveProperty('checked', true)
    expect(await onDisk('Plan.md')).toBe(PLAN.replace('two', 'deux'))
  })

  it('turns one down and tells the AI why; a reason is not lost to a server that is away', async () => {
    await server.ai.write('Plan.md', '2\n')
    review()
    await open('Plan')
    press('Reject…')
    const dialog = await screen.findByRole('dialog')
    const why = () => within(screen.getByRole('dialog')).getByRole<HTMLTextAreaElement>('textbox', { name: 'Why? The AI will be told.' })
    fireEvent.change(why(), { target: { value: 'Keep the old dates.' } })
    const { fetch } = globalThis
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(await within(dialog).findByText('The server cannot be reached. Try again in a moment.', {}, LONG)).toBeTruthy()
    vi.stubGlobal('fetch', fetch)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    press('Reject…')
    expect(why().value).toBe('Keep the old dates.')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reject' }))
    await waitFor(() => expect(toasts()).toContain('Rejected Claude Code\'s change to "Plan".'), LONG)
    expect((await history.proposals!({ state: 'settled' })).proposals).toMatchObject([{ result: 'rejected', reason: 'Keep the old dates.' }])
    expect(await screen.findByText('Nothing is waiting for you.')).toBeTruthy()
    expect(await onDisk('Plan.md')).toBe(PLAN)
  })

  it('accepts a whole group, though the oldest of it goes from the list first', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    await server.ai.write('List.md', 'milk\n')
    await server.ai.rename('Work/Budget.md', 'Work/Money.md')
    store().setNoteContent('List.md', 'eggs\n')
    review()
    fireEvent.click(await screen.findByRole('button', { name: 'Accept all' }, LONG))
    await waitFor(() => expect(toasts()).toContain('Accepted 2 suggestions. 1 needs you: "List".'), LONG)
    expect(await server.disk()).toEqual({ 'Plan.md': PLAN.replace('two', '2'), 'List.md': 'eggs\n', 'Work/Money.md': 'Rent 900\n' })
    expect(await screen.findByRole('tab', { name: 'Waiting (1)' })).toBeTruthy()
  })

  it('shows what a note to rename holds, and asks again when that is another by then', async () => {
    await server.ai.write('Memory/Note.md', 'harmless\n')
    await server.ai.rename('Memory/Note.md', 'Work/Note.md')
    await server.ai.write('Memory/Note.md', 'something else\n')
    review()
    const detail = await open('Note')
    const holds = () => screen.getByRole('group', { name: 'What it holds now' }).textContent
    await waitFor(() => expect(holds()).toContain('something else'), LONG)
    expect(detail.textContent).toContain('The note was changed after this was suggested. Below is what it holds now.')
    expect(screen.getByRole('group', { name: 'What would change' }).textContent).toContain('Work/Note.md')

    await server.ai.write('Memory/Note.md', 'and again\n')
    press('Accept')
    await screen.findByText('"Note" was changed while you looked at it. What it holds now is shown below.', {}, LONG)
    expect(holds()).toContain('and again')
    expect(await server.disk()).toMatchObject({ 'Memory/Note.md': 'and again\n' })
    expect(await onDisk('Work/Note.md')).toBeUndefined()
    press('Cancel')
    expect(await waiting()).toHaveLength(1)
    // What is on the screen now is what a yes is for.
    press('Accept')
    await waitFor(() => expect(toasts()).toContain('Accepted Claude Code\'s change to "Note".'), LONG)
    expect(await onDisk('Work/Note.md')).toBe('and again\n')
  })

  it('shows a file to rename as what it would be opened as, and one that was not changed without a word', async () => {
    await server.ai.write('Memory/photo.png', '{"nodes":[]}')
    await server.ai.rename('Memory/photo.png', 'Work/Board.canvas')
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:it', revokeObjectURL() {} }))
    await server.ai.write('Memory/Board.canvas', 'x')
    await server.ai.rename('Memory/Board.canvas', 'Work/Picture.png')
    review()
    const detail = await open('Board')
    await waitFor(() => expect(screen.getByRole('group', { name: 'What it holds now' }).textContent).toContain('{"nodes":[]}'), LONG)
    expect(detail.textContent).not.toContain('was changed after')
    press('Back')
    await open('Picture.png')
    expect((await screen.findByRole('img', { name: 'Board, as it is now' }, LONG)).getAttribute('src')).toBe('blob:it')
    // By everybody at once it is taken only as it was when it was suggested.
    await server.ai.write('Memory/Board.canvas', 'y')
    press('Back')
    fireEvent.click(await screen.findByRole('button', { name: 'Accept all' }, LONG))
    await waitFor(() => expect(toasts()).toContain('Accepted 1 suggestion. 1 needs you: "Picture.png".'), LONG)
    expect(await server.disk()).toMatchObject({ 'Work/Board.canvas': '{"nodes":[]}', 'Memory/Board.canvas': 'y' })
  })

  it('turns a whole group down for one reason', async () => {
    await server.ai.write('Plan.md', '2\n')
    await server.ai.write('List.md', 'milk\n')
    review()
    fireEvent.click(await screen.findByRole('button', { name: 'Reject all…' }, LONG))
    const dialog = screen.getByRole('dialog', { name: 'Reject 2 suggestions by Claude Code?' })
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Not now.' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject all' }))
    await waitFor(() => expect(toasts()).toContain('Rejected 2 suggestions.'), LONG)
    const { proposals } = await history.proposals!({ state: 'settled' })
    expect(proposals.map((one) => one.reason)).toEqual(['Not now.', 'Not now.'])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('turns down those the person was asked about, and not one that came while they wrote why', async () => {
    await server.ai.write('Plan.md', '2\n')
    await server.ai.write('List.md', 'milk\n')
    review()
    fireEvent.click(await screen.findByRole('button', { name: 'Reject all…' }, LONG))
    await server.ai.write('Work/Budget.md', 'Rent 950\n')
    await act(() => lookAgain())
    expect(await screen.findByRole('tab', { name: 'Waiting (3)', hidden: true })).toBeTruthy()
    const dialog = screen.getByRole('dialog', { name: 'Reject 2 suggestions by Claude Code?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject all' }))
    await waitFor(() => expect(toasts()).toContain('Rejected 2 suggestions.'), LONG)
    expect((await waiting()).map((one) => one.path)).toEqual(['Work/Budget.md'])
  })

  it('is walked with the arrow keys, and Escape goes back to the row', async () => {
    await server.ai.write('Plan.md', '2\n')
    await server.ai.write('List.md', 'milk\n')
    review()
    const [list, plan] = [await row('List'), await row('Plan')]
    list.focus()
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(plan)
    fireEvent.click(plan)
    fireEvent.keyDown(await screen.findByRole('heading', { name: 'Plan' }), { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(plan))
  })

  it('shows what is somebody else\'s to decide, without the buttons for it', async () => {
    await server.ai.write('Plan.md', '2\n')
    const adapter = store().adapter!
    act(() => useAppStore.setState({ adapter: Object.assign(Object.create(adapter) as typeof adapter, { accessOf: () => 'read' }) }))
    review()
    await open('Plan')
    await screen.findByRole('group', { name: 'What would change' })
    for (const name of ['Accept', 'Edit first', 'Reject…']) expect(screen.getByRole('button', { name })).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: 'Accept all' })).toBeNull()
    expect(store().waitingCount).toBe(0)
  })

  it('says of an accepted one in the history who said yes', async () => {
    await server.ai.write('List.md', 'milk\n')
    review()
    await open('List')
    await screen.findByRole('group', { name: 'What would change' })
    press('Accept')
    await screen.findByText('Nothing is waiting for you.', {}, LONG)
    fireEvent.click(screen.getByRole('tab', { name: 'All changes' }))
    fireEvent.click(await row('List'))
    expect(await screen.findByText(/^Suggested, and accepted by you$/)).toBeTruthy()
  })
})

describe('the shell', { timeout: 30_000 }, () => {
  function Shell() {
    const Background = changes.background!
    const [ribbon] = changes.useRibbon!() ?? []
    return (
      <>
        <Background />
        <button type="button" onClick={ribbon?.run}>
          {ribbon?.label}
        </button>
        {changes.useStatus!()?.map(({ text, onPhones, run }) => (
          <button type="button" key={text} data-phones={onPhones} onClick={run}>
            {text}
          </button>
        ))}
      </>
    )
  }

  it('counts what waits, and tells of a new one at most once a minute', async () => {
    render(<Shell />)
    await waitFor(() => expect(streams).toHaveLength(1))
    expect(screen.getByText('Changes')).toBeTruthy()
    await server.ai.write('Plan.md', '2\n')
    heard((await waiting())[0]!, 'waiting')
    expect((await screen.findByText('1 waiting', {}, LONG)).dataset.phones).toBe('true')
    expect(screen.getByText('Changes, 1 waiting')).toBeTruthy()
    expect(toasts()).toEqual(['Claude Code suggested a change to "Plan".'])

    await server.ai.write('List.md', 'milk\n')
    heard((await waiting())[0]!, 'waiting')
    fireEvent.click(await screen.findByText('2 waiting', {}, LONG))
    expect(store().changesFocus).toMatchObject({ waiting: true })
    expect(store().activeTab()?.kind).toBe('changes')
    expect(toasts()).toHaveLength(1)

    // Decided on elsewhere: gone at once, and not back with the next answer.
    const [one, two] = await waiting()
    for (const proposal of [one!, two!]) await history.settle!(proposal.id, 'rejected')
    heard(one!, 'settled')
    expect(screen.getByText('1 waiting')).toBeTruthy()
    heard(two!, 'settled')
    expect(screen.queryByText(/waiting$/)).toBeNull()
    expect(store().waitingCount).toBe(0)
  })

  it('says nothing over the brain, which lights it, and tells of the next one elsewhere', async () => {
    // More than a minute after what the tests before it were told.
    const now = Date.now() + 120_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    render(<Shell />)
    await waitFor(() => expect(streams).toHaveLength(1))
    store().openView('brain')
    await server.ai.write('Plan.md', '2\n')
    heard((await waiting())[0]!, 'waiting')
    await screen.findByText('1 waiting', {}, LONG)
    expect(toasts()).toEqual([])
    store().openView('graph')
    await server.ai.write('List.md', 'milk\n')
    heard((await waiting())[0]!, 'waiting')
    await screen.findByText('2 waiting', {}, LONG)
    await waitFor(() => expect(toasts()).toEqual(['Claude Code suggested a change to "List".']), LONG)
  })

  it('tells of several at once, and never as if the reader had suggested them', async () => {
    const now = Date.now() + 240_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    render(<Shell />)
    await waitFor(() => expect(streams).toHaveLength(1))
    await server.ai.write('Plan.md', '2\n', 'You')
    await server.ai.write('List.md', 'milk\n', 'You')
    for (const proposal of await waiting()) heard(proposal, 'waiting')
    await waitFor(() => expect(toasts()).toEqual(['You (an AI) suggested 2 changes.']), LONG)
  })

  it('has the command where the server keeps suggestions', () => {
    const command = () => changes.commands!({} as never).find((one) => one.title === 'Review waiting changes')!
    expect(command().enabled!()).toBe(true)
    void command().run()
    expect(store().changesFocus).toMatchObject({ waiting: true })
    useAppStore.setState({ adapter: { ...store().adapter!, history: undefined } })
    expect(command().enabled!()).toBe(false)
  })
})
