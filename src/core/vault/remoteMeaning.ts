/**
 * SpaceLink — what is asked of a server's search by meaning. Fetched when it is
 * first needed.
 *
 * It sends its own requests. A change or a listing without an answer makes the
 * app look through the whole vault again; a search that was cut off because the
 * reader typed on, or one the server has no model for, is no reason to.
 */
import type { MeaningHit, MeaningState, VaultMeaning } from '../../types'
import { canonicalPath } from './paths'

/** What the vault's connection knows. */
export interface AskingMeaning {
  origin: string
  headers: Readonly<Record<string, string>>
  /** The server's own words out of a refusal, as the error to throw. */
  saidNo(body: string, otherwise: string): Error
  /** How long an answer may take. For tests; see `ANSWER_MS`. */
  answerMs?: number
}

/** A search takes 2 s at most by itself; turning it off deletes 76 MB. */
const ANSWER_MS = 20_000
/** The server reads no more of a question. */
const LONGEST_QUESTION = 1000

const STATES: readonly unknown[] = ['off', 'downloading', 'building', 'ready', 'failed']

/** The state as the server tells it; null when it makes no sense. */
function readState(body: string): MeaningState | null {
  let said: Record<string, unknown>
  try {
    said = Object(JSON.parse(body)) as Record<string, unknown>
  } catch {
    return null
  }
  if (!STATES.includes(said.state)) return null
  const numbers = (['received', 'indexed', 'total'] as const).flatMap((name) =>
    typeof said[name] === 'number' ? [[name, said[name]] as const] : [],
  )
  return {
    state: said.state as MeaningState['state'],
    bytes: typeof said.bytes === 'number' ? said.bytes : 0,
    from: String(said.from ?? ''),
    licence: String(said.licence ?? ''),
    mayChange: said.mayChange === true,
    ...Object.fromEntries(numbers),
    ...(typeof said.error === 'string' ? { error: said.error } : {}),
  }
}

/** One hit, or nothing when it names no path as the vault spells them. */
function readHit(said: unknown): MeaningHit[] {
  const { path, score, line, hash } = Object(said) as Partial<Record<keyof MeaningHit, unknown>>
  if (typeof path !== 'string' || typeof score !== 'number') return []
  try {
    return [
      {
        path: canonicalPath(path),
        score,
        ...(typeof line === 'number' && line >= 1 ? { line } : {}),
        ...(typeof hash === 'string' ? { hash } : {}),
      },
    ]
  } catch {
    return []
  }
}

export function remoteMeaning({ origin, headers, saidNo, answerMs = ANSWER_MS }: AskingMeaning): VaultMeaning {
  /** The status and the whole answer, unless it takes too long or `signal` says that nobody waits for it. */
  async function ask(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<{ status: number; body: string }> {
    const stop = new AbortController()
    const end = (): void => stop.abort()
    const timer = setTimeout(end, answerMs)
    signal?.addEventListener('abort', end, { once: true })
    if (signal?.aborted) end()
    try {
      const response = await fetch(`${origin}/api/meaning${path}`, {
        ...init,
        headers: { ...headers, ...init.headers },
        signal: stop.signal,
      })
      return { status: response.status, body: await response.text() }
    } catch {
      throw new Error(`Could not reach ${origin}.`)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', end)
    }
  }

  const no = (status: number, body: string): Error => saidNo(body, `Search by meaning did not answer (${status}).`)

  async function hits(path: string, asked: Record<string, string>, signal?: AbortSignal): Promise<{ hits: MeaningHit[]; complete: boolean }> {
    const { status, body } = await ask(`${path}?${new URLSearchParams(asked)}`, {}, signal)
    let said: { hits?: unknown; complete?: unknown } = {}
    try {
      if (status === 200) said = Object(JSON.parse(body)) as typeof said
    } catch {
      /* a page of something in between */
    }
    if (!Array.isArray(said.hits)) throw no(status, body)
    return { hits: said.hits.flatMap(readHit), complete: said.complete === true }
  }

  /** Whether the server said that it does not know search by meaning. It is not asked again on this connection. */
  let unknown = false

  return {
    async state() {
      if (unknown) return null
      const { status, body } = await ask('')
      unknown = status === 404
      if (unknown) return null
      const state = status === 200 ? readState(body) : null
      if (!state) throw no(status, body)
      return state
    },
    async turn(on) {
      const { status, body } = await ask('', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ on }),
      })
      const state = status === 200 || status === 202 ? readState(body) : null
      if (!state) throw no(status, body)
      return state
    },
    search: (query, limit, signal) =>
      hits('/search', { q: [...query].slice(0, LONGEST_QUESTION).join(''), limit: String(limit) }, signal),
    related: (path, limit, signal) => hits('/related', { path: canonicalPath(path), limit: String(limit) }, signal),
  }
}
