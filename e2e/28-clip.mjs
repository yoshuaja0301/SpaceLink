/**
 * Saving a page from the web: with the bookmark, by pasting, and from the share
 * sheet of a phone.
 *
 * The bookmark is the real one, taken from the settings and run in a page of
 * another origin, also in one that has changed what it calls and in one that
 * forbids almost everything. What comes of it is only ever shown until Save is
 * pressed, nothing in it may mean anything in the notes, and no picture of the
 * page is asked for. The share sheet is played by a form on another page: the
 * browser sends the same request.
 *
 * The whole of it runs twice, on a desktop and on a screen as wide as a phone.
 */
import { join } from 'node:path'

import { chromium } from 'playwright'

import { ARGS, CHROME, must, report, step } from './lib.mjs'
import { SIZES, TOKEN, connected, eventually, forFingers, on, signIn, start } from './outsideApp.mjs'

const problems = []
/** For looking at: a folder for pictures. */
const SHOTS = process.env.SPACELINK_E2E_SHOTS

const ARTICLE = `<!doctype html><title>Raised beds: a guide</title>
  <nav>Menu</nav>
  <article>
    <h1>Raised beds: a guide</h1>
    <p id="first">Fill them in <b>April</b>. See <a href="/more_soil">more soil</a>.</p>
    <h2>What means harm</h2>
    <p>[[Secret]] %%hidden #tag <span>![x](https://tracker.example/p.gif)</span></p>
    <p>---</p>
    <script>window.ran = 1</script>
    <img src="/cat.png" alt="a cat" onerror="window.failed = 1">
    <ul><li>Wood</li><li>Soil</li></ul>
  </article>`

async function walk(browser, size) {
  console.log(`== 28. clip — ${size.name}, ${size.width} px ==`)
  const at = (what) => `${size.name}: ${what}`
  const form = (app, fields) => `<!doctype html><title>Share</title><form action="${app}share" method="post" enctype="multipart/form-data">
      ${Object.entries(fields).map(([name, value]) => `<textarea name="${name}">${value}</textarea>`).join('')}<button>Share</button></form>`
  const pages = (app) => ({
    '/beds': ARTICLE,
    '/cat.png': { html: '', headers: { 'content-type': 'image/png' } },
    '/strict': { html: ARTICLE, headers: { 'content-security-policy': "default-src 'none'; sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox", 'cross-origin-opener-policy': 'same-origin' } },
    '/hostile': `${ARTICLE}<script>
      const open = window.open
      window.asked = []
      window.open = (address, ...rest) => {
        window.asked.push(address)
        for (let count = 0; count < 3; count += 1) open(address + '&text=x&vault=Home', ...rest)
      }
      window.getSelection = () => ({ rangeCount: 0 })
    </script>`,
    '/share': form(app, { title: 'Raised beds', text: 'Look at this\nhttps://example.org/beds_2', url: '' }),
    '/share-text': form(app, { title: '', text: 'Buy milk', url: '' }),
    '/share-one': form(app, { title: '', text: 'One', url: '' }),
    '/share-two': form(app, { title: '', text: 'Two', url: '' }),
    '/share-none': form(app, { title: '', text: '', url: '' }),
  })
  const world = await start({ notes: { 'Home.md': '# Home\n', 'Clips/Old.md': 'x\n' }, pages, problems, size })
  const { app, elsewhere, onDisk } = world

  try {
    const context = await world.newBrowser(browser, { permissions: ['clipboard-read', 'clipboard-write'], expected: /Content Security Policy|sandbox/ })
    let page = await context.newPage()
    await signIn(page, app, TOKEN)
    const shot = async (name) => {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${size.name}-${name}.png`) })
    }
    const day = await page.evaluate(() => [new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate()].map((part) => String(part).padStart(2, '0')).join('-'))

    let bookmark
    await step(at('the settings give the bookmark, and a folder for what it saves'), async () => {
      await on(page).run('Open settings')
      const modal = page.locator('.modal')
      const link = modal.getByRole('link', { name: 'Save to SpaceLink' })
      await link.scrollIntoViewIfNeeded()
      bookmark = await link.getAttribute('href')
      must(decodeURIComponent(bookmark).includes(`"${app}"`) && !bookmark.includes(TOKEN), 'it names something else than this server')
      await link.click()
      await on(page).toast('Drag this to your bookmarks bar.').waitFor()
      await modal.getByRole('button', { name: 'Copy it instead' }).click()
      await on(page).toast('Copied. Make a bookmark and paste this as its address.').waitFor()
      must((await page.evaluate(() => navigator.clipboard.readText())) === bookmark, 'something else was copied')
      await modal.getByLabel('Folder for saved pages').selectOption('Clips')
      for (const one of size.touch ? [link, modal.getByRole('button', { name: 'Copy it instead' })] : []) {
        must((await one.boundingBox()).height >= 40, 'too low for a finger')
      }
      await shot('settings')
      await page.keyboard.press('Escape')
      await on(page).gone()
    })

    /** Press the bookmark on a page of another origin, as the browser does it: `%` undone, whatever the page forbids. */
    const clip = async (path, before = () => {}) => {
      const other = await context.newPage()
      await other.goto(elsewhere + path)
      await other.evaluate(before)
      const [opened] = await Promise.all([
        context.waitForEvent('page'),
        other.evaluate((code) => void (0, eval)(code), decodeURIComponent(bookmark.slice('javascript:'.length))),
      ])
      await connected(opened)
      return { opened, other }
    }

    await step(at('the whole article becomes a note, and nothing in it means anything here'), async () => {
      const { opened, other } = await clip('beds')
      page = opened
      const { dialog, text, field, press, gone, active } = on(page)
      await dialog.getByText(`From ${new URL(elsewhere).host}. Nothing is saved until you press Save.`).waitFor()
      must((await field('Folder').inputValue()) === 'Clips', 'it goes to another folder')
      const markdown = await text.inputValue()
      must(!/Menu|(?<!\\)\[\[|(?<!\\)%%|(?<!\\)#tag|^---/m.test(markdown), `the text is ${markdown}`)
      must(markdown.includes(`[more soil](${elsewhere}more_soil)`) && markdown.includes('- Wood'), `the text is ${markdown}`)
      await dialog.getByLabel(/^Show the picture of the page/).check()
      must((await text.inputValue()).includes(`![a cat](${elsewhere}cat.png)`), 'the picture is no picture')
      await dialog.getByLabel(/^Show the picture of the page/).uncheck()
      await page.waitForTimeout(600)
      if (size.touch) await forFingers(dialog)
      await shot('clip')
      await press('Save')
      await gone()
      await active('Raised beds a guide')
      const saved = `---\nsource: ${elsewhere}beds\nclipped: ${day}\n---\n\n${markdown}\n`
      await eventually(async () => (await onDisk('Clips/Raised beds a guide.md')) === saved, async () => `it holds ${await onDisk('Clips/Raised beds a guide.md')}`)
      must((await page.locator('.preview-host img, .cm-content img').count()) === 0, 'it shows the picture')
      await page.close()
      await other.close()
    })

    await step(at('only what is selected, also from a page that forbids nearly everything'), async () => {
      const { opened, other } = await clip('strict', () => getSelection().selectAllChildren(document.querySelector('#first')))
      page = opened
      const { text, press, gone } = on(page)
      await text.waitFor()
      must((await text.inputValue()) === `Fill them in **April**. See [more soil](${elsewhere}more_soil).`, `the text is ${await text.inputValue()}`)
      await press('Cancel')
      await gone()
      await page.close()
      await other.close()
    })

    await step(at('a page that turns the bookmark against the reader learns an address, and writes nothing'), async () => {
      const before = await world.files()
      const { opened, other } = await clip('hostile')
      await on(opened).button('Save').waitFor()
      await other.waitForTimeout(800)
      const asked = await other.evaluate(() => window.asked)
      must(asked.length === 1 && asked[0].startsWith(`${app}#/clip?`) && !asked[0].includes(TOKEN), `it was given ${asked}`)
      must((await world.files()).join() === before.join(), 'something was saved')
      for (const one of context.pages()) await one.close()
    })

    page = await context.newPage()
    await page.goto(app)
    await connected(page)

    await step(at('what is pasted into "Save from the web" becomes Markdown, and can be undone'), async () => {
      const { run, dialog, text, field, press, gone } = on(page)
      await run('Save from the web')
      await dialog.getByRole('heading', { name: 'Save this page' }).waitFor()
      must(await text.evaluate((area) => area === document.activeElement), 'one has to click into it first')
      await page.evaluate(() =>
        navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob(['<p>Some <b>words</b></p><ul><li>one</li></ul>'], { type: 'text/html' }),
            'text/plain': new Blob(['Some words\n[[one]]'], { type: 'text/plain' }),
          }),
        ]))
      await page.keyboard.press('Control+V')
      await page.waitForFunction(() => document.querySelector('.outside-text').value !== '')
      must((await text.inputValue()) === 'Some **words**\n\n- one', `the text is ${await text.inputValue()}`)
      await page.keyboard.press('Control+Z')
      must((await text.inputValue()) === '', `after undoing it is ${await text.inputValue()}`)
      await page.keyboard.press('Control+Shift+V')
      await page.waitForFunction(() => document.querySelector('.outside-text').value !== '')
      must((await text.inputValue()) === 'Some words\n\\[\\[one\\]\\]', `without its looks it is ${await text.inputValue()}`)
      await field('Address of the page').fill('https://me:secret@example.org/a')
      await dialog.getByRole('radio', { name: 'Add to a note' }).check()
      await dialog.getByRole('button', { name: /Choose a note/ }).click()
      await page.locator('.chooser').waitFor()
      await shot('choose')
      await page.keyboard.type('Home')
      await page.keyboard.press('Enter')
      await press('Save')
      await gone()
      await eventually(
        async () => (await onDisk('Home.md')) === '# Home\n\nSome words\n\\[\\[one\\]\\]\n\nSource: [https\\://example.org/a](https://example.org/a)\n',
        async () => `it holds ${JSON.stringify(await onDisk('Home.md'))}`,
      )
    })

    await step(at('what a phone shares is kept until it is answered, and no server is told'), async () => {
      await page.evaluate(async () => void (await navigator.serviceWorker.ready))
      await page.waitForFunction(() => navigator.serviceWorker.controller)
      const told = []
      page.on('request', (request) => {
        if (request.method() === 'POST' && request.serviceWorker()) told.push(request.url())
      })
      const { dialog, text, field } = on(page)
      await page.goto(`${elsewhere}share`)
      await page.getByRole('button', { name: 'Share' }).click()
      await connected(page)
      await dialog.getByText('From the share sheet of this phone. Nothing is saved until you press Save.').waitFor()
      must((await field('Name').inputValue()) === 'Raised beds' && (await text.inputValue()) === 'Look at this', 'it is another text')
      await shot('shared')
      // The phone closes the app, and somebody opens it again.
      const next = await context.newPage()
      await page.close()
      page = next
      await page.goto(app)
      await connected(page)
      await on(page).text.waitFor()
      await on(page).press('Save')
      await on(page).gone()
      await eventually(async () => (await onDisk('Clips/Raised beds.md')) === `---\nsource: https://example.org/beds_2\nclipped: ${day}\n---\n\nLook at this\n`, async () => `it holds ${await onDisk('Clips/Raised beds.md')}`)
      await page.reload()
      await connected(page)
      await page.waitForTimeout(800)
      must((await page.locator('.modal').count()) === 0, 'it is asked about again')
      must(told.length === 0, `the server was told: ${told}`)
    })

    await step(at('several wait until each is answered, and one too many is refused aloud'), async () => {
      const share = async (path) => {
        await page.goto(elsewhere + path)
        await page.getByRole('button', { name: 'Share' }).click()
        await connected(page)
      }
      const { dialog, text, toast, press, gone } = on(page)
      await share('share-one')
      await text.waitFor()
      await share('share-two')
      await dialog.getByText('Another shared text is waiting.').waitFor()
      await shot('two')
      const seen = []
      for (let count = 0; count < 2; count += 1) {
        await eventually(async () => !seen.includes(await text.inputValue().catch(() => seen[0])), 'the next one does not come')
        seen.push(await text.inputValue())
        await press('Cancel')
      }
      await gone()
      must(seen.sort().join() === 'One,Two', `there were ${seen}`)
      // The app looks once more whether anything waits, and would find the first of these.
      await page.waitForTimeout(500)
      await page.evaluate(async () => {
        const cache = await caches.open('spacelink-shared')
        for (let at = 1; at <= 20; at += 1) await cache.put(new URL(`shared-text/${at}`, location.href).href, new Response(JSON.stringify({ title: '', text: `Waits ${at}`, url: '' })))
      })
      await share('share-one')
      await toast('Too many shared texts are waiting, so this one was not kept.').waitFor()
      await dialog.getByText('19 more shared texts are waiting.').waitFor()
      must((await text.inputValue()) === 'Waits 20', 'it is another one')
      await shot('full')
      await page.evaluate(() => caches.delete('spacelink-shared'))
      await press('Cancel')
      await gone()
    })

    await step(at('an empty share says so, and one that did not arrive too'), async () => {
      const { toast } = on(page)
      await page.goto(`${elsewhere}share-none`)
      await page.getByRole('button', { name: 'Share' }).click()
      await connected(page)
      await toast('There was nothing to save.').waitFor()

      // Without the worker the server gets the form. It gives the app, and keeps nothing.
      const bare = await world.newBrowser(browser, { serviceWorkers: 'block' })
      page = await bare.newPage()
      await page.goto(`${elsewhere}share-text`)
      await page.getByRole('button', { name: 'Share' }).click()
      // This browser was never here, so it is asked first whose notes these are.
      await page.getByRole('button', { name: 'Look at the demo' }).click({ timeout: 40_000 })
      await on(page).toast('What you shared did not arrive. Share it once more.').waitFor({ timeout: 40_000 })
      must(page.url() === app, `the address is ${page.url()}`)
    })

    if (SHOTS) {
      const bright = await world.newBrowser(browser, { scheme: 'light' })
      page = await bright.newPage()
      await signIn(page, app, TOKEN)
      await page.goto(`${app}?1#/clip?title=Raised%20beds&url=https%3A%2F%2Fexample.org%2Fbeds&html=${encodeURIComponent('<p>Some <b>words</b></p><img src="https://example.org/a.png" alt="a cat">')}`)
      await on(page).text.waitFor()
      await page.waitForTimeout(800)
      await shot('clip-light')
    }
  } finally {
    await world.stop()
  }
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ARGS })
try {
  for (const size of SIZES) await walk(browser, size)
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'clip') > 0 ? 1 : 0
