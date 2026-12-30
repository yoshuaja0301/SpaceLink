// @vitest-environment node
/**
 * The made-up service with models, looked at by itself: it has to speak as the
 * real ones say they do, or everything that is tested against it is tested
 * against a mistake. What they say is in `model-streams.json`.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { request as ask } from 'node:http'
import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CLAUDE_VERSION, KINDS, TAKES_OVER, answer, gate, says, startModel } from './testing/modelUnderTest.mjs'

const FIXTURES = fileURLToPath(new URL('./testing/fixtures/', import.meta.url))
const read = (/** @type {string} */ name) => JSON.parse(readFileSync(`${FIXTURES}${name}`, 'utf8'))
const streams = read('model-streams.json')
const { schema, instructions, plain } = read('ask-prompt.json')
const KEY = 'test-key-not-real'

/** @type {Awaited<ReturnType<typeof startModel>>} */
let model
beforeEach(async () => {
  model = await startModel()
})
afterEach(() => model.close())

const PATHS = { claude: '/claude/v1/messages', openai: '/openai/v1/responses', gemini: '/gemini/v1beta/interactions', own: '/v1/chat/completions' }
const LISTS = { claude: '/claude/v1/models?limit=1000', openai: '/openai/v1/models', gemini: '/gemini/v1beta/models?pageSize=1000', own: '/v1/models' }
const HEADERS = {
  claude: { 'x-api-key': KEY, 'anthropic-version': CLAUDE_VERSION },
  openai: { authorization: `Bearer ${KEY}` },
  gemini: { 'x-goog-api-key': KEY },
  own: {},
}
const BODIES = {
  claude: { model: 'claude-opus-5-6', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'Why?' }] },
  openai: { model: 'gpt-6.2-sol', input: 'Why?', stream: true },
  gemini: { model: 'gemini-helium', input: 'Why?', stream: true },
  own: { model: 'gemma4:12b', messages: [{ role: 'user', content: 'Why?' }], stream: true },
}
/** @typedef {keyof typeof PATHS} Kind */

/** @param {string} path @param {RequestInit} [how] */
const get = (path, how) => fetch(model.url + path, { redirect: 'manual', ...how })
/** @param {Kind} kind @param {object} [more] fields of the body @param {Record<string, string>} [headers] @param {AbortSignal} [signal] */
const question = (kind, more = {}, headers = {}, signal = undefined) =>
  get(PATHS[kind], { method: 'POST', headers: { 'content-type': 'application/json', ...HEADERS[kind], ...headers }, body: JSON.stringify({ ...BODIES[kind], ...more }), signal })

/** The events of a stream, without what only keeps the line open. @param {string} text */
const eventsOf = (text) =>
  text.replaceAll('\r\n', '\n').split('\n\n').filter(Boolean).flatMap((one) => {
    const name = /^event: ?(.*)$/m.exec(one)?.[1] ?? null
    const data = [...one.matchAll(/^data: ?(.*)$/gm)].map((line) => line[1]).join('\n')
    if (!data) return []
    return [{ name, data: data === '[DONE]' ? data : JSON.parse(data) }]
  })
/** @param {ReturnType<typeof eventsOf>} events */
const textOf = (events) =>
  events.map(({ data }) => {
    if (data.type === 'content_block_delta') return data.delta.type === 'text_delta' ? data.delta.text : ''
    if (data.type === 'response.output_text.delta') return data.delta
    if (data.event_type === 'step.delta') return data.delta.type === 'text' ? data.delta.text : ''
    return data.choices?.[0]?.delta.content ?? ''
  }).join('')

/** What fields something has and of what sort they are, down to the last. @param {any} value @returns {any} */
const shape = (value) => {
  if (Array.isArray(value)) return value.slice(0, 1).map(shape)
  if (value === null || typeof value !== 'object') return value === null ? 'null' : typeof value
  return Object.fromEntries(Object.keys(value).sort().map((name) => [name, shape(value[name])]))
}
const named = (/** @type {{ name: string | null, data: any }} */ { name, data }) => JSON.stringify([name, data.type ?? data.event_type ?? null, shape(data)])

/** The shapes of all events a service is said to send. @param {Kind} kind */
function documented(kind) {
  const all = new Set()
  for (const one of streams.answers) {
    if (one.kind !== kind) continue
    const text = one.sent.map((/** @type {any} */ piece) => (typeof piece === 'string' ? piece : '')).join('')
    // Some of them are broken on purpose.
    for (const piece of text.replaceAll('\r\n', '\n').split('\n\n')) {
      try {
        for (const event of eventsOf(piece)) all.add(named(event))
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
  }
  return all
}

describe('the files both servers are held to', () => {
  const files = ['addresses', 'ask-check', 'ask-prompt', 'inert-cases', 'keep-cases', 'model-errors', 'model-streams']

  it.each(files)('%s begins with what it is and how it is read', (name) => {
    const value = read(`${name}.json`)
    expect(Object.keys(value).slice(0, 2)).toEqual(['about', 'read'])
    expect(value.about.length).toBeGreaterThan(20)
    expect(Array.isArray(value.read)).toBe(true)
  })

  it('and so does the one the app shares with the memory', () => {
    const value = JSON.parse(readFileSync(fileURLToPath(new URL('../src/core/ask/alike-cases.json', import.meta.url)), 'utf8'))
    expect(Object.keys(value).slice(0, 2)).toEqual(['about', 'read'])
  })

  it('no case is there twice', () => {
    for (const name of files) {
      for (const [group, cases] of Object.entries(read(`${name}.json`))) {
        if (!Array.isArray(cases)) continue
        const told = cases.map((one) => JSON.stringify(one))
        expect(told.filter((one, at) => told.indexOf(one) !== at), `${name}, ${group}`).toEqual([])
      }
    }
  })

  it('there is nothing in them that looks like a real key', () => {
    for (const name of readdirSync(FIXTURES).filter((one) => one.endsWith('.json'))) {
      expect(readFileSync(FIXTURES + name, 'utf8')).not.toMatch(/sk-(?:ant|proj)-[\w-]{20}|AIza[\w-]{30}/)
    }
  })
})

describe('what it sends', () => {
  const ENDS = /** @type {const} */ (['whole', 'room', 'refused', 'broken', 'cut'])

  it.each(KINDS)('%s: every event looks like one of those that are documented', async (kind) => {
    const known = documented(kind)
    const told = [
      ...ENDS.map((end) => ({ text: 'Rust.', end, think: true })),
      ...ENDS.map((end) => ({ text: '', end })),
      { text: 'Rust.', error: { claude: 'overloaded_error', openai: 'server_error', gemini: 'api_error', own: 'api_error' }[kind] },
      ...(kind === 'claude' ? [{ first: 'It was', text: 'Rust.' }, { first: ['', 'It'], model: 'claude-opus-4-8', text: 'Rust.' }, { model: 'claude-opus-5', text: 'Rust.' }] : []),
    ]
    for (const one of told) {
      model.next('answer', one)
      const response = await question(kind, kind === 'claude' ? { fallbacks: 'default' } : {}, kind === 'claude' ? { 'anthropic-beta': TAKES_OVER } : {})
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toMatch(/^text\/event-stream/)
      const events = eventsOf(await response.text())
      expect(events.filter((event) => !known.has(named(event))), JSON.stringify(one)).toEqual([])
      expect(textOf(events).endsWith(one.text)).toBe(true)
    }
  })

  it('claude: the order, and the last word', async () => {
    model.next('answer', { text: 'It is Rust.', piece: 6, read: 100, written: 7 })
    const events = eventsOf(await (await question('claude')).text())
    expect(events.map((one) => one.name)).toEqual(['message_start', 'ping', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop'])
    expect(events.every((one) => one.name === one.data.type)).toBe(true)
    expect(events[0].data.message).toMatchObject({ model: 'claude-opus-5-6', usage: { input_tokens: 100 } })
    expect(events.at(-2)?.data).toMatchObject({ delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } })
  })

  it('claude: one declines in the middle and another begins anew, and each says what it cost', async () => {
    model.next('answer', { first: 'It was', text: 'It is Rust.', model: 'claude-opus-4-8', read: 100, written: 7 })
    const events = eventsOf(await (await question('claude', { fallbacks: 'default' }, { 'anthropic-beta': `other, ${TAKES_OVER}` })).text())
    const blocks = events.filter((one) => one.name === 'content_block_start').map((one) => one.data)
    expect(blocks.map((one) => [one.index, one.content_block.type])).toEqual([[0, 'text'], [1, 'fallback'], [2, 'text']])
    expect(blocks[1].content_block).toMatchObject({ from: { model: 'claude-opus-5-6' }, to: { model: 'claude-opus-4-8' } })
    expect(textOf(events)).toBe('It wasIt is Rust.')
    expect(events[0].data.message.model).toBe('claude-opus-5-6')
    const { iterations } = events.at(-2)?.data.usage
    expect(iterations.map((/** @type {any} */ one) => [one.type, one.model, one.input_tokens, one.output_tokens])).toEqual([
      ['message', 'claude-opus-5-6', 100, 20],
      ['fallback_message', 'claude-opus-4-8', 100, 7],
    ])
  })

  it('openai: the order, the numbers of the events, and the last word', async () => {
    model.next('answer', { text: 'It is Rust.', piece: 6, read: 100, written: 7 })
    const events = eventsOf(await (await question('openai')).text())
    expect(events.map((one) => one.name)).toEqual([
      'response.created', 'response.in_progress', 'response.output_item.added', 'response.content_part.added', 'response.output_text.delta', 'response.output_text.delta',
      'response.output_text.done', 'response.content_part.done', 'response.output_item.done', 'response.completed',
    ])
    expect(events.map((one) => one.data.sequence_number)).toEqual(events.map((_, at) => at))
    expect(events.at(-1)?.data.response).toMatchObject({ status: 'completed', usage: { input_tokens: 100, output_tokens: 7 } })
  })

  it('gemini: the order, and the last word', async () => {
    model.next('answer', { text: 'It is Rust.', piece: 6, think: true, read: 100, written: 7 })
    const events = eventsOf(await (await question('gemini')).text())
    expect(events.map((one) => one.name)).toEqual([
      'interaction.created', 'interaction.status_update', 'step.start', 'step.delta', 'step.delta', 'step.stop',
      'step.start', 'step.delta', 'step.delta', 'step.stop', 'interaction.completed', 'done',
    ])
    expect(events.at(-1)?.data).toBe('[DONE]')
    // What was thought is no part of what was written there, and is paid for all the same.
    expect(events.at(-2)?.data.interaction.usage).toMatchObject({ total_input_tokens: 100, total_output_tokens: 4, total_thought_tokens: 3 })
  })

  it('own: no names, the reason to stop, the numbers, and the last word', async () => {
    model.next('answer', { text: 'It is Rust.', piece: 6, read: 100, written: 7 })
    const text = await (await question('own')).text()
    expect(text.endsWith('data: [DONE]\n\n')).toBe(true)
    const events = eventsOf(text)
    expect(events.every((one) => one.name === null)).toBe(true)
    expect(events.map((one) => one.data.choices?.[0]?.finish_reason).filter(Boolean)).toEqual(['stop'])
    expect(events.at(-2)?.data).toMatchObject({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 7 } })
  })

  it('no numbers when none are to be said', async () => {
    for (const kind of KINDS) {
      model.next('answer', { text: 'x', read: null, written: null })
      expect(await (await question(kind)).text()).not.toMatch(/_tokens":[1-9]/)
    }
  })

  it('says that nothing was found when nobody told it what to say', async () => {
    const events = eventsOf(await (await question('own')).text())
    expect(JSON.parse(textOf(events))).toEqual({ found: 'no', sentences: [], missing: 'The notes do not say it.' })
  })

  it('an answer as it has to be is quickly written', () => {
    expect(JSON.parse(answer(says('It is Rust.', [1, 'We chose Rust'], [2, 'Rust it is'])))).toEqual({
      found: 'yes',
      sentences: [{ sources: [{ passage: 1, quote: 'We chose Rust' }, { passage: 2, quote: 'Rust it is' }], text: 'It is Rust.' }],
      missing: '',
    })
  })
})

describe('what it is sent', () => {
  it.each(streams.requests.map((/** @type {any} */ one) => [one.kind, one.about, one]))('%s takes the request as it is written down: %s', async (kind, _, { gives }) => {
    const fill = (/** @type {any} */ value) => {
      if (value === '<schema>') return schema
      if (typeof value !== 'object' || value === null) return value === '<system with the form under it>' ? instructions + plain : value
      if (Array.isArray(value)) return value.map(fill)
      return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, fill(one)]))
    }
    const body = fill(gives.body)
    if (kind === 'claude') model.models.claude.push({ id: body.model })
    if (kind === 'gemini') model.models.gemini.push({ name: `models/${body.model}` })
    const response = await get((kind === 'own' ? '' : `/${kind}`) + gives.path, { method: 'POST', headers: gives.headers, body: JSON.stringify(body) })
    expect([response.status, model.requests[0].refused]).toEqual([200, null])
    expect(model.requests[0]).toMatchObject({ kind, what: 'answer', headers: gives.headers })
  })

  it('is kept byte for byte, with its headers as they were written', async () => {
    const body = Buffer.from('{"model":"gemma4:12b", "stream" : true,\r\n"messages":[{"role":"user","content":"Gr\u00f6\u00dfe \ud83c\udf89 \\u00e9"}]}')
    const headers = ['Host', `127.0.0.1:${model.port}`, 'X-Odd-One', 'A  b', 'Content-Type', 'application/json', 'content-LENGTH', String(body.length)]
    await new Promise((done, fail) => {
      ask({ port: model.port, host: '127.0.0.1', method: 'POST', path: '/v1/chat/completions?a=%20b', headers }, (response) => response.resume().once('end', done)).once('error', fail).end(body)
    })
    const [request] = model.requests
    expect(request.body.equals(body)).toBe(true)
    expect(request.rawHeaders.slice(0, headers.length)).toEqual(headers)
    expect(request.path).toBe('/v1/chat/completions?a=%20b')
    expect(request.json().messages[0].content).toBe('Größe 🎉 é')
    expect(model.everything()).toContain('X-Odd-One\nA  b')
    expect(model.everything()).toContain('Größe 🎉')
  })

  it('is kept also when it was refused, or only half of it came', async () => {
    await question('own', { user: 'Budi' })
    const socket = connect(model.port, '127.0.0.1')
    socket.write('POST /v1/chat/completions HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{"half":', () => socket.end())
    const half = await model.until('answer', 2)
    expect([half.whole, half.text()]).toEqual([false, '{"half":'])
    expect(model.requests[0].refused).toBe('there is no reason to send user')
  })

  const form = (/** @type {object} */ schema) => ({ type: 'json_schema', name: 'answer', strict: true, schema })
  const loose = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }
  const maybe = { type: 'object', properties: { a: { type: 'object', properties: { b: {} }, additionalProperties: false } }, required: ['a'], additionalProperties: false }
  it.each(/** @type {[string, Kind, object, Record<string, string>, number][]} */ ([
    ['without a key', 'claude', {}, { 'x-api-key': '' }, 401],
    ['without a key', 'openai', {}, { authorization: '' }, 401],
    ['with a key in another place', 'openai', {}, { authorization: '', 'x-api-key': KEY }, 401],
    ['without a key', 'gemini', {}, { 'x-goog-api-key': '' }, 401],
    ['without a version', 'claude', {}, { 'anthropic-version': '' }, 400],
    ['with an old version', 'claude', {}, { 'anthropic-version': '2023-06-01' }, 400],
    ['with a temperature', 'claude', { temperature: 0 }, {}, 400],
    ['with a word about who asks', 'claude', { metadata: { user_id: 'x' } }, {}, 400],
    ['with a word about who asks', 'openai', { user: 'x' }, {}, 400],
    ['without the room for an answer', 'claude', { max_tokens: undefined }, {}, 400],
    ['for another model, without the header that belongs to it', 'claude', { fallbacks: 'default' }, {}, 400],
    ['with a form that lets other fields in', 'claude', { output_config: { format: form(loose) } }, {}, 400],
    ['with a form that lets other fields in', 'openai', { text: { format: form(loose) } }, {}, 400],
    ['with a form in which a field may be missing', 'openai', { text: { format: form(maybe) } }, {}, 400],
    ['with a model that is not there', 'claude', { model: 'claude-none' }, {}, 404],
    ['with a model that is not there', 'own', { model: 'none' }, {}, 404],
    ['in one piece', 'gemini', { stream: false }, {}, 400],
    ['without a question', 'gemini', { input: '' }, {}, 400],
  ]))('refuses one %s (%s)', async (_, kind, more, headers, status) => {
    const response = await question(kind, more, headers)
    expect(response.status).toBe(status)
    expect((await response.json()).error).toBeTruthy()
    expect(model.requests[0].refused).toBeTruthy()
  })

  it('knows less of a request at home, when a test says so', async () => {
    model.unknown = ['reasoning_effort']
    expect((await question('own', { reasoning_effort: 'none' })).status).toBe(400)
    model.unknownIs = 422
    expect((await question('own', { reasoning_effort: 'none' })).status).toBe(422)
    expect((await question('own')).status).toBe(200)
  })

  it('thinks at home unless it is told not to, and has no room left for an answer when that was all of it', async () => {
    const told = { text: 'It is Rust.', thought: 100 }
    const ask = async (/** @type {object} */ more, /** @type {object} */ body) => {
      model.next('answer', { ...told, ...more })
      const text = await (await question('own', { max_tokens: 100, stream_options: { include_usage: true }, ...body })).text()
      return [text.includes('It is Rust.'), /"finish_reason":"(\w+)"/.exec(text)?.[1], Number(/"completion_tokens":(\d+)/.exec(text)?.[1])]
    }
    expect(await ask({}, {})).toEqual([false, 'length', 100])
    expect(await ask({}, { max_tokens: 101 })).toEqual([true, 'stop', 157])
    expect(await ask({}, { reasoning_effort: 'none' })).toEqual([true, 'stop', 57])
    expect(await ask({ deaf: true }, { reasoning_effort: 'none' })).toEqual([false, 'length', 100])
  })

  it('takes one key only, when a test says which', async () => {
    model.keys.own = 'the good one'.replaceAll(' ', '-')
    expect((await question('own')).status).toBe(401)
    expect((await question('own', {}, { authorization: 'Bearer other' })).status).toBe(401)
    expect((await question('own', {}, { authorization: 'Bearer the-good-one' })).status).toBe(200)
    expect((await get('/api/tags')).status).toBe(401)
  })

  it('has nothing at other places', async () => {
    for (const path of ['/', '/v1/messages', '/claude/v1/complete', '/openai/v1/chat/completions', '/api/generate']) expect((await get(path, { method: 'POST' })).status).toBe(404)
    expect((await get(PATHS.claude)).status).toBe(404)
  })
})

describe('how it is steered', () => {
  it('answers each in its turn, and then all alike', async () => {
    model.always('answer', (request) => (request.json().response_format ? { status: 400 } : 'then this'))
    model.next('answer', 'first', { status: 529, headers: { 'retry-after': '3' } })
    expect(textOf(eventsOf(await (await question('own')).text()))).toBe('first')
    const second = await question('own')
    expect([second.status, second.headers.get('retry-after')]).toEqual([529, '3'])
    expect(textOf(eventsOf(await (await question('own')).text()))).toBe('then this')
    expect((await question('own', { response_format: { type: 'json_object' } })).status).toBe(400)
  })

  it.each(read('model-errors.json').errors.map((/** @type {any} */ one) => [one.kind, one.about, one]))('%s says it as it is written down: %s', async (kind, _, { status, headers, body }) => {
    model.next('answer', { status, headers, body })
    const response = await question(kind)
    expect(response.status).toBe(status)
    for (const [name, value] of Object.entries(headers)) expect(response.headers.get(name)).toBe(value)
    expect(await response.text()).toBe(body)
  })

  it('has an error of its own for a status, as each of them writes it', async () => {
    const expected = { claude: ['type', 'message'], openai: ['message', 'type', 'param', 'code'], gemini: ['message', 'code'], own: ['message', 'type', 'param', 'code'] }
    for (const kind of KINDS) {
      model.next('answer', { status: 429 })
      expect(Object.keys((await (await question(kind)).json()).error)).toEqual(expected[kind])
    }
  })

  it('waits where a test tells it to: before the head, and before each event', async () => {
    const gates = [gate(), gate(), gate()]
    /** @type {number[]} */
    const steps = []
    model.next('answer', { text: 'ab', piece: 1, hold: (step) => (steps.push(step), gates[step + 1]?.opened) })
    let head = false
    const coming = question('own').then((response) => ((head = true), response))
    await model.until('answer')
    expect([head, steps]).toEqual([false, [-1]])
    gates[0].open()
    const response = await coming
    expect(steps).toEqual([-1, 0])
    const reader = /** @type {ReadableStream<Uint8Array>} */ (response.body).getReader()
    gates[1].open()
    expect(Buffer.from((await reader.read()).value ?? []).toString()).toContain('"role":"assistant"')
    expect(steps.at(-1)).toBe(1)
    gates[2].open()
    let rest = ''
    for (let one = await reader.read(); !one.done; one = await reader.read()) rest += Buffer.from(one.value).toString()
    expect(rest.endsWith('data: [DONE]\n\n')).toBe(true)
  })

  it('takes its time between two events', async () => {
    model.next('answer', { text: 'abc', piece: 1, slow: 10 })
    const from = performance.now()
    const events = eventsOf(await (await question('own')).text())
    expect(performance.now() - from).toBeGreaterThan((events.length - 1) * 9)
  })

  it('breaks off: before the head, in the middle, and without its last event', async () => {
    model.next('answer', { tear: -1 }, { text: 'abc', piece: 1, tear: 3 }, { text: 'abc', end: 'cut' })
    await expect(question('claude')).rejects.toThrow()
    expect(await model.requests[0].over).toBe('torn')
    const torn = await question('claude')
    expect(torn.status).toBe(200)
    await expect(torn.text()).rejects.toThrow()
    const cut = eventsOf(await (await question('claude')).text())
    expect(cut.at(-1)?.name).toBe('content_block_stop')
    expect(await model.requests[2].over).toBe('sent')
  })

  it('sees that the other side has left', async () => {
    const never = gate()
    model.next('answer', { hold: (step) => (step === 1 ? never.opened : undefined) })
    const left = new AbortController()
    const response = await question('own', {}, {}, left.signal)
    const request = await model.until('answer')
    left.abort()
    await expect(response.text()).rejects.toThrow()
    expect(await request.over).toBe('left')
    never.open()
  })

  it('cuts anywhere, sends all in one go, and ends its lines as on Windows', async () => {
    const text = 'Größe 🎉'
    model.next('answer', { text }, { text, bytes: 1 }, { text, together: true }, { text, crlf: true })
    const [usual, single, together, crlf] = [await question('own'), await question('own'), await question('own'), await question('own')]
    const said = await usual.text()
    expect(textOf(eventsOf(said))).toBe(text)
    let pieces = 0
    /** @type {Uint8Array[]} */
    const bytes = []
    for await (const one of /** @type {any} */ (single.body)) {
      pieces += 1
      bytes.push(one)
    }
    expect(Buffer.concat(bytes).toString()).toBe(said)
    expect(pieces).toBeGreaterThan(eventsOf(said).length)
    expect(await together.text()).toBe(said)
    expect(await crlf.text()).toBe(said.replaceAll('\n', '\r\n'))
  })

  it('sends a stream of the file as it stands there', async () => {
    for (const one of streams.answers.filter((/** @type {any} */ { sent }) => sent.every((/** @type {any} */ piece) => typeof piece === 'string'))) {
      const raw = one.sent.join('')
      model.next('answer', { raw })
      const response = await question(one.kind)
      expect(await response.text(), one.about).toBe(raw)
    }
  })

  it('tells a test that steered it wrongly', async () => {
    const other = await startModel()
    other.next('answer', { first: 'It was' })
    const { claude: headers } = HEADERS
    await expect(fetch(other.url + PATHS.claude, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(BODIES.claude) })).rejects.toThrow()
    await expect(other.close()).rejects.toThrow('Nobody asked for another model to take over.')
  })
})

describe('recordings', () => {
  const parts = [{ from: 100, to: 800, speaker: 'spk:0', text: 'Hello Budi.' }, { from: 1200, to: 2000, speaker: 'spk:1', text: ' Good morning.' }]
  const sound = Buffer.from('RIFF\0\xff made up', 'latin1')
  const recording = (/** @type {Record<string, string>} */ fields, /** @type {string | null} */ name = 'piece.wav') => {
    const form = new FormData()
    for (const [field, value] of Object.entries(fields)) form.append(field, value)
    if (name) form.append('file', new Blob([sound], { type: 'audio/wav' }), name)
    return form
  }
  /** @param {string} kind @param {number} [at] */
  const documentedBody = (kind, at = 0) => streams.listening.filter((/** @type {any} */ one) => one.kind === kind)[at].body

  it('gemini: each word with its time and who said it, for those that ask for it', async () => {
    const mode = { type: 'verbatim', diarization_mode: 'speaker', timestamp_granularities: ['word'] }
    const input = [{ type: 'audio', mime_type: 'audio/wav', data: sound.toString('base64') }]
    const hear = async (/** @type {object | undefined} */ config) => {
      model.next('listen', { parts, language: 'en' })
      const response = await question('gemini', { model: 'gemini-transcribe-1', input, stream: undefined, generation_config: config })
      expect(response.headers.get('content-type')).toBe('application/json')
      return response.json()
    }
    const all = await hear({ transcription_config: { mode } })
    expect(shape(all)).toEqual(shape(documentedBody('gemini')))
    const { text, annotations } = all.steps[0].content[0]
    expect(text).toBe('Hello Budi. Good morning.')
    expect(annotations.map((/** @type {any} */ one) => [one.text, one.speaker, one.start_offset, one.end_offset])).toEqual([
      ['Hello', 'spk:0', '0.100s', '0.450s'], ['Budi.', 'spk:0', '0.450s', '0.800s'], ['Good', 'spk:1', '1.200s', '1.600s'], ['morning.', 'spk:1', '1.600s', '2.000s'],
    ])
    const less = await hear(undefined)
    expect(less.steps[0].content[0].annotations).toEqual([
      { type: 'word_info', text: 'Hello Budi.', language_code: 'en' }, { type: 'word_info', text: 'Good morning.', language_code: 'en' },
    ])
    expect(model.asked('listen')).toHaveLength(2)
    expect(model.asked('answer')).toHaveLength(0)
  })

  it('openai: the text and the languages', async () => {
    model.next('listen', { parts, language: 'en', read: 125, written: 9 })
    const response = await get('/openai/v1/audio/transcriptions', { method: 'POST', headers: HEADERS.openai, body: recording({ model: 'gpt-transcribe', response_format: 'json' }) })
    const said = await response.json()
    expect(shape(said)).toEqual(shape(documentedBody('openai')))
    expect(said).toMatchObject({ text: 'Hello Budi. Good morning.', languages: [{ code: 'en' }], usage: { input_tokens: 125, output_tokens: 9 } })
    const form = await model.requests[0].form()
    const file = /** @type {File} */ (form.get('file'))
    expect([file.name, file.type]).toEqual(['piece.wav', 'audio/wav'])
    expect(Buffer.from(await file.arrayBuffer()).equals(sound)).toBe(true)
  })

  it('own: a time for each stretch, and the language only when it was told', async () => {
    model.always('listen', { parts })
    const hear = async (/** @type {Record<string, string>} */ fields) =>
      (await get('/v1/audio/transcriptions', { method: 'POST', body: recording({ model: 'gemma4:12b', ...fields }) })).json()
    const said = await hear({ response_format: 'verbose_json', language: 'en' })
    expect(shape(said)).toEqual(shape(documentedBody('own')))
    expect(said.segments).toEqual([{ id: 0, start: 0.1, end: 0.8, text: 'Hello Budi.' }, { id: 1, start: 1.2, end: 2, text: ' Good morning.' }])
    expect(await hear({ response_format: 'verbose_json' })).not.toHaveProperty('language')
    expect(await hear({})).toEqual({ text: 'Hello Budi. Good morning.' })
  })

  it('says when it cannot listen, and what is wrong with a recording', async () => {
    const path = '/v1/audio/transcriptions'
    expect((await get(path, { method: 'POST' })).status).toBe(400)
    expect((await get(path, { method: 'POST', body: recording({ model: 'gemma4:12b' }, null) })).status).toBe(400)
    expect((await get(path, { method: 'POST', body: recording({ model: 'gemma4:12b', user: 'Budi' }) })).status).toBe(400)
    model.listens = false
    expect((await get(path, { method: 'POST' })).status).toBe(404)
  })

  it('can fail as an answer can', async () => {
    model.next('listen', { status: 503 }, { tear: 0 })
    const hear = () => get('/openai/v1/audio/transcriptions', { method: 'POST', headers: HEADERS.openai, body: recording({ model: 'gpt-transcribe' }) })
    expect((await hear()).status).toBe(503)
    await expect((await hear()).text()).rejects.toThrow()
  })
})

describe('lists of models', () => {
  const list = async (/** @type {Kind} */ kind, path = LISTS[kind]) => (await get(path, { headers: HEADERS[kind] })).json()

  it.each(KINDS)('%s: as it is documented', async (kind) => {
    const known = streams.lists.find((/** @type {any} */ one) => one.kind === kind)
    const said = await list(kind)
    const name = kind === 'gemini' ? 'models' : 'data'
    expect(Object.keys(said).sort()).toEqual(Object.keys(known.list).sort())
    const fields = Object.keys(known.list[name][0]).sort()
    expect(Object.keys(said[name][0]).sort()).toEqual(fields)
  })

  it('gives a list in pages to those that ask for less', async () => {
    model.models.claude = Array.from({ length: 25 }, (_, at) => ({ type: 'model', id: `m${at}` }))
    model.models.gemini = Array.from({ length: 60 }, (_, at) => ({ name: `models/m${at}` }))
    const first = await list('claude', '/claude/v1/models')
    expect([first.data.length, first.has_more, first.last_id]).toEqual([20, true, 'm19'])
    const second = await list('claude', '/claude/v1/models?after_id=m19')
    expect([second.data.length, second.has_more, second.first_id]).toEqual([5, false, 'm20'])
    expect((await list('claude')).data).toHaveLength(25)
    const page = await list('gemini', '/gemini/v1beta/models')
    expect(page.models).toHaveLength(50)
    expect((await list('gemini', `/gemini/v1beta/models?pageToken=${page.nextPageToken}`)).models).toHaveLength(10)
    expect(await list('gemini')).not.toHaveProperty('nextPageToken')
  })

  it('own: what each can do, asked one by one, and what runs elsewhere', async () => {
    model.models.own.push({ name: 'mine:latest', remote_model: 'gpt-oss:120b', remote_host: 'https://ollama.com:443' })
    const { models } = await (await get('/api/tags')).json()
    expect(models.map((/** @type {any} */ one) => one.name)).toEqual(['gemma4:12b', 'qwen3:8b', 'mine:latest'])
    expect(models[0]).not.toHaveProperty('capabilities')
    expect(models[2].remote_host).toBe('https://ollama.com:443')
    const show = (/** @type {string} */ name) => get('/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name }) })
    expect((await (await show('gemma4:12b')).json()).capabilities).toEqual(['completion', 'vision'])
    expect((await show('mine')).status).toBe(200)
    expect((await show('none')).status).toBe(404)
  })

  it('own: another program knows nothing of that', async () => {
    model.tags = false
    expect((await get('/api/tags')).status).toBe(404)
    expect((await list('own')).data.map((/** @type {any} */ one) => one.id)).toEqual(['gemma4:12b', 'qwen3:8b'])
  })
})

describe('where it is', () => {
  /** @param {string} host */
  const reach = (host) =>
    new Promise((done) => {
      const socket = connect(model.port, host)
      socket.once('connect', () => (socket.destroy(), done('there')))
      socket.once('error', () => done('nobody'))
    })

  it('is on this computer only', async () => {
    expect(model.url).toBe(`http://127.0.0.1:${model.port}`)
    expect(await reach('127.0.0.1')).toBe('there')
    const others = Object.values(networkInterfaces()).flatMap((list) => list ?? []).filter((one) => !one.internal && one.family === 'IPv4').map((one) => one.address)
    for (const address of ['::1', '127.0.0.2', ...others]) expect(await reach(address), address).toBe('nobody')
  })

  it('goes away, and comes back at the same address', async () => {
    const { port } = model
    await model.close()
    expect(await reach('127.0.0.1')).toBe('nobody')
    model = await startModel({ port })
    expect(model.port).toBe(port)
    expect((await question('own')).status).toBe(200)
  })
})
