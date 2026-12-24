/**
 * One browser, two people, a folder of notes each.
 *
 * Whoever signs in second must find nothing of the one before them. The
 * sharpest case is Ctrl+Z: both folders have a `Home.md`, so the editor stays
 * where it is, and an undo history that outlived the switch would write one
 * person's words into the other's folder.
 *
 * The server is a real one over real folders, and what the notes hold is read
 * back with `fs`. `08-sync-server.mjs` says why it picks its own port.
 */
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { spawnServer } from '../server/testing/serverUnderTest.mjs'
import { boot, must, openDevice, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const PASSWORD = 'a long enough password'
const BENS_NOTE = '# Home of Ben\n\nBread, milk.\n'
/** Whose address is one word wider than a toast. */
const LONG = 'somebody.with.a.very.long.name.and.an.address.to.match.it'

const root = await mkdtemp(join(tmpdir(), 'spacelink-switch-e2e-'))
const accounts = join(root, 'accounts.json')
const folder = (who) => join(root, who)

/** Make a person's folder and account, with the command a person would use. */
async function addPerson(who, note) {
  await mkdir(folder(who))
  await writeFile(join(folder(who), 'Home.md'), note)
  const made = spawnServer(
    ['--vault', folder(who), '--accounts', accounts, '--add-account', `${who}@example.com`, '--password', PASSWORD],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  )
  const code = await new Promise((done, failed) => {
    made.once('error', failed)
    made.once('exit', done)
  })
  if (code !== 0) throw new Error(`--add-account exited with ${code}`)
}

let server
let browser
let problems = []
try {
  await addPerson('anna', '# Home of Anna\n')
  await addPerson('ben', BENS_NOTE)
  await addPerson(LONG, '# Home of Somebody\n')

  server = spawnServer(
    ['--vault', folder('anna'), '--accounts', accounts, '--port', '0', '--dist', DIST, '--print-ready'],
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

  console.log('== 14. another person signs in ==')
  const opened = await boot({ url: origin })
  browser = opened.browser
  problems = opened.problems
  const { page } = opened
  const note = page.locator('.cm-content').first()

  /** Sign in as `who` in a tab, over whatever is open, and wait for their note. */
  const signIn = async (who, title, on = page) => {
    if ((await on.locator('.vault-picker').count()) === 0) {
      await on.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
    }
    if ((await on.locator('.vault-connect').count()) === 0) {
      await on.locator('.vault-picker-option[data-choice="remote"]').click()
    }
    await on.getByRole('radio', { name: 'Sign in' }).click()
    await on.getByLabel('Server address').fill(origin)
    await on.getByLabel('Email').fill(`${who}@example.com`)
    await on.getByLabel('Password').fill(PASSWORD)
    await on.locator('.vault-connect button[type="submit"]').click()
    await on.locator('.vault-picker').waitFor({ state: 'detached' })
    await on.locator('.cm-content, .markdown-preview-view').getByText(title).first().waitFor()
  }

  await step('what one person typed and took out again is saved', async () => {
    await signIn('anna', 'Home of Anna')
    await page.locator('[aria-label="Edit view"]').first().click()
    await note.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('pin 4711')
    await page.waitForTimeout(1500)
    must((await readFile(join(folder('anna'), 'Home.md'), 'utf8')).includes('pin 4711'), 'the note was not saved')
    for (let i = 0; i < 'pin 4711'.length; i++) await page.keyboard.press('Backspace')
    await page.keyboard.press('Control+Shift+S')
    await page.waitForTimeout(1500)
  })

  await step('Ctrl+Z after switching account brings none of it back', async () => {
    await signIn('ben', 'Home of Ben')
    await note.click()
    // Looked at after each one: two undos can put the words in and take them out again.
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Control+z')
      const shown = await note.innerText()
      must(shown.includes('Home of Ben') && !/4711|Anna/.test(shown), 'the editor shows ' + JSON.stringify(shown))
    }
    // Longer than the autosave waits: what an undo changed would be on disk.
    await page.waitForTimeout(2000)
    const stored = await readFile(join(folder('ben'), 'Home.md'), 'utf8')
    must(stored === BENS_NOTE, 'the note on disk is now ' + JSON.stringify(stored))
  })

  await step('undo still works on what the second person types', async () => {
    await page.keyboard.press('Control+End')
    await page.keyboard.type('eggs')
    must((await note.innerText()).includes('eggs'), 'nothing was typed')
    await page.keyboard.press('Control+z')
    must(!(await note.innerText()).includes('eggs'), 'the undo did nothing')
  })

  await step('the stars are each person’s own', async () => {
    const starred = page.locator('.starred-item')
    await page.locator('.ribbon').getByRole('button', { name: 'Starred and bookmarks', exact: true }).click()
    await page.waitForTimeout(400)
    must((await starred.count()) === 0, 'the second person was shown a star of the first')
    await signIn('anna', 'Home of Anna')
    must((await starred.count()) === 1, 'the first person lost their star')
  })

  /** Paste a picture into the open note, over a line on which it takes three seconds to arrive. */
  const pasteSlowly = async (name) => {
    await page.route('**/api/file?*', async (route) => {
      if (route.request().method() === 'PUT') await page.waitForTimeout(3000)
      await route.continue()
    })
    await note.click()
    await page.keyboard.press('Control+End')
    const sent = page.waitForRequest((request) => request.method() === 'PUT' && request.url().includes(name))
    await page.evaluate((called) => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File([new Uint8Array(2000)], called, { type: 'image/png' }))
      const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
      document.querySelector('.cm-content').dispatchEvent(paste)
    }, name)
    await sent
  }
  const has = (who, name) => access(join(folder(who), 'attachments', name)).then(() => true, () => false)
  const token = () => page.evaluate(() => JSON.parse(localStorage.getItem('spacelink.remote')).token)
  /** What the server says to a session, asked from outside the page. */
  const answerTo = async (session) =>
    (await fetch(`${origin}/api/files`, { headers: { authorization: `Bearer ${session}` } })).status
  const eventually = async (check, what) => {
    const deadline = Date.now() + 15_000
    while (!(await check())) {
      must(Date.now() < deadline, what)
      await page.waitForTimeout(100)
    }
  }
  const signOut = async (who) => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
    await page.locator('.vault-picker-option[data-choice="remote"]').click()
    await page.getByRole('button', { name: `Sign out of ${who}@example.com` }).click()
    const toast = page.locator('.toast', { hasText: `Signed out of ${who}@example.com.` })
    await toast.waitFor({ timeout: 15_000 })
    return toast
  }

  await step('a picture still on its way when somebody else signs in arrives where it was pasted', async () => {
    const annas = await token()
    await page.locator('[aria-label="Edit view"]').first().click()
    await pasteSlowly('annas.png')
    await signIn('ben', 'Home of Ben')
    must(!(await has('anna', 'annas.png')), 'the picture was there already, so this shows nothing')
    await eventually(() => has('anna', 'annas.png'), 'the picture never arrived')
    must(!(await has('ben', 'annas.png')), 'the picture is in the folder of the second person')
    // And only then is the session that carried it over.
    await eventually(async () => (await answerTo(annas)) === 401, 'the replaced session is still good')
    await page.unroute('**/api/file?*')
  })

  await step('signing out waits for a picture on its way, and for the link to it', async () => {
    const bens = await token()
    await pasteSlowly('bens.png')
    await signOut('ben')
    must(await has('ben', 'bens.png'), 'the picture did not arrive')
    const stored = await readFile(join(folder('ben'), 'Home.md'), 'utf8')
    must(stored.includes('bens.png'), 'the note on disk does not show it: ' + JSON.stringify(stored))
    await eventually(async () => (await answerTo(bens)) === 401, 'the session is still good')
    const said = await page.locator('.toast').allInnerTexts()
    must(!said.some((text) => /could not|no longer valid/i.test(text)), 'the app says ' + JSON.stringify(said))
    await page.unroute('**/api/file?*')
  })

  await step('a long address stays inside the toast that names it', async () => {
    await signIn(LONG, 'Home of Somebody')
    const toast = await signOut(LONG)
    const [needs, has] = await toast.evaluate((box) => [box.scrollWidth, box.clientWidth])
    must(needs <= has, `the text needs ${needs} px and the toast has ${has}`)
  })

  /** Two tabs of one browser, and one of them is signed out by `gesture`, given the button for it. */
  const signsOutOnlyAnna = async (gesture) => {
    const { context, page: annas, problems: said } = await openDevice(browser, origin)
    const bens = await context.newPage()
    await bens.goto(origin, { waitUntil: 'networkidle' })
    const tokenIn = (tab) => tab.evaluate(() => JSON.parse(localStorage.getItem('spacelink.remote')).token)
    await signIn('anna', 'Home of Anna', annas)
    const hers = await tokenIn(annas)
    await signIn('ben', 'Home of Ben', bens)
    const his = await tokenIn(bens)
    await annas.bringToFront()
    await annas.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
    await annas.locator('.vault-picker-option[data-choice="remote"]').click()
    await gesture(annas, annas.getByRole('button', { name: 'Sign out of anna@example.com' }))
    await eventually(async () => (await answerTo(hers)) === 401, 'the first session is still good')
    // A second sign-out would have been sent by now.
    await annas.waitForTimeout(500)
    must((await answerTo(his)) === 200, 'the person in the other tab was signed out as well')
    const inside = await annas.evaluate(() => document.querySelector('.vault-picker').contains(document.activeElement))
    must(inside, 'the focus is not in the picker any more')
    const next = annas.getByRole('button', { name: 'Sign out of ben@example.com' })
    must(await next.isEnabled(), 'the other person cannot be signed out here')
    problems.push(...said)
    await context.close()
  }

  await step('a double click on "Sign out" signs out one person', () =>
    signsOutOnlyAnna(async (tab, button) => {
      await button.scrollIntoViewIfNeeded()
      const { x, y, width, height } = await button.boundingBox()
      const at = [x + width / 2, y + height / 2]
      await tab.mouse.click(...at)
      await tab.waitForTimeout(250)
      const under = await tab.evaluate(([left, top]) => document.elementFromPoint(left, top).textContent, at)
      must(under === 'Sign out of ben@example.com', 'the second click goes to ' + JSON.stringify(under))
      await tab.mouse.down({ clickCount: 2 })
      await tab.mouse.up({ clickCount: 2 })
      await tab.waitForTimeout(1000)
    }),
  )

  await step('Enter held down on "Sign out" signs out one person', () =>
    signsOutOnlyAnna(async (tab, button) => {
      await button.focus()
      for (let i = 0; i < 20; i++) {
        await tab.keyboard.down('Enter')
        await tab.waitForTimeout(100)
      }
      await tab.keyboard.up('Enter')
    }),
  )

  await step('changes that follow one another all arrive before the sign-out', async () => {
    await writeFile(join(folder('anna'), 'Rho.md'), '# Rho\n')
    await writeFile(join(folder('anna'), 'Link.md'), 'see [[Rho]]\n')
    await signIn('anna', 'Home of Anna')
    const annas = await token()
    let unanswered = 0
    await page.route('**/api/**', async (route) => {
      const request = route.request()
      if (request.method() === 'GET' || request.url().includes('/auth/')) return route.continue()
      unanswered += 1
      await new Promise((resolve) => setTimeout(resolve, 4000))
      // The page may be closed by then, when the sign-out did not wait.
      const answer = await route.fetch().catch(() => null)
      unanswered -= 1
      if (answer) await route.fulfill({ response: answer }).catch(() => {})
    })
    // The rename is answered after four seconds, and the note that links to it is saved after that.
    await page.locator('.ribbon').getByRole('button', { name: 'Files', exact: true }).click()
    await page.getByRole('treeitem', { name: 'Rho' }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: /rename/i }).click()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('Sigma')
    await page.keyboard.press('Enter')
    await signOut('anna')
    // Not looked for among the requests above: a browser may send one that is
    // to outlive its page (`keepalive`) past them. The app says it as it sends it.
    must(unanswered === 0, `the session was ended with ${unanswered} changes on their way`)
    await eventually(async () => (await answerTo(annas)) === 401, 'the session is still good')
    const link = await readFile(join(folder('anna'), 'Link.md'), 'utf8')
    must(link === 'see [[Sigma]]\n', 'the note on disk still has ' + JSON.stringify(link))
    const said = await page.locator('.toast').allInnerTexts()
    must(!said.some((text) => /could not/i.test(text)), 'the app says ' + JSON.stringify(said))
    await page.unroute('**/api/**')
  })
} finally {
  await browser?.close()
  if (server && server.exitCode === null && server.signalCode === null) {
    // It writes the history down on its way out, into the folder that goes next.
    const gone = new Promise((done) => server.once('exit', done))
    server.kill('SIGTERM')
    await gone
  }
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

process.exitCode = report(problems, 'switch account') > 0 ? 1 : 0
