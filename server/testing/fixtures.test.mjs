// @vitest-environment node
/**
 * The log both servers are held to, looked at by itself: a hash or an id that
 * was mistyped here would be hunted for in the code of either.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { describe, expect, it } from 'vitest'

import { can } from '../access.mjs'

const LOG = fileURLToPath(new URL('./fixtures/history-log/', import.meta.url))
const HISTORY = join(LOG, 'history')
const expected = JSON.parse(readFileSync(join(LOG, 'expected.json'), 'utf8'))
const hashOf = (/** @type {string | Buffer} */ content) => createHash('sha256').update(content).digest('hex')

/** What can be read of the logs, each line with an id as its last one has it. */
function read() {
  /** @type {Map<string, any>} */
  const lines = new Map()
  let unreadable = 0
  for (const name of readdirSync(HISTORY).filter((one) => one.endsWith('.ndjson'))) {
    expect(name).toMatch(/^\d{4}-\d{2}\.[0-9a-f]{8}\.ndjson$/)
    for (const line of readFileSync(join(HISTORY, name), 'utf8').split('\n').filter(Boolean)) {
      try {
        const entry = JSON.parse(line)
        expect(new Date(entry.time).toISOString().slice(0, 7)).toBe(name.slice(0, 7))
        lines.set(entry.id, entry)
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error
        unreadable += 1
      }
    }
  }
  return { lines, unreadable }
}

describe('the history two PCs wrote', () => {
  it('has lines nobody can read among the others', () => {
    expect(read().unreadable).toBe(4)
  })

  it('names every entry by its time', () => {
    for (const { id, time } of read().lines.values()) {
      expect(id).toMatch(/^[0-9a-z]{9}-[0-9a-f]{8}$/)
      expect(parseInt(id.slice(0, 9), 36)).toBe(time)
    }
  })

  it('names every text by its hash', () => {
    const texts = readdirSync(join(HISTORY, 'texts'), { recursive: true, encoding: 'utf8' }).filter((name) =>
      name.endsWith('.gz'),
    )
    expect(texts).toHaveLength(8)
    for (const name of texts) {
      const [folder, file] = name.split(/[\\/]/)
      expect(folder).toBe(file.slice(0, 2))
      expect(hashOf(gunzipSync(readFileSync(join(HISTORY, 'texts', name))))).toBe(file.slice(0, -3))
    }
    const known = JSON.parse(readFileSync(join(HISTORY, `known.${expected.device}.json`), 'utf8'))
    expect(known.files).toEqual(
      Object.fromEntries(Object.entries(expected.files).map(([path, text]) => [path, hashOf(text)])),
    )
  })

  it('holds every entry that is expected of it, and says why of every other', () => {
    const { lines } = read()
    const [all, ...lists] = expected.lists
    expect([...all.ids, ...Object.keys(expected.leftOut)].sort()).toEqual([...lines.keys()].sort())
    expect(all.ids).toEqual([...all.ids].sort().reverse())
    for (const { ids, rules, about } of lists) {
      expect(
        ids.filter((/** @type {string} */ id) => !all.ids.includes(id)),
        about,
      ).toEqual([])
      if (!rules) continue
      expect(ids).toEqual(
        all.ids.filter((/** @type {string} */ id) => {
          const { path, from = path } = lines.get(id)
          return can(rules, 'person', path, 'read') && can(rules, 'person', from, 'read')
        }),
      )
    }
    const { id, ...run } = expected.joined
    expect(lines.get(id)).toMatchObject(run)
    for (const { id: of, side, text, about } of expected.texts) {
      if (text !== null) expect(hashOf(text), about).toBe(lines.get(of)[side])
    }
  })
})
