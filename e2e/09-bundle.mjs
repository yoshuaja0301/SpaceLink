/**
 * What the browser actually downloads before it can show anything.
 *
 * The app used to ship as one 1.45 MB file, so a reader waited for CodeMirror
 * and for KaTeX's fonts before the first note appeared — even to read a note
 * with no mathematics in it, which is nearly all of them. The editor, the
 * graph and KaTeX are separate chunks now.
 *
 * This suite guards that split. It is easy to undo by accident: one ordinary
 * looking `import` at the top of a file that the first screen happens to reach
 * pulls a megabyte back into the entry chunk, and nothing else in the test
 * suite would notice. So the entry chunk is read off disk and checked for the
 * things that must not be in it, and the numbers are printed either way.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { boot, must, report, step } from './lib.mjs'

const BUILD = process.env.SPACELINK_E2E_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const DIST = join(BUILD, 'assets')

/** Every built JS chunk, with the sources that went into it. */
function chunks() {
  const out = []
  for (const name of readdirSync(DIST)) {
    if (!name.endsWith('.js')) continue
    const code = readFileSync(join(DIST, name))
    const mapPath = join(DIST, `${name}.map`)
    let sources = []
    try {
      sources = JSON.parse(readFileSync(mapPath, 'utf8')).sources ?? []
    } catch {
      /* a chunk without a map still counts for its size */
    }
    out.push({ name, bytes: code.length, gzip: gzipSync(code).length, sources })
  }
  return out.sort((a, b) => b.bytes - a.bytes)
}

/** What the HTML loads directly, as one: a script and the chunks it shares. Everything else is fetched on demand. */
function entryChunk(all) {
  const html = readFileSync(join(BUILD, 'index.html'), 'utf8')
  const named = all.filter((chunk) => html.includes(chunk.name))
  if (named.length === 0) throw new Error('no chunk in dist/assets is referenced by index.html')
  const sum = (key) => named.reduce((total, chunk) => total + chunk[key], 0)
  return { bytes: sum('bytes'), gzip: sum('gzip'), sources: named.flatMap((chunk) => chunk.sources) }
}

const kb = (bytes) => `${(bytes / 1024).toFixed(0)} kB`

console.log('== 9. what the first screen has to download ==')

const all = chunks()
const entry = entryChunk(all)
const inEntry = (pattern) => entry.sources.filter((source) => pattern.test(source))

/**
 * A ceiling, not a target. It exists so that a change that adds a third of a
 * megabyte to the first download has to say so out loud rather than slipping
 * through; raise it deliberately when there is a reason to.
 */
const ENTRY_GZIP_BUDGET = 260 * 1024
/**
 * Of a view that somebody opens on a phone to look at: all that is fetched before it is drawn.
 * Two of these are for what a hand needs from the first moment on: what it holds stays in it while
 * the network still moves or the window changes, and a folder goes with the keys as well, and the picture with it.
 */
const BRAIN_GZIP_BUDGET = 46 * 1024
/** The names in it, and what hears the hands: fetched beside the first picture, which does not wait for them. */
const LATER_GZIP_BUDGET = 8 * 1024
/** Asking the notes, with how an answer is found and shown, and the settings of the models. Nobody fetches it who does not ask. */
const ASK_GZIP_BUDGET = 40 * 1024
/** What draws it where there is no graphics card. It has every arm and bends with the hand too, or that would be the poorer picture. */
const FLAT_GZIP_BUDGET = 11 * 1024

const { browser, page, problems } = await boot()

try {
  await step('the app is split into chunks, not shipped as one file', async () => {
    must(all.length >= 3, `only ${all.length} chunk(s) were built`)
    return all.map((chunk) => `${chunk.name.replace(/-[A-Za-z0-9_-]{8,}\./, '.')} ${kb(chunk.bytes)}`).join(', ')
  })

  await step('the first download stays under budget', async () => {
    must(
      entry.gzip <= ENTRY_GZIP_BUDGET,
      `the entry chunk is ${kb(entry.gzip)} gzipped, over the ${kb(ENTRY_GZIP_BUDGET)} budget`,
    )
    return `${kb(entry.bytes)} raw, ${kb(entry.gzip)} gzipped: ${entry.gzip} of ${ENTRY_GZIP_BUDGET} bytes, ${ENTRY_GZIP_BUDGET - entry.gzip} left`
  })

  await step('the editor is not in it', async () => {
    const found = inEntry(/node_modules\/(@codemirror|@lezer)\//)
    must(found.length === 0, `${found.length} CodeMirror/Lezer modules are in the entry chunk, e.g. ${found[0]}`)
  })

  await step('KaTeX and its fonts are not in it', async () => {
    const found = inEntry(/node_modules\/katex\//)
    must(found.length === 0, `${found.length} KaTeX modules are in the entry chunk, e.g. ${found[0]}`)
    const css = readdirSync(DIST).filter((name) => name.startsWith('katex-') && name.endsWith('.css'))
    must(css.length === 1, `expected KaTeX's stylesheet in its own file, found ${css.length}`)
    return `${kb(statSync(join(DIST, css[0])).size)} of stylesheet, deferred with it`
  })

  await step('bases and the YAML library are not in it', async () => {
    const found = inEntry(/\/src\/(ui|core)\/bases\/|node_modules\/yaml\//).filter((source) => !source.endsWith('/baseEvents.ts'))
    must(found.length === 0, `${found.length} of their modules are in the entry chunk, e.g. ${found[0]}`)
  })

  await step('the table of names like &copy; is not in it, as the browser has one', async () => {
    const found = inEntry(/node_modules\/entities\//)
    must(found.length === 0, `${found.length} of its modules are in the entry chunk, e.g. ${found[0]}`)
  })

  await step('diagrams, the colours of code and the Vim keys are not in it, and each has a file of its own', async () => {
    const parts = {
      diagrams: /node_modules\/(@mermaid-js|mermaid|d3-[a-z]+|cytoscape|elkjs|dagre-d3-es)\//,
      languages: /node_modules\/(@codemirror\/(lang-|legacy-modes)|@lezer\/)/,
      Vim: /node_modules\/@replit\/codemirror-vim\//,
    }
    for (const [what, pattern] of Object.entries(parts)) {
      const found = inEntry(pattern)
      must(found.length === 0, `${found.length} modules for ${what} are in the entry chunk, e.g. ${found[0]}`)
      must(all.some((chunk) => chunk.sources.some((source) => pattern.test(source))), `nothing for ${what} was built at all: does this step still look for the right name?`)
    }
  })

  await step('the graph is not in it', async () => {
    const found = inEntry(/\/src\/ui\/graph\//)
    must(found.length === 0, `the graph renderer is in the entry chunk: ${found[0]}`)
  })

  await step('the notes of the demo are not in it, as most people never open it', async () => {
    const found = inEntry(/\/src\/core\/vault\/demoVault\.ts$/)
    must(found.length === 0, 'the demo vault is in the entry chunk')
    must(all.some((chunk) => chunk.sources.some((source) => source.endsWith('/demoVault.ts'))), 'the demo was not built at all: does this step still look for the right name?')
  })

  await step('the picture of neurons is not in it, and is small', async () => {
    const drawn = /\/src\/ui\/brain\/(BrainView|glPicture|flatPicture|flatDraw|hands|later|names|picture|scene|shaders|view)\.tsx?$/
    const found = inEntry(drawn)
    must(found.length === 0, `${found.length} of its modules are in the entry chunk, e.g. ${found[0]}`)
    const own = all.filter((chunk) => chunk.sources.some((source) => drawn.test(source)))
    // Fetched where there is no graphics card, and elsewhere once the neurons are on the screen.
    const flat = own.filter((chunk) => chunk.sources.some((source) => /\/brain\/flat(Picture|Draw)\.ts$/.test(source)))
    const later = own.filter((chunk) => chunk.sources.every((source) => /\/brain\/(hands|later|names)\.ts$/.test(source)))
    const first = own.filter((chunk) => !flat.includes(chunk) && !later.includes(chunk))
    must(first.length > 0 && flat.length > 0 && later.length > 0, 'none of it was built at all: does this step still look for the right names?')
    const sizeOf = (chunks) => chunks.reduce((total, chunk) => total + chunk.gzip, 0)
    must(sizeOf(first) <= BRAIN_GZIP_BUDGET, `it is ${kb(sizeOf(first))} gzipped, over the ${kb(BRAIN_GZIP_BUDGET)} it may be`)
    must(sizeOf(later) <= LATER_GZIP_BUDGET, `its names and hands are ${sizeOf(later)} bytes gzipped, over the ${LATER_GZIP_BUDGET} they may be`)
    // What draws it is there twice, to be used beside the page or in it. Nobody fetches both.
    const draws = flat.filter((chunk) => !chunk.sources.some((source) => source.endsWith('/flatPicture.ts')))
    const flatSize = sizeOf(flat) - sizeOf(draws) + Math.max(0, ...draws.map(({ gzip }) => gzip))
    must(flatSize <= FLAT_GZIP_BUDGET, `its picture without a card is ${flatSize} bytes gzipped, over the ${FLAT_GZIP_BUDGET} it may be`)
    // The places are worked out beside the page, by a file of its own.
    const maker = /\/src\/core\/brain\/(arms|cell|places|regions|stands)\.ts$/
    const made = first.flatMap((chunk) => chunk.sources.filter((source) => maker.test(source)))
    must(made.length === 0, `the picture brings along what makes the places: ${made[0]}`)
    return `${sizeOf(first)} of ${BRAIN_GZIP_BUDGET} bytes gzipped in ${first.length} file(s), ${sizeOf(later)} of ${LATER_GZIP_BUDGET} more for names and hands, and ${flatSize} of ${FLAT_GZIP_BUDGET} more without a card`
  })

  await step('asking the notes is not in it, and the settings of the models are not either', async () => {
    const parts = {
      asking: /\/src\/ui\/(AskView|AskAnswer|asking|askLines)\.tsx?$|\/src\/core\/ask\//,
      models: /\/src\/ui\/(ModelSettings|ModelSetup)\.tsx$/,
    }
    const own = new Set()
    for (const [what, pattern] of Object.entries(parts)) {
      const found = inEntry(pattern)
      must(found.length === 0, `${found.length} modules for ${what} are in the entry chunk, e.g. ${found[0]}`)
      const built = all.filter((chunk) => chunk.sources.some((source) => pattern.test(source)))
      must(built.length > 0, `nothing for ${what} was built at all: does this step still look for the right names?`)
      for (const chunk of built) own.add(chunk)
    }
    const size = [...own].reduce((total, chunk) => total + chunk.gzip, 0)
    must(size <= ASK_GZIP_BUDGET, `it is ${kb(size)} gzipped, over the ${kb(ASK_GZIP_BUDGET)} it may be`)
    return `${size} of ${ASK_GZIP_BUDGET} bytes gzipped in ${own.size} file(s)`
  })

  // The split is only worth having if the app still works, so the rest of this
  // suite is about the seams — the places where a chunk arrives late.
  await step('the app renders before the editor chunk is needed', async () => {
    must(await page.locator('.app').count() > 0, 'the app did not render')
    const status = await page.locator('.statusbar').innerText()
    must(/note/i.test(status), `the vault did not load: ${status}`)
    return status.split('\n').slice(0, 2).join(' / ')
  })

  await step('a note opens for editing, chunk and all', async () => {
    await page.keyboard.press('Control+p')
    await page.waitForTimeout(300)
    await page.keyboard.type('Start Here')
    await page.waitForTimeout(450)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(800)
    await page.locator('[aria-label="Edit view"]').first().click()
    await page.waitForSelector('.cm-content', { timeout: 15_000 })
    await page.locator('.cm-content').first().click()
    await page.keyboard.type('typed after the editor arrived')
    await page.waitForTimeout(600)
    const text = await page.locator('.cm-content').first().innerText()
    must(/typed after the editor arrived/.test(text), 'the editor never became usable')
  })

  await step('the graph opens, chunk and all', async () => {
    await page.keyboard.press('Control+g')
    await page.waitForSelector('.graph-view canvas, .graph-view', { timeout: 15_000 })
    await page.waitForTimeout(2500)
    must(await page.locator('.graph-view').count() > 0, 'the graph never rendered')
  })

  await step('mathematics renders once KaTeX has been fetched', async () => {
    await page.keyboard.press('Control+p')
    await page.waitForTimeout(300)
    await page.keyboard.type('Sandbox')
    await page.waitForTimeout(450)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(800)
    await page.locator('[aria-label="Preview view"]').first().click()
    await page.waitForTimeout(700)

    // Whichever note the demo vault puts math in, write our own so the check
    // does not depend on the fixture.
    await page.locator('[aria-label="Edit view"]').first().click()
    await page.waitForSelector('.cm-content', { timeout: 15_000 })
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('\n\nEuler: $e^{i\\pi} + 1 = 0$\n')
    await page.locator('[aria-label="Preview view"]').first().click()

    const rendered = await page
      .waitForSelector('.markdown-preview .katex', { timeout: 20_000 })
      .then(() => true)
      .catch(() => false)
    must(rendered, 'KaTeX never arrived, so the expression stayed as its source')
    // And the placeholder is gone once it has.
    must(!(await page.locator('.math-pending').count()), 'a pending expression was left behind')
  })

  await step('a name like &copy; is the sign it stands for, and one that is none stays as it is', async () => {
    await page.locator('[aria-label="Edit view"]').first().click()
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('\n\nSigns: &copy; &rarr; &NotEqualTilde; &notit; &lt;b&gt;\n')
    await page.locator('[aria-label="Preview view"]').first().click()
    const line = page.locator('.markdown-preview p', { hasText: 'Signs:' }).last()
    const said = await line.innerText()
    must(said === 'Signs: © → \u2242\u0338 &notit; <b>', `the line reads ${JSON.stringify(said)}`)
    must((await line.locator('b').count()) === 0, 'a name became a tag')
  })
} finally {
  await browser.close()
}

process.exitCode = report(problems, 'bundle') > 0 ? 1 : 0
