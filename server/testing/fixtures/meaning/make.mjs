// @ts-check
/**
 * Makes the files beside it: a real model of some eighty pieces of words with
 * eight numbers each, and the cases both servers are held to. Run it after a
 * wanted change of the rules, and read what became another answer:
 *
 *     node server/testing/fixtures/meaning/make.mjs
 */
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Model, bestSteps, noteSteps, pieces, vector } from '../../../meaning.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

const PIECES = [
  ...['[PAD]', '[UNK]', '!', '"', '#', "'", '(', ')', '*', '+', ',', '-', '.', '/', ':', ';', '?', '[', '\\', ']', '_', '`', '|', '~'],
  ...['—', '。', '¿', '漢', '字', '日', '本', '𠮷'],
  ...['mobil', 'motor', 'servis', 'rusak', 'bengkel', 'oli', 'ban', 'car', 'garage', 'repair', 'note', 'tax', 'pajak', 'rumah'],
  ...['kunci', 'café', 'cafe', 'über', 'москва', 'ς', 'σ', 'i', 'ß', 'n', 'te', 'st', 'one', 'two', 'three', '1', '2', '20', '26', 'md', 'http'],
  ...['##s', '##il', '##an', '##nya', '##ing', '##n', '##te', '##st', '##i', '##\u0307', '##1', '##2', '##0', '##é', '##σ', '##ς', '##x', '##kan'],
]
/** Found in the raw text before anything else; the longer one wins. */
const WHOLE = ['日本', '日本語', 'カメラ']
const SIZE = 8

/** Numbers that look like chance and are the same in every run. */
function* chance() {
  for (let seed = 20_261_223; ; ) {
    seed = (seed * 48_271) % 2_147_483_647
    yield (seed % 255) - 127
  }
}

const vocab = Object.fromEntries(PIECES.map((piece, id) => [piece, id]))
const words = `${JSON.stringify(
  {
    version: '1.0',
    truncation: null,
    padding: null,
    added_tokens: [
      { id: 0, content: '[PAD]', special: true },
      { id: 1, content: '[UNK]', special: true },
      ...WHOLE.map((content, at) => ({ id: PIECES.length + at, content, normalized: true, special: false })),
    ],
    normalizer: { type: 'BertNormalizer', clean_text: true, strip_accents: false, lowercase: true },
    model: { type: 'WordPiece', unk_token: '[UNK]', continuing_subword_prefix: '##', max_input_chars_per_word: 100, vocab },
  },
  null,
  2,
)}\n`

const rows = PIECES.length + WHOLE.length
const numbers = chance()
const table = Int8Array.from({ length: rows * SIZE }, () => /** @type {number} */ (numbers.next().value))
const header = Buffer.from(JSON.stringify({ embeddings: { dtype: 'I8', shape: [rows, SIZE], data_offsets: [0, table.length] } }))
const length = Buffer.alloc(8)
length.writeBigUInt64LE(BigInt(header.length))
const files = { 'model.safetensors': Buffer.concat([length, header, Buffer.from(table.buffer)]), 'tokenizer.json': Buffer.from(words) }

for (const [name, body] of Object.entries(files)) writeFileSync(join(HERE, name), body)
write('manifest.json', {
  id: 'tiny-8',
  licence: 'MIT',
  from: 'huggingface.co',
  files: Object.entries(files).map(([name, body]) => ({
    name,
    bytes: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
    // A test serves them itself, and puts its own port here.
    url: `http://127.0.0.1:1/${name}`,
  })),
})

const model = new Model(HERE)

/** A text, or parts of one with how often each is there: some are 1 MiB. @typedef {string | [string, number][]} Text */
/** @param {Text} text */
const whole = (text) => (typeof text === 'string' ? text : text.map(([part, times]) => part.repeat(times)).join(''))

/** @type {[string, Text][]} */
const TOKENS = [
  ['a word that is there as a whole', 'mobil'],
  ['capitals', 'MOBIL Rusak'],
  ['a word in pieces, the longest first', 'mobilnya servisan testing'],
  ['a word that cannot be put together counts for nothing, not even the part that can', 'mobilq oli'],
  ['punctuation is a word each', 'mobil,rusak.(oli)!'],
  ['punctuation nothing is known of', 'mobil%rusak'],
  ['punctuation outside ASCII', 'mobil—rusak。¿oli'],
  ['accents composed', 'caf\u00e9'],
  ['accents apart are the same', 'cafe\u0301 u\u0308ber'],
  ['an accent is not taken off', 'cafe café'],
  ['ideographs are a word each', '漢字漢'],
  ['an ideograph outside the first plane', 'mobil𠮷oli'],
  ['whole words come first, the longest of them', '日本語日本日'],
  ['a whole word in the middle of another', 'mobilカメラrusak'],
  ['a whole word is found in the raw text, before anything is taken out', 'カ\u200bメラ'],
  ['characters that are dropped do not end a word', 'mo\u0000bi\u00adl ru\u200bsa\ufffdk o\u007fli b\u000ban'],
  ['a next-line character is dropped, other white space ends a word', 'mo\u0085bil\u00a0oli\u3000ban\u2028car\ttax\r\nnote'],
  ['a private character is dropped', 'mo\ue000bil'],
  ['letters become small one by one', 'ΣΣ İ ẞ МОСКВА'],
  ['emoji are part of the word', 'mobil😀 😀 oli'],
  ['the names of the special ones are read as text', '[PAD] [UNK]'],
  ['a word of 101 characters is cut after 100', [['n', 1], ['x', 99], ['i', 1]]],
  ['cut every 100, and a part that is unknown is left out alone', [['q', 100], ['n', 1], ['x', 99], ['mobil', 1]]],
  ['cut by characters, not by halves of them', [['😀', 100], ['mobil', 1]]],
  ['digits', '2026 20 1212'],
  ['nothing', ''],
  ['white space alone', ' \n\t '],
]

/** @type {[string, Text][]} */
const PIECED = [
  ['each item of a list is one', '# Mobil\n\n- Servis tiap 6 bulan\n- STNK habis Mei'],
  ['nothing', ''],
  ['white space alone', ' \n\t\n\u3000\n'],
  ['a block ends at an empty line', 'one\ntwo\n\nthree\n \t \none'],
  ['every sort of item, and what is none', '- a\n* b\n+ c\n1. d\n2) e\n  - f\n123456789. g\n1234567890. h\n-i\n1.j\n—k'],
  ['a table has its rows', '| a | b |\n|---|---|\n  | c |\ntext'],
  ['CRLF, and only one CR is part of the line end', '# A\r\n\r\none\r\ntwo\r\r\n\r\nthree\r'],
  ['a byte order mark', '\ufeff# A\none'],
  ['a byte order mark before front matter', '\ufeff---\ntags: a\n---\none'],
  ['front matter is one block', '---\ntitle: a\n\n- b\n# c\n---\n# D\none'],
  ['front matter closed by dots', '--- \na: 1\n... \none'],
  ['front matter nobody closed is text', '---\na: 1\n\none'],
  ['front matter with nothing in it', '---\n---\none'],
  ['a rule further down is no front matter', 'one\n---\ntwo\n---'],
  ['a fenced block is one, without its fences', 'one\n```js\n- a\n\n# b\n| c\n```\ntwo'],
  ['a fence is closed by as many or more, and by the same sign', '````\na\n```\n~~~~\nb\n`````\ntwo'],
  ['a fence with a word after it does not close', '```\na\n``` js\nb'],
  ['a fence nobody closed', 'one\n~~~\ntwo\n\nthree'],
  ['a fence that is indented', '  ```\na\n   ```  \nb'],
  ['a block in a fence that begins with empty lines', '```\n\n\none\n```'],
  ['headings of six sorts, and what is none', '# A\na\n## B\nb\n###### C\nc\n####### D\nd\n#E\ne\n #F'],
  ['a heading that is closed', '## A ##\na\n## B #  \nb\n## C#\nc\n## # #\nd\n##\t E\t#\t\ne'],
  ['a heading with nothing below it is one itself', '# A\n## B\n## C\nc\n# D'],
  ['a heading with nothing in it', '# A\na\n# \nb\n#\nc'],
  ['a heading that only an address follows', '# A\n\nhttps://example.com/x\n\n# B\nb'],
  ['a heading may hold a CR and other line ends', '# A\rB\u2028C\u2029D\na'],
  ['a heading counts for its first 500 characters', [['# ', 1], ['😀a', 300], ['\none', 1]]],
  ['a heading of an address alone', '# A\na\n# https://example.com\nb'],
  ['addresses are taken out', 'see https://a.example/b?c=d, (http://e.example/f) <https://g> [x](http://h) http:// https://) HTTP://I'],
  ['a run of 200 stays, one of 201 goes', [['a ', 1], ['x', 200], [' b\n\nc ', 1], ['y', 201], [' d', 1]]],
  ['a run ends at a character that is not ASCII', [['x', 150], ['é', 1], ['x', 150]]],
  ['a block is cut between lines', [['a', 249], ['\n', 1], ['b ', 125], ['\n', 1], ['c', 1]]],
  ['a block of 500 with its line ends, and one more', [['ab ', 100], ['\n', 1], ['cd ', 66], ['e', 1], ['\nf', 1]]],
  ['the line end between two lines is not counted when they are joined', [['a ', 125], ['\n', 1], ['b ', 125], ['\nc', 1]]],
  ['a long line is cut at its last white space', [['ab cd ', 100], ['end', 1]]],
  ['not at one before the 251st character', [['é', 249], [' ', 1], ['é', 400]]],
  ['at the 251st', [['é', 250], [' ', 1], ['é', 400]]],
  ['a long line without any', [['é', 1_201]]],
  ['a long line is cut by characters, not by halves of them', [['😀', 501]]],
  ['a line of 500 is not cut', [['é', 500]]],
  ['a long line after a short one', [['one\n', 1], ['ab cd ', 90], ['\ntwo', 1]]],
  ['what is left of a long line below empty ones has the number of that line', [['```\n\n\n', 1], ['é', 501], ['\n```', 1]]],
  ['invisible white space', 'one\n\u0085\ntwo\n\ufeff\nthree\n\u200b\nfour'],
  ['only the first 1 MiB, up to its last line end', [['\n', 1_048_570], ['mobil\nrusak', 1]]],
  ['1 MiB exactly is all there', [['\n', 1_048_571], ['mobil', 1]]],
  ['1 MiB without a line end', [['x', 1_048_570], [' mobil', 1], ['é rusak', 1]]],
  ['1 MiB that ends inside a character', [['x', 1_048_569], [' mobil', 1], ['é rusak', 1]]],
]

/** @type {[string, string, string, string][]} what it is about, text, heading, path */
const VECTORS = [
  ['text alone, as a question is', 'mobil rusak', '', ''],
  ['text and path', 'mobil rusak', '', 'Car/Garage'],
  ['text, heading and path', 'ban oli servis', 'Mobil', 'Car/Garage'],
  ['a heading nothing is known of', 'ban oli', 'qqq', 'Car'],
  ['path alone', '', '', 'Rumah/Kunci'],
  ['nothing', '', '', ''],
  ['words nothing is known of', 'qqq', 'qqq', 'qqq'],
  ['one word many times is that word', 'mobil '.repeat(400), '', ''],
]

const VAULT = {
  about: 'notes of every sort',
  notes: [
    ['Car/Garage.md', '# Bengkel\n\n- Servis mobil 2026\n- Ban motor rusak\n\n## Oli\nGanti oli mobil'],
    ['Car/Tax.md', '---\ntags: pajak\n---\nPajak mobil, one two three.'],
    ['Rumah/Kunci.md', 'Kunci rumah.\n\nKunci mobil.\n\nKunci rumah.'],
    ['Rumah/Pajak rumah.MD', ''],
    ['heading.md', '# Repair\n'],
    ['日本語.md', '漢字 カメラ'],
    ['2026-12-20.md', '# Mobil\nrusak\n\n# Rumah\nkunci\n\n# Tax\nnote'],
    ['link.md', 'https://example.com/mobil'],
    // Nothing is known of these three names, so the three are equal, and their order is that of UTF-16.
    ['\ufb00.md', 'Motor rusak.'],
    ['😀.md', 'Motor rusak.'],
    ['zzz.md', 'Motor rusak.\n\nMotor rusak.'],
    // Nothing is known of this one at all.
    ['qqq.md', 'qqq'],
    ['Long.md', `${'mobil rusak '.repeat(60)}\n\n${'pajak '.repeat(100)}`],
  ],
  searches: ['mobil', 'motor rusak', 'Pajak rumah?', 'car repair', 'カメラ', 'kunci', 'mobil '.repeat(30), 'qqq', '😀'],
}

const notes = new Map(VAULT.notes.map(([path, text]) => [path, all(noteSteps(model, path, '', text))]))
const vaults = [
  {
    about: VAULT.about,
    notes: VAULT.notes.map(([path, text]) => ({ path, text })),
    searches: VAULT.searches.map((query) => {
      const asked = vector(model.sum(query), null, null)
      return { query, hits: asked ? best(asked, false).map(({ path, line, score }) => ({ path, line, ...told(score) })) : [] }
    }),
    related: VAULT.notes.map(([path]) => {
      const row = notes.get(path)?.rows.at(-1)?.slice(-SIZE)
      const hits = row ? best(row, true).filter((hit) => hit.path !== path) : []
      return { path, hits: hits.map(({ path: other, score }) => ({ path: other, ...told(score) })) }
    }),
  },
]

write('cases.json', {
  tokens: TOKENS.map(([about, text]) => ({ about, text, ids: model.tokens(whole(text)) })),
  pieces: PIECED.map(([about, text]) => ({ about, text, pieces: pieces(whole(text)) })),
  vectors: VECTORS.map(([about, text, heading, path]) => {
    const made = vector(model.sum(text), heading ? model.sum(heading) : null, path ? model.sum(path) : null)
    return { about, text, heading, path, vector: made && [...made] }
  }),
  vaults,
})

/** @template T @param {Generator<unknown, T>} steps @returns {T} */
function all(steps) {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** @param {Int8Array} asked @param {boolean} asWhole */
function best(asked, asWhole) {
  return all(bestSteps(/** @type {any} */ (notes), asked, { whole: asWhole, limit: 200, may: () => true }))
}

/** As it is sent, and to the last bit. @param {number} score */
function told(score) {
  const bits = Buffer.alloc(8)
  bits.writeDoubleBE(score)
  return { score: Math.floor(score * 10_000 + 0.5) / 10_000, bits: bits.toString('hex') }
}

/** One case to a line, so that a change can be read. @param {string} name @param {Record<string, any>} content */
function write(name, content) {
  const lines = Object.entries(content).map(([key, value]) =>
    Array.isArray(value) && name === 'cases.json'
      ? `  ${JSON.stringify(key)}: [\n${value.map((one) => `    ${JSON.stringify(one)}`).join(',\n')}\n  ]`
      : `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`,
  )
  writeFileSync(join(HERE, name), `{\n${lines.join(',\n')}\n}\n`)
}
