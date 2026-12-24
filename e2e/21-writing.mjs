/**
 * Templates, unique notes, and joining and splitting notes.
 *
 * What must hold is that no text is lost: whatever stops half way, the text is
 * in one of the notes or in both. So the app talks to a real server over a real
 * folder, the server is killed in the middle of a merge, and what the notes hold
 * is read from the disk with `fs`.
 *
 * The whole of it runs twice: on a desktop with the keyboard alone, and by touch
 * on a screen as wide as a phone.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { readReady, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(ROOT, 'dist')
const TOKEN = 'e2e-token-'.padEnd(48, 'x')
/** A folder to put pictures of the screens in, for whoever wants to look at them. */
const SHOTS = process.env.SPACELINK_E2E_SHOTS

const NOTES = {
  'Home.md': '# Home\n\nRead [[Ideas]] and [[Ideas#Later|what is later]].\n',
  'Ideas.md': '---\nstatus: todo\naliases:\n  - Thoughts\n---\n# Ideas\n\nA garden on the roof.\n\n## Later\n\nA pond.\n',
  'Plan.md': '---\nstatus: done\n---\n# Plan\n\nWhat we do.\n',
  'Long.md': '# Long\n\nFirst part.\n\nSecond part.\n',
  'One.md': '# One\n\nText of one.\n',
  'Two.md': '# Two\n\nText of two.\n',
  'Uses.md': 'See [[One]].\n',
  'Meeting.md': '',
  'Templates/Meeting.md': '---\nkind: meeting\n---\n## {{title}} on {{date:YYYY}}\n\nWho was there: \n',
}

const problems = []

async function walk(browser, { name, width, height, touch, theme }) {
  console.log(`== 21. writing — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-writing-e2e-'))
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  const there = async () => (await readdir(folder)).filter((file) => file.endsWith('.md')).sort()
  let server
  let context
  const serve = async (port) => {
    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', String(port), '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    return (await readReady(server)).ready
  }
  try {
    await mkdir(join(folder, 'Templates'))
    for (const [note, text] of Object.entries(NOTES)) await writeFile(join(folder, note), text)
    const { port } = await serve(0)
    const origin = `http://127.0.0.1:${port}`

    context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' })
    const page = await context.newPage()
    /** A server that is away on purpose is complained of in the console. */
    let away = false
    page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error' && !away) problems.push(`[${name}] CONSOLE: ${message.text()}`)
    })
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })

    const shot = (what) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}-${what}.png`) })
    const holds = async (note, check, what) => {
      const deadline = Date.now() + 15_000
      for (;;) {
        const text = await onDisk(note).catch(() => null)
        if (text !== null && check(text)) return
        must(Date.now() < deadline, `${what}: ${note} holds ${JSON.stringify(text)}`)
        await page.waitForTimeout(100)
      }
    }
    const chooser = page.locator('.chooser')
    const dialog = page.locator('.modal')

    /** Pick a row of the palette by typing. */
    const pick = async (keys, words) => {
      await page.keyboard.press(keys)
      const field = page.locator('.palette-input')
      await field.waitFor()
      await field.pressSequentially(words)
      await page.locator('.palette-item', { hasText: words }).first().waitFor()
      if (touch) await page.locator('.palette-item', { hasText: words }).first().tap()
      else await page.keyboard.press('Enter')
    }
    const open = async (note) => {
      await pick('Control+p', note)
      await page.locator('.cm-content, .markdown-preview, .markdown-body').first().waitFor()
      await page.waitForTimeout(300)
    }
    const run = (command) => pick('Control+Shift+p', command)
    /** Choose a note in the dialog, and do something with it. */
    const choose = async (note, button, keys) => {
      await chooser.waitFor()
      await page.locator('.chooser .palette-input').pressSequentially(note)
      if (!touch) return page.keyboard.press(keys)
      if (keys !== 'Control+Enter') await chooser.getByRole('option', { name: note }).first().tap()
      // Where there is only one thing to do, the tap has done it.
      if (button === 'Insert') return
      await chooser.getByRole('button', { name: button }).tap()
    }
    const press = (button) => (touch ? dialog.getByRole('button', { name: button }).tap() : pressByKey(button))
    /** With Tab to the button, and Enter. */
    const pressByKey = async (button) => {
      for (let i = 0; i < 8; i += 1) {
        await page.keyboard.press('Tab')
        if ((await page.evaluate(() => document.activeElement?.textContent)) === button) return page.keyboard.press('Enter')
      }
      throw new Error(`Tab does not reach "${button}"`)
    }
    const editing = async () => {
      if (!(await page.locator('.cm-content').count())) await page.locator('[aria-label="Editing view"]').first().click()
      await page.locator('.cm-content').first().focus()
    }

    await step(at('a device connects'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
    })

    await step(at('a template is put in at the cursor, with its properties'), async () => {
      await open('Meeting')
      await editing()
      await run('Insert template')
      await chooser.waitFor()
      if (touch) {
        const small = await chooser.locator('button, [role="option"]').evaluateAll((all) =>
          all.filter((one) => one.getBoundingClientRect().height < 40).map((one) => one.textContent),
        )
        must(small.length === 0, `too small for a finger: ${small.join(', ')}`)
      }
      await shot('template')
      await choose('Meeting', 'Insert', 'Enter')
      const year = new Date().getFullYear()
      await holds('Meeting.md', (text) => text === `---\nkind: meeting\n---\n\n## Meeting on ${year}\n\nWho was there: \n`, 'not the template')
      // The cursor is where one goes on writing.
      must(await page.evaluate(() => document.activeElement?.classList.contains('cm-content')), 'the editor has not the focus')
    })

    await step(at('two unique notes made in one minute get two names'), async () => {
      const before = (await there()).length
      await run('New unique note')
      await page.waitForTimeout(600)
      await run('New unique note')
      await page.waitForTimeout(1200)
      const made = (await there()).filter((file) => /^\d{12}\.md$/.test(file))
      must(made.length === 2 && (await there()).length === before + 2, `made: ${made.join(', ')}`)
      return made.join(', ')
    })

    await step(at('a selection moves to a new note, and leaves a link'), async () => {
      await open('Long')
      await editing()
      await page.keyboard.press('Control+End')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('Shift+End')
      await run('Extract the selection')
      await chooser.waitFor()
      await shot('extract')
      await choose('Second', 'New note', 'Control+Enter')
      await holds('Second.md', (text) => text === '# Second\n\nSecond part.\n', 'not the text')
      await holds('Long.md', (text) => text === '# Long\n\nFirst part.\n\n[[Second]]\n', 'no link')
    })

    await step(at('a note is merged, its links follow, and it is gone'), async () => {
      await open('Ideas')
      await run('Merge this note with another')
      await choose('Plan', 'Add at the end', 'Enter')
      await dialog.waitFor()
      const words = await dialog.innerText()
      must(words.includes('Merge "Ideas" into "Plan"?'), words)
      must(words.includes('"Ideas" is deleted afterwards, and 2 links to it are changed. You can bring it back from the history.'), words)
      must(words.includes('"Ideas" has status "todo". "Plan" keeps "done".'), words)
      await shot('merge')
      await press('Merge')
      await dialog.waitFor({ state: 'detached' })
      const text = await onDisk('Plan.md')
      must(text.endsWith('What we do.\n\n# Ideas\n\nA garden on the roof.\n\n## Later\n\nA pond.\n'), JSON.stringify(text))
      must(text.includes('Thoughts') && text.includes('status: done'), JSON.stringify(text))
      must((await onDisk('Home.md')) === '# Home\n\nRead [[Plan]] and [[Plan#Later|what is later]].\n', await onDisk('Home.md'))
      must(!(await there()).includes('Ideas.md'), 'Ideas is still there')
    })

    await step(at('a server that stops once the text is written leaves both notes there'), async () => {
      // The first write that is not of "Two" comes after the vault has said that it has the text.
      let killed
      const gone = new Promise((done) => (killed = done))
      await page.route('**/api/file?path=*', async (route) => {
        const request = route.request()
        if (request.method() !== 'GET' && request.url().includes('Uses.md')) {
          if (!away) {
            away = true
            const ended = new Promise((done) => server.once('exit', done))
            server.kill('SIGKILL')
            await ended
            killed()
          }
        }
        await route.continue().catch(() => {})
      })
      await open('One')
      await run('Merge this note with another')
      await choose('Two', 'Add at the end', 'Enter')
      await dialog.waitFor()
      await press('Merge')
      await gone
      must((await onDisk('Two.md')) === '# Two\n\nText of two.\n\n# One\n\nText of one.\n', await onDisk('Two.md'))
      must((await onDisk('One.md')) === NOTES['One.md'], 'One has another text')
      must((await onDisk('Uses.md')) === NOTES['Uses.md'], 'Uses has another text')
      const alert = dialog.getByRole('alert')
      await alert.waitFor({ timeout: 60_000 })
      const said = await alert.innerText()
      must(said.includes('"One" was kept, and its text is in "Two" as well.'), said)
      await shot('stopped')
      // It comes back at the same address, and the rest is done.
      await serve(port)
      await page.unroute('**/api/file?path=*')
      for (let i = 0; i < 20 && (await dialog.count()); i += 1) {
        const again = dialog.getByRole('button', { name: 'Try again' })
        if (await again.count()) await (touch ? again.tap() : again.press('Enter')).catch(() => {})
        await page.waitForTimeout(1500)
      }
      must(!(await dialog.count()), `still: ${await dialog.innerText().catch(() => '')}`)
      away = false
      must((await onDisk('Two.md')) === '# Two\n\nText of two.\n\n# One\n\nText of one.\n', 'written twice')
      must((await onDisk('Uses.md')) === 'See [[Two]].\n', await onDisk('Uses.md'))
      must(!(await there()).includes('One.md'), 'One is still there')
      const copies = (await there()).filter((file) => /conflict/i.test(file))
      must(copies.length === 0, `conflict copies: ${copies.join(', ')}`)
      return said
    })

    await step(at('the settings fit, and say what is wrong with a name'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-settings')))
      const field = dialog.getByLabel('Name of unique notes')
      await field.scrollIntoViewIfNeeded()
      await field.fill('YYYY/MM')
      await dialog.getByText('The name of a note cannot have "/" in it.').waitFor()
      await shot('settings')
      const body = await dialog.locator('.modal-body').evaluate((one) => one.scrollWidth - one.clientWidth)
      must(body <= 1, `${body} px wider than the dialog`)
      await field.fill('YYYYMMDDHHmm')
      await dialog.getByLabel('Template folder').scrollIntoViewIfNeeded()
      await shot('settings-top')
      await page.keyboard.press('Escape')
    })
  } finally {
    await context?.close()
    if (server && server.exitCode === null && server.signalCode === null) {
      const ended = new Promise((done) => server.once('exit', done))
      server.kill()
      await ended
    }
    await rm(folder, { recursive: true, force: true })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'keyboard', width: 1280, height: 860, touch: false, theme: 'dark' })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true, theme: 'light' })
} finally {
  await browser.close()
}
process.exit(report(problems, 'writing') ? 1 : 0)
