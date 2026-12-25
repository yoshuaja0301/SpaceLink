/**
 * Panes in columns and rows, tabs that go from one to another, and a second window.
 *
 * The vault is on a server, because only there do two windows know of each
 * other; what is typed in one is read from the disk before it is looked for in
 * the other. After a reload a window has the same panes, of the same sizes.
 *
 * Four walks, as in `22-finding.mjs`: mouse, keyboard, and touch on a phone,
 * where there is room for one pane and no split is offered.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

import { readReady, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const TOKEN = 'e2e-token-'.padEnd(48, 'x')
/** A folder to put pictures of the screens in, for whoever wants to look at them. */
const SHOTS = process.env.SPACELINK_E2E_SHOTS

const NOTES = {
  'Home.md': '# Home\n\nStart with [[Plan]].\n',
  'Plan.md': '# Plan\n\nThe shop opens in May.\n',
  'Costs.md': '# Costs\n\nTwelve chairs.\n',
  'Ideas.md': '# Ideas\n\nA bench outside.\n',
}

const problems = []

async function walk(browser, { name, width, height, by, theme }) {
  console.log(`== 37. panes — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const touch = by === 'touch'
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-panes-e2e-'))
  const onDisk = (file) => readFile(join(folder, file), 'utf8')
  let server
  let context
  try {
    for (const [file, words] of Object.entries(NOTES)) await writeFile(join(folder, file), words)
    server = spawnServer(['--vault', folder, '--token', TOKEN, '--port', '0', '--dist', DIST, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const { port } = (await readReady(server)).ready
    const origin = `http://127.0.0.1:${port}`

    context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' })
    context.on('page', (page) => {
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
      })
      page.on('request', (request) => {
        if (/^(https?|wss?):/.test(request.url()) && !request.url().startsWith(origin)) problems.push(`[${name}] a request to another host: ${request.url()}`)
      })
    })
    const page = await context.newPage()

    const shot = async (what, of = page) => {
      if (!SHOTS) return
      await of.waitForTimeout(400)
      await of.screenshot({ path: join(SHOTS, `${name}-${what}.png`) })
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
    const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    const run = async (command) => {
      await page.keyboard.press('Control+Shift+p')
      const field = page.locator('.palette-input')
      await field.waitFor()
      await field.fill(command)
      const row = page.locator('.palette-item', { hasText: command }).first()
      await row.waitFor()
      if (by === 'keys') await page.keyboard.press('Enter')
      else if (touch) await row.tap()
      else await row.click()
      await field.waitFor({ state: 'detached' })
      await page.waitForTimeout(100)
    }
    /** Whether the palette has the command: it hides what cannot be done. */
    const isOffered = async (command) => {
      await page.keyboard.press('Control+Shift+p')
      await page.locator('.palette-input').fill(command)
      await page.waitForTimeout(200)
      const there = await page.locator('.palette-item-title').allTextContents()
      await page.keyboard.press('Escape')
      return there.includes(command)
    }
    const open = async (note, keys = 'Enter') => {
      await page.keyboard.press('Control+p')
      const field = page.locator('.palette-input')
      await field.waitFor()
      await field.fill(note)
      await page.locator('.palette-item', { hasText: note }).first().waitFor()
      await page.keyboard.press(keys)
      await field.waitFor({ state: 'detached' })
    }
    /** What is on the screen: the columns, in each its panes from the top, in each the names of its tabs. */
    const layout = () =>
      page.locator('.pane-column').evaluateAll((columns) =>
        columns.map((column) =>
          [...column.querySelectorAll('.pane')].map((pane) => [...pane.querySelectorAll('.tab-title')].map((tab) => tab.textContent).join(' ')),
        ),
      )
    const stands = (wanted) => until(async () => { const now = await layout(); return isSame(now, wanted) || now }, `the panes are not ${JSON.stringify(wanted)}`)
    const sizes = () =>
      page.locator('.pane').evaluateAll((all) => all.map((pane) => { const { width: w, height: h } = pane.getBoundingClientRect(); return [Math.round(w), Math.round(h)] }))
    const isNear = (a, b) => a.length === b.length && a.every((pair, n) => pair.every((size, k) => Math.abs(size - b[n][k]) <= 2))
    const tab = (title) => page.locator('.tab', { hasText: title }).first()
    const focusIn = () => page.evaluate(() => document.activeElement?.closest('.pane')?.querySelector('.tab.is-active .tab-title')?.textContent ?? null)
    /** The room is used up: no pane beyond the edge, and none that leaves a gap. */
    const fills = async (what) => {
      const { edge, last, wide } = await page.evaluate(() => {
        const workspace = document.querySelector('.workspace').getBoundingClientRect()
        const boxes = [...document.querySelectorAll('.pane')].map((pane) => pane.getBoundingClientRect()).filter((box) => box.width > 0)
        return {
          edge: [workspace.right, workspace.bottom],
          last: [Math.max(...boxes.map((box) => box.right)), Math.max(...boxes.map((box) => box.bottom))],
          wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }
      })
      must(wide <= 0, `${what}: the page is ${wide}px wider than the screen`)
      must(Math.abs(edge[0] - last[0]) < 1.5 && Math.abs(edge[1] - last[1]) < 1.5, `${what}: the panes end at ${last}, the room at ${edge}`)
    }
    /** Every tab shows letters of its name, and the one in front is in view, in every pane that is shown. */
    const areNamed = async (what) => {
      await page.waitForTimeout(150)
      const cut = await page.locator('.pane:visible').evaluateAll((panes) =>
        panes.flatMap((pane) => {
          const strip = pane.querySelector('[role="tablist"]').getBoundingClientRect()
          const front = pane.querySelector('.tab.is-active').getBoundingClientRect()
          const names = [...pane.querySelectorAll('.tab-title')].map((one) => Math.round(one.getBoundingClientRect().width))
          const isSeen = front.left >= strip.left - 1 && front.right <= strip.right + 1
          return isSeen && names.every((wide) => wide >= 40) ? [] : [{ names, front: [front.left, front.right], strip: [strip.left, strip.right] }]
        }),
      )
      must(cut.length === 0, `${what}: ${JSON.stringify(cut)}`)
    }
    /** A finger holds long, a mouse uses its other button, and the keyboard opens the menu of the focused tab. */
    const openMenu = async (title) => {
      if (touch) await page.locator('.pane.is-active').getByRole('button', { name: 'More options' }).tap()
      else if (by === 'mouse') await tab(title).click({ button: 'right' })
      else {
        await tab(title).focus()
        await page.keyboard.press('Shift+F10')
      }
      await page.getByRole('menu').waitFor()
    }
    const choose = async (title, item) => {
      await openMenu(title)
      const row = page.getByRole('menuitem', { name: item })
      if (by === 'mouse') return row.click()
      if (touch) return row.tap()
      for (let n = 0; n < 40 && !(await row.evaluate((one) => one.classList.contains('is-selected'))); n += 1) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
    }

    await step(at('connects to a vault on a server'), async () => {
      await page.goto(origin, { waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await page.keyboard.press('Escape')
      await stands([['Home']])
    })

    /** Another window with `title`, from the menu of its tab: it hears of what is typed here once that is saved. */
    const secondWindow = (title) =>
      step(at('a second window sees what the first one types after saving, and the other way round'), async () => {
        const [other] = await Promise.all([context.waitForEvent('page'), choose(title, 'Open in new window')])
        await other.waitForSelector('.pane .cm-content', { timeout: 40_000 })
        must((await other.locator('.pane').count()) === 1, 'the new window has the panes of the first')
        await until(async () => { const now = await other.locator('.tab-title').allTextContents(); return now.includes(title) || now }, 'the new window shows something else')
        must(!other.url().includes('open?path'), `the address stays in the bar: ${other.url()}`)

        await page.locator('.pane.is-active .cm-content').click()
        await page.keyboard.press('Control+End')
        await page.keyboard.type('Typed in the first window.')
        await until(async () => (await onDisk(`${title}.md`)).endsWith('Typed in the first window.') || (await onDisk(`${title}.md`)), 'not on the disk')
        await until(async () => { const now = await other.locator('.pane .cm-content').innerText(); return now.includes('Typed in the first window.') || now }, 'not in the second window')

        await other.locator('.pane .cm-content').click()
        await other.keyboard.press('Control+End')
        await other.keyboard.type(' And in the second.')
        await until(async () => (await onDisk(`${title}.md`)).endsWith('first window. And in the second.') || (await onDisk(`${title}.md`)), 'not on the disk')
        await until(async () => { const now = await page.locator('.pane.is-active .cm-content').innerText(); return now.includes('And in the second.') || now }, 'not in the first window')
        must((await onDisk(`${title}.md`)) === `${NOTES[`${title}.md`]}Typed in the first window. And in the second.`, 'the file holds something else')
        await shot('second-window', other)
        await other.close()
      })

    if (touch) {
      await step(at('no split is offered, and the item says why'), async () => {
        await openMenu('Home')
        const items = await page.getByRole('menuitem').evaluateAll((all) =>
          all.map((one) => ({ words: one.textContent, off: one.disabled, why: one.title, height: one.getBoundingClientRect().height, right: one.getBoundingClientRect().right })))
        const splits = items.filter(({ words }) => words.startsWith('Split'))
        must(splits.length === 2 && splits.every(({ words, off, why }) => off && words.includes('on a wider screen') && why !== ''), JSON.stringify(splits))
        must(items.every(({ height: h, right }) => h >= 39.5 && right <= width), JSON.stringify(items))
        const box = await page.getByRole('menu').boundingBox()
        must(box.y >= 0 && box.y + box.height <= height, `the menu is beyond the edge: ${JSON.stringify(box)}`)
        await shot('menu')
        await page.keyboard.press('Escape')
        must(!(await isOffered('Split right')) && !(await isOffered('Split down')), 'the palette offers it')
        must((await page.locator('.pane-split:visible').count()) === 0, 'the button to split is there')
      })

      await step(at('panes from a wider window are shown one at a time'), async () => {
        await page.setViewportSize({ width: 1000, height })
        await open('Plan', 'Control+Enter')
        await run('Move tab to a new pane below')
        await run('Split right')
        await page.setViewportSize({ width, height })
        await until(async () => (await page.locator('.pane:visible').count()) === 1 || 'more than one is shown', 'the panes')
        await fills('one pane')
        const next = page.locator('.pane-next:visible')
        const box = await next.boundingBox()
        must(box.width >= 39.5, `too small to touch: ${JSON.stringify(box)}`)
        await shot('one-of-three')
        await areNamed('one of three')
        const seen = []
        for (let n = 0; n < 3; n += 1) {
          seen.push(`${await next.textContent()} ${await page.locator('.pane:visible .tab.is-active .tab-title').textContent()}`)
          await next.tap()
          await page.waitForTimeout(150)
        }
        must(isSame([...seen].sort(), ['1/3 Home', '2/3 Plan', '3/3 Plan']), JSON.stringify(seen))
        await run('Close pane')
        await run('Close pane')
        must((await next.count()) === 0, 'the button stays')
      })

      await step(at('the bar of the tabs has room for a finger, and for the names'), async () => {
        for (const note of ['Costs', 'Ideas', 'Plan']) await open(note, 'Control+Enter')
        for (const wide of [390, 320]) {
          await page.setViewportSize({ width: wide, height })
          await areNamed(`${wide} px`)
          const small = await page.locator('.tab-bar button:visible').evaluateAll((all) =>
            all.map((one) => [one.getAttribute('aria-label'), one.getBoundingClientRect()]).filter(([, box]) => box.width < 39.5 || box.height < 39.5).map(([label, box]) => [label, box.width, box.height]))
          must(small.length === 0, `too small to touch at ${wide} px: ${JSON.stringify(small)}`)
          await openMenu('Plan')
          const offered = await page.getByRole('menuitem').allTextContents()
          must(['Back', 'Forward'].every((one) => offered.includes(one)), `there is no way back at ${wide} px: ${offered}`)
          must(offered.includes('Preview view') !== (await page.getByRole('button', { name: 'Preview view' }).isVisible()), `the views at ${wide} px: ${offered}`)
          await shot(`tabs-${wide}`)
          await page.keyboard.press('Escape')
        }
        await choose('Plan', 'Preview view')
        await page.locator('.preview-host:visible').waitFor()
        await choose('Plan', 'Edit view')
        await page.setViewportSize({ width, height })
      })

      await secondWindow(await page.locator('.tab.is-active .tab-title').textContent())
      return
    }

    await step(at('splits down and right, and a note opens in each'), async () => {
      if (by === 'mouse') await choose('Home', 'Split down')
      else await run('Split down')
      await open('Plan')
      await stands([['Home', 'Plan']])
      await run('Split right')
      await open('Costs')
      await open('Ideas', 'Control+Enter')
      await stands([['Home', 'Plan'], ['Costs Ideas']])
      await fills('three panes')
      must(!(await run('Go to the pane on the left').then(() => isOffered('Split down'))), 'a third pane in a column is offered')
      await shot('three-panes')
    })

    if (by === 'mouse') {
      await step(at('a tab dropped on the lower part of a pane gets one there'), async () => {
        const target = page.locator('.pane', { has: tab('Costs') })
        const from = await tab('Ideas').boundingBox()
        const box = await target.boundingBox()
        await page.mouse.move(from.x + 30, from.y + 10)
        await page.mouse.down()
        await page.mouse.move(from.x + 60, from.y + 60, { steps: 4 })
        await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.5, { steps: 6 })
        must((await page.locator('.pane-drop-hint').count()) === 0, 'a hint where the tab is already')
        await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.9, { steps: 6 })
        await page.locator('.pane-drop-hint.is-under').waitFor()
        await shot('drop-hint')
        await page.mouse.up()
        await stands([['Home', 'Plan'], ['Costs', 'Ideas']])
        must((await page.locator('.pane-drop').count()) === 0, 'the drag has not ended')
        for (const file of Object.keys(NOTES)) must((await onDisk(file)) === NOTES[file], `${file} was changed by the drop`)
      })

      await step(at('on the right part one beside it, and in the middle it goes into the pane'), async () => {
        const drag = async (title, on, x, y) => {
          const box = await page.locator('.pane', { has: tab(on) }).boundingBox()
          await tab(title).dragTo(page.locator('.pane', { has: tab(on) }), { targetPosition: { x: box.width * x, y: box.height * y } })
        }
        await drag('Ideas', 'Costs', 0.92, 0.5)
        await stands([['Home', 'Plan'], ['Costs'], ['Ideas']])
        await fills('three columns')
        const names = await page.locator('.tab-title').evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().width)))
        must(names.every((wide) => wide >= 30), `the names of the tabs have no room: ${names}`)
        await shot('three-columns')
        await drag('Ideas', 'Costs', 0.4, 0.5)
        await stands([['Home', 'Plan'], ['Costs Ideas']])
        await drag('Ideas', 'Costs', 0.4, 0.95)
        await stands([['Home', 'Plan'], ['Costs', 'Ideas']])
      })
    } else {
      await step(at('a tab moves along its strip, into a new pane below and on to the next, without a mouse'), async () => {
        await run('Go to the pane on the right')
        await tab('Ideas').focus()
        await page.keyboard.press('Shift+ArrowLeft')
        await stands([['Home', 'Plan'], ['Ideas Costs']])
        await until(async () => (await page.evaluate(() => document.activeElement?.textContent)) === 'Ideas' || 'the focus is elsewhere', 'the focus')
        await page.keyboard.press('Shift+ArrowRight')
        await stands([['Home', 'Plan'], ['Costs Ideas']])
        await choose('Ideas', 'Move to a new pane below')
        await stands([['Home', 'Plan'], ['Costs', 'Ideas']])
        await until(async () => { const now = await focusIn(); return now === 'Ideas' || now }, 'the focus did not go along')
        await choose('Ideas', 'Move to the next pane')
        await stands([['Home Ideas', 'Plan'], ['Costs']])
        await until(async () => { const now = await focusIn(); return now === 'Ideas' || now }, 'the focus did not go along')
        await choose('Ideas', 'Move to the next pane')
        await choose('Ideas', 'Move to the next pane')
        await choose('Ideas', 'Move to a new pane below')
        await stands([['Home', 'Plan'], ['Costs', 'Ideas']])
      })
    }

    await step(at('the commands lead to the pane on every side, and the focus goes there'), async () => {
      await run('Go to the pane on the left')
      for (const [command, title] of [['above', 'Home'], ['on the right', 'Costs'], ['below', 'Ideas'], ['on the left', 'Plan']]) {
        await run(`Go to the pane ${command}`)
        await until(async () => { const now = await focusIn(); return now === title || now }, `the focus is not in ${title}`)
      }
    })

    await step(at('the splitters have keys, and a window of another size is filled as well'), async () => {
      const columns = page.getByRole('separator', { name: 'Resize panes' })
      const rows = page.getByRole('separator', { name: 'Resize the panes above and below' }).first()
      const before = await sizes()
      await columns.focus()
      for (let n = 0; n < 4; n += 1) await page.keyboard.press('ArrowRight')
      await rows.focus()
      for (let n = 0; n < 5; n += 1) await page.keyboard.press('ArrowUp')
      const after = await sizes()
      must(Math.abs(after[0][0] - before[0][0] - 96) <= 2 && Math.abs(after[0][1] - before[0][1] + 120) <= 2, `${JSON.stringify(before)} became ${JSON.stringify(after)}`)
      must(Math.abs(after[2][1] - before[2][1]) <= 1, 'the other column changed its heights too')
      if (by === 'mouse') {
        const box = await rows.boundingBox()
        await page.mouse.move(box.x + 60, box.y + 3)
        await page.mouse.down()
        await page.mouse.move(box.x + 60, box.y + 43, { steps: 5 })
        await page.mouse.up()
        must(Math.abs((await sizes())[0][1] - after[0][1] - 40) <= 2, 'the mouse moves it less or more')
      }
      await fills('resized')
      await page.setViewportSize({ width: width + 200, height: height + 100 })
      await fills('a larger window')
      await page.setViewportSize({ width, height })
      await fills('the first size')
      await shot('resized')
    })

    await step(at('after a reload it is the same'), async () => {
      const before = [await layout(), await sizes()]
      await page.reload({ waitUntil: 'networkidle' })
      await stands(before[0])
      const after = await sizes()
      must(isNear(after, before[1]), `${JSON.stringify(before[1])} became ${JSON.stringify(after)}`)
      must((await page.locator('.pane.is-active .tab.is-active .tab-title').textContent()) === 'Plan', 'another pane is used')
    })

    await step(at('and so it is after one while the server was away'), async () => {
      const before = await layout()
      const said = problems.length
      await context.route('**/api/**', (route) => route.abort())
      await page.reload({ waitUntil: 'networkidle' })
      await page.locator('.toast').first().waitFor()
      await until(async () => { const now = await page.locator('.statusbar button').first().innerText(); return /demo/i.test(now) || now }, 'the demo does not stand in')
      await context.unroute('**/api/**')
      // The browser writes down each address that did not answer.
      problems.splice(said)
      await page.reload({ waitUntil: 'networkidle' })
      await stands(before)
    })

    await step(at('the pane below stays when the one above closes, with its text and undo'), async () => {
      await page.locator('.pane', { has: tab('Plan') }).locator('.cm-content').click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type('Soon.')
      await until(async () => (await onDisk('Plan.md')).endsWith('Soon.') || 'not saved', 'the disk')
      await run('Go to the pane above')
      await run('Close pane')
      await stands([['Plan'], ['Costs', 'Ideas']])
      await until(async () => { const now = await focusIn(); return now === 'Plan' || now }, 'the work goes on elsewhere')
      await page.locator('.pane', { has: tab('Plan') }).locator('.cm-content').click()
      await page.keyboard.press('Control+z')
      await until(async () => (await onDisk('Plan.md')) === NOTES['Plan.md'] || (await onDisk('Plan.md')), 'undo is gone')
      await fills('a column of one')
    })

    await step(at('tabs by number, pinned, and closed around one'), async () => {
      for (const note of ['Home', 'Costs', 'Ideas']) await open(note, 'Control+Enter')
      await stands([['Plan Home Costs Ideas'], ['Costs', 'Ideas']])
      await areNamed('four tabs beside another pane')
      await run('Go to tab 1')
      await areNamed('the first of them')
      await run('Go to tab 2')
      await run('Pin or unpin tab')
      await run('Go to the last tab')
      await run('Close other tabs')
      await stands([['Home Ideas'], ['Costs', 'Ideas']])
      await run('Reopen closed tab')
      await until(async () => (await layout())[0][0].split(' ').length === 3 || (await layout()), 'nothing came back')
      await run('Go to tab 1')
      await run('Close tabs to the right')
      await stands([['Home'], ['Costs', 'Ideas']])
      await run('Go to the pane on the right')
    })

    await secondWindow('Costs')

    await step(at('what is closed leaves the focus in the pane that is used'), async () => {
      await open('Home', 'Control+Enter')
      await stands([['Home'], ['Costs Home', 'Ideas']])
      const lastOfTwo = page.locator('.pane.is-active .tab.is-active')
      if (by === 'mouse') await lastOfTwo.locator('.tab-close').click()
      else {
        await lastOfTwo.focus()
        await page.keyboard.press('Delete')
      }
      await stands([['Home'], ['Costs', 'Ideas']])
      await until(async () => { const now = await focusIn(); return now === 'Costs' || now }, 'the focus went away with the tab')
      await run('Go to the pane below')
      await run('Close tab')
      await stands([['Home'], ['Costs']])
      await until(async () => (await focusIn()) !== null || 'nowhere', 'the focus went away with the pane')
    })

    await step(at('on paper is the pane that is used, alone'), async () => {
      await page.locator('.pane.is-active').getByRole('button', { name: 'Preview view' }).click()
      await page.emulateMedia({ media: 'print' })
      const shown = await page.locator('.pane:visible').count()
      const words = await page.locator('.preview-host:visible').allTextContents()
      await page.emulateMedia({ media: null })
      must(shown === 1 && words.length === 1 && words[0].includes('Twelve chairs.'), `${shown} panes, ${JSON.stringify(words)}`)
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

if (SHOTS) await mkdir(SHOTS, { recursive: true })
const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
/** One of them, for whoever is at work on it. */
const only = process.env.SPACELINK_E2E_ONLY
try {
  for (const one of [
    { name: 'mouse', width: 1280, height: 800, by: 'mouse', theme: 'light' },
    { name: 'keyboard', width: 1280, height: 800, by: 'keys', theme: 'dark' },
    { name: 'phone', width: 390, height: 844, by: 'touch', theme: 'dark' },
    { name: 'phone in the light', width: 390, height: 844, by: 'touch', theme: 'light' },
  ]) {
    if (!only || only === one.name) await walk(browser, one)
  }
} finally {
  await browser.close()
}
process.exit(report(problems, 'panes') ? 1 : 0)
