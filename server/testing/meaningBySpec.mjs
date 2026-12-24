// @ts-check
/**
 * Search by meaning as the specification has it, read slowly.
 *
 * The two servers were written side by side, so both could be wrong together.
 * This is a third reading, for the tests only: one rule after another in the
 * order they were written down, with nothing kept and nothing hurried. Nothing
 * here is taken from either server, and neither server may import it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const HEADING_WEIGHT = 0.7
const PATH_WEIGHT = 0.7
/** Code points of a piece, and bytes of a note. */
export const PIECE = 500
export const LONGEST_NOTE = 1_048_576

/** @typedef {{ line: number, heading: string, text: string }} Piece */

/** The ideographs that are a word each, from and to. */
const IDEOGRAPHS = [
  [0x4e00, 0x9fff], [0x3400, 0x4dbf], [0xf900, 0xfaff], [0x20000, 0x2a6df],
  [0x2a700, 0x2b73f], [0x2b740, 0x2b81f], [0x2b920, 0x2ceaf], [0x2f800, 0x2fa1f],
]
const ASCII_PUNCTUATION = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'

/** The model in a folder, all of it in memory. @param {string} folder */
export function readModel(folder) {
  const tokenizer = JSON.parse(readFileSync(join(folder, 'tokenizer.json'), 'utf8'))
  const file = readFileSync(join(folder, 'model.safetensors'))
  const length = Number(file.readBigUInt64LE(0))
  const { shape, data_offsets: offsets } = JSON.parse(file.subarray(8, 8 + length).toString('utf8')).embeddings
  /** @type {Map<string, number>} */
  const vocabulary = new Map(Object.entries(tokenizer.model.vocab))
  /** @type {{ content: string, id: number }[]} */
  const whole = tokenizer.added_tokens
    .filter((/** @type {any} */ token) => !token.special)
    .sort((/** @type {any} */ a, /** @type {any} */ b) => b.content.length - a.content.length)
  /** @type {Map<string, { content: string, id: number }[]>} longest first, by first character */
  const byFirst = new Map()
  for (const token of whole) {
    const first = String.fromCodePoint(token.content.codePointAt(0) ?? 0)
    byFirst.set(first, [...(byFirst.get(first) ?? []), token])
  }
  const [, size] = shape
  /** @param {number} id */
  const row = (id) => {
    const from = 8 + length + offsets[0] + id * size
    return new Int8Array(file.buffer, file.byteOffset + from, size)
  }

  /** The numbers of the pieces a text is made of. @param {string} text @returns {number[]} */
  const tokens = (text) => {
    const composed = text.normalize('NFC')
    /** @type {number[]} */
    const ids = []
    let plain = ''
    for (let at = 0; at < composed.length; ) {
      const character = String.fromCodePoint(composed.codePointAt(at) ?? 0)
      const known = byFirst.get(character)?.find(({ content }) => composed.startsWith(content, at))
      if (known) {
        ids.push(...words(plain).flatMap(cut).flatMap(put))
        ids.push(known.id)
        plain = ''
        at += known.content.length
      } else {
        plain += character
        at += character.length
      }
    }
    return [...ids, ...words(plain).flatMap(cut).flatMap(put)]
  }

  /** A word as the longest pieces it starts with; one that cannot be put together is nothing. @param {string} word @returns {number[]} */
  const put = (word) => {
    const letters = [...word]
    const ids = []
    for (let start = 0; start < letters.length; ) {
      let end = letters.length
      while (end > start && !vocabulary.has((start ? '##' : '') + letters.slice(start, end).join(''))) end -= 1
      if (end === start) return []
      ids.push(/** @type {number} */ (vocabulary.get((start ? '##' : '') + letters.slice(start, end).join(''))))
      start = end
    }
    return ids
  }

  /** @param {string} text @returns {number[] | null} */
  const sum = (text) => {
    const ids = tokens(text)
    if (ids.length === 0) return null
    const total = new Array(size).fill(0)
    for (const id of ids) row(id).forEach((value, at) => (total[at] += value))
    return total
  }
  return { tokens, sum }
}

/** @typedef {ReturnType<typeof readModel>} SlowModel */

/** Over 100 characters, a word is cut every 100. @param {string} word */
function cut(word) {
  const letters = [...word]
  const parts = []
  for (let at = 0; at < letters.length; at += 100) parts.push(letters.slice(at, at + 100).join(''))
  return parts
}

/** @param {string} text @returns {string[]} */
function words(text) {
  /** @type {string[]} */
  const found = ['']
  const alone = (/** @type {string} */ character) => found.push(character, '')
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if ('\t\n\r'.includes(character)) {
      found.push('')
    } else if (character === '\0' || character === '\uFFFD' || /[\p{Cc}\p{Cf}\p{Co}]/u.test(character)) {
      continue
    } else if (/\p{White_Space}/u.test(character)) {
      found.push('')
    } else if (IDEOGRAPHS.some(([from, to]) => code >= from && code <= to)) {
      alone(character)
    } else {
      for (const small of character.toLowerCase()) {
        if (ASCII_PUNCTUATION.includes(small) || /\p{P}/u.test(small)) alone(small)
        else found[found.length - 1] += small
      }
    }
  }
  return found.filter(Boolean)
}

/** Without addresses, and without the long runs an embedded picture or a key is. @param {string} text */
const readable = (text) =>
  text
    .replace(/https?:\/\/[^\s)>\]]+/g, ' ')
    .split(/([^!-~]+)/)
    .map((run) => (run.length > 200 && /^[!-~]/.test(run) ? ' ' : run))
    .join('')

/** @param {string} line */
const isBlank = (line) => line.trim() === ''
/** The marks of a line that opens a fence, or could close one. @param {string} line */
const fenceOf = (line) => /^\s*(`{3,}|~{3,})/.exec(line)?.[1]

/**
 * A note in pieces: each block, with the heading it is under.
 * @param {string | Buffer} note
 * @returns {Piece[]}
 */
export function piecesOf(note) {
  let bytes = Buffer.from(Buffer.from(note).toString('utf8'))
  if (bytes.length > LONGEST_NOTE) {
    bytes = bytes.subarray(0, LONGEST_NOTE)
    const last = bytes.lastIndexOf(10)
    if (last !== -1) bytes = bytes.subarray(0, last + 1)
  }
  // Cut in the middle of a character, the rest of it is left out.
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes, { stream: true })
  const lines = text.replace(/^\uFEFF/, '').split('\n').map((line) => line.replace(/\r$/, ''))

  // First what each line is part of, then what is said of each block.
  /** @typedef {{ heading: string, at: number } | null} Heading */
  /** @type {{ heading: Heading, from: number, lines: string[] }[]} */
  const blocks = []
  /** @type {Heading} */
  let heading = null
  /** @type {NonNullable<Heading>[]} */
  const headings = []
  let open = false
  const add = (/** @type {number} */ at) => {
    if (!open) blocks.push({ heading, from: at, lines: [] })
    open = true
    blocks[blocks.length - 1].lines.push(lines[at])
  }

  let at = 0
  if (lines[0].trimEnd() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && ['---', '...'].includes(line.trimEnd()))
    if (end !== -1) {
      for (at = 1; at < end; at += 1) add(at)
      open = false
      at = end + 1
    }
  }
  /** @type {string | undefined} */
  let fence
  for (; at < lines.length; at += 1) {
    const line = lines[at]
    const marks = fenceOf(line)
    if (fence) {
      if (marks?.startsWith(fence) && line.trim() === marks) {
        fence = undefined
        open = false
      } else add(at)
    } else if (marks) {
      fence = marks
      open = false
    } else if (/^#{1,6}[ \t]/.test(line)) {
      open = false
      heading = { heading: [...readable(headingText(line)).trim()].slice(0, PIECE).join(''), at }
      headings.push(heading)
    } else if (isBlank(line)) {
      open = false
    } else {
      if (/^\s*([-*+]|\d{1,9}[.)])[ \t]/.test(line) || line.trim().startsWith('|')) open = false
      add(at)
    }
  }

  const pieces = []
  /** @type {Set<Heading>} */
  const said = new Set()
  for (const block of blocks) {
    for (const part of partsOf(block)) {
      const text = readable(part.text)
      if (isBlank(text)) continue
      said.add(block.heading)
      pieces.push({ line: part.at + 1, heading: block.heading?.heading ?? '', text })
    }
  }
  // With nothing below it, a heading is a piece itself.
  for (const one of headings) if (one.heading && !said.has(one)) pieces.push({ line: one.at + 1, heading: '', text: one.heading })
  return pieces.sort((a, b) => a.line - b.line)
}

/** `## Name ##` without its marks; only the first 500 code points of it count. @param {string} line */
function headingText(line) {
  const letters = [...line.replace(/^#+[ \t]+/, '')]
  while (/^[ \t]$/.test(letters.at(-1) ?? '')) letters.pop()
  const name = letters.join('')
  while (letters.at(-1) === '#') letters.pop()
  return /^[ \t]$/.test(letters.at(-1) ?? '') ? letters.join('') : name
}

/**
 * A block, cut between lines where it gets too long, and a line that is too
 * long by itself at its last white space.
 * @param {{ from: number, lines: string[] }} block
 */
function partsOf(block) {
  /** @type {{ at: number, text: string }[]} */
  const parts = []
  let lengthOfLast = 0
  let fresh = true
  block.lines.forEach((line, index) => {
    let rest = [...line]
    if (!fresh && lengthOfLast > 0 && lengthOfLast + rest.length > PIECE) fresh = true
    while (rest.length > PIECE) {
      let end = PIECE
      while (end > PIECE / 2 && !/\s/.test(rest[end - 1])) end -= 1
      if (end === PIECE / 2) end = PIECE
      parts.push({ at: block.from + index, text: rest.slice(0, end).join('') })
      rest = rest.slice(end)
      fresh = true
    }
    const last = parts[parts.length - 1]
    if (fresh) parts.push({ at: block.from + index, text: rest.join('') })
    // Empty lines at the top of a fenced block are not part of its length.
    else last.text = last.text === '' ? rest.join('') : `${last.text}\n${rest.join('')}`
    lengthOfLast = fresh || lengthOfLast === 0 ? rest.length : lengthOfLast + 1 + rest.length
    fresh = false
  })
  return parts
}

/** @param {ArrayLike<number>} v */
const lengthOf = (v) => Math.sqrt(Array.from(v).reduce((total, one) => total + one * one, 0))

/** @param {[number, number[] | null][]} parts each with its weight @returns {number[] | null} */
function vectorOf(parts) {
  const there = /** @type {[number, number[]][]} */ (parts.filter(([, sum]) => sum && lengthOf(sum) > 0))
  if (there.length === 0) return null
  const v = there[0][1].map((_, at) => there.reduce((total, [weight, sum]) => total + (weight * sum[at]) / lengthOf(sum), 0))
  const most = Math.max(...v.map(Math.abs))
  return most === 0 ? null : v.map((one) => Math.floor((one * 127) / most + 0.5))
}

/** @param {number[]} a @param {number[]} b */
const closeness = (a, b) => a.reduce((total, one, at) => total + one * b[at], 0) / (lengthOf(a) * lengthOf(b))

/** The number as it is sent. @param {number} score */
export const sent = (score) => Math.floor(score * 10_000 + 0.5) / 10_000

/**
 * A vault, searched.
 *
 * @param {SlowModel} model
 * @param {Record<string, string | Buffer>} notes
 */
export function vaultBySpec(model, notes) {
  const held = Object.entries(notes).flatMap(([path, text]) => {
    const name = model.sum(path.replace(/\.md$/i, ''))
    const places = piecesOf(text).flatMap((piece) => {
      const sum = model.sum(piece.text)
      const heading = piece.heading ? model.sum(piece.heading) : null
      const v = sum && vectorOf([[1, sum], [HEADING_WEIGHT, heading], [PATH_WEIGHT, name]])
      return sum && v ? [{ line: piece.line, sum, v }] : []
    })
    const total = places.length ? places.map(({ sum }) => sum).reduce((a, b) => a.map((one, at) => one + b[at])) : null
    const whole = vectorOf([[1, total], [PATH_WEIGHT, name]])
    if (!whole) return []
    return [{ path, whole, places: places.length ? places.map(({ line, v }) => ({ line, v })) : [{ line: 1, v: whole }] }]
  })
  /** @param {{ path: string, exact: number }[]} hits */
  const inOrder = (hits) => hits.sort((a, b) => b.exact - a.exact || (a.path < b.path ? -1 : 1))
  return {
    /** Every note with its best place, before rounding. @param {string} query */
    search: (query) => {
      const v = vectorOf([[1, model.sum([...query].slice(0, 1000).join(''))]])
      if (!v) return []
      return inOrder(
        held.map(({ path, places }) => {
          let best = { line: 0, exact: -2 }
          for (const place of places) {
            const exact = closeness(v, place.v)
            if (exact > best.exact) best = { line: place.line, exact }
          }
          return { path, ...best }
        }),
      )
    },
    /** @param {string} path */
    related: (path) => {
      const from = held.find((note) => note.path === path)
      if (!from) return []
      return inOrder(held.filter((note) => note !== from).map((note) => ({ path: note.path, exact: closeness(from.whole, note.whole) })))
    },
  }
}
