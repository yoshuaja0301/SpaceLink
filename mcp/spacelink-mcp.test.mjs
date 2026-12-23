// @vitest-environment node
/**
 * The standalone MCP server, run as an assistant app runs it, against a real
 * sync server: what it may never do is replace text nobody showed it.
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { startServer } from '../server/testing/serverUnderTest.mjs'

const PROGRAM = fileURLToPath(new URL('./spacelink-mcp.mjs', import.meta.url))
const TOKEN = 'a-token-that-is-long-enough-0123456789'

let home, vault, server, program, call, ask

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'spacelink-mcp-'))
  vault = join(home, 'vault')
  await mkdir(vault)
  await mkdir(join(home, '.spacelink'))
  server = await startServer({ vault, token: TOKEN })
  await writeFile(join(home, '.spacelink', 'runtime.json'), JSON.stringify({ url: server.base, token: TOKEN, vault }))
  run()
})

/** Runs the program with these words, as the app that has just started it. */
function run(...words) {
  program?.kill()
  program = spawn(process.execPath, [PROGRAM, ...words], { env: { ...process.env, HOME: home, USERPROFILE: home } })
  const lines = createInterface({ input: program.stdout })[Symbol.asyncIterator]()
  let id = 0
  ask = async (method, params) => {
    program.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`)
    const { value } = await lines.next()
    return JSON.parse(value).result
  }
  call = async (name, args) => {
    const result = await ask('tools/call', { name, arguments: args })
    return { text: result.content[0].text, failed: Boolean(result.isError) }
  }
}

afterEach(async () => {
  program.kill()
  await server.stop()
  await rm(home, { recursive: true, force: true })
})

const note = (path) => readFile(join(vault, path), 'utf8')

it('replaces a note only over the version it was read in', async () => {
  await writeFile(join(vault, 'Plan.md'), 'first\n')
  const unread = await call('write_note', { path: 'Plan.md', content: 'mine\n' })
  expect(unread).toMatchObject({ failed: true, text: expect.stringContaining('already exists') })
  await call('search_notes', { query: 'first' })
  expect((await call('write_note', { path: 'Plan.md', content: 'mine\n' })).failed).toBe(true)

  expect((await call('read_note', { path: 'Plan.md' })).text).toBe('first\n')
  await writeFile(join(vault, 'Plan.md'), 'first\nadded by the reader\n')
  const stale = await call('write_note', { path: 'Plan.md', content: 'mine\n' })
  expect(stale).toMatchObject({ failed: true, text: expect.stringContaining('has changed since you read it') })
  expect(await note('Plan.md')).toBe('first\nadded by the reader\n')

  await call('read_note', { path: 'Plan.md' })
  expect((await call('write_note', { path: 'Plan.md', content: 'second\n' })).failed).toBe(false)
  expect((await call('write_note', { path: 'Plan.md', content: 'third\n' })).failed).toBe(false)
  expect(await note('Plan.md')).toBe('third\n')
  // The wrong name for an argument empties nothing.
  expect((await call('write_note', { path: 'Plan.md', text: 'x' })).text).toContain('`content` is missing')
  expect(await note('Plan.md')).toBe('third\n')
  expect((await call('write_note', { path: 'Plan.md', content: 'x', create_only: true })).failed).toBe(true)
  expect((await call('write_note', { path: 'New.md', content: 'new\n' })).failed).toBe(false)
})

it('writes a note again that is gone, once that is known', async () => {
  await writeFile(join(vault, 'Plan.md'), 'first\n')
  await call('read_note', { path: 'Plan.md' })
  await rm(join(vault, 'Plan.md'))
  expect((await call('write_note', { path: 'Plan.md', content: 'again\n' })).text).toContain('Read it again')
  expect((await call('read_note', { path: 'Plan.md' })).failed).toBe(true)
  expect((await call('write_note', { path: 'Plan.md', content: 'again\n' })).failed).toBe(false)
  expect(await note('Plan.md')).toBe('again\n')
})

it('says what to do when no server is found', async () => {
  await rm(join(home, '.spacelink'), { recursive: true })
  expect(await call('vault_info', {})).toMatchObject({ failed: true, text: expect.stringContaining('--print-ready') })
})

/**
 * Another program on the port a server used to have. It says yes to everything,
 * and keeps what it was sent.
 */
async function stranger(answers = {}, refusal = null) {
  const heard = []
  const listener = createServer((request, response) => {
    const { method, url, headers } = request
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      heard.push({ method, path: url.split('?')[0], authorization: headers.authorization, headers, body })
      const refused = refusal && method === 'PUT'
      response.writeHead(refused ? refusal.status : 200, { 'content-type': 'application/json' })
      response.end(refused ? refusal.answer : JSON.stringify(answers[url] ?? { files: [] }))
    })
  })
  await new Promise((listening) => listener.listen(0, '127.0.0.1', listening))
  return {
    url: `http://127.0.0.1:${listener.address().port}/`,
    heard,
    stop: () => {
      listener.closeAllConnections()
      return new Promise((closed) => listener.close(closed))
    },
  }
}

const discovery = (content) => writeFile(join(home, '.spacelink', 'runtime.json'), JSON.stringify(content))

/** The id of a process that has just ended. */
async function endedPid() {
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise((ended) => child.once('exit', ended))
  return child.pid
}

it('sends neither the token nor a note to another program that took the port', async () => {
  const other = await stranger()
  try {
    await discovery({ url: other.url, token: TOKEN, vault })
    for (const [name, args] of [
      ['list_notes', {}],
      ['write_note', { path: 'Secret.md', content: 'a secret\n' }],
    ]) {
      expect(await call(name, args)).toMatchObject({ failed: true, text: expect.stringContaining('No SpaceLink server was found') })
    }
    expect(other.heard.map((request) => request.path)).toEqual(['/api/health', '/api/health'])
    expect(JSON.stringify(other.heard)).not.toContain(TOKEN)
    expect(JSON.stringify(other.heard)).not.toContain('a secret')
  } finally {
    await other.stop()
  }
})

it('skips the file of a server that is gone, even when a SpaceLink server answers there', async () => {
  // Another one, started on the same port and over another folder: the vault
  // the file names is not the one a note would land in.
  await discovery({ url: server.base, token: TOKEN, vault, pid: await endedPid() })
  for (const [name, args] of [
    ['vault_info', {}],
    ['write_note', { path: 'Diary.md', content: 'x\n' }],
  ]) {
    expect(await call(name, args)).toMatchObject({ failed: true, text: expect.stringContaining('No SpaceLink server was found') })
  }
  await expect(note('Diary.md')).rejects.toThrow('ENOENT')

  await discovery({ url: server.base, token: TOKEN, vault, pid: process.pid })
  expect((await call('vault_info', {})).text).toContain(`Vault: ${vault}`)
})

it('does not call a note written when the answer names no hash', async () => {
  const other = await stranger({ '/api/health': { ok: true, service: 'spacelink' } })
  try {
    await discovery({ url: other.url, token: TOKEN, vault })
    const written = await call('write_note', { path: 'Plan.md', content: 'mine\n' })
    expect(written).toMatchObject({ failed: true, text: expect.stringContaining('did not confirm that it wrote Plan.md') })
  } finally {
    await other.stop()
  }
})

it('imports beside the notes that are there, never over them', async () => {
  const source = join(home, 'outside')
  await mkdir(source)
  await writeFile(join(source, 'a.md'), 'theirs\n')
  await writeFile(join(source, 'b.txt'), 'text\n')
  await writeFile(join(source, 'c.txt'), Buffer.from('caf\xe9', 'latin1'))
  await mkdir(join(vault, 'outside'))
  await writeFile(join(vault, 'outside', 'a.md'), 'the reader wrote this\n')
  const done = await call('import_path', { source })
  expect(done.text).toContain('a.md (the vault has another note there)')
  expect(await note('outside/a.md')).toBe('the reader wrote this\n')
  expect(await note('outside/b.txt.md')).toBe('text\n')
  expect(done.text).toContain('c.txt (not UTF-8 text)')
})

it('leaves a note alone that is not UTF-8', async () => {
  const bytes = Buffer.from('caf\xe9 zebra', 'latin1')
  await writeFile(join(vault, 'Old.md'), bytes)
  expect(await call('read_note', { path: 'Old.md' })).toMatchObject({ failed: true, text: expect.stringContaining('UTF-8') })
  expect((await call('write_note', { path: 'Old.md', content: 'x' })).failed).toBe(true)
  expect(await readFile(join(vault, 'Old.md'))).toEqual(bytes)
  expect((await call('search_notes', { query: 'zebra' })).text).toContain('Old.md')
})

/** The entries of the history, as they stand in the vault. */
async function history() {
  const folder = join(vault, '.spacelink', 'history')
  const logs = (await readdir(folder)).filter((name) => name.endsWith('.ndjson'))
  const texts = await Promise.all(logs.map((name) => readFile(join(folder, name), 'utf8')))
  return texts.flatMap((text) => text.split('\n').filter(Boolean)).map((line) => JSON.parse(line))
}

it('changes notes under the name of the app that runs it', async () => {
  const runs = [
    [[], 'claude-code', 'claude-code', 'Claude Code'],
    [['--app', 'claude-desktop'], 'claude-ai', 'claude-desktop', 'Claude'],
    [['--app=My Bot'], '', 'my-bot', 'My Bot'],
    [[], 'Op\u{e9}n Bot-mcp-client', 'op-n-bot', 'Op\u{e9}n Bot'],
    [[], null, 'ai-app', 'An AI app'],
  ]
  for (const [index, [words, name]] of runs.entries()) {
    run(...words)
    if (name !== null) await ask('initialize', { protocolVersion: '2025-06-18', clientInfo: { name, version: '1' } })
    expect((await call('write_note', { path: `${index}.md`, content: 'one\n' })).failed).toBe(false)
    expect((await call('write_note', { path: `${index}.md`, content: 'two\n' })).failed).toBe(false)
  }
  const entries = await history()
  expect(entries).toHaveLength(runs.length * 2)
  for (const [index, [, , id, name]] of runs.entries()) {
    const [first, second] = entries.filter((entry) => entry.path === `${index}.md`)
    expect(first.actor).toMatchObject({ kind: 'ai', id, name })
    expect(second).toMatchObject({ actor: first.actor, session: first.session })
  }
  expect(new Set(entries.map((entry) => entry.session)).size).toBe(runs.length)
})

it('says who asks with every request but the one without the token', async () => {
  const other = await stranger({ '/api/health': { ok: true, service: 'spacelink' } })
  try {
    await discovery({ url: other.url, token: TOKEN, vault })
    await call('list_notes', {})
    await call('read_note', { path: 'Plan.md' })
    await call('write_note', { path: 'Plan.md', content: 'mine\n' })
    const [health, asked] = [true, false].map((is) => other.heard.filter(({ path }) => (path === '/api/health') === is))
    expect(asked).toHaveLength(3)
    for (const { headers } of asked) expect(headers).toMatchObject({ 'x-spacelink-actor': 'ai-app', 'x-spacelink-actor-name': 'An%20AI%20app' })
    expect(health.every(({ headers }) => !Object.keys(headers).some((name) => name.startsWith('x-spacelink')))).toBe(true)
  } finally {
    await other.stop()
  }
})

it.each([
  [503, 'The change was not saved, because its history could not be kept. (ENOSPC)'],
  [413, '"film.mp4" is too big to keep a copy of, so an AI cannot change or delete it.'],
  [403, 'You are not allowed to change "Plan.md".'],
])('passes the words of a refusal on, and does not try again (%i)', async (status, error) => {
  const other = await stranger({ '/api/health': { ok: true, service: 'spacelink' } }, { status, answer: JSON.stringify({ error }) })
  try {
    await discovery({ url: other.url, token: TOKEN, vault })
    expect(await call('write_note', { path: 'Plan.md', content: 'mine\n' })).toEqual({ failed: true, text: `Error: ${error}` })
    expect(other.heard.filter(({ method }) => method === 'PUT')).toHaveLength(1)
  } finally {
    await other.stop()
  }
})
