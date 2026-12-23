// @vitest-environment node
/**
 * The standalone MCP server, run as an assistant app runs it, against a real
 * sync server: what it may never do is replace text nobody showed it.
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { startServer } from '../server/testing/serverUnderTest.mjs'

const PROGRAM = fileURLToPath(new URL('./spacelink-mcp.mjs', import.meta.url))
const TOKEN = 'a-token-that-is-long-enough-0123456789'

let home, vault, server, program, call

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'spacelink-mcp-'))
  vault = join(home, 'vault')
  await mkdir(vault)
  await mkdir(join(home, '.spacelink'))
  server = await startServer({ vault, token: TOKEN })
  await writeFile(join(home, '.spacelink', 'runtime.json'), JSON.stringify({ url: server.base, token: TOKEN, vault }))
  program = spawn(process.execPath, [PROGRAM], { env: { ...process.env, HOME: home, USERPROFILE: home } })
  const lines = createInterface({ input: program.stdout })[Symbol.asyncIterator]()
  let id = 0
  call = async (name, args) => {
    program.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })}\n`)
    const { value } = await lines.next()
    const { result } = JSON.parse(value)
    return { text: result.content[0].text, failed: Boolean(result.isError) }
  }
})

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
