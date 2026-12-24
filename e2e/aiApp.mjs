/**
 * An AI app as SpaceLink meets one: a program of its own (`spacelink-desktop
 * mcp`), started and spoken to the way an AI app does it, with settings in a
 * folder of its own. For the suites with an AI in them.
 */
import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import { splitCommand } from '../server/testing/serverUnderTest.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** What an AI app starts: the program that is named, or the one built last; null for none. */
export function memoryProgram() {
  const named = process.env.SPACELINK_MCP_CMD?.trim()
  if (named) return splitCommand(named)
  // Elsewhere its settings cannot be put in a folder of the test's own.
  if (process.platform !== 'linux') return null
  const built = ['debug', 'release'].flatMap((kind) => {
    const program = join(ROOT, 'target', kind, 'spacelink-desktop')
    try {
      return [{ program, at: statSync(program).mtimeMs }]
    } catch {
      return []
    }
  })
  return built.length === 0 ? null : [built.sort((a, b) => b.at - a.at)[0].program]
}

/** An AI app with a program of its own, that talks to it over pipes. */
export class App {
  #child
  #answers = new Map()
  #next = 1

  /**
   * `client` is what the app calls itself. `assistant` is what its settings say of
   * the server, `{ address, token }`, and of what it may do.
   */
  static async start(command, client, assistant) {
    const app = new App()
    app.home = await mkdtemp(join(tmpdir(), 'spacelink-app-e2e-'))
    const folder = join(app.home, 'md.spacelink.desktop')
    await mkdir(folder)
    await writeFile(
      join(folder, 'settings.json'),
      JSON.stringify({
        version: 1,
        vault: join(app.home, 'notes'),
        port: 4898,
        token: 'of-this-pc-'.padEnd(43, 'x'),
        role: 'client',
        share: { enabled: false, port: 4899 },
        startAtLogin: false,
        assistant: { enabled: true, access: 'read', folder: 'Memory', hidden: [], ...assistant },
      }),
    )
    const [program, ...words] = command
    const env = { ...process.env, XDG_CONFIG_HOME: app.home, HOME: app.home }
    delete env.DISPLAY
    delete env.WAYLAND_DISPLAY
    const child = spawn(program, [...words, 'mcp'], { stdio: ['pipe', 'pipe', 'inherit'], env })
    app.#child = child
    app.gone = new Promise((done) => {
      child.once('exit', done)
      child.once('error', done)
    })
    // One that stopped answers nobody any more: whoever waits is told.
    void app.gone.then((why) => {
      for (const { failed } of app.#answers.values()) failed(new Error(`${client}: the program is gone (${why})`))
      app.#answers.clear()
    })
    child.stdin.on('error', () => {})
    createInterface({ input: child.stdout }).on('line', (line) => {
      const { id, result, error } = JSON.parse(line)
      const waiting = app.#answers.get(id)
      app.#answers.delete(id)
      if (error) waiting?.failed(new Error(`${client}: ${error.message}`))
      else waiting?.done(result)
    })
    const clientInfo = { name: client, version: '1' }
    await app.#ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo })
    app.#send({ method: 'notifications/initialized' })
    const { tools } = await app.#ask('tools/list', {})
    /** The names of what it can do: one built earlier can do less. */
    app.tools = tools.map((tool) => tool.name)
    app.knowsTasks = app.tools.includes('claim_task')
    return app
  }

  #send(message) {
    this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  #ask(method, params) {
    const id = this.#next++
    return new Promise((done, failed) => {
      this.#answers.set(id, { done, failed })
      this.#send({ id, method, params })
    })
  }

  /** What a tool said, and whether it did what was asked. */
  async does(name, args) {
    const { content, isError } = await this.#ask('tools/call', { name, arguments: args })
    return { ok: isError !== true, said: content.map((part) => part.text).join('\n') }
  }

  async stop() {
    this.#child.stdin.end()
    const late = setTimeout(() => this.#child.kill('SIGKILL'), 5_000)
    await this.gone
    clearTimeout(late)
    await rm(this.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
