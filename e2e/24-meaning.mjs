/**
 * Search by meaning, from a server that has never heard of a language model to
 * one that finds a note in another language, and back.
 *
 * What must hold beside the finding is what the settings promise: nothing is
 * fetched before the owner says so, nothing but the model is ever asked of
 * anybody, and somebody from whom a folder is kept learns nothing of it, not
 * even that there is one. So every request to whoever has the model is kept, and
 * so is every answer that reaches the person with a key.
 *
 * The model is a tiny one made for the tests, and it is fetched from this
 * process (`server/testing/meaningUnderTest.mjs`): `SPACELINK_MEANING_MANIFEST`
 * names it. The AI is a program of its own, as an AI app starts it (`aiApp.mjs`
 * says which one); without a built one its step is played by plain requests, and
 * the suite says so.
 *
 * The whole of it runs twice, on a desktop, where the settings and the search
 * are worked by keyboard, and on a screen as wide as a phone.
 * `08-sync-server.mjs` says why the server picks its own port.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { MODEL, MODEL_ID, NAMES, hashOf, modelServer } from '../server/testing/meaningUnderTest.mjs'
import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { App, memoryProgram } from './aiApp.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

/** What the questions below find in these was measured with the tiny model. */
const NOTES = {
  'Home.md': '# Start\n\nThe tap in the kitchen drips.\n',
  'Workshop.md': '# Bengkel\n\nTutup hari Minggu.\n\n## Mobil\n\nmobil rusak\n',
  'Kontak/Gigi.md': '# Dokter gigi\n\nObat sakit gigi\n',
  'Food/Rice.md': '# Nasi goreng\n\nResep nasi goreng\n',
  'Trips/Coast.md': '# Pantai\n\nliburan di pantai\n',
  'Garden.md': '# Kebun\n\ntanam kebun\n',
  'Private/Garage bill.md': '# Garage\n\nThe car is broken, the workshop wants money.\n',
}
/** Words that are nowhere but in the hidden folder and its note. */
const HIDDEN = /private|garage bill|wants money/i

const problems = []

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 24. meaning — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-meaning-e2e-'))
  const folder = join(scratch, 'Notes')
  const model = join(scratch, '.spacelink', 'meaning', MODEL_ID)
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const isThere = (path) => stat(path).then(() => true, () => false)
  const web = await modelServer()
  let server
  let context
  let app

  try {
    for (const [path, text] of Object.entries(NOTES)) {
      await mkdir(dirname(join(folder, path)), { recursive: true })
      await writeFile(join(folder, path), text)
    }
    const manifest = join(scratch, 'manifest.json')
    const files = NAMES.map((file) => ({ name: file, bytes: MODEL[file].length, sha256: hashOf(MODEL[file]), url: `${web.base}/files/${file}` }))
    await writeFile(manifest, JSON.stringify({ id: MODEL_ID, licence: 'MIT', from: 'huggingface.co', files }))
    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'],
      {
        stdio: ['pipe', 'pipe', 'inherit'],
        env: { ...process.env, HOME: scratch, USERPROFILE: scratch, SPACELINK_MEANING_MANIFEST: manifest },
      },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    const ask = (token, method, path, body) =>
      fetch(origin + path, { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) })

    /** Somebody at a screen of their own. `asked` is what their page asked the server about meaning. */
    const device = async () => {
      context = await browser.newContext({
        viewport: { width, height },
        colorScheme: 'dark',
        hasTouch: touch,
        isMobile: touch,
        permissions: ['clipboard-read', 'clipboard-write'],
      })
      const page = await context.newPage()
      const asked = []
      const answers = []
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
      })
      page.on('request', (request) => {
        const url = request.url()
        if (url.startsWith(`${origin}/api/meaning`)) asked.push(`${request.method()} ${decodeURIComponent(url.slice(origin.length)).replaceAll('+', ' ')}`)
        else if (!url.startsWith(origin) && /^https?:/.test(url)) problems.push(`[${name}] the page asked ${url}`)
      })
      page.on('response', (response) => {
        const url = response.url()
        if (response.status() >= 400) problems.push(`[${name}] HTTP ${response.status()} ${url}`)
        // The stream of changes has no end to wait for, and the body of a question given up on never comes.
        if (!url.startsWith(`${origin}/api/`) || url.includes('/api/events')) return
        const givenUp = new Promise((done) => setTimeout(done, 10_000, ''))
        answers.push(Promise.race([response.text().catch(() => ''), givenUp]).then((text) => `${url}\n${text}`))
      })
      await page.goto(origin, { waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      return { page, asked, answers }
    }
    const connect = async (page, token) => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(token)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
    }
    /** What a screen is asked for and shows, whoever sits at it. */
    const handsOn = (page) => {
      const press = (button) => (touch ? button.tap() : button.click())
      const eventually = async (check, what) => {
        const deadline = Date.now() + 15_000
        while (!(await check())) {
          must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
          await page.waitForTimeout(100)
        }
      }
      const words = page.locator('.search-result')
      const close = page.locator('.meaning-hit')
      const summary = page.locator('.search-summary')
      const run = async (label) => {
        await page.keyboard.press('Control+Shift+P')
        const field = page.locator('.palette-input, .command-palette input').first()
        await field.waitFor()
        await field.fill(label)
        await press(page.getByRole('option', { name: label }).first())
      }
      const search = async (query) => {
        // It is put away on a phone once a note was chosen in it.
        if (!(await page.getByLabel('Search notes').isVisible().catch(() => false))) await press(page.locator('.ribbon').getByRole('button', { name: 'Search', exact: true }))
        await page.getByLabel('Search notes').fill(query)
      }
      return {
        press,
        eventually,
        words,
        close,
        summary,
        run,
        search,
        /** Until the notes close in meaning are these, by their paths and in this order. */
        finds: (paths) =>
          eventually(
            async () => JSON.stringify(await close.locator('.search-result-path').allInnerTexts()) === JSON.stringify(paths),
            async () => `close in meaning are ${JSON.stringify(await close.locator('.search-result-path').allInnerTexts())}, not ${JSON.stringify(paths)}`,
          ),
        settings: async () => {
          await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-settings')))
          const section = page.getByRole('region', { name: 'Search by meaning' })
          await section.waitFor()
          return section
        },
        /** `title` is what the note calls itself, and so what its tab says. */
        related: async (note, title) => {
          await page.keyboard.press('Control+p')
          await page.waitForTimeout(300)
          await page.keyboard.type(note)
          await page.waitForTimeout(450)
          await page.keyboard.press('Enter')
          await page.locator('.tab.is-active .tab-title', { hasText: title }).first().waitFor()
          if ((await page.locator('.right-sidebar').count()) === 0) await run('Toggle right sidebar')
          await press(page.locator('.right-sidebar').getByRole('tab', { name: 'Backlinks' }))
          await page.getByRole('button', { name: /^Related notes/ }).waitFor()
          return page.locator('.meaning-related')
        },
        /** Off the note again, where the panel lies over it. */
        closeRelated: async () => {
          if (touch && (await page.locator('.right-sidebar').count()) > 0) await run('Toggle right sidebar')
        },
        fits: async (what) => {
          const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
          must(wide <= 0, `the page is ${wide}px wider than the screen, with ${what}`)
        },
      }
    }

    const owner = await device()
    const { page } = owner
    const hands = handsOn(page)
    const { press, eventually, words, close, summary, search, finds, settings } = hands
    const searches = () => owner.asked.filter((one) => one.includes('/search'))

    await step(at('off, a search says that there is more to have, and asks nobody'), async () => {
      await connect(page, TOKEN)
      await search('tooth medicine')
      await page.getByText('Search by meaning can find notes that use other words.').waitFor()
      await page.getByText('No notes match that query.').waitFor()
      must((await close.count()) === 0, 'something was found by meaning')
      must(web.requests.length === 0, `somebody was asked for the model: ${web.requests[0]?.url}`)
      const others = owner.asked.filter((one) => one !== 'GET /api/meaning')
      must(others.length === 0, `the server was asked ${others[0]}`)
      must(!(await isThere(join(scratch, '.spacelink', 'meaning'))), 'there is a folder for the model')
    })

    let section
    const button = () => section.getByRole('button')
    await step(at('the settings say what turning it on does, before it is done'), async () => {
      await press(page.getByRole('button', { name: 'Turn on in Settings' }))
      section = page.getByRole('region', { name: 'Search by meaning' })
      await section.getByText(/Your server fetches a language model once: \d+ MB from huggingface\.co\./).waitFor()
      await section.getByText('Your notes and searches never leave your server.').waitFor()
      await eventually(() => button().evaluate((one) => one === document.activeElement), 'the button does not have the focus')
      must(web.requests.length === 0, 'the model was asked for already')
      await hands.fits('the settings')
    })

    await step(at('a model that cannot be fetched says so, and it can be tried again'), async () => {
      web.instead = ({ response }) => response.writeHead(503).end('Not now')
      if (touch) await button().tap()
      else await page.keyboard.press('Enter')
      await section.getByRole('button', { name: 'Try again' }).waitFor()
      const said = await section.locator('.settings-row-description').innerText()
      must(said === 'huggingface.co answered 503 instead of the model.', `it says ${said}`)
    })

    let half
    await step(at('it is fetched, stopped in the middle, and fetched to the end'), async () => {
      /** The first file up to its middle, and no further until it is let go. */
      web.instead = ({ name: file, from, response, serve }) => {
        if (file !== NAMES[0] || from > 0) return serve()
        response.writeHead(200, { 'content-length': MODEL[file].length })
        response.write(MODEL[file].subarray(0, MODEL[file].length >> 1))
        half = true
      }
      await press(button())
      await section.getByText(/^Fetching the language model: \d+ of \d+ MB\.$/).waitFor()
      await section.getByRole('progressbar').waitFor()
      await eventually(() => half, 'nobody asked for the model')
      await press(section.getByRole('button', { name: 'Stop' }))
      await section.getByRole('button', { name: 'Turn on' }).waitFor()
      must(searches().length === 0, 'the server was asked before there was a model')
      web.instead = null
      await press(button())
      await section.getByText('On. 7 notes can be found by meaning.').waitFor({ timeout: 30_000 })
      for (const file of NAMES) must((await readFile(join(model, file))).equals(MODEL[file]), `${file} is not what was fetched`)
      if (!touch) must(await button().evaluate((one) => one === document.activeElement), 'the button lost the focus')
      await page.keyboard.press('Escape')
      await section.waitFor({ state: 'detached' })
    })

    await step(at('a note in another language is found, and opens at its line'), async () => {
      await search('tooth medicine')
      await finds(['Kontak/Gigi.md'])
      must((await summary.innerText()) === 'No notes with these words, 1 close in meaning', `it says ${await summary.innerText()}`)
      must((await page.getByText('Search by meaning can find notes').count()) === 0, 'it still says that it could be turned on')
      await close.first().getByText('Obat sakit gigi').waitFor()
      await hands.fits('what was found')
      if (touch) {
        const { height: tall } = await close.first().boundingBox()
        must(tall >= 43.5, `a line is ${tall}px high`)
        await close.first().tap()
      } else {
        await page.getByLabel('Search notes').focus()
        await page.keyboard.press('Enter')
      }
      await page.locator('.tab.is-active .tab-title', { hasText: 'Gigi' }).first().waitFor()
      if (touch) must((await page.locator('.sidebar').count()) === 0, 'the search stayed over the note')
    })

    await step(at('beside the notes with the words, and none of them twice'), async () => {
      await search('broken car')
      await finds(['Workshop.md', 'Trips/Coast.md'])
      must((await words.count()) === 1, `${await words.count()} notes have the words`)
      await words.first().getByText('Private/Garage bill.md').waitFor()
      must((await summary.innerText()).endsWith(', 2 close in meaning'), `it says ${await summary.innerText()}`)
      if (touch) return
      // The arrows go through both, as if they were one list.
      await page.getByLabel('Search notes').focus()
      for (let nth = 0; nth < 12 && (await page.locator('.meaning-hit.is-selected').count()) === 0; nth += 1) await page.keyboard.press('ArrowDown')
      must((await page.locator('[aria-current="true"]:visible').filter({ has: page.locator('.search-result-path') }).count()) === 1, 'not one line is chosen')
      await page.keyboard.press('Enter')
      await page.locator('.tab.is-active .tab-title', { hasText: 'Bengkel' }).first().waitFor()
      // The line that says it, which is not the first.
      const line = page.locator('.cm-activeLine').first()
      await eventually(async () => (await line.innerText()) === 'mobil rusak', async () => `the cursor is in ${JSON.stringify(await line.innerText())}`)
    })

    await step(at('a search with operators or quotes is left to the words'), async () => {
      const before = searches().length
      for (const query of ['tag:#car broken', '"broken car"', 'broken -car']) {
        await search(query)
        await page.waitForTimeout(900)
        must((await close.count()) === 0, `${query} was looked for by meaning`)
      }
      must(searches().length === before, `the server was asked ${searches().at(-1)}`)
      // Not a question for each letter either.
      await search('')
      await page.getByLabel('Search notes').focus()
      await page.keyboard.type('tooth medicine', { delay: 40 })
      await finds(['Kontak/Gigi.md'])
      const typed = searches().length - before
      must(typed <= 2, `${typed} questions for one search`)
      return `${typed} asked while typing`
    })

    await step(at('what changes on the disk is found without asking for it'), async () => {
      await writeFile(join(folder, 'Trips', 'Hills.md'), '# Hills\n\nsakit gigi\n')
      // Read again a moment after the change; the same search then has another answer.
      await eventually(async () => {
        const { hits } = await (await ask(TOKEN, 'GET', '/api/meaning/search?q=tooth%20medicine')).json()
        return hits.some((hit) => hit.path === 'Trips/Hills.md')
      }, 'the new note is not found')
      await search('medicine tooth')
      await eventually(async () => (await close.locator('.search-result-path').allInnerTexts()).includes('Trips/Hills.md'), 'the new note is not on the page')
      await rm(join(folder, 'Trips', 'Hills.md'))
      await eventually(async () => {
        const { hits, complete } = await (await ask(TOKEN, 'GET', '/api/meaning/search?q=tooth%20medicine')).json()
        return complete && !hits.some((hit) => hit.path === 'Trips/Hills.md')
      }, 'a note that is gone is still found')
    })

    await step(at('related notes stand beside a note, with a link to take along'), async () => {
      const related = await hands.related('Workshop', 'Bengkel')
      await related.first().waitFor()
      const titles = await related.locator('.nav-item-title').allInnerTexts()
      must(/^Kebun/.test(titles[0]), `the closest is ${JSON.stringify(titles)}`)
      const link = page.getByRole('button', { name: 'Copy a link to Kebun' })
      await link.scrollIntoViewIfNeeded()
      if (touch) {
        const { height: tall } = await link.boundingBox()
        // As high as the other buttons in this panel.
        must(tall >= 39.5, `the button is ${tall}px high`)
      }
      await press(link)
      await page.getByText('Link copied.').waitFor()
      const copied = await page.evaluate(() => navigator.clipboard.readText())
      must(copied === '[[Garden]]', `it copied ${copied}`)
      must((await readFile(join(folder, 'Workshop.md'), 'utf8')) === NOTES['Workshop.md'], 'the note was written in')
      await hands.fits('the related notes')
      await hands.closeRelated()
    })

    /* ---- somebody from whom a folder is kept --------------------------------- */

    const keyFor = async (...args) => {
      const { code, out, err } = await runCli([...where, '--vault', folder, ...args, '--access', 'write', '--access', 'Private=none'])
      must(code === 0, `${args.join(' ')} exited with ${code}: ${err}`)
      return /\bslk_[\w-]{43}(?![\w-])/.exec(out)?.[0] ?? must(false, `no key in ${JSON.stringify(out)}`)
    }

    await step(at('a person with a key finds by meaning, and never the folder kept from them'), async () => {
      const key = await keyFor('--add-person', 'Rina')
      const ownContext = context
      const rina = await device()
      const theirs = context
      context = ownContext
      try {
        const herHands = handsOn(rina.page)
        await connect(rina.page, key)
        await herHands.search('garage')
        await herHands.finds(['Workshop.md', 'Garden.md'])
        await rina.page.getByText('No notes with these words, 2 close in meaning').waitFor()
        const settingsOfHers = await herHands.settings()
        // Not how many notes there are, and nothing to turn.
        await settingsOfHers.getByText('On. Your notes can be found by meaning.').waitFor()
        must((await settingsOfHers.getByRole('button').count()) === 0, 'she has a button for it')
        await rina.page.keyboard.press('Escape')
        const related = await herHands.related('Home', 'Start')
        await related.first().waitFor()
        must(!HIDDEN.test(await rina.page.locator('body').innerText()), 'her page shows a word of the hidden note')
        for (const answer of await Promise.all(rina.answers)) {
          const found = HIDDEN.exec(answer)
          must(!found, `an answer says ${found?.[0]}: ${answer.slice(0, 160)}`)
        }
        must(rina.asked.some((one) => one.includes('/search')) && rina.asked.some((one) => one.includes('/related')), 'her page asked nothing')
      } finally {
        await theirs.close()
      }
      const said = async (path) => {
        const answer = await ask(key, 'GET', path)
        return `${answer.status} ${await answer.text()}`
      }
      const state = JSON.parse((await said('/api/meaning')).slice(4))
      must(state.mayChange === false && !('total' in state) && !('indexed' in state), `she is told ${JSON.stringify(state)}`)
      // Asked for by name, it is a note that never was.
      const hidden = await said('/api/meaning/related?path=Private/Garage%20bill.md')
      const missing = await said('/api/meaning/related?path=Nowhere/Garage%20bill.md')
      must(hidden.startsWith('404') && hidden.replace('Private', '…') === missing.replace('Nowhere', '…'), `hidden: ${hidden}, missing: ${missing}`)
      const refused = await ask(key, 'POST', '/api/meaning', { on: false })
      must(refused.status === 403, `turning it off answered ${refused.status}`)
      must((await refused.json()).error === 'Only the owner of this server can turn search by meaning on or off.', 'not in these words')
    })

    await step(at('an AI remembers a note by what it means, and not one it may not see'), async () => {
      const key = await keyFor('--add-ai', 'Robot')
      const command = memoryProgram()
      let said
      if (command) {
        app = await App.start(command, 'claude-code', { address: origin, token: key })
        const answer = await app.does('recall', { query: 'garage' })
        must(answer.ok, `it was told ${answer.said}`)
        // One built before search by meaning looks for the words alone, and there are none.
        must(answer.said.includes('Workshop') || !process.env.SPACELINK_MCP_CMD, `it was told ${answer.said}`)
        if (answer.said.includes('Workshop')) said = answer.said
      }
      if (!said) {
        console.log('  (no built program that knows search by meaning: the AI is played by plain requests)')
        said = await (await ask(key, 'GET', '/api/meaning/search?q=garage&limit=200')).text()
        must(said.includes('Workshop.md'), `it was told ${said}`)
      }
      must(!HIDDEN.test(said), `it was told ${said}`)
      const refused = await ask(key, 'POST', '/api/meaning', { on: false })
      must(refused.status === 403, `an AI could turn it off: ${refused.status}`)
    })

    await step(at('nobody was sent more than a question for the model'), async () => {
      const wanted = NAMES.map((file) => `/files/${file}`)
      for (const { method, url, headers, body } of web.requests) {
        must(method === 'GET' && wanted.includes(url) && body === '', `it was asked ${method} ${url} ${body}`)
        must(!('authorization' in headers) && !('cookie' in headers), 'it was sent a secret')
        must(!JSON.stringify(headers).includes(TOKEN) && !JSON.stringify(headers).includes(scratch), 'it was sent something of the server')
      }
      return `${web.requests.length} requests`
    })

    await step(at('a search by meaning is bookmarked, and finds the same when it is opened later'), async () => {
      // The list of the search before is not the one to bookmark.
      await search('')
      await eventually(async () => (await close.count()) === 0, 'the last list stayed')
      await search('tooth medicine')
      await finds(['Kontak/Gigi.md'])
      await press(page.getByRole('button', { name: 'Bookmark this search by meaning' }))
      await eventually(() => isThere(join(folder, 'Bookmarks.md')), 'there is no bookmark')
      await search('')
      await press(page.locator('.ribbon').getByRole('button', { name: 'Starred and bookmarks', exact: true }))
      await press(page.locator('.sidebar').getByText('meaning:"tooth medicine"').first())
      await page.getByLabel('Search notes').waitFor()
      must((await page.getByLabel('Search notes').inputValue()) === 'meaning:"tooth medicine"', `it searches for ${await page.getByLabel('Search notes').inputValue()}`)
      // The note with the bookmarks may be close to it as well by now.
      await close.first().getByText('Kontak/Gigi.md').waitFor()
      // The other parts of such a query are gone by as well.
      await search('path:Kontak meaning:"tooth medicine"')
      await finds(['Kontak/Gigi.md'])
      must((await words.count()) === 0, 'there is a second list')
      must((await summary.innerText()) === '1 close in meaning', `it says ${await summary.innerText()}`)
      await hands.fits('the list')
      await rm(join(folder, 'Bookmarks.md'))
    })

    await step(at('turned off, the model is deleted and the words are searched as before'), async () => {
      const again = await settings()
      await press(again.getByRole('button', { name: 'Turn off' }))
      const question = page.getByRole('dialog').filter({ hasText: 'Turn off search by meaning?' }).last()
      await question.getByText(/is deleted from the server\. Your notes are not touched\./).waitFor()
      await press(question.getByRole('button', { name: 'Turn off' }))
      await again.getByRole('button', { name: 'Turn on' }).waitFor()
      must(!(await isThere(model)), 'the model is still there')
      await page.keyboard.press('Escape')
      await again.waitFor({ state: 'detached' })
      await search('broken car')
      await words.first().getByText('Private/Garage bill.md').waitFor()
      await page.waitForTimeout(700)
      must((await close.count()) === 0, 'something was found by meaning')
      // The bookmark is still there for the words, and says why it finds nothing.
      await search('meaning:"broken car"')
      await page.getByText('This search goes by meaning, which is off. Turn it on in Settings, or search for the words.').waitFor()
      await hands.fits('why nothing is found')
      await press(page.getByRole('button', { name: 'Search for the words' }))
      await words.first().getByText('Private/Garage bill.md').waitFor()
      for (const [path, text] of Object.entries(NOTES)) must((await readFile(join(folder, path), 'utf8')) === text, `${path} was changed`)
      const copies = (await readdir(folder, { recursive: true })).filter((file) => file.includes('(conflict '))
      must(copies.length === 0, `there are conflict copies: ${copies.join(', ')}`)
    })

    await step(at('an older server has none of it, and the app says nothing of it'), async () => {
      await page.route(`${origin}/api/vault*`, async (route) => {
        const answer = await route.fetch()
        const about = await answer.json()
        await route.fulfill({ response: answer, json: { ...about, features: about.features.filter((feature) => feature !== 'meaning') } })
      })
      const before = owner.asked.length
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      await search('tooth medicine')
      await page.getByText('No notes match that query.').waitFor()
      await page.waitForTimeout(700)
      must((await page.getByText('Search by meaning').count()) === 0, 'it is offered')
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-settings')))
      await page.getByRole('dialog').first().waitFor()
      must((await page.getByRole('region', { name: 'Search by meaning' }).count()) === 0, 'the settings have it')
      must(owner.asked.length === before, `the server was asked ${owner.asked.at(-1)}`)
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
    await web.close()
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

process.exitCode = report(problems, 'meaning') > 0 ? 1 : 0
