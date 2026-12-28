/** Where the notes are, and that they stay there. */
import { describe, expect, it, vi } from 'vitest'

import type { NotePath } from '../../types'
import { dice } from './numbers'
import { NO_REGION, PART } from './known'
import { brainOf, sizeOf } from './places'
import type { Brain, BrainInput } from './places'
import { TONES } from './regions'
import { fromBrain } from './skull'
import { differenceOf, inputOf, testShape, vaultOf } from './testing'

// Whole brains are made here, and other tests run beside these.
vi.setConfig({ testTimeout: 30_000 })

const shape = testShape()
const placed = (paths: readonly NotePath[], links: readonly (readonly [NotePath, NotePath])[] = [], memory = ''): Brain => brainOf(shape, inputOf(paths, links, memory))
const placeOf = ({ paths, at }: Brain, path: NotePath): number[] => {
  const i = paths.indexOf(path)
  return [...at.subarray(i * 4, i * 4 + 3)]
}
const nameOf = ({ regions, region, paths }: Brain, path: NotePath): string => regions[region[paths.indexOf(path)]!]!.name
/** So many notes in each of so many folders. */
const folders = (count: number, each: number): NotePath[] => Array.from({ length: count * each }, (_, i) => `Folder ${i % count}/Note ${i}.md`)

/** What has to be right in every brain, whatever is in it. */
function isWhole(brain: Brain, paths: readonly NotePath[]): void {
  const { regions, region, at, up, skin, fibres, bundles, many, links } = brain
  expect(differenceOf(brain.paths, paths)).toBe('')
  expect([region.length, at.length, up.length, skin.length]).toEqual([paths.length, paths.length * 4, paths.length * 4, shape.count])
  for (const numbers of [at, up, fibres.data, fibres.ways, bundles.data, bundles.ways]) expect(numbers.every(Number.isFinite)).toBe(true)
  expect(regions.reduce((sum, { count }) => sum + count, 0)).toBe(paths.length)
  for (const { count, middle, mark, up: out, tone } of regions) {
    expect(count).toBeGreaterThan(0)
    expect([...middle, ...mark, ...out, tone].every(Number.isFinite)).toBe(true)
  }
  expect(region.every((one) => one < regions.length)).toBe(true)
  expect(skin.every((one) => one === NO_REGION || one < regions.length)).toBe(true)
  // The little brain may be lower than it is on the skin.
  const { little } = brain
  expect(paths.every((_, i) => Math.min(...[0, 1].map((k) => fromBrain(at[i * 4]!, at[i * 4 + 1]! - k * little[1], at[i * 4 + 2]! - k * little[2]))) < 0.05)).toBe(true)
  expect(links.every((one) => one < paths.length)).toBe(true)
  expect(many.length).toBe(bundles.ends.length / 2)
}

/** How many of the notes that are in both have moved. */
function moved(before: Brain, after: Brain): number {
  const was = new Map(before.paths.map((path, i) => [path, before.at.subarray(i * 4, i * 4 + 3)]))
  let count = 0
  after.paths.forEach((path, i) => {
    const old = was.get(path)
    if (old && old.some((one, j) => Math.abs(one - after.at[i * 4 + j]!) > 1e-6)) count++
  })
  return count
}

describe('every note', () => {
  it.each([1, 8, 20, 30, 40, 60])('has one place of its own, with %i folders', (count) => {
    const paths = folders(count, 12)
    const brain = placed(paths)
    isWhole(brain, paths)
    const places = new Set(paths.map((_, i) => brain.at.subarray(i * 4, i * 4 + 3).join()))
    expect(places.size).toBe(paths.length)
    expect(brain.regions.length).toBeLessThanOrEqual(40)
    expect(brain.regions.some(({ name }) => name === 'Other folders')).toBe(count > 40)
  })

  it('stands in the region of its folder', () => {
    const { input, brain } = { input: vaultOf(600), brain: brainOf(shape, vaultOf(600)) }
    const near = (i: number): number => {
      let best = -1
      let least = Infinity
      for (let k = 0; k < shape.count; k++) {
        const far = [0, 1, 2].reduce((sum, j) => sum + (shape.at[k * 3 + j]! - brain.at[i * 4 + j]!) ** 2, 0)
        if (far < least) [least, best] = [far, k]
      }
      return best
    }
    let wrong = 0
    for (let i = 0; i < 600; i += 7) {
      expect(brain.regions[brain.region[i]!]!.folder).toBe(input.paths[i]!.split('/')[0])
      if (brain.skin[near(i)] !== brain.region[i]) wrong++
    }
    // A spot in the middle between two points of the skin may have the other region's nearer.
    expect(wrong).toBeLessThan(5)
  })

  it('stands on a crown and not in a valley', () => {
    const brain = brainOf(shape, vaultOf(600))
    expect(Math.max(...Array.from({ length: 600 }, (_, i) => fromBrain(brain.at[i * 4]!, brain.at[i * 4 + 1]!, brain.at[i * 4 + 2]!)))).toBeLessThan(0.022)
  })

  it('has the way out from there, of length 1', () => {
    const { up } = brainOf(shape, vaultOf(300))
    for (let i = 0; i < 300; i++) {
      expect(Math.hypot(up[i * 4]!, up[i * 4 + 1]!, up[i * 4 + 2]!)).toBeCloseTo(1, 4)
      expect(up[i * 4 + 3]).toBeGreaterThanOrEqual(0)
      expect(up[i * 4 + 3]).toBeLessThan(1)
    }
  })

  it.each([38, 200])('has a place in its own region where %i folders have a few notes each, and one has nearly all', (count) => {
    const paths = [...folders(count, 2), ...Array.from({ length: 3000 }, (_, i) => `All/${i}.md`)]
    const brain = placed(paths)
    isWhole(brain, paths)
    // The smallest have no crown of their own, and are given some near by.
    brain.regions.forEach(({ mark, count: many }, index) => {
      if (many > 100) return
      for (let i = 0; i < paths.length; i++) if (brain.region[i] === index) expect(Math.hypot(...mark.map((one, j) => one - brain.at[i * 4 + j]!))).toBeLessThan(0.35)
    })
  })

  it('has a place even where there are more notes than places', () => {
    const paths = Array.from({ length: 13_000 }, (_, i) => `Memory/${i}.md`)
    const brain = placed(paths, [], 'Memory')
    isWhole(brain, paths)
    expect(new Set(paths.map((_, i) => brain.at.subarray(i * 4, i * 4 + 3).join())).size).toBe(paths.length)
  })
})

describe('a note keeps its place', () => {
  const grown = (count: number, more: number, folder?: string): [Brain, Brain] => {
    const input = vaultOf(count)
    const random = dice(more)
    const names = ['Project', 'Meetings', 'Research', 'Memory', 'Money']
    const added = Array.from({ length: more }, (_, i) => `${folder ?? names[Math.floor(random() * names.length)]!}/New ${i}.md`)
    return [brainOf(shape, input), brainOf(shape, { ...input, paths: [...input.paths, ...added] })]
  }

  it.each([
    [600, 1, 3],
    [3000, 1, 3],
    [3000, 10, 10],
    [3000, 50, 30],
    [10_000, 50, 40],
  ])('when to %i notes come %i more: at most %i move', (count, more, most) => {
    expect(moved(...grown(count, more))).toBeLessThanOrEqual(most)
  })

  it('when others go', () => {
    const input = vaultOf(3000)
    const without = input.paths.filter((_, i) => i % 300 !== 7)
    expect(moved(brainOf(shape, input), placed(without, [], 'Memory'))).toBeLessThanOrEqual(10)
  })

  it('when its links change: only its size does', () => {
    const paths = folders(4, 40)
    const [before, after] = [placed(paths), placed(paths, [[paths[0]!, paths[5]!], [paths[0]!, paths[9]!]])]
    expect(moved(before, after)).toBe(0)
    expect(after.at[3]).toBeGreaterThan(before.at[3]!)
    expect(after.at[7]).toBe(before.at[7])
  })

  it('in whatever order the notes are given', () => {
    const { paths } = vaultOf(800)
    const random = dice(4)
    const other = paths.map((path) => [random(), path] as const).sort((a, b) => a[0] - b[0]).map(([, path]) => path)
    const [a, b] = [placed(paths, [], 'Memory'), placed(other, [], 'Memory')]
    expect(moved(a, b)).toBe(0)
    expect(b.regions.map(({ name }) => name).sort()).toEqual(a.regions.map(({ name }) => name).sort())
    for (const path of paths.slice(0, 50)) expect(nameOf(b, path)).toBe(nameOf(a, path))
  })
})

describe('what one may not see', () => {
  it('leaves no trace: the same bytes as in a vault that never had it', () => {
    const all = vaultOf(900)
    const hidden = Array.from({ length: 300 }, (_, i) => `Private/Secret ${i}.md`)
    // What a reader without the right to `Private` is given: its notes are gone, and the links to them.
    const paths = [...all.paths.slice(0, 200), ...hidden, ...all.paths.slice(200)]
    const seen = paths.filter((path) => !path.startsWith('Private/'))
    const place = new Map(paths.map((path, i) => [path, i]))
    const links: number[] = []
    for (let i = 0; i < all.links.length; i += 2) {
      links.push(place.get(all.paths[all.links[i]!]!)!, place.get(all.paths[all.links[i + 1]!]!)!)
      if (i % 5 === 0) links.push(place.get(hidden[i % 300]!)!, place.get(all.paths[all.links[i]!]!)!)
    }
    const at = new Map(seen.map((path, i) => [path, i]))
    const seenLinks: number[] = []
    for (let i = 0; i < links.length; i += 2) {
      const [a, b] = [at.get(paths[links[i]!]!), at.get(paths[links[i + 1]!]!)]
      if (a !== undefined && b !== undefined) seenLinks.push(a, b)
    }
    const never = brainOf(shape, all)
    const kept = brainOf(shape, { paths: seen, links: Uint32Array.from(seenLinks), memory: 'Memory' })
    expect(differenceOf(kept, never)).toBe('')
    // And with it there is something to see, or this would prove nothing.
    expect(brainOf(shape, { paths, links: Uint32Array.from(links), memory: 'Memory' }).at.length).not.toBe(never.at.length)
  })
})

describe('the regions', () => {
  it('are the folders, the memory the little brain', () => {
    const { regions, skin } = brainOf(shape, vaultOf(600))
    expect(regions.map(({ folder }) => folder).sort()).toEqual(['Books', 'Family', 'Meetings', 'Memory', 'Money', 'Project', 'Research', 'Travel'])
    const memory = regions.findIndex(({ side }) => side === 'memory')
    expect(regions[memory]!.name).toBe('Memory')
    expect(shape.part.every((part, i) => (part === PART.little) === (skin[i] === memory))).toBe(true)
    expect(shape.part.every((part, i) => (part === PART.stem) === (skin[i] === NO_REGION))).toBe(true)
  })

  it('have as much of the skin as they have notes, more or less', () => {
    const { regions, skin } = brainOf(shape, vaultOf(3000))
    const halves = regions.filter(({ side }) => side !== 'memory')
    const notes = halves.reduce((sum, { count }) => sum + count, 0)
    for (const one of halves) {
      const own = skin.reduce((sum, region) => sum + (regions[region] === one ? 1 : 0), 0) / (2 * shape.half)
      expect(own / (one.count / notes)).toBeGreaterThan(0.5)
      expect(own / (one.count / notes)).toBeLessThan(2)
    }
  })

  it('beside each other never have the same tone', () => {
    for (const count of [3, 8, 40]) {
      const { regions, skin } = placed(folders(count, 30).concat('Memory/A.md'), [], 'Memory')
      const beside = new Set<string>()
      const corners = shape.levels.at(-1)!
      for (let i = 0; i < corners.length; i += 3) {
        const [a, b] = [skin[corners[i]!]!, skin[corners[i + 1]!]!]
        if (a !== b) beside.add(`${a} ${b}`)
      }
      expect(beside.size).toBeGreaterThan(0)
      for (const pair of beside) {
        const [a, b] = pair.split(' ').map((one) => regions[Number(one)]!.tone)
        expect(a).not.toBe(b)
      }
    }
  })

  it('beside each other do not even have nearly the same tone, where there are few', () => {
    const vaults = [vaultOf(600), ...[3, 5, 8].map((count) => inputOf(folders(count, 30).concat('Memory/A.md'), [], 'Memory'))]
    for (const { regions, skin } of vaults.map((input) => brainOf(shape, input))) {
      const corners = shape.levels.at(-1)!
      for (let i = 0; i < corners.length; i += 3) {
        const [a, b] = [skin[corners[i]!]!, skin[corners[i + 1]!]!]
        if (a === b || a === NO_REGION || b === NO_REGION) continue
        const apart = Math.abs(regions[a]!.tone - regions[b]!.tone)
        if (Math.min(apart, TONES - apart) < 2) throw new Error(`${regions[a]!.name} and ${regions[b]!.name} have tones ${regions[a]!.tone} and ${regions[b]!.tone}`)
      }
    }
  })

  it('never have the same name', () => {
    const names = (paths: NotePath[], memory = ''): string[] => placed(paths, [], memory).regions.map(({ name }) => name)
    expect(names(['Memory/A.md', 'AI/Memory/B.md', 'AI/C.md'], 'AI/Memory')).toEqual(['AI', 'AI/Memory', 'Memory'])
    // Where it is the only one, the last part of its name is enough.
    expect(names(['AI/Memory/B.md', 'AI/C.md'], 'AI/Memory')).toEqual(['AI', 'Memory'])
    const loose = names(['Not in a folder/A.md', 'B.md'])
    expect(new Set(loose).size).toBe(2)
    expect(loose.at(-1)).toBe('Not in a folder')
    expect(new Set(names([...folders(60, 1), ...folders(2, 90).map((path) => path.replace(/^Folder \d/, 'Other folders'))])).size).toBe(40)
  })

  it('stay inside the brain with their middles, and end on the skin with their marks', () => {
    for (const { middle, mark, right } of placed(folders(20, 10)).regions)
      for (const one of [{ middle, mark }, ...(right ? [right] : [])]) {
        expect(fromBrain(...one.middle)).toBeLessThan(0)
        expect(Math.abs(fromBrain(...one.mark))).toBeLessThan(0.03)
      }
  })

  it('are of both halves when one folder has nearly all notes', () => {
    const brain = placed([...Array.from({ length: 400 }, (_, i) => `All/${i}.md`), 'One/A.md', 'Two/B.md'])
    const all = brain.regions.find(({ name }) => name === 'All')!
    expect(all.side).toBe('left')
    expect(all.right!.mark[0]).toBeLessThan(0)
    expect(all.mark[0]).toBeGreaterThan(0)
    const left = brain.at.filter((_, i) => i % 4 === 0 && brain.regions[brain.region[i >> 2]!] === all).filter((x) => x > 0).length
    expect(left).toBeGreaterThan(120)
    expect(left).toBeLessThan(280)
  })
})

describe('vaults of every kind', () => {
  it.each<[string, NotePath[], string[]]>([
    ['no notes at all', [], []],
    ['one note', ['Home.md'], ['Not in a folder']],
    ['notes without folders', ['A.md', 'B.md', 'C.md'], ['Not in a folder']],
    ['folders in folders', ['A/B/C/D.md', 'A/E.md'], ['A']],
    ['a very long name', [`${'long '.repeat(400)}/${'name '.repeat(400)}.md`], ['long '.repeat(400)]],
    ['names in every script', ['会議/議事録.md', 'اجتماعات/ملاحظات.md', 'Встречи/Заметка.md', 'बैठक/नोट.md', '👩‍🚀/🚀.md', 'Café/é.md'], ['Café', 'Встречи', 'اجتماعات', 'बैठक', '会議', '👩‍🚀']],
    ['names that programs stumble over', ['constructor/__proto__.md', '__proto__/toString.md', '\ud800/x.md'], ['__proto__', 'constructor', '\ud800']],
  ])('%s', (_, paths, names) => {
    const brain = placed(paths, paths.length > 1 ? [[paths[0]!, paths[1]!]] : [])
    isWhole(brain, paths)
    expect(brain.regions.map(({ name }) => name).sort()).toEqual(names.sort())
  })

  it('only a memory, and a memory that is not there', () => {
    isWhole(placed(['Memory/A.md', 'Memory/B.md'], [['Memory/A.md', 'Memory/B.md']], 'Memory'), ['Memory/A.md', 'Memory/B.md'])
    expect(placed(['A/B.md'], [], 'Memory').regions.map(({ side }) => side)).not.toContain('memory')
  })

  it('a memory inside another folder', () => {
    const brain = placed(['Team/Memory/A.md', 'Team/B.md'], [], 'Team/Memory')
    expect(brain.regions[brain.region[0]!]!.side).toBe('memory')
    expect(brain.regions[brain.region[1]!]!.name).toBe('Team')
  })
})

describe('links', () => {
  it('are there once, whichever of the two has them, and never to nowhere', () => {
    const input: BrainInput = { paths: ['B.md', 'A.md', 'C.md'], links: Uint32Array.from([0, 1, 1, 0, 0, 1, 2, 2, 1, 2, 7, 0, 0, 99]), memory: '' }
    expect([...brainOf(shape, input).links]).toEqual([1, 0, 1, 2])
  })
})

describe('a small vault', () => {
  it('has a smaller brain with shallower folds, and a full one from thirty notes on', () => {
    const sizes = [0, 1, 5, 12, 20, 29, 30, 200].map((count) => placed(folders(3, 100).slice(0, count)))
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i]!.grow).toBeGreaterThanOrEqual(sizes[i - 1]!.grow)
      expect(sizes[i]!.folded).toBeGreaterThanOrEqual(sizes[i - 1]!.folded)
    }
    expect(sizes[0]!.grow).toBeCloseTo(0.52)
    expect(sizes.at(-2)).toMatchObject({ grow: 1, folded: 1 })
    expect(sizes.at(-2)!.little.every((one) => Math.abs(one) === 0)).toBe(true)
  })

  it('has its little brain lower, with all that is in it', () => {
    const paths = ['Memory/A.md', 'Memory/B.md', 'Work/C.md']
    const small = placed(paths, [['Memory/A.md', 'Work/C.md'], ['Memory/A.md', 'Memory/B.md']], 'Memory')
    const full = placed([...paths, ...folders(1, 60)], [], 'Memory')
    expect(small.little[1]).toBeLessThan(-0.1)
    for (const path of paths.slice(0, 2)) placeOf(small, path).forEach((one, j) => expect(one).toBeCloseTo(placeOf(full, path)[j]! + small.little[j]!, 5))
    const memory = (brain: Brain): Brain['regions'][number] => brain.regions.find(({ side }) => side === 'memory')!
    expect(memory(small).mark[1]).toBeCloseTo(memory(full).mark[1] + small.little[1], 5)
    // Twice the same: nothing that is shared was moved.
    expect(placed(paths, [], 'Memory').regions).toEqual(placed(paths, [], 'Memory').regions)
  })
})

describe('the size of a note', () => {
  it('grows with its links and is less where there are many notes, but never nothing', () => {
    expect(sizeOf(600, 4)).toBeGreaterThan(sizeOf(600, 0))
    expect(sizeOf(10_000, 4)).toBeLessThan(sizeOf(600, 4))
    expect(sizeOf(100_000, 0)).toBeGreaterThan(0.004)
    expect(sizeOf(600, 5000)).toBe(sizeOf(600, 1000))
  })

  it('is much more where there are only a few, and less with each that comes', () => {
    expect(sizeOf(3, 1)).toBeGreaterThan(sizeOf(100, 1) * 1.8)
    for (let i = 1; i < 400; i++) expect(sizeOf(i + 1, 2)).toBeLessThanOrEqual(sizeOf(i, 2))
    expect(sizeOf(3, 1000)).toBeLessThan(0.12)
  })
})
