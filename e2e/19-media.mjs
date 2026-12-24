/**
 * Files in the vault that are not notes, in a tab and in a note.
 *
 * Whether a browser really plays a sound and shows a PDF, and whether a script
 * in such a file really does not run, only a browser can say. The files that
 * attack do what an attacker would: they read the saved sign-in and write it
 * down where this test looks for it.
 *
 * Twice: on a desktop in dark, and as wide as a phone in light. Set
 * `SPACELINK_E2E_DIST` for a build in another folder, and
 * `SPACELINK_E2E_SHOTS` to keep pictures of what was seen.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import { readReady, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, open, report, step } from './lib.mjs'

const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')
const problems = []

/* --------------------------------------------------------------- the files */

/** One second of a tone, as a WAV: 8,000 samples of 8 bits. */
function sound(seconds) {
  const rate = 8000
  const samples = Buffer.from(Array.from({ length: rate * seconds }, (_, at) => 128 + Math.round(60 * Math.sin((at * 440 * 2 * Math.PI) / rate))))
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + samples.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate, 28)
  head.writeUInt16LE(1, 32)
  head.writeUInt16LE(8, 34)
  head.write('data', 36)
  head.writeUInt32LE(samples.length, 40)
  return Buffer.concat([head, samples])
}

/** What an attacker would want: to be in the app, with its storage. */
const STEAL = "try{localStorage.setItem('stolen','yes');(window.parent||window).stolen=1;(window.top||window).stolen=1}catch(e){}"

/**
 * Three pages, each with its number on it, and a script that runs when it is
 * opened. The viewer of the browser runs it, in a process of its own: it can
 * open a dialog, and this one says what it can reach.
 */
function pdf() {
  const page = (number) => `BT /F1 96 Tf 60 400 Td (Page ${number}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (try { this.submitForm\\("/stolen"\\) } catch \\(e\\) {} app.alert\\([typeof window, typeof document, typeof localStorage].join\\(\\)\\)) >> >>',
    '<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...[1, 2, 3].flatMap((number, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
      `<< /Length ${page(number).length} >>\nstream\n${page(number)}\nendstream`,
    ]),
  ]
  let text = '%PDF-1.7\n'
  const places = objects.map((object, index) => {
    const at = text.length
    text += `${index + 1} 0 obj\n${object}\nendobj\n`
    return at
  })
  const table = text.length
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`
  return `${text}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`
}

/** Four seconds of one colour, 64 by 36. */
const FILM = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAARZEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEeTbuMU6uEHFO7a1OsggPA7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAwV0GNTGF2ZjYwLjE2LjEwMESJiECvQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYgS5MPsCNXf0pyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhB3NZQDgibCBQLqBJJqBAhJUw2f8c3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2MC4xNi4xMDBzc9ZjwItjxYgS5MPsCNXf0mfIoUWjh0VOQ09ERVJEh5RMYXZjNjAuMzEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDQuMDAwMDAwMDAwAB9DtnVCG+eBAKPBgQAAgFADAJ0BKkAAJAAARwiFhYiFhIgCAgJ1qgP4AgcI1WeZjzfSAP76M8v/iQvxIX4kL/xIX/27P67P67P+rgCjwYEB9IBQAwCdASpAACQAAEcIhYWIhYSIAgICdaoD+AIHCNVnmY830gD++jPL/4kL8SF+JC/8SF/9uz+uz+uz/q4Ao8GBA+iAUAMAnQEqQAAkAABHCIWFiIWEiAICAnWqA/gCBwjVZ5mPN9IA/vozy/+JC/EhfiQv/Ehf/bs/rs/rs/6uAKPBgQXcgFADAJ0BKkAAJAAARwiFhYiFhIgCAgJ1qgP4AgcI1WeZjzfSAP76M8v/iQvxIX4kL/xIX/27P67P67P+rgCjwYEH0IBQAwCdASpAACQAAEcIhYWIhYSIAgICdaoD+AIHCNVnmY830gD++jPL/4kL8SF+JC/8SF/9uz+uz+uz/q4Ao8GBCcSAUAMAnQEqQAAkAABHCIWFiIWEiAICAnWqA/gCBwjVZ5mPN9IA/vozy/+JC/EhfiQv/Ehf/bs/rs/rs/6uAKPBgQu4gFADAJ0BKkAAJAAARwiFhYiFhIgCAgJ1qgP4AgcI1WeZjzfSAP76M8v/iQvxIX4kL/xIX/27P67P67P+rgCjwYENrIBQAwCdASpAACQAAEcIhYWIhYSIAgICdaoD+AIHCNVnmY830gD++jPL/4kL8SF+JC/8SF/9uz+uz+uz/q4AHFO7a0CTu4+zgQC3iveBAfGCAZ/wgQO7kLOCAfS3iveBAfGCAZ/wgUa7kLOCA+i3iveBAfGCAZ/wgYm7kLOCBdy3iveBAfGCAZ/wgcy7kbOCB9C3i/eBAfGCAZ/wggEPu5GzggnEt4v3gQHxggGf8IIBUruRs4ILuLeL94EB8YIBn/CCAZW7kbOCDay3i/eBAfGCAZ/wggHY'
const HTML = `<!doctype html><title>x</title><script>${STEAL}</script><h1>A page</h1>`
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" onload="${STEAL.replaceAll('&', '&amp;')}"><script>${STEAL}</script><rect width="400" height="200" fill="#7a5cff"/><circle cx="200" cy="100" r="80" fill="#ffcc33"/></svg>`

const FILES = {
  'Home.md': `# Media

Some words first.

![[talk.wav]]

![[Report.pdf#page=2&height=420]]

A film from its third second:

![[film.webm#t=2|320]]

![[logo.svg|120]]

> [!note] In a callout
> ![[talk.wav|A talk]]

![[fake.pdf]]

![[gone.pdf]]

![[page.html]]

[Look for ideas](spacelink:search?q=tag%3Aidea) and [nothing](spacelink:erase?all).
`,
  'talk.wav': sound(20),
  'Report.pdf': pdf(),
  'fake.pdf': HTML,
  'film.webm': Buffer.from(FILM, 'base64'),
  'logo.svg': SVG,
  'page.html': HTML,
  'cat.png': HTML,
  'data.csv': 'name,price\n"<script>x</script>",3\n',
}

/* ---------------------------------------------------------------- the walk */

async function walk(browser, { name, width, height, touch, theme }) {
  console.log(`== 19. media — ${name}, ${width} px, ${theme} ==`)
  const at = (what) => `${name}: ${what}`
  const folder = await mkdtemp(join(tmpdir(), 'spacelink-media-e2e-'))
  let server
  let context
  try {
    for (const [file, content] of Object.entries(FILES)) await writeFile(join(folder, file), content)
    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, '--accounts', '', '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch })
    const page = await context.newPage()
    const dialogs = []
    const asked = []
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message())
      void dialog.dismiss()
    })
    context.on('request', (request) => asked.push(request.url()))
    page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`[${name}] CONSOLE: ${message.text()}`)
    })
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })

    const shot = async (what) => {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${what}.png`) })
    }
    /** From the explorer: the quick switcher finds media and leaves the other files out. */
    const openFile = async (file) => {
      const entry = page.locator('.nav-file-title', { hasText: file })
      if (!(await entry.isVisible().catch(() => false))) await page.locator('.ribbon').getByRole('button', { name: 'Files' }).click()
      await entry.click()
      await page.locator('.file-view h2', { hasText: file }).waitFor()
    }
    const showsPdfs = await page.evaluate(() => navigator.pdfViewerEnabled)
    // Without a viewer of its own the browser is not given the file, so nobody has looked into it.
    const notPdf = showsPdfs ? 'This file says it is a PDF, but it is not one.' : 'This browser cannot show PDFs here.'
    const view = page.locator('.file-view')
    const reading = page.locator('.markdown-preview')

    await step(at('the vault is opened'), async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      await open(page, 'Home')
      await page.keyboard.press('Control+e')
      if (!(await reading.isVisible().catch(() => false))) await page.locator('[aria-label="Preview view"]').first().click()
      await reading.waitFor()
    })

    await step(at('a sound in a note plays'), async () => {
      const player = reading.locator('audio').first()
      await player.waitFor()
      await player.evaluate((one) => {
        one.muted = true
        return one.play()
      })
      await page.waitForFunction(() => document.querySelector('.markdown-preview audio').currentTime > 0.3)
      return `${await player.evaluate((one) => one.duration)} s long`
    })

    await step(at('a PDF in a note is shown by the browser, at its page and as high as asked'), async () => {
      const place = reading.locator('.live-embed[data-path="Report.pdf"]')
      await place.scrollIntoViewIfNeeded()
      if (!showsPdfs) {
        await place.getByText('This browser cannot show PDFs here.').waitFor()
        return 'no viewer in this browser, and it says so'
      }
      const frame = place.locator('iframe')
      await frame.waitFor()
      const src = await frame.getAttribute('src')
      must(/^blob:.*#page=2$/.test(src), `the frame shows ${src}`)
      const box = await place.locator('.file-embed-content').boundingBox()
      must(Math.round(box.height) === 420, `it is ${box.height} px high`)
      await page.waitForTimeout(1500)
      await shot('note-pdf')
      return undefined
    })

    await step(at('a film starts at its time, a picture has its size, and what is no PDF says so'), async () => {
      const film = reading.locator('video')
      await film.scrollIntoViewIfNeeded()
      await page.waitForFunction(() => document.querySelector('.markdown-preview video')?.readyState >= 1)
      await page.waitForFunction(() => Math.abs(document.querySelector('.markdown-preview video').currentTime - 2) < 0.6)
      await shot('note-film')
      const fake = reading.locator('.live-embed[data-path="fake.pdf"]')
      await fake.scrollIntoViewIfNeeded()
      await fake.getByText(notPdf).waitFor()
      must((await fake.boundingBox()).height < 300, 'a sentence takes as much room as a PDF')
      must((await reading.locator('.embed-missing').count()) === 1, 'gone.pdf is not shown as missing')
      must((await reading.locator('.live-embed[data-path="page.html"]').count()) === 0, 'an HTML file has a place')
      await shot('note-end')
    })

    await step(at('the page is no wider than the screen'), async () => {
      const [wide, screen] = await reading.evaluate((one) => [one.parentElement.scrollWidth, one.parentElement.clientWidth])
      must(wide <= screen + 1, `the note is ${wide} px wide on ${screen} px`)
    })

    if (!touch) {
      await step(at('a sound goes on, and a PDF stays where it is, while the note is written beside them'), async () => {
        await page.locator('[aria-label="Split view"]').first().click()
        await page.locator('.cm-content').waitFor()
        const player = reading.locator('audio').first()
        await player.waitFor()
        await player.evaluate((one) => {
          one.muted = true
          window.player = one
          window.frameOfPdf = document.querySelector('.markdown-preview iframe')
          window.loads = 0
          window.frameOfPdf?.addEventListener('load', () => (window.loads += 1))
          return one.play()
        })
        await page.locator('.cm-line', { hasText: 'Some words first.' }).click()
        await page.keyboard.press('End')
        await page.keyboard.type(' And more.\n\nA new block.', { delay: 20 })
        await reading.getByText('A new block.').waitFor()
        const now = await page.evaluate(() => ({
          same: document.querySelector('.markdown-preview audio') === window.player,
          plays: !window.player.paused,
          frame: document.querySelector('.markdown-preview iframe') === window.frameOfPdf,
          loads: window.loads,
        }))
        must(now.same && now.plays, `the sound stopped: ${JSON.stringify(now)}`)
        must(now.frame && now.loads === 0, `the PDF was loaded again: ${JSON.stringify(now)}`)
      })
    }

    await step(at('a PDF in a tab'), async () => {
      await openFile('Report.pdf')
      if (!showsPdfs) {
        await view.getByText('This browser cannot show PDFs here.').waitFor()
        return 'no viewer in this browser'
      }
      await view.locator('iframe').waitFor()
      await page.waitForTimeout(1500)
      await shot('tab-pdf')
      const box = await view.locator('iframe').boundingBox()
      must(box.height > height / 2, `the frame is only ${box.height} px high`)
      return undefined
    })

    if (!touch && showsPdfs) {
      await step(at('the edge between two panes is dragged over a PDF'), async () => {
        await page.locator('.tab-bar').first().click()
        await page.keyboard.press('Control+\\')
        const edge = page.locator('.pane-resizer')
        await edge.waitFor()
        const from = await edge.boundingBox()
        const [x, y] = [from.x + from.width / 2, from.y + 300]
        await page.mouse.move(x, y)
        // Nor does it hear at once that it stands elsewhere now, with half the width.
        await page.waitForTimeout(150)
        await page.mouse.down()
        // The viewer runs in a process of its own, which hears a frame later that the mouse is not for it.
        await page.waitForTimeout(150)
        await page.mouse.move(x - 60, y, { steps: 8 })
        await page.waitForTimeout(150)
        await page.mouse.up()
        const moved = (await edge.boundingBox()).x - from.x
        must(Math.abs(moved + 60) < 5, `it moved ${moved} px`)
        await page.locator('.pane.is-active .tab-close').first().click()
        await edge.waitFor({ state: 'detached' })
      })
    }

    await step(at('a picture in a tab: larger, real size, fits'), async () => {
      await openFile('logo.svg')
      const picture = view.locator('.file-picture img')
      await picture.waitFor()
      const wide = async () => Math.round((await picture.boundingBox()).width)
      await shot('tab-picture')
      const fitted = await wide()
      must(fitted <= width, `it is ${fitted} px wide`)
      await view.getByRole('button', { name: 'Real size' }).click()
      must((await wide()) === 400, `the real size is ${await wide()} px`)
      await view.getByRole('button', { name: 'Larger' }).click()
      must((await wide()) === 500, `larger is ${await wide()} px`)
      await view.getByRole('button', { name: 'Fit' }).click()
      must((await wide()) === fitted, 'it does not fit again')
      const src = await picture.getAttribute('src')
      must(src.startsWith('data:image/svg+xml'), `an SVG has the address ${src.slice(0, 40)}`)
      return `${fitted} px when it fits`
    })

    await step(at('a text, an HTML file, and a page that calls itself a picture'), async () => {
      await openFile('data.csv')
      must((await view.locator('pre').textContent()).includes('<script>x</script>'), 'the text is not shown as it is')
      await shot('tab-text')
      await openFile('page.html')
      await view.getByText('SpaceLink cannot show this kind of file.').waitFor()
      await shot('tab-html')
      await openFile('cat.png')
      await openFile('fake.pdf')
      await view.getByText(notPdf).waitFor()
      must((await view.locator('iframe').count()) === 0, 'it is in a frame')
      await page.waitForTimeout(500)
    })

    await step(at('every button is large enough to touch, and has a name'), async () => {
      await openFile('logo.svg')
      const small = await view.locator('button').evaluateAll(
        (all, least) =>
          all
            .map((one) => ({ name: one.getAttribute('aria-label') ?? one.textContent, height: one.getBoundingClientRect().height }))
            .filter((one) => !one.name || one.height < least),
        touch ? 40 : 24,
      )
      must(small.length === 0, JSON.stringify(small))
    })

    await step(at('no script in any of them has run'), async () => {
      const [saved, here] = await page.evaluate(() => [localStorage.getItem('stolen'), window.stolen])
      must(saved === null && here === undefined, 'a file read the storage of the app')
      // The script of the PDF is run by the viewer, and finds nothing of the app there.
      const reached = dialogs.filter((text) => text !== 'undefined,undefined,undefined')
      must(reached.length === 0, `a file opened a dialog: ${reached[0]}`)
      must(!asked.some((url) => url.includes('stolen')), 'a file sent something')
      // And opened on its own, as "Open image in new tab" does it: the picture is all there is.
      await openFile('logo.svg')
      const src = await view.locator('.file-picture img').getAttribute('src')
      const alone = await context.newPage()
      await alone.goto(src).catch(() => undefined)
      await alone.waitForTimeout(500)
      const origins = await alone.evaluate(() => window.origin).catch(() => 'null')
      await alone.close()
      must(origins !== origin, 'an SVG opened on its own is part of the app')
      must((await page.evaluate(() => localStorage.getItem('stolen'))) === null, 'an SVG opened on its own read the storage')
    })
  } finally {
    await context?.close()
    if (server) {
      // It still writes its history while it goes.
      const gone = new Promise((done) => server.once('exit', done))
      server.kill()
      await gone
    }
    await rm(folder, { recursive: true, force: true })
  }
}

if (SHOTS) await mkdir(SHOTS, { recursive: true })
// The whole browser and not the small one Playwright takes for tests: only that one can show a PDF.
const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : { channel: 'chromium' }), args: ARGS })
try {
  await walk(browser, { name: 'desktop', width: 1280, height: 900, touch: false, theme: 'dark' })
  await walk(browser, { name: 'phone', width: 390, height: 844, touch: true, theme: 'light' })
} finally {
  await browser.close()
}
process.exit(report(problems, 'media') ? 1 : 0)
