/**
 * SpaceLink — the comments of the note or canvas in front, in the right
 * sidebar: what each is about, who said what, and a field to answer.
 *
 * What is shown is always read from the text itself. An answer or a `Done` is
 * made on the text as it is then (`CommentsPanelWork`), so that nothing an AI or
 * another person writes in the same moment is lost.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { Entry } from '../core/comments'
import { otherName } from '../core/names'
import { whyNot } from '../core/vault/access'
import { personName, useAppStore } from '../state/store'
import type { NotePath, Tab } from '../types'
import { COMMENT_EVENT, askToComment } from './ask'
import { CardText } from './canvas/CardText'
import { CardHostProvider, useSharedContext } from './canvas/host'
import { useLocked } from './canvas/lock'
import { useCanvasDocument } from './canvas/useCanvasDocument'
import { count } from './changeWords'
import { draftOf, draftsOf, forgetDraft, setDraft, useDrafts } from './CommentsPanelDrafts'
import { bareKey, follow, stillGone, withGone } from './CommentsPanelRows'
import type { Gone, Known } from './CommentsPanelRows'
import { LOCKED, answer, commentsOfCanvas, commentsOfNote, isBy, remove, timeOf, turnOf } from './CommentsPanelWork'
import type { Placed } from './CommentsPanelWork'
import { copyText } from './copyText'
import { Icon } from './Icon'
import { openAtLine } from './openAtLine'
import { momentWords } from './taskWords'
import { useHistoryState } from './useHistory'
import { isNarrowViewport } from './useNarrowLayout'
import '../styles/comments.css'

export { AskComment } from './AskComment'

const store = () => useAppStore.getState()

/** Of the file the panel shows. Not in the panel itself, which goes when another one is looked at. */
let seen: { of: string; known: readonly Known[]; gone: readonly Gone[] } = { of: '', known: [], gone: [] }

/** The comments with their ids, and with the deleted ones where they were. */
function rowsOf(of: string, path: NotePath, placed: readonly Placed[]): (Placed | Gone)[] {
  if (seen.of !== of) {
    // What was typed before the page was loaded again belongs to a comment it knew.
    const known = Object.keys(draftsOf(path)).filter((key) => key.startsWith('['))
    seen = { of, known: known.map((key) => ({ id: key, key })), gone: [] }
  }
  const gone = stillGone(seen.gone, placed)
  // One like it keeps its own id, and does not take that of the one that went.
  const { ids, known } = follow(seen.known.filter(({ id }) => !gone.some((one) => one.id === id)), placed)
  seen = { ...seen, known }
  const byId = new Map(placed.map((one, at) => [ids[at]!, { ...one, key: ids[at]! }]))
  return withGone(ids, gone).map((one) => (typeof one === 'string' ? byId.get(one)! : one))
}

const isGone = (row: Placed | Gone): row is Gone => 'restore' in row
const idOf = (row: Placed | Gone): string => (isGone(row) ? row.id : row.key)

/* ---- one comment ----------------------------------------------------------- */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function When({ time }: { time: string }): JSX.Element | null {
  const at = timeOf(time)
  if (time === '') return null
  return (
    <time dateTime={time.replace(' ', 'T')} title={time}>
      {at ? momentWords(at.getTime(), Date.now()) : time}
    </time>
  )
}

/** `Comment by Rina, 24 December, 2 answers` */
function nameOfComment(entries: readonly Entry[]): string {
  const [first] = entries
  const at = timeOf(first!.time)
  const answers = entries.length - 1
  return [
    `Comment by ${otherName(first!.name) || 'somebody'}`,
    at && `${at.getDate()} ${MONTHS[at.getMonth()]}${at.getFullYear() === new Date().getFullYear() ? '' : ` ${at.getFullYear()}`}`,
    answers > 0 && count(answers, 'answer'),
  ]
    .filter(Boolean)
    .join(', ')
}

interface OneProps {
  path: NotePath
  one: Placed
  /** How this person signs; null when they cannot answer it or take it away. */
  me: string | null
  onGo(id: string): void
  onDone(id: string): Promise<void>
}

/** What a name in a comment says; nobody can sign as the reader. */
const signedBy = (name: string, me: string | null): string => (isBy(name, me) ? 'You' : otherName(name) || 'Somebody')

/** A key typed in the note changes the list, and seldom a comment in it. */
const isSame = (before: OneProps, now: OneProps): boolean =>
  before.path === now.path && before.me === now.me && before.one.about === now.one.about && JSON.stringify([before.one.key, before.one.comment.entries]) === JSON.stringify([now.one.key, now.one.comment.entries])

const One = memo(function One({ path, one, me, onGo, onDone }: OneProps): JSX.Element {
  const { key, about, comment } = one
  const turn = turnOf(comment, me)
  const [text, setText] = useState(() => draftOf(path, key))
  const [busy, setBusy] = useState(false)
  const article = useRef<HTMLElement | null>(null)
  const isReady = text.trim() !== '' && !busy

  const type = (next: string): void => {
    setText(next)
    setDraft(path, key, next)
  }
  const send = async (): Promise<void> => {
    if (!isReady || me === null) return
    setBusy(true)
    const isThere = await answer(path, one, me, text)
    setBusy(false)
    if (!isThere) return
    forgetDraft(path, key, text)
    // What was typed on while it was sent stays.
    setText((now) => (now === text ? '' : now))
  }
  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      article.current?.focus()
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void send()
    }
  }
  return (
    <article ref={article} tabIndex={-1} className={turn.yours ? 'comments-one is-yours' : 'comments-one'} aria-label={nameOfComment(comment.entries)}>
      <p className="comments-turn">{turn.words}</p>
      <button type="button" className="comments-about" title="Go there" onClick={() => onGo(key)}>
        {about || 'Go to the comment'}
      </button>
      {comment.entries.map((entry, nth) => (
        <div key={nth} className="comments-entry">
          <p className="comments-who">
            {/* A name can turn the words behind it around. */}
            <b>
              <bdi>{signedBy(entry.name, me)}</bdi>
            </b>{' '}
            <When time={entry.time} />
          </p>
          <CardText text={entry.text} />
        </div>
      ))}
      {me !== null && (
        <div className="comments-say">
          <textarea
            className="input"
            rows={1}
            placeholder="Answer…"
            aria-label={`Answer ${otherName(comment.entries[0]!.name) || 'this comment'}`}
            value={text}
            onChange={(event) => type(event.target.value)}
            onKeyDown={onKeyDown}
          />
          {/* Not `disabled`: the focus would be lost from a button that had it. */}
          <button type="button" className={text.trim() === '' ? 'btn' : 'btn btn-primary'} aria-disabled={!isReady} onClick={() => void send()}>
            Answer
          </button>
          <button
            type="button"
            className="btn"
            title="Delete this comment"
            aria-disabled={busy}
            onClick={() => {
              if (busy) return
              setBusy(true)
              void onDone(key).finally(() => setBusy(false))
            }}
          >
            Done
          </button>
        </div>
      )}
    </article>
  )
}, isSame)

/** What was typed for a comment that is not there, or not made yet. It is not lost, and can be put somewhere else. */
function NotSent({ path, drafts }: { path: NotePath; drafts: readonly (readonly [string, string])[] }): JSX.Element | null {
  if (drafts.length === 0) return null
  return (
    <section className="comments-left" aria-label="Not sent">
      <p>Written and not sent:</p>
      {drafts.map(([key, text]) => (
        <div key={key} className="comments-gone">
          <p>{text}</p>
          <button type="button" className="btn" onClick={() => void copyText(text).then((isDone) => store().pushToast(isDone ? 'Copied.' : 'The text could not be copied. Mark it and copy it yourself.', isDone ? 'success' : 'error'))}>
            Copy
          </button>
          <button type="button" className="btn" onClick={() => setDraft(path, key, '')}>
            Delete
          </button>
        </div>
      ))}
    </section>
  )
}

/* ---- the list --------------------------------------------------------------- */

interface ListProps {
  path: NotePath
  what: 'note' | 'canvas'
  placed: readonly Placed[]
  /** Why nothing can be changed, in words; null when it can. */
  why: string | null
  /** How a comment is written here. */
  how: string
  /** Writes one from the panel, where that can be done. */
  onNew?: (() => void) | undefined
  onGo(at: Placed['at']): void
}

function List({ path, what, placed, why, how, onNew, onGo }: ListProps): JSX.Element {
  const name = useAppStore((state) => personName(state.adapter))
  const me = why === null ? name : null
  const epoch = useAppStore((state) => state.vaultEpoch)
  const hasHistory = useHistoryState()?.working === true
  const context = useSharedContext(path)
  const host = useMemo(() => ({ path, render: context }), [path, context])
  useDrafts()
  const [, draw] = useState(0)
  const of = `${epoch} ${path}`
  const rows = rowsOf(of, path, placed)
  const setGone = (gone: readonly Gone[]): void => {
    if (seen.of === of) seen = { ...seen, gone }
    draw((times) => times + 1)
  }
  const list = useRef<HTMLUListElement | null>(null)
  /** What gets the focus once it is there: the button that had it is gone. */
  const focusNext = useRef<{ id: string; what: '[data-undo]' | 'article' } | null>(null)
  useLayoutEffect(() => {
    const next = focusNext.current
    const row = next && [...(list.current?.children ?? [])].find((item) => (item as HTMLElement).dataset.comment === next.id)
    const element = row?.querySelector<HTMLElement>(next!.what)
    if (!element) return
    focusNext.current = null
    element.focus()
  })

  /* What came while somebody is looking is said to who cannot see it. */
  const [news, setNews] = useState('')
  const known = useRef<ReadonlyMap<string, number> | null>(null)
  const latest = useRef(rows)
  latest.current = rows
  useEffect(() => {
    // One that is back for another reason than "Undo" has been read as it is now.
    if (seen.of === of) seen = { ...seen, gone: stillGone(seen.gone, placed) }
    const before = known.current
    const shown = latest.current.filter((row): row is Placed => !isGone(row))
    known.current = new Map([...(before ?? []), ...shown.map(({ key, comment }) => [key, comment.entries.length] as const)])
    if (!before) return
    const said = shown.flatMap(({ key, comment: { entries } }) => {
      const had = before.get(key) ?? 0
      const { name } = entries.at(-1)!
      if (entries.length <= had || isBy(name, me)) return []
      return [`${otherName(name) || 'Somebody'} ${had === 0 ? 'wrote a comment' : 'answered'}.`]
    })
    if (said.length > 0) setNews([...new Set(said)].join(' '))
  }, [placed, me, of])

  const find = (id: string): Placed | undefined => latest.current.find((row): row is Placed => !isGone(row) && row.key === id)
  const done = async (id: string): Promise<void> => {
    const one = find(id)
    if (!one) return
    const at = latest.current.indexOf(one)
    const before = latest.current[at + 1]
    const keys = new Map(seen.known.map((other) => [other.id, bareKey(other.key)]))
    const key = keys.get(id) ?? bareKey(id)
    const left = latest.current.filter((row) => !isGone(row) && keys.get(row.key) === key).length - 1
    const restore = await remove(path, one)
    if (restore === null || seen.of !== of) return
    focusNext.current = { id, what: '[data-undo]' }
    setGone([...seen.gone.filter((other) => other.id !== id), { id, key, left, before: before ? idOf(before) : null, restore }])
  }
  const undo = async (one: Gone): Promise<void> => {
    if (!(await one.restore())) return
    focusNext.current = { id: one.id, what: 'article' }
    // What was typed for it, and the focus, go with its id. One like it may have this key by now.
    if (seen.of === of) seen = { ...seen, known: [...seen.known.filter(({ id }) => id !== one.id), { id: one.id, key: `${one.key} 0` }] }
    setGone(seen.gone.filter(({ id }) => id !== one.id))
  }

  const ids = new Set(rows.map(idOf))
  const drafts = Object.entries(draftsOf(path)).filter(([key]) => !ids.has(key))
  const yours = placed.filter(({ comment }) => turnOf(comment, me).yours).length
  return (
    <CardHostProvider value={host}>
      <div className="comments-panel">
        {placed.length > 0 && (
          <p className="comments-count">
            {count(placed.length, 'comment')}
            {yours > 0 && <strong>{yours} for you</strong>}
          </p>
        )}
        {rows.length > 0 ? (
          <ul ref={list}>
            {rows.map((one) => (
              <li key={idOf(one)} data-comment={idOf(one)}>
                {isGone(one) ? (
                  <div className="comments-gone">
                    <p>
                      Comment deleted.{hasHistory && ` The history of this ${what} still has it.`}
                    </p>
                    <button type="button" className="btn" data-undo onClick={() => void undo(one)}>
                      Undo
                    </button>
                  </div>
                ) : (
                  <One path={path} one={one} me={me} onGo={(id) => onGo(find(id)!.at)} onDone={done} />
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="comments-none">
            No comments here.{why === null && ` ${how}`}
          </p>
        )}
        <NotSent path={path} drafts={drafts} />
        {why !== null && <p className="comments-none">{why}</p>}
        <div className="comments-more">
          {onNew && (
            <button type="button" className="btn" onClick={onNew}>
              <Icon name="plus" size={14} />
              Comment on this
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => window.dispatchEvent(new CustomEvent(COMMENT_EVENT))}>
            Show all comments
          </button>
        </div>
        <p className="comments-spoken" role="status">
          {news}
        </p>
      </div>
    </CardHostProvider>
  )
}

/** On a phone the panel lies over what it leads to. */
const outOfTheWay = (): void => {
  if (isNarrowViewport()) store().toggleRightSidebar(false)
}

function OfNote({ path, mode }: { path: NotePath; mode: Tab['mode'] }): JSX.Element {
  const text = useAppStore((state) => state.notes.get(path)?.content ?? '')
  // The editor writes at every key; the list may come a moment after it.
  const shown = useDeferredValue(text)
  const placed = useMemo(() => commentsOfNote(shown), [shown])
  const writable = useAppStore((state) => state.adapter?.writable === true)
  useAppStore((state) => state.accessEpoch)
  const why = writable ? whyNot(store().adapter, path) : 'This vault is read-only.'
  const isPreview = mode === 'preview'
  return (
    <List
      path={path}
      what="note"
      placed={placed}
      why={why}
      how={isPreview ? 'To write one, change to Edit first.' : 'To write one, put the cursor in a paragraph and choose "Comment on this".'}
      onNew={isPreview || why !== null ? undefined : () => askToComment({ path, paneId: store().activePaneId })}
      onGo={(line) => {
        openAtLine(path, Number(line))
        outOfTheWay()
      }}
    />
  )
}

const NONE: readonly Placed[] = []

function OfCanvas({ path }: { path: NotePath }): JSX.Element {
  const { doc, read } = useCanvasDocument(path)
  const writable = useAppStore((state) => state.adapter?.writable === true)
  const locked = useLocked(path)
  const model = read?.ok ? read.model : null
  const placed = useMemo(() => (model ? commentsOfCanvas(model) : NONE), [model])
  if (!model) return <p className="empty-state">{read === null && doc.status === 'loading' ? 'Loading the canvas…' : 'This canvas could not be read.'}</p>
  const why = doc.readOnly ? (writable ? 'You can read this file but not change it.' : 'This vault is read-only.') : locked ? LOCKED : null
  return (
    <List
      path={path}
      what="canvas"
      placed={placed}
      why={why}
      how={'To write one, open the menu of a card and choose "Comment…".'}
      onGo={(card) => {
        store().openFile(path, { subpath: String(card) })
        outOfTheWay()
      }}
    />
  )
}

export default function CommentsPanel(): JSX.Element | null {
  const tab = useAppStore((state) => state.activeTab())
  if (!tab?.path) return null
  return tab.kind === 'canvas' ? <OfCanvas key={tab.path} path={tab.path} /> : <OfNote key={tab.path} path={tab.path} mode={tab.mode} />
}
