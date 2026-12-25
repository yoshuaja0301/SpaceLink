/**
 * Diagrams, code in colours, tasks with nine states and text from right to left:
 * what the reading view draws, and what a website made of it shows.
 *
 * A diagram is text, and text comes from anybody. So the first thing here is
 * that Mermaid stays outside: it draws in a worker, the page gets a picture that
 * holds nothing but shapes and words, and a note that tries the usual tricks
 * asks no other computer for anything. Then what it is for: all fourteen kinds,
 * light and dark, by keyboard and by touch, with the network down, and when the
 * drawing never ends. A tick is text in a file, so it is read from the disk.
 *
 * The whole of it runs twice, on a desktop and on a screen as wide as a phone,
 * and the drawing once more in Firefox and WebKit where they are installed.
 * `08-sync-server.mjs` says why the server picks its own port.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readReady, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { hasEngine, launchEngine, must, report, step } from './lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(here, '..', 'dist')
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')
const KINDS = JSON.parse(await readFile(join(here, '..', 'src', 'core', 'diagram', 'samples.json'), 'utf8'))

const fence = (info, text) => `\`\`\`${info}\n${text}\n\`\`\`\n`
const CODE = {
  js: 'const a = "<b>" // so\nexport function f(x) { return a + 1 }',
  python: 'def f(x):\n    """Say"""\n    return x + 1  # one',
  rust: 'fn main() { let a: u8 = 1; println!("{a}"); }',
  json: '{ "a": [1, true, null] }',
  yaml: 'a: 1\nb: "two"',
  bash: 'for f in *.md; do echo "$f"; done',
  sql: "SELECT a FROM b WHERE c = 'd' AND e > 1",
  diff: '-one\n+two\n three',
  cobolish: 'not a language <here>',
}
const FLOW = ['flowchart LR', '  A["[[Work/Beds|the beds]]"] --> B{Ready?}', '  B -->|yes| Plain', '  B -->|no| C[Wait]', '  class Plain internal-link']
const SIGNS = [[' ', 'to do'], ['/', 'half done'], ['>', 'moved'], ['<', 'planned'], ['x', 'done'], ['-', 'dropped'], ['?', 'question'], ['!', 'important'], ['*', 'starred']]

const hostile = (web) => ({
  rights: `%%{init: {"securityLevel":"loose","htmlLabels":true,"themeVariables":{"primaryColor":"url(${web}/a)"}}}%%\nflowchart LR\n A-->B`,
  sheet: `%%{init: {"themeCSS":"@import url(${web}/x.css); *{background:url(${web}/y)}"}}%%\nflowchart LR\n A-->B`,
  handler: `flowchart LR\n A["<img src=${web}/h onerror=alert(1)>"]-->B`,
  script: 'flowchart LR\n A["</text><script>alert(1)</script>"]-->B["</svg><script>alert(1)</script>"]',
  click: `flowchart LR\n A-->B\n click A "javascript:alert(1)"\n click B href "${web}/c"`,
  picture: `flowchart LR\n A@{ img: "${web}/p.png", label: "x", w: 60, h: 60 }-->B`,
  fill: `flowchart LR\n A-->B\n style A fill:url(${web}/f)`,
  stroke: `flowchart LR\n A-->B\n classDef k stroke:url(${web}/s)\n class A k`,
  letters: `flowchart LR\n${' A-->B\n'.repeat(8600)}`,
})

const problems = []

/** The files of a zip that is not packed, by their names. */
function filesIn(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  const files = new Map()
  let at = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    const [size, name, start] = [zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)]
    const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28)
    files.set(zip.toString('utf8', at + 46, at + 46 + name), zip.subarray(from, from + size))
    at += 46 + name
  }
  return files
}

async function walk(browser, { name, width, height, touch, theme }) {
  console.log(`== 34. diagrams and code — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-diagrams-e2e-'))
  const folder = join(scratch, 'Notes')
  const onDisk = (note) => readFile(join(folder, note), 'utf8')
  const contexts = []
  const servers = []
  let server
  /** Another website, which must never be asked. */
  let asked = 0

  const write = async (path, text) => {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), text)
  }

  try {
    const web = await new Promise((done) => {
      const one = createServer((_, response) => ((asked += 1), response.end('x')))
      servers.push(one)
      one.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${one.address().port}`))
    })
    await write('Plain.md', 'Only words, and [[Flow]].\n')
    await write('Work/Beds.md', 'Carrots.\n')
    await write('Kinds.md', Object.entries(KINDS).map(([kind, text]) => `## ${kind}\n\n${fence('mermaid', text)}`).join('\n'))
    await write('Flow.md', `# Flow\n\n${fence('mermaid', FLOW.join('\n'))}\nAfter it.\n`)
    await write('Hostile.md', Object.entries(hostile(web)).map(([one, text]) => `## ${one}\n\n${fence('mermaid', text)}`).join('\n'))
    await write('Code.md', Object.entries(CODE).map(([one, text]) => `## ${one}\n\n${fence(one, text)}`).join('\n'))
    await write('Tasks.md', `${SIGNS.map(([sign, words]) => `- [${sign}] ${words}`).join('\n')}\n- [~] no task\n`)
    await write('Right.md', '## مرحبا\n\nهذا نص مع `code()` فيه.\n\nIn English.\n\n- واحد\n- اثنان\n\n> اقتباس\n\n| اسم | عدد |\n| --- | --- |\n| تفاح | 3 |\n')
    await write('Lines.md', 'one\ntwo\n')
    for (const [note, word] of [['Many', 'one'], ['Plenty', 'other']]) await write(`${note}.md`, Array.from({ length: 230 }, (_, at) => fence('mermaid', `flowchart LR\n A${at}[${word} ${at}]-->B`)).join('\n'))
    await write('Never.md', `${fence('mermaid', 'pie title Never seen\n "a": 1\n "b": 2')}\n${fence('go', 'func main() { return }')}\n$x^2$\n`)
    await write(
      'Site/Start.md',
      `${fence('mermaid', FLOW.join('\n').replace('Work/Beds', 'Site/Beds'))}\n${fence('mermaid', 'pie\n "a": 1\n "b": 2')}\n${fence('mermaid', 'flowchart LR\n A-->[oops')}\n` +
        `${fence('js', CODE.js)}\n- [/] half\n- [x] all\n\nمرحبا\n\n${Object.entries(hostile(web)).map(([, text]) => fence('mermaid', text)).join('\n')}`,
    )
    await write('Site/Beds.md', 'Carrots.\n')
    await write('Endless.md', `${fence('mermaid', 'flowchart LR\n A-->B')}\nafter\n`)

    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, '--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json'), '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    const isDrawer = (url) => /\/assets\/worker-[^/]*\.js$/.test(url)

    const device = async ({ prepare, ...options } = {}) => {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, ...(touch && browser.browserType().name() !== 'firefox' && { isMobile: true }), ...options })
      contexts.push(context)
      context.setDefaultTimeout(15_000)
      await prepare?.(context)
      const page = await context.newPage()
      page.asked = []
      // Not what is fetched beforehand, for when there is no network.
      context.on('request', (request) => request.serviceWorker() ?? page.asked.push(request.url()))
      page.on('dialog', (dialog) => (problems.push(`[${name}] a dialog: ${dialog.message()}`), dialog.dismiss()))
      page.on('pageerror', (error) => problems.push(`[${name}] PAGEERROR: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error' && !/ERR_INTERNET_DISCONNECTED/.test(message.text())) problems.push(`[${name}] CONSOLE: ${message.text()}`)
      })
      page.on('response', (response) => {
        if (response.status() >= 400) problems.push(`[${name}] HTTP ${response.status()} ${response.url()}`)
      })
      await page.goto(origin, { waitUntil: 'networkidle' })
      await page.waitForSelector('.statusbar', { timeout: 40_000 })
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
      await page.locator('.vault-picker-option[data-choice="remote"]').click()
      await page.getByLabel('Server address').fill(origin)
      await page.getByRole('radio', { name: 'Access token' }).click()
      await page.getByLabel('Access token').fill(TOKEN)
      await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
      await page.locator('.vault-picker').waitFor({ state: 'detached' })
      return page
    }
    const eventually = async (page, check, what) => {
      const deadline = Date.now() + 15_000
      while (!(await check())) {
        must(Date.now() < deadline, typeof what === 'function' ? await what() : what)
        await page.waitForTimeout(100)
      }
    }
    const press = (target) => (touch ? target.tap() : target.click())
    const mode = async (page, which) => {
      const button = page.locator(`[aria-label="${which} view"]`).first()
      if ((await button.getAttribute('aria-pressed')) !== 'true') await press(button)
    }
    const read = async (page, note, which = 'Preview') => {
      await page.keyboard.press('Control+p')
      await page.locator('.palette-input').first().waitFor()
      await page.keyboard.type(note)
      await page.waitForTimeout(450)
      await page.keyboard.press('Enter')
      await page.locator('.tab.is-active .tab-title', { hasText: note }).first().waitFor()
      await mode(page, which)
      await page.locator(which === 'Edit' ? '.cm-content' : '.markdown-preview').first().waitFor()
    }
    const pictures = (page) => page.locator('.markdown-preview img.diagram-picture')
    const drawn = (page, count) =>
      eventually(
        page,
        () => pictures(page).evaluateAll((all, wanted) => all.length === wanted && all.every((one) => one.complete && one.naturalWidth > 0), count),
        async () => `${await pictures(page).count()} of ${count} are drawn`,
      )
    const wear = (page, which) => page.evaluate((one) => void (document.documentElement.dataset.theme = one), which)
    const shot = async (page, what, target = page) => {
      if (!SHOTS) return
      for (const one of ['light', 'dark']) {
        await wear(page, one)
        await page.waitForTimeout(500)
        await target.screenshot({ path: join(SHOTS, `${name}-${what}-${one}.png`) })
      }
      await wear(page, theme)
      await page.waitForTimeout(300)
    }

    const page = await device()

    await step(at('a note without a diagram fetches nothing that draws one'), async () => {
      await read(page, 'Plain')
      await page.waitForTimeout(800)
      const found = page.asked.filter(isDrawer)
      must(found.length === 0, `it asked for ${found}`)
      const before = page.asked.length
      await read(page, 'Lines')
      return `${before} requests before`
    })

    await step(at('all fourteen kinds are drawn, as pictures and not as part of the page'), async () => {
      await read(page, 'Kinds')
      await drawn(page, 14)
      must(page.asked.some(isDrawer), 'no worker was asked for, so this looks for the wrong name')
      const { inPage, alts, wide } = await page.evaluate(() => ({
        inPage: document.querySelectorAll('.markdown-preview svg:not(.heading-anchor svg):not(.icon)').length,
        alts: [...document.querySelectorAll('img.diagram-picture')].map((one) => one.alt),
        wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }))
      must(inPage === 0, `${inPage} drawings are part of the page`)
      must(alts.every((alt) => /^[A-Z][\w ]+(: .+)?$/.test(alt)), `they are called ${JSON.stringify(alts)}`)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      if (SHOTS) {
        const figures = page.locator('.markdown-preview figure.diagram')
        for (const [i, kind] of Object.keys(KINDS).entries()) await shot(page, `kind-${kind}`, figures.nth(i))
      }
    })

    await step(at('a note with 230 of them comes to an end, and one that is left does not go on'), async () => {
      const busy = () =>
        page.evaluate(async () => {
          let frames = 0
          let isOver = false
          setTimeout(() => (isOver = true), 1000)
          let longest = 0
          for (let last = performance.now(); !isOver; frames += 1) {
            await new Promise((done) => setTimeout(done))
            longest = Math.max(longest, performance.now() - last)
            last = performance.now()
          }
          return Math.round(longest)
        })
      const started = Date.now()
      await read(page, 'Many')
      await page.waitForFunction(() => document.querySelectorAll('.markdown-preview img.diagram-picture').length === 230, null, { timeout: 90_000 })
      const took = Date.now() - started
      await page.waitForTimeout(500)
      const srcs = () => pictures(page).evaluateAll((all) => all.map((one) => one.src).join())
      const before = await srcs()
      await page.waitForTimeout(1500)
      must((await srcs()) === before, 'they are still drawn anew')
      const longest = await busy()
      must(longest < 300, `the page is still held for ${longest} ms`)
      await read(page, 'Plenty')
      await pictures(page).first().waitFor()
      await read(page, 'Plain')
      await page.waitForTimeout(6000)
      const after = await busy()
      must(after < 300, `after it was left the page is held for ${after} ms`)
      return `${took} ms`
    })

    await step(at('it changes its colours with the app'), async () => {
      const srcs = () => pictures(page).evaluateAll((all) => all.map((one) => one.src))
      const before = await srcs()
      await wear(page, theme === 'dark' ? 'light' : 'dark')
      await eventually(page, async () => (await srcs()).every((src, i) => src !== before[i]), 'some kept the colours of before')
      await wear(page, theme)
      await eventually(page, async () => (await srcs()).every((src, i) => src === before[i]), 'they did not come back')
    })

    await step(at('notes named in a diagram are links under it, and its source is one press away'), async () => {
      await read(page, 'Flow')
      await drawn(page, 1)
      const links = page.locator('.diagram-links a')
      must((await links.allInnerTexts()).join() === 'the beds,Plain', `the links are ${await links.allInnerTexts()}`)
      const summary = page.locator('.diagram-source > summary')
      await shot(page, 'flow')
      if (touch) {
        for (const one of [summary, links.first()]) {
          const { height: high } = await one.boundingBox()
          must(high >= 39.5, `one of them is ${high}px high`)
        }
        await summary.tap()
      } else {
        await summary.focus()
        await page.keyboard.press('Enter')
      }
      const source = page.locator('.diagram-source pre')
      await source.waitFor()
      must((await source.innerText()).trim() === FLOW.join('\n'), await source.innerText())
      if (touch) await links.first().tap()
      else {
        await links.first().focus()
        await page.keyboard.press('Enter')
      }
      await page.locator('.tab.is-active .tab-title', { hasText: 'Beds' }).first().waitFor()
    })

    await step(at('a mistake keeps the last picture and says where it is'), async () => {
      await read(page, 'Flow')
      await drawn(page, 1)
      const right = await onDisk('Flow.md')
      await write('Flow.md', right.replace('C[Wait]', 'C[Wait] --> [oops'))
      const said = page.locator('.markdown-preview .diagram-problem')
      await said.waitFor()
      const text = await said.innerText()
      must(/^There is a mistake in line \d: .+ The picture is from before it\.$/.test(text), `it says ${text}`)
      await drawn(page, 1)
      await shot(page, 'mistake')
      await write('Flow.md', right)
      await said.waitFor({ state: 'detached' })
      return text
    })

    await step(at('a note that tries everything runs nothing and asks nobody'), async () => {
      const before = page.asked.length
      await read(page, 'Hostile')
      // What is refused has a sentence, and the rest is a picture.
      await eventually(page, async () => (await page.locator('.markdown-preview .diagram').count()) === 9, async () => `${await page.locator('.markdown-preview .diagram').count()} of 9`)
      const inside = await pictures(page).evaluateAll((all) => all.map((one) => atob(one.src.split(',')[1])))
      must(inside.length >= 6, `only ${inside.length} are drawn`)
      for (const svg of inside) {
        const tags = [...svg.matchAll(/<[^>]*>/g)].join('\n')
        must(!/<(script|style|image|a|use|foreignObject)\b|\son\w+=|href|url\((?!#)|:\/\/(?!www\.w3\.org)/i.test(tags), `one holds ${tags.slice(0, 200)}`)
      }
      await page.getByText('This diagram is too large to be drawn here.').waitFor()
      await page.waitForTimeout(500)
      const away = page.asked.slice(before).filter((url) => !url.startsWith(origin) && !/^(?:blob|data):/.test(url))
      must(away.length === 0 && asked === 0, `it asked ${away} ${asked}`)
      await shot(page, 'hostile')
      return `${inside.length} drawn`
    })

    await step(at('code has its colours, and every letter it had'), async () => {
      await read(page, 'Code')
      const colours = page.locator('.markdown-preview pre code')
      await eventually(page, () => colours.evaluateAll((all) => all.slice(0, 8).every((one) => one.querySelector('[class^="tok-"]'))), 'some are still plain')
      const texts = await colours.evaluateAll((all) => all.map((one) => one.textContent))
      Object.values(CODE).forEach((text, i) => must(texts[i] === `${text}\n`, `${Object.keys(CODE)[i]} reads ${texts[i]}`))
      must((await colours.nth(8).locator('span').count()) === 0, 'a language nobody knows has colours')
      const keyword = await page.locator('.tok-keyword').first().evaluate((one) => [getComputedStyle(one).color, getComputedStyle(one.parentElement).color])
      must(keyword[0] !== keyword[1], 'a keyword has the colour of the rest')
      await shot(page, 'code')
    })

    await step(at('nine states of a task, each with a name, and a tick reaches the file'), async () => {
      await read(page, 'Tasks')
      const boxes = page.locator('.markdown-preview input[type="checkbox"]')
      must((await boxes.count()) === 9, `${await boxes.count()} boxes`)
      const names = await boxes.evaluateAll((all) => all.map((one) => one.ariaLabel || one.title))
      must(new Set(names).size === 9 && names.every(Boolean), `they are called ${names}`)
      await shot(page, 'tasks')
      await press(boxes.nth(1))
      await eventually(page, async () => (await onDisk('Tasks.md')).includes('- [x] half done'), async () => `the file holds ${await onDisk('Tasks.md')}`)
      await press(boxes.nth(5))
      await eventually(page, async () => (await onDisk('Tasks.md')).includes('- [ ] dropped'), async () => `the file holds ${await onDisk('Tasks.md')}`)
      const text = (await onDisk('Tasks.md')).split('\n')
      must(text[2] === '- [>] moved' && text[9] === '- [~] no task', `other lines changed: ${text}`)
      return names.join(', ')
    })

    await step(at('Arabic goes from right to left, and code in it from left to right'), async () => {
      await read(page, 'Right')
      const sides = await page.evaluate(() => {
        const is = (selector) => getComputedStyle(document.querySelector(`.markdown-preview ${selector}`)).direction
        const [first, second] = document.querySelectorAll('.markdown-preview p')
        return [is('h2'), getComputedStyle(first).direction, getComputedStyle(second).direction, is('ul'), is('blockquote'), is('table')].join()
      })
      must(sides === 'rtl,rtl,ltr,rtl,rtl,rtl', sides)
      await shot(page, 'right')
    })

    const command = async (page, title) => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette-input').first()
      await field.waitFor()
      await field.fill(title)
      await press(page.getByRole('option', { name: title }).first())
    }

    await step(at('a diagram is on a slide, in the card of a link, and light on paper'), async () => {
      await read(page, 'Flow')
      await drawn(page, 1)
      await command(page, 'Start presentation')
      const slide = page.locator('.slides-stage .diagram-picture')
      await slide.waitFor()
      const [inside, stage] = [await slide.boundingBox(), await page.locator('.slides-stage').boundingBox()]
      must(inside.y + inside.height <= stage.y + stage.height + 1, 'it is lower than the slide')
      await shot(page, 'slide')
      await page.keyboard.press('Escape')
      await page.locator('.slides').waitFor({ state: 'detached' })
      if (!touch) {
        await read(page, 'Plain')
        await page.locator('.markdown-preview a', { hasText: 'Flow' }).first().hover()
        await page.locator('.hover-card .diagram-picture').waitFor()
        await shot(page, 'card')
        await page.mouse.move(2, 2)
      }
      // As the print window does it, from the editor, in a dark page.
      await wear(page, 'dark')
      await read(page, 'Kinds', 'Edit')
      await page.evaluate(() => {
        window.print = () => {
          dispatchEvent(new Event('beforeprint'))
          const all = [...document.querySelectorAll('.preview-host .diagram-picture')]
          const light = all.filter((one) => one.dataset.dark && one.src !== one.dataset.dark).length
          window.printed = { all: all.length, light, turned: all.filter((one) => one.style.filter).length }
          dispatchEvent(new Event('afterprint'))
        }
      })
      await command(page, 'Print current note')
      await page.waitForFunction(() => window.printed)
      const { all, light, turned } = await page.evaluate(() => window.printed)
      must(all === 14 && light + turned === 14, `${all} on paper, ${light} light and ${turned} turned light`)
      await wear(page, theme)
      return `${light} drawn for paper, ${turned} turned`
    })

    await step(at('a line break is one when that is chosen'), async () => {
      const breaks = () => page.locator('.markdown-preview p br').count()
      await read(page, 'Lines')
      must((await breaks()) === 0, 'it is one from the start')
      const choose = (strict) =>
        page.evaluate((one) => localStorage.setItem('spacelink.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('spacelink.settings') ?? '{}'), strictLineBreaks: one })), strict)
      await choose(false)
      await page.reload()
      await page.locator('.statusbar').waitFor()
      await read(page, 'Lines')
      must((await breaks()) === 1, 'it is none')
      await choose(true)
      await page.reload()
      await page.locator('.statusbar').waitFor()
    })

    await step(at('a drawing without end is stopped after five seconds, and its source is there'), async () => {
      const slow = await device({
        serviceWorkers: 'block',
        prepare: (context) =>
          context.route(isDrawer, (route) =>
            route.fulfill({ contentType: 'text/javascript', body: 'onmessage = () => { postMessage(null); for (;;); }' }),
          ),
      })
      await read(slow, 'Endless')
      const started = Date.now()
      await slow.getByText('This diagram took too long to draw.').waitFor()
      const took = Date.now() - started
      must(took > 3000 && took < 9000, `it took ${took} ms`)
      must((await slow.locator('.diagram pre').innerText()).includes('A-->B'), 'the source is not there')
      await eventually(slow, () => slow.workers().length === 0, 'the worker still runs')
      await slow.context().close()
      return `${took} ms`
    })

    await step(at('after one visit it draws with the network down, in a note never opened before'), async () => {
      const visitor = await device()
      await visitor.evaluate(async () => {
        await navigator.serviceWorker.ready
        const wanted = async () => {
          for (const name of await caches.keys()) if ((await (await caches.open(name)).keys()).some(({ url }) => /\/worker-/.test(url))) return true
          return false
        }
        while (!(await wanted())) await new Promise((done) => setTimeout(done, 200))
      })
      await visitor.waitForTimeout(500)
      await visitor.context().setOffline(true)
      await read(visitor, 'Never')
      await drawn(visitor, 1)
      await visitor.locator('.markdown-preview .tok-keyword').first().waitFor()
      await visitor.locator('.markdown-preview .katex').first().waitFor()
      await visitor.context().setOffline(false)
      await visitor.context().close()
    })

    await step(at('a website shows diagrams as files, code in colours and the states of tasks, and nothing runs'), async () => {
      await read(page, 'Start')
      await command(page, 'Make a website of this folder')
      const dialog = page.getByRole('dialog', { name: /^Make a website of/ })
      const button = dialog.locator('button:not([aria-disabled="true"])', { hasText: /^Make the zip( anyway)?$/ })
      await button.waitFor()
      const [download] = await Promise.all([page.waitForEvent('download'), press(button)])
      const site = filesIn(await readFile(await download.path()))
      const drawings = [...site.keys()].filter((one) => one.endsWith('.svg'))
      must(drawings.length >= 16 && drawings.every((one) => /^diagrams\/\d+(-dark)?\.svg$/.test(one)), `the drawings are ${drawings}`)
      const main = 'index.html'
      for (const one of drawings) {
        const tags = [...String(site.get(one)).matchAll(/<[^>]*>/g)].join('\n')
        must(!/<(script|style|image|a|use|foreignObject)\b|\son\w+=|\sstyle=|href=|url\((?!#)|:\/\/(?!www\.w3\.org)/i.test(tags), `${one} holds something it should not`)
      }
      const types = { html: 'text/html; charset=utf-8', css: 'text/css', svg: 'image/svg+xml' }
      const own = await new Promise((done) => {
        const one = createServer((request, response) => {
          const data = site.get(request.url.slice(1))
          response.writeHead(data ? 200 : 404, { 'content-type': types[request.url.split('.').at(-1)] ?? 'text/plain' }).end(data)
        })
        servers.push(one)
        one.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${one.address().port}`))
      })
      for (const colorScheme of ['light', 'dark']) {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme, hasTouch: touch })
        contexts.push(context)
        const reader = await context.newPage()
        const said = []
        reader.on('console', (message) => said.push(message.text()))
        reader.on('request', (request) => request.url().startsWith(own) || /^data:/.test(request.url()) || said.push(`asked ${request.url()}`))
        await reader.goto(`${own}/${main}`)
        const seen = await reader.evaluate(() => ({
          broken: [...document.images].filter((one) => !one.naturalWidth).length,
          shown: [...document.images].map((one) => one.currentSrc),
          keyword: getComputedStyle(document.querySelector('.tok-keyword')).color,
          text: getComputedStyle(document.querySelector('pre')).color,
          states: [...document.querySelectorAll('.task-item [aria-label]')].map((one) => one.getAttribute('aria-label')).join(),
          links: [...document.querySelectorAll('.diagram-links a')].map((one) => one.textContent).join(),
          bad: [...document.querySelectorAll('*')].flatMap((one) => [...one.attributes].map(({ name, value }) => `${name}=${value}`)).filter((one) => /^(on|style|data-)|^\w+=\s*javascript:/i.test(one)).join(),
          scripts: document.scripts.length,
          source: document.querySelector('main').textContent.includes('A-->[oops'),
          wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }))
        must(seen.broken === 0, `${seen.broken} pictures are not shown`)
        must(seen.shown.every((one) => one.endsWith('-dark.svg') === (colorScheme === 'dark')), `in ${colorScheme} it shows ${seen.shown[0]}`)
        must(seen.keyword !== seen.text, 'a keyword has the colour of the rest')
        must(seen.states === 'Half done,Done', `the states are ${seen.states}`)
        must(seen.links === 'the beds', `the links are ${seen.links}`)
        must(seen.bad === '' && seen.scripts === 0, `it holds ${seen.bad}, ${seen.scripts} scripts`)
        must(seen.source, 'the one with a mistake is not shown as its text')
        must(seen.wide <= 0, `the page is ${seen.wide}px wider than the screen`)
        must(said.length === 0 && asked === 0, `it said ${said}`)
        if (SHOTS) await reader.screenshot({ path: join(SHOTS, `${name}-website-${colorScheme}.png`), fullPage: true })
        if (!touch) {
          await reader.locator('.diagram-links a').first().click()
          must(new URL(reader.url()).pathname === '/beds.html', reader.url())
        }
      }
      return `${drawings.length} drawings`
    })
  } catch (error) {
    problems.push(`[${name}] ${error.stack ?? error}`)
  } finally {
    for (const context of contexts) await context.close()
    for (const one of servers) one.close()
    if (server && server.exitCode === null) {
      // It writes the last of the history as it goes.
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

for (const engine of ['chromium', 'firefox', 'webkit']) {
  if (!(await hasEngine(engine))) {
    console.log(`== 34. ${engine}: not installed, skipping ==`)
    continue
  }
  const browser = await launchEngine(engine)
  const said = engine === 'chromium' ? '' : `${engine} `
  try {
    await walk(browser, { name: `${said}desktop`, width: 1280, height: 860, touch: false, theme: 'light' })
    await walk(browser, { name: `${said}phone`, width: 390, height: 844, touch: true, theme: 'dark' })
  } finally {
    await browser.close()
  }
}

process.exitCode = report(problems, 'diagrams and code') > 0 ? 1 : 0
