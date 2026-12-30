// @ts-check
/**
 * Asking a model through a server, and the file that says which models there are.
 *
 * As with the keys, the file is written here as it is specified and not by the
 * server under test. What a question asks for is worked out here a second time,
 * from the cases both servers are held to: what reaches a model is compared
 * whole, not searched for a few words.
 */
import { mkdir, readFile, rename, utimes, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { hashOf, until } from './historyUnderTest.mjs'

/** @typedef {import('./historyUnderTest.mjs').Vault} Vault */
/** @typedef {import('./accessUnderTest.mjs').Caller} Caller */
/** @typedef {import('./modelUnderTest.mjs').Kind} Kind */
/** @typedef {import('./modelUnderTest.mjs').Request} Request */
/** @typedef {Awaited<ReturnType<typeof import('./modelUnderTest.mjs').startModel>>} Model */
/** @typedef {{ path: string, hash: string, from: number, to: number }} Place */
/** @typedef {{ event: string, data: any }} Event */

/** @param {string} name @returns {any} */
export const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const PROMPT = fixture('ask-prompt')
const STREAMS = fixture('model-streams')
const ERRORS = fixture('model-errors')

export const INSTRUCTIONS = PROMPT.instructions
/** As it has to stand in the request, letter by letter: a model writes the fields in this order. */
export const FORM = JSON.stringify(PROMPT.schema)

/** Keys nobody ever had, each with something in it to look for. @type {Record<Kind, string>} */
export const MODEL_KEYS = {
  claude: 'made-up-claude-key-Qx71Zv',
  openai: 'made-up-openai-key-Lm42Ty',
  gemini: 'made-up-gemini-key-Rd93Ub',
  own: 'made-up-own-key-Wc58Ea',
}
/** @type {Record<Kind, string>} */
export const IDS = { claude: 'c-c1a0de000001', openai: 'c-09e0a1000002', gemini: 'c-9e3101000003', own: 'c-0b0000000004' }
/** @type {Record<Kind, string>} */
export const NAMED = { claude: 'claude-opus-5-6', openai: 'gpt-6.2-sol', gemini: 'gemini-helium', own: 'gemma4:12b' }
/** @type {Record<Kind, string>} */
export const SERVICES = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini', own: 'Ollama here' }
/** @type {Record<Kind, string>} */
export const COMPANIES = { claude: 'Anthropic', openai: 'OpenAI', gemini: 'Google', own: '' }
/** Which of them say that they can think less, and so are told to. @type {Record<Kind, boolean>} */
const EFFORT = { claude: true, openai: false, gemini: true, own: false }

/** Beside the accounts, as the keys. @param {Vault} vault */
export const modelsFileOf = (vault) => join(vault.home, 'pc', 'models.json')
/** @param {Vault} vault */
export const useFileOf = (vault) => join(vault.home, 'pc', 'models-use.json')

/**
 * Everything connected, and one of them in use for answers.
 *
 * @param {Model} model
 * @param {Kind | null} [kind]
 * @param {Record<string, unknown>} [more]
 * @returns {any}
 */
export function settingsFor(model, kind = 'claude', more = {}) {
  const { claude, openai, gemini } = IDS
  return {
    version: 1,
    connections: [
      { id: claude, kind: 'claude', name: 'Claude', key: MODEL_KEYS.claude, added: '2026-12-01' },
      { id: openai, kind: 'openai', name: 'OpenAI', key: MODEL_KEYS.openai, added: '2026-12-02' },
      { id: gemini, kind: 'gemini', name: 'Gemini', key: MODEL_KEYS.gemini, added: '2026-12-03' },
      { id: IDS.own, kind: 'own', name: SERVICES.own, address: model.url, key: MODEL_KEYS.own, window: 16384, keptTo: null, added: '2026-12-04' },
    ],
    uses: { answer: kind && useOf(kind), look: null, listen: null },
    who: 'owner',
    keep: [],
    keepHidden: true,
    limit: 300000,
    hours: 3,
    ...more,
  }
}

/** @param {Kind} kind @param {Record<string, unknown>} [more] */
export const useOf = (kind, more = {}) => ({ connection: IDS[kind], model: NAMED[kind], outside: kind !== 'own', effort: EFFORT[kind], ...more })

/**
 * Put a file beside the accounts whole, in the place of the old one, as a server does.
 *
 * @param {string} file
 * @param {unknown} content a text as it is, all else as JSON
 */
export async function putBeside(file, content) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(`${file}.new`, typeof content === 'string' ? content : JSON.stringify(content, null, 2), { mode: 0o600 })
  await rename(`${file}.new`, file)
}

/** @param {Vault} vault @param {unknown} settings */
export const writeModels = (vault, settings) => putBeside(modelsFileOf(vault), settings)
/** @param {Vault} vault */
export const readModels = async (vault) => JSON.parse(await readFile(modelsFileOf(vault), 'utf8'))

/** A note that was changed for the last time on a day. @param {Vault} vault @param {string} path @param {string | Buffer} text @param {string} [day] */
export async function noteOf(vault, path, text, day = '2026-09-01') {
  await vault.write(path, text)
  const at = new Date(`${day}T12:00:00Z`)
  await utimes(join(vault.root, path), at, at)
}

/** Lines of a note as it is now. @param {Vault} vault @param {string} path @param {number} [from] @param {number} [to] @returns {Promise<Place>} */
export const placeIn = async (vault, path, from = 1, to = from) => ({ path, hash: hashOf(await vault.read(path)), from, to })

/* ------------------------------------------------------------ the answer */

/**
 * Ask, and read what comes as it comes.
 *
 * Every line is held against the form of the stream: an app that reads it by the
 * letter must not have to guess.
 *
 * @param {Caller} caller
 * @param {unknown} body
 */
export async function asking(caller, body) {
  const controller = new AbortController()
  const answer = await caller.call('/api/models/ask', {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), signal: controller.signal,
  })
  /** @type {Event[]} */
  const events = []
  /** What was sent, letter by letter. */
  let raw = ''
  let waits = 0
  /** @type {'open' | 'ended' | 'broken' | 'cancelled'} */
  let state = 'open'
  const streamed = String(answer.headers.get('content-type')).startsWith('text/event-stream')
  const pump = (async () => {
    const decoder = new TextDecoder()
    let rest = ''
    if (!answer.body) return
    for await (const chunk of /** @type {any} */ (answer.body)) {
      const text = decoder.decode(chunk, { stream: true })
      raw += text
      if (!streamed) continue
      const blocks = (rest + text).split('\n\n')
      rest = /** @type {string} */ (blocks.pop())
      for (const block of blocks) {
        if (block === ': wait') waits += 1
        else events.push(readEvent(block))
      }
    }
    if (rest) throw new Error(`the stream ends in the middle of something: ${rest}`)
  })().then(
    () => void (state = 'ended'),
    (error) => {
      state = controller.signal.aborted ? 'cancelled' : 'broken'
      if (state === 'broken') events.push({ event: 'broken', data: String(error?.cause ?? error) })
    },
  )
  return {
    status: answer.status,
    headers: answer.headers,
    events,
    raw: () => raw,
    waits: () => waits,
    state: () => state,
    /** Wait for an event of this name. @param {string} name @param {number} [count] @returns {Promise<any>} what it says */
    async until(name, count = 1) {
      const found = await until(() => events.filter((one) => one.event === name)[count - 1] ?? (state !== 'open' && 'over'))
      if (!found || found === 'over') throw new Error(`no ${name} came; there were ${JSON.stringify(events)}`)
      return found.data
    },
    /** All of it, once it is over. */
    async over() {
      await pump
      return { status: answer.status, events, raw, waits, state, ...(streamed ? partsOf(events) : { refusal: refusalOf(raw) }) }
    },
    cancel: () => (controller.abort(), pump),
  }
}

/** @param {string} raw */
function refusalOf(raw) {
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** @param {string} block @returns {Event} */
function readEvent(block) {
  const found = /^event: ([a-z]+)\ndata: (\{.*\})$/.exec(block)
  if (!found) throw new Error(`this is no event: ${JSON.stringify(block)}`)
  return { event: found[1], data: JSON.parse(found[2]) }
}

/** The parts of a stream, which is a start, what was said, and one of two ends. @param {Event[]} events */
function partsOf(events) {
  const of = (/** @type {string} */ name) => events.filter((one) => one.event === name).map((one) => one.data)
  const [start, end, failed] = [of('start')[0], of('end')[0], of('failed')[0]]
  return { start, sentences: of('sentence'), left: of('left'), again: of('again'), end, failed }
}

/** Ask and wait for the whole answer. @param {Caller} caller @param {unknown} body @returns {Promise<any>} */
export const asked = async (caller, body) => (await asking(caller, body)).over()

/** Whether a stream is one: a start first, one end last, and nothing after it. @param {Event[]} events */
export function wellFormed(events) {
  const names = events.map((one) => one.event)
  return names[0] === 'start' && ['end', 'failed'].includes(/** @type {string} */ (names.at(-1)))
    && names.filter((name) => ['start', 'end', 'failed'].includes(name)).length === 2
}

/* ------------------------------------------------------------ what reached the model */

/** What the user is taken to have said, as each kind carries it. @param {Request} request @returns {string} */
export function messageOf(request) {
  const body = request.json()
  return request.kind === 'claude' ? body.messages[0].content : request.kind === 'own' ? body.messages[1].content : body.input
}

/** Stands in the place of the random mark. */
const MARK = '<mark>'

/** @param {Request} request @returns {string} the mark of this one request */
export function markOf(request) {
  const found = /^<notes-([0-9a-f]{16})>\n/.exec(messageOf(request))
  if (!found) throw new Error(`the message begins without a mark: ${messageOf(request).slice(0, 80)}`)
  return found[1]
}

/**
 * The message a question comes to, letter by letter.
 *
 * @param {{ number: number, path: string, headings?: string[], day: string, text: string }[]} passages
 * @param {string} question
 * @param {{ mark?: string, said?: string[], earlier?: string[] }} [more] `said`: the lines about passages that belong together
 */
export function messageWith(passages, question, { mark = MARK, said = [], earlier = [] } = {}) {
  const each = passages.map(({ number, path, headings = [], day, text }) => `[${number}] ${[path, ...headings].join(' > ')} (${day})\n${text}`)
  return `<notes-${mark}>\n${each.join('\n\n')}\n</notes-${mark}>\n${said.map((line) => `${line}\n`).join('')}\n${
    earlier.length ? `Earlier questions, for what words like "it" mean:\n${earlier.map((one) => `- ${one}\n`).join('')}\n` : ''}Question: ${question}`
}

/** The message, with its mark taken out. @param {Request} request */
export const plainMessage = (request) => messageOf(request).replaceAll(markOf(request), MARK)

/** Whether another model may go on when this one declines. @param {string} model */
const canHandOver = (model) => STREAMS.takesOver.some((/** @type {any} */ one) => one.model === model && one.asked)

/** How many tokens a text is taken for. @param {string} text */
export const tokens = (text) => {
  const plain = [...text].filter((letter) => letter < '\u0080').length
  return Math.ceil((2 * plain) / 7) + [...text].length - plain
}

/**
 * The whole request a service may get, as the cases have it.
 *
 * @param {Kind} kind
 * @param {{ message: string, model?: string, effort?: boolean, key?: string | null, most?: number, plain?: boolean, thinks?: boolean, handsOver?: boolean }} said
 * @returns {{ path: string, headers: Record<string, string>, body: any }}
 */
export function requestWith(kind, { message, model = NAMED[kind], effort = EFFORT[kind], key = MODEL_KEYS[kind], most, plain = false, thinks = false, handsOver = canHandOver(model) }) {
  const like = STREAMS.requests.find((/** @type {any} */ { kind: other, asked: was, gives }) =>
    other === kind && was.effort === effort && (was.key === null) === (key === null || plain || thinks) && Boolean(was.plain) === plain && Boolean(was.thinks) === thinks && 'fallbacks' in gives.body === handsOver)
  if (!like) throw new Error(`no case for a request to ${kind} like this`)
  /** @type {Record<string, unknown>} */
  const filled = {
    [like.asked.model]: model, 'test-key-not-real': key, 'Bearer test-key-not-real': `Bearer ${key}`, 'Answer from the notes.': INSTRUCTIONS,
    '<system with the form under it>': PROMPT.plain, 'Question: why Rust?': message, '<schema>': PROMPT.schema,
  }
  /** @param {any} value @returns {any} */
  const fill = (value) => {
    if (typeof value === 'string') return filled[value] ?? value
    if (Array.isArray(value)) return value.map(fill)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, name === 'max_tokens' && most ? most : fill(one)]))
    return value
  }
  const { path, headers, body } = like.gives
  return { path: kind === 'own' ? path : `/${kind}${path}`, headers: { ...fill(headers), ...((plain || thinks) && key ? { authorization: `Bearer ${key}` } : {}) }, body: fill(body) }
}

/** What a request says beyond what every request over HTTP has to say. @param {Request} request */
export function headersOf(request) {
  const needed = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'accept'])
  /** @type {Record<string, string>} */
  const said = {}
  for (let at = 0; at < request.rawHeaders.length; at += 2) {
    const name = request.rawHeaders[at].toLowerCase()
    if (!needed.has(name)) said[name] = name in said ? `${said[name]}, ${request.rawHeaders[at + 1]}` : request.rawHeaders[at + 1]
  }
  return said
}

/* ------------------------------------------------------------ what people are told */

/**
 * The sentence for a word.
 *
 * @param {string} why
 * @param {{ kind?: Kind, service?: string, model?: string, form?: 'outside' | 'own' | 'owner' | 'here', address?: string }} [about]
 */
export function sentenceFor(why, { kind = 'claude', service = SERVICES[kind], model = NAMED[kind], form = kind === 'own' ? 'here' : 'outside', address = '' } = {}) {
  const words = ERRORS.words.find((/** @type {any} */ one) => one.why === why)
  const more = ERRORS.also.find((/** @type {any} */ one) => one.why === why && one.models.some((/** @type {string} */ name) =>
    (name.endsWith('*') ? model.startsWith(name.slice(0, -1)) : model === name)))
  return words[form].replace('{S}', () => service).replace('{model}', () => model).replace('{address}', () => address) + (more ? ` ${more.sentence}` : '')
}
