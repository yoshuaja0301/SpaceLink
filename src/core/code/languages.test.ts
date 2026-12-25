import { describe, expect, it } from 'vitest'

import { languageFor, LANGUAGES } from './languages'

describe('languageFor', () => {
  it('knows a language by its name and by what people write', () => {
    for (const [written, name] of [
      ['ts', 'TypeScript'],
      ['TypeScript', 'TypeScript'],
      ['js', 'JavaScript'],
      ['c++', 'C++'],
      ['c#', 'C#'],
      ['sh', 'Shell'],
      ['bash', 'Shell'],
      ['yml', 'YAML'],
      ['py', 'Python'],
      ['rs', 'Rust'],
      ['scss', 'SCSS'],
      ['ini', 'Properties'],
      ['Dockerfile', 'Dockerfile'],
      ['md', 'Markdown'],
    ] as const) {
      expect(languageFor(written)?.name, written).toBe(name)
    }
  })

  it('takes the first word of a fence, without the marks other programs add', () => {
    expect(languageFor('  ts title="a.ts"')?.name).toBe('TypeScript')
    expect(languageFor('js{1,3-5}')?.name).toBe('JavaScript')
    expect(languageFor('{.python .numberLines}')?.name).toBe('Python')
    expect(languageFor('language-css')?.name).toBe('CSS')
    expect(languageFor('ts:src/a.ts')?.name).toBe('TypeScript')
  })

  it('says null for what it does not know, and never guesses from a part of a word', () => {
    for (const none of ['', '   ', 'mermaid', 'base', 'text', 'plain', 'tsnot', 'constructor', '__proto__', '{}']) {
      expect(languageFor(none), none).toBeNull()
    }
  })

  it('has every other name once', () => {
    const names = LANGUAGES.flatMap((one) => one.alias)
    expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([])
  })

  it('fetches each of them', async () => {
    for (const one of LANGUAGES) {
      const support = await one.load()
      expect(support.language.parser.parse('a').length, one.name).toBe(1)
    }
  }, 60_000)
})
