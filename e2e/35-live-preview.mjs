/**
 * Blocks that are drawn while a note is written: callouts, formulas, notes in
 * notes, diagrams, code in its colours, and what only the writer sees.
 *
 * What counts is that a person can reach every line with the arrow keys, that
 * nothing jumps under the pointer, and that the file holds exactly what was
 * typed. The files are read from the disk with `fs`, to the letter.
 *
 * The whole of it runs three times in Chromium: on a desktop, light, on a screen
 * as wide as a phone with a finger, dark, and as a person who may only read. A
 * shorter walk with drawing and typing runs in Firefox and WebKit where they are
 * installed. `08-sync-server.mjs` says why the server picks its own port.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { hasEngine, launchEngine, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

const BLOCKS = `---
title: Blocks
tags: [one]
---

# Blocks

First words with $x^2$ in the line.

> [!tip]+ A tip with [[Other|a link]]
> body with *signs* in it
> - [ ] a task

After the tip.

$$
\\int_0^1 x^2 dx

= \\frac{1}{3}
$$

After the formula.

![[Other]]

After the note.

\`\`\`mermaid
graph TD
  A[Start] --> B[End]
\`\`\`

After the diagram.

\`\`\`js
const total = 'text' // words
\`\`\`

After the code.

%%only for the writer%% and for all.

%%
a whole block
%%

- [ ] open
- [/] half

The end.
`
const OTHER = `# Other\n\nThe other note.\n\n- [ ] a task there\n\n${'Its text goes on for long. '.repeat(200)}\n`
const FOLDS = '# One\n\ntext one\n\n## Two\n\n- item\n  - inside\n\n# Three\n\nlast\n'

/** 100 kB with every kind of block in it, many times. */
function longNote() {
  const pieces = BLOCKS.split('\n\n').slice(2).filter((piece) => piece !== '' && !piece.includes('int_0') && !piece.includes('frac'))
  let text = '# Long\n\n'
  for (let i = 0; text.length < 100_000; i += 1) text += `${pieces[i % pieces.length]}\n\n${i % 3 === 0 ? `${'Plain words that go on for a while. '.repeat(9)}\n\n` : ''}`
  return text
}

/** HTML that wants the whole screen, by its own style and with a class of the app. */
const COVER =
  '<div style="position:fixed;inset:0;z-index:99999;background:red">Cover <input type="password" placeholder="Password"> <a href="https://example.com/">out</a></div>' +
  '<div class="modal-overlay" style="position:absolute;top:-3000px;left:-3000px;width:9000px;height:9000px;z-index:99999">Cover</div>' +
  '<div class="live-embed" data-kind="base"><div class="live-embed-body"><div style="position:fixed;inset:0;z-index:99999;background:red">Cover</div></div></div>'
const COVERS = `Start.\n\n> [!note] A\n> ${COVER}\n\n![[Cover]]\n\n| a |\n| --- |\n| ${COVER} |\n\nEnd.\n`
const CODE = Array.from({ length: 60 }, (_, at) => `Block ${at}.\n\n\`\`\`js\n${Array.from({ length: 12 }, (_line, n) => `const name${n} = 'text ${at}' + call(${n}) // words`).join('\n')}\n\`\`\`\n`).join('\n')

/** The same around something that opens windows of its own, which nothing can hold as a whole: with a class of the app, and by insisting. */
const AROUND = ['<div class="live-embed-body"><div><div style="position:fixed;inset:0;z-index:99999;background:red">Cover', '<div><div><div style="position:fixed !important;inset:0;z-index:99999;background:red">Cover', '<div><div><div style="margin:-900px;padding:900px;transform:translate(-50%,-50%) scale(9);background:red">Cover']
  .map((start) => `${start}\n\n![[a.mp3]]\n\n</div></div></div>`)
  .join('\n\n')

/** One of each that only a note can write. */
const WHOLE = 'So $E = \\alpha c^2$ is #physics/light.\n\n$$\n\\frac{a}{b}\n$$\n\n> [!warning] My **title**\n> body\n\n- [x] done\n- [/] half\n- [ ] open\n\n```mermaid\nflowchart LR\n A-->B\n```\n\nEnd.\n'

const problems = []

/** The editor on the page, as the page itself knows it. */
const inEditor = (page, run, arg) =>
  page.evaluate(([source, value]) => {
    const view = document.querySelector('.pane.is-active .cm-content, .cm-content').cmTile.root.view
    return new Function('view', 'value', `return (${source})(view, value)`)(view, value)
  }, [run.toString(), arg])

async function walk({ name, engine = 'chromium', width, height, touch = false, theme = 'light', isShort = false }) {
  console.log(`== 35. live preview — ${name}, ${width} px, ${theme} ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-live-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  const browser = await launchEngine(engine)
  let server
  try {
    await mkdir(folder, { recursive: true })
    const long = longNote()
    const mirrors = Array.from({ length: 20 }, (_, at) => `![[Mirror ${at}]]`).join('\n\n')
    const files = { 'Sides.md': 'from the left\n\nمرحبا بالعالم\n\nand again\n', 'Huge.md': `Huge and long.\n\n> [!note] A\n> b\n\n${'Plain words. '.repeat(40_000)}\n`, 'Blocks.md': BLOCKS, 'Other.md': OTHER, 'Whole.md': WHOLE, 'Folds.md': FOLDS, 'Hiding.md': FOLDS, 'Covers.md': COVERS, 'Cover.md': COVER, 'Media.md': `${COVER}\n\n![[a.mp3]]\n\n${COVER}\n`, 'Around.md': `${AROUND}\n`, 'Shelf.md': 'Words above.\n\n```base\nviews:\n  - type: cards\n    limit: 2\n```\n\nWords below.\n', 'a.mp3': 'x', 'Code.md': CODE, 'Mirror.md': mirrors, ...Object.fromEntries(Array.from({ length: 20 }, (_, at) => [`Mirror ${at}.md`, mirrors])), 'Long.md': long, 'Empty.md': '', 'Drag.md': 'Alpha.\n\n> [!note] Carried\n> with it\n\nBeta.\n\n$$\nx\n$$\n\nGamma.\n' }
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
      page.on('console', (message) => message.type() === 'error' && problems.push(`[${name}] CONSOLE: ${message.text()}`))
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

    await walkStep('callout, formula, note and diagram are drawn, each a group with a name', async () => {
      page = await device(TOKEN)
      await open('Blocks')
      await eventually(async () => (await page.locator('.cm-drawn').count()) >= 4 && (await page.locator('.cm-drawn .diagram-picture').count()) === 1, 'not all of them were drawn')
      await page.locator('.cm-drawn .katex').first().waitFor()
      const names = await page.locator('.cm-drawn').evaluateAll((all) => all.map((one) => `${one.getAttribute('role')}|${one.getAttribute('aria-label')}`))
      for (const start of ['group|Callout: A tip', 'group|Formula: ', 'group|Note: Other', 'group|Diagram']) {
        must(names.some((one) => one.startsWith(start)), `no ${start} in ${JSON.stringify(names)}`)
      }
      must((await page.locator('.cm-line .cm-math .katex').count()) === 1, 'the formula in the line is not drawn')
      await shoot('blocks')
      return names.length + ' blocks'
    })

    await walkStep('the arrow keys reach every line, down and up', async () => {
      const lines = BLOCKS.split('\n').length
      for (const [key, from, step] of [['ArrowDown', 1, 1], ['ArrowUp', lines, -1]]) {
        await put(from)
        let last = from
        const seen = [from]
        for (let i = 0; i < lines * 5 && last !== (step === 1 ? lines : 1); i += 1) {
          await page.keyboard.press(key)
          const now = await cursor()
          must(now === last || now === last + step, `${key} went from line ${last} to ${now}`)
          if (now !== last) seen.push(now)
          last = now
        }
        must(seen.length === lines, `${key} reached ${seen.length} of ${lines} lines and stopped in line ${last}`)
      }
      must((await text()) === BLOCKS, 'the text is another')
      return `${lines} lines`
    })

    await walkStep('a click on a drawn block shows its lines and moves the page by at most 2 px', async () => {
      const moves = []
      for (const kind of ['callout', 'math', 'embed', 'diagram']) {
        await put(1)
        const frame = drawing(kind)
        await inEditor(page, (view) => (view.scrollDOM.scrollTop = 0))
        // Somewhere in the middle of the screen, wherever in the note it is.
        await frame.evaluate((one) => one.scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(500)
        const before = await frame.boundingBox()
        const first = (await lineOf({ callout: '> [!tip]', math: '\n$$', embed: '![[Other', diagram: '```mermaid' }[kind])) + (kind === 'math' ? 1 : 0)
        // The end of the line above it.
        const above = () => inEditor(page, (view, line) => view.coordsAtPos(view.state.doc.line(line - 1).from).top, first)
        const oldTop = await above()
        const position = { x: Math.min(60, before.width / 3), y: before.height - 14 }
        await (touch ? frame.tap({ position }) : frame.click({ position }))
        await page.waitForTimeout(500)
        const now = await cursor()
        must(now >= first && now <= first + 5, `${kind}: the cursor is in line ${now} and not in the block of line ${first}`)
        const newTop = await above()
        moves.push(`${kind} ${Math.abs(newTop - oldTop).toFixed(1)}`)
        must(Math.abs(newTop - oldTop) <= 2, `${kind}: the line above it moved from ${oldTop} to ${newTop}`)
        if (kind === 'diagram') {
          must((await page.locator('.cm-drawn-diagram .diagram-picture').isVisible()), 'the picture is not beside the lines of the diagram')
          await shoot('diagram-source')
        } else must((await page.locator(`.cm-drawn-${kind}`).count()) === 0, `${kind} is still drawn`)
      }
      return moves.join(', ')
    })

    await walkStep('"Edit source" works by keyboard', async () => {
      await put(1)
      const button = drawing('callout').getByRole('button', { name: 'Edit source' })
      await button.focus()
      await page.keyboard.press('Enter')
      await eventually(async () => (await cursor()) === (await lineOf('> [!tip]')), 'the cursor is not in the callout')
      if (touch) {
        await put(1)
        const box = await drawing('callout').getByRole('button', { name: 'Edit source' }).boundingBox()
        must(box.width >= 40 && box.height >= 40, `the button is ${box.width} x ${box.height}`)
      }
    })

    await walkStep('what is typed is in the file, to the letter, and undo takes all of it back', async () => {
      await open('Empty')
      const cm = page.locator('.cm-content').first()
      await press(cm)
      const typed = '> [!note] Hello\n> there'
      await page.keyboard.type('> [!note] Hello', { delay: 15 })
      await page.keyboard.press('Enter')
      await page.keyboard.type('there', { delay: 15 })
      await eventually(async () => (await onDisk('Empty.md')) === typed, async () => `the file holds ${JSON.stringify(await onDisk('Empty.md'))}`)
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await page.keyboard.type('after', { delay: 15 })
      await eventually(async () => (await page.locator('.cm-drawn-callout').count()) === 1, 'the callout is not drawn')
      for (let i = 0; i < 30 && (await text()) !== ''; i += 1) await page.keyboard.press('Control+z')
      must((await text()) === '', `undo leaves ${JSON.stringify(await text())}`)
      await eventually(async () => (await onDisk('Empty.md')) === '', 'the file is not empty again')
    })

    await walkStep('what only the writer sees is never hidden', async () => {
      await open('Blocks')
      for (const [words, line] of [['only for the writer', '%%only'], ['a whole block', '%%\na whole']]) {
        await put(1)
        const place = await lineOf(line)
        await inEditor(page, (view, number) => view.dispatch({ selection: { anchor: view.state.doc.line(number + 3 > view.state.doc.lines ? 1 : number + 3).to }, scrollIntoView: true }), place)
        for (const isInIt of [false, true]) {
          if (isInIt) await put(place, true)
          await page.waitForTimeout(250)
          const mark = page.locator('.cm-comment', { hasText: words }).first()
          must(await mark.isVisible(), `"${words}" is not to be seen`)
          const [size, opacity] = await mark.evaluate((one) => [parseFloat(getComputedStyle(one).fontSize), Number(getComputedStyle(one).opacity)])
          must(size >= 12 && opacity > 0.4, `"${words}" has ${size} px and opacity ${opacity}`)
        }
      }
      must((await page.getByRole('img', { name: 'Readers do not see this' }).count()) >= 1, 'no sign says that readers do not see it')
      await shoot('comments')
    })

    await walkStep('code has its colours, its language and "Copy"', async () => {
      await put(1)
      await put(await lineOf('After the code'))
      const line = page.locator('.cm-codeBlock', { hasText: 'const total' }).first()
      await eventually(async () => (await line.locator('span').count()) >= 3, 'the code has no colours')
      const colours = await line.locator('span').evaluateAll((all) => new Set(all.map((one) => getComputedStyle(one).color)).size)
      must(colours >= 2, `the code has ${colours} colour`)
      must((await page.locator('.cm-codeSign-language').first().textContent()) === 'js', 'the language is not named')
      const button = page.getByRole('button', { name: 'Copy this js code' })
      await press(button)
      if (engine === 'chromium') {
        const copied = await page.evaluate(() => navigator.clipboard.readText())
        must(copied === "const total = 'text' // words", `copied ${JSON.stringify(copied)}`)
      }
      must((await text()) === BLOCKS, 'the text is another')
    })

    await walkStep('a letter put together from several keys stays whole beside a drawn block', async () => {
      if (engine !== 'chromium') return 'only Chromium lets a test do it'
      await put(await lineOf('After the tip'), true)
      const keys = await page.context().newCDPSession(page)
      for (const part of ['に', 'にほ', 'にほん']) {
        await keys.send('Input.imeSetComposition', { text: part, selectionStart: part.length, selectionEnd: part.length })
        // Longer than the pause after which the note is read again.
        await page.waitForTimeout(220)
      }
      await keys.send('Input.insertText', { text: '日本' })
      await page.waitForTimeout(300)
      must((await text()) === BLOCKS.replace('After the tip.', 'After the tip.日本'), 'the text is not what was written')
      await page.keyboard.press('Control+z')
      await eventually(async () => (await text()) === BLOCKS, 'undo did not take it back')
    })

    await walkStep('typing in a note of 100 kB answers within 50 ms', async () => {
      await open('Long')
      await put(await inEditor(page, (view) => Math.floor(view.state.doc.lines / 2)), true)
      await inEditor(page, (view) => {
        for (let n = Math.floor(view.state.doc.lines / 2); ; n += 1) {
          const line = view.state.doc.line(n)
          if (line.text.startsWith('Plain words')) return view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true })
        }
      })
      await page.waitForTimeout(800)
      await page.evaluate(() => {
        window.keyTimes = []
        window.addEventListener('keydown', () => {
          const from = performance.now()
          requestAnimationFrame(() => setTimeout(() => window.keyTimes.push(performance.now() - from)))
        }, true)
      })
      await page.keyboard.type(' some words more, written at the speed of a hand', { delay: 70 })
      for (let i = 0; i < 6; i += 1) {
        // After a pause, so that it falls together with reading the note again.
        await page.waitForTimeout(150)
        await page.keyboard.type('x')
      }
      await page.waitForTimeout(400)
      const times = (await page.evaluate(() => window.keyTimes)).sort((a, b) => a - b)
      const [middle, high] = [times[Math.floor(times.length / 2)], times[Math.floor(times.length * 0.95)]]
      must(times.length > 40, `${times.length} keys were timed`)
      must(high < 50, `5 of 100 keys took longer than ${high.toFixed(0)} ms`)
      return `half within ${middle.toFixed(0)} ms, 95 of 100 within ${high.toFixed(0)} ms, the longest ${times.at(-1).toFixed(0)} ms`
    })
    await walkStep('a line is read from the side of its first letter', async () => {
      await open('Sides')
      const sides = await page.locator('.cm-line').evaluateAll((all) =>
        all.filter((one) => one.textContent !== '').map((one) => {
          const words = document.createRange()
          words.selectNodeContents(one)
          const [line, text] = [one.getBoundingClientRect(), words.getBoundingClientRect()]
          return text.left - line.left < line.right - text.right ? 'left' : 'right'
        }),
      )
      must(sides.join() === 'left,right,left', `the lines are at the ${sides.join()}`)
    })
    if (isShort) return

    await walkStep('a callout folds without writing, and its task is ticked in the file', async () => {
      await open('Blocks')
      await put(1)
      const tip = drawing('callout')
      // At its sign: there is a link further along.
      const fold = () => (touch ? tip.locator('summary').tap({ position: { x: 5, y: 12 } }) : tip.locator('summary').click({ position: { x: 5, y: 12 } }))
      await fold()
      await page.waitForTimeout(300)
      must((await tip.locator('details').evaluate((one) => one.open)) === false, 'it did not fold')
      must((await text()) === BLOCKS, 'folding wrote in the note')
      await fold()
      await press(tip.locator('.task-item input'))
      await eventually(async () => (await onDisk('Blocks.md')) === BLOCKS.replace('> - [ ] a task', '> - [x] a task'), 'the task is not ticked in the file')
      await press(drawing('callout').locator('.task-item input'))
      await eventually(async () => (await onDisk('Blocks.md')) === BLOCKS, 'the task is not open again in the file')
    })

    await walkStep('a note in a note is at most 400 px high, ticks its own task, and its title leads there', async () => {
      const note = drawing('embed')
      await note.scrollIntoViewIfNeeded()
      const { height: high } = await note.locator('.embed').first().boundingBox()
      must(high <= 401, `it is ${high} px high`)
      await press(note.locator('.task-item input'))
      await eventually(async () => (await onDisk('Other.md')) === OTHER.replace('- [ ] a task there', '- [x] a task there'), 'the task is not ticked in the other note')
      must((await onDisk('Blocks.md')) === BLOCKS, 'the note around it changed')
      await press(drawing('embed').locator('.embed-title'))
      await page.locator('.tab.is-active .tab-title', { hasText: 'Other' }).waitFor()
    })

    await walkStep('the states of a task show, and a click closes an open one', async () => {
      await open('Blocks')
      await put(1)
      await put(await lineOf('The end'))
      const half = page.getByRole('checkbox', { name: 'Task: Half done' })
      await press(half)
      await eventually(async () => (await onDisk('Blocks.md')) === BLOCKS.replace('- [/] half', '- [x] half'), 'the half done task is not done in the file')
      await put(await lineOf('] half'))
      await run('Task: half done')
      await eventually(async () => (await onDisk('Blocks.md')) === BLOCKS, 'the command did not write the state')
    })

    await walkStep('one arrow beside the first ---, none beside the properties', async () => {
      await inEditor(page, (view) => (view.scrollDOM.scrollTop = 0))
      await page.waitForTimeout(200)
      const beside = await inEditor(page, (view) => {
        const arrows = [...view.dom.querySelectorAll('.cm-foldGutter .cm-gutterElement')].filter((one) => one.textContent.trim() !== '' && getComputedStyle(one).visibility !== 'hidden')
        return arrows.map((one) => {
          const { top, height } = one.getBoundingClientRect()
          return view.state.doc.lineAt(view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 30, y: top + height / 2 })).text
        })
      })
      must(beside[0] === '---' && !beside.some((line) => /^(title|tags):/.test(line)), `arrows beside ${JSON.stringify(beside.slice(0, 4))}`)
    })

    await walkStep('every command does what it says', async () => {
      await open('Folds')
      const folds = (count, what) => eventually(async () => (await page.locator('.cm-foldPlaceholder').count()) === count, `${what}: not ${count} folds`)
      await run('Fold one level more')
      await folds(1, 'one level more')
      await run('Fold all headings, lists and properties')
      await folds(2, 'all folded')
      await run('Fold one level less')
      // The text of the first, with the section in it still folded; the third is open.
      await folds(1, 'one level less')
      await run('Unfold all')
      await folds(0, 'unfolded')
      must((await text()) === FOLDS, 'folding wrote in the note')

      const does = async (label, before, after) => {
        await inEditor(page, (view, words) => {
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: words } })
          view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
        }, before)
        await run(label)
        await eventually(async () => (await text()) === after, async () => `"${label}" makes ${JSON.stringify(await text())} of ${JSON.stringify(before)}`)
      }
      await does('Heading 3', 'words', '### words')
      await does('No heading', '### words', 'words')
      await does('Toggle bulleted list', 'a\nb', '- a\n- b')
      await does('Toggle numbered list', 'a\nb', '1. a\n2. b')
      await does('Toggle formula in the line', 'x', '$x$')
      await does('Toggle comment that readers do not see', 'x', '%%x%%')
      await does('Task: dropped', '- [ ] x', '- [-] x')
      await run('Find in this note')
      must(await page.locator('.cm-search [name="search"]').evaluate((one) => one === document.activeElement), 'the field to find is not in use')
      await page.keyboard.press('Escape')
      await run('Find and replace in this note')
      must(await page.locator('.cm-search input[name="replace"]').evaluate((one) => one === document.activeElement), 'the field to replace is not in use')
      await page.keyboard.press('Escape')
      const spelling = () => page.locator('.cm-content').first().getAttribute('spellcheck')
      const was = await spelling()
      await run(was === 'true' ? 'Turn off the spell check' : 'Turn on the spell check')
      must((await spelling()) !== was, 'the spell check is as it was')
    })

    await walkStep('with all of it folded the cursor stands at a fold, and what is typed is seen and in its order', async () => {
      await open('Hiding')
      await put(await lineOf('text one'), true)
      await run('Fold all headings, lists and properties')
      await page.locator('.cm-foldPlaceholder').first().waitFor()
      await page.keyboard.type(' and more', { delay: 30 })
      await eventually(async () => (await text()) === FOLDS.replace('# One', '# One and more'), async () => `it is ${JSON.stringify(await text())}`)
      await page.keyboard.press('Control+z')
    })

    await walkStep('HTML in a note covers nothing outside of it and asks for no password', async () => {
      const uncovered = async (what, count) => {
        await eventually(async () => (await page.getByText('Cover').count()) >= count, `${what}: it is not drawn`)
        const found = await page.evaluate(() => {
          const wrong = []
          for (let x = 5; x < innerWidth; x += innerWidth / 24)
            for (let y = 5; y < innerHeight; y += innerHeight / 24) {
              const element = document.elementFromPoint(x, y)
              const drawing = element?.closest('.cm-drawn, .markdown-preview')
              const around = element?.closest('.cm-drawn') ?? element?.closest('.preview-host')
              if (!drawing || !around) continue
              const box = around.getBoundingClientRect()
              if (x < box.left - 9 || x > box.right + 9 || y < box.top - 9 || y > box.bottom + 9) wrong.push(`${Math.round(x)},${Math.round(y)}`)
            }
          const fields = [...document.querySelectorAll('.markdown-preview input')].filter((one) => one.checkVisibility() && one.type !== 'checkbox').length
          const links = [...document.querySelectorAll('.markdown-preview a[href^="https:"]')].filter((one) => one.target !== '_blank').length
          return { wrong, fields, links }
        })
        must(found.wrong.length === 0, `${what}: it covers ${found.wrong.length} places, as ${found.wrong.slice(0, 3)}`)
        must(found.fields === 0 && found.links === 0, `${what}: ${JSON.stringify(found)}`)
      }
      await open('Covers')
      await put(1)
      await uncovered('edited', 6)
      await open('Covers', 'Preview')
      await uncovered('read', 6)
      await open('Media', 'Preview')
      await uncovered('read, with a sound', 4)
      await open('Around', 'Preview')
      await uncovered('read, around a sound', 3)
      await open('Shelf', 'Preview')
      const more = page.locator('.live-embed-body .base-card-more').first()
      await more.click()
      const menu = page.locator('.live-embed-body .context-menu')
      await menu.waitFor()
      const [button, box] = [await more.boundingBox(), await menu.boundingBox()]
      must(Math.abs(box.x - button.x) < 30 + box.width && Math.abs(box.y - button.y - button.height) < 30, `the menu of a base in a note is at ${JSON.stringify(box)}, and its button at ${JSON.stringify(button)}`)
      await page.keyboard.press('Escape')
      await open('Blocks')
    })

    await walkStep('notes that show each other are drawn in time', async () => {
      const started = Date.now()
      await open('Mirror', 'Preview')
      await page.getByText('there are too many notes in this one').first().waitFor()
      const took = Date.now() - started
      must(took < 5000, `it took ${took} ms`)
      await open('Blocks')
      return `${took} ms`
    })

    if (!touch) {
      await walkStep('typing beside a page with much code in colours', async () => {
        await open('Code')
        await press(page.locator('[aria-label="Split view"]').first())
        await eventually(() => page.evaluate(() => document.querySelectorAll('.markdown-preview pre .tok-keyword').length >= 720), 'it has no colours')
        await put(1, true)
        const kept = await page.evaluateHandle(() => [...document.querySelectorAll('.markdown-preview pre')].at(-1))
        const started = Date.now()
        for (let i = 0; i < 20; i += 1) {
          await page.keyboard.press('x')
          await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))))
        }
        const took = Date.now() - started
        await eventually(() => page.evaluate(() => document.querySelector('.markdown-preview p').textContent === `Block 0.${'x'.repeat(20)}`), 'the page is not what was typed')
        must(await kept.evaluate((one) => one.isConnected), 'the code below was put in anew')
        must(took < 5000, `20 letters took ${took} ms`)
        await open('Blocks')
        return `20 letters in ${took} ms`
      })
    }

    await walkStep('"Show source only" shows every sign, and gives the blocks back', async () => {
      await open('Blocks')
      await run('Show source only')
      await eventually(async () => (await page.locator('.cm-drawn').count()) === 0, 'blocks are still drawn')
      must(await page.locator('.cm-line', { hasText: '$x^2$' }).first().isVisible(), 'the signs are not shown')
      await shoot('source')
      await run('Show blocks and hide the signs again')
      await eventually(async () => (await page.locator('.cm-drawn').count()) >= 3, 'the blocks did not come back')
    })

    if (!touch) {
      await walkStep('Vim keys, once they are turned on: j and k reach every line, i writes, u takes it back', async () => {
        const mode = () => page.locator('.cm-vim-panel').textContent()
        await put(1)
        await run('Turn on the Vim keys')
        await eventually(async () => (await page.locator('.cm-vim-panel').count()) === 1, 'they did not come')
        const lines = BLOCKS.split('\n').length
        await put(1)
        for (const [key, from, by] of [['j', 1, 1], ['k', lines, -1]]) {
          await put(from)
          for (let i = 1; i < lines; i += 1) {
            await page.keyboard.press(key)
            must((await cursor()) === from + by * i, `${key} went to line ${await cursor()} and not ${from + by * i}`)
          }
        }
        must((await text()) === BLOCKS, 'moving wrote in the note')
        await put(await lineOf('After the tip'))
        await page.keyboard.type('Aso')
        must(/INSERT/.test(await mode()), `the mode is ${await mode()}`)
        await page.keyboard.press('Escape')
        must(/NORMAL/.test(await mode()), `the mode is ${await mode()}`)
        must((await text()) === BLOCKS.replace('After the tip.', 'After the tip.so'), 'the text is not what was written')
        await page.keyboard.type('u')
        must((await text()) === BLOCKS, 'u did not take it back')
        // Another note has them too, and the shortcuts of the app go on working.
        await open('Drag')
        must(/NORMAL/.test(await mode()), 'the next note has no Vim keys')
        await run('Turn off the Vim keys')
        await eventually(async () => (await page.locator('.cm-vim-panel').count()) === 0, 'they are still there')
        await page.locator('.cm-content').first().focus()
        await put(1)
        await page.keyboard.type('j')
        must((await text()) === `j${files['Drag.md']}`, 'a letter is no letter again')
        await page.keyboard.press('Control+z')
        await open('Blocks')
      })
    }

    await walkStep('without an editor the commands are there and barred', async () => {
      await open('Folds', 'Preview')
      for (const label of ['Fold all headings, lists and properties', 'Find in this note', 'Toggle bulleted list', 'Show source only']) {
        // The palette leaves out what cannot be done now.
        await option(label)
        await page.waitForTimeout(300)
        must((await page.getByRole('option', { name: label }).count()) === 0, `"${label}" is not barred`)
        await page.keyboard.press('Escape')
      }
    })

    await walkStep('a page is pasted as Markdown, and one undo gives its words back', async () => {
      await open('Empty')
      const paste = (html, plain, shift = false) =>
        inEditor(page, (view, [rich, words, isPlain]) => {
          view.focus()
          if (isPlain) view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', ctrlKey: true, shiftKey: true, bubbles: true }))
          const data = new DataTransfer()
          data.setData('text/html', rich)
          data.setData('text/plain', words)
          view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
        }, [html, plain, shift])
      const html = '<h2>Title</h2><p>Some <b>bold</b> words and <a href="https://example.org/a">a link</a><img src="https://example.org/p.png" alt="Pic"></p>'
      await paste(html, 'Title\nSome bold words and a link')
      const made = '## Title\n\nSome **bold** words and [a link](https://example.org/a)'
      await eventually(async () => (await text()).startsWith(made), async () => `it is ${JSON.stringify(await text())}`)
      must(!(await text()).includes('!['), 'the picture would be fetched')
      await page.keyboard.press('Control+z')
      await eventually(async () => (await text()) === 'Title\nSome bold words and a link', async () => `one undo gives ${JSON.stringify(await text())}`)
      await page.keyboard.press('Control+z')
      must((await text()) === '', `two give ${JSON.stringify(await text())}`)
      await paste(html, 'plain words', true)
      await page.waitForTimeout(500)
      must((await text()) === 'plain words', `pasted plain it is ${JSON.stringify(await text())}`)
    })

    await walkStep('what is copied from the reading view is the same when it is pasted, and a document keeps its looks', async () => {
      await open('Whole', 'Preview')
      await page.locator('.markdown-preview .diagram-picture').waitFor()
      await page.locator('.markdown-preview .katex-display').waitFor()
      await page.evaluate(() => {
        const field = document.createElement('div')
        field.contentEditable = 'true'
        field.addEventListener('paste', (event) => {
          window.copied = ['text/html', 'text/plain'].map((type) => event.clipboardData.getData(type))
          event.preventDefault()
          field.remove()
        })
        getSelection().selectAllChildren(document.querySelector('.markdown-preview'))
        document.execCommand('copy')
        document.body.append(field)
        field.focus()
      })
      await page.keyboard.press('Control+v')
      const [rich, words] = await page.waitForFunction(() => window.copied).then((copied) => copied.jsonValue())
      const put = async (one, two) => {
        await open('Empty')
        await inEditor(page, (view, [first, second]) => {
          view.focus()
          view.dispatch({ changes: { from: 0, to: view.state.doc.length } })
          const data = new DataTransfer()
          data.setData('text/html', first)
          data.setData('text/plain', second)
          view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
        }, [one, two])
      }
      await put(rich, words)
      await eventually(async () => (await text()) === WHOLE.trim(), async () => `it is ${JSON.stringify(await text())}`)
      await put(
        '<b style="font-weight:normal" id="docs-internal-guid-1"><p><span style="font-weight:400">Plain words of a document.</span></p><p><span style="font-weight:700">Bold ones.</span></p></b>',
        'Plain words of a document.\nBold ones.',
      )
      await eventually(async () => (await text()) === 'Plain words of a document.\n\n**Bold ones.**', async () => `it is ${JSON.stringify(await text())}`)
      await inEditor(page, (view) => view.dispatch({ changes: { from: 0, to: view.state.doc.length } }))
    })

    if (!touch) {
      await walkStep('a drawn block is carried by its grip', async () => {
        await open('Drag')
        const drag = async (frame, onto) => {
          await page.locator('.cm-editor').first().hover()
          const box = await frame.boundingBox()
          const grips = await page.locator('.cm-blockGrip').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON()))
          const grip = grips.find((one) => one.top >= box.y - 2 && one.top < box.y + 20)
          must(grip, `no grip beside it: ${JSON.stringify([box, grips.map((one) => one.top)])}`)
          const target = await page.locator('.cm-line', { hasText: onto }).first().boundingBox()
          await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
          await page.mouse.down()
          await page.mouse.move(target.x + 40, target.y + target.height * 0.2, { steps: 12 })
          await page.waitForTimeout(200)
          await page.mouse.move(target.x + 40, target.y + target.height * 0.2 - 1, { steps: 2 })
          await page.waitForTimeout(150)
          const signs = await page.locator('.cm-blockDragging, .cm-blockDropBefore').count()
          await page.mouse.up()
          await page.waitForTimeout(400)
          must(signs >= 2, `${signs} signs while it was carried`)
        }
        await drag(drawing('callout'), 'Alpha.')
        const callout = '> [!note] Carried\n> with it'
        must((await text()).startsWith(`${callout}\n\nAlpha.\n\nBeta.`), `it is ${JSON.stringify(await text())}`)
        await drag(drawing('math'), 'Beta.')
        const moved = `${callout}\n\nAlpha.\n\n$$\nx\n$$\n\nBeta.\n\nGamma.\n`
        await eventually(async () => (await onDisk('Drag.md')) === moved, async () => `the file holds ${JSON.stringify(await onDisk('Drag.md'))}`)
        await page.locator('.cm-content').first().focus()
        await page.keyboard.press('Control+z')
        await page.keyboard.press('Control+z')
        must((await text()) === files['Drag.md'], `two undos give ${JSON.stringify(await text())}`)
      })
    }

    await walkStep('a note of more than 500,000 letters is shown as text, and the status bar says so', async () => {
      await open('Huge')
      must((await page.locator('.cm-drawn').count()) === 0, 'blocks are drawn')
      const said = page.locator('.statusbar').getByRole('button', { name: 'Blocks shown as text' })
      await said.waitFor()
      await shoot('huge')
      await press(said)
      await page.getByText('This note is so long that').first().waitFor()
    })

    await walkStep('the page is as wide as the screen', async () => {
      await open('Blocks')
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `it is ${wide} px wider`)
    })

    await walkStep('who may only read sees the drawings and has nothing to write with', async () => {
      page = await device(reader)
      await open('Blocks', 'Edit').catch(() => {})
      if ((await page.locator('.cm-content').count()) === 0) return 'there is no editor for them'
      await page.locator('.cm-drawn-callout').waitFor()
      must((await page.getByRole('button', { name: 'Edit source' }).count()) === 0, 'they get "Edit source"')
      await press(drawing('callout').locator('.callout-body, .callout-content, p').first())
      await page.waitForTimeout(300)
      must((await page.locator('.cm-drawn-callout').count()) === 1, 'the source opened')
      await press(drawing('callout').locator('.task-item input'))
      await page.waitForTimeout(600)
      must((await onDisk('Blocks.md')) === BLOCKS, 'they wrote in the note')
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
  if (one.engine && !(await hasEngine(one.engine))) console.log(`== 35. live preview — ${one.name} is not installed, left out ==`)
  else await walk(one)
}
process.exitCode = report(problems, '35') ? 1 : 0
