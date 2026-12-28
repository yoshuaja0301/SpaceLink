/**
 * SpaceLink — one suggestion of an AI: what it would change, and the buttons
 * that accept it, all of it or in part, or turn it down. What has to be asked
 * before that is asked here, beside the difference it is about.
 */
import type { JSX } from 'react'
import { useEffect, useId, useRef, useState } from 'react'

import { countLines, endedLike } from '../core/history/diff'
import { mergedText, textIn } from '../core/history/merge'
import { isImageAttachment } from '../core/vault/attachments'
import { isMarkdown } from '../core/vault/paths'
import { dirname, reasonOf, useAppStore } from '../state/store'
import type { Proposal, VaultHistory } from '../types'
import { MOST_SHOWN, Names, Places, Reason } from './ChangeDetail'
import { LineCounts, Who } from './ChangeRow'
import { DiffView } from './DiffView'
import { Icon } from './Icon'
import { Modal } from './Modal'
import { copyText } from './copyText'
import { count, nameOf, stretchOf, whoOf } from './changeWords'
import {
  accept,
  keepOwnText,
  keepReason,
  ownTextOf,
  reasonFor,
  reject,
  sayAccepted,
  sayRejected,
  sidesOf,
  textToEdit,
  wantsTo,
  whyNotMine,
} from './suggestions'
import type { OwnText, Present, Reply, Sides, Verdict, Wish } from './suggestions'
import { bytesOf, saveTyping } from './undo'
import { pictureUrl } from './useRenderContext'
import { drop, lookAgain } from './waiting'

const store = () => useAppStore.getState()
const kindOf = (path: string): string => (isMarkdown(path) ? 'note' : 'file')

/* ---- the reason --------------------------------------------------------- */

/** Asks why. What is typed is kept until it was sent, so that an offline moment costs nothing. */
export function RejectDialog({
  about,
  title,
  yes,
  onReject,
  onClose,
}: {
  /** What the reason is kept for. */
  about: string
  title: string
  yes: string
  /** Says why it was not done, or nothing when it was. */
  onReject(reason: string): Promise<string | undefined>
  onClose(): void
}): JSX.Element {
  const [reason, setReason] = useState(() => reasonFor(about))
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const field = useId()
  const send = async (): Promise<void> => {
    setBusy(true)
    const message = await onReject(reason)
    setBusy(false)
    if (message !== undefined) return setProblem(message)
    keepReason(about, '')
    onClose()
  }
  return (
    <Modal open title={title} onClose={onClose} width={460}>
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy) void send()
        }}
      >
        <label className="dialog-field" htmlFor={field}>
          <span>Why? The AI will be told.</span>
          <textarea
            id={field}
            className="input"
            rows={3}
            // As much as the server takes.
            maxLength={500}
            autoFocus
            placeholder="You can leave this empty"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value)
              keepReason(about, event.target.value)
            }}
          />
        </label>
        {problem !== undefined && (
          <p className="changes-note" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-danger" disabled={busy}>
            {yes}
          </button>
        </div>
      </form>
    </Modal>
  )
}

/* ---- what is shown ------------------------------------------------------ */

type Shown = ({ sides: Sides; raw: string } | { held: string } | { picture: string } | { message: string }) & {
  /** The note is not what it was when this was suggested. */
  changed: boolean
  /** The version of the file to rename that is shown. */
  hash?: string
}

/** What a file holds that would be renamed: the names say nothing of what would come to the new one. */
async function heldBy({ path, base }: Proposal, { data, hash }: Present): Promise<Shown> {
  const about = { hash, changed: hash !== base }
  // By its new name, which is what it would be opened as.
  if (isImageAttachment({ name: path })) return { picture: await pictureUrl(data, path), ...about }
  if (data.size > MOST_SHOWN) return { message: 'This file is too big to show here what it holds.', ...about }
  const held = textIn(await bytesOf(data))
  return held === null ? { message: 'This is not a text, so what it holds cannot be shown here.', ...about } : { held, ...about }
}

async function shownOf(history: VaultHistory, proposal: Proposal): Promise<Shown> {
  const { id, action, path, from, base } = proposal
  if (action === 'rename') {
    // What the reader typed in it a moment ago is part of what they agree to.
    await saveTyping(from!)
    const there = await history.present(from!)
    return there ? heldBy(proposal, there) : { message: `"${nameOf(from!)}" is not there any more.`, changed: false }
  }
  const present = await history.present(path)
  const changed = action !== 'create' && present !== null && present.hash !== base
  const blobs = await Promise.all([
    action === 'create' ? null : history.proposalText!(id, 'base'),
    action === 'remove' ? null : history.proposalText!(id, 'after'),
  ])
  const [old, after] = blobs
  if (isImageAttachment({ name: path }) && (after ?? old)) return { picture: await pictureUrl((after ?? old)!, path), changed }
  if (Math.max(old?.size ?? 0, after?.size ?? 0) > MOST_SHOWN) return { message: 'This file is too big to show here what would change in it.', changed }
  const [before, text] = await Promise.all(blobs.map(async (blob) => (blob === null ? '' : textIn(await bytesOf(blob)))))
  if (typeof before !== 'string' || typeof text !== 'string') {
    return { message: 'This is not a text, so what would change in it cannot be shown line by line.', changed }
  }
  return { sides: sidesOf(before, text), raw: text, changed }
}

/** Null while it is fetched. `newer`: what the file to rename holds since. */
function useShown(history: VaultHistory, proposal: Proposal, newer: Present | undefined): Shown | null {
  const [shown, setShown] = useState<Shown | null>(null)
  useEffect(() => {
    let over = false
    let picture: string | undefined
    const letGo = (): void => {
      // The `data:` address of an SVG holds nothing.
      if (picture?.startsWith('blob:')) URL.revokeObjectURL(picture)
    }
    const { adapter } = store()
    void (newer ? heldBy(proposal, newer) : shownOf(history, proposal))
      .catch((error: unknown): Shown => ({ message: reasonOf(error, adapter!, 'see'), changed: false }))
      .then((is) => {
        if ('picture' in is) picture = is.picture
        if (!over) setShown(is)
        else letGo()
      })
    return () => {
      over = true
      letGo()
    }
    // What is suggested never changes, so its id says all of it.
  }, [history, proposal.id, newer])
  return shown
}

/* ---- the questions ------------------------------------------------------ */

interface Asked {
  verdict: Verdict
  /** What the answer is for: the change itself, or the text to write in first. */
  toEdit: boolean
}

function Question({
  proposal,
  asked: { verdict, toEdit },
  own,
  onReply,
  onPutAway,
  onCopy,
  onCancel,
}: {
  proposal: Proposal
  asked: Asked
  /** It is about the reader's own text by now. */
  own: boolean
  onReply(reply: Reply): void
  onPutAway(): void
  onCopy: (() => void) | undefined
  onCancel(): void
}): JSX.Element | null {
  const { action, path, from, actor } = proposal
  const name = `"${nameOf(action === 'rename' ? from! : path)}"`
  const box = (label: string, text: string, buttons: JSX.Element): JSX.Element => (
    <section className="change-question" aria-label={label}>
      <p>{text}</p>
      <div className="change-buttons">{buttons}</div>
    </section>
  )
  const button = (label: string, onClick: () => void, look = ''): JSX.Element => (
    <button type="button" className={`btn ${look}`} onClick={onClick}>
      {label}
    </button>
  )
  switch (verdict.is) {
    case 'places':
      return (
        <Places
          merge={verdict.merge}
          words={{
            about:
              action === 'create' && !own
                ? `There is a ${kindOf(path)} called ${name} already, and it says something else`
                : 'The same lines were changed after this was suggested',
            other: own ? 'Use your text' : 'Use the suggestion',
            yes: toEdit ? 'Edit with these choices' : 'Accept with these choices',
          }}
          whyNot={(theirs) =>
            mergedText(verdict.merge, theirs) === verdict.now ? 'With these choices nothing of the suggestion is left. Reject it instead.' : undefined
          }
          onAnswer={(theirs) => onReply({ to: 'places', merge: verdict.merge, theirs })}
          onCancel={onCancel}
        />
      )
    case 'later':
      if (action === 'rename') {
        return box(
          'Before this is accepted',
          `${name} was changed while you looked at it. What it holds now is shown below.`,
          <>
            {button('Accept it as it is now', () => onReply({ to: 'later', hash: verdict.hash }), 'btn-primary')}
            {button('Cancel', onCancel)}
          </>,
        )
      }
      return box(
        'Before this is accepted',
        `${name} was changed after ${whoOf(actor)} suggested this.`,
        <>
          {action === 'remove'
            ? button('Delete it', () => onReply({ to: 'later', hash: verdict.hash }), 'btn-danger')
            : button('Use the suggested one', () => onReply({ to: 'later', hash: verdict.hash }), 'btn-primary')}
          {button('Keep it', onCancel)}
        </>,
      )
    case 'gone':
      return box(
        'Before this is accepted',
        `${name} is not there any more.`,
        <>
          {action === 'edit' ? button('Make it again', () => onReply({ to: 'gone' }), 'btn-primary') : button('Put the suggestion away', onPutAway, 'btn-primary')}
          {button('Cancel', onCancel)}
        </>,
      )
    case 'renamed':
      return box(
        'Why this is not accepted',
        `${name} was renamed to "${nameOf(verdict.path)}" after this was suggested, so it cannot be accepted any more.`,
        <>
          {onCopy && button(own ? 'Copy your text' : 'Copy the suggested text', onCopy, 'btn-primary')}
          {button('OK', onCancel)}
        </>,
      )
    case 'taken':
      return box(
        'Why this is not accepted',
        `There is another ${kindOf(path)} called "${nameOf(path)}" now. Rename or move it first.`,
        button('OK', onCancel),
      )
    case 'stuck':
      return box('Why this is not accepted', verdict.message, button('OK', onCancel))
    default:
      return null
  }
}

/* ---- the suggestion ----------------------------------------------------- */

export interface ProposalViewProps {
  history: VaultHistory
  proposal: Proposal
  /** Nobody has decided on it yet, as far as this window knows. */
  waits: boolean
  onBack(): void
  /** It is settled, and there is nothing more to see. */
  onDone(): void
}

export async function copy(text: string): Promise<void> {
  if (await copyText(text)) store().pushToast('Copied.', 'success')
  else store().pushToast('Could not copy. Select the text and copy it by hand.', 'error')
}

const HOLDS = 'What it holds now'

/** A text as a field gives it back: with every line ended alike. */
const inField = (text: string): string => text.replace(/\r\n?/g, '\n')

/** Mounted anew for each suggestion (`key`). */
export function ProposalView({ history, proposal, waits, onBack, onDone }: ProposalViewProps): JSX.Element {
  const { id, action, path, from, actor } = proposal
  const [newer, setNewer] = useState<Present>()
  const shown = useShown(history, proposal, newer)
  /** The parts that are left out. */
  const [without, setWithout] = useState<ReadonlySet<number>>(new Set())
  const [asked, setAsked] = useState<Asked | null>(null)
  const [busy, setBusy] = useState(false)
  const [own, setOwn] = useState<OwnText | null>(() => ownTextOf(id) ?? null)
  const [rejecting, setRejecting] = useState(false)
  const heading = useRef<HTMLHeadingElement | null>(null)
  const question = useRef<HTMLDivElement | null>(null)
  const field = useRef<HTMLTextAreaElement | null>(null)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  // The keyboard goes along with what was opened.
  useEffect(() => heading.current?.focus({ preventScroll: true }), [])
  // Nobody is asked about a text that is not on the screen yet.
  const asking = asked?.verdict.is === 'later' && action === 'rename' && shown?.hash !== asked.verdict.hash ? null : asked
  // What is asked may be below a long difference: it is brought into view and read out.
  useEffect(() => {
    if (asking) question.current?.focus()
  }, [asking])

  // Drawn again when the reader may change other notes than before.
  useAppStore((state) => state.accessEpoch)
  const sides = shown && 'sides' in shown ? shown.sides : null
  const total = action === 'edit' && sides ? sides.hunks.length : 0
  const used = total - without.size
  const refusal = whyNotMine(proposal)
  const typed = own !== null && own.text !== inField(own.made)
  const canEdit = (action === 'edit' || action === 'create') && sides !== null

  const wish = (): Wish => {
    if (own) return { own: { from: own.from, text: endedLike(own.made, own.text) } }
    if (without.size === 0) return {}
    return { parts: new Set(Array.from({ length: total }, (_, part) => part).filter((part) => !without.has(part))) }
  }
  const settled = (): void => {
    drop(id)
    void lookAgain()
  }

  const send = async (reply?: Reply): Promise<void> => {
    // A yes to a rename is one to the text that is on the screen, or to none.
    if (action === 'rename') reply ??= { to: 'later', hash: shown?.hash ?? '' }
    setBusy(true)
    const verdict = await accept(history, proposal, wish(), reply)
    sayAccepted(proposal, verdict)
    // What was typed while it was on its way is in no note, so it stays.
    if (verdict.is === 'accepted' && ownTextOf(id)?.text === own?.text) keepOwnText(id, null)
    const decided = verdict.is === 'accepted' || verdict.is === 'settled'
    if (decided) settled()
    if (!live.current) return
    setBusy(false)
    if (decided && ownTextOf(id) === undefined) return onDone()
    if (verdict.is === 'later') setNewer(verdict.now)
    setAsked(decided || (verdict.is === 'stuck' && verdict.said) ? null : { verdict, toEdit: false })
  }
  const edit = async (reply?: Reply): Promise<void> => {
    setBusy(true)
    const got = await textToEdit(history, proposal, wish(), reply)
    if (!live.current) return
    setBusy(false)
    if (got.is !== 'text') return setAsked({ verdict: got, toEdit: true })
    setAsked(null)
    setOwn({ path, from: got.from, made: got.text, text: inField(got.text) })
    requestAnimationFrame(() => field.current?.focus())
  }
  const type = (text: string): void => {
    if (!own) return
    const next = { ...own, text }
    setOwn(next)
    keepOwnText(id, text === inField(own.made) ? null : next)
  }
  const leave = async (): Promise<void> => {
    if (typed) {
      const message = waits ? 'The suggestion goes on waiting.' : undefined
      if (!(await store().askConfirm('Throw away what you typed?', { message, confirmLabel: 'Throw away', danger: true }))) return
    }
    keepOwnText(id, null)
    if (!live.current) return
    if (!waits) return onDone()
    setOwn(null)
    setAsked(null)
    requestAnimationFrame(() => heading.current?.focus())
  }
  const turnDown = async (reason: string): Promise<string | undefined> => {
    const came = await reject(history, proposal, reason)
    if ('message' in came) return came.message
    if (came.settled === undefined) sayRejected(proposal)
    else store().pushToast(came.settled, 'info')
    settled()
    // Their own text has nowhere to go any more, but it is theirs.
    if (live.current && ownTextOf(id) === undefined) onDone()
    return undefined
  }
  const putAway = async (): Promise<void> => {
    setBusy(true)
    const message = await turnDown('It is not there any more.')
    if (!live.current) return
    setBusy(false)
    if (message !== undefined) setAsked({ verdict: { is: 'stuck', message }, toEdit: false })
  }

  const toggle = (part: number): void =>
    setWithout((now) => {
      const next = new Set(now)
      if (!next.delete(part)) next.add(part)
      return next
    })

  const folder = dirname(path)
  const suggestion = shown && 'raw' in shown && action !== 'remove' ? shown.raw : undefined
  const blocked = busy || !waits || refusal !== undefined
  const why = waits ? refusal : 'This suggestion is decided on, so it is not waiting any more.'
  const openable = action === 'create' ? null : action === 'rename' ? from! : path

  return (
    <article className="change-detail">
      <button type="button" className="btn change-back" onClick={onBack}>
        <Icon name="arrow-left" size={14} /> Back
      </button>
      <header>
        <h2 ref={heading} tabIndex={-1}>
          {nameOf(path)}
        </h2>
        {folder !== '' && <p className="change-path">{folder}</p>}
        <p className="change-about">
          <Who actor={actor} />
          {actor.device && <span> on {actor.device}</span>} <span>· {stretchOf(proposal.time, proposal.time)}</span>
        </p>
        <p className="change-about">
          {wantsTo(proposal)}
          {sides && (
            <>
              {' · '}
              <LineCounts counts={countLines(sides.hunks)} />
            </>
          )}
        </p>
        <Reason why={proposal.why} />
        {shown?.changed && own === null && (
          <p className="changes-note">
            The {kindOf(path)} was changed after this was suggested.{' '}
            {action === 'rename' ? 'Below is what it holds now.' : action === 'remove' || !sides ? 'You are asked before that is lost.' : 'What was written since stays.'}
          </p>
        )}
      </header>

      <div className="change-buttons">
        <button
          type="button"
          className="btn btn-primary"
          disabled={blocked || (shown === null && own === null) || (own === null && total > 0 && used === 0)}
          aria-describedby={why === undefined ? undefined : 'change-why'}
          onClick={() => void send()}
        >
          {own !== null || without.size === 0 ? 'Accept' : `Accept ${used} of ${count(total, 'part')}`}
        </button>
        {own !== null ? (
          <button type="button" className="btn" disabled={busy} onClick={() => void leave()}>
            Cancel
          </button>
        ) : (
          canEdit && (
            <button type="button" className="btn" disabled={blocked || (total > 0 && used === 0)} onClick={() => void edit()}>
              Edit first
            </button>
          )
        )}
        <button type="button" className="btn" disabled={blocked} onClick={() => setRejecting(true)}>
          Reject…
        </button>
        {own !== null && !waits && (
          <button type="button" className="btn" onClick={() => void copy(own.text)}>
            Copy your text
          </button>
        )}
        {openable !== null && own === null && (
          <button type="button" className="btn" onClick={() => store().openFile(openable)}>
            Open {kindOf(openable)}
          </button>
        )}
      </div>
      {/* The title of a button is not seen on a phone. */}
      {why !== undefined && (
        <p className="changes-note" id="change-why" role="status">
          {why}
        </p>
      )}

      {asking && (
        <div ref={question} tabIndex={-1} role="alert" className="change-asked">
          <Question
            proposal={proposal}
            asked={asking}
            own={own !== null}
            onReply={(reply) => {
              // The answer before is on its way still.
              if (!busy) void (asking.toEdit ? edit(reply) : send(reply))
            }}
            onPutAway={() => void putAway()}
            onCopy={own ? () => void copy(own.text) : suggestion === undefined ? undefined : () => void copy(suggestion)}
            onCancel={() => setAsked(null)}
          />
        </div>
      )}

      {action === 'rename' && (
        <>
          <Names from={from} to={path} label="What would change" />
          {shown && ('held' in shown || 'picture' in shown) && <h3 className="change-holds">{HOLDS}</h3>}
        </>
      )}
      {own !== null ? (
        <textarea
          ref={field}
          className="input change-own"
          aria-label="The text to accept"
          spellCheck={false}
          value={own.text}
          onChange={(event) => type(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            void leave()
          }}
        />
      ) : shown === null ? (
        <p className="changes-note" role="status">
          Loading the suggestion…
        </p>
      ) : 'message' in shown ? (
        <p className="changes-note">{shown.message}</p>
      ) : 'picture' in shown ? (
        <figure className="change-picture">
          <img
            src={shown.picture}
            alt={
              action === 'remove'
                ? `${nameOf(path)}, which would be deleted`
                : action === 'rename'
                  ? `${nameOf(from!)}, as it is now`
                  : `${nameOf(path)}, as it was suggested`
            }
          />
        </figure>
      ) : 'held' in shown ? (
        <DiffView before={null} after={shown.held} label={HOLDS} />
      ) : (
        <DiffView
          before={shown.sides.base}
          // Where only the line endings differ, that is what is to be said.
          after={shown.sides.hunks.length === 0 ? shown.raw : shown.sides.after}
          label="What would change"
          // One box alone would say no more than the button does.
          parts={total > 1 ? { chosen: new Set(shown.sides.hunks.map((_, part) => part).filter((part) => !without.has(part))), onToggle: toggle } : undefined}
        />
      )}

      {rejecting && (
        <RejectDialog
          about={id}
          title={`Reject ${whoOf(actor)}'s change to "${nameOf(path)}"?`}
          yes="Reject"
          onReject={turnDown}
          onClose={() => setRejecting(false)}
        />
      )}
    </article>
  )
}

export default ProposalView
