/** The network made beside the page, and what stands in when that does not work. */
import { describe, expect, it } from 'vitest'

import type { BrainInput } from '../../core/brain/places'
import { startMaker } from './maker'
import { answer, buffersOf } from './worker'
import type { Asked, Told } from './worker'

const of = (...paths: string[]): BrainInput => ({ paths, links: new Uint32Array(0), memory: '' })

/** A worker that answers when it is told to. */
class TestWorker {
  onmessage: ((event: { data: Told }) => void) | null = null
  onerror: ((event: { preventDefault(): void }) => void) | null = null
  onmessageerror: (() => void) | null = null
  asked: Asked[] = []
  ended = false
  private readonly hear = answer((data) => this.onmessage?.({ data }))
  postMessage(asked: Asked): void {
    this.asked.push(asked)
  }
  terminate(): void {
    this.ended = true
  }
  /** Answers what was asked for first. */
  work(): void {
    this.hear(this.asked.shift()!)
  }
  break(): void {
    this.onerror?.({ preventDefault: () => {} })
  }
}
const start = () => {
  const worker = new TestWorker()
  return { worker, maker: startMaker(() => worker as unknown as Worker) }
}

it('hands over every list of numbers once, and nothing else', () => {
  const list = new Float32Array(8)
  const found = buffersOf({ a: list, b: { c: list.subarray(2), d: [new Uint8Array(3)], e: ['x', 'y'], f: 4, g: null } })
  expect(found).toHaveLength(2)
  expect(found).toContain(list.buffer)
})

it('hands over all of a network, and leaves the links with whoever asked for it', () => {
  const asked: Asked = { paths: ['Work/A.md', 'Home/B.md'], links: Uint32Array.of(0, 1), memory: '' }
  let handed: ArrayBuffer[] = []
  let brain: Told['brain'] | null = null
  answer((told, hand) => ([brain, handed] = [told.brain, hand]))(asked)
  const { at, own, region, node, trees, arms, cords } = brain!
  for (const list of [at, own, region, node, arms.line, arms.said, cords.line, cords.said, ...trees.flatMap((tree) => [tree.at, tree.parent])]) expect(handed).toContain(list.buffer)
  expect(handed).not.toContain(asked.links.buffer)
})

describe('the maker with a worker', () => {
  it('asks for one network at a time, and of those that wait only for the last', async () => {
    const { worker, maker } = start()
    const all = [maker.brain(of('A.md')), maker.brain(of('B.md')), maker.brain(of('C.md'))]
    expect(worker.asked).toHaveLength(1)
    worker.work()
    expect(worker.asked).toHaveLength(1)
    worker.work()
    const [a, b, c] = await Promise.all(all)
    expect([a, b]).toEqual([null, null])
    expect(c!.paths).toEqual(['C.md'])
    maker.stop()
    expect(worker.ended).toBe(true)
  })

  it('makes it in the page when the worker breaks, before it began or on its way', async () => {
    const { worker, maker } = start()
    const asked = maker.brain(of('A.md'))
    worker.break()
    expect((await asked)!.paths).toEqual(['A.md'])
    expect((await maker.brain(of('B.md')))!.paths).toEqual(['B.md'])
    expect(worker.ended).toBe(true)
  })

  it('makes it in the page where no worker starts at all', async () => {
    const maker = startMaker(() => {
      throw new Error('not allowed here')
    })
    expect((await maker.brain(of('A.md')))!.paths).toEqual(['A.md'])
    maker.stop()
  })

  it('answers nobody after it was stopped', async () => {
    const { worker, maker } = start()
    const asked = maker.brain(of('A.md'))
    maker.stop()
    expect(await asked).toBeNull()
    worker.work()
    expect(await maker.brain(of('B.md'))).toBeNull()
  })
})
