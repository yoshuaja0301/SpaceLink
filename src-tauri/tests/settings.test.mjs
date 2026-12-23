/**
 * The settings window's page with the app's commands played by the test: what
 * the reader types about the AI memory is saved, and kept when it is not.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { beforeEach, expect, it, vi } from 'vitest'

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
  const { saves, token, ...state } = app
  return structuredClone(state)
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

async function open(assistant = {}, role = 'host') {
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
    saves: [],
    token: assistant.hasToken ? 'saved token' : '',
  }
  document.documentElement.innerHTML = read('../ui/index.html').replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '')
  new Function('window', read('../ui/settings.js'))(fresh())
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
