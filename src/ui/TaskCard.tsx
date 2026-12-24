/**
 * SpaceLink — one task on the board: what it is, how it stands, and, where it
 * waits for the person, the field for what they have to say.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { memo, useId } from 'react'

import { isForPerson } from '../core/tasks'
import type { Card } from '../core/tasks'
import { useAppStore } from '../state/store'
import { count } from './changeWords'
import { Icon } from './Icon'
import { setDraft } from './taskDrafts'
import { dayIn, dueWords, momentWords, whoIs } from './taskWords'

export interface CardActions {
  open(card: Card): void
  menu(card: Card, at: { clientX: number; clientY: number }): void
  answer(card: Card, text: string): void
  finish(card: Card, result: string): void
  /** Puts the field for the result away; what is in it stays for the next time. */
  leaveFinish(card: Card): void
  openProject(name: string): void
}

interface TaskCardProps {
  card: Card
  me: string
  /** Midnight of today: the words for days are about it. */
  today: number
  writable: boolean
  /** The rules keep the person from changing this one, in a vault that can be changed. */
  locked: boolean
  /** The one card the Tab key stops at. */
  active: boolean
  /** Whether the project leads to a note. */
  projectNote: boolean
  finishing: boolean
  answer: string
  result: string
  actions: CardActions
}

/** Typed text with its buttons. Enter is a new line, as answers may be long; with Ctrl or Cmd it sends. */
function Say(props: {
  label: string
  button: string
  text: string
  tabIndex: number
  mayBeEmpty?: boolean
  field: string
  onText(text: string): void
  onSend(text: string): void
  onLeave?(): void
  leave?: string
}): JSX.Element {
  const { label, button, text, tabIndex, mayBeEmpty, field, onText, onSend, onLeave, leave } = props
  const id = useId()
  const ready = mayBeEmpty || text.trim() !== ''
  return (
    <div className="task-say">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        className="input"
        data-field={field}
        rows={2}
        value={text}
        tabIndex={tabIndex}
        onChange={(event) => onText(event.target.value)}
        onKeyDown={(event: ReactKeyboardEvent) => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
          event.preventDefault()
          if (ready) onSend(text)
        }}
      />
      <div className="task-say-buttons">
        {onLeave && (
          <button type="button" className="btn btn-ghost" tabIndex={tabIndex} onClick={onLeave}>
            {leave}
          </button>
        )}
        {/* Not `disabled`: the focus would be lost from a button that had it. */}
        <button type="button" className="btn btn-primary" tabIndex={tabIndex} aria-disabled={!ready} onClick={() => ready && onSend(text)}>
          {button}
        </button>
      </div>
    </div>
  )
}

/** Who has it, or who may take it. */
function Who({ card, me, today }: Pick<TaskCardProps, 'card' | 'me' | 'today'>): JSX.Element | null {
  const { status, owner, claimedBy, claimedUntil, done } = card.task
  if (status === 'done' || status === 'cancelled') {
    const day = done === null ? '' : ` ${dayIn(done, today)}`
    return (
      <span>
        {status}
        {day}
        {status === 'done' && claimedBy !== null && ` by ${whoIs(claimedBy, me)}`}
      </span>
    )
  }
  if (status === 'doing') {
    const until =
      claimedUntil === null
        ? ''
        : claimedUntil === 0
          ? ', claim ended'
          : `, ${card.claimEnded ? 'claim ended' : 'until'} ${momentWords(claimedUntil, today)}`
    return (
      <span className={card.claimEnded ? 'task-stopped' : 'task-at-it'}>
        <b>{whoIs(claimedBy, me)}</b>
        {until}
      </span>
    )
  }
  if (owner === null) return null
  return <span>for {isForPerson(owner, me) ? 'you' : owner}</span>
}

function View(props: TaskCardProps): JSX.Element {
  const { card, me, today, writable, locked, active, projectNote, finishing, answer, result, actions } = props
  const { task } = card
  const { path, title, status, question } = task
  const tabIndex = active ? 0 : -1
  const open = status !== 'done' && status !== 'cancelled'
  const waiting = status === 'waiting'
  const type = (kind: 'answer' | 'result') => (text: string) => setDraft(path, title, kind, text)
  const onMenu = (event: ReactMouseEvent): void => {
    // In a field the browser's own menu has what is needed: paste, spelling.
    if (!writable || (event.target as HTMLElement).closest('textarea')) return
    event.preventDefault()
    actions.menu(card, event)
  }
  return (
    <li className={`task-card is-${status}${card.overdue ? ' is-overdue' : ''}`} data-card={path} onContextMenu={onMenu}>
      <div className="task-top">
        <button type="button" className="task-title" tabIndex={tabIndex} onClick={() => actions.open(card)}>
          {title}
        </button>
        {writable && (
          <button
            type="button"
            className="btn btn-ghost task-more"
            tabIndex={tabIndex}
            aria-label={`More actions for "${title}"`}
            aria-haspopup="menu"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect()
              actions.menu(card, { clientX: box.left, clientY: box.bottom })
            }}
          >
            <Icon name="more" size={16} />
          </button>
        )}
      </div>
      {(task.project !== null || task.due !== null || task.priority !== 'normal') && (
        <p className="task-line">
          {task.project !== null &&
            (projectNote ? (
              <button type="button" className="task-project" tabIndex={tabIndex} onClick={() => actions.openProject(task.project!)}>
                {task.project}
              </button>
            ) : (
              <span>{task.project}</span>
            ))}
          {card.overdue && <strong className="task-overdue">overdue</strong>}
          {task.due !== null && <span>{dueWords(task.due, today)}</span>}
          {task.priority !== 'normal' && <span className={task.priority === 'high' ? 'task-high' : undefined}>{task.priority}</span>}
        </p>
      )}
      <p className="task-line">
        {!waiting && <Who card={card} me={me} today={today} />}
        {card.cycle !== null ? (
          <span className="task-stopped">waits for itself: {card.cycle.map((one) => `"${one}"`).join(', ')}</span>
        ) : (
          card.blockedBy.map((one) => (
            <span key={one.path} className="task-stopped">
              waits for "{one.title}"{one.status === 'cancelled' ? ', which was cancelled' : ''}
            </span>
          ))
        )}
        {card.lostNeeds.map((name) => (
          <span key={name}>needs "{name}", which is no task</span>
        ))}
        {task.steps.all > 0 && (
          <span>
            {task.steps.done} of {count(task.steps.all, 'step')}
          </span>
        )}
        {card.openParts.length > 0 && <span>{count(card.openParts.length, 'open part')}</span>}
      </p>
      {waiting && (
        <div className="task-question">
          <p className="task-asks">{question ? `${whoIs(question.by, me)} asks` : 'Waits for your answer'}</p>
          {question && <p className="task-asked">{question.text}</p>}
        </div>
      )}
      {writable && (waiting || answer !== '') && (
        <>
          {!waiting && <p className="task-line">It does not wait for an answer any more. What you typed is still here.</p>}
          <Say
            label="Your answer"
            button="Send answer"
            field="answer"
            text={answer}
            tabIndex={tabIndex}
            onText={type('answer')}
            onSend={(text) => actions.answer(card, text)}
            onLeave={waiting ? undefined : () => type('answer')('')}
            leave="Discard"
          />
        </>
      )}
      {locked && (waiting || answer !== '' || result !== '') && <p className="task-line">You can read this task but not change it.</p>}
      {locked && answer !== '' && (
        <Kept label="Your answer" says="This is what you typed as your answer:" text={answer} tabIndex={tabIndex} onDiscard={() => type('answer')('')} />
      )}
      {locked && result !== '' && (
        <Kept label="What came of it" says="This is what you typed as the result:" text={result} tabIndex={tabIndex} onDiscard={() => type('result')('')} />
      )}
      {writable && finishing && open && (
        <Say
          label="What came of it?"
          button="Mark as done"
          field="result"
          mayBeEmpty
          text={result}
          tabIndex={tabIndex}
          onText={type('result')}
          onSend={(text) => actions.finish(card, text)}
          onLeave={() => actions.leaveFinish(card)}
          leave="Cancel"
        />
      )}
    </li>
  )
}

/** The cards are made anew with every change of the vault; most say what they said. */
export const TaskCard = memo(View, (a, b) => {
  const standing = ({ overdue, claimEnded, blockedBy, lostNeeds, openParts, cycle }: Card): string =>
    JSON.stringify([overdue, claimEnded, blockedBy, lostNeeds, openParts, cycle])
  const keys = Object.keys(b) as (keyof TaskCardProps)[]
  return (
    keys.every((key) => key === 'card' || a[key] === b[key]) &&
    (a.card === b.card || (a.card.task === b.card.task && a.card.column === b.card.column && standing(a.card) === standing(b.card)))
  )
})

/** What was typed and can be sent nowhere: nothing can be done with it here, but it is not thrown away. */
function Kept(props: { label: string; says: string; text: string; tabIndex?: number; onDiscard(): void }): JSX.Element {
  const { label, says, text, tabIndex, onDiscard } = props
  const copy = (): void => {
    const { pushToast } = useAppStore.getState()
    const failed = (): void => pushToast('Could not copy it. Select the text and copy it yourself.', 'error')
    if (!navigator.clipboard) return failed()
    void navigator.clipboard.writeText(text).then(() => pushToast('Copied.', 'success'), failed)
  }
  return (
    <section className="task-lost" aria-label={label}>
      <p>{says}</p>
      <blockquote>{text}</blockquote>
      <button type="button" className="btn" tabIndex={tabIndex} onClick={copy}>
        Copy
      </button>
      <button type="button" className="btn btn-ghost" tabIndex={tabIndex} onClick={onDiscard}>
        Discard
      </button>
    </section>
  )
}

/** What was typed about a task that is gone. */
export function LostDraft({ title, text, onDiscard }: { title: string; text: string; onDiscard(): void }): JSX.Element {
  const says = `"${title}" is not there any more. This is what you typed for it:`
  return <Kept label={`What you typed for "${title}"`} says={says} text={text} onDiscard={onDiscard} />
}
