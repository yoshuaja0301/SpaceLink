/**
 * Where links lead, by `link-cases.json`: the same cases that the AI memory and
 * the importer run. And random vaults, for a look at all of them at once:
 * `LINK_CASES=<file>` writes such cases, which the others read from there.
 */
import { writeFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { makeNote } from '../../state/store'
import type { NotePath } from '../../types'
import { buildIndex, leadOf } from './index'
import cases from './link-cases.json'
import { joinFrom, wayTo } from './paths'

const isNote = (path: string): boolean => /\.md$/i.test(path)

function open(files: Record<string, readonly string[]>) {
  const paths = Object.keys(files)
  const notes = new Map(
    paths.filter(isNote).map((path) => [path, makeNote(path, files[path]!.length > 0 ? `---\naliases: ${JSON.stringify(files[path])}\n---\n` : '', 0)]),
  )
  const index = buildIndex(notes)
  const others = paths.filter((path) => !isNote(path)).map((path) => ({ path }))
  return (target: string, from: NotePath, wanted: string): NotePath | null => leadOf(target, from, index, others, wanted === 'picture')
}

describe('link-cases.json', () => {
  const lead = open(cases.files)
  it.each(cases.links as [string, string, string, string | null][])('%s in %s, for %s, leads to %s', (target, from, wanted, to) => {
    expect(lead(target, from, wanted)).toBe(to)
  })
})

let seed = 7
const below = (count: number): number => {
  seed = (seed * 48271) % 2147483647
  return seed % count
}
const pick = <T,>(from: readonly T[]): T => from[below(from.length)]!

const FOLDERS = ['', '', 'A', 'B', 'A/B', 'A/B/C', 'Bä']
const NAMES = ['Plan.md', 'Weekly.md', 'v1.2.md', 'x.png', 'y.png', 'Paper.pdf', 'Paper.pdf.md', 'plan b.md', 'C# x.pdf', 'data']
const UPS = ['', './', '../', '../../', '/', 'A/../', './B/../', '../A/', '.\\']

/** Links as people and programs write them, right ones and wrong ones, in a vault full of namesakes. */
function vault() {
  const files = Object.fromEntries(
    Array.from({ length: 4 + below(14) }, () => [[pick(FOLDERS), pick(NAMES)].filter(Boolean).join('/'), [] as string[]]),
  )
  const paths = Object.keys(files)
  for (const path of paths) if (isNote(path) && below(5) === 0) files[path] = [pick(['Slip', 'Plan', 'A/Slip', 'Weekly'])]
  const lead = open(files)
  const links = Array.from({ length: 25 }, () => {
    const from = [pick(FOLDERS), 'Hub.md'].filter(Boolean).join('/')
    const to = pick(paths)
    const said = pick([to, to.replace(/\.md$/, ''), to.slice(to.lastIndexOf('/') + 1), wayTo(to, from.slice(0, -7)), wayTo(to.replace(/\.md$/, ''), from.slice(0, -7)), 'Slip'])
    const target = `${pick([...Array<string>(8).fill(''), ...UPS])}${said}${pick(['', '', '', '#Part', '|words'])}`
    const wanted = pick(['any', 'any', 'picture'])
    return [target, from, wanted, lead(target, from, wanted)] as const
  })
  return { files, links }
}

describe('a relative link in any vault', () => {
  it('leads to the file at its place, and nowhere when that is outside', () => {
    const vaults = Array.from({ length: process.env.LINK_CASES ? 4000 : 400 }, vault)
    let [there, outside] = [0, 0]
    for (const { files, links } of vaults) {
      for (const [target, from, wanted, to] of links) {
        const path = target.split(/[#|]/)[0]!.replaceAll('\\', '/')
        if (path.startsWith('/') || !/(?:^|\/)\.\.?\//.test(path) || target.includes('C#')) continue
        const place = joinFrom(from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '', path)
        const found = place === null ? [] : (wanted === 'picture' ? [place] : [place, `${place}.md`]).filter((one) => Object.hasOwn(files, one))
        if (place === null) outside += 1
        if (found.length > 0) there += 1
        if (place === null) expect({ files, target, from, to }).toMatchObject({ to: null })
        else if (found.length > 0) expect(found, JSON.stringify({ files, target, from, to })).toContain(to)
      }
    }
    expect(there).toBeGreaterThan(500)
    expect(outside).toBeGreaterThan(100)
    if (process.env.LINK_CASES) writeFileSync(process.env.LINK_CASES, JSON.stringify(vaults))
  })
})
