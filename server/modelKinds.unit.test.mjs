// @vitest-environment node
/** How each service is asked, and what is made of its answers. */
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { INSTRUCTIONS, SCHEMA, withForm } from './ask.mjs'
import {
  askOnce, canTakeOver, converse, entriesOf, KINDS, listFor, mayPass, modelsOf, questionFor, Reader, recordingFor, runsElsewhere, send,
  sentenceFor, SERVICES, statusOf, TIMES, Trouble, whyOf, writtenDown,
} from './modelKinds.mjs'
import { answer, gate, says, startModel } from './testing/modelUnderTest.mjs'

const read = (/** @type {string} */ name) => JSON.parse(readFileSync(new URL(`./testing/fixtures/${name}.json`, import.meta.url), 'utf8'))
const streams = read('model-streams')
const errors = read('model-errors')

describe('an answer as it comes', () => {
  /** @param {string} kind @param {Buffer[]} pieces */
  function through(kind, pieces) {
    const reader = new Reader(/** @type {any} */ (kind))
    let text = ''
    let dropped = ''
    for (const piece of pieces) {
      for (const heard of reader.push(piece)) {
        if ('text' in heard) text += heard.text
        else [dropped, text] = [dropped + text, '']
      }
    }
    const { other, ...end } = reader.end()
    if (end.why === 'refused') [dropped, text] = [dropped + text, '']
    return { gives: { text, ...end, ...(dropped ? { dropped } : {}) }, other }
  }
  const bytesOf = (/** @type {any} */ sent) =>
    Buffer.concat(sent.map((/** @type {any} */ one) => Buffer.from(typeof one === 'string' ? one : one.of.repeat(one.times))))
  const inPieces = (/** @type {Buffer} */ all, /** @type {number} */ size) =>
    Array.from({ length: Math.ceil(all.length / size) }, (_, at) => all.subarray(at * size, (at + 1) * size))

  it.each(KINDS)('of %s is read the same, wherever it is cut', (kind) => {
    for (const { kind: of, about, sent, gives } of streams.answers) {
      if (of !== kind) continue
      const all = bytesOf(sent)
      const check = (/** @type {Buffer[]} */ pieces, /** @type {string} */ how) => {
        const { gives: is } = through(kind, pieces)
        expect(gives.text === null ? { ...is, text: null } : is, `${about}, ${how}`).toEqual(gives)
      }
      if (sent.some((/** @type {any} */ one) => typeof one !== 'string')) {
        check(inPieces(all, 65536), 'in pieces')
        continue
      }
      check([all], 'whole')
      check(inPieces(all, 1), 'byte by byte')
      for (let at = 1; at < all.length; at += 7) check([all.subarray(0, at), all.subarray(at)], `cut at ${at}`)
    }
  })

  it('names another model only when one took over', () => {
    const others = streams.answers.filter((/** @type {any} */ one) => one.kind === 'claude').map((/** @type {any} */ one) => [one.about, through('claude', [bytesOf(one.sent)]).other, one.gives.model])
    const tookOver = others.filter((/** @type {any} */ [, other]) => other !== null)
    expect(tookOver.map((/** @type {any} */ [about]) => about)).toEqual(expect.arrayContaining([
      'it declines at once and another model answers: the beginning names that one',
      'the other model has answered before and is asked at once: no hand-over is told',
      'two decline, one after the other, and the third answers',
    ]))
    for (const [about, other, model] of tookOver) expect(other, about).toBe(model)
    expect(others.find((/** @type {any} */ [about]) => about === 'as it is meant to be')[1]).toBeNull()
  })

  it('is over when nothing can change it', () => {
    const reader = new Reader('gemini')
    expect(reader.over).toBe(false)
    reader.push(Buffer.from('data: {"event_type":"interaction.completed","interaction":{"status":"completed"}}\n\n'))
    expect(reader.over).toBe(true)
    expect(reader.push(Buffer.from('data: {"event_type":"step.delta","delta":{"type":"text","text":"x"}}\n\n'))).toEqual([])
  })

  it('takes nothing for a number that is none, and nothing for an event that is none', () => {
    const reader = new Reader('claude')
    for (const event of [null, 7, [], { type: 'message_start' }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 7 } },
      { type: 'message_delta', usage: { input_tokens: 'many', output_tokens: -4 } }, { type: 'constructor' }, { type: 'message_stop' }]) {
      reader.push(Buffer.from(`data: ${JSON.stringify(event)}\n\n`))
    }
    expect(reader.end()).toEqual({ why: null, read: null, written: 0, model: null, other: null })
  })

  it('tells nothing said about its length from nothing used', () => {
    for (const [kind, usage, wanted] of /** @type {[any, any, any][]} */ ([
      ['claude', {}, [null, null]], ['claude', { output_tokens: 0 }, [null, 0]], ['claude', { iterations: [{}] }, [null, null]],
      ['own', { prompt_tokens: 0, completion_tokens: 3 }, [0, 3]], ['own', {}, [null, null]],
    ])) {
      const reader = new Reader(kind)
      const event = kind === 'own' ? { choices: [], usage } : { type: 'message_delta', usage }
      reader.push(Buffer.from(`data: ${JSON.stringify(event)}\n\n`))
      const { read, written } = reader.end()
      expect([read, written], JSON.stringify([kind, usage])).toEqual(wanted)
    }
  })

  it('keeps little of what a program only thinks', () => {
    const reader = new Reader('own')
    const say = (/** @type {string} */ content) => reader.push(Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`))
    const began = performance.now()
    say('<think>')
    for (let at = 0; at < 100_000; at += 1) say('hm, let me see... ')
    say('</thi')
    expect(say('nk>yes')).toEqual([{ text: 'yes' }])
    expect(performance.now() - began).toBeLessThan(5000)
  })
})

describe('what is sent', () => {
  it('is this and nothing else', () => {
    for (const { about, kind, asked: { message, ...asked }, gives } of streams.requests) {
      const sent = questionFor(kind, { ...asked, parts: [{ text: message }], schema: SCHEMA })
      const body = JSON.parse(JSON.stringify(gives.body).replaceAll('"<schema>"', () => JSON.stringify(SCHEMA)))
      if (asked.plain) body.messages[0].content = withForm(asked.system, SCHEMA)
      expect({ ...sent, body: JSON.parse(String(sent.body)) }, about).toEqual({ ...gives, body })
      // The order of the form is the order in which it is written.
      if (!asked.plain) expect(String(sent.body), about).toContain(JSON.stringify(SCHEMA))
    }
  })

  it('asks for another model only where there is one', () => {
    for (const { model, asked } of streams.takesOver) expect(canTakeOver(model), model).toBe(asked)
    const { headers, body } = questionFor('claude', { model: 'claude-opus-5-6', system: '', parts: [{ text: 'x' }], most: 5, alone: true })
    expect(headers).not.toHaveProperty('anthropic-beta')
    expect(JSON.parse(String(body))).toEqual({ model: 'claude-opus-5-6', max_tokens: 5, stream: true, system: '', messages: [{ role: 'user', content: 'x' }] })
  })

  it('has pictures as each of them takes them', () => {
    const parts = [{ text: 'What is it?' }, { image: { mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) } }]
    const content = (/** @type {any} */ kind) => {
      const body = JSON.parse(String(questionFor(kind, { key: 'k', model: 'm', system: 's', parts, most: 5 }).body))
      return body.input?.[0]?.content ?? body.input ?? body.messages.at(-1).content
    }
    expect(content('claude')).toEqual([{ type: 'text', text: 'What is it?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } }])
    expect(content('openai')).toEqual([{ type: 'input_text', text: 'What is it?' }, { type: 'input_image', image_url: 'data:image/png;base64,AQID' }])
    expect(content('gemini')).toEqual([{ type: 'text', text: 'What is it?' }, { type: 'image', data: 'AQID', mime_type: 'image/png' }])
    expect(content('own')).toEqual([{ type: 'text', text: 'What is it?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } }])
  })
})

it('makes the same list of models as everybody', () => {
  for (const { about, kind, list, tags, shows, models, usual } of streams.lists) expect(modelsOf(kind, { list, tags, shows }), about).toEqual({ models, usual })
  for (const none of [undefined, null, {}, { data: null, models: null }]) for (const kind of KINDS) expect(modelsOf(kind, { list: none }).models).toEqual([])
  const many = { data: Array.from({ length: 600 }, (_, at) => ({ id: `gpt-${at}` })) }
  expect(modelsOf('openai', { list: many }).models).toHaveLength(500)
})

it('knows a model at home that is not at home', () => {
  expect(entriesOf({ data: [{ id: 'a' }, { id: '' }, null, {}] }, null).map(({ id }) => id)).toEqual(['a'])
  for (const id of ['gemma4:cloud', 'gpt-oss:120b-cloud', 'GEMMA4:Cloud']) expect(runsElsewhere({ id }), id).toBe(true)
  for (const id of ['cloud', 'gemma4:12b', 'cloudy:7b', 'mycloud']) expect(runsElsewhere({ id }), id).toBe(false)
  expect(runsElsewhere({ id: 'mine', tag: { remote_host: 'https://ollama.com:443' } })).toBe(true)
  expect(runsElsewhere({ id: 'mine', tag: { remote_host: '', remote_model: '' } })).toBe(false)
})

it('writes a recording down', () => {
  for (const { about, kind, seconds, body, gives } of streams.listening) {
    const is = writtenDown(kind, body, seconds)
    expect(is, about).toEqual(gives)
    if ('parts' in is) expect(is.parts.map(({ text }) => text).join(''), about).toBe(is.parts.length ? is.text : '')
  }
  expect(writtenDown('own', null, 1)).toEqual({ why: 'broken' })
})

describe('what went wrong', () => {
  it('is one word, whatever the service says about it', () => {
    for (const { about, kind, gives, ...said } of errors.errors) expect(whyOf({ kind, ...said }), `${kind}: ${about}`).toEqual(gives)
  })

  it('has a sentence for everybody', () => {
    const address = 'http://192.168.1.20:11434'
    for (const { why, later, outside, own, owner, here, list = outside } of errors.words) {
      const filled = (/** @type {string} */ text) => text.replaceAll('{S}', 'The big PC').replaceAll('{model}', 'm').replaceAll('{address}', address)
      const about = { service: 'The big PC', model: 'm' }
      expect(sentenceFor(why, about)).toBe(filled(outside))
      if (why !== 'model') expect(sentenceFor(why, { ...about, model: '' })).toBe(filled(list))
      expect(sentenceFor(why, { ...about, own: true })).toBe(filled(own))
      expect(sentenceFor(why, { ...about, own: true, address })).toBe(filled(owner))
      expect(sentenceFor(why, { ...about, own: true, here: true, address })).toBe(filled(here))
      expect(mayPass(why), why).toBe(later)
    }
    // What costs money and does not change by waiting is never asked again by itself.
    for (const why of ['key', 'money', 'rights', 'model', 'long', 'wrong', 'refused']) expect(mayPass(/** @type {any} */ (why)), why).toBe(false)
  })

  it('says a word more of models that keep what they are asked', () => {
    const [{ models, sentence }] = errors.also
    const wrong = (/** @type {string} */ model) => sentenceFor('wrong', { service: 'Claude', model })
    for (const model of models) expect(wrong(model.replace('*', '5-2'))).toBe(`Claude did not accept the request. Another model may work. ${sentence}`)
    for (const model of ['claude-opus-5-5', 'claude-opus-5-60', 'claude-sonnet-5-6']) expect(wrong(model)).not.toContain(sentence)
  })
})

describe('the connection', () => {
  /** @type {Awaited<ReturnType<typeof startModel>>} */
  let model
  /** @type {(() => void)[]} */
  let closing = []
  beforeEach(async () => {
    model = await startModel()
  })
  afterEach(async () => {
    for (const close of closing) close()
    closing = []
    await model.close()
  })

  const long = { connect: 10_000, first: 10_000, silence: 10_000, whole: 10_000 }
  const IDS = { claude: 'claude-opus-5-6', openai: 'gpt-6.2-sol', gemini: 'gemini-helium', own: 'gemma4:12b' }
  /** @param {import('./modelKinds.mjs').Kind} kind @returns {import('./modelKinds.mjs').Target} */
  const target = (kind) => ({ kind, origin: kind === 'own' ? model.url : `${model.url}/${kind}` })
  const keyOf = (/** @type {string} */ kind) => (kind === 'own' ? null : 'test-key-not-real')
  /** @param {import('./modelKinds.mjs').Kind} kind @param {any} [more] @param {any} [asked] */
  async function talk(kind, more = {}, asked = {}) {
    /** @type {any[]} */
    const heard = []
    const said = await converse(target(kind), { key: keyOf(kind), model: IDS[kind], system: INSTRUCTIONS, parts: [{ text: 'Question: x' }], schema: SCHEMA, most: 100, ...asked }, {
      times: long, again: [1, 1], onHeard: (one) => void heard.push(one), ...more,
    })
    return { ...said, heard }
  }

  it.each(KINDS)('asks %s, and hears what it says', async (kind) => {
    const text = answer(says('Rust was chosen.', [1, 'We chose Rust']))
    model.next('answer', { text, read: 412, written: 57 })
    const said = await talk(kind)
    expect(said).toMatchObject({ why: null, asked: true, status: 200, text, read: 412, written: 57, other: null })
    expect(said.heard.length).toBeGreaterThan(1)
  })

  it('gives a piece as soon as it is there', async () => {
    const wait = gate()
    model.next('answer', { text: 'first second', piece: 6, hold: (/** @type {number} */ step) => (step === 2 ? wait.opened : undefined) })
    /** @type {string[]} */
    const heard = []
    const said = await talk('own', { onHeard: (/** @type {any} */ { text }) => { heard.push(text); wait.open() } })
    expect(said.text).toBe('first second')
    expect(heard.length).toBeGreaterThan(1)
  })

  it('tries again what may pass, and nothing else', async () => {
    model.next('answer', { status: 529 }, { status: 503 })
    expect(await talk('claude')).toMatchObject({ why: null, asked: true })
    expect(model.asked('answer')).toHaveLength(3)
    model.next('answer', { status: 529 }, { status: 529 }, { status: 529 })
    expect(await talk('claude')).toMatchObject({ why: 'busy', asked: false, status: 529 })
    expect(model.asked('answer')).toHaveLength(6)
    model.next('answer', { status: 401 })
    expect(await talk('openai')).toMatchObject({ why: 'key', asked: false, status: 401 })
    expect(model.asked('answer')).toHaveLength(7)
  })

  it('waits as long as it is told, and not at all for what is too long', async () => {
    model.next('answer', { status: 429, headers: { 'retry-after': '0' } })
    expect((await talk('gemini', { again: [60_000, 60_000] })).why).toBeNull()
    model.next('answer', { status: 429, headers: { 'retry-after': '21' } })
    expect((await talk('gemini')).why).toBe('busy')
    // There would be no time left for the answer.
    model.next('answer', { status: 429, headers: { 'retry-after': '20' } })
    expect((await talk('gemini', { times: { ...long, whole: 5000 } })).why).toBe('busy')
  })

  it('never asks again once something came', async () => {
    model.next('answer', { text: 'a long beginning of something', piece: 5, tear: 3 })
    expect(await talk('openai')).toMatchObject({ why: 'broken', asked: true })
    expect(model.asked('answer')).toHaveLength(1)
  })

  it.each([
    ['how it is told not to think', ['reasoning_effort'], { thinks: true }, 2],
    ['what a form is', ['response_format'], { plain: true }, 3],
    ['either', ['reasoning_effort', 'response_format'], { thinks: true, plain: true }, 4],
  ])('asks a program that does not know %s without it, and remembers that', async (_, unknown, known, count) => {
    for (const unknownIs of [400, 422]) {
      const learnt = {}
      Object.assign(model, { unknown, unknownIs })
      model.requests.length = 0
      expect((await talk('own', { learnt })).why).toBeNull()
      expect(learnt).toEqual(known)
      expect(model.asked('answer')).toHaveLength(count)
      await talk('own', { learnt })
      expect(model.asked('answer')).toHaveLength(count + 1)
      const body = model.asked('answer')[count].json()
      // Only what it does not know is left out.
      expect(['reasoning_effort', 'response_format'].filter((name) => !(name in body))).toEqual(unknown)
      expect(body.messages[0].content).toBe('plain' in known ? withForm(INSTRUCTIONS, SCHEMA) : INSTRUCTIONS)
    }
  })

  it('asks without another model when the service does not take that, and remembers it', async () => {
    const learnt = {}
    model.next('answer', { status: 400 })
    expect((await talk('claude', { learnt })).why).toBeNull()
    expect(learnt).toEqual({ alone: true })
    expect(model.asked('answer').map((one) => 'fallbacks' in one.json())).toEqual([true, false])
  })

  it('learns nothing from a request that is wrong either way', async () => {
    const learnt = {}
    model.next('answer', ...Array(4).fill({ status: 400 }))
    expect(await talk('own', { learnt, long: true })).toMatchObject({ why: 'long', status: 400 })
    expect(learnt).toEqual({})
    model.next('answer', { status: 400 })
    expect((await talk('claude', { learnt }, { model: 'claude-haiku-5-5' })).why).toBe('wrong')
    expect(model.asked('answer')).toHaveLength(5)
  })

  it.each([
    ['for the first byte', { first: 60 }, { hold: () => new Promise(() => {}) }],
    ['between two pieces', { silence: 60 }, { text: 'some text', piece: 3, hold: (/** @type {number} */ step) => (step === 2 ? new Promise(() => {}) : undefined) }],
    ['for the whole', { whole: 60 }, { hold: () => new Promise(() => {}) }],
  ])('has a time %s, and does not ask again after it', async (_, times, told) => {
    model.next('answer', told)
    expect((await talk('gemini', { times: { ...long, ...times } })).why).toBe('slow')
    expect(model.asked('answer')).toHaveLength(1)
  })

  it('lets go at once when it is told to', async () => {
    const stop = new AbortController()
    model.next('answer', { text: 'some text', piece: 3, hold: (/** @type {number} */ step) => (step === 2 ? new Promise(() => {}) : undefined) })
    const said = await talk('own', { signal: stop.signal, onHeard: () => stop.abort() })
    expect(said).toMatchObject({ why: 'stopped', asked: true })
    expect(await model.asked('answer')[0].over).toBe('left')
    // Nor does it wait to try again.
    model.next('answer', { status: 503 })
    const later = new AbortController()
    const waiting = talk('claude', { signal: later.signal, again: [60_000] })
    await model.until('answer', 2)
    later.abort()
    expect((await waiting).why).toBe('stopped')
    expect(await talk('claude', { signal: AbortSignal.abort() })).toMatchObject({ why: 'stopped', asked: false })
    expect(model.asked('answer')).toHaveLength(2)
  })

  it('says whether the question was with the model when nobody waited for the answer', async () => {
    const never = { hold: () => new Promise(() => {}) }
    model.next('answer', never, never)
    expect(await talk('claude', { times: { ...long, first: 60 } })).toMatchObject({ why: 'slow', asked: true, status: undefined })
    const stop = new AbortController()
    const waiting = talk('claude', { signal: stop.signal })
    await model.until('answer', 2)
    stop.abort()
    expect(await waiting).toMatchObject({ why: 'stopped', asked: true, status: undefined })
    // Here it was refused, and nobody had it when it was let go.
    model.next('answer', { status: 503 })
    const later = new AbortController()
    let tries = 0
    const mayGo = async () => {
      if ((tries += 1) === 2) later.abort()
      return true
    }
    expect(await talk('claude', { signal: later.signal, mayGo })).toMatchObject({ why: 'stopped', asked: false })
    expect(model.asked('answer')).toHaveLength(3)
  })

  it('finds out before each time whether it may still be sent', async () => {
    for (const told of [{ status: 503 }, { status: 400 }]) {
      const before = model.asked('answer').length
      let left = 1
      model.next('answer', told)
      expect(await talk('claude', { mayGo: async () => left-- > 0 })).toMatchObject({ why: 'stopped', asked: false })
      expect(model.asked('answer')).toHaveLength(before + 1)
    }
  })

  /** A place where nobody listens. */
  async function nobody() {
    const server = createServer()
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)))
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
    await new Promise((done) => server.close(done))
    return port
  }
  /** Somebody who takes the connection and hangs up. */
  async function hangsUp() {
    let count = 0
    const server = createServer((socket) => {
      count += 1
      socket.on('error', () => {})
      socket.once('data', () => socket.destroy())
    })
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)))
    closing.push(() => server.close())
    return { port: /** @type {import('node:net').AddressInfo} */ (server.address()).port, count: () => count }
  }
  const list = { times: long }

  it('says whether it is worth another try when nobody is there', async () => {
    const origin = `http://127.0.0.1:${await nobody()}`
    const why = (/** @type {any} */ kind, at = origin) => askOnce({ kind, origin: at }, listFor(kind, 'k'), list).catch((/** @type {Trouble} */ { why, again }) => ({ why, again }))
    expect(await why('own')).toEqual({ why: 'away', again: false })
    expect(await why('claude')).toEqual({ why: 'away', again: true })
    expect(await why('openai', 'http://nobody.invalid')).toEqual({ why: 'away', again: true })
    expect(await why('own', 'http://nobody.invalid')).toEqual({ why: 'away', again: false })
  })

  it('tries again when it breaks before anything came', async () => {
    const { port, count } = await hangsUp()
    const said = await converse({ kind: 'own', origin: `http://127.0.0.1:${port}` }, { model: 'm', system: '', parts: [{ text: 'x' }], most: 5 }, { times: long, again: [1, 1], onHeard: () => {} })
    expect(said).toMatchObject({ why: 'away', asked: false })
    expect(count()).toBe(3)
  })

  it('goes to the addresses it is given, and to none of a name', async () => {
    const { port } = new URL(model.url)
    const { ip, said } = await askOnce({ kind: 'own', origin: `http://nobody.invalid:${port}`, ips: ['127.0.0.2', '127.0.0.1'] }, listFor('own', null), list)
    expect(ip).toBe('127.0.0.1')
    expect(said.data.length).toBeGreaterThan(0)
    expect(model.asked('list')[0].headers.host).toBe(`nobody.invalid:${port}`)
    await expect(send({ kind: 'own', origin: model.url, ips: [] }, listFor('own', null), list)).rejects.toMatchObject({ why: 'away' })
  })

  it('follows nobody elsewhere', async () => {
    model.next('list', { status: 307, headers: { location: `${model.url}/api/tags` } })
    await expect(askOnce(target('own'), listFor('own', null), list)).rejects.toMatchObject({ why: 'away', again: false, status: 307 })
    expect(model.requests).toHaveLength(1)
  })

  it('takes a page for no list', async () => {
    model.next('list', { body: '<html></html>' })
    await expect(askOnce(target('claude'), listFor('claude', keyOf('claude')), list)).rejects.toMatchObject({ why: 'broken', status: 200 })
  })

  it('says nothing of what was sent or answered in an error', async () => {
    model.next('list', { status: 401, body: { error: { message: 'the key test-secret is wrong' } } })
    const trouble = await askOnce(target('claude'), listFor('claude', 'test-secret'), list).catch((/** @type {any} */ error) => error)
    expect(trouble).toBeInstanceOf(Trouble)
    expect(`${trouble.stack} ${JSON.stringify(trouble)}`).not.toContain('test-secret')
  })

  it('sends a recording as each of them takes it', async () => {
    const bytes = new Uint8Array([82, 73, 70, 70])
    const parts = [{ from: 0, to: 900, speaker: 'spk:0', text: 'Halo Budi.' }]
    for (const kind of /** @type {const} */ (['openai', 'gemini', 'own'])) {
      model.next('listen', { parts, language: 'id' })
      const sent = await recordingFor(kind, {
        key: keyOf(kind), model: { openai: 'gpt-transcribe', gemini: 'gemini-transcribe-1', own: 'gemma4:12b' }[kind], name: 'recording.wav', mime: 'audio/wav',
        bytes, language: 'id', times: true, speakers: true,
      })
      const { said } = await askOnce(target(kind), sent, list)
      expect(writtenDown(kind, said, 1), kind).toMatchObject({ text: 'Halo Budi.', language: 'id' })
    }
    model.listens = false
    expect((await statusOf(target('own'), { path: '/v1/audio/transcriptions', headers: {} }, list)).status).toBe(404)
  })
})

it('knows where the services are, and waits longer for a program at home', () => {
  expect(Object.values(SERVICES).map(({ origin }) => new URL(origin).protocol)).toEqual(['https:', 'https:', 'https:'])
  expect(TIMES.outside).toEqual({ connect: 10_000, first: 120_000, silence: 60_000, whole: 300_000 })
  expect(TIMES.own).toEqual({ connect: 10_000, first: 300_000, silence: 120_000, whole: 900_000 })
  expect(TIMES.again).toEqual([1000, 4000])
})
