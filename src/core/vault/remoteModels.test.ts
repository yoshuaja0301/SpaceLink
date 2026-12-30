/// <reference types="node" />
/** What a server says about its models, over the wire: a made-up server that says what it should, and what it should not. */
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import type { AnswerEvent, AskRequest, ModelsRefusal, ModelsState } from '../../types'
import { answerReader, readModelsState, remoteModels } from './remoteModels'

const undo: (() => unknown)[] = []
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step()
})

interface Asked {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: unknown
}

/** A server that answers with what the test says, and the models of it. */
async function serve(answer: (response: ServerResponse, asked: Asked) => unknown, times: { answerMs?: number; silentMs?: number } = {}) {
  const asked: Asked[] = []
  const listener = createServer((request, response) => {
    let text = ''
    request.on('data', (piece: Buffer) => void (text += piece.toString()))
    request.on('end', () => {
      asked.push({ method: request.method!, url: request.url!, headers: request.headers, body: text === '' ? undefined : JSON.parse(text) })
      void answer(response, asked.at(-1)!)
    })
  })
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done))
  undo.push(async () => {
    listener.closeAllConnections()
    await new Promise((done) => listener.close(done))
  })
  const origin = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`
  const saidNo = (body: string, otherwise: string): Error => {
    try {
      return new Error((JSON.parse(body) as { error?: string }).error ?? otherwise)
    } catch {
      return new Error(otherwise)
    }
  }
  return { asked, origin, models: remoteModels({ origin, headers: { authorization: 'Bearer x', 'x-spacelink-device': 'pc' }, saidNo, ...times }) }
}

const json =
  (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  (response: ServerResponse): void =>
    void response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))

const USES: ModelsState['uses'] = {
  answer: { on: true, service: 'Claude', company: 'Anthropic', model: 'claude-opus-5-6', outside: true },
  look: { on: false },
  listen: { on: false },
}
const TOLD: Extract<ModelsState, { mayChange: false }> = { mayUse: true, limitReached: false, uses: USES, mayChange: false }
const OWNED: Extract<ModelsState, { mayChange: true }> = {
  ...TOLD, mayChange: true, who: 'owner', keep: ['Private'], keepHidden: true, hidden: ['Money'], limit: 400_000, used: 5760, hours: null, heard: 0, a: 5760,
  connections: [{ id: 'c-1', kind: 'own', name: 'Ollama', hasKey: false, added: '2026-12-26', address: 'http://192.168.1.20:11434', window: 16384, keptTo: false }],
}
const MODELS = { models: [{ id: 'm', name: 'M', looks: true, listens: null, outside: false, effort: false }], usual: { answer: 'm', look: 'm', listen: null } }
const QUESTION: AskRequest = { question: 'why?', earlier: [], passages: [{ path: 'A.md', hash: 'h', from: 1, to: 2 }], replaced: [], disagree: [] }

const START: AnswerEvent = { kind: 'start', service: 'Claude', company: 'Anthropic', model: 'claude-opus-5-6', outside: true, sent: [1], kept: [], gone: [], cut: [], closed: [] }
const SENTENCE: AnswerEvent = { kind: 'sentence', text: 'Café — 東京.', sources: [{ passage: 1, line: 3, to: 4, quote: 'a\nb … c' }], numbers: ['12'] }
const END: AnswerEvent = { kind: 'end', found: 'yes', missing: '', read: 5120, written: 640, counted: true }
/** An event as the server writes it. */
const wire = ({ kind, ...said }: AnswerEvent): string => `event: ${kind}\ndata: ${JSON.stringify(said)}\n\n`

const begin = (response: ServerResponse): ServerResponse => response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })

describe('the settings', () => {
  it('come as the server tells them, to its owner and to everybody else', async () => {
    let state: ModelsState = TOLD
    const { models, asked } = await serve((response) => json(state)(response))
    expect(await models.state()).toEqual(TOLD)
    state = OWNED
    expect(await models.state()).toEqual(OWNED)
    expect(asked[0]).toMatchObject({ method: 'GET', url: '/api/models', headers: { authorization: 'Bearer x', 'x-spacelink-device': 'pc' } })
  })

  it('are changed with what was named, each at its own address', async () => {
    const connection = OWNED.connections[0]!
    const used = { today: '2026-12-26', limit: null, used: 4, running: 1, rows: [{ day: '2026-12-26', service: 'Claude', outside: true, use: 'answer', who: 'Me', asked: 1, read: 3, written: 1 }] }
    const { models, asked } = await serve((response, { method, url }) =>
      url.endsWith('/models') && method === 'GET' ? json(MODELS)(response)
        : url.endsWith('/try') ? json({ ok: true, ms: 1840, read: 95, written: 12, window: { tokens: 12288, holds: true } })(response)
          : url.includes('/use') ? json(used)(response)
            : url.endsWith('/connections') ? json({ connection, ...MODELS }, 201)(response)
              : json(OWNED)(response),
    )
    expect(await models.connect({ kind: 'own', address: 'http://192.168.1.20:11434' })).toEqual({ connection, ...MODELS })
    expect(await models.change('c-1', { keptTo: true })).toEqual(OWNED)
    expect(await models.listed('c-1')).toEqual(MODELS)
    expect(await models.attempt({ connection: 'c-1', model: 'm', use: 'answer' })).toEqual({ ok: true, ms: 1840, read: 95, written: 12, window: { tokens: 12288, holds: true } })
    expect(await models.set({ limit: null })).toEqual(OWNED)
    expect(await models.used()).toEqual(used)
    await models.used(7)
    expect(await models.remove('a/b')).toEqual(OWNED)
    expect(asked.map(({ method, url, body }) => [method, url, body])).toEqual([
      ['POST', '/api/models/connections', { kind: 'own', address: 'http://192.168.1.20:11434' }],
      ['POST', '/api/models/connections/c-1', { keptTo: true }],
      ['GET', '/api/models/connections/c-1/models', undefined],
      ['POST', '/api/models/try', { connection: 'c-1', model: 'm', use: 'answer' }],
      ['POST', '/api/models', { limit: null }],
      ['GET', '/api/models/use?days=31', undefined],
      ['GET', '/api/models/use?days=7', undefined],
      ['DELETE', '/api/models/connections/a%2Fb', undefined],
    ])
  })

  it('are null from a server that does not know them, which is not asked again', async () => {
    const { models, asked } = await serve(json({ error: 'No such endpoint' }, 404))
    expect(await models.state()).toBeNull()
    expect(await models.state()).toBeNull()
    expect(asked).toHaveLength(1)
  })

  it('say no in the words of the server, with all that came along', async () => {
    let answer = json({ error: 'The limit for today is reached.', why: 'limit', until: '2026-12-27T00:00:00Z' }, 429, { 'retry-after': '5' })
    const { models } = await serve((response) => answer(response))
    const refusal = (): Promise<ModelsRefusal> => models.set({ limit: 1 }).then(() => Promise.reject(new Error('it was taken')), (error: ModelsRefusal) => error)
    const said = await refusal()
    expect(said).toBeInstanceOf(Error)
    expect(said.message).toBe('The limit for today is reached.')
    expect({ ...said }).toMatchObject({ status: 429, why: 'limit', until: '2026-12-27T00:00:00Z', retryAfter: 5 })
    answer = json({ error: 'The list of hidden folders has changed. Look at it again.', hidden: ['A', 3] }, 409, { 'retry-after': 'tomorrow' })
    expect({ ...(await refusal()) }).toEqual({ status: 409, hidden: ['A'] })
    answer = json({ error: 'x', why: 'the moon' }, 502)
    expect({ ...(await refusal()) }).toEqual({ status: 502 })
    // Not the server itself, but something before it.
    answer = (response) => void response.writeHead(502).end('<html>Bad gateway')
    const between = await refusal()
    expect(between.message).toBe('The server did not answer about its AI models (502).')
    expect(between.status).toBeUndefined()
  })

  it('are given up on when the server is not there or takes too long', async () => {
    const { models, origin } = await serve(() => {}, { answerMs: 40 })
    await expect(models.state()).rejects.toThrow(`Could not reach ${origin}.`)
    await expect(models.attempt({ connection: 'c', model: 'm', use: 'answer' })).rejects.toThrow(`Could not reach ${origin}.`)
    await expect(models.ask(QUESTION, () => {})).rejects.toThrow(`Could not reach ${origin}.`)
  })

  it('make no sense as anything else, and nothing is made up for it', async () => {
    for (const body of ['<html>', 'null', '[]', '7', '{}', '{"uses":null}', '{"uses":{},"mayChange":true}']) expect(readModelsState(body), body).toBeNull()
    const { models } = await serve(json({}))
    for (const ask of [() => models.state(), () => models.listed('c'), () => models.connect({ kind: 'claude', key: 'k' }), () => models.attempt({ connection: 'c', model: 'm', use: 'look' }), () => models.used()]) {
      await expect(ask()).rejects.toThrow('The server did not answer about its AI models (200).')
    }
  })

  it('tell its owner through which connection a model is used, where the server says it', () => {
    const uses = { answer: { on: true, service: 'Claude', company: 'Anthropic', model: 'm', outside: true, connection: 'c-2' } }
    expect(readModelsState(JSON.stringify({ uses, mayChange: true, connections: [] }))!.uses.answer).toEqual(uses.answer)
  })

  it('never say that notes stay at home unless the server says so', () => {
    const uses = { answer: { on: true, service: 'X', model: 'm' }, look: { on: 'yes', service: 'X', model: 'm' }, listen: { on: true } }
    const state = readModelsState(JSON.stringify({ uses, mayChange: true, connections: [{ id: 'c', kind: 'a later one' }, null, { id: 'd', kind: 'claude' }] }))!
    expect(state.uses).toEqual({ answer: { on: true, service: 'X', company: '', model: 'm', outside: true }, look: { on: false }, listen: { on: false } })
    expect(state).toMatchObject({ mayUse: false, who: 'owner', keepHidden: false, connections: [{ id: 'd', kind: 'claude', name: 'd', hasKey: false, added: '' }] })
  })
})

describe('an answer', () => {
  it('is heard one event after the other, as each comes', async () => {
    let more: (() => void) | undefined
    const { models, asked } = await serve((response) => {
      begin(response).write(wire(START))
      more = () => {
        response.write(`: wait\n\n${wire(SENTENCE)}`)
        more = () => void response.end(wire(END))
      }
    })
    const heard: AnswerEvent[] = []
    await models.ask(QUESTION, (event) => {
      heard.push(event)
      more!()
    })
    expect(heard).toEqual([START, SENTENCE, END])
    expect(asked[0]).toMatchObject({ method: 'POST', url: '/api/models/ask', body: QUESTION, headers: { 'content-type': 'application/json' } })
  })

  it('is over with its last event, also when the server does not hang up', async () => {
    for (const last of [END, { kind: 'failed', why: 'busy', error: 'Claude is busy.' } satisfies AnswerEvent]) {
      let gone: Promise<void> | undefined
      const { models } = await serve((response) => {
        gone = new Promise((done) => response.on('close', done))
        begin(response).write(wire(START) + wire(last) + wire(SENTENCE))
      })
      const heard: AnswerEvent[] = []
      await models.ask(QUESTION, (event) => heard.push(event))
      expect(heard).toEqual([START, last])
      await gone
    }
  })

  it('broke off when the stream ends before that, is cut, or is silent for too long', async () => {
    for (const cut of [(response: ServerResponse) => response.end(), (response: ServerResponse) => response.destroy(), () => {}]) {
      const { models } = await serve((response) => void begin(response).write(wire(START), () => setImmediate(() => cut(response))), { silentMs: 300 })
      const heard: AnswerEvent[] = []
      await expect(models.ask(QUESTION, (event) => heard.push(event))).rejects.toThrow(/^The answer broke off\.$/)
      expect(heard).toEqual([START])
    }
    const page = await serve((response) => void response.end('<html>'))
    await expect(page.models.ask(QUESTION, () => {})).rejects.toThrow('The answer broke off.')
  })

  it('is waited for as long as the server says that it goes on', async () => {
    const { models } = await serve((response) => {
      begin(response).write(wire(START))
      let left = 6
      const timer = setInterval(() => {
        if (left-- > 0) return void response.write(': wait\n\n')
        clearInterval(timer)
        response.end(wire(END))
      }, 150)
      response.on('close', () => clearInterval(timer))
    }, { silentMs: 700 })
    const heard: AnswerEvent[] = []
    await models.ask(QUESTION, (event) => heard.push(event))
    expect(heard).toEqual([START, END])
  })

  it('is stopped by whoever asked: the server hears it, and nothing more is told', async () => {
    let gone: Promise<void> | undefined
    const { models, asked } = await serve((response) => {
      gone = new Promise((done) => response.on('close', done))
      begin(response).write(wire(START) + wire(SENTENCE))
    })
    const stop = new AbortController()
    const heard: AnswerEvent[] = []
    const answer = models.ask(QUESTION, (event) => {
      heard.push(event)
      stop.abort()
    }, stop.signal)
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' })
    await gone
    expect(heard).toEqual([START])
    await expect(models.ask(QUESTION, () => {}, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(asked).toHaveLength(1)
  })

  it('is refused in the words of the server, with nothing heard', async () => {
    const { models } = await serve(json({ error: 'Too many questions are being answered. Try again in a moment.' }, 429, { 'retry-after': '5' }))
    await expect(models.ask(QUESTION, () => expect.fail('heard something'))).rejects.toMatchObject({
      message: 'Too many questions are being answered. Try again in a moment.', status: 429, retryAfter: 5,
    })
  })

  it('lets a fault of whoever listens through as it is, and lets go of the server', async () => {
    let gone: Promise<void> | undefined
    const { models } = await serve((response) => {
      gone = new Promise((done) => response.on('close', done))
      begin(response).write(wire(START))
    })
    await expect(models.ask(QUESTION, () => { throw new Error('mine') })).rejects.toThrow('mine')
    await gone
  })
})

describe('the reader of an answer', () => {
  const ALL: AnswerEvent[] = [
    START, SENTENCE, { kind: 'left', text: 'x', why: 'cut' }, { kind: 'again', model: 'n' },
    { kind: 'end', found: 'partly', missing: 'What it cost.', read: 1, written: 2, counted: false, model: 'n', short: true },
    { kind: 'end', found: 'no', missing: '', unmatched: true, read: 1, written: 2, counted: true },
    { kind: 'failed', why: 'day', error: 'Come back tomorrow.' }, { kind: 'failed', why: 'workspace', error: 'Take another key.' },
  ]

  it('gives the same however the pieces are cut, and whatever ends the lines', () => {
    for (const lineEnd of ['\n', '\r\n', '\r']) {
      const text = `: wait\n\n${ALL.map(wire).join(': wait\n\n')}`.replaceAll('\n', lineEnd)
      for (const length of [1, 2, 3, 7, 64, text.length]) {
        const reader = answerReader()
        const heard: AnswerEvent[] = []
        for (let at = 0; at < text.length; at += length) heard.push(...reader.push(text.slice(at, at + length)), ...reader.push(''))
        expect(heard, `${JSON.stringify(lineEnd)} ${length}`).toEqual(ALL)
      }
    }
  })

  it('passes over what it does not know, and what makes no sense', () => {
    const { kind, ...said } = SENTENCE
    const nonsense = [
      'event: thought\ndata: {"text":"x"}\n\n', 'event: toString\ndata: {}\n\n', 'data: {"text":"x"}\n\n', 'event: sentence\n\n', 'event: sentence\ndata: {"te\n\n', 'event: sentence\ndata: null\n\n',
      'id: 3\nretry: 10\nnonsense\n\n',
      ...[{ sources: [] }, { sources: null }, { sources: [{ passage: 0, line: 1, to: 1, quote: 'x' }, { passage: 1, line: 3, to: 2, quote: 'x' }, { passage: 1, line: 1, to: 1, quote: '' }] }, { text: '' }, { text: 3 }]
        .map((change) => `event: ${kind}\ndata: ${JSON.stringify({ ...said, ...change })}\n\n`),
      'event: left\ndata: {"text":"x","why":"mood"}\n\n', 'event: end\ndata: {"found":"maybe"}\n\n',
    ]
    for (const one of nonsense) expect(answerReader().push(one), one).toEqual([])
    // A field of a later version is not passed on.
    expect(answerReader().push(`event: sentence\ndata: ${JSON.stringify({ ...said, kind: 'end', mood: 'good' })}\n\n`)).toEqual([SENTENCE])
    expect(answerReader().push('event: sentence\ndata: {"text":"a",\ndata: "sources":[{"passage":1,"line":1,"to":1,"quote":"a"}]}\n\n')).toEqual([
      { kind: 'sentence', text: 'a', sources: [{ passage: 1, line: 1, to: 1, quote: 'a' }], numbers: [] },
    ])
  })

  it('ends an answer that failed for a reason of a later version', () => {
    expect(answerReader().push('event: failed\ndata: {"why":"tired","error":"It is tired."}\n\n')).toEqual([{ kind: 'failed', why: 'broken', error: 'It is tired.' }])
    expect(answerReader().push('event: failed\ndata: {}\n\n')).toEqual([{ kind: 'failed', why: 'broken', error: 'The answer broke off.' }])
  })
})
