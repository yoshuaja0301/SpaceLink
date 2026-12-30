/** The picture as a whole: what one can ask of it, what it tells, and what is left of it afterwards. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { YOU } from '../../core/brain/lights'
import type { Happening } from '../../core/brain/lights'
import type { Brain } from '../../core/brain/places'
import { accentOf, fetchFlat, openScene, startScene } from './scene'
import type { Means, Scene } from './scene'
import { TestClock, TestPicture, brainWith, manyNotes, testShape } from './testing'
import { bodyOf, project } from './view'
import type { Aim } from './view'

// Minutes pass in here, and a busy machine takes its time to draw all of them.
vi.setConfig({ testTimeout: 60_000 })

const { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout } = window
const HUB = 'Work/Hub.md'
const paths = [HUB, 'Work/A.md', 'Work/B.md', 'Home/C.md', 'Home/D.md', 'Loose.md']
const brain = () => brainWith(paths, [[HUB, 'Work/A.md'], [HUB, 'Work/B.md'], [HUB, 'Home/C.md'], ['Home/C.md', 'Home/D.md']])
const changed = (note: string): Happening => ({ word: 'changed', note, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })

let clock: TestClock
let root: HTMLElement
let scene: Scene
let pictures: TestPicture[]
/** The picture says that it can draw more than before. */
let hasMore: (() => void) | undefined
let noCard = false
let noFlat = false
let size = { width: 800, height: 600 }
let resized: ((all: unknown[]) => void)[] = []
let told: [string | null, string][] = []

const stage = () => root.querySelector<HTMLElement>('.brain-stage')!
const now = () => pictures.at(-1)!
const means = (): Means => ({
  now: clock.now,
  picture(canvas, _shape, kind, more) {
    hasMore = more
    if (kind === 'card' ? noCard : noFlat) throw new Error('none here')
    // As the real one does: a canvas is asked for one kind of drawing only.
    if (canvas.dataset.kind && canvas.dataset.kind !== kind) throw new Error('was asked for the other kind')
    canvas.dataset.kind = kind
    const picture = new TestPicture(kind)
    pictures.push(picture)
    return picture
  },
})
const start = () => {
  scene = startScene(root, testShape(), means())!
  scene.onChoose = (path, open) => told.push([path, open])
}
const key = (name: string, more: KeyboardEventInit = {}) => stage().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }))
const pointer = (type: string, x: number, y: number, more: MouseEventInit = {}, on: Element = stage()) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...more })
  on.dispatchEvent(Object.assign(event, { pointerId: 1, pointerType: 'mouse' }))
}
const press = (x: number, y: number, more: MouseEventInit = {}, on?: Element) => {
  pointer('pointerdown', x, y, more, on)
  pointer('pointerup', x, y, more, on)
}
const count = (milliseconds: number) => {
  const before = now().frames.length
  clock.pass(milliseconds)
  return now().frames.length - before
}

beforeEach(() => {
  clock = new TestClock()
  noCard = noFlat = false
  size = { width: 800, height: 600 }
  pictures = []
  resized = []
  told = []
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ left: 0, top: 0, ...size }) as DOMRect)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(heard: (all: unknown[]) => void) {
        resized.push(heard)
      }
      observe() {}
      disconnect() {
        resized.pop()
      }
    },
  )
  root = document.createElement('div')
  document.body.append(root)
  start()
  scene.setBrain(brain())
  clock.pass(4000)
})
afterEach(() => {
  scene?.stop()
  root.remove()
  Object.assign(window, { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout })
  Object.assign(globalThis, { clearTimeout })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('what it is for who does not see it', () => {
  it('says what it is, how large, and can be reached with the keyboard', () => {
    expect(stage().getAttribute('role')).toBe('application')
    expect(stage().getAttribute('aria-label')).toContain('6 notes')
    expect(stage().tabIndex).toBe(0)
    expect(root.querySelector('canvas')!.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('keys', () => {
  it('go through the notes, the most linked first, round and round, and open one', () => {
    for (let i = 0; i < 7; i++) key('n')
    expect(told.map(([path]) => path)).toEqual([HUB, 'Home/C.md', 'Home/D.md', 'Work/A.md', 'Work/B.md', 'Loose.md', HUB])
    key('p')
    expect(told.at(-1)).toEqual(['Loose.md', 'no'])
    key('Enter')
    key('Enter', { ctrlKey: true })
    expect(told.slice(-2)).toEqual([['Loose.md', 'here'], ['Loose.md', 'new']])
  })

  it('bring the note to the front', () => {
    for (let i = 0; i < 6; i++) {
      key('n')
      clock.pass(3000)
      const at = scene.where(told.at(-1)![0]!)!
      expect(at.x).toBeGreaterThan(200)
      expect(at.x).toBeLessThan(600)
      expect(at.y).toBeGreaterThan(100)
      expect(at.y).toBeLessThan(500)
    }
  })

  it('open nothing while nothing is chosen', () => {
    key('Enter')
    expect(told).toEqual([])
  })
})

describe('a press', () => {
  it('chooses the note, a second one opens it, and beside it nothing is chosen any more', () => {
    scene.setTurn(false)
    scene.turnTo(HUB)
    clock.pass(3000)
    const { x, y } = scene.where(HUB)!
    press(x + 3, y - 2)
    press(x, y)
    expect(told).toEqual([[HUB, 'no'], [HUB, 'here']])
    press(5, 5)
    expect(told.at(-1)).toEqual([null, 'no'])
    press(5, 5)
    expect(told).toHaveLength(3)
  })

  it('with Ctrl opens it beside at once', () => {
    scene.turnTo(HUB)
    clock.pass(3000)
    const { x, y } = scene.where(HUB)!
    press(x, y, { ctrlKey: true })
    expect(told).toEqual([[HUB, 'new']])
  })

  it('on the name of a folder turns to it, and on that of the others says so', () => {
    const many = manyNotes(60)
    // As when there are more folders than one can tell apart. The largest has its name there from every side.
    const most = Math.max(...many.regions.map(({ count }) => count))
    scene.setBrain({ ...many, regions: many.regions.map((one) => (one.count === most ? { ...one, name: 'Other folders', folder: null } : one)) })
    clock.pass(4000)
    const others = vi.fn()
    scene.onOthers = others
    const name = [...root.querySelectorAll<HTMLElement>('[data-region]')].find(({ textContent }) => textContent!.startsWith('Other folders'))!
    press(1, 1, {}, name)
    expect(others).toHaveBeenCalledOnce()
    const folder = [...root.querySelectorAll<HTMLElement>('[data-region]')].find((one) => one !== name)!
    const before = now().frames.at(-1)!.eye.distance
    press(1, 1, {}, folder)
    clock.pass(3000)
    expect(now().frames.at(-1)!.eye.distance).toBeLessThan(before)
    expect(told).toEqual([])
  })
})

describe('another brain', () => {
  it('waits while a finger is on the picture', () => {
    pointer('pointerdown', 400, 300)
    const before = now().brains.length
    scene.setBrain(brainWith([...paths, 'New.md']))
    clock.pass(500)
    expect(now().brains).toHaveLength(before)
    pointer('pointerup', 400, 300)
    clock.pass(100)
    expect(now().brains).toHaveLength(before + 1)
  })

  it('keeps the chosen note, and says so when it is gone', () => {
    scene.choose(HUB)
    scene.setBrain(brainWith([...paths, 'New.md']))
    expect(told).toEqual([])
    scene.setBrain(brainWith(paths.slice(1)))
    expect(told).toEqual([[null, 'no']])
  })

  it('a choice that came from outside is not told back', () => {
    scene.choose(HUB)
    scene.choose(null)
    expect(told).toEqual([])
  })

  it('without any note is still a brain', () => {
    scene.setBrain(brainWith([]))
    key('n')
    clock.pass(2000)
    expect(told).toEqual([])
    expect(count(200)).toBeGreaterThan(3)
  })
})

describe('when it is drawn', () => {
  it('thirty times a second at rest, and seldom after ninety seconds', () => {
    expect(count(1000)).toBeLessThan(35)
    clock.pass(95_000)
    expect(count(1000)).toBeLessThan(10)
    scene.happen(changed(HUB))
    expect(count(500)).toBeGreaterThan(25)
  })

  it('what waits wakes it when it comes, and not each time it is told again', () => {
    const waits = { note: HUB, why: 'suggested', who: null } as const
    scene.hold([waits])
    clock.pass(95_000)
    expect(count(1000)).toBeLessThan(10)
    scene.hold([{ ...waits }])
    expect(count(1000)).toBeLessThan(10)
    scene.hold([waits, { note: 'Loose.md', why: 'took', who: { key: YOU, kind: 'person', name: 'You' } }])
    expect(count(1000)).toBeGreaterThan(25)
  })

  it('what an answer rests on wakes it, says its number, and is led to first', () => {
    const cited = [{ path: 'Home/D.md', number: 1 }]
    const badges = () => [...root.querySelectorAll('.brain-name.is-source')].map(({ textContent }) => textContent)
    clock.pass(95_000)
    scene.sources(cited)
    expect(count(1000)).toBeGreaterThan(25)
    expect(badges()).toEqual(['1D'])
    clock.pass(95_000)
    scene.sources([...cited])
    expect(count(1000)).toBeLessThan(10)
    scene.sources([])
    expect(count(1000)).toBeGreaterThan(25)
    expect(badges()).toEqual([])
  })

  it('less often at rest without a card, and at once again for what happens', () => {
    scene.stop()
    noCard = true
    start()
    scene.setBrain(brain())
    clock.pass(4000)
    const frames = count(2000)
    expect(frames).toBeGreaterThan(36)
    expect(frames).toBeLessThan(52)
    scene.happen(changed(HUB))
    expect(count(500)).toBeGreaterThan(25)
  })

  it('once more when the picture can draw more than before, held still too', () => {
    scene.setStill(true)
    clock.pass(5000)
    expect(count(2000)).toBe(0)
    hasMore!()
    expect(count(2000)).toBe(1)
    scene.stop()
    hasMore!()
    expect(count(2000)).toBe(0)
  })

  it('once more when it is known who made a suggestion, held still too, and not when that light is over', () => {
    scene.setStill(true)
    scene.happen({ ...changed(HUB), word: 'suggested', who: null })
    clock.pass(1500)
    const who = { key: 'person:anna', kind: 'person', name: 'Anna' } as const
    scene.named(HUB, who)
    expect(count(200)).toBeGreaterThan(0)
    clock.pass(20_000)
    scene.named(HUB, who)
    expect(count(5000)).toBe(0)
  })

  it('never at rest when nothing may move, and only a few times for what happens', () => {
    scene.setStill(true)
    clock.pass(3000)
    expect(count(60_000)).toBe(0)
    scene.happen(changed(HUB))
    expect(count(20_000)).toBeLessThan(40)
    expect(count(60_000)).toBe(0)
  })

  it('shows at the moment when it is seen again what is still lit then, and not what was long ago', () => {
    let hidden = true
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    document.dispatchEvent(new Event('visibilitychange'))
    for (let i = 0; i < 40; i++) scene.happen(changed(HUB))
    expect(count(60_000)).toBe(0)
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    clock.pass(50)
    const { strokes } = now().frames.at(-1)!
    expect([strokes.sparks, strokes.bands]).toEqual([0, 0])
    Reflect.deleteProperty(document, 'hidden')
  })
})

describe('its size', () => {
  const resize = (width: number, height: number, points?: { inlineSize: number; blockSize: number }) => {
    size = { width, height }
    resized[0]!([{ contentRect: size, ...(points && { devicePixelContentBoxSize: [points] }) }])
  }
  const canvas = () => root.querySelector('canvas')!

  it('is that of the window, and it is drawn in the same moment so that nothing flashes', () => {
    const before = now().frames.length
    resize(500, 400)
    expect([canvas().width, canvas().height]).toEqual([500, 400])
    expect(now().frames.length).toBe(before + 1)
    expect(now().frames.at(-1)).toMatchObject({ width: 500, height: 400 })
  })

  it('is sharp on a dense screen, also where the browser counts pixels instead of points', () => {
    vi.stubGlobal('devicePixelRatio', 2)
    resize(500, 401, { inlineSize: 1000, blockSize: 801 })
    expect([canvas().width, canvas().height]).toEqual([1000, 801])
    resize(300, 200, { inlineSize: 300, blockSize: 200 })
    expect([canvas().width, canvas().height]).toEqual([600, 400])
  })

  it('has only so many points, however large and dense the screen is', () => {
    vi.stubGlobal('devicePixelRatio', 3)
    resize(390, 844)
    expect(canvas().width).toBe(780)
    resize(2560, 1440)
    expect(canvas().width * canvas().height).toBeLessThan(4_700_000)
    expect(canvas().width).toBeGreaterThan(2560)
  })

  it('may be nothing for a while', () => {
    resize(0, 0)
    clock.pass(500)
    resize(400, 300)
    expect(now().frames.at(-1)).toMatchObject({ width: 400, height: 300 })
  })
})

describe('the view', () => {
  it('with few notes begins where the most linked one is seen, and not where somebody looked already', () => {
    for (const first of ['Work', 'Home', 'Loose', 'Another', 'Last']) {
      scene.stop()
      start()
      const [hub, ...others] = [`${first}/Hub.md`, `${first}/A.md`, 'Other/B.md', 'More/C.md']
      const few = brainWith([hub!, ...others], others.map((one) => [hub!, one]))
      scene.setBrain(few)
      clock.pass(20)
      const { eye } = now().frames.at(-1)!
      const at = [0, 1, 2].map((j) => few.at[j]! * few.grow)
      const facing = at.reduce((sum, one, j) => sum + few.up[j]! * (eye.at[j]! - one), 0) / Math.hypot(...at.map((one, j) => eye.at[j]! - one))
      expect(facing, first).toBeGreaterThan(0.35)
    }
    const aim = { ...scene.aim(), yaw: 4 }
    scene.stop()
    scene = startScene(root, testShape(), { ...means(), aim })!
    scene.setBrain(brain())
    expect(scene.aim().yaw).toBe(4)
  })

  it('a key that was pressed before there was a note goes to one as soon as there is', () => {
    scene.stop()
    start()
    key('n')
    expect(told).toEqual([])
    scene.setBrain(brain())
    expect(told).toEqual([[HUB, 'no']])
    scene.setBrain(brain())
    expect(told).toHaveLength(1)
  })

  it('can be taken over by the next picture', () => {
    for (let i = 0; i < 4; i++) key('ArrowRight')
    key('+')
    const aim = scene.aim()
    scene.stop()
    scene = startScene(root, testShape(), { ...means(), aim })!
    expect(scene.aim()).toEqual(aim)
    expect(scene.aim().zoom).toBeGreaterThan(1)
  })

  const middle = () => {
    const to = [0, 0, 0]
    project(now().frames.at(-1)!.eye.matrix, 0, 0, 0, to)
    return to[1]!
  }

  it('makes room for what lies over it, but not for a menu, not while a note is chosen, and not when it is held still', () => {
    clock.pass(3000)
    const before = middle()
    const card = document.createElement('div')
    card.style.backgroundColor = 'rgb(1, 1, 1)'
    card.setAttribute('role', 'menu')
    card.getBoundingClientRect = () => ({ left: 500, top: 0, width: 300, height: 250 }) as DOMRect
    root.append(card)
    clock.pass(3000)
    expect(middle()).toBeCloseTo(before)
    card.removeAttribute('role')
    scene.choose(HUB)
    clock.pass(3000)
    expect(middle()).toBeCloseTo(before)
    scene.choose(null)
    scene.setStill(true)
    key('ArrowRight')
    clock.pass(3000)
    expect(middle()).toBeCloseTo(before)
    scene.setStill(false)
    clock.pass(3000)
    expect(Math.abs(middle() - before)).toBeGreaterThan(0.05)
    card.remove()
  })

  it('makes room for help that came by itself, and not for help that was asked for', () => {
    clock.pass(3000)
    const before = middle()
    const help = document.createElement('div')
    help.style.backgroundColor = 'rgb(1, 1, 1)'
    help.setAttribute('role', 'dialog')
    help.innerHTML = '<p>One light, one note.</p>'
    help.getBoundingClientRect = () => ({ left: 500, top: 0, width: 300, height: 250 }) as DOMRect
    root.append(help)
    clock.pass(3000)
    expect(middle()).toBeCloseTo(before)
    help.dataset.stays = 'true'
    clock.pass(3000)
    expect(Math.abs(middle() - before)).toBeGreaterThan(0.05)
    help.remove()
    clock.pass(3000)
    expect(middle()).toBeCloseTo(before)
  })

  it('held still from the beginning, it makes room once and stays there when something happens', () => {
    scene.stop()
    start()
    scene.setStill(true)
    // Drawn without a brain, which comes a moment later, and so does what stands over it.
    clock.pass(100)
    scene.setBrain(brain())
    clock.pass(300)
    const before = middle()
    const card = document.createElement('div')
    card.style.backgroundColor = 'rgb(1, 1, 1)'
    let high = 250
    card.getBoundingClientRect = () => ({ left: 500, top: 0, width: 300, height: high }) as DOMRect
    root.append(card)
    clock.pass(5000)
    const there = middle()
    expect(Math.abs(there - before)).toBeGreaterThan(0.05)
    expect(count(5000)).toBe(0)
    high = 400
    scene.happen(changed(HUB))
    clock.pass(5000)
    expect(middle()).toBe(there)
    card.remove()
  })
})

describe('coming near', () => {
  const skin = testShape()
  const wheel = (x: number, y: number, by = -120) => stage().dispatchEvent(new WheelEvent('wheel', { deltaY: by, clientX: x, clientY: y, cancelable: true }))
  /** Where a point of the brain is on the screen after the next frame. */
  const seenAt = (x: number, y: number, z: number) => {
    clock.pass(40)
    const { eye, grow } = now().frames.at(-1)!
    const to = [0, 0, 0]
    project(eye.matrix, x * grow, y * grow, z * grow, to)
    return { x: to[0]! * size.width, y: to[1]! * size.height, deep: to[2]! }
  }
  /** The point of the skin that is seen there, or -1. */
  const under = (x: number, y: number) => {
    let best = -1
    let least = Infinity
    clock.pass(40)
    const { eye, grow } = now().frames.at(-1)!
    const to = [0, 0, 0]
    for (let i = 0; i < skin.count; i++) {
      project(eye.matrix, skin.at[i * 3]! * grow, skin.at[i * 3 + 1]! * grow, skin.at[i * 3 + 2]! * grow, to)
      if (Math.hypot(to[0]! * size.width - x, to[1]! * size.height - y) * to[2]! > 0.05 * eye.scale || to[2]! >= least) continue
      best = i
      least = to[2]!
    }
    return { i: best, deep: least }
  }
  /** The neurons whose body is in the picture with so much of its arms, with nothing before them. */
  const whole = ({ paths, at, up }: Brain, much = 0.7) => {
    clock.pass(40)
    const { eye, grow } = now().frames.at(-1)!
    const crowd = Math.min(1, Math.max(0.22, Math.sqrt(900 / paths.length)))
    return paths.filter((_, i) => {
      const place = [0, 1, 2].map((j) => at[i * 4 + j]! * grow)
      const to = [0, 0, 0]
      project(eye.matrix, place[0]!, place[1]!, place[2]!, to)
      const [x, y] = [to[0]! * size.width, to[1]! * size.height]
      const arms = (bodyOf((at[i * 4 + 3]! * eye.scale) / to[2]!) / 2) * 7.8 * (0.6 + 0.4 * crowd) * much
      const faces = place.reduce((sum, one, j) => sum + up[i * 4 + j]! * (eye.at[j]! - one), 0) / to[2]!
      return faces > 0.3 && x > arms && y > arms && x < size.width - arms && y < size.height - arms && to[2]! - under(x, y).deep < 0.35
    })
  }
  const look = (brain: Brain, aim: Partial<Aim>, still = true) => {
    scene?.stop()
    scene = startScene(root, skin, { ...means(), aim: { yaw: 1, pitch: 0.2, zoom: 1, x: 0, y: 0, ...aim } })!
    scene.setStill(still)
    scene.setBrain(brain)
    clock.pass(40)
  }
  const middle = () => [size.width / 2, size.height / 2] as const

  for (const [width, height] of [[1140, 830], [390, 844]] as const) {
    it(`ends where a whole neuron is seen, wherever one points and however few there are, in ${width} x ${height}`, () => {
      size = { width, height }
      for (const count of [5, 40, 300, 3000]) {
        const many = manyNotes(count)
        const seen: number[] = []
        const inView: number[] = []
        for (let k = 0; k < 10; k++) {
          look(many, { yaw: k * 0.63, pitch: Math.sin(k * 1.7) * 0.35 })
          const [x, y] = [width * (0.3 + 0.4 * ((k * 0.62) % 1)), height * (0.35 + 0.3 * ((k * 0.38) % 1))]
          // The last steps of a hand that goes on when it is as near as it can be.
          for (let i = 0; i < 20; i++) wheel(x, y)
          seen.push(whole(many).length)
          inView.push(whole(many, 0).length)
        }
        expect(Math.min(...seen), `${count} notes: ${seen}`).toBeGreaterThan(0)
        // With a few hundred there are several.
        if (count >= 300) expect(inView.sort((a, b) => a - b)[4], `${count} notes: ${inView}`).toBeGreaterThan(2)
      }
    }, 30_000)
  }

  it('with the keys too, and while it may move', () => {
    const many = manyNotes(40)
    for (let k = 0; k < 6; k++) {
      look(many, { yaw: k }, false)
      for (let i = 0; i < 12; i++) key('+')
      expect(whole(many).length, `from ${k}`).toBeGreaterThan(0)
    }
  })

  it('leaves what is under the pointer nearly where it is, and never jumps', () => {
    size = { width: 1140, height: 830 }
    const drifts: number[] = []
    for (const count of [40, 300, 3000]) {
      for (const [x, y] of [[420, 330], [570, 415], [700, 520], [480, 500]] as const) {
        look(manyNotes(count), {})
        const { i } = under(x, y)
        expect(i).toBeGreaterThan(-1)
        const there = () => seenAt(skin.at[i * 3]!, skin.at[i * 3 + 1]!, skin.at[i * 3 + 2]!)
        const first = there()
        let last = first
        for (let step = 0; step < 14; step++) {
          wheel(x, y)
          const next = there()
          expect(Math.hypot(next.x - last.x, next.y - last.y), `${count} notes, step ${step}`).toBeLessThan(130)
          last = next
        }
        if (count >= 300) drifts.push(Math.hypot(last.x - first.x, last.y - first.y))
      }
    }
    // Where there are notes everywhere one comes to where one points.
    expect(drifts.sort((a, b) => a - b)[4], String(drifts)).toBeLessThan(80)
  }, 30_000)

  it('goes nowhere by itself, held still or not, and a turn and a push are free', () => {
    for (const still of [true, false]) {
      look(manyNotes(40), {}, still)
      scene.setTurn(false)
      // It turned by itself until now, and comes to rest.
      clock.pass(30_000)
      for (let i = 0; i < 4; i++) wheel(...middle())
      const { x, y, zoom, pitch, yaw } = scene.aim()
      clock.pass(5000)
      const { yaw: later, ...others } = scene.aim()
      expect(others).toEqual({ x, y, zoom, pitch })
      expect(later).toBeCloseTo(yaw, 6)
      pointer('pointerdown', 400, 300)
      pointer('pointermove', 460, 300)
      pointer('pointerup', 460, 300)
      expect(scene.aim().yaw).toBeLessThan(yaw)
      expect([scene.aim().x, scene.aim().y, scene.aim().zoom]).toEqual([x, y, zoom])
    }
  })

  it('leads whoever searches to what was found on this side', () => {
    const many = manyNotes(300)
    look(many, {})
    // The two that are farthest from the middle, of those one sees now.
    const far = (path: string) => {
      const { x, y } = scene.where(path)!
      return Math.hypot(x - middle()[0], y - middle()[1])
    }
    const found = whole(many, 0).sort((a, b) => far(b) - far(a)).slice(0, 2)
    for (let i = 0; i < 20; i++) wheel(...middle())
    expect(whole(many).some((path) => found.includes(path))).toBe(false)
    look(many, {})
    scene.find(found)
    for (let i = 0; i < 40; i++) wheel(...middle())
    expect(whole(many).some((path) => found.includes(path))).toBe(true)
  })

  it('and a press on the name of the folder shows its notes', () => {
    const many = manyNotes(300)
    look(many, {})
    for (let i = 0; i < 14; i++) wheel(...middle())
    clock.pass(500)
    const name = root.querySelector<HTMLElement>('.brain-name.is-here')!
    press(1, 1, {}, name)
    const region = Number(name.dataset.region)
    expect(whole(many).some((path) => many.region[many.paths.indexOf(path)] === region)).toBe(true)
  })
})

describe('without a card', () => {
  const lose = (canvas = root.querySelector('canvas')!) => {
    const event = new Event('webglcontextlost', { cancelable: true })
    canvas.dispatchEvent(event)
    return { canvas, event }
  }

  it('it is flat from the beginning', () => {
    scene.stop()
    noCard = true
    start()
    scene.setBrain(brain())
    expect(stage().dataset.picture).toBe('flat')
    expect(count(200)).toBeGreaterThan(3)
  })

  it('and without a canvas there is nothing, and nothing is left behind', () => {
    scene.stop()
    noCard = noFlat = true
    expect(startScene(root, testShape(), means())).toBeNull()
    expect(root.childElementCount).toBe(0)
  })

  it('what draws without one is fetched only then, and nothing is asked of the card a second time', async () => {
    scene.stop()
    const asked: string[] = []
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(((kind: string) => void asked.push(kind)) as never)
    const opened = openScene(root, testShape())
    expect(asked.filter((kind) => kind === 'webgl2')).toHaveLength(1)
    // There is no canvas here either.
    expect(await opened).toBeNull()
    expect(asked.filter((kind) => kind === 'webgl2')).toHaveLength(1)
    expect(root.childElementCount).toBe(0)
    start()
  })

  it('a card that is taken away before the flat picture was fetched gives its place as soon as it is there', async () => {
    noFlat = true
    const { canvas } = lose()
    expect(stage().dataset.picture).toBe('card')
    noFlat = false
    await fetchFlat()
    await Promise.resolve()
    expect(stage().dataset.picture).toBe('flat')
    canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(stage().dataset.picture).toBe('card')
  })

  it('a card that is taken away gives its place to the flat picture at once, and gets it back', () => {
    scene.choose(HUB)
    const { canvas, event } = lose()
    expect(event.defaultPrevented).toBe(true)
    expect(stage().dataset.picture).toBe('flat')
    expect(now().brains).toHaveLength(1)
    expect(now().skins).toBeGreaterThan(0)
    expect(now().frames.length).toBeGreaterThan(0)
    clock.pass(1000)
    canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(stage().dataset.picture).toBe('card')
    expect(root.querySelector('canvas')).toBe(canvas)
    expect(root.querySelectorAll('canvas')).toHaveLength(1)
    expect(pictures.map(({ stopped }) => stopped)).toEqual([1, 1, 0])
    key('Enter')
    expect(told).toEqual([[HUB, 'here']])
  })

  it('is not waited for longer than five seconds, nor taken again and again', () => {
    const { canvas } = lose()
    clock.pass(6000)
    canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(stage().dataset.picture).toBe('flat')

    scene.stop()
    start()
    for (let i = 0; i < 4; i++) {
      const gone = lose()
      clock.pass(100)
      gone.canvas.dispatchEvent(new Event('webglcontextrestored'))
    }
    expect(stage().dataset.picture).toBe('flat')
  })

  const drag = (milliseconds: number, frames: number) => {
    for (let i = 0; i < frames; i++) {
      key(i % 2 ? 'ArrowLeft' : 'ArrowRight')
      clock.at += milliseconds
      clock.pass(16)
    }
  }
  it('that is too slow draws less, and then gives its place away', () => {
    drag(60, 10)
    expect(now().eased).toBeGreaterThan(0)
    expect(stage().dataset.picture).toBe('card')
    drag(60, 80)
    expect(stage().dataset.picture).toBe('flat')
  })

  it('a slow computer has less while it moves, and what stands still is as sharp as on any other', () => {
    scene.stop()
    noCard = true
    start()
    scene.setBrain(brain())
    clock.pass(100)
    const { width, height } = now().frames.at(-1)!
    drag(200, 100)
    expect(now().eased).toBe(2)
    expect([now().frames.at(-1)!.width, now().frames.at(-1)!.height]).toEqual([width, height])
  })
})

describe('colours', () => {
  it('of the theme, by day and by night', () => {
    scene.setLook('light')
    clock.pass(100)
    expect(now().frames.at(-1)!.paint.light).toBe(true)
    expect(stage().dataset.look).toBe('light')
    scene.setLook('dark')
    clock.pass(100)
    expect(now().frames.at(-1)!.paint.light).toBe(false)
  })

  it('the accent is read as the browser gives it', () => {
    const element = document.createElement('i')
    document.body.append(element)
    element.style.color = 'rgb(255, 0, 51)'
    expect(accentOf(element, false)).toEqual([1, 0, 0.2])
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ color: 'color(srgb 0.1 0.2 0.3)' } as CSSStyleDeclaration)
    expect(accentOf(element, false)).toEqual([0.1, 0.2, 0.3])
    vi.mocked(window.getComputedStyle).mockReturnValue({ color: 'what is this' } as CSSStyleDeclaration)
    expect(accentOf(element, true)).toHaveLength(3)
    element.remove()
  })
})

it('names stay clear of what lies over the picture', () => {
  const card = document.createElement('div')
  card.style.backgroundColor = 'rgb(1, 1, 1)'
  root.append(card)
  card.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 250 }) as DOMRect
  clock.pass(3000)
  const heights = [...root.querySelectorAll<HTMLElement>('[data-brain-name]')].filter(({ style }) => Number(style.opacity) > 0.1).map(({ style }) => Number(/, (-?[\d.]+)px/.exec(style.transform)![1]))
  expect(heights.length).toBeGreaterThan(0)
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(250)
})

it('opened and closed fifty times it leaves nothing: no picture, no listener, no timer, no element', () => {
  scene.stop()
  expect(clock.waiting).toBe(0)
  const add = EventTarget.prototype.addEventListener
  const remove = EventTarget.prototype.removeEventListener
  const listening = new Map<EventTarget, Map<unknown, Set<string>>>()
  const kinds = (target: EventTarget, does: unknown): Set<string> => {
    const all = listening.get(target) ?? listening.set(target, new Map()).get(target)!
    return all.get(does) ?? all.set(does, new Set()).get(does)!
  }
  vi.spyOn(EventTarget.prototype, 'addEventListener').mockImplementation(function (this: EventTarget, type, does, how) {
    kinds(this, does).add(type)
    return add.call(this, type, does, how)
  })
  vi.spyOn(EventTarget.prototype, 'removeEventListener').mockImplementation(function (this: EventTarget, type, does, how) {
    kinds(this, does).delete(type)
    return remove.call(this, type, does, how)
  })
  pictures = []
  const notes = manyNotes(40)
  for (let i = 0; i < 50; i++) {
    start()
    scene.setBrain(notes)
    scene.happen(changed(notes.paths[0]!))
    clock.pass(300)
    // Some are closed while their card is away.
    if (i % 5 === 0) root.querySelector('canvas')!.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
    scene.stop()
    scene.stop()
  }
  expect(pictures.length).toBe(60)
  expect(pictures.every(({ stopped }) => stopped === 1)).toBe(true)
  expect([...listening.values()].flatMap((all) => [...all.values()].flatMap((types) => [...types]))).toEqual([])
  expect(listening.size).toBeGreaterThan(50)
  expect(resized).toHaveLength(0)
  expect(clock.waiting).toBe(0)
  expect(root.childElementCount).toBe(0)
})
