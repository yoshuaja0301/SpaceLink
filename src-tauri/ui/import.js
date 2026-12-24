// Bringing in the notes of another app. The app looks and copies by itself
// (src-tauri/src/import.rs); this only asks how far it is, so that a window
// that was closed meanwhile shows the same when it is opened again.
'use strict'

/** How often the app is asked while it is at work. */
const ASK_EVERY = 500
/** How often a screen reader is told how far it is. */
const TELL_EVERY = 5000

let importing = { step: 'none' }
let asking = null
let toldAt = 0

const atWork = () => importing.step === 'looking' || importing.step === 'copying'

/** Changes a text only when it is another one: each change is read out. */
function put(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text
}

function renderImport() {
  show('import', !state.firstRun)
  show('import-elsewhere', state.role !== 'host')
  show('import-here', state.role === 'host')
  const { step } = importing
  const within = $('import').contains(document.activeElement)

  show('import-choose', !atWork() && step !== 'found')
  show('import-found', step === 'found')
  if (step === 'found') {
    put('import-title', importing.title)
    put('import-warning', importing.warning)
    put('import-remedy', importing.remedy)
    if ($('import-lines').textContent !== importing.lines.join('')) {
      $('import-lines').replaceChildren(
        ...importing.lines.map((text) => {
          const line = document.createElement('li')
          line.textContent = text
          return line
        }),
      )
    }
  }

  show('import-work', atWork())
  const bar = $('import-bar')
  if (step === 'copying' && importing.of > 0) {
    const far = `Copying: ${importing.copied.toLocaleString('en')} of ${importing.of.toLocaleString('en')}.`
    put('import-far', far)
    bar.max = importing.of
    bar.value = importing.copied
    if (Date.now() - toldAt >= TELL_EVERY) {
      toldAt = Date.now()
      put('import-told', far)
    }
  } else if (atWork()) {
    const far = 'Looking through the folder. Nothing is copied yet.'
    put('import-far', far)
    put('import-told', far)
    bar.removeAttribute('value')
  } else {
    toldAt = 0
    put('import-told', '')
  }

  say('import-done', step === 'done' && importing.said)
  show('import-report', step === 'done' && Boolean(importing.report))
  say('import-error', step === 'failed' && importing.why)

  // What had the focus may be gone: go on where the reader was.
  if (within && !$('import').contains(document.activeElement)) focusImport()
  else if (within && document.activeElement.closest('[hidden]')) focusImport()
}

function focusImport() {
  // What was found gets it as a whole and not its first button: a press on Stop that
  // comes too late must not begin the copying, and the warning is read first.
  const next = ['import-stop', 'import-title', 'import-report', 'import-choose'].find((id) => !$(id).closest('[hidden]'))
  if (next) $(next).focus()
}

function took(next) {
  const before = importing
  importing = next && next.step ? next : { step: 'none' }
  renderImport()
  clearTimeout(asking)
  asking = null
  if (atWork()) asking = setTimeout(askImport, ASK_EVERY)
  // The list of folders AI apps never see says something else of the new one now.
  else if (['found', 'copying'].includes(before.step) && importing.step !== before.step) refresh()
}

async function askImport() {
  try {
    took(await invoke('import_step'))
  } catch (error) {
    took({ step: 'failed', why: String(error) })
  }
}

async function doImport(command) {
  try {
    took(await invoke(command))
  } catch (error) {
    took({ step: 'failed', why: String(error) })
  }
}

function startImport() {
  $('import-choose').addEventListener('click', () => doImport('choose_import'))
  $('import-start').addEventListener('click', () => doImport('start_import'))
  $('import-cancel').addEventListener('click', () => doImport('stop_import'))
  $('import-stop').addEventListener('click', () => doImport('stop_import'))
  $('import-report').addEventListener('click', () =>
    invoke('open_import_report').catch((error) => say('import-error', String(error))),
  )
}
