/**
 * The settings window's page with the app's commands played by the test: what
 * the reader types about the AI memory is saved, and kept when it is not; and who
 * may do what is changed only by a button that says so.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { beforeEach, expect, it, vi } from 'vitest'

import { named as called } from '../../src/core/names.ts'

const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')
const $ = (id) => document.getElementById(id)

let app, refuse, waits

/** The app's side: `set_assistant` as src-tauri/src/app.rs does it. */
async function invoke(command, args) {
  // A browser takes the focus from a field that is switched off; jsdom does not.
  const field = document.activeElement
  if (field.disabled) {
    field.disabled = false
    field.blur()
    field.disabled = true
  }
  if (command === 'set_assistant') {
    await waits
    const { token, hidden, ...rest } = args.assistant
    if (rest.address === 'Office PC') throw '"Office PC" is not an address.'
    if (refuse) throw refuse
    const kept = token || (rest.address === app.assistant.address || !app.assistant.address ? app.token : '')
    app.token = kept
    app.saves.push(hidden)
    app.assistant = { ...app.assistant, ...rest, hidden: hidden.map((h) => h.trim()).filter(Boolean), hasToken: Boolean(kept) }
    app.assistant.unmatched = app.assistant.hidden.filter((path) => path !== 'Private' && path !== 'Work')
  }
  if (command === 'set_role') app.role = args.role
  if (command === 'set_recorder') {
    if (refuse) throw refuse
    Object.assign(app.recorder, args.recorder, { skip: args.recorder.skip.map((h) => h.trim()).filter(Boolean) })
  }
  if (command === 'bring_chats' && refuse) throw refuse
  if (command === 'bring_chats') app.recorder.bringing = [0, 0]
  if (command === 'recorder_state' || command === 'bring_chats') {
    const { enabled: _, from: __, skip: ___, ...status } = app.recorder
    return structuredClone(status)
  }
  if (command === 'seen_apps') return [{ id: 'two', name: 'II' }, { id: 'open-bot', name: 'OpenBot' }]
  const { rules } = app
  if (Object.hasOwn(about, command)) {
    app.sent.push([command, structuredClone(args)])
    if (refuse) throw refuse
    about[command](rules, args)
  }
  if (Object.hasOwn(bring, command)) {
    app.bring.asked.push(command)
    if (refuse) throw refuse
    bring[command](app.bring)
    return structuredClone(app.bring.step)
  }
  const { saves, token, sent, bring: _, ...state } = app
  if (command === 'add_key') return { made: { name: args.name, ai: args.ai, token: 'slk_secret' }, state: structuredClone(state) }
  return structuredClone(state)
}

/** What each command about the rules does with them. */
const about = {
  set_app_rules(rules, { id, name, may }) {
    rules.apps = rules.apps.filter((one) => one.id !== id)
    if (may) rules.apps.push({ id, name, may })
  },
  add_key: (rules, { ai, name, may }) => rules.keys.push({ id: name.toLowerCase(), ai, name, may, elsewhere: null }),
  set_key_rules: (rules, { id, may }) => (rules.keys.find((one) => one.id === id).may = may),
  remove_key: (rules, { id }) => (rules.keys = rules.keys.filter((one) => one.id !== id)),
  set_history_limits: (_, limits) => (app.history = limits),
}

/** What each command about bringing in notes does, as src-tauri/src/import.rs has it. */
const looked = {
  step: 'found', title: 'Obsidian folder: 2 notes', folder: 'Imported/Obsidian 2026-12-24', lines: ['One <b>.', 'Two.'],
  warning: 'AI apps can read these too.', remedy: 'Hide the folder first.',
}
const bring = {
  import_step: () => {},
  choose_import: (it) => (it.step = { step: 'looking' }),
  start_import: (it) => (it.step = { step: 'copying', copied: 0, of: 1200, folder: looked.folder }),
  stop_import: (it) => (it.step = it.step.step === 'copying' ? it.step : { step: 'none' }),
  open_import_report: () => {},
}

const settle = () => vi.advanceTimersByTimeAsync(1000)

/** Types `text` at the end of a field that has the focus. */
function type(id, text) {
  $(id).focus()
  for (const letter of text) {
    if ($(id).disabled) throw new Error(`"${letter}" was typed while the field was off`)
    $(id).value += letter
    $(id).dispatchEvent(new Event('input', { bubbles: true }))
  }
}

/** Goes to another field, which tells the one left of its change first. */
async function leave(id, to) {
  $(id).dispatchEvent(new Event('change', { bubbles: true }))
  $(to).focus()
  await settle()
}

/** To another window and back: some web views tell the field of its change,
 *  which keeps the focus, and some do not. */
async function away(id, tells) {
  if (tells) $(id).dispatchEvent(new Event('change', { bubbles: true }))
  window.dispatchEvent(new Event('blur'))
  await settle()
  window.dispatchEvent(new Event('focus'))
  await settle()
}

async function open(assistant = {}, role = 'host', change = () => {}) {
  app = {
    firstRun: false,
    vault: '/notes',
    role,
    share: { enabled: false, port: 4899, active: false, addresses: [] },
    assistant: {
      enabled: true, access: 'read', folder: 'Memory', hidden: [], unmatched: [], address: '', hasToken: false,
      apps: [
        { id: 'one', name: 'One', how: 'Run this.', text: 'one add', more: [] },
        { id: 'two', name: 'Two', how: 'Open `two.json`.', text: '{\n}', more: ['First.', 'Then `two` <b>.'] },
      ],
      warning: null, ...assistant,
    },
    recorder: {
      enabled: false, from: 'now', turnedOn: 0, skip: [], turns: 0, last: null, error: null, notUnderstood: [],
      bringing: null, brought: null,
    },
    rules: { problem: null, folders: ['Memory', 'Private'], apps: [], keys: [] },
    history: { days: 90, megabytes: 1000 },
    saves: [],
    sent: [],
    bring: { step: { step: 'none' }, asked: [] },
    token: assistant.hasToken ? 'saved token' : '',
  }
  document.documentElement.innerHTML = read('../ui/index.html').replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '')
  change(app)
  // In the order of the page: they share their names, as scripts of one page do.
  const scripts = [...document.querySelectorAll('script[src]')].map((script) => read(`../ui/${script.getAttribute('src')}`))
  new Function('window', scripts.join('\n'))(fresh())
  await settle()
}

/** `window`, with the listeners of the page before this one gone. */
let listeners = []
function fresh() {
  for (const [kind, listener] of listeners) window.removeEventListener(kind, listener)
  listeners = []
  const add = (kind, listener) => {
    listeners.push([kind, listener])
    window.addEventListener(kind, listener)
  }
  return { __TAURI_INTERNALS__: { invoke }, addEventListener: add }
}

beforeEach(() => {
  vi.useFakeTimers()
  refuse = null
  waits = undefined
  return () => vi.useRealTimers()
})

it('saves hidden folders while they are typed, without taking the field away', async () => {
  await open()
  type('assistant-hidden', 'Private')
  await settle()
  expect(app.assistant.hidden).toEqual(['Private'])
  // A save on its way does not eat what is typed meanwhile.
  let done
  waits = new Promise((resolve) => (done = resolve))
  type('assistant-hidden', '\nWo')
  await settle()
  type('assistant-hidden', 'rk')
  done()
  await settle()
  expect($('assistant-hidden').value).toBe('Private\nWork')
  expect(app.assistant.hidden).toEqual(['Private', 'Work'])
  expect(document.activeElement).toBe($('assistant-hidden'))
})

it('saves what is being typed when the reader goes to another window', async () => {
  await open({ hidden: ['Private'] })
  type('assistant-folder', ' 2')
  window.dispatchEvent(new Event('blur'))
  await settle()
  expect(app.assistant.folder).toBe('Memory 2')
  const before = app.saves.length
  window.dispatchEvent(new Event('blur'))
  await settle()
  expect(app.saves.length).toBe(before)
})

it.each([true, false])('keeps half a line when the reader looks something up elsewhere (told: %s)', async (tells) => {
  await open({}, 'client')
  type('assistant-hidden', 'Private\n')
  await away('assistant-hidden', tells)
  type('assistant-hidden', 'Work')
  await leave('assistant-hidden', 'assistant-address')
  expect(app.assistant.hidden).toEqual(['Private', 'Work'])
  type('assistant-address', 'http://192.168')
  await away('assistant-address', tells)
  type('assistant-address', '.1.20')
  await leave('assistant-address', 'assistant-token')
  type('assistant-token', 'first')
  await away('assistant-token', tells)
  type('assistant-token', 'second')
  await leave('assistant-token', 'assistant-folder')
  expect(app).toMatchObject({ token: 'firstsecond', assistant: { address: 'http://192.168.1.20' } })
  expect($('assistant-token').value).toBe('')
})

it('saves a token and a memory folder without waiting for the field to be left', async () => {
  await open({ address: 'http://pc:4899', hasToken: true }, 'client')
  type('assistant-token', 'new token')
  await settle()
  expect(app.token).toBe('new token')
  type('assistant-folder', ' of AI')
  await settle()
  expect(app).toMatchObject({ token: 'new token', assistant: { folder: 'Memory of AI' } })
  // An address half typed is no other PC yet.
  type('assistant-address', '9')
  await settle()
  expect(app).toMatchObject({ token: 'new token', assistant: { address: 'http://pc:4899' } })
})

it('loses no click that comes while the field that was left is saved', async () => {
  await open()
  let done
  waits = new Promise((resolve) => (done = resolve))
  type('assistant-hidden', 'Work')
  $('assistant-hidden').dispatchEvent(new Event('change', { bubbles: true }))
  $('assistant-access').focus()
  await vi.advanceTimersByTimeAsync(10)
  $('assistant-access').value = 'memory'
  $('assistant-access').dispatchEvent(new Event('change', { bubbles: true }))
  const client = document.querySelector('input[name="role"][value="client"]')
  expect(client.disabled).toBe(false)
  client.click()
  await vi.advanceTimersByTimeAsync(10)
  done()
  await settle()
  expect(app).toMatchObject({ role: 'client', assistant: { access: 'memory', hidden: ['Work'] } })
  expect($('assistant-access').value).toBe('memory')
  expect(client.checked && !client.disabled).toBe(true)
})

it('is not held up by a field that is not shown, nor in turning it off', async () => {
  await open({}, 'client')
  type('assistant-address', 'Office PC')
  await leave('assistant-address', 'assistant-hidden')
  expect($('assistant-error').textContent).toContain('is not an address')
  const host = document.querySelector('input[name="role"][value="host"]')
  host.checked = true
  host.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
  expect($('assistant-error').hidden).toBe(true)
  type('assistant-hidden', 'Work')
  await leave('assistant-hidden', 'assistant-folder')
  expect(app.assistant.hidden).toEqual(['Work'])

  await open({}, 'client')
  type('assistant-address', 'Office PC')
  await leave('assistant-address', 'assistant-hidden')
  $('assistant-enabled').click()
  await settle()
  expect(app.assistant).toMatchObject({ enabled: false, address: '' })
  expect($('assistant-address').value).toBe('')
})

it('takes an address and then a token, and asks for what is missing', async () => {
  await open({}, 'client')
  expect($('assistant-missing').textContent).toContain('the address and the access token')
  type('assistant-address', 'http://pc:4899')
  await leave('assistant-address', 'assistant-token')
  expect($('assistant-address').value).toBe('http://pc:4899')
  expect($('assistant-missing').textContent).toContain('Enter the access token')
  type('assistant-token', 'secret')
  await leave('assistant-token', 'assistant-access')
  expect(app).toMatchObject({ token: 'secret', assistant: { address: 'http://pc:4899' } })
  expect($('assistant-missing').hidden).toBe(true)
  expect($('assistant-token').value).toBe('')
})

it('says beside the field why a change was refused, and keeps the text to correct', async () => {
  await open()
  refuse = '"../Other" is not a folder in your notes.'
  type('assistant-hidden', 'Private\n../Other')
  await leave('assistant-hidden', 'assistant-access')
  expect($('assistant-error').textContent).toBe('Not saved. "../Other" is not a folder in your notes.')
  window.dispatchEvent(new Event('focus'))
  await settle()
  expect($('assistant-hidden').value).toBe('Private\n../Other')
  refuse = null
  $('assistant-hidden').value = 'Private\nPrivat'
  await leave('assistant-hidden', 'assistant-access')
  expect($('assistant-error').hidden).toBe(true)
  expect($('assistant-unmatched').textContent).toContain('There is no "Privat" in your notes now')
})

it('shows how the chosen AI app is connected, and keeps the choice', async () => {
  await open()
  expect($('assistant-text').textContent).toBe('one add')
  $('assistant-app').value = 'two'
  $('assistant-app').dispatchEvent(new Event('change', { bubbles: true }))
  type('assistant-hidden', 'Private')
  await settle()
  expect($('assistant-app').options.length).toBe(2)
  expect($('assistant-how').innerHTML).toBe('Open <code>two.json</code>.')
  expect($('assistant-text').textContent).toBe('{\n}')
  expect($('assistant-more').innerHTML).toBe('<p>First.</p><p>Then <code>two</code> &lt;b&gt;.</p>')
  const writeText = vi.fn().mockResolvedValue()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  $('copy-text').click()
  await settle()
  expect(writeText).toHaveBeenCalledWith('{\n}')
  vi.unstubAllGlobals()
})

const may = (everywhere, ...folders) => ({
  everywhere,
  folders: folders.map(([folder, access]) => ({ folder, access })),
})
const named = (name) => document.querySelector(`[aria-label="${name}"]`)
const button = (within, text) => [...within.querySelectorAll('button')].find((one) => one.textContent === text)
const visible = (element) => !element.closest('[hidden]')

/** With the settings of a PC that shares, and one key. */
const sharing = (state) => {
  state.share = { ...state.share, enabled: true, active: true }
  state.rules.keys = [{ id: 'rina', ai: false, name: 'Rina', may: may('write', ['Private', 'none']), elsewhere: null }]
}

async function pick(select, value) {
  select.focus()
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
}

it('makes a key, shows it once, and keeps what was typed when it is refused', async () => {
  await open({}, 'host', sharing)
  $('add-ai').click()
  const form = $('key-form').querySelector('form')
  expect(document.activeElement).toBe(form.querySelector('input'))
  form.querySelector('input').value = 'Hermes'
  button(form, 'Add a folder').click()
  const folder = document.activeElement
  folder.value = 'Privat'
  refuse = 'Not that one.'
  button(form, 'Make the key').click()
  await settle()
  expect(form.querySelector('[role="alert"]').textContent).toBe('Not that one.')
  // Another window and back reads everything again; the form stays as it is.
  window.dispatchEvent(new Event('focus'))
  await settle()
  expect(folder.isConnected && folder.value).toBe('Privat')
  expect(form.querySelector('input').value).toBe('Hermes')
  refuse = null
  folder.value = 'Private'
  button(form, 'Make the key').click()
  await settle()
  expect(app.sent.at(-1)).toEqual([
    'add_key', { ai: true, name: 'Hermes', may: may('propose', ['Memory', 'write'], ['Private', 'none']) },
  ])
  expect($('key-form').children.length).toBe(0)
  expect($('made-token').textContent).toBe('slk_secret')
  expect($('people').textContent).toContain('This key is shown only now.')
  // The switch on the other PC would let it suggest nothing.
  expect($('made-how').textContent).toContain('choose "Read and change all notes": this key still holds it to what you chose here.')
  window.dispatchEvent(new Event('focus'))
  await settle()
  expect(visible($('made')) && $('made-token').textContent).toBe('slk_secret')
  expect(visible($('add-person'))).toBe(false)
  $('made-done').click()
  expect(document.documentElement.innerHTML).not.toContain('slk_secret')
  expect(visible($('add-person'))).toBe(true)
  expect($('keys').textContent).toContain('Memory: Change notes, I can undo · Private: No access · Everything else: Ask me first')
})

it('changes what a key may do only when Save is pressed', async () => {
  await open({}, 'host', sharing)
  named('Change what Rina may do').click()
  const form = $('keys').querySelector('form')
  expect(form.querySelector('.named').textContent).toContain('Everything else')
  await pick(form.querySelector('select'), 'none')
  await away('share-port', false)
  expect(app.sent).toEqual([])
  expect(form.isConnected && form.querySelector('select').value).toBe('none')
  button(form, 'Cancel').click()
  expect($('keys').querySelector('form')).toBe(null)
  expect(document.activeElement).toBe(named('Change what Rina may do'))
  named('Change what Rina may do').click()
  const again = $('keys').querySelector('form')
  expect(again.querySelector('select').value).toBe('write')
  named('Remove the rule for Private').click()
  expect(again.querySelector('.named').textContent).not.toContain('Everything else')
  again.querySelector('select').value = 'read'
  button(again, 'Save').click()
  await settle()
  expect(app.sent).toEqual([['set_key_rules', { id: 'rina', may: may('read') }]])
  expect($('keys').textContent).toContain('Everything: Only read')
  expect(document.activeElement).toBe(named('Change what Rina may do'))
})

it('calls no app and no person like the reader, in the words SpaceLink has for them', async () => {
  const names = ['You', 'user', 'M\u0435', '\u200bYou', '\u028f\u1d0f\u1d1c', '\u04af\u0585\u057d', '\u1d1c\ua731\u1d07\u0280', '\u029c\u1d1c\u1d0d\u1d00\u0274', '\u03b7\u03c5\u03bc\u03b1\u0578', '\u0442\u043d\u0435\u057d\u0455\u0435\u0433', 'Rina', 'Young', 'a\u202eb']
  await open({}, 'host', (state) => {
    const all = { everywhere: 'write', folders: [] }
    state.rules.apps = names.map((name, nth) => ({ id: `app-${nth}`, name, may: all }))
    state.rules.keys = names.map((name, nth) => ({ id: `key-${nth}`, ai: false, name, may: all, elsewhere: null }))
  })
  const shown = (list) => [...$(list).querySelectorAll('.who-name strong')].map((name) => name.textContent)
  expect(shown('apps').slice(2, 2 + names.length)).toEqual(names.map((name) => called(name, 'ai')))
  expect(shown('keys')).toEqual(names.map((name) => called(name, 'person')))
  expect(shown('keys')[0]).toBe('You (another person)')
  expect($('apps').querySelector('[aria-label="What You (an AI) may do"]')).toBeTruthy()
  button($('keys'), 'Change…').click()
  expect($('keys').querySelector('form').textContent).toContain('What You (another person) may do')
  button($('keys').querySelector('form'), 'Cancel').click()
  button($('keys'), 'Remove').click()
  expect($('keys').textContent).toContain('You (another person) is cut off within seconds.')
})

it('takes a key away only after asking', async () => {
  await open({}, 'host', sharing)
  named('Remove the key of Rina').click()
  expect(document.activeElement.textContent).toBe('Keep it')
  expect($('keys').textContent).toContain('Rina is cut off within seconds.')
  document.activeElement.click()
  await settle()
  expect(app.sent).toEqual([])
  expect(document.activeElement).toBe(named('Remove the key of Rina'))
  document.activeElement.click()
  button($('keys'), 'Remove the key').click()
  await settle()
  expect(app.sent).toEqual([['remove_key', { id: 'rina' }]])
  expect($('keys').children.length).toBe(0)
  expect(visible($('no-keys'))).toBe(true)
})

it('gives an app a choice of its own without letting go of what the first row hides', async () => {
  await open({}, 'host', ({ rules }) => {
    rules.apps = [{ id: '*', name: 'Any other AI app', may: may('read', ['Private', 'none']) }]
  })
  const names = () => [...$('apps').querySelectorAll('strong')].map((one) => one.textContent)
  expect(names()).toEqual(['Any other AI app', 'Two', 'OpenBot'])
  const two = named('What Two may do')
  expect(two.value).toBe('same')
  expect(two.selectedOptions[0].textContent).toBe('Same as any other AI app')
  await pick(two, 'write')
  expect(app.sent).toEqual([['set_app_rules', { id: 'two', name: 'Two', may: may('write', ['Private', 'none']) }]])
  expect(document.activeElement).toBe(two)
  expect(two.closest('li').textContent).toContain('Private: No access')
  await pick(two, 'same')
  expect(app.sent.at(-1)).toEqual(['set_app_rules', { id: 'two', name: 'Two', may: null }])
  // One that changed nothing yet is added by hand, and not saved before a choice.
  expect([...$('other-app').options].map((one) => one.value)).toEqual(['one'])
  $('add-app').click()
  expect(document.activeElement).toBe(named('What One may do'))
  expect(visible($('apps-add'))).toBe(false)
  expect(app.sent.length).toBe(2)
  // A refusal leaves what is shown as it is saved.
  refuse = 'The disk is full.'
  await pick(named('What any other AI app may do'), 'write')
  expect(named('What any other AI app may do').value).toBe('read')
  expect($('apps-error').textContent).toBe('Not saved. The disk is full.')
})

it('lets an AI ask first, and never offers that for a person', async () => {
  await open({}, 'host', (state) => {
    sharing(state)
    state.rules.keys.push({ id: 'hermes', ai: true, name: 'Hermes', may: may('propose', ['Memory', 'write']), elsewhere: null })
  })
  const words = (select) => [...select.options].map((one) => one.textContent)
  const forAi = ['Change notes, I can undo', 'Ask me first', 'Only read', 'No access']
  const forPerson = forAi.filter((one) => one !== 'Ask me first')
  expect(words(named('What any other AI app may do'))).toEqual(forAi)
  expect(words(named('What Two may do'))).toEqual(['Same as any other AI app', ...forAi])
  const explained = 'waits in SpaceLink, under Changes, until you accept it'
  expect($('app-rules').textContent).toContain(explained)

  const offered = (opener, form, expected) => {
    opener.click()
    button(form(), 'Add a folder').click()
    const all = [...form().querySelectorAll('select')]
    expect(all.length).toBeGreaterThan(1)
    for (const select of all) expect(words(select)).toEqual(expected)
    expect(form().textContent.includes(explained)).toBe(expected === forAi)
    button(form(), 'Cancel').click()
  }
  offered($('add-ai'), () => $('key-form'), forAi)
  offered($('add-person'), () => $('key-form'), forPerson)
  offered(named('Change what Hermes may do'), () => $('keys').querySelector('form'), forAi)
  offered(named('Change what Rina may do'), () => $('keys').querySelector('form'), forPerson)
  offered(named('Folders: what Two may do in each'), () => $('apps').querySelector('form'), forAi)
  expect(app.sent).toEqual([])
})

it('says beside the choices which AI apps do not ask yet, and what to do', async () => {
  await open({ access: 'full' })
  const text = $('apps-old').textContent.replace(/\s+/g, ' ')
  expect(visible($('apps-old'))).toBe(true)
  expect(text).toContain('while SpaceLink is closed')
  expect(text).toContain('without asking')
  expect(text).toContain('Quit that AI app and open it again')
  // Read before the choice is made.
  expect($('apps-old').compareDocumentPosition($('apps')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('leaves an app that asks first its memory, and takes that away with the choice', async () => {
  await open({ access: 'full', folder: 'AI/Memory' }, 'host', ({ rules }) => {
    rules.apps = [{ id: '*', name: 'Any other AI app', may: may('write', ['Private', 'none']) }]
  })
  const sent = () => app.sent.at(-1)[1].may
  const two = named('What Two may do')
  await pick(two, 'propose')
  expect(sent()).toEqual(may('propose', ['Private', 'none'], ['AI/Memory', 'write']))
  expect(two.closest('li').textContent).toContain('AI/Memory: Change notes, I can undo')
  // Who chooses "No access" after it does not leave a folder open unawares.
  await pick(two, 'none')
  expect(sent()).toEqual(may('none', ['Private', 'none']))
  // A rule that somebody made for that folder stays as it is, and after it too.
  for (const rule of [['ai/memory/', 'write'], ['AI', 'read'], ['AI/Memory', 'none']]) {
    await open({ access: 'full', folder: 'AI/Memory' }, 'host', ({ rules }) => {
      rules.apps = [{ id: 'two', name: 'Two', may: may('read', rule) }]
    })
    await pick(named('What Two may do'), 'propose')
    expect(sent()).toEqual(may('propose', rule))
    await pick(named('What Two may do'), 'read')
    expect(sent()).toEqual(may('read', rule))
  }
})

it('starts from the first row that asks first, and keeps no more than what is chosen', async () => {
  await open({ access: 'full' }, 'host', ({ rules }) => {
    rules.apps = [{ id: '*', name: 'Any other AI app', may: may('propose', ['Memory', 'write'], ['Private', 'none']) }]
  })
  const two = named('What Two may do')
  await pick(two, 'propose')
  expect(app.sent.at(-1)[1].may).toEqual(may('propose', ['Memory', 'write'], ['Private', 'none']))
  await pick(two, 'none')
  expect(app.sent.at(-1)[1].may).toEqual(may('none', ['Private', 'none']))
})

it('says when "Ask me first" cannot do what it promises', async () => {
  const asks = (folders, assistant) =>
    open(assistant, 'host', ({ rules }) => {
      rules.apps = [{ id: 'two', name: 'Two', may: may('propose', ...folders) }]
    })
  // The switch above lets no AI app change anything but the memory folder.
  await asks([['Memory', 'write']], { access: 'read' })
  expect(visible($('apps-ask'))).toBe(true)
  expect($('apps-ask').textContent).toContain('Then choose "Read and change all notes" above.')
  // With that switch, an app without a choice of its own could change everything.
  expect($('apps-ask').textContent).toContain('first choose "Ask me first" for "Any other AI app" too')
  await pick(named('What any other AI app may do'), 'propose')
  expect($('apps-ask').textContent).not.toContain('Any other AI app')
  await asks([['Memory', 'write']], { access: 'full' })
  expect(visible($('apps-ask'))).toBe(false)
  expect(named('What Two may do').closest('li').textContent).not.toContain('memory folder')
  // The memory was moved to another folder since.
  await asks([['Memory', 'write']], { access: 'full', folder: 'AI memory' })
  expect(named('What Two may do').closest('li').textContent).toContain('memory folder "AI memory"')
  // Nobody asks: nothing to say.
  await open({ access: 'read' })
  expect(visible($('apps-ask'))).toBe(false)
})

it('does not call the memory folder misspelled before anything is in it', async () => {
  await open({ access: 'full' }, 'host', (state) => {
    sharing(state)
    const all = may('propose', ['Memory', 'write'], ['Privat', 'none'])
    for (const one of all.folders) one.missing = true
    state.rules.apps = [{ id: 'two', name: 'Two', may: all }]
    state.rules.keys.push({ id: 'hermes', ai: true, name: 'Hermes', may: all, elsewhere: null })
  })
  for (const list of ['apps', 'keys']) {
    expect($(list).textContent).toContain('There is no "Privat" in your notes now')
    expect($(list).textContent).not.toContain('"Memory"')
  }
})

it('says when a rule is about no folder, and when a choice above allows less', async () => {
  await open({ access: 'memory' }, 'host', (state) => {
    sharing(state)
    state.rules.keys[0].may.folders[0].missing = true
    state.rules.keys[0].elsewhere = '/old notes'
  })
  expect($('keys').textContent).toContain('There is no "Private" in that folder now, so that rule does nothing.')
  expect($('keys').textContent).toContain('This key still opens the folder it was made for, /old notes.')
  expect($('apps-limit').textContent).toContain('AI apps see and change only the folder "Memory".')
})

it('asks before old versions are deleted, and keeps what was typed meanwhile', async () => {
  await open()
  const set = async (id, value) => {
    $(id).focus()
    $(id).value = value
    await leave(id, 'share-port')
  }
  await set('history-days', '0')
  expect($('history-error').textContent).toBe('Choose from 1 to 3650 days.')
  window.dispatchEvent(new Event('focus'))
  await settle()
  expect($('history-days').value).toBe('0')
  await set('history-days', '30')
  expect(app.sent).toEqual([])
  expect($('history-ask').textContent).toContain('Versions older than 30 days are deleted, and cannot be brought back.')
  button($('history-ask'), 'Leave it as it was').click()
  expect($('history-days').value).toBe('90')
  await set('history-days', '365')
  expect(app.sent).toEqual([['set_history_limits', { days: 365, megabytes: 1000 }]])
  await set('history-size', '500')
  expect($('history-ask').textContent).toContain('none of the last 7 days')
  button($('history-ask'), 'Keep less').click()
  await settle()
  expect(app.sent.at(-1)).toEqual(['set_history_limits', { days: 365, megabytes: 500 }])
  expect($('history-ask').children.length).toBe(0)
})

it('shows each part only where it counts', async () => {
  await open()
  expect(['people', 'history', 'app-rules'].map((id) => visible($(id)))).toEqual([false, true, true])
  await open({}, 'host', (state) => {
    sharing(state)
    state.share.enabled = false
  })
  expect(visible($('people')) && visible($('keys-unshared'))).toBe(true)
  await open({}, 'client', (state) => (state.rules = null))
  expect(['people', 'history', 'app-rules'].map((id) => visible($(id)))).toEqual([false, false, false])
  expect(visible($('apps-elsewhere'))).toBe(true)
  await open({}, 'host', (state) => (state.rules = { problem: 'The file is broken.', folders: [], apps: [], keys: [] }))
  expect($('keys-problem').textContent).toContain('The file is broken.')
  expect(['people', 'add-ai', 'apps', 'apps-add', 'no-keys'].map((id) => visible($(id)))).toEqual([true, false, false, false, false])
})

it('has a name for everything that can be used', async () => {
  await open({}, 'host', sharing)
  named('Change what Rina may do').click()
  $('add-person').click()
  named('Folders: what any other AI app may do in each').click()
  for (const one of document.querySelectorAll('input, select, textarea, button')) {
    const words = one.getAttribute('aria-label') || [...(one.labels || [])].map((label) => label.textContent).join('') || (one.matches('button') && one.textContent)
    // The rest is filled in by other parts of the page.
    expect(words && words.trim(), one.outerHTML).toBeTruthy()
  }
  const ids = [...document.querySelectorAll('[id]')].map((one) => one.id)
  expect(new Set(ids).size).toBe(ids.length)
})

const shown = (id) => !$(id).closest('[hidden]')

it('copies notes of another app only after what was found was shown, and tells how far it is', async () => {
  await open()
  expect(shown('import-choose')).toBe(true)
  expect(shown('import-start')).toBe(false)
  $('import-choose').focus()
  $('import-choose').click()
  await settle()
  expect($('import-far').textContent).toBe('Looking through the folder. Nothing is copied yet.')
  expect(document.activeElement).toBe($('import-stop'))

  app.bring.step = looked
  await settle()
  // On no button: whoever just pressed Stop would else begin the copying with it.
  expect(document.activeElement).toBe($('import-title'))
  expect($('import-start').getAttribute('aria-describedby').split(' ').map((id) => $(id).textContent)).toEqual(
    [looked.warning, looked.remedy],
  )
  expect([...$('import-lines').children].map((line) => line.textContent)).toEqual(looked.lines)
  expect($('import-found').textContent).toContain('AI apps can read these too. Hide the folder first.')
  expect(app.bring.asked).not.toContain('start_import')

  $('import-start').click()
  await settle()
  expect(document.activeElement).toBe($('import-stop'))
  // Seen at once, and read out every five seconds only.
  const told = new Set()
  for (let copied = 0; copied <= 1200; copied += 60) {
    app.bring.step = { ...app.bring.step, copied }
    await vi.advanceTimersByTimeAsync(500)
    told.add($('import-told').textContent)
    expect($('import-far').textContent).toBe(`Copying: ${copied.toLocaleString('en')} of 1,200.`)
    expect($('import-bar').value).toBe(copied)
  }
  expect(told.size).toBeLessThanOrEqual(4)

  app.bring.step = { step: 'done', said: 'Done. 1,200 files.', report: 'Imported/Import report.md' }
  await settle()
  expect($('import-done').textContent).toBe('Done. 1,200 files.')
  expect(document.activeElement).toBe($('import-report'))
  $('import-report').click()
  await settle()
  expect(app.bring.asked.at(-1)).toBe('open_import_report')
  // Nothing is asked for ever once it is done.
  const asked = app.bring.asked.length
  await vi.advanceTimersByTimeAsync(20_000)
  expect(app.bring.asked.length).toBe(asked)
})

it('finds an import on its way when the window is opened again, and lets it be stopped', async () => {
  await open({}, 'host', (it) => (it.bring.step = { step: 'copying', copied: 5, of: 9, folder: 'x' }))
  expect($('import-far').textContent).toBe('Copying: 5 of 9.')
  expect(shown('import-choose')).toBe(false)
  $('import-stop').click()
  await settle()
  expect(app.bring.asked).toContain('stop_import')
  app.bring.step = { step: 'done', said: 'Stopped.', report: null }
  await settle()
  expect($('import-done').textContent).toBe('Stopped.')
  expect(shown('import-report')).toBe(false)
  expect(shown('import-choose')).toBe(true)
})

it('keeps what was found while the folder is hidden from AI apps, and does not call that useless', async () => {
  await open({ unmatched: [] }, 'host', (it) => (it.bring.step = looked))
  app.assistant.unmatched = [looked.folder]
  await settle()
  window.dispatchEvent(new Event('focus'))
  await settle()
  expect(shown('import-start')).toBe(true)
  expect(shown('assistant-unmatched')).toBe(false)
  $('import-cancel').click()
  await settle()
  expect(shown('import-start')).toBe(false)
  expect(shown('assistant-unmatched')).toBe(true)
})

it('says why notes could not be brought in, and where they can be', async () => {
  await open()
  refuse = 'This folder is not there. Choose another.'
  $('import-choose').click()
  await settle()
  expect($('import-error').textContent).toBe(refuse)
  expect(shown('import-choose')).toBe(true)
  refuse = null
  await open({}, 'client')
  expect(shown('import-elsewhere')).toBe(true)
  expect(shown('import-choose')).toBe(false)
  await open({}, 'host', (it) => (it.firstRun = true))
  expect(shown('import-heading')).toBe(false)
})

it('records only when asked to, and says how it goes', async () => {
  await open()
  expect($('recorder').hidden).toBe(false)
  expect($('recorder-details').hidden).toBe(true)
  $('recorder-enabled').click()
  await settle()
  expect(app.recorder.enabled).toBe(true)
  expect($('recorder-status').textContent).toBe('On. Nothing new yet.')
  Object.assign(app.recorder, { turns: 3, last: '19:42', notUnderstood: ['Gemini'] })
  await vi.advanceTimersByTimeAsync(11000)
  expect($('recorder-status').textContent).toContain('3 written down')
  expect($('recorder-warning').textContent).toContain('The files of Gemini cannot be read')
  app.recorder.error = 'The notes folder is not there.'
  await vi.advanceTimersByTimeAsync(11000)
  expect($('recorder-error').textContent).toBe('The notes folder is not there.')
  // Not without the AI memory it writes to.
  await open({ enabled: false })
  expect($('recorder').hidden).toBe(true)
})

it('saves the folders that are not recorded while they are typed', async () => {
  await open({}, 'host', (app) => (app.recorder.enabled = true))
  type('recorder-skip', 'Gaji\nKan')
  await settle()
  expect(app.recorder.skip).toEqual(['Gaji', 'Kan'])
  expect($('recorder-skip').value).toBe('Gaji\nKan')
  $('recorder-from').value = 'month'
  $('recorder-from').dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
  expect(app.recorder).toMatchObject({ enabled: true, from: 'month', skip: ['Gaji', 'Kan'] })
})

it('brings in the chats of an export, and says how far it is', async () => {
  await open()
  $('bring-chats').click()
  await vi.advanceTimersByTimeAsync(10)
  expect($('bring-status').textContent).toBe('Looking through the file…')
  expect($('bring-chats').disabled).toBe(true)
  app.recorder.bringing = [3, 12]
  await settle()
  expect($('bring-status').textContent).toBe('Bringing in: 3 of 12 chats.')
  Object.assign(app.recorder, { bringing: null, brought: '40 questions with their answers are in your notes now, from 12 chats.' })
  await settle()
  expect($('bring-status').textContent).toContain('from 12 chats')
  expect($('bring-chats').disabled).toBe(false)
  refuse = 'Turn on AI memory first.'
  $('bring-chats').click()
  await settle()
  expect($('bring-status').textContent).toBe('Turn on AI memory first.')
})
