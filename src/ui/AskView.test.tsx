/** The tab in which one asks the notes: the field, what stands before the first question, and what a question goes through. */
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { askText } from '../core/aiApps'
import { useAppStore } from '../state/store'
import type { ModelsState } from '../types'
import AskView, { focusField } from './AskView'
import { forgetAllConversations, stopAsking as stopNow } from './asking'
import { BY_OLLAMA, FakeModels, answering, end, openNotes, owned, sentence, start, told } from './askUnderTest'
import { DialogHost } from './DialogHost'
import { useAsk } from './useAsk'
import { FRESH_MS, takeWanted } from './useModels'

configure({ asyncUtilTimeout: 5000 })

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const NOTES = {
  'Projects/Decisions.md': '# Decisions\n\n## Language\n\nRust was chosen on 12 March 2025, because it needs no runtime.\n',
  'Projects/Budget.md': '# Budget\n\nThe Rust server costs 9 euros a month.\n',
  'Garden.md': '# Garden\n\nTomatoes need sun.\n',
}
const WHY = 'why was Rust chosen?'

const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const typed = (text: string): void => void fireEvent.change(field(), { target: { value: text } })
/** The one line that says where a question goes. */
const where = () => document.getElementById(field().getAttribute('aria-describedby')!)!.textContent
const spoken = () => document.querySelector('.ask-spoken')!.textContent

async function open(says?: ModelsState | null, files: Record<string, string> = NOTES): Promise<FakeModels> {
  const models = new FakeModels(says ?? null)
  await openNotes(files, says === undefined ? undefined : models)
  render(
    <>
      <AskView />
      <DialogHost />
    </>,
  )
  await waitFor(() => expect(where()).not.toContain('before you ask'))
  return models
}
async function ask(question = WHY): Promise<void> {
  typed(question)
  fireEvent.keyDown(field(), { key: 'Enter' })
  await screen.findByRole('heading', { name: question })
}
async function asked(models: FakeModels, question = WHY) {
  const many = models.asked.length
  await ask(question)
  await waitFor(() => expect(models.asked).toHaveLength(many + 1))
  return models.asked.at(-1)!
}

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  await openNotes({})
  forgetAllConversations()
})
afterEach(() => {
  act(() => stopNow())
  cleanup()
  delete (window as { isTauri?: boolean }).isTauri
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('before the first question', () => {
  it('has the cursor in the field, and says what comes of a question', async () => {
    await open()
    expect(screen.getByRole('heading', { name: 'What do you want to know?' })).toBeTruthy()
    expect(document.activeElement).toBe(field())
  })

  it('does not bring up the keyboard of a phone, unless somebody opened it to ask', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }))
    await open()
    expect(document.activeElement).not.toBe(field())
    act(() => focusField())
    expect(document.activeElement).toBe(field())
  })

  it('begins with questions about what was open last, which are put into the field and not asked', async () => {
    await openNotes(NOTES)
    act(() => void store().openPath('Garden.md'))
    render(<AskView />)
    fireEvent.click(within(await screen.findByRole('list', { name: 'Questions to begin with' })).getByRole('button', { name: 'What do my notes say about Garden?' }))
    expect(field().value).toBe('What do my notes say about Garden?')
    expect(document.activeElement).toBe(field())
    expect(useAsk.getState().open).toBeNull()
  })

  it('lists what was asked before, opens it and forgets one', async () => {
    await open()
    await ask('Rust')
    await screen.findByRole('heading', { name: 'What your notes hold about this' })
    fireEvent.click(button('New'))
    await ask('Tomatoes')
    await screen.findByRole('heading', { name: 'What your notes hold about this' })
    fireEvent.click(button('New'))
    const before = await screen.findByRole('region', { name: 'Asked before' })
    fireEvent.click(within(before).getByRole('button', { name: 'Forget "Tomatoes"' }))
    await waitFor(() => expect(within(before).queryByText('Tomatoes')).toBeNull())
    fireEvent.click(within(before).getByText('Rust'))
    expect(await screen.findByRole('heading', { name: 'Rust' })).toBeTruthy()
  })
})

describe('where a question goes', () => {
  it.each<[string, ModelsState | null | undefined, string]>([
    ['there are no models', undefined, 'Nothing is sent. Only your notes are searched.'],
    ['the server does not know them', null, 'Nothing is sent. Only your notes are searched.'],
    ['none is on', told({ on: false }), 'Nothing is sent. Only your notes are searched.'],
    ['only the owner may ask', told({ mayUse: false }), 'Nothing is sent. Only your notes are searched.'],
    ['a service answers', told(), 'Goes to Anthropic: your question and up to 12 passages.'],
    ['a program of one’s own answers', answering({ uses: { answer: BY_OLLAMA, look: { on: false }, listen: { on: false } } }), 'Stays in your network: Ollama.'],
    ['the limit of the day is reached', { ...told(), limitReached: true }, 'The limit for today is reached: Claude answers again tomorrow. Your notes are searched all the same.'],
  ])('is said below the field when %s', async (_, says, words) => {
    await open(says)
    expect(where()).toBe(words)
  })

  it('is said of the questions before it too, once there are some that go along', async () => {
    const models = await open(answering())
    act(() => useAsk.setState({ passagesOnly: true }))
    await ask('Tomatoes')
    await waitFor(() => expect(useAsk.getState().kept).toHaveLength(1))
    act(() => useAsk.setState({ passagesOnly: false }))
    // That one was sent to nobody, and is not sent now.
    expect(where()).toBe('Goes to Anthropic: your question and up to 12 passages.')
    const first = await asked(models)
    await first.says(start([1]), sentence('Rust.', [[1, 'Rust']]), end())
    expect(where()).toBe('Goes to Anthropic: your question, the last ones before it and up to 12 passages.')
    fireEvent.click(button('New'))
    await waitFor(() => expect(where()).toBe('Goes to Anthropic: your question and up to 12 passages.'))
  })

  it('is asked anew when somebody begins to type, where that was long ago', async () => {
    const models = await open(answering())
    models.says = answering({ uses: { answer: BY_OLLAMA, look: { on: false }, listen: { on: false } } })
    typed('w')
    expect(models.state).toHaveBeenCalledTimes(1)
    const later = Date.now() + FRESH_MS
    vi.spyOn(Date, 'now').mockReturnValue(later)
    typed('wh')
    await waitFor(() => expect(where()).toBe('Stays in your network: Ollama.'))
  })

  it('is nowhere once only passages are wanted', async () => {
    await open(answering())
    fireEvent.click(button('More choices'))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /^Passages only/ }))
    await waitFor(() => expect(where()).toBe('Nothing is sent. Only your notes are searched.'))
  })

  it('leads its owner to the settings where no model is on, and nobody else', async () => {
    await open(owned())
    const opened = vi.fn()
    window.addEventListener('spacelink:open-settings', opened, { once: true })
    fireEvent.click(button('Connect a model…'))
    expect(opened).toHaveBeenCalled()
    expect(takeWanted()).toBe(true)
    cleanup()
    await open(told({ on: false }))
    expect(screen.queryByRole('button', { name: 'Connect a model…' })).toBeNull()
  })

  it('is said to each of two fields by its own line', async () => {
    await open()
    render(<AskView />)
    const [one, other] = screen.getAllByRole('textbox', { name: 'Your question' }).map((each) => each.getAttribute('aria-describedby'))
    expect(one).not.toBe(other)
    expect(document.querySelectorAll(`[id="${one}"]`)).toHaveLength(1)
  })
})

describe('the field', () => {
  it('asks with Enter, and not with Shift, nor while an input method proposes something', async () => {
    await open()
    typed(WHY)
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })
    expect(field().value).toBe(WHY)
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(field().value).toBe('')
    expect(await screen.findByRole('heading', { name: WHY })).toBeTruthy()
  })

  it('does not ask nothing', async () => {
    await open()
    typed('   ')
    fireEvent.click(button('Ask'))
    expect(useAsk.getState().open).toBeNull()
    expect(document.activeElement).toBe(field())
  })

  it('keeps a question that is too long whole, says so, and does not send it', async () => {
    const models = await open(answering())
    const mail = `${'a mail '.repeat(200)}Who wrote this?`
    typed(mail)
    expect(field().value).toBe(mail)
    expect(where()).toBe('A question can have up to 1,000 characters; this has 1,415.')
    expect(field().getAttribute('aria-invalid')).toBe('true')
    fireEvent.keyDown(field(), { key: 'Enter' })
    fireEvent.click(button('Ask'))
    expect(field().value).toBe(mail)
    expect(useAsk.getState().open).toBeNull()
    typed('Who wrote this?')
    expect(where()).toContain('Goes to Anthropic')
    fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(models.state).toHaveBeenCalled())
    expect(field().value).toBe('')
  })

  it('brings back the last question with the arrow up, only while it is empty', async () => {
    await open()
    await ask()
    fireEvent.keyDown(field(), { key: 'ArrowUp' })
    expect(field().value).toBe(WHY)
    typed('mine')
    fireEvent.keyDown(field(), { key: 'ArrowUp' })
    expect(field().value).toBe('mine')
  })

  it('keeps what was typed while the tab is closed, but not in another vault', async () => {
    await open()
    typed('half a quest')
    cleanup()
    render(<AskView />)
    expect(field().value).toBe('half a quest')
    cleanup()
    await open()
    expect(field().value).toBe('')
  })
})

describe('while a question is on its way', () => {
  it('names the notes that are read, and is stopped with Escape or a button', async () => {
    const models = await open(answering())
    const first = await asked(models)
    expect(within(screen.getByRole('list', { name: 'Notes that are read' })).getAllByRole('button').map((one) => one.textContent)).toEqual(['Decisions', 'Budget'])
    expect(spoken()).toBe('Reading 2 passages')
    fireEvent.keyDown(field(), { key: 'Escape' })
    await waitFor(() => expect(first.signal!.aborted).toBe(true))
    expect(await screen.findByText('Stopped.')).toBeTruthy()
    // What was found is still worth reading.
    expect(screen.getByRole('heading', { name: 'What your notes hold about this' })).toBeTruthy()
    const second = await asked(models, 'who chose Rust, was it chosen?')
    fireEvent.click(document.querySelector('.ask-send.is-stop')!)
    await waitFor(() => expect(second.signal!.aborted).toBe(true))
  })

  it('is not stopped by the second click of a double click on Ask', async () => {
    const models = await open(answering())
    typed(WHY)
    fireEvent.click(button('Ask'), { detail: 1 })
    const [stop] = await screen.findAllByRole('button', { name: 'Stop' })
    // Slower than the system counts them as one, and then as it does.
    fireEvent.click(document.querySelector('.ask-send.is-stop')!, { detail: 1 })
    fireEvent.click(document.querySelector('.ask-send.is-stop')!, { detail: 2 })
    expect(stop!.isConnected).toBe(true)
    await waitFor(() => expect(models.asked).toHaveLength(1))
    expect(useAsk.getState().open!.step).toBe('asked')
    const later = performance.now() + 1000
    vi.spyOn(performance, 'now').mockReturnValue(later)
    fireEvent.click(document.querySelector('.ask-send.is-stop')!, { detail: 1 })
    expect(await screen.findByText('Stopped.')).toBeTruthy()
  })

  it('is told to a screen reader when it begins and when it is over, and not each sentence', async () => {
    const models = await open(answering())
    const { says } = await asked(models)
    await says(start([1, 2]), sentence('Because it needs no runtime.', [[1, 'needs no runtime', 5]]))
    expect(spoken()).toBe('Reading 2 passages')
    await says(end())
    expect(spoken()).toBe('Answer: 1 sentence, 1 source')
    expect(document.querySelectorAll('.ask [role="status"], .ask [aria-live]')).toHaveLength(1)
  })
})

describe('the keyboard', () => {
  /** Presses what has the keyboard, as Enter does. */
  const press = (name: string | RegExp): void => {
    const [pressed] = screen.getAllByRole('button', { name })
    pressed!.focus()
    fireEvent.click(pressed!)
  }
  const heading = (name: string) => screen.getByRole('heading', { name })

  it('stays with the question when it is asked again, tried again or stopped, and Escape goes on to work', async () => {
    const models = await open(answering())
    const first = await asked(models)
    await first.says(start([1]), sentence('Rust.', [[1, 'Rust']]), end())
    press('Ask again')
    await waitFor(() => expect(models.asked).toHaveLength(2))
    await waitFor(() => expect(document.activeElement).toBe(heading(WHY)))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(await screen.findByText('Stopped.')).toBeTruthy()
    press('Ask again')
    await waitFor(() => expect(models.asked).toHaveLength(3))
    press('Stop')
    await screen.findByText('Stopped.')
    await waitFor(() => expect(document.activeElement).toBe(heading(WHY)))
    press('Ask again')
    await waitFor(() => expect(models.asked).toHaveLength(4))
    await models.asked[3]!.ends(new Error('gone'))
    press('Try again')
    await waitFor(() => expect(models.asked).toHaveLength(5))
    await waitFor(() => expect(document.activeElement).toBe(heading(WHY)))
  })

  it('goes to what was opened, or to the next one that can be forgotten, and both are told', async () => {
    await open()
    for (const question of ['Rust', 'Tomatoes', 'euros']) {
      await ask(question)
      await waitFor(() => expect(useAsk.getState().kept[0]!.answers[0]!.question).toBe(question))
      fireEvent.click(button('New'))
      await waitFor(() => expect(useAsk.getState().open).toBeNull())
    }
    press('Forget "Tomatoes"')
    await waitFor(() => expect(document.activeElement).toBe(button('Forget "Rust"')))
    expect(spoken()).toBe('Forgot "Tomatoes"')
    press('Forget "Rust"')
    await waitFor(() => expect(document.activeElement).toBe(button('Forget "euros"')))
    press(/^euros/)
    await waitFor(() => expect(document.activeElement).toBe(heading('euros')))
    expect(spoken()).toBe('Opened "euros"')
  })

  it('is left where somebody has put it meanwhile', async () => {
    const models = await open(answering())
    const first = await asked(models)
    screen.getAllByRole('button', { name: 'Stop' })[0]!.focus()
    field().focus()
    await first.says(start([1]), sentence('Rust.', [[1, 'Rust']]), end())
    expect(document.activeElement).toBe(field())
  })
})

describe('without an answer', () => {
  const ways = () => screen.findByRole('region', { name: 'Other ways to an answer' })

  it('offers the AI apps, with the question and none of the notes', async () => {
    await open()
    await ask()
    const links = within(await ways()).getAllByRole<HTMLAnchorElement>('link')
    expect(links.map((one) => one.textContent)).toEqual(['Ask Claude', 'Ask ChatGPT'])
    for (const { href } of links) {
      expect(decodeURIComponent(href)).toContain(WHY)
      expect(href).not.toContain('runtime')
    }
    expect((await ways()).textContent).toContain('SpaceLink does not check those answers.')
  })

  it('has the desktop app open them, which makes the text itself', async () => {
    ;(window as { isTauri?: boolean }).isTauri = true
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    await open()
    await ask()
    fireEvent.click(within(await ways()).getByRole('button', { name: 'Ask Claude' }))
    expect(opened.mock.calls[0]![0]).toMatch(/^spacelink-ask:/)
  })

  it('copies the same text as the apps are given', async () => {
    const writeText = vi.fn(async (_: string) => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } }))
    await open()
    await ask()
    fireEvent.click(within(await ways()).getByRole('button', { name: 'Copy the question' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(askText(WHY)))
  })

  it('offers a phone only to copy it', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }))
    await open()
    await ask()
    expect(within(await ways()).queryAllByRole('link')).toEqual([])
    expect(within(await ways()).getAllByRole('button').map((one) => one.textContent!.trim())).toEqual(['Copy the question'])
  })

  const meaningIsOff = async (mayChange: boolean): Promise<void> => {
    await openNotes(NOTES)
    const meaning = { state: async () => ({ state: 'off', bytes: 1, from: '', licence: '', mayChange }), search: async () => ({ hits: [], complete: true }) }
    useAppStore.setState(({ adapter }) => ({ adapter: Object.assign(adapter!, { meaning }) as never }))
    render(<AskView />)
    await ask()
  }

  it('tells who cannot turn on search by meaning who can', async () => {
    await meaningIsOff(false)
    expect(await screen.findByText('Search by meaning is off. With it, questions find much more. The owner of this server can turn it on.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Turn it on…' })).toBeNull()
  })

  it('says once in a vault that search by meaning is off', async () => {
    const tip = 'Search by meaning is off. With it, questions find much more.'
    await meaningIsOff(true)
    expect(await screen.findByText(tip)).toBeTruthy()
    fireEvent.click(button('Not now'))
    expect(screen.queryByText(tip)).toBeNull()
    await ask('Rust')
    await ways()
    expect(screen.queryByText(tip)).toBeNull()
  })
})

describe('the choices', () => {
  const choose = (name: string | RegExp): void => {
    fireEvent.click(button('More choices'))
    fireEvent.click(within(screen.getByRole('menu')).getByText(name))
  }

  it('forget the conversation that is open, while its first question is asked, and leave the others', async () => {
    const models = await open(answering())
    await ask('xylophone')
    await waitFor(() => expect(useAsk.getState().kept).toHaveLength(1))
    fireEvent.click(button('New'))
    await waitFor(() => expect(useAsk.getState().open).toBeNull())
    await asked(models)
    choose('Forget this conversation')
    expect(useAsk.getState().kept.map(({ answers }) => answers[0]!.question)).toEqual(['xylophone'])
    expect(await screen.findByRole('heading', { name: 'What do you want to know?' })).toBeTruthy()
  })

  it('forget all of them only once that was confirmed', async () => {
    await open()
    await ask()
    await screen.findByRole('heading', { name: 'What your notes hold about this' })
    choose('Forget all conversations…')
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    expect(useAsk.getState().kept).toHaveLength(1)
    choose('Forget all conversations…')
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Forget all' }))
    await waitFor(() => expect(useAsk.getState().kept).toEqual([]))
  })

  it('keep conversations as notes in a folder one names, having said who can read them', async () => {
    await open()
    choose('Keep conversations as notes…')
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Everybody who can read the folder can read the answers and their quotes, AI apps too.')
    const named = (folder: string): void => {
      fireEvent.change(within(dialog).getByLabelText('Folder'), { target: { value: folder } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Keep as notes' }))
    }
    // Where none could be kept, or nobody would see them, it stays open and says why.
    for (const [folder, why] of [['../Asked', 'There can be no folder with this name.'], ['Notes/.asked', /begins with a dot is hidden/], ['Who?', /cannot have one of these signs/]] as const) {
      named(folder)
      expect(within(dialog).getByRole('alert').textContent).toMatch(why)
      expect(useAsk.getState().notesIn).toBeNull()
    }
    named(' /Asked/ ')
    await waitFor(() => expect(useAsk.getState().notesIn).toBe('Asked'))
    choose('Keep conversations as notes in "Asked"')
    await waitFor(() => expect(useAsk.getState().notesIn).toBeNull())
  })
})

describe('a question about a folder', () => {
  it('says so in the field and above, until that is taken off', async () => {
    await open()
    act(() => useAsk.setState({ folder: 'Projects' }))
    expect(screen.getByRole('heading', { name: 'What do you want to know about "Projects"?' })).toBeTruthy()
    fireEvent.click(button('Ask about all notes, not only "Projects"'))
    await waitFor(() => expect(useAsk.getState().folder).toBeNull())
  })
})
