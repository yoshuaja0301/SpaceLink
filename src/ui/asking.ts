/**
 * SpaceLink — asks the notes: finds the passages that fit a question, has a
 * model answer from them where there is one, and keeps what came of it. What
 * everybody sees of it is in `useAsk`. Fetched with the first question.
 */
import { bestOf, findPassages, searchedFor, searchesFor } from '../core/ask/find'
import { askRequest, growPassages } from '../core/ask/grow'
import { ANSWERS, answerName, answerNote, BETWEEN, keptConversations, MOST_CONVERSATIONS, readConversations, withAnswer } from '../core/ask/saved'
import { signedOutHere } from '../core/vault/remoteVault'
import { loadVaultList, ownNamesOf, saveVaultList } from '../core/vaultLists'
import type { VaultNames } from '../core/vaultLists'
import { formatDate, indexNow, joinPath, useAppStore, whenMoved } from '../state/store'
import type {
  AnswerEvent,
  AnswerSentence,
  AnswerSource,
  Conversation,
  Found,
  FoundPassage,
  KeptAnswer,
  KeptSource,
  MeaningHit,
  ModelsState,
  Note,
  NotePath,
  VaultAdapter,
  VaultModels,
} from '../types'
import { headingsFor, partsOf } from './askLines'
import { whenFolderMoved } from './files/afterMoves'
import { movedPath } from './files/folders'
import { useReview } from './reviewState'
import { folderName } from './templatesIn'
import { NOTHING_ASKED, useAsk } from './useAsk'
import type { OpenQuestion } from './useAsk'
import { canAnswer } from './useMeaning'
import { askModels, modelsState, refusalOf } from './useModels'

/** The longest question, in characters: a server takes no longer one. */
export const LONGEST = 1000
/** How many of the questions before it go along with one. */
const MOST_EARLIER = 4
/** How many passages are shown before somebody asks for more. */
export const FIRST_SHOWN = 5
/** How long search by meaning may take before the words alone have to do, in ms. */
const MEANING_MS = 2000
const MEANING_HITS = 30
/** How long the page is kept busy at a time, in ms: longer when nobody looks, as it is woken rarely then. */
const SLICE = 8
const SLICE_HIDDEN = 200

const BROKE_OFF = 'The answer broke off.'
const NO_SERVER = 'The server cannot be reached, so there is no answer now.'
const NOT_SAVED = 'The server does not have these notes as you see them. Try again in a moment.'
const WRONG = 'Something went wrong while looking through the notes. Try again.'
/** What a server says when every passage is of an older version by now. */
const CHANGED = 'These notes have changed or are not there. Ask again.'

const store = () => useAppStore.getState()
const now = () => useAsk.getState()

/* ---- what belongs to the open vault ---------------------------------------- */

interface Choices {
  notes?: NotePath
  passagesOnly?: true
  tipSeen?: true
}

/** The vault, and the person in it, that `useAsk` is about; `isLeft`: who has gone from it, so that nothing is kept any more until somebody comes in anew. */
let home: { epoch: number; adapter: VaultAdapter | null; list: string | undefined; isLeft: boolean } | null = null
/** The question on its way. One that is not in here any more has nothing to say. */
let going: AbortController | null = null
/** The open conversation, from its first question on. */
let current: { id: string; note?: NotePath } | null = null
/** What was answered before to the question that is asked again, where that went into a note: the new answer takes its place there. */
let instead: KeptAnswer | undefined
/** This browser stores nothing: what was asked lasts as long as the page. */
let isForgetful = false

/** The names the lists of this person are kept under. */
const mine = (): VaultNames => ownNamesOf(store().adapter, store().listsOf)
const stored = (): Conversation[] => (isForgetful ? [...now().kept] : readConversations(loadVaultList('asked', mine())))
const newId = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

function choices(): Choices {
  try {
    const { notes, passagesOnly, tipSeen } = JSON.parse(loadVaultList('askChoices', mine())[0] ?? '{}') as Record<string, unknown>
    return {
      ...(typeof notes === 'string' && notes !== '' && { notes }),
      ...(passagesOnly === true && { passagesOnly }),
      ...(tipSeen === true && { tipSeen }),
    }
  } catch {
    return {}
  }
}

/** What is as usual is left out. */
function choose(change: { [Key in keyof Choices]: Choices[Key] | undefined }): void {
  const all = JSON.stringify({ ...choices(), ...change })
  saveVaultList('askChoices', mine(), all === '{}' ? [] : [all])
}

/** Another vault, another person, or nobody any more: nothing of what was asked before is for them. */
function settle(): void {
  const { vaultEpoch: epoch, adapter } = store()
  const [list] = mine()
  // Another window of this browser may have said it: what was kept is gone then, and stays gone.
  const isLeft = signedOutHere(adapter) || (home?.adapter === adapter && home.isLeft)
  if (home?.epoch === epoch && home.list === list && home.isLeft === isLeft) home.adapter = adapter
  else begin({ epoch, adapter, list, isLeft })
}
function begin(at: NonNullable<typeof home>): void {
  home = at
  going?.abort()
  going = null
  current = null
  instead = undefined
  isForgetful = at.isLeft
  useAsk.setState(NOTHING_ASKED)
  const { notes = null, passagesOnly = false } = choices()
  useAsk.setState({ kept: stored(), notesIn: notes, passagesOnly })
}
useAppStore.subscribe(settle)
settle()

window.addEventListener('storage', ({ key, newValue }) => {
  if (home === null || !mine().some((name) => key === `spacelink.asked@${name}`)) return
  // An empty list is one from which all was forgotten. One that is gone was that of somebody who signed out.
  if (newValue === null) return begin({ ...home, isLeft: true })
  const { kept: before } = now()
  useAsk.setState({ kept: stored() })
  return dropForgotten(before)
})

/** What another window has forgotten is not on the screen here either, and does not come back with the next question. */
function dropForgotten(before: readonly Conversation[]): void {
  const { kept } = now()
  const has = (all: readonly Conversation[]): boolean => all.some(({ id }) => id === current?.id)
  // One that is not kept yet was not forgotten, nor was one that newer ones have left no room for.
  if (!has(before) || has(kept) || kept.length >= MOST_CONVERSATIONS) return
  // What is asked right now was in no list yet.
  current = going ? { id: newId() } : null
  instead = undefined
  useAsk.setState({ conversation: null, ...(!going && { open: null, cited: [] }) })
}

export function loadConversations(): void {
  settle()
  useAsk.setState({ kept: stored() })
}

/** Whether somebody said "Not now" to search by meaning, in this vault. */
export const wasTipSeen = (): boolean => choices().tipSeen === true
export const seeTip = (): void => choose({ tipSeen: true })

export function setPassagesOnly(only: boolean): void {
  settle()
  choose({ passagesOnly: only || undefined })
  useAsk.setState({ passagesOnly: only })
}

export function keepAsNotes(folder: NotePath | null): void {
  settle()
  choose({ notes: folder ?? undefined })
  useAsk.setState({ notesIn: folder })
}

/* ---- what is kept ------------------------------------------------------------ */

/** The numbers on the screen, by those of the passages: in the order in which the sentences first rest on them. */
export function numbersOf(sentences: readonly AnswerSentence[]): Map<number, number> {
  const numbers = new Map<number, number>()
  for (const { sources } of sentences) for (const { passage } of sources) if (!numbers.has(passage)) numbers.set(passage, numbers.size + 1)
  return numbers
}

/** What the sentences take from one passage: its lines, and the quotes in their order, ` … ` between them. `on`: the line each part of them begins on, 0 for one that goes on from the part before. */
export function quoted(sentences: readonly AnswerSentence[], passage: number): { line: number; to: number; quote: string; on: number[] } {
  const all = sentences
    .flatMap(({ sources }) => sources.filter((source) => source.passage === passage))
    .sort((a, b) => a.line - b.line || b.quote.length - a.quote.length)
  const quotes: AnswerSource[] = []
  for (const one of all) if (!quotes.some(({ quote, line, to }) => quote.includes(one.quote) && line <= one.line && to >= one.line)) quotes.push(one)
  return {
    line: all[0]?.line ?? 1,
    to: Math.max(...all.map(({ to }) => to), 1),
    quote: quotes.map(({ quote }) => quote).join(BETWEEN),
    on: quotes.flatMap(({ quote, line }) => quote.split(BETWEEN).map((_, nth) => (nth === 0 ? line : 0))),
  }
}

const ENDED = { answered: 'whole', found: 'passages', failed: 'failed', stopped: 'stopped', looking: 'stopped', asked: 'stopped' } as const

/** A question that is over, as it is kept: without what was left out. */
export function keptOf(open: OpenQuestion, shown: number): KeptAnswer {
  const { question, step, found, sent, start, sentences, end, saved } = open
  const numbers = numbersOf(sentences)
  const place = ({ path, headings, day }: FoundPassage) => ({ path, headings, day })
  const sources: KeptSource[] =
    step === 'found'
      ? (found?.passages ?? []).slice(0, shown).map((one, at) => ({ number: at + 1, ...place(one), line: one.from, to: one.to, quote: '' }))
      : [...numbers].flatMap(([passage, number]) => {
          const one = sent[passage - 1]
          if (!one) return []
          const { on, ...said } = quoted(sentences, passage)
          const parts = partsOf(one.text, one.from, said.quote, on)
          return [
            {
              number,
              ...place(one),
              headings: headingsFor(one, said.line),
              ...said,
              ...((parts.length > 1 || parts[0]?.is) && { parts }),
              ...(start?.closed.includes(passage) && { closed: true as const }),
            },
          ]
        })
  const closed = [...new Set(start?.closed.flatMap((passage) => sent[passage - 1]?.path ?? []))]
  return {
    question,
    asked: formatDate('YYYY-MM-DD', new Date()),
    ended: ENDED[step],
    service: start?.service ?? '',
    model: end?.model ?? start?.model ?? '',
    found: end?.found ?? null,
    missing: end?.missing ?? '',
    ...(end?.unmatched && { unmatched: true as const }),
    ...(end?.short && { short: true as const }),
    sentences: sentences.map((one) => ({
      text: one.text,
      sources: [...new Set(one.sources.map(({ passage }) => numbers.get(passage)!))],
      numbers: one.numbers,
    })),
    sources,
    ...(start?.outside && { outside: true as const }),
    ...(closed.length > 0 && { closed }),
    ...(saved !== undefined && { saved }),
  }
}

/** The conversation with the open question as its last one. */
function withOpen(): Conversation | null {
  const { open, conversation, folder, cited } = now()
  if (!open || !current) return conversation
  return { ...current, folder, at: Date.now(), answers: [...(conversation?.answers ?? []), keptOf(open, cited.length)] }
}

function put(conversations: readonly Conversation[]): void {
  const entries = keptConversations(conversations)
  isForgetful = home!.isLeft || !saveVaultList('asked', mine(), entries)
  useAsk.setState({ kept: readConversations(entries) })
}

function keepOpen(): KeptAnswer | undefined {
  const whole = withOpen()
  if (!whole) return undefined
  put([whole, ...stored().filter(({ id }) => id !== whole.id)])
  return whole.answers.at(-1)
}

/** The question is over: it is kept, and what goes into notes goes there. */
function keep(): void {
  const answer = keepOpen()
  if (answer) void inNote(answer, instead)
}

/** Whether there is something in it that a note could keep. */
const isAnswered = ({ ended, sentences }: KeptAnswer): boolean => ended === 'whole' || (ended !== 'passages' && sentences.length > 0)

let writing: Promise<void> = Promise.resolve()

/** Adds an answer to the note of the open conversation, where conversations are kept as notes. */
function inNote(answer: KeptAnswer, before: KeptAnswer | undefined): Promise<void> {
  const { notesIn } = now()
  const [here, of] = [current, home]
  if (notesIn === null || !here || !isAnswered(answer)) return writing
  // What a sentence says can be out of a note it does not name.
  if (answer.closed) {
    store().pushToast('Not kept as a note: something that was read for it is not for everybody.', 'info')
    return writing
  }
  writing = writing.then(async () => {
    // Never into another vault than the one that was asked.
    if (home !== of) return
    const { changeNote, notes } = store()
    if (here.note !== undefined && notes.has(here.note)) {
      if ((await changeNote(here.note, (text) => withAnswer(text, answer, before))) !== 'missing') return
      if (home !== of) return
    }
    const made = await saveAnswer(answer, notesIn)
    if (made === null || home !== of) return
    here.note = made
    put(stored().map((one) => (one.id === here.id ? { ...one, note: made } : one)))
  }, () => {})
  return writing
}

/** Writes one answer into a note of its own. Null when it was not, which has been said. */
export const saveAnswer = (answer: KeptAnswer, folder: NotePath = ANSWERS): Promise<NotePath | null> =>
  store().createTextFile(joinPath(folder, `${answerName(answer.question)}.md`), answerNote(answer))

/** Remembers which note an answer was saved as, so that nobody saves it twice. */
export function wasSaved(answer: KeptAnswer, saved: NotePath): void {
  const { open, conversation } = now()
  if (conversation?.answers.includes(answer)) {
    useAsk.setState({ conversation: { ...conversation, answers: conversation.answers.map((one) => (one === answer ? { ...one, saved } : one)) } })
  } else if (open?.question === answer.question) change({ saved })
  keepOpen()
}

/** What was asked goes on knowing a note, or a folder, that has another name now. */
function follow(note: (path: NotePath) => NotePath, folder: (path: NotePath) => NotePath): void {
  const moved = (one: Conversation): Conversation => ({
    ...one,
    folder: one.folder && folder(one.folder),
    ...(one.note !== undefined && { note: note(one.note) }),
    answers: one.answers.map((answer) => (answer.saved === undefined ? answer : { ...answer, saved: note(answer.saved) })),
  })
  if (current?.note !== undefined) current.note = note(current.note)
  useAsk.setState(({ open, conversation, folder: about }) => ({
    conversation: conversation && moved(conversation),
    folder: about && folder(about),
    ...(open?.saved !== undefined && { open: { ...open, saved: note(open.saved) } }),
  }))
  put(stored().map(moved))
}
whenMoved((from, to) => {
  settle()
  const { open, kept } = now()
  // A folder is moved a file at a time, and most of them are no answers.
  if (current?.note !== from && open?.saved !== from && !kept.some((one) => one.note === from || one.answers.some(({ saved }) => saved === from))) return
  follow((path) => (path === from ? to : path), (path) => path)
})
whenFolderMoved((from, to) => {
  settle()
  follow((path) => path, (path) => movedPath(path, from, to))
})

export function newConversation(folder: NotePath | null = null): void {
  settle()
  stopAsking()
  current = null
  instead = undefined
  useAsk.setState({ open: null, conversation: null, cited: [], folder })
}

export function openConversation(id: string): void {
  settle()
  stopAsking()
  const conversation = stored().find((one) => one.id === id)
  if (!conversation) return
  current = { id, ...(conversation.note !== undefined && { note: conversation.note }) }
  instead = undefined
  useAsk.setState({ open: null, conversation, cited: [], folder: conversation.folder })
}

export function forgetConversation(id: string): void {
  settle()
  if (current?.id === id) newConversation(now().folder)
  put(stored().filter((one) => one.id !== id))
}

/** Forgets the open conversation, also while something is asked in it. */
export function forgetOpen(): void {
  settle()
  stopAsking()
  if (current) forgetConversation(current.id)
  else newConversation(now().folder)
}

export function forgetAllConversations(): void {
  newConversation(now().folder)
  put([])
}

/* ---- asking ------------------------------------------------------------------ */

/** What is said of a question that is longer than a server takes. */
export const tooLong = (question: string): string | null => {
  const { length } = question.trim()
  return length > LONGEST ? `A question can have up to ${LONGEST.toLocaleString('en')} characters; this has ${length.toLocaleString('en')}.` : null
}

const change = (part: Partial<OpenQuestion>): void => useAsk.setState(({ open }) => ({ open: open && { ...open, ...part } }))

export async function ask(question: string): Promise<void> {
  settle()
  const words = question.trim()
  if (words === '') return
  // The question often stands at the end, and nobody would see that it was missing.
  const no = tooLong(words)
  if (no !== null) return store().pushToast(no, 'info')
  stopAsking()
  instead = undefined
  // The one before stands above it from now on.
  useAsk.setState({ conversation: withOpen(), open: null })
  await run(words)
}

/** The last question once more. `anyway`: a model is asked although nothing comes close. */
export async function askAgain(anyway = false): Promise<void> {
  settle()
  stopAsking()
  const { open, conversation, kept } = now()
  const before = kept.find(({ id }) => id === current?.id)?.answers.at(-1)
  if (before && isAnswered(before)) instead = before
  if (open) return run(open.question, anyway)
  // In a conversation from before it is the last one.
  const last = conversation?.answers.at(-1)
  if (!last) return undefined
  useAsk.setState({ conversation: { ...conversation!, answers: conversation!.answers.slice(0, -1) } })
  return run(last.question, anyway)
}

export function stopAsking(): void {
  if (!going) return
  going.abort()
  going = null
  change({ step: 'stopped' })
  keep()
}

/** Shows all passages that were found, and not only the first. */
export function showMore(): void {
  const { open } = now()
  if (open?.step !== 'found' || !open.found) return
  show(open.found, open.found.passages.length)
  keep()
}

function show(found: Found, many: number): void {
  const at = Date.now()
  const cited = found.close ? found.passages.slice(0, many).map(({ path }, place) => ({ path, number: place + 1, at })) : []
  useAsk.setState({ cited })
}

/** Search by meaning; null when there is none, when it is off, or not in time. It is asked about the words alone. */
async function byMeaning(question: string, before: string | undefined, over: AbortSignal): Promise<MeaningHit[] | null> {
  const { meaning } = store().adapter ?? {}
  if (!meaning) return null
  const late = new AbortController()
  const stop = (): void => late.abort()
  over.addEventListener('abort', stop)
  const timer = setTimeout(stop, MEANING_MS)
  const tooLate = new Promise<null>((done) => late.signal.addEventListener('abort', () => done(null)))
  try {
    if (!canAnswer(await Promise.race([meaning.state(), tooLate]))) return null
    const answers = await Promise.all(searchesFor(question, before).map((text) => meaning.search(text, MEANING_HITS, late.signal).then(({ hits }) => hits, () => [])))
    const hits = bestOf(answers)
    return hits.length > 0 ? hits : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    over.removeEventListener('abort', stop)
  }
}

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** Which notes the question is about. */
type About = { folder: NotePath | null; templates: NotePath; memory?: string }
type Look = { found: Found; notes: ReadonlyMap<NotePath, Note>; about: About }

/** Looks through the notes as they are now, a little at a time. Null when it was stopped. */
async function look(question: string, before: string | undefined, over: AbortSignal, hits: MeaningHit[] | null): Promise<Look | null> {
  const { notes, adapter, settings } = store()
  const meaning = adapter?.meaning
  const { report } = useReview.getState()
  const about: About = { folder: now().folder, templates: folderName(settings.templateFolder), ...(report && { memory: report.folder }) }
  const steps = findPassages({
    question,
    ...(before !== undefined && { before }),
    notes,
    index: indexNow(),
    ...about,
    now: Date.now(),
    ...(hits && { meaning: hits }),
    ...(meaning?.holds && { holds: (text, hash) => meaning.holds!(text, hash) }),
    report,
  })
  const slice = (): number => performance.now() + (document.visibilityState === 'hidden' ? SLICE_HIDDEN : SLICE)
  let ends = slice()
  for (;;) {
    const step = steps.next()
    if (step.done) return { found: step.value, notes, about }
    if (performance.now() < ends) continue
    await pause()
    if (over.aborted) return null
    ends = slice()
  }
}

/** Whether this person gets answers of a model here. What the limit of the day says, the server says. */
export const mayAnswer = (models: ModelsState | null | undefined): boolean => models?.mayUse === true && models.uses.answer.on

/** The company a question goes to; null when it stays in the network of the owner, or is not asked anybody. */
const goesTo = (models: ModelsState | null | undefined): string | null => {
  const use = models?.uses.answer
  return mayAnswer(models) && use?.on && use.outside ? use.company : null
}

async function run(question: string, anyway = false): Promise<void> {
  const me = new AbortController()
  const over = me.signal
  going = me
  current ??= { id: newId() }
  const id = `${current.id}-${Math.random().toString(36).slice(2, 8)}`
  useAsk.setState({
    cited: [],
    open: { id, question, step: 'looking', found: null, sent: [], start: null, sentences: [], left: [], end: null, failed: null },
  })
  try {
    await findAndAsk(question, over, anyway)
  } catch (error) {
    if (over.aborted) return
    console.error(error)
    change({ step: 'failed', failed: { error: WRONG } })
  }
  if (over.aborted) return
  going = null
  keep()
}

async function findAndAsk(question: string, over: AbortSignal, anyway: boolean): Promise<void> {
  const { adapter, dirty, saveAll } = store()
  const { conversation, passagesOnly } = now()
  const before = conversation?.answers.at(-1)?.question
  if (searchedFor(question, before) !== question) change({ isShort: true })
  const models = passagesOnly ? undefined : adapter?.models
  // The server reads the notes itself, so it has to have them.
  const saved = models && dirty.size > 0 ? saveAll().catch(() => {}) : undefined
  // What the line below the field said. It can be old: another answers by now, or nobody did a moment ago.
  const said = modelsState(models)
  const told = models && askModels(models)
  const hits = byMeaning(question, before, over)

  // What the words find is there at once, and what is close in meaning comes to it.
  let seen = await look(question, before, over, null)
  if (!seen) return
  change({ found: seen.found })
  const close = await hits
  if (over.aborted) return
  if (close) {
    seen = await look(question, before, over, close)
    if (!seen) return
    change({ found: seen.found })
  }

  const isTold = await told
  await saved
  if (over.aborted) return
  const is = modelsState(models)
  const isAsked = models !== undefined && mayAnswer(is) && (seen.found.close || anyway) && seen.found.passages.length > 0
  // Another company than the line below the field named does not get it. Before the server has said anything, that line only says that nothing is sent before one asks.
  const company = goesTo(is)
  const isHeld = isAsked && isTold && said !== undefined && company !== null && company !== goesTo(said)
  if (!isAsked || isHeld) {
    show(seen.found, FIRST_SHOWN)
    change({ step: 'found', ...(isHeld && { heldFrom: company }) })
    return
  }
  if (!isTold) return change({ step: 'failed', failed: { error: NO_SERVER } })
  const isDone = await askModel(models, question, seen, company, over)
  if (isDone || over.aborted) return
  // The notes were others by the time the server read them. Once more, with those there are now.
  seen = await look(question, before, over, close)
  if (!seen) return
  change({ found: seen.found })
  await askModel(models, question, seen, company, over, true)
}

/** Has a model answer from these passages. `company`: whom it goes to. False: the notes have changed, and nothing was asked. */
async function askModel(models: VaultModels, question: string, { found, notes, about }: Look, company: string | null, over: AbortSignal, isLast = false): Promise<boolean> {
  const answers = now().conversation?.answers ?? []
  const last = answers.at(-1)?.sources
  const grown = growPassages({ found, notes, ...about, ...(last && { last }) })
  const hashes = new Map<NotePath, string>()
  await Promise.all(
    [...new Set(grown.passages.map(({ path }) => path))].map(async (path) => {
      const text = notes.get(path)?.content
      const hash = text === undefined ? null : await store().adapter?.hashOf?.(path, text).catch(() => null)
      if (hash) hashes.set(path, hash)
    }),
  )
  if (over.aborted) return true
  // What stayed here, or in the network, when it was asked is not sent to a company with the next one.
  const earlier = company === null ? answers : answers.filter(({ outside }) => outside)
  const ready = askRequest(question, earlier.map((one) => one.question).slice(-MOST_EARLIER), grown, hashes)
  if (!ready) {
    change({ step: 'failed', failed: { error: NOT_SAVED } })
    return true
  }
  change({ step: 'asked', sent: ready.passages })
  try {
    // The server may know of another one by then, and sends that nothing.
    await models.ask({ ...ready.request, company: company ?? '' }, (event) => void (over.aborted || hear(event)), over)
    if (!over.aborted && now().open?.step === 'asked') change({ step: 'failed', failed: { error: BROKE_OFF } })
  } catch (error) {
    if (over.aborted) return true
    const refusal = refusalOf(error)
    if (refusal?.message === CHANGED && !isLast) return false
    // It may be off by now, or for somebody else.
    if (refusal) void askModels(models)
    const said = now().open?.start ? BROKE_OFF : NO_SERVER
    change({ step: 'failed', failed: refusal ? { error: refusal.message, why: refusal.why, until: refusal.until } : { error: said } })
  }
  return true
}

/** What came so far counts no more. */
function takeBack(): void {
  change({ sentences: [], left: [] })
  useAsk.setState({ cited: [] })
}

function hear(event: AnswerEvent): void {
  const { open, cited } = now()
  if (!open) return
  switch (event.kind) {
    case 'start': {
      const { kind: _, ...start } = event
      return change({ start })
    }
    case 'sentence': {
      const { kind: _, ...sentence } = event
      const sentences = [...open.sentences, sentence]
      change({ sentences })
      const at = Date.now()
      const fresh = [...numbersOf(sentences)].slice(cited.length).flatMap(([passage, number]) => {
        const path = open.sent[passage - 1]?.path
        return path === undefined ? [] : [{ path, number, at }]
      })
      if (fresh.length > 0) useAsk.setState({ cited: [...cited, ...fresh] })
      return undefined
    }
    case 'left':
      return change({ left: [...open.left, { text: event.text, why: event.why }] })
    case 'again':
      return takeBack()
    case 'end': {
      const { kind: _, ...end } = event
      if (end.found === 'no') useAsk.setState({ cited: [] })
      return change({ step: 'answered', end })
    }
    case 'failed':
      if (event.why === 'refused') takeBack()
      return change({ step: 'failed', failed: { error: event.error, why: event.why } })
  }
}
