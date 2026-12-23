// The settings window. Plain JavaScript, no build step: it asks the app for
// its state, shows it, and sends each change back through the app's own
// commands (src-tauri/src/app.rs). Only this window may call them
// (src-tauri/capabilities/settings.json).
'use strict'

const $ = (id) => document.getElementById(id)

/** Calls one of the app's commands. */
function invoke(command, args) {
  return window.__TAURI_INTERNALS__.invoke(command, args || {})
}

let state = null
let busy = false
// First run only: what the reader picked before pressing "Start SpaceLink".
let chosenVault = null
let chosenRole = 'host'
let confirmTimer = null

function show(id, visible) {
  $(id).hidden = !visible
}

function say(id, text) {
  $(id).textContent = text || ''
  show(id, Boolean(text))
}

function render(next) {
  state = next
  const first = state.firstRun
  const role = first ? chosenRole : state.role

  document.title = first ? 'Welcome to SpaceLink' : 'SpaceLink settings'
  $('heading').textContent = first ? 'Welcome to SpaceLink' : 'SpaceLink settings'
  $('intro').textContent = first
    ? 'Choose where your notes live and what this PC does. You can change both later.'
    : `Open these settings any time from the menu (${state.mac ? 'Cmd' : 'Ctrl'}+,) or the tray.`

  say('notice', state.notice)
  if (state.serverError) say('error', state.serverError)

  $('folder').textContent = first ? chosenVault || state.suggestedVault : state.vault || ''
  $('folder-help').textContent = first
    ? 'Your notes are plain Markdown files in this folder. SpaceLink makes it if it does not exist yet.'
    : 'Your notes are plain Markdown files in this folder.'

  for (const input of document.querySelectorAll('input[name="role"]')) input.checked = input.value === role
  show('client-help', role === 'client')

  const share = state.share
  show('share', !first && role === 'host')
  $('share-enabled').checked = share.enabled
  if (document.activeElement !== $('share-port')) $('share-port').value = String(share.port)
  const status = $('share-status')
  status.className = 'muted'
  if (share.active) {
    status.textContent = `On. Other PCs can connect to this one on port ${share.port}.`
    status.className = 'status-on'
  } else if (share.enabled && share.error) {
    status.textContent = share.error
    status.className = 'banner error'
  } else if (share.enabled) {
    status.textContent = 'Starting…'
  } else {
    status.textContent = 'Off. Only this PC can open these notes.'
  }
  show('share-details', share.active)
  const list = $('addresses')
  list.replaceChildren()
  for (const address of share.addresses) {
    const item = document.createElement('li')
    const code = document.createElement('code')
    code.className = 'path'
    code.textContent = address.url
    item.append(code)
    if (address.tailscale) {
      const tag = document.createElement('span')
      tag.className = 'tag'
      tag.textContent = 'Tailscale, works away from home'
      item.append(tag)
    }
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.textContent = 'Copy'
    copy.addEventListener('click', () => copyText(address.url, copy))
    item.append(copy)
    list.append(item)
  }
  show('no-addresses', share.active && share.addresses.length === 0)
  $('token').textContent = share.token || ''

  const assistant = state.assistant
  show('assistant', !first)
  $('assistant-enabled').checked = assistant.enabled
  show('assistant-remote', role === 'client')
  show('assistant-details', assistant.enabled)
  fill('assistant-address', assistant.address)
  fill('assistant-token', '')
  $('assistant-token').placeholder = assistant.hasToken ? 'Saved' : ''
  fill('assistant-access', assistant.access)
  fill('assistant-folder', assistant.folder)
  fill('assistant-hidden', assistant.hidden.join('\n'))
  say('assistant-warning', assistant.warning)
  $('assistant-command').textContent = assistant.command
  $('assistant-json').textContent = assistant.json

  show('startup', !first)
  $('start-at-login').checked = state.startAtLogin
  $('tray-help').textContent =
    role === 'host' && state.tray
      ? 'While sharing is on, closing the SpaceLink window keeps it running in the tray, so your other PCs stay connected. ' +
        `Quit from the tray menu, or with ${state.mac ? 'Cmd' : 'Ctrl'}+Q in the window. ` +
        'If your desktop shows no SpaceLink icon (some hide tray icons), open SpaceLink again to bring the window back.'
      : 'Closing the SpaceLink window quits SpaceLink.'

  show('finish', first)
  show('open-main', !first && !state.serverError)
  setBusy(false)
}

/** Shows a saved value, unless the reader is typing another one there. */
function fill(id, value) {
  if (document.activeElement !== $(id)) $(id).value = value
}

function setBusy(value) {
  busy = value
  for (const control of document.querySelectorAll('button, input, select, textarea')) control.disabled = value
}

/** Runs a command that returns the new state, showing any refusal. */
async function act(command, args) {
  if (busy) return
  say('error', '')
  // A field that is switched off while the command runs loses the focus.
  const field = document.activeElement
  setBusy(true)
  try {
    render(await invoke(command, args))
  } catch (error) {
    say('error', String(error))
    setBusy(false)
    await refresh()
  }
  if (document.activeElement === document.body) field.focus()
}

async function refresh() {
  try {
    render(await invoke('get_state'))
  } catch (error) {
    say('error', String(error))
  }
}

async function copyText(text, button) {
  let done = false
  try {
    await navigator.clipboard.writeText(text)
    done = true
  } catch {
    // Some web views refuse the clipboard API; the old way still works there.
    const field = document.createElement('textarea')
    field.value = text
    field.setAttribute('readonly', '')
    field.style.position = 'fixed'
    field.style.opacity = '0'
    document.body.append(field)
    field.select()
    done = document.execCommand('copy')
    field.remove()
  }
  const label = button.textContent
  button.textContent = done ? 'Copied' : 'Select and copy it yourself'
  setTimeout(() => (button.textContent = label), 1600)
}

function sharePort() {
  const port = Number($('share-port').value)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

function changeShare() {
  const port = sharePort()
  if (port === null) {
    say('error', 'Choose a port from 1 to 65535.')
    return
  }
  act('set_share', { enabled: $('share-enabled').checked, port })
}

$('choose-folder').addEventListener('click', async () => {
  if (busy) return
  say('error', '')
  let picked = null
  try {
    picked = await invoke('choose_folder')
  } catch (error) {
    say('error', String(error))
  }
  if (!picked) return
  if (state.firstRun) {
    chosenVault = picked
    render(state)
  } else {
    act('set_folder', { vault: picked })
  }
})

for (const input of document.querySelectorAll('input[name="role"]')) {
  input.addEventListener('change', () => {
    if (!input.checked) return
    if (state.firstRun) {
      chosenRole = input.value
      render(state)
    } else {
      act('set_role', { role: input.value })
    }
  })
}

$('share-enabled').addEventListener('change', changeShare)
$('share-port').addEventListener('change', () => {
  if (state.share.enabled) changeShare()
  else if (sharePort() !== null) act('set_share', { enabled: false, port: sharePort() })
})

$('copy-token').addEventListener('click', () => copyText($('token').textContent, $('copy-token')))

$('new-token').addEventListener('click', () => {
  const button = $('new-token')
  if (!confirmTimer) {
    button.textContent = 'Sign out every other PC and make a new token'
    confirmTimer = setTimeout(() => {
      confirmTimer = null
      button.textContent = 'Make a new token'
    }, 6000)
    return
  }
  clearTimeout(confirmTimer)
  confirmTimer = null
  button.textContent = 'Make a new token'
  act('new_token')
})

function changeAssistant() {
  act('set_assistant', {
    assistant: {
      enabled: $('assistant-enabled').checked,
      access: $('assistant-access').value,
      folder: $('assistant-folder').value,
      hidden: $('assistant-hidden').value.split('\n'),
      address: $('assistant-address').value,
      // Blank keeps the saved one.
      token: $('assistant-token').value,
    },
  })
}

for (const id of ['enabled', 'access', 'folder', 'hidden', 'address', 'token']) {
  // Once the focus is in the next field, so that it comes back there.
  $(`assistant-${id}`).addEventListener('change', () => setTimeout(changeAssistant))
}

$('copy-command').addEventListener('click', () => copyText($('assistant-command').textContent, $('copy-command')))
$('copy-json').addEventListener('click', () => copyText($('assistant-json').textContent, $('copy-json')))

$('start-at-login').addEventListener('change', () => act('set_start_at_login', { enabled: $('start-at-login').checked }))

$('finish').addEventListener('click', () =>
  act('finish_setup', { vault: chosenVault || state.suggestedVault, role: chosenRole }),
)

$('open-main').addEventListener('click', () => invoke('open_main').catch((error) => say('error', String(error))))

// Addresses change when the PC joins another network: read them again
// whenever the window comes back to the front.
window.addEventListener('focus', () => {
  if (!busy) refresh()
})

refresh()
