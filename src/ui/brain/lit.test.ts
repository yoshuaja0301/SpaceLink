/** What lights up, for how long, and what does not. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { YOU } from '../../core/brain/lights'
import type { Happening, Who, Word } from '../../core/brain/lights'
import { GLIDES, Lit } from './lit'
import { ARC, BAND_SIZE, RING, SPARK, SPARK_SIZE, Strokes } from './picture'
import type { Frame } from './picture'
import { TestPicture, brainWith } from './testing'
import { Camera } from './view'

const you: Who = { key: YOU, kind: 'person', name: 'You' }
const HUB = 'Work/Hub.md'
const ends = Array.from({ length: 20 }, (_, i) => `Work/End ${i}.md`)
const paths = [HUB, ...ends, 'Home/Alone.md']
const star = () => brainWith(paths, ends.map((end) => [HUB, end]))

let lit: Lit
const say = (word: Word, note: string, more: Partial<Happening> = {}): boolean => lit.happen({ word, note, at: 0, who: you, ...more })
/** How strongly a note is lit now. */
const glow = (path: string): number => {
  const i = lit.placeOf(path)
  const { state, lit: colour } = lit.neurons!
  return (colour[i * 4 + 3]! / 255) * Lit.strength(lit.time - state[i * 4]!, state[i * 4 + 1]!, lit.still)
}
const pass = (seconds: number) => {
  for (let t = 0; t < seconds; t += 0.05) lit.advance(0.05)
}
/** What is drawn anew in this moment. */
const drawn = () => {
  const strokes = new Strokes()
  const eye = new Camera().look(900)
  lit.fill({ strokes, eye, grow: 1, dense: 1, breath: 0 } as unknown as Frame, [0, 0, 1], [])
  const kinds = Array.from({ length: strokes.sparks }, (_, i) => Math.floor(strokes.spark[i * SPARK_SIZE + 5]!))
  return {
    sparks: kinds.filter((kind) => kind === SPARK).length,
    rings: kinds.filter((kind) => kind === RING).length,
    arcs: kinds.filter((kind) => kind === ARC).length,
    bands: strokes.bands,
  }
}

beforeEach(() => {
  lit = new Lit()
  lit.setBrain(star())
  pass(5)
})

describe('something that happened', () => {
  it('lights nothing before it happened', () => {
    expect(paths.map(glow).every((one) => one === 0)).toBe(true)
    expect(drawn()).toEqual({ sparks: 0, rings: 0, arcs: 0, bands: 0 })
  })

  it('changed: a strong glow, one ring, and a spark along at most 14 fibres', () => {
    say('changed', HUB)
    pass(0.2)
    expect(glow(HUB)).toBeGreaterThan(0.85)
    pass(0.7)
    expect(drawn()).toMatchObject({ sparks: 14, rings: 1 })
    pass(10)
    expect(glow(HUB)).toBe(0)
    expect(drawn()).toEqual({ sparks: 0, rings: 0, arcs: 0, bands: 0 })
  })

  it('read: weaker than a change, without a ring, and found is weaker still', () => {
    say('read', HUB)
    pass(0.2)
    const read = glow(HUB)
    expect(drawn().rings).toBe(0)
    expect(drawn().sparks).toBeGreaterThan(0)
    say('found', HUB)
    pass(0.2)
    expect(glow(HUB)).toBeLessThan(read)
    expect(read).toBeLessThan(0.8)
  })

  it('a light comes in softly and not at once', () => {
    say('changed', HUB)
    expect(glow(HUB)).toBe(0)
    lit.advance(0.06)
    expect(glow(HUB)).toBeGreaterThan(0.2)
    expect(glow(HUB)).toBeLessThan(0.8)
  })

  it('one of very many only glows', () => {
    say('changed', HUB, { many: true })
    pass(0.3)
    expect(glow(HUB)).toBeGreaterThan(0.8)
    expect(drawn()).toEqual({ sparks: 0, rings: 0, arcs: 0, bands: 0 })
    expect([...lit.lately()]).toEqual([])
  })

  it('link: a fibre is drawn from the one to the other and stays lit for four seconds', () => {
    say('link', HUB, { to: ends[3]! })
    pass(0.5)
    expect(drawn().bands).toBeGreaterThan(50)
    pass(2)
    expect(drawn()).toMatchObject({ sparks: 0 })
    expect(drawn().bands).toBeGreaterThan(50)
    pass(2)
    expect(drawn().bands).toBe(0)
  })

  it('made: the neuron grows to its size', () => {
    say('made', 'Home/Alone.md')
    const i = lit.placeOf('Home/Alone.md')
    expect(lit.neurons!.life[i * 2]).toBe(Math.fround(lit.time))
  })

  it('removed: it goes slowly, and is gone from the next brain', () => {
    say('removed', ends[0]!)
    const i = lit.placeOf(ends[0]!)
    expect(lit.neurons!.life[i * 2 + 1]).toBe(Math.fround(lit.time))
    pass(0.5)
    const left = paths.filter((path) => path !== ends[0])
    const after = lit.setBrain(brainWith(left))
    // It is drawn until it is gone, but it is not one of the notes any more.
    expect(after.count).toBe(left.length + 1)
    expect(lit.placeOf(ends[0]!)).toBe(-1)
    expect(after.life[left.length * 2 + 1]).toBeLessThan(lit.time)
  })

  it('finished: the ring closes', () => {
    say('finished', HUB)
    pass(0.3)
    expect(drawn()).toMatchObject({ rings: 1, sparks: 0 })
  })

  it('never has more under way than one can follow', () => {
    for (let i = 0; i < 100; i++) say('changed', HUB)
    pass(0.8)
    expect(drawn().sparks).toBeLessThanOrEqual(260)
  })

  it('says for a moment the names of the notes it happened to, the newest first', () => {
    say('read', ends[1]!)
    pass(0.2)
    say('changed', HUB)
    pass(0.2)
    expect([...lit.lately()].map(({ i, who }) => [lit.brain!.paths[i], who?.name])).toEqual([[HUB, 'You'], [ends[1], 'You']])
  })
})

describe('a suggestion that nobody said who made', () => {
  const anna: Who = { key: 'person:anna', kind: 'person', name: 'Anna' }
  const colour = (path: string): number[] => Array.from(lit.neurons!.lit.slice(lit.placeOf(path) * 4, lit.placeOf(path) * 4 + 3))
  const names = () => [...lit.lately()].map(({ i, who }) => [lit.brain!.paths[i], who?.name ?? null])

  it('gets its name and its colour while its light burns, and is not lit again for it', () => {
    say('suggested', HUB, { who: null })
    say('suggested', ends[1]!, { who: anna })
    pass(1)
    const before = glow(HUB)
    expect(colour(HUB)).not.toEqual(colour(ends[1]!))
    expect(lit.named(HUB, anna)).toBe(true)
    expect(colour(HUB)).toEqual(colour(ends[1]!))
    expect(glow(HUB)).toBe(before)
    expect(names()).toContainEqual([HUB, 'Anna'])
    // Of another look it keeps it.
    lit.setLook('light')
    expect(colour(HUB)).toEqual(colour(ends[1]!))
  })

  it('has it too when its note comes later, and says so when its light is over', () => {
    say('suggested', 'Work/New.md', { who: null })
    expect(lit.named('Work/New.md', anna)).toBe(false)
    lit.setBrain(brainWith([...paths, 'Work/New.md']))
    pass(0.2)
    expect(names()).toEqual([['Work/New.md', 'Anna']])
    pass(20)
    expect(lit.named('Work/New.md', anna)).toBe(false)
    expect(names()).toEqual([])
  })

  it('and nothing else on that note is said to be theirs', () => {
    say('changed', HUB, { who: null })
    say('changed', ends[1]!)
    pass(0.2)
    expect(lit.named(HUB, anna)).toBe(false)
    expect(lit.named(ends[1]!, anna)).toBe(false)
    expect(names()).toEqual([[ends[1], 'You'], [HUB, null]])
  })
})

describe('a note that is not here yet', () => {
  it('who it was can be read for four seconds, however short the light was', () => {
    for (const still of [false, true]) {
      lit.still = still
      say('found', ends[5]!)
      pass(4)
      expect([...lit.lately()].find(({ i }) => i === lit.placeOf(ends[5]!))!.seen).toBeGreaterThan(0.3)
      pass(12)
      expect([...lit.lately()]).toEqual([])
    }
  })

  it('is lit once it came with the next brain', () => {
    expect(say('made', 'Work/New.md')).toBe(false)
    pass(1)
    lit.setBrain(brainWith([...paths, 'Work/New.md']))
    pass(0.2)
    expect(glow('Work/New.md')).toBeGreaterThan(0.8)
  })

  it('is not waited for without end', () => {
    say('made', 'Work/New.md')
    pass(20)
    lit.setBrain(brainWith([...paths, 'Work/New.md']))
    pass(0.2)
    expect(glow('Work/New.md')).toBe(0)
  })

  it('renamed: it glides from its old place to the new one, without a spark', () => {
    const old = [0, 0, 0]
    lit.where(lit.placeOf('Home/Alone.md'), old)
    say('renamed', 'Home/Alone.md', { to: 'Work/Together.md' })
    const next = brainWith([HUB, ...ends, 'Work/Together.md'])
    lit.setBrain(next)
    const i = lit.placeOf('Work/Together.md')
    const now = [0, 0, 0]
    lit.where(i, now)
    now.forEach((one, j) => expect(one).toBeCloseTo(old[j]!, 5))
    // Halfway it is not inside the brain.
    pass(GLIDES / 2)
    lit.where(i, now)
    expect(Math.hypot(...now)).toBeGreaterThan(0.4)
    expect(drawn().sparks).toBe(0)
    pass(GLIDES)
    lit.where(i, now)
    now.forEach((one, j) => expect(one).toBeCloseTo(next.at[i * 4 + j]!, 5))
    expect(lit.neurons!.count).toBe(next.paths.length)
  })
})

describe('what stays', () => {
  it('has a ring for as long as it waits', () => {
    lit.hold([{ note: HUB, why: 'suggested', who: null }, { note: ends[2]!, why: 'took', who: you }, { note: 'Not/Here.md', why: 'took', who: you }])
    pass(30)
    expect(drawn()).toMatchObject({ rings: 1, arcs: 1 })
    lit.hold([{ note: ends[2]!, why: 'took', who: you }])
    pass(0.1)
    // It does not vanish from one moment to the next.
    expect(drawn().rings).toBe(1)
    pass(3)
    expect(drawn()).toMatchObject({ rings: 0, arcs: 1 })
  })

  it('has it in the next brain too, and gets it when the note comes later', () => {
    lit.hold([{ note: 'Work/New.md', why: 'suggested', who: null }])
    lit.setBrain(brainWith([...paths, 'Work/New.md']))
    pass(1)
    expect(drawn().rings).toBe(1)
  })

  it('two of the same kind on one note are one ring, or it would shine twice as strong', () => {
    const one = { note: HUB, why: 'suggested', who: null } as const
    lit.hold([one, { ...one }, { note: HUB, why: 'took', who: you }])
    pass(2)
    expect(drawn()).toMatchObject({ rings: 1, arcs: 1 })
  })

  it('says whether there is anything new to see, when it is told again', () => {
    const wait = { note: HUB, why: 'suggested', who: null } as const
    const took = { note: ends[2]!, why: 'took', who: you } as const
    expect(lit.hold([wait])).toBe(true)
    pass(2)
    expect(lit.hold([{ ...wait }])).toBe(false)
    expect(lit.hold([took, { ...wait }])).toBe(true)
    expect(lit.hold([wait, took])).toBe(false)
    expect(lit.hold([wait, { ...took, who: { key: 'x', kind: 'person', name: 'Dewi' } }])).toBe(true)
    expect(lit.hold([wait])).toBe(true)
    // It is on its way out, and that was said already.
    expect(lit.hold([wait])).toBe(false)
    expect(lit.hold([])).toBe(true)
    pass(3)
    expect(lit.hold([])).toBe(false)
    expect(lit.hold([{ ...wait, note: 'Not/Here.md' }])).toBe(false)
  })
})

describe('what is asked for', () => {
  it('chosen: its fibres are lit to their other ends, these too, and all else steps back', () => {
    lit.choose(lit.placeOf(HUB))
    pass(1)
    expect(drawn().bands).toBeGreaterThan(20 * 50)
    const { state } = lit.neurons!
    expect(state[lit.placeOf(HUB) * 4 + 2]).toBe(1)
    expect(state[lit.placeOf(ends[7]!) * 4 + 2]).toBeCloseTo(0.7)
    expect(state[lit.placeOf('Home/Alone.md') * 4 + 2]).toBe(0)
    expect(lit.dim).toBeCloseTo(0.5)
    lit.choose(-1)
    pass(2)
    expect(lit.dim).toBe(1)
    expect(drawn().bands).toBe(0)
    expect([...state].filter((_, k) => k % 4 === 2).every((one) => one === 0)).toBe(true)
  })

  it('chosen: those of its links that are not drawn are seen too, as soon as their ways can be found', async () => {
    const whole = star()
    const { ends: joined, ways } = whole.fibres
    lit.setBrain({ ...whole, fibres: { ...whole.fibres, ends: joined.subarray(0, 4), ways: ways.subarray(0, (ways.length / joined.length) * 4) } })
    pass(5)
    // Nothing breaks while they are not known yet.
    say('changed', HUB)
    lit.choose(lit.placeOf(HUB))
    pass(1)
    await vi.waitFor(() => expect(drawn().bands).toBeGreaterThan(20 * 50))
  })

  it('passing over a neuron asks nothing', () => {
    lit.point(lit.placeOf(HUB))
    lit.advance(0.05)
    lit.point(-1)
    lit.advance(0.05)
    expect(lit.dim).toBe(1)
  })

  it('found: they stand out in the accent until the search is over', () => {
    lit.find([ends[4]!, 'Not/Here.md'])
    pass(1)
    const at = lit.placeOf(ends[4]!) * 4
    expect([lit.neurons!.state[at + 2], lit.neurons!.state[at + 3]]).toEqual([1, 1])
    expect(lit.dim).toBeLessThan(0.3)
    lit.find([])
    pass(2)
    expect([lit.neurons!.state[at + 2], lit.neurons!.state[at + 3]]).toEqual([0, 0])
    expect(lit.dim).toBe(1)
  })
})

describe('what an answer rests on', () => {
  const [one, other, third] = [ends[4]!, ends[5]!, ends[6]!]
  /** How far a note stands out, and whether it does so in the accent. */
  const out = (path: string) => [...lit.neurons!.state.subarray(lit.placeOf(path) * 4 + 2, lit.placeOf(path) * 4 + 4)]
  const numbers = () => Object.fromEntries([...lit.sourced()].map((i) => [paths[i], lit.numberOf(paths[i]!)]))

  /** Of a band every point is there twice, and its two ends once more. */
  const lines = () => drawn().bands / 32

  it('stands out in the accent with a ring and a line to the middle, one note after the other, and all else is dim', () => {
    expect(lit.sources([{ path: one, number: 1 }])).toBe(true)
    pass(2)
    expect([out(one), out(other)]).toEqual([[1, 1], [0, 0]])
    expect(lit.dim).toBeCloseTo(0.2)
    expect(drawn()).toMatchObject({ sparks: 0, rings: 1, arcs: 0 })
    expect(lines()).toBe(1)
    lit.sources([{ path: one, number: 1 }, { path: other, number: 2 }])
    pass(2)
    expect([out(one), out(other)]).toEqual([[1, 1], [1, 1]])
    expect([drawn().rings, lines()]).toEqual([2, 2])
    lit.sources([])
    pass(2)
    expect(drawn().bands).toBe(0)
    expect([out(one), out(other)]).toEqual([[0, 0], [0, 0]])
    expect(lit.dim).toBe(1)
    expect(drawn().rings).toBe(0)
  })

  it('has every number of a note that is there twice, and nothing for one that is not in the brain', () => {
    lit.sources([{ path: one, number: 1 }, { path: 'Gone.md', number: 2 }, { path: one, number: 3 }, { path: other, number: 4 }])
    expect(numbers()).toEqual({ [one]: '1, 3', [other]: '4' })
    expect(lit.numberOf(third)).toBe('')
  })

  it('is nothing new when it is told again, and then there is nothing to draw', () => {
    lit.sources([{ path: one, number: 1 }])
    pass(3)
    lit.hand({ touch: () => {} } as never)
    expect(lit.sources([{ path: one, number: 1 }])).toBe(false)
    expect(lit.next()).toBe(Infinity)
  })

  it('makes way for what is searched for, and comes back after it', () => {
    lit.sources([{ path: one, number: 1 }])
    lit.find([other])
    pass(2)
    expect([out(one), out(other), numbers()]).toEqual([[0, 0], [1, 1], {}])
    lit.find([])
    pass(2)
    expect([out(one), out(other), numbers()]).toEqual([[1, 1], [0, 0], { [one]: '1' }])
  })

  it('goes with its note into the next brain, and a note that comes only then is lit there', () => {
    lit.sources([{ path: one, number: 1 }, { path: 'Home/New.md', number: 2 }])
    pass(2)
    lit.setBrain(brainWith(['Home/New.md', ...paths]))
    pass(2)
    expect([out(one), out('Home/New.md')]).toEqual([[1, 1], [1, 1]])
    expect(lit.numberOf('Home/New.md')).toBe('2')
  })

  it('stands there at once where nothing is to move', () => {
    lit.setStill(true)
    lit.sources([{ path: one, number: 1 }])
    lit.advance(0.016)
    expect(out(one)).toEqual([1, 1])
    expect(lit.dim).toBeCloseTo(0.2)
    lit.hand({ touch: () => {} } as never)
    expect(lit.next()).toBe(Infinity)
  })

  it('has lines that begin at the notes and meet in the middle of the brain', () => {
    lit.sources([{ path: one, number: 1 }, { path: other, number: 2 }])
    pass(2)
    const strokes = new Strokes()
    lit.fill({ strokes, eye: new Camera().look(900), grow: 1, dense: 1, breath: 0 } as unknown as Frame, [0, 0, 1], [])
    const point = (nth: number) => [...strokes.band.subarray(nth * BAND_SIZE, nth * BAND_SIZE + 3)]
    for (const [k, path] of [one, other].entries()) {
      const at = [0, 0, 0]
      lit.where(lit.placeOf(path), at)
      point(k * 32).forEach((part, j) => expect(part).toBeCloseTo(at[j]!, 4))
    }
    expect(point(31)).toEqual(point(63))
    expect(Math.hypot(...point(31))).toBeLessThan(0.3)
  })

  it('has one ring where a note of it is chosen, and no line goes through any', () => {
    lit.sources([{ path: one, number: 1 }, { path: other, number: 2 }])
    lit.choose(lit.placeOf(one))
    pass(2)
    expect(drawn().rings).toBe(2)
    expect([...lit.busy()].sort()).toEqual([lit.placeOf(one), lit.placeOf(other)].sort())
  })
})

describe('without movement', () => {
  it('a light stands and goes after twice the time, and nothing travels or widens', () => {
    lit.setStill(true)
    say('changed', HUB)
    pass(0.2)
    expect(glow(HUB)).toBeCloseTo(1)
    expect(drawn()).toEqual({ sparks: 0, rings: 0, arcs: 0, bands: 0 })
    pass(4.8)
    expect(glow(HUB)).toBeCloseTo(1)
    pass(1)
    expect(glow(HUB)).toBe(0)
  })

  it('there is nothing to draw while it stands, and nothing afterwards', () => {
    lit.setStill(true)
    lit.advance(0.01)
    lit.hand(new TestPicture())
    expect(lit.next()).toBe(Infinity)
    say('changed', HUB)
    lit.advance(0.2)
    lit.hand(new TestPicture())
    expect(lit.next()).toBeGreaterThan(4)
    lit.advance(6)
    lit.hand(new TestPicture())
    expect(lit.next()).toBe(Infinity)
  })

  it('nor between the end of a short light and that of the name beside it', () => {
    lit.setStill(true)
    say('found', HUB)
    let drawn = 0
    for (let t = 0; t < 8; t += 0.02) {
      if (lit.next() === 0) drawn++
      lit.advance(0.02)
      lit.hand(new TestPicture())
    }
    // It comes and it goes, and once more the name goes.
    expect(drawn).toBeGreaterThan(20)
    expect(drawn).toBeLessThan(60)
    expect(lit.next()).toBe(Infinity)
  })

  it('another brain is there at once', () => {
    lit.setStill(true)
    lit.setBrain(brainWith([...paths, 'Home/New.md']))
    expect(lit.glide).toBe(1)
    expect(lit.neurons!.life[lit.placeOf('Home/New.md') * 2]).toBeLessThan(0)
  })
})

it('gives the picture only the neurons that changed', () => {
  const picture = new TestPicture()
  lit.hand(picture)
  picture.touched = []
  say('changed', HUB, { many: true })
  lit.hand(picture)
  expect(picture.touched).toEqual([[0, 1]])
  lit.hand(picture)
  expect(picture.touched).toHaveLength(1)
})

it('a full list of bands takes no more, and none of them is cut', () => {
  const strokes = new Strokes()
  const line = new Float32Array(97 * 3)
  for (let i = 0; i < 500; i++) strokes.addBand(line, 97, [1, 1, 1], 2, () => 1)
  expect(strokes.bands % 196).toBe(0)
  expect(strokes.bands * BAND_SIZE).toBeLessThanOrEqual(strokes.band.length)
})
