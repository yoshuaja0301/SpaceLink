// @vitest-environment node
/**
 * Random rules and random requests: does any answer tell of what is hidden?
 *
 * `access.test.mjs` asks what somebody thought of. This draws rules, files and
 * requests, and does the same in two folders of notes: one with the files the
 * rules hide, one in which they never were. Every answer has to be the same in
 * both, and every event. With another server under test the reference is asked
 * the same questions, and has to give the same answers.
 *
 * A failure names its round. `SPACELINK_ROUNDS=1 SPACELINK_SEED=<that round>`
 * does it again alone, and more rounds look further.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Agent, request } from 'node:http'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { can, lowerOf } from './access.mjs'
import { PROGRAMS, as, keyFor, writeKeys } from './testing/accessUnderTest.mjs'
import { hashOf, sleep, vaultWith } from './testing/historyUnderTest.mjs'

/** @typedef {import('./testing/historyUnderTest.mjs').Vault} Vault */
/** @typedef {import('./testing/historyUnderTest.mjs').Opened} Opened */
/** @typedef {{ method: string, url: string, headers?: Record<string, string | string[]>, body?: string }} Asked */
/** What is done in a round, one after the other. @typedef {{ hidden?: boolean, by?: 'owner', ask: (ids: string[], seen: string) => Asked }} Step */

const ROUNDS = Number(process.env.SPACELINK_ROUNDS ?? 16)
const FIRST = Number(process.env.SPACELINK_SEED ?? 1)
const STEPS = 60

const FOLDERS = ['Private', 'Work', 'Straße', 'Cafe\u0301', 'Work/Private', 'Private/Shared', 'Work/Deep/Er', 'Archiv~1', 'Σίσυφος', 'private']
const NAMES = ['Plan.md', 'Diary.md', 'Private.md', 'Work.md', 'photo.png', 'Board.canvas', 'Straße.md', 'Café.md', 'Shared.md', 'a b.md', 'x.MD']
const WORDS = ['none', 'none', 'none', 'read', 'read', 'write', 'write', 'propose', 'hide']

/** The same numbers for the same seed (mulberry32). @param {number} seed */
function chance(seed) {
  let state = seed * 0x9e3779b1
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const below = (/** @type {number} */ most) => Math.floor(next() * most)
  return {
    below,
    is: (/** @type {number} */ share) => next() < share,
    /** @template T @param {readonly T[]} all @returns {T} */
    one: (all) => all[below(all.length)],
  }
}

/** A path as somebody may write it who hopes that not every way is looked at. @param {ReturnType<typeof chance>} draw @param {string} path */
function spelled(draw, path) {
  if (draw.is(0.45)) return path
  const parts = path.split('/')
  const at = draw.below(parts.length)
  const change = draw.one([
    () => path.toUpperCase(),
    () => path.toLowerCase(),
    () => path.normalize('NFD'),
    () => path.normalize('NFC'),
    () => path.replace('/', '//'),
    () => path.replace('/', '\\'),
    () => `./${path}`,
    () => `/${path}`,
    () => `${path}/`,
    () => `${path}\0`,
    () => `${path}::$DATA`,
    () => `Work/../${path}`,
    () => `../Notes/${path}`,
    () => path.replaceAll('ß', 'ss'),
    () => path.replace(/\.md$/i, ''),
    () => `${path}/More.md`,
    () => encodeURIComponent(path),
    () => ((parts[at] += draw.one(['.', ' ', '. .', '\u200d', '\ufeff', '\u200b', '~1', '\t'])), parts.join('/')),
    () => ((parts[at] = `\u200c${parts[at]}`), parts.join('/')),
    () => ((parts[at] = `.${parts[at]}`), parts.join('/')),
    () => parts.slice(0, at + 1).join('/'),
    () => `${path}${'x'.repeat(300)}`,
    () => '.spacelink/history',
    () => '',
  ])
  return change()
}

/** A list of rules, as it may stand in a file. @param {ReturnType<typeof chance>} draw @param {string[]} files */
function rulesFrom(draw, files) {
  const list = Array.from({ length: 1 + draw.below(4) }, () => ({
    folder: draw.is(0.8) ? draw.one(FOLDERS) : draw.one(files),
    access: draw.one(WORDS),
  }))
  for (const rule of list) if (draw.is(0.3)) rule.folder = draw.one([rule.folder.toUpperCase(), `${rule.folder}/`, rule.folder.normalize('NFC'), `${rule.folder}.`])
  if (draw.is(0.7)) list.push({ folder: '', access: draw.one(['read', 'write', 'write', 'none']) })
  return list
}

/** Everything about one round, before anybody is asked. @param {number} seed */
function drawn(seed) {
  const draw = chance(seed)
  /** @type {Map<string, string>} */
  const files = new Map()
  for (let count = 14; count > 0; count -= 1) {
    const path = draw.is(0.15) ? draw.one(NAMES) : `${draw.one(FOLDERS)}/${draw.one(NAMES)}`
    files.set(path, `${path} in round ${seed}\n`)
  }
  const paths = [...files.keys()]
  const kind = draw.one(/** @type {const} */ (['person', 'ai']))
  const own = rulesFrom(draw, paths)
  const asApp = kind === 'person' && draw.is(0.4)
  const app = asApp ? rulesFrom(draw, paths) : null
  // Whose rules count, and which of the files they hide.
  const rules = lowerOf([{ rules: own, kind }, { rules: app, kind: 'ai' }])
  const isHidden = (/** @type {string} */ path) => !can(rules, asApp ? 'ai' : kind, path, 'read')
  const hidden = paths.filter(isHidden)

  /** @type {Step[]} */
  const steps = []
  const aPath = () => (hidden.length > 0 && draw.is(0.5) ? draw.one(hidden) : draw.is(0.8) ? draw.one(paths) : `${draw.one(FOLDERS)}/${draw.one(NAMES)}`)
  const file = (/** @type {string} */ path) => `/api/file?path=${encodeURIComponent(path)}`
  /** The id of a change made before: of one in a hidden file, its twin has one that never was. */
  const anId = () => {
    const at = draw.below(8)
    return (/** @type {string[]} */ ids) => ids[at] ?? '0mk3x9r00-11ffab09'
  }
  // The owner changes something, half of it out of sight. An app of theirs, so that every change is an entry.
  const ownerDoes = (/** @type {number} */ count) => {
    const path = hidden.length > 0 && draw.is(0.6) ? draw.one(hidden) : draw.one(paths)
    const id = anId()
    const marks = draw.is(0.3)
    const body = `${path} again, ${count}\n`
    steps.push({
      by: 'owner',
      hidden: isHidden(path),
      ask: (ids) => ({
        method: 'PUT',
        url: file(path),
        headers: marks ? { 'x-spacelink-undo': id(ids) } : { 'x-spacelink-actor': 'free' },
        body,
      }),
    })
  }
  for (let count = 0; count < 8; count += 1) ownerDoes(count)

  for (let count = 0; count < STEPS; count += 1) {
    if (draw.is(0.12)) ownerDoes(100 + count)
    const path = spelled(draw, aPath())
    const other = spelled(draw, aPath())
    const id = anId()
    const body = draw.one([`written in step ${count}\n`, files.get(path) ?? '', 'x'])
    /** @type {Record<string, string | string[]>} */
    const headers = {}
    if (draw.is(0.3)) headers['if-match'] = draw.one(['*', '""', 'nothing', `"${hashOf(files.get(draw.one(paths)) ?? '')}"`])
    if (draw.is(0.2)) headers['x-spacelink-client'] = draw.one(['window', 'other'])
    if (asApp) headers['x-spacelink-actor'] = `app-${seed}`
    const mark = draw.is(0.15) ? draw.one(['x-spacelink-undo', 'x-spacelink-restore']) : null
    const isBad = draw.is(0.3)
    const url = draw.one([
      () => file(path),
      () => file(path),
      () => file(path).replace(/%[0-9A-F]{2}/g, (one) => one.toLowerCase()),
      () => file(path).replaceAll('%20', '+'),
      () => `${file(path)}&path=${encodeURIComponent(other)}`,
      () => file(path).replace('path=', 'p%61th='),
      () => file(path).replace('path=', 'PATH='),
      () => file(path).replace('?', '?&#'),
      () => file(path).replace('/api/', '//api//'),
      () => file(path).replace('/file', '/./files/../file'),
      () => file(path).replace('/file', '/%66ile'),
    ])()
    const json = { 'content-type': 'application/json', ...headers }
    steps.push({
      ask: draw.one([
        () => ({ method: 'GET', url, headers }),
        () => ({ method: 'GET', url: file(path), headers }),
        () => ({ method: 'GET', url: file(path), headers }),
        () => ({ method: 'PUT', url, headers, body }),
        () => ({ method: 'PUT', url: file(path), headers, body }),
        () => ({ method: 'DELETE', url: file(path), headers }),
        () => ({ method: draw.one(['HEAD', 'POST', 'PATCH', 'PROPFIND']), url: draw.one([url, '/api/files', '/api/history', '/api/events']), headers }),
        () => ({ method: 'POST', url: '/api/rename', headers: json, body: JSON.stringify({ from: path, to: other }) }),
        () => ({ method: 'POST', url: '/api/rename', headers: json, body: JSON.stringify({ from: path, to: other }) }),
        () => ({ method: 'POST', url: '/api/history/forget', headers: json, body: JSON.stringify({ path }) }),
        () => ({ method: 'GET', url: draw.one(['/api/files', '/api/bundle', '/api/vault', '/api/auth/me', '/api/files?path=Private']), headers }),
        () => ({ method: 'GET', url: `/api/history?limit=${draw.one([1, 2, 500])}${draw.is(0.5) ? `&path=${encodeURIComponent(path)}` : ''}`, headers }),
      ]).call(null),
    })
    const { ask } = steps[steps.length - 1]
    // Drawn as an object, and not a question of which vault it is.
    const asked = /** @type {any} */ (ask)
    steps[steps.length - 1].ask = (ids) => (mark ? { ...asked, headers: { ...asked.headers, [mark]: isBad ? 'no id' : id(ids) } } : asked)
    if (draw.is(0.1)) {
      const side = draw.one(['before', 'after'])
      steps.push({ ask: (ids) => ({ method: 'GET', url: `/api/history/text?side=${side}&id=${id(ids)}`, headers }) })
      steps.push({ ask: (_ids, seen) => ({ method: 'GET', url: `/api/history?before=${seen}`, headers }) })
    }
  }
  steps.push(...['/api/files', '/api/bundle', '/api/history?limit=500'].map((url) => ({ ask: () => ({ method: 'GET', url, headers: asApp ? { 'x-spacelink-actor': `app-${seed}` } : {} }) })))
  return { files, isHidden, kind, own, app, asApp, steps }
}

const agent = new Agent({ keepAlive: true, maxSockets: 1 })

/** Sent as it is written, which `fetch` does not. @param {Opened} server @param {string} token @param {Asked} asked */
function send(server, token, { method, url, headers = {}, body }) {
  return new Promise((done, fail) => {
    const { hostname, port } = new URL(server.base)
    const sent = request({ hostname, port, method, path: url, agent, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }), ...headers } })
    sent.once('error', fail)
    sent.once('response', (answer) => {
      /** @type {Buffer[]} */
      const parts = []
      answer.on('data', (part) => parts.push(part))
      answer.once('error', fail)
      answer.once('end', () => {
        const { 'content-type': type, etag, 'cache-control': cache } = answer.headers
        done({ status: answer.statusCode, type, etag, cache, body: Buffer.concat(parts).toString('latin1') })
      })
    })
    sent.end(body)
  })
}

/** Without what is never the same twice: times, ids, and hashes made of a time. @param {string} said */
function timeless(said) {
  return Buffer.from(said, 'latin1')
    .toString('utf8')
    .split('\n')
    .map((line) =>
      line
        .replace(/"(time|until|mtime)":\d+/g, '"$1":0')
        .replace(/"[0-9a-z]{9}-[0-9a-f]{8}"/g, '"<id>"')
        .replace(/("writable":\w+,"id":)"[^"]*"/, '$1"<vault>"')
        .replace(/"hash":"\w+"(,"isMarkdown":false)/g, '"hash":"<hash>"$1'),
    )
    // The notes of a bundle come in no order.
    .sort()
    .join('\n')
}

/** Rounds that share a server: it watches every folder it has open, and a PC has only so many watches to give. */
const AT_ONCE = 8
const all = Array.from({ length: ROUNDS }, (_, index) => FIRST + index)

describe.each(all.filter((_, index) => index % AT_ONCE === 0))('whatever the rules are and whatever is asked, from round %i', (from) => {
  const rounds = all.slice(from - FIRST, from - FIRST + AT_ONCE)
  /** @type {Vault} */
  let home
  /** @type {Opened[]} */
  const servers = []
  /** @type {Map<string, { token: string, owner: string, root: string }>} */
  const keys = new Map()

  beforeAll(async () => {
    home = await vaultWith({})
    const entries = [{ id: 'free', kind: 'app', name: 'free', access: [{ folder: '', access: 'write' }] }]
    for (const seed of rounds) {
      const { files, isHidden, kind, own, app } = drawn(seed)
      if (app) entries.push({ id: `app-${seed}`, kind: 'app', name: `app-${seed}`, access: app })
      for (const [program] of PROGRAMS.entries()) {
        for (const twin of ['with', 'without']) {
          const root = join(home.home, 'rounds', `${seed}`, `${program}`, twin, 'Notes')
          await mkdir(root, { recursive: true })
          for (const [path, content] of files) {
            // A folder may be seen of which every note is hidden by a rule of its own.
            const folders = path.split('/').slice(0, -1).map((_, at, names) => names.slice(0, at + 1).join('/'))
            for (const folder of folders) if (twin === 'with' || !isHidden(folder) || !isHidden(path)) await mkdir(join(root, folder), { recursive: true })
            if (twin === 'without' && isHidden(path)) continue
            await writeFile(join(root, path), content)
            await utimes(join(root, path), 1782200000, 1782200000)
          }
          const name = `${seed}-${program}-${twin}`
          // The same name in every twin, or the answers would not be the same.
          const rina = keyFor(home, kind, 'rina', undefined, { access: own, vault: root })
          const owner = keyFor(home, 'person', 'owner', undefined, { vault: root })
          entries.push(/** @type {any} */ (rina.entry), /** @type {any} */ (owner.entry))
          keys.set(name, { token: rina.token, owner: owner.token, root })
        }
      }
    }
    await writeKeys(home, entries)
    for (const command of PROGRAMS) servers.push(await home.open({ command }))
  }, 120_000)
  afterAll(() => home?.close())

  /** One folder of a round, and all that was answered and told there. @param {number} seed @param {number} program @param {'with' | 'without'} twin */
  async function played(seed, program, twin) {
    const { steps, asApp } = drawn(seed)
    const server = servers[program]
    const { token, owner } = /** @type {{ token: string, owner: string, root: string }} */ (keys.get(`${seed}-${program}-${twin}`))
    const stream = await as(server, token, asApp ? { 'x-spacelink-actor': `app-${seed}` } : {}).stream()
    /** @type {{ asked: string, answer: any }[]} */
    const said = []
    /** The entry each of the owner's changes was given. @type {string[]} */
    const ids = []
    /** The last of them that is not hidden: an id has the time in it, so a page before it is one before that. */
    let seen = '0mk3x9r00-11ffab09'
    for (const { by, hidden, ask } of steps) {
      if (hidden && twin === 'without') {
        ids.push('0mk3x9r00-11ffab09')
        continue
      }
      const asked = ask(ids, seen)
      const answer = await send(server, by ? owner : token, asked)
      if (by) {
        if (answer.status !== 200) throw new Error(`the owner was told ${answer.status}: ${answer.body}`)
        ids.push(JSON.parse((await send(server, owner, { method: 'GET', url: '/api/history?limit=1' })).body).entries[0].id)
        if (!hidden) seen = ids[ids.length - 1]
        continue
      }
      const { 'x-spacelink-undo': _undo, 'x-spacelink-restore': _restore, ...headers } = asked.headers ?? {}
      const url = asked.url.replace(/(id|before)=[0-9a-z]{9}-[0-9a-f]{8}/, '$1=<id>')
      said.push({ asked: `${asked.method} ${url} ${JSON.stringify(headers)} ${asked.body ?? ''}`, answer: { ...answer, body: timeless(answer.body) } })
    }
    // What the last change has to say, and what the watch may have seen of it.
    await sleep(120)
    const told = stream.blocks.filter((block) => !/^(event: ping|: )/.test(block)).map((block) => timeless(Buffer.from(block).toString('latin1')))
    await stream.close()
    return { said, told: told.sort() }
  }

  it.each(rounds)('round %i tells nothing of what is hidden', { timeout: 60_000 }, async (seed) => {
    /** @type {Awaited<ReturnType<typeof played>> | null} */
    let first = null
    for (const [program] of PROGRAMS.entries()) {
      const [here, twin] = await Promise.all([played(seed, program, 'with'), played(seed, program, 'without')])
      expect(here).toEqual(twin)
      if (first) expect(here).toEqual(first)
      first ??= here
    }
  })
})
