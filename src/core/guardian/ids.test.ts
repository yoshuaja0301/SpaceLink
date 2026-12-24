import { fnv, ID, normal, pairId, ruleId } from './ids'
import pairs from './pair-ids.json'

describe('the ids of pairs', () => {
  // The same file is held against the Rust side: one that differs brings back what was dismissed.
  it.each(pairs)('$why', ({ a, b, id }) => {
    expect(pairId(a, b)).toBe(id)
    expect(pairId(b, a)).toBe(id)
    expect(id).toMatch(ID)
  })

  it('has the sum everybody knows of FNV-1a', () => {
    expect(fnv('')).toBe('cbf29ce484222325')
    expect(fnv('a')).toBe('af63dc4c8601ec8c')
    expect(fnv('foobar')).toBe('85944171f73967e8')
  })

  it('takes a line for what it says', () => {
    expect(normal('- [ ] 2026-10-02 (Claude):  Port:\t8080 ')).toBe('port: 8080')
    expect(normal('Port: 8080 - 9090')).toBe('port: 8080 - 9090')
  })

  it('tells the same words of two rules and two notes apart', () => {
    const ids = [ruleId('past-date', 'x', 'A.md'), ruleId('overdue-box', 'x', 'A.md'), ruleId('past-date', 'x', 'B.md')]
    expect(new Set(ids).size).toBe(3)
    expect(ruleId('past-date', '- X', 'A.md')).toBe(ids[0])
  })
})
