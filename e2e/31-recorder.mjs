/**
 * Recording sound, with the microphone Chromium makes up: a beep every second.
 *
 * What must hold is that no recording is lost. So the page is reloaded and
 * closed in the middle of one, the server is out of reach when it is stopped,
 * the device is full, another person signs in, and each time the file has to be
 * in the folder of the one who recorded it in the end: once, looked at on the
 * disk with `fs`, and playable to its end. The other half is who does not get
 * to know of it.
 *
 * The whole of it runs twice, on a desktop and on a screen as wide as a phone.
 * `08-sync-server.mjs` says why the server picks its own port.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
/** A folder to leave pictures of the pages in, to be looked at. */
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const PASSWORD = 'a long enough password'
/** Given to 127.0.0.1 by the browser alone: an address without https that is not this machine to it. */
const PLAIN = 'notes.test'
const MICROPHONE = ['--use-fake-device-for-media-stream', `--host-resolver-rules=MAP ${PLAIN} 127.0.0.1`]
const NAME = /^Recording \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d(?: \d+)?\.webm$/

const problems = []

async function walk({ listening, deaf }, { name, width, height, touch }) {
  console.log(`== 31. recorder — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-recorder-e2e-'))
  const folder = (who) => join(scratch, who)
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const onDisk = (who, note) => readFile(join(folder(who), note), 'utf8')
  /** The recordings in the folder of `who`. */
  const recordings = async (who) => {
    const files = await readdir(join(folder(who), 'attachments')).catch(() => [])
    return files.filter((file) => NAME.test(file)).sort()
  }
  const command = async (...args) => {
    const { code, out, err } = await runCli([...where, ...args])
    must(code === 0, `${args.join(' ')} exited with ${code}: ${err}`)
    return out
  }
  let server
  const contexts = []

  try {
    for (const who of ['anna', 'ben']) {
      await mkdir(folder(who))
      await writeFile(join(folder(who), 'Home.md'), `# Home of ${who}\n`)
      await writeFile(join(folder(who), 'Plan.md'), '# Plan\n\nThe shop opens in May.\n\nWho pays?\n')
      await command('--vault', folder(who), '--add-account', `${who}@example.com`, '--password', PASSWORD)
    }
    const key = /\bslk_[\w-]{43}(?![\w-])/.exec(
      await command('--vault', folder('anna'), '--add-person', 'Rina', '--access', 'write', '--access', 'attachments=read'),
    )?.[0]
    must(key, 'no key was made')

    server = spawnServer(
      ['--vault', folder('anna'), ...where, '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`

    /* ---- a page, and what is done on it ------------------------------------ */

    /** The next questions of the browser about leaving are answered yes, and counted. */
    let leavingAsked = 0
    /** From here on a refusal, or a server that is not there, is what the step is about. */
    let refusing = false

    const newContext = async (browser, theme = 'dark') => {
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: theme,
        hasTouch: touch,
        isMobile: touch,
        acceptDownloads: true,
      })
      contexts.push(context)
      return context
    }
    const newPage = async (context, url = origin) => {
      const page = await context.newPage()
      page.asked = []
      page.on('request', (request) => {
        const address = request.url()
        page.asked.push(address)
        if (/^https?:/.test(address) && !address.startsWith(url)) problems.push(`[${name}] a request to another host: ${address}`)
      })
      page.on('dialog', (dialog) => {
        if (dialog.type() === 'beforeunload') leavingAsked += 1
        void dialog.accept()
      })
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() !== 'error' || (refusing && /^Failed to load/.test(message.text()))) return
        // The server sends it to everybody, and at an address without https the browser says that it holds only with https.
        if (url !== origin && /^The Cross-Origin-Opener-Policy header has been ignored/.test(message.text())) return
        problems.push(`[${name}] CONSOLE: ${message.text()}`)
      })
      await page.goto(url, { waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      return page
    }

    const eventually = async (check, what, patience = 15_000) => {
      const deadline = Date.now() + patience
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await new Promise((done) => setTimeout(done, 100))
      }
    }
    const signIn = async (page, who) => {
      if ((await page.locator('.vault-picker').count()) === 0) {
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      }
      if ((await page.locator('.vault-connect').count()) === 0) await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByRole('radio', { name: 'Sign in' }).click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByLabel('Email').fill(`${who}@example.com`)
      await page.getByLabel('Password').fill(PASSWORD)
      await page.locator('.vault-connect button[type="submit"]').click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
    }
    const run = async (page, label) => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette-input, .command-palette input').first()
      await field.waitFor()
      await field.fill(label)
      await page.getByRole('option', { name: label }).first().click()
    }
    /** A browser that was never here is asked first whose notes these are. */
    const demo = async (page) => {
      await page.getByRole('button', { name: 'Look at the demo' }).click()
      // Its notes are fetched now, and until they are there the question stays open and keeps the keys.
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
    }
    const openNote = async (page, note) => {
      await page.keyboard.press('Control+p')
      const field = page.locator('.palette-input, .command-palette input').first()
      await field.waitFor()
      await field.fill(note)
      await page.waitForTimeout(300)
      await page.keyboard.press('Enter')
      await page.locator('.tab.is-active .tab-title', { hasText: note }).first().waitFor()
    }
    const bar = (page) => page.locator('.recorder')
    const press = (page, label) => bar(page).getByRole('button', { name: label }).click()
    /** Begins, and waits until the clock says `seconds`. */
    const recordFor = async (page, seconds) => {
      await run(page, 'Record sound')
      await bar(page).getByText('Recording', { exact: true }).waitFor()
      await until(page, seconds)
    }
    const until = (page, seconds) =>
      eventually(async () => {
        const [minutes, rest] = (await page.locator('.recorder-clock').innerText()).split(':').map(Number)
        return minutes * 60 + rest >= seconds
      }, `the clock never said ${seconds} seconds`, (seconds + 20) * 1000)
    /** How long the file is to a browser, played from its start to its end. */
    const lengthOf = async (page, who, file) => {
      const data = (await readFile(join(folder(who), 'attachments', file))).toString('base64')
      return page.evaluate(async (bytes) => {
        const sound = new Audio()
        const blob = new Blob([Uint8Array.from(atob(bytes), (one) => one.charCodeAt(0))], { type: 'audio/webm' })
        sound.src = URL.createObjectURL(blob)
        await new Promise((done, failed) => {
          sound.onloadedmetadata = done
          sound.onerror = () => failed(new Error('it does not play'))
        })
        sound.currentTime = 1e9
        await new Promise((done) => {
          sound.ondurationchange = () => sound.duration !== Infinity && done()
          if (sound.duration !== Infinity) done()
        })
        return sound.duration
      }, data)
    }
    /** How many recordings Anna has at the start of each step. */
    let had = 0
    /** Waits until she has one more, and answers with that. */
    const oneMore = async () => {
      await eventually(
        async () => (await recordings('anna')).length === had + 1,
        async () => `there are ${JSON.stringify(await recordings('anna'))}, and not ${had + 1}`,
      )
      had += 1
      return (await recordings('anna')).at(-1)
    }
    const mustHaveNoMore = async (why) => must((await recordings('anna')).length === had, why)
    /** The recording stands once in `note`, on a line of its own. */
    const mustBeIn = (who, note, file) =>
      eventually(
        async () => (await onDisk(who, note)).split('\n').filter((line) => line === `![[${file}]]`).length === 1,
        async () => `${note} of ${who} holds ${JSON.stringify(await onDisk(who, note))}`,
      )
    const toast = (page, text, timeout = 15_000) => page.locator('.toast', { hasText: text }).first().waitFor({ timeout })
    const shot = async (page, what) => {
      if (!SHOTS) return
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(SHOTS, `${name}-${what}.png`) })
    }
    const mustFit = async (page) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      if (!touch) return
      for (const button of await bar(page).getByRole('button').all()) {
        const { width: across, height: tall } = await button.boundingBox()
        must(tall >= 40 && across >= 40, `"${await button.innerText()}" is ${across} by ${tall} px`)
      }
    }
    /** What this device still has. */
    const kept = (page) =>
      page.evaluate(async () => {
        const db = await new Promise((done) => (indexedDB.open('spacelink-recording', 1).onsuccess = (event) => done(event.target.result)))
        const count = (store) =>
          new Promise((done) => (db.transaction(store).objectStore(store).count().onsuccess = (event) => done(event.target.result)))
        const both = [await count('meta'), await count('files')]
        db.close()
        return both.join(' ')
      })

    /* ---- the steps ----------------------------------------------------------- */

    const context = await newContext(listening)
    let page = await newPage(context)
    await signIn(page, 'anna')

    await step(at('nothing of the recorder is fetched until somebody records'), async () => {
      await openNote(page, 'Plan')
      const early = page.asked.filter((address) => /record(?:er)?-|Recorder/i.test(address))
      must(early.length === 0, `fetched: ${early.join(', ')}`)
    })

    await step(at('a recording goes into the note at the cursor, while another note is written'), async () => {
      const editor = page.locator('.cm-content').first()
      await page.locator('[aria-label="Edit view"]').first().click()
      await editor.getByText('The shop opens in May.').click()
      await run(page, 'Record sound')
      await bar(page).getByText('Recording', { exact: true }).waitFor()
      must((await page.locator('.recorder-spoken').innerText()) === 'Recording started', 'a screen reader is not told')
      await mustFit(page)
      await shot(page, 'recording')
      // It is written on while it runs.
      await editor.getByText('Who pays?').click()
      await page.keyboard.press('End')
      await page.keyboard.type(' Nobody.')
      await editor.getByText('The shop opens in May.').click()
      await until(page, 6)
      const stop = page.locator('.recorder-stop')
      await stop.focus()
      must(/^Stop and keep, \d+ seconds$/.test(await stop.getAttribute('aria-label')), 'the button does not say how long it is')
      await stop.click()
      const file = await oneMore()
      await eventually(
        async () => (await onDisk('anna', 'Plan.md')) === `# Plan\n\nThe shop opens in May.\n\n![[${file}]]\n\nWho pays? Nobody.\n`,
        async () => JSON.stringify(await onDisk('anna', 'Plan.md')),
      )
      await bar(page).waitFor({ state: 'detached' })
      must((await kept(page)) === '0 0', `the device still has ${await kept(page)}`)
      const length = await lengthOf(page, 'anna', file)
      must(length > 5 && length < 12, `it is ${length} seconds long`)
      return `${length.toFixed(1)} s`
    })

    await step(at('it is drawn in the note as a sound, and says how long it is'), async () => {
      await page.locator('[aria-label="Reading view"], [aria-label="Preview view"]').first().click()
      const sound = page.locator('.markdown-preview-view audio, .preview-host audio').first()
      await sound.waitFor()
      await eventually(() => sound.evaluate((one) => Number.isFinite(one.duration) && one.currentTime === 0), 'its length is not known')
      const { height: tall } = await sound.boundingBox()
      must(tall < 100, `it is ${tall} px high`)
      must((await page.locator('.preview-host video').count()) === 0, 'there is a film as well')
      await shot(page, 'embedded')
      await page.locator('[aria-label="Edit view"]').first().click()
    })

    await step(at('a pause is not in it, and in another tab it still goes to its own note'), async () => {
      await openNote(page, 'Home')
      await recordFor(page, 3)
      await press(page, 'Pause')
      await bar(page).getByText('Paused').waitFor()
      const clock = await page.locator('.recorder-clock').innerText()
      await page.waitForTimeout(2500)
      must((await page.locator('.recorder-clock').innerText()) === clock, 'the clock goes on')
      await shot(page, 'paused')
      await press(page, 'Continue')
      await openNote(page, 'Plan')
      await until(page, 5)
      await run(page, 'Stop and keep the recording')
      const file = await oneMore()
      await mustBeIn('anna', 'Home.md', file)
      const length = await lengthOf(page, 'anna', file)
      must(length > 3.5 && length < 7.5, `it is ${length} seconds long`)
    })

    await step(at('a reload in the middle asks first, and offers what there is'), async () => {
      await openNote(page, 'Home')
      await recordFor(page, 11)
      leavingAsked = 0
      await page.reload({ waitUntil: 'networkidle' })
      must(leavingAsked === 1, 'the browser did not ask')
      await bar(page).getByText(/A recording of 1\d seconds was not finished\./).waitFor()
      await mustHaveNoMore('it was saved without a question')
      await mustFit(page)
      await shot(page, 'cut')
      await press(page, 'Keep it')
      const file = await oneMore()
      await mustBeIn('anna', 'Home.md', file)
      const length = await lengthOf(page, 'anna', file)
      must(length > 9 && length < 14, `it is ${length} seconds long`)
      await bar(page).waitFor({ state: 'detached' })
      return `${length.toFixed(1)} s`
    })

    await step(at('throwing one away asks, and leaves nothing'), async () => {
      await recordFor(page, 1)
      await press(page, 'Throw away…')
      const dialog = page.getByRole('dialog', { name: 'Throw away the recording?' })
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await bar(page).getByText('Recording', { exact: true }).waitFor()
      await press(page, 'Throw away…')
      await dialog.waitFor()
      await shot(page, 'throw-away')
      await dialog.getByRole('button', { name: 'Throw away' }).click()
      await bar(page).waitFor({ state: 'detached' })
      await eventually(async () => (await kept(page)) === '0 0', async () => `the device still has ${await kept(page)}`)
      await mustHaveNoMore('there is a file')
    })

    await step(at('with the server out of reach it is kept, given as a file, and saved later by itself'), async () => {
      refusing = true
      await recordFor(page, 6)
      await context.setOffline(true)
      await page.locator('.recorder-stop').click()
      await bar(page).getByText('Could not save the recording. It is kept on this device.').waitFor()
      await mustFit(page)
      await shot(page, 'failed')
      const [download] = await Promise.all([page.waitForEvent('download'), press(page, 'Download')])
      must(NAME.test(download.suggestedFilename()), `it is called ${download.suggestedFilename()}`)
      const given = await readFile(await download.path())
      must(given.length > 10_000, `the file has ${given.length} bytes`)
      must((await kept(page)).startsWith('1 '), 'it is not kept any more')

      await context.setOffline(false)
      const file = await oneMore()
      must((await readFile(join(folder('anna'), 'attachments', file))).equals(given), 'it is another sound')
      await mustBeIn('anna', 'Home.md', file)
      await bar(page).waitFor({ state: 'detached' })
      refusing = false
    })

    await step(at('a second window does not offer it, until the first one is gone'), async () => {
      const second = await newPage(context)
      await page.bringToFront()
      await recordFor(page, 6)
      await second.reload({ waitUntil: 'networkidle' })
      await second.waitForTimeout(1500)
      must((await bar(second).count()) === 0, `it says ${JSON.stringify(await bar(second).allInnerTexts())}`)
      // As a crash: nobody is asked.
      await page.close({ runBeforeUnload: false })
      page = second
      // By itself: nobody has to come back to it first.
      await bar(page).getByText(/A recording of \d+ seconds was not finished\./).waitFor()
      await press(page, 'Keep it')
      await oneMore()
    })

    await step(at('another person who signs in meanwhile gets none of it, and does not see it'), async () => {
      await openNote(page, 'Home')
      await recordFor(page, 3)
      await signIn(page, 'ben')
      // Not for a moment either: what is said of a recording is said to Anna.
      const told = new Set()
      for (let look = 0; look < 12; look += 1) {
        for (const words of await page.locator('.toast, [role="status"]').filter({ hasText: /recording/i }).allInnerTexts()) told.add(words)
        await page.waitForTimeout(100)
      }
      must(told.size === 0, `Ben is told ${JSON.stringify([...told])}`)
      await openNote(page, 'Home')
      await page.waitForTimeout(1500)
      // Whoever signs in signs the one before out, and that stops it.
      must((await page.locator('.recorder-clock').count()) === 0, 'it goes on under another account')
      must((await bar(page).count()) === 0, `Ben sees ${JSON.stringify(await bar(page).allInnerTexts())}`)
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForTimeout(1500)
      must((await bar(page).count()) === 0, `Ben sees ${JSON.stringify(await bar(page).allInnerTexts())}`)
      must((await recordings('ben')).length === 0 && !/Recording/.test(await onDisk('ben', 'Home.md')), 'Ben got it')
      await mustHaveNoMore('it was sent without its owner')

      await signIn(page, 'anna')
      await mustBeIn('anna', 'Home.md', await oneMore())
      must((await recordings('ben')).length === 0, 'Ben got it')
      await eventually(async () => (await kept(page)) === '0 0', async () => `the device still has ${await kept(page)}`)
    })

    await step(at('another vault does not stop it, and it waits for its own'), async () => {
      await openNote(page, 'Home')
      await recordFor(page, 2)
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="browser"]').click()
      const elsewhere = bar(page).getByText('It goes into the vault it began in, when you open that again.')
      await elsewhere.waitFor()
      await mustFit(page)
      await shot(page, 'elsewhere')
      await page.locator('.recorder-stop').click()
      await bar(page).waitFor({ state: 'detached' })
      await mustHaveNoMore('it was sent to a vault that is not open')
      await signIn(page, 'anna')
      await oneMore()
    })

    await step(at('a full device stops it, and keeps what there is'), async () => {
      const devtools = await context.newCDPSession(page)
      await openNote(page, 'Home')
      await recordFor(page, 6)
      await devtools.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 })
      // The browser looks at how much room there is only now and then.
      await toast(page, 'There is no more room on this device. The recording was stopped and kept.', 90_000)
      await shot(page, 'full')
      await devtools.send('Storage.overrideQuotaForOrigin', { origin })
      const length = await lengthOf(page, 'anna', await oneMore())
      must(length > 8, `it is only ${length} seconds long`)
      await bar(page).waitFor({ state: 'detached' })
      return `${length.toFixed(1)} s`
    })

    await step(at('the settings have a button for it, and tell the limit'), async () => {
      const ribbon = page.locator('.ribbon').getByRole('button', { name: 'Record sound' })
      must((await ribbon.count()) === 0, 'the button is there without being asked for')
      await page.locator('.ribbon').getByRole('button', { name: 'Settings' }).click()
      const toggle = page.getByRole('checkbox', { name: 'Show a button for recording' })
      await toggle.scrollIntoViewIfNeeded()
      await page.getByText('The server takes files up to 32 MB, about an hour of sound.').waitFor()
      await toggle.click()
      await shot(page, 'settings')
      await page.keyboard.press('Escape')
      await ribbon.click()
      await until(page, 1)
      await press(page, /^Stop and keep/)
      await oneMore()
    })

    await step(at('who may only read the folder for files hears so before anything is recorded'), async () => {
      const other = await newPage(await newContext(listening, 'light'))
      await other.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await other.locator('.vault-picker-option[data-choice="remote"]').click()
      await other.getByLabel('Server address').fill(origin)
      await other.getByRole('radio', { name: 'Access token' }).click()
      await other.getByLabel('Access token').fill(key)
      await other.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await other.locator('.vault-picker').waitFor({ state: 'detached' })
      await openNote(other, 'Home')
      await run(other, 'Record sound')
      await toast(other, 'You are not allowed to make files in "attachments".')
      must((await other.locator('.recorder-clock').count()) === 0, 'it records')
      await shot(other, 'not-allowed')
      await other.close()
    })

    await step(at('in a light theme'), async () => {
      const other = await newPage(await newContext(listening, 'light'))
      await signIn(other, 'anna')
      await openNote(other, 'Plan')
      await recordFor(other, 2)
      await shot(other, 'light')
      await press(other, 'Pause')
      await press(other, 'Throw away…')
      await other.getByRole('dialog').getByRole('button', { name: 'Throw away' }).click()
      await bar(other).waitFor({ state: 'detached' })
      await other.close()
    })

    await step(at('says why there is no microphone: refused, and an address without https'), async () => {
      const refused = await newPage(await newContext(deaf))
      await demo(refused)
      await run(refused, 'Record sound')
      await toast(refused, 'SpaceLink may not use the microphone. Allow it in your browser and try again.')
      await refused.close()

      const plain = await newPage(await newContext(listening), origin.replace('127.0.0.1', PLAIN))
      must(!(await plain.evaluate(() => window.isSecureContext)), 'the browser takes the address for a safe one')
      await demo(plain)
      await run(plain, 'Record sound')
      await toast(plain, 'Your browser gives the microphone only to https addresses.')
      await shot(plain, 'no-https')
      await plain.close()
    })
  } finally {
    for (const context of contexts) await context.close().catch(() => {})
    if (server && server.exitCode === null) {
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

if (SHOTS) await mkdir(SHOTS, { recursive: true })
const launch = (...args) => chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: [...ARGS, ...MICROPHONE, ...args] })
/** One browser that says yes to every question about the microphone, and one that says no. */
const listening = await launch('--use-fake-ui-for-media-stream')
const deaf = await launch('--use-fake-ui-for-media-stream=deny')
try {
  await walk({ listening, deaf }, { name: 'desktop', width: 1280, height: 800, touch: false })
  await walk({ listening, deaf }, { name: 'phone', width: 390, height: 844, touch: true })
} finally {
  await listening.close()
  await deaf.close()
}

process.exitCode = report(problems, 'recorder') > 0 ? 1 : 0
