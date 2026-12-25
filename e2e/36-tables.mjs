/**
 * Tables that are written in as they are drawn.
 *
 * What counts is that a table can be made and filled by keyboard alone and by
 * finger alone, that only the letters of the cell change in the file, and that
 * what another device or a program writes into the note while a cell is written
 * in is neither lost nor written over. The files are read from the disk with
 * `fs`, to the letter.
 *
 * The whole of it runs in Chromium: on a desktop, light, and on a screen as wide
 * as a phone with a finger, dark. A shorter walk runs in Firefox and WebKit
 * where they are installed. `08-sync-server.mjs` says why the server picks its
 * own port.
 */
import { mkdir, readdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { hasEngine, launchEngine, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

/** The first line in which two texts are not the same. */
const firstOther = (now, wanted) => {
  const [is, should] = [now.split('\n'), wanted.split('\n')]
  const at = [...is, ...should].findIndex((_, i) => is[i] !== should[i])
  return `line ${at + 1} of the file is ${JSON.stringify(is[at])} and not ${JSON.stringify(should[at])}`
}

const TASKS = `# Tasks

Words above.

| Task | Who | Hours |
| :--- | --- | ----: |
| Paint the wall | [[Ada]] | 10 |
| Sand | Bo | 9 |
| Oil | | 100 |

Words below.
`
const WIDE = `| ${Array.from({ length: 12 }, (_, i) => `Column number ${i + 1}`).join(' | ')} |\n|${' --- |'.repeat(12)}\n${Array.from({ length: 4 }, (_, r) => `| ${Array.from({ length: 12 }, (_, i) => `cell ${r + 1}.${i + 1}`).join(' | ')} |`).join('\n')}\n\nend\n`
const LARGE = `Large.\n\n| n | word | note |\n| --- | --- | --- |\n${Array.from({ length: 1000 }, (_, i) => `| ${i} | word ${i} | some more words **${i}** |`).join('\n')}\n\nend\n`
const RIGHT = '| الاسم | العدد |\n| --- | --- |\n| أحمد | 1 |\n'
const OTHERS = 'Others.\n\n- item\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n\n> | c | d |\n> | --- | --- |\n> | 3 | 4 |\n\n| e |\n| --- |\n| 5 | 6 |\n\n| f | g |\n| --- | --- |\n| `x\\|y` | [[Ada\\|her]] %%not for all%% |\n'

const problems = []

/** The editor on the page, as the page itself knows it. */
const inEditor = (page, run, arg) =>
  page.evaluate(([source, value]) => {
    const view = document.querySelector('.pane.is-active .cm-content, .cm-content').cmTile.root.view
    return new Function('view', 'value', `return (${source})(view, value)`)(view, value)
  }, [run.toString(), arg])

async function walk({ name, engine = 'chromium', width, height, touch = false, theme = 'light', isShort = false }) {
  console.log(`== 36. tables — ${name}, ${width} px, ${theme} ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-tables-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  const browser = await launchEngine(engine)
  let server
  try {
    await mkdir(folder, { recursive: true })
    const files = { 'Tasks.md': TASKS, 'Wide.md': WIDE, 'Large.md': LARGE, 'Right.md': RIGHT, 'Others.md': OTHERS, 'Ada.md': '# Ada\n', 'Empty.md': '', 'Fingers.md': '', 'Shared.md': TASKS, 'Drag.md': TASKS, 'Both.md': TASKS }
    for (const [path, text] of Object.entries(files)) await writeFile(join(folder, path), text)
    const given = await runCli([...where, '--vault', folder, '--add-person', 'Rina', '--access', 'read'])
    const reader = /\bslk_[\w-]{43}(?![\w-])/.exec(given.out)?.[0]
    must(reader, `no key for a reader: ${given.err}`)
    server = spawnServer(['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'], { stdio: ['pipe', 'pipe', 'inherit'] })
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`

    const device = async (token) => {
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: theme,
        hasTouch: touch,
        ...(touch && engine !== 'firefox' && { isMobile: true }),
        ...(engine === 'chromium' && { permissions: ['clipboard-read', 'clipboard-write'] }),
      })
      context.setDefaultTimeout(15_000)
      await context.addInitScript(() => {
        if (localStorage.getItem('spacelink.settings') === null) localStorage.setItem('spacelink.settings', JSON.stringify({ pasteAsMarkdown: true }))
      })
      const page = await context.newPage()
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      // Two devices that write one note at once: that is what 409 is for.
      page.on('console', (message) => message.type() === 'error' && !/status of 409/.test(message.text()) && problems.push(`[${name}] CONSOLE: ${message.text()}`))
      page.on('request', (request) => {
        if (/^https?:/.test(request.url()) && !request.url().startsWith(origin)) problems.push(`[${name}] ASKED OUTSIDE: ${request.url()}`)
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

    const press = (target) => (touch ? target.tap() : target.click())
    const eventually = async (check, what) => {
      const deadline = Date.now() + 15_000
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await page.waitForTimeout(80)
      }
    }
    const option = async (label) => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette input, [role="combobox"]').first()
      await field.waitFor()
      await field.fill(label)
      return page.getByRole('option', { name: label }).first()
    }
    const run = async (label) => {
      await press(await option(label))
      await page.locator('.palette').waitFor({ state: 'detached' })
    }
    const open = async (note, which = 'Edit') => {
      await page.keyboard.press('Control+o')
      const field = page.locator('.palette input, [role="combobox"]').first()
      await field.waitFor()
      await field.fill(note)
      await press(page.getByRole('option', { name: new RegExp(note) }).first())
      await page.locator('.palette').waitFor({ state: 'detached' })
      await press(page.locator(`[aria-label="${which} view"]`).first())
      if (which === 'Edit') {
        const first = files[`${note}.md`].slice(0, 6)
        await eventually(() => inEditor(page, (view, start) => view.state.doc.toString().startsWith(start), first).catch(() => false), `${note} did not open`)
      }
      await page.waitForTimeout(400)
    }
    const text = () => inEditor(page, (view) => view.state.doc.toString())
    const cursor = () => inEditor(page, (view) => view.state.doc.lineAt(view.state.selection.main.head).number)
    const put = async (line, isEnd = false) => {
      await inEditor(page, (view, [number, end]) => {
        const at = view.state.doc.line(number)
        view.focus()
        view.dispatch({ selection: { anchor: end ? at.to : at.from }, scrollIntoView: true })
      }, [line, isEnd])
      await page.waitForTimeout(60)
    }
    const lineOf = (words) => inEditor(page, (view, wanted) => view.state.doc.lineAt(view.state.doc.toString().indexOf(wanted)).number, words)
    const drawing = (kind) => page.locator(`.cm-drawn-${kind}`).first()
    const shoot = async (what) => {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${what}.png`) })
    }
    let page
    let steps = 0
    const walkStep = (what, fn) =>
      step(at(what), async () => {
        steps += 1
        try {
          return await fn()
        } catch (error) {
          if (SHOTS) await page?.screenshot({ path: join(SHOTS, `${name}-failed-${steps}.png`) })
          throw error
        }
      })

    const drawn = (on) => on.locator('.cm-drawn-table').first()
    const table = () => drawn(page).locator('table')
    /** Cell by cell what is seen, the one in use too. */
    const grid = () => table().evaluate((one) => [...one.rows].map((row) => [...row.cells].map((cell) => (cell.querySelector('.cm-content')?.textContent ?? cell.innerText).trim())))
    const cell = (row, column) => table().locator('tr').nth(row).locator('th, td').nth(column)
    const inUse = () => table().evaluate((one) => [...one.rows].flatMap((row, r) => [...row.cells].flatMap((own, c) => (own.contains(document.activeElement) ? [`${r},${c}`] : []))).join())
    const isInUse = (row, column) => eventually(async () => (await inUse()) === `${row},${column}`, async () => `the cell in use is "${await inUse()}" and not ${row},${column}`)
    const holds = (note, wanted, what) => eventually(async () => (await onDisk(note)) === wanted, async () => `${what}: ${firstOther(await onDisk(note), wanted)}`)
    /** What the app keeps beside a note when two wrote in one line. */
    const copies = async () => (await readdir(folder)).filter((name) => name.includes('(conflict'))
    const menu = async (label) => press(page.getByRole('menu', { name: 'Table' }).getByRole('menuitem', { name: label, exact: true }))

    await walkStep('a table of 3 by 3 is made and filled by keyboard alone', async () => {
      page = await device(TOKEN)
      await open('Empty')
      if (!touch) await page.locator('.cm-content').first().focus()
      else await inEditor(page, (view) => view.focus())
      await page.keyboard.type('Before')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Control+Shift+P')
      await page.keyboard.type('Insert table')
      await page.getByRole('option', { name: 'Insert table' }).first().waitFor()
      await page.keyboard.press('Enter')
      await isInUse(1, 0)
      for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+Tab')
      await isInUse(0, 0)
      const words = ['Name', 'Age', 'Town', 'Ada', '36', 'London | UK', 'Bo', '7', 'Malmö']
      for (const [i, word] of words.entries()) {
        if (i < 3) await page.keyboard.press('Control+a')
        await page.keyboard.type(word, { delay: 10 })
        if (i < 8) await page.keyboard.press('Tab')
      }
      const made = (rows) => `Before\n\n| Name | Age | Town |\n| --- | --- | --- |\n${rows}`
      await holds('Empty.md', made('| Ada | 36 | London \\| UK |\n| Bo | 7 | Malmö |'), 'filled')
      await page.keyboard.press('Tab')
      await isInUse(3, 0)
      await page.keyboard.type('Cy')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('Dee')
      await holds('Empty.md', made('| Ada | 36 | London \\| UK |\n| Bo | 7 | Malmö |\n| Cy<br>Dee |  |  |'), 'a row more')
      await page.keyboard.press('Alt+ArrowUp')
      await isInUse(2, 0)
      await page.keyboard.press('Alt+ArrowRight')
      await isInUse(2, 1)
      await holds('Empty.md', 'Before\n\n| Age | Name | Town |\n| --- | --- | --- |\n| 36 | Ada | London \\| UK |\n|  | Cy<br>Dee |  |\n| 7 | Bo | Malmö |', 'moved')
      await shoot('keyboard')
      await page.keyboard.press('Escape')
      await page.keyboard.type('After')
      await eventually(async () => (await onDisk('Empty.md')).endsWith('| 7 | Bo | Malmö |\n\nAfter'), async () => `the file ends with ${JSON.stringify((await onDisk('Empty.md')).slice(-60))}`)
      for (let i = 0; i < 80 && (await text()) !== ''; i += 1) await page.keyboard.press('Control+z')
      must((await text()) === '', `undo leaves ${JSON.stringify(await text())}`)
      for (let i = 0; i < 80 && !(await text()).endsWith('After'); i += 1) await page.keyboard.press('Control+Shift+Z')
      await page.waitForTimeout(300)
      must((await grid()).length === 4, `after redo the table is ${JSON.stringify(await grid())}`)
      await holds('Empty.md', 'Before\n\n| Age | Name | Town |\n| --- | --- | --- |\n| 36 | Ada | London \\| UK |\n|  | Cy<br>Dee |  |\n| 7 | Bo | Malmö |\n\nAfter', 'redone')
    })

    if (touch) {
      await walkStep('a table of 3 by 3 is made and filled by finger alone', async () => {
        await open('Fingers')
        await page.locator('.cm-content').first().tap()
        await run('Insert table')
        await isInUse(1, 0)
        const words = ['Name', 'Age', 'Town', 'Ada', '36', 'London', 'Bo', '7', 'Malmö']
        for (const [i, word] of words.entries()) {
          const [row, column] = [Math.floor(i / 3), i % 3]
          await cell(row, column).tap({ position: { x: 20, y: 14 } })
          await isInUse(row, column)
          if (row === 0) await page.keyboard.press('Control+a')
          await page.keyboard.insertText(word)
        }
        const start = '| Name | Age | Town |\n| --- | --- | --- |\n| Ada | 36 | London |\n| Bo | 7 | Malmö |'
        await holds('Fingers.md', start, 'filled')
        await shoot('fingers')
        const bar = drawn(page).getByRole('toolbar', { name: 'Rows and columns' })
        const sizes = await bar.getByRole('button').evaluateAll((all) => all.map((one) => [one.offsetWidth, one.offsetHeight, one.getAttribute('aria-label')]))
        must(sizes.length === 11 && sizes.every(([w, h, name]) => w >= 40 && h >= 40 && name), `the buttons are ${JSON.stringify(sizes)}`)
        await bar.getByRole('button', { name: 'Add a row below' }).tap()
        await isInUse(3, 2)
        await page.keyboard.insertText('Rome')
        await bar.getByRole('button', { name: 'Move the row up' }).tap()
        await isInUse(2, 2)
        await holds('Fingers.md', '| Name | Age | Town |\n| --- | --- | --- |\n| Ada | 36 | London |\n|  |  | Rome |\n| Bo | 7 | Malmö |', 'a row more')
        await bar.getByRole('button', { name: 'More for this table' }).tap()
        await shoot('menu')
        await menu('Delete the row')
        await holds('Fingers.md', start, 'deleted')
        await bar.getByRole('button', { name: 'Add a column on the right' }).tap()
        await isInUse(2, 3)
        await bar.getByRole('button', { name: 'Delete the column' }).tap()
        await holds('Fingers.md', start, 'a column more, and gone')
        const button = await drawn(page).getByRole('button', { name: 'Edit source' }).boundingBox()
        const last = await cell(0, 2).boundingBox()
        must(button.width >= 40 && button.height >= 40, 'the button for the source is too small')
        must(button.y + button.height <= last.y + 1, 'the button for the source lies on the table')
      })
    }

    await walkStep('a wide table scrolls, and the page does not', async () => {
      await open('Wide')
      const wide = await page.evaluate(() => [document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelector('.cm-scroller').scrollWidth - document.querySelector('.cm-scroller').clientWidth])
      must(wide.every((one) => one <= 0), `the page and the note are ${wide} px wider than the screen`)
      const room = await drawn(page).locator('.cm-table-scroll').evaluate((one) => one.scrollWidth - one.clientWidth)
      must(room > 100, `the table has ${room} px to scroll`)
      await press(cell(1, 0))
      for (let i = 0; i < 11; i += 1) await page.keyboard.press('Tab')
      await isInUse(1, 11)
      const box = await cell(1, 11).boundingBox()
      must(box.x >= 0 && box.x + box.width <= width + 1, `the cell in use is at ${box.x}, ${box.width} wide`)
      await shoot('wide')
      const broken = await table().evaluate((one) => [...one.querySelectorAll('th')].filter((head) => head.querySelector('.cm-table-cell').getBoundingClientRect().height > 80).length)
      must(broken === 0, `the words of ${broken} heads are broken apart`)
      must((await page.evaluate(() => document.scrollingElement.scrollLeft + document.querySelector('.cm-scroller').scrollLeft)) === 0, 'the note scrolled sideways')
    })

    await walkStep('only the letters of the cell change, and one undo each takes them back', async () => {
      await open('Tasks')
      const room = () => page.locator('.cm-scroller').first().evaluate((one) => one.clientHeight)
      const before = await room()
      await press(cell(2, 1))
      await isInUse(2, 1)
      must((await room()) === before, `the note has ${await room()} px instead of ${before} while a cell is in use`)
      if (touch) {
        const [bar, first] = [await drawn(page).getByRole('toolbar').boundingBox(), await cell(0, 0).boundingBox()]
        must(bar.y + bar.height <= first.y, 'the bar lies on the table')
      }
      await page.keyboard.press('End')
      await page.keyboard.type(' and', { delay: 20 })
      await page.keyboard.type(' Cy', { delay: 20 })
      await holds('Tasks.md', TASKS.replace('| Bo |', '| Bo and Cy |'), 'written')
      await page.keyboard.press('Control+z')
      await holds('Tasks.md', TASKS, 'one undo')
      await isInUse(2, 1)
      await press(cell(3, 1))
      await page.keyboard.type('Eve')
      await holds('Tasks.md', TASKS.replace('| Oil | |', '| Oil | Eve |'), 'into an empty one')
      await page.keyboard.press('Control+z')
      await holds('Tasks.md', TASKS, 'undone')
      await shoot('tasks')
    })

    await walkStep('the arrows go through a table, cell by cell, and out of it again', async () => {
      await put(3, true)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      await isInUse(0, 0)
      const been = [await inUse()]
      for (let i = 0; i < 200 && (await inUse()) !== ''; i += 1) {
        await page.keyboard.press('ArrowRight')
        const now = await inUse()
        if (now !== been.at(-1)) been.push(now)
      }
      must(been.length === 13 && been[12] === '', `the way was ${been.join(' ')}`)
      await page.keyboard.press('ArrowUp')
      await isInUse(3, 0)
      for (const row of [2, 1, 0]) {
        const from = await inUse()
        // Words that take two lines in their cell are gone through line by line.
        for (let i = 0; i < 3 && (await inUse()) === from; i += 1) await page.keyboard.press('ArrowUp')
        await isInUse(row, 0)
      }
      await page.keyboard.press('ArrowUp')
      must((await inUse()) === '' && (await cursor()) === 4, `the cursor is in line ${await cursor()}`)
      must((await text()) === TASKS, 'the text is another')
    })

    await walkStep('sorting takes numbers as numbers, moves whole rows, and is one undo', async () => {
      await press(cell(1, 2))
      const act = async (label) => {
        if (touch) {
          await drawn(page).getByRole('button', { name: 'More for this table' }).tap()
        } else await page.keyboard.press('Shift+F10')
        await menu(label)
      }
      await act('Sort by this column, A to Z')
      const [paint, sand, oil] = ['| Paint the wall | [[Ada]] | 10 |', '| Sand | Bo | 9 |', '| Oil | | 100 |']
      const sorted = (...rows) => TASKS.replace([paint, sand, oil].join('\n'), rows.join('\n'))
      await holds('Tasks.md', sorted(sand, paint, oil), 'up')
      await isInUse(2, 2)
      await act('Sort by this column, Z to A')
      await holds('Tasks.md', sorted(oil, paint, sand), 'down')
      await page.keyboard.press('Control+z')
      await page.keyboard.press('Control+z')
      await holds('Tasks.md', TASKS, 'two undos')
      await run('Table: align the column in the middle')
      await holds('Tasks.md', TASKS.replace('----:', ':----:'), 'the command')
      await page.waitForTimeout(200)
      await page.keyboard.press('Control+z')
      await holds('Tasks.md', TASKS, 'undone')
    })

    await walkStep('what comes from elsewhere while a cell is written in is neither lost nor written over', async () => {
      await open('Shared')
      const other = await device(TOKEN)
      const mine = page
      await press(cell(2, 1))
      await isInUse(2, 1)
      await page.keyboard.press('End')
      await page.keyboard.type(' one', { delay: 30 })
      await holds('Shared.md', TASKS.replace('| Bo |', '| Bo one |'), 'the first words')
      // A program changes the file: a row above, and another cell.
      const more = (now) => now.replace('| Paint the wall |', '| Buy paint | Cy | 1 |\n| Paint the wall |').replace('| 100 |', '| 101 |')
      await writeFile(join(folder, 'Shared.md'), more(await onDisk('Shared.md')))
      const both = more(TASKS).replace('| Bo |', '| Bo one two three four |')
      await eventually(async () => (await text()).includes('Buy paint'), 'the row did not come')
      // The cursor stands where it stood, in the cell, after the last letter.
      await page.keyboard.type(' two three four', { delay: 60 })
      await holds('Shared.md', both, 'with a program')
      await isInUse(3, 1)
      must((await grid())[1].join() === 'Buy paint,Cy,1', `the new row is not shown: ${JSON.stringify(await grid())}`)
      // Another device puts a row in, and writes above and below the table.
      page = other
      await open('Shared')
      await inEditor(page, (view) => {
        const now = view.state.doc.toString()
        const changes = [['Words above', 'More. ', 0], ['| Paint the wall |', '| Scrape | | 2 |\n', 0], ['Words below', 'Fewer. ', 0]].map(([place, insert, skip]) => ({ from: now.indexOf(place) + skip, insert }))
        view.dispatch({ changes })
      })
      page = mine
      await eventually(async () => (await text()).includes('Fewer.'), 'the change of the other device did not come')
      await page.keyboard.type(' five six seven', { delay: 60 })
      const others = (now) => now.replace('Words above', 'More. Words above').replace('| Paint the wall |', '| Scrape | | 2 |\n| Paint the wall |').replace('Words below', 'Fewer. Words below')
      const all = others(both).replace(' four |', ' four five six seven |')
      await holds('Shared.md', all, 'with another device')
      await isInUse(4, 1)
      must((await grid())[4].join() === 'Sand,Bo one two three four five six seven,9', `the row shows ${JSON.stringify((await grid())[4])}`)
      must((await copies()).length === 0, 'a second note was made of it')
      // The row that is written in goes: nothing lands in another one.
      await writeFile(join(folder, 'Shared.md'), all.replace(/\| Sand.*\n/, ''))
      await eventually(async () => !(await text()).includes('Sand'), 'the row did not go')
      await page.waitForTimeout(200)
      await page.keyboard.type('x')
      await page.waitForTimeout(600)
      must((await onDisk('Shared.md')).replace(/^x\n?/m, '') === all.replace(/\| Sand.*\n/, ''), `after the row was deleted the file holds ${JSON.stringify(await onDisk('Shared.md'))}`)
      // Both at one moment. Who comes second is kept in a note beside it, as everywhere in the app: every word of both is there.
      page = other
      await open('Both')
      page = mine
      await open('Both')
      await press(cell(2, 1))
      await isInUse(2, 1)
      await page.keyboard.press('End')
      await Promise.all([
        inEditor(other, (view) => view.dispatch({ changes: { from: view.state.doc.toString().indexOf('| Sand') + 6, insert: ' the door' } })),
        page.keyboard.type(' and me', { delay: 30 }),
      ])
      const saved = async () => (await Promise.all(['Both.md', ...(await copies())].map(onDisk))).join('\n')
      await eventually(async () => (await saved()).includes('Bo and me') && (await saved()).includes('Sand the door'), async () => `the files hold ${await saved()}`)
      await other.context().close()
    })

    await walkStep('columns come, go and change places elsewhere, and rows are sorted: typing goes on in its own cell', async () => {
      const [head, line, paint, sand, oil] = ['| Task | Who | Hours |', '| --- | --- | --- |', '| Paint | Ada | 10 |', '| Sand | Bo | 9 |', '| Oil | Cy | 3 |']
      const plain = (...rows) => `Pre\n\n${[head, line, ...rows].join('\n')}\n`
      const rounds = [
        ['a column before', plain(paint, sand, oil), (now) => now.replace(/^(\| [^|]*)/gm, '$1| q ').replace('| q | ---', '| --- | ---'), true],
        ['the first line of the note', plain(paint, sand, oil).slice(5), (now) => `# Title\n\n${now}`, true],
        ['its row at the end', plain(paint, sand, oil), (now) => now.replace(/(\| Paint.*\n)([^]*)/, '$2$1'), true],
        ['a table with the same heads right above', plain(paint, sand, oil), (now) => now.replace(head, `${[head, line, '| Glue | Di | 4 |'].join('\n')}\n\n${head}`), true],
        ['its column deleted', plain(paint, sand, oil), (now) => now.replace(/(?<=^\| [^|]*)\|[^|]*/gm, ''), false],
      ]
      for (const [what, start, change, isThere] of rounds) {
        await writeFile(join(folder, 'Match.md'), start)
        files['Match.md'] = start
        await open('Match')
        await press(cell(1, 1))
        await isInUse(1, 1)
        await page.keyboard.press('End')
        await page.keyboard.type(' one ', { delay: 30 })
        await holds('Match.md', start.replace('Ada', 'Ada one'), `${what}, before`)
        const now = change(await onDisk('Match.md'))
        await writeFile(join(folder, 'Match.md'), now)
        await eventually(async () => (await text()) === now, `${what}: the change did not come`)
        await page.keyboard.type('two three', { delay: 40 })
        await holds('Match.md', isThere ? now.replace('Ada one', 'Ada one two three') : `${now}\ntwo three`, what)
        if (engine === 'chromium' && isThere) {
          // A letter is put together from several keys, and a row comes above it meanwhile.
          const keys = await page.context().newCDPSession(page)
          const part = (words) => keys.send('Input.imeSetComposition', { text: words, selectionStart: words.length, selectionEnd: words.length })
          await part('に')
          const more = (await onDisk('Match.md')).replace('| Sand', '| Wax | Di | 7 |\n| Sand').replace('| Paint', '| New | Eve | 1 |\n| Paint')
          await holds('Match.md', (await text()), `${what}, saved`)
          await writeFile(join(folder, 'Match.md'), more.includes('に') ? more : more.replace('two three', 'two threeに'))
          await eventually(async () => (await text()).includes('Wax'), `${what}: the rows did not come`)
          await part('にほ')
          await keys.send('Input.insertText', { text: '日本' })
          await holds('Match.md', more.replace(/two three(?:に)?/, 'two three日本'), `${what}, put together`)
        }
      }
    })

    await walkStep('below a table: letters put together from several keys, a page that is pasted', async () => {
      const start = TASKS.replace('Words above.\n\n', '')
      const below = async (end = start) => {
        await writeFile(join(folder, 'Below.md'), end)
        files['Below.md'] = end
        await open('Below')
        await eventually(async () => (await text()) === end, 'the note did not come')
        await press(cell(3, 2))
        await isInUse(3, 2)
        await page.keyboard.press('Escape')
      }
      if (engine === 'chromium') {
        const keys = await page.context().newCDPSession(page)
        for (const [parts, last] of [[['H', 'He', 'Hello'], 'Hello you'], [['に', 'にほ'], '日本'], [['´'], 'é']]) {
          for (const end of [start, start.replace('\n\nWords below.\n', '')]) {
            await below(end)
            for (const words of parts) {
              await keys.send('Input.imeSetComposition', { text: words, selectionStart: words.length, selectionEnd: words.length })
              await page.waitForTimeout(220)
            }
            await keys.send('Input.insertText', { text: last })
            await page.keyboard.type(' on', { delay: 30 })
            await holds('Below.md', end === start ? start.replace('\n\nWords', `\n\n${last} on\nWords`) : `${end}\n\n${last} on`, `${last} below`)
          }
        }
        const paste = (html, plain) =>
          page.evaluate(([one, other]) => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([one], { type: 'text/html' }), 'text/plain': new Blob([other], { type: 'text/plain' }) })]), [html, plain])
        await below()
        await paste('<p>See <a href="https://example.com/a">the page</a> <b>now</b></p>', 'See the page now')
        await page.keyboard.press('Control+v')
        await holds('Below.md', start.replace('\n\nWords', '\n\nSee [the page](https://example.com/a) **now**\nWords'), 'pasted')
      }
      await below()
    })

    await walkStep('suggestions for a link, and a letter put together from several keys', async () => {
      await open('Tasks')
      await press(cell(2, 1))
      await page.keyboard.press('Control+a')
      await page.keyboard.type('[[Ad', { delay: 40 })
      const offer = page.locator('.cm-tooltip-autocomplete li').first()
      await offer.waitFor()
      await page.waitForTimeout(150)
      await shoot('suggestions')
      const [list, below] = [await page.locator('.cm-tooltip-autocomplete').boundingBox(), await cell(2, 1).boundingBox()]
      must(Math.abs(list.y - below.y - below.height) < 40 && list.x >= 0 && list.x + list.width <= width, `they are shown at ${JSON.stringify(list)}`)
      must((await page.locator('.cm-tooltip-autocomplete').count()) === 1, 'the note offers them too')
      await page.keyboard.press('Enter')
      await holds('Tasks.md', TASKS.replace('| Bo |', '| [[Ada]] |'), 'the link')
      await isInUse(2, 1)
      if (engine === 'chromium') {
        const keys = await page.context().newCDPSession(page)
        for (const part of ['に', 'にほ', 'にほん']) {
          await keys.send('Input.imeSetComposition', { text: part, selectionStart: part.length, selectionEnd: part.length })
          await page.waitForTimeout(220)
        }
        await keys.send('Input.insertText', { text: '日本' })
        await holds('Tasks.md', TASKS.replace('| Bo |', '| [[Ada]]日本 |'), 'put together')
      }
      for (let i = 0; i < 20 && (await text()) !== TASKS; i += 1) await page.keyboard.press('Control+z')
      await holds('Tasks.md', TASKS, 'undone')
    })
    if (isShort) return

    await walkStep('the commands of the app work in the cell, and a hit of the search shows there', async () => {
      await press(cell(2, 0))
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Control+b')
      await holds('Tasks.md', TASKS.replace('| Sand |', '| **Sand** |'), 'bold')
      await isInUse(2, 0)
      await page.keyboard.press('Control+z')
      await holds('Tasks.md', TASKS, 'undone')
      await run('Heading 2')
      await page.getByText('A cell of a table holds one line of text').first().waitFor()
      must((await text()) === TASKS, 'the heading broke the table')
      await run('Find in this note')
      await eventually(() => page.evaluate(() => document.activeElement.name === 'search'), 'the field to find is not in use')
      await page.keyboard.type('Oil')
      await page.keyboard.press('Enter')
      await eventually(async () => ((await cell(3, 0).getAttribute('class')) ?? '').includes('is-marked'), 'the cell with the hit is not marked')
      await shoot('search')
      await page.keyboard.press('Escape')
      await isInUse(3, 0)
    })

    await walkStep('pasted lines stay in the cell, and a click on a link follows it', async () => {
      await press(cell(3, 0))
      await page.keyboard.press('Control+a')
      await page.evaluate(() => navigator.clipboard.writeText('one\ntwo | three\n'))
      await page.keyboard.press('Control+v')
      await holds('Tasks.md', TASKS.replace('| Oil |', '| one<br>two \\| three |'), 'pasted')
      await page.keyboard.press('Control+z')
      await holds('Tasks.md', TASKS, 'undone')
      await press(cell(1, 1).locator('.internal-link'))
      await page.locator('.tab.is-active .tab-title', { hasText: 'Ada' }).waitFor()
    })

    if (!touch) {
      await walkStep('with the mouse: words are marked, the menu opens, rows and columns are dragged', async () => {
        await open('Drag')
        const words = await cell(1, 0).locator('.cm-table-cell').boundingBox()
        await page.mouse.move(words.x + 1, words.y + 10)
        await page.mouse.down()
        await page.mouse.move(words.x + 60, words.y + 10, { steps: 5 })
        await page.mouse.up()
        const marked = await page.evaluate(() => getSelection().toString())
        must('Paint the wall'.startsWith(marked) && marked.length > 2, `marked is ${JSON.stringify(marked)}`)
        await cell(2, 0).click({ button: 'right' })
        await page.getByRole('menu', { name: 'Table' }).waitFor()
        await shoot('menu')
        await menu('Copy the row below itself')
        await holds('Drag.md', TASKS.replace('| Sand | Bo | 9 |', '| Sand | Bo | 9 |\n| Sand | Bo | 9 |'), 'copied')
        await page.keyboard.press('Control+z')
        await holds('Drag.md', TASKS, 'undone')
        const drag = async (from, name, onto, x, y) => {
          await from.hover()
          const grip = drawn(page).getByRole('button', { name })
          await grip.hover()
          await page.mouse.down()
          const target = await onto.boundingBox()
          await page.mouse.move(target.x + target.width * x, target.y + target.height * y, { steps: 8 })
          await shoot(`drag-${name.slice(0, 3)}`)
          must(await drawn(page).locator('.cm-table-drop').isVisible(), 'no line shows where it lands')
          await page.mouse.up()
        }
        await drag(cell(1, 0), 'Row: menu, or drag to move', cell(3, 0), 0.5, 0.8)
        const moved = TASKS.replace(/(\| Paint.*\n)(\| Sand.*\n\| Oil.*\n)/, '$2$1')
        await holds('Drag.md', moved, 'a row')
        await drag(cell(1, 0), 'Column: menu, or drag to move', cell(1, 1), 0.8, 0.5)
        await holds('Drag.md', moved.replace(/^(\|[^|]*)(\|[^|]*)/gm, '$2$1'), 'a column')
        await page.keyboard.press('Control+z')
        await page.keyboard.press('Control+z')
        await holds('Drag.md', TASKS, 'two undos')
        await cell(1, 1).hover()
        await shoot('hover')
        await drawn(page).getByRole('button', { name: 'Add a row at the end' }).click()
        await isInUse(4, 0)
        await page.keyboard.press('Control+z')
        await cell(1, 1).hover()
        await drawn(page).getByRole('button', { name: 'Add a column at the end' }).click()
        await page.keyboard.type('x')
        await eventually(async () => (await grid())[0].length === 4, 'no column came')
        await page.keyboard.press('Control+z')
        await page.keyboard.press('Control+z')
        await holds('Drag.md', TASKS, 'all undone')
      })
    }

    await walkStep('"Edit source" shows the lines, where Tab goes from cell to cell', async () => {
      await open('Tasks')
      await press(drawn(page).getByRole('button', { name: 'Edit source' }))
      await eventually(async () => (await page.locator('.cm-drawn-table').count()) === 0, 'the lines do not show')
      await put(await lineOf('| Oil'), true)
      await page.keyboard.press('Tab')
      await holds('Tasks.md', TASKS.replace('| 100 |', '| 100 |\n|  |  |  |'), 'a row more')
      await page.keyboard.type('Wax')
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.type('101')
      await holds('Tasks.md', TASKS.replace('| 100 |', '| 101 |\n| Wax |  |  |'), 'written')
      for (let i = 0; i < 20 && (await text()) !== TASKS; i += 1) await page.keyboard.press('Control+z')
      await put(1)
      await holds('Tasks.md', TASKS, 'undone')
      await eventually(async () => (await page.locator('.cm-drawn-table').count()) === 1, 'the table did not come back')
    })

    await walkStep('tables in a list, in a quote and with uneven rows are shown and written as text', async () => {
      await open('Others')
      must((await page.locator('.cm-drawn-table-to-read').count()) === 3, `${await page.locator('.cm-drawn-table-to-read').count()} are shown as in reading`)
      must((await page.locator('.cm-drawn-table').count()) === 1, 'the plain one is not')
      must((await grid())[1][1] === 'her %%not for all%%', `the comment is not shown: ${JSON.stringify(await grid())}`)
      await shoot('others')
      await press(page.locator('.cm-drawn-table-to-read').nth(2).locator('td').first())
      await page.locator('.cm-line', { hasText: '| 5 | 6 |' }).waitFor()
      must((await text()) === OTHERS, 'the text is another')
    })

    await walkStep('one that is read from the right: the arrows go the way they point', async () => {
      await open('Right')
      await press(cell(1, 0))
      must((await cell(1, 0).boundingBox()).x > (await cell(1, 1).boundingBox()).x, 'the first column is not on the right')
      await page.keyboard.press('Home')
      await page.keyboard.press('End')
      await page.keyboard.press('ArrowLeft')
      await isInUse(1, 1)
      await page.keyboard.press('Alt+ArrowRight')
      await holds('Right.md', '| العدد | الاسم |\n| --- | --- |\n| 1 | أحمد |\n', 'moved to the right')
      await shoot('right')
    })

    await walkStep('typing in a table of 1,000 rows answers within 100 ms, a time nobody notices', async () => {
      await open('Large')
      const at = Date.now()
      await press(cell(3, 1))
      await isInUse(3, 1)
      const opened = Date.now() - at
      await page.evaluate(() => {
        window.keyTimes = []
        window.addEventListener('keydown', () => {
          const from = performance.now()
          requestAnimationFrame(() => setTimeout(() => window.keyTimes.push(performance.now() - from)))
        }, true)
      })
      const speed = async () => {
        await page.evaluate(() => { window.keyTimes = [] })
        await page.keyboard.type(' some words more, at the speed of a hand', { delay: 70 })
        await page.waitForTimeout(400)
        const times = (await page.evaluate(() => window.keyTimes)).sort((a, b) => a - b)
        return [times[Math.floor(times.length / 2)], times[Math.floor(times.length * 0.95)]].map(Math.round)
      }
      const [middle, high] = await speed()
      await press(drawn(page).getByRole('button', { name: 'Edit source' }))
      await eventually(async () => (await page.locator('.cm-drawn-table').count()) === 0, 'the lines do not show')
      const asText = await speed()
      console.log(`   in use after ${opened} ms; drawn: half within ${middle} ms, 95 of 100 within ${high} ms; as text: ${asText.join(' and ')} ms`)
      must(high < 100, `5 of 100 keys took longer than ${high} ms`)
    })

    await walkStep('who may only read sees the table and has nothing to write with', async () => {
      page = await device(reader)
      await open('Tasks', 'Edit').catch(() => {})
      if ((await page.locator('.cm-content').count()) === 0) return 'there is no editor for them'
      await table().waitFor()
      await press(cell(2, 0))
      await page.waitForTimeout(300)
      must((await drawn(page).locator('button, .cm-editor').count()) === 0, 'they get something to press')
      await page.keyboard.type('x')
      await page.waitForTimeout(500)
      must((await onDisk('Tasks.md')) === TASKS, 'they wrote in the note')
    })
  } finally {
    await browser.close()
    server?.kill()
    // The server may still be writing its last line.
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const WALKS = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true, theme: 'dark' },
  { name: 'firefox', engine: 'firefox', width: 1280, height: 900, isShort: true },
  { name: 'webkit', engine: 'webkit', width: 1280, height: 900, theme: 'dark', isShort: true },
]
const wanted = process.env.SPACELINK_E2E_ONLY?.split(',')
for (const one of WALKS) {
  if (wanted && !wanted.includes(one.name)) continue
  if (one.engine && !(await hasEngine(one.engine))) console.log(`== 36. tables — ${one.name} is not installed, left out ==`)
  else await walk(one)
}
process.exitCode = report(problems, '36') ? 1 : 0
