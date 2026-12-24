import { isStillDrawing, mayTellPlace, runsInBrowser } from './inspect'

const svg = (inside: string, more = ''): string => `<svg xmlns="http://www.w3.org/2000/svg" ${more}>${inside}</svg>`

describe('a drawing', () => {
  it.each([
    svg('<path d="M0 0L1 1" fill="red"/><text>on fire</text>'),
    svg('<defs><linearGradient id="a"/></defs><rect fill="url(#a)"/><use href="#a"/>'),
    svg('<use xlink:href="#a"/>', 'xmlns:xlink="http://www.w3.org/1999/xlink"'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">${svg('')}`,
    svg('<sodipodi:namedview xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"/>'),
  ])('is still: %s', (text) => {
    expect(isStillDrawing(text)).toBe(true)
  })

  it.each([
    '',
    'not a drawing',
    '<html xmlns="http://www.w3.org/1999/xhtml"/>',
    svg('<path>'),
    svg('<script>1</script>'),
    svg('<x:script xmlns:x="http://www.w3.org/2000/svg">1</x:script>'),
    svg('', 'onload="1"'),
    svg('<foreignObject><p xmlns="http://www.w3.org/1999/xhtml">x</p></foreignObject>'),
    svg('<iframe xmlns="http://www.w3.org/1999/xhtml" src="x"/>'),
    svg('<style>@import url(//x.org)</style>'),
    svg('<rect style="fill:url(//x.org)"/>'),
    svg('<rect fill="url( &quot;//x.org&quot;)"/>'),
    svg('<rect fill="\\75rl(//x.org)"/>'),
    svg('<image href="https://x.org/a.png"/>'),
    svg('<image href="data:image/svg+xml,x"/>'),
    svg('<a xlink:href="javascript:1"/>', 'xmlns:xlink="http://www.w3.org/1999/xlink"'),
    svg('<set attributeName="xlink:href" to="javascript:1"/>'),
    svg('<animate attributeName="onclick"/>'),
    svg('<g/>', 'xml:base="//x.org"'),
    `<?xml-stylesheet href="//x.org"?>${svg('')}`,
    `<!DOCTYPE svg [<!ENTITY a "b">]>${svg('&a;')}`,
    `<?xml version="1.0" encoding="UTF-7"?>${svg('')}`,
  ])('is not: %s', (text) => {
    expect(isStillDrawing(text)).toBe(false)
  })
})

it('knows what a browser or a server would run', () => {
  for (const path of ['a.html', 'a/B.XHTML', 'a.xml', 'a.mjs', 'a.css', 'a.svgz', 'a.php']) expect(runsInBrowser(path)).toBe(true)
  for (const path of ['a.png', 'a.pdf', 'a.html.txt', 'html', 'a.svg']) expect(runsInBrowser(path)).toBe(false)
})

describe('where a photo was taken', () => {
  /** A list of one entry with this number, as a camera writes it. */
  const list = (number: number, little: boolean): number[] => {
    const two = (value: number): number[] => (little ? [value & 255, value >> 8] : [value >> 8, value & 255])
    const start = little ? [0x49, 0x49, 42, 0, 8, 0, 0, 0] : [0x4d, 0x4d, 0, 42, 0, 0, 0, 8]
    return [...start, ...two(1), ...two(number), ...two(4), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  }

  it('is found in either order of bytes, wherever it stands', () => {
    for (const little of [true, false]) {
      expect(mayTellPlace(new Uint8Array(list(0x8825, little)))).toBe(true)
      expect(mayTellPlace(new Uint8Array([1, 2, 3, ...list(0x8825, little)]))).toBe(true)
      expect(mayTellPlace(new Uint8Array(list(0x8769, little)))).toBe(false)
    }
    expect(mayTellPlace(new TextEncoder().encode('<x exif:GPSLatitude="1"/>'))).toBe(true)
  })

  it('may be told when nobody could look, and a broken photo tells nothing', () => {
    const far = new Uint8Array([0x49, 0x49, 42, 0, 255, 255, 255, 255])
    expect(mayTellPlace(far, 'a.TIFF')).toBe(true)
    expect(mayTellPlace(far, 'a.jpg')).toBe(false)
    expect(mayTellPlace(new Uint8Array())).toBe(false)
    expect(mayTellPlace(new Uint8Array(list(0x8825, true).slice(0, 11)))).toBe(false)
  })

  it('takes no time to look for in a photo that means harm', () => {
    // The start of a list at every fourth byte, each as long as a list can be.
    const bytes = new Uint8Array(64 * 1024)
    for (let i = 0; i < bytes.length; i += 4) bytes.set([0x49, 0x49, 42, 0], i)
    const before = performance.now()
    mayTellPlace(bytes)
    expect(performance.now() - before).toBeLessThan(2000)
  })
})
