/** When a frame is drawn, and when none is. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RESTS, paceOf, restsFor, startLoop } from './loop'
import type { Loop } from './loop'
import { TestClock } from './testing'

const { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout } = window
let clock: TestClock
let next = 0
let frames: number[] = []
let slow = vi.fn()
let loop: Loop
let hidden = false
let watch: ((all: { isIntersecting: boolean }[]) => void) | null = null
let watching = 0
let stage: HTMLElement
/** Milliseconds of work a frame takes in the page. */
let work = 0
/** What a frame does more. */
let more: () => void = () => {}

const start = () => {
  stage = document.createElement('div')
  loop = startLoop(stage, { frame: (seconds) => ((clock.at += work), more(), frames.push(seconds), next), slow }, clock.now)
}
const count = (milliseconds: number): number => {
  frames = []
  clock.pass(milliseconds)
  return frames.length
}
const hide = (is: boolean) => {
  hidden = is
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  clock = new TestClock()
  next = 0
  work = 0
  more = () => {}
  frames = []
  slow = vi.fn()
  hidden = false
  watching = 0
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(heard: typeof watch) {
        watch = heard
      }
      observe() {
        watching++
      }
      disconnect() {
        watching--
      }
    },
  )
  start()
})
afterEach(() => {
  loop.stop()
  Object.assign(window, { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout })
  Object.assign(globalThis, { clearTimeout })
  Reflect.deleteProperty(document, 'hidden')
  vi.unstubAllGlobals()
})

describe('how often', () => {
  it('with every picture of the screen while something moves', () => {
    expect(count(1000)).toBeGreaterThan(58)
  })

  it('thirty times a second at rest, and seldom after a long quiet', () => {
    next = restsFor(5, false)
    clock.pass(50)
    expect(count(1000)).toBeGreaterThan(27)
    expect(count(1000)).toBeLessThan(33)
    next = restsFor(100, false)
    clock.pass(200)
    expect(count(1000)).toBeLessThanOrEqual(8)
    next = restsFor(700, false)
    clock.pass(300)
    expect(count(1000)).toBeLessThanOrEqual(4)
  })

  it('sooner seldom when the battery is nearly empty', () => {
    expect(restsFor(30, false)).toBe(RESTS)
    expect(restsFor(30, true)).toBeGreaterThan(100)
  })

  it('not at all when nothing comes next, until something happens', () => {
    next = Infinity
    clock.pass(50)
    expect(count(10_000)).toBe(0)
    expect(clock.waiting).toBe(0)
    loop.wake()
    expect(count(1000)).toBe(1)
  })

  it('at once when something happens during a long rest', () => {
    next = 250
    clock.pass(100)
    loop.wake()
    expect(count(20)).toBe(1)
  })

  it('never waits for two things', () => {
    next = 125
    for (let i = 0; i < 20; i++) {
      loop.wake()
      clock.pass(7)
      expect(clock.waiting).toBeLessThanOrEqual(1)
    }
  })
})

describe('never while nobody sees it', () => {
  it('when the window is hidden, and at once when it is there again', () => {
    clock.pass(100)
    hide(true)
    expect(clock.waiting).toBe(0)
    expect(count(5000)).toBe(0)
    loop.wake()
    expect(count(5000)).toBe(0)
    hide(false)
    expect(count(100)).toBeGreaterThan(3)
  })

  it('when it is scrolled out of sight', () => {
    watch!([{ isIntersecting: false }])
    expect(loop.seen).toBe(false)
    expect(count(5000)).toBe(0)
    watch!([{ isIntersecting: false }, { isIntersecting: true }])
    expect(count(100)).toBeGreaterThan(3)
  })
})

describe('when it takes too long', () => {
  const drag = (milliseconds: number, times: number) => {
    // A slow computer: the clock goes on while a frame is made.
    for (let i = 0; i < times; i++) {
      clock.at += milliseconds
      clock.pass(16)
    }
  }
  it('says so after a few frames, and not for one that was slow', () => {
    clock.pass(500)
    drag(200, 1)
    clock.pass(1000)
    expect(slow).not.toHaveBeenCalled()
    drag(60, 40)
    expect(slow).toHaveBeenCalled()
    expect(slow.mock.calls[0]![0]).toBeGreaterThanOrEqual(60)
  })

  it('does not count what comes right after something large was made, nor a computer that slept', () => {
    clock.pass(500)
    drag(5000, 30)
    expect(slow).not.toHaveBeenCalled()
  })

  it('does not take the pauses at rest for slowness', () => {
    next = 125
    clock.pass(20_000)
    expect(slow).not.toHaveBeenCalled()
  })
})

describe('when a frame is much work', () => {
  /** How much of a second is work. */
  const busy = (): number => {
    clock.pass(3000)
    return (count(10_000) * work) / 10_000
  }

  it('turns smoothly at rest and leaves some of the core, and takes a sixth of it after a long quiet', () => {
    next = restsFor(5, false, true)
    for (work of [40, 80]) expect(busy()).toBeLessThan(0.85)
    expect(count(1000)).toBeGreaterThanOrEqual(9)
    work = 50
    clock.pass(3000)
    expect(count(1000)).toBeGreaterThanOrEqual(14)
    next = restsFor(100, false, true)
    work = 40
    expect(busy()).toBeLessThan(0.18)
    expect(count(1000)).toBeGreaterThanOrEqual(4)
    work = 60
    expect(busy()).toBeLessThan(0.21)
    expect(count(1000)).toBeGreaterThanOrEqual(3)
  })

  it('turns no more slowly at rest because something else keeps the computer busy now and then', () => {
    next = restsFor(5, false, true)
    work = 40
    clock.pass(3000)
    const calm = count(3000)
    // Every fourth frame has to wait for the processor, and seems to be three times as much work.
    let n = 0
    more = () => {
      work = n++ % 4 === 0 ? 120 : 40
    }
    clock.pass(3000)
    expect(count(3000)).toBeGreaterThan(calm * 0.7)
    // Where each of them takes long it still turns, and does not jump.
    more = () => {}
    work = 120
    clock.pass(9000)
    expect(count(3000)).toBeGreaterThanOrEqual(16)
  })

  it('does not count that while something moves', () => {
    work = 40
    clock.pass(1000)
    // As soon as the screen shows the next one.
    expect(count(1000)).toBeGreaterThan(16)
  })

  it('hardly draws while somebody writes elsewhere, and goes on when they are done', () => {
    document.body.append(stage)
    const note = document.body.appendChild(document.createElement('textarea'))
    const write = (into: Element, times: number): number => {
      frames = []
      for (let i = 0; i < times; i++) {
        into.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
        clock.pass(200)
      }
      return frames.length
    }
    work = 40
    next = restsFor(5, false, true)
    const before = busy()
    write(note, 10)
    expect((write(note, 50) * work) / 10_000).toBeLessThan(before / 6)
    // Whoever steers the brain with keys does not wait.
    clock.pass(3000)
    expect((write(stage, 50) * work) / 10_000).toBeGreaterThan(before * 0.9)
    // What happens while they write is seen, but not in every picture of the screen.
    next = 0
    write(note, 5)
    const some = write(note, 5)
    expect(some).toBeGreaterThanOrEqual(5)
    expect(some * work).toBeLessThan(550)
    clock.pass(3000)
    expect(count(1000)).toBeGreaterThan(16)
    note.remove()
    stage.remove()
  })

  it('ends with that when the brain is gone', () => {
    const off = vi.spyOn(document, 'removeEventListener')
    loop.stop()
    expect(off.mock.calls.map(([type]) => type)).toContain('keydown')
    expect(paceOf(stage)).toBeUndefined()
  })
})

describe('when a picture is made beside the page', () => {
  /** Each picture is ready so many milliseconds after it was asked for, and was as much work. */
  const makes = (milliseconds: number) => {
    more = () => {
      const pace = paceOf(stage)!
      pace.busy = true
      window.setTimeout(() => pace.done(milliseconds), milliseconds)
    }
  }

  it('waits for it, and goes on as soon as it is there', () => {
    makes(50)
    clock.pass(500)
    const many = count(1000)
    expect(many).toBeGreaterThanOrEqual(18)
    expect(many).toBeLessThanOrEqual(20)
    // Nothing that happens meanwhile asks for a second one.
    frames = []
    for (let i = 0; i < 100; i++) {
      loop.wake()
      clock.pass(10)
    }
    expect(frames.length).toBeLessThanOrEqual(20)
  })

  it('asks for no picture of the screen meanwhile: each of them costs, and there is nothing new to see', () => {
    makes(50)
    clock.pass(500)
    const real = window.requestAnimationFrame
    let asked = 0
    window.requestAnimationFrame = (does) => (asked++, real(does))
    expect(count(1000)).toBeGreaterThanOrEqual(18)
    expect(asked).toBeLessThan(3)
  })

  it('makes no more of them than a screen shows', () => {
    makes(2)
    clock.pass(500)
    const many = count(1000)
    expect(many).toBeGreaterThan(50)
    expect(many).toBeLessThan(70)
  })

  it('counts its work at rest', () => {
    makes(60)
    next = restsFor(5, false, true)
    clock.pass(2000)
    const many = count(1200)
    expect(many).toBeGreaterThanOrEqual(13)
    expect(many).toBeLessThanOrEqual(16)
  })

  it('does not wait for ever for one that never comes', () => {
    more = () => {
      paceOf(stage)!.busy = true
    }
    clock.pass(2000)
    const many = count(5000)
    expect(many).toBeGreaterThanOrEqual(4)
    expect(many).toBeLessThanOrEqual(6)
  })

  it('asks for less when they come too slowly', () => {
    makes(70)
    clock.pass(3000)
    expect(slow).toHaveBeenCalled()
    expect(slow.mock.calls[0]![0]).toBeGreaterThanOrEqual(70)
  })

  it('says whether something moves, so that whoever draws knows how good it has to be', () => {
    expect(paceOf(stage)!.wait).toBe(0)
    next = Infinity
    clock.pass(50)
    expect(paceOf(stage)!.wait).toBe(Infinity)
    loop.wake()
    expect(paceOf(stage)!.wait).toBe(0)
  })

  it('is not drawn for one that comes when nobody sees the brain any more', () => {
    makes(50)
    clock.pass(105)
    hide(true)
    expect(count(3000)).toBe(0)
    hide(false)
    expect(count(500)).toBeGreaterThan(5)
  })
})

it('leaves nothing behind', () => {
  clock.pass(100)
  loop.stop()
  expect(clock.waiting).toBe(0)
  expect(watching).toBe(0)
  loop.wake()
  hide(true)
  hide(false)
  expect(clock.waiting).toBe(0)
})
