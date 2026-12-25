/**
 * Moving a whole block by dragging its grip.
 *
 * This is the suite that found both real defects in the feature: the gutter
 * cancelling the drag it had just started (so nothing after `dragstart` ever
 * fired), and one-line blocks that could never take an "after" drop. Neither
 * shows up in jsdom, which has no layout and no HTML5 drag — only a real
 * browser moving a real pointer exercises them.
 */
import { boot, step, report, open, mode, must } from './lib.mjs'
const { browser, page, problems } = await boot()
console.log('== 13. block drag and drop ==')

const docText = () =>
  page.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map((l) => l.textContent).join('\n'))

/** Replace the open note's text in one insertion, so no typing aid rewrites it. */
async function replaceNote(text) {
  // The first line: in the middle there can be a table, and what is typed there goes into a cell.
  await page.locator('.cm-content .cm-line').first().click()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(text)
  await page.waitForTimeout(500)
}

const line = (text) => page.locator('.cm-content .cm-line').filter({ hasText: text }).first()

/** The grip beside the line that starts a block. */
async function gripFor(text) {
  const target = await line(text).boundingBox()
  must(target, `no line ${JSON.stringify(text)}`)
  const grips = page.locator('.cm-blockGrip')
  const count = await grips.count()
  for (let i = 0; i < count; i++) {
    const box = await grips.nth(i).boundingBox()
    if (box && Math.abs(box.y + box.height / 2 - (target.y + target.height / 2)) < target.height / 2) return box
  }
  throw new Error(`no grip beside ${JSON.stringify(text)}`)
}

/** Drag a block by its grip onto a line: the top half of it, or the bottom half. */
async function drag(from, onto, { below = false, check } = {}) {
  await page.locator('.cm-editor').first().hover()
  const grip = await gripFor(from)
  const target = await line(onto).boundingBox()
  must(target, `no line ${JSON.stringify(onto)}`)
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  const x = target.x + 40
  const y = target.y + (below ? target.height * 0.8 : target.height * 0.2)
  await page.mouse.move(x, y, { steps: 12 })
  await page.waitForTimeout(150)
  await page.mouse.move(x, y + (below ? 1 : -1), { steps: 2 })
  await page.waitForTimeout(150)
  const during = check ? await check() : undefined
  await page.mouse.up()
  await page.waitForTimeout(400)
  return during
}

const THREE = 'Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.'

await step('a note with three paragraphs shows three grips', async () => {
  await open(page, 'Search Syntax')
  await mode(page, 'Edit')
  await replaceNote(THREE)
  must((await docText()) === THREE, 'note is ' + JSON.stringify(await docText()))
  const grips = await page.locator('.cm-blockGrip').count()
  must(grips === 3, `${grips} grips`)
  return `${grips} grips`
})

await step('a drag runs all the way to a drop, with an indicator on the way', async () => {
  const indicators = await drag('Gamma paragraph.', 'Alpha paragraph.', {
    check: () => page.locator('.cm-blockDropBefore, .cm-blockDropAfter').count(),
  })
  must(indicators > 0, 'no drop indicator while dragging')
  const text = await docText()
  must(text === 'Gamma paragraph.\n\nAlpha paragraph.\n\nBeta paragraph.', 'after drop: ' + JSON.stringify(text))
  return 'Gamma moved to the top'
})

await step('no characters are lost or gained by a move', async () => {
  const text = await docText()
  const sorted = (s) => [...s].sort().join('')
  must(sorted(text) === sorted(THREE), 'characters differ: ' + JSON.stringify(text))
})

await step('dropping on the lower half of a line puts the block after it', async () => {
  await replaceNote(THREE)
  await drag('Alpha paragraph.', 'Beta paragraph.', { below: true })
  const text = await docText()
  must(text === 'Beta paragraph.\n\nAlpha paragraph.\n\nGamma paragraph.', 'after drop: ' + JSON.stringify(text))
})

await step('a block can be dropped past the last one', async () => {
  await replaceNote(THREE)
  await drag('Alpha paragraph.', 'Gamma paragraph.', { below: true })
  const text = await docText()
  must(text === 'Beta paragraph.\n\nGamma paragraph.\n\nAlpha paragraph.', 'after drop: ' + JSON.stringify(text))
})

await step('one drag is one undo step', async () => {
  await replaceNote(THREE)
  await drag('Gamma paragraph.', 'Alpha paragraph.')
  must((await docText()) !== THREE, 'the drag did nothing')
  await page.locator('.cm-content').first().focus()
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(400)
  const text = await docText()
  must(text === THREE, 'one undo gave ' + JSON.stringify(text))
})

await step('a heading carries its whole section with it', async () => {
  await replaceNote('# One\n\nUnder one.\n\n# Two\n\nUnder two.')
  await drag('Two', 'One')
  const text = await docText()
  must(text === '# Two\n\nUnder two.\n\n# One\n\nUnder one.', 'after drop: ' + JSON.stringify(text))
})

await step('frontmatter has no grip and cannot be dragged', async () => {
  await replaceNote('---\ntitle: Kept\n---\n\nBody paragraph.\n\nSecond body.')
  const grips = await page.locator('.cm-blockGrip').count()
  must(grips === 2, `${grips} grips (frontmatter should have none)`)
  await drag('Second body.', 'Body paragraph.')
  const text = await docText()
  must(text.startsWith('---\ntitle: Kept\n---\n'), 'frontmatter moved: ' + JSON.stringify(text))
  must(text.endsWith('Second body.\n\nBody paragraph.'), 'body did not reorder: ' + JSON.stringify(text))
})

await step('the grip is hidden until the editor is hovered', async () => {
  await page.mouse.move(5, 5)
  await page.waitForTimeout(400)
  const opacity = await page.locator('.cm-blockGrip').first().evaluate((el) => getComputedStyle(el).opacity)
  must(Number(opacity) === 0, 'opacity at rest ' + opacity)
})

await browser.close()
process.exitCode = report(problems, '13') ? 1 : 0
