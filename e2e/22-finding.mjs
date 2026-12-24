/**
 * Bookmarks, the properties of all notes, and the links out of a note.
 *
 * The bookmarks are a note, and a property is renamed in hundreds of them, so
 * what matters is what the files hold afterwards: they are read from the disk
 * with `fs`, and some of them are changed there while the app is at it, as
 * another device or program would.
 *
 * The whole of it runs three times: with the mouse, with the keyboard alone,
 * and by touch on a screen as wide as a phone.
 */
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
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
  'Home.md': '# Home\n\nStart with [[Launch]] and [[Nowhere]].\n\nThe garden plan says when. Garden plan, again.\n',
  'Plans/Launch.md': '# Launch\n\nWhat we do first.\n\n- one\n- two\n\n## Risks\n\nIt could rain.\n',
  'Garden plan.md': '# Garden plan\n\nDig.\n',
  'Old.md': '# Old\n\nTo be thrown away.\n',
  'Task.md': '---\ntype: task\nstate: open\nstatus: todo\n---\n# Task\n',
}
const BASE = '# by hand\nviews:\n  - type: table\n    name: All\n    order: [file.name, state]\n'
const MANY = 200
const many = (n) => `---\n# mine\nstate: ${n % 2 ? 'open' : 'done'}\nn: ${n}\n---\nNote ${n}.\n`

const problems = []

async function walk(browser, { name, width, height, by, theme }) {
  console.log(`== 22. finding — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const touch = by === 'touch'
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-finding-e2e-'))
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  let server
  let context
  try {
    await mkdir(join(folder, 'Plans'))
    await mkdir(join(folder, 'Many'))
    for (const [note, text] of Object.entries(NOTES)) await writeFile(join(folder, note), text)
    for (let n = 0; n < MANY; n += 1) await writeFile(join(folder, 'Many', `${n}.md`), many(n))
    await writeFile(join(folder, 'Work.base'), BASE)
    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { port } = (await readReady(server)).ready
    const origin = `http://127.0.0.1:${port}`

    context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' })
    const page = await context.newPage()
    page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
    })
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })

    const shot = async (what) => {
      if (!SHOTS) return
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(SHOTS, `${name}-${what}.png`) })
    }
    const until = async (check, what, ms = 20_000) => {
      const deadline = Date.now() + ms
      for (;;) {
        const found = await check()
        if (found === true) return
        must(Date.now() < deadline, `${what}: ${JSON.stringify(found)}`)
        await page.waitForTimeout(100)
      }
    }
    const holds = (note, check, what) =>
      until(async () => {
        const text = await onDisk(note).catch(() => null)
        return (text !== null && check(text)) || text
      }, what)

    /** With what this walk is done by. The keyboard gets there with Tab, or it does not count. */
    const press = async (what) => {
      await what.waitFor()
      if (by === 'touch') return what.tap()
      if (by === 'mouse') return what.click()
      for (const key of ['Tab', 'Shift+Tab']) {
        for (let i = 0; i < 90; i += 1) {
          if (await what.evaluate((element) => element === document.activeElement)) return page.keyboard.press('Enter')
          // In a note Tab indents; after Escape it goes on.
          if (await page.evaluate(() => document.activeElement?.closest('.cm-editor') !== null)) await page.keyboard.press('Escape')
          await page.keyboard.press(key)
        }
      }
      throw new Error(`Tab does not reach ${what}`)
    }
    const choose = async (label) => {
      const item = page.getByRole('menuitem', { name: label, exact: true })
      if (by !== 'keys') return press(item)
      await item.waitFor()
      for (let i = 0; i < 20; i += 1) {
        await page.keyboard.press('ArrowDown')
        const on = await page.evaluate(() => {
          const id = document.activeElement?.getAttribute('aria-activedescendant')
          return id ? document.getElementById(id)?.textContent : null
        })
        if (on === label) return page.keyboard.press('Enter')
      }
      throw new Error(`The arrows do not reach "${label}"`)
    }
    const pick = async (keys, words) => {
      await page.keyboard.press(keys)
      const field = page.locator('.palette-input')
      await field.waitFor()
      await field.pressSequentially(words)
      const row = page.locator('.palette-item', { hasText: words }).first()
      await row.waitFor()
      if (by === 'keys') await page.keyboard.press('Enter')
      else await press(row)
    }
    const run = (command) => pick('Control+Shift+p', command)
    const open = async (note) => {
      await pick('Control+p', note)
      await page.locator('.cm-content, .markdown-preview').first().waitFor()
      await page.waitForTimeout(300)
    }
    /** The cursor at the end of the line that has these words. */
    const cursorAt = async (words) => {
      if (!(await page.locator('.cm-content').count())) await page.locator('[aria-label="Editing view"]').first().click()
      await page.locator('.cm-line', { hasText: words }).first().click()
      await page.keyboard.press('End')
    }
    /** On a phone a panel lies over the note, and goes when something is opened. */
    const panel = async (label) => {
      const ribbon = page.getByRole('button', { name: label, exact: true })
      if ((await page.locator('.sidebar .sidebar-title').first().textContent().catch(() => '')) === label && (await page.locator('.sidebar:visible').count())) return
      await press(ribbon)
      await page.locator('.sidebar-title', { hasText: label }).waitFor()
    }
    const bookmarks = page.getByRole('region', { name: 'Bookmarks' })
    const row = (label) => bookmarks.locator('.finding-row', { hasText: label }).first()
    const menuOf = (label, of = bookmarks) => press(of.getByRole('button', { name: `More for ${label}`, exact: true }))
    const fits = async (what) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `${what}: the page is ${wide}px wider than the screen`)
      if (!touch) return
      const small = await page
        .locator('.finding-row button:visible, .finding-row a:visible, .finding-links button.nav-item:visible, .finding-line button.btn:visible, .finding-actions button:visible, .finding-order select:visible')
        .evaluateAll((all) =>
          all
            .map((one) => ({ box: one.getBoundingClientRect(), name: one.getAttribute('aria-label') ?? one.textContent }))
            .filter(({ box }) => box.height < 39.5 || box.width < 39.5 || box.right > window.innerWidth + 0.5)
            .map(({ box, name: label }) => `${label} ${box.width}x${box.height}`),
        )
      must(small.length === 0, `${what}: too small to touch, or beyond the edge: ${JSON.stringify(small)}`)
    }

    await step(at('a device connects'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await page.keyboard.press('Escape')
    })

    await step(at('the first bookmark makes the note, and "Add" adds what is open'), async () => {
      await open('Launch')
      await run('Bookmark this note')
      await holds('Bookmarks.md', (text) => text === '# Bookmarks\n\n- [[Plans/Launch]]\n', 'the first one')
      await open('Old')
      await panel('Starred and bookmarks')
      await press(bookmarks.getByRole('button', { name: 'Add a bookmark of what is open' }))
      await holds('Bookmarks.md', (text) => text.endsWith('- [[Plans/Launch]]\n- [[Old]]\n'), 'the second one')
      await fits('the bookmarks')
    })

    await step(at('a heading and a block, which gets a name in its note'), async () => {
      await open('Launch')
      await cursorAt('It could rain')
      await run('Bookmark this heading')
      await holds('Bookmarks.md', (text) => text.endsWith('- [[Plans/Launch#Risks]]\n'), 'the heading')
      await cursorAt('What we do first')
      await run('Bookmark this block')
      await holds('Plans/Launch.md', (text) => /^What we do first\. \^[a-z\d]{6}$/m.test(text), 'the name of the block')
      const id = /\^([a-z\d]{6})$/m.exec(await onDisk('Plans/Launch.md'))[1]
      await holds('Bookmarks.md', (text) => text.endsWith(`- [[Plans/Launch#^${id}|What we do first.]]\n`), 'the block')
      must((await onDisk('Plans/Launch.md')).replace(` ^${id}`, '') === NOTES['Plans/Launch.md'], 'more than the name was changed')
    })

    await step(at('a search, from beside its field'), async () => {
      await panel('Search')
      await page.locator('.sidebar .search-input').first().fill('[state:open] "x (y)"')
      await press(page.getByRole('button', { name: 'Bookmark this search' }))
      await holds('Bookmarks.md', (text) => text.includes('](spacelink:search?q=%5Bstate%3Aopen%5D%20%22x%20%28y%29%22)\n'), 'the search')
      await page.locator('.sidebar .search-input').first().fill('')
      await panel('Starred and bookmarks')
      await press(bookmarks.getByRole('button', { name: '[state:open] "x (y)"', exact: true }))
      await until(async () => (await page.locator('.sidebar .search-input').first().inputValue()) === '[state:open] "x (y)"', 'the search it opens')
    })

    await step(at('what another device adds at the same time stays'), async () => {
      await appendFile(join(folder, 'Bookmarks.md'), '- Reading\n  - [[Garden plan]]\n\nMy own words.\n')
      await open('Home')
      await run('Bookmark this note')
      await holds('Bookmarks.md', (text) => text.includes('- [[Home]]') && text.includes('  - [[Garden plan]]\n') && text.includes('My own words.'), 'both')
      must(!(await readdir(folder)).some((file) => /conflict/i.test(file)), 'a copy was made')
    })

    await step(at('a group, from the menu'), async () => {
      await panel('Starred and bookmarks')
      await menuOf('Launch > Risks')
      await choose('Move to group…')
      await choose('Reading')
      await holds('Bookmarks.md', (text) => text.includes('- Reading\n  - [[Garden plan]]\n  - [[Plans/Launch#Risks]]\n'), 'in the group')
      if (by === 'keys') {
        // Still at it, in its new place.
        await until(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'More for Launch > Risks'), 'the focus')
        await page.keyboard.press('Alt+ArrowUp')
        await holds('Bookmarks.md', (text) => text.includes('  - [[Plans/Launch#Risks]]\n  - [[Garden plan]]\n'), 'one up')
      }
      await shot('bookmarks')
    })

    if (by !== 'keys') {
      await step(at('dragged into a group, and before another'), async () => {
        const finger = touch ? await context.newCDPSession(page) : null
        const drag = async (label, onto, part) => {
          const from = await row(label).locator('.finding-grip').boundingBox()
          const to = await row(onto).boundingBox()
          const [x, y, y2] = [from.x + from.width / 2, from.y + from.height / 2, to.y + to.height * part]
          const send = (type, toY) =>
            finger
              ? finger.send('Input.dispatchTouchEvent', { type: { down: 'touchStart', move: 'touchMove', up: 'touchEnd' }[type], touchPoints: type === 'up' ? [] : [{ x, y: toY }] })
              : type === 'down' ? page.mouse.down() : type === 'up' ? page.mouse.up() : page.mouse.move(x, toY)
          if (!finger) {
            await row(label).hover()
            await page.mouse.move(x, y)
          }
          await send('down', y)
          for (let i = 1; i <= 6; i += 1) await send('move', y + ((y2 - y) * i) / 6)
          await shot('drag')
          if (finger) {
            // It rests before it is lifted, or the browser takes the next tap for one that stops a fling.
            await page.waitForTimeout(150)
            await send('move', y2)
          }
          await send('up', y2)
        }
        await drag('Old', 'Reading', 0.5)
        await holds('Bookmarks.md', (text) => /- Reading\n( {2}- .*\n)+/.exec(text)?.[0].endsWith('  - [[Old]]\n'), 'into the group')
        await drag('Home', 'What we do first', 0.2)
        await holds('Bookmarks.md', (text) => /- \[\[Home\]\]\n- \[\[Plans\/Launch#\^/.test(text), 'before the block')
        must((await onDisk('Bookmarks.md')).includes('My own words.'), 'the words are gone')
      })
    }

    await step(at('what is gone says so, makes nothing, and can be removed'), async () => {
      await rm(join(folder, 'Old.md'))
      await row('Old').locator('.finding-missing').waitFor()
      must((await row('Old').textContent()).includes('Not in this vault'), await row('Old').textContent())
      await fits('a bookmark that leads nowhere')
      await shot('gone')
      await press(bookmarks.getByRole('button', { name: 'Remove the bookmark Old' }))
      await holds('Bookmarks.md', (text) => !text.includes('Old'), 'removed')
      must(!(await readdir(folder)).includes('Old.md'), 'the note was made again')
      await press(row('What we do first').getByRole('button', { name: 'What we do first.', exact: true }))
      await until(async () => (await page.locator('.pane.is-active').textContent()).includes('What we do first'), 'the note of the block')
    })

    await step(at('a property gets another name in hundreds of notes, while files change'), async () => {
      await panel('Tags')
      const list = page.getByRole('list', { name: 'Properties', exact: true })
      await list.getByRole('button', { name: /^state, text/ }).waitFor()
      await fits('the properties')
      await shot('properties')
      await menuOf('state', list)
      await choose('Rename everywhere…')
      const dialog = page.locator('.modal')
      await dialog.getByRole('textbox').fill('phase')
      if (by === 'keys') await page.keyboard.press('Enter')
      else await press(dialog.getByRole('button', { name: 'Rename' }))
      await dialog.getByText(`Rename "state" to "phase" in ${MANY + 1} notes?`).waitFor()
      const said = await dialog.textContent()
      must(said.includes('1 base uses the name and is changed as well.'), said)
      await shot('rename')
      // Written by somebody else at the moment it starts. This device may or may not have heard of it.
      const theirs = many(150).replace('Note 150.', 'Another device was here.')
      const mine = async () => writeFile(join(folder, 'Many', '150.md'), theirs)
      await Promise.all([press(dialog.getByRole('button', { name: 'Rename' })), mine()])
      await page.getByText(`Renamed in ${MANY + 1} notes. 1 base was changed as well.`).waitFor({ timeout: 60_000 })
      await shot('renamed')
      for (let n = 0; n < MANY; n += 1) {
        const text = await onDisk(`Many/${n}.md`)
        const wanted = (n === 150 ? theirs : many(n)).replace('\nstate: ', '\nphase: ')
        must(text === wanted, `Many/${n}.md holds ${JSON.stringify(text)}`)
      }
      must((await onDisk('Work.base')) === BASE.replace('state', 'phase'), await onDisk('Work.base'))
    })

    await step(at('and its old one back, also where a note has changed since'), async () => {
      await writeFile(join(folder, 'Many', '7.md'), many(7).replace('state', 'phase').replace('Note 7.', 'New text.'))
      await page.waitForTimeout(500)
      await press(page.getByRole('button', { name: 'Undo', exact: true }))
      await page.getByText(`The old name is back in ${MANY + 1} notes.`).waitFor({ timeout: 60_000 })
      for (let n = 0; n < MANY; n += 1) {
        const wanted = n === 150 ? many(n).replace('Note 150.', 'Another device was here.') : n === 7 ? many(n).replace('Note 7.', 'New text.') : many(n)
        must((await onDisk(`Many/${n}.md`)) === wanted, `Many/${n}.md holds ${JSON.stringify(await onDisk(`Many/${n}.md`))}`)
      }
      must((await onDisk('Work.base')) === BASE, await onDisk('Work.base'))
      must((await onDisk('Task.md')) === NOTES['Task.md'], await onDisk('Task.md'))
      must((await readdir(join(folder, 'Many'))).length === MANY, 'there are more notes than before')
      await press(page.getByRole('button', { name: 'Dismiss', exact: true }))
    })

    await step(at('links out of a note, and names that could be one'), async () => {
      await open('Home')
      const links = page.locator('.backlinks-panel')
      if (!(await links.isVisible())) await page.keyboard.press('Control+Alt+b')
      if (!(await links.isVisible())) {
        await run('right sidebar')
        const tab = page.getByRole('tab', { name: 'Backlinks' })
        await tab.waitFor()
        if ((await tab.getAttribute('aria-selected')) !== 'true') await press(tab)
      }
      await links.getByText('Links in this note').waitFor()
      await links.getByRole('button', { name: 'Create Nowhere' }).waitFor()
      await links.getByText('Names of other notes without a link').scrollIntoViewIfNeeded()
      await fits('the links')
      await shot('links')
      await press(links.getByRole('button', { name: 'Link all 2 places that name Garden plan' }))
      await holds('Home.md', (text) => text.includes('The [[Garden plan|garden plan]] says when. [[Garden plan]], again.'), 'the links')
      await press(links.getByRole('button', { name: 'Create Nowhere' }))
      await until(async () => (await readdir(folder)).includes('Nowhere.md'), 'the note')
    })

    await step(at('a random note is another one'), async () => {
      await open('Home')
      const before = await page.locator('.pane.is-active .tab.is-active, .pane.is-active [role="tab"][aria-selected="true"]').first().textContent()
      await run('Open a random note')
      await until(async () => {
        const now = await page.locator('.pane.is-active .tab.is-active, .pane.is-active [role="tab"][aria-selected="true"]').first().textContent()
        return now !== before || now
      }, 'the tab')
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
/** One of the three, for whoever is at work on it. */
const only = process.env.SPACELINK_E2E_ONLY
try {
  for (const one of [
    { name: 'mouse', width: 1280, height: 860, by: 'mouse', theme: 'light' },
    { name: 'keyboard', width: 1280, height: 860, by: 'keys', theme: 'dark' },
    { name: 'phone', width: 390, height: 844, by: 'touch', theme: 'dark' },
  ]) {
    if (!only || only === one.name) await walk(browser, one)
  }
} finally {
  await browser.close()
}
process.exit(report(problems, 'finding') ? 1 : 0)
