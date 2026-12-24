/**
 * Two values for the same thing: `Port: 8080` here and `Port: 9090` there.
 *
 * The same words before a colon are mostly *not* the same thing. Two servers
 * have a port each, every project has a lead, and in minutes `Budi:` is whoever
 * speaks. So two lines are compared only when they stand under the same
 * headings and the same item of one note, or when they name the topic they are
 * about; and what looks like a list, a log or a talk is left alone.
 */
import type { Note, NotePath } from '../../types'
import { plain, quoteOf, wordsOf, type Block } from './blocks'
import { datesIn, dayNumber, isoDay, type Day } from './dates'
import { isLogHeading } from './notes'

export interface Fact {
  path: NotePath
  line: number
  /** As it is written: `Port`. */
  key: string
  value: string
  /** The day an AI app remembered it on. */
  day: Day | null
  /** What it stands under, apart from the title of the note; '' for nothing. */
  under: string
  /** The words of the title of the note. */
  topic: string[]
  /** The whole statement as it is written, for the id. */
  statement: string
  quote: string
}

const KEY = /^(\p{L}[^:=\n]{0,39}?)(?::| =) (?=\S)(.*)$/su
const DATED = /^(\d{4}-\d\d-\d\d)(?: \([^()]+\))?: /

const setOf = (words: string): ReadonlySet<string> => new Set(words.split(', '))

/** Words that begin a remark, an entry of a list or a state that is meant to change: no name of a thing. */
const NO_KEY = setOf(
  'http, https, note, notes, todo, to do, open, still open, done, decision, decided, example, examples, summary, question, answer, ' +
    'idea, ideas, link, links, source, sources, update, updated, why, and, or, but, status, progress, mood, today, yesterday, ' +
    'tomorrow, next, next step, next steps, result, results, reason, plan, option, alternative, pro, pros, con, cons, risk, risks, ' +
    'step, tip, warning, important, remember, see, see also, related, part of, quote, comment, action, fix, bug, issue, problem, ' +
    'solution, cause, context, goal, task, feedback, lesson, learned, observation, conclusion, weight, sleep, steps, day, week, ' +
    'date, time, title, name, item, entry, before, after, old, new, was, now, first, second, third, finally, then, also, however, ' +
    'catatan, keputusan, diputuskan, contoh, ringkasan, pertanyaan, jawaban, ide, tautan, sumber, pembaruan, alasan, kenapa, ' +
    'mengapa, dan, atau, tapi, kemajuan, hari ini, kemarin, besok, selanjutnya, berikutnya, hasil, rencana, opsi, pilihan, ' +
    'kelebihan, kekurangan, risiko, langkah, saran, penting, ingat, lihat, lihat juga, terkait, kutipan, komentar, tindakan, ' +
    'masalah, solusi, penyebab, konteks, tujuan, tugas, masukan, pelajaran, kesimpulan, berat, berat badan, tidur, hari, minggu, ' +
    'tanggal, waktu, jam, judul, nama, sebelum, sesudah, lama, baru, pertama, kedua, ketiga, akhirnya, juga, masih terbuka, ' +
    'belum selesai, breaking, breaking change, feat, feature, refactor, docs, chore, added, changed, removed, fixed, perf, build, ci, style, info, fyi, ps, nb, re, vs, input, output, usage, returns, param, default, type, tipe, jenis')
/** `Old port`, `New port`, `Example file`: whoever wrote it knows that there are more. */
const OLD_OR_NEW = setOf('example, examples, contoh, old, new, previous, former, next, first, second, third, lama, baru, sebelumnya, pertama, kedua, ketiga')
/** What a person or a thing may well have two of. A later value may still replace an earlier one. */
const SEVERAL = setOf(
  'phone, phones, mobile, email, e-mail, mail, contact, website, url, site, folder, address, account, ' +
    'telepon, telp, hp, no hp, nomor hp, wa, whatsapp, surel, kontak, situs, alamat, akun, rekening')
/** Of these the next one never replaces the last. */
const ALWAYS_MORE = setOf(
  'file, files, tag, tags, tool, tools, member, members, child, son, daughter, brother, sister, friend, pet, hobby, language, skill, ' +
    'allergy, attendee, author, feature, rule, do, don\'t, never, always, ' +
    'berkas, alat, anggota, peserta, anak, adik, kakak, saudara, teman, hobi, bahasa, keahlian, alergi, penulis, hadir, fitur, aturan, jangan')

/** What is done or bought again and again, and what is measured from time to time: the next line is a new one, and the last stays true. */
const AGAIN = setOf(
  'invoice, receipt, purchase, book, movie, film, meeting, visit, blood pressure, blood sugar, heart rate, cholesterol, mileage, ' +
    'balance, oil change, bought, found, sent, paid, sold, made, built, won, lost, seen, read, run, met, ' +
    'faktur, kuitansi, kwitansi, beli, pembelian, buku, rapat, kunjungan, tekanan darah, gula darah, detak jantung, kolesterol, ' +
    'kilometer, saldo, ganti oli')
/** `Planted`, `Ditanam`: what somebody did on that day. Where a thing is or what it is for is no deed, and a later one replaces it. */
const isDeed = (word: string): boolean =>
  /^\p{L}{3,}ed$|^di\p{L}{4,}$/u.test(word) && !/^(?:hosted|based|located|preferred|supported|used|allowed|required|needed|speed|seed|feed|diskon|dinding|dimensi|diameter|diagram|digital|direktur|direktori)$/.test(word)
/** The word that says what it is stands last in English and first in Indonesian: `Finished book`, `Buku selesai`. */
const isAgain = (key: string, words: readonly string[]): boolean =>
  AGAIN.has(key) || isDeed(words.length === 1 ? key : words.at(-1)!) || (words.length > 1 && (AGAIN.has(words.at(-1)!) || /^(?:buku|film|faktur|pembelian|kunjungan)$/.test(words[0]!)))

/** A value that holds only for somebody or in some case: two of them do not disagree. */
const ONLY_FOR =
  /[()]|(?:^| )(?:for|if|when|while|on|in|at|per|during|except|unless|untuk|bagi|jika|kalau|bila|saat|ketika|di|pada|selama|kecuali|khusus|tiap|setiap|or|atau|old|new|lama|baru|former|current|sebelumnya|sekarang|and|dan|sometimes|kadang|from|since|starting|mulai|sejak|dari)(?: |$)/i
const NOTHING = /^(?:-+|\?+|\.+|…|n\/?a|tbd|todo|none|unknown|empty|belum(?: \p{L}+)*|kosong|tidak ada|nanti|later|soon|segera)$/iu
/** Longer than this it is a sentence, and what a sentence says is for somebody who can read. With a number it is an address. */
const VALUE_WORDS = 4
const VALUE_WORDS_WITH_NUMBER = 7
/** `The user said`, `Rina wants`: what follows is what somebody says, and they may say more than one thing. */
const SAYS =
  /^(?:said|says|told|asks?|asked|wants?|wanted|likes?|liked|prefers?|preferred|agrees|agreed|decides|decided|reports|reported|noted|added|writes|wrote|thinks|suggests|suggested|kata|bilang|berkata|minta|meminta|mau|ingin|suka|setuju|menulis|menyarankan)$/

const MOST = 500

/** The statements of a note that give a value to a name. */
export function factsOf(note: Note, blocks: readonly Block[]): Fact[] {
  const found: Fact[] = []
  const topic = wordsOf(note.name)
  for (const block of blocks) {
    if (found.length >= MOST) break
    if (block.kind === 'heading' || block.settled || block.box !== null || isLogHeading(block)) continue
    // Every line of a paragraph is one, or none: a sentence may hold a colon at any place.
    const lines = block.kind === 'item' ? [block.text] : block.lines
    const facts = lines.map((line, nth) => factIn(note, block, line, block.line + nth, topic))
    if (facts.every((fact) => fact !== null)) found.push(...facts)
  }
  return found
}

function factIn(note: Note, block: Block, line: string, at: number, topic: string[]): Fact | null {
  if (line.length > 400 || !(line.includes(': ') || line.includes(' = ')) || line.includes('~~')) return null
  const dated = DATED.exec(line)
  const said = plain(dated ? line.slice(dated[0].length) : line)
  const pair = KEY.exec(said)
  if (!pair) return null
  const key = pair[1]!.trim()
  const value = pair[2]!.trim().replace(/[.;,]+$/, '')
  const words = wordsOf(key)
  if (words.length === 0 || words.length > 5 || [...key].length < 2 || words.every((word) => /^\p{N}+$/u.test(word))) return null
  if (NO_KEY.has(key.toLowerCase()) || ALWAYS_MORE.has(key.toLowerCase())) return null
  if (isAgain(key.toLowerCase(), words)) return null
  if (OLD_OR_NEW.has(words[0]!) || OLD_OR_NEW.has(words.at(-1)!) || value === '' || value.length > 120) return null
  // With a colon of its own it is more than one value on a line.
  if (/[:?|]$|\||: /.test(value) || NOTHING.test(value)) return null
  if (value.split(' ').length > (/\d/.test(value) ? VALUE_WORDS_WITH_NUMBER : VALUE_WORDS) || SAYS.test(words.at(-1)!)) return null
  return {
    path: note.path, line: at, key, value, day: dated ? isoDay(dated[1]!) : null,
    under: underOf(block), topic, statement: line, quote: quoteOf(line),
  }
}

/** The headings, items and the label a block stands below, but for the title of the note. */
function underOf(block: Block): string {
  const names: string[] = []
  const push = ({ text }: Block): unknown => names.push(text.slice(0, 200))
  // Deep enough for any note a person wrote; one made to be deep costs no more.
  let top = block
  for (let at = block.parent; at !== null && names.length < 20; at = at.parent) {
    push(at)
    top = at
  }
  if (top.label) push(top.label)
  for (let at = block.heading; at !== null && names.length < 40; at = at.heading) if (at.level > 1) push(at)
  return names.join('\n').toLowerCase()
}

/** Numbers in words and units in full, each with what it is written as in short. */
const SHORT_FOR = new Map<string, string>(
  ('one 1, two 2, three 3, four 4, five 5, six 6, seven 7, eight 8, nine 9, ten 10, satu 1, dua 2, tiga 3, empat 4, lima 5, enam 6, tujuh 7, ' +
    'delapan 8, sembilan 9, sepuluh 10, second s, seconds s, sec s, secs s, detik s, minute min, minutes min, mins min, menit min, ' +
    'hour h, hours h, hr h, hrs h, jam h, hari day, days day').split(', ').map((pair) => pair.split(' ') as [string, string]))
/** `Rp 50 ribu` and `1,5 juta` in full. A comma or a point before three digits parts thousands. */
const inFull = (_all: string, digits: string, parted: string | undefined, unit: string): string => {
  const number = Number(parted === undefined || parted.length === 4 ? digits + (parted ?? '').slice(1) : `${digits}.${parted.slice(1)}`)
  return String(Math.round(number * (/^r/i.test(unit) ? 1_000 : 1_000_000)))
}
const shortened = (value: string): string =>
  value
    .replace(/\b(?:rp|idr)\.? ?(?=\d)/gi, '')
    .replace(/(?<![\d.,])(\d{1,9})([.,]\d{1,3})? ?(ribu|rb|juta|jt)(?!\p{L})/giu, inFull)
    .replace(/\bper (?=\p{L})/giu, '/')
    .replace(/(?<!\p{L})\p{L}{3,8}(?!\p{L})/gu, (word) => SHORT_FOR.get(word.toLowerCase()) ?? word)

/** The value without what does not change it: case, spaces, the signs in a number and how a date is written. */
function bare(value: string): string {
  const whole = shortened(value)
  let text = whole
  for (const date of datesIn(whole).reverse()) text = `${text.slice(0, date.start)}d${dayNumber(date)}${text.slice(date.end)}`
  return text
    .toLowerCase()
    .replace(/(?<=\p{L}{3})s(?!\p{L})/gu, '')
    .replace(/(\d)[.,]00(?!\d)/g, '$1')
    .replace(/(\d)[.,](?=\d{3}(?!\d))/g, '$1')
    .replace(/^https?:\/\/(?:www\.)?|\/$/g, '')
    .replace(/[\s'"“”‘’_]+|[.,;!]+(?=\s|$)/g, '')
}

const NOT = /^(?:not|no|never|bukan|tidak|tak|without|tanpa)$/

/** Whether two values can hardly both be true. One that only says more than the other can. */
function disagree(a: string, b: string): boolean {
  if (bare(a) === bare(b)) return false
  const [x, y] = [wordsOf(a), wordsOf(b)]
  if (x.length === 0 || y.length === 0) return false
  const [few, many] = x.length <= y.length ? [x, y] : [y, x]
  if (few.every((word) => many.includes(word))) return many.slice(0, many.indexOf(few[0]!)).some((word) => NOT.test(word) && !few.includes(word))
  // Two lists that share a part: `a, b` and `a, c`. An address is none, whatever it has in it.
  if (/:\/\//.test(a) && /:\/\//.test(b)) return true
  const parts = (value: string): string[] => value.split(/, | & | \+ |\/| dan | and /).map(bare)
  const [p, q] = [parts(a), parts(b)]
  return !((p.length > 1 || q.length > 1) && p.some((part) => q.includes(part)))
}

/**
 * `Cat: Miko` with `Cat: Oyen` right below it. Whoever wrote the second had the
 * first before their eyes, so there are two. With a number or a no it is a
 * setting, and somebody forgot to take the old one away.
 */
const isPairOfNames = (a: Fact, b: Fact): boolean =>
  a.path === b.path && Math.abs(a.line - b.line) === 1 &&
  [a, b].every(({ value }) => /^\p{Lu}/u.test(value) && !/\d|:\/\//.test(value) && !wordsOf(value).some((word) => NOT.test(word)))

export interface Clash {
  /** The one that counts when both have a day, else the later in the note. */
  now: Fact
  before: Fact
  /** Whether the days tell that the later one replaced the other. */
  isOutdated: boolean
}

/** The last statement of a group and the last before it that says something else. */
function clashIn(facts: readonly Fact[]): Clash | null {
  // Values that only say more than another count as that one.
  const values: Fact[] = []
  for (const fact of facts) {
    if (values.every((other) => disagree(other.value, fact.value))) values.push(fact)
    // Three or more are a list.
    if (values.length > 2) return null
  }
  if (values.length < 2) return null
  const ordered = [...facts].sort((a, b) => (a.day && b.day ? dayNumber(a.day) - dayNumber(b.day) : 0))
  const now = ordered.at(-1)!
  const before = ordered.findLast((fact) => disagree(fact.value, now.value))!
  const isOutdated = now.day !== null && before.day !== null && dayNumber(now.day) > dayNumber(before.day)
  if (!isOutdated) {
    if (isPairOfNames(before, now)) return null
    if ([now, before].some(({ value }) => ONLY_FOR.test(value))) return null
    if (SEVERAL.has(now.key.toLowerCase()) || [now, before].some(({ value }) => /^[A-Z]/.test(value) && value.endsWith('!'))) return null
  }
  return { now, before, isOutdated }
}

const sameWords = (words: readonly string[]): string => [...new Set(words)].sort().join(' ')

/** Titles that say of no thing what it is: `Project lead` in `Project.md` is about some project. */
const VAGUE = setOf(
  'project, projects, client, clients, customer, team, server, servers, meeting, contact, contacts, user, me, about, general, notes, ' +
    'memory, home, readme, index, untitled, changelog, work, preferences, settings, setup, people, ideas, todo, inbox, facts, ' +
    'proyek, klien, pelanggan, tim, rapat, kontak, pengguna, saya, tentang, umum, catatan, memori, kerja, preferensi, pengaturan, orang, ide')

/**
 * What a fact is about when it can be told without the note it stands in: the
 * words of its key with those of the topic. Null when nothing names the topic.
 */
function subjectsOf(fact: Fact): { subject: string; isNamed: boolean }[] {
  if (fact.under !== '') return []
  const words = wordsOf(fact.key)
  const found = [{ subject: sameWords(words), isNamed: false }]
  const isTopic = fact.topic.length > 0 && !fact.topic.every((word) => VAGUE.has(word) || /^\p{N}+$/u.test(word))
  if (isTopic) found.push({ subject: sameWords([...words, ...fact.topic]), isNamed: true })
  return found
}

const push = <T>(groups: Map<string, T[]>, key: string, one: T): void => {
  const group = groups.get(key)
  if (group) group.push(one)
  else groups.set(key, [one])
}

/** Every clash between the facts of the memory, in steps. */
export function* clashesIn(notes: readonly (readonly Fact[])[]): Generator<undefined, Clash[]> {
  const found: Clash[] = []
  for (const facts of notes) {
    if (facts.length === 0) continue
    const places = new Map<string, Fact[]>()
    for (const fact of facts) push(places, fact.under, fact)
    for (const together of places.values()) {
      const keys = new Map<string, Fact[]>()
      for (const fact of together) push(keys, fact.key.toLowerCase(), fact)
      const clashes = [...keys.values()].flatMap((group) => clashIn(group) ?? [])
      // Several keys that come back with other values: records one below the other, or a talk.
      const sure = clashes.filter((clash) => clash.isOutdated)
      const loose = clashes.filter((clash) => !clash.isOutdated)
      const again = [...keys].filter(([key, group]) => !SEVERAL.has(key) && group.length > 1 && group.some(({ day }) => day === null))
      const isRecord = again.length > 1
      found.push(...sure, ...(isRecord ? [] : loose))
    }
    yield
  }
  // Across notes: one names the topic in its key, and the other in the key or by its title.
  const subjects = new Map<string, { fact: Fact; isNamed: boolean }[]>()
  for (const facts of notes) {
    for (const fact of facts) for (const { subject, isNamed } of subjectsOf(fact)) push(subjects, subject, { fact, isNamed })
    if (facts.length > 0) yield
  }
  let nth = 0
  for (const group of subjects.values()) {
    if ((nth += 1) % 200 === 0) yield
    if (!group.some(({ isNamed }) => isNamed)) continue
    const facts = [...new Set(group.map(({ fact }) => fact))]
    const paths = new Set(facts.map((fact) => fact.path))
    // More than two notes with the same subject: that is a form, not a statement.
    if (paths.size !== 2) continue
    const clash = clashIn(facts)
    if (clash && clash.now.path !== clash.before.path) found.push(clash)
  }
  return found
}
