/**
 * SpaceLink — connecting an AI model step by step, and turning on answers with
 * it. Each step says what it costs and what is sent, before anything is.
 */
import type { FormEvent, JSX, ReactNode, RefObject } from 'react'
import { useEffect, useId, useRef, useState } from 'react'

import { connectionOf } from '../core/vault/remoteVault'
import { useAppStore } from '../state/store'
import type { Connected, ModelConnection, ModelInUse, ModelInfo, ModelKind, ModelList, ModelsSet, ModelsState, VaultModels } from '../types'
import { Icon } from './Icon'
import { learnModels, refusalOf } from './useModels'

export type Owned = Extract<ModelsState, { mayChange: true }>

interface Service {
  name: string
  company: string
  /** Where one gets a key. */
  page: string
}

export const SERVICES: Record<Exclude<ModelKind, 'own'>, Service> = {
  claude: { name: 'Claude', company: 'Anthropic', page: 'https://platform.claude.com/keys/api-keys' },
  openai: { name: 'OpenAI', company: 'OpenAI', page: 'https://platform.openai.com/api-keys' },
  gemini: { name: 'Gemini', company: 'Google', page: 'https://aistudio.google.com/api-keys' },
}

/** Whether a use may run over this connection: it is told by the name of its service, and only a program of one's own by the name it was given here. */
export function runsOver({ kind, name }: ModelConnection, use: ModelInUse): boolean {
  if (!use.on) return false
  if (kind !== 'own') return use.outside && use.service === SERVICES[kind].name
  // A model that a program of one's own passes on is told by the name of whoever runs it.
  return use.outside ? use.company === 'Ollama' : use.service === name
}

/** How much a program reads at once, as its settings count it. */
const WINDOWS = [4096, 8192, 16384, 32768, 131072] as const
const HERE = 'http://127.0.0.1:11434'

const number = (value: number): string => value.toLocaleString('en')

/**
 * What went wrong, in the words of the server where it gave some. Those are for
 * whoever asks a question, and send them to where the reader of these is already.
 */
export const problemOf = (error: unknown): string =>
  refusalOf(error)
    ?.message.replace('The owner of this server can put in a new one under Settings, AI models.', 'Copy it once more, whole, or make a new one.')
    .replace(' under Settings, AI models', '') ?? 'The server did not answer. Try again in a moment.'

/** What is typed here goes to the server as it is, unless the way to it is encrypted or stays on this PC. */
function isOpenToRead(): boolean {
  const address = connectionOf(useAppStore.getState().adapter)?.url
  if (address === undefined || !URL.canParse(address)) return false
  const { protocol, hostname } = new URL(address)
  return protocol !== 'https:' && !/^(?:localhost|127(?:\.\d+){3}|\[::1\])$/.test(hostname)
}

/** Whether what was on the screen has gone, for an answer that comes later. */
function useIsOver(): RefObject<boolean> {
  const isOver = useRef(false)
  useEffect(() => {
    isOver.current = false
    return () => void (isOver.current = true)
  }, [])
  return isOver
}

/* ---- the frame of a step -------------------------------------------------------- */

function Setup({ title, onBack, children }: { title: string; onBack(): void; children: ReactNode }): JSX.Element {
  const head = useRef<HTMLHeadingElement>(null)
  const id = useId()
  useEffect(() => {
    head.current?.focus({ preventScroll: true })
    head.current?.closest('.model-setup')?.scrollIntoView?.({ block: 'nearest' })
  }, [title])
  return (
    <section className="model-setup" aria-labelledby={id}>
      <header>
        <button type="button" className="model-back" aria-label="Back" title="Back" onClick={onBack}>
          <Icon name="arrow-left" size={16} />
        </button>
        <h4 ref={head} id={id} tabIndex={-1}>
          {title}
        </h4>
      </header>
      {children}
    </section>
  )
}

export function Problem({ children }: { children: string | null }): JSX.Element | null {
  return children === null ? null : (
    <p className="model-problem" role="alert">
      {children}
    </p>
  )
}

function Away({ to, children }: { to: string; children: ReactNode }): JSX.Element {
  return (
    <a className="btn" href={to} target="_blank" rel="noopener noreferrer">
      {children}
      <Icon name="link" size={13} />
    </a>
  )
}

/* ---- which one ------------------------------------------------------------------- */

export function Choose({ onChoose, onBack }: { onChoose(kind: ModelKind): void; onBack(): void }): JSX.Element {
  const choice = (kind: ModelKind, name: string, about: string): JSX.Element => (
    <button type="button" onClick={() => onChoose(kind)}>
      <Icon name={kind === 'own' ? 'shield' : 'globe'} size={18} />
      <span>
        <b>{name}</b>
        <small>{about}</small>
      </span>
      <Icon name="chevron-right" size={14} />
    </button>
  )
  return (
    <Setup title="Connect a model" onBack={onBack}>
      <div className="model-kinds">
        <p>Private and free:</p>
        {choice('own', 'On my own PC', 'Your notes never leave your network. Needs a strong PC.')}
      </div>
      <div className="model-kinds">
        <p>Cleverer. Costs money for each question, and gets pieces of your notes:</p>
        {choice('claude', 'Claude', 'From Anthropic')}
        {choice('openai', 'OpenAI', 'Makes ChatGPT')}
        {choice('gemini', 'Gemini', 'From Google')}
      </div>
      <p className="model-hint">You need a key for these, which is billed apart from a Claude, ChatGPT or Gemini plan. Your plan can answer too, without a key: see "Get an answer from an AI app you have" under the passages.</p>
    </Setup>
  )
}

/* ---- the key, or the address ------------------------------------------------------- */

export function KeyField({ id, value, label, hint, onChange }: { id: string; value: string; label: string; hint?: string; onChange(value: string): void }): JSX.Element {
  return (
    <div className="model-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="input" type="password" autoComplete="off" autoCapitalize="off" spellCheck={false} value={value} aria-describedby={`${id}-about`} onChange={(event) => onChange(event.target.value)} />
      <div id={`${id}-about`} className="model-hint">
        {hint !== undefined && <p>{hint}</p>}
        {isOpenToRead() && (
          <p className="model-warning">
            This connection is not encrypted. Somebody in the same network could read the key while it is sent. Better: do this on the PC that keeps the notes.
          </p>
        )}
        <p>Every program on the server's PC that runs under the same user can read this key. Make a key only for SpaceLink, with a spending limit.</p>
      </div>
    </div>
  )
}

export function WindowField({ id, value, onChange }: { id: string; value: number; onChange(value: number): void }): JSX.Element {
  return (
    <div className="model-field">
      <label htmlFor={id}>How much it reads at once</label>
      <select id={id} className="select" value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {WINDOWS.map((many) => (
          // Three words are about four of what it counts.
          <option key={many} value={many}>
            {`${number(many)}: about ${number(Math.round((many * 0.75) / 1000) * 1000)} words`}
          </option>
        ))}
      </select>
      <p className="model-hint">Not more than the program is set to. In Ollama it is "Context length" under Settings, and 4,096 on most PCs. With more, more of your notes fit into a question.</p>
    </div>
  )
}

/** Asks for what the connection needs, tries it, and gives it back with its models. */
export function Connect({ models, kind, onDone, onBack }: { models: VaultModels; kind: ModelKind; onDone(made: Connected): void; onBack(): void }): JSX.Element {
  const id = useId()
  const [key, setKey] = useState('')
  const [isElsewhere, setElsewhere] = useState(false)
  const [address, setAddress] = useState(HERE)
  const [name, setName] = useState('')
  const [window, setWindow] = useState<number>(WINDOWS[0])
  const [problem, setProblem] = useState<string | null>(null)
  const [isBusy, setBusy] = useState(false)
  const isOver = useIsOver()

  const connect = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (isBusy) return
    setBusy(true)
    setProblem(null)
    try {
      const named = name.trim() === '' ? {} : { name: name.trim() }
      const made = await models.connect(kind === 'own' ? { kind, address: address.trim(), key: key.trim() || null, window, ...named } : { kind, key: key.trim() })
      if (!isOver.current) onDone(made)
    } catch (error) {
      if (isOver.current) return
      setProblem(problemOf(error))
      setBusy(false)
    }
  }

  const end = (
    <>
      <Problem>{problem}</Problem>
      <div className="model-buttons">
        <button type="submit" className="btn btn-primary" aria-disabled={isBusy || undefined}>
          {isBusy ? 'Connecting…' : 'Connect'}
        </button>
      </div>
      <p className="model-hint">This sends nothing of your notes. It only asks which models there are.</p>
    </>
  )

  if (kind !== 'own') {
    const { name: service, company, page } = SERVICES[kind]
    return (
      <Setup title={`Connect ${service}`} onBack={onBack}>
        <form onSubmit={(event) => void connect(event)} autoComplete="off">
          <ol className="model-steps">
            <li>
              <h5>Get a key from {company}</h5>
              <p>A key is like a password. With it this server may ask {service}, and you pay {company} for each question: a few US cents with the cleverest models, less with the small ones.</p>
              <p>It is billed apart from your {kind === 'openai' ? 'ChatGPT' : service} plan.</p>
              {kind === 'claude' && <p>Under Scope choose one workspace, not Organization: a key for all of them does not work here.</p>}
              <Away to={page}>Open {new URL(page).hostname}</Away>
            </li>
            <li>
              <h5>Set a spending limit there</h5>
              <p>Then nothing can cost more than you want, whatever happens.</p>
            </li>
            <li>
              <h5>Paste the key here</h5>
              <KeyField id={`${id}-key`} label="Key" value={key} onChange={setKey} />
            </li>
          </ol>
          {end}
        </form>
      </Setup>
    )
  }

  return (
    <Setup title="Connect a program on my own PC" onBack={onBack}>
      <form onSubmit={(event) => void connect(event)} autoComplete="off">
        <ol className="model-steps">
          <li>
            <h5>Get a program that runs models</h5>
            <p>Ollama is one, and it is free. LM Studio and llama.cpp work too.</p>
            <Away to="https://ollama.com/download">Get Ollama</Away>
          </li>
          <li>
            <h5>Download a model in it</h5>
            <p>
              A good one to begin with is <code>gemma4:e2b</code>, about 7 GB. It is quick with 8 GB of memory on the graphics card, or on a Mac with that much, and slow without. Bigger models answer better.
            </p>
          </li>
          <li>
            <h5>Say where it runs</h5>
            <div className="model-where" role="radiogroup" aria-label="Where the program runs">
              {[false, true].map((elsewhere) => (
                <label key={String(elsewhere)}>
                  <input
                    type="radio"
                    name={`${id}-where`}
                    checked={isElsewhere === elsewhere}
                    onChange={() => {
                      setElsewhere(elsewhere)
                      setAddress(elsewhere ? 'http://192.168.' : HERE)
                    }}
                  />
                  {elsewhere ? 'On another PC in my network' : 'On the PC that keeps the notes'}
                </label>
              ))}
            </div>
            <div className="model-field">
              <label htmlFor={`${id}-address`}>Address</label>
              <input id={`${id}-address`} className="input" type="text" inputMode="url" autoCapitalize="off" spellCheck={false} value={address} aria-describedby={`${id}-address-about`} onChange={(event) => setAddress(event.target.value)} />
              <p id={`${id}-address-about`} className="model-hint">
                {isElsewhere ? (
                  <>
                    Such as http://192.168.1.20:11434. On that PC the program has to accept other computers.{' '}
                    <a href="https://docs.ollama.com/faq#how-can-i-expose-ollama-on-my-network" target="_blank" rel="noopener noreferrer">
                      How to do that in Ollama
                    </a>
                  </>
                ) : (
                  'This is where Ollama answers. LM Studio is at http://127.0.0.1:1234.'
                )}
              </p>
            </div>
            <WindowField id={`${id}-window`} value={window} onChange={setWindow} />
            <details>
              <summary>A name for it, or a key</summary>
              <div className="model-field">
                <label htmlFor={`${id}-name`}>Name</label>
                <input id={`${id}-name`} className="input" type="text" maxLength={60} placeholder="Ollama on the big PC" value={name} onChange={(event) => setName(event.target.value)} />
              </div>
              <KeyField id={`${id}-key`} label="Key" hint="Most programs of your own ask for none." value={key} onChange={setKey} />
            </details>
          </li>
        </ol>
        {end}
      </form>
    </Setup>
  )
}

/* ---- turning on answers -------------------------------------------------------------- */

/** What happens with each question, for the model that is chosen. */
function WhatIsSent({ connection, model }: { connection: ModelConnection; model: ModelInfo }): JSX.Element {
  if (connection.kind === 'own') {
    return <p>{model.outside ? 'This model does not run on your PC. The question and the passages are sent to Ollama.' : `The question and the passages go to ${connection.address ?? connection.name} and nowhere else.`}</p>
  }
  const { company } = SERVICES[connection.kind]
  return (
    <>
      <p>
        When somebody asks a question, this server sends {company} the question and up to 12 passages of the notes that fit it, with the names, headings, folders and dates of those notes. Remarks and comments in them go along. The last questions of the same conversation go along. Nothing is sent before somebody presses a button. You pay {company} for each.
      </p>
      {connection.kind === 'gemini' ? (
        <p className="model-warning">With a key without billing, Google uses what is sent to improve its products, and people may read it. For private notes use a key with billing.</p>
      ) : (
        <p>
          {company} usually keeps it for up to 30 days, and longer if its safety checks flag it or the law asks for it{connection.kind === 'claude' && ' (up to 2 years)'}. It does not train on it, unless you allowed that there.
        </p>
      )}
    </>
  )
}

interface TurnOnProps {
  models: VaultModels
  state: Owned
  /** The one to begin with, and its models when they are known. */
  first: { connection: ModelConnection; list: ModelList | null }
  onDone(): void
  onBack(): void
}

export function TurnOn({ models, state, first, onDone, onBack }: TurnOnProps): JSX.Element {
  const id = useId()
  const [connection, setConnection] = useState(first.connection)
  const [list, setList] = useState(first.list)
  const [chosen, setChosen] = useState<string | null>(null)
  const [hidden, setHidden] = useState<ModelsSet['hidden']>(state.hidden)
  const [keepHidden, setKeepHidden] = useState(state.keepHidden)
  const [problem, setProblem] = useState<string | null>(null)
  const [isBusy, setBusy] = useState(false)
  const [tries, setTries] = useState(0)
  const isOver = useIsOver()

  useEffect(() => {
    if (list) return undefined
    let isLate = false
    models.listed(connection.id).then(
      (all) => void (isLate || setList(all)),
      (error: unknown) => void (isLate || setProblem(problemOf(error))),
    )
    return () => {
      isLate = true
    }
  }, [models, connection, list, tries])

  // Those that listen are for recordings, and answer nothing.
  const able = list?.models.filter(({ listens, looks }) => listens !== true || looks === true) ?? []
  const now = state.uses.answer
  const usual = (now.on && runsOver(connection, now) && able.some(({ id: one }) => one === now.model) ? now.model : list?.usual.answer) ?? able[0]?.id
  const model = able.find(({ id: one }) => one === (chosen ?? usual))

  const turnOn = async (): Promise<void> => {
    if (isBusy || !model) return
    setBusy(true)
    setProblem(null)
    try {
      const next = await models.set({ uses: { answer: { connection: connection.id, model: model.id } }, ...(model.outside && { knowsHidden: hidden, keepHidden }) })
      learnModels(models, next)
      if (!isOver.current) onDone()
    } catch (error) {
      if (isOver.current) return
      const changed = refusalOf(error)?.hidden
      if (changed) setHidden(changed)
      setProblem(problemOf(error))
      setBusy(false)
    }
  }

  return (
    <Setup title={now.on ? 'Another model' : 'Turn on answers'} onBack={onBack}>
      {state.connections.length > 1 && (
        <div className="model-field">
          <label htmlFor={`${id}-connection`}>Ask</label>
          <select
            id={`${id}-connection`}
            className="select"
            value={connection.id}
            onChange={(event) => {
              setConnection(state.connections.find(({ id: one }) => one === event.target.value)!)
              setList(null)
              setChosen(null)
              setProblem(null)
            }}
          >
            {state.connections.map(({ id: one, name }) => (
              <option key={one} value={one}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}
      {!list && problem === null && (
        <p className="model-hint" role="status">
          Asking {connection.name} which models it has…
        </p>
      )}
      {!list && problem !== null && (
        <>
          <Problem>{problem}</Problem>
          <div className="model-buttons">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setProblem(null)
                setTries(tries + 1)
              }}
            >
              Try again
            </button>
          </div>
        </>
      )}
      {list && able.length === 0 && <p>{connection.kind === 'own' ? 'The program has no model yet. Download one in it, and come back.' : `This key may not use any model that answers.`}</p>}
      {model && (
        <>
          <div className="model-field">
            <label htmlFor={`${id}-model`}>Model</label>
            <select id={`${id}-model`} className="select" value={model.id} onChange={(event) => setChosen(event.target.value)}>
              {able.map(({ id: one, name, outside }) => (
                <option key={one} value={one}>
                  {`${name}${connection.kind === 'own' && outside ? ' (runs at Ollama, not on your PC)' : ''}${one === list?.usual.answer && connection.kind !== 'own' ? ' (a good one to begin with)' : ''}`}
                </option>
              ))}
            </select>
          </div>
          <div className="model-sent">
            <h5>What is sent</h5>
            <WhatIsSent connection={connection} model={model} />
            {model.outside && (
              <>
                <p id={`${id}-hidden`}>{hidden.length > 0 ? (keepHidden ? 'Not sent, because it is hidden from AI apps:' : 'Hidden from AI apps, and sent all the same:') : 'No folder is hidden from an AI app now, so none is held back for that.'}</p>
                {hidden.length > 0 && (
                  <>
                    <ul className="model-folders" aria-labelledby={`${id}-hidden`}>
                      {hidden.map((folder) => (
                        <li key={folder} className={keepHidden ? undefined : 'is-sent'}>
                          <Icon name={keepHidden ? 'shield' : 'globe'} size={13} />
                          <bdi title={folder}>{folder}</bdi>
                        </li>
                      ))}
                    </ul>
                    <label className="model-tick">
                      <input type="checkbox" checked={keepHidden} onChange={(event) => setKeepHidden(event.target.checked)} />
                      Never send these
                    </label>
                    {!keepHidden && <p className="model-warning">Then passages of these folders are sent as well.</p>}
                  </>
                )}
                {state.keep.length > 0 && <p>Never sent either: {state.keep.join(', ')}.</p>}
                <p className="model-hint">Folders hidden by an AI app on another PC are not in this list. Add them below.</p>
              </>
            )}
          </div>
          <Problem>{problem}</Problem>
          <div className="model-buttons">
            <button type="button" className="btn btn-primary" aria-disabled={isBusy || undefined} onClick={() => void turnOn()}>
              {now.on ? 'Use this one' : 'Turn on'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onBack}>
              Not now
            </button>
          </div>
        </>
      )}
    </Setup>
  )
}
