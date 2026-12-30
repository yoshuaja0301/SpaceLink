// @ts-check
/**
 * A made-up service with AI models, in the test process. No test asks a real one.
 *
 * It speaks as the three services and as a program on one's own PC, for answers
 * and for recordings:
 *
 *     /claude/v1/messages    /openai/v1/responses             /gemini/v1beta/interactions
 *     /claude/v1/models      /openai/v1/models                /gemini/v1beta/models
 *                            /openai/v1/audio/transcriptions
 *     /v1/chat/completions   /v1/audio/transcriptions   /v1/models   /api/tags   /api/show
 *
 * `SPACELINK_MODELS_AT=<url>` sends a server to the first three; `<url>` itself is
 * the address of the program on one's own PC.
 *
 *     const model = await startModel()
 *     model.next('answer', answer(says('It is Rust.', [1, 'We chose Rust'])), { status: 529 })
 *     model.always('answer', (request) => (request.json().response_format ? { status: 400 } : '{}'))
 *     ...
 *     const request = await model.until('answer')
 *     expect(request.headers['x-api-key']).toBe('a key')
 *     await model.close()
 *
 * What the real ones refuse is refused here too (`request.refused` says why), so a
 * wrong request does not pass because a made-up service is kinder than a real one.
 * It is stricter in one thing: a field that SpaceLink has no reason to send is
 * refused, among them those in which a service likes to be told who asks.
 */
import { createServer } from 'node:http'

/** @typedef {'claude' | 'openai' | 'gemini' | 'own'} Kind */
/** @typedef {'answer' | 'listen' | 'list' | 'tags' | 'show'} What */
/** @typedef {{ from: number, to: number, speaker?: string | null, text: string }} Part in milliseconds */
/**
 * @typedef {object} Request
 * @property {Kind} kind
 * @property {What | null} what null for a path nobody has
 * @property {string} method
 * @property {string} path with what stands behind the `?`
 * @property {import('node:http').IncomingHttpHeaders} headers
 * @property {string[]} rawHeaders name, value, name, value, as they were sent
 * @property {Buffer} body
 * @property {boolean} whole false when the other side left while it was still sending
 * @property {number} at when it had come, by `performance.now()`
 * @property {string | null} refused why the service did not take it
 * @property {() => string} text
 * @property {() => any} json
 * @property {() => Promise<FormData>} form
 * @property {Promise<'sent' | 'left' | 'torn'>} over `left`: the other side let go first; `torn`: this one did
 */
/**
 * What is answered. A text by itself is `{ text }`.
 *
 * `hold` and `tear` count the events: before 0 nothing but the head was sent, and
 * -1 is before the head.
 *
 * @typedef {object} Told
 * @property {string | string[]} [text] what the model writes; a list is sent in just these pieces
 * @property {number} [piece] letters in one piece, 24 when nothing is said
 * @property {string} [model] who says that it answered: another one than was asked for
 * @property {string | string[]} [first] what others wrote before, who began and declined; only `claude` has that
 * @property {boolean} [think] it thinks before it writes
 * @property {number} [thought] it thinks for so many tokens first unless it is told not to, and they count into the
 *   room for the answer: when they fill it, no answer comes; only `own` has that
 * @property {boolean} [deaf] it thinks also when it is told not to
 * @property {number} [pings] signs of life before the text; only `claude` and `own` have them
 * @property {number | null} [read] tokens; null: it does not say
 * @property {number | null} [written] with what it thought; the one that answers, and not those that declined
 * @property {'whole' | 'room' | 'refused' | 'broken' | 'cut'} [end] `broken`: it says itself that something went wrong;
 *   `cut`: the stream ends, and its last event never came
 * @property {string} [error] a code instead of the end, after the text
 * @property {string} [language]
 * @property {Part[]} [parts] what is heard in a recording; times and speakers are told to those that ask for them
 * @property {number} [status] anything but 200 is no stream
 * @property {Record<string, string>} [headers]
 * @property {unknown} [body] sent as it is when it is a text, else as JSON
 * @property {string | Buffer} [raw] sent as it is, in place of all the events
 * @property {(step: number) => unknown} [hold] waited for before each step
 * @property {number} [slow] milliseconds between two events
 * @property {number} [tear] the connection breaks at this step
 * @property {number} [bytes] no more than so many in one go, wherever that cuts
 * @property {boolean} [together] all events in one go
 * @property {boolean} [crlf] lines end as on Windows
 */
/** @typedef {string | Told} Reply */
/** @typedef {Reply | ((request: Request) => Reply | Promise<Reply>)} Given */

const J = JSON.stringify
export const KINDS = /** @type {const} */ (['claude', 'openai', 'gemini', 'own'])

/** A sentence as a model gives it. @param {string} text @param {...[number, string]} sources number of the passage, and quote */
export const says = (text, ...sources) => ({ sources: sources.map(([passage, quote]) => ({ passage, quote })), text })

/** The whole of an answer. Without sentences nothing was found. @param {...{ sources: unknown[], text: string }} sentences */
export const answer = (...sentences) =>
  J({ found: sentences.length ? 'yes' : 'no', sentences, missing: sentences.length ? '' : 'The notes do not say it.' })

/** Something to wait for, and what lets it go on. */
export function gate() {
  let open = () => {}
  const opened = new Promise((done) => (open = () => done(undefined)))
  return { open, opened }
}

/* ------------------------------------------------------------ streams */

/** @param {string} name @param {unknown} data */
const event = (name, data) => `event: ${name}\ndata: ${typeof data === 'string' ? data : J(data)}\n\n`

/** @param {Told} told */
function pieces({ text = '', piece = 24 }) {
  if (Array.isArray(text)) return text
  const letters = [...text]
  return Array.from({ length: Math.ceil(letters.length / piece) }, (_, at) => letters.slice(at * piece, (at + 1) * piece).join(''))
}

/** What a model thinks: nothing of it may ever be shown. */
const THOUGHT = 'Two passages say {"text":"thought, not said"}.'

/** @param {Told} told @param {string} asked */
function claudeStream(told, asked) {
  const { first = [], think, pings = 1, read = 412, written = 57, end = 'whole', error } = told
  const declined = [first].flat()
  const model = told.model ?? (declined.length ? 'claude-opus-5' : asked)
  const chain = [asked, ...declined.slice(1).map((_, at) => `${asked}-${at + 2}`), model]
  const kept = { cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const silent = read === null || written === null
  /** Whether another one than was asked for has answered. */
  const handed = declined.length > 0 || model !== asked
  /** @type {string[]} */
  const out = []
  let index = 0
  const send = (/** @type {{ type: string } & Record<string, unknown>} */ data) => out.push(event(data.type, data))
  /** @param {object} content @param {object[]} deltas */
  const block = (content, deltas) => {
    send({ type: 'content_block_start', index, content_block: content })
    for (const delta of deltas) send({ type: 'content_block_delta', index, delta })
    send({ type: 'content_block_stop', index })
    index += 1
  }
  const text = (/** @type {string[]} */ list) => block({ type: 'text', text: '' }, list.map((one) => ({ type: 'text_delta', text: one })))
  send({
    type: 'message_start',
    message: {
      id: 'msg_01', type: 'message', role: 'assistant',
      // Without one that declined, the beginning already names who answers.
      model: declined.length ? asked : model,
      content: [], stop_reason: null, stop_sequence: null, stop_details: null,
      usage: silent ? {} : { input_tokens: read, ...kept, output_tokens: 1 },
    },
  })
  for (let at = 0; at < pings; at += 1) send({ type: 'ping' })
  declined.forEach((begun, at) => {
    if (begun) text([begun])
    const trigger = { type: 'refusal', category: 'cyber' }
    block({ type: 'fallback', from: { model: chain[at] }, to: { model: chain[at + 1] }, trigger }, [])
  })
  if (think) {
    const deltas = [{ type: 'thinking_delta', thinking: THOUGHT }, { type: 'signature_delta', signature: 'EqQBCgIYAhIM' }]
    block({ type: 'thinking', thinking: '', signature: '' }, deltas)
  }
  const list = pieces(told)
  if (list.length) text(list)
  if (error) {
    send({ type: 'error', error: { type: error, message: 'x' }, request_id: 'req_01' })
    return out
  }
  if (end === 'cut') return out
  const reasons = { whole: 'end_turn', room: 'max_tokens', refused: 'refusal', broken: 'schema_enforcement_failed' }
  const details = { type: 'refusal', category: 'cyber', explanation: 'This request was declined.', recommended_model: null }
  // Each of those that declined read all of it, and wrote what it had begun.
  const each = (/** @type {string} */ type, /** @type {string} */ name, /** @type {number | null} */ wrote) =>
    ({ type, model: name, input_tokens: read, output_tokens: wrote, ...kept })
  const iterations = [...declined.map((begun, at) => each('message', chain[at], begun ? 20 : 0)), each('fallback_message', model, written)]
  send({
    type: 'message_delta',
    delta: { stop_reason: reasons[end], stop_sequence: null, stop_details: end === 'refused' ? details : null },
    usage: silent ? {} : { ...(handed ? { input_tokens: read } : {}), output_tokens: written, ...(handed ? { iterations } : {}) },
  })
  send({ type: 'message_stop' })
  return out
}

/** @param {Told} told @param {string} asked */
function openaiStream(told, asked) {
  const { model = asked, think, read = 412, written = 57, end = 'whole', error } = told
  /** @type {string[]} */
  const out = []
  const send = (/** @type {{ type: string } & Record<string, unknown>} */ data) => out.push(event(data.type, { ...data, sequence_number: out.length }))
  const usage = read === null || written === null ? null : {
    input_tokens: read, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
    output_tokens: written, output_tokens_details: { reasoning_tokens: think ? Math.floor(written / 2) : 0 }, total_tokens: read + written,
  }
  const response = (/** @type {string} */ status, more = {}) =>
    ({ id: 'resp_01', object: 'response', created_at: 1798243200, status, error: null, incomplete_details: null, model, output: [], store: false, usage: null, ...more })
  const last = (/** @type {string} */ status, more = {}) => send({ type: `response.${status}`, response: response(status, { usage, ...more }) })
  send({ type: 'response.created', response: response('in_progress') })
  send({ type: 'response.in_progress', response: response('in_progress') })
  if (think) {
    const item = { id: 'rs_01', type: 'reasoning', summary: [] }
    send({ type: 'response.output_item.added', output_index: 0, item })
    send({ type: 'response.reasoning_summary_text.delta', item_id: 'rs_01', output_index: 0, summary_index: 0, delta: THOUGHT })
    send({ type: 'response.output_item.done', output_index: 0, item })
  }
  const at = { item_id: 'msg_01', output_index: think ? 1 : 0, content_index: 0 }
  const item = (/** @type {string} */ status, /** @type {unknown[]} */ content) =>
    ({ output_index: at.output_index, item: { id: 'msg_01', type: 'message', status, role: 'assistant', content } })
  const part = (/** @type {string} */ text) => ({ type: 'output_text', text, annotations: [], logprobs: [] })
  const list = pieces(told)
  const whole = list.join('')
  if (list.length || end === 'refused') send({ type: 'response.output_item.added', ...item('in_progress', []) })
  if (list.length) {
    send({ type: 'response.content_part.added', ...at, part: part('') })
    for (const delta of list) send({ type: 'response.output_text.delta', ...at, delta, logprobs: [], obfuscation: 'kZ' })
  }
  if (error) {
    last('failed', { error: { code: error, message: 'x' } })
    return out
  }
  if (end === 'cut') return out
  if (end === 'broken') last('failed', { error: { code: 'server_error', message: 'x' } })
  else if (end === 'room') last('incomplete', { incomplete_details: { reason: 'max_output_tokens' } })
  else if (end === 'refused') {
    send({ type: 'response.refusal.delta', ...at, delta: 'I cannot help with that.' })
    send({ type: 'response.refusal.done', ...at, refusal: 'I cannot help with that.' })
    last('completed')
  } else {
    if (list.length) {
      send({ type: 'response.output_text.done', ...at, text: whole, logprobs: [] })
      send({ type: 'response.content_part.done', ...at, part: part(whole) })
      send({ type: 'response.output_item.done', ...item('completed', [part(whole)]) })
    }
    last('completed')
  }
  return out
}

/** Here what was thought is not among what was written, and has a number of its own. @param {number} read @param {number} written @param {number} [thought] */
const geminiUsage = (read, written, thought = 0) => ({
  total_tokens: read + written, total_input_tokens: read, input_tokens_by_modality: [{ modality: 'text', tokens: read }],
  total_cached_tokens: 0, total_output_tokens: written - thought, total_tool_use_tokens: 0, total_thought_tokens: thought,
})

/** @param {Told} told @param {string} asked */
function geminiStream(told, asked) {
  const { model = asked, think, read = 412, written = 57, end = 'whole', error } = told
  /** @type {string[]} */
  const out = []
  const send = (/** @type {string} */ event_type, /** @type {object} */ data) => out.push(event(event_type, { ...data, event_type }))
  const interaction = (/** @type {string} */ status, more = {}) => ({ interaction: { id: 'v1_01', status, ...more, object: 'interaction', model } })
  send('interaction.created', interaction('in_progress'))
  send('interaction.status_update', { interaction_id: 'v1_01', status: 'in_progress' })
  let index = 0
  if (think) {
    send('step.start', { index, step: { type: 'thought' } })
    send('step.delta', { index, delta: { type: 'thought_summary', content: { type: 'text', text: THOUGHT } } })
    send('step.delta', { index, delta: { signature: 'EqQBCgIYAhIM', type: 'thought_signature' } })
    send('step.stop', { index })
    index += 1
  }
  const list = pieces(told)
  if (list.length) {
    send('step.start', { index, step: { type: 'model_output' } })
    for (const text of list) send('step.delta', { index, delta: { text, type: 'text' } })
  }
  const code = error ?? (end === 'refused' ? 'safety' : undefined)
  if (code) {
    send('error', { error: { message: 'x', code } })
    return out
  }
  if (end === 'cut') return out
  if (list.length) send('step.stop', { index })
  const usage = read === null || written === null ? {} : { usage: geminiUsage(read, written, think ? Math.floor(written / 2) : 0) }
  send('interaction.completed', interaction({ whole: 'completed', room: 'incomplete', broken: 'failed', refused: '' }[end], usage))
  out.push(event('done', '[DONE]'))
  return out
}

/** @param {Told} told @param {string} asked @param {any} said */
function ownStream(told, asked, said) {
  const thought = told.thought && (told.deaf || said.reasoning_effort !== 'none') ? told.thought : 0
  const isFull = thought > 0 && thought >= said.max_tokens
  if (isFull) told = { ...told, text: '', end: 'room', written: said.max_tokens }
  const { model = asked, think, pings = 0, read = 412, written = 57 + thought, end = 'whole', error } = told
  const line = (/** @type {unknown} */ data) => `data: ${typeof data === 'string' ? data : J(data)}\n\n`
  const chunk = (/** @type {object[]} */ choices, more = {}) => line({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1798243200, model, choices, ...more })
  const says = (/** @type {object} */ delta, /** @type {string | null} */ finish_reason = null) => chunk([{ index: 0, delta, finish_reason }])
  const out = [says({ role: 'assistant', content: '' }), ...Array.from({ length: pings }, () => ': ping\n\n')]
  if (thought) out.push(says({ content: '', reasoning: THOUGHT }))
  if (think) out.push(says({ content: '', reasoning: THOUGHT }), says({ content: `<think>\n${THOUGHT}\n</think>\n\n` }))
  for (const content of pieces(told)) out.push(says({ content }))
  if (error || end === 'broken') {
    out.push(line({ error: { message: 'x', type: error ?? 'api_error', param: null, code: null } }))
    return out
  }
  if (end === 'cut') return out
  out.push(says({}, { whole: 'stop', room: 'length', refused: 'content_filter' }[end]))
  if (read !== null && written !== null) out.push(chunk([], { usage: { prompt_tokens: read, completion_tokens: written, total_tokens: read + written } }))
  out.push(line('[DONE]'))
  return out
}

const STREAMS = { claude: claudeStream, openai: openaiStream, gemini: geminiStream, own: ownStream }

/* ------------------------------------------------------------ recordings */

/** @param {Kind} kind @param {Told} told @param {any} said @param {FormData | null} form */
function heard(kind, told, said, form) {
  const { parts = [], read = 1920, written = 40 } = told
  const text = typeof told.text === 'string' ? told.text : parts.map((part) => part.text).join('')
  const { language } = told
  if (kind === 'gemini') {
    const mode = said.generation_config?.transcription_config?.mode
    const seconds = (/** @type {number} */ ms) => `${(ms / 1000).toFixed(3)}s`
    const annotations = parts.flatMap(({ from, to, speaker, text: part }) => {
      const about = { ...(speaker && mode?.diarization_mode === 'speaker' ? { speaker } : {}), language_code: language ?? 'en' }
      if (!mode?.timestamp_granularities?.includes('word')) return [{ type: 'word_info', text: part.trim(), ...about }]
      // Each word by itself, and none of the blanks between them.
      const words = part.match(/\S+/g) ?? []
      const each = (to - from) / words.length
      return words.map((word, at) =>
        ({ type: 'word_info', text: word, ...about, start_offset: seconds(from + at * each), end_offset: seconds(from + (at + 1) * each) }))
    })
    return {
      id: 'v1_02', status: 'completed', object: 'interaction', model: told.model ?? said.model,
      steps: [{ id: 'step_001', type: 'model_output', content: [{ type: 'text', text, ...(annotations.length ? { annotations } : {}) }] }],
      ...(read === null || written === null ? {} : { usage: geminiUsage(read, written) }),
    }
  }
  if (kind === 'openai') {
    const about = { text, languages: language ? [{ code: language }] : [] }
    if (read === null || written === null) return about
    return { ...about, usage: { type: 'tokens', input_tokens: read, output_tokens: written, total_tokens: read + written } }
  }
  if (form?.get('response_format') !== 'verbose_json') return { text }
  const segments = parts.map(({ from, to, text: said }, id) => ({ id, start: from / 1000, end: to / 1000, text: said }))
  // A program at home says the language only when it was told it.
  const known = language ?? form.get('language')
  return { task: 'transcribe', ...(known ? { language: known } : {}), duration: (parts.at(-1)?.to ?? 0) / 1000, text, segments }
}

/* ------------------------------------------------------------ lists */

/** @param {boolean} supported */
const can = (supported) => ({ supported })

/** @param {string} id @param {string} display_name @param {boolean} low whether it can be told to think less */
const claude = (id, display_name, low) => ({
  type: 'model', id, display_name, created_at: '2026-11-18T00:00:00Z', max_input_tokens: 1000000, max_tokens: 128000,
  capabilities: { image_input: can(true), structured_outputs: can(true), effort: low ? { ...can(true), low: can(true) } : can(false) },
})
/** @param {string} id @param {string} displayName @param {boolean} [thinking] */
const gemini = (id, displayName, thinking) => ({
  name: `models/${id}`, displayName, inputTokenLimit: 1048576, outputTokenLimit: 65536,
  supportedGenerationMethods: ['generateContent', 'countTokens'], ...(thinking ? { thinking } : {}),
})

/** The models that are there when a test says nothing else. An entry is as the service writes it. */
const MODELS = () => ({
  /** @type {any[]} */
  claude: [
    claude('claude-opus-5-6', 'Claude Opus 5.6', true),
    claude('claude-sonnet-5-6', 'Claude Sonnet 5.6', true),
    claude('claude-haiku-5-5', 'Claude Haiku 5.5', false),
  ],
  /** @type {any[]} */
  openai: ['gpt-6.2-sol', 'gpt-transcribe'].map((id) => ({ id, object: 'model', created: 1798243200, owned_by: 'system' })),
  /** @type {any[]} */
  gemini: [gemini('gemini-helium', 'Gemini Helium', true), gemini('gemini-transcribe-1', 'Gemini Transcribe 1')],
  /** `capabilities` is told by `/api/show`, everything else by `/api/tags`. @type {any[]} */
  own: [{ name: 'gemma4:12b', capabilities: ['completion', 'vision'] }, { name: 'qwen3:8b', capabilities: ['completion', 'tools'] }],
})

/** @param {any[]} models @param {(model: any) => string} name @param {string | null} after @param {number} most */
function page(models, name, after, most) {
  const from = after === null ? 0 : models.findIndex((one) => name(one) === after) + 1
  return { some: models.slice(from, from + most), more: models.length > from + most }
}

/* ------------------------------------------------------------ what is refused */

const FIELDS = {
  claude: ['model', 'max_tokens', 'stream', 'system', 'messages', 'output_config', 'fallbacks'],
  openai: ['model', 'instructions', 'input', 'max_output_tokens', 'store', 'stream', 'text', 'reasoning'],
  gemini: ['model', 'system_instruction', 'input', 'store', 'stream', 'response_format', 'generation_config'],
  own: ['model', 'messages', 'temperature', 'max_tokens', 'stream', 'stream_options', 'reasoning_effort', 'response_format'],
}
/** How much a program at home can be told to think. */
const EFFORTS = ['none', 'low', 'medium', 'high']
const HEARING = {
  openai: ['file', 'model', 'response_format', 'languages[]', 'prompt', 'keywords[]'],
  own: ['file', 'model', 'response_format', 'language', 'prompt', 'temperature'],
}
export const CLAUDE_VERSION = '2026-10-21'
export const TAKES_OVER = 'server-side-fallback-2026-07-01'

/**
 * Every object of a form has to say that nothing else may be in it, and for some also
 * that all of it must be.
 * @param {any} schema @param {boolean} all @returns {string | null}
 */
function looseForm(schema, all) {
  if (!schema || typeof schema !== 'object') return null
  if (Array.isArray(schema)) return schema.map((one) => looseForm(one, all)).find(Boolean) ?? null
  if (schema.type === 'object') {
    if (schema.additionalProperties !== false) return 'an object of the form lets other fields in'
    if (all && Object.keys(schema.properties ?? {}).some((name) => !schema.required?.includes(name))) return 'a field of the form may be missing'
  }
  return Object.values(schema).map((one) => looseForm(one, all)).find(Boolean) ?? null
}

/** @param {Kind} kind @param {Request} request @param {any} body @returns {string | null} */
function wrongAnswer(kind, { headers }, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'the body is no JSON object'
  const odd = Object.keys(body).find((name) => !FIELDS[kind].includes(name))
  if (odd) return `there is no reason to send ${odd}`
  if (typeof body.model !== 'string' || !body.model) return 'no model'
  // The real ones would answer in one piece. Nobody here reads that.
  if (body.stream !== true) return 'not asked for as a stream'
  if (kind === 'claude') {
    if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1) return 'no max_tokens'
    if (!Array.isArray(body.messages) || body.messages[0]?.role !== 'user') return 'no message of a user'
    if ('fallbacks' in body && !String(headers['anthropic-beta'] ?? '').split(/\s*,\s*/).includes(TAKES_OVER)) return 'fallbacks without its header'
    return looseForm(body.output_config?.format?.schema, false)
  }
  if (kind === 'openai') {
    if (!body.input?.length) return 'no input'
    const format = body.text?.format
    if (format?.type === 'json_schema' && !format.name) return 'the form has no name'
    return format?.strict ? looseForm(format.schema, true) : null
  }
  if (kind === 'gemini') return body.input?.length ? null : 'no input'
  if (!Array.isArray(body.messages) || !body.messages.length) return 'no messages'
  if ('reasoning_effort' in body && !EFFORTS.includes(body.reasoning_effort)) return 'nobody can think that much'
  return body.response_format?.type === 'json_schema' && !body.response_format.json_schema?.schema ? 'a form without its schema' : null
}

/** @param {Kind} kind @param {any} body @param {FormData | null} form @returns {string | null} */
function wrongRecording(kind, body, form) {
  if (kind === 'gemini') {
    const odd = Object.keys(body).find((name) => !FIELDS.gemini.includes(name))
    if (odd) return `there is no reason to send ${odd}`
    if (typeof body.model !== 'string' || !body.model) return 'no model'
    const sound = body.input.find((/** @type {any} */ one) => one?.type === 'audio')
    return sound.data && sound.mime_type ? null : 'a recording without its bytes or its kind'
  }
  if (!form) return 'no form with a file'
  const odd = [...form.keys()].find((name) => !HEARING[kind === 'openai' ? 'openai' : 'own'].includes(name))
  if (odd) return `there is no reason to send ${odd}`
  if (!form.get('model')) return 'no model'
  const file = form.get('file')
  return file instanceof Blob && file.size && file.name ? null : 'no file, or one without a name'
}

/** The word each of them has for a status. @type {Record<Kind, Record<number, string>>} */
const WORDS = {
  claude: {
    401: 'authentication_error', 402: 'billing_error', 403: 'permission_error', 404: 'not_found_error', 413: 'request_too_large',
    429: 'rate_limit_error', 504: 'timeout_error', 529: 'overloaded_error',
  },
  openai: { 401: 'invalid_api_key', 404: 'model_not_found', 429: 'rate_limit_exceeded' },
  gemini: {
    401: 'unauthenticated', 403: 'permission_denied', 404: 'not_found', 429: 'rate_limit_exceeded', 503: 'service_unavailable', 504: 'gateway_timeout',
  },
  own: {},
}

/** An error as each of them writes it. @param {Kind} kind @param {number} status @param {string} message */
function errorOf(kind, status, message) {
  const word = WORDS[kind][status]
  const usual = status < 500 ? 'invalid_request_error' : 'api_error'
  if (kind === 'claude') return { type: 'error', error: { type: word ?? usual, message }, request_id: 'req_01' }
  if (kind === 'gemini') return { error: { message, code: word ?? (status < 500 ? 'invalid_request' : 'api_error') } }
  return { error: { message, type: usual, param: null, code: word ?? null } }
}

/* ------------------------------------------------------------ the service */

/** @type {Record<string, [Kind, What]>} */
const PLACES = {
  'POST /claude/v1/messages': ['claude', 'answer'],
  'GET /claude/v1/models': ['claude', 'list'],
  'POST /openai/v1/responses': ['openai', 'answer'],
  'POST /openai/v1/audio/transcriptions': ['openai', 'listen'],
  'GET /openai/v1/models': ['openai', 'list'],
  'POST /gemini/v1beta/interactions': ['gemini', 'answer'],
  'GET /gemini/v1beta/models': ['gemini', 'list'],
  'POST /v1/chat/completions': ['own', 'answer'],
  'POST /v1/audio/transcriptions': ['own', 'listen'],
  'GET /v1/models': ['own', 'list'],
  'GET /api/tags': ['own', 'tags'],
  'POST /api/show': ['own', 'show'],
}
const LONGEST_WAIT = 10_000

/** With the port of one that was closed it is the same service, there again. @param {{ port?: number }} [options] */
export async function startModel({ port = 0 } = {}) {
  /** @type {Request[]} */
  const requests = []
  /** @type {Partial<Record<What, Given[]>>} */
  const once = {}
  /** @type {Partial<Record<What, Given>>} */
  const ever = {}
  /** @type {Set<() => void>} */
  const waiting = new Set()
  /** What a test got wrong in steering this. @type {unknown[]} */
  const mistakes = []

  const model = {
    url: '',
    port: 0,
    /** Every request that came, also half ones and those that were refused. */
    requests,
    /** What is there; asked for another, it says that there is none. Change it as you like, also between two questions. */
    models: MODELS(),
    /** The one key that is good. null: any for the services, and none is needed at home. @type {Record<Kind, string | null>} */
    keys: { claude: null, openai: null, gemini: null, own: null },
    /** Whether the program at home is the one with `/api/tags` and `/api/show`. */
    tags: true,
    /** Whether the program at home can listen. */
    listens: true,
    /** Fields the program at home has never heard of, and what it says to one that sends them. @type {string[]} */
    unknown: [],
    unknownIs: 400,

    /** What the next ones get, each once and in this order. @param {What} what @param {...Given} replies */
    next(what, ...replies) {
      ;(once[what] ??= []).push(...replies)
    },
    /** What all others get, from now on. @param {What} what @param {Given} [reply] nothing: as at the beginning */
    always(what, reply) {
      if (reply === undefined) delete ever[what]
      else ever[what] = reply
    },
    /** @param {What} what */
    asked: (what) => requests.filter((one) => one.what === what),
    /**
     * The request that came as number `count` of its kind, as soon as it did.
     * @param {What} what @param {number} [count] @returns {Promise<Request>}
     */
    until(what, count = 1) {
      return new Promise((done, fail) => {
        const look = () => {
          const found = model.asked(what)[count - 1]
          if (!found) return
          clearTimeout(timer)
          waiting.delete(look)
          done(found)
        }
        const timer = setTimeout(() => {
          waiting.delete(look)
          const came = requests.map((one) => `${one.method} ${one.path}`).join(', ')
          fail(new Error(`Request number ${count} for "${what}" did not come. There were: ${came || 'none'}`))
        }, LONGEST_WAIT)
        waiting.add(look)
        look()
      })
    },
    /** All that ever reached this service, as one text: to see that something did not. */
    everything: () => requests.map((one) => [`${one.method} ${one.path}`, ...one.rawHeaders, one.text()].join('\n')).join('\n\n'),
    async close() {
      const closed = new Promise((done) => server.close(done))
      server.closeAllConnections()
      await closed
      if (mistakes.length) throw mistakes[0]
    },
  }

  const server = createServer((incoming, outgoing) => {
    void serve(incoming, outgoing).catch((error) => {
      mistakes.push(error)
      outgoing.destroy()
    })
  })

  /** @param {import('node:http').IncomingMessage} incoming @param {import('node:http').ServerResponse} outgoing */
  async function serve(incoming, outgoing) {
    const path = incoming.url ?? '/'
    const { pathname, searchParams } = new URL(path, 'http://127.0.0.1')
    const known = PLACES[`${incoming.method} ${pathname}`]
    const kind = known?.[0] ?? KINDS.find((one) => pathname.startsWith(`/${one}/`)) ?? 'own'
    /** @type {What | null} */
    let what = known?.[1] ?? null
    if (kind === 'own' && !(what === 'listen' ? model.listens : what === 'tags' || what === 'show' ? model.tags : true)) what = null

    /** @type {(how: 'sent' | 'left' | 'torn') => void} */
    let end = () => {}
    /** @type {Request['over']} */
    const over = new Promise((done) => (end = done))
    outgoing.once('finish', () => end('sent'))
    outgoing.once('close', () => end('left'))

    /** @type {Buffer[]} */
    const chunks = []
    let whole = true
    try {
      for await (const chunk of incoming) chunks.push(chunk)
    } catch {
      whole = false
    }
    const body = Buffer.concat(chunks)
    const type = String(incoming.headers['content-type'] ?? '')
    /** @type {Request} */
    const request = {
      kind, what, method: incoming.method ?? '', path, headers: incoming.headers, rawHeaders: incoming.rawHeaders,
      body, whole, at: performance.now(), refused: null, over,
      text: () => body.toString('utf8'),
      json: () => JSON.parse(body.toString('utf8')),
      form: () => new Response(new Uint8Array(body), { headers: { 'content-type': type } }).formData(),
    }
    const said = type.startsWith('application/json') ? readJson(body) : undefined
    const form = type.startsWith('multipart/form-data') ? await request.form().catch(() => null) : null
    // The same address answers questions and hears recordings.
    const sound = Array.isArray(said?.input) && said.input.some((/** @type {any} */ one) => one?.type === 'audio')
    if (kind === 'gemini' && what === 'answer' && sound) request.what = 'listen'

    const refusal = whole ? refuse(request, said, form) : null
    request.refused = refusal?.message ?? null
    requests.push(request)
    for (const look of [...waiting]) look()
    if (!whole) return
    if (refusal) {
      outgoing.writeHead(refusal.status, { 'content-type': 'application/json' }).end(J(errorOf(kind, refusal.status, refusal.message)))
      return
    }

    const given = once[/** @type {What} */ (request.what)]?.shift() ?? ever[/** @type {What} */ (request.what)]
    const reply = typeof given === 'function' ? await given(request) : given
    const told = typeof reply === 'string' ? { text: reply } : (reply ?? {})
    const tear = () => {
      end('torn')
      outgoing.destroy()
    }
    /** Whether to go on. @param {number} step */
    const reach = async (step) => {
      await told.hold?.(step)
      if (told.tear === step) tear()
      return !outgoing.destroyed
    }

    if (!(await reach(-1))) return
    const status = told.status ?? 200
    if (told.body !== undefined || status !== 200 || request.what !== 'answer') {
      const usual = () => (request.what === 'listen' ? heard(kind, told, said, form) : listed(request, searchParams, said))
      const body = told.body ?? (status >= 400 ? errorOf(kind, status, 'x') : status >= 300 ? '' : usual())
      outgoing.writeHead(status, { 'content-type': 'application/json', ...told.headers })
      outgoing.flushHeaders()
      if (await reach(0)) outgoing.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : J(body))
      return
    }

    if (told.first !== undefined && !said.fallbacks) throw new Error('Nobody asked for another model to take over.')
    if (told.pings && (kind === 'openai' || kind === 'gemini')) throw new Error(`${kind} sends no signs of life.`)
    outgoing.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', ...told.headers })
    outgoing.flushHeaders()
    // One that declines or breaks has said nothing, unless a test says what.
    const text = told.text ?? (told.error || (told.end ?? 'whole') !== 'whole' ? '' : answer())
    let events = told.raw === undefined ? STREAMS[kind]({ ...told, text }, said.model, said) : [told.raw]
    if (told.crlf) events = events.map((one) => (typeof one === 'string' ? one.replaceAll('\n', '\r\n') : one))
    if (told.together) events = [Buffer.concat(events.map((one) => Buffer.from(one)))]
    for (const [step, one] of events.entries()) {
      if (step && told.slow) await new Promise((done) => setTimeout(done, told.slow))
      if (!(await reach(step))) return
      const bytes = Buffer.from(one)
      const most = told.bytes ?? (bytes.length || 1)
      for (let at = 0; at < bytes.length; at += most) {
        if (!(await write(outgoing, bytes.subarray(at, at + most)))) return
      }
    }
    if (await reach(events.length)) outgoing.end()
  }

  /** @param {Request} request @param {any} said @param {FormData | null} form @returns {{ status: number, message: string } | null} */
  function refuse(request, said, form) {
    const { kind, what, headers } = request
    if (what === null) return { status: 404, message: 'there is no such path' }
    const bearer = /^Bearer (\S+)$/.exec(headers.authorization ?? '')?.[1]
    const sent = { claude: headers['x-api-key'], openai: bearer, gemini: headers['x-goog-api-key'], own: bearer }[kind]
    const good = model.keys[kind]
    if (good === null ? kind !== 'own' && !sent : sent !== good) return { status: 401, message: 'the key is not one of ours' }
    if (kind === 'claude' && headers['anthropic-version'] !== CLAUDE_VERSION) return { status: 400, message: 'no version, or another one' }
    if (what === 'list' || what === 'tags') return null
    if (what === 'show') {
      if (typeof said?.model !== 'string') return { status: 400, message: 'no model' }
      return find('own', said.model) ? null : { status: 404, message: `there is no model "${said.model}"` }
    }
    const message = what === 'listen' ? wrongRecording(kind, said, form) : wrongAnswer(kind, request, said)
    if (message) return { status: 400, message }
    const odd = kind === 'own' && what === 'answer' && model.unknown.find((name) => name in said)
    if (odd) return { status: model.unknownIs, message: `there is no field ${odd}` }
    const asked = said?.model ?? form?.get('model')
    return find(kind, asked) ? null : { status: 404, message: `there is no model "${asked}"` }
  }

  /** @param {Kind} kind @param {string} name */
  function find(kind, name) {
    const names = { claude: [name], openai: [name], gemini: [`models/${name}`], own: [name, `${name}:latest`] }[kind]
    return model.models[kind].find((one) => names.includes(one.id ?? one.name))
  }

  /** @param {Request} request @param {URLSearchParams} query @param {any} said */
  function listed({ kind, what }, query, said) {
    const all = model.models[kind]
    if (kind === 'claude') {
      const { some, more } = page(all, (one) => one.id, query.get('after_id'), Number(query.get('limit') ?? 20))
      return { data: some, has_more: more, first_id: some[0]?.id ?? null, last_id: some.at(-1)?.id ?? null }
    }
    if (kind === 'openai') return { object: 'list', data: all }
    if (kind === 'gemini') {
      const { some, more } = page(all, (one) => one.name, query.get('pageToken'), Number(query.get('pageSize') ?? 50))
      return { models: some, ...(more ? { nextPageToken: some.at(-1).name } : {}) }
    }
    const details = { format: 'gguf', family: 'gemma4' }
    if (what === 'show') return { details, capabilities: find('own', said.model).capabilities ?? [] }
    if (what === 'tags') {
      const about = { modified_at: '2026-10-03T23:34:03Z', size: 9608350245, digest: 'c6eb396d', details }
      return { models: all.map(({ capabilities: _, ...one }) => ({ model: one.name, ...about, ...one })) }
    }
    return { object: 'list', data: all.map((one) => ({ id: one.name, object: 'model', created: 1798243200, owned_by: 'library' })) }
  }

  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => done(undefined))
  })
  model.port = /** @type {import('node:net').AddressInfo} */ (server.address()).port
  model.url = `http://127.0.0.1:${model.port}`
  return model
}

/** @param {Buffer} body */
function readJson(body) {
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    return undefined
  }
}

/**
 * One piece, and nothing more before it is on its way: else two would become one.
 * @param {import('node:http').ServerResponse} outgoing @param {Buffer} bytes @returns {Promise<boolean>} false when nobody is there any more
 */
const write = (outgoing, bytes) =>
  new Promise((done) => {
    if (outgoing.destroyed) return done(false)
    const left = () => done(false)
    outgoing.once('close', left)
    outgoing.write(bytes, () => {
      outgoing.off('close', left)
      setImmediate(() => done(!outgoing.destroyed))
    })
  })
