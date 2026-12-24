// @vitest-environment node
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  MODEL,
  Model,
  bestSteps,
  createMeaning,
  fetchModel,
  getMeaning,
  manifestInUse,
  noteSteps,
  pieces,
  readJson,
  removeMeaning,
  removeModel,
  vector,
} from './meaning.mjs'
import { VaultStore } from './vaultStore.mjs'

/** Set to a system error's code, for a disk that lets no folder be made. */
const disk = vi.hoisted(() => ({ refuses: '' }))
vi.mock('node:fs/promises', async (real) => {
  const actual = /** @type {typeof import('node:fs/promises')} */ (await real())
  return {
    ...actual,
    // Node names the reason only when it is asked for one folder, and says of
    // several that there is no such folder.
    mkdir: async (path, options) => {
      if (!disk.refuses) return actual.mkdir(path, options)
      throw Object.assign(new Error('refused'), { code: options?.recursive ? 'ENOENT' : disk.refuses })
    },
  }
})

const FIXTURES = fileURLToPath(new URL('./testing/fixtures/meaning/', import.meta.url))
const cases = JSON.parse(readFileSync(join(FIXTURES, 'cases.json'), 'utf8'))
const FILES = ['model.safetensors', 'tokenizer.json']

/** A text of a case: as it is, or as parts with how often each is there. */
const whole = (text) => (typeof text === 'string' ? text : text.map(([part, times]) => part.repeat(times)).join(''))
const named = (list) => list.map((one) => [one.about ?? one.query ?? one.path, one])

function all(steps) {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** How long the longest step of it took: nobody else is served in that time. */
function longestStep(steps) {
  let longest = 0
  for (;;) {
    const began = performance.now()
    const { done } = steps.next()
    longest = Math.max(longest, performance.now() - began)
    if (done) return longest
  }
}

const bitsOf = (score) => {
  const bytes = Buffer.alloc(8)
  bytes.writeDoubleBE(score)
  return bytes.toString('hex')
}

/** What has been opened in a test, closed after it. */
const cleanUps = []
afterEach(async () => {
  for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp()
})

async function folder() {
  const path = await mkdtemp(join(tmpdir(), 'spacelink-meaning-'))
  cleanUps.push(() => rm(path, { recursive: true, force: true }))
  return path
}

const until = async (ready, what = 'it') => {
  const end = performance.now() + 10_000
  for (;;) {
    const answer = await ready()
    if (answer) return answer
    if (performance.now() > end) throw new Error(`${what} did not come`)
    await new Promise((done) => setTimeout(done, 5))
  }
}

describe('the cases the Rust server is held to as well', () => {
  const model = new Model(FIXTURES)

  it.each(named(cases.tokens))('words: %s', (_name, { text, ids }) => {
    expect(model.tokens(whole(text))).toEqual(ids)
    // From memory, the second time.
    expect(model.tokens(whole(text))).toEqual(ids)
  })

  it.each(named(cases.pieces))('pieces: %s', (_name, { text, pieces: expected }) => {
    expect(pieces(whole(text))).toEqual(expected)
  })

  it.each(named(cases.vectors))('numbers: %s', (_name, { text, heading, path, vector: expected }) => {
    const made = vector(model.sum(text), heading ? model.sum(heading) : null, path ? model.sum(path) : null)
    expect(made && [...made]).toEqual(expected)
  })

  describe.each(named(cases.vaults))('%s', (_name, vault) => {
    const notes = new Map(vault.notes.map(({ path, text }) => [path, all(noteSteps(model, path, '', text))]))
    const best = (asked, asWhole) => all(bestSteps(notes, asked, { whole: asWhole, limit: 200, may: () => true }))

    it.each(named(vault.searches))('search: %s', (_query, { query, hits }) => {
      const asked = vector(model.sum(query), null, null)
      const found = asked ? best(asked, false) : []
      expect(found.map(({ path, line, score }) => [path, line, bitsOf(score)])).toEqual(
        hits.map(({ path, line, bits }) => [path, line, bits]),
      )
    })

    it.each(named(vault.related))('related: %s', (_path, { path, hits }) => {
      const row = notes.get(path).rows.at(-1)?.slice(-model.size)
      const found = row ? best(row, true).filter((hit) => hit.path !== path) : []
      expect(found.map((hit) => [hit.path, bitsOf(hit.score)])).toEqual(hits.map((hit) => [hit.path, hit.bits]))
    })
  })

  it('come with the model they were made from', async () => {
    const manifest = manifestInUse(join(FIXTURES, 'manifest.json'))
    for (const { name, bytes, sha256 } of manifest.files) {
      const body = await readFile(join(FIXTURES, name))
      expect([body.length, createHash('sha256').update(body).digest('hex')]).toEqual([bytes, sha256])
    }
  })
})

// What the spec says in words, by hand, so that not every case is only what the engine said once.
describe('a note in pieces', () => {
  it('has a piece for each item, with its line and its heading', () => {
    expect(pieces('# Mobil\n\n- Servis tiap 6 bulan\n- STNK habis Mei')).toEqual([
      { line: 3, heading: 'Mobil', text: '- Servis tiap 6 bulan' },
      { line: 4, heading: 'Mobil', text: '- STNK habis Mei' },
    ])
  })

  it('is cut between lines and at white space where it gets too long', () => {
    expect(pieces(`${'a '.repeat(200)}\n${'b '.repeat(100)}`).map(({ line, text }) => [line, text.length])).toEqual([[1, 400], [2, 200]])
    expect(pieces('ab cd '.repeat(100)).map(({ line, text }) => [line, text.length])).toEqual([[1, 498], [1, 102]])
  })
})

describe('hostile notes', () => {
  const model = new Model(FIXTURES)
  const MIB = 1 << 20
  it.each([
    ['a heading of white space', `# a${' '.repeat(MIB)}b`],
    ['a heading of gaps and signs', `# ${' #'.repeat(MIB / 2)}x`],
    ['one line of words', 'ab cd '.repeat(MIB / 6)],
    ['one word', 'x'.repeat(MIB)],
    ['one word nothing is known of', '\u0e01'.repeat(MIB / 3)],
    ['words of 199', `${'y'.repeat(199)} `.repeat(MIB / 200)],
    ['accents out of order', '\u0301\u0316'.repeat(MIB / 4)],
    ['a heading of accents out of order', `# ${'\u0301\u0316'.repeat(MIB / 4)}`],
    ['a heading of addresses', `# ${'https://a '.repeat(MIB / 10)}`],
    ['line ends', '\n'.repeat(MIB)],
    ['front matter nobody closes', `---\n${'a\n'.repeat(MIB / 2)}`],
    ['a fence nobody closes', `\`\`\`\n${'\n'.repeat(MIB)}`],
    ['as many headings as fit', '# mobil\n'.repeat(MIB / 8)],
    ['a long heading above many small blocks', `# ${'mobil '.repeat(MIB / 12)}\n${'a\n\n'.repeat(MIB / 6)}`],
    ['bytes that are no text', Buffer.from(Array.from({ length: MIB }, (_, at) => (at * 7919) % 256)).toString('utf8')],
    ['halves of characters', '\ud83d\n\ude00 '.repeat(MIB / 8)],
  ])('%s: one after another, and never long at a time', (_name, text) => {
    // A turn is 12 ms and one step more. Generous here, where other things run beside it.
    expect(longestStep(noteSteps(model, 'a.md', '', text))).toBeLessThan(150)
  }, 30_000)
})

// Putting marks in order takes the square of their number, so no text of a note may come whole.
it('never asks for the words of a long text at once', () => {
  let longest = 0
  class Watched extends Model {
    tokens(text) {
      longest = Math.max(longest, [...text].length)
      return super.tokens(text)
    }
  }
  const marks = '\u0301\u0323'.repeat(200_000)
  all(noteSteps(new Watched(FIXTURES), 'a.md', '', `# ${marks}\n${marks}\n\n\`\`\`\n${marks}`))
  expect(longest).toBe(500)
})

describe('reading JSON a little at a time', () => {
  it.each([
    '{"a":{"b":[1,-2.5e3,true,false,null,"x"],"":{}},"c":[]}',
    ' {\n "\\u00e9\\"\\\\" : "\\ud83d\\ude00é漢" , "end\\\\": "\\\\" } ',
    '[]',
    '"alone"',
    '12',
    '{"__proto__":{"a":1},"constructor":2}',
  ])('says what JSON.parse does: %s', (text) => {
    const plain = (value) =>
      value instanceof Map ? Object.fromEntries([...value].map(([key, one]) => [`_${key}`, plain(one)])) : Array.isArray(value) ? value.map(plain) : value
    const parsed = JSON.parse(text, function (_key, value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
      return Object.fromEntries(Object.entries(value).map(([key, one]) => [`_${key}`, one]))
    })
    expect(plain(all(readJson(Buffer.from(text))))).toEqual(parsed)
  })

  it.each(['', '{', '{"a"', '{"a":', '{"a":1', '["a', '"\\', ']', '{"a":}', 'nope', '[1 2'])('refuses what ends too soon: %s', (text) => {
    expect(() => all(readJson(Buffer.from(text)))).toThrow()
  })
})

describe('a model that is not one', () => {
  const table = (header, body = Buffer.alloc(64)) => {
    const json = Buffer.from(typeof header === 'string' ? header : JSON.stringify(header))
    const length = Buffer.alloc(8)
    length.writeBigUInt64LE(BigInt(json.length))
    return Buffer.concat([length, json, body])
  }
  it.each([
    ['nothing', Buffer.alloc(0)],
    ['a header longer than the file', Buffer.from('ffffffffffffff7f', 'hex')],
    ['a header that is no JSON', table('{')],
    ['other numbers', table({ embeddings: { dtype: 'F32', shape: [8, 8], data_offsets: [0, 64] } })],
    ['fewer rows than it says', table({ embeddings: { dtype: 'I8', shape: [80, 8], data_offsets: [0, 640] } })],
    ['fewer rows than there are words', table({ embeddings: { dtype: 'I8', shape: [8, 8], data_offsets: [0, 64] } })],
  ])('is refused: %s', async (_name, body) => {
    const dir = await folder()
    await copyFile(join(FIXTURES, 'tokenizer.json'), join(dir, 'tokenizer.json'))
    await writeFile(join(dir, 'model.safetensors'), body)
    expect(() => new Model(dir)).toThrow()
  })
})

// ---------------------------------------------------------------------------

/** A server that has the model, and does what a test wants first. */
async function modelServer() {
  const bodies = Object.fromEntries(FILES.map((name) => [`/${name}`, readFileSync(join(FIXTURES, name))]))
  const served = {
    /** @type {{ url: string, headers: import('node:http').IncomingHttpHeaders }[]} */
    asked: [],
    /** Answers a request itself when it returns true. @type {(request: any, response: any, body: Buffer) => boolean | void} */
    first: () => false,
    manifest: null,
  }
  const server = createServer((request, response) => {
    served.asked.push({ url: request.url, headers: request.headers })
    const body = bodies[request.url]
    if (served.first(request, response, body)) return
    if (!body) return void response.writeHead(404).end()
    const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? '')?.[1] ?? 0)
    if (from) response.writeHead(206, { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` })
    response.end(body.subarray(from))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  cleanUps.push(async () => {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
  })
  const manifest = manifestInUse(join(FIXTURES, 'manifest.json'))
  const at = `http://127.0.0.1:${server.address().port}`
  served.manifest = { ...manifest, files: manifest.files.map((file) => ({ ...file, url: `${at}/${file.name}` })) }
  served.at = at
  return served
}

/** The model's folder in `dir`, with its files in it. */
async function putModel(dir) {
  const path = join(dir, 'tiny-8')
  await mkdir(path, { recursive: true })
  for (const name of FILES) await copyFile(join(FIXTURES, name), join(path, name))
  return path
}

const WAITS = [1, 1, 1, 1]

describe('getting the model', () => {
  let served
  let dir
  beforeEach(async () => {
    served = await modelServer()
    dir = join(await folder(), 'meaning')
  })
  const get = (more = {}) => fetchModel({ dir, manifest: served.manifest, waits: WAITS, ...more })

  it('puts both files in a folder of its own, and leaves nothing else', async () => {
    const told = []
    const path = await get({ received: (bytes) => told.push(bytes) })
    expect(path).toBe(join(dir, 'tiny-8'))
    expect((await readdir(path)).sort()).toEqual(FILES)
    for (const name of FILES) expect(await readFile(join(path, name))).toEqual(await readFile(join(FIXTURES, name)))
    expect(told).toEqual([...told].sort((a, b) => a - b))
    expect(told.at(-1)).toBe(served.manifest.files.reduce((sum, file) => sum + file.bytes, 0))
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o700)
  })

  it('says nothing of whoever asks', async () => {
    await get()
    expect(served.asked.map(({ url }) => url)).toEqual(FILES.map((name) => `/${name}`))
    for (const { headers } of served.asked) {
      expect(headers['user-agent']).toBe('SpaceLink')
      expect(headers['accept-encoding']).toBe('identity')
      for (const name of ['authorization', 'cookie', 'referer', 'origin', 'range']) expect(headers[name]).toBeUndefined()
    }
  })

  it('asks for nothing that is there already', async () => {
    await get()
    served.asked.length = 0
    await get()
    expect(served.asked).toEqual([])
  })

  it('goes on where it was cut off', async () => {
    let cuts = 0
    served.first = (request, response, body) => {
      if (request.url !== '/tokenizer.json' || cuts++) return
      response.writeHead(200, { 'content-length': body.length })
      response.write(body.subarray(0, 700), () => setTimeout(() => response.destroy(), 20))
      return true
    }
    await get()
    expect(served.asked.map(({ headers }) => headers.range)).toEqual([undefined, undefined, 'bytes=700-'])
  })

  it('begins again with a server that does not know how to go on', async () => {
    await mkdir(join(dir, 'tiny-8'), { recursive: true })
    await writeFile(join(dir, 'tiny-8', 'tokenizer.json.part'), 'what an earlier attempt left')
    served.first = (_request, response, body) => {
      response.end(body)
      return true
    }
    await get()
    expect(served.asked.at(-1).headers.range).toBe('bytes=28-')
    expect(await readFile(join(dir, 'tiny-8', 'tokenizer.json'))).toEqual(await readFile(join(FIXTURES, 'tokenizer.json')))
  })

  it.each([
    ['another part than it asked for', (response) => response.writeHead(206, { 'content-range': 'bytes 5-9/10' }).end('other')],
    ['that there is no such part', (response) => response.writeHead(416).end()],
  ])('begins again when it is sent %s', async (_name, answer) => {
    await mkdir(join(dir, 'tiny-8'), { recursive: true })
    await writeFile(join(dir, 'tiny-8', 'tokenizer.json.part'), 'what an earlier attempt left')
    served.first = (request, response) => {
      if (!request.headers.range) return
      answer(response)
      return true
    }
    await get()
    expect((await readdir(join(dir, 'tiny-8'))).sort()).toEqual(FILES)
  })

  it('throws away what is not the model', async () => {
    served.first = (_request, response, body) => {
      const other = Buffer.from(body)
      other[body.length - 1] ^= 1
      response.end(other)
      return true
    }
    await expect(get()).rejects.toThrow('What arrived is not the expected model, so it was thrown away. Try again.')
    expect(await readdir(join(dir, 'tiny-8'))).toEqual([])
  })

  it('stops a file that does not end', async () => {
    let sent = 0
    served.first = (_request, response) => {
      const more = () => {
        while (!response.destroyed && response.write(Buffer.alloc(16_384))) sent += 16_384
      }
      response.on('drain', more)
      more()
      return true
    }
    await expect(get()).rejects.toThrow('not the expected model')
    expect(await readdir(join(dir, 'tiny-8'))).toEqual([])
    expect(sent).toBeLessThan(50_000_000)
  })

  it('gives up after five times', async () => {
    served.first = (_request, response) => {
      response.destroy()
      return true
    }
    await expect(get()).rejects.toThrow(
      'The model could not be fetched from huggingface.co. Check the internet connection and try again.',
    )
    expect(served.asked).toHaveLength(5)
  })

  it('does not wait for a server that says nothing', async () => {
    served.first = (_request, response, body) => {
      if (served.asked.length < 3) return true // never answered
      if (served.asked.length === 3) return void response.writeHead(200, { 'content-length': body.length }).flushHeaders() || true
    }
    await get({ silent: 100 })
    expect((await readdir(join(dir, 'tiny-8'))).sort()).toEqual(FILES)
  })

  it.each([404, 500, 204, 302])('says that it was answered %i', async (status) => {
    served.first = (_request, response) => {
      response.writeHead(status).end()
      return true
    }
    await expect(get()).rejects.toThrow(`huggingface.co answered ${status} instead of the model.`)
    expect(served.asked).toHaveLength(1)
  })

  it('follows where it is sent on to, and not for ever', async () => {
    served.first = (request, response) => {
      const turn = Number(new URL(request.url, served.at).searchParams.get('turn') ?? 0)
      if (turn === 5) request.url = request.url.split('?')[0]
      if (turn >= 5) return false
      response.writeHead(302, { location: `${request.url.split('?')[0]}?turn=${turn + 1}` }).end()
      return true
    }
    // The fixture's server looks a body up by the whole address, so give it here.
    const plain = served.first
    served.first = (request, response) => {
      if (plain(request, response)) return true
      response.end(readFileSync(join(FIXTURES, request.url.slice(1))))
      return true
    }
    await get()
    served.first = (request, response) => {
      response.writeHead(302, { location: request.url }).end()
      return true
    }
    await rm(dir, { recursive: true })
    served.asked.length = 0
    await expect(get()).rejects.toThrow('answered 302 instead of the model')
    expect(served.asked).toHaveLength(6)
  })

  it.each(['http://localhost:1/x', 'http://192.0.2.1/x', 'file:///etc/passwd', 'ftp://127.0.0.1/x', 'http://127.0.0.1.example/x', 'http://'])(
    'is not sent on to %s',
    async (location) => {
      served.first = (_request, response) => {
        response.writeHead(302, { location }).end()
        return true
      }
      await expect(get()).rejects.toThrow('answered 302 instead of the model')
      expect(served.asked).toHaveLength(1)
    },
  )

  it('fetches over TLS alone, but for a test', async () => {
    served.first = (_request, response) => {
      response.writeHead(302, { location: `${served.at}/other` }).end()
      return true
    }
    await expect(get({ manifest: { ...served.manifest, loopback: false } })).rejects.toThrow('answered 302')
    expect(MODEL.files.every(({ url }) => url.startsWith('https://huggingface.co/'))).toBe(true)
  })

  it('stops when it is told to, and keeps what it has', async () => {
    const stop = new AbortController()
    served.first = (_request, response, body) => {
      response.writeHead(200, { 'content-length': body.length })
      response.write(body.subarray(0, 100))
      return true
    }
    await expect(get({ signal: stop.signal, received: (bytes) => bytes === 100 && stop.abort() })).rejects.toThrow()
    expect(await readdir(join(dir, 'tiny-8'))).toEqual(['model.safetensors.part'])
    served.first = () => false
    await get()
    expect(served.asked[1].headers.range).toBe('bytes=100-')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names the folder it could not write in', async () => {
    await mkdir(dir)
    await chmod(dir, 0o500)
    await expect(get()).rejects.toMatchObject({
      message: `The model could not be saved in ${join(dir, 'tiny-8')} (EACCES).`,
      others: 'The model could not be saved (EACCES).',
    })
  })

  it('says why when a file is where the folder should be', async () => {
    await writeFile(dir, '')
    await expect(get()).rejects.toMatchObject({ others: expect.stringMatching(/^The model could not be saved \(E[A-Z]+\)\.$/) })
  })

  describe('while somebody else may be at it', () => {
    const lock = () => join(dir, 'tiny-8', 'lock')
    const leave = async (holder, age) => {
      await mkdir(join(dir, 'tiny-8'), { recursive: true })
      await writeFile(lock(), typeof holder === 'string' ? holder : JSON.stringify(holder))
      const at = new Date(Date.now() + age)
      await utimes(lock(), at, at)
    }
    const BUSY = 'The model is already being fetched.'

    it('lets one of two do it', async () => {
      const both = await Promise.allSettled([get(), get()])
      expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(both.find(({ status }) => status === 'rejected').reason.message).toBe(BUSY)
      expect((await readdir(join(dir, 'tiny-8'))).sort()).toEqual(FILES)
    })

    it.each([
      ['on another computer', { pid: 1, host: 'elsewhere', id: 'a' }, -30_000],
      ['that lives here', { pid: process.ppid, host: hostname(), id: 'a' }, -30_000],
      ['that did not write down who it is', '', 0],
    ])('leaves it to one %s', async (_name, holder, age) => {
      await leave(holder, age)
      await expect(get()).rejects.toThrow(BUSY)
      expect(served.asked).toEqual([])
      expect(await readdir(join(dir, 'tiny-8'))).toEqual(['lock'])
    })

    it.each([
      ['has not done anything for a minute', { pid: 1, host: 'elsewhere', id: 'a' }, -61_000],
      ['had a wrong clock', { pid: 1, host: 'elsewhere', id: 'a' }, 3_600_000],
      ['was killed', { pid: 2 ** 22 + 5, host: hostname(), id: 'a' }, 0],
      ['had the number this one has now', { pid: process.pid, host: hostname(), id: 'a' }, 0],
      ['wrote nonsense, a while ago', 'null', -61_000],
    ])('takes over from one that %s', async (_name, holder, age) => {
      await leave(holder, age)
      await get()
      expect((await readdir(join(dir, 'tiny-8'))).sort()).toEqual(FILES)
    })

    it('does not take over from one whose file still grows', async () => {
      await leave({ pid: 1, host: 'elsewhere', id: 'a' }, -600_000)
      await writeFile(join(dir, 'tiny-8', 'tokenizer.json.part'), 'x')
      await expect(get()).rejects.toThrow(BUSY)
    })
  })

  describe('while it goes on', () => {
    /** Sends the first part of the table, and the rest once it is let go. */
    const inTwo = () => {
      let let_go
      served.first = (_request, response, body) => {
        if (served.asked.length > 1) return
        response.writeHead(200, { 'content-length': body.length })
        response.write(body.subarray(0, 300))
        let_go = () => response.write(body.subarray(300, 400))
        return true
      }
      return () => let_go()
    }

    it.each([
      ['removed', 'The model is no longer being fetched.', () => removeModel({ dir, manifest: served.manifest })],
      [
        'taken over',
        'The model is already being fetched.',
        () => writeFile(join(dir, 'tiny-8', 'lock'), JSON.stringify({ pid: 1, host: 'elsewhere', id: 'a' })),
      ],
    ])('ends when the model was %s, and not after all of it has come', async (_name, sentence, act) => {
      const go = inTwo()
      let some
      const came = new Promise((done) => (some = done))
      const fetching = get({ checked: 0, received: (bytes) => bytes === 300 && some() })
      fetching.catch(() => {})
      await came
      await act()
      go()
      await expect(fetching).rejects.toThrow(sentence)
      expect(served.asked).toHaveLength(1)
    })
  })

  // A limit of nothing for a file is a full disk anybody can have.
  it.skipIf(process.platform === 'win32')('leaves no lock behind that it could not write', async () => {
    const program = `
      import { fetchModel, manifestInUse } from ${JSON.stringify(new URL('./meaning.mjs', import.meta.url).href)}
      const manifest = manifestInUse(${JSON.stringify(join(FIXTURES, 'manifest.json'))})
      await fetchModel({ dir: ${JSON.stringify(dir)}, manifest }).catch((error) => console.log(error.message))`
    const shell = 'trap "" XFSZ; ulimit -f 0; exec "$0" --input-type=module -e "$1"'
    const child = spawn('sh', ['-c', shell, process.execPath, program], { stdio: ['ignore', 'pipe', 'inherit'] })
    let said = ''
    child.stdout.on('data', (some) => (said += some))
    await new Promise((done) => child.on('close', done))
    expect(said).toMatch(/could not be saved/)
    expect(await readdir(join(dir, 'tiny-8'))).toEqual([])
    await get()
  })

  it('can be taken away again, with all that is left of it', async () => {
    await get()
    await writeFile(join(dir, 'tiny-8', 'tokenizer.json.part'), 'x')
    await removeModel({ dir, manifest: served.manifest })
    expect(await readdir(dir)).toEqual([])
    await removeModel({ dir, manifest: served.manifest })
  })

  it('does not follow a link out of its folder when it is taken away', async () => {
    const elsewhere = await folder()
    await writeFile(join(elsewhere, 'mine.txt'), 'mine')
    await mkdir(dir, { recursive: true })
    await symlink(elsewhere, join(dir, 'tiny-8'), 'junction')
    await removeModel({ dir, manifest: served.manifest })
    expect(await readFile(join(elsewhere, 'mine.txt'), 'utf8')).toBe('mine')
  })

  it('is what the two commands do', async () => {
    const file = join(await folder(), 'manifest.json')
    await writeFile(file, JSON.stringify(served.manifest))
    process.env.SPACELINK_MEANING_MANIFEST = file
    try {
      expect(await getMeaning(dir)).toBe(`Search by meaning is ready. The model is in ${join(dir, 'tiny-8')}.`)
      expect(await removeMeaning(dir)).toBe('Search by meaning is off. The model was deleted.')
    } finally {
      delete process.env.SPACELINK_MEANING_MANIFEST
    }
    expect(manifestInUse()).toBe(MODEL)
  })

  it.each(['..', '../x', 'a/b', 'a\\b', '', '.hidden', 'a\n'])('does not take %j for the name of a folder', async (id) => {
    const file = join(await folder(), 'manifest.json')
    await writeFile(file, JSON.stringify({ ...served.manifest, id }))
    expect(() => manifestInUse(file)).toThrow('is not a name')
  })
})

// ---------------------------------------------------------------------------

const OWNER = { actor: { kind: 'person', id: 'owner', name: 'Owner', via: 'token' }, rules: null }
const ASSISTANT = { actor: { kind: 'ai', id: 'app', name: 'App', via: 'app' }, rules: null }
/** A person from whom the folder `Private` is kept. */
const GUEST = {
  actor: { kind: 'person', id: 'guest', name: 'Guest', via: 'account' },
  rules: [{ folder: '', access: 'write' }, { folder: 'Private', access: 'none' }],
}

const NOTES = {
  'Car/Garage.md': '# Bengkel\n\n- Servis mobil\n- Ban motor rusak',
  'Car/Tax.md': 'Pajak mobil',
  'Rumah/Kunci.md': 'Kunci rumah',
  'Private/Mobil.md': 'mobil mobil mobil',
}

/** A vault and a search over it, reached as the server reaches it. */
async function search({ model = true, notes = NOTES, wrap = (store) => store, ...options } = {}) {
  const root = await folder()
  const dir = join(await folder(), 'meaning')
  if (model) await putModel(dir)
  for (const [path, text] of Object.entries(notes)) await writeNote(root, path, text)
  const store = wrap(new VaultStore(root))
  const context = { store }
  const meaning = createMeaning({ dir, manifest: manifestInUse(join(FIXTURES, 'manifest.json')), waits: WAITS, ...options })
  cleanUps.push(() => meaning.close())
  let caller = OWNER
  const server = createServer(async (request, response) => {
    try {
      if (!(await meaning.handle(request, response, new URL(request.url, 'http://localhost'), context, caller, async () => caller))) response.writeHead(418).end('{}')
    } catch (error) {
      response.writeHead(error.status ?? 500).end(JSON.stringify({ error: error.message }))
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  cleanUps.push(async () => {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
  })
  const at = `http://127.0.0.1:${server.address().port}`
  const ask = async (path, init) => {
    const response = await fetch(`${at}/api/meaning${path}`, init)
    return { status: response.status, ...(await response.json()) }
  }
  return {
    root,
    dir,
    folder: join(dir, 'tiny-8'),
    context,
    meaning,
    ask,
    as: async (who, path, init) => {
      caller = who
      try {
        return await ask(path, init)
      } finally {
        caller = OWNER
      }
    },
    turn: (on) => ask('', { method: 'POST', body: JSON.stringify({ on }) }),
    write: (path, text) => writeNote(root, path, text),
    paths: async (path) => (await ask(path)).hits.map((hit) => hit.path),
    ready: () => until(async () => ((await ask('')).state === 'ready' ? true : null), 'the index'),
  }
}

async function writeNote(root, path, text) {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), text)
}

describe('what the search answers', () => {
  it('is off without the model, and then does not touch a note', async () => {
    let asked = 0
    const one = await search({
      model: false,
      wrap: (store) => Object.assign(store, { list: async () => void asked++ ?? [] }),
    })
    expect(await one.ask('')).toEqual({
      status: 200,
      state: 'off',
      model: 'tiny-8',
      licence: 'MIT',
      from: 'huggingface.co',
      bytes: 3070,
      mayChange: true,
    })
    for (const path of ['/search?q=mobil', '/related?path=Car/Tax.md']) {
      expect(await one.ask(path)).toEqual({ status: 409, error: 'Search by meaning is off on this server.' })
    }
    expect(asked).toBe(0)
  })

  it('finds the best place of each note', async () => {
    const one = await search()
    const { status, complete, hits } = await one.ask('/search?q=ban+motor+rusak')
    expect([status, complete]).toEqual([200, true])
    expect(hits).toHaveLength(4)
    const garage = hits.find(({ path }) => path === 'Car/Garage.md')
    expect(garage).toEqual({
      path: 'Car/Garage.md',
      line: 4,
      score: garage.score,
      hash: createHash('sha256').update(NOTES['Car/Garage.md']).digest('hex'),
    })
    for (const { score } of hits) expect(score).toBe(Math.floor(score * 10_000 + 0.5) / 10_000)
    expect(hits.map(({ score }) => score)).toEqual(hits.map(({ score }) => score).sort((a, b) => b - a))
    expect((await one.ask('/search?q=ban+motor+rusak&limit=1')).hits).toEqual(hits.slice(0, 1))
    expect(await one.ask('/search?q=qqq')).toEqual({ status: 200, complete: true, hits: [] })
  })

  it('says which notes are close to one, without that one', async () => {
    const one = await search()
    const { status, complete, hits } = await one.ask('/related?path=Car/Garage.md')
    expect([status, complete]).toEqual([200, true])
    expect(hits.map(({ path }) => path).sort()).toEqual(['Car/Tax.md', 'Private/Mobil.md', 'Rumah/Kunci.md'])
    expect(Object.keys(hits[0])).toEqual(['path', 'score'])
  })

  it.each([
    ['/search', 'Say what to look for, as ?q=...'],
    ['/search?q=%20%0a%c2%a0', 'Say what to look for, as ?q=...'],
    ...['', '0', '201', '-1', '1.5', '1e2', '007', '+5', 'x', '9999999999999999999999'].map((limit) => [
      `/search?q=a&limit=${limit}`,
      'limit must be a whole number from 1 to 200.',
    ]),
    ['/related?path=a.md&limit=0', 'limit must be a whole number from 1 to 200.'],
    ['/related?path=Car/photo.png', '"Car/photo.png" is not a note.'],
    ['/related', 'A path is required.'],
    ['/related?path=../x.md', '"../x.md" is outside the vault.'],
    ['/related?path=/etc/x.md', '"/etc/x.md" must be relative to the vault.'],
  ])('refuses %s', async (path, error) => {
    const one = await search()
    expect(await one.ask(path)).toEqual({ status: 400, error })
  })

  it('takes the first 1,000 characters of a question', async () => {
    const one = await search()
    const long = (end) => one.ask(`/search?q=${encodeURIComponent(`${'😀 '.repeat(497)}mobil${end}`)}`)
    expect((await long('')).hits[0].path).toBe('Private/Mobil.md')
    expect((await long(' kunci kunci')).hits).toEqual((await long('')).hits)
  })

  it('leaves to the server what is not its own', async () => {
    const one = await search()
    for (const [path, method] of [['/other', 'GET'], ['/search?q=a', 'POST'], ['', 'DELETE'], ['', 'PUT'], ['/', 'GET']]) {
      expect((await one.ask(path, { method })).status).toBe(418)
    }
  })

  it('keeps up with the vault, at once when it is told', async () => {
    const one = await search()
    await one.ready()
    expect(await one.paths('/search?q=oli')).toHaveLength(4)
    await one.write('Oli.md', 'oli')
    one.meaning.changed(one.context)
    expect((await one.paths('/search?q=oli'))[0]).toBe('Oli.md')
    await one.write('Oli.md', 'kunci')
    await rename(join(one.root, 'Car/Tax.md'), join(one.root, 'Taxes.md'))
    await rm(join(one.root, 'Private'), { recursive: true })
    one.meaning.changed(one.context)
    const { hits } = await one.ask('/search?q=oli')
    expect(hits.map(({ path }) => path).sort()).toEqual(['Car/Garage.md', 'Oli.md', 'Rumah/Kunci.md', 'Taxes.md'])
    expect(hits.find(({ path }) => path === 'Oli.md').hash).toBe(createHash('sha256').update('kunci').digest('hex'))
  })

  it('sees within three seconds what another program did', async () => {
    const one = await search()
    await one.ready()
    await one.write('Oli.md', 'oli')
    const began = performance.now()
    await until(async () => (await one.paths('/search?q=oli'))[0] === 'Oli.md')
    expect(performance.now() - began).toBeLessThan(3_000)
  })

  it('reads again only what changed', async () => {
    const read = []
    const one = await search({
      wrap: (store) => {
        const { read: reading } = store
        return Object.assign(store, { read: (path) => (read.push(path), reading.call(store, path)) })
      },
    })
    await one.ask('/search?q=mobil')
    expect(read.sort()).toEqual(Object.keys(NOTES).sort())
    read.length = 0
    await one.write('Car/Tax.md', 'pajak')
    one.meaning.changed(one.context)
    await Promise.all([one.ask('/search?q=mobil'), one.ask('/search?q=oli'), one.ask('/related?path=Car/Tax.md')])
    expect(read).toEqual(['Car/Tax.md'])
  })

  it('leaves out a note that cannot be read until it changes', async () => {
    let tries = 0
    const one = await search({
      wrap: (store) => {
        const { read } = store
        return Object.assign(store, {
          read: async (path) => {
            if (path !== 'Car/Tax.md' || ++tries > 1) return read.call(store, path)
            throw Object.assign(new Error('it is locked'), { code: 'EBUSY' })
          },
        })
      },
    })
    expect(await one.paths('/search?q=pajak')).not.toContain('Car/Tax.md')
    expect(await one.ask('/related?path=Car/Tax.md')).toEqual({ status: 200, complete: true, hits: [] })
    one.meaning.changed(one.context)
    await one.ask('/search?q=pajak')
    expect(tries).toBe(1)
    await one.write('Car/Tax.md', 'Pajak motor')
    one.meaning.changed(one.context)
    expect(await one.paths('/search?q=pajak')).toContain('Car/Tax.md')
  })

  it('answers from what is ready when the rest takes too long', async () => {
    let let_go
    const held = new Promise((done) => (let_go = done))
    const one = await search({
      wrap: (store) => {
        const { read } = store
        return Object.assign(store, { read: async (path) => (path === 'Car/Tax.md' ? held : null, path === 'Car/Tax.md' && (await held), read.call(store, path)) })
      },
    })
    // The one that changed last is read first, so all others are after it.
    for (const [path, age] of [['Car/Tax.md', 9], ['Rumah/Kunci.md', 1]]) {
      const at = new Date(Date.now() - age * 1_000)
      await utimes(join(one.root, path), at, at)
    }
    const began = performance.now()
    const answer = await one.ask('/search?q=mobil')
    expect(performance.now() - began).toBeGreaterThan(1_800)
    expect(performance.now() - began).toBeLessThan(3_500)
    expect(answer.complete).toBe(false)
    expect(answer.hits.map(({ path }) => path)).toContain('Rumah/Kunci.md')
    expect(answer.hits.map(({ path }) => path)).not.toContain('Car/Tax.md')
    expect((await one.ask('')).state).toBe('building')
    let_go()
    await one.ready()
    expect((await one.ask('/search?q=mobil')).complete).toBe(true)
  })

  it('keeps the notes changed last when there is no room for all', async () => {
    const one = await search({
      most: 4,
      notes: { 'big.md': 'mobil\n\n'.repeat(9), 'old.md': 'oli', 'new.md': 'oli\n\nban\n\ntax', 'Private/last.md': 'oli\n\nban' },
    })
    const order = ['Private/last.md', 'big.md', 'old.md', 'new.md'] // new.md does not fit any more, old.md does
    const age = async (paths) => {
      for (const [place, path] of paths.entries()) {
        const at = new Date(Date.now() - place * 60_000)
        await utimes(join(one.root, path), at, at)
      }
      one.meaning.changed(one.context)
    }
    await age(order)
    const answer = await one.ask('/search?q=oli')
    expect(answer.complete).toBe(false)
    expect(answer.hits.map(({ path }) => path).sort()).toEqual(['Private/last.md', 'old.md'])
    expect(await one.ask('')).toMatchObject({ state: 'ready', indexed: 2, total: 4 })
    // Listed, and not looked at: no 404, and no answer either.
    expect(await one.ask('/related?path=big.md')).toEqual({ status: 200, complete: false, hits: [] })
    // Room again.
    await rm(join(one.root, 'big.md'))
    await rm(join(one.root, 'Private'), { recursive: true })
    await age(['old.md', 'new.md'])
    expect(await one.ask('/search?q=oli')).toMatchObject({ complete: true, hits: [{}, {}] })
  })

  it('answers what the server says of a folder that is gone', async () => {
    const one = await search()
    await one.ready()
    await rename(one.root, `${one.root}-gone`)
    cleanUps.push(() => rm(`${one.root}-gone`, { recursive: true, force: true }))
    one.meaning.changed(one.context)
    for (const path of ['', '/search?q=mobil', '/related?path=Car/Tax.md']) {
      expect(await one.ask(path)).toMatchObject({ status: 503, error: expect.stringContaining('is not there') })
    }
    await rename(`${one.root}-gone`, one.root)
    expect(await one.paths('/search?q=mobil')).toHaveLength(4)
  })

  it('says how far it is while the drive of the vault does not answer', async () => {
    let looks = 0
    const never = () => new Promise(() => {})
    const one = await search({
      wrap: (store) => Object.assign(store, { list: never, checkRoot: () => (looks++, never()) }),
    })
    for (let time = 0; time < 5; time++) {
      const began = performance.now()
      expect(await one.ask('')).toMatchObject({ status: 200, state: 'building', indexed: 0 })
      expect(performance.now() - began).toBeLessThan(3_000)
    }
    // Each look is a thread that hangs, and there are four for all files.
    expect(looks).toBeLessThanOrEqual(1)
  }, 15_000)

  it('says that the model is damaged when a row of it cannot be read any more', async () => {
    let cut
    const one = await search({
      wrap: (store) => {
        const { list } = store
        return Object.assign(store, { list: async () => (await cut(), list.call(store)) })
      },
    })
    cut = () => truncate(join(one.folder, 'model.safetensors'), 100)
    const DAMAGED = "The model's files are damaged. Turn search by meaning off and on again."
    const answer = { status: 503, error: `Search by meaning is not working: ${DAMAGED}` }
    expect(await one.ask('/search?q=mobil')).toEqual(answer)
    expect(await one.ask('/related?path=Car/Tax.md')).toEqual(answer)
    expect(await one.ask('')).toMatchObject({ status: 200, state: 'failed', error: DAMAGED })
  })

  it('says the same everywhere once the server stops', async () => {
    const one = await search()
    await one.ready()
    one.meaning.close()
    for (const path of ['', '/search?q=mobil', '/related?path=Car/Tax.md']) {
      expect(await one.ask(path)).toEqual({ status: 503, error: 'Search by meaning is not working: the server is stopping.' })
    }
  })

  it('lets others have their turn while very many ask at once', async () => {
    const one = await search({ notes: Object.fromEntries(Array.from({ length: 300 }, (_, at) => [`${at}.md`, 'motor rusak\n\n'.repeat(2000)])) })
    await one.ready()
    await one.ask('/search?q=mobil')
    let longest = 0
    let last = performance.now()
    const clock = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
    }, 1)
    cleanUps.push(() => clearInterval(clock))
    const answers = await Promise.all(Array.from({ length: 300 }, () => one.ask('/search?q=mobil&limit=1')))
    expect(answers.every(({ status, hits }) => status === 200 && hits.length === 1)).toBe(true)
    expect(longest).toBeLessThan(600)
  }, 60_000)

  it('lets others have their turn while it reads the vault and answers', async () => {
    const notes = Object.fromEntries(
      Array.from({ length: 40 }, (_, at) => [`${at}.md`, `# Mobil\n${'motor rusak servis\n\n'.repeat(1_500)}`]),
    )
    const one = await search({ notes })
    let longest = 0
    let last = performance.now()
    const clock = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
    }, 1)
    cleanUps.push(() => clearInterval(clock))
    await one.ready()
    expect((await one.ask('/search?q=mobil')).hits).toHaveLength(20)
    expect(longest).toBeLessThan(200)
  }, 30_000)
})

describe('what somebody may not read', () => {
  it('is in no answer, and takes nobody\'s place', async () => {
    const one = await search()
    expect((await one.paths('/search?q=mobil'))[0]).toBe('Private/Mobil.md')
    const mine = await one.as(GUEST, '/search?q=mobil&limit=2')
    expect(mine.complete).toBe(true)
    expect(mine.hits).toHaveLength(2)
    expect(mine.hits.map(({ path }) => path)).not.toContain('Private/Mobil.md')
    expect((await one.as(GUEST, '/related?path=Car/Tax.md&limit=2')).hits.map(({ path }) => path).sort()).toEqual([
      'Car/Garage.md',
      'Rumah/Kunci.md',
    ])
  })

  it('is not there', async () => {
    const one = await search()
    for (const path of ['Private/Mobil.md', 'Private/None.md', 'None.md']) {
      expect(await one.as(GUEST, `/related?path=${path}`)).toEqual({ status: 404, error: `"${path}" is not in the vault.` })
    }
    expect((await one.ask('/related?path=Private/Mobil.md')).status).toBe(200)
  })

  it('is told by nothing while the vault is still being read either', async () => {
    const one = await search({ wrap: (store) => Object.assign(store, { list: () => new Promise(() => {}) }) })
    // Nobody knows yet what is there, and that is all that is said, as late for one as for the other.
    for (const path of ['Private/Mobil.md', 'Private/None.md', 'None.md', 'Car/Tax.md']) {
      const began = performance.now()
      expect(await one.as(GUEST, `/related?path=${path}`)).toEqual({ status: 200, complete: false, hits: [] })
      expect(performance.now() - began).toBeGreaterThan(1_800)
    }
  }, 15_000)

  it('is not told by a number', async () => {
    const one = await search()
    await one.ready()
    expect(await one.ask('')).toMatchObject({ indexed: 4, total: 4 })
    const answer = await one.as(GUEST, '')
    expect(answer).toMatchObject({ state: 'ready', mayChange: false })
    expect(answer).not.toHaveProperty('indexed')
    expect(answer).not.toHaveProperty('total')
    // Rules that hide nothing keep nothing back.
    const reader = { ...GUEST, rules: [{ folder: '', access: 'read' }] }
    expect(await one.as(reader, '')).toMatchObject({ indexed: 4, total: 4 })
  })

  it('is not told by an answer that is not complete', async () => {
    const one = await search({ most: 1, notes: { 'a.md': 'oli', 'Private/b.md': 'oli\n\nban' } })
    expect((await one.ask('/search?q=oli')).complete).toBe(false)
    expect((await one.as(GUEST, '/search?q=oli')).complete).toBe(true)
  })
})

describe('turning it on and off', () => {
  const post = (body) => ({ method: 'POST', body })

  it('is for the owner alone', async () => {
    const one = await search()
    const others = [ASSISTANT, GUEST, { ...OWNER, actor: { ...OWNER.actor, via: 'key' } }, { ...OWNER, actor: { ...OWNER.actor, id: 'x' } }]
    for (const who of others) {
      expect((await one.as(who, '')).mayChange).toBe(false)
      expect(await one.as(who, '', post('{"on":false}'))).toEqual({
        status: 403,
        error: 'Only the owner of this server can turn search by meaning on or off.',
      })
    }
    expect((await readdir(one.folder)).sort()).toEqual(FILES)
  })

  it.each(['', '{', 'null', '[]', '{}', '{"on":1}', '{"on":"true"}', '"on"', `{"on":true,"x":"${'x'.repeat(2_000)}"}`, 'x'.repeat(200_000)])(
    'wants to be told which: %.20s',
    async (body) => {
      const one = await search({ model: false })
      expect(await one.ask('', post(body))).toEqual({ status: 400, error: 'Send {"on":true} or {"on":false}.' })
      // The connection was left fit for use.
      expect((await one.ask('')).state).toBe('off')
    },
  )

  it('fetches the model, uses it, and forgets all of it', async () => {
    const served = await modelServer()
    const one = await search({ model: false, manifest: served.manifest })
    let let_go
    served.first = (_request, response, body) => {
      if (served.asked.length > 1) return
      response.writeHead(200, { 'content-length': body.length })
      response.write(body.subarray(0, 300))
      let_go = () => response.end(body.subarray(300))
      return true
    }
    expect(await one.turn(true)).toMatchObject({ status: 202, state: 'downloading', mayChange: true })
    const half = await until(async () => {
      const state = await one.ask('')
      return state.received === 300 && state
    })
    expect(half).toMatchObject({ state: 'downloading', bytes: 3070 })
    expect(await one.ask('/search?q=mobil')).toMatchObject({ status: 409 })
    // Another device presses the same button.
    expect(await one.turn(true)).toMatchObject({ status: 200, state: 'downloading' })
    let_go()
    await one.ready()
    expect(served.asked).toHaveLength(2)
    expect(await one.turn(true)).toMatchObject({ status: 200, state: 'ready' })
    expect(await one.paths('/search?q=mobil')).toHaveLength(4)

    expect(await one.turn(false)).toMatchObject({ status: 200, state: 'off' })
    expect(await readdir(one.dir)).toEqual([])
    expect(await one.ask('/search?q=mobil')).toMatchObject({ status: 409 })
    expect(served.asked).toHaveLength(2)
  })

  it('stops a download when it is turned off', async () => {
    const served = await modelServer()
    const one = await search({ model: false, manifest: served.manifest })
    served.first = (_request, response) => {
      response.write('x')
      return true
    }
    await one.turn(true)
    await until(async () => (await one.ask('')).received === 1)
    expect(await one.turn(false)).toMatchObject({ status: 200, state: 'off' })
    expect(await readdir(one.dir)).toEqual([])
    served.first = () => false
    expect(await one.turn(true)).toMatchObject({ status: 202 })
    await one.ready()
  })

  it('says why it failed, and tries again when it is turned on again', async () => {
    const served = await modelServer()
    const one = await search({ model: false, manifest: served.manifest })
    served.first = (_request, response) => {
      response.writeHead(404).end()
      return true
    }
    await one.turn(true)
    const error = 'huggingface.co answered 404 instead of the model.'
    const failed = await until(async () => {
      const state = await one.ask('')
      return state.state === 'failed' && state
    })
    expect(failed.error).toBe(error)
    expect(await one.ask('/search?q=mobil')).toEqual({ status: 503, error: `Search by meaning is not working: ${error}` })
    served.first = () => false
    expect(await one.turn(true)).toMatchObject({ status: 202 })
    await one.ready()
  })

  it.each([
    ['EROFS', /^The model could not be saved in .* \(EROFS\)\.$/],
    ['EDQUOT', /^There is not enough room on the disk for the model/],
  ])('says what the disk says when the folder cannot be made: %s', async (code, sentence) => {
    const one = await search({ model: false })
    cleanUps.push(() => (disk.refuses = ''))
    disk.refuses = code
    await one.turn(true)
    await until(async () => (await one.ask('')).state === 'failed')
    expect((await one.ask('')).error).toMatch(sentence)
  })

  it('does not tell others which folder could not be written in', async () => {
    const served = await modelServer()
    const one = await search({ model: false, manifest: served.manifest })
    await writeFile(one.dir, '')
    await one.turn(true)
    await until(async () => (await one.ask('')).state === 'failed')
    expect((await one.ask('')).error).toContain(one.dir)
    for (const path of ['', '/search?q=mobil']) expect((await one.as(GUEST, path)).error).not.toContain(one.dir)
  })

  it('uses files that were put there by hand, and notices when they are taken away', async () => {
    const one = await search({ model: false })
    expect((await one.ask('')).state).toBe('off')
    await putModel(one.dir)
    expect(await one.paths('/search?q=mobil')).toHaveLength(4)
    await rm(one.folder, { recursive: true })
    expect(await one.ask('/search?q=mobil')).toMatchObject({ status: 409 })
    expect((await one.ask('')).state).toBe('off')
  })

  it('does not use files that are not the model, until they are', async () => {
    const one = await search({ model: false })
    await putModel(one.dir)
    const path = join(one.folder, 'model.safetensors')
    const right = await readFile(path)
    const wrong = Buffer.from(right)
    wrong[right.length - 1] ^= 1
    for (const body of [wrong, right.subarray(0, 100)]) {
      await writeFile(path, body)
      const error = "The model's files are damaged. Turn search by meaning off and on again."
      expect(await one.ask('')).toMatchObject({ status: 200, state: 'failed', error })
      expect(await one.ask('/search?q=mobil')).toEqual({ status: 503, error: `Search by meaning is not working: ${error}` })
    }
    await writeFile(path, right)
    expect(await one.paths('/search?q=mobil')).toHaveLength(4)
  })

  it('fetches damaged files again', async () => {
    const served = await modelServer()
    const one = await search({ manifest: served.manifest })
    await writeFile(join(one.folder, 'tokenizer.json'), 'x')
    expect((await one.ask('')).state).toBe('failed')
    expect(await one.turn(true)).toMatchObject({ status: 202 })
    await one.ready()
    expect(served.asked.map(({ url }) => url)).toEqual(['/tokenizer.json'])
  })

  it('stops reading the vault when it is turned off, and tells who waits', async () => {
    const reading = {}
    const one = await search({
      wrap: (store) => {
        const { read } = store
        const held = new Promise((done) => (reading.go = done))
        return Object.assign(store, { read: async (path) => (reading.began?.(), await held, read.call(store, path)) })
      },
    })
    const began = new Promise((done) => (reading.began = done))
    const waiting = one.ask('/search?q=mobil')
    await began
    expect(await one.turn(false)).toMatchObject({ state: 'off' })
    reading.go()
    expect(await waiting).toMatchObject({ status: 409 })
  })

  it('cannot be turned on where the server has no place for it', async () => {
    const one = await search({ dir: null })
    expect(await one.ask('')).toMatchObject({ state: 'off', mayChange: false })
    expect((await one.turn(true)).status).toBe(403)
    expect((await one.ask('/search?q=mobil')).status).toBe(409)
  })

  it('changes nothing any more once the server is stopping', async () => {
    let stopping = false
    const one = await search({
      refuseChange: () => {
        if (stopping) throw Object.assign(new Error('The server is stopping.'), { status: 503 })
      },
    })
    stopping = true
    expect(await one.turn(false)).toMatchObject({ status: 503 })
    expect((await readdir(one.folder)).sort()).toEqual(FILES)
    await one.meaning.close()
    expect(await one.ask('/search?q=mobil')).toEqual({
      status: 503,
      error: 'Search by meaning is not working: the server is stopping.',
    })
  })

  it('tells who waits that the server is stopping, and not that this is off', async () => {
    const reading = {}
    const one = await search({
      wrap: (store) => {
        const { read } = store
        const held = new Promise((done) => (reading.go = done))
        return Object.assign(store, { read: async (path) => (reading.began?.(), await held, read.call(store, path)) })
      },
    })
    const began = new Promise((done) => (reading.began = done))
    const waiting = one.ask('/search?q=mobil')
    await began
    await one.meaning.close()
    reading.go()
    expect(await waiting).toEqual({
      status: 503,
      error: 'Search by meaning is not working: the server is stopping.',
    })
  })

  it('begins no download when the server stops while it still looks for the files', async () => {
    const served = await modelServer()
    const one = await search({
      model: false,
      manifest: served.manifest,
      refuseChange: () => process.nextTick(() => one.meaning.close()),
    })
    expect(await one.turn(true)).toEqual({ status: 503, error: 'Search by meaning is not working: the server is stopping.' })
    expect(await readdir(one.dir).catch(() => [])).toEqual([])
    expect(served.asked).toEqual([])
  })

  it('lets go of the lock when the server stops in the middle of a download', async () => {
    const served = await modelServer()
    const one = await search({ model: false, manifest: served.manifest })
    served.first = (_request, response) => {
      response.write('x')
      return true
    }
    await one.turn(true)
    await until(async () => (await one.ask('')).received === 1)
    await one.meaning.close()
    expect(await readdir(one.folder)).toEqual(['model.safetensors.part'])
  })

  it('forgets a vault that is not served any more', async () => {
    const one = await search()
    await one.ready()
    one.meaning.forget(one.context)
    expect((await one.ask('')).state).toBe('building')
    await one.ready()
  })
})
