/**
 * Neurons: what lights up is what happened, nothing else is told, and moving
 * them moves nothing but the picture.
 *
 * A picture cannot be read, so three things are held against each other here:
 * the server's own history, the list the neurons can be shown as, and the pixels.
 * With "Hold still" nothing moves by itself, and two pictures of the same moment
 * are the same to the byte. That is how it is seen that a light stands for one
 * thing that happened, and that somebody from whom a folder is hidden sees
 * nothing at all when something happens in it, not even that it did.
 *
 * The changes are made as an AI app makes them, by a program of its own where
 * one is built that can say why (`aiApp.mjs`), and else by plain requests with
 * the headers it sends; it says so then. How often the picture is drawn is
 * counted in the page, at the calls that draw. The model that answers a question
 * is made up, and waits before each sentence, so that one can see which light
 * came with which.
 *
 * `08-sync-server.mjs` says why the server picks its own port.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { messageOf, putBeside, settingsFor } from '../server/testing/askUnderTest.mjs'
import { answer, gate, says, startModel } from '../server/testing/modelUnderTest.mjs'
import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { App, memoryProgram } from './aiApp.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')
const TASK = 'Memory/Tasks/Sort the photos.md'
/** What the glow at rest is said to be. */
const BREATHING = 'The slow glow along the arms means nothing. A coloured light is something that happened.'

/** `Plan` is what most of them link to. */
const NOTES = {
  'Home.md': '# Home\n\nTo [[Plan]] and [[Garden]].\n',
  'Projects/Plan.md': '# Plan\n\nThe shop opens in May. See [[Budget]].\n',
  'Projects/Budget.md': '# Budget\n\nRent 900. For the [[Plan]].\n',
  'Projects/Team.md': '# Team\n\nWho does what in the [[Plan]].\n',
  'Ideas/Garden.md': '# Garden\n\nAfter the [[Plan]].\n',
  'Ideas/Boat.md': '# Boat\n\nSome day.\n',
  'Private/Diary.md': '# Diary\n\nThe okapi and the [[Plan]].\n',
  'Private/Wages.md': '# Wages\n\nThe okapi earns 4000.\n',
  [TASK]: '---\ntype: task\nstatus: todo\n---\n# Sort the photos\n',
}
/** Pairs of notes with a link between them, either way. */
const LINKED = 6
/** What is asked beside the neurons, and what a made-up model answers out of `Plan` and `Budget`; the other one no note answers. */
const ASKED = 'When does the shop open, and what is the budget for?'
const ANSWERED = ['It is open from May on.', 'The money goes into the shop.']
const NOWHERE = 'Who owns the shop?'
/** Leaves of the tab only the picture. */
const BARE = '.brain > :not(.brain-picture) { visibility: hidden !important }'
/** Where it is about noon just now. What happened today stays today then, however late it is here. */
const ZONE = (() => {
  const east = 12 - new Date().getUTCHours()
  // These names count the other way round.
  return east === 0 ? 'Etc/GMT' : `Etc/GMT${east > 0 ? '-' : '+'}${Math.abs(east)}`
})()
/** Milliseconds after which nobody stands at a note any more who did something there. */
const GOES = 45_000
/** So many notes are made at once by many writers, and then changed by one, one after another. */
const MANY = 214

const problems = []

/* ------------------------------------------------------------- in the page */

/** Counts the frames of the picture, at the calls that draw. Several calls of one frame count once. */
function countFrames() {
  const drawn = []
  let isNew = true
  const note = () => {
    if (!isNew) return
    isNew = false
    drawn.push(performance.now())
    queueMicrotask(() => (isNew = true))
  }
  const kinds = new Set()
  Object.assign(window, { __drawn: drawn, __kinds: kinds })
  const watch = (type, names) => {
    for (const name of names) {
      const real = type?.prototype[name]
      if (!real) continue
      type.prototype[name] = function (...given) {
        if (this.canvas instanceof HTMLCanvasElement && this.canvas.isConnected) {
          note()
          kinds.add(type.name)
        }
        return real.apply(this, given)
      }
    }
  }
  watch(window.WebGL2RenderingContext, ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'clear'])
  watch(window.CanvasRenderingContext2D, ['fill', 'stroke', 'fillRect', 'clearRect', 'drawImage', 'putImageData'])
  // Without a card it is drawn beside the page, and there no clock of a test counts: whoever moves one on waits for what was asked for.
  let asked = 0
  let told = () => {}
  const Real = window.Worker
  window.Worker = class extends Real {
    constructor(url, options) {
      super(url, options)
      this.draws = /flatDraw/.test(url)
      if (this.draws) this.addEventListener('message', () => --asked === 0 && told())
    }
    postMessage(...given) {
      if (this.draws) asked += 1
      super.postMessage(...given)
    }
  }
  window.__allDrawn = () => new Promise((done) => (asked === 0 ? done() : (told = done)))
}

/**
 * A card is asked for its name, and one that is only made up by the processor
 * is not used. Here there may be no other: its name is kept from the page.
 */
function hideWhatDraws() {
  const real = WebGL2RenderingContext.prototype.getExtension
  WebGL2RenderingContext.prototype.getExtension = function (name) {
    return name === 'WEBGL_debug_renderer_info' ? null : real.call(this, name)
  }
}

/** How far two pictures are from each other, and where. Runs in a page that is only for this. */
async function differenceOf([one, two]) {
  const dataOf = async (base64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob())
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const pen = canvas.getContext('2d')
    pen.drawImage(bitmap, 0, 0)
    return pen.getImageData(0, 0, bitmap.width, bitmap.height)
  }
  const [before, after] = [await dataOf(one), await dataOf(two)]
  const found = { most: 0, changed: 0, left: Infinity, right: -1, top: Infinity, bottom: -1 }
  for (let at = 0; at < after.data.length; at += 4) {
    const [red, green, blue] = [0, 1, 2].map((part) => after.data[at + part] - before.data[at + part])
    const most = Math.max(Math.abs(red), Math.abs(green), Math.abs(blue))
    if (most === 0) continue
    found.changed += 1
    found.most = Math.max(found.most, most)
    const [x, y] = [(at / 4) % after.width, Math.floor(at / 4 / after.width)]
    if (most > 24) {
      found.left = Math.min(found.left, x)
      found.right = Math.max(found.right, x)
      found.top = Math.min(found.top, y)
      found.bottom = Math.max(found.bottom, y)
    }
  }
  return found
}

/** The points of a picture. For the two below, and with them in that page. */
async function pointsOf(base64) {
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob())
  const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
  pen.drawImage(bitmap, 0, 0)
  return pen.getImageData(0, 0, bitmap.width, bitmap.height)
}

/** How warm a colour there is in the middle of a picture, on at least forty pixels: how much more red than blue. */
async function warmthIn(base64) {
  const { data, width, height } = await pointsOf(base64)
  const all = []
  for (let y = Math.round(height / 3); y < (height * 2) / 3; y += 1) {
    for (let x = Math.round(width / 3); x < (width * 2) / 3; x += 1) {
      const at = (y * width + x) * 4
      all.push(data[at] - data[at + 2])
    }
  }
  return all.sort((a, b) => b - a)[39]
}

/** How many pixels are as strongly amber as only the square of a suggestion is. */
async function amberIn(base64) {
  const { data } = await pointsOf(base64)
  let found = 0
  for (let at = 0; at < data.length; at += 4) {
    const [red, green, blue] = [data[at], data[at + 1], data[at + 2]]
    if (red <= green || green <= blue || red - blue <= 110) continue
    // Around the colour wheel from red at 0: orange is at 18, amber at 36 to 39.
    const turn = (60 * (green - blue)) / (red - blue)
    if (turn > 28 && turn < 48) found += 1
  }
  return found
}

/** What the list says that happened, line by line. */
const happened = async (page) => (await page.locator('.brain-happened li').allInnerTexts()).map((one) => one.replace(/\s+/g, ' ').trim())
/** In how many of `lines` it is said that this app did this, and of how many notes. */
function counted(lines, what) {
  const all = lines.map((one) => new RegExp(`${what} (?:([\\d,]+) notes\\.|")`).exec(one)).filter(Boolean)
  return { lines: all.length, notes: all.reduce((sum, [, number]) => sum + (number === undefined ? 1 : Number(number.replaceAll(',', ''))), 0) }
}

/* ----------------------------------------------------------------- the walk */

async function walk(browser, { name, width, height, touch, theme }) {
  const isWide = !touch
  console.log(`== 45. neurons — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-brain-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const contexts = []
  const model = await startModel()
  /** What the model waits for before each of its sentences. */
  let waits = []
  let server
  let app = null
  const command = async (...args) => {
    const { code, out, err } = await runCli([...where, ...args])
    must(code === 0, `${args.join(' ')} exited with ${code}: ${err}`)
    return out
  }
  const keyIn = (said) => /\bslk_[\w-]{43}(?![\w-])/.exec(said)?.[0]

  try {
    for (const [path, text] of Object.entries(NOTES)) {
      await mkdir(dirname(join(folder, path)), { recursive: true })
      await writeFile(join(folder, path), text)
    }
    const ben = keyIn(await command('--vault', folder, '--add-person', 'Ben', '--access', 'write', '--access', 'Private=none'))
    // Made with nothing but its name: it has to ask before it changes something.
    const asking = keyIn(await command('--vault', folder, '--add-ai', 'Gemini on the phone'))
    must(ben && asking, 'no keys were made')
    server = spawnServer(['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, SPACELINK_MODELS_AT: model.url },
    })
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`

    const eventually = async (check, what, patience = 15_000) => {
      const deadline = Date.now() + patience
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await new Promise((done) => setTimeout(done, 100))
      }
    }

    /* ---- the AI ------------------------------------------------------------ */

    const file = (note) => `/api/file?path=${encodeURIComponent(note)}`
    const ask = (method, path, { token = TOKEN, isApp = token === TOKEN, headers = {}, body } = {}) =>
      fetch(origin + path, {
        method,
        body,
        headers: {
          authorization: `Bearer ${token}`,
          ...(isApp && {
            'x-spacelink-client': 'assistant',
            'x-spacelink-actor': 'claude-code',
            'x-spacelink-actor-name': 'Claude%20Code',
            'x-spacelink-session': `${name}-chat`,
          }),
          ...headers,
        },
      })
    /** The AI saves a note changed, or a new one. */
    const changes = async (note, change = (text) => `${text}\nOne more line.\n`, options = {}) => {
      const there = await ask('GET', file(note), options)
      const body = change(there.ok ? await there.text() : '')
      const headers = { 'if-match': there.ok ? there.headers.get('etag') : '*', ...options.headers }
      return ask('PUT', file(note), { ...options, headers, body })
    }
    const mustChange = async (note, change, options) => {
      const saved = await changes(note, change, options)
      must(saved.ok, `the AI could not save ${note}: ${saved.status} ${await saved.text()}`)
    }
    const history = async () => (await (await ask('GET', '/api/history?limit=200', { isApp: false })).json()).entries

    /* ---- the pages ----------------------------------------------------------- */

    const newDevice = async ({ token = TOKEN, on = browser, clock = false, card = false, ...options } = {}) => {
      const context = await on.newContext({ viewport: { width, height }, colorScheme: theme, timezoneId: ZONE, hasTouch: touch, isMobile: touch, ...options })
      contexts.push(context)
      context.setDefaultTimeout(20_000)
      await context.addInitScript(countFrames)
      if (card) await context.addInitScript(hideWhatDraws)
      const page = await context.newPage()
      if (clock) {
        // The clock comes with a `performance` that knows of no reload, and then the app starts as in a new window.
        await page.addInitScript(() => (window.__entries = performance.getEntriesByType.bind(performance)))
        await page.clock.install()
        await page.addInitScript(() => (performance.getEntriesByType = window.__entries))
        clocked.add(page)
      }
      page.on('request', (request) => {
        const url = request.url()
        if (/^(https?|wss?):/.test(url) && !url.startsWith(origin)) problems.push(`[${name}] a request to another address: ${url}`)
      })
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => {
        // One of a software driver, about how slowly it reads back; no page can do anything about it.
        if (message.type() === 'error' && !/GL Driver Message/.test(message.text())) problems.push(`[${name}] CONSOLE: ${message.text()}`)
      })
      await page.goto(origin)
      const first = page.getByRole('dialog', { name: 'Open the notes on this server' })
      await first.getByRole('radio', { name: 'Access token' }).click()
      await first.getByLabel('Access token').fill(token)
      await first.getByLabel('Access token').press('Enter')
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await page.locator('.statusbar-item', { hasText: /^[\d,]+ notes?$/ }).waitFor({ state: 'attached' })
      return page
    }
    const press = (target) => (touch ? target.tap() : target.click())
    const run = async (page, label) => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette [role="combobox"]')
      await field.fill(label)
      await press(page.getByRole('option', { name: label }).first())
    }
    const picture = (page) => page.getByRole('application', { name: /^Neurons: / })
    const view = (page) => page.locator('.brain')
    const help = (page) => page.getByRole('dialog', { name: 'What do the lights mean?' })
    const list = (page) => page.locator('.brain-list')
    const line = (page) => page.locator('.brain-line')
    /** Nothing where there is no line, without waiting for one. */
    const lineOf = async (page) => (await line(page).allInnerTexts()).join(' ')
    const button = (page, label) => view(page).getByRole('button', { name: label, exact: true })
    const isActive = (page, title) => page.locator('.tab.is-active .tab-title', { hasText: title }).first().waitFor()

    /** Where the help was read. It comes by itself only once. */
    const told = new WeakSet()
    /** Opens the neurons, and leaves them as they are once they are known: without the help, and with nothing being played. */
    const openBrain = async (page, { played = false } = {}) => {
      await run(page, 'Open neurons')
      await picture(page).waitFor()
      if (!told.has(page)) {
        // Before it comes by itself, in the middle of something else.
        await button(page, 'What do the lights mean?').press('Enter')
        await help(page).waitFor()
        await page.keyboard.press('Escape')
        told.add(page)
      }
      await help(page).waitFor({ state: 'detached' })
      if (!played && (await line(page).getByRole('button', { name: 'Stop' }).count())) await line(page).getByRole('button', { name: 'Stop' }).click().catch(() => {})
      await eventually(() => page.evaluate(() => window.__drawn.length > 0), 'the neurons were never drawn')
      if (!played) await eventually(async () => !/Earlier|^Now/.test(await lineOf(page)), 'it goes on playing')
    }
    const switchTo = async (page, label, wanted) => {
      await press(button(page, 'More choices'))
      const item = page.getByRole('menuitemcheckbox', { name: label })
      await item.waitFor()
      if (((await item.getAttribute('aria-checked')) === 'true') !== wanted) await press(item)
      // One sees at once what a switch does: the menu stays.
      await eventually(async () => ((await item.getAttribute('aria-checked')) === 'true') === wanted, `${label} does not change`)
      await page.keyboard.press('Escape')
      await page.getByRole('menu').waitFor({ state: 'detached' })
    }
    /** The picture alone: who was here today, and what is said, stand on cards that lie over it. */
    const photo = async (page, style = BARE) => (await picture(page).screenshot({ style })).toString('base64')
    /** Without the names: one that made room for the name at a light may stay where it went. */
    const photoOf = (page) => photo(page, `${BARE} .brain-names { visibility: hidden !important }`)
    /** Who did something stands at the note, and where one has gone from already only the name of the note does. */
    const nameAtLight = (page) => page.locator('.brain-name:is(.is-lately, .is-who)')
    /** What stands beside the light of a note the AI changed. On a phone there is room for who it was only. */
    const saysWhose = (names, title) => names.length === 1 && (isWide ? new RegExp(`^Claude Code\\s+changed ${title}$`) : /^Claude Code$/).test(names[0].trim())
    /** A picture that stays the same: two in a row, some time apart, are the same bytes. */
    const steady = async (page, patience = 30_000) => {
      let last = await photo(page)
      const deadline = Date.now() + patience
      for (;;) {
        await page.waitForTimeout(600)
        const now = await photo(page)
        if (now === last) return now
        last = now
        must(Date.now() < deadline, 'the picture does not come to rest')
      }
    }
    /** The pages with a clock that can be put forward. */
    const clocked = new WeakSet()
    /** A light has a name beside it for as long as it burns, and longer. Without one, what does not change any more is the picture at rest. */
    const noLight = async (page) => {
      // Whether there is a name or not: under a menu that was closed just now it is missing for a moment.
      if (clocked.has(page)) await page.clock.fastForward(GOES)
      await eventually(async () => (await nameAtLight(page).count()) === 0, 'a light stays', GOES * 1.5)
    }
    const lightsOut = async (page) => {
      await noLight(page)
      return steady(page)
    }
    /** To the byte, and with nothing drawn meanwhile. A browser may round the shadow of a name another way for one picture: so a second look is allowed. */
    const isAsBefore = (page, before, what) => eventually(async () => (await photo(page)) === before, what, 5_000)
    /** The keys are for the picture: its own keys work, and so do those of the app. */
    const hasKeys = (page, after) =>
      eventually(
        () => picture(page).evaluate((one) => one.contains(document.activeElement)),
        async () => `after ${after} the keys are for ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80))}`,
      )
    /** On the far side a light and a square are dim. With the keys one comes to the note, which is in the middle then, and it is let go again. */
    const bringToFront = async (name) => {
      await switchTo(page, 'Hold still', true)
      await picture(page).focus()
      const title = view(page).locator('.brain-note h2')
      const met = []
      do {
        await page.keyboard.press('n')
        met.push(await title.innerText())
      } while (met.at(-1) !== name && met.length < 20)
      must(met.at(-1) === name, `the keys never come to ${name}, but to ${met}`)
      await page.keyboard.press('Escape')
      await title.waitFor({ state: 'detached' })
    }
    /** The page goes to the background, or comes back. */
    const turnAway = (page, away) =>
      page.evaluate((away) => {
        for (const [key, value] of Object.entries({ visibilityState: 'hidden', hidden: true })) {
          if (away) Object.defineProperty(document, key, { configurable: true, get: () => value })
          else delete document[key]
        }
        document.dispatchEvent(new Event('visibilitychange'))
      }, away)
    const drawnBy = (page) => page.evaluate(() => window.__drawn.length)
    const lab = await (await browser.newContext()).newPage()
    contexts.push(lab.context())
    await lab.addScriptTag({ content: String(pointsOf) })
    const difference = (one, two) => lab.evaluate(differenceOf, [one, two])
    const showList = async (page, wanted = true) => {
      if (((await list(page).count()) > 0) !== wanted) await press(button(page, wanted ? 'Show as a list' : 'Show the neurons'))
      await list(page).waitFor({ state: wanted ? 'visible' : 'detached' })
    }
    const listed = async (page) => (await list(page).innerText()).replace(/\s+/g, ' ')
    const shoot = async (page, what) => {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `brain-${name}-${what}.png`) })
    }

    /* ---- opening it ----------------------------------------------------------- */

    const page = await newDevice({ clock: true })

    await step(at('it opens from the bar and from the palette, and says what the lights mean the first time'), async () => {
      if (isWide) await page.getByRole('button', { name: 'Neurons', exact: true }).first().click()
      else await run(page, 'Open neurons')
      await isActive(page, 'Neurons')
      // The keys are for the picture from when it is there.
      await picture(page).waitFor()
      await hasKeys(page, 'opening it')
      await help(page).waitFor()
      must((await drawnBy(page)) > 0, 'the help came before there was something to see')
      must((await help(page).innerText()).includes(BREATHING), `it says ${await help(page).innerText()}`)
      await hasKeys(page, 'the help came')
      await shoot(page, 'help')
      // Where there is little room, as on a phone or between two panels, it says only the first thing at first.
      const more = help(page).getByRole('button', { name: 'More' })
      must(!/Each note is a neuron/.test(await help(page).innerText()), 'it says everything at once')
      await press(more)
      must(/Each note is a neuron/.test(await help(page).innerText()), `it says ${await help(page).innerText()}`)
      await help(page).getByRole('button', { name: 'Close' }).press('Enter')
      await help(page).waitFor({ state: 'detached' })
      await hasKeys(page, 'closing the help')
      told.add(page)
      await page.locator('.tab.is-active').first().press('Delete').catch(() => {})
      await openBrain(page)
      must((await page.locator('.tab .tab-title', { hasText: 'Neurons' }).count()) === 1, 'it is open twice')
      must((await help(page).count()) === 0, 'the help came a second time')
    })

    await step(at('its name says how many notes, folders and links there are'), async () => {
      const said = await picture(page).getAttribute('aria-label')
      const [, notes, folders, links] = /^Neurons: (\d+) notes in (\d+) folders, (\d+) links\. Press l for a list\.$/.exec(said) ?? []
      must(Number(notes) === Object.keys(NOTES).length, said)
      must(Number(links) === LINKED, said)
      const known = new Set(Object.keys(NOTES).map((path) => (path.includes('/') ? path.split('/')[0] : '')))
      must([known.size, known.size - 1].includes(Number(folders)), said)
      return said
    })

    await step(at('with keys alone the note with the most links is found and opened'), async () => {
      await picture(page).focus()
      await page.keyboard.press('Escape')
      await page.keyboard.press('n')
      await page.getByText('Plan, Projects, 5 links.').first().waitFor({ state: 'attached' })
      await shoot(page, 'chosen')
      await page.keyboard.press('n')
      await page.keyboard.press('p')
      await page.keyboard.press('Enter')
      await isActive(page, 'Plan')
      await openBrain(page)
    })

    await step(at('the keys go back to the picture when the card they were in is closed'), async () => {
      const card = page.getByRole('region', { name: 'Plan', exact: true })
      await picture(page).focus()
      await page.keyboard.press('n')
      await card.getByRole('button', { name: 'Close' }).press('Enter')
      await card.waitFor({ state: 'detached' })
      await hasKeys(page, 'closing the card')
      await page.keyboard.press('n')
      await card.getByRole('button', { name: 'Open', exact: true }).press('Escape')
      await card.waitFor({ state: 'detached' })
      await hasKeys(page, 'Escape in the card')
    })

    await step(at('a note is found by its name, and shown from its own menu'), async () => {
      await picture(page).focus()
      await page.keyboard.press('/')
      await page.keyboard.type('Boat')
      await page.keyboard.press('Enter')
      await isActive(page, 'Boat')
      await run(page, 'Show this note in Neurons')
      await picture(page).waitFor()
      await page.getByText('Boat, Ideas, 0 links.').first().waitFor({ state: 'attached' })
      await page.keyboard.press('Escape')
    })

    /* ---- moving it ----------------------------------------------------------------- */

    /** A finger or the mouse, held down from one place to another. `then` is done before it is let go. */
    const drag = async (page, from, to, then = async () => {}) => {
      const way = Array.from({ length: 12 }, (_, step) => ({ x: from.x + ((to.x - from.x) * (step + 1)) / 12, y: from.y + ((to.y - from.y) * (step + 1)) / 12 }))
      if (!touch) {
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        for (const { x, y } of way) await page.mouse.move(x, y)
        await then()
        await page.mouse.up()
        return page.mouse.move(2, 2)
      }
      const hand = await page.context().newCDPSession(page)
      const finger = (type, ...touchPoints) => hand.send('Input.dispatchTouchEvent', { type, touchPoints })
      await finger('touchStart', from)
      // What is small is held for a moment before it comes along.
      await page.clock.runFor(300)
      for (const one of way) await finger('touchMove', one)
      await then()
      await finger('touchEnd')
      await hand.detach()
    }
    /** The nearest place to this one where there is something to take hold of, as the hand of the mouse says. */
    const holdNear = async (page, { x, y }) => {
      const hand = () => picture(page).evaluate((one) => one.style.cursor)
      for (let far = 0; far <= 60; far += 5) {
        for (let turn = 0; turn < Math.max(1, far / 2); turn += 1) {
          const angle = (turn / Math.max(1, far / 2)) * 2 * Math.PI
          const at = { x: Math.round(x + far * Math.cos(angle)), y: Math.round(y + far * Math.sin(angle)) }
          await page.mouse.move(at.x, at.y)
          if ((await hand()) === 'grab') {
            await page.mouse.move(2, 2)
            return at
          }
        }
      }
      return must(false, `there is nothing to take hold of near ${x}, ${y}`)
    }
    /** Where the names of the folders stand. */
    const folderNames = async (page) => Object.fromEntries(await page.locator('.brain-name.is-folder').evaluateAll((all) => all.map((one) => [one.querySelector('bdi').textContent, (({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 }))(one.getBoundingClientRect())])))
    const apart = (one, two) => Math.hypot(one.x - two.x, one.y - two.y)
    const movedItem = async (page) => {
      await press(button(page, 'More choices'))
      await page.getByRole('menu').waitFor()
      return page.getByRole('menuitem', { name: 'Put the folders back' })
    }

    await step(at('a folder that is pulled stays where it was put, also after a reload, and goes back when one wants it to'), async () => {
      await switchTo(page, 'Hold still', true)
      await press(button(page, 'All neurons'))
      await steady(page)
      must((await (await movedItem(page)).count()) === 0, 'there is something to put back before anything was moved')
      await page.keyboard.press('Escape')
      const kept = (await history()).length
      const asked = []
      const listen = (request) => asked.push(`${request.method()} ${request.url().slice(origin.length)}`)
      page.on('request', listen)
      const before = await folderNames(page)
      const body = await holdNear(page, { x: before.Ideas.x, y: before.Ideas.y - 24 })
      // Towards the middle, where there is always room for a hand.
      const middle = { x: width / 2, y: height / 2 }
      const by = Math.min(90, apart(body, middle)) / apart(body, middle)
      const to = { x: body.x + (middle.x - body.x) * by, y: body.y + (middle.y - body.y) * by }
      await drag(page, body, to)
      await steady(page)
      let after = await folderNames(page)
      must(apart(before.Ideas, after.Ideas) > 30, `it was pulled by ${Math.round(apart(body, to))} pixels and went from ${JSON.stringify(before.Ideas)} to ${JSON.stringify(after.Ideas)}`)
      page.off('request', listen)
      must(asked.length === 0 && (await history()).length === kept, `moving it asked for ${asked}`)
      await shoot(page, 'moved')
      // From where one sees all of it, as it is opened again.
      await press(button(page, 'All neurons'))
      await steady(page)
      after = await folderNames(page)

      await page.reload()
      await picture(page).waitFor()
      await steady(page)
      const again = await folderNames(page)
      for (const [name, place] of Object.entries(after)) must(apart(place, again[name]) < 3, `after a reload ${name} is at ${JSON.stringify(again[name])} and not at ${JSON.stringify(place)}`)

      await press(await movedItem(page))
      await page.getByRole('menu').waitFor({ state: 'detached' })
      await press(button(page, 'All neurons'))
      await steady(page)
      const back = await folderNames(page)
      for (const [name, place] of Object.entries(before)) must(apart(place, back[name]) < 3, `put back, ${name} is at ${JSON.stringify(back[name])} and not at ${JSON.stringify(place)}`)
      must((await (await movedItem(page)).count()) === 0, 'they are back, and can still be put back')
      await page.keyboard.press('Escape')
    })

    await step(at('with keys a folder goes as often as one wants, and where none is chosen they are those of the app'), async () => {
      await switchTo(page, 'Hold still', true)
      // Two notes, so that there is one to which the app goes back with these keys.
      for (const note of ['Garden', 'Boat']) {
        await picture(page).focus()
        await page.keyboard.press('/')
        await page.keyboard.type(note)
        await page.keyboard.press('Enter')
        await isActive(page, note)
        await openBrain(page)
      }
      await picture(page).focus()
      await page.keyboard.press('n')
      await page.keyboard.press('f')
      await page.getByText('Projects, 3 notes. Alt and the arrows move it.').first().waitFor({ state: 'attached' })
      await steady(page)
      const whereIs = async () => (await folderNames(page)).Projects
      const before = await whereIs()
      let last = before
      for (let i = 0; i < 3; i += 1) {
        await page.keyboard.press('Alt+ArrowLeft')
        await steady(page)
        const now = await whereIs()
        must(now.x < last.x - 8, `with key ${i + 1} it went from ${JSON.stringify(last)} to ${JSON.stringify(now)}`)
        last = now
      }
      await isActive(page, 'Neurons')
      await page.keyboard.press('Alt+0')
      await steady(page)
      const back = await whereIs()
      must(apart(before, back) < 3, `put back, it is at ${JSON.stringify(back)} and not at ${JSON.stringify(before)}`)
      await page.keyboard.press('Escape')
      await page.keyboard.press('Alt+ArrowLeft')
      await isActive(page, 'Garden')
      await openBrain(page)
      await press(button(page, 'All neurons'))
      await steady(page)
    })

    await step(at('a neuron that is pulled comes along, and is where it was as soon as it is let go'), async () => {
      await bringToFront('Plan')
      await steady(page)
      // Without the names: they go where there is room, and need not come back to the same side.
      const NAMELESS = `${BARE} .brain-names { visibility: hidden !important }`
      const before = await photo(page, NAMELESS)
      const note = await holdNear(page, { x: width / 2, y: height / 2 })
      const away = { x: note.x + 60, y: note.y + 70 }
      await drag(page, note, away, () => eventually(async () => (await difference(before, await photo(page, NAMELESS))).changed > 400, 'nothing came along'))
      await eventually(async () => (await photo(page, NAMELESS)) === before, 'it did not go back to where it was', 5_000)
      await drag(page, { x: width / 2, y: height - 90 }, { x: width / 2 - 100, y: height - 90 })
      await steady(page)
      must((await photo(page, NAMELESS)) !== before, 'a hand beside all of them does not turn them')
      await switchTo(page, 'Hold still', false)
    })

    /* ---- what happened today ----------------------------------------------------- */

    await step(at('what happened today is played in its order, each with its time and who it was'), async () => {
      await mustChange('Projects/Budget.md')
      await mustChange('Ideas/Boat.md')
      await mustChange('Ideas/Kite.md', () => '# Kite\n\nFor the [[Garden]].\n')
      await mustChange('Projects/Team.md')
      await mustChange('Home.md')
      const made = (await history()).filter(({ actor }) => actor.kind === 'ai').reverse()
      must(made.length === 5, `there are ${made.length} changes`)
      const guest = await newDevice()
      await guest.evaluate(() => {
        window.__lines = []
        new MutationObserver(() => {
          const said = document.querySelector('.brain-line')?.innerText.replace(/\s+/g, ' ').trim()
          if (said && said !== window.__lines.at(-1)) window.__lines.push(said)
        }).observe(document.body, { subtree: true, childList: true, characterData: true })
      })
      await openBrain(guest, { played: true })
      const lines = () => guest.evaluate(() => window.__lines)
      await eventually(async () => (await lines()).some((said) => /^Now\./.test(said)), async () => `it said ${JSON.stringify(await lines())}`, 40_000)
      const said = (await lines()).map((one) => one.replace(/ ?Stop$/, '')).filter((one) => /^Earlier today, /.test(one))
      const clock = (time) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: ZONE })
      const wanted = made.map(({ time, action, path }) => `Earlier today, ${clock(time)}. Claude Code ${action === 'create' ? 'created' : 'changed'} "${/([^/]+)\.md$/.exec(path)[1]}".`)
      must(JSON.stringify(said) === JSON.stringify(wanted), `it said ${JSON.stringify(said)} and not ${JSON.stringify(wanted)}`)
      // Who was here today. Where there is room only for the name, what it was is still said.
      await guest.getByRole('region', { name: 'Today' }).getByRole('button', { name: `Claude Code ${clock(made.at(-1).time)} changed "Home"` }).waitFor()
      await press(button(guest, 'More choices'))
      await press(guest.getByRole('menuitem', { name: 'Play today again' }))
      await line(guest).getByRole('button', { name: 'Stop' }).press('Enter')
      await line(guest).waitFor({ state: 'detached' })
      await hasKeys(guest, 'Stop')
      await showList(guest)
      await guest.getByRole('heading', { name: 'Earlier today' }).waitFor()
      const text = await listed(guest)
      const places = ['Budget', 'Boat', 'Kite', 'Team', 'Home'].map((title) => text.indexOf(`"${title}"`))
      must(places.every((place) => place >= 0), `the list says ${text}`)
      await shoot(guest, 'list')
      await guest.context().close()
    })

    /* ---- at rest -------------------------------------------------------------------- */

    await step(at('when nothing happens nothing is said, and held still not a pixel changes'), async () => {
      // Its clock goes as fast as it is told to.
      const idle = await newDevice({ clock: true })
      await openBrain(idle)
      await showList(idle)
      const before = await listed(idle)
      await idle.clock.runFor(10_000)
      must((await listed(idle)) === before, `the list became ${await listed(idle)}`)
      await showList(idle, false)
      await switchTo(idle, 'Hold still', true)
      const still = await lightsOut(idle)
      const frames = await drawnBy(idle)
      await idle.clock.runFor(10_000)
      const more = (await drawnBy(idle)) - frames
      must(more === 0, `it was drawn ${more} times for nothing`)
      await isAsBefore(idle, still, 'it moved')
      await idle.context().close()
    })

    await step(at('a change lights one place, and the picture is the same again when the light is out'), async () => {
      // All of it is to be seen, and not only what was looked at last.
      await press(button(page, 'All neurons'))
      await switchTo(page, 'Hold still', true)
      const before = await lightsOut(page)
      const bare = await photoOf(page)
      await mustChange('Ideas/Boat.md')
      let lit = before
      await eventually(async () => (await difference(before, (lit = await photo(page)))).most > 60, 'nothing lit up')
      const seen = await difference(before, lit)
      const share = ((seen.right - seen.left) * (seen.bottom - seen.top)) / (width * height)
      must(share < 0.35, `it lit ${(share * 100).toFixed(0)}% of the picture: ${JSON.stringify(seen)}`)
      const whose = await nameAtLight(page).allInnerTexts()
      must(saysWhose(whose, 'Boat'), `beside the light it says ${JSON.stringify(whose)}`)
      await shoot(page, 'lit')
      let left
      await noLight(page)
      await eventually(async () => (left = await difference(bare, await photoOf(page))).most === 0, () => `the light stays: ${JSON.stringify(left)}`, 30_000)
      await showList(page)
      must(/Claude Code changed "Boat"/.test(await listed(page)), `the list says ${await listed(page)}`)
      await showList(page, false)
    })

    await step(at('the glow at rest is far weaker than a light'), async () => {
      await switchTo(page, 'Sway a little when at rest', false)
      await bringToFront('Plan')
      await page.mouse.move(2, 2)
      const held = await photoOf(page)
      await switchTo(page, 'Hold still', false)
      await eventually(async () => (await photoOf(page)) !== held, 'nothing moves at rest: the glow is not there')
      // The glow comes and goes, and all of it sways a little. No colour becomes another one with it.
      const warmth = async () => lab.evaluate(warmthIn, await photoOf(page))
      const rest = []
      for (let count = 0; count < 8; count += 1) rest.push(await warmth())
      const [least, most] = [Math.min(...rest), Math.max(...rest)]
      await mustChange('Projects/Plan.md')
      let lit = -Infinity
      await eventually(async () => (lit = Math.max(lit, await warmth())) - most > Math.max(40, 5 * (most - least)), () => `the warmest colour at rest is ${least} to ${most}, and ${lit} when something happens`)
      return `the warmest colour at rest is ${least} to ${most}, and ${lit} with a light`
    })

    /* ---- who may not see something ------------------------------------------------------ */

    await step(at('what happens in a folder somebody may not see changes nothing for them'), async () => {
      const other = await newDevice({ token: ben, clock: true })
      await openBrain(other)
      const name_ = await picture(other).getAttribute('aria-label')
      must(!/okapi|Private|Diary|Wages/i.test(await other.locator('body').innerText()), 'it tells of the hidden folder')
      await switchTo(other, 'Hold still', true)
      await showList(other)
      const folders = () => list(other).locator('summary').allInnerTexts()
      const [before, had] = [await happened(other), await folders()]
      // From the list one comes back to where one was.
      await showList(other, false)
      const still = await lightsOut(other)
      const bare = await photoOf(other)
      const frames = await drawnBy(other)
      const mine = (await history()).length
      await mustChange('Private/Wages.md')
      await mustChange('Private/New.md', () => '# New\n\nThe okapi, and [[Plan]].\n')
      await eventually(async () => (await history()).length === mine + 2, 'the changes were not kept')
      await isAsBefore(other, still, 'pixels changed')
      // What they may see comes on the same way, and so after whatever would have come of these two.
      const asked = await other.evaluate(() => performance.now())
      await mustChange('Ideas/Garden.md')
      let lit
      await eventually(async () => (await difference(still, (lit = await photo(other)))).most > 60, 'nothing lit up')
      must((await other.evaluate((asked) => window.__drawn.filter((time) => time < asked).length, asked)) === frames, 'it was drawn for something they may not see')
      const seen = await difference(still, lit)
      const whose = await nameAtLight(other).allInnerTexts()
      must(saysWhose(whose, 'Garden'), `beside the light it says ${JSON.stringify(whose)}`)
      must(((seen.right - seen.left) * (seen.bottom - seen.top)) / (width * height) < 0.35, `more than one place is lit: ${JSON.stringify(seen)}`)
      let left
      await noLight(other)
      await eventually(async () => (left = await difference(bare, await photoOf(other))).most === 0, () => `the picture is another one: ${JSON.stringify(left)}`, 30_000)
      must((await picture(other).getAttribute('aria-label')) === name_, 'the numbers changed')
      await showList(other)
      const after = await happened(other)
      must(after.length === before.length + 1 && /Claude Code changed "Garden"/.test(after[0]) && JSON.stringify(after.slice(1)) === JSON.stringify(before), `the list says ${JSON.stringify(after)}`)
      must(JSON.stringify(await folders()) === JSON.stringify(had), `the folders are ${await folders()}`)
      await other.context().close()
    })

    await step(at('a folder that is hidden while the neurons are open is not named any more'), async () => {
      const other = await newDevice({ token: ben })
      await openBrain(other)
      await mustChange('Ideas/Kite.md')
      await mustChange('Projects/Team.md')
      await showList(other)
      await eventually(async () => /"Kite".*"Team"|"Team".*"Kite"/.test(await listed(other)), async () => `the list says ${await listed(other)}`)
      const about = async () => (await view(other).textContent()).replace(/\s+/g, ' ')
      await command('--vault', folder, '--set-access', 'Ben', '--access', 'write', '--access', 'Private=none', '--access', 'Ideas=none')
      try {
        await eventually(async () => !/Kite|Boat|Garden|Ideas/.test(await about()), async () => `it still says ${await about()}`, 30_000)
        must(/"Team"/.test(await listed(other)), `and what they may see is gone as well: ${await listed(other)}`)
        must(!/deleted/.test(await about()), `it says that something was deleted: ${await about()}`)
        await showList(other, false)
        await eventually(async () => !/Kite|Boat|Garden|Ideas/.test(await about()), async () => `beside the picture it says ${await about()}`)
      } finally {
        await command('--vault', folder, '--set-access', 'Ben', '--access', 'write', '--access', 'Private=none')
      }
      await other.context().close()
    })

    await step(at('what came while the page was in the background is offered, and the keys stay with the picture'), async () => {
      const other = await newDevice({ clock: true })
      await openBrain(other, { played: true })
      // Today is played first. It goes to its end, or one of its lights could be that of the same note.
      await line(other).waitFor()
      await line(other).waitFor({ state: 'detached', timeout: 40_000 })
      const miss = async (...notes) => {
        await noLight(other)
        await turnAway(other, true)
        for (const note of notes) await mustChange(note)
        const offered = other.getByText(`While you were away: ${notes.length} change${notes.length === 1 ? '' : 's'}`)
        await offered.waitFor()
        const drawn = await drawnBy(other)
        await turnAway(other, false)
        await offered.waitFor()
        // In the background nothing is drawn: a light would be seen only now.
        await eventually(async () => (await drawnBy(other)) > drawn + 2, 'it does not go on')
        // One that was played until just now may get its name only here: it is another note.
        const flashes = (await nameAtLight(other).allInnerTexts()).filter((name) => notes.some((note) => name.trim().endsWith(/([^/]+)\.md$/.exec(note)[1])))
        must(flashes.length === 0, `it flashes by instead of being offered: ${JSON.stringify(flashes)}`)
      }
      const offer = (label) => view(other).getByRole('button', { name: label, exact: true })
      await miss('Home.md')
      await offer('Show it').press('Enter')
      await offer('Show it').waitFor({ state: 'detached' })
      await hasKeys(other, 'Show it')
      // One change is soon played. Where drawing takes long it may be over before it is stopped.
      const stop = line(other).getByRole('button', { name: 'Stop' })
      await stop.press('Enter', { timeout: 5_000 }).catch(async (error) => must((await stop.count()) === 0, String(error)))
      await line(other).waitFor({ state: 'detached' })
      await miss('Projects/Team.md', 'Projects/Budget.md')
      must((await offer('Show them').count()) === 1, 'they are not offered as several')
      await offer('Not now').press('Enter')
      await offer('Not now').waitFor({ state: 'detached' })
      await hasKeys(other, 'Not now')
      await other.context().close()
    })

    /* ---- a suggestion --------------------------------------------------------------------- */

    await step(at('a suggestion has a square that is still there after a reload, and goes when it is accepted'), async () => {
      await openBrain(page)
      await bringToFront('Boat')
      let amber
      const hasSquare = async () => (amber = await lab.evaluate(amberIn, await photo(page))) >= 12
      must(!(await hasSquare()), `${amber} pixels are amber before there is a suggestion`)
      const answer = await changes('Ideas/Boat.md', (text) => `${text}\nWith a sail.\n`, { token: asking })
      must(answer.status === 423, `the server answered ${answer.status}`)
      await eventually(hasSquare, () => `there is no square: ${amber} amber pixels`)
      // It is said here, and then nothing says it a second time.
      must((await page.locator('.toast').count()) === 0, `it is said twice: ${await page.locator('.toast').allInnerTexts()}`)
      await page.evaluate(() => (location.hash = '#/open?path=Nowhere.md'))
      const said = page.locator('.toast', { hasText: 'Nowhere' })
      await said.waitFor()
      const [word, tools] = [await said.boundingBox(), await page.locator('.brain-tools').boundingBox()]
      must(word.y + word.height <= tools.y, `what is said lies over the buttons: it ends at ${word.y + word.height}, they start at ${tools.y}`)
      // Its light goes, and the square stays.
      await lightsOut(page)
      must(await hasSquare(), `the square went by itself: ${amber} amber pixels`)
      await shoot(page, 'suggested')
      await page.reload()
      await picture(page).waitFor()
      await bringToFront('Boat')
      await eventually(hasSquare, () => `there is no square after a reload: ${amber} amber pixels`)
      await showList(page)
      await page.getByRole('heading', { name: 'Waiting for you' }).waitFor()
      must(/Waiting for you.*Boat/.test(await listed(page)), `the list says ${await listed(page)}`)
      await showList(page, false)
      const { proposal } = await answer.json()
      const accepted = await changes('Ideas/Boat.md', (text) => `${text}\nWith a sail.\n`, {
        isApp: false,
        headers: { 'x-spacelink-proposal': proposal.id },
      })
      must(accepted.ok, `it could not be accepted: ${accepted.status} ${await accepted.text()}`)
      await eventually(async () => !(await hasSquare()), () => `the square stays: ${amber} amber pixels`, 40_000)
      await showList(page)
      must(!/Waiting for you/.test(await listed(page)), `the list says ${await listed(page)}`)
      await showList(page, false)
    })

    /* ---- a task, and why ------------------------------------------------------------------- */

    await step(at('an AI that holds a task says why it changes something, and the change has both'), async () => {
      const why = 'Mira said the rent went up'
      const program = memoryProgram()
      if (program) {
        app = await App.start(program, 'claude-code', { address: origin, token: TOKEN, access: 'full' })
        const claimed = app.knowsTasks ? await app.does('claim_task', { task: TASK }) : { ok: false, said: 'it knows no tasks' }
        must(claimed.ok || !process.env.SPACELINK_MCP_CMD, claimed.said)
        const saved = claimed.ok ? await app.does('edit_note', { path: 'Projects/Budget.md', old_text: 'Rent 900', new_text: 'Rent 950', why }) : claimed
        must(saved.ok || !process.env.SPACELINK_MCP_CMD, saved.said)
      }
      const newest = async () => (await history()).find(({ path }) => path === 'Projects/Budget.md')
      let isReal = (await newest()).why === why
      if (!isReal) {
        must(!process.env.SPACELINK_MCP_CMD, `the change has ${JSON.stringify(await newest())}`)
        console.log('  (no built program that says why: the AI is played by plain requests)')
        const until = `${new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 19)}Z`
        await mustChange(TASK, () => `---\ntype: task\nstatus: doing\nclaimed_by: Claude Code\nclaimed_until: ${until}\nclaim: c1234567a\n---\n# Sort the photos\n`)
        await mustChange('Projects/Budget.md', (text) => text.replace(/Rent \d+/, 'Rent 950'), {
          headers: { 'x-spacelink-why': encodeURIComponent(why), 'x-spacelink-task': encodeURIComponent(TASK) },
        })
      }
      const entry = await newest()
      must(entry.why === why && entry.task === TASK, `the change has ${JSON.stringify(entry)}`)
      await showList(page)
      await eventually(async () => /Claude Code took the task "Sort the photos"/.test(await listed(page)), async () => `the list says ${await listed(page)}`)
      await showList(page, false)
      return isReal ? 'by the program an AI app starts' : 'by requests'
    })

    /* ---- an answer ----------------------------------------------------------------------------- */

    await step(at('what is asked here is answered beside it, and each note the answer rests on lights up when its sentence comes'), async () => {
      model.always('answer', (request) => {
        const message = messageOf(request)
        if (message.includes(NOWHERE)) return JSON.stringify({ found: 'no', sentences: [], missing: 'Who owns it.' })
        const numberOf = (note) => Number(new RegExp(`^\\[(\\d+)\\] ${note}`, 'm').exec(message)?.[1] ?? must(false, `${note} did not reach the model`))
        const text = answer(says(ANSWERED[0], [numberOf('Projects/Plan'), 'The shop opens in May']), says(ANSWERED[1], [numberOf('Projects/Budget'), 'For the Plan']))
        const second = text.indexOf('{"sources"', text.indexOf('{"sources"') + 1)
        // Three events come before the first piece.
        return { text: [text.slice(0, second), text.slice(second)], hold: (nth) => waits[nth - 3]?.opened }
      })
      await putBeside(join(scratch, 'models.json'), settingsFor(model))
      const asker = await newDevice({ clock: true })
      await openBrain(asker)
      await switchTo(asker, 'Hold still', true)
      const kept = (await history()).length
      const lit = view(asker).getByRole('region', { name: 'Sources, lit in Neurons' })
      const numbered = async () => (await asker.locator('.brain-name.is-source').allInnerTexts()).map((one) => one.replace(/\s+/g, '')).sort()
      const listedThere = () => lit.locator('li button').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')))
      const shows = async (...wanted) => {
        await eventually(async () => JSON.stringify(await listedThere()) === JSON.stringify(wanted.map((one, at) => `Source ${at + 1}, ${one}`)), async () => `beside the picture it says ${await listedThere()}`)
        await eventually(async () => JSON.stringify(await numbered()) === JSON.stringify(wanted.map((one, at) => `${at + 1}${one}`)), async () => `in the picture it says ${await numbered()}`)
      }
      const nothingLit = (when) => eventually(async () => (await lit.count()) === 0 && (await numbered()).length === 0, async () => `${when} something is lit: ${await numbered()}`)
      const askHere = async (question) => {
        const field = view(asker).getByRole('searchbox', { name: 'Find a note, or ask' })
        await field.fill(question)
        await press(view(asker).getByRole('button', { name: 'Ask', exact: true }))
        await asker.locator('.ask').getByRole('heading', { name: question }).waitFor()
        if (isWide) must((await field.inputValue()) === '', 'the field still holds the question')
      }
      const said = (what) => asker.locator('.ask-spoken').filter({ hasText: what }).waitFor({ state: 'attached' })
      /** On a phone the answer is in front of the neurons. */
      const back = async () => {
        if (isWide) return
        await asker.locator('.ask-turn.is-open').getByRole('button', { name: 'Show in Neurons' }).tap()
        await picture(asker).waitFor()
      }

      let before = null
      /** The lights went out slowly, and what comes back is another sum of the same colours: a point here and there is rounded another way. */
      const isDark = async (when) => {
        let left
        await eventually(async () => (left = await difference(before, await photo(asker))).most <= 2, () => `${when} the picture is another one: ${JSON.stringify(left)}`, 30_000)
      }
      if (isWide) {
        waits = [gate(), gate()]
        const [first, second] = waits
        await askHere(ASKED)
        await model.until('answer')
        await asker.locator('.ask-turn').getByText(/^Claude is reading/).waitFor()
        await nothingLit('before a sentence came')
        // Only now, as the picture is narrower than it was.
        before = await lightsOut(asker)
        first.open()
        await asker.locator('.ask').getByText(ANSWERED[0]).waitFor()
        await shows('Plan')
        await eventually(async () => (await difference(before, await photo(asker))).most > 60, 'nothing lit up')
        second.open()
      } else {
        await askHere(ASKED)
      }
      await said('Answer: 2 sentences, 2 sources')
      await back()
      await shows('Plan', 'Budget')
      await shoot(asker, 'sources')
      const about = (await view(asker).textContent()).replace(/\s+/g, ' ')
      for (const one of [ASKED, ...ANSWERED]) must(!about.includes(one), `the picture knows ${JSON.stringify(one)}`)

      await press(lit.getByRole('button', { name: 'Put out the lights of the sources' }))
      await lit.waitFor({ state: 'detached' })
      await nothingLit('put out,')
      if (isWide) await isDark('put out,')
      waits = []
      await askHere(NOWHERE)
      await said('The notes do not say')
      if (isWide) {
        await nothingLit('though the notes do not say,')
        await isDark('though the notes do not say,')
      } else must((await asker.getByRole('button', { name: 'Show in Neurons' }).count()) === 0, 'there is something to show in Neurons')
      // Nobody else hears of it.
      must((await history()).length === kept, 'it is in the history')
      await asker.context().close()
    })

    /* ---- for everybody ------------------------------------------------------------------------ */

    await step(at('everything that can be pressed has a name, and the list has what the picture shows'), async () => {
      const look = async (what) => {
        const nameless = await view(page)
          .locator('button, a[href], input, select, summary, [tabindex="0"], [role="button"]')
          .evaluateAll((all) =>
            all
              .filter((one) => one.checkVisibility() && !(one.getAttribute('aria-label') || one.labels?.length || one.textContent.trim() || one.getAttribute('title')))
              .map((one) => one.outerHTML.slice(0, 120)),
          )
        must(nameless.length === 0, `${what}: no name: ${nameless}`)
        const twice = await page.evaluate(() => {
          const ids = [...document.querySelectorAll('[id]')].map(({ id }) => id)
          return ids.filter((id, index) => ids.indexOf(id) !== index)
        })
        must(twice.length === 0, `${what}: the same id twice: ${twice}`)
      }
      await look('the picture')
      const drawn = await view(page).locator('canvas').evaluateAll((all) => all.map((one) => one.getAttribute('aria-hidden') === 'true' || one.closest('[role="application"]') !== null))
      must(drawn.length > 0 && drawn.every(Boolean), 'a drawing nobody is told of')
      await showList(page)
      await look('the list')
      const text = await listed(page)
      for (const top of ['Projects', 'Ideas', 'Private', 'Memory']) must(text.includes(top), `the list has no ${top}: ${text}`)
      const headings = await list(page).getByRole('heading').allInnerTexts()
      must(headings.some((one) => /What happened/.test(one)) && headings.some((one) => /Folders/.test(one)), `the headings are ${headings}`)
      await showList(page, false)
    })

    await step(at('nothing stands out at the side, and everything is large enough to press'), async () => {
      const look = async (what) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        must(wide <= 0, `${what}: the page is ${wide}px wider than the screen`)
        const all = await page
          .locator('.brain :is(button, input, summary, [role="link"]), [role="menu"] [role^="menuitem"]')
          .evaluateAll((found) =>
            found
              .filter((one) => one.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
              .map((one) => {
                const { left, right, width: w, height: h } = one.getBoundingClientRect()
                // One of the row of people may be beyond the edge: the row is moved with a finger.
                const mustFit = one.closest('.brain-today') === null
                // A name in a sentence is as wide as it is.
                return { name: one.getAttribute('aria-label') || one.textContent || one.placeholder, left, right, mustFit, isName: one.matches('[role="link"]'), w: Math.round(w), h: Math.round(h) }
              }),
          )
        const out = all.filter(({ left, right, mustFit }) => mustFit && (left < 0 || right > width))
        must(out.length === 0, `${what}, outside: ${JSON.stringify(out)}`)
        if (!touch) return all.length
        const small = all.filter(({ w, h, isName }) => (w < 44 && !isName) || h < 44)
        must(small.length === 0, `${what}, too small: ${JSON.stringify(small)}`)
        return all.length
      }
      const counts = [await look('the picture')]
      await picture(page).focus()
      await page.keyboard.press('n')
      await page.getByRole('region', { name: 'Plan', exact: true }).waitFor()
      counts.push(await look('the card'))
      await page.keyboard.press('Escape')
      await press(button(page, 'What do the lights mean?'))
      await help(page).waitFor()
      counts.push(await look('the help'))
      await page.keyboard.press('Escape')
      await press(button(page, 'More choices'))
      await page.getByRole('menu').waitFor()
      counts.push(await look('the menu'))
      await page.keyboard.press('Escape')
      await page.getByRole('menu').waitFor({ state: 'detached' })
      await showList(page)
      for (const folder of await list(page).locator('summary').all()) await press(folder)
      must((await list(page).getByRole('link').count()) > Object.keys(NOTES).length, 'the list has no names to press')
      counts.push(await look('the list'))
      await shoot(page, 'list-open')
      await showList(page, false)
      return `${counts.join(', ')} things to press`
    })

    if (!isWide) return

    await step(at('in a page made four times as large nothing lies over what is to be pressed'), async () => {
      for (const [w, h] of [[320, 256], [320, 180]]) {
        const near = await newDevice({ viewport: { width: w, height: h } })
        await openBrain(near)
        const reached = async (target) => {
          await target.scrollIntoViewIfNeeded()
          const over = await target.evaluate((one) => {
            const { left, top, width, height } = one.getBoundingClientRect()
            const there = [0.15, 0.5, 0.85].map((part) => document.elementFromPoint(left + width * part, top + height / 2))
            return there.filter((what) => !one.contains(what)).map((what) => what?.closest('.brain > *')?.className ?? what?.className ?? 'nothing')
          })
          must(over.length === 0, `${w} x ${h}: over "${(await target.getAttribute('aria-label')) ?? (await target.innerText())}" lies ${over}`)
        }
        await view(near).getByRole('button', { name: 'More choices' }).press('Enter')
        await near.getByRole('menuitem', { name: 'Play today again' }).press('Enter')
        await reached(line(near).getByRole('button', { name: 'Stop' }))
        await line(near).getByRole('button', { name: 'Stop' }).click()
        await picture(near).focus()
        await near.keyboard.press('n')
        const card = near.getByRole('region', { name: 'Plan', exact: true })
        for (const label of ['Close', 'Open', 'Open to the side', 'Open in a new tab']) {
          const one = card.getByRole('button', { name: label, exact: true })
          if (await one.count()) await reached(one)
        }
        for (const one of await near.locator('.brain-tools button').all()) await reached(one)
        await shoot(near, `near-${h}`)
        await near.context().close()
      }
    })

    /* ---- how much it costs ----------------------------------------------------------------------- */

    await step(at('it is drawn less often when nobody touches it, and not at all in a hidden tab'), async () => {
      // Hundreds of pictures are drawn here, and small ones take less time.
      const quiet = await newDevice({ clock: true, viewport: { width: 640, height: 480 } })
      await openBrain(quiet)
      const drawn = () => quiet.evaluate(() => window.__drawn.length)
      const framesIn = async (ms) => {
        const before = await drawn()
        for (let left = ms; left > 0; left -= 25) {
          await quiet.clock.runFor(25)
          await quiet.evaluate(() => window.__allDrawn())
        }
        return (await drawn()) - before
      }
      await quiet.clock.runFor(2_000)
      await quiet.clock.pauseAt(new Date((await quiet.evaluate(() => Date.now())) + 1_000))
      const awake = await framesIn(2_000)
      await quiet.clock.runFor(90_000)
      const resting = await framesIn(5_000)
      must(resting > 0 && resting <= 42, `after 90 s it was drawn ${resting} times in 5 s`)
      // On a slow machine it is not often before either: a picture that is much work comes seldom.
      must(awake / 2 >= resting / 5 && (awake / 2 > resting / 5 || awake <= 8), `it was drawn ${awake} times in 2 s before, and ${resting} in 5 s after 90`)
      await turnAway(quiet, true)
      const hidden = await framesIn(5_000)
      must(hidden === 0, `hidden, it was drawn ${hidden} times`)
      await turnAway(quiet, false)
      must((await framesIn(5_000)) > 0, 'it did not go on')
      await quiet.context().close()
      return `${awake / 2} a second, ${resting / 5} after 90 s, ${hidden} hidden`
    })

    await step(at('for somebody who wants no motion it is drawn once and then only when something happens'), async () => {
      const calm = await newDevice({ reducedMotion: 'reduce', clock: true })
      await openBrain(calm)
      const before = await steady(calm)
      const frames = await drawnBy(calm)
      await calm.clock.runFor(10_000)
      const more = (await drawnBy(calm)) - frames
      must(more === 0, `it was drawn ${more} times for nothing`)
      must(!/Earlier/.test(await lineOf(calm)), 'what happened before was played')
      await mustChange('Ideas/Garden.md')
      await eventually(async () => (await difference(before, await photo(calm))).most > 60, 'nothing lit up')
      await calm.context().close()
    })

    await step(at('drawn by a graphics card a change is a light as well, and the picture comes back when the card was gone for a moment'), async () => {
      // Here the card may be the processor, and what takes too long is drawn in the simpler way: so it has few pictures to draw.
      const held = await newDevice({ card: true, clock: true, reducedMotion: 'reduce', viewport: { width: 1000, height: 560 } })
      await openBrain(held)
      const kind = () => picture(held).getAttribute('data-picture')
      must((await kind()) === 'card', `it is drawn as ${await kind()}`)
      const before = await lightsOut(held)
      const bare = await photoOf(held)
      await shoot(held, 'card')
      // One that is there: the network grows with every note that is made.
      await mustChange('Ideas/Garden.md')
      let lit = before
      await eventually(async () => (await difference(before, (lit = await photo(held)))).most > 60, 'nothing lit up')
      const seen = await difference(before, lit)
      await shoot(held, 'card-lit')
      let left
      await noLight(held)
      await eventually(async () => (left = await difference(bare, await photoOf(held))).most === 0, () => `the light stays: ${JSON.stringify(left)}`, 30_000)
      const kinds = await held.evaluate(() => [...window.__kinds])
      must((await kind()) === 'card' && kinds.includes('WebGL2RenderingContext'), `it became ${await kind()}, drawn with ${kinds}`)
      await view(held).locator('canvas').first().evaluate((canvas) => {
        const card = canvas.getContext('webgl2').getExtension('WEBGL_lose_context')
        window.__card = new Promise((done) => {
          canvas.addEventListener('webglcontextrestored', () => done(true), { once: true })
          canvas.addEventListener('webglcontextlost', () => setTimeout(() => card.restoreContext(), 300), { once: true })
        })
        card.loseContext()
      })
      must(await held.evaluate(() => window.__card), 'the card did not come back')
      await eventually(async () => (left = await difference(bare, await photoOf(held))).most === 0 && (await kind()) === 'card', () => `it did not come back: ${JSON.stringify(left)}`, 30_000)
      await held.context().close()
      return `${seen.changed} points lit`
    })

    await step(at('without a graphics card it is there as well, and shows the same'), async () => {
      const plain = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: [...ARGS, '--disable-3d-apis'] })
      try {
        const flat = await newDevice({ on: plain })
        await openBrain(flat)
        const kinds = await flat.evaluate(() => [...window.__kinds])
        must(kinds.length === 1 && kinds[0] === 'CanvasRenderingContext2D' && (await picture(flat).getAttribute('data-picture')) === 'flat', `it was drawn with ${kinds}`)
        must((await picture(flat).getAttribute('aria-label')) === (await picture(page).getAttribute('aria-label')), 'it has other numbers')
        await switchTo(flat, 'Hold still', true)
        const before = await lightsOut(flat)
        await shoot(flat, 'flat')
        await mustChange('Projects/Team.md')
        await eventually(async () => (await difference(before, await photo(flat))).most > 60, 'nothing lit up')
        await picture(flat).focus()
        await flat.keyboard.press('n')
        await flat.keyboard.press('Enter')
        await isActive(flat, 'Plan')
      } finally {
        await plain.close()
      }
    })

    /** Two more apps, as what one app does without a pause is one line, also with what it did just before. */
    const by = (id, who) => ({ headers: { 'x-spacelink-actor': id, 'x-spacelink-actor-name': who } })

    await step(at('more than forty in a second are said in one line, and none of them is left out of it'), async () => {
      let next = 0
      const one = async () => {
        while (next < MANY) await mustChange(`Import/Scan ${next++}.md`, () => 'From the scanner.\n', by('gemini-cli', 'Gemini'))
      }
      await Promise.all(Array.from({ length: 16 }, one))
      await showList(page)
      let found
      await eventually(async () => (found = counted(await happened(page), 'Gemini created')).notes === MANY, () => `${MANY} were made, and the list says ${JSON.stringify(found)}`)
      return `${found.lines} lines for ${found.notes} notes`
    })

    await step(at('and as many one after another as well: they do not fill the list, and none of them is left out'), async () => {
      const had = (await happened(page)).length
      for (let index = 0; index < MANY; index += 1) await mustChange(`Import/Scan ${index}.md`, undefined, by('codex', 'Codex'))
      let found
      await eventually(async () => (found = counted(await happened(page), 'Codex changed')).notes === MANY, () => `${MANY} were changed, and the list says ${JSON.stringify(found)}`)
      must(found.lines <= 3, `it takes ${found.lines} lines`)
      const more = (await happened(page)).length - had
      must(more === found.lines, `the list has ${more} more lines, and ${found.lines} are about these`)
      await showList(page, false)
      return `${found.lines} lines for ${found.notes} notes`
    })
  } finally {
    await app?.stop()
    for (const context of contexts) await context.close().catch(() => {})
    server?.stdin.end()
    server?.kill()
    await model.close()
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

/** Ten thousand notes, and a thousand things that happen to them. */
async function crowd(browser) {
  console.log('== 45. neurons — 10,000 notes ==')
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-brain-many-e2e-'))
  const folder = join(scratch, 'Notes')
  const pathOf = (index) => `Folder ${index % 40}/Note ${index}.md`
  let server
  let context
  try {
    for (let index = 0; index < 40; index += 1) await mkdir(join(folder, `Folder ${index}`), { recursive: true })
    for (let from = 0; from < 10_000; from += 500) {
      await Promise.all(
        Array.from({ length: 500 }, (_, index) => {
          const own = from + index
          return writeFile(join(folder, pathOf(own)), `# Note ${own}\n\nSee [[Note ${(own * 7) % 10_000}]] and [[Note ${Math.floor(own / 10)}]].\n`)
        }),
      )
    }
    server = spawnServer(['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', '0', '--dist', DIST, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark', timezoneId: ZONE })
    context.setDefaultTimeout(120_000)
    await context.addInitScript(countFrames)
    const page = await context.newPage()
    page.on('pageerror', (error) => problems.push(`[many] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error' && !/GL Driver Message/.test(message.text())) problems.push(`[many] CONSOLE: ${message.text()}`)
    })
    const picture = page.getByRole('application', { name: /^Neurons: / })

    await step('many: the network of 10,000 notes opens', async () => {
      await page.goto(origin)
      const first = page.getByRole('dialog', { name: 'Open the notes on this server' })
      await first.getByRole('radio', { name: 'Access token' }).click()
      await first.getByLabel('Access token').fill(TOKEN)
      await first.getByLabel('Access token').press('Enter')
      await page.locator('.statusbar', { hasText: /10,?000 notes/ }).waitFor()
      const start = Date.now()
      await page.keyboard.press('Control+Shift+P')
      await page.locator('.palette [role="combobox"]').fill('Open neurons')
      await page.getByRole('option', { name: 'Open neurons' }).first().click()
      await page.getByRole('application', { name: /^Neurons: 10,?000 notes/ }).waitFor()
      await page.waitForFunction(() => window.__drawn.length > 0)
      const took = Date.now() - start
      await page.locator('.brain').getByRole('button', { name: 'What do the lights mean?' }).press('Enter')
      await page.keyboard.press('Escape')
      if (SHOTS) {
        // Until its arms have grown.
        await page.waitForTimeout(4_000)
        await page.screenshot({ path: join(SHOTS, 'brain-many.png') })
      }
      return `there after ${took} ms, ${await picture.getAttribute('aria-label')}`
    })

    let from = 0
    await step('many: a thousand things happen, and it goes on', async () => {
      const headers = {
        authorization: `Bearer ${TOKEN}`,
        'x-spacelink-client': 'assistant',
        'x-spacelink-actor': 'claude-code',
        'x-spacelink-actor-name': 'Claude%20Code',
        'x-spacelink-session': 'many',
      }
      from = await page.evaluate(() => window.__drawn.length)
      let next = 0
      const one = async () => {
        while (next < 1_000) {
          const index = next++
          const answer = await fetch(`${origin}/api/file?path=${encodeURIComponent(pathOf(index))}`, { method: 'PUT', headers, body: `# Note ${index}\n\nChanged. See [[Note ${index + 1}]].\n` })
          must(answer.ok, `the server answered ${answer.status}`)
        }
      }
      await Promise.all(Array.from({ length: 16 }, one))
      await page.waitForFunction((seen) => window.__drawn.length > seen + 5, from)
    })

    await step('many: all of them arrive, and the list says so', async () => {
      const start = Date.now()
      await page.locator('.brain').getByRole('button', { name: 'Show as a list' }).click({ timeout: 170_000 })
      // However long the app was busy with them.
      const deadline = Date.now() + 170_000
      let found
      while ((found = counted(await happened(page), 'Claude Code changed')).notes !== 1_000) {
        must(Date.now() < deadline, `1000 notes were changed, and the list says ${JSON.stringify(found)}: ${(await happened(page)).slice(0, 5)}`)
        await new Promise((done) => setTimeout(done, 200))
      }
      const times = await page.evaluate((start) => window.__drawn.slice(start).map((time, index, all) => (index === 0 ? 0 : time - all[index - 1])).slice(1), from)
      times.sort((a, b) => a - b)
      const part = (share) => `${times[Math.floor((times.length - 1) * share)]?.toFixed(0)} ms`
      return `after ${Math.round((Date.now() - start) / 1000)} s more; ${times.length} frames, half of them within ${part(0.5)}, 95 of 100 within ${part(0.95)}, the longest ${part(1)}`
    })
  } finally {
    await context?.close().catch(() => {})
    server?.stdin.end()
    server?.kill()
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false, theme: 'dark' })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true, theme: 'light' })
  await crowd(browser)
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'neurons') > 0 ? 1 : 0
