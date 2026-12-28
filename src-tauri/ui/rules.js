// Who may do what, in the settings window: the AI apps on this PC, the people
// and AIs on other PCs with a key of their own, and how long old versions are
// kept. Before settings.js, which has the state and the queue of commands, and
// calls `renderRules` with each new state and `startRules` once.
//
// A rule that is half typed would keep nothing back, or let somebody into the
// wrong folder. So nothing typed here counts before a button is pressed, the
// form says so, and what was typed stays there until then.
'use strict'

const LEVELS = { write: 'Change notes, I can undo', propose: 'Ask me first', read: 'Only read', none: 'No access' }
/** Only an AI can ask first: what a person types is saved as they type it. */
const ASK_FIRST =
  'With "Ask me first", the AI reads your notes, but what it wants to change waits in SpaceLink, under Changes, until you accept it.'
/** The rules of every AI app that has none of its own. */
const ANY_APP = '*'
const SAME = 'same'

// The AI apps that changed a note lately or suggested to, and those chosen here to give a rule.
let seenApps = []
let addedApps = []
// The apps that had a rule for the memory folder before they were to ask first.
const hadMemory = new Set()
// The timer of the history's fields, and whether they hold what is not saved.
let limitsTimer = null
let limitsPending = false

// What the reader is called in SpaceLink, and the letters of other scripts that
// look like those. The same as in src/core/names.ts, which this page cannot
// fetch: its test holds the two together.
const READER = ['you', 'me', 'user', 'theuser', 'human']
const ALIKE = {
  a: 'aаαᴀ',
  e: 'eеᴇ',
  h: 'hнηʜ',
  m: 'mмμᴍ',
  n: 'nνոɴ',
  o: 'oоοօᴏ0',
  r: 'rгʀ',
  s: 'sѕꜱ',
  t: 'tтτᴛ',
  u: 'uυսᴜ',
  y: 'yуүγυʏ',
}
const LIKE_READER = new RegExp(`^(?:${READER.map((word) => [...word].map((letter) => `[${ALIKE[letter]}]`).join('')).join('|')})$`, 'u')

/** The name of an app or a person, and what they are where it reads like the reader. */
function called(name, ai) {
  const own = name.replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
  const seen = own.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()
  return LIKE_READER.test(seen) ? `${own.trim()} (${ai ? 'an AI' : 'another person'})` : own
}

/** A new element with these properties, and what is in it. */
function make(tag, properties, ...inside) {
  const element = Object.assign(document.createElement(tag), properties)
  element.append(...inside)
  return element
}

/** A `<select>` of the levels for an AI or a person, named for a screen reader. */
function levels(name, value, ai, others = {}) {
  const select = make('select', {})
  for (const [level, words] of Object.entries({ ...others, ...LEVELS })) {
    if (ai || level !== 'propose') select.append(new Option(words, level))
  }
  if (name) select.setAttribute('aria-label', name)
  select.value = value
  return select
}

/** What `may` says, in a line. */
function sentence(may) {
  const all = LEVELS[may.everywhere]
  if (may.folders.length === 0) return `Everything: ${all}`
  return [...may.folders.map((one) => `${one.folder}: ${LEVELS[one.access]}`), `Everything else: ${all}`].join(' · ')
}

/** The names on the way to a folder, much as the server compares them. */
const namesOf = (folder) => folder.split(/[\\/]/).map((name) => name.toLowerCase().replace(/[. ]+$/, '')).filter(Boolean)
const isMemory = (folder) => namesOf(folder).join('/') === namesOf(state.assistant.folder).join('/')

/** Whether a rule in `may` is about the memory folder, or one that it is in. */
function saysOfMemory(may) {
  const memory = namesOf(state.assistant.folder)
  return may.folders.some((one) => namesOf(one.folder).every((name, nth) => name === memory[nth]))
}

/** What to say of folders that are not there, or nothing. The memory folder is
 *  made with the first thing that is saved in it. */
function missingFolders(may, where) {
  const names = may.folders.filter((one) => one.missing && !isMemory(one.folder)).map((one) => `"${one.folder}"`)
  if (names.length === 0) return ''
  return `There is no ${names.join(', ')} in ${where} now, so that rule does nothing. Write the folder as the notes show it.`
}

/**
 * Shows `items` in the list `ul`, a row for each, under its id. A row stays the
 * same element for as long as its item is there: the focus, and a form that is
 * being filled in, are in it.
 */
function showRows(ul, items, makeRow) {
  const rows = new Map([...ul.children].map((row) => [row.dataset.id, row]))
  items.forEach((item, nth) => {
    let row = rows.get(item.id)
    rows.delete(item.id)
    if (!row) {
      row = makeRow(item.id)
      row.dataset.id = item.id
    }
    if (ul.children[nth] !== row) ul.insertBefore(row, ul.children[nth] || null)
    row.show(item)
  })
  for (const row of rows.values()) row.remove()
}

/**
 * Runs a command after those before it. `done` is given its answer, before the
 * next one runs; a refusal is said by `refuse`, and nothing is shown anew: what
 * was typed can be corrected.
 */
function attempt(command, args, done, refuse) {
  queue = queue.then(async () => {
    refuse('')
    const field = document.activeElement
    setBusy(true)
    let answer
    try {
      answer = await invoke(command, args)
    } catch (error) {
      setBusy(false)
      refuse(String(error))
      if (document.activeElement === document.body) field.focus()
      return
    }
    done(answer)
    // What is switched off while the command runs loses the focus.
    if (document.activeElement === document.body && field.isConnected) field.focus()
  })
}

/**
 * Asks before something that cannot be taken back, in the element `at`. The
 * focus goes to the answer that changes nothing.
 */
function askFirst(at, question, yes, no, then, otherwise) {
  const answer = (act) => () => {
    at.replaceChildren()
    act()
  }
  const keep = make('button', { type: 'button', textContent: no, onclick: answer(otherwise) })
  const go = make('button', { type: 'button', className: 'danger', textContent: yes, onclick: answer(then) })
  const text = make('p', { textContent: question })
  const box = make('div', { className: 'ask banner warning' }, text, make('div', { className: 'row' }, go, keep))
  box.setAttribute('role', 'group')
  box.setAttribute('aria-label', question)
  at.replaceChildren(box)
  keep.focus()
}

// --- The form -------------------------------------------------------------------

/**
 * The form for what somebody may do. `named`: the words beside the field for a
 * name, when there is one. `ai`: whether it is for an AI. `save` is called with what was chosen, and with a
 * function that says why it was refused.
 */
function rulesForm({ title, who, ai, may, named, button, save, cancel }) {
  const form = make('form', { className: 'rules', noValidate: true, autocomplete: 'off' })
  form.setAttribute('aria-label', title)
  const error = make('p', { className: 'banner error', hidden: true })
  error.setAttribute('role', 'alert')
  const name = named && make('input', { type: 'text', maxLength: 64, placeholder: named.placeholder, spellcheck: false })
  const everywhere = levels('', may.everywhere, ai)
  const everywhereText = make('span', {})
  const folders = make('div', { className: 'folders' })
  const foldersText = make('p', { textContent: 'In these folders' })

  const count = () => {
    everywhereText.textContent = folders.children.length > 0 ? 'Everything else' : 'Everything'
    foldersText.hidden = folders.children.length === 0
  }
  const addFolder = (folder, access) => {
    const field = make('input', { type: 'text', value: folder, placeholder: 'Folder, such as Private', spellcheck: false })
    field.setAttribute('aria-label', 'Folder')
    field.setAttribute('list', 'vault-folders')
    const level = levels('', access, ai)
    const away = make('button', { type: 'button', textContent: 'Remove' })
    const names = () => {
      const called = field.value.trim() || 'this folder'
      level.setAttribute('aria-label', `What ${who} may do in ${called}`)
      away.setAttribute('aria-label', `Remove the rule for ${called}`)
    }
    field.addEventListener('input', names)
    names()
    const row = make('div', { className: 'folder' }, field, level, away)
    away.addEventListener('click', () => {
      row.remove()
      count()
      more.focus()
    })
    folders.append(row)
    count()
    return field
  }
  const more = make('button', { type: 'button', textContent: 'Add a folder', onclick: () => addFolder('', 'none').focus() })
  const back = make('button', { type: 'button', textContent: 'Cancel', onclick: cancel })
  const go = make('button', { type: 'submit', className: 'primary', textContent: button })

  form.append(make('h3', { textContent: title }), error)
  if (name) form.append(make('label', { className: 'named' }, make('span', { textContent: named.label }), name))
  form.append(
    make('label', { className: 'named' }, everywhereText, everywhere),
    foldersText,
    folders,
    make('div', { className: 'row' }, more),
    ...(ai ? [make('p', { className: 'muted small', textContent: ASK_FIRST })] : []),
    make('p', { className: 'muted small', textContent: `Nothing of this counts before you press "${button}".` }),
    make('div', { className: 'row' }, go, back),
  )
  for (const one of may.folders) addFolder(one.folder, one.access)
  count()

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const rows = [...folders.children].map((row) => ({
      folder: row.querySelector('input').value,
      access: row.querySelector('select').value,
    }))
    const refuse = (why) => {
      error.textContent = why
      error.hidden = !why
    }
    save({ name: name ? name.value : '', may: { everywhere: everywhere.value, folders: rows } }, refuse)
  })
  form.start = () => (name || everywhere).focus()
  return form
}

// --- AI apps on this PC ----------------------------------------------------------

/** The app of `id` in the list of those that can be connected here. The last two
 *  of that list are ways to connect any app, not apps. */
function knownApps() {
  return state.assistant.apps.filter((app) => app.id !== 'other' && app.id !== 'commands')
}

function appsShown() {
  const own = new Map(state.rules.apps.map((app) => [app.id, app]))
  const known = knownApps()
  const listed = new Set([...own.keys(), ...seenApps.map((app) => app.id), ...addedApps])
  listed.delete(ANY_APP)
  const others = [...listed].filter((id) => !known.some((app) => app.id === id))
  const nameOf = (id) => known.find((app) => app.id === id)?.name || seenApps.find((app) => app.id === id)?.name || own.get(id)?.name || id
  const ids = [...known.map((app) => app.id).filter((id) => listed.has(id)), ...others]
  const any = own.get(ANY_APP)?.may || { everywhere: 'write', folders: [] }
  return [
    { id: ANY_APP, name: 'Any other AI app', may: any, own: true, any },
    ...ids.map((id) => ({ id, name: nameOf(id), may: own.get(id)?.may || any, own: own.has(id), any })),
  ]
}

function setApp(app, may, refuse, done) {
  attempt(
    'set_app_rules',
    { id: app.id, name: app.name, may },
    (next) => {
      render(next)
      if (done) done()
    },
    refuse,
  )
}

/**
 * The folders of `app` when `chosen` is to count for the rest. One that asks
 * first still writes in the memory folder, or it could take no task and remember
 * nothing until somebody looks. That rule comes and goes with the choice: left
 * behind, it would keep a folder open to an app that was given "No access".
 */
function foldersFor(app, chosen) {
  const { everywhere, folders } = app.may
  if (chosen === 'propose' && everywhere !== 'propose') {
    if (saysOfMemory(app.may)) {
      hadMemory.add(app.id)
      return folders
    }
    hadMemory.delete(app.id)
    return [...folders, { folder: state.assistant.folder, access: 'write' }]
  }
  if (chosen === 'propose' || everywhere !== 'propose' || hadMemory.has(app.id)) return folders
  return folders.filter((one) => one.access !== 'write' || !isMemory(one.folder))
}

function appRow(id) {
  let app
  const refuse = (why) => say('apps-error', why && `Not saved. ${why}`)
  const name = make('strong', {})
  const text = make('span', { className: 'muted' })
  const choice = levels('', 'write', true, id === ANY_APP ? {} : { [SAME]: 'Same as any other AI app' })
  const folders = make('button', { type: 'button', textContent: 'Folders…' })
  const missing = make('p', { className: 'banner warning', hidden: true })
  const line = make('div', { className: 'who-line' }, make('div', { className: 'who-name' }, name, text), make('div', { className: 'who-do' }, choice, folders))
  const row = make('li', {}, line, missing)

  // One that gets a choice of its own keeps the folders it had so far: those of
  // the first row do not count for it any more, and one of them may be hidden.
  choice.addEventListener('change', () => {
    const may = choice.value === SAME ? null : { everywhere: choice.value, folders: foldersFor(app, choice.value) }
    setApp(app, may, (why) => {
      refuse(why)
      if (why) row.show(app)
    })
  })
  folders.addEventListener('click', () => {
    const close = () => {
      form.remove()
      line.hidden = false
      folders.focus()
    }
    const form = rulesForm({
      title: id === ANY_APP ? 'What any other AI app may do' : `What ${called(app.name, true)} may do`,
      who: id === ANY_APP ? 'any other AI app' : called(app.name, true),
      ai: true,
      may: app.may,
      button: 'Save',
      save: ({ may }, refused) => setApp(app, may, refused, close),
      cancel: close,
    })
    line.hidden = true
    row.append(form)
    form.start()
  })
  row.show = (next) => {
    app = next
    name.textContent = called(app.name, true)
    choice.value = app.own ? app.may.everywhere : SAME
    const about = app.may.folders.map((one) => `${one.folder}: ${LEVELS[one.access]}`).join(' · ')
    text.textContent = app.own ? about : ''
    choice.setAttribute('aria-label', id === ANY_APP ? 'What any other AI app may do' : `What ${called(app.name, true)} may do`)
    folders.setAttribute('aria-label', `Folders: what ${id === ANY_APP ? 'any other AI app' : called(app.name, true)} may do in each`)
    const asksInMemory = app.may.everywhere === 'propose' && !saysOfMemory(app.may)
    const why = [
      app.own && missingFolders(app.may, 'your notes'),
      app.own && asksInMemory &&
        `It has to ask before it writes in the memory folder "${state.assistant.folder}" too, so it cannot remember anything or take a task by itself. Under "Folders…", let it change that folder.`,
    ].filter(Boolean).join(' ')
    missing.textContent = why
    missing.hidden = !why
  }
  return row
}

function showApps() {
  const shown = appsShown()
  showRows($('apps'), shown, appRow)
  const left = knownApps().filter((app) => !shown.some((one) => one.id === app.id))
  const picker = $('other-app')
  const chosen = picker.value
  picker.replaceChildren(...left.map((app) => new Option(called(app.name, true), app.id)))
  if (left.some((app) => app.id === chosen)) picker.value = chosen
  show('apps-add', left.length > 0)
  say('apps-ask', nothingToAsk(shown))
}

/** What to say when an app is to ask first, but may not even do that. */
function nothingToAsk(shown) {
  const { access, folder } = state.assistant
  const asks = ({ may, own }) => own && [may.everywhere, ...may.folders.map((one) => one.access)].includes('propose')
  if (access === 'full' || !shown.some(asks)) return ''
  const others = shown.find((one) => one.id === ANY_APP).may.everywhere
  return (
    `For now, "Ask me first" counts only in the folder "${folder}": as chosen above under "What AI apps may do", AI apps change nothing else. ` +
    'If they should suggest changes to your other notes, ' +
    (others === 'write'
      ? 'first choose "Ask me first" for "Any other AI app" too, so that no such app changes them without asking. Then choose "Read and change all notes" above.'
      : 'choose "Read and change all notes" above.')
  )
}

/** Gives an app a row, to choose in it. */
function addApp(id) {
  if (!state.rules || state.rules.problem || !knownApps().some((app) => app.id === id)) return null
  if (!addedApps.includes(id)) addedApps.push(id)
  showApps()
  return [...$('apps').children].find((row) => row.dataset.id === id)
}

/** Asked apart from the rest: a long history may take a moment. */
async function lookForApps() {
  if (!state || state.firstRun || !state.assistant.enabled || !state.rules) return
  const seen = await invoke('seen_apps').catch(() => [])
  if (!Array.isArray(seen) || !state.rules || state.rules.problem) return
  seenApps = seen
  showApps()
}

// --- People and AIs on other PCs ---------------------------------------------------

function keyRow(id) {
  let key
  const name = make('strong', {})
  const kind = make('span', { className: 'tag' })
  const text = make('span', { className: 'muted' })
  const change = make('button', { type: 'button', textContent: 'Change…' })
  const remove = make('button', { type: 'button', className: 'danger', textContent: 'Remove' })
  const missing = make('p', { className: 'banner warning', hidden: true })
  const elsewhere = make('p', { className: 'banner warning', hidden: true })
  const line = make(
    'div',
    { className: 'who-line' },
    make('div', { className: 'who-name' }, make('span', {}, name, ' ', kind), text),
    make('div', { className: 'who-do' }, change, remove),
  )
  const extra = make('div', {})
  const row = make('li', {}, line, missing, elsewhere, extra)

  change.addEventListener('click', () => {
    const close = () => {
      extra.replaceChildren()
      line.hidden = false
      change.focus()
    }
    const form = rulesForm({
      title: `What ${called(key.name, key.ai)} may do`,
      who: called(key.name, key.ai),
      ai: key.ai,
      may: key.may,
      button: 'Save',
      save: ({ may }, refused) =>
        attempt(
          'set_key_rules',
          { id, may },
          (next) => {
            render(next)
            close()
          },
          refused,
        ),
      cancel: close,
    })
    line.hidden = true
    extra.replaceChildren(form)
    form.start()
  })
  remove.addEventListener('click', () =>
    askFirst(
      extra,
      `${called(key.name, key.ai)} is cut off within seconds. This key cannot be brought back.`,
      'Remove the key',
      'Keep it',
      () =>
        attempt(
          'remove_key',
          { id },
          (next) => {
            render(next)
            $('add-ai').focus()
          },
          (why) => say('keys-error', why),
        ),
      () => remove.focus(),
    ),
  )
  row.show = (next) => {
    key = next
    name.textContent = called(key.name, key.ai)
    kind.textContent = key.ai ? 'AI' : 'Person'
    text.textContent = sentence(key.may)
    change.setAttribute('aria-label', `Change what ${called(key.name, key.ai)} may do`)
    remove.setAttribute('aria-label', `Remove the key of ${called(key.name, key.ai)}`)
    const lost = missingFolders(key.may, key.elsewhere ? 'that folder' : 'your notes')
    missing.textContent = lost
    missing.hidden = !lost
    elsewhere.textContent = key.elsewhere
      ? `This key still opens the folder it was made for, ${key.elsewhere}. For the notes folder of now, make a new key.`
      : ''
    elsewhere.hidden = !key.elsewhere
  }
  return row
}

/** Add an AI…, Add a person… */
function addKey(ai) {
  const opener = ai ? $('add-ai') : $('add-person')
  const close = () => {
    $('key-form').replaceChildren()
    show('keys-add', true)
    opener.focus()
  }
  const form = rulesForm({
    title: ai ? 'A key for an AI' : 'A key for a person',
    who: ai ? 'this AI' : 'this person',
    ai,
    named: ai
      ? { label: 'Name, to tell whose key it is', placeholder: 'Claude on the server' }
      : { label: 'Name', placeholder: 'Rina' },
    // An AI has to write in the memory, or it can take no task and remember nothing.
    may: ai
      ? { everywhere: 'propose', folders: [{ folder: state.assistant.folder, access: 'write' }] }
      : { everywhere: 'write', folders: [] },
    button: 'Make the key',
    save: ({ name, may }, refused) =>
      attempt(
        'add_key',
        { ai, name, may },
        ({ made, state: next }) => {
          render(next)
          close()
          showMade(made, may)
        },
        refused,
      ),
    cancel: close,
  })
  show('keys-add', false)
  $('key-form').replaceChildren(form)
  form.start()
}

/** The key, for the only time. It stays until the reader is done with it: no
 *  other can be made meanwhile. */
function showMade(made, may) {
  $('made-heading').textContent = `The key for ${called(made.name, made.ai)}`
  $('made-token').textContent = made.token
  $('made-how').textContent = made.ai
    ? 'On the PC of the AI, use it as the access token, with one of the addresses above. In SpaceLink there: choose "This PC uses another PC\'s notes", then enter both under "AI memory".' +
      // The switch there lets an AI change only the memory, until somebody turns it.
      (may.everywhere === 'propose' || may.everywhere === 'write'
        ? ' Under "What AI apps may do" there, choose "Read and change all notes": this key still holds it to what you chose here.'
        : '')
    : 'On the other PC, open SpaceLink, click the vault name in the bottom-left corner, choose "Connect to a server", and paste one of the addresses above and this key as the access token.'
  show('made', true)
  show('keys-add', false)
  $('copy-made').focus()
}

// --- Old versions --------------------------------------------------------------------

function wholeNumber(id, least, most) {
  const text = $(id).value.trim()
  const number = Number(text)
  return text !== '' && Number.isInteger(number) && number >= least && number <= most ? number : null
}

function changeLimits() {
  const days = wholeNumber('history-days', 1, 3650)
  const megabytes = wholeNumber('history-size', 10, 100000)
  $('history-ask').replaceChildren()
  limitsPending = true
  const problem = (days === null && 'Choose from 1 to 3650 days.') || (megabytes === null && 'Choose from 10 to 100000 MB.')
  say('history-error', problem)
  if (problem) return
  const now = state.history
  const done = () => {
    limitsPending = false
  }
  const save = () => {
    done()
    $('history-days').focus()
    act('set_history_limits', { days, megabytes }, 'history-error')
  }
  const lost = []
  if (days < now.days) lost.push(`Versions older than ${days} ${days === 1 ? 'day' : 'days'} are deleted, and cannot be brought back.`)
  if (megabytes < now.megabytes) {
    lost.push(`When old versions take more than ${megabytes} MB, the oldest are deleted, but none of the last 7 days.`)
  }
  if (lost.length > 0) {
    askFirst($('history-ask'), lost.join(' '), 'Keep less', 'Leave it as it was', save, () => {
      done()
      showLimits()
      $('history-days').focus()
    })
  } else if (days !== now.days || megabytes !== now.megabytes) {
    save()
  } else {
    done()
  }
}

function showLimits() {
  if (limitsPending) return
  for (const [id, value] of [['history-days', state.history.days], ['history-size', state.history.megabytes]]) {
    if ($(id) !== document.activeElement) $(id).value = String(value)
  }
}

// --- All of it -----------------------------------------------------------------------

function renderRules(role) {
  const { rules, assistant, share, firstRun } = state
  const host = !firstRun && role === 'host' && Boolean(rules)
  show('apps-elsewhere', role === 'client')
  show('app-rules', host)
  show('people', host && (share.enabled || rules.keys.length > 0 || Boolean(rules.problem)))
  show('history', host)
  if (!host) return

  const problem = rules.problem && `${rules.problem} Until it is mended, no key opens these notes, and no AI app can use them.`
  say('apps-problem', problem)
  say('keys-problem', problem)
  show('apps', !problem)
  const above = 'As chosen above under "What AI apps may do",'
  $('apps-limit').textContent =
    {
      memory: `${above} AI apps see and change only the folder "${assistant.folder}". What you choose here can only take away from that.`,
      read: `${above} AI apps change only the folder "${assistant.folder}". What you choose here can only take away from that.`,
    }[assistant.access] || 'The folders that AI apps never see, above, stay hidden whatever you choose here.'
  if (problem) show('apps-add', false)
  else showApps()

  show('keys-unshared', !share.enabled && rules.keys.length > 0)
  show('no-keys', !problem && rules.keys.length === 0)
  showRows($('keys'), rules.keys, keyRow)
  show('keys-add', !problem && $('made').hidden && $('key-form').children.length === 0)
  show('token-warning', share.enabled)
  $('vault-folders').replaceChildren(...rules.folders.map((folder) => make('option', { value: folder })))

  showLimits()
}

function startRules() {
  $('ask-first').textContent = ASK_FIRST
  $('add-app').addEventListener('click', () => addApp($('other-app').value)?.querySelector('select').focus())
  // Whoever copies how an app is connected can say at once how far it may go.
  $('copy-text').addEventListener('click', () => addApp($('assistant-app').value))
  $('add-ai').addEventListener('click', () => addKey(true))
  $('add-person').addEventListener('click', () => addKey(false))
  $('copy-made').addEventListener('click', () => copyText($('made-token').textContent, $('copy-made')))
  $('made-done').addEventListener('click', () => {
    $('made-token').textContent = ''
    show('made', false)
    show('keys-add', true)
    $('add-ai').focus()
  })
  for (const id of ['history-days', 'history-size']) {
    // The arrows of the field tell of each step, and each change starts the
    // server anew.
    $(id).addEventListener('change', () => {
      limitsPending = true
      clearTimeout(limitsTimer)
      limitsTimer = setTimeout(changeLimits, 600)
    })
  }
}
