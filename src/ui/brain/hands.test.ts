/** Fingers, mouse, wheel and keys, as what they mean. */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { giveHands } from './hands'
import type { HandsWork } from './hands'

let stage: HTMLElement
let work: { [K in keyof HandsWork]: ReturnType<typeof vi.fn> }
let off: () => void
let clock = 0

const pointer = (type: string, id: number, x: number, y: number, more: Partial<PointerEventInit> = {}): Event => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...more })
  Object.assign(event, { pointerId: id, pointerType: more.pointerType ?? 'touch' })
  Object.defineProperty(event, 'timeStamp', { value: clock })
  stage.dispatchEvent(event)
  return event
}
const key = (name: string, more: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more })
  stage.dispatchEvent(event)
  return event
}

/** What is drawn where: the hand can take hold of it. With a finger only when it is `large`, or when the finger was held there. */
let drawn: { x: number; y: number; large: boolean } | null = null
/** What is chosen can be moved with the keys. */
let movable = false

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  clock = 0
  drawn = null
  movable = false
  stage = document.createElement('div')
  stage.tabIndex = 0
  stage.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 300 }) as DOMRect
  document.body.append(stage)
  work = Object.fromEntries(['hold', 'letGo', 'turn', 'push', 'nearer', 'take', 'pull', 'putBack', 'point', 'press', 'turnBy', 'step', 'folder', 'open', 'whole', 'nudge', 'nudgeBack'].map((name) => [name, vi.fn()])) as typeof work
  work.take.mockImplementation(({ x, y }: { x: number; y: number }, { finger, held }: { finger: boolean; held: boolean }) => drawn !== null && Math.hypot(x - drawn.x, y - drawn.y) < 12 && (drawn.large || !finger || held))
  work.nudge.mockImplementation(() => movable)
  work.nudgeBack.mockImplementation(() => movable)
  off = giveHands(stage, work as unknown as HandsWork)
})
afterEach(() => {
  off()
  stage.remove()
  vi.useRealTimers()
})
/** What was done, in the order it was done. Being held, let go and pointed at is always there. */
const done = () =>
  Object.entries(work)
    .filter(([name]) => !['hold', 'letGo', 'point', 'take'].includes(name))
    .flatMap(([name, { mock }]) => mock.calls.map((all, k) => ({ name, all, at: mock.invocationCallOrder[k]! })))
    .sort((a, b) => a.at - b.at)
    .map(({ name, all }) => [name, ...all])

describe('one finger', () => {
  it('turns the brain, and lets it go with the time since it was last moved', () => {
    pointer('pointerdown', 1, 200, 100)
    expect(work.hold).toHaveBeenCalledOnce()
    clock = 16
    pointer('pointermove', 1, 220, 104)
    expect(work.turn).toHaveBeenCalledWith(20, 4, 0.016)
    clock = 66
    pointer('pointerup', 1, 220, 104)
    expect(work.letGo).toHaveBeenCalledWith(0.05)
    expect(work.press).not.toHaveBeenCalled()
  })

  it('presses when it hardly moved, and does not turn it then', () => {
    pointer('pointerdown', 1, 200, 100)
    pointer('pointermove', 1, 202, 101)
    clock = 200
    pointer('pointerup', 1, 202, 101)
    expect(work.turn).not.toHaveBeenCalled()
    expect(work.press).toHaveBeenCalledWith({ x: 102, y: 51 }, { finger: true, mod: false, twice: false, element: stage })
  })

  it('presses also when the page was busy and hears of it late', () => {
    clock = 5000
    const late = vi.spyOn(performance, 'now').mockReturnValue(5100)
    pointer('pointerdown', 1, 200, 100)
    late.mockReturnValue(6900)
    clock = 5080
    pointer('pointerup', 1, 200, 100)
    late.mockRestore()
    expect(work.press).toHaveBeenCalledOnce()
  })

  it('changes nothing about how the picture looks while it is held: other parts of the app fade what is in the hand', () => {
    const folder = join(process.cwd(), 'src/styles')
    const styled = readdirSync(folder).flatMap((name) => readFileSync(join(folder, name), 'utf8').match(/\[data-[\w-]+/g) ?? [])
    expect(styled).toContain('[data-held')
    pointer('pointerdown', 1, 200, 100)
    pointer('pointermove', 1, 230, 100)
    expect(styled.filter((one) => stage.matches(`${one}]`))).toEqual([])
    expect(stage.className).toBe('')
  })

  it('that stays for long presses nothing', () => {
    pointer('pointerdown', 1, 200, 100)
    clock = 900
    pointer('pointerup', 1, 200, 100)
    expect(work.press).not.toHaveBeenCalled()
  })

  it('that is taken away by the browser presses nothing', () => {
    pointer('pointerdown', 1, 200, 100)
    pointer('pointercancel', 1, 200, 100)
    expect(work.letGo).toHaveBeenCalledOnce()
    expect(work.press).not.toHaveBeenCalled()
  })
})

describe('what is drawn under the hand', () => {
  const mouse = { pointerType: 'mouse' }

  it('is pulled and nothing is turned, and is under the hand from the beginning', () => {
    drawn = { x: 100, y: 50, large: false }
    pointer('pointerdown', 1, 200, 100, mouse)
    pointer('pointermove', 1, 203, 100, mouse)
    expect(work.take).not.toHaveBeenCalled()
    pointer('pointermove', 1, 210, 104, mouse)
    pointer('pointermove', 1, 215, 104, mouse)
    pointer('pointerup', 1, 215, 104, mouse)
    expect(work.take).toHaveBeenCalledExactlyOnceWith({ x: 100, y: 50 }, { finger: false, held: false })
    expect(done()).toEqual([['pull', 10, 4], ['pull', 5, 0]])
    expect(work.letGo).toHaveBeenCalledWith(Infinity)
  })

  it('is seen under the mouse as soon as it is let go, and a finger that is gone points at nothing', () => {
    const drag = (to: number, more = {}) => {
      pointer('pointerdown', 1, 200, 100, more)
      pointer('pointermove', 1, to, 104, more)
      pointer('pointerup', 1, to, 104, more)
    }
    drag(230, mouse)
    expect(work.point).toHaveBeenCalledExactlyOnceWith({ x: 130, y: 54 }, null)
    expect(work.letGo.mock.invocationCallOrder[0]).toBeLessThan(work.point.mock.invocationCallOrder[0]!)
    drag(900, mouse)
    expect(work.point).toHaveBeenLastCalledWith(null, null)
    drag(230)
    expect(work.point).toHaveBeenCalledTimes(2)
  })

  it('is only pressed when the hand did not move', () => {
    drawn = { x: 100, y: 50, large: true }
    pointer('pointerdown', 1, 200, 100, mouse)
    pointer('pointerup', 1, 200, 100, mouse)
    expect(done().map(([name]) => name)).toEqual(['press'])
  })

  it('is not pulled out of the picture, and comes with the hand again when that is back', () => {
    drawn = { x: 100, y: 50, large: true }
    pointer('pointerdown', 1, 200, 100, mouse)
    pointer('pointermove', 1, -500, 100, mouse)
    pointer('pointermove', 1, -900, 60, mouse)
    pointer('pointermove', 1, 150, 100, mouse)
    expect(done()).toEqual([['pull', -100, 0], ['pull', 0, -40], ['pull', 50, 40]])
  })

  it('small is turned over by a finger, and taken by one that was held there', () => {
    drawn = { x: 100, y: 50, large: false }
    pointer('pointerdown', 1, 200, 100)
    pointer('pointermove', 1, 220, 100)
    vi.advanceTimersByTime(1000)
    pointer('pointerup', 1, 220, 100)
    expect(done().map(([name]) => name)).toEqual(['turn'])
    work.take.mockClear()
    pointer('pointerdown', 1, 200, 100)
    vi.advanceTimersByTime(240)
    expect(work.take).not.toHaveBeenCalled()
    vi.advanceTimersByTime(20)
    expect(work.take).toHaveBeenCalledExactlyOnceWith({ x: 100, y: 50 }, { finger: true, held: true })
    pointer('pointermove', 1, 202, 100)
    pointer('pointermove', 1, 240, 100)
    expect(done().slice(1)).toEqual([['pull', 2, 0], ['pull', 38, 0]])
  })

  it('large is pulled by a finger at once', () => {
    drawn = { x: 100, y: 50, large: true }
    pointer('pointerdown', 1, 200, 100)
    pointer('pointermove', 1, 200, 120)
    expect(done()).toEqual([['pull', 0, 20]])
  })

  it('held for a moment and let go is still a press', () => {
    drawn = { x: 100, y: 50, large: false }
    pointer('pointerdown', 1, 200, 100)
    vi.advanceTimersByTime(300)
    clock = 300
    pointer('pointerup', 1, 200, 100)
    expect(done().map(([name]) => name)).toEqual(['press'])
  })

  it('by a finger that shakes a little is a press, and moves nothing', () => {
    drawn = { x: 100, y: 50, large: true }
    pointer('pointerdown', 1, 200, 100)
    vi.advanceTimersByTime(300)
    clock = 380
    pointer('pointermove', 1, 202, 101)
    pointer('pointerup', 1, 202, 101)
    expect(done().map(([name]) => name)).toEqual(['pull', 'putBack', 'press'])
  })

  it('was not meant when a second finger comes soon: then two fingers do what they always do', () => {
    drawn = { x: 100, y: 50, large: true }
    pointer('pointerdown', 1, 200, 100)
    pointer('pointermove', 1, 210, 100)
    pointer('pointerdown', 2, 300, 100)
    pointer('pointermove', 2, 390, 100)
    expect(done().map(([name]) => name)).toEqual(['pull', 'putBack', 'push', 'nearer'])
    pointer('pointerup', 2, 390, 100)
    // The finger that stays turns it, and does not take hold of anything.
    pointer('pointermove', 1, 210, 140)
    expect(done().at(-1)![0]).toBe('turn')
  })

  it('stays with the finger that pulls it when another one comes late', () => {
    drawn = { x: 100, y: 50, large: true }
    pointer('pointerdown', 1, 200, 100)
    pointer('pointermove', 1, 280, 100)
    pointer('pointerdown', 2, 300, 200)
    pointer('pointermove', 2, 300, 260)
    pointer('pointermove', 1, 290, 100)
    expect(done()).toEqual([['pull', 80, 0], ['pull', 10, 0]])
    // And is let go with it, not with the last one.
    expect(work.letGo).not.toHaveBeenCalled()
    pointer('pointerup', 1, 290, 100)
    expect(work.letGo).toHaveBeenCalledOnce()
    pointer('pointermove', 2, 300, 300)
    expect(done()).toHaveLength(2)
  })

  it('goes back with Escape, or when the browser takes the finger away', () => {
    drawn = { x: 100, y: 50, large: true }
    pointer('pointerdown', 1, 200, 100, mouse)
    pointer('pointermove', 1, 280, 100, mouse)
    expect(key('Escape').defaultPrevented).toBe(true)
    pointer('pointermove', 1, 300, 100, mouse)
    pointer('pointerup', 1, 300, 100, mouse)
    expect(done()).toEqual([['pull', 80, 0], ['putBack']])
    expect(key('Escape').defaultPrevented).toBe(false)
    pointer('pointerdown', 1, 200, 100)
    pointer('pointermove', 1, 280, 100)
    pointer('pointercancel', 1, 280, 100)
    expect(done().slice(2)).toEqual([['pull', 80, 0], ['putBack']])
  })

  it('does not come nearer with the wheel while it is in the hand', () => {
    drawn = { x: 100, y: 50, large: true }
    const wheel = () => stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 200, clientY: 100, cancelable: true }))
    pointer('pointerdown', 1, 200, 100, mouse)
    pointer('pointermove', 1, 280, 100, mouse)
    wheel()
    expect(work.nearer).not.toHaveBeenCalled()
    pointer('pointerup', 1, 280, 100, mouse)
    wheel()
    expect(work.nearer).toHaveBeenCalledOnce()
  })
})

describe('two presses', () => {
  const twice = () => work.press.mock.calls.map(([, how]) => (how as { twice: boolean }).twice)
  const press = (x: number, y: number, at: number, more?: Partial<PointerEventInit>) => {
    clock = at
    pointer('pointerdown', 1, x, y, more)
    pointer('pointerup', 1, x, y, more)
  }
  it('soon after each other at the same place are one double press, and a third one is not another', () => {
    press(200, 100, 1000)
    press(204, 103, 1250)
    press(204, 103, 1400)
    expect(twice()).toEqual([false, true, false])
  })
  it('are two when much time or way is between them, and a finger has more room than a mouse', () => {
    press(200, 100, 1000)
    press(200, 100, 1500)
    press(260, 100, 1600)
    expect(twice()).toEqual([false, false, false])
    press(200, 100, 5000)
    press(220, 100, 5200)
    press(200, 100, 9000, { pointerType: 'mouse' })
    press(220, 100, 9200, { pointerType: 'mouse' })
    expect(twice().slice(3)).toEqual([false, true, false, false])
  })
})

describe('two fingers', () => {
  it('bring it nearer about the middle between them, and push it', () => {
    pointer('pointerdown', 1, 200, 200)
    pointer('pointerdown', 2, 300, 200)
    pointer('pointermove', 2, 400, 200)
    expect(work.nearer).toHaveBeenCalledWith(2, 0, 0)
    // The middle between them was 50 to the left of that of the picture, and goes there.
    expect(work.push).toHaveBeenCalledWith(50, 0, -50, 0)
    expect(work.turn).not.toHaveBeenCalled()
  })

  it('press nothing, and it does not swing on afterwards', () => {
    pointer('pointerdown', 1, 200, 200)
    pointer('pointerdown', 2, 300, 200)
    pointer('pointerup', 2, 300, 200)
    expect(work.letGo).not.toHaveBeenCalled()
    pointer('pointerup', 1, 200, 200)
    expect(work.letGo).toHaveBeenCalledWith(Infinity)
    expect(work.press).not.toHaveBeenCalled()
  })
})

describe('a mouse', () => {
  const mouse = { pointerType: 'mouse' }
  it('points while no button is held, and at nothing when it leaves', () => {
    pointer('pointermove', 1, 150, 80, mouse)
    expect(work.point).toHaveBeenLastCalledWith({ x: 50, y: 30 }, stage)
    pointer('pointerleave', 1, 0, 0, mouse)
    expect(work.point).toHaveBeenLastCalledWith(null, null)
  })

  it('with the button in the middle does nothing', () => {
    pointer('pointerdown', 1, 150, 80, { ...mouse, button: 1 })
    expect(work.hold).not.toHaveBeenCalled()
  })

  it.each([['the right button', { button: 2 }], ['Shift', { shiftKey: true }]])('with %s shifts it, presses nothing, and does not swing on', (_, how) => {
    // Also where there is something that could be pulled.
    drawn = { x: 100, y: 50, large: true }
    pointer('pointerdown', 1, 200, 100, { ...mouse, ...how })
    pointer('pointermove', 1, 230, 110, { ...mouse, ...how })
    pointer('pointermove', 1, 231, 110, { ...mouse, ...how })
    clock = 10
    pointer('pointerup', 1, 231, 110, { ...mouse, ...how })
    // From where the hand was, as seen from the middle of the picture.
    expect(done()).toEqual([['push', 30, 10, -100, -100], ['push', 1, 0, -70, -90]])
    expect(work.letGo).toHaveBeenCalledWith(Infinity)
    pointer('pointerdown', 1, 200, 100, { ...mouse, ...how })
    pointer('pointerup', 1, 200, 100, { ...mouse, ...how })
    expect(work.press).not.toHaveBeenCalled()
  })

  it('with Shift only later goes on by shifting', () => {
    pointer('pointerdown', 1, 200, 100, mouse)
    pointer('pointermove', 1, 220, 100, mouse)
    pointer('pointermove', 1, 240, 100, { ...mouse, shiftKey: true })
    expect(done().map(([name]) => name)).toEqual(['turn', 'push'])
    // Whoever let go of Shift first turns it again, and it was not thrown.
    clock = 5
    pointer('pointerup', 1, 240, 100, mouse)
    expect(work.letGo).toHaveBeenCalledWith(Infinity)
  })

  it('never opens the menu of the browser, however late that comes', () => {
    pointer('pointerdown', 1, 150, 80, { ...mouse, button: 2 })
    pointer('pointerup', 1, 150, 80, { ...mouse, button: 2 })
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    stage.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('pressed with Ctrl says so', () => {
    pointer('pointerdown', 1, 150, 80, mouse)
    pointer('pointerup', 1, 150, 80, { ...mouse, ctrlKey: true })
    expect(work.press.mock.calls[0]![1]).toMatchObject({ finger: false, mod: true })
  })

  it('with its wheel brings nearer what is under it, and the page does not move', () => {
    const turn = (more: WheelEventInit) => {
      const event = new WheelEvent('wheel', { clientX: 100, clientY: 50, bubbles: true, cancelable: true, ...more })
      stage.dispatchEvent(event)
      return event
    }
    expect(turn({ deltaY: -100 }).defaultPrevented).toBe(true)
    const [factor, x, y] = work.nearer.mock.calls[0]!
    expect(factor).toBeGreaterThan(1.1)
    expect([x, y]).toEqual([-200, -150])
    turn({ deltaY: 100 })
    expect(work.nearer.mock.calls[1]![0]).toBeCloseTo(1 / factor)
    // Three lines are as much as a hundred pixels, and no turn of a wheel is a leap.
    turn({ deltaY: 3, deltaMode: 1 })
    expect(work.nearer.mock.calls[2]![0]).toBeCloseTo(1 / factor, 1)
    turn({ deltaY: -100000 })
    expect(work.nearer.mock.calls[3]![0]).toBeLessThan(1.6)
  })
})

describe('keys', () => {
  it('turn it, more with Shift', () => {
    expect(key('ArrowRight').defaultPrevented).toBe(true)
    key('ArrowRight', { shiftKey: true })
    const [[one], [far]] = work.turnBy.mock.calls as [[number], [number]]
    expect(one).toBeLessThan(0)
    expect(far).toBeLessThan(one)
    key('ArrowUp')
    expect(work.turnBy).toHaveBeenLastCalledWith(0, expect.any(Number))
  })

  it('bring it nearer, show it whole, go from note to note and open one', () => {
    key('+')
    key('-')
    expect(work.nearer.mock.calls.map(([factor]) => factor > 1)).toEqual([true, false])
    key('0')
    expect(work.whole).toHaveBeenCalledOnce()
    key('n')
    key('p')
    expect(work.step.mock.calls).toEqual([[1], [-1]])
    key('f')
    expect(work.folder).toHaveBeenCalledOnce()
    key('Enter')
    key('Enter', { ctrlKey: true })
    expect(work.open.mock.calls).toEqual([[false], [true]])
  })

  it('do the same with Caps Lock on', () => {
    key('N')
    key('P')
    expect(work.step.mock.calls).toEqual([[1], [-1]])
  })

  it('with Alt move the chosen folder, more with Shift, and put it back', () => {
    movable = true
    expect(key('ArrowRight', { altKey: true }).defaultPrevented).toBe(true)
    key('ArrowUp', { altKey: true })
    key('ArrowLeft', { altKey: true, shiftKey: true })
    // A Mac writes another sign with it.
    for (const [name, code] of [['0', 'Digit0'], ['º', 'Digit0'], ['0', 'Numpad0']] as const) expect(key(name, { altKey: true, code }).defaultPrevented).toBe(true)
    const [[right], [, up], [far]] = work.nudge.mock.calls as [number, number][]
    expect([right! > 0, up! < 0, far! < -right!]).toEqual([true, true, true])
    expect(work.nudgeBack).toHaveBeenCalledTimes(3)
    expect([work.turnBy, work.whole].flatMap(({ mock }) => mock.calls)).toEqual([])
  })

  it('that mean something else go on to the page', () => {
    const heard = vi.fn()
    document.body.addEventListener('keydown', heard)
    for (const [name, more] of [['x', {}], ['Escape', {}], ['Tab', {}], ['l', {}], ['0', { ctrlKey: true }], ['ArrowLeft', { altKey: true }], ['0', { altKey: true }], ['n', { metaKey: true }]] as const) {
      expect(key(name, more).defaultPrevented).toBe(false)
    }
    expect(heard).toHaveBeenCalledTimes(8)
    key('n')
    expect(heard).toHaveBeenCalledTimes(8)
    document.body.removeEventListener('keydown', heard)
  })
})

it('hears nothing any more once it is over', () => {
  off()
  pointer('pointerdown', 1, 200, 100)
  key('n')
  expect(work.hold).not.toHaveBeenCalled()
  expect(work.step).not.toHaveBeenCalled()
})
