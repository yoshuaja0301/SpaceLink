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
 * Notes that move between what somebody may see and what they may not have no
 * such twin. Of those it is worked out here what may be told of each, from the
 * names it has had, and the servers are held to that.
 *
 * A failure names its round. `SPACELINK_ROUNDS=1 SPACELINK_SEED=<that round>`
 * does it again alone, and more rounds look further.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Agent, request } from 'node:http'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { can, lowerOf } from './access.mjs'
import { PROGRAMS, app, as, keyFor, owner, writeKeys } from './testing/accessUnderTest.mjs'
import { AI, because, hashOf, sleep, vaultWith } from './testing/historyUnderTest.mjs'

/** @typedef {import('./testing/historyUnderTest.mjs').Vault} Vault */
/** @typedef {import('./testing/historyUnderTest.mjs').Opened} Opened */
/** @typedef {{ method: string, url: string, headers?: Record<string, string | string[]>, body?: string }} Asked */
/** What is done in a round, one after the other. @typedef {{ hidden?: boolean, by?: 'owner' | 'asking', ask: (ids: string[], seen: string, suggested: string[]) => Asked }} Step */

const ROUNDS = Number(process.env.SPACELINK_ROUNDS ?? 16)
const FIRST = Number(process.env.SPACELINK_SEED ?? 1)
const STEPS = 60

const FOLDERS = ['Private', 'Work', 'Straße', 'Cafe\u0301', 'Work/Private', 'Private/Shared', 'Work/Deep/Er', 'Archiv~1', 'Σίσυφος', 'private']
const NAMES = ['Plan.md', 'Diary.md', 'Private.md', 'Work.md', 'photo.png', 'Board.canvas', 'Straße.md', 'Café.md', 'Shared.md', 'a b.md', 'x.MD']
const WORDS = ['none', 'none', 'none', 'read', 'read', 'write', 'write', 'propose', 'propose', 'propose', 'hide']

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
  if (draw.is(0.7)) list.push({ folder: '', access: draw.one(['read', 'write', 'write', 'propose', 'propose', 'none']) })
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
    const said = draw.is(0.4) ? because(draw.one(['Asked for.', 'So that it is “right”.', 'x'.repeat(301)]), draw.one([...paths, draw.one(hidden.length ? hidden : paths)])) : {}
    const body = `${path} again, ${count}\n`
    steps.push({
      by: 'owner',
      hidden: isHidden(path),
      ask: (ids) => ({
        method: 'PUT',
        url: file(path),
        headers: { ...said, ...(marks ? { 'x-spacelink-undo': id(ids) } : { 'x-spacelink-actor': 'free' }) },
        body,
      }),
    })
  }
  for (let count = 0; count < 8; count += 1) ownerDoes(count)
  /** The id of something suggested before, chosen as `anId` does. */
  const aSuggestion = () => {
    const at = draw.below(6)
    return (/** @type {string[]} */ ids) => ids[at] ?? '0mk3x9r00-11ffab09'
  }
  // Another AI would like to change something, where it may be seen and where it may not.
  const anotherAsks = (/** @type {number} */ count) => {
    const path = hidden.length > 0 && draw.is(0.6) ? draw.one(hidden) : draw.one(paths)
    // To a name that is free in both twins, and that nobody else thinks of.
    const other = draw.is(0.3) ? `${draw.one(FOLDERS)}/Asked ${count}.md` : null
    const headers = { 'x-spacelink-actor': 'asking', ...(draw.is(0.4) ? because('Asked for.', draw.one(hidden.length && draw.is(0.5) ? hidden : paths)) : {}) }
    steps.push({
      by: 'asking',
      hidden: isHidden(path) || (other !== null && isHidden(other)),
      ask: () => (other
        ? { method: 'POST', url: '/api/rename', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ from: path, to: other }) }
        : { method: 'PUT', url: file(path), headers, body: `${path} suggested, ${count}\n` }),
    })
  }
  for (let count = 0; count < 4; count += 1) anotherAsks(count)

  for (let count = 0; count < STEPS; count += 1) {
    if (draw.is(0.12)) ownerDoes(100 + count)
    if (draw.is(0.08)) anotherAsks(100 + count)
    const named = aPath()
    const path = spelled(draw, named)
    const other = spelled(draw, aPath())
    const id = anId()
    const body = draw.one([`written in step ${count}\n`, files.get(path) ?? '', 'x'])
    /** @type {Record<string, string | string[]>} */
    const headers = {}
    if (draw.is(0.3)) headers['if-match'] = draw.one(['*', '""', 'nothing', ...[named, draw.one(paths)].map((one) => `"${hashOf(files.get(one) ?? '')}"`)])
    if (draw.is(0.2)) headers['x-spacelink-client'] = draw.one(['window', 'other'])
    if (asApp) headers['x-spacelink-actor'] = `app-${seed}`
    if (draw.is(0.15)) Object.assign(headers, draw.is(0.3) ? { 'x-spacelink-why': '%FF', 'x-spacelink-task': '%' } : because(`in step ${count}`, spelled(draw, aPath())))
    const mark = draw.is(0.15) ? draw.one(['x-spacelink-undo', 'x-spacelink-restore', 'x-spacelink-proposal', 'x-spacelink-proposal']) : null
    const suggestion = aSuggestion()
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
        () => ({ method: 'GET', url: `/api/proposals?limit=${draw.one([1, 2, 500])}${draw.one(['', '&state=waiting', '&state=settled'])}${draw.is(0.5) ? `&path=${encodeURIComponent(path)}` : ''}`, headers }),
        () => ({ method: 'GET', url: draw.one(['/api/files', '/api/bundle', '/api/vault', '/api/auth/me', '/api/files?path=Private']), headers }),
        () => ({ method: 'GET', url: `/api/history?limit=${draw.one([1, 2, 500])}${draw.is(0.5) ? `&path=${encodeURIComponent(path)}` : ''}`, headers }),
      ]).call(null),
    })
    const { ask } = steps[steps.length - 1]
    // Drawn as an object, and not a question of which vault it is.
    const asked = /** @type {any} */ (ask)
    steps[steps.length - 1].ask = (ids, _seen, suggested) => (mark ? { ...asked, headers: { ...asked.headers, [mark]: isBad ? 'no id' : mark === 'x-spacelink-proposal' ? suggestion(suggested) : id(ids) } } : asked)
    if (draw.is(0.1)) {
      const side = draw.one(['before', 'after'])
      steps.push({ ask: (ids) => ({ method: 'GET', url: `/api/history/text?side=${side}&id=${id(ids)}`, headers }) })
      steps.push({ ask: (_ids, seen) => ({ method: 'GET', url: `/api/history?before=${seen}`, headers }) })
    }
    if (draw.is(0.15)) {
      const side = draw.one(['base', 'after'])
      steps.push({ ask: (_ids, _seen, suggested) => ({ method: 'GET', url: `/api/proposals/text?side=${side}&id=${suggestion(suggested)}`, headers }) })
      const [result, reason] = [draw.one(['rejected', 'rejected', 'withdrawn', 'accepted']), draw.one([undefined, 'No.'])]
      steps.push({ ask: (_ids, _seen, suggested) => ({ method: 'POST', url: '/api/proposals/settle', headers: json, body: JSON.stringify({ id: suggestion(suggested), result, reason }) }) })
    }
    // What it says about a note is about that note: agreed to as it stands, or not quite.
    if (draw.is(0.1)) {
      const at = steps.findIndex((step) => step.by === 'asking' && draw.is(0.5))
      const step = steps[at]
      const nth = steps.slice(0, at).filter(({ by }) => by === 'asking').length
      if (step) {
        steps.push({
          ask: (ids, seen, suggested) => {
            const { 'x-spacelink-actor': _actor, ...same } = step.ask(ids, seen, suggested).headers ?? {}
            return { ...step.ask(ids, seen, suggested), headers: { ...same, ...headers, 'x-spacelink-proposal': suggested[nth] } }
          },
        })
      }
    }
  }
  steps.push(...['/api/files', '/api/bundle', '/api/history?limit=500', '/api/proposals?limit=500'].map((url) => ({ ask: () => ({ method: 'GET', url, headers: asApp ? { 'x-spacelink-actor': `app-${seed}` } : {} }) })))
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
        .replace(/"(time|until|mtime|settledAt)":\d+/g, '"$1":0')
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
    const entries = [
      { id: 'free', kind: 'app', name: 'free', access: [{ folder: '', access: 'write' }] },
      { id: 'asking', kind: 'app', name: 'asking', access: [{ folder: '', access: 'propose' }] },
    ]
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
    /** The id of each suggestion of the other AI. @type {string[]} */
    const suggested = []
    /** The last of them that is not hidden: an id has the time in it, so a page before it is one before that. */
    let seen = '0mk3x9r00-11ffab09'
    for (const { by, hidden, ask } of steps) {
      if (hidden && twin === 'without') {
        ;(by === 'asking' ? suggested : ids).push('0mk3x9r00-11ffab09')
        continue
      }
      const asked = ask(ids, seen, suggested)
      const answer = await send(server, by ? owner : token, asked)
      if (by === 'asking') {
        // Somebody may have taken the note away by now, in both alike.
        suggested.push(JSON.parse(answer.body).proposal?.id ?? '0mk3x9r00-11ffab09')
        continue
      }
      if (by) {
        if (answer.status !== 200) throw new Error(`the owner was told ${answer.status}: ${answer.body}`)
        ids.push(JSON.parse((await send(server, owner, { method: 'GET', url: '/api/history?limit=1' })).body).entries[0].id)
        if (!hidden) seen = ids[ids.length - 1]
        continue
      }
      const { 'x-spacelink-undo': _undo, 'x-spacelink-restore': _restore, 'x-spacelink-proposal': _proposal, ...headers } = asked.headers ?? {}
      const url = asked.url.replace(/(id|before)=[0-9a-z]{9}-[0-9a-f]{8}/, '$1=<id>')
      const body = (asked.body ?? '').replace(/"[0-9a-z]{9}-[0-9a-f]{8}"/, '"<id>"')
      said.push({ asked: `${asked.method} ${url} ${JSON.stringify(headers)} ${body}`, answer: { ...answer, body: timeless(answer.body) } })
    }
    // What the last change has to say, and what the watch may have seen of it.
    await sleep(120)
    const told = stream.blocks.filter((block) => !/^(event: ping|: )/.test(block)).map((block) => timeless(Buffer.from(block).toString('latin1')))
    await stream.close()
    return { said, told: told.sort() }
  }

  /** Whether what was answered names a task that is hidden: its twin would name it too. @param {number} seed @param {Awaited<ReturnType<typeof played>>} round */
  function tasksIn(seed, { said, told }) {
    const { isHidden } = drawn(seed)
    const named = [...said.map(({ answer }) => answer.body), ...told].flatMap((text) => [...text.matchAll(/"task":("(?:[^"\\]|\\.)*")/g)].map(([, task]) => JSON.parse(task)))
    return named.filter(isHidden)
  }

  it.each(rounds)('round %i tells nothing of what is hidden', { timeout: 60_000 }, async (seed) => {
    /** @type {Awaited<ReturnType<typeof played>> | null} */
    let first = null
    for (const [program] of PROGRAMS.entries()) {
      const [here, twin] = await Promise.all([played(seed, program, 'with'), played(seed, program, 'without')])
      expect(here).toEqual(twin)
      expect(tasksIn(seed, here), 'tasks somebody may not read').toEqual([])
      if (first) expect(here).toEqual(first)
      first ??= here
    }
  })
})

describe('whatever moves in and out of what somebody may see', () => {
  const SEEN = ['', 'Work', 'Home', 'Private/Shared']
  const UNSEEN = ['Private', 'Work/Pay', 'Private/Deep']
  const RULES = [{ folder: '', access: 'write' }, { folder: 'Private', access: 'none' }, { folder: 'Private/Shared', access: 'read' }, { folder: 'Work/Pay', access: 'none' }]

  it.each(all.filter((_, index) => index % 4 === 0))('round %i tells of a note what every name it has had since lets them see', { timeout: 60_000 }, async (seed) => {
    const answers = []
    for (const command of PROGRAMS) {
      const draw = chance(seed)
      const vault = await vaultWith({})
      try {
        const rina = keyFor(vault, 'person', 'rina', undefined, { access: RULES })
        await writeKeys(vault, [rina.entry])
        const server = await vault.open({ command })
        const [me, ai, caller] = [owner(server), app(server, AI), as(server, rina.token)]
        /** The notes there have been: what each is called now, or nothing when it is gone, and which entries are about it. */
        const notes = /** @type {{ path: string | null, entries: { index: number, names: string[] }[] }[]} */ ([])
        const free = () => {
          for (;;) {
            const folder = draw.one(draw.is(0.6) ? SEEN : UNSEEN)
            const path = `${folder && `${folder}/`}${draw.one(['A.md', 'B.md', 'C.md'])}`
            if (!notes.some((note) => note.path === path)) return path
          }
        }
        for (let index = 0; index < 45; index += 1) {
          const there = notes.filter(({ path }) => path !== null)
          const note = there.length > 0 && !(there.length < 6 && draw.is(0.25)) ? draw.one(there) : null
          let answer
          if (!note) {
            const path = free()
            answer = await ai.put(path, `quagga ${index}\n`)
            notes.push({ path, entries: [{ index, names: [path] }] })
          } else {
            const path = String(note.path)
            const names = [path]
            const what = draw.below(10)
            if (what < 4) answer = await ai.put(path, `quagga ${index}\n`)
            else if (what < 9) {
              const to = free()
              names.push(to)
              answer = await ai.rename(path, to)
              note.path = to
            } else {
              answer = await ai.remove(path)
              note.path = null
            }
            note.entries.push({ index, names })
          }
          if (answer.status !== 200) throw new Error(`step ${index} was answered ${answer.status}: ${await answer.text()}`)
        }
        const mine = (await me.history()).reverse()
        expect(mine).toHaveLength(45)
        const may = notes.flatMap(({ entries }) => entries
          .filter((_, at) => entries.slice(at).every(({ names }) => names.every((path) => can(RULES, 'person', path, 'read'))))
          .map(({ index }) => index)).sort((a, b) => a - b)
        const theirs = (await caller.history()).reverse()
        expect(theirs.map(({ id }) => mine.findIndex((entry) => entry.id === id))).toEqual(may)
        for (const [index, { id, action }] of mine.entries()) {
          const { status } = await caller.text(id, action === 'remove' ? 'before' : 'after')
          expect(status, `the text of ${index}`).toBe(may.includes(index) ? 200 : 404)
        }
        answers.push(may)
      } finally {
        await vault.close()
      }
    }
    expect(answers.every((one) => JSON.stringify(one) === JSON.stringify(answers[0]))).toBe(true)
  })
})
