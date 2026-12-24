import { datesIn, dayText, isoDay } from './dates'

const found = (text: string): string[] => datesIn(text).map(({ year, month, day, start, end }) => `${year}-${month}-${day} ${text.slice(start, end)}`)

describe('datesIn', () => {
  it('reads dates as they are written in both languages', () => {
    expect(found('2026-12-01, 1 December 2026, 1 Des 2026, 1st of Dec. 2026 and December 1st, 2026')).toEqual([
      '2026-12-1 2026-12-01', '2026-12-1 1 December 2026', '2026-12-1 1 Des 2026', '2026-12-1 1st of Dec. 2026', '2026-12-1 December 1st, 2026',
    ])
    expect(found('17 Agustus 2026 dan 2 Mei 2026')).toEqual(['2026-8-17 17 Agustus 2026', '2026-5-2 2 Mei 2026'])
  })

  it.each([
    '2026', 'December 2026', '1 December', '2026-13-01', '30 Februari 2026', '31 September 2026', '12026-12-01', '2026-12-011',
    '1.5 May 2026', '3 mayor 2026', 'v2026-12-01-3', '01/12/2026',
  ])('finds none in %s', (text) => {
    expect(datesIn(text)).toEqual([])
  })
})

it('names the year only when it is another', () => {
  const today = isoDay('2026-12-23')!
  expect(dayText(isoDay('2026-10-02')!, today)).toBe('2 Oct')
  expect(dayText(isoDay('2025-10-02')!, today)).toBe('2 Oct 2025')
})
