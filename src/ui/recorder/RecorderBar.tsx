/**
 * SpaceLink — the bar at the bottom of the window: the recording that runs, and
 * what became of the last ones. Mounted from the first recording on, and at the
 * start of the app where something was recorded before.
 */
import type { JSX, MouseEvent as ReactMouseEvent } from 'react'
import { useEffect, useRef, useState } from 'react'

import '../../styles/recorder.css'
import { fileName, useAppStore } from '../../state/store'
import { editorOf } from '../editor/activeEditor'
import { Icon } from '../Icon'
import { clock, endsSoon, spoken } from './kinds'
import {
  closeKept,
  copyLink,
  end,
  isAnothers,
  isElsewhere,
  pause,
  progress,
  resume,
  throwAwayLive,
  useRecorder,
  watch,
  type Live,
} from './record'
import { WaitingRow } from './WaitingRow'

/** Whoever pressed it with a key goes on writing: the button is gone. By touch that would bring up the keyboard. */
function backToWork(event: ReactMouseEvent): void {
  if (event.detail === 0) editorOf(useAppStore.getState().activePaneId)?.focus()
}

function Running({ live }: { live: Live }): JSX.Element {
  const [now, setNow] = useState(progress)
  /** How long it was when a screen reader came to the button: a name that changes would be read out all the time. */
  const [asked, setAsked] = useState<number | null>(null)
  const elsewhere = useAppStore((state) => isElsewhere(live.names, state.adapter))
  useEffect(() => {
    const read = (): void => setNow(progress())
    read()
    const timer = setInterval(read, 250)
    return () => clearInterval(timer)
  }, [live.paused])

  const soon = now && endsSoon(now)
  const warned = soon !== null
  useEffect(() => {
    if (warned) useRecorder.setState({ said: soon ?? '' })
    // Once, and not again for every minute less.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warned])

  const notes = [
    elsewhere && 'It goes into the vault it began in, when you open that again.',
    live.silent && !live.paused && 'The microphone gives no sound now.',
    !live.safe && 'This browser cannot keep it while it runs. Stop it before you close or reload this window.',
    soon,
  ].filter((note) => note)

  return (
    <div className="recorder-row">
      <span className={live.paused ? 'recorder-dot is-paused' : 'recorder-dot'} aria-hidden="true" />
      <strong className="recorder-state">{live.paused ? 'Paused' : 'Recording'}</strong>
      <span className="recorder-clock" aria-hidden="true">
        {clock(now?.total ?? 0)}
      </span>
      {notes.length > 0 && <span className="recorder-note">{notes.join(' ')}</span>}
      <span className="recorder-actions">
        <button type="button" className="btn" onClick={live.paused ? resume : pause}>
          {live.paused ? 'Continue' : 'Pause'}
        </button>
        <button
          type="button"
          className="btn btn-primary recorder-stop"
          aria-label={asked === null ? undefined : `Stop and keep, ${spoken(asked)}`}
          onFocus={() => setAsked(progress()?.total ?? null)}
          onClick={(event) => {
            void end()
            backToWork(event)
          }}
        >
          Stop and keep
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => void throwAwayLive()}>
          Throw away…
        </button>
      </span>
    </div>
  )
}

export function RecorderBar(): JSX.Element {
  const { live, saving, waiting, kept, said } = useRecorder()
  /** Those the person wants to deal with another time; the settings have them too. */
  const [put, setPut] = useState<ReadonlySet<string>>(new Set())
  const bar = useRef<HTMLElement>(null)
  useEffect(watch, [])

  const anothers = useAppStore((state) => isAnothers(state.adapter))
  const shown = waiting.filter(({ id }) => !put.has(id))
  // What waits is that of the one who is here; the rest is of the one who recorded last.
  const isRunning = live !== null && !anothers
  const isSaving = saving > 0 && !anothers
  const isThere = isRunning || isSaving || shown.length > 0 || kept !== null
  // What floats over the page stays above the bar, however many lines it has.
  useEffect(() => {
    const element = bar.current
    if (!isThere || !element) return undefined
    const root = document.documentElement
    const measure = (): void => root.style.setProperty('--recorder-height', `${element.offsetHeight}px`)
    measure()
    const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    watcher?.observe(element)
    return () => {
      watcher?.disconnect()
      root.style.removeProperty('--recorder-height')
    }
  }, [isThere])

  return (
    <>
      <div className="recorder-spoken" role="status">
        {anothers ? '' : said}
      </div>
      {isThere && (
        <section className="recorder" aria-label="Sound recording" ref={bar}>
          {isRunning && <Running live={live} />}
          {isSaving && (
            <div className="recorder-row">
              <span className="recorder-text">Saving the recording…</span>
            </div>
          )}
          {shown.map((one) => (
            <WaitingRow key={one.id} waiting={one} onLater={() => setPut((before) => new Set(before).add(one.id))} />
          ))}
          {kept && (
            <div className="recorder-row">
              <span className="recorder-text">
                Kept the recording as “{fileName(kept.path)}”. {kept.why}
              </span>
              <span className="recorder-actions">
                <button type="button" className="btn" onClick={() => void copyLink(kept.path)}>
                  Copy link
                </button>
                <button type="button" className="btn btn-ghost recorder-close" aria-label="Close" onClick={closeKept}>
                  <Icon name="close" size={14} />
                </button>
              </span>
            </div>
          )}
        </section>
      )}
    </>
  )
}

export default RecorderBar
