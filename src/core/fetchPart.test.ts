import { describe, expect, it, vi } from 'vitest'

import { fetchPart } from './fetchPart'

const PART = { made: 'by hand' }
const fails = (message: string) => async (): Promise<typeof PART> => {
  throw new TypeError(message)
}

describe('fetchPart', () => {
  it('asks once for a part that comes', async () => {
    const from = vi.fn()
    expect(await fetchPart(async () => PART, from)).toBe(PART)
    expect(from).not.toHaveBeenCalled()
  })

  it.each([
    ['Chrome', 'Failed to fetch dynamically imported module: https://notes.example.com:8443/assets/part-B8r_x.js'],
    ['Firefox', 'error loading dynamically imported module: https://notes.example.com:8443/assets/part-B8r_x.js'],
  ])('asks under another address each time, as %s remembers the one that failed', async (_browser, message) => {
    const from = vi.fn(async (_address: string): Promise<unknown> => PART)
    expect(await fetchPart(fails(message), from)).toBe(PART)
    expect(await fetchPart(fails(message), from)).toBe(PART)
    const asked = from.mock.calls.map(([address]) => address)
    for (const address of asked) expect(address).toMatch(/^https:\/\/notes\.example\.com:8443\/assets\/part-B8r_x\.js\?again=\d+$/)
    expect(new Set(asked).size).toBe(2)
  })

  it('fails when nothing says where the part is, and when it does not come from there either', async () => {
    const from = vi.fn(fails('Offline.'))
    await expect(fetchPart(fails('Importing a module script failed.'), from)).rejects.toThrow('Importing a module script failed.')
    expect(from).not.toHaveBeenCalled()
    await expect(fetchPart(fails('Failed to fetch dynamically imported module: http://localhost/part.js'), from)).rejects.toThrow('Offline.')
  })
})
