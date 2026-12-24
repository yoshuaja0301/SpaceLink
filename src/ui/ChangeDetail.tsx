/**
 * SpaceLink — one change: which file, who, when, what is different, and the
 * buttons that take it back. What has to be asked before that is asked here,
 * beside the difference it is about.
 */
import type { JSX } from 'react'
import { useEffect, useRef, useState } from 'react'

import { textIn } from '../core/history/merge'
import type { Merge } from '../core/history/merge'
import { countLines, diffLines } from '../core/history/diff'
import { whyNot as whyMayNot } from '../core/vault/access'
import { isMarkdown } from '../core/vault/paths'
import { dirname, reasonOf, useAppStore } from '../state/store'
import type { ChangeEntry, VaultHistory } from '../types'
import { LineCounts, Who } from './ChangeRow'
import { DiffView } from './DiffView'
import { Icon } from './Icon'
import { whyNot } from './changeList'
import { endOf } from '../core/history/changes'
import { lostBefore, madeIt, mayBeText, nameOf, stretchOf, whatOf } from './changeWords'
import { putVersionBack, restoredName, sayPutBack, sayUndone, sinceThen, undoChange } from './undo'
import type { Answer, Outcome } from './undo'

/** A bigger text is not compared on the screen: nobody reads a difference of that size. */
const MOST_SHOWN = 4 * 1024 * 1024

const store = () => useAppStore.getState()
const kindOf = (path: string): string => (isMarkdown(path) ? 'note' : 'file')

/* ---- the text ----------------------------------------------------------- */

type Texts = { before: string | null; after: string } | { message: string }

async function textsOf(history: VaultHistory, entry: ChangeEntry): Promise<Texts> {
  if ((entry.size ?? 0) > MOST_SHOWN) return { message: 'This file is too big to show here what was changed in it.' }
  if (!mayBeText(entry.path)) return { message: 'This is not a text, so what was changed in it cannot be shown line by line.' }
  if (entry.action !== 'remove' && entry.noAfter !== undefined) return { message: 'The text after this change was not kept.' }
  const lost = lostBefore(entry) !== undefined
  if (lost && entry.action === 'remove') return { message: lostBefore(entry)! }
  const side = async (which: 'before' | 'after', none: boolean): Promise<string | null> =>
    none ? '' : textIn(new Uint8Array(await (await history.text(entry.id, which)).arrayBuffer()))
  const [before, after] = await Promise.all([
    side('before', lost || entry.action === 'create'),
    side('after', entry.action === 'remove'),
  ])
  if (before === null || after === null) return { message: 'This is not a text, so what was changed in it cannot be shown line by line.' }
  return { before: lost ? null : before, after }
}

/** Null while they are fetched. */
function useTexts(history: VaultHistory, entry: ChangeEntry): Texts | null {
  const [texts, setTexts] = useState<{ of: string; is: Texts } | null>(null)
  const key = `${entry.id} ${entry.after ?? ''}`
  useEffect(() => {
    let over = false
    const { adapter } = store()
    void textsOf(history, entry)
      .catch((error: unknown) => ({ message: reasonOf(error, adapter!, 'see') }))
      .then((is) => void (over || setTexts({ of: key, is })))
    return () => {
      over = true
    }
    // The key says all of the entry that counts here.
  }, [history, key])
  // The text of a person who writes on is replaced when the new one is there, without an empty moment.
  return texts && texts.of.split(' ')[0] === entry.id ? texts.is : null
}

/* ---- the questions ------------------------------------------------------ */

function Places({ merge, onAnswer, onCancel }: { merge: Merge; onAnswer(theirs: Set<number>): void; onCancel(): void }): JSX.Element {
  const places = merge.pieces.flatMap((piece) => ('conflict' in piece ? [piece.conflict] : []))
  const [theirs, setTheirs] = useState<ReadonlySet<number>>(new Set())
  const choose = (place: number, old: boolean): void =>
    setTheirs((now) => {
      const next = new Set(now)
      if (old) next.add(place)
      else next.delete(place)
      return next
    })
  const choice = (place: number, old: boolean, label: string, text: string): JSX.Element => (
    <label className={`change-choice${theirs.has(place) === old ? ' is-chosen' : ''}`}>
      <span className="change-choice-label">
        {/* Named without the text, which may be a page of it. */}
        <input type="radio" name={`place-${place}`} aria-label={label} checked={theirs.has(place) === old} onChange={() => choose(place, old)} />
        {label}
      </span>
      {text.trim() === '' ? <span className="changes-note">Nothing here</span> : <pre>{text.replace(/\r?\n$/, '')}</pre>}
    </label>
  )
  return (
    <section className="change-question" aria-label="What each place is to say">
      <p>
        {places.length === 1 ? 'The same lines were changed again after this.' : `The same lines were changed again after this, in ${places.length} places.`}{' '}
        Nothing is written before you choose.
      </p>
      {places.map((place, index) => (
        <fieldset key={index}>
          <legend>{places.length === 1 ? 'What it is to say' : `Place ${index + 1} of ${places.length}`}</legend>
          {choice(index, false, 'Keep what is there now', place.ours)}
          {choice(index, true, 'Put the old text back', place.theirs)}
        </fieldset>
      ))}
      <div className="change-buttons">
        <button type="button" className="btn btn-primary" onClick={() => onAnswer(new Set(theirs))}>
          Undo with these choices
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  )
}

/** What the undo came to, when the reader has to say something first. */
function Question({ entry, asked, onAnswer, onCancel }: { entry: ChangeEntry; asked: Outcome; onAnswer(answer: Answer): void; onCancel(): void }): JSX.Element | null {
  const buttons = (yes: string | null, answer: Answer | null, no: string, danger = false): JSX.Element => (
    <div className="change-buttons">
      {yes !== null && answer !== null && (
        <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => onAnswer(answer)}>
          {yes}
        </button>
      )}
      <button type="button" className="btn" onClick={onCancel}>
        {no}
      </button>
    </div>
  )
  switch (asked.is) {
    case 'places':
      return <Places merge={asked.merge} onAnswer={(theirs) => onAnswer({ to: 'places', merge: asked.merge, theirs })} onCancel={onCancel} />
    case 'later':
      return (
        <section className="change-question" aria-label="Before this is undone">
          <p>
            {entry.action === 'create'
              ? `"${nameOf(asked.path)}" was changed after ${madeIt(entry.actor)}.`
              : `"${nameOf(asked.path)}" was changed again after this.`}
          </p>
          {entry.action === 'create'
            ? buttons('Delete it', { to: 'later', hash: asked.hash }, 'Keep it', true)
            : buttons('Put the old one back', { to: 'later', hash: asked.hash }, 'Keep it')}
        </section>
      )
    case 'taken':
      return (
        <section className="change-question" aria-label="Before this is undone">
          <p>
            There is another {kindOf(asked.path)} called "{nameOf(asked.path)}" now.
          </p>
          {buttons(`Bring it back as "${nameOf(restoredName(asked.path))}"`, { to: 'taken' }, 'Cancel')}
        </section>
      )
    case 'name':
      return (
        <section className="change-question" aria-label="Why this is not undone">
          <p>
            There is another {kindOf(asked.path)} called "{nameOf(asked.path)}" now. Rename or move it first.
          </p>
          {buttons(null, null, 'OK')}
        </section>
      )
    case 'stuck':
      return (
        <section className="change-question" aria-label="Why this is not undone">
          <p>{asked.message}</p>
          {buttons(null, null, 'OK')}
        </section>
      )
    default:
      return null
  }
}

/* ---- the change --------------------------------------------------------- */

export interface ChangeDetailProps {
  history: VaultHistory
  entry: ChangeEntry
  /** Take it back at once, as the button would. */
  undoNow?: boolean
  onBack(): void
}

/** Mounted anew for each change (`key`). */
export function ChangeDetail({ history, entry, undoNow, onBack }: ChangeDetailProps): JSX.Element {
  const texts = useTexts(history, entry)
  const [asked, setAsked] = useState<Outcome | null>(null)
  const [busy, setBusy] = useState(false)
  /** What the file is called today, null when it is deleted; the name in the entry until that is known. */
  const [today, setToday] = useState<string | null>(entry.path)
  const heading = useRef<HTMLHeadingElement | null>(null)
  const question = useRef<HTMLDivElement | null>(null)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  // The keyboard goes along with what was opened.
  useEffect(() => heading.current?.focus({ preventScroll: true }), [])
  useEffect(() => {
    void sinceThen(history, entry).then(
      ({ path, deleted }) => void (live.current && setToday(deleted ? null : path)),
      () => {},
    )
  }, [history, entry])

  const undo = async (answer?: Answer): Promise<void> => {
    setBusy(true)
    const outcome = await undoChange(history, entry, answer)
    if (outcome.is === 'undone' || outcome.is === 'nothing') sayUndone(entry, outcome)
    if (!live.current) return
    setBusy(false)
    setAsked(outcome.is === 'undone' || outcome.is === 'nothing' ? null : outcome)
  }
  const putBack = async (): Promise<void> => {
    setBusy(true)
    const outcome = await putVersionBack(history, entry)
    if (outcome.is !== 'stuck') sayPutBack(entry, outcome)
    if (!live.current) return
    setBusy(false)
    setAsked(outcome.is === 'stuck' ? outcome : null)
  }

  const started = useRef(false)
  useEffect(() => {
    if (!undoNow || started.current) return
    started.current = true
    void undo()
    // Once, for the change it was opened with.
  }, [undoNow])
  // What is asked may be below a long difference: it is brought into view and read out.
  useEffect(() => {
    if (asked) question.current?.focus()
  }, [asked])

  // Drawn again when the reader may change other notes than before.
  useAppStore((state) => state.accessEpoch)
  const why = whyNot(entry)
  const refusal = whyMayNot(store().adapter, today ?? entry.path)
  const folder = dirname(entry.path)
  const { actor } = entry
  const versionLost = entry.after === undefined || entry.noAfter !== undefined
  const counts = texts && 'after' in texts && texts.before !== null && entry.action !== 'rename' ? countLines(diffLines(texts.before, texts.after)) : null

  return (
    <article className="change-detail">
      <button type="button" className="btn change-back" onClick={onBack}>
        <Icon name="arrow-left" size={14} /> Back
      </button>
      <header>
        <h2 ref={heading} tabIndex={-1}>
          {nameOf(entry.path)}
        </h2>
        {folder !== '' && <p className="change-path">{folder}</p>}
        <p className="change-about">
          <Who actor={actor} />
          {actor.device && <span> on {actor.device}</span>} <span>· {stretchOf(entry.time, endOf(entry))}</span>
        </p>
        <p className="change-about">
          {whatOf(entry)}
          {counts && (
            <>
              {' · '}
              <LineCounts counts={counts} />
            </>
          )}
        </p>
        {entry.late && <p className="changes-note">Found when SpaceLink started. It may have been made earlier.</p>}
      </header>

      <div className="change-buttons">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || why !== undefined}
          title={why}
          aria-describedby={why === undefined ? undefined : 'change-why'}
          onClick={() => void undo()}
        >
          Undo this change
        </button>
        {(entry.action === 'edit' || entry.action === 'create') && (
          <button
            type="button"
            className="btn"
            disabled={busy || versionLost || refusal !== null}
            title={versionLost ? 'That version is no longer kept.' : (refusal ?? `Make the ${kindOf(entry.path)} again what it was after this change`)}
            onClick={() => void putBack()}
          >
            Put this version back
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={today === null}
          title={today === null ? `This ${kindOf(entry.path)} is deleted.` : undefined}
          onClick={() => today !== null && store().openFile(today)}
        >
          Open {kindOf(entry.path)}
        </button>
      </div>
      {/* The title of a button is not seen on a phone. */}
      {why !== undefined && (
        <p className="changes-note" id="change-why">
          {why}
        </p>
      )}

      {asked && (
        <div ref={question} tabIndex={-1} role="alert" className="change-asked">
          <Question entry={entry} asked={asked} onAnswer={(answer) => void undo(answer)} onCancel={() => setAsked(null)} />
        </div>
      )}

      {entry.action === 'rename' ? (
        <div className="diff" role="group" aria-label="What was changed">
          <div className="diff-line is-removed">
            <span className="diff-sign" aria-hidden="true">−</span>
            <span className="diff-text"><span className="changes-spoken">Old name: </span>{entry.from}</span>
          </div>
          <div className="diff-line is-added">
            <span className="diff-sign" aria-hidden="true">+</span>
            <span className="diff-text"><span className="changes-spoken">New name: </span>{entry.path}</span>
          </div>
        </div>
      ) : texts === null ? (
        <p className="changes-note" role="status">
          Loading what was changed…
        </p>
      ) : 'message' in texts ? (
        <p className="changes-note">{texts.message}</p>
      ) : (
        <>
          {texts.before === null && <p className="changes-note">This is the text after it:</p>}
          <DiffView before={texts.before} after={texts.after} />
        </>
      )}
    </article>
  )
}
