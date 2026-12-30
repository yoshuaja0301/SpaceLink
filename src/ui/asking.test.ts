/** Asking the notes: what is sent, what is shown of what comes, and what is kept of it. */
import { act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { AnswerSentence } from '../types'
import { LONGEST, ask as askNow, askAgain, forgetAllConversations, forgetConversation, forgetOpen, keepAsNotes, keptOf, loadConversations, newConversation, numbersOf, openConversation, quoted, setPassagesOnly, showMore, stopAsking, wasSaved } from './asking'
import { BY_OLLAMA, FakeModels, answering, end, openNotes, owned, refusal, sentence, start, told } from './askUnderTest'
import { sayFolderMoved } from './files/afterMoves'
import { askAnywhere, useAsk } from './useAsk'
import { askModels } from './useModels'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const now = () => useAsk.getState()
const kept = () => now().kept.map(({ answers }) => answers.map(({ question }) => question))

const RUST = 'Rust was chosen on 12 March 2025, because it needs no runtime.'
const NOTES = {
  'Projects/Decisions.md': `# Decisions\n\n${RUST}\n`,
  'Projects/Budget.md': '# Budget\n\nThe Rust server costs 9 euros a month.\n',
  'Garden.md': '# Garden\n\nTomatoes need sun.\n',
}
const WHY = 'why was Rust chosen?'

/** Asks, and comes back once the model was. */
async function asked(models: FakeModels, question = WHY) {
  const many = models.asked.length
  let over!: Promise<void>
  act(() => void (over = askNow(question)))
  await waitFor(() => expect(models.asked).toHaveLength(many + 1))
  return { ...models.asked.at(-1)!, over }
}
/** The number of the passage that holds these words. */
const numberOf = (words: string): number => now().open!.sent.findIndex(({ text }) => text.includes(words)) + 1

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  // Another vault than that of the test before.
  await openNotes({})
})
afterEach(() => {
  act(() => stopAsking())
  vi.restoreAllMocks()
})

describe('a question without a model', () => {
  it('shows the passages that fit, numbers the notes for the brain, and keeps them', async () => {
    await openNotes(NOTES)
    await askNow(`  ${WHY} `)
    expect(now().open).toMatchObject({ question: WHY, step: 'found', sent: [], start: null })
    expect(now().cited.map(({ path, number }) => [number, path])).toEqual([[1, 'Projects/Decisions.md'], [2, 'Projects/Budget.md']])
    expect(now().kept[0]!.answers).toMatchObject([{ question: WHY, ended: 'passages', service: '', sentences: [], sources: [{ number: 1, path: 'Projects/Decisions.md', quote: '' }, { number: 2 }] }])
  })

  it('asks search by meaning only where that is on, and waits for neither of them for long', async () => {
    const meaning = { state: vi.fn(async () => ({ state: 'off' })), search: vi.fn(async () => ({ hits: [{ path: 'Garden.md', score: 0.9 }], complete: true })) }
    await openNotes(NOTES)
    useAppStore.setState(({ adapter }) => ({ adapter: Object.assign(adapter!, { meaning }) as never }))
    await askNow('xylophone')
    // A server that is asked all the same says no, which stands as an error in the console of the browser.
    expect(meaning.search).not.toHaveBeenCalled()
    meaning.state.mockResolvedValue({ state: 'ready' })
    await askNow('xylophone')
    expect(now().cited.map(({ path }) => path)).toEqual(['Garden.md'])
    vi.useFakeTimers()
    meaning.state.mockReturnValue(new Promise(() => {}))
    const over = askNow('Rust')
    await vi.advanceTimersByTimeAsync(2100)
    vi.useRealTimers()
    await over
    expect(now().open!.step).toBe('found')
  })

  it('lights nothing when nothing comes close', async () => {
    await openNotes(NOTES)
    await askNow('xylophone')
    expect(now()).toMatchObject({ cited: [], open: { step: 'found', found: { close: false } } })
  })

  it('shows five passages first, and all of them when they are asked for', async () => {
    await openNotes(Object.fromEntries(Array.from({ length: 9 }, (_, at) => [`N${at}.md`, `Rust number ${at}.`])))
    await askNow('Rust')
    expect(now().cited).toHaveLength(5)
    showMore()
    expect(now().cited).toHaveLength(9)
    expect(now().kept[0]!.answers[0]!.sources).toHaveLength(9)
  })

  it.each([
    ['none is on', owned()],
    ['somebody else may ask and this reader may not', told({ mayUse: false })],
    ['the server does not know them', null],
  ])('asks nobody when %s', async (_, says) => {
    const models = new FakeModels(says)
    await openNotes(NOTES, models)
    await askNow(WHY)
    expect(now().open!.step).toBe('found')
    expect(models.asked).toEqual([])
  })

  it('asks nobody when only passages are wanted, nor when nothing comes close', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    await askNow('xylophone')
    setPassagesOnly(true)
    await askNow(WHY)
    expect(now().open!.step).toBe('found')
    expect(models.asked).toEqual([])
  })

  it('takes nothing from the folder of the templates, whatever it is called', async () => {
    await openNotes({ ...NOTES, 'Forms/Decision.md': 'Why was Rust chosen? Write the reason here.' })
    await askNow(WHY)
    expect(now().cited.map(({ path }) => path)).toContain('Forms/Decision.md')
    act(() => store().updateSettings({ templateFolder: '/Forms/' }))
    await askNow(WHY)
    expect(now().cited.map(({ path }) => path)).not.toContain('Forms/Decision.md')
  })

  it('looks at the notes of one folder alone, and at all of them again when it comes from elsewhere', async () => {
    await openNotes({ ...NOTES, 'Rust.md': 'Rust is also a colour.' })
    newConversation('Projects')
    await askNow('Rust')
    expect(now().cited.map(({ path }) => path)).not.toContain('Rust.md')
    await askAnywhere('Rust')
    expect(now()).toMatchObject({ folder: null, conversation: null })
    expect(now().cited.map(({ path }) => path)).toContain('Rust.md')
    // That was no question of the conversation about the folder.
    expect(now().kept.map(({ folder }) => folder)).toEqual([null, 'Projects'])
  })
})

describe('a question to a model', () => {
  it('sends the question and where the passages are, never their text', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const { what } = await asked(models)
    expect(what.question).toBe(WHY)
    expect(what.passages.map(({ path }) => path).sort()).toEqual(['Projects/Budget.md', 'Projects/Decisions.md'])
    for (const passage of what.passages) expect(Object.keys(passage).sort()).toEqual(['from', 'hash', 'path', 'to'])
    expect(JSON.stringify(what)).not.toContain('runtime')
  })

  it('counts the sources in the order in which the sentences rest on them, one note after the other', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const { says, over } = await asked(models)
    const [rust, cost] = [numberOf('runtime'), numberOf('euros')]
    expect(now()).toMatchObject({ cited: [], open: { step: 'asked' } })
    await says(start([1, 2]), sentence('It costs 9 euros.', [[cost, 'costs 9 euros', 3]]))
    expect(now().cited.map(({ path, number }) => [number, path])).toEqual([[1, 'Projects/Budget.md']])
    const [first] = now().cited
    await says(sentence('Rust was chosen, and costs little.', [[cost, 'costs 9 euros', 3], [rust, 'Rust was chosen', 3]]))
    expect(now().cited.map(({ path, number }) => [number, path])).toEqual([[1, 'Projects/Budget.md'], [2, 'Projects/Decisions.md']])
    // What was lit stays as it is.
    expect(now().cited[0]).toBe(first)
    await says(end())
    await over
    expect(now().open!.step).toBe('answered')
    expect(now().kept[0]!.answers[0]).toMatchObject({
      ended: 'whole',
      service: 'Claude',
      model: 'claude-opus-5-6',
      found: 'yes',
      sentences: [{ sources: [1] }, { sources: [1, 2] }],
      sources: [{ number: 1, path: 'Projects/Budget.md', quote: 'costs 9 euros', line: 3 }, { number: 2, path: 'Projects/Decisions.md' }],
    })
  })

  it('keeps under which heading a quote stands, where the passage goes over several', async () => {
    const models = new FakeModels(answering())
    await openNotes({ 'Plan.md': '# Plan\n\nWhat was agreed.\n\n## Language\n\nRust was chosen.\n' }, models)
    const { says, over } = await asked(models)
    await says(start([1]), sentence('It is Rust.', [[1, 'Rust was chosen', 7]]), end())
    await over
    expect(now().kept[0]!.answers[0]!.sources[0]!.headings.at(-1)).toBe('Language')
  })

  it('lights nothing when the notes do not say', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const { says, over } = await asked(models)
    await says(start([1, 2]), sentence('Something.', [[1, 'Rust']]), end({ found: 'no', missing: 'who decided' }))
    await over
    expect(now()).toMatchObject({ cited: [], open: { step: 'answered', end: { found: 'no', missing: 'who decided' } } })
  })

  it('takes back what one model said when another begins anew, or when it declined', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const { says } = await asked(models)
    await says(start([1, 2]), sentence('One.', [[1, 'Rust']]), { kind: 'left', text: 'Two.', why: 'none' }, { kind: 'again', model: 'claude-sonnet-5' })
    expect(now()).toMatchObject({ cited: [], open: { sentences: [], left: [] } })
    await says(sentence('Three.', [[2, 'Rust']]), { kind: 'failed', why: 'refused', error: 'The model declined.' })
    expect(now()).toMatchObject({ cited: [], open: { step: 'failed', sentences: [], failed: { error: 'The model declined.', why: 'refused' } } })
  })

  it('keeps what came when it is stopped, and stops the model', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const { says, signal, over } = await asked(models)
    await says(start([1, 2]), sentence('One.', [[1, 'Rust']]))
    act(() => stopAsking())
    await over
    expect(signal!.aborted).toBe(true)
    expect(now()).toMatchObject({ cited: [{ number: 1 }], open: { step: 'stopped', sentences: [{ text: 'One.' }] } })
    expect(now().kept[0]!.answers).toMatchObject([{ ended: 'stopped', sentences: [{ text: 'One.' }] }])
  })

  it('says it when the answer breaks off, when the server is away, and in its words when it says no', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const failed = () => now().open!.failed
    let one = await asked(models)
    await one.says(start([1, 2]), sentence('One.', [[1, 'Rust']]))
    await one.ends()
    await one.over
    expect(failed()).toEqual({ error: 'The answer broke off.' })
    expect(now().open!.sentences).toHaveLength(1)
    one = await asked(models)
    await one.ends(new Error('Could not reach http://notes.test.'))
    await one.over
    expect(failed()).toEqual({ error: 'The server cannot be reached, so there is no answer now.' })
    one = await asked(models)
    await one.ends(refusal('The limit for today is reached.', { status: 429, why: 'limit', until: '2026-12-29T00:00:00Z' }))
    await one.over
    expect(failed()).toEqual({ error: 'The limit for today is reached.', why: 'limit', until: '2026-12-29T00:00:00Z' })
  })

  it('looks once more, and only once, when the notes were others by the time the server read them', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const { ends, over } = await asked(models)
    await ends(refusal('These notes have changed or are not there. Ask again.', { status: 409 }))
    await waitFor(() => expect(models.asked).toHaveLength(2))
    await models.asked[1]!.ends(refusal('These notes have changed or are not there. Ask again.', { status: 409 }))
    await over
    expect(models.asked).toHaveLength(2)
    expect(now().open!.failed!.error).toBe('These notes have changed or are not there. Ask again.')
  })

  it('sends the questions before it, and none of the answers', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const first = await asked(models)
    await first.says(start([1, 2]), sentence('A secret word: abracadabra.', [[1, 'Rust']]), end())
    await first.over
    const { what } = await asked(models, 'and what does Rust cost?')
    expect(what.earlier).toEqual([WHY])
    expect(JSON.stringify(what)).not.toContain('abracadabra')
    expect(now().conversation!.answers.map(({ question }) => question)).toEqual([WHY])
  })
})

describe('where a question goes', () => {
  const inNetwork = answering({ uses: { answer: BY_OLLAMA, look: { on: false }, listen: { on: false } } })

  it.each([
    ['stayed in the network', inNetwork],
    ['was sent to nobody', owned()],
  ])('is not another company than the one named below the field, where it %s so far', async (_, says) => {
    const models = new FakeModels(says)
    await openNotes(NOTES, models)
    await askModels(models)
    // The owner turns on another meanwhile, and nobody has told this window.
    models.says = answering()
    await askNow(WHY)
    expect(models.asked).toEqual([])
    expect(now()).toMatchObject({ cited: [{ number: 1 }, { number: 2 }], open: { step: 'found', heldFrom: 'Anthropic' } })
    // It is named by now, and asked for once more.
    act(() => void askAgain())
    await waitFor(() => expect(models.asked).toHaveLength(1))
    expect(now().open!.heldFrom).toBeUndefined()
  })

  it('is told to the server, which can know of another one even later', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    await askModels(models)
    const far = await asked(models)
    expect(far.what.company).toBe('Anthropic')
    await far.says(start([1]), sentence('Rust was chosen.', [[1, 'Rust']]), end())
    await far.over
    models.says = inNetwork
    await askModels(models)
    expect((await asked(models)).what.company).toBe('')
  })

  it('is asked at once where it goes less far than was said', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    await askModels(models)
    models.says = inNetwork
    await asked(models)
  })

  it('is no company with the next one, when it was asked at home', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    setPassagesOnly(true)
    await askNow('what does the garden say about Budi?')
    setPassagesOnly(false)
    models.says = inNetwork
    await askModels(models)
    const near = await asked(models, 'what does Rust cost?')
    // Who reads it in the network may know what else was asked.
    expect(near.what.earlier).toEqual(['what does the garden say about Budi?'])
    await near.says(start([1], { service: 'Ollama', company: '', outside: false }), sentence('Nine euros.', [[1, 'Rust']]), end())
    await near.over
    models.says = answering()
    await askModels(models)
    const far = await asked(models)
    expect(far.what.earlier).toEqual([])
    await far.says(start([1, 2]), sentence('It needs no runtime.', [[1, 'Rust']]), end())
    await far.over
    expect((await asked(models, 'and when was Rust chosen?')).what.earlier).toEqual([WHY])
  })

  it('is asked all the same when somebody says so, though nothing comes close', async () => {
    const models = new FakeModels(answering())
    await openNotes({ ...NOTES, 'Trip.md': '# Trip\n\nWe go to Oslo by train.\n' }, models)
    const far = 'zanzibar quokka xylophone waltz Oslo'
    await askNow(far)
    expect(now().open).toMatchObject({ step: 'found', found: { close: false } })
    expect(now().open!.found!.passages).not.toEqual([])
    act(() => void askAgain(true))
    await waitFor(() => expect(models.asked).toHaveLength(1))
    expect(models.asked[0]!.what).toMatchObject({ question: far, passages: [{ path: 'Trip.md' }] })
  })
})

describe('what is kept', () => {
  it('is one conversation for the questions one after the other, and goes on when it is opened again', async () => {
    await openNotes(NOTES)
    await askNow('Rust')
    await askNow('Tomatoes')
    newConversation()
    await askNow('euros')
    expect(kept()).toEqual([['euros'], ['Rust', 'Tomatoes']])
    openConversation(now().kept[1]!.id)
    expect(now()).toMatchObject({ open: null, cited: [], conversation: { answers: [{ question: 'Rust' }, { question: 'Tomatoes' }] } })
    await askNow('sun')
    expect(kept()).toEqual([['Rust', 'Tomatoes', 'sun'], ['euros']])
  })

  it('is asked again in its place, not after it', async () => {
    await openNotes(NOTES)
    await askNow('Rust')
    await askAgain()
    expect(kept()).toEqual([['Rust']])
    openConversation(now().kept[0]!.id)
    await askAgain()
    expect(kept()).toEqual([['Rust']])
  })

  it('says that a question was too short by itself, and looks for the one before it too', async () => {
    await openNotes(NOTES)
    await askNow(WHY)
    expect(now().open!.isShort).toBeUndefined()
    await askNow('and since when?')
    expect(now().open).toMatchObject({ isShort: true, found: { close: true } })
    expect(now().cited[0]!.path).toBe('Projects/Decisions.md')
  })

  it('is nothing of a question that is longer than a server takes', async () => {
    await openNotes(NOTES)
    await askNow('Rust '.repeat(LONGEST / 5 + 1))
    expect(now()).toMatchObject({ open: null, kept: [] })
    // From elsewhere, where no field says it.
    expect(store().toasts.map(({ message }) => message)).toEqual(['A question can have up to 1,000 characters; this has 1,004.'])
    await askNow(` ${'Rust '.repeat(LONGEST / 5)}\n`)
    expect(now().open!.step).toBe('found')
  })

  it('goes on being about a folder that has another name, and knows where an answer was saved', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    newConversation('Projects')
    const { says, over } = await asked(models)
    await says(start([1]), sentence('It needs no runtime.', [[1, 'Rust']]), end())
    await over
    await store().createTextFile('Saved/One.md', 'One')
    wasSaved(now().kept[0]!.answers[0]!, 'Saved/One.md')
    expect(now()).toMatchObject({ open: { saved: 'Saved/One.md' }, kept: [{ answers: [{ saved: 'Saved/One.md' }] }] })
    await store().renameNote('Saved/One.md', 'Saved/Two.md')
    act(() => sayFolderMoved('Projects', 'Plans/Projects'))
    expect(now()).toMatchObject({ folder: 'Plans/Projects', open: { saved: 'Saved/Two.md' }, kept: [{ folder: 'Plans/Projects', answers: [{ saved: 'Saved/Two.md' }] }] })
    // The question after it takes it along, and so does one that is opened later.
    await store().renameNote('Projects/Decisions.md', 'Plans/Projects/Decisions.md')
    const next = await asked(models, 'when was Rust chosen?')
    expect(next.what.passages.map(({ path }) => path)).toEqual(['Plans/Projects/Decisions.md'])
    expect(now().conversation!.answers).toMatchObject([{ saved: 'Saved/Two.md' }])
    act(() => stopAsking())
    openConversation(now().kept[0]!.id)
    wasSaved(now().conversation!.answers[1]!, 'Saved/One.md')
    expect(now().kept[0]!.answers.map(({ saved }) => saved)).toEqual(['Saved/Two.md', 'Saved/One.md'])
  })

  it('is of one vault, and there again when that is opened again', async () => {
    const at = (name: string) => Object.assign(createMemoryVault(NOTES), { name })
    await store().openVault(at('One'))
    await askNow('Rust')
    await store().openVault(at('Two'))
    expect(now()).toMatchObject({ open: null, cited: [], kept: [] })
    await store().openVault(at('One'))
    loadConversations()
    expect(kept()).toEqual([['Rust']])
  })

  it('is forgotten one by one, or all of it', async () => {
    await openNotes(NOTES)
    await askNow('Rust')
    newConversation()
    await askNow('Tomatoes')
    forgetConversation(now().kept[1]!.id)
    expect(kept()).toEqual([['Tomatoes']])
    expect(now().open!.question).toBe('Tomatoes')
    forgetAllConversations()
    expect(now()).toMatchObject({ open: null, kept: [] })
  })

  it('loses the conversation that is open and no other, also while its first question is asked', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    await askNow('xylophone')
    newConversation()
    await asked(models)
    act(() => forgetOpen())
    expect(kept()).toEqual([['xylophone']])
    expect(now()).toMatchObject({ open: null, conversation: null })
  })

  it('lasts as long as the page where the browser stores nothing', async () => {
    await openNotes(NOTES)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full.', 'QuotaExceededError')
    })
    await askNow('Rust')
    await askNow('Tomatoes')
    expect(kept()).toEqual([['Rust', 'Tomatoes']])
  })
})

describe('conversations as notes', () => {
  async function answered(models: FakeModels, question: string, closed: number[] = []): Promise<void> {
    const { says, over } = await asked(models, question)
    await says(start([1, 2], { closed }), sentence('It is Rust.', [[numberOf('runtime'), 'Rust was chosen', 3]]), end())
    await over
  }
  const answers = () => [...store().notes.keys()].filter((path) => path.startsWith('Kept/'))

  it('become one note, and each answer is added to it', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    keepAsNotes('Kept')
    await answered(models, WHY)
    await waitFor(() => expect(answers()).toHaveLength(1))
    await answered(models, 'when was Rust chosen?')
    await waitFor(() => expect(store().notes.get(answers()[0]!)!.content).toContain('when was Rust chosen?'))
    expect(answers()).toHaveLength(1)
    expect(store().notes.get(answers()[0]!)!.content).toContain('Rust was chosen')
  })

  it.each([
    ['rests on a passage', () => [1, 2]],
    // What it says can be out of one all the same.
    ['was written with a passage in sight', () => [numberOf('euros')]],
  ])('leave out an answer that %s that is not for everybody, and say so', async (_, closed) => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    keepAsNotes('Kept')
    const { says, over } = await asked(models)
    await says(start([1, 2], { closed: closed() }), sentence('It is Rust.', [[numberOf('runtime'), 'Rust was chosen', 3]]), end())
    await over
    expect(store().toasts.map(({ message }) => message)).toEqual(['Not kept as a note: something that was read for it is not for everybody.'])
    expect(answers()).toEqual([])
    expect(now().kept[0]!.answers[0]!.closed).toContain('Projects/Budget.md')
  })

  it('have the new answer in the place of the one before, when it is asked again', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    keepAsNotes('Kept')
    await answered(models, WHY)
    await waitFor(() => expect(answers()).toHaveLength(1))
    act(() => void askAgain())
    await waitFor(() => expect(models.asked).toHaveLength(2))
    await models.asked[1]!.says(start([1, 2]), sentence('Rust, for its runtime.', [[numberOf('runtime'), 'Rust was chosen', 3]]), end())
    const text = () => store().notes.get(answers()[0]!)!.content
    await waitFor(() => expect(text()).toContain('Rust, for its runtime.'))
    expect(text()).not.toContain('It is Rust.')
    expect(answers()).toHaveLength(1)
  })

  it('go on in their note when it has another name', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    keepAsNotes('Kept')
    await answered(models, WHY)
    await waitFor(() => expect(now().kept[0]!.note).toBeDefined())
    await store().renameNote(answers()[0]!, 'Kept/About Rust.md')
    await answered(models, 'when was Rust chosen?')
    await waitFor(() => expect(store().notes.get('Kept/About Rust.md')!.content).toContain('when was Rust chosen?'))
    expect(answers()).toEqual(['Kept/About Rust.md'])
  })
})

describe('what the sentences rest on', () => {
  const says = (...sources: AnswerSentence['sources']): AnswerSentence => ({ text: 'A.', sources, numbers: [] })
  const from = (passage: number, line: number, quote: string) => ({ passage, line, to: line, quote })

  it('is numbered as it comes', () => {
    expect([...numbersOf([says(from(3, 1, 'a')), says(from(3, 2, 'b'), from(1, 1, 'c'))])]).toEqual([[3, 1], [1, 2]])
  })

  it('is quoted once for each passage, in the order of the note', () => {
    const all = [says(from(1, 7, 'late')), says(from(1, 3, 'an early one')), says(from(1, 3, 'early')), says(from(2, 1, 'other'))]
    expect(quoted(all, 1)).toEqual({ line: 3, to: 7, quote: 'an early one … late', on: [3, 7] })
  })

  it('knows on which line each part of a quote stands, also of one that goes on', () => {
    expect(quoted([says(from(1, 7, 'late … later')), says(from(1, 3, 'early'))], 1).on).toEqual([3, 7, 0])
  })

  it('keeps nothing of what was left out', () => {
    const open = { id: '1', question: 'Q', step: 'answered', found: null, sent: [], start: null, sentences: [], left: [{ text: 'made up', why: 'none' }], end: null, failed: null } as const
    expect(JSON.stringify(keptOf({ ...open, sent: [], sentences: [], left: [...open.left] }, 0))).not.toContain('made up')
  })
})

describe('another window of this browser', () => {
  const key = () => `spacelink.asked@${store().listsOf[0]}`
  const says = (newValue: string | null) => act(() => void window.dispatchEvent(new StorageEvent('storage', { key: key(), newValue })))

  it('shows here what was asked and forgotten there', async () => {
    await openNotes(NOTES)
    await askNow(WHY)
    const was = localStorage.getItem(key())!
    localStorage.setItem(key(), '[]')
    says('[]')
    expect(kept()).toEqual([])
    // It is gone from the screen as well, and what is asked next does not bring it back.
    expect(now()).toMatchObject({ open: null, conversation: null, cited: [] })
    await askNow('Tomatoes')
    expect(kept()).toEqual([['Tomatoes']])
    localStorage.setItem(key(), was)
    says(was)
    expect(kept()).toEqual([[WHY]])
  })

  it('leaves the conversation that is open here alone when another is forgotten there', async () => {
    await openNotes(NOTES)
    await askNow('Tomatoes')
    newConversation()
    await askNow(WHY)
    localStorage.setItem(key(), JSON.stringify(JSON.parse(localStorage.getItem(key())!).slice(0, 1)))
    says(localStorage.getItem(key()))
    expect(now().open).toMatchObject({ question: WHY })
    expect(kept()).toEqual([[WHY]])
  })

  it('leaves a question that is on its way here, and takes away what was asked before it', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const first = await asked(models)
    await first.says(start([1]), sentence('Rust was chosen.', [[1, RUST]]), end())
    await first.over
    const next = await asked(models, 'and what does Rust cost?')
    localStorage.setItem(key(), '[]')
    says('[]')
    expect(now()).toMatchObject({ conversation: null, open: { question: 'and what does Rust cost?', step: 'asked' } })
    await next.says(start([1]), sentence('Nine euros.', [[1, 'Rust']]), end())
    await next.over
    expect(kept()).toEqual([['and what does Rust cost?']])
  })

  it('takes everything along when it signs out: the model is stopped, and nothing is kept any more', async () => {
    const models = new FakeModels(answering())
    await openNotes(NOTES, models)
    const first = await asked(models)
    await first.says(start([1]), sentence('Rust was chosen.', [[1, RUST]]), end())
    const next = await asked(models, 'and what does Rust cost?')
    localStorage.removeItem(key())
    says(null)
    expect(next.signal!.aborted).toBe(true)
    await next.over
    expect(now()).toMatchObject({ open: null, conversation: null, kept: [], cited: [] })
    await act(async () => store().pushToast('Something else happens.', 'info'))
    const last = await asked(models)
    await last.says(start([1]), sentence('Rust was chosen.', [[1, RUST]]), end())
    expect(now().open!.step).toBe('answered')
    expect(localStorage.getItem(key())).toBeNull()
  })
})
