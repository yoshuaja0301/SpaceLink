/** Names never lie on each other, and none leaves the picture. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { MEMORY_COLOUR } from '../../core/brain/colours'
import { YOU } from '../../core/brain/lights'
import type { Brain } from '../../core/brain/places'
import { Lit } from './lit'
import { MOST_NAMES, Names } from './names'
import type { Around, Box } from './names'
import { Sight } from './sight'
import { brainWith, manyNotes } from './testing'
import { Camera } from './view'

const SIZES = [[1440, 900], [1024, 700], [768, 1024], [390, 844], [844, 390], [320, 480]] as const

let lit: Lit
let names: Names
let camera: Camera
let sight: Sight
let around: Omit<Around, 'zoom' | 'deep' | 'sight'>

const start = (brain: Brain, width: number, height: number) => {
  lit = new Lit()
  lit.setBrain(brain)
  lit.advance(5)
  names = new Names()
  sight = new Sight()
  camera = new Camera()
  camera.fit(width, height)
  camera.show(brain.box, true)
  camera.makeRoom([], true)
  around = { width, height, look: 'dark', still: false, seconds: 0.016, walls: [] }
}
const lay = (times = 1) => {
  for (let i = 0; i < times; i++) {
    lit.advance(0.016)
    lit.glide.update()
    lit.glide.settle()
    const eye = camera.look(around.height)
    sight.look(lit.cells!, { ...around, dense: 1, eye, time: lit.time, sway: lit.glide.sway })
    names.lay(lit, { ...around, sight, zoom: camera.zoom, deep: eye.distance })
    names.show()
  }
}
/** Where a cell is, in pixels. */
const spot = (i: number) => {
  const [x, y, deep, body] = sight.spots.subarray(i * 4, i * 4 + 4) as unknown as [number, number, number, number]
  return { x, y, deep, body }
}
/** What is written so that one can read it. */
const written = () => [...names.shown()].filter(({ seen }) => seen > 0.05)
const covers = (a: Box, b: Box) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5
const faults = () => {
  const all = written()
  const found: string[] = []
  all.forEach((a, i) => {
    if (a.x < 0 || a.y < 0 || a.x + a.w > around.width || a.y + a.h > around.height) found.push(`${a.text} leaves the picture`)
    for (const b of all.slice(i + 1)) if (covers(a, b)) found.push(`${a.text} on ${b.text}`)
    for (const wall of around.walls) if (covers(a, wall)) found.push(`${a.text} below what lies over the picture`)
  })
  return found
}

// There is no canvas here to measure text with: its width is guessed.
beforeAll(() => void vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null))
beforeEach(() => start(manyNotes(400), 1440, 900))

describe('names', () => {
  it('those of very few notes are there from far as well, and of many none', () => {
    start(brainWith(['Welcome.md']), 836, 842)
    lay(20)
    expect(written().map(({ text }) => text)).toContain('Welcome')
    start(brainWith(['Work/One.md', 'Work/Two.md', 'Home/Three.md', 'Home/Four.md', 'Five.md']), 836, 842)
    lay(20)
    expect(written().filter(({ kind }) => kind === 'note')).toHaveLength(5)
    expect(faults()).toEqual([])
    start(manyNotes(60), 836, 842)
    lay(20)
    expect(written().filter(({ kind }) => kind === 'note')).toEqual([])
  })

  it('those of notes are read on the lightest and the darkest cells too: they have some ground of their own', () => {
    const numbers = (colour: string): number[] => (colour.startsWith('#') ? [1, 3, 5].map((from) => Number.parseInt(colour.slice(from, from + 2), 16)) : colour.match(/[\d.]+/g)!.map(Number))
    const light = (colour: readonly number[]): number =>
      colour.slice(0, 3).reduce((sum, one, j) => sum + (one / 255 <= 0.04045 ? one / 255 / 12.92 : ((one / 255 + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][j]!, 0.05)
    for (const look of ['dark', 'light'] as const) {
      start(manyNotes(400), 1440, 900)
      around.look = look
      const { at, body } = lit.brain!.regions[0]!
      camera.face([at[0] + body * 3, at[1], at[2]], 4, true)
      lay(20)
      const all = [...names.layer.querySelectorAll<HTMLElement>('.is-note')]
      expect(all.length).toBeGreaterThan(3)
      const { color, background } = all[0]!.style
      expect(background).toContain('rgb')
      const [ink, ground, cell] = [numbers(color), numbers(background), numbers(MEMORY_COLOUR[look])]
      const behind = cell.map((one, j) => one + (ground[j]! - one) * (ground[3] ?? 1))
      const [one, other] = [light(ink), light(behind)]
      expect(Math.max(one, other) / Math.min(one, other)).toBeGreaterThan(3)
    }
  })

  it('never lie on each other and never leave the picture, while it turns, in windows of every size', () => {
    for (const [width, height] of SIZES) {
      start(manyNotes(400), width, height)
      around.walls = [{ x: 12, y: 12, w: Math.min(300, width * 0.6), h: 40 }]
      for (let k = 0; k < 260; k++) {
        camera.yaw += 0.03
        camera.pitch = Math.sin(k / 30)
        lay()
        expect(faults(), `${width} x ${height}, turned to ${camera.yaw.toFixed(2)}`).toEqual([])
      }
    }
  }, 30_000)

  it('nor from near, with a note that is chosen and others that something happens to', () => {
    for (const [width, height] of [SIZES[0], SIZES[3]]) {
      start(manyNotes(400), width, height)
      lit.choose(12)
      for (let k = 0; k < 240; k++) {
        camera.zoom = 1 + 5 * Math.sin((k / 240) * Math.PI)
        camera.yaw += 0.02
        if (k % 20 === 0) {
          lit.point(k)
          lit.happen({ word: 'changed', note: lit.brain!.paths[(k * 13) % 400]!, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })
        }
        lay()
        expect(faults(), `${width} x ${height}, ${camera.zoom.toFixed(1)} times as near`).toEqual([])
      }
    }
  }, 30_000)

  it('the memory and the four largest folders are there from the front, however it is turned a little', () => {
    for (const [width, height] of SIZES.slice(0, 4)) {
      start(manyNotes(400), width, height)
      const large = lit.brain!.regions.filter(({ kind }) => kind !== 'memory').sort((a, b) => b.count - a.count).slice(0, 4).map(({ name }) => name)
      around.still = true
      for (let k = 0; k < 24; k++) {
        camera.yaw = 0.35 * Math.sin((k / 24) * Math.PI * 2)
        lay()
        const there = written().map(({ text }) => text)
        expect(there, `${width} x ${height}, turned by ${camera.yaw.toFixed(2)}`).toEqual(expect.arrayContaining(['Memory', ...large]))
      }
    }
  })

  it('that of a folder stands below its body, or above it where another one has the place', () => {
    around.still = true
    lay()
    const folders = written().filter(({ kind }) => kind === 'folder')
    expect(folders).toHaveLength(8)
    let below = 0
    for (const { text, x, y, w, h } of folders) {
      const { x: at, y: middle, body } = spot(lit.bodyOf(lit.brain!.regions.findIndex(({ name }) => name === text)))
      expect(Math.abs(x + w / 2 - at), text).toBeLessThan(2)
      const away = y > middle ? y - middle - body : middle - body - y - h
      expect(away, text).toBeGreaterThan(5)
      expect(away, text).toBeLessThan(body * 0.25 + 60)
      if (y > middle) below++
    }
    expect(below).toBeGreaterThan(5)
  })

  it('that of a folder comes back below its body once there is room again, and is not seen on the way', () => {
    lay(40)
    const [first] = lit.brain!.regions
    const name = () => written().find(({ text }) => text === first!.name)
    const middle = spot(lit.bodyOf(0)).y
    const { x, y, w, h } = name()!
    expect(y).toBeGreaterThan(middle)
    const something = { x, y: y + 4, w, h }
    around.walls = [something]
    lay(40)
    expect(name()!.y).toBeLessThan(middle)
    // Hardly any room is not enough: it would have to go again soon.
    around.walls = [{ ...something, y: y + h + 6 }]
    lay(40)
    expect(name()!.y).toBeLessThan(middle)
    around.walls = []
    const seen: { y: number; seen: number }[] = []
    for (let k = 0; k < 80; k++) {
      lay()
      const element = [...names.layer.querySelectorAll<HTMLElement>('.is-folder')].find((one) => one.dataset.region === '0')!
      seen.push({ y: Number(/, (-?[\d.]+)px/.exec(element.style.transform)![1]), seen: Number(element.style.opacity) })
    }
    const leaves = seen.findIndex((one) => one.y > middle)
    expect(leaves).toBeGreaterThan(3)
    expect(seen[leaves]!.seen).toBeLessThan(0.3)
    expect(seen.at(-1)!.seen).toBe(1)
    // All of it sways a little meanwhile.
    expect(Math.abs(seen.at(-1)!.y - y)).toBeLessThan(6)
  })

  it('from far no note says its name, and from near some do, those that are near enough to be a cell with arms', () => {
    const said = () => written().filter(({ kind }) => kind === 'note')
    lay(20)
    expect(said()).toEqual([])
    camera.zoom = 2.4
    lay(20)
    expect(said().length).toBeGreaterThan(5)
    for (const zoom of [6, 12, 6, 2.4]) {
      camera.zoom = zoom
      lay(20)
      expect(said().length).toBeGreaterThan(3)
      expect(said().length).toBeLessThanOrEqual(MOST_NAMES)
      for (const { text } of said()) expect(spot(lit.brain!.paths.findIndex((path) => path.endsWith(`/${text}.md`))).body, text).toBeGreaterThan(8)
    }
  })

  it('that of a note stands outside of a square that stays around it, and nearer where there is no room for that', () => {
    start(brainWith(['Work/One.md', 'Work/Two.md', 'Home/Three.md'], []), 1440, 900)
    camera.zoom = 2.4
    lay(20)
    const note = written().find(({ kind }) => kind === 'note')!
    const i = lit.brain!.paths.findIndex((path) => path.endsWith(`/${note.text}.md`))
    const crossed = () => {
      const { x, y, body } = spot(i)
      const half = Lit.around(body) + 1.2
      return covers(written().find(({ text }) => text === note.text)!, { x: x - half, y: y - half, w: half * 2, h: half * 2 })
    }
    // Without one it stands nearer than that.
    expect(crossed()).toBe(true)
    lit.hold([{ note: lit.brain!.paths[i]!, who: null, why: 'suggested' }])
    lay(40)
    expect(crossed()).toBe(false)
    const { x, y, body } = spot(i)
    const half = Lit.around(body)
    // On all four sides there is something, right behind the square.
    around.walls = [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([a, b]) => ({ x: x + a! * (half + 60) - 50, y: y + b! * (half + 15) - 10, w: 100, h: 20 }))
    lay(40)
    expect(crossed()).toBe(true)
  })

  it('while somebody searches, only what was found says its name', () => {
    camera.zoom = 2.4
    lay(20)
    const notes = () => written().filter(({ kind }) => kind === 'note').map(({ text }) => text)
    const [one, other] = notes()
    const pathOf = (text: string) => lit.brain!.paths.find((path) => path.endsWith(`/${text}.md`))!
    lit.find([pathOf(one!), pathOf(other!)])
    lay(20)
    expect(notes().sort()).toEqual([one, other].sort())
    lit.find([])
    lay(20)
    expect(notes().length).toBeGreaterThan(5)
  })

  it('the one that is pointed at always says it, from far too, and what is linked to a chosen one comes first', () => {
    lit.point(7)
    lay(20)
    expect(written().find(({ kind }) => kind === 'loud')?.text).toBe('Note number 7')

    const ends = Array.from({ length: 24 }, (_, i) => `Work/End ${i}.md`)
    const others = Array.from({ length: 150 }, (_, i) => `Work/Other ${i}.md`)
    start(brainWith(['Work/Hub.md', ...ends, ...others], ends.map((end) => ['Work/Hub.md', end])), 1440, 900)
    const hub = lit.placeOf('Work/Hub.md')
    lit.choose(hub)
    lit.advance(1)
    camera.face(lit.brain!.at.subarray(hub * 4, hub * 4 + 3), 1.8, true)
    lay(30)
    const said = written().filter(({ kind }) => kind === 'note').map(({ text }) => text)
    const part = (all: readonly string[], word: string) => all.filter((text) => text.startsWith(word)).length
    // All that can be seen from here have as good a place, but there are not as many names as notes.
    expect(part(said, 'End')).toBeGreaterThanOrEqual(5)
    expect(part(said, 'End') / ends.length).toBeGreaterThan((part(said, 'Other') / others.length) * 1.5)
  })

  it('what an answer rests on always says its name with its number, from far, from every side and on a phone', () => {
    const cited = [3, 50, 120, 200, 310].map((at, k) => ({ path: lit.brain!.paths[at]!, number: k + 1 }))
    const said = () => [...names.layer.querySelectorAll<HTMLElement>('.is-source')].filter(({ style }) => Number(style.opacity) > 0.6).map(({ textContent }) => textContent).sort()
    const wanted = ['1Note number 3', '2Note number 50', '3Note number 120', '4Note number 200', '5Note number 310']
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      start(manyNotes(400), width, height)
      around.still = true
      lit.sources(cited)
      // They come one after the other.
      lit.advance(5)
      for (let k = 0; k < 6; k++) {
        camera.yaw = k
        lay(2)
        expect(said()).toEqual(wanted)
        expect(faults()).toEqual([])
      }
    }
    lit.sources([])
    lay(2)
    expect(said()).toEqual([])
  })

  it.each([
    ['none', 'on a wide screen', 1200, 800, 0],
    // Three of them close together are wider there than the picture.
    ['hardly one', 'on a small phone', 330, 640, 0.05],
  ])('and %s of those names lies on a ring, its own or that of another, %s', (_, _on, width, height, most) => {
    start(manyNotes(400), width, height)
    around.still = true
    let covered = 0
    let near = 0
    for (let k = 0; k < 24; k++) {
      camera.yaw = (k / 24) * Math.PI * 2
      lit.sources([])
      lay()
      // One that is well in the picture, and the two that are nearest to it, but not in the same place.
      const one = lit.brain!.paths.findIndex((_, i) => spot(i).x > 60 && spot(i).x < width - 60 && spot(i).y > 60 && spot(i).y < height - 60)
      const here = spot(one)
      const others = lit.brain!.paths
        .map((_, i) => ({ i, away: Math.hypot(spot(i).x - here.x, spot(i).y - here.y) }))
        .filter(({ away }) => away > 40)
        .sort((a, b) => a.away - b.away)
        .slice(0, 2)
        .map(({ i }) => i)
      const cited = [one, ...others]
      lit.sources(cited.map((i, at) => ({ path: lit.brain!.paths[i]!, number: at + 1 })))
      lit.advance(5)
      lay(2)
      const said = written().filter(({ kind }) => kind === 'source')
      expect(said).toHaveLength(3)
      for (const box of said) {
        for (const i of cited) {
          const { x, y } = spot(i)
          near++
          if (covers(box, { x: x - 13, y: y - 13, w: 26, h: 26 })) covered++
        }
      }
    }
    expect(near).toBe(24 * 9)
    expect(covered / near).toBeLessThanOrEqual(most)
  })

  it('and the line to it hardly ever goes through the square of another on a phone, whether they come at once or one by one', () => {
    const brain = manyNotes(600)
    let through = 0
    let lines = 0
    for (let k = 0; k < 60; k++) {
      start(brain, 390, 700)
      around.still = true
      const cited = Array.from({ length: 5 }, (_, n) => (k * 211 + n * n * 97 + n * 31) % 600)
      for (let come = k % 2 ? 1 : 5; come <= 5; come++) {
        lit.sources(cited.slice(0, come).map((i, n) => ({ path: brain.paths[i]!, number: n + 1 })))
        lit.advance(5)
        lay(2)
      }
      const squares = cited.map((i) => {
        const { x, y, body } = spot(i)
        return { x, y, half: Lit.around(body) }
      })
      for (const line of names.layer.querySelectorAll('path')) {
        lines++
        const [tip, bend, end] = line.getAttribute('d')!.slice(1).split('L').map((one) => one.split(' ').map(Number)) as [number[], number[], number[]]
        const from = ({ x, y }: { x: number; y: number }) => Math.hypot(tip[0]! - x, tip[1]! - y)
        const [, ...others] = [...squares].sort((one, other) => from(one) - from(other))
        const isIn = ([a, b]: number[]) => others.some(({ x, y, half }) => Math.abs(a! - x) < half && Math.abs(b! - y) < half)
        const along = ([a, b]: number[], [c, d]: number[]) => Array.from({ length: 41 }, (_, n) => [a! + ((c! - a!) * n) / 40, b! + ((d! - b!) * n) / 40])
        if ([...along(tip, bend), ...along(bend, end)].some(isIn)) through++
      }
    }
    expect(lines).toBe(300)
    // One still does: its neighbours leave it too little room.
    expect(through).toBeLessThanOrEqual(1)
  })

  it('and has every number of a note that gets another one, and says it once when it is pointed at', () => {
    around.still = true
    const path = lit.brain!.paths[3]!
    const said = (kind: string) => [...names.layer.querySelectorAll(kind)].map(({ textContent }) => textContent)
    lit.sources([{ path, number: 1 }])
    lay()
    expect(said('.is-source')).toEqual(['1Note number 3'])
    lit.sources([{ path, number: 1 }, { path, number: 2 }])
    lay()
    expect(said('.is-source')).toEqual(['1, 2Note number 3'])
    lit.point(3)
    lay()
    expect([said('.is-source'), said('.is-loud')]).toEqual([['1, 2Note number 3'], []])
  })

  it('and only once, also when somebody changes it or one is among the notes', () => {
    around.still = true
    camera.zoom = 2.4
    lay()
    const [{ text }] = written().filter(({ kind }) => kind === 'note') as unknown as [{ text: string }]
    const path = lit.brain!.paths.find((one) => one.endsWith(`/${text}.md`))!
    lit.sources([{ path, number: 1 }])
    lit.happen({ word: 'changed', note: path, at: 0, who: { key: 'x', kind: 'person', name: 'Dewi' } })
    lit.advance(0.3)
    lay()
    expect(written().filter((one) => one.text === text).map(({ kind }) => kind)).toEqual(['source'])
  })

  describe('beside a note that something happened to', () => {
    const DEWI = { key: 'x', kind: 'person', name: 'Dewi' } as const
    const happen = (i: number, who: { key: string; kind: 'person' | 'ai'; name: string } = DEWI) => {
      lit.happen({ word: 'changed', note: lit.brain!.paths[i]!, at: 0, who })
      lit.advance(0.3)
    }
    const people = () => [...names.layer.querySelectorAll<HTMLElement>('.is-who')]
    /** The points of each line that is seen. */
    const lines = () => [...names.layer.querySelectorAll('svg path')].filter((line) => Number(line.getAttribute('opacity')) > 0.5).map((line) => line.getAttribute('d')!.match(/-?[\d.]+ -?[\d.]+/g)!.map((one) => one.split(' ').map(Number) as [number, number]))

    it('stands who it was, and what they did, and it leads to the note', () => {
      happen(3)
      lay(40)
      expect(people().map(({ textContent }) => textContent)).toEqual(['Dewichanged Note number 3'])
      expect(Names.of(people()[0]!)).toEqual({ note: lit.brain!.paths[3] })
      const [box] = written().filter(({ kind }) => kind === 'who') as unknown as [Box]
      const { x, y, body } = spot(3)
      const [[tip, bend, end]] = lines() as [[number, number][]] as [[[number, number], [number, number], [number, number]]]
      // From the corner of the frame, as steep as it goes aside, and then level into the edge of what is said.
      const corner = Lit.around(body) + 3
      expect([Math.abs(tip[0] - x), Math.abs(tip[1] - y)].every((one) => Math.abs(one - corner) < 0.2)).toBe(true)
      expect(Math.abs(Math.abs(bend[0] - tip[0]) - Math.abs(bend[1] - tip[1]))).toBeLessThan(0.3)
      expect(end[1]).toBe(bend[1])
      expect(Math.min(Math.abs(end[0] - box.x), Math.abs(end[0] - box.x - box.w))).toBeLessThan(0.2)
      expect(end[1]).toBeCloseTo(box.y + box.h / 2, 0)
      // The thick edge of it is on the side of the note.
      const { style } = people()[0]!
      expect(end[0] < x ? style.borderRight : style.borderLeft).toContain('2.5px solid')
    })

    it('has its thick edge there where the line ends, also above the note and below it', () => {
      start(manyNotes(400), 390, 844)
      for (let k = 0; k < 12; k++) happen(k * 31, { key: `p${k}`, kind: 'person', name: `Person ${k}` })
      const sides = new Set<string>()
      for (let k = 0; k < 60; k++) {
        camera.yaw += 0.06
        lay()
        const boxes = written().filter(({ kind, seen }) => kind === 'who' && seen > 0.5)
        const shown = people().filter(({ style }) => Number(style.opacity) > 0.5)
        lines().forEach((line, n) => {
          const [x, y] = line.at(-1)!
          const { style } = shown[n]!
          const box = boxes[n]!
          const far = { Left: Math.abs(x - box.x), Right: Math.abs(x - box.x - box.w), Top: Math.abs(y - box.y), Bottom: Math.abs(y - box.y - box.h) }
          const thick = (['Left', 'Right', 'Top', 'Bottom'] as const).filter((side) => style[`border${side}`].startsWith('2.5px'))
          expect(thick).toHaveLength(1)
          // A name may be shifted by a point to stay in the picture.
          expect(far[thick[0]!]).toBeLessThan(1.1)
          sides.add(thick[0]!)
        })
      }
      expect([...sides].sort()).toEqual(['Bottom', 'Left', 'Right', 'Top'])
    })

    it('is only the name where there is little room', () => {
      start(manyNotes(400), 390, 844)
      happen(3)
      lay(40)
      expect(people().map(({ textContent }) => textContent)).toEqual(['Dewi'])
    })

    it('twelve of them lie on nothing, neither with their names nor with their lines, however it is turned', () => {
      for (const [width, height, least] of [[1440, 900, 10], [390, 844, 7]] as const) {
        start(manyNotes(400), width, height)
        for (let k = 0; k < 12; k++) happen(k * 31, { key: `p${k}`, kind: 'person', name: `Person ${k}` })
        let many = 0
        for (let k = 0; k < 200; k++) {
          camera.yaw += 0.02
          lay()
          expect(faults(), `${width}, turned to ${camera.yaw.toFixed(2)}`).toEqual([])
          many += people().filter(({ style }) => Number(style.opacity) > 0.5).length
        }
        expect(many / 200).toBeGreaterThan(least)
      }
    }, 30_000)

    it('stays on its side while it is turned a little to and fro, and goes to another one without a jump', () => {
      happen(3)
      lay(60)
      let before = written().find(({ kind }) => kind === 'who')!
      let jumps = 0
      const from = spot(3)
      for (let k = 0; k < 300; k++) {
        camera.yaw += 0.02
        lay()
        const now = written().find(({ kind }) => kind === 'who')
        if (now && before && now.seen > 0.3 && before.seen > 0.3) expect(Math.hypot(now.x - before.x, now.y - before.y)).toBeLessThan(30)
        if (now && before && Math.hypot(now.x - before.x, now.y - before.y) > 30) jumps++
        if (now) before = now
      }
      expect(Math.hypot(spot(3).x - from.x, spot(3).y - from.y)).toBeGreaterThan(20)
      expect(jumps).toBeLessThan(12)
    })

    it('is not said over an answer, whose own notes stand out', () => {
      happen(3)
      lit.sources([{ path: lit.brain!.paths[50]!, number: 1 }])
      lay(60)
      expect(people()).toEqual([])
    })
  })

  it('of a few things at once, the last of each who did something comes first, and then what shines most', () => {
    const who = (name: string) => ({ key: name, kind: 'person', name }) as const
    const happen = (note: number, by: string, word: 'changed' | 'found' = 'changed') => lit.happen({ word, note: lit.brain!.paths[note]!, at: 0, who: who(by) })
    around.still = true
    happen(3, 'Dewi')
    for (let i = 10; i < 20; i++) happen(i, 'Budi')
    lit.advance(0.3)
    lay()
    const said = () => [...names.layer.querySelectorAll('.is-lately small')].map(({ textContent }) => textContent)
    const last = () => [...names.layer.querySelectorAll('.is-who b')].map(({ textContent }) => textContent)
    expect(last().sort()).toEqual(['Budi', 'Dewi'])
    // And the others he did something with just before.
    expect(new Set(said())).toEqual(new Set(['Budi']))
    // Six at most, and there may be no room for one of them.
    expect(said().length).toBeGreaterThan(4)
    expect(said().length).toBeLessThan(7)
    start(manyNotes(400), 390, 844)
    around.still = true
    happen(3, 'Dewi')
    for (let i = 10; i < 20; i++) happen(i, 'Budi')
    lit.advance(0.3)
    lay()
    expect(last().sort()).toEqual(['Budi', 'Dewi'])
    expect(said().length).toBeGreaterThan(1)
    expect(said().length).toBeLessThan(5)
  })

  it('and does not say it across the body of a folder, as long as another side of it is free', () => {
    const DEWI = { key: 'x', kind: 'person', name: 'Dewi' } as const
    around.still = true
    let met = 0
    let across = 0
    // Where a name to the right of the note would lie on a body: there it has always been put first.
    for (let i = 0; i < 400; i++) {
      start(lit.brain!, 1440, 900)
      around.still = true
      lay()
      const { x, y } = spot(i)
      const bodies = lit.brain!.regions.map((_, r) => spot(lit.bodyOf(r))).map(({ x, y, body }) => ({ x: x - body, y: y - body, w: body * 2, h: body * 2 }))
      if (!bodies.some((one) => covers({ x: x + 16, y: y - 10, w: 120, h: 20 }, one))) continue
      met++
      for (const note of [i, (i + 200) % 400]) lit.happen({ word: 'changed', note: lit.brain!.paths[note]!, at: 0, who: DEWI })
      lit.advance(0.3)
      lay()
      const said = written().find(({ kind }) => kind === 'lately')!
      if (bodies.some((one) => covers(said, one))) across++
    }
    expect(met).toBeGreaterThan(20)
    // Now and then the other three are taken, by names or by the edge.
    expect(across / met).toBeLessThan(0.25)
  })

  it('and none says its name a second time below that', () => {
    around.still = true
    camera.zoom = 2.4
    lay()
    const [{ text }] = written().filter(({ kind }) => kind === 'note') as unknown as [{ text: string }]
    const note = lit.brain!.paths.find((path) => path.endsWith(`/${text}.md`))!
    lit.happen({ word: 'changed', note, at: 0, who: { key: 'x', kind: 'person', name: 'Dewi' } })
    // Nobody knows who it was, and so nobody stands there.
    lit.happen({ word: 'changed', note: lit.brain!.paths[7]!, at: 0, who: null })
    lit.advance(0.3)
    lay()
    expect(written().filter((one) => one.text === text)).toEqual([])
    expect([...names.layer.querySelectorAll('.is-who small')].map(({ textContent }) => textContent)).toEqual([`changed ${text}`])
  })

  it('from near the folders one is among stand in the corner, and do not come and go', () => {
    lay(60)
    const kinds = () => new Set(written().map(({ kind }) => kind))
    expect(kinds()).toContain('folder')
    expect(kinds()).not.toContain('here')
    for (const zoom of [6.5, 9, 14]) {
      camera.zoom = zoom
      lay(60)
      expect(kinds()).not.toContain('folder')
      const here = written().filter(({ kind }) => kind === 'here')
      expect(here.length).toBeGreaterThan(0)
      expect(here.length).toBeLessThan(5)
      for (const { x, y } of here) {
        expect(x).toBeLessThan(20)
        expect(y).toBeGreaterThan(900 * 0.8)
      }
    }
    camera.zoom = 6.5
    // As it sways by itself: what stands there changes seldom.
    let changes = 0
    let last = ''
    for (let k = 0; k < 600; k++) {
      camera.yaw += 0.0005
      lay()
      const all = [...names.layer.querySelectorAll<HTMLElement>('.is-here')].map(({ dataset }) => dataset.region).sort().join()
      if (all !== last) changes++
      last = all
    }
    expect(changes).toBeLessThan(5)
    camera.zoom = 1
    lay(60)
    expect(kinds()).not.toContain('here')
    expect(kinds()).toContain('folder')
  }, 30_000)

  it('and it is the folder of the notes one sees there', () => {
    around.still = true
    const { paths, region, regions } = lit.brain!
    for (const i of [3, 40, 77]) {
      camera.face(lit.brain!.at.subarray(i * 4, i * 4 + 3), 9, true)
      lay()
      expect(written().filter(({ kind }) => kind === 'here').map(({ text }) => text), paths[i]).toContain(regions[region[i]!]!.name)
    }
  })

  it('nor do they while it is moved a little to and fro where another one begins', () => {
    start(manyNotes(3000), 1440, 900)
    camera.zoom = 6.5
    lay(60)
    const here = () => [...names.layer.querySelectorAll<HTMLElement>('.is-here')].map(({ dataset }) => dataset.region).sort().join()
    const first = here()
    for (let k = 0; k < 200 && here() === first; k++) {
      camera.push(20, 0)
      lay(20)
    }
    let last = here()
    expect(last).not.toBe(first)
    let changes = 0
    for (let k = 0; k < 12; k++) {
      camera.push(k % 2 === 0 ? -20 : 20, 0)
      lay(60)
      if (here() !== last) changes++
      last = here()
    }
    // It comes to rest, though there are never more than a few notes in the picture.
    expect(changes).toBeLessThan(4)
  }, 30_000)

  it('can be read: those of the folders too, and how many notes they have', () => {
    around.still = true
    lay()
    const folders = [...names.layer.querySelectorAll<HTMLElement>('.is-folder')]
    expect(folders.length).toBeGreaterThan(4)
    for (const element of folders) {
      expect(Number(element.style.opacity)).toBeGreaterThanOrEqual(0.8)
      const number = element.lastElementChild as HTMLElement
      expect(parseFloat(number.style.fontSize)).toBeGreaterThanOrEqual(12)
      // As faint as other small text of the app, and not more.
      expect(number.style.color).toBe('rgb(165, 162, 181)')
    }
  })

  it('a name does not jump far while one looks: it goes, and comes back at its new place', () => {
    lay(60)
    let before = new Map(written().map((name) => [name.text, name]))
    for (let k = 0; k < 400; k++) {
      camera.yaw += 0.004
      lay()
      const now = new Map(written().map((name) => [name.text, name]))
      for (const [text, { x, y, seen }] of now) {
        const old = before.get(text)
        if (old && seen > 0.3 && old.seen > 0.3) expect(Math.hypot(x - old.x, y - old.y), text).toBeLessThan(12)
      }
      before = now
    }
  })

  it('what a name belongs to can be read from it', () => {
    lay(20)
    const folder = names.layer.querySelector('[data-region]')!
    expect(Names.of(folder.firstElementChild)).toEqual({ region: Number((folder as HTMLElement).dataset.region) })
    lit.point(7)
    lay(20)
    expect(Names.of(names.layer.querySelector('.is-loud'))).toEqual({ note: lit.brain!.paths[7] })
    expect(Names.of(document.body)).toEqual({})
  })

  it('one that is written from right to left leaves the number and the one who did something at their side', () => {
    const paths = Array.from({ length: 30 }, (_, i) => `شغل/مذكرة ${i}.md`)
    start(brainWith(paths, []), 1440, 900)
    lit.happen({ word: 'changed', note: paths[0]!, at: 0, who: { key: 'person:x', kind: 'person', name: 'أحمد' } })
    lay(40)
    const of = (kind: string) => names.layer.querySelector<HTMLElement>(`[data-brain-name="${kind}"]`)!
    // Each stands for itself, and the browser finds out which way it is read.
    expect(of('folder').querySelector('bdi')!.textContent).toBe('شغل')
    expect(of('folder').querySelector('small')!.textContent).toBe('30')
    expect(of('who').querySelector<HTMLElement>('b[dir="auto"]')!.textContent).toBe('أحمد')
    expect(of('who').querySelector('small > bdi')!.textContent).toBe('مذكرة 0')
  })

  it('what nobody can see is not in the page', () => {
    camera.zoom = 6
    for (let k = 0; k < 60; k++) {
      camera.yaw += 0.1
      lay()
    }
    camera.zoom = 1
    lay(200)
    expect(names.layer.querySelectorAll('.is-note')).toHaveLength(0)
    expect(names.layer.childElementCount).toBeLessThan(12)
  })
})
