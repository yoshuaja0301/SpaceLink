// @ts-check
/**
 * How each service, and a program at home, is spoken to: what it is sent, how its
 * answer is read, how long it is waited for, and what people are told when nothing
 * comes of it.
 *
 * What a service writes about an error is never passed on, and never written down:
 * it may hold a part of the key or of the notes. The status and the codes beside it
 * say enough.
 * `crates/spacelink-server/src/models/` has the same in Rust, and
 * `testing/fixtures/model-streams.json` and `model-errors.json` are what both are
 * held to.
 */
import { Agent as HttpAgent, request as httpRequest } from 'node:http'
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { setTimeout as pause } from 'node:timers/promises'

import { withForm } from './ask.mjs'

/** @typedef {'claude' | 'openai' | 'gemini' | 'own'} Kind */
/**
 * What went wrong, in one word.
 * @typedef {'key' | 'money' | 'day' | 'rights' | 'workspace' | 'model' | 'long' | 'wrong' | 'busy' | 'away' | 'slow' | 'refused' | 'stopped' | 'room' | 'broken' | 'disk'} Why
 */
/** @typedef {{ text: string } | { image: { mime: string, bytes: Uint8Array } }} Part */
/**
 * One request. `ips`: the addresses it may go to, each tried until one takes the
 * connection; without them the name in `origin` is looked up as usual.
 * @typedef {{ kind: Kind, origin: string, ips?: string[] }} Target
 */
/** @typedef {{ method?: string, path: string, headers: Record<string, string>, body?: string | Uint8Array }} Sent */
/** All in milliseconds: to connect, for the first byte, between two pieces, for the whole. @typedef {{ connect: number, first: number, silence: number, whole: number }} Times */

/** @type {readonly Kind[]} */
export const KINDS = ['claude', 'openai', 'gemini', 'own']

/** What the three are called, and where they are. */
export const SERVICES = {
  claude: { service: 'Claude', company: 'Anthropic', origin: 'https://api.anthropic.com' },
  openai: { service: 'OpenAI', company: 'OpenAI', origin: 'https://api.openai.com' },
  gemini: { service: 'Gemini', company: 'Google', origin: 'https://generativelanguage.googleapis.com' },
}

/** A program at home may first load the model. @type {{ outside: Times, own: Times, list: Times, look: Times, again: number[] }} */
export const TIMES = {
  outside: { connect: 10_000, first: 120_000, silence: 60_000, whole: 300_000 },
  own: { connect: 10_000, first: 300_000, silence: 120_000, whole: 900_000 },
  /** Somebody stands before a list. */
  list: { connect: 10_000, first: 20_000, silence: 20_000, whole: 20_000 },
  /** For the look at a program at home before it is sent anything. */
  look: { connect: 10_000, first: 10_000, silence: 10_000, whole: 10_000 },
  again: [1000, 4000],
}
/** Whoever asks for more patience than this is not waited for. */
const LONGEST_WAIT = 20

/* ------------------------------------------------------------ what is sent */

/** With their key, if there is one. @param {Kind} kind @param {string | null | undefined} key @returns {Record<string, string>} */
export function headersFor(kind, key) {
  const agent = { 'user-agent': 'SpaceLink' }
  if (kind === 'claude') return { ...agent, 'x-api-key': key ?? '', 'anthropic-version': '2026-10-21' }
  if (kind === 'gemini') return { ...agent, 'x-goog-api-key': key ?? '' }
  return key ? { ...agent, authorization: `Bearer ${key}` } : agent
}

/** Those of which the service can have another model answer when they decline. */
const HAS_ANOTHER = /^claude-(opus-5(-[56])?|sonnet-5-[56]|fable-5(-[12])?)$/
/** @param {string} model */
export const canTakeOver = (model) => HAS_ANOTHER.test(model)

/**
 * @typedef {{
 *   key?: string | null, model: string, system: string, parts: Part[], schema?: object, most: number, effort?: boolean,
 *   thinks?: boolean, plain?: boolean, alone?: boolean,
 * }} Asked `most`: tokens for the answer. `effort`: it can be told to think less. `thinks`: the
 *   program does not know how it is told not to. `plain`: it does not know what a form is.
 *   `alone`: no other model may take over
 */

/** @param {Uint8Array} bytes */
const base64 = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')

/** What was asked, for each of them; a text alone is sent as a text. @param {Kind} kind @param {Part[]} parts */
function inputFor(kind, parts) {
  if (parts.length === 1 && 'text' in parts[0]) return parts[0].text
  return parts.map((part) => {
    if ('text' in part) return { type: kind === 'openai' ? 'input_text' : 'text', text: part.text }
    const data = base64(part.image.bytes)
    const { mime } = part.image
    if (kind === 'claude') return { type: 'image', source: { type: 'base64', media_type: mime, data } }
    if (kind === 'gemini') return { type: 'image', data, mime_type: mime }
    const url = `data:${mime};base64,${data}`
    return kind === 'openai' ? { type: 'input_image', image_url: url } : { type: 'image_url', image_url: { url } }
  })
}

/**
 * A question. Nothing in it says who asks, also not where a service has a field for it.
 * @param {Kind} kind
 * @param {Asked} asked
 * @returns {Sent}
 */
export function questionFor(kind, { key, model, system, parts, schema, most, effort = false, thinks = false, plain = false, alone = false }) {
  const input = inputFor(kind, parts)
  /** @type {{ path: string, more?: Record<string, string>, body: object }} */
  let sent
  if (kind === 'claude') {
    const other = !alone && canTakeOver(model)
    const output = { ...(effort ? { effort: 'low' } : {}), ...(schema ? { format: { type: 'json_schema', schema } } : {}) }
    sent = {
      path: '/v1/messages',
      more: other ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {},
      body: {
        model, max_tokens: most, stream: true, ...(other ? { fallbacks: 'default' } : {}), system,
        messages: [{ role: 'user', content: input }],
        ...(Object.keys(output).length ? { output_config: output } : {}),
      },
    }
  } else if (kind === 'openai') {
    sent = {
      path: '/v1/responses',
      body: {
        model, instructions: system, input: typeof input === 'string' ? input : [{ role: 'user', content: input }],
        max_output_tokens: most, store: false, stream: true,
        ...(schema ? { text: { format: { type: 'json_schema', name: 'answer', strict: true, schema } } } : {}),
      },
    }
  } else if (kind === 'gemini') {
    sent = {
      path: '/v1beta/interactions',
      body: {
        model, system_instruction: system, input, store: false, stream: true,
        ...(schema ? { response_format: { type: 'text', mime_type: 'application/json', schema } } : {}),
        generation_config: { max_output_tokens: most, ...(effort ? { thinking_level: 'low' } : {}) },
      },
    }
  } else {
    const written = Boolean(schema) && plain
    sent = {
      path: '/v1/chat/completions',
      body: {
        model,
        messages: [{ role: 'system', content: schema && written ? withForm(system, schema) : system }, { role: 'user', content: input }],
        temperature: 0, max_tokens: most, stream: true, stream_options: { include_usage: true },
        // What a model thinks counts into its room, and at home that is soon used up without an answer.
        ...(thinks ? {} : { reasoning_effort: 'none' }),
        ...(schema && !written ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } } } : {}),
      },
    }
  }
  return {
    path: sent.path,
    headers: { 'content-type': 'application/json', ...headersFor(kind, key), ...sent.more },
    body: JSON.stringify(sent.body),
  }
}

/** The list of the models there are. @param {Kind} kind @param {string | null | undefined} key @returns {Sent} */
export function listFor(kind, key) {
  const path = { claude: '/v1/models?limit=1000', openai: '/v1/models', gemini: '/v1beta/models?pageSize=1000', own: '/v1/models' }[kind]
  return { method: 'GET', path, headers: headersFor(kind, key) }
}

/**
 * A recording that is to be written down.
 * @param {'openai' | 'gemini' | 'own'} kind
 * @param {{ key?: string | null, model: string, name: string, mime: string, bytes: Uint8Array, language?: string | null, times?: boolean, speakers?: boolean }} recording
 * @returns {Promise<Sent>}
 */
export async function recordingFor(kind, { key, model, name, mime, bytes, language, times = false, speakers = false }) {
  const headers = headersFor(kind, key)
  if (kind === 'gemini') {
    const mode = {
      type: 'verbatim',
      ...(speakers ? { diarization_mode: 'speaker' } : {}),
      ...(times ? { timestamp_granularities: ['word'] } : {}),
    }
    const body = {
      model, input: [{ type: 'audio', data: base64(bytes), mime_type: mime }], store: false,
      generation_config: { transcription_config: { ...(language ? { language_codes: [language] } : {}), mode } },
    }
    return { path: '/v1beta/interactions', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }
  }
  const form = new FormData()
  form.set('file', new Blob([new Uint8Array(bytes)], { type: mime }), name)
  form.set('model', model)
  form.set('response_format', kind === 'own' ? 'verbose_json' : 'json')
  if (language) form.set(kind === 'own' ? 'language' : 'languages[]', language)
  const written = new Response(form)
  return {
    path: '/v1/audio/transcriptions',
    headers: { 'content-type': String(written.headers.get('content-type')), ...headers },
    body: new Uint8Array(await written.arrayBuffer()),
  }
}

/* ------------------------------------------------------------ what went wrong */

const NO_MONEY =
  /^(credit_balance_exhausted|billing_not_active|(enforced|contract)_spend_limit_reached|insufficient_quota|billing_error|payment_required|.*_(spend|usage)_limit_exceeded)$/
const TOO_LONG = ['context_length_exceeded', 'exceed_context_size_error']
const DECLINED = ['safety', 'prohibited_content', 'blocklist', 'spii', 'recitation', 'content_blocked', 'language']
/** The rules of a service that forbid an answer. */
const FORBIDDEN = ['bio_policy', 'cyber_policy', 'misalignment_policy_violation']
/** What has no code of its own. The text is held against these beginnings, and goes no further. @type {[string, Why][]} */
const BEGINNINGS = [['You have reached your specified ', 'money'], ['This API key is not scoped to a workspace', 'workspace']]

/** @param {string} body @returns {any} */
function errorIn(body) {
  try {
    return JSON.parse(body)?.error
  } catch {
    return undefined
  }
}

/** The codes of an error, from the places where the services put them. Its text is not looked at. @param {any} error */
function codesOf(error) {
  const details = error?.details
  const reasons = Array.isArray(details) ? details.map((one) => one?.reason) : [details?.error_code]
  return [error?.code, error?.type, error?.status, ...reasons].filter((code) => typeof code === 'string')
}

/**
 * What an answer without an answer says.
 * @param {{ kind: Kind, status: number, headers: Record<string, any>, body: string, long?: boolean }} answer
 *   `long`: by our own count, what was sent nearly fills the window
 * @returns {{ why: Why, again: boolean, wait?: number }} `wait`: seconds, when it says how long
 */
export function whyOf({ kind, status, headers, body, long = false }) {
  const error = errorIn(body)
  const codes = codesOf(error)
  const says = (/** @type {string[]} */ ...any) => codes.some((code) => any.includes(code))
  /** @returns {Why} */
  const word = () => {
    if (status === 401 || says('API_KEY_INVALID')) return 'key'
    // Before the status: no waiting helps, whatever it says.
    if (status === 402 || codes.some((code) => NO_MONEY.test(code))) return 'money'
    if (kind === 'gemini' && says('failed_precondition', 'FAILED_PRECONDITION')) return 'money'
    if (says('quota_exceeded')) return 'day'
    if (kind === 'claude' && status === 400 && error?.type === 'invalid_request_error') {
      const known = BEGINNINGS.find(([begins]) => typeof error.message === 'string' && error.message.startsWith(begins))
      if (known) return known[1]
    }
    if (kind === 'openai' && status < 500 && says(...FORBIDDEN)) return 'refused'
    if (status === 404 || says('model_not_found')) return 'model'
    if (status === 403) return 'rights'
    if (status === 413 || says(...TOO_LONG)) return 'long'
    if (kind === 'gemini' && status < 500 && says(...DECLINED)) return 'refused'
    if (kind === 'own' && status === 400 && long) return 'long'
    if (status === 408) return 'slow'
    if ([429, 503, 529].includes(status)) return 'busy'
    return status >= 400 && status < 500 ? 'wrong' : 'away'
  }
  const why = word()
  const after = String(headers['retry-after'] ?? '')
  const wait = /^\d+$/.test(after) ? Number(after) : undefined
  const passes = [429, 500, 502, 503, 504, 529].includes(status) && (why === 'busy' || why === 'away')
  const again = passes && headers['x-should-retry'] !== 'false' && !(wait !== undefined && wait > LONGEST_WAIT)
  return { why, again, ...(again && wait !== undefined ? { wait } : {}) }
}

/** What an error in the middle of an answer says, by its code. @type {Record<string, Why>} */
const IN_THE_MIDDLE = {
  authentication_error: 'key', permission_error: 'rights', not_found_error: 'model', request_too_large: 'long',
  rate_limit_error: 'busy', overloaded_error: 'busy', api_error: 'away', timeout_error: 'away',
  rate_limit_exceeded: 'busy', server_is_overloaded: 'busy', slow_down: 'busy', server_error: 'away', invalid_prompt: 'wrong',
  too_many_requests: 'busy', service_unavailable: 'busy', gateway_timeout: 'away', deadline_exceeded: 'away',
  not_found: 'model', model_not_found: 'model', quota_exceeded: 'day', failed_precondition: 'money',
  ...Object.fromEntries([...DECLINED, ...FORBIDDEN].map((code) => [code, 'refused'])),
}

/** @param {unknown} code @returns {Why} */
function wordOf(code) {
  if (typeof code !== 'string') return 'broken'
  if (NO_MONEY.test(code)) return 'money'
  return Object.hasOwn(IN_THE_MIDDLE, code) ? IN_THE_MIDDLE[code] : 'broken'
}

/** Whoever has these keeps what they were asked for a month, and answers nobody who forbids that. */
const KEEPS_FOR_A_MONTH = /^claude-(opus-5-6$|fable-|mythos-)/

/**
 * What people are told.
 * @param {Why} why
 * @param {{ service: string, model: string, own?: boolean, here?: boolean, address?: string | null }} about
 *   `here`: the program is on the computer of this server. `address`: only for the owner
 */
export function sentenceFor(why, { service, model, own = false, here = false, address = null }) {
  switch (why) {
    case 'key': return `${service} does not accept the key. The owner of this server can put in a new one under Settings, AI models.`
    case 'money': return `The credit or the spending limit at ${service} is used up, so nothing was answered.`
    case 'day': return `What this key may ask ${service} in a day is used up. It works again tomorrow, or once billing is turned on there.`
    case 'workspace':
      return `This key belongs to a whole organization, and ${service} wants one for a single workspace. Make a new key, and under Scope choose a workspace, not Organization.`
    case 'rights': return `${service} does not let this key do that. It may be the region, or what the key is allowed to do.`
    case 'model': return `${service} does not have the model "${model}", or this key may not use it. Choose another under Settings, AI models.`
    case 'long': return 'This is too long for the model to read at once.'
    case 'wrong': {
      const more = ' If your organisation has Anthropic keep no data, this model refuses every request: choose Claude Opus 5.5 or Sonnet 5.6.'
      // Asked only which models there are, no other one helps.
      return `${service} did not accept the request.${model === '' ? '' : ' Another model may work.'}${KEEPS_FOR_A_MONTH.test(model) ? more : ''}`
    }
    case 'busy': return `${service} is busy, or was asked too often. Try again in a minute.`
    case 'away':
      if (!own) return `${service} could not be reached.`
      if (here) return `${service} does not answer. Is it running?`
      return `${service}${address ? ` (${address})` : ''} does not answer. Is it running, and does it accept other computers?`
    case 'slow': return `${service} took too long to answer.`
    case 'refused': return 'The model declined to answer this. The passages below are from your notes.'
    case 'stopped': return 'The answer was stopped, because something was changed on this server. Ask again.'
    case 'room': {
      const more = ' Choose another model, or a higher number for "How much it reads at once", in its program and here under Settings, AI models.'
      return `The model ran out of room before it answered.${own ? more : ''}`
    }
    case 'disk': return 'There is no room left on the disk of this server.'
    default: return "The model's answer could not be read."
  }
}

/** Whether something that waits in line may ask once more later, by itself. Never what costs money and does not change by waiting. @param {Why} why */
export const mayPass = (why) => ['day', 'busy', 'away', 'slow', 'disk'].includes(why)

/* ------------------------------------------------------------ an answer as it comes */

const LARGEST_EVENT = 1024 * 1024
const LARGEST_ANSWER = 2 * 1024 * 1024
const NEWLINE = 10

/** @param {unknown} one */
const counted = (one) => (typeof one === 'number' && Number.isFinite(one) && one > 0 ? Math.round(one) : 0)
/** Null when none of them is a number: nothing said is not the same as nothing used. @param {unknown[]} some */
const sumOf = (...some) => (some.some((one) => typeof one === 'number') ? some.reduce((/** @type {number} */ sum, one) => sum + counted(one), 0) : null)

/** `text` is more of the answer. `again`: all of it counts no more, and this model begins anew. @typedef {{ text: string } | { again: string }} Heard */

/** Reads the stream of an answer, whatever pieces it comes in. */
export class Reader {
  /** @type {Kind} */
  #kind
  /** The line that is not whole yet. @type {Buffer[]} */
  #line = []
  /** @type {string[]} */
  #data = []
  #eventSize = 0
  #size = 0
  /** @type {Heard[]} */
  #heard = []
  /** How it ended; undefined while it goes on. @type {Why | null | undefined} */
  #why
  /** What it says will be its end, before that comes. @type {Why | null | undefined} */
  #ending
  /** @type {any} */
  #usage = null
  /** @type {string | null} */
  #model = null
  /** @type {string | null} */
  #other = null
  /** Of a program that thinks aloud: `before` it is known, `in` its thoughts, `after` them. */
  #thinks
  #held = ''

  /** @param {Kind} kind */
  constructor(kind) {
    this.#kind = kind
    this.#thinks = kind === 'own' ? 'before' : 'after'
  }

  /** Whether nothing that comes now can change it. */
  get over() {
    return this.#why !== undefined
  }

  /** @param {Buffer} piece @returns {Heard[]} */
  push(piece) {
    let from = 0
    while (!this.over) {
      const end = piece.indexOf(NEWLINE, from)
      const some = piece.subarray(from, end === -1 ? piece.length : end)
      this.#eventSize += some.length
      if (this.#eventSize > LARGEST_EVENT) this.#why = 'broken'
      else if (end === -1) {
        if (some.length > 0) this.#line.push(some)
        break
      } else {
        const line = Buffer.concat([...this.#line, some]).toString('utf8')
        this.#line = []
        from = end + 1
        this.#read(line.endsWith('\r') ? line.slice(0, -1) : line)
      }
    }
    const heard = this.#heard
    this.#heard = []
    return heard
  }

  /**
   * Nothing more comes.
   * @returns {{ why: Why | null, read: number | null, written: number | null, model: string | null, other: string | null }}
   *   `other`: another model than the one that was asked wrote it
   */
  end() {
    // A program at home may leave out the very last line; the services do not.
    if (!this.over) this.#why = this.#kind === 'own' && this.#ending !== undefined ? this.#ending : 'broken'
    return { why: /** @type {Why | null} */ (this.#why), model: this.#model, other: this.#other, ...this.#tokens() }
  }

  /** @param {string} line */
  #read(line) {
    if (line.startsWith('data:')) this.#data.push(line.slice(line[5] === ' ' ? 6 : 5))
    if (line !== '') return
    const data = this.#data.join('\n')
    this.#data = []
    this.#eventSize = 0
    if (data === '') return
    if (data === '[DONE]') {
      if (this.#kind === 'own') this.#why = this.#ending ?? null
      return
    }
    /** @type {any} */
    let event
    try {
      event = JSON.parse(data)
    } catch {
      this.#why = 'broken'
      return
    }
    if (event === null || typeof event !== 'object') return
    if (this.#kind === 'claude') this.#claude(event)
    else if (this.#kind === 'openai') this.#openai(event)
    else if (this.#kind === 'gemini') this.#gemini(event)
    else this.#own(event)
  }

  /** @param {unknown} text */
  #add(text) {
    if (typeof text !== 'string' || text === '') return
    this.#size += Buffer.byteLength(text)
    if (this.#size > LARGEST_ANSWER) {
      this.#why = 'broken'
      return
    }
    if (this.#thinks === 'after') this.#heard.push({ text })
    else this.#think(text)
  }

  /** Some programs write what they think before the answer, between two tags. @param {string} text */
  #think(text) {
    const open = '<think>'
    const close = '</think>'
    if (this.#thinks === 'before') {
      const blank = this.#held.length > 0 && text.trim() === '' && /\s$/.test(this.#held)
      this.#held += text
      if (blank) return
      const begins = this.#held.trimStart()
      if (!begins.startsWith(open)) {
        if (open.startsWith(begins)) return
        this.#thinks = 'after'
        this.#heard.push({ text: this.#held })
        this.#held = ''
        return
      }
      this.#thinks = 'in'
    } else this.#held += text
    const end = this.#held.indexOf(close)
    if (end === -1) {
      // The tag can come in pieces; more than that need not be kept.
      this.#held = this.#held.slice(1 - close.length)
      return
    }
    this.#thinks = 'after'
    const rest = this.#held.slice(end + close.length)
    this.#held = ''
    if (rest !== '') this.#heard.push({ text: rest })
  }

  /** The last number of each kind counts, and what is not said again stays. @param {any} usage */
  #uses(usage) {
    if (usage === null || typeof usage !== 'object') return
    const said = Object.entries(usage).filter(([, value]) => value !== null && value !== undefined)
    this.#usage = { ...this.#usage, ...Object.fromEntries(said) }
  }

  #tokens() {
    const usage = this.#usage ?? {}
    if (this.#kind === 'openai') return { read: sumOf(usage.input_tokens), written: sumOf(usage.output_tokens) }
    if (this.#kind === 'gemini') return { read: sumOf(usage.total_input_tokens), written: sumOf(usage.total_output_tokens, usage.total_thought_tokens) }
    if (this.#kind === 'own') return { read: sumOf(usage.prompt_tokens), written: sumOf(usage.completion_tokens) }
    // One entry for each model that was asked, those that declined too: all are paid for.
    const all = Array.isArray(usage.iterations) && usage.iterations.length > 0 ? usage.iterations : [usage]
    return {
      read: sumOf(...all.flatMap((/** @type {any} */ one) => [one?.input_tokens, one?.cache_creation_input_tokens, one?.cache_read_input_tokens])),
      written: sumOf(...all.map((/** @type {any} */ one) => one?.output_tokens)),
    }
  }

  /** @param {any} model */
  #is(model) {
    if (typeof model === 'string' && model !== '') this.#model = model
  }

  /** @param {any} event */
  #claude(event) {
    switch (event.type) {
      case 'message_start':
        this.#is(event.message?.model)
        this.#uses(event.message?.usage)
        break
      case 'content_block_start': {
        const block = event.content_block
        if (block?.type === 'text') this.#add(block.text)
        if (block?.type !== 'fallback') break
        this.#is(block.to?.model)
        this.#other = this.#model
        this.#size = 0
        this.#heard.push({ again: this.#model ?? '' })
        break
      }
      case 'content_block_delta':
        if (event.delta?.type === 'text_delta') this.#add(event.delta.text)
        break
      case 'message_delta':
        this.#uses(event.usage)
        if (typeof event.delta?.stop_reason === 'string') {
          const reasons = { refusal: 'refused', max_tokens: 'room', model_context_window_exceeded: 'room', schema_enforcement_failed: 'broken' }
          const reason = event.delta.stop_reason
          this.#ending = Object.hasOwn(reasons, reason) ? /** @type {any} */ (reasons)[reason] : null
        }
        break
      case 'message_stop': {
        this.#why = this.#ending ?? null
        // Another one can have been asked from the start: then nothing but this tells it.
        const all = this.#usage?.iterations
        if (Array.isArray(all) && all.some((one) => one?.type === 'fallback_message')) this.#other ??= this.#model
        break
      }
      case 'error':
        this.#why = wordOf(event.error?.type)
    }
  }

  /** @param {any} event */
  #openai(event) {
    const { response } = event
    this.#is(response?.model)
    this.#uses(response?.usage)
    if (event.type === 'response.output_text.delta') this.#add(event.delta)
    // Declining is no error there: it ends as if all were well.
    else if (event.type === 'response.refusal.delta') this.#ending = 'refused'
    else if (event.type === 'response.completed') this.#why = this.#ending ?? null
    else if (event.type === 'response.incomplete') this.#why = response?.incomplete_details?.reason === 'content_filter' ? 'refused' : 'room'
    else if (event.type === 'response.failed') this.#why = wordOf(response?.error?.code)
    else if (event.type === 'error') this.#why = wordOf(event.code)
  }

  /** @param {any} event */
  #gemini(event) {
    const { interaction } = event
    this.#is(interaction?.model)
    this.#uses(interaction?.usage)
    if (event.event_type === 'step.delta' && event.delta?.type === 'text') this.#add(event.delta.text)
    else if (event.event_type === 'error') this.#why = wordOf(event.error?.code)
    else if (event.event_type === 'interaction.completed') {
      this.#why = interaction?.status === 'completed' ? null : interaction?.status === 'incomplete' ? 'room' : 'broken'
    }
  }

  /** @param {any} event */
  #own(event) {
    if (event.error) {
      this.#why = 'away'
      return
    }
    this.#is(event.model)
    this.#uses(event.usage)
    const choice = event.choices?.[0]
    this.#add(choice?.delta?.content)
    const reason = choice?.finish_reason
    if (reason) this.#ending = reason === 'length' ? 'room' : reason === 'content_filter' ? 'refused' : null
  }
}

/* ------------------------------------------------------------ a recording, written down */

/** @typedef {{ from: number, to: number, speaker: string | null, text: string }} Spoken in milliseconds */
/** @typedef {{ text: string, language: string | null, parts: Spoken[], read: number | null, written: number | null, why: null }} Written */

/** What programs at home call a language, by its two letters. */
const LANGUAGES = {
  arabic: 'ar', bengali: 'bn', bulgarian: 'bg', chinese: 'zh', croatian: 'hr', czech: 'cs', danish: 'da', dutch: 'nl', english: 'en', finnish: 'fi',
  french: 'fr', german: 'de', greek: 'el', hebrew: 'he', hindi: 'hi', hungarian: 'hu', indonesian: 'id', italian: 'it', japanese: 'ja', javanese: 'jv',
  korean: 'ko', malay: 'ms', norwegian: 'no', persian: 'fa', polish: 'pl', portuguese: 'pt', romanian: 'ro', russian: 'ru', slovak: 'sk', spanish: 'es',
  sundanese: 'su', swedish: 'sv', tagalog: 'tl', tamil: 'ta', thai: 'th', turkish: 'tr', ukrainian: 'uk', urdu: 'ur', vietnamese: 'vi',
}

/** @param {unknown} said */
function languageOf(said) {
  if (typeof said !== 'string') return null
  const word = said.toLowerCase()
  if (/^[a-z]{2}$/.test(word)) return word
  return Object.hasOwn(LANGUAGES, word) ? /** @type {Record<string, string>} */ (LANGUAGES)[word] : null
}

/**
 * What was said in a recording. The texts of the parts, one behind the other, are the whole text.
 * @param {'openai' | 'gemini' | 'own'} kind
 * @param {any} body
 * @param {number} seconds how long the recording is
 * @returns {Written | { why: Why }}
 */
export function writtenDown(kind, body, seconds) {
  const end = Math.round(seconds * 1000)
  /** @param {string} text @param {string | null} language @param {number | null} read @param {number | null} written @returns {Written} */
  const asOne = (text, language, read, written) =>
    ({ text, language, parts: text === '' ? [] : [{ from: 0, to: end, speaker: null, text }], read, written, why: null })
  if (body === null || typeof body !== 'object') return { why: 'broken' }
  if (kind === 'gemini') {
    if (body.status !== 'completed') return { why: body.status === 'incomplete' ? 'room' : 'broken' }
    return wordsOf(body, asOne)
  }
  if (typeof body.text !== 'string') return { why: 'broken' }
  const text = body.text.trim()
  if (kind === 'openai') {
    const language = body.languages?.length === 1 ? languageOf(body.languages[0]?.code) : null
    return asOne(text, language, sumOf(body.usage?.input_tokens), sumOf(body.usage?.output_tokens))
  }
  const language = languageOf(body.language)
  const at = (/** @type {unknown} */ time) => Math.min(end, Math.round((Number(time) || 0) * 1000))
  /** @type {any[]} */
  const said = (Array.isArray(body.segments) ? body.segments : []).filter((/** @type {any} */ one) => typeof one?.text === 'string' && one.text.trim() !== '')
  if (said.length === 0) return asOne(text, language, null, null)
  const parts = said.map((one, i) => ({ from: at(one.start), to: at(one.end), speaker: null, text: i === 0 ? one.text.trimStart() : one.text }))
  return { text, language, parts, read: null, written: null, why: null }
}

/** @param {any} body @param {(text: string, language: string | null, read: number | null, written: number | null) => Written} asOne @returns {Written} */
function wordsOf(body, asOne) {
  /** @type {any[]} */
  const content = (Array.isArray(body.steps) ? body.steps : []).flatMap((/** @type {any} */ step) => step?.content ?? []).filter((/** @type {any} */ one) => one?.type === 'text')
  const text = content.map((one) => one.text ?? '').join('').trim()
  const read = sumOf(body.usage?.total_input_tokens)
  const written = sumOf(body.usage?.total_output_tokens, body.usage?.total_thought_tokens)
  const at = (/** @type {unknown} */ time) => Math.round((parseFloat(String(time)) || 0) * 1000)
  /** Each word, and where the text goes on behind it. */
  let behind = 0
  /** @type {{ word: any, from: number }[]} */
  const words = []
  for (const word of content.flatMap((one) => one.annotations ?? [])) {
    if (word?.type !== 'word_info' || typeof word.text !== 'string' || word.text === '') continue
    const found = text.indexOf(word.text, behind)
    if (found === -1) continue
    // The blank before a word is its own; other signs there belong to the word before.
    const blank = /\s*$/.exec(text.slice(behind, found))?.[0].length ?? 0
    words.push({ word, from: words.length === 0 ? 0 : found - blank })
    behind = found + word.text.length
  }
  if (words.length === 0) return asOne(text, null, read, written)
  /** @type {Map<string, number>} */
  const languages = new Map()
  for (const { word } of words) {
    const language = languageOf(String(word.language_code ?? '').split('-')[0])
    if (language) languages.set(language, (languages.get(language) ?? 0) + 1)
  }
  const most = [...languages].sort(([, a], [, b]) => b - a)[0]
  return {
    text,
    language: most ? most[0] : null,
    parts: words.map(({ word, from }, i) => ({
      from: at(word.start_offset), to: at(word.end_offset), speaker: typeof word.speaker === 'string' ? word.speaker : null,
      text: text.slice(from, words[i + 1]?.from),
    })),
    read, written, why: null,
  }
}

/* ------------------------------------------------------------ the models there are */

/**
 * What the list of a service says of a model. Null is "it does not say".
 * @typedef {{ id: string, name: string, looks: boolean | null, listens: boolean | null, outside: boolean, effort: boolean }} Model
 */
/** @typedef {{ answer: string | null, look: string | null, listen: string | null }} Usual */

/** These do something else than answer, look or listen. */
const SOMETHING_ELSE = /embed|tts|image|realtime|moderation|sora|rerank/i
const LISTENS = /transcribe/
export const MOST_MODELS = 500

const USUAL = {
  claude: { answer: 'claude-opus-5-6', look: 'claude-opus-5-6', listen: null },
  openai: { answer: 'gpt-6.2-sol', look: 'gpt-6.2-sol', listen: 'gpt-transcribe' },
  gemini: { answer: 'gemini-helium', look: 'gemini-helium', listen: 'gemini-transcribe-1' },
}

/** Whether a program at home hands this model's questions on to somebody else. @param {{ id: string, tag?: any }} entry */
export function runsElsewhere({ id, tag }) {
  return Boolean(tag?.remote_host) || Boolean(tag?.remote_model) || /[:-]cloud$/i.test(id)
}

/**
 * The entries of a list of a program at home, whichever of the two ways it says them.
 * @param {any} list what `/v1/models` says
 * @param {any} tags what `/api/tags` says, null when it does not know that
 * @returns {{ id: string, tag?: any, about?: any }[]}
 */
export function entriesOf(list, tags) {
  const entries = tags ? (tags.models ?? []).map((/** @type {any} */ tag) => ({ id: tag?.name, tag })) : (list?.data ?? []).map((/** @type {any} */ about) => ({ id: about?.id, about }))
  return entries.filter((/** @type {any} */ { id }) => typeof id === 'string' && id !== '')
}

/** What counts of all that a program at home says of a model. @param {any} said */
export function canOf(said) {
  const can = said?.capabilities
  return Array.isArray(can) ? { capabilities: ['completion', 'vision', 'audio'].filter((one) => can.includes(one)) } : {}
}

/**
 * The models a list comes to, and those to begin with.
 * @param {Kind} kind
 * @param {{ list?: any, tags?: any, shows?: Record<string, any> }} said `shows`: what a program at home says of each
 * @returns {{ models: Model[], usual: Usual }}
 */
export function modelsOf(kind, { list, tags = null, shows = {} }) {
  /** @type {Map<string, Model>} */
  const models = new Map()
  /** Those that can look or listen, and nothing else. @type {Set<string>} */
  const silent = new Set()
  const put = (/** @type {Omit<Model, 'name'> & { name?: unknown }} */ { name, ...model }) => {
    if (typeof model.id !== 'string' || model.id === '' || models.has(model.id) || models.size >= MOST_MODELS) return
    models.set(model.id, { id: model.id, name: typeof name === 'string' && name !== '' ? name : model.id, looks: model.looks, listens: model.listens, outside: model.outside, effort: model.effort })
  }
  if (kind === 'own') {
    for (const { id, tag, about } of entriesOf(list, tags)) {
      const can = Object.hasOwn(shows, id) && Array.isArray(shows[id]?.capabilities) ? shows[id].capabilities : null
      const takes = Array.isArray(about?.architecture?.input_modalities) ? about.architecture.input_modalities : null
      if (SOMETHING_ELSE.test(id) || (can && !can.includes('completion') && !can.includes('audio'))) continue
      if (can && !can.includes('completion')) silent.add(id)
      put({
        id, outside: runsElsewhere({ id, tag }), effort: false,
        looks: can ? can.includes('vision') : takes ? takes.includes('image') : null,
        listens: can ? can.includes('audio') : takes ? takes.includes('audio') : null,
      })
    }
    const all = [...models.values()].filter(({ id }) => !silent.has(id))
    return { models: [...models.values()], usual: { answer: all[0]?.id ?? null, look: all.find(({ looks }) => looks)?.id ?? null, listen: null } }
  }
  /** @type {any[]} */
  const entries = (kind === 'gemini' ? list?.models : list?.data) ?? []
  for (const one of entries) {
    if (typeof (kind === 'gemini' ? one?.name : one?.id) !== 'string') continue
    if (kind === 'claude') {
      const { image_input: image, effort } = one.capabilities ?? {}
      const looks = typeof image?.supported === 'boolean' ? image.supported : null
      put({ id: one.id, name: one.display_name, looks, listens: false, outside: true, effort: effort?.supported === true && effort.low?.supported === true })
    } else if (kind === 'openai') {
      const listens = LISTENS.test(one.id)
      if (!SOMETHING_ELSE.test(one.id)) put({ id: one.id, looks: listens ? false : null, listens, outside: true, effort: false })
    } else if (one.supportedGenerationMethods?.includes?.('generateContent')) {
      const id = one.name.replace(/^models\//, '')
      const listens = LISTENS.test(id)
      put({ id, name: one.displayName, looks: !listens, listens, outside: true, effort: one.thinking === true })
    }
  }
  const there = (/** @type {string | null} */ id) => (id !== null && models.has(id) ? id : null)
  const { answer, look, listen } = USUAL[kind]
  return { models: [...models.values()], usual: { answer: there(answer), look: there(look), listen: there(listen) } }
}

/* ------------------------------------------------------------ the connection */

/** Why nothing came. Its message says nothing of what was sent. */
export class Trouble extends Error {
  /** @param {Why} why @param {{ again?: boolean, wait?: number, status?: number, sent?: boolean }} [about] `sent`: they had it, and refused nothing */
  constructor(why, { again = false, wait, status, sent = false } = {}) {
    super(`The model did not answer: ${why}`)
    this.why = why
    this.again = again
    this.wait = wait
    this.status = status
    this.sent = sent
  }
}

// Agents of our own: the usual ones may go through a proxy that somebody set for
// other programs, and that one could read along.
const agents = { http: new HttpAgent({ keepAlive: false }), https: new HttpsAgent({ keepAlive: false }) }

/** @param {string} origin such as `http://192.168.1.20:11434` */
function placeOf(origin) {
  const { protocol, hostname, port, host } = new URL(origin)
  const name = hostname.replace(/^\[|\]$/g, '')
  return { secure: protocol === 'https:', name, host, port: Number(port) || (protocol === 'https:' ? 443 : 80) }
}

/**
 * Send a request, and give its answer as it comes. Nobody follows it elsewhere.
 * @param {Target} target
 * @param {Sent} sent
 * @param {{ times: Times, signal?: AbortSignal, until?: number }} about `until`: when the whole has to be over
 * @returns {Promise<{ status: number, headers: Record<string, any>, ip: string, pieces: AsyncGenerator<Buffer, void, void>, close: () => void }>}
 */
export async function send(target, sent, { times, signal, until = Date.now() + times.whole }) {
  const connectBy = Math.min(until, Date.now() + times.connect)
  /** @type {unknown} */
  let last = new Trouble('away')
  for (const ip of target.ips ?? [null]) {
    if (signal?.aborted) throw new Trouble('stopped')
    try {
      return await sendTo(ip, target, sent, { times, signal, until, connectBy })
    } catch (error) {
      last = error
      // Another address of the same name may have somebody who listens.
      if (!(error instanceof NoConnection)) throw error
    }
  }
  throw last
}

class NoConnection extends Trouble {}

/**
 * @param {string | null} ip
 * @param {Target} target
 * @param {Sent} sent
 * @param {{ times: Times, signal?: AbortSignal, until: number, connectBy: number }} about
 */
async function sendTo(ip, { kind, origin }, { method = 'POST', path, headers, body }, { times, signal, until, connectBy }) {
  const { secure, name, host, port } = placeOf(origin)
  const length = body === undefined ? {} : { 'content-length': String(Buffer.byteLength(body)) }
  const request = (secure ? httpsRequest : httpRequest)({
    host: ip ?? name, port, method, path: `${new URL(origin).pathname.replace(/\/$/, '')}${path}`,
    headers: { host, ...headers, ...length }, agent: secure ? agents.https : agents.http,
    ...(secure && isIP(name) === 0 ? { servername: name } : {}),
  })
  let isConnected = false
  let hasBegun = false
  /** Why we let go of it ourselves: whoever reads it is only told that it broke. @type {Trouble | null} */
  let given = null
  const giveUp = (/** @type {Why} */ why) => {
    given ??= new Trouble(why, { sent: isConnected })
    request.destroy(given)
  }
  /** @returns {Trouble} */
  const troubleOf = () => {
    if (given) return given
    if (hasBegun) return new Trouble('broken', { sent: true })
    // Nobody at home listens there: in a second still nobody does.
    return isConnected ? new Trouble('away', { again: true }) : new NoConnection('away', { again: kind !== 'own' })
  }
  const stop = () => giveUp('stopped')
  const close = () => {
    signal?.removeEventListener('abort', stop)
    request.destroy()
  }
  /** Whoever waits longer than that gets nothing. @template T @param {Promise<T>} promise @param {number} by */
  const inTime = async (promise, by) => {
    const timer = setTimeout(() => giveUp('slow'), Math.max(0, Math.min(by, until) - Date.now()))
    try {
      return await promise
    } catch {
      close()
      throw troubleOf()
    } finally {
      clearTimeout(timer)
    }
  }
  /** @type {Promise<import('node:http').IncomingMessage>} */
  const answered = new Promise((resolve, reject) => {
    request.once('response', resolve)
    // It can break more than once, and nobody may be waiting.
    request.on('error', reject)
  })
  answered.catch(() => {})
  /** @type {Promise<string>} */
  const connected = new Promise((resolve, reject) => {
    request.once('error', reject)
    request.once('socket', (socket) =>
      socket.once(secure ? 'secureConnect' : 'connect', () => {
        isConnected = true
        resolve(socket.remoteAddress ?? ip ?? '')
      }),
    )
  })
  connected.catch(() => {})
  signal?.addEventListener('abort', stop, { once: true })
  request.end(body)
  const at = await inTime(connected, connectBy)
  const firstBy = Date.now() + times.first
  const response = await inTime(answered, firstBy)

  async function* pieces() {
    try {
      const coming = response[Symbol.asyncIterator]()
      for (let by = firstBy; ; by = Date.now() + times.silence) {
        const { done, value } = await inTime(coming.next(), by)
        if (given) throw given
        if (done) return
        hasBegun = true
        yield value
      }
    } finally {
      close()
    }
  }
  return { status: response.statusCode ?? 0, headers: response.headers, ip: ip ?? at, pieces: pieces(), close }
}

/** The body of an answer that is no stream. @param {AsyncIterable<Buffer>} pieces @param {number} most in bytes */
async function wholeOf(pieces, most) {
  /** @type {Buffer[]} */
  const all = []
  let size = 0
  for await (const piece of pieces) {
    size += piece.length
    if (size > most) throw new Trouble('broken')
    all.push(piece)
  }
  return Buffer.concat(all).toString('utf8')
}

const LARGEST_ERROR = 64 * 1024
const LARGEST_LIST = 4 * 1024 * 1024

/** What an answer without an answer comes to. @param {Kind} kind @param {Awaited<ReturnType<typeof send>>} answer @param {boolean} [long] */
async function troubleIn(kind, { status, headers, pieces }, long) {
  // The status alone says enough when the rest does not come.
  const body = await wholeOf(pieces, LARGEST_ERROR).catch(() => '')
  const { why, again, wait } = whyOf({ kind, status, headers, body, long })
  return new Trouble(why, { again, wait, status })
}

/**
 * One request whose answer is one piece of JSON.
 * @param {Target} target
 * @param {Sent} sent
 * @param {{ times: Times, signal?: AbortSignal, until?: number, most?: number }} about `most`: in bytes
 * @returns {Promise<{ said: any, ip: string }>}
 */
export async function askOnce(target, sent, { most = LARGEST_LIST, ...about }) {
  const answer = await send(target, sent, about)
  if (answer.status !== 200) throw await troubleIn(target.kind, answer)
  const body = await wholeOf(answer.pieces, most)
  try {
    return { said: JSON.parse(body), ip: answer.ip }
  } catch {
    throw new Trouble('broken', { status: 200, sent: true })
  }
}

/** Only whether there is something at an address: its status. @param {Target} target @param {Sent} sent @param {{ times: Times, signal?: AbortSignal, until?: number }} about */
export async function statusOf(target, sent, about) {
  const { status, ip, close } = await send(target, sent, about)
  close()
  return { status, ip }
}

/**
 * Do it, and once or twice more when it is worth it.
 * @template T
 * @param {() => Promise<T>} work
 * @param {{ again: number[], signal?: AbortSignal, until: number }} about
 * @returns {Promise<T>}
 */
export async function withPatience(work, { again, signal, until }) {
  for (let tried = 0; ; tried += 1) {
    try {
      return await work()
    } catch (error) {
      if (!(error instanceof Trouble) || !error.again || tried >= again.length) throw error
      // Not all at the same moment, or whoever was too busy is so again.
      const wait = error.wait === undefined ? again[tried] * (1 + Math.random() / 5) : error.wait * 1000
      if (Date.now() + wait >= until) throw error
      await pause(wait, undefined, { signal }).catch(() => {
        throw new Trouble('stopped')
      })
    }
  }
}

/** What is known of a connection only since it was asked. @typedef {{ thinks?: boolean, plain?: boolean, alone?: boolean }} Learnt */

/**
 * @typedef {{
 *   why: Why | null, asked: boolean, status?: number, text: string,
 *   read: number | null, written: number | null, other: string | null,
 * }} Said `asked`: it has the question and did not refuse it, also when nobody waited for the answer. `text`: all it
 *   wrote, also what counts no more. `other`: the model that took over
 */

/**
 * Ask a question, and give the answer as it comes.
 * @param {Target} target
 * @param {Asked} asked
 * @param {{
 *   times: Times, again?: number[], signal?: AbortSignal, learnt?: Learnt, long?: boolean,
 *   mayGo?: () => Promise<boolean>, onHeard: (heard: Heard) => void | Promise<void>,
 * }} about `mayGo`: whether what is asked may still be sent, which is found out before each time
 * @returns {Promise<Said>}
 */
export async function converse(target, asked, { times, again = [], signal, learnt = {}, long = false, mayGo, onHeard }) {
  const { kind } = target
  const until = Date.now() + times.whole
  const reader = new Reader(kind)
  /** @type {string[]} */
  const text = []
  let isAsked = false

  const begin = async () => {
    /** The things a service or a program may not know yet, and is asked without then. @type {Learnt} */
    const now = { ...learnt }
    for (;;) {
      if (mayGo && !(await mayGo())) throw new Trouble('stopped')
      const answer = await send(target, questionFor(kind, { ...asked, ...now }), { times, signal, until })
      if (answer.status === 200) {
        Object.assign(learnt, now)
        return answer
      }
      const trouble = await troubleIn(kind, answer, long)
      const isNew = (answer.status === 400 || (kind === 'own' && answer.status === 422)) && (trouble.why === 'wrong' || (trouble.why === 'long' && long))
      if (isNew && kind === 'claude' && !now.alone && canTakeOver(asked.model)) now.alone = true
      else if (isNew && kind === 'own' && !now.thinks) now.thinks = true
      // It does not say which of the two it was, and the other one is worth keeping.
      else if (isNew && kind === 'own' && !now.plain && asked.schema) Object.assign(now, { plain: true, thinks: learnt.thinks })
      else throw trouble
    }
  }

  const said = (/** @type {Why | null} */ why, /** @type {number | undefined} */ status) => {
    const { read, written, other } = reader.end()
    return { why, asked: isAsked, status, text: text.join(''), read, written, other }
  }
  try {
    const answer = await withPatience(begin, { again, signal, until })
    isAsked = true
    for await (const piece of answer.pieces) {
      for (const heard of reader.push(piece)) {
        if ('text' in heard) text.push(heard.text)
        await onHeard(heard)
        if (signal?.aborted) throw new Trouble('stopped')
      }
      if (reader.over) break
    }
    return said(reader.end().why, 200)
  } catch (error) {
    if (!(error instanceof Trouble)) throw error
    const status = isAsked ? 200 : error.status
    isAsked ||= error.sent
    return said(error.why, status)
  }
}
