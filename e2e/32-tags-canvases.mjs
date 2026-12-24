/**
 * Another name for a tag in hundreds of notes, and the links in canvases.
 *
 * A rename touches what somebody wrote, so the files are read from the disk
 * afterwards, letter by letter: `#work` and `#work/old` have the new name,
 * `#workshop` and what is in code have theirs, and Undo gives every file back.
 *
 * Who does it is Rina, with a key of her own: she may not change `Work`, and is
 * not to find out that there is a folder `Private`. A note and a canvas in there
 * have the tag and the link too. She is asked for less than there is, and nothing
 * she is sent says why.
 *
 * Three walks, as in `22-finding.mjs`: mouse, keyboard, and touch on a phone.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const TOKEN = 'e2e-token-'.padEnd(48, 'x')
/** A folder to put pictures of the screens in, for whoever wants to look at them. */
const SHOTS = process.env.SPACELINK_E2E_SHOTS

const MANY = 200
const many = (n, tag = 'work') =>
  `---\n# mine\ntags: [${tag}, other]\n---\nNote ${n}, #${tag}/old and #workshop.\n\n\`#work\` stays.\n`
const LOCKED = '# Orders\n\nTwelve chairs. #work\n'
const HIDDEN_NOTE = '# Zebra\n\nThe okapi earns 4000. #work See [[Plan]].\n'
const BASE = '# by hand\nviews:\n  - type: table\n    name: All\n    filters:\n      and:\n        - file.hasTag("work")\n'

const text = (id, x, y, words) => ({ id, type: 'text', text: words, x, y, width: 260, height: 100 })
const canvas = (...nodes) => JSON.stringify({ nodes, edges: [] }, null, '\t')
const BOARD = canvas(
  { id: 'shown', type: 'file', file: 'Plan.md', x: 0, y: 0, width: 400, height: 300 },
  text('near', 460, 0, 'Look at [[Home]] first'),
  text('far', 30_000, 9000, 'Ask Budi about [[Plan#Risks|the plan]]'),
)
const FIXED = canvas(text('fixed', 0, 0, 'The old [[Plan]]'))
const SECRET = canvas(text('secret', 0, 0, 'okapi [[Plan]]'))
/** Words that are nowhere but in the hidden folder. */
const HIDDEN = /private|zebra|okapi/i

const problems = []

async function walk(browser, { name, width, height, by, theme }) {
  console.log(`== 32. tags and canvases — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const touch = by === 'touch'
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-tags-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const onDisk = (file) => readFile(join(folder, file), 'utf8')
  let server
  let context
  try {
    for (const dir of ['Many', 'Work', 'Private']) await mkdir(join(folder, dir), { recursive: true })
    for (let n = 0; n < MANY; n += 1) await writeFile(join(folder, 'Many', `${n}.md`), many(n))
    const files = {
      'Home.md': '# Home\n\nStart with [[Plan]].\n',
      'Plan.md': '# Plan\n\nThe shop opens in May.\n\n## Risks\n\nIt could rain.\n',
      'Tagged.base': BASE,
      'Board.canvas': BOARD,
      'Work/Orders.md': LOCKED,
      'Work/Fixed.canvas': FIXED,
      'Private/Zebra.md': HIDDEN_NOTE,
      'Private/Secret.canvas': SECRET,
    }
    for (const [file, words] of Object.entries(files)) await writeFile(join(folder, file), words)
    const made = await runCli([...where, '--vault', folder, '--add-person', 'Rina', '--access', 'write', '--access', 'Work=read', '--access', 'Private=none'])
    must(made.code === 0, `no key: ${made.err}`)
    const rina = /\bslk_[\w-]{43}(?![\w-])/.exec(made.out)[0]

    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'],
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
    page.on('request', (request) => {
      if (/^(https?|wss?):/.test(request.url()) && !request.url().startsWith(origin)) problems.push(`[${name}] a request to another host: ${request.url()}`)
    })
    /** Every answer Rina got, to look for what should not be in one. */
    const answers = []
    page.on('response', (response) => {
      const url = response.url()
      if (!url.startsWith(`${origin}/api/`) || url.includes('/api/events')) return
      const givenUp = new Promise((done) => setTimeout(done, 10_000, ''))
      answers.push(Promise.race([response.text().catch(() => ''), givenUp]).then((body) => `${url}\n${body}`))
    })
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })

    const shot = async (what) => {
      if (!SHOTS) return
      await page.waitForTimeout(400)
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
    const press = async (what) => {
      await what.waitFor()
      if (by === 'touch') return what.tap()
      if (by === 'mouse') return what.click()
      // With the keyboard it is reached with Tab, or it does not count.
      for (const key of ['Tab', 'Shift+Tab']) {
        for (let i = 0; i < 90; i += 1) {
          if (await what.evaluate((element) => element === document.activeElement)) return page.keyboard.press('Enter')
          if (await page.evaluate(() => document.activeElement?.closest('.cm-editor') !== null)) await page.keyboard.press('Escape')
          await page.keyboard.press(key)
        }
      }
      throw new Error(`Tab does not reach ${what}`)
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
    const panel = async (label) => {
      const shown = page.locator('.sidebar:visible .sidebar-title').first()
      if ((await shown.count()) && (await shown.textContent()) === label) return
      await press(page.getByRole('button', { name: label, exact: true }))
      await page.locator('.sidebar-title', { hasText: label }).waitFor()
    }
    const fits = async (what, small) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `${what}: the page is ${wide}px wider than the screen`)
      if (!touch) return
      const found = await page.locator(small).evaluateAll((all) =>
        all
          .map((one) => ({ box: one.getBoundingClientRect(), name: one.getAttribute('aria-label') ?? one.textContent }))
          .filter(({ box }) => box.height < 39.5 || box.width < 39.5 || box.right > window.innerWidth + 0.5)
          .map(({ box, name: label }) => `${label} ${box.width}x${box.height}`),
      )
      must(found.length === 0, `${what}: too small to touch, or beyond the edge: ${JSON.stringify(found)}`)
    }
    /** All notes on the disk have the name `tag`, but those in `other`. */
    const allHave = async (tag, other = {}) => {
      for (let n = 0; n < MANY; n += 1) {
        const [found, wanted] = [await onDisk(`Many/${n}.md`), other[n] ?? many(n, tag)]
        must(found === wanted, `Many/${n}.md holds ${JSON.stringify(found)}`)
      }
    }
    const tags = page.getByRole('tree', { name: 'Tags' })
    const tagRow = (tag) => tags.locator('.tag-tree-item', { has: page.getByRole('button', { name: `More for #${tag}`, exact: true, includeHidden: true }) })
    const dialog = page.locator('.modal')

    await step(at('a person connects who may not change everything'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(rina)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await page.keyboard.press('Escape')
    })

    /** From the list of tags to the first question. */
    const askFor = async (tag) => {
      await panel('Tags')
      const row = tagRow(tag)
      await row.waitFor()
      if (by === 'keys') {
        for (let i = 0; i < 60 && !(await row.evaluate((one) => one === document.activeElement)); i += 1) {
          await page.keyboard.press((await page.evaluate(() => document.activeElement?.getAttribute('role') === 'treeitem')) ? 'ArrowDown' : 'Tab')
        }
        await page.keyboard.press('Shift+F10')
      } else if (by === 'touch') await press(row.getByRole('button', { name: `More for #${tag}`, exact: true }))
      else await row.click({ button: 'right' })
      const item = page.getByRole('menuitem', { name: `Rename "${tag}" everywhere…` })
      await item.waitFor()
      await shot(`menu-${tag}`)
      if (by !== 'keys') return press(item)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
    }
    const answer = async (words) => {
      await dialog.getByRole('textbox').fill(words)
      if (by === 'keys') await page.keyboard.press('Enter')
      else await press(dialog.getByRole('button', { name: 'Rename' }))
    }

    await step(at(`a tag gets another name in ${MANY} notes, and what may not be changed is left`), async () => {
      await askFor('work')
      // A name that cannot be is asked for again, and what was typed is still there.
      await answer('in progress')
      await until(async () => (await dialog.textContent()).includes('This cannot be a tag.') || (await dialog.textContent()), 'why not')
      await until(async () => (await dialog.getByRole('textbox').inputValue()) === 'in progress', 'what was typed is gone')
      await shot('refused')
      await answer('project')
      await dialog.getByText(`Rename "#work" to "#project" in ${MANY + 1} notes?`).waitFor()
      const said = await dialog.textContent()
      must(said.includes('#work/old goes along.') && said.includes('You can read 1 of them but not change it.') && said.includes('1 base uses the name'), said)
      await fits('the question', '.modal .none')
      await shot('question')
      await press(dialog.getByRole('button', { name: 'Rename' }))
      const done = page.locator('.finding-notice [role="status"]', { hasText: /^Renamed/ })
      await done.waitFor({ timeout: 60_000 })
      must((await done.textContent()).startsWith(`Renamed in ${MANY} notes.`) && (await done.textContent()).includes('1 '), await done.textContent())
      await allHave('project')
      must((await onDisk('Tagged.base')) === BASE.replace('"work"', '"project"'), await onDisk('Tagged.base'))
      must((await onDisk('Work/Orders.md')) === LOCKED && (await onDisk('Private/Zebra.md')) === HIDDEN_NOTE, 'a note was changed that may not be')
      await fits('what came of it', '.finding-actions button:visible, .tag-tree-item:visible, .tag-tree-item .finding-more:visible')
      await shot('renamed')
      return (await done.textContent()).slice(0, 120)
    })

    await step(at('the notes that were left are shown'), async () => {
      await press(page.getByRole('button', { name: 'Show them', exact: true }))
      await until(async () => (await page.locator('.sidebar .search-input').first().inputValue()) === 'tag:work', 'the search')
      await page.locator('.sidebar', { hasText: 'Orders' }).waitFor()
    })

    await step(at('and Undo gives every file back, also where one was changed since'), async () => {
      const words = (note) => note.replace('Note 7', 'Another device was here')
      await writeFile(join(folder, 'Many', '7.md'), words(many(7, 'project')))
      await page.waitForTimeout(800)
      await panel('Tags')
      await press(page.getByRole('button', { name: 'Undo', exact: true }))
      const back = page.locator('.finding-notice [role="status"]', { hasText: /(is|are) back/ })
      await back.waitFor({ timeout: 60_000 })
      const said = await back.textContent()
      must(said.startsWith(`${MANY} are back.`), said)
      await allHave('work', { 7: words(many(7)) })
      must((await onDisk('Tagged.base')) === BASE, await onDisk('Tagged.base'))
      await shot('undone')
      await press(page.getByRole('button', { name: 'Dismiss', exact: true }))
    })

    /* -- canvases ------------------------------------------------------ */

    const backlinks = page.locator('.backlinks-panel')
    const showBacklinks = async (note) => {
      await pick('Control+p', note)
      await page.locator('.cm-content, .markdown-preview').first().waitFor()
      if (await backlinks.isVisible()) return
      await page.keyboard.press('Control+Alt+b')
      if (await backlinks.isVisible()) return
      await run('right sidebar')
      const tab = page.getByRole('tab', { name: 'Backlinks' })
      await tab.waitFor()
      if ((await tab.getAttribute('aria-selected')) !== 'true') await press(tab)
    }
    const cards = backlinks.getByTitle('Go to this card')
    const chosen = () => page.locator('.canvas-card.is-chosen').evaluateAll((all) => all.map((one) => one.getAttribute('data-node')))

    await step(at('the backlinks have the cards of canvases, and lead to one'), async () => {
      await showBacklinks('Plan')
      await cards.first().waitFor()
      const words = await cards.allTextContents()
      must(JSON.stringify(words) === JSON.stringify(['Shown on a card', 'Ask Budi about [[Plan#Risks|the plan]]', 'The old [[Plan]]']), JSON.stringify(words))
      const linked = backlinks.getByRole('button', { name: /^Linked mentions/ })
      await until(async () => /4$/.test((await linked.textContent()).trim()) || (await linked.textContent()), 'the number at the top')
      await cards.first().scrollIntoViewIfNeeded()
      await fits('the backlinks', '.backlink-context:visible, .backlink-group > .nav-item:visible')
      await shot('backlinks')
      await press(cards.nth(1))
      await until(async () => JSON.stringify(await chosen()) === '["far"]' || (await chosen()), 'the card that is chosen')
      const box = await page.locator('[data-node="far"]').boundingBox()
      must(box.x >= 0 && box.y >= 0 && box.x + box.width / 2 < width && box.y + box.height / 2 < height, `it is at ${JSON.stringify(box)}`)
      await shot('card')
    })

    await step(at('the graph shows canvases when it is asked to'), async () => {
      await run('Open graph view')
      const graph = page.locator('.pane .graph-view')
      await graph.waitFor()
      const label = () => graph.locator('canvas.graph-canvas').getAttribute('aria-label')
      const before = Number(/(\d+) nodes/.exec(await label())[1])
      const toggle = graph.getByLabel('Show canvases')
      if (by === 'touch') await toggle.tap()
      else {
        await toggle.focus()
        await page.keyboard.press('Space')
      }
      await until(async () => Number(/(\d+) nodes/.exec(await label())[1]) === before + 2 || (await label()), 'two canvases more')
      const spoken = await graph.getByRole('list', { name: 'Canvases in the graph' }).textContent()
      must(spoken === 'Canvas "Board", 2 linksCanvas "Fixed", 1 link', spoken)
      must((await graph.locator('.graph-legend').textContent()).includes('Canvas'), 'the legend does not say what a square is')
      await page.waitForTimeout(1500)
      await fits('the graph', '.graph-view .none')
      await shot('graph')
    })

    await step(at('a link in a card follows its note, where it may'), async () => {
      await showBacklinks('Plan')
      await run('Rename current note')
      const field = page.locator('.modal input, .tree-rename-input, input.is-renaming').first()
      await field.waitFor()
      await field.fill('Blueprint')
      await page.keyboard.press('Enter')
      const wanted = BOARD.replace('Plan.md', 'Blueprint.md').replace('[[Plan#Risks', '[[Blueprint#Risks')
      await until(async () => (await onDisk('Board.canvas')) === wanted || (await onDisk('Board.canvas')), 'the canvas')
      must((await onDisk('Work/Fixed.canvas')) === FIXED && (await onDisk('Private/Secret.canvas')) === SECRET, 'a canvas was changed that may not be')
      await page.getByText(/not allowed to change still show/).first().waitFor()
      await shot('followed')
      return (await page.getByText(/not allowed to change still show/).first().textContent()).slice(0, 120)
    })

    await step(at('nothing Rina was sent names the hidden folder'), async () => {
      for (const one of await Promise.all(answers)) must(!HIDDEN.test(one), `an answer says ${HIDDEN.exec(one)?.[0]}: ${one.slice(0, 160)}`)
      const seen = await page.locator('body').innerText()
      must(!HIDDEN.test(seen), `the page says ${HIDDEN.exec(seen)?.[0]}`)
      return `${answers.length} answers`
    })
  } finally {
    await context?.close()
    if (server && server.exitCode === null && server.signalCode === null) {
      const ended = new Promise((done) => server.once('exit', done))
      server.kill()
      await ended
    }
    await rm(scratch, { recursive: true, force: true })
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
process.exit(report(problems, 'tags and canvases') ? 1 : 0)
