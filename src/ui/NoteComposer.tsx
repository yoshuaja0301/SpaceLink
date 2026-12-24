/**
 * SpaceLink — joining a note to another, and taking a part of one out into
 * another: which note it goes to, what the reader has to know before it is
 * done, and what happened when it could not be.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'

import { bodyStart } from '../core/compose'
import type { Where } from '../core/compose'
import { isDenied } from '../core/vault/access'
import { basename, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import type { ComposeRequest } from './ask'
import { Chooser } from './Chooser'
import { extractText, mergeNotes, pathOfTarget, planMerge } from './composeNotes'
import type { MergePlan, Outcome, Progress, Target } from './composeNotes'
import { editorOf } from './editor/activeEditor'
import { Modal } from './Modal'
import type { OverlayProps } from './Overlays'
import { sizeOf, undoSentence } from './useHistory'

interface Choice {
  target: Target
  where: Where
}

/** What is selected in the editor: the text, and where it starts. Or why there is nothing to take out. */
function selected(): { start: number; text: string } | string {
  const view = editorOf(useAppStore.getState().activePaneId)
  const range = view?.state.selection.main
  if (!view || !range || range.empty) return 'Select the text to take out first.'
  const doc = view.state.doc.toString()
  const start = Math.max(range.from, bodyStart(doc))
  const text = doc.slice(start, range.to)
  return text.trim() === '' ? 'Select text below the properties.' : { start, text }
}

const inQuotes = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(', ')

/** `, and 7 links to it are changed`: nothing about links when there are none. */
function aboutLinks({ links, closed }: MergePlan): string {
  const changed = links === 0 ? '' : links === 1 ? ', and 1 link to it is changed' : `, and ${links.toLocaleString('en')} links to it are changed`
  if (closed === 0) return `${changed}.`
  const notes = closed === 1 ? '1 note that you cannot change links' : `${closed.toLocaleString('en')} notes that you cannot change link`
  return `${changed}. ${notes} to it, and will lead nowhere.`
}

/** What is to be known before a note is joined to another. */
function Question({ from, into, plan }: { from: NotePath; into: string; plan: MergePlan }): JSX.Element {
  const name = basename(from)
  const { differences, lost } = plan
  return (
    <>
      <p className="dialog-message">
        "{name}" is deleted afterwards{aboutLinks(plan)} {undoSentence(sizeOf(from))}
      </p>
      {differences.length > 0 && (
        <ul className="compose-differences">
          {differences.map((one) => (
            <li key={one.key}>
              "{name}" has {one.key} "{one.from}". "{into}" keeps "{one.into}".
            </li>
          ))}
        </ul>
      )}
      {lost.length > 0 && (
        <p className="dialog-message">
          "{into}" cannot take over from "{name}": {inQuotes(lost)}.
        </p>
      )}
    </>
  )
}

export function NoteComposer({ detail, onClose }: OverlayProps): JSX.Element | null {
  const { mode, path } = detail as ComposeRequest
  const notes = useAppStore((state) => state.notes)
  const adapter = useAppStore((state) => state.adapter)
  const accessEpoch = useAppStore((state) => state.accessEpoch)
  const epoch = useAppStore((state) => state.vaultEpoch)
  // As it was when this was asked for. The dialog takes the focus, and the note may change.
  const [part] = useState(() => (mode === 'extract' ? selected() : null))
  const [choice, setChoice] = useState<Choice | null>(null)
  const [plan, setPlan] = useState<MergePlan | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [busy, setBusy] = useState(false)
  const progress = useRef<Progress>({})
  const [started] = useState(epoch)

  const targets = useMemo(
    () => new Map([...notes].filter(([other]) => other !== path && !isDenied(adapter, other))),
    // The answers of the same vault are others when its rules change.
    [notes, adapter, accessEpoch, path],
  )

  const problem = typeof part === 'string' ? part : null
  const gone = !busy && outcome === null && (!notes.has(path) || started !== epoch)
  useEffect(() => {
    if (problem !== null) useAppStore.getState().pushToast(problem, 'info')
    if (problem !== null || gone) onClose()
  }, [problem, gone, onClose])
  if (problem !== null || gone) return null

  const go = async ({ target, where }: Choice, agreed: MergePlan | null): Promise<void> => {
    setBusy(true)
    let result: Outcome
    try {
      result = agreed
        ? await mergeNotes({ from: path, target, where }, agreed, progress.current)
        : await extractText({ path, ...(part as { start: number; text: string }), target, where }, progress.current)
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      result = { done: false, message: `That did not work. ${why}`, again: true }
    }
    setBusy(false)
    if (result.done) onClose()
    else setOutcome(result)
  }

  const choose = (target: Target, where: Where): void => {
    setChoice({ target, where })
    if (mode === 'merge') setPlan(planMerge({ from: path, target }))
    else void go({ target, where }, null)
  }

  /** What was asked is out of date when nothing is written yet: it is asked again on what is there now. */
  const again = (): void => {
    setOutcome(null)
    if (mode === 'extract' || progress.current.into !== undefined) void go(choice!, plan)
    else setPlan(planMerge({ from: path, target: choice!.target }))
  }

  const title = mode === 'merge' ? `Merge "${basename(path)}" with another note` : 'Take the selected text out into another note'
  if (choice === null) {
    return (
      <Chooser
        title={title}
        placeholder="Find a note, or name a new one…"
        notes={targets}
        empty="There is no other note here that you can change. Type a name to make one."
        actions={[
          { label: 'Add at the end', keys: 'Enter', run: (to) => choose({ path: to }, 'end') },
          { label: 'Add at the start', keys: 'Shift+Enter', run: (to) => choose({ path: to }, 'start') },
          { label: 'New note', keys: 'Ctrl+Enter', typed: true, run: (name) => choose({ title: name }, 'end') },
        ]}
        onClose={onClose}
      />
    )
  }

  const into = basename(progress.current.wanted ?? pathOfTarget(choice.target))
  const failed = outcome !== null && !outcome.done ? outcome : null
  const heading =
    mode === 'merge'
      ? `Merge "${basename(path)}" into ${'path' in choice.target ? '' : 'the new note '}"${into}"?`
      : `Move the text to "${into}"`
  return (
    // Not closed while it is at work: what is typed in a note that is being deleted would go with it.
    <Modal open title={heading} onClose={() => busy || onClose()} width={460}>
      <div className="dialog-form compose-dialog">
        {failed ? (
          <p className="dialog-message" role="alert">
            {failed.message}
          </p>
        ) : (
          mode === 'merge' && plan && <Question from={path} into={into} plan={plan} />
        )}
        {mode === 'merge' && !plan && !failed && <p className="dialog-message">One of the notes is not in this vault any more.</p>}
        {/* There from the start: a line that comes with its words is not always read out. */}
        <p className="dialog-message" role="status">
          {busy ? (mode === 'merge' ? 'Merging…' : 'Moving the text…') : ''}
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" aria-disabled={busy} onClick={() => busy || onClose()}>
            {failed || (mode === 'merge' && !plan) ? 'Close' : 'Cancel'}
          </button>
          {failed?.again && (
            <button type="button" className="btn btn-primary" onClick={again}>
              Try again
            </button>
          )}
          {!failed && mode === 'merge' && plan && (
            <button
              type="button"
              className="btn btn-danger"
              aria-disabled={busy}
              onClick={() => busy || void go(choice, plan)}
            >
              Merge
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}

export default NoteComposer
