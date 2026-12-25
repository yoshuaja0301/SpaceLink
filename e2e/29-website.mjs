/**
 * A folder made into a website, by somebody who may not see all of the vault.
 *
 * What matters comes in this order. Nothing is written before the person was
 * shown which notes their pages name and that stay behind, also when there are
 * three hundred of them. Then: no word that is nobody else's business is in any
 * byte of the zip, words that begin with `zq` here. Then that it is a website:
 * unpacked, it is read from a server of its own and from the disk, every link in
 * it is followed, nothing in it runs, and nobody else is asked for anything.
 *
 * Rina has a key of her own: she may read `Garden`, not change it, and is not to
 * find out that there is a folder `Zqprivate`. The whole of it runs twice, on a
 * desktop and on a screen as wide as a phone, once with the keys alone.
 * `08-sync-server.mjs` says why the server picks its own port.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { chromium } from 'playwright'

import { readReady, runCli, spawnServer } from '../server/testing/serverUnderTest.mjs'
import { ARGS, CHROME, must, report, step } from './lib.mjs'

/** The built app to serve; a run against another build names its folder. */
const DIST = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
/** A folder to keep pictures of the dialog in, to be looked at by a person. */
const SHOTS = process.env.SPACELINK_E2E_SHOTS
const TOKEN = 'e2e-token-'.padEnd(48, 'x')
const PEOPLE = 300

/** One red dot. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')
/** Not a picture, but it says where it was taken. */
const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), Buffer.from('GPSLatitude 52.3')])

const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', mp3: 'audio/mpeg' }
const problems = []

/** The files of a zip that is not packed, by their names. Whatever is not as it should be ends it. */
function filesIn(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  must(end === zip.length - 22, 'the zip has no end, or something after it')
  const files = new Map()
  let at = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    must(zip.readUInt32LE(at) === 0x02014b50, 'the list of the zip is broken')
    const [size, name, start] = [zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)]
    const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28)
    files.set(zip.toString('utf8', at + 46, at + 46 + name), zip.subarray(from, from + size))
    at += 46 + name
  }
  return files
}

async function walk(browser, { name, width, height, touch }) {
  console.log(`== 29. website — ${name}, ${width} px ==`)
  const at = (what) => `${name}: ${what}`
  const scratch = await mkdtemp(join(tmpdir(), 'spacelink-website-e2e-'))
  const folder = join(scratch, 'Notes')
  const where = ['--accounts', join(scratch, 'accounts.json'), '--keys', join(scratch, 'keys.json')]
  /** While something is held up or cut off, what failed is what the step is about. */
  let failing = false
  let server
  const contexts = []
  const servers = []

  /** A server that answers with `files`, and counts who asks. */
  const serve = async (answer) => {
    const one = createServer(answer)
    servers.push(one)
    await new Promise((done) => one.listen(0, '127.0.0.1', done))
    return `http://127.0.0.1:${one.address().port}`
  }
  /** A page that may ask nobody but `own`. */
  const pageFor = async (who, own, options = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', hasTouch: touch, isMobile: touch, ...options })
    contexts.push(context)
    context.on('request', (request) => {
      const url = request.url()
      if (!url.startsWith(own) && !/^(?:blob|data):/.test(url)) problems.push(`[${who}] asked ${url}`)
    })
    const page = await context.newPage()
    page.on('pageerror', (error) => problems.push(`[${who}] PAGEERROR: ${error.message}`))
    page.on('console', (message) => {
      // A note here has a script in its text on purpose. It is taken out, and the policy of the server stops it before that already.
      if (/^Executing inline event handler violates/.test(message.text())) return
      if (message.type() === 'error' && !failing) problems.push(`[${who}] CONSOLE: ${message.text()} ${message.location().url}`)
    })
    page.on('response', (response) => {
      if (response.status() >= 400 && !failing) problems.push(`[${who}] HTTP ${response.status()} ${response.url()}`)
    })
    return page
  }

  try {
    /** Another website, which must never be asked. */
    let asked = 0
    const web = await serve((_, response) => ((asked += 1), response.end('x')))

    const write = async (path, text) => {
      await mkdir(dirname(join(folder, path)), { recursive: true })
      await writeFile(join(folder, path), text)
    }
    await write('Garden/Start.md', [
      '---', 'title: "The [garden](../Work/Salaries.md)"', 'zqkey: zqvalue', '---',
      '# Welcome', '',
      'See [[Beds]], [[Vegetables/Tomatoes#In the soil|the tomatoes]] and ![[plan.png]].', '',
      'Who digs is paid: [[Salaries|what we pay]]. Ask [[Zqboss]].', '',
      '![[Attachments/yard.jpg]] ![[run.html]]', '',
      `![a picture](${web}/a.png) [their page](${web}/b)`, '',
      '%%zqcomment%% <!-- zqremark --> <img src="plan.png" onerror="zqscript()">', '',
      '<div>', '[their pay][pay]', '[pay]: ../Work/Salaries.md', '</div>', '', 'Kept in ../Work/Salaries.md.', '',
      '- [x] dug', '', '$x^2$', '', '[^1]', '', '[^1]: By hand.', '',
    ].join('\n'))
    await write('Garden/Beds.md', 'Back to [the start](Start.md). [[Salaries]]\n\n![[Vegetables/Tomatoes]] ![[Salaries]]\n')
    await write('Garden/Vegetables/Tomatoes.md', '## In the soil\n\nWarm, *please*. [[Start]]\n')
    await write('Garden/Draft.md', '---\npublish: false\n---\nzqdraft\n')
    await write('Garden/plan.png', PNG)
    await write('Garden/zqunused.png', PNG)
    await write('Garden/run.html', '<script>zqrun()</script>')
    await write('Attachments/yard.jpg', PHOTO)
    await write('Work/Salaries.md', '# zqhead\n\nzqsums\n')
    await write('Zqprivate/Zqboss.md', 'zqsecret [[Start]]\n')
    // A file that takes its time, in a folder of its own.
    await write('Sounds/Birds.md', '![[birds.mp3]]\n')
    await write('Sounds/birds.mp3', 'not much of a song')
    const people = Array.from({ length: PEOPLE }, (_, one) => `Person ${String(one).padStart(3, '0')}`)
    for (const one of people) await write(`People/${one}.md`, 'zqperson\n')
    await write('Team/Team.md', `${people.map((one) => `- [[${one}]]`).join('\n')}\n- [[Nobody yet]]\n`)
    await write('Team/More.md', '[[Person 007]] [[Team]]\n')

    server = spawnServer(
      ['--vault', folder, '--token', TOKEN, ...where, '--port', '0', '--dist', DIST, '--print-ready'],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const { ready } = await readReady(server)
    const origin = `http://127.0.0.1:${ready.port}`
    const { code, out, err } = await runCli([
      ...where, '--vault', folder, '--add-person', 'Rina', '--access', 'write', '--access', 'Garden=read', '--access', 'Zqprivate=none',
    ])
    must(code === 0, `no key was made: ${err}`)
    const rina = /\bslk_[\w-]{43}(?![\w-])/.exec(out)?.[0]

    const page = await pageFor(name, origin, { acceptDownloads: true })
    page.setDefaultTimeout(15_000)
    const downloads = []
    page.on('download', (download) => downloads.push(download))
    await page.goto(origin, { waitUntil: 'networkidle' })
    await page.waitForSelector('.statusbar', { timeout: 40_000 })
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker')))
    await page.locator('.vault-picker-option[data-choice="remote"]').click()
    await page.getByLabel('Server address').fill(origin)
    await page.getByRole('radio', { name: 'Access token' }).click()
    await page.getByLabel('Access token').fill(rina)
    await page.locator('.vault-connect').getByRole('button', { name: 'Connect' }).click()
    await page.locator('.vault-picker').waitFor({ state: 'detached' })

    const dialog = page.getByRole('dialog', { name: /^Make a website of/ })
    // The one at the top closes too, and is called so.
    const button = (label) => dialog.locator('.modal-body, .modal-footer').getByRole('button', { name: label, exact: true })
    const linked = dialog.locator('.website-linked')
    const inVault = dialog.getByRole('list', { name: 'In your vault, but not on this website' })
    const nowhere = dialog.getByRole('list', { name: 'Not in your vault, or not yours to see' })
    const shot = async (what) => {
      if (!SHOTS) return
      const before = await page.evaluate(() => document.documentElement.dataset.theme)
      for (const theme of ['dark', 'light']) {
        await page.evaluate((one) => void (document.documentElement.dataset.theme = one), theme)
        await page.waitForTimeout(250)
        await page.screenshot({ path: join(SHOTS, `${name}-${what}-${theme}.png`) })
      }
      await page.evaluate((one) => void (document.documentElement.dataset.theme = one), before)
    }

    const openNote = async (note) => {
      await page.keyboard.press('Control+p')
      await page.waitForTimeout(300)
      await page.keyboard.type(note)
      await page.waitForTimeout(450)
      await page.keyboard.press('Enter')
      await page.locator('.tab.is-active .tab-title', { hasText: note }).first().waitFor()
    }
    /** By the command, for the folder of the note in front. */
    const ask = async () => {
      await page.keyboard.press('Control+Shift+P')
      const field = page.locator('.palette-input, .command-palette input').first()
      await field.waitFor()
      await field.fill('Make a website')
      await page.getByRole('option', { name: 'Make a website of this folder…' }).first().click()
      await dialog.waitFor()
    }
    const canMake = (label) => dialog.locator('button:not([aria-disabled="true"])', { hasText: new RegExp(`^${label}$`) }).waitFor()
    /** Presses the button and gives the zip that comes, checked by a program that is not ours. */
    const make = async (label, press = () => button(label).click()) => {
      await canMake(label)
      const [download] = await Promise.all([page.waitForEvent('download'), press()])
      const path = join(scratch, `${downloads.length}-${download.suggestedFilename()}`)
      await download.saveAs(path)
      try {
        const said = execFileSync('unzip', ['-t', path], { encoding: 'utf8' })
        must(said.includes('No errors detected'), said)
      } catch (error) {
        // Not every machine has it.
        if (error.code !== 'ENOENT') throw error
      }
      return { name: download.suggestedFilename(), path, files: filesIn(await readFile(path)) }
    }
    const mustHoldNothing = (files, words) => {
      for (const [file, data] of files) {
        const found = words.exec(`${file}\n${data.toString('latin1')}`)
        must(!found, `${file} says ${found?.[0]}`)
      }
    }
    /** Whether `locator` can be seen without scrolling, inside the dialog. */
    const inSight = async (locator) => {
      const [one, body] = [await locator.boundingBox(), await dialog.locator('.modal-body').boundingBox()]
      return one !== null && one.y >= body.y - 1 && one.y + one.height <= body.y + body.height + 1
    }
    const mustFit = async () => {
      const { wide, small, nameless } = await dialog.evaluate((element, isPhone) => {
        const shown = (one) => one.checkVisibility() && one.getClientRects().length > 0
        const controls = [...element.querySelectorAll('button, input, select, summary')].filter(shown)
        // A tick is as large as the line it stands in.
        const area = (one) => (one.matches('[type=checkbox], [type=radio]') ? one.closest('label') : one).getBoundingClientRect()
        const body = element.querySelector('.modal-body')
        return {
          wide: Math.max(body.scrollWidth - body.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth),
          small: isPhone ? controls.filter((one) => area(one).height < 39.5).map((one) => one.textContent || one.id) : [],
          nameless: controls
            .filter((one) => !one.textContent.trim() && !one.ariaLabel && !one.labels?.length)
            .map((one) => one.outerHTML.slice(0, 80)),
        }
      }, touch)
      must(wide <= 0, `the dialog is ${wide}px wider than there is room`)
      must(small.length === 0, `too low to touch: ${JSON.stringify(small)}`)
      must(nameless.length === 0, `without a name: ${nameless}`)
    }

    /* ---- the walk ------------------------------------------------------------ */

    await step(at('a person who may only read the folder is shown what stays behind, before anything is written'), async () => {
      if (touch) {
        await openNote('Beds')
        await ask()
      } else {
        const explorer = page.locator('.file-explorer')
        await explorer.getByText('Garden', { exact: true }).click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Make a website of this folder…' }).click()
        await dialog.waitFor()
      }
      must((await dialog.getByLabel('First page').inputValue()) === 'Garden/Start.md', 'the first page is not the likely one')
      await canMake('Make the zip anyway')
      must(await inSight(linked.locator(':scope > summary')), 'the list is not in sight')
      must((await linked.locator(':scope > summary').innerText()) === '2 notes are linked but not published', `it says ${JSON.stringify(await linked.innerText())}`)
      must(/Salaries\s*Work\/Salaries\s*linked from "Beds" and 1 more/.test(await inVault.innerText()), await inVault.innerText())
      // Hidden from her, so it is named as one that is not there.
      must(/^Zqboss\s*linked from "Start"$/.test((await nowhere.innerText()).trim()), await nowhere.innerText())
      for (const line of [
        '1 file from outside this folder stays out',
        '1 note left out, because it says publish: false',
        '1 file left out, because a browser would run it',
        'Everyone who can open the website can read these pages. Others may not be allowed to read these notes here.',
      ]) {
        must((await dialog.getByText(line, { exact: true }).count()) === 1, `it does not say ${line}`)
      }
      await mustFit()
      await shot('list')
      must(downloads.length === 0, 'something was written already')
    })

    let site
    await step(at('files from outside go along when asked to, and a photo that tells the place is named'), async () => {
      await dialog.getByLabel('Take along files from outside this folder (1)').check()
      await dialog.getByText('1 photo may tell where it was taken').waitFor()
      site = await make('Make the zip anyway')
      must(site.name === 'Garden.zip', site.name)
      await dialog.locator('.website-made').getByText('Made "Garden.zip" with 3 pages.').waitFor()
      await shot('made')
      const names = [...site.files.keys()].sort()
      const wanted = ['beds.html', 'files/plan.png', 'files/yard.jpg', 'index.html', 'site.css', 'vegetables/tomatoes.html']
      must(JSON.stringify(names) === JSON.stringify(wanted), `the zip has ${names}`)
      await button('Close').click()
      await dialog.waitFor({ state: 'detached' })
    })

    await step(at('no word that is nobody else’s business is in any byte of it'), async () => {
      // The name of a note she linked are her own words, and these she was shown.
      const html = site.files.get('index.html').toString()
      must(html.includes('Ask Zqboss') && html.includes('what we pay') && html.includes('their pay') && html.includes('Kept in Salaries.'), 'the words of the links are gone')
      mustHoldNothing(new Map([...site.files].map(([file, data]) => [file, Buffer.from(data.toString('latin1').replaceAll('Zqboss', ''), 'latin1')])), /zq/i)
      mustHoldNothing(site.files, /<script|\son\w+=|\sstyle=|\sdata-|src="http|Work\/|SpaceLink/i)
    })

    await step(at('it is a website: every link leads somewhere, nothing runs, and nobody else is asked'), async () => {
      const own = await serve((request, response) => {
        // In a folder of its own, as many have it.
        const file = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/^\/garden\//, '') || 'index.html'
        const data = site.files.get(file)
        response.writeHead(data ? 200 : 404, { 'content-type': TYPES[file.split('.').at(-1)] ?? 'text/plain' }).end(data)
      })
      const reader = await pageFor(`${name}, reader`, own)
      const visit = async (start) => {
        const [todo, seen] = [[start], new Set()]
        while (todo.length > 0) {
          const url = todo.pop()
          if (seen.has(url)) continue
          seen.add(url)
          await reader.goto(url)
          const { links, scripts, broken, lost } = await reader.evaluate(() => ({
            links: [...document.links].map((link) => link.href),
            scripts: document.scripts.length,
            broken: [...document.images].filter((one) => !one.naturalWidth).map((one) => one.src),
            lost: location.hash !== '' && document.getElementById(decodeURIComponent(location.hash.slice(1))) === null,
          }))
          must(scripts === 0, `${url} has a script`)
          must(!lost, `${url} leads to nothing on its page`)
          must(broken.every((one) => one.endsWith('/yard.jpg')), `${url} does not show ${broken}`)
          todo.push(...links.filter((link) => link.startsWith(start.slice(0, start.lastIndexOf('/') + 1))))
        }
        return seen
      }
      const seen = await visit(`${own}/garden/`)
      must([...seen].some((url) => url.includes('/vegetables/tomatoes.html#')), `only ${[...seen]}`)
      await reader.goto(`${own}/garden/`)
      must((await reader.locator('math').count()) === 1, 'the formula is not drawn')
      must((await reader.title()) === 'The garden — Garden', await reader.title())
      const wide = await reader.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      must(wide <= 0, `the page is ${wide}px wider than the screen`)
      if (SHOTS) await reader.screenshot({ path: join(SHOTS, `${name}-page.png`) })
      must(asked === 0, 'another website was asked')
      return `${seen.size} addresses`
    })

    await step(at('it can be read from the disk as well, with its sheet and its pictures'), async () => {
      const disk = join(scratch, 'unpacked')
      for (const [file, data] of site.files) {
        await mkdir(dirname(join(disk, file)), { recursive: true })
        await writeFile(join(disk, file), data)
      }
      const start = pathToFileURL(disk).href
      const reader = await pageFor(`${name}, disk`, start)
      await reader.goto(`${start}/index.html`)
      const { styled, drawn } = await reader.evaluate(() => ({
        styled: getComputedStyle(document.body).display === 'flex',
        drawn: document.querySelector('img[src$="plan.png"]').naturalWidth > 0,
      }))
      must(styled && drawn, `sheet: ${styled}, picture: ${drawn}`)
      await reader.getByRole('link', { name: 'the tomatoes' }).click()
      await reader.getByText('Warm, please.').waitFor()
      must(reader.url().startsWith(`${start}/vegetables/tomatoes.html#`), reader.url())
    })

    await step(at('what was chosen is still chosen, and the names of the notes left behind can be taken out'), async () => {
      if (!touch) await openNote('Beds')
      await ask()
      must(await dialog.getByLabel(/^Take along files from outside/).isChecked(), 'the tick is forgotten')
      await dialog.getByLabel('Name of the website').fill('Our garden')
      await dialog.getByLabel('Write "not published" instead').check()
      const { name: file, files } = await make('Make the zip anyway')
      must(file === 'Our garden.zip', file)
      mustHoldNothing(files, /zq|Salaries|what we pay|their pay/i)
      must(files.get('index.html').toString().includes('Ask <span class="left-out">not published</span>.'), 'nothing stands in their place')
      await button('Close').click()
    })

    await step(at(`${PEOPLE} of them are readable, one is found, and the way to them stays at the foot`), async () => {
      await openNote('Team')
      await ask()
      await canMake('Make the zip anyway')
      const reminder = button(`${PEOPLE + 1} notes are linked but not published`)
      must((await inVault.locator('> li').count()) === 20, `${await inVault.locator('> li').count()} are shown`)
      must((await nowhere.locator('> li').count()) === 1, 'the one that is not there is lost among them')
      await mustFit()
      await shot('hundreds')
      await dialog.getByLabel('Find a name in this list').fill('person 007')
      await linked.getByText(`1 of ${PEOPLE + 1}`).waitFor()
      must((await inVault.locator('> li').count()) === 1, 'more than one was found')
      await inVault.getByText('linked from "More" and 1 more').click()
      must(/More\s*Team$/.test((await inVault.innerText()).trim()), await inVault.innerText())
      await dialog.getByLabel('Find a name in this list').fill('')
      await button(`Show the other ${PEOPLE - 20}`).click()
      must((await inVault.locator('> li').count()) === PEOPLE, 'not all are shown')
      await dialog.locator('.website-everybody').scrollIntoViewIfNeeded()
      must(!(await inSight(linked.locator(':scope > summary'))), 'there is nothing to scroll')
      await reminder.click()
      must(await inSight(linked.locator(':scope > summary')), 'the button at the foot does not lead to the list')
      await mustFit()
      await shot('hundreds-list')
    })

    await step(at('a note that another device changes meanwhile has to be looked at first'), async () => {
      await writeFile(join(folder, 'Team', 'More.md'), '[[Person 007]] [[Team]] [[Newcomer]]\n')
      await dialog.getByText('The notes have changed since they were looked through. Look through them once more.').waitFor()
      await button('Look again').click()
      await canMake('Make the zip anyway')
      must(/Newcomer/.test(await nowhere.innerText()), 'the new link is not on the list')
      await button('Cancel').click()
      await dialog.waitFor({ state: 'detached' })
    })

    await step(at('stopped in the middle, or cut off from its files, it leaves no zip'), async () => {
      const before = downloads.length
      let letGo
      const held = new Promise((done) => (letGo = done))
      const isSound = (url) => url.pathname === '/api/file' && url.searchParams.get('path') === 'Sounds/birds.mp3'
      failing = true
      await page.route(isSound, async (route) => (await held, await route.continue().catch(() => {})))
      await openNote('Birds')
      await ask()
      await canMake('Make the zip')
      await button('Make the zip').click()
      await button('Making the zip…').waitFor()
      await dialog.locator('.modal-footer').getByText('File 1 of 1').waitFor()
      await shot('making')
      await button('Stop').click()
      await dialog.locator('.website-state').getByText('Stopped. No zip was made.').waitFor()
      letGo()
      await page.unroute(isSound)
      await page.waitForTimeout(800)
      must(downloads.length === before, 'a zip came after all')
      await button('Cancel').click()

      await page.route(isSound, (route) => route.abort())
      await ask()
      await canMake('Make the zip')
      await button('Make the zip').click()
      await dialog.getByRole('alert').getByText('Could not read 1 file. Check the connection and try again.').waitFor()
      must(downloads.length === before, 'a zip with a hole in it came')
      await page.unroute(isSound)
      failing = false
      await button('Try again').click()
      const { files } = await make('Make the zip')
      must(files.get('files/birds.mp3').toString() === 'not much of a song', 'the file is not whole')
      await button('Close').click()
    })

    if (!touch) {
      await step(at('all of it works with the keys alone, and Esc leaves it'), async () => {
        await openNote('Beds')
        await ask()
        await canMake('Make the zip anyway')
        const reached = []
        const until = async (label) => {
          for (let press = 0; press < 40; press += 1) {
            await page.keyboard.press('Tab')
            const now = await page.evaluate(() => {
              const one = document.activeElement
              return one.closest('[role=dialog]') ? (one.labels?.[0]?.textContent ?? one.textContent) || one.ariaLabel : 'outside'
            })
            reached.push(now)
            must(now !== 'outside', `the focus left the dialog after ${reached.at(-2)}`)
            if (now === label) return
          }
          must(false, `${label} was not reached: ${reached}`)
        }
        await until('2 notes are linked but not published')
        await page.keyboard.press('Enter')
        must(!(await inVault.isVisible()), 'the list does not close')
        await page.keyboard.press('Enter')
        must(await inVault.isVisible(), 'the list does not open')
        await until('Make the zip anyway')
        await make('Make the zip anyway', () => page.keyboard.press('Enter'))
        const said = await dialog.getByRole('status').first().textContent()
        must(said === 'Made "Our garden.zip" with 3 pages.', `it is read out as ${said}`)
        must((await page.evaluate(() => document.activeElement.textContent)) === 'Close', 'the focus is lost')
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'detached' })
      })
    }

    await step(at('nothing in the vault was changed by any of it'), async () => {
      must((await readFile(join(folder, 'Garden', 'Draft.md'), 'utf8')) === '---\npublish: false\n---\nzqdraft\n', 'a note is another')
      const answer = await fetch(`${origin}/api/history?limit=50`, { headers: { authorization: `Bearer ${TOKEN}` } })
      const { entries } = await answer.json()
      must(entries.every((entry) => entry.actor.name !== 'Rina'), `she changed ${JSON.stringify(entries[0])}`)
    })
  } finally {
    for (const context of contexts) await context.close()
    if (server && server.exitCode === null) {
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGTERM')
      await gone
    }
    for (const one of servers) {
      one.closeAllConnections()
      await new Promise((done) => one.close(done))
    }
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

process.exitCode = report(problems, 'website') > 0 ? 1 : 0
