/**
 * SpaceLink — a picture made anew of what Mermaid wrote. Nothing is taken away
 * here: only what stands on the lists comes over, and what comes out must pass
 * the same look that a drawing on a website has to. Two walls, as the text of a
 * diagram may come from anybody.
 */
import { isStillDrawing } from '../publish/inspect'

const SVG = 'http://www.w3.org/2000/svg'

const set = (names: string): ReadonlySet<string> => new Set(names.split(' '))

const ELEMENTS = set('g rect circle ellipse line polyline polygon path text tspan defs linearGradient stop marker clipPath')
const ATTRIBUTES = set(
  'id x y x1 y1 x2 y2 cx cy r rx ry dx dy d points width height transform fill fill-opacity fill-rule stroke stroke-width stroke-opacity ' +
    'stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit opacity font-family font-size font-weight ' +
    'font-style text-anchor dominant-baseline alignment-baseline text-decoration letter-spacing paint-order offset stop-color ' +
    'stop-opacity refX refY markerWidth markerHeight markerUnits orient viewBox marker-start marker-mid marker-end clip-path gradientUnits',
)
/** Goes with all that is in it. Of another element that is on no list, what is in it stays. */
const UNSEEN = set('script style title desc metadata foreignObject image use iframe animate set animateTransform animateMotion')

/** No address, but for a part of the picture itself, and nothing that could be read as one. */
const isPlain = (value: string): boolean => !/\\|:\s*\/|javascript|@import|data:/i.test(value) && !/url\(/i.test(value.replace(/url\(#[\w-]+\)/g, ''))

export interface CleanDiagram {
  svg: string
  width: number
  height: number
  /** What the author says the picture shows, or ''. */
  title: string
  /** The words in it, each once, those in a box first. */
  names: string[]
  /** The words in the boxes of the class `internal-link`: names of notes. */
  links: string[]
}

/** Null when it is no picture, or not one that only lies there. */
export function cleanDiagram(source: string): CleanDiagram | null {
  const from = new DOMParser().parseFromString(source, 'image/svg+xml')
  const root = from.documentElement
  if (root.localName !== 'svg' || from.querySelector('parsererror')) return null
  const [left, top, width, height] = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number) as [number, number, number, number]
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null

  const page = document.implementation.createDocument(SVG, 'svg')
  const made = page.documentElement
  made.setAttribute('viewBox', `${left} ${top} ${width} ${height}`)
  // Without a size of its own some browsers draw a picture 300 wide.
  made.setAttribute('width', String(Math.ceil(width)))
  made.setAttribute('height', String(Math.ceil(height)))
  copyAttributes(root, made, set('font-family font-size'))
  copyInside(root, made)

  const svg = new XMLSerializer().serializeToString(page)
  if (!isStillDrawing(svg)) return null
  const said = (name: string): string => wordsOf([...root.children].find(({ localName }) => localName === name))
  return {
    svg,
    width: Math.ceil(width),
    height: Math.ceil(height),
    title: [said('title'), said('desc')].filter(Boolean).join('. '),
    names: once([...textsIn(root, 'g.node text'), ...textsIn(root, 'text')]),
    links: once(textsIn(root, 'g.node.internal-link', 'text')),
  }
}

function copyInside(from: Element, into: Element): void {
  // Steps on a list and not calls in each other, however deep the groups of a diagram go.
  const steps: [Element, Element][] = [[from, into]]
  while (steps.length > 0) {
    const [source, target] = steps.pop()!
    for (const child of source.childNodes) {
      if (child.nodeType === 3) {
        const isText = target.localName === 'text' || target.localName === 'tspan'
        if (isText) target.appendChild(target.ownerDocument.createTextNode(child.nodeValue ?? ''))
        continue
      }
      if (child.nodeType !== 1 || UNSEEN.has((child as Element).localName)) continue
      const element = child as Element
      const isKnown = element.namespaceURI === SVG && ELEMENTS.has(element.localName)
      const made = target.ownerDocument.createElementNS(SVG, isKnown ? element.localName : 'g')
      if (isKnown) copyAttributes(element, made, ATTRIBUTES)
      target.appendChild(made)
      steps.push([element, made])
    }
  }
}

function copyAttributes(from: Element, into: Element, known: ReadonlySet<string>): void {
  for (const { name, value } of from.attributes) if (known.has(name) && isPlain(value)) into.setAttribute(name, value)
  // Two spaces in a word that was drawn with them.
  if (from.getAttribute('xml:space') === 'preserve') into.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
}

/** A line of a text is a `tspan`, and nothing stands between one and the next. */
const wordsOf = (element: Element | undefined): string => {
  if (!element) return ''
  const parts = [...element.querySelectorAll('tspan')].filter((part) => part.querySelector('tspan') === null)
  return (parts.length > 1 ? parts.map((part) => part.textContent ?? '').join(' ') : (element.textContent ?? '')).replace(/\s+/g, ' ').trim()
}

const textsIn = (root: Element, selector: string, inside?: string): string[] =>
  [...root.querySelectorAll(selector)].map((element) =>
    inside === undefined ? wordsOf(element) : [...element.querySelectorAll(inside)].map(wordsOf).join(' ').trim(),
  )

const once = (words: readonly string[]): string[] => [...new Set(words.filter(Boolean))]
