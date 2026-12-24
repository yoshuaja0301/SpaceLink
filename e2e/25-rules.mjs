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

    /** Other rules for Rina, and the wait until `check` says that her screen goes by them. */
    const allow = async (rules, check, what) => {
      await command('--set-access', 'Rina', ...rules.flatMap((rule) => ['--access', rule]))
      await eventually(check, what, 20_000)
    }
    /** The same where nothing on the screen tells: the wait until the vault was read again. */
    const allowUnseen = async (rules) => {
      const before = answers.length
      await allow(
        rules,
        async () => (await Promise.all(answers.slice(before))).some((answer) => /\/api\/vault\b/.test(answer.split('\n')[0])),
        'the new rules were not asked for',
      )
      await page.waitForTimeout(500)
    }
    const owner = async (note, body) => {
      const made = await asOwner('PUT', file(note), { body })
      must(made.ok, `the owner could not write ${note}: ${made.status}`)
    }
    const press = (button) => (touch ? button.tap() : button.click())
    const toast = (words) => page.locator('.toast', { hasText: words }).first()
    const dialog = page.locator('.modal')
    const OPEN = ['write', 'Private=none']
    const READ_WORK = ['write', 'Work=read', 'Private=none']
    const card = (id) => page.locator(`[data-node="${id}"]`).first()

    await step(at('a canvas shows a note they may only read with boxes that say why they cannot be ticked'), async () => {
      const place = { y: 0, width: 300, height: 160 }
      await owner('Work/List.md', '# List\n\n- [ ] paint the door\n')
      await owner('Map.canvas', JSON.stringify({
        nodes: [
          { id: 'text', type: 'text', text: '- [ ] own box', x: 0, ...place },
          { id: 'note', type: 'file', file: 'Work/List.md', x: 340, ...place },
        ],
        edges: [],
      }))
      await openNote('Map')
      await card('note').getByText('paint the door').waitFor()
      const box = (id) => card(id).locator('input[type="checkbox"]')
      // The canvas is open all the while, and nothing in it is drawn for another reason.
      await allow(READ_WORK, () => box('note').isDisabled(), 'the box of the note can still be ticked')
      const why = await box('note').getAttribute('title')
      must(why === 'You can read this note but not change it.', `the box says ${JSON.stringify(why)}`)
      must(await box('text').isEnabled(), 'the box of the card itself cannot be ticked')
      await mustFit()
    })

    await step(at('a right taken away under somebody who types in a card keeps the text, and saves it when it is back'), async () => {
      if (touch) await press(page.getByRole('button', { name: 'Fit' }))
      await card('text').dblclick()
      const field = page.locator('.canvas-text-input')
      await field.waitFor()
      refusing = true
      const going = command('--set-access', 'Rina', '--access', 'read', '--access', 'Inbox=write', '--access', 'Private=none')
      let shown = ''
      const deadline = Date.now() + 20_000
      while ((await unsaved.count()) === 0) {
        must(Date.now() < deadline, 'nothing says that the text is not saved')
        await page.keyboard.type('more ')
        shown = await field.inputValue({ timeout: 200 }).catch(() => shown)
        await page.waitForTimeout(40)
      }
      await going
      const words = shown.trimEnd().split('own box').at(-1).trim()
      must(words.length > 0, 'nothing was typed')
      await unsaved.getByText('You are not allowed to change this file any more. What you typed is not saved.').waitFor()
      must((await card('text').innerText()).includes(words), 'what was typed is gone from the card')
      await mustFit()
      await command('--set-access', 'Rina', ...READ_WORK.flatMap((rule) => ['--access', rule]))
      await unsaved.waitFor({ state: 'detached', timeout: 20_000 })
      await holds('Map.canvas', (text) => JSON.parse(text).nodes[0].text.includes(words), 'the card was not saved')
      refusing = false
    })

    await step(at('merging writes nothing when the note may not be changed by the time they say yes'), async () => {
      await owner('Garden.md', '# Garden\n\nRoses by the gate.\n')
      await openNote('Garden')
      await run('Merge this note with another')
      await page.locator('.chooser .palette-input').fill('Topics')
      await press(page.locator('.chooser').getByRole('option', { name: 'Topics' }).first())
      if (touch) await press(page.locator('.chooser').getByRole('button', { name: 'Add at the end' }))
      const yes = dialog.getByRole('button', { name: 'Merge', exact: true })
      await yes.waitFor()
      await allow([...READ_WORK, 'Garden=read'], async () => (await locked.count()) > 0, 'the note is not shown as one to read')
      await press(yes)
      await dialog.getByText('Nothing was merged. You can read "Garden" but not change it.').waitFor()
      must(!(await onDisk('Memory/Topics.md')).includes('Roses'), 'half of it was done')
      await mustFit()
      await press(dialog.getByRole('button', { name: 'Close', exact: true }).last())
    })

    await step(at('a property renamed everywhere gets its old name back in the notes they may still change'), async () => {
      // More of them than are tried in a row when nothing gets through.
      for (let n = 1; n <= 8; n += 1) await owner(`Work/Shelf ${n}.md`, '---\nstate: full\n---\n')
      await owner('Yard.md', '---\nstate: full\n---\n')
      await allow(OPEN, async () => (await locked.count()) === 0, 'the rules did not come')
      const section = page.locator('.finding-section')
      if ((await section.count()) === 0) await press(page.locator('.ribbon-btn[data-panel="tags"]'))
      const list = page.getByRole('list', { name: 'Properties', exact: true })
      await list.getByRole('button', { name: /^state, text, in 9 notes/ }).waitFor()
      await press(list.getByRole('button', { name: 'More for state' }))
      await press(page.getByRole('menuitem', { name: 'Rename everywhere…' }))
      await dialog.getByRole('textbox').fill('phase')
      await page.keyboard.press('Enter')
      await dialog.getByText('Rename "state" to "phase" in 9 notes?').waitFor()
      await press(dialog.getByRole('button', { name: 'Rename' }))
      const undo = section.getByRole('button', { name: 'Undo', exact: true })
      await undo.waitFor()
      await allowUnseen(READ_WORK)
      await press(undo)
      await section.getByText('The old name is back in 1 note. 8 could not be changed back.').waitFor()
      must((await page.locator('.toast', { hasText: 'Could not change' }).count()) === 0, 'it is said again for each note')
      must((await onDisk('Yard.md')).includes('state: full'), 'the note they may change was left')
      must((await onDisk('Work/Shelf 1.md')).includes('phase: full'), 'a note they may only read was changed')
      await mustFit()
      await closeDrawer()
    })

    await step(at('a list of notes that is open loses those of a folder hidden from them meanwhile'), async () => {
      await owner('Attic/Loft.md', '# Loft\n\nOld chairs.\n')
      await openNote('Loft')
      await openNote('Map')
      await press(page.getByRole('toolbar', { name: 'Canvas' }).getByRole('button', { name: 'Note', exact: true }))
      const list = page.getByRole('listbox', { name: 'Add a note' })
      await list.getByRole('option', { name: /^Loft/ }).waitFor()
      await allow([...READ_WORK, 'Attic=none'], async () => (await list.getByRole('option', { name: /^Loft/ }).count()) === 0, 'the hidden note is still offered')
      await list.getByRole('option', { name: /^Plan/ }).waitFor()
      await page.keyboard.press('Escape')
      await list.waitFor({ state: 'detached' })
      await press(page.locator('.ribbon-btn[data-panel="starred"]'))
      const recent = page.getByRole('group', { name: 'Recent files' })
      await recent.getByText('Plan', { exact: true }).first().waitFor()
      must((await recent.getByText('Loft').count()) === 0, 'it is among the recent files')
      await mustFit()
      await closeDrawer()
    })

    await step(at('their canvas follows a note they rename, and they are told of the one they may not change'), async () => {
      const cards = { nodes: [{ id: 'a', type: 'file', file: 'Garden.md', x: 0, y: 0, width: 300, height: 160 }], edges: [] }
      for (const board of ['Mine.canvas', 'Work/Board.canvas']) await owner(board, JSON.stringify(cards))
      await openNote('Garden')
      await run('Rename')
      await dialog.getByRole('textbox').fill('Orchard')
      await page.keyboard.press('Enter')
      await toast('1 canvas you are not allowed to change still shows Garden.').waitFor()
      await holds('Mine.canvas', (text) => text.includes('Orchard.md'), 'their own canvas did not follow')
      must((await onDisk('Work/Board.canvas')).includes('Garden.md'), 'the one they may only read was changed')
      await mustFit()
    })

    await step(at('nothing is said to be bookmarked in a note the server will not let them make, and none is kept'), async () => {
      await openNote('Plan')
      // The name is not told to her: the server says no when it is asked.
      await allowUnseen(['write', 'Bookmarks=none', 'Private=none'])
      refusing = true
      await run('Bookmark this note')
      await toast('You are not allowed to make "Bookmarks.md".').waitFor()
      must((await toast('Bookmarked').count()) === 0, 'it says that it is bookmarked')
      must((await onDisk('Bookmarks.md').catch(() => null)) === null, 'it was made')
      must((await page.locator('.toast', { hasText: 'What you typed is not saved' }).count()) === 0, 'it speaks of typed text')
      refusing = false
      await nothingLeaked(toRina)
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
