/**
 * The first visit to one's own server, the shell around the notes, and the
 * policy a page of the server comes with.
 *
 * The policy is a second wall: a script that gets into a note must not run even
 * when the cleaning fails. So a script is put into the page by hand here, and
 * then everything that could be hit by mistake is looked at: a PDF, a picture, a
 * diagram (drawn in a worker), somebody's own look, the service worker. The
 * bookmarklet is looked at by `28-clip.mjs`, which gets the same policy.
 *
 * What is written is read from the disk with `fs`. The whole of it runs twice,
 * at 1280 px and on a screen as wide as a phone, with fingers.
 */
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { readReady, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGN4UKWhkXACAApJAtMS8NgsAAAAAElFTkSuQmCC',
  'base64',
)
const PDF = [
  '%PDF-1.4',
  '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
  '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
  '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >> endobj',
  'trailer << /Root 1 0 R >>',
  '%%EOF',
  '',
].join('\n')
/** A month from now, or some, on its fifth day. */
const later = (months) => {
  const now = new Date()
  const at = new Date(now.getFullYear(), now.getMonth() + months, 5)
  const two = (part) => String(part).padStart(2, '0')
  return {
    text: `${at.getFullYear()}-${two(at.getMonth() + 1)}-05`,
    month: at.toLocaleString('en', { month: 'long', year: 'numeric' }),
    day: `5 ${at.toLocaleString('en', { month: 'long', year: 'numeric' })}`,
  }
}
const FAR = later(14)
const FILES = {
  'Garden/Plan.md': ['# Plan', '', 'One two three four five', 'six seven eight nine ten.', ''].join('\n'),
  'Garden/All.md': [
    '# All of it',
    '',
    '![[Report.pdf#height=300]]',
    '',
    '![[dot.png|40]]',
    '',
    '```mermaid',
    'flowchart LR',
    '  Seed --> Plant',
    '```',
    '',
    'The sum is $a^2 + b^2$.',
    '',
  ].join('\n'),
  'Days/Trip.md': `---\ndate: ${FAR.text}\n---\n# Trip\n`,
  'Days/Loose.md': '# Loose\n',
  'Diary.base': 'filters: file.inFolder("Days")\nviews:\n  - type: spacelink-calendar\n    name: Days\n    dateProperty: note.date\n',
  'Report.pdf': PDF,
  'dot.png': PICTURE,
  'look.css': '.statusbar { background: rgb(12, 90, 40) !important; }\n',
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' }

/** The app on a page of some program that is no SpaceLink server. `health` answers for `/api/health`. */
async function elsewhere(health) {
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname))
    if (path === '/api/health') return health(response)
    readFile(join(DIST, path === '/' ? 'index.html' : path)).then(
      (body) => response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? (path === '/' ? 'text/html' : 'application/octet-stream') }).end(body),
      () => response.writeHead(404).end(),
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => (server.closeAllConnections(), server.close()) }
}

const problems = []

async function walk(browser, { name, width, height, touch, theme }) {
  console.log(`== 38. first visit and the shell — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-first-e2e-'))
  const folder = join(scratch, 'Notes')
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  const contexts = []
  let server
  try {
    for (const [path, content] of Object.entries(FILES)) {
      await mkdir(dirname(join(folder, path)), { recursive: true })
      await writeFile(join(folder, path), content)
    }
    server = spawnServer(['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', '0', '--dist', DIST, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`

    /** A browser that was never here. `expected` is an error of the console that belongs to the step. */
    const newBrowser = async ({ expected, ...options } = {}) => {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch, ...options })
      contexts.push(context)
      context.setDefaultTimeout(15_000)
      context.on('page', (page) => {
        page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
        page.on('console', (message) => {
          if (message.type() === 'error' && !expected?.test(message.text())) problems.push(`[${name}] CONSOLE: ${message.text()} ${message.location().url}`)
        })
      })
      return context
    }
    const shoot = async (page, what) => {
      if (!SHOTS) return
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme })
        await page.waitForTimeout(250)
        await page.screenshot({ path: join(SHOTS, `${name}-${what}-${scheme}.png`) })
      }
      await page.emulateMedia({ colorScheme: theme })
    }
    const press = (target) => (touch ? target.tap() : target.click())
    const first = (page) => page.getByRole('dialog', { name: 'Open the notes on this server' })
    const typing = (page) => page.locator('.palette [role="combobox"]')
    const vault = (page) => page.locator('.statusbar button').first()
    const eventually = async (check, what) => {
      const deadline = Date.now() + 15_000
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    const run = async (page, label) => {
      await page.keyboard.press('Control+Shift+P')
      await typing(page).fill(label)
      await press(page.getByRole('option', { name: label }).first())
    }
    const open = async (page, path) => {
      await page.keyboard.press('Control+o')
      const shown = path.replace(/\.md$/, '')
      await typing(page).fill(shown)
      await press(page.getByRole('option', { name: new RegExp(shown) }).first())
      await typing(page).waitFor({ state: 'detached' })
    }
    const mode = (page, which) => press(page.locator(`[aria-label="${which} view"]`).first())
    const mustBeTouchable = async (within) => {
      if (!touch) return
      // It grows a little as it opens.
      await within.page().waitForTimeout(300)
      const low = await within.locator('button:visible, input:visible').evaluateAll((all) =>
        all.filter((one) => one.getBoundingClientRect().height < 40).map((one) => one.textContent || one.getAttribute('aria-label') || one.id),
      )
      must(low.length === 0, `too low to touch: ${JSON.stringify(low)}`)
    }

    /* ---- the first visit ------------------------------------------------------- */

    const context = await newBrowser({ permissions: ['clipboard-read', 'clipboard-write'] })
    const page = await context.newPage()

    await step(at('the first visit to one\'s own server asks to connect to it, and not the demo'), async () => {
      await page.goto(origin)
      await first(page).waitFor()
      const field = page.getByLabel('Server address')
      must((await field.inputValue()) === origin, `the address is ${await field.inputValue()}`)
      must(/No vault/.test(await vault(page).innerText()), `behind it is ${await vault(page).innerText()}`)
      must((await page.locator('.vault-picker-option').count()) === 0, 'the four ways are there as well')
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      await mustBeTouchable(first(page))
      await shoot(page, 'first')
    })

    await step(at('nothing behind the form can be used while there is no vault'), async () => {
      for (const keys of ['Control+n', 'Control+Shift+d', 'Control+,', 'Control+o', 'Control+Shift+P']) {
        await page.keyboard.press(keys)
        await page.waitForTimeout(150)
        const over = await page.locator('.palette, .modal').count()
        must(over === 0, `${keys} opened something`)
      }
      must((await page.locator('.cm-content').count()) === 0, 'there is a note to type in')
      const within = await page.evaluate(() => [...document.querySelectorAll('.app button, .app [tabindex]')].filter((one) => !one.closest('[inert], .vault-picker, .sidebar-scrim') && one.checkVisibility()).map((one) => one.textContent || one.className))
      must(within.length === 0, `these can be used: ${within}`)
    })

    await step(at('an address that is pasted takes the place of the one that is there'), async () => {
      const field = page.getByLabel('Server address')
      await page.evaluate(() => navigator.clipboard.writeText('http://nas.local:4899'))
      await press(field)
      await page.keyboard.press('End')
      await page.keyboard.press('Control+v')
      must((await field.inputValue()) === 'http://nas.local:4899', `the field holds ${await field.inputValue()}`)
      await field.fill(origin)
    })

    await step(at('the other ways are behind a button, and what was typed stays'), async () => {
      await press(page.getByRole('radio', { name: 'Access token' }))
      await page.getByLabel('Access token').fill(TOKEN)
      await press(page.getByRole('button', { name: 'Other ways to open notes' }))
      must((await page.locator('.vault-picker-option').count()) === 4, 'the four ways are not there')
      must((await page.getByLabel('Access token').inputValue()) === TOKEN, 'the token is gone')
      await shoot(page, 'ways')
      await page.getByLabel('Access token').press('Enter')
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await eventually(async () => /Notes/.test(await vault(page).innerText()), 'the notes were not opened')
    })

    await step(at('the second visit opens what was open'), async () => {
      await page.goto('about:blank')
      await page.goto(origin)
      await eventually(async () => /Notes/.test(await vault(page).innerText()), async () => `open is ${await vault(page).innerText()}`)
      must((await page.locator('.vault-picker').count()) === 0, 'it asked again')
    })

    await step(at('once it is signed out, the form is there again'), async () => {
      const guest = await (await newBrowser()).newPage()
      await guest.goto(origin)
      await first(guest).waitFor()
      await press(guest.getByRole('radio', { name: 'Access token' }))
      await guest.getByLabel('Access token').fill(TOKEN)
      await guest.getByLabel('Access token').press('Enter')
      await eventually(async () => /Notes/.test(await vault(guest).innerText()), 'the notes were not opened')
      await press(vault(guest))
      await press(guest.locator('.vault-picker-option[data-choice="remote"]'))
      await press(guest.getByRole('button', { name: 'Forget this server' }))
      await guest.waitForTimeout(300)
      await guest.reload()
      await first(guest).waitFor()
      must(/No vault/.test(await vault(guest).innerText()), `behind it is ${await vault(guest).innerText()}`)
      await guest.context().close()
    })

    await step(at('the demo is a way out, and is then what is open the next time'), async () => {
      const guest = await (await newBrowser()).newPage()
      await guest.goto(origin)
      await press(first(guest).getByRole('button', { name: 'Look at the demo' }))
      await guest.locator('.vault-picker').waitFor({ state: 'detached' })
      must(/demo/i.test(await vault(guest).innerText()), `open is ${await vault(guest).innerText()}`)
      await guest.goto('about:blank')
      await guest.goto(origin)
      await eventually(async () => /demo/i.test(await vault(guest).innerText()), 'the demo was not opened again')
      must((await guest.locator('.vault-picker').count()) === 0, 'it asked again')
      await guest.context().close()
    })

    await step(at('a link that brings a text waits for the notes to be opened, and brings all of it'), async () => {
      const guest = await (await newBrowser()).newPage()
      await guest.goto(`${origin}/#/new?name=Idea&text=Half%20an%20idea`)
      await first(guest).waitFor()
      await press(guest.getByRole('radio', { name: 'Access token' }))
      await guest.getByLabel('Access token').fill(TOKEN)
      await guest.getByLabel('Access token').press('Enter')
      const dialog = guest.locator('.modal')
      await dialog.getByRole('button', { name: 'Save', exact: true }).waitFor()
      await press(dialog.getByRole('button', { name: 'Save', exact: true }))
      await eventually(async () => (await readdir(folder)).includes('Idea.md'), 'the note was not saved')
      must((await onDisk('Idea.md')).includes('Half an idea'), `it holds ${await onDisk('Idea.md')}`)
      // The page first: it asks for a note it hears of, and one that is gone by then is an error in its console.
      await guest.context().close()
      await rm(join(folder, 'Idea.md'))
    })

    await step(at('a page of another program opens the demo: one that has no such address, and one that never answers'), async () => {
      const took = []
      for (const health of [(response) => response.writeHead(404).end(), () => undefined]) {
        const other = await elsewhere(health)
        // The browser itself writes down a 404, whatever the page does with it.
        const guest = await (await newBrowser({ expected: /status of 404/ })).newPage()
        try {
          const start = Date.now()
          await guest.goto(other.url)
          await eventually(async () => /demo/i.test(await vault(guest).innerText().catch(() => '')), 'the demo was not opened')
          took.push(Date.now() - start)
          must((await guest.locator('.vault-picker, .toast').count()) === 0, 'it said something')
        } finally {
          await guest.context().close()
          other.close()
        }
      }
      return `after ${took.join(' and ')} ms`
    })

    await step(at('when the demo cannot be fetched it says so, and it can be tried again'), async () => {
      const other = await elsewhere((response) => response.writeHead(404).end())
      const lost = await newBrowser({ serviceWorkers: 'block', expected: /status of 404|ERR_FAILED|dynamically imported module|demoVault/ })
      const guest = await lost.newPage()
      let isAway = true
      let refused = 0
      await guest.route(/\/demoVault-[^/]*\.js(\?.*)?$/, (route) => {
        refused += isAway ? 1 : 0
        // A browser from before autumn 2026 does not ask again for an address that failed, only for another one.
        const isForgotten = route.request().url().includes('?')
        return isAway || !isForgotten ? route.abort() : route.continue()
      })
      try {
        await guest.goto(other.url)
        await guest.getByText('The demo could not be loaded. Check the connection and try again, or reload the app.').first().waitFor()
        must(refused > 0, 'it was not asked for')
        const again = guest.getByRole('button', { name: 'Try again' })
        const demo = guest.getByRole('button', { name: /demo/i })
        await again.or(demo).first().waitFor()
        await shoot(guest, 'no-demo')
        isAway = false
        if (await again.count()) await press(again.first())
        await press(demo.first())
        await eventually(async () => /demo/i.test(await vault(guest).innerText().catch(() => '')), 'the demo was not opened')
      } finally {
        await lost.close()
        other.close()
      }
    })

    /* ---- the shell -------------------------------------------------------------- */

    await step(at('what is typed while the palette is being fetched stands in it, in order'), async () => {
      const slow = await newBrowser({ serviceWorkers: 'block' })
      const guest = await slow.newPage()
      let letIn
      const there = new Promise((resolve) => (letIn = resolve))
      let asked = 0
      await guest.route(/\/CommandPalette-[^/]*\.js$/, async (route) => {
        asked += 1
        await there
        await route.continue()
      })
      await guest.goto(origin)
      await press(first(guest).getByRole('button', { name: 'Look at the demo' }))
      await guest.locator('.vault-picker').waitFor({ state: 'detached' })
      await guest.keyboard.press('Control+Shift+P')
      await guest.keyboard.type('spltx')
      await guest.keyboard.press('Backspace')
      must(asked > 0 && (await typing(guest).count()) === 0, 'the palette was there already')
      letIn()
      const field = typing(guest)
      await field.waitFor()
      await eventually(async () => (await field.inputValue()).endsWith('splt'), async () => `it holds ${await field.inputValue()}`)
      await guest.keyboard.type(' v')
      must((await field.inputValue()).endsWith('splt v'), `it goes on as ${await field.inputValue()}`)
      await slow.close()
    })

    await step(at('what is typed while a dialog is being fetched does not go into the note'), async () => {
      const slow = await newBrowser({ serviceWorkers: 'block' })
      const guest = await slow.newPage()
      const held = []
      await guest.route(/\/(SettingsModal|InsertTemplate|Modal)[^/]*\.js$/, (route) => void held.push(route))
      await guest.goto(`${origin}/#token=${encodeURIComponent(TOKEN)}`)
      await eventually(async () => /Notes/.test(await vault(guest).innerText()), 'the notes were not opened')
      await open(guest, 'Plan.md')
      await press(guest.locator('.cm-line', { hasText: 'One two' }))
      await guest.keyboard.press('Control+,')
      await guest.waitForTimeout(100)
      await guest.keyboard.type('lost words')
      must((await guest.getByRole('dialog', { name: 'Settings' }).count()) === 0, 'the settings were there already')
      for (const route of held) await route.continue()
      await guest.unroute(/\/(SettingsModal|InsertTemplate|Modal)[^/]*\.js$/)
      await guest.getByRole('dialog', { name: 'Settings' }).waitFor()
      await guest.keyboard.press('Escape')
      await guest.waitForTimeout(1500)
      must((await onDisk('Garden/Plan.md')) === FILES['Garden/Plan.md'], `the note holds ${await onDisk('Garden/Plan.md')}`)
      await slow.close()
    })

    await step(at('a question from the palette has the focus in its field'), async () => {
      await open(page, 'Loose.md')
      await run(page, 'Rename current note')
      await page.locator('.dialog-input').waitFor()
      await page.waitForTimeout(200)
      must(await page.locator('.dialog-input').evaluate((one) => one === document.activeElement && one.selectionEnd > one.selectionStart), 'the focus is elsewhere, or the name is not selected')
      await page.keyboard.press('Escape')
    })

    await step(at('two windows do not undo each other\'s settings'), async () => {
      const other = await context.newPage()
      await other.goto(origin)
      await eventually(async () => /Notes/.test(await vault(other).innerText()), 'the notes were not opened')
      const kept = (which) => other.evaluate((name) => JSON.parse(localStorage['spacelink.settings'] ?? '{}')[name], which)
      await run(page, 'Toggle line numbers')
      await eventually(async () => (await kept('showLineNumbers')) === true, 'not kept')
      await run(other, 'Increase font size')
      await eventually(async () => (await kept('fontSize')) === 17, 'not kept')
      must((await kept('showLineNumbers')) === true, 'the other window took the line numbers back')
      await run(page, 'Toggle line numbers')
      await run(page, 'Decrease font size')
      must((await kept('fontSize')) === 16 && (await kept('showLineNumbers')) === false, 'this window took something back')
      await other.close()
    })

    await step(at('all panels of the right sidebar can be reached at 220 px'), async () => {
      await open(page, 'Plan.md')
      const tabs = page.getByRole('tablist', { name: 'Note panels' })
      if (!(await tabs.isVisible())) await run(page, 'Toggle right sidebar')
      const handle = page.getByRole('separator', { name: 'Resize right sidebar' })
      if (touch) {
        // There is no handle on a phone: the width is the one saved on the desktop.
        await page.evaluate(() => (document.querySelector('.right-sidebar').style.width = '220px'))
      } else {
        await handle.focus()
        await page.keyboard.press('End')
      }
      await eventually(async () => (await page.locator('.right-sidebar').boundingBox()).width <= 221, 'it is wider')
      const chosen = () => tabs.getByRole('tab', { selected: true })
      const isInSight = async () => {
        const [tab, strip] = await Promise.all([chosen().boundingBox(), page.locator('.right-sidebar-strip').boundingBox()])
        must(tab && tab.x >= strip.x - 1 && tab.x + tab.width <= strip.x + strip.width + 1, `"${await chosen().innerText()}" is cut off: ${JSON.stringify([tab, strip])}`)
      }
      // Those without room go behind the button a moment after the width has changed.
      const isTidy = () =>
        page.locator('.right-sidebar-strip').evaluate((strip) =>
          [...strip.querySelectorAll('button')].filter((one) => one.checkVisibility({ visibilityProperty: true })).reduce((sum, one) => sum + one.offsetWidth, 0) <= strip.offsetWidth,
        )
      await eventually(isTidy, 'the tabs have no room')
      const more = page.getByRole('button', { name: /more panels?$/ })
      const all = [...(await tabs.getByRole('tab').allInnerTexts())]
      await press(more)
      const menu = page.getByRole('menu', { name: 'More panels' })
      all.push(...(await menu.getByRole('menuitem').allInnerTexts()))
      must(all.length >= 6, `there are ${all}`)
      await mustBeTouchable(menu)
      await mustBeTouchable(page.locator('.right-sidebar-strip'))
      await shoot(page, 'sidebar-menu')
      await page.keyboard.press('Escape')
      for (const label of all) {
        const tab = tabs.getByRole('tab', { name: label, exact: true })
        if (await tab.isVisible()) await press(tab)
        else {
          await press(more)
          await press(menu.getByRole('menuitem', { name: label, exact: true }))
        }
        must((await chosen().innerText()) === label, `${label} is not the chosen one`)
        await page.waitForTimeout(80)
        await isInSight()
      }
      await shoot(page, 'sidebar')
      if (!touch) {
        await tabs.getByRole('tab', { selected: true }).focus()
        const walked = new Set()
        for (let steps = 0; steps < all.length; steps += 1) {
          await page.keyboard.press('ArrowRight')
          walked.add(await page.evaluate(() => document.activeElement.textContent))
          await isInSight()
        }
        must(walked.size === all.length, `the arrows go to ${[...walked]}`)
      }
      const count = all.length
      await run(page, 'Toggle right sidebar')
      return `${count} panels: ${all.join(', ')}`
    })

    await step(at('the status bar counts the words that are selected, in several places too'), async () => {
      await mode(page, 'Edit')
      const line = page.locator('.cm-line', { hasText: 'One two three' })
      await press(line)
      await page.keyboard.press('Home')
      await page.keyboard.press('Shift+End')
      await page.locator('.statusbar').getByText('5 of 11 words').waitFor()
      await shoot(page, 'selected')
      // CodeMirror's own colour for it is opaque and pale: nothing can be read on it in the dark.
      const behind = await page.locator('.cm-selectionBackground').first().evaluate((one) => getComputedStyle(one).backgroundColor)
      must(/^rgba\(.*0\.\d+\)$/.test(behind), `what is selected stands on ${behind}`)
      if (!touch) {
        const words = page.locator('.cm-line', { hasText: 'six seven' })
        await line.dblclick({ position: { x: 5, y: 8 } })
        await page.keyboard.down('Control')
        await words.dblclick({ position: { x: 5, y: 8 } })
        await page.keyboard.up('Control')
        await page.locator('.statusbar').getByText('2 of 11 words').waitFor()
      }
      // By a key: a second tap so soon after the first one would select a word.
      await page.keyboard.press('Escape')
      await page.keyboard.press('ArrowRight')
      await page.locator('.statusbar').getByText(/ of 11 words/).waitFor({ state: 'detached' })
      must((await onDisk('Garden/Plan.md')) === FILES['Garden/Plan.md'], 'the note was changed')
    })

    await step(at('the new settings are there, and do what they say'), async () => {
      await run(page, 'Open settings')
      const settings = page.getByRole('dialog', { name: 'Settings' })
      await settings.getByLabel('How a note opens').selectOption('preview')
      await settings.getByLabel('Where new notes go').selectOption('beside')
      await settings.getByLabel('Where attachments go').selectOption('under')
      await press(settings.getByLabel('Keep single line breaks'))
      for (const label of ['Paste as Markdown', 'Vim keys']) must(await settings.getByRole('checkbox', { name: label }).isVisible(), `there is no row for ${label}`)
      await settings.getByLabel('How a note opens').scrollIntoViewIfNeeded()
      await shoot(page, 'settings')
      await settings.getByLabel('Where attachments go').scrollIntoViewIfNeeded()
      await shoot(page, 'settings-notes')
      const squeezed = await settings.locator('.settings-row-label').evaluateAll((all) =>
        all.map((one) => [one.firstElementChild.textContent, Math.round(one.getBoundingClientRect().width)]).filter(([, wide]) => wide < 90),
      )
      must(squeezed.length === 0, `there is no room for the words: ${JSON.stringify(squeezed)}`)
      await press(settings.getByRole('button', { name: 'Done', exact: true }))
      const before = new Set(await readdir(join(folder, 'Garden')))
      await run(page, 'New note')
      await eventually(async () => (await readdir(join(folder, 'Garden'))).some((one) => !before.has(one)), 'the new note is not beside the one in front')
      await open(page, 'Loose.md')
      await open(page, 'Plan.md')
      await open(page, 'All.md')
      await page.locator('.markdown-preview').waitFor()
    })

    await step(at('a single line break stays one when reading'), async () => {
      await open(page, 'Plan.md')
      await mode(page, 'Preview')
      const text = await page.locator('.markdown-preview p', { hasText: 'One two' }).innerText()
      must(text === 'One two three four five\nsix seven eight nine ten.', `it reads ${JSON.stringify(text)}`)
    })

    await step(at('an empty month says so, and where the next thing is'), async () => {
      if (!(await page.locator('.nav-file-title', { hasText: 'Diary' }).isVisible())) await press(page.locator('.ribbon').getByRole('button', { name: 'Files' }))
      await press(page.locator('.nav-file-title', { hasText: 'Diary' }))
      await page.locator('.base-calendar').waitFor()
      await page.waitForTimeout(400)
      const now = new Date().toLocaleString('en', { month: 'long', year: 'numeric' })
      await page.getByText(`Nothing in ${now}.`).waitFor()
      must(await page.getByRole('button', { name: '1 file has no date' }).isVisible(), 'it does not say that one has no date')
      const go = page.getByRole('button', { name: `Next with something: ${FAR.day}` })
      if (touch) must((await go.boundingBox()).height >= 40, 'too low to touch')
      await shoot(page, 'calendar')
      await press(go)
      await page.getByRole('grid', { name: FAR.month }).waitFor()
      must((await page.getByText(/^Nothing in/).count()) === 0, 'it still says that nothing is there')
    })

    /* ---- the policy -------------------------------------------------------------- */

    await step(at('a script that gets into the page does not run, and nothing of the app is held back'), async () => {
      const policy = (await fetch(origin)).headers.get('content-security-policy')
      for (const part of ["frame-ancestors 'self'", "script-src 'self'", "worker-src 'self'", "object-src 'none'", "base-uri 'none'"]) {
        must(policy?.split('; ').includes(part), `the policy is ${policy}`)
      }
      // The script below is refused on purpose, and the browser says so.
      const safe = await newBrowser({ expected: /Content Security Policy/ })
      await safe.addInitScript(() => {
        window.held = []
        document.addEventListener('securitypolicyviolation', (event) => window.held.push(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}`))
      })
      const guest = await safe.newPage()
      await guest.goto(`${origin}/#token=${encodeURIComponent(TOKEN)}`)
      await eventually(async () => /Notes/.test(await vault(guest).innerText()), 'the notes were not opened')
      await open(guest, 'All.md')
      await mode(guest, 'Preview')
      const note = guest.locator('.markdown-preview')
      await note.locator('.diagram img').waitFor()
      await note.locator('.katex').first().waitFor()
      await eventually(
        () => note.locator('img').evaluateAll((all) => all.length >= 2 && all.every((one) => one.complete && one.naturalWidth > 0)),
        'a picture is not shown',
      )
      const frame = note.locator('iframe')
      if (await guest.evaluate(() => navigator.pdfViewerEnabled)) {
        await frame.scrollIntoViewIfNeeded()
        must(/^blob:/.test(await frame.getAttribute('src')), 'the PDF is not in its frame')
        await guest.waitForTimeout(800)
      }
      await shoot(guest, 'policy')
      const isWorking = await guest.evaluate(async () => (await navigator.serviceWorker.ready).active?.state)
      must(/^activat/.test(isWorking ?? ''), `the service worker is ${isWorking}`)
      const held = await guest.evaluate(() => window.held)
      must(held.length === 0, `held back: ${held}`)

      const ran = await guest.evaluate(async () => {
        const add = (script) => document.head.append(Object.assign(document.createElement('script'), script))
        add({ textContent: 'window.ran = "a script in the page"' })
        add({ src: URL.createObjectURL(new Blob(['window.ran = "a script from memory"'])) })
        const base = Object.assign(document.createElement('base'), { href: 'https://example.org/' })
        document.head.append(base)
        const plugin = Object.assign(document.createElement('object'), { data: 'data:text/html,<script>parent.ran = "a plugin"</script>' })
        document.body.append(plugin)
        const picture = document.createElement('div')
        picture.innerHTML = '<img src="data:," onerror="window.ran = \'a handler\'">'
        document.body.append(picture)
        await new Promise((resolve) => setTimeout(resolve, 600))
        const at = document.baseURI
        ;[base, plugin, picture].forEach((one) => one.remove())
        return { ran: window.ran ?? null, base: at, held: window.held.map((one) => one.split(' ')[0]) }
      })
      must(ran.ran === null, `${ran.ran} ran`)
      must(ran.base.startsWith(origin), `addresses go from ${ran.base}`)
      must(ran.held.length >= 5, `only these were held back: ${ran.held}`)
      return `5 tries, held back by ${[...new Set(ran.held)].join(', ')}`
    })

    await step(at('a look of one\'s own is worn'), async () => {
      await run(page, 'Open settings')
      const own = page.getByRole('region', { name: 'Your own look' })
      await own.getByLabel('Use a CSS file from this vault').selectOption('look.css')
      await press(own.getByRole('button', { name: 'Use it' }))
      const colour = () => page.locator('.statusbar').evaluate((one) => getComputedStyle(one).backgroundColor)
      await eventually(async () => (await colour()) === 'rgb(12, 90, 40)', async () => `the bar is ${await colour()}`)
      await page.keyboard.press('Escape')
    })
  } finally {
    for (const context of contexts) await context.close().catch(() => {})
    if (server) {
      const gone = new Promise((resolve) => server.once('exit', resolve))
      server.kill('SIGTERM')
      await gone
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  if (SHOTS) await mkdir(SHOTS, { recursive: true })
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false, theme: 'light' })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true, theme: 'dark' })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'first-visit') > 0 ? 1 : 0
