// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ACCOUNTS_FILE, HELP, loadOrCreateDevice, MEANING_DIRECTORY, parseArgs } from './config.mjs'

describe('the name of this PC', () => {
  /** @type {string} */
  let folder
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'spacelink-device-'))
  })
  afterEach(() => rm(folder, { recursive: true, force: true }))

  it('is made once and kept, also by many who start at the same moment', async () => {
    const names = await Promise.all(Array.from({ length: 20 }, () => loadOrCreateDevice(folder)))
    expect(names[0]).toMatch(/^[0-9a-f]{8}$/)
    expect(new Set([...names, await loadOrCreateDevice(folder)]).size).toBe(1)
    expect(await readdir(folder)).toEqual(['device'])
    expect(await readFile(join(folder, 'device'), 'utf8')).toBe(`${names[0]}\n`)
    if (process.platform !== 'win32') expect((await stat(join(folder, 'device'))).mode & 0o777).toBe(0o600)
  })

  it('takes the place of something that is no name', async () => {
    await writeFile(join(folder, 'device'), '../../etc')
    const made = await loadOrCreateDevice(folder)
    expect(made).toMatch(/^[0-9a-f]{8}$/)
    expect(await loadOrCreateDevice(folder)).toBe(made)
  })

  it('is left to each process where it cannot be kept, and no folder is made for it', async () => {
    expect(await loadOrCreateDevice(join(folder, 'away', 'drive'))).toBeNull()
    expect(await readdir(folder)).toEqual([])
    await mkdir(join(folder, 'device'))
    expect(await loadOrCreateDevice(folder)).toBeNull()
    expect(await readdir(folder)).toEqual(['device'])
  })
})

describe('how long history is kept', () => {
  it('is 90 days and 1000 MB, or what was asked for', () => {
    expect(parseArgs([])).toMatchObject({ historyDays: 90, historySize: 1000 })
    expect(parseArgs(['--history-days', '1', '--history-size', '100000'])).toMatchObject({ historyDays: 1, historySize: 100_000 })
    expect(HELP).toContain('  --history-days <n>      How long old versions are kept, 1 to 3650 (default 90).\n')
  })

  it.each(['0', '3651', 'abc', '1.5', '1e2', '-1', ''])('is not %j days', (typed) => {
    expect(() => parseArgs(['--history-days', typed])).toThrow(`--history-days must be a number from 1 to 3650, not "${typed}".`)
  })

  it('takes no less than 10 MB', () => {
    expect(() => parseArgs(['--history-size', '9'])).toThrow('--history-size must be a number from 10 to 100000, not "9".')
  })
})

describe('the language model', () => {
  it('is fetched or deleted by a command, and by nothing else', () => {
    expect(parseArgs(['--vault', 'Notes'])).toMatchObject({ getMeaning: false, removeMeaning: false })
    expect(parseArgs(['--get-meaning'])).toMatchObject({ getMeaning: true, removeMeaning: false })
    expect(parseArgs(['--remove-meaning'])).toMatchObject({ getMeaning: false, removeMeaning: true })
  })

  it('lives beside the accounts of this PC', () => {
    expect(MEANING_DIRECTORY).toBe(join(dirname(ACCOUNTS_FILE), 'meaning'))
  })
})

describe('the connected AI models', () => {
  it('are listed or taken away by a command, and by nothing else', () => {
    expect(parseArgs(['--vault', 'Notes'])).toMatchObject({ models: false, removeModels: false })
    expect(parseArgs(['--models'])).toMatchObject({ models: true, removeModels: false })
    expect(parseArgs(['--remove-models'])).toMatchObject({ models: false, removeModels: true })
    expect(HELP).toContain('  --models                List the connected models. Keys are never shown.\n  --remove-models         Disconnect all of them and delete their keys.\n')
  })
})

describe('the rules in a command', () => {
  const rulesOf = (/** @type {string[]} */ ...typed) => parseArgs(['--add-ai', 'Claude', ...typed.flatMap((one) => ['--access', one])]).access

  it('are read a folder at a time, and split at the last sign', () => {
    expect(rulesOf('read', 'Private=none', 'a=b=write', ' \\Work\\Pay\\ = read ', 'Deep//er/=none', '=none', '/=read', 'Work=propose')).toEqual([
      { folder: '', access: 'read' },
      { folder: 'Private', access: 'none' },
      { folder: 'a=b', access: 'write' },
      { folder: 'Work/Pay', access: 'read' },
      { folder: 'Deep/er', access: 'none' },
      { folder: '', access: 'none' },
      { folder: '', access: 'read' },
      { folder: 'Work', access: 'propose' },
    ])
  })

  it.each(['', 'Private', 'Private=', 'Private=None', 'suggest', 'Work=Propose', 'Work=toString', '../Other=none', 'Work/../..=none', './Work=none', '. .=none'])(
    'are refused as they were typed: %j',
    (typed) => {
      expect(() => rulesOf(typed)).toThrow(`"${typed}" is not a rule. Use none, read, propose or write, for example Private=none.`)
    },
  )

  it('are refused where they would be passed over', () => {
    for (const others of [[], ['--list-keys'], ['--remove-key', 'Claude'], ['--add-account', 'you@example.com']]) {
      expect(() => parseArgs([...others, '--access', 'Private=none'])).toThrow('--access goes with --add-ai, --add-person or --set-access.')
    }
  })

  it('come with a file, which can be none', () => {
    expect(parseArgs([]).keys).toBeNull()
    expect(parseArgs(['--keys', '']).keys).toBe('')
  })
})
