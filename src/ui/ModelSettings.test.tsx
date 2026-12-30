/** The AI models in the settings: connecting one step by step, what is said before anything is sent, and what its owner decides. */
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAppStore } from '../state/store'
import type { ModelConnection, ModelsState } from '../types'
import { BY_CLAUDE, BY_OLLAMA, CLAUDE, FakeModels, OLLAMA, answering, model, openNotes, owned, refusal, told } from './askUnderTest'
import { DialogHost } from './DialogHost'
import ModelSettings from './ModelSettings'
import { SERVICES, runsOver } from './ModelSetup'
import { openModelSettings } from './useModels'

/** Where the open vault is from; null: no server. */
const server = vi.hoisted(() => ({ at: null as string | null }))
vi.mock(import('../core/vault/remoteVault'), async (original) => ({
  ...(await original()),
  connectionOf: () => (server.at === null ? null : { url: server.at, token: 't' }),
}))

configure({ asyncUtilTimeout: 5000 })

const PRISTINE = useAppStore.getState()
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = (name: string | RegExp): void => void fireEvent.click(button(name))
const text = () => document.querySelector('.model-settings')!.textContent!
const uses = (answer: (typeof BY_CLAUDE & { connection?: string }) | typeof BY_OLLAMA) => ({ answer, look: { on: false }, listen: { on: false } }) as const

async function open(says: ModelsState | null): Promise<FakeModels> {
  const models = new FakeModels(says)
  await openNotes({ 'Health/Body.md': 'a', 'Work/Pay/Plan.md': 'b' }, models)
  render(
    <>
      <ModelSettings />
      <DialogHost />
    </>,
  )
  await waitFor(() => expect(document.querySelector('.model-settings, .model-told')?.textContent).not.toBe('Asking your server…'))
  return models
}
/** What the server says from now on, given back by the next change. */
function next(models: FakeModels, says: ModelsState): void {
  models.set.mockImplementationOnce(async () => (models.says = says))
}

beforeEach(() => {
  localStorage.clear()
  server.at = null
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('who does not decide', () => {
  it.each<[string, ModelsState | null, string]>([
    ['a model is on', told(), 'Answers come from Claude (Anthropic). The owner of this server decides this.'],
    ['only the owner may ask it', told({ mayUse: false }), 'Answers come from Claude (Anthropic). The owner of this server decides this, and is the only one who can ask it.'],
    ['none is', told({ on: false }), 'No AI model is connected. The owner of this server can connect one.'],
    ['the server is an older one', null, 'This server does not know AI models.'],
  ])('is told in a sentence when %s', async (_, says, words) => {
    await open(says)
    expect(screen.getByRole('status').textContent).toBe(words)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('is told that the server did not answer', async () => {
    const models = new FakeModels(owned())
    models.isAway = true
    await openNotes({}, models)
    render(<ModelSettings />)
    expect(await screen.findByText('Your server did not answer. Open the settings again to ask once more.')).toBeTruthy()
  })
})

describe('connecting a service', () => {
  it('goes from the choice over the key to what is sent, and turns on nothing before that was agreed to', async () => {
    const models = await open(owned({ hidden: ['Private'], keep: ['Health'] }))
    expect(text()).toContain('Off. Nothing leaves this server.')
    press('Connect a model…')
    expect(document.activeElement?.textContent).toBe('Connect a model')
    press(/^Claude/)
    expect(text()).toContain('you pay Anthropic for each question')
    expect(text()).toContain('It is billed apart from your Claude plan.')
    expect(text()).toContain('Under Scope choose one workspace, not Organization')
    expect(screen.getByRole<HTMLAnchorElement>('link', { name: /^Open platform\.claude\.com/ }).rel).toContain('noreferrer')
    const key = screen.getByLabelText<HTMLInputElement>('Key')
    expect([key.type, key.autocomplete]).toEqual(['password', 'off'])
    fireEvent.change(key, { target: { value: '  made-up-key ' } })
    models.connect.mockResolvedValue({ connection: CLAUDE, models: [model('claude-opus-5-6', { name: 'Opus' }), model('claude-haiku-5', { name: 'Haiku' })], usual: { answer: 'claude-haiku-5', look: null, listen: null } })
    models.says = owned({ hidden: ['Private'], keep: ['Health'], connections: [CLAUDE] })
    press('Connect')
    expect(models.connect).toHaveBeenCalledWith({ kind: 'claude', key: 'made-up-key' })

    expect(await screen.findByRole('heading', { name: 'Turn on answers' })).toBeTruthy()
    expect(text()).toContain('this server sends Anthropic the question and up to 12 passages')
    expect(text()).toContain('with the names, headings, folders and dates of those notes. Remarks and comments in them go along.')
    expect(text()).toContain('The last questions of the same conversation go along.')
    expect(text()).toContain('Nothing is sent before somebody presses a button.')
    expect(text()).toContain('Anthropic usually keeps it for up to 30 days, and longer if its safety checks flag it or the law asks for it (up to 2 years). It does not train on it')
    expect(screen.getByRole('list', { name: 'Not sent, because it is hidden from AI apps:' }).textContent).toBe('Private')
    expect(text()).toContain('Never sent either: Health.')
    expect(screen.getByLabelText<HTMLSelectElement>('Model').value).toBe('claude-haiku-5')
    expect(models.set).not.toHaveBeenCalled()

    next(models, answering({ hidden: ['Private'], keep: ['Health'] }))
    press('Turn on')
    expect(models.set).toHaveBeenCalledWith({ uses: { answer: { connection: 'c-1', model: 'claude-haiku-5' } }, knowsHidden: ['Private'], keepHidden: true })
    expect(await screen.findByText('On. Answers come from Claude.')).toBeTruthy()
    // What had the focus is gone, and one is not left at the top of the page.
    expect(document.activeElement?.textContent).toBe('Try it')
    // The key is nowhere any more.
    expect(document.body.innerHTML).not.toContain('made-up-key')
  })

  it('says what the server said of a key that is not accepted, and leaves it to be mended', async () => {
    const models = await open(owned())
    press('Connect a model…')
    press(/^OpenAI/)
    expect(text()).toContain('It is billed apart from your ChatGPT plan.')
    expect(text()).not.toContain('Scope')
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'wrong' } })
    models.connect.mockRejectedValue(refusal('OpenAI does not accept the key. The owner of this server can put in a new one under Settings, AI models.', { why: 'key' }))
    press('Connect')
    // Whoever reads this is the owner, and is there already.
    expect((await screen.findByRole('alert')).textContent).toBe('OpenAI does not accept the key. Copy it once more, whole, or make a new one.')
    expect(screen.getByLabelText<HTMLInputElement>('Key').value).toBe('wrong')
    models.connect.mockRejectedValue(new Error('Could not reach http://notes.test.'))
    press('Connect')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The server did not answer. Try again in a moment.'))
  })

  it('warns of a key without billing, with which others may read what is sent', async () => {
    const gemini: ModelConnection = { ...CLAUDE, id: 'c-3', kind: 'gemini', name: 'Gemini' }
    await open(owned({ connections: [gemini] }))
    press('Turn on answers…')
    expect(await screen.findByText(/^With a key without billing, Google uses what is sent/)).toBeTruthy()
  })

  it('shows the folders as they are by now when they were others, and asks again', async () => {
    const models = await open(owned({ hidden: ['Private'], connections: [CLAUDE] }))
    press('Turn on answers…')
    await screen.findByLabelText('Model')
    models.set.mockRejectedValueOnce(refusal('The hidden folders have changed. Look at them again.', { status: 409, hidden: ['Private', 'Work/Pay'] }))
    press('Turn on')
    expect((await screen.findByRole('alert')).textContent).toBe('The hidden folders have changed. Look at them again.')
    expect(within(screen.getByRole('list', { name: /^Not sent/ })).getAllByRole('listitem').map((one) => one.textContent)).toEqual(['Private', 'Work/Pay'])
    press('Turn on')
    expect(models.set).toHaveBeenLastCalledWith(expect.objectContaining({ knowsHidden: ['Private', 'Work/Pay'] }))
  })

  it('says plainly what is sent when somebody lets the hidden folders go too', async () => {
    const models = await open(owned({ hidden: ['Private'], connections: [CLAUDE] }))
    press('Turn on answers…')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Never send these' }))
    expect(screen.getByRole('list', { name: 'Hidden from AI apps, and sent all the same:' }).textContent).toBe('Private')
    expect(text()).toContain('Then passages of these folders are sent as well.')
    press('Turn on')
    expect(models.set).toHaveBeenCalledWith(expect.objectContaining({ keepHidden: false }))
  })
})

describe('connecting a program of one’s own', () => {
  it('begins on the PC that keeps the notes, and says that nothing leaves it', async () => {
    const models = await open(owned())
    press('Connect a model…')
    press(/^On my own PC/)
    expect(screen.getByLabelText<HTMLInputElement>('Address').value).toBe('http://127.0.0.1:11434')
    models.connect.mockResolvedValue({ connection: { ...OLLAMA, address: 'http://127.0.0.1:11434' }, models: [model('gemma4:e2b', { outside: false }), model('big:cloud')], usual: { answer: 'gemma4:e2b', look: null, listen: null } })
    press('Connect')
    expect(models.connect).toHaveBeenCalledWith({ kind: 'own', address: 'http://127.0.0.1:11434', key: null, window: 4096 })
    expect(await screen.findByText('The question and the passages go to http://127.0.0.1:11434 and nowhere else.')).toBeTruthy()
    // One that runs elsewhere all the same says so, before it is turned on.
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'big:cloud' } })
    expect(text()).toContain('This model does not run on your PC. The question and the passages are sent to Ollama.')
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gemma4:e2b' } })
    press('Turn on')
    // Nothing is sent outside, so nobody has to know what would be held back.
    expect(models.set).toHaveBeenCalledWith({ uses: { answer: { connection: 'c-2', model: 'gemma4:e2b' } } })
  })

  it('takes another PC in the network, with what that needs', async () => {
    const models = await open(owned())
    press('Connect a model…')
    press(/^On my own PC/)
    fireEvent.click(screen.getByRole('radio', { name: 'On another PC in my network' }))
    expect(screen.getByRole('link', { name: 'How to do that in Ollama' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: ' http://192.168.1.20:11434 ' } })
    fireEvent.change(screen.getByLabelText('How much it reads at once'), { target: { value: '16384' } })
    press('Connect')
    expect(models.connect).toHaveBeenCalledWith({ kind: 'own', address: 'http://192.168.1.20:11434', key: null, window: 16384 })
  })

  it('says it when the program has no model yet, and asks again when it did not answer', async () => {
    const models = await open(owned({ connections: [OLLAMA] }))
    models.listed = vi.fn<typeof models.listed>().mockRejectedValueOnce(refusal('Nothing answers at this address.', { why: 'away' })).mockResolvedValue({ models: [], usual: { answer: null, look: null, listen: null } })
    press('Turn on answers…')
    expect((await screen.findByRole('alert')).textContent).toBe('Nothing answers at this address.')
    press('Try again')
    expect(await screen.findByText('The program has no model yet. Download one in it, and come back.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull()
  })
})

describe('a model that is on', () => {
  it('is tried with one press, and says how long it took', async () => {
    const models = await open(answering())
    expect(text()).toContain('Each question goes to Anthropic, with up to 12 passages of your notes.')
    press('Try it')
    expect(await screen.findByText('It works. It took 2.1 seconds.')).toBeTruthy()
    expect(models.attempt).toHaveBeenCalledWith({ connection: 'c-1', model: 'claude-opus-5-6', use: 'answer' })
  })

  it('has no number for less than a second', async () => {
    const models = await open(answering())
    models.attempt = vi.fn(async () => ({ ok: true as const, ms: 40 }))
    press('Try it')
    expect(await screen.findByText('It works. It took less than a second.')).toBeTruthy()
  })

  it('leaves the words of the server when that failed, though the state is asked for again', async () => {
    const models = await open(answering())
    models.attempt = vi.fn(async () => Promise.reject(refusal('There is no credit left at Anthropic.', { why: 'money' })))
    const many = models.state.mock.calls.length
    press('Try it')
    expect((await screen.findByRole('alert')).textContent).toBe('There is no credit left at Anthropic.')
    models.says = answering({ used: 5 })
    await waitFor(() => expect(models.state.mock.calls.length).toBeGreaterThan(many))
    expect(screen.getByRole('alert').textContent).toBe('There is no credit left at Anthropic.')
  })

  it('says it when the program forgets the beginning of what it reads', async () => {
    const models = await open(answering({ uses: uses(BY_OLLAMA), connections: [OLLAMA] }))
    expect(text()).toContain('Questions and passages stay in your own network.')
    models.attempt = vi.fn(async () => ({ ok: true as const, window: { tokens: 8000, holds: false } }))
    press('Try it')
    expect(await screen.findByText(/^This program reads only the end of what it is sent\./)).toBeTruthy()
  })

  it('is turned off with one press', async () => {
    const models = await open(answering())
    next(models, owned({ connections: [CLAUDE] }))
    press('Turn off')
    expect(models.set).toHaveBeenCalledWith({ uses: { answer: null } })
    expect(await screen.findByText('Claude is connected, and is not asked anything.')).toBeTruthy()
  })

  it.each<[string, ModelConnection, ReturnType<typeof uses>['answer'] | { on: true; service: string; company: string; model: string; outside: boolean }, boolean]>([
    ['a service, whatever its owner calls it', { ...CLAUDE, name: 'Mine' }, BY_CLAUDE, true],
    ['another service', { ...CLAUDE, kind: 'openai', name: 'Claude' }, BY_CLAUDE, false],
    ['a program of one’s own, by the name it has', OLLAMA, BY_OLLAMA, true],
    ['another program of one’s own', { ...OLLAMA, name: 'LM Studio' }, BY_OLLAMA, false],
    ['a program that passes the question on', OLLAMA, { on: true, service: 'Ollama Cloud', company: 'Ollama', model: 'big:cloud', outside: true }, true],
    ['a program, while a service answers', { ...OLLAMA, name: 'Claude' }, BY_CLAUDE, false],
  ])('runs over %s', (_, connection, use, does) => {
    expect(runsOver(connection, use)).toBe(does)
  })

  it('is tried over the connection it runs over, also when that was renamed', async () => {
    const openai: ModelConnection = { ...CLAUDE, id: 'c-9', kind: 'openai', name: 'OpenAI' }
    const models = await open(answering({ connections: [openai, { ...CLAUDE, name: 'For the family' }] }))
    press('Try it')
    await waitFor(() => expect(models.attempt).toHaveBeenCalledWith(expect.objectContaining({ connection: 'c-1' })))
  })

  it('is the connection the server names, where there are two to the same service', async () => {
    const second = { ...CLAUDE, id: 'c-2', name: 'Claude 2' }
    const models = await open(answering({ uses: uses({ ...BY_CLAUDE, connection: 'c-1' }), connections: [CLAUDE, second] }))
    press('Try it')
    await waitFor(() => expect(models.attempt).toHaveBeenCalledTimes(1))
    expect(models.attempt).toHaveBeenCalledWith(expect.objectContaining({ connection: 'c-1' }))
    press('Remove Claude 2')
    expect((await screen.findByRole('dialog')).textContent).not.toContain('turned off')
  })

  it('says nothing works that does not, where nobody says which of two it is', async () => {
    const second = { ...CLAUDE, id: 'c-2', name: 'Claude 2' }
    const models = await open(answering({ connections: [CLAUDE, second] }))
    models.attempt = vi.fn<typeof models.attempt>(async ({ connection }) => (connection === 'c-1' ? Promise.reject(refusal('Claude does not accept the key.', { why: 'key' })) : { ok: true as const, ms: 40 }))
    press('Try it')
    expect((await screen.findByRole('alert')).textContent).toBe('Claude: Claude does not accept the key. Answers may come over this connection. Choose the one that works under "Another model".')
    expect(text()).not.toContain('It works')
    press('Remove Claude 2')
    expect((await screen.findByRole('dialog')).textContent).toContain('If answers come over this one, they are turned off.')
  })

  it('belongs to the connection whose removal turns answers off, which is said first', async () => {
    const models = await open(answering({ connections: [CLAUDE, OLLAMA] }))
    press('Remove Ollama')
    let dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Its address is forgotten here.')
    expect(dialog.textContent).not.toContain('Answers are turned off.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    press('Remove Claude')
    dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Its key is deleted here. Answers are turned off.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(models.remove).toHaveBeenCalledWith('c-1'))
  })

  it('shows what is on now once one is gone, instead of leaving the keyboard nowhere', async () => {
    const models = await open(answering({ connections: [CLAUDE, OLLAMA] }))
    press('Remove Claude')
    const dialog = await screen.findByRole('dialog')
    models.remove.mockImplementationOnce(async () => (models.says = owned({ connections: [OLLAMA] })))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove Claude' })).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('.model-status .btn')))
  })
})

describe('what its owner decides', () => {
  it('is what is never sent, by folder', async () => {
    const models = await open(answering({ keep: ['Health'], hidden: ['Private'] }))
    expect(text()).toContain('Now: Private.')
    press('Add a folder…')
    const folder = screen.getByRole<HTMLInputElement>('combobox', { name: 'Folder' })
    expect([...folder.list!.options].map(({ value }) => value)).toEqual(['Health', 'Work', 'Work/Pay'])
    next(models, answering({ keep: ['Health', 'Work/Pay'], hidden: ['Private'] }))
    fireEvent.change(folder, { target: { value: '/Work/Pay/' } })
    press('Add')
    await waitFor(() => expect(models.set).toHaveBeenLastCalledWith({ keepAdd: ['Work/Pay'] }))
    next(models, answering({ keep: ['Work/Pay'], hidden: ['Private'] }))
    fireEvent.click(await screen.findByRole('button', { name: 'Take "Health" off this list' }))
    await waitFor(() => expect(models.set).toHaveBeenLastCalledWith({ keepRemove: ['Health'] }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Take "Health" off this list' })).toBeNull())
    fireEvent.click(screen.getByRole('checkbox', { name: /^Nor what is hidden from an AI app/ }))
    await waitFor(() => expect(models.set).toHaveBeenLastCalledWith({ keepHidden: false }))
  })

  it('says one folder at a time, and shows what another window did to the list meanwhile', async () => {
    const models = await open(answering({ keep: ['Health'] }))
    next(models, answering({ keep: ['Health', 'Work', 'Diary'] }))
    press('Add a folder…')
    fireEvent.change(screen.getByRole('combobox', { name: 'Folder' }), { target: { value: 'Diary' } })
    press('Add')
    await waitFor(() => expect(models.set).toHaveBeenLastCalledWith({ keepAdd: ['Diary'] }))
    fireEvent.click(await screen.findByRole('button', { name: 'Take "Work" off this list' }))
    await waitFor(() => expect(models.set).toHaveBeenLastCalledWith({ keepRemove: ['Work'] }))
  })

  it('is told of a name on the list that holds nothing back', async () => {
    await open(answering({ keep: ['health', 'Work/Pay', 'Wrk', 'Health/Body.md'] }))
    expect(screen.getByText('There is no "Wrk" in this vault now, so nothing is held back for that name.')).toBeTruthy()
    cleanup()
    await open(answering({ keep: ['Wrk', '*'] }))
    expect(screen.getByText('There is no "Wrk" or "*" in this vault now, so nothing is held back for these names.')).toBeTruthy()
    cleanup()
    await open(answering({ keep: ['Health'] }))
    expect(text()).not.toContain('There is no')
  })

  it('leaves the keyboard at what comes next after a folder, and after turning off', async () => {
    const models = await open(answering({ keep: ['Health', 'Work'] }))
    const go = (name: string): void => {
      button(name).focus()
      press(name)
    }
    next(models, answering({ keep: ['Work'] }))
    go('Take "Health" off this list')
    await waitFor(() => expect(document.activeElement).toBe(button('Take "Work" off this list')))
    next(models, answering())
    go('Take "Work" off this list')
    await waitFor(() => expect(document.activeElement).toBe(button('Add a folder…')))
    go('Add a folder…')
    const folder = screen.getByRole('combobox', { name: 'Folder' })
    expect(document.activeElement).toBe(folder)
    next(models, answering({ keep: ['Work'] }))
    fireEvent.change(folder, { target: { value: 'Work' } })
    go('Add')
    await waitFor(() => expect(document.activeElement).toBe(button('Add a folder…')))
    next(models, owned({ connections: [CLAUDE] }))
    go('Turn off')
    await waitFor(() => expect(document.activeElement).toBe(button('Turn on answers…')))
  })

  it('is who may ask', async () => {
    const models = await open(answering())
    expect(text()).toContain('Everybody else sees the passages, and no answer.')
    next(models, answering({ who: 'everyone' }))
    fireEvent.change(screen.getByLabelText('Who may ask'), { target: { value: 'everyone' } })
    expect(models.set).toHaveBeenCalledWith({ who: 'everyone' })
    expect(await screen.findByText(/^You pay for what they ask\./)).toBeTruthy()
  })

  it('is how much of it a day, said as a number of questions', async () => {
    const models = new FakeModels(answering({ used: 34_120 }))
    const row = { service: 'Claude', use: 'answer', who: 'User', read: 0, written: 0 } as const
    models.used = vi.fn(async () => ({
      today: '2026-12-28', limit: 300_000, used: 34_120, running: 0,
      rows: [{ ...row, day: '2026-12-28', outside: true, asked: 5 }, { ...row, day: '2026-12-28', outside: false, asked: 7 }, { ...row, day: '2026-12-27', outside: true, asked: 9 }],
    }))
    await openNotes({}, models)
    render(<ModelSettings />)
    expect(await screen.findByText(/^Used today: 5 questions, 34,120 of 300,000 tokens \(since .+\)/)).toBeTruthy()
    const limit = screen.getByLabelText<HTMLSelectElement>('Limit for a day')
    expect([...limit.options].map((one) => one.textContent)).toEqual(['About 15 questions', 'About 46 questions', 'About 154 questions', 'About 462 questions', 'No limit'])
    fireEvent.change(limit, { target: { value: '' } })
    expect(models.set).toHaveBeenCalledWith({ limit: null })
  })

  it('is whether another PC of theirs gets the folders that never leave', async () => {
    const models = await open(answering({ connections: [CLAUDE, OLLAMA] }))
    fireEvent.click(screen.getByRole('checkbox', { name: /^Also send this PC the folders that never leave/ }))
    await waitFor(() => expect(models.change).toHaveBeenCalledWith('c-2', { keptTo: true }))
  })

  it('is said of the PC one sees, and of none that somebody else has put there', async () => {
    const models = await open(answering({ connections: [CLAUDE, OLLAMA] }))
    // In another window.
    models.says = answering({ connections: [CLAUDE, { ...OLLAMA, address: 'http://192.168.1.99:11434' }] })
    fireEvent.click(screen.getByRole('checkbox', { name: /^Also send this PC the folders that never leave/ }))
    expect((await screen.findByRole('alert')).textContent).toBe('The address of this connection is another one by now. Look at it, and choose again.')
    expect(models.change).not.toHaveBeenCalled()
    expect(text()).toContain('http://192.168.1.99:11434')
  })

  it('gives a new key to the address that is seen, whatever the server has by now', async () => {
    const models = await open(answering({ connections: [CLAUDE, OLLAMA] }))
    press('Change Ollama')
    fireEvent.change(screen.getByLabelText('New key'), { target: { value: 'made-up-key' } })
    press('Save')
    expect(models.change).toHaveBeenCalledWith('c-2', { key: 'made-up-key', address: OLLAMA.address })
    await waitFor(() => expect(screen.queryByLabelText('New key')).toBeNull())
    press('Change Claude')
    fireEvent.change(screen.getByLabelText('New key'), { target: { value: 'made-up-key' } })
    press('Save')
    expect(models.change).toHaveBeenLastCalledWith('c-1', { key: 'made-up-key' })
  })

  it('is what a connection is called, and its key, which is never shown', async () => {
    const models = await open(answering({ connections: [CLAUDE, { ...OLLAMA, hasKey: true }] }))
    press('Change Ollama')
    expect(document.activeElement).toBe(screen.getByLabelText('Name'))
    expect(screen.getByLabelText<HTMLInputElement>('New key').value).toBe('')
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'http://192.168.1.21:11434' } })
    expect(text()).toContain('Another address does not get the key of this one.')
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Big PC' } })
    press('Save')
    expect(models.change).toHaveBeenCalledWith('c-2', { name: 'Big PC', address: 'http://192.168.1.21:11434' })
    // Closed, and back where one was.
    await waitFor(() => expect(document.activeElement).toBe(button('Change Ollama')))
    expect(screen.queryByLabelText('New key')).toBeNull()
  })
})

it('is where the cursor goes when somebody came to the settings for it', async () => {
  openModelSettings()
  await open(owned())
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Connect a model…'))
})

it.each([
  ['http://192.168.1.4:4777', true],
  ['https://notes.test', false],
  ['http://127.0.0.1:4777', false],
])('warns before a key is typed for a server at %s: %s', async (at, does) => {
  server.at = at
  await open(owned())
  press('Connect a model…')
  press(/^Claude/)
  expect(screen.queryAllByText(/^This connection is not encrypted\./)).toHaveLength(does ? 1 : 0)
})

it('knows where a key is made for every service', () => {
  for (const { page } of Object.values(SERVICES)) expect(new URL(page).protocol).toBe('https:')
})
