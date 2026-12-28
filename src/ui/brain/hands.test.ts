/** Fingers, mouse, wheel and keys, as what they mean. */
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

beforeEach(() => {
  clock = 0
  stage = document.createElement('div')
  stage.tabIndex = 0
  stage.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 300 }) as DOMRect
  document.body.append(stage)
  work = Object.fromEntries(['hold', 'letGo', 'turn', 'push', 'nearer', 'point', 'press', 'turnBy', 'step', 'open', 'whole'].map((name) => [name, vi.fn()])) as typeof work
  off = giveHands(stage, work as unknown as HandsWork)
})
afterEach(() => {
  off()
  stage.remove()
})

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
    expect(work.press).toHaveBeenCalledWith({ x: 102, y: 51 }, { finger: true, mod: false, element: stage })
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

  it('with the other buttons does nothing', () => {
    pointer('pointerdown', 1, 150, 80, { ...mouse, button: 2 })
    expect(work.hold).not.toHaveBeenCalled()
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
    key('Enter')
    key('Enter', { ctrlKey: true })
    expect(work.open.mock.calls).toEqual([[false], [true]])
  })

  it('do the same with Caps Lock on', () => {
    key('N')
    key('P')
    expect(work.step.mock.calls).toEqual([[1], [-1]])
  })

  it('that mean something else go on to the page', () => {
    const heard = vi.fn()
    document.body.addEventListener('keydown', heard)
    for (const [name, more] of [['x', {}], ['Escape', {}], ['Tab', {}], ['l', {}], ['0', { ctrlKey: true }], ['ArrowLeft', { altKey: true }], ['n', { metaKey: true }]] as const) {
      expect(key(name, more).defaultPrevented).toBe(false)
    }
    expect(heard).toHaveBeenCalledTimes(7)
    key('n')
    expect(heard).toHaveBeenCalledTimes(7)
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
