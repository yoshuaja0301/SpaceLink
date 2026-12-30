/**
 * SpaceLink — the AI models of the server, in the settings: which one answers,
 * what it may be sent, who may ask it and how much of it a day. Its owner sets
 * this; everybody else is told in a sentence.
 */
import type { JSX } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { useAppStore } from '../state/store'
import type { ModelConnection, ModelKind, ModelList, ModelTried, ModelsState, ModelsUsed, NotePath, VaultModels } from '../types'
import '../styles/models.css'
import { clockOf, count, dayOf } from './changeWords'
import { nextOf, useFocusKept } from './focusKept'
import type { Gone } from './focusKept'
import { Icon } from './Icon'
import { heldForNothing } from './keptFolders'
import { Choose, Connect, KeyField, Problem, TurnOn, WindowField, problemOf, runsOver } from './ModelSetup'
import type { Owned } from './ModelSetup'
import { Row } from './settings/parts'
import { askModels, learnModels, refusalOf, takeWanted, useAskedModels } from './useModels'

/** What a day may be limited to, in what the services count. */
const LIMITS = [100_000, 300_000, 1_000_000, 3_000_000]

const number = (value: number): string => value.toLocaleString('en')

type Step = { at: 'choose' } | { at: 'connect'; kind: ModelKind } | { at: 'turn on'; connection: ModelConnection; list: ModelList | null }

/** Does one thing at a time, as each begins with what the server says now, and says what went wrong. */
function useWork(models: VaultModels): { problem: string | null; isBusy: boolean; run(work: () => Promise<ModelsState | null>): Promise<boolean> } {
  const [problem, setProblem] = useState<string | null>(null)
  const [isBusy, setBusy] = useState(false)
  return {
    problem,
    isBusy,
    async run(work) {
      if (isBusy) return false
      setBusy(true)
      setProblem(null)
      try {
        const state = await work()
        if (state) learnModels(models, state)
        return true
      } catch (error) {
        setProblem(problemOf(error))
        // It may have been done all the same, or by somebody else.
        void askModels(models)
        return false
      } finally {
        setBusy(false)
      }
    },
  }
}

/* ---- whether it is on ------------------------------------------------------------ */

function wordsOfTry({ ms, window }: ModelTried): { words: string; isGood: boolean } {
  if (window?.holds === false) {
    return { words: 'This program reads only the end of what it is sent. In Ollama, raise "Context length" under Settings, or choose a smaller number here.', isGood: false }
  }
  return { words: ms === undefined ? 'It works.' : `It works. It took ${ms < 1000 ? 'less than a second' : `${(ms / 1000).toFixed(1)} seconds`}.`, isGood: true }
}

/** The connections answers may come over: one, unless there are two to the same service and the server does not say which it is. */
export function usedBy({ uses: { answer }, connections }: Owned): ModelConnection[] {
  const own = answer.on ? connections.find(({ id }) => id === answer.connection) : undefined
  return own ? [own] : connections.filter((one) => runsOver(one, answer))
}

function Status({ models, state, onStep }: { models: VaultModels; state: Owned; onStep(step: Step): void }): JSX.Element {
  const { problem, isBusy, run } = useWork(models)
  const [tried, setTried] = useState<ReturnType<typeof wordsOfTry> | null>(null)
  const [isTrying, setTrying] = useState(false)
  const { answer } = state.uses
  const [first] = state.connections
  const used = usedBy(state)

  const attempt = async (): Promise<void> => {
    if (!answer.on || used.length === 0) return
    setTried(null)
    setTrying(true)
    await run(async () => {
      let words: ReturnType<typeof wordsOfTry> | null = null
      for (const { id, name } of used) {
        try {
          const one = wordsOfTry(await models.attempt({ connection: id, model: answer.model, use: 'answer' }))
          if (words?.isGood !== false) words = one
        } catch (error) {
          const refused = used.length > 1 ? refusalOf(error) : null
          throw refused ? Object.assign(refused, { message: `${name}: ${refused.message} Answers may come over this connection. Choose the one that works under "Another model".` }) : error
        }
      }
      setTried(words)
      return null
    })
    setTrying(false)
  }

  if (!answer.on) {
    return (
      <div className="model-status">
        <p className="model-state">
          <Icon name="shield" size={18} />
          <b>Off. Nothing leaves this server.</b>
        </p>
        <p>
          {first
            ? `${first.name} is connected, and is not asked anything.`
            : 'With a model, "Ask your notes" answers in whole sentences. Without one it shows the passages that fit, which is free and works offline.'}
        </p>
        <div className="model-buttons">
          <button type="button" className="btn btn-primary" onClick={() => onStep(first ? { at: 'turn on', connection: first, list: null } : { at: 'choose' })}>
            {first ? 'Turn on answers…' : 'Connect a model…'}
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className="model-status is-on">
      <p className="model-state">
        <Icon name={answer.outside ? 'globe' : 'shield'} size={18} />
        <b>On. Answers come from {answer.service}.</b>
      </p>
      <p>
        {answer.outside ? `Each question goes to ${answer.company}, with up to 12 passages of your notes.` : 'Questions and passages stay in your own network.'} <span className="model-id">Model: {answer.model}</span>
      </p>
      <Problem>{problem}</Problem>
      <p role="status" className={tried?.isGood === false ? 'model-warning' : 'model-good'}>
        {isTrying ? `Asking ${answer.service} something small…` : tried?.words}
      </p>
      <div className="model-buttons">
        <button type="button" className="btn" aria-disabled={isBusy || undefined} onClick={() => void attempt()}>
          Try it
        </button>
        <button type="button" className="btn" disabled={used.length === 0} onClick={() => onStep({ at: 'turn on', connection: used.at(-1)!, list: null })}>
          Another model…
        </button>
        <button type="button" className="btn btn-ghost" aria-disabled={isBusy || undefined} onClick={() => void run(() => models.set({ uses: { answer: null } }))}>
          Turn off
        </button>
      </div>
    </div>
  )
}

/* ---- the connections ---------------------------------------------------------------- */

function Change({ models, connection, onDone }: { models: VaultModels; connection: ModelConnection; onDone(): void }): JSX.Element {
  const id = useId()
  const { problem, isBusy, run } = useWork(models)
  const [name, setName] = useState(connection.name)
  const [key, setKey] = useState('')
  const [address, setAddress] = useState(connection.address ?? '')
  const [window, setWindow] = useState(connection.window ?? 4096)
  const isOwn = connection.kind === 'own'
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => first.current?.focus(), [])

  const change = async (): Promise<void> => {
    const what = {
      ...(name.trim() !== '' && name.trim() !== connection.name && { name: name.trim() }),
      ...(key.trim() !== '' && { key: key.trim() }),
      // With a key always: it may be another one by now than is seen here, and would get the key.
      ...(isOwn && (address.trim() !== connection.address || key.trim() !== '') && { address: address.trim() }),
      ...(isOwn && window !== connection.window && { window }),
    }
    if (Object.keys(what).length === 0) return onDone()
    if (await run(() => models.change(connection.id, what))) onDone()
    return undefined
  }
  return (
    <form
      className="model-setup model-change"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault()
        void change()
      }}
    >
      <div className="model-field">
        <label htmlFor={`${id}-name`}>Name</label>
        <input ref={first} id={`${id}-name`} className="input" type="text" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      {isOwn && (
        <>
          <div className="model-field">
            <label htmlFor={`${id}-address`}>Address</label>
            <input id={`${id}-address`} className="input" type="text" inputMode="url" autoCapitalize="off" spellCheck={false} value={address} onChange={(event) => setAddress(event.target.value)} />
            {connection.hasKey && address.trim() !== connection.address && <p className="model-hint">Another address does not get the key of this one. Type it again below.</p>}
          </div>
          <WindowField id={`${id}-window`} value={window} onChange={setWindow} />
        </>
      )}
      <KeyField id={`${id}-key`} label="New key" hint={connection.hasKey ? 'Leave this empty to keep the one there is.' : 'Most programs of your own ask for none.'} value={key} onChange={setKey} />
      <Problem>{problem}</Problem>
      <div className="model-buttons">
        <button type="submit" className="btn btn-primary" aria-disabled={isBusy || undefined}>
          Save
        </button>
        <button type="button" className="btn btn-ghost" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  )
}

interface ConnectionProps {
  models: VaultModels
  connection: ModelConnection
  /** Whether answers come over it. */
  use: 'yes' | 'maybe' | 'no'
}

const TURNED_OFF = { yes: ' Answers are turned off.', maybe: ' If answers come over this one, they are turned off.', no: '' } as const

function Connection({ models, connection, use }: ConnectionProps): JSX.Element {
  const { problem, isBusy, run } = useWork(models)
  const [isOpen, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const { id, kind, name, hasKey, added, address, keptTo } = connection
  const day = Date.parse(`${added}T12:00:00`)

  const remove = async (): Promise<void> => {
    const isSure = await useAppStore.getState().askConfirm(`Remove ${name}?`, {
      message: `Remove this connection? ${hasKey ? 'Its key is deleted here.' : 'Its address is forgotten here.'}${TURNED_OFF[use]}`,
      confirmLabel: 'Remove',
      danger: true,
    })
    if (isSure) await run(() => models.remove(id))
  }
  const keepTo = async (is: boolean): Promise<ModelsState> => {
    const state = await models.state()
    // It is allowed for the PC one sees here, and for no other.
    if (is && state?.mayChange && state.connections.find((one) => one.id === id)?.address !== address) {
      learnModels(models, state)
      throw Object.assign(new Error('The address of this connection is another one by now. Look at it, and choose again.'), { status: 409 })
    }
    return models.change(id, { keptTo: is })
  }
  return (
    <li>
      <div className="model-connection">
        <span>
          <b>
            <bdi>{name}</bdi>
          </b>
          <small>{[address, kind !== 'own' && 'Key kept on the server', Number.isNaN(day) ? added : `since ${dayOf(day)}`].filter(Boolean).join(' · ')}</small>
        </span>
        <button ref={button} type="button" className="btn btn-ghost" aria-expanded={isOpen} aria-label={`Change ${name}`} onClick={() => setOpen(!isOpen)}>
          Change…
        </button>
        <button type="button" className="btn btn-ghost" aria-disabled={isBusy || undefined} aria-label={`Remove ${name}`} onClick={() => void remove()}>
          Remove…
        </button>
      </div>
      {isOpen && (
        <Change
          models={models}
          connection={connection}
          onDone={() => {
            setOpen(false)
            button.current?.focus()
          }}
        />
      )}
      {keptTo !== undefined && (
        <label className="model-tick">
          <input type="checkbox" checked={keptTo} onChange={({ target: { checked } }) => void run(() => keepTo(checked))} />
          <span>
            Also send this PC the folders that never leave
            <small>Only turn this on for a server that never leaves your own network.</small>
          </span>
        </label>
      )}
      <Problem>{problem}</Problem>
    </li>
  )
}

/* ---- who, what and how much ------------------------------------------------------------ */

function Folders({ models, state }: { models: VaultModels; state: Owned }): JSX.Element {
  const id = useId()
  const { problem, isBusy, run } = useWork(models)
  const [isAdding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const notes = useAppStore((store) => store.notes)
  const attachments = useAppStore((store) => store.attachments)
  const folders = useMemo(() => {
    const all = new Set<NotePath>()
    for (const path of notes.keys()) for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) all.add(path.slice(0, at))
    return [...all].sort((a, b) => a.localeCompare(b))
  }, [notes])
  const { keep, hidden, keepHidden } = state
  const idle = useMemo(() => heldForNothing(keep, [...notes.keys(), ...attachments.map(({ path }) => path)]), [keep, notes, attachments])
  const add = async (): Promise<void> => {
    const folder = text.trim().replace(/^\/+|\/+$/g, '')
    if (folder === '' || keep.includes(folder)) return setAdding(false)
    if (await run(() => models.set({ keepAdd: [folder] }))) {
      setText('')
      setAdding(false)
    }
    return undefined
  }
  return (
    <div className="model-part">
      <h4 id={`${id}-title`}>Folders that are never sent to a service</h4>
      {keep.length > 0 ? (
        <ul className="model-folders" aria-labelledby={`${id}-title`}>
          {keep.map((folder) => (
            <li key={folder} className={idle.includes(folder) ? 'is-sent' : undefined}>
              <Icon name="folder" size={13} />
              <bdi title={folder}>{folder}</bdi>
              <button type="button" className="model-off" aria-label={`Take "${folder}" off this list`} title="Take off this list" onClick={() => void run(() => models.set({ keepRemove: [folder] }))}>
                <Icon name="close" size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>None yet.</p>
      )}
      <p role="status" className={idle.length > 0 ? 'model-warning' : undefined}>
        {idle.length > 0 && `There is no ${idle.map((folder) => `"${folder}"`).join(' or ')} in this vault now, so nothing is held back for ${idle.length === 1 ? 'that name' : 'these names'}.`}
      </p>
      {isAdding ? (
        <form
          className="model-add"
          onSubmit={(event) => {
            event.preventDefault()
            void add()
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            setAdding(false)
          }}
        >
          <input autoFocus className="input" type="text" list={`${id}-folders`} aria-label="Folder" placeholder="Folder" value={text} onChange={(event) => setText(event.target.value)} />
          <datalist id={`${id}-folders`}>
            {folders.map((folder) => (
              <option key={folder} value={folder} />
            ))}
          </datalist>
          <button type="submit" className="btn" aria-disabled={isBusy || undefined}>
            Add
          </button>
        </form>
      ) : (
        <button type="button" className="btn btn-ghost model-plus" onClick={() => setAdding(true)}>
          <Icon name="plus" size={14} /> Add a folder…
        </button>
      )}
      <label className="model-tick">
        <input type="checkbox" checked={keepHidden} onChange={(event) => void run(() => models.set({ keepHidden: event.target.checked }))} />
        <span>
          Nor what is hidden from an AI app
          <small>{hidden.length > 0 ? `Now: ${hidden.join(', ')}.` : 'Nothing is, now.'} Folders hidden by an AI app on another PC are not in this list. Add them above.</small>
        </span>
      </label>
      <Problem>{problem}</Problem>
    </div>
  )
}

/** What was asked today. The day of a server begins at another hour here. */
function Today({ models, used, limit }: { models: VaultModels; used: number; limit: number | null }): JSX.Element | null {
  const [told, setTold] = useState<ModelsUsed | null>(null)
  useEffect(() => {
    let isLate = false
    models.used(1).then(
      (all) => void (isLate || setTold(all)),
      () => {},
    )
    return () => {
      isLate = true
    }
  }, [models, used, limit])
  if (!told) return null
  const asked = told.rows.reduce((sum, row) => sum + (row.outside && row.day === told.today ? row.asked : 0), 0)
  return (
    <>
      Used today: {count(asked, 'question')}, {number(told.used)}
      {told.limit !== null && ` of ${number(told.limit)}`} tokens (since {clockOf(Date.parse(`${told.today}T00:00:00Z`))}).
    </>
  )
}

function Rules({ models, state }: { models: VaultModels; state: Owned }): JSX.Element {
  const id = useId()
  const { problem, run } = useWork(models)
  const { who, limit, a, used } = state
  const limits = [...new Set(limit === null ? LIMITS : [...LIMITS, limit])].sort((one, other) => one - other)
  return (
    <>
      <Row label="Who may ask" htmlFor={`${id}-who`} description={who === 'owner' ? 'Everybody else sees the passages, and no answer.' : 'You pay for what they ask. Nobody gets an answer from notes they may not read.'}>
        <select id={`${id}-who`} className="select" value={who} onChange={(event) => void run(() => models.set({ who: event.target.value as Owned['who'] }))}>
          <option value="owner">Only me</option>
          <option value="everyone">Everybody with an account</option>
        </select>
      </Row>
      <div className="settings-row">
        <div className="settings-row-label">
          <label htmlFor={`${id}-limit`}>Limit for a day</label>
          <div className="settings-row-description">
            <Today models={models} used={used} limit={limit} /> Services count and bill in tokens: three words are about four of them.
          </div>
        </div>
        <div className="settings-row-control">
          <select id={`${id}-limit`} className="select" value={limit ?? ''} onChange={(event) => void run(() => models.set({ limit: event.target.value === '' ? null : Number(event.target.value) }))}>
            {limits.map((many) => (
              <option key={many} value={many}>
                {`About ${count(Math.max(1, Math.round(many / Math.max(1, a))), 'question')}`}
              </option>
            ))}
            <option value="">No limit</option>
          </select>
        </div>
      </div>
      <Problem>{problem}</Problem>
    </>
  )
}

/** After a folder the next one, or the way to add one; else what is on now. */
const goesOnAt = (gone: Gone, root: HTMLElement): HTMLElement | null =>
  (gone.element.matches('.model-off') ? nextOf(gone) : undefined) ?? gone.part?.querySelector<HTMLElement>('.model-plus') ?? root.querySelector<HTMLElement>('.model-status .btn')

/* ---- all of it --------------------------------------------------------------------------- */

function OwnerSettings({ models, state }: { models: VaultModels; state: Owned }): JSX.Element {
  const [step, setStep] = useState<Step | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)

  // Opened from Ask: straight to it. After the settings themselves have taken the focus.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!takeWanted()) return
      root.current?.scrollIntoView?.({ block: 'start' })
      root.current?.querySelector<HTMLElement>('.model-status .btn')?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [])

  // What had the focus went with the step.
  useEffect(() => {
    if (step === null && wasOpen.current) root.current?.querySelector<HTMLElement>('.model-status .btn')?.focus()
    wasOpen.current = step !== null
  }, [step])

  const { connections } = state
  // And with a connection that was removed: what is on now is shown instead.
  const many = useRef(connections.length)
  useEffect(() => {
    if (connections.length < many.current) {
      const status = root.current?.querySelector('.model-status')
      status?.scrollIntoView?.({ block: 'nearest' })
      status?.querySelector<HTMLElement>('.btn')?.focus({ preventScroll: true })
    }
    many.current = connections.length
  }, [connections.length])

  useFocusKept(root, '.model-part', goesOnAt)

  const close = (): void => setStep(null)
  const used = usedBy(state)
  return (
    <div ref={root} className="model-settings">
      {step === null && <Status models={models} state={state} onStep={setStep} />}
      {step?.at === 'choose' && <Choose onChoose={(kind) => setStep({ at: 'connect', kind })} onBack={close} />}
      {step?.at === 'connect' && (
        <Connect
          models={models}
          kind={step.kind}
          onBack={() => setStep({ at: 'choose' })}
          onDone={({ connection, ...list }) => {
            void askModels(models)
            setStep({ at: 'turn on', connection, list })
          }}
        />
      )}
      {step?.at === 'turn on' && <TurnOn key={step.connection.id} models={models} state={state} first={step} onDone={close} onBack={close} />}
      {connections.length > 0 && (
        <>
          <div className="model-part">
            <h4>Connected</h4>
            <ul className="model-connections">
              {connections.map((connection) => (
                <Connection key={connection.id} models={models} connection={connection} use={used.includes(connection) ? (used.length === 1 ? 'yes' : 'maybe') : 'no'} />
              ))}
            </ul>
            {step === null && (
              <button type="button" className="btn btn-ghost model-plus" onClick={() => setStep({ at: 'choose' })}>
                <Icon name="plus" size={14} /> Connect another…
              </button>
            )}
          </div>
          <Folders models={models} state={state} />
          <Rules models={models} state={state} />
        </>
      )}
    </div>
  )
}

/** One sentence for whoever cannot change it. */
function sentence({ mayUse, uses: { answer } }: ModelsState): string {
  if (!answer.on) return 'No AI model is connected. The owner of this server can connect one.'
  const from = answer.company === '' ? `${answer.service}, in the network of the owner` : `${answer.service} (${answer.company})`
  return `Answers come from ${from}. The owner of this server decides this${mayUse ? '' : ', and is the only one who can ask it'}.`
}

export default function ModelSettings(): JSX.Element | null {
  const models = useAppStore((state) => state.adapter?.models)
  const state = useAskedModels(models)
  const [isSilent, setSilent] = useState(false)
  useEffect(() => {
    if (!models) return undefined
    let isLate = false
    void askModels(models).then((answered) => void (isLate || setSilent(!answered)))
    return () => {
      isLate = true
    }
  }, [models])

  if (!models) return null
  if (state?.mayChange) return <OwnerSettings models={models} state={state} />
  return (
    <p className="settings-row-description model-told" role="status">
      {state
        ? sentence(state)
        : state === null
          ? 'This server does not know AI models.'
          : isSilent
            ? 'Your server did not answer. Open the settings again to ask once more.'
            : 'Asking your server…'}
    </p>
  )
}
