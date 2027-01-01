/** What lights up, for how long, and what does not. */
import { beforeEach, describe, expect, it } from 'vitest'

import { WAITS, colourOf } from '../../core/brain/colours'
import { YOU } from '../../core/brain/lights'
import type { Happening, Who, Word } from '../../core/brain/lights'
import { GLIDES } from './glide'
import { Lit } from './lit'
import { CORNERS, HALO, LINK, LIT, PULSE, SQUARE, STATE, frontOf, lightOn, rgb } from './picture'
import type { Colour, Spark } from './picture'
import { Sight } from './sight'
import { TestPicture, brainWith, manyNotes } from './testing'
import { Camera } from './view'

const you: Who = { key: YOU, kind: 'person', name: 'You' }
const anna: Who = { key: 'person:anna', kind: 'person', name: 'Anna' }
const HUB = 'Work/Hub.md'
const ends = Array.from({ length: 20 }, (_, i) => `Work/End ${i}.md`)
const paths = [HUB, ...ends, 'Home/Alone.md', 'Home/Other.md']
const star = () => brainWith(paths, ends.map((end) => [HUB, end]))
const ACCENT: Colour = [0, 0, 1]

let lit: Lit
let camera: Camera
const sight = new Sight()
const say = (word: Word, note: string, more: Partial<Happening> = {}): boolean => lit.happen({ word, note, at: 0, who: you, ...more })
/** How strongly a note is lit now. */
const glow = (path: string): number => lightOn(lit.cells!, lit.placeOf(path), lit.time, lit.still)
const step = (seconds: number) => {
  lit.advance(seconds)
  lit.glide.update()
  lit.glide.settle()
}
const pass = (seconds: number) => {
  for (let t = 0; t < seconds; t += 0.05) step(0.05)
}
const all = () => {
  camera.show(lit.brain!.box, true)
  const eye = camera.look(900)
  sight.look(lit.cells!, { width: 1440, height: 900, dense: 1, eye, time: lit.time, sway: lit.glide.sway })
  return lit.fill({ width: 1440, height: 900, zoom: camera.zoom, eye, light: false, accent: ACCENT, tones: new Float32Array(60).fill(0.5), sight })
}
const same = (a: Colour, b: Colour) => a.every((one, j) => Math.abs(one - b[j]!) < 1e-6)
/** What is drawn anew in this moment. */
const drawn = () => {
  const { runs, sparks } = all()
  const kinds = (kind: Spark['kind']) => sparks.filter((one) => one.kind === kind)
  return {
    /** What travels, and what shines from one end to the other. */
    pulses: runs.filter(({ kind }) => kind === PULSE).length,
    lines: runs.filter(({ kind }) => kind === LIT).length,
    halos: kinds(HALO).length,
    waits: kinds(SQUARE).filter(({ colour }) => same(colour, rgb(WAITS.dark))).length,
    squares: kinds(SQUARE).filter(({ colour }) => !same(colour, rgb(WAITS.dark))).length,
    corners: kinds(CORNERS).length,
  }
}
const NOTHING = { pulses: 0, lines: 0, halos: 0, waits: 0, squares: 0, corners: 0 }

beforeEach(() => {
  camera = new Camera()
  camera.fit(1440, 900)
  lit = new Lit()
  lit.setBrain(star())
  pass(5)
})

describe('something that happened', () => {
  it('lights nothing before it happened', () => {
    expect(paths.map(glow).every((one) => one === 0)).toBe(true)
    expect(drawn()).toEqual(NOTHING)
  })

  it('changed: a strong light, a square that opens once, and a light along at most 12 links, one after the other', () => {
    say('changed', HUB)
    pass(0.2)
    expect(glow(HUB)).toBeGreaterThan(0.8)
    expect(drawn()).toMatchObject({ squares: 1, corners: 1 })
    expect(drawn().pulses).toBeLessThan(4)
    pass(0.9)
    expect(drawn().pulses).toBeGreaterThan(2)
    let most = 0
    const came = new Set<number>()
    for (let t = 0; t < 8; t += 0.05) {
      step(0.05)
      most = Math.max(most, drawn().pulses)
      ends.forEach((path, i) => glow(path) > 0.3 && came.add(i))
    }
    expect(most).toBeLessThanOrEqual(12)
    expect(came.size).toBe(12)
    expect(glow(HUB)).toBe(0)
    pass(40)
    expect(drawn()).toEqual(NOTHING)
  })

  it('the neurons at the other ends answer when the light has come to them, and not before', () => {
    say('link', HUB, { to: ends[3]! })
    pass(0.4)
    expect(drawn().pulses).toBe(1)
    expect(glow(ends[3]!)).toBe(0)
    pass(2.2)
    expect(glow(ends[3]!)).toBeGreaterThan(0.1)
    expect(glow(ends[4]!)).toBe(0)
  })

  it('and the bodies it goes through shine when it is there', () => {
    // From one folder to another one there are two of them.
    lit.setBrain(brainWith(paths, [[HUB, 'Home/Alone.md']]))
    pass(3)
    const body = (key: string) => lightOn(lit.cells!, lit.bodyOf(lit.brain!.regions.findIndex((one) => one.name === key)), lit.time, false)
    say('link', HUB, { to: 'Home/Alone.md' })
    const first: Record<string, number> = {}
    for (let t = 0; t < 4; t += 0.02) {
      step(0.02)
      const seen = { Work: body('Work'), Home: body('Home'), end: glow('Home/Alone.md') }
      for (const [key, one] of Object.entries(seen)) if (one > 0.1) first[key] ??= t
    }
    expect(first.Work).toBeLessThan(first.Home!)
    expect(first.Home).toBeLessThan(first.end!)
  })

  it('a body through which one light runs after the other does not flicker, and turns from one colour into the next', () => {
    const body = lit.bodyOf(lit.brain!.region[lit.placeOf('Home/Alone.md')]!)
    const inside = brainWith([...paths, ...ends.map((end) => end.replace('Work', 'Home'))], ends.map((end) => [HUB, end.replace('Work', 'Home')]))
    expect(body).toBeGreaterThan(0)
    lit.setBrain(inside)
    pass(3)
    const home = lit.bodyOf(lit.brain!.region[lit.placeOf('Home/Alone.md')]!)
    const at = home * STATE + 4
    const seen: { much: number; colour: number[] }[] = []
    const look = (seconds: number) => {
      for (let t = 0; t < seconds; t += 1 / 60) {
        step(1 / 60)
        seen.push({ much: lightOn(lit.cells!, home, lit.time, false), colour: [...lit.cells!.state.slice(at, at + 3)] })
      }
    }
    say('changed', HUB)
    look(1.5)
    say('changed', HUB, { who: anna })
    look(4)
    expect(Math.max(...seen.map(({ much }) => much))).toBeGreaterThan(0.5)
    // It comes within a tenth of a second and goes more slowly: from one picture to the next never more than a part of it is gone.
    seen.slice(1).forEach(({ much, colour }, k) => {
      const before = seen[k]!
      expect(before.much - much).toBeLessThan(0.1)
      if (before.much > 0.1) expect(Math.max(...colour.map((one, j) => Math.abs(one - before.colour[j]!)))).toBeLessThan(0.3)
    })
  })

  it('one that is lit again while it still shines keeps the light that is out in its arms', () => {
    const hub = lit.placeOf(HUB)
    const front = () => frontOf(lit.cells!.state, hub, lit.time)
    say('changed', HUB)
    pass(0.1)
    expect(front()).toBeLessThan(0.3)
    pass(1.2)
    const before = glow(HUB)
    expect(front()).toBeGreaterThan(1)
    say('changed', HUB, { who: anna })
    expect(front()).toBeGreaterThan(1)
    expect(glow(HUB)).toBeCloseTo(before, 1)
    // And burns as long as any other.
    pass(1)
    expect(glow(HUB)).toBeGreaterThan(0.2)
    pass(10)
    expect(glow(HUB)).toBe(0)
    // After that it goes out from the body once more.
    say('changed', HUB)
    pass(0.1)
    expect(front()).toBeLessThan(0.3)
  })

  it('read: weaker than a change, along fewer links and only a part of the way, and found is weaker still', () => {
    say('read', HUB)
    pass(0.2)
    const read = glow(HUB)
    expect(read).toBeLessThan(0.8)
    expect(drawn()).toMatchObject({ squares: 0 })
    pass(0.4)
    expect(drawn().pulses).toBeGreaterThan(1)
    expect(drawn().pulses).toBeLessThanOrEqual(5)
    pass(3)
    expect(ends.map(glow).every((one) => one === 0)).toBe(true)
    say('found', HUB)
    pass(0.2)
    expect(glow(HUB)).toBeLessThan(read)
    expect(drawn().pulses).toBe(0)
  })

  it('a light comes in softly and not at once', () => {
    say('changed', HUB)
    expect(glow(HUB)).toBe(0)
    step(0.06)
    expect(glow(HUB)).toBeGreaterThan(0.2)
    expect(glow(HUB)).toBeLessThan(0.8)
  })

  it('one of very many only shines', () => {
    say('changed', HUB, { many: true })
    pass(0.3)
    expect(glow(HUB)).toBeGreaterThan(0.7)
    expect(drawn()).toEqual({ ...NOTHING, halos: 1 })
    expect([...lit.lately()]).toEqual([])
    expect([...lit.here()]).toEqual([])
  })

  it('link: it is drawn from the one to the other and stays lit for four seconds', () => {
    say('link', HUB, { to: ends[3]! })
    pass(0.5)
    expect(drawn().lines).toBe(1)
    pass(3)
    expect(drawn()).toMatchObject({ pulses: 0, lines: 1 })
    pass(1)
    expect(drawn().lines).toBe(0)
  })

  it('a link that is not in the network yet waits for the one that has it', () => {
    expect(say('link', 'Home/Alone.md', { to: 'Home/Other.md' })).toBe(false)
    pass(1)
    expect(drawn()).toEqual(NOTHING)
    lit.setBrain(brainWith(paths, [['Home/Alone.md', 'Home/Other.md']]))
    pass(0.3)
    expect(drawn()).toMatchObject({ pulses: 1, lines: 1 })
  })

  it('made: the neuron grows to its size', () => {
    const size = () => lit.cells!.now[lit.placeOf('Home/Alone.md') * 4 + 3]!
    const whole = size()
    say('made', 'Home/Alone.md')
    step(0.05)
    expect(size()).toBeLessThan(whole * 0.1)
    pass(1.5)
    expect(size()).toBeCloseTo(whole, 6)
  })

  it('removed: it goes slowly, and is gone from the next network', () => {
    const size = (i: number) => lit.cells!.now[i * 4 + 3]!
    const i = lit.placeOf(ends[0]!)
    const whole = size(i)
    say('removed', ends[0]!)
    pass(0.5)
    expect(size(i)).toBeLessThan(whole)
    expect(size(i)).toBeGreaterThan(0)
    const left = paths.filter((path) => path !== ends[0])
    const after = lit.setBrain(brainWith(left))
    // It is drawn until it is gone, but it is not one of the notes any more.
    expect(after.count).toBe(left.length + after.brain.regions.length + 1)
    expect(lit.placeOf(ends[0]!)).toBe(-1)
    pass(1.5)
    expect(size(after.count - 1)).toBe(0)
  })

  it('finished: the square closes', () => {
    say('finished', HUB)
    const sizes: number[] = []
    for (let t = 0; t < 0.9; t += 0.1) {
      step(0.1)
      const [square] = all().sparks.filter(({ kind }) => kind === SQUARE)
      sizes.push(square!.size)
    }
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a))
    expect(drawn().pulses).toBe(0)
  })

  it('never has more under way than one can follow', () => {
    for (let i = 0; i < 100; i++) say('changed', HUB)
    let most = 0
    for (let t = 0; t < 4; t += 0.1) {
      step(0.1)
      most = Math.max(most, drawn().pulses)
    }
    expect(most).toBeGreaterThan(12)
    expect(most).toBeLessThanOrEqual(120)
  })

  it('says for a moment the names of the notes it happened to, the newest first', () => {
    say('read', ends[1]!)
    pass(0.2)
    say('changed', HUB)
    pass(0.2)
    expect([...lit.lately()].map(({ i, who }) => [lit.brain!.paths[i], who?.name])).toEqual([[HUB, 'You'], [ends[1], 'You']])
  })
})

describe('who is where', () => {
  const here = () => [...lit.here()].map(({ i, who, word }) => [lit.brain!.paths[i], who.name, word])

  it('one sees it for forty seconds after the last thing somebody did, and only where that was', () => {
    say('read', ends[1]!)
    pass(1)
    say('changed', HUB)
    expect(here()).toEqual([[HUB, 'You', 'changed']])
    expect(drawn().corners).toBe(1)
    pass(30)
    expect(here()).toHaveLength(1)
    pass(11)
    expect(here()).toEqual([])
    expect(drawn().corners).toBe(0)
  })

  it('somebody who goes on along a link comes along it', () => {
    say('found', ends[1]!)
    pass(5)
    expect(drawn().pulses).toBe(0)
    say('found', HUB)
    pass(0.3)
    expect(drawn().pulses).toBe(1)
    pass(5)
    // Between these two there is none.
    say('found', 'Home/Alone.md')
    pass(0.3)
    expect(drawn().pulses).toBe(0)
  })

  it('at most twelve of them, the last ones', () => {
    for (let k = 0; k < 15; k++) say('found', ends[k]!, { who: { key: `person:${k}`, kind: 'person', name: `P${k}` } })
    expect(here().map(([, name]) => name)).toEqual(Array.from({ length: 12 }, (_, k) => `P${14 - k}`))
  })

  it('nobody is at a note that was removed, or where nobody said who it was', () => {
    say('removed', ends[1]!)
    say('changed', ends[2]!, { who: null })
    expect(here()).toEqual([])
  })
})

describe('a suggestion that nobody said who made', () => {
  const colour = (path: string): number[] => Array.from(lit.cells!.state.slice(lit.placeOf(path) * STATE + 4, lit.placeOf(path) * STATE + 7))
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
    expect(colour(HUB)).toEqual(Array.from(Float32Array.from(rgb(colourOf(anna, 'light')))))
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
      lit.setStill(still)
      say('found', ends[5]!)
      pass(4)
      expect([...lit.lately()].find(({ i }) => i === lit.placeOf(ends[5]!))!.seen).toBeGreaterThan(0.2)
      pass(12)
      expect([...lit.lately()]).toEqual([])
    }
  })

  it('is lit once it came with the next network', () => {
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

  it('renamed: it glides from its old place to the new one, without a light that runs', () => {
    const place = (path: string) => [...lit.cells!.now.subarray(lit.placeOf(path) * 4, lit.placeOf(path) * 4 + 3)]
    const old = place('Home/Alone.md')
    say('renamed', 'Home/Alone.md', { to: 'Work/Together.md' })
    const next = brainWith([HUB, ...ends, 'Work/Together.md', 'Home/Other.md'])
    lit.setBrain(next)
    const i = lit.placeOf('Work/Together.md')
    place('Work/Together.md').forEach((one, j) => expect(one).toBeCloseTo(old[j]!, 5))
    pass(GLIDES / 2)
    expect(drawn().pulses).toBe(0)
    expect(glow('Work/Together.md')).toBeGreaterThan(0.2)
    pass(GLIDES)
    place('Work/Together.md').forEach((one, j) => expect(one).toBeCloseTo(next.at[i * 4 + j]!, 5))
    expect(lit.cells!.before).toBe(null)
  })
})

describe('what stays', () => {
  it('has a square for as long as it waits', () => {
    lit.hold([{ note: HUB, why: 'suggested', who: null }, { note: ends[2]!, why: 'took', who: you }, { note: 'Not/Here.md', why: 'took', who: you }])
    pass(30)
    expect(drawn()).toMatchObject({ waits: 1, squares: 1 })
    lit.hold([{ note: ends[2]!, why: 'took', who: you }])
    pass(0.1)
    // It does not vanish from one moment to the next.
    expect(drawn().waits).toBe(1)
    pass(3)
    expect(drawn()).toMatchObject({ waits: 0, squares: 1 })
  })

  it('has it in the next network too, and gets it when the note comes later', () => {
    lit.hold([{ note: 'Work/New.md', why: 'suggested', who: null }])
    lit.setBrain(brainWith([...paths, 'Work/New.md']))
    pass(1)
    expect(drawn().waits).toBe(1)
  })

  it('two of the same kind on one note are one square, or it would shine twice as strong', () => {
    const one = { note: HUB, why: 'suggested', who: null } as const
    lit.hold([one, { ...one }, { note: HUB, why: 'took', who: you }])
    pass(2)
    expect(drawn()).toMatchObject({ waits: 1, squares: 1 })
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

/** How far a note stands out, and how much it does so in the accent. */
const out = (path: string) => {
  const { state } = lit.cells!
  const o = lit.placeOf(path) * STATE
  return [state[o + 3]!, state[o + 7]!]
}

describe('what is asked for', () => {
  it('chosen: its links are lit to their other ends, these too, and all else steps back', () => {
    lit.choose(lit.placeOf(HUB))
    pass(1.5)
    expect(drawn()).toMatchObject({ lines: 20, corners: 1 })
    expect(out(HUB)[0]).toBeCloseTo(0.9)
    expect(out(ends[7]!)[0]).toBeCloseTo(0.6)
    expect(out('Home/Alone.md')).toEqual([0, 0])
    expect(lit.dim).toBeCloseTo(0.5)
    lit.choose(-1)
    pass(2)
    expect(lit.dim).toBe(1)
    expect(drawn()).toEqual(NOTHING)
    expect(paths.map(out).flat().every((one) => one === 0)).toBe(true)
  })

  it('chosen: at most forty links of a note are lit, or it would be a ball of wool', () => {
    const many = Array.from({ length: 60 }, (_, i) => `Work/End ${i}.md`)
    lit.setBrain(brainWith([HUB, ...many], many.map((end) => [HUB, end])))
    pass(3)
    lit.choose(lit.placeOf(HUB))
    pass(1)
    expect(drawn().lines).toBe(40)
  })

  it('chosen: its links begin beside it, so that nothing covers it', () => {
    const hub = lit.placeOf(HUB)
    lit.choose(hub)
    pass(1.5)
    const [x, y, , size] = lit.cells!.now.subarray(hub * 4) as unknown as [number, number, number, number]
    const lines = all().runs.filter(({ kind }) => kind === LIT)
    expect(lines).toHaveLength(20)
    for (const { route: { line } } of lines) for (let o = 0; o < line.length; o += 4) expect(Math.hypot(line[o]! - x, line[o + 1]! - y)).toBeGreaterThan(size)
  })

  it('a folder that is chosen by its body stands out with its notes, and they keep their colour', () => {
    lit.choose(lit.bodyOf(lit.brain!.regions.findIndex(({ name }) => name === 'Home')))
    pass(1.5)
    expect(out('Home/Alone.md')).toEqual([expect.closeTo(0.9), 0])
    expect(out(HUB)).toEqual([0, 0])
  })

  it('passing over a neuron asks nothing', () => {
    lit.point(lit.placeOf(HUB))
    step(0.05)
    lit.point(-1)
    step(0.05)
    expect(lit.dim).toBe(1)
    expect(out(HUB)).toEqual([0, 0])
  })

  it('one that is under the pointer for a moment is lit softly, and nothing else grows darker', () => {
    lit.point(lit.placeOf(HUB))
    pass(1.5)
    expect(out(HUB)[0]).toBeCloseTo(0.5)
    expect(lit.dim).toBe(1)
    expect(drawn().lines).toBe(20)
  })

  it('its links come and go softly, and nobody drags those of more than three behind', () => {
    const seen = () => all().runs.reduce((sum, one) => sum + one.seen, 0)
    let before = seen()
    let most = 0
    const goes = (seconds: number) => {
      for (let t = 0; t < seconds; t += 1 / 60) {
        step(1 / 60)
        const now = seen()
        expect(Math.abs(now - before) / (20 * 0.85)).toBeLessThan(0.2)
        before = now
        most = Math.max(most, now)
      }
    }
    lit.point(lit.placeOf(HUB))
    goes(1)
    expect(most).toBeGreaterThan(16)
    lit.point(-1)
    goes(1)
    expect(before).toBe(0)
    lit.hand(new TestPicture())
    expect(lit.next()).toBe(Infinity)
    for (const end of ends) {
      lit.point(lit.placeOf(end))
      for (let k = 0; k < 7; k++) step(1 / 60)
      expect(all().runs.length).toBeLessThanOrEqual(3)
    }
  })

  it('one that is in the hand has its links lit, too', () => {
    lit.glide.hand.takeNote(lit.placeOf(HUB), [0, 0, 0], 0.02, lit.time)
    pass(1)
    expect(drawn().lines).toBe(20)
    lit.glide.hand.letGo(lit.time, false)
    pass(1)
    expect(drawn().lines).toBe(0)
  })

  it('found: they stand out in the accent until the search is over', () => {
    lit.find([ends[4]!, 'Not/Here.md'])
    pass(1.5)
    expect(out(ends[4]!)).toEqual([1, 1])
    expect(lit.isFound(lit.placeOf(ends[4]!))).toBe(true)
    expect(lit.dim).toBeLessThan(0.36)
    lit.find([])
    pass(2)
    expect(out(ends[4]!)).toEqual([0, 0])
    expect(lit.dim).toBe(1)
  })

  it('from near the links of what one looks at are seen, each from its neuron, and from far away none', () => {
    lit.setBrain(manyNotes(600))
    pass(4)
    expect(all().links).toEqual([])
    const at = [0, 0, 0]
    lit.glide.unbent(7, at)
    camera.show(lit.brain!.box, true)
    camera.face(at, 6, true)
    const { links } = all()
    expect(links.length).toBeGreaterThan(5)
    expect(links.length).toBeLessThanOrEqual(9 * 12)
    expect(links.every(({ kind, seen }) => kind === LINK && seen <= 0.9)).toBe(true)
    // The one that is chosen has them lit instead.
    const [nearest] = sight.close as [number]
    lit.glide.unbent(nearest, at)
    const itsOwn = () => all().links.filter(({ route: { line } }) => Math.hypot(...at.map((one, j) => one - line[j]!)) < lit.glide.sizeOf(nearest))
    expect(itsOwn()).toHaveLength(lit.linksOf(nearest).length)
    lit.choose(nearest)
    pass(1)
    expect(itsOwn()).toEqual([])
    expect(all().runs).toHaveLength(lit.linksOf(nearest).length)
  })
})

describe('what an answer rests on', () => {
  const [one, other, third] = [ends[4]!, ends[5]!, ends[6]!]
  const numbers = () => Object.fromEntries([...lit.sourced()].map((i) => [lit.brain!.paths[i], lit.numberOf(lit.brain!.paths[i]!)]))

  it('stands out in the accent with a square, one note after the other, and all else is dim', () => {
    expect(lit.sources([{ path: one, number: 1 }])).toBe(true)
    pass(2)
    expect([out(one), out(other)]).toEqual([[1, 1], [0, 0]])
    expect(lit.dim).toBeCloseTo(0.34)
    expect(drawn()).toMatchObject({ pulses: 0, squares: 1, lines: 0 })
    lit.sources([{ path: one, number: 1 }, { path: other, number: 2 }])
    pass(2)
    expect([out(one), out(other)]).toEqual([[1, 1], [1, 1]])
    expect(drawn()).toMatchObject({ squares: 2, lines: 0 })
    lit.sources([])
    pass(2)
    expect([out(one), out(other)]).toEqual([[0, 0], [0, 0]])
    expect(lit.dim).toBe(1)
    expect(drawn()).toEqual(NOTHING)
  })

  it('what joins two of them is lit, from the one to the other once both are there', () => {
    lit.sources([{ path: HUB, number: 1 }, { path: one, number: 2 }, { path: 'Home/Alone.md', number: 3 }])
    expect(drawn().lines).toBe(0)
    pass(0.8)
    const part = () => all().runs.map(({ head, route }) => head / route.long)
    expect(part()).toHaveLength(1)
    expect(part()[0]).toBeGreaterThan(0.05)
    expect(part()[0]).toBeLessThan(0.95)
    pass(2)
    expect(part()).toEqual([1])
  })

  it('has every number of a note that is there twice, and nothing for one that is not in the network', () => {
    lit.sources([{ path: one, number: 1 }, { path: 'Gone.md', number: 2 }, { path: one, number: 3 }, { path: other, number: 4 }])
    pass(2)
    expect(numbers()).toEqual({ [one]: '1, 3', [other]: '4' })
    expect(lit.numberOf(third)).toBe('')
  })

  it('is nothing new when it is told again, and then there is nothing to draw', () => {
    lit.sources([{ path: one, number: 1 }])
    pass(4)
    lit.hand(new TestPicture())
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

  it('is read without the names and squares of those who are at work', () => {
    say('changed', HUB)
    lit.hold([{ note: ends[2]!, why: 'suggested', who: null }])
    pass(5)
    expect(drawn()).toMatchObject({ waits: 1, corners: 1 })
    lit.sources([{ path: one, number: 1 }])
    pass(1)
    expect(drawn()).toMatchObject({ waits: 0, corners: 0, squares: 1 })
    lit.sources([])
    pass(1)
    expect(drawn()).toMatchObject({ waits: 1, corners: 1 })
  })

  it('goes with its note into the next network, and a note that comes only then is lit there', () => {
    lit.sources([{ path: one, number: 1 }, { path: 'Home/New.md', number: 2 }])
    pass(2)
    lit.setBrain(brainWith(['Home/New.md', ...paths]))
    pass(2)
    expect([out(one), out('Home/New.md')]).toEqual([[1, 1], [1, 1]])
    expect(lit.numberOf('Home/New.md')).toBe('2')
  })

  it('stands there at once where nothing is to move', () => {
    lit.setStill(true)
    lit.sources([{ path: one, number: 1 }, { path: other, number: 2 }])
    step(0.016)
    expect([out(one), out(other)]).toEqual([[1, 1], [1, 1]])
    expect(lit.dim).toBeCloseTo(0.34)
    step(0.016)
    lit.hand(new TestPicture())
    expect(lit.next()).toBe(Infinity)
  })

  it('has one square where a note of it is chosen, and no line goes through any', () => {
    lit.sources([{ path: one, number: 1 }, { path: other, number: 2 }])
    lit.choose(lit.placeOf(one))
    pass(2)
    expect(drawn()).toMatchObject({ squares: 2, corners: 0 })
    expect([...lit.busy()].sort()).toEqual([lit.placeOf(one), lit.placeOf(other)].sort())
  })
})

describe('without movement', () => {
  it('a light stands and goes after twice the time, and nothing travels or widens', () => {
    lit.setStill(true)
    say('changed', HUB)
    pass(0.2)
    expect(glow(HUB)).toBeCloseTo(1)
    expect(drawn()).toMatchObject({ pulses: 0, squares: 0, lines: 0 })
    // Where a light would have run to is lit at the same time.
    expect(ends.filter((path) => glow(path) > 0.6)).toHaveLength(12)
    pass(4.8)
    expect(glow(HUB)).toBeCloseTo(1)
    pass(1)
    expect(glow(HUB)).toBe(0)
  })

  it('there is nothing to draw while it stands, and nothing afterwards', () => {
    lit.setStill(true)
    step(0.01)
    lit.hand(new TestPicture())
    expect(lit.next()).toBe(Infinity)
    say('changed', 'Home/Alone.md')
    step(0.2)
    lit.hand(new TestPicture())
    expect(lit.next()).toBeGreaterThan(4)
    step(6)
    lit.hand(new TestPicture())
    // Until one sees no longer who was there.
    expect(lit.next()).toBeGreaterThan(30)
    step(40)
    lit.hand(new TestPicture())
    expect(lit.next()).toBe(Infinity)
  })

  it('nor between the end of a short light and that of the name beside it', () => {
    lit.setStill(true)
    say('found', HUB)
    let count = 0
    for (let t = 0; t < 8; t += 0.02) {
      if (lit.next() === 0) count++
      step(0.02)
      lit.hand(new TestPicture())
    }
    // It comes and it goes, and once more the name goes.
    expect(count).toBeGreaterThan(20)
    expect(count).toBeLessThan(60)
    expect(lit.next()).toBeGreaterThan(20)
  })

  it('another network is there at once', () => {
    lit.setStill(true)
    lit.setBrain(brainWith([...paths, 'Home/New.md']))
    lit.glide.update()
    expect(lit.glide.part).toBe(1)
    expect(lit.cells!.before).toBe(null)
    expect(lit.cells!.now[lit.placeOf('Home/New.md') * 4 + 3]).toBeGreaterThan(0)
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

it('what runs on a neuron that is pulled goes where that one is', () => {
  const alone = () => all().sparks.filter(({ kind }) => kind === CORNERS)[0]!
  say('changed', HUB)
  pass(4)
  const before = alone()
  const at = [0, 0, 0] as [number, number, number]
  lit.glide.unbent(lit.placeOf(HUB), at)
  lit.glide.hand.takeNote(lit.placeOf(HUB), at, lit.glide.sizeOf(lit.placeOf(HUB)), lit.time)
  lit.glide.hand.pull([0.6, 0, 0], lit.time)
  step(0.01)
  const after = alone()
  expect(after.x - before.x).toBeGreaterThan(60)
  // The end of a light that comes to it is there too.
  say('link', HUB, { to: ends[3]! })
  step(0.02)
  const [spark] = all().sparks.filter(({ kind, size }) => kind === HALO && Math.abs(size - 17 * 1.4) < 1e-6)
  const [x, y, , half] = sight.spots.subarray(lit.placeOf(HUB) * 4)
  expect(Math.hypot(spark!.x - x!, spark!.y - y!)).toBeLessThan(half! * 1.2)
})
