/**
 * Ask your notes, from a server without a model to one that answers, and to one
 * that is gone.
 *
 * The model is made up (`server/testing/modelUnderTest.mjs`) and lies on
 * purpose: `SPACELINK_MODELS_AT` sends the server to it. So three things can be
 * held against each other: what stands in the notes, what the model wrote, and
 * what the page shows of it. What reached the model is kept to the last letter,
 * and so are the requests of the page: nothing may leave before somebody asks,
 * and never a word of the folder that is hidden from AI apps.
 *
 * `Work` is another matter: it may be sent, but Rina is not to read it. So an
 * answer that quotes it is not for everybody, and is not saved with one press.
 *
 * The whole of it runs twice, on a desktop, where it is done by keyboard, and on
 * a screen as wide as a phone. `08-sync-server.mjs` says why the server picks
 * its own port.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { messageOf } from '../server/testing/askUnderTest.mjs'
import { answer, gate, says, startModel } from '../server/testing/modelUnderTest.mjs'
import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
/** Where to leave pictures of what is on the screen, for somebody to look at. */
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')
/** A key nobody ever had, with something in it to look for. */
const KEY = 'made-up-key-for-the-browser-Qx71Zv'

const NOTES = {
  'Projects/Nusa/Decisions.md': [
    '# Decisions', '', 'What was agreed for the cash register.', '',
    '## Language of the server', '', 'We chose Rust for the server on 12 March 2025, because it needs little memory.', '',
    '## Hosting', '', 'The server runs at Hetzner, on the small machine.', '',
  ].join('\n'),
  'Projects/Nusa/Hosting 2026.md': '---\ndate: 2026-06-02\n---\n# Hosting 2026\n\nSince 1 June 2026 the server runs at Biznet in Jakarta.\n',
  'Work/Budget.md': '# Budget\n\nThe server costs 350 a month.\n',
  'Ideas/Garden.md': '# Garden\n\nTomatoes go out in May.\n',
  'Private/Diary.md': '# Diary\n\nThe okapi says the server is too expensive, and Rust was a mistake.\n',
}
/** Words that are nowhere but in the folder that is hidden from AI apps. */
const HIDDEN = /private|diary|okapi|mistake/i

const RUST = 'Why did we choose Rust for the server?'
const LAUNCH = 'When does the server go live?'
const SLOW = 'Where does the server run?'
const COST = 'What does the server cost?'
/** What an app one has is asked: from the notes, and with the sources. */
const TO_AN_APP = `${RUST} - Answer from my SpaceLink notes: use the tool recall with cite, put the source beside each sentence, and say so when the notes do not say.`
/** What the model writes that stands in no note. */
const LIE = 'Everybody in the team already knew Rust.'

/** The number a passage of this note has in what reached the model. */
const numberIn = (message, note) => Number(new RegExp(`^\\[(\\d+)\\] ${note.replaceAll('.', '\\.')}`, 'm').exec(message)?.[1] ?? must(false, `${note} did not reach the model: ${message.slice(0, 400)}`))
const REPLIES = {
  [RUST]: (message) => {
    const decisions = numberIn(message, 'Projects/Nusa/Decisions.md')
    return answer(
      says('Rust was chosen on 12 March 2025.', [decisions, 'We chose Rust for the server on 12 March 2025']),
      says(LIE, [decisions, 'the whole team knew Rust already']),
      says('It needs little memory.', [decisions, 'because it needs little memory']),
    )
  },
  [LAUNCH]: () => JSON.stringify({ found: 'no', sentences: [], missing: 'When the server goes live.' }),
  [SLOW]: (message) =>
    answer(
      says('It runs at Biznet in Jakarta.', [numberIn(message, 'Projects/Nusa/Hosting 2026.md'), 'Since 1 June 2026 the server runs at Biznet in Jakarta']),
      says('Before that it ran at Hetzner.', [numberIn(message, 'Projects/Nusa/Decisions.md'), 'The server runs at Hetzner']),
    ),
  [COST]: (message) => answer(says('It costs 350 a month.', [numberIn(message, 'Work/Budget.md'), 'The server costs 350 a month'])),
}
const questionIn = (message) => /^Question: (.*)$/m.exec(message)?.[1] ?? must(false, 'no question reached the model')

const problems = []

/* ------------------------------------------------------------- in the page */

/**
 * What is wrong for somebody who does not see the page, or sees it badly: a
 * button without a name, a name that leads nowhere, text that hardly stands out
 * from what is behind it, and on a phone something too small for a finger.
 */
function faultsIn([selector, isTouch]) {
  const faults = []
  const root = document.querySelector(selector)
  if (!root) return [`there is no ${selector}`]
  const isSeen = (element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && element.getClientRects().length > 0
  const nameOf = (element) => {
    const by = element.getAttribute('aria-labelledby')?.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
    return (by ?? element.getAttribute('aria-label') ?? element.innerText ?? '').trim()
  }
  const about = (element) => `<${element.localName} class="${element.className}"> ${JSON.stringify(nameOf(element).slice(0, 40))}`

  for (const element of root.querySelectorAll('button, a, input, textarea, select, [role="button"]')) {
    if (!isSeen(element)) continue
    if (!nameOf(element) && !element.labels?.length) faults.push(`no name: ${about(element)}`)
    if (element.localName === 'a' && !element.getAttribute('href')) faults.push(`a link to nowhere: ${about(element)}`)
    if (!isTouch) continue
    // One in the middle of a line cannot be as high as a finger without parting the lines.
    const least = element.matches('.ask-number, .ask-link') ? 23.5 : 43.5
    // A tick is set by pressing the words beside it as well.
    const target = element.closest('label') ?? element
    const { left, top, width, height } = target.getBoundingClientRect()
    const [x, y] = [left + width / 2, top + height / 2]
    if (height >= least || x < 0 || y - least / 2 < 0 || y + least / 2 > window.innerHeight) continue
    const reached = [y - least / 2 + 1, y + least / 2 - 1].every((at) => target.contains(document.elementFromPoint(x, at)))
    if (!reached) faults.push(`${Math.round(height)}px high: ${about(element)}`)
  }
  for (const element of root.querySelectorAll('[aria-describedby], [aria-labelledby], [aria-controls]')) {
    for (const what of ['aria-describedby', 'aria-labelledby', 'aria-controls']) {
      for (const id of element.getAttribute(what)?.split(/\s+/) ?? []) if (!document.getElementById(id)) faults.push(`${what}="${id}" is nowhere: ${about(element)}`)
    }
  }
  const ids = [...document.querySelectorAll('[id]')].map(({ id }) => id)
  for (const id of new Set(ids.filter((one, at) => ids.indexOf(one) !== at))) faults.push(`two with the id "${id}"`)

  /* ---- text against what is behind it ---- */
  const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
  /** Any colour CSS can say, as the screen shows it on another one. */
  const over = (colour, [r, g, b]) => {
    pen.fillStyle = `rgb(${r} ${g} ${b})`
    pen.fillRect(0, 0, 1, 1)
    pen.fillStyle = colour
    pen.fillRect(0, 0, 1, 1)
    return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3)
  }
  const light = (colour) => {
    const [r, g, b] = colour.map((part) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const behind = (element) => {
    const all = []
    for (let one = element; one; one = one.parentElement) all.unshift(getComputedStyle(one).backgroundColor)
    return all.reduce((colour, next) => over(next, colour), [255, 255, 255])
  }
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const seen = new Set()
  while (texts.nextNode()) {
    const element = texts.currentNode.parentElement
    if (texts.currentNode.data.trim() === '' || seen.has(element) || !isSeen(element) || element.closest('.ask-spoken, [aria-disabled="true"], :disabled')) continue
    seen.add(element)
    const style = getComputedStyle(element)
    const back = behind(element)
    const [one, other] = [light(over(style.color, back)), light(back)].sort((a, b) => b - a)
    const isBig = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700)
    const ratio = (one + 0.05) / (other + 0.05)
    if (ratio < (isBig ? 3 : 4.5)) faults.push(`contrast ${ratio.toFixed(2)}: ${about(element)}`)
  }
  return [...new Set(faults)]
}

/** What moves in a part of the page, though somebody asked that nothing does. */
const movingIn = (selector) =>
  document
    .getAnimations()
    .filter(({ playState, effect }) => playState === 'running' && effect?.target?.closest?.(selector) && effect.getComputedTiming().duration > 1)
    .map(({ animationName, transitionProperty, effect }) => `${animationName ?? transitionProperty} of ${effect.target.className}`)

/* ----------------------------------------------------------------- the walk */

async function walk(browser, { name, width, height, touch, theme }) {
  console.log(`== 41. ask your notes — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-ask-e2e-'))
  const folder = join(scratch, 'Notes')
  const settingsFile = join(scratch, 'models.json')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  const isThere = (path) => stat(path).then(() => true, () => false)
  const model = await startModel()
  model.keys.claude = KEY
  /** The next answer stops after its first sentence until this is opened. */
  let halfway = null
  model.always('answer', (request) => {
    const message = messageOf(request)
    const question = questionIn(message)
    const reply = REPLIES[question]
    // What a new connection is tried with asks for a word that stands in its one passage.
    if (!reply) return answer(says('It is there.', [1, /The word is \w+/.exec(message)?.[0] ?? 'nothing']))
    const text = reply(message)
    if (!halfway) return text
    const { opened } = halfway
    halfway = null
    const half = text.indexOf('{"sources"', text.indexOf('{"sources"') + 1)
    // Three events come before the first piece, so this is the second.
    return { text: [text.slice(0, half), text.slice(half)], hold: (nth) => (nth === 4 ? opened : undefined) }
  })
  const contexts = []
  let server

  try {
    for (const [path, text] of Object.entries(NOTES)) {
      await mkdir(dirname(join(folder, path)), { recursive: true })
      await writeFile(join(folder, path), text)
    }
    const keyFor = async (...args) => {
      const { code, out, err } = await runCli([...where, '--vault', folder, ...args])
      must(code === 0, `${args.join(' ')} exited with ${code}: ${err}`)
      return /\bslk_[\w-]{43}(?![\w-])/.exec(out)?.[0] ?? must(false, `no key in ${JSON.stringify(out)}`)
    }
    await keyFor('--add-ai', 'Robot', '--access', 'read', '--access', 'Private=none')
    const rinasKey = await keyFor('--add-person', 'Rina', '--access', 'write', '--access', 'Work=none')

    server = spawnServer(['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, HOME: scratch, USERPROFILE: scratch, SPACELINK_MODELS_AT: model.url },
    })
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    const asOwner = (method, path, body) =>
      fetch(origin + path, { method, headers: { authorization: `Bearer ${TOKEN}` }, ...(body ? { body: JSON.stringify(body) } : {}) })

    /** Somebody at a screen of their own. `asked` is what their page asked the server about models, `told` all it was answered. */
    const device = async () => {
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: theme,
        hasTouch: touch,
        isMobile: touch,
        permissions: ['clipboard-read', 'clipboard-write'],
      })
      contexts.push(context)
      context.setDefaultTimeout(15_000)
      const page = await context.newPage()
      const one = { page, asked: [], told: [], /** Errors that belong to a step. */ expected: null }
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error' && !one.expected?.test(message.text())) problems.push(`[${name}] CONSOLE: ${message.text()}`)
      })
      page.on('request', (request) => {
        const url = request.url()
        if (url.startsWith(`${origin}/api/models`)) one.asked.push({ what: `${request.method()} ${url.slice(origin.length)}`, body: request.postData() ?? '' })
        else if (!url.startsWith(origin) && /^https?:/.test(url)) problems.push(`[${name}] the page asked ${url}`)
      })
      page.on('response', (response) => {
        const url = response.url()
        if (response.status() >= 400) problems.push(`[${name}] HTTP ${response.status()} ${url}`)
        if (!url.startsWith(`${origin}/api/`) || url.includes('/api/events')) return
        const givenUp = new Promise((done) => setTimeout(done, 10_000, ''))
        one.told.push(Promise.race([response.text().catch(() => ''), givenUp]).then((text) => `${url}\n${text}`))
      })
      await page.goto(origin, { waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      return one
    }

    /** What a screen is asked for and shows, whoever sits at it. */
    const handsOn = ({ page, asked }) => {
      const press = (button) => (touch ? button.tap() : button.click())
      const eventually = async (check, what) => {
        const deadline = Date.now() + 15_000
        while (!(await check())) {
          must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
          await page.waitForTimeout(50)
        }
      }
      const field = page.getByLabel('Your question')
      const turn = page.locator('.ask-turn.is-open')
      const spoken = page.locator('.ask-spoken')
      const goesTo = page.locator('.ask-where')
      const dialog = page.getByRole('dialog')
      const run = async (label) => {
        await page.keyboard.press('Control+Shift+P')
        const typed = page.locator('.palette-input, .command-palette input').first()
        await typed.waitFor()
        await typed.fill(label)
        await press(page.getByRole('option', { name: label }).first())
      }
      return {
        press,
        eventually,
        field,
        turn,
        spoken,
        goesTo,
        dialog,
        run,
        sentences: turn.locator('.ask-sentence'),
        numbers: turn.locator('.ask-number'),
        sources: turn.locator('.ask-source'),
        connect: async (token) => {
          await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
          await page.locator('.vault-picker-option[data-choice="remote"]').click()
          await page.getByLabel('Server address').fill(origin)
          await page.getByRole('radio', { name: 'Access token' }).click()
          await page.getByLabel('Access token').fill(token)
          await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
          await page.locator('.vault-picker').waitFor({ state: 'detached' })
        },
        /** To the tab, by the key or with a finger. */
        open: async () => {
          if (touch) {
            const bar = page.locator('.ribbon')
            const button = bar.getByRole('button', { name: 'Ask your notes', exact: true })
            if ((await button.count()) > 0) await button.tap()
            else {
              await bar.getByRole('button', { name: /^More/ }).tap()
              await page.getByRole('menuitem', { name: 'Ask your notes' }).tap()
            }
          } else {
            await page.keyboard.press('Control+j')
          }
          await field.waitFor()
          await eventually(() => field.evaluate((one) => one === document.activeElement), 'the cursor is not in the field')
        },
        /** Ask, and wait until it is over, or until it says something else. */
        ask: async (question, until = /^(Answer|The notes do not say|\d+ passages?$|Nothing in)/) => {
          // The same can be asked twice, and what is there already is no answer to it.
          await turn.evaluateAll((all) => all.forEach((one) => one.setAttribute('data-before', '')))
          await field.fill(question)
          if (touch) await page.getByRole('button', { name: 'Ask', exact: true }).tap()
          else await page.keyboard.press('Enter')
          await page.locator('.ask-turn.is-open:not([data-before])').getByRole('heading', { name: question }).waitFor()
          await eventually(async () => until.test(await spoken.innerText()), async () => `it says ${JSON.stringify(await spoken.innerText())}`)
        },
        menu: async (label) => {
          await press(page.locator('.ask-head').getByRole('button', { name: 'More choices' }))
          const menu = page.getByRole('menu', { name: 'Ask your notes' })
          const isSwitch = label === 'Passages only'
          await press(menu.getByRole(isSwitch ? 'menuitemcheckbox' : 'menuitem', { name: label }))
          // A switch leaves it open, so that one sees what it does.
          if (isSwitch) await page.keyboard.press('Escape')
          await menu.waitFor({ state: 'detached' })
        },
        settings: async () => {
          await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-settings')))
          const section = page.getByRole('region', { name: 'AI models' })
          await section.waitFor()
          return section
        },
        /** The questions that went to the server. */
        questions: () => asked.filter(({ what }) => what === 'POST /api/models/ask').map(({ body }) => JSON.parse(body)),
        fits: async (what) => {
          const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
          must(wide <= 0, `the page is ${wide}px wider than the screen, with ${what}`)
        },
        faultless: async (what, selector = '.ask') => {
          for (const scheme of ['light', 'dark']) {
            await page.emulateMedia({ colorScheme: scheme })
            // Colours change over a moment.
            await page.evaluate(() => Promise.all(document.getAnimations().map((one) => one.finished.catch(() => {}))))
            const faults = await page.evaluate(faultsIn, [selector, touch])
            must(faults.length === 0, `${what}, ${scheme}: ${faults.join('; ')}`)
            if (SHOTS) await page.screenshot({ path: join(SHOTS, `ask-${name}-${what.replaceAll(' ', '-')}-${scheme}.png`) })
          }
          await page.emulateMedia({ colorScheme: theme })
        },
      }
    }

    const owner = await device()
    const { page } = owner
    const hands = handsOn(owner)
    const { press, eventually, field, turn, spoken, goesTo, dialog, sentences, numbers, sources, open, ask } = hands

    /* ---- nobody to ask ------------------------------------------------------- */

    await step(at('without a server the notes on the device are searched, and nothing is sent'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="demo"]').click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await open()
      await goesTo.getByText('Nothing is sent. Only your notes are searched.').waitFor()
      must((await goesTo.getByRole('button').count()) === 0, 'a model is offered where none can be')
      await ask('How do I link one note to another?', /^\d+ passages?$/)
      await turn.getByRole('heading', { name: 'What your notes hold about this' }).waitFor()
      must((await sources.count()) >= 1, 'nothing was found')
      await hands.fits('what was found')
      must(owner.asked.length === 0 && model.requests.length === 0, 'somebody was asked')
    })

    await step(at('with no model the passages are there, and the question can go to an app one has'), async () => {
      await hands.connect(TOKEN)
      await open()
      await goesTo.getByText('Nothing is sent. Only your notes are searched.').waitFor()
      await goesTo.getByRole('button', { name: 'Connect a model…' }).waitFor()
      await ask(RUST, /^\d+ passages?$/)
      const first = sources.filter({ hasText: 'Decisions' }).first()
      if (touch) await first.locator('.ask-source-name').tap()
      await first.getByText('We chose Rust for the server on 12 March 2025').waitFor()
      must((await first.locator('mark').count()) >= 1, 'nothing in it is marked')
      const others = turn.getByRole('region', { name: 'Other ways to an answer' })
      if (touch) {
        must((await others.getByRole('link').count()) === 0, 'a program is offered that no phone has')
      } else {
        const claude = decodeURIComponent(await others.getByRole('link', { name: 'Ask Claude' }).getAttribute('href'))
        // The question and what to do with it, and no passage.
        must(claude === `claude://claude.ai/new?q=${TO_AN_APP}`, `the link is ${claude}`)
      }
      await press(others.getByRole('button', { name: 'Copy the question' }))
      await page.getByText('Copied.').waitFor()
      const copied = await page.evaluate(() => navigator.clipboard.readText())
      must(copied === TO_AN_APP, `it copied ${copied}`)
      must(hands.questions().length === 0 && model.requests.length === 0, 'somebody was asked')
      await hands.faultless('passages alone')
    })

    /* ---- a model is connected -------------------------------------------------- */

    let section
    await step(at('the owner connects a model, and reads first what is sent and what never is'), async () => {
      await press(goesTo.getByRole('button', { name: 'Connect a model…' }))
      section = page.getByRole('region', { name: 'AI models' })
      await section.waitFor()
      await press(section.getByRole('button', { name: /^Connect a model/ }))
      await press(page.getByRole('button', { name: /^Claude/ }).or(page.getByRole('radio', { name: /^Claude/ })).first())
      const secret = page.locator('input[type="password"]')
      must((await secret.getAttribute('autocomplete')) === 'off', 'a browser may keep the key')
      await secret.fill(KEY)
      await press(page.getByRole('button', { name: 'Connect', exact: true }))
      await eventually(() => isThere(settingsFile), 'nothing was kept')
      must(model.asked('answer').length === 0, 'something was sent before it was turned on')
      // What is said before the button that turns it on.
      await section.getByText(/this server sends Anthropic the question and up to 12 passages/).waitFor()
      await section.getByRole('list', { name: 'Not sent, because it is hidden from AI apps:' }).getByText('Private', { exact: true }).waitFor()
      must(await section.getByRole('checkbox', { name: 'Never send these' }).isChecked(), 'the hidden folder would be sent')
      await hands.fits('what is sent')
      await hands.faultless('what is sent', '.model-settings')
      await press(section.getByRole('button', { name: 'Turn on', exact: true }))
      await eventually(async () => JSON.parse(await readFile(settingsFile, 'utf8')).uses.answer?.model === 'claude-opus-5-6', 'it is not on')
      must(!(await page.content()).includes(KEY), 'the key is in the page')
      must((await page.locator('input[type="password"]').count()) === 0 || (await page.locator('input[type="password"]').inputValue()) === '', 'the field still holds the key')
    })

    await step(at('it can be tried, which sends no note'), async () => {
      await press(section.getByRole('button', { name: 'Try it' }))
      await section.getByText(/^It works\. It took /).waitFor()
      await hands.faultless('the settings', '.model-settings')
      must(!Object.keys(NOTES).some((path) => model.everything().includes(path)), 'a note was sent')
    })

    await step(at('a folder is put on the list of those that are never sent, however long its name'), async () => {
      const long = 'Projects/Nusa/Health and family, older papers 2019'
      await press(section.getByRole('button', { name: 'Add a folder…' }))
      await section.getByRole('combobox', { name: 'Folder' }).fill(long)
      await press(section.getByRole('button', { name: 'Add', exact: true }))
      // A name one mistyped looks the same.
      await section.getByText(`There is no "${long}" in this vault now, so nothing is held back for that name.`).waitFor()
      const off = section.getByRole('button', { name: `Take "${long}" off this list` })
      await off.scrollIntoViewIfNeeded()
      const room = await page.locator('.modal-body').evaluate((body) => body.scrollWidth - body.clientWidth)
      const { x, width: wide } = await off.boundingBox()
      must(room <= 0 && x >= 0 && x + wide <= width, `the settings slide ${room} px sideways, and the button ends at ${x + wide} of ${width}`)
      await press(off)
      await off.waitFor({ state: 'detached' })
      await eventually(() => page.evaluate(() => document.activeElement?.textContent.trim() === 'Add a folder…'), 'the keyboard is nowhere')
      must(JSON.parse(await readFile(settingsFile, 'utf8')).keep.length === 0, 'it is still on the list')
      await page.keyboard.press('Escape')
      await section.waitFor({ state: 'detached' })
    })

    /* ---- an answer --------------------------------------------------------------- */

    await step(at('an answer comes, and each of its sentences leads to the line of a note'), async () => {
      await open()
      // One was asked in this conversation already. It stayed at home then, and is not sent now.
      await goesTo.getByText('Goes to Anthropic: your question and up to 12 passages.', { exact: true }).waitFor()
      await ask(RUST)
      must((await spoken.innerText()) === 'Answer: 2 sentences, 1 source', `it says ${await spoken.innerText()}`)
      const said = (await sentences.allInnerTexts()).map((one) => one.replace(/\s*\d+\s*$/, '').trim())
      must(JSON.stringify(said) === JSON.stringify(['Rust was chosen on 12 March 2025.', 'It needs little memory.']), `it says ${JSON.stringify(said)}`)
      const first = numbers.first()
      must((await first.getAttribute('aria-label')) === 'Source 1, Decisions, line 7', `a number is called ${await first.getAttribute('aria-label')}`)
      if (touch) {
        await first.tap()
        await sources.first().locator('mark').first().waitFor()
        await press(sources.first().getByRole('button', { name: 'Open the note' }))
      } else {
        // Nothing but the keyboard, from the field to the line of the note.
        for (let nth = 0; nth < 40 && !(await first.evaluate((one) => one === document.activeElement)); nth += 1) await page.keyboard.press('Shift+Tab')
        must(await first.evaluate((one) => one === document.activeElement), 'the number is not reached with the keyboard')
        await page.keyboard.press('Enter')
        await eventually(() => page.evaluate(() => document.activeElement?.classList.contains('ask-source-name')), 'the source does not have the focus')
        await page.keyboard.press('Escape')
        must(await first.evaluate((one) => one === document.activeElement), 'Escape does not lead back to the sentence')
        await page.keyboard.press('Enter')
        await eventually(() => page.evaluate(() => document.activeElement?.classList.contains('ask-source-name')), 'the source does not have the focus')
        await page.keyboard.press('Enter')
      }
      await page.locator('.tab.is-active .tab-title', { hasText: 'Decisions' }).first().waitFor()
      const line = page.locator('.cm-activeLine').first()
      await eventually(async () => (await line.innerText()).startsWith('We chose Rust for the server'), async () => `the cursor is in ${JSON.stringify(await line.innerText())}`)
      // The conversation is where it was.
      await open()
      must((await sentences.count()) === 2, 'the answer is gone')
    })

    await step(at('what reached the model is the question and passages, and nothing of the hidden folder'), async () => {
      const [last] = model.asked('answer').slice(-1)
      const message = messageOf(last)
      must(questionIn(message) === RUST && message.includes('We chose Rust for the server on 12 March 2025'), `it was sent ${message.slice(0, 300)}`)
      must(!message.includes(`- ${RUST}`), 'a question went along that was asked when nothing was sent')
      must(!HIDDEN.test(model.everything()), `the model was sent ${HIDDEN.exec(model.everything())?.[0]}`)
      must(!model.everything().includes(TOKEN) && !model.everything().includes(scratch), 'something of the server was sent')
      await turn.getByText('1 was not sent: it is in a folder the owner keeps here.').waitFor()
      // The page sends places, never text.
      const [asked] = hands.questions().slice(-1)
      must(asked.passages.every((one) => Object.keys(one).sort().join() === 'from,hash,path,to'), `the page sent ${JSON.stringify(asked.passages[0])}`)
    })

    await step(at('a sentence no note holds is left out, and shown only to who asks for it'), async () => {
      const left = turn.locator('.ask-left')
      await left.getByText('1 sentence was left out, because the notes do not hold what it rests on.').waitFor()
      must(!(await turn.innerText()).includes(LIE), 'it is there without a word')
      await press(left.getByRole('button', { name: 'Show it' }))
      await left.getByRole('region', { name: 'Not from your notes' }).getByText(LIE).waitFor()
      must(!(await turn.locator('.ask-answer').innerText()).includes(LIE), 'it stands among the others')
      await hands.faultless('an answer')
      await hands.fits('an answer')
      await press(left.getByRole('button', { name: 'Hide it' }))
    })

    await step(at('when the notes do not say, it says so, and shows what comes closest'), async () => {
      await ask(LAUNCH)
      must((await spoken.innerText()) === 'The notes do not say', `it says ${await spoken.innerText()}`)
      await turn.getByText('The notes do not say: When the server goes live.').waitFor()
      await turn.getByRole('heading', { name: 'The closest passages' }).waitFor()
      must((await sentences.count()) === 0 && (await sources.count()) > 0, 'there is an answer, or no passage')
      // The question before goes along, and no answer ever does.
      const message = messageOf(model.asked('answer').at(-1))
      must(message.includes(`- ${RUST}`) && !message.includes('Rust was chosen on'), 'an answer went back to the model, or the question before it did not')
      await page.locator('.ask-turn.is-past').last().getByRole('heading', { name: RUST }).waitFor()
      await hands.faultless('no answer')
    })

    await step(at('an answer is stopped, what came until then stays, and the model is let go'), async () => {
      const rest = gate()
      halfway = rest
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await field.fill(SLOW)
      if (touch) await page.getByRole('button', { name: 'Ask', exact: true }).tap()
      else await page.keyboard.press('Enter')
      await sentences.first().waitFor()
      await turn.getByText(/^Claude is reading \d+ passages?…$/).waitFor()
      const moving = await page.evaluate(movingIn, '.ask')
      must(moving.length === 0, `it moves, though it should not: ${moving.join(', ')}`)
      const request = model.asked('answer').at(-1)
      if (touch) await turn.getByRole('button', { name: 'Stop', exact: true }).tap()
      else await page.keyboard.press('Escape')
      const how = await Promise.race([request.over, new Promise((done) => setTimeout(done, 5_000, 'still there'))])
      must(how === 'left', `the model is ${how}`)
      rest.open()
      await turn.getByText('Stopped. What came until then is above.').waitFor()
      must((await sentences.count()) === 1 && (await sources.count()) >= 1, `${await sentences.count()} sentences stayed`)
      must((await spoken.innerText()) === 'Stopped', `it says ${await spoken.innerText()}`)
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    })

    await step(at('asked again it takes the place of the one before, and Escape still stops it'), async () => {
      const rest = gate()
      halfway = rest
      const many = await page.locator('.ask-turn').count()
      const again = turn.getByRole('button', { name: 'Ask again' })
      await again.focus()
      await page.keyboard.press('Enter')
      await turn.getByText(/^Claude is reading \d+ passages?…$/).waitFor()
      await eventually(() => page.evaluate(() => document.activeElement?.matches('.ask-turn.is-open h2')), 'the keyboard is nowhere')
      await page.keyboard.press('Escape')
      await turn.getByText(/^Stopped\./).waitFor()
      rest.open()
      must((await page.locator('.ask-turn').count()) === many, 'it is there twice')
    })

    await step(at('asked for passages only, no model is asked'), async () => {
      const before = [hands.questions().length, model.requests.length]
      await hands.menu('Passages only')
      await goesTo.getByText('Nothing is sent. Only your notes are searched.').waitFor()
      await ask(COST, /^\d+ passages?$/)
      must(hands.questions().length === before[0] && model.requests.length === before[1], 'somebody was asked')
      await hands.menu('Passages only')
      await goesTo.getByText(/^Goes to Anthropic/).waitFor()
    })

    /* ---- keeping it ---------------------------------------------------------------- */

    // Without the file a save is written into first: with that one there, it is not saved yet.
    const answers = async () => (await readdir(join(folder, 'Answers')).catch(() => [])).filter((name) => !name.startsWith('.'))
    await step(at('an answer is saved as a note, and that is undone'), async () => {
      await press(page.locator('.ask-head').getByRole('button', { name: 'New' }))
      await ask(RUST)
      await press(turn.getByRole('button', { name: 'Save as a note…' }))
      const first = dialog.filter({ hasText: 'Save as a note in "Answers"?' })
      await first.getByText('Everybody who can read "Answers" can read this answer and its quotes, AI apps too.').waitFor()
      await first.getByText('The quotes are from "Projects/Nusa".').waitFor()
      must((await answers()).length === 0, 'it was saved before anybody said so')
      await press(first.getByRole('button', { name: 'Go on…' }))
      // No number leads to that one, and what it says can be in the answer all the same.
      const second = dialog.filter({ hasText: 'Not for everybody' })
      await second.getByText('One note that was read for it, in "Work", is not for everybody.').waitFor()
      must((await answers()).length === 0, 'it was saved before anybody said so')
      await press(second.getByRole('button', { name: 'Save all the same' }))
      await page.getByText(/^Saved as ".+" in "Answers"\.$/).waitFor()
      await eventually(async () => (await answers()).length === 1, 'there is no note')
      const [file] = await answers()
      const text = await readFile(join(folder, 'Answers', file), 'utf8')
      for (const part of ['type: answer', 'answered-by: claude-opus-5-6', `# ${RUST}`, 'Rust was chosen on 12 March 2025.', '[[Projects/Nusa/Decisions#Language of the server', '> We chose Rust for the server on 12 March 2025']) {
        must(text.includes(part), `${JSON.stringify(part)} is not in it: ${text}`)
      }
      must(!text.includes(LIE), 'what was left out is in it')
      await hands.run('Open changes')
      const made = page.locator('.change-group').filter({ hasText: 'Why did we choose Rust' }).first()
      await made.getByText('You', { exact: true }).first().waitFor()
      const row = made.getByRole('listitem').filter({ hasText: 'Why did we choose Rust' })
      await press(row.getByRole('button', { name: /^Undo/ }))
      const sure = dialog.getByRole('button', { name: /^(Undo|Delete)/ })
      await eventually(async () => {
        if (await sure.isVisible().catch(() => false)) await press(sure)
        return (await answers()).length === 0
      }, 'the note is still there')
    })

    await step(at('an answer with a source that is not for everybody takes a second press'), async () => {
      await open()
      await ask(COST)
      await turn.getByText('Not everybody who comes into this vault may read it.').first().waitFor({ state: 'attached', timeout: 2_000 }).catch(async () => {
        // On a phone it is behind the name of the note.
        await press(sources.first().locator('.ask-source-name'))
        await turn.getByText('Not everybody who comes into this vault may read it.').first().waitFor()
      })
      await press(turn.getByRole('button', { name: 'Save as a note…' }))
      await press(dialog.getByRole('button', { name: 'Go on…' }))
      const second = dialog.filter({ hasText: 'Not for everybody' })
      await second.getByText('One note that was read for it, in "Work", is not for everybody.').waitFor()
      await press(second.getByRole('button', { name: 'Cancel' }))
      await second.waitFor({ state: 'detached' })
      must((await answers()).length === 0, 'it was saved without the second press')
      await press(turn.getByRole('button', { name: 'Save as a note…' }))
      await press(dialog.getByRole('button', { name: 'Go on…' }))
      await press(second.getByRole('button', { name: 'Save all the same' }))
      // The folder is taken away once the save has been answered, and not under its hands. By its
      // name: what was said of the one before may still be on the screen.
      await page.getByText(`Saved as "${COST.replace('?', '')}" in "Answers".`).waitFor()
      must((await answers()).length === 1, 'there is no note')
      await rm(join(folder, 'Answers'), { recursive: true })
    })

    await step(at('a conversation is there after a reload, on this device alone, until it is forgotten'), async () => {
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      await open()
      if ((await page.locator('.ask-turn').count()) > 0) await press(page.locator('.ask-head').getByRole('button', { name: 'New' }))
      const kept = page.getByRole('region', { name: 'Asked before' })
      await kept.waitFor()
      const before = model.requests.length
      // Named by its first question.
      await press(kept.getByRole('button', { name: new RegExp(`^${RUST.replace('?', '\\?')}`) }).first())
      const past = page.locator('.ask-turn.is-past')
      await past.getByText('It costs 350 a month.').waitFor()
      must(model.requests.length === before, 'it was asked anew')
      await hands.fits('a conversation from before')
      await hands.menu('Forget all conversations…')
      await press(dialog.getByRole('button', { name: 'Forget all' }))
      await page.getByRole('heading', { name: 'What do you want to know?' }).waitFor()
      must((await kept.count()) === 0, 'something is kept')
      const stored = await page.evaluate(() => JSON.stringify(Object.values({ ...localStorage })))
      must(!stored.includes('350 a month') && !stored.includes(RUST), 'this browser still holds it')
      await hands.faultless('the beginning')
    })

    /* ---- somebody else --------------------------------------------------------------- */

    const rina = await device()
    const hers = handsOn(rina)
    await step(at('a person with a key is told who decides, and gets passages'), async () => {
      await hers.connect(rinasKey)
      const settings = await hers.settings()
      await settings.getByText('Answers come from Claude (Anthropic). The owner of this server decides this, and is the only one who can ask it.').waitFor()
      must((await settings.getByRole('button').count()) === 0, 'she has something to press')
      await rina.page.keyboard.press('Escape')
      await hers.open()
      await hers.goesTo.getByText('Nothing is sent. Only your notes are searched.').waitFor()
      must((await hers.goesTo.getByRole('button').count()) === 0, 'she is asked to connect a model')
      await hers.ask(COST, /^\d+ passages?$|^Nothing in/)
      must(hers.questions().length === 0, 'she asked a model')
    })

    await step(at('once she may ask she gets answers, and none out of the folder kept from her'), async () => {
      const allowed = await asOwner('POST', '/api/models', { who: 'everyone' })
      must(allowed.ok, `the owner could not allow it: ${allowed.status}`)
      await rina.page.reload({ waitUntil: 'networkidle' })
      await rina.page.waitForSelector('.statusbar', { timeout: 40_000 })
      await hers.open()
      await hers.goesTo.getByText(/^Goes to Anthropic/).waitFor()
      await hers.ask(RUST)
      must((await hers.sentences.count()) === 2, `${await hers.sentences.count()} sentences came`)
      must(!/Budget|350 a month/.test(messageOf(model.asked('answer').at(-1))), 'the model was sent what she may not read')
      const all = (await Promise.all(rina.told)).join('\n')
      must(!/Work\/|350 a month/.test(all), 'her page was told of the folder')
      must(!all.includes(KEY) && !/"(connections|hidden|keep)"/.test(all), 'her page was told of the settings')
    })

    await step(at('the key is in no answer of the server, and in no page'), async () => {
      const all = (await Promise.all(owner.told)).join('\n')
      must(all.includes('"hasKey":true') && !all.includes(KEY), 'the key came back')
      const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
      must(!stored.includes(KEY), 'the browser keeps the key')
      const { mode } = await stat(settingsFile)
      must(process.platform === 'win32' || (mode & 0o777) === 0o600, `others can read the file: ${(mode & 0o777).toString(8)}`)
    })

    await step(at('when the server is gone the passages are still there, and it says why there is no answer'), async () => {
      await open()
      owner.expected = /ERR_CONNECTION_REFUSED|Failed to load resource/
      rina.expected = owner.expected
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
      await ask(RUST, /^The server cannot be reached/)
      await turn.getByText('The server cannot be reached, so there is no answer now.').waitFor()
      await turn.getByRole('button', { name: 'Try again' }).waitFor()
      must((await sources.count()) > 0, 'the passages are not there')
      await hands.fits('what is left')
    })
  } finally {
    for (const context of contexts) await context.close()
    if (server && server.exitCode === null && server.signalCode === null) {
      // It writes the last of the history as it goes.
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    await model.close()
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false, theme: 'dark' })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true, theme: 'light' })
} finally {
  await browser.close()
}
process.exitCode = report(problems, 'ask your notes') > 0 ? 1 : 0
