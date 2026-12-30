// @vitest-environment node
/**
 * Search by meaning, seen from outside.
 *
 * Written from the specification and from neither engine, and run against the
 * server `SPACELINK_SERVER_CMD` names (`npm run test:server-black-box`) or this
 * repository's Node server, always as a program. While a server does not have it
 * yet, its engine is run in a host (`testing/meaningUnderTest.mjs`).
 *
 * What is found is held against `testing/meaningBySpec.mjs`, a third and slow
 * reading of the rules. With `SPACELINK_MEANING_HOST` naming the program around
 * the Rust engine, the two engines are held against each other too.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'

import { AS_A_USER, canBeRefused } from './testing/historyUnderTest.mjs'
import { LONGEST_NOTE, piecesOf, readModel, sent, vaultBySpec } from './testing/meaningBySpec.mjs'
import { HOSTILE, randomLine, randomNote } from './testing/meaningTexts.mjs'
import {
  ACCOUNT, APP, HOSTS, MODEL, MODEL_BYTES, MODEL_ID, NAMES, OWNER, ask, dice, engines, hashOf, modelServer, pcWith, sleep,
} from './testing/meaningUnderTest.mjs'

/** @typedef {import('./testing/meaningUnderTest.mjs').Pc} Pc */
/** @typedef {import('./testing/meaningUnderTest.mjs').Asked} Asked */
/** @typedef {import('./testing/meaningUnderTest.mjs').Who} Who */

const [ENGINE, REFERENCE] = await engines()

const NOT_REACHED = 'The model could not be fetched from huggingface.co. Check the internet connection and try again.'
const NOT_IT = 'What arrived is not the expected model, so it was thrown away. Try again.'
const DAMAGED = "The model's files are damaged. Turn search by meaning off and on again."
const NO_ROOM = `There is not enough room on the disk for the model (${Math.round(MODEL_BYTES / 1e6)} MB).`
const BUSY = 'The model is already being fetched.'
const NO_LONGER = 'The model is no longer being fetched.'
const OFF = { status: 409, body: { error: 'Search by meaning is off on this server.' } }
const NOT_YOURS = { status: 403, body: { error: 'Only the owner of this server can turn search by meaning on or off.' } }
const SAY_WHAT = { status: 400, body: { error: 'Say what to look for, as ?q=...' } }
const LIMIT = { status: 400, body: { error: 'limit must be a whole number from 1 to 200.' } }
const NOT_THERE = (/** @type {string} */ path) => ({ status: 404, body: { error: `"${path}" is not in the vault.` } })
const ANSWERED = (/** @type {number} */ status) => `huggingface.co answered ${status} instead of the model.`

const NOTES = {
  'Kendaraan/Bengkel.md': '# Rem\n\nGanti rem bulan depan, dan oli.\n\n# Oli\n\n- servis tiap bulan\n- oli mogok\n',
  'Rumah/Atap.md': 'Atap bocor.\n\nThe roof leaks every month.\n',
  'Kesehatan.md': '# Gigi\nSakit gigi, ke dokter.\n\n```\nobat: pill\n```\n',
  'Dapur/Resep.md': '---\ntags: [nasi, rice]\n---\n\n## Nasi goreng ##\n\n| makan | food |\n|---|---|\n',
  'Uang.md': '',
  'Liburan.md': '# Pantai\n',
  'ペンギン.md': '使用する日本語 😀',
}

/** @type {Pc[]} */
const made = []
/** @type {(() => unknown)[]} */
const after = []
afterEach(async () => {
  for (const undo of after.splice(0)) await undo()
  for (const pc of made.splice(0)) await pc.close()
})

/** A PC of its own for one test. @param {Parameters<typeof pcWith>[1]} [options] */
async function newPc(options, engine = ENGINE) {
  const pc = await pcWith(engine, options)
  made.push(pc)
  return pc
}

/** What the slow reading finds, as it would be sent. @param {Record<string, string | Buffer>} notes */
function expected(notes) {
  const vault = vaultBySpec(slow, notes)
  return {
    search: (/** @type {string} */ q) => vault.search(q).map(({ path, line, exact }) => ({ path, line, score: sent(exact), hash: hashOf(notes[path]) })),
    related: (/** @type {string} */ path) => vault.related(path).map((hit) => ({ path: hit.path, score: sent(hit.exact) })),
  }
}

/** @type {string} */
let modelFolder
/** @type {ReturnType<typeof readModel>} */
let slow
beforeAll(async () => {
  modelFolder = await mkdtemp(join(tmpdir(), 'spacelink-meaning-model-'))
  for (const name of NAMES) await writeFile(join(modelFolder, name), MODEL[name])
  slow = readModel(modelFolder)
})
afterAll(() => rm(modelFolder, { recursive: true, force: true }))

describe('off, as it is at first', { timeout: 30_000 }, () => {
  it('says so, refuses to search, and asks nobody for anything', async () => {
    const pc = await newPc({ notes: NOTES })
    const server = await pc.open()
    expect(await server.state()).toEqual({ state: 'off', model: MODEL_ID, licence: 'MIT', from: 'huggingface.co', bytes: MODEL_BYTES, mayChange: true })
    expect(await server.search('mobil')).toEqual(OFF)
    expect(await server.related('Uang.md')).toEqual(OFF)
    await sleep(500)
    expect(await server.state()).toMatchObject({ state: 'off' })
    await server.stop()
    expect(pc.web.requests).toEqual([])
    expect(existsSync(pc.folder)).toBe(false)
  })

  it('is still off with only a part of a download, or one file of the two', async () => {
    const pc = await newPc()
    await pc.putModel({ 'model.safetensors.part': MODEL['model.safetensors'], 'tokenizer.json': MODEL['tokenizer.json'] })
    const server = await pc.open()
    expect(await server.state()).toMatchObject({ state: 'off' })
    expect(await server.search('mobil')).toEqual(OFF)
    expect(pc.web.requests).toEqual([])
  })

  it('has no other methods and no other addresses', async () => {
    const pc = await newPc({ model: true })
    const server = await pc.open()
    for (const [method, path] of [
      ['PUT', '/api/meaning'], ['DELETE', '/api/meaning'], ['POST', '/api/meaning/search'], ['PUT', '/api/meaning/related'],
      ['GET', '/api/meaning/'], ['GET', '/api/meaning/other'], ['GET', '/api/meaningful'], ['GET', '/api/meaning/search/'],
    ]) {
      expect(await server.answer(path, { method }), `${method} ${path}`).toEqual({ status: 404, body: { error: `No such endpoint: ${method} ${path}` } })
    }
  })
})

describe('turned on', { timeout: 60_000 }, () => {
  it('fetches the model once, says nothing of the notes, and finds them', async () => {
    const pc = await newPc({ notes: NOTES })
    const halted = halfway(pc)
    const server = await pc.open()
    const answer = await server.turn(true)
    expect(answer).toMatchObject({ status: 202, body: { state: 'downloading', mayChange: true, bytes: MODEL_BYTES } })
    expect(typeof answer.body.received).toBe('number')

    await halted.reached
    const half = await server.becomes(['downloading'])
    expect(half.received).toBeLessThanOrEqual(MODEL_BYTES / 2)
    expect(half).not.toHaveProperty('total')
    // Another device, and the same person again.
    expect(await server.turn(true)).toMatchObject({ status: 200, body: { state: 'downloading' } })
    expect(await server.search('mobil')).toEqual(OFF)
    halted.goOn()

    const state = await server.becomes(['ready'])
    expect(state).toEqual({
      state: 'ready', model: MODEL_ID, licence: 'MIT', from: 'huggingface.co', bytes: MODEL_BYTES, mayChange: true,
      indexed: Object.keys(NOTES).length, total: Object.keys(NOTES).length,
    })
    expect(await server.turn(true)).toMatchObject({ status: 200, body: { state: 'ready' } })
    expect(await server.hits('mobil rusak')).toEqual(expected(NOTES).search('mobil rusak'))

    expect(pc.web.requests.map(({ method, url }) => `${method} ${url}`)).toEqual(NAMES.map((name) => `GET /files/${name}`))
    for (const { headers, body } of pc.web.requests) {
      expect(body).toBe('')
      expect(headers['user-agent']).toBe('SpaceLink')
      for (const name of ['authorization', 'cookie', 'referer', 'origin', 'x-test-caller']) expect(headers).not.toHaveProperty(name)
      expect(JSON.stringify(headers)).not.toMatch(/Notes|Bengkel|mobil|owner|mmmm/)
    }
    for (const name of NAMES) expect(await pc.file(name)).toEqual(MODEL[name])
    if (process.platform !== 'win32') expect((await stat(pc.folder)).mode & 0o777).toBe(0o700)
  })

  it('never goes online again, also after a new start', async () => {
    const pc = await newPc({ notes: NOTES })
    const first = await pc.open()
    await first.turn(true)
    await first.becomes(['ready'])
    const found = await first.hits('sakit')
    await first.stop()
    const asked = pc.web.requests.length
    const second = await pc.open()
    expect(await second.hits('sakit')).toEqual(found)
    expect(await second.becomes(['ready'])).toMatchObject({ indexed: 7, total: 7 })
    expect(await second.turn(true)).toMatchObject({ status: 200, body: { state: 'ready' } })
    expect(pc.web.requests.length).toBe(asked)
  })

  it('and off again leaves nothing, on this server and for the next', async () => {
    const pc = await newPc({ notes: NOTES, model: true })
    const server = await pc.open()
    await server.hits('mobil')
    expect(await server.turn(false)).toMatchObject({ status: 200, body: { state: 'off' } })
    expect(existsSync(pc.folder)).toBe(false)
    expect(await server.search('mobil')).toEqual(OFF)
    expect(await server.turn(false)).toMatchObject({ status: 200, body: { state: 'off' } })
    expect(pc.web.requests).toEqual([])
    expect(await server.turn(true)).toMatchObject({ status: 202 })
    await server.becomes(['ready'])
    expect((await server.hits('mobil')).length).toBe(7)
  })

  it('stops a download when it is turned off in the middle', async () => {
    const pc = await newPc()
    const halted = halfway(pc)
    const server = await pc.open()
    await server.turn(true)
    await halted.reached
    expect(await server.turn(false)).toMatchObject({ status: 200, body: { state: 'off' } })
    await halted.hungUp
    halted.goOn()
    await sleep(300)
    expect(await server.state()).toMatchObject({ state: 'off' })
    expect(existsSync(pc.folder)).toBe(false)
    expect(pc.web.requests.length).toBe(1)
  })

  it('stops with the server, in the middle of a download too', async () => {
    const pc = await newPc()
    const halted = halfway(pc)
    const server = await pc.open()
    await server.turn(true)
    await halted.reached
    const began = Date.now()
    await server.stop()
    expect(Date.now() - began).toBeLessThan(4_000)
    // Left behind, it kept the next one waiting for a minute, in a new container for instance.
    expect(await pc.file('lock')).toBe(null)
  })

  it.each(['', '{', 'null', '[]', '{}', '{"on":"true"}', '{"on":1}', '{"on":null}', `{"on":true,"x":"${'x'.repeat(2_000)}"}`])('does nothing when it is sent %.30s', async (body) => {
    const pc = await newPc()
    const server = await pc.open()
    expect(await server.answer('/api/meaning', { method: 'POST', body })).toEqual({ status: 400, body: { error: 'Send {"on":true} or {"on":false}.' } })
    expect(await server.state()).toMatchObject({ state: 'off' })
    expect(pc.web.requests).toEqual([])
  })

  it.each([
    ['half a character', '{"on":true,"x":"\\ud800"}'],
    ['bytes that are no text', Buffer.concat([Buffer.from('{"on":true,"x":"'), Buffer.from([0xff]), Buffer.from('"}')])],
  ])('does what it is told also when there is more: %s', async (_, body) => {
    const pc = await newPc({ model: true })
    const server = await pc.open()
    expect((await server.answer('/api/meaning', { method: 'POST', body })).status).toBe(200)
  })
})

describe('a download that goes wrong', { timeout: 90_000 }, () => {
  it.each([['continues where it was', true], ['begins anew when it cannot be continued', false]])('after the server was killed in the middle: %s', async (_, ranges) => {
    const pc = await newPc({ notes: NOTES })
    const halted = halfway(pc)
    const killed = await pc.open()
    await killed.turn(true)
    await halted.reached
    await expect.poll(async () => (await pc.file('model.safetensors.part'))?.length ?? 0).toBeGreaterThan(1000)
    await killed.kill()
    const part = (await pc.file('model.safetensors.part'))?.length

    pc.web.requests.length = 0
    pc.web.instead = ranges
      ? null
      : ({ name, response }) => {
          const file = MODEL[/** @type {keyof typeof MODEL} */ (name)]
          response.writeHead(200, { 'content-length': file.length }).end(file)
        }
    const server = await pc.open()
    expect(await server.state()).toMatchObject({ state: 'off' })
    expect(await server.turn(true)).toMatchObject({ status: 202 })
    await server.becomes(['ready'], 80_000)
    expect(pc.web.requests[0].headers.range).toBe(`bytes=${part}-`)
    for (const name of NAMES) expect(await pc.file(name)).toEqual(MODEL[name])
    expect((await server.hits('mobil')).length).toBe(7)
  })

  it('goes on by itself when the line is cut, as long as something comes', async () => {
    const pc = await newPc()
    const third = Math.ceil(MODEL['model.safetensors'].length / 3)
    pc.web.instead = ({ name, from, response, serve }) => {
      if (name !== 'model.safetensors' || from >= third * 2) return serve()
      cutOff(response, MODEL[name].subarray(from), third, from)
    }
    const server = await pc.open()
    await server.turn(true)
    await server.becomes(['ready'])
    expect(pc.web.requests.map(({ headers }) => headers.range)).toEqual([undefined, `bytes=${third}-`, `bytes=${third * 2}-`, undefined])
  })

  // Each of them takes 15 s, so they are done beside each other.
  it('gives up after five times, says so, and can be tried again', async () => {
    const [pc, lonely, astray] = [await newPc(), await newPc(), await newPc()]
    const nobody = await modelServer()
    await nobody.close()
    await lonely.sayWhere(nobody.base)
    // Continues at another place than was asked.
    await astray.putModel({ 'model.safetensors.part': MODEL['model.safetensors'].subarray(0, 1000) })
    astray.web.instead = ({ response }) => {
      const part = MODEL['model.safetensors'].subarray(0, -1000)
      response.writeHead(206, { 'content-length': part.length, 'content-range': `bytes 0-${part.length - 1}/${MODEL['model.safetensors'].length}` }).end(part)
    }
    const others = Promise.all([lonely.command('--get-meaning'), astray.command('--get-meaning')])

    pc.web.instead = ({ response }) => cutOff(response, MODEL['model.safetensors'], 0)
    const server = await pc.open()
    const began = Date.now()
    await server.turn(true)
    const failed = await server.becomes(['failed'], 60_000)
    // 1, 2, 4 and 8 seconds between them.
    expect(Date.now() - began).toBeGreaterThan(14_000)
    expect(failed.error).toBe(NOT_REACHED)
    expect(pc.web.requests.length).toBe(5)
    expect(await server.search('mobil')).toEqual({ status: 503, body: { error: `Search by meaning is not working: ${NOT_REACHED}` } })
    pc.web.instead = null
    expect(await server.turn(true)).toMatchObject({ status: 202 })
    await server.becomes(['ready'])

    const [alone, wrong] = await others
    expect(alone).toEqual({ code: 1, out: '', err: expect.stringContaining(NOT_REACHED) })
    expect(wrong).toMatchObject({ code: 1, out: '' })
    expect(await astray.file('model.safetensors')).toBe(null)
  })

  it('is thrown away when one byte is wrong', async () => {
    const pc = await newPc()
    const wrong = Buffer.from(MODEL['model.safetensors'])
    wrong[wrong.length >> 1] ^= 1
    pc.web.instead = ({ name, response, serve }) => (name === 'model.safetensors' ? response.writeHead(200, { 'content-length': wrong.length }).end(wrong) : serve())
    const server = await pc.open()
    await server.turn(true)
    expect((await server.becomes(['failed'])).error).toBe(NOT_IT)
    expect(await pc.file('model.safetensors')).toBe(null)
    expect(await pc.file('model.safetensors.part')).toBe(null)
    expect(await server.search('mobil')).toEqual({ status: 503, body: { error: `Search by meaning is not working: ${NOT_IT}` } })
    pc.web.instead = null
    expect(await server.turn(true)).toMatchObject({ status: 202 })
    await server.becomes(['ready'])
  })

  it.each(['says how long it is', 'does not say'])('is stopped when it does not end (it %s)', async (says) => {
    const pc = await newPc()
    let poured = 0
    pc.web.instead = ({ response, serve, name }) => {
      if (name !== 'model.safetensors') return serve()
      response.writeHead(200, says === 'does not say' ? {} : { 'content-length': 10 ** 12 })
      const more = () => {
        while (!response.destroyed && response.write(Buffer.alloc(65_536))) poured += 65_536
        poured += 65_536
        if (!response.destroyed) response.once('drain', more)
      }
      more()
    }
    const server = await pc.open()
    await server.turn(true)
    expect((await server.becomes(['failed'])).error).toBe(NOT_IT)
    expect(await pc.file('model.safetensors.part')).toBe(null)
    const until = poured
    await sleep(300)
    expect(poured).toBe(until)
    // What stands in the sockets is not on the disk, and is not much either.
    expect(poured).toBeLessThan(MODEL_BYTES + 32 * 1024 * 1024)
  })

  it('is stopped when it swells after it was packed', async () => {
    const pc = await newPc()
    const packed = gzipSync(Buffer.alloc(200 * 1024 * 1024), { level: 9 })
    pc.web.instead = ({ response }) => response.writeHead(200, { 'content-encoding': 'gzip', 'content-length': packed.length }).end(packed)
    const server = await pc.open()
    await server.turn(true)
    const failed = await server.becomes(['failed'], 60_000)
    expect([NOT_IT, NOT_REACHED]).toContain(failed.error)
    expect(await pc.file('model.safetensors')).toBe(null)
    expect((await pc.file('model.safetensors.part'))?.length ?? 0).toBeLessThanOrEqual(MODEL['model.safetensors'].length)
  })

  it.each([404, 403, 401, 429, 500, 204, 304])('says who answered %i', async (status) => {
    const pc = await newPc()
    pc.web.instead = ({ response }) => response.writeHead(status).end()
    const server = await pc.open()
    await server.turn(true)
    expect((await server.becomes(['failed'])).error).toBe(ANSWERED(status))
    expect(pc.web.requests.length).toBe(1)
  })

  it('follows five redirects, and not a sixth', async () => {
    const pc = await newPc()
    let most = 5
    pc.web.instead = ({ name, request, response, serve }) => {
      const hop = Number(/hop=(\d+)/.exec(request.url ?? '')?.[1] ?? 0)
      if (hop === most) return serve()
      // One of its own server, and one that is written out.
      const location = `/elsewhere/${name}?hop=${hop + 1}`
      response.writeHead([301, 302, 303, 307, 308][hop % 5], { location: hop % 2 ? `${pc.web.base}${location}` : location, 'set-cookie': 'who=you' }).end()
    }
    expect(await pc.command('--get-meaning')).toMatchObject({ code: 0 })
    expect(pc.web.requests.length).toBe(12)
    expect(pc.web.requests.filter(({ headers }) => headers.cookie || headers.authorization)).toEqual([])

    expect(await pc.command('--remove-meaning')).toMatchObject({ code: 0 })
    pc.web.requests.length = 0
    most = 6
    expect(await pc.command('--get-meaning')).toMatchObject({ code: 1 })
    expect(pc.web.requests.length).toBeLessThanOrEqual(6 * 5)
    expect(pc.web.requests.some(({ url }) => url.includes('hop=6'))).toBe(false)
    expect(await pc.file('model.safetensors')).toBe(null)
  })

  it.runIf(process.platform === 'linux')('goes nowhere else, whatever it is told', async () => {
    const pc = await newPc()
    const elsewhere = await modelServer('127.0.0.2')
    after.push(elsewhere.close)
    const secret = join(pc.home, 'secret')
    await writeFile(secret, MODEL['model.safetensors'])
    const port = elsewhere.base.split(':').pop()
    const server = await pc.open()
    for (const location of [`${elsewhere.base}/files/model.safetensors`, `//127.0.0.2:${port}/x`, `http://127.0.0.1@127.0.0.2:${port}/x`, `http://127.0.0.1.@127.0.0.2:${port}/x`, `file://${secret}`, 'ftp://127.0.0.1/x', 'data:,x', 'http://', '', '\u00e9']) {
      pc.web.instead = ({ response }) => response.writeHead(302, { location }).end()
      expect(await server.turn(true), location).toMatchObject({ status: 202 })
      await server.becomes(['failed'], 40_000)
      expect(elsewhere.requests, location).toEqual([])
      expect(await pc.file('model.safetensors'), location).toBe(null)
    }
  }, 300_000)

  it('begins anew when what is there already is too long, and uses what is whole', async () => {
    const pc = await newPc()
    await pc.putModel({ 'model.safetensors.part': Buffer.concat([MODEL['model.safetensors'], Buffer.alloc(1000)]), 'tokenizer.json.part': MODEL['tokenizer.json'] })
    let done = await pc.command('--get-meaning')
    // It may first have to find out that it is not the right one.
    if (done.code !== 0) done = await pc.command('--get-meaning')
    expect(done).toMatchObject({ code: 0 })
    for (const name of NAMES) expect(await pc.file(name)).toEqual(MODEL[name])
  })

  it('throws away what is there already when it does not fit the rest', async () => {
    const pc = await newPc()
    await pc.putModel({ 'model.safetensors.part': Buffer.alloc(1000, 'x') })
    expect(await pc.command('--get-meaning')).toEqual({ code: 1, out: '', err: expect.stringContaining(NOT_IT) })
    expect(await pc.file('model.safetensors.part')).toBe(null)
    expect(await pc.command('--get-meaning')).toMatchObject({ code: 0 })
  })

  // A disk of its own of 256 KB, which only Linux gives without asking.
  const smallDisk = ['unshare', '-rm', 'sh', '-c', 'mkdir -p "$0" && mount -t tmpfs -o size=256k tmpfs "$0" && exec "$@"']
  const canHaveSmallDisk = process.platform === 'linux' && spawnSync(smallDisk[0], [...smallDisk.slice(1), join(tmpdir(), 'spacelink-small-disk'), 'true']).status === 0
  it.runIf(canHaveSmallDisk)('says so when the disk is full, and lives on', async () => {
    const pc = await newPc({ notes: NOTES })
    await mkdir(pc.dir, { recursive: true })
    const server = await pc.open({ wrap: [...smallDisk, pc.dir] })
    await server.turn(true)
    expect((await server.becomes(['failed'])).error).toBe(NO_ROOM)
    expect((await server.call('/api/health')).status).toBe(200)
    expect(await server.turn(false)).toMatchObject({ status: 200, body: { state: 'off' } })
  })

  it.runIf(canBeRefused)('names the folder it may not write in to the owner, and to nobody else', async () => {
    const pc = await newPc()
    await mkdir(pc.folder, { recursive: true })
    await chmod(pc.folder, 0o500)
    const server = await pc.open({ wrap: AS_A_USER })
    await server.turn(true)
    expect((await server.becomes(['failed'])).error).toBe(`The model could not be saved in ${pc.folder} (EACCES).`)
    const app = await server.as(APP).answer('/api/meaning')
    expect(app).toMatchObject({ status: 200, body: { state: 'failed', error: 'The model could not be saved (EACCES).', mayChange: false } })
    expect(JSON.stringify(await server.as(APP).search('mobil'))).not.toContain(pc.home)
  })
})

describe('the commands, and two programs at once', { timeout: 120_000 }, () => {
  it('fetch the model and delete it, and a running server notices', async () => {
    const pc = await newPc({ notes: NOTES })
    const server = await pc.open()
    expect(await server.state()).toMatchObject({ state: 'off' })
    expect(await pc.command('--get-meaning')).toEqual({ code: 0, out: expect.stringContaining(`Search by meaning is ready. The model is in ${pc.folder}.`), err: '' })
    await server.becomes(['ready'])
    expect((await server.hits('mobil')).length).toBe(7)
    const asked = pc.web.requests.length
    expect(await pc.command('--get-meaning')).toMatchObject({ code: 0 })
    expect(pc.web.requests.length).toBe(asked)
    expect(await pc.command('--remove-meaning')).toEqual({ code: 0, out: expect.stringContaining('Search by meaning is off. The model was deleted.'), err: '' })
    expect(existsSync(pc.folder)).toBe(false)
    expect(await server.state()).toMatchObject({ state: 'off' })
    expect(await server.search('mobil')).toEqual(OFF)
    expect(await pc.command('--remove-meaning')).toMatchObject({ code: 0 })
  })

  it('delete it also when something else has the name it is moved to', async () => {
    const pc = await newPc({ model: true })
    await writeFile(`${pc.folder}.deleted`, '')
    expect(await pc.command('--remove-meaning')).toMatchObject({ code: 0 })
    expect(await readdir(pc.dir)).toEqual([])
  })

  it.runIf(ENGINE.joined)('say one sentence each, and touch nothing but the model', async () => {
    const pc = await newPc()
    expect(await pc.command('--get-meaning')).toEqual({ code: 0, out: `\n  Search by meaning is ready. The model is in ${pc.folder}.\n\n`, err: '' })
    expect(await pc.command('--remove-meaning')).toEqual({ code: 0, out: '\n  Search by meaning is off. The model was deleted.\n\n', err: '' })
    pc.web.instead = ({ response }) => response.writeHead(404).end()
    expect(await pc.command('--get-meaning')).toEqual({ code: 1, out: '', err: `\n  ${ANSWERED(404)}\n\n` })
    // No token was made, nor anything else that belongs to a server.
    expect(await readdir(join(pc.home, '.spacelink'))).toEqual(['meaning'])
    expect((await pc.command('--help')).out).toContain(`
Search by meaning — find notes by what they say, also across languages
  --get-meaning           Fetch the language model (76 MB, once, from
                          huggingface.co) and stop. No note is ever sent.
  --remove-meaning        Delete it again.

AI models — answers from the notes, with a model you connect under Settings
  --models                List the connected models. Keys are never shown.
  --remove-models         Disconnect all of them and delete their keys.

See docs/SERVER.md`)
  })

  it('do not both fetch it', async () => {
    const pc = await newPc()
    const halted = halfway(pc)
    const server = await pc.open()
    await server.turn(true)
    await halted.reached
    const second = await pc.command('--get-meaning')
    expect(second).toEqual({ code: 1, out: '', err: expect.stringContaining(BUSY) })
    expect(pc.web.requests.length).toBe(1)
    halted.goOn()
    await server.becomes(['ready'])
    for (const name of NAMES) expect(await pc.file(name)).toEqual(MODEL[name])
    expect(await pc.file('lock')).toBe(null)
  })

  it('leave one whole model, however many begin in the same moment', async () => {
    const pc = await newPc()
    pc.web.instead = ({ serve }) => setTimeout(serve, 700)
    const all = await Promise.all(Array.from({ length: 4 }, () => pc.command('--get-meaning')))
    expect(all.filter(({ code }) => code === 0).length).toBeGreaterThanOrEqual(1)
    for (const { code, err } of all) if (code !== 0) expect(err).toContain(BUSY)
    for (const name of NAMES) {
      expect(await pc.file(name)).toEqual(MODEL[name])
      expect(await pc.file(`${name}.part`)).toBe(null)
      expect(pc.web.requests.filter(({ url }) => url.endsWith(name)).length).toBe(1)
    }
  })

  it('stop fetching a model that is removed meanwhile, long before the end', async () => {
    const pc = await newPc()
    let reached = () => {}
    const begun = new Promise((done) => (reached = () => done(undefined)))
    // Two bytes a second: that would take days.
    pc.web.instead = ({ response, name }) => {
      response.writeHead(200, { 'content-length': MODEL[name].length })
      let at = 0
      const more = setInterval(() => response.write(MODEL[name].subarray(at, ++at)), 500)
      response.on('close', () => clearInterval(more))
      reached()
    }
    const began = Date.now()
    const getting = pc.command('--get-meaning')
    await begun
    expect(await pc.command('--remove-meaning')).toMatchObject({ code: 0 })
    expect(await getting).toEqual({ code: 1, out: '', err: expect.stringContaining(NO_LONGER) })
    expect(Date.now() - began).toBeLessThan(20_000)
    expect(await pc.file('lock')).toBe(null)
  })

  // A limit of nothing for a file is a full disk anybody can have.
  it.skipIf(process.platform === 'win32')('leave no lock behind that could not be written', async () => {
    const cramped = ['sh', '-c', 'trap "" XFSZ; ulimit -f 0; exec "$@"', 'sh', ...ENGINE.command]
    const without = await newPc({}, { ...ENGINE, command: cramped })
    expect(await without.command('--get-meaning')).toMatchObject({ code: 1, err: expect.stringContaining('The model could not be saved') })
    expect(await without.file('lock')).toBe(null)
  })

  it('takes over from one that has gone, and not from one on another PC that is at work', async () => {
    const pc = await newPc()
    const lock = (/** @type {number} */ pid, /** @type {string} */ host) => pc.putModel({ lock: Buffer.from(JSON.stringify({ pid, host, id: 'somebody' })) })
    const gone = spawnSync('true').pid
    await lock(4242, 'another-pc')
    expect(await pc.command('--get-meaning')).toMatchObject({ code: 1, err: expect.stringContaining(BUSY) })
    expect(pc.web.requests).toEqual([])
    const longAgo = new Date(Date.now() - 120_000)
    await utimes(join(pc.folder, 'lock'), longAgo, longAgo)
    expect(await pc.command('--get-meaning')).toMatchObject({ code: 0 })
    await pc.command('--remove-meaning')
    if (process.platform !== 'win32') {
      await lock(gone, hostname())
      expect(await pc.command('--get-meaning')).toMatchObject({ code: 0 })
      await pc.command('--remove-meaning')
    }
    // Half a line, or something else altogether, is of nobody.
    await pc.putModel({ lock: Buffer.from('{"pid":') })
    await utimes(join(pc.folder, 'lock'), longAgo, longAgo)
    expect(await pc.command('--get-meaning')).toMatchObject({ code: 0 })
  })
})

describe('files put there by hand', { timeout: 30_000 }, () => {
  it('are used, while the server runs too', async () => {
    const pc = await newPc({ notes: NOTES })
    const server = await pc.open()
    expect(await server.state()).toMatchObject({ state: 'off' })
    await pc.putModel()
    expect(['building', 'ready']).toContain((await server.state()).state)
    expect((await server.hits('mobil')).length).toBe(7)
    expect(pc.web.requests).toEqual([])
  })

  it.each([
    ['a wrong byte', (/** @type {Buffer} */ file) => (file[file.length - 1] ^= 1, file)],
    ['the end missing', (/** @type {Buffer} */ file) => file.subarray(0, -1)],
    ['too much', (/** @type {Buffer} */ file) => Buffer.concat([file, Buffer.from('x')])],
    ['nothing in it', () => Buffer.alloc(0)],
  ])('are not used with %s, until it is turned on again', async (_, damage) => {
    const pc = await newPc({ notes: NOTES, model: true })
    for (const name of NAMES) {
      await pc.putModel({ [name]: damage(Buffer.from(MODEL[name])) })
      const server = await pc.open()
      expect((await server.becomes(['failed'])).error).toBe(DAMAGED)
      expect(await server.search('mobil')).toEqual({ status: 503, body: { error: `Search by meaning is not working: ${DAMAGED}` } })
      expect(pc.web.requests).toEqual([])
      expect(await server.turn(true)).toMatchObject({ status: 202 })
      await server.becomes(['ready'])
      // Only the one that was damaged.
      expect(pc.web.requests.map(({ url }) => url)).toEqual([`/files/${name}`])
      pc.web.requests.length = 0
      await server.stop()
    }
  })
})

describe('what is found', { timeout: 60_000 }, () => {
  it('is the same as the specification read slowly: places, scores and order', async () => {
    const pc = await newPc({ notes: NOTES, model: true })
    const server = await pc.open()
    const right = expected(NOTES)
    for (const q of ['mobil rusak', 'car brakes', 'sakit gigi', 'the roof', 'rice', 'beach holiday', 'money', '日本語', 'ペン ペンギン', 'MOBIL!!', 'e\u0301', 'resep: nasi-goreng']) {
      expect(await server.hits(q), q).toEqual(right.search(q))
    }
    for (const path of Object.keys(NOTES)) expect(await server.near(path), path).toEqual(right.related(path))
  })

  it('is by meaning and not by words', async () => {
    const pc = await newPc({ notes: NOTES, model: true })
    const server = await pc.open()
    expect((await server.hits('workshop, broken brakes'))[0]).toMatchObject({ path: 'Kendaraan/Bengkel.md', line: 3 })
    expect((await server.hits('money'))[0]).toMatchObject({ path: 'Uang.md', line: 1 })
    expect((await server.hits('beach'))[0]).toMatchObject({ path: 'Liburan.md', line: 1 })
  })

  it('is the same for notes nobody would write', async () => {
    const next = dice(6)
    const notes = Object.fromEntries(Array.from({ length: 300 }, (_, at) => [`Map ${at % 7}/${at} ${randomLine(next, 3).replace(/[^\p{L}\p{N} ]/gu, '').slice(0, 40)}.md`, randomNote(next)]))
    const pc = await newPc({ notes, model: true })
    const server = await pc.open()
    const right = expected(notes)
    for (let turn = 0; turn < 40; turn += 1) {
      const q = randomLine(next, 8).slice(0, 300)
      if (!q.trim()) continue
      const wanted = right.search(q)
      // What a browser cannot put in an address is not asked.
      expect(await server.hits(q), JSON.stringify(q)).toEqual(wanted.slice(0, 200))
    }
    for (const path of Object.keys(notes).slice(0, 20)) expect(await server.near(path), path).toEqual(right.related(path).slice(0, 200))
  })

  it('puts equal ones in the order of their UTF-16, and names the first of equal places', async () => {
    const names = ['q\u{1F600}', 'q\uFF5E', 'q', 'Q', 'qq', 'qé', 'qz', 'q\u{10FFFF}'.normalize()]
    const notes = Object.fromEntries(names.map((name) => [`${name}.md`, '\nmobil\n\nmobil\n']))
    const pc = await newPc({ notes, model: true })
    const server = await pc.open()
    const hits = await server.hits('mobil')
    expect(new Set(hits.map(({ score }) => score)).size).toBe(1)
    expect(new Set(hits.map(({ line }) => line))).toEqual(new Set([2]))
    expect(hits.map(({ path }) => path)).toEqual(Object.keys(notes).sort())
  })

  it('looks at the first 1,000 characters of a question, at as many notes as are asked for, and at 20 unasked', async () => {
    const notes = Object.fromEntries(Array.from({ length: 30 }, (_, at) => [`Catatan ${at}.md`, `mobil ${'oli '.repeat(at)}`]))
    const pc = await newPc({ notes, model: true })
    const server = await pc.open()
    const all = await server.hits('mobil')
    expect(all).toEqual(expected(notes).search('mobil'))
    expect(all.length).toBe(30)
    expect((await server.answer('/api/meaning/search?q=mobil')).body.hits).toEqual(all.slice(0, 20))
    expect((await server.search('mobil', 1)).body.hits).toEqual(all.slice(0, 1))
    expect((await server.answer(`/api/meaning/related?path=${encodeURIComponent('Catatan 1.md')}`)).body.hits.length).toBe(20)
    // Characters, not halves of a pair.
    expect((await server.hits(`${'q'.repeat(994)} mobil`)).length).toBe(30)
    expect(await server.hits(`${'q'.repeat(999)} mobil`)).toEqual([])
    expect((await server.hits(`${'😀'.repeat(900)} mobil`)).length).toBe(30)
    expect(await server.hits('qqq zqz')).toEqual([])
  })

  it('leaves out hidden folders and files that are no notes', async () => {
    const pc = await newPc({ notes: { 'Mobil.md': 'mobil', '.obsidian/Mobil.md': 'mobil', '.git/x.md': 'mobil', 'Mobil.txt': 'mobil', 'photo.png': 'mobil' }, model: true })
    const server = await pc.open()
    expect((await server.hits('mobil')).map(({ path }) => path)).toEqual(['Mobil.md'])
    expect(await server.becomes(['ready'])).toMatchObject({ indexed: 1, total: 1 })
  })

  it('follows the notes within 3 s', async () => {
    const pc = await newPc({ notes: { 'Satu.md': 'mobil', 'Dua.md': 'nasi' }, model: true })
    const server = await pc.open()
    const paths = async () => Object.fromEntries((await server.hits('mobil')).map(({ path, line, hash }) => [path, `${line} ${hash}`]))
    const inTime = async (/** @type {Record<string, string>} */ wanted) => {
      const lines = Object.fromEntries(Object.entries(wanted).map(([path, text]) => [path, `${text.split('\n').findIndex(Boolean) + 1} ${hashOf(text)}`]))
      await expect.poll(paths, { timeout: 3_000, interval: 100 }).toEqual(lines)
    }
    await inTime({ 'Satu.md': 'mobil', 'Dua.md': 'nasi' })
    const save = async (/** @type {string} */ path, /** @type {string} */ text) => {
      if (!ENGINE.joined) return pc.write(path, text)
      expect((await server.call(`/api/file?path=${encodeURIComponent(path)}`, { method: 'PUT', body: text })).status).toBe(200)
    }
    await save('Tiga.md', '\n\nrem')
    await inTime({ 'Satu.md': 'mobil', 'Dua.md': 'nasi', 'Tiga.md': '\n\nrem' })
    await save('Satu.md', '\noli rusak')
    await inTime({ 'Satu.md': '\noli rusak', 'Dua.md': 'nasi', 'Tiga.md': '\n\nrem' })
    // By another program.
    await pc.rename('Dua.md', 'Dapur.md')
    await pc.remove('Tiga.md')
    await pc.write('Empat.md', 'gigi')
    await inTime({ 'Satu.md': '\noli rusak', 'Dapur.md': 'nasi', 'Empat.md': 'gigi' })
    expect(await server.near('Dapur.md')).toEqual(expected({ 'Satu.md': '\noli rusak', 'Dapur.md': 'nasi', 'Empat.md': 'gigi' }).related('Dapur.md'))
    expect(await server.related('Dua.md')).toEqual(NOT_THERE('Dua.md'))
  })
})

describe('what is asked wrongly', { timeout: 30_000 }, () => {
  it('is told so in the words of the specification', async () => {
    const pc = await newPc({ notes: { ...NOTES, 'photo.png': 'x' }, model: true })
    const server = await pc.open()
    await server.hits('mobil')
    const get = (/** @type {string} */ path) => server.answer(`/api/meaning/${path}`)
    for (const path of ['search', 'search?q=', 'search?q=%20%20', 'search?limit=5']) expect(await get(path), path).toEqual(SAY_WHAT)
    for (const limit of ['0', '201', '-1', '1.5', '1e2', 'x', '', '+5', '%205', '0x10', '99999999999999999999', 'NaN', '05']) {
      expect(await get(`search?q=mobil&limit=${limit}`), limit).toEqual(LIMIT)
      expect(await get(`related?path=Uang.md&limit=${limit}`), limit).toEqual(LIMIT)
    }
    for (const limit of [1, 200]) expect((await get(`search?q=mobil&limit=${limit}`)).status).toBe(200)
    expect(await get('related?path=photo.png')).toEqual({ status: 400, body: { error: '"photo.png" is not a note.' } })
    expect(await get('related?path=Nowhere.md')).toEqual(NOT_THERE('Nowhere.md'))
    expect(await get('related?path=Private%2Fx.md')).toEqual(NOT_THERE('Private/x.md'))
  })

  it('never reads outside the vault', async () => {
    const pc = await newPc({ notes: NOTES, model: true })
    await writeFile(join(pc.home, 'Secret.md'), 'mobil')
    const server = await pc.open()
    await server.hits('mobil')
    for (const path of ['../Secret.md', '..\\Secret.md', '/etc/passwd', join(pc.home, 'Secret.md'), 'Rumah/../../Secret.md', '%2e%2e/Secret.md', 'Uang.md\0', '.obsidian/x.md', '.spacelink/history/x.md', '', '.', `${'a/'.repeat(1000)}x.md`]) {
      const { status, body } = await server.related(path)
      expect([400, 403, 404], JSON.stringify(path)).toContain(status)
      expect(Object.keys(body)).toEqual(['error'])
    }
  })
})

describe('rights', { timeout: 60_000 }, () => {
  /** @type {Who} */
  const guest = { kind: 'person', id: 'rina', via: 'key', access: { '': 'read', Zebra: 'none' } }
  /** @type {Who} */
  const helper = { kind: 'ai', id: 'worker', via: 'key', access: { '': 'propose', Zebra: 'none' } }
  /** @type {Who} */
  const reader = { kind: 'person', id: 'budi', via: 'key', access: { '': 'read' } }
  /** @type {Who} An AI with a list that does not speak of the rest may not see it. */
  const narrow = { kind: 'ai', id: 'narrow', via: 'key', access: { Rumah: 'read' } }
  const keys = [guest, helper, reader, narrow]

  it('to turn it on or off are of the owner alone, and not of an AI with the same token', async () => {
    const pc = await newPc({ notes: NOTES, keys })
    await pc.addAccount(ACCOUNT)
    const server = await pc.open()
    for (const who of [APP, ACCOUNT, ...keys]) {
      const other = server.as(who)
      expect(await other.state(), who.id).toMatchObject({ state: 'off', mayChange: false })
      expect(await other.turn(true), who.id).toEqual(NOT_YOURS)
      expect(await other.answer('/api/meaning', { method: 'POST', body: 'x' }), who.id).toEqual(NOT_YOURS)
    }
    expect(pc.web.requests).toEqual([])
    await pc.putModel()
    await server.hits('mobil')
    for (const who of [APP, ACCOUNT, ...keys]) expect(await server.as(who).turn(false), who.id).toEqual(NOT_YOURS)
    expect(await server.state()).toMatchObject({ state: 'ready' })
    // To search is another thing.
    for (const who of [APP, ACCOUNT, reader]) expect((await server.as(who).search('mobil')).body.hits.length, who.id).toBe(7)
  })

  it('hold back a hidden note as if it had never been', async () => {
    const hidden = Object.fromEntries(Array.from({ length: 250 }, (_, at) => [`Zebra/${at}.md`, 'mobil rusak bengkel']))
    const open = Object.fromEntries(Array.from({ length: 8 }, (_, at) => [`Catatan ${at}.md`, `mobil ${'gigi '.repeat(at)}`]))
    const pc = await newPc({ notes: { ...hidden, ...open, 'Zebra.md': 'mobil rusak bengkel' }, model: true, keys })
    const twin = await newPc({ notes: open, model: true, keys })
    const [server, without] = [await pc.open(), await twin.open()]
    await server.hits('mobil')
    await without.hits('mobil')
    expect((await server.search('mobil rusak bengkel', 200)).body.hits.every((/** @type {any} */ hit) => hit.path.startsWith('Zebra'))).toBe(true)
    for (const who of [guest, helper]) {
      const [here, there] = [server.as(who), without.as(who)]
      const same = async (/** @type {string} */ path) => {
        const answer = await (await here.call(path)).text()
        expect(answer, path).toBe(await (await there.call(path)).text())
        return answer
      }
      expect(await same('/api/meaning')).not.toMatch(/indexed|total/)
      expect(JSON.parse(await same('/api/meaning/search?q=mobil+rusak+bengkel&limit=8')).hits.length).toBe(8)
      await same('/api/meaning/search?q=mobil&limit=3')
      await same('/api/meaning/related?path=Catatan+1.md&limit=200')
      for (const path of ['Zebra/1.md', 'zebra/1.md', 'Zebra.md', 'Zebra./1.md', './Zebra/1.md', 'Zebra//1.md']) {
        const answer = await here.related(path)
        expect(answer.status, path).toBe(404)
        await same(`/api/meaning/related?path=${encodeURIComponent(path)}`)
      }
    }
    expect(await server.as(reader).state()).toMatchObject({ indexed: 259, total: 259 })
    expect(await server.as(narrow).state()).not.toHaveProperty('total')
    expect((await server.as(narrow).search('mobil')).body).toEqual({ complete: true, hits: [] })
  })

  it.runIf(ENGINE.joined)('of an AI app with the token of the owner are its own, and new ones count from the next question on', async () => {
    const pc = await newPc({ notes: { ...NOTES, 'Zebra/Mobil.md': 'mobil', 'Zebra.md': 'mobil' }, model: true, keys })
    const file = join(pc.home, 'pc', 'keys.json')
    const { keys: before } = JSON.parse(await readFile(file, 'utf8'))
    const rule = (/** @type {string} */ id, /** @type {Record<string, string>} */ access) =>
      ({ id, kind: 'app', name: id, access: Object.entries(access).map(([folder, level]) => ({ folder, access: level })) })
    const give = (/** @type {unknown[]} */ ...rules) => writeFile(file, JSON.stringify({ version: 1, keys: [...before, ...rules] }), { mode: 0o600 })
    const server = await pc.open()
    expect(await server.hits('mobil')).toHaveLength(9)
    const app = server.as(APP)
    const seen = async (/** @type {ReturnType<typeof server.as>} */ who) => (await who.search('mobil')).body.hits.map((/** @type {any} */ hit) => hit.path)
    expect(await seen(app)).toHaveLength(9)
    expect(await app.state()).toMatchObject({ state: 'ready', total: 9, mayChange: false })

    await give(rule(APP.id, { '': 'propose', Zebra: 'none' }))
    expect((await seen(app)).filter((/** @type {string} */ path) => path.startsWith('Zebra'))).toEqual([])
    expect(await seen(app)).toHaveLength(7)
    expect(await app.state()).not.toHaveProperty('total')
    for (const path of ['Zebra/Mobil.md', 'Zebra.md']) expect(await app.related(path)).toEqual(NOT_THERE(path))
    // One without a rule of its own is held to that of any other; the owner to none.
    expect(await seen(server.as({ ...APP, id: 'another' }))).toHaveLength(9)
    await give(rule(APP.id, { '': 'propose', Zebra: 'none' }), rule('*', { '': 'none', Rumah: 'read' }))
    expect(await seen(server.as({ ...APP, id: 'another' }))).toEqual(['Rumah/Atap.md'])
    expect(await seen(server)).toHaveLength(9)
    // An AI with a key is itself, whatever it says it is.
    const as = await server.as(helper).call('/api/meaning/search?q=mobil&limit=200', { headers: { 'x-spacelink-actor': 'another' } })
    expect((/** @type {any} */ (await as.json())).hits).toHaveLength(7)
  })

  it.runIf(ENGINE.joined)('are those of when the answer goes out: a search can wait for two seconds', async () => {
    const texts = [...Object.values(HOSTILE), ...Object.values(HOSTILE)]
    const pc = await newPc({ notes: Object.fromEntries(texts.map((text, at) => [`Lama/${at}.md`, text])), model: true, keys })
    await pc.write('Gaji/Mobil.md', 'mobil')
    const file = join(pc.home, 'pc', 'keys.json')
    const before = JSON.parse(await readFile(file, 'utf8'))
    const give = (/** @type {any[]} */ entries) => writeFile(file, JSON.stringify({ version: 1, keys: entries }), { mode: 0o600 })
    /** Asks, changes the keys while the vault is still being read, and hands back the answer. @param {any[]} entries */
    const changedMeanwhile = async (entries) => {
      const server = await pc.open()
      const them = server.as(reader)
      expect(JSON.stringify((await them.answer('/api/files')).body)).toContain('Gaji/Mobil.md')
      let answered = false
      const asked = them.search('mobil').finally(() => (answered = true))
      await sleep(200)
      await give(entries)
      const files = await them.answer('/api/files')
      expect(answered, 'the search was too quick to tell').toBe(false)
      const answer = await asked
      await server.stop()
      return { files, answer }
    }

    const others = before.keys.filter((/** @type {any} */ key) => key.id !== reader.id)
    const mine = before.keys.find((/** @type {any} */ key) => key.id === reader.id)
    const hidden = { ...mine, access: [{ folder: '', access: 'read' }, { folder: 'Gaji', access: 'none' }] }
    const held = await changedMeanwhile([...others, hidden])
    expect(JSON.stringify(held.files.body)).not.toContain('Gaji')
    expect(held.answer.status).toBe(200)
    expect(JSON.stringify(held.answer.body)).not.toContain('Gaji')

    await give(before.keys)
    const gone = await changedMeanwhile(others)
    expect(gone.files.status).toBe(401)
    expect(gone.answer).toEqual({ status: 401, body: gone.files.body })
  })

  it.runIf(ENGINE.joined)('of an account end with its own folder', async () => {
    const pc = await newPc({ notes: NOTES, model: true })
    const own = join(pc.home, 'Dewi')
    await mkdir(own)
    await writeFile(join(own, 'Punya.md'), 'mobil')
    await pc.addAccount(ACCOUNT, own)
    const server = await pc.open()
    expect((await server.hits('mobil')).length).toBe(7)
    const dewi = server.as(ACCOUNT)
    await expect.poll(async () => (await dewi.search('mobil')).body.hits.map((/** @type {any} */ hit) => hit.path)).toEqual(['Punya.md'])
    expect(await dewi.related('Uang.md')).toEqual(NOT_THERE('Uang.md'))
    expect(await dewi.state()).toMatchObject({ total: 1 })
  })

  it.runIf(ENGINE.joined)('begin with a credential, and the server says that it can do this', async () => {
    const pc = await newPc({ notes: NOTES, model: true })
    const server = await pc.open()
    for (const path of ['/api/meaning', '/api/meaning/search?q=mobil', '/api/meaning/related?path=Uang.md']) expect((await fetch(`${server.base}${path}`)).status, path).toBe(401)
    expect((await server.answer('/api/vault')).body.features).toContain('meaning')
  })
})

describe.runIf(ENGINE.joined)('a change', { timeout: 60_000 }, () => {
  /** @type {Who} */
  const helper = { kind: 'ai', id: 'worker', via: 'key', access: { '': 'propose' } }

  /**
   * One question and no second one: what the listing of every two seconds would
   * find by itself is not found yet.
   * @param {{ search: (q: string) => Promise<{ body: any }> }} server
   */
  const found = async (server) => {
    const { body } = await server.search('mobil')
    expect(body.complete).toBe(true)
    return Object.fromEntries(body.hits.map((/** @type {any} */ { path, hash }) => [path, hash]))
  }
  const hashes = (/** @type {Record<string, string>} */ notes) => Object.fromEntries(Object.entries(notes).map(([path, text]) => [path, hashOf(text)]))
  const at = (/** @type {string} */ path) => `/api/file?path=${encodeURIComponent(path)}`

  it('made through the server is found as soon as it is answered', async () => {
    const pc = await newPc({ notes: { 'Satu.md': 'mobil', 'Dua.txt': 'nasi' }, model: true, keys: [helper] })
    const server = await pc.open()
    const worker = server.as(helper)
    await server.hits('mobil')
    /** @param {string} path @param {RequestInit} init @param {number} [status] */
    const change = async (path, init, status = 200) => {
      const answer = await server.answer(path, init)
      expect(answer.status, `${init.method} ${path}`).toBe(status)
      return answer.body
    }
    const rename = (/** @type {string} */ from, /** @type {string} */ to) => change('/api/rename', { method: 'POST', body: JSON.stringify({ from, to }) })

    await change(at('Tiga.md'), { method: 'PUT', body: 'rem' })
    expect(await found(server)).toEqual(hashes({ 'Satu.md': 'mobil', 'Tiga.md': 'rem' }))
    await change(at('Tiga.md'), { method: 'PUT', body: 'rem rusak' })
    expect(await found(server)).toEqual(hashes({ 'Satu.md': 'mobil', 'Tiga.md': 'rem rusak' }))
    // Taken back.
    const { entries } = await change('/api/history?path=Tiga.md&limit=1', {})
    await change(at('Tiga.md'), { method: 'PUT', body: 'rem', headers: { 'x-spacelink-undo': entries[0].id } })
    expect(await found(server)).toEqual(hashes({ 'Satu.md': 'mobil', 'Tiga.md': 'rem' }))
    await rename('Tiga.md', 'Empat.md')
    expect(await found(server)).toEqual(hashes({ 'Satu.md': 'mobil', 'Empat.md': 'rem' }))
    expect(await server.related('Tiga.md')).toEqual(NOT_THERE('Tiga.md'))
    // A file that becomes a note, and a note that becomes a file.
    await rename('Dua.txt', 'Dua.md')
    expect(await found(server)).toEqual(hashes({ 'Satu.md': 'mobil', 'Empat.md': 'rem', 'Dua.md': 'nasi' }))
    await rename('Dua.md', 'Dua.txt')
    expect(await found(server)).toEqual(hashes({ 'Satu.md': 'mobil', 'Empat.md': 'rem' }))
    await change(at('Empat.md'), { method: 'DELETE' })
    expect(await found(server)).toEqual(hashes({ 'Satu.md': 'mobil' }))

    // What an AI only suggests is in no answer, its own included, until somebody accepts it.
    const suggested = await worker.answer(at('Lima.md'), { method: 'PUT', body: 'oli' })
    expect(suggested.status).toBe(423)
    for (const who of [server, worker]) expect(await found(who)).toEqual(hashes({ 'Satu.md': 'mobil' }))
    await change(at('Lima.md'), { method: 'PUT', body: 'oli', headers: { 'x-spacelink-proposal': suggested.body.proposal.id } })
    for (const who of [server, worker]) expect(await found(who)).toEqual(hashes({ 'Satu.md': 'mobil', 'Lima.md': 'oli' }))
  })

  it('made by another program is found as soon as the devices are told of it', async () => {
    const pc = await newPc({ notes: { 'Satu.md': 'mobil', 'Dua.md': 'nasi' }, model: true })
    const server = await pc.open()
    const stop = new AbortController()
    after.push(() => stop.abort())
    const stream = await server.call('/api/events', { signal: stop.signal })
    let told = ''
    void (async () => {
      const decoder = new TextDecoder()
      for await (const chunk of /** @type {any} */ (stream.body)) told += decoder.decode(chunk, { stream: true })
    })().catch(() => {})
    const heard = (/** @type {string} */ type, /** @type {string} */ path) =>
      expect.poll(() => told.split('\n\n').some((event) => event.startsWith('data: ') && event.includes(`"type":"${type}","path":"${path}"`)), { timeout: 5_000, interval: 5 }).toBe(true)
    await server.hits('mobil')
    await sleep(500) // the watch of a vault just opened

    await found(server)
    await pc.write('Tiga.md', 'gigi')
    await heard('upsert', 'Tiga.md')
    expect(await found(server)).toEqual(hashes({ 'Satu.md': 'mobil', 'Dua.md': 'nasi', 'Tiga.md': 'gigi' }))
    await pc.remove('Dua.md')
    await heard('remove', 'Dua.md')
    expect(await found(server)).toEqual(hashes({ 'Satu.md': 'mobil', 'Tiga.md': 'gigi' }))
  })
})

describe('much to read', { timeout: 120_000 }, () => {
  /**
   * How long the server took for a small question, over and over, while something else is done.
   * @param {Awaited<ReturnType<Pc['open']>>} server @param {() => Promise<unknown>} work
   */
  async function besides(server, work) {
    /** @type {number[]} */
    const took = []
    let over = false
    const asking = (async () => {
      while (!over) {
        const began = performance.now()
        await (await server.call('/api/health')).text()
        took.push(performance.now() - began)
        await sleep(5)
      }
    })()
    try {
      await work()
    } finally {
      over = true
      await asking
    }
    return took.sort((a, b) => b - a)
  }

  /** One slow answer may be the PC's, which others use too. */
  const isQuick = (/** @type {number[]} */ took) => expect(took[1] ?? 0, `the slowest of ${took.length}: ${took.slice(0, 5).map(Math.round)}`).toBeLessThan(200)

  it('does not keep other requests waiting: 5,000 notes', async () => {
    const next = dice(7)
    const notes = Object.fromEntries(Array.from({ length: 5_000 }, (_, at) => [`Map ${at % 40}/${at}.md`, `# ${randomLine(next, 3)}\n\n${Array.from({ length: 12 }, () => `- ${randomLine(next, 12)}`).join('\n')}`]))
    const pc = await newPc({ notes, model: true })
    const server = await pc.open()
    isQuick(
      await besides(server, async () => {
        const first = await server.search('mobil')
        // Not for longer than 2 s, and then with what there is.
        expect(first.status).toBe(200)
        await server.hits('mobil')
        await server.near('Map 1/1.md')
      }),
    )
    expect(await server.becomes(['ready'])).toMatchObject({ indexed: 5_000, total: 5_000 })
  })

  it.each(Object.keys(HOSTILE))('reads 1 MiB made to take long: %s', async (kind) => {
    const pc = await newPc({ notes: { 'Hostile.md': HOSTILE[kind], 'Mobil.md': 'mobil rusak' }, model: true })
    const server = await pc.open()
    const began = Date.now()
    /** @type {any[]} */
    let hits = []
    isQuick(await besides(server, async () => (hits = await server.hits('mobil rusak'))))
    expect(Date.now() - began).toBeLessThan(10_000)
    expect(hits.map(({ path }) => path)).toContain('Mobil.md')
  })

  it('keeps 400,000 places at most, those of the notes changed last', async () => {
    const pc = await newPc({ model: true })
    const many = 'a\n\n'.repeat(Math.floor(LONGEST_NOTE / 3))
    const at = async (/** @type {string} */ path, /** @type {string} */ text, /** @type {number} */ day) => {
      await pc.write(path, text)
      await utimes(join(pc.root, path), day * 86_400, day * 86_400)
    }
    await at('Old.md', `${many}mobil`, 10)
    await at('New.md', `${many}mobil`, 20)
    await at('Small.md', 'mobil', 5)
    const server = await pc.open()
    const found = async () => (await server.search('mobil')).body
    await expect.poll(async () => (await found()).hits.map((/** @type {any} */ hit) => hit.path).sort(), { timeout: 60_000 }).toEqual(['New.md', 'Small.md'])
    expect((await found()).complete).toBe(false)
    await pc.remove('New.md')
    await expect.poll(async () => (await found()).hits.map((/** @type {any} */ hit) => hit.path).sort(), { timeout: 60_000 }).toEqual(['Old.md', 'Small.md'])
    await expect.poll(async () => (await found()).complete, { timeout: 10_000 }).toBe(true)
  })

  it('ends at once when it is turned off, or the server is stopped, while it reads', async () => {
    const notes = Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`${at}.md`, 'mobil rusak\n\n'.repeat(80_000)]))
    const pc = await newPc({ notes, model: true })
    const server = await pc.open()
    const waiting = server.search('mobil')
    await sleep(100)
    const began = Date.now()
    expect(await server.turn(false)).toMatchObject({ status: 200, body: { state: 'off' } })
    expect([200, 409]).toContain((await waiting).status)
    expect(Date.now() - began).toBeLessThan(2_500)
    expect(existsSync(pc.folder)).toBe(false)
    await pc.putModel()
    await server.state()
    const stopping = Date.now()
    await server.stop()
    expect(Date.now() - stopping).toBeLessThan(4_000)
  })
})

describe('the engines, text by text', { timeout: 120_000 }, () => {
  it.each(HOSTS.map((host) => [host.join(' ').split('/').pop() ?? '', host]))('%s cuts and reads 4,000 random texts as the specification does', async (_, host) => {
    const next = dice(8)
    const notes = Array.from({ length: 2_000 }, () => randomNote(next))
    const lines = Array.from({ length: 2_000 }, () => randomLine(next))
    const answers = await ask(/** @type {string[]} */ (host), modelFolder, [...notes.map((note) => ({ note })), ...lines.map((tokens) => ({ tokens }))])
    notes.forEach((note, at) => {
      const wanted = piecesOf(note).map((piece) => [piece.line, piece.heading, piece.text])
      if (JSON.stringify(answers[at]) !== JSON.stringify(wanted)) expect({ note, pieces: answers[at] }).toEqual({ note, pieces: wanted })
    })
    lines.forEach((line, at) => {
      const wanted = slow.tokens(line)
      if (JSON.stringify(answers[notes.length + at]) !== JSON.stringify(wanted)) expect({ line, tokens: answers[notes.length + at] }).toEqual({ line, tokens: wanted })
    })
  })

  it.runIf(HOSTS.length > 1)('say the same of every hostile note', async () => {
    const texts = Object.values(HOSTILE).map((text) => text.toString('utf8'))
    // No engine is ever given more than a piece at once.
    const questions = texts.flatMap((note) => [{ note }, { tokens: note.slice(0, 5_000).toWellFormed() }])
    const [one, other] = await Promise.all(HOSTS.map((host) => ask(host, modelFolder, questions)))
    Object.keys(HOSTILE).forEach((kind, at) => {
      expect(hashOf(JSON.stringify(one[at * 2])), `the pieces of: ${kind}`).toBe(hashOf(JSON.stringify(other[at * 2])))
      expect(hashOf(JSON.stringify(one[at * 2 + 1])), `the tokens of: ${kind}`).toBe(hashOf(JSON.stringify(other[at * 2 + 1])))
    })
  })
})

describe.runIf(REFERENCE)('both engines', { timeout: 120_000 }, () => {
  /** Where the specification has no words, the answers of the Node engine are the words. */
  it('give the same answer to the byte, whatever is asked', async () => {
    const next = dice(9)
    const notes = { ...NOTES, 'photo.png': 'x', 'Zebra/Diary.md': 'mobil', ...Object.fromEntries(Array.from({ length: 120 }, (_, at) => [`Acak/${at}.md`, randomNote(next)])) }
    /** @type {Who} */
    const key = { kind: 'ai', id: 'worker', via: 'key', access: { '': 'read', Zebra: 'none' } }
    const pcs = await Promise.all([ENGINE, /** @type {any} */ (REFERENCE)].map((engine) => newPc({ notes, keys: [key] }, engine)))
    const servers = await Promise.all(pcs.map((pc) => pc.open()))
    const questions = [
      '', '/search', '/related', '/related?path=', '/related?path=.', '/related?path=..', '/related?path=a', '/related?path=a.MD', '/related?path=uang.md', '/related?path=UANG.MD', '/related?path=./Uang.md',
      '/related?path=/Uang.md', '/related?path=Uang.md/', '/related?path=Uang.md%00', '/related?path=../x.md', '/related?path=.git/x.md', '/related?path=Rumah', '/related?path=Rumah%5CAtap.md', '/related?path=photo.png&limit=0',
      '/related?path=Uang.md&limit=201', '/related?path=Nowhere.md', '/related?path=Zebra/Diary.md', '/related?path=%ED%A0%80.md', '/related?path=%FF.md', '/related?path=con.md', '/related?path=a%3Ab.md', `/related?path=${'x'.repeat(300)}.md`,
      '/related?limit=3', '/related?limit=x', '/related?path=Uang.md&path=Liburan.md&limit=2', '/related?q=mobil', '/search?q=', '/search?q=%20&limit=0', '/search?q=%C2%A0', '/search?q=%EF%BB%BF', '/search?q=%E2%80%8B', '/search?q=%C2%85',
      '/search?q=a&limit=', '/search?q=mobil&limit=02', '/search?q=mobil&limit=3&limit=x', '/search?q=mobil&q=nasi&limit=3', '/search?Q=mobil', '/search?q=%ED%A0%80mobil&limit=2', '/search?q=%FFmobil&limit=2', '/search?q=mobil%00rusak&limit=2',
      '/search?q=mobil+rusak&limit=5', '/search?q=mobil%2Brusak&limit=5', '/search?q=%25&limit=5', '/search?q=%&limit=5', '/search?q=%zz&limit=5', '/search?q=a;b=c&limit=2', '/search?q=[PAD]&limit=5', '/search?q=%D9%A1&limit=1', '/search?q=mobil&limit=%D9%A1',
      '/search#x', '/other', '//search?q=a',
      ...Array.from({ length: 60 }, () => `/search?limit=200&q=${encodeURIComponent(randomLine(next, 10).slice(0, 200).toWellFormed())}`),
      ...Array.from({ length: 20 }, (_, at) => `/related?limit=200&path=Acak/${at}.md`),
    ]
    const hold = async (/** @type {string} */ when) => {
      for (const who of [OWNER, APP, key]) {
        for (const question of questions) {
          const [answer, reference] = await Promise.all(servers.map(async (server) => {
            const response = await server.as(who).call(`/api/meaning${question}`)
            return { status: response.status, body: await response.text() }
          }))
          expect(answer, `${when}, ${who.id}: ${question}`).toEqual(reference)
        }
      }
    }
    await hold('off')
    for (const server of servers) await server.turn(true)
    for (const server of servers) {
      await server.becomes(['ready'])
      await server.hits('mobil')
    }
    await hold('ready')
  })
})

/** Cut the line after so many bytes. @param {Asked['response']} response @param {Buffer} file @param {number} bytes @param {number} [from] */
function cutOff(response, file, bytes, from = 0) {
  response.writeHead(from ? 206 : 200, { 'content-length': file.length, ...(from ? { 'content-range': `bytes ${from}-${from + file.length - 1}/${from + file.length}` } : {}) })
  response.flushHeaders()
  if (!bytes) return void setTimeout(() => response.destroy(), 20)
  // Hung up only once it is on its way, or none of it arrives.
  response.write(file.subarray(0, bytes), () => setTimeout(() => response.destroy(), 100))
}

/** The model's first file comes to a halt in the middle, until it may go on. @param {Pc} pc */
function halfway(pc) {
  let reached = () => {}
  let goOn = () => {}
  let hungUp = () => {}
  const halted = {
    reached: new Promise((done) => (reached = () => done(undefined))),
    hungUp: new Promise((done) => (hungUp = () => done(undefined))),
    goOn: () => goOn(),
  }
  const may = new Promise((done) => (goOn = () => done(undefined)))
  let first = true
  pc.web.instead = async ({ name, response, serve }) => {
    if (!first) return serve()
    first = false
    const file = MODEL[/** @type {keyof typeof MODEL} */ (name)]
    response.writeHead(200, { 'content-length': file.length })
    response.once('close', hungUp)
    response.write(file.subarray(0, Math.floor(MODEL_BYTES / 3)), reached)
    await may
    if (!response.destroyed) response.end(file.subarray(Math.floor(MODEL_BYTES / 3)))
  }
  return halted
}
