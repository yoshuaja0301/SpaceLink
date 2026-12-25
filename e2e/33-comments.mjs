/**
 * Comments beside a paragraph and beside a card: a person asks, an AI answers,
 * and the comment goes once it is dealt with, and comes back when that was a
 * mistake.
 *
 * A comment is text in the note, so what counts is what the files hold: they
 * are read from the disk with `fs`, to the letter. The AI has a key of its own
 * and answers in a note through a program of its own (`aiApp.mjs` says which);
 * without a built one, and in a canvas, it does it by plain requests with the
 * same key, and the suite says so. Another AI has to ask first, and a person may
 * only read.
 *
 * The whole of it runs twice, on a desktop, mostly by keyboard, and on a screen
 * as wide as a phone. `08-sync-server.mjs` says why the server picks its own port.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { App, memoryProgram } from './aiApp.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

const PLAN = [
  '---',
  'status: draft',
  '---',
  '# Opening',
  '',
  'The shop opens in May.',
  '',
  'The bank pays for the oven, and we pay for the tables.',
  '',
  '- [ ] Call the baker',
  '- [ ] Paint the door',
  '',
  '## Later',
  '',
  'A second shop, perhaps.',
  '',
].join('\n')
const BOARD = {
  nodes: [
    { id: 'aaaaaaaaaaaaaaa1', type: 'text', x: 0, y: 0, width: 260, height: 120, text: 'Rent a van' },
    { id: 'aaaaaaaaaaaaaaa2', type: 'text', x: 0, y: 200, width: 260, height: 120, text: 'Buy tables' },
  ],
  edges: [],
}
const TIME = /\d{4}-\d\d-\d\d \d\d:\d\d/g

const problems = []

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 33. comments — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-comments-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  const contexts = []
  let server
  let app = null

  const command = async (...args) => {
    const { code, out, err } = await runCli([...where, ...args])
    must(code === 0, `${args.join(' ')} exited with ${code}: ${err}`)
    return out
  }
  const newKey = async (...args) => {
    const key = /\bslk_[\w-]{43}(?![\w-])/.exec(await command('--vault', folder, ...args))?.[0]
    must(key, 'no key was given')
    return key
  }

  try {
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'Plan.md'), PLAN)
    await writeFile(join(folder, 'Board.canvas'), JSON.stringify(BOARD, null, '\t'))
    server = spawnServer(['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`

    /* ---- the AIs ------------------------------------------------------------- */

    const claude = await newKey('--add-ai', 'Claude Code', '--access', 'write')
    const careful = await newKey('--add-ai', 'Careful', '--access', 'propose')
    const rina = await newKey('--add-person', 'Rina', '--access', 'read')

    const file = (note) => `${origin}/api/file?path=${encodeURIComponent(note)}`
    const byRequest = async (key, note, change) => {
      const headers = { authorization: `Bearer ${key}` }
      for (;;) {
        const there = await fetch(file(note), { headers })
        const answer = await fetch(file(note), {
          method: 'PUT',
          headers: { ...headers, 'if-match': there.headers.get('etag') },
          body: change(await there.text()),
        })
        // Somebody wrote in it since: read it again, as an AI app does.
        if (![409, 412].includes(answer.status)) return answer.status
      }
    }
    const minutes = (offset = 0) => {
      const now = new Date(Date.now() + offset * 60_000)
      const two = (part) => String(part).padStart(2, '0')
      return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`
    }
    /** The AI puts `added` in the place of `old`, which holds it. */
    const writes = async (old, now) => {
      if (app) {
        const { ok, said } = await app.does('edit_note', { path: 'Plan.md', old_text: old, new_text: now })
        must(ok, `it was told ${said}`)
        return
      }
      const status = await byRequest(claude, 'Plan.md', (text) => {
        must(text.includes(old), `Plan.md does not hold ${old}`)
        return text.replace(old, now)
      })
      must(status < 300, `the server answered ${status}`)
    }

    /* ---- the people ------------------------------------------------------------ */

    const device = async (token, theme = 'dark') => {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch })
      contexts.push(context)
      context.setDefaultTimeout(15_000)
      const page = await context.newPage()
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      // The copy a refused save leaves is taken away at once, maybe while the app still reads it. The steps look whether one stays.
      const isCopyGone = (status, url) => status === 404 && /\/api\/file\?path=Plan \(conflict [^()]*\)\.md$/.test(decodeURIComponent(url))
      page.on('console', (message) => {
        if (isCopyGone(Number(/status of (\d+)/.exec(message.text())?.[1]), message.location().url)) return
        // Two that write in one note at once: that is what 409 and 412 are for. And two steps are offline.
        if (message.type() === 'error' && !/status of 4(09|12)|ERR_INTERNET_DISCONNECTED/.test(message.text())) problems.push(`[${name}] CONSOLE: ${message.text()}`)
      })
      page.on('response', (response) => {
        if (response.status() >= 400 && ![409, 412].includes(response.status()) && !isCopyGone(response.status(), response.url())) problems.push(`[${name}] HTTP ${response.status()} ${response.url()}`)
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
    const eventually = async (page, check, what) => {
      const deadline = Date.now() + 15_000
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await page.waitForTimeout(100)
      }
    }
    const holds = (page, note, check, what) =>
      eventually(
        page,
        async () => check(await onDisk(note)),
        async () => `${what}: ${note} holds ${JSON.stringify(await onDisk(note))}`,
      )
    const press = (target) => (touch ? target.tap() : target.click())
    const run = async (page, label) => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette-input, .command-palette input').first()
      await field.waitFor()
      await field.fill(label)
      await press(page.getByRole('option', { name: label }).first())
    }
    const open = async (page, path) => {
      await page.keyboard.press('Control+o')
      const field = page.locator('.palette input, [role="combobox"]').first()
      await field.waitFor()
      // It shows a note by its name, without the ending.
      const shown = path.replace(/\.md$/, '')
      await field.fill(shown)
      await press(page.getByRole('option', { name: new RegExp(shown) }).first())
      await page.locator('.tab.is-active .tab-title', { hasText: /Plan|Opening|Board/ }).first().waitFor()
    }
    const mode = (page, which) => press(page.locator(`[aria-label="${which} view"]`).first())
    const panel = (page) => page.locator('.comments-panel')
    const one = (page, text) => panel(page).getByRole('article').filter({ hasText: text })
    /** The panel, wherever the sidebar is; on a phone it lies over the note. */
    const showPanel = async (page) => {
      if (await panel(page).isVisible()) return
      const tab = page.getByRole('tab', { name: 'Comments', exact: true })
      const tabs = page.getByRole('tab', { name: 'Backlinks', exact: true }).or(tab)
      const more = page.locator('.right-sidebar').getByRole('button', { name: /more panels?$/ })
      if (!(await tabs.or(more).first().isVisible())) await run(page, 'Toggle right sidebar')
      await tabs.or(more).first().waitFor()
      if (await tab.isVisible()) await press(tab)
      else {
        // Where there is no room for it, it is in the menu behind "4 more".
        await press(more)
        await press(page.getByRole('menuitem', { name: 'Comments', exact: true }))
      }
      await panel(page).waitFor()
    }
    const hidePanel = async (page) => {
      if (touch && (await panel(page).isVisible())) await run(page, 'Toggle right sidebar')
      if (touch) await panel(page).waitFor({ state: 'hidden' })
    }
    /** The cursor in the line that holds `text`. */
    const into = async (page, text) => {
      await press(page.locator('.cm-line', { hasText: text }).first())
      await page.keyboard.press('End')
    }
    const askHere = async (page) => {
      if (!touch) return run(page, 'Comment on this')
      await press(page.getByRole('button', { name: 'More options' }).last())
      await press(page.getByRole('menuitem', { name: 'Comment on this' }))
    }
    const all = (page) => page.getByRole('dialog', { name: 'All comments' })
    const question = (page) => page.getByRole('dialog', { name: 'What do you want to say?' })
    const shoot = async (page, what) => {
      if (!SHOTS) return
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme })
        await page.waitForTimeout(250)
        await page.screenshot({ path: join(SHOTS, `${name}-${what}-${theme}.png`) })
      }
    }
    const mustFit = async (page) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      const inside = await panel(page).evaluate((element) => element.parentElement.scrollWidth - element.parentElement.clientWidth)
      must(inside <= 0, `the comments are ${inside}px wider than their panel`)
      if (!touch) return
      const low = await panel(page).locator('button:visible').evaluateAll((buttons) =>
        buttons.filter((button) => button.getBoundingClientRect().height < 36).map((button) => button.textContent),
      )
      must(low.length === 0, `too low to touch: ${JSON.stringify(low)}`)
      const [answer, done] = await Promise.all(
        ['Answer', 'Done'].map((label) => panel(page).getByRole('button', { name: label, exact: true }).first().boundingBox()),
      )
      must(answer.height >= 40 && done.height >= 40 && answer.y === done.y, `the two buttons are at ${JSON.stringify([answer, done])}`)
    }

    /* ---- the walk ---------------------------------------------------------------- */

    let page
    let steps = 0
    /** One step, with a picture of the screen it stopped at. */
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
    await walkStep('a note without comments says how to write one', async () => {
      page = await device(TOKEN)
      await open(page, 'Plan.md')
      await mode(page, 'Preview')
      await showPanel(page)
      await panel(page).getByText('No comments here. To write one, change to Edit first.').waitFor()
      await hidePanel(page)
      await mode(page, 'Edit')
      await showPanel(page)
      await panel(page).getByText('No comments here. To write one, put the cursor in a paragraph and choose "Comment on this".').waitFor()
      await hidePanel(page)
    })

    let asked
    await walkStep('a person writes one under the paragraph the cursor is in', async () => {
      await into(page, 'The bank pays')
      await askHere(page)
      await question(page).getByText('The bank pays for the oven').waitFor()
      const field = question(page).getByRole('textbox')
      await field.fill('Is that agreed?')
      // Put away and asked again: what was typed is still there.
      await press(question(page).getByRole('button', { name: 'Cancel' }))
      await question(page).waitFor({ state: 'detached' })
      await into(page, 'The bank pays')
      await askHere(page)
      must((await field.inputValue()) === 'Is that agreed?', 'what was typed was lost with the dialog')
      await shoot(page, '1-ask')
      if (touch) await press(question(page).getByRole('button', { name: 'Comment' }))
      else {
        await field.press('Control+Enter')
        await question(page).waitFor({ state: 'detached' })
        must(await page.evaluate(() => document.activeElement?.matches('.cm-content')), 'the next word is not typed in the note')
      }
      await question(page).waitFor({ state: 'detached' })
      const line = 'and we pay for the tables.\n'
      asked = PLAN.replace(line, `${line}\n> [!comment] User, TIME\n> Is that agreed?\n`)
      await holds(page, 'Plan.md', (text) => text.replace(TIME, 'TIME') === asked, 'the note is not the text and the comment')
      await showPanel(page)
      const mine = one(page, 'Is that agreed?')
      await mine.getByText('Waits for an answer').waitFor()
      must((await mine.getByText('You', { exact: true }).count()) === 1, 'it does not say that it is mine')
      const label = await mine.getAttribute('aria-label')
      must(/^Comment by User, \d+ \w+$/.test(label), `it is called ${label}`)
      await mustFit(page)
    })

    await walkStep('an AI answers, and the panel says so while the person types', async () => {
      const program = memoryProgram()
      if (program) app = await App.start(program, 'claude-code', { address: origin, token: claude, access: 'full' })
      else console.log('  (no built program: the AI is played by plain requests)')
      const field = one(page, 'Is that agreed?').getByRole('textbox')
      await field.fill('One more thing')
      await writes('> Is that agreed?\n', `> Is that agreed?\n>\n> **Claude Code, ${minutes()}:** Yes, by letter of **12 May**. See [[Board.canvas]].\n`)
      const mine = one(page, 'by letter of')
      await mine.getByText('Answered', { exact: true }).waitFor()
      must((await panel(page).getByRole('status').innerText()) === 'Claude Code answered.', `it says ${await panel(page).getByRole('status').innerText()}`)
      must((await mine.locator('strong', { hasText: '12 May' }).count()) === 1, 'the answer is not drawn as Markdown')
      must((await field.inputValue()) === 'One more thing', 'what was being typed is gone')
      must((await mine.getAttribute('aria-label')).endsWith(', 1 answer'), 'its name does not count the answer')
    })

    await walkStep('the AI asks something itself, which waits for the person, and is answered in one step', async () => {
      const line = '- [ ] Call the baker\n'
      await writes(line, `${line}  > [!comment] Claude Code, ${minutes(-60 * 30)}\n  > Which baker, the one in the market or the one beside the station?\n`)
      const its = one(page, 'Which baker')
      await its.getByText('Waits for you').waitFor()
      await panel(page).getByText('2 for you').waitFor()
      must((await its.getByRole('button', { name: 'Call the baker' }).count()) === 1, 'it does not say what it is about')
      await shoot(page, '2-panel')
      await mustFit(page)
      const field = its.getByRole('textbox')
      // Escape leaves the field, and keeps what is in it.
      await field.fill('The one in the market')
      await field.press('Escape')
      must(await its.evaluate((element) => element === document.activeElement), 'Escape leaves the field for nowhere')
      must((await field.inputValue()) === 'The one in the market', 'Escape took what was typed')
      if (touch) await press(its.getByRole('button', { name: 'Answer', exact: true }))
      else await field.press('Control+Enter')
      await holds(page, 'Plan.md', (text) => /\n {2}>\n {2}> \*\*User, [\d :-]+:\*\* The one in the market\n- \[ \] Paint/.test(text), 'the answer is not there')
      await its.getByText('Waits for an answer').waitFor()
      must((await field.inputValue()) === '', 'the field still holds what was sent')
      await panel(page).getByText('1 for you').waitFor()
    })

    await walkStep('its words lead to the place, and what was typed for another is still there', async () => {
      await press(one(page, 'Which baker').getByRole('button', { name: 'Call the baker' }))
      if (touch) await panel(page).waitFor({ state: 'hidden' })
      await eventually(
        page,
        () => page.evaluate(() => document.querySelector('.cm-activeLine')?.textContent.includes('Call the baker') === true),
        'the cursor is not in the line it is about',
      )
      await showPanel(page)
      must((await one(page, 'Is that agreed?').getByRole('textbox').inputValue()) === 'One more thing', 'a text begun was lost')
    })

    await walkStep('"Done" takes one away and "Undo" puts it back, to the letter', async () => {
      const before = await onDisk('Plan.md')
      await press(one(page, 'Is that agreed?').getByRole('button', { name: 'Done' }))
      await panel(page).getByText('Comment deleted.').waitFor()
      await panel(page).getByText('The history of this note still has it.').waitFor()
      must((await page.evaluate(() => document.activeElement?.textContent)) === 'Undo', 'the focus is not on Undo')
      const without = before.replace(/> \[!comment\] User[^]*?Board\.canvas\]\]\.\n\n/, '')
      await holds(page, 'Plan.md', (text) => text === without, 'more or less than the comment went')
      await shoot(page, '3-undo')
      if (touch) await press(panel(page).getByRole('button', { name: 'Undo' }))
      else await page.keyboard.press('Enter')
      await holds(page, 'Plan.md', (text) => text === before, 'it did not come back as it was')
      const back = one(page, 'Is that agreed?')
      await back.waitFor()
      must((await back.getByRole('textbox').inputValue()) === 'One more thing', 'the text begun for it is gone')
    })

    await walkStep('one that changed meanwhile is not taken away unread', async () => {
      // The change arrives in the note, but not yet on this screen.
      const its = one(page, 'Which baker')
      await page.context().setOffline(true)
      const line = 'The one in the market\n'
      const status = await byRequest(claude, 'Plan.md', (text) => text.replace(line, `${line}  >\n  > **Claude Code, ${minutes()}:** They are closed on Mondays.\n`))
      must(status < 300, `the server answered ${status}`)
      await press(its.getByRole('button', { name: 'Done' }))
      // Nobody has to wait for the server to be back.
      await panel(page).getByText('Comment deleted.').waitFor()
      await its.waitFor({ state: 'detached' })
      await page.context().setOffline(false)
      await its.getByText('They are closed on Mondays.').waitFor({ timeout: 40_000 })
      must((await onDisk('Plan.md')).includes('They are closed on Mondays.'), 'an answer nobody read is gone')
      await page.getByText('A comment in "Plan" was answered before you deleted it. It is still there.').waitFor()
      const files = (await readdir(folder)).filter((file) => !file.startsWith('.')).toSorted()
      must(files.join() === 'Board.canvas,Plan.md', `a copy was left behind: ${files}`)
    })

    await walkStep('an answer written while the server is away is sent when it is back', async () => {
      const its = one(page, 'Which baker')
      await page.context().setOffline(true)
      await its.getByRole('textbox').fill('Then <style> the other one')
      await press(its.getByRole('button', { name: 'Answer', exact: true }))
      await its.locator('.comments-entry').filter({ hasText: 'Then <style> the other one' }).waitFor()
      const status = await byRequest(claude, 'Plan.md', (text) => text.replace('The shop opens in May.', 'The shop opens in June.'))
      must(status < 300, `the server answered ${status}`)
      await page.context().setOffline(false)
      await holds(page, 'Plan.md', (text) => /They are closed on Mondays\.\n {2}>\n {2}> \*\*User, [\d :-]+:\*\* Then \\<style> the other one\n/.test(text) && text.includes('in June.'), 'the answer or the change is not there')
      must((await readdir(folder)).filter((file) => file.endsWith('.md')).length === 1, 'a copy was left behind')
      await its.getByText('Waits for an answer').waitFor()
    })

    await walkStep('in the reading view it is a quiet box, and all of them can be listed', async () => {
      await hidePanel(page)
      await mode(page, 'Preview')
      const box = page.locator(".callout[data-callout='comment']").first()
      await box.waitFor()
      must((await page.locator('.markdown-preview').getByText('A second shop, perhaps.').count()) === 1, 'the words of a comment hide what is behind it')
      await shoot(page, '4-reading')
      await run(page, 'Show all comments')
      await all(page).getByRole('button', { name: /^Plan ?2 comments/ }).waitFor()
      await all(page).getByText('There are no', { exact: false }).waitFor({ state: 'detached' })
      await press(all(page).getByRole('button', { name: 'Close' }))
    })

    await walkStep('a card has them too, in a card beside it that an AI answers in', async () => {
      await open(page, 'Board.canvas')
      const card = page.locator('[data-node="aaaaaaaaaaaaaaa1"]')
      await card.waitFor()
      await showPanel(page)
      await panel(page).getByText('No comments here. To write one, open the menu of a card and choose "Comment…".').waitFor()
      await hidePanel(page)
      await page.waitForTimeout(300)
      if (touch) {
        await card.tap()
        await press(page.getByRole('button', { name: /^More/ }).last())
      } else await card.click({ button: 'right' })
      await press(page.getByRole('menuitem', { name: 'Comment…' }))
      await question(page).getByText('Rent a van').waitFor()
      await question(page).getByRole('textbox').fill('For how many days?')
      await press(question(page).getByRole('button', { name: 'Comment' }))
      await question(page).waitFor({ state: 'detached' })
      await holds(page, 'Board.canvas', (text) => /For how many days/.test(text), 'the comment is not in the file')
      const made = JSON.parse(await onDisk('Board.canvas'))
      const note = made.nodes.at(-1)
      must(note.text.replace(TIME, 'TIME') === '> [!comment] User, TIME\n> For how many days?', `the card says ${note.text}`)
      must(note.color === '3' && note.width === 260 && note.x === 300 && note.y === 0, `the card is ${JSON.stringify(note)}`)
      const { fromNode, toNode, toEnd } = made.edges.at(-1)
      must(fromNode === note.id && toNode === 'aaaaaaaaaaaaaaa1' && toEnd === 'none', `the arrow is ${JSON.stringify(made.edges)}`)

      const status = await byRequest(claude, 'Board.canvas', (text) => {
        const canvas = JSON.parse(text)
        canvas.nodes.at(-1).text += `\n>\n> **Claude Code, ${minutes()}:** Two days are enough. We load the tables on Friday evening, and bring the van back on Sunday before the shop closes at six.`
        return JSON.stringify(canvas, null, '\t')
      })
      must(status < 300, `the server answered ${status}`)
      await showPanel(page)
      const its = one(page, 'Two days are enough.')
      await its.getByText('Answered', { exact: true }).waitFor()
      await its.getByRole('button', { name: 'Rent a van' }).waitFor()
      // The AI wrote in the file and left the card as it was: all of it can be read all the same.
      await hidePanel(page)
      const [cut, tall] = await page.locator(`[data-node="${note.id}"] .canvas-scroll`).evaluate((box) => [box.scrollHeight - box.clientHeight, box.clientHeight])
      must(cut <= 1, `the card shows ${tall} px and hides ${cut}`)
      await run(page, 'Show all comments')
      await shoot(page, '7-all')
      await press(all(page).getByRole('button', { name: /^Board/ }))
      await all(page).waitFor({ state: 'detached' })
      await panel(page).waitFor()
      await shoot(page, '5-canvas')
      const field = its.getByRole('textbox')
      await field.fill('Then we take it on Friday.')
      await press(its.getByRole('button', { name: 'Answer', exact: true }))
      await holds(page, 'Board.canvas', (text) => /\*\*User, [\d :-]+:\*\* Then we take it on Friday\./.test(text), 'the answer is not in the card')

      const before = JSON.parse(await onDisk('Board.canvas'))
      must(before.nodes.at(-1).height > note.height, 'the card did not grow with its text')
      await press(its.getByRole('button', { name: 'Done' }))
      await panel(page).getByText('Comment deleted.').waitFor()
      await holds(page, 'Board.canvas', (text) => JSON.parse(text).nodes.length === 2 && JSON.parse(text).edges.length === 0, 'the card or its arrow is still there')
      await press(panel(page).getByRole('button', { name: 'Undo' }))
      await holds(page, 'Board.canvas', (text) => JSON.stringify(JSON.parse(text)) === JSON.stringify(before), 'the card did not come back as it was')
    })

    await walkStep('somebody who may only read sees them, and is told why they cannot answer', async () => {
      const hers = await device(rina)
      await open(hers, 'Plan.md')
      await showPanel(hers)
      await one(hers, 'Which baker').waitFor()
      must((await panel(hers).getByRole('textbox').count()) === 0, 'there is a field to answer in')
      must((await panel(hers).getByRole('button', { name: /^(Answer|Done|Comment on this)$/ }).count()) === 0, 'there are buttons that can do nothing')
      must(/not change|only read|read-only/i.test(await panel(hers).innerText()), `it says ${await panel(hers).innerText()}`)
      must((await panel(hers).getByText(/you/i).count()) === 0, 'it says that something is hers')
      await shoot(hers, '6-reader')
    })

    await walkStep('the answer of an AI that has to ask first is there once the person says yes', async () => {
      await open(page, 'Plan.md')
      await hidePanel(page)
      await mode(page, 'Edit')
      const line = '> Is that agreed?\n'
      const before = await onDisk('Plan.md')
      const status = await byRequest(careful, 'Plan.md', (text) => text.replace('See [[Board.canvas]].\n', `See [[Board.canvas]].\n>\n> **Careful, ${minutes()}:** The letter is in the drawer.\n`))
      must(status === 423, `the server answered ${status}`)
      must((await onDisk('Plan.md')) === before && before.includes(line), 'it was written without asking')
      await press(page.locator('.statusbar').getByText('1 waiting'))
      await press(page.locator('.changes-view [data-change]').first())
      await press(page.locator('.change-detail').getByRole('button', { name: 'Accept', exact: true }))
      await holds(page, 'Plan.md', (text) => text.includes('The letter is in the drawer.'), 'it was accepted and is not there')
      await open(page, 'Plan.md')
      await showPanel(page)
      const mine = one(page, 'The letter is in the drawer.')
      await mine.waitFor()
      must((await mine.getAttribute('aria-label')).endsWith(', 2 answers'), 'its name does not count the answers')
    })
  } catch (error) {
    problems.push(`[${name}] ${error.stack ?? error}`)
  } finally {
    await app?.stop()
    for (const context of contexts) await context.close()
    if (server && server.exitCode === null) {
      // It writes the last of the history as it goes.
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 860, touch: false })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'comments') > 0 ? 1 : 0
