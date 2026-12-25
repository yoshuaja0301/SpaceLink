/**
 * Files: a copy, another folder, what was written about a file that moved, a
 * search in one folder, and notes that were written for other apps.
 *
 * What counts is what the files hold, so they are read from the disk with `fs`,
 * to the letter. All of it runs twice: on a desktop, by keyboard, and on a
 * screen as wide as a phone, by touch, where a menu is a finger held down. Rina
 * may only read a part, and is told so before she tries.
 *
 * What the desktop app adds, the file manager and a second window, is tested in
 * `src-tauri`. Here it must not be there at all.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const PLAN = '---\nstatus: draft\n---\n# Plan\n\nThe shop opens in May. ^start\n\n![[cover.png]]\n'
const HOME = '# Home\n\nSee [[Books/Plan]], [the plan](Books/Plan.md) and ![[Books/Plan#^start]].\n'
const BASE = [
  'filters:',
  '  or:',
  '    - file.hasLink("Books/Plan.md")',
  '    - file.inFolder("Books")',
  'formulas:',
  '  first: link("Books/Plan.md", "The plan")',
  'views:',
  '  - type: table',
  '    name: Table',
  '    order: [file.name, formula.first]',
  '',
].join('\n')
const OLD = [
  '---',
  'tag: work, home',
  '---',
  '# Old',
  '',
  'A ^^marked^^ word and #[[two words]].',
  '{{[[TODO]]}} Call the baker',
  '',
  '`^^code^^` $a ::b:: c$ https://example.org/#[[x]]',
  '',
  '```',
  '^^more code^^',
  '```',
  '',
].join('\n')
const NEW = OLD.replace('tag: work, home', 'tags:\n  - work\n  - home').replace('^^marked^^', '==marked==').replace('#[[two words]]', '#two-words').replace('{{[[TODO]]}}', '- [ ]')

const problems = []

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 39. files — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-files-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  const files = async () => (await readdir(folder, { recursive: true, withFileTypes: true })).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name).slice(folder.length + 1)).filter((path) => !path.startsWith('.')).sort()
  const contexts = []
  let server

  try {
    for (const one of ['Books', 'Archive', 'Old notes', 'Locked']) await mkdir(join(folder, one), { recursive: true })
    const all = {
      'Home.md': HOME,
      'Books/Plan.md': PLAN,
      'Books/cover.png': PIXEL,
      'Books/Task.md': '---\ntype: task\nstatus: doing\nclaimed_by: Robot\nclaimed_until: 2099-01-01 00:00\nclaim: c0123abcd\n---\nBuild it.\n',
      'Reading.base': BASE,
      'Archive/Start.md': 'Old things.\n',
      'Locked/Start.md': 'Not for everyone.\n',
      'Old notes/One.md': OLD,
      'Old notes/Two.md': 'And ::this::.\n',
      'Trap.md': '<a href="spacelink-reveal:Home.md">one</a> [two](spacelink-reveal:Home.md)\n',
    }
    for (const [path, text] of Object.entries(all)) await writeFile(join(folder, path), text)
    server = spawnServer(['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    const made = await runCli([...where, '--vault', folder, '--add-person', 'Rina', '--access', 'write', '--access', 'Locked=read'])
    const rina = /\bslk_[\w-]{43}(?![\w-])/.exec(made.out)?.[0]
    must(rina, `no key was given: ${made.err}`)

    const device = async (token, theme = 'dark') => {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch })
      contexts.push(context)
      context.setDefaultTimeout(15_000)
      const page = await context.newPage()
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
      })
      await page.goto(origin, { waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(token)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      return page
    }

    let page = await device(TOKEN)
    const eventually = async (check, what) => {
      const deadline = Date.now() + 15_000
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await page.waitForTimeout(100)
      }
    }
    const holds = (note, check, what) =>
      eventually(
        async () => check(await onDisk(note).catch(() => '')),
        async () => `${what}: ${note} holds ${JSON.stringify(await onDisk(note).catch((error) => error.message))}`,
      )
    const press = (target) => (touch ? target.tap() : target.click())
    const run = async (label) => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette-input').first()
      await field.fill(label)
      await press(page.getByRole('option', { name: label }).first())
    }
    const row = (path) => page.locator(`[role="treeitem"][data-path="${path}"]`)
    /** The list of files, which lies over the note on a phone. */
    const showFiles = async () => {
      if (!(await page.locator('.sidebar').isVisible())) await run('Toggle left sidebar')
      await page.locator('.sidebar').waitFor()
      if (!(await page.getByRole('tree', { name: 'Vault files' }).isVisible())) await press(page.getByRole('button', { name: 'Files', exact: true }))
    }
    const unfold = async (path) => {
      await showFiles()
      if ((await row(path).getAttribute('aria-expanded')) === 'false') await press(row(path))
    }
    /** The menu of a row: with the key for it, or a finger held down. */
    const menuOf = async (path) => {
      await showFiles()
      await row(path).scrollIntoViewIfNeeded()
      if (!touch) {
        await row(path).focus()
        await page.keyboard.press('Shift+F10')
      } else {
        const box = await row(path).boundingBox()
        const finger = await page.context().newCDPSession(page)
        await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 60, y: box.y + box.height / 2 }] })
        await page.getByRole('menu').waitFor()
        await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      await page.getByRole('menu').waitFor()
    }
    const item = (label) => page.getByRole('menuitem', { name: label, exact: true })
    const choose = async (label) => {
      if (touch) return press(item(label))
      // By keyboard, as far as it is.
      for (let presses = 0; presses < 40; presses += 1) {
        if (await item(label).evaluate((element) => element.closest('[role="menu"]').getAttribute('aria-activedescendant') === element.id)) return page.keyboard.press('Enter')
        await page.keyboard.press('ArrowDown')
      }
      throw new Error(`the keys do not reach "${label}"`)
    }
    /** "Move to", with a folder that is typed. */
    const dialog = () => page.getByRole('dialog', { name: /^Move "/ })
    const moveTo = async (typed) => {
      await dialog().waitFor()
      await dialog().getByRole('combobox').fill(typed)
      if (touch) await press(dialog().getByRole('option').first())
      else await page.keyboard.press('Enter')
      await dialog().waitFor({ state: 'detached' })
    }
    const large = async (targets, what) => {
      if (!touch) return
      for (const target of await targets.all()) {
        const box = await target.boundingBox()
        must(box === null || box.height >= 40, `${what} is ${box?.height} px high: ${await target.innerText()}`)
      }
    }
    const inside = async () => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      must(wide <= 0, `the page is ${wide} px wider than the screen`)
    }
    const shoot = async (what) => {
      await inside()
      if (!SHOTS) return
      await mkdir(SHOTS, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme })
        await page.waitForTimeout(250)
        await page.screenshot({ path: join(SHOTS, `${name}-${what}-${theme}.png`) })
      }
    }
    let steps = 0
    const walkStep = (what, does) =>
      step(at(what), async () => {
        steps += 1
        try {
          return await does()
        } catch (error) {
          if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-failed-${steps}.png`) }).catch(() => {})
          await page.keyboard.press('Escape')
          throw error
        }
      })

    /* ---- a copy ---------------------------------------------------------------- */

    await walkStep('a copy of a note lies beside it, to the letter, and is opened', async () => {
      await unfold('Books')
      await menuOf('Books/Plan.md')
      must((await item('Show in file manager').count()) === 0, 'a browser offers the file manager')
      await shoot('menu')
      await choose('Make a copy')
      await holds('Books/Plan 2.md', (text) => text === PLAN, 'no copy')
      await showFiles()
      await page.locator('[role="treeitem"].is-active[data-path="Books/Plan 2.md"]').waitFor()
      must((await onDisk('Books/Plan.md')) === PLAN && (await onDisk('Home.md')) === HOME, 'something else changed')
    })

    await walkStep('a picture is copied byte by byte', async () => {
      await menuOf('Books/cover.png')
      await choose('Make a copy')
      await eventually(async () => (await files()).includes('Books/cover 2.png'), 'no copy')
      must((await readFile(join(folder, 'Books/cover 2.png'))).equals(PIXEL), 'it is another picture')
    })

    await walkStep('a copy of a task is a task of its own, which nobody works on', async () => {
      await menuOf('Books/Task.md')
      await choose('Make a copy')
      await holds('Books/Task 2.md', (text) => text === '---\ntype: task\nstatus: todo\n---\nBuild it.\n', 'two tasks with one claim')
      must((await onDisk('Books/Task.md')).includes('claim: c0123abcd'), 'the task itself was let go')
    })

    /* ---- another folder ---------------------------------------------------------- */

    await walkStep('a note moves to another folder, and links and bases follow', async () => {
      await menuOf('Books/Plan.md')
      await choose('Move to…')
      await dialog().waitFor()
      must((await dialog().getByRole('option', { name: /Books/ }).first().getAttribute('aria-disabled')) === 'true', 'it can go where it is')
      await large(dialog().getByRole('option'), 'a folder')
      await large(dialog().getByRole('button'), 'a button')
      await shoot('move')
      await moveTo('arch')
      await holds('Archive/Plan.md', (text) => text === PLAN, 'it is not there')
      must(!(await files()).includes('Books/Plan.md'), 'it is in the old folder still')
      await holds('Home.md', (text) => text === HOME.replaceAll('Books/Plan', 'Archive/Plan'), 'the links do not follow')
      await holds('Reading.base', (text) => text === BASE.replaceAll('Books/Plan.md', 'Archive/Plan.md'), 'the base does not follow')
    })

    await walkStep('a folder moves into a new one, with all that is in it', async () => {
      const before = (await files()).filter((path) => path.startsWith('Books/'))
      await menuOf('Books')
      await choose('Move to…')
      await moveTo('Shelf/2026')
      await eventually(async () => (await files()).filter((path) => path.startsWith('Shelf/2026/Books/')).length === before.length, async () => `it holds ${await files()}`)
      must(!(await files()).some((path) => path.startsWith('Books/')), 'some of it stayed')
      await holds('Reading.base', (text) => text.includes('file.inFolder("Shelf/2026/Books")'), 'the base does not follow')
      must((await readFile(join(folder, 'Shelf/2026/Books/cover.png'))).equals(PIXEL), 'the picture changed')
    })

    await walkStep('the file that is open is moved and copied from the list of commands', async () => {
      await run('Move this file to another folder')
      await moveTo('Old notes')
      await eventually(async () => (await files()).includes('Old notes/Task 2.md'), async () => `it holds ${await files()}`)
      await run('Make a copy of this file')
      await eventually(async () => (await files()).includes('Old notes/Task 3.md'), async () => `it holds ${await files()}`)
    })

    /* ---- in this folder ------------------------------------------------------------ */

    await walkStep('a search in one folder finds nothing outside it', async () => {
      await menuOf('Old notes')
      await choose('Search in this folder')
      const field = page.getByLabel('Search notes').first()
      await eventually(async () => (await field.inputValue()) === 'folder:"Old notes" ', async () => `it looks for ${await field.inputValue()}`)
      await field.press('End')
      await field.pressSequentially('this')
      await eventually(async () => /Two/.test(await page.locator('.sidebar').innerText()), 'it is not found')
      must(!/Home/.test(await page.locator('.search-results').innerText()), 'it found one outside')
    })

    /* ---- written for another app ----------------------------------------------------- */

    const converter = () => page.getByRole('dialog', { name: /^Convert formatting/ })
    const convert = () => converter().getByRole('button', { name: /^Convert/ })

    await walkStep('what another app wrote is shown first, and changed only where it is ticked', async () => {
      await run('Convert formatting from other apps')
      await converter().getByRole('checkbox', { name: 'Marked text' }).waitFor()
      for (const box of await converter().getByRole('checkbox').all()) must(!(await box.isChecked()), 'something is ticked')
      must(await convert().isDisabled(), 'it can be done unseen')
      for (const kind of ['Old property names', 'Marked text', 'Tags of several words', 'To-dos']) await press(converter().getByRole('checkbox', { name: kind }))
      // One of the notes not.
      await press(converter().getByRole('list', { name: 'Marked text' }).getByRole('checkbox', { name: 'Two' }))
      await converter().getByText('==marked==').waitFor()
      await large(converter().locator('.files-tick, .btn'), 'a tick')
      must(await converter().evaluate((element) => element.scrollWidth <= element.clientWidth), 'it is too wide')
      await shoot('convert')
      must((await convert().innerText()) === 'Convert 1 note', `it says ${await convert().innerText()}`)
      await press(convert())
      await holds('Old notes/One.md', (text) => text === NEW, 'it was not converted as shown')
      must((await onDisk('Old notes/Two.md')) === 'And ::this::.\n', 'the one that was not ticked changed')
      await converter().getByText('1 note was converted.').waitFor()
      // A second look finds only what was left.
      await converter().getByRole('button', { name: 'Show 1 note: Marked text' }).waitFor()
      must((await converter().getByRole('checkbox').count()) === 1, 'it finds more')
      await shoot('converted')
    })

    await walkStep('it is taken back as one, to the letter', async () => {
      await press(converter().getByRole('button', { name: 'Undo' }))
      await holds('Old notes/One.md', (text) => text === OLD, 'it is not as it was')
      await converter().getByText('1 note is as it was.').waitFor()
      await press(converter().getByRole('button', { name: 'Close' }).last())
      await converter().waitFor({ state: 'detached' })
    })

    /* ---- what may not be done ----------------------------------------------------------- */

    await walkStep('a note cannot ask for the file manager', async () => {
      await showFiles()
      await press(row('Trap.md'))
      await press(page.locator('[aria-label="Preview view"]').first())
      const shown = page.locator('.markdown-preview').first()
      await shown.getByText('one').waitFor()
      must(!/spacelink-reveal:/.test(await shown.evaluate((element) => [...element.querySelectorAll('[href]')].map((link) => link.getAttribute('href')).join(' '))), 'the link is in the page')
    })

    await walkStep('where one may only read, the items say why, and so does the folder', async () => {
      page = await device(rina, 'light')
      await unfold('Locked')
      await menuOf('Locked/Start.md')
      for (const label of ['Make a copy', 'Move to…']) {
        must(await item(label).evaluate((element) => element.getAttribute('aria-disabled') === 'true' || element.disabled), `${label} is offered`)
        must(/not/.test((await item(label).getAttribute('title')) ?? ''), `${label} does not say why`)
      }
      await page.keyboard.press('Escape')
      await menuOf('Home.md')
      await choose('Move to…')
      await dialog().getByRole('combobox').fill('locked')
      const locked = dialog().getByRole('option').first()
      must((await locked.getAttribute('aria-disabled')) === 'true', 'the folder is offered')
      must(/not/.test(await locked.innerText()), `it does not say why: ${await locked.innerText()}`)
      await shoot('barred')
      // All the same: Playwright itself waits for one that can be pressed.
      await (touch ? locked.tap({ force: true }) : locked.click({ force: true }))
      await page.waitForTimeout(500)
      must((await files()).includes('Home.md'), 'it was moved all the same')
      await page.keyboard.press('Escape')
      await dialog().waitFor({ state: 'detached' })
    })
  } catch (error) {
    problems.push(`[${name}] ${error.stack ?? error}`)
  } finally {
    for (const context of contexts) await context.close()
    if (server && server.exitCode === null) {
      // It writes the last of the history as it goes.
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 860, touch: false })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'files') > 0 ? 1 : 0
