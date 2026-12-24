// @ts-check
/**
 * Texts nobody would write, and some that people do: what search by meaning is
 * tried on. The same ones for the same seed.
 */

/** @typedef {() => number} Dice */

const WORDS =
  'mobil rusak bengkel garasi ganti oli rem servis bulan depan dokter gigi sakit obat rumah atap bocor kunci uang pajak gaji nasi goreng liburan pantai ' +
  'the car brakes garage doctor tooth roof leaks keys money taxes salary rice recipe holiday beach house garden plants cat food every month ' +
  'menandatangani mempertanggungjawabkan memperbaikinya uninteresting restarted unlinked ber-sama-sama se-Jabodetabek STNK KTP IKEA McDonald’s don’t'
const SMALL = WORDS.split(' ')
const ODD = [
  '😀', '👩‍👩‍👧‍👦', '👍🏽', '🇮🇩', '❤️', '日本語のノート', '使用する一个', 'ペンギン', '한국어', 'नमस्ते', 'สวัสดีครับ', 'مرحبا', 'שָׁלוֹם', 'Straße', 'İstanbul', 'ΌΣΟΣ', 'ǅ', 'ﬁ', '½', '①', '々〆〇', '𠀀𪚥', '\u{2B820}\u{30000}',
  'e\u0301', 'é', 'a\u0323\u0302', 'q\u0301\u0301\u0301', '\u0301', '\u1100\u1161\u11A8', '\u212B', '\uFB1D',
  '\u00a0', '\u2028', '\u2029', '\u0085', '\u200b', '\u200d', '\u00ad', '\ufeff', '\u180e', '\u3000', '\u000b', '\u000c', '\u0000', '\u0007', '\u001b[31m', '\ufffd', '\ue000', '\u061c', '\u202e', '\ud7a3', '\uffff', '\u{10ffff}', '\u{e0001}',
  '[PAD]', '[UNK]', '##an', '...', '—', '«»', '$100', '€5', '±', '^_^', '`x`', '==kuning==', '%%tersembunyi%%', '[[Mobil|kendaraan]]', '![[foto.png]]', '#tag/anak', '^blok-1',
  'https://a.example/b?c=d)', 'http://x>', 'https://', 'http://http://a', 'HTTP://A', 'xhttps://a]b', 'https://\u00a0a', 'https://é.example/😀',
]
const LINES = [
  '', '', ' ', '\t', '\r', '\u00a0', '---', '---  ', '...', '----', '```', '```js', '````', '~~~', '~~~ x', '  ```', '```\u00a0', '``` ```', '# ', '#', '#x', '# #', '## ## ##', '###### Dalam ##', '####### tujuh', ' # indented', '#\tTab', '# Judul \t## \t', '# a#', '# \u00a0', '# #tag #',
  '- ', '-', '-x', '* mobil', '+ rem', '1. satu', '1) dua', '1234567890. banyak', '123456789) cukup', '\u0661. arab', '- [ ] tugas', '- [x] car', '  - dalam', '\u00a0- nbsp', '| a | b |', '|---|---|', '  | c', '> kutip', '> - kutip', '<div>', '&amp;', '$$', '\\begin{x}', '***', '===',
  'const x = () => { return `${a}` } // mobil', '  for (let i = 0; i < n; i += 1) rem[i] |= 0x1f', 'SELECT * FROM mobil WHERE rusak = 1;', '\tif err != nil {',
]

/** @template T @param {Dice} next @param {T[]} from @returns {T} */
const one = (next, from) => from[Math.floor(next() * from.length)]
const upTo = (/** @type {Dice} */ next, /** @type {number} */ most) => Math.floor(next() * (most + 1))
const many = (/** @type {number} */ count, /** @type {() => string} */ make) => Array.from({ length: count }, make)

/**
 * Any character there is, but for halves of a pair, which a file cannot hold,
 * and those this Node does not know: the Rust server may have a newer table of
 * them (U+2E60 to U+2E63, with Unicode 17 here), which the specification allows.
 * @param {Dice} next
 */
function anyCharacter(next) {
  const range = one(next, [0x80, 0x250, 0x500, 0x3100, 0xa000, 0x10000, 0x20000, 0x110000])
  const code = Math.floor(next() * range)
  const character = String.fromCodePoint(code)
  return /[\p{Cs}\p{Cn}]/u.test(character) ? '\ue000' : character
}

/** @param {Dice} next @returns {string} */
export function randomWord(next) {
  const luck = next()
  if (luck < 0.7) return one(next, SMALL)
  if (luck < 0.85) return one(next, ODD)
  if (luck < 0.9) return one(next, SMALL).toUpperCase() + one(next, ODD)
  if (luck < 0.95) return many(1 + upTo(next, 6), () => anyCharacter(next)).join('')
  if (luck < 0.97) return one(next, ['x', 'é', '😀', 'ก', 'mobil', 'a\u0301', '/']).repeat(1 + upTo(next, 320))
  // Just at the borders: 100 characters a word, 200 a run.
  return one(next, ['a', 'z', 'я', '=', 'q']).repeat(one(next, [99, 100, 101, 200, 201, 202]))
}

/** A line of words. @param {Dice} next @param {number} [most] */
export const randomLine = (next, most = 24) => many(upTo(next, most), () => randomWord(next)).join(one(next, [' ', ' ', ' ', '  ', '', ', ', '\u00a0', '\t']))

/** @param {Dice} next @returns {string} */
export function randomNote(next) {
  const lines = []
  if (next() < 0.25) lines.push(one(next, ['---', '--- ', '\ufeff---']), 'tags: [mobil, rem]', ...(next() < 0.4 ? ['', 'status: rusak'] : []), one(next, ['---', '...', '--- ', 'not closed']))
  for (let left = upTo(next, 30); left > 0; left -= 1) {
    const luck = next()
    if (luck < 0.3) lines.push(randomLine(next))
    else if (luck < 0.45) lines.push(`- ${randomLine(next, 12)}`)
    else if (luck < 0.55) lines.push(`${'#'.repeat(1 + upTo(next, 6))} ${randomLine(next, 5)}`)
    else if (luck < 0.62) lines.push(one(next, LINES) + randomLine(next, 3))
    // Long ones, to be cut at a space or at 500.
    else if (luck < 0.66) lines.push(many(60 + upTo(next, 200), () => randomWord(next)).join(next() < 0.5 ? ' ' : ''))
    else if (luck < 0.68) lines.push(one(next, SMALL).charAt(0).repeat(one(next, [249, 250, 251, 498, 499, 500, 501, 502, 1000, 1001])) + one(next, ['', ' ', ' mobil']))
    else lines.push(one(next, LINES))
  }
  return (next() < 0.1 ? '\ufeff' : '') + lines.join(one(next, ['\n', '\n', '\n', '\r\n', '\n\n', '\r']))
}

/** The largest note that is read as a whole. */
const MIB = 1_048_576
const fill = (/** @type {string} */ part) => part.repeat(Math.ceil(MIB / Buffer.byteLength(part)))

/** Notes of 1 MiB made to take long. @type {Record<string, string | Buffer>} */
export const HOSTILE = {
  'a heading with a gap': `# a${' '.repeat(MIB - 10)}b`,
  'a heading of gaps and signs': `# ${fill(' #')}x`,
  'one word': fill('a'),
  'one word nothing knows': fill('q'),
  'one word without spaces, not ASCII': fill('ก'),
  'one line of short words': fill('mobil '),
  'one mark on another': `e${fill('\u0301')}`,
  'marks out of order': `e${fill('\u0301\u0323')}`,
  'addresses': fill('http://'),
  'addresses that break off': fill('https://a) '),
  'runs that are nearly too long': fill(`${'x'.repeat(200)} `),
  'list items': fill('- \n'),
  'fences': fill('```\n'),
  'a fence that is never closed': `\`\`\`\n${fill('~~~\n')}`,
  'one very long fence': fill('`'),
  'front matter that is never closed': `---\n${fill('a: b\n')}`,
  'line ends': fill('\n'),
  'carriage returns': fill('\r'),
  'a long heading over many blocks': `# ${'judul '.repeat(80_000)}\n${'a\n\n'.repeat(180_000)}`,
  'headings': fill('# a\n'),
  'words of 100, each another': Array.from({ length: 10_400 }, (_, at) => at.toString(36).padStart(100, 'ab')).join(' '),
  'ideographs': fill('日本語'),
  'nothing but zeros': Buffer.alloc(MIB),
  'no text at all': Buffer.from(Array.from({ length: MIB }, (_, at) => (at * 2654435761) >>> 24)),
}
