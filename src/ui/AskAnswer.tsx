/**
 * SpaceLink — one question and what came of it: the sentences with the numbers
 * of their sources, what the notes do not say, and the places in the notes.
 *
 * What a model wrote is drawn as plain text, never as Markdown: nothing in it
 * can load a picture or lead anywhere.
 */
import type { JSX, ReactNode } from 'react'
import { useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { ANSWERS, besides, UNMATCHED } from '../core/ask/saved'
import { asked } from '../core/ask/words'
import { inertWithCode } from '../core/inert'
import { whyNotMake } from '../core/vault/access'
import { plainName, useAppStore } from '../state/store'
import type { Found, FoundPassage, KeptAnswer, KeptSource, NotePath, PassagePair } from '../types'
import { fittingLines, headingsFor, quotedLines } from './askLines'
import type { Line } from './askLines'
import { FIRST_SHOWN, keptOf, saveAnswer, showMore, wasSaved } from './asking'
import { clockOf, count, dayOf } from './changeWords'
import { copyText } from './copyText'
import { Icon } from './Icon'
import { openAtLine } from './openAtLine'
import { openBeside } from './openBeside'
import { askAgain, askAnywhere, stopAsking, useAsk } from './useAsk'
import type { OpenQuestion } from './useAsk'
import { useMedia } from './useMedia'
import { isNarrowViewport, NARROW_QUERY } from './useNarrowLayout'

const store = () => useAppStore.getState()
const folderOf = (path: NotePath): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const midday = (day: string): number => Date.parse(`${day}T12:00:00`)
const dayWords = (day: string): string => (Number.isNaN(midday(day)) ? day : dayOf(midday(day)))

/* ---- a source ----------------------------------------------------------------- */

/** What a card shows, whether it is of the last question or of an earlier one. */
interface Shown {
  /** Its number on the screen; null: nothing on the screen has that one. */
  number: number | null
  path: NotePath
  headings: readonly string[]
  day: string
  /** Where to open the note. */
  line: number
  lines: Line[]
  /** Something to say about it, below its lines. */
  said: ReactNode[]
  isClosed: boolean
}

/** On which line a text of some lines stands in a note now; null when it is not there any more. */
function lineIn(content: string, text: string, near: number): number | null {
  const here = content.split('\n').slice(near - 1, near - 1 + text.split('\n').length)
  if (here.join('\n') === text) return near
  const at = content.indexOf(text)
  return at === -1 ? null : content.slice(0, at).split('\n').length
}

const GONE = 'This note is not there any more.'
const CHANGED = 'This note has changed since.'

/** On which lines the parts of a quote were found: its words alone can stand on several. */
const foundOn = ({ line, parts }: KeptSource): number[] => parts?.map((part) => part.line) ?? [line]

/** What begins above a line and goes on in it: whether that is code or a remark cannot be told from the line alone. */
const GOES_ON = /[`~$%]|<!--|<(?:s|del|strike)\b|^(?: {4}|\t)/im

/** A passage as it was found, with the quote of a source or with the words that fit marked in it. */
function ofPassage(passage: FoundPassage, number: number | null, source: KeptSource | undefined, question: string, notes: ReadonlyMap<NotePath, { content: string }>): Shown {
  const { path, day, text, from } = passage
  const lines = (source === undefined ? null : quotedLines(text, from, source.quote, foundOn(source))) ?? fittingLines(text, from, asked(question))
  const content = notes.get(path)?.content
  const now = content === undefined ? null : lineIn(content, text, from)
  const first = lines[0]?.line ?? from
  const line = first + (now === null ? 0 : now - from)
  const said = [...(source === undefined ? [] : besides(source)), ...(content === undefined ? [GONE] : now === null ? [CHANGED] : [])]
  return { number, path, headings: headingsFor(passage, first), day, line, lines, said, isClosed: false }
}

/** A source as it was kept: its lines are read from the note again, as long as they still say that. */
function ofKept(source: KeptSource, question: string, notes: ReadonlyMap<NotePath, { content: string }>): Shown {
  const { number, path, headings, day, line, to, quote, closed } = source
  const content = notes.get(path)?.content
  const at = { number, path, headings, day, isClosed: closed === true }
  const inPlace = content?.split('\n').slice(line - 1, to).join('\n')
  if (quote === '') {
    const lines = inPlace === undefined ? [] : fittingLines(inPlace, line, asked(question))
    return { ...at, line: lines[0]?.line ?? line, lines, said: content === undefined ? [GONE] : [] }
  }
  const on = foundOn(source)
  const lines =
    (inPlace === undefined || GOES_ON.test(content!) ? null : quotedLines(inPlace, line, quote, on)) ?? (content === undefined ? null : quotedLines(content, 1, quote, on))
  if (lines) return { ...at, line: lines[0]?.line ?? line, lines, said: besides(source) }
  return { ...at, line, lines: quotedLines(quote, line, quote) ?? [], said: [...besides(source), content === undefined ? GONE : CHANGED] }
}

function open(path: NotePath, line: number): void {
  const { panes, activePaneId } = store()
  // Ask stays where it is: the note comes to the other side, or into a tab beside it.
  const other = isNarrowViewport() ? undefined : panes.find(({ id }) => id !== activePaneId)
  openAtLine(path, line, { newTab: true, ...(other && { paneId: other.id }) })
}

/** What the box of a task says to whoever does not see it. */
const BOX_SAYS: Readonly<Record<string, string>> = { ' ': 'Not done', '/': 'Half done', '-': 'Cancelled', x: 'Done', X: 'Done' }

function LineShown({ line: { box, pieces } }: { line: Line }): JSX.Element {
  return (
    <p>
      {box !== undefined && (
        <span className="ask-box" role="img" aria-label={BOX_SAYS[box] ?? `Marked with ${box}`}>
          {box === 'x' || box === 'X' ? <Icon name="check" size={11} /> : box.trim()}
        </span>
      )}
      {pieces.map(({ text, isMarked, isStruck }, at) => {
        const words = isStruck ? <s key={at}>{text}</s> : text
        return isMarked ? <mark key={at}>{words}</mark> : words
      })}
    </p>
  )
}

function Card({ shown, isHot, onHot }: { shown: Shown; isHot: boolean; onHot?(number: number | null): void }): JSX.Element {
  const { number, path, headings, day, line, lines, said, isClosed } = shown
  const isThere = useAppStore((state) => state.notes.has(path))
  const isPhone = useMedia(NARROW_QUERY)
  const [isOpen, setOpen] = useState(false)
  const name = plainName(path)
  const place = [folderOf(path), ...headings.filter((heading) => heading !== name)].filter(Boolean)
  // On a phone a number that is pressed opens its card as well.
  const isShown = !isPhone || isOpen || isHot
  return (
    <li
      className={isHot ? 'ask-source is-hot' : 'ask-source'}
      data-source={number ?? undefined}
      onMouseEnter={() => onHot?.(number)}
      onMouseLeave={() => onHot?.(null)}
    >
      <div className="ask-source-head">
        {number !== null && (
          <span className="ask-badge" aria-hidden="true">
            {number}
          </span>
        )}
        <button
          type="button"
          className="ask-source-name"
          data-preview={isThere && !isPhone ? path : undefined}
          disabled={!isThere && !isPhone}
          aria-expanded={isPhone ? isShown : undefined}
          aria-label={number === null ? undefined : `Source ${number}, ${name}, line ${line}`}
          title={isPhone ? undefined : `Open ${path} at line ${line}`}
          onClick={() => (isPhone ? setOpen(!isShown) : open(path, line))}
        >
          <bdi>{name}</bdi>
        </button>
        <time dateTime={day}>{dayWords(day)}</time>
        {isPhone && <Icon name={isShown ? 'chevron-down' : 'chevron-right'} size={14} />}
      </div>
      {isShown && (
        <>
          {place.length > 0 && (
            <p className="ask-place">
              <bdi>{place.join(' › ')}</bdi>
            </p>
          )}
          {lines.length > 0 && (
            <blockquote dir="auto">
              {lines.map((one) => (
                <LineShown key={one.line} line={one} />
              ))}
            </blockquote>
          )}
          {(said.length > 0 || isClosed) && (
            <p className="ask-said">
              {said.map((words, at) => (
                <span key={at}>{words}</span>
              ))}
              {isClosed && <span>Not everybody who comes into this vault may read it.</span>}
            </p>
          )}
          {isPhone && isThere && (
            <button type="button" className="btn ask-open" onClick={() => open(path, line)}>
              Open the note
            </button>
          )}
        </>
      )}
    </li>
  )
}

/** Passages behind a line of words, for whoever wants to see them. */
function Folded({ words, children }: { words: string; children: ReactNode }): JSX.Element {
  const [isOpen, setOpen] = useState(false)
  return (
    <div className="ask-folded">
      <button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={13} />
        {words}
      </button>
      {isOpen && children}
    </div>
  )
}

/* ---- what the guardian knows of two of them ------------------------------------ */

/** Which passage that was sent holds the one that was found. What was sent can be longer, or two in one. */
const sentAs = (found: Found, sent: readonly FoundPassage[], number: number): number => {
  const one = found.passages[number - 1]
  return one ? sent.findIndex(({ path, from, to }) => path === one.path && from <= one.from && to >= one.to) + 1 : 0
}

type Named = (number: number) => string

/** `Replaced by 2`. `named` says a passage as the screen does: by its number, or by its note. */
function pairWords(number: number, replaced: readonly PassagePair[], disagree: readonly PassagePair[], named: Named): string[] {
  const words = [
    ...replaced.flatMap(([newer, older]) => (older === number ? [`Replaced by ${named(newer)}.`] : newer === number ? [`Replaces ${named(older)}.`] : [])),
    ...disagree.flatMap(([a, b]) => (a === number ? [`Says something else than ${named(b)}.`] : b === number ? [`Says something else than ${named(a)}.`] : [])),
  ]
  return [...new Set(words)]
}

/* ---- the answer ----------------------------------------------------------------- */

/** The longest last word that is held together with its number: a longer one has to be free to break. */
const LONGEST_HELD = 24

/** A sentence and its numbers. The first number stays on the line of the last word: alone on the
 *  next line, it would seem to belong to the sentence after it. */
function Numbered({ text, numbers }: { text: string; numbers: readonly JSX.Element[] }): JSX.Element {
  const from = text.lastIndexOf(' ') + 1
  if (text.length - from > LONGEST_HELD) return <>{text}{numbers}</>
  return (
    <>
      {text.slice(0, from)}
      <span className="ask-together">{text.slice(from)}{numbers[0]}</span>
      {numbers.slice(1)}
    </>
  )
}

function Sentences({ answer, hot, onHot, onPick }: { answer: KeptAnswer; hot: number | null; onHot(number: number | null): void; onPick(number: number, from: HTMLElement): void }): JSX.Element {
  const names = new Map(answer.sources.map((source) => [source.number, source]))
  return (
    <div className="ask-answer" dir="auto">
      {answer.sentences.map(({ text, sources, numbers }, at) => (
        <span key={at} className={hot !== null && sources.includes(hot) ? 'ask-sentence is-hot' : 'ask-sentence'}>
          <Numbered text={text} numbers={sources.map((number) => (
            <button
              key={number}
              type="button"
              className="ask-number"
              aria-label={`Source ${number}, ${plainName(names.get(number)?.path ?? '')}, line ${names.get(number)?.line ?? 1}`}
              onMouseEnter={() => onHot(number)}
              onMouseLeave={() => onHot(null)}
              onClick={(event) => onPick(number, event.currentTarget)}
            >
              {number}
            </button>
          ))} />{' '}
          {numbers.length > 0 && (
            <span className="ask-warning">
              The sources do not hold {numbers.length === 1 ? 'this number' : 'these numbers'}: {numbers.join(', ')}.
            </span>
          )}
        </span>
      ))}
    </div>
  )
}

/** The answer with its sources: a number leads to its card, and either lights up the other. */
function WithSources({ answer, cards, isFolded = false, children }: { answer: KeptAnswer; cards: readonly Shown[]; isFolded?: boolean; /** Between the two. */ children: ReactNode }): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const from = useRef<HTMLElement | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const [isOpen, setOpen] = useState(!isFolded)
  const hot = over ?? picked

  const pick = (number: number, button: HTMLElement): void => {
    from.current = button
    setPicked(number)
    setOpen(true)
    // Once the cards are drawn.
    requestAnimationFrame(() => {
      const card = root.current?.querySelector<HTMLElement>(`[data-source="${number}"]`)
      card?.querySelector<HTMLElement>('.ask-source-name')?.focus({ preventScroll: true })
      card?.scrollIntoView?.({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    })
  }

  return (
    <div
      ref={root}
      className="ask-whole"
      onKeyDown={(event) => {
        // Back to the sentence one came from.
        if (event.key !== 'Escape' || !from.current || !(event.target as Element).closest('.ask-sources')) return
        event.stopPropagation()
        from.current.focus()
        from.current = null
        setPicked(null)
      }}
    >
      {answer.sentences.length > 0 && <Sentences answer={answer} hot={hot} onHot={setOver} onPick={pick} />}
      {children}
      {cards.length > 0 && (
        <section className="ask-sources" aria-label="Sources">
          {isFolded ? (
            <button type="button" className="ask-sources-toggle" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
              <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={13} />
              {count(cards.length, 'source')}
            </button>
          ) : (
            <h3>Sources</h3>
          )}
          {isOpen && (
            <ol>
              {cards.map((shown) => (
                <Card key={shown.number} shown={shown} isHot={shown.number === hot} onHot={setOver} />
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  )
}

function Missing({ answer }: { answer: KeptAnswer }): JSX.Element | null {
  if (answer.ended !== 'whole') return null
  if (answer.found === 'no') {
    return (
      <div className="ask-none">
        <p dir="auto">{answer.unmatched ? UNMATCHED : answer.missing === '' ? 'The notes do not say.' : `The notes do not say: ${answer.missing}`}</p>
      </div>
    )
  }
  return answer.missing === '' ? null : (
    <p className="ask-missing" dir="auto">
      <b>The notes do not say:</b> {answer.missing}
    </p>
  )
}

/* ---- copying and saving ------------------------------------------------------------ */

/** It may be put into a note, where Markdown of a model could load a picture, and tell somebody outside what it says. */
function asText({ question, sentences, sources, missing, found, unmatched }: KeptAnswer): string {
  const said = sentences.map((one) => `${inertWithCode(one.text)} ${one.sources.map((number) => `[${number}]`).join('')}`.trim()).join(' ')
  const open = unmatched ? UNMATCHED : missing !== '' ? `The notes do not say: ${inertWithCode(missing)}` : found === 'no' ? 'The notes do not say.' : ''
  const list = sources.map((source) => {
    const { number, path, quote } = source
    return [`${number}. ${path.replace(/\.md$/i, '')}${quote === '' ? '' : `: "${inertWithCode(quote)}"`}`, ...besides(source)].join(' ')
  })
  return [inertWithCode(question), said, open, list.join('\n')].filter(Boolean).join('\n\n')
}

const inQuotes = (names: readonly string[]): string => {
  const all = names.map((name) => `"${name}"`)
  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}
const folderName = (path: NotePath): string => folderOf(path) || 'the vault itself'

/** Asks first, as an answer can carry words out of a folder that is not for everybody. */
async function save(answer: KeptAnswer, folder: NotePath): Promise<NotePath | null> {
  const { askConfirm } = store()
  const from = [...new Set(answer.sources.map(({ path }) => folderOf(path)).filter(Boolean))]
  // What a sentence says can be out of a note it does not name.
  const closed = answer.closed ?? []
  const who = `Everybody who can read "${folder}" can read this answer and its quotes, AI apps too.`
  const quotes = from.length > 0 ? ` The quotes are from ${inQuotes(from)}.` : ''
  if (!(await askConfirm(`Save as a note in "${folder}"?`, { message: `${who}${quotes}`, confirmLabel: closed.length > 0 ? 'Go on…' : 'Save' }))) return null
  if (closed.length > 0) {
    const places = inQuotes([...new Set(closed.map(folderName))]).replace(/"the vault itself"/, 'the vault itself')
    const message = `${closed.length === 1 ? 'One note that was read for it' : `${closed.length} notes that were read for it`}, in ${places}, ${closed.length === 1 ? 'is' : 'are'} not for everybody. In "${folder}" others may read what the answer says of ${closed.length === 1 ? 'it' : 'them'}.`
    if (!(await askConfirm('Not for everybody', { message, confirmLabel: 'Save all the same', danger: true }))) return null
  }
  const made = await saveAnswer(answer, folder)
  if (made !== null) store().pushToast(`Saved as "${plainName(made)}" in "${folder}".`, 'success')
  return made
}

/** Lit anew, also where somebody has put the lights out meanwhile. */
function showInBrain(): void {
  useAsk.setState(({ cited }) => ({ cited: cited.map((one) => ({ ...one })) }))
  openBeside('brain')
}

function Actions({ answer, isLast }: { answer: KeptAnswer; /** Whether it can be asked again, and is what the brain shows. */ isLast: boolean }): JSX.Element {
  const notesIn = useAsk((state) => state.notesIn) ?? ANSWERS
  const hasCited = useAsk((state) => state.cited.length > 0)
  const adapter = useAppStore((state) => state.adapter)
  useAppStore((state) => state.accessEpoch)
  const saved = useAppStore((state) => (answer.saved !== undefined && state.notes.has(answer.saved) ? answer.saved : null))
  const busy = useRef(false)
  const maySave = answer.sentences.length > 0 && adapter?.writable === true && whyNotMake(adapter, `${notesIn}/….md`) === null

  const copy = async (): Promise<void> => {
    const isDone = await copyText(asText(answer))
    store().pushToast(isDone ? 'Copied.' : 'The text could not be copied. Mark it and copy it yourself.', isDone ? 'success' : 'error')
  }
  const keep = async (): Promise<void> => {
    if (saved !== null) return store().openPath(saved, { newTab: true })
    if (busy.current) return undefined
    busy.current = true
    try {
      const made = await save(answer, notesIn)
      if (made !== null) wasSaved(answer, made)
    } finally {
      busy.current = false
    }
  }
  return (
    <div className="ask-actions">
      {(answer.sentences.length > 0 || answer.sources.length > 0) && (
        <button type="button" className="btn btn-ghost" onClick={() => void copy()}>
          <Icon name="copy" size={14} /> Copy
        </button>
      )}
      {maySave && (
        <button type="button" className="btn btn-ghost" onClick={() => void keep()}>
          <Icon name={saved === null ? 'file' : 'check'} size={14} /> {saved === null ? 'Save as a note…' : 'Open the note'}
        </button>
      )}
      {isLast && (
        <button type="button" className="btn btn-ghost" onClick={() => void askAgain()}>
          <Icon name="ask" size={14} /> Ask again
        </button>
      )}
      {isLast && hasCited && (
        <button type="button" className="btn btn-ghost" onClick={showInBrain}>
          <Icon name="brain" size={14} /> Show in the brain
        </button>
      )}
    </div>
  )
}

/* ---- a question from before ----------------------------------------------------------- */

/** `isLast`: nothing was asked after it, in a conversation that was opened again. */
export function PastTurn({ answer, isLast }: { answer: KeptAnswer; isLast: boolean }): JSX.Element {
  const notes = useAppStore((state) => state.notes)
  const cards = useMemo(() => answer.sources.map((source) => ofKept(source, answer.question, notes)), [answer, notes])
  return (
    <article className="ask-turn is-past">
      <h2 dir="auto" tabIndex={-1}>
        {answer.question}
      </h2>
      <WithSources answer={answer} cards={cards} isFolded={!isLast}>
        <Missing answer={answer} />
      </WithSources>
      {answer.ended === 'stopped' && <p className="ask-aside">Stopped.</p>}
      {answer.ended === 'failed' && <p className="ask-aside">{answer.sentences.length > 0 ? 'The answer broke off here.' : 'There was no answer.'}</p>}
      <Actions answer={answer} isLast={isLast} />
    </article>
  )
}

/* ---- the last question ------------------------------------------------------------------- */

/** The names of the notes that are being read, while there is nothing else to see. */
function Reading({ passages }: { passages: readonly FoundPassage[] }): JSX.Element {
  const paths = [...new Set(passages.map(({ path }) => path))]
  return (
    <ul className="ask-reading" aria-label="Notes that are read">
      {paths.map((path) => (
        <li key={path}>
          <button type="button" data-preview={path} onClick={() => open(path, passages.find((one) => one.path === path)!.from)}>
            <bdi>{plainName(path)}</bdi>
          </button>
        </li>
      ))}
    </ul>
  )
}

function LeftOut({ open: { left } }: { open: OpenQuestion }): JSX.Element | null {
  const [isOpen, setOpen] = useState(false)
  if (left.length === 0) return null
  const many = left.length === 1 ? '1 sentence was left out, because the notes do not hold what it rests on.' : `${left.length} sentences were left out, because the notes do not hold what they rest on.`
  return (
    <div className="ask-left">
      <p>
        {many}{' '}
        <button type="button" className="ask-link" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          {isOpen ? 'Hide it' : 'Show it'}
        </button>
      </p>
      {isOpen && (
        <section aria-label="Not from your notes">
          <h4>Not from your notes</h4>
          {left.map(({ text }, at) => (
            <p key={at} dir="auto">
              {text}
            </p>
          ))}
        </section>
      )}
    </div>
  )
}

/** What of the passages became of nothing that is on the screen. */
function Rest({ open: { found, sent, start, sentences }, notes, named }: { open: OpenQuestion; notes: ReadonlyMap<NotePath, { content: string }>; named: Named }): JSX.Element | null {
  if (!start) return null
  const used = new Set(sentences.flatMap(({ sources }) => sources.map(({ passage }) => passage)))
  // Without a sentence to be read for, they are all shown below.
  const read = used.size === 0 ? [] : start.sent.filter((number) => !used.has(number))
  const [kept, gone, cut] = [start.kept.length, start.gone.length, start.cut.length]
  const were = (many: number): string => (many === 1 ? '1 was not sent' : `${many} were not sent`)
  const pairs = found ? pairsOf(found, sent) : { replaced: [], disagree: [] }
  return (
    <>
      {read.length > 0 && (
        <Folded words={`${count(read.length, 'more passage')} that ${read.length === 1 ? 'was' : 'were'} read`}>
          <ol>
            {read.map((number) => {
              const shown = ofPassage(sent[number - 1]!, null, undefined, '', notes)
              return <Card key={number} shown={{ ...shown, isClosed: start.closed.includes(number), said: [...pairWords(number, pairs.replaced, pairs.disagree, named), ...shown.said] }} isHot={false} />
            })}
          </ol>
        </Folded>
      )}
      {kept > 0 && <p className="ask-aside">{were(kept)}: {kept === 1 ? 'it is in a folder' : 'they are in folders'} the owner keeps here.</p>}
      {gone > 0 && <p className="ask-aside">{were(gone)}: {gone === 1 ? 'it has' : 'they have'} changed, or {gone === 1 ? 'is' : 'are'} not there any more.</p>}
      {cut > 0 && <p className="ask-aside">{were(cut)}: there was no more room.</p>}
    </>
  )
}

function pairsOf(found: Found, sent: readonly FoundPassage[]): Pick<Found, 'replaced' | 'disagree'> {
  if (sent.length === 0) return found
  const here = (pairs: readonly PassagePair[]): PassagePair[] =>
    pairs.map(([a, b]): PassagePair => [sentAs(found, sent, a), sentAs(found, sent, b)]).filter(([a, b]) => a > 0 && b > 0 && a !== b)
  return { replaced: here(found.replaced), disagree: here(found.disagree) }
}

/** Passages alone: when nobody wrote an answer, or there is none in them. */
function Passages({ open: { question, found }, title, many, isNumbered = false }: { open: OpenQuestion; title: string; many: number; isNumbered?: boolean }): JSX.Element | null {
  const notes = useAppStore((state) => state.notes)
  const cards = useMemo(
    () =>
      (found?.passages ?? []).map((passage, at) => {
        const shown = ofPassage(passage, at + 1, undefined, question, notes)
        const named = (number: number): string => (isNumbered ? String(number) : `"${plainName(found!.passages[number - 1]?.path ?? '')}"`)
        return { ...shown, number: isNumbered ? shown.number : null, said: [...pairWords(at + 1, found!.replaced, found!.disagree, named), ...shown.said] }
      }),
    [found, question, notes, isNumbered],
  )
  if (cards.length === 0) return null
  return (
    <section className="ask-sources" aria-label={title}>
      <h3>{title}</h3>
      <ol>
        {cards.slice(0, many).map((shown, at) => (
          <Card key={at} shown={shown} isHot={false} />
        ))}
      </ol>
    </section>
  )
}

/** Who wrote it, small below it. */
function wrote({ start, end }: OpenQuestion): string | null {
  if (!start || !end) return null
  const by = end.model !== undefined && end.model !== start.model ? `${end.model} wrote this, because ${start.model} declined.` : `Written by ${start.service} (${start.model}).`
  return `${by} Each quote was looked up in your notes.`
}

const STILL = 'What your notes hold about this'

interface OpenTurnProps {
  open: OpenQuestion
  /** Who will read it, until that has said so itself. */
  reads: string
  /** Whether a model can be asked. */
  mayAsk: boolean
  /** Below passages that nobody answered from. */
  extra: ReactNode
}

export function OpenTurn({ open: asking, reads, mayAsk, extra }: OpenTurnProps): JSX.Element {
  const { question, step, found, sent, start, sentences, end, failed, heldFrom } = asking
  const root = useRef<HTMLElement>(null)
  const notes = useAppStore((state) => state.notes)
  const folder = useAsk((state) => state.folder)
  const cited = useAsk((state) => state.cited)
  const looked = useMemo(() => (folder === null ? notes.size : [...notes.keys()].filter((path) => path.startsWith(`${folder}/`)).length), [notes, folder])

  const answer = useMemo(() => keptOf(asking, cited.length), [asking, cited])
  const pairs = useMemo(() => (found ? pairsOf(found, sent) : { replaced: [], disagree: [] }), [found, sent])
  const byPassage = useMemo(() => {
    const numbers = new Map<number, number>()
    for (const { sources } of sentences) for (const { passage } of sources) if (!numbers.has(passage)) numbers.set(passage, numbers.size + 1)
    return numbers
  }, [sentences])
  // One that has no number on the screen is said by its name.
  const named = (number: number): string => String(byPassage.get(number) ?? `"${plainName(sent[number - 1]?.path ?? '')}"`)
  const cards = useMemo(
    () =>
      [...byPassage].flatMap(([passage, number]) => {
        const one = sent[passage - 1]
        if (!one) return []
        const shown = ofPassage(one, number, answer.sources[number - 1], question, notes)
        return [{ ...shown, isClosed: start?.closed.includes(passage) === true, said: [...pairWords(passage, pairs.replaced, pairs.disagree, named), ...shown.said] }]
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [byPassage, sent, answer, question, notes, start, pairs],
  )

  const isOver = step !== 'looking' && step !== 'asked'
  const reading = start?.sent.length ?? sent.length
  const nothing = step === 'found' && found?.close !== true
  const isGone = nothing && folder !== null && looked === 0
  const more = (): void => {
    const first = cited.length
    // The button goes with it, and the keyboard goes on to what came.
    flushSync(showMore)
    root.current?.querySelectorAll<HTMLElement>('.ask-source-name')[first]?.focus()
  }
  return (
    <article ref={root} className="ask-turn is-open" aria-busy={!isOver}>
      <h2 dir="auto" tabIndex={-1}>
        {question}
      </h2>

      <WithSources answer={answer} cards={cards}>
        {/* Below the sentences, which would else jump up when it goes. */}
        {step === 'looking' && <p className="ask-state">Looking through {count(looked, 'note')}…</p>}
        {step === 'asked' && (
          <div className="ask-state">
            <p>
              {start?.service ?? reads} is reading {count(reading, 'passage')}…
            </p>
            <button type="button" className="btn ask-stop" title="Stop (Esc)" onClick={stopAsking}>
              Stop
            </button>
          </div>
        )}
        {step === 'asked' && sentences.length === 0 && <Reading passages={sent} />}
        {step === 'asked' && sentences.length === 0 && start?.outside === false && <p className="ask-aside">With a model of your own this can take a few minutes.</p>}
        <Missing answer={answer} />
        {end?.short && <p className="ask-aside">The model ran out of room here, so this may not be all.</p>}
        {step === 'stopped' && <p className="ask-aside">{sentences.length > 0 ? 'Stopped. What came until then is above.' : 'Stopped.'}</p>}
        {isOver && <LeftOut open={asking} />}
      </WithSources>
      {failed && (
        <div className="ask-failed">
          <p>
            {failed.error}
            {failed.until !== undefined && !Number.isNaN(Date.parse(failed.until)) && ` You can ask again at ${clockOf(Date.parse(failed.until))}.`}
          </p>
          <button type="button" className="btn" onClick={() => void askAgain()}>
            Try again
          </button>
        </div>
      )}
      {isOver && step !== 'found' && <Rest open={asking} notes={notes} named={named} />}

      {step === 'found' && asking.isShort && (
        <p className="ask-aside">{nothing ? 'Looked for' : 'Found'} together with the question before it, as this one is short. For something else, press New first.</p>
      )}
      {heldFrom !== undefined && (
        <div className="ask-failed">
          <p>Nothing was sent: questions go to {heldFrom} now, and the line below the field did not say so when you asked.</p>
          <button type="button" className="btn" onClick={() => void askAgain(nothing)}>
            Send it to {heldFrom}
          </button>
        </div>
      )}
      {step === 'found' && !nothing && (
        <>
          <Passages open={asking} title={STILL} many={cited.length} isNumbered />
          {found!.passages.length > cited.length && (
            <button type="button" className="btn ask-more" onClick={more}>
              Show more
            </button>
          )}
        </>
      )}
      {nothing && (
        <>
          <div className="ask-none">
            <p>{isGone ? `There is no note in "${folder}" any more.` : 'Nothing in your notes comes close to this. Try other words.'}</p>
            {isGone && (
              <button type="button" className="btn" onClick={() => void askAnywhere(question)}>
                Ask about all notes
              </button>
            )}
            {!isGone && mayAsk && heldFrom === undefined && found!.passages.length > 0 && (
              <button type="button" className="btn" onClick={() => void askAgain(true)}>
                Ask {reads} all the same
              </button>
            )}
          </div>
          {found !== null && found.passages.length > 0 && (
            <Folded words="Show the closest passages">
              <Passages open={asking} title="The closest passages" many={FIRST_SHOWN} />
            </Folded>
          )}
        </>
      )}
      {step === 'answered' && end?.found === 'no' && <Passages open={asking} title="The closest passages" many={FIRST_SHOWN} />}
      {(step === 'failed' || step === 'stopped') && sentences.length === 0 && <Passages open={asking} title={STILL} many={FIRST_SHOWN} />}
      {/* Another way to ask it once more stands above. */}
      {isOver && <Actions answer={answer} isLast={!failed && !nothing} />}
      {step === 'answered' && wrote(asking) !== null && sentences.length > 0 && <p className="ask-wrote">{wrote(asking)}</p>}
      {step === 'found' && extra}
    </article>
  )
}
