/**
 * The cards, the board and the calendar of a base.
 *
 * A card is moved with the mouse, a finger, the keys and the menu, and all of
 * them must leave the same note behind. What the notes hold is read from the
 * disk and not from the page. Dragging, scrolling at an edge, a long press and
 * where a key goes are things only a real browser knows.
 *
 * Twice: on a desktop, and on a screen as wide as a phone with a real touch.
 * Set `SPACELINK_E2E_DIST` for a build in another folder, and
 * `SPACELINK_E2E_SHOTS` to keep pictures of what was seen.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { readReady, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, open, report, step } from './lib.mjs'

const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')
const problems = []

/* ---------------------------------------------------------------- the files */

const MONTHS = 'January February March April May June July August September October November December'.split(' ')
const now = new Date()
const two = (part) => String(part).padStart(2, '0')
/** A date in this month, as in a note and as a day is called. */
const iso = (date) => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(date)}`
const called = (date) => new RegExp(`^\\w+day ${date} ${MONTHS[now.getMonth()]} ${now.getFullYear()},`)

const PLAN = '---\nstatus: todo # by hand\nwho: "[[Ann]]"\nodd:   [1,   2]\n---\n# Plan\n\nText.\n'
const TRIP = `---\ndate: ${iso(10)}T09:45\nuntil: ${iso(12)}T18:00 # home\n---\n# Trip\n`
const CLAIM = 'claimed_by: An app\nclaimed_until: 2099-12-30T18:05:00Z\nclaim: c0000001'
const TASK = `---\ntype: task\nstatus: doing\n${CLAIM}\n---\n# Write\n`
/** The ways to move something: each has a note of its own, and all must end the same. */
const WAYS = ['Hand', 'Keys', 'Menu']
const BOARD = `# Not ours to touch.
filters:
  and:
    - file.inFolder("Work")
views:
  - type: kanban
    name: Board
    colour: green # nor this
    groupBy:
      property: note.status
      direction: ASC
    groupOrder:
      - todo
      - doing
      - done
      - later
      - "on hold"
      - null
    order:
      - file.name
      - note.who
`
const CALENDAR = `filters: file.inFolder("Days")
views:
  - type: spacelink-calendar
    name: Calendar
    dateProperty: note.date
    endProperty: note.until
    order:
      - file.name
`
const CARDS = `filters: file.inFolder("Things")
views:
  - type: cards
    name: Cards
    image: note.cover
    order:
      - file.name
      - note.kind
      - note.cost
`
/** Two pixels, orange and blue. */
const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGN4UKWhkXACAApJAtMS8NgsAAAAAElFTkSuQmCC',
  'base64',
)

async function fill(folder) {
  const files = {
    'Home.md': '# Home\n',
    'Board.base': BOARD,
    'Calendar.base': CALENDAR,
    'Cards.base': CARDS,
    'Work/Write.md': TASK,
    'Work/Rest.md': '---\nstatus: done\n---\n# Rest\n',
    'Days/Loose.md': '# Loose\n',
    'Pictures/two.png': PICTURE,
  }
  for (const way of WAYS) {
    files[`Work/${way}.md`] = PLAN
    files[`Days/Trip ${way}.md`] = TRIP
  }
  const covers = ['"[[two.png]]"', '"#7a3bd0"', '', '"[[Pictures/two.png]]"', '"[[gone.png]]"']
  covers.forEach((cover, nth) => {
    files[`Things/Thing ${nth + 1}.md`] = `---\ncover: ${cover}\nkind: A longer text that has to be broken into lines\ncost: ${nth}\n---\n`
  })
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), content)
  }
}

/* ------------------------------------------------------------------ the walk */

async function walk(browser, { name, width, height, touch, theme }) {
  console.log(`== 18. bases: cards, board, calendar — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-bases-e2e-'))
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  let server
  let context
  try {
    await fill(folder)
    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
    })
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(`[${name}] HTTP ${response.status()} ${response.url()}`)
    })
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })

    const shot = async (what) => {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${what}.png`) })
    }
    const holds = async (note, wanted) => {
      const deadline = Date.now() + 15_000
      let text
      while ((text = await onDisk(note).catch(() => null)) !== wanted) {
        must(Date.now() < deadline, `${note} holds ${JSON.stringify(text)}`)
        await page.waitForTimeout(100)
      }
    }

    /* ---- a hand: the mouse, or a finger that is put down and rests ---- */

    const finger = touch ? await context.newCDPSession(page) : null
    const touches = (type, x, y) =>
      finger.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const middle = async (target, whole = false) => {
      const box = await target.boundingBox()
      must(box, `it is not on the page: ${target}`)
      if (whole) return [box.x + box.width / 2, box.y + box.height / 2]
      return [box.x + Math.min(box.width / 2, 60), box.y + Math.min(box.height / 2, 14)]
    }
    /** Takes `from` and holds it over what `onto` finds then once it has scrolled there, at `edge`. */
    const drag = async (from, onto, edge) => {
      await from.scrollIntoViewIfNeeded()
      const [x, y] = await middle(from)
      if (touch) {
        await touches('touchStart', x, y)
        await page.waitForTimeout(400)
        await touches('touchMove', x + 4, y + 4)
      } else {
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 8, y + 8, { steps: 3 })
      }
      await page.locator('.base-ghost').waitFor({ timeout: 2_000 })
      const go = (tx, ty) => (touch ? touches('touchMove', tx, ty) : page.mouse.move(tx, ty, { steps: 5 }))
      if (edge) {
        await go(...edge)
        // Until enough of it is there. All of a column is there for a few frames only, too short on a busy machine.
        const deadline = Date.now() + 8_000
        const seen = await page.locator('.base-body').first().boundingBox()
        const part = async () => {
          const box = await onto.boundingBox()
          if (!box || box.y < seen.y || box.y > height) return null
          const [left, right] = [Math.max(box.x, seen.x), Math.min(box.x + box.width, seen.x + seen.width)]
          return right - left >= Math.min(box.width, 150) ? [(left + right) / 2, box.y + Math.min(box.height / 2, 14)] : null
        }
        while (!(await part())) {
          must(Date.now() < deadline, 'it did not scroll there')
          await page.waitForTimeout(20)
        }
        // Away from the edge, or it goes on while the place is looked up.
        await go(...(await middle(page.locator('.base-body').first(), true)))
        await page.waitForTimeout(60)
        const place = await part()
        must(place, 'it scrolled past')
        await go(...place)
      } else await go(...(await middle(onto)))
      await page.waitForTimeout(60)
      if (touch) await touches('touchEnd')
      else await page.mouse.up()
      await page.locator('.base-ghost').waitFor({ state: 'detached', timeout: 2_000 })
    }
    const press = (target) => (touch ? target.tap() : target.click())

    /** Nothing is wider than the screen, and all of it can be hit with a finger. */
    const fits = async (root) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      if (!touch) return
      const low = await page.locator(root).evaluate((element) => {
        const all = [...element.querySelectorAll('button, select, input, [role="gridcell"]')]
        return all
          .map((one) => ({ box: one.getBoundingClientRect(), name: one.getAttribute('aria-label') ?? one.textContent.slice(0, 30) }))
          .filter(({ box }) => box.width > 0 && (box.height < 39.5 || box.width < 39.5))
          .map(({ box, name }) => `${name} ${Math.round(box.width)}x${Math.round(box.height)}`)
      })
      must(low.length === 0, `too small to touch: ${JSON.stringify(low)}`)
    }

    await step(at('a device connects'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      // Something to go back to, as a pane has after a minute of use.
      await open(page, 'Home')
      await open(page, 'Rest')
    })

    /* ---- the board ------------------------------------------------------ */

    const board = page.locator('.base-board')
    const column = (label) => board.getByRole('region', { name: new RegExp(`^${label} \\d`) })
    const card = (title) => board.getByRole('listitem').filter({ has: page.getByRole('button', { name: title, exact: true }) })
    const title = (text) => board.getByRole('button', { name: text, exact: true })
    const DONE = PLAN.replace('todo', 'done')

    await step(at('a board has the columns of the file'), async () => {
      await open(page, 'Board.base')
      await column('todo').waitFor()
      const names = await board.getByRole('region').locator('h2').allTextContents()
      must(names.join() === 'todo 3,doing 1,done 1,later 0,on hold 0,None 0', `there are ${names}`)
      await shot('board')
      await fits('.base-board')
    })

    await step(at(`${touch ? 'a finger' : 'the mouse'}, the keys and the menu leave the same note`), async () => {
      if (touch) {
        // The column is off the screen: its name above the columns takes the card.
        await drag(card('Hand'), board.getByRole('group', { name: 'Go to a column' }).getByRole('button', { name: /^done/ }))
      } else await drag(card('Hand'), column('done'))
      await column('done').getByRole('button', { name: 'Hand', exact: true }).waitFor()
      await holds('Work/Hand.md', DONE)

      await title('Keys').focus()
      await page.keyboard.press('Alt+ArrowRight')
      await column('doing').getByRole('button', { name: 'Keys', exact: true }).waitFor()
      await page.keyboard.press('Alt+ArrowRight')
      await column('done').getByRole('button', { name: 'Keys', exact: true }).waitFor()
      await board.getByRole('status').getByText('"Keys" moved to done.').waitFor()
      must((await page.evaluate(() => document.activeElement?.textContent)) === 'Keys', 'the focus did not go along')
      await holds('Work/Keys.md', DONE)

      await press(board.getByRole('button', { name: 'More actions for "Menu"' }))
      await press(page.getByRole('menuitem', { name: 'Move to done' }))
      await holds('Work/Menu.md', DONE)
    })

    await step(at('a card goes to a column that has to be scrolled to'), async () => {
      const box = await board.locator('.base-columns').boundingBox()
      await drag(card('Hand'), column('on hold'), [box.x + box.width - 8, box.y + 120])
      await holds('Work/Hand.md', PLAN.replace('todo', 'on hold'))
    })

    if (!touch) {
      await step(at('Ctrl+Z after the mouse takes the last move back, and the card goes at once'), async () => {
        await page.keyboard.press('Control+z')
        await column('done').getByRole('button', { name: 'Hand', exact: true }).waitFor({ timeout: 2_000 })
        await holds('Work/Hand.md', DONE)
      })
    }

    await step(at('a card on None has no such property any more'), async () => {
      await press(board.getByRole('button', { name: 'More actions for "Menu"' }))
      await press(page.getByRole('menuitem', { name: 'Move to None' }))
      await holds('Work/Menu.md', PLAN.replace(/status.*\n/, ''))
    })

    await step(at('a task that is taken off an AI app is free, and its keys are not touched'), async () => {
      await title('Write').focus()
      await page.keyboard.press('Alt+ArrowLeft')
      await holds('Work/Write.md', TASK.replace('doing', 'todo'))
      if (!touch) return
      await page.locator('.base-columns').evaluate((element) => element.scrollTo({ left: 0 }))
    })

    await step(at('a click opens a card, and a drag that is given up changes nothing'), async () => {
      if (!touch) {
        const [x, y] = await middle(card('Rest'))
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(...(await middle(column('todo'))), { steps: 5 })
        await shot('drag')
        await page.keyboard.press('Escape')
        await page.mouse.up()
        await column('done').getByRole('button', { name: 'Rest', exact: true }).waitFor()
        must((await onDisk('Work/Rest.md')).includes('status: done'), 'it was moved all the same')
      }
      await press(title('Write'))
      await board.waitFor({ state: 'detached' })
      await open(page, 'Board.base')
      await board.waitFor()
    })

    await step(at('a column is added and moved in the file, and nothing else there'), async () => {
      await press(board.getByRole('button', { name: 'Add column' }))
      await page.getByLabel('Name of the column').fill('Never')
      await page.keyboard.press('Enter')
      await column('Never').waitFor()
      await press(board.getByRole('button', { name: 'Actions for the column Never' }))
      await press(page.getByRole('menuitem', { name: 'Move left' }))
      await holds('Board.base', BOARD.replace('      - "on hold"\n', '      - Never\n      - "on hold"\n'))
    })

    /* ---- the calendar ---------------------------------------------------- */

    const calendar = page.locator('.base-calendar')
    const day = (date) => calendar.getByRole('gridcell', { name: called(date) })
    const entry = (date, trip) => day(date).locator(`[data-entry="Days/Trip ${trip}.md"]`)
    const listed = (trip) => calendar.locator('.base-day-list').getByRole('listitem').filter({ hasText: trip })
    const LATER = TRIP.replace(iso(10), iso(17)).replace(iso(12), iso(19))

    await step(at('the calendar has the files on their days'), async () => {
      await open(page, 'Calendar.base')
      await day(10).waitFor()
      must((await day(11).getAttribute('aria-label')).endsWith(', 3 files'), 'the days between are empty')
      if (touch) await day(10).tap()
      await shot('calendar')
      await fits('.base-calendar')
    })

    await step(at(`${touch ? 'a finger' : 'the mouse'}, ${touch ? '' : 'the keys '}and the menu leave the same dates`), async () => {
      await drag(touch ? listed('Trip Hand') : entry(10, 'Hand'), day(17))
      await holds('Days/Trip Hand.md', LATER)
      if (touch) await day(10).tap()
      else {
        await entry(10, 'Keys').focus()
        await page.keyboard.press('Alt+ArrowRight')
        await entry(11, 'Keys').waitFor()
        await page.keyboard.press('Alt+ArrowDown')
        await entry(18, 'Keys').waitFor()
        await page.keyboard.press('Alt+ArrowLeft')
        await holds('Days/Trip Keys.md', LATER)
        must(await entry(17, 'Keys').evaluate((element) => element === document.activeElement), 'the focus did not go along')
      }
      if (touch) await press(listed('Trip Menu').getByRole('button', { name: /^More actions/ }))
      else await entry(10, 'Menu').click({ button: 'right' })
      await press(page.getByRole('menuitem', { name: 'Set the date…' }))
      await page.getByLabel('Date', { exact: true }).fill(iso(17))
      await press(page.getByRole('button', { name: 'Set the date' }))
      await holds('Days/Trip Menu.md', LATER)
    })

    await step(at('a file without a date gets one from the list'), async () => {
      await press(calendar.getByRole('button', { name: '1 file has no date' }))
      await listed('Loose').waitFor()
      await shot('undated')
      if (touch) {
        // The list is under the days, so they are scrolled to at the edge.
        const box = await calendar.boundingBox()
        await drag(listed('Loose'), day(17), [box.x + 100, box.y + 6])
      } else await drag(listed('Loose'), day(5))
      await holds('Days/Loose.md', `---\ndate: ${iso(touch ? 17 : 5)}\n---\n\n# Loose\n`)
    })

    await step(at('a note is made on a day'), async () => {
      if (touch) {
        await day(20).tap()
        await press(calendar.getByRole('button', { name: 'New note' }))
      } else {
        await day(20).focus()
        await page.keyboard.press('Enter')
      }
      await holds('Days/Untitled.md', `---\ndate: ${iso(20)}\n---\n`)
    })

    /* ---- the cards -------------------------------------------------------- */

    await step(at('cards have their pictures, and the arrows go over them'), async () => {
      await open(page, 'Cards.base')
      const cards = page.locator('.base-cards')
      await cards.locator('img').first().waitFor()
      must((await cards.locator('.base-picture').count()) === 3, 'three have a picture or a colour')
      await cards.getByRole('button', { name: 'Thing 1', exact: true }).focus()
      await page.keyboard.press('ArrowRight')
      must((await page.evaluate(() => document.activeElement?.textContent)) === 'Thing 2', 'the arrow did not go to the next')
      await press(cards.getByRole('button', { name: 'Card settings' }))
      await shot('cards')
      await fits('.base-cards')
      await cards.getByLabel('Fit').selectOption('contain')
      await holds('Cards.base', `${CARDS}    imageFit: contain\n`)
    })

    await step(at('nobody was made to keep two versions'), async () => {
      const copies = (await readdir(folder, { recursive: true })).filter((file) => file.includes('(conflict '))
      must(copies.length === 0, `there are conflict copies: ${copies.join(', ')}`)
    })
  } finally {
    await context?.close()
    if (server && server.exitCode === null) {
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false, theme: 'light' })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true, theme: 'dark' })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'base layouts') > 0 ? 1 : 0
