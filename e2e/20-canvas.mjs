/**
 * A canvas in a real browser, on a folder that is a real folder.
 *
 * What came of each gesture is read from the disk. The file is one as another
 * app writes it, with keys this app does not know, and must differ after a
 * change in nothing but what was changed. Two browsers work in one canvas at
 * once, one of them is offline for a while, and no text may be lost by that.
 * All of it is walked with a mouse on a desktop and with a finger on a phone,
 * and once with the keys alone.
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

/** As it is written elsewhere: a key of its own on a card, on an arrow and on the file. */
const PLAN = `{
\t"nodes":[
\t\t{"id":"one","type":"text","text":"The first card","x":0,"y":0,"width":260,"height":120,"styleAttributes":{"border":"dotted"}},
\t\t{"id":"two","type":"text","text":"The second card","x":0,"y":200,"width":260,"height":120,"color":"4"},
\t\t{"id":"note","type":"file","file":"Home.md","x":0,"y":400,"width":260,"height":160},
\t\t{"id":"odd","type":"clock","x":0,"y":640,"width":260,"height":60,"zone":"UTC"}
\t],
\t"edges":[
\t\t{"id":"arrow","fromNode":"one","fromSide":"bottom","toNode":"two","toSide":"top","pathfindingMethod":"square"}
\t],
\t"metadata":{"version":"1.0-1.0","frontmatter":{"kept":[1,2]}}
}`

const problems = []

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 20. canvas — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-canvas-e2e-'))
  const onDisk = (file) => readFile(join(folder, file), 'utf8')
  const parsed = async (file) => JSON.parse(await onDisk(file))
  let server
  /** Stands for the web, and counts every connection. */
  let connections = 0
  const web = createServer((_, response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<p>x</p>'))
  web.on('connection', () => (connections += 1))
  const contexts = []
  /** While a browser is offline its requests fail, which is not a fault of the app. */
  let offline = false
  try {
    await new Promise((done) => web.listen(0, '127.0.0.1', done))
    const host = `127.0.0.1:${web.address().port}`
    await mkdir(join(folder, 'Plans'))
    await writeFile(join(folder, 'Home.md'), '# Home\n\nThe text of the note.\n')
    await writeFile(join(folder, 'Overview.md'), '# Overview\n\n![[Plan.canvas]]\n')
    await writeFile(join(folder, 'Plan.canvas'), PLAN)
    await writeFile(join(folder, 'Blank.canvas'), '')
    await writeFile(
      join(folder, 'Spy.canvas'),
      JSON.stringify({
        nodes: [
          { id: 'web', type: 'link', url: `http://${host}/page`, x: 0, y: 0, width: 260, height: 140 },
          { id: 'img', type: 'text', text: `![](http://${host}/a.png)`, x: 0, y: 200, width: 260, height: 100 },
          { id: 'html', type: 'text', text: `<img src="http://${host}/b.png"><video src="http://${host}/c.mp4"></video>`, x: 0, y: 340, width: 260, height: 100 },
          { id: 'back', type: 'group', background: `http://${host}/d.png`, label: 'Group', x: -40, y: -60, width: 340, height: 540 },
        ],
        edges: [],
      }),
    )
    await writeFile(join(folder, 'Same.canvas'), JSON.stringify({ nodes: [{ id: 'a', type: 'text', text: 'start', x: 0, y: 0, width: 260, height: 120 }], edges: [] }))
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
        if (message.type() === 'error' && !offline && !/status of 4(09|12)/.test(message.text())) problems.push(`[${who}] CONSOLE: ${message.text()}`)
      })
      page.on('response', (response) => {
        // Two devices that change one file at once: that is what 409 and 412 are for.
        if (response.status() >= 400 && ![409, 412].includes(response.status())) problems.push(`[${who}] HTTP ${response.status()} ${response.url()}`)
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
    const sheetOf = (page) => page.getByRole('application')
    const cardOf = (page, id) => page.locator(`[data-node="${id}"]`)
    const middle = async (page, id) => {
      const { x, y, width: w, height: h } = await cardOf(page, id).boundingBox()
      return { x: x + w / 2, y: y + h / 2 }
    }
    const show = async (page, file, id) => {
      await open(page, file)
      await sheetOf(page).waitFor()
      if (id) await cardOf(page, id).waitFor()
      await page.waitForTimeout(300)
    }
    /** What `file` holds once `holds` is true of it. */
    const until = async (file, holds, what) => {
      const deadline = Date.now() + 15_000
      for (;;) {
        const text = await onDisk(file)
        if (text !== '' && holds(JSON.parse(text), text)) return JSON.parse(text)
        must(Date.now() < deadline, `${what}; ${file} holds ${text.slice(0, 600)}`)
        await new Promise((done) => setTimeout(done, 150))
      }
    }
    const nodeIn = (canvas, id) => canvas.nodes.find((node) => node.id === id)

    const page = await device(name)

    /** One finger or the mouse, from one place to another. */
    const drag = async (on, from, to) => {
      if (!touch) {
        await on.mouse.move(from.x, from.y)
        await on.mouse.down()
        await on.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 })
        await on.mouse.move(to.x, to.y, { steps: 4 })
        await on.mouse.up()
        return
      }
      const session = await on.context().newCDPSession(on)
      const send = (type, points) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
      await send('touchStart', [from])
      for (let part = 1; part <= 8; part += 1) {
        await send('touchMove', [{ x: from.x + ((to.x - from.x) * part) / 8, y: from.y + ((to.y - from.y) * part) / 8 }])
        await on.waitForTimeout(16)
      }
      await send('touchEnd', [])
      await session.detach()
    }
    const press = (what, options) => (touch ? what.tap(options) : what.click(options))
    /** A finger moves the view, and only a chosen card moves with it. */
    const choose = async (on, id) => {
      if (await cardOf(on, id).evaluate((one) => one.classList.contains('is-chosen'))) return
      await press(cardOf(on, id), { position: { x: 12, y: 12 } })
      await on.waitForTimeout(150)
    }

    /** Nothing wider than the screen, and nothing too small for a finger. */
    const fits = async (what) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `${what}: the page is ${wide}px wider than the screen`)
      const cut = await page.locator('.canvas-bar button:visible, .canvas-menu [role="menuitem"]:visible, .canvas-picker:visible').evaluateAll((all) =>
        all
          .filter((one) => one.getBoundingClientRect().right > window.innerWidth + 0.5 || one.getBoundingClientRect().left < -0.5)
          .map((one) => one.getAttribute('aria-label') ?? one.textContent),
      )
      must(cut.length === 0, `${what}: beyond the edge: ${JSON.stringify(cut)}`)
      if (!touch) return
      const small = await page
        .locator('.canvas-bar button:visible, .canvas-menu [role="menuitem"]:visible, .canvas-picker [role="option"]:visible, .canvas-picker button:visible')
        .evaluateAll((all) =>
          all
            .map((one) => ({ name: one.getAttribute('aria-label') ?? one.textContent, ...one.getBoundingClientRect().toJSON() }))
            .filter((one) => one.height < 39.5 || one.width < 39.5)
            .map((one) => `${one.name} ${one.width}x${one.height}`),
        )
      must(small.length === 0, `${what}: too small to touch: ${JSON.stringify(small)}`)
    }

    await step(at('a canvas opens, and nothing in it is touched'), async () => {
      await show(page, 'Plan', 'one')
      await cardOf(page, 'note').getByText('The text of the note.').waitFor()
      must((await cardOf(page, 'one').getAttribute('aria-label')) === 'Text card, "The first card", 1 arrow out', `read out as ${await cardOf(page, 'one').getAttribute('aria-label')}`)
      await cardOf(page, 'odd').waitFor()
      await fits('the sheet')
      await page.waitForTimeout(1200)
      must((await onDisk('Plan.canvas')) === PLAN, 'looking at it changed it')
    })

    await step(at('a card is moved, and nothing else in the file differs'), async () => {
      await choose(page, 'one')
      const from = await middle(page, 'one')
      await drag(page, from, { x: from.x + 40, y: from.y - 50 })
      const now = await until('Plan.canvas', (canvas) => nodeIn(canvas, 'one').x !== 0, 'the card was not moved')
      const before = JSON.parse(PLAN)
      const { x, y } = nodeIn(now, 'one')
      Object.assign(nodeIn(before, 'one'), { x, y })
      must(JSON.stringify(now) === JSON.stringify(before), `more than the place is changed: ${JSON.stringify(now)}`)
      const [old, text] = [PLAN.split('\n'), (await onDisk('Plan.canvas')).split('\n')]
      must(old.length === text.length && old.filter((line, index) => line !== text[index]).length === 1, 'more than one line differs')
      return `${x}, ${y}`
    })

    await step(at('it is taken back'), async () => {
      await press(page.getByRole('button', { name: 'Undo' }))
      await until('Plan.canvas', (canvas) => nodeIn(canvas, 'one').x === 0 && nodeIn(canvas, 'one').y === 0, 'it was not taken back')
      must((await onDisk('Plan.canvas')) === PLAN, 'the file is not as it was')
    })

    await step(at('a card is edited where it lies'), async () => {
      await choose(page, 'two')
      if (touch) await cardOf(page, 'two').tap()
      else await cardOf(page, 'two').dblclick({ position: { x: 12, y: 12 } })
      const field = page.locator('.canvas-text-input')
      await field.waitFor()
      await field.fill('Another text')
      await page.keyboard.press('Escape')
      await until('Plan.canvas', (canvas) => nodeIn(canvas, 'two').text === 'Another text', 'the text is not saved')
      must(await sheetOf(page).evaluate((one) => one === document.activeElement), 'the keys did not come back to the sheet')
    })

    if (touch) {
      await step(at('a finger held on a card opens the menu of that card, and two zoom'), async () => {
        const { x, y } = await middle(page, 'odd')
        const session = await page.context().newCDPSession(page)
        const send = (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints })
        await send('touchStart', [{ x, y }])
        await page.waitForTimeout(700)
        await send('touchEnd', [])
        await page.getByRole('menuitem', { name: 'Delete' }).waitFor({ timeout: 3000 })
        must(await cardOf(page, 'odd').evaluate((one) => one.classList.contains('is-chosen')), 'another card is chosen')
        await fits('the menu of a card')
        await page.keyboard.press('Escape')
        await page.getByRole('menuitem').first().waitFor({ state: 'detached' })

        const wide = async () => (await cardOf(page, 'one').boundingBox()).width
        const before = await wide()
        const fingers = (apart) => [{ x: 200 - apart, y: 400, id: 0 }, { x: 200 + apart, y: 400, id: 1 }]
        await send('touchStart', fingers(40).slice(0, 1))
        await send('touchStart', fingers(40))
        for (const apart of [44, 48, 52, 56, 60]) await send('touchMove', fingers(apart))
        await send('touchEnd', [])
        await session.detach()
        const after = await wide()
        must(Math.abs(after / before - 1.5) < 0.02, `${before} px became ${after}`)
        await press(page.getByRole('button', { name: 'Fit' }))
        await page.waitForTimeout(200)
        must((await parsed('Plan.canvas')).nodes.every((node, index) => node.x === JSON.parse(PLAN).nodes[index].x), 'a card was moved by it')
      })
    }

    await step(at('an arrow is drawn from card to card'), async () => {
      if (touch) {
        // What is drawn with a mouse is in the menu too.
        await choose(page, 'two')
        await press(page.getByRole('button', { name: 'More' }).last())
        await page.getByRole('menuitem', { name: 'Edit' }).waitFor()
        await fits('the menu of a card')
        await press(page.getByRole('menuitem', { name: 'Connect to' }))
        const picker = page.locator('.canvas-picker')
        await picker.waitFor()
        await fits('the choice of a card')
        await press(picker.getByRole('option', { name: /Home/ }))
      } else {
        const over = await middle(page, 'two')
        await page.mouse.move(over.x, over.y)
        const dot = await page.locator('.canvas-dot.is-bottom').boundingBox()
        await drag(page, { x: dot.x + 12, y: dot.y + 12 }, await middle(page, 'note'))
      }
      await until('Plan.canvas', ({ edges }) => edges.length === 2 && edges[1].fromNode === 'two' && edges[1].toNode === 'note', 'there is no such arrow')
    })

    await step(at('a note that gets another name keeps its card, also on a canvas that is closed'), async () => {
      const name = touch ? 'Hall' : 'House'
      await show(page, 'Blank')
      await open(page, 'Home')
      await page.keyboard.press('Control+Shift+p')
      const field = page.locator('.palette input, [role="combobox"]').first()
      await field.fill('Rename')
      await page.getByRole('option', { name: /Rename/ }).first().click()
      const box = page.getByRole('textbox', { name: 'New name' })
      await box.waitFor()
      await box.fill(name)
      await page.keyboard.press('Enter')
      await until('Plan.canvas', (canvas) => nodeIn(canvas, 'note').file === `${name}.md`, 'the card has the old name')
    })

    await step(at('two cards and an arrow with the keys alone'), async () => {
      await show(page, 'Blank')
      await sheetOf(page).focus()
      for (const text of ['Left', 'Right']) {
        await page.keyboard.press('n')
        await page.locator('.canvas-text-input').waitFor()
        await page.keyboard.type(text)
        await page.keyboard.press('Escape')
      }
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('c')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      const { nodes, edges } = await until('Blank.canvas', (canvas) => canvas.edges?.length === 1, 'there is no arrow')
      must(nodes.map(({ text }) => text).join() === 'Left,Right', `the cards: ${JSON.stringify(nodes)}`)
      must(edges[0].fromNode === nodes[1].id && edges[0].toNode === nodes[0].id, `the arrow: ${JSON.stringify(edges)}`)
      const [a, b] = nodes
      must(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, 'one card lies on the other')
      // Out of the sheet again with nothing but the keys.
      await page.keyboard.press('Escape')
      await page.keyboard.press('Tab')
      must(!(await sheetOf(page).evaluate((one) => one === document.activeElement)), 'the Tab key does not leave the sheet')
    })

    await step(at('nothing on a canvas asks a website for anything'), async () => {
      await show(page, 'Spy', 'web')
      await page.waitForTimeout(1200)
      if (!touch) {
        for (const id of ['web', 'img', 'html']) {
          await cardOf(page, id).hover()
          await page.waitForTimeout(200)
        }
      }
      must(connections === 0, `${connections} connections before a click`)
      must((await cardOf(page, 'web').textContent()).includes(host), 'the address is not shown')
      must((await cardOf(page, 'img').getByRole('button').count()) === 1, 'the picture has no button')
    })

    await step(at('a canvas in a note is a picture of it, and opens'), async () => {
      await open(page, 'Overview')
      const embed = page.getByRole('button', { name: /^Open Plan\.canvas, 4 cards and 2 arrows/ })
      if (!(await embed.waitFor({ timeout: 2000 }).then(() => true, () => false))) await page.keyboard.press('Control+e')
      await embed.waitFor()
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      await press(embed)
      await cardOf(page, 'one').waitFor()
    })

    if (!touch) {
      await step(at('it is saved as a picture'), async () => {
        const waiting = page.waitForEvent('download')
        await page.keyboard.press('Control+Shift+p')
        await page.locator('.palette input, [role="combobox"]').first().fill('Save this canvas as a picture')
        await page.getByRole('option', { name: /Save this canvas/ }).first().click()
        const file = await waiting
        must(file.suggestedFilename() === 'Plan.png', `it is called ${file.suggestedFilename()}`)
        const bytes = await readFile(await file.path())
        must(bytes.subarray(1, 4).toString() === 'PNG', 'it is no PNG')
        await page.getByText('Text is shown plainly in the picture.').waitFor()
        return `${bytes.readUInt32BE(16)} x ${bytes.readUInt32BE(20)}`
      })
    }

    const other = await device(`${name} 2`)

    await step(at('two browsers move two cards at once, and both see both'), async () => {
      await show(page, 'Plan', 'one')
      await show(other, 'Plan', 'one')
      await choose(page, 'one')
      await choose(other, 'odd')
      const [a, b] = [await middle(page, 'one'), await middle(other, 'odd')]
      await Promise.all([drag(page, a, { x: a.x + 50, y: a.y }), drag(other, b, { x: b.x + 60, y: b.y })])
      const now = await until('Plan.canvas', (canvas) => nodeIn(canvas, 'one').x > 0 && nodeIn(canvas, 'odd').x > 0, 'one of the two is lost')
      const places = (on) =>
        on.locator('[data-node]').evaluateAll((all) => Object.fromEntries(all.map((one) => [one.dataset.node, one.style.transform])))
      const deadline = Date.now() + 10_000
      while (JSON.stringify(await places(page)) !== JSON.stringify(await places(other))) {
        must(Date.now() < deadline, `they show ${JSON.stringify([await places(page), await places(other)])}`)
        await page.waitForTimeout(100)
      }
      must(nodeIn(now, 'odd').zone === 'UTC' && now.metadata.frontmatter.kept.length === 2, 'what is not known here is gone')
      must((await readdir(folder)).filter((file) => file.startsWith('Plan') && file.endsWith('.canvas')).length === 1, 'there is a copy without a need')
    })

    await step(at('the same text changed on both, one of them offline: neither is lost'), async () => {
      await show(page, 'Same', 'a')
      await show(other, 'Same', 'a')
      const write = async (on, text) => {
        await sheetOf(on).focus()
        await on.keyboard.press('Escape')
        await sheetOf(on).evaluate((one) => one.blur())
        await sheetOf(on).focus()
        await on.keyboard.press('Tab')
        await on.keyboard.press('Enter')
        await on.locator('.canvas-text-input').fill(text)
        await on.keyboard.press('Escape')
      }
      offline = true
      await other.context().setOffline(true)
      await write(other, 'written offline')
      await write(page, 'written online')
      await until('Same.canvas', (canvas) => canvas.nodes[0].text === 'written online', 'the text is not saved')
      await other.waitForTimeout(800)
      await other.context().setOffline(false)
      const deadline = Date.now() + 40_000
      for (;;) {
        const all = await Promise.all((await readdir(folder)).filter((file) => file.startsWith('Same')).map(onDisk))
        if (all.length > 1 && all.some((text) => text.includes('written offline')) && all.some((text) => text.includes('written online'))) break
        must(Date.now() < deadline, `on the disk: ${JSON.stringify(all)}`)
        await other.waitForTimeout(250)
      }
      offline = false
      return (await readdir(folder)).filter((file) => file.startsWith('Same')).join(', ')
    })
    must((await parsed('Plan.canvas')).nodes.length === 4, 'a card is gone')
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

process.exitCode = report(problems, 'canvas') > 0 ? 1 : 0
