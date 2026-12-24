/**
 * Reading: the card of a link, footnotes, slides, workspaces, and moving a
 * section in the outline.
 *
 * What only a browser can say: where a card lands and whether the mouse gets
 * into it, whether a slide that is too tall fits, and whether anything here is
 * out of reach for a finger or for somebody without a mouse.
 *
 * Three times: on a desktop in dark, as wide as a phone in light, and by
 * keyboard alone. Set `SPACELINK_E2E_DIST` for a build in another folder, and
 * `SPACELINK_E2E_SHOTS` to keep pictures of what was seen.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

const TALL = Array.from({ length: 16 }, (_, at) => `- Point ${at + 1} of a slide that is too tall`).join('\n')
const FILES = {
  'Home.md': `# Home

Read [[Plan#Risks]] and [[Plan]] first.[^why]

[^why]: Because it has *everything*.
`,
  'Plan.md': `---
status: open
---
# The plan

All of it.

![From the web](https://pictures.example/cat.png)

## Risks

What can go wrong. See [[Third]].

## Costs

Little.

### Details

Even less.

## Dates

Soon.
`,
  'Third.md': '# Third\n\nThe last one.\n',
  'Talk.md': `# A talk

With a few words.

---

## What it is about

- [ ] A task
- A link to [[Plan]]

---

## Too tall

${TALL}
`,
  'Board.md': `# Board

\`\`\`base
filters: file.name == "Paint.md"
views:
  - type: table
    order: [file.name, colour]
\`\`\`

---

# After it
`,
  'Paint.md': '---\ncolour: red\n---\n# Paint\n',
  'Hub.md': 'Go to [[Board]].\n',
}

async function walk(browser, { name, width, height, touch, theme, run }) {
  console.log(`== 23. reading — ${name}, ${width} px, ${theme} ==`)
  const at = (what) => `${name}: ${what}`
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-reading-e2e-'))
  let server
  let context
  try {
    for (const [file, content] of Object.entries(FILES)) await writeFile(join(folder, file), content)
    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch })
    context.setDefaultTimeout(15_000)
    // A website with a picture: opening the note asks it, and looking at its card does not.
    await context.route('https://pictures.example/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"/>' }))
    const page = await context.newPage()
    const asked = []
    context.on('request', (request) => asked.push(request.url()))
    page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
    })
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })

    const shot = async (what) => {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${what}.png`) })
    }
    const reading = page.locator('.preview-host .markdown-preview')
    /** A command, as somebody finds it. */
    const command = async (title) => {
      await page.keyboard.press('Control+Shift+p')
      await page.locator('.palette-input').waitFor()
      await page.locator('.palette-input').pressSequentially(title)
      const found = page.locator('.palette-item', { hasText: title }).first()
      await found.waitFor()
      if (touch) await found.tap()
      else await page.keyboard.press('Enter')
    }
    const read = async (note) => {
      await open(page, note)
      if (!(await reading.isVisible().catch(() => false))) await page.keyboard.press('Control+e')
      await reading.waitFor()
    }
    const edit = async (note) => {
      await open(page, note)
      if (!(await page.locator('.cm-content').isVisible().catch(() => false))) await page.keyboard.press('Control+e')
      await page.locator('.cm-content').click()
    }
    const onDisk = async (note, wanted) => {
      let text = ''
      for (let tries = 0; tries < 40; tries += 1) {
        text = await readFile(join(folder, note), 'utf8')
        if (wanted(text)) return text
        await page.waitForTimeout(250)
      }
      throw new Error(`${note} is still ${JSON.stringify(text.slice(0, 160))}`)
    }

    await step(at('the vault is opened'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
    })
    await run({ page, at, shot, reading, command, read, edit, onDisk, asked })
  } finally {
    await context?.close()
    if (server) {
      // It still writes its history while it goes.
      const gone = new Promise((done) => server.once('exit', done))
      server.kill()
      await gone
    }
    await rm(folder, { recursive: true, force: true })
  }
}

const card = (page) => page.locator('.hover-card')
const gone = (locator) => locator.waitFor({ state: 'detached' })
/** The number of the slide, once it is this: a tap is a click a moment later. */
const isAt = (page, wanted) => page.locator('.slides-count', { hasText: wanted }).waitFor()
const outlineRows = (page) => page.locator('.outline-item').allInnerTexts()

async function openOutline(page, command) {
  const panel = page.locator('.outline-panel')
  if (!(await panel.isVisible().catch(() => false))) {
    const tab = page.locator('.right-sidebar').getByRole('tab', { name: 'Outline' })
    if (!(await tab.isVisible().catch(() => false))) await command('Toggle right sidebar')
    await tab.click()
  }
  await panel.waitFor()
}

/* ---------------------------------------------------------- with a mouse */

async function byMouse({ page, at, shot, reading, command, read, edit, onDisk, asked }) {
  await step(at('a link that is rested on shows its part of the note, and the mouse gets into the card'), async () => {
    await read('Home')
    const link = reading.locator('.internal-link').first()
    await link.hover()
    await page.waitForTimeout(150)
    must((await card(page).count()) === 0, 'the card is there at once')
    await card(page).waitFor()
    const text = await card(page).innerText()
    must(text.includes('What can go wrong') && !text.includes('All of it'), `it shows ${JSON.stringify(text)}`)
    const [box, anchor] = [await card(page).boundingBox(), await link.boundingBox()]
    must(Math.round(box.width) === 420 && Math.round(box.height) === 320, `it is ${box.width} by ${box.height}`)
    must(box.y >= anchor.y + anchor.height || box.y + box.height <= anchor.y, 'it lies over its link')
    await shot('card')
    await page.mouse.move(box.x + 60, box.y + 60, { steps: 6 })
    await page.waitForTimeout(900)
    must(await card(page).isVisible(), 'it went while the mouse was in it')
    await card(page).locator('.internal-link').click()
    await gone(card(page))
    await page.locator('.preview-host h1', { hasText: 'Third' }).waitFor()
  })

  await step(at('it asks no website for a picture, and leaves with the mouse or with Escape'), async () => {
    await read('Home')
    await reading.locator('.internal-link').nth(1).hover()
    await card(page).getByAltText('From the web').waitFor()
    await page.waitForTimeout(400)
    must(!asked.some((url) => url.includes('pictures.example')), 'the website was asked')
    await shot('card-picture')
    await page.mouse.move(5, 5, { steps: 4 })
    await gone(card(page))
    await reading.locator('.internal-link').first().hover()
    await card(page).waitFor()
    await page.keyboard.press('Escape')
    await gone(card(page))
  })

  await step(at('a footnote number shows its footnote'), async () => {
    await reading.locator('.footnote-ref a').hover()
    await card(page).waitFor()
    must((await card(page).innerText()).trim() === 'Because it has everything.', await card(page).innerText())
    await shot('card-footnote')
    await page.mouse.move(5, 5)
    await gone(card(page))
  })

  await step(at('a note in the file list has it beside the list, and a link in the editor with Ctrl'), async () => {
    const row = page.locator('.nav-file-title', { hasText: 'Plan' }).first()
    await row.hover()
    await card(page).waitFor()
    const [box, list] = [await card(page).boundingBox(), await row.boundingBox()]
    must(box.x >= list.x + list.width - 1, 'it lies over the list')
    await shot('card-list')
    await edit('Home')
    const link = page.locator('.cm-content [data-preview="Plan#Risks"]').first()
    await link.hover()
    await page.waitForTimeout(700)
    must((await card(page).count()) === 0, 'it is there without Ctrl')
    await page.keyboard.down('Control')
    await card(page).waitFor()
    await page.keyboard.up('Control')
    await page.keyboard.press('Escape')
    await gone(card(page))
  })

  await step(at('a section is dragged in the outline, and one step takes it back'), async () => {
    await edit('Plan')
    await openOutline(page, command)
    await page.locator('.outline-row').first().waitFor()
    const row = (name) => page.locator('.outline-row', { hasText: name })
    await row('Costs').dragTo(row('Risks'), { targetPosition: { x: 30, y: 2 } })
    must((await outlineRows(page)).join() === 'The plan,Costs,Details,Risks,Dates', (await outlineRows(page)).join())
    await onDisk('Plan.md', (text) => text.indexOf('## Costs') < text.indexOf('## Risks') && text.includes('Even less.\n\n## Risks'))
    await shot('outline')
    await page.locator('.cm-content').focus()
    await page.keyboard.press('Control+z')
    must((await outlineRows(page)).join() === 'The plan,Risks,Costs,Details,Dates', (await outlineRows(page)).join())
    await onDisk('Plan.md', (text) => text === FILES['Plan.md'])
  })

  await step(at('slides: by click, with what is too tall made smaller'), async () => {
    await edit('Talk')
    await page.keyboard.press('Control+Home')
    await command('Start presentation')
    const stage = page.locator('.slides-stage')
    await stage.waitFor()
    await isAt(page, '1 / 3')
    await page.waitForTimeout(500)
    await shot('slide-1')
    const box = await stage.boundingBox()
    await page.mouse.click(box.x + box.width * 0.8, box.y + 40)
    await isAt(page, '2 / 3')
    await shot('slide-2')
    await page.mouse.click(box.x + box.width * 0.8, box.y + 40)
    const [most, least] = await stage.evaluate((one) => [Number(one.querySelector('.slides-fit').style.zoom), one.scrollHeight - one.clientHeight])
    must(least <= 0, `${least} px do not fit at ${most}`)
    await shot('slide-3')
    await page.mouse.click(box.x + box.width * 0.2, box.y + 40)
    await isAt(page, '2 / 3')
    await page.getByRole('button', { name: 'End presentation' }).click()
    await gone(stage)
    // The browser takes a moment to leave the full screen.
    await page.waitForFunction(() => document.fullscreenElement === null)
    return `the tall one at ${most.toFixed(2)}`
  })

  await step(at('a base works in the card of a link and on a slide: its cells, its menus and its links'), async () => {
    const panel = page.locator('.base-panel')
    await read('Hub')
    await reading.locator('.internal-link').first().hover()
    await card(page).getByText('red', { exact: true }).dblclick()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('dark')
    // The mouse is moved out of the way, and what is typed next must not go to the note under it.
    await page.mouse.move(5, 5, { steps: 4 })
    await page.waitForTimeout(600)
    await page.keyboard.type(' blue')
    await page.keyboard.press('Enter')
    await onDisk('Paint.md', (text) => text.includes('colour: dark blue'))
    await card(page).getByRole('button', { name: 'Display' }).click()
    await panel.getByRole('heading', { name: 'Display' }).hover()
    await page.waitForTimeout(600)
    await shot('card-menu')
    await page.keyboard.press('Escape')
    await gone(panel)
    must(await card(page).isVisible(), 'the card went with the menu of the base')
    await page.keyboard.press('Escape')
    await gone(card(page))

    await read('Board')
    await command('Start presentation')
    const slides = page.locator('.slides')
    await slides.getByText('dark blue', { exact: true }).dblclick()
    await page.keyboard.type('not this')
    await page.keyboard.press('Escape')
    await gone(page.locator('.base-field'))
    await slides.getByRole('button', { name: 'Filter' }).click()
    await panel.getByRole('heading', { name: 'Filter' }).click()
    await shot('slide-menu')
    await page.keyboard.press('ArrowRight')
    await isAt(page, '1 / 2')
    await page.keyboard.press('Escape')
    await gone(panel)
    await slides.getByText('Paint', { exact: true }).click()
    await gone(slides)
    await page.locator('.preview-host h1', { hasText: 'Paint' }).waitFor()
    await onDisk('Paint.md', (text) => text.includes('colour: dark blue'))
    await page.waitForFunction(() => document.fullscreenElement === null)
  })

  await step(at('a workspace is saved, and opened when other notes are open'), async () => {
    await command('Workspaces')
    const dialog = page.getByRole('dialog', { name: 'Workspaces' })
    await dialog.getByLabel('Name of the workspace').fill('Talks')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await dialog.getByText('"Talks" is saved.').waitFor()
    await shot('workspaces')
    await page.keyboard.press('Escape')
    await gone(dialog)
    const before = await page.locator('.tab').allInnerTexts()
    await page.keyboard.press('Control+w')
    await open(page, 'Third')
    must((await page.locator('.tab').allInnerTexts()).join() !== before.join(), 'nothing else is open')
    await command('Workspaces')
    await dialog.getByRole('button', { name: 'Open Talks' }).click()
    await gone(dialog)
    must((await page.locator('.tab').allInnerTexts()).join() === before.join(), (await page.locator('.tab').allInnerTexts()).join())
  })
}

/* --------------------------------------------------------- with a finger */

async function byTouch({ page, at, shot, reading, command, read, onDisk }) {
  const bigEnough = async (locator) => {
    for (const one of await locator.all()) {
      if (!(await one.isVisible())) continue
      const box = await one.boundingBox()
      must(box.height >= 39.5 && box.width >= 39.5, `${await one.evaluate((e) => e.textContent || e.ariaLabel)} is ${box.width} by ${box.height}`)
    }
  }
  const inside = async (locator) => {
    const box = await locator.boundingBox()
    must(box.x >= 0 && box.x + box.width <= 390.5, `it reaches from ${box.x} to ${box.x + box.width}`)
  }

  await step(at('a tap on a link opens it, without a card'), async () => {
    await read('Home')
    await reading.locator('.internal-link').first().tap()
    await page.locator('.preview-host h2', { hasText: 'Risks' }).waitFor()
    await page.waitForTimeout(700)
    must((await card(page).count()) === 0, 'there is a card')
  })

  await step(at('slides: a swipe, the arrows, and nothing too wide'), async () => {
    await open(page, 'Talk')
    await command('Start presentation')
    const stage = page.locator('.slides-stage')
    await stage.waitFor()
    await bigEnough(page.locator('.slides-bar button'))
    await shot('slide-1')
    const cdp = await page.context().newCDPSession(page)
    const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 300 }] })
    await touch('touchStart', 300)
    for (const x of [260, 200, 140, 90]) {
      await touch('touchMove', x)
      await page.waitForTimeout(60)
    }
    await touch('touchEnd')
    await isAt(page, '2 / 3')
    await shot('slide-2')
    // Right after a swipe the browser takes a tap for the end of it.
    await page.waitForTimeout(1200)
    await page.getByRole('button', { name: 'Next slide' }).tap()
    await isAt(page, '3 / 3')
    const [zoom, wide] = await stage.evaluate((one) => [Number(one.querySelector('.slides-fit').style.zoom), one.scrollWidth - one.clientWidth])
    must(wide <= 0 && zoom >= 0.5, `at ${zoom} it is ${wide} px too wide`)
    await shot('slide-3')
    await page.getByRole('button', { name: 'End presentation' }).tap()
    await gone(stage)
  })

  await step(at('a section is moved from its menu'), async () => {
    await open(page, 'Plan')
    await openOutline(page, command)
    await page.locator('.outline-more').first().waitFor()
    await bigEnough(page.locator('.outline-more, .outline-item'))
    await shot('outline')
    await page.getByRole('button', { name: 'Move Dates' }).tap()
    await page.getByRole('menuitem', { name: 'Move up' }).tap()
    must((await outlineRows(page)).join() === 'The plan,Risks,Dates,Costs,Details', (await outlineRows(page)).join())
    await onDisk('Plan.md', (text) => text.indexOf('## Dates') < text.indexOf('## Costs') && text.indexOf('Soon.') < text.indexOf('## Costs'))
  })

  await step(at('the footnotes are in the outline, and lead to their text'), async () => {
    await command('Toggle right sidebar')
    await open(page, 'Home')
    await openOutline(page, command)
    const note = page.locator('.outline-footnote')
    await note.waitFor()
    must((await note.innerText()).includes('Because it has'), await note.innerText())
    await bigEnough(note)
    await shot('footnotes')
    await note.tap()
    // The sidebar goes out of the way.
    await page.locator('.outline-panel').waitFor({ state: 'hidden' })
    must(await page.locator('.preview-host .footnote-item').isVisible(), 'the footnote is not seen')
  })

  await step(at('workspaces fit the screen'), async () => {
    await command('Workspaces')
    const dialog = page.getByRole('dialog', { name: 'Workspaces' })
    await dialog.getByLabel('Name of the workspace').fill('On the way, with quite a long name for a phone')
    await dialog.getByRole('button', { name: 'Save' }).tap()
    await dialog.getByRole('button', { name: /^Open / }).waitFor()
    await inside(dialog)
    for (const button of await dialog.locator('.workspaces-actions .btn').all()) await inside(button)
    await bigEnough(dialog.locator('.workspaces-actions .btn'))
    await shot('workspaces')
    await dialog.getByRole('button', { name: /^Open / }).tap()
    await gone(dialog)
  })
}

/* ----------------------------------------------------- by keyboard alone */

async function byKeyboard({ page, at, command, edit, onDisk, shot }) {
  const focused = () => page.evaluate(() => document.activeElement?.closest('.hover-card') !== null)

  await step(at('the link at the cursor, and a note in the file list, are shown in a card that has the focus'), async () => {
    await edit('Home')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    for (let step = 0; step < 10; step += 1) await page.keyboard.press('ArrowRight')
    await command('Preview the link at the cursor')
    await card(page).waitFor()
    await page.waitForFunction(() => document.activeElement?.closest('.hover-card') !== null)
    must((await card(page).innerText()).includes('What can go wrong'), await card(page).innerText())
    await page.keyboard.press('Tab')
    must(await focused(), 'Tab leaves the card at once')
    await page.keyboard.press('Escape')
    await gone(card(page))
    must(await page.evaluate(() => document.activeElement?.closest('.cm-editor') !== null), 'the focus is not back in the editor')

    await page.locator('[role="treeitem"][data-path="Third.md"]').focus()
    await page.keyboard.press(' ')
    await card(page).getByText('The last one.').waitFor()
    await page.keyboard.press('Escape')
    await gone(card(page))
    must(await page.evaluate(() => document.activeElement?.textContent?.includes('Third')), 'the focus is not back in the list')
  })

  await step(at('a footnote: to its text, and back to its mark'), async () => {
    await edit('Third')
    await page.keyboard.press('Control+End')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('End')
    await command('Insert a footnote')
    await page.waitForTimeout(400)
    await page.keyboard.type('Or so they say.')
    await command('Insert a footnote')
    await page.waitForTimeout(400)
    await page.keyboard.type('!')
    await onDisk('Third.md', (text) => text.startsWith('# Third\n\nThe last one.[^1]!\n\n[^1]: Or so they say.'))
  })

  await step(at('a section is moved with Alt and the arrows, and keeps the focus'), async () => {
    await edit('Plan')
    await openOutline(page, command)
    await page.locator('.outline-row').first().waitFor()
    await page.locator('.outline-item', { hasText: 'Risks' }).focus()
    await page.keyboard.press('Alt+ArrowDown')
    must((await outlineRows(page)).join() === 'The plan,Costs,Details,Risks,Dates', (await outlineRows(page)).join())
    must((await page.evaluate(() => document.activeElement?.textContent)) === 'Risks', 'the focus is elsewhere')
    await page.keyboard.press('Alt+ArrowUp')
    await onDisk('Plan.md', (text) => text === FILES['Plan.md'])
  })

  await step(at('slides: from the slide of the cursor, by key'), async () => {
    await edit('Talk')
    await page.keyboard.press('Control+End')
    await command('Start presentation')
    await page.locator('.slides-stage').waitFor()
    await isAt(page, '3 / 3')
    await page.keyboard.press('Home')
    await isAt(page, '1 / 3')
    await page.keyboard.press('Space')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('PageUp')
    await isAt(page, '2 / 3')
    must((await page.locator('.slides [role="status"]').innerText()) === 'Slide 2 of 3', 'the number is not read out')
    await shot('slide')
    await page.keyboard.press('Home')
    await isAt(page, '1 / 3')
    // The heading has a link of its own that is not seen, and that no focus gets to.
    const stops = []
    for (let times = 0; times < 3; times += 1) {
      await page.keyboard.press('Tab')
      stops.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')))
    }
    must(stops.join() === 'Next slide,End presentation,Next slide', `Tab leads to ${stops.join()}`)
    await page.keyboard.press('Escape')
    await gone(page.locator('.slides'))
    must(await page.evaluate(() => document.activeElement?.closest('.cm-editor') !== null), 'the focus is not back in the editor')
  })

  await step(at('a workspace is saved and deleted'), async () => {
    await command('Workspaces')
    const dialog = page.getByRole('dialog', { name: 'Workspaces' })
    await dialog.waitFor()
    await page.keyboard.type('Mine')
    await page.keyboard.press('Enter')
    await dialog.getByText('"Mine" is saved.').waitFor()
    await dialog.getByRole('button', { name: 'Delete Mine' }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('dialog', { name: /Delete the workspace/ }).getByRole('button', { name: 'Delete' }).press('Enter')
    await dialog.getByText('None saved yet.').waitFor()
    await page.keyboard.press('Escape')
    await gone(dialog)
  })

  await step(at('a note is printed whole, in dark letters, without the app around it'), async () => {
    const chosen = () => page.evaluate(() => document.documentElement.getAttribute('data-theme'))
    const before = await chosen()
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark')
      window.print = () => (window.wasPrinted = true)
    })
    await command('Print current note')
    await page.waitForFunction(() => window.wasPrinted)
    await page.emulateMedia({ media: 'print' })
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
    const paper = await page.evaluate(() => {
      const note = document.querySelector('.markdown-preview')
      const cut = []
      for (let box = note.parentElement; box; box = box.parentElement) if (getComputedStyle(box).overflowY !== 'visible') cut.push(box.className || box.tagName)
      const seen = ['.ribbon', '.sidebar', '.tab-bar', '.statusbar'].filter((name) => document.querySelector(name)?.offsetParent)
      return { cut, seen, letters: getComputedStyle(note).color, tall: note.scrollHeight }
    })
    must(paper.tall > 0 && paper.cut.length === 0, `the note is cut off by ${paper.cut.join(', ')}`)
    must(paper.seen.length === 0, `also on paper: ${paper.seen.join(', ')}`)
    must(Math.max(...paper.letters.match(/\d+/g).slice(0, 3)) < 90, `the letters are ${paper.letters}`)
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    await page.emulateMedia({ media: null })
    must((await chosen()) === before, 'the theme did not come back')
    // And the note is there to be written in again, as it was before.
    await page.locator('.cm-content').waitFor()
  })
}

if (SHOTS) await mkdir(SHOTS, { recursive: true })
const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false, theme: 'dark', run: byMouse })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true, theme: 'light', run: byTouch })
  await walk(browser, { name: 'keyboard', width: 1280, height: 800, touch: false, theme: 'light', run: byKeyboard })
} finally {
  await browser.close()
}
process.exit(report(problems, 'reading') ? 1 : 0)
