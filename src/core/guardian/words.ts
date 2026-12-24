/** Words as they are compared, when two lines are held against each other. */
const SMALL = new Set(
  ('the, and, for, with, from, into, that, this, then, than, still, also, not, yet, are, was, were, has, have, had, been, will, must, should, need, ' +
    'needs, can, all, any, our, out, its, new, whether, about, when, what, how, who, done, open, ' +
    'yang, dan, atau, untuk, dari, dengan, pada, ini, itu, akan, harus, perlu, belum, sudah, telah, masih, juga, agar, supaya, lagi, ada, tidak, ' +
    'apakah, tentang, oleh, sebagai, bisa, dapat, saja, para, serta, ke, di, se').split(', '),
)

/** The words that say what a line is about, without most endings: `changing` is `change`, `mengganti` is `ganti`. */
export function meaning(words: readonly string[]): string[] {
  const kept = words.filter((word) => !SMALL.has(word) && (word.length > 2 || /\d/.test(word)))
  return [...new Set(kept.map(stem))]
}

function stem(word: string): string {
  if (word.length < 5) return word
  const root = word.replace(/^(?:meng|meny|mem|men|di|ter|ber)(?=\p{L}{4})/u, '').replace(/(?<=\p{L}{4})(?:kan|nya|i)$/u, '')
  return root.replace(/(?<=\p{L}{3})(?:ing|ed|es|e|s)$/u, '').replace(/(\p{L})\1$/u, '$1')
}
