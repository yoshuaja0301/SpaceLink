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
  if (command === 'set_assistant') {
    await waits
    const { token, hidden, ...rest } = args.assistant
    if (refuse) throw refuse
    const kept = token || (rest.address === app.assistant.address ? app.token : '')
    app.token = kept
    app.saves.push(hidden)
    app.assistant = { ...app.assistant, ...rest, hidden: hidden.map((h) => h.trim()).filter(Boolean), hasToken: Boolean(kept) }
    app.assistant.unmatched = app.assistant.hidden.filter((path) => path !== 'Private' && path !== 'Work')
  }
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

/** Goes to another field, which tells the one left of its change. */
async function leave(id, to) {
  $(to).focus()
  $(id).dispatchEvent(new Event('change', { bubbles: true }))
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
      command: 'claude mcp add', json: '{}', warning: null, ...assistant,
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
