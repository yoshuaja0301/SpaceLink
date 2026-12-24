// @ts-check
/**
 * The meaning engine of the Node server, as a program of its own.
 *
 * Two uses. It serves one vault folder with nothing but `/api/meaning*` and
 * `/api/health`, for whoever `x-test-caller` names, so the engine can be tested
 * without the server around it. And with `--ask` it answers questions about
 * single texts, a line of JSON for a line of JSON, which is how the two engines
 * are compared on thousands of texts. `crates/spacelink-server/examples/meaning_host.rs`
 * is the same around the Rust engine.
 */
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'

import { VaultStore } from '../vaultStore.mjs'
import * as engine from '../meaning.mjs'

/** By name, as the tests may be there before the engine is whole. @type {any} */
const { createMeaning, Model, pieces, getMeaning, removeMeaning } = engine
const [what, ...args] = process.argv.slice(2)

if (what === '--serve') serve(args[0], args[1])
else if (what === '--ask') await ask(args[0])
else if (what === '--get-meaning') await say(() => getMeaning(args[0]))
else if (what === '--remove-meaning') await say(() => removeMeaning(args[0]))
else throw new Error('--serve <vault> <dir> | --ask <model folder> | --get-meaning <dir> | --remove-meaning <dir>')

/** @param {string} vault @param {string} dir */
function serve(vault, dir) {
  const context = { store: new VaultStore(vault) }
  const meaning = createMeaning({ dir })
  const json = (/** @type {import('node:http').ServerResponse} */ response, /** @type {number} */ status, /** @type {unknown} */ body) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }
  const server = createServer(async (request, response) => {
    const url = new URL(`http://localhost${request.url}`)
    try {
      if (url.pathname === '/api/health') return json(response, 200, { ok: true })
      const caller = JSON.parse(String(request.headers['x-test-caller']))
      if (!(await meaning.handle(request, response, url, context, caller))) {
        json(response, 404, { error: `No such endpoint: ${request.method} ${url.pathname}` })
      }
    } catch (error) {
      // A refusal of the store's, which the server passes on in the same way. What
      // nobody expected, the test should see.
      if (typeof error?.status === 'number' && !response.headersSent) json(response, error.status, { error: error.message })
      else if (!response.headersSent) json(response, 500, { error: `The engine threw: ${error?.stack}` })
      else response.destroy()
    }
  })
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    process.stdout.write(`${JSON.stringify({ spacelink: 'ready', url: `http://127.0.0.1:${port}/`, port })}\n`)
  })
  // The leash the server itself has: whoever started this has gone.
  process.stdin.resume()
  process.stdin.once('end', async () => {
    server.close()
    server.closeAllConnections()
    await meaning.close()
    process.exit(0)
  })
}

/** @param {string} folder */
async function ask(folder) {
  const model = new Model(folder)
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const { tokens, note } = JSON.parse(line)
    const answer = tokens !== undefined ? [...model.tokens(tokens)] : pieces(note).map((/** @type {any} */ piece) => [piece.line, piece.heading, piece.text])
    if (!process.stdout.write(`${JSON.stringify(answer)}\n`)) await new Promise((done) => process.stdout.once('drain', () => done(undefined)))
  }
}

/** @param {() => Promise<string>} work */
async function say(work) {
  try {
    process.stdout.write(`${await work()}\n`)
  } catch (error) {
    process.stderr.write(`${error?.message}\n`)
    process.exitCode = 1
  }
}
