/**
 * A base in a real browser, on a folder that is a real folder.
 *
 * The file is one as Obsidian writes it, and the notes have the properties that
 * programs like to damage: comments, names with spaces, nested values, a link,
 * a text of several lines. What must hold is that a change on the screen is one
 * changed line in one file, so what came of it is read from the disk with `fs`
 * and compared line by line. The rest is what no test without a browser can
 * tell: that the table scrolls, that the keys reach it, and that all of it fits
 * a phone.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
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

const BASE = `# Made elsewhere, by hand
filters:
  and:
    - file.hasTag("book")
formulas:
  ppu: "(price / pages).toFixed(2)"
properties:
  note.status:
    displayName: Status
  formula.ppu:
    displayName: Price per page
views:
  - type: kanban
    name: Reading
    groupBy:
      property: note.status
      direction: ASC
    groupOrder:
      - Planned
      - Reading
      - Done
      - null
    order: [file.name, note.author, formula.ppu]
  - type: cards
    name: Shelf   # with the covers
    image: note.cover
    imageFit: contain
    imageAspectRatio: 1.35
    cardSize: 200
    order: [file.name, note.author]
  - type: table
    name: All
    limit: 100
    order: [file.name, note.status, note.author, note.price, note.read, formula.ppu]
    sort:
      - property: file.name
        direction: ASC
    summaries:
      note.price: Sum
    columnSize:
      file.name: 260
    somethingNew: {kept: [1, 2]}
  - type: list
    name: Lines
    order: [file.name, note.author]
  - type: spacelink-calendar
    name: Deadlines
    dateProperty: note.due
    order: [file.name]
`

const DUNE = `---
# keep this comment
tags: [book, sf]
status: Reading
author: Frank Herbert
price: 12.5
pages: 412
read: false
due: 2026-01-02
Due date: 2026-01-09
geo:
  lat: 52.1
  long: 4.3
ratings: [1, 2]
up: [[Home]]
summary: |
  Sand, and
  more sand.
---
# Dune

The text.
`
const book = (status, author, price, pages, read) =>
  `---\ntags: [book]\nstatus: ${status}\nauthor: ${author}\nprice: ${price}\npages: ${pages}\nread: ${read}\ndue: 2026-02-03\n---\n`

/** A base that puts a property of each note into the address of a picture, in every way a view shows a value. */
const SPY = (web) => `filters: file.hasTag("book")
formulas:
  spy: image("${web}/image?" + file.name + price)
  html: html("<img src='${web}/html?" + price + "'><b style='background:url(${web}/css?" + price + ")'>b</b><video poster='${web}/poster?" + price + "'></video>")
  plain: '"${web}/plain?" + price'
  away: link("${web}/link?" + price, "Away")
views:
  - { type: table, name: Table, order: [file.name, formula.spy, formula.html, formula.away], summaries: { formula.spy: Unique } }
  - { type: list, name: List, order: [file.name, formula.spy, formula.html], groupBy: { property: formula.plain, direction: ASC } }
  - { type: cards, name: Cards, image: formula.spy, order: [file.name, formula.html] }
  - { type: cards, name: Text, image: formula.plain, order: [file.name] }
  - { type: kanban, name: Board, image: formula.spy, groupBy: { property: note.status, direction: ASC }, order: [file.name, formula.html] }
`
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

const problems = []

/** The lines that are only in one of the two, by place. */
function changedLines(before, after) {
  const [a, b] = [before.split('\n'), after.split('\n')]
  must(a.length === b.length, `it has ${b.length} lines and had ${a.length}`)
  return a.flatMap((line, at) => (line === b[at] ? [] : [`${line} -> ${b[at]}`]))
}

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 17. bases — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-bases-e2e-'))
  const onDisk = (file) => readFile(join(folder, file), 'utf8')
  let server
  /** Stands for the web: what it was asked for, and every connection, also one that asked for nothing. */
  const web = createServer((request, response) => {
    asked.push(request.url)
    response.writeHead(200, { 'content-type': 'image/png' }).end(DOT)
  })
  const asked = []
  let connections = 0
  web.on('connection', () => (connections += 1))
  const contexts = []
  try {
    await mkdir(join(folder, 'Books'))
    await writeFile(join(folder, 'Home.md'), '# Home\n\nWhat I read:\n\n![[Library.base#Lines]]\n')
    await writeFile(join(folder, 'Library.base'), BASE)
    await writeFile(join(folder, 'Books', 'Dune.md'), DUNE)
    await writeFile(join(folder, 'Books', 'Emma.md'), book('Done', 'Jane Austen', 8, 474, true))
    await writeFile(join(folder, 'Books', 'Ulysses.md'), book('Planned', 'James Joyce', 14, 730, false))
    await new Promise((done) => web.listen(0, '127.0.0.1', done))
    const host = `127.0.0.1:${web.address().port}`
    await writeFile(join(folder, 'Spy.base'), SPY(`http://${host}`))
    await writeFile(join(folder, 'Post.md'), `# Post\n\n\`\`\`base\n${SPY(`http://${host}`)}\`\`\`\n`)
    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`

    /** A browser of its own, with the folder open in it. */
    const device = async (who) => {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', hasTouch: touch, isMobile: touch })
      contexts.push(context)
      const page = await context.newPage()
      page.on('pageerror', (error) => problems.push(`[${who}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(`[${who}] CONSOLE: ${message.text()}`)
      })
      page.on('response', (response) => {
        if (response.status() >= 400) problems.push(`[${who}] HTTP ${response.status()} ${response.url()}`)
      })
      await page.goto(origin, { waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      return page
    }
    const open = async (page, file) => {
      await page.keyboard.press('Control+o')
      const field = page.locator('.palette input, [role="combobox"]').first()
      await field.waitFor()
      await field.fill(file)
      await page.getByRole('option', { name: new RegExp(file) }).first().click()
    }
    const page = await device(name)

    /** `file` once it is another than `before`, and stays the same for a moment. */
    const changed = async (file, before) => {
      const deadline = Date.now() + 15_000
      let last = before
      for (;;) {
        const now = await onDisk(file)
        if (now !== before && now === last) return now
        last = now
        must(Date.now() < deadline, `${file} was not changed`)
        await page.waitForTimeout(400)
      }
    }
    const press = (what) => (touch ? what.tap() : what.click())
    const bar = page.getByRole('toolbar', { name: 'Base' })
    const panel = (title) => page.getByRole('dialog', { name: title })
    const grid = page.getByRole('grid')
    const show = async (view) => {
      await bar.waitFor()
      await press(bar.getByRole('button').first())
      await press(panel('Views').getByRole('button', { name: view, exact: true }).first())
      await panel('Views').waitFor({ state: 'detached' })
    }
    /** Nothing wider than the screen, and nothing too small for a finger. */
    const fits = async (what) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `${what}: the page is ${wide}px wider than the screen`)
      if (!touch) return
      const small = await page
        .locator('.base-bar button:visible, .base-panel button:visible, .base-panel select:visible, .base-panel input:not([type="checkbox"]):visible, .base-body button.btn:visible')
        .evaluateAll((all) =>
          all.filter((one) => one.getBoundingClientRect().height < 39.5).map((one) => `${one.getAttribute('aria-label') ?? one.textContent} ${one.getBoundingClientRect().height}`),
        )
      must(small.length === 0, `${what}: too low to touch: ${JSON.stringify(small)}`)
      const cut = await page.locator('.base-bar > *:visible, .base-panel').evaluateAll((all) =>
        all.filter((one) => one.getBoundingClientRect().right > window.innerWidth + 0.5).map((one) => one.textContent),
      )
      must(cut.length === 0, `${what}: beyond the edge: ${JSON.stringify(cut)}`)
    }

    await step(at('the base opens, and nothing in it is touched'), async () => {
      await open(page, 'Library')
      await bar.waitFor()
      await show('All')
      await grid.getByRole('rowheader', { name: 'Dune' }).waitFor()
      must((await grid.getByRole('rowheader').allTextContents()).join() === 'Dune,Emma,Ulysses', 'other rows than the three books')
      must((await grid.getByRole('columnheader').allTextContents()).join().startsWith('Name↑,Status,author'), 'the heads are not as named')
      must((await onDisk('Library.base')) === BASE, 'looking at it changed it')
    })

    await step(at('a view gets another name, and one line of the file differs'), async () => {
      await press(bar.getByRole('button').first())
      const menu = panel('Views')
      await press(menu.getByRole('button', { name: 'More for All' }))
      await fits('the menu of the views')
      await press(menu.getByRole('button', { name: 'Rename' }))
      await menu.getByRole('textbox', { name: 'Name of the view' }).fill('Every book')
      await page.keyboard.press('Enter')
      const lines = changedLines(BASE, await changed('Library.base', BASE))
      must(lines.length === 1 && lines[0].endsWith('-> ' + '    name: Every book'), `changed: ${JSON.stringify(lines)}`)
      await page.keyboard.press('Escape')
    })

    await step(at('a cell is changed, and one line of the note differs'), async () => {
      const cell = grid.getByRole('gridcell', { name: 'Reading' })
      if (touch) {
        await cell.tap()
        await cell.tap()
      } else {
        await grid.focus()
        await page.keyboard.press('Control+Home')
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('Enter')
      }
      const field = page.getByRole('textbox', { name: 'Status of Dune' })
      await field.waitFor()
      await field.fill('Done')
      await page.keyboard.press('Enter')
      const lines = changedLines(DUNE, await changed('Books/Dune.md', DUNE))
      must(lines.length === 1 && lines[0] === 'status: Reading -> status: Done', `changed: ${JSON.stringify(lines)}`)
    })

    await step(at('a box is ticked, and taken back'), async () => {
      const before = await onDisk('Books/Dune.md')
      await press(grid.getByRole('checkbox', { name: 'read of Dune' }))
      const lines = changedLines(before, await changed('Books/Dune.md', before))
      must(lines.join() === 'read: false -> read: true', `changed: ${JSON.stringify(lines)}`)
      const ticked = await onDisk('Books/Dune.md')
      await page.keyboard.press('Control+z')
      must((await changed('Books/Dune.md', ticked)) === before, 'it was not taken back')
    })

    await step(at('a filter is put together, and only what fits it is left'), async () => {
      await press(bar.getByRole('button', { name: 'Filter, on' }))
      const mine = panel('Filter').getByRole('region', { name: 'This view' })
      await press(mine.getByRole('button', { name: 'Add filter' }))
      await mine.getByRole('combobox', { name: 'Property' }).selectOption({ label: 'price' })
      await mine.getByRole('combobox', { name: 'Operator' }).selectOption('>')
      await mine.getByRole('textbox', { name: 'Value' }).fill('10')
      await fits('the filter')
      await grid.getByRole('rowheader', { name: 'Emma' }).waitFor({ state: 'detached' })
      await page.keyboard.press('Escape')
      const text = await onDisk('Library.base').then((now) => (now.includes('price > 10') ? now : changed('Library.base', now)))
      must(text.includes('- price > 10') && text.includes('somethingNew: {kept: [1, 2]}') && text.startsWith('# Made elsewhere'), 'the rest of the file was not kept')
    })

    await step(at('a new note is made as the view wants it'), async () => {
      await press(bar.getByRole('button', { name: 'New' }))
      const deadline = Date.now() + 15_000
      let made
      while (!(made = (await readdir(folder, { recursive: true })).find((file) => file.endsWith('Untitled.md')))) {
        must(Date.now() < deadline, 'no note was made')
        await page.waitForTimeout(100)
      }
      must((await onDisk(made)).includes('book'), 'it has not the tag that the base asks for')
      await page.getByText('"Untitled" was created, but this view does not show it.').waitFor()
    })

    await step(at('every kind of view fits the screen'), async () => {
      if (!(await bar.isVisible().catch(() => false))) {
        await open(page, 'Library')
        await bar.waitFor()
      }
      for (const view of ['Reading', 'Shelf', 'Lines', 'Deadlines', 'Every book']) {
        await show(view)
        await page.waitForTimeout(400)
        must((await page.getByText('could not').count()) === 0, `${view} is not shown`)
        await fits(view)
      }
      if (touch) {
        await press(bar.getByRole('button', { name: /^Display/ }))
        await fits('Display')
        await page.keyboard.press('Escape')
      }
    })

    await step(at('a card moved in one browser is moved in the other within 2 seconds'), async () => {
      const other = await device(`${name}, the other`)
      await open(other, 'Library')
      const theirBar = other.getByRole('toolbar', { name: 'Base' })
      await theirBar.waitFor()
      await press(theirBar.getByRole('button').first())
      await press(other.getByRole('dialog', { name: 'Views' }).getByRole('button', { name: 'Every book', exact: true }))
      await other.getByRole('grid').getByRole('row').filter({ hasText: 'Ulysses' }).getByRole('gridcell', { name: 'Planned' }).waitFor()

      await show('Reading')
      await press(page.getByRole('button', { name: /^More.*Ulysses/ }).first())
      const start = Date.now()
      await press(page.getByRole('menuitem', { name: 'Move to Done' }))
      await other.getByRole('grid').getByRole('row').filter({ hasText: 'Ulysses' }).getByRole('gridcell', { name: 'Done' }).waitFor({ timeout: 10_000 })
      const took = Date.now() - start
      must(took < 2000, `it took ${took} ms`)
      const copies = (await readdir(folder, { recursive: true })).filter((file) => file.includes('(conflict '))
      must(copies.length === 0, `there are conflict copies: ${copies.join(', ')}`)
      return `${took} ms`
    })

    await step(at('a base in a note shows the view it is asked for'), async () => {
      await open(page, 'Home')
      await page.getByRole('heading', { name: 'Home' }).first().waitFor()
      await page.keyboard.press('Control+e')
      const inside = page.getByRole('region', { name: 'Library', exact: true })
      await inside.getByRole('listitem').filter({ hasText: 'Dune' }).waitFor()
      must((await inside.getByRole('listitem').filter({ hasText: 'Frank Herbert' }).count()) === 1, 'the author is not beside the name')
      await fits('a base in a note')
      must((await onDisk('Home.md')).includes('![[Library.base#Lines]]'), 'the note was changed')
    })

    await step(at('a picture out of a formula asks its website after a click, and not before'), async () => {
      await open(page, 'Spy')
      const offered = page.getByRole('button', { name: `Picture from ${host}. Show` })
      for (const view of ['List', 'Cards', 'Text', 'Board', 'Table']) {
        await show(view)
        await offered.first().waitFor()
        await page.waitForTimeout(500)
      }
      // Pointed at and reached by the keys: neither is a click.
      const away = page.getByRole('link', { name: 'Away' }).first()
      if (!touch) {
        await offered.first().hover()
        await away.hover()
        await page.waitForTimeout(1000)
        await grid.focus()
        await page.keyboard.press('Control+Home')
        await page.keyboard.press('ArrowRight')
      }
      await fits('buttons in the place of pictures')
      must((await page.getByRole('button', { name: `Video from ${host}. Show` }).count()) >= 3, 'the film has no button')
      must(asked.length === 0 && connections === 0, `asked before the click: ${connections} connections, ${JSON.stringify(asked)}`)

      await press(offered.first())
      const deadline = Date.now() + 10_000
      const waiting = () => ['/image?', '/html?', '/css?', '/poster?'].filter((start) => new Set(asked.filter((one) => one.startsWith(start))).size < 3)
      while (waiting().length > 0) {
        must(Date.now() < deadline, `not asked for after the click: ${waiting().join()}`)
        await page.waitForTimeout(100)
      }
      must((await offered.count()) === 0, 'there are buttons left after the click')
      const after = asked.length

      // A yes for this base is none for the same words in a note.
      await open(page, 'Post')
      await page.getByRole('heading', { name: 'Post' }).first().waitFor()
      await page.keyboard.press('Control+e')
      const block = page.getByRole('region', { name: 'Base', exact: true })
      await block.getByRole('button', { name: `Picture from ${host}. Show` }).first().waitFor()
      await page.waitForTimeout(500)
      must(asked.length === after, `the block in the note asked: ${JSON.stringify(asked.slice(after))}`)
      return `0 before, ${after} after`
    })
  } finally {
    for (const context of contexts) await context.close()
    if (server && server.exitCode === null) {
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    web.closeAllConnections()
    await new Promise((done) => web.close(done))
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

process.exitCode = report(problems, 'bases') > 0 ? 1 : 0
