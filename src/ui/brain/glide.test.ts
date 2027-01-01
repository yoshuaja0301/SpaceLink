/** Where every cell is while the network becomes another one. */
import { beforeEach, describe, expect, it } from 'vitest'

import { ARM_SAID, PIECE } from '../../core/brain/known'
import { shifted } from '../../core/brain/pull'
import type { Brain, Point } from '../../core/brain/places'
import { GLIDES, GROWS, Glide, WAKES } from './glide'
import { STATE } from './picture'
import { brainWith } from './testing'

const work = Array.from({ length: 12 }, (_, i) => `Work/Note ${i}.md`)
const home = Array.from({ length: 5 }, (_, i) => `Home/Note ${i}.md`)
const paths = [...work, ...home]

let glide: Glide
const none = new Map<string, string>()
const show = (brain: Brain, renamed: ReadonlyMap<string, string> = none) => {
  const came = glide.setBrain(brain, renamed)
  glide.update()
  return came
}
const step = (seconds: number) => {
  glide.advance(seconds)
  glide.update()
  glide.settle()
}
const pass = (seconds: number) => {
  for (let t = 0; t < seconds - 1e-9; t += 0.05) step(0.05)
}
const cellOf = (path: string): number => glide.cells!.brain.paths.indexOf(path)
const bodyOf = (name: string): number => glide.cells!.brain.paths.length + glide.cells!.brain.regions.findIndex((one) => one.name === name)
const now = (i: number): number[] => [...glide.cells!.now.subarray(i * 4, i * 4 + 4)]
const far = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
/** Every cell is just where the network has it. */
const isThere = (): boolean => {
  const { brain, now: is } = glide.cells!
  return brain.at.every((one, k) => Math.abs(one - is[k]!) < 1e-5)
}

beforeEach(() => {
  glide = new Glide()
})

describe('at the beginning', () => {
  it('the bodies grow first, then arms go out, and each note comes when one is there', () => {
    show(brainWith(paths))
    expect(glide.cells!.now.filter((_, k) => k % 4 === 3).every((size) => size === 0)).toBe(true)
    expect([glide.grown, glide.part, glide.goes]).toEqual([0, 1, true])
    pass(0.5)
    const [body, note] = [bodyOf('Work'), cellOf(work[0]!)].map((i) => now(i)[3]! / glide.cells!.brain.at[i * 4 + 3]!)
    expect(body).toBeGreaterThan(note!)
    pass(WAKES + GROWS)
    expect([glide.grown, glide.goes, isThere()]).toEqual([1, false, true])
    step(0.05)
    expect(glide.moves).toBe(false)
  })

  it('all of it is there at once where nothing is to move', () => {
    glide.setStill(true)
    show(brainWith(paths))
    expect([glide.grown, glide.part, glide.shown, isThere()]).toEqual([1, 1, [1, 0], true])
    step(0.05)
    step(0.05)
    expect([glide.goes, glide.moves]).toEqual([false, false])
  })
})

describe('another network', () => {
  it('what stays glides from where it was, what is new grows, and what is gone goes', () => {
    show(brainWith(paths))
    pass(5)
    const old = new Map(paths.map((path) => [path, now(cellOf(path))]))
    const more = [...work.slice(1), ...home, 'Home/New.md', 'Travel/First.md']
    const came = show(brainWith(more))
    const { cells } = glide
    expect(cells!.count).toBe(more.length + 3 + 1)
    expect(cells!.before!.paths).toEqual(paths)
    expect(came.size).toBe(paths.length - 1 + 2)
    for (const path of more) if (old.has(path)) expect(far(now(cellOf(path)), old.get(path)!)).toBeLessThan(1e-5)
    const size = (path: string) => now(cellOf(path))[3]!
    expect([size('Home/New.md'), size('Travel/First.md')]).toEqual([0, 0])
    // The one that is gone is the last one, in a row after those of now.
    const gone = cells!.count - 1
    expect(far(now(gone), old.get(work[0]!)!)).toBeLessThan(1e-5)
    expect(now(gone)[3]).toBeCloseTo(old.get(work[0]!)![3]!, 6)
    expect(cells!.own[gone * 4 + 1]).toBe(3 + cells!.before!.region[paths.indexOf(work[0]!)]!)
    // In no frame anything jumps.
    let last = cells!.now.slice()
    for (let t = 0; t < 4; t += 0.05) {
      step(0.05)
      for (let i = 0; i < cells!.count; i++) expect(far([...last.subarray(i * 4)], now(i))).toBeLessThan(0.06)
      last = cells!.now.slice()
    }
    expect([isThere(), now(gone)[3], cells!.before, glide.goes]).toEqual([true, 0, null, false])
  })

  it('that comes while the last one still glides goes on from where all is', () => {
    show(brainWith(paths))
    pass(5)
    show(brainWith([...paths, ...Array.from({ length: 30 }, (_, i) => `Travel/${i}.md`)]))
    pass(GLIDES / 2)
    const before = paths.map((path) => now(cellOf(path)))
    show(brainWith([...paths, 'Books/One.md']))
    paths.forEach((path, i) => expect(far(now(cellOf(path)), before[i]!)).toBeLessThan(1e-5))
    pass(5)
    expect(isThere()).toBe(true)
  })

  it('a note that was renamed comes from where it was under its old name', () => {
    show(brainWith(paths))
    pass(5)
    const before = now(cellOf(home[0]!))
    show(brainWith([...work, ...home.slice(1), 'Work/Other.md']), new Map([['Work/Other.md', home[0]!]]))
    expect(far(now(cellOf('Work/Other.md')), before)).toBeLessThan(1e-5)
    expect(glide.cells!.count).toBe(paths.length + 2)
  })

  it('at every moment the arms of one of the two are there in full, and in the end only those of now', () => {
    show(brainWith(paths))
    pass(5)
    expect(glide.shown).toEqual([1, 0])
    show(brainWith([...paths, 'Travel/First.md']))
    expect(glide.shown).toEqual([0, 1])
    for (let t = 0; t < GLIDES; t += 0.05) {
      expect(Math.max(...glide.shown)).toBe(1)
      step(0.05)
    }
    step(0.05)
    expect(glide.shown).toEqual([1, 0])
    // It says once that the network before can be forgotten.
    show(brainWith(paths))
    pass(GLIDES - 0.1)
    glide.advance(0.2)
    glide.update()
    expect([glide.settle(), glide.settle()]).toEqual([true, false])
  })

  it('the arms of both go with their body', () => {
    show(brainWith(paths))
    pass(5)
    show(brainWith([...paths, ...Array.from({ length: 25 }, (_, i) => `Travel/${i}.md`)]))
    pass(GLIDES * 0.4)
    const { brain, before } = glide.cells!
    const middle = now(bodyOf('Work'))
    brain.regions.forEach(({ name, at }, r) => {
      if (name !== 'Work') return
      const to = [...at]
      shifted(to, glide.shifts, r)
      expect(far(to, middle)).toBeLessThan(1e-5)
    })
    before!.regions.forEach(({ name, at }, r) => {
      if (name !== 'Work') return
      const to = [...at]
      shifted(to, glide.shifts, brain.regions.length + r)
      expect(far(to, middle)).toBeLessThan(1e-5)
    })
  })

  it('there is no way to it where nothing is to move', () => {
    glide.setStill(true)
    show(brainWith(paths))
    show(brainWith([...paths, 'Travel/First.md']))
    expect([glide.cells!.before, glide.part, isThere(), glide.cells!.count]).toEqual([null, 1, true, paths.length + 1 + 3])
  })

  it('a light that is on a cell goes with it', () => {
    show(brainWith(paths))
    pass(5)
    glide.cells!.state.fill(0.25, cellOf(home[2]!) * STATE, cellOf(home[2]!) * STATE + STATE)
    show(brainWith(['A/First.md', ...paths]))
    const i = cellOf(home[2]!)
    expect([...glide.cells!.state.subarray(i * STATE, (i + 1) * STATE)]).toEqual(Array<number>(STATE).fill(0.25))
  })
})

describe('what was moved by hand', () => {
  /** All that belongs to the folder: its body, its notes, and the ends of its arms. */
  const belongs = (name: string): number[][] => {
    const { brain } = glide.cells!
    const r = brain.regions.findIndex((one) => one.name === name)
    const all = [now(bodyOf(name)), ...brain.paths.flatMap((_, i) => (brain.region[i] === r ? [now(i)] : []))]
    for (let k = 0; k < brain.arms.count; k++) {
      if (brain.arms.said[k * ARM_SAID] !== r) continue
      const to = [...brain.arms.line.subarray((k + 1) * PIECE * 4 - 4, (k + 1) * PIECE * 4 - 1)]
      glide.still = true
      glide.place(to, r, r, 0)
      glide.still = false
      all.push(to)
    }
    return all
  }

  it('a folder goes with everything that belongs to it, and nothing else does', () => {
    show(brainWith(paths))
    pass(5)
    const [mine, others] = [belongs('Work'), belongs('Home')]
    glide.hand.takeFolder(glide.cells!.brain.regions.find(({ name }) => name === 'Work')!.key)
    glide.hand.pull([0.5, -0.2, 0], glide.time)
    glide.touch()
    step(0.02)
    expect(glide.moves).toBe(true)
    belongs('Work').forEach((one, k) => [0.5, -0.2, 0].forEach((by, j) => expect(one[j]! - mine[k]![j]!).toBeCloseTo(by, 5)))
    expect(belongs('Home').map((one) => one.slice(0, 3))).toEqual(others.map((one) => one.slice(0, 3)))
  })

  it('and glides from there when a network comes that has it there', () => {
    const first = brainWith(paths)
    show(first)
    pass(5)
    const { key, at } = first.regions.find(({ name }) => name === 'Work')!
    glide.hand.takeFolder(key)
    glide.hand.pull([1.2, 0.4, 0], glide.time)
    glide.hand.letGo(glide.time, false)
    glide.touch()
    step(0.02)
    const before = now(bodyOf('Work'))
    show(brainWith(paths, [], '', [{ key, at: [at[0] + 1.2, at[1] + 0.4, at[2]] as Point }]))
    expect(far(now(bodyOf('Work')), before)).toBeLessThan(1e-5)
    pass(3)
    expect(isThere()).toBe(true)
    expect(far(now(bodyOf('Work')), before)).toBeLessThan(0.02)
  })

  it('also when that comes before the next frame, and goes on from there with the next pull', () => {
    let brain = brainWith(paths)
    show(brain)
    pass(5)
    const { key, at } = brain.regions.find(({ name }) => name === 'Work')!
    const [mine, body] = [belongs('Work'), now(bodyOf('Work'))]
    for (let k = 1; k <= 3; k++) {
      glide.take(bodyOf('Work'))
      glide.hand.pull([0.3, 0, 0], glide.time)
      glide.hand.letGo(glide.time, false)
      const by = glide.hand.folders.get(key)!
      const stands = brain.regions.find((one) => one.key === key)!.at
      expect(stands[0] + by[0]).toBeCloseTo(at[0] + 0.3 * k, 4)
      brain = brainWith(paths, [], '', [{ key, at: [at[0] + 0.3 * k, at[1], at[2]] }])
      show(brain)
      expect(now(bodyOf('Work'))[0]).toBeCloseTo(body[0]! + 0.3 * k, 4)
      // Its arms are where it is, and not where it was.
      belongs('Work').forEach((one, i) => expect(one[0]).toBeCloseTo(mine[i]![0]! + 0.3 * k, 1))
      step(0.03)
    }
  })

  it('a neuron that is pulled takes the end of its arm along, and both come back to their places', () => {
    show(brainWith(paths))
    pass(5)
    const i = cellOf(work[3]!)
    const at: Point = [0, 0, 0]
    glide.unbent(i, at)
    glide.hand.takeNote(i, at, glide.sizeOf(i), glide.time)
    glide.hand.pull([0, 0.6, 0], glide.time)
    step(0.02)
    expect(now(i)[1]! - at[1]).toBeCloseTo(0.6, 5)
    // The arm, a light on it and the name are all bent by the same sum.
    const end = [...at]
    glide.place(end, glide.cells!.brain.region[i]!, 0, 0)
    const seen = [0, 0, 0]
    glide.where(i, seen)
    expect(far(end, seen)).toBeLessThan(1e-5)
    glide.hand.letGo(glide.time, false)
    pass(1.2)
    expect(isThere()).toBe(true)
    step(0.02)
    expect(glide.moves).toBe(false)
  })
})

it('a note that was just made grows once more, and one that is removed goes before the next network knows it', () => {
  show(brainWith(paths))
  pass(5)
  const [made, gone] = [cellOf(work[1]!), cellOf(work[2]!)]
  const [size, other] = [now(made)[3]!, now(gone)[3]!]
  glide.grow(made)
  glide.go(gone)
  step(0.1)
  expect(now(made)[3]).toBeLessThan(size * 0.1)
  expect(now(gone)[3]).toBeLessThan(other)
  pass(1.6)
  expect(now(made)[3]).toBeCloseTo(size, 6)
  expect(now(gone)[3]).toBe(0)
  expect(glide.goes).toBe(false)
})
