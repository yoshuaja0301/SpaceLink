/**
 * One task between a person and two AI apps, and what the guardian finds.
 *
 * The person writes a task down, both apps want it, and one gets it. It asks
 * something, the person answers in the app, and it finishes. What must hold is
 * that a task is never held by two, and that nothing anybody typed is lost; so
 * what the notes hold is read from the disk with `fs`, and not only from the
 * page. After that the notes get something wrong with them. The person settles what
 * the app found by itself, which a second device then knows, and an AI app files a
 * contradiction, which no rule can see.
 *
 * The apps are two programs, each started and spoken to as an AI app does it
 * (`spacelink-desktop mcp`), with settings of its own as on two PCs. Set
 * `SPACELINK_MCP_CMD` to the program to use; without it, it is the one that was
 * built last in `target/`. Where there is none that knows tasks and reviews, as in the job
 * that has no Rust, the apps are played by requests with the same rules, and it
 * says so.
 *
 * The whole of it runs twice, on a desktop, where the task is made and answered
 * by keyboard alone, and on a screen as wide as a phone.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { readReady, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { App, memoryProgram } from './aiApp.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

const problems = []

/* ------------------------------------------------------------------ the apps */

/** An AI app played by requests: the two tools a task goes through, as docs/TASKS.md has them. */
class Played {
  #claims = new Map()

  constructor(id, name, origin) {
    this.name = name
    this.url = (path) => `${origin}/api/file?path=${encodeURIComponent(path)}`
    this.headers = {
      authorization: `Bearer ${TOKEN}`,
      'x-spacelink-client': 'assistant',
      'x-spacelink-actor': id,
      'x-spacelink-actor-name': encodeURIComponent(name),
      'x-spacelink-session': `e2e-${id}`,
    }
  }

  async does(tool, { task, text = '', status = 'doing' }) {
    for (;;) {
      const there = await fetch(this.url(task), { headers: this.headers })
      const before = await there.text()
      const is = (key) => new RegExp(`^${key}: (.*)$`, 'm').exec(before)?.[1]
      const title = /^# (.*)$/m.exec(before)[1]
      const mine = is('claim') !== undefined && is('claim') === this.#claims.get(task)
      const no = (said) => ({ ok: false, said })
      if (tool === 'claim_task') {
        if (is('status') === 'doing' && !mine) return no(`"${title}" is being done by ${is('claimed_by')} until later.`)
        if (is('status') !== 'todo') return no(`"${title}" is ${is('status')}.`)
      } else if (!mine) {
        return no(`The user took "${title}" back. Nothing was saved. Stop working on it.`)
      }
      const claim = mine ? is('claim') : `c${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`
      const until = `${new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 19)}Z`
      const kept = before.replace(/^(?:status|claimed_by|claimed_until|claim): .*\n/gm, '')
      const held = { doing: `claimed_by: ${this.name}\nclaimed_until: ${until}\nclaim: ${claim}\n`, done: `claimed_by: ${this.name}\n` }
      const properties = kept.replace(/\n---\n/, `\nstatus: ${status}\n${held[status] ?? ''}---\n`)
      const now = new Date()
      const two = (part) => String(part).padStart(2, '0')
      const at = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`
      const said = tool === 'claim_task' ? 'Claimed.' : `${status === 'waiting' ? 'Question: ' : ''}${text}`
      const log = `${/^## Log$/m.test(kept) ? '' : '\n## Log\n\n'}- ${at} (${this.name}): ${said}\n`
      const headers = { ...this.headers, 'if-match': there.headers.get('etag') }
      const saved = await fetch(this.url(task), { method: 'PUT', headers, body: properties + log })
      if (saved.status === 409) continue
      if (!saved.ok) return no(`${saved.status} ${await saved.text()}`)
      if (status === 'doing') this.#claims.set(task, claim)
      else this.#claims.delete(task)
      return { ok: true, said: properties + log }
    }
  }

  /** Files what it found in two notes, which is a line in the review note. */
  async files(notes, why) {
    const url = this.url('Memory/Review.md')
    const now = new Date()
    const two = (part) => String(part).padStart(2, '0')
    const at = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
    const id = `p-${[...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
    const links = notes.map((note) => `[[${note}]]`).join(' ')
    for (;;) {
      const there = await fetch(url, { headers: this.headers })
      const text = await there.text()
      const body = `${text.trimEnd()}\n\n## Found by AIs\n\n- [ ] ${at} (${this.name}): contradiction: ${why} ${links} ^${id}\n`
      const saved = await fetch(url, { method: 'PUT', headers: { ...this.headers, 'if-match': there.headers.get('etag') }, body })
      if (saved.status !== 409) return { ok: saved.ok, said: `${saved.status}` }
    }
  }

  stop() {}
}

const APPS = [
  { client: 'claude-code', id: 'claude-code', name: 'Claude Code' },
  { client: 'codex-mcp-client', id: 'codex', name: 'ChatGPT Codex' },
]

/** Both apps, connected to the server at `origin`. */
async function startApps(origin) {
  const command = memoryProgram()
  if (command) {
    const apps = []
    for (const { client, name } of APPS) apps.push(Object.assign(await App.start(command, client, { address: origin, token: TOKEN }), { name }))
    if (apps.every((app) => app.knowsTasks && app.tools.includes('file_review'))) return apps
    for (const app of apps) await app.stop()
    must(!process.env.SPACELINK_MCP_CMD, `${command[0]} has no tools for tasks and reviews`)
  }
  console.log('  (no built program that knows tasks and reviews: the AI apps are played by plain requests)')
  return APPS.map(({ id, name }) => new Played(id, name, origin))
}

/* ------------------------------------------------------------------ the walk */

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 16. tasks — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-tasks-e2e-'))
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  const LOGO = 'Memory/Tasks/Choose a logo.md'
  const PHOTOS = 'Memory/Tasks/Sort the photos.md'
  let server
  let context
  let apps = []
  try {
    await mkdir(join(folder, 'Memory', 'Tasks'), { recursive: true })
    await writeFile(join(folder, 'Home.md'), '# Home\n\n- [ ] Call the bank (due 2020-01-02)\n- [ ] Water the plants\n')
    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    apps = await startApps(origin)

    /** A page in a storage of its own, as on another device. */
    const newDevice = async () => {
      const made = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', hasTouch: touch, isMobile: touch })
      const page = await made.newPage()
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
      })
      page.on('response', (response) => {
        if (response.status() >= 400) problems.push(`[${name}] HTTP ${response.status()} ${response.url()}`)
      })
      await page.goto(origin, { waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      return page
    }
    const connect = async (page) => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
    }
    const page = await newDevice()
    context = page.context()

    const eventually = async (check, what) => {
      const deadline = Date.now() + 15_000
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await page.waitForTimeout(100)
      }
    }
    const holds = (note, check, what) =>
      eventually(
        async () => check(await onDisk(note).catch(() => '')),
        async () => `${what}: ${note} holds ${JSON.stringify(await onDisk(note).catch(() => null))}`,
      )
    /** Its value in the properties of a task, or undefined. */
    const property = (text, key) => new RegExp(`^${key}: (.*)$`, 'm').exec(text.split('\n---\n')[0])?.[1]

    const board = page.locator('.task-board')
    const ribbon = page.locator('.ribbon').getByRole('button', { name: /^Tasks/ })
    /** The cards of one column. A phone shows one at a time, under its tab. */
    const cards = async (column, title) => {
      if (touch) await board.getByRole('tab', { name: new RegExp(`^${column}`) }).tap()
      return board.getByRole(touch ? 'tabpanel' : 'region', { name: column }).getByRole('listitem').filter({ hasText: title })
    }
    const card = async (column, title) => {
      const found = await cards(column, title)
      await found.waitFor()
      return found
    }

    await step(at('a device connects, and its board is empty'), async () => {
      await connect(page)
      await ribbon.click()
      await board
        .getByText('No tasks yet. Make one here, or ask an AI app that is connected to SpaceLink to make one.')
        .waitFor()
    })

    await step(at(`a task is written down${touch ? '' : ' by keyboard alone'}`), async () => {
      const form = page.getByRole('dialog')
      if (touch) {
        await board.getByRole('button', { name: 'New task' }).tap()
        await form.getByLabel('Title').fill('Choose a logo')
        await form.getByLabel('Description').fill('For the shop.\n\n- [ ] Make two')
        await form.getByRole('button', { name: 'Create task' }).tap()
      } else {
        await board.getByRole('button', { name: 'New task' }).focus()
        await page.keyboard.press('n')
        await form.waitFor()
        // The title has the focus, or this is typed nowhere.
        await page.keyboard.type('Choose a logo')
        await page.keyboard.press('Tab')
        await page.keyboard.type('For the shop.\n\n- [ ] Make two')
        await form.getByRole('button', { name: 'Create task' }).focus()
        await page.keyboard.press('Enter')
      }
      await form.waitFor({ state: 'detached' })
      await card('To do', 'Choose a logo')
      const text = await onDisk(LOGO)
      must(property(text, 'type') === 'task' && property(text, 'status') === 'todo', `not a task: ${JSON.stringify(text)}`)
      must(text.includes('# Choose a logo\n\nFor the shop.\n\n- [ ] Make two'), `not what was typed: ${JSON.stringify(text)}`)
    })

    let holder
    let other
    await step(at('two AI apps want it at once, and one gets it'), async () => {
      const answers = await Promise.all(apps.map((app) => app.does('claim_task', { task: LOGO })))
      const got = answers.flatMap((answer, nth) => (answer.ok ? [nth] : []))
      must(got.length === 1, `${got.length} got it: ${JSON.stringify(answers)}`)
      holder = apps[got[0]]
      other = apps[1 - got[0]]
      const refusal = answers[1 - got[0]].said
      must(refusal.includes(`"Choose a logo" is being done by ${holder.name} until`), `the other was told: ${refusal}`)
      const text = await onDisk(LOGO)
      must(property(text, 'claimed_by') === holder.name, `it is held by ${property(text, 'claimed_by')}`)
      must(text.split('): Claimed.').length === 2, `claimed more than once: ${JSON.stringify(text)}`)
      // Without a reload. Four hours on is another day in the evening.
      await (await card('Doing', 'Choose a logo')).getByText(new RegExp(`${holder.name}, until (\\d+ \\w+ )?\\d\\d:\\d\\d`)).waitFor()
      return `${holder.name} has it`
    })

    const answerIn = (where) => where.getByRole('textbox', { name: 'Your answer' })
    await step(at('it asks something, and the board says that the person is needed'), async () => {
      const asked = await holder.does('update_task', { task: LOGO, text: 'Blue or green?', status: 'waiting' })
      must(asked.ok, `it could not ask: ${asked.said}`)
      await (await card('Needs you', 'Choose a logo')).getByText('Blue or green?').waitFor()
      const label = await ribbon.getAttribute('aria-label')
      must(label === 'Tasks, 1 needs you', `the button says ${label}`)
    })

    await step(at('half an answer is still there after a reload'), async () => {
      const field = answerIn(await card('Needs you', 'Choose a logo'))
      if (touch) await field.tap()
      else {
        await (await card('Needs you', 'Choose a logo')).getByRole('button', { name: 'Choose a logo', exact: true }).focus()
        await page.keyboard.press('a')
      }
      await page.keyboard.type('Green, as')
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      if ((await board.count()) === 0) await ribbon.click()
      const kept = await answerIn(await card('Needs you', 'Choose a logo')).inputValue()
      must(kept === 'Green, as', `the field holds ${JSON.stringify(kept)}`)
    })

    await step(at('the answer reaches the task, and the task is free again'), async () => {
      const asked = await card('Needs you', 'Choose a logo')
      await answerIn(asked).focus()
      await page.keyboard.press('End')
      await page.keyboard.type(' on the door.')
      const send = asked.getByRole('button', { name: 'Send answer' })
      if (touch) await send.tap()
      else {
        await send.focus()
        await page.keyboard.press('Enter')
      }
      await holds(LOGO, (text) => /\): Answer: Green, as on the door\.$/m.test(text), 'the answer is not in the log')
      must(property(await onDisk(LOGO), 'status') === 'todo', 'it is not free')
      await card('To do', 'Choose a logo')
      must((await ribbon.getAttribute('aria-label')) === 'Tasks', 'the button still says that somebody is needed')
    })

    await step(at('the AI app reads the answer, finishes, and the person sees what came of it'), async () => {
      const again = await holder.does('claim_task', { task: LOGO })
      must(again.ok && again.said.includes('Answer: Green, as on the door.'), `it was given: ${again.said}`)
      const done = await holder.does('update_task', { task: LOGO, text: 'The green one is in [[Home]].', status: 'done' })
      must(done.ok, `it could not finish: ${done.said}`)
      const finished = await card('Done', 'Choose a logo')
      await finished.getByText(holder.name).waitFor()
      const late = await other.does('claim_task', { task: LOGO })
      must(!late.ok, `the other took a finished task: ${late.said}`)
      await finished.getByRole('button', { name: 'Choose a logo', exact: true }).click()
      await page.locator('.markdown-preview, .cm-content').first().getByText('The green one is in').waitFor()
      const text = await onDisk(LOGO)
      must(property(text, 'claim') === undefined && property(text, 'claimed_until') === undefined, 'the claim was left behind')
    })

    await step(at('a task taken back from an AI app is not written over by it'), async () => {
      // Written by another program, so it also shows that the board follows the folder.
      await writeFile(join(folder, PHOTOS), '---\ntype: task\nstatus: todo\n---\n# Sort the photos\n')
      await ribbon.click()
      await card('To do', 'Sort the photos')
      const got = await other.does('claim_task', { task: PHOTOS })
      must(got.ok, `it could not take it: ${got.said}`)
      const held = await card('Doing', 'Sort the photos')
      await held.getByText(new RegExp(`${other.name}, until`)).waitFor()
      await held.getByRole('button', { name: 'More actions for "Sort the photos"' }).click()
      await page.getByRole('menuitem', { name: `Take back from ${other.name}` }).click()
      const question = page.getByRole('dialog')
      await question.getByText(`Take "Sort the photos" back from ${other.name}? What it reports after this will not be saved.`).waitFor()
      await question.getByRole('button', { name: 'Take back' }).click()
      await card('To do', 'Sort the photos')
      const before = await onDisk(PHOTOS)
      const told = await other.does('update_task', { task: PHOTOS, text: 'All sorted.', status: 'done' })
      must(!told.ok && told.said.includes('The user took "Sort the photos" back.'), `it was told: ${told.said}`)
      must((await onDisk(PHOTOS)) === before, 'what it reported was saved all the same')
    })

    await step(at('the person does it themselves, and says what came of it'), async () => {
      const free = await card('To do', 'Sort the photos')
      if (touch) {
        await free.getByRole('button', { name: 'More actions for "Sort the photos"' }).tap()
        await page.getByRole('menuitem', { name: 'Mark as done…' }).tap()
      } else {
        await free.getByRole('button', { name: 'Sort the photos', exact: true }).focus()
        await page.keyboard.press('d')
      }
      await free.getByRole('textbox', { name: 'What came of it?' }).fill('In two albums.')
      await free.getByRole('button', { name: 'Mark as done', exact: true }).click()
      await card('Done', 'Sort the photos')
      const text = await onDisk(PHOTOS)
      must(property(text, 'status') === 'done' && property(text, 'claimed_by') === 'User', `it says ${JSON.stringify(text)}`)
      must(text.endsWith('(User): In two albums.\n'), `what was typed is not the last of the log: ${JSON.stringify(text)}`)
      const late = await other.does('claim_task', { task: PHOTOS })
      must(!late.ok, `an AI app took a finished task: ${late.said}`)
    })

    await step(at('a checkbox of another note is ticked from the board'), async () => {
      await board.getByText(/^Checkboxes in notes \(\d+\)$/).click()
      await board.getByRole('checkbox', { name: /Call the bank/ }).click()
      await holds(
        'Home.md',
        (text) => text === '# Home\n\n- [x] Call the bank (due 2020-01-02)\n- [ ] Water the plants\n',
        'only that box should be ticked',
      )
    })

    await step(at('the board fits the screen'), async () => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      const inside = await board.evaluate((element) => element.scrollWidth - element.clientWidth)
      must(inside <= 0, `the board is ${inside}px wider than its place`)
      if (!touch) return
      const low = await board.locator('button:visible, [role="tab"]:visible').evaluateAll((buttons) =>
        buttons.filter((one) => one.getBoundingClientRect().height < 43.5).map((one) => one.getAttribute('aria-label') ?? one.textContent),
      )
      must(low.length === 0, `too low to touch: ${JSON.stringify(low)}`)
    })

    /* ------------------------------------------------------------ the guardian */

    const REVIEW = 'Memory/Review.md'
    const SITE = 'Memory/Website.md'
    const press = (button) => (touch ? button.tap() : button.click())
    const reviewOf = (page) => {
      const panel = page.locator('.review-panel')
      return {
        panel,
        ribbon: page.locator('.ribbon').getByRole('button', { name: /^Review/ }),
        item: (text) => panel.locator('.review-item').filter({ hasText: text }),
        says: (text) => panel.locator('.review-said').getByText(text, { exact: true }).waitFor(),
      }
    }
    const { panel, item, says, ribbon: shield } = reviewOf(page)
    /** The line of the review note that says `text`, or undefined. */
    const lineOf = (text, words) => text.split('\n').find((line) => line.includes(words))

    await step(at('the review shows what can be told without an AI'), async () => {
      await writeFile(join(folder, 'Memory', 'Servers.md'), '# Servers\n\n- 2026-12-20 (ChatGPT Codex): The website was moved to the new server.\n')
      await writeFile(join(folder, 'Suppliers.md'), '# Suppliers\n\nOpen on Mondays.\n')
      await writeFile(
        join(folder, SITE),
        '# Website\n\n- 2026-10-02 (Claude): The site runs on the old server.\n- The pictures are from the [[Supplier]].\n- [ ] Renew the domain (due 2020-03-04)\n',
      )
      await press(shield)
      await item('[[Supplier]] leads nowhere. Did you mean "Suppliers"?').waitFor()
      await item('Renew the domain').waitFor()
      await panel.getByText('For contradictions, ask a connected AI app: “Check my notes for contradictions.”').waitFor()
      // The board has what is waiting there; a checkbox that was ticked is no matter any more.
      must((await item('Call the bank').count()) === 0, 'what was ticked is still looked at')
      must((await onDisk(REVIEW).catch(() => null)) === null, 'looking alone made a note')
    })

    await step(at(`what is dismissed can be brought back, and is settled in a note${touch ? '' : ', by keyboard alone'}`), async () => {
      const due = item('Renew the domain')
      if (touch) await due.getByRole('button', { name: 'Dismiss' }).tap()
      else {
        await due.locator('.review-text').focus()
        await page.keyboard.press('d')
      }
      await says('Dismissed.')
      await due.waitFor({ state: 'detached' })
      await holds(REVIEW, (text) => /^- \[x\] .*\[\[Memory\/Website\]\].* \^r-[0-9a-f]{16}$/m.test(text), 'the dismissal is not in it')
      await press(panel.getByRole('button', { name: 'Undo' }))
      await says('It is back in the list.')
      await due.waitFor()
      await holds(REVIEW, (text) => !text.includes('[x]'), 'it is still settled')
      await press(due.getByRole('button', { name: 'Dismiss' }))
      await due.waitFor({ state: 'detached' })
      await holds(REVIEW, (text) => text.includes('- [x] '), 'the second dismissal is not in it')
      must((await onDisk(SITE)).includes('- [ ] Renew the domain (due 2020-03-04)'), 'the checkbox itself was touched')
    })

    await step(at('another device is not shown it again'), async () => {
      const second = await newDevice()
      try {
        await connect(second)
        const there = reviewOf(second)
        await press(there.ribbon)
        await there.item('[[Supplier]] leads nowhere.').waitFor()
        must((await there.item('Renew the domain').count()) === 0, 'it is asked about what was dismissed')
      } finally {
        await second.context().close()
      }
    })

    await step(at('a link that leads nowhere is put right, and only that'), async () => {
      const before = await onDisk(SITE)
      await press(item('[[Supplier]] leads nowhere.').getByRole('button', { name: 'Link to "Suppliers"' }))
      await says('"Website" is changed.')
      await holds(SITE, (text) => text === before.replace('[[Supplier]]', '[[Suppliers]]'), 'more was changed, or less')
      await panel.getByText(/^Nothing to look at\. Checked \d+ notes just now\.$/).waitFor()
    })

    const WHY = 'The website is said to run on two servers.'
    let pair
    await step(at('an AI app files a contradiction, and the person sees it without a reload'), async () => {
      if (other instanceof Played) {
        const filed = await other.files(['Website', 'Servers'], WHY)
        must(filed.ok, `it could not file it: ${filed.said}`)
      } else {
        const looked = await other.does('review', {})
        // Two lines that may disagree, with a name for the two of them.
        pair = /\[(p-[0-9a-f]{16})\]\nA\. Memory\/Website\.md.*\nB\. Memory\/Servers\.md/.exec(looked.said)?.[1]
        must(looked.ok && pair, `it was given ${looked.said}`)
        const filed = await other.does('file_review', { findings: [{ id: pair, verdict: 'contradiction', why: WHY }] })
        must(filed.ok, `it could not file it: ${filed.said}`)
      }
      const found = item(WHY)
      await found.waitFor()
      await found.getByText(`A contradiction, says ${other.name}`).waitFor()
      must((await found.locator('.review-places button').count()) === 2, 'it does not name both notes')
      must(/^- \[ \] /.test(lineOf(await onDisk(REVIEW), WHY)), 'it is not open in the note')
    })

    await step(at('a task is made of it, and it is settled for the AI apps too'), async () => {
      await press(item(WHY).getByRole('button', { name: 'Make a task' }))
      await item(WHY).waitFor({ state: 'detached' })
      await holds(REVIEW, (text) => /^- \[x\] /.test(lineOf(text, WHY) ?? ''), 'it is not settled')
      await panel.locator('.review-said').getByText(/is on the board\.$/).waitFor()
      const made = (await readdir(join(folder, 'Memory', 'Tasks'))).filter((file) => file.startsWith('The website is said'))
      must(made.length === 1, `the tasks are ${JSON.stringify(await readdir(join(folder, 'Memory', 'Tasks')))}`)
      const text = await onDisk(`Memory/Tasks/${made[0]}`)
      must(text.includes('From [[Memory/Website]]') && text.includes('From [[Memory/Servers]]'), `it does not say where from: ${JSON.stringify(text)}`)
      await press(panel.getByRole('button', { name: 'Show on the board' }))
      await card('To do', 'The website is said to run')
      if (other instanceof Played) return
      const again = await holder.does('review', {})
      must(again.ok && !again.said.includes(pair), `the other app was given it again: ${again.said}`)
    })

    await step(at('the review fits the screen'), async () => {
      await writeFile(join(folder, 'Memory', 'Long.md'), `# Long\n\nSee [[Home#${'a-very-long-way'.repeat(10)}]].\n`)
      await press(shield)
      const found = item('a-very-long-way')
      await found.waitFor()
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      const inside = await panel.evaluate((element) => element.scrollWidth - element.clientWidth)
      must(inside <= 0, `the review is ${inside}px wider than its place`)
      if (!touch) return
      const low = await panel.locator('button:visible, summary:visible').evaluateAll((buttons) =>
        buttons.filter((one) => one.getBoundingClientRect().height < 43.5).map((one) => one.getAttribute('aria-label') ?? one.textContent),
      )
      must(low.length === 0, `too low to touch: ${JSON.stringify(low)}`)
    })

    await step(at('nobody was made to keep two versions'), async () => {
      const copies = (await readdir(folder, { recursive: true })).filter((file) => file.includes('(conflict '))
      must(copies.length === 0, `there are conflict copies: ${copies.join(', ')}`)
    })
  } finally {
    await context?.close()
    for (const app of apps) await app.stop()
    if (server && server.exitCode === null) {
      // It writes the last of the history as it goes.
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'tasks') > 0 ? 1 : 0
