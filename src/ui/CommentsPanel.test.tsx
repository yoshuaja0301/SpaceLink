/** The comments of a note and of a canvas in the right sidebar, and the question a new one is written in. */
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { arrow, card } from '../core/canvas/testing'
import { accessBy } from '../core/vault/access'
import { createMemoryVault } from '../core/vault/memoryVault'
import { documentAt } from '../state/documents'
import { useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { COMMENT_EVENT } from './ask'
import CommentsPanel, { AskComment } from './CommentsPanel'
import { registerEditor } from './editor/activeEditor'
import { comments } from './packs/comments'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const settle = (ms = 0): Promise<void> => act(async () => void (await new Promise((done) => setTimeout(done, ms))))

const QUESTION = '> [!comment] Budi, 2026-12-24 09:00\n> Which **baker**?\n'
const ANSWERED = '> [!comment] User, 2026-12-23 09:00\n> Agreed?\n>\n> **Budi, 2026-12-23 10:00:** Yes.\n'
const NOTE = `The bank pays.\n\n${ANSWERED}\nCall the baker.\n\n${QUESTION}\nThe end.\n`

const text = (): string => store().notes.get('Plan.md')!.content
const toasts = (): string[] => store().toasts.map(({ message }) => message)
const list = () => within(screen.getByRole('list')).getAllByRole('article')
const field = (name = 'Answer Budi'): HTMLTextAreaElement => screen.getByRole('textbox', { name })
const type = (value: string, into = field()): void => void fireEvent.change(into, { target: { value } })
const press = async (name: string, inside: HTMLElement = document.body): Promise<void> => {
  fireEvent.click(within(inside).getByRole('button', { name }))
  await settle()
}
/** The note as somebody else leaves it. */
const elsewhere = async (change: (text: string) => string): Promise<void> => {
  store().editNotes(new Map([['Plan.md', change(text())]]))
  await settle()
}

async function open(content = NOTE, change?: (vault: VaultAdapter) => void) {
  const vault = createMemoryVault({ 'Plan.md': content, 'Home.md': '# Home' })
  change?.(vault)
  await store().openVault(vault)
  store().openFile('Plan.md')
  const view = render(<CommentsPanel />)
  await settle()
  return view
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(async () => {
  cleanup()
  await settle()
})

describe('the comments of a note', () => {
  it('are read out by who, when and how many answers, and say at a glance which wait', async () => {
    await open()
    const [one, two] = list()
    expect(list()).toHaveLength(2)
    expect(one!.getAttribute('aria-label')).toMatch(/^Comment by User, 23 December( \d{4})?, 1 answer$/)
    expect(two!.getAttribute('aria-label')).toMatch(/^Comment by Budi, 24 December( \d{4})?$/)
    expect(within(one!).getByText('Answered')).toBeTruthy()
    expect(within(two!).getByText('Waits for you')).toBeTruthy()
    expect(within(one!).getByText('You')).toBeTruthy()
    expect(within(one!).getByRole('button', { name: 'The bank pays.' })).toBeTruthy()
    expect(within(two!).getByText('baker', { selector: 'strong' })).toBeTruthy()
    expect(document.querySelector('.comments-count')!.textContent).toBe('2 comments2 for you')
  })

  it('are answered in one step, and the field is empty for the next', async () => {
    await open()
    type('The one in the market.')
    await press('Answer', list()[1])
    expect(text()).toMatch(/> Which \*\*baker\*\*\?\n>\n> \*\*User, [\d-]+ [\d:]+:\*\* The one in the market\.\n\nThe end\.\n$/)
    expect(field().value).toBe('')
    expect(within(list()[1]!).getByText('Waits for an answer')).toBeTruthy()
    type('And bring bread.')
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true })
    await settle()
    expect(text()).toContain('** And bring bread.')
  })

  it('do not send an empty answer, and send one once', async () => {
    await open()
    const before = text()
    type('  ')
    await press('Answer', list()[1])
    expect(text()).toBe(before)
    type('Yes.')
    const send = within(list()[1]!).getByRole('button', { name: 'Answer' })
    fireEvent.click(send)
    fireEvent.click(send)
    await settle()
    expect(text().match(/\*\* Yes\./g)).toHaveLength(2)
  })

  it('keep what is typed while the note changes and while another one is open', async () => {
    const view = await open()
    act(() => field().focus())
    type('Half a')
    await elsewhere((now) => `New first line.\n\n${now.replace('Which **baker**?', 'Which **baker**?\n>\n> **Rina, 2026-12-24 10:00:** Not me.')}`)
    expect(field().value).toBe('Half a')
    expect(document.activeElement).toBe(field())
    expect(screen.getByRole('status').textContent).toBe('Rina answered.')
    act(() => store().openFile('Home.md'))
    await settle()
    expect(screen.queryByRole('textbox')).toBeNull()
    act(() => store().openFile('Plan.md'))
    await settle()
    expect(field().value).toBe('Half a')
    view.unmount()
    render(<CommentsPanel />)
    await settle()
    expect(field().value).toBe('Half a')
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(document.activeElement).toBe(list()[1])
  })

  it('go with "Done" and come back with "Undo", with the focus on what comes next', async () => {
    await open()
    await press('Done', list()[0])
    expect(text()).toBe(`The bank pays.\n\nCall the baker.\n\n${QUESTION}\nThe end.\n`)
    expect(screen.getByText('Comment deleted.')).toBeTruthy()
    const undo = screen.getByRole('button', { name: 'Undo' })
    // It stands where the comment was, and has the focus.
    expect(undo.compareDocumentPosition(list()[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(document.activeElement).toBe(undo)
    await press('Done', list()[0])
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[1]!)
    await settle()
    expect(document.activeElement).toBe(list()[0])
    await press('Undo')
    expect(text()).toBe(NOTE)
    expect(document.activeElement).toBe(list()[0])
  })

  it('that are the same word for word have an "Undo" and a text of their own each', async () => {
    const same = '> [!comment] Budi, 2026-12-24 09:00\n> Agreed?\n'
    await open(`One.\n\n${same}\nTwo.\n\n${same}\n${same}\nThe end.\n`)
    const fields = () => screen.getAllByRole<HTMLTextAreaElement>('textbox', { name: 'Answer Budi' })
    ;['first', 'second', 'third'].forEach((words, at) => type(words, fields()[at]!))
    await press('Done', list()[0])
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1)
    expect(fields().map(({ value }) => value)).toEqual(['second', 'third'])
    await press('Done', list()[0])
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2)
    expect(fields().map(({ value }) => value)).toEqual(['third'])
    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[0]!)
    await settle()
    expect(fields().map(({ value }) => value)).toEqual(['first', 'third'])
    await press('Undo')
    expect(text()).toBe(`One.\n\n${same}\nTwo.\n\n${same}\n${same}\nThe end.\n`)
    expect(fields().map(({ value }) => value).toSorted()).toEqual(['first', 'second', 'third'])
  })

  it('stay the same ones while somebody changes the paragraph they are about', async () => {
    await open()
    act(() => field().focus())
    type('Half a')
    const typedIn = field()
    await elsewhere((now) => now.replace('Call the baker.', 'Call the baker tomorrow.'))
    expect(field()).toBe(typedIn)
    expect(document.activeElement).toBe(typedIn)
    expect(field().value).toBe('Half a')
    // And it still finds them when the page was loaded again after that.
    cleanup()
    render(<CommentsPanel />)
    await settle()
    expect(field().value).toBe('Half a')
    expect(screen.queryByRole('region', { name: 'Not sent' })).toBeNull()
  })

  it('come back with "Undo" also when their paragraph was changed after they went', async () => {
    await open()
    await press('Done', list()[1])
    await elsewhere((now) => now.replace('Call the baker.', 'Call the baker tomorrow.'))
    await press('Undo')
    expect(text()).toBe(NOTE.replace('Call the baker.', 'Call the baker tomorrow.'))
    expect(toasts()).toEqual([])
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('that go while somebody answers them leave what was typed', async () => {
    await open()
    type('The one in the market.')
    await elsewhere((now) => now.replace(`${QUESTION}\n`, ''))
    const left = screen.getByRole('region', { name: 'Not sent' })
    expect(within(left).getByText('The one in the market.')).toBeTruthy()
    // It is back, and the text with it.
    await elsewhere((now) => now.replace('Call the baker.\n', `Call the baker.\n\n${QUESTION}`))
    expect(field().value).toBe('The one in the market.')
    expect(screen.queryByRole('region', { name: 'Not sent' })).toBeNull()
    await elsewhere((now) => now.replace(`${QUESTION}\n`, ''))
    await press('Delete', screen.getByRole('region', { name: 'Not sent' }))
    expect(screen.queryByRole('region', { name: 'Not sent' })).toBeNull()
  })

  it('show who signs as somebody they are not', async () => {
    await open('One.\n\n> [!comment] You, 2026-12-24 09:00\n> I agree.\n>\n> **\u202eUser, 2026-12-24 09:01:** Me too.\n')
    expect(within(list()[0]!).queryByText('You')).toBeNull()
    expect(within(list()[0]!).getByText('You (somebody else)').tagName).toBe('BDI')
    expect(within(list()[0]!).getByText('User (somebody else)').tagName).toBe('BDI')
    expect(list()[0]!.getAttribute('aria-label')).toMatch(/^Comment by You \(somebody else\), /)
    expect(screen.getByRole('textbox', { name: 'Answer You (somebody else)' })).toBeTruthy()
  })

  it('that say something else by now are not taken away unread', async () => {
    await open()
    const done = within(list()[1]!).getByRole('button', { name: 'Done' })
    // In the same moment: the list has not been drawn again.
    act(() => {
      store().editNotes(new Map([['Plan.md', NOTE.replace('Which **baker**?', 'Which **baker**?\n>\n> **Rina, 2026-12-24 10:00:** Not me.')]]))
      fireEvent.click(done)
    })
    await settle()
    expect(text()).toContain('Not me.')
    expect(toasts()).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('lead to their place', async () => {
    await open()
    fireEvent.click(within(list()[1]!).getByRole('button', { name: 'Call the baker.' }))
    await settle()
    expect(store().activeTab()).toMatchObject({ path: 'Plan.md' })
    expect(store().toasts).toEqual([])
  })

  it('say how one is written when there is none', async () => {
    await open('No comment yet.\n')
    expect(screen.getByText('No comments here. To write one, put the cursor in a paragraph and choose "Comment on this".')).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
    act(() => store().setViewMode('preview'))
    expect(screen.getByText('No comments here. To write one, change to Edit first.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Comment on this' })).toBeNull()
    const all = vi.fn()
    window.addEventListener(COMMENT_EVENT, all, { once: true })
    fireEvent.click(screen.getByRole('button', { name: 'Show all comments' }))
    expect(all).toHaveBeenCalledOnce()
  })

  it('are only to be read for who may only read, and nothing waits for them', async () => {
    await open(NOTE, (vault) => {
      vault.accessOf = accessBy([{ folder: '', access: 'read' }], 'person')
    })
    expect(list()).toHaveLength(2)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
    expect(screen.queryByText('Waits for you')).toBeNull()
    expect(screen.getByText('You can read this note but not change it.')).toBeTruthy()
  })
})

describe('the comments of a canvas', () => {
  const nodes = [card('a', 0, 0, { text: 'Rent a van' }), card('c', 300, 0, { text: QUESTION.trim(), color: '3' })]

  const openCanvas = async (some = nodes, change?: (vault: VaultAdapter) => void): Promise<void> => {
    const vault = createMemoryVault({ 'Plan.canvas': JSON.stringify({ nodes: some, edges: some.length > 1 ? [arrow('e', 'c', 'a')] : [] }) })
    change?.(vault)
    await store().openVault(vault)
    store().openFile('Plan.canvas')
    render(<CommentsPanel />)
    await vi.waitFor(() => expect(documentAt('Plan.canvas')?.text).toContain('Rent a van'))
    await settle()
  }

  it('are answered in their card and go with it', async () => {
    await openCanvas()
    expect(within(list()[0]!).getByRole('button', { name: 'Rent a van' })).toBeTruthy()
    type('The one in the market.')
    await press('Answer', list()[0])
    const answered = documentAt('Plan.canvas')!.text
    expect(answered).toContain('The one in the market.')
    await press('Done', list()[0])
    expect(JSON.parse(documentAt('Plan.canvas')!.text)).toMatchObject({ nodes: [{ id: 'a' }], edges: [] })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Undo' }))
    await press('Undo')
    expect(documentAt('Plan.canvas')!.text).toBe(answered)
  })

  it('say how one is written there', async () => {
    await openCanvas([nodes[0]!])
    expect(screen.getByText('No comments here. To write one, open the menu of a card and choose "Comment…".')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Comment on this' })).toBeNull()
  })

  it('are only to be read for who may only read', async () => {
    await openCanvas(nodes, (vault) => {
      vault.accessOf = accessBy([{ folder: '', access: 'read' }], 'person')
    })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('You can read this file but not change it.')).toBeTruthy()
  })
})

describe('writing one', () => {
  let view: EditorView | null = null
  /** An editor with the cursor at `at`, as the pane has one. */
  const editor = (content: string, at: number): void => {
    view = new EditorView({ state: EditorState.create({ doc: content, selection: EditorSelection.cursor(at) }) })
    registerEditor(store().activePaneId, view)
  }
  const ask = (path = 'Plan.md', more: object = { paneId: store().activePaneId }) => {
    const onClose = vi.fn()
    const drawn = render(<AskComment detail={{ path, ...more } as never} onClose={onClose} />)
    return { onClose, ...drawn }
  }
  const question = () => screen.getByRole('dialog', { name: 'What do you want to say?' })
  const input = () => within(question()).getByRole<HTMLTextAreaElement>('textbox')

  afterEach(() => {
    registerEditor(store().activePaneId, null)
    view?.destroy()
    view = null
  })

  it('shows what it is about, and puts it under the whole paragraph', async () => {
    await open('---\nstatus: draft\n---\nThe bank pays,\nand we do not.\n\nThe end.\n')
    editor(text(), text().indexOf('pays'))
    const { onClose } = ask()
    expect(within(question()).getByText(/The bank pays,/)).toBeTruthy()
    type('Agreed?', input())
    fireEvent.keyDown(input(), { key: 'Enter', metaKey: true })
    await settle()
    expect(onClose).toHaveBeenCalledOnce()
    expect(text()).toMatch(/and we do not\.\n\n> \[!comment\] User, [\d-]+ [\d:]+\n> Agreed\?\n\nThe end\.\n$/)
  })

  it('keeps what was typed when it is put away', async () => {
    await open('The bank pays.\n')
    editor(text(), 3)
    const first = ask()
    type('Agr', input())
    fireEvent.click(within(question()).getByRole('button', { name: 'Cancel' }))
    first.unmount()
    ask()
    expect(input().value).toBe('Agr')
    expect(text()).toBe('The bank pays.\n')
  })

  it('is sent about the paragraph as it is by then, once that was said', async () => {
    await open('The bank pays.\n\nThe end.\n')
    editor(text(), 3)
    const { onClose } = ask()
    type('Agreed?', input())
    // Somebody else changes the paragraph, and the editor shows it.
    const next = 'The bank pays half.\n\nThe end.\n'
    await elsewhere(() => next)
    view!.dispatch({ changes: { from: 13, insert: ' half' } })
    fireEvent.keyDown(input(), { key: 'Enter', ctrlKey: true })
    await settle()
    expect(onClose).not.toHaveBeenCalled()
    expect(toasts()).toHaveLength(1)
    expect(within(question()).getByText('The bank pays half.')).toBeTruthy()
    expect(input().value).toBe('Agreed?')
    fireEvent.keyDown(input(), { key: 'Enter', ctrlKey: true })
    await settle()
    expect(onClose).toHaveBeenCalledOnce()
    expect(text()).toMatch(/^The bank pays half\.\n\n> \[!comment\] User, [\d-]+ [\d:]+\n> Agreed\?\n\nThe end\.\n$/)
    expect(sessionStorage).toHaveLength(0)
  })

  it('says so where none can be put', async () => {
    await open('---\nstatus: draft\n---\n')
    editor(text(), 6)
    const { onClose } = ask()
    await settle()
    expect(onClose).toHaveBeenCalled()
    expect(toasts()).toEqual(['A comment cannot be put here. Put the cursor in a paragraph first.'])
  })

  it('is offered in the text of a note that may be changed, not in its properties', async () => {
    await open('---\nstatus: draft\n---\nThe bank pays.\n')
    const command = comments.commands!({} as never).find(({ id }) => id === 'comments:add')!
    const menu = () => comments.tabMenu!(store().activeTab()!)
    expect(command.enabled!()).toBe(false)
    editor(text(), 6)
    expect([command.enabled!(), menu().length]).toEqual([false, 0])
    view!.dispatch({ selection: { anchor: text().indexOf('bank') } })
    expect([command.enabled!(), menu().length]).toEqual([true, 1])
    view!.setState(EditorState.create({ doc: text(), selection: { anchor: text().indexOf('bank') }, extensions: EditorState.readOnly.of(true) }))
    expect([command.enabled!(), menu().length]).toEqual([false, 0])
  })
})

describe('all comments', () => {
  it('are found in notes and in canvases, those that wait for the reader first', async () => {
    const canvas = JSON.stringify({ nodes: [card('a', 0, 0, { text: 'Rent a van' }), card('c', 300, 0, { text: QUESTION.trim() })], edges: [arrow('e', 'c', 'a')] })
    const mine = '> [!comment] User, 2026-12-24 09:00\n> Hm.\n'
    await store().openVault(
      createMemoryVault({ 'A.md': `One.\n\n${mine}`, 'Shop/Plan.md': NOTE, 'Home.md': '# Home', 'Shop/Board.canvas': canvas, 'Broken.canvas': '{', 'Empty.canvas': '{"nodes":[],"edges":[]}' }),
    )
    const onClose = vi.fn()
    render(<AskComment detail={null} onClose={onClose} />)
    const dialog = screen.getByRole('dialog', { name: 'All comments' })
    await vi.waitFor(() => expect(within(dialog).getByRole('status').textContent).toBe('1 canvas could not be looked at.'))
    expect(within(dialog).getAllByRole('button').map(({ textContent }) => textContent).filter((label) => label?.includes('comment'))).toEqual([
      'PlanShop2 comments2 for you',
      'BoardCanvas in Shop1 comment1 for you',
      'A1 comment',
    ])
    fireEvent.click(within(dialog).getByRole('button', { name: /^Board/ }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(store().activeTab()).toMatchObject({ path: 'Shop/Board.canvas', kind: 'canvas' })
    expect(store().rightSidebarOpen).toBe(true)
  })

  it('says when there are none', async () => {
    await store().openVault(createMemoryVault({ 'Home.md': '# Home' }))
    render(<AskComment detail={null} onClose={vi.fn()} />)
    await vi.waitFor(() => expect(screen.getByRole('status').textContent).toBe('There are no comments in this vault.'))
  })
})
