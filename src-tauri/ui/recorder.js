// Recording what AI apps do. The app looks through their files by itself
// (src-tauri/src/recorder.rs); this changes its settings and says how it goes.
'use strict'

/** How often the app is asked while chats are brought in, and otherwise. */
const WHILE_BRINGING = 1000
const NOW_AND_THEN = 10000

let askingRecorder = null
let typingSkipped = null

/** The settings as they are saved, with `changes`. */
function recorderWith(changes) {
  const { enabled, from, skip } = state.recorder
  return { recorder: { enabled, from, skip, ...changes } }
}

const skipped = () => $('recorder-skip').value.split('\n')

function renderRecorder() {
  const { recorder, assistant, firstRun } = state
  // It writes into the AI memory, which is off until the reader turns it on.
  show('recorder', !firstRun && assistant.enabled)
  $('recorder-enabled').checked = recorder.enabled
  show('recorder-details', recorder.enabled)
  $('recorder-from').value = recorder.from
  fill('recorder-skip', recorder.skip.join('\n'))
  renderRecorderStatus()
  clearTimeout(askingRecorder)
  askingRecorder = null
  if (!firstRun && assistant.enabled && (recorder.enabled || recorder.bringing)) {
    askingRecorder = setTimeout(askRecorder, recorder.bringing ? WHILE_BRINGING : NOW_AND_THEN)
  }
}

function renderRecorderStatus() {
  const { enabled, turns, last, error, notUnderstood, bringing, brought } = state.recorder
  say('recorder-error', enabled && error)
  say(
    'recorder-warning',
    enabled && notUnderstood.length > 0 &&
      `The files of ${notUnderstood.join(' and ')} cannot be read: a newer version may keep them in another way. Look for an update of SpaceLink.`,
  )
  put('recorder-status', last ? `On. ${turns} written down since SpaceLink was started, the last at ${last}.` : 'On. Nothing new yet.')
  const [done, of] = bringing || []
  put('bring-status', bringing ? (of ? `Bringing in: ${done} of ${of} chats.` : 'Looking through the file…') : brought || '')
  $('bring-chats').disabled = busy || Boolean(bringing)
}

async function askRecorder() {
  try {
    Object.assign(state.recorder, await invoke('recorder_state'))
  } catch {
    // The next time it is asked anew.
  }
  renderRecorder()
}

function startRecorder() {
  $('recorder-enabled').addEventListener('change', () =>
    act('set_recorder', recorderWith({ enabled: $('recorder-enabled').checked, skip: skipped() }), 'recorder-error'),
  )
  $('recorder-from').addEventListener('change', () =>
    act('set_recorder', recorderWith({ from: $('recorder-from').value }), 'recorder-error'),
  )
  // Saved while it is typed, as the folders AI apps never see: closing the window is no
  // `change`, and a folder would look left out and be recorded.
  $('recorder-skip').addEventListener('input', () => {
    clearTimeout(typingSkipped)
    typingSkipped = setTimeout(() => {
      queue = queue.then(async () => {
        try {
          state = await invoke('set_recorder', recorderWith({ skip: skipped() }))
        } catch {
          // The same is sent again, and told, when the field is left.
        }
      })
    }, 250)
  })
  $('recorder-skip').addEventListener('change', () => act('set_recorder', recorderWith({ skip: skipped() }), 'recorder-error'))
  $('bring-chats').addEventListener('click', async () => {
    try {
      Object.assign(state.recorder, await invoke('bring_chats'))
    } catch (error) {
      state.recorder.brought = String(error)
    }
    renderRecorder()
  })
}
