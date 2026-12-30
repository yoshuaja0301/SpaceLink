/**
 * SpaceLink — what is asked of the AI models of a server. Fetched when it is
 * first needed.
 *
 * It sends its own requests, as search by meaning does: an answer that was
 * stopped is no reason to look through the whole vault again.
 */
import type {
  AnswerEvent,
  AnswerSource,
  Connected,
  ModelConnection,
  ModelInfo,
  ModelInUse,
  ModelKind,
  ModelList,
  ModelsRefusal,
  ModelsSet,
  ModelsState,
  ModelsUsed,
  ModelTried,
  ModelUse,
  ModelWhy,
  VaultModels,
} from '../../types'

/** What the vault's connection knows. */
export interface AskingModels {
  origin: string
  headers: Readonly<Record<string, string>>
  /** The server's own words out of a refusal, as the error to throw. */
  saidNo(body: string, otherwise: string): Error
  /** How long an answer may take that is no stream, in ms. For tests. */
  answerMs?: number
  /** How long a stream may be silent, in ms: the server says something every 15 s. For tests. */
  silentMs?: number
}

/** What the server knows by itself. */
const ANSWER_MS = 20_000
/** What it asks a service for first: a list may take 20 s there, and an own program is asked about each model. */
const LIST_MS = 90_000
/** A try. A program at home may load its model first, and the server itself gives up after 15 minutes. */
const TRY_MS = 16 * 60_000
/** Until an answer begins: the server reads the notes, and may look for the program first. */
const BEGIN_MS = 60_000
const SILENT_MS = 50_000

const BROKE_OFF = 'The answer broke off.'

/* ------------------------------------------------------------------ *
 * Reading what the server says
 * ------------------------------------------------------------------ */

type Fields = Record<string, unknown>

/** Whatever it is, as something with fields. */
const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? value : {}) as Fields

function parsed(body: string): Fields {
  try {
    return fields(JSON.parse(body))
  } catch {
    return {}
  }
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isPlace = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1
const textOf = (value: unknown): string => (isText(value) ? value : '')
const textsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter(isText) : [])
const countOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
const listOf = <T>(value: unknown, read: (one: Fields) => T[]): T[] => (Array.isArray(value) ? value.flatMap((one) => read(fields(one))) : [])
/** One of `all`, or undefined. */
const oneOf = <T extends string>(value: unknown, all: readonly T[]): T | undefined => all.find((one) => one === value)

const USES: readonly ModelUse[] = ['answer', 'look', 'listen']
const KINDS: readonly ModelKind[] = ['claude', 'openai', 'gemini', 'own']
const WHYS: readonly ModelWhy[] = ['key', 'money', 'day', 'rights', 'workspace', 'model', 'long', 'wrong', 'busy', 'away', 'slow', 'refused', 'stopped', 'room', 'broken', 'disk']

const eachUse = <T>(read: (use: ModelUse) => T): Record<ModelUse, T> => ({ answer: read('answer'), look: read('look'), listen: read('listen') })

/** Unless the server says that it stays at home, what is sent goes outside: nobody is told the other by mistake. */
const isOutside = (value: unknown): boolean => value !== false

function readUse(value: unknown): ModelInUse {
  const { on, service, company, model, outside, connection } = fields(value)
  return on === true && isText(service) && isText(model)
    ? { on: true, service, company: textOf(company), model, outside: isOutside(outside), ...(isText(connection) && { connection }) }
    : { on: false }
}

function readConnection({ id, kind, name, hasKey, added, address, window, keptTo }: Fields): ModelConnection[] {
  const known = oneOf(kind, KINDS)
  if (!isText(id) || id === '' || known === undefined) return []
  return [
    {
      id,
      kind: known,
      name: textOf(name) || id,
      hasKey: hasKey === true,
      added: textOf(added),
      ...(isText(address) && { address }),
      ...(isPlace(window) && { window }),
      ...(typeof keptTo === 'boolean' && { keptTo }),
    },
  ]
}

const readLimit = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

function readSettings(said: Fields): ModelsSet {
  return {
    who: said.who === 'everyone' ? 'everyone' : 'owner',
    keep: textsOf(said.keep),
    keepHidden: said.keepHidden === true,
    hidden: textsOf(said.hidden),
    limit: readLimit(said.limit),
    used: countOf(said.used),
    hours: readLimit(said.hours),
    heard: countOf(said.heard),
    a: countOf(said.a),
    connections: listOf(said.connections, readConnection),
  }
}

/** What the server says about its models; null when it makes no sense. */
export function readModelsState(body: string): ModelsState | null {
  const said = parsed(body)
  if (typeof said.uses !== 'object' || said.uses === null) return null
  if (said.mayChange === true && !Array.isArray(said.connections)) return null
  const uses = fields(said.uses)
  const told = { mayUse: said.mayUse === true, limitReached: said.limitReached === true, uses: eachUse((use) => readUse(uses[use])) }
  return said.mayChange === true ? { ...told, mayChange: true, ...readSettings(said) } : { ...told, mayChange: false }
}

const knownOrNull = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null)

function readModel({ id, name, looks, listens, outside, effort }: Fields): ModelInfo[] {
  if (!isText(id) || id === '') return []
  return [{ id, name: textOf(name) || id, looks: knownOrNull(looks), listens: knownOrNull(listens), outside: isOutside(outside), effort: effort === true }]
}

function readList(said: Fields): ModelList | null {
  if (!Array.isArray(said.models)) return null
  const usual = fields(said.usual)
  return { models: listOf(said.models, readModel), usual: eachUse((use) => (isText(usual[use]) ? usual[use] : null)) }
}

function readConnected(said: Fields): Connected | null {
  const connection = readConnection(fields(said.connection)).at(0)
  const list = readList(said)
  return connection && list ? { connection, ...list } : null
}

function readTried({ ok, ms, read, written, window }: Fields): ModelTried | null {
  if (ok !== true) return null
  const { tokens, holds } = fields(window)
  return {
    ok,
    ...(typeof ms === 'number' && { ms }),
    ...(typeof read === 'number' && { read }),
    ...(typeof written === 'number' && { written }),
    ...(typeof tokens === 'number' && { window: { tokens, holds: holds === true } }),
  }
}

function readUsed(said: Fields): ModelsUsed | null {
  if (!Array.isArray(said.rows)) return null
  return {
    today: textOf(said.today),
    limit: readLimit(said.limit),
    used: countOf(said.used),
    running: countOf(said.running),
    rows: listOf(said.rows, ({ day, service, outside, use, who, asked, read, written, seconds }) => {
      const known = oneOf(use, USES)
      if (!isText(day) || known === undefined) return []
      const counts = { asked: countOf(asked), read: countOf(read), written: countOf(written) }
      return [{ day, service: textOf(service), outside: isOutside(outside), use: known, who: textOf(who), ...counts, ...(typeof seconds === 'number' && { seconds }) }]
    }),
  }
}

/* ------------------------------------------------------------------ *
 * An answer, as it comes
 * ------------------------------------------------------------------ */

const numbersOf = (value: unknown): number[] => (Array.isArray(value) ? value.filter(isPlace) : [])

function readSource({ passage, line, to, quote }: Fields): AnswerSource[] {
  return isPlace(passage) && isPlace(line) && isPlace(to) && to >= line && isText(quote) && quote !== '' ? [{ passage, line, to, quote }] : []
}

/** Each event by its name; undefined for what makes no sense. */
const EVENTS: Readonly<Record<string, (said: Fields) => AnswerEvent | undefined>> = {
  start: ({ service, company, model, outside, sent, kept, gone, cut, closed }) => ({
    kind: 'start',
    service: textOf(service),
    company: textOf(company),
    model: textOf(model),
    outside: isOutside(outside),
    sent: numbersOf(sent),
    kept: numbersOf(kept),
    gone: numbersOf(gone),
    cut: numbersOf(cut),
    closed: numbersOf(closed),
  }),
  sentence({ text, sources, numbers }) {
    const found = listOf(sources, readSource)
    // One that rests on nothing is no part of an answer, whoever says so.
    return isText(text) && text !== '' && found.length > 0 ? { kind: 'sentence', text, sources: found, numbers: textsOf(numbers) } : undefined
  },
  left({ text, why }) {
    const known = oneOf(why, ['none', 'quote', 'cut'])
    return isText(text) && known ? { kind: 'left', text, why: known } : undefined
  },
  again: ({ model }) => ({ kind: 'again', model: textOf(model) }),
  end({ found, missing, unmatched, read, written, counted, model, short }) {
    const known = oneOf(found, ['yes', 'partly', 'no'])
    if (!known) return undefined
    return {
      kind: 'end',
      found: known,
      missing: textOf(missing),
      ...(unmatched === true && { unmatched }),
      read: countOf(read),
      written: countOf(written),
      counted: counted === true,
      ...(isText(model) && model !== '' && { model }),
      ...(short === true && { short }),
    }
  },
  // Also with a reason that is not known here: it is over, and the sentence says why.
  failed: ({ why, error }) => ({ kind: 'failed', why: oneOf(why, WHYS) ?? 'broken', error: textOf(error) || BROKE_OFF }),
}

/**
 * Reads the events of an answer out of pieces that may be cut anywhere.
 * `push` gives the ones that are whole by now. Events and fields it does not
 * know are passed over, and so is one that makes no sense.
 */
export interface AnswerReader {
  push(piece: string): AnswerEvent[]
}

export function answerReader(): AnswerReader {
  /** The line that is not over yet. */
  let pending = ''
  /** Whether the last piece ended between the two signs of one line end. */
  let isCut = false
  let name = ''
  let data: string[] = []

  /** One line; the event when it was the last of one. */
  function take(line: string): AnswerEvent | undefined {
    if (line === '') {
      const read = Object.hasOwn(EVENTS, name) && data.length > 0 ? EVENTS[name] : undefined
      const said = data.join('\n')
      name = ''
      data = []
      return read?.(parsed(said))
    }
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    const value = colon === -1 ? '' : line.slice(colon + (line[colon + 1] === ' ' ? 2 : 1))
    if (field === 'event') name = value
    else if (field === 'data') data.push(value)
    return undefined
  }

  return {
    push(piece) {
      if (piece === '') return []
      const lines = (pending + (isCut && piece.startsWith('\n') ? piece.slice(1) : piece)).split(/\r\n|\n|\r/)
      isCut = piece.endsWith('\r')
      pending = lines.pop()!
      return lines.flatMap((line) => take(line) ?? [])
    },
  }
}

/* ------------------------------------------------------------------ *
 * Asking
 * ------------------------------------------------------------------ */

/** `watch` is for the vault to add: it knows when the server is back. */
export type ModelCalls = Omit<VaultModels, 'watch'>

export function remoteModels({ origin, headers, saidNo, answerMs, silentMs = SILENT_MS }: AskingModels): ModelCalls {
  const outOfReach = (): Error => new Error(`Could not reach ${origin}.`)

  const sending = (method: string, body?: unknown): RequestInit =>
    body === undefined ? { method, headers } : { method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }

  /** What the server says no to. A page of something in between is none of its refusals. */
  function refusal(response: Response, body: string): Error {
    const { status } = response
    const { error, why, until, hidden } = parsed(body)
    const no = saidNo(body, `The server did not answer about its AI models (${status}).`)
    if (!isText(error) || error === '') return no
    const known = why === 'limit' ? why : oneOf(why, WHYS)
    const wait = response.headers.get('retry-after')
    const more: Omit<ModelsRefusal, keyof Error> = {
      status,
      ...(known && { why: known }),
      ...(isText(until) && { until }),
      ...(Array.isArray(hidden) && { hidden: textsOf(hidden) }),
      ...(wait !== null && /^\d+$/.test(wait) && { retryAfter: Number(wait) }),
    }
    return Object.assign(no, more)
  }

  /** The whole answer. `mayTake` is how long that may last, in ms. */
  async function send(path: string, init: RequestInit, mayTake = ANSWER_MS): Promise<{ response: Response; body: string }> {
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), answerMs ?? mayTake)
    try {
      const response = await fetch(`${origin}/api/models${path}`, { ...init, signal: stop.signal })
      return { response, body: await response.text() }
    } catch {
      throw outOfReach()
    } finally {
      clearTimeout(timer)
    }
  }

  async function call<T>(path: string, init: RequestInit, read: (body: string) => T | null, mayTake?: number): Promise<T> {
    const { response, body } = await send(path, init, mayTake)
    const said = response.ok ? read(body) : null
    if (said === null) throw refusal(response, body)
    return said
  }

  const from =
    <T>(read: (said: Fields) => T | null) =>
    (body: string): T | null =>
      read(parsed(body))
  const connection = (id: string): string => `/connections/${encodeURIComponent(id)}`

  /** Whether the server said that it knows no models. It is not asked again on this connection. */
  let unknown = false

  return {
    async state() {
      if (unknown) return null
      const { response, body } = await send('', sending('GET'))
      unknown = response.status === 404
      if (unknown) return null
      const state = response.ok ? readModelsState(body) : null
      if (!state) throw refusal(response, body)
      return state
    },
    connect: (what) => call('/connections', sending('POST', what), from(readConnected), LIST_MS),
    change: (id, what) => call(connection(id), sending('POST', what), readModelsState, LIST_MS),
    remove: (id) => call(connection(id), sending('DELETE'), readModelsState),
    listed: (id) => call(`${connection(id)}/models`, sending('GET'), from(readList), LIST_MS),
    attempt: (what) => call('/try', sending('POST', what), from(readTried), TRY_MS),
    set: (what) => call('', sending('POST', what), readModelsState, LIST_MS),
    used: (days = 31) => call(`/use?days=${days}`, sending('GET'), from(readUsed)),

    async ask(what, hear, signal) {
      const stop = new AbortController()
      const end = (): void => stop.abort()
      let timer: ReturnType<typeof setTimeout> | undefined
      /** Give up when nothing has come `within` this time from now. */
      const wait = (within: number): void => {
        clearTimeout(timer)
        timer = setTimeout(end, within)
      }
      signal?.addEventListener('abort', end, { once: true })
      if (signal?.aborted) end()
      /** Why nothing more comes: whoever asked stopped it, or else `error`. The browser's own words for it say nothing. */
      const over = (error: Error): Error => (signal?.aborted ? new DOMException('The question was stopped.', 'AbortError') : error)
      try {
        wait(answerMs ?? BEGIN_MS)
        const response = await fetch(`${origin}/api/models/ask`, { ...sending('POST', what), signal: stop.signal }).catch(() => {
          throw over(outOfReach())
        })
        if (!response.ok) {
          const said = await response.text().catch(() => {
            throw over(outOfReach())
          })
          throw over(refusal(response, said))
        }
        const pieces = response.body?.getReader()
        const decoder = new TextDecoder()
        const reader = answerReader()
        while (pieces) {
          wait(silentMs)
          const { done, value } = await pieces.read().catch(() => {
            throw over(new Error(BROKE_OFF))
          })
          if (done) break
          for (const event of reader.push(decoder.decode(value, { stream: true }))) {
            // Whoever stopped it hears nothing any more, also of what had come by then.
            if (signal?.aborted) break
            hear(event)
            if (event.kind === 'end' || event.kind === 'failed') return
          }
        }
        throw over(new Error(BROKE_OFF))
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', end)
        // Also lets go of the server when this is over before the stream is.
        end()
      }
    },
  }
}
