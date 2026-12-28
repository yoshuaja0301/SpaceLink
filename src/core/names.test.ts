import { describe, expect, it } from 'vitest'

import { named, otherName } from './names'

describe('the name of somebody else', () => {
  it('is never written like the reader', () => {
    for (const name of ['You', 'User', 'Me', 'the user', 'Human']) {
      expect(named(name, 'ai')).toBe(`${name} (an AI)`)
      expect(named(name, 'person')).toBe(`${name} (another person)`)
      // Only the name is known.
      expect(named(name)).toBe(`${name} (somebody else)`)
    }
  })

  it('also not with a letter nobody sees, in another script, wide, small, in circles, with room or a dot around it', () => {
    const alike = [
      'you', 'YOU ', '\u200bYou', 'Y\u043eu', '\u03a5\u03bfu', 'Yo\u03c5', '\uff39\uff4f\uff55', 'Yo\u00adu', 'Y\u202eou', 'Yo\u0301u', 'Y0u',
      '\u24ce\u24de\u24e4', '\u028f\u1d0f\u1d1c', 'You.', '"You"', 'The  User', 'U\u0455\u0435r', '\u039c\u0435', '\u041c\u0415', '*me*',
    ]
    for (const name of alike) expect(named(name, 'ai')).toMatch(/ \(an AI\)$/)
  })

  it('is left as it is where nobody takes it for the reader, without what turns the words after it around', () => {
    for (const name of ['Young', 'Youssef', 'Yo', 'Ana You', 'Userful', 'Mei', 'Menno', 'Humaira', 'Claude Code', '\u4f60', '', '\u{1f642}']) {
      expect(named(name, 'person')).toBe(name)
    }
    expect(named('a\u202eb\u2066c\u2069', 'ai')).toBe('abc')
    expect(named('Outside SpaceLink', 'outside')).toBe('Outside SpaceLink')
  })

  it('may be that of the reader at another PC, who has no account and signs as User', () => {
    expect(['User', 'user', 'You', 'Budi', ''].map(otherName)).toEqual(['User', 'user (somebody else)', 'You (somebody else)', 'Budi', ''])
  })
})
