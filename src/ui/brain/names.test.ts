/** Names never lie on each other, and none leaves the picture. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { YOU } from '../../core/brain/lights'
import type { Brain } from '../../core/brain/places'
import { Lit } from './lit'
import { MOST_NAMES, Names } from './names'
import type { Around, Box } from './names'
import { brainWith, manyNotes, testShape } from './testing'
import { Camera, project } from './view'

const SIZES = [[1440, 900], [1024, 700], [768, 1024], [390, 844], [844, 390], [320, 480]] as const

let lit: Lit
let names: Names
let camera: Camera
let around: Omit<Around, 'eye' | 'zoom'>

const start = (brain: Brain, width: number, height: number) => {
  lit = new Lit()
  lit.setBrain(brain)
  lit.advance(5)
  names = new Names(testShape())
  camera = new Camera()
  camera.fit(width, height)
  around = { width, height, dense: 1, grow: 1, look: 'dark', still: false, seconds: 0.016, walls: [] }
}
const lay = (times = 1) => {
  for (let i = 0; i < times; i++) {
    lit.advance(0.016)
    names.lay(lit, { ...around, eye: camera.look(around.height), zoom: camera.zoom })
  }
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
  it('never lie on each other and never leave the picture, while the brain turns, in windows of every size', () => {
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

  it('the memory and the four largest folders are there from every side', () => {
    for (const [width, height] of SIZES.slice(0, 4)) {
      start(manyNotes(400), width, height)
      const large = lit.brain!.regions.filter(({ side }) => side !== 'memory').sort((a, b) => b.count - a.count).slice(0, 4).map(({ name }) => name)
      around.still = true
      for (let k = 0; k < 24; k++) {
        camera.yaw = (k / 24) * Math.PI * 2
        lay()
        const there = written().map(({ text }) => text)
        expect(there, `${width} x ${height}, side ${k}`).toEqual(expect.arrayContaining(['Memory', ...large]))
      }
    }
  })

  it('no line of a folder goes through the name of another, where there is room for it', () => {
    around.still = true
    let through = 0
    for (let k = 0; k < 48; k++) {
      camera.yaw = (k / 48) * Math.PI * 2
      lay()
      const lines = [...names.layer.querySelectorAll('path[d]')].map((path) => path.getAttribute('d')!.match(/-?[\d.]+/g)!.slice(0, 4).map(Number) as [number, number, number, number])
      for (const [a, b, c, d] of lines) {
        for (const { x, y, w, h } of written()) {
          for (let t = 0; t <= 1; t += 0.02) {
            const [px, py] = [a + (c - a) * t, b + (d - b) * t]
            if (px > x && px < x + w && py > y && py < y + h) {
              through++
              break
            }
          }
        }
      }
    }
    expect(through).toBe(0)
  })

  it('a folder on this side has its name near it, though a card lies over a corner of the brain', () => {
    start(manyNotes(400), 833, 840)
    around.still = true
    around.walls = [{ x: 555, y: 14, w: 262, h: 235 }, { x: 16, y: 14, w: 340, h: 38 }]
    camera.makeRoom(around.walls, true)
    const long: number[] = []
    for (let k = 0; k < 48; k++) {
      camera.yaw = (k / 48) * Math.PI * 2
      lay()
      for (const line of names.layer.querySelectorAll('path[d]')) {
        const [a, b, c, d] = line.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number) as [number, number, number, number]
        long.push(Math.hypot(c - a, d - b))
      }
    }
    long.sort((a, b) => a - b)
    // The brain is about 530 high. None goes across it, and most are short.
    expect(long.at(-1)!).toBeLessThan(330)
    expect(long[Math.floor(long.length / 2)]!).toBeLessThan(130)
  })

  it('a folder on both halves has its name at the one that is seen', () => {
    start(brainWith(Array.from({ length: 200 }, (_, i) => (i < 190 ? `Work/${i}.md` : `Home/${i}.md`))), 1440, 900)
    around.still = true
    const work = lit.brain!.regions.find(({ name }) => name === 'Work')!
    expect(work.right).toBeDefined()
    const from = (yaw: number) => {
      camera.yaw = yaw
      lay()
      return names.halfOf(work).mark
    }
    // x is above 0 in the left half.
    expect(from(Math.PI / 2)).toBe(work.mark)
    expect(from(-Math.PI / 2)).toBe(work.right!.mark)
    expect(written().find(({ text }) => text === 'Work')).toBeDefined()
    expect(from(Math.PI / 2)).toBe(work.mark)
  })

  it('from far no note says its name, from near many do, but never more than sixty', () => {
    lay(20)
    expect(written().filter(({ kind }) => kind === 'note')).toEqual([])
    camera.zoom = 2.4
    lay(20)
    const some = written().filter(({ kind }) => kind === 'note').length
    expect(some).toBeGreaterThan(8)
    camera.zoom = 6
    lay(20)
    expect(written().filter(({ kind }) => kind === 'note').length).toBeLessThanOrEqual(MOST_NAMES)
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
    expect(notes().length).toBeGreaterThan(8)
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
    camera.face(lit.brain!.at.subarray(hub * 4, hub * 4 + 3), lit.brain!.up.subarray(hub * 4, hub * 4 + 3), 1.8, true)
    lay(30)
    const said = written().filter(({ kind }) => kind === 'note').map(({ text }) => text)
    const part = (all: readonly string[], word: string) => all.filter((text) => text.startsWith(word)).length
    // All that can be seen from here have as good a place, but there are not as many names as notes.
    expect(part(said, 'End')).toBeGreaterThanOrEqual(5)
    expect(part(said, 'End') / ends.length).toBeGreaterThan((part(said, 'Other') / others.length) * 1.5)
  })

  it('what an answer rests on always says its name with its number, from far, from both sides and on a phone', () => {
    const cited = [3, 50, 120, 200, 310].map((at, k) => ({ path: lit.brain!.paths[at]!, number: k + 1 }))
    const said = () => [...names.layer.querySelectorAll<HTMLElement>('.is-source')].filter(({ style }) => Number(style.opacity) > 0.6).map(({ textContent }) => textContent).sort()
    const wanted = ['1Note number 3', '2Note number 50', '3Note number 120', '4Note number 200', '5Note number 310']
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      start(manyNotes(400), width, height)
      around.still = true
      lit.sources(cited)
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
    ['beside another', 1200, 800],
    ['on a phone', 330, 640],
  ])('and none of those names lies on a ring, its own or that of another, where there is room %s', (_, width, height) => {
    start(manyNotes(400), width, height)
    around.still = true
    const spot = (i: number) => names.spot(lit, i, { ...around, eye: camera.look(around.height) })
    let covered = 0
    let near = 0
    let away = 0
    for (let k = 0; k < 24; k++) {
      camera.yaw = (k / 24) * Math.PI * 2
      // One on this side, and the two that are nearest to it in the picture, but not in the same place.
      const one = lit.brain!.paths.findIndex((_, i) => spot(i).front > 0.7)
      const here = spot(one)
      const others = lit.brain!.paths
        .map((_, i) => ({ i, away: Math.hypot(spot(i).x - here.x, spot(i).y - here.y) }))
        .filter(({ away }) => away > 40)
        .sort((a, b) => a.away - b.away)
        .slice(0, 2)
        .map(({ i }) => i)
      const cited = [one, ...others]
      lit.sources(cited.map((i, at) => ({ path: lit.brain!.paths[i]!, number: at + 1 })))
      lay(2)
      const said = written().filter(({ kind }) => kind === 'source')
      expect(said).toHaveLength(3)
      for (const box of said) {
        const own = spot(cited.find((i) => lit.brain!.paths[i]!.endsWith(`/${box.text}.md`))!)
        away = Math.max(away, Math.hypot(Math.max(box.x - own.x, 0, own.x - box.x - box.w), Math.max(box.y - own.y, 0, own.y - box.y - box.h)))
        for (const i of cited) {
          const { x, y } = spot(i)
          near++
          if (covers(box, { x: x - 13, y: y - 13, w: 26, h: 26 })) covered++
        }
      }
    }
    expect(near).toBe(24 * 9)
    expect(covered).toBe(0)
    // It still stands beside its note.
    expect(away).toBeLessThan(45)
  })

  it('and has every number of a note that gets another one, also when it is pointed at', () => {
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
    expect([said('.is-source'), said('.is-loud')]).toEqual([[], ['1, 2Note number 3']])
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

  it('beside a note that something happened to stands who it was', () => {
    lit.happen({ word: 'changed', note: lit.brain!.paths[3]!, at: 0, who: { key: 'x', kind: 'person', name: 'Dewi' } })
    lit.advance(0.3)
    lay(20)
    const [element] = names.layer.querySelectorAll('.is-lately')
    expect(element!.textContent).toBe('DewiNote number 3')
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
    expect(said()).toContain('Dewi')
    expect(said()).toHaveLength(6)
    start(manyNotes(400), 390, 844)
    around.still = true
    happen(3, 'Dewi')
    for (let i = 10; i < 20; i++) happen(i, 'Budi')
    lit.advance(0.3)
    lay()
    expect(said()).toContain('Dewi')
    // There may be no room for all of them.
    expect(said().length).toBeGreaterThan(2)
    expect(said().length).toBeLessThan(5)
  })

  it('and none says its name a second time below that', () => {
    around.still = true
    camera.zoom = 2.4
    lay()
    const [{ text }] = written().filter(({ kind }) => kind === 'note') as unknown as [{ text: string }]
    lit.happen({ word: 'changed', note: lit.brain!.paths.find((path) => path.endsWith(`/${text}.md`))!, at: 0, who: { key: 'x', kind: 'person', name: 'Dewi' } })
    lit.advance(0.3)
    lay()
    expect(written().filter((one) => one.text === text).map(({ kind }) => kind)).toEqual(['lately'])
  })

  it('none has one that is behind the skin, though it is turned to the eye', () => {
    around.still = true
    const shape = testShape()
    let behind = 0
    for (let k = 0; k < 12; k++) {
      camera.yaw = k * 0.52
      camera.zoom = 2.4
      lay()
      const eye = camera.look(900)
      const said = new Set(written().filter(({ kind }) => kind === 'note').map(({ text }) => text))
      lit.brain!.paths.forEach((path, i) => {
        const { x, y, deep, front } = names.spot(lit, i, { ...around, eye })
        if (front < 0.3 || x < 20 || y < 20 || x > 1420 || y > 880) return
        const to = [0, 0, 0]
        for (let q = 0; q < shape.count; q++) {
          project(eye.matrix, shape.at[q * 3]!, shape.at[q * 3 + 1]!, shape.at[q * 3 + 2]!, to)
          // Far before it, and in the line to it.
          if (to[2]! > deep - 0.6 || Math.hypot(to[0]! * 1440 - x, to[1]! * 900 - y) * to[2]! > 0.03 * eye.scale) continue
          behind++
          expect(said, `${path} from ${camera.yaw}`).not.toContain(path.replace(/^.*\/|\.md$/g, ''))
          return
        }
      })
    }
    expect(behind).toBeGreaterThan(20)
  })

  it('from near the folders one is among stand in the corner, without a line, and do not come and go', () => {
    lay(60)
    const kinds = () => new Set(written().map(({ kind }) => kind))
    expect(kinds()).toContain('folder')
    expect(lines().length).toBeGreaterThan(0)
    for (const zoom of [1.8, 2.6, 4, 7]) {
      camera.zoom = zoom
      lay(60)
      expect(lines(), `${zoom} times as near`).toEqual([])
      expect(kinds()).not.toContain('folder')
      const here = written().filter(({ kind }) => kind === 'here')
      expect(here.length).toBeGreaterThan(0)
      expect(here.length).toBeLessThan(5)
      for (const { x, y } of here) {
        expect(x).toBeLessThan(20)
        expect(y).toBeGreaterThan(900 * 0.8)
      }
    }
    // As it turns by itself from near: what stands there changes seldom.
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
    expect(lines().length).toBeGreaterThan(0)
  }, 30_000)

  it('and it is the folder of the notes one sees there', () => {
    around.still = true
    const { paths, region, regions } = lit.brain!
    for (const i of [3, 40, 77]) {
      camera.face(lit.brain!.at.subarray(i * 4, i * 4 + 3), lit.brain!.up.subarray(i * 4, i * 4 + 3), 6, true)
      lay()
      expect(written().filter(({ kind }) => kind === 'here').map(({ text }) => text), paths[i]).toContain(regions[region[i]!]!.name)
    }
  })

  it('nor do they while it is moved a little to and fro where another one begins', () => {
    camera.zoom = 2.6
    lay(60)
    const here = () => [...names.layer.querySelectorAll<HTMLElement>('.is-here')].map(({ dataset }) => dataset.region).sort().join()
    const first = here()
    for (let k = 0; k < 200 && here() === first; k++) {
      camera.yaw += 0.02
      lay(20)
    }
    let last = here()
    expect(last).not.toBe(first)
    let changes = 0
    for (let k = 0; k < 12; k++) {
      camera.yaw += k % 2 === 0 ? -0.04 : 0.04
      lay(60)
      if (here() !== last) changes++
      last = here()
    }
    expect(changes).toBeLessThan(2)
  }, 30_000)

  it('from near not every note is looked at in every frame, but at once when one comes near again', () => {
    start(manyNotes(3000), 1440, 900)
    camera.zoom = 2.6
    lay(5)
    const asked = vi.spyOn(names, 'isHidden')
    lay(60)
    // In a second three or four times, and otherwise only for those that have their name.
    expect(asked.mock.calls.length / 60).toBeLessThan(110)
    camera.zoom = 1
    lay()
    asked.mockClear()
    camera.zoom = 2.6
    lay()
    expect(asked.mock.calls.length).toBeGreaterThan(200)
  })

  /** Both ends of all lines there are. */
  const lines = () => [...names.layer.querySelectorAll('path[d]')].map((path) => path.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number) as [number, number, number, number])

  it('the line of a folder is gone when all of its notes are covered', () => {
    lay(60)
    const wall = { x: 340, y: 120, w: 760, h: 660 }
    const covered = () => lines().filter(([, , x, y]) => x > wall.x && x < wall.x + wall.w && y > wall.y && y < wall.y + wall.h).length
    expect(covered()).toBeGreaterThan(3)
    around.walls = [wall]
    lay(60)
    expect(written().filter(({ kind }) => kind === 'folder').length).toBeGreaterThan(3)
    expect(covered()).toBe(0)
  })

  it('the line of a folder never ends under what lies over the picture', () => {
    around.still = true
    const wall = { x: 836, y: 14, w: 440, h: 460 }
    around.walls = [wall]
    let there = 0
    for (let k = 0; k < 48; k++) {
      camera.yaw = (k / 48) * Math.PI * 2
      lay()
      for (const [, , x, y] of lines()) {
        there++
        expect(x > wall.x && x < wall.x + wall.w && y > wall.y && y < wall.y + wall.h, `side ${k}: ${x}, ${y}`).toBe(false)
      }
    }
    expect(there).toBeGreaterThan(150)
  })

  it('and stays at the same neuron while that can be seen', () => {
    around.walls = [{ x: 836, y: 14, w: 440, h: 460 }]
    let jumps = 0
    let before = new Map<Element, number[]>()
    for (let k = 0; k < 300; k++) {
      camera.yaw += 0.004
      lay()
      // Each folder keeps its own piece of the picture.
      const now = new Map([...names.layer.querySelectorAll('path')].map((path) => [path, path.getAttribute('d')?.match(/-?[\d.]+/g)!.map(Number) ?? []]))
      for (const [path, [, , x, y]] of now) {
        const [, , ox, oy] = before.get(path) ?? []
        if (x !== undefined && ox !== undefined && Math.hypot(x - ox, y! - oy!) > 12) jumps++
      }
      before = now
    }
    expect(jumps).toBeLessThan(6)
  })

  it('a folder on the other side has a line only where that shows the way behind the brain', () => {
    around.still = true
    start(manyNotes(400), 900, 520)
    around.still = true
    for (let k = 0; k < 48; k++) {
      camera.yaw = (k / 48) * Math.PI * 2
      lay()
      const outline = names.outline({ ...around, eye: camera.look(around.height), zoom: camera.zoom })
      for (const [ax, ay, bx, by] of lines()) {
        // A short piece that only points somewhere: it has to end near what it points at.
        if (Math.hypot(ax - bx, ay - by) > 30.5) continue
        const { top, low } = outline.above(bx, 1)
        const away = Math.min(outline.beside(by, false) - bx > 0 ? outline.beside(by, false) - bx : Math.max(0, bx - outline.beside(by, true)), by < top ? top - by : Math.max(0, by - low))
        expect(away, `side ${k}`).toBeLessThan(21)
      }
    }
  })

  it('no line goes through a light or a ring, where there is room for it', () => {
    around.still = true
    const { region, paths } = lit.brain!
    lit.hold(Array.from({ length: 12 }, (_, i) => ({ note: paths[i * 31]!, why: 'suggested' as const, who: null })))
    let through = 0
    let all = 0
    for (let k = 0; k < 48; k++) {
      camera.yaw = (k / 48) * Math.PI * 2
      lay()
      const spots = Array.from({ length: 12 }, (_, i) => ({ r: region[i * 31]!, ...names.spot(lit, i * 31, { ...around, eye: camera.look(around.height) }) }))
      for (const [a, b, c, d] of lines()) {
        all++
        const long = Math.hypot(c - a, d - b) || 1
        if (spots.some(({ x, y }) => {
          const part = Math.max(0, Math.min(1, ((x - a) * (c - a) + (y - b) * (d - b)) / long / long))
          return Math.hypot(a + (c - a) * part - x, b + (d - b) * part - y) < 13 && Math.hypot(c - x, d - y) > 26
        })) through++
      }
    }
    expect(all).toBeGreaterThan(200)
    expect(through).toBe(0)
  })

  it('can be read: the names behind the brain too, and who it was', () => {
    around.still = true
    lay()
    const folders = [...names.layer.querySelectorAll<HTMLElement>('.is-folder')]
    expect(folders.length).toBeGreaterThan(4)
    for (const element of folders) {
      expect(Number(element.style.opacity)).toBeGreaterThanOrEqual(0.8)
      const number = element.lastElementChild as HTMLElement
      expect(parseFloat(number.style.fontSize)).toBeGreaterThanOrEqual(11)
      // It has no colour of its own that would be fainter.
      expect(number.style.color).toBe('')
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
    expect(of('lately').querySelector('bdi')!.textContent).toBe('مذكرة 0')
    expect(of('lately').querySelector<HTMLElement>('small[dir="auto"]')!.textContent).toBe('أحمد')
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
