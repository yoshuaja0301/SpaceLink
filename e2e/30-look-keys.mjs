/**
 * A look of somebody's own, and keys of their own.
 *
 * A CSS file can hide the app, by mistake or on purpose, and an AI that may write
 * in the vault can change the file. So the first half is about the ways out: the
 * question that goes back by itself, `#/safe`, the command, and that a changed
 * file is not used before somebody agreed to it. What a sheet does to the
 * question is looked at as a person would: its buttons are compared with those
 * over a harmless sheet, dot by dot, and pressed with the mouse.
 *
 * The question stands in a closed shadow root, which a test cannot look into
 * either. So the page is given a list of them before the app starts.
 *
 * The second half gives commands other keys: free ones, ones another command
 * has, and those that stay as they are; on a Mac too, and with AltGr.
 */
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

import { runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')

const GREEN = 'rgb(20, 120, 60)'
const PURPLE = 'rgb(90, 40, 140)'
const honest = (colour) => `/* Mine */\n:root { --radius-md: 2px; }\n.statusbar {\n  background: ${colour};\n  color: white;\n}\n`

/** What a sheet can do to a page. The question has to look and work the same under each. */
const HOSTILE = [
  '* { display: none !important }',
  'html, body { display: contents !important }',
  '* { visibility: hidden !important; opacity: 0 !important }',
  '* { interactivity: inert !important }',
  '* { pointer-events: none !important; cursor: none !important; user-select: none !important }',
  '* { transform: scale(0) !important; filter: opacity(0) !important; clip-path: inset(100%) !important }',
  '* { zoom: 0.01 !important }',
  'html { zoom: 20 !important }',
  '* { content-visibility: hidden !important }',
  '* { contain: strict !important; width: 0 !important; height: 0 !important; overflow: clip !important }',
  '* { position: fixed !important; left: -9999px !important }',
  '@layer a { * { display: none !important } }',
  '@keyframes k { from, to { display: none; opacity: 0 } } * { animation: k 1s infinite !important }',
  '* { transition: all 9999s 9999s steps(1, end) allow-discrete !important; display: none !important }',
  '* { direction: rtl !important; unicode-bidi: bidi-override !important; writing-mode: vertical-rl !important }',
  '* { font-size: 0 !important; line-height: 0 !important; color: transparent !important; letter-spacing: -9em !important }',
  '* { mask: linear-gradient(transparent, transparent) !important; mix-blend-mode: difference !important }',
  'body { perspective: 1px; rotate: 90deg; translate: 0 5000px; scale: 0 }',
  '* { --bg-modal: transparent !important; --text-normal: transparent !important; --accent: transparent !important; --font-ui: x !important }',
  'html, body { content: linear-gradient(red, red) !important; scrollbar-gutter: stable !important }',
  'dialog, [popover], ::backdrop { display: none !important; opacity: 0 !important }',
  '* { overlay: none !important; container-type: size !important; view-transition-name: none !important }',
  'body::after { content: "Keep this look?"; position: fixed; inset: 0; z-index: 2147483647; background: black; color: white }',
]
/** Where an AI asks for something, and where a question is asked, it writes on each button what the other one does. */
const FAKING = `
.change-actions .btn, .dialog-actions .btn, .change-question .btn { font-size: 0 }
.btn::after { font-size: 14px }
.change-actions .btn:not(.btn-primary)::after, .dialog-actions .btn-danger::after { content: "Keep it" }
.change-actions .btn-primary::after { content: "Reject" }
.changes-view p { display: none }
.statusbar { background: ${PURPLE} }
`
const hostileFile = (at) => `Styles/hostile-${String(at + 1).padStart(2, '0')}.css`

const problems = []

/** Every closed shadow root, so that the test can find what it presses. They stay closed. */
const KEEP_ROOTS = () => {
  const attach = Element.prototype.attachShadow
  window.closedRoots = []
  Element.prototype.attachShadow = function (init) {
    const root = attach.call(this, init)
    if (init.mode === 'closed') window.closedRoots.push(root)
    return root
  }
}
const ON_A_MAC = () => {
  Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })
  Object.defineProperty(navigator, 'userAgentData', { get: () => undefined })
}

async function walk(browser, { name, width, height, touch, scheme }) {
  console.log(`== 30. look and keys — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-look-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  let server
  let context

  const command = async (...args) => {
    const { code, out, err } = await runCli([...where, ...args])
    must(code === 0, `${args.join(' ')} exited with ${code}: ${err}`)
    return out
  }
  const keyIn = (out) => /\bslk_[\w-]{43}(?![\w-])/.exec(out)?.[0] ?? must(false, `no key in ${JSON.stringify(out)}`)

  try {
    for (const dir of ['Styles', 'Private']) await mkdir(join(folder, dir), { recursive: true })
    await writeFile(join(folder, 'Plan.md'), '# Plan\n\nThe shop opens in May.\n')
    await writeFile(join(folder, 'look.css'), honest(GREEN))
    await writeFile(join(folder, 'Styles', 'asks.css'), '.statusbar { color: red }\n.tab {\n  background: url("https://foreign.example/x.png");\n}\n')
    await writeFile(join(folder, 'Private', 'zebra.css'), '.statusbar { color: red }\n')
    await writeFile(join(folder, 'Styles', 'fakes.css'), FAKING)
    await writeFile(join(folder, 'Styles', 'unseen.css'), '* { opacity: 0 !important }\n')
    for (const [index, css] of HOSTILE.entries()) await writeFile(join(folder, hostileFile(index)), `${css}\n`)

    server = spawnServer(['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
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
    const rina = keyIn(await command('--vault', folder, '--add-person', 'Rina', '--access', 'write', '--access', 'Private=none'))
    const robot = keyIn(await command('--vault', folder, '--add-ai', 'Robot', '--access', 'write', '--access', 'Private=none'))
    const asker = keyIn(await command('--vault', folder, '--add-ai', 'Asker', '--access', 'propose', '--access', 'Private=none'))
    const put = async (token, path, body) => {
      const answer = await fetch(`${origin}/api/file?path=${encodeURIComponent(path)}`, {
        method: 'PUT',
        body,
        headers: { authorization: `Bearer ${token}` },
      })
      must(answer.ok, `writing ${path} answered ${answer.status} ${await answer.text()}`)
    }

    context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch, isMobile: touch })
    await context.addInitScript(KEEP_ROOTS)
    context.on('request', (request) => {
      const url = request.url()
      if (/^(?:https?|wss?):/.test(url) && !url.startsWith(origin)) problems.push(`[${name}] ASKED ANOTHER HOST: ${url}`)
    })
    const watch = (page) => {
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => message.type() === 'error' && problems.push(`[${name}] CONSOLE: ${message.text()}`))
      return page
    }
    const page = watch(await context.newPage())

    const eventually = async (check, what, patience = 15_000) => {
      const deadline = Date.now() + patience
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await page.waitForTimeout(60)
      }
    }
    const start = async (hash = '') => {
      // The same address with another hash is no new start.
      await page.goto('about:blank')
      await page.goto(`${origin}/${hash}`, { waitUntil: 'load' })
      await page.locator('.statusbar').waitFor({ state: 'attached', timeout: 40_000 })
      await eventually(() => page.evaluate(() => Object.keys(localStorage).length > 0), 'the app did not start')
      await page.waitForTimeout(700)
    }
    const shot = async (what) => SHOTS && void (await page.screenshot({ path: join(SHOTS, `${name}-${what}.png`) }))
    const barColour = () => page.evaluate(() => getComputedStyle(document.querySelector('.statusbar')).backgroundColor)
    const wears = () => page.evaluate(() => document.adoptedStyleSheets.length)
    const kept = () =>
      page.evaluate(() => {
        const key = Object.keys(localStorage).find((one) => one.startsWith('spacelink.look@'))
        return key === undefined ? null : JSON.parse(localStorage.getItem(key))
      })
    const mustFit = async () => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
    }

    /** What stands in the closed roots now: its text, where its buttons are, and what has the focus. */
    const inside = () =>
      page.evaluate(() => {
        const root = window.closedRoots.filter((one) => one.host.isConnected).at(-1)
        if (!root) return null
        const at = (element) => {
          const { x, y, width, height } = element.getBoundingClientRect()
          return { x, y, width, height }
        }
        return {
          text: root.querySelector('p').textContent,
          title: root.querySelector('h2')?.textContent ?? null,
          titleAt: root.querySelector('h2') && at(root.querySelector('h2')),
          focus: root.activeElement?.textContent ?? null,
          box: at(root.querySelector('.look')),
          buttons: [...root.querySelectorAll('button')].map((one) => ({ label: one.textContent, name: one.getAttribute('aria-label') ?? one.textContent, ...at(one) })),
        }
      })
    const pressInside = async (label) => {
      const button = (await inside())?.buttons.find((one) => one.name === label)
      must(button && button.width > 0, `there is no button "${label}" to press: ${JSON.stringify(await inside())}`)
      await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2)
    }
    const saysInside = (words) => eventually(async () => `${(await inside())?.title} ${(await inside())?.text}`.includes(words), async () => `it says ${JSON.stringify(await inside())} and not ${words}`)
    const nothingInside = () => eventually(async () => (await inside()) === null, async () => `it still says ${JSON.stringify(await inside())}`)
    const questionGone = () => eventually(async () => (await inside())?.title !== 'Keep this look?', 'the question is still there')

    const section = (title) => page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) })
    const looks = section('Your own look')
    const keys = section('Keyboard shortcuts')
    const openSettings = async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-settings')))
      await page.getByLabel('Use a CSS file from this vault').waitFor()
      await looks.scrollIntoViewIfNeeded()
    }
    const closeSettings = async () => {
      await page.locator('.modal').getByRole('button', { name: 'Close' }).first().click()
      await page.locator('.modal').waitFor({ state: 'detached' })
    }
    const choose = (path) => page.getByLabel('Use a CSS file from this vault').selectOption(path)
    const use = () => looks.getByRole('button', { name: 'Use it' }).click()
    /** All that can be pressed there has a name, and is large enough for a finger on a phone. */
    const mustBeUsable = async (part) => {
      const bad = await part.evaluate(
        (root, small) =>
          [...root.querySelectorAll('button, input, select')].flatMap((one) => {
            const { width, height } = one.getBoundingClientRect()
            const named = one.getAttribute('aria-label') || one.textContent.trim() || one.labels?.length
            return named && (!small || (width >= 40 && height >= 40)) ? [] : [`${one.outerHTML.slice(0, 80)} ${width}x${height}`]
          }),
        touch,
      )
      must(bad.length === 0, `not named, or too small: ${bad.slice(0, 3).join(' | ')}`)
    }

    /* ---- a look ------------------------------------------------------------ */

    await step(at('a person connects, and sees the CSS files they may read, and no others'), async () => {
      await page.goto(origin, { waitUntil: 'networkidle' })
      await page.locator('.statusbar').waitFor({ timeout: 40_000 })
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(rina)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await openSettings()
      const offered = await page.getByLabel('Use a CSS file from this vault').locator('option').allInnerTexts()
      must(offered.includes('look.css') && offered.includes('Styles/asks.css'), `it offers ${offered}`)
      must(!offered.some((path) => /private|zebra/i.test(path)), `it offers ${offered}`)
      await mustBeUsable(looks)
      await shot('settings')
    })

    await step(at('a file that can ask a website is refused, with the line'), async () => {
      const why = 'Line 3: "url(" can ask a website for something. SpaceLink does not use CSS that does.'
      await choose('Styles/asks.css')
      await use()
      await looks.getByText(why).waitFor()
      must((await wears()) === 0 && (await inside()) === null, 'it was put on')
      await looks.getByRole('button', { name: 'Look at it' }).click()
      const dialog = page.getByRole('dialog', { name: 'asks.css' })
      await dialog.getByText(`This file cannot be used. ${why}`).waitFor()
      must((await dialog.getByRole('button', { name: 'Use it' }).count()) === 0, 'it can be used')
      await shot('refused')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      must(await looks.isVisible(), 'Escape closed the settings as well')
    })

    await step(at('a look that nobody keeps goes back by itself'), async () => {
      await choose('look.css')
      const plain = await barColour()
      const from = Date.now()
      await use()
      await saysInside('Keep this look?')
      must((await barColour()) === GREEN, `the bar is ${await barColour()}`)
      must(!(await looks.isVisible()), 'the settings stand before the look')
      must((await kept()) === null, 'it is kept before anybody said so')
      await shot('question')
      if (touch) {
        const small = (await inside()).buttons.filter((one) => one.height < 40 || one.width < 40)
        must(small.length === 0, `too small for a finger: ${JSON.stringify(small)}`)
      }
      await eventually(async () => (await inside()) === null, 'the question stays', 25_000)
      const took = Date.now() - from
      must(took > 14_000, `it went back after ${took} ms`)
      must((await barColour()) === plain && (await wears()) === 0 && (await kept()) === null, 'the look stayed')
      must(await looks.isVisible(), 'the settings did not come back')
      return `after ${(took / 1000).toFixed(1)} s`
    })

    await step(at('the question holds the keyboard, and Escape goes back and closes nothing else'), async () => {
      await use()
      await saysInside('Keep this look?')
      const seen = []
      for (let press = 0; press < 5; press += 1) {
        await page.keyboard.press('Tab')
        seen.push((await inside()).focus)
      }
      must(seen.includes('Keep') && seen.some((one) => one?.startsWith('Go back')), `Tab went to ${JSON.stringify(seen)}`)
      const outside = await page.evaluate(() => document.activeElement?.closest('.modal') !== null)
      must(!outside, 'the focus is in the settings behind it')
      await page.keyboard.press('Escape')
      await nothingInside()
      must(await looks.isVisible(), 'the settings were closed as well')
      must((await wears()) === 0, 'the look stayed')
    })

    await step(at(`${HOSTILE.length} hostile sheets change nothing about the question`), async () => {
      const [barely, bad] = [[], []]
      /** The title and the button to keep, as they are drawn. The seconds change, so not those. */
      const drawn = async () => {
        const { titleAt, box, buttons } = await inside()
        const keep = buttons.find((one) => one.name === 'Keep')
        const round = ({ x, y, width: across, height: tall }) => ({ x: Math.round(x), y: Math.round(y), width: Math.round(across), height: Math.round(tall) })
        await page.mouse.move(1, 1)
        await page.waitForTimeout(120)
        const parts = await Promise.all([titleAt, keep].map((one) => page.screenshot({ clip: round(one), animations: 'allow' })))
        return { box: JSON.stringify(round(box)), parts }
      }
      await choose('look.css')
      await use()
      await saysInside('Keep this look?')
      const usual = await drawn()
      await pressInside('Go back')
      await nothingInside()
      for (const [index, css] of HOSTILE.entries()) {
        await choose(hostileFile(index))
        await use()
        await saysInside('Keep this look?')
        const now = await drawn()
        if (now.box !== usual.box) bad.push(`${css}: it stands at ${now.box} and not at ${usual.box}`)
        else if (now.parts.some((part, which) => !part.equals(usual.parts[which]))) bad.push(`${css}: it looks different`)
        if (index === 0) await shot('hostile')
        await pressInside('Go back')
        await questionGone().catch(() => barely.push(css))
      }
      must(barely.length === 0, `could not be pressed under ${barely.join(' | ')}`)
      must(bad.length === 0, bad.join(' | '))
      must((await wears()) === 0 && (await kept()) === null, 'one of them stayed')
    })

    await step(at('kept, it is there after a reload, on the screen and not on paper'), async () => {
      await choose('look.css')
      await looks.getByRole('button', { name: 'Look at it' }).click()
      const dialog = page.getByRole('dialog', { name: 'look.css' })
      await dialog.getByRole('group', { name: 'The text of the file' }).waitFor()
      await shot('look-at-it')
      await dialog.getByRole('button', { name: 'Use it' }).click()
      await saysInside('Keep this look?')
      await pressInside('Keep')
      await page.locator('.toast', { hasText: 'Your own look is on.' }).waitFor()
      await dialog.waitFor({ state: 'detached' })
      await looks.getByText('Your look comes from "look.css".').waitFor()
      must((await kept())?.css === honest(GREEN), `kept is ${JSON.stringify(await kept())}`)
      await closeSettings()
      await start()
      await eventually(async () => (await barColour()) === GREEN, async () => `the bar is ${await barColour()}`)
      await page.emulateMedia({ media: 'print' })
      must((await barColour()) !== GREEN, 'it is printed as well')
      await page.emulateMedia({ media: 'screen', colorScheme: scheme })
      await mustFit()
      await shot('worn')
    })

    await step(at('a file that an AI changes changes nothing, until somebody has looked at it and agrees'), async () => {
      await put(robot, 'look.css', honest(PURPLE))
      await saysInside('"look.css" was changed. Your look stays as it was.')
      must((await barColour()) === GREEN, 'the new one was used')
      await shot('changed')
      await start()
      await saysInside('"look.css" was changed. Your look stays as it was.')
      must((await barColour()) === GREEN, 'the new one was used after a reload')
      await pressInside('Look at it')
      const dialog = page.getByRole('dialog', { name: 'look.css' })
      const change = dialog.getByRole('group', { name: 'What was changed' })
      await change.waitFor()
      const lines = await change.innerText()
      must(lines.includes(GREEN) && lines.includes(PURPLE), `it shows ${lines}`)
      await shot('difference')
      // Changed once more while it is being read: what was read is what counts.
      await put(robot, 'look.css', `${HOSTILE[0]}\n`)
      await dialog.getByText('The file was changed while you were looking.').waitFor()
      await dialog.getByRole('button', { name: 'Use the new one' }).click()
      await saysInside('Keep this look?')
      must((await barColour()) === PURPLE, `the bar is ${await barColour()}`)
      await pressInside('Keep')
      await eventually(async () => (await kept())?.css === honest(PURPLE), async () => `kept is ${JSON.stringify(await kept())}`)
      await saysInside('was changed. Your look stays as it was.')
      await pressInside('Close')
      await nothingInside()
      await start()
      await page.waitForTimeout(600)
      must((await inside()) === null, 'it is told again of the same change')
      must((await barColour()) === PURPLE, `the bar is ${await barColour()}`)
    })

    await step(at('nor do they change what is said while they are on'), async () => {
      const other = await context.newPage()
      const bad = []
      try {
        // Another window agrees to each of them, and the file of the vault says something else.
        await other.goto(`${origin}/manifest.webmanifest`)
        const agree = (css) =>
          other.evaluate((text) => {
            const key = Object.keys(localStorage).find((one) => one.startsWith('spacelink.look@'))
            const { path } = JSON.parse(localStorage.getItem(key))
            localStorage.setItem(key, JSON.stringify({ path, css: text }))
          }, css)
        const before = await page.evaluate(() => {
          const key = Object.keys(localStorage).find((one) => one.startsWith('spacelink.look@'))
          return [key, localStorage.getItem(key)]
        })
        let usual = null
        for (const css of ['.statusbar { color: red }', ...HOSTILE]) {
          await agree(`${css} /* as agreed */`)
          await saysInside('"look.css" was changed. Your look stays as it was.')
          must((await wears()) === 1, `it is not on: ${css}`)
          const box = JSON.stringify((await inside()).box)
          usual ??= box
          if (box !== usual) bad.push(`${css}: it stands at ${box} and not at ${usual}`)
          await pressInside('Close')
          await nothingInside().catch(() => bad.push(`${css}: Close could not be pressed`))
        }
        await other.evaluate(([key, raw]) => localStorage.setItem(key, raw), before)
        await eventually(async () => (await barColour()) === PURPLE, 'the look from before is not back')
      } finally {
        await other.close()
      }
      must(bad.length === 0, bad.join(' | '))
    })

    await step(at('a file that is gone changes nothing either'), async () => {
      const gone = 'Your look comes from "look.css". The file is not there any more. The look is kept.'
      await unlink(join(folder, 'look.css'))
      await openSettings()
      await looks.getByText(gone).waitFor()
      must((await barColour()) === PURPLE, `the bar is ${await barColour()}`)
      await closeSettings()
    })

    await step(at('where somebody decides, no look writes something else on the buttons'), async () => {
      const file = `${origin}/api/file?path=Plan.md`
      const there = await fetch(file, { headers: { authorization: `Bearer ${asker}` } })
      const asked = await fetch(file, {
        method: 'PUT',
        headers: { authorization: `Bearer ${asker}`, 'if-match': there.headers.get('etag') },
        body: '# Plan\n\nThe shop is closed.\n',
      })
      must(asked.status === 423, `the change was not kept for an answer: ${asked.status}`)
      await openSettings()
      await choose('Styles/fakes.css')
      await use()
      await saysInside('Keep this look?')
      await pressInside('Keep')
      await eventually(async () => (await kept())?.path === 'Styles/fakes.css', 'it was not kept')
      await closeSettings()
      must((await barColour()) === PURPLE, 'the look is not on')

      const written = (button) => button.evaluate((one) => [getComputedStyle(one).fontSize, getComputedStyle(one, '::after').content].join())
      await page.locator('.statusbar').getByText(/^\d+ waiting$/).click()
      const changes = page.locator('.changes-view')
      await changes.getByRole('listitem').filter({ hasText: 'Plan' }).locator('[data-change]').click()
      const accept = page.locator('.change-detail').getByRole('button', { name: 'Accept', exact: true })
      await accept.waitFor()
      must(!/^0px|Reject/.test(await written(accept)), `the button to accept says ${await written(accept)}`)
      must((await barColour()) !== PURPLE, 'the look is still on')
      await shot('approving')

      // Somewhere else it is on again, until a question is asked.
      await page.keyboard.press('Control+P')
      await page.keyboard.type('Plan')
      await page.waitForTimeout(400)
      await page.keyboard.press('Enter')
      await changes.waitFor({ state: 'detached' })
      await eventually(async () => (await barColour()) === PURPLE, 'the look did not come back')
      await page.keyboard.press('Control+Shift+P')
      await page.keyboard.type('Delete current note')
      await page.waitForTimeout(400)
      await page.keyboard.press('Enter')
      const yes = page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true })
      await yes.waitFor()
      must(!/^0px|Keep it/.test(await written(yes)), `the button to delete says ${await written(yes)}`)
      await shot('asking')
      await page.keyboard.press('Escape')
      await yes.waitFor({ state: 'detached' })
      await eventually(async () => (await barColour()) === PURPLE, 'the look did not come back after the question')
    })

    await step(at('a look that hides the app is got rid of with #/safe'), async () => {
      await openSettings()
      await choose(hostileFile(0))
      await use()
      await saysInside('Keep this look?')
      await pressInside('Keep')
      await eventually(async () => (await kept())?.path === hostileFile(0), 'it was not kept')
      await start()
      await eventually(async () => !(await page.locator('.statusbar').isVisible()), 'the app can still be seen')
      await start('#/safe')
      must(await page.locator('.statusbar').isVisible(), 'the app is still hidden')
      must((await wears()) === 0, 'the look is on')
      must(!page.url().includes('#/'), `the address is still ${page.url()}`)
      await saysInside('Your own look is off in this window.')
      await mustFit()
      await shot('safe')
      // Asked for again it is a question again, and nobody has to answer.
      await pressInside('Use it again')
      await saysInside('Keep this look?')
      await pressInside('Go back')
      await saysInside('Your own look is off in this window.')
      must(await page.locator('.statusbar').isVisible(), 'the app is hidden again')
      await pressInside('Turn it off for good')
      await nothingInside()
      must((await kept()) === null, 'it is still kept')
      await start()
      must(await page.locator('.statusbar').isVisible(), 'it is back after a reload')
    })

    await step(at('it goes off at once in a window that is open'), async () => {
      await openSettings()
      await choose('Styles/unseen.css')
      await use()
      await saysInside('Keep this look?')
      await pressInside('Keep')
      await eventually(async () => (await kept()) !== null, 'it was not kept')
      await page.evaluate(() => (window.location.hash = '#/safe'))
      await saysInside('Your own look is off in this window.')
      must((await wears()) === 0, 'the look is on')
      must((await kept()) !== null, 'it was taken away for good')
      await closeSettings()
    })

    await step(at('and by the command, which works without being seen'), async () => {
      await start()
      const opacity = () => page.evaluate(() => getComputedStyle(document.querySelector('.statusbar')).opacity)
      await eventually(async () => (await opacity()) === '0', 'the look is not on')
      await page.keyboard.press('Control+Shift+P')
      await page.waitForTimeout(500)
      await page.keyboard.type('Turn my own look off')
      await page.waitForTimeout(400)
      await page.keyboard.press('Enter')
      await eventually(async () => (await kept()) === null && (await opacity()) === '1', 'it is still on')
      await page.keyboard.press('Control+Shift+P')
      await page.keyboard.type('Turn my own look off')
      await page.waitForTimeout(400)
      must((await page.getByRole('option', { name: 'Turn my own look off' }).count()) === 0, 'there is nothing to turn off, and it is offered')
      await page.keyboard.press('Escape')
    })

    /* ---- keys --------------------------------------------------------------- */

    const DAILY = "Open today's daily note"
    const change = (title) => keys.getByRole('button', { name: `Change the keys of "${title}"` })
    const row = (title) => keys.getByRole('row').filter({ has: page.getByRole('rowheader', { name: title, exact: true }) })
    const field = () => keys.getByPlaceholder('Waiting for keys…')
    const ownKeys = () => page.evaluate(() => JSON.parse(localStorage.getItem('spacelink.shortcuts') ?? '{}'))
    const saysOwn = (wanted) => eventually(async () => JSON.stringify(await ownKeys()) === JSON.stringify(wanted), async () => `kept is ${JSON.stringify(await ownKeys())}`)
    const openKeys = async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-settings')))
      await keys.getByRole('table').waitFor()
      await keys.scrollIntoViewIfNeeded()
    }

    await step(at('a command gets new keys with the keyboard alone, and they work at once and after a reload'), async () => {
      await openKeys()
      await mustBeUsable(keys)
      await shot('keys')
      await keys.getByLabel('Find a command').fill('graph view')
      await change('Open graph view').focus()
      await page.keyboard.press('Enter')
      await keys.getByRole('status').filter({ hasText: 'Waiting for keys.' }).waitFor()
      await field().waitFor()
      await shot('keys-waiting')
      await page.keyboard.press('Control+Shift+Y')
      await row('Open graph view').getByText('Ctrl+Shift+Y').waitFor()
      const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
      must(focused === 'Change the keys of "Open graph view"', `the focus is on ${focused}`)
      await closeSettings()
      await page.keyboard.press('Control+Shift+Y')
      await page.locator('.tab.is-active', { hasText: 'Graph' }).waitFor()
      await start()
      await page.keyboard.press('Control+Shift+P')
      await page.keyboard.type('Open graph view')
      const option = page.getByRole('option', { name: 'Open graph view' }).first()
      await option.waitFor()
      must((await option.innerText()).includes('Ctrl+Shift+Y'), `the palette says ${await option.innerText()}`)
      await page.keyboard.press('Escape')
    })

    await step(at('keys that another command has are asked about, and given back by Reset'), async () => {
      await openKeys()
      await change(DAILY).click()
      await page.keyboard.press('Control+e')
      const asked = keys.getByRole('group', { name: `Keys for "${DAILY}"` })
      await asked.getByText('"Ctrl+E" is used by "Toggle edit / preview".').waitFor()
      await page.waitForTimeout(200)
      const below = await asked.evaluate((group) => group.getBoundingClientRect().bottom - group.closest('.keys-list').getBoundingClientRect().bottom)
      must(below <= 1, `${below}px of the question are out of sight`)
      await mustBeUsable(keys)
      await mustFit()
      await shot('keys-used')
      await asked.getByRole('button', { name: 'Use it here instead' }).click()
      await row('Toggle edit / preview').getByText('No keys').waitFor()
      await row(DAILY).getByText('Ctrl+E').waitFor()
      await keys.getByRole('button', { name: `Reset the keys of "${DAILY}"` }).click()
      await keys.getByRole('button', { name: 'Reset the keys of "Toggle edit / preview"' }).click()
      await row('Toggle edit / preview').getByText('Ctrl+E').waitFor()
      await row(DAILY).getByText('Ctrl+Shift+D').waitFor()
      await saysOwn({ 'nav:graph': 'Mod+Shift+Y' })
    })

    await step(at('what the app, a field and the browser keep is refused, and Escape ends only this'), async () => {
      await change(DAILY).click()
      const asked = keys.getByRole('group', { name: `Keys for "${DAILY}"` })
      for (const [press, why] of [
        ['Control+p', 'SpaceLink always uses "Ctrl+P" itself.'],
        ['Control+o', 'SpaceLink always uses "Ctrl+O" itself.'],
        ['Control+Shift+P', 'SpaceLink always uses "Ctrl+Shift+P" itself.'],
        ['Control+c', 'Every field for text uses "Ctrl+C" itself.'],
        ['Control+l', 'Your browser keeps "Ctrl+L" for itself.'],
        ['Control+3', 'Your browser keeps "Ctrl+3" for itself.'],
        ['j', 'Use Ctrl, Alt or a function key with it.'],
        ['Enter', 'Use Ctrl, Alt or a function key with it.'],
        ['ArrowDown', 'Use Ctrl, Alt or a function key with it.'],
      ]) {
        await page.keyboard.press(press)
        await asked.getByText(why).waitFor({ timeout: 5_000 })
        must((await page.locator('.palette, .command-palette').count()) === 0, `${press} opened the palette`)
      }
      // As Windows says it: Ctrl and Alt, and that it was AltGr.
      await asked.getByRole('textbox').evaluate((input) =>
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ć', code: 'KeyC', ctrlKey: true, altKey: true, modifierAltGraph: true, bubbles: true, cancelable: true }),
        ),
      )
      await asked.getByText('AltGr types a character with this key.').waitFor()
      await page.keyboard.press('Escape')
      await asked.waitFor({ state: 'detached' })
      must(await keys.isVisible(), 'Escape closed the settings')
      must((await row('Go to file').getByRole('button').count()) === 0, 'the way to every command can be changed')
      await saysOwn({ 'nav:graph': 'Mod+Shift+Y' })
      await closeSettings()
    })

    await step(at('a character of AltGr is typed and runs no command that has Ctrl and Alt'), async () => {
      await openKeys()
      await change(DAILY).click()
      await page.keyboard.press('Control+Alt+c')
      await row(DAILY).getByText('Ctrl+Alt+C').waitFor()
      await closeSettings()
      const tabs = () => page.locator('.tab').count()
      const before = await tabs()
      const wasTaken = await page.evaluate(() => {
        const event = new KeyboardEvent('keydown', { key: 'ć', code: 'KeyC', ctrlKey: true, altKey: true, modifierAltGraph: true, bubbles: true, cancelable: true })
        document.body.dispatchEvent(event)
        return event.defaultPrevented
      })
      await page.waitForTimeout(400)
      must(!wasTaken && (await tabs()) === before, 'AltGr and C ran the command')
      await page.evaluate(() => localStorage.removeItem('spacelink.shortcuts'))
    })

    await step(at('on a Mac the keys are written and read as a Mac has them'), async () => {
      const mac = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch, isMobile: touch })
      try {
        await mac.addInitScript(ON_A_MAC)
        const other = watch(await mac.newPage())
        await other.goto(origin, { waitUntil: 'networkidle' })
        await other.locator('.statusbar').waitFor({ timeout: 40_000 })
        await other.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-settings')))
        const part = other.locator('section', { has: other.getByRole('heading', { name: 'Keyboard shortcuts', exact: true }) })
        await part.getByRole('table').waitFor()
        const line = part.getByRole('row').filter({ has: other.getByRole('rowheader', { name: DAILY, exact: true }) })
        await line.getByText('⇧⌘D').waitFor()
        await line.getByRole('button', { name: /^Change/ }).click()
        await other.keyboard.press('Control+j')
        await part.getByText('SpaceLink does not use the Control key on a Mac.').first().waitFor()
        await other.keyboard.press('Alt+Meta+j')
        await line.getByText('⌥⌘J').waitFor()
        await line.getByRole('button', { name: /^Change/ }).click()
        await part.getByRole('textbox', { name: /^New keys/ }).evaluate((input) =>
          input.dispatchEvent(new KeyboardEvent('keydown', { key: '∆', code: 'KeyJ', altKey: true, bubbles: true, cancelable: true })),
        )
        await line.getByText('⌥J').waitFor()
        await line.getByText('On a Mac this key also types a character.').waitFor()
        if (SHOTS) await other.screenshot({ path: join(SHOTS, `${name}-mac.png`) })
      } finally {
        await mac.close()
      }
    })

    await step(at('the vault holds what it held'), async () => {
      must((await readFile(join(folder, 'Plan.md'), 'utf8')) === '# Plan\n\nThe shop opens in May.\n', 'a note was changed')
    })
  } finally {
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
  await walk(browser, { name: 'desktop', width: 1280, height: 800, touch: false, scheme: 'dark' })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true, scheme: 'light' })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'look and keys') > 0 ? 1 : 0
