/** A formula cut into its words. */
import { PatternError, patternOf } from './regexp'

export interface Token {
  k: 'number' | 'string' | 'regexp' | 'name' | 'sign' | 'end'
  /** The name or the sign, the text of a string, the source of a pattern. */
  text: string
  number?: number
  flags?: string
  from: number
  to: number
}

/** Why a formula cannot be read, as a sentence. */
export class ReadError {
  constructor(readonly message: string) {}
}

export const MAX_SOURCE = 10_000

const SPACE = /\s+/y
const NUMBER = /(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y
const NAME = /[\p{L}_$][\p{L}\p{M}\p{N}_$]*/uy
const SIGN = /&&|\|\||==|!=|>=|<=|[-+*/%<>!().,:[\]{}]/y

const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }

function match(shape: RegExp, source: string, at: number): string | null {
  shape.lastIndex = at
  return shape.exec(source)?.[0] ?? null
}

export function tokensOf(source: string): Token[] {
  if (source.length > MAX_SOURCE) {
    throw new ReadError(`This formula is too long. It may have up to ${MAX_SOURCE.toLocaleString('en-US')} characters.`)
  }
  const tokens: Token[] = []
  let at = 0
  while (at < source.length) {
    const space = match(SPACE, source, at)
    if (space !== null) {
      at += space.length
      continue
    }
    const token = readToken(source, at, tokens[tokens.length - 1])
    tokens.push(token)
    at = token.to
  }
  tokens.push({ k: 'end', text: '', from: at, to: at })
  return tokens
}

/** After one of these a `/` divides; anywhere else a value is expected, and it begins a pattern. */
const endsValue = (token: Token | undefined): boolean =>
  token !== undefined && (token.k !== 'sign' || token.text === ')' || token.text === ']' || token.text === '}')

function readToken(source: string, at: number, before: Token | undefined): Token {
  const char = source[at]!
  if (char === '"' || char === "'") return readString(source, at)
  if (char === '/' && !endsValue(before)) return readPattern(source, at)
  // In `a.0` the point belongs to `a`.
  const number = endsValue(before) && char === '.' ? null : match(NUMBER, source, at)
  if (number !== null) {
    const value = Number(number)
    if (!Number.isFinite(value)) throw new ReadError(`"${number}" is too large.`)
    return { k: 'number', text: number, number: value, from: at, to: at + number.length }
  }
  const name = match(NAME, source, at)
  if (name !== null) return { k: 'name', text: name, from: at, to: at + name.length }
  const sign = match(SIGN, source, at)
  if (sign !== null) return { k: 'sign', text: sign, from: at, to: at + sign.length }
  if (char === '=') throw new ReadError('Use "==" to compare two values.')
  if (char === '&' || char === '|') throw new ReadError(`Use "${char}${char}" between two conditions.`)
  throw new ReadError(`"${String.fromCodePoint(source.codePointAt(at)!)}" is not expected here.`)
}

function readString(source: string, from: number): Token {
  const quote = source[from]!
  let text = ''
  let at = from + 1
  while (at < source.length) {
    const char = source[at]!
    if (char === quote) return { k: 'string', text, from, to: at + 1 }
    if (char !== '\\') {
      text += char
      at += 1
      continue
    }
    const next = source[at + 1] ?? ''
    const code = next === 'u' ? match(/[\da-fA-F]{4}/y, source, at + 2) : null
    text += code === null ? (ESCAPES[next] ?? next) : String.fromCharCode(parseInt(code, 16))
    at += code === null ? 2 : 6
  }
  throw new ReadError(`A text that begins with ${quote} does not end.`)
}

function readPattern(source: string, from: number): Token {
  let inClass = false
  for (let at = from + 1; at < source.length && source[at] !== '\n'; at += 1) {
    const char = source[at]
    if (char === '\\') at += 1
    else if (char === '[') inClass = true
    else if (char === ']') inClass = false
    else if (char === '/' && !inClass) {
      const text = source.slice(from + 1, at)
      const flags = match(/[A-Za-z]*/y, source, at + 1)!
      try {
        patternOf(text, flags)
      } catch (error) {
        throw error instanceof PatternError ? new ReadError(error.message) : error
      }
      return { k: 'regexp', text, flags, from, to: at + 1 + flags.length }
    }
  }
  throw new ReadError('A pattern that begins with / does not end.')
}
