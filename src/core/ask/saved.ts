/**
 * Answers that are kept: as a note, and as conversations on this device.
 *
 * What a model wrote never becomes Markdown that does something: the question,
 * the sentences, what the notes do not say and the quotes all go through
 * `inert`, and an address in them is written as code. The only links in a
 * saved answer are the ones to its sources.
 */
import type { Conversation, KeptAnswer, KeptSource, Note, PartIs } from '../../types'
import { inertWithCode } from '../inert'
import { serializeFrontmatter } from '../markdown/frontmatter'
import { displayName } from '../vault/paths'

/** The folder a saved answer goes to, unless another one is chosen. */
export const ANSWERS = 'Answers'

/** What is said of an answer of which nothing is left: that the notes do not say it is not known then. */
export const UNMATCHED = 'An answer came, but nothing it says could be found in your notes.'

/** What stands between the parts of a quote. */
export const BETWEEN = ' … '

/** What is kept on this device: this many conversations, questions in each, and bytes of all together. The oldest go first. */
export const MOST_CONVERSATIONS = 20
export const MOST_QUESTIONS = 20
export const MOST_BYTES = 200_000

/** Whether a note is a saved answer. What it says is no source for another one. */
export function isAnswer(note: Note): boolean {
  const { type } = note.parsed.frontmatter
  return typeof type === 'string' && type.trim().toLowerCase() === 'answer'
}

/* ------------------------------------------------------------------ *
 * As a note
 * ------------------------------------------------------------------ */

const LONGEST_NAME = 80
/** Names that Windows keeps for itself, whatever ending they have. */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i

/** The name of the note for an answer, without `.md`: the question, as every system takes it, at most 80 characters. */
export function answerName(question: string): string {
  const words = question
    .normalize('NFC')
    .replace(/[\\/:|\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/[*?"<>#^[\]`]|%%|[\p{Cf}\p{Cs}]/gu, '')
    // One that begins with a dot is hidden, and one that ends with it is none on Windows.
    .replace(/^[\s.]+/, '')
  let name = words.slice(0, LONGEST_NAME)
  if (words.length > LONGEST_NAME) {
    // Not in the middle of a word, but for one that is all there is.
    const end = /\s/.test(words[LONGEST_NAME]!) ? LONGEST_NAME : name.lastIndexOf(' ')
    name = name.slice(0, end > LONGEST_NAME / 2 ? end : LONGEST_NAME).replace(/[\ud800-\udbff]$/, '')
  }
  name = name.replace(/[\s.,;-]+$/, '')
  if (!/[\p{L}\p{N}]/u.test(name)) return 'Answer'
  return RESERVED.test(name) ? `Answer ${name}` : name
}

/** What ends a link, or would shape what stands behind it. */
const UNLINKED = /[[\]|#^`\r\n]|%%/
const DAY = /^\d{4}-\d\d-\d\d$/

/** A link to where a source is, showing `words` instead of its name. Null for a name that no link can hold. */
function linkTo({ path, headings }: KeptSource, words?: string): string | null {
  const name = path.replace(/\.md$/i, '')
  if (UNLINKED.test(name)) return null
  const heading = headings.at(-1)
  return `[[${name}${heading !== undefined && !UNLINKED.test(heading) ? `#${heading}` : ''}${words === undefined ? '' : `|${words}`}]]`
}

/** The question as a heading. Signs at its end would be taken for the end of the heading. */
const headed = (question: string): string => inertWithCode(question).replace(/(^| )(#+)$/, '$1\\$2')

/** The sentences as one paragraph, each with the numbers of its sources and what is to be known of it. */
function said({ sentences, sources }: KeptAnswer): string {
  const byNumber = new Map(sources.map((source) => [source.number, source]))
  const lines = sentences.map(({ text, sources: numbers, numbers: unknown }) => {
    const links = numbers.flatMap((number) => {
      const source = byNumber.get(number)
      return source ? [linkTo(source, String(number)) ?? `(${number})`] : []
    })
    const warning =
      unknown.length === 0 ? [] : [`*The sources do not hold ${unknown.length === 1 ? 'this number' : 'these numbers'}: ${inertWithCode(unknown.join(', '))}.*`]
    return [inertWithCode(text), ...links, ...warning].join(' ')
  })
  // A price in one sentence and an address with the same sign in another one would be a sum.
  const isSum = lines.some((line) => /`[^`]*\$[^`]*`/.test(line))
  return lines.map((line) => (isSum ? line.replace(/`[^`]*`|(?<!\\)\$/g, (part) => (part === '$' ? '\\$' : part)) : line)).join(' ')
}

/** What is to be said of the answer as a whole, a paragraph each. */
function aside({ ended, found, missing, unmatched, short, sentences }: KeptAnswer): string[] {
  if (ended === 'stopped') return ['*Stopped.*']
  if (ended === 'failed') return [sentences.length > 0 ? '*The answer broke off here.*' : '*There was no answer.*']
  if (ended !== 'whole') return []
  return [
    ...(unmatched ? [`*${UNMATCHED}*`] : []),
    ...(missing.trim() !== '' ? [`*The notes do not say:* ${inertWithCode(missing)}`] : found === 'no' && !unmatched ? ['*The notes do not say.*'] : []),
    ...(short ? ['*The model ran out of room here, so this may not be all.*'] : []),
  ]
}

const BESIDES: readonly (readonly [is: PartIs, all: string, some: string])[] = [
  ['struck', 'This is crossed out in the note.', 'Some of this is crossed out in the note.'],
  ['open', 'This is not done yet in the note.', 'Not all of this is done in the note.'],
  ['cancelled', 'This was cancelled in the note.', 'Some of this was cancelled in the note.'],
  ['remark', 'This stands in a remark of the note.', 'Some of this stands in a remark of the note.'],
]

/** What the note says of a quote besides its words, which a sentence that rests on it can leave out. */
export const besides = ({ quote, parts = [] }: Pick<KeptSource, 'quote' | 'parts'>): string[] =>
  BESIDES.flatMap(([what, all, some]) => {
    if (!parts.some(({ is }) => is === what)) return []
    return [parts.every(({ is, some }) => is === what && !some) && !quote.includes('\n') ? all : some]
  })

/** A quote, harmless. What is crossed out in the note is so here, and what is a remark is seen by nobody here either who only reads. */
function quotedAs(source: KeptSource): string[] {
  const { quote, parts = [] } = source
  if (!parts.some((part) => part.is)) return quote.split('\n').map(inertWithCode)
  const how = (nth: number) => (line: string): string => {
    const words = inertWithCode(line)
    const is = words === '' ? undefined : parts[nth]?.is
    return is === 'struck' && !parts[nth]?.some ? `~~${words}~~` : is === 'remark' ? `%% ${words} %%` : words
  }
  const said = quote.split(BETWEEN).map((part, nth) => part.split('\n').map(how(nth)).join('\n'))
  return [...besides(source).map((words) => `*${words}*`), ...said.join(BETWEEN).split('\n')]
}

function listed(source: KeptSource): string {
  const mark = `${source.number}. `
  const day = DAY.test(source.day) ? `, ${source.day}` : ''
  const quote = source.quote.trim() === '' ? [] : quotedAs(source).map((line) => `${' '.repeat(mark.length)}> ${line}`.trimEnd())
  return [`${mark}${linkTo(source) ?? `"${inertWithCode(displayName(source.path))}"`}${day}`, ...quote].join('\n')
}

/** An answer below a heading of `level` signs, its sources one below that. */
function written(answer: KeptAnswer, level: '#' | '##', by: string[] = []): string {
  const { question, sentences, sources } = answer
  return [
    `${level} ${headed(question)}`,
    ...by,
    ...(sentences.length > 0 ? [said(answer)] : []),
    ...aside(answer),
    ...(sources.length > 0 ? [`${level === '#' ? '##' : '###'} Sources`, sources.map(listed).join('\n')] : []),
  ].join('\n\n')
}

/** The whole text of a new note with this answer. */
export function answerNote(answer: KeptAnswer): string {
  const { asked, model } = answer
  const properties = serializeFrontmatter({
    type: 'answer',
    ...(DAY.test(asked) && { asked }),
    ...(model.trim() !== '' && { 'answered-by': model.replace(/[\s\p{Cc}]+/gu, ' ').trim() }),
  })
  return `---\n${properties}\n---\n${written(answer, '#')}\n`
}

/** An answer that comes after others in its note. */
function added(answer: KeptAnswer): string {
  const { asked, model } = answer
  // The properties say it of the first one alone.
  const by = [...(DAY.test(asked) ? [`Asked on ${asked}`] : []), ...(model.trim() !== '' ? [`answered by ${inertWithCode(model)}`] : [])].join(', ')
  return written(answer, '##', by === '' ? [] : [`*${by[0]!.toUpperCase()}${by.slice(1)}.*`])
}

/**
 * The text of a note a conversation is kept in, with one more answer at its
 * end. `instead`: the one that was asked again, whose place it takes, as long
 * as the note still has it as it was written.
 */
export function withAnswer(text: string, answer: KeptAnswer, instead?: KeptAnswer): string {
  const plain = text.replace(/\r\n/g, '\n')
  const inPlace = (was: string, is: string): string | null => {
    const at = `\n${plain}`.lastIndexOf(`\n${was}\n`)
    return at === -1 ? null : `${plain.slice(0, at)}${is}${plain.slice(at + was.length)}`
  }
  const before = plain.trimEnd()
  const whole =
    (instead === undefined
      ? null
      : plain === answerNote(instead)
        ? answerNote(answer)
        : (inPlace(added(instead), added(answer)) ?? inPlace(written(instead, '#'), written(answer, '#')))) ??
    `${before === '' ? '' : `${before}\n\n`}${added(answer)}\n`
  return /^[^\n]*\r\n/.test(text) ? whole.replace(/\n/g, '\r\n') : whole
}

/* ------------------------------------------------------------------ *
 * On this device
 * ------------------------------------------------------------------ */

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1
const isList = <T>(value: unknown, is: (one: unknown) => one is T): value is T[] => Array.isArray(value) && value.every(is)
const isOneOf = <T extends string>(value: unknown, all: readonly T[]): value is T => all.includes(value as T)

/** One of those that are left out while they are as usual. */
const isTrue = (value: unknown): value is true | undefined => value === undefined || value === true

const isSentence = (value: unknown): value is KeptAnswer['sentences'][number] =>
  isFields(value) && isText(value.text) && isList(value.sources, isCount) && isList(value.numbers, isText)

const isPart = (value: unknown): value is NonNullable<KeptSource['parts']>[number] =>
  isFields(value) && Number.isSafeInteger(value.line) && (value.line as number) >= 0 && isTrue(value.some) &&
  (value.is === undefined || isOneOf(value.is, ['struck', 'remark', 'open', 'cancelled']))

const isKeptSource = (value: unknown): value is KeptSource =>
  isFields(value) && isCount(value.number) && isText(value.path) && isList(value.headings, isText) && isText(value.day) &&
  isCount(value.line) && isCount(value.to) && isText(value.quote) && (value.parts === undefined || isList(value.parts, isPart)) && isTrue(value.closed)

const isKeptAnswer = (value: unknown): value is KeptAnswer =>
  isFields(value) && isText(value.question) && isText(value.asked) && isOneOf(value.ended, ['whole', 'stopped', 'failed', 'passages']) &&
  isText(value.service) && isText(value.model) && (value.found === null || isOneOf(value.found, ['yes', 'partly', 'no'])) &&
  isText(value.missing) && isTrue(value.unmatched) && isTrue(value.short) && isList(value.sentences, isSentence) && isList(value.sources, isKeptSource) &&
  isTrue(value.outside) && (value.closed === undefined || isList(value.closed, isText)) && (value.saved === undefined || isText(value.saved))

const isConversation = (value: unknown): value is Conversation =>
  isFields(value) && isText(value.id) && value.id !== '' && (value.folder === null || isText(value.folder)) && Number.isFinite(value.at) &&
  isList(value.answers, isKeptAnswer) && value.answers.length > 0 && (value.note === undefined || isText(value.note))

const newestFirst = (conversations: readonly Conversation[]): Conversation[] => [...conversations].sort((a, b) => b.at - a.at)

/** The conversations out of the list `asked` of this browser, the newest first. An entry that cannot be read is left out. */
export function readConversations(entries: readonly string[]): Conversation[] {
  const found = new Map<string, Conversation>()
  for (const entry of entries) {
    try {
      const one: unknown = JSON.parse(entry)
      if (isConversation(one) && !found.has(one.id)) found.set(one.id, one)
    } catch {
      // Edited by hand, or of a later version: the others are still there.
    }
  }
  return newestFirst([...found.values()])
}

const bytesOf = (text: string): number => new TextEncoder().encode(text).length

/** The entries for that list, one a conversation, with no more than there is room for. */
export function keptConversations(conversations: readonly Conversation[]): string[] {
  const entries: string[] = []
  let room = MOST_BYTES
  for (const one of newestFirst(conversations).slice(0, MOST_CONVERSATIONS)) {
    let answers = one.answers.slice(-MOST_QUESTIONS)
    let entry = JSON.stringify({ ...one, answers })
    // The newest one keeps what fits of it. An older one goes as a whole, and those before it too.
    while (entries.length === 0 && answers.length > 1 && bytesOf(entry) > room) {
      answers = answers.slice(1)
      entry = JSON.stringify({ ...one, answers })
    }
    room -= bytesOf(entry)
    if (answers.length === 0 || room < 0) break
    entries.push(entry)
  }
  return entries
}
