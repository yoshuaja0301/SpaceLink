/// <reference types="node" />
/**
 * A sync server on a folder of its own, for the tests of the history: what an
 * undo is checked against is what the server really does. An AI's changes come
 * in over HTTP, as its connector sends them; an outside editor's go to the disk.
 */
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// @ts-expect-error — plain JavaScript, typed by JSDoc rather than declarations
import { createSyncServer } from '../../../server/index.mjs'
import { createRemoteVault } from '../../core/vault/remoteVault'
import { useAppStore } from '../../state/store'
import type { VaultHistory } from '../../types'

const TOKEN = 'u'.repeat(43)

export interface TestServer {
  origin: string
  folder: string
  /** What an AI does. Throws when it is refused. */
  ai: {
    write(path: string, text: string | Uint8Array, name?: string): Promise<void>
    remove(path: string, name?: string): Promise<void>
    rename(from: string, to: string, name?: string): Promise<void>
  }
  /** Ask the server for something as the AI does; the answer, whatever it is. */
  request(path: string, init: RequestInit & { headers?: Record<string, string> }, name?: string): Promise<Response>
  /** Every file on the disk, without the server's own. */
  disk(): Promise<Record<string, string>>
  /** Open the vault in the store, as the app does. */
  open(): Promise<VaultHistory>
  close(): Promise<void>
}

/** `asks`: every AI app has to ask first outside of `Memory`, so what it does is kept as a suggestion, and that is no refusal. */
export async function startTestServer(files: Record<string, string | Uint8Array> = {}, { asks = false } = {}): Promise<TestServer> {
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-undo-'))
  const put = async (path: string, text: string | Uint8Array): Promise<void> => {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), text)
  }
  for (const [path, text] of Object.entries(files)) await put(path, text)

  const keys = asks ? await mkdtemp(join(tmpdir(), 'spacelink-keys-')) : null
  const keysFile = keys && join(keys, 'keys.json')
  if (keysFile) {
    const rule = { id: '*', kind: 'app', name: 'Any other', access: [{ folder: '', access: 'propose' }, { folder: 'Memory', access: 'write' }] }
    await writeFile(keysFile, JSON.stringify({ version: 1, keys: [rule] }), { mode: 0o600 })
  }
  const sync = createSyncServer({ vault: folder, token: TOKEN, distDir: join(folder, '__no_dist__'), keysFile })
  const listener: Server = createServer((request, response) => void sync.handle(request, response))
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', () => resolve()))
  const address = listener.address()
  const origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  const stop = new AbortController()
  await sync.startWatching(stop.signal)

  // What changes before the first look at a new vault is what it always was.
  for (let tries = 0; tries < 400; tries += 1) {
    const names = await readdir(join(folder, '.spacelink', 'history')).catch(() => [])
    if (names.some((name) => name.startsWith('known.'))) break
    await new Promise((done) => setTimeout(done, 10))
  }

  const request: TestServer['request'] = (path, init, name = 'Claude Code') =>
    fetch(origin + path, {
      ...init,
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'x-spacelink-client': `assistant-${name}`,
        'x-spacelink-actor': name.toLowerCase().replace(/ /g, '-'),
        'x-spacelink-actor-name': encodeURIComponent(name),
        'x-spacelink-session': 'talk-1',
        ...init.headers,
      },
    })
  const ask = async (path: string, init: RequestInit & { headers?: Record<string, string> }, name?: string): Promise<void> => {
    const response = await request(path, init, name)
    if (response.ok || (asks && response.status === 423)) return
    throw new Error(`${init.method} ${path}: ${response.status} ${await response.text()}`)
  }
  const fileAt = (path: string): string => `/api/file?path=${encodeURIComponent(path)}`

  return {
    origin,
    folder,
    request,
    ai: {
      // Without `if-match`: what an AI wrote over is the tests' affair, and not the server's.
      write: (path, text, name) => ask(fileAt(path), { method: 'PUT', body: text as BodyInit }, name),
      remove: (path, name) => ask(fileAt(path), { method: 'DELETE' }, name),
      rename: (from, to, name) =>
        ask('/api/rename', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from, to }) }, name),
    },
    async disk() {
      const found: Record<string, string> = {}
      for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name).slice(folder.length + 1)
        if (entry.isFile() && !path.startsWith('.spacelink')) found[path] = await readFile(join(folder, path), 'utf8')
      }
      return found
    },
    async open() {
      const adapter = await createRemoteVault({ url: origin, token: TOKEN })
      const failure = await useAppStore.getState().openVault(adapter)
      if (failure) throw failure
      return adapter.history!
    },
    async close() {
      stop.abort()
      listener.closeAllConnections()
      await new Promise<void>((resolve) => listener.close(() => resolve()))
      // What the last change left to write goes into the folder before the folder goes.
      await sync.closeHistory()
      for (const made of keys ? [folder, keys] : [folder]) await rm(made, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    },
  }
}
