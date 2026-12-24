/**
 * SpaceLink — what a change did to a text, line by line.
 *
 * Never by colour alone: each line has its sign, and for a screen reader the
 * word. Of what stayed the same only a few lines around are shown.
 */
import type { JSX, ReactNode } from 'react'
import { Fragment, useMemo, useState } from 'react'

import { diffOf, splitLines } from '../core/history/diff'
import { count } from './changeWords'

/** Lines that stayed the same, shown before and after a change. */
const AROUND = 3
/** More than this is drawn when it is asked for. */
const MOST_LINES = 600

type Kind = 'same' | 'added' | 'removed'
type Line = { kind: Kind; text: string; mark?: [number, number] }
/** `skipped`: lines that stayed the same and are not shown. */
type Part = Line | { skipped: Line[] }

const bare = (line: string): string => line.replace(/\r?\n$|\r$/, '')

/** Where two lines differ, from their first difference to their last; null when that is most of them. */
function differing(a: string, b: string): [[number, number], [number, number]] | null {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  if (start + end < Math.max(a.length, b.length) / 3) return null
  return [
    [start, a.length - end],
    [start, b.length - end],
  ]
}

/** The two texts as lines to draw. */
export function diffParts(before: string, after: string): Part[] {
  const old = splitLines(before)
  const parts: Part[] = []
  const same = (from: number, to: number, first: boolean, last: boolean): void => {
    const lines = old.slice(from, to).map((text): Line => ({ kind: 'same', text: bare(text) }))
    const [head, tail] = [first ? 0 : AROUND, last ? 0 : AROUND]
    // A gap of one line takes as much room as the line itself.
    if (lines.length <= head + tail + 1) return void parts.push(...lines)
    parts.push(...lines.slice(0, head), { skipped: lines.slice(head, lines.length - tail) }, ...lines.slice(lines.length - tail))
  }
  let at = 0
  for (const hunk of diffOf(old, splitLines(after))) {
    same(at, hunk.at, at === 0, false)
    // As many lines went as came: most likely the same lines, changed.
    const pairs = hunk.removed.length === hunk.added.length
    const marks = hunk.removed.map((text, index) => (pairs ? differing(bare(text), bare(hunk.added[index]!)) : null))
    const lines = (kind: 'removed' | 'added', side: 0 | 1): Line[] =>
      hunk[kind].map((text, index) => {
        const mark = marks[index]?.[side]
        return { kind, text: bare(text), ...(pairs && mark && mark[0] < mark[1] ? { mark } : {}) }
      })
    parts.push(...lines('removed', 0), ...lines('added', 1))
    at = hunk.at + hunk.removed.length
  }
  same(at, old.length, at === 0, true)
  return parts
}

const SIGN = { same: '', added: '+', removed: '−' } as const
const WORD = { same: '', added: 'Added: ', removed: 'Removed: ' } as const

function DiffLine({ line }: { line: Line }): JSX.Element {
  const { kind, text, mark } = line
  const written: ReactNode = mark ? (
    <>
      {text.slice(0, mark[0])}
      <mark>{text.slice(mark[0], mark[1])}</mark>
      {text.slice(mark[1])}
    </>
  ) : (
    text
  )
  return (
    <div className={`diff-line is-${kind}`}>
      <span className="diff-sign" aria-hidden="true">
        {SIGN[kind]}
      </span>
      {/* The space keeps an empty line as high as the others. */}
      <span className="diff-text">
        {kind !== 'same' && <span className="changes-spoken">{WORD[kind]}</span>}
        {text === '' ? ' ' : written}
      </span>
    </div>
  )
}

function Skipped({ lines }: { lines: readonly Line[] }): JSX.Element {
  const [open, setOpen] = useState(false)
  if (open) return <>{lines.map((line, index) => <DiffLine key={index} line={line} />)}</>
  return (
    <button type="button" className="diff-skipped" onClick={() => setOpen(true)}>
      Show {count(lines.length, 'line')} that stayed the same
    </button>
  )
}

export interface DiffViewProps {
  /** Null when nobody knows it: then `after` is shown as it is. */
  before: string | null
  after: string
  /** What the whole of it is called. */
  label?: string
  /** Each part has a box, and is used when its number is in `chosen`. The numbers are those of `diffLines`. */
  parts?: { chosen: ReadonlySet<number>; onToggle(part: number): void }
}

export function DiffView({ before, after, label, parts: choice }: DiffViewProps): JSX.Element {
  const parts = useMemo(
    (): Part[] => (before === null ? splitLines(after).map((text): Line => ({ kind: 'same', text: bare(text) })) : diffParts(before, after)),
    [before, after],
  )
  /** The parts that start a place where something is different: between two such places lines stayed the same. */
  const starts = useMemo(() => {
    const changed = (part: Part | undefined): boolean => part !== undefined && 'kind' in part && part.kind !== 'same'
    return parts.flatMap((part, index) => (changed(part) && !changed(parts[index - 1]) ? [index] : []))
  }, [parts])
  const [whole, setWhole] = useState(false)
  const shown = whole ? parts : parts.slice(0, MOST_LINES)

  if (before !== null && before === after) return <p className="changes-note">The text is the same.</p>
  if (parts.length === 0) return <p className="changes-note">The text is empty.</p>
  if (before !== null && before.replace(/\r\n?/g, '\n') === after.replace(/\r\n?/g, '\n')) {
    return <p className="changes-note">Only the way lines end was changed. The words are the same.</p>
  }
  return (
    <div className="diff" role="group" aria-label={label ?? (before === null ? 'The text after this change' : 'What was changed')}>
      {shown.map((part, index) => {
        if ('skipped' in part) return <Skipped key={index} lines={part.skipped} />
        const place = choice ? starts.indexOf(index) : -1
        const line = <DiffLine key={index} line={part} />
        if (!choice || place === -1) return line
        return (
          <Fragment key={index}>
            <label className="diff-part">
              <input type="checkbox" checked={choice.chosen.has(place)} onChange={() => choice.onToggle(place)} />
              Use this part
              <span className="changes-spoken">
                , {place + 1} of {starts.length}
              </span>
            </label>
            {line}
          </Fragment>
        )
      })}
      {shown.length < parts.length && (
        <button type="button" className="diff-skipped" onClick={() => setWhole(true)}>
          Show {count(parts.length - shown.length, 'more line')}
        </button>
      )}
    </div>
  )
}

export default DiffView
