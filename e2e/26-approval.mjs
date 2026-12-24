/**
 * An AI that has to ask first, beside a person who is writing.
 *
 * What the AI wants to change is kept as a suggestion, and the person takes it in
 * part, writes it over before they take it, or turns it down and says why. What
 * must hold is that no note changes before they decide, that nothing they typed is
 * lost by deciding, and that the AI learns what became of it. So what the notes
 * hold is read from the disk with `fs`, and not only from the page.
 *
 * The AI has a key made with nothing but its name, so this is also what somebody
 * gets who chooses nothing. It changes notes through a program of its own, as an AI
 * app does (`aiApp.mjs`, which says which one it is); renaming and deleting, for
 * which that has no tools, it does by plain requests with the same key. Where no
 * program is built that knows suggestions, it does everything by requests, and says
 * so.
 *
 * The whole of it runs twice, on a desktop and on a screen as wide as a phone.
 * `08-sync-server.mjs` says why the server picks its own port.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { App, memoryProgram } from './aiApp.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

const AI = 'Claude on the server'
const PLAN = '# Plan\n\nThe shop opens in May.\n\nWho pays is not decided.\n\n## Notes\n\nNothing yet.\n'
/** With Windows line endings and no last one: accepting a part of a change is no reason to lose them. */
const LIST = '# List\r\n\r\n- bread\r\n- milk\r\n\r\nFrom the market.'
const TASK = '---\ntype: task\nstatus: todo\n---\n# Sort the photos\n'
const WHY = 'The bank has not said yes yet.'

const problems = []

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 26. approval — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-approval-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  const isThere = (note) => stat(join(folder, note)).then(() => true, () => false)
  let server
  let context
  let app = null

  /** One of the commands about keys, given the way a person gives it. */
  const command = async (...args) => {
    const { code, out, err } = await runCli([...where, ...args])
    must(code === 0, `${args.join(' ')} exited with ${code}: ${err}`)
    return out
  }

  try {
    for (const dir of ['Work', 'Memory/Tasks']) await mkdir(join(folder, dir), { recursive: true })
    await writeFile(join(folder, 'Plan.md'), PLAN)
    await writeFile(join(folder, 'List.md'), LIST)
    await writeFile(join(folder, 'Work', 'Budget.md'), '# Budget\n\nRent 900\n')
    await writeFile(join(folder, 'Work', 'Supplier.md'), '# Supplier\n\nOpen on Mondays.\n')
    await writeFile(join(folder, 'Work', 'Orders.md'), '# Orders\n\nTwelve chairs from [[Supplier]].\n')
    await writeFile(join(folder, 'Memory', 'Topics.md'), '# Topics\n')
    await writeFile(join(folder, 'Memory', 'Tasks', 'Sort the photos.md'), TASK)

    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`

    /* ---- the AI ------------------------------------------------------------ */

    let key
    const ask = (token, method, path, { headers = {}, body } = {}) =>
      fetch(origin + path, { method, body, headers: { authorization: `Bearer ${token}`, ...headers } })
    const file = (note) => `/api/file?path=${encodeURIComponent(note)}`
    /** What waits, or what became of what the AI suggested, as it is told itself. */
    const itsOwn = async (state) => {
      const answer = await ask(key, 'GET', `/api/proposals?state=${state}`)
      must(answer.ok, `it may not look at its own suggestions: ${answer.status}`)
      return (await answer.json()).proposals
    }
    /** It asks for a change by a request, and is told that it waits. Answers with the id. */
    const mustWait = async (answer, note) => {
      const { error, proposal } = await answer.json()
      must(answer.status === 423, `${note}: the server answered ${answer.status} ${error}`)
      must(/The change is waiting for the user's approval\.$/.test(error), `it was told ${error}`)
      must(typeof proposal?.id === 'string', `it was given no id: ${JSON.stringify(proposal)}`)
      return proposal.id
    }
    const session = `${name}-chat`
    const suggestsByRequest = async (note, change) => {
      for (;;) {
        const there = await ask(key, 'GET', file(note))
        const answer = await ask(key, 'PUT', file(note), {
          headers: { 'if-match': there.headers.get('etag'), 'x-spacelink-session': session },
          body: change(await there.text()),
        })
        // Somebody typed in it since: read it again, as an AI app does.
        if (answer.status !== 409) return void (await mustWait(answer, note))
      }
    }
    /** The AI wants `old` in a note to read `now`. */
    const suggests = async (note, old, now) => {
      if (app) {
        const { ok, said } = await app.does('edit_note', { path: note, old_text: old, new_text: now })
        if (ok && said.includes('Not saved yet')) {
          must(said.includes(`"${note}"`) && said.includes('Do not send it again.'), `it was told ${said}`)
          return
        }
        must(!process.env.SPACELINK_MCP_CMD, `the program does not know suggestions: ${said}`)
        // What an older one asked for waits as well, but the AI thinks it failed.
        const [kept] = await itsOwn('waiting')
        must(kept?.path === note, `it was told ${said}, and nothing waits`)
        await app.stop()
        app = null
        console.log('  (no built program that knows suggestions: the AI is played by plain requests)')
        return
      }
      await suggestsByRequest(note, (text) => {
        // With the line endings of the note, as the program does it.
        const [there, wanted] = [old, now].map((part) => (text.includes('\r\n') ? part.replaceAll('\n', '\r\n') : part))
        must(text.includes(there), `${note} does not say ${old}`)
        return text.replace(there, wanted)
      })
    }

    /* ---- the person ---------------------------------------------------------- */

    context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', hasTouch: touch, isMobile: touch })
    const page = await context.newPage()
    const isFile = (url) => url.startsWith(`${origin}/api/file?`)
    const isFileCall = (url) => isFile(url.href)
    page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      // Before it writes, the app may ask for a file, and one that is not there is an answer too.
      if (/^Failed to load/.test(message.text()) && isFile(message.location().url)) return
      if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
    })
    page.on('response', (response) => {
      if (response.status() === 404 && isFile(response.url())) return
      if (response.status() >= 400) problems.push(`[${name}] HTTP ${response.status()} ${response.url()}`)
    })
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })

    const editor = page.locator('.cm-content').first()
    const eventually = async (check, what) => {
      const deadline = Date.now() + 15_000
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
    const shown = async (part) => (await editor.innerText()).includes(part)
    const toast = (text) => page.locator('.toast', { hasText: text }).first()
    /** What the status bar says of suggestions; there on a phone too. */
    const status = page.locator('.statusbar').getByText(/^\d+ waiting$/)
    const waiting = (number) =>
      number === 0 ? status.waitFor({ state: 'detached' }) : status.filter({ hasText: new RegExp(`^${number} waiting$`) }).waitFor()

    const changesTab = page.locator('.changes-view')
    const detail = page.locator('.change-detail')
    const rows = (...texts) => texts.reduce((found, hasText) => found.filter({ hasText }), changesTab.getByRole('listitem'))
    const button = (label) => detail.getByRole('button', { name: label, exact: true })
    /** The suggestions, and one of them open. The one shown last may still be there on a phone. */
    const review = async (...texts) => {
      await status.click()
      await changesTab.waitFor()
      if (await button('Back').isVisible()) await button('Back').click()
      await changesTab.getByRole('tab', { name: /^Waiting/ }).click()
      const row = rows(...texts)
      await row.locator('[data-change]').click()
      await detail.waitFor()
    }
    /** The newest change to `note` in the history, as the server has it for the person. */
    const lastChange = async (note) => {
      const { entries } = await (await ask(TOKEN, 'GET', `/api/history?path=${encodeURIComponent(note)}&limit=1`)).json()
      return entries[0]
    }
    const mustBeApproved = async (note) => {
      const entry = await lastChange(note)
      must(entry.actor.kind === 'ai' && entry.actor.name === AI, `it is put down to ${JSON.stringify(entry.actor)}`)
      must(entry.approvedBy?.kind === 'person' && entry.approvedBy.id === 'owner', `approved by ${JSON.stringify(entry.approvedBy)}`)
      return entry
    }
    const mustFit = async () => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      if (!touch) return
      const low = await changesTab.locator('button:visible, [role="tab"]:visible').evaluateAll((buttons) =>
        buttons.filter((one) => one.getBoundingClientRect().height < 43.5).map((one) => one.textContent),
      )
      must(low.length === 0, `too low to touch: ${JSON.stringify(low)}`)
    }

    /* ---- the walk ------------------------------------------------------------ */

    await step(at('an AI gets a key with nothing said about it, and has to ask first'), async () => {
      const made = await command('--vault', folder, '--add-ai', AI)
      key = /\bslk_[\w-]{43}(?![\w-])/.exec(made)?.[0]
      must(key, `no key in ${JSON.stringify(made)}`)
      must(/suggest changes everywhere else/.test(made) && /change Memory/.test(made), `it says ${JSON.stringify(made)}`)
      const vault = await (await ask(key, 'GET', '/api/vault')).json()
      must(vault.features.includes('proposals'), `the server says it does ${vault.features}`)
      const program = memoryProgram()
      if (program) app = await App.start(program, 'claude-code', { address: origin, token: key, access: 'full' })
      else console.log('  (no built program: the AI is played by plain requests)')
    })

    await step(at('a device connects, and somebody writes in a note'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await openNote('Plan')
      await write()
      await page.keyboard.type('Typed before.')
      await holds('Plan.md', (text) => text === `${PLAN}Typed before.`, 'what was typed was not saved')
      must((await status.count()) === 0, 'something waits already')
    })

    await step(at('what the AI wants to change there meanwhile is not done, and the person is told that it waits'), async () => {
      const asked = suggests('Plan.md', 'opens in May.\n\nWho pays is not decided.', 'opens in June.\n\nThe bank pays.')
      await page.keyboard.type(' Typed as it asked.', { delay: 40 })
      await asked
      await waiting(1)
      await toast(`${AI} suggested a change to "Plan".`).waitFor()
      await holds('Plan.md', (text) => text === `${PLAN}Typed before. Typed as it asked.`, 'the note is not what the person typed')
      must((await shown('opens in May')) && !(await shown('June')), 'the note on the screen was changed')
      const [own] = await itsOwn('waiting')
      must(own.path === 'Plan.md' && own.action === 'edit' && own.actor.name === AI, `it is told ${JSON.stringify(own)}`)
    })

    await step(at('one part of it is accepted, and all that was typed since stays'), async () => {
      // At once: what was typed last may not be saved yet.
      await page.keyboard.type(' Typed after.')
      await review('Plan')
      const difference = detail.getByRole('group', { name: 'What was changed' }).or(detail.getByRole('group', { name: 'What would change' }))
      await difference.first().waitFor()
      const parts = detail.getByRole('checkbox', { name: /Use this part/ })
      must((await parts.count()) === 2, `it has ${await parts.count()} parts`)
      for (const part of await parts.all()) must(await part.isChecked(), 'a part is left out to begin with')
      await parts.nth(1).click()
      await mustFit()
      must((await onDisk('Plan.md')).includes('opens in May'), 'it was changed before the person said yes')
      await button('Accept 1 of 2 parts').click()
      const wanted = `${PLAN.replace('in May', 'in June')}Typed before. Typed as it asked. Typed after.`
      await holds('Plan.md', (text) => text === wanted, 'the note is not the part and what was typed')
      await waiting(0)
      const entry = await mustBeApproved('Plan.md')
      must(entry.edited === true, 'the history does not say that the person took only a part')
      await openNote('Plan')
      await eventually(() => shown('opens in June'), 'the note on the screen has the old text')
      must(await shown('Typed after.'), 'what was typed last is gone from the screen')
      const [own] = await itsOwn('settled')
      must(own.result === 'accepted' && own.path === 'Plan.md', `the AI is told ${JSON.stringify(own)}`)
    })

    await step(at('one is written over before it is accepted, and half a text is not lost by leaving'), async () => {
      await suggests('List.md', '- milk', '- milk\n- caviar')
      await waiting(1)
      await review('List')
      await button('Edit first').click()
      const field = detail.getByRole('textbox', { name: 'The text to accept' })
      const offered = await field.inputValue()
      must(offered === '# List\n\n- bread\n- milk\n- caviar\n\nFrom the market.', `it offers ${JSON.stringify(offered)}`)
      await field.fill(offered.replace('- caviar', '- olives, two jars'))
      await mustFit()
      // Looking something up in a note is not giving it up.
      await openNote('Plan')
      await review('List')
      if (!(await field.isVisible())) await button('Edit first').click()
      must((await field.inputValue()).includes('- olives, two jars'), 'what was typed there is gone after a look at a note')
      // Leaving it asks first, and staying keeps the text.
      await button('Cancel').click()
      const question = page.getByRole('dialog')
      await question.waitFor()
      await page.keyboard.press('Escape')
      await question.waitFor({ state: 'detached' })
      must((await field.inputValue()).includes('- olives, two jars'), 'what was typed there is gone')
      // What is typed while the answer is on its way is not accepted any more, and not lost either.
      let answer
      const typed = new Promise((resolve) => (answer = resolve))
      const slowly = async (route) => {
        if (route.request().method() === 'PUT') await typed
        await route.continue()
      }
      await page.route(isFileCall, slowly)
      await button('Accept').click()
      await field.press('Control+End')
      await page.keyboard.type(' And wine.')
      answer()
      const wanted = LIST.replace('- milk\r\n', '- milk\r\n- olives, two jars\r\n')
      await holds('List.md', (text) => text === wanted, 'the list is not what the person wrote')
      const entry = await mustBeApproved('List.md')
      must(entry.edited === true, 'the history does not say that the person edited it')
      await waiting(0)
      await page.unroute(isFileCall, slowly)
      must((await field.inputValue()).endsWith(' And wine.'), 'what was typed after "Accept" is gone')
      await button('Back').click()
      const left = changesTab.getByRole('textbox', { name: 'What you typed for "List"' })
      must((await left.inputValue()).endsWith(' And wine.'), 'what is left over does not say what was typed')
      await mustFit()
      await changesTab.getByRole('button', { name: 'Throw it away' }).click()
      await left.waitFor({ state: 'detached' })
    })

    await step(at('one is turned down with a reason, and the AI reads it'), async () => {
      const before = await onDisk('Plan.md')
      await suggests('Plan.md', 'Who pays is not decided.', 'The bank pays.')
      await waiting(1)
      await review('Plan')
      await button('Reject…').click()
      const question = page.getByRole('dialog')
      await question.getByText('Why? The AI will be told.').waitFor()
      await question.getByRole('textbox').fill(WHY)
      await question.getByRole('button', { name: 'Reject', exact: true }).click()
      await waiting(0)
      must((await onDisk('Plan.md')) === before, 'the note was changed')
      const [own] = await itsOwn('settled')
      must(own.result === 'rejected' && own.reason === WHY, `the AI is told ${JSON.stringify(own)}`)
      if (!app) return
      const { said } = await app.does('memory_overview', {})
      must(said.includes(WHY), `the AI app does not read why: ${said}`)
    })

    await step(at('where the person changed the same line since, they are asked, and nothing is written before'), async () => {
      await openNote('Plan')
      await write()
      await suggests('Plan.md', 'Nothing yet.', 'Ask the baker.')
      await waiting(1)
      await editor.getByText('Nothing yet.').click()
      await page.keyboard.press('Home')
      await page.keyboard.type('By hand: ')
      await holds('Plan.md', (text) => text.includes('By hand: Nothing yet.'), 'what was typed was not saved')
      const before = await onDisk('Plan.md')
      await review('Plan')
      await button('Accept').click()
      const keep = detail.getByRole('radio', { name: 'Keep what is there now' })
      await keep.waitFor()
      must(await keep.isChecked(), 'the text of the person is not the one that is chosen')
      must((await onDisk('Plan.md')) === before, 'the note was changed before the person chose')
      await mustFit()
      await detail.getByRole('radio', { name: 'Use the suggestion' }).check()
      await button('Accept with these choices').click()
      await holds('Plan.md', (text) => text.includes('Ask the baker.') && !text.includes('By hand:'), 'the choice was not followed')
      must((await onDisk('Plan.md')).includes('Typed after.'), 'the rest of the note is not what it was')
      await waiting(0)
      // They can still have their own words back.
      await openNote('Plan')
      await run('Undo the last AI change to this note')
      await holds('Plan.md', (text) => text === before, 'the undo of it went wrong')
    })

    await step(at('a rename waits as well, and the links follow it once it is accepted'), async () => {
      const answer = await ask(key, 'POST', '/api/rename', {
        headers: { 'content-type': 'application/json', 'x-spacelink-session': session },
        body: JSON.stringify({ from: 'Work/Supplier.md', to: 'Work/Carpenter.md' }),
      })
      await mustWait(answer, 'Work/Supplier.md')
      await waiting(1)
      must((await isThere('Work/Supplier.md')) && !(await isThere('Work/Carpenter.md')), 'it was renamed at once')
      await review('Carpenter')
      await button('Accept').click()
      await holds('Work/Carpenter.md', (text) => text === '# Supplier\n\nOpen on Mondays.\n', 'it was not renamed')
      await holds('Work/Orders.md', (text) => text.includes('[[Carpenter'), 'the link does not follow')
      must(!(await isThere('Work/Supplier.md')), 'the old name is there still')
      await waiting(0)
      const entry = await mustBeApproved('Work/Carpenter.md')
      must(entry.action === 'rename' && entry.from === 'Work/Supplier.md', `the history says ${JSON.stringify(entry)}`)
    })

    await step(at('what a note says by then is shown before it comes to where the AI may not write'), async () => {
      const writes = async (text) => {
        const answer = await ask(key, 'PUT', file('Memory/Prices.md'), { headers: { 'x-spacelink-session': session }, body: text })
        must(answer.ok, `it may not write in its memory: ${answer.status}`)
      }
      await writes('# Prices\n\nA chair is 40.\n')
      const answer = await ask(key, 'POST', '/api/rename', {
        headers: { 'content-type': 'application/json', 'x-spacelink-session': session },
        body: JSON.stringify({ from: 'Memory/Prices.md', to: 'Work/Prices.md' }),
      })
      await mustWait(answer, 'Memory/Prices.md')
      await waiting(1)
      await writes('# Prices\n\nA chair is 400.\n')
      const held = detail.getByRole('group', { name: 'What it holds now' })
      const stays = async (text) => {
        must(!(await isThere('Work/Prices.md')), 'it was renamed with a text nobody had seen')
        must((await onDisk('Memory/Prices.md')) === text, 'the note is not as the AI left it')
      }

      // Not with all the others: there nobody has seen it.
      await status.click()
      if (await button('Back').isVisible()) await button('Back').click()
      await changesTab.getByRole('button', { name: 'Accept all' }).click()
      await toast('Accepted 0 suggestions. 1 needs you: "Prices".').waitFor()
      await stays('# Prices\n\nA chair is 400.\n')

      await review('Prices')
      await held.getByText('A chair is 400.').waitFor()
      await detail.getByText('The note was changed after this was suggested. Below is what it holds now.').waitFor()
      await mustFit()
      // And once more, while the person reads it.
      await writes('# Prices\n\nA chair is 4000.\n')
      await button('Accept').click()
      await detail.getByText('"Prices" was changed while you looked at it. What it holds now is shown below.').waitFor()
      await held.getByText('A chair is 4000.').waitFor()
      await stays('# Prices\n\nA chair is 4000.\n')
      await mustFit()
      await button('Accept it as it is now').click()
      await holds('Work/Prices.md', (text) => text === '# Prices\n\nA chair is 4000.\n', 'it was not renamed')
      must(!(await isThere('Memory/Prices.md')), 'the old name is there still')
      await waiting(0)
      await mustBeApproved('Work/Prices.md')
    })

    await step(at('so does a deletion, and what was deleted that way comes back'), async () => {
      const there = await ask(key, 'GET', file('Work/Budget.md'))
      const answer = await ask(key, 'DELETE', file('Work/Budget.md'), {
        headers: { 'if-match': there.headers.get('etag'), 'x-spacelink-session': session },
      })
      await mustWait(answer, 'Work/Budget.md')
      await waiting(1)
      must(await isThere('Work/Budget.md'), 'it was deleted at once')
      await review('Budget')
      await button('Accept').click()
      await eventually(async () => !(await isThere('Work/Budget.md')), 'it is there still')
      await waiting(0)
      await mustBeApproved('Work/Budget.md')
      await run('Show deleted notes')
      await rows('Budget').getByRole('button', { name: /^Undo/ }).click()
      await holds('Work/Budget.md', (text) => text === '# Budget\n\nRent 900\n', 'it did not come back')
    })

    await step(at('all of one conversation is accepted at once, but for what needs an answer'), async () => {
      // By requests, as one sitting of the AI: a program and a request are two.
      await suggestsByRequest('List.md', (text) => text.replace('- bread', '- rye bread'))
      await suggestsByRequest('Plan.md', (text) => text.replace('opens in June.', 'opens in July.'))
      await waiting(2)
      await openNote('Plan')
      await write()
      await editor.getByText('opens in June.').click()
      await page.keyboard.press('End')
      await page.keyboard.type(' On a Friday.')
      await holds('Plan.md', (text) => text.includes('opens in June. On a Friday.'), 'what was typed was not saved')
      const before = await onDisk('Plan.md')
      await status.click()
      if (await button('Back').isVisible()) await button('Back').click()
      await changesTab.getByRole('button', { name: 'Accept all' }).click()
      await toast('Accepted 1 suggestion. 1 needs you: "Plan".').waitFor()
      await holds('List.md', (text) => text.startsWith('# List\r\n\r\n- rye bread\r\n- milk\r\n'), 'the list was not changed')
      must((await onDisk('Plan.md')) === before, 'the note was changed where the person had written')
      await waiting(1)
      await review('Plan')
      if (touch) await button('Reject…').click()
      else {
        // By keyboard alone: back to the list, to the suggestion again, and to the button.
        await page.keyboard.press('Escape')
        await rows('Plan').locator('[data-change]:focus').waitFor()
        await page.keyboard.press('Enter')
        await button('Reject…').focus()
        await page.keyboard.press('Enter')
      }
      await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click()
      await waiting(0)
    })

    await step(at('several at once: one is decided elsewhere, the others are turned down together'), async () => {
      const [plan, list] = [await onDisk('Plan.md'), await onDisk('List.md')]
      await suggests('Plan.md', '# Plan', '# The plan')
      await suggests('List.md', '# List', '# The list')
      const made = await ask(key, 'PUT', file('Work/Ideas.md'), {
        headers: { 'if-match': '*', 'x-spacelink-session': session },
        body: '# Ideas\n\nA second shop.\n',
      })
      const id = await mustWait(made, 'Work/Ideas.md')
      await waiting(3)
      await status.click()
      const tabs = changesTab.getByRole('tab', { name: 'Waiting (3)' })
      if (await button('Back').isVisible()) await button('Back').click()
      await tabs.waitFor()
      must((await rows('Ideas').count()) === 1, 'the new note is not in the list')
      await mustFit()
      // As by the same person on another device.
      const settled = await ask(TOKEN, 'POST', '/api/proposals/settle', {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, result: 'rejected' }),
      })
      must(settled.ok, `it could not be decided: ${settled.status} ${await settled.text()}`)
      await waiting(2)
      await rows('Ideas').waitFor({ state: 'detached' })
      for (;;) {
        const all = changesTab.getByRole('button', { name: 'Reject all…' })
        if ((await all.count()) === 0) break
        await all.first().click()
        const question = page.getByRole('dialog')
        await question.getByRole('button', { name: /^Reject/ }).click()
        await question.waitFor({ state: 'detached' })
        await page.waitForTimeout(300)
      }
      await waiting(0)
      await changesTab.getByText('Nothing is waiting for you.').waitFor()
      must((await onDisk('Plan.md')) === plan && (await onDisk('List.md')) === list, 'a note was changed all the same')
      must(!(await isThere('Work/Ideas.md')), 'the new note was made all the same')
      const left = await itsOwn('waiting')
      must(left.length === 0, `these wait still: ${JSON.stringify(left)}`)
    })

    await step(at('the memory it writes without asking, but a task it could only suggest to take it is not given'), async () => {
      const topics = await ask(key, 'GET', file('Memory/Topics.md'))
      const saved = await ask(key, 'PUT', file('Memory/Topics.md'), {
        headers: { 'if-match': topics.headers.get('etag') },
        body: '# Topics\n\n- The shop opens in June.\n',
      })
      must(saved.ok, `it could not write in its memory: ${saved.status} ${await saved.text()}`)
      await command('--set-access', AI, '--access', 'propose')
      const vault = await (await ask(key, 'GET', '/api/vault')).json()
      must(JSON.stringify(vault.access) === '[{"folder":"","access":"propose"}]', `its rules are ${JSON.stringify(vault.access)}`)
      if (!app) return
      const { ok, said } = await app.does('claim_task', { task: 'Memory/Tasks/Sort the photos.md' })
      must(!ok && said.includes('You may only suggest changes in "Memory", so you cannot take a task'), `it was told ${said}`)
      must((await onDisk('Memory/Tasks/Sort the photos.md')) === TASK, 'the task was changed')
      must((await itsOwn('waiting')).length === 0, 'its claim waits as a suggestion')
    })

    await step(at('nobody was made to keep two versions'), async () => {
      const copies = (await readdir(folder, { recursive: true })).filter((one) => one.includes('(conflict '))
      must(copies.length === 0, `there are conflict copies: ${copies.join(', ')}`)
    })
  } finally {
    await context?.close()
    await app?.stop()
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
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'approval') > 0 ? 1 : 0
