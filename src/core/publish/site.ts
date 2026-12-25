/**
 * SpaceLink — the files of a website, one after the other, for a zip.
 */
import type { NotePath } from '../../types'
import { beginsLikePage, isDrawing, isStillDrawing, isUnknown, PAGE_START } from './inspect'
import { leakFinder } from './leaks'
import type { MathDrawer } from './math'
import { drawNote, indexHtml, listOfPages, pageHtml } from './page'
import { breather, isOptedOut, textOf, tooLarge } from './plan'
import type { Site, SiteChoices, SitePlan, SiteSource } from './plan'
import { SITE_CSS } from './siteCss'
import type { ZipFile } from './zip'

export interface MakeOptions {
  math?: MathDrawer | null
  colour?: Site['colour']
  /** Called before each page: `Page 12 of 41`. */
  onPage?(page: number, all: number): void
  signal?: AbortSignal
}

/**
 * `source` and `choices` are those the plan was made with. The files come last,
 * and when one of them cannot be read there is no website: one with holes in it
 * would look finished. Ends with an error then, whose message is for the person.
 */
export async function* siteFiles(
  source: SiteSource,
  choices: SiteChoices,
  plan: SitePlan,
  { math = null, colour, onPage, signal }: MakeOptions = {},
): AsyncGenerator<ZipFile> {
  const problem = tooLarge(plan)
  if (problem !== null) throw new Error(problem)
  const files = new Map(plan.files.map(({ from, to }) => [from, to]))
  const names = new Map(plan.pages.map(({ from, to }) => [from, to]))
  const site: Site = {
    source,
    choices,
    names,
    leaks: leakFinder(source.notes, (path) => names.has(path)),
    anchors: plan.anchors,
    texts: plan.texts,
    file: (path) => files.get(path) ?? null,
    math,
    colour,
    diagram: (text) => plan.diagrams.get(text) ?? null,
  }
  const text = (name: string, content: string, type: string): ZipFile => ({ name, data: new Blob([content], { type }) })

  yield text('site.css', SITE_CSS, 'text/css')
  if (!plan.pages.some(({ to }) => to === 'index.html')) yield text('index.html', indexHtml(plan.pages, choices), 'text/html')
  const pause = breather(signal)
  let count = 0
  for (const { from, to } of plan.pages) {
    await pause()
    onPage?.((count += 1), plan.pages.length)
    const note = source.notes.get(from)
    // No longer the website that was looked at.
    if (!note || isOptedOut(note)) throw new Error('The notes have changed. Look through them once more.')
    const { title, body } = drawNote(site, note)
    const list = choices.list ? listOfPages(plan.pages, choices.folder, to) : ''
    yield text(to, pageHtml({ choices, title, body, to, list }), 'text/html')
  }

  for (const drawing of plan.diagrams.values()) {
    if (!drawing) continue
    await pause()
    for (const [name, svg] of [[drawing.to, drawing.svg[0]], [drawing.dark, drawing.svg[1]]] as const) {
      if (!isStillDrawing(svg)) throw new Error('A diagram holds more than a drawing. Look through the notes once more.')
      yield text(name, svg, 'image/svg+xml')
    }
  }

  const failed: NotePath[] = []
  for (const { from, to } of plan.files) {
    await pause()
    try {
      const data = await source.read(from)
      // It may have changed since it was looked at, and here a script would get through.
      if (isDrawing(from) && !isStillDrawing(await textOf(data))) throw new Error('This drawing is no longer still.')
      if (isUnknown(from) && beginsLikePage(new Uint8Array(await data.slice(0, PAGE_START).arrayBuffer()))) {
        throw new Error('This file is a page by now.')
      }
      if (failed.length === 0) yield { name: to, data }
    } catch (error) {
      if (signal?.aborted) throw error
      failed.push(from)
    }
  }
  if (failed.length > 0) {
    const files = failed.length === 1 ? '1 file' : `${failed.length} files`
    throw new Error(`Could not read ${files}. Check the connection and try again.`)
  }
}
