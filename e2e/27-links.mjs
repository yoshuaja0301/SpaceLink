/**
 * Links that lead into the app from a page of somebody else.
 *
 * One that opens something is followed at once. One that would write is shown
 * first, and nothing may be on the disk before Save was pressed, however the
 * page chose its moment; and what a person has typed there must outlive a
 * refusal, a reload, being offline and signing in. The page is a real one on
 * another port, and what the notes hold is read from the disk.
 *
 * The whole of it runs twice, on a desktop and on a screen as wide as a phone.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { chromium } from 'playwright'

import { ARGS, CHROME, must, report, step } from './lib.mjs'
import { SIZES, TOKEN, connect, connected, eventually, forFingers, on, signIn, start } from './outsideApp.mjs'

const problems = []
/** For looking at: a folder for pictures. */
const SHOTS = process.env.SPACELINK_E2E_SHOTS

const PLAN = `# Plan\n\n${'A line of it.\n\n'.repeat(60)}## Costs\n\nRent 900\n`
const day = () => {
  const now = new Date()
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
}

async function walk(browser, size) {
  console.log(`== 27. links — ${size.name}, ${size.width} px ==`)
  const at = (what) => `${size.name}: ${what}`
  const pages = (app) => ({
    '/': `<!doctype html><title>Elsewhere</title><body style="margin:0">
      <a id="open" target="_blank" rel="noopener" href="${app}#/open?path=Work%2FPlan.md&heading=Costs">open</a>
      <a id="new" target="_blank" rel="noopener" href="${app}#/new?folder=Inbox&name=Call&text=Line%20one%0A%7B%7Bdate%7D%7D">new</a>
      <button id="there" onclick="held = window.open('${app}#/open?path=Rent.pdf', '_blank', 'left=0')">there</button>
      <button id="gone" onclick="held = window.open('${app}#/open?path=None.pdf', '_blank', 'left=0')">gone</button>`,
    '/frame': `<!doctype html><title>Frame</title><iframe style="width:90vw;height:90vh" src="${app}#/new?name=Framed&text=x"></iframe>`,
  })
  const world = await start({ notes: { 'Work/Plan.md': PLAN, 'Home.md': '# Home\n', 'Private/Zebra.md': 'z\n', 'Rent.pdf': '%PDF-1.4\n' }, pages, problems, size })
  const { app, elsewhere, onDisk } = world

  try {
    const rina = /\bslk_[\w-]{43}(?![\w-])/.exec(await world.command('--add-person', 'Rina', '--access', 'write', '--access', 'Work=read', '--access', 'Private=none'))[0]
    // Two windows, and another program, that write in one note at once: that is what 409 is for.
    const context = await world.newBrowser(browser, { permissions: ['clipboard-read', 'clipboard-write'], expected: /ERR_BLOCKED_BY_RESPONSE|frame|^403 |^409 \/api\/file$/ })
    let page = await context.newPage()
    await signIn(page, app, TOKEN)
    await page.close()

    const outside = await context.newPage()
    await outside.goto(elsewhere)
    /** Click a link on the page of somebody else, and give the window it opens. */
    const click = async (id) => {
      const [opened] = await Promise.all([context.waitForEvent('page'), outside.locator(id).click()])
      await connected(opened)
      return opened
    }
    const shot = async (name) => {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${size.name}-${name}.png`) })
    }
    const follow = (address) => page.evaluate((hash) => void (location.hash = hash), address)

    await step(at('a link on another page opens the note at its heading'), async () => {
      page = await click('#open')
      await on(page).active('Plan')
      await page.waitForFunction(() => (document.querySelector('.cm-scroller') ?? document.querySelector('.preview-host'))?.scrollTop > 200)
      must(!page.url().includes('#/'), `the address stays in the bar: ${page.url()}`)
      must((await page.locator('.modal').count()) === 0, 'it asks')
      await page.close()
    })

    await step(at('a page that holds the window learns nothing of what is in the vault'), async () => {
      const seen = []
      for (const id of ['#there', '#gone']) {
        const opened = await click(id)
        // The PDF is shown in a frame, and frames can be counted from outside. A browser without a viewer has none and says so.
        if (id === '#there') await opened.locator('iframe').or(opened.getByText('This browser cannot show PDFs here.')).first().waitFor({ state: 'attached' })
        else await on(opened).toast('There is no "None.pdf" in this vault.').waitFor()
        seen.push(await outside.evaluate(() => JSON.stringify([window.held.closed, window.held.length])))
        await opened.close()
      }
      must(seen[0] === '[true,0]' && seen[1] === seen[0], `it sees ${seen}`)
    })

    await step(at('one that writes is shown first, and is dead for a moment'), async () => {
      page = await click('#new')
      const { dialog, button, text, field, press, gone, active, toast } = on(page)
      await button('Save').waitFor()
      // As anybody clicks who was lured into it: many times, and for longer than the first moment.
      for (let count = 0; count < 12; count += 1) {
        await button('Save').click({ force: true, timeout: 1000 })
        await page.waitForTimeout(100)
      }
      await page.keyboard.press('Enter')
      await page.keyboard.press('Control+Enter')
      await dialog.getByText('A link outside SpaceLink asks for this. Nothing is saved until you press Save.').waitFor()
      must((await text.inputValue()) === 'Line one\n{{date}}', `the text is ${await text.inputValue()}`)
      must((await dialog.innerText()).includes('Notes'), 'the vault is not named')
      if (size.touch) await forFingers(dialog)
      await shot('new')
      must((await world.files()).join() === 'Home.md,Plan.md,Zebra.md', `there is ${await world.files()}`)
      await field('Name').press('Enter')
      await page.waitForTimeout(300)
      must((await onDisk('Inbox/Call.md')) === null, 'Enter in a field saved it')
      await press('Save')
      await gone()
      await toast('Saved "Call".').waitFor()
      await active('Call')
      await eventually(async () => (await onDisk('Inbox/Call.md')) === 'Line one\n{{date}}', 'it is not on the disk as it was shown')
    })

    await step(at('it adds to a note another program has changed meanwhile, once'), async () => {
      const { button, press, gone, active } = on(page)
      await follow('#/add?path=Home&text=One%20more%20line')
      await button('Save').waitFor()
      await writeFile(join(world.folder, 'Home.md'), '# Home\n\nWritten elsewhere\n')
      await press('Save')
      await gone()
      await active('Home')
      await eventually(async () => (await onDisk('Home.md')) === '# Home\n\nWritten elsewhere\n\nOne more line\n', async () => `it holds ${JSON.stringify(await onDisk('Home.md'))}`)
    })

    await step(at("today's note is made only when asked, and added to"), async () => {
      const { dialog, press, gone, active } = on(page)
      await follow('#/daily')
      await dialog.getByText('There is no note for today yet.').waitFor()
      await shot('daily')
      await press('Cancel')
      await gone()
      must((await onDisk(`Daily/${day()}.md`)) === null, 'it was made')
      await follow('#/add?daily=1&text=Rang%20back')
      await press('Save')
      await gone()
      await active(day())
      await eventually(async () => (await onDisk(`Daily/${day()}.md`))?.endsWith('\n\nRang back\n'), async () => `it holds ${JSON.stringify(await onDisk(`Daily/${day()}.md`))}`)
      await follow('#/open?path=Home')
      await active('Home')
      await follow('#/daily')
      await active(day())
    })

    await step(at('what is typed outlives a reload, and is thrown away only when asked'), async () => {
      const { text, field, press, gone, dialog } = on(page)
      await follow('#/new?name=Letter&text=Dear')
      await text.fill('Dear Mia,\nthank you.')
      await field('Name').fill('Mia')
      await page.waitForTimeout(700)
      await page.reload()
      await connected(page)
      await text.waitFor()
      must((await text.inputValue()) === 'Dear Mia,\nthank you.' && (await field('Name').inputValue()) === 'Mia', 'it came back as it was sent')
      await follow('#/new?name=Second&text=2')
      await dialog.getByText('Another link is waiting.').waitFor()
      must((await text.inputValue()).startsWith('Dear Mia'), 'the second one took its place')
      await press('Cancel')
      await dialog.getByText('Throw this text away?').waitFor()
      await shot('throw')
      await press('Keep')
      await press('Save')
      await eventually(async () => (await field('Name').inputValue().catch(() => '')) === 'Second', 'the second one did not come')
      await press('Cancel')
      await gone()
      await eventually(async () => (await onDisk('Mia.md')) === 'Dear Mia,\nthank you.', 'it is not on the disk')
    })

    await step(at('saved without a connection, it goes to the server later'), async () => {
      const { press, gone, toast } = on(page)
      await follow('#/new?name=Underground&text=No%20signal')
      await context.setOffline(true)
      await press('Save')
      await gone()
      await toast('Made "Underground". It is not on the server yet.').waitFor()
      must((await onDisk('Underground.md')) === null, 'it is there already')
      await context.setOffline(false)
      await eventually(async () => (await onDisk('Underground.md')) === 'No signal', 'it never came to the server', 40_000)
    })

    await step(at('neither a key, nor a server, nor a pattern comes in with a link'), async () => {
      const { toast } = on(page)
      const before = await page.evaluate(() => JSON.stringify({ ...localStorage }))
      await follow(`#/open?token=${'y'.repeat(48)}&server=${encodeURIComponent(elsewhere)}`)
      await toast('This link cannot be read.').waitFor()
      await follow('#/search?q=%2F(a%2B)%2B%24%2F')
      await toast('This link holds a search pattern.').waitFor()
      must((await page.evaluate(() => JSON.stringify({ ...localStorage }))) === before, 'something of it was remembered')
      // At the start as well, where a pairing is read from the same place.
      await page.goto(`${app}?again#/open?token=${'y'.repeat(48)}`)
      await connected(page)
      await toast('This link cannot be read.').waitFor()
    })

    await step(at('a very long text is cut and says so, and does not hold up the page'), async () => {
      const { dialog, text, press, gone } = on(page)
      const long = 'word '.repeat(24_000)
      await follow(`#/new?name=${'n'.repeat(200)}&text=${encodeURIComponent(long)}`)
      await dialog.getByText('The link held more text than fits. This is the first part of it.').waitFor()
      must((await text.inputValue()).length === 100_000, 'it is not cut')
      const box = await dialog.locator('.modal-footer').boundingBox()
      must(box.y + box.height <= size.height + 1 && box.x >= 0 && box.x + box.width <= size.width + 1, `the buttons are at ${JSON.stringify(box)}`)
      await shot('long')
      await press('Cancel')
      await gone()
    })

    await step(at('in a frame of another page nothing is asked, and nothing done'), async () => {
      const framing = await context.newPage()
      await framing.goto(`${elsewhere}frame`)
      await framing.waitForTimeout(1500)
      for (const frame of framing.frames()) must((await frame.locator('.modal').count()) === 0, 'it asks in the frame')
      await framing.close()
      // In a frame the browser allows, one of the app itself, it is not heard either.
      await page.evaluate(() => {
        const frame = document.createElement('iframe')
        Object.assign(frame, { id: 'inner', src: `${location.pathname}#/new?name=Framed&text=x` })
        document.body.append(frame)
      })
      const inner = page.frameLocator('#inner')
      await inner.locator('.statusbar').waitFor({ state: 'attached', timeout: 40_000 })
      await page.waitForTimeout(1000)
      must((await inner.locator('.modal').count()) === 0 && (await page.locator('.modal').count()) === 0, 'it asks')
      await page.evaluate(() => document.querySelector('#inner').remove())
    })

    await step(at('two windows add to one note, and both texts are in it'), async () => {
      const second = await context.newPage()
      await second.goto(`${app}#/add?path=Mia&text=From%20the%20second`)
      await connected(second)
      await follow('#/add?path=Mia&text=From%20the%20first')
      await Promise.all([on(second).button('Save').waitFor(), on(page).button('Save').waitFor()])
      await second.bringToFront()
      await on(second).press('Save')
      await page.bringToFront()
      await on(page).press('Save')
      await Promise.all([on(second).gone(), on(page).gone()])
      await eventually(
        async () => (await onDisk('Mia.md')) === 'Dear Mia,\nthank you.\n\nFrom the second\n\nFrom the first\n',
        async () => `it holds ${JSON.stringify(await onDisk('Mia.md'))}`,
      )
      await second.close()
    })

    await step(at('it waits until the dialog that is there is closed'), async () => {
      const { run, button, press, gone, dialog } = on(page)
      await run('Open settings')
      await dialog.getByRole('heading', { name: 'Settings' }).waitFor()
      await follow('#/new?name=Under&text=x')
      await page.waitForTimeout(1200)
      must((await page.locator('.modal').count()) === 1, 'it lies under the settings')
      await page.keyboard.press('Escape')
      await button('Save').waitFor()
      must((await button('Save').getAttribute('aria-disabled')) === 'true', 'it is awake at once')
      must(await page.evaluate(() => document.activeElement?.closest('.modal') !== null), 'what is typed goes into the note behind it')
      await press('Cancel')
      await gone()
    })

    if (size.touch) {
      await step(at('a question of the app has buttons for a finger'), async () => {
        const { run, dialog, gone } = on(page)
        await follow('#/open?path=Home')
        await on(page).active('Home')
        for (const command of ['Rename current note', 'Delete current note']) {
          await run(command)
          await dialog.locator('.dialog-actions').waitFor()
          // Until it has its size.
          await page.waitForTimeout(600)
          await forFingers(dialog)
          await shot(command.replaceAll(' ', '-').toLowerCase())
          await page.keyboard.press('Escape')
          await gone()
        }
      })
    }

    await step(at('"Copy link to this note" gives one that leads there'), async () => {
      const { run, toast, active } = on(page)
      await follow('#/open?path=Work%2FPlan.md')
      await active('Plan')
      await run('Copy link to this note')
      await toast('Copied the link. It opens for those who can sign in here.').waitFor()
      const link = await page.evaluate(() => navigator.clipboard.readText())
      must(link === `${app}#/open?path=Work%2FPlan.md`, `it is ${link}`)
    })

    /* ---- somebody who may not do everything, and who is not signed in yet ---- */

    const hers = await world.newBrowser(browser, { expected: /^403 / })
    page = await hers.newPage()

    await step(at('in the demo it waits for a vault, and the text comes along'), async () => {
      await page.goto(`${app}#/new?folder=Work&name=Idea&text=Half%20an%20idea`)
      await page.getByRole('button', { name: 'Look at the demo' }).click({ timeout: 40_000 })
      const { dialog, text, button } = on(page)
      await dialog.getByText('Open your own vault first. The text stays here until you close this window.').waitFor({ timeout: 40_000 })
      await text.fill('A whole idea')
      await page.waitForTimeout(800)
      await button('Save').click({ force: true })
      if (size.touch) await forFingers(dialog)
      await shot('demo')
      await button('Open vault…').click()
      await page.locator('.vault-picker').waitFor()
      must((await page.locator('.modal').count()) === 0, 'it lies over the picker')
      await connect(page, app, rina)
      await text.waitFor()
      must((await text.inputValue()) === 'A whole idea', `the text is ${await text.inputValue()}`)
      must((await world.files()).every((file) => file !== 'Idea.md'), 'it was saved')
    })

    await step(at('where she may not make notes, it says so and offers the others'), async () => {
      const { dialog, field, press, gone } = on(page)
      await dialog.getByText('You are not allowed to make notes in "Work".').waitFor()
      const folders = await field('Folder').locator('option').allInnerTexts()
      must(!folders.some((one) => one.startsWith('Work') || one.startsWith('Private')), `it offers ${folders}`)
      await shot('refused')
      await press('Save')
      await gone()
      await eventually(async () => (await onDisk('Idea.md')) === 'A whole idea', async () => `there is ${await world.files()}`)
    })

    await step(at('a hidden folder is one that is not there, and a refused text stays'), async () => {
      const { dialog, toast, text, press, gone, field } = on(page)
      await follow('#/open?path=Private%2FZebra.md')
      await toast('There is no "Zebra" in this vault.').waitFor()
      await follow('#/open?path=Nowhere%2FLion.md')
      await toast('There is no "Lion" in this vault.').waitFor()
      // The refusal must not tell which of the two is there.
      await follow('#/new?folder=Private&name=Lion&text=Is%20it%20there')
      await press('Save')
      await dialog.getByText('You are not allowed to make "Lion.md".', { exact: true }).waitFor()
      await field('Name').fill('Zebra')
      await press('Save')
      await dialog.getByText('You are not allowed to make "Zebra.md".', { exact: true }).waitFor()
      must((await text.inputValue()) === 'Is it there', 'the text is gone')
      must((await onDisk('Private/Zebra.md')) === 'z\n', 'the note was changed')
      await field('Folder').selectOption({ label: 'Vault root' })
      await press('Save')
      await gone()
      await eventually(async () => (await onDisk('Zebra.md')) === 'Is it there', 'it was not saved')
    })

    await step(at('somebody else who signs in here does not see what waits'), async () => {
      await follow('#/new?name=Letter&text=Dear')
      await on(page).text.fill('A secret letter')
      await page.waitForTimeout(800)
      const other = await hers.newPage()
      const change = async (key) => {
        await other.goto(app)
        await connected(other)
        await other.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
        await connect(other, app, key)
        await page.reload()
        await connected(page)
      }
      await change(TOKEN)
      await page.waitForTimeout(1500)
      must(!(await page.content()).includes('secret letter') && (await page.locator('.modal').count()) === 0, 'it is shown to the next one')
      await change(rina)
      must((await on(page).text.inputValue()) === 'A secret letter', 'it is not there for her either')
      await on(page).press('Cancel')
      await on(page).press('Throw away')
      await on(page).gone()
      await other.close()
    })

    if (SHOTS) {
      const bright = await world.newBrowser(browser, { scheme: 'light' })
      page = await bright.newPage()
      await page.goto(`${app}#/add?path=Work%2FPlan.md&text=One%20more%20line`)
      await on(page).button('Save').waitFor({ timeout: 40_000 })
      await page.waitForTimeout(800)
      await shot('light')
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

process.exitCode = report(problems, 'links') > 0 ? 1 : 0
