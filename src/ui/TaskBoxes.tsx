/** SpaceLink — the open checkboxes of the notes, under the board: small things that never became a task. */
import type { JSX } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { checkboxes, edits } from '../core/tasks'
import type { Checkbox } from '../core/tasks'
import { whyNot } from '../core/vault/access'
import { linkResolver, useAppStore } from '../state/store'
import { nameOf } from './changeWords'
import { openAtLine } from './openAtLine'
import { changeIt, dueWords, linkTo } from './taskWords'

const ROWS = 200

/** A due date as it stands in the text of a checkbox (`dueIn`): it is shown apart. */
const DUE = /\s*(?:\u{1F4C5}\uFE0F?\s*|\[due::\s*|\(due:?\s+|@due\(\s*)\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d)?\s*[\])]?/iu
const wordsOf = ({ text, due }: Checkbox): string => (due && text.replace(DUE, '').trim()) || text

interface TaskBoxesProps {
  now: number
  today: number
  writable: boolean
  /** Whether the person may make tasks. */
  mayMake: boolean
  onSaid(sentence: string): void
}

export function TaskBoxes({ now, today, writable, mayMake, onSaid }: TaskBoxesProps): JSX.Element | null {
  const notes = useAppStore((state) => state.notes)
  const adapter = useAppStore((state) => state.adapter)
  const boxes = useMemo(() => checkboxes(notes), [notes])
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState(ROWS)
  const [busy, setBusy] = useState<Checkbox | null>(null)
  const root = useRef<HTMLDetailsElement>(null)
  /** Which line was just dealt with: the focus goes to the one that took its place. */
  const [dealt, setDealt] = useState<{ row: number } | null>(null)
  useEffect(() => {
    if (!dealt || (document.activeElement !== document.body && document.activeElement !== null)) return
    const ticks = root.current?.querySelectorAll<HTMLElement>('.task-tick input') ?? []
    const next = ticks[Math.min(dealt.row, ticks.length - 1)] ?? root.current?.querySelector('summary')
    next?.focus()
  }, [dealt])
  if (boxes.length === 0) return null

  const during = async (box: Checkbox, work: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(box)
    const row = boxes.indexOf(box)
    await work().finally(() => setBusy(null))
    setDealt({ row })
  }
  const tick = (box: Checkbox): Promise<void> =>
    during(box, async () => {
      if (await changeIt(box.path, nameOf(box.path), edits.tick(box.line, box.text))) onSaid(`"${wordsOf(box)}" is done.`)
    })
  const makeTask = (box: Checkbox): Promise<void> =>
    during(box, async () => {
      const { due, line, path, text } = box
      const title = wordsOf(box)
      const store = useAppStore.getState()
      const made = await store.createTask({ title, due: due && `${due.date}${due.time === null ? '' : `T${due.time}`}` })
      if (made === null) return
      // The task first: should the line have changed, there is a task too many, and nothing is lost.
      if (await changeIt(path, nameOf(path), edits.linkBox(line, text, linkTo(made, path, linkResolver(useAppStore.getState().index))))) {
        onSaid(`"${title}" is a task now.`)
      }
    })

  return (
    <details ref={root} className="task-boxes" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Checkboxes in notes ({boxes.length.toLocaleString('en')})</summary>
      {open && (
        <ul role="list">
          {boxes.slice(0, rows).map((box) => {
            const words = wordsOf(box)
            const refusal = whyNot(adapter, box.path) ?? undefined
            return (
              <li key={`${box.path} ${box.line} ${box.text}`}>
                <span className="task-tick">
                  <input
                    type="checkbox"
                    aria-label={words}
                    checked={busy === box}
                    disabled={!writable || refusal !== undefined}
                    title={refusal}
                    onChange={() => void tick(box)}
                  />
                </span>
                <button type="button" className="task-box-text" onClick={() => openAtLine(box.path, box.line)}>
                  <span>{words}</span>
                  <span className="task-line">
                    <span>{nameOf(box.path)}</span>
                    {box.due && box.due.at <= now && <strong className="task-overdue">overdue</strong>}
                    {box.due && <span>{dueWords(box.due, today)}</span>}
                  </span>
                </button>
                {writable && mayMake && refusal === undefined && (
                  <button type="button" className="btn btn-ghost" aria-label={`Make a task of "${words}"`} onClick={() => void makeTask(box)}>
                    Make a task
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {open && boxes.length > rows && (
        <button type="button" className="btn" onClick={() => setRows(rows + ROWS)}>
          Show more
        </button>
      )}
    </details>
  )
}

