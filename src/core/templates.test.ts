import { describe, expect, it } from 'vitest'

import { fillTemplate } from './templates'
import { uniqueName, whyNoName } from './uniqueNote'

const NOW = new Date(2026, 1, 3, 4, 5)
const fill = (text: string, extra?: Record<string, string>): string =>
  fillTemplate(text, { title: 'Plan', now: NOW, dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm', ...(extra && { extra }) })

describe('fillTemplate', () => {
  it('fills in the title, the date and the time, as the settings or the template want them', () => {
    expect(fill('# {{title}}\n{{date}} {{time}} {{date:D MMMM YYYY}} {{time:HH}}')).toBe('# Plan\n2026-02-03 04:05 3 February 2026 04')
    expect(fill('{{ title }} {{date:}}')).toBe('Plan 2026-02-03')
  })

  it('leaves what it does not know as it is written', () => {
    for (const text of ['{{status}}', '{{title:x}}', '{{Title}}', '{{}}', '{{ti\ntle}}', '{title}', '{{constructor}}', '{{toString}}']) {
      expect(fill(text)).toBe(text)
    }
  })

  it('does not read what it filled in again, and gives no meaning to a dollar sign', () => {
    expect(fill('{{content}} {{title}}', { content: '{{title}} $& $1' })).toBe('{{title}} $& $1 Plan')
  })

  it('takes a long row of braces in no time', () => {
    const start = performance.now()
    fill('{{ a'.repeat(50_000) + '{{date:'.repeat(50_000) + ' '.repeat(50_000))
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

describe('names of unique notes', () => {
  it('is the minute, or the next one that is free', () => {
    const taken = new Set(['202602030405', '202602030406'])
    expect(uniqueName('YYYYMMDDHHmm', NOW, () => false)).toBe('202602030405')
    expect(uniqueName('YYYYMMDDHHmm', NOW, (name) => taken.has(name))).toBe('202602030407')
  })

  it('gives up after a thousand', () => {
    let asked = 0
    expect(uniqueName('YYYY', NOW, () => (asked += 1) > 0)).toBeNull()
    expect(asked).toBe(1000)
  })

  it('says what is wrong with a format', () => {
    expect(whyNoName('YYYYMMDDHHmm', NOW)).toBeNull()
    expect(whyNoName('YYYY/MM', NOW)).toBe('The name of a note cannot have "/" in it.')
    expect(whyNoName('HH:mm', NOW)).toBe('The name of a note cannot have ":" in it.')
    expect(whyNoName('  ', NOW)).toBe('Write a format, such as YYYYMMDDHHmm.')
    expect(whyNoName('.YYYY', NOW)).toContain('start or end')
  })
})
