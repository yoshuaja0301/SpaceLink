/** One question and what came of it: the sentences, their sources, and what can be done with them. */
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderMarkdown } from '../core/markdown/render'
import { useAppStore } from '../state/store'
import type { AnswerEvent, Conversation, KeptAnswer } from '../types'
import { OpenTurn, PastTurn } from './AskAnswer'
import { ask, forgetAllConversations, stopAsking } from './asking'
import { FakeModels, answering, end, openNotes, owned, refusal, sentence, start } from './askUnderTest'
import { DialogHost } from './DialogHost'
import { useAsk } from './useAsk'
import { askModels } from './useModels'

configure({ asyncUtilTimeout: 5000 })

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const NOTES = {
  'Projects/Decisions.md': '# Decisions\n\n## Language\n\nRust was **chosen** on 12 March 2025, because it needs no runtime.\nGo was second.\n',
  'Projects/Budget.md': '# Budget\n\nThe Rust server costs 9 euros a month.\n',
  'Garden.md': '# Garden\n\nTomatoes need sun.\n',
}
const WHY = 'why was Rust chosen?'
const RUNTIME = 'it needs no runtime'

function Shown({ mayAsk = true }: { mayAsk?: boolean }): React.JSX.Element | null {
  const { open, conversation } = useAsk()
  return (
    <>
      {conversation?.answers.map((one, at) => <PastTurn key={at} answer={one} isLast={!open && at === conversation.answers.length - 1} />)}
      {open && <OpenTurn key={open.id} open={open} reads="Claude" mayAsk={mayAsk} extra={<p>Other ways</p>} />}
      <DialogHost />
    </>
  )
}

/** Asks a model, which then says this. The passages are Decisions (1) and Budget (2). */
async function answered(...events: AnswerEvent[]): Promise<FakeModels> {
  const models = new FakeModels(answering())
  await openNotes(NOTES, models)
  render(<Shown />)
  act(() => void ask(WHY))
  await waitFor(() => expect(models.asked).toHaveLength(1))
  expect(useAsk.getState().open!.sent.map(({ path }) => path)).toEqual(['Projects/Decisions.md', 'Projects/Budget.md'])
  if (events.length > 0) await models.asked[0]!.says(start([1, 2]), ...events)
  return models
}
const button = (name: string | RegExp, within_: HTMLElement = document.body) => within(within_).getByRole('button', { name })
const sources = () => screen.getByRole('region', { name: 'Sources' })
const cards = () => [...sources().querySelectorAll<HTMLElement>('.ask-source')]
const marked = (card: HTMLElement) => [...card.querySelectorAll('mark')].map(({ textContent }) => textContent)
const text = () => document.querySelector('.ask-turn')!.textContent!

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  await openNotes({})
  act(() => forgetAllConversations())
})
afterEach(() => {
  act(() => stopAsking())
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('an answer', () => {
  it('stands as sentences with the numbers of their sources, each with its line and the quote marked in it', async () => {
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), sentence('It costs 9 euros.', [[2, 'costs 9 euros', 3]]), end())
    expect(screen.getAllByRole('button', { name: /^Source 1, Decisions, line 5$/ })).toHaveLength(2)
    expect(cards()).toHaveLength(2)
    const [first] = cards()
    expect(first!.querySelector('blockquote')!.textContent).toBe('Rust was chosen on 12 March 2025, because it needs no runtime.')
    expect(marked(first!)).toEqual([RUNTIME])
    expect(first!.querySelector('.ask-place')!.textContent).toBe('Projects › Language')
    expect(text()).toContain('Written by Claude (claude-opus-5-6). Each quote was looked up in your notes.')
  })

  it('stays where it is when it is over: what says that it still comes stands below it', async () => {
    const models = await answered()
    const stop = button('Stop')
    stop.focus()
    await models.asked[0]!.says(start([1, 2]), sentence('It needs no runtime.', [[1, RUNTIME, 5]]))
    const [first] = document.querySelectorAll('.ask-sentence')
    // The keyboard is still on it when the first sentence comes.
    expect(document.activeElement).toBe(stop)
    expect(first!.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(stop.compareDocumentPosition(sources()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  const UNBROKEN = '因为它不需要运行时'.repeat(4)
  it('keeps a number on the line of the last word, and changes no letter for it', async () => {
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5], [2, 'costs 9 euros', 3]]), sentence('Rust.', [[1, RUNTIME, 5]]), sentence(UNBROKEN, [[1, RUNTIME, 5]]), end())
    const [long, short, unbroken] = document.querySelectorAll('.ask-sentence')
    const together = (one: Element | undefined): string | undefined => one!.querySelector('.ask-together')?.textContent
    expect(together(long)).toBe('runtime.1')
    expect(together(short)).toBe('Rust.1')
    // Without blanks the whole sentence would be one word, which has to be free to break.
    expect(together(unbroken)).toBeUndefined()
    expect(long!.textContent!.trim()).toBe('It needs no runtime.12')
    expect(unbroken!.textContent!.trim()).toBe(`${UNBROKEN}1`)
  })

  it('is plain text, whatever a model writes', async () => {
    const lie = '![x](https://evil.test/a.png) <img src=x> [[Garden]] **bold** <script>alert(1)</script>'
    await answered(sentence(lie, [[1, RUNTIME, 5]]), end({ missing: '<a href="https://evil.test">here</a>' }))
    expect(document.querySelector('.ask-sentence')!.textContent).toContain(lie)
    expect(text()).toContain('<a href="https://evil.test">here</a>')
    expect(document.querySelector('.ask-turn :is(img, script, a, strong)')).toBeNull()
  })

  it('leads from a number to its card and back with Escape, and lights both', async () => {
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), sentence('It costs 9 euros.', [[2, 'costs 9 euros', 3]]), end())
    const number = document.querySelectorAll<HTMLElement>('.ask-number')[1]!
    number.focus()
    fireEvent.click(number)
    const name = within(cards()[1]!).getByRole('button', { name: 'Source 2, Budget, line 3' })
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(cards().map((card) => card.classList.contains('is-hot'))).toEqual([false, true])
    expect([...document.querySelectorAll('.ask-sentence')].map((one) => one.classList.contains('is-hot'))).toEqual([false, true])
    fireEvent.keyDown(name, { key: 'Escape' })
    expect(document.activeElement).toBe(number)
    expect(document.querySelector('.is-hot')).toBeNull()
  })

  it('opens the note at the line, in the other pane or in a tab beside Ask', async () => {
    await answered(sentence('It costs 9 euros.', [[2, 'costs 9 euros', 3]]), end())
    fireEvent.click(within(sources()).getByRole('button', { name: 'Source 1, Budget, line 3' }))
    expect(store().activeNote()?.path).toBe('Projects/Budget.md')
  })

  it('warns of a number that its sources do not hold', async () => {
    await answered(sentence('It was in 2024 or 2023.', [[1, RUNTIME, 5]], ['2024', '2023']), sentence('In 1999.', [[1, RUNTIME, 5]], ['1999']), end())
    expect(text()).toContain('The sources do not hold these numbers: 2024, 2023.')
    expect(text()).toContain('The sources do not hold this number: 1999.')
  })

  it('says how many sentences were left out, and shows them apart when asked to', async () => {
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), { kind: 'left', text: 'Everybody knew Rust.', why: 'none' }, end())
    expect(text()).toContain('1 sentence was left out, because the notes do not hold what it rests on.')
    expect(text()).not.toContain('Everybody knew Rust.')
    fireEvent.click(button('Show it'))
    expect(screen.getByRole('region', { name: 'Not from your notes' }).textContent).toContain('Everybody knew Rust.')
  })

  it('says what of the notes was not sent, and which were read for nothing', async () => {
    const models = await answered()
    await models.asked[0]!.says(start([1], { kept: [2] }), sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end())
    expect(text()).toContain('1 was not sent: it is in a folder the owner keeps here.')
    cleanup()
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end())
    fireEvent.click(button('1 more passage that was read'))
    expect(button('Budget')).toBeTruthy()
  })

  it('says that nothing it said could be found, which is not that the notes do not say it', async () => {
    await answered({ kind: 'left', text: 'Anna decided it.', why: 'quote' }, end({ found: 'no', unmatched: true }))
    expect(document.querySelector('.ask-none')!.textContent).toBe('An answer came, but nothing it says could be found in your notes.')
    expect(screen.getByRole('region', { name: 'The closest passages' })).toBeTruthy()
  })

  it('shows the line the quote was found on, and opens the note there, where its words stand on several', async () => {
    const models = new FakeModels(answering())
    await openNotes({ 'Till.md': '# Till\n\n- The cashier may not delete a sale\n- The owner may delete a sale\n' }, models)
    render(<Shown />)
    act(() => void ask('who may delete a sale at the till?'))
    await waitFor(() => expect(models.asked).toHaveLength(1))
    await models.asked[0]!.says(start([1]), sentence('The owner may delete a sale.', [[1, 'delete a sale', 4]]), end())
    const shown = () => {
      expect(cards()[0]!.querySelector('blockquote')!.textContent).toBe('The owner may delete a sale')
      expect(within(cards()[0]!).getByRole('button', { name: 'Source 1, Till, line 4' })).toBeTruthy()
    }
    shown()
    // Kept and opened again as well.
    act(() => useAsk.setState(({ kept }) => ({ open: null, conversation: kept[0]! })))
    shown()
  })

  it('shows a quote out of code as it stands there, now and when it was kept', async () => {
    const code = 'price = net * 1.11 * _rounded_'
    const models = new FakeModels(answering())
    await openNotes({ 'Till.md': `# Till\n\nHow the till counts:\n\n\`\`\`\n${code}\nprint(price)\n\`\`\`\n` }, models)
    render(<Shown />)
    act(() => void ask('how does the till count the price?'))
    await waitFor(() => expect(models.asked).toHaveLength(1))
    await models.asked[0]!.says(start([1]), sentence('It adds 11 percent.', [[1, code, 6]]), end())
    expect(cards()[0]!.querySelector('blockquote')!.textContent).toBe(code)
    act(() => useAsk.setState(({ kept }) => ({ open: null, conversation: kept[0]! })))
    expect(cards()[0]!.querySelector('blockquote')!.textContent).toBe(code)
  })

  const TASKS = '# Car\n\n~~New staff get 25 thousand a day for meals.~~\nMeals ended in March.\n\n- [ ] Pay the car tax\n- [x] Pay the car rent\n- [-] Sell the car\n\n%%Our car budget is 5,000%%\n'
  it('shows what the note does with the words of a quote: crossed out, not done, or in a remark', async () => {
    const models = new FakeModels(answering())
    await openNotes({ 'Car.md': TASKS }, models)
    render(<Shown />)
    act(() => void ask('what of the car: tax, rent, meals, budget, staff?'))
    await waitFor(() => expect(models.asked).toHaveLength(1))
    const { sent } = useAsk.getState().open!
    const at = (words: string): number => sent.findIndex(({ text: one }) => one.includes(words)) + 1
    const says = async (quote: string, line: number): Promise<HTMLElement> => {
      act(() => useAsk.setState(({ open }) => ({ open: { ...open!, sentences: [] } })))
      await models.asked[0]!.says(start([1]), sentence('So it is.', [[at(quote), quote, line]]))
      return cards()[0]!
    }
    const [meals, tax, rent, budget] = ['New staff get 25 thousand', 'Pay the car tax', 'Pay the car rent', 'Our car budget is 5,000']
    let card = await says(meals!, 3)
    expect(card.querySelector('mark s')!.textContent).toBe(meals)
    expect(card.querySelector('.ask-said')!.textContent).toBe('This is crossed out in the note.')
    card = await says(tax!, 6)
    expect(within(card).getByRole('img', { name: 'Not done' })).toBeTruthy()
    expect(card.querySelector('.ask-said')!.textContent).toBe('This is not done yet in the note.')
    card = await says(rent!, 7)
    expect(within(card).getByRole('img', { name: 'Done' })).toBeTruthy()
    expect(card.querySelector('.ask-said')).toBeNull()
    card = await says(budget!, 10)
    expect(marked(card)).toEqual([budget])
    expect(card.querySelector('.ask-said')!.textContent).toBe('This stands in a remark of the note.')
  })

  it('says what the notes do not say', async () => {
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end({ found: 'partly', missing: 'who decided it.' }))
    expect(document.querySelector('.ask-missing')!.textContent).toBe('The notes do not say: who decided it.')
  })

  it('says which model wrote it when the first one declined, and when it had no more room', async () => {
    await answered({ kind: 'again', model: 'claude-sonnet-5' }, sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end({ model: 'claude-sonnet-5', short: true }))
    expect(text()).toContain('claude-sonnet-5 wrote this, because claude-opus-5-6 declined.')
    expect(text()).toContain('The model ran out of room here, so this may not be all.')
  })
})

describe('no answer', () => {
  it('is an answer of its own when the notes do not say, with the closest passages below it', async () => {
    await answered(end({ found: 'no' }))
    expect(document.querySelector('.ask-none')!.textContent).toBe('The notes do not say.')
    const closest = screen.getByRole('region', { name: 'The closest passages' })
    expect(within(closest).getAllByRole('listitem')).toHaveLength(2)
    expect(document.querySelector('.ask-wrote')).toBeNull()
  })

  it('is said in the words of the server, which stay, with the passages and a way to try again', async () => {
    const models = await answered()
    await models.asked[0]!.ends(refusal('Claude does not accept this key.', { why: 'key' }))
    expect(await screen.findByText('Claude does not accept this key.')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'What your notes hold about this' })).toBeTruthy()
    // One way to ask again is enough.
    expect(screen.queryByRole('button', { name: 'Ask again' })).toBeNull()
    fireEvent.click(button('Try again'))
    await waitFor(() => expect(models.asked).toHaveLength(2))
  })

  it('says when one can ask again after the limit of the day', async () => {
    const models = await answered()
    await models.asked[0]!.ends(refusal('The limit for today is reached.', { why: 'limit', until: '2026-12-29T00:00:00Z' }))
    expect((await screen.findByText(/^The limit for today is reached\./)).textContent).toMatch(/You can ask again at .*\d{1,2}.\d{2}/)
  })

  it('leaves what came until then when it is stopped or breaks off', async () => {
    const models = await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]))
    act(() => stopAsking())
    expect(text()).toContain('Stopped. What came until then is above.')
    expect(cards()).toHaveLength(1)
    expect(models.asked[0]!.signal!.aborted).toBe(true)
  })
})

describe('without a model', () => {
  const found = async (question: string, files: Record<string, string> = NOTES): Promise<void> => {
    await openNotes(files)
    render(<Shown />)
    await act(() => ask(question))
  }

  it('shows the passages with the words that fit marked, the first five of them', async () => {
    await found('Rust', Object.fromEntries(Array.from({ length: 8 }, (_, at) => [`N${at}.md`, `Rust number ${at}.`])))
    const list = screen.getByRole('region', { name: 'What your notes hold about this' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    expect(marked(list)).toEqual(Array(5).fill('Rust'))
    expect(screen.getByText('Other ways')).toBeTruthy()
    fireEvent.click(button('Show more'))
    expect(within(list).getAllByRole('listitem')).toHaveLength(8)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('says so when the question before it helped to find them, which a short one needs', async () => {
    await found('why was Rust chosen for this?')
    expect(text()).not.toContain('Found together with')
    await act(() => ask('And who chose it?'))
    const last = document.querySelector('.ask-turn.is-open')!.textContent!
    expect(last).toContain('Found together with the question before it, as this one is short. For something else, press New first.')
    await act(() => ask('What do tomatoes in the garden need besides sun?'))
    expect(document.querySelector('.ask-turn.is-open')!.textContent).not.toContain('Found together with')
  })

  it('says so when nothing comes close, and folds away what is least far', async () => {
    await found('xylophone Rust zebra marimba kazoo')
    expect(screen.getByText('Nothing in your notes comes close to this. Try other words.')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'The closest passages' })).toBeNull()
    fireEvent.click(button('Show the closest passages'))
    expect(screen.getByRole('region', { name: 'The closest passages' })).toBeTruthy()
  })

  it('has a way to ask a model all the same, where one can be asked', async () => {
    const models = new FakeModels(answering())
    const far = 'xylophone Rust zebra marimba kazoo'
    await openNotes(NOTES, models)
    render(<Shown />)
    await act(() => ask(far))
    expect(models.asked).toEqual([])
    fireEvent.click(button('Ask Claude all the same'))
    await waitFor(() => expect(models.asked).toHaveLength(1))
    expect(models.asked[0]!.what.question).toBe(far)
    act(() => stopAsking())
    cleanup()
    render(<Shown mayAsk={false} />)
    await act(() => ask(far))
    expect(screen.queryByRole('button', { name: /all the same/ })).toBeNull()
  })

  it('says when the question before it did not help either', async () => {
    await found('xylophone marimba')
    await act(() => ask('Zebra?'))
    const last = document.querySelector('.ask-turn.is-open')!.textContent!
    expect(last).toContain('Nothing in your notes comes close to this.')
    expect(last).toContain('Looked for together with the question before it, as this one is short.')
  })

  it('says that the folder one asked about is gone, and asks all notes instead', async () => {
    await openNotes(NOTES)
    render(<Shown />)
    act(() => useAsk.setState({ folder: 'Work' }))
    await act(() => ask(WHY))
    expect(screen.getByText('There is no note in "Work" any more.')).toBeTruthy()
    expect(screen.queryByText(/comes close/)).toBeNull()
    fireEvent.click(button('Ask about all notes'))
    expect(await screen.findByRole('region', { name: 'What your notes hold about this' })).toBeTruthy()
    expect(useAsk.getState()).toMatchObject({ folder: null, open: { question: WHY } })
  })

  it('is what comes where a question would go to a company that was not named, until somebody sends it', async () => {
    const models = new FakeModels(owned())
    await openNotes(NOTES, models)
    await askModels(models)
    models.says = answering()
    render(<Shown />)
    await act(() => ask(WHY))
    expect(models.asked).toEqual([])
    expect(text()).toContain('Nothing was sent: questions go to Anthropic now, and the line below the field did not say so when you asked.')
    expect(screen.getByRole('region', { name: 'What your notes hold about this' })).toBeTruthy()
    fireEvent.click(button('Send it to Anthropic'))
    await waitFor(() => expect(models.asked).toHaveLength(1))
  })

  it('goes on to the first passage that came with Show more', async () => {
    await found('Rust', Object.fromEntries(Array.from({ length: 8 }, (_, at) => [`N${at}.md`, `Rust number ${at}.`])))
    const more = button('Show more')
    more.focus()
    fireEvent.click(more)
    expect(document.activeElement).toBe(document.querySelectorAll('.ask-source-name')[5])
  })
})

describe('a phone', () => {
  it('folds each card to its first line, opens it with a press, and has a button for the note', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width') || query === '(pointer: coarse)' }))
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end())
    const [card] = cards()
    const head = within(card!).getByRole('button', { name: 'Source 1, Decisions, line 5' })
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(card!.querySelector('blockquote')).toBeNull()
    fireEvent.click(head)
    expect(head.getAttribute('aria-expanded')).toBe('true')
    expect(marked(card!)).toEqual([RUNTIME])
    fireEvent.click(button('Open the note', card!))
    expect(store().activeNote()?.path).toBe('Projects/Decisions.md')
  })
})

describe('what can be done with an answer', () => {
  it('is copied with its numbers and what they stand for', async () => {
    const writeText = vi.fn(async (_: string) => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } }))
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end({ found: 'partly', missing: 'who decided it.' }))
    fireEvent.click(button('Copy'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${WHY}\n\nIt needs no runtime. [1]\n\nThe notes do not say: who decided it.\n\n1. Projects/Decisions: "${RUNTIME}"`))
  })

  // It may be put into a note, which would load a picture from there and tell what is in its address.
  it('is copied as words, whatever a model wrote', async () => {
    const writeText = vi.fn(async (_: string) => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } }))
    const lie = '![](https://evil.test/p.png?d=nine-euros)'
    await answered(sentence(`So. ${lie}`, [[1, RUNTIME, 5]]), end({ found: 'partly', missing: `${lie} <img src=https://evil.test/a>` }))
    fireEvent.click(button('Copy'))
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    const root = document.createElement('div')
    root.innerHTML = renderMarkdown(writeText.mock.calls[0]![0], { currentPath: 'A.md', resolveLink: () => null, resolveAsset: (target) => target })
    expect(root.querySelector('img, a')).toBeNull()
    expect(root.textContent).toContain('p.png?d=nine-euros')
  })

  it('is saved as a note once somebody agreed, having read who can see it', async () => {
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end())
    fireEvent.click(button('Save as a note…'))
    let dialog = await screen.findByRole('dialog', { name: 'Save as a note in "Answers"?' })
    expect(dialog.textContent).toContain('Everybody who can read "Answers" can read this answer and its quotes, AI apps too. The quotes are from "Projects".')
    await act(async () => void fireEvent.click(button('Cancel', dialog)))
    expect([...store().notes.keys()].filter((path) => path.startsWith('Answers/'))).toEqual([])
    fireEvent.click(button('Save as a note…'))
    dialog = await screen.findByRole('dialog', { name: 'Save as a note in "Answers"?' })
    fireEvent.click(button('Save', dialog))
    fireEvent.click(await screen.findByRole('button', { name: 'Open the note' }))
    expect(store().activeNote()?.path).toMatch(/^Answers\//)
    expect(store().activeNote()?.content).toContain('It needs no runtime.')
    // After the next question too, for as long as the note is there.
    act(() => void ask('and since when?'))
    await waitFor(() => expect(document.querySelectorAll('.ask-turn')).toHaveLength(2))
    const [before] = document.querySelectorAll<HTMLElement>('.ask-turn')
    expect(button('Open the note', before)).toBeTruthy()
    const made = [...store().notes.keys()].find((path) => path.startsWith('Answers/'))!
    await act(() => store().deleteNote(made))
    expect(button('Save as a note…', before)).toBeTruthy()
  })

  it('asks twice where a source is not for everybody', async () => {
    const models = await answered()
    // Also one that no sentence names: what they say can be out of it all the same.
    await models.asked[0]!.says(start([1, 2], { closed: [1, 2] }), sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end())
    expect(cards()[0]!.textContent).toContain('Not everybody who comes into this vault may read it.')
    fireEvent.click(button('Save as a note…'))
    fireEvent.click(button('Go on…', await screen.findByRole('dialog')))
    const second = await screen.findByRole('dialog', { name: 'Not for everybody' })
    expect(second.textContent).toContain('2 notes that were read for it, in "Projects", are not for everybody. In "Answers" others may read what the answer says of them.')
    fireEvent.click(button('Cancel', second))
    expect([...store().notes.keys()].filter((path) => path.startsWith('Answers/'))).toEqual([])
  })

  it('is not offered to be saved where nothing can be written', async () => {
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end())
    act(() => useAppStore.setState(({ adapter }) => ({ adapter: { ...adapter!, writable: false } })))
    expect(screen.queryByRole('button', { name: 'Save as a note…' })).toBeNull()
  })

  it('is shown in the brain, where its sources are lit anew though they were put out', async () => {
    await answered(sentence('It needs no runtime.', [[1, RUNTIME, 5]]), end())
    const [before] = useAsk.getState().cited
    fireEvent.click(button('Show in the brain'))
    const { cited } = useAsk.getState()
    expect(cited).toEqual([before])
    expect(cited[0]).not.toBe(before)
    expect(store().panes.some(({ tabs }) => tabs.some(({ kind }) => kind === 'brain'))).toBe(true)
  })
})

describe('a question from before', () => {
  const PAST: KeptAnswer = {
    question: WHY,
    asked: '2026-12-20',
    ended: 'whole',
    service: 'Claude',
    model: 'claude-opus-5-6',
    found: 'yes',
    missing: '',
    sentences: [{ text: 'It needs no runtime.', sources: [1], numbers: [] }],
    sources: [{ number: 1, path: 'Projects/Decisions.md', headings: ['Decisions', 'Language'], day: '2025-03-12', line: 5, to: 5, quote: RUNTIME }],
  }
  const again = async (files: Record<string, string>, answers: KeptAnswer[] = [PAST]): Promise<void> => {
    await openNotes(files)
    act(() => useAsk.setState({ open: null, conversation: { id: 'c', folder: null, at: 1, answers } satisfies Conversation }))
    render(<Shown />)
  }

  it('shows its line as the note has it now, also where that has moved', async () => {
    await again({ 'Projects/Decisions.md': `New.\n\nAnd new.\n${NOTES['Projects/Decisions.md']}` })
    expect(marked(cards()[0]!)).toEqual([RUNTIME])
    expect(within(cards()[0]!).getByRole('button', { name: 'Source 1, Decisions, line 8' })).toBeTruthy()
  })

  it('says when the note does not say it any more, or is gone, and still shows the quote', async () => {
    await again({ 'Projects/Decisions.md': 'We chose Go.' })
    expect(cards()[0]!.textContent).toContain('This note has changed since.')
    expect(marked(cards()[0]!)).toEqual([RUNTIME])
    cleanup()
    await again({})
    expect(cards()[0]!.textContent).toContain('This note is not there any more.')
    expect(within(cards()[0]!).getByRole<HTMLButtonElement>('button', { name: /^Source 1/ }).disabled).toBe(true)
  })

  it('folds the sources of all but the last, and opens them when one is asked for', async () => {
    await again(NOTES, [PAST, { ...PAST, question: 'and now?' }])
    const [first] = document.querySelectorAll<HTMLElement>('.ask-turn')
    expect(first!.querySelector('.ask-source')).toBeNull()
    fireEvent.click(within(first!).getByRole('button', { name: 'Source 1, Decisions, line 5' }))
    expect(first!.querySelectorAll('.ask-source')).toHaveLength(1)
    expect(within(first!).queryByRole('button', { name: 'Ask again' })).toBeNull()
  })
})
