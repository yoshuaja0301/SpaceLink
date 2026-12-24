/**
 * SpaceLink — whether a CSS file may become somebody's own look.
 *
 * CSS can ask a website for something, and with that tell it what is on the
 * page. So this is a list of what is allowed, not of what is known to be bad:
 * `image-set("https://…")` needs no `url(`, and the next version of CSS will
 * have a way nobody has thought of yet. One thing refused refuses the file, as
 * half a look helps nobody.
 *
 * There are two gates. The first reads the text and knows the line. The second
 * asks the browser what it made of it, in case the two of us read differently.
 * Nothing is put on the page here.
 */
export type CssCheck =
  | { ok: true; css: string }
  /** `line` counts from 1, and is 0 when it is about the whole file. `why` is a sentence to show. */
  | { ok: false; line: number; why: string }

const MAX_CSS = 200_000
/** Rules in rules in brackets; no honest sheet comes near. */
const MAX_DEPTH = 50

const UNREADABLE = 'This is not CSS that can be read.'
const TOO_LONG = `This file is longer than ${MAX_CSS.toLocaleString('en')} characters.`
const TOO_OLD = 'This browser is too old for your own look.'

const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/).filter(Boolean))

const AT_RULES = words('media supports container layer keyframes')

const FUNCTIONS = words(`
  var calc min max clamp env
  rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark
  linear-gradient radial-gradient conic-gradient
  repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient
  matrix matrix3d perspective rotate rotate3d rotatex rotatey rotatez scale scale3d scalex scaley scalez
  skew skewx skewy translate translate3d translatex translatey translatez
  blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia
  cubic-bezier steps linear repeat minmax fit-content inset circle ellipse polygon counter counters
  is where not has lang dir nth-child nth-last-child nth-of-type nth-last-of-type
`)

/** Those that can fetch something, or take it from the page. The others that are not allowed are only unknown. */
const ASKING = /^(?:-(?:webkit|moz|ms|o)-)?(?:url|url-prefix|src|image|image-set|element|cross-fade|attr|paint)$/
/** Old ways to run a program from a style. */
const PROPERTIES = words('behavior -ms-behavior -moz-binding')

/** The kinds of rules the browser may have made of it. */
const RULES = words(`
  CSSStyleRule CSSMediaRule CSSSupportsRule CSSContainerRule CSSLayerBlockRule CSSLayerStatementRule
  CSSKeyframesRule CSSKeyframeRule CSSNestedDeclarations
`)
const ASKS = /(?:url|src|image|image-set|element|cross-fade|attr)\(/i

const notUsed = (line: number, what: string): CssCheck => ({
  ok: false,
  line,
  why: `Line ${line}: "${what.length > 60 ? `${what.slice(0, 60)}…` : what}" is not used here.`,
})

/** Whether `text` can be used as it is. `css` is what to put on the page. */
export function checkCss(text: string): CssCheck {
  if (text.length > MAX_CSS) return { ok: false, line: 0, why: TOO_LONG }
  // It would become part of the first selector.
  const css = text.replace(/^\uFEFF/, '')
  return scan(css) ?? askBrowser(css) ?? { ok: true, css }
}

/* ------------------------------------------------------------------ *
 * The text
 * ------------------------------------------------------------------ */

/** A name with its escapes, or a number with its unit; `1url(` is no function, and nobody writes it either. */
const NAME = /(?:[-\w\u0080-\u{10FFFF}]|\\(?:[0-9a-f]{1,6}(?:\r\n|[ \t\r\n\f])?|[^\r\n\f0-9a-f]))+/iuy
const STRING = /"[^"\\\r\n\f]*"|'[^'\\\r\n\f]*'/y
const SPACE = /[ \t\r\n\f]+/y
const CLOSES: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' }

/** What a name says once its escapes are undone, in small letters. */
const plainName = (name: string): string =>
  name
    .replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([^]))/giu, (_, code?: string, sign?: string) => {
      const at = code === undefined ? NaN : parseInt(code, 16)
      return code === undefined ? sign! : at > 0 && at <= 0x10ffff ? String.fromCodePoint(at) : '\uFFFD'
    })
    .toLowerCase()

/** The first thing in `css` that is not allowed. */
function scan(css: string): CssCheck | null {
  let at = 0
  let line = 1
  const open: { closes: string; line: number }[] = []
  const take = (what: RegExp): string | null => {
    what.lastIndex = at
    return what.exec(css)?.[0] ?? null
  }
  const go = (part: string): void => {
    at += part.length
    // A line as the editor counts them.
    line += part.match(/\r\n?|\n/g)?.length ?? 0
  }
  const unreadable = (where = line): CssCheck => ({ ok: false, line: where, why: UNREADABLE })

  while (at < css.length) {
    const sign = css[at]!
    if (css.startsWith('/*', at)) {
      const end = css.indexOf('*/', at + 2)
      if (end === -1) return unreadable()
      go(css.slice(at, end + 2))
      continue
    }
    if (sign === '"' || sign === "'") {
      const string = take(STRING)
      if (string === null) {
        const stops = /[\\\r\n\f]/.exec(css.slice(at))?.[0]
        return stops === '\\' ? notUsed(line, '\\') : unreadable()
      }
      go(string)
      continue
    }
    const space = take(SPACE)
    if (space !== null) {
      go(space)
      continue
    }
    if (sign === '@') {
      at += 1
      const name = take(NAME)
      if (name === null) return unreadable()
      if (name.includes('\\') || !AT_RULES.has(name.toLowerCase())) return notUsed(line, `@${plainName(name)}`)
      go(name)
      continue
    }
    const name = take(NAME)
    if (name !== null) {
      const plain = plainName(name)
      if (css[at + name.length] === '(' && !FUNCTIONS.has(plain)) {
        if (!ASKING.test(plain)) return notUsed(line, `${plain}(`)
        return {
          ok: false,
          line,
          why: `Line ${line}: "${plain}(" can ask a website for something. SpaceLink does not use CSS that does.`,
        }
      }
      if (PROPERTIES.has(plain)) return notUsed(line, plain)
      if (name.includes('\\')) return notUsed(line, '\\')
      go(name)
      continue
    }
    if (sign === '\\') return notUsed(line, '\\')
    if (sign === '\0') return unreadable()
    if (CLOSES[sign] !== undefined) {
      open.push({ closes: CLOSES[sign], line })
      if (open.length > MAX_DEPTH) return unreadable()
    } else if (sign === ')' || sign === ']' || sign === '}') {
      if (open.pop()?.closes !== sign) return unreadable()
    }
    at += 1
  }
  return open.length > 0 ? unreadable(open.at(-1)!.line) : null
}

/* ------------------------------------------------------------------ *
 * The browser
 * ------------------------------------------------------------------ */

/** What the browser read in `css`, if that is something we do not want. */
function askBrowser(css: string): CssCheck | null {
  const refused = (why: string): CssCheck => ({ ok: false, line: 0, why })
  let rules: CSSRuleList
  try {
    // Never put on the page, so nothing in it can ask for anything.
    const sheet = new CSSStyleSheet()
    if (typeof sheet.replaceSync !== 'function') return refused(TOO_OLD)
    try {
      sheet.replaceSync(css)
    } catch {
      return refused(UNREADABLE)
    }
    rules = sheet.cssRules
  } catch {
    return refused(TOO_OLD)
  }
  const isEmpty = css.replace(/\/\*[^]*?\*\//g, '').trim() === ''
  if (rules.length === 0 && !isEmpty) return refused(UNREADABLE)

  const left: CSSRule[] = [...rules]
  for (let rule = left.pop(); rule; rule = left.pop()) {
    const { style, cssRules } = rule as Partial<CSSStyleRule>
    // Text in quotes is only text.
    const values = (style?.cssText ?? '').replace(/"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'/g, '""')
    if (!RULES.has(rule.constructor.name) || ASKS.test(values)) return refused(UNREADABLE)
    for (const inner of cssRules ?? []) left.push(inner)
  }
  return null
}
