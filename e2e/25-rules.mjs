/**
 * Two keys on one folder of notes, and what each of them does not get to know.
 *
 * Rina, a person, may change the notes, read `Work`, and is not to find out that
 * there is a folder `Private`. An AI may read, and change `Memory`. The owner
 * works beside them with the access token.
 *
 * A leak past the rules looks like nothing at all, so this does not only look at
 * the page: every answer and every event that reaches Rina or the AI is kept, and
 * searched for the words that are only in the hidden folder. The other half is
 * that nothing typed is lost when a right, or the key, is taken away under a tab
 * that somebody is typing in.
 *
 * The keys are made with the commands, by a program of its own, while the server
 * runs. The whole of it runs twice, on a desktop and on a screen as wide as a
 * phone. `08-sync-server.mjs` says why the server picks its own port.
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

import { runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

const PLAN = '# Plan\n\nThe shop opens in May.\n'
/** Words that are nowhere but in the hidden folder: its name, a note's, and what one says. */
const HIDDEN = /private|zebra|okapi/i

const problems = []

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 25. rules — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-rules-e2e-'))
  const folder = join(scratch, 'Notes')
  const keys = join(scratch, 'keys.json')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', keys]
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  let server
  let context
  const listening = new AbortController()

  /** One of the commands about keys, given the way a person gives it. */
  const command = async (...args) => {
    const { code, out, err } = await runCli([...where, ...args])
    must(code === 0, `${args.join(' ')} exited with ${code}: ${err}`)
    return out
  }
  const keyIn = (out) => /\bslk_[\w-]{43}(?![\w-])/.exec(out)?.[0] ?? must(false, `no key in ${JSON.stringify(out)}`)

  try {
    for (const dir of ['Work', 'Private', 'Memory', 'Inbox']) await mkdir(join(folder, dir), { recursive: true })
    await writeFile(join(folder, 'Plan.md'), PLAN)
    await writeFile(join(folder, 'Work', 'Budget.md'), '# Budget\n\nRent 900\n')
    await writeFile(join(folder, 'Work', 'Orders.md'), '# Orders\n\nTwelve chairs.\n')
    await writeFile(join(folder, 'Private', 'Zebra.md'), '# Zebra\n\nThe okapi earns 4000. See [[Plan]].\n\n#okapi\n')
    await writeFile(join(folder, 'Private.md'), '# Private\n\nThe okapi again.\n')
    await writeFile(join(folder, 'Memory', 'Topics.md'), '# Topics\n')

    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { port } = await new Promise((ready, failed) => {
      let said = ''
      server.stdout.setEncoding('utf8')
      server.stdout.on('data', (chunk) => {
        said += chunk
        if (said.includes('\n')) ready(JSON.parse(said.slice(0, said.indexOf('\n'))))
      })
      server.once('error', failed)
      server.once('exit', (code) => failed(new Error(`the server exited with ${code} before reporting ready`)))
    })
    const origin = `http://127.0.0.1:${port}`

    const asOwner = (method, path, options = {}) => ask(TOKEN, method, path, options)
    const ask = (token, method, path, { headers = {}, body } = {}) =>
      fetch(origin + path, { method, body, headers: { authorization: `Bearer ${token}`, ...headers } })
    const file = (note) => `/api/file?path=${encodeURIComponent(note)}`

    let rina
    let robot
    await step(at('two keys are made while the server runs, each shown once and kept nowhere'), async () => {
      const made = await command('--vault', folder, '--add-person', 'Rina', '--access', 'write', '--access', 'Work=read', '--access', 'Private=none')
      rina = keyIn(made)
      robot = keyIn(await command('--vault', folder, '--add-ai', 'Robot', '--access', 'read', '--access', 'Memory=write', '--access', 'Private=none'))
      const kept = await readFile(keys, 'utf8')
      must(!kept.includes(rina) && !kept.includes(robot) && !kept.includes('slk_'), 'the file holds the key itself')
      if (process.platform !== 'win32') must(((await stat(keys)).mode & 0o777) === 0o600, 'others can read the keys')
      const listed = await command('--list-keys')
      must(/Rina \(person\)/.test(listed) && /Robot \(AI\)/.test(listed), `the list says ${JSON.stringify(listed)}`)
      must(/not see +Private/.test(listed) && !listed.includes(rina), `the list says ${JSON.stringify(listed)}`)
    })

    /** What the change stream says to whoever holds `token`, from now on. */
    const listen = async (token) => {
      const heard = { text: '', ended: false }
      const answer = await fetch(`${origin}/api/events?token=${token}`, { signal: listening.signal })
      must(answer.ok, `the stream answered ${answer.status}`)
      const read = async () => {
        const decoder = new TextDecoder()
        for await (const chunk of answer.body) heard.text += decoder.decode(chunk, { stream: true })
      }
      void read()
        .catch(() => {})
        .then(() => (heard.ended = true))
      return heard
    }

    context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', hasTouch: touch, isMobile: touch })
    const page = await context.newPage()
    /** From here on a refusal is what the step is about. */
    let refusing = false
    const isFile = (url) => url.startsWith(`${origin}/api/file?`)
    /** Every answer the page got from the server, to look for what should not be in one. */
    const answers = []
    page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      if (/^Failed to load/.test(message.text()) && (refusing || isFile(message.location().url))) return
      if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
    })
    page.on('response', (response) => {
      const url = response.url()
      // The stream has no end to wait for; `listen` hears the same.
      if (url.startsWith(`${origin}/api/`) && !url.includes('/api/events')) {
        const head = `${url}\n${JSON.stringify(response.headers())}\n`
        // The body of one the page gave up on never comes.
        const givenUp = new Promise((done) => setTimeout(done, 10_000, ''))
        answers.push(Promise.race([response.text().catch(() => ''), givenUp]).then((text) => head + text))
      }
      if (response.status() >= 400 && !refusing && !(response.status() === 404 && isFile(url))) {
        problems.push(`[${name}] HTTP ${response.status()} ${url}`)
      }
    })
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })

    const editor = page.locator('.cm-content').first()
    const eventually = async (check, what, patience = 15_000) => {
      const deadline = Date.now() + patience
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await page.waitForTimeout(100)
      }
    }
    const holds = (note, check, what) =>
      eventually(
        async () => check(await onDisk(note).catch(() => null)),
        async () => `${what}: ${note} holds ${JSON.stringify(await onDisk(note).catch(() => null))}`,
      )
    const run = async (label) => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette-input, .command-palette input').first()
      await field.waitFor()
      await field.fill(label)
      await page.getByRole('option', { name: label }).first().click()
    }
    const openNote = async (note) => {
      await page.keyboard.press('Control+p')
      await page.waitForTimeout(300)
      await page.keyboard.type(note)
      await page.waitForTimeout(450)
      await page.keyboard.press('Enter')
      await page.locator('.tab.is-active .tab-title', { hasText: note }).first().waitFor()
    }
    const write = async () => {
      await page.locator('[aria-label="Edit view"]').first().click()
      await editor.click()
      await page.keyboard.press('Control+End')
    }
    const seen = () => page.locator('body').innerText()
    /**
     * Type `words`, and go on typing while `start` changes the rules. Nothing is
     * saved as long as the keys keep coming, so there is something to lose. A key
     * pressed after the right has gone may do nothing, which the reader sees at
     * once; what has been on the screen has to stay there. Answers with all of it.
     */
    const typeWhile = async (words, start) => {
      let done
      let over = false
      let shown = await editor.innerText()
      for (let at = 0; !over || at % words.length !== 0; at += 1) {
        if (at === words.length) {
          done = start()
          void done.finally(() => (over = true)).catch(() => {})
        }
        await page.keyboard.type(words[at % words.length])
        await page.waitForTimeout(40)
        const now = await editor.innerText()
        must(now.startsWith(shown.trimEnd()), `typed text went: ${JSON.stringify(shown.slice(-60))} became ${JSON.stringify(now.slice(-60))}`)
        shown = now
      }
      await done
      return shown.trimEnd()
    }
    const mustFit = async () => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
    }
    /** Nothing Rina was sent, and nothing on her screen, names the hidden folder. */
    const nothingLeaked = async (heard) => {
      for (const answer of await Promise.all(answers)) {
        const found = HIDDEN.exec(answer)
        must(!found, `an answer says ${found?.[0]}: ${answer.slice(0, 160)}`)
      }
      must(!HIDDEN.test(heard.text), `the stream says ${JSON.stringify(heard.text.slice(0, 200))}`)
      must(!HIDDEN.test(await seen()), 'the page shows a word of the hidden folder')
    }

    let toRina
    await step(at('a person connects with a key, and the folder kept from them is not there'), async () => {
      toRina = await listen(rina)
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(rina)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await openNote('Plan')
      const explorer = page.locator('.file-explorer')
      if (!(await explorer.isVisible())) await run('Toggle left sidebar')
      await explorer.getByText('Work', { exact: true }).waitFor()
      await nothingLeaked(toRina)
      // Asked for by name, it is a note that never was.
      const [hidden, missing] = await Promise.all(
        ['Private/Zebra.md', 'Nowhere/Zebra.md'].map(async (note) => {
          const answer = await ask(rina, 'GET', file(note))
          return `${answer.status} ${(await answer.text()).replaceAll(note.split('/')[0], '…')}`
        }),
      )
      must(hidden === missing && hidden.startsWith('404'), `hidden: ${hidden}, missing: ${missing}`)
    })
    const explorer = page.locator('.file-explorer')
    const closeDrawer = async () => {
      if (!touch || (await page.locator('.sidebar-scrim').count()) === 0) return
      // Beside the drawer, whichever side it is on.
      const { x, y, width: across, height: tall } = await page.locator('.sidebar-scrim').boundingBox()
      const onRight = (await page.locator('.right-sidebar').count()) > 0
      await page.touchscreen.tap(onRight ? x + 8 : x + across - 8, y + tall / 2)
      await page.locator('.sidebar-scrim').waitFor({ state: 'detached' })
    }

    await step(at('what the owner does in it reaches nobody else, and what they do beside it does'), async () => {
      await closeDrawer()
      const toRobot = await listen(robot)
      for (const [method, note, body] of [
        ['PUT', 'Private/Zebra.md', '# Zebra\n\nThe okapi earns 5000.\n'],
        ['PUT', 'Private/Okapi.md', '# Okapi\n'],
        ['DELETE', 'Private/Okapi.md', undefined],
      ]) {
        const done = await asOwner(method, file(note), { body })
        must(done.ok, `the owner could not ${method} ${note}: ${done.status}`)
      }
      const moved = await asOwner('POST', '/api/rename', {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ from: 'Private/Zebra.md', to: 'Private/Zebra two.md' }),
      })
      must(moved.ok, `the owner could not rename: ${moved.status}`)
      await writeFile(join(folder, 'Private.md'), '# Private\n\nAn okapi from outside.\n')
      await asOwner('PUT', file('Plan.md'), { body: PLAN.replace('May', 'June') })
      await eventually(async () => (await seen()).includes('opens in June'), 'the change beside it did not arrive')
      // The one from outside is noticed a moment later than the others.
      await page.waitForTimeout(1500)
      await run('Open changes')
      const changes = page.locator('.changes-view')
      await changes.getByRole('listitem').filter({ hasText: 'Plan' }).first().waitFor()
      await nothingLeaked(toRina)
      must(toRina.text.includes('Plan.md') && toRobot.text.includes('Plan.md'), 'they did not hear of the change beside it')
      must(!HIDDEN.test(toRobot.text), 'the AI heard of the hidden folder')
    })

    await step(at('searching for it finds nothing'), async () => {
      for (const path of ['/api/files', '/api/bundle', '/api/history?limit=500', '/api/history?path=Private.md', '/api/vault']) {
        for (const [who, token] of [['Rina', rina], ['the AI', robot]]) {
          const said = await (await ask(token, 'GET', path)).text()
          must(!HIDDEN.test(said), `${path} tells ${who} ${HIDDEN.exec(said)?.[0]}`)
        }
      }
      // The words as they are asked for are on the page; the list below them is not to have any.
      await page.keyboard.press('Control+p')
      await page.waitForTimeout(300)
      await page.keyboard.type('Zebra')
      await page.waitForTimeout(450)
      const offered = await page.getByRole('option').allInnerTexts()
      must(!offered.some((text) => /two|Private/.test(text)), `it offers ${JSON.stringify(offered)}`)
      await page.keyboard.press('Escape')
    })

    const locked = page.locator('.note-locked')
    await step(at('a note that may only be read says so, and cannot be typed in'), async () => {
      await openNote('Budget')
      await locked.getByText('You can read this note but not change it.').waitFor()
      const before = await onDisk('Work/Budget.md')
      must((await page.locator('.cm-content[contenteditable="true"]:visible').count()) === 0, 'the note can be typed in')
      await page.locator('.markdown-preview:visible').getByText('Rent 900').first().click()
      await page.keyboard.type('mine')
      await page.waitForTimeout(1500)
      must((await onDisk('Work/Budget.md')) === before, 'the note was changed')
      await mustFit()
    })

    await step(at('neither person nor AI can change it by asking the server, and both are told in words'), async () => {
      for (const token of [rina, robot]) {
        for (const note of ['Work/Budget.md', 'Work/Never was.md', 'Private/Zebra two.md', 'Private/Never was.md']) {
          const refused = await ask(token, 'PUT', file(note), { body: 'mine' })
          const { error } = await refused.json()
          must(refused.status === 403 && error === `You are not allowed to change "${note}".`, `${note}: ${refused.status} ${error}`)
        }
      }
      must((await onDisk('Work/Budget.md')) === '# Budget\n\nRent 900\n', 'it was changed all the same')
    })

    await step(at('the menu of a note that may only be read offers no change'), async () => {
      if (!(await explorer.isVisible())) await run('Toggle left sidebar')
      const work = explorer.getByRole('treeitem', { name: /^Work/ }).first()
      const row = explorer.getByText('Budget', { exact: true })
      // The folder of the open note opens by itself, a moment after the tree is there: a click before that would close it.
      await row.waitFor({ timeout: 3_000 }).catch(() => work.click())
      await row.click({ button: 'right' })
      const menu = page.getByRole('menu')
      for (const label of ['Rename', 'Delete']) {
        const item = menu.getByRole('menuitem', { name: label, exact: true })
        must(await item.isDisabled(), `${label} is offered`)
        must((await item.getAttribute('title')) === 'You can read this note but not change it.', `${label} does not say why`)
      }
      await page.keyboard.press('Escape')
      await closeDrawer()
    })

    await step(at('its history is there to read, and a change in it cannot be undone by them'), async () => {
      const raised = await asOwner('PUT', file('Work/Budget.md'), { body: '# Budget\n\nRent 950\n' })
      must(raised.ok, `the owner could not change it: ${raised.status}`)
      const panel = page.locator('.history-panel')
      if ((await panel.count()) === 0) await run("Show this note's history")
      const row = panel.getByRole('listitem').filter({ hasText: 'Owner' }).first()
      await row.waitFor()
      const undo = row.getByRole('button', { name: /^Undo/ })
      if ((await undo.count()) > 0 && (await undo.isEnabled())) {
        refusing = true
        await undo.click()
        await page.locator('.toast', { hasText: 'not allowed to change' }).first().waitFor()
        refusing = false
      }
      must((await onDisk('Work/Budget.md')).includes('Rent 950'), 'it was undone all the same')
      await nothingLeaked(toRina)
      await closeDrawer()
    })

    await step(at('an AI writes where it may, under the name of its key'), async () => {
      const saved = await ask(robot, 'PUT', file('Memory/Topics.md'), {
        // A key's name stands, whatever its holder says it is.
        headers: { 'x-spacelink-actor': 'claude-code', 'x-spacelink-actor-name': 'Claude%20Code' },
        body: '# Topics\n\n- The shop opens in June.\n',
      })
      must(saved.ok, `it could not: ${saved.status} ${await saved.text()}`)
      await run('Open changes')
      const row = page.locator('.changes-view').getByRole('listitem').filter({ hasText: 'Topics' }).first()
      await row.waitFor()
      const { entries } = await (await ask(rina, 'GET', '/api/history?path=Memory/Topics.md')).json()
      must(entries[0].actor.name === 'Robot' && entries[0].actor.via === 'key', `it is put down to ${JSON.stringify(entries[0].actor)}`)
    })

    const unsaved = page.locator('.note-unsaved')
    const lastLine = (text) => text.trimEnd().split('\n').at(-1)
    const typedLines = async () => lastLine(await editor.innerText())
    let typed = ''
    await step(at('a right taken away under somebody who types keeps what they typed on the screen'), async () => {
      await openNote('Plan')
      await write()
      await page.keyboard.type('Saved by Rina.')
      await holds('Plan.md', (text) => text.endsWith('Saved by Rina.'), 'what was typed was not saved')
      const before = await onDisk('Plan.md')
      const stream = toRina
      refusing = true
      // Not one key pressed after the rules changed may go, so typing goes on while they do.
      typed = await typeWhile(' Typed as the right went.', () => command('--set-access', 'Rina', '--access', 'read', '--access', 'Inbox=write', '--access', 'Private=none'))
      await unsaved.waitFor({ timeout: 20_000 })
      await eventually(() => stream.ended, 'the stream with the old rules is still open', 7_000)
      must((await editor.innerText()).trimEnd().startsWith(typed), 'what was typed is gone from the screen')
      // Some of it may have been saved while it still could be.
      const kept = await onDisk('Plan.md')
      must(kept.startsWith(before) && (await typedLines()).startsWith(lastLine(kept)), `the note holds ${JSON.stringify(kept)}`)
      await unsaved.getByText('You are not allowed to change this note any more. What you typed is not saved.').waitFor()
      if (touch) {
        const low = await unsaved.getByRole('button').evaluateAll((buttons) =>
          buttons.filter((button) => button.getBoundingClientRect().height < 43.5).map((button) => button.textContent),
        )
        must(low.length === 0, `too low to touch: ${JSON.stringify(low)}`)
      }
      await mustFit()
    })

    await step(at('it can be saved as another note where they may write'), async () => {
      const plan = await onDisk('Plan.md')
      await unsaved.getByRole('button', { name: 'Save as another note…' }).click()
      const field = page.getByRole('dialog').getByRole('textbox')
      await field.fill('Inbox/Mine')
      await page.keyboard.press('Enter')
      await holds('Inbox/Mine.md', (text) => text !== null && lastLine(text) === lastLine(typed), 'the copy has another text')
      must((await onDisk('Plan.md')) === plan, 'the note itself was changed')
      await unsaved.waitFor({ state: 'detached' })
      refusing = false
    })

    await step(at('a folder hidden under an open tab goes, but for what they typed in it'), async () => {
      await command('--set-access', 'Rina', '--access', 'write', '--access', 'Private=none')
      await openNote('Orders')
      await openNote('Budget')
      // It may be written in now, without the tab being opened anew.
      await locked.waitFor({ state: 'detached', timeout: 20_000 })
      await write()
      const from = answers.length
      refusing = true
      typed = await typeWhile(
        'Typed as the folder went. ',
        () => command('--set-access', 'Rina', '--access', 'write', '--access', 'Work=none', '--access', 'Private=none'),
      )
      await unsaved.waitFor({ timeout: 20_000 })
      must((await editor.innerText()).trimEnd().startsWith(typed), 'what was typed is gone from the screen')
      await mustFit()
      if (!(await explorer.isVisible())) await run('Toggle left sidebar')
      // The note nobody typed in is gone; the other is there for as long as its text is.
      await explorer.getByText('Orders', { exact: true }).waitFor({ state: 'detached', timeout: 20_000 })
      await closeDrawer()
      // `Orders` may be out of sight in a folder that is closed, so the listing is waited for as well.
      const listing = async () =>
        (await Promise.all(answers.slice(from))).filter((answer) => /\/api\/(files|bundle)\b/.test(answer.split('\n')[0])).at(-1)
      await eventually(async () => !/Budget|Orders/.test((await listing()) ?? 'Orders'), 'the listing still has it')
      await unsaved.getByRole('button', { name: 'Discard…' }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText('What you typed is saved nowhere else. This cannot be undone.').waitFor()
      await dialog.getByRole('button', { name: 'Discard', exact: true }).click()
      await eventually(async () => !(await seen()).includes('Rent 950'), 'the note is still on the screen')
      if (!(await explorer.isVisible())) await run('Toggle left sidebar')
      await explorer.getByText('Work', { exact: true }).waitFor({ state: 'detached' })
      await closeDrawer()
      must((await onDisk('Work/Budget.md')).startsWith('# Budget\n\nRent 950\n'), 'the note itself was touched')
      refusing = false
    })

    await step(at('a key taken away while a tab is open ends it within seconds, and leaves what was typed'), async () => {
      toRina = await listen(rina)
      await openNote('Plan')
      await write()
      await page.keyboard.type(' And again.')
      await holds('Plan.md', (text) => text.endsWith(' And again.'), 'the right that was given back does not count')
      const before = await onDisk('Plan.md')
      refusing = true
      await command('--remove-key', 'Rina')
      await page.keyboard.type(' Typed after the key went.')
      await eventually(() => toRina.ended, 'the stream is still open', 7_000)
      await page.locator('.toast', { hasText: 'was not accepted.' }).first().waitFor()
      for (const path of ['/api/files', '/api/vault', file('Plan.md'), '/api/history']) {
        const answer = await ask(rina, 'GET', path)
        must(answer.status === 401, `${path} still answers ${answer.status}`)
      }
      must((await seen()).includes('Typed after the key went.'), 'what was typed is gone from the screen')
      const kept = await onDisk('Plan.md')
      must(kept === before, `the note was written to without a key: ${JSON.stringify(kept)}`)
      // The other key has nothing to do with it.
      must((await ask(robot, 'GET', file('Plan.md'))).ok, 'the AI was cut off as well')
      await mustFit()
    })

    await step(at('a new key opens the same notes, and what was typed is saved with it'), async () => {
      rina = keyIn(await command('--vault', folder, '--add-person', 'Rina', '--access', 'write', '--access', 'Private=none'))
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      if ((await page.locator('.vault-connect').count()) === 0) await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByLabel('Access token').fill(rina)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await holds('Plan.md', (text) => text.endsWith('Typed after the key went.'), 'what was typed was lost')
    })
  } finally {
    listening.abort()
    await context?.close()
    if (server && server.exitCode === null) {
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'rules') > 0 ? 1 : 0
