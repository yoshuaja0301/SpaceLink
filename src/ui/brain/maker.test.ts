/** Who makes the brain, and what comes of asking twice. */
import { describe, expect, it } from 'vitest'

import type { BrainInput } from '../../core/brain/places'
import { startMaker } from './maker'

const of = (...paths: string[]): BrainInput => ({ paths, links: new Uint32Array(0), memory: '' })

describe('the maker', () => {
  it('gives the brain of the notes it was asked for', async () => {
    const maker = startMaker()
    expect((await maker.brain(of('Home.md', 'Work/Plan.md')))?.paths).toEqual(['Home.md', 'Work/Plan.md'])
    maker.stop()
  })

  it('gives nothing for the one before, when it was asked again in the meantime', async () => {
    const maker = startMaker()
    const [before, after] = await Promise.all([maker.brain(of('Home.md')), maker.brain(of('Home.md', 'New.md'))])
    expect(before).toBeNull()
    expect(after?.paths).toHaveLength(2)
    maker.stop()
  })

  it('gives nothing once it was stopped', async () => {
    const maker = startMaker()
    const asked = maker.brain(of('Home.md'))
    maker.stop()
    expect(await asked).toBeNull()
  })

  describe('that cannot make one', () => {
    /** Not even in the page: `brainOf` needs the paths. */
    const bad = { ...of(), paths: null } as unknown as BrainInput

    it('says so, and does not leave the page waiting', async () => {
      const maker = startMaker()
      await expect(maker.brain(bad)).rejects.toThrow()
      maker.stop()
    })

    it('makes the next one all the same, whether it was asked for before or after that', async () => {
      const maker = startMaker()
      const [before, after] = await Promise.all([maker.brain(bad), maker.brain(of('Home.md'))])
      expect(before).toBeNull()
      expect(after?.paths).toEqual(['Home.md'])
      await expect(maker.brain(bad)).rejects.toThrow()
      expect((await maker.brain(of('A.md', 'B.md')))?.paths).toHaveLength(2)
      maker.stop()
    })

    it('says so as well when the worker beside the page stopped at it', async () => {
      const worker = { postMessage: () => {}, terminate: () => {} } as unknown as Worker
      const maker = startMaker(() => worker)
      const asked = maker.brain(bad)
      worker.onerror?.(new ErrorEvent('error', { cancelable: true }))
      await expect(asked).rejects.toThrow()
      expect((await maker.brain(of('Home.md')))?.paths).toEqual(['Home.md'])
      maker.stop()
    })
  })

  it('has one shape for all of them', async () => {
    const maker = startMaker()
    expect(await maker.shape()).toBe(await maker.shape())
    maker.stop()
  })
})
