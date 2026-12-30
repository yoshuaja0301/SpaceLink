/**
 * SpaceLink — Ask your notes: the conversation, and the field for the next
 * question below it. What is asked and kept is in `useAsk`; this draws it.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { askLink, askText } from '../core/aiApps'
import type { OpenedApp } from '../core/aiApps'
import { ANSWERS, UNMATCHED } from '../core/ask/saved'
import { whyNotMake } from '../core/vault/access'
import { isValidPath, normalizePath } from '../core/vault/paths'
import { basename, plainName, useAppStore } from '../state/store'
import type { ModelsState } from '../types'
import '../styles/questions.css'
import { OpenTurn, PastTurn } from './AskAnswer'
import { forgetOpen, mayAnswer, seeTip, tooLong, wasTipSeen } from './asking'
import { BrainMenu } from './brain/BrainMenu'
import type { Choice } from './brain/BrainMenu'
import { count, dayOf } from './changeWords'
import { copyText } from './copyText'
import { mayTakeFocusOnMount } from './focus'
import { nextOf, useFocusKept } from './focusKept'
import type { Gone } from './focusKept'
import { Icon } from './Icon'
import type { IconName } from './Icon'
import {
  ask,
  forgetAllConversations,
  forgetConversation,
  keepAsNotes,
  loadConversations,
  newConversation,
  openConversation,
  setPassagesOnly,
  stopAsking,
  useAsk,
} from './useAsk'
import type { AskState } from './useAsk'
import { openMeaningSettings, useAskedState } from './useMeaning'
import { useMedia } from './useMedia'
import { askModels, FRESH_MS, openModelSettings, useAskedModels } from './useModels'

const store = () => useAppStore.getState()
/** Somebody types with a finger: the keyboard covers half of the page, and comes only when it is asked for. */
const TOUCH = '(pointer: coarse)'
/** The second click of a double click on Ask comes within this many ms, and finds Stop there. */
const DOUBLE_MS = 500

/* ---- the field ------------------------------------------------------------- */

let field: HTMLTextAreaElement | null = null
/** Somebody opened this to ask, before it was there. */
let isWanted = false
/** What was typed and not asked yet, in the vault it was typed in. */
let draft = { epoch: -1, text: '' }

/** Puts the cursor into the field, now or as soon as it is there. */
export function focusField(): void {
  isWanted = true
  if (!field) return
  isWanted = false
  field.focus()
  field.select()
}

/** Where a question goes, in one line. `goesOn`: there are others before it, which go along. */
function whereTo(models: ModelsState | null | undefined, passagesOnly: boolean, goesOn: boolean): { icon: IconName; words: string } {
  const use = models?.uses.answer
  if (models === undefined) return { icon: 'shield', words: 'Nothing is sent before you ask.' }
  if (passagesOnly || !mayAnswer(models) || !use?.on) return { icon: 'shield', words: 'Nothing is sent. Only your notes are searched.' }
  if (!use.outside) return { icon: 'shield', words: `Stays in your network: ${use.service}.` }
  if (models!.limitReached) return { icon: 'globe', words: `The limit for today is reached: ${use.service} answers again tomorrow. Your notes are searched all the same.` }
  return { icon: 'globe', words: `Goes to ${use.company}: your question${goesOn ? ', the last ones before it' : ''} and up to 12 passages.` }
}

interface FieldProps {
  models: ModelsState | null | undefined
  isBusy: boolean
  /** The last question, which comes back with the arrow up. */
  last: string | undefined
  /** Whether some of those before the next one go along with it. */
  goesOn: boolean
  folder: string | null
  passagesOnly: boolean
}

function Field({ models, isBusy, last, goesOn, folder, passagesOnly }: FieldProps): JSX.Element {
  const epoch = useAppStore((state) => state.vaultEpoch)
  const ref = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState(() => (draft.epoch === epoch ? draft.text : ''))
  const sentAt = useRef(-Infinity)
  const type = (value: string): void => {
    draft = { epoch, text: value }
    setText(value)
    // The line below may have stood there for long, and the owner may have chosen another model since.
    const asked = store().adapter?.models
    if (asked) void askModels(asked, FRESH_MS)
  }
  const long = tooLong(text)
  const { icon, words } = long === null ? whereTo(models, passagesOnly, goesOn) : { icon: 'edit' as const, words: long }
  // Two panes may have an Ask each.
  const where = useId()

  useEffect(() => {
    field = ref.current
    if (isWanted || (mayTakeFocusOnMount() && window.matchMedia?.(TOUCH).matches !== true)) focusField()
    return () => {
      field = null
    }
  }, [])

  // As high as what is in it, up to where it scrolls.
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  }, [text])

  const send = (): void => {
    // One that is too long stays, and the line below says so.
    if (text.trim() === '' || long !== null) return ref.current?.focus()
    type('')
    sentAt.current = performance.now()
    void ask(text)
  }
  const stop = ({ detail }: ReactMouseEvent): void => {
    // Without a pointer it is 0, and was meant.
    if (detail > 1 || (detail === 1 && performance.now() - sentAt.current < DOUBLE_MS)) return
    stopAsking()
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter also takes over what an input method proposes.
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    } else if (event.key === 'ArrowUp' && text === '' && last !== undefined) {
      event.preventDefault()
      type(last)
    }
  }

  return (
    <form
      className="ask-dock"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      <div className="ask-field">
        {folder !== null && (
          <span className="ask-chip">
            <Icon name="folder" size={13} />
            <bdi>{basename(folder)}</bdi>
            <button type="button" aria-label={`Ask about all notes, not only "${folder}"`} title="Ask about all notes" onClick={() => newConversation()}>
              <Icon name="close" size={12} />
            </button>
          </span>
        )}
        <textarea
          ref={ref}
          rows={1}
          value={text}
          aria-label="Your question"
          aria-invalid={long !== null}
          aria-describedby={where}
          placeholder={folder === null ? 'Ask your notes' : `Ask about "${basename(folder)}"`}
          enterKeyHint="send"
          onChange={(event) => type(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {isBusy && text.trim() === '' ? (
          <button type="button" className="ask-send is-stop" aria-label="Stop" title="Stop (Esc)" onClick={stop}>
            <span aria-hidden="true" />
          </button>
        ) : (
          <button type="submit" className="ask-send" aria-label="Ask" title="Ask (Enter)" aria-disabled={text.trim() === '' || long !== null}>
            <Icon name="arrow-right" size={17} />
          </button>
        )}
      </div>
      <p className={long === null ? 'ask-where' : 'ask-where is-long'} id={where}>
        <Icon name={icon} size={13} />
        <span>
          {words}
          {models?.mayChange === true && !models.uses.answer.on && (
            <>
              {' '}
              <button type="button" className="ask-link" onClick={openModelSettings}>
                Connect a model…
              </button>
            </>
          )}
        </span>
      </p>
    </form>
  )
}

/* ---- before the first question ------------------------------------------------ */

function Start({ kept, folder, onDone }: { kept: AskState['kept']; folder: string | null; /** Hears what was done with one that was kept, in words. */ onDone(words: string): void }): JSX.Element {
  const recent = useAppStore((state) => state.recent)
  const notes = useAppStore((state) => state.notes)
  /** A few to begin with, made of what was open last. */
  const tries = useMemo(
    () =>
      recent
        .filter((path) => notes.has(path) && (folder === null || path.startsWith(`${folder}/`)))
        .slice(0, 3)
        .map((path) => `What do my notes say about ${plainName(path)}?`),
    [recent, notes, folder],
  )
  const setField = (text: string): void => {
    if (!field) return
    // As if it were typed, so that React hears of it.
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.focus()
  }
  return (
    <div className="ask-start">
      <span className="ask-mark" aria-hidden="true">
        <Icon name="ask" size={26} />
      </span>
      <h2 tabIndex={-1}>{folder === null ? 'What do you want to know?' : `What do you want to know about "${basename(folder)}"?`}</h2>
      <p>Answers come from your own notes, and every sentence shows the line it rests on. When your notes do not say, you are told so.</p>
      {tries.length > 0 && (
        <ul className="ask-tries" aria-label="Questions to begin with">
          {tries.map((text) => (
            <li key={text}>
              <button type="button" onClick={() => setField(text)}>
                {text}
              </button>
            </li>
          ))}
        </ul>
      )}
      {kept.length > 0 && (
        <section className="ask-kept" aria-label="Asked before">
          <h3>Asked before</h3>
          <ul>
            {kept.map(({ id, answers, at, folder: about }) => {
              const first = answers[0]?.question ?? ''
              const open = (): void => {
                openConversation(id)
                onDone(`Opened "${first}"`)
              }
              const forget = (): void => {
                forgetConversation(id)
                onDone(`Forgot "${first}"`)
              }
              return (
                <li key={id}>
                  <button type="button" className="ask-kept-open" onClick={open}>
                    <bdi>{first}</bdi>
                    <small>
                      {[dayOf(at), answers.length > 1 && count(answers.length, 'question'), about !== null && `in ${basename(about)}`].filter(Boolean).join(' · ')}
                    </small>
                  </button>
                  <button type="button" className="ask-kept-forget" aria-label={`Forget "${first}"`} title="Forget this" onClick={forget}>
                    <Icon name="close" size={13} />
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}

/* ---- without an answer: the ways to one ------------------------------------------ */

const APPS: readonly { app: OpenedApp; label: string }[] = [
  { app: 'claude', label: 'Ask Claude' },
  { app: 'codex', label: 'Ask ChatGPT' },
]

/** A program on this PC is opened with the question ready and not sent; no passage goes along. */
function OtherApps({ question }: { question: string }): JSX.Element {
  const isPhone = useMedia(TOUCH)
  const isOwnApp = 'isTauri' in window
  const copy = async (): Promise<void> => {
    const isDone = await copyText(askText(question))
    store().pushToast(isDone ? 'Copied.' : 'The text could not be copied. Mark it and copy it yourself.', isDone ? 'success' : 'error')
  }
  return (
    <section className="ask-apps" aria-label="Other ways to an answer">
      <p>Get an answer from an AI app you have:</p>
      <div>
        {!isPhone &&
          APPS.map(({ app, label }) =>
            isOwnApp ? (
              // The app catches this address and makes the text itself.
              <button key={app} type="button" className="btn" onClick={() => void window.open(askLink(app, question, true), '_blank', 'noopener')}>
                {label}
              </button>
            ) : (
              <a key={app} className="btn" href={askLink(app, question, false)}>
                {label}
              </a>
            ),
          )}
        <button type="button" className="btn" onClick={() => void copy()}>
          <Icon name="copy" size={14} /> Copy the question
        </button>
      </div>
      {!isPhone && <p className="ask-aside">The question goes along, and none of your notes. The app has to be connected to SpaceLink to read them. SpaceLink does not check those answers.</p>}
    </section>
  )
}

function MeaningTip(): JSX.Element | null {
  const meaning = useAppStore((state) => state.adapter?.meaning)
  const state = useAskedState(meaning)
  const [isSeen, setSeen] = useState(wasTipSeen)
  if (isSeen || state?.state !== 'off') return null
  const close = (): void => {
    seeTip()
    setSeen(true)
  }
  return (
    <div className="ask-tip">
      <p>Search by meaning is off. With it, questions find much more.{!state.mayChange && ' The owner of this server can turn it on.'}</p>
      <div>
        {state.mayChange && (
          <button type="button" className="btn" onClick={openMeaningSettings}>
            Turn it on…
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={close}>
          Not now
        </button>
      </div>
    </div>
  )
}

/* ---- the view ----------------------------------------------------------------------- */

/** What a screen reader is told: that something begins or is over, and not each sentence as it comes. */
function spoken({ open, cited }: Pick<AskState, 'open' | 'cited'>): string {
  if (!open) return ''
  const { step, start, sent, sentences, end, found, failed } = open
  switch (step) {
    case 'looking':
      return 'Looking through your notes'
    case 'asked':
      return `Reading ${count(start?.sent.length ?? sent.length, 'passage')}`
    case 'answered':
      return end?.unmatched ? UNMATCHED : end?.found === 'no' ? 'The notes do not say' : `Answer: ${count(sentences.length, 'sentence')}, ${count(cited.length, 'source')}`
    case 'found':
      return found?.close ? count(cited.length, 'passage') : 'Nothing in your notes comes close to this'
    case 'stopped':
      return 'Stopped'
    case 'failed':
      return failed?.error ?? ''
  }
}

/** Why no notes can be kept in this folder, in words; null when they can. */
function whyNotIn(folder: string): string | null {
  if (!isValidPath(folder)) return 'There can be no folder with this name.'
  const path = normalizePath(folder)
  if (path.split('/').some((name) => name.startsWith('.'))) return 'A folder whose name begins with a dot is hidden: nobody would see the notes in it.'
  if (/[:*?"<>|]/.test(path)) return 'The name of a folder cannot have one of these signs in it: : * ? " < > |'
  return whyNotMake(store().adapter, `${path}/….md`)
}

async function chooseNotes(now: string | null): Promise<void> {
  if (now !== null) return keepAsNotes(null)
  const folder = await store().askText('Keep conversations as notes', ANSWERS, {
    message: 'Each conversation becomes a note in this folder. Everybody who can read the folder can read the answers and their quotes, AI apps too. An answer stays on this device when a note was read for it that is not for everybody.',
    inputLabel: 'Folder',
    confirmLabel: 'Keep as notes',
    whyNot: whyNotIn,
  })
  if (folder !== null) keepAsNotes(normalizePath(folder))
  return undefined
}

/** Of several to be forgotten the next one, else what one reads now. */
const goesOnAt = (gone: Gone, root: HTMLElement): HTMLElement | null =>
  (gone.element.matches('.ask-kept-forget') ? nextOf(gone) : undefined) ?? root.querySelector<HTMLElement>('.ask-turn.is-open h2') ?? root.querySelector<HTMLElement>('.ask-page h2')

function Ask(): JSX.Element {
  const { open, conversation, kept, folder, passagesOnly, notesIn, cited } = useAsk()
  const adapter = useAppStore((state) => state.adapter)
  const models = useAskedModels(adapter?.models)
  const page = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  /** What was done with a conversation itself: nothing else tells it to a screen reader. */
  const [done, setDone] = useState('')
  const isBusy = open?.step === 'looking' || open?.step === 'asked'
  const past = conversation?.answers ?? []
  const isEmpty = !open && past.length === 0

  useEffect(loadConversations, [])
  useFocusKept(root, '.ask-kept', goesOnAt)

  // A new question comes to the top, and the answer grows below it.
  const id = open?.id
  useEffect(() => {
    if (id !== undefined) page.current?.querySelector('.is-open')?.scrollIntoView?.({ block: 'start' })
  }, [id])

  const use = models?.uses.answer
  const hasModel = mayAnswer(models)
  const forget = (): void => {
    forgetOpen()
    setDone('Forgot this conversation')
  }
  const choices: Choice[] = [
    ...(hasModel ? [{ id: 'passages', label: 'Passages only', hint: 'Search the notes, and ask no model.', on: passagesOnly, run: () => setPassagesOnly(!passagesOnly) }] : []),
    {
      id: 'notes',
      label: notesIn === null ? 'Keep conversations as notes…' : `Keep conversations as notes in "${notesIn}"`,
      hint: notesIn === null ? 'They are kept on this device alone now.' : 'Off: on this device alone.',
      ...(notesIn === null ? {} : { on: true }),
      run: () => void chooseNotes(notesIn),
    },
    ...(models?.mayChange ? [{ id: 'models', label: 'AI models…', run: openModelSettings }] : []),
    ...(isEmpty ? [] : [{ id: 'forget', label: 'Forget this conversation', run: forget }]),
    ...(kept.length > 0
      ? [
          {
            id: 'forget-all',
            label: 'Forget all conversations…',
            run: () =>
              void store()
                .askConfirm('Forget all conversations?', { message: 'All questions and answers kept on this device for this vault are deleted. Notes stay.', confirmLabel: 'Forget all', danger: true })
                .then((isSure) => {
                  if (!isSure) return
                  forgetAllConversations()
                  setDone('Forgot all conversations')
                }),
          },
        ]
      : []),
  ]

  return (
    <div
      ref={root}
      className="ask"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !isBusy || event.nativeEvent.isComposing) return
        event.preventDefault()
        stopAsking()
      }}
    >
      <header className="ask-head">
        <h1>Ask your notes</h1>
        {!isEmpty && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              newConversation(folder)
              setDone('')
              focusField()
            }}
          >
            <Icon name="plus" size={14} /> New
          </button>
        )}
        <BrainMenu look="ask" label="Ask your notes" choices={choices} />
      </header>
      <div ref={page} className="ask-page" tabIndex={-1}>
        <div className={isEmpty ? 'ask-column is-empty' : 'ask-column'}>
          {isEmpty && <Start kept={kept} folder={folder} onDone={setDone} />}
          {past.map((answer, at) => (
            <PastTurn key={`${conversation!.id}-${at}`} answer={answer} isLast={!open && at === past.length - 1} />
          ))}
          {open && (
            <OpenTurn
              key={open.id}
              open={open}
              reads={use?.on ? use.service : 'The model'}
              mayAsk={hasModel && !passagesOnly}
              extra={
                <>
                  <OtherApps question={open.question} />
                  <MeaningTip />
                </>
              }
            />
          )}
        </div>
      </div>
      <Field models={adapter?.models ? models : null} isBusy={isBusy} last={open?.question ?? past.at(-1)?.question} goesOn={past.some(({ outside }) => outside) || open?.start?.outside === true} folder={folder} passagesOnly={passagesOnly} />
      <span className="ask-spoken" role="status">
        {spoken({ open, cited }) || done}
      </span>
    </div>
  )
}

export default function AskView(): JSX.Element {
  // Another vault, another conversation.
  const epoch = useAppStore((state) => state.vaultEpoch)
  return <Ask key={epoch} />
}
