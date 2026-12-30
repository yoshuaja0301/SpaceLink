import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { inert, inertWithCode } from './inert'

interface Case {
  line: string
  is: string
}
const { lines, saved } = JSON.parse(readFileSync(join(process.cwd(), 'server/testing/fixtures/inert-cases.json'), 'utf8')) as Record<'lines' | 'saved', Case[]>

describe('words nobody here wrote', () => {
  it('are shown and do nothing', () => {
    expect(lines.length).toBeGreaterThan(800)
    expect(lines.flatMap(({ line, is }) => (inert(line) === is ? [] : [{ line, is, but: inert(line) }]))).toEqual([])
  })

  it('have their addresses as code in a note', () => {
    expect(saved.length).toBeGreaterThan(100)
    expect(saved.flatMap(({ line, is }) => (inertWithCode(line) === is ? [] : [{ line, is, but: inertWithCode(line) }]))).toEqual([])
  })

  it('are one line, whatever came', () => {
    for (const line of ['a\n\n# b', 'a\r\n---\r\nb', 'a\u2028- [ ] b', ' \t ', '']) {
      expect(inert(line)).not.toMatch(/[\r\n\u2028\u2029]/)
      expect(inertWithCode(line)).not.toMatch(/[\r\n\u2028\u2029]/)
    }
  })

  it('take no longer when they are made to', () => {
    const start = performance.now()
    for (const sign of ['`', '_', '#', '//', 'http://a', '(', 'http://a.b/(', '[[', 'a@', '$', '&#', 'mailto:', 'http://a_', 'a.b@c.']) {
      inert(sign.repeat(20_000 / sign.length))
      inertWithCode(sign.repeat(20_000 / sign.length))
    }
    // Quadratic, any one of them would take longer than all may.
    expect(performance.now() - start).toBeLessThan(3_000)
  })
})
