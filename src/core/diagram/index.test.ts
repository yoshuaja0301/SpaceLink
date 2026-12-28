import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Order } from './draw'
import { withNames } from './names'
import type { Answer } from './worker'

type Module = typeof import('./index')

const svg = (words: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 40"><g class="node"><text>${words}</text></g><g class="node internal-link"><text>Plan</text></g></svg>`

/** Draws `flowchart x` as a picture that says `x`, or does what a text asks for. */
class FakeWorker {
  static all: FakeWorker[] = []
  static orders: Order[] = []
  onmessage: ((event: { data: Answer }) => void) | null = null
  onerror: (() => void) | null = null
  isOver = false
  constructor() {
    FakeWorker.all.push(this)
  }
  terminate(): void {
    this.isOver = true
  }
  postMessage(order: Order): void {
    FakeWorker.orders.push(order)
    const say = (data: Answer, after = 1): void => void setTimeout(() => this.isOver || this.onmessage?.({ data }), after)
    if (order.text.includes('broken')) return void setTimeout(() => this.onerror?.())
    if (order.text.includes('offline')) return say({ problem: 'gone', words: 'Not there.' })
    if (order.text.includes('fetching')) return
    say(null)
    if (order.text.includes('hang')) return
    if (order.text.includes('oops')) return say({ problem: 'mistake', words: 'Expected a name', line: 2 }, 2)
    say({ svg: svg(order.text.replace('flowchart ', '')), kind: 'Flowchart' }, 2)
  }
}

let diagram: Module
let arrived = 0
let stop: () => void

beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('Worker', FakeWorker)
  FakeWorker.all = []
  FakeWorker.orders = []
  vi.resetModules()
  const ready = await import('../markdown/ready')
  arrived = 0
  stop = ready.onPartReady(() => (arrived += 1))
  diagram = await import('./index')
})
afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('style')
})

const show = (text: string, from = 'a.md'): HTMLElement => {
  const page = document.createElement('div')
  const html = diagram.diagramHtml({
    text,
    from,
    id: ' id="^x"',
    source: `<pre>${text.replace(/</g, '&lt;')}</pre>`,
    link: ({ target, words }) => `<a data-href="${target}">${words}</a>`,
  })
  page.innerHTML = html ?? 'only its source'
  return page
}
const wordsIn = (page: HTMLElement): string => {
  const src = page.querySelector('img')?.src ?? ''
  return /<text>([^<]*)/.exec(src === '' ? '' : atob(src.split(',')[1]!))?.[1] ?? ''
}
const settle = (time = 20): Promise<unknown> => vi.advanceTimersByTimeAsync(time)

describe('a diagram in a note', () => {
  it('shows its source, then the picture, which is an image and nothing of the page', async () => {
    expect(show('flowchart one').innerHTML).toBe('only its source')
    await settle()
    expect(arrived).toBe(1)
    const page = show('flowchart one')
    expect(page.querySelector('svg')).toBeNull()
    const image = page.querySelector('img')!
    expect(image.src).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(wordsIn(page)).toBe('one')
    expect(image.alt).toBe('Flowchart: one, Plan')
    expect([image.width, image.height]).toEqual([90, 40])
    expect(page.querySelector('figure')!.id).toBe('^x')
    expect(page.querySelector('details:not([open]) > summary')!.textContent).toBe('Show source')
    expect(page.querySelector('details pre')!.textContent).toBe('flowchart one')
    expect(FakeWorker.orders).toHaveLength(1)
  })

  it('lists the notes it names under the picture', async () => {
    const text = 'flowchart A["[[Work/Beds#Soil]]"] B["see [[Work/x|the x]]"] C[[Plan]]'
    show(text)
    await settle()
    expect(FakeWorker.orders[0]!.text).toBe('flowchart A["Beds > Soil"] B["see the x"] C[[Plan]]')
    const links = [...show(text).querySelectorAll('.diagram-links a')].map((a) => `${a.getAttribute('data-href')} ${a.textContent}`)
    expect(links).toEqual(['Work/Beds#Soil Beds > Soil', 'Work/x the x', 'Plan Plan'])
  })

  it('keeps the last good picture while somebody types, and says so after a mistake', async () => {
    show('flowchart one two three')
    await settle()
    expect(wordsIn(show('flowchart one two three oops'))).toBe('one two three')
    await settle()
    const page = show('flowchart one two three oops')
    expect(wordsIn(page)).toBe('one two three')
    expect(page.querySelector('.diagram-problem')!.textContent).toBe('There is a mistake in line 2: Expected a name. The picture is from before it.')
    expect(page.querySelector('details[open] pre')!.textContent).toBe('flowchart one two three oops')
    // And one more key, still with the mistake.
    show('flowchart one two three oops!')
    await settle()
    expect(wordsIn(show('flowchart one two three oops!'))).toBe('one two three')
  })

  it('draws the last good picture again when the colours change', async () => {
    show('flowchart one two three')
    await settle()
    show('flowchart one two three oops')
    await settle()
    document.documentElement.style.setProperty('--accent', '#00ff00')
    await settle()
    show('flowchart one two three oops')
    await settle()
    const page = show('flowchart one two three oops')
    await settle()
    expect(wordsIn(page)).toBe('one two three')
    const last = FakeWorker.orders.filter(({ text }) => text === 'flowchart one two three').at(-1)!
    expect(last.look.colours.accent).toBe('#00ff00')
    const orders = FakeWorker.orders.length
    expect(show('flowchart one two three oops').querySelector('.diagram-problem')!.textContent).toContain('The picture is from before it.')
    await settle()
    expect(FakeWorker.orders).toHaveLength(orders)
  })

  it('shows no picture of another diagram as the one from before', async () => {
    show('flowchart one two three')
    await settle()
    // Both are in the note: the second is no former text of the first.
    const both = (): HTMLElement[] => [show('flowchart one two three oops'), show('flowchart one two three')]
    both()
    await settle()
    const [broken] = both()
    expect(broken!.querySelector('img')).toBeNull()
    expect(broken!.querySelector('.diagram-problem')!.textContent).toBe('There is a mistake in line 2: Expected a name.')
    expect(broken!.querySelector('pre')).not.toBeNull()
    // Nor that of another note.
    show('flowchart one two three oops?', 'b.md')
    await settle()
    expect(show('flowchart one two three oops?', 'b.md').querySelector('img')).toBeNull()
  })

  it('ends a drawing without end after five seconds, and draws the next with a new worker', async () => {
    show('flowchart hang')
    await settle(4900)
    expect(FakeWorker.all[0]!.isOver).toBe(false)
    await settle(200)
    expect(FakeWorker.all[0]!.isOver).toBe(true)
    const page = show('flowchart hang')
    expect(page.querySelector('.diagram-problem')!.textContent).toBe('This diagram took too long to draw.')
    expect(page.querySelector('pre')!.textContent).toBe('flowchart hang')
    show('flowchart next')
    await settle()
    expect(wordsIn(show('flowchart next'))).toBe('next')
    expect(FakeWorker.all).toHaveLength(2)
  })

  it('does not count the time that fetching Mermaid takes', async () => {
    show('flowchart fetching')
    await settle(20_000)
    expect(FakeWorker.all[0]!.isOver).toBe(false)
    expect(show('flowchart fetching').innerHTML).toBe('only its source')
    await settle(41_000)
    expect(show('flowchart fetching').querySelector('.diagram-problem')!.textContent).toBe('The part that draws diagrams could not be loaded.')
  })

  it.each(['broken', 'offline'])('asks again when the line is back: %s', async (what) => {
    show(`flowchart ${what}`)
    await settle()
    expect(show(`flowchart ${what}`).querySelector('.diagram-problem')).not.toBeNull()
    expect(FakeWorker.orders).toHaveLength(1)
    const before = arrived
    dispatchEvent(new Event('online'))
    expect(arrived).toBe(before + 1)
    show(`flowchart ${what}`)
    await settle()
    expect(FakeWorker.orders).toHaveLength(2)
  })

  it('is its source where there is no worker', () => {
    vi.stubGlobal('Worker', undefined)
    expect(show('flowchart one').innerHTML).toBe('only its source')
  })
})

describe('a note with very many diagrams', () => {
  const texts = Array.from({ length: 260 }, (_, at) => `flowchart number ${at} ${'x'.repeat(at % 7)}`)
  /** A page that is drawn anew whenever something is there. */
  async function open(): Promise<{ drawn: () => number; leave: () => void }> {
    const { onPartReady } = await import('../markdown/ready')
    let pictures = 0
    const draw = (): void => void (pictures = texts.filter((text) => show(text).querySelector('img')).length)
    draw()
    return { drawn: () => pictures, leave: onPartReady(() => setTimeout(draw)) }
  }

  it('draws each of them once, and comes to an end', async () => {
    const page = await open()
    await settle(5000)
    expect(page.drawn()).toBe(260)
    expect(FakeWorker.orders).toHaveLength(260)
    expect(arrived).toBeLessThan(40)
    // Also when there was time to clear up, and it is drawn once more.
    await settle(60_000)
    expect(texts.filter((text) => show(text).querySelector('img'))).toHaveLength(260)
    expect(FakeWorker.orders).toHaveLength(260)
    page.leave()
  })

  it('draws none for a note that was left', async () => {
    const orders = FakeWorker.orders
    const page = await open()
    await settle(200)
    page.leave()
    const { onPartReady } = await import('../markdown/ready')
    // One that takes its time, and the others are not looked at any more.
    show('flowchart hang')
    const stopped = onPartReady(() => setTimeout(() => show('flowchart hang')))
    await settle(6000)
    const before = orders.length
    expect(before).toBeLessThan(240)
    await settle(30_000)
    expect(orders.length - before).toBeLessThan(10)
    stopped()
  })

  it('forgets those that no page shows', async () => {
    for (const text of texts) show(text)
    await settle(5000)
    show('flowchart another')
    await settle(30_000)
    expect(FakeWorker.orders).toHaveLength(261)
    for (const text of texts) show(text)
    await settle(5000)
    expect(FakeWorker.orders.length).toBeGreaterThan(300)
    // It shows more than five hundred pages.
  }, 30_000)
})

describe('light, dark and paper', () => {
  const wear = async (paper: string): Promise<void> => {
    document.documentElement.style.setProperty('--bg-primary', paper)
    await settle()
  }

  it('draws anew when the colours change, and shows the old ones until then', async () => {
    show('flowchart one')
    await settle()
    const light = show('flowchart one').querySelector('img')!.src
    const before = arrived
    await wear('#111111')
    expect(arrived).toBe(before + 1)
    expect(show('flowchart one').querySelector('img')!.src).toBe(light)
    await settle()
    expect(FakeWorker.orders.map(({ look }) => look.isDark)).toEqual([false, true, false])
  })

  it('prints the light picture of a dark page', async () => {
    await wear('#111111')
    show('flowchart one')
    await settle()
    const page = show('flowchart one')
    document.body.append(page)
    const image = page.querySelector('img')!
    const dark = image.src
    dispatchEvent(new Event('beforeprint'))
    await wear('#ffffff')
    expect(FakeWorker.orders).toHaveLength(2)
    // The same shapes here, as the fake one knows no colours; what counts is that it was asked for and put back.
    expect(image.dataset.dark).toBe(dark)
    dispatchEvent(new Event('afterprint'))
    expect(image.src).toBe(dark)
    page.remove()
  })

  it('turns a dark picture light on paper when no light one is there yet', async () => {
    await wear('#111111')
    show('flowchart one')
    await settle(3)
    const page = show('flowchart one')
    document.body.append(page)
    const image = page.querySelector('img')!
    dispatchEvent(new Event('beforeprint'))
    expect(image.style.filter).toContain('invert')
    dispatchEvent(new Event('afterprint'))
    expect(image.style.filter).toBe('')
    page.remove()
  })
})

describe('for a website', () => {
  it('gives a light and a dark picture, and null for a mistake', async () => {
    const asked = diagram.drawForSite('flowchart one')
    await settle()
    const made = await asked
    expect(made!.light).toMatchObject({ width: 90, height: 40, alt: 'Flowchart: one, Plan', links: ['Plan'] })
    expect(FakeWorker.orders.map(({ look, isForAll }) => [look.isDark, isForAll])).toEqual([[false, true], [true, true]])
    const wrong = diagram.drawForSite('flowchart oops')
    await settle()
    expect(await wrong).toBeNull()
    const gone = expect(diagram.drawForSite('flowchart offline')).rejects.toThrow('Not there.')
    await settle()
    await gone
  })
})

describe('names of notes in a diagram', () => {
  it('only in quotes, and as somebody else wants to have them', () => {
    expect(withNames('A[[Plan]] "x" B["[[a/Plan.md]] and [[b]]"]')).toEqual({
      text: 'A[[Plan]] "x" B["Plan and b"]',
      links: [{ target: 'a/Plan.md', words: 'Plan' }, { target: 'b', words: 'b' }],
    })
    expect(withNames('A["[[a|say]]"]', () => 'not "here"').text).toBe(`A["not 'here'"]`)
  })
})
