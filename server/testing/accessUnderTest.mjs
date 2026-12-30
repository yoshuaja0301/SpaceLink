// @ts-check
/**
 * Keys, and the people and AIs who come in with them.
 *
 * The keys file is written here as the specification has it and not by the
 * server under test: a file one server wrote is read by the other, by an older
 * one and by a newer one, and people edit it by hand.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { dirname, join } from 'node:path'

import { AI, NODE_SERVER, PERSON, TOKEN, hashOf, rawStream } from './historyUnderTest.mjs'
import { EXTERNAL, runCli, serverCommand } from './serverUnderTest.mjs'

/** @typedef {import('./historyUnderTest.mjs').Vault} Vault */
/** @typedef {import('./historyUnderTest.mjs').Opened} Opened */
/** @typedef {{ folder: string, access: string }[]} Rules */

export const newToken = () => `slk_${randomBytes(32).toString('base64url')}`

/** `{ '': 'write', Private: 'none' }` as the list it is in the file. @param {Record<string, string>} levels @returns {Rules} */
export const rules = (levels) => Object.entries(levels).map(([folder, access]) => ({ folder, access }))

/**
 * An entry of the keys file, and the key it is for.
 *
 * @param {Vault} vault
 * @param {'person' | 'ai'} kind
 * @param {string} id
 * @param {Record<string, string> | undefined} levels
 * @param {Record<string, unknown>} [more]
 */
export function keyFor(vault, kind, id, levels, more = {}) {
  const token = newToken()
  const entry = {
    id,
    kind,
    name: `${id[0].toUpperCase()}${id.slice(1)}`,
    hash: hashOf(token),
    vault: vault.root,
    ...(levels ? { access: rules(levels) } : {}),
    createdAt: 1782200000000,
    ...more,
  }
  return { token, entry }
}

/** The rules of an AI app. @param {string} id @param {Record<string, string>} levels */
export const appFor = (id, levels) => ({ id, kind: 'app', name: id, access: rules(levels) })

/**
 * Since when somebody may see what is in a path: what is written down for the
 * deepest folder that holds it, and 0 when it never was hidden from them.
 *
 * @param {Record<string, number> | undefined} opened
 * @param {string} path
 */
export function openSince(opened = {}, path) {
  const holds = Object.keys(opened).filter((folder) => folder === '' || path.toLowerCase().startsWith(`${folder.toLowerCase()}/`))
  const deepest = holds.sort((a, b) => b.length - a.length)[0]
  return deepest === undefined ? 0 : opened[deepest]
}

/** Beside the accounts, which is where a server looks for it unasked. @param {Vault} vault */
export const keysFileOf = (vault) => join(vault.home, 'pc', 'keys.json')

/**
 * Put the file there whole, the way a server does: in the place of the old one.
 *
 * @param {Vault} vault
 * @param {unknown[] | string} keys the entries, or what the file says instead
 */
export async function writeKeys(vault, keys) {
  const file = keysFileOf(vault)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.new`, typeof keys === 'string' ? keys : JSON.stringify({ version: 1, keys }, null, 2), { mode: 0o600 })
  await rename(`${file}.new`, file)
}

/** @param {Vault} vault */
export const readKeys = async (vault) => JSON.parse(await readFile(keysFileOf(vault), 'utf8'))

/**
 * Somebody who asks: with what credential, and what they say of themselves.
 *
 * @param {Opened} server
 * @param {string} token
 * @param {Record<string, string>} [says] headers sent with everything
 */
export function as(server, token, says = {}) {
  /** @param {string} path @param {RequestInit} [init] */
  const call = (path, init = {}) =>
    fetch(`${server.base}${path}`, { ...init, headers: { ...says, .../** @type {any} */ (init.headers ?? {}), authorization: `Bearer ${token}` } })
  const at = (/** @type {string} */ path) => `/api/file?path=${encodeURIComponent(path)}`
  /** @param {string} path */
  const json = async (path) => {
    const answer = await call(path)
    if (answer.status !== 200) throw new Error(`${path} answered ${answer.status}: ${await answer.text()}`)
    return answer.json()
  }
  return {
    call,
    json,
    get: (/** @type {string} */ path) => call(at(path)),
    put: (/** @type {string} */ path, /** @type {string} */ body, headers = {}) => call(at(path), { method: 'PUT', body, headers }),
    remove: (/** @type {string} */ path, headers = {}) => call(at(path), { method: 'DELETE', headers }),
    rename: (/** @type {string} */ from, /** @type {string} */ to, headers = {}) =>
      call('/api/rename', { method: 'POST', body: JSON.stringify({ from, to }), headers: { 'content-type': 'application/json', ...headers } }),
    forget: (/** @type {string} */ path, headers = {}) =>
      call('/api/history/forget', { method: 'POST', body: JSON.stringify({ path }), headers: { 'content-type': 'application/json', ...headers } }),
    about: () => json('/api/vault'),
    /** @returns {Promise<string[]>} */
    paths: async () => (await json('/api/files')).files.map((/** @type {any} */ file) => file.path).sort(),
    /** @returns {Promise<any[]>} */
    history: async (/** @type {Record<string, string | number>} */ query = {}) =>
      (await json(`/api/history?${new URLSearchParams(Object.entries({ limit: 500, ...query }).map(([key, value]) => [key, String(value)]))}`)).entries,
    text: (/** @type {string} */ id, /** @type {'before' | 'after'} */ side) => call(`/api/history/text?id=${encodeURIComponent(id)}&side=${side}`),
    /** @returns {Promise<{ proposals: any[], next: string | null, waiting: number }>} */
    suggestions: (/** @type {Record<string, string | number>} */ query = {}) =>
      json(`/api/proposals?${new URLSearchParams(Object.entries({ limit: 500, ...query }).map(([key, value]) => [key, String(value)]))}`),
    suggestion: (/** @type {string} */ id, /** @type {'base' | 'after'} */ side) => call(`/api/proposals/text?id=${encodeURIComponent(id)}&side=${side}`),
    settle: (/** @type {string} */ id, /** @type {string} */ result, /** @type {string | undefined} */ reason = undefined, headers = {}) =>
      call('/api/proposals/settle', { method: 'POST', body: JSON.stringify({ id, result, reason }), headers: { 'content-type': 'application/json', ...headers } }),
    stream: () => rawStream(server, { token, headers: says }),
  }
}

/** @typedef {ReturnType<typeof as>} Caller */

/** The owner in a window of the app. @param {Opened} server */
export const owner = (server) => as(server, TOKEN, PERSON)
/** An AI app on this PC, which comes in with the owner's token and says so. @param {Opened} server @param {Record<string, string>} [says] */
export const app = (server, says = AI) => as(server, TOKEN, says)

/** An answer in the parts a caller can tell apart. @param {Promise<Response> | Response} answer */
export async function whole(answer) {
  const response = await answer
  const headers = Object.fromEntries([...response.headers].filter(([name]) => name !== 'date'))
  return { status: response.status, headers, body: await response.text() }
}

/** @param {Promise<Response> | Response} answer */
export async function refusal(answer) {
  const response = await answer
  const text = await response.text()
  let error = text
  try {
    error = JSON.parse(text).error
  } catch {
    // Not a refusal then, which is what the caller is shown.
  }
  return { status: response.status, error }
}

/** The one sentence for a change that is not allowed. @param {string} path */
export const NOT_ALLOWED = (path) => ({ status: 403, error: `You are not allowed to change "${path}".` })
/** The sentence for a file that is not there. @param {string} path */
export const NOT_THERE = (path) => ({ status: 404, error: `"${path}" is not in the vault.` })

/**
 * A change whose body is on its way for as long as the test likes.
 *
 * @param {Opened} server
 * @param {string} token
 * @param {{ method: string, path: string, body: string, headers?: Record<string, string> }} what
 */
export function slowly(server, token, { method, path, body, headers = {} }) {
  const bytes = Buffer.from(body)
  const sent = request(`${server.base}${path}`, {
    method,
    agent: false,
    headers: { authorization: `Bearer ${token}`, 'content-length': bytes.length, ...headers },
  })
  /** @type {Promise<{ status: number | undefined, error: string }>} */
  const answer = new Promise((done, fail) => {
    sent.once('response', (response) => {
      let text = ''
      response.on('data', (chunk) => (text += String(chunk)))
      response.once('error', fail)
      response.once('end', () => {
        // What is no refusal is shown as it came.
        let error = text
        try {
          error = JSON.parse(text).error ?? ''
        } catch {}
        done({ status: response.statusCode, error })
      })
    })
    // A server may hang up on what it has already answered.
    sent.on('error', fail)
  })
  answer.catch(() => {})
  sent.write(bytes.subarray(0, 1))
  return { answer, finish: () => void sent.end(bytes.subarray(1)), giveUp: () => void sent.destroy() }
}

/**
 * The program under test, and the reference beside it when that is another one:
 * where the specification gives no words, both have to say the same.
 */
export const PROGRAMS = EXTERNAL && JSON.stringify(serverCommand()) !== JSON.stringify(NODE_SERVER) ? [serverCommand(), NODE_SERVER] : [serverCommand()]

/**
 * The command line on the keys and accounts of a vault.
 *
 * @param {Vault} vault
 * @param {string[]} args
 * @param {string[]} [command]
 */
export const keysCommand = (vault, args, command) =>
  runCli(['--accounts', join(vault.home, 'pc', 'accounts.json'), ...args], { timeout: 30_000, ...(command ? { command } : {}) })

const PASSWORD = 'a long enough password'

/** An account on the folder of this vault. @param {Vault} vault @param {string} email */
export async function addAccount(vault, email) {
  await mkdir(join(vault.home, 'pc'), { recursive: true })
  const added = await keysCommand(vault, ['--vault', vault.root, '--add-account', email, '--password', PASSWORD])
  if (added.code !== 0) throw new Error(`the account was not made: ${added.err}`)
}

/** The token of a session of that account. @param {Opened} server @param {string} email @returns {Promise<string>} */
export async function signIn(server, email) {
  const answer = await fetch(`${server.base}/api/auth/login`, { method: 'POST', body: JSON.stringify({ email, password: PASSWORD }) })
  if (answer.status !== 200) throw new Error(`signing in answered ${answer.status}: ${await answer.text()}`)
  return (await answer.json()).token
}
