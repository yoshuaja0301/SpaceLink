// @vitest-environment node
/** The keys file as the server and its commands use it. How a key works is in `access.test.mjs`. */
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { addAccount, sessionId, setAccess } from './accounts.mjs'
import { createKeys, isKey, KEYS_OFF, KeysError, NobodyError, wholeList } from './keys.mjs'

/** @type {string} */
let home
/** @type {string} */
let file
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'spacelink-keys-'))
  file = join(home, 'pc', 'keys.json')
  await mkdir(join(home, 'pc'))
})
afterEach(() => rm(home, { recursive: true, force: true }))

const READ = [{ folder: '', access: 'read' }]
const inFile = async () => JSON.parse(await readFile(file, 'utf8'))
const token = (/** @type {string} */ letter) => `slk_${letter.repeat(43)}`
/** @param {any[]} keys */
const put = (...keys) => writeFile(file, JSON.stringify({ version: 1, keys }))
const entry = (/** @type {any} */ more) => ({ id: 'a', kind: 'ai', name: 'A', hash: sessionId(token('a')), vault: '/notes', access: READ, ...more })

it('makes a key that is found again, and keeps only its hash', async () => {
  const keys = createKeys(file)
  const { key, token: made } = await keys.add({ kind: 'person', name: ' Rina\u0007 ', vault: home, access: [{ folder: 'Private', access: 'none' }] })
  expect(isKey(made)).toBe(true)
  expect(key).toEqual({
    id: 'rina', kind: 'person', name: 'Rina', vault: home, createdAt: expect.any(Number),
    access: [{ folder: '', access: 'write' }, { folder: 'Private', access: 'none' }],
  })
  expect(await keys.find(made)).toEqual(key)
  expect(await readFile(file, 'utf8')).not.toContain(made.slice(4))
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  // No lock and no half-written file is left behind.
  expect(await readdir(join(home, 'pc'))).toEqual(['keys.json'])

  await keys.remove('RINA')
  expect(await keys.find(made)).toBeNull()
  expect(await inFile()).toEqual({ version: 1, keys: [] })
})

it('looks for nothing that is no key, also when the file cannot be read', async () => {
  await writeFile(file, 'no JSON')
  const keys = createKeys(file)
  for (const other of ['', 'slk_', 'slk_short', `${token('a')}a`, `SLK_${'a'.repeat(43)}`, 'a'.repeat(43), ` ${token('a')}`]) {
    expect(await keys.find(other), other).toBeNull()
  }
  await expect(keys.find(token('a'))).rejects.toThrow(KeysError)
})

describe('a file that was edited by hand', () => {
  it.each([
    ['is of a kind nobody knows', { kind: 'robot' }],
    ['is the rules of an app', { kind: 'app' }],
    ['has no folder', { vault: undefined }],
    ['has an empty folder', { vault: '' }],
    ['has no id', { id: undefined }],
    ['has an id that is no text', { id: 7 }],
    ['has no hash', { hash: undefined }],
  ])('lets nobody in with a key that %s', async (_name, more) => {
    await put(entry(more))
    expect(await createKeys(file).find(token('a'))).toBeNull()
  })

  it('gives an AI without a list nothing, and a person everything', async () => {
    await put(entry({ access: undefined }), entry({ id: 'p', kind: 'person', hash: sessionId(token('p')), access: null }))
    const keys = createKeys(file)
    expect((await keys.find(token('a')))?.access).toEqual([])
    expect((await keys.find(token('p')))?.access).toBeNull()
  })

  it('holds an app that is in it twice to both, until it is given other rules', async () => {
    const app = (/** @type {any[]} */ access) => ({ id: 'codex', kind: 'app', name: 'Codex', access })
    await put(app([...READ, { folder: 'Private', access: 'none' }]), entry({}), app([{ folder: '', access: 'write' }]))
    const keys = createKeys(file)
    expect(await keys.appRules('codex')).toEqual([{ folder: '', access: 'read' }, { folder: 'Private', access: 'none' }])
    await keys.setAccess('codex', READ)
    expect((await inFile()).keys.map((/** @type {any} */ { id }) => id)).toEqual(['codex', 'a'])
    expect(await keys.appRules('codex')).toEqual(READ)
  })

  it('is an error, and is left alone, when it is no list of keys', async () => {
    for (const spoiled of ['', ' ', '{', '[]', '"x"', 'null', '{}', '{"keys":null}', '{"keys":{}}']) {
      await writeFile(file, spoiled)
      const keys = createKeys(file)
      const said = `${file} is not valid JSON. Move it aside to start over, or repair it — it holds every key.`
      for (const asked of [() => keys.list(), () => keys.said(), () => keys.appRules('codex'), () => keys.remove('a'), () => keys.add({ kind: 'ai', name: 'B', vault: home, access: READ })]) {
        const error = await asked().catch((/** @type {unknown} */ thrown) => thrown)
        expect(error, spoiled).toMatchObject({ reason: said, status: 500 })
        // Whoever asks from afar is not told where it is.
        expect(error).toHaveProperty('message', expect.stringMatching(/^The keys and rules of this server could not be read\./))
      }
      expect(await readFile(file, 'utf8')).toBe(spoiled)
    }
    await rm(file)
    await mkdir(file)
    await expect(createKeys(file).list()).rejects.toMatchObject({ reason: `${file} is a folder, not a file. --keys wants the file the keys live in.` })
  })
})

it('says what is written of folders for everybody, also for kinds a newer version made', async () => {
  const hides = [{ folder: 'Private', access: 'none' }]
  await put(entry({}), entry({ kind: 'person', access: null }), { kind: 'server', access: hides }, entry({ hash: undefined, access: 'odd' }), null, 7, { kind: 'app' })
  const keys = createKeys(file)
  expect(await keys.said()).toEqual([
    { kind: 'ai', access: READ }, { kind: 'person', access: null }, { kind: 'server', access: hides }, { kind: 'ai', access: 'odd' },
    { kind: undefined, access: undefined }, { kind: undefined, access: undefined }, { kind: 'app', access: undefined },
  ])
  await put(entry({ access: hides }))
  expect(await keys.said()).toEqual([{ kind: 'ai', access: hides }])
  await rm(file)
  expect(await keys.said()).toEqual([])
})

it('has the rules of an app, or else those of any other', async () => {
  const keys = createKeys(file)
  expect(await keys.appRules('codex')).toBeNull()
  await keys.setAccess('*', [{ folder: 'Work', access: 'read' }])
  await keys.setAccess('codex', READ)
  expect(await keys.appRules('codex')).toEqual(READ)
  expect(await keys.appRules('ai-app')).toEqual([{ folder: '', access: 'none' }, { folder: 'Work', access: 'read' }])
  expect((await keys.list()).map(({ id, name }) => [id, name])).toEqual([['*', 'Any other AI app'], ['codex', 'ChatGPT Codex']])
  await expect(keys.setAccess('nobody', READ)).rejects.toThrow(NobodyError)
  expect((await keys.remove('codex')).kind).toBe('app')
  expect(await keys.appRules('codex')).toEqual(await keys.appRules('ai-app'))
})

describe('since when a folder may be read', () => {
  const TEAM = (/** @type {string} */ access) => [{ folder: '', access: 'read' }, { folder: 'Team', access }]
  const THEN = 1_782_200_000_000
  const opened = async () => (await inFile()).keys.map((/** @type {any} */ one) => one.opened)

  it('is written down as the rules of a key are replaced, and is no news to who reads them', async () => {
    const keys = createKeys(file)
    await keys.add({ kind: 'ai', name: 'A', vault: home, access: TEAM('none') })
    expect((await inFile()).keys[0]).not.toHaveProperty('opened')
    const before = Date.now()
    expect(await keys.setAccess('a', TEAM('read'))).not.toHaveProperty('opened')
    const [said] = await opened()
    expect(said).toEqual({ Team: expect.any(Number) })
    expect(said.Team).toBeGreaterThanOrEqual(before)
    await keys.setAccess('a', TEAM('write'))
    expect(await opened()).toEqual([said])
    await keys.setAccess('a', TEAM('none'))
    expect((await inFile()).keys[0]).not.toHaveProperty('opened')
  })

  it('goes for an app by what it was held to until now: what is for all of them, or nothing', async () => {
    await put({ id: '*', kind: 'app', name: 'Any other AI app', access: [...TEAM('none'), { folder: 'Old', access: 'read' }], opened: { Old: THEN } })
    const keys = createKeys(file)
    await keys.setAccess('codex', READ)
    expect(await opened()).toEqual([{ Old: THEN }, { Old: THEN, Team: expect.any(Number) }])
    await keys.remove('*')
    await keys.setAccess('cursor', TEAM('none'))
    await keys.setAccess('claude-code', READ)
    expect((await opened()).slice(1)).toEqual([undefined, undefined])
  })

  it('counts an app that is in the file twice as held to both', async () => {
    const app = (/** @type {any} */ more) => ({ id: 'codex', kind: 'app', name: 'Codex', ...more })
    await put(app({ access: READ, opened: { Work: THEN } }), app({ access: TEAM('none'), opened: { Other: 5 } }))
    await createKeys(file).setAccess('codex', READ)
    expect(await opened()).toEqual([{ Team: expect.any(Number), Work: THEN }])
  })

  it('is written down for an account as well', async () => {
    const accounts = join(home, 'pc', 'accounts.json')
    const account = async () => JSON.parse(await readFile(accounts, 'utf8')).accounts[0]
    await mkdir(join(home, 'Notes'))
    await addAccount({ file: accounts, email: 'rina@example.com', password: 'long enough for one', vault: join(home, 'Notes') })
    const give = (/** @type {any[]} */ access) => setAccess({ file: accounts, email: 'rina@example.com', access })
    await give(TEAM('none'))
    expect(await account()).not.toHaveProperty('opened')
    await give(TEAM('read'))
    expect((await account()).access).toEqual(TEAM('read'))
    expect((await account()).opened).toEqual({ Team: expect.any(Number) })
  })
})

it('sees a file that was replaced, also in the same moment and of the same size', async () => {
  await put(entry({ access: READ }))
  const at = new Date(1_700_000_000_000)
  await utimes(file, at, at)
  const keys = createKeys(file)
  expect((await keys.find(token('a')))?.access).toEqual(READ)
  // As every write does it: a new file in the place of the old one.
  const other = `${file}.other`
  await writeFile(other, JSON.stringify({ version: 1, keys: [entry({ access: [{ folder: '', access: 'none' }] })] }))
  await utimes(other, at, at)
  const { rename } = await import('node:fs/promises')
  await rename(other, file)
  expect((await keys.find(token('a')))?.access).toEqual([{ folder: '', access: 'none' }])
})

it('means the key where an app has the same id, and asks when two are called the same', async () => {
  await put(
    { id: 'claude-code', kind: 'app', name: 'Claude Code', access: READ },
    entry({ id: 'claude-code', name: 'Claude Code' }),
    entry({ id: 'two', name: 'Twin' }),
    entry({ id: 'three', name: 'TWIN' }),
  )
  const keys = createKeys(file)
  await expect(keys.setAccess('twin', READ)).rejects.toThrow('More than one entry is called "twin". Use its id: two, three.')
  expect((await keys.setAccess('claude-code', READ)).kind).toBe('ai')
  expect((await keys.remove('claude code')).kind).toBe('ai')
  expect((await keys.remove('claude code')).kind).toBe('app')
})

it('gives an id that can be sent, whatever the name', async () => {
  const keys = createKeys(file)
  const made = []
  for (const name of ['x'.repeat(39) + ' y', 'x'.repeat(60), 'Клод', '鍵', '-- a --', 'A']) made.push((await keys.add({ kind: 'ai', name, vault: home, access: READ })).key.id)
  expect(made).toEqual(['x'.repeat(39), 'x'.repeat(40), 'key-1', 'key-2', 'a', 'a-2'])
  await expect(keys.add({ kind: 'person', name: 'КЛОД', vault: home, access: READ })).rejects.toThrow('"КЛОД" already has a key. Remove it first, or choose another name.')
  await expect(keys.add({ kind: 'person', name: '\u0007 ', vault: home, access: READ })).rejects.toThrow('A key needs a name.')
  await expect(keys.add({ kind: 'ai', name: 'B', vault: home, access: [{ folder: 'Work', access: 'hide' }] })).rejects.toThrow(
    '"Work=hide" is not a rule. Use none, read, propose or write, for example Private=none.',
  )
})

it('lets an AI suggest changes, and nobody else', async () => {
  const propose = [{ folder: '', access: 'propose' }]
  await put({ id: 'codex', kind: 'app', name: 'ChatGPT Codex', access: READ })
  const keys = createKeys(file)
  expect((await keys.add({ kind: 'ai', name: 'Claude', vault: home, access: propose })).key.access).toEqual(propose)
  expect((await keys.setAccess('codex', propose)).access).toEqual(propose)
  expect((await keys.setAccess('cursor', [{ folder: 'Work', access: 'propose' }])).access).toEqual([
    { folder: '', access: 'none' },
    { folder: 'Work', access: 'propose' },
  ])
  const refused = 'Only an AI can suggest changes. Give Rina read or write.'
  await expect(keys.add({ kind: 'person', name: ' Rina ', vault: home, access: propose })).rejects.toThrow(refused)
  await keys.add({ kind: 'person', name: 'Rina', vault: home, access: READ })
  await expect(keys.setAccess('rina', [...READ, { folder: 'Work', access: 'propose' }])).rejects.toThrow(refused)
  expect((await keys.list()).find(({ id }) => id === 'rina')?.access).toEqual(READ)
  expect(() => wholeList(propose, 'account', 'you@example.com')).toThrow('Only an AI can suggest changes. Give you@example.com read or write.')
})

it('has nobody, and keeps nothing, when keys are off', async () => {
  const keys = createKeys(null)
  expect([await keys.list(), await keys.said(), await keys.find(token('a')), await keys.appRules('codex')]).toEqual([[], [], null, null])
  await expect(keys.add({ kind: 'ai', name: 'A', vault: home, access: READ })).rejects.toThrow(KEYS_OFF)
  await expect(keys.remove('a')).rejects.toThrow(KEYS_OFF)
  await expect(keys.setAccess('a', READ)).rejects.toThrow(NobodyError)
})
