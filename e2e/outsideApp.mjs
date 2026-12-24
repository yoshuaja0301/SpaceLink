/**
 * What the suites for links (27) and for the clipper (28) share: a server with
 * a folder of its own, a page of somebody else on another port, and a browser
 * that is watched for every request to a host it has no business with.
 */
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { must } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
export const TOKEN = 'e2e-token-'.padEnd(48, 'x')

export const SIZES = [
  { name: 'desktop', width: 1280, height: 800, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** `notes`: path to text. `pages`: path to HTML, or to `{ html, headers }`, on the other host. */
export async function start({ notes, pages, problems, size }) {
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-outside-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  for (const [path, text] of Object.entries(notes)) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), text)
  }
  const server = spawnServer(
    ['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const { ready } = await readReady(server)
  const app = `http://127.0.0.1:${ready.port}/`

  const other = createServer((request, response) => {
    const page = pages(app)[request.url.split('?')[0]]
    if (page === undefined) return void response.writeHead(request.url === '/favicon.ico' ? 204 : 404).end()
    const { html, headers = {} } = typeof page === 'string' ? { html: page } : page
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(html)
  })
  await new Promise((done) => other.listen(0, '127.0.0.1', done))
  const elsewhere = `http://127.0.0.1:${other.address().port}/`

  const contexts = []
  const { name, width, height, touch } = size
  /** A browser of its own. `expected`: what may fail in it, as `404 /api/file`. */
  const newBrowser = async (browser, { expected = /^$/, scheme = 'dark', ...options } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch, isMobile: touch, ...options })
    contexts.push(context)
    context.setDefaultTimeout(20_000)
    context.on('request', (request) => {
      const url = request.url()
      // The browser shows a PDF with pages of its own, which leave it for nowhere.
      if (!/^(data|blob|chrome|chrome-extension):/.test(url) && !url.startsWith(app) && !url.startsWith(elsewhere)) problems.push(`[${name}] ASKED ${url}`)
    })
    context.on('weberror', (error) => problems.push(`[${name}] PAGEERROR: ${error.error().message}`))
    context.on('console', (message) => {
      // Before it writes, the app may ask for a file that is not there.
      if (message.type() !== 'error' || /^Failed to load/.test(message.text())) return
      if (!expected.test(message.text())) problems.push(`[${name}] CONSOLE: ${message.text()}`)
    })
    context.on('response', (response) => {
      const said = `${response.status()} ${new URL(response.url()).pathname}`
      if (response.status() >= 400 && said !== '404 /api/file' && !expected.test(said)) problems.push(`[${name}] HTTP ${said}`)
    })
    return context
  }

  return {
    app,
    elsewhere,
    folder,
    newBrowser,
    onDisk: (path) => readFile(join(folder, path), 'utf8').catch(() => null),
    /** The notes, without what the server keeps beside them. */
    files: async () => (await readdir(folder, { recursive: true })).filter((path) => path.endsWith('.md') && !path.startsWith('.')).map((path) => basename(path)).sort(),
    /** One of the commands about keys, given the way a person gives it. */
    command: async (...args) => {
      const { code, out, err } = await runCli([...where, '--vault', folder, ...args])
      must(code === 0, `${args.join(' ')} exited with ${code}: ${err}`)
      return out
    },
    async stop() {
      for (const context of contexts) await context.close()
      if (server.exitCode === null) {
        const gone = new Promise((done) => server.once('exit', done))
        server.kill('SIGTERM')
        await gone
      }
      other.closeAllConnections()
      await new Promise((done) => other.close(done))
      await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    },
  }
}

/** The dialog and what is around it, on one page. */
export function on(page) {
  const dialog = page.locator('.modal').last()
  const button = (label) => dialog.getByRole('button', { name: label, exact: true })
  return {
    dialog,
    button,
    text: dialog.getByLabel('Text', { exact: true }),
    field: (label) => dialog.getByLabel(label, { exact: true }),
    toast: (words) => page.locator('.toast', { hasText: words }).first(),
    /** Press as soon as it is no longer dead. */
    press: async (label) => {
      await page.waitForFunction(
        (wanted) => [...document.querySelectorAll('.modal')].at(-1)?.querySelectorAll('.modal-footer button')
          && [...[...document.querySelectorAll('.modal')].at(-1).querySelectorAll('.modal-footer button')].some((one) => one.textContent === wanted && !one.hasAttribute('aria-disabled')),
        label,
      )
      await button(label).click()
    },
    gone: () => page.locator('.modal').waitFor({ state: 'detached' }),
    run: async (label) => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette-input').first()
      await field.waitFor()
      await field.fill(label)
      await page.getByRole('option', { name: label }).first().click()
    },
    active: (title) => page.locator('.pane.is-active .tab.is-active .tab-title', { hasText: title }).first().waitFor(),
  }
}

export async function eventually(check, what, ms = 15_000) {
  const deadline = Date.now() + ms
  while (!(await check())) {
    must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
    await new Promise((done) => setTimeout(done, 100))
  }
}

export const connected = async (page) => {
  await page.locator('.statusbar').waitFor({ timeout: 40_000 })
  await page.waitForFunction(() => !document.querySelector('.statusbar')?.textContent.includes('Demo vault'))
}
/** Connect to the server in the vault picker that lies there. */
export async function connect(page, app, key) {
  await page.locator('.vault-picker').waitFor()
  if ((await page.locator('.vault-connect').count()) === 0) await page.locator('.vault-picker-option[data-choice="remote"]').click()
  await page.getByLabel('Server address').fill(app)
  await page.getByRole('radio', { name: 'Access token' }).click()
  await page.getByLabel('Access token').fill(key)
  await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
  await page.locator('.vault-picker').waitFor({ state: 'detached' })
}
/** The same from the beginning, in a browser that has never been here. It stays connected in its other windows. */
export async function signIn(page, app, key) {
  await page.goto(app, { waitUntil: 'networkidle' })
  await page.locator('.statusbar').waitFor({ timeout: 40_000 })
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
  await connect(page, app, key)
  await connected(page)
}

/** What a finger has to hit in `where` is large enough for one. */
export async function forFingers(where) {
  const small = await where.locator('button:visible, a.btn:visible, input.input:visible, select:visible, .outside-how label, .outside-pictures').evaluateAll((all) =>
    all.map((one) => [one.textContent || one.id, Math.round(one.getBoundingClientRect().height)]).filter(([, height]) => height < 40))
  must(small.length === 0, `too low for a finger: ${JSON.stringify(small)}`)
}
