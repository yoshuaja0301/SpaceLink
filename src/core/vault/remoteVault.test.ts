/// <reference types="node" />
/**
 * The sync client, against a real sync server.
 *
 * Node's types are pulled in for this file alone rather than for the whole app
 * project: the test starts a real HTTP server and writes real temporary
 * folders, but a component reaching for `process` should still be a type error.
 *
 * The server is started for real on a random port and given a real temporary
 * folder, so every assertion here is about bytes that actually reached disk.
 * The change stream is mostly driven by stand-ins, because jsdom has no
 * `EventSource`; live updates are exercised by the browser suite. One test
 * reads the real stream, through an `EventSource` built on `fetch`, to show
 * the heartbeat watchdog recovering a connection that froze.
 *
 * Every server comes from `server/testing/serverUnderTest.mjs`, so with
 * `SPACELINK_SERVER_CMD` set these run against another build of the server
 * as a program, rather than the Node one built in this process.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { connect as connectSocket, createServer as createSocketServer, type Socket } from 'node:net'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Blob as NodeBlob } from 'node:buffer'
import { join } from 'node:path'

import type { VaultAdapter } from '../../types'
// @ts-expect-error — plain JavaScript, typed by JSDoc rather than declarations
import { startServer } from '../../../server/testing/serverUnderTest.mjs'
import { mergedText, mergeFile } from '../history/merge'
import { undoPlan } from '../history/undo'
import { comparePaths } from './paths'
// @ts-expect-error — plain JavaScript, typed by JSDoc rather than declarations
import { addAccount, setPassword } from '../../../server/accounts.mjs'
import {
  awaySince,
  clientId,
  connectionOf,
  createRemoteVault,
  describeDevice,
  HEARTBEAT_MS,
  normalizeServerUrl,
  openWithAccount,
  probeServer,
  RemoteConflict,
  RemoteDeleteConflict,
  RemoteFileExists,
  RemoteRefused,
  RemoteSaid,
  serverSays,
  signedOutHere,
  signIn,
  signOut,
  STALE_AFTER_MS,
  watchAccess,
  watchReach,
} from './remoteVault'

const TOKEN = 'b'.repeat(43)

/** What the harness hands back for a server it started: where it is, and how to stop it. */
type RunningServer = { base: string; stop: () => Promise<void> }

let vault: string
let shared: RunningServer
let origin: string

beforeAll(async () => {
  vault = await mkdtemp(join(tmpdir(), 'spacelink-remote-'))
  shared = await startServer({ vault, token: TOKEN, distDir: join(vault, '__no_dist__') })
  origin = shared.base
})

afterAll(async () => {
  await shared.stop()
  await rm(vault, { recursive: true, force: true })
})

beforeEach(async () => {
  await rm(join(vault, 'Ideas'), { recursive: true, force: true })
  for (const name of await filesInVault()) await rm(join(vault, name), { force: true })
  await writeFile(join(vault, 'Home.md'), '# Home\n\nSee [[Ideas/Seed]].\n')
  await mkdir(join(vault, 'Ideas'), { recursive: true })
  await writeFile(join(vault, 'Ideas/Seed.md'), '# Seed\n')
})

afterEach(() => {
  localStorage.clear()
})

async function filesInVault(): Promise<string[]> {
  const { readdir } = await import('node:fs/promises')
  const names = await readdir(vault).catch(() => [] as string[])
  return names.filter((name) => name.endsWith('.md'))
}

const onDisk = (name: string): Promise<string> => readFile(join(vault, name), 'utf8')
const connect = (): ReturnType<typeof createRemoteVault> => createRemoteVault({ url: origin, token: TOKEN })

describe('normalizeServerUrl', () => {
  it('accepts what a person would actually type', () => {
    expect(normalizeServerUrl('192.168.1.20:4899')).toBe('http://192.168.1.20:4899')
    expect(normalizeServerUrl(' https://notes.example.ts.net/ ')).toBe('https://notes.example.ts.net')
    expect(normalizeServerUrl('http://localhost:4899/some/path')).toBe('http://localhost:4899')
  })

  it('refuses what it cannot use', () => {
    expect(() => normalizeServerUrl('')).toThrow(/address/i)
    expect(() => normalizeServerUrl('   ')).toThrow(/address/i)
    expect(() => normalizeServerUrl('http://')).toThrow(/not a valid address/i)
  })
})

describe('probeServer', () => {
  it('reports the vault name when the address and token are right', async () => {
    const result = await probeServer(origin, TOKEN)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.name).toBe(vault.split('/').pop())
  })

  it('says the token was refused, not something vague', async () => {
    const result = await probeServer(origin, 'wrong-token')
    expect(result).toMatchObject({ ok: false })
    if (!result.ok) expect(result.error).toMatch(/token/i)
  })

  it('says it could not reach an address that is not listening', async () => {
    const result = await probeServer('http://127.0.0.1:1', TOKEN)
    expect(result).toMatchObject({ ok: false })
    if (!result.ok) expect(result.error).toMatch(/could not reach/i)
  })
})

describe('signing in', () => {
  const PASSWORD = 'a long enough password'

  let home: string
  let accountVault: string
  let accountsServer: RunningServer
  let accountOrigin: string

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-signin-'))
    accountVault = join(home, 'Notebook')
    await mkdir(accountVault, { recursive: true })
    await writeFile(join(accountVault, 'Only Mine.md'), '# Only mine\n')
    const accountsFile = join(home, 'accounts.json')
    await addAccount({ file: accountsFile, email: 'me@example.com', password: PASSWORD, vault: accountVault })

    accountsServer = await startServer({
      vault: join(home, 'Unused'),
      token: 'c'.repeat(43),
      distDir: join(home, '__no_dist__'),
      accountsFile,
      watch: false,
    })
    accountOrigin = accountsServer.base
  }, 30_000)

  afterAll(async () => {
    await accountsServer.stop()
    await rm(home, { recursive: true, force: true })
  })

  it('comes back with a session and the name of the vault it opened', async () => {
    const result = await signIn(accountOrigin, 'me@example.com', PASSWORD)
    expect(result).toMatchObject({ ok: true, email: 'me@example.com', name: 'Notebook' })
    if (!result.ok) return
    // The session, not the password: what the device keeps must be revocable
    // from somewhere else without changing the password.
    expect(result.token).not.toBe(PASSWORD)
    expect(result.token.length).toBeGreaterThan(20)

    const vault = await createRemoteVault({ url: accountOrigin, token: result.token, email: result.email })
    expect((await vault.list()).map((file) => file.path)).toEqual(['Only Mine.md'])
  }, 20_000)

  it('does not leave a session behind when the vault will not open', async () => {
    // The account is real, the password is right, and the folder it points at
    // is not there — a typo in `--add-account`, or a drive not plugged in.
    // Measured before this: every attempt left a signed-in device on the
    // server that nobody held, listed by `--list-accounts` as present, and
    // clearable only by changing the password. Three tries, three phantoms.
    const stray = join(home, 'strays.json')
    await addAccount({ file: stray, email: 'typo@example.com', password: PASSWORD, vault: join(home, 'NotThere') })
    const server: RunningServer = await startServer({
      vault: join(home, 'Unused'),
      token: 'd'.repeat(43),
      distDir: join(home, '__no_dist__'),
      accountsFile: stray,
      watch: false,
    })
    const url = server.base
    const sessions = async (): Promise<unknown[]> => JSON.parse(await readFile(stray, 'utf8')).sessions

    try {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await expect(openWithAccount(url, 'typo@example.com', PASSWORD)).rejects.toThrow()
      }
      expect(await sessions(), 'a device that never got in is still signed in').toEqual([])
    } finally {
      await server.stop()
    }
  }, 30_000)

  it('tells a refused credential apart from a server that is away', async () => {
    // `--set-password` is documented as signing every device out, so this is
    // the everyday case, not an edge one. Measured before this: the server
    // answered 200 on /api/health and 401 on the credential, and the reader
    // was told their server could not be reached and to reload once it was
    // back — which it already was, and reloading would never have helped.
    const revoked = join(home, 'revoked.json')
    await addAccount({ file: revoked, email: 'lost@example.com', password: PASSWORD, vault: accountVault })
    const server: RunningServer = await startServer({
      vault: join(home, 'Unused'),
      token: 'f'.repeat(43),
      distDir: join(home, '__no_dist__'),
      accountsFile: revoked,
      watch: false,
    })
    const url = server.base
    try {
      const session = await signIn(url, 'lost@example.com', PASSWORD)
      expect(session.ok).toBe(true)
      if (!session.ok) return

      // The owner changes the password from the terminal, from anywhere.
      await setPassword({ file: revoked, email: 'lost@example.com', password: 'a different long password' })

      // The device relaunches, and the server is up the whole time.
      expect((await fetch(`${url}/api/health`)).status, 'the server is not the problem').toBe(200)
      await expect(
        createRemoteVault({ url, token: session.token, email: 'lost@example.com' }),
      ).rejects.toBeInstanceOf(RemoteRefused)
    } finally {
      await server.stop()
    }
  }, 30_000)

  it('tells a device that is only watching when its sign-in is ended, and stops retrying', async () => {
    // The server closes the stream of a revoked session within five seconds.
    // The device took that for an outage and retried a 401 every thirty
    // seconds for good, while the notes on screen quietly stopped updating:
    // a reader who never saves was never told.
    const revoked = join(home, 'revoked-while-watching.json')
    await addAccount({ file: revoked, email: 'watcher@example.com', password: PASSWORD, vault: accountVault })
    const server: RunningServer = await startServer({
      vault: join(home, 'Unused'),
      token: 'h'.repeat(43),
      distDir: join(home, '__no_dist__'),
      accountsFile: revoked,
      watch: false,
    })
    const url = server.base

    const instances: { onopen: (() => void) | null; onerror: (() => void) | null; closed: boolean }[] = []
    ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
      onopen: (() => void) | null = null
      onmessage = null
      onerror: (() => void) | null = null
      closed = false
      constructor() {
        super()
        instances.push(this)
      }
      close(): void {
        this.closed = true
      }
    }
    try {
      const session = await signIn(url, 'watcher@example.com', PASSWORD)
      if (!session.ok) throw new Error(session.error)
      const remote = await createRemoteVault({ url, token: session.token, email: 'watcher@example.com' })
      const heard: { type: string; message?: string }[] = []
      remote.watch!((change) => heard.push(change as { type: string; message?: string }))
      instances[0]!.onopen?.()

      await setPassword({ file: revoked, email: 'watcher@example.com', password: 'a different long password' })
      // What the browser does when the server ends the stream.
      instances[0]!.onerror?.()

      await vi.waitFor(() => expect(heard.map((change) => change.type)).toContain('refused'), { timeout: 3000 })
      expect(heard.find((change) => change.type === 'refused')?.message).toMatch(/sign in again/i)
      // …and it stops knocking: no new stream once the back-off has passed.
      await new Promise((done) => setTimeout(done, 1500))
      expect(instances.filter((instance) => !instance.closed)).toHaveLength(0)
    } finally {
      delete (globalThis as { EventSource?: unknown }).EventSource
      await server.stop()
    }
  }, 30_000)

  it('does not call a server that is simply away a refused credential', async () => {
    // The other half. Nothing is listening on this port, so the failure is the
    // network — the pairing is good and comes back by itself.
    const away = 'http://127.0.0.1:1'
    await expect(createRemoteVault({ url: away, token: 'g'.repeat(43) })).rejects.not.toBeInstanceOf(RemoteRefused)
    await expect(createRemoteVault({ url: away, token: 'g'.repeat(43) })).rejects.toThrow(/could not reach/i)
  }, 20_000)

  it('refuses to pair with a vault the server cannot read, in the server’s own words', async () => {
    // The pairing check answered from the vault's *name* — a string on the
    // server's own command line — without ever looking at the folder. So a
    // vault whose folder is missing paired successfully, the connection was
    // saved, and the reader met the failure on their first listing instead —
    // and on every launch afterwards, since the saved pairing is what the app
    // reconnects to.
    const stray = join(home, 'unreadable.json')
    await addAccount({ file: stray, email: 'gone@example.com', password: PASSWORD, vault: join(home, 'AlsoNotThere') })
    const server: RunningServer = await startServer({
      vault: join(home, 'Unused'),
      token: 'e'.repeat(43),
      distDir: join(home, '__no_dist__'),
      accountsFile: stray,
      watch: false,
    })
    const url = server.base
    try {
      const session = await signIn(url, 'gone@example.com', PASSWORD)
      expect(session.ok, 'the sign-in itself should still work').toBe(true)
      if (!session.ok) return

      const probe = await probeServer(url, session.token, 'account')
      expect(probe.ok, 'paired with a vault the server cannot read').toBe(false)
      // Not "the server answered 503": the reader is told the folder is
      // missing, which is the one sentence that says what to do about it.
      if (!probe.ok) expect(probe.error).toMatch(/folder this vault lives in is not there/i)
      await signOut(url, session.token)
    } finally {
      await server.stop()
    }
  }, 30_000)

  it('keeps the session when the vault does open, which is the whole point', async () => {
    const opened = await openWithAccount(accountOrigin, 'me@example.com', PASSWORD)
    expect((await opened.adapter.list()).map((file) => file.path)).toEqual(['Only Mine.md'])
    expect(opened.email).toBe('me@example.com')
    // The token it came back with is a working one, not one it has just ended.
    const probe = await probeServer(accountOrigin, opened.token, 'account')
    expect(probe.ok, 'the session was signed out on the way through').toBe(true)
    await signOut(accountOrigin, opened.token)
  }, 20_000)

  it('passes the server’s own words back when the password is wrong', async () => {
    const result = await signIn(accountOrigin, 'me@example.com', 'not the password')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/do not match an account/i)
  }, 20_000)

  it('says a server without accounts is not broken, just not that kind of server', async () => {
    // `origin` is the suite's other server, started with a token and no
    // accounts file. Its 404 means "no accounts here", and a person staring at
    // a sign-in form deserves to be told which credential this server wants.
    const result = await signIn(origin, 'me@example.com', PASSWORD)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/access token/i)
  })

  it('does not read a router’s 404 out loud to someone typing a password', async () => {
    // A SpaceLink server from before accounts existed has no such route at
    // all, and answers the way it answers any unknown address. Repeating that
    // back — "No such endpoint: POST /api/auth/login" — tells the person
    // nothing they can act on, and reads like the app is broken.
    const older = createServer((_request, response) => {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'No such endpoint: POST /api/auth/login' }))
    })
    await new Promise<void>((resolve) => older.listen(0, '127.0.0.1', () => resolve()))
    try {
      const address = older.address()
      const port = typeof address === 'object' && address ? address.port : 0
      const result = await signIn(`http://127.0.0.1:${port}`, 'me@example.com', PASSWORD)
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error).toMatch(/access token/i)
      expect(result.error).not.toMatch(/endpoint/i)
    } finally {
      await new Promise<void>((resolve) => older.close(() => resolve()))
    }
  })

  it('says it could not reach an address that is not listening', async () => {
    const result = await signIn('http://127.0.0.1:1', 'me@example.com', PASSWORD)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/could not reach/i)
  })

  it('signs this device out without touching the others', async () => {
    const phone = await signIn(accountOrigin, 'me@example.com', PASSWORD)
    const laptop = await signIn(accountOrigin, 'me@example.com', PASSWORD)
    expect(phone.ok && laptop.ok).toBe(true)
    if (!phone.ok || !laptop.ok) return

    await signOut(accountOrigin, phone.token)
    expect((await probeServer(accountOrigin, phone.token, 'account')).ok).toBe(false)
    expect((await probeServer(accountOrigin, laptop.token, 'account')).ok).toBe(true)
  }, 30_000)

  describe('while requests are under way', () => {
    /** As the network does: `ms` passes before a request arrives, unless it is given up on first. */
    const slowly = (ms: number, init: RequestInit | undefined): Promise<void> =>
      new Promise((resolve, reject) => {
        const giveUp = (): void => reject(new DOMException('given up', 'AbortError'))
        if (init?.signal?.aborted) return giveUp()
        init?.signal?.addEventListener('abort', giveUp)
        setTimeout(resolve, ms)
      })
    const open = async (): Promise<{ adapter: VaultAdapter; token: string }> => {
      const session = await signIn(accountOrigin, 'me@example.com', PASSWORD)
      if (!session.ok) throw new Error(session.error)
      const { token, email } = session
      return { adapter: await createRemoteVault({ url: accountOrigin, token, email }), token }
    }

    it('gives up what is still being read, rather than have it refused', async () => {
      const { adapter, token } = await open()
      const refused: string[] = []
      await withFetch(
        async (real, url, init) => {
          if (init?.method === undefined) await slowly(300, init)
          const answer = await real(url, init)
          if (answer.status === 401) refused.push(url)
          return answer
        },
        async () => {
          const reads = [
            adapter.history!.proposals!({ state: 'waiting' }),
            adapter.history!.list(),
            adapter.read('Only Mine.md'),
            adapter.exists('Only Mine.md'),
          ].map((read) => read.catch((error: unknown) => error))
          await new Promise((resolve) => setTimeout(resolve, 100))
          await signOut(accountOrigin, token)
          // And what is asked for after it.
          reads.push(adapter.read('Only Mine.md').catch((error: unknown) => error))
          // As a refusal is told: the reader signed out, the server is not away.
          for (const outcome of await Promise.all(reads)) {
            expect(outcome).toBeInstanceOf(RemoteRefused)
            expect((outcome as Error).message).toBe('That sign-in is no longer valid. Sign in again.')
          }
          await new Promise((resolve) => setTimeout(resolve, 400))
        },
      )
      expect(refused).toEqual([])
    }, 20_000)

    it('lets an answer that has begun come to its end', async () => {
      const { adapter, token } = await open()
      const text = await withFetch(
        async (real, url, init) => {
          const answer = await real(url, init)
          if (!url.includes('/api/file?')) return answer
          const body = new ReadableStream<Uint8Array>({
            start(pieces) {
              init?.signal?.addEventListener('abort', () => pieces.error(new DOMException('given up', 'AbortError')))
              setTimeout(() => {
                pieces.enqueue(new TextEncoder().encode('all of it'))
                pieces.close()
              }, 200)
            },
          })
          return new Response(body, { status: answer.status, headers: answer.headers })
        },
        async () => {
          const read = adapter.read('Only Mine.md')
          await new Promise((resolve) => setTimeout(resolve, 100))
          void signOut(accountOrigin, token)
          return read
        },
      ).catch((error: unknown) => error)
      expect(text).toBe('all of it')
    }, 20_000)

    it('never gives up a change, nor what is read to make one', async () => {
      const { adapter, token } = await open()
      await writeFile(join(accountVault, 'Typed.md'), 'base\n')
      expect(await adapter.read('Typed.md')).toBe('base\n')
      const asked: string[] = []
      await withFetch(
        async (real, url, init) => {
          // The sign-out does not arrive, so that only this device could end anything.
          if (url.endsWith('/logout')) throw new TypeError('lost')
          asked.push(init?.method ?? 'GET')
          if (asked.length === 1) {
            await real(url, init)
            throw new TypeError('the answer was lost')
          }
          await slowly(200, init)
          return real(url, init)
        },
        async () => {
          await expect(adapter.write('Typed.md', 'base\none\n', 'base\n')).rejects.toThrow(/could not reach/i)
          const save = adapter.write('Typed.md', 'base\none\ntwo\n', 'base\n')
          // Refused by its own first half, it looks whose that is.
          await vi.waitFor(() => expect(asked).toEqual(['PUT', 'PUT', 'GET']))
          void signOut(accountOrigin, token)
          await save
        },
      )
      expect(await readFile(join(accountVault, 'Typed.md'), 'utf8')).toBe('base\none\ntwo\n')
      await rm(join(accountVault, 'Typed.md'))
      await signOut(accountOrigin, token)
    }, 20_000)

    it('goes on reading with an access token, and with a session that is opened again', async () => {
      // There is no session to end: the vault stays open, and the token stays good.
      const byToken = await connect()
      const reading = byToken.read('Home.md')
      await signOut(origin, TOKEN)
      expect(await reading).toContain('# Home')
      expect(await byToken.read('Home.md')).toContain('# Home')

      const { adapter, token } = await open()
      await signOut('http://127.0.0.1:1', token)
      await expect(adapter.read('Only Mine.md')).rejects.toBeInstanceOf(RemoteRefused)
      const again = await createRemoteVault({ url: accountOrigin, token, email: 'me@example.com' })
      expect(await again.read('Only Mine.md')).toBe('# Only mine\n')
      await signOut(accountOrigin, token)
    }, 20_000)
  })

  it('does not throw when there is no server to sign out of', async () => {
    await expect(signOut('http://127.0.0.1:1', 'anything')).resolves.toBeUndefined()
  })

  it('tells an expired sign-in from a rotated token, because the fix differs', async () => {
    const asAccount = await probeServer(accountOrigin, 'not a session', 'account')
    const asToken = await probeServer(accountOrigin, 'not a token', 'token')
    expect(asAccount.ok).toBe(false)
    expect(asToken.ok).toBe(false)
    if (asAccount.ok || asToken.ok) return
    expect(asAccount.error).toMatch(/sign in again/i)
    expect(asToken.error).toMatch(/copy it again/i)
  })

  it('names the kind of device it is, and nothing sharper than that', () => {
    expect(describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('an iPhone or iPad')
    expect(describeDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('a Mac')
    expect(describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('a Windows PC')
    expect(describeDevice('Mozilla/5.0 (Linux; Android 14)')).toBe('an Android device')
    expect(describeDevice('something nobody has seen')).toBe('a browser')
  })
})

describe('createRemoteVault', () => {
  it('refuses to build against a server that will not have it', async () => {
    await expect(createRemoteVault({ url: origin, token: 'nope' })).rejects.toThrow(/token/i)
  })

  it('lists what the server holds', async () => {
    const adapter = await connect()
    expect(adapter.kind).toBe('remote')
    expect(adapter.writable).toBe(true)

    const files = await adapter.list()
    expect(files.map((file) => file.path).sort()).toEqual(['Home.md', 'Ideas/Seed.md'])
    const home = files.find((file) => file.path === 'Home.md')!
    expect(home.isMarkdown).toBe(true)
    expect(home.name).toBe('Home')
  })

  it('reads and writes through to the folder on disk', async () => {
    const adapter = await connect()
    expect(await adapter.read('Home.md')).toContain('# Home')

    await adapter.write('Home.md', '# Home\n\nedited from a device\n')
    expect(await onDisk('Home.md')).toBe('# Home\n\nedited from a device\n')
  })

  it('creates a note in a folder that does not exist yet', async () => {
    const adapter = await connect()
    await adapter.write('Later/Thoughts.md', '# Thoughts\n')
    expect(await onDisk('Later/Thoughts.md')).toBe('# Thoughts\n')
    await rm(join(vault, 'Later'), { recursive: true, force: true })
  })

  it('renames, deletes and reports existence', async () => {
    const adapter = await connect()
    await adapter.list()

    await adapter.rename('Ideas/Seed.md', 'Ideas/Sprout.md')
    expect(await onDisk('Ideas/Sprout.md')).toBe('# Seed\n')
    expect(await adapter.exists('Ideas/Sprout.md')).toBe(true)
    expect(await adapter.exists('Ideas/Seed.md')).toBe(false)

    await adapter.remove('Ideas/Sprout.md')
    expect(await adapter.exists('Ideas/Sprout.md')).toBe(false)
  })

  it('says which note it could not read', async () => {
    const adapter = await connect()
    await expect(adapter.read('Nowhere.md')).rejects.toThrow(/Nowhere\.md/)
  })
})

describe('opening the whole vault at once', () => {
  const collect = async (adapter: Awaited<ReturnType<typeof connect>>): Promise<Map<string, string>> => {
    const all = new Map<string, string>()
    for await (const batch of adapter.readAll!()) for (const [path, text] of batch) all.set(path, text)
    return all
  }

  it('hands over every note in one pass', async () => {
    const adapter = await connect()
    const all = await collect(adapter)

    expect([...all.keys()].sort()).toEqual(['Home.md', 'Ideas/Seed.md'])
    expect(all.get('Home.md')).toBe(await onDisk('Home.md'))
    expect(all.get('Ideas/Seed.md')).toBe('# Seed\n')
  })

  it('leaves attachments out — they are fetched only when something needs them', async () => {
    await writeFile(join(vault, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const adapter = await connect()
    expect([...(await collect(adapter)).keys()]).not.toContain('photo.png')
    await rm(join(vault, 'photo.png'), { force: true })
  })

  it('learns each note’s hash on the way, so the first save is still conditional', async () => {
    const laptop = await connect()
    const phone = await connect()
    await collect(laptop) // the laptop opened the vault, and read nothing since

    // Somebody else changes the note the laptop believes it knows.
    await phone.write('Home.md', '# Home\n\nfrom the phone\n')

    // If the bundle had not carried hashes the laptop would write blindly and
    // clobber this. It must be a conflict instead.
    await expect(laptop.write('Home.md', '# Home\n\nfrom the laptop\n')).rejects.toBeInstanceOf(RemoteConflict)
    expect(await onDisk('Home.md')).toBe('# Home\n\nfrom the phone\n')

    for (const name of await filesInVault()) {
      if (name.includes('conflict')) await rm(join(vault, name), { force: true })
    }
  })

  it('copes with a vault of a few thousand notes', async () => {
    const many = join(vault, 'Many')
    await mkdir(many, { recursive: true })
    await Promise.all(
      Array.from({ length: 1200 }, (_, i) => writeFile(join(many, `Note ${i}.md`), `# Note ${i}\n\nbody ${i}\n`)),
    )

    const adapter = await connect()
    let batches = 0
    const all = new Map<string, string>()
    for await (const batch of adapter.readAll!()) {
      batches += 1
      for (const [path, text] of batch) all.set(path, text)
    }

    expect(all.size).toBe(1202)
    expect(all.get('Many/Note 999.md')).toBe('# Note 999\n\nbody 999\n')
    // Delivered in pieces, so a caller can paint between them.
    expect(batches).toBeGreaterThan(1)

    await rm(many, { recursive: true, force: true })
  }, 30_000)
})

describe('two devices editing the same note', () => {
  it('keeps both versions instead of choosing a winner', async () => {
    const laptop = await connect()
    const phone = await connect()

    // Both read the note, so both believe they are editing the same version.
    await laptop.read('Home.md')
    await phone.read('Home.md')

    await phone.write('Home.md', '# Home\n\nwritten on the phone\n')

    // The laptop's save is now against a version that no longer exists.
    let conflict: unknown
    try {
      await laptop.write('Home.md', '# Home\n\nwritten on the laptop\n')
    } catch (error) {
      conflict = error
    }

    expect(conflict).toBeInstanceOf(RemoteConflict)
    const conflictPath = (conflict as RemoteConflict).conflictPath
    expect(conflictPath).toMatch(/^Home \(conflict .+\)\.md$/)

    // The phone's version is untouched, and the laptop's is beside it.
    expect(await onDisk('Home.md')).toBe('# Home\n\nwritten on the phone\n')
    expect(await onDisk(conflictPath)).toBe('# Home\n\nwritten on the laptop\n')

    await rm(join(vault, conflictPath), { force: true })
  })

  it('does not keep making copies once the conflict is settled', async () => {
    const laptop = await connect()
    const phone = await connect()
    await laptop.read('Home.md')
    await phone.write('Home.md', '# Home\n\nphone again\n')

    await expect(laptop.write('Home.md', '# Home\n\nlaptop again\n')).rejects.toBeInstanceOf(RemoteConflict)

    // Settling is the store reading the server's version, which is what
    // teaches the adapter its hash. After that the next save is a normal one:
    // not a second conflict, and not a second copy.
    await laptop.read('Home.md')
    await laptop.write('Home.md', '# Home\n\nlaptop, having caught up\n')
    expect(await onDisk('Home.md')).toBe('# Home\n\nlaptop, having caught up\n')

    const copies = (await filesInVault()).filter((name) => name.includes('conflict'))
    expect(copies).toHaveLength(1)
    for (const name of copies) await rm(join(vault, name), { force: true })
  })

  it('writes a note nobody has read yet without pretending to know its hash', async () => {
    const adapter = await connect()
    // No prior read: an unconditional write is correct here, and must not be
    // mistaken for a conflict.
    await adapter.write('Brand New.md', '# Brand New\n')
    expect(await onDisk('Brand New.md')).toBe('# Brand New\n')
  })
})

describe('clientId', () => {
  it('is new every time, so two copies of the app in one browser never share one', () => {
    const first = clientId()
    expect(clientId()).not.toBe(first)
    expect(first.length).toBeGreaterThan(8)
  })

  it('needs no storage, so a browser that blocks it still gets one', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage')
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked')
      },
    })
    try {
      expect(() => clientId()).not.toThrow()
    } finally {
      if (original) Object.defineProperty(window, 'localStorage', original)
    }
  })
})

describe('a conflict copy that cannot be written the usual way', () => {
  // 80 CJK characters are 240 bytes; with ".md" the name is 243 bytes, legal
  // everywhere (the limit is 255). The " (conflict …).md" suffix would take it
  // to 274, which no file system accepts.
  const longName = `${'記'.repeat(80)}.md`

  it('shortens the copy’s name to fit, rather than losing the text', async () => {
    const remote = await connect()
    await remote.write(longName, 'original\n')
    await writeFile(join(vault, longName), 'edited elsewhere\n') // another device

    const thrown = await remote.write(longName, 'my local edits\n').then(
      () => null,
      (error: unknown) => error,
    )
    expect(thrown).toBeInstanceOf(RemoteConflict)
    const copy = (thrown as RemoteConflict).conflictPath
    expect(Buffer.byteLength(copy, 'utf8')).toBeLessThanOrEqual(255)
    expect(copy).toMatch(/ \(conflict .*\)\.md$/)
    expect(await onDisk(copy)).toBe('my local edits\n')
    expect(await onDisk(longName)).toBe('edited elsewhere\n')
  })

  it('raises an ordinary error, not "your version was kept", when the server refuses the copy', async () => {
    const remote = await connect()
    await remote.write('Home.md', 'original\n')
    await writeFile(join(vault, 'Home.md'), 'edited elsewhere\n')

    // RemoteConflict is what makes the store drop the note's unsaved flag and
    // load the server's text over it: it may only be raised once the copy is
    // really there. Here the server cannot take it.
    const realFetch = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (init?.method === 'PUT' && decodeURIComponent(url).includes('(conflict')) {
        return new Response(JSON.stringify({ error: 'no room' }), { status: 507 })
      }
      return realFetch(input, init)
    }
    try {
      const thrown = await remote.write('Home.md', 'my local edits\n').then(
        () => null,
        (error: unknown) => error,
      )
      expect(thrown).toBeInstanceOf(Error)
      expect(thrown).not.toBeInstanceOf(RemoteConflict)
      expect((thrown as Error).message).toMatch(/copy of this version could not be written/)
      expect(await filesInVault()).not.toContainEqual(expect.stringContaining('(conflict'))
    } finally {
      globalThis.fetch = realFetch
    }

    // The hash was left as it was, so the retry is refused again and writes a
    // copy — instead of carrying the server's hash and writing over its text.
    await expect(remote.write('Home.md', 'my local edits\n')).rejects.toBeInstanceOf(RemoteConflict)
    expect(await onDisk('Home.md')).toBe('edited elsewhere\n')
  })
})

describe('a rename announced by the change stream', () => {
  it('moves the known hash with it, so the next save of the new name is still conditional', async () => {
    const streams: FakeEventSource[] = []
    class FakeEventSource extends EventTarget {
      onopen: (() => void) | null = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      constructor(_url: string) {
        super()
        streams.push(this)
      }
      close(): void {}
    }
    ;(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource
    try {
      const remote = await connect()
      await remote.list() // learns Home.md's hash
      if (!remote.watch) throw new Error('the remote vault has no change stream')
      remote.watch(() => {})
      // Another device renames Home.md through the API, and the stream says so.
      await fetch(`${origin}/api/rename`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-spacelink-client': 'other' },
        body: JSON.stringify({ from: 'Home.md', to: 'Start.md' }),
      })
      const announce = streams[0]?.onmessage
      if (!announce) throw new Error('the adapter never opened its change stream')
      announce({ data: JSON.stringify({ type: 'rename', from: 'Home.md', to: 'Start.md', origin: 'other' }) })
      // …and edits it before this device saves its own, older, version.
      await writeFile(join(vault, 'Start.md'), '# edited elsewhere\n')

      await expect(remote.write('Start.md', '# mine\n')).rejects.toBeInstanceOf(RemoteConflict)
      expect(await onDisk('Start.md')).toBe('# edited elsewhere\n')
    } finally {
      delete (globalThis as { EventSource?: unknown }).EventSource
    }
  })
})

describe('the remote adapter behaves like every other adapter', () => {
  it('throws "File not found" for a delete of a file that is not there', async () => {
    const remote = await connect()
    await expect(remote.remove('ghost.md')).rejects.toThrow('File not found: ghost.md')
  })

  it('treats a rename onto itself as nothing to do', async () => {
    const remote = await connect()
    await expect(remote.rename('Home.md', './Home.md')).resolves.toBeUndefined()
    expect(await onDisk('Home.md')).toContain('# Home')
  })

  it('lists in the shared comparePaths order, not the server’s', async () => {
    for (const name of ['b.md', 'B.md', 'a.md']) await writeFile(join(vault, name), '')
    const remote = await connect()
    const listed = (await remote.list()).map((file) => file.path)
    expect(listed).toEqual([...listed].sort(comparePaths))
    expect(listed.indexOf('B.md')).toBeLessThan(listed.indexOf('a.md'))
  })
})

describe('the change stream, when the connection drops', () => {
  /** A stand-in for `EventSource`, which jsdom does not have. */
  function fakeEventSource(): {
    opened: { url: string; open(): void; fail(): void; say(data: unknown): void }[]
    live(): number
    restore(): void
  } {
    class Fake extends EventTarget {
      closed = false
      onopen: (() => void) | null = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      constructor(public url: string) {
        super()
        instances.push(this)
      }
      close(): void {
        this.closed = true
      }
    }
    const instances: Fake[] = []
    const before = (globalThis as { EventSource?: unknown }).EventSource
    ;(globalThis as { EventSource?: unknown }).EventSource = Fake
    return {
      get opened() {
        // A closed EventSource delivers nothing more, and neither does this:
        // a stand-in that kept firing would hide the very thing being counted.
        return instances.map((instance) => ({
          url: instance.url,
          open: () => void (instance.closed || instance.onopen?.()),
          fail: () => void (instance.closed || instance.onerror?.()),
          say: (data: unknown) =>
            void (instance.closed || instance.onmessage?.({ data: JSON.stringify(data) })),
        }))
      },
      live: () => instances.filter((instance) => !instance.closed).length,
      restore: () => {
        if (before === undefined) delete (globalThis as { EventSource?: unknown }).EventSource
        else (globalThis as { EventSource?: unknown }).EventSource = before
      },
    }
  }

  /** Longer than the first back-off, which is a second. */
  const pastTheReconnect = () => new Promise((done) => setTimeout(done, 1400))

  it('opens one stream however many watchers there are', async () => {
    // Every watcher asks to connect; only the first should. The rest share the
    // one connection, which is the only reason a note edited elsewhere is not
    // fetched once per panel that happens to be listening.
    const sources = fakeEventSource()
    try {
      const remote = await connect()
      const stops = [remote.watch!(() => {}), remote.watch!(() => {}), remote.watch!(() => {})]
      expect(sources.opened, 'a stream per watcher').toHaveLength(1)
      for (const stop of stops) stop()
    } finally {
      sources.restore()
    }
  })

  it('waits out the back-off rather than reconnecting the moment a watcher arrives', async () => {
    // The back-off is what keeps a server that is down from being asked again
    // every second. A watcher added while it is waiting must not skip it:
    // opening a panel would otherwise reset the wait, and a device with a
    // busy interface would hammer a server that is simply not there.
    const sources = fakeEventSource()
    try {
      const remote = await connect()
      const stop = remote.watch!(() => {})
      sources.opened[0].fail()

      const alsoStop = remote.watch!(() => {})
      expect(sources.opened, 'a new watcher reconnected before the back-off was up').toHaveLength(1)

      await pastTheReconnect()
      expect(sources.opened, 'the back-off passed and nothing reconnected').toHaveLength(2)
      stop()
      alsoStop()
    } finally {
      sources.restore()
    }
  })

  it('opens one stream, not two, when a watcher arrives while it is reconnecting', async () => {
    // Measured before this held: a watcher added between the error and the
    // reconnect it had scheduled opened its own stream, and the reconnect then
    // opened another. Two live connections, every change announced twice.
    const sources = fakeEventSource()
    try {
      const remote = await connect()
      const stop = remote.watch!(() => {})
      expect(sources.opened).toHaveLength(1)

      sources.opened[0].fail()
      // Another part of the app starts watching before the reconnect fires.
      const alsoStop = remote.watch!(() => {})
      await pastTheReconnect()

      expect(sources.live(), 'the device is holding more than one stream open').toBe(1)
      stop()
      alsoStop()
    } finally {
      sources.restore()
    }
  })

  it('announces a change once however many times it has reconnected', async () => {
    // What two connections cost the reader: every note edited on another
    // device arriving twice, and every watcher doing its work twice.
    const sources = fakeEventSource()
    try {
      const remote = await connect()
      const seen: string[] = []
      const stop = remote.watch!((change) => seen.push(String(change.path)))
      sources.opened[0].fail()
      remote.watch!(() => {})
      await pastTheReconnect()

      for (const source of sources.opened) source.say({ type: 'upsert', path: 'Elsewhere.md', hash: 'x' })
      expect(seen, 'the same change arrived more than once').toEqual(['Elsewhere.md'])
      stop()
    } finally {
      sources.restore()
    }
  })

  it('leaves nothing open once the last watcher goes', async () => {
    // The part that outlived everything: a stream the adapter had lost track
    // of could not be closed by disposing the watchers, so it stayed open —
    // and counted by the server as a device worth writing to — for the life
    // of the page, whatever the reader did next.
    const sources = fakeEventSource()
    try {
      const remote = await connect()
      const stop = remote.watch!(() => {})
      sources.opened[0].fail()
      const alsoStop = remote.watch!(() => {})
      await pastTheReconnect()

      stop()
      alsoStop()
      expect(sources.live(), 'a change stream was left open with nothing holding it').toBe(0)
    } finally {
      sources.restore()
    }
  })

  it('says since when the server is away, once, until it is back', async () => {
    const sources = fakeEventSource()
    try {
      const remote = await connect()
      const said: (number | null)[] = []
      const deaf = watchReach(remote, () => said.push(awaySince(remote)))
      const stop = remote.watch!(() => {})
      expect(awaySince(remote), 'it was called away before it was asked').toBeNull()
      const from = Date.now()
      sources.opened[0].fail()
      const since = awaySince(remote)!
      expect(since).toBeGreaterThanOrEqual(from)

      await pastTheReconnect()
      sources.opened[1].fail()
      expect(awaySince(remote), 'the next failure is no new absence').toBe(since)
      await vi.waitFor(() => expect(sources.opened).toHaveLength(3), { timeout: 4000 })
      sources.opened[2].open()
      expect(said).toEqual([since, null])
      deaf()
      sources.opened[2].fail()
      expect(said).toHaveLength(2)
      stop()
      expect(awaySince(remote), 'nobody listens any more, so nobody knows').toBeNull()
    } finally {
      sources.restore()
    }
    expect(awaySince(null)).toBeNull()
  })

  it('does come back after a drop, which is the point of reconnecting at all', async () => {
    const sources = fakeEventSource()
    try {
      const remote = await connect()
      const seen: string[] = []
      const stop = remote.watch!((change) => seen.push(String(change.path)))
      sources.opened[0].open()
      sources.opened[0].fail()
      await pastTheReconnect()

      expect(sources.opened.length, 'the stream never came back').toBeGreaterThan(1)
      expect(sources.live()).toBe(1)
      sources.opened[sources.opened.length - 1].say({ type: 'upsert', path: 'Back.md', hash: 'x' })
      expect(seen, 'the stream came back but delivered nothing').toEqual(['Back.md'])
      stop()
    } finally {
      sources.restore()
    }
  })
})

describe('catching up after the change stream was down', () => {
  /** A stand-in for `EventSource`: just enough to open, drop and talk. */
  function fakeStreams(): { open(index: number): void; fail(index: number): void; say(index: number, data: unknown): void; count(): number; restore(): void } {
    class Fake extends EventTarget {
      onopen: (() => void) | null = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        super()
        instances.push(this)
      }
      close(): void {}
    }
    const instances: Fake[] = []
    const before = (globalThis as { EventSource?: unknown }).EventSource
    ;(globalThis as { EventSource?: unknown }).EventSource = Fake
    return {
      open: (index) => instances[index]?.onopen?.(),
      fail: (index) => instances[index]?.onerror?.(),
      say: (index, data) => instances[index]?.onmessage?.({ data: JSON.stringify(data) }),
      count: () => instances.length,
      restore: () => {
        if (before === undefined) delete (globalThis as { EventSource?: unknown }).EventSource
        else (globalThis as { EventSource?: unknown }).EventSource = before
      },
    }
  }

  const later = (ms: number) => new Promise((done) => setTimeout(done, ms))
  async function until(check: () => boolean, ms = 3000): Promise<void> {
    const deadline = Date.now() + ms
    while (!check() && Date.now() < deadline) await later(20)
  }

  /** Watch, connect, drop the stream, let `whileAway` happen, then come back. */
  async function dropAndReturn(whileAway: (remote: Awaited<ReturnType<typeof connect>>) => Promise<void>, settle = 400) {
    const streams = fakeStreams()
    const seen: string[] = []
    try {
      const remote = await connect()
      await remote.list()
      const stop = remote.watch!((change) =>
        seen.push(change.type === 'rename' ? `rename ${change.from} -> ${change.to}` : `${change.type} ${change.path}`),
      )
      streams.open(0)
      streams.fail(0)
      await whileAway(remote)
      await until(() => streams.count() > 1, 2500)
      if (streams.count() < 2) throw new Error('the stream never came back')
      streams.open(1)
      await later(settle)
      return { remote, seen, stop, streams }
    } catch (error) {
      streams.restore()
      throw error
    }
  }

  /**
   * `dropAndReturn`, with the first `failures` listings after the drop
   * answering 503, as a server does while its vault folder is not mounted.
   */
  async function dropAndReturnWith(whileAway: () => Promise<void>, failures: number) {
    const realFetch = globalThis.fetch
    let armed = false
    let left = failures
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (armed && left > 0 && new URL(url).pathname === '/api/files') {
        left -= 1
        return new Response(JSON.stringify({ error: 'The folder this vault lives in is not there.' }), { status: 503 })
      }
      return realFetch(input, init)
    }
    try {
      const result = await dropAndReturn(async () => {
        await whileAway()
        armed = true
      })
      const restore = result.streams.restore
      result.streams.restore = () => {
        globalThis.fetch = realFetch
        restore()
      }
      return result
    } catch (error) {
      globalThis.fetch = realFetch
      throw error
    }
  }

  it('announces what changed, appeared and went while it was away', async () => {
    const { remote, seen, stop, streams } = await dropAndReturn(async () => {
      await writeFile(join(vault, 'Home.md'), '# Home\n\nedited on another computer\n')
      await writeFile(join(vault, 'New.md'), '# New\n')
      await rm(join(vault, 'Ideas/Seed.md'))
    })
    try {
      await until(() => seen.length >= 3)
      expect(seen.sort()).toEqual(['remove Ideas/Seed.md', 'upsert Home.md', 'upsert New.md'])
      // Hearing about a change is not having seen it: until the note is read,
      // a save from this device must still be refused rather than overwrite it.
      await expect(remote.write('Home.md', '# mine\n')).rejects.toBeInstanceOf(RemoteConflict)
      expect(await onDisk('Home.md')).toContain('edited on another computer')
      stop()
    } finally {
      streams.restore()
      await rm(join(vault, 'New.md'), { force: true })
    }
  })

  it('announces a note renamed elsewhere while it was away as a rename, so an unsaved edit follows it', async () => {
    // Announced as a remove of the old name and an upsert of the new, a note
    // with an unsaved edit here kept its old name (the store ignores a remove
    // of a note it has unsaved edits in), and its next save brought that name
    // back beside the renamed note.
    const { remote, seen, stop, streams } = await dropAndReturn(async () => {
      const elsewhere = await connect()
      await elsewhere.list()
      await elsewhere.rename('Home.md', 'Start.md')
    })
    try {
      await until(() => seen.length >= 1)
      expect(seen).toEqual(['rename Home.md -> Start.md'])
      // Saved under the new name against the version this device saw, as a
      // rename heard live would have been.
      await remote.write('Start.md', '# Home\n\nSee [[Ideas/Seed]].\nmy unsaved edit\n')
      expect(await onDisk('Start.md')).toBe('# Home\n\nSee [[Ideas/Seed]].\nmy unsaved edit\n')
      expect(await filesInVault()).not.toContain('Home.md')
      stop()
    } finally {
      streams.restore()
      await rm(join(vault, 'Start.md'), { force: true })
    }
  })

  it('says nothing when nothing changed while it was away', async () => {
    const { seen, stop, streams } = await dropAndReturn(async () => {})
    try {
      expect(seen).toEqual([])
      stop()
    } finally {
      streams.restore()
    }
  })

  it('does not announce its own save, made while the stream was down, back to itself', async () => {
    const { seen, stop, streams } = await dropAndReturn(async (remote) => {
      await remote.write('Home.md', '# saved from this computer\n')
    })
    try {
      expect(seen).toEqual([])
      stop()
    } finally {
      streams.restore()
    }
  })

  it('announces every attachment that changed or appeared, each under its own path', async () => {
    // The store adds each announced attachment to its listing, and only that
    // one. Announcing the first alone (from when the store reloaded the whole
    // listing for any attachment) left the rest missing on this device —
    // broken images, and a name that looked free to the next paste.
    await writeFile(join(vault, 'one.png'), 'first')
    await writeFile(join(vault, 'two.png'), 'second')
    try {
      const { seen, stop, streams } = await dropAndReturn(async () => {
        await later(20) // a different mtime, which is what an attachment listing hashes
        await writeFile(join(vault, 'one.png'), 'first, changed')
        await writeFile(join(vault, 'two.png'), 'second, changed')
        await writeFile(join(vault, 'three.png'), 'third, new')
      })
      try {
        await until(() => seen.length >= 3)
        expect(seen.sort()).toEqual(['upsert one.png', 'upsert three.png', 'upsert two.png'])
        stop()
      } finally {
        streams.restore()
      }
    } finally {
      await rm(join(vault, 'one.png'), { force: true })
      await rm(join(vault, 'two.png'), { force: true })
      await rm(join(vault, 'three.png'), { force: true })
    }
  })

  it('leaves untouched attachments alone, whatever their hash looks like elsewhere', async () => {
    await writeFile(join(vault, 'still.png'), 'unchanged')
    try {
      const { seen, stop, streams } = await dropAndReturn(async () => {})
      try {
        expect(seen).toEqual([])
        stop()
      } finally {
        streams.restore()
      }
    } finally {
      await rm(join(vault, 'still.png'), { force: true })
    }
  })

  it('catches up on the first connection too, once it has a listing to compare with', async () => {
    // Opening a vault lists it and reads the bundle before the stream is
    // asked for; a save made elsewhere in between was announced to nobody
    // here, and the device went on showing the old note.
    const streams = fakeStreams()
    const seen: string[] = []
    try {
      const remote = await connect()
      await remote.list()
      const stop = remote.watch!((change) => seen.push(`${change.type} ${change.path}`))
      await writeFile(join(vault, 'Home.md'), '# changed before the stream opened\n')
      streams.open(0)
      await until(() => seen.length > 0, 1500)
      expect(seen).toEqual(['upsert Home.md'])
      stop()
    } finally {
      streams.restore()
    }
  })

  it('does not list the vault on the first connection when it has nothing to compare with', async () => {
    // Without a listing every file would look new.
    const streams = fakeStreams()
    const seen: string[] = []
    try {
      const remote = await connect()
      const stop = remote.watch!((change) => seen.push(String(change.path)))
      streams.open(0)
      await later(400)
      expect(seen).toEqual([])
      stop()
    } finally {
      streams.restore()
    }
  })

  it('tries the catch-up again until it works, rather than staying behind for good', async () => {
    // The stream can open while the listing cannot be had: a host restarted
    // before the drive holding the vault was mounted answers 503 for the
    // listing and 200 for the stream. One failed listing used to leave the
    // device stale, with no notice, until somebody reloaded.
    const { seen, stop, streams } = await dropAndReturnWith(async () => {
      await writeFile(join(vault, 'Home.md'), '# Home\n\nedited while the listing was failing\n')
    }, 1)
    try {
      await until(() => seen.length > 0, 4000)
      expect(seen[0]).toBe('upsert Home.md')
      stop()
    } finally {
      streams.restore()
    }
  })

  it('does not announce an attachment it uploaded itself back to itself', async () => {
    // Each such announcement reloads the whole vault in the store.
    const { seen, stop, streams } = await dropAndReturn(async (remote) => {
      // Node's Blob, not jsdom's: the fetch under test is Node's, which takes only its own.
      await remote.writeBinary('pasted.png', new NodeBlob(['png bytes'], { type: 'image/png' }) as unknown as Blob)
    })
    try {
      await later(400)
      expect(seen).toEqual([])
      stop()
    } finally {
      streams.restore()
      await rm(join(vault, 'pasted.png'), { force: true })
    }
  })
})

describe('a change heard about while this device has unsaved edits', () => {
  it('stays a conflict copy, and never writes over the other computer', async () => {
    const streams: { onmessage: ((event: { data: string }) => void) | null }[] = []
    ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
      onopen = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror = null
      constructor() {
        super()
        streams.push(this)
      }
      close(): void {}
    }
    try {
      const remote = await connect()
      await remote.list()
      remote.watch!(() => {})
      // The other computer saves Home.md, and the stream says so…
      const saved = await fetch(`${origin}/api/file?path=Home.md`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${TOKEN}`, 'x-spacelink-client': 'other' },
        body: '# from the other computer\n',
      })
      expect(saved.status).toBe(200)
      const hash = (saved.headers.get('etag') ?? '').replace(/"/g, '')
      expect(hash).not.toBe('')
      streams[0]?.onmessage?.({ data: JSON.stringify({ type: 'upsert', path: 'Home.md', hash, origin: 'other' }) })
      // …while this one still holds an unsaved edit, which the store keeps and
      // saves. Measured before: the save passed and the other version was gone.
      await expect(remote.write('Home.md', '# my unsaved edit\n')).rejects.toBeInstanceOf(RemoteConflict)
      expect(await onDisk('Home.md')).toBe('# from the other computer\n')
    } finally {
      delete (globalThis as { EventSource?: unknown }).EventSource
      for (const name of await filesInVault()) if (name.includes('(conflict')) await rm(join(vault, name), { force: true })
    }
  })
})

describe('a server that never answers', () => {
  it('is given up on within ten seconds by the probe, the sign-in and the sign-out alike', async () => {
    // An address nothing is listening at does not fail quickly: the fetch
    // hangs until the connection times out, which on some stacks is minutes.
    // Measured with a fetch that never settles: the probe and the sign-in
    // were both still pending after fifteen seconds, and the picker's Connect
    // button sat on "Opening…" for all of it.
    // Never answers — but is still a fetch: it honours the signal it is
    // given, as the real one does. A stand-in that ignored the signal would
    // hang whatever the code under test did, and show nothing.
    const silent = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
        }),
    )
    vi.stubGlobal('fetch', silent)
    try {
      const outcomes: Record<string, string> = { probe: 'still pending', signIn: 'still pending', signOut: 'still pending' }
      void probeServer('http://10.255.255.1:4899', 'x'.repeat(43)).then((r) => (outcomes.probe = r.ok ? 'ok' : r.error))
      void signIn('http://10.255.255.1:4899', 'me@example.com', 'a long enough password').then(
        (r) => (outcomes.signIn = r.ok ? 'ok' : r.error),
      )
      void signOut('http://10.255.255.1:4899', 'x'.repeat(43)).then(() => (outcomes.signOut = 'done'))

      await new Promise((done) => setTimeout(done, 11_000))

      expect(outcomes.probe, 'the probe never gave up').toMatch(/could not reach/i)
      expect(outcomes.signIn, 'the sign-in never gave up').toMatch(/could not reach/i)
      expect(outcomes.signOut, 'the sign-out never gave up').toBe('done')
      expect(silent).toHaveBeenCalledTimes(3)
    } finally {
      vi.unstubAllGlobals()
    }
  }, 20_000)
})

describe('a vault whose notes do not arrive', () => {
  const SILENCE = { first: 400, next: 200 }
  const NOTE = `${JSON.stringify({ type: 'note', path: 'Home.md', text: '# Home\n', hash: 'a', mtime: 1 })}\n`

  /** A server that says hello as the real one does, and answers `path` as it is told to. */
  async function standIn(path: string, answer: (response: ServerResponse) => void): Promise<RunningServer> {
    const server = createServer((request, response) => {
      const asked = request.url ?? ''
      if (asked.startsWith(path)) return answer(response)
      response.setHeader('content-type', 'application/json')
      if (asked.startsWith('/api/health')) return response.end('{"service":"spacelink"}')
      return response.end('{"name":"Notes","writable":true}')
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as { port: number }
    return {
      base: `http://127.0.0.1:${port}`,
      stop: () => {
        server.closeAllConnections()
        return new Promise((done) => server.close(() => done()))
      },
    }
  }

  /** What became of reading the vault, or that nothing did. */
  async function outcome(base: string, how: 'list' | 'readAll'): Promise<string> {
    const adapter = await createRemoteVault({ url: base, token: TOKEN, silenceMs: SILENCE })
    const read = async (): Promise<string> => {
      if (how === 'list') return `${(await adapter.list()).length} files`
      let notes = 0
      for await (const batch of adapter.readAll!()) notes += batch.size
      return `${notes} notes`
    }
    return Promise.race([
      read().catch((error: Error) => error.message),
      new Promise<string>((done) => setTimeout(() => done('still pending'), 2500)),
    ])
  }

  it('repeats what the server says is wrong, for the list and for the notes', async () => {
    const said = 'The folder this vault lives in is not there. Its drive may not be mounted.'
    for (const [path, how] of [['/api/files', 'list'], ['/api/bundle', 'readAll']] as const) {
      const server = await standIn(path, (response) => {
        response.statusCode = 503
        response.end(JSON.stringify({ error: said }))
      })
      try {
        expect(await outcome(server.base, how), how).toBe(said)
      } finally {
        await server.stop()
      }
    }
  })

  it('falls back on the status for an answer that is not the server’s own', async () => {
    const server = await standIn('/api/files', (response) => {
      response.statusCode = 502
      response.end('<html>Bad gateway</html>')
    })
    try {
      expect(await outcome(server.base, 'list')).toBe('The server could not list the vault (502).')
    } finally {
      await server.stop()
    }
  })

  it('says it lost the server when the connection breaks half-way', async () => {
    for (const [path, how] of [['/api/files', 'list'], ['/api/bundle', 'readAll']] as const) {
      const server = await standIn(path, (response) => {
        response.write(NOTE)
        setTimeout(() => response.destroy(), 50)
      })
      try {
        expect(await outcome(server.base, how), how).toContain(`Could not reach ${server.base}`)
      } finally {
        await server.stop()
      }
    }
  })

  it('gives up on a server that goes silent, before the first byte or after it', async () => {
    for (const [path, how] of [['/api/files', 'list'], ['/api/bundle', 'readAll']] as const) {
      for (const started of [false, true]) {
        const server = await standIn(path, (response) => {
          if (started) response.write(NOTE)
        })
        try {
          expect(await outcome(server.base, how), `${how}, ${started ? 'started' : 'never started'}`).toContain(
            `Could not reach ${server.base}`,
          )
        } finally {
          await server.stop()
        }
      }
    }
  }, 20_000)

  it('waits for a slow one for as long as something keeps arriving', async () => {
    // Nine pieces, 100 ms apart: more in all than either limit.
    const server = await standIn('/api/bundle', (response) => {
      let left = 9
      const timer = setInterval(() => {
        left -= 1
        response.write(NOTE.replace('Home.md', `${left}.md`))
        if (left > 0) return
        clearInterval(timer)
        response.end()
      }, 100)
    })
    try {
      expect(await outcome(server.base, 'readAll')).toBe('9 notes')
    } finally {
      await server.stop()
    }
  })

  it('does not count the time this device takes over what has arrived', async () => {
    const server = await standIn('/api/bundle', (response) => {
      // More than one batch, so that the reader below is slow in the middle.
      const notes = Array.from({ length: 600 }, (_, i) => NOTE.replace('Home.md', `${i}.md`))
      response.write(notes.slice(0, 599).join(''))
      setTimeout(() => response.end(notes[599]), 100)
    })
    try {
      const adapter = await createRemoteVault({ url: server.base, token: TOKEN, silenceMs: SILENCE })
      let notes = 0
      for await (const batch of adapter.readAll!()) {
        notes += batch.size
        await new Promise((done) => setTimeout(done, 3 * SILENCE.next))
      }
      expect(notes).toBe(600)
    } finally {
      await server.stop()
    }
  }, 20_000)

  it('repeats what the server says when it cannot open the vault at all', async () => {
    const server = await standIn('/api/vault', (response) => {
      response.statusCode = 503
      response.end('{"error":"The folder this vault lives in is not there."}')
    })
    try {
      const failure = await createRemoteVault({ url: server.base, token: TOKEN }).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(RemoteSaid)
      expect((failure as Error).message).toBe('The folder this vault lives in is not there.')
    } finally {
      await server.stop()
    }
  })
})

describe('what a vault was opened with', () => {
  it('is told of the adapter, and whether this window signed it out', async () => {
    const adapter = await connect()
    expect(connectionOf(adapter)).toEqual({ url: origin, token: TOKEN })
    expect(connectionOf(null)).toBeNull()
    expect(signedOutHere(adapter)).toBe(false)
    await signOut(origin, TOKEN)
    expect(signedOutHere(adapter)).toBe(true)
    // Accepted again: the server's own token is not ended by signing out.
    await connect()
    expect(signedOutHere(adapter)).toBe(false)
  })
})

describe('several devices saving against the same note', () => {
  /** Another device's save, as the server sees it. */
  const saveElsewhere = (path: string, body: string, client = 'another-device'): Promise<Response> =>
    fetch(`${origin}/api/file?path=${encodeURIComponent(path)}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${TOKEN}`, 'x-spacelink-client': client },
      body,
    })

  async function conflictCopies(): Promise<string[]> {
    return (await filesInVault()).filter((name) => name.includes('(conflict')).sort()
  }

  afterEach(async () => {
    vi.useRealTimers()
    for (const name of await conflictCopies()) await rm(join(vault, name), { force: true })
  })

  it('keeps every device’s version when two conflict in the same second', async () => {
    // The copy's name is stamped to the second. Two devices whose saves were
    // refused in the same second built the same name, and the second copy
    // replaced the first while both were told their version was kept.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 21, 14, 19, 24))
    const laptop = await connect()
    const desktop = await connect()
    await laptop.read('Home.md')
    await desktop.read('Home.md')
    expect((await saveElsewhere('Home.md', '# Home\n\nfrom the tablet\n')).status).toBe(200)

    const results = await Promise.allSettled([
      laptop.write('Home.md', '# Home\n\nfrom the laptop\n'),
      desktop.write('Home.md', '# Home\n\nfrom the desktop\n'),
    ])
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
    for (const result of results) {
      expect(result.status === 'rejected' && result.reason).toBeInstanceOf(RemoteConflict)
    }
    const copies = await conflictCopies()
    expect(copies).toHaveLength(2)
    const texts = await Promise.all(copies.map((name) => onDisk(name)))
    expect(texts.sort()).toEqual(['# Home\n\nfrom the desktop\n', '# Home\n\nfrom the laptop\n'])
    expect(await onDisk('Home.md')).toBe('# Home\n\nfrom the tablet\n')
  })

  it('never writes a conflict copy over a file that is already there', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 21, 14, 17, 53))
    const laptop = await connect()
    await laptop.read('Home.md')
    await saveElsewhere('Home.md', '# Home\n\nfirst elsewhere\n')
    const first = await laptop.write('Home.md', '# Home\n\nmine, first\n').then(
      () => null,
      (error: unknown) => error,
    )
    expect(first).toBeInstanceOf(RemoteConflict)
    const name = (first as RemoteConflict).conflictPath

    // Somebody else's file now sits under that very name, and this device
    // conflicts again within the same second.
    await writeFile(join(vault, name), 'somebody else’s file\n')
    await laptop.read('Home.md')
    await saveElsewhere('Home.md', '# Home\n\nsecond elsewhere\n')
    const second = await laptop.write('Home.md', '# Home\n\nmine, second\n').then(
      () => null,
      (error: unknown) => error,
    )
    expect(second).toBeInstanceOf(RemoteConflict)
    const other = (second as RemoteConflict).conflictPath
    expect(other).not.toBe(name)
    expect(await onDisk(name)).toBe('somebody else’s file\n')
    expect(await onDisk(other)).toBe('# Home\n\nmine, second\n')
  })

  it('does not take a refused save as having seen the other version', async () => {
    // A 409 carries the server's hash, but this device has not seen that
    // version. Learning it let the next save, made while the reader kept
    // typing, pass the check and replace the other device's text, which then
    // existed in no file at all.
    const laptop = await connect()
    await laptop.read('Home.md')
    await saveElsewhere('Home.md', '# Home\n\nthe other computer\n')
    await expect(laptop.write('Home.md', '# Home\n\nmine\n')).rejects.toBeInstanceOf(RemoteConflict)

    await expect(laptop.write('Home.md', '# Home\n\nmine, and more typed meanwhile\n')).rejects.toBeInstanceOf(RemoteConflict)
    expect(await onDisk('Home.md')).toBe('# Home\n\nthe other computer\n')
    const texts = await Promise.all((await conflictCopies()).map((name) => onDisk(name)))
    expect(texts.sort()).toEqual(['# Home\n\nmine\n', '# Home\n\nmine, and more typed meanwhile\n'])
  })

  it('does not write over a note made under the name of one deleted elsewhere', async () => {
    // Another device deletes Home.md, and a third makes a new Home.md. This
    // device, still holding an edit of the old one, knew no hash for the
    // path any more, and its save went out unconditional.
    const streams: { onmessage: ((event: { data: string }) => void) | null }[] = []
    ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
      onopen = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror = null
      constructor() {
        super()
        streams.push(this)
      }
      close(): void {}
    }
    try {
      const remote = await connect()
      await remote.list()
      remote.watch!(() => {})
      await rm(join(vault, 'Home.md'))
      streams[0]?.onmessage?.({ data: JSON.stringify({ type: 'remove', path: 'Home.md', origin: 'device-b' }) })
      expect((await saveElsewhere('Home.md', '# a brand new Home\n', 'device-c')).status).toBe(200)

      await expect(remote.write('Home.md', '# my edit of the old Home\n')).rejects.toBeInstanceOf(RemoteConflict)
      expect(await onDisk('Home.md')).toBe('# a brand new Home\n')
      const texts = await Promise.all((await conflictCopies()).map((name) => onDisk(name)))
      expect(texts).toEqual(['# my edit of the old Home\n'])
    } finally {
      delete (globalThis as { EventSource?: unknown }).EventSource
    }
  })

  it('does not write over a note another device made under a name this one never heard of', async () => {
    // A laptop wakes before its network is back and the reader starts today's
    // daily note. The name looks free (the check could not reach the server),
    // the create fails and is kept to be saved later. Meanwhile the desktop
    // makes the same note. The laptop had never seen that path, so its later
    // save went out unconditional and replaced the desktop's note.
    const laptop = await connect()
    await laptop.list()
    const realFetch = globalThis.fetch
    globalThis.fetch = () => Promise.reject(new TypeError('network is down'))
    try {
      await expect(laptop.exists('2026-12-22.md')).rejects.toThrow(/could not reach/i)
      await expect(laptop.write('2026-12-22.md', '# 2026-12-22\n\n')).rejects.toThrow(/could not reach/i)
    } finally {
      globalThis.fetch = realFetch
    }
    expect((await saveElsewhere('2026-12-22.md', '# 2026-12-22\n\nstand-up notes typed on the desktop\n')).status).toBe(200)

    await expect(laptop.write('2026-12-22.md', '# 2026-12-22\n\nlaptop line\n')).rejects.toBeInstanceOf(RemoteConflict)
    expect(await onDisk('2026-12-22.md')).toBe('# 2026-12-22\n\nstand-up notes typed on the desktop\n')
    const texts = await Promise.all((await conflictCopies()).map((name) => onDisk(name)))
    expect(texts).toEqual(['# 2026-12-22\n\nlaptop line\n'])
    await rm(join(vault, '2026-12-22.md'), { force: true })
  })

  it('still creates a note under a name nobody has, once it has listed the vault', async () => {
    const laptop = await connect()
    await laptop.list()
    await laptop.write('Fresh.md', '# Fresh\n')
    await laptop.write('Fresh.md', '# Fresh\n\nand a second save\n')
    expect(await onDisk('Fresh.md')).toBe('# Fresh\n\nand a second save\n')
    expect(await conflictCopies()).toEqual([])
    await rm(join(vault, 'Fresh.md'), { force: true })
  })

  it('does not write an attachment over one another device made under a name this one never heard of', async () => {
    // Pasted images are named by the second, cameras call every first photo
    // IMG_0001.jpg. A device that had not yet heard of another's attachment
    // wrote its own of the same name unconditionally, and the other device's
    // note then showed this one's picture.
    const laptop = await connect()
    const desktop = await connect()
    await laptop.list()
    await desktop.list()
    try {
      await desktop.writeBinary('IMG_0001.jpg', new NodeBlob(['photo from the desktop'], { type: 'image/jpeg' }) as unknown as Blob)
      const thrown = await laptop
        .writeBinary('IMG_0001.jpg', new NodeBlob(['photo from the laptop'], { type: 'image/jpeg' }) as unknown as Blob)
        .then(
          () => null,
          (error: unknown) => error,
        )
      expect(thrown).toBeInstanceOf(RemoteFileExists)
      expect(await onDisk('IMG_0001.jpg')).toBe('photo from the desktop')
      // The desktop's own attachment, which it knows, is still its to replace.
      await desktop.writeBinary('IMG_0001.jpg', new NodeBlob(['photo from the desktop, cropped'], { type: 'image/jpeg' }) as unknown as Blob)
      expect(await onDisk('IMG_0001.jpg')).toBe('photo from the desktop, cropped')
    } finally {
      await rm(join(vault, 'IMG_0001.jpg'), { force: true })
    }
  })

  it('still puts back a note deleted elsewhere when nobody has made a new one there', async () => {
    const remote = await connect()
    await remote.list()
    await remote.remove('Home.md')
    await remote.write('Home.md', '# back again\n')
    expect(await onDisk('Home.md')).toBe('# back again\n')
    expect(await conflictCopies()).toEqual([])
  })

  it('does not delete a note that changed on another device since this one saw it', async () => {
    const remote = await connect()
    await remote.list()
    await saveElsewhere('Home.md', '# Home\n\nedited elsewhere\n')

    const thrown = await remote.remove('Home.md').then(
      () => null,
      (error: unknown) => error,
    )
    expect(thrown).toBeInstanceOf(RemoteDeleteConflict)
    expect((thrown as Error).message).toMatch(/Home/)
    expect(await onDisk('Home.md')).toBe('# Home\n\nedited elsewhere\n')

    // Once it has seen that version, deleting it is the reader's choice.
    await remote.read('Home.md')
    await remote.remove('Home.md')
    expect(await filesInVault()).not.toContain('Home.md')
  })

  it('deletes a note whose own save is still on its way back, rather than calling it changed elsewhere', async () => {
    // The reader types, the autosave goes out, and they delete the note
    // before its answer is back. The server already holds that save, but this
    // device does not know its hash yet: a delete sent now carried the old
    // one, was refused, and the reader was told another device had changed a
    // note nobody else had touched.
    const remote = await connect()
    await remote.list()
    const realFetch = globalThis.fetch
    let releaseSave: () => void = () => {}
    const saveAnswered = new Promise<void>((resolve) => {
      releaseSave = resolve
    })
    globalThis.fetch = async (input, init) => {
      const response = await realFetch(input, init)
      if (init?.method === 'PUT') await saveAnswered
      return response
    }
    try {
      const saving = remote.write('Home.md', '# Home\n\ntyped just now\n')
      // The save has landed on disk; only its answer is held back.
      const deadline = Date.now() + 3000
      while ((await onDisk('Home.md')) !== '# Home\n\ntyped just now\n' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      const deleting = remote.remove('Home.md')
      setTimeout(releaseSave, 50)
      await saving
      await deleting
    } finally {
      releaseSave()
      globalThis.fetch = realFetch
    }
    expect(await filesInVault()).not.toContain('Home.md')
  })

  it('renames a note whose own save is still on its way back without leaving that save’s hash behind', async () => {
    // The reader types, the autosave goes out, and they rename the note before
    // its answer is back. The rename carried the hash from before the save to
    // the new name, and the save's answer then filed its own hash under the
    // old name: the next save of the new name was refused as a conflict, and
    // a note created later under the old name was refused too, ending up only
    // in a conflict copy.
    await writeFile(join(vault, 'Draft.md'), '# Draft\n')
    const remote = await connect()
    await remote.list()
    const realFetch = globalThis.fetch
    let releaseSave: () => void = () => {}
    const saveAnswered = new Promise<void>((resolve) => {
      releaseSave = resolve
    })
    globalThis.fetch = async (input, init) => {
      const response = await realFetch(input, init)
      if (init?.method === 'PUT') await saveAnswered
      return response
    }
    try {
      const saving = remote.write('Draft.md', '# Draft\n\ntyped just now\n')
      const deadline = Date.now() + 3000
      while ((await onDisk('Draft.md')) !== '# Draft\n\ntyped just now\n' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      const renaming = remote.rename('Draft.md', 'Plan.md')
      setTimeout(releaseSave, 50)
      await saving
      await renaming
      // What the store does once the save is answered and the note is no
      // longer under its old name: take the old file away, in case the save
      // put it back. It must not take away the note before it is renamed.
      await remote.remove('Draft.md').catch(() => {})
    } finally {
      releaseSave()
      globalThis.fetch = realFetch
    }
    await remote.write('Plan.md', '# Draft\n\ntyped just now\nand more\n')
    await remote.write('Draft.md', '# A new draft\n')
    expect({
      plan: await onDisk('Plan.md'),
      draft: await onDisk('Draft.md'),
      copies: await conflictCopies(),
    }).toEqual({
      plan: '# Draft\n\ntyped just now\nand more\n',
      draft: '# A new draft\n',
      copies: [],
    })
    await rm(join(vault, 'Plan.md'), { force: true })
    await rm(join(vault, 'Draft.md'), { force: true })
  })

  it('recognises its own save whose answer was lost, rather than calling it another device’s edit', async () => {
    // Flaky Wi-Fi: the save reaches the server and is written, but the answer
    // never comes back. The reader types on, and the next save — different
    // text, the old hash — was refused against this device's own save: a
    // conflict copy of its own words, and a toast about another device.
    const remote = await connect()
    await remote.list()
    const realFetch = globalThis.fetch
    let puts = 0
    globalThis.fetch = async (input, init) => {
      const response = await realFetch(input, init)
      if (init?.method === 'PUT' && ++puts === 1) throw new TypeError('the answer was lost')
      return response
    }
    try {
      await expect(remote.write('Home.md', '# Home\n\nfirst\n')).rejects.toThrow(/could not reach/i)
      expect(await onDisk('Home.md')).toBe('# Home\n\nfirst\n')
      await remote.write('Home.md', '# Home\n\nfirst\nand more\n')
    } finally {
      globalThis.fetch = realFetch
    }
    expect(await onDisk('Home.md')).toBe('# Home\n\nfirst\nand more\n')
    expect(await conflictCopies()).toEqual([])
  })

  it('still keeps a copy when the save whose answer was lost was overtaken by another device', async () => {
    const remote = await connect()
    await remote.list()
    const realFetch = globalThis.fetch
    let puts = 0
    globalThis.fetch = async (input, init) => {
      const response = await realFetch(input, init)
      if (init?.method === 'PUT' && ++puts === 1) throw new TypeError('the answer was lost')
      return response
    }
    try {
      await expect(remote.write('Home.md', '# Home\n\nfirst\n')).rejects.toThrow(/could not reach/i)
      expect((await saveElsewhere('Home.md', '# Home\n\nthe other computer\n')).status).toBe(200)
      await expect(remote.write('Home.md', '# Home\n\nfirst\nand more\n')).rejects.toBeInstanceOf(RemoteConflict)
    } finally {
      globalThis.fetch = realFetch
    }
    expect(await onDisk('Home.md')).toBe('# Home\n\nthe other computer\n')
    const texts = await Promise.all((await conflictCopies()).map((name) => onDisk(name)))
    expect(texts).toEqual(['# Home\n\nfirst\nand more\n'])
  })

  it('keeps the hash of the newer read when two reads of one note come back out of order', async () => {
    const remote = await connect()
    await remote.list()
    const realFetch = globalThis.fetch
    let reads = 0
    let releaseFirst: () => void = () => {}
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    globalThis.fetch = async (input, init) => {
      const response = await realFetch(input, init)
      if ((init?.method ?? 'GET') === 'GET' && String(input).includes('/api/file?') && ++reads === 1) await firstHeld
      return response
    }
    try {
      expect((await saveElsewhere('Home.md', '# Home\n\nv1\n')).status).toBe(200)
      const first = remote.read('Home.md')
      while (reads < 1) await new Promise((resolve) => setTimeout(resolve, 5))
      expect((await saveElsewhere('Home.md', '# Home\n\nv1\nv2\n')).status).toBe(200)
      expect(await remote.read('Home.md')).toBe('# Home\n\nv1\nv2\n')
      releaseFirst()
      expect(await first).toBe('# Home\n\nv1\n')
    } finally {
      releaseFirst()
      globalThis.fetch = realFetch
    }
    // Saved on the version this device read last.
    await remote.write('Home.md', '# Home\n\nv1\nv2\nmine\n')
    expect(await onDisk('Home.md')).toBe('# Home\n\nv1\nv2\nmine\n')
    expect(await conflictCopies()).toEqual([])
  })

  it('does not conflict with its own earlier save of the same note that is still on its way back', async () => {
    // A slow link: the autosave goes out, the reader types on, and the next
    // autosave fires before the first one's answer is back. Both carried the
    // hash from before the first, so the server — already holding the first —
    // refused the second, and this device made a conflict copy of its own
    // text and told the reader another device had changed the note.
    const remote = await connect()
    await remote.list()
    const realFetch = globalThis.fetch
    let puts = 0
    globalThis.fetch = async (input, init) => {
      const response = await realFetch(input, init)
      if (init?.method === 'PUT' && ++puts === 1) await new Promise((resolve) => setTimeout(resolve, 300))
      return response
    }
    try {
      const first = remote.write('Home.md', '# Home\n\nA1\n')
      await new Promise((resolve) => setTimeout(resolve, 50))
      const second = remote.write('Home.md', '# Home\n\nA1\nA2\n')
      await Promise.all([first, second])
    } finally {
      globalThis.fetch = realFetch
    }
    expect(await onDisk('Home.md')).toBe('# Home\n\nA1\nA2\n')
    expect(await conflictCopies()).toEqual([])
  })

  describe('a save asked for while one of the same note is on its way', () => {
    const BASE = '# Home\n\nSee [[Ideas/Seed]].\n'
    const A1 = `${BASE}A1\n`

    /** Asks for A1 and, while that is on its way, for `then`. Resolves to the texts that were sent. */
    async function sentFor(then: (remote: VaultAdapter) => Promise<unknown>[]): Promise<string[]> {
      const remote = await connect()
      await remote.list()
      await remote.read('Home.md')
      const realFetch = globalThis.fetch
      const sent: string[] = []
      let answer: () => void = () => {}
      const held = new Promise<void>((resolve) => {
        answer = resolve
      })
      globalThis.fetch = async (input, init) => {
        if (init?.method !== undefined) sent.push(init.method === 'PUT' ? String(init.body) : init.method)
        const response = await realFetch(input, init)
        if (sent.length === 1) await held
        return response
      }
      try {
        const first = remote.write('Home.md', A1, BASE)
        await vi.waitFor(() => expect(sent).toHaveLength(1))
        const others = then(remote)
        await new Promise((resolve) => setTimeout(resolve, 50))
        answer()
        await Promise.all([first, ...others])
      } finally {
        answer()
        globalThis.fetch = realFetch
      }
      expect(await conflictCopies()).toEqual([])
      return sent
    }

    it('is not sent when it is the very same one', async () => {
      expect(await sentFor((remote) => [remote.write('Home.md', A1, BASE), remote.write('Home.md', A1, BASE)])).toEqual([A1])
      expect(await onDisk('Home.md')).toBe(A1)
    })

    it('is sent when its text is another, or the text it was typed on', async () => {
      const A2 = `${A1}A2\n`
      expect(await sentFor((remote) => [remote.write('Home.md', A2, BASE)])).toEqual([A1, A2])
      await writeFile(join(vault, 'Home.md'), BASE)
      expect(await sentFor((remote) => [remote.write('Home.md', A1, A1)])).toEqual([A1, A1])
    })

    it('is sent when something else waits behind that one', async () => {
      // The delete goes first, and the note is then there again.
      expect(await sentFor((remote) => [remote.remove('Home.md', A1), remote.write('Home.md', A1, BASE)])).toEqual([
        A1,
        'DELETE',
        A1,
      ])
      expect(await onDisk('Home.md')).toBe(A1)
      // Typed on, and taken back again before that was sent: the first text is the last.
      await writeFile(join(vault, 'Home.md'), BASE)
      const sent = await sentFor((remote) => [remote.write('Home.md', `${A1}A2\n`, BASE), remote.write('Home.md', A1, BASE)])
      expect(sent).toEqual([A1, A1])
      expect(await onDisk('Home.md')).toBe(A1)
    })
  })
})

describe('two copies of the app open in one browser', () => {
  it('each hears the other’s saves', async () => {
    // Both share one localStorage. An id kept there made each window drop
    // the other's saves as its own, so the second window kept the old text
    // and turned its next edit into a conflict copy.
    const clients = new Map<number, string>()
    const realFetch = globalThis.fetch
    let current = 0
    globalThis.fetch = async (input, init) => {
      const header = new Headers(init?.headers).get('x-spacelink-client')
      if (header) clients.set(current, header)
      return realFetch(input, init)
    }
    const streams: { onmessage: ((event: { data: string }) => void) | null }[] = []
    ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
      onopen = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror = null
      constructor() {
        super()
        streams.push(this)
      }
      close(): void {}
    }
    try {
      const first = await connect()
      const second = await connect()
      const heard: string[] = []
      second.watch!((change) => heard.push(`${change.type} ${change.path}`))

      current = 1
      await first.write('Home.md', '# Home\n\nsaved in the first window\n')
      current = 2
      await second.read('Home.md')
      expect(clients.get(1)).toBeTruthy()
      expect(clients.get(1)).not.toBe(clients.get(2))

      // The server tags the broadcast with the first window's id.
      streams[0]?.onmessage?.({ data: JSON.stringify({ type: 'upsert', path: 'Home.md', origin: clients.get(1) }) })
      expect(heard).toEqual(['upsert Home.md'])
    } finally {
      globalThis.fetch = realFetch
      delete (globalThis as { EventSource?: unknown }).EventSource
    }
  })
})

describe('a folder whose name starts with a space', () => {
  afterEach(async () => {
    await rm(join(vault, ' Inbox'), { recursive: true, force: true })
  })

  it('is addressed exactly as the server lists it', async () => {
    // A leading space is a common way to sort a folder first. Trimmed, the
    // path named `Inbox/…`, which is not in the vault: reads failed, live
    // changes never matched the note, and a save made a conflict copy in a
    // new `Inbox` folder beside the real one.
    await mkdir(join(vault, ' Inbox'), { recursive: true })
    await writeFile(join(vault, ' Inbox', 'todo.md'), '- [ ] milk\n')
    const streams: { onmessage: ((event: { data: string }) => void) | null }[] = []
    ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
      onopen = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror = null
      constructor() {
        super()
        streams.push(this)
      }
      close(): void {}
    }
    try {
      const remote = await connect()
      const paths = (await remote.list()).map((file) => file.path)
      expect(paths).toContain(' Inbox/todo.md')
      expect(await remote.read(' Inbox/todo.md')).toBe('- [ ] milk\n')

      await remote.write(' Inbox/todo.md', '- [x] milk\n')
      expect(await readFile(join(vault, ' Inbox', 'todo.md'), 'utf8')).toBe('- [x] milk\n')
      const { readdir } = await import('node:fs/promises')
      expect((await readdir(vault)).filter((name) => name.trim() === 'Inbox')).toEqual([' Inbox'])

      const heard: string[] = []
      remote.watch!((change) => heard.push(String(change.path)))
      streams[0]?.onmessage?.({ data: JSON.stringify({ type: 'upsert', path: ' Inbox/todo.md', origin: 'other' }) })
      expect(heard).toEqual([' Inbox/todo.md'])
    } finally {
      delete (globalThis as { EventSource?: unknown }).EventSource
    }
  })
})

/**
 * Wait in real time for the network, with or without a faked clock. A faked
 * clock is kept moving at the real one's pace meanwhile: the HTTP client's own
 * timers are on it too, and a request stalls until they move.
 */
/**
 * Count the vault listings answered from here on, read to the end — so a test
 * can wait for a catch-up to have had its answer rather than guess how long
 * that takes on a busy machine.
 */
function countListings(): { readonly answered: number; restore(): void } {
  const realFetch = globalThis.fetch
  const counter = { answered: 0, restore: () => void (globalThis.fetch = realFetch) }
  globalThis.fetch = async (input, init) => {
    const response = await realFetch(input, init)
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (new URL(url).pathname !== '/api/files') return response
    const body = await response.text()
    counter.answered += 1
    return new Response(body, { status: response.status, headers: response.headers })
  }
  return counter
}

async function untilReal(check: () => boolean, ms = 5000): Promise<void> {
  const started = performance.now()
  let moved = 0
  while (!check() && performance.now() - started < ms) {
    const behind = Math.floor(performance.now() - started) - moved
    if (vi.isFakeTimers() && behind > 0) {
      moved += behind
      await vi.advanceTimersByTimeAsync(behind)
    }
    await new Promise((done) => setImmediate(done))
  }
}

describe('the change stream, when it goes quiet', () => {
  /*
   * A connection can die without a goodbye — a laptop asleep, Wi-Fi roaming, a
   * NAT that forgot the mapping — and `EventSource` then reports nothing at
   * all. The server beats (`event: ping`, at once and every 25 s), so silence
   * is the sign. These run on fake timers and a fake clock, against the real
   * server for the listings a catch-up makes.
   */

  /** A stand-in for `EventSource` that can beat, talk, fail and be counted. */
  function quietStreams() {
    class Fake extends EventTarget {
      closed = false
      onopen: (() => void) | null = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      constructor(public url: string) {
        super()
        instances.push(this)
      }
      close(): void {
        this.closed = true
      }
    }
    const instances: Fake[] = []
    const before = (globalThis as { EventSource?: unknown }).EventSource
    ;(globalThis as { EventSource?: unknown }).EventSource = Fake
    // A closed EventSource delivers nothing more, and neither does this.
    const live = (index: number) => {
      const instance = instances[index]
      if (!instance) throw new Error(`there is no stream ${index}`)
      return instance.closed ? null : instance
    }
    return {
      open: (index: number) => void live(index)?.onopen?.(),
      ping: (index: number) => void live(index)?.dispatchEvent(new Event('ping')),
      say: (index: number, data: unknown) => void live(index)?.onmessage?.({ data: JSON.stringify(data) }),
      fail: (index: number) => void live(index)?.onerror?.(),
      closed: (index: number) => instances[index]?.closed ?? false,
      count: () => instances.length,
      live: () => instances.filter((instance) => !instance.closed).length,
      restore: () => {
        if (before === undefined) delete (globalThis as { EventSource?: unknown }).EventSource
        else (globalThis as { EventSource?: unknown }).EventSource = before
      },
    }
  }


  /** The machine sleeps: the clock moves on, and no timer runs. */
  const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms)

  function pageShown(state: 'visible' | 'hidden'): void {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  let streams: ReturnType<typeof quietStreams>
  let realFetch: typeof fetch

  beforeEach(() => {
    streams = quietStreams()
    realFetch = globalThis.fetch
  })

  /** Watchers still held when a test ends early, let go so they cannot act in the next. */
  const held: (() => void)[] = []

  afterEach(() => {
    for (const stop of held.splice(0)) stop()
    vi.useRealTimers()
    streams.restore()
    globalThis.fetch = realFetch
    delete (document as { visibilityState?: unknown }).visibilityState
  })

  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }

  /**
   * The server runs in this process, and so does what carries the requests.
   * On a busy machine one of their timers was set on the faked clock and
   * counted as one the vault had left behind. Only the app's own go there.
   */
  function fakeOnlyOurClock(): void {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const faked = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
    const others = new Set<unknown>()
    globalThis.setTimeout = ((...asked: Parameters<typeof setTimeout>) => {
      const by = new Error().stack?.split('\n')[2] ?? ''
      if (/[\\/]src[\\/]core[\\/]/.test(by)) return faked.setTimeout(...asked)
      const timer = real.setTimeout(...asked)
      others.add(timer)
      return timer
    }) as typeof setTimeout
    globalThis.clearTimeout = ((timer: Parameters<typeof clearTimeout>[0]) =>
      others.delete(timer) ? real.clearTimeout(timer) : faked.clearTimeout(timer)) as typeof clearTimeout
    // Vitest puts the real ones back only where it finds its own.
    held.push(() => Object.assign(globalThis, faked))
  }

  /** Connect for real, then hand the clock to the test and start watching. */
  async function watching() {
    const remote = await connect()
    await remote.list()
    fakeOnlyOurClock()
    const listings = countListings()
    const seen: string[] = []
    const stop = remote.watch!((change) => seen.push(`${change.type} ${change.path ?? ''}`.trim()))
    held.push(stop)
    /** Open the stream, hear the server beat, and let the opening catch-up have its answer. */
    const opened = async (index = 0) => {
      const before = listings.answered
      streams.open(index)
      streams.ping(index)
      await untilReal(() => listings.answered > before)
      await untilReal(() => false, 20)
    }
    return { remote, seen, stop, opened }
  }

  it('gives up on a stream that has gone silent, reconnects, and catches up on what it missed', async () => {
    const { seen, stop, opened } = await watching()
    await opened()
    expect(seen, 'the opening catch-up found something').toEqual([])

    // Another computer saves, and the announcement is lost with the connection.
    await writeFile(join(vault, 'Home.md'), '# Home\n\nedited while this laptop slept\n')
    streams.ping(0) // the last word it hears

    await vi.advanceTimersByTimeAsync(STALE_AFTER_MS - 1)
    expect(streams.closed(0), 'given up before the allowance was spent').toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(streams.closed(0), 'a silent stream was kept open').toBe(true)

    // The ordinary reconnect, after the ordinary first back-off.
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams.count(), 'it never reconnected').toBe(2)
    streams.open(1)
    await untilReal(() => seen.includes('upsert Home.md'))
    expect(seen).toEqual(['upsert Home.md'])
    stop()
  })

  it('keeps a stream that beats, however long nothing else happens', async () => {
    const { stop } = await watching()
    streams.open(0)
    streams.ping(0)
    streams.say(0, { type: 'upsert', path: 'First.md', hash: 'x', origin: 'other' })
    for (let beat = 0; beat < 24; beat += 1) {
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS)
      streams.ping(0)
    }
    // Ten minutes of nothing but heartbeats: still the one stream.
    expect(streams.count()).toBe(1)
    expect(streams.closed(0)).toBe(false)

    // An event is as good a sign of life as a heartbeat.
    for (let change = 0; change < 6; change += 1) {
      await vi.advanceTimersByTimeAsync(STALE_AFTER_MS - 1000)
      streams.say(0, { type: 'upsert', path: `Live ${change}.md`, hash: 'x', origin: 'other' })
    }
    expect(streams.count()).toBe(1)
    expect(streams.closed(0)).toBe(false)

    // And it was the beats and the events that kept it: once they stop, it goes.
    await vi.advanceTimersByTimeAsync(STALE_AFTER_MS)
    expect(streams.closed(0)).toBe(true)
    stop()
  })

  it('watches a stream that comes back from its first moment, so one that hangs while connecting is retried', async () => {
    const { stop } = await watching()
    streams.open(0)
    streams.ping(0)
    streams.fail(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams.count()).toBe(2)
    // Stream 1 never opens and never says a word.
    await vi.advanceTimersByTimeAsync(STALE_AFTER_MS)
    expect(streams.closed(1), 'a connection that never opened was waited on for good').toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(streams.count()).toBe(3)
    stop()
  })

  it('leaves no timer running and no page listener behind once the last watcher goes', async () => {
    const { stop, opened } = await watching()
    await opened()
    // Long enough for the HTTP client's own timers, from the catch-up's
    // listing, to run out: the count below is then this adapter's alone.
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS)
    streams.ping(0)
    expect(vi.getTimerCount(), 'the watchdog is not armed').toBeGreaterThan(0)
    stop()
    expect(vi.getTimerCount(), 'a timer outlived the vault').toBe(0)

    sleep(10 * 60_000)
    pageShown('visible')
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(streams.count(), 'something reconnected a closed vault').toBe(1)
    expect(streams.live()).toBe(0)
  })

  it('leaves no timer behind when the last watcher goes while it is reconnecting', async () => {
    const { stop, opened } = await watching()
    await opened()
    // The credential check a drop makes is answered here, without the network,
    // so the HTTP client starts no timers of its own; the ones the catch-up's
    // listing started run out within the first beat.
    const answering = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (new URL(url).pathname === '/api/auth/me') return new Response('{}', { status: 200 })
      return answering(input, init)
    }
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS)
    streams.ping(0)
    await vi.advanceTimersByTimeAsync(STALE_AFTER_MS)
    expect(streams.closed(0)).toBe(true)
    expect(vi.getTimerCount(), 'no reconnect is waiting').toBeGreaterThan(0)
    stop()
    expect(vi.getTimerCount(), 'a timer outlived the vault').toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(streams.count()).toBe(1)
  })

  it('leaves a stream from an older server alone: it never beats, so its silence is only quiet', async () => {
    // Decided: against a server without the named heartbeat the stream
    // behaves exactly as it always did. Reconnecting it every minute would
    // cost a listing a minute for every device, for a server that is fine.
    const { stop } = await watching()
    streams.open(0)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    sleep(10 * 60_000)
    pageShown('visible')
    expect(streams.count(), 'a quiet stream from an older server was torn down').toBe(1)
    expect(streams.closed(0)).toBe(false)

    // And it still comes back from a drop it is told about.
    streams.fail(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams.count()).toBe(2)
    stop()
  })

  it('drops a stale stream the moment the page is shown again after a sleep', async () => {
    // A timer does not run while the machine sleeps, so the watchdog alone
    // would wait out whatever it had left after the lid opens. The wall clock
    // has moved on, and showing the page is when it is checked.
    const { stop } = await watching()
    streams.open(0)
    streams.ping(0)

    sleep(30_000)
    pageShown('visible')
    expect(streams.closed(0), 'a stream heard from 30 s ago was dropped').toBe(false)

    sleep(STALE_AFTER_MS)
    pageShown('hidden')
    expect(streams.closed(0), 'dropped while still hidden').toBe(false)
    pageShown('visible')
    expect(streams.closed(0), 'the page came back to a stale stream and kept it').toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams.count()).toBe(2)
    stop()
  })

  it('drops a stale stream when the network comes back', async () => {
    const { stop } = await watching()
    streams.open(0)
    streams.ping(0)
    window.dispatchEvent(new Event('online'))
    expect(streams.closed(0), 'a fresh stream was dropped').toBe(false)
    sleep(STALE_AFTER_MS + 1)
    window.dispatchEvent(new Event('online'))
    expect(streams.closed(0)).toBe(true)
    stop()
  })

  it('brings a reconnect forward when the network comes back, rather than waiting out the back-off', async () => {
    const { stop } = await watching()
    streams.open(0)
    streams.ping(0)
    streams.fail(0) // back in 1 s
    await vi.advanceTimersByTimeAsync(1000)
    streams.fail(1) // 2 s
    await vi.advanceTimersByTimeAsync(2000)
    streams.fail(2) // 4 s, and the Wi-Fi comes back now
    expect(streams.count()).toBe(3)
    window.dispatchEvent(new Event('online'))
    expect(streams.count(), 'the network came back and it still waited').toBe(4)
    // One stream, not two: the pending reconnect was the one brought forward.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(streams.count()).toBe(4)
    expect(streams.live()).toBe(1)
    stop()
  })

  it('stops for good, and says so, when the stream it gave up on had been signed out', async () => {
    const { seen, stop, opened } = await watching()
    const answering = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (new URL(url).pathname === '/api/auth/me') {
        return new Response(JSON.stringify({ error: 'A valid access token is required.' }), { status: 401 })
      }
      return answering(input, init)
    }
    await opened()
    await vi.advanceTimersByTimeAsync(STALE_AFTER_MS)
    expect(streams.closed(0)).toBe(true)
    await untilReal(() => seen.some((line) => line.startsWith('refused')))
    expect(seen).toEqual(['refused'])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(streams.count(), 'a refused device kept reconnecting').toBe(1)
    // Others ask the server just now, over new connections: the timers of those are not the vault's.
    await Promise.all(Array.from({ length: 8 }, async () => (await realFetch(`${origin}/api/health`)).text()))
    expect(vi.getTimerCount()).toBe(0)
    stop()
  })
})

describe('a connection that freezes without a word, against the real server', () => {
  /*
   * The whole of it, end to end: the real server's bytes, read by an
   * `EventSource` built on `fetch` (jsdom has none), through a TCP proxy that
   * can stop forwarding a connection without closing it — which is what a
   * sleeping laptop or a NAT that forgot the mapping looks like from both
   * ends. Only the watchdog's clock is faked; the heartbeat that tells the
   * client this server beats is the one the server really sends.
   */

  /** Just enough of `EventSource`, on `fetch`, to read the real stream. */
  function fetchEventSources() {
    class FetchEventSource extends EventTarget {
      onopen: (() => void) | null = null
      onmessage: ((event: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      closed = false
      pings = 0
      private readonly controller = new AbortController()
      constructor(public url: string) {
        super()
        sources.push(this)
        void this.run()
      }
      private async run(): Promise<void> {
        try {
          const response = await fetch(this.url, { signal: this.controller.signal })
          if (response.status !== 200 || !response.body) throw new Error(`answered ${response.status}`)
          if (this.closed) return
          this.onopen?.()
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
              const block = buffer.slice(0, end)
              buffer = buffer.slice(end + 2)
              let type = 'message'
              let data: string | null = null
              for (const line of block.split('\n')) {
                if (line.startsWith(':')) continue
                const colon = line.indexOf(':')
                const field = colon === -1 ? line : line.slice(0, colon)
                const text = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
                if (field === 'event') type = text || 'message'
                if (field === 'data') data = data === null ? text : `${data}\n${text}`
              }
              if (data === null || this.closed) continue
              if (type === 'message') this.onmessage?.({ data })
              else {
                if (type === 'ping') this.pings += 1
                this.dispatchEvent(new MessageEvent(type, { data }))
              }
            }
          }
          throw new Error('the stream ended')
        } catch {
          if (!this.closed) this.onerror?.()
        }
      }
      close(): void {
        this.closed = true
        this.controller.abort()
      }
    }
    const sources: FetchEventSource[] = []
    const before = (globalThis as { EventSource?: unknown }).EventSource
    ;(globalThis as { EventSource?: unknown }).EventSource = FetchEventSource
    return {
      sources,
      restore: () => {
        for (const source of sources) source.close()
        if (before === undefined) delete (globalThis as { EventSource?: unknown }).EventSource
        else (globalThis as { EventSource?: unknown }).EventSource = before
      },
    }
  }

  /**
   * A TCP proxy to `target`. `freeze()` stops it forwarding, either way, on
   * every change-stream connection open at that moment — bytes are read and
   * dropped, nothing is closed — while every other connection, and every one
   * made afterwards, carries on.
   */
  async function freezingProxy(target: string) {
    const { hostname, port } = new URL(target)
    const pairs: { client: Socket; server: Socket; events: boolean; frozen: boolean }[] = []
    const proxy = createSocketServer((client) => {
      const server = connectSocket(Number(port), hostname)
      const pair = { client, server, events: false, frozen: false }
      pairs.push(pair)
      client.on('data', (chunk: Buffer) => {
        // A kept-alive connection can carry a listing first and the stream
        // after it, so any request on it can make it the stream's.
        if (chunk.toString('latin1').startsWith('GET /api/events')) pair.events = true
        if (!pair.frozen) server.write(chunk)
      })
      server.on('data', (chunk: Buffer) => {
        if (!pair.frozen) client.write(chunk)
      })
      client.on('close', () => pair.frozen || server.destroy())
      server.on('close', () => pair.frozen || client.destroy())
      client.on('error', () => {})
      server.on('error', () => {})
    })
    await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done))
    const address = proxy.address() as { port: number }
    return {
      url: `http://127.0.0.1:${address.port}`,
      freeze: () => {
        let frozen = 0
        for (const pair of pairs) {
          if (pair.events && !pair.client.destroyed) {
            pair.frozen = true
            frozen += 1
          }
        }
        return frozen
      },
      close: async () => {
        for (const { client, server } of pairs) {
          client.destroy()
          server.destroy()
        }
        await new Promise((done) => proxy.close(done))
      },
    }
  }


  afterEach(() => {
    vi.useRealTimers()
  })

  it('hears another device’s edit once the watchdog has given up on the frozen stream', async () => {
    const proxy = await freezingProxy(origin)
    const { sources, restore } = fetchEventSources()
    let listings: ReturnType<typeof countListings> | null = null
    try {
      const laptop = await createRemoteVault({ url: proxy.url, token: TOKEN })
      await laptop.list()
      // The adapter's timers on the test's clock from here; the network on its own.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      listings = countListings()
      const seen: string[] = []
      const stop = laptop.watch!((change) => {
        // Not what this test's own files make the server say, which comes late on a busy PC.
        if (change.path !== 'Ideas/Seed.md') seen.push(`${change.type} ${change.path ?? ''}`.trim())
      })
      // The real server's first heartbeat, which tells the client it beats.
      await untilReal(() => (sources[0]?.pings ?? 0) > 0)
      expect(sources[0]?.pings, 'the server never sent a heartbeat').toBeGreaterThan(0)
      await untilReal(() => listings!.answered > 0) // the opening catch-up
      await untilReal(() => false, 20)
      expect(seen, 'the opening catch-up found something').toEqual([])

      // The lid closes, or the NAT forgets: nothing more gets through, and
      // nothing says so to either end.
      expect(proxy.freeze(), 'no change stream to freeze').toBe(1)

      // Another computer saves; the server announces it into the void.
      const saved = await fetch(`${origin}/api/file?path=Home.md`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${TOKEN}`, 'x-spacelink-client': 'the-desktop' },
        body: '# Home\n\nsaved on the desktop while the laptop was away\n',
      })
      expect(saved.status).toBe(200)
      await untilReal(() => false, 500)
      expect(seen, 'the frozen stream delivered after all').toEqual([])

      // Two and a half beats of silence later the watchdog gives up on it,
      // the stream comes back through a fresh connection, and the catch-up
      // finds what was missed.
      await vi.advanceTimersByTimeAsync(STALE_AFTER_MS + 1000)
      await untilReal(() => seen.includes('upsert Home.md'))
      expect(seen).toEqual(['upsert Home.md'])
      expect(sources.length).toBe(2)
      expect(sources[0]?.closed).toBe(true)
      stop()
    } finally {
      vi.useRealTimers()
      listings?.restore()
      restore()
      await proxy.close()
    }
  }, 20_000)
})

describe('a change that says which text it was made on', () => {
  const FRESH = 'Based.md'
  beforeEach(() => writeFile(join(vault, FRESH), 'one\r\ntwo\r\n'))
  afterEach(async () => {
    for (const name of await filesInVault()) if (name.startsWith('Based')) await rm(join(vault, name))
  })
  const conflicts = async (): Promise<number> => (await filesInVault()).filter((name) => name.includes('conflict')).length

  it('is checked against that text, not against what was read since', async () => {
    const remote = await connect()
    await remote.list()
    await remote.read(FRESH)
    await writeFile(join(vault, FRESH), 'theirs\n')
    await remote.read(FRESH)
    await expect(remote.write(FRESH, 'mine\n', 'one\ntwo\n')).rejects.toThrow(RemoteConflict)
    await expect(remote.remove(FRESH, 'one\ntwo\n')).rejects.toThrow(RemoteDeleteConflict)
    expect(await onDisk(FRESH)).toBe('theirs\n')
    await remote.write(FRESH, 'mine\n', 'theirs\n')
    expect(await onDisk(FRESH)).toBe('mine\n')
  })

  it('is refused when this device never saw that text in the vault, or the note at all', async () => {
    const before = await conflicts()
    const remote = await connect()
    await remote.list()
    await expect(remote.write(FRESH, 'mine\n', 'never there\n')).rejects.toThrow(RemoteConflict)
    await expect(remote.write(FRESH, 'mine too\n', null)).rejects.toThrow(RemoteConflict)
    await expect(remote.remove(FRESH, null)).rejects.toThrow(RemoteDeleteConflict)
    expect(await onDisk(FRESH)).toBe('one\r\ntwo\r\n')
    expect(await conflicts()).toBe(before + 2)
  })

  it('goes through on top of this device’s own save of that text', async () => {
    const remote = await connect()
    await remote.list()
    await remote.read(FRESH)
    await Promise.all([remote.write(FRESH, 'first\n', 'one\ntwo\n'), remote.write(FRESH, 'second\n', 'one\ntwo\n')])
    await remote.write(FRESH, 'third\n', 'one\ntwo\n')
    expect(await onDisk(FRESH)).toBe('third\n')
  })
})

/** `run`, with every request passing through `through`. */
async function withFetch<T>(
  through: (real: typeof fetch, url: string, init: RequestInit | undefined) => Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const real = globalThis.fetch
  globalThis.fetch = (input, init) => through(real, String(input), init)
  try {
    return await run()
  } finally {
    globalThis.fetch = real
  }
}

/** Another device's change, as the server sees it. */
const elsewhere = async (method: 'PUT' | 'DELETE', path: string, body?: string): Promise<void> => {
  const response = await fetch(`${origin}/api/file?path=${encodeURIComponent(path)}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'x-spacelink-client': 'another-device' },
    body,
  })
  expect(response.status).toBe(200)
}

/** Every file at the top of the vault, notes or not. */
const allFiles = async (): Promise<string[]> => {
  const { readdir } = await import('node:fs/promises')
  return (await readdir(vault)).filter((name) => !name.startsWith('.')).sort()
}

/** A stand-in for `EventSource`; `say` is the server announcing something. */
function fakeStream(): { open: () => void; say: (event: object) => void; restore: () => void } {
  const streams: { onopen: (() => void) | null; onmessage: ((event: { data: string }) => void) | null }[] = []
  ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
    onopen: (() => void) | null = null
    onmessage: ((event: { data: string }) => void) | null = null
    onerror = null
    constructor() {
      super()
      streams.push(this)
    }
    close(): void {}
  }
  return {
    open: () => streams.at(-1)!.onopen?.(),
    say: (event) => streams.at(-1)!.onmessage?.({ data: JSON.stringify(event) }),
    restore: () => delete (globalThis as { EventSource?: unknown }).EventSource,
  }
}

describe('a text file that is not a note', () => {
  const PLAN = 'Plan.canvas'
  beforeEach(() => writeFile(join(vault, PLAN), '{"nodes":[]}'))
  afterEach(async () => {
    for (const name of await allFiles()) if (!name.endsWith('.md') && name !== 'Ideas') await rm(join(vault, name))
  })

  it('is not deleted when another device has changed it since', async () => {
    const remote = await connect()
    await remote.list()
    const seen = await remote.read(PLAN)
    await elsewhere('PUT', PLAN, '{"nodes":["theirs"]}')
    await expect(remote.remove(PLAN, seen)).rejects.toThrow(RemoteDeleteConflict)
    expect(await onDisk(PLAN)).toBe('{"nodes":["theirs"]}')
    await remote.remove(PLAN, await remote.read(PLAN))
    expect(await allFiles()).not.toContain(PLAN)
  })

  it('is not deleted when the caller says the vault had none: another device made it since', async () => {
    const remote = await connect()
    await remote.list()
    await expect(remote.remove(PLAN, null)).rejects.toThrow(RemoteDeleteConflict)
    expect(await onDisk(PLAN)).toBe('{"nodes":[]}')
  })

  it('is not said to be gone when the vault cannot be asked', async () => {
    const remote = await connect()
    expect(await remote.exists(PLAN)).toBe(true)
    expect(await remote.exists('../escape.canvas')).toBe(false)
    const realFetch = globalThis.fetch
    globalThis.fetch = () => Promise.reject(new TypeError('network is down'))
    try {
      await expect(remote.exists(PLAN)).rejects.toThrow(/could not reach/i)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('is deleted as before when the caller does not say what it held', async () => {
    const remote = await connect()
    await remote.list()
    await elsewhere('PUT', PLAN, '{"nodes":["theirs"]}')
    await remote.remove(PLAN)
    expect(await allFiles()).not.toContain(PLAN)
  })

  it('is saved after a listing without a conflict copy, although a listing gives it another hash', async () => {
    const remote = await connect()
    await remote.list()
    const seen = await remote.read(PLAN)
    await remote.list()
    await remote.write(PLAN, '{"nodes":[1]}', seen)
    await remote.list()
    await remote.write(PLAN, '{"nodes":[1,2]}', '{"nodes":[1]}')
    expect(await onDisk(PLAN)).toBe('{"nodes":[1,2]}')
    expect((await allFiles()).filter((name) => name.includes('conflict'))).toEqual([])
  })

  it('is deleted when another device took it away and made it again', async () => {
    const stream = fakeStream()
    try {
      const remote = await connect()
      await remote.list()
      remote.watch!(() => {})
      stream.say({ type: 'remove', path: PLAN, origin: 'device-b' })
      stream.say({ type: 'upsert', path: PLAN, hash: 'x', origin: 'device-b' })
      await remote.remove(PLAN)
      expect(await allFiles()).not.toContain(PLAN)
    } finally {
      stream.restore()
    }
  })

  it.each(['heard of', 'uploaded', 'asked about', 'made as a copy'])('that was only %s is said to be gone when the listing no longer has it', async (how) => {
    const stream = fakeStream()
    try {
      const remote = await connect()
      const seen = await remote.read(PLAN)
      if (how !== 'made as a copy') await rm(join(vault, PLAN))
      await remote.list()
      const heard: string[] = []
      let name = 'pic.png'
      remote.watch!((change) => heard.push(`${change.type} ${change.path}`))
      if (how === 'made as a copy') {
        await writeFile(join(vault, PLAN), 'theirs')
        const refused = await remote.write(PLAN, 'mine', seen).catch((error: unknown) => error)
        name = (refused as RemoteConflict).conflictPath
      } else if (how === 'uploaded') await remote.writeBinary('pic.png', new NodeBlob(['x']) as unknown as Blob)
      else if (how === 'asked about') {
        await writeFile(join(vault, 'pic.png'), 'x')
        expect(await remote.exists('pic.png')).toBe(true)
      } else stream.say({ type: 'upsert', path: 'pic.png', hash: 'x', origin: 'device-b' })
      await rm(join(vault, name), { force: true })
      stream.open()
      await vi.waitFor(() => expect(heard).toContain(`remove ${name}`))
    } finally {
      stream.restore()
    }
  })

  it('follows the newest news of a name, not its own older rename that comes back late', async () => {
    const stream = fakeStream()
    const realFetch = globalThis.fetch
    try {
      const remote = await connect()
      await remote.list()
      const seen = await remote.read(PLAN)
      const heard: string[] = []
      remote.watch!((change) => heard.push([change.type, change.path ?? change.from, change.to].join(' ').trim()))
      await remote.rename(PLAN, 'New.canvas')
      // A save on its way: what this device did itself waits for its answer.
      let answer = (): void => {}
      let client = ''
      globalThis.fetch = async (input, init) => {
        client = new Headers(init?.headers).get('x-spacelink-client') ?? ''
        const response = await realFetch(input, init)
        await new Promise<void>((resolve) => (answer = resolve))
        return response
      }
      const saving = remote.write('New.canvas', '{"nodes":[1]}', seen)
      await vi.waitFor(() => expect(client).not.toBe(''))
      stream.say({ type: 'rename', from: PLAN, to: 'New.canvas', origin: client })
      stream.say({ type: 'upsert', path: PLAN, hash: 'x', origin: 'device-b' })
      stream.say({ type: 'rename', from: 'New.canvas', to: 'Theirs.canvas', origin: 'device-b' })
      const before = [...heard]
      const answering = setInterval(() => answer(), 5)
      await saving.finally(() => clearInterval(answering))
      await new Promise((done) => setTimeout(done, 20))
      expect(before).toEqual([`upsert ${PLAN}`, 'rename New.canvas Theirs.canvas'])
      expect(heard).toEqual(before)
    } finally {
      globalThis.fetch = realFetch
      stream.restore()
    }
  })

  it('is not announced back to the device that saved it', async () => {
    const stream = fakeStream()
    try {
      const remote = await connect()
      await remote.list()
      const heard: string[] = []
      remote.watch!((change) => heard.push(`${change.type} ${change.path}`))
      await remote.write(PLAN, '{"nodes":[1]}', await remote.read(PLAN))
      expect(await remote.change!({ kind: 'write', path: 'New.base', data: 'views: []\n', base: null })).toBe('saved')
      // Somebody else's, to know that the catch-up has been made.
      await elsewhere('PUT', 'Theirs.base', 'x')
      stream.open()
      await vi.waitFor(() => expect(heard).toContain('upsert Theirs.base'))
      expect(heard).toEqual(['upsert Theirs.base'])
    } finally {
      stream.restore()
    }
  })
})

describe('a change that is not typing', () => {
  const HOME = '# Home\n\nSee [[Ideas/Seed]].\n'
  /** The note as it is when a test begins; what `change` made must be all there is. */
  const files = async (): Promise<string[]> => (await allFiles()).filter((name) => name !== 'Ideas')
  afterEach(async () => {
    for (const name of await files()) await rm(join(vault, name))
  })

  /** The answer to the first change is lost: the server never got it, or got it and could not say so. */
  const losing = (when: 'before' | 'after', then: () => Promise<void> = async () => {}) => {
    let changes = 0
    return async (real: typeof fetch, url: string, init: RequestInit | undefined): Promise<Response> => {
      if (init?.method === undefined || ++changes > 1) return real(url, init)
      if (when === 'after') await real(url, init)
      await then()
      throw new TypeError('the answer was lost')
    }
  }

  it('is made on the text it says, and the next save is made on top of it', async () => {
    const remote = await connect()
    await remote.list()
    const base = await remote.read('Home.md')
    expect(await remote.change!({ kind: 'write', path: 'Home.md', data: 'ticked\n', base })).toBe('saved')
    expect(await onDisk('Home.md')).toBe('ticked\n')
    await remote.write('Home.md', 'ticked\nand typed\n', 'ticked\n')
    expect(await onDisk('Home.md')).toBe('ticked\nand typed\n')
    expect(await files()).toEqual(['Home.md'])
  })

  it('does nothing when the file is no longer that text, and leaves no copy', async () => {
    const remote = await connect()
    await remote.list()
    const base = await remote.read('Home.md')
    await elsewhere('PUT', 'Home.md', 'theirs\n')
    expect(await remote.change!({ kind: 'write', path: 'Home.md', data: 'mine\n', base })).toBe('changed')
    expect(await remote.change!({ kind: 'remove', path: 'Home.md', base })).toBe('changed')
    expect(await onDisk('Home.md')).toBe('theirs\n')
    expect(await files()).toEqual(['Home.md'])
    // Read again, it goes through.
    expect(await remote.change!({ kind: 'write', path: 'Home.md', data: 'mine\n', base: await remote.read('Home.md') })).toBe('saved')
    expect(await onDisk('Home.md')).toBe('mine\n')
  })

  it('never goes over what was typed and saved here since', async () => {
    // A save made on the same text is taken for one typed on top of the other,
    // and holds all of it. A change does not: it knows nothing of what was typed.
    const remote = await connect()
    await remote.list()
    const base = await remote.read('Home.md')
    const typed = `${base}typed\n`
    const saving = remote.write('Home.md', typed, base)
    const ticking = remote.change!({ kind: 'write', path: 'Home.md', data: 'ticked\n', base })
    const deleting = remote.change!({ kind: 'remove', path: 'Home.md', base })
    expect([await saving, await ticking, await deleting]).toEqual([undefined, 'changed', 'changed'])
    expect(await onDisk('Home.md')).toBe(typed)
  })

  it('is not typed over without a word either', async () => {
    // Typed on the text from before, and sent once the change had landed.
    const remote = await connect()
    await remote.list()
    const base = await remote.read('Home.md')
    const ticking = remote.change!({ kind: 'write', path: 'Home.md', data: 'ticked\n', base })
    const saving = remote.write('Home.md', `${base}typed\n`, base).catch((error: unknown) => error)
    expect(await ticking).toBe('saved')
    const refused = await saving
    expect(refused).toBeInstanceOf(RemoteConflict)
    expect(await onDisk('Home.md')).toBe('ticked\n')
    expect(await onDisk((refused as RemoteConflict).conflictPath)).toBe(`${base}typed\n`)
  })

  it('takes a hash for the version, and bytes for what to write', async () => {
    const remote = await connect()
    await remote.list()
    const hash = createHash('sha256').update(HOME).digest('hex')
    const data = new NodeBlob(['\uFEFFback\r\n'], { type: 'text/markdown' }) as unknown as Blob
    expect(await remote.change!({ kind: 'write', path: 'Home.md', data, base: { hash: 'f'.repeat(64) } })).toBe('changed')
    expect(await remote.change!({ kind: 'write', path: 'Home.md', data, base: { hash } })).toBe('saved')
    expect(await onDisk('Home.md')).toBe('\uFEFFback\r\n')
    // And it counts as seen, whichever way it was written.
    await remote.write('Home.md', 'typed\n', 'back\n')
    expect(await onDisk('Home.md')).toBe('typed\n')
    expect(await files()).toEqual(['Home.md'])
  })

  it('makes a file only where there is none, whatever this device knows of the name', async () => {
    const remote = await connect()
    await remote.list()
    await elsewhere('PUT', 'Books.base', 'theirs')
    expect(await remote.change!({ kind: 'write', path: 'Books.base', data: 'mine', base: null })).toBe('changed')
    expect(await remote.change!({ kind: 'write', path: 'Home.md', data: 'mine', base: null })).toBe('changed')
    expect(await remote.change!({ kind: 'write', path: 'Sub/New.base', data: 'mine', base: null })).toBe('saved')
    expect([await onDisk('Books.base'), await onDisk('Home.md'), await onDisk('Sub/New.base')]).toEqual(['theirs', HOME, 'mine'])
    await rm(join(vault, 'Sub'), { recursive: true })
  })

  it('does not bring back a note that is gone, and says so of a delete too', async () => {
    const remote = await connect()
    await remote.list()
    const base = await remote.read('Home.md')
    await remote.remove('Home.md', base)
    expect(await remote.change!({ kind: 'write', path: 'Home.md', data: 'ticked\n', base })).toBe('changed')
    expect(await remote.change!({ kind: 'remove', path: 'Home.md', base })).toBe('changed')
    expect(await files()).toEqual([])
  })

  it('deletes and renames', async () => {
    const remote = await connect()
    await remote.list()
    const base = await remote.read('Home.md')
    expect(await remote.change!({ kind: 'rename', from: 'Home.md', to: 'House.md' })).toBe('saved')
    expect(await remote.change!({ kind: 'rename', from: 'Home.md', to: 'Elsewhere.md' })).toBe('changed')
    expect(await remote.change!({ kind: 'rename', from: 'House.md', to: 'Ideas/Seed.md' })).toBe('changed')
    expect(await files()).toEqual(['House.md'])
    expect(await remote.change!({ kind: 'remove', path: 'House.md', base })).toBe('saved')
    expect(await files()).toEqual([])
    expect(await onDisk('Ideas/Seed.md')).toBe('# Seed\n')
  })

  it('renames the version it is told, and no other', async () => {
    const remote = await connect()
    await remote.list()
    const base = { hash: createHash('sha256').update(HOME).digest('hex') }
    await elsewhere('PUT', 'Home.md', 'theirs\n')
    expect(await remote.change!({ kind: 'rename', from: 'Home.md', to: 'House.md', base })).toBe('changed')
    expect(await files()).toEqual(['Home.md'])
    const theirs = { hash: createHash('sha256').update('theirs\n').digest('hex') }
    // Also when the answer was lost.
    expect(
      await withFetch(losing('after'), () => remote.change!({ kind: 'rename', from: 'Home.md', to: 'House.md', base: theirs })),
    ).toBe('saved')
    expect(await files()).toEqual(['House.md'])
  })

  it('is saved when its answer was lost and the file holds it', async () => {
    const remote = await connect()
    await remote.list()
    const base = await remote.read('Home.md')
    const write = (data: string, on: string) => () => remote.change!({ kind: 'write', path: 'Home.md', data, base: on })
    expect(await withFetch(losing('after'), write('ticked\n', base))).toBe('saved')
    await remote.write('Home.md', 'ticked, typed\n', 'ticked\n')
    expect(await onDisk('Home.md')).toBe('ticked, typed\n')
    expect(
      await withFetch(losing('after'), () => remote.change!({ kind: 'rename', from: 'Home.md', to: 'House.md' })),
    ).toBe('saved')
    expect(
      await withFetch(losing('after'), () => remote.change!({ kind: 'remove', path: 'House.md', base: 'ticked, typed\n' })),
    ).toBe('saved')
    expect(await files()).toEqual([])
  })

  it('is an error, and not "changed", when its answer was lost and the file does not hold it', async () => {
    // Nobody can say that nothing was done: it may have landed, and been
    // changed again by somebody else.
    const remote = await connect()
    await remote.list()
    const base = await remote.read('Home.md')
    const write = () => remote.change!({ kind: 'write', path: 'Home.md', data: 'ticked\n', base })
    await expect(withFetch(losing('before'), write)).rejects.toThrow(/could not reach/i)
    expect(await onDisk('Home.md')).toBe(HOME)
    await expect(
      withFetch(losing('before'), () => remote.change!({ kind: 'remove', path: 'Home.md', base })),
    ).rejects.toThrow(/could not reach/i)
    await expect(
      withFetch(losing('after', () => elsewhere('PUT', 'Home.md', 'theirs\n')), write),
    ).rejects.toThrow(/could not reach/i)
    expect(await onDisk('Home.md')).toBe('theirs\n')
    expect(await files()).toEqual(['Home.md'])
  })

  it('says what went wrong when the server refuses it for another reason', async () => {
    const remote = await connect()
    await remote.list()
    const base = await remote.read('Home.md')
    const refusing = (status: number) => async (real: typeof fetch, url: string, init: RequestInit | undefined) =>
      init?.method === undefined ? real(url, init) : new Response(JSON.stringify({ error: 'Not you.' }), { status })
    const write = () => remote.change!({ kind: 'write', path: 'Home.md', data: 'x', base })
    await expect(withFetch(refusing(403), write)).rejects.toThrow('Not you.')
    await expect(withFetch(refusing(503), write)).rejects.toThrow('Not you.')
    // A page of something in between says nothing to a person.
    const between = async (real: typeof fetch, url: string, init: RequestInit | undefined) =>
      init?.method === undefined ? real(url, init) : new Response('<html>', { status: 503 })
    await expect(withFetch(between, write)).rejects.toThrow('Could not save "Home.md" (503).')
    await expect(withFetch(refusing(401), write)).rejects.toThrow(RemoteRefused)
    await expect(
      withFetch(refusing(403), () => remote.change!({ kind: 'remove', path: 'Home.md', base })),
    ).rejects.toThrow('Not you.')
    await expect(
      withFetch(refusing(403), () => remote.change!({ kind: 'rename', from: 'Home.md', to: 'House.md' })),
    ).rejects.toThrow('Not you.')
  })

  describe('and what is sent along with it', () => {
    const sentBy = async (features: unknown, history?: object): Promise<Record<string, string>[]> => {
      const sent: Record<string, string>[] = []
      await writeFile(join(vault, 'Home.md'), HOME)
      await withFetch(
        async (real, url, init) => {
          if (init?.method !== undefined) sent.push(Object.fromEntries(new Headers(init.headers)))
          // The real server knows no such suggestion, and it is only looked at what is sent.
          const headers = new Headers(init?.headers)
          headers.delete('x-spacelink-proposal')
          const response = await real(url, { ...init, headers })
          if (!url.endsWith('/api/vault')) return response
          const { features: _, you: __, ...said } = (await response.json()) as Record<string, unknown>
          return new Response(JSON.stringify({ ...said, ...(features === undefined ? {} : { features }), ...(history ? { history } : {}) }))
        },
        async () => {
          const remote = await connect()
          await remote.list()
          const base = await remote.read('Home.md')
          const why = `  Der Vertrag läuft\nbis Juni. ${'ü'.repeat(400)}`
          const marks = { undo: ['0mk3a0000-00000001', '0mk3a0000-00000002'], restore: '0mk3a0000-00000003', proposal: 'p', why }
          await remote.change!({ kind: 'write', path: 'Home.md', data: 'a', base }, marks)
          await remote.change!({ kind: 'rename', from: 'Home.md', to: 'House.md' }, { undo: [] })
          await remote.change!({ kind: 'remove', path: 'House.md', base: 'a' }, { restore: marks.restore })
          await remote.write('Typed.md', 'typed', null)
        },
      )
      return sent
    }
    const marksOf = (sent: Record<string, string>): string[] =>
      Object.keys(sent).filter((name) => /^x-spacelink-(undo|restore|proposal|why)$/.test(name))

    it('names the changes it takes back, to a server that keeps a history', async () => {
      const sent = await sentBy(['history'])
      expect(sent).toHaveLength(4)
      expect(sent[0]!['x-spacelink-undo']).toBe('0mk3a0000-00000001,0mk3a0000-00000002')
      expect(sent.map(marksOf)).toEqual([['x-spacelink-restore', 'x-spacelink-undo'], [], ['x-spacelink-restore'], []])
      expect(marksOf((await sentBy(['history', 'proposals']))[0]!)).toContain('x-spacelink-proposal')
    })

    it('sends none of it to a server that does not say so', async () => {
      // One on another origin does not allow these headers, and the browser
      // would then not send the change at all.
      for (const features of [undefined, [], 'history', null]) {
        expect((await sentBy(features)).map(marksOf)).toEqual([[], [], [], []])
      }
    })

    it('gives the reason as one line, only to a server that keeps reasons', async () => {
      const [first, ...others] = await sentBy(['history'], { working: true, days: 90, from: 1 })
      const why = decodeURIComponent(first!['x-spacelink-why']!)
      expect(why).toMatch(/^Der Vertrag läuft bis Juni\. ü+$/)
      expect(why).toHaveLength(300)
      for (const sent of others) expect(marksOf(sent)).not.toContain('x-spacelink-why')
      for (const history of [{ working: true, days: 90 }, { working: true, days: 90, from: 'long ago' }]) {
        expect((await sentBy(['history'], history)).flatMap(marksOf)).not.toContain('x-spacelink-why')
      }
    })

    it('says which kind of device it comes from, every time', async () => {
      for (const sent of await sentBy(undefined)) expect(sent['x-spacelink-device']).toBe(describeDevice())
    })
  })
})

/** The vault, opened from a server that says this of itself. */
const opened = (said: object, then: (remote: VaultAdapter) => Promise<void> = async () => {}): Promise<VaultAdapter> =>
  withFetch(async (real, url, init) => {
    if (!url.endsWith('/api/vault')) return real(url, init)
    return new Response(JSON.stringify({ name: 'Notes', writable: true, ...said }))
  }, async () => {
    const remote = await connect()
    await then(remote)
    return remote
  })

describe('what the server says of itself', () => {
  it('is kept: what it can do, and who it takes this device for', async () => {
    const you = { kind: 'person', id: 'owner', name: 'Owner', via: 'token' }
    const said = { features: ['history', 'later'], you, history: { working: true, days: 30 } }
    expect(serverSays(await opened(said))).toEqual(said)
  })

  it('is nothing from an older server, or when it makes no sense', async () => {
    expect(serverSays(await opened({}))).toEqual({ features: [] })
    expect(serverSays(await opened({ features: 'all', you: 'Owner' }))).toEqual({ features: [] })
    expect(serverSays(await opened({ features: [1, 'history'], you: { kind: 'person' } }))).toEqual({
      features: ['history'],
      // Nobody is promised an undo by an answer without sense.
      history: { working: false, days: 90 },
    })
    expect(serverSays(null)).toEqual({ features: [] })
  })
})

describe('the history of the vault', () => {
  /** What an AI does through its own program. */
  async function byAi(method: string, path: string, body?: string): Promise<void> {
    const response = await fetch(`${origin}/api/file?path=${encodeURIComponent(path)}`, {
      method,
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'x-spacelink-actor': 'claude-code',
        'x-spacelink-actor-name': 'Claude%20Code',
        'x-spacelink-session': 'one',
      },
      body,
    })
    expect(response.status).toBe(200)
  }
  const textOf = async (blob: Blob): Promise<string> => new TextDecoder('utf-8', { ignoreBOM: true }).decode(await blob.arrayBuffer())
  /** The entries about the note, newest first, once there are `count`. */
  async function about(remote: VaultAdapter, path: string, count: number) {
    return vi.waitFor(async () => {
      const { entries } = await remote.history!.list({ path })
      expect(entries).toHaveLength(count)
      return entries
    })
  }
  /** A name no other test has used: the history outlives the notes. */
  let name = ''
  let used = 0
  beforeEach(() => {
    name = `History ${(used += 1)}.md`
    // Node's `fetch` cannot send the `Blob` of jsdom. A browser has one of each.
    vi.stubGlobal('Blob', NodeBlob)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('is there only where the server keeps one', async () => {
    const remote = await connect()
    expect(remote.history!.state).toEqual({ working: true, days: 90 })
    expect(await remote.history!.check()).toEqual({ working: true, days: 90 })
    expect(serverSays(remote).history).toEqual({ working: true, days: 90 })
    expect((await opened({})).history).toBeUndefined()
  })

  it('says that another PC has an older program, and nothing of it otherwise', async () => {
    const said = (older: unknown) => ({ features: ['history'], history: { working: true, days: 400, older } })
    await opened(said(true), async ({ history }) => {
      expect(history!.state).toEqual({ working: true, days: 400, older: true })
      expect(await history!.check()).toEqual({ working: true, days: 400, older: true })
    })
    for (const older of [undefined, false, 'yes']) {
      expect((await opened(said(older))).history!.state).toEqual({ working: true, days: 400 })
    }
  })

  it('has suggestions only where the server keeps them, and names one to no other', async () => {
    const without = await opened({ features: ['history'], history: { working: true, days: 90 } })
    for (const part of ['proposals', 'proposalText', 'settle', 'watchProposals'] as const) expect(without.history![part]).toBeUndefined()
    const { proposals } = (await connect()).history!
    expect(await proposals!({ state: 'waiting' })).toEqual({ proposals: [], next: null, waiting: 0 })
  })

  it('tells a suggestion that is settled already from a note that was changed since', async () => {
    const remote = await connect()
    await remote.write(name, 'one\n', null)
    const marks = { proposal: '0mk3x9q2f-7a1c22d0' }
    // The real server's words for one it does not know, and those of a stand-in for the others.
    const change = { kind: 'write', path: name, data: 'two\n', base: 'one\n' } as const
    await expect(remote.change!(change, marks)).rejects.toThrow('There is no such suggestion.')
    let says = { error: 'That suggestion was already accepted.' } as Record<string, string>
    const sent: (string | null)[] = []
    await withFetch(
      async (real, url, init) => {
        const mark = new Headers(init?.headers).get('x-spacelink-proposal')
        if (mark === null) return real(url, init)
        sent.push(mark)
        return Response.json(says, { status: 409 })
      },
      async () => {
        const remove = { kind: 'remove', path: name, base: 'one\n' } as const
        const rename = { kind: 'rename', from: name, to: 'Elsewhere.md' } as const
        for (const op of [change, remove, rename]) {
          await expect(remote.change!(op, marks)).rejects.toThrow('That suggestion was already accepted.')
        }
        says = { error: 'The file changed.', currentHash: 'abc' }
        for (const op of [change, remove, rename]) expect(await remote.change!(op, marks)).toBe('changed')
      },
    )
    expect(sent).toEqual(Array(6).fill(marks.proposal))
    expect(await onDisk(name)).toBe('one\n')
  })

  it('passes on why the server could not make a change that somebody asked for', async () => {
    const remote = await connect()
    await remote.write(name, 'one\n', null)
    const full = 'The change could not be written down in the history, so it was not made.'
    await withFetch(
      async (real, url, init) => (init?.method === 'PUT' || init?.method === 'DELETE' ? Response.json({ error: full }, { status: 503 }) : real(url, init)),
      async () => {
        await expect(remote.change!({ kind: 'write', path: name, data: 'two\n', base: 'one\n' })).rejects.toThrow(full)
        await expect(remote.change!({ kind: 'remove', path: name, base: 'one\n' })).rejects.toThrow(full)
      },
    )
  })

  it('says when it stopped being kept, and why', async () => {
    const said = { features: ['history'], history: { working: true, days: 30 } as object }
    await opened(said, async ({ history }) => {
      expect(history!.state).toEqual({ working: true, days: 30 })
      said.history = { working: false, days: 30, problem: 'History is full.' }
      expect(history!.state.working).toBe(true)
      await history!.check()
      expect(history!.state).toEqual(said.history)
    })
  })

  it('lists who changed what, and gives every text back byte for byte', async () => {
    const remote = await connect()
    await remote.change!({ kind: 'write', path: name, data: new NodeBlob(['\uFEFFone\r\ntwo']) as unknown as Blob, base: null })
    await byAi('PUT', name, 'three\n')
    const [edit, create] = await about(remote, name, 2)
    expect(edit).toMatchObject({
      action: 'edit',
      actor: { kind: 'ai', id: 'claude-code', name: 'Claude Code' },
      session: 'one',
      undone: false,
      textKept: true,
    })
    expect(create).toMatchObject({ action: 'create', actor: { kind: 'person' } })
    expect(await textOf(await remote.history!.text(edit!.id, 'before'))).toBe('\uFEFFone\r\ntwo')
    expect(await textOf(await remote.history!.text(edit!.id, 'after'))).toBe('three\n')

    const { history } = remote
    expect((await history!.list({ kind: 'ai', session: 'one', actor: 'claude-code', path: name })).entries).toHaveLength(1)
    const page = await history!.list({ path: name, limit: 1 })
    expect(page.next).toBe(edit!.id)
    expect((await history!.list({ path: name, limit: 1, before: page.next! })).entries[0]!.id).toBe(create!.id)
    expect((await history!.list({ path: name, since: create!.time, until: Date.now() + 1000 })).next).toBeNull()
  })

  it('throws what the server says, in its words', async () => {
    const { history } = await connect()
    const refused = history!.text('000000000-00000000', 'before')
    await expect(refused).rejects.toBeInstanceOf(RemoteSaid)
    await expect(refused).rejects.toThrow('There is no such change.')
    await expect(history!.list({ limit: 501 })).rejects.toThrow('limit must be a number from 1 to 500.')
    expect(await history!.present('Not there.md')).toBeNull()
  })

  it('undoes a change to the byte, by the hash of what is there, and marks it as undone', async () => {
    const remote = await connect()
    await remote.change!({ kind: 'write', path: name, data: new NodeBlob(['\uFEFFone\r\n']) as unknown as Blob, base: null })
    await byAi('PUT', name, 'two\n')
    const [edit] = await about(remote, name, 2)
    const now = (await remote.history!.present(name))!
    expect(now.hash).toBe(edit!.after)
    expect(await textOf(now.data)).toBe('two\n')

    const data = await remote.history!.text(edit!.id, 'before')
    const undo = { kind: 'write', path: name, data, base: { hash: now.hash } } as const
    expect(await remote.change!(undo, { undo: [edit!.id] })).toBe('saved')
    expect(await onDisk(name)).toBe('\uFEFFone\r\n')
    const [back, undone] = await about(remote, name, 3)
    expect(back).toMatchObject({ undoes: [edit!.id], undone: false })
    expect(undone).toMatchObject({ id: edit!.id, undone: true })
    // Sent once more it is done already, and is no second change.
    expect(await remote.change!(undo, { undo: [edit!.id] })).toBe('saved')
    await about(remote, name, 3)
    // Over anything else it does not go.
    await byAi('PUT', name, 'three\n')
    expect(await remote.change!(undo, { undo: [edit!.id] })).toBe('changed')
    expect(await onDisk(name)).toBe('three\n')
  })

  it('takes back what an AI did to a note somebody typed in since, and keeps the typing', async () => {
    const remote = await connect()
    const text = 'a\nb\nc\nd\ne\n'
    await remote.write(name, text, null)
    await byAi('PUT', name, text.replace('a', 'A'))
    await remote.write(name, `${await remote.read(name)}typed\n`, text.replace('a', 'A'))
    const entries = await about(remote, name, 3)
    const [step] = undoPlan(entries.filter(({ actor }) => actor.kind === 'ai'), entries)
    const now = (await remote.history!.present(step!.path))!
    const [after, before] = await Promise.all([
      remote.history!.text(step!.newest.id, 'after').then(textOf),
      remote.history!.text(step!.oldest.id, 'before').then(textOf),
    ])
    const merge = mergeFile(step!.path, after, await textOf(now.data), before)
    expect(merge.conflicts).toBe(0)
    const data = mergedText(merge)
    expect(await remote.change!({ kind: 'write', path: name, data, base: { hash: now.hash } }, { undo: step!.ids })).toBe('saved')
    expect(await onDisk(name)).toBe(`${text}typed\n`)
  })

  it('erases the history of one note after the saves that are under way', async () => {
    const remote = await connect()
    await remote.write(name, 'my password\n', null)
    const saving = remote.write(name, 'nothing\n', 'my password\n')
    const forgotten = remote.history!.forget(name)
    await saving
    expect(await forgotten).toBe(2)
    expect(await about(remote, name, 0)).toEqual([])
    expect(await onDisk(name)).toBe('nothing\n')
  })

  it('tells of each new entry, and when some may have been missed', async () => {
    const streams: EventTarget[] = []
    let closed = 0
    ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        super()
        streams.push(this)
      }
      close(): void {
        closed += 1
      }
    }
    try {
      const remote = await connect()
      const heard: unknown[] = []
      const stop = remote.history!.watch((news) => heard.push(news))
      // It is no reason to stay connected: after a sign-out nobody but it would be left.
      expect(streams).toHaveLength(0)
      const away = remote.watch!(() => {})
      expect(streams).toHaveLength(1)
      const say = (data: string) => streams[0]!.dispatchEvent(new MessageEvent('history', { data }))
      const news = { id: '0mk3x9q2f-7a1c22d0', action: 'rename', path: 'Work/B.md', from: 'A.md', actor: { kind: 'ai', id: 'x', name: 'X' } }
      say(JSON.stringify(news))
      for (const nonsense of ['', '{', 'null', '{"id":"1"}', JSON.stringify({ ...news, path: '../out.md' })]) say(nonsense)
      expect(heard).toEqual([news])
      ;(streams[0] as unknown as { onopen: () => void }).onopen()
      expect(heard).toEqual([news, null])
      const suggestions: unknown[] = []
      remote.history!.watchProposals!((one) => suggestions.push(one))
      const settled = { id: '0mk3x9q2f-7a1c22d0', path: 'Work/B.md', state: 'settled' }
      for (const data of [JSON.stringify(settled), '{"id":"1"}', '']) {
        streams[0]!.dispatchEvent(new MessageEvent('proposal', { data }))
      }
      ;(streams[0] as unknown as { onopen: () => void }).onopen()
      expect(suggestions).toEqual([settled, null])
      away()
      expect(closed).toBe(1)
      stop()
      say(JSON.stringify(news))
      expect(heard).toHaveLength(3)
    } finally {
      delete (globalThis as { EventSource?: unknown }).EventSource
    }
  })
})

describe('the rules of whoever asks', () => {
  /** The server as it is, but for what it says of the rules and which changes it refuses. */
  const ruled = <T,>(says: () => Record<string, unknown>, run: () => Promise<T>, refuse = false): Promise<T> =>
    withFetch(async (real, url, init) => {
      if (url.endsWith('/api/vault')) {
        const answer = (await (await real(url, init)).json()) as { features?: string[] }
        return Response.json({ ...answer, ...says() })
      }
      if (refuse && init?.method && init.method !== 'GET') {
        return Response.json({ error: 'You are not allowed to change "Work/x.md".' }, { status: 403 })
      }
      return real(url, init)
    }, run)
  const list = (levels: Record<string, string>) => ({
    features: ['history', 'access'],
    access: Object.entries(levels).map(([folder, access]) => ({ folder, access })),
  })

  it('says what may be done where, and that nothing can be changed at all', () =>
    ruled(
      () => list({ '': 'read' }),
      async () => {
        const remote = await connect()
        expect(remote.writable).toBe(false)
        expect(remote.accessOf!('Home.md')).toBe('read')
      },
    ))

  it('lets everything be changed on a server that has no rules', () =>
    ruled(
      () => ({ features: ['history'], access: undefined }),
      async () => {
        const remote = await connect()
        expect(remote.writable).toBe(true)
        expect(remote.accessOf!('Home.md')).toBe('write')
      },
    ))

  it('passes on the words of a refusal, asks for the rules again, and stays signed in', async () => {
    let levels: Record<string, string> = { '': 'write' }
    await ruled(
      () => list(levels),
      async () => {
        const remote = await connect()
        let told = 0
        const stop = watchAccess(remote, () => (told += 1))
        levels = { '': 'write', Work: 'read' }
        const words = 'You are not allowed to change "Work/x.md".'
        await expect(remote.write('Work/x.md', 'x')).rejects.toThrow(words)
        await vi.waitFor(() => expect(remote.accessOf!('Work/x.md')).toBe('read'))
        await expect(remote.remove('Work/x.md')).rejects.toThrow(words)
        await expect(remote.rename('Home.md', 'Work/x.md')).rejects.toThrow(words)
        await expect(remote.writeBinary('Work/x.png', new NodeBlob(['x']) as Blob)).rejects.toThrow(words)
        expect(told).toBeGreaterThan(0)
        expect(remote.accessOf!('Home.md')).toBe('write')
        expect(signedOutHere(remote)).toBe(false)
        stop()
      },
      true,
    )
  })
})

describe('the server goes away while a device catches up', () => {
  it('leaves no failure that nobody hears', async () => {
    const streams: { onopen: (() => void) | null }[] = []
    class Quiet extends EventTarget {
      onopen: (() => void) | null = null
      onmessage = null
      onerror = null
      constructor(_url: string) {
        super()
        streams.push(this)
      }
      close(): void {}
    }
    const unheard: unknown[] = []
    const hear = (why: unknown): void => void unheard.push(why)
    process.on('unhandledRejection', hear)
    ;(globalThis as { EventSource?: unknown }).EventSource = Quiet
    try {
      const remote = await connect()
      await remote.list()
      const stop = remote.watch!(() => {})
      let asked = 0
      await withFetch(async (real, url, init) => {
        if (url.endsWith('/api/files')) throw (asked++, new TypeError('gone'))
        if (url.endsWith('/api/vault')) {
          await new Promise((done) => setTimeout(done, 50))
          throw new TypeError('gone')
        }
        return real(url, init)
      }, async () => {
        streams[0].onopen!()
        await new Promise((done) => setTimeout(done, 200))
      })
      stop()
      expect(asked).toBeGreaterThan(0)
      expect(unheard).toEqual([])
    } finally {
      process.off('unhandledRejection', hear)
      delete (globalThis as { EventSource?: unknown }).EventSource
    }
  })
})

describe('a key that was taken away', () => {
  it('is not to be copied again from a window its holder does not have', async () => {
    expect(await probeServer(origin, `slk_${'k'.repeat(43)}`)).toEqual({
      ok: false,
      refused: true,
      error: 'That key was not accepted. It may have been taken away: ask whoever keeps the notes for a new one.',
    })
    expect(await probeServer(origin, 'x'.repeat(48))).toMatchObject({ error: 'That token was not accepted. Copy it again from the server window.' })
  })
})

describe('the hash of a text', () => {
  const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
  /** What was asked of the server since `watching`. */
  async function countingReads<T>(run: () => Promise<T>): Promise<{ reads: number; given: T }> {
    const real = globalThis.fetch
    let reads = 0
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (url.includes('/api/file') && (init?.method ?? 'GET') === 'GET') reads++
      return real(url, init)
    })
    try {
      return { given: await run(), reads }
    } finally {
      vi.unstubAllGlobals()
    }
  }

  it('is known of what was read, without asking', async () => {
    const remote = await connect()
    const text = await remote.read('Home.md')
    let asked = -1
    const real = globalThis.fetch
    vi.stubGlobal('fetch', (...args: Parameters<typeof fetch>) => (asked++, real(...args)))
    asked = 0
    expect(await remote.hashOf!('Home.md', text)).toBe(sha(text))
    expect(asked).toBe(0)
    vi.unstubAllGlobals()
  })

  it('is that of the file, however its lines end', async () => {
    await writeFile(join(vault, 'Home.md'), 'one\r\ntwo\r\n')
    const { given } = await countingReads(async () => (await connect()).hashOf!('Home.md', 'one\ntwo\n'))
    expect(given).toBe(sha('one\r\ntwo\r\n'))
  })

  it('is asked for once when this device has not read the note, and is null for another text', async () => {
    const remote = await connect()
    const text = await onDisk('Home.md')
    expect(await remote.hashOf!('Home.md', `${text}!`)).toBeNull()
    expect(await remote.hashOf!('Home.md', text)).toBe(sha(text))
    expect(await remote.hashOf!('None.md', text)).toBeNull()
  })

  it('is null for a text the vault holds no more, and leaves what is known of the note', async () => {
    const remote = await connect()
    const before = await remote.read('Home.md')
    await writeFile(join(vault, 'Home.md'), 'other\n')
    expect(await remote.read('Home.md')).toBe('other\n')
    expect(await remote.hashOf!('Home.md', before)).toBeNull()
    expect(await remote.hashOf!('Home.md', 'other\n')).toBe(sha('other\n'))
  })

  it('waits for a save that is on its way', async () => {
    const remote = await connect()
    const before = await remote.read('Home.md')
    const saved = remote.write('Home.md', 'typed\n', before)
    expect(await remote.hashOf!('Home.md', 'typed\n')).toBe(sha('typed\n'))
    await saved
  })

  it('is null when the server is away', async () => {
    const remote = await connect()
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')))
    expect(await remote.hashOf!('Home.md', 'x')).toBeNull()
    vi.unstubAllGlobals()
  })
})

describe('the AI models of a server', () => {
  /** The server under test, which says as well that it knows models. */
  function withModels(answer: (path: string, init: RequestInit) => Response | undefined): string[] {
    const real = globalThis.fetch
    const seen: string[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const path = url.slice(origin.length)
      seen.push(`${init.method ?? 'GET'} ${path}`)
      const given = path.startsWith('/api/models') ? answer(path, init) : undefined
      if (given) return given
      const response = await real(url, init)
      if (!path.startsWith('/api/vault')) return response
      const said = (await response.json()) as { features: string[] }
      return Response.json({ ...said, features: [...said.features.filter((one) => one !== 'models'), 'models'] })
    })
    return seen
  }
  afterEach(() => vi.unstubAllGlobals())

  it('are there only when it says so', async () => {
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const response = await real(url, init)
      return url.endsWith('/api/vault') ? Response.json({ ...((await response.json()) as object), features: ['history'] }) : response
    })
    expect((await connect()).models).toBeUndefined()
  })

  it('are asked with the sign-in and the name of this device, and an answer is heard', async () => {
    let sent: RequestInit = {}
    withModels((path, init) => {
      if (path !== '/api/models/ask') return Response.json({ uses: {}, mayUse: true })
      sent = init
      return new Response('event: start\ndata: {"service":"Claude"}\n\nevent: end\ndata: {"found":"no"}\n\n', { headers: { 'content-type': 'text/event-stream' } })
    })
    const { models } = await connect()
    expect(await models!.state()).toMatchObject({ mayUse: true, mayChange: false })
    const heard: string[] = []
    await models!.ask({ question: 'x', earlier: [], passages: [], replaced: [], disagree: [] }, (event) => heard.push(event.kind))
    expect(heard).toEqual(['start', 'end'])
    expect(sent.headers).toMatchObject({ authorization: `Bearer ${TOKEN}`, 'x-spacelink-device': describeDevice() })
  })

  it('say no with the words and the status of the server', async () => {
    withModels(() => Response.json({ error: 'No AI model is turned on for answers.' }, { status: 409 }))
    const { models } = await connect()
    await expect(models!.set({ limit: null })).rejects.toMatchObject({ message: 'No AI model is turned on for answers.', status: 409 })
  })

  it('are asked anew once the stream is back, and whoever waits is told', async () => {
    const streams: { onopen: (() => void) | null }[] = []
    vi.stubGlobal(
      'EventSource',
      class extends EventTarget {
        onopen: (() => void) | null = null
        constructor() {
          super()
          streams.push(this)
        }
        close(): void {}
      },
    )
    let isKnown = false
    withModels(() => (isKnown ? Response.json({ uses: {}, mayUse: true }) : Response.json({ error: 'No such endpoint' }, { status: 404 })))
    const remote = await connect()
    const stop = remote.watch!(() => {})
    expect(await remote.models!.state()).toBeNull()
    isKnown = true
    expect(await remote.models!.state()).toBeNull()
    const back = vi.fn()
    const stopWaiting = remote.models!.watch!(back)
    streams[0]!.onopen!()
    expect(back).toHaveBeenCalledTimes(1)
    expect(await remote.models!.state()).toMatchObject({ mayUse: true })
    stopWaiting()
    streams[0]!.onopen!()
    expect(back).toHaveBeenCalledTimes(1)
    stop()
  })
})
