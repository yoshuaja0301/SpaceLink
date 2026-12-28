/**
 * SpaceLink — the task board: what waits for the person, what is to be done,
 * who is doing what, and what is done.
 *
 * It is the same list for everyone: the AI apps change the same notes, so a
 * card may move at any moment. What the person types is therefore kept outside
 * the card (`taskDrafts`), and what they do is checked against the note as it
 * is by then (`core/tasks`), not as the card shows it.
 *
 * With the keyboard the board is one stop of the Tab key: arrows go from card
 * to card. Where there is no room for columns, on a phone or in a narrow pane,
 * they are tabs.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { named } from '../core/names'
import { edits, finishRefusal, isForPerson, isMeantFor } from '../core/tasks'
import type { Card, ColumnId, TextEdit } from '../core/tasks'
import { isDenied, whyNotMake } from '../core/vault/access'
import { indexNow, linkResolver, taskFolder, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { ContextMenu } from './ContextMenu'
import { keyOf } from './fileKeys'
import { Icon } from './Icon'
import { whenAsked } from './showTask'
import { TaskBoxes } from './TaskBoxes'
import { LostDraft, TaskCard } from './TaskCard'
import type { CardActions } from './TaskCard'
import { draftOf, forgetDraft, setDraft, useDrafts } from './taskDrafts'
import type { DraftKind } from './taskDrafts'
import { changeIt, dateOf } from './taskWords'
import { askForTask, useBoard } from './useBoard'
import { useContextMenu } from './useContextMenu'
import type { ContextMenuItem } from './useContextMenu'
import { sizeOf, undoSentence } from './useHistory'
import { isNarrowViewport } from './useNarrowLayout'

const COLUMNS: readonly { id: ColumnId; title: string; empty: string }[] = [
  { id: 'needsYou', title: 'Needs you', empty: 'Nothing needs you.' },
  { id: 'todo', title: 'To do', empty: 'Nothing to do.' },
  { id: 'doing', title: 'Doing', empty: 'Nobody is working on a task.' },
  { id: 'done', title: 'Done', empty: 'Nothing was done in the last 14 days.' },
]
/** What was done longer ago is behind "Show older", so many at a time. */
const DAYS = 14
const OLDER = 50
/** Narrower than this, a pane has tabs instead of columns, as a phone does. */
const TABS_BELOW = 480

const store = () => useAppStore.getState()

/** A field that takes letters: there `N` is an N. */
const isField = (element: Element): boolean =>
  element.matches('textarea, select, input:not([type="checkbox"]), [contenteditable="true"]')

/** How many, with a space before it for who hears the heading. */
const Count = ({ of }: { of: readonly Card[] }): JSX.Element | null =>
  of.length === 0 ? null : (
    <>
      {' '}
      <span className="task-count">{of.length}</span>
    </>
  )

function useTabs(root: RefObject<HTMLElement | null>): boolean {
  const [tabs, setTabs] = useState(isNarrowViewport)
  useLayoutEffect(() => {
    const look = (): void => {
      const width = root.current?.clientWidth ?? 0
      setTabs(isNarrowViewport() || (width > 0 && width < TABS_BELOW))
    }
    look()
    window.addEventListener('resize', look)
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(look) : null
    if (root.current) observer?.observe(root.current)
    return () => {
      window.removeEventListener('resize', look)
      observer?.disconnect()
    }
  }, [root])
  return tabs
}

export function TaskBoard(): JSX.Element {
  // Another vault, another board: no filter and no older tasks of the one before.
  const epoch = useAppStore((state) => state.vaultEpoch)
  return <Tasks key={epoch} />
}

function Tasks(): JSX.Element {
  const { board, tasks, now, me, resolve } = useBoard()
  const writable = useAppStore((state) => state.adapter?.writable === true)
  const adapter = useAppStore((state) => state.adapter)
  // Drawn again when the person may change other tasks than before.
  useAppStore((state) => state.accessEpoch)
  const locked = (path: NotePath): boolean => writable && isDenied(adapter, path)
  /** Why no task can be made, if so. */
  const noNewTask = useAppStore((state) => whyNotMake(state.adapter, `${taskFolder(state.notes)}/\u2026.md`))
  const drafts = useDrafts()
  const root = useRef<HTMLDivElement | null>(null)
  const tabs = useTabs(root)
  const ids = useId()
  const today = new Date(now).setHours(0, 0, 0, 0)

  /* ---- what is shown --------------------------------------------------- */

  const [filter, setFilter] = useState('')
  const [who, setWho] = useState('')
  const [older, setOlder] = useState(0)
  const { lists, hidden } = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
    const wanted = ({ task, column }: Card): boolean => {
      const text = `${task.title}\n${task.project ?? ''}\n${task.owner ?? ''}`.toLowerCase()
      if (!words.every((word) => text.includes(word))) return false
      if (who === '') return true
      if (who === 'me') {
        const mine = task.claimedUntil === null && isForPerson(task.claimedBy, me)
        return column === 'needsYou' || mine || isForPerson(task.owner, me)
      }
      return task.claimedBy === who || (task.owner !== null && isMeantFor(task.owner, who))
    }
    const since = new Date(today)
    since.setDate(since.getDate() - DAYS)
    const first = dateOf(since.getTime())
    const done = board.columns.done.filter(wanted)
    const recent = done.filter(({ task }) => task.done !== null && task.done >= first)
    const before = done.filter(({ task }) => task.done === null || task.done < first)
    const lists: Record<ColumnId, Card[]> = {
      needsYou: board.columns.needsYou.filter(wanted),
      todo: board.columns.todo.filter(wanted),
      doing: board.columns.doing.filter(wanted),
      done: [...recent, ...before.slice(0, older)],
    }
    return { lists, hidden: before.length - Math.min(older, before.length) }
  }, [board, filter, who, me, older, today])
  const names = who === '' || who === 'me' || board.owners.includes(who) ? board.owners : [who, ...board.owners]

  // The first that is not empty, and then the one that was chosen: it does not
  // turn to another by itself when its last card goes.
  const [tab, setTab] = useState<ColumnId | null>(null)
  const start = COLUMNS.find(({ id }) => lists[id].length > 0)?.id ?? 'needsYou'
  const current = tab ?? start
  useEffect(() => {
    if (tab === null && tasks.length > 0) setTab(start)
  }, [tab, tasks.length, start])
  const columns = tabs ? COLUMNS.filter(({ id }) => id === current) : COLUMNS

  /* ---- the focus ------------------------------------------------------- */

  // By key, and not by path: an AI may rename a task while somebody is at its card.
  const [last, setLast] = useState<string | null>(null)
  const onScreen = columns.flatMap(({ id }) => lists[id])
  /** The card the Tab key stops at: where the focus was, else the first. */
  const active = (onScreen.find(({ task }) => keyOf(task.path) === last) ?? onScreen[0])?.task.path ?? null

  const element = (path: NotePath | null | undefined): HTMLElement | undefined =>
    path == null
      ? undefined
      : [...(root.current?.querySelectorAll<HTMLElement>('[data-card]') ?? [])].find((one) => one.dataset.card === path)
  const focusCard = (path: NotePath | null | undefined): boolean => {
    const title = element(path)?.querySelector<HTMLElement>('.task-title')
    title?.focus()
    return title !== undefined && title !== null
  }
  /** Where the focus is to go once the card is where it belongs now. */
  const [move, setMove] = useState<{ path: NotePath; beside?: NotePath; field?: string; made?: boolean } | null>(null)
  // Not before the paint: a dialog that closes gives the focus back first.
  useEffect(() => {
    if (!move) return
    if (move.field !== undefined) {
      element(move.path)?.querySelector<HTMLElement>(`[data-field="${move.field}"]`)?.focus()
      return
    }
    // Whoever went on to something else meanwhile stays there.
    const at = document.activeElement
    if (!move.made && at && at !== document.body && at.closest<HTMLElement>('[data-card]')?.dataset.card !== move.path) return
    if (focusCard(move.path) || focusCard(move.beside)) return
    const other = tabs ? '[role="tab"][aria-selected="true"]' : '.task-new'
    root.current?.querySelector<HTMLElement>(other)?.focus()
  }, [move])

  const showCard = useRef<(path: NotePath) => void>(() => {})
  showCard.current = (path) => {
    const card = board.byPath.get(path)
    if (!card) return
    setFilter('')
    setWho('')
    setTab(card.column)
    // It may be done for longer than the board shows by itself.
    if (card.column === 'done') setOlder(board.columns.done.length)
    setLast(keyOf(path))
    setMove({ path, made: true })
  }
  useEffect(() => whenAsked((path) => showCard.current(path)), [])

  const go = (key: string, from: NotePath): boolean => {
    const at = COLUMNS.findIndex(({ id }) => lists[id].some(({ task }) => task.path === from))
    if (at < 0) return false
    const list = lists[COLUMNS[at]!.id]
    const row = list.findIndex(({ task }) => task.path === from)
    let to: Card | undefined
    if (key === 'ArrowDown') to = list[row + 1]
    else if (key === 'ArrowUp') to = list[row - 1]
    else if (key === 'Home') to = list[0]
    else if (key === 'End') to = list[list.length - 1]
    else {
      const by = key === 'ArrowRight' ? 1 : -1
      for (let next = at + by; !to && next >= 0 && next < COLUMNS.length; next += by) {
        const beside = lists[COLUMNS[next]!.id]
        to = beside[Math.min(row, beside.length - 1)]
        if (to && tabs) setTab(COLUMNS[next]!.id)
      }
    }
    if (!to) return true
    setLast(keyOf(to.task.path))
    // It may be in a tab that is not drawn yet.
    if (!focusCard(to.task.path)) setMove({ path: to.task.path })
    return true
  }

  /* ---- what is done ----------------------------------------------------- */

  const [said, setSaid] = useState({ text: '', nth: 0 })
  const say = useCallback(
    (text: string): void => {
      // In a tab the card is gone from sight, so it is said to the eye as well.
      if (tabs) store().pushToast(text, 'success')
      else setSaid(({ nth }) => ({ text, nth: nth + 1 }))
    },
    [tabs],
  )
  const [finishing, setFinishing] = useState<string | null>(null)
  const { menu, open: openMenu, close: closeMenu } = useContextMenu()
  const name = me

  const beside = (path: NotePath): NotePath | undefined => {
    const list = COLUMNS.map(({ id }) => lists[id]).find((cards) => cards.some(({ task }) => task.path === path)) ?? []
    const row = list.findIndex(({ task }) => task.path === path)
    return (list[row + 1] ?? list[row - 1])?.task.path
  }
  const change = async ({ task }: Card, edit: TextEdit, sentence: string): Promise<boolean> => {
    const next = beside(task.path)
    if (!(await changeIt(task.path, task.title, edit))) return false
    say(sentence)
    setMove({ path: task.path, beside: next })
    return true
  }

  /** The tasks that something typed is being saved in: pressed twice, it is sent once. */
  const sending = useRef(new Set<NotePath>())
  const send = async (card: Card, kind: DraftKind, text: string, edit: TextEdit, sentence: string): Promise<boolean> => {
    const { path, title } = card.task
    if (sending.current.has(path)) return false
    sending.current.add(path)
    try {
      if (!(await change(card, edit, sentence))) return false
      // Not what was typed on while it was being saved.
      forgetDraft(path, title, kind, text)
      return true
    } finally {
      sending.current.delete(path)
    }
  }

  const aiAt = ({ task }: Card): string => named(task.claimedBy ?? 'the AI app', 'ai')
  /** Takes a task from an AI that is at it, after a question. */
  const fromAi = (card: Card, button: string): Promise<boolean> => {
    const { title } = card.task
    return store().askConfirm(`${button}?`, {
      message: `Take "${title}" back from ${aiAt(card)}? What it reports after this will not be saved.`,
      confirmLabel: button,
    })
  }
  const take = async (card: Card): Promise<void> => {
    const { title, claimedBy, claimedUntil } = card.task
    if (claimedUntil !== null && !card.claimEnded && !(await fromAi(card, 'Take it'))) return
    await change(card, edits.take(name, Date.now(), claimedBy), `You are doing "${title}".`)
  }
  const release = async (card: Card, back: boolean): Promise<void> => {
    if (back && !(await fromAi(card, 'Take back'))) return
    await change(card, edits.release(name, Date.now(), card.task.claimedBy), `"${card.task.title}" is free again.`)
  }
  const startFinish = (card: Card): void => {
    const refusal = finishRefusal(card)
    if (refusal !== null) return store().pushToast(refusal, 'error')
    setFinishing(keyOf(card.task.path))
    setMove({ path: card.task.path, field: 'result' })
  }
  const finish = async (card: Card, result: string): Promise<void> => {
    const refusal = finishRefusal(card)
    if (refusal !== null) return store().pushToast(refusal, 'error')
    if (await send(card, 'result', result, edits.finish(name, result, Date.now()), `"${card.task.title}" is done.`)) setFinishing(null)
  }
  const answer = (card: Card, text: string): Promise<boolean> =>
    send(card, 'answer', text, edits.answer(name, text, Date.now()), `Your answer to "${card.task.title}" is saved.`)
  const remove = async (card: Card): Promise<void> => {
    const { path, title } = card.task
    const next = beside(path)
    const sure = { message: undoSentence(sizeOf(path)), confirmLabel: 'Delete', danger: true }
    if (!(await store().askConfirm(`Delete "${title}"?`, sure))) return
    await store().deleteNote(path)
    if (store().notes.has(path)) return
    say(`"${title}" is deleted.`)
    setMove({ path, beside: next })
  }

  const itemsFor = (card: Card): ContextMenuItem[] => {
    const { path, title, status, claimedBy, claimedUntil } = card.task
    // The menu had the focus: what comes next hands it back to the card.
    const item = (label: string, run: () => unknown, more: Partial<ContextMenuItem> = {}): ContextMenuItem => ({
      id: label,
      label,
      ...more,
      onSelect: () => {
        focusCard(path)
        run()
      },
    })
    const byAi = status === 'doing' && claimedUntil !== null
    const byMe = status === 'doing' && !byAi && (claimedBy === null || isForPerson(claimedBy, me))
    const isOpen = status !== 'done' && status !== 'cancelled'
    return [
      ...(isOpen && !byMe ? [item('Take it', () => take(card), { icon: 'arrow-right' })] : []),
      ...(isOpen ? [item('Mark as done…', () => startFinish(card), { icon: 'check' })] : []),
      ...(status === 'doing' && !byAi ? [item('Hand back', () => release(card, false), { icon: 'arrow-left' })] : []),
      ...(byAi ? [item(`Take back from ${aiAt(card)}`, () => release(card, true), { icon: 'arrow-left' })] : []),
      ...(isOpen
        ? []
        : [item('Reopen', () => change(card, edits.reopen(name, Date.now()), `"${title}" is open again.`), { icon: 'arrow-left' })]),
      item('Edit…', () => askForTask({ path, done: () => say(`"${title}" is saved.`) }), { icon: 'edit' }),
      { id: 'line', label: '', separator: true },
      ...(isOpen
        ? [item('Cancel task', () => change(card, edits.cancel(name, Date.now()), `"${title}" is cancelled.`), { icon: 'close' })]
        : []),
      item('Delete…', () => remove(card), { icon: 'trash', danger: true }),
    ]
  }
  const showMenu = (card: Card, at: { clientX: number; clientY: number }): void => {
    setLast(keyOf(card.task.path))
    openMenu(at, itemsFor(card))
  }

  const newTask = (): void => {
    if (!writable) return
    if (noNewTask !== null) return store().pushToast(noNewTask, 'error')
    askForTask({
      done: (path) => {
        say(`"${store().notes.get(path)?.name ?? 'The task'}" is on the board.`)
        setLast(keyOf(path))
        setMove({ path, made: true })
      },
    })
  }

  // One set for all cards, which are drawn again only when they say something else.
  const latest = useRef<CardActions | null>(null)
  latest.current = {
    open: (card) => store().openPath(card.task.path),
    menu: showMenu,
    answer: (card, text) => void answer(card, text),
    finish: (card, result) => void finish(card, result),
    leaveFinish: (card) => {
      setFinishing(null)
      setMove({ path: card.task.path })
    },
    openProject: (project) => {
      const path = linkResolver(indexNow())(project, '')
      if (path !== null) store().openPath(path)
    },
  }
  const actions = useMemo<CardActions>(
    () => ({
      open: (card) => latest.current!.open(card),
      menu: (card, at) => latest.current!.menu(card, at),
      answer: (card, text) => latest.current!.answer(card, text),
      finish: (card, result) => latest.current!.finish(card, result),
      leaveFinish: (card) => latest.current!.leaveFinish(card),
      openProject: (project) => latest.current!.openProject(project),
    }),
    [],
  )

  /* ---- keys -------------------------------------------------------------- */

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target as HTMLElement
    if (target.closest('[role="menu"]')) return
    const inCard = target.closest<HTMLElement>('[data-card]')?.dataset.card
    const done = (): void => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (isField(target)) {
      if (event.key !== 'Escape' || inCard === undefined) return
      done()
      focusCard(inCard)
      return
    }
    const card = inCard === undefined ? undefined : board.byPath.get(inCard)
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowDown':
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'Home':
      case 'End':
        if (inCard !== undefined && go(event.key, inCard)) done()
        break
      case 'n':
      case 'N':
        done()
        newTask()
        break
      case 'd':
      case 'D':
        if (!card || !writable || locked(card.task.path) || card.column === 'done') break
        done()
        startFinish(card)
        break
      case 'a':
      case 'A': {
        const field = element(inCard)?.querySelector<HTMLElement>('[data-field="answer"]')
        if (!field) break
        done()
        field.focus()
        break
      }
      case '.': {
        const box = element(inCard)?.querySelector('.task-more')?.getBoundingClientRect()
        if (!card || !box) break
        done()
        showMenu(card, { clientX: box.left, clientY: box.bottom })
        break
      }
    }
  }

  /** Whether a project has a note of its own, by its name. */
  const hasNote = (project: string | null): boolean => project !== null && resolve(project, '') !== null

  const listOf = (id: ColumnId, empty: string): JSX.Element => (
    <>
      {lists[id].length === 0 ? (
        <p className="task-none">{filter === '' && who === '' ? empty : 'No task matches.'}</p>
      ) : (
        <ul role="list">
          {lists[id].map((card) => {
            const { path, project } = card.task
            return (
              <TaskCard
                key={keyOf(path)}
                card={card}
                me={me}
                today={today}
                writable={writable && !locked(path)}
                locked={locked(path)}
                active={path === active}
                projectNote={hasNote(project)}
                finishing={finishing === keyOf(path)}
                answer={draftOf(drafts, path, 'answer')}
                result={draftOf(drafts, path, 'result')}
                actions={actions}
              />
            )
          })}
        </ul>
      )}
      {id === 'done' && hidden > 0 && (
        <button type="button" className="btn task-older" onClick={() => setOlder(older + OLDER)}>
          Show older
        </button>
      )}
    </>
  )

  return (
    <div
      ref={root}
      className={tabs ? 'task-board has-tabs' : 'task-board'}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        const path = event.target.closest<HTMLElement>('[data-card]')?.dataset.card
        if (path !== undefined) setLast(keyOf(path))
      }}
    >
      <header className="task-bar">
        <h1>Tasks</h1>
        {tasks.length > 0 && (
          <>
            <input
              type="search"
              className="input"
              aria-label="Filter"
              placeholder="Filter…"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <label>
              <span>For</span>
              <select className="select" value={who} onChange={(event) => setWho(event.target.value)}>
                <option value="">Everyone</option>
                <option value="me">Me</option>
                {names.map((one) => (
                  <option key={one} value={one}>
                    {named(one)}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <button type="button" className="btn btn-primary task-new" disabled={!writable || noNewTask !== null} title={noNewTask ?? undefined} onClick={newTask}>
          <Icon name="plus" size={14} />
          New task
        </button>
      </header>
      <p className="task-spoken" role="status">
        <span key={said.nth}>{said.text}</span>
      </p>
      {!writable && <p className="task-note">This vault is read-only.</p>}
      {tasks.some(({ path }) => locked(path)) && (
        <p className="task-note">You can read {tasks.every(({ path }) => locked(path)) ? 'these' : 'some of these'} tasks but not change them.</p>
      )}
      {drafts
        .filter(({ path }) => !board.byPath.has(path))
        .map(({ path, title, kind, text }) => (
          <LostDraft key={`${kind} ${path}`} title={title} text={text} onDiscard={() => setDraft(path, title, kind, '')} />
        ))}
      {tasks.length === 0 ? (
        <p className="empty-state">
          No tasks yet. Make one here, or ask an AI app that is connected to SpaceLink to make one.
        </p>
      ) : tabs ? (
        <>
          <div className="task-tabs" role="tablist" aria-label="Tasks">
            {COLUMNS.map(({ id, title }, nth) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`${ids}-${id}`}
                className={`is-${id}`}
                aria-selected={id === current}
                aria-controls={`${ids}-panel`}
                tabIndex={id === current ? 0 : -1}
                onClick={() => setTab(id)}
                onKeyDown={(event) => {
                  const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
                  const next = COLUMNS[nth + by]
                  if (by === 0 || !next) return
                  event.preventDefault()
                  setTab(next.id)
                  document.getElementById(`${ids}-${next.id}`)?.focus()
                }}
              >
                {title}
                {id !== 'done' && <Count of={lists[id]} />}
              </button>
            ))}
          </div>
          <div className="task-column" role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-${current}`}>
            {listOf(current, COLUMNS.find(({ id }) => id === current)!.empty)}
          </div>
        </>
      ) : (
        <div className="task-columns">
          {COLUMNS.map(({ id, title, empty }) => (
            <section key={id} className={`task-column is-${id}`} aria-labelledby={`${ids}-${id}`}>
              <h2 id={`${ids}-${id}`}>
                {title}
                {' '}
                {lists[id].length > 0 && <span className="task-count">{lists[id].length}</span>}
              </h2>
              {listOf(id, empty)}
            </section>
          ))}
        </div>
      )}
      <TaskBoxes now={now} today={today} writable={writable} mayMake={noNewTask === null} onSaid={say} />
      <ContextMenu menu={menu} onClose={closeMenu} label="Actions for the task" />
    </div>
  )
}

export default TaskBoard
