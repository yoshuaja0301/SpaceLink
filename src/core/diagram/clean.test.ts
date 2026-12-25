import { describe, expect, it } from 'vitest'

import { isStillDrawing } from '../publish/inspect'
import { cleanDiagram } from './clean'
import { drawDiagram, MOST_LETTERS } from './draw'
import { pictureOf } from './index'
import { DARK, LIGHT } from './look'
import samples from './samples.json'

const drawn = async (text: string, look = LIGHT) => {
  const drawing = await drawDiagram({ text, look, isForAll: true })
  if (!('svg' in drawing)) throw new Error(`${drawing.problem}: ${drawing.words}`)
  return pictureOf(drawing)!
}

/** Whatever could run, ask, or look like an address. */
const BAD = /<(?:script|style|image|use|foreignObject|a|iframe|title)\b|\son\w+=|href|style=|https?:\/\/(?!www\.w3\.org\/)|url\((?!#)|javascript|@import/i

describe('every kind of diagram', () => {
  it.each(Object.entries(samples))('%s', async (_, text) => {
    for (const look of [LIGHT, DARK]) {
      const { svg, width, height, alt } = await drawn(text, look)
      expect(isStillDrawing(svg)).toBe(true)
      expect(svg).not.toMatch(BAD)
      expect(width).toBeGreaterThan(20)
      expect(height).toBeGreaterThan(20)
      expect(alt).toMatch(/^[A-Z][a-z ]+(?:: .+)?$/)
    }
  }, 30_000)

  it('keeps every shape and word of it', async () => {
    const { svg, alt } = await drawn(samples.flowchart)
    for (const word of ['Start', 'Ready?', 'yes', 'Group']) expect(svg).toContain(word)
    expect(alt).toMatch(/^Flowchart: .*Start.*Ready\?/)
    expect(svg).toMatch(/^<svg [^>]*width="\d+" height="\d+"/)
  })

  it('wears the colours of the app', async () => {
    expect((await drawn(samples.flowchart, DARK)).svg).toContain(DARK.colours.text)
    expect((await drawn(samples.flowchart)).svg).toContain(LIGHT.colours.text)
    expect(LIGHT.colours.text).not.toBe(DARK.colours.text)
  })
})

describe('what a note from somebody else may hold', () => {
  const far = 'https://evil.example'
  const cases: Record<string, string> = {
    'asks for more rights': `%%{init: {"securityLevel":"loose","htmlLabels":true,"themeVariables":{"primaryColor":"url(${far}/a)"}}}%%\nflowchart LR\n A-->B`,
    'brings a sheet': `%%{init: {"themeCSS":"@import url(${far}/x.css); *{background:url(${far}/y)}"}}%%\nflowchart LR\n A-->B`,
    'a picture with a handler': 'flowchart LR\n A["<img src=x onerror=alert(1)>"]-->B',
    'ends the text and the picture': 'flowchart LR\n A["</text><script>alert(1)</script>"]-->B["</svg><script>alert(1)</script>"]',
    'clicks that run something': `flowchart LR\n A-->B\n click A "javascript:alert(1)"\n click B href "${far}"`,
    'a picture from elsewhere': `flowchart LR\n A@{ img: "${far}/p.png", label: "x", w: 60, h: 60 }-->B`,
    'fonts from elsewhere': `%%{init: {"fontFamily":"x; src: url(${far}/f)","themeVariables":{"fontFamily":"url(${far}/f)"}}}%%\nflowchart LR\n A-->B`,
  }
  it.each(Object.entries(cases))('%s', async (_, text) => {
    const drawing = await drawDiagram({ text, look: LIGHT })
    expect(drawing).toHaveProperty('svg')
    const picture = pictureOf(drawing as { svg: string; kind: string })!
    expect(picture.svg.replace(/&lt;|&gt;/g, '|').replace(/>[^<]*</g, '><')).not.toMatch(BAD)
    expect(new DOMParser().parseFromString(picture.svg, 'image/svg+xml').querySelector('script, image, a, [href], [onerror]')).toBeNull()
  })

  it.each(['fill', 'stroke', 'background'])('an address in a style: %s', async (name) => {
    const text = `flowchart LR\n A-->B\n style A ${name}:url(${far}/f)`
    const drawing = await drawDiagram({ text, look: LIGHT })
    if ('svg' in drawing) expect(pictureOf(drawing)?.svg ?? '').not.toContain('evil')
    else expect(drawing.problem).toBe('mistake')
  })

  it('is too large', async () => {
    const letters = `flowchart LR\n${' A-->B\n'.repeat(8600)}`
    expect(letters.length).toBeGreaterThan(MOST_LETTERS)
    expect(await drawDiagram({ text: letters, look: LIGHT })).toMatchObject({ problem: 'limit' })
    const lines = `flowchart LR\n${Array.from({ length: 501 }, (_, i) => ` a${i}-->b${i}`).join('\n')}`
    expect(await drawDiagram({ text: lines, look: LIGHT })).toMatchObject({ problem: 'limit' })
  })

  // What Mermaid gives is one wall. This is the other, as if the first were down.
  it('gets past Mermaid', () => {
    const svg = (inside: string, root = ''): string =>
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" ${root}>${inside}</svg>`
    const clean = cleanDiagram(
      svg(
        `<style>@import url(${far})</style><script>alert(1)</script><g onclick="alert(1)" style="fill:url(${far})" class="node internal-link"><a xlink:href="${far}"><text>Plan</text></a></g>` +
          `<rect fill="url(${far}/f)" stroke="u\\72l(x)" width="5"/><rect fill="url(#ok)"/><image href="${far}/p.png"/><use href="#a"/>` +
          `<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">hidden</div></foreignObject><animate attributeName="href" to="${far}"/>`,
        `onload="alert(1)" style="background:url(${far})"`,
      ),
    )!
    expect(clean.svg).not.toMatch(BAD)
    expect(clean.svg).toContain('url(#ok)')
    expect(clean.svg).toContain('Plan')
    expect(clean.svg).not.toContain('hidden')
    expect(clean.links).toEqual(['Plan'])
    expect(cleanDiagram('<p>no</p>')).toBeNull()
    expect(cleanDiagram(svg('<g>').replace('</svg>', ''))).toBeNull()
    expect(cleanDiagram(svg('').replace('0 0 10 10', '0 0 0 x'))).toBeNull()
  })
})

describe('what cannot be drawn', () => {
  it('a mistake, with its line', async () => {
    const drawing = await drawDiagram({ text: 'flowchart LR\n A-->B\n B-->[oops\n C-->D', look: LIGHT })
    expect(drawing).toMatchObject({ problem: 'mistake', line: 3 })
    expect((drawing as { words: string }).words).toMatch(/^Expected/)
  })

  it.each(['sankey-beta\n A,B,1', 'C4Context\n title x', 'flowchart-elk LR\n A-->B', 'hello', '', 'constructor'])('another kind: %s', async (text) => {
    expect(await drawDiagram({ text, look: LIGHT })).toEqual({ problem: 'kind', words: 'This kind of diagram cannot be drawn here.' })
  })
})

it('takes the words of the author for who cannot see it', async () => {
  const { alt } = await drawn('flowchart LR\n accTitle: The way\n accDescr: From A to B\n A-->B')
  expect(alt).toBe('The way. From A to B')
})
