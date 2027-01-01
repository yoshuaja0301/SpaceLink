/** The picture as a whole: what one can ask of it, what it tells, and what is left of it afterwards. */
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { YOU } from '../../core/brain/lights'
import type { Happening } from '../../core/brain/lights'
import type { Brain } from '../../core/brain/places'
import { useHotkeys } from '../useHotkeys'
import { paceOf } from './loop'
import { accentOf, fetchFlat, fetchLater, openScene, startScene } from './scene'
import type { Means, Scene } from './scene'
import { TestClock, TestPicture, brainWith, manyNotes } from './testing'
import { project } from './view'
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
let noCard = false
let noFlat = false
let size = { width: 800, height: 600 }
let resized: ((all: unknown[]) => void)[] = []
let told: [string | null, string][] = []

const stage = () => root.querySelector<HTMLElement>('.brain-stage')!
const now = () => pictures.at(-1)!
const means = (): Means => ({
  now: clock.now,
  picture(canvas, kind) {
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
  scene = startScene(root, means())!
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

/** Where a cell is on the screen, and how large, as the last frame had it. */
const spotOf = (i: number) => {
  const [x, y, deep, half] = now().frames.at(-1)!.spots.subarray(i * 4, i * 4 + 4) as unknown as [number, number, number, number]
  return { x, y, deep, half }
}
const cells = () => now().brains.at(-1)!
/** The cell that is the body of a folder. */
const bodyOf = (name: string) => cells().brain.paths.length + cells().brain.regions.findIndex((one) => one.name === name)

beforeAll(fetchLater)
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

describe('its names, and what hears the hands', () => {
  let isAway = true
  let asked = 0
  const fresh = async () => {
    scene.stop()
    asked = 0
    vi.resetModules()
    vi.doMock('./later', async (real) => {
      asked++
      if (isAway) throw new Error('the network is away')
      return real()
    })
    const { startScene } = await import('./scene')
    scene = startScene(root, means())!
    scene.setBrain(brain())
    clock.pass(4000)
    return startScene
  }
  const layer = () => root.querySelector('.brain-names')
  afterEach(() => {
    vi.doUnmock('./later')
    vi.resetModules()
  })

  it('come after the first picture, which does not wait for them, and are asked for again where the network was away', async () => {
    isAway = true
    await fresh()
    expect(now().frames.length).toBeGreaterThan(0)
    await vi.waitFor(() => expect(asked).toBe(1))
    expect(layer()).toBeNull()
    isAway = false
    await vi.waitFor(() => {
      clock.pass(1000)
      expect(layer()).not.toBeNull()
    })
    clock.pass(1000)
    expect(layer()!.textContent).toContain('Work')
    key('n')
    clock.pass(3000)
    expect(scene.where(HUB)!.x).toBeCloseTo(400, -2)
  })

  it('do not come to a picture that is gone', async () => {
    isAway = false
    const startScene = await fresh()
    const gone = stage()
    scene.stop()
    scene = startScene(root, means())!
    await vi.waitFor(() => expect(layer()).not.toBeNull())
    // What was asked for first has come before.
    expect(gone.querySelector('.brain-names')).toBeNull()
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

  it('on the name of a folder comes to it and chooses it, and on that of the others says so', () => {
    const many = manyNotes(60)
    // As when there are more folders than one can tell apart.
    scene.setBrain({ ...many, regions: many.regions.map((one) => (one.name === 'Projects' ? { ...one, name: 'Other folders', folder: null, kind: 'others' } : one)) })
    clock.pass(4000)
    const others = vi.fn()
    scene.onOthers = others
    const nameOf = (text: string) => [...root.querySelectorAll<HTMLElement>('[data-region]')].find(({ textContent }) => textContent!.startsWith(text))!
    press(1, 1, {}, nameOf('Other folders'))
    expect(others).toHaveBeenCalledOnce()
    expect([told, scene.folder()]).toEqual([[], null])
    const before = now().frames.at(-1)!.eye.distance
    press(1, 1, {}, nameOf('Memory'))
    clock.pass(3000)
    expect(now().frames.at(-1)!.eye.distance).toBeLessThan(before)
    // No note is chosen, but one can ask which folder is.
    expect(told).toEqual([[null, 'no']])
    expect(scene.folder()).toBe(many.regions.find(({ kind }) => kind === 'memory')!.key)
    press(5, 5)
    expect(scene.folder()).toBe(null)
  })

  it('on the body of a folder does the same', () => {
    scene.setTurn(false)
    clock.pass(3000)
    const { x, y } = spotOf(bodyOf('Work'))
    press(x, y)
    expect(scene.folder()).toBe('Work')
  })
})

describe('another network', () => {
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

  it('shows itself where nothing is left of what one looked at from near', () => {
    const isSeen = (path: string) => {
      const at = scene.where(path)
      return at !== null && at.x > 0 && at.y > 0 && at.x < size.width && at.y < size.height
    }
    scene.turnTo('Home/D.md')
    clock.pass(3000)
    // As long as something is there, one stays with it.
    const aim = scene.aim()
    scene.setBrain(brainWith([...paths, 'New.md']))
    clock.pass(3000)
    expect(scene.aim()).toEqual(aim)
    scene.setBrain(brainWith([]))
    scene.setBrain(brainWith(['First/One.md']))
    clock.pass(3000)
    expect(isSeen('First/One.md')).toBe(true)
  })

  it('without any note is still a network', () => {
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
    // Once more when nobody is there any longer.
    expect(count(60_000)).toBeLessThan(3)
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
    const { sparks, runs } = now().frames.at(-1)!
    expect([sparks, runs]).toEqual([[], []])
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
  it('begins with all of it in the picture, large, and not where somebody looked already', () => {
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      size = { width, height }
      for (const count of [1, 3, 12, 600]) {
        scene.stop()
        start()
        const many = manyNotes(count)
        scene.setBrain(many)
        clock.pass(6000)
        const all = many.paths.map((_, i) => spotOf(i))
        const least = Math.min(...all.flatMap(({ x, y }) => [x, y, width - x, height - y]))
        expect(least, `${count} notes in ${width} x ${height}`).toBeGreaterThan(0)
        if (count < 600) continue
        const [wide, high] = (['x', 'y'] as const).map((way) => Math.max(...all.map((one) => one[way])) - Math.min(...all.map((one) => one[way])))
        expect(Math.max(wide! / width, high! / height)).toBeGreaterThan(0.75)
      }
    }
    const aim = { ...scene.aim(), yaw: 4 }
    scene.stop()
    scene = startScene(root, { ...means(), aim })!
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
    scene = startScene(root, { ...means(), aim })!
    expect(scene.aim()).toEqual(aim)
    expect(scene.aim().zoom).toBeGreaterThan(1)
  })

  /** How far to the right the middle of all is, 0 to 1. */
  const middle = () => {
    const [left, right, low, top] = now().brains.at(-1)!.brain.box
    const to = [0, 0, 0]
    project(now().frames.at(-1)!.eye.matrix, (left + right) / 2, (low + top) / 2, 0, to)
    return to[0]!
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

  it('what is chosen comes out from under it, and while one holds something nothing moves', () => {
    scene.setTurn(false)
    scene.turnTo(HUB)
    scene.choose(HUB)
    clock.pass(3000)
    const before = scene.where(HUB)!.y
    expect(before).toBeGreaterThan(300)
    const card = document.createElement('div')
    card.style.backgroundColor = 'rgb(1, 1, 1)'
    card.getBoundingClientRect = () => ({ left: 0, top: 250, width: 800, height: 350 }) as DOMRect
    root.append(card)
    const { x, y } = scene.where(HUB)!
    expect(scene.take(x, y)).toBe(true)
    clock.pass(3000)
    expect(Math.abs(scene.where(HUB)!.y - before)).toBeLessThan(15)
    scene.drop()
    clock.pass(3000)
    expect(scene.where(HUB)!.y).toBeLessThan(240)
    // Its card goes with it.
    scene.choose(null)
    card.remove()
    clock.pass(3000)
    // It sways a little, as all of them do.
    expect(Math.abs(scene.where(HUB)!.y - before)).toBeLessThan(15)
  })

  it('seen whole again it is where the least of it is covered, also while something is chosen that stood aside from near', () => {
    scene.setTurn(false)
    const card = document.createElement('div')
    card.style.backgroundColor = 'rgb(1, 1, 1)'
    card.getBoundingClientRect = () => ({ left: 0, top: 350, width: 800, height: 250 }) as DOMRect
    /** Where all of it is: the middle of each folder. */
    const all = () => {
      clock.pass(3000)
      return cells().brain.regions.map(({ name }) => spotOf(bodyOf(name)))
    }
    scene.turnTo(HUB)
    scene.choose(HUB)
    clock.pass(3000)
    root.append(card)
    clock.pass(3000)
    expect(scene.where(HUB)!.y).toBeLessThan(350)
    scene.whole()
    const chosen = all()
    scene.choose(null)
    const free = all()
    chosen.forEach(({ x, y }, k) => expect(Math.hypot(x - free[k]!.x, y - free[k]!.y)).toBeLessThan(5))
    // From near it stands aside once more.
    scene.choose(HUB)
    scene.turnTo(HUB)
    clock.pass(3000)
    expect(scene.where(HUB)!.y).toBeLessThan(350)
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
  const wheel = (x: number, y: number, by = -120) => stage().dispatchEvent(new WheelEvent('wheel', { deltaY: by, clientX: x, clientY: y, cancelable: true }))
  /** The notes that are cells with arms, with so much of these in the picture. */
  const whole = ({ paths }: Brain, much = 0.7) => {
    clock.pass(40)
    return paths.filter((_, i) => {
      const { x, y, deep, half } = spotOf(i)
      const arms = half * 6 * much
      return deep > 0 && half > 12 && x > arms && y > arms && x < size.width - arms && y < size.height - arms
    })
  }
  const look = (brain: Brain, aim: Partial<Aim>, still = true) => {
    scene?.stop()
    scene = startScene(root, { ...means(), aim: { yaw: 0, pitch: 0, zoom: 1, x: 0, y: 0, z: 0, ...aim } })!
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
        for (let k = 0; k < 10; k++) {
          look(many, { yaw: k * 0.63, pitch: Math.sin(k * 1.7) * 0.35 })
          const [x, y] = [width * (0.3 + 0.4 * ((k * 0.62) % 1)), height * (0.35 + 0.3 * ((k * 0.38) % 1))]
          // The last steps of a hand that goes on when it is as near as it can be.
          for (let i = 0; i < 24; i++) wheel(x, y)
          seen.push(whole(many).length)
        }
        expect(Math.min(...seen), `${count} notes: ${seen}`).toBeGreaterThan(0)
      }
    }, 30_000)
  }

  it('with the keys too, and while it may move', () => {
    const many = manyNotes(40)
    for (let k = 0; k < 6; k++) {
      look(many, { yaw: k }, false)
      clock.pass(4000)
      for (let i = 0; i < 16; i++) key('+')
      expect(whole(many).length, `from ${k}`).toBeGreaterThan(0)
    }
  })

  it('leaves what is under the pointer nearly where it is, and never jumps', () => {
    size = { width: 1140, height: 830 }
    const drifts: number[] = []
    for (const count of [40, 300, 3000]) {
      const many = manyNotes(count)
      for (const [x, y] of [[420, 330], [570, 415], [700, 520], [480, 500]] as const) {
        look(many, {})
        const away = (i: number) => Math.hypot(spotOf(i).x - x, spotOf(i).y - y)
        const i = many.paths.reduce((best, _, one) => (away(one) < away(best) ? one : best), 0)
        const first = spotOf(i)
        let last = first
        for (let step = 0; step < 14; step++) {
          wheel(x, y)
          clock.pass(40)
          const next = spotOf(i)
          expect(Math.hypot(next.x - last.x, next.y - last.y), `${count} notes, step ${step}`).toBeLessThan(130)
          last = next
        }
        if (count >= 300) drifts.push(Math.hypot(last.x - first.x, last.y - first.y))
      }
    }
    // Where there are notes everywhere one comes to where one points.
    expect(drifts.sort((a, b) => a - b)[4], String(drifts)).toBeLessThan(120)
  }, 30_000)

  it('goes nowhere by itself, held still or not, and a turn and a push are free', () => {
    for (const still of [true, false]) {
      look(manyNotes(40), {}, still)
      scene.setTurn(false)
      // It swayed by itself until now, and comes to rest.
      clock.pass(30_000)
      for (let i = 0; i < 4; i++) wheel(...middle())
      const { yaw, ...before } = scene.aim()
      clock.pass(5000)
      const { yaw: later, ...others } = scene.aim()
      expect(others).toEqual(before)
      expect(later).toBeCloseTo(yaw, 6)
      // Beside all that could be pulled.
      const x0 = Array.from({ length: 40 }, (_, k) => k * 10).find((x) => scene.grasp(x, 300) === null)!
      pointer('pointerdown', x0, 300)
      pointer('pointermove', x0 + 60, 300)
      pointer('pointerup', x0 + 60, 300)
      expect(scene.aim().yaw).toBeLessThan(yaw)
      const { x, y, z, zoom } = scene.aim()
      expect([x, y, z, zoom]).toEqual([before.x, before.y, before.z, before.zoom])
    }
  })

  it('leads whoever searches to what was found', () => {
    const many = manyNotes(300)
    look(many, {})
    // The two that are farthest from the middle.
    const far = (path: string) => {
      const { x, y } = scene.where(path)!
      return Math.hypot(x - middle()[0], y - middle()[1])
    }
    const found = [...many.paths].sort((a, b) => far(b) - far(a)).slice(0, 2)
    for (let i = 0; i < 20; i++) wheel(...middle())
    expect(whole(many).some((path) => found.includes(path))).toBe(false)
    look(many, {})
    scene.find(found)
    for (let i = 0; i < 40; i++) wheel(...middle())
    expect(whole(many).some((path) => found.includes(path))).toBe(true)
  })

  it('and a press on the name of the folder there shows all of it', () => {
    const many = manyNotes(300)
    look(many, {})
    for (let i = 0; i < 20; i++) wheel(...middle())
    clock.pass(500)
    const name = root.querySelector<HTMLElement>('.brain-name.is-here')!
    press(1, 1, {}, name)
    clock.pass(100)
    const region = Number(name.dataset.region)
    const own = many.paths.map((_, i) => i).filter((i) => many.region[i] === region)
    const there = own.filter((i) => spotOf(i).x > 0 && spotOf(i).y > 0 && spotOf(i).x < size.width && spotOf(i).y < size.height)
    expect(there.length / own.length).toBeGreaterThan(0.9)
  })
})

describe('taking hold of it', () => {
  const HOME = 'Home/D.md'
  beforeEach(() => {
    scene.setTurn(false)
    clock.pass(3000)
  })
  /** Near enough that a neuron can be meant. */
  const comeTo = (path: string) => {
    scene.turnTo(path)
    clock.pass(3000)
    return scene.where(path)!
  }
  const away = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

  it('only what is large enough to be meant can be pulled: with a finger it must be larger', () => {
    const { x, y } = comeTo(HOME)
    expect(scene.grasp(x, y)).toBe('note')
    expect(scene.grasp(5, 5)).toBe(null)
    scene.whole()
    clock.pass(3000)
    const work = spotOf(bodyOf('Work'))
    expect(scene.grasp(work.x, work.y)).toBe('folder')
    // From afar a neuron is too small to be meant. A little nearer it is enough for a mouse.
    const small = scene.where(HOME)!
    expect(spotOf(paths.indexOf(HOME)).half).toBeLessThan(6)
    expect(scene.grasp(small.x, small.y)).toBe(null)
    for (let i = 0; i < 2; i++) key('+')
    clock.pass(1000)
    expect(spotOf(paths.indexOf(HOME)).half).toBeGreaterThan(6)
    expect(spotOf(paths.indexOf(HOME)).half).toBeLessThan(14)
    const home = scene.where(HOME)!
    expect([scene.grasp(home.x, home.y), scene.grasp(home.x, home.y, true)]).toEqual(['note', null])
    // Nothing is held by asking.
    expect(count(1000)).toBeLessThan(35)
  })

  it('says over what it would be taken', () => {
    const { x, y } = comeTo(HOME)
    pointer('pointermove', x, y)
    expect(stage().style.cursor).toBe('grab')
    // Also at its edge, from where it would be taken as well.
    pointer('pointermove', x + spotOf(paths.indexOf(HOME)).half + 2, y)
    expect(stage().style.cursor).toBe('grab')
    pointer('pointermove', 5, 5)
    expect(stage().style.cursor).toBe('')
  })

  it('a neuron goes where the hand goes, its links are lit, and it swings back to its place', () => {
    const from = comeTo(HOME)
    const aim = scene.aim()
    expect(scene.take(from.x, from.y)).toBe(true)
    scene.pull(60, -40)
    clock.pass(400)
    const held = scene.where(HOME)!
    // The floating is all there is between the two.
    expect(away(held, { x: from.x + 60, y: from.y - 40 })).toBeLessThan(6)
    const frame = now().frames.at(-1)!
    expect([frame.pulled, frame.moves]).toEqual([1, true])
    expect(frame.runs.length).toBeGreaterThan(0)
    // At the full rate while it is held, however still the hand is.
    expect(count(1000)).toBeGreaterThan(50)
    scene.drop()
    clock.pass(1200)
    expect(away(scene.where(HOME)!, from)).toBeLessThan(6)
    expect(now().frames.at(-1)!.pulled).toBe(0)
    expect(scene.aim()).toEqual(aim)
    expect(count(1000)).toBeLessThan(35)
  })

  it('and is back at once where nothing is to move', () => {
    scene.setStill(true)
    const from = comeTo(HOME)
    scene.take(from.x, from.y)
    scene.pull(60, -40)
    clock.pass(50)
    expect(away(scene.where(HOME)!, { x: from.x + 60, y: from.y - 40 })).toBeLessThan(1)
    scene.drop()
    clock.pass(50)
    expect(away(scene.where(HOME)!, from)).toBeLessThan(0.01)
    expect(count(3000)).toBe(0)
  })

  it('a light that runs to a neuron in the hand goes along its bent arm', () => {
    const from = comeTo(HOME)
    scene.take(from.x, from.y)
    scene.pull(70, 50)
    scene.happen({ word: 'link', note: 'Home/C.md', to: HOME, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })
    let nearest = Infinity
    const there = { x: from.x + 70, y: from.y + 50 }
    for (let t = 0; t < 3000; t += 20) {
      clock.pass(20)
      for (const { x, y, kind, size } of now().frames.at(-1)!.sparks) if (kind === 0 && size < 25) nearest = Math.min(nearest, away({ x, y }, there))
    }
    // It ends at the skin of the neuron, there where the hand has it.
    expect(nearest).toBeLessThan(spotOf(paths.indexOf(HOME)).half + 8)
  })

  it('a folder goes with all of its notes, stays, and says where it is now', () => {
    scene.whole()
    clock.pass(3000)
    const moved = vi.fn()
    scene.onMoved = moved
    const work = bodyOf('Work')
    const from = spotOf(work)
    const [hub, home] = [scene.where(HUB)!, scene.where(HOME)!]
    scene.take(from.x, from.y)
    scene.pull(80, 30)
    clock.pass(50)
    expect(away(spotOf(work), { x: from.x + 80, y: from.y + 30 })).toBeLessThan(6)
    expect(away(scene.where(HUB)!, { x: hub.x + 80, y: hub.y + 30 })).toBeLessThan(20)
    expect(away(scene.where(HOME)!, home)).toBeLessThan(6)
    expect(moved).not.toHaveBeenCalled()
    scene.drop()
    expect(moved).toHaveBeenCalledOnce()
    const [key, at] = moved.mock.calls[0]!
    expect(key).toBe('Work')
    clock.pass(2000)
    expect(away(spotOf(work), { x: from.x + 80, y: from.y + 30 })).toBeLessThan(6)
    // With the next network it stays where it is.
    scene.setBrain(brainWith(paths, [[HUB, 'Work/A.md']], '', [{ key, at }]))
    let far = 0
    for (let t = 0; t < 3000; t += 50) {
      clock.pass(50)
      far = Math.max(far, away(spotOf(bodyOf('Work')), { x: from.x + 80, y: from.y + 30 }))
    }
    expect(far).toBeLessThan(12)
  })

  it('and does not jump back when a network comes that was asked for before', () => {
    scene.whole()
    clock.pass(3000)
    const [work] = [spotOf(bodyOf('Work'))]
    scene.take(work.x, work.y)
    scene.pull(80, 0)
    scene.drop()
    const before = now().brains.length
    // Made without what the hand just did: it waits for the next one, but not for ever.
    scene.setBrain(brainWith([...paths, 'New.md']))
    clock.pass(1000)
    expect(now().brains).toHaveLength(before)
    clock.pass(3000)
    expect(now().brains).toHaveLength(before + 1)
  })

  it('a folder that comes right after one was put somewhere is seen all the same', () => {
    scene.whole()
    clock.pass(3000)
    const moved = vi.fn()
    scene.onMoved = moved
    const { x, y } = spotOf(bodyOf('Work'))
    scene.take(x, y)
    scene.pull(10, 0)
    scene.drop()
    const [key, at] = moved.mock.calls[0]!
    const more = ['Books', 'Travel', 'Family', 'Money', 'Research', 'Meetings'].flatMap((name) => Array.from({ length: 12 }, (_, i) => `${name}/${i}.md`))
    scene.setBrain(brainWith([...paths, ...more], [], '', [{ key, at }]))
    clock.pass(3000)
    const outside = cells().brain.paths.filter((_, i) => {
      const { x, y, half } = spotOf(i)
      return Math.min(x, size.width - x, y, size.height - y) < half * 3
    })
    expect(outside).toEqual([])
  })

  it('another network waits while something is in the hand', () => {
    const from = comeTo(HOME)
    scene.take(from.x, from.y)
    const before = now().brains.length
    scene.setBrain(brainWith([...paths, 'New.md']))
    clock.pass(500)
    expect(now().brains).toHaveLength(before)
    scene.drop()
    expect(now().brains).toHaveLength(before + 1)
  })

  /** How far a cell went from where it was, at most, while this time goes by. */
  const strays = (i: () => number, from: { x: number; y: number }, milliseconds: number) => {
    let far = 0
    for (let t = 0; t < milliseconds; t += 40) {
      clock.pass(40)
      far = Math.max(far, away(spotOf(i()), from))
    }
    return far
  }
  /** One folder was let go on another, which is on its way out of there. */
  const crowd = () => {
    scene.whole()
    clock.pass(3000)
    const { at } = cells().brain.regions.find(({ key }) => key === 'Home')!
    scene.setBrain(brainWith(paths, [], '', [{ key: 'Work', at }]))
    clock.pass(300)
  }

  it('what is in the hand stays there, though the network is still on its way to its places', () => {
    crowd()
    const home = () => bodyOf('Home')
    const from = spotOf(home())
    const moved = vi.fn()
    scene.onMoved = moved
    // It would go on: far away from the hand.
    clock.pass(200)
    const later = spotOf(home())
    expect(away(later, from)).toBeGreaterThan(20)
    scene.take(later.x, later.y)
    clock.pass(20)
    const held = spotOf(home())
    expect(away(held, later)).toBeLessThan(6)
    expect(strays(home, held, 1600)).toBeLessThan(1)
    scene.pull(30, -10)
    const to = { x: held.x + 30, y: held.y - 10 }
    expect(strays(home, to, 200)).toBeLessThan(1)
    scene.drop()
    // Nor does it go on when it was let go.
    expect(strays(home, to, 1500)).toBeLessThan(6)
    scene.setBrain(brainWith(paths, [], '', [{ key: 'Home', at: moved.mock.calls[0]![1] }]))
    expect(strays(home, to, 2000)).toBeLessThan(6)
  })

  it('and one that was let go on its way without being pulled goes on to its own place', () => {
    crowd()
    const from = spotOf(bodyOf('Home'))
    const moved = vi.fn()
    scene.onMoved = moved
    scene.take(from.x, from.y)
    clock.pass(400)
    scene.drop()
    clock.pass(2000)
    expect(moved).not.toHaveBeenCalled()
    const { at } = cells().brain.regions.find(({ key }) => key === 'Home')!
    const i = bodyOf('Home') * 4
    at.forEach((one, j) => expect(cells().now[i + j]).toBeCloseTo(one, 5))
  })

  it('a neuron stays in the hand as well while everything makes room for new folders', () => {
    comeTo(HOME)
    scene.setBrain(brainWith([...paths, ...['P', 'Q', 'R', 'S'].flatMap((name) => Array.from({ length: 9 }, (_, i) => `${name}/${i}.md`))]))
    clock.pass(300)
    const i = () => cells().brain.paths.indexOf(HOME)
    const seen = spotOf(i())
    scene.take(seen.x, seen.y)
    clock.pass(20)
    const from = spotOf(i())
    expect(away(from, seen)).toBeLessThan(6)
    expect(strays(i, from, 1800)).toBeLessThan(1)
    scene.drop()
    clock.pass(1500)
    expect(away(scene.where(HOME)!, from)).toBeGreaterThan(20)
  })

  it('and stays under the hand when the window gets another size', () => {
    scene.whole()
    clock.pass(3000)
    const work = () => bodyOf('Work')
    const { x, y } = spotOf(work())
    scene.take(x, y)
    scene.pull(40, 20)
    clock.pass(50)
    const from = spotOf(work())
    size = { width: 560, height: 420 }
    resized[0]!([{ contentRect: size }])
    // Drawn there in the same moment, and to the pixel with the next frame.
    expect(away(spotOf(work()), from)).toBeLessThan(3)
    expect(strays(work, from, 1000)).toBeLessThan(1)
  })

  it('a chosen folder has a place also in the moment in which another network came, and nothing is moved where nothing is seen', () => {
    scene.choose(null, 'Work')
    const moved = vi.fn()
    scene.onMoved = moved
    scene.setBrain(brainWith([...paths, ...Array.from({ length: 40 }, (_, i) => `More/${i}.md`)]))
    expect(scene.nudge(24, 0)).toBe(true)
    expect(moved.mock.calls[0]![1].every(Number.isFinite)).toBe(true)
    size = { width: 0, height: 0 }
    resized[0]!([{ contentRect: size }])
    scene.nudge(24, 0)
    for (const [, at] of moved.mock.calls) expect(at.every(Number.isFinite)).toBe(true)
  })

  it('the chosen folder goes by steps, and where none is chosen nothing does', () => {
    expect(scene.nudge(20, 0)).toBe(false)
    scene.whole()
    clock.pass(3000)
    const name = [...root.querySelectorAll<HTMLElement>('[data-region]')].find(({ textContent }) => textContent!.startsWith('Work'))!
    press(1, 1, {}, name)
    clock.pass(3000)
    const moved = vi.fn()
    scene.onMoved = moved
    const from = spotOf(bodyOf('Work'))
    expect(scene.nudge(20, 0)).toBe(true)
    clock.pass(50)
    expect(away(spotOf(bodyOf('Work')), { x: from.x + 20, y: from.y })).toBeLessThan(6)
    expect(moved).toHaveBeenCalledOnce()
    scene.choose('Work/A.md')
    expect([scene.nudge(-20, 0), scene.nudgeBack()]).toEqual([false, false])
    scene.choose(null, 'Work')
    expect(scene.nudge(-20, 0)).toBe(true)
    clock.pass(50)
    expect(away(spotOf(bodyOf('Work')), from)).toBeLessThan(6)
    expect(moved.mock.calls.map(([name]) => name)).toEqual(['Work', 'Work'])
    for (const nobody of [null, 'Gone']) {
      scene.choose(null, nobody)
      expect(scene.nudge(20, 0)).toBe(false)
    }
  })

  it('with keys one comes to the folder of a note, and from there to the next', () => {
    const seen = () => [told.at(-1)?.[0], scene.folder()]
    key('f')
    const first = scene.folder()
    expect(first).not.toBe(null)
    key('n')
    expect(seen()).toEqual([HUB, null])
    key('f')
    expect(seen()).toEqual([null, 'Work'])
    const all = new Set<string | null>()
    for (let i = 0; i < 3; i++) {
      key('f')
      all.add(scene.folder())
    }
    expect(all.size).toBe(3)
    expect(scene.folder()).toBe('Work')
  })

  it('Alt and the arrows move a chosen folder, again and again, and are for the app everywhere else', () => {
    const page = vi.fn()
    const commands = ['Left', 'Right'].map((way) => ({ id: `nav:${way}`, title: way, section: 'Navigation', shortcut: `Alt+${way}`, run: page }))
    renderHook(() => useHotkeys(commands))
    let put: { key: string; at: Brain['regions'][number]['at'] }[] = []
    // As it is in the app: whoever hears of it makes the next network.
    scene.onMoved = (key, at) => {
      put = at ? [{ key, at }] : []
      scene.setBrain(brainWith(paths, [], '', put))
    }
    const alt = (name: string) => {
      const goes = key(name, { altKey: true, code: name === '0' ? 'Digit0' : name })
      clock.pass(2500)
      return !goes
    }
    scene.whole()
    clock.pass(3000)
    alt('ArrowLeft')
    key('n')
    expect(told.at(-1)![0]).toBe(HUB)
    alt('ArrowRight')
    expect([page.mock.calls.length, put]).toEqual([2, []])
    scene.whole()
    clock.pass(3000)
    const body = spotOf(bodyOf('Work'))
    press(body.x, body.y)
    clock.pass(3000)
    const from = spotOf(bodyOf('Work'))
    const [x] = cells().brain.regions.find((one) => one.key === 'Work')!.at
    const places: number[] = []
    for (let i = 0; i < 3; i++) {
      expect(alt('ArrowRight')).toBe(true)
      places.push(put[0]!.at[0])
    }
    expect([x, ...places]).toEqual([x, ...places].sort((a, b) => a - b))
    expect(spotOf(bodyOf('Work')).x - from.x).toBeGreaterThan(50)
    expect(alt('ArrowLeft')).toBe(true)
    expect(put[0]!.at[0]).toBeLessThan(places[2]!)
    // Somebody else made a note meanwhile.
    scene.setBrain(brainWith([...paths, 'New.md'], [], '', put))
    clock.pass(4000)
    expect(alt('0')).toBe(true)
    expect([put, scene.folder()]).toEqual([[], 'Work'])
    expect(page).toHaveBeenCalledTimes(2)
    scene.choose(null, null)
    alt('ArrowLeft')
    expect(page).toHaveBeenCalledTimes(3)
    cleanup()
  })

  it('the picture goes with a folder that keys move, however far and fast, and with one that goes back', () => {
    let put: { key: string; at: Brain['regions'][number]['at'] }[] = []
    scene.onMoved = (key, at) => {
      put = at ? [{ key, at }] : []
      scene.setBrain(brainWith(paths, [], '', put))
    }
    scene.choose(null, 'Home')
    key('f')
    const name = scene.folder()!
    const inside = () => {
      const { x, y } = spotOf(bodyOf(name))
      return Math.min(x, size.width - x, y, size.height - y)
    }
    // One does not wait until one has come there.
    clock.pass(200)
    const at = () => cells().brain.regions.find(({ key }) => key === name)!.at
    let atEnd = 0
    for (const way of ['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown']) {
      const before = at()
      for (let i = 0; i < 14; i++) {
        key(way, { altKey: true, shiftKey: true, code: way })
        clock.pass(60)
      }
      clock.pass(2500)
      expect(Math.hypot(...at().map((one, j) => one - before[j]!))).toBeGreaterThan(0.15)
      expect(inside()).toBeGreaterThan(40)
      // As far out as it can be it goes no farther, and the picture does not go on without it.
      if (Math.hypot(...at().map((one, j) => one - put[0]!.at[j]!)) < 0.01) continue
      atEnd++
      expect(inside()).toBeGreaterThan(140)
    }
    for (let i = 0; i < 14; i++) key('ArrowRight', { altKey: true, shiftKey: true, code: 'ArrowRight' })
    clock.pass(2500)
    key('0', { altKey: true, code: 'Digit0' })
    clock.pass(2500)
    expect(put).toEqual([])
    expect(inside()).toBeGreaterThan(40)
    expect(atEnd).toBeGreaterThan(0)
    // Whoever sees all of it sees it go back, and nothing else moves for that.
    scene.whole()
    clock.pass(3000)
    const aim = scene.aim()
    for (const [way, more] of [['ArrowRight', {}], ['0', { code: 'Digit0' }]] as const) {
      key(way, { altKey: true, code: way, ...more })
      clock.pass(2500)
      expect(scene.aim()).toEqual(aim)
    }
  })

  describe('with the mouse', () => {
    const drag = (from: { x: number; y: number }, right: number, down: number, more: MouseEventInit = {}) => {
      pointer('pointerdown', from.x, from.y, more)
      for (let k = 1; k <= 8; k++) {
        pointer('pointermove', from.x + (right * k) / 8, from.y + (down * k) / 8, more)
        clock.pass(16)
      }
    }

    it('a drag on a neuron pulls it, and one beside it turns all of it', () => {
      const from = comeTo(HOME)
      const aim = scene.aim()
      drag(from, 50, -30)
      expect(stage().style.cursor).toBe('grabbing')
      expect(away(scene.where(HOME)!, { x: from.x + 50, y: from.y - 30 })).toBeLessThan(6)
      expect(scene.aim()).toEqual(aim)
      pointer('pointerup', from.x + 50, from.y - 30)
      clock.pass(1500)
      expect(away(scene.where(HOME)!, from)).toBeLessThan(6)
      drag({ x: 5, y: 5 }, 100, 0)
      pointer('pointerup', 105, 5)
      expect(scene.aim().yaw).not.toBeCloseTo(aim.yaw, 1)
      expect(told).toEqual([])
    })

    it('Escape puts a folder back to where it was, and nobody hears of it', () => {
      scene.whole()
      clock.pass(3000)
      const moved = vi.fn()
      scene.onMoved = moved
      const from = spotOf(bodyOf('Work'))
      drag(from, 120, 40)
      expect(away(spotOf(bodyOf('Work')), { x: from.x + 120, y: from.y + 40 })).toBeLessThan(6)
      key('Escape')
      clock.pass(100)
      const half = away(spotOf(bodyOf('Work')), from)
      expect(half).toBeGreaterThan(10)
      expect(half).toBeLessThan(120)
      pointer('pointerup', from.x + 120, from.y + 40)
      clock.pass(1000)
      expect(away(spotOf(bodyOf('Work')), from)).toBeLessThan(6)
      expect(moved).not.toHaveBeenCalled()
    })

    it('a folder that was only taken and not moved is not told', () => {
      scene.whole()
      clock.pass(3000)
      const moved = vi.fn()
      scene.onMoved = moved
      const { x, y } = spotOf(bodyOf('Work'))
      scene.take(x, y)
      scene.drop()
      expect(moved).not.toHaveBeenCalled()
    })

    it('the right button shifts all of it, and the wheel is not heard while something is in the hand', () => {
      const from = comeTo(HOME)
      const { yaw, pitch, zoom } = scene.aim()
      drag(from, 60, 20, { button: 2 })
      pointer('pointerup', from.x + 60, from.y + 20, { button: 2 })
      clock.pass(100)
      expect(away(scene.where(HOME)!, { x: from.x + 60, y: from.y + 20 })).toBeLessThan(6)
      expect(scene.aim()).toMatchObject({ yaw, pitch, zoom })
    })

    it('two presses beside everything show all of it again, and two on a note do not', () => {
      const from = comeTo(HOME)
      expect(scene.aim().zoom).toBeGreaterThan(1.5)
      press(from.x, from.y)
      press(5, 5)
      expect(told.at(-1)).toEqual([null, 'no'])
      expect(scene.aim().zoom).toBeGreaterThan(1.5)
      press(5, 5)
      clock.pass(3000)
      expect(scene.aim().zoom).toBe(1)
    })
  })

  it('a finger that was held may take what is small, and what is near it', () => {
    scene.whole()
    clock.pass(3000)
    for (let i = 0; i < 2; i++) key('+')
    clock.pass(1000)
    const i = paths.indexOf(HOME)
    const { x, y, half } = spotOf(i)
    expect(scene.take(x + half + 10, y, true)).toBe(false)
    expect(scene.take(x + half + 10, y, true, true)).toBe(true)
    scene.drop()
  })

  it('a folder goes back to its own place when it is asked to, and does not wait for anything', () => {
    scene.whole()
    clock.pass(3000)
    const moved = vi.fn()
    scene.onMoved = moved
    expect(scene.nudgeBack()).toBe(false)
    const from = spotOf(bodyOf('Work'))
    press(from.x, from.y)
    clock.pass(3000)
    scene.nudge(40, 0)
    expect(key('0', { altKey: true })).toBe(false)
    expect(moved.mock.calls.map(([name, at]) => [name, at === null])).toEqual([['Work', false], ['Work', true]])
    scene.setBrain(brain())
    scene.whole()
    clock.pass(3000)
    expect(away(spotOf(bodyOf('Work')), from)).toBeLessThan(10)
  })

  it('what is near the pointer leans a little towards it, never far, and not where nothing is to move', () => {
    const { x, y } = comeTo(HOME)
    const from = cells().now.slice()
    /** How far a cell is from where it was, in pixels, without the floating. */
    const gone = (i: number) => {
      const { eye, dense } = now().frames.at(-1)!
      const each = (spotOf(i).deep * dense) / eye.scale
      return Math.hypot(...[0, 1, 2].map((j) => cells().now[i * 4 + j]! - from[i * 4 + j]!)) / each
    }
    pointer('pointermove', x + 30, y)
    clock.pass(1500)
    expect(gone(paths.indexOf(HOME))).toBeGreaterThan(2)
    for (let i = 0; i < cells().count; i++) expect(gone(i)).toBeLessThan(6)
    pointer('pointermove', 5, 5)
    clock.pass(3000)
    expect(now().frames.at(-1)!.pulled).toBe(0)
    expect(gone(paths.indexOf(HOME))).toBeLessThan(0.01)
    scene.setStill(true)
    pointer('pointermove', x + 30, y)
    clock.pass(500)
    expect(now().frames.at(-1)!.pulled).toBe(0)
  })

  it('a mouse that lies still on the picture costs nothing: what leaned towards it stays where it is', () => {
    const { x, y } = comeTo(HOME)
    pointer('pointermove', x + 30, y)
    clock.pass(3000)
    const before = now().frames.length
    clock.pass(3000)
    const frames = now().frames.slice(before)
    expect(frames.length).toBeGreaterThan(30)
    // All of it floats, so that a few times a second the place under the mouse is another one.
    expect(frames.filter(({ moves }) => moves).length).toBeLessThan(frames.length / 5)
    // And it leans to where the mouse is, also when that goes on.
    const leaned = now().frames.at(-1)!.pulls.slice(0, 3)
    pointer('pointermove', x - 30, y)
    clock.pass(200)
    const { pulls, eye, dense } = now().frames.at(-1)!
    const each = (spotOf(paths.indexOf(HOME)).deep * dense) / eye.scale
    expect(Math.hypot(...[0, 1, 2].map((j) => pulls[j]! - leaned[j]!)) / each).toBeCloseTo(60, -1)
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

  it('its names go with the picture one sees, and not ahead of it while the next one is made', () => {
    scene.stop()
    noCard = true
    start()
    scene.setBrain(brain())
    clock.pass(2500)
    // All of them: the one in the middle stays where it is while the others go around it.
    const names = () => [...root.querySelectorAll<HTMLElement>('[data-region]')].map((one) => one.style.transform).join()
    const draw = vi.spyOn(TestPicture.prototype, 'draw').mockImplementation(function (this: TestPicture, frame) {
      this.frames.push(frame)
      paceOf(stage())!.busy = true
    })
    const before = names()
    key('ArrowLeft', { shiftKey: true })
    expect(count(400)).toBe(1)
    expect(names()).toBe(before)
    paceOf(stage())!.done(20)
    expect(names()).not.toBe(before)
    draw.mockRestore()
  })

  it('and without a canvas there is nothing, and nothing is left behind', () => {
    scene.stop()
    noCard = noFlat = true
    expect(startScene(root, means())).toBeNull()
    expect(root.childElementCount).toBe(0)
  })

  it('what draws without one is fetched only then, and nothing is asked of the card a second time', async () => {
    scene.stop()
    const asked: string[] = []
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(((kind: string) => void asked.push(kind)) as never)
    const opened = openScene(root)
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
