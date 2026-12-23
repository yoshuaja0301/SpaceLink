/**
 * An AI changes a note while somebody writes in it, and they take that back.
 *
 * What must hold is that nothing anybody typed is lost on the way: an undo
 * takes one change out of the note as it is now, and never puts an old copy
 * back over it. So what the notes hold is read from the disk with `fs`, and
 * not only from the page.
 *
 * The AI is played by plain requests with the headers SpaceLink's own command
 * sends. The whole of it runs twice, on a desktop and on a screen as wide as a
 * phone, each time with a server and a folder of its own.
 * `08-sync-server.mjs` says why the server picks its own port.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { chromium } from 'playwright'

import { spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

const PLAN = '# Plan\n\nThe shop opens in May.\n\nWho pays is not decided.\n\n## Notes\n\nNothing yet.\n'
/** With a byte order mark, Windows line endings and no last one: all of it has to come back. */
const LIST = '\uFEFF# List\r\n\r\n- bread\r\n- milk'
const SECRET = 'hunter2-on-the-door'

const problems = []

/** Start a server over `folder` and wait until it says where it is. */
async function serve(folder) {
  const server = spawnServer(
    ['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', '0', '--dist', DIST, '--print-ready'],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const { port } = await new Promise((ready, failed) => {
    let said = ''
    server.stdout.setEncoding('utf8')
    server.stdout.on('data', (chunk) => {
      said += chunk
      if (said.includes('\n')) ready(JSON.parse(said.slice(0, said.indexOf('\n'))))
    })
    server.once('error', failed)
    server.once('exit', (code) => failed(new Error(`the server exited with ${code} before reporting ready`)))
  })
  return { server, origin: `http://127.0.0.1:${port}` }
}

/** Every text the history in `folder` holds, and its logs. */
async function historyOf(folder) {
  const under = join(folder, '.spacelink', 'history')
  const names = await readdir(under, { recursive: true })
  const read = names.map(async (name) => {
    const file = join(under, name)
    // One may go while this looks: the server is still at work in there.
    const bytes = await stat(file).then((found) => (found.isFile() ? readFile(file) : null)).catch(() => null)
    if (!bytes) return ''
    return (name.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8')
  })
  return (await Promise.all(read)).join('\n')
}

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 15. history — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-history-e2e-'))
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  let server
  let context
  try {
    await mkdir(join(folder, 'Work'))
    await writeFile(join(folder, 'Plan.md'), PLAN)
    await writeFile(join(folder, 'List.md'), LIST)
    await writeFile(join(folder, 'Work', 'Budget.md'), '# Budget\n\nRent 900\n')
    await writeFile(join(folder, 'Work', 'Old.md'), '# Old\n\nKeep me.\n')
    const started = await serve(folder)
    server = started.server
    const { origin } = started

    context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', hasTouch: touch, isMobile: touch })
    const page = await context.newPage()
    const isFile = (url) => url.startsWith(`${origin}/api/file?`)
    page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      // Before it writes, an undo asks for the file, and one that is not there is an answer too.
      if (/^Failed to load/.test(message.text()) && isFile(message.location().url)) return
      if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
    })
    page.on('response', (response) => {
      if (response.status() === 404 && isFile(response.url())) return
      if (response.status() >= 400) problems.push(`[${name}] HTTP ${response.status()} ${response.url()}`)
    })
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })

    const editor = page.locator('.cm-content').first()
    const eventually = async (check, what) => {
      const deadline = Date.now() + 15_000
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await page.waitForTimeout(100)
      }
    }
    const holds = (note, check, what) =>
      eventually(
        async () => check(await onDisk(note).catch(() => null)),
        async () => `${what}: ${note} holds ${JSON.stringify(await onDisk(note).catch(() => null))}`,
      )

    /** A request by the AI. `session` is what its changes are grouped by. */
    const ask = (method, path, { session = 'chat-1', headers = {}, body } = {}) =>
      fetch(origin + path, {
        method,
        body,
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'x-spacelink-client': 'assistant',
          'x-spacelink-actor': 'claude-code',
          'x-spacelink-actor-name': 'Claude%20Code',
          'x-spacelink-session': session,
          ...headers,
        },
      })
    const file = (note) => `/api/file?path=${encodeURIComponent(note)}`
    /** The AI reads a note and saves it changed, as `edit_note` does. */
    const aiEdits = async (note, change, session) => {
      const there = await ask('GET', file(note))
      const body = change(there.ok ? await there.text() : '')
      const headers = { 'if-match': there.ok ? there.headers.get('etag') : '*' }
      const saved = await ask('PUT', file(note), { session, headers, body })
      must(saved.ok, `the AI could not save ${note}: ${saved.status} ${await saved.text()}`)
    }

    /** Run a command from the palette. */
    const command = async (label) => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette-input, .command-palette input').first()
      await field.waitFor()
      await field.fill(label)
      await page.getByRole('option', { name: label }).first().click()
    }
    const openNote = async (note) => {
      await page.keyboard.press('Control+p')
      await page.waitForTimeout(300)
      await page.keyboard.type(note)
      await page.waitForTimeout(450)
      await page.keyboard.press('Enter')
      await page.locator('.tab.is-active .tab-title', { hasText: note }).first().waitFor()
    }
    const toast = (text) => page.locator('.toast', { hasText: text }).first()
    const closeDrawer = async () => {
      const { x, y, height: tall } = await page.locator('.sidebar-scrim').boundingBox()
      await page.touchscreen.tap(x + 8, y + tall / 2)
      await page.locator('.sidebar-scrim').waitFor({ state: 'detached' })
    }
    const shown = async (part) => (await editor.innerText()).includes(part)

    await step(at('a device connects and opens a note to write in it'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await openNote('Plan')
      await page.locator('[aria-label="Edit view"]').first().click()
      await eventually(() => shown('opens in May'), 'the note is not in the editor')
    })

    // In a drawer over the note where there is no room beside it.
    const historyTab = page.locator('.history-panel')
    const showHistory = async () => {
      if ((await historyTab.count()) === 0) await command("Show this note's history")
      await historyTab.waitFor()
    }
    const changesTab = page.locator('.changes-view')
    const detail = page.locator('.change-detail')
    const rowsIn = (where, ...texts) => texts.reduce((rows, hasText) => rows.filter({ hasText }), where.getByRole('listitem'))

    await step(at('what an AI changes in the open note is shown there, and in the history with its name'), async () => {
      await aiEdits('Plan.md', (text) => text.replace('in May', 'in June'))
      await eventually(() => shown('opens in June'), 'the open note still has the old text')
      await showHistory()
      const row = rowsIn(historyTab, 'Claude Code', 'Edited')
      await row.waitFor()
      await row.getByText('1 line added, 1 line removed').waitFor()
      must((await historyTab.getByText('Older versions are kept for 90 days.').count()) === 1, 'it does not say how long versions are kept')
    })

    await step(at('undoing it keeps what the reader typed elsewhere in the note'), async () => {
      if (touch) await closeDrawer()
      await editor.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type('Typed by the reader.')
      // At once: what was typed last may not be saved yet.
      await showHistory()
      await rowsIn(historyTab, 'Claude Code').getByRole('button', { name: /^Undo/ }).click()
      await toast('Undid Claude Code\'s change to "Plan". Later changes were kept.').waitFor()
      await holds('Plan.md', (text) => text === `${PLAN}Typed by the reader.`, 'the undo went wrong')
      must((await shown('opens in May')) && (await shown('Typed by the reader.')), 'the editor shows another text than the file')
      await rowsIn(historyTab, 'Claude Code', 'Undone').waitFor()
    })

    await step(at('the undo is a change like any other, and can be undone'), async () => {
      await rowsIn(historyTab, 'You', 'Undid a change').getByRole('button', { name: /^Undo/ }).click()
      await holds('Plan.md', (text) => text === `${PLAN.replace('in May', 'in June')}Typed by the reader.`, 'the undo of the undo went wrong')
      await eventually(() => shown('opens in June'), 'the editor has another text than the file')
      if (touch) await closeDrawer()
    })

    await step(at('Ctrl+Z after it takes back the typing, and never brings the old text in'), async () => {
      await editor.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type(' More.')
      await holds('Plan.md', (text) => text.endsWith('Typed by the reader. More.'), 'what was typed is not at the end')
      const typed = await onDisk('Plan.md')
      await page.keyboard.press('Control+z')
      await holds('Plan.md', (text) => text === typed.slice(0, -' More.'.length), 'it took back something else')
    })

    await step(at('where the same line was changed since, it asks and writes nothing by itself'), async () => {
      await aiEdits('Plan.md', (text) => text.replace('Who pays is not decided.', 'The bank pays.'), 'chat-2')
      await eventually(() => shown('The bank pays.'), 'the open note still has the old text')
      await editor.getByText('The bank pays.').click()
      await page.keyboard.press('End')
      await page.keyboard.type(' Half of it.')
      await holds('Plan.md', (text) => text.includes('The bank pays. Half of it.'), 'what was typed was not saved')
      const before = await onDisk('Plan.md')
      await command('Undo the last AI change to this note')
      const question = detail.getByRole('alert')
      await question.getByText('The same lines were changed again after this.').waitFor()
      must(await question.getByRole('radio', { name: 'Keep what is there now' }).isChecked(), 'it would overwrite what is there')
      must((await onDisk('Plan.md')) === before, 'something was written before the answer')
      await question.getByRole('radio', { name: 'Put the old text back' }).check()
      await question.getByRole('button', { name: 'Undo with these choices' }).click()
      await holds(
        'Plan.md',
        (text) => text === before.replace('The bank pays. Half of it.', 'Who pays is not decided.'),
        'the choice was not followed',
      )
    })

    await step(at('a note an AI deleted comes back byte for byte'), async () => {
      const gone = await ask('DELETE', file('List.md'))
      must(gone.ok, `the AI could not delete it: ${gone.status}`)
      await command('Show deleted notes')
      const row = rowsIn(changesTab, 'List', 'Deleted')
      await row.waitFor()
      await row.getByRole('button', { name: /^Undo/ }).click()
      await toast('Undid Claude Code\'s change to "List".').waitFor()
      await holds('List.md', (text) => text === LIST, 'it is not what it was')
    })

    await step(at('everything an AI did in one go is undone together, but for what somebody wrote over'), async () => {
      const session = 'chat-3'
      await aiEdits('Work/New.md', () => '# New\n\nMade by the AI.\n', session)
      await aiEdits('Work/Budget.md', (text) => text.replace('900', '1000'), session)
      await aiEdits('Work/Budget.md', (text) => text.replace('1000', '1100'), session)
      await aiEdits('Plan.md', (text) => text.replace('Nothing yet.', 'The AI was here.'), session)
      const renamed = await ask('POST', '/api/rename', {
        session,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ from: 'Work/Old.md', to: 'Work/Older.md' }),
      })
      must(renamed.ok, `the AI could not rename: ${renamed.status}`)
      // The reader's own words, on the line the AI wrote.
      await openNote('Plan')
      await editor.getByText('The AI was here.').click()
      await page.keyboard.press('End')
      await page.keyboard.type(' So was I.')
      await holds('Plan.md', (text) => text.includes('The AI was here. So was I.'), 'what was typed was not saved')

      await command('Open changes')
      await changesTab.getByRole('button', { name: 'AIs', exact: true }).click()
      const group = changesTab.getByRole('region', { name: /^Claude Code · today .* · 4 notes$/ })
      await group.getByRole('button', { name: 'Undo all of this…' }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText('This undoes 5 changes to 4 notes.').waitFor()
      must((await onDisk('Work/Budget.md')).includes('1100'), 'it was undone before the reader said yes')
      await dialog.getByRole('button', { name: 'Undo 5 changes' }).click()
      await page.getByText('Undid 4 changes. 1 needs you: "Plan".').first().waitFor()
      const names = (await readdir(join(folder, 'Work'))).sort().join(' ')
      must(names === 'Budget.md Old.md', `the folder holds ${names}`)
      must((await onDisk('Work/Budget.md')) === '# Budget\n\nRent 900\n', 'the budget is not what it was')
      must((await onDisk('Plan.md')).includes('The AI was here. So was I.'), 'the words of the reader are gone')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
    })

    await step(at('a change made by another program is there too, as from outside'), async () => {
      await writeFile(join(folder, 'Work', 'Budget.md'), '# Budget\n\nRent 950\n')
      await changesTab.getByRole('button', { name: 'Outside', exact: true }).click()
      const row = rowsIn(changesTab, 'Budget', 'Changed')
      await row.waitFor()
      await row.locator('.change-open').click()
      await detail.getByText('Outside SpaceLink').waitFor()
      const difference = detail.getByRole('group', { name: 'What was changed' })
      await difference.waitFor()
      // Said, not only coloured.
      const said = await difference.innerText()
      must(/Removed:\s*Rent 900/.test(said) && /Added:\s*Rent 950/.test(said), 'the difference reads ' + JSON.stringify(said))
      await detail.getByRole('button', { name: 'Undo this change' }).click()
      await holds('Work/Budget.md', (text) => text === '# Budget\n\nRent 900\n', 'the change was not undone')
    })

    await step(at('the list and one change of it fit the screen'), async () => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      const list = changesTab.locator('.changes-list')
      if (!touch) {
        // With a sidebar on either side there is no room for both in 1280 px.
        await command('Toggle right sidebar')
        await list.waitFor()
        return void must(await detail.isVisible(), 'the change is not beside the list')
      }
      must(!(await list.isVisible()), 'the list is still beside the change')
      /** Every button there is on the screen, as high as a finger needs it. */
      const mustBeHighEnough = async () => {
        const low = await changesTab.locator('button:visible').evaluateAll((buttons) =>
          buttons.filter((button) => button.getBoundingClientRect().height < 43.5).map((button) => button.textContent),
        )
        must(low.length === 0, `too low to touch: ${JSON.stringify(low)}`)
      }
      await mustBeHighEnough()
      await detail.getByRole('button', { name: 'Back', exact: true }).click()
      await list.waitFor()
      await mustBeHighEnough()
    })

    await step(at('erasing the history of a note takes the old text off the disk'), async () => {
      await openNote('Plan')
      await aiEdits('Plan.md', (text) => `${text}\n${SECRET}\n`)
      await aiEdits('Plan.md', (text) => text.replace(`\n${SECRET}\n`, ''))
      must((await historyOf(folder)).includes(SECRET), 'it never was in the history, so this shows nothing')
      const note = await onDisk('Plan.md')
      await showHistory()
      // The list has them, so what goes was there.
      await rowsIn(historyTab, 'Claude Code', '2 lines removed').first().waitFor()
      await historyTab.getByRole('button', { name: "Erase this note's history…" }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText('Erase the old versions of "Plan"?').waitFor()
      await dialog.getByText('The note itself stays. This cannot be undone.').waitFor()
      await dialog.getByRole('button', { name: 'Erase', exact: true }).click()
      await historyTab.getByText('No changes yet. Changes made from now on are listed here.').waitFor()
      must(!(await historyOf(folder)).includes(SECRET), 'it is still in the history folder')
      must((await onDisk('Plan.md')) === note, 'the note itself was changed')
    })
  } finally {
    await context?.close()
    if (server && server.exitCode === null) {
      // It writes the last of the history as it goes.
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'history') > 0 ? 1 : 0
