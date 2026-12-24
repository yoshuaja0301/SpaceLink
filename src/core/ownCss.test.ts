import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkCss } from './ownCss'

const X = 'https://example.org/x'

/** The line every one of these is found on. */
const AT = 5
const before = `/* a look
   of my own */
:root { --accent: #c60 }

`

/** A value, in a rule; anything with a brace or an `@` stands as it is. */
const asked: [string, string][] = [
  ['url', `background: url(${X})`],
  ['url in quotes', `background: url("${X}")`],
  ['url in capitals', `background: URL(${X})`],
  ['url with a space in it', `background: url( ${X} )`],
  ['url behind a color', `background: #fff url(${X})`],
  ['url glued to a number', `background: 1url(${X})`],
  ['url behind a comment', `background:/**/url(${X})`],
  ['url with nothing before it', `background:url(${X})`],
  ['a comment in the name', `background: ur/**/l(${X})`],
  ['a comment before the bracket', `background: image-set/**/("${X}" 1x) image-set("${X}" 1x)`],
  ['an escape at the start', `background: \\75rl(${X})`],
  ['an escape in the middle', `background: u\\72l(${X})`],
  ['an escape with a space', `background: u\\72 l(${X})`],
  ['an escape of six digits', `background: u\\000072l(${X})`],
  ['an escape at the end', `background: ur\\6c(${X})`],
  ['an escape in capitals', `background: UR\\4C (${X})`],
  ['an escaped letter', `background: u\\rl(${X})`],
  ['all escaped', `background: \\75\\72\\6c(${X})`],
  ['an escape that is none', `background: ur\\110000l(${X})`],
  ['an escaped bracket', `background: url\\28${X})`],
  ['image-set', `background: image-set("${X}" 1x)`],
  ['image-set of old browsers', `background: -webkit-image-set("${X}" 1x)`],
  ['image-set escaped', `background: im\\61ge-set("${X}" 1x)`],
  ['image', `background: image("${X}")`],
  ['src', `background: src("${X}")`],
  ['cross-fade', `background: cross-fade("${X}", red)`],
  ['cross-fade of old browsers', `background: -webkit-cross-fade(url(${X}), red, 50%)`],
  ['element', 'background: element(#note)'],
  ['element of old browsers', 'background: -moz-element(#note)'],
  ['attr', 'content: attr(data-secret)'],
  ['attr as an address', 'background: attr(href type(<url>))'],
  ['paint', 'background: paint(mine)'],
  ['a variable that holds one', `--look: url(${X})`],
  ['a variable that holds one escaped', `--look: u\\72l(${X})`],
  ['a variable that holds half of one', `--look: image-set("${X}" 1x`],
  ['what a variable falls back to', `background: var(--none, url(${X}))`],
  ['inside a function that is allowed', `filter: drop-shadow(0 0 1px red) url(${X}#f)`],
  ['a list', `list-style: url(${X}) inside`],
  ['a pointer', `cursor: url(${X}), auto`],
  ['a border', `border-image: url(${X}) 30`],
  ['a mask', `mask: url(${X})`],
  ['a clip', `clip-path: url(${X})`],
  ['a shape', `shape-outside: url(${X})`],
  ['a text', `content: url(${X})`],
  ['an offset', `offset-path: url(${X})`],
  ['a function that does not exist yet', `background: fetch-image("${X}")`],
  ['a function of its own', '--x: 1; width: --mine(1px)'],
  ['a condition in a value', `background: if(media(print): url(${X}))`],
  ['a program', 'width: expression(alert(1))'],
  ['a filter of old browsers', `filter: progid:DXImageTransform.Microsoft.AlphaImageLoader(src="${X}")`],
  ['a behavior', `behavior: none`],
  ['a behavior in capitals', `BEHAVIOR: none`],
  ['a behavior escaped', 'beh\\61vior: none'],
  ['a binding', `-moz-binding: none`],
  ['import', `@import "${X}";`],
  ['import with url', `@import url(${X});`],
  ['import escaped', `@\\69mport "${X}";`],
  ['import in capitals', `@IMPORT "${X}";`],
  ['font-face', `@font-face { font-family: a; src: local(a) }`],
  ['namespace', `@namespace "${X}";`],
  ['charset', `@charset "utf-8";`],
  ['property', `@property --x { syntax: "<url>"; inherits: true; initial-value: none }`],
  ['page', `@page { margin: 0 }`],
  ['document', `@-moz-document domain(example.org) { a { color: red } }`],
  ['function', `@function --mine() { result: 1px }`],
  ['inside @media', `@media screen { a { background: url(${X}) } }`],
  ['inside a rule in a rule', `a { & b { background: url(${X}) } }`],
  ['in a condition', `@supports (background: url(${X})) { a { color: red } }`],
  ['in a frame', `@keyframes a { to { background: url(${X}) } }`],
  ['behind a text that looks like the end', `a { content: "/*"; background: url(${X}) }`],
  ['behind a comment that looks like a text', `a { /* " */ background: url(${X}); /* " */ }`],
  ['behind a text over two lines', `a { content: "\\`],
]

describe('what is refused', () => {
  it('is more than sixty ways', () => expect(asked.length).toBeGreaterThan(60))

  it.each(asked)('%s', (_, css) => {
    const rule = /^@|[{]/.test(css) ? css : `a { ${css} }`
    const found = checkCss(`${before}${rule}\nb { color: red }\n`)
    expect(found).toEqual({ ok: false, line: AT, why: expect.any(String) })
  })

  it('says what and where', () => {
    const why = (css: string): string => (checkCss(css) as { why: string }).why
    expect(why(`${'\n'.repeat(11)}a { background: url(${X}) }`)).toBe(
      'Line 12: "url(" can ask a website for something. SpaceLink does not use CSS that does.',
    )
    expect(why(`\r\na { background: u\\72 l(${X}) }`)).toBe(
      'Line 2: "url(" can ask a website for something. SpaceLink does not use CSS that does.',
    )
    expect(why('\n\n@font-face { }')).toBe('Line 3: "@font-face" is not used here.')
    expect(why('a { width: anchor(top) }')).toBe('Line 1: "anchor(" is not used here.')
    expect(why('a { content: "\\201C" }')).toBe('Line 1: "\\" is not used here.')
    expect(why(`a { width: ${'x'.repeat(500)}() }`)).toHaveLength(89)
  })
})

describe('what cannot be read', () => {
  it.each<[string, string, number]>([
    ['a comment without an end', 'a { color: red }\n/* and', 2],
    ['a text without an end', 'a {\ncontent: "x\n}', 2],
    ['a bracket too many', 'a { color: red }\n}', 2],
    ['a bracket too few', 'a { color: red }\nb {\ncolor: red', 2],
    ['brackets that cross', 'a { width: calc(1px } )', 1],
    ['a sign of nothing', 'a { color: r\0ed }', 1],
    ['an empty at', '@ media { }', 1],
    ['brackets without end', `a ${'{'.repeat(100_000)}`, 1],
    ['a letter to somebody', 'Dear reader', 0],
  ])('%s', (_, css, line) => {
    expect(checkCss(css)).toEqual({ ok: false, line, why: 'This is not CSS that can be read.' })
  })

  it('more than 200,000 characters', () => {
    expect(checkCss(' '.repeat(200_001))).toEqual({
      ok: false,
      line: 0,
      why: 'This file is longer than 200,000 characters.',
    })
  })
})

describe('honest sheets', () => {
  it.each<[string, string]>([
    ['nothing', ''],
    ['a comment with everything in it', '/* url(x) @import \\ " */'],
    ['colors', ':root { --accent: #c60; --bg: light-dark(#fff, rgb(20 20 20 / 90%)); --mix: color-mix(in oklab, red 20%, oklch(0.7 0.1 200)) }'],
    ['sizes', '.sidebar-body { width: clamp(12rem, calc(20vw + 1px), min(30rem, 50%)); font: 14px/1.6 "My Font", serif }'],
    ['conditions', '@media (min-width: 700px) and (prefers-color-scheme: dark) { .workspace { gap: 1rem } }\n@supports (display: grid) { a { display: grid } }\n@container (min-width: 20em) { a { color: red } }'],
    ['layers', '@layer base, mine;\n@layer mine { a { color: red !important } }'],
    ['movement', '@keyframes come { from { transform: translateY(4px) scale(0.98) } 50% { opacity: 0.5 } }\n.tab-bar { animation: come 0.2s cubic-bezier(0, 0, 0.2, 1); transition-behavior: normal }'],
    ['selectors', '.markdown-preview :is(h1, h2):not(:first-child, .x)::before, a[href^="https://"]:hover, li:nth-child(2n + 1) > b, :has(> img) { color: red }'],
    ['rules in rules', '.tab-bar { color: red; & .x { color: blue; &:hover { color: green } } }'],
    ['pictures made of colors', '.workspace { background: repeating-linear-gradient(45deg, #fff 0 2px, transparent 2px 4px); filter: blur(1px) drop-shadow(0 0 2px #0003); clip-path: inset(0 round 4px); scroll-behavior: smooth }'],
    ['words in quotes', `a::after { content: "url(${X}) @import é" } b::after { content: 'say "url(x)"' }`],
    ['grids and lists', 'ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(8rem, 1fr)); counter-reset: a } li::before { content: counters(a, ".") " " }'],
    ['other scripts', '.größe, .値段 { color: red }'],
    ['lines of Windows', 'a {\r\n  color: red;\r\n}\r\n'],
  ])('%s', (_, css) => expect(checkCss(css)).toEqual({ ok: true, css }))

  it('may begin with the mark of an editor, which is left out', () => {
    expect(checkCss('\uFEFFa { color: red }')).toEqual({ ok: true, css: 'a { color: red }' })
  })
})

describe('the second gate', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** A browser that reads something else in it than we did. */
  const reads = (rules: unknown[]): void => {
    class Other {
      cssRules = rules
      replaceSync(): void {}
    }
    vi.stubGlobal('CSSStyleSheet', Other)
  }
  class CSSStyleRule {
    style
    constructor(cssText: string) {
      this.style = { cssText }
    }
  }
  class CSSImportRule {}
  class CSSMediaRule {
    cssRules
    constructor(...rules: unknown[]) {
      this.cssRules = rules
    }
  }

  it('refuses what the browser finds and we did not', () => {
    const refused = { ok: false, line: 0, why: 'This is not CSS that can be read.' }
    reads([new CSSImportRule()])
    expect(checkCss('a { color: red }')).toEqual(refused)
    reads([new CSSMediaRule(new CSSStyleRule('color: red'), new CSSStyleRule(`--a: url("${X}")`))])
    expect(checkCss('a { color: red }')).toEqual(refused)
    reads([new CSSStyleRule('content: "url(x) \\" image-set(y)"')])
    expect(checkCss('a { color: red }').ok).toBe(true)
  })

  it('says so when the browser is too old for it', () => {
    const old = { ok: false, line: 0, why: 'This browser is too old for your own look.' }
    vi.stubGlobal('CSSStyleSheet', class {})
    expect(checkCss('a { color: red }')).toEqual(old)
    vi.stubGlobal('CSSStyleSheet', undefined)
    expect(checkCss('a { color: red }')).toEqual(old)
  })
})

describe('texts made to be slow', () => {
  it.each<[string, string]>([
    ['escapes', '\\61'],
    ['letters', 'a'],
    ['quotes', '"'],
    ['comments', '/*'],
    ['closed comments', '/**/'],
    ['brackets', '()'],
    ['spaces', ' \r'],
    ['rules', 'a{}'],
    ['lines', '"\\\n'],
  ])('%s', (_, part) => {
    const start = performance.now()
    checkCss(`a { b: ${part.repeat(Math.floor(199_000 / part.length))}`)
    checkCss(part.repeat(Math.floor(199_000 / part.length)))
    expect(performance.now() - start).toBeLessThan(3_000)
  })
})
