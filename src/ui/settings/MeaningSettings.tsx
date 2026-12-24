/** SpaceLink — search by meaning: what it does, how far it is, and turning it on and off. */
import type { JSX } from 'react'
import { useEffect, useId, useRef, useState } from 'react'

import { useAppStore } from '../../state/store'
import type { MeaningState, VaultMeaning } from '../../types'
import { askState, takeWanted, turnMeaning, useMeaningState } from '../useMeaning'

/** How often the server is asked how far it is, while there is something to wait for, in ms. */
const WATCH_MS = 1000

const count = (number: number): string => number.toLocaleString('en')
const megabytes = (bytes: number): number => Math.round(bytes / 1e6)

function sentence(state: MeaningState): string {
  const { indexed, total } = state
  // Left out for whoever may not read every note, and nothing yet while the model is being opened.
  const counted = indexed !== undefined && total !== undefined && total > 0
  switch (state.state) {
    case 'off':
      return `Finds notes by what they say, also when you use other words or another language (Indonesian and English work best). Your server fetches a language model once: ${megabytes(state.bytes)} MB from ${state.from}. After that it works without internet. Your notes and searches never leave your server.`
    case 'downloading':
      return `Fetching the language model: ${Math.floor((state.received ?? 0) / 1e6)} of ${megabytes(state.bytes)} MB.`
    case 'building':
      return counted ? `Reading your notes: ${count(indexed)} of ${count(total)}.` : 'Reading your notes.'
    case 'ready':
      if (!counted) return 'On. Your notes can be found by meaning.'
      if (indexed < total) return `On. ${count(indexed)} of ${count(total)} notes can be found by meaning.`
      return `On. ${count(total)} ${total === 1 ? 'note' : 'notes'} can be found by meaning.`
    case 'failed':
      return state.error ?? 'Search by meaning is not working.'
  }
}

/** What a screen reader is told when it changes: not every megabyte. */
const SPOKEN: Record<MeaningState['state'], string> = {
  off: 'Search by meaning is off.',
  downloading: 'Fetching the language model.',
  building: 'Reading your notes.',
  ready: 'Search by meaning is on.',
  failed: 'Search by meaning is not working.',
}

const BUTTON: Record<MeaningState['state'], string> = {
  off: 'Turn on',
  downloading: 'Stop',
  building: 'Turn off',
  ready: 'Turn off',
  failed: 'Try again',
}

function Shown({ meaning, state }: { meaning: VaultMeaning; state: MeaningState }): JSX.Element {
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const text = useId()

  const waiting = state.state === 'downloading' || state.state === 'building'
  useEffect(() => {
    if (!waiting) return undefined
    const timer = setInterval(() => void askState(meaning), WATCH_MS)
    return () => clearInterval(timer)
  }, [meaning, waiting])

  // Opened from the search: straight to it. After the settings themselves have taken the focus.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!takeWanted()) return
      button.current?.scrollIntoView?.({ block: 'center' })
      button.current?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [])

  const turn = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setProblem(null)
    try {
      const on = state.state === 'off' || state.state === 'failed'
      const sure =
        on ||
        state.state === 'downloading' ||
        (await useAppStore.getState().askConfirm('Turn off search by meaning?', {
          message: `The model (${megabytes(state.bytes)} MB) is deleted from the server. Your notes are not touched.`,
          confirmLabel: 'Turn off',
          danger: true,
        }))
      if (sure) await turnMeaning(meaning, on)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
      // It may have been done all the same, or by somebody else.
      void askState(meaning)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-row meaning-settings">
      <div className="settings-row-label">
        <div className="settings-row-description" id={text}>
          {sentence(state)}
          {state.state === 'off' && !state.mayChange && ' The owner of this server can turn it on.'}
        </div>
        {state.state === 'downloading' && <progress aria-label="Fetching the language model" max={state.bytes || 1} value={state.received ?? 0} />}
        {problem !== null && (
          <p className="meaning-problem" role="alert">
            {problem}
          </p>
        )}
        <span className="finding-spoken" role="status">
          {SPOKEN[state.state]}
        </span>
      </div>
      {state.mayChange && (
        <div className="settings-row-control">
          {/* One button for all of it, so that it keeps the focus while what it does changes. */}
          <button
            ref={button}
            type="button"
            className={state.state === 'off' || state.state === 'failed' ? 'btn btn-primary' : 'btn'}
            aria-describedby={text}
            aria-disabled={busy || undefined}
            onClick={() => void turn()}
          >
            {BUTTON[state.state]}
          </button>
        </div>
      )}
    </div>
  )
}

export function MeaningSettings(): JSX.Element | null {
  const meaning = useAppStore((state) => state.adapter?.meaning)
  const state = useMeaningState(meaning)
  const [silent, setSilent] = useState(false)

  useEffect(() => {
    if (!meaning) return undefined
    let over = false
    void askState(meaning).then((answered) => {
      if (!over) setSilent(!answered)
    })
    return () => {
      over = true
    }
  }, [meaning])

  if (!meaning) return null
  if (state) return <Shown meaning={meaning} state={state} />
  return (
    <p className="settings-row-description" role="status">
      {state === null
        ? 'This server does not know search by meaning.'
        : silent
          ? 'Your server did not answer. Open the settings again to ask once more.'
          : 'Asking your server…'}
    </p>
  )
}
