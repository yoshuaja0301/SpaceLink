/** Where the notes and the cells are, and that they stay there. */
import { describe, expect, it, vi } from 'vitest'

import type { NotePath } from '../../types'
import { ARM_SAID, KINDS, LENS, MOST_REGIONS, PIECE, kindOf } from './known'
import { dice } from './numbers'
import { brainOf, sizeOf } from './places'
import type { Brain, BrainInput, Moved, Region } from './places'
import { MEMORY_TONE } from './regions'
import { differenceOf, inputOf, isWithin, vaultOf } from './testing'
import { twigsOf } from './twigs'

// Whole networks are made here, and other tests run beside these.
vi.setConfig({ testTimeout: 30_000 })

const placed = (paths: readonly NotePath[], links: readonly (readonly [NotePath, NotePath])[] = [], memory = ''): Brain => brainOf(inputOf(paths, links, memory))
const nameOf = ({ regions, region, paths }: Brain, path: NotePath): string => regions[region[paths.indexOf(path)]!]!.name
/** So many notes in each of so many folders. */
const folders = (count: number, each: number): NotePath[] => Array.from({ length: count * each }, (_, i) => `Folder ${i % count}/Note ${i}.md`)
/** Where a note is in its cell: away from the body, the reach being 1. */
function inCell({ at, region, regions }: Brain, note: number): number[] {
  const { at: middle, reach } = regions[region[note]!]!
  return middle.map((one, j) => (at[note * 4 + j]! - one) / reach)
}
const far = (one: Region, other: Region): number => Math.hypot(one.at[0] - other.at[0], one.at[1] - other.at[1])

/** What has to be right in every network, whatever is in it. */
function isWhole(brain: Brain, paths: readonly NotePath[]): void {
  const { regions, region, at, own, arms, cords, links, trees, node, box } = brain
  expect(differenceOf(brain.paths, paths)).toBe('')
  const cells = paths.length + regions.length
  expect([region.length, at.length, own.length, node.length, trees.length]).toEqual([paths.length, cells * 4, cells * 4, paths.length, regions.length])
  for (const numbers of [at, own, arms.line, arms.said, cords.line, cords.said, box]) expect(numbers.every(Number.isFinite)).toBe(true)
  expect(regions.reduce((sum, { count }) => sum + count, 0)).toBe(paths.length)
  for (const { count, at: middle, reach, body, tone } of regions) {
    expect(count).toBeGreaterThan(0)
    expect([...middle, reach, body, tone].every(Number.isFinite)).toBe(true)
    expect(body).toBeLessThan(reach * 0.35)
  }
  expect(region.every((one) => one < regions.length)).toBe(true)
  expect(paths.every((_, i) => Math.hypot(...inCell(brain, i)) < 1.15)).toBe(true)
  expect(links.every((one) => one < paths.length)).toBe(true)
  // No cell is over another one.
  for (const one of regions) for (const other of regions) if (one !== other) expect(far(one, other)).toBeGreaterThan(one.reach + other.reach)
}

/** How many of the notes that are in both have another place in their cell. */
function moved(before: Brain, after: Brain): number {
  const was = new Map(before.paths.map((path, i) => [path, inCell(before, i)]))
  return after.paths.filter((path, i) => {
    const old = was.get(path)
    return old && inCell(after, i).some((one, j) => Math.abs(one - old[j]!) > 1e-4)
  }).length
}

describe('every note', () => {
  it.each([1, 8, 20, 30, 40, 60])('has one place of its own, with %i folders', (count) => {
    const paths = folders(count, 12)
    const brain = placed(paths)
    isWhole(brain, paths)
    const places = new Set(paths.map((_, i) => brain.at.subarray(i * 4, i * 4 + 3).join()))
    expect(places.size).toBe(paths.length)
    expect(brain.regions.length).toBeLessThanOrEqual(MOST_REGIONS)
    expect(brain.regions.some(({ name, kind }) => name === 'Other folders' && kind === 'others')).toBe(count > MOST_REGIONS)
  })

  it('is in the cell of its folder, and beside its body', () => {
    const { paths, memory, links } = vaultOf(600)
    const brain = brainOf({ paths, memory, links })
    paths.forEach((path, i) => {
      expect(brain.regions[brain.region[i]!]!.folder).toBe(path.split('/')[0])
      const [x, y] = inCell(brain, i) as [number, number]
      expect(Math.hypot(x, y)).toBeGreaterThan(0.18)
    })
  })

  it('is at an arm that goes to the body', () => {
    const brain = brainOf(vaultOf(600))
    for (let i = 0; i < 600; i += 11) {
      const { at, parent } = brain.trees[brain.region[i]!]!
      const { at: middle } = brain.regions[brain.region[i]!]!
      let k = brain.node[i]!
      for (let j = 0; j < 3; j++) expect(at[k * 3 + j]! + middle[j]!).toBeCloseTo(brain.at[i * 4 + j]!, 5)
      for (let steps = 0; k > 0; k = parent[k]!) if (steps++ > at.length) throw new Error('it goes around')
      expect(k).toBe(0)
    }
  })

  it.each([38, 200])('has a place where %i folders have a few notes each, and one has nearly all', (count) => {
    const paths = [...folders(count, 2), ...Array.from({ length: 3000 }, (_, i) => `All/${i}.md`)]
    const brain = placed(paths)
    isWhole(brain, paths)
    const reaches = brain.regions.map(({ reach }) => reach)
    expect(Math.max(...reaches) / Math.min(...reaches)).toBeLessThanOrEqual(4)
  })

  it('is near the others of its subfolder', () => {
    const inner = ['Plan', 'Old', 'Notes', 'People']
    const paths = Array.from({ length: 200 }, (_, i) => `Work/${inner[i % 4]!}/${i}.md`)
    const brain = placed([...paths, ...folders(5, 20)])
    const mean = (own: boolean): number => {
      let sum = 0
      let count = 0
      for (let i = 0; i < 200; i++) {
        for (let k = i + 1; k < 200; k++) {
          if (((k - i) % 4 === 0) !== own) continue
          const [a, b] = [inCell(brain, i), inCell(brain, k)]
          sum += Math.hypot(...a.map((one, j) => one - b[j]!))
          count++
        }
      }
      return sum / count
    }
    expect(mean(true)).toBeLessThan(mean(false) * 0.8)
  })
})

describe('a note keeps its place in its cell', () => {
  const grown = (count: number, more: number): [Brain, Brain] => {
    const input = vaultOf(count)
    const random = dice(more)
    const names = ['Project', 'Meetings', 'Research', 'Memory', 'Money']
    const added = Array.from({ length: more }, (_, i) => `${names[Math.floor(random() * names.length)]!}/New ${i}.md`)
    return [brainOf(input), brainOf({ ...input, paths: [...input.paths, ...added] })]
  }

  it.each([
    [60, 10, 3],
    [600, 1, 8],
    [600, 10, 20],
    [3000, 1, 4],
    [3000, 10, 14],
    [3000, 50, 60],
    [10_000, 50, 60],
  ])('when to %i notes come %i more: at most %i get another one', (count, more, most) => {
    expect(moved(...grown(count, more))).toBeLessThanOrEqual(most)
  })

  it('when its folder grows: all of them move outward together', () => {
    const paths = folders(6, 20)
    const [before, after] = [placed(paths), placed([...paths, ...Array.from({ length: 60 }, (_, i) => `Folder 2/More ${i}.md`)])]
    const reach = ({ regions }: Brain): number => regions.find(({ name }) => name === 'Folder 2')!.reach
    expect(reach(after)).toBeGreaterThan(reach(before) * 1.2)
    expect(moved(before, after)).toBeLessThanOrEqual(12)
  })

  it('when others go', () => {
    const input = vaultOf(3000)
    const without = input.paths.filter((_, i) => i % 300 !== 7)
    expect(moved(brainOf(input), placed(without, [], 'Memory'))).toBeLessThanOrEqual(20)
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
    expect(b.regions.map(({ name, at }) => [name, at])).toEqual(a.regions.map(({ name, at }) => [name, at]))
    for (const path of paths.slice(0, 50)) expect(nameOf(b, path)).toBe(nameOf(a, path))
  })
})

describe('the cells', () => {
  it('are the folders, and the memory is in the middle', () => {
    const { regions } = brainOf(vaultOf(600))
    expect(regions.map(({ folder }) => folder)).toEqual(['Books', 'Family', 'Meetings', 'Memory', 'Money', 'Project', 'Research', 'Travel'])
    const memory = regions.find(({ kind }) => kind === 'memory')!
    expect(memory).toMatchObject({ name: 'Memory', tone: MEMORY_TONE })
    expect(memory.at.slice(0, 2)).toEqual([0, 0])
    expect(regions.filter(({ tone }) => tone === MEMORY_TONE)).toHaveLength(1)
  })

  it('reach farther the more notes they have, and the body is larger', () => {
    const paths = [3, 30, 300].flatMap((count) => Array.from({ length: count }, (_, i) => `Of ${count}/${i}.md`))
    const { regions } = placed(paths)
    const [few, some, many] = ['Of 3', 'Of 30', 'Of 300'].map((one) => regions.find(({ name }) => name === one)!) as [Region, Region, Region]
    expect(some.reach).toBeGreaterThan(few.reach * 1.2)
    expect(many.reach).toBeGreaterThan(some.reach * 1.2)
    expect(many.body).toBeGreaterThan(few.body)
  })

  it('hardly move when there is one folder more', () => {
    for (const more of [1, 5]) {
      for (let k = 0; k < 8; k++) {
        const input = vaultOf(600)
        const before = brainOf(input)
        const after = brainOf({ ...input, paths: [...input.paths, ...Array.from({ length: more }, (_, i) => `New ${k}/${i}.md`)] })
        const wide = before.box[1] - before.box[0]
        for (const one of before.regions) expect(far(one, after.regions.find(({ key }) => key === one.key)!)).toBeLessThan(wide * 0.1)
      }
    }
  })

  it('beside each other never have the same tone', () => {
    for (const count of [3, 8, 40]) {
      const { regions } = placed(folders(count, 30).concat('Memory/A.md'), [], 'Memory')
      for (const one of regions) for (const other of regions) if (one !== other && far(one, other) < one.reach + other.reach + 0.4) expect(one.tone).not.toBe(other.tone)
    }
  })

  it('have all different tones where there are few of them', () => {
    for (const input of [vaultOf(600), ...[3, 5, 8, 10].map((count) => inputOf(folders(count, 30).concat('Memory/A.md'), [], 'Memory'))]) {
      const regions = brainOf(input).regions.filter(({ kind }) => kind !== 'memory')
      expect(new Set(regions.map(({ tone }) => tone)).size).toBe(regions.length)
    }
  })

  const NAMES = 'Projects,Meetings,Research,Money,Family,Travel,Books,Cooking,Music,Sport,Archive,Garden,Recipes,Work,Ideas,Journal,Health,Films,Games,Shopping,Design,Code,Learning,Quotes,People,Goals,Inbox,Templates,Photos,School'.split(',')
  /** The tones of so many folders with these names. */
  const tonesOf = (names: readonly string[], each = 12): Map<string, number> =>
    new Map(placed(names.flatMap((name) => Array.from({ length: each + (name.length % 5) }, (_, i) => `${name}/${i}.md`)).concat('Memory/A.md'), [], 'Memory').regions.map(({ key, tone }) => [key, tone]))
  const changed = (before: Map<string, number>, after: Map<string, number>): number => [...before].filter(([key, tone]) => after.get(key) !== tone).length

  it('keep their tones when their notes become more, and wherever they stand', () => {
    for (const count of [4, 8, 10]) expect(changed(tonesOf(NAMES.slice(0, count)), tonesOf(NAMES.slice(0, count), 90))).toBe(0)
  })

  it('mostly keep their tones when a folder comes', () => {
    const mean = (count: number): number => {
      const before = tonesOf(NAMES.slice(0, count))
      const comes = NAMES.slice(count).map((name) => changed(before, tonesOf([...NAMES.slice(0, count), name])))
      return comes.reduce((sum, one) => sum + one, 0) / comes.length
    }
    expect(mean(5)).toBeLessThan(0.5)
    expect(mean(8)).toBeLessThan(1)
    expect(mean(12)).toBeLessThan(1.2)
    expect(mean(18)).toBeLessThan(1.5)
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

})

describe('a cell that was moved by hand', () => {
  const input = vaultOf(600)
  const put = (...cells: Moved[]): Brain => brainOf({ ...input, moved: cells })
  const cell = ({ regions }: Brain, name: string): Region => regions.find((one) => one.name === name)!

  it('is where it was put, and the others make room', () => {
    const before = put()
    // Right onto another one.
    const at = [...cell(before, 'Books').at] as Region['at']
    const after = put({ key: 'Travel', at })
    isWhole(after, input.paths)
    at.forEach((one, j) => expect(cell(after, 'Travel').at[j]).toBeCloseTo(one, 5))
    expect(far(cell(before, 'Books'), cell(after, 'Books'))).toBeGreaterThan(0.3)
    expect(moved(before, after)).toBe(0)
    expect(after.regions.map(({ tone }) => tone)).toEqual(before.regions.map(({ tone }) => tone))
  })

  it('may be the memory', () => {
    const after = put({ key: '/memory', at: [2, 1, 0] })
    isWhole(after, input.paths)
    expect(cell(after, 'Memory').at).toEqual([2, 1, 0])
  })

  it('gives way to one that was put there after it', () => {
    const after = put({ key: 'Travel', at: [2, 1, 0] }, { key: 'Money', at: [2.1, 1, 0] })
    isWhole(after, input.paths)
    expect(cell(after, 'Money').at).toEqual([2.1, 1, 0])
  })

  it('is never over another, wherever they are put', () => {
    const random = dice(12)
    const paths = folders(39, 8).concat('Memory/A.md')
    for (let round = 0; round < 12; round++) {
      const cells = Array.from({ length: 1 + Math.floor(random() * 20) }, (): Moved => ({ key: `Folder ${Math.floor(random() * 39)}`, at: [random() * 6 - 3, random() * 4 - 2, random() - 0.5] }))
      isWhole(brainOf({ ...inputOf(paths, [], 'Memory'), moved: cells }), paths)
    }
  })

  it('does not make the others dots by being far away', () => {
    const after = put({ key: 'Travel', at: [900, 40, 7000] })
    expect(after.box[1] - after.box[0]).toBeLessThan(4 * (put().box[1] - put().box[0]))
    isWhole(after, input.paths)
  })

  it('counts for nothing when its folder is gone', () => {
    expect(differenceOf(put({ key: 'Gone', at: [1, 1, 1] }), put())).toBe('')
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
    const never = brainOf(all)
    const kept = brainOf({ paths: seen, links: Uint32Array.from(seenLinks), memory: 'Memory' })
    expect(differenceOf(kept, never)).toBe('')
    // And with it there is something to see, or this would prove nothing.
    expect(brainOf({ paths, links: Uint32Array.from(links), memory: 'Memory' }).at.length).not.toBe(never.at.length)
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
    expect(placed(['A/B.md'], [], 'Memory').regions.map(({ kind }) => kind)).toEqual(['folder'])
  })

  it('a memory inside another folder', () => {
    const brain = placed(['Team/Memory/A.md', 'Team/B.md'], [], 'Team/Memory')
    expect(brain.regions[brain.region[0]!]!.kind).toBe('memory')
    expect(brain.regions[brain.region[1]!]!.name).toBe('Team')
  })
})

describe('links', () => {
  it('are there once, whichever of the two has them, and never to nowhere', () => {
    const input: BrainInput = { paths: ['B.md', 'A.md', 'C.md'], links: Uint32Array.from([0, 1, 1, 0, 0, 1, 2, 2, 1, 2, 7, 0, 0, 99]), memory: '' }
    expect([...brainOf(input).links]).toEqual([1, 0, 1, 2])
  })
})

describe('the size of a note', () => {
  it('grows with its links and is less where there are many notes, but never nothing', () => {
    expect(sizeOf(600, 4)).toBeGreaterThan(sizeOf(600, 0))
    expect(sizeOf(10_000, 4)).toBeLessThan(sizeOf(600, 4))
    expect(sizeOf(100_000, 0)).toBeGreaterThan(0.003)
    expect(sizeOf(600, 5000)).toBe(sizeOf(600, 1000))
  })

  it('is more where there are only a few, and less with each that comes', () => {
    expect(sizeOf(3, 1)).toBeGreaterThan(sizeOf(600, 1) * 1.7)
    for (let i = 1; i < 400; i++) expect(sizeOf(i + 1, 2)).toBeLessThanOrEqual(sizeOf(i, 2))
    expect(sizeOf(3, 1000)).toBeLessThan(0.12)
  })
})

describe('only one folder', () => {
  const vaults = [1, 60, 200, 600, 2000].map((count): [number, Brain] => [count, placed(Array.from({ length: count }, (_, i) => `Notes/${i}.md`))])

  it.each(vaults)('with %i notes is no clump: there is far more room than they take', (_, { regions, region, at }) => {
    const { reach } = regions[0]!
    expect(region.reduce((sum, _one, i) => sum + (at[i * 4 + 3]! / reach) ** 2, 0)).toBeLessThan(0.06)
  })

  it.each(vaults)('with %i notes is inside of what is seen, to the tips of the arms of every note', (_, { paths, at, own, box }) => {
    const longest = Array.from({ length: KINDS }, (_one, kind) => Math.max(...twigsOf(kind, true).flatMap(({ points }) => points.map(([x, y, z]) => Math.hypot(x, y, z)))))
    const [left, right, low, top] = box
    // So far away is the eye that sees all of it, with some room above and below.
    const eye = Math.max(top - low, (right - left) / 1.6) / 0.85 / 2 / LENS
    const outside = paths.filter((_one, i) => {
      const [x, y, z, size] = at.subarray(i * 4, i * 4 + 4) as unknown as [number, number, number, number]
      const larger = 1 / (1 - z / eye)
      const far = size * longest[kindOf(own[i * 4]!)]! * larger
      const [across, up] = [Math.abs(x - (left + right) / 2) * larger, Math.abs(y - (low + top) / 2) * larger]
      return across + far > (right - left) / 2 + 1e-4 || up + far > (top - low) / 2 + 1e-4
    })
    expect(outside).toEqual([])
  })
})

describe('a folder that is far larger than the others', () => {
  it('has arms that are thinner than its body', () => {
    const { regions, arms } = placed([...folders(6, 14), ...Array.from({ length: 2300 }, (_, i) => `Archive/${i}.md`)])
    const large = regions.findIndex(({ name }) => name === 'Archive')
    const { at: middle, body } = regions[large]!
    let thickest = 0
    for (let i = 0; i < arms.count * PIECE; i++) {
      const [x, y, z, thick] = arms.line.subarray(i * 4, i * 4 + 4) as unknown as [number, number, number, number]
      // Beside the body they grow out of it, and are wide there.
      if (arms.said[Math.floor(i / PIECE) * ARM_SAID] === large && Math.hypot(x - middle[0], y - middle[1], z - middle[2]) > body * 3) thickest = Math.max(thickest, thick)
    }
    expect(thickest).toBeLessThan(body * 0.3)
    expect(thickest).toBeGreaterThan(body * 0.1)
  })
})

describe('making it', () => {
  it('takes less than half a second with 10,000 notes, and ends with 30,000 in one folder', () => {
    const input = vaultOf(10_000)
    expect(isWithin(500, () => void brainOf(input))).toBe(true)
    const all = Array.from({ length: 30_000 }, (_, i) => `All/${i}.md`)
    expect(isWithin(3000, () => void placed([...all.slice(0, 29_999), 'B/C.md']))).toBe(true)
  })
})
