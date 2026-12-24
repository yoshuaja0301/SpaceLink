/**
 * SpaceLink — formulas on a website: MathML, which browsers draw without a
 * script, a font or a style of ours.
 */

/** Draws TeX as HTML that holds a `<math>`. */
export type MathDrawer = (tex: string, isDisplay: boolean) => string

export const MATHML = 'http://www.w3.org/1998/Math/MathML'

const ELEMENTS = new Set(
  (
    'math semantics mrow mi mo mn ms mtext mspace msup msub msubsup mfrac msqrt mroot munder mover munderover ' +
    'mmultiscripts mprescripts mtable mtr mtd mlabeledtr mstyle mpadded menclose merror'
  ).split(' '),
)
const ATTRIBUTES = new Set(
  (
    'display displaystyle scriptlevel mathvariant mathcolor mathbackground mathsize stretchy fence separator lspace ' +
    'rspace minsize maxsize symmetric largeop movablelimits accent accentunder linethickness width height depth ' +
    'voffset notation rowspacing columnspacing columnalign rowalign columnlines rowlines side'
  ).split(' '),
)

/**
 * Fetches KaTeX, without the sheet and the fonts that its other form needs. With
 * `trust` off, which is how it comes, no formula can hold a link or a picture.
 */
export async function loadMathDrawer(): Promise<MathDrawer> {
  type Render = (tex: string, options: Record<string, unknown>) => string
  // CommonJS, so it depends on the bundler where the function is: see `loadMath` in render.ts.
  const katex = (await import('katex')) as unknown as { renderToString?: Render; default?: { renderToString?: Render } }
  const render = katex.renderToString ?? katex.default?.renderToString
  if (!render) throw new Error('KaTeX loaded without a renderer')
  return (tex, displayMode) => render(tex, { displayMode, output: 'mathml', throwOnError: false, strict: 'ignore' })
}

/** The formula as elements of `page`, or null when it cannot be drawn: then its source is shown. */
export function mathElement(draw: MathDrawer, tex: string, isDisplay: boolean, page: Document): Element | null {
  let html: string
  try {
    html = draw(tex, isDisplay)
  } catch {
    return null
  }
  const math = new DOMParser().parseFromString(html, 'text/html').querySelector('math')
  return math ? copy(math, page) : null
}

/** Only names from the lists: `annotation` holds the source with its remarks, and `mphantom` what nobody sees. */
function copy(from: Element, page: Document): Element | null {
  if (!ELEMENTS.has(from.localName)) return null
  const made = page.createElementNS(MATHML, from.localName)
  for (const { localName, value } of from.attributes) {
    if (ATTRIBUTES.has(localName) && /^[\w.#%+ -]{0,60}$/.test(value)) made.setAttribute(localName, value)
  }
  for (const child of from.childNodes) {
    if (child.nodeType === 3) made.appendChild(page.createTextNode(child.nodeValue ?? ''))
    else if (child.nodeType === 1) {
      const inner = copy(child as Element, page)
      if (inner) made.appendChild(inner)
      // `msup` and its kind count their parts.
      else if ((child as Element).localName !== 'annotation') made.appendChild(page.createElementNS(MATHML, 'mrow'))
    }
  }
  return made
}
